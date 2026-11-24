/**
 * G2 · biên soạn và cộng tác (M10), gửi duyệt, rút gửi duyệt, phục hồi bản cũ.
 * - Lưu nháp có revision/ETag (base_revision hoặc If-Match). Lệch revision → 409 VERSION_CONFLICT; bản bị xung đột được GIỮ trong draft_revisions
 *   (outcome conflict) cùng bản đã lưu để đối chiếu, không ghi đè im lặng (AC12).
 * - Sửa bản đang chờ duyệt: lượt duyệt cũ chuyển stale (markStale), bản về nháp; quyết định trên hash cũ bị từ chối (AC13).
 * - Gửi duyệt: chốt content_hash + ảnh chụp bất biến, kiểm metadata tối thiểu, guard theo loại (SOP), người duyệt có grant review và khác người soạn
 *   khi chính sách yêu cầu (AC14 phía gửi). Phục hồi bản cũ tạo phiên bản MỚI (không hạ số, không xoá lịch sử, AC19).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zIsoTime, zReason } from "@taki/contracts";
import { assertTransition, missingMetadata, newId } from "@taki/domain";
import { versionHash } from "@taki/domain/server";
import { iso, sendOk } from "../../http";
import { allowedActions, canSeeNonCurrent, requireDocument, type DocRow } from "../../lib/access";
import { createApproval, markStale, policyFor, runSubmitGuards } from "../../lib/approvals";
import { lite } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import { notify } from "../../lib/notify";
import {
  asQ, contributorsOf, docSummary, eligibleReviewers, loadVersion, loadVersions, orgNames, peopleFor, pointerOf, requireVersion, reviewerCheck, revokedVersionIds, versionMeta, WORKING_STATES, type VersionRow
} from "../../lib/g2-docs";
import type { Ctx } from "../../context";
import { cloneSopDraftForVersion } from "../../lib/g4-sop";

function parseIfMatch(h: string | string[] | undefined): number | null {
  const raw = Array.isArray(h) ? h[0] : h;
  if (!raw) return null;
  const m = /^(?:W\/)?"?(\d+)"?$/.exec(raw.trim());
  if (!m) throw new DomainError("VALIDATION_FAILED", "If-Match không hợp lệ (dạng \"<revision>\")");
  return Number(m[1]);
}

async function workingVersion(ctx: Ctx, docId: string): Promise<VersionRow | null> {
  const all = await loadVersions(ctx, docId);
  return all.find((v) => WORKING_STATES.includes(v.content_state)) ?? null;
}

/** Tạo phiên bản nháp mới (số phiên bản tăng, không ghi đè bản cũ). Dùng cho "Tạo bản nháp" và "Phục hồi bản cũ". */
async function createDraftVersion(ctx: Ctx, doc: DocRow, src: VersionRow, a: { change_reason: string; restore: boolean }) {
  const existing = await workingVersion(ctx, doc.id);
  if (existing) throw new DomainError("CONFLICT", `Tài liệu đang có bản ${existing.label} (${existing.content_state === "in_review" ? "chờ duyệt" : "nháp"}); tiếp tục trên bản đó hoặc rút gửi duyệt trước`, { context: { version_id: existing.id, label: existing.label, content_state: existing.content_state } });
  const revoked = await revokedVersionIds(ctx, doc.id);
  if (src.content_state === "revoked" || revoked.all || revoked.ids.has(src.id)) throw new DomainError("REVOKED", "Không tạo bản mới từ phiên bản đã bị thu hồi");
  const hash = versionHash(src.content);
  const out = await ctx.tx(async (q) => {
    const last = (await q.query<{ version_no: number }>("SELECT version_no FROM document_versions WHERE document_id = $1 ORDER BY version_no DESC LIMIT 1 FOR UPDATE", [doc.id])).rows[0];
    const no = Number(last?.version_no ?? 0) + 1;
    const id = newId("ver");
    const now = ctx.nowIso();
    await q.query(
      "INSERT INTO document_versions (id, tenant_id, document_id, version_no, label, revision, content, content_hash, content_state, processing_state, index_state, author_member_id, change_reason, material_change, restored_from_version_id, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,1,$6,$7,'draft','ready','none',$8,$9,$10,$11,$12,$12)",
      [id, ctx.tenant.id, doc.id, no, `v${no}`, src.content, hash, ctx.member.id, a.change_reason, a.restore, a.restore ? src.id : null, now]
    );
    await q.query("INSERT INTO draft_revisions (id, tenant_id, version_id, revision, content_hash, saved_by, saved_at, outcome, base_revision, content) VALUES ($1,$2,$3,1,$4,$5,$6,'saved',0,$7)", [newId("drv"), ctx.tenant.id, id, hash, ctx.member.id, now, src.content]);
    // Ghép G4: tài liệu SOP có định nghĩa nháp đi kèm phiên bản mới (sao chép từ định nghĩa mới nhất, cùng transaction)
    if (doc.type === "sop") await cloneSopDraftForVersion(q, { tenantId: ctx.tenant.id, documentId: doc.id, versionId: id, versionLabel: `v${no}`, actor: ctx.member.id, at: now });
    await ctx.audit(q, {
      action: a.restore ? "version.restore_draft" : "version.created",
      object_type: "document_version",
      object_id: id,
      summary: a.restore ? `Phục hồi nội dung ${doc.code}/${src.label} thành phiên bản mới v${no} (chờ duyệt và phát hành lại)` : `Tạo bản nháp ${doc.code}/v${no} từ ${src.label}`,
      reason: a.change_reason,
      after: { version_no: no, from: src.id, hash }
    });
    return { id, no };
  });
  ctx.emit({ to: [ctx.member.id, ...[doc.owner_member_id, doc.deputy_member_id].filter(Boolean) as string[]], type: "version.updated", data: { id: out.id, document_id: doc.id } });
  return { version_id: out.id, label: `v${out.no}`, version_no: out.no, content_hash: hash, content_state: "draft", restored_from_version_id: a.restore ? src.id : null, revision: 1 };
}

export async function register(app: FastifyInstance) {
  /** M10: bản đang biên soạn + bình luận + lịch sử lưu (kể cả bản xung đột) + nguồn dẫn + người duyệt đề xuất. */
  app.get("/api/v1/documents/:id/draft", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const qy = z.object({ version: z.string().max(80).optional() }).parse(req.query ?? {});
    const doc = await requireDocument(ctx, id, "read");
    const all = await loadVersions(ctx, doc.id);
    const working = qy.version ? all.find((v) => v.id === qy.version || v.label === qy.version) ?? null : all.find((v) => WORKING_STATES.includes(v.content_state)) ?? null;
    if (!(await canSeeNonCurrent(ctx, doc, working?.author_member_id))) throw new DomainError("SCOPE_DENIED", "Chỉ người biên soạn, người duyệt hoặc chủ sở hữu được mở bản đang biên soạn");
    if (qy.version && !working) throw new DomainError("NOT_FOUND", "Không có phiên bản này");
    const ptr = await pointerOf(ctx, doc.id);
    const base = ptr?.version_id ? all.find((v) => v.id === ptr.version_id) ?? null : null;
    const revs = working ? await ctx.q<{ id: string; revision: number; base_revision: number; outcome: string; saved_by: string; saved_at: Date; content_hash: string; content: string }>("SELECT id, revision, base_revision, outcome, saved_by, saved_at, content_hash, content FROM draft_revisions WHERE version_id = $1 ORDER BY saved_at DESC, revision DESC LIMIT 30", [working.id]) : [];
    const comments = working ? await ctx.q<{ id: string; anchor_id: string | null; body: string; author_member_id: string; resolved: boolean; created_at: Date; version_id: string }>("SELECT c.id, c.anchor_id, c.body, c.author_member_id, c.resolved, c.created_at, c.version_id FROM document_comments c JOIN document_versions v ON v.id = c.version_id WHERE v.document_id = $1 ORDER BY c.created_at DESC LIMIT 100", [doc.id]) : [];
    const approvals = working ? await ctx.q<{ id: string; code: string; state: string; content_hash: string; reviewers: string[]; requested_by: string; created_at: Date; due_at: Date | null; decision_reason: string | null }>("SELECT id, code, state, content_hash, reviewers, requested_by, created_at, due_at, decision_reason FROM approvals WHERE object_type = 'document_version' AND object_id = $1 ORDER BY created_at DESC", [working.id]) : [];
    const anchors = base ? await ctx.q<{ id: string; section_path: string; section_title: string | null; page: number | null }>("SELECT id, section_path, section_title, page FROM citation_anchors WHERE version_id = $1 ORDER BY start_offset", [base.id]) : [];
    const sources = await ctx.q<{ id: string; kind: string; connector: string | null; file_name: string | null; remote_revision: string | null; created_at: Date }>("SELECT id, kind, connector, file_name, remote_revision, created_at FROM source_artifacts WHERE document_id = $1 ORDER BY created_at DESC", [doc.id]);
    const contributors = working ? await contributorsOf(ctx, working) : [];
    const eligible = working ? (await eligibleReviewers(ctx, doc)).filter((m) => !contributors.includes(m) && m !== ctx.member.id) : [];
    const policy = await policyFor(asQ(ctx), doc.type);
    const people = await peopleFor(ctx, [doc.owner_member_id, doc.deputy_member_id, working?.author_member_id, ...revs.map((r) => r.saved_by), ...comments.map((c) => c.author_member_id), ...approvals.flatMap((a) => [a.requested_by, ...a.reviewers]), ...eligible]);
    const orgs = await orgNames(ctx);
    const allowed = await allowedActions(ctx, doc);
    const acts = { edit: allowed.edit && ctx.has("doc.edit"), submit: allowed.submit && ctx.has("doc.submit") };
    const warnings: string[] = [];
    if (working?.content_state === "in_review") warnings.push("Bản đang chờ duyệt: lưu thay đổi sẽ làm lượt duyệt hiện tại hết hiệu lực và đưa bản về nháp");
    if (working && working.processing_state !== "ready") warnings.push("Bản đang chờ kiểm tra trích xuất/OCR; hoàn tất kiểm tra trước khi biên soạn");
    return sendOk(
      reply,
      {
        document: docSummary(doc, people, orgs),
        working: working ? { ...versionMeta(working, people), content: working.content, etag: `"${working.revision}"` } : null,
        base: base ? { id: base.id, label: base.label, content_hash: base.content_hash, content_state: base.content_state } : null,
        can_create: !working && acts.edit,
        permissions: acts,
        revisions: revs.map((r) => ({ id: r.id, revision: r.revision, base_revision: r.base_revision, outcome: r.outcome, saved_by: lite(people, r.saved_by), saved_at: iso(r.saved_at), content_hash: r.content_hash, content: r.outcome === "conflict" ? r.content : null, length: r.content.length })),
        comments: comments.map((c) => ({ id: c.id, section: c.anchor_id, body: c.body, author: lite(people, c.author_member_id), resolved: c.resolved, created_at: iso(c.created_at), version_id: c.version_id })),
        approvals: approvals.map((a) => ({ id: a.id, code: a.code, state: a.state, content_hash: a.content_hash, matches_current: working ? a.content_hash === working.content_hash : false, reviewers: a.reviewers.map((r) => lite(people, r)).filter(Boolean), requested_by: lite(people, a.requested_by), created_at: iso(a.created_at), due_at: iso(a.due_at), decision_reason: a.decision_reason })),
        anchors: anchors.map((a) => ({ ...a, version_label: base?.label ?? null })),
        sources: sources.map((s) => ({ ...s, created_at: iso(s.created_at) })),
        missing_metadata: working ? missingMetadata(doc, working) : [],
        policy: policy ? { require_separate_author: policy.require_separate_author, reviewer_roles: policy.reviewer_roles, require_step_up: policy.require_step_up } : { require_separate_author: true, reviewer_roles: ["reviewer"], require_step_up: false },
        suggested_reviewers: eligible.map((m) => lite(people, m)).filter(Boolean),
        contributors: contributors.map((m) => lite(people, m)).filter(Boolean),
        ai_assist: { enabled: false, note: "AI chỉ được đề xuất nội dung; tính năng soạn bằng AI chưa bật trong bản này" }
      },
      ctx.meta({ as_of: ctx.nowIso(), warnings })
    );
  });

  /** Tạo bản nháp mới từ bản hiện hành (hoặc bản chỉ định). Một tài liệu chỉ có một bản đang biên soạn. */
  app.post("/api/v1/documents/:id/versions", async (req, reply) =>
    withIdempotency(req, reply, "POST /documents/:id/versions", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ base_version_id: z.string().max(80).optional(), change_reason: zReason }).parse(req.body ?? {});
      ctx.require("doc.edit");
      const doc = await requireDocument(ctx, id, "edit");
      const ptr = await pointerOf(ctx, doc.id);
      const baseId = body.base_version_id ?? ptr?.version_id;
      if (!baseId) throw new DomainError("VALIDATION_FAILED", "Tài liệu chưa có bản hiện hành để làm gốc; chọn phiên bản gốc", { fieldErrors: { base_version_id: "Bắt buộc khi chưa có bản hiện hành" } });
      const src = await loadVersion(ctx, baseId);
      if (src.document_id !== doc.id) throw new DomainError("NOT_FOUND", "Phiên bản gốc không thuộc tài liệu này");
      if (!["current", "superseded", "archived", "approved"].includes(src.content_state)) throw new DomainError("CONFLICT", "Chỉ tạo bản nháp từ phiên bản đã duyệt hoặc đã phát hành");
      const out = await createDraftVersion(ctx, doc, src, { change_reason: body.change_reason, restore: false });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Lưu nháp (tự lưu): revision/ETag; xung đột giữ cả hai nháp (AC12); sửa bản chờ duyệt làm stale lượt duyệt cũ (AC13). */
  app.put("/api/v1/documents/:id/draft", async (req, reply) =>
    withIdempotency(req, reply, "PUT /documents/:id/draft", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ content: z.string().max(200_000), base_revision: z.number().int().min(0).optional(), version_id: z.string().max(80).optional(), change_reason: z.string().trim().min(5).max(2000).optional() }).parse(req.body ?? {});
      const ifMatch = parseIfMatch(req.headers["if-match"]);
      if (body.base_revision !== undefined && ifMatch !== null && ifMatch !== body.base_revision) throw new DomainError("VALIDATION_FAILED", "If-Match và base_revision không khớp nhau");
      const base = body.base_revision ?? ifMatch;
      if (base === null || base === undefined) throw new DomainError("VALIDATION_FAILED", "Thiếu base_revision hoặc If-Match (không hỗ trợ ghi đè mù)", { fieldErrors: { base_revision: "Bắt buộc" } });
      ctx.require("doc.edit");
      const doc = await requireDocument(ctx, id, "edit");
      const working = body.version_id ? await loadVersion(ctx, body.version_id) : await workingVersion(ctx, doc.id);
      if (!working || working.document_id !== doc.id) throw new DomainError("CONFLICT", "Chưa có bản nháp để lưu; tạo phiên bản mới từ bản hiện hành");
      if (!WORKING_STATES.includes(working.content_state)) throw new DomainError("CONFLICT", `Phiên bản ${working.label} đã khoá nội dung (trạng thái ${working.content_state}); sửa phải tạo phiên bản mới`);
      if (working.processing_state !== "ready") throw new DomainError("GATE_FAILED", "Bản đang chờ kiểm tra trích xuất/OCR", { context: { missing: [{ key: "processing", label: "Hoàn tất kiểm tra trích xuất/OCR trước khi biên soạn" }] } });
      const pending = await ctx.q<{ id: string; code: string; reviewers: string[] }>("SELECT id, code, reviewers FROM approvals WHERE object_type = 'document_version' AND object_id = $1 AND state IN ('pending','approved')", [working.id]);
      const hash = versionHash(body.content);
      const r = await ctx.tx(async (q) => {
        const cur = (await q.query<{ revision: number; content_hash: string; content_state: string; change_reason: string | null }>("SELECT revision, content_hash, content_state, change_reason FROM document_versions WHERE id = $1 FOR UPDATE", [working.id])).rows[0];
        const now = ctx.nowIso();
        if (Number(cur.revision) !== Number(base)) {
          // Giữ bản của người đến sau để đối chiếu; KHÔNG ghi đè bản đã lưu
          const cid = newId("drv");
          await q.query("INSERT INTO draft_revisions (id, tenant_id, version_id, revision, content_hash, saved_by, saved_at, outcome, base_revision, content) VALUES ($1,$2,$3,$4,$5,$6,$7,'conflict',$8,$9)", [cid, ctx.tenant.id, working.id, cur.revision, hash, ctx.member.id, now, base, body.content]);
          await ctx.audit(q, { action: "draft.conflict", object_type: "document_version", object_id: working.id, summary: `Xung đột lưu nháp ${doc.code}/${working.label}: sửa từ revision ${base}, hiện tại ${cur.revision}; giữ cả hai nháp`, outcome: "denied", after: { base_revision: base, current_revision: cur.revision, conflict_revision_id: cid } });
          return { conflict: true as const, current_revision: Number(cur.revision), current_hash: cur.content_hash, conflict_revision_id: cid };
        }
        if (cur.content_hash === hash && (body.change_reason === undefined || body.change_reason === cur.change_reason)) {
          return { conflict: false as const, unchanged: true, revision: Number(cur.revision), content_hash: hash, content_state: cur.content_state, stale: 0 };
        }
        let stale = 0;
        if (cur.content_state !== "draft") {
          assertTransition("content", cur.content_state, "draft");
          if (cur.content_state === "in_review") stale = await markStale(q, ctx, "document_version", working.id, "Nội dung đã sửa sau khi gửi duyệt");
        }
        const rev = Number(cur.revision) + 1;
        await q.query("UPDATE document_versions SET content = $2, content_hash = $3, revision = $4, content_state = 'draft', change_reason = COALESCE($5, change_reason), updated_at = $6 WHERE id = $1", [working.id, body.content, hash, rev, body.change_reason ?? null, now]);
        await q.query("INSERT INTO draft_revisions (id, tenant_id, version_id, revision, content_hash, saved_by, saved_at, outcome, base_revision, content) VALUES ($1,$2,$3,$4,$5,$6,$7,'saved',$8,$9)", [newId("drv"), ctx.tenant.id, working.id, rev, hash, ctx.member.id, now, base, body.content]);
        await ctx.audit(q, { action: "draft.saved", object_type: "document_version", object_id: working.id, summary: `Lưu nháp ${doc.code}/${working.label} revision ${rev}${stale ? ` · ${stale} lượt duyệt hết hiệu lực` : ""}`, before: { revision: cur.revision, hash: cur.content_hash, state: cur.content_state }, after: { revision: rev, hash, state: "draft" } });
        if (stale) {
          for (const a of pending) {
            await notify(q, { tenant_id: ctx.tenant.id, member_ids: a.reviewers, category: "approval", kind: "approval.stale", title: `${a.code} hết hiệu lực: ${doc.code}/${working.label} đã được sửa sau khi gửi duyệt`, link: `/approvals?open=${a.id}`, object_type: "approval", object_id: a.id, actor_member_id: ctx.member.id, at: now, dedupe_key: `approval.stale:${a.id}` });
          }
        }
        return { conflict: false as const, unchanged: false, revision: rev, content_hash: hash, content_state: "draft", stale };
      });
      if (r.conflict) {
        throw new DomainError("VERSION_CONFLICT", `Bản nháp đã được người khác lưu (revision ${r.current_revision}); bạn đang sửa từ revision ${base}. Nháp của bạn đã được giữ để đối chiếu, không ghi đè`, { currentVersion: r.current_revision, context: { current_revision: r.current_revision, current_hash: r.current_hash, conflict_revision_id: r.conflict_revision_id } });
      }
      const watchers = [...new Set([working.author_member_id, doc.owner_member_id, doc.deputy_member_id, ...pending.flatMap((p) => p.reviewers)].filter(Boolean) as string[])];
      ctx.emit({ to: watchers, type: "version.updated", data: { id: working.id, document_id: doc.id } });
      if (r.stale) ctx.emit({ to: pending.flatMap((p) => p.reviewers), type: "approval.updated", data: { id: pending[0]?.id ?? working.id } });
      return { status: 200, body: { data: { version_id: working.id, label: working.label, revision: r.revision, etag: `"${r.revision}"`, content_hash: r.content_hash, content_state: r.content_state, stale_approvals: r.stale, unchanged: r.unchanged }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Bình luận trên bản đang biên soạn (theo mục §). Nội dung bình luận là dữ liệu, hiển thị văn bản thuần. */
  app.post("/api/v1/documents/:id/comments", async (req, reply) =>
    withIdempotency(req, reply, "POST /documents/:id/comments", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ version_id: z.string().max(80), section: z.string().trim().max(40).optional(), body: z.string().trim().min(2).max(4000) }).parse(req.body ?? {});
      const doc = await requireDocument(ctx, id, "read");
      const v = await loadVersion(ctx, body.version_id);
      if (v.document_id !== doc.id) throw new DomainError("NOT_FOUND");
      if (!(await canSeeNonCurrent(ctx, doc, v.author_member_id))) throw new DomainError("SCOPE_DENIED", "Chỉ người biên soạn, người duyệt hoặc chủ sở hữu được bình luận bản đang biên soạn");
      const cid = newId("cmt");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO document_comments (id, tenant_id, version_id, anchor_id, body, author_member_id, resolved, created_at) VALUES ($1,$2,$3,$4,$5,$6,false,$7)", [cid, ctx.tenant.id, v.id, body.section ?? null, body.body, ctx.member.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "comment.created", object_type: "document_version", object_id: v.id, summary: `Bình luận ${doc.code}/${v.label}${body.section ? ` ${body.section}` : ""}` });
      });
      ctx.emit({ to: [...new Set([v.author_member_id, doc.owner_member_id, doc.deputy_member_id].filter(Boolean) as string[])], type: "version.updated", data: { id: v.id, document_id: doc.id } });
      return { status: 201, body: { data: { id: cid, version_id: v.id, section: body.section ?? null }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/documents/:id/comments/:cid/resolve", async (req, reply) =>
    withIdempotency(req, reply, "POST /documents/:id/comments/:cid/resolve", async () => {
      const ctx = req.ctx;
      const { id, cid } = req.params as { id: string; cid: string };
      z.strictObject({}).parse(req.body ?? {});
      const doc = await requireDocument(ctx, id, "read");
      const c = (await ctx.q<{ id: string; version_id: string; resolved: boolean; author_member_id: string }>("SELECT c.id, c.version_id, c.resolved, c.author_member_id FROM document_comments c JOIN document_versions v ON v.id = c.version_id WHERE c.id = $1 AND v.document_id = $2", [cid, doc.id]))[0];
      if (!c) throw new DomainError("NOT_FOUND");
      if (!(await canSeeNonCurrent(ctx, doc))) throw new DomainError("SCOPE_DENIED", "Chỉ người biên soạn, người duyệt hoặc chủ sở hữu được đánh dấu đã xử lý");
      if (!c.resolved) {
        await ctx.tx(async (q) => {
          await q.query("UPDATE document_comments SET resolved = true WHERE id = $1", [c.id]);
          await ctx.audit(q, { action: "comment.resolved", object_type: "document_version", object_id: c.version_id, summary: `Đánh dấu đã xử lý bình luận trên ${doc.code}` });
        });
      }
      return { status: 200, body: { data: { id: c.id, resolved: true }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Gửi duyệt: chốt hash + ảnh chụp bất biến, tạo lượt duyệt gắn version_id + content_hash. */
  app.post("/api/v1/versions/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /versions/:id/submit", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ content_hash: z.string().min(1).max(100), reviewers: z.array(z.string().min(1).max(80)).min(1).max(5), due_at: zIsoTime.optional(), summary: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      ctx.require("doc.submit");
      const { doc, v } = await requireVersion(ctx, id, "submit");
      if (v.content_state !== "draft") throw new DomainError("CONFLICT", v.content_state === "in_review" ? `Phiên bản ${v.label} đã được gửi duyệt` : `Chỉ gửi duyệt bản nháp (trạng thái hiện tại: ${v.content_state})`);
      if (v.processing_state !== "ready") throw new DomainError("GATE_FAILED", "Bản chưa xử lý xong", { context: { missing: [{ key: "processing", label: "Hoàn tất kiểm tra trích xuất/OCR" }] } });
      if (body.content_hash !== v.content_hash) throw new DomainError("CONTENT_HASH_MISMATCH", "Nội dung đã đổi so với bản bạn đang gửi; tải lại bản nháp mới nhất", { context: { current_hash: v.content_hash, revision: v.revision } });
      const missing = missingMetadata(doc, v);
      if (missing.length) throw new DomainError("METADATA_INCOMPLETE", `Thiếu: ${missing.map((m) => m.label).join(", ")}`, { context: { missing } });
      await runSubmitGuards(ctx, doc.type, { document_id: doc.id, version_id: v.id, content: v.content });
      const policy = await policyFor(asQ(ctx), doc.type);
      const reviewers = [...new Set(body.reviewers)];
      const contributors = [...new Set([...(await contributorsOf(ctx, v)), ctx.member.id])];
      if (policy?.require_separate_author ?? true) {
        const clash = reviewers.filter((r) => contributors.includes(r));
        if (clash.length) throw new DomainError("SEGREGATION_VIOLATION", "Người duyệt phải khác người soạn/người gửi theo chính sách của loại tài liệu này", { context: { reviewers: clash } });
      }
      const fieldErrors: Record<string, string> = {};
      for (const [i, r] of reviewers.entries()) {
        const why = await reviewerCheck(ctx, doc, r);
        if (why) fieldErrors[`reviewers.${i}`] = why;
      }
      if (Object.keys(fieldErrors).length) throw new DomainError("VALIDATION_FAILED", "Người duyệt chưa hợp lệ", { fieldErrors });
      if (body.due_at && Date.parse(body.due_at) <= ctx.now().getTime()) throw new DomainError("VALIDATION_FAILED", "Hạn duyệt phải sau thời điểm hiện tại", { fieldErrors: { due_at: "Hạn phải ở tương lai" } });
      const apr = await ctx.tx(async (q) => {
        const cur = (await q.query<{ content_hash: string; content_state: string; revision: number; content: string }>("SELECT content_hash, content_state, revision, content FROM document_versions WHERE id = $1 FOR UPDATE", [v.id])).rows[0];
        if (cur.content_hash !== body.content_hash || cur.content_state !== "draft") throw new DomainError("CONTENT_HASH_MISMATCH", "Nội dung vừa đổi; tải lại bản nháp mới nhất trước khi gửi", { context: { current_hash: cur.content_hash } });
        assertTransition("content", "draft", "in_review");
        const now = ctx.nowIso();
        await q.query("UPDATE document_versions SET content_state = 'in_review', submitted_at = $2, updated_at = $2 WHERE id = $1", [v.id, now]);
        await q.query("INSERT INTO version_snapshots (tenant_id, version_id, content_hash, revision, content, reason, created_by, created_at) VALUES ($1,$2,$3,$4,$5,'Bản gửi duyệt',$6,$7) ON CONFLICT (version_id, content_hash) DO NOTHING", [ctx.tenant.id, v.id, cur.content_hash, cur.revision, cur.content, ctx.member.id, now]);
        await markStale(q, ctx, "document_version", v.id, "Đã gửi duyệt lại với nội dung mới");
        const a = await createApproval(q, ctx, { object_type: "document_version", object_id: v.id, version_id: v.id, content_hash: cur.content_hash, revision: Number(cur.revision), title: `${doc.code}/${v.label} · ${doc.title}`, summary: body.summary ?? v.change_reason, reviewers, author_member_id: ctx.member.id, policy, due_at: body.due_at ?? null });
        await ctx.audit(q, { action: "version.submitted", object_type: "document_version", object_id: v.id, summary: `Gửi duyệt ${doc.code}/${v.label} (${a.code})`, after: { state: "in_review", hash: cur.content_hash, approval: a.code, reviewers } });
        await ctx.outbox(q, { aggregate_type: "document_version", aggregate_id: v.id, aggregate_version: Number(cur.revision), type: "DocumentSubmitted", payload: { document_id: doc.id, version_id: v.id, content_hash: cur.content_hash, approval_id: a.id } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: reviewers, category: "approval", kind: "approval.requested", title: `Cần duyệt ${doc.code}/${v.label} · ${doc.title}`, link: `/approvals?open=${a.id}`, object_type: "approval", object_id: a.id, actor_member_id: ctx.member.id, at: now, dedupe_key: `approval.requested:${a.id}` });
        return { ...a, hash: cur.content_hash };
      });
      ctx.emit({ to: [...reviewers, ctx.member.id], type: "approval.updated", data: { id: apr.id } });
      ctx.emit({ to: reviewers, type: "badge.changed", data: {} });
      return { status: 202, body: { data: { approval_id: apr.id, approval_code: apr.code, version_id: v.id, content_hash: apr.hash, content_state: "in_review", reviewers }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Rút gửi duyệt: bản về nháp, lượt duyệt đang chờ chuyển "Đã rút" (giữ lịch sử). */
  app.post("/api/v1/versions/:id/withdraw", async (req, reply) =>
    withIdempotency(req, reply, "POST /versions/:id/withdraw", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason }).parse(req.body ?? {});
      ctx.require("doc.submit");
      const { doc, v } = await requireVersion(ctx, id, "submit");
      if (v.content_state !== "in_review") throw new DomainError("CONFLICT", "Chỉ rút được bản đang chờ duyệt");
      const out = await ctx.tx(async (q) => {
        const cur = (await q.query<{ content_state: string }>("SELECT content_state FROM document_versions WHERE id = $1 FOR UPDATE", [v.id])).rows[0];
        assertTransition("content", cur.content_state, "draft");
        const now = ctx.nowIso();
        await q.query("UPDATE document_versions SET content_state = 'draft', updated_at = $2 WHERE id = $1", [v.id, now]);
        const rows = (await q.query<{ id: string; code: string; content_hash: string; policy_version: number; reviewers: string[] }>("UPDATE approvals SET state = 'withdrawn', version = version + 1 WHERE object_type = 'document_version' AND object_id = $1 AND state = 'pending' RETURNING id, code, content_hash, policy_version, reviewers", [v.id])).rows;
        for (const a of rows) {
          await q.query("INSERT INTO approval_decisions (id, tenant_id, approval_id, decision, reason, decided_by, version_hash, policy_version, outcome, created_at) VALUES ($1,$2,$3,'withdrawn',$4,$5,$6,$7,'applied',$8)", [newId("apd"), ctx.tenant.id, a.id, body.reason, ctx.member.id, a.content_hash, a.policy_version, now]);
          await notify(q, { tenant_id: ctx.tenant.id, member_ids: a.reviewers, category: "approval", kind: "approval.withdrawn", title: `${a.code} đã được rút: ${doc.code}/${v.label}`, link: `/approvals?open=${a.id}`, object_type: "approval", object_id: a.id, actor_member_id: ctx.member.id, at: now, dedupe_key: `approval.withdrawn:${a.id}` });
        }
        await ctx.audit(q, { action: "version.withdrawn", object_type: "document_version", object_id: v.id, summary: `Rút gửi duyệt ${doc.code}/${v.label}`, reason: body.reason, before: { state: "in_review" }, after: { state: "draft", approvals: rows.map((r) => r.code) } });
        return rows;
      });
      ctx.emit({ to: [...new Set([ctx.member.id, ...out.flatMap((a) => a.reviewers)])], type: "approval.updated", data: { id: out[0]?.id ?? v.id } });
      return { status: 200, body: { data: { version_id: v.id, content_state: "draft", withdrawn: out.map((a) => a.code) }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Phục hồi bản cũ (AC19): tạo phiên bản MỚI mang nội dung bản cũ, phải qua duyệt + phát hành mới; không xoá audit, không hạ số version. */
  app.post("/api/v1/documents/:id/restore-version", async (req, reply) =>
    withIdempotency(req, reply, "POST /documents/:id/restore-version", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ from_version_id: z.string().max(80), reason: zReason }).parse(req.body ?? {});
      ctx.require("doc.edit");
      const doc = await requireDocument(ctx, id, "edit");
      const src = await loadVersion(ctx, body.from_version_id);
      if (src.document_id !== doc.id) throw new DomainError("NOT_FOUND", "Phiên bản nguồn không thuộc tài liệu này");
      if (!["superseded", "archived"].includes(src.content_state)) throw new DomainError("CONFLICT", "Chỉ phục hồi từ phiên bản đã thay thế hoặc lưu trữ (không từ bản thu hồi, nháp hay đang hiện hành)");
      const out = await createDraftVersion(ctx, doc, src, { change_reason: `Phục hồi nội dung ${src.label}: ${body.reason}`, restore: true });
      return { status: 201, body: { data: out, meta: ctx.meta({ warnings: ["Bản phục hồi là phiên bản mới: cần gửi duyệt và phát hành lại; lịch sử và số phiên bản cũ được giữ nguyên"] }) } };
    }, { required: true })
  );
}
