import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Reseeko } from '../dist/nodes/Reseeko/Reseeko.node.js';
import { ReseekoTrigger } from '../dist/nodes/Reseeko/ReseekoTrigger.node.js';

const SCHEMA = { 'reseeko-schema': '1' };
const ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';

// The slice of IExecuteFunctions the node touches. Parameters come from a plain map so each test
// states the exact form state it covers; the HTTP call is captured instead of sent.
function context(parameters, response) {
	const calls = [];
	return {
		calls,
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name, _item, fallback) => (name in parameters ? parameters[name] : fallback),
		continueOnFail: () => false,
		getNode: () => ({
			name: 'Reseeko',
			type: 'n8n-nodes-reseeko.reseeko',
			typeVersion: 1,
			position: [0, 0],
			parameters,
		}),
		helpers: {
			httpRequestWithAuthentication: async function (_credential, options) {
				calls.push(options);
				return response;
			},
			returnJsonArray: (data) => (Array.isArray(data) ? data : [data]).map((json) => ({ json })),
			constructExecutionMetaData: (data, { itemData }) => data.map((entry) => ({ ...entry, pairedItem: itemData })),
		},
	};
}

const node = new Reseeko();
const created = { statusCode: 201, headers: SCHEMA, body: { verification_id: ID, status: 'pending' } };
const page = { statusCode: 200, headers: SCHEMA, body: { data: [], next_cursor: null } };

test('a payment claim carries the Additional Fields as the API names them', async () => {
	const ctx = context(
		{
			resource: 'verification',
			operation: 'request',
			actionType: 'payment',
			title: 'Payment $140 from Maya K.',
			amountMinor: 14000,
			currency: 'usd',
			additionalFields: { connectionId: 'conn_1', providerObjectId: 'pi_123', customerRef: 'cus_9' },
		},
		created,
	);
	const [out] = await node.execute.call(ctx);
	assert.equal(ctx.calls.length, 1);
	assert.equal(ctx.calls[0].url.endsWith('/api/v1/claims'), true);
	assert.deepEqual(ctx.calls[0].body, {
		action_type: 'payment',
		title: 'Payment $140 from Maya K.',
		connection_id: 'conn_1',
		expectations: { amount_minor: 14000, currency: 'USD', provider_object_id: 'pi_123', customer_ref: 'cus_9' },
	});
	assert.equal(out[0].json.verification_id, ID);
	assert.equal(out[0].json.replayed, false);
});

test('without Additional Fields the claim has no connection_id and no provider_object_id', async () => {
	const ctx = context(
		{
			resource: 'verification',
			operation: 'request',
			actionType: 'refund',
			title: 'Refund',
			amountMinor: 500,
			currency: 'EUR',
		},
		created,
	);
	await node.execute.call(ctx);
	assert.deepEqual(ctx.calls[0].body, {
		action_type: 'refund',
		title: 'Refund',
		expectations: { amount_minor: 500, currency: 'EUR' },
	});
});

test('search sends the Status filter only when it is set', async () => {
	const base = {
		resource: 'verification',
		operation: 'search',
		searchBy: 'titleContains',
		titleContains: 'refund',
		returnAll: false,
		limit: 20,
	};
	const narrowed = context({ ...base, filters: { status: 'contradicted' } }, page);
	await node.execute.call(narrowed);
	assert.deepEqual(narrowed.calls[0].qs, { title_contains: 'refund', status: 'contradicted', limit: 20 });
	const open = context(base, page);
	await node.execute.call(open);
	assert.deepEqual(open.calls[0].qs, { title_contains: 'refund', limit: 20 });
});

test('event listing maps Filters → Problems Only onto filter_status', async () => {
	const base = { resource: 'event', operation: 'getAll', returnAll: false, limit: 50 };
	const problems = context({ ...base, filters: { problemsOnly: true } }, page);
	await node.execute.call(problems);
	assert.equal(problems.calls[0].qs.filter_status, 'problems_only');
	const everything = context(base, page);
	await node.execute.call(everything);
	assert.equal(everything.calls[0].qs.filter_status, 'all');
});

test('top-level form fields are required, collections or the standard controls', () => {
	const standard = new Set(['resource', 'operation', 'returnAll', 'limit']);
	for (const description of [node.description, new ReseekoTrigger().description]) {
		for (const property of description.properties) {
			const ok =
				property.required === true ||
				property.type === 'collection' ||
				property.type === 'notice' ||
				standard.has(property.name);
			assert.equal(ok, true, `${description.name}: "${property.name}" is optional at the top level`);
		}
	}
	const names = (collection) => collection.options.map((option) => option.displayName);
	const additional = node.description.properties.find((p) => p.name === 'additionalFields');
	assert.deepEqual(names(additional), [...names(additional)].sort());
	assert.ok(names(additional).includes('Connection Name or ID') && names(additional).includes('Stripe Object ID'));
});
