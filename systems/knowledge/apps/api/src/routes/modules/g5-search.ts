/**
 * G5 · M25/M34 Tìm kiếm có phân quyền (đặc tả mục 10; AC02, AC15).
 * Lọc tenant + ACL + phân loại + cổng phục vụ TRƯỚC khi đọc nội dung (lib/serving.servingChunks). Kết quả, trích đoạn, facet, tổng số và
 * gợi ý đều chỉ tính trên tài liệu người xem đọc được; tài liệu bị cấm không lộ tiêu đề, số lượng hay snippet.
 * Chỉ bản HIỆN HÀNH theo con trỏ được tìm thấy (bản hẹn ngày mai chưa xuất hiện, AC15); bản hiện hành chưa có chỉ mục hiện "AI chưa sẵn sàng".
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DOC_TYPE, REVIEW_STATE } from "@taki/contracts";
import { fold, newId, reviewState, snippet } from "@taki/domain";
import { pageOf, sendOk } from "../../http";
import { visibleDocuments } from "../../lib/access";
import { lite, membersLite } from "../../lib/common";
import { principalRef, retrieve, sha } from "../../lib/g5-engine";
import type { ServerDeps } from "../../server";

const zSearch = z.strictObject({
  query: z.string().trim().min(1, "Nhập từ khoá").max(300),
  mode: z.enum(["hybrid", "keyword"]).optional(),
  filters: z
    .strictObject({
      document_type: z.array(z.string().max(30)).max(10).optional(),
      states: z.array(z.enum(["current", "review_due", "overdue", "not_due", "unknown"])).max(5).optional(),
      collection_ids: z.array(z.string().max(80)).max(20).optional(),
      org_unit_ids: z.array(z.string().max(80)).max(20).optional(),
      owner_ids: z.array(z.string().max(80)).max(20).optional(),
      review_due_before: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      effective_from_after: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
    })
    .default({}),
  cursor: z.string().max(400).nullable().optional(),
  limit: z.number().int().min(1).max(50).optional()
});

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.post("/api/v1/search", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("search.use");
    const body = zSearch.parse(req.body ?? {});
    const mode = body.mode ?? "hybrid";
    const f = body.filters ?? {};
    const r = await retrieve(ctx, { question: body.query, purpose: "search", principals: [ctx.principal], mode, scope: { collection_ids: f.collection_ids } });
    const window = Number(ctx.setting("review_window_days", 14));
    const today = ctx.today();
    // Một kết quả cho mỗi tài liệu: đoạn điểm cao nhất + các mục khác cùng khớp
    const groups = new Map<string, typeof r.scored>();
    for (const c of r.scored) groups.set(c.document_id, [...(groups.get(c.document_id) ?? []), c]);
    const orgs = new Map((await ctx.q<{ id: string; name: string }>("SELECT id, name FROM org_units")).map((o) => [o.id, o.name]));
    const qf = fold(body.query);
    let matched = [...groups.entries()].map(([docId, cs]) => {
      const best = cs[0];
      const doc = r.docs.get(docId)!;
      const sn = snippet(best.text, body.query);
      const rs = reviewState(doc.review_due_at, today, window);
      const kw = cs.reduce((n, c) => n + c.keyword_hits, 0);
      const sem = cs.reduce((n, c) => n + c.semantic_hits, 0);
      return {
        document_id: docId, code: best.code, title: best.title, doc_type: best.doc_type, doc_type_label: DOC_TYPE[best.doc_type] ?? best.doc_type, classification: best.classification,
        version_id: best.version_id, version_label: best.version_label, effective_from: best.effective_from, anchor_id: best.anchor_id, section: best.section_path, section_title: best.section_title,
        excerpt: sn.text, highlights: sn.highlights, score: best.score, keyword_hits: kw, semantic_hits: sem, match: kw > 0 && sem > 0 ? "both" : sem > 0 ? "semantic" : "keyword",
        content_state: "current", review_state: rs, review_label: REVIEW_STATE[rs]?.label ?? rs, review_due_at: doc.review_due_at, org_unit_id: doc.org_unit_id, org_name: doc.org_unit_id ? orgs.get(doc.org_unit_id) ?? null : null,
        owner_member_id: doc.owner_member_id, applies_to: doc.applies_to, ai_ready: true,
        more_sections: cs.slice(1, 4).map((c) => ({ anchor_id: c.anchor_id, section: c.section_path, section_title: c.section_title }))
      };
    });
    // Bản hiện hành chưa có chỉ mục: chỉ khớp theo mã/tiêu đề (không đọc nội dung bản cũ), gắn "AI chưa sẵn sàng"
    const notReady = r.not_ready.filter((n) => qf.split(" ").some((w) => w.length > 1 && fold(`${n.code} ${n.title}`).includes(w)));
    // Facet + tổng số: CHỈ trên kết quả trong quyền, trước bộ lọc (để người xem thu hẹp)
    const facet = (key: (x: (typeof matched)[number]) => string | null, label: (k: string) => string) => {
      const m = new Map<string, number>();
      for (const x of matched) {
        const k = key(x);
        if (k) m.set(k, (m.get(k) ?? 0) + 1);
      }
      return [...m.entries()].map(([k, count]) => ({ key: k, label: label(k), count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    };
    const ownerMap = await membersLite(ctx, matched.map((m) => m.owner_member_id));
    const facets = {
      doc_type: facet((x) => x.doc_type, (k) => DOC_TYPE[k] ?? k),
      org_unit: facet((x) => x.org_unit_id, (k) => orgs.get(k) ?? k),
      review_state: facet((x) => x.review_state, (k) => REVIEW_STATE[k]?.label ?? k),
      owner: facet((x) => x.owner_member_id, (k) => ownerMap.get(k)?.display_name ?? "Chưa xác định")
    };
    if (f.document_type?.length) matched = matched.filter((x) => f.document_type!.includes(x.doc_type));
    if (f.org_unit_ids?.length) matched = matched.filter((x) => f.org_unit_ids!.includes(x.org_unit_id ?? ""));
    if (f.owner_ids?.length) matched = matched.filter((x) => f.owner_ids!.includes(x.owner_member_id ?? ""));
    if (f.states?.length) matched = matched.filter((x) => f.states!.some((s) => (s === "current" ? true : s === "review_due" ? x.review_state === "due" || x.review_state === "overdue" : x.review_state === s)));
    if (f.review_due_before) matched = matched.filter((x) => x.review_due_at && x.review_due_at.slice(0, 10) <= f.review_due_before!);
    if (f.effective_from_after) matched = matched.filter((x) => x.effective_from && x.effective_from.slice(0, 10) >= f.effective_from_after!);
    matched.sort((a, b) => b.score - a.score || a.code.localeCompare(b.code));
    const scopeKey = sha(JSON.stringify([ctx.member.id, fold(body.query), f, mode]));
    const { items, page } = pageOf(matched, body.cursor ?? undefined, body.limit ?? 20, scopeKey, 50);
    // Dấu vết truy hồi: chỉ hash truy vấn + version nguồn trả về
    await ctx.q("INSERT INTO retrieval_traces (id, tenant_id, principal, agent_id, policy_epoch, query_ref, purpose, source_versions, denied_count, result_count, created_at) VALUES ($1,$2,$3,NULL,$4,$5,'search',$6,$7,$8,$9)", [newId("rtr"), ctx.tenant.id, principalRef([ctx.principal]), r.epoch, sha(fold(body.query)), [...new Set(items.map((i) => i.version_id))], r.denied_documents, matched.length, ctx.nowIso()]);
    return sendOk(
      reply,
      {
        query: body.query,
        mode,
        mode_note: mode === "hybrid" ? "Từ khoá + ngữ nghĩa mô phỏng (mở rộng từ đồng nghĩa, chưa dùng embedding)" : "Chỉ từ khoá (có dấu hoặc không dấu)",
        results: items.map((i) => ({ ...i, owner: lite(ownerMap, i.owner_member_id) })),
        not_ready: notReady.map((n) => ({ ...n, label: "AI chưa sẵn sàng: bản hiện hành chưa có chỉ mục, chưa tìm được trong nội dung" })),
        facets,
        total: matched.length,
        total_note: "Tổng số chỉ tính tài liệu trong phạm vi bạn được xem",
        next_cursor: page.next_cursor
      },
      ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }),
      { page }
    );
  });

  /** Gợi ý cùng quyền: mã/tiêu đề tài liệu hiện hành người xem đọc được + tên mục đang phục vụ. */
  app.get("/api/v1/search/suggest", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("search.use");
    const { q } = z.object({ q: z.string().trim().max(100).default("") }).parse(req.query ?? {});
    const fq = fold(q);
    if (fq.length < 2) return sendOk(reply, { suggestions: [] }, ctx.meta());
    const docs = (await visibleDocuments(ctx, { where: "d.lifecycle = 'active' AND d.current_version_id IS NOT NULL AND d.serving_blocked_reason IS NULL" })).filter((d) => fold(`${d.code} ${d.title} ${d.labels.join(" ")}`).includes(fq));
    const r = await retrieve(ctx, { question: q, purpose: "search", principals: [ctx.principal], mode: "keyword" });
    const sections = r.scored.filter((c) => fold(c.section_title ?? "").includes(fq)).slice(0, 5);
    return sendOk(reply, {
      suggestions: [
        ...docs.slice(0, 6).map((d) => ({ kind: "document", document_id: d.id, code: d.code, label: `${d.code} · ${d.title}` })),
        ...sections.map((c) => ({ kind: "section", document_id: c.document_id, code: c.code, anchor_id: c.anchor_id, label: `${c.code} ${c.section_path} · ${c.section_title ?? ""}`.trim() }))
      ]
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });
}
