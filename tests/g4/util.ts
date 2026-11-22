import { findBinary, localAdapters } from '@tva/adapters';
import { executeRun } from '@tva/workflows';
import type { Pool } from '@tva/domain';
import { WS } from '../factories';

export const HAS_LOCAL_TOOLS = !!findBinary('ffmpeg') && !!findBinary('ffprobe');

/** Thêm kết nối dựng video và đọc giọng tại máy vào workspace demo của test. */
export async function addLocalConnections(pool: Pool, ws = WS) {
  const now = new Date().toISOString();
  for (const a of localAdapters) {
    const r = await a.test({ workspace_id: ws });
    const caps = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, { ...v, checked_at: now }]));
    const ok = Object.values(r).some((v) => v?.verified);
    await pool.query(`insert into connections (workspace_id, provider, account_label, capabilities, status) values ($1,$2,$3,$4,$5)`, [ws, a.id, a.label, JSON.stringify(caps), ok ? 'connected' : 'not_connected']);
  }
}

/** Chạy run tới khi kết thúc (gọi lại engine cho các lần thử lại). */
export async function runToEnd(pool: Pool, runId: string, max = 20) {
  let r = { status: 'running' } as { status: string; reason?: string };
  for (let i = 0; i < max; i++) {
    r = await executeRun(pool, runId, { workerId: 'test' });
    if (['succeeded', 'failed', 'canceled'].includes(r.status)) return r;
  }
  return r;
}

export const IDEM = () => ({ 'idempotency-key': `test-${Math.random().toString(36).slice(2)}-${Date.now()}` });
