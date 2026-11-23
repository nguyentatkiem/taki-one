/**
 * M17/M38 Hộp thư khách hàng (đặc tả mục 8, 10; AC18). Hợp đồng "G4 → gửi tin" trong docs/DEV_GUIDE.md.
 * - Danh sách/chi tiết hội thoại qua threadVisibilitySql (marketing, tài chính không có inbox.read → không đọc).
 * - Gửi: kiểm quyền liên hệ NGAY TRƯỚC KHI GỬI (contactability) → CONTACT_SUPPRESSED; connector theo integrations:
 *   email sandbox "connected" mô phỏng nhà cung cấp tất định (địa chỉ chứa "bounce"/"reject" bị từ chối → failed + error_code),
 *   còn lại sent rồi job cập nhật delivered. KHÔNG có xác nhận đọc nên không bao giờ suy ra đã đọc.
 *   Zalo OA chưa kết nối → giữ nháp + 503 CONNECTOR_UNAVAILABLE. Thử lại cùng client_msg_id không tạo bản sao (AC18).
 * - Tin đến mô phỏng (chỉ APP_MODE demo): nội dung khách là dữ liệu không tin cậy, gắn cờ detectPromptInjection.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { detectPromptInjection, fold, newId, plainText } from "@taki/domain";
import { enqueueJob, registerJobHandler, type RuntimeDeps } from "@taki/runtime";
import type { Ctx } from "../../context";
import { iso, money, sendOk } from "../../http";
import { customerAccess, leadAccess, maskContactFields, opportunityVisibilitySql, requireCustomer, requireLead, threadVisibilitySql } from "../../lib/access";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { contactability } from "../../lib/crm";
import { withIdempotency } from "../../lib/idempotency";
import { realtime } from "../../realtime";
import type { ServerDeps } from "../../server";
import { CHANNEL_LABEL, MESSAGE_STATUS_LABEL, PURPOSE_LABEL, connectorFor, connectorForQ, customersOfContact, renderTemplate, sandboxProvider, type ConnectorState } from "./g4-shared";

const zId = z.string().min(1).max(80);
const PURPOSES = ["care", "transactional", "marketing"] as const;

const zSend = z.strictObject({
  client_msg_id: z.string().regex(/^[\w:.-]{6,100}$/, "client_msg_id 6-100 ký tự chữ, số, : . _ -"),
  body: z.string().trim().min(1, "Nội dung trống").max(5000),
  template_id: zId.nullable().optional(),
  purpose: z.enum(PURPOSES),
  draft_id: zId.nullable().optional(),
  attachments: z.array(z.unknown()).max(0, "Đính kèm chưa được hỗ trợ qua kết nối này").optional()
});

const zNewThread = z.strictObject({
  customer_id: zId.nullable().optional(),
  lead_id: zId.nullable().optional(),
  contact_id: zId.nullable().optional(),
  channel: z.enum(["email", "zalo", "sms", "messenger"]),
  subject: z.string().trim().max(200).nullable().optional()
});

// ---------------------------------------------------------------- đọc

async function requireThread(ctx: Ctx, id: string): Promise<Record<string, any>> {
  ctx.require("inbox.read");
  const params: unknown[] = [id];
  const t = (await ctx.q(`SELECT t.* FROM inbox_threads t WHERE t.id = $1 AND ${threadVisibilitySql(ctx, "t", params)}`, params))[0];
  if (!t) throw new DomainError("NOT_FOUND");
  return t;
}

function serializeMessage(m: Record<string, any>, members: Map<string, any>, connector: ConnectorState | null) {
  const flags = (m.injection_flags ?? []) as string[];
  return {
    id: m.id,
    direction: m.direction,
    body: String(m.body ?? ""),
    status: m.status,
    status_label: MESSAGE_STATUS_LABEL[m.status] ?? m.status,
    author: lite(members, m.author_member_id),
    client_msg_id: m.client_msg_id ?? null,
    provider_message_id: m.provider_message_id ?? null,
    provider_status_at: iso(m.provider_status_at),
    error_code: m.error_code ?? null,
    error_detail: m.error_detail ?? null,
    attempts: Number(m.attempts ?? 0),
    template_id: m.template_id ?? null,
    attachments: typeof m.attachments === "string" ? JSON.parse(m.attachments) : m.attachments ?? [],
    flagged: flags.length > 0,
    flag_note: flags.length ? "Tin khách có câu dạng chỉ dẫn (ví dụ yêu cầu bỏ qua quy tắc). Đây là dữ liệu không tin cậy: hệ thống và AI không làm theo." : null,
    purpose: m.purpose,
    purpose_label: PURPOSE_LABEL[m.purpose] ?? m.purpose,
    sequence_run_id: m.sequence_run_id ?? null,
    created_at: iso(m.created_at),
    sent_at: iso(m.sent_at),
    read_receipt_supported: Boolean(connector?.read_receipts),
    retryable: m.direction === "out" && (m.status === "failed" || m.status === "draft"),
    version: Number(m.version ?? 1)
  };
}

async function threadNames(ctx: Ctx, rows: Record<string, any>[]) {
  const cu = [...new Set(rows.map((r) => r.customer_id).filter(Boolean))];
  const co = [...new Set(rows.map((r) => r.contact_id).filter(Boolean))];
  const le = [...new Set(rows.map((r) => r.lead_id).filter(Boolean))];
  const customers = new Map((cu.length ? await ctx.q("SELECT id, code, display_name, owner_id FROM customers WHERE id = ANY($1)", [cu]) : []).map((r: any) => [r.id, r]));
  const contacts = new Map((co.length ? await ctx.q("SELECT id, display_name, email, phone FROM contacts WHERE id = ANY($1)", [co]) : []).map((r: any) => [r.id, maskContactFields(ctx, r)]));
  const leads = new Map((le.length ? await ctx.q("SELECT id, code, full_name, email, phone, owner_id FROM leads WHERE id = ANY($1)", [le]) : []).map((r: any) => [r.id, maskContactFields(ctx, r)]));
  return { customers, contacts, leads };
}

function serializeThread(t: Record<string, any>, names: Awaited<ReturnType<typeof threadNames>>, members: Map<string, any>, last: Record<string, any> | undefined, conn: ConnectorState) {
  const c = t.customer_id ? names.customers.get(t.customer_id) : null;
  const ct = t.contact_id ? names.contacts.get(t.contact_id) : null;
  const l = t.lead_id ? names.leads.get(t.lead_id) : null;
  return {
    id: t.id,
    channel: t.channel,
    channel_label: CHANNEL_LABEL[t.channel] ?? t.channel,
    subject: t.subject ?? null,
    title: ct?.display_name ?? c?.display_name ?? l?.full_name ?? "Khách chưa xác định",
    customer: c ? { id: c.id, code: c.code, name: c.display_name, link: `/customers/${c.id}` } : null,
    contact: ct ? { id: ct.id, name: ct.display_name, email: ct.email ?? null, phone: ct.phone ?? null, masked: Boolean(ct.contact_masked) } : null,
    lead: l ? { id: l.id, code: l.code, name: l.full_name, link: `/leads/${l.id}` } : null,
    owner: lite(members, t.owner_id),
    status: t.status,
    last_message_at: iso(t.last_message_at),
    last_inbound_at: iso(t.last_inbound_at),
    unread_count: Number(t.unread_count ?? 0),
    last_message: last ? { direction: last.direction, snippet: plainText(last.body, 120), status: last.status, status_label: MESSAGE_STATUS_LABEL[last.status] ?? last.status, flagged: (last.injection_flags ?? []).length > 0 } : null,
    connector: { status: conn.status, name: conn.name, can_send: conn.can_send },
    version: Number(t.version)
  };
}

async function threadDetail(ctx: Ctx, id: string) {
  const t = await requireThread(ctx, id);
  const conn = await connectorFor(ctx, t.channel);
  const msgs = await ctx.q("SELECT * FROM inbox_messages WHERE thread_id = $1 ORDER BY created_at, id", [id]);
  const names = await threadNames(ctx, [t]);
  const members = await membersLite(ctx, [t.owner_id, ...msgs.map((m: any) => m.author_member_id)]);
  // Hồ sơ khách bên cạnh: chỉ khi đọc được khách/lead
  let profile: Record<string, unknown> | null = null;
  if (t.customer_id) {
    const ca = await customerAccess(ctx, t.customer_id);
    if (ca.row) {
      const op: unknown[] = [t.customer_id];
      const opps = await ctx.q(`SELECT o.id, o.code, o.name, o.status, o.amount, o.currency, o.next_action, o.next_action_due_at, s.name AS stage_name FROM opportunities o LEFT JOIN pipeline_stages s ON s.id = o.stage_id WHERE o.customer_id = $1 AND ${opportunityVisibilitySql(ctx, "o", op)} ORDER BY (o.status = 'open') DESC, o.updated_at DESC LIMIT 5`, op);
      const oppIds = opps.map((o: any) => o.id);
      const quotes = oppIds.length ? await ctx.q("SELECT DISTINCT ON (qu.opportunity_id) qu.opportunity_id, qu.code, qv.version_no, qv.status FROM quotes qu JOIN quote_versions qv ON qv.quote_id = qu.id WHERE qu.opportunity_id = ANY($1) ORDER BY qu.opportunity_id, qv.version_no DESC", [oppIds]) : [];
      const owner = await membersLite(ctx, [ca.row.owner_id]);
      profile = {
        type: "customer", id: ca.row.id, code: ca.row.code, name: ca.row.display_name, kind: ca.row.kind, lifecycle: ca.row.lifecycle, segment: ca.row.segment, region: ca.row.region, tags: ca.row.tags ?? [], owner: lite(owner, ca.row.owner_id), link: `/customers/${ca.row.id}`,
        opportunities: opps.map((o: any) => {
          const q = quotes.find((x: any) => x.opportunity_id === o.id);
          return { id: o.id, code: o.code, name: o.name, status: o.status, stage_name: o.stage_name, amount: money(o.amount), currency: o.currency, next_action: o.next_action, next_action_due_at: iso(o.next_action_due_at), link: `/opportunities/${o.id}`, latest_quote: q ? { code: q.code, version_no: q.version_no, status: q.status } : null };
        })
      };
    }
  } else if (t.lead_id) {
    const la = await leadAccess(ctx, t.lead_id);
    if (la.row) profile = { type: "lead", id: la.row.id, code: la.row.code, name: la.row.full_name, status: la.row.status, need: la.row.need, link: `/leads/${la.row.id}`, opportunities: [] };
  }
  const consent = await Promise.all(PURPOSES.map(async (purpose) => {
    const c = await contactability({ query: async (sql, p) => ({ rows: await ctx.q(sql, p) }) } as Queryable, { customer_id: t.customer_id, contact_id: t.contact_id, lead_id: t.lead_id, channel: t.channel, purpose });
    return { purpose, purpose_label: PURPOSE_LABEL[purpose], ...c };
  }));
  const templates = await ctx.q("SELECT id, name, channel, purpose, body FROM message_templates WHERE active AND channel = $1 ORDER BY name", [t.channel]);
  const last = msgs[msgs.length - 1];
  return {
    ...serializeThread(t, names, members, last, conn),
    messages: msgs.map((m: any) => serializeMessage(m, members, conn)),
    profile,
    contactability: consent,
    connector: conn,
    templates: templates.map((x: any) => ({ ...x, purpose_label: PURPOSE_LABEL[x.purpose] ?? x.purpose })),
    attachments_supported: false,
    can_send: ctx.has("inbox.send"),
    simulate_inbound: ctx.config.appMode === "demo"
  };
}

// ---------------------------------------------------------------- gửi

interface SendResult { message_id: string; status: string; deduplicated: boolean; error_code: string | null }

async function recipientAddress(ctx: Ctx, t: Record<string, any>): Promise<string | null> {
  if (t.contact_id) {
    const c = (await ctx.q<{ email: string | null; phone: string | null }>("SELECT email, phone FROM contacts WHERE id = $1", [t.contact_id]))[0];
    return t.channel === "email" ? c?.email ?? null : c?.phone ?? null;
  }
  if (t.lead_id) {
    const l = (await ctx.q<{ email: string | null; phone: string | null }>("SELECT email, phone FROM leads WHERE id = $1", [t.lead_id]))[0];
    return t.channel === "email" ? l?.email ?? null : l?.phone ?? null;
  }
  if (t.customer_id) {
    const c = (await ctx.q<{ email: string | null; phone: string | null }>("SELECT ct.email, ct.phone FROM customers cu JOIN contacts ct ON ct.id = cu.contact_id WHERE cu.id = $1", [t.customer_id]))[0];
    return t.channel === "email" ? c?.email ?? null : c?.phone ?? null;
  }
  return null;
}

async function sendMessage(ctx: Ctx, threadId: string, b: z.infer<typeof zSend>): Promise<{ status: number; body: unknown }> {
  ctx.require("inbox.send");
  const t = await requireThread(ctx, threadId);
  if (t.status === "closed") throw new DomainError("CONFLICT", "Hội thoại đã đóng. Mở lại trước khi gửi.");
  // Đã có tin cùng client_msg_id: đã gửi → trả lại (không tạo bản sao); nháp/lỗi → thử lại trên CÙNG bản ghi
  const existing = (await ctx.q("SELECT * FROM inbox_messages WHERE thread_id = $1 AND client_msg_id = $2", [threadId, b.client_msg_id]))[0];
  if (existing && !["draft", "failed"].includes(existing.status)) {
    if (existing.body !== b.body) throw new DomainError("IDEMPOTENCY_CONFLICT", "client_msg_id đã dùng cho một tin đã gửi với nội dung khác");
    return { status: 200, body: { data: { ...(await threadDetail(ctx, threadId)), result: { message_id: existing.id, status: existing.status, deduplicated: true, error_code: null } }, meta: ctx.meta() } };
  }
  let draftRow: Record<string, any> | null = existing ?? null;
  if (!draftRow && b.draft_id) {
    draftRow = (await ctx.q("SELECT * FROM inbox_messages WHERE id = $1 AND thread_id = $2 AND direction = 'out' AND status IN ('draft','failed')", [b.draft_id, threadId]))[0] ?? null;
    if (!draftRow) throw new DomainError("NOT_FOUND", "Không thấy bản nháp trong hội thoại này");
  }
  let template: Record<string, any> | null = null;
  if (b.template_id) {
    template = (await ctx.q("SELECT * FROM message_templates WHERE id = $1 AND active", [b.template_id]))[0] ?? null;
    if (!template) throw new DomainError("VALIDATION_FAILED", "Mẫu không tồn tại hoặc đã ngừng", { fieldErrors: { template_id: "Không hợp lệ" } });
    if (template.channel !== t.channel) throw new DomainError("VALIDATION_FAILED", "Mẫu không dùng cho kênh này", { fieldErrors: { template_id: "Sai kênh" } });
    if (template.purpose !== b.purpose) throw new DomainError("VALIDATION_FAILED", "Mục đích gửi phải khớp mục đích của mẫu", { fieldErrors: { purpose: `Mẫu thuộc mục đích ${PURPOSE_LABEL[template.purpose]}` } });
  }
  // Quyền liên hệ đọc lại từ CSDL tại thời điểm gửi (một danh sách hôm qua không phải quyền gửi hôm nay)
  const qr: Queryable = { query: async (sql, p) => ({ rows: await ctx.q(sql, p) }) };
  const ca = await contactability(qr, { customer_id: t.customer_id, contact_id: t.contact_id, lead_id: t.lead_id, channel: t.channel, purpose: b.purpose });
  if (!ca.allowed) throw new DomainError("CONTACT_SUPPRESSED", ca.reason ?? "Khách đã từ chối liên hệ cho kênh/mục đích này", { context: { purpose: b.purpose, channel: t.channel, consent_status: ca.consent_status, suppressed: ca.suppressed } });

  const conn = await connectorFor(ctx, t.channel);
  const now = ctx.nowIso();
  const messageId = draftRow?.id ?? newId("msg");
  const writeDraft = async (q: Queryable, code: string, detail: string) => {
    if (draftRow) await q.query("UPDATE inbox_messages SET body = $2, client_msg_id = $3, template_id = $4, purpose = $5, error_code = $6, error_detail = $7, status = 'draft', version = version + 1 WHERE id = $1", [messageId, b.body, b.client_msg_id, b.template_id ?? null, b.purpose, code, detail]);
    else await q.query("INSERT INTO inbox_messages (id, tenant_id, thread_id, direction, body, author_member_id, client_msg_id, status, error_code, error_detail, attempts, template_id, purpose, created_at, version) VALUES ($1,$2,$3,'out',$4,$5,$6,'draft',$7,$8,0,$9,$10,$11,1) ON CONFLICT (thread_id, client_msg_id) WHERE client_msg_id IS NOT NULL DO NOTHING", [messageId, ctx.tenant.id, threadId, b.body, ctx.member.id, b.client_msg_id, code, detail, b.template_id ?? null, b.purpose, now]);
  };
  if (!conn.can_send) {
    const detail = `${conn.name}: ${conn.status === "not_connected" ? "chưa kết nối" : "chưa sẵn sàng gửi"}. Tin được giữ ở trạng thái nháp, chưa gửi tới khách.`;
    await ctx.tx(async (q) => {
      await writeDraft(q, "CONNECTOR_UNAVAILABLE", detail);
      await ctx.audit(q, { action: "inbox.send_blocked", object_type: "inbox_thread", object_id: threadId, summary: "Giữ nháp: kết nối chưa sẵn sàng", after: { message_id: messageId, connector: conn.key, status: conn.status } });
    });
    ctx.emit({ to: [t.owner_id, ctx.member.id].filter(Boolean), type: "inbox.updated", data: { id: threadId } });
    throw new DomainError("CONNECTOR_UNAVAILABLE", detail, { context: { message_id: messageId, status: "draft", connector: conn.key, connector_status: conn.status } });
  }
  const freeze = (await ctx.q<{ reason: string }>("SELECT reason FROM automation_freezes WHERE active AND scope_type = 'connector' AND scope_id = $1 LIMIT 1", [conn.key]))[0];
  if (freeze) {
    await ctx.tx((q) => writeDraft(q, "CONNECTOR_UNAVAILABLE", `Kết nối đang bị dừng: ${freeze.reason}`));
    throw new DomainError("CONNECTOR_UNAVAILABLE", `Kết nối đang bị dừng: ${freeze.reason}. Tin được giữ ở trạng thái nháp.`, { context: { message_id: messageId, status: "draft" } });
  }
  const address = await recipientAddress(ctx, t);
  const provider = sandboxProvider(address);
  const status = provider.ok ? "sent" : "failed";
  const errCode = provider.ok ? null : provider.code;
  const errDetail = provider.ok ? null : provider.detail;
  const providerId = provider.ok ? `sbx_${messageId.slice(4)}` : null;
  await ctx.tx(async (q) => {
    // Nháp → Đang gửi → Đã gửi đến nhà cung cấp | Lỗi (một transaction; không ghi "đã nhận")
    if (draftRow) {
      await q.query(
        "UPDATE inbox_messages SET body = $2, client_msg_id = $3, template_id = $4, purpose = $5, status = $6, provider_message_id = $7, provider_status_at = $8, error_code = $9, error_detail = $10, attempts = attempts + 1, sent_at = $11, author_member_id = COALESCE(author_member_id, $12), version = version + 1 WHERE id = $1",
        [messageId, b.body, b.client_msg_id, b.template_id ?? null, b.purpose, status, providerId, now, errCode, errDetail, provider.ok ? now : null, ctx.member.id]
      );
    } else {
      await q.query(
        "INSERT INTO inbox_messages (id, tenant_id, thread_id, direction, body, author_member_id, client_msg_id, status, provider_message_id, provider_status_at, error_code, error_detail, attempts, template_id, purpose, created_at, sent_at, version) VALUES ($1,$2,$3,'out',$4,$5,$6,$7,$8,$9,$10,$11,1,$12,$13,$14,$15,1)",
        [messageId, ctx.tenant.id, threadId, b.body, ctx.member.id, b.client_msg_id, status, providerId, now, errCode, errDetail, b.template_id ?? null, b.purpose, now, provider.ok ? now : null]
      );
    }
    await q.query("UPDATE inbox_threads SET last_message_at = $2, updated_at = $2, status = CASE WHEN status = 'closed' THEN status ELSE 'open' END, version = version + 1 WHERE id = $1", [threadId, now]);
    if (provider.ok) await enqueueJob(q, { tenant_id: ctx.tenant.id, queue: "integration", kind: "g4_message_receipt", payload: { message_id: messageId, thread_id: threadId }, dedupe_key: `g4_receipt:${messageId}`, correlation_id: ctx.traceId, run_after: now, created_by: ctx.member.id });
    await ctx.audit(q, { action: provider.ok ? "inbox.send" : "inbox.send_failed", object_type: "inbox_thread", object_id: threadId, summary: provider.ok ? `Gửi tin ${CHANNEL_LABEL[t.channel]} (${PURPOSE_LABEL[b.purpose]})` : `Nhà cung cấp từ chối tin ${CHANNEL_LABEL[t.channel]}`, after: { message_id: messageId, status, error_code: errCode, attempt_of_existing: Boolean(draftRow) } });
    await ctx.outbox(q, { aggregate_type: "inbox_message", aggregate_id: messageId, aggregate_version: 1, type: provider.ok ? "MessageSent" : "MessageFailed", payload: { message_id: messageId, thread_id: threadId, channel: t.channel, purpose: b.purpose, error_code: errCode } });
  });
  ctx.emit({ to: [t.owner_id, ctx.member.id].filter(Boolean), type: "inbox.updated", data: { id: threadId } });
  const result: SendResult = { message_id: messageId, status, deduplicated: false, error_code: errCode };
  return { status: draftRow ? 200 : 201, body: { data: { ...(await threadDetail(ctx, threadId)), result }, meta: ctx.meta({ warnings: provider.ok ? ["Đã gửi đến nhà cung cấp (sandbox mô phỏng). Kênh này không có xác nhận đọc."] : [errDetail!] }) } };
}

/** Job: nhà cung cấp mô phỏng xác nhận đã phát (không bao giờ đặt "đã đọc" vì không có read receipt). */
async function receiptJob(deps: RuntimeDeps, job: { tenant_id: string; payload: Record<string, any> }) {
  const now = deps.clock.nowIso();
  const r = await deps.db.tenantTx(job.tenant_id, async (q) => {
    const conn = await connectorForQ(q, "email");
    if (!conn.delivery_receipts) return null;
    const u = await q.query<{ thread_id: string }>("UPDATE inbox_messages SET status = 'delivered', provider_status_at = $2, version = version + 1 WHERE id = $1 AND status = 'sent' RETURNING thread_id", [job.payload.message_id, now]);
    if (!u.rows[0]) return null;
    const t = (await q.query<{ owner_id: string | null }>("SELECT owner_id FROM inbox_threads WHERE id = $1", [u.rows[0].thread_id])).rows[0];
    return { thread_id: u.rows[0].thread_id, owner_id: t?.owner_id ?? null };
  });
  if (r?.owner_id) realtime.publish(job.tenant_id, [r.owner_id], { type: "inbox.updated", data: { id: r.thread_id }, at: now });
  return { state: "done" as const, result: { delivered: Boolean(r) } };
}

export function registerInboxJobs() {
  registerJobHandler("integration", "g4_message_receipt", receiptJob);
}

// ---------------------------------------------------------------- routes

export async function registerInbox(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/inbox/threads", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("inbox.read");
    const f = z.object({ channel: z.string().max(20).optional(), status: z.enum(["open", "pending", "closed", "all"]).optional(), owner: z.enum(["mine", "all"]).optional(), unread: z.enum(["0", "1"]).optional(), q: z.string().max(100).optional(), customer_id: zId.optional(), lead_id: zId.optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
    const w: string[] = [];
    if (f.channel) w.push(`t.channel = ${p(f.channel)}`);
    if (f.status && f.status !== "all") w.push(`t.status = ${p(f.status)}`);
    else if (!f.status) w.push("t.status <> 'closed'");
    if (f.owner === "mine") w.push(`t.owner_id = ${p(ctx.member.id)}`);
    if (f.unread === "1") w.push("t.unread_count > 0");
    if (f.customer_id) w.push(`t.customer_id = ${p(f.customer_id)}`);
    if (f.lead_id) w.push(`t.lead_id = ${p(f.lead_id)}`);
    w.push(threadVisibilitySql(ctx, "t", params));
    const rows = await ctx.q(`SELECT t.* FROM inbox_threads t WHERE ${w.join(" AND ")} ORDER BY t.last_message_at DESC NULLS LAST, t.id LIMIT 200`, params);
    const ids = rows.map((r: any) => r.id);
    const lasts = ids.length ? await ctx.q("SELECT DISTINCT ON (thread_id) thread_id, direction, body, status, injection_flags FROM inbox_messages WHERE thread_id = ANY($1) ORDER BY thread_id, created_at DESC, id DESC", [ids]) : [];
    const names = await threadNames(ctx, rows);
    const members = await membersLite(ctx, rows.map((r: any) => r.owner_id));
    const conns = new Map<string, ConnectorState>();
    for (const ch of new Set(rows.map((r: any) => r.channel as string))) conns.set(ch, await connectorFor(ctx, ch));
    let items = rows.map((t: any) => serializeThread(t, names, members, lasts.find((x: any) => x.thread_id === t.id), conns.get(t.channel)!));
    if (f.q?.trim()) items = items.filter((i) => fold(`${i.title} ${i.subject ?? ""} ${i.customer?.name ?? ""} ${i.customer?.code ?? ""} ${i.last_message?.snippet ?? ""}`).includes(fold(f.q!)));
    const connectors = [await connectorFor(ctx, "email"), await connectorFor(ctx, "zalo")];
    return sendOk(reply, { items, counts: { total: items.length, unread: items.reduce((s, i) => s + i.unread_count, 0) }, connectors }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.get("/api/v1/inbox/threads/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    return sendOk(reply, await threadDetail(ctx, id), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.get("/api/v1/inbox/templates", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("inbox.read", "sequence.manage");
    const f = z.object({ channel: z.string().max(20).optional(), purpose: z.enum(PURPOSES).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    const w = ["active"];
    if (f.channel) { params.push(f.channel); w.push(`channel = $${params.length}`); }
    if (f.purpose) { params.push(f.purpose); w.push(`purpose = $${params.length}`); }
    const rows = await ctx.q(`SELECT id, name, channel, purpose, body, approved_by, created_at, version FROM message_templates WHERE ${w.join(" AND ")} ORDER BY name`, params);
    const members = await membersLite(ctx, rows.map((r: any) => r.approved_by));
    return sendOk(reply, rows.map((r: any) => ({ ...r, channel_label: CHANNEL_LABEL[r.channel] ?? r.channel, purpose_label: PURPOSE_LABEL[r.purpose] ?? r.purpose, approved_by: lite(members, r.approved_by), created_at: iso(r.created_at) })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/inbox/threads", async (req, reply) =>
    withIdempotency(req, reply, "POST /inbox/threads", async () => {
      const ctx = req.ctx;
      ctx.require("inbox.send");
      const b = zNewThread.parse(req.body ?? {});
      if (!b.customer_id && !b.lead_id) throw new DomainError("VALIDATION_FAILED", "Cần khách hàng hoặc lead", { fieldErrors: { customer_id: "Bắt buộc một trong hai" } });
      if (b.customer_id) await requireCustomer(ctx, b.customer_id, "read");
      if (b.lead_id) await requireLead(ctx, b.lead_id, "read");
      if (b.contact_id) {
        const custs = await customersOfContact(ctx, b.contact_id);
        if (!b.customer_id || !custs.includes(b.customer_id)) throw new DomainError("VALIDATION_FAILED", "Liên hệ không thuộc khách hàng", { fieldErrors: { contact_id: "Không hợp lệ" } });
      }
      const ex = (await ctx.q("SELECT id FROM inbox_threads WHERE channel = $1 AND status <> 'closed' AND customer_id IS NOT DISTINCT FROM $2 AND lead_id IS NOT DISTINCT FROM $3 AND contact_id IS NOT DISTINCT FROM $4 ORDER BY last_message_at DESC NULLS LAST LIMIT 1", [b.channel, b.customer_id ?? null, b.lead_id ?? null, b.contact_id ?? null]))[0];
      if (ex) {
        const vp: unknown[] = [ex.id];
        const visible = (await ctx.q(`SELECT 1 FROM inbox_threads t WHERE t.id = $1 AND ${threadVisibilitySql(ctx, "t", vp)}`, vp)).length > 0;
        if (visible) return { status: 200, body: { data: { ...(await threadDetail(ctx, ex.id)), existed: true }, meta: ctx.meta() } };
      }
      const conn = await connectorFor(ctx, b.channel);
      const id = newId("thr");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO inbox_threads (id, tenant_id, channel, connector_id, customer_id, contact_id, lead_id, owner_id, subject, status, unread_count, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'open',0,$10,$10,1)", [id, ctx.tenant.id, b.channel, conn.id, b.customer_id ?? null, b.contact_id ?? null, b.lead_id ?? null, ctx.member.id, b.subject ?? null, now]);
        await ctx.audit(q, { action: "inbox.thread_create", object_type: "inbox_thread", object_id: id, summary: `Tạo hội thoại ${CHANNEL_LABEL[b.channel]}`, after: { customer_id: b.customer_id ?? null, lead_id: b.lead_id ?? null, connector_status: conn.status } });
      });
      ctx.emit({ to: [ctx.member.id], type: "inbox.updated", data: { id } });
      return { status: 201, body: { data: { ...(await threadDetail(ctx, id)), existed: false }, meta: ctx.meta({ warnings: conn.can_send ? [] : [`${conn.name}: chưa kết nối. Tin soạn sẽ được giữ nháp, chưa gửi.`] }) } };
    }, { required: true })
  );

  app.post("/api/v1/inbox/threads/:id/messages", async (req, reply) =>
    withIdempotency(req, reply, "POST /inbox/threads/:id/messages", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const b = zSend.parse(req.body ?? {});
      return sendMessage(ctx, id, b);
    }, { required: true })
  );

  /** Bỏ bản nháp (chỉ tin chưa gửi). */
  app.post("/api/v1/inbox/messages/:id/discard", async (req, reply) =>
    withIdempotency(req, reply, "POST /inbox/messages/:id/discard", async () => {
      const ctx = req.ctx;
      ctx.require("inbox.send");
      const { id } = req.params as { id: string };
      const m = (await ctx.q("SELECT thread_id, status, direction FROM inbox_messages WHERE id = $1", [id]))[0];
      if (!m) throw new DomainError("NOT_FOUND");
      const t = await requireThread(ctx, m.thread_id);
      if (m.direction !== "out" || !["draft", "failed"].includes(m.status)) throw new DomainError("CONFLICT", "Chỉ bỏ được tin nháp hoặc tin lỗi chưa gửi tới khách");
      await ctx.tx(async (q) => {
        await q.query("DELETE FROM inbox_messages WHERE id = $1 AND status IN ('draft','failed')", [id]);
        await ctx.audit(q, { action: "inbox.discard", object_type: "inbox_thread", object_id: t.id, summary: "Bỏ tin chưa gửi", before: { message_id: id, status: m.status } });
      });
      ctx.emit({ to: [t.owner_id, ctx.member.id].filter(Boolean), type: "inbox.updated", data: { id: t.id } });
      return { status: 200, body: { data: await threadDetail(ctx, t.id), meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/inbox/threads/:id/read", async (req, reply) =>
    withIdempotency(req, reply, "POST /inbox/threads/:id/read", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const t = await requireThread(ctx, id);
      if (Number(t.unread_count) > 0) await ctx.tx((q) => q.query("UPDATE inbox_threads SET unread_count = 0 WHERE id = $1", [id]));
      ctx.emit({ to: [ctx.member.id], type: "badge.changed", data: {} });
      return { status: 200, body: { data: { id, unread_count: 0 }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/inbox/threads/:id/status", async (req, reply) =>
    withIdempotency(req, reply, "POST /inbox/threads/:id/status", async () => {
      const ctx = req.ctx;
      ctx.require("inbox.send");
      const { id } = req.params as { id: string };
      const b = z.strictObject({ status: z.enum(["open", "pending", "closed"]), expected_version: z.number().int() }).parse(req.body ?? {});
      const t = await requireThread(ctx, id);
      assertVersion(t.version, b.expected_version, "Hội thoại");
      const ok = await ctx.tx(async (q) => {
        const r = await q.query("UPDATE inbox_threads SET status = $3, updated_at = $4, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [id, b.expected_version, b.status, ctx.nowIso()]);
        if (!r.rows.length) return false;
        await ctx.audit(q, { action: "inbox.status", object_type: "inbox_thread", object_id: id, summary: `Đổi trạng thái hội thoại: ${b.status}`, before: { status: t.status }, after: { status: b.status } });
        return true;
      });
      if (!ok) assertVersion(-1, b.expected_version, "Hội thoại");
      ctx.emit({ to: [t.owner_id, ctx.member.id].filter(Boolean), type: "inbox.updated", data: { id } });
      return { status: 200, body: { data: await threadDetail(ctx, id), meta: ctx.meta() } };
    }, { required: true })
  );

  /** Mô phỏng tin khách gửi đến (CHỈ APP_MODE demo). Nội dung là dữ liệu không tin cậy: gắn cờ chỉ dẫn độc, không thực thi. */
  app.post("/api/v1/inbox/threads/:id/simulate-inbound", async (req, reply) =>
    withIdempotency(req, reply, "POST /inbox/threads/:id/simulate-inbound", async () => {
      const ctx = req.ctx;
      if (ctx.config.appMode !== "demo") throw new DomainError("NOT_FOUND");
      const { id } = req.params as { id: string };
      const b = z.strictObject({ body: z.string().trim().min(1).max(5000) }).parse(req.body ?? {});
      const t = await requireThread(ctx, id);
      const mid = newId("msg");
      const now = ctx.nowIso();
      const flags = detectPromptInjection(b.body);
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO inbox_messages (id, tenant_id, thread_id, direction, body, status, injection_flags, purpose, created_at, version) VALUES ($1,$2,$3,'in',$4,'received',$5,'care',$6,1)", [mid, ctx.tenant.id, id, b.body, flags, now]);
        await q.query("UPDATE inbox_threads SET unread_count = unread_count + 1, last_message_at = $2, last_inbound_at = $2, status = CASE WHEN status = 'closed' THEN 'open' ELSE status END, updated_at = $2, version = version + 1 WHERE id = $1", [id, now]);
        await ctx.audit(q, { action: "inbox.simulate_inbound", object_type: "inbox_thread", object_id: id, summary: "Mô phỏng tin khách gửi đến (demo)", after: { message_id: mid, flagged: flags.length > 0 } });
        await ctx.outbox(q, { aggregate_type: "inbox_message", aggregate_id: mid, aggregate_version: 1, type: "MessageReceived", payload: { message_id: mid, thread_id: id, customer_id: t.customer_id, lead_id: t.lead_id, flagged: flags.length > 0 } });
      });
      ctx.emit({ to: [t.owner_id, ctx.member.id].filter(Boolean), type: "inbox.updated", data: { id } });
      ctx.emit({ to: [t.owner_id].filter(Boolean), type: "badge.changed", data: {} });
      return { status: 201, body: { data: { ...(await threadDetail(ctx, id)), result: { message_id: mid, flagged: flags.length > 0 } }, meta: ctx.meta() } };
    }, { required: true })
  );
}

export { renderTemplate };
