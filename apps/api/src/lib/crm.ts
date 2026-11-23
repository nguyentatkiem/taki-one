/**
 * Hàm nghiệp vụ dùng chung giữa các nhóm (đặc tả mục 7, 8, 9, 10). Mọi hàm nhận q của transaction (gọi được trong ctx.tx).
 * - nextCode: cấp mã hiển thị tăng dần theo doanh nghiệp (khoá dòng code_sequences).
 * - createOpportunity: tạo cơ hội + lịch sử giai đoạn + outbox (dùng cho chuyển đổi lead, tạo tay, tái mua).
 * - contactability: kiểm tra quyền liên hệ + danh sách chặn NGAY TẠI THỜI ĐIỂM GỬI/LẬP VIỆC (AC17).
 * - opportunityFacts: dữ kiện cho điều kiện chuyển giai đoạn (báo giá hợp lệ, bằng chứng chấp nhận).
 * - teamCalendar: lịch làm việc của đội cho SLA.
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { DEFAULT_CALENDAR, fold, newId, type OpportunityFacts, type WorkCalendar } from "@taki/domain";
import { writeOutbox } from "@taki/runtime";

export async function nextCode(q: Queryable, tenantId: string, prefix: string, width = 3): Promise<string> {
  const r = await q.query<{ v: number }>(
    "INSERT INTO code_sequences (tenant_id, prefix, next_value) VALUES ($1, $2, 2) ON CONFLICT (tenant_id, prefix) DO UPDATE SET next_value = code_sequences.next_value + 1 RETURNING next_value - 1 AS v",
    [tenantId, prefix]
  );
  return `${prefix}-${String(r.rows[0].v).padStart(width, "0")}`;
}

export interface Actor { tenant_id: string; member_id: string; trace_id: string; now: string }

export interface NewOpportunity {
  customer_id: string;
  contact_id?: string | null;
  account_id?: string | null;
  pipeline_id: string;
  stage_id?: string | null;
  owner_id: string;
  team_id?: string | null;
  name: string;
  product_interest?: string | null;
  need?: string | null;
  amount?: string | null;
  currency?: string;
  expected_close_date?: string | null;
  next_action?: string | null;
  next_action_due_at?: string | null;
  source_lead_id?: string | null;
  original_opportunity_id?: string | null;
  renewal_reason?: string | null;
  is_test?: boolean;
}

/** Tạo cơ hội ở giai đoạn đầu (hoặc stage_id chỉ định hợp lệ). Cơ hội mở bắt buộc có người phụ trách và bước tiếp có hạn khi pipeline yêu cầu. */
export async function createOpportunity(q: Queryable, a: Actor, o: NewOpportunity): Promise<{ id: string; code: string; stage_id: string }> {
  const pl = (await q.query<{ id: string; require_next_action: boolean; active: boolean }>("SELECT id, require_next_action, active FROM pipelines WHERE id = $1", [o.pipeline_id])).rows[0];
  if (!pl || !pl.active) throw new DomainError("VALIDATION_FAILED", "Pipeline không tồn tại hoặc đã ngừng", { fieldErrors: { pipeline_id: "Không hợp lệ" } });
  const stages = (await q.query<{ id: string; position: number; is_won: boolean; is_lost: boolean; probability: string }>("SELECT id, position, is_won, is_lost, probability FROM pipeline_stages WHERE pipeline_id = $1 AND active ORDER BY position", [o.pipeline_id])).rows;
  const stage = o.stage_id ? stages.find((s) => s.id === o.stage_id && !s.is_won && !s.is_lost) : stages.find((s) => !s.is_won && !s.is_lost);
  if (!stage) throw new DomainError("VALIDATION_FAILED", "Giai đoạn khởi đầu không hợp lệ", { fieldErrors: { stage_id: "Không hợp lệ" } });
  if (pl.require_next_action && (!o.next_action?.trim() || !o.next_action_due_at)) throw new DomainError("VALIDATION_FAILED", "Cơ hội đang mở phải có bước tiếp và hạn thực hiện", { fieldErrors: { next_action: "Bắt buộc", next_action_due_at: "Bắt buộc" } });
  const owner = (await q.query<{ status: string; team_id: string | null }>("SELECT status, team_id FROM members WHERE id = $1", [o.owner_id])).rows[0];
  if (!owner) throw new DomainError("VALIDATION_FAILED", "Người phụ trách không hợp lệ", { fieldErrors: { owner_id: "Không hợp lệ" } });
  if (owner.status === "left" || owner.status === "locked") throw new DomainError("MEMBER_INACTIVE");
  const cust = (await q.query<{ display_name: string }>("SELECT display_name FROM customers WHERE id = $1", [o.customer_id])).rows[0];
  if (!cust) throw new DomainError("NOT_FOUND", "Không thấy khách hàng");
  const id = newId("opp");
  const code = await nextCode(q, a.tenant_id, "OPP");
  await q.query(
    `INSERT INTO opportunities (id, tenant_id, code, name, customer_id, contact_id, account_id, pipeline_id, stage_id, owner_id, team_id, product_interest, need, amount, currency, expected_close_date,
       next_action, next_action_due_at, status, stage_entered_at, last_activity_at, source_lead_id, original_opportunity_id, renewal_reason, is_test, search_text, created_by, created_at, updated_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,'open',$19,$19,$20,$21,$22,$23,$24,$25,$19,$19,1)`,
    [id, a.tenant_id, code, o.name, o.customer_id, o.contact_id ?? null, o.account_id ?? null, o.pipeline_id, stage.id, o.owner_id, o.team_id ?? owner.team_id, o.product_interest ?? null, o.need ?? null, o.amount ?? null, o.currency ?? "VND", o.expected_close_date ?? null,
      o.next_action ?? null, o.next_action_due_at ?? null, a.now, o.source_lead_id ?? null, o.original_opportunity_id ?? null, o.renewal_reason ?? null, Boolean(o.is_test), fold(`${code} ${o.name} ${cust.display_name}`), a.member_id]
  );
  await q.query("INSERT INTO opportunity_stage_history (id, tenant_id, opportunity_id, from_stage_id, to_stage_id, amount, probability, changed_by, changed_at, note) VALUES ($1,$2,$3,NULL,$4,$5,$6,$7,$8,'Tạo cơ hội')", [newId("osh"), a.tenant_id, id, stage.id, o.amount ?? null, stage.probability, a.member_id, a.now]);
  await writeOutbox(q, { tenant_id: a.tenant_id, aggregate_type: "opportunity", aggregate_id: id, aggregate_version: 1, type: "OpportunityStageChanged", payload: { opportunity_id: id, from_stage_id: null, to_stage_id: stage.id }, correlation_id: a.trace_id, actor_ref: a.member_id, at: a.now });
  return { id, code, stage_id: stage.id };
}

export interface Contactability { allowed: boolean; reason: string | null; consent_status: string; suppressed: boolean }

/**
 * Kiểm tra quyền liên hệ tại thời điểm gửi: danh sách chặn còn hiệu lực (theo kênh/mục đích hoặc toàn bộ) → chặn;
 * marketing cần đồng ý 'granted' còn hiệu lực; chăm sóc/giao dịch bị chặn khi khách đã từ chối/rút lại cho đúng kênh + mục đích.
 * Một danh sách đã chuẩn bị hôm qua không phải quyền để gửi hôm nay: luôn đọc lại từ CSDL.
 */
export async function contactability(q: Queryable, t: { customer_id?: string | null; contact_id?: string | null; lead_id?: string | null; channel: string; purpose: string }): Promise<Contactability> {
  const ids = [t.customer_id ?? "", t.contact_id ?? "", t.lead_id ?? ""];
  const sup = (await q.query<{ reason: string }>(
    `SELECT reason FROM suppressions WHERE lifted_at IS NULL AND (customer_id = $1 OR contact_id = $2 OR lead_id = $3) AND (channel IS NULL OR channel = $4) AND (purpose IS NULL OR purpose = $5) LIMIT 1`,
    [...ids, t.channel, t.purpose]
  )).rows[0];
  const consent = (await q.query<{ status: string }>(
    `SELECT status FROM consents WHERE superseded_at IS NULL AND (customer_id = $1 OR contact_id = $2 OR lead_id = $3) AND channel = $4 AND purpose = $5 ORDER BY recorded_at DESC LIMIT 1`,
    [...ids, t.channel, t.purpose]
  )).rows[0];
  const status = consent?.status ?? "unknown";
  if (sup) return { allowed: false, reason: `Khách đang trong danh sách chặn: ${sup.reason}`, consent_status: status, suppressed: true };
  if (status === "denied" || status === "withdrawn") return { allowed: false, reason: "Khách đã từ chối hoặc rút lại đồng ý cho kênh và mục đích này", consent_status: status, suppressed: false };
  if (t.purpose === "marketing" && status !== "granted") return { allowed: false, reason: "Gửi tiếp thị cần khách đồng ý rõ ràng (chưa có đồng ý)", consent_status: status, suppressed: false };
  return { allowed: true, reason: null, consent_status: status, suppressed: false };
}

/** Dữ kiện điều kiện giai đoạn: báo giá hợp lệ (approved/issued/accepted còn hạn) và bằng chứng chấp nhận. */
export async function opportunityFacts(q: Queryable, opp: Record<string, any>, today: string): Promise<OpportunityFacts> {
  const qv = (await q.query<{ status: string; valid_until: string | null }>(
    "SELECT qv.status, qv.valid_until::text AS valid_until FROM quote_versions qv JOIN quotes qu ON qu.id = qv.quote_id WHERE qu.opportunity_id = $1 AND qv.status IN ('approved','issued','accepted')",
    [opp.id]
  )).rows;
  const valid = qv.some((v) => v.status === "accepted" || !v.valid_until || v.valid_until >= today);
  const accepted = qv.some((v) => v.status === "accepted") || Boolean(opp.won_evidence && opp.won_evidence.approved_by);
  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
  return {
    next_action: opp.next_action ?? null,
    next_action_due_at: iso(opp.next_action_due_at),
    amount: opp.amount === null || opp.amount === undefined ? null : String(opp.amount),
    expected_close_date: opp.expected_close_date ? String(opp.expected_close_date instanceof Date ? opp.expected_close_date.toISOString().slice(0, 10) : opp.expected_close_date).slice(0, 10) : null,
    need: opp.need ?? null,
    product_interest: opp.product_interest ?? null,
    decision_maker_contact_id: opp.decision_maker_contact_id ?? null,
    decision_maker_state: opp.decision_maker_state ?? null,
    has_valid_quote: valid,
    has_acceptance_evidence: accepted
  };
}

export async function teamCalendar(q: Queryable, teamId: string | null): Promise<WorkCalendar> {
  if (!teamId) return DEFAULT_CALENDAR;
  const t = (await q.query<{ timezone: string; work_calendar: any }>("SELECT timezone, work_calendar FROM teams WHERE id = $1", [teamId])).rows[0];
  if (!t) return DEFAULT_CALENDAR;
  const c = t.work_calendar ?? {};
  return { timezone: t.timezone || DEFAULT_CALENDAR.timezone, days: c.days ?? DEFAULT_CALENDAR.days, start: c.start ?? DEFAULT_CALENDAR.start, end: c.end ?? DEFAULT_CALENDAR.end, breaks: c.breaks ?? DEFAULT_CALENDAR.breaks, holidays: c.holidays ?? [] };
}

/** Thành viên đang nghỉ phép (đồng bộ nhân sự) tại ngày. */
export async function membersOnLeave(q: Queryable, memberIds: string[], date: string): Promise<Set<string>> {
  if (!memberIds.length) return new Set();
  const rows = (await q.query<{ member_id: string }>("SELECT member_id FROM member_leaves WHERE member_id = ANY($1) AND starts_on <= $2 AND ends_on >= $2", [memberIds, date])).rows;
  return new Set(rows.map((r) => r.member_id));
}
