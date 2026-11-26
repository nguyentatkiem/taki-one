/**
 * G1 · Nguồn kết nối (Drive MÔ PHỎNG, chưa kết nối thật) và Góp tri thức từ thực tế (M38).
 * - Drive: thay đổi nội dung → bản ứng viên nháp, không ghi đè bản đã duyệt; mất quyền/xoá nguồn → chặn phục vụ (AC11).
 *   Hai đường: POST /connectors/drive/sync (kéo) và webhook "drive" (đẩy, có chữ ký, inbox trước ACK, bỏ sự kiện cũ theo revision).
 * - Góp tri thức: luôn là NHÁP RIÊNG của người góp; ghi âm chỉ khi người dùng xác nhận thông báo thu thập; không tự gửi/công bố.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { CONNECTOR_STATUS, DomainError, zExpectedVersion } from "@taki/contracts";
import { detectPromptInjection, newId } from "@taki/domain";
import { versionHash } from "@taki/domain/server";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { aclSnapshot, canSeeNonCurrent, decide, loadDocuments, memberPrincipal, requireDocument } from "../../lib/access";
import { assertCallable } from "../../lib/connectors";
import { notify } from "../../lib/notify";
import { flagEnabled, nextCode } from "../../lib/serving";
import { registerWebhookProcessor } from "../../lib/webhook";
import { asQ, requireActiveMember } from "../../lib/g1-common";
import { revisionNumber, syncConnectorSource, type ConnectorSourceRow } from "../../lib/g1-pipeline";
import type { ServerDeps } from "../../server";

// ------------------------------------------------------------------ webhook "drive" (đẩy thay đổi từ nguồn mô phỏng)
registerWebhookProcessor("drive", async (q, ev, deps) => {
  const d = (ev.payload?.data ?? {}) as Record<string, unknown>;
  const remoteId = String(d.remote_file_id ?? d.file_id ?? "");
  const s = (await q.query<ConnectorSourceRow>("SELECT * FROM connector_sources WHERE integration_kind = 'drive' AND remote_file_id = $1 FOR UPDATE", [remoteId])).rows[0];
  if (!s) return "ignored_unknown_source";
  const at = deps.clock.nowIso();
  if (ev.event_type === "FileChanged") {
    const rev = String(d.revision ?? "");
    // Sự kiện đến muộn (revision cũ hơn) không khôi phục nội dung cũ
    if (revisionNumber(rev) <= revisionNumber(s.remote_revision)) return "ignored_stale_revision";
    const content = typeof d.content === "string" && d.content.length ? d.content : s.remote_content ?? "";
    await q.query("UPDATE connector_sources SET remote_revision = $2, remote_content = $3, remote_hash = $4, remote_title = COALESCE($5, remote_title) WHERE id = $1", [s.id, rev, content, versionHash(content), typeof d.title === "string" ? d.title : null]);
  } else if (ev.event_type === "FileAccessLost" || ev.event_type === "FilePermissionRemoved") {
    await q.query("UPDATE connector_sources SET access_state = 'lost' WHERE id = $1", [s.id]);
  } else if (ev.event_type === "FileDeleted") {
    await q.query("UPDATE connector_sources SET access_state = 'deleted' WHERE id = $1", [s.id]);
  } else return "ignored_type";
  // Runbook "dừng connector": chỉ ghi nhận trạng thái nguồn, đồng bộ sau
  if (!(await flagEnabled(q, "connectors"))) return "recorded_connectors_paused";
  const r = await syncConnectorSource(q, { tenantId: ev.tenant_id, sourceId: s.id, at, actor: "system:drive", correlationId: `trc_${ev.id}` });
  return r.outcome;
});

const zContribution = z.strictObject({
  topic: z.string().trim().min(3, "Chủ đề tối thiểu 3 ký tự").max(160),
  kind: z.enum(["text", "audio", "file"]),
  body: z.string().trim().max(5000).optional(),
  audio_consent: z.strictObject({ acknowledged: z.literal(true), notice_version: z.string().max(40) }).optional(),
  attachment_ref: z.string().trim().max(300).optional(),
  source_note: z.string().trim().max(500).optional(),
  reviewer_id: z.string().max(80).nullable().optional(),
  target_document_id: z.string().max(80).nullable().optional()
});

const AUDIO_NOTICE_VERSION = "TB-THU-AM-01";

interface ContributionRow {
  id: string;
  code: string;
  topic: string;
  kind: "text" | "audio" | "file";
  body: string | null;
  audio_consent_at: string | null;
  attachment_ref: string | null;
  source_note: string | null;
  reviewer_member_id: string | null;
  target_document_id: string | null;
  status: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  version: number;
}

async function validateContribution(ctx: Ctx, b: z.infer<typeof zContribution>) {
  const fe: Record<string, string> = {};
  if (b.kind === "text" && !b.body?.trim()) fe.body = "Nhập ghi chú đề xuất";
  if (b.kind === "audio" && !b.audio_consent) fe.audio_consent = "Cần xác nhận thông báo thu thập trước khi ghi âm; hệ thống không tự thu âm";
  if (b.kind === "file" && !b.attachment_ref?.trim()) fe.attachment_ref = "Ghi tham chiếu tệp bằng chứng";
  if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Góp tri thức chưa đủ thông tin", { fieldErrors: fe });
  const target = b.target_document_id ? await requireDocument(ctx, b.target_document_id, "read") : null;
  let reviewer: { id: string } | null = null;
  if (b.reviewer_id) {
    reviewer = await requireActiveMember(ctx, b.reviewer_id, "reviewer_id");
    if (target) {
      // Người duyệt phải đọc được tài liệu liên quan (không mở rộng quyền qua góp ý)
      const snap = await aclSnapshot(ctx);
      if (!decide(snap, await memberPrincipal(ctx, reviewer.id), target, "read").allowed) throw new DomainError("VALIDATION_FAILED", "Người duyệt chưa có quyền đọc tài liệu liên quan", { fieldErrors: { reviewer_id: "Chọn người đọc được tài liệu liên quan" } });
    }
  }
  return { target, reviewer };
}

async function serializeContributions(ctx: Ctx, rows: ContributionRow[]) {
  const people = await membersLite(ctx, rows.flatMap((r) => [r.reviewer_member_id, r.created_by]));
  const docs = await loadDocuments(ctx, "d.id = ANY($1)", [rows.map((r) => r.target_document_id).filter(Boolean)]);
  const snap = await aclSnapshot(ctx);
  return rows.map((r) => {
    const d = docs.find((x) => x.id === r.target_document_id);
    const readable = d && decide(snap, ctx.principal, d, "read").allowed;
    const flags = detectPromptInjection(`${r.topic}\n${r.body ?? ""}`);
    return {
      id: r.id, code: r.code, topic: r.topic, kind: r.kind, body: r.body, audio_consent_at: iso(r.audio_consent_at), attachment_ref: r.attachment_ref, source_note: r.source_note,
      reviewer: lite(people, r.reviewer_member_id), created_by: lite(people, r.created_by), mine: r.created_by === ctx.member.id,
      target_document: d && readable ? { id: d.id, code: d.code, title: d.title } : r.target_document_id ? { id: null, code: null, title: null, hidden_reason: "Ngoài phạm vi bạn được xem" } : null,
      status: r.status, flags: flags.length ? ["instruction_like"] : [], created_at: iso(r.created_at), updated_at: iso(r.updated_at), row_version: r.version
    };
  });
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  // ------------------------------------------------------------------ nguồn kết nối
  app.get("/api/v1/connectors/sources", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("import.create", "import.review", "taxonomy.manage", "admin.integrations");
    const rows = await ctx.q<ConnectorSourceRow & { created_at: string }>("SELECT * FROM connector_sources ORDER BY integration_kind, remote_file_id");
    const docs = await loadDocuments(ctx, "d.id = ANY($1)", [rows.map((r) => r.document_id).filter(Boolean)]);
    const snap = await aclSnapshot(ctx);
    const integ = (await ctx.q<{ kind: string; status: string; sandbox_enabled: boolean; last_success_at: string | null }>("SELECT kind, status, sandbox_enabled, last_success_at FROM integrations"));
    const connectors = await flagEnabled(asQ(ctx), "connectors");
    const out = [];
    for (const r of rows) {
      const d = docs.find((x) => x.id === r.document_id);
      const readable = Boolean(d && decide(snap, ctx.principal, d, "read").allowed);
      if (!readable && !ctx.has("admin.integrations")) continue;
      let candidate: { id: string; label: string; content_state: string } | null = null;
      if (readable && r.candidate_version_id) {
        const v = (await ctx.q<{ id: string; label: string; content_state: string; author_member_id: string | null }>("SELECT id, label, content_state, author_member_id FROM document_versions WHERE id = $1", [r.candidate_version_id]))[0];
        if (v && (v.content_state === "current" || (await canSeeNonCurrent(ctx, d!, v.author_member_id)))) candidate = { id: v.id, label: v.label, content_state: v.content_state };
      }
      const i = integ.find((x) => x.kind === r.integration_kind);
      out.push({
        id: r.id, integration_kind: r.integration_kind, remote_file_id: r.remote_file_id, remote_revision: r.remote_revision, remote_title: readable ? r.remote_title : null, access_state: r.access_state,
        document: readable && d ? { id: d.id, code: d.code, title: d.title, serving_blocked: Boolean(d.serving_blocked_reason) } : null,
        last_synced_revision: r.last_synced_revision, last_synced_at: iso(r.last_synced_at), candidate_version: candidate, last_error: r.last_error,
        pending_change: r.access_state !== "ok" ? !(d?.serving_blocked_reason) : r.remote_revision !== r.last_synced_revision,
        integration: i ? { status: i.status, status_label: CONNECTOR_STATUS[i.status]?.label ?? i.status, sandbox: i.sandbox_enabled, last_success_at: iso(i.last_success_at) } : null
      });
    }
    const canSimulate = ctx.config.appMode === "demo" && (ctx.has("admin.integrations") || ctx.has("taxonomy.manage"));
    return sendOk(reply, { items: out, connectors_enabled: connectors, can_sync: ctx.has("import.create") || ctx.has("admin.integrations") || ctx.has("taxonomy.manage"), can_simulate: canSimulate }, ctx.meta({ as_of: ctx.nowIso(), warnings: ["Drive chưa kết nối thật: dữ liệu nguồn là mô phỏng trong ứng dụng"] }));
  });

  /** Mô phỏng thay đổi phía nguồn (chỉ demo): nội dung mới, mất quyền, bị xoá. Không gọi mạng. */
  app.post("/api/v1/connectors/drive/simulate-change", async (req, reply) =>
    withIdempotency(req, reply, "POST /connectors/drive/simulate-change", async () => {
      const ctx = req.ctx;
      if (ctx.config.appMode !== "demo") throw new DomainError("CAPABILITY_UNAVAILABLE", "Chỉ có ở chế độ demo");
      ctx.requireAny("admin.integrations", "taxonomy.manage");
      const b = z.strictObject({ remote_file_id: z.string().min(1).max(120), change: z.enum(["content", "access_lost", "deleted"]), content: z.string().max(200_000).optional(), title: z.string().max(200).optional() }).parse(req.body ?? {});
      const s = (await ctx.q<ConnectorSourceRow>("SELECT * FROM connector_sources WHERE integration_kind = 'drive' AND remote_file_id = $1", [b.remote_file_id]))[0];
      if (!s) throw new DomainError("NOT_FOUND");
      if (!ctx.has("admin.integrations")) {
        if (!s.document_id) throw new DomainError("NOT_FOUND");
        await requireDocument(ctx, s.document_id, "read");
      }
      const at = ctx.nowIso();
      const nextRev = `r${revisionNumber(s.remote_revision) + 1}`;
      await ctx.tx(async (q) => {
        if (b.change === "content") {
          const content = b.content ?? `${s.remote_content ?? ""}\n\n## §9 Cập nhật trên nguồn (mô phỏng ${nextRev})\nNội dung bổ sung từ nguồn Drive mô phỏng; cần chủ sở hữu duyệt trước khi thay bản hiện hành.\n`;
          await q.query("UPDATE connector_sources SET remote_revision = $2, remote_content = $3, remote_hash = $4, remote_title = COALESCE($5, remote_title) WHERE id = $1", [s.id, nextRev, content, versionHash(content), b.title ?? null]);
        } else {
          await q.query("UPDATE connector_sources SET access_state = $2 WHERE id = $1", [s.id, b.change === "deleted" ? "deleted" : "lost"]);
        }
        await ctx.audit(q, { action: "connector.simulate_change", object_type: "connector_source", object_id: s.id, summary: `Mô phỏng thay đổi nguồn ${b.remote_file_id}: ${b.change === "content" ? `nội dung mới ${nextRev}` : b.change === "deleted" ? "nguồn bị xoá" : "mất quyền đọc"}` });
      });
      return { status: 200, body: { data: { source_id: s.id, change: b.change, remote_revision: b.change === "content" ? nextRev : s.remote_revision, note: "Đã đổi trạng thái nguồn mô phỏng; chạy Đồng bộ để hệ thống xử lý" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/connectors/drive/sync", async (req, reply) =>
    withIdempotency(req, reply, "POST /connectors/drive/sync", async () => {
      const ctx = req.ctx;
      ctx.requireAny("import.create", "admin.integrations", "taxonomy.manage");
      const b = z.strictObject({ remote_file_id: z.string().max(120).optional() }).parse(req.body ?? {});
      if (!(await flagEnabled(asQ(ctx), "connectors"))) throw new DomainError("CAPABILITY_UNAVAILABLE", "Connector đang dừng theo runbook");
      const rows = await ctx.q<ConnectorSourceRow>("SELECT * FROM connector_sources WHERE integration_kind = 'drive' AND ($1::text IS NULL OR remote_file_id = $1) ORDER BY remote_file_id", [b.remote_file_id ?? null]);
      const docs = await loadDocuments(ctx, "d.id = ANY($1)", [rows.map((r) => r.document_id).filter(Boolean)]);
      const snap = await aclSnapshot(ctx);
      const scoped = rows.filter((r) => ctx.has("admin.integrations") || docs.some((d) => d.id === r.document_id && decide(snap, ctx.principal, d, "read").allowed));
      if (b.remote_file_id && !scoped.length) throw new DomainError("NOT_FOUND");
      const results = await ctx.tx(async (q) => {
        await assertCallable(q, "drive");
        const out: { source_id: string; remote_file_id: string; outcome: string; candidate_version_id?: string | null; revocation_code?: string | null }[] = [];
        for (const s of scoped) {
          const r = await syncConnectorSource(q, { tenantId: ctx.tenant.id, sourceId: s.id, at: ctx.nowIso(), actor: ctx.member.id, correlationId: ctx.traceId });
          out.push({ source_id: s.id, remote_file_id: s.remote_file_id, ...r });
        }
        await ctx.audit(q, { action: "connector.sync", object_type: "integration", object_id: "drive", summary: `Đồng bộ Drive (mô phỏng): ${out.map((o) => `${o.remote_file_id} ${o.outcome}`).join(", ") || "không có nguồn"}` });
        return out;
      });
      for (const d of docs) ctx.emit({ to: [ctx.member.id, d.owner_member_id ?? ""].filter(Boolean), type: "document.updated", data: { id: d.id } });
      return { status: 200, body: { data: { results, mode: "sandbox" }, meta: ctx.meta({ warnings: ["Drive chưa kết nối thật: đồng bộ chạy trên nguồn mô phỏng"] }) } };
    }, { required: true })
  );

  // ------------------------------------------------------------------ M38 góp tri thức
  app.get("/api/v1/contributions", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("doc.contribute");
    // Nháp riêng chỉ người góp thấy; người duyệt chỉ thấy góp ý ĐÃ được gửi cho mình
    const rows = await ctx.q<ContributionRow>("SELECT * FROM contributions WHERE created_by = $1 OR (reviewer_member_id = $1 AND status <> 'private_draft') ORDER BY updated_at DESC", [ctx.member.id]);
    return sendOk(reply, { items: await serializeContributions(ctx, rows), audio_notice: { version: AUDIO_NOTICE_VERSION, text: "Ghi âm chỉ bắt đầu khi bạn bấm ghi. Bản ghi và bản chép lời là nháp riêng của bạn, không tự gửi, không công bố, không dùng trả lời AI. Không ghi âm người khác khi chưa được họ đồng ý.", demo_note: "Bản demo không thu âm: chỉ ghi nhận đồng ý và tham chiếu bản ghi" }, offline_policy: ctx.setting("offline_draft_policy", "notes_only") }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/contributions", async (req, reply) =>
    withIdempotency(req, reply, "POST /contributions", async () => {
      const ctx = req.ctx;
      ctx.require("doc.contribute");
      const b = zContribution.parse(req.body ?? {});
      const { target, reviewer } = await validateContribution(ctx, b);
      const at = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const code = await nextCode(q, ctx.tenant.id, "CT");
        const id = newId("ct");
        await q.query(
          "INSERT INTO contributions (id, tenant_id, code, topic, kind, body, audio_consent_at, attachment_ref, source_note, reviewer_member_id, target_document_id, status, created_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'private_draft',$12,$13,$13,1)",
          [id, ctx.tenant.id, code, b.topic, b.kind, b.body ?? null, b.kind === "audio" && b.audio_consent ? at : null, b.attachment_ref ?? null, b.source_note ?? null, reviewer?.id ?? null, target?.id ?? null, ctx.member.id, at]
        );
        await ctx.audit(q, { action: "contribution.draft_saved", object_type: "contribution", object_id: id, summary: `Lưu nháp góp tri thức ${code}${b.kind === "audio" ? ` (đã xác nhận thông báo thu thập ${b.audio_consent?.notice_version})` : ""}` });
        return { id, code };
      });
      const [item] = await serializeContributions(ctx, [(await ctx.q<ContributionRow>("SELECT * FROM contributions WHERE id = $1", [out.id]))[0]]);
      return { status: 201, body: { data: item, meta: ctx.meta({ warnings: ["Nháp riêng của bạn: chưa gửi người duyệt, chưa công bố, chưa dùng trả lời AI"] }) } };
    }, { required: true })
  );

  app.put("/api/v1/contributions/:id", async (req, reply) =>
    withIdempotency(req, reply, "PUT /contributions/:id", async () => {
      const ctx = req.ctx;
      ctx.require("doc.contribute");
      const { id } = req.params as { id: string };
      const b = zContribution.extend({ expected_version: zExpectedVersion }).parse(req.body ?? {});
      const row = (await ctx.q<ContributionRow>("SELECT * FROM contributions WHERE id = $1 AND created_by = $2", [id, ctx.member.id]))[0];
      if (!row) throw new DomainError("NOT_FOUND");
      if (row.status !== "private_draft") throw new DomainError("CONFLICT", "Góp ý đã gửi; không sửa trực tiếp");
      assertVersion(row.version, b.expected_version, "Góp ý");
      const { target, reviewer } = await validateContribution(ctx, b);
      const at = ctx.nowIso();
      await ctx.tx(async (q) => {
        const upd = await q.query("UPDATE contributions SET topic = $3, kind = $4, body = $5, audio_consent_at = CASE WHEN $4 = 'audio' THEN COALESCE(audio_consent_at, $6) ELSE NULL END, attachment_ref = $7, source_note = $8, reviewer_member_id = $9, target_document_id = $10, updated_at = $6, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [row.id, b.expected_version, b.topic, b.kind, b.body ?? null, at, b.attachment_ref ?? null, b.source_note ?? null, reviewer?.id ?? null, target?.id ?? null]);
        if (!upd.rows.length) throw new DomainError("VERSION_CONFLICT", "Nháp vừa được lưu ở thiết bị khác", { currentVersion: row.version });
        await ctx.audit(q, { action: "contribution.draft_saved", object_type: "contribution", object_id: row.id, summary: `Cập nhật nháp ${row.code}` });
      });
      const [item] = await serializeContributions(ctx, [(await ctx.q<ContributionRow>("SELECT * FROM contributions WHERE id = $1", [row.id]))[0]]);
      return { status: 200, body: { data: item, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Gửi cho người duyệt: chỉ khi người góp chủ động bấm (không tự gửi). Vẫn chưa là nguồn chuẩn. */
  app.post("/api/v1/contributions/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /contributions/:id/submit", async () => {
      const ctx = req.ctx;
      ctx.require("doc.contribute");
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: zExpectedVersion }).parse(req.body ?? {});
      const row = (await ctx.q<ContributionRow>("SELECT * FROM contributions WHERE id = $1 AND created_by = $2", [id, ctx.member.id]))[0];
      if (!row) throw new DomainError("NOT_FOUND");
      if (row.status !== "private_draft") throw new DomainError("ALREADY_DECIDED", "Góp ý đã được gửi");
      if (!row.reviewer_member_id) throw new DomainError("VALIDATION_FAILED", "Chọn người duyệt trước khi gửi", { fieldErrors: { reviewer_id: "Chọn người duyệt" } });
      assertVersion(row.version, b.expected_version, "Góp ý");
      const at = ctx.nowIso();
      await ctx.tx(async (q) => {
        const upd = await q.query("UPDATE contributions SET status = 'submitted', updated_at = $3, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'private_draft' RETURNING id", [row.id, b.expected_version, at]);
        if (!upd.rows.length) throw new DomainError("VERSION_CONFLICT", "Nháp vừa thay đổi", { currentVersion: row.version });
        await ctx.audit(q, { action: "contribution.submitted", object_type: "contribution", object_id: row.id, summary: `Gửi góp tri thức ${row.code} cho người duyệt; chưa là nguồn chuẩn` });
        await ctx.outbox(q, { aggregate_type: "contribution", aggregate_id: row.id, aggregate_version: row.version + 1, type: "ContributionSubmitted", payload: { contribution_id: row.id } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [row.reviewer_member_id!], category: "review", kind: "contribution.submitted", title: `${row.code}: góp tri thức chờ bạn xem`, link: "/m/capture", object_type: "contribution", object_id: row.id, actor_member_id: ctx.member.id, dedupe_key: `contribution:${row.id}:submitted`, at });
      });
      const [item] = await serializeContributions(ctx, [(await ctx.q<ContributionRow>("SELECT * FROM contributions WHERE id = $1", [row.id]))[0]]);
      return { status: 200, body: { data: item, meta: ctx.meta() } };
    }, { required: true })
  );
}
