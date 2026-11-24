/**
 * G2 · đề nghị chỉnh sửa (M09) và báo lỗi / yêu cầu cập nhật trên di động (M40).
 * - KHÔNG sửa trực tiếp tài liệu: tạo change_request + việc rà soát (review_task) cho chủ sở hữu.
 * - Mức cao/nghiêm trọng: việc rà soát ghi rõ "chủ sở hữu quyết định thu hồi" + thông báo khẩn; người báo lỗi không tự thu hồi.
 * - Chỉ báo trên tài liệu/phiên bản/đoạn người báo được đọc. Mô tả, bằng chứng là dữ liệu không đáng tin (hiển thị văn bản thuần).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { detectPromptInjection, fold, newId } from "@taki/domain";
import { iso, pageOf, sendOk } from "../../http";
import { canSeeNonCurrent, requireDocument, visibleDocuments } from "../../lib/access";
import { lite } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import { notify } from "../../lib/notify";
import { nextCode } from "../../lib/serving";
import { peopleFor, pointerOf, revokedVersionIds, withheldReason } from "../../lib/g2-docs";
import { visibleVersions } from "./g2-read";

export const CR_KIND_LABEL: Record<string, string> = { error: "Sai nội dung", clarify: "Cần làm rõ phạm vi", outdated: "Đã lỗi thời", improve: "Đề xuất cải tiến", risk: "Rủi ro tuân thủ hoặc bảo mật" };
export const CR_SEVERITY_LABEL: Record<string, string> = { low: "Thấp", medium: "Trung bình", high: "Cao", critical: "Nghiêm trọng" };

export async function register(app: FastifyInstance) {
  /** Tạo yêu cầu sửa: gắn đúng tài liệu + phiên bản + đoạn §; chuyển chủ sở hữu xem xét. */
  app.post("/api/v1/change-requests", async (req, reply) =>
    withIdempotency(req, reply, "POST /change-requests", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({
        document_id: z.string().min(1).max(80),
        version_id: z.string().max(80).optional(),
        anchor_id: z.string().max(120).nullable().optional(),
        section_label: z.string().trim().max(160).optional(),
        kind: z.enum(["error", "clarify", "outdated", "improve", "risk"]),
        severity: z.enum(["low", "medium", "high", "critical"]),
        description: z.string().trim().min(10, "Mô tả tối thiểu 10 ký tự").max(4000),
        evidence: z.string().trim().max(4000).optional(),
        channel: z.enum(["web", "mobile"]).optional()
      }).parse(req.body ?? {});
      ctx.require("doc.contribute");
      const doc = await requireDocument(ctx, body.document_id, "read");
      const { visible } = await visibleVersions(ctx, doc);
      const ptr = await pointerOf(ctx, doc.id);
      const v = body.version_id ? visible.find((x) => x.id === body.version_id) : visible.find((x) => x.id === ptr?.version_id) ?? visible[0];
      if (!v) throw new DomainError("VALIDATION_FAILED", "Không có phiên bản nào bạn được xem để báo lỗi", { fieldErrors: { version_id: "Chọn phiên bản đang đọc" } });
      const revoked = await revokedVersionIds(ctx, doc.id);
      let sectionLabel = body.section_label ?? null;
      if (body.anchor_id) {
        if (withheldReason(doc, v, revoked)) throw new DomainError("REVOKED", "Đoạn nguồn thuộc phiên bản đã thu hồi");
        const anc = (await ctx.q<{ id: string; section_path: string; section_title: string | null }>("SELECT id, section_path, section_title FROM citation_anchors WHERE id = $1 AND version_id = $2", [body.anchor_id, v.id]))[0];
        if (!anc) throw new DomainError("VALIDATION_FAILED", "Đoạn nguồn không thuộc phiên bản đã chọn", { fieldErrors: { anchor_id: "Chọn lại đoạn nguồn" } });
        sectionLabel ??= anc.section_title ? `${anc.section_path} · ${anc.section_title.replace(/^§\S+\s*/, "")}` : anc.section_path;
      }
      const owner = doc.owner_member_id ?? doc.deputy_member_id ?? null;
      const severe = body.severity === "high" || body.severity === "critical";
      const flags = detectPromptInjection(`${body.description}\n${body.evidence ?? ""}`);
      const at = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const code = await nextCode(q, ctx.tenant.id, "CR");
        const id = newId("cr");
        await q.query(
          "INSERT INTO change_requests (id, tenant_id, code, document_id, version_id, anchor_id, section_label, kind, severity, description, evidence, status, owner_member_id, requested_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'open',$12,$13,$14,$14,1)",
          [id, ctx.tenant.id, code, doc.id, v.id, body.anchor_id ?? null, sectionLabel, body.kind, body.severity, body.description, body.evidence ?? null, owner, ctx.member.id, at]
        );
        const rtId = newId("rt");
        const title = severe ? `${code} · ${CR_SEVERITY_LABEL[body.severity]}: ${doc.code}${sectionLabel ? ` ${sectionLabel.split(" · ")[0]}` : ""} · chủ sở hữu quyết định có thu hồi hay không` : `${code} · ${CR_KIND_LABEL[body.kind]} ${doc.code}${sectionLabel ? ` ${sectionLabel.split(" · ")[0]}` : ""}`;
        await q.query("INSERT INTO review_tasks (id, tenant_id, kind, object_id, title, assignee_member_id, status, due_at, dedupe_key, created_at) VALUES ($1,$2,'change_request',$3,$4,$5,'open',NULL,$6,$7) ON CONFLICT (tenant_id, dedupe_key) DO NOTHING", [rtId, ctx.tenant.id, id, title.slice(0, 300), owner, `change_request:${id}`, at]);
        await ctx.audit(q, { action: "change_request.created", object_type: "change_request", object_id: id, summary: `${code}: ${CR_KIND_LABEL[body.kind]} (${CR_SEVERITY_LABEL[body.severity]}) trên ${doc.code}/${v.label}; không sửa trực tiếp tài liệu`, after: { document: doc.code, version: v.label, section: sectionLabel, severity: body.severity, flags } });
        await ctx.outbox(q, { aggregate_type: "change_request", aggregate_id: id, type: "ChangeRequested", payload: { change_request_id: id, document_id: doc.id, version_id: v.id, severity: body.severity } });
        if (owner) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [owner, ...(severe && doc.deputy_member_id ? [doc.deputy_member_id] : [])], category: "review", kind: severe ? "change_request.severe" : "change_request.created", title: severe ? `${code} ${CR_SEVERITY_LABEL[body.severity]} trên ${doc.code}: cần quyết định có thu hồi không` : `${code} trên ${doc.code}: ${CR_KIND_LABEL[body.kind]}`, link: severe ? `/releases?revoke=${doc.id}` : `/documents/${doc.id}?version=${v.id}`, object_type: "change_request", object_id: id, actor_member_id: ctx.member.id, priority: severe ? "urgent" : "normal", at, dedupe_key: `change_request:${id}` });
        return { id, code, rtId };
      });
      if (owner) ctx.emit({ to: [owner], type: "badge.changed", data: {} });
      const people = await peopleFor(ctx, [owner]);
      return {
        status: 201,
        body: {
          data: { id: out.id, code: out.code, status: "open", document_id: doc.id, version_id: v.id, version_label: v.label, section_label: sectionLabel, severity: body.severity, owner: lite(people, owner), review_task_id: out.rtId, revoke_decision_by_owner: severe, document_changed: false, flags },
          meta: ctx.meta({ warnings: [...(owner ? [] : ["Tài liệu chưa có chủ sở hữu; việc rà soát chưa giao được cho ai"]), ...(flags.length ? ["Nội dung báo lỗi có câu giống lệnh cho máy; lưu dạng văn bản, không thực thi"] : [])] })
        }
      };
    }, { required: true })
  );

  /** Yêu cầu sửa người xem được thấy: do mình gửi, hoặc tài liệu mình sở hữu/biên soạn/duyệt (và đọc được). */
  app.get("/api/v1/change-requests", async (req, reply) => {
    const ctx = req.ctx;
    const qy = z.object({ document_id: z.string().max(80).optional(), status: z.enum(["open", "closed", "all"]).optional(), view: z.enum(["mine", "owned", "all"]).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query ?? {});
    const docs = new Map((await visibleDocuments(ctx)).map((d) => [d.id, d]));
    const rows = await ctx.q<{ id: string; code: string; document_id: string; version_id: string; anchor_id: string | null; section_label: string | null; kind: string; severity: string; description: string; evidence: string | null; status: string; owner_member_id: string | null; requested_by: string; created_at: Date; updated_at: Date; version_label: string | null; task_status: string | null }>(
      "SELECT c.id, c.code, c.document_id, c.version_id, c.anchor_id, c.section_label, c.kind, c.severity, c.description, c.evidence, c.status, c.owner_member_id, c.requested_by, c.created_at, c.updated_at, v.label AS version_label, rt.status AS task_status FROM change_requests c LEFT JOIN document_versions v ON v.id = c.version_id LEFT JOIN review_tasks rt ON rt.dedupe_key = 'change_request:' || c.id ORDER BY c.created_at DESC"
    );
    const out = [];
    for (const r of rows) {
      const d = docs.get(r.document_id);
      if (!d) continue;
      if (qy.document_id && r.document_id !== qy.document_id && d.code !== qy.document_id) continue;
      const mine = r.requested_by === ctx.member.id;
      const owned = r.owner_member_id === ctx.member.id || d.owner_member_id === ctx.member.id || d.deputy_member_id === ctx.member.id || (await canSeeNonCurrent(ctx, d));
      if (!mine && !owned) continue;
      if (qy.view === "mine" && !mine) continue;
      if (qy.view === "owned" && !owned) continue;
      const open = ["open", "triaged", "in_progress"].includes(r.status);
      if ((qy.status ?? "open") === "open" && !open) continue;
      if (qy.status === "closed" && open) continue;
      out.push({ ...r, doc: d, mine });
    }
    const people = await peopleFor(ctx, out.flatMap((r) => [r.owner_member_id, r.requested_by]));
    const items = out.map((r) => ({ id: r.id, code: r.code, document: { id: r.doc.id, code: r.doc.code, title: r.doc.title }, version_id: r.version_id, version_label: r.version_label, anchor_id: r.anchor_id, section_label: r.section_label, kind: r.kind, kind_label: CR_KIND_LABEL[r.kind] ?? r.kind, severity: r.severity, severity_label: CR_SEVERITY_LABEL[r.severity] ?? r.severity, description: r.description, evidence: r.evidence, status: r.status, review_task_status: r.task_status, owner: lite(people, r.owner_member_id), requested_by: lite(people, r.requested_by), created_at: iso(r.created_at), updated_at: iso(r.updated_at), is_mine: r.mine }));
    const p = pageOf(items, qy.cursor, qy.limit, `cr:${qy.document_id ?? ""}:${qy.status ?? "open"}:${qy.view ?? "all"}`);
    return sendOk(reply, p.items, ctx.meta({ as_of: ctx.nowIso(), completeness: "complete" }), { page: p.page });
  });

  /** Tài liệu có thể báo lỗi (đọc được và có bản đã phát hành), lọc theo mã/tên. Không lộ tài liệu ngoài quyền. */
  app.get("/api/v1/change-requests/targets", async (req, reply) => {
    const ctx = req.ctx;
    const qy = z.object({ q: z.string().max(100).optional() }).parse(req.query ?? {});
    const docs = await visibleDocuments(ctx);
    const ids = docs.map((d) => d.id);
    const ptrs = ids.length ? await ctx.q<{ document_id: string; version_id: string | null; label: string | null }>("SELECT p.document_id, p.version_id, v.label FROM current_pointers p LEFT JOIN document_versions v ON v.id = p.version_id WHERE p.document_id = ANY($1) AND p.scope_key = 'default'", [ids]) : [];
    const f = qy.q?.trim() ? fold(qy.q) : null;
    const items = docs
      .map((d) => ({ d, p: ptrs.find((x) => x.document_id === d.id) }))
      .filter(({ d, p }) => p?.version_id && !d.serving_blocked_reason && (!f || fold(`${d.code} ${d.title}`).includes(f)))
      .slice(0, 50)
      .map(({ d, p }) => ({ id: d.id, code: d.code, title: d.title, type: d.type, current_version: { id: p!.version_id!, label: p!.label } }));
    return sendOk(reply, items, ctx.meta({ as_of: ctx.nowIso(), completeness: "complete" }));
  });
}
