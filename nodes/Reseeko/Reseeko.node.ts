import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError, sleep } from 'n8n-workflow';

import { reseekoRequest, ULID, type ApiResponse } from './transport';
import { DEFAULT_WAIT_SECONDS, MAX_WAIT_SECONDS, MIN_WAIT_SECONDS, waitForVerdict } from './wait';

const VERIFICATION_ID_FIELD = {
	displayName: 'Verification ID',
	name: 'verificationId',
	type: 'string',
	default: '',
	required: true,
	placeholder: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
	description: 'The 26-character verification_id returned when the verification was requested',
} as const;

const RETURN_ALL = {
	displayName: 'Return All',
	name: 'returnAll',
	type: 'boolean',
	default: false,
	description: 'Whether to return all results or only up to a given limit',
} as const;

const LIMIT = {
	displayName: 'Limit',
	name: 'limit',
	type: 'number',
	typeOptions: { minValue: 1, maxValue: 100 },
	default: 50,
	description: 'Max number of results to return',
} as const;

function present(values: IDataObject): IDataObject {
	return Object.fromEntries(
		Object.entries(values).filter(([, value]) => value !== '' && value !== undefined && value !== null),
	);
}

function assertUlid(this: IExecuteFunctions, value: string, itemIndex: number): string {
	if (!ULID.test(value)) {
		throw new NodeOperationError(this.getNode(), 'The ID must be the 26-character identifier Reseeko returned.', {
			itemIndex,
			description: `Received "${value}".`,
		});
	}
	return value;
}

export class Reseeko implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Reseeko',
		name: 'reseeko',
		icon: { light: 'file:reseeko.svg', dark: 'file:reseeko.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description:
			'Request verification of payments, refunds and sent emails and read the Reseeko verdict gate. Only gate.state == "verified" means the action is done.',
		defaults: { name: 'Reseeko' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'reseekoApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Connection', value: 'connection' },
					{ name: 'Event', value: 'event' },
					{ name: 'Verification', value: 'verification' },
					{ name: 'Workspace', value: 'workspace' },
				],
				default: 'verification',
			},
			// ----- Verification -----
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['verification'] } },
				options: [
					{
						name: 'Get',
						value: 'get',
						description: 'Read the current verdict gate of one verification',
						action: 'Get a verification',
					},
					{
						name: 'Request',
						value: 'request',
						description: 'Ask Reseeko to verify that a payment, refund or email really happened',
						action: 'Request a verification',
					},
					{
						name: 'Search',
						value: 'search',
						description: 'Find verifications by ID or by words in the title',
						action: 'Search verifications',
					},
					{
						name: 'Wait for Verdict',
						value: 'wait',
						description: 'Poll one verification until its gate leaves pending or the wait budget is spent',
						action: 'Wait for a verdict',
					},
				],
				default: 'request',
			},
			{
				displayName: 'What Should Be Verified',
				name: 'actionType',
				type: 'options',
				displayOptions: { show: { resource: ['verification'], operation: ['request'] } },
				options: [
					{ name: 'Email Sent', value: 'email_sent' },
					{ name: 'Payment Received', value: 'payment' },
					{ name: 'Refund Sent', value: 'refund' },
				],
				default: 'payment',
				required: true,
				description: 'Choose what the previous step says it did',
			},
			{
				displayName: 'Title',
				name: 'title',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'Refund $140 to Maya K.',
				displayOptions: { show: { resource: ['verification'], operation: ['request'] } },
				description: 'Describe the action the way you would tell a colleague (1–200 characters)',
			},
			{
				displayName: 'Amount (Minor Units)',
				name: 'amountMinor',
				type: 'number',
				typeOptions: { minValue: 0 },
				default: 0,
				required: true,
				displayOptions: {
					show: { resource: ['verification'], operation: ['request'], actionType: ['payment', 'refund'] },
				},
				description:
					'The exact amount in the smallest currency unit, as your payment step outputs it (14000 for $140.00). Reseeko compares exactly.',
			},
			{
				displayName: 'Currency',
				name: 'currency',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'USD',
				displayOptions: {
					show: { resource: ['verification'], operation: ['request'], actionType: ['payment', 'refund'] },
				},
				description: 'Three-letter ISO 4217 code from your previous step',
			},
			{
				displayName: 'To Address',
				name: 'to',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'name@example.com',
				displayOptions: { show: { resource: ['verification'], operation: ['request'], actionType: ['email_sent'] } },
				description: 'Recipient address your email step used',
			},
			{
				displayName: 'Subject',
				name: 'subject',
				type: 'string',
				default: '',
				required: true,
				displayOptions: { show: { resource: ['verification'], operation: ['request'], actionType: ['email_sent'] } },
				description: 'Subject your email step sent',
			},
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: { show: { resource: ['verification'], operation: ['request'] } },
				options: [
					{
						displayName: 'Charge ID',
						name: 'charge',
						type: 'string',
						default: '',
						placeholder: 'ch_… / py_…',
						description: 'Refunds only: the Stripe charge the refund belongs to',
					},
					{
						displayName: 'Claimed At',
						name: 'claimedAt',
						type: 'dateTime',
						default: '',
						description: 'When the previous step says it acted. Display metadata only; the deadline starts at receipt.',
					},
					{
						displayName: 'Connection Name or ID',
						name: 'connectionId',
						type: 'options',
						typeOptions: { loadOptionsMethod: 'getConnections' },
						default: '',
						description:
							'Which connected account checks it; only needed when the workspace has more than one. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
					},
					{
						displayName: 'Idempotency Key',
						name: 'idempotencyKey',
						type: 'string',
						default: '',
						description:
							'Your own literal key (1–128 characters, not starting with drv1_). The same key with the same details replays the original claim; different details are refused with a conflict.',
					},
					{
						displayName: 'Idempotency Reference',
						name: 'idempotencyReference',
						type: 'string',
						default: '',
						description:
							'Business reference such as an order number. Without an explicit key it anchors the server-derived identity.',
					},
					{
						displayName: 'Message-ID',
						name: 'providerMessageId',
						type: 'string',
						default: '',
						description: 'Emails only: the Message-ID your email step reports, for exact matching',
					},
					{
						displayName: 'Payment Intent ID',
						name: 'paymentIntent',
						type: 'string',
						default: '',
						placeholder: 'pi_…',
						description: 'Refunds only: the PaymentIntent the refund belongs to',
					},
					{
						displayName: 'Stripe Customer ID',
						name: 'customerRef',
						type: 'string',
						default: '',
						placeholder: 'cus_…',
						description:
							'Payments only: the Stripe customer (cus_…) the payment must belong to. With a Stripe Object ID it is checked only when that object has a customer, and a value that is not a cus_ ID is ignored. Without a Stripe Object ID, a value that is not a cus_ ID ends the claim in verification_error (customer_ref_not_stripe_id). Ignored for refunds.',
					},
					{
						displayName: 'Stripe Object ID',
						name: 'providerObjectId',
						type: 'string',
						default: '',
						placeholder: 'pi_… / ch_… / py_… / re_… / pyr_…',
						displayOptions: { show: { '/actionType': ['payment', 'refund'] } },
						description: 'Payments and refunds: map the ID from your Stripe step output for the most accurate match',
					},
				],
			},
			{
				...VERIFICATION_ID_FIELD,
				displayOptions: { show: { resource: ['verification'], operation: ['get', 'wait'] } },
			},
			{
				displayName: 'Max Wait (Seconds)',
				name: 'maxWaitSeconds',
				type: 'number',
				typeOptions: { minValue: MIN_WAIT_SECONDS, maxValue: MAX_WAIT_SECONDS },
				default: DEFAULT_WAIT_SECONDS,
				required: true,
				displayOptions: { show: { resource: ['verification'], operation: ['wait'] } },
				description:
					'How long to keep polling. Reseeko is read at least five seconds apart; when the budget ends with the gate still pending, the item is returned unchanged with gate.state "pending" so you can branch on it.',
			},
			{
				displayName: 'Search By',
				name: 'searchBy',
				type: 'options',
				displayOptions: { show: { resource: ['verification'], operation: ['search'] } },
				options: [
					{ name: 'Title Contains', value: 'titleContains' },
					{ name: 'Verification ID', value: 'verificationId' },
				],
				default: 'titleContains',
				required: true,
			},
			{
				displayName: 'Title Contains',
				name: 'titleContains',
				type: 'string',
				default: '',
				required: true,
				displayOptions: { show: { resource: ['verification'], operation: ['search'], searchBy: ['titleContains'] } },
				description: 'Literal, case-insensitive text to look for in verification titles (1–200 characters)',
			},
			{
				...VERIFICATION_ID_FIELD,
				displayOptions: { show: { resource: ['verification'], operation: ['search'], searchBy: ['verificationId'] } },
			},
			{
				displayName: 'Filters',
				name: 'filters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				displayOptions: { show: { resource: ['verification'], operation: ['search'] } },
				options: [
					{
						displayName: 'Status',
						name: 'status',
						type: 'options',
						options: [
							{ name: 'Accepted (Over Limit)', value: 'accepted_over_limit' },
							{ name: 'Accepted (Paused)', value: 'accepted_paused' },
							{ name: 'Contradicted', value: 'contradicted' },
							{ name: 'Inconclusive', value: 'inconclusive' },
							{ name: 'Pending', value: 'pending' },
							{ name: 'Verification Error', value: 'verification_error' },
							{ name: 'Verified', value: 'verified' },
						],
						default: 'verified',
						description: 'Only verifications whose current status is this one',
					},
				],
			},
			{ ...RETURN_ALL, displayOptions: { show: { resource: ['verification'], operation: ['search'] } } },
			{
				...LIMIT,
				default: 20,
				displayOptions: { show: { resource: ['verification'], operation: ['search'], returnAll: [false] } },
			},
			// ----- Event -----
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['event'] } },
				options: [
					{
						name: 'Get Many',
						value: 'getAll',
						description: 'List resolved verification events, newest first',
						action: 'Get many events',
					},
				],
				default: 'getAll',
			},
			{
				displayName: 'Filters',
				name: 'filters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				displayOptions: { show: { resource: ['event'], operation: ['getAll'] } },
				options: [
					{
						displayName: 'Problems Only',
						name: 'problemsOnly',
						type: 'boolean',
						default: true,
						description:
							'Whether to return only contradicted outcomes. A later correction to verified is not included.',
					},
				],
			},
			{ ...RETURN_ALL, displayOptions: { show: { resource: ['event'], operation: ['getAll'] } } },
			{ ...LIMIT, displayOptions: { show: { resource: ['event'], operation: ['getAll'], returnAll: [false] } } },
			// ----- Connection -----
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['connection'] } },
				options: [
					{
						name: 'Get Many',
						value: 'getAll',
						description: 'List the connected accounts that can check actions',
						action: 'Get many connections',
					},
				],
				default: 'getAll',
			},
			// ----- Workspace -----
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['workspace'] } },
				options: [
					{
						name: 'Get',
						value: 'get',
						description: 'Read the authenticated workspace identity',
						action: 'Get the workspace',
					},
				],
				default: 'get',
			},
		],
	};

	methods = {
		loadOptions: {
			async getConnections(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const response = await reseekoRequest.call(this, { method: 'GET', path: '/api/v1/connections' });
				const data = Array.isArray(response.body.data) ? (response.body.data as IDataObject[]) : [];
				return data.map((connection) => ({
					name: String(connection.display_label ?? connection.label ?? connection.id),
					value: String(connection.id),
				}));
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const resource = this.getNodeParameter('resource', 0) as string;
		const operation = this.getNodeParameter('operation', 0) as string;

		const run = async (i: number): Promise<void> => {
			const results = await executeOne.call(this, resource, operation, i);
			const executionData = this.helpers.constructExecutionMetaData(this.helpers.returnJsonArray(results), {
				itemData: { item: i },
			});
			returnData.push(...executionData);
		};

		for (let i = 0; i < items.length; i++) {
			if (!this.continueOnFail()) {
				// Errors are already NodeApiError / NodeOperationError and carry the item index; let them stop the run.
				await run(i);
				continue;
			}
			try {
				await run(i);
			} catch (error) {
				const message =
					error instanceof NodeApiError || error instanceof NodeOperationError ? error.message : String(error);
				returnData.push({ json: { error: message }, pairedItem: { item: i } });
			}
		}
		return [returnData];
	}
}

async function collect(
	this: IExecuteFunctions,
	path: string,
	qs: IDataObject,
	returnAll: boolean,
	limit: number,
): Promise<IDataObject[]> {
	const out: IDataObject[] = [];
	let cursor: string | null = null;
	do {
		const pageSize = returnAll ? 100 : Math.min(100, limit - out.length);
		const response: ApiResponse = await reseekoRequest.call(this, {
			method: 'GET',
			path,
			qs: { ...qs, limit: pageSize, ...(cursor ? { cursor } : {}) },
		});
		const data = Array.isArray(response.body.data) ? (response.body.data as IDataObject[]) : [];
		out.push(...data);
		cursor = typeof response.body.next_cursor === 'string' ? response.body.next_cursor : null;
	} while (cursor !== null && (returnAll || out.length < limit) && out.length < 10000);
	return returnAll ? out : out.slice(0, limit);
}

async function requestVerification(this: IExecuteFunctions, i: number): Promise<IDataObject[]> {
	const actionType = this.getNodeParameter('actionType', i) as string;
	const extra = this.getNodeParameter('additionalFields', i, {}) as IDataObject;
	const expectations: IDataObject =
		actionType === 'email_sent'
			? present({
					to: this.getNodeParameter('to', i),
					subject: this.getNodeParameter('subject', i),
					provider_message_id: extra.providerMessageId,
				})
			: present({
					amount_minor: this.getNodeParameter('amountMinor', i),
					currency: String(this.getNodeParameter('currency', i) ?? '').toUpperCase(),
					provider_object_id: extra.providerObjectId,
					customer_ref: actionType === 'payment' ? extra.customerRef : undefined,
					charge: actionType === 'refund' ? extra.charge : undefined,
					payment_intent: actionType === 'refund' ? extra.paymentIntent : undefined,
				});
	const body: IDataObject = {
		...present({
			action_type: actionType,
			title: this.getNodeParameter('title', i),
			connection_id: extra.connectionId,
			idempotency_key: extra.idempotencyKey,
			idempotency_reference: extra.idempotencyReference,
			claimed_at: extra.claimedAt,
		}),
		expectations,
	};
	const response = await reseekoRequest.call(this, { method: 'POST', path: '/api/v1/claims', body, itemIndex: i });
	return [{ ...response.body, http_status: response.status, replayed: response.status === 200 }];
}

async function waitOperation(this: IExecuteFunctions, i: number): Promise<IDataObject[]> {
	const id = assertUlid.call(this, this.getNodeParameter('verificationId', i) as string, i);
	const requested = Number(this.getNodeParameter('maxWaitSeconds', i, DEFAULT_WAIT_SECONDS));
	const budget = Math.min(MAX_WAIT_SECONDS, Math.max(MIN_WAIT_SECONDS, Number.isFinite(requested) ? requested : 0));
	const outcome = await waitForVerdict(budget, {
		fetchDetail: () =>
			reseekoRequest.call(this, { method: 'GET', path: `/api/v1/claims/${id}`, accept: [429], itemIndex: i }),
		sleep: async (ms) => await sleep(ms),
		now: () => Date.now(),
	});
	if (outcome.detail === undefined) {
		throw new NodeOperationError(
			this.getNode(),
			outcome.rateLimited
				? 'Reseeko rate-limited every poll within the wait budget. Not confirmed; do not treat the action as done.'
				: 'No verification detail was received within the wait budget.',
			{ itemIndex: i },
		);
	}
	return [outcome.detail];
}

async function executeOne(
	this: IExecuteFunctions,
	resource: string,
	operation: string,
	i: number,
): Promise<IDataObject[]> {
	if (resource === 'verification') {
		if (operation === 'request') return await requestVerification.call(this, i);
		if (operation === 'get') {
			const id = assertUlid.call(this, this.getNodeParameter('verificationId', i) as string, i);
			const response = await reseekoRequest.call(this, { method: 'GET', path: `/api/v1/claims/${id}`, itemIndex: i });
			return [response.body];
		}
		if (operation === 'wait') return await waitOperation.call(this, i);
		if (operation === 'search') {
			const searchBy = this.getNodeParameter('searchBy', i) as string;
			const filters = this.getNodeParameter('filters', i, {}) as IDataObject;
			const qs: IDataObject = present({
				...(searchBy === 'verificationId'
					? { verification_id: assertUlid.call(this, this.getNodeParameter('verificationId', i) as string, i) }
					: { title_contains: this.getNodeParameter('titleContains', i) }),
				status: filters.status,
			});
			const returnAll = this.getNodeParameter('returnAll', i) as boolean;
			const limit = returnAll ? 0 : (this.getNodeParameter('limit', i) as number);
			return await collect.call(this, '/api/v1/claims', qs, returnAll, limit);
		}
	}
	if (resource === 'event' && operation === 'getAll') {
		const returnAll = this.getNodeParameter('returnAll', i) as boolean;
		const limit = returnAll ? 0 : (this.getNodeParameter('limit', i) as number);
		const filters = this.getNodeParameter('filters', i, {}) as IDataObject;
		const qs = { filter_status: filters.problemsOnly === true ? 'problems_only' : 'all' };
		return await collect.call(this, '/api/v1/events', qs, returnAll, limit);
	}
	if (resource === 'connection' && operation === 'getAll') {
		const response = await reseekoRequest.call(this, { method: 'GET', path: '/api/v1/connections', itemIndex: i });
		return Array.isArray(response.body.data) ? (response.body.data as IDataObject[]) : [];
	}
	if (resource === 'workspace' && operation === 'get') {
		const response = await reseekoRequest.call(this, { method: 'GET', path: '/api/v1/me', itemIndex: i });
		return [response.body];
	}
	throw new NodeOperationError(
		this.getNode(),
		`The operation "${operation}" is not supported for resource "${resource}".`,
		{
			itemIndex: i,
		},
	);
}
