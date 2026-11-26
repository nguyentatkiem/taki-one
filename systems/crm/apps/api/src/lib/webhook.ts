/**
 * Webhook nhận vào (đặc tả mục 16, M32, AC14, AC16): xác minh chữ ký HMAC + timestamp (±5 phút), chống replay và trùng theo
 * (tenant, source, event_id), log theo correlation_id. Bộ xử lý đăng ký theo nguồn để G7 phát lại có kiểm soát dùng cùng logic.
 *
 * Hợp đồng chữ ký (nội bộ, đề xuất): header
 *   x-taki-tenant: <tenant_id>, x-taki-event-id: <id duy nhất trong nguồn>, x-taki-timestamp: <unix giây>,
 *   x-taki-signature: sha256=<hex HMAC_SHA256(khoá nguồn, `${timestamp}.${raw_body}`)>
 * Khoá nguồn = HMAC_SHA256(WEBHOOK_SECRET, `${tenant_id}:${source}`) (demo); live lấy từ secret manager theo integrations.secret_ref.
 */
import type { FastifyRequest } from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Db, Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { newId } from "@taki/domain";
import type { Clock } from "@taki/domain";
import type { AppConfig } from "../config";

export function sourceKey(secret: string, tenantId: string, source: string): string {
  return createHmac("sha256", secret).update(`${tenantId}:${source}`).digest("hex");
}

export function signWebhook(secret: string, tenantId: string, source: string, timestamp: number, rawBody: string): string {
  return `sha256=${createHmac("sha256", sourceKey(secret, tenantId, source)).update(`${timestamp}.${rawBody}`).digest("hex")}`;
}

/** Header đã ký cho test/công cụ mô phỏng (không dùng trong luồng người dùng). */
export function signedHeaders(secret: string, tenantId: string, source: string, eventId: string, body: unknown, at: Date): Record<string, string> {
  const raw = JSON.stringify(body);
  const ts = Math.floor(at.getTime() / 1000);
  return { "content-type": "application/json", "x-taki-tenant": tenantId, "x-taki-event-id": eventId, "x-taki-timestamp": String(ts), "x-taki-signature": signWebhook(secret, tenantId, source, ts, raw) };
}

const SECRET_KEYS = /(token|secret|password|authorization|api_key)/i;
function stripSecrets(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripSecrets);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => !SECRET_KEYS.test(k)).map(([k, x]) => [k, stripSecrets(x)]));
  return v;
}

export interface WebhookReceipt { receipt_id: string; tenant_id: string; event_id: string; duplicate: boolean; correlation_id: string; payload: any }

/**
 * Xác minh và ghi nhận. Chữ ký sai/quá hạn → ghi receipt rejected (nếu biết tenant) rồi ném WEBHOOK_SIGNATURE_INVALID.
 * Trùng event_id → duplicate=true (handler trả 200 và KHÔNG xử lý lại).
 */
export async function receiveWebhook(req: FastifyRequest, deps: { db: Db; clock: Clock; config: AppConfig }, source: string): Promise<WebhookReceipt> {
  const h = req.headers;
  const tenantId = String(h["x-taki-tenant"] ?? "");
  const eventId = String(h["x-taki-event-id"] ?? "");
  const ts = Number(h["x-taki-timestamp"] ?? 0);
  const sig = String(h["x-taki-signature"] ?? "");
  const raw = (req as any).rawBody ?? JSON.stringify(req.body ?? {});
  const correlation = `trc_${String(req.id).replace(/^req_?/, "")}`;
  const now = deps.clock.now();
  const tenant = tenantId ? (await deps.db.system.query<{ id: string }>("SELECT id FROM tenants WHERE id = $1 AND status = 'active'", [tenantId])).rows[0] : undefined;
  if (!tenant || !eventId) throw new DomainError("WEBHOOK_SIGNATURE_INVALID", "Thiếu doanh nghiệp hoặc mã sự kiện");
  const expected = signWebhook(deps.config.webhookSecret, tenantId, source, ts, raw);
  const sigOk = sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  const fresh = Math.abs(now.getTime() / 1000 - ts) <= 300;
  const payload = (() => { try { return JSON.parse(raw); } catch { return null; } })();
  const record = (q: Queryable, status: string, error: string | null) =>
    q.query("INSERT INTO webhook_receipts (id, tenant_id, source, event_id, event_type, signature_ok, sent_at, status, error, attempts, payload_redacted, correlation_id, received_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10,$11,$12) ON CONFLICT (tenant_id, source, event_id) DO NOTHING RETURNING id",
      [newId("whr"), tenantId, source, status === "rejected_signature" || status === "rejected_replay" ? `${eventId}:${status}:${newId("x")}` : eventId, payload?.type ?? null, sigOk, ts ? new Date(ts * 1000).toISOString() : null, status, error, JSON.stringify(stripSecrets(payload)), correlation, now.toISOString()]);
  if (!sigOk || !fresh) {
    await deps.db.tenantTx(tenantId, (q) => record(q, sigOk ? "rejected_replay" : "rejected_signature", sigOk ? "Timestamp quá hạn (chống replay)" : "Chữ ký không hợp lệ"));
    throw new DomainError("WEBHOOK_SIGNATURE_INVALID");
  }
  const ins = await deps.db.tenantTx(tenantId, (q) => record(q, "accepted", null));
  if (!ins.rows.length) {
    const ex = (await deps.db.tq<{ id: string }>(tenantId, "SELECT id FROM webhook_receipts WHERE source = $1 AND event_id = $2", [source, eventId]))[0];
    return { receipt_id: ex?.id ?? "", tenant_id: tenantId, event_id: eventId, duplicate: true, correlation_id: correlation, payload };
  }
  return { receipt_id: ins.rows[0].id, tenant_id: tenantId, event_id: eventId, duplicate: false, correlation_id: correlation, payload };
}

/** Bộ xử lý theo nguồn (finance, orders, lead_form…). Chạy trong tenantTx; lỗi → receipt failed để G7 phát lại có kiểm soát. */
export type WebhookProcessor = (q: Queryable, ctx: { tenant_id: string; event_id: string; correlation_id: string; now: string }, payload: any) => Promise<Record<string, unknown> | void>;
const PROCESSORS = new Map<string, WebhookProcessor>();
export function registerWebhookProcessor(source: string, fn: WebhookProcessor) {
  PROCESSORS.set(source, fn);
}
export function webhookProcessor(source: string): WebhookProcessor | undefined {
  return PROCESSORS.get(source);
}

/** Chạy bộ xử lý cho một receipt và cập nhật trạng thái (processed / failed). Dùng cho cả lần nhận đầu và phát lại. */
export async function processReceipt(db: Db, clock: Clock, source: string, r: { receipt_id: string; tenant_id: string; event_id: string; correlation_id: string; payload: any }): Promise<{ ok: boolean; result?: Record<string, unknown> | void; error?: string }> {
  const fn = PROCESSORS.get(source);
  if (!fn) return { ok: false, error: `Chưa có bộ xử lý cho nguồn ${source}` };
  try {
    const result = await db.tenantTx(r.tenant_id, async (q) => {
      const out = await fn(q, { tenant_id: r.tenant_id, event_id: r.event_id, correlation_id: r.correlation_id, now: clock.nowIso() }, r.payload);
      await q.query("UPDATE webhook_receipts SET status = 'processed', processed_at = $2, error = NULL WHERE id = $1", [r.receipt_id, clock.nowIso()]);
      return out;
    });
    return { ok: true, result };
  } catch (e) {
    const msg = (e as Error)?.message ?? String(e);
    await db.tenantTx(r.tenant_id, (q) => q.query("UPDATE webhook_receipts SET status = 'failed', error = $2, attempts = attempts + 1 WHERE id = $1", [r.receipt_id, msg.slice(0, 500)]));
    return { ok: false, error: msg };
  }
}
