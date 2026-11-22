import { getAdapter, type Adapter } from '@tva/adapters';
import type { Capability } from '@tva/contracts';
import { DomainError } from '../errors';
import { one, q, type Db } from './db';

export type ConnectionRow = {
  id: string;
  workspace_id: string;
  provider: string;
  account_label: string | null;
  capabilities: Record<string, { supported?: boolean; verified?: boolean; message?: string }>;
  status: string;
  secret_ref: string | null;
  is_mock: boolean;
};

/** Mock chỉ được dùng ở workspace demo hoặc môi trường test; tách hoàn toàn khỏi chế độ thật. */
export function mockAllowed(workspaceIsDemo: boolean): boolean {
  return workspaceIsDemo || process.env.APP_ENV === 'test';
}

export function capabilityVerified(conn: Pick<ConnectionRow, 'status' | 'capabilities'> | null | undefined, cap: Capability): boolean {
  if (!conn || conn.status !== 'connected') return false;
  const c = conn.capabilities?.[cap];
  return !!(c?.supported && c?.verified);
}

/**
 * Tìm kết nối có capability đã xác minh. Ưu tiên connection_id chỉ định (kênh), sau đó kết nối thật,
 * cuối cùng mới tới mock (chỉ khi được phép). Không có thì báo capability_missing, không giả lập.
 */
export async function resolveCapability(
  db: Db,
  workspaceId: string,
  cap: Capability,
  opts: { connection_id?: string | null } = {},
): Promise<{ adapter: Adapter; connection: ConnectionRow }> {
  const ws = await one<{ is_demo: boolean }>(db, `select is_demo from workspaces where id = $1`, [workspaceId]);
  if (!ws) throw new DomainError('not_found', 'Workspace không tồn tại');
  const rows = await q<ConnectionRow>(
    db,
    `select * from connections where workspace_id = $1 and ($2::uuid is null or id = $2) and status = 'connected'
      order by is_mock asc, updated_at desc`,
    [workspaceId, opts.connection_id ?? null],
  );
  for (const c of rows) {
    if (!capabilityVerified(c, cap)) continue;
    if (c.is_mock && !mockAllowed(ws.is_demo)) continue;
    const adapter = getAdapter(c.provider);
    if (!adapter) continue;
    if (adapter.is_mock !== c.is_mock) continue;
    return { adapter, connection: c };
  }
  throw new DomainError('capability_missing', `Chưa có kết nối đã xác minh cho chức năng "${cap}"`, { details: { capability: cap } });
}

/** Kiểm tra kết nối: gọi adapter.test và lưu kết quả từng capability. */
export async function testConnection(db: Db, workspaceId: string, connectionId: string) {
  const c = await one<ConnectionRow>(db, `select * from connections where id = $1 and workspace_id = $2`, [connectionId, workspaceId]);
  if (!c) throw new DomainError('not_found', 'Kết nối không tồn tại');
  const adapter = getAdapter(c.provider);
  if (!adapter) throw new DomainError('business_rule', `Không có adapter cho nhà cung cấp ${c.provider}`);
  const ws = await one<{ is_demo: boolean }>(db, `select is_demo from workspaces where id = $1`, [workspaceId]);
  if (adapter.is_mock && !mockAllowed(!!ws?.is_demo)) throw new DomainError('business_rule', 'Adapter mô phỏng chỉ dùng trong workspace demo hoặc môi trường test');
  const result = await adapter.test({ workspace_id: workspaceId, connection: c });
  const now = new Date().toISOString();
  const caps = Object.fromEntries(Object.entries(result).map(([k, v]) => [k, { ...v, checked_at: now }]));
  const anyVerified = Object.values(result).some((v) => v?.verified);
  const status = anyVerified ? 'connected' : c.status === 'disabled' ? 'disabled' : 'not_connected';
  const row = await one(
    db,
    `update connections set capabilities = $3, last_checked_at = now(), last_check_result = $3, status = $4, updated_at = now(), revision = revision + 1
      where id = $1 and workspace_id = $2 returning *`,
    [connectionId, workspaceId, JSON.stringify(caps), status],
  );
  return row;
}
