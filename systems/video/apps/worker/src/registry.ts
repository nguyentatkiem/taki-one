import type { Job, Pool } from '@tva/domain';

/** Handler job phải idempotent: hàng đợi có thể giao lặp. */
export type JobHandler = (job: Job, ctx: { pool: Pool; workerId: string }) => Promise<unknown>;
export type Ticker = { name: string; everyMs: number; run: (ctx: { pool: Pool; workerId: string }) => Promise<void> };

export const handlers = new Map<string, JobHandler>();
export const tickers: Ticker[] = [];

export function registerHandler(kind: string, fn: JobHandler) {
  handlers.set(kind, fn);
}
export function registerTicker(t: Ticker) {
  tickers.push(t);
}
