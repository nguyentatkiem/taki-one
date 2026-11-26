/**
 * G7 dùng chung: dựng ngữ cảnh quyền cho job nền (ACL TẠI LÚC CHẠY), retrieval cho AI CHỈ qua lib/access.ts,
 * kiểm tra lại quyền đọc từng nguồn khi hiển thị lịch sử (thu hồi quyền có hiệu lực cả với nội dung đã lưu, AC20).
 */
import type { FastifyRequest } from "fastify";
import type { Db, Queryable } from "@taki/db";
import { DomainError, zAiOutput, type AiOutput } from "@taki/contracts";
import { newId, type Clock } from "@taki/domain";
import type { AiBundle, LeadRec, CustomerRec, ContactRec, OppRec, ActivityRec, MessageRec, QuoteRec, ProductRec, ConsentRec, SuppressionRec, HandoffRec } from "@taki/ai";
import { buildCtx, type Ctx } from "../../context";
import { loadConfig, type AppConfig } from "../../config";
import { iso, money } from "../../http";
import { membersLite } from "../../lib/common";
import { activityVisibilitySql, customerVisibilitySql, leadVisibilitySql, opportunityVisibilitySql, threadVisibilitySql } from "../../lib/access";

let CONFIG: AppConfig | null = null;
export function setG7Config(c: AppConfig) {
  CONFIG = c;
}
export function g7Config(): AppConfig {
  return CONFIG ?? (CONFIG = loadConfig());
}

/** Ngữ cảnh quyền của một thành viên cho job nền: membership còn hiệu lực, không khoá/nghỉ việc (buildCtx kiểm tra lại). */
export async function memberCtx(deps: { db: Db; clock: Clock }, tenantId: string, memberId: string, label: string): Promise<Ctx> {
  const ms = await deps.db.tq<{ user_id: string }>(tenantId, "SELECT user_id FROM memberships WHERE member_id = $1", [memberId]);
  if (!ms[0]) throw new DomainError("AUTH_REQUIRED", "Không tìm thấy tài khoản của người kích hoạt");
  const session = { id: `job:${label}`, user_id: ms[0].user_id, tenant_id: tenantId, mfa_verified_at: null, last_seen_at: null, created_at: deps.clock.nowIso() };
  return buildCtx({ id: `job_${label}` } as unknown as FastifyRequest, { db: deps.db, clock: deps.clock, config: g7Config() }, session);
}

/** Bộ chuyển ctx.q (trả rows) thành Queryable cho hàm lib nhận q (chỉ dùng NGOÀI ctx.tx). */
export function qOf(ctx: Ctx): Queryable {
  return { query: async (sql, params) => ({ rows: (await ctx.q(sql, params)) as any[] }) };
}

export function clip(s: string | null | undefined, n: number): string {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

// ---------------------------------------------------------------- Quyền đọc theo loại bản ghi (lô)

export type ReadType = "lead" | "customer" | "opportunity" | "contact" | "activity" | "message" | "quote" | "handoff" | "product" | "payment" | "report" | "account";

export async function readableIds(ctx: Ctx, type: ReadType, ids: string[]): Promise<Set<string>> {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return new Set();
  const p: unknown[] = [uniq];
  let sql: string | null = null;
  switch (type) {
    case "lead":
      if (!ctx.has("lead.read") && ctx.scope !== "shared_only") return new Set();
      sql = `SELECT l.id FROM leads l WHERE l.id = ANY($1) AND ${leadVisibilitySql(ctx, "l", p)}`;
      break;
    case "customer":
      if (!ctx.has("customer.read")) return new Set();
      sql = `SELECT c.id FROM customers c WHERE c.id = ANY($1) AND c.merged_into_id IS NULL AND ${customerVisibilitySql(ctx, "c", p)}`;
      break;
    case "opportunity":
      sql = `SELECT o.id FROM opportunities o WHERE o.id = ANY($1) AND ${opportunityVisibilitySql(ctx, "o", p)}`;
      break;
    case "contact":
      if (!ctx.has("customer.read")) return new Set();
      sql = `SELECT k.id FROM contacts k JOIN customers c ON c.id = k.customer_id OR c.id IN (SELECT a.customer_id FROM account_contacts ac JOIN accounts a ON a.id = ac.account_id WHERE ac.contact_id = k.id) WHERE k.id = ANY($1) AND ${customerVisibilitySql(ctx, "c", p)}`;
      break;
    case "activity":
      sql = `SELECT a.id FROM activities a WHERE a.id = ANY($1) AND ${activityVisibilitySql(ctx, "a", p)}`;
      break;
    case "message":
      sql = `SELECT m.id FROM inbox_messages m JOIN inbox_threads t ON t.id = m.thread_id WHERE m.id = ANY($1) AND ${threadVisibilitySql(ctx, "t", p)}`;
      break;
    case "quote":
      sql = `SELECT qv.id FROM quote_versions qv JOIN quotes q ON q.id = qv.quote_id JOIN opportunities o ON o.id = q.opportunity_id WHERE qv.id = ANY($1) AND ${opportunityVisibilitySql(ctx, "o", p)}`;
      break;
    case "handoff":
      sql = `SELECT h.id FROM handoffs h JOIN opportunities o ON o.id = h.opportunity_id WHERE h.id = ANY($1) AND ${opportunityVisibilitySql(ctx, "o", p)}`;
      break;
    case "product":
    case "report":
      return new Set(uniq);
    default:
      return new Set();
  }
  return new Set((await ctx.q<{ id: string }>(sql, p)).map((r) => r.id));
}

export async function canRead(ctx: Ctx, type: ReadType, id: string): Promise<boolean> {
  return (await readableIds(ctx, type, [id])).has(id);
}

/**
 * Lọc lại đầu ra AI đã lưu theo quyền HIỆN TẠI của người xem (AC20: thu hồi quyền → lịch sử hội thoại, bản nháp cũng không còn
 * hiển thị nội dung bản ghi đó). Ý nào trích nguồn không còn đọc được bị ẩn.
 */
export async function redactOutput(ctx: Ctx, raw: unknown): Promise<{ output: AiOutput | null; hidden: number }> {
  const parsed = zAiOutput.safeParse(raw);
  if (!parsed.success) return { output: null, hidden: 0 };
  const o = parsed.data;
  const byType = new Map<ReadType, string[]>();
  for (const s of o.sources) byType.set(s.record_type as ReadType, [...(byType.get(s.record_type as ReadType) ?? []), s.record_id]);
  const ok = new Set<string>();
  for (const [t, ids] of byType) for (const id of await readableIds(ctx, t, ids)) ok.add(id);
  const known = new Set(o.sources.map((s) => s.record_id));
  const fine = (ids: string[]) => ids.every((id) => !known.has(id) || ok.has(id)) && ids.some((id) => ok.has(id) || !known.has(id));
  const answer = o.answer.filter((a) => fine(a.source_ids));
  const priorities = o.priorities.filter((p) => fine(p.source_ids));
  const proposals = o.proposals.filter((p) => !p.source_ids.length || fine(p.source_ids));
  const hidden = o.answer.length - answer.length + (o.priorities.length - priorities.length) + (o.proposals.length - proposals.length);
  const sources = o.sources.filter((s) => ok.has(s.record_id));
  // Chuỗi tự do (phần thiếu, giới hạn, cờ) có thể nhắc mã/tên bản ghi đã mất quyền: bỏ các dòng đó
  const lost = o.sources.filter((s) => !ok.has(s.record_id));
  const needles = [...new Set(lost.flatMap((s) => [s.record_id, ...s.label.split(" · ").map((x) => x.trim()).filter((x) => x.length >= 4 && !/^v\d/.test(x))]))];
  const clean = (arr: string[]) => arr.filter((x) => !needles.some((n) => x.includes(n)));
  const extraHidden = lost.length ? o.missing.length - clean(o.missing).length + o.limits.length - clean(o.limits).length : 0;
  const total = hidden + extraHidden + (lost.length && !hidden ? lost.length : 0);
  const limits = total ? [...clean(o.limits), `Đã ẩn ${total} mục vì quyền truy cập bản ghi nguồn đã thay đổi sau thời điểm trả lời.`] : o.limits;
  const status = total && !answer.length && !priorities.length && o.status === "complete" ? "insufficient_data" : o.status;
  return { output: zAiOutput.parse({ ...o, status, answer, priorities, proposals, sources, missing: lost.length ? clean(o.missing) : o.missing, limits, flags: total ? [...clean(o.flags), "redacted_by_acl"] : o.flags }), hidden: total };
}

// ---------------------------------------------------------------- Retrieval cho AI (chỉ qua access.ts, theo người hỏi tại lúc chạy)

const LIMIT_OPP = 200;
const LIMIT_LEAD = 300;
const LIMIT_ACT = 300;
const LIMIT_MSG = 200;

export async function loadBundle(ctx: Ctx): Promise<AiBundle> {
  const now = ctx.nowIso();
  const since = new Date(ctx.now().getTime() - 120 * 86_400_000).toISOString();
  const limits: string[] = [];
  const op: unknown[] = [since];
  const opps = await ctx.q(
    `SELECT o.id, o.code, o.name, o.customer_id, c.display_name AS customer_name, o.contact_id, s.name AS stage_name, s.key AS stage_key, s.probability::text AS probability, o.status,
            o.amount::text AS amount, o.agreed_amount::text AS agreed_amount, o.currency, o.expected_close_date::text AS expected_close_date, o.next_action, o.next_action_due_at, o.owner_id, o.need,
            o.product_interest, p.name AS product_name, o.decision_maker_contact_id, o.decision_maker_state, o.last_activity_at, o.last_customer_reply_at, o.stage_entered_at, o.closed_at, pl.kind AS pipeline_kind, o.updated_at
       FROM opportunities o JOIN customers c ON c.id = o.customer_id JOIN pipeline_stages s ON s.id = o.stage_id JOIN pipelines pl ON pl.id = o.pipeline_id LEFT JOIN products p ON p.id = o.product_interest
      WHERE o.is_test = false AND (o.status = 'open' OR o.updated_at > $1 OR o.closed_at > $1) AND ${opportunityVisibilitySql(ctx, "o", op)}
      ORDER BY o.updated_at DESC LIMIT ${LIMIT_OPP + 1}`,
    op
  );
  if (opps.length > LIMIT_OPP) limits.push(`Chỉ dùng ${LIMIT_OPP} cơ hội cập nhật gần nhất trong phạm vi của bạn.`);
  const customers = ctx.has("customer.read")
    ? await (async () => {
        const cp: unknown[] = [];
        return ctx.q(`SELECT c.id, c.code, c.display_name, c.kind, c.lifecycle, c.owner_id, c.region, c.segment, c.updated_at FROM customers c WHERE c.merged_into_id IS NULL AND c.is_test = false AND ${customerVisibilitySql(ctx, "c", cp)} ORDER BY c.updated_at DESC LIMIT 300`, cp);
      })()
    : [];
  const custIds = [...new Set([...customers.map((c) => c.id), ...opps.map((o) => o.customer_id)])];
  const readableCustIds = new Set(customers.map((c) => c.id));
  // Người liên hệ: cá nhân (contacts.customer_id) hoặc gắn với doanh nghiệp của khách qua account_contacts (còn hiệu lực)
  const contactRows = custIds.length && ctx.has("customer.read")
    ? await ctx.q(
        `SELECT k.id, x.customer_id, k.display_name, k.title, (k.email IS NOT NULL AND k.email <> '') AS has_email, (k.phone_norm IS NOT NULL OR (k.phone IS NOT NULL AND k.phone <> '')) AS has_phone, k.updated_at, x.role, x.pri, x.main
           FROM contacts k JOIN (
             SELECT id AS contact_id, customer_id, NULL::text AS role, 0 AS pri, true AS main FROM contacts WHERE customer_id = ANY($1)
             UNION ALL
             SELECT ac.contact_id, a.customer_id, ac.role, CASE WHEN ac.is_primary THEN 2 ELSE 1 END AS pri, (a.parent_account_id IS NULL) AS main
               FROM account_contacts ac JOIN accounts a ON a.id = ac.account_id WHERE a.customer_id = ANY($1) AND (ac.valid_to IS NULL OR ac.valid_to >= $2::date)
           ) x ON x.contact_id = k.id
          WHERE k.merged_into_id IS NULL`,
        [[...readableCustIds], ctx.today()]
      )
    : [];
  const rank = (r: Record<string, any>) => Number(r.pri) * 10 + (r.main ? 5 : 0) + (["decision_maker", "champion", "influencer", "accountant", "technical"].includes(r.role) ? 2 : 0);
  const bestContact = new Map<string, Record<string, any>>();
  for (const r of contactRows) {
    const k = `${r.customer_id}:${r.id}`;
    const cur = bestContact.get(k);
    if (!cur || rank(r) > rank(cur)) bestContact.set(k, r);
  }
  const contacts = [...bestContact.values()].sort((a, b) => rank(b) - rank(a) || String(a.display_name).localeCompare(String(b.display_name)));
  let leads: any[] = [];
  if (ctx.has("lead.read") || ctx.scope === "shared_only") {
    const lp: unknown[] = [since];
    leads = await ctx.q(
      `SELECT l.id, l.code, l.full_name, l.org_name, l.title, l.kind, l.status, l.need, l.product_interest, p.name AS product_name, l.source, l.region, l.owner_id, l.assigned_at, l.accept_due_at, l.accepted_at,
              l.first_attempt_due_at, l.first_attempt_at, l.next_action, l.next_action_due_at, l.score, l.qualification, (l.phone_norm IS NOT NULL OR l.email_norm IS NOT NULL) AS has_contact, l.created_at, l.updated_at
         FROM leads l LEFT JOIN products p ON p.id = l.product_interest
        WHERE l.is_test = false AND l.status <> 'merged' AND (l.status NOT IN ('converted','unqualified') OR l.updated_at > $1) AND ${leadVisibilitySql(ctx, "l", lp)}
        ORDER BY l.updated_at DESC LIMIT ${LIMIT_LEAD + 1}`,
      lp
    );
    if (leads.length > LIMIT_LEAD) limits.push(`Chỉ dùng ${LIMIT_LEAD} lead cập nhật gần nhất.`);
  }
  const ap: unknown[] = [since];
  const acts = await ctx.q(
    `SELECT a.id, a.kind, a.subject, a.body, a.status, a.opportunity_id, a.customer_id, a.lead_id, a.owner_id, a.created_by, a.start_at, a.end_at, a.due_at, a.outcome, a.outcome_note, a.next_step, a.is_private, a.updated_at
       FROM activities a WHERE (a.status = 'planned' OR a.updated_at > $1) AND ${activityVisibilitySql(ctx, "a", ap)}
      ORDER BY COALESCE(a.start_at, a.due_at, a.updated_at) DESC LIMIT ${LIMIT_ACT + 1}`,
    ap
  );
  if (acts.length > LIMIT_ACT) limits.push(`Chỉ dùng ${LIMIT_ACT} hoạt động gần nhất.`);
  const mp: unknown[] = [ctx.member.id];
  const msgs = ctx.has("inbox.read")
    ? await ctx.q(
        `SELECT m.id, m.thread_id, t.channel, m.direction, m.body, m.status, t.customer_id, t.lead_id, t.contact_id, k.display_name AS contact_name, m.created_at
           FROM inbox_messages m JOIN inbox_threads t ON t.id = m.thread_id LEFT JOIN contacts k ON k.id = t.contact_id
          WHERE (m.status <> 'draft' OR m.author_member_id = $1) AND ${threadVisibilitySql(ctx, "t", mp)}
          ORDER BY m.created_at DESC LIMIT ${LIMIT_MSG + 1}`,
        mp
      )
    : [];
  if (msgs.length > LIMIT_MSG) limits.push(`Chỉ dùng ${LIMIT_MSG} tin nhắn gần nhất.`);
  const oppIds = opps.map((o) => o.id);
  const quotes = oppIds.length
    ? await ctx.q(
        `SELECT qv.id, qv.quote_id, q.code AS quote_code, q.opportunity_id, qv.version_no, qv.status, qv.net_before_tax::text AS net_before_tax, qv.discount_pct::text AS discount_pct, qv.total::text AS total, qv.tax_state,
                qv.valid_until::text AS valid_until, (q.current_version_id = qv.id) AS is_current, qv.updated_at
           FROM quote_versions qv JOIN quotes q ON q.id = qv.quote_id WHERE q.opportunity_id = ANY($1) ORDER BY qv.version_no`,
        [oppIds]
      )
    : [];
  const approvals = quotes.length
    ? await ctx.q("SELECT id, object_id, status, approver_member_ids, due_at FROM approval_requests WHERE object_type = 'quote_version' AND object_id = ANY($1) AND status = 'pending'", [quotes.map((q) => q.id)])
    : [];
  const consentCust = [...readableCustIds];
  const consents = consentCust.length ? await ctx.q("SELECT customer_id, contact_id, channel, purpose, status FROM consents WHERE superseded_at IS NULL AND customer_id = ANY($1) ORDER BY recorded_at DESC", [consentCust]) : [];
  const suppressions = consentCust.length ? await ctx.q("SELECT customer_id, contact_id, channel, purpose, reason FROM suppressions WHERE lifted_at IS NULL AND customer_id = ANY($1)", [consentCust]) : [];
  const handoffs = oppIds.length ? await ctx.q("SELECT h.id, h.opportunity_id, h.status, h.target_system, h.enrollment_state, h.package, h.order_link_id, COALESCE(h.completed_at, h.received_at, h.sent_at, h.created_at) AS updated_at FROM handoffs h WHERE h.opportunity_id = ANY($1)", [oppIds]) : [];
  const pays = handoffs.length && ctx.has("payment.read")
    ? await ctx.q("SELECT order_link_id, order_total::text AS order_total, net_received::text AS net_received, outstanding::text AS outstanding, as_of FROM payment_snapshots WHERE order_link_id = ANY($1)", [handoffs.map((h) => h.order_link_id).filter(Boolean)])
    : [];
  const products = await ctx.q<ProductRec & Record<string, any>>("SELECT id, name, sku, kind, segment FROM products WHERE active ORDER BY name");
  const names = await membersLite(ctx, [...opps.map((o) => o.owner_id), ...customers.map((c) => c.owner_id), ...leads.map((l) => l.owner_id), ...acts.map((a) => a.owner_id), ...approvals.flatMap((a) => a.approver_member_ids ?? [])]);
  const nm = (id: string | null) => (id ? names.get(id)?.display_name ?? null : null);
  const ts = (v: unknown) => iso(v) ?? now;
  const apr = new Map(approvals.map((a) => [a.object_id, a]));
  const pay = new Map(pays.map((p) => [p.order_link_id, p]));
  const commitments = (pkg: any): string[] => (Array.isArray(pkg?.commitments) ? pkg.commitments.map((c: any) => (typeof c === "string" ? c : c?.text ?? c?.label ?? c?.item ?? "")).filter(Boolean).slice(0, 10) : []);
  return {
    clock: { now, today: ctx.today(), timezone: ctx.member.timezone || ctx.tenant.timezone },
    viewer: { member_id: ctx.member.id, display_name: ctx.member.display_name, scope: ctx.scope },
    opportunities: opps.slice(0, LIMIT_OPP).map((o): OppRec => ({ ...o, amount: money(o.amount), agreed_amount: money(o.agreed_amount), owner_name: nm(o.owner_id), next_action_due_at: iso(o.next_action_due_at), last_activity_at: iso(o.last_activity_at), last_customer_reply_at: iso(o.last_customer_reply_at), stage_entered_at: iso(o.stage_entered_at), closed_at: iso(o.closed_at), updated_at: ts(o.updated_at), probability: money(o.probability) } as OppRec)),
    customers: customers.map((c): CustomerRec => ({ id: c.id, code: c.code, display_name: c.display_name, kind: c.kind, lifecycle: c.lifecycle, owner_id: c.owner_id, owner_name: nm(c.owner_id), region: c.region, segment: c.segment, updated_at: ts(c.updated_at) })),
    contacts: contacts.map((k): ContactRec => ({ id: k.id, customer_id: k.customer_id, display_name: k.display_name, title: k.title, role: k.role ?? null, has_email: Boolean(k.has_email), has_phone: Boolean(k.has_phone), updated_at: ts(k.updated_at) })),
    leads: leads.slice(0, LIMIT_LEAD).map((l): LeadRec => ({ ...l, owner_name: nm(l.owner_id), assigned_at: iso(l.assigned_at), accept_due_at: iso(l.accept_due_at), accepted_at: iso(l.accepted_at), first_attempt_due_at: iso(l.first_attempt_due_at), first_attempt_at: iso(l.first_attempt_at), next_action_due_at: iso(l.next_action_due_at), qualification: l.qualification ?? {}, has_contact: Boolean(l.has_contact), created_at: ts(l.created_at), updated_at: ts(l.updated_at) } as LeadRec)),
    activities: acts.slice(0, LIMIT_ACT).map((a): ActivityRec => ({ ...a, owner_name: nm(a.owner_id), start_at: iso(a.start_at), end_at: iso(a.end_at), due_at: iso(a.due_at), is_private: Boolean(a.is_private), updated_at: ts(a.updated_at) } as ActivityRec)),
    messages: msgs.slice(0, LIMIT_MSG).map((m): MessageRec => ({ ...m, created_at: ts(m.created_at) } as MessageRec)),
    quotes: quotes.map((q): QuoteRec => {
      const a = apr.get(q.id);
      return { ...q, net_before_tax: money(q.net_before_tax), discount_pct: money(q.discount_pct), total: money(q.total), is_current: Boolean(q.is_current), updated_at: ts(q.updated_at), approval: a ? { id: a.id, status: a.status, approver_names: (a.approver_member_ids ?? []).map((x: string) => nm(x)).filter(Boolean) as string[], due_at: iso(a.due_at) } : null } as QuoteRec;
    }),
    products: products.map((p) => ({ id: p.id, name: p.name, sku: p.sku, kind: p.kind, segment: p.segment })),
    consents: consents as unknown as ConsentRec[],
    suppressions: suppressions as unknown as SuppressionRec[],
    handoffs: handoffs.map((h): HandoffRec => {
      const p = h.order_link_id ? pay.get(h.order_link_id) : null;
      return { id: h.id, opportunity_id: h.opportunity_id, status: h.status, target_system: h.target_system, enrollment_state: h.enrollment_state, commitments: commitments(h.package), payment: p ? { order_total: money(p.order_total), net_received: money(p.net_received), outstanding: money(p.outstanding), as_of: iso(p.as_of) } : null, updated_at: ts(h.updated_at) };
    }),
    limits
  };
}

export function bundleSize(b: AiBundle): number {
  return b.opportunities.length + b.leads.length + b.customers.length + b.activities.length + b.messages.length;
}

/** Mã hiển thị của lần chạy (RUN-xxxxxx). */
export function runCode(id: string): string {
  const m = /(\d{6})$/.exec(id);
  return `RUN-${(m ? m[1] : id.slice(-6)).toUpperCase()}`;
}

export async function openAlert(q: Queryable, ctx: { tenant_id: string; now: string }, a: { kind: string; severity: "low" | "medium" | "high"; detail: string; object_type?: string | null; object_id?: string | null }) {
  const ex = await q.query("SELECT id FROM ops_alerts WHERE kind = $1 AND COALESCE(object_id, '') = $2 AND status <> 'resolved' LIMIT 1", [a.kind, a.object_id ?? ""]);
  if (ex.rows.length) return;
  await q.query("INSERT INTO ops_alerts (id, tenant_id, kind, severity, detail, object_type, object_id, status, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'open',$8)", [newId("opa"), ctx.tenant_id, a.kind, a.severity, clip(a.detail, 500), a.object_type ?? null, a.object_id ?? null, ctx.now]);
}
