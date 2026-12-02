import assert from 'node:assert/strict';
import { test } from 'node:test';

import { errorMessage, retryAfter, reseekoRequest, BASE_URL } from '../dist/nodes/Reseeko/transport.js';

test('Retry-After accepts delta seconds and HTTP dates, nothing else', () => {
	assert.equal(retryAfter('30'), 30);
	assert.equal(retryAfter('abc'), null);
	assert.equal(retryAfter(undefined), null);
	const now = Date.parse('Sun, 08 Nov 2026 00:00:00 GMT');
	assert.equal(retryAfter('Sun, 08 Nov 2026 00:00:10 GMT', now), 10);
	assert.equal(retryAfter('Sun, 08 Nov 2026 00:00:10 GMT'.toLowerCase(), now), null);
});

test('error messages follow the API error schemas', () => {
	assert.equal(errorMessage(422, { message: 'x', errors: { title: ['The title field is required.'] } }, null), 'title: The title field is required.');
	assert.equal(errorMessage(429, { message: 'Too fast.' }, 12), 'Too fast. (retry after 12 s)');
	assert.equal(errorMessage(401, null, null), "That key didn't work — copy it again from Settings → API & Zapier.");
	assert.match(errorMessage(409, {}, null), /original claim was kept/);
	assert.match(errorMessage(503, 'garbage', null), /temporarily unavailable/);
});

function context(response) {
	const calls = [];
	return {
		calls,
		getNode: () => ({ name: 'Reseeko', type: 'n8n-nodes-reseeko.reseeko', typeVersion: 1, position: [0, 0], parameters: {} }),
		helpers: {
			httpRequestWithAuthentication: async function (credential, options) {
				calls.push({ credential, options });
				return response;
			},
		},
	};
}

test('requests go to reseeko.com with the credential, JSON, no redirects, full response and no thrown statuses', async () => {
	const ctx = context({ statusCode: 200, headers: { 'reseeko-schema': '1' }, body: { id: 'x' } });
	const out = await reseekoRequest.call(ctx, { method: 'GET', path: '/api/v1/me' });
	assert.equal(out.status, 200);
	assert.deepEqual(out.body, { id: 'x' });
	const { credential, options } = ctx.calls[0];
	assert.equal(credential, 'reseekoApi');
	assert.equal(options.url, `${BASE_URL}/api/v1/me`);
	assert.equal(options.json, true);
	assert.equal(options.disableFollowRedirect, true);
	assert.equal(options.returnFullResponse, true);
	assert.equal(options.ignoreHttpStatusErrors, true);
	assert.equal(options.timeout, 15000);
});

test('a 2xx without Reseeko-Schema: 1 is a schema mismatch, not data', async () => {
	const ctx = context({ statusCode: 200, headers: {}, body: { id: 'x' } });
	await assert.rejects(reseekoRequest.call(ctx, { method: 'GET', path: '/api/v1/me' }), /did not match the supported schema/);
});

test('non-2xx statuses throw with the API message unless explicitly accepted', async () => {
	const ctx = context({ statusCode: 429, headers: { 'reseeko-schema': '1', 'retry-after': '9' }, body: { message: 'Slow down.' } });
	await assert.rejects(reseekoRequest.call(ctx, { method: 'GET', path: '/api/v1/me' }), (error) => {
		assert.equal(error.constructor.name, 'NodeApiError');
		assert.match(error.message, /Slow down\. \(retry after 9 s\)/);
		assert.equal(error.httpCode, '429');
		return true;
	});
	const accepted = await reseekoRequest.call(ctx, { method: 'GET', path: '/api/v1/me', accept: [429] });
	assert.equal(accepted.status, 429);
	assert.equal(accepted.retryAfterSeconds, 9);
});

test('a 409 conflict explains what to change', async () => {
	const body = { verification_id: '01ARZ3NDEKTSV4RRFFQ69G5FAV', status: 'verified', detail_url: 'https://reseeko.com/x', title: 't', message: 'This step reused a previous claim ID with DIFFERENT details. Change the step\'s title/fields or recreate the step. The original claim was kept.' };
	const ctx = context({ statusCode: 409, headers: { 'reseeko-schema': '1' }, body });
	await assert.rejects(reseekoRequest.call(ctx, { method: 'POST', path: '/api/v1/claims', body: {} }), (error) => {
		assert.equal(error.httpCode, '409');
		assert.match(error.message, /DIFFERENT details/);
		assert.match(error.description, /recreate the step/);
		return true;
	});
});
