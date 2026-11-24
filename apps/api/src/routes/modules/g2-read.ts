/**
 * G2 · đọc tài liệu có nguồn (M09), so sánh phiên bản (M11), phạm vi ảnh hưởng, danh sách mục § (M40).
 * - Đọc: phiên bản hiển thị + 4 trục, hiệu lực, chủ sở hữu, nguồn, lượt duyệt, lịch sử phát hành, sẵn sàng AI. Mở tài liệu chỉ ghi view_events
 *   (KHÔNG tạo xác nhận đọc hay kết quả đạt, AC28). Bản chưa hiện hành (nháp, chờ duyệt, đã duyệt hẹn ngày) chỉ cho người biên soạn/duyệt/chủ sở hữu (AC15).
 * - So sánh đúng hai hash: hash đã đổi thì lấy ảnh chụp bất biến (version_snapshots), không có ảnh chụp → 409.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { CONTENT_STATE, DomainError } from "@taki/contracts";
import { newId } from "@taki/domain";
import { iso, sendOk } from "../../http";
import { allowedActions, canSeeNonCurrent, requireDocument, type DocRow } from "../../lib/access";
import { lite } from "../../lib/common";
import { activateDue } from "../../lib/serving";
import {
  diffSections, docSummary, impactOf, loadVersions, orgNames, peopleFor, pointerOf, readinessOf, revokedVersionIds, reviewStateOf, sectionBlocks, versionMeta, versionVisible, vnText, withheldReason, WORKING_STATES, type VersionRow
} from "../../lib/g2-docs";
import type { Ctx } from "../../context";

const zVersionQuery = z.object({ version: z.string().max(80).optional(), channel: z.enum(["web", "mobile"]).optional() });

/** Các phiên bản người xem được thấy (bản đã phát hành cho mọi người đọc; bản làm việc cho người có vai trò biên soạn/duyệt/sở hữu). */
export async function visibleVersions(ctx: Ctx, doc: DocRow): Promise<{ all: VersionRow[]; visible: VersionRow[]; nonCurrent: boolean }> {
  const nonCurrent = await canSeeNonCurrent(ctx, doc);
  const all = await loadVersions(ctx, doc.id);
  const visible: VersionRow[] = [];
  for (const v of all) if (await versionVisible(ctx, doc, v, nonCurrent || v.author_member_id === ctx.member.id)) visible.push(v);
  return { all, visible, nonCurrent };
}

function findVersion(list: VersionRow[], key: string): VersionRow | undefined {
  return list.find((v) => v.id === key || v.label === key);
}

async function anchorsOf(ctx: Ctx, versionId: string) {
  return ctx.q<{ id: string; section_path: string; section_title: string | null; page: number | null }>("SELECT id, section_path, section_title, page FROM citation_anchors WHERE version_id = $1 ORDER BY start_offset", [versionId]);
}

export async function register(app: FastifyInstance) {
  /** M09: đọc tài liệu có nguồn. */
  app.get("/api/v1/documents/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const qy = zVersionQuery.parse(req.query ?? {});
    // Đến ngày hiệu lực thì đổi con trỏ trước khi đọc (lịch phát hành lưu UTC)
    await activateDue(ctx);
    const doc = await requireDocument(ctx, id, "read");
    const { visible, nonCurrent } = await visibleVersions(ctx, doc);
    const ptr = await pointerOf(ctx, doc.id);
    let selected: VersionRow | null = null;
    if (qy.version) {
      selected = findVersion(visible, qy.version) ?? null;
      if (!selected) throw new DomainError("NOT_FOUND", "Không có phiên bản này trong phạm vi bạn được xem");
    } else {
      selected = (ptr?.version_id ? visible.find((v) => v.id === ptr.version_id) : null) ?? visible[0] ?? null;
    }
    const revoked = await revokedVersionIds(ctx, doc.id);
    const people = await peopleFor(ctx, [doc.owner_member_id, doc.deputy_member_id, ...visible.map((v) => v.author_member_id)]);
    const orgs = await orgNames(ctx);
    const warnings: string[] = [];
    let versionOut: Record<string, unknown> | null = null;
    let viewRecorded = false;
    if (selected) {
      const withheld = withheldReason(doc, selected, revoked);
      const readiness = await readinessOf(ctx, doc, selected, ptr, revoked);
      const isCurrent = selected.content_state === "current" && ptr?.version_id === selected.id;
      if (!isCurrent) {
        const st = CONTENT_STATE[selected.content_state]?.label ?? selected.content_state;
        const replacedBy = selected.replaced_by_version_id ? visible.find((v) => v.id === selected!.replaced_by_version_id)?.label : null;
        warnings.push(`Phiên bản ${selected.label} KHÔNG phải bản hiện hành (trạng thái: ${st})${replacedBy ? `; đã được thay thế bởi ${replacedBy}${selected.effective_to ? ` từ ${vnText(selected.effective_to)}` : ""}` : ""}. Chỉ dùng để đối chiếu.`);
      }
      if (withheld) warnings.push(withheld);
      const anchors = withheld ? [] : await anchorsOf(ctx, selected.id);
      versionOut = {
        ...versionMeta(selected, people),
        content: withheld ? null : selected.content,
        content_withheld_reason: withheld,
        anchors,
        sections: withheld ? [] : sectionBlocks(selected.content).map((s) => ({ path: s.path, title: s.title, anchor_id: anchors.find((a) => a.section_path === s.path)?.id ?? null })),
        is_current: isCurrent,
        ai_readiness: readiness
      };
      // Mở tài liệu = sự kiện xem; KHÔNG ghi xác nhận đã đọc hay kết quả đạt (AC28)
      if (!withheld) {
        await ctx.q("INSERT INTO view_events (id, tenant_id, member_id, document_id, version_id, channel, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7)", [newId("view"), ctx.tenant.id, ctx.member.id, doc.id, selected.id, qy.channel ?? "web", ctx.nowIso()]);
        viewRecorded = true;
      }
    }
    const review = reviewStateOf(ctx, doc);
    if (review === "due" || review === "overdue") {
      const pol = (await ctx.q<{ review_block_when_overdue: boolean }>("SELECT review_block_when_overdue FROM approval_policies WHERE document_type = $1", [doc.type]))[0];
      warnings.push(`${review === "overdue" ? "Quá hạn" : "Đến hạn"} rà soát (${doc.review_due_at ? doc.review_due_at.split("-").reverse().join("/") : "chưa đặt"}). ${pol?.review_block_when_overdue ? "Chính sách chặn phục vụ khi quá hạn." : "Theo chính sách, nội dung vẫn hiệu lực trong lúc chờ rà soát."}`);
    }
    if (doc.legal_hold) warnings.push("Tài liệu đang được giữ theo lưu trữ pháp lý");
    const visibleIds = visible.map((v) => v.id);
    const approvals = visibleIds.length ? await ctx.q<{ id: string; code: string; state: string; content_hash: string; version_id: string; requested_by: string; reviewers: string[]; decided_by: string | null; decided_at: Date | null; created_at: Date; due_at: Date | null; decision_reason: string | null }>("SELECT id, code, state, content_hash, version_id, requested_by, reviewers, decided_by, decided_at, created_at, due_at, decision_reason FROM approvals WHERE object_type = 'document_version' AND version_id = ANY($1) ORDER BY created_at DESC", [visibleIds]) : [];
    const rels = await ctx.q<{ id: string; code: string; version_id: string; state: string; effective_from: Date; effective_to: Date | null; scope: { organization_ids?: string[] }; predecessor_version_id: string | null; released_by: string; released_at: Date; activated_at: Date | null; is_restore: boolean }>("SELECT id, code, version_id, state, effective_from, effective_to, scope, predecessor_version_id, released_by, released_at, activated_at, is_restore FROM releases WHERE document_id = $1 ORDER BY effective_from DESC, released_at DESC", [doc.id]);
    const relVisible = rels.filter((r) => visibleIds.includes(r.version_id) && (r.state !== "scheduled" || nonCurrent));
    const more = await peopleFor(ctx, [...approvals.flatMap((a) => [a.requested_by, a.decided_by, ...a.reviewers]), ...relVisible.map((r) => r.released_by)]);
    const labelOf = (vid: string | null) => (vid ? visible.find((v) => v.id === vid)?.label ?? null : null);
    const sources = await ctx.q<{ id: string; kind: string; connector: string | null; file_name: string | null; mime: string | null; remote_revision: string | null; created_at: Date; access_lost_at: Date | null; tombstoned_at: Date | null }>("SELECT id, kind, connector, file_name, mime, remote_revision, created_at, access_lost_at, tombstoned_at FROM source_artifacts WHERE document_id = $1 ORDER BY created_at DESC", [doc.id]);
    const actions = await allowedActions(ctx, doc);
    const working = nonCurrent ? visible.find((v) => WORKING_STATES.includes(v.content_state)) ?? null : null;
    const openCr = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM change_requests WHERE document_id = $1 AND status IN ('open','triaged','in_progress') AND (requested_by = $2 OR $3)", [doc.id, ctx.member.id, nonCurrent]))[0]?.n ?? 0;
    return sendOk(
      reply,
      {
        document: { ...docSummary(doc, people, orgs), review_state: review },
        version: versionOut,
        no_version_reason: selected ? null : "Chưa có phiên bản hiện hành hoặc bạn chưa được xem bản đang biên soạn",
        versions: visible.map((v) => ({ id: v.id, label: v.label, version_no: v.version_no, content_state: v.content_state, effective_from: v.effective_from, effective_to: v.effective_to, author: lite(people, v.author_member_id), is_viewing: v.id === selected?.id, is_current: v.id === ptr?.version_id })),
        approvals: approvals.map((a) => ({ id: a.id, code: a.code, state: a.state, content_hash: a.content_hash, version_id: a.version_id, version_label: labelOf(a.version_id), requested_by: lite(more, a.requested_by), reviewers: a.reviewers.map((r) => lite(more, r)).filter(Boolean), decided_by: lite(more, a.decided_by), decided_at: iso(a.decided_at), decision_reason: a.decision_reason, created_at: iso(a.created_at), due_at: iso(a.due_at) })),
        releases: relVisible.map((r) => ({ id: r.id, code: r.code, version_id: r.version_id, version_label: labelOf(r.version_id), state: r.state, effective_from: iso(r.effective_from), effective_to: iso(r.effective_to), scope: (r.scope?.organization_ids ?? []).map((o) => ({ id: o, name: orgs.get(o) ?? o })), predecessor_label: labelOf(r.predecessor_version_id), released_by: lite(more, r.released_by), released_at: iso(r.released_at), activated_at: iso(r.activated_at), is_restore: r.is_restore })),
        sources: sources.map((s) => ({ id: s.id, kind: s.kind, connector: s.connector, file_name: s.file_name, mime: s.mime, remote_revision: s.remote_revision, created_at: iso(s.created_at), access_lost_at: iso(s.access_lost_at), tombstoned_at: iso(s.tombstoned_at) })),
        revocations: revoked.rows.map((r) => ({ code: r.code, version_label: labelOf(r.version_id), reason: r.reason, kind: r.kind, revoked_at: r.revoked_at })),
        working_version: working ? { id: working.id, label: working.label, content_state: working.content_state, revision: working.revision } : null,
        open_change_requests: openCr,
        actions: { ...actions, request_change: ctx.has("doc.contribute"), edit_draft: actions.edit && ctx.has("doc.edit"), see_working: nonCurrent },
        view_recorded: viewRecorded
      },
      ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", warnings })
    );
  });

  /** Danh sách phiên bản người xem được thấy (không kèm nội dung). */
  app.get("/api/v1/documents/:id/versions", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    await activateDue(ctx);
    const doc = await requireDocument(ctx, id, "read");
    const { visible } = await visibleVersions(ctx, doc);
    const ptr = await pointerOf(ctx, doc.id);
    const people = await peopleFor(ctx, visible.map((v) => v.author_member_id));
    return sendOk(reply, visible.map((v) => ({ ...versionMeta(v, people), is_current: v.id === ptr?.version_id })), ctx.meta({ as_of: ctx.nowIso(), completeness: "complete" }));
  });

  /** Mục § của một phiên bản (mặc định bản hiện hành) để báo lỗi đúng đoạn nguồn (M40). */
  app.get("/api/v1/documents/:id/sections", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const qy = zVersionQuery.parse(req.query ?? {});
    const doc = await requireDocument(ctx, id, "read");
    const { visible } = await visibleVersions(ctx, doc);
    const ptr = await pointerOf(ctx, doc.id);
    const v = qy.version ? findVersion(visible, qy.version) : visible.find((x) => x.id === ptr?.version_id);
    if (!v) return sendOk(reply, { document_id: doc.id, code: doc.code, title: doc.title, version: null, sections: [] }, ctx.meta({ warnings: ["Tài liệu chưa có bản hiện hành"] }));
    const revoked = await revokedVersionIds(ctx, doc.id);
    const withheld = withheldReason(doc, v, revoked);
    const anchors = withheld ? [] : await anchorsOf(ctx, v.id);
    const sections = withheld ? [] : sectionBlocks(v.content).map((s) => ({ path: s.path, title: s.title, anchor_id: anchors.find((a) => a.section_path === s.path)?.id ?? null }));
    return sendOk(reply, { document_id: doc.id, code: doc.code, title: doc.title, version: { id: v.id, label: v.label, content_state: v.content_state }, sections }, ctx.meta({ warnings: withheld ? [withheld] : [] }));
  });

  /** M11: so sánh đúng hai hash theo mục § (Thêm / Sửa / Bỏ), lý do, người đề nghị, lượt duyệt gắn hash, phạm vi ảnh hưởng. */
  app.get("/api/v1/documents/:id/compare", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const qy = z.object({ a: z.string().max(80).optional(), b: z.string().max(80).optional(), a_hash: z.string().max(80).optional(), b_hash: z.string().max(80).optional() }).parse(req.query ?? {});
    await activateDue(ctx);
    const doc = await requireDocument(ctx, id, "read");
    const { visible } = await visibleVersions(ctx, doc);
    const ptr = await pointerOf(ctx, doc.id);
    const pick = (key: string | undefined, fallback: VersionRow | undefined): VersionRow => {
      const v = key ? findVersion(visible, key) : fallback;
      if (!v) throw new DomainError("NOT_FOUND", "Không có phiên bản này trong phạm vi bạn được xem");
      return v;
    };
    const current = visible.find((v) => v.id === ptr?.version_id);
    const a = pick(qy.a, current ?? visible[1] ?? visible[0]);
    const b = pick(qy.b, visible.find((v) => v.id !== a.id && v.version_no > a.version_no) ?? visible.find((v) => v.id !== a.id));
    if (a.id === b.id && (qy.a_hash ?? a.content_hash) === (qy.b_hash ?? b.content_hash)) throw new DomainError("VALIDATION_FAILED", "Chọn hai phiên bản hoặc hai hash khác nhau để so sánh");
    const revoked = await revokedVersionIds(ctx, doc.id);
    const resolve = async (v: VersionRow, hash: string | undefined) => {
      const w = withheldReason(doc, v, revoked);
      if (w) throw new DomainError("REVOKED", w);
      if (!hash || hash === v.content_hash) return { content: v.content, hash: v.content_hash, snapshot: false };
      const s = (await ctx.q<{ content: string }>("SELECT content FROM version_snapshots WHERE version_id = $1 AND content_hash = $2", [v.id, hash]))[0];
      if (!s) throw new DomainError("CONTENT_HASH_MISMATCH", `Không còn nội dung của ${v.label} với hash đã chọn; hash hiện tại khác`, { context: { version_id: v.id, current_hash: v.content_hash } });
      return { content: s.content, hash, snapshot: true };
    };
    const ra = await resolve(a, qy.a_hash);
    const rb = await resolve(b, qy.b_hash);
    const diff = diffSections(ra.content, rb.content);
    const approvals = await ctx.q<{ id: string; code: string; state: string; content_hash: string; requested_by: string; reviewers: string[]; created_at: Date }>("SELECT id, code, state, content_hash, requested_by, reviewers, created_at FROM approvals WHERE object_type = 'document_version' AND version_id = $1 ORDER BY created_at DESC", [b.id]);
    const people = await peopleFor(ctx, [a.author_member_id, b.author_member_id, ...approvals.map((x) => x.requested_by)]);
    const warnings: string[] = [];
    for (const ap of approvals) if (ap.state === "pending" && ap.content_hash !== rb.hash) warnings.push(`Lượt duyệt ${ap.code} gắn hash khác bản đang so sánh; quyết định trên hash cũ sẽ bị từ chối`);
    if (ra.snapshot || rb.snapshot) warnings.push("Một bên so sánh là ảnh chụp bất biến theo hash (nội dung hiện tại của phiên bản đã đổi)");
    const impact = await impactOf(ctx, doc, a.id);
    const side = (v: VersionRow, r: { hash: string; snapshot: boolean }) => ({ ...versionMeta(v, people), content_hash: r.hash, current_hash: v.content_hash, snapshot: r.snapshot, is_current: v.id === ptr?.version_id });
    return sendOk(
      reply,
      {
        document: { id: doc.id, code: doc.code, title: doc.title, type: doc.type },
        a: side(a, ra),
        b: side(b, rb),
        sections: diff.sections,
        summary: diff.summary,
        reason: b.change_reason,
        requested_by: lite(people, approvals[0]?.requested_by ?? b.author_member_id),
        approvals: approvals.map((x) => ({ id: x.id, code: x.code, state: x.state, content_hash: x.content_hash, matches_b: x.content_hash === rb.hash, created_at: iso(x.created_at) })),
        impact,
        versions: visible.map((v) => ({ id: v.id, label: v.label, content_state: v.content_state, content_hash: v.content_hash }))
      },
      ctx.meta({ as_of: ctx.nowIso(), warnings })
    );
  });

  /** Phạm vi ảnh hưởng: SOP, lượt chạy, đợt đọc, gói agent đang dùng tài liệu (mặc định bản hiện hành). Chỉ đọc. */
  app.get("/api/v1/documents/:id/impact", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const qy = zVersionQuery.parse(req.query ?? {});
    const doc = await requireDocument(ctx, id, "read");
    const { visible } = await visibleVersions(ctx, doc);
    const ptr = await pointerOf(ctx, doc.id);
    const v = qy.version ? findVersion(visible, qy.version) : visible.find((x) => x.id === ptr?.version_id);
    if (qy.version && !v) throw new DomainError("NOT_FOUND", "Không có phiên bản này trong phạm vi bạn được xem");
    return sendOk(reply, await impactOf(ctx, doc, v?.id ?? null), ctx.meta({ as_of: ctx.nowIso(), completeness: "complete" }));
  });
}
