import type { IDataObject } from 'n8n-workflow';

import type { ApiResponse } from './transport';

export const DEFAULT_WAIT_SECONDS = 120;
export const MAX_WAIT_SECONDS = 600;
export const MIN_WAIT_SECONDS = 5;
/** Never poll the API faster than this, whatever retry_after_seconds says. */
export const MIN_POLL_INTERVAL_SECONDS = 5;

export interface WaitOutcome {
	/** The last claim detail received, with waited_seconds and polls added. Undefined if none arrived. */
	detail: IDataObject | undefined;
	/** True when the gate left `pending` before the budget ran out. */
	settled: boolean;
	waitedSeconds: number;
	polls: number;
	/** Set when the last poll was rate-limited and nothing newer arrived. */
	rateLimited: ApiResponse | undefined;
}

export interface WaitDeps {
	fetchDetail: () => Promise<ApiResponse>;
	sleep: (ms: number) => Promise<void>;
	now: () => number;
}

function gateState(detail: IDataObject): string | undefined {
	const gate = detail.gate;
	return typeof gate === 'object' && gate !== null ? String((gate as IDataObject).state) : undefined;
}

function retryHint(detail: IDataObject): number | null {
	const gate = detail.gate as IDataObject | undefined;
	const hint = gate?.retry_after_seconds;
	return typeof hint === 'number' && Number.isFinite(hint) ? hint : null;
}

/**
 * Poll one claim until its gate leaves `pending` or the budget is spent: an immediate read, then at
 * least five seconds apart, honouring the API's retry_after_seconds and any Retry-After on 429.
 * Budget exhaustion is not an error; the caller reports the last detail with gate.state still
 * `pending` so a workflow can branch on it. The API decides the gate; nothing is inferred locally.
 */
export async function waitForVerdict(budgetSeconds: number, deps: WaitDeps): Promise<WaitOutcome> {
	const started = deps.now();
	const deadline = started + budgetSeconds * 1000;
	const elapsed = () => (deps.now() - started) / 1000;
	const remaining = () => Math.max(0, (deadline - deps.now()) / 1000);
	let detail: IDataObject | undefined;
	let rateLimited: ApiResponse | undefined;
	let polls = 0;
	const finish = (settled: boolean): WaitOutcome => ({
		detail: detail === undefined ? undefined : { ...detail, waited_seconds: elapsed(), polls },
		settled,
		waitedSeconds: elapsed(),
		polls,
		rateLimited,
	});
	while (remaining() > 0) {
		polls++;
		const response = await deps.fetchDetail();
		if (response.status === 429) {
			rateLimited = response;
		} else {
			detail = response.body;
			rateLimited = undefined;
			if (gateState(detail) !== 'pending') return finish(true);
		}
		const requested = rateLimited ? rateLimited.retryAfterSeconds : detail ? retryHint(detail) : null;
		const delay = Math.max(MIN_POLL_INTERVAL_SECONDS, requested ?? 0);
		if (delay > remaining()) break;
		await deps.sleep(delay * 1000);
	}
	return finish(false);
}
