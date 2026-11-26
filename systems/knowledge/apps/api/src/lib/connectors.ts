/**
 * Adapter kết nối (đặc tả mục 13): Workspace (tạo việc theo external_ref), CRM/App 05, LMS, Drive, Agent Runtime.
 * Bản demo CHỈ có adapter MÔ PHỎNG chạy trong app ("hệ thống bên ngoài" ghi ở bảng sandbox_external). Không gọi mạng,
 * không giả "đã kết nối": integrations.status giữ not_connected; giao diện ghi "Chưa kết nối thật · đang dùng mô phỏng".
 *
 * Quy tắc gọi ra ngoài (master prompt mục 5):
 *  - Mỗi lệnh có request_key ổn định (lưu ở bản ghi nghiệp vụ TRƯỚC khi gọi).
 *  - Timeout KHÔNG mặc định thất bại: trạng thái giữ Unknown, lần sau TRA CỨU theo request_key trước khi gửi lại.
 *  - Mọi lời gọi ghi connector_calls (không chứa secret/payload nhạy cảm).
 *
 * Chế độ mô phỏng (integrations.simulate[operation]) để kiểm thử: "ok" (mặc định), "timeout_after_commit" (bên ngoài đã làm
 * nhưng mất phản hồi), "timeout_before_commit" (bên ngoài chưa làm), "error". Có hậu tố "_always" thì không tự reset.
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { newId } from "@taki/domain";

export type ConnectorKind = "drive" | "web" | "workspace" | "crm" | "app05" | "people" | "lms" | "agent_runtime";
export type SimMode = "ok" | "timeout_after_commit" | "timeout_before_commit" | "error";

export interface CallOutcome<T = Record<string, unknown>> {
  outcome: "ok" | "timeout" | "error";
  external_id: string | null;
  state: string | null;
  data: T | null;
  error: string | null;
}


export async function integrationOf(q: Queryable, kind: ConnectorKind): Promise<{ id: string; status: string; sandbox_enabled: boolean; simulate: Record<string, string> } | null> {
  return (await q.query<{ id: string; status: string; sandbox_enabled: boolean; simulate: Record<string, string> }>("SELECT id, status, sandbox_enabled, simulate FROM integrations WHERE kind = $1", [kind])).rows[0] ?? null;
}

/** Bảo đảm có thể gọi (sandbox bật hoặc đã kết nối thật). Chưa có gì → CAPABILITY_UNAVAILABLE (không giả thành công). */
export async function assertCallable(q: Queryable, kind: ConnectorKind): Promise<"sandbox" | "live"> {
  const flag = (await q.query<{ enabled: boolean }>("SELECT enabled FROM service_flags WHERE key = 'connectors'")).rows[0];
  if (flag && !flag.enabled) throw new DomainError("CAPABILITY_UNAVAILABLE", "Mọi kết nối đang tạm dừng theo runbook; trạng thái được giữ để tra cứu sau");
  const i = await integrationOf(q, kind);
  if (!i) throw new DomainError("CAPABILITY_UNAVAILABLE", `Chưa cấu hình kết nối ${kind}`);
  if (i.status === "connected") throw new DomainError("CAPABILITY_UNAVAILABLE", "Adapter thật chưa được triển khai trong bản này; cần đọc tài liệu chính thức của nhà cung cấp đã chọn");
  if (i.status === "paused") throw new DomainError("CAPABILITY_UNAVAILABLE", `Kết nối ${kind} đang tạm dừng theo runbook`);
  if (!i.sandbox_enabled) throw new DomainError("CAPABILITY_UNAVAILABLE", `Kết nối ${kind} chưa kết nối và không có môi trường mô phỏng`);
  return "sandbox";
}

async function takeSimMode(q: Queryable, kind: ConnectorKind, operation: string): Promise<SimMode> {
  const i = await integrationOf(q, kind);
  const raw = i?.simulate?.[operation] ?? "ok";
  const always = raw.endsWith("_always");
  const mode = raw.replace(/_always$/, "") as SimMode;
  if (!always && raw !== "ok" && i) {
    const next = { ...(i.simulate ?? {}) };
    delete next[operation];
    await q.query("UPDATE integrations SET simulate = $2 WHERE id = $1", [i.id, JSON.stringify(next)]);
  }
  return mode;
}

async function logCall(q: Queryable, tenantId: string, kind: ConnectorKind, operation: string, requestKey: string, object: { type: string; id: string }, outcome: string, externalId: string | null, error: string | null, actor: string | null, at: string) {
  await q.query("INSERT INTO connector_calls (id, tenant_id, connector, operation, request_key, object_type, object_id, outcome, external_id, error, actor_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)", [newId("ccl"), tenantId, kind, operation, requestKey, object.type, object.id, outcome, externalId, error, actor, at]);
}

/**
 * Gọi "bên ngoài" (sandbox). `exec` mô phỏng xử lý phía nhà cung cấp và trả {external_id, state, data}.
 * Idempotent theo request_key phía nhà cung cấp: cùng key → trả bản ghi đã có (như nhà cung cấp chống trùng).
 */
export async function callExternal<T extends Record<string, unknown>>(
  q: Queryable,
  args: { tenantId: string; kind: ConnectorKind; operation: string; requestKey: string; object: { type: string; id: string }; actor: string | null; at: string; payload: Record<string, unknown>; exec: () => { external_id: string; state: string; data: T } }
): Promise<CallOutcome<T>> {
  await assertCallable(q, args.kind);
  const mode = await takeSimMode(q, args.kind, args.operation);
  const existing = (await q.query<{ external_id: string; state: string; payload: T }>("SELECT external_id, state, payload FROM sandbox_external WHERE connector = $1 AND request_key = $2", [args.kind, args.requestKey])).rows[0];
  if (mode === "error") {
    await logCall(q, args.tenantId, args.kind, args.operation, args.requestKey, args.object, "error", null, "Nhà cung cấp trả lỗi (mô phỏng)", args.actor, args.at);
    return { outcome: "error", external_id: null, state: null, data: null, error: "Nhà cung cấp trả lỗi (mô phỏng)" };
  }
  if (mode === "timeout_before_commit") {
    await logCall(q, args.tenantId, args.kind, args.operation, args.requestKey, args.object, "timeout", null, "Hết thời gian chờ (bên ngoài chưa nhận)", args.actor, args.at);
    return { outcome: "timeout", external_id: null, state: null, data: null, error: "Hết thời gian chờ phản hồi" };
  }
  let rec = existing;
  if (!rec) {
    const r = args.exec();
    await q.query("INSERT INTO sandbox_external (id, tenant_id, connector, operation, request_key, external_id, state, payload, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)", [newId("sbx"), args.tenantId, args.kind, args.operation, args.requestKey, r.external_id, r.state, JSON.stringify({ ...r.data, request: args.payload }), args.at]);
    rec = { external_id: r.external_id, state: r.state, payload: r.data };
  }
  if (mode === "timeout_after_commit") {
    await logCall(q, args.tenantId, args.kind, args.operation, args.requestKey, args.object, "timeout", null, "Hết thời gian chờ (bên ngoài có thể đã xử lý)", args.actor, args.at);
    return { outcome: "timeout", external_id: null, state: null, data: null, error: "Hết thời gian chờ phản hồi; trạng thái chưa rõ" };
  }
  await logCall(q, args.tenantId, args.kind, args.operation, args.requestKey, args.object, "ok", rec.external_id, null, args.actor, args.at);
  return { outcome: "ok", external_id: rec.external_id, state: rec.state, data: rec.payload, error: null };
}

/** Tra cứu theo request_key (bước bắt buộc trước khi gửi lại sau timeout/Unknown). */
export async function lookupExternal<T = Record<string, unknown>>(q: Queryable, args: { tenantId: string; kind: ConnectorKind; operation: string; requestKey: string; object: { type: string; id: string }; actor: string | null; at: string }): Promise<{ found: boolean; external_id: string | null; state: string | null; data: T | null }> {
  await assertCallable(q, args.kind);
  const rec = (await q.query<{ external_id: string; state: string; payload: T }>("SELECT external_id, state, payload FROM sandbox_external WHERE connector = $1 AND request_key = $2", [args.kind, args.requestKey])).rows[0];
  await logCall(q, args.tenantId, args.kind, `${args.operation}.lookup`, args.requestKey, args.object, rec ? "lookup_found" : "lookup_not_found", rec?.external_id ?? null, null, args.actor, args.at);
  return rec ? { found: true, external_id: rec.external_id, state: rec.state, data: rec.payload } : { found: false, external_id: null, state: null, data: null };
}

/** Cập nhật trạng thái phía "bên ngoài" (mô phỏng diễn tiến: khách ký, LMS cấp quyền...). Chỉ dùng trong demo/test. */
export async function setExternalState(q: Queryable, kind: ConnectorKind, requestKey: string, state: string, patch: Record<string, unknown> = {}, at: string) {
  await q.query("UPDATE sandbox_external SET state = $3, payload = payload || $4::jsonb, updated_at = $5 WHERE connector = $1 AND request_key = $2", [kind, requestKey, state, JSON.stringify(patch), at]);
}
