import type {
	IDataObject,
	IHookFunctions,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { verifyDelivery } from './signature';
import { reseekoRequest, ULID } from './transport';

interface StoredSubscription {
	id: string;
	secret: string;
	secretVersion: number;
	url: string;
}

function stored(data: IDataObject): StoredSubscription | undefined {
	const id = data.subscriptionId;
	const secret = data.subscriptionSecret;
	const version = data.subscriptionSecretVersion;
	const url = data.subscriptionUrl;
	if (typeof id !== 'string' || typeof secret !== 'string' || typeof version !== 'number' || typeof url !== 'string') {
		return undefined;
	}
	return { id, secret, secretVersion: version, url };
}

function forget(data: IDataObject): void {
	delete data.subscriptionId;
	delete data.subscriptionSecret;
	delete data.subscriptionSecretVersion;
	delete data.subscriptionUrl;
}

export class ReseekoTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Reseeko Trigger',
		name: 'reseekoTrigger',
		icon: { light: 'file:reseeko.svg', dark: 'file:reseeko.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["filterStatus"] === "problems_only" ? "problems only" : "all outcomes"}}',
		description:
			'Starts the workflow when a Reseeko verification completes or is corrected. Every delivery is checked against the subscription signature before it reaches the workflow.',
		defaults: { name: 'Reseeko Trigger' },
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'reseekoApi', required: true }],
		webhooks: [{ name: 'default', httpMethod: 'POST', responseMode: 'onReceived', path: 'webhook' }],
		properties: [
			{
				displayName: 'Outcomes',
				name: 'filterStatus',
				type: 'options',
				options: [
					{ name: 'All Outcomes', value: 'all' },
					{ name: 'Problems Only (Contradicted)', value: 'problems_only' },
				],
				default: 'all',
				required: true,
				description: 'Problems only delivers contradicted outcomes; a later correction to verified is not included',
			},
			{
				displayName:
					'Reseeko only delivers to public HTTPS URLs on port 443. Make sure this n8n instance is reachable that way (WEBHOOK_URL) before activating.',
				name: 'notice',
				type: 'notice',
				default: '',
			},
		],
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				// The API has no subscription listing; the stored subscription for this exact URL is the record.
				const data = this.getWorkflowStaticData('node');
				const subscription = stored(data);
				return subscription !== undefined && subscription.url === this.getNodeWebhookUrl('default');
			},
			async create(this: IHookFunctions): Promise<boolean> {
				const url = this.getNodeWebhookUrl('default');
				if (url === undefined || !url.startsWith('https://')) {
					throw new NodeOperationError(
						this.getNode(),
						'Reseeko requires a public HTTPS webhook URL. Set WEBHOOK_URL on this n8n instance to an https:// address.',
					);
				}
				const filterStatus = this.getNodeParameter('filterStatus') as string;
				const response = await reseekoRequest.call(this, {
					method: 'POST',
					path: '/api/v1/hooks',
					body: { url, filter_status: filterStatus },
					accept: [409],
				});
				if (response.status === 409) {
					throw new NodeOperationError(
						this.getNode(),
						'Reseeko already has a subscription for this webhook URL whose secret this node does not hold.',
						{
							description:
								'Delete the earlier subscription (DELETE /api/v1/hooks/{id} with your API key) and activate the workflow again, or change the webhook path.',
						},
					);
				}
				const body = response.body;
				if (
					typeof body.id !== 'string' ||
					!ULID.test(body.id) ||
					typeof body.secret !== 'string' ||
					typeof body.secret_version !== 'number'
				) {
					throw new NodeOperationError(this.getNode(), 'Reseeko returned an unexpected subscription response.');
				}
				const data = this.getWorkflowStaticData('node');
				data.subscriptionId = body.id;
				data.subscriptionSecret = body.secret;
				data.subscriptionSecretVersion = body.secret_version;
				data.subscriptionUrl = url;
				return true;
			},
			async delete(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node');
				const subscription = stored(data);
				if (subscription === undefined) return true;
				const response = await reseekoRequest.call(this, {
					method: 'DELETE',
					path: `/api/v1/hooks/${subscription.id}`,
					accept: [404],
				});
				if (response.status !== 204 && response.status !== 404 && response.status !== 200) {
					return false;
				}
				forget(data);
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const res = this.getResponseObject();
		const subscription = stored(this.getWorkflowStaticData('node'));
		const body = this.getBodyData();
		const rawBody = (this.getRequestObject() as { rawBody?: Buffer | string }).rawBody;
		const result =
			subscription === undefined
				? ({ valid: false, reason: 'invalid_secret' } as const)
				: verifyDelivery(this.getHeaderData(), rawBody, body.event_id, subscription);
		if (!result.valid) {
			// A rejected delivery is retried by Reseeko on its own ladder; nothing reaches the workflow.
			res.status(401).json({ error: 'signature_rejected', reason: result.reason });
			return { noWebhookResponse: true };
		}
		return { workflowData: [this.helpers.returnJsonArray([body])] };
	}
}
