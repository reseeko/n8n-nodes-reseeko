import assert from 'node:assert/strict';
import { test } from 'node:test';

import { waitForVerdict, MIN_POLL_INTERVAL_SECONDS } from '../dist/nodes/Reseeko/wait.js';

function detail(state, retry = null) {
	return {
		status: 200,
		retryAfterSeconds: null,
		body: {
			id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
			status: state === 'pending' ? 'pending' : 'verified',
			gate: { state, retry_after_seconds: retry, deadline_at: '2026-11-08T01:00:00+00:00' },
		},
	};
}

function clock() {
	let t = 0;
	const sleeps = [];
	return {
		now: () => t,
		sleep: async (ms) => {
			sleeps.push(ms);
			t += ms;
		},
		sleeps,
		advance: (ms) => (t += ms),
	};
}

test('returns immediately when the first read is already settled', async () => {
	const c = clock();
	const out = await waitForVerdict(120, { fetchDetail: async () => detail('verified'), ...c });
	assert.equal(out.settled, true);
	assert.equal(out.polls, 1);
	assert.deepEqual(c.sleeps, []);
	assert.equal(out.detail.gate.state, 'verified');
	assert.equal(out.detail.polls, 1);
});

test('honours retry_after_seconds but never polls faster than the floor', async () => {
	const c = clock();
	const answers = [detail('pending', 1), detail('pending', 12), detail('contradicted')];
	const out = await waitForVerdict(120, { fetchDetail: async () => answers.shift(), ...c });
	assert.equal(out.settled, true);
	assert.equal(out.polls, 3);
	assert.deepEqual(c.sleeps, [MIN_POLL_INTERVAL_SECONDS * 1000, 12_000]);
	assert.equal(out.detail.gate.state, 'contradicted');
});

test('a spent budget is not an error: the last pending detail is returned with settled=false', async () => {
	const c = clock();
	const out = await waitForVerdict(10, { fetchDetail: async () => detail('pending', 8), ...c });
	assert.equal(out.settled, false);
	assert.equal(out.detail.gate.state, 'pending');
	assert.equal(out.polls, 2);
	assert.equal(out.detail.waited_seconds, 8);
});

test('a 429 uses Retry-After and is remembered until a newer detail arrives', async () => {
	const c = clock();
	const answers = [
		{ status: 429, retryAfterSeconds: 7, body: { message: 'slow down' } },
		detail('verified'),
	];
	const out = await waitForVerdict(120, { fetchDetail: async () => answers.shift(), ...c });
	assert.deepEqual(c.sleeps, [7000]);
	assert.equal(out.settled, true);
	assert.equal(out.rateLimited, undefined);
});

test('only rate limits within the budget leave no detail and report the limit', async () => {
	const c = clock();
	const out = await waitForVerdict(6, {
		fetchDetail: async () => ({ status: 429, retryAfterSeconds: 60, body: { message: 'slow down' } }),
		...c,
	});
	assert.equal(out.detail, undefined);
	assert.equal(out.settled, false);
	assert.equal(out.rateLimited.status, 429);
});
