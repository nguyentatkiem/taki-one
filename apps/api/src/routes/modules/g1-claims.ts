/**
 * S06 Nguồn, bằng chứng và claim (/knowledge/claims).
 * - Claim registry: phát biểu → bằng chứng (document/chunk/locator/source_revision) → người duyệt → thời hạn.
 * - Xác minh cần ≥1 bằng chứng từ nguồn đang hiệu lực (T029); người tạo không tự xác minh; claim do agent tạo
 *   phải có người duyệt là con người có claim.review; đang có mâu thuẫn mở thì không xác minh (không tự chọn bên).
 * - Thu hồi claim → outbox ClaimRevoked; consumer sẵn có vô hiệu changeset phụ thuộc + tạo cảnh báo (T031).
 * - "Chấp nhận phiên bản" chỉ áp cho claim + version đang chọn (expected_version); claim khác thiếu bằng chứng vẫn chặn bài.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zReason } from "@taki/contracts";
import { detectPromptInjection, newId } from "@taki/domain";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { actorOf, assertVersion } from "../../lib/scope";
import { excerpt, requireAny, today, userNames } from "./g1-shared";

interface ClaimRow { id: string; project_id: string; assertion: string; category: string; importance: string; status: string; reviewer_user_id: string | null; reviewed_at: Date | null; valid_until: string | null; created_by: string; created_by_type: string; created_at: Date; updated_at: Date; version: number }
interface EvidenceRow { id: string; claim_id: string; document_id: string; chunk_id: string | null; locator: string; source_revision: number; added_by: string; created_at: Date; title: string; state: string; rights: string; doc_revision: number; effective_until: string | null; trust_level: string; kind: string; text: string | null; effective: boolean | null }

const CLAIM_COLS = "id, project_id, assertion, category, importance, status, reviewer_user_id, reviewed_at, valid_until::text AS valid_until, created_by, created_by_type, created_at, updated_at, version";

async function loadClaim(ctx: Ctx, id: string): Promise<ClaimRow> {
  const p = ctx.requireProject();
  const c = (await ctx.q<ClaimRow>(`SELECT ${CLAIM_COLS} FROM claims WHERE id = $1`, [id]))[0];
  if (!c || c.project_id !== p.id) throw new DomainError("NOT_FOUND");
  return c;
}

async function evidenceOf(ctx: Ctx, claimIds: string[]): Promise<EvidenceRow[]> {
  if (!claimIds.length) return [];
  return ctx.q<EvidenceRow>(
    "SELECT e.id, e.claim_id, e.document_id, e.chunk_id, e.locator, e.source_revision, e.added_by, e.created_at, d.title, d.state, d.rights, d.revision AS doc_revision, d.effective_until::text AS effective_until, d.trust_level, d.kind, k.text, k.effective FROM claim_evidence e JOIN source_documents d ON d.id = e.document_id LEFT JOIN source_chunks k ON k.id = e.chunk_id WHERE e.claim_id = ANY($1) ORDER BY e.created_at",
    [claimIds]
  );
}

function usable(e: EvidenceRow, t: string): { ok: boolean; reason: string | null } {
  if (e.state !== "active") return { ok: false, reason: `Nguồn đang ${e.state === "revoked" ? "bị thu hồi" : e.state === "superseded" ? "bị thay thế" : "chưa kích hoạt"}` };
  if (e.chunk_id && e.effective === false) return { ok: false, reason: "Đoạn nguồn hết hiệu lực" };
  if (e.chunk_id && e.effective === null) return { ok: false, reason: "Đoạn nguồn không tồn tại" };
  if (e.effective_until && e.effective_until < t) return { ok: false, reason: `Nguồn hết hiệu lực từ ${e.effective_until}` };
  if (e.source_revision !== e.doc_revision) return { ok: false, reason: `Bằng chứng trỏ phiên bản cũ (rev ${e.source_revision}, hiện tại rev ${e.doc_revision})` };
  return { ok: true, reason: null };
}

async function logReview(q: Queryable, ctx: Ctx, c: ClaimRow, decision: string, note: string | null, to: string | null) {
  await q.query("INSERT INTO claim_reviews (id, tenant_id, claim_id, decision, note, reviewer_id, reviewer_type, claim_version, from_status, to_status, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [newId("crv"), ctx.tenant.id, c.id, decision, note, ctx.user.id, actorOf(ctx).type, c.version + 1, c.status, to, ctx.nowIso()]);
}

export async function registerClaims(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/claims", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("knowledge.read");
    const p = ctx.requireProject();
    const f = z.object({ status: z.string().max(20).optional(), importance: z.enum(["high", "normal"]).optional(), q: z.string().trim().max(200).optional(), blocked: z.enum(["1", "0"]).optional() }).parse(req.query ?? {});
    const t = today(ctx);
    const rows = await ctx.q<ClaimRow>(`SELECT ${CLAIM_COLS} FROM claims WHERE project_id = $1 ORDER BY CASE status WHEN 'needs_evidence' THEN 0 WHEN 'disputed' THEN 1 WHEN 'draft' THEN 2 WHEN 'expired' THEN 3 WHEN 'verified' THEN 4 ELSE 5 END, updated_at DESC, id`, [p.id]);
    const ids = rows.map((c) => c.id);
    const [ev, links, conflicts, reviews] = await Promise.all([
      evidenceOf(ctx, ids),
      ids.length ? ctx.q<{ claim_id: string; content_id: string | null; brief_id: string | null; block_id: string | null; title: string | null; state: string | null; target_url: string | null }>("SELECT l.claim_id, l.content_id, l.brief_id, l.block_id, ci.title, ci.state, ci.target_url FROM content_claim_links l LEFT JOIN content_items ci ON ci.id = l.content_id WHERE l.claim_id = ANY($1)", [ids]) : Promise.resolve([]),
      ctx.q<{ id: string; title: string; claim_ids: string[]; owner_user_id: string | null }>("SELECT id, title, claim_ids, owner_user_id FROM knowledge_conflicts WHERE project_id = $1 AND status = 'open'", [p.id]),
      ids.length ? ctx.q<{ id: string; claim_id: string; decision: string; note: string | null; reviewer_id: string; reviewer_type: string; claim_version: number; from_status: string | null; to_status: string | null; created_at: Date }>("SELECT id, claim_id, decision, note, reviewer_id, reviewer_type, claim_version, from_status, to_status, created_at FROM claim_reviews WHERE claim_id = ANY($1) ORDER BY created_at", [ids]) : Promise.resolve([])
    ]);
    const briefIds = [...new Set(links.map((l) => l.brief_id).filter((x): x is string => Boolean(x)))];
    const briefs = briefIds.length ? await ctx.q<{ id: string; title: string; status: string }>("SELECT id, title, status FROM briefs WHERE id = ANY($1)", [briefIds]) : [];
    const names = await userNames(ctx, [...rows.flatMap((c) => [c.created_by, c.reviewer_user_id]), ...reviews.map((r) => r.reviewer_id), ...ev.map((e) => e.added_by)]);
    const canReview = ctx.has("claim.review");
    const canManage = ctx.has("knowledge.manage");
    const actor = actorOf(ctx);
    const manageText = canManage || ctx.has("knowledge.manage");
    let items = rows.map((c) => {
      const evid = ev.filter((e) => e.claim_id === c.id).map((e) => {
        const u = usable(e, t);
        const masked = e.rights === "restricted" && !manageText;
        return { id: e.id, document_id: e.document_id, document_title: e.title, document_state: e.state, rights: e.rights, trust_level: e.trust_level, chunk_id: e.chunk_id, locator: e.locator, source_revision: e.source_revision, document_revision: e.doc_revision, excerpt: masked ? null : excerpt(e.text, 420), usable: u.ok, unusable_reason: u.reason, added_by: names.get(e.added_by) ?? e.added_by, created_at: iso(e.created_at) };
      });
      const usableCount = evid.filter((e) => e.usable).length;
      const expired = Boolean(c.valid_until && c.valid_until < t);
      const effectiveStatus = c.status === "verified" && expired ? "expired" : c.status;
      const openConflicts = conflicts.filter((k) => k.claim_ids.includes(c.id));
      const deps = links.filter((l) => l.claim_id === c.id).map((l) => ({ content_id: l.content_id, content_title: l.title, content_state: l.state, target_url: l.target_url, brief_id: l.brief_id, brief_title: briefs.find((b) => b.id === l.brief_id)?.title ?? null, block_id: l.block_id }));
      const blocker: string[] = [];
      if (!canReview) blocker.push("Cần quyền duyệt claim (chuyên gia)");
      if (c.created_by === ctx.user.id) blocker.push("Người tạo claim không tự xác minh");
      if (c.created_by_type === "agent" && actor.type !== "user") blocker.push("Claim do agent tạo phải được người duyệt");
      if (!usableCount) blocker.push("Chưa có bằng chứng từ nguồn đang hiệu lực");
      if (openConflicts.length) blocker.push("Đang có mâu thuẫn nguồn chờ owner xác nhận");
      if (c.status === "revoked") blocker.push("Claim đã thu hồi");
      if (c.status === "verified" && !expired) blocker.push("Claim đã xác minh ở phiên bản này");
      return {
        id: c.id, assertion: c.assertion, category: c.category, importance: c.importance, status: c.status, effective_status: effectiveStatus, version: c.version,
        valid_until: c.valid_until, expired,
        created_by: { id: c.created_by, name: names.get(c.created_by) ?? c.created_by, type: c.created_by_type },
        reviewer: c.reviewer_user_id ? { id: c.reviewer_user_id, name: names.get(c.reviewer_user_id) ?? c.reviewer_user_id } : null,
        reviewed_at: iso(c.reviewed_at), created_at: iso(c.created_at), updated_at: iso(c.updated_at),
        evidence: evid,
        usable_evidence: usableCount,
        dependents: deps,
        open_conflicts: openConflicts.map((k) => ({ id: k.id, title: k.title })),
        blocks_publish: c.importance === "high" && effectiveStatus !== "verified",
        publish_note: c.importance === "high" && effectiveStatus !== "verified" ? `Claim quan trọng ${effectiveStatus === "revoked" ? "đã thu hồi" : "chưa xác minh"}: chặn xuất bản ${deps.filter((d) => d.content_id).length} nội dung phụ thuộc theo policy` : null,
        reviews: reviews.filter((r) => r.claim_id === c.id).map((r) => ({ ...r, reviewer_name: names.get(r.reviewer_id) ?? r.reviewer_id, created_at: iso(r.created_at) })),
        verify_blockers: blocker,
        can: {
          verify: blocker.length === 0,
          dispute: (canReview || canManage) && !["revoked", "disputed"].includes(c.status),
          request_expert: (canReview || canManage) && c.status !== "revoked",
          revoke: (canReview || canManage) && c.status !== "revoked",
          add_evidence: (canReview || canManage) && c.status !== "revoked"
        }
      };
    });
    const all = items;
    if (f.status) items = items.filter((c) => c.effective_status === f.status);
    if (f.importance) items = items.filter((c) => c.importance === f.importance);
    if (f.blocked) items = items.filter((c) => (f.blocked === "1") === c.blocks_publish);
    if (f.q) {
      const q = f.q.toLowerCase();
      items = items.filter((c) => `${c.assertion} ${c.category}`.toLowerCase().includes(q));
    }
    const blockedContent = new Set(all.filter((c) => c.blocks_publish).flatMap((c) => c.dependents.map((d) => d.content_id).filter(Boolean)));
    return sendOk(reply, {
      items,
      summary: {
        total: all.length,
        verified: all.filter((c) => c.effective_status === "verified").length,
        needs_review: all.filter((c) => ["draft", "needs_evidence", "disputed", "expired"].includes(c.effective_status)).length,
        revoked: all.filter((c) => c.status === "revoked").length,
        blocking_claims: all.filter((c) => c.blocks_publish).length,
        blocked_content: blockedContent.size,
        open_conflicts: conflicts.length
      },
      policy: "Claim quan trọng thiếu bằng chứng hiệu lực phải chặn xuất bản; duyệt một claim không phê duyệt toàn bài",
      can: { create: canReview || canManage, review: canReview }
    }, ctx.meta({ data_through: t, freshness: "fresh", completeness: "complete", definition_version: "claims_v1" }));
  });

  app.post("/api/v1/claims", async (req, reply) =>
    withIdempotency(req, reply, "POST /claims", async () => {
      const ctx = req.ctx;
      requireAny(ctx, "knowledge.manage", "claim.review");
      const p = ctx.requireProject();
      const body = z.strictObject({ assertion: z.string().trim().min(5).max(500), category: z.string().trim().min(2).max(80), importance: z.enum(["high", "normal"]), valid_until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() }).parse(req.body ?? {});
      if (detectPromptInjection(body.assertion).length) throw new DomainError("POLICY_REJECTED", "Phát biểu chứa câu giống lệnh điều khiển agent; nhập lại nội dung claim");
      const id = newId("clm");
      const now = ctx.nowIso();
      const actor = actorOf(ctx);
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO claims (id, tenant_id, project_id, assertion, category, importance, status, reviewer_user_id, reviewed_at, valid_until, created_by, created_by_type, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,'needs_evidence',NULL,NULL,$7,$8,$9,$10,$10,1)", [id, ctx.tenant.id, p.id, body.assertion, body.category, body.importance, body.valid_until ?? null, ctx.user.id, actor.type, now]);
        await q.query("INSERT INTO claim_reviews (id, tenant_id, claim_id, decision, note, reviewer_id, reviewer_type, claim_version, from_status, to_status, created_at) VALUES ($1,$2,$3,'created',$4,$5,$6,1,NULL,'needs_evidence',$7)", [newId("crv"), ctx.tenant.id, id, "Tạo claim", ctx.user.id, actor.type, now]);
        await ctx.audit(q, { action: "claim.create", object_type: "claim", object_id: id, summary: `Tạo claim (${body.importance === "high" ? "quan trọng" : "thường"}): ${body.assertion}`, actor_type: actor.type });
      });
      return { status: 201, body: { data: { id, status: "needs_evidence", version: 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/claims/:id/evidence", async (req, reply) =>
    withIdempotency(req, reply, "POST /claims/:id/evidence", async () => {
      const ctx = req.ctx;
      requireAny(ctx, "knowledge.manage", "claim.review");
      const c = await loadClaim(ctx, (req.params as { id: string }).id);
      const body = z.strictObject({ chunk_id: z.string().min(1).max(120), expected_version: z.number().int() }).parse(req.body ?? {});
      assertVersion(c.version, body.expected_version, "Claim");
      if (c.status === "revoked") throw new DomainError("CONFLICT", "Claim đã thu hồi");
      const k = (await ctx.q<{ id: string; document_id: string; revision: number; locator: string; text: string; effective: boolean; project_id: string; state: string; doc_revision: number; title: string }>(
        "SELECT k.id, k.document_id, k.revision, k.locator, k.text, k.effective, d.project_id, d.state, d.revision AS doc_revision, d.title FROM source_chunks k JOIN source_documents d ON d.id = k.document_id WHERE k.id = $1",
        [body.chunk_id]
      ))[0];
      if (!k || k.project_id !== c.project_id) throw new DomainError("NOT_FOUND", "Không tìm thấy đoạn nguồn trong dự án");
      if (!["reviewed", "active"].includes(k.state)) throw new DomainError("CONFLICT", "Chỉ gắn bằng chứng từ nguồn đã xem xét hoặc đang hiệu lực");
      if (!k.effective || k.revision !== k.doc_revision) throw new DomainError("CONFLICT", "Đoạn nguồn đã hết hiệu lực hoặc thuộc phiên bản cũ");
      if (detectPromptInjection(k.text).length) throw new DomainError("POLICY_REJECTED", "Đoạn bị gắn cờ prompt injection không dùng làm bằng chứng");
      const dup = (await ctx.q("SELECT id FROM claim_evidence WHERE claim_id = $1 AND chunk_id = $2", [c.id, k.id]))[0];
      if (dup) throw new DomainError("CONFLICT", "Đoạn này đã là bằng chứng của claim");
      const id = newId("ev");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO claim_evidence (id, tenant_id, claim_id, document_id, chunk_id, locator, source_revision, added_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [id, ctx.tenant.id, c.id, k.document_id, k.id, k.locator, k.doc_revision, ctx.user.id, now]);
        await q.query("UPDATE claims SET status = CASE WHEN status = 'draft' THEN 'needs_evidence' ELSE status END, updated_at = $2, version = version + 1 WHERE id = $1", [c.id, now]);
        await logReview(q, ctx, c, "evidence_added", `${k.title} · ${k.locator}`, c.status === "draft" ? "needs_evidence" : c.status);
        await ctx.audit(q, { action: "claim.evidence_add", object_type: "claim", object_id: c.id, summary: `Gắn bằng chứng ${k.title} · ${k.locator} (rev ${k.doc_revision})${k.state !== "active" ? "; nguồn chưa kích hoạt nên chưa đủ để xác minh" : ""}` });
      });
      return { status: 201, body: { data: { id, claim_id: c.id, version: c.version + 1, usable: k.state === "active" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/claims/:id/review", async (req, reply) =>
    withIdempotency(req, reply, "POST /claims/:id/review", async () => {
      const ctx = req.ctx;
      const c = await loadClaim(ctx, (req.params as { id: string }).id);
      const body = z.strictObject({ decision: z.enum(["verify", "dispute", "request_expert", "revoke"]), note: z.string().trim().max(1000).optional(), reason: zReason.optional(), expected_version: z.number().int(), valid_until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() }).parse(req.body ?? {});
      const actor = actorOf(ctx);
      const t = today(ctx);
      if (body.decision === "verify") {
        ctx.require("claim.review");
        if (c.created_by === ctx.user.id) throw new DomainError("SELF_APPROVAL_FORBIDDEN", "Người tạo claim không tự xác minh claim của mình");
        if (actor.type !== "user") throw new DomainError("SELF_APPROVAL_FORBIDDEN", "Claim phải được người duyệt là con người có quyền chuyên gia");
      } else {
        requireAny(ctx, "claim.review", "knowledge.manage");
      }
      assertVersion(c.version, body.expected_version, "Claim");
      if (c.status === "revoked") throw new DomainError("CONFLICT", "Claim đã thu hồi; tạo claim mới nếu cần");
      const now = ctx.nowIso();
      if (body.decision === "verify") {
        const evid = await evidenceOf(ctx, [c.id]);
        const ok = evid.filter((e) => usable(e, t).ok);
        if (!ok.length) throw new DomainError("HARD_BLOCKER", c.importance === "high" ? "Claim quan trọng chưa có bằng chứng từ nguồn đang hiệu lực: không xác minh, nội dung phụ thuộc tiếp tục bị chặn" : "Claim chưa có bằng chứng từ nguồn đang hiệu lực", { context: { evidence: evid.length, usable: 0, reasons: evid.map((e) => usable(e, t).reason) } });
        const conflict = (await ctx.q<{ id: string }>("SELECT id FROM knowledge_conflicts WHERE project_id = $1 AND status = 'open' AND $2 = ANY(claim_ids)", [c.project_id, c.id]))[0];
        if (conflict) throw new DomainError("CONFLICT", "Claim đang trong mâu thuẫn nguồn: owner phải xác nhận bản đúng trước", { context: { conflict_id: conflict.id } });
        const validUntil = body.valid_until === undefined ? c.valid_until : body.valid_until;
        if (validUntil && validUntil < t) throw new DomainError("VALIDATION_FAILED", "Thời hạn hiệu lực đã qua; nhập thời hạn mới", { fieldErrors: { valid_until: "Đã hết hạn" } });
        if (c.status === "verified" && !(c.valid_until && c.valid_until < t)) throw new DomainError("CONFLICT", "Claim đã được xác minh ở phiên bản này");
        await ctx.tx(async (q) => {
          await q.query("UPDATE claims SET status = 'verified', reviewer_user_id = $2, reviewed_at = $3, valid_until = $4, updated_at = $3, version = version + 1 WHERE id = $1", [c.id, ctx.user.id, now, validUntil]);
          await logReview(q, ctx, c, "verify", body.note ?? `Đủ ${ok.length} bằng chứng hiệu lực`, "verified");
          await ctx.audit(q, { action: "claim.verify", object_type: "claim", object_id: c.id, summary: `Xác minh claim v${c.version} với ${ok.length} bằng chứng hiệu lực (chỉ áp cho claim này, không phê duyệt toàn bài)` });
        });
        return { status: 200, body: { data: { id: c.id, status: "verified", version: c.version + 1, evidence_used: ok.map((e) => e.id) }, meta: ctx.meta() } };
      }
      if (body.decision === "dispute") {
        if (!body.note || body.note.length < 5) throw new DomainError("VALIDATION_FAILED", "Ghi rõ điểm mâu thuẫn", { fieldErrors: { note: "Tối thiểu 5 ký tự" } });
        await ctx.tx(async (q) => {
          await q.query("UPDATE claims SET status = 'disputed', updated_at = $2, version = version + 1 WHERE id = $1", [c.id, now]);
          await logReview(q, ctx, c, "dispute", body.note!, "disputed");
          await ctx.audit(q, { action: "claim.dispute", object_type: "claim", object_id: c.id, summary: `Đánh dấu tranh chấp: ${body.note}` });
        });
        return { status: 200, body: { data: { id: c.id, status: "disputed", version: c.version + 1 }, meta: ctx.meta() } };
      }
      if (body.decision === "request_expert") {
        const wi = newId("wi");
        const site = (await ctx.sites())[0] ?? null;
        await ctx.tx(async (q) => {
          await q.query("INSERT INTO work_items (id, tenant_id, project_id, site_id, title, kind, owner_user_id, agent_code, role, estimate_hours, due_date, state, priority, sprint, acceptance, outcome_metric, opportunity_id, content_id, blocked_reason, version, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,'research',NULL,NULL,'expert',1,NULL,'planned',$6,NULL,$7,NULL,NULL,NULL,NULL,1,$8,$8)", [wi, ctx.tenant.id, c.project_id, site?.id ?? null, `Chuyên gia xác minh claim: ${c.assertion.slice(0, 120)}`, c.importance === "high" ? 1 : 3, "Gắn bằng chứng từ nguồn hiệu lực hoặc đề xuất thu hồi claim", now]);
          await q.query("UPDATE claims SET updated_at = $2, version = version + 1 WHERE id = $1", [c.id, now]);
          await logReview(q, ctx, c, "request_expert", body.note ?? "Yêu cầu chuyên gia xác minh", c.status);
          await ctx.audit(q, { action: "claim.request_expert", object_type: "claim", object_id: c.id, summary: `Yêu cầu chuyên gia xác minh; tạo nhiệm vụ ${wi}` });
        });
        return { status: 201, body: { data: { id: c.id, status: c.status, version: c.version + 1, work_item_id: wi }, meta: ctx.meta() } };
      }
      // revoke
      const reason = body.reason ?? body.note;
      if (!reason || reason.length < 5) throw new DomainError("VALIDATION_FAILED", "Cần ghi lý do thu hồi", { fieldErrors: { reason: "Tối thiểu 5 ký tự" } });
      const deps = await ctx.q<{ content_id: string | null; brief_id: string | null }>("SELECT content_id, brief_id FROM content_claim_links WHERE claim_id = $1", [c.id]);
      await ctx.tx(async (q) => {
        await q.query("UPDATE claims SET status = 'revoked', updated_at = $2, version = version + 1 WHERE id = $1", [c.id, now]);
        await logReview(q, ctx, c, "revoke", reason, "revoked");
        await ctx.audit(q, { action: "claim.revoke", object_type: "claim", object_id: c.id, summary: `Thu hồi claim: ${reason}. ${deps.length} nội dung/brief phụ thuộc cần kiểm tra; changeset chưa thực thi sẽ bị vô hiệu` });
        await ctx.outbox(q, { aggregate_type: "claim", aggregate_id: c.id, aggregate_version: c.version + 1, type: "ClaimRevoked", payload: { reason, content_ids: deps.map((d) => d.content_id).filter(Boolean) } });
      });
      return { status: 200, body: { data: { id: c.id, status: "revoked", version: c.version + 1, dependents: deps }, meta: ctx.meta() } };
    }, { required: true })
  );
}
