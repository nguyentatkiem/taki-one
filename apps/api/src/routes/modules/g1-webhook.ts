/**
 * G1 · nhận lead từ form website qua webhook đã ký (AC01): POST /api/v1/webhooks/lead_form.
 * Chống lặp hai lớp: receiveWebhook chống trùng event_id; khoá (tenant, source_system, external_id) chống trùng lần gửi lại của form
 * (event_id khác nhau) → chỉ một lead, một lịch sử nhận "created" + các lần "duplicate_event", luôn trả cùng lead_id.
 * Thiếu liên hệ hợp lệ → needs_info, không giả số điện thoại, không chia cho sales. Payload lưu đã lọc, có thời hạn.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Queryable } from "@taki/db";
import { newId } from "@taki/domain";
import { writeAudit, writeOutbox } from "@taki/runtime";
import type { ServerDeps } from "../../server";
import { problem } from "../../http";
import { nextCode } from "../../lib/crm";
import { processReceipt, receiveWebhook, registerWebhookProcessor } from "../../lib/webhook";
import { realtime } from "../../realtime";
import { activeRuleSet, applyRouting, checkContact, clean, computeScore, leadSearchText, normUtm, planRouting } from "./g1-shared";

const zForm = z.object({
  type: z.string().max(60).optional(),
  submission_id: z.string().max(120).optional(),
  external_id: z.string().max(120).optional(),
  source_system: z.string().regex(/^[a-z0-9_]{2,40}$/).optional(),
  form_id: z.string().max(120).optional(),
  submitted_at: z.string().datetime({ offset: true }).optional(),
  kind: z.enum(["b2b", "b2c"]).optional(),
  name: z.string().max(200).optional(),
  full_name: z.string().max(200).optional(),
  org_name: z.string().max(200).optional(),
  title: z.string().max(120).optional(),
  email: z.string().max(200).optional(),
  phone: z.string().max(40).optional(),
  region: z.string().max(80).optional(),
  need: z.string().max(2000).optional(),
  product_id: z.string().max(80).optional(),
  product_sku: z.string().max(80).optional(),
  campaign_id: z.string().max(80).optional(),
  utm: z.record(z.string().max(40), z.string().max(200)).optional(),
  consent: z.object({ channels: z.array(z.enum(["phone", "email", "zalo", "sms"])).max(4), purpose: z.enum(["care", "marketing", "transactional"]).default("care"), text_version: z.string().max(40).optional() }).optional(),
  engagement: z.object({ pricing_page_views: z.number().int().min(0).max(1000).optional() }).optional()
});

export interface LeadFormResult { lead_id: string; code: string; outcome: "created" | "duplicate_event" | "queued_needs_info"; status: string; owner_id: string | null; duty_member_id: string | null; duplicate: boolean }

/** Bộ xử lý lead_form (đăng ký với registerWebhookProcessor để G7 phát lại có kiểm soát dùng cùng logic). Chạy trong tenantTx. */
export async function processLeadForm(q: Queryable, w: { tenant_id: string; event_id: string; correlation_id: string; now: string }, payload: unknown): Promise<LeadFormResult> {
  const p = zForm.parse(payload ?? {});
  const sourceSystem = p.source_system ?? "website_form";
  const ext = clean(p.submission_id ?? p.external_id, 120) ?? w.event_id;
  const retention = 30;
  const expires = new Date(Date.parse(w.now) + retention * 86_400_000).toISOString();
  const redacted = { fields: Object.keys(p).filter((k) => !["utm", "consent"].includes(k)), form_id: p.form_id ?? null, submitted_at: p.submitted_at ?? null, note: "Payload gốc lưu có thời hạn, đã lọc bí mật và giá trị liên hệ" };
  const recordDuplicate = async (lead: any): Promise<LeadFormResult> => {
    await q.query("INSERT INTO lead_events (id, tenant_id, lead_id, source_system, external_id, outcome, payload_ref, payload_redacted, payload_expires_at, received_at, correlation_id) VALUES ($1,$2,$3,$4,$5,'duplicate_event',$6,$7,$8,$9,$10)",
      [newId("lev"), w.tenant_id, lead.id, sourceSystem, ext, `webhook/lead_form/${w.event_id}`, JSON.stringify({ ...redacted, note: "Form gửi lại cùng mã đăng ký; không tạo lead mới" }), expires, w.now, w.correlation_id]);
    return { lead_id: lead.id, code: lead.code, outcome: "duplicate_event", status: lead.status, owner_id: lead.owner_id ?? null, duty_member_id: lead.duty_member_id ?? null, duplicate: true };
  };
  const existing = (await q.query<any>("SELECT id, code, status, owner_id, duty_member_id FROM leads WHERE source_system = $1 AND external_id = $2", [sourceSystem, ext])).rows[0];
  if (existing) return recordDuplicate(existing);

  const fullName = clean(p.full_name ?? p.name, 200);
  const orgName = clean(p.org_name, 200);
  const kind = p.kind ?? (orgName ? "b2b" : "b2c");
  const cc = checkContact(p.phone, p.email);
  const product = p.product_id
    ? (await q.query<any>("SELECT id FROM products WHERE id = $1", [p.product_id])).rows[0]?.id ?? null
    : p.product_sku ? (await q.query<any>("SELECT id FROM products WHERE lower(sku) = lower($1)", [p.product_sku])).rows[0]?.id ?? null : null;
  const utm = p.utm ?? {};
  const campaign = p.campaign_id
    ? (await q.query<any>("SELECT id FROM campaigns WHERE id = $1", [p.campaign_id])).rows[0]?.id ?? null
    : utm.utm_campaign ? (await q.query<any>("SELECT id FROM campaigns WHERE utm_campaign = $1", [utm.utm_campaign])).rows[0]?.id ?? null : null;
  const status = cc.has_valid ? "new" : "needs_info";
  const queueReason = cc.has_valid ? null : `Thiếu phương thức liên hệ hợp lệ${Object.values(cc.field_errors).length ? ` (${Object.values(cc.field_errors).join("; ")})` : ": không có số điện thoại hoặc email"}. Chờ bổ sung, chưa chia cho sales.`;
  const engagement = p.engagement?.pricing_page_views !== undefined ? { pricing_page_views: p.engagement.pricing_page_views } : {};
  const captured = p.submitted_at ?? w.now;
  const id = newId("lead");
  const code = await nextCode(q, w.tenant_id, "LD");
  const { rs } = await activeRuleSet(q);
  const sc = computeScore({ kind, source: "form", product_interest: product, need: clean(p.need, 1000), region: clean(p.region, 80), qualification: {}, engagement, status }, rs);
  const touch = campaign ? { campaign_id: campaign, source: utm.utm_source ?? "form", medium: utm.utm_medium ?? null, at: captured } : null;
  const ins = await q.query<{ id: string }>(
    `INSERT INTO leads (id, tenant_id, code, kind, full_name, org_name, title, email, email_norm, phone, phone_norm, phone_raw, region, source, source_system, external_id, raw_source_ref, captured_at, received_at, created_by,
       need, product_interest, status, queue_reason, qualification, score, score_fit, score_engagement, score_version, score_reasons, score_missing, scored_at, engagement, is_test, utm, utm_norm, campaign_id, first_touch, last_touch, search_text, created_at, updated_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'form',$14,$15,$16,$17,$18,NULL,$19,$20,$21,$22,'{}'::jsonb,$23,$24,$25,$26,$27,$28,$29,$30,false,$31,$32,$33,$34,$34,$35,$18,$18,1)
     ON CONFLICT (tenant_id, source_system, external_id) WHERE external_id IS NOT NULL DO NOTHING RETURNING id`,
    [id, w.tenant_id, code, kind, fullName ?? (orgName ? null : "Khách đăng ký qua form"), orgName, clean(p.title, 120), cc.email, cc.email_norm, cc.phone, cc.phone_norm, cc.phone_raw, clean(p.region, 80), sourceSystem, ext, `webhook/lead_form/${w.event_id}`, captured, w.now,
      clean(p.need, 1000), product, status, queueReason, sc?.score ?? null, sc?.fit ?? null, sc?.engagement ?? null, sc?.version ?? null, JSON.stringify(sc?.reasons ?? []), JSON.stringify(sc?.missing ?? []), sc ? w.now : null, JSON.stringify(engagement),
      JSON.stringify(utm), JSON.stringify(normUtm(utm)), campaign, touch ? JSON.stringify(touch) : null, leadSearchText({ code, full_name: fullName, org_name: orgName, email: cc.email, phone_norm: cc.phone_norm, phone_raw: cc.phone_raw })]
  );
  if (!ins.rows.length) {
    const again = (await q.query<any>("SELECT id, code, status, owner_id, duty_member_id FROM leads WHERE source_system = $1 AND external_id = $2", [sourceSystem, ext])).rows[0];
    return recordDuplicate(again);
  }
  await q.query("INSERT INTO lead_events (id, tenant_id, lead_id, source_system, external_id, outcome, payload_ref, payload_redacted, payload_expires_at, received_at, correlation_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
    [newId("lev"), w.tenant_id, id, sourceSystem, ext, status === "needs_info" ? "queued_needs_info" : "created", `webhook/lead_form/${w.event_id}`, JSON.stringify(redacted), expires, w.now, w.correlation_id]);
  if (campaign) await q.query("INSERT INTO touchpoints (id, tenant_id, lead_id, customer_id, campaign_id, kind, utm, utm_norm, occurred_at, source_system) VALUES ($1,$2,$3,NULL,$4,'form_submit',$5,$6,$7,$8)", [newId("tp"), w.tenant_id, id, campaign, JSON.stringify(utm), JSON.stringify(normUtm(utm)), captured, sourceSystem]);
  if (p.consent?.channels?.length) {
    for (const ch of p.consent.channels) {
      await q.query("INSERT INTO consents (id, tenant_id, customer_id, contact_id, lead_id, channel, purpose, status, source, text_version, recorded_at, recorded_by, revoked_at, superseded_at, note) VALUES ($1,$2,NULL,NULL,$3,$4,$5,'granted',$6,$7,$8,NULL,NULL,NULL,NULL)",
        [newId("cst"), w.tenant_id, id, ch, p.consent.purpose, `Form website ${p.form_id ?? ""} (ô đồng ý)`.trim(), p.consent.text_version ?? null, captured]);
    }
  }
  let owner: string | null = null;
  let duty: string | null = null;
  if (status === "new") {
    const plan = await planRouting(q, { kind, product_interest: product, region: clean(p.region, 80), source: "form", phone_norm: cc.phone_norm, email_norm: cc.email_norm }, w.now, "Asia/Ho_Chi_Minh");
    const r = await applyRouting(q, { tenant_id: w.tenant_id, member_id: null, trace_id: w.correlation_id, now: w.now }, { id, code }, plan);
    owner = r.owner_id;
    duty = plan.duty_member_id;
  }
  await writeOutbox(q, { tenant_id: w.tenant_id, aggregate_type: "lead", aggregate_id: id, aggregate_version: 1, type: "LeadCaptured", payload: { lead_id: id, source_system: sourceSystem, external_id: ext }, correlation_id: w.correlation_id, actor_ref: "webhook:lead_form", at: w.now });
  await writeAudit(q, { tenant_id: w.tenant_id, actor_id: "system", actor_name: "Webhook form website", actor_type: "system", action: "lead.capture", object_type: "lead", object_id: id, summary: `Nhận lead ${code} từ ${sourceSystem}${status === "needs_info" ? " (thiếu liên hệ, vào hàng chờ bổ sung)" : ""}`, trace_id: w.correlation_id, at: w.now });
  const final = (await q.query<any>("SELECT status FROM leads WHERE id = $1", [id])).rows[0];
  return { lead_id: id, code, outcome: status === "needs_info" ? "queued_needs_info" : "created", status: final.status, owner_id: owner, duty_member_id: duty, duplicate: false };
}

registerWebhookProcessor("lead_form", (q, w, payload) => processLeadForm(q, w, payload) as unknown as Promise<Record<string, unknown>>);

export async function registerWebhookRoutes(app: FastifyInstance, deps: ServerDeps) {
  app.post("/api/v1/webhooks/lead_form", async (req, reply) => {
    const r = await receiveWebhook(req, deps, "lead_form");
    const out = await processReceipt(deps.db, deps.clock, "lead_form", r);
    if (!out.ok) {
      const invalid = /zod|invalid|expected/i.test(out.error ?? "");
      return reply.status(invalid ? 422 : 500).type("application/problem+json").send(problem(invalid ? "VALIDATION_FAILED" : "INTERNAL", r.correlation_id, invalid ? "Payload form không hợp lệ; đã ghi nhận để phát lại sau khi sửa" : undefined, undefined, { receipt_id: r.receipt_id }));
    }
    const res = out.result as unknown as LeadFormResult;
    const to = [res.owner_id, res.duty_member_id].filter(Boolean) as string[];
    if (to.length && !res.duplicate) {
      realtime.publish(r.tenant_id, to, { type: "lead.assigned", data: { id: res.lead_id }, at: deps.clock.nowIso() });
      realtime.publish(r.tenant_id, to, { type: "badge.changed", data: {}, at: deps.clock.nowIso() });
    }
    const meta = { request_id: String(req.id), trace_id: r.correlation_id, mode: deps.config.appMode, as_of: deps.clock.nowIso(), freshness: "fresh", completeness: "complete", definition_version: null, warnings: [], scope: { tenant_id: r.tenant_id, member_id: null, roles: [] } };
    return reply.status(res.duplicate || r.duplicate ? 200 : 201).send({ data: { lead_id: res.lead_id, code: res.code, outcome: res.outcome, status: res.status, duplicate: res.duplicate || r.duplicate, receipt_id: r.receipt_id, event_id: r.event_id }, meta });
  });
}
