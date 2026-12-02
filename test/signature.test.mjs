import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { test } from 'node:test';

import { verifyDelivery, MAX_SKEW_SECONDS } from '../dist/nodes/Reseeko/signature.js';

const key = randomBytes(32);
const subscription = { secret: key.toString('base64url'), secretVersion: 2 };
const event = {
	event_id: '01ARZ3NDEKTSV4RRFFQ69G5FAW',
	event_type: 'verification.completed',
	verification_id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
	status: 'verified',
	title: 'Payment receipt',
	checked_at: '2026-11-08T00:05:00+00:00',
	detail_url: 'https://reseeko.com/activity/01ARZ3NDEKTSV4RRFFQ69G5FAV',
};
const now = 1_800_000_000_000;
const raw = Buffer.from(JSON.stringify(event), 'utf8');

function sign(k, version, timestamp, body) {
	return `v${version}=${createHmac('sha256', k).update(String(timestamp)).update('.').update(body).digest('hex')}`;
}
function headers(overrides = {}) {
	const timestamp = Math.floor(now / 1000);
	return {
		'x-reseeko-timestamp': String(timestamp),
		'x-reseeko-signature': sign(key, 2, timestamp, raw),
		'x-reseeko-event-id': event.event_id,
		...overrides,
	};
}

test('a correctly signed delivery is accepted and names the event', () => {
	assert.deepEqual(verifyDelivery(headers(), raw, event.event_id, subscription, now), {
		valid: true,
		eventId: event.event_id,
	});
});

test('the raw body is what is signed; a re-serialised body with different bytes is rejected', () => {
	const reordered = Buffer.from(JSON.stringify({ ...event, extra: 1 }), 'utf8');
	assert.equal(verifyDelivery(headers(), reordered, event.event_id, subscription, now).reason, 'signature_mismatch');
	assert.equal(verifyDelivery(headers(), undefined, event.event_id, subscription, now).reason, 'missing_raw_body');
});

test('a string raw body is accepted as UTF-8', () => {
	assert.equal(verifyDelivery(headers(), raw.toString('utf8'), event.event_id, subscription, now).valid, true);
});

test('only the stored secret version is checked; rotation grace entries for other versions are ignored', () => {
	const timestamp = Math.floor(now / 1000);
	const other = randomBytes(32);
	const multi = `${sign(other, 1, timestamp, raw)},${sign(key, 2, timestamp, raw)}`;
	assert.equal(verifyDelivery(headers({ 'x-reseeko-signature': multi }), raw, event.event_id, subscription, now).valid, true);
	const wrongVersion = sign(key, 3, timestamp, raw);
	assert.equal(
		verifyDelivery(headers({ 'x-reseeko-signature': wrongVersion }), raw, event.event_id, subscription, now).reason,
		'missing_version',
	);
});

test('timestamps older or newer than five minutes are rejected', () => {
	const stale = Math.floor(now / 1000) - MAX_SKEW_SECONDS - 1;
	const h = headers({ 'x-reseeko-timestamp': String(stale), 'x-reseeko-signature': sign(key, 2, stale, raw) });
	assert.equal(verifyDelivery(h, raw, event.event_id, subscription, now).reason, 'timestamp_skew');
	assert.equal(verifyDelivery(headers({ 'x-reseeko-timestamp': 'abc' }), raw, event.event_id, subscription, now).reason, 'invalid_timestamp');
});

test('the event id header must match the body', () => {
	assert.equal(verifyDelivery(headers(), raw, '01ARZ3NDEKTSV4RRFFQ69G5FAX', subscription, now).reason, 'event_id_mismatch');
	assert.equal(verifyDelivery(headers({ 'x-reseeko-event-id': 'nope' }), raw, event.event_id, subscription, now).reason, 'event_id_mismatch');
});

test('duplicate headers and malformed secrets are rejected before any HMAC work', () => {
	assert.equal(verifyDelivery(headers({ 'x-reseeko-signature': ['a', 'b'] }), raw, event.event_id, subscription, now).reason, 'ambiguous_headers');
	assert.equal(verifyDelivery(headers(), raw, event.event_id, { secret: 'short', secretVersion: 2 }, now).reason, 'invalid_secret');
	const wrongKey = randomBytes(32).toString('base64url');
	assert.equal(verifyDelivery(headers(), raw, event.event_id, { secret: wrongKey, secretVersion: 2 }, now).reason, 'signature_mismatch');
});
