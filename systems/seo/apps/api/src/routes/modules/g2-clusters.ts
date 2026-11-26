/**
 * S09 Phân cụm và ý định tìm kiếm. Danh sách cụm có intent, confidence, lý do, primary URL, phiên bản, SERP overlap
 * tính từ snapshot, cảnh báo trộn intent mua + hướng dẫn kèm gợi ý tách (T039), tài liệu bị ảnh hưởng (brief,
 * nội dung, URL). Xem trước phân cụm lưu preview_hash từ version các từ khoá + cụm; commit tính lại hash từ dữ liệu
 * hiện tại, lệch → PREVIEW_STALE (T040). Tách/gộp bắt buộc lý do, ghi phiên bản mapping để hoàn tác.
 * Nhiều URL của site cùng xuất hiện cho một truy vấn chỉ là ứng viên review, không tự gộp/xoá (T041).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { clusterPreviewHash, keywordIdentity, mixedIntent, newId, volumeLabel } from "@taki/domain";
import type { Ctx, SiteInfo } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, siteFromQuery } from "../../lib/scope";
import { applyMapping, snapClusters, type ClusterSnap, type MappingUpdate } from "./g2-mapping";
import { INTENTS, urlInSite, userNames, type Intent } from "./g2-shared";

const METHOD = "serp_overlap+intent";
const STOP = new Set(["là", "gì", "cho", "của", "và", "có", "những", "các", "cách", "the", "a", "an", "for", "what", "is", "how", "to", "of", "in", "trong"]);
const tokens = (s: string) => new Set(keywordIdentity(s, "x").normalized_text.split(" ").filter((w) => w && !STOP.has(w)));
const jaccard = (a: Set<string>, b: Set<string>) => {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n / (a.size + b.size - n);
};
type Group = "buy" | "learn" | "nav" | "mixed";
const groupOf = (intent: string | null): Group => (intent === "commercial" || intent === "transactional" ? "buy" : intent === "informational" ? "learn" : intent === "navigational" ? "nav" : "mixed");

interface ClusterRow { id: string; site_id: string; locale: string; name: string; intent: string; cluster_version: number; method: string; confidence: string; reason: string; primary_url: string | null; mixed_intent: boolean; decision_owner: string | null; status: string; created_at: Date; version: number }
interface MemberRow { cluster_id: string; keyword_id: string; text: string; intent: string | null; volume_point: number | null; volume_low: number | null; volume_high: number | null; mapped_url: string | null; version: number; current_position: number | null; locale: string }

async function affectedDocs(ctx: Ctx, clusterIds: string[]) {
  if (!clusterIds.length) return [] as { type: "brief" | "content" | "url"; id: string; title: string; state: string; cluster_id: string }[];
  const briefs = await ctx.q<{ id: string; title: string; status: string; cluster_id: string }>("SELECT id, title, status, cluster_id FROM briefs WHERE cluster_id = ANY($1)", [clusterIds]);
  const contents = await ctx.q<{ id: string; title: string; state: string; cluster_id: string }>("SELECT id, title, state, cluster_id FROM content_items WHERE cluster_id = ANY($1)", [clusterIds]);
  const urls = await ctx.q<{ id: string; normalized_url: string; index_state: string; primary_cluster_id: string }>("SELECT id, normalized_url, index_state, primary_cluster_id FROM site_urls WHERE primary_cluster_id = ANY($1)", [clusterIds]);
  return [
    ...briefs.map((b) => ({ type: "brief" as const, id: b.id, title: b.title, state: b.status, cluster_id: b.cluster_id })),
    ...contents.map((c) => ({ type: "content" as const, id: c.id, title: c.title, state: c.state, cluster_id: c.cluster_id })),
    ...urls.map((u) => ({ type: "url" as const, id: u.id, title: u.normalized_url, state: u.index_state, cluster_id: u.primary_cluster_id }))
  ];
}

/** Snapshot SERP mới nhất (status ok) theo từ khoá; ưu tiên mobile. */
async function latestSerpByKeyword(ctx: Ctx, siteId: string) {
  const rows = await ctx.q<{ id: string; keyword_id: string | null; query: string; device: string; captured_at: Date; status: string }>("SELECT id, keyword_id, query, device, captured_at, status FROM serp_snapshots WHERE site_id = $1 ORDER BY captured_at DESC, id", [siteId]);
  const results = rows.length ? await ctx.q<{ snapshot_id: string; url: string; rank: number; is_own: boolean; rank_type: string }>("SELECT snapshot_id, url, rank, is_own, rank_type FROM serp_results WHERE snapshot_id = ANY($1) ORDER BY rank", [rows.map((r) => r.id)]) : [];
  return { rows, results };
}

export async function registerClusters(app: FastifyInstance) {
  app.get("/api/v1/clusters", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("keyword.read");
    const p = ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const qs = z.object({ locale: z.string().max(10).optional(), status: z.enum(["active", "all"]).optional(), q: z.string().max(120).optional(), sort: z.enum(["size", "volume", "name", "confidence", ""]).optional() }).parse(req.query ?? {});
    const locales = (await ctx.q<{ locale: string }>("SELECT DISTINCT locale FROM keywords WHERE project_id = $1 AND site_id = $2 ORDER BY locale", [p.id, site.id])).map((r) => r.locale);
    const locale = qs.locale || site.default_locale;
    const clusters = await ctx.q<ClusterRow>(
      `SELECT id, site_id, locale, name, intent, cluster_version, method, confidence, reason, primary_url, mixed_intent, decision_owner, status, created_at, version FROM keyword_clusters
       WHERE project_id = $1 AND site_id = $2 AND locale = $3 AND ($4::text = 'all' OR status = 'active') ORDER BY name`,
      [p.id, site.id, locale, qs.status ?? "active"]
    );
    const members = clusters.length
      ? await ctx.q<MemberRow>(
          "SELECT m.cluster_id, k.id AS keyword_id, k.text, k.intent, k.volume_point, k.volume_low, k.volume_high, k.mapped_url, k.version, k.current_position::float AS current_position, k.locale FROM cluster_members m JOIN keywords k ON k.id = m.keyword_id WHERE m.cluster_id = ANY($1) ORDER BY k.volume_point DESC NULLS LAST, k.text",
          [clusters.map((c) => c.id)]
        )
      : [];
    const { rows: snaps, results } = await latestSerpByKeyword(ctx, site.id);
    const urlsOfKeyword = (kid: string): Set<string> | null => {
      const s = snaps.filter((x) => x.keyword_id === kid && x.status === "ok").sort((a, b) => (a.device === b.device ? 0 : a.device === "mobile" ? -1 : 1))[0];
      if (!s) return null;
      return new Set(results.filter((r) => r.snapshot_id === s.id && r.rank_type === "organic").slice(0, 10).map((r) => r.url));
    };
    const affected = await affectedDocs(ctx, clusters.map((c) => c.id));
    const names = await userNames(ctx, clusters.map((c) => c.decision_owner));
    const needle = qs.q ? keywordIdentity(qs.q, "x").normalized_text : "";
    let views = clusters.map((c) => {
      const ms = members.filter((m) => m.cluster_id === c.id);
      const mix = mixedIntent(ms.map((m) => ({ intent: m.intent ?? "mixed" })));
      const sets = ms.map((m) => ({ id: m.keyword_id, urls: urlsOfKeyword(m.keyword_id) })).filter((x): x is { id: string; urls: Set<string> } => x.urls !== null);
      let overlap: number | null = null;
      let pairs = 0;
      if (sets.length >= 2) {
        let sum = 0;
        for (let i = 0; i < sets.length; i++) for (let j = i + 1; j < sets.length; j++) {
          const a = sets[i].urls, b = sets[j].urls;
          let n = 0;
          for (const u of a) if (b.has(u)) n++;
          sum += n / Math.max(1, Math.min(a.size, b.size));
          pairs++;
        }
        overlap = Math.round((sum / pairs) * 1000) / 1000;
      }
      const vols = ms.map((m) => m.volume_point).filter((v): v is number => v !== null);
      return {
        id: c.id, name: c.name, locale: c.locale, intent: c.intent, status: c.status, cluster_version: Number(c.cluster_version), version: Number(c.version), method: c.method,
        confidence: c.confidence, reason: c.reason, primary_url: c.primary_url, decision_owner_name: c.decision_owner ? names[c.decision_owner] ?? c.decision_owner : null, created_at: iso(c.created_at),
        mixed_intent: c.mixed_intent || mix.mixed,
        intent_distribution: mix.distribution,
        members: ms.map((m) => ({ id: m.keyword_id, text: m.text, intent: m.intent, volume_point: m.volume_point, volume_label: volumeLabel(m.volume_point === null && m.volume_low === null ? null : { point: m.volume_point, low: m.volume_low, high: m.volume_high }), mapped_url: m.mapped_url, version: Number(m.version), current_position: m.current_position })),
        keyword_count: ms.length,
        total_volume: vols.reduce((a, b) => a + b, 0),
        volume_na_count: ms.length - vols.length,
        serp_overlap: { value: overlap, pairs, keywords_with_snapshot: sets.length, reason: overlap === null ? "Chưa đủ snapshot SERP (cần từ 2 từ khoá có snapshot hợp lệ)" : null, definition: "Trung bình tỷ lệ URL organic trùng trong top 10 giữa từng cặp từ khoá (snapshot mới nhất, ưu tiên mobile)" },
        split_suggestion: mix.mixed || c.mixed_intent ? {
          buy: ms.filter((m) => groupOf(m.intent) === "buy").map((m) => m.keyword_id),
          learn: ms.filter((m) => groupOf(m.intent) === "learn").map((m) => m.keyword_id),
          undecided: ms.filter((m) => groupOf(m.intent) === "mixed" || groupOf(m.intent) === "nav").map((m) => m.keyword_id),
          message: "Cụm trộn intent mua/so sánh và hướng dẫn: URL thương mại và bài hướng dẫn có thể cần tách. Không gộp chỉ vì trùng từ."
        } : null,
        affected: affected.filter((a) => a.cluster_id === c.id)
      };
    });
    if (needle) views = views.filter((v) => keywordIdentity(v.name, "x").normalized_text.includes(needle) || v.members.some((m) => keywordIdentity(m.text, "x").normalized_text.includes(needle)));
    const sort = qs.sort || "size";
    views.sort((a, b) => sort === "name" ? a.name.localeCompare(b.name, "vi") : sort === "volume" ? b.total_volume - a.total_volume : sort === "confidence" ? ["high", "medium", "low"].indexOf(a.confidence) - ["high", "medium", "low"].indexOf(b.confidence) : b.keyword_count - a.keyword_count || b.total_volume - a.total_volume);

    // T041: nhiều URL của site cho cùng truy vấn → chỉ là ứng viên review
    const siteUrls = await ctx.q<{ normalized_url: string; page_type: string; primary_cluster_id: string | null }>("SELECT normalized_url, page_type, primary_cluster_id FROM site_urls WHERE site_id = $1", [site.id]);
    const seenQ = new Set<string>();
    const candidates: unknown[] = [];
    for (const s of snaps.filter((x) => x.status === "ok")) {
      const key = `${s.query}|${s.device}`;
      if (seenQ.has(key)) continue;
      seenQ.add(key);
      const ownRes = results.filter((r) => r.snapshot_id === s.id && r.is_own);
      const urls = [...new Map(ownRes.map((r) => [r.url, r])).values()];
      if (urls.length < 2) continue;
      const withType = urls.map((r) => {
        const su = siteUrls.find((u) => u.normalized_url === r.url);
        const page_type = su?.page_type ?? null;
        return { url: r.url, rank: r.rank, page_type, intent_hint: page_type === "landing" ? "commercial" : page_type === "article" ? "informational" : null, primary_cluster_id: su?.primary_cluster_id ?? null };
      });
      candidates.push({ query: s.query, keyword_id: s.keyword_id, snapshot_id: s.id, device: s.device, captured_at: iso(s.captured_at), urls: withType, intents_differ: new Set(withType.map((u) => u.intent_hint)).size > 1, action: "review", auto_action: null, note: "Nhiều URL cùng xuất hiện cho một truy vấn chưa đủ kết luận gây hại. Chỉ là ứng viên review: không tự gộp, không tự xoá." });
    }
    const unclustered = await ctx.q<{ id: string; text: string; intent: string | null; volume_point: number | null; version: number; status: string }>("SELECT id, text, intent, volume_point, version, status FROM keywords WHERE project_id = $1 AND site_id = $2 AND locale = $3 AND cluster_id IS NULL AND status <> 'excluded' ORDER BY volume_point DESC NULLS LAST, text", [p.id, site.id, locale]);
    const history = await ctx.q<{ id: string; operation: string; reason: string; actor_id: string; created_at: Date; affected_cluster_ids: string[]; rolled_back_at: Date | null; rollback_of: string | null }>("SELECT id, operation, reason, actor_id, created_at, affected_cluster_ids, rolled_back_at, rollback_of FROM cluster_mapping_versions WHERE project_id = $1 AND site_id = $2 ORDER BY created_at DESC, id DESC LIMIT 20", [p.id, site.id]);
    const hn = await userNames(ctx, history.map((h) => h.actor_id));
    return sendOk(reply, {
      locale,
      locales,
      clusters: views,
      review_candidates: candidates,
      unclustered: unclustered.map((u) => ({ ...u, version: Number(u.version), volume_label: volumeLabel(u.volume_point === null ? null : { point: u.volume_point, low: null, high: null }) })),
      history: history.map((h) => ({ ...h, actor_name: hn[h.actor_id] ?? h.actor_id, created_at: iso(h.created_at), rolled_back_at: iso(h.rolled_back_at) })),
      rule: "Không gộp chỉ vì trùng từ; URL thương mại và hướng dẫn có thể cần tách."
    }, ctx.meta({ site_id: site.id, freshness: "unknown", completeness: "partial", definition_version: "clusters_v1", warnings: snaps.some((s) => s.status !== "ok") ? ["Một số snapshot SERP lỗi: SERP overlap chỉ tính trên snapshot hợp lệ"] : [] }));
  });

  // ---------- Xem trước phân cụm ----------
  const zPreview = z.strictObject({
    site_id: z.string().min(1),
    locale: z.string().min(2).max(10),
    keyword_ids: z.array(z.string().min(1)).max(2000).optional(),
    min_jaccard: z.number().min(0.1).max(0.9).optional()
  });

  interface ProposalCluster { key: string; existing_id: string | null; source_cluster_id: string | null; action: "keep" | "update" | "split_keep" | "split_new" | "new"; name: string; intent: string; keyword_ids: string[]; reason: string; confidence: "high" | "medium" | "low" }

  async function computeInput(ctx: Ctx, site: SiteInfo, locale: string, keywordIds: string[] | undefined, minJ: number) {
    const p = ctx.requireProject();
    const kws = await ctx.q<{ id: string; text: string; intent: string | null; volume_point: number | null; version: number; cluster_id: string | null; status: string }>(
      "SELECT id, text, intent, volume_point, version, cluster_id, status FROM keywords WHERE project_id = $1 AND site_id = $2 AND locale = $3 AND status <> 'excluded' ORDER BY volume_point DESC NULLS LAST, id",
      [p.id, site.id, locale]
    );
    const chosen = keywordIds?.length ? kws.filter((k) => keywordIds.includes(k.id)) : kws;
    if (keywordIds?.length && chosen.length !== new Set(keywordIds).size) throw new DomainError("VALIDATION_FAILED", "Có từ khoá ngoài website/locale đang chọn hoặc đã loại (T037: không phân cụm khác locale)", { fieldErrors: { keyword_ids: "Ngoài phạm vi" } });
    const clusters = await ctx.q<{ id: string; name: string; intent: string; version: number; confidence: string }>("SELECT id, name, intent, version, confidence FROM keyword_clusters WHERE project_id = $1 AND site_id = $2 AND locale = $3 AND status = 'active' ORDER BY id", [p.id, site.id, locale]);
    const mem = clusters.length ? await ctx.q<{ cluster_id: string; keyword_id: string }>("SELECT cluster_id, keyword_id FROM cluster_members WHERE cluster_id = ANY($1)", [clusters.map((c) => c.id)]) : [];
    const input = { keyword_ids: chosen.map((k) => k.id), keyword_versions: Object.fromEntries(chosen.map((k) => [k.id, Number(k.version)])), method: METHOD, params: { site_id: site.id, locale, min_jaccard: minJ, cluster_versions: Object.fromEntries(clusters.map((c) => [c.id, Number(c.version)])) } };
    return { kws: chosen, clusters, mem, input };
  }

  function propose(kws: { id: string; text: string; intent: string | null; volume_point: number | null; cluster_id: string | null }[], clusters: { id: string; name: string; intent: string; confidence: string }[], mem: { cluster_id: string; keyword_id: string }[], minJ: number): ProposalCluster[] {
    const inSet = new Set(kws.map((k) => k.id));
    const kOf = new Map(kws.map((k) => [k.id, k]));
    const out: ProposalCluster[] = [];
    let n = 0;
    const clustered = new Set<string>();
    for (const c of clusters) {
      const ms = mem.filter((m) => m.cluster_id === c.id && inSet.has(m.keyword_id)).map((m) => kOf.get(m.keyword_id)!);
      ms.forEach((m) => clustered.add(m.id));
      const buy = ms.filter((m) => groupOf(m.intent) === "buy" || groupOf(m.intent) === "mixed");
      const learn = ms.filter((m) => groupOf(m.intent) === "learn");
      const nav = ms.filter((m) => groupOf(m.intent) === "nav");
      if (buy.length && learn.length) {
        const keep: Group = c.intent === "informational" ? "learn" : c.intent === "commercial" || c.intent === "transactional" ? "buy" : buy.length >= learn.length ? "buy" : "learn";
        const keepMembers = [...(keep === "buy" ? buy : learn), ...nav];
        const other = keep === "buy" ? learn : buy;
        const buyIntent = buy.some((m) => m.intent === "transactional") && !buy.some((m) => m.intent === "commercial") ? "transactional" : "commercial";
        out.push({ key: c.id, existing_id: c.id, source_cluster_id: null, action: "split_keep", name: c.name, intent: keep === "buy" ? buyIntent : "informational", keyword_ids: keepMembers.map((m) => m.id), reason: "Tách intent mua/so sánh khỏi intent hướng dẫn: SERP và trang đích khác nhau", confidence: "medium" });
        out.push({ key: `new_${++n}`, existing_id: null, source_cluster_id: c.id, action: "split_new", name: `${c.name} · ${keep === "buy" ? "hướng dẫn" : "mua và so sánh"}`, intent: keep === "buy" ? "informational" : buyIntent, keyword_ids: other.map((m) => m.id), reason: `Tách từ cụm '${c.name}' do trộn intent`, confidence: "medium" });
      } else {
        out.push({ key: c.id, existing_id: c.id, source_cluster_id: null, action: "keep", name: c.name, intent: c.intent, keyword_ids: ms.map((m) => m.id), reason: "Giữ nguyên", confidence: (c.confidence as "high" | "medium" | "low") ?? "medium" });
      }
    }
    const loose = kws.filter((k) => !clustered.has(k.id));
    for (const u of loose) {
      const tu = tokens(u.text);
      let best: { entry: ProposalCluster; score: number } | null = null;
      for (const e of out) {
        if (!e.keyword_ids.length) continue;
        const ge = groupOf(e.intent), gu = groupOf(u.intent);
        if (!(ge === gu || gu === "mixed" || ge === "mixed")) continue;
        const te = new Set(e.keyword_ids.flatMap((id) => [...tokens(kOf.get(id)!.text)]));
        const s = jaccard(tu, te);
        if (!best || s > best.score) best = { entry: e, score: s };
      }
      if (best && best.score >= minJ) {
        best.entry.keyword_ids.push(u.id);
        if (best.entry.action === "keep") { best.entry.action = "update"; best.entry.reason = "Bổ sung từ khoá tương đồng cùng nhóm intent"; }
      } else {
        out.push({ key: `new_${++n}`, existing_id: null, source_cluster_id: null, action: "new", name: u.text, intent: u.intent ?? "informational", keyword_ids: [u.id], reason: best ? `Tương đồng cao nhất ${Math.round(best.score * 100)}% dưới ngưỡng ${Math.round(minJ * 100)}%: tạo cụm mới, không gộp chỉ vì trùng từ` : "Không có cụm cùng nhóm intent: tạo cụm mới", confidence: "low" });
      }
    }
    return out;
  }

  app.post("/api/v1/clusters/preview", async (req, reply) =>
    withIdempotency(req, reply, "POST /clusters/preview", async () => {
      const ctx = req.ctx;
      ctx.require("keyword.manage");
      const p = ctx.requireProject();
      const body = zPreview.parse(req.body ?? {});
      const site = await ctx.site(body.site_id);
      const minJ = body.min_jaccard ?? 0.34;
      const { kws, clusters, mem, input } = await computeInput(ctx, site, body.locale, body.keyword_ids, minJ);
      if (!kws.length) throw new DomainError("VALIDATION_FAILED", "Không có từ khoá nào trong website/locale này để phân cụm");
      const proposal = propose(kws, clusters, mem, minJ);
      const hash = clusterPreviewHash(input);
      const kOf = new Map(kws.map((k) => [k.id, k]));
      const curCluster = new Map<string, string | null>();
      for (const k of kws) curCluster.set(k.id, mem.find((m) => m.keyword_id === k.id)?.cluster_id ?? null);
      const moves = proposal.flatMap((e) => e.keyword_ids.filter((id) => (curCluster.get(id) ?? null) !== (e.existing_id ?? "__new__")).map((id) => ({ keyword_id: id, text: kOf.get(id)!.text, intent: kOf.get(id)!.intent, from_cluster_id: curCluster.get(id) ?? null, from_cluster_name: clusters.find((c) => c.id === curCluster.get(id))?.name ?? null, to_key: e.key, to_name: e.name })));
      const changedExisting = [...new Set(proposal.filter((e) => e.action !== "keep").map((e) => e.existing_id ?? e.source_cluster_id).filter((x): x is string => Boolean(x)))];
      const affected = await affectedDocs(ctx, changedExisting);
      const id = newId("cpv");
      const proposalDoc = { clusters: proposal, moves, changes: proposal.filter((e) => e.action !== "keep").length, affected };
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO cluster_previews (id, tenant_id, project_id, site_id, preview_hash, input, proposal, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [id, ctx.tenant.id, p.id, site.id, hash, JSON.stringify(input), JSON.stringify(proposalDoc), ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "cluster.preview", object_type: "cluster_preview", object_id: id, summary: `Xem trước phân cụm ${kws.length} từ khoá (${body.locale}): ${proposalDoc.changes} cụm thay đổi, ${moves.length} từ khoá di chuyển` });
      });
      return { status: 201, body: { data: { preview_id: id, preview_hash: hash, locale: body.locale, input_summary: { keywords: kws.length, clusters: clusters.length, method: METHOD, min_jaccard: minJ }, ...proposalDoc, note: "Commit chỉ dùng được khi từ khoá và cụm chưa đổi so với lúc xem trước" }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  app.post("/api/v1/clusters/commit", async (req, reply) =>
    withIdempotency(req, reply, "POST /clusters/commit", async () => {
      const ctx = req.ctx;
      ctx.require("keyword.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({ preview_id: z.string().min(1), preview_hash: z.string().min(10), reason: z.string().trim().min(5).max(500) }).parse(req.body ?? {});
      const pv = (await ctx.q<{ id: string; site_id: string; preview_hash: string; input: { keyword_ids: string[]; keyword_versions: Record<string, number>; method: string; params: { site_id: string; locale: string; min_jaccard: number; cluster_versions: Record<string, number> } }; proposal: { clusters: ProposalCluster[]; changes: number }; committed_at: Date | null }>("SELECT id, site_id, preview_hash, input, proposal, committed_at FROM cluster_previews WHERE id = $1 AND project_id = $2", [body.preview_id, p.id]))[0];
      if (!pv) throw new DomainError("NOT_FOUND");
      if (pv.committed_at) throw new DomainError("CONFLICT", "Bản xem trước này đã được commit");
      if (body.preview_hash !== pv.preview_hash) throw new DomainError("PREVIEW_STALE", "preview_hash không khớp bản xem trước đã lưu; xem trước lại", { context: { expected: pv.preview_hash } });
      const site = await ctx.site(pv.site_id);
      const kwNow = await ctx.q<{ id: string; version: number; status: string; locale: string }>("SELECT id, version, status, locale FROM keywords WHERE id = ANY($1)", [pv.input.keyword_ids]);
      const clNow = await ctx.q<{ id: string; version: number; status: string }>("SELECT id, version, status FROM keyword_clusters WHERE project_id = $1 AND site_id = $2 AND locale = $3 AND status = 'active' ORDER BY id", [p.id, site.id, pv.input.params.locale]);
      const current = {
        keyword_ids: pv.input.keyword_ids,
        keyword_versions: Object.fromEntries(pv.input.keyword_ids.map((id) => { const k = kwNow.find((x) => x.id === id); return [id, k && k.status !== "excluded" ? Number(k.version) : -1]; })),
        method: pv.input.method,
        params: { ...pv.input.params, cluster_versions: Object.fromEntries(clNow.map((c) => [c.id, Number(c.version)])) }
      };
      const nowHash = clusterPreviewHash(current);
      if (nowHash !== pv.preview_hash) {
        const changedKw = pv.input.keyword_ids.filter((id) => current.keyword_versions[id] !== pv.input.keyword_versions[id]);
        const changedCl = [...new Set([...Object.keys(pv.input.params.cluster_versions), ...Object.keys(current.params.cluster_versions)])].filter((id) => pv.input.params.cluster_versions[id] !== current.params.cluster_versions[id]);
        throw new DomainError("PREVIEW_STALE", `Dữ liệu đầu vào đã đổi sau khi xem trước (${changedKw.length} từ khoá, ${changedCl.length} cụm). Cần xem trước lại.`, { context: { preview_hash: pv.preview_hash, current_hash: nowHash, changed_keyword_ids: changedKw, changed_cluster_ids: changedCl } });
      }
      const changes = pv.proposal.clusters.filter((e) => e.action !== "keep");
      if (!changes.length) throw new DomainError("CONFLICT", "Bản xem trước không có thay đổi nào để commit");
      const updates: MappingUpdate[] = changes.map((e) => e.existing_id ? { id: e.existing_id, intent: e.intent, members: e.keyword_ids } : { create: { name: e.name, intent: e.intent, primary_url: null, confidence: e.confidence, reason: e.reason }, members: e.keyword_ids });
      const out = await ctx.tx(async (q) => {
        const r = await applyMapping(ctx, q, { project_id: p.id, site_id: site.id, locale: pv.input.params.locale, operation: "commit", reason: body.reason, preview_id: pv.id, updates, summary: `Commit phân cụm từ bản xem trước ${pv.id}: ${changes.length} cụm thay đổi` });
        await q.query("UPDATE cluster_previews SET committed_at = $2 WHERE id = $1", [pv.id, ctx.nowIso()]);
        return r;
      });
      return { status: 200, body: { data: { preview_id: pv.id, mapping_version_id: out.mapping_version_id, created_cluster_ids: out.created_cluster_ids, clusters: out.after }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  // ---------- Sửa thuộc tính cụm / duyệt mapping URL ----------
  app.patch("/api/v1/clusters/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /clusters/:id", async () => {
      const ctx = req.ctx;
      ctx.require("keyword.manage");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({
        expected_version: z.number().int().min(1),
        name: z.string().trim().min(2).max(160).optional(),
        intent: z.enum(INTENTS as [Intent, ...Intent[]]).optional(),
        primary_url: z.string().url().max(500).nullable().optional(),
        confidence: z.enum(["high", "medium", "low"]).optional(),
        reason: z.string().trim().min(3).max(500).optional()
      }).parse(req.body ?? {});
      const c = (await ctx.q<ClusterRow>("SELECT * FROM keyword_clusters WHERE id = $1 AND project_id = $2", [id, p.id]))[0];
      if (!c) throw new DomainError("NOT_FOUND");
      assertVersion(c.version, body.expected_version, "Cụm");
      const site = await ctx.site(c.site_id);
      if (body.primary_url && !urlInSite(site, body.primary_url)) throw new DomainError("VALIDATION_FAILED", "URL chính phải thuộc website đã xác minh", { fieldErrors: { primary_url: "URL ngoài phạm vi website" } });
      await ctx.tx(async (q) => {
        await q.query(
          "UPDATE keyword_clusters SET name = COALESCE($2, name), intent = COALESCE($3, intent), primary_url = CASE WHEN $4::boolean THEN $5 ELSE primary_url END, confidence = COALESCE($6, confidence), reason = COALESCE($7, reason), decision_owner = $8, version = version + 1 WHERE id = $1",
          [id, body.name ?? null, body.intent ?? null, body.primary_url !== undefined, body.primary_url ?? null, body.confidence ?? null, body.reason ?? null, ctx.user.id]
        );
        await ctx.audit(q, { action: "cluster.update", object_type: "keyword_cluster", object_id: id, summary: `Cập nhật cụm '${c.name}'${body.primary_url !== undefined ? `; URL chính: ${body.primary_url ?? "bỏ trống"}` : ""}`, before: { name: c.name, intent: c.intent, primary_url: c.primary_url, confidence: c.confidence }, after: body });
      });
      const [snap] = await ctx.tx((q) => snapClusters(q, [id]));
      return { status: 200, body: { data: snap, meta: ctx.meta({ site_id: c.site_id }) } };
    }, { required: true })
  );

  // ---------- Tách cụm ----------
  app.post("/api/v1/clusters/:id/split", async (req, reply) =>
    withIdempotency(req, reply, "POST /clusters/:id/split", async () => {
      const ctx = req.ctx;
      ctx.require("keyword.manage");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({
        expected_version: z.number().int().min(1),
        keyword_ids: z.array(z.string().min(1)).min(1).max(500),
        new_name: z.string().trim().min(2).max(160),
        new_intent: z.enum(INTENTS as [Intent, ...Intent[]]),
        new_primary_url: z.string().url().max(500).nullable().optional(),
        keep_intent: z.enum(INTENTS as [Intent, ...Intent[]]).optional(),
        reason: z.string().trim().min(5).max(500)
      }).parse(req.body ?? {});
      const c = (await ctx.q<ClusterRow>("SELECT * FROM keyword_clusters WHERE id = $1 AND project_id = $2", [id, p.id]))[0];
      if (!c) throw new DomainError("NOT_FOUND");
      if (c.status !== "active") throw new DomainError("CONFLICT", "Cụm không còn hoạt động");
      assertVersion(c.version, body.expected_version, "Cụm");
      const site = await ctx.site(c.site_id);
      if (body.new_primary_url && !urlInSite(site, body.new_primary_url)) throw new DomainError("VALIDATION_FAILED", "URL chính phải thuộc website đã xác minh", { fieldErrors: { new_primary_url: "URL ngoài phạm vi website" } });
      const members = (await ctx.q<{ keyword_id: string }>("SELECT keyword_id FROM cluster_members WHERE cluster_id = $1", [id])).map((m) => m.keyword_id);
      const moving = [...new Set(body.keyword_ids)];
      if (moving.some((k) => !members.includes(k))) throw new DomainError("VALIDATION_FAILED", "Chỉ tách được từ khoá đang thuộc cụm", { fieldErrors: { keyword_ids: "Có từ khoá không thuộc cụm" } });
      if (moving.length >= members.length) throw new DomainError("VALIDATION_FAILED", "Phải giữ lại ít nhất một từ khoá trong cụm gốc", { fieldErrors: { keyword_ids: "Không tách toàn bộ" } });
      const affected = await affectedDocs(ctx, [id]);
      const out = await ctx.tx((q) => applyMapping(ctx, q, {
        project_id: p.id, site_id: c.site_id, locale: c.locale, operation: "split", reason: body.reason,
        updates: [
          { id, intent: body.keep_intent, members: members.filter((m) => !moving.includes(m)) },
          { create: { name: body.new_name, intent: body.new_intent, primary_url: body.new_primary_url ?? null, confidence: "medium", reason: `Tách từ '${c.name}': ${body.reason}` }, members: moving }
        ],
        summary: `Tách ${moving.length} từ khoá khỏi cụm '${c.name}' thành '${body.new_name}'`
      }));
      return { status: 201, body: { data: { mapping_version_id: out.mapping_version_id, new_cluster_id: out.created_cluster_ids[0], clusters: out.after, affected, note: affected.length ? "Có brief/nội dung/URL gắn với cụm gốc: rà lại mapping URL và brief" : null }, meta: ctx.meta({ site_id: c.site_id }) } };
    }, { required: true })
  );

  // ---------- Gộp cụm ----------
  app.post("/api/v1/clusters/merge", async (req, reply) =>
    withIdempotency(req, reply, "POST /clusters/merge", async () => {
      const ctx = req.ctx;
      ctx.require("keyword.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({
        target_id: z.string().min(1),
        source_ids: z.array(z.string().min(1)).min(1).max(20),
        expected_versions: z.record(z.string(), z.number().int().min(1)),
        reason: z.string().trim().min(5).max(500),
        allow_mixed_intent: z.boolean().optional(),
        acknowledge_affected: z.boolean().optional()
      }).parse(req.body ?? {});
      const ids = [...new Set([body.target_id, ...body.source_ids])];
      if (ids.length < 2) throw new DomainError("VALIDATION_FAILED", "Chọn ít nhất hai cụm khác nhau để gộp");
      const cs = await ctx.q<ClusterRow>("SELECT * FROM keyword_clusters WHERE id = ANY($1) AND project_id = $2", [ids, p.id]);
      if (cs.length !== ids.length) throw new DomainError("NOT_FOUND");
      for (const c of cs) {
        if (c.status !== "active") throw new DomainError("CONFLICT", `Cụm '${c.name}' không còn hoạt động`);
        assertVersion(c.version, body.expected_versions[c.id], `Cụm '${c.name}'`);
      }
      const target = cs.find((c) => c.id === body.target_id)!;
      if (cs.some((c) => c.site_id !== target.site_id || c.locale !== target.locale)) throw new DomainError("VALIDATION_FAILED", "Chỉ gộp cụm cùng website và locale (T037)");
      const mem = await ctx.q<{ cluster_id: string; keyword_id: string; intent: string | null }>("SELECT m.cluster_id, m.keyword_id, k.intent FROM cluster_members m JOIN keywords k ON k.id = m.keyword_id WHERE m.cluster_id = ANY($1)", [ids]);
      const mix = mixedIntent(mem.map((m) => ({ intent: m.intent ?? "mixed" })));
      if (mix.mixed && !body.allow_mixed_intent) throw new DomainError("CONFLICT", "Gộp sẽ tạo cụm trộn intent mua/so sánh và hướng dẫn. Không gộp chỉ vì trùng từ; nếu vẫn gộp, xác nhận allow_mixed_intent kèm lý do.", { context: { intent_distribution: mix.distribution } });
      const affected = await affectedDocs(ctx, ids);
      if (affected.length && !body.acknowledge_affected) throw new DomainError("CONFLICT", `Gộp ảnh hưởng ${affected.length} tài liệu (brief, nội dung, URL). Xem danh sách rồi xác nhận.`, { context: { affected } });
      const out = await ctx.tx((q) => applyMapping(ctx, q, {
        project_id: p.id, site_id: target.site_id, locale: target.locale, operation: "merge", reason: body.reason,
        updates: [
          { id: target.id, members: [...new Set(mem.map((m) => m.keyword_id))] },
          ...body.source_ids.filter((s) => s !== target.id).map((s) => ({ id: s, status: "merged" as const, members: [] }))
        ],
        summary: `Gộp ${body.source_ids.length} cụm vào '${target.name}'`
      }));
      return { status: 200, body: { data: { mapping_version_id: out.mapping_version_id, clusters: out.after, affected }, meta: ctx.meta({ site_id: target.site_id }) } };
    }, { required: true })
  );

  // ---------- Hoàn tác mapping theo phiên bản ----------
  app.post("/api/v1/cluster-mappings/:id/rollback", async (req, reply) =>
    withIdempotency(req, reply, "POST /cluster-mappings/:id/rollback", async () => {
      const ctx = req.ctx;
      ctx.require("keyword.manage");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({ reason: z.string().trim().min(5).max(500) }).parse(req.body ?? {});
      const v = (await ctx.q<{ id: string; site_id: string; operation: string; before_state: { clusters: ClusterSnap[]; keywords: { id: string; cluster_id: string | null }[] }; after_state: { clusters: ClusterSnap[]; keywords: { id: string; cluster_id: string | null }[]; created_cluster_ids: string[] }; rolled_back_at: Date | null }>("SELECT id, site_id, operation, before_state, after_state, rolled_back_at FROM cluster_mapping_versions WHERE id = $1 AND project_id = $2", [id, p.id]))[0];
      if (!v) throw new DomainError("NOT_FOUND");
      if (v.rolled_back_at) throw new DomainError("CONFLICT", "Phiên bản mapping này đã được hoàn tác");
      const site = await ctx.site(v.site_id);
      const out = await ctx.tx(async (q) => {
        const cur = await snapClusters(q, v.after_state.clusters.map((c) => c.id));
        const changed = v.after_state.clusters.filter((c) => cur.find((x) => x.id === c.id)?.version !== c.version).map((c) => c.id);
        const kws = v.after_state.keywords.length ? (await q.query<{ id: string; cluster_id: string | null }>("SELECT id, cluster_id FROM keywords WHERE id = ANY($1)", [v.after_state.keywords.map((k) => k.id)])).rows : [];
        const kwChanged = v.after_state.keywords.filter((k) => (kws.find((x) => x.id === k.id)?.cluster_id ?? null) !== k.cluster_id).map((k) => k.id);
        if (changed.length || kwChanged.length) throw new DomainError("VERSION_CONFLICT", "Mapping đã thay đổi sau phiên bản này; hoàn tác các phiên bản mới hơn trước", { context: { changed_cluster_ids: changed, changed_keyword_ids: kwChanged } });
        const locale = (await q.query<{ locale: string }>("SELECT locale FROM keyword_clusters WHERE id = $1", [v.after_state.clusters[0]?.id])).rows[0]?.locale ?? site.default_locale;
        const updates: MappingUpdate[] = v.after_state.clusters.map((c) => {
          const b = v.before_state.clusters.find((x) => x.id === c.id);
          if (!b) return { id: c.id, status: "archived" as const, members: [] };
          return { id: c.id, name: b.name, intent: b.intent, status: b.status as MappingUpdate["status"], primary_url: b.primary_url, members: b.members };
        });
        const r = await applyMapping(ctx, q, { project_id: p.id, site_id: site.id, locale, operation: "rollback", reason: body.reason, rollback_of: v.id, updates, summary: `Hoàn tác mapping ${v.operation} (${v.id})` });
        await q.query("UPDATE cluster_mapping_versions SET rolled_back_at = $2, rolled_back_by = $3 WHERE id = $1", [v.id, ctx.nowIso(), ctx.user.id]);
        return r;
      });
      return { status: 200, body: { data: { mapping_version_id: out.mapping_version_id, rolled_back: v.id, clusters: out.after }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );
}
