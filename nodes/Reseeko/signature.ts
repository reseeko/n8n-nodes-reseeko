import { createHmac, timingSafeEqual } from 'node:crypto';

export interface DeliveryHeaders {
	[name: string]: string | string[] | undefined;
}

export interface Subscription {
	secret: string;
	secretVersion: number;
}

export type VerifyResult =
	| { valid: true; eventId: string }
	| {
			valid: false;
			reason:
				| 'ambiguous_headers'
				| 'invalid_timestamp'
				| 'timestamp_skew'
				| 'event_id_mismatch'
				| 'missing_version'
				| 'invalid_secret'
				| 'missing_raw_body'
				| 'signature_mismatch';
	  };

export const MAX_SKEW_SECONDS = 300;
const ULID = /^[0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{26}$/;

function single(value: string | string[] | undefined): string | undefined {
	return Array.isArray(value) ? undefined : value;
}

/**
 * Verify one Reseeko webhook delivery. The server signs `${timestamp}.${rawBody}` with HMAC-SHA256
 * under the subscription's 32-byte key and sends `X-Reseeko-Signature: v<version>=<hex>[,...]`,
 * `X-Reseeko-Timestamp` (unix seconds) and `X-Reseeko-Event-Id`. Only the signature entry for our
 * stored secret version is checked; the timestamp must be within five minutes; the event ID header
 * must equal the body's event_id. The raw body bytes are required: a re-serialised JSON body would
 * not reproduce the server's signature.
 */
export function verifyDelivery(
	headers: DeliveryHeaders,
	rawBody: Buffer | string | undefined,
	bodyEventId: unknown,
	subscription: Subscription,
	now = Date.now(),
): VerifyResult {
	const fail = (reason: Extract<VerifyResult, { valid: false }>['reason']): VerifyResult => ({ valid: false, reason });
	const timestamp = headers['x-reseeko-timestamp'];
	const signature = headers['x-reseeko-signature'];
	const eventId = headers['x-reseeko-event-id'];
	if (Array.isArray(timestamp) || Array.isArray(signature) || Array.isArray(eventId)) return fail('ambiguous_headers');
	const ts = single(timestamp);
	if (ts === undefined || !/^[0-9]+$/.test(ts) || !Number.isSafeInteger(Number(ts))) return fail('invalid_timestamp');
	if (Math.abs(Math.floor(now / 1000) - Number(ts)) > MAX_SKEW_SECONDS) return fail('timestamp_skew');
	const id = single(eventId);
	if (id === undefined || !ULID.test(id) || id !== bodyEventId) return fail('event_id_mismatch');
	const version = subscription.secretVersion;
	const prefix = `v${version}=`;
	const candidates = (single(signature) ?? '')
		.split(',')
		.map((entry) => entry.trim())
		.filter((entry) => entry.startsWith(prefix))
		.map((entry) => entry.slice(prefix.length));
	if (!Number.isInteger(version) || version < 1 || candidates.length === 0) return fail('missing_version');
	if (typeof subscription.secret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(subscription.secret)) {
		return fail('invalid_secret');
	}
	const key = Buffer.from(subscription.secret, 'base64url');
	if (key.length !== 32 || key.toString('base64url') !== subscription.secret) return fail('invalid_secret');
	if (rawBody === undefined || rawBody === null) return fail('missing_raw_body');
	const content = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
	const expected = createHmac('sha256', key).update(ts).update('.').update(content).digest();
	const matched = candidates.some(
		(hex) => /^[a-f0-9]{64}$/.test(hex) && timingSafeEqual(expected, Buffer.from(hex, 'hex')),
	);
	return matched ? { valid: true, eventId: id } : fail('signature_mismatch');
}
