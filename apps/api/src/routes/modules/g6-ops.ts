/**
 * G6 · vận hành (M31 phần lưu giữ + runbook, M32 kết nối):
 *  GET  /admin/integrations                      kết nối: chiều đồng bộ, watermark, lỗi, quyền, thu hồi (secret KHÔNG trả về)
 *  POST /admin/integrations/:kind/pause|resume   tạm dừng / tiếp tục theo runbook (trạng thái trước khi dừng được giữ, không giả "đã kết nối")
 *  GET  /admin/ops                               cờ runbook, sao lưu, diễn tập khôi phục, nhật ký thu hồi (chỉ số lượng)
 *  POST /admin/flags/:key                        tắt/mở AI retrieval, kết nối, traffic, xuất dữ liệu (xác nhận + lý do + step-up)
 *  GET  /admin/retention                         giữ pháp lý, yêu cầu xoá (2 trạng thái tách biệt), thu hồi, job dọn
 *  POST /documents/:id/legal-hold (+ /release)   đặt / gỡ giữ pháp lý
 *  POST /documents/:id/delete-request            ẩn khỏi phục vụ NGAY (recordRevocation kind delete_request); bytes giữ khi có hold (AC38)
 *  POST /admin/backups                           ảnh chụp bảng phục vụ ra kho byte (checksum)
 *  GET  /admin/restore-drills/preview            phạm vi ảnh hưởng trước khi khôi phục
 *  POST /admin/restore-drills (+ GET /:id)       đóng traffic → khôi phục → áp nhật ký → kiểm con trỏ → dựng chỉ mục → kiểm cổng → mở traffic (AC39)
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { CLASSIFICATION, CONNECTOR_STATUS, DomainError, zNote, zReason } from "@taki/contracts";
import { newId } from "@taki/domain";
import { enqueueJob, registerJobHandler, writeAudit, writeOutbox } from "@taki/runtime";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { auditDenied, loadDocuments, requireDocument, visibleDocuments, type DocRow } from "../../lib/access";
import { lite, membersLite } from "../../lib/common";
import { nextCode, recordRevocation } from "../../lib/serving";
import { appendJournal, objectExists, readJournal, deleteObject } from "../../lib/storage";
import { applyJournal, BACKUP_TABLES, backupKey, loadBackupObject, rebuildIndex, restoreTables, snapshotTables, verifyGate, verifyPointers, writeBackupObject, type StepResult } from "../../lib/g6-restore";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";

const KIND_INFO: Record<string, { permissions: string; revocation: string }> = {
  drive: { permissions: "Quyền đọc tối thiểu trên thư mục được giao; ACL nguồn được chụp lại khi đồng bộ", revocation: "Mất quyền hoặc xoá ở nguồn: chặn phục vụ ngay ở cổng, rồi mới dọn chỉ mục; chủ sở hữu xử lý theo lưu giữ" },
  sharepoint: { permissions: "Quyền đọc tối thiểu trên thư viện được giao", revocation: "Mất quyền nguồn chặn phục vụ trước khi dọn chỉ mục" },
  web: { permissions: "Chỉ tên miền trong allowlist; chặn IP nội bộ và chuyển hướng không hợp lệ", revocation: "Trang không còn truy cập được: giữ bản đã duyệt, đánh dấu cần rà soát" },
  workspace: { permissions: "Tạo việc và nhận xác nhận theo external_ref duy nhất; payload tối thiểu", revocation: "Chỉ ACK của hệ đích mới ghi đã đồng bộ; hết thời gian chờ giữ Unknown và tra cứu trước khi gửi lại" },
  crm: { permissions: "Nhận LeadAssigned, đọc liên kết nghiệp vụ theo quyền; không ghi trạng thái lead hay thanh toán", revocation: "Không đổi lead thành won hay xác nhận thanh toán từ checklist" },
  app05: { permissions: "Liên kết chính sách và hồ sơ giao dịch theo quyền người xem", revocation: "Liên kết mất quyền thì ẩn, không sao chép dữ liệu" },
  people: { permissions: "Đọc membership, đơn vị, thay đổi vai trò", revocation: "Thay đổi vai trò tăng epoch quyền; có hiệu lực ở request tiếp theo" },
  lms: { permissions: "Giao học và nhận kết quả đã xác thực", revocation: "Chưa kết nối: không tạo chứng nhận đạt giả" },
  agent_runtime: { permissions: "Tra cứu gói tri thức theo principal (người dùng ∩ agent), kiểm quyền mỗi lần dùng", revocation: "Thu hồi nguồn: gói bị tạm dừng hoặc nguồn bị chặn, không thay âm thầm" },
  transcript: { permissions: "Chỉ bản ghi được phép thu thập, có thông báo", revocation: "Thu hồi đồng ý: chặn phục vụ và dọn bản dẫn xuất" }
};

const FLAG_INFO: Record<string, { label: string; off: string; on: string }> = {
  ai_retrieval: { label: "AI retrieval", off: "Hỏi AI, gói agent và bộ đánh giá không nhận nguồn nào; tìm kiếm thường vẫn chạy theo quyền", on: "Mở lại phục vụ nguồn cho AI theo quyền và cổng phục vụ" },
  connectors: { label: "Kết nối", off: "Tạm dừng mọi kết nối (Drive, Workspace, CRM, People, LMS, Agent Runtime); lời gọi ra ngoài bị chặn", on: "Tiếp tục các kết nối đã bị runbook tạm dừng (giữ nguyên trạng thái trước đó)" },
  traffic: { label: "Traffic", off: "Đóng phục vụ cho mọi người dùng trừ admin kỹ thuật (dùng khi khôi phục hoặc sự cố)", on: "Mở lại phục vụ cho mọi người dùng; chỉ mở sau khi đã áp nhật ký thu hồi và kiểm con trỏ" },
  exports: { label: "Xuất dữ liệu", off: "Chặn tạo tệp xuất mới", on: "Cho phép xuất theo quyền riêng" }
};

export const SERVING_STATE_LABEL: Record<string, string> = { serving: "Đang phục vụ", hidden: "Đã ẩn khỏi phục vụ" };
export const BYTES_STATE_LABEL: Record<string, string> = { kept: "Giữ bytes (chưa lên lịch xoá)", held: "Giữ theo lưu trữ pháp lý: KHÔNG xoá bytes", purge_scheduled: "Đã lên lịch xoá vật lý", purged: "Đã xoá vật lý" };
export const REVOCATION_KIND_LABEL: Record<string, string> = { content: "Thu hồi nội dung", source_access_lost: "Mất quyền nguồn", legal: "Pháp lý", delete_request: "Yêu cầu xoá" };

const zAck = z.literal(true, { message: "Cần xác nhận đã xem phạm vi ảnh hưởng" });

async function findDoc(ctx: Ctx, idOrCode: string, action: string): Promise<DocRow> {
  const d = (await loadDocuments(ctx, "d.id = $1 OR d.code = $1", [idOrCode]))[0];
  if (!d) {
    await auditDenied(ctx, idOrCode.slice(0, 80), action, "not_found_in_tenant");
    throw new DomainError("NOT_FOUND");
  }
  return requireDocument(ctx, d.id, "read");
}

// ------------------------------------------------------------------ job xoá vật lý (kiểm giữ pháp lý NGAY trước khi xoá)

registerJobHandler("maintenance", "retention.purge", async (deps, job) => {
  const cleanupId = String(job.payload.cleanup_id);
  const at = deps.clock.nowIso();
  const out = await deps.db.tenantTx(job.tenant_id, async (q) => {
    const c = (await q.query<{ id: string; document_id: string; state: string }>("SELECT id, document_id, state FROM cleanup_jobs WHERE id = $1", [cleanupId])).rows[0];
    if (!c || c.state === "done") return { skipped: true };
    const hold = (await q.query<{ id: string }>("SELECT id FROM legal_holds WHERE document_id = $1 AND active LIMIT 1", [c.document_id])).rows[0];
    if (hold) {
      await q.query("UPDATE cleanup_jobs SET state = 'blocked_by_hold', reconciliation = $2, finished_at = $3 WHERE id = $1", [cleanupId, JSON.stringify({ blocked_by_hold: hold.id, checked_at: at }), at]);
      await q.query("UPDATE deletion_requests SET bytes_state = 'held', hold_id = $2 WHERE cleanup_job_id = $1", [cleanupId, hold.id]);
      return { blocked_by_hold: hold.id };
    }
    const sources = (await q.query<{ id: string; original_object_key: string | null; extraction_object_key: string | null }>("SELECT id, original_object_key, extraction_object_key FROM source_artifacts WHERE document_id = $1", [c.document_id])).rows;
    // Xoá bytes gốc và bản dẫn xuất ở kho object (đã kiểm giữ pháp lý ngay phía trên); đếm lại để đối soát
    for (const s of sources) {
      deleteObject(s.original_object_key);
      deleteObject(s.extraction_object_key);
    }
    const originals = sources.filter((s) => objectExists(s.original_object_key)).length;
    const derived = sources.filter((s) => objectExists(s.extraction_object_key)).length;
    await q.query("DELETE FROM chunks WHERE document_id = $1", [c.document_id]);
    await q.query("DELETE FROM answer_cache");
    await q.query("UPDATE exports SET status = 'revoked' WHERE EXISTS (SELECT 1 FROM document_versions v WHERE v.document_id = $1 AND v.id = ANY(exports.source_versions))", [c.document_id]);
    await q.query("UPDATE source_artifacts SET tombstoned_at = COALESCE(tombstoned_at, $2) WHERE document_id = $1", [c.document_id, at]);
    const items = [
      { key: "hold_check", label: "Kiểm giữ pháp lý ngay trước khi xoá", state: "done" },
      { key: "source_bytes", label: "Bytes nguồn gốc ở kho object", state: originals ? "pending" : "none", note: originals ? "Còn bytes chưa xoá được; kiểm tra quyền kho object" : sources.some((x) => x.original_object_key) ? "Đã xoá khỏi kho object" : "Không có bytes gốc do hệ quản lý" },
      { key: "derived", label: "Bản trích xuất/OCR dẫn xuất", state: derived ? "pending" : "none" },
      { key: "chunks", label: "Chunk chỉ mục", state: "done" },
      { key: "answer_cache", label: "Cache câu trả lời", state: "done" },
      { key: "exports", label: "Tệp xuất do hệ quản lý", state: "done" },
      { key: "db_content", label: "Nội dung phiên bản trong DB", state: "pending", note: "Phiên bản đã khoá bất biến; xoá vật lý cần quy trình purge có quyền riêng, không chạy bằng vai trò ứng dụng" },
      { key: "tombstone", label: "Tombstone nguồn", state: "done" }
    ];
    const remaining = items.filter((i) => i.state === "pending").map((i) => i.key);
    await q.query("UPDATE cleanup_jobs SET state = $2, items = $3, reconciliation = $4, finished_at = $5 WHERE id = $1", [cleanupId, remaining.length ? "partial" : "done", JSON.stringify(items), JSON.stringify({ remaining, checked_at: at }), at]);
    if (!remaining.length) {
      await q.query("UPDATE deletion_requests SET bytes_state = 'purged' WHERE cleanup_job_id = $1", [cleanupId]);
      await q.query("UPDATE source_artifacts SET bytes_purged_at = COALESCE(bytes_purged_at, $2) WHERE document_id = $1", [c.document_id, at]);
    }
    await writeAudit(q, { tenant_id: job.tenant_id, actor_id: "system:retention", actor_type: "system", action: "retention.purge_run", object_type: "document", object_id: c.document_id, summary: remaining.length ? `Xoá vật lý chưa hoàn tất: còn ${remaining.join(", ")}` : "Xoá vật lý hoàn tất", trace_id: job.correlation_id, at });
    return { remaining };
  });
  return { state: "done", result: out } as any;
});

export async function registerOps(app: FastifyInstance, _deps: ServerDeps) {
  // ------------------------------------------------------------------ M32 kết nối

  app.get("/api/v1/admin/integrations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("admin.integrations", "health.read", "acl.inspect");
    const admin = ctx.has("admin.integrations");
    const rows = await ctx.q<Record<string, any>>("SELECT id, kind, name, direction, purpose, status, provider_name, (secret_ref IS NOT NULL) AS secret_configured, sandbox_enabled, capabilities, simulate, watermark, last_success_at, last_error, owner_member_id, note, updated_at, version, paused_from_status, paused_at, paused_by, pause_reason, paused_by_flag FROM integrations ORDER BY CASE kind WHEN 'drive' THEN 1 WHEN 'sharepoint' THEN 2 WHEN 'workspace' THEN 3 WHEN 'crm' THEN 4 WHEN 'app05' THEN 5 WHEN 'people' THEN 6 WHEN 'lms' THEN 7 WHEN 'agent_runtime' THEN 8 ELSE 9 END");
    const mem = await membersLite(ctx, rows.flatMap((r) => [r.owner_member_id, r.paused_by]));
    const sources = await ctx.q<{ id: string; integration_kind: string; remote_file_id: string; remote_revision: string; remote_title: string; access_state: string; document_id: string | null; last_synced_revision: string | null; last_synced_at: Date | null; candidate_version_id: string | null; last_error: string | null }>("SELECT id, integration_kind, remote_file_id, remote_revision, remote_title, access_state, document_id, last_synced_revision, last_synced_at, candidate_version_id, last_error FROM connector_sources ORDER BY remote_file_id");
    const readable = new Map((await visibleDocuments(ctx)).map((d) => [d.id, d]));
    const calls = admin ? await ctx.q<{ connector: string; operation: string; outcome: string; error: string | null; created_at: Date }>("SELECT connector, operation, outcome, error, created_at FROM connector_calls ORDER BY created_at DESC LIMIT 100") : [];
    const flag = (await ctx.q<{ enabled: boolean }>("SELECT enabled FROM service_flags WHERE key = 'connectors'"))[0]?.enabled !== false;
    const data = rows.map((r) => {
      const src = sources.filter((s) => s.integration_kind === r.kind);
      const notConnected = r.status === "not_connected" || (r.status === "paused" && (r.paused_from_status ?? "not_connected") === "not_connected");
      return {
        id: r.id, kind: r.kind, name: r.name, direction: r.direction, purpose: r.purpose, status: r.status,
        status_label: CONNECTOR_STATUS[r.status]?.label ?? r.status,
        connection_label: notConnected ? (r.sandbox_enabled ? "Chưa kết nối thật · đang dùng mô phỏng" : "Chưa kết nối · không có mô phỏng") : CONNECTOR_STATUS[r.status]?.label ?? r.status,
        is_simulated: notConnected && r.sandbox_enabled,
        provider_name: r.provider_name,
        secret_configured: Boolean(r.secret_configured),
        secret_note: r.secret_configured ? "Bí mật đã cấu hình ở kho bí mật (không hiển thị)" : "Chưa cấu hình bí mật",
        sandbox_enabled: r.sandbox_enabled,
        capabilities: r.capabilities,
        watermark: r.watermark,
        watermark_note: r.watermark ? (notConnected ? "Mốc đồng bộ của nguồn mô phỏng, không phải nguồn thật" : "Mốc đồng bộ gần nhất") : "Chưa có mốc đồng bộ",
        last_success_at: iso(r.last_success_at),
        last_error: r.last_error,
        owner: lite(mem, r.owner_member_id),
        note: r.note,
        permissions: KIND_INFO[r.kind]?.permissions ?? null,
        revocation: KIND_INFO[r.kind]?.revocation ?? null,
        paused: r.status === "paused" ? { at: iso(r.paused_at), by: lite(mem, r.paused_by), reason: r.pause_reason, by_flag: Boolean(r.paused_by_flag), from_status: r.paused_from_status } : null,
        version: r.version,
        updated_at: iso(r.updated_at),
        sources: {
          total: src.length,
          access_lost: src.filter((s) => s.access_state !== "ok").length,
          items: src.filter((s) => s.document_id && readable.has(s.document_id)).map((s) => ({ id: s.id, remote_file_id: s.remote_file_id, remote_revision: s.remote_revision, remote_title: s.remote_title, access_state: s.access_state, document_code: readable.get(s.document_id!)!.code, last_synced_revision: s.last_synced_revision, last_synced_at: iso(s.last_synced_at), has_candidate: Boolean(s.candidate_version_id), last_error: s.last_error }))
        },
        recent_calls: admin ? calls.filter((c) => c.connector === r.kind).slice(0, 5).map((c) => ({ operation: c.operation, outcome: c.outcome, error: c.error, at: iso(c.created_at) })) : null,
        simulate: admin && ctx.config.appMode === "demo" ? r.simulate : null
      };
    });
    return sendOk(reply, { items: data, connectors_flag: flag, can_manage: admin, note: "Các kết nối chưa được cấu hình. Chọn nguồn, kiểm tra quyền và thử đồng bộ trước khi đưa vào sử dụng. Bản demo dùng adapter mô phỏng; không có thành công giả." }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  for (const op of ["pause", "resume"] as const) {
    app.post(`/api/v1/admin/integrations/:kind/${op}`, async (req, reply) =>
      withIdempotency(req, reply, `POST /admin/integrations/:kind/${op}`, async () => {
        const ctx = req.ctx;
        ctx.require("admin.integrations");
        const { kind } = req.params as { kind: string };
        const body = z.strictObject({ reason: zReason, expected_version: z.number().int().min(0) }).parse(req.body ?? {});
        const r = (await ctx.q<{ id: string; status: string; version: number; paused_from_status: string | null; paused_by_flag: boolean | null }>("SELECT id, status, version, paused_from_status, paused_by_flag FROM integrations WHERE kind = $1", [kind]))[0];
        if (!r) throw new DomainError("NOT_FOUND");
        if (r.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Kết nối đã thay đổi (phiên bản ${r.version}, bạn xem ${body.expected_version})`, { currentVersion: r.version });
        if (op === "pause" && r.status === "paused") throw new DomainError("CONFLICT", "Kết nối đang tạm dừng");
        if (op === "resume" && r.status !== "paused") throw new DomainError("CONFLICT", "Kết nối không ở trạng thái tạm dừng");
        if (op === "resume" && r.paused_by_flag) {
          const flagOn = (await ctx.q<{ enabled: boolean }>("SELECT enabled FROM service_flags WHERE key = 'connectors'"))[0]?.enabled !== false;
          if (!flagOn) throw new DomainError("CONFLICT", "Runbook đang dừng toàn bộ kết nối; mở lại cờ Kết nối trước");
        }
        const at = ctx.nowIso();
        const next = await ctx.tx(async (q) => {
          const u = op === "pause"
            ? await q.query<{ status: string; version: number }>("UPDATE integrations SET paused_from_status = status, status = 'paused', paused_at = $3, paused_by = $4, pause_reason = $5, paused_by_flag = false, updated_at = $3, version = version + 1 WHERE id = $1 AND version = $2 RETURNING status, version", [r.id, body.expected_version, at, ctx.member.id, body.reason])
            : await q.query<{ status: string; version: number }>("UPDATE integrations SET status = COALESCE(paused_from_status, 'not_connected'), paused_from_status = NULL, paused_at = NULL, paused_by = NULL, pause_reason = NULL, paused_by_flag = NULL, updated_at = $3, version = version + 1 WHERE id = $1 AND version = $2 RETURNING status, version", [r.id, body.expected_version, at]);
          if (!u.rows[0]) throw new DomainError("VERSION_CONFLICT", "Kết nối vừa thay đổi; tải lại", { currentVersion: r.version + 1 });
          await ctx.audit(q, { action: `integration.${op}d`, object_type: "integration", object_id: r.id, summary: `${op === "pause" ? "Tạm dừng" : "Tiếp tục"} kết nối ${kind}`, reason: body.reason, before: { status: r.status }, after: { status: u.rows[0].status } });
          await ctx.outbox(q, { aggregate_type: "integration", aggregate_id: r.id, aggregate_version: u.rows[0].version, type: op === "pause" ? "IntegrationPaused" : "IntegrationResumed", payload: { kind, status: u.rows[0].status } });
          return u.rows[0];
        });
        ctx.emit({ to: "tenant", type: "integration.updated", data: { id: r.id } });
        return { status: 200, body: { data: { kind, status: next.status, status_label: CONNECTOR_STATUS[next.status]?.label ?? next.status, version: next.version }, meta: ctx.meta() } };
      }, { required: true })
    );
  }

  // ------------------------------------------------------------------ runbook: cờ vận hành

  app.get("/api/v1/admin/ops", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("admin.ops", "audit.read");
    const flags = await ctx.q<{ key: string; enabled: boolean; reason: string | null; changed_by: string | null; changed_at: Date | null }>("SELECT key, enabled, reason, changed_by, changed_at FROM service_flags ORDER BY key");
    const backups = await ctx.q<{ id: string; code: string; tables: string[]; row_count: number; journal_seq: string | number; note: string | null; created_by: string; created_at: Date; checksum: string | null; size_bytes: number | null; object_key: string }>("SELECT id, code, tables, row_count, journal_seq, note, created_by, created_at, checksum, size_bytes, object_key FROM backups ORDER BY created_at DESC, code DESC LIMIT 20");
    const drills = await ctx.q<{ id: string; code: string; backup_id: string; state: string; traffic_opened: boolean; rpo_measured_minutes: number | null; rto_measured_seconds: number | null; started_by: string; started_at: Date; finished_at: Date | null; reason: string | null; journal_entries_applied: number | null }>("SELECT id, code, backup_id, state, traffic_opened, rpo_measured_minutes, rto_measured_seconds, started_by, started_at, finished_at, reason, journal_entries_applied FROM restore_drills ORDER BY started_at DESC, code DESC LIMIT 20");
    const mem = await membersLite(ctx, [...flags.map((f) => f.changed_by), ...backups.map((b) => b.created_by), ...drills.map((d) => d.started_by)]);
    const journal = readJournal(ctx.tenant.id);
    const ep = (await ctx.q<{ epoch: string | number; changed_at: Date }>("SELECT epoch, changed_at FROM acl_epochs LIMIT 1"))[0];
    const data = {
      flags: flags.map((f) => ({ key: f.key, label: FLAG_INFO[f.key]?.label ?? f.key, enabled: f.enabled, reason: f.reason, changed_by: lite(mem, f.changed_by), changed_at: iso(f.changed_at), impact_if_toggled: f.enabled ? FLAG_INFO[f.key]?.off : FLAG_INFO[f.key]?.on })),
      backups: backups.map((b) => ({ id: b.id, code: b.code, tables: b.tables, row_count: b.row_count, journal_seq: Number(b.journal_seq), note: b.note, created_by: lite(mem, b.created_by), created_at: iso(b.created_at), checksum: b.checksum, size_bytes: b.size_bytes, object_present: objectExists(b.object_key) })),
      drills: drills.map((d) => ({ ...d, started_by: lite(mem, d.started_by), started_at: iso(d.started_at), finished_at: iso(d.finished_at), backup_code: backups.find((b) => b.id === d.backup_id)?.code ?? null })),
      journal: { entries: journal.length, last_seq: journal.reduce((m, e) => Math.max(m, Number(e.seq ?? 0)), 0) || null, note: "Nhật ký thu hồi lưu NGOÀI DB (append-only); khôi phục phải áp lại trước khi mở traffic" },
      epoch: ep ? { epoch: Number(ep.epoch), changed_at: iso(ep.changed_at) } : null,
      targets: { rpo_minutes: null, rto_seconds: null, note: "Doanh nghiệp chưa chọn mục tiêu RPO/RTO; diễn tập chỉ ghi số đo được, không đánh giá đạt hay không đạt" },
      capabilities: { ops: ctx.has("admin.ops"), step_up_required: ctx.user.mfa_enabled }
    };
    return sendOk(reply, data, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.post("/api/v1/admin/flags/:key", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/flags/:key", async () => {
      const ctx = req.ctx;
      ctx.require("admin.ops");
      const { key } = z.object({ key: z.enum(["ai_retrieval", "connectors", "traffic", "exports"]) }).parse(req.params);
      const body = z.strictObject({ enabled: z.boolean(), reason: zReason, acknowledge_impact: zAck }).parse(req.body ?? {});
      if (ctx.user.mfa_enabled) ctx.requireStepUp();
      const cur = (await ctx.q<{ enabled: boolean }>("SELECT enabled FROM service_flags WHERE key = $1", [key]))[0];
      if (!cur) throw new DomainError("NOT_FOUND");
      if (cur.enabled === body.enabled) throw new DomainError("CONFLICT", `${FLAG_INFO[key].label} đang ở trạng thái ${body.enabled ? "bật" : "tắt"}`);
      const at = ctx.nowIso();
      const affected = await ctx.tx(async (q) => {
        await q.query("UPDATE service_flags SET enabled = $2, reason = $3, changed_by = $4, changed_at = $5 WHERE key = $1", [key, body.enabled, body.reason, ctx.member.id, at]);
        let n = 0;
        if (key === "connectors" && !body.enabled) {
          n = (await q.query("UPDATE integrations SET paused_from_status = status, status = 'paused', paused_at = $1, paused_by = $2, pause_reason = $3, paused_by_flag = true, updated_at = $1, version = version + 1 WHERE status <> 'paused' RETURNING id", [at, ctx.member.id, `Runbook dừng kết nối: ${body.reason}`])).rows.length;
        } else if (key === "connectors" && body.enabled) {
          n = (await q.query("UPDATE integrations SET status = COALESCE(paused_from_status, 'not_connected'), paused_from_status = NULL, paused_at = NULL, paused_by = NULL, pause_reason = NULL, paused_by_flag = NULL, updated_at = $1, version = version + 1 WHERE status = 'paused' AND paused_by_flag = true RETURNING id", [at])).rows.length;
        }
        await ctx.audit(q, { action: `runbook.${key}.${body.enabled ? "enabled" : "disabled"}`, object_type: "service_flag", object_id: key, summary: `${body.enabled ? "Mở" : "Tắt"} ${FLAG_INFO[key].label}${n ? ` (${n} kết nối)` : ""}`, reason: body.reason, before: { enabled: cur.enabled }, after: { enabled: body.enabled } });
        await ctx.outbox(q, { aggregate_type: "service_flag", aggregate_id: key, type: "ServiceFlagChanged", payload: { key, enabled: body.enabled } });
        return n;
      });
      ctx.emit({ to: "tenant", type: "integration.updated", data: { id: key } });
      return { status: 200, body: { data: { key, enabled: body.enabled, integrations_affected: affected, impact: body.enabled ? FLAG_INFO[key].on : FLAG_INFO[key].off }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------------ lưu giữ, giữ pháp lý, yêu cầu xoá

  app.get("/api/v1/admin/retention", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("retention.manage", "audit.read", "acl.inspect");
    const docs = await visibleDocuments(ctx);
    const byId = new Map(docs.map((d) => [d.id, d]));
    const ids = docs.map((d) => d.id);
    const holds = ids.length ? await ctx.q<{ id: string; document_id: string; reason: string; active: boolean; placed_by: string; placed_at: Date; released_by: string | null; released_at: Date | null }>("SELECT id, document_id, reason, active, placed_by, placed_at, released_by, released_at FROM legal_holds WHERE document_id = ANY($1) ORDER BY placed_at DESC", [ids]) : [];
    const dels = ids.length ? await ctx.q<{ id: string; code: string; document_id: string; reason: string; serving_state: string; bytes_state: string; hold_id: string | null; requested_by: string; requested_at: Date; cleanup_job_id: string | null }>("SELECT id, code, document_id, reason, serving_state, bytes_state, hold_id, requested_by, requested_at, cleanup_job_id FROM deletion_requests WHERE document_id = ANY($1) ORDER BY requested_at DESC", [ids]) : [];
    const rvs = ids.length ? await ctx.q<{ id: string; code: string; document_id: string; version_id: string | null; reason: string; kind: string; epoch: string | number; revoked_by: string; revoked_at: Date }>("SELECT id, code, document_id, version_id, reason, kind, epoch, revoked_by, revoked_at FROM revocations WHERE document_id = ANY($1) ORDER BY revoked_at DESC, code DESC LIMIT 50", [ids]) : [];
    const cls = ids.length ? await ctx.q<{ id: string; code: string; kind: string; document_id: string; revocation_id: string | null; state: string; items: any[]; reconciliation: Record<string, unknown>; finished_at: Date | null }>("SELECT id, code, kind, document_id, revocation_id, state, items, reconciliation, finished_at FROM cleanup_jobs WHERE document_id = ANY($1) ORDER BY created_at DESC", [ids]) : [];
    const mem = await membersLite(ctx, [...holds.flatMap((h) => [h.placed_by, h.released_by]), ...dels.map((d) => d.requested_by), ...rvs.map((r) => r.revoked_by)]);
    const docLite = (id: string) => { const d = byId.get(id)!; return { id: d.id, code: d.code, title: d.title }; };
    const data = {
      documents: docs.map((d) => ({ id: d.id, code: d.code, title: d.title, classification: d.classification, classification_label: CLASSIFICATION[d.classification]?.label ?? d.classification, lifecycle: d.lifecycle, legal_hold: d.legal_hold, serving_blocked: Boolean(d.serving_blocked_reason), version: d.version })),
      legal_holds: holds.map((h) => ({ id: h.id, document: docLite(h.document_id), reason: h.reason, active: h.active, placed_by: lite(mem, h.placed_by), placed_at: iso(h.placed_at), released_by: lite(mem, h.released_by), released_at: iso(h.released_at) })),
      deletion_requests: dels.map((d) => {
        const cl = cls.find((c) => c.id === d.cleanup_job_id);
        return { id: d.id, code: d.code, document: docLite(d.document_id), reason: d.reason, serving_state: d.serving_state, serving_label: SERVING_STATE_LABEL[d.serving_state], bytes_state: d.bytes_state, bytes_label: BYTES_STATE_LABEL[d.bytes_state], hold_id: d.hold_id, requested_by: lite(mem, d.requested_by), requested_at: iso(d.requested_at), purge_job: cl ? { code: cl.code, state: cl.state, items: cl.items, reconciliation: cl.reconciliation, finished_at: iso(cl.finished_at) } : null };
      }),
      revocations: rvs.map((r) => {
        const cl = cls.find((c) => c.revocation_id === r.id);
        return { id: r.id, code: r.code, document: docLite(r.document_id), version_id: r.version_id, kind: r.kind, kind_label: REVOCATION_KIND_LABEL[r.kind] ?? r.kind, reason: r.reason, epoch: Number(r.epoch), revoked_by: lite(mem, r.revoked_by) ?? { id: r.revoked_by, display_name: r.revoked_by.startsWith("system") ? "Hệ thống" : r.revoked_by, full_name: "", title: null, org_unit_id: null, avatar_color: null, status: "active" }, revoked_at: iso(r.revoked_at), cleanup: cl ? { code: cl.code, state: cl.state, reconciliation: cl.reconciliation } : null };
      }),
      can_manage: ctx.has("retention.manage"),
      rules: ["Thu hồi khỏi phục vụ, xoá mềm, xoá vật lý, giữ pháp lý và hết hạn bản sao lưu là các trạng thái tách biệt.", "Yêu cầu xoá ẩn tài liệu khỏi phục vụ ngay; bytes thuộc giữ pháp lý không bị xoá.", "Thời hạn lưu giữ theo chính sách doanh nghiệp được phê duyệt; bản thiết kế không ấn định thời hạn pháp lý."]
    };
    return sendOk(reply, data, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.post("/api/v1/documents/:id/legal-hold", async (req, reply) =>
    withIdempotency(req, reply, "POST /documents/:id/legal-hold", async () => {
      const ctx = req.ctx;
      ctx.require("retention.manage");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason, acknowledge_impact: zAck }).parse(req.body ?? {});
      const doc = await findDoc(ctx, id, "legal_hold");
      const active = await ctx.q<{ id: string }>("SELECT id FROM legal_holds WHERE document_id = $1 AND active", [doc.id]);
      if (active.length) throw new DomainError("CONFLICT", "Tài liệu đang được giữ pháp lý", { context: { hold_id: active[0].id } });
      const hid = newId("lh");
      const at = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        await q.query("INSERT INTO legal_holds (id, tenant_id, document_id, reason, active, placed_by, placed_at) VALUES ($1,$2,$3,$4,true,$5,$6)", [hid, ctx.tenant.id, doc.id, body.reason, ctx.member.id, at]);
        await q.query("UPDATE documents SET legal_hold = true, retention_class = 'legal_hold', updated_at = $2, version = version + 1 WHERE id = $1", [doc.id, at]);
        const held = await q.query<{ code: string }>("UPDATE deletion_requests SET bytes_state = 'held', hold_id = $2 WHERE document_id = $1 AND bytes_state = 'purge_scheduled' RETURNING code", [doc.id, hid]);
        await q.query("UPDATE cleanup_jobs SET state = 'blocked_by_hold', reconciliation = reconciliation || $2::jsonb WHERE document_id = $1 AND kind = 'purge' AND state IN ('queued','running','partial')", [doc.id, JSON.stringify({ blocked_by_hold: hid, at })]);
        await ctx.audit(q, { action: "retention.legal_hold_placed", object_type: "legal_hold", object_id: hid, summary: `Đặt giữ pháp lý ${doc.code}${held.rows.length ? ` (chặn xoá vật lý ${held.rows.map((r) => r.code).join(", ")})` : ""}`, reason: body.reason });
        await ctx.outbox(q, { aggregate_type: "document", aggregate_id: doc.id, type: "LegalHoldPlaced", payload: { document_id: doc.id, hold_id: hid } });
        // Giữ pháp lý là kiểm soát làm HẸP thao tác xoá: ghi nhật ký ngoài DB để khôi phục không làm mất (AC39)
        const seq = Number((await q.query<{ v: string }>("SELECT nextval('revocation_journal_seq')::text AS v")).rows[0].v);
        appendJournal(ctx.tenant.id, { seq, kind: "legal_hold_placed", hold: { id: hid, document_id: doc.id, reason: body.reason, placed_by: ctx.member.id, placed_at: at }, at });
        return { held: held.rows.map((r) => r.code) };
      });
      ctx.emit({ to: "tenant", type: "document.updated", data: { id: doc.id } });
      return { status: 201, body: { data: { hold_id: hid, document_id: doc.id, document_code: doc.code, deletion_requests_held: out.held }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/documents/:id/legal-hold/release", async (req, reply) =>
    withIdempotency(req, reply, "POST /documents/:id/legal-hold/release", async () => {
      const ctx = req.ctx;
      ctx.require("retention.manage");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason, acknowledge_impact: zAck }).parse(req.body ?? {});
      const doc = await findDoc(ctx, id, "legal_hold_release");
      const active = await ctx.q<{ id: string }>("SELECT id FROM legal_holds WHERE document_id = $1 AND active", [doc.id]);
      if (!active.length) throw new DomainError("CONFLICT", "Tài liệu không có giữ pháp lý đang hiệu lực");
      const at = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("UPDATE legal_holds SET active = false, released_by = $2, released_at = $3 WHERE document_id = $1 AND active", [doc.id, ctx.member.id, at]);
        await q.query("UPDATE documents SET legal_hold = false, retention_class = 'standard', updated_at = $2, version = version + 1 WHERE id = $1", [doc.id, at]);
        // Bytes đang giữ KHÔNG tự lên lịch xoá: cần yêu cầu xoá mới có lý do
        await q.query("UPDATE deletion_requests SET bytes_state = 'kept' WHERE document_id = $1 AND bytes_state = 'held'", [doc.id]);
        await ctx.audit(q, { action: "retention.legal_hold_released", object_type: "document", object_id: doc.id, summary: `Gỡ giữ pháp lý ${doc.code}; bytes giữ nguyên tới khi có yêu cầu xoá mới`, reason: body.reason });
        await ctx.outbox(q, { aggregate_type: "document", aggregate_id: doc.id, type: "LegalHoldReleased", payload: { document_id: doc.id } });
      });
      ctx.emit({ to: "tenant", type: "document.updated", data: { id: doc.id } });
      return { status: 200, body: { data: { document_id: doc.id, released: active.map((a) => a.id) }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/documents/:id/delete-request", async (req, reply) =>
    withIdempotency(req, reply, "POST /documents/:id/delete-request", async () => {
      const ctx = req.ctx;
      ctx.require("retention.manage");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason, acknowledge_impact: zAck }).parse(req.body ?? {});
      const doc = await findDoc(ctx, id, "delete_request");
      const open = await ctx.q<{ code: string }>("SELECT code FROM deletion_requests WHERE document_id = $1 AND serving_state = 'hidden' AND bytes_state <> 'purged'", [doc.id]);
      if (open.length) throw new DomainError("CONFLICT", `Tài liệu đã có yêu cầu xoá ${open[0].code}`);
      const hold = (await ctx.q<{ id: string; reason: string }>("SELECT id, reason FROM legal_holds WHERE document_id = $1 AND active ORDER BY placed_at LIMIT 1", [doc.id]))[0] ?? null;
      const delay = Number(ctx.tenant.settings.purge_delay_hours ?? 24) || 24;
      const at = ctx.nowIso();
      const purgeAt = new Date(ctx.now().getTime() + delay * 3_600_000).toISOString();
      const out = await ctx.tx(async (q) => {
        // 1) Ẩn khỏi phục vụ NGAY qua nhật ký thu hồi (chặn cổng trước khi dọn bất đồng bộ)
        const rv = await recordRevocation(q, { tenantId: ctx.tenant.id, documentId: doc.id, reason: `Yêu cầu xoá: ${body.reason}`, kind: "delete_request", actor: ctx.member.id, at, correlationId: ctx.traceId });
        const code = await nextCode(q, ctx.tenant.id, "DEL");
        const did = newId("del");
        // 2) Bytes: giữ khi có giữ pháp lý; không có thì lên lịch xoá vật lý (job kiểm hold lại ngay trước khi xoá)
        let cleanupId: string | null = null;
        let cleanupCode: string | null = null;
        if (!hold) {
          cleanupId = newId("cl");
          cleanupCode = await nextCode(q, ctx.tenant.id, "CL");
          const items = [{ key: "hold_check", label: "Kiểm giữ pháp lý ngay trước khi xoá", state: "queued" }, { key: "source_bytes", label: "Bytes nguồn gốc", state: "queued" }, { key: "derived", label: "Bản trích xuất/OCR", state: "queued" }, { key: "chunks", label: "Chunk chỉ mục", state: "queued" }, { key: "answer_cache", label: "Cache câu trả lời", state: "queued" }, { key: "exports", label: "Tệp xuất", state: "queued" }, { key: "db_content", label: "Nội dung phiên bản trong DB", state: "queued" }, { key: "tombstone", label: "Tombstone nguồn", state: "queued" }];
          await q.query("INSERT INTO cleanup_jobs (id, tenant_id, code, kind, document_id, revocation_id, state, items, reconciliation, created_by, created_at) VALUES ($1,$2,$3,'purge',$4,$5,'queued',$6,$7,$8,$9)", [cleanupId, ctx.tenant.id, cleanupCode, doc.id, rv.revocation_id, JSON.stringify(items), JSON.stringify({ scheduled_for: purgeAt }), ctx.member.id, at]);
          await enqueueJob(q, { tenant_id: ctx.tenant.id, queue: "maintenance", kind: "retention.purge", payload: { cleanup_id: cleanupId }, dedupe_key: `purge:${cleanupId}`, correlation_id: ctx.traceId, run_after: purgeAt, created_by: ctx.member.id });
        }
        const bytesState = hold ? "held" : "purge_scheduled";
        await q.query("INSERT INTO deletion_requests (id, tenant_id, code, document_id, reason, serving_state, bytes_state, hold_id, backup_expiry_note, requested_by, requested_at, cleanup_job_id) VALUES ($1,$2,$3,$4,$5,'hidden',$6,$7,$8,$9,$10,$11)", [did, ctx.tenant.id, code, doc.id, body.reason, bytesState, hold?.id ?? null, "Bản sao lưu cũ hết hạn theo chính sách sao lưu; khôi phục phải áp lại nhật ký thu hồi nên tài liệu vẫn bị ẩn", ctx.member.id, at, cleanupId]);
        await ctx.audit(q, { action: "retention.delete_requested", object_type: "deletion_request", object_id: did, summary: `Yêu cầu xoá ${doc.code}: ẩn khỏi phục vụ (${rv.code}); bytes ${hold ? "giữ theo giữ pháp lý" : "lên lịch xoá vật lý"}`, reason: body.reason, after: { serving_state: "hidden", bytes_state: bytesState, hold_id: hold?.id ?? null } });
        await ctx.outbox(q, { aggregate_type: "document", aggregate_id: doc.id, aggregate_version: rv.journal_seq, type: "DeletionRequested", payload: { document_id: doc.id, deletion_request_id: did, serving_state: "hidden", bytes_state: bytesState } });
        return { did, code, rv, bytesState, cleanupCode };
      });
      ctx.emit({ to: "tenant", type: "document.updated", data: { id: doc.id } });
      return {
        status: 201,
        body: {
          data: {
            deletion_request_id: out.did,
            code: out.code,
            document_id: doc.id,
            document_code: doc.code,
            serving_state: "hidden",
            serving_label: SERVING_STATE_LABEL.hidden,
            bytes_state: out.bytesState,
            bytes_label: BYTES_STATE_LABEL[out.bytesState],
            hold: hold ? { id: hold.id, reason: hold.reason } : null,
            revocation_code: out.rv.code,
            epoch: out.rv.epoch,
            purge: out.cleanupCode ? { cleanup_code: out.cleanupCode, scheduled_for: purgeAt } : null,
            explanation: hold ? "Tài liệu đã ẩn khỏi phục vụ (tìm kiếm, hỏi AI, gói agent, link tải). Bytes thuộc giữ pháp lý nên KHÔNG bị xoá; hai trạng thái được ghi tách biệt." : "Tài liệu đã ẩn khỏi phục vụ. Xoá vật lý được lên lịch và job sẽ kiểm lại giữ pháp lý ngay trước khi xoá."
          },
          meta: ctx.meta()
        }
      };
    }, { required: true })
  );

  // ------------------------------------------------------------------ sao lưu và diễn tập khôi phục (AC39)

  app.post("/api/v1/admin/backups", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/backups", async () => {
      const ctx = req.ctx;
      ctx.require("admin.ops");
      const body = z.strictObject({ note: zNote.optional() }).parse(req.body ?? {});
      const id = newId("bk");
      const at = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const code = await nextCode(q, ctx.tenant.id, "BK");
        const snap = await snapshotTables(q, ctx.tenant.id, at);
        const key = backupKey(ctx.tenant.id, id);
        const { checksum, size } = writeBackupObject(key, snap.payload);
        await q.query("INSERT INTO backups (id, tenant_id, code, object_key, tables, row_count, journal_seq, note, created_by, created_at, checksum, size_bytes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)", [id, ctx.tenant.id, code, key, [...BACKUP_TABLES], snap.rowCount, snap.payload.journal_seq, body.note ?? null, ctx.member.id, at, checksum, size]);
        await ctx.audit(q, { action: "ops.backup_created", object_type: "backup", object_id: id, summary: `Tạo bản sao lưu ${code}: ${snap.rowCount} dòng, mốc nhật ký ${snap.payload.journal_seq}` });
        await ctx.outbox(q, { aggregate_type: "backup", aggregate_id: id, type: "BackupCreated", payload: { backup_id: id, journal_seq: snap.payload.journal_seq } });
        return { code, rowCount: snap.rowCount, journalSeq: snap.payload.journal_seq, checksum, size };
      });
      return { status: 201, body: { data: { id, code: out.code, row_count: out.rowCount, journal_seq: out.journalSeq, checksum: out.checksum, size_bytes: out.size, tables: BACKUP_TABLES, created_at: at }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.get("/api/v1/admin/restore-drills/preview", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("admin.ops");
    const { backup_id } = z.object({ backup_id: z.string().min(1).max(80) }).parse(req.query ?? {});
    const b = (await ctx.q<{ id: string; code: string; object_key: string; checksum: string | null; row_count: number; journal_seq: string | number; created_at: Date }>("SELECT id, code, object_key, checksum, row_count, journal_seq, created_at FROM backups WHERE id = $1 OR code = $1", [backup_id]))[0];
    if (!b) throw new DomainError("NOT_FOUND");
    const journal = readJournal(ctx.tenant.id).filter((e) => Number(e.seq ?? 0) > Number(b.journal_seq));
    const docs = new Map((await ctx.q<{ id: string; code: string }>("SELECT id, code FROM documents")).map((d) => [d.id, d.code]));
    const traffic = (await ctx.q<{ enabled: boolean }>("SELECT enabled FROM service_flags WHERE key = 'traffic'"))[0]?.enabled !== false;
    return sendOk(reply, {
      backup: { id: b.id, code: b.code, created_at: iso(b.created_at), row_count: b.row_count, journal_seq: Number(b.journal_seq), object_present: objectExists(b.object_key) },
      age_minutes: Math.round((ctx.now().getTime() - new Date(b.created_at).getTime()) / 60000),
      journal_after_backup: journal.map((e) => ({ seq: Number(e.seq), kind: e.kind ?? "content", code: e.code ?? null, document_code: e.document_id ? docs.get(e.document_id) ?? null : null, grant_id: e.grant_id ?? e.grant?.id ?? null })),
      traffic_open: traffic,
      impact: [
        "Traffic đóng với mọi người dùng trừ admin kỹ thuật trong suốt quá trình khôi phục",
        "Bảng phục vụ (tài liệu, phiên bản, phát hành, con trỏ, chỉ mục, grant, giữ pháp lý) trở về trạng thái của bản sao lưu",
        `Nhật ký thu hồi được áp lại (${journal.length} mục mới hơn bản sao lưu) trước khi mở traffic`,
        "Chỉ mục được dựng lại đúng thế hệ của bản hiện hành; traffic chỉ mở khi các bước kiểm đạt"
      ]
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.post("/api/v1/admin/restore-drills", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/restore-drills", async () => {
      const ctx = req.ctx;
      ctx.require("admin.ops");
      const body = z.strictObject({ backup_id: z.string().min(1).max(80), reason: zReason, acknowledge_impact: zAck }).parse(req.body ?? {});
      ctx.requireStepUp();
      const b = (await ctx.q<{ id: string; code: string; object_key: string; checksum: string | null; journal_seq: string | number; created_at: Date }>("SELECT id, code, object_key, checksum, journal_seq, created_at FROM backups WHERE id = $1 OR code = $1", [body.backup_id]))[0];
      if (!b) throw new DomainError("NOT_FOUND");
      const running = await ctx.q<{ code: string }>("SELECT code FROM restore_drills WHERE state = 'running'");
      if (running.length) throw new DomainError("CONFLICT", `Đang có diễn tập ${running[0].code} chạy`);
      const t0 = Date.now();
      const startIso = ctx.nowIso();
      const steps: StepResult[] = [];
      const timed = async <T>(key: string, label: string, fn: () => Promise<{ ok: boolean; detail: Record<string, unknown>; note?: string | null; value?: T }>): Promise<{ ok: boolean; value?: T }> => {
        const s0 = Date.now();
        const started = ctx.nowIso();
        try {
          const r = await fn();
          steps.push({ key, label, state: r.ok ? "done" : "failed", started_at: started, duration_ms: Date.now() - s0, detail: r.detail, note: r.note ?? null });
          return { ok: r.ok, value: r.value };
        } catch (e) {
          steps.push({ key, label, state: "failed", started_at: started, duration_ms: Date.now() - s0, detail: { error: (e as Error).message }, note: null });
          throw e;
        }
      };
      const drillId = newId("drl");
      // Bước 1: đóng traffic (transaction riêng, có hiệu lực ngay với mọi request khác)
      const code = await timed<string>("close_traffic", "Đóng traffic (chỉ admin kỹ thuật truy cập)", async () => {
        const c = await ctx.tx(async (q) => {
          const dc = await nextCode(q, ctx.tenant.id, "DR");
          await q.query("UPDATE service_flags SET enabled = false, reason = $1, changed_by = $2, changed_at = $3 WHERE key = 'traffic'", [`Diễn tập khôi phục ${dc}: ${body.reason}`, ctx.member.id, startIso]);
          await q.query("INSERT INTO restore_drills (id, tenant_id, code, backup_id, state, steps, traffic_opened, started_by, started_at, reason) VALUES ($1,$2,$3,$4,'running','[]',false,$5,$6,$7)", [drillId, ctx.tenant.id, dc, b.id, ctx.member.id, startIso, body.reason]);
          await ctx.audit(q, { action: "ops.restore_started", object_type: "restore_drill", object_id: drillId, summary: `Bắt đầu diễn tập ${dc} từ ${b.code}: đóng traffic`, reason: body.reason });
          return dc;
        });
        return { ok: true, detail: { traffic: "closed" }, value: c };
      });
      const drillCode = code.value!;
      let failure: string | null = null;
      // Bước 2: kiểm object sao lưu
      const loaded = loadBackupObject(b.object_key, b.checksum, ctx.tenant.id);
      steps.push({ key: "verify_backup", label: "Kiểm toàn vẹn bản sao lưu (checksum, đúng doanh nghiệp)", state: loaded.ok ? "done" : "failed", started_at: ctx.nowIso(), duration_ms: 0, detail: { backup: b.code, checksum: b.checksum, problem: loaded.problem } });
      let journalApplied = 0;
      if (!loaded.ok) failure = loaded.problem;
      else {
        const payload = loaded.payload!;
        try {
          await ctx.tx(async (q) => {
            const at = ctx.nowIso();
            await timed("restore_tables", "Khôi phục bảng từ bản sao lưu", async () => ({ ok: true, detail: await restoreTables(q, payload, at) }));
            const j = await timed<Record<string, unknown>>("apply_journal", "Áp nhật ký thu hồi mới nhất (ngoài DB)", async () => {
              const d = await applyJournal(q, ctx.tenant.id, Number(b.journal_seq), at);
              return { ok: true, detail: d, value: d };
            });
            journalApplied = Number((j.value as any)?.entries_after_backup ?? 0);
            const p = await timed("verify_pointers", "Kiểm con trỏ hiện hành", async () => verifyPointers(q, at));
            if (!p.ok) throw new DomainError("CONFLICT", "Con trỏ hiện hành sau khôi phục không nhất quán");
            const ix = await timed("rebuild_index", "Dựng lại chỉ mục đúng thế hệ", async () => rebuildIndex(q, ctx.tenant.id, at));
            if (!ix.ok) throw new DomainError("CONFLICT", "Chỉ mục dựng lại trộn phiên bản hoặc còn chunk ngoài thế hệ phục vụ");
            const revokedDocs = ((j.value as any)?.revoked_documents ?? []) as string[];
            const g = await timed("verify_gate", "Kiểm cổng phục vụ: tài liệu đã thu hồi vẫn bị chặn", async () => verifyGate(q, revokedDocs));
            if (!g.ok) throw new DomainError("CONFLICT", "Tài liệu đã thu hồi còn được phục vụ sau khôi phục");
          });
        } catch (e) {
          failure = (e as Error).message;
          // Mọi bước trong transaction khôi phục đã được hoàn tác cùng nhau: ghi rõ để không hiểu nhầm là đã áp dụng
          for (const st of steps) if (["restore_tables", "apply_journal", "verify_pointers", "rebuild_index", "verify_gate"].includes(st.key) && st.state === "done") st.note = "Đã hoàn tác vì bước sau không đạt";
        }
      }
      const rpo = Math.round((new Date(startIso).getTime() - new Date(b.created_at).getTime()) / 60000);
      const rto = Math.ceil((Date.now() - t0) / 1000);
      const ok = !failure;
      // Bước cuối: mở traffic CHỈ khi mọi bước kiểm đạt; lỗi thì giữ đóng để admin xử lý
      const finishedAt = ctx.nowIso();
      if (ok) steps.push({ key: "open_traffic", label: "Mở traffic", state: "done", started_at: ctx.nowIso(), duration_ms: 0, detail: { traffic: "open" } });
      else steps.push({ key: "open_traffic", label: "Mở traffic", state: "skipped", started_at: ctx.nowIso(), duration_ms: 0, detail: { traffic: "closed" }, note: "Giữ đóng traffic vì có bước chưa đạt; dữ liệu đã quay về trạng thái trước khi khôi phục" });
      await ctx.tx(async (q) => {
        if (ok) await q.query("UPDATE service_flags SET enabled = true, reason = $1, changed_by = $2, changed_at = $3 WHERE key = 'traffic'", [`Mở lại sau diễn tập ${drillCode}`, ctx.member.id, finishedAt]);
        await q.query("UPDATE restore_drills SET state = $2, steps = $3, traffic_opened = $4, rpo_measured_minutes = $5, rto_measured_seconds = $6, finished_at = $7, journal_entries_applied = $8 WHERE id = $1", [drillId, ok ? "verified" : "failed", JSON.stringify(steps), ok, rpo, rto, finishedAt, journalApplied]);
        await writeAudit(q, { tenant_id: ctx.tenant.id, actor_id: ctx.member.id, actor_name: ctx.member.full_name, action: ok ? "ops.restore_verified" : "ops.restore_failed", object_type: "restore_drill", object_id: drillId, summary: ok ? `Diễn tập ${drillCode} hoàn tất các bước kiểm; mở traffic` : `Diễn tập ${drillCode} dừng: ${failure}; giữ đóng traffic`, reason: body.reason, trace_id: ctx.traceId, at: finishedAt, outcome: ok ? "allowed" : "denied" });
        await writeOutbox(q, { tenant_id: ctx.tenant.id, aggregate_type: "restore_drill", aggregate_id: drillId, type: ok ? "RestoreDrillVerified" : "RestoreDrillFailed", payload: { drill_id: drillId, backup_id: b.id }, correlation_id: ctx.traceId, actor_ref: ctx.member.id, at: finishedAt });
      });
      ctx.emit({ to: "tenant", type: "integration.updated", data: { id: "traffic" } });
      return {
        status: 201,
        body: {
          data: {
            id: drillId,
            code: drillCode,
            backup: { id: b.id, code: b.code, created_at: iso(b.created_at) },
            state: ok ? "verified" : "failed",
            traffic_opened: ok,
            failure,
            steps,
            measured: { rpo_minutes: rpo, rto_seconds: rto, note: "Số đo của lần diễn tập này trên bản demo. Doanh nghiệp chưa chọn mục tiêu RPO/RTO nên không đánh giá đạt hay không đạt." }
          },
          meta: ctx.meta()
        }
      };
    }, { required: true })
  );

  app.get("/api/v1/admin/restore-drills/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("admin.ops", "audit.read");
    const { id } = req.params as { id: string };
    const d = (await ctx.q<Record<string, any>>("SELECT * FROM restore_drills WHERE id = $1 OR code = $1", [id]))[0];
    if (!d) throw new DomainError("NOT_FOUND");
    const b = (await ctx.q<{ code: string; created_at: Date }>("SELECT code, created_at FROM backups WHERE id = $1", [d.backup_id]))[0];
    const mem = await membersLite(ctx, [d.started_by]);
    return sendOk(reply, { id: d.id, code: d.code, state: d.state, backup: b ? { id: d.backup_id, code: b.code, created_at: iso(b.created_at) } : null, steps: d.steps, traffic_opened: d.traffic_opened, measured: { rpo_minutes: d.rpo_measured_minutes, rto_seconds: d.rto_measured_seconds, note: "Số đo của lần diễn tập; không phải cam kết RPO/RTO" }, reason: d.reason, started_by: lite(mem, d.started_by), started_at: iso(d.started_at), finished_at: iso(d.finished_at), journal_entries_applied: d.journal_entries_applied }, ctx.meta({ as_of: ctx.nowIso() }));
  });
}
