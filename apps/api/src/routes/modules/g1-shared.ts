/**
 * G1 · hàm dùng chung cho lead: chuẩn hoá liên hệ, chấm điểm theo bộ quy tắc đang hiệu lực, chia lead (routeLead của domain
 * + lịch đội cho SLA), trạng thái SLA, gợi ý trùng (lọc theo quyền), chuyển bản ghi thành DTO (che liên hệ theo quyền).
 * Hàm nhận `q` của transaction gọi được trong ctx.tx; hàm nhận `ctx` gọi NGOÀI ctx.tx.
 */
import type { Queryable } from "@taki/db";
import { DomainError, LEAD_STATUS_LABELS, SOURCE_LABELS } from "@taki/contracts";
import {
  addBusinessMinutes, businessMinutesBetween, DEFAULT_SCORE_RULES, fold, leadFacts, LEAD_FACT_LABELS, localParts, newId, normalizeEmail, normalizePhone, routeLead, scoreLead, slaState,
  type RoutingMember, type RoutingRule, type ScoreResult, type ScoreRuleSet, type WorkCalendar
} from "@taki/domain";
import { writeOutbox } from "@taki/runtime";
import type { Ctx } from "../../context";
import { iso } from "../../http";
import { leadVisibilitySql, customerVisibilitySql, maskContactFields } from "../../lib/access";
import { teamCalendar } from "../../lib/crm";
import { notify } from "../../lib/notify";
import { lite, type MemberLite } from "../../lib/common";

export const OPEN_STATUSES = ["assigned", "verifying", "qualified", "nurturing"] as const;
export const LEAD_STATUSES = ["needs_info", "new", "assigned", "verifying", "qualified", "converted", "unqualified", "nurturing", "unreachable", "merged"] as const;
export const LEAD_SOURCES = ["form", "csv", "manual", "event", "affiliate", "connector", "referral"] as const;
export const DEFAULT_ACCEPT_MINUTES = 15;
export const DEFAULT_FIRST_CONTACT_MINUTES = 30;

/** Trường qualification theo loại lead (đặc tả mục 7). "unknown" = Chưa biết (hợp lệ, không bắt nhập dữ liệu giả). */
export const QUALIFICATION_FIELDS: Record<"b2c" | "b2b", { key: string; label: string }[]> = {
  b2c: [
    { key: "goal", label: "Mục tiêu học" },
    { key: "fit", label: "Mức độ phù hợp" },
    { key: "schedule", label: "Lịch tham gia" }
  ],
  b2b: [
    { key: "problem", label: "Vấn đề kinh doanh" },
    { key: "decision_role", label: "Vai trò trong quyết định" },
    { key: "company_size", label: "Quy mô doanh nghiệp" },
    { key: "scope", label: "Phạm vi triển khai" },
    { key: "timing", label: "Thời điểm" },
    { key: "budget", label: "Ngân sách (nếu khách đã cung cấp)" }
  ]
};

export const DECISION_ROLE_LABELS: Record<string, string> = { decision_maker: "Người quyết định", influencer: "Người ảnh hưởng", user: "Người sử dụng", unknown: "Chưa biết" };

/** Truy vấn ngoài transaction dưới dạng Queryable (mỗi câu một transaction ngắn, có RLS). */
export function qOf(ctx: Ctx): Queryable {
  return { query: async (sql, params) => ({ rows: (await ctx.q(sql, params)) as any[] }) };
}

export function actorOfCtx(ctx: Ctx) {
  return { tenant_id: ctx.tenant.id, member_id: ctx.member.id, trace_id: ctx.traceId, now: ctx.nowIso(), tz: ctx.tenant.timezone || "Asia/Ho_Chi_Minh" };
}
export type G1Actor = ReturnType<typeof actorOfCtx>;

// ---------------------------------------------------------------- Liên hệ

export interface ContactCheck {
  phone: string | null;
  phone_norm: string | null;
  phone_raw: string | null;
  email: string | null;
  email_norm: string | null;
  field_errors: Record<string, string>;
  has_valid: boolean;
}

/** Chuẩn hoá điện thoại/email; giá trị đã nhập nhưng sai định dạng trả lỗi cạnh trường; giữ giá trị gốc để đối chiếu. */
export function checkContact(phone: string | null | undefined, email: string | null | undefined): ContactCheck {
  const fe: Record<string, string> = {};
  const p = (phone ?? "").trim();
  const e = (email ?? "").trim();
  const ph = p ? normalizePhone(p) : null;
  const em = e ? normalizeEmail(e) : null;
  if (ph && !ph.ok) fe.phone = ph.error ?? "Số điện thoại không hợp lệ";
  if (em && !em.ok) fe.email = em.error ?? "Email chưa đúng định dạng";
  return {
    phone: ph?.ok ? p : null,
    phone_norm: ph?.ok ? ph.e164 : null,
    phone_raw: p || null,
    email: em?.ok ? e : null,
    email_norm: em?.ok ? em.normalized : null,
    field_errors: fe,
    has_valid: Boolean(ph?.ok || em?.ok)
  };
}

/** Văn bản thuần, cắt khoảng trắng; ô bắt đầu bằng ký tự công thức được giữ nguyên dạng chữ (chỉ chống công thức khi xuất CSV). */
export function clean(v: unknown, max = 500): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim();
  return s ? s.slice(0, max) : null;
}

export function leadSearchText(l: { code: string; full_name?: string | null; org_name?: string | null; email?: string | null; phone_norm?: string | null; phone_raw?: string | null; phone?: string | null }): string {
  return fold(`${l.code} ${l.full_name ?? ""} ${l.org_name ?? ""} ${l.email ?? ""} ${l.phone_norm ?? ""} ${l.phone_raw ?? l.phone ?? ""}`);
}

export function normUtm(utm: Record<string, string> | null | undefined): Record<string, string> {
  return Object.fromEntries(Object.entries(utm ?? {}).map(([k, v]) => [k, fold(String(v)).replace(/\s+/g, "-")]));
}

// ---------------------------------------------------------------- Điểm lead

export async function activeRuleSet(q: Queryable): Promise<{ id: string | null; rs: ScoreRuleSet; activated_at: string | null }> {
  const r = (await q.query<any>("SELECT id, version, fit_max, engagement_max, rules, activated_at FROM scoring_rule_sets WHERE status = 'active' ORDER BY version DESC LIMIT 1")).rows[0];
  if (!r) return { id: null, rs: { version: 0, fit_max: 60, engagement_max: 40, rules: DEFAULT_SCORE_RULES }, activated_at: null };
  return { id: r.id, rs: { version: r.version, fit_max: r.fit_max, engagement_max: r.engagement_max, rules: r.rules }, activated_at: iso(r.activated_at) };
}

export function computeScore(l: { kind: string; source: string; product_interest: string | null; need: string | null; region: string | null; qualification?: any; engagement?: any; status?: string }, rs: ScoreRuleSet): ScoreResult | null {
  if (l.status === "needs_info") return null;
  return scoreLead(leadFacts({ kind: l.kind, source: l.source, product_interest: l.product_interest, need: l.need, region: l.region, qualification: l.qualification ?? {}, engagement: l.engagement ?? {} }), rs, LEAD_FACT_LABELS);
}

/** Tính lại và lưu điểm (score_version + scored_at); không tăng version bản ghi (điểm là dữ liệu suy ra, không phải sửa của người dùng). */
export async function storeScore(q: Queryable, leadId: string, sc: ScoreResult | null, at: string) {
  await q.query("UPDATE leads SET score = $2, score_fit = $3, score_engagement = $4, score_version = $5, score_reasons = $6, score_missing = $7, scored_at = $8 WHERE id = $1", [
    leadId, sc?.score ?? null, sc?.fit ?? null, sc?.engagement ?? null, sc?.version ?? null, JSON.stringify(sc?.reasons ?? []), JSON.stringify(sc?.missing ?? []), sc ? at : null
  ]);
}

// ---------------------------------------------------------------- SLA

export interface SlaPart { due_at: string | null; done_at: string | null; state: string; business_minutes: number | null }
export interface SlaInfo { state: string; kind: "accept" | "first_contact" | null; due_at: string | null; breached_at: string | null; accept: SlaPart; first_contact: SlaPart }

const SLA_CLOSED = new Set(["converted", "unqualified", "merged", "needs_info"]);

/** Trạng thái SLA (nhận lead → liên hệ lần đầu). Thời gian làm việc tính theo lịch đội (ngoài giờ, nghỉ trưa, ngày nghỉ không tính). */
export function slaInfo(l: Record<string, any>, nowIso: string, cal?: WorkCalendar): SlaInfo {
  const assigned = iso(l.assigned_at);
  const acceptDue = iso(l.accept_due_at);
  const accepted = iso(l.accepted_at);
  const attemptDue = iso(l.first_attempt_due_at);
  const attempt = iso(l.first_attempt_at);
  const breached = iso(l.sla_breached_at);
  const bm = (a: string | null, b: string | null) => (a && b && cal ? businessMinutesBetween(a, b, cal) : null);
  const accept: SlaPart = { due_at: acceptDue, done_at: accepted, state: l.owner_id && assigned ? slaState(acceptDue, accepted, nowIso, assigned) : "not_applicable", business_minutes: bm(assigned, accepted) };
  const first: SlaPart = { due_at: attemptDue, done_at: attempt, state: l.owner_id && assigned ? slaState(attemptDue, attempt, nowIso, assigned) : "not_applicable", business_minutes: bm(assigned, attempt) };
  const closed = SLA_CLOSED.has(l.status);
  if (!l.owner_id || !assigned) return { state: breached ? "breached" : "not_applicable", kind: null, due_at: null, breached_at: breached, accept, first_contact: first };
  if (!accepted && !closed) return { state: accept.state, kind: "accept", due_at: acceptDue, breached_at: breached, accept, first_contact: first };
  if (!attempt && !closed) return { state: first.state, kind: "first_contact", due_at: attemptDue, breached_at: breached, accept, first_contact: first };
  if (closed && (!accepted || !attempt)) return { state: breached ? "breached" : "not_applicable", kind: null, due_at: null, breached_at: breached, accept, first_contact: first };
  const st = accept.state === "breached" || first.state === "breached" ? "breached" : "met";
  return { state: st, kind: null, due_at: null, breached_at: breached, accept, first_contact: first };
}

// ---------------------------------------------------------------- Chia lead

export interface RoutingPlan {
  owner_id: string | null;
  team_id: string | null;
  rule_id: string | null;
  rule_name: string | null;
  reason: string;
  queue_reason: string | null;
  duty_member_id: string | null;
  skipped: { member_id: string; why: string }[];
  next_cursor: number | null;
  accept_minutes: number;
  first_contact_minutes: number;
  accept_due_at: string | null;
  first_attempt_due_at: string | null;
  calendar: WorkCalendar;
  existing_owner_id: string | null;
}

export interface RoutingInputLead { kind: string; product_interest: string | null; region: string | null; source: string; phone_norm?: string | null; email_norm?: string | null }

/** Năng lực nhận lead (đã xác nhận) + nghỉ phép đồng bộ + tải đang mở của mọi thành viên. */
export async function loadRoutingMembers(q: Queryable, today: string): Promise<(RoutingMember & { display_name: string; kind: string; leave: { starts_on: string; ends_on: string } | null })[]> {
  const members = (await q.query<any>("SELECT id, display_name, team_id, status, kind, accepts_leads, lead_capacity, skills, regions FROM members WHERE kind = 'employee'")).rows;
  const leaves = (await q.query<any>("SELECT member_id, starts_on::text AS starts_on, ends_on::text AS ends_on FROM member_leaves WHERE starts_on <= $1 AND ends_on >= $1", [today])).rows;
  const open = (await q.query<any>(`SELECT owner_id, count(*)::int AS n FROM leads WHERE owner_id IS NOT NULL AND status IN ('assigned','verifying','qualified','nurturing') GROUP BY owner_id`)).rows;
  const leaveMap = new Map(leaves.map((l) => [l.member_id, { starts_on: String(l.starts_on).slice(0, 10), ends_on: String(l.ends_on).slice(0, 10) }]));
  const openMap = new Map(open.map((o) => [o.owner_id, Number(o.n)]));
  return members.map((m) => ({
    id: m.id, display_name: m.display_name, kind: m.kind, team_id: m.team_id, status: m.status, accepts_leads: Boolean(m.accepts_leads), on_leave: leaveMap.has(m.id), leave: leaveMap.get(m.id) ?? null,
    open_leads: openMap.get(m.id) ?? 0, lead_capacity: Number(m.lead_capacity ?? 0), skills: m.skills ?? [], regions: m.regions ?? []
  }));
}

export async function loadRules(q: Queryable, onlyActive = true): Promise<any[]> {
  return (await q.query<any>(`SELECT * FROM routing_rules ${onlyActive ? "WHERE active" : ""} ORDER BY priority, created_at`)).rows;
}

export function toDomainRule(r: any): RoutingRule {
  return { id: r.id, name: r.name, priority: r.priority, active: r.active, conditions: r.conditions ?? {}, target_team_id: r.target_team_id, strategy: r.strategy, weights: r.weights ?? {}, duty_member_id: r.duty_member_id };
}

/** Chủ quan hệ khách hàng đang có (liên hệ đã biết khớp điện thoại/email) để ưu tiên giữ quan hệ. */
export async function existingRelationshipOwner(q: Queryable, phoneNorm: string | null | undefined, emailNorm: string | null | undefined): Promise<string | null> {
  if (!phoneNorm && !emailNorm) return null;
  const r = (await q.query<any>(
    `SELECT cu.owner_id FROM (SELECT ${contactCustomerSql("c")} AS customer_id FROM contacts c
       WHERE c.merged_into_id IS NULL AND c.phone_shared = false AND ((c.phone_norm IS NOT NULL AND c.phone_norm = $1) OR (c.email_norm IS NOT NULL AND lower(c.email_norm) = lower($2)))) x
     JOIN customers cu ON cu.id = x.customer_id WHERE cu.merged_into_id IS NULL AND cu.owner_id IS NOT NULL
     ORDER BY cu.updated_at DESC LIMIT 1`, [phoneNorm ?? "", emailNorm ?? ""])).rows[0];
  return r?.owner_id ?? null;
}

/** Lập phương án chia (không ghi): luật khớp đầu tiên + năng lực đã xác nhận + nghỉ phép + hạn mức; hạn SLA theo lịch đội. */
export async function planRouting(q: Queryable, lead: RoutingInputLead, nowIso: string, tz: string, opts: { existing_owner_id?: string | null; rules?: any[] } = {}): Promise<RoutingPlan> {
  const today = localParts(nowIso, tz).date;
  const rules = opts.rules ?? (await loadRules(q));
  const members = await loadRoutingMembers(q, today);
  const keep = rules.some((r) => r.keep_existing_relationship);
  const existing = opts.existing_owner_id !== undefined ? opts.existing_owner_id : keep ? await existingRelationshipOwner(q, lead.phone_norm, lead.email_norm) : null;
  const cursors = Object.fromEntries(rules.map((r) => [r.id, Number(r.cursor ?? 0)]));
  const d = routeLead({ kind: lead.kind, product_interest: lead.product_interest, region: lead.region, source: lead.source, existing_owner_id: existing }, rules.map(toDomainRule), members, cursors);
  const rule = d.rule_id ? rules.find((r) => r.id === d.rule_id) : d.owner_id ? rules.find((r) => r.target_team_id === d.team_id) : null;
  const acceptMin = Number(rule?.accept_minutes ?? DEFAULT_ACCEPT_MINUTES);
  const firstMin = Number(rule?.first_contact_minutes ?? DEFAULT_FIRST_CONTACT_MINUTES);
  const cal = await teamCalendar(q, d.team_id);
  return {
    owner_id: d.owner_id, team_id: d.team_id, rule_id: d.rule_id, rule_name: rule?.name ?? null, reason: d.reason, queue_reason: d.queue_reason, duty_member_id: d.duty_member_id, skipped: d.skipped, next_cursor: d.next_cursor,
    accept_minutes: acceptMin, first_contact_minutes: firstMin, accept_due_at: d.owner_id ? addBusinessMinutes(nowIso, acceptMin, cal) : null, first_attempt_due_at: d.owner_id ? addBusinessMinutes(nowIso, firstMin, cal) : null, calendar: cal, existing_owner_id: existing
  };
}

/** Ghi kết quả chia: chủ sở hữu + hạn SLA (hoặc hàng chờ có lý do + người trực), lịch sử chủ sở hữu, outbox LeadAssigned, thông báo. */
export async function applyRouting(q: Queryable, a: { tenant_id: string; member_id: string | null; trace_id: string; now: string }, lead: { id: string; code: string; team_id?: string | null }, plan: RoutingPlan): Promise<{ owner_id: string | null; queued: boolean; version: number }> {
  if (plan.owner_id) {
    const r = await q.query<{ version: number }>(
      `UPDATE leads SET owner_id = $2, team_id = $3, status = CASE WHEN status = 'new' THEN 'assigned' ELSE status END, assigned_at = $4, accepted_at = NULL, accept_due_at = $5, first_attempt_due_at = $6,
         routing_rule_id = $7, queue_reason = NULL, duty_member_id = NULL, sla_breached_at = NULL, updated_at = $4, version = version + 1 WHERE id = $1 RETURNING version`,
      [lead.id, plan.owner_id, plan.team_id, a.now, plan.accept_due_at, plan.first_attempt_due_at, plan.rule_id]
    );
    if (plan.rule_id && plan.next_cursor !== null) await q.query("UPDATE routing_rules SET cursor = $2 WHERE id = $1", [plan.rule_id, plan.next_cursor]);
    await q.query("INSERT INTO lead_owner_history (id, tenant_id, lead_id, kind, from_owner_id, to_owner_id, reason, rule_id, changed_by, changed_at) VALUES ($1,$2,$3,'routed',NULL,$4,$5,$6,$7,$8)", [newId("loh"), a.tenant_id, lead.id, plan.owner_id, plan.reason, plan.rule_id, a.member_id ?? "system", a.now]);
    const version = r.rows[0]?.version ?? 1;
    await writeOutbox(q, { tenant_id: a.tenant_id, aggregate_type: "lead", aggregate_id: lead.id, aggregate_version: version, type: "LeadAssigned", payload: { lead_id: lead.id, owner_id: plan.owner_id, rule_id: plan.rule_id, kind: "routed" }, correlation_id: a.trace_id, actor_ref: a.member_id ?? "system", at: a.now });
    await notify(q, { tenant_id: a.tenant_id, member_ids: [plan.owner_id], kind: "lead_assigned", title: `Lead ${lead.code} được chia cho bạn, cần nhận`, body: plan.accept_due_at ? `Hạn nhận theo lịch làm việc của đội: ${plan.accept_due_at}` : null, link: `/leads/${lead.id}`, object_type: "lead", object_id: lead.id, actor_member_id: a.member_id, priority: "high", dedupe_key: `lead_assigned:${lead.id}:${version}`, at: a.now });
    return { owner_id: plan.owner_id, queued: false, version };
  }
  const why = plan.queue_reason ?? "Chưa chia được";
  const detail = plan.skipped.length ? `${why}. Bỏ qua: ${plan.skipped.map((s) => s.why).join("; ")}` : why;
  const r = await q.query<{ version: number }>(
    "UPDATE leads SET owner_id = NULL, team_id = COALESCE($2, team_id), queue_reason = $3, duty_member_id = $4, routing_rule_id = $5, updated_at = $6, version = version + 1 WHERE id = $1 RETURNING version",
    [lead.id, plan.team_id, detail.slice(0, 1000), plan.duty_member_id, plan.rule_id, a.now]
  );
  await q.query("INSERT INTO lead_owner_history (id, tenant_id, lead_id, kind, from_owner_id, to_owner_id, reason, rule_id, changed_by, changed_at) VALUES ($1,$2,$3,'queued',NULL,NULL,$4,$5,$6,$7)", [newId("loh"), a.tenant_id, lead.id, detail.slice(0, 1000), plan.rule_id, a.member_id ?? "system", a.now]);
  if (plan.duty_member_id) await notify(q, { tenant_id: a.tenant_id, member_ids: [plan.duty_member_id], kind: "lead_queued", title: `Lead ${lead.code} vào hàng chờ, cần bạn chia`, body: why, link: `/leads/${lead.id}`, object_type: "lead", object_id: lead.id, actor_member_id: a.member_id, priority: "high", dedupe_key: `lead_queued:${lead.id}:${r.rows[0]?.version ?? 1}`, at: a.now });
  return { owner_id: null, queued: true, version: r.rows[0]?.version ?? 1 };
}

/** Khách hàng của một người liên hệ: trực tiếp (cá nhân) hoặc qua quan hệ người - doanh nghiệp (tổ chức). */
export function contactCustomerSql(alias: string): string {
  return `COALESCE(${alias}.customer_id, (SELECT a.customer_id FROM account_contacts ac JOIN accounts a ON a.id = ac.account_id WHERE ac.contact_id = ${alias}.id ORDER BY ac.is_primary DESC, ac.created_at LIMIT 1))`;
}

// ---------------------------------------------------------------- Gợi ý trùng (lọc theo quyền)

export interface DupCandidate { type: "lead" | "contact"; id: string; code: string | null; name: string; org_name?: string | null; owner_id: string | null; status: string | null; match_on: ("phone" | "email")[]; shared_contact: boolean; customer_id?: string | null; contact_masked?: boolean; phone?: string | null; email?: string | null }

/**
 * Tìm lead và người liên hệ trùng điện thoại/email trong CÙNG doanh nghiệp (RLS). Chỉ trả chi tiết bản ghi người dùng đọc được;
 * phần ngoài quyền chỉ trả số lượng (không tên, không mã) để không tiết lộ hồ sơ (AC04). Gọi NGOÀI ctx.tx.
 */
export async function findDuplicates(ctx: Ctx, c: { phone_norm: string | null; email_norm: string | null; exclude_ids?: string[] }): Promise<{ candidates: DupCandidate[]; hidden_count: number; total: number }> {
  if (!c.phone_norm && !c.email_norm) return { candidates: [], hidden_count: 0, total: 0 };
  const ex = c.exclude_ids ?? [];
  const leads = await ctx.q<any>(
    `SELECT l.id, l.code, l.full_name, l.org_name, l.owner_id, l.status, l.phone, l.email, l.phone_norm, l.email_norm FROM leads l
     WHERE l.merged_into_id IS NULL AND l.status <> 'merged' AND NOT (l.id = ANY($3))
       AND ((l.phone_norm IS NOT NULL AND l.phone_norm = $1) OR (l.email_norm IS NOT NULL AND lower(l.email_norm) = lower($2)))`,
    [c.phone_norm ?? "", c.email_norm ?? "", ex]
  );
  const contacts = await ctx.q<any>(
    `SELECT y.*, cu.code AS customer_code, cu.owner_id FROM (SELECT c.id, c.display_name, ${contactCustomerSql("c")} AS customer_id, c.phone_shared, c.phone, c.email, c.phone_norm, c.email_norm FROM contacts c
       WHERE c.merged_into_id IS NULL AND ((c.phone_norm IS NOT NULL AND c.phone_norm = $1) OR (c.email_norm IS NOT NULL AND lower(c.email_norm) = lower($2)))) y
     LEFT JOIN customers cu ON cu.id = y.customer_id`,
    [c.phone_norm ?? "", c.email_norm ?? ""]
  );
  let visibleLeads = new Set<string>();
  if (leads.length && (ctx.has("lead.read") || ctx.scope === "shared_only")) {
    const params: unknown[] = [leads.map((l) => l.id)];
    visibleLeads = new Set((await ctx.q<{ id: string }>(`SELECT l.id FROM leads l WHERE l.id = ANY($1) AND ${leadVisibilitySql(ctx, "l", params)}`, params)).map((r) => r.id));
  }
  let visibleCustomers = new Set<string>();
  const custIds = [...new Set(contacts.map((x) => x.customer_id).filter(Boolean))];
  if (custIds.length && ctx.has("customer.read")) {
    const params: unknown[] = [custIds];
    visibleCustomers = new Set((await ctx.q<{ id: string }>(`SELECT c.id FROM customers c WHERE c.id = ANY($1) AND ${customerVisibilitySql(ctx, "c", params)}`, params)).map((r) => r.id));
  }
  const matchOn = (r: any): ("phone" | "email")[] => [
    ...(c.phone_norm && r.phone_norm === c.phone_norm ? (["phone"] as const) : []),
    ...(c.email_norm && r.email_norm && String(r.email_norm).toLowerCase() === c.email_norm.toLowerCase() ? (["email"] as const) : [])
  ];
  const sharedPhone = leads.filter((l) => l.phone_norm && l.phone_norm === c.phone_norm).length + contacts.filter((x) => x.phone_norm === c.phone_norm).length > 1;
  const out: DupCandidate[] = [];
  let hidden = 0;
  for (const l of leads) {
    if (!visibleLeads.has(l.id)) { hidden++; continue; }
    const m = maskContactFields(ctx, { phone: l.phone, email: l.email });
    out.push({ type: "lead", id: l.id, code: l.code, name: l.full_name ?? l.org_name ?? l.code, org_name: l.org_name, owner_id: l.owner_id, status: l.status, match_on: matchOn(l), shared_contact: sharedPhone || contacts.some((x) => x.phone_shared && x.phone_norm === l.phone_norm), phone: m.phone, email: m.email, contact_masked: m.contact_masked });
  }
  for (const x of contacts) {
    if (!x.customer_id || !visibleCustomers.has(x.customer_id)) { hidden++; continue; }
    const m = maskContactFields(ctx, { phone: x.phone, email: x.email });
    out.push({ type: "contact", id: x.id, code: x.customer_code ?? null, name: x.display_name, owner_id: x.owner_id ?? null, status: null, match_on: matchOn(x), shared_contact: Boolean(x.phone_shared) || sharedPhone, customer_id: x.customer_id, phone: m.phone, email: m.email, contact_masked: m.contact_masked });
  }
  return { candidates: out, hidden_count: hidden, total: leads.length + contacts.length };
}

// ---------------------------------------------------------------- Tra cứu nhãn

export interface RefMaps { products: Map<string, { id: string; name: string; sku: string }>; campaigns: Map<string, { id: string; name: string; code: string }>; teams: Map<string, { id: string; name: string; code: string; lead_member_id: string | null }>; rules: Map<string, { id: string; name: string }> }

export async function loadRefs(ctx: Ctx): Promise<RefMaps> {
  const [products, campaigns, teams, rules] = await Promise.all([
    ctx.q<any>("SELECT id, name, sku FROM products"),
    ctx.q<any>("SELECT id, name, code FROM campaigns"),
    ctx.q<any>("SELECT id, name, code, lead_member_id FROM teams"),
    ctx.q<any>("SELECT id, name FROM routing_rules")
  ]);
  return {
    products: new Map(products.map((p) => [p.id, p])),
    campaigns: new Map(campaigns.map((c) => [c.id, c])),
    teams: new Map(teams.map((t) => [t.id, t])),
    rules: new Map(rules.map((r) => [r.id, r]))
  };
}

export function sourceLabel(source: string, system: string | null): string {
  const base = SOURCE_LABELS[source] ?? source;
  const sys: Record<string, string> = { website_form: "Form website", event_checkin: "Check-in sự kiện", zalo_form: "Form Zalo OA", fb_lead_ads: "Quảng cáo Facebook", affiliate_portal: "Cổng đối tác", csv_import: "Tệp CSV", manual: "Nhập tay" };
  return system && sys[system] && sys[system] !== base ? `${base} · ${sys[system]}` : base;
}

/** Quyền sửa theo phạm vi (khớp access.ts editByScope + người trực + chia sẻ 'edit'). share_edit lấy từ truy vấn. */
export function canEditRow(ctx: Ctx, l: { owner_id: string | null; team_id: string | null; duty_member_id: string | null; share_edit?: boolean }): boolean {
  if (!ctx.has("lead.edit")) return false;
  if (ctx.scope === "tenant") return true;
  if ((ctx.scope === "own" || ctx.scope === "team") && l.owner_id === ctx.member.id) return true;
  if (ctx.scope === "team" && l.team_id && ctx.ledTeamIds.includes(l.team_id)) return true;
  if (l.duty_member_id === ctx.member.id) return true;
  return Boolean(l.share_edit);
}

/** Biểu thức SQL: lead được chia sẻ quyền sửa cho người xem. */
export function shareEditSql(ctx: Ctx, alias: string, params: unknown[]): string {
  params.push(ctx.member.id);
  const me = `$${params.length}`;
  params.push(ctx.teamIds);
  const teams = `$${params.length}`;
  params.push(ctx.nowIso());
  const now = `$${params.length}`;
  return `EXISTS (SELECT 1 FROM record_shares rs WHERE rs.object_type = 'lead' AND rs.object_id = ${alias}.id AND rs.access = 'edit' AND rs.revoked_at IS NULL AND (rs.expires_at IS NULL OR rs.expires_at > ${now}) AND (rs.member_id = ${me} OR rs.team_id = ANY(${teams})))`;
}

/** DTO danh sách/chi tiết: liên hệ che theo quyền (máy chủ không gửi giá trị gốc khi không được xem). */
export function leadRowDto(ctx: Ctx, l: Record<string, any>, refs: RefMaps, members: Map<string, MemberLite>, nowIso: string) {
  const masked = maskContactFields(ctx, { phone: l.phone, email: l.email, phone_raw: l.phone_raw ?? null });
  const sla = slaInfo(l, nowIso);
  const canEdit = canEditRow(ctx, l as any);
  const mine = l.owner_id === ctx.member.id;
  return {
    id: l.id,
    code: l.code,
    kind: l.kind,
    full_name: l.full_name,
    org_name: l.org_name,
    title: l.title ?? null,
    display_name: l.full_name ?? l.org_name ?? l.code,
    phone: masked.phone,
    email: masked.email,
    contact_masked: masked.contact_masked,
    has_valid_contact: Boolean(l.phone_norm || l.email_norm),
    region: l.region,
    source: l.source,
    source_system: l.source_system,
    source_label: sourceLabel(l.source, l.source_system),
    campaign: l.campaign_id ? refs.campaigns.get(l.campaign_id) ?? { id: l.campaign_id, name: l.campaign_id, code: l.campaign_id } : null,
    need: l.need,
    product: l.product_interest ? refs.products.get(l.product_interest) ?? { id: l.product_interest, name: l.product_interest, sku: "" } : null,
    owner: lite(members, l.owner_id),
    team: l.team_id ? refs.teams.get(l.team_id) ?? null : null,
    duty_member: lite(members, l.duty_member_id),
    status: l.status,
    status_label: LEAD_STATUS_LABELS[l.status] ?? l.status,
    status_reason: l.status_reason ?? null,
    queue_reason: l.queue_reason ?? null,
    score: l.score ?? null,
    score_version: l.score_version ?? null,
    scored_at: iso(l.scored_at),
    sla,
    received_at: iso(l.received_at),
    assigned_at: iso(l.assigned_at),
    accepted_at: iso(l.accepted_at),
    next_action: l.next_action ?? null,
    next_action_due_at: iso(l.next_action_due_at),
    is_test: Boolean(l.is_test),
    converted_opportunity_id: l.converted_opportunity_id ?? null,
    version: l.version,
    can: {
      edit: canEdit,
      accept: ctx.has("lead.accept") && ((mine && !l.accepted_at && ["new", "assigned"].includes(l.status)) || (!l.owner_id && l.status === "new")),
      assign: ctx.has("lead.assign") && canEdit && !["converted", "merged", "needs_info"].includes(l.status)
    }
  };
}

export function assertLeadPerm(ctx: Ctx) {
  if (!ctx.has("lead.read") && ctx.scope !== "shared_only") throw new DomainError("SCOPE_DENIED", "Bạn không có quyền xem lead");
}

/** Thành viên nhận việc: còn hoạt động, không nghỉ phép hôm nay. MEMBER_INACTIVE nếu không đủ điều kiện. */
export async function assertMemberCanReceive(q: Queryable, memberId: string, today: string): Promise<any> {
  const m = (await q.query<any>("SELECT id, display_name, team_id, status, accepts_leads, lead_capacity, kind FROM members WHERE id = $1", [memberId])).rows[0];
  if (!m || m.kind !== "employee") throw new DomainError("VALIDATION_FAILED", "Người nhận không hợp lệ", { fieldErrors: { owner_id: "Không tìm thấy người nhận trong doanh nghiệp" } });
  if (m.status === "left" || m.status === "locked") throw new DomainError("MEMBER_INACTIVE", `${m.display_name} đã nghỉ việc hoặc bị khoá; không nhận lead mới`, { context: { member_id: m.id, reason: m.status } });
  const leave = (await q.query<any>("SELECT starts_on::text AS s, ends_on::text AS e FROM member_leaves WHERE member_id = $1 AND starts_on <= $2 AND ends_on >= $2 LIMIT 1", [memberId, today])).rows[0];
  if (leave || m.status === "on_leave") throw new DomainError("MEMBER_INACTIVE", `${m.display_name} đang nghỉ phép${leave ? ` (${String(leave.s).slice(0, 10)} đến ${String(leave.e).slice(0, 10)})` : ""}; không nhận lead mới`, { context: { member_id: m.id, reason: "on_leave" } });
  const open = (await q.query<any>("SELECT count(*)::int AS n FROM leads WHERE owner_id = $1 AND status IN ('assigned','verifying','qualified','nurturing')", [memberId])).rows[0]?.n ?? 0;
  return { ...m, open_leads: Number(open) };
}
