import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestMethods,
	ILoadOptionsFunctions,
	IWebhookFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';

export const BASE_URL = 'https://reseeko.com';
export const HTTP_TIMEOUT_MS = 15000;
export const ULID = /^[0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{26}$/;

export type Context = IExecuteFunctions | IHookFunctions | ILoadOptionsFunctions | IWebhookFunctions;

export interface ApiResponse {
	status: number;
	body: IDataObject;
	retryAfterSeconds: number | null;
}

export interface RequestInput {
	method: IHttpRequestMethods;
	path: string;
	body?: IDataObject;
	qs?: IDataObject;
	headers?: IDataObject;
	/** Statuses that are returned to the caller instead of being thrown. */
	accept?: number[];
	itemIndex?: number;
}

/** Parse a Retry-After header: delta-seconds or an HTTP date. Anything else is null. */
export function retryAfter(value: unknown, now = Date.now()): number | null {
	if (typeof value !== 'string') return null;
	if (/^\d+$/.test(value)) {
		const seconds = Number(value);
		return Number.isSafeInteger(seconds) ? seconds : null;
	}
	if (!/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)) return null;
	const date = Date.parse(value);
	return Number.isFinite(date) ? Math.max(0, Math.ceil((date - now) / 1000)) : null;
}

function isObject(value: unknown): value is IDataObject {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Human-readable message for a non-2xx body, following the API error schemas. */
export function errorMessage(status: number, body: unknown, retry: number | null): string {
	if (isObject(body)) {
		if (status === 422 && isObject(body.errors)) {
			const fields = Object.entries(body.errors)
				.map(([field, messages]) => `${field}: ${Array.isArray(messages) ? String(messages[0]) : String(messages)}`)
				.join('; ');
			if (fields !== '') return fields;
		}
		if (typeof body.message === 'string' && body.message !== '') {
			return status === 429 && retry !== null ? `${body.message} (retry after ${retry} s)` : body.message;
		}
	}
	switch (status) {
		case 401:
			return "That key didn't work — copy it again from Settings → API & Zapier.";
		case 404:
			return 'Reseeko did not find that record for this workspace.';
		case 409:
			return 'This step reused a previous claim ID with different details. The original claim was kept.';
		case 429:
			return retry === null ? 'Rate limit exceeded.' : `Rate limit exceeded; retry after ${retry} s.`;
		default:
			return status >= 500 ? 'Reseeko is temporarily unavailable.' : `The Reseeko API request failed (HTTP ${status}).`;
	}
}

/**
 * One authenticated request against the Reseeko API. The credential adds the bearer key and the
 * Reseeko-Schema: 1 declaration; responses must echo Reseeko-Schema: 1 or they are rejected as a
 * schema mismatch, so a stale client never misreads a newer contract. Non-2xx statuses throw a
 * NodeApiError unless listed in `accept`. Redirects are never followed.
 */
export async function reseekoRequest(this: Context, input: RequestInput): Promise<ApiResponse> {
	const options = {
		method: input.method,
		url: BASE_URL + input.path,
		headers: { Accept: 'application/json', ...(input.headers ?? {}) },
		body: input.body,
		qs: input.qs,
		json: true,
		timeout: HTTP_TIMEOUT_MS,
		disableFollowRedirect: true,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
	};
	const response = (await this.helpers.httpRequestWithAuthentication.call(this, 'reseekoApi', options)) as {
		statusCode: number;
		headers: Record<string, unknown>;
		body: unknown;
	};
	const status = response.statusCode;
	const schema = response.headers['reseeko-schema'];
	const retry = retryAfter(response.headers['retry-after']);
	const body: unknown = response.body;
	const accepted = status >= 200 && status < 300 ? true : (input.accept ?? []).includes(status);
	if (!accepted) {
		throw new NodeApiError(this.getNode(), (isObject(body) ? body : { body }) as JsonObject, {
			message: errorMessage(status, body, retry),
			description:
				status === 409
					? "Change the step's title or fields, or recreate the step, to submit a different claim."
					: status === 429
						? 'Reseeko rate-limited this workspace. Wait and retry.'
						: undefined,
			httpCode: String(status),
			itemIndex: input.itemIndex,
		});
	}
	if (schema !== '1' || !isObject(body)) {
		throw new NodeApiError(this.getNode(), { status, body } as JsonObject, {
			message: 'The Reseeko API response did not match the supported schema.',
			description: 'This node supports Reseeko-Schema 1. Update the node if the API has moved on.',
			httpCode: String(status),
			itemIndex: input.itemIndex,
		});
	}
	return { status, body, retryAfterSeconds: retry };
}
