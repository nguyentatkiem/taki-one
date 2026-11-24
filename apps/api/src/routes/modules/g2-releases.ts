/**
 * G2 · phát hành và hiệu lực (M13), thu hồi khẩn cấp.
 * - Chỉ phát hành bản ĐÃ DUYỆT đúng hash; predecessor phải khớp con trỏ hiện hành; không chồng lịch (RELEASE_OVERLAP).
 * - effective_from lưu UTC, hiển thị Asia/Ho_Chi_Minh. Tương lai → "Hẹn phát hành" (bản cũ vẫn phục vụ, người không có quyền không thấy bản tương lai, AC15);
 *   đến hạn → lib/serving.switchPointer đổi con trỏ NGUYÊN TỬ (một bản hiện hành, bản cũ Đã thay thế, AC17).
 * - Phát hành và sẵn sàng AI là hai trục riêng: chỉ mục lỗi → AI chưa sẵn sàng, không trộn chunk (AC16).
 * - Thu hồi: lib/serving.recordRevocation chặn cổng phục vụ NGAY trong transaction, job dọn có đối soát (AC18).
 * - Phát hành bản phục hồi sau thu hồi theo phiên bản: mở lại phục vụ cho bản mới (bản bị thu hồi vẫn bị chặn; sự kiện cũ không khôi phục).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Queryable } from "@taki/db";
import { DomainError, ROLES, zIsoTime, zReason, zScope, type ErrorCode } from "@taki/contracts";
import { assertTransition, newId } from "@taki/domain";
import { registerConsumer, writeAudit } from "@taki/runtime";
import { iso, sendOk } from "../../http";
import { allowedActions, canDocument, canSeeNonCurrent, requireDocument, visibleDocuments, type DocRow } from "../../lib/access";
import { assertVersion, lite } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import { notify } from "../../lib/notify";
import { activateDue, isRevoked, nextCode, recordRevocation, switchPointer } from "../../lib/serving";
import { asQ, impactOf, loadVersion, orgNames, peopleFor, pointerOf, readinessOf, requireVersion, revokedVersionIds, vnText, type PointerRow, type VersionRow } from "../../lib/g2-docs";
import type { Ctx } from "../../context";

interface ReleaseInput {
  version_id: string;
  scope: { organization_ids?: string[]; collection_ids?: string[] };
  effective_from: string;
  predecessor: string | null;
}

interface Check {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
  code: ErrorCode;
}

const INDEX_FORECAST: Record<string, string> = {
  ready: "Chỉ mục đã dựng sẵn; AI dùng được khi bản có hiệu lực",
  building: "Đang dựng chỉ mục; AI chưa sẵn sàng cho tới khi dựng xong",
  failed: "Chỉ mục lỗi: bản vẫn có hiệu lực khi đến ngày nhưng AI chưa sẵn sàng (không dùng bản cũ thay thế)",
  none: "Chờ phát hành và chỉ mục",
  deleting: "Chỉ mục đang xoá"
};

/** Chặn phục vụ do thu hồi THEO PHIÊN BẢN được gỡ khi phát hành bản mới (không bị thu hồi) qua duyệt. Thu hồi toàn tài liệu, mất quyền nguồn, yêu cầu xoá: giữ chặn. */
export async function unblockAfterRelease(q: Queryable, a: { tenantId: string; documentId: string; versionId: string; at: string; actor: string; trace: string }): Promise<boolean> {
  const d = (await q.query<{ serving_blocked_reason: string | null; code: string }>("SELECT serving_blocked_reason, code FROM documents WHERE id = $1", [a.documentId])).rows[0];
  if (!d?.serving_blocked_reason || !/^Đã thu hồi \(RV-\d+\)/.test(d.serving_blocked_reason)) return false;
  const revs = (await q.query<{ version_id: string | null; kind: string }>("SELECT version_id, kind FROM revocations WHERE document_id = $1", [a.documentId])).rows;
  if (!revs.length || revs.some((r) => !r.version_id || r.kind !== "content" || r.version_id === a.versionId)) return false;
  if ((await q.query("SELECT 1 FROM deletion_requests WHERE document_id = $1 AND serving_state = 'hidden' LIMIT 1", [a.documentId])).rows.length) return false;
  if ((await q.query("SELECT 1 FROM source_artifacts WHERE document_id = $1 AND access_lost_at IS NOT NULL LIMIT 1", [a.documentId])).rows.length) return false;
  const ptr = (await q.query<{ version_id: string | null }>("SELECT version_id FROM current_pointers WHERE document_id = $1 AND scope_key = 'default'", [a.documentId])).rows[0];
  if (ptr?.version_id !== a.versionId) return false;
  await q.query("UPDATE documents SET serving_blocked_reason = NULL, updated_at = $2, version = version + 1 WHERE id = $1", [a.documentId, a.at]);
  await writeAudit(q, { tenant_id: a.tenantId, actor_id: a.actor, actor_type: a.actor.startsWith("system") ? "system" : "user", action: "document.serving_unblocked", object_type: "document", object_id: a.documentId, summary: `${d.code}: phát hành bản mới qua duyệt nên mở lại phục vụ; phiên bản đã thu hồi vẫn bị chặn`, trace_id: a.trace, at: a.at });
  return true;
}

// Lịch phát hành đến hạn (scheduler của lib/serving) cũng phải mở lại phục vụ cho bản phục hồi. Idempotent; kiểm con trỏ hiện tại.
registerConsumer({
  name: "g2.release_unblock",
  types: ["ReleaseActivated"],
  async handle(q, e, now) {
    const p = e.payload as { document_id?: string; version_id?: string };
    if (!p.document_id || !p.version_id) return;
    await unblockAfterRelease(q, { tenantId: e.tenant_id, documentId: p.document_id, versionId: p.version_id, at: now, actor: "system:release", trace: e.correlation_id });
  }
});

async function evaluateRelease(ctx: Ctx, input: ReleaseInput, doc: DocRow, v: VersionRow): Promise<{ checks: Check[]; ptr: PointerRow | null; approval: { id: string; code: string; content_hash: string } | null; immediate: boolean; effectiveIso: string | null; scheduled: { id: string; code: string; version_id: string }[]; orgs: Map<string, string> }> {
  const checks: Check[] = [];
  const canPublish = ctx.has("release.publish") && (await canDocument(ctx, doc, "publish"));
  checks.push({ key: "permission", label: "Quyền phát hành tài liệu", ok: canPublish, detail: canPublish ? "Có vai trò phát hành và grant publish trên tài liệu" : "Bạn không có quyền phát hành tài liệu này", code: "SCOPE_DENIED" });
  const approval = (await ctx.q<{ id: string; code: string; content_hash: string }>("SELECT id, code, content_hash FROM approvals WHERE object_type = 'document_version' AND object_id = $1 AND state = 'approved' AND content_hash = $2 ORDER BY decided_at DESC LIMIT 1", [v.id, v.content_hash]))[0] ?? null;
  const approved = v.content_state === "approved" && Boolean(approval);
  checks.push({ key: "approved", label: "Lượt duyệt đã hoàn tất đúng hash", ok: approved, detail: approved ? `${approval!.code} đã duyệt hash ${v.content_hash.slice(7, 19)}…` : v.content_state === "in_review" ? "Lượt duyệt chưa hoàn tất" : `Phiên bản ở trạng thái không phát hành được (${v.content_state})`, code: "GATE_FAILED" });
  const revoked = await isRevoked(asQ(ctx), doc.id, v.id);
  checks.push({ key: "not_revoked", label: "Phiên bản không bị thu hồi", ok: !revoked, detail: revoked ? "Phiên bản đã bị thu hồi; không phát hành lại" : "Không có thu hồi áp lên phiên bản", code: "REVOKED" });
  const ptr = await pointerOf(ctx, doc.id);
  const curId = ptr?.version_id ?? null;
  const curLabel = curId ? (await ctx.q<{ label: string }>("SELECT label FROM document_versions WHERE id = $1", [curId]))[0]?.label ?? curId : null;
  const predOk = (input.predecessor ?? null) === curId;
  checks.push({ key: "predecessor", label: "Phiên bản thay thế khớp bản hiện hành", ok: predOk, detail: predOk ? (curLabel ? `Thay thế ${doc.code} · ${curLabel}` : "Chưa có bản hiện hành; đây là lần phát hành đầu") : `Bản hiện hành là ${curLabel ?? "không có"}; predecessor gửi lên không khớp`, code: "RELEASE_OVERLAP" });
  const scheduled = await ctx.q<{ id: string; code: string; version_id: string }>("SELECT id, code, version_id FROM releases WHERE document_id = $1 AND scope_key = 'default' AND state = 'scheduled'", [doc.id]);
  checks.push({ key: "no_overlap", label: "Không chồng lịch phát hành", ok: !scheduled.length, detail: scheduled.length ? `Đã có lịch ${scheduled.map((s) => s.code).join(", ")}; huỷ lịch cũ trước` : "Không có lịch phát hành khác đang chờ", code: "RELEASE_OVERLAP" });
  const t = Date.parse(input.effective_from);
  const effOk = Number.isFinite(t) && t >= ctx.now().getTime() - 5 * 60_000;
  checks.push({ key: "effective_from", label: "Ngày hiệu lực hợp lệ (giờ Việt Nam, lưu UTC)", ok: effOk, detail: effOk ? `Hiệu lực ${vnText(new Date(t).toISOString())} (Asia/Ho_Chi_Minh)` : "Không phát hành lùi thời điểm", code: "VALIDATION_FAILED" });
  const orgs = await orgNames(ctx);
  const badOrg = (input.scope.organization_ids ?? []).filter((o) => !orgs.has(o));
  const colIds = input.scope.collection_ids ?? [];
  const cols = colIds.length ? await ctx.q<{ id: string }>("SELECT id FROM collections WHERE id = ANY($1)", [colIds]) : [];
  const badCol = colIds.filter((c) => !cols.some((x) => x.id === c));
  checks.push({ key: "scope", label: "Phạm vi hợp lệ, không mở rộng quyền đọc", ok: !badOrg.length && !badCol.length, detail: badOrg.length || badCol.length ? `Phạm vi không tồn tại: ${[...badOrg, ...badCol].join(", ")}` : "Phạm vi chỉ ghi nhận nơi áp dụng; quyền đọc vẫn theo ACL tài liệu", code: "VALIDATION_FAILED" });
  return { checks, ptr, approval, immediate: effOk && t <= ctx.now().getTime(), effectiveIso: Number.isFinite(t) ? new Date(t).toISOString() : null, scheduled, orgs };
}

async function accessLabels(ctx: Ctx, doc: DocRow): Promise<string[]> {
  const rows = await ctx.q<{ subject_type: string; subject_id: string; resource_type: string }>("SELECT subject_type, subject_id, resource_type FROM acl_grants WHERE revoked_at IS NULL AND effect = 'allow' AND action IN ('read','manage') AND ((resource_type = 'document' AND resource_id = $1) OR (resource_type = 'space' AND resource_id = $2))", [doc.id, doc.space_id]);
  const orgs = await orgNames(ctx);
  const people = await peopleFor(ctx, rows.filter((r) => r.subject_type === "member").map((r) => r.subject_id));
  const agents = new Map((await ctx.q<{ id: string; name: string }>("SELECT id, name FROM agents")).map((a) => [a.id, a.name]));
  const out = rows.map((r) => (r.subject_type === "org" ? `Đơn vị ${orgs.get(r.subject_id) ?? r.subject_id}` : r.subject_type === "role" ? `Vai trò ${ROLES[r.subject_id]?.label ?? r.subject_id}` : r.subject_type === "member" ? `Thành viên ${people.get(r.subject_id)?.display_name ?? "khác"}` : r.subject_type === "agent" ? `Agent ${agents.get(r.subject_id) ?? r.subject_id}` : "Toàn doanh nghiệp"));
  return [...new Set(out)];
}

export async function register(app: FastifyInstance) {
  /** M13: bản chờ phát hành, lịch và lịch sử phát hành, tài liệu thu hồi được, nhật ký thu hồi + job dọn. */
  app.get("/api/v1/releases", async (req, reply) => {
    const ctx = req.ctx;
    await activateDue(ctx);
    const docs = await visibleDocuments(ctx);
    const ids = docs.map((d) => d.id);
    const docMap = new Map(docs.map((d) => [d.id, d]));
    const nonCurrent = new Map<string, boolean>();
    for (const d of docs) nonCurrent.set(d.id, await canSeeNonCurrent(ctx, d));
    const vers = ids.length ? await ctx.q<{ id: string; document_id: string; label: string; version_no: number; content_state: string; index_state: string; content_hash: string; author_member_id: string | null; change_reason: string | null; approved_at: Date | null; restored_from_version_id: string | null }>("SELECT id, document_id, label, version_no, content_state, index_state, content_hash, author_member_id, change_reason, approved_at, restored_from_version_id FROM document_versions WHERE document_id = ANY($1)", [ids]) : [];
    const labelOf = new Map(vers.map((v) => [v.id, v.label]));
    const rels = ids.length ? await ctx.q<{ id: string; code: string; document_id: string; version_id: string; state: string; effective_from: Date; effective_to: Date | null; scope: { organization_ids?: string[] }; predecessor_version_id: string | null; released_by: string; released_at: Date; activated_at: Date | null; is_restore: boolean; version: number }>("SELECT id, code, document_id, version_id, state, effective_from, effective_to, scope, predecessor_version_id, released_by, released_at, activated_at, is_restore, version FROM releases WHERE document_id = ANY($1) ORDER BY effective_from DESC, released_at DESC", [ids]) : [];
    const ptrs = ids.length ? await ctx.q<{ document_id: string; version_id: string | null; serving_generation_id: string | null; revision: number; release_id: string | null }>("SELECT document_id, version_id, serving_generation_id, revision, release_id FROM current_pointers WHERE document_id = ANY($1) AND scope_key = 'default'", [ids]) : [];
    const ptrOf = new Map(ptrs.map((p) => [p.document_id, p]));
    const apprs = ids.length ? await ctx.q<{ id: string; code: string; object_id: string; state: string; content_hash: string; created_at: Date }>("SELECT a.id, a.code, a.object_id, a.state, a.content_hash, a.created_at FROM approvals a JOIN document_versions v ON v.id = a.object_id WHERE a.object_type = 'document_version' AND v.document_id = ANY($1) ORDER BY a.created_at DESC", [ids]) : [];
    const orgs = await orgNames(ctx);
    const people = await peopleFor(ctx, [...rels.map((r) => r.released_by), ...vers.map((v) => v.author_member_id), ...docs.map((d) => d.owner_member_id)]);
    const canPublishRole = ctx.has("release.publish");
    const candidates = [];
    for (const v of vers.filter((x) => ["in_review", "approved"].includes(x.content_state))) {
      const d = docMap.get(v.document_id)!;
      if (!nonCurrent.get(d.id) && v.author_member_id !== ctx.member.id) continue;
      const ap = apprs.find((a) => a.object_id === v.id);
      const ptr = ptrOf.get(d.id);
      const sch = rels.find((r) => r.version_id === v.id && r.state === "scheduled");
      const canPublish = canPublishRole && (await canDocument(ctx, d, "publish"));
      const blocked: string[] = [];
      if (v.content_state !== "approved" || ap?.state !== "approved" || ap?.content_hash !== v.content_hash) blocked.push("Lượt duyệt chưa hoàn tất");
      if (sch) blocked.push(`Đã có lịch phát hành ${sch.code}`);
      if (!canPublish) blocked.push("Bạn không có quyền phát hành tài liệu này");
      candidates.push({
        version_id: v.id,
        label: v.label,
        content_state: v.content_state,
        index_state: v.index_state,
        content_hash: v.content_hash,
        change_reason: v.change_reason,
        approved_at: iso(v.approved_at),
        restored_from_label: v.restored_from_version_id ? labelOf.get(v.restored_from_version_id) ?? null : null,
        author: lite(people, v.author_member_id),
        document: { id: d.id, code: d.code, title: d.title, type: d.type, org_unit: d.org_unit_id ? { id: d.org_unit_id, name: orgs.get(d.org_unit_id) ?? null } : null, applies_to: d.applies_to, owner: lite(people, d.owner_member_id) },
        approval: ap ? { id: ap.id, code: ap.code, state: ap.state, content_hash: ap.content_hash, matches: ap.content_hash === v.content_hash } : null,
        predecessor: ptr?.version_id ? { id: ptr.version_id, label: labelOf.get(ptr.version_id) ?? null } : null,
        scheduled_release: sch ? { id: sch.id, code: sch.code, effective_from: iso(sch.effective_from) } : null,
        ai_forecast: INDEX_FORECAST[v.index_state] ?? v.index_state,
        can_publish: canPublish && !blocked.length,
        blocked_reasons: blocked
      });
    }
    const releases = [];
    for (const r of rels) {
      const d = docMap.get(r.document_id)!;
      const v = vers.find((x) => x.id === r.version_id);
      const published = v && ["current", "superseded", "archived", "revoked"].includes(v.content_state);
      if (!nonCurrent.get(d.id) && (r.state === "scheduled" || !published)) continue;
      const ptr = ptrOf.get(d.id);
      const revoked = r.state === "current" ? await revokedVersionIds(ctx, d.id) : { all: false, ids: new Set<string>() };
      releases.push({
        id: r.id,
        code: r.code,
        state: r.state,
        version: r.version,
        document: { id: d.id, code: d.code, title: d.title },
        version_id: r.version_id,
        version_label: labelOf.get(r.version_id) ?? null,
        effective_from: iso(r.effective_from),
        effective_to: iso(r.effective_to),
        scope: (r.scope?.organization_ids ?? []).map((o) => ({ id: o, name: orgs.get(o) ?? o })),
        predecessor_label: r.predecessor_version_id ? labelOf.get(r.predecessor_version_id) ?? null : null,
        released_by: lite(people, r.released_by),
        released_at: iso(r.released_at),
        activated_at: iso(r.activated_at),
        is_restore: r.is_restore,
        ai_readiness: r.state === "current" && v ? await readinessOf(ctx, d, v, ptr ? { version_id: ptr.version_id, release_id: ptr.release_id, serving_generation_id: ptr.serving_generation_id, revision: ptr.revision } : null, revoked) : null,
        can_cancel: r.state === "scheduled" && canPublishRole && (await canDocument(ctx, d, "publish"))
      });
    }
    const revocable = [];
    if (ctx.has("doc.revoke")) {
      for (const d of docs) {
        const ptr = ptrOf.get(d.id);
        if (!ptr?.version_id || d.serving_blocked_reason) continue;
        if (!(await canDocument(ctx, d, "revoke"))) continue;
        revocable.push({ document: { id: d.id, code: d.code, title: d.title }, version_id: ptr.version_id, version_label: labelOf.get(ptr.version_id) ?? null });
      }
    }
    const rvs = ids.length ? await ctx.q<{ id: string; code: string; document_id: string; version_id: string | null; reason: string; kind: string; revoked_at: Date; revoked_by: string; cl_code: string | null; cl_state: string | null; items: { key: string; label: string; state: string }[] | null; reconciliation: Record<string, unknown> | null; finished_at: Date | null }>("SELECT rv.id, rv.code, rv.document_id, rv.version_id, rv.reason, rv.kind, rv.revoked_at, rv.revoked_by, cl.code AS cl_code, cl.state AS cl_state, cl.items, cl.reconciliation, cl.finished_at FROM revocations rv LEFT JOIN cleanup_jobs cl ON cl.revocation_id = rv.id WHERE rv.document_id = ANY($1) ORDER BY rv.revoked_at DESC", [ids]) : [];
    const rvPeople = await peopleFor(ctx, rvs.map((r) => r.revoked_by));
    return sendOk(
      reply,
      {
        candidates,
        releases,
        revocable,
        revocations: rvs.map((r) => ({ id: r.id, code: r.code, document: { id: r.document_id, code: docMap.get(r.document_id)?.code ?? null, title: docMap.get(r.document_id)?.title ?? null }, version_label: r.version_id ? labelOf.get(r.version_id) ?? null : null, scope_label: r.version_id ? "Phiên bản" : "Toàn tài liệu", reason: r.reason, kind: r.kind, revoked_at: iso(r.revoked_at), revoked_by: lite(rvPeople, r.revoked_by), cleanup: r.cl_code ? { code: r.cl_code, state: r.cl_state, items: r.items ?? [], reconciliation: r.reconciliation ?? {}, finished_at: iso(r.finished_at) } : null })),
        orgs: [...orgs.entries()].map(([id, name]) => ({ id, name })),
        timezone: "Asia/Ho_Chi_Minh",
        now: ctx.nowIso()
      },
      ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" })
    );
  });

  /** Xem trước phát hành: kiểm điều kiện (không ghi gì), dự báo sẵn sàng AI, phạm vi ảnh hưởng. */
  app.get("/api/v1/releases/preview", async (req, reply) => {
    const ctx = req.ctx;
    const qy = z.object({ version_id: z.string().max(80), effective_from: z.string().max(40), predecessor: z.string().max(80).optional(), organization_ids: z.string().max(800).optional() }).parse(req.query ?? {});
    const { doc, v } = await requireVersion(ctx, qy.version_id, "read");
    if (!(await canSeeNonCurrent(ctx, doc, v.author_member_id)) && !["current", "superseded", "archived"].includes(v.content_state)) throw new DomainError("NOT_FOUND");
    const input: ReleaseInput = { version_id: v.id, scope: { organization_ids: qy.organization_ids ? qy.organization_ids.split(",").map((s) => s.trim()).filter(Boolean) : [] }, effective_from: qy.effective_from, predecessor: qy.predecessor && qy.predecessor !== "null" ? qy.predecessor : null };
    const ev = await evaluateRelease(ctx, input, doc, v);
    const impact = await impactOf(ctx, doc, ev.ptr?.version_id ?? null);
    const predLabel = ev.ptr?.version_id ? (await loadVersion(ctx, ev.ptr.version_id)).label : null;
    return sendOk(
      reply,
      {
        ok: ev.checks.every((c) => c.ok),
        checks: ev.checks.map(({ code: _c, ...c }) => c),
        document: { id: doc.id, code: doc.code, title: doc.title, type: doc.type },
        version: { id: v.id, label: v.label, content_state: v.content_state, content_hash: v.content_hash, index_state: v.index_state },
        approval: ev.approval,
        predecessor: ev.ptr?.version_id ? { id: ev.ptr.version_id, label: predLabel } : null,
        effective_from: ev.effectiveIso,
        effective_local: ev.effectiveIso ? vnText(ev.effectiveIso) : null,
        timezone: "Asia/Ho_Chi_Minh",
        immediate: ev.immediate,
        scope: (input.scope.organization_ids ?? []).map((o) => ({ id: o, name: ev.orgs.get(o) ?? o })),
        ai_forecast: INDEX_FORECAST[v.index_state] ?? v.index_state,
        impact
      },
      ctx.meta({ as_of: ctx.nowIso(), warnings: ev.immediate ? ["Hiệu lực ngay: con trỏ hiện hành đổi trong cùng giao dịch khi phát hành"] : [] })
    );
  });

  /** Phát hành bản đã duyệt (202). Tương lai → hẹn lịch; đến hạn/ngay → đổi con trỏ nguyên tử. */
  app.post("/api/v1/releases", async (req, reply) =>
    withIdempotency(req, reply, "POST /releases", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ version_id: z.string().min(1).max(80), scope: zScope, effective_from: zIsoTime, predecessor: z.string().min(1).max(80).nullable() }).parse(req.body ?? {});
      ctx.require("release.publish");
      const { doc, v } = await requireVersion(ctx, body.version_id, "publish");
      const ev = await evaluateRelease(ctx, body, doc, v);
      const fail = ev.checks.find((c) => !c.ok);
      if (fail) throw new DomainError(fail.code, `${fail.label}: ${fail.detail}`, fail.code === "GATE_FAILED" ? { context: { missing: [{ key: fail.key, label: fail.detail }] } } : fail.code === "VALIDATION_FAILED" ? { fieldErrors: { [fail.key === "scope" ? "scope" : "effective_from"]: fail.detail } } : { context: { check: fail.key } });
      const at = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const sch = (await q.query<{ code: string }>("SELECT code FROM releases WHERE document_id = $1 AND scope_key = 'default' AND state = 'scheduled' FOR UPDATE", [doc.id])).rows;
        if (sch.length) throw new DomainError("RELEASE_OVERLAP", `Đã có lịch phát hành ${sch.map((s) => s.code).join(", ")}`);
        const cur = (await q.query<{ content_state: string; content_hash: string }>("SELECT content_state, content_hash FROM document_versions WHERE id = $1 FOR UPDATE", [v.id])).rows[0];
        if (cur.content_state !== "approved" || cur.content_hash !== ev.approval!.content_hash) throw new DomainError("GATE_FAILED", "Phiên bản không còn ở trạng thái đã duyệt đúng hash", { context: { missing: [{ key: "approved", label: "Lượt duyệt chưa hoàn tất" }] } });
        const code = await nextCode(q, ctx.tenant.id, "REL");
        const rid = newId("rel");
        await q.query(
          "INSERT INTO releases (id, tenant_id, code, document_id, version_id, scope_key, scope, effective_from, effective_to, source_timezone, predecessor_version_id, state, is_restore, approval_id, released_by, released_at, activated_at, version) VALUES ($1,$2,$3,$4,$5,'default',$6,$7,NULL,'Asia/Ho_Chi_Minh',$8,'scheduled',$9,$10,$11,$12,NULL,1)",
          [rid, ctx.tenant.id, code, doc.id, v.id, JSON.stringify({ organization_ids: body.scope.organization_ids ?? [], collection_ids: body.scope.collection_ids ?? [] }), ev.effectiveIso, body.predecessor, Boolean(v.restored_from_version_id), ev.approval!.id, ctx.member.id, at]
        );
        let activation: { revision: number; serving_generation_id: string | null; previous_version_id: string | null } | null = null;
        let unblocked = false;
        if (ev.immediate) {
          activation = await switchPointer(q, { tenantId: ctx.tenant.id, documentId: doc.id, versionId: v.id, releaseId: rid, scopeKey: "default", expectedRevision: ev.ptr?.revision ?? null, at, actor: ctx.member.id, correlationId: ctx.traceId });
          unblocked = await unblockAfterRelease(q, { tenantId: ctx.tenant.id, documentId: doc.id, versionId: v.id, at, actor: ctx.member.id, trace: ctx.traceId });
          await ctx.audit(q, { action: "release.activated", object_type: "release", object_id: rid, summary: `Phát hành ${doc.code}/${v.label} (${code}) có hiệu lực ngay${activation.serving_generation_id ? "" : " · AI chưa sẵn sàng (chưa có chỉ mục phục vụ)"}`, after: { state: "current", previous: activation.previous_version_id, effective_from: ev.effectiveIso, unblocked } });
        } else {
          await ctx.audit(q, { action: "release.scheduled", object_type: "release", object_id: rid, summary: `Hẹn phát hành ${doc.code}/${v.label} (${code}) lúc ${vnText(ev.effectiveIso)} giờ Việt Nam`, after: { state: "scheduled", effective_from: ev.effectiveIso, predecessor: body.predecessor } });
          await ctx.outbox(q, { aggregate_type: "release", aggregate_id: rid, type: "ReleaseScheduled", payload: { release_id: rid, document_id: doc.id, version_id: v.id, effective_from: ev.effectiveIso } });
        }
        const watchers = [...new Set([doc.owner_member_id, doc.deputy_member_id, v.author_member_id].filter(Boolean) as string[])];
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: watchers, category: "approval", kind: ev.immediate ? "release.activated" : "release.scheduled", title: ev.immediate ? `${doc.code}/${v.label} đã có hiệu lực` : `${doc.code}/${v.label} hẹn hiệu lực ${vnText(ev.effectiveIso)}`, link: `/documents/${doc.id}`, object_type: "release", object_id: rid, actor_member_id: ctx.member.id, at, dedupe_key: `release:${rid}` });
        return { rid, code, activation, unblocked };
      });
      ctx.emit({ to: "tenant", type: "release.updated", data: { id: out.rid } });
      const aiReady = out.activation ? Boolean(out.activation.serving_generation_id) : null;
      return {
        status: 202,
        body: {
          data: { release_id: out.rid, code: out.code, state: out.activation ? "current" : "scheduled", document_id: doc.id, version_id: v.id, effective_from: ev.effectiveIso, effective_local: vnText(ev.effectiveIso), previous_version_id: out.activation?.previous_version_id ?? null, ai_ready: aiReady, ai_note: aiReady === null ? INDEX_FORECAST[v.index_state] ?? null : aiReady ? "AI sẵn sàng: thế hệ chỉ mục của bản mới đang phục vụ" : "AI chưa sẵn sàng: bản mới có hiệu lực nhưng chưa có chỉ mục phục vụ; không dùng bản cũ", serving_unblocked: out.unblocked },
          meta: ctx.meta()
        }
      };
    }, { required: true })
  );

  /** Huỷ lịch phát hành chưa hiệu lực (expected_version chống ghi đè). */
  app.post("/api/v1/releases/:id/cancel", async (req, reply) =>
    withIdempotency(req, reply, "POST /releases/:id/cancel", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason, expected_version: z.number().int().min(0) }).parse(req.body ?? {});
      ctx.require("release.publish");
      const r = (await ctx.q<{ id: string; code: string; document_id: string; version_id: string; state: string; version: number }>("SELECT id, code, document_id, version_id, state, version FROM releases WHERE id = $1 OR code = $1", [id]))[0];
      if (!r) throw new DomainError("NOT_FOUND");
      const doc = await requireDocument(ctx, r.document_id, "publish");
      assertVersion(r.version, body.expected_version, "Lịch phát hành");
      assertTransition("release", r.state, "cancelled");
      await ctx.tx(async (q) => {
        const n = (await q.query("UPDATE releases SET state = 'cancelled', version = version + 1 WHERE id = $1 AND version = $2 AND state = 'scheduled' RETURNING id", [r.id, r.version])).rows.length;
        if (!n) throw new DomainError("VERSION_CONFLICT", "Lịch phát hành vừa thay đổi", { currentVersion: r.version + 1 });
        await ctx.audit(q, { action: "release.cancelled", object_type: "release", object_id: r.id, summary: `Huỷ lịch phát hành ${r.code} của ${doc.code}`, reason: body.reason, before: { state: "scheduled" }, after: { state: "cancelled" } });
        await ctx.outbox(q, { aggregate_type: "release", aggregate_id: r.id, aggregate_version: r.version + 1, type: "ReleaseCancelled", payload: { release_id: r.id, document_id: r.document_id, version_id: r.version_id } });
      });
      ctx.emit({ to: "tenant", type: "release.updated", data: { id: r.id } });
      return { status: 200, body: { data: { release_id: r.id, code: r.code, state: "cancelled" }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Xem trước thu hồi khẩn cấp: bản đang phục vụ, ai/nhóm đang đọc được, SOP/đợt đọc/gói agent/link tải bị ảnh hưởng, hạng mục dọn. */
  app.get("/api/v1/documents/:id/revoke-preview", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const doc = await requireDocument(ctx, id, "read");
    const ptr = await pointerOf(ctx, doc.id);
    const cur = ptr?.version_id ? await loadVersion(ctx, ptr.version_id) : null;
    const acts = await allowedActions(ctx, doc);
    const blocked: string[] = [];
    if (!ctx.has("doc.revoke") || !acts.revoke) blocked.push("Bạn không có quyền thu hồi tài liệu này (cần grant revoke)");
    if (!cur) blocked.push("Không có bản đang phục vụ để thu hồi");
    if (doc.serving_blocked_reason) blocked.push("Tài liệu đang bị chặn phục vụ");
    const revoked = await revokedVersionIds(ctx, doc.id);
    return sendOk(
      reply,
      {
        document: { id: doc.id, code: doc.code, title: doc.title, classification: doc.classification, serving_blocked_reason: doc.serving_blocked_reason },
        current_version: cur ? { id: cur.id, label: cur.label, content_hash: cur.content_hash, effective_from: cur.effective_from } : null,
        access: await accessLabels(ctx, doc),
        impact: await impactOf(ctx, doc, cur?.id ?? null),
        cleanup_plan: ["Chặn ở cổng phục vụ (ngay, trong cùng giao dịch)", "Vô hiệu cache câu trả lời (tăng epoch quyền)", "Xoá chunk chỉ mục (job nền, có đối soát)", "Vô hiệu link tải qua gateway", "Chặn nguồn trong gói agent", "Thu hồi tệp xuất do hệ quản lý"],
        previous_revocations: revoked.rows,
        can_revoke: !blocked.length,
        blocked_reasons: blocked,
        expected_version: cur?.id ?? null
      },
      ctx.meta({ as_of: ctx.nowIso(), warnings: ["Link ký trực tiếp ngoài gateway (nếu có) không thu hồi tức thì được; ứng dụng chỉ phát link qua gateway kiểm quyền mỗi lần tải"] })
    );
  });

  /** Thu hồi khẩn cấp (AC18): người có grant revoke; chặn cổng NGAY, job dọn bất đồng bộ có đối soát. expected_version = bản hiện hành đã kiểm tra. */
  app.post("/api/v1/documents/:id/revoke", async (req, reply) =>
    withIdempotency(req, reply, "POST /documents/:id/revoke", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason, scope: zScope, expected_version: z.string().min(1).max(80) }).parse(req.body ?? {});
      ctx.require("doc.revoke");
      const doc = await requireDocument(ctx, id, "revoke");
      if (doc.serving_blocked_reason) throw new DomainError("CONFLICT", "Tài liệu đang bị chặn phục vụ (đã thu hồi hoặc chặn trước đó)");
      const ptr = await pointerOf(ctx, doc.id);
      if (!ptr?.version_id) throw new DomainError("CONFLICT", "Không có bản đang phục vụ để thu hồi");
      const cur = await loadVersion(ctx, ptr.version_id);
      if (body.expected_version !== cur.id && body.expected_version !== cur.label) throw new DomainError("VERSION_CONFLICT", `Bản hiện hành đã đổi thành ${cur.label}; xem lại phạm vi ảnh hưởng trước khi thu hồi`, { context: { current_version_id: cur.id, current_label: cur.label } });
      const at = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const live = (await q.query<{ version_id: string | null }>("SELECT version_id FROM current_pointers WHERE document_id = $1 AND scope_key = 'default' FOR UPDATE", [doc.id])).rows[0];
        if (live?.version_id !== cur.id) throw new DomainError("VERSION_CONFLICT", "Bản hiện hành vừa thay đổi; tải lại trước khi thu hồi");
        const rv = await recordRevocation(q, { tenantId: ctx.tenant.id, documentId: doc.id, versionId: cur.id, reason: body.reason, kind: "content", scope: { organization_ids: body.scope.organization_ids ?? [], collection_ids: body.scope.collection_ids ?? [] }, actor: ctx.member.id, at, correlationId: ctx.traceId });
        await ctx.audit(q, { action: "document.revoked", object_type: "document", object_id: doc.id, summary: `Thu hồi khẩn cấp ${doc.code}/${cur.label} (${rv.code}); chặn cổng phục vụ ngay, job dọn có đối soát`, reason: body.reason, before: { serving: "serving", version: cur.label }, after: { serving: "blocked", revocation: rv.code, epoch: rv.epoch } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [doc.owner_member_id, doc.deputy_member_id].filter(Boolean) as string[], category: "revocation", kind: "document.revoked", title: `${doc.code}/${cur.label} đã bị thu hồi (${rv.code})`, link: `/documents/${doc.id}`, object_type: "document", object_id: doc.id, actor_member_id: ctx.member.id, priority: "urgent", at, dedupe_key: `revoked:${rv.revocation_id}` });
        return rv;
      });
      ctx.emit({ to: "tenant", type: "document.updated", data: { id: doc.id } });
      return { status: 200, body: { data: { revocation_id: out.revocation_id, code: out.code, document_id: doc.id, version_id: cur.id, serving: "blocked", epoch: out.epoch, cleanup_job_id: out.cleanup_job_id, cleanup_state: "queued" }, meta: ctx.meta({ warnings: ["Cổng phục vụ đã chặn ngay; chỉ mục và cache được dọn bằng job nền có đối soát"] }) } };
    }, { required: true })
  );
}
