import { DomainError } from '../errors';
import { canReserve, totalsByCurrency, type LedgerEntry } from '../budget';
import { audit, notify } from './audit';
import { one, q, tx, type Db } from './db';

/**
 * Reserve trong giao dịch theo giới hạn task/agent/workspace; settle actual và giải phóng phần dư.
 * Timeout giữ phần cần đối soát, không giải phóng tùy tiện (đặc tả mục 18, AT08).
 */
export type ReserveInput = {
  workspace_id: string;
  amount_minor: number;
  currency: string;
  provider: string;
  task_id?: string | null;
  run_id?: string | null;
  step_run_id?: string | null;
  agent_id?: string | null;
  experiment_id?: string | null;
  request_id?: string | null;
  note?: string;
};

type BudgetRow = { id: string; scope_type: string; scope_id: string | null; period: string; limit_minor: number; currency: string };

function periodStart(period: string, now = new Date()): Date | null {
  // Ngày, tháng theo giờ Việt Nam (UTC+7) cho bản triển khai đầu
  const vn = new Date(now.getTime() + 7 * 3_600_000);
  if (period === 'daily') return new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate()) - 7 * 3_600_000);
  if (period === 'monthly') return new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), 1) - 7 * 3_600_000);
  return null;
}

async function committedFor(db: Db, ws: string, b: BudgetRow): Promise<number> {
  const scopeCol = b.scope_type === 'task' ? 'task_id' : b.scope_type === 'agent' ? 'agent_id' : b.scope_type === 'experiment' ? 'experiment_id' : null;
  const start = periodStart(b.period);
  const params: unknown[] = [ws, b.currency];
  let where = `workspace_id = $1 and currency = $2`;
  if (scopeCol) {
    params.push(b.scope_id);
    where += ` and ${scopeCol} = $${params.length}`;
  }
  const all = await q<LedgerEntry & { created_at: Date }>(db, `select id, entry_type, amount_minor, currency, reservation_id, created_at from cost_ledger where ${where}`, params);
  // reservation còn mở tính mọi thời điểm; actual và refund chỉ tính trong kỳ
  const open = totalsByCurrency(all)[b.currency]?.reserved_open ?? 0;
  const inPeriod = start ? all.filter((r) => new Date(r.created_at) >= start) : all;
  const spent = inPeriod.reduce((s, r) => s + (r.entry_type === 'actual' ? Number(r.amount_minor) : r.entry_type === 'refunded' ? -Number(r.amount_minor) : 0), 0);
  return spent + open;
}

export async function reserveCost(db: Db, input: ReserveInput, actorId?: string | null): Promise<{ reservation_id: string }> {
  return tx(db, async (c) => {
    await c.query(`select pg_advisory_xact_lock(hashtext('cost:' || $1))`, [input.workspace_id]);
    const budgets = await q<BudgetRow>(
      c,
      `select id, scope_type, scope_id, period, limit_minor, currency from budgets
        where workspace_id = $1 and currency = $2 and (
          scope_type = 'workspace'
          or (scope_type = 'task' and scope_id = $3)
          or (scope_type = 'agent' and scope_id = $4)
          or (scope_type = 'experiment' and scope_id = $5))`,
      [input.workspace_id, input.currency, input.task_id ?? null, input.agent_id ?? null, input.experiment_id ?? null],
    );
    // ngân sách riêng của task (per_task_budget) lưu ở tasks.budget_minor
    if (input.task_id) {
      const t = await one<{ budget_minor: number | null; currency: string | null }>(c, `select budget_minor, currency from tasks where id = $1 and workspace_id = $2`, [input.task_id, input.workspace_id]);
      if (t?.budget_minor != null && (t.currency ?? input.currency) === input.currency) {
        budgets.push({ id: 'task-inline', scope_type: 'task', scope_id: input.task_id, period: 'total', limit_minor: Number(t.budget_minor), currency: input.currency });
      }
    }
    for (const b of budgets) {
      const committed = await committedFor(c, input.workspace_id, b);
      if (!canReserve(Number(b.limit_minor), committed, input.amount_minor)) {
        throw new DomainError('budget_exceeded', `Vượt ngân sách ${scopeLabel(b)}: đã cam kết ${committed}, cần thêm ${input.amount_minor}, hạn mức ${b.limit_minor} ${b.currency}`, {
          details: { budget: b, committed, requested: input.amount_minor },
        });
      }
    }
    const row = await one<{ id: string }>(
      c,
      `insert into cost_ledger (workspace_id, entry_type, provider, request_id, amount_minor, currency, task_id, run_id, step_run_id, agent_id, experiment_id, note)
       values ($1,'reserved',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
      [input.workspace_id, input.provider, input.request_id ?? null, input.amount_minor, input.currency, input.task_id ?? null, input.run_id ?? null, input.step_run_id ?? null, input.agent_id ?? null, input.experiment_id ?? null, input.note ?? null],
    );
    return { reservation_id: row!.id };
  }).catch(async (e) => {
    if (e instanceof DomainError && e.code === 'budget_exceeded') {
      await notify(db, { workspace_id: input.workspace_id, kind: 'budget_exceeded', severity: 'warning', title: 'Vượt ngân sách: đã chặn bước trả phí', body: e.message, entity_type: input.run_id ? 'run' : 'task', entity_id: (input.run_id ?? input.task_id) ?? undefined, link: input.run_id ? `/agents/runs/${input.run_id}` : undefined, user_id: actorId ?? null });
    }
    throw e;
  });
}

function scopeLabel(b: BudgetRow) {
  const s = b.scope_type === 'workspace' ? 'workspace' : b.scope_type === 'agent' ? 'agent' : b.scope_type === 'task' ? 'nhiệm vụ' : 'thử nghiệm';
  const p = b.period === 'daily' ? 'ngày' : b.period === 'monthly' ? 'tháng' : 'tổng';
  return `${s} (${p})`;
}

/** Settle: ghi actual (hoặc ước tính có nhãn nếu provider không trả actual) và giải phóng phần dư. */
export async function settleCost(db: Db, reservationId: string, r: { actual_minor: number | null; request_id?: string | null; note?: string }) {
  return tx(db, async (c) => {
    const res = await one<any>(c, `select * from cost_ledger where id = $1 and entry_type = 'reserved' for update`, [reservationId]);
    if (!res) throw new DomainError('not_found', 'Không thấy khoản reserve');
    const done = await one<{ n: number }>(c, `select count(*)::int n from cost_ledger where reservation_id = $1 and entry_type in ('actual','released')`, [reservationId]);
    if (done!.n > 0) return; // idempotent: đã settle
    const isEstimate = r.actual_minor == null;
    const actual = isEstimate ? Number(res.amount_minor) : r.actual_minor!;
    await c.query(
      `insert into cost_ledger (workspace_id, entry_type, provider, request_id, reservation_id, amount_minor, currency, is_estimate, task_id, run_id, step_run_id, agent_id, experiment_id, note, is_demo)
       values ($1,'actual',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [res.workspace_id, res.provider, r.request_id ?? res.request_id, reservationId, actual, res.currency, isEstimate, res.task_id, res.run_id, res.step_run_id, res.agent_id, res.experiment_id, r.note ?? (isEstimate ? 'Nhà cung cấp không trả chi phí thực, ghi theo ước tính' : null), res.is_demo],
    );
    const remainder = Number(res.amount_minor) - actual;
    if (remainder > 0) {
      await c.query(
        `insert into cost_ledger (workspace_id, entry_type, provider, reservation_id, amount_minor, currency, task_id, run_id, step_run_id, agent_id, experiment_id, note, is_demo)
         values ($1,'released',$2,$3,$4,$5,$6,$7,$8,$9,$10,'Giải phóng phần dư sau khi settle',$11)`,
        [res.workspace_id, res.provider, reservationId, remainder, res.currency, res.task_id, res.run_id, res.step_run_id, res.agent_id, res.experiment_id, res.is_demo],
      );
    }
  });
}

/** Giải phóng toàn bộ reservation khi chắc chắn provider chưa tạo tài nguyên (không dùng cho timeout). */
export async function releaseCost(db: Db, reservationId: string, note = 'Huỷ trước khi gọi nhà cung cấp') {
  return tx(db, async (c) => {
    const res = await one<any>(c, `select * from cost_ledger where id = $1 and entry_type = 'reserved' for update`, [reservationId]);
    if (!res) return;
    const done = await one<{ n: number }>(c, `select count(*)::int n from cost_ledger where reservation_id = $1 and entry_type in ('actual','released')`, [reservationId]);
    if (done!.n > 0) return;
    await c.query(
      `insert into cost_ledger (workspace_id, entry_type, provider, reservation_id, amount_minor, currency, task_id, run_id, step_run_id, agent_id, experiment_id, note, is_demo)
       values ($1,'released',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [res.workspace_id, res.provider, reservationId, res.amount_minor, res.currency, res.task_id, res.run_id, res.step_run_id, res.agent_id, res.experiment_id, note, res.is_demo],
    );
  });
}

export async function costSummary(db: Db, workspaceId: string, filter: { run_id?: string; task_id?: string; agent_id?: string } = {}) {
  const params: unknown[] = [workspaceId];
  let where = 'workspace_id = $1';
  for (const [k, v] of Object.entries(filter)) {
    if (!v) continue;
    params.push(v);
    where += ` and ${k} = $${params.length}`;
  }
  const rows = await q<LedgerEntry & { is_estimate: boolean }>(db, `select id, entry_type, amount_minor, currency, reservation_id, is_estimate from cost_ledger where ${where}`, params);
  const totals = totalsByCurrency(rows);
  const hasEstimate = rows.some((r) => r.entry_type === 'actual' && r.is_estimate);
  return { totals: Object.values(totals), has_estimate: hasEstimate };
}

export { audit };
