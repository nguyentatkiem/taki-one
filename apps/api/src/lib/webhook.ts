/**
 * Nhận webhook (đặc tả mục 15; AC18, AC19, AC20). Thứ tự bắt buộc:
 *   1. Xác thực chữ ký HMAC trên raw body + timestamp trong ±5 phút (chống replay). Sai → 401, ghi inbox "rejected",
 *      KHÔNG đổi trạng thái tiền, log không chứa secret/chữ ký.
 *   2. Kiểm tra merchant account thuộc doanh nghiệp nào (provider_accounts). Không khớp → rejected.
 *   3. Lưu inbox (provider + event_id duy nhất) TRƯỚC khi ACK. Event trùng → trả trạng thái xử lý cũ, không xử lý lại.
 *   4. Xử lý bất đồng bộ qua job (queue integration) bằng processor đã đăng ký; processor đọc nguồn/state machine,
 *      không suy diễn thứ tự theo thời điểm đến.
 * Định dạng sự kiện mô phỏng: { id, type, created, merchant_account, data: {...} }, header "x-taki-signature: t=<ts>,v1=<hex>".
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Queryable } from "@taki/db";
import { newId } from "@taki/domain";
import { verifyWebhook } from "@taki/domain/server";
import { enqueueJob, registerJobHandler, type RuntimeDeps } from "@taki/runtime";
import type { ServerDeps } from "../server";

export interface WebhookEvent {
  id: string;
  type: string;
  created?: number;
  merchant_account: string;
  data: Record<string, any>;
}

export interface InboxRow {
  id: string;
  tenant_id: string;
  legal_entity_id: string;
  provider: string;
  event_id: string;
  event_type: string;
  merchant_account: string;
  payload: WebhookEvent;
  received_at: string;
}

/** Processor nhận q trong tenantTx; trả outcome mô tả (applied, duplicate_source, ignored_stale...). Ném lỗi → retry/dead-letter. */
export type WebhookProcessor = (q: Queryable, ev: InboxRow, deps: RuntimeDeps) => Promise<string>;
const PROCESSORS = new Map<string, WebhookProcessor>();
export function registerWebhookProcessor(provider: string, fn: WebhookProcessor) {
  PROCESSORS.set(provider, fn);
}

registerJobHandler("integration", "webhook", async (deps, job) => {
  const inboxId = String(job.payload.inbox_id);
  const row = (await deps.db.system.query<InboxRow & { status: string; attempts: number }>("SELECT w.*, p.legal_entity_id FROM webhook_inbox w LEFT JOIN provider_accounts p ON p.provider = w.provider AND p.merchant_account = w.merchant_account WHERE w.id = $1", [inboxId])).rows[0];
  if (!row || row.status !== "received") return { state: "done", result: { skipped: true } };
  const fn = PROCESSORS.get(row.provider);
  if (!fn) {
    await deps.db.system.query("UPDATE webhook_inbox SET status = 'failed', error = $2 WHERE id = $1", [inboxId, "Chưa có processor cho nguồn này"]);
    return { state: "failed", error: "no processor" };
  }
  try {
    const outcome = await deps.db.tenantTx(row.tenant_id, (q) => fn(q, { ...row, received_at: new Date(row.received_at).toISOString() }, deps));
    await deps.db.system.query("UPDATE webhook_inbox SET status = 'processed', outcome = $2, processed_at = $3, attempts = attempts + 1 WHERE id = $1", [inboxId, outcome, deps.clock.nowIso()]);
    return { state: "done", result: { outcome } };
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).slice(0, 400);
    const attempts = row.attempts + 1;
    if (attempts >= 5) {
      await deps.db.system.query("UPDATE webhook_inbox SET status = 'dead', error = $2, attempts = $3 WHERE id = $1", [inboxId, msg, attempts]);
      await deps.db.system.query("INSERT INTO dead_letters (id, tenant_id, source, error_class, redacted_payload, created_at) VALUES ($1,$2,$3,'webhook',$4,$5)", [newId("dl"), row.tenant_id, `webhook:${row.provider}`, JSON.stringify({ inbox_id: inboxId, event_id: row.event_id, error: msg }), deps.clock.nowIso()]);
      return { state: "dead", error: msg };
    }
    await deps.db.system.query("UPDATE webhook_inbox SET attempts = $2, error = $3 WHERE id = $1", [inboxId, attempts, msg]);
    return { state: "retry", run_after: new Date(deps.clock.now().getTime() + 30_000 * attempts).toISOString(), error: msg, retry_class: "processor" };
  }
});

export async function receiveWebhook(req: FastifyRequest, reply: FastifyReply, deps: ServerDeps, provider: string) {
  const now = deps.clock.nowIso();
  const raw = req.rawBody ?? "";
  const secret = deps.config.webhookSecrets[provider];
  let ev: Partial<WebhookEvent> = {};
  try {
    ev = JSON.parse(raw || "{}");
  } catch {
    ev = {};
  }
  const eventId = typeof ev.id === "string" && ev.id ? ev.id.slice(0, 120) : `invalid_${newId("evt")}`;
  const v = secret ? verifyWebhook(secret, raw, req.headers["x-taki-signature"] as string | undefined, Math.floor(deps.clock.now().getTime() / 1000)) : { ok: false, reason: "unknown_provider", timestamp: null };
  const redacted = { id: ev.id ?? null, type: ev.type ?? null, merchant_account: ev.merchant_account ?? null, data_keys: Object.keys(ev.data ?? {}) };
  if (!v.ok) {
    // Ghi nhận từ chối (không lưu chữ ký, không lưu payload đầy đủ). Event id có thể giả mạo nên dùng id riêng.
    await deps.db.system.query("INSERT INTO webhook_inbox (id, tenant_id, provider, event_id, event_type, merchant_account, signature_ok, payload, status, outcome, received_at) VALUES ($1,NULL,$2,$3,$4,$5,false,$6,'rejected',$7,$8)", [newId("whk"), provider, `rejected:${newId("x")}`, String(ev.type ?? "unknown").slice(0, 80), ev.merchant_account ?? null, JSON.stringify(redacted), v.reason, now]);
    return reply.status(401).type("application/problem+json").send({ type: "https://taki-ocp.local/problems/webhook_signature_invalid", title: "Chữ ký webhook không hợp lệ", status: 401, code: "WEBHOOK_SIGNATURE_INVALID", detail: "Từ chối: chữ ký hoặc thời điểm không hợp lệ", retryable: false });
  }
  const acct = ev.merchant_account ? (await deps.db.system.query<{ tenant_id: string; legal_entity_id: string; status: string }>("SELECT tenant_id, legal_entity_id, status FROM provider_accounts WHERE provider = $1 AND merchant_account = $2", [provider, ev.merchant_account])).rows[0] : undefined;
  if (!acct || acct.status !== "active" || !ev.type || !ev.data) {
    await deps.db.system.query("INSERT INTO webhook_inbox (id, tenant_id, provider, event_id, event_type, merchant_account, signature_ok, payload, status, outcome, received_at) VALUES ($1,NULL,$2,$3,$4,$5,true,$6,'rejected','unknown_merchant_or_malformed',$7) ON CONFLICT (provider, event_id) DO NOTHING", [newId("whk"), provider, eventId, String(ev.type ?? "unknown"), ev.merchant_account ?? null, JSON.stringify(redacted), now]);
    return reply.status(422).send({ code: "VALIDATION_FAILED", detail: "Merchant account không thuộc doanh nghiệp nào hoặc sự kiện thiếu trường" });
  }
  const id = newId("whk");
  const ins = await deps.db.system.query<{ id: string }>("INSERT INTO webhook_inbox (id, tenant_id, provider, event_id, event_type, merchant_account, signature_ok, payload, status, received_at) VALUES ($1,$2,$3,$4,$5,$6,true,$7,'received',$8) ON CONFLICT (provider, event_id) DO NOTHING RETURNING id", [id, acct.tenant_id, provider, eventId, ev.type, ev.merchant_account, JSON.stringify(ev), now]);
  if (!ins.rows.length) {
    const prev = (await deps.db.system.query<{ id: string; status: string; outcome: string | null }>("SELECT id, status, outcome FROM webhook_inbox WHERE provider = $1 AND event_id = $2", [provider, eventId])).rows[0];
    return reply.status(200).header("idempotent-replay", "true").send({ data: { inbox_id: prev?.id, status: prev?.status, outcome: prev?.outcome, duplicate: true } });
  }
  await deps.db.systemTx((q) => enqueueJob(q, { tenant_id: acct.tenant_id, queue: "integration", kind: "webhook", payload: { inbox_id: id }, dedupe_key: `webhook:${id}`, correlation_id: `trc_${id}`, run_after: now }));
  return reply.status(202).send({ data: { inbox_id: id, status: "received", duplicate: false } });
}

export async function registerWebhookRoutes(app: FastifyInstance, deps: ServerDeps) {
  app.post("/api/v1/webhooks/:provider", async (req, reply) => {
    const { provider } = req.params as { provider: string };
    if (!/^[a-z_]{2,40}$/.test(provider)) return reply.status(404).send({ code: "NOT_FOUND" });
    return receiveWebhook(req, reply, deps, provider);
  });
}
