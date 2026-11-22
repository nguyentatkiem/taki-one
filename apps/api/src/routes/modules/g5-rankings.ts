/**
 * S33 Theo dõi thứ hạng và biến động: track theo keyword/engine/locale/geo/device/top_n/provider.
 * Phân biệt found / outside_top_n / error / not_checked (rankStatus); lỗi provider KHÔNG phải rớt hạng (T083),
 * ngoài top N khác thiếu dữ liệu (T084). Biến động chỉ tính khi cả hai lần quan sát đều found.
 * Vị trí trung bình GSC hiển thị riêng, không so trực tiếp với rank SERP một địa điểm (T085).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { newId, rankStatus, type RankStatus } from "@taki/domain";
import type { Ctx } from "../../context";
import { iso, pageOf, sendOk, ymd } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { siteFromQuery } from "../../lib/scope";
import { PERIOD } from "../../lib/metrics";
import { siteRef } from "./g5-common";

interface TrackRow { id: string; site_id: string; keyword_id: string; keyword: string; intent: string | null; kw_locale: string; engine: string; locale: string; geo: string; device: string; top_n: number; frequency: string; provider: string; status: string; created_at: Date }
interface ObsRow { id: string; track_id: string; observed_on: string; position: number | null; url: string | null; serp_features: string[]; status: string; error: string | null; provider: string; captured_at: Date }

function classify(o: ObsRow | undefined, topN: number) {
  if (!o) return { status: "not_checked" as RankStatus, label: "Chưa kiểm tra" };
  // Trạng thái lưu từ provider được ưu tiên; rankStatus quy chuẩn nhãn và trường hợp thiếu
  const r = rankStatus({ position: o.position, top_n: topN, error: o.status === "error" ? o.error ?? "lỗi không rõ" : null, checked: o.status !== "not_checked" });
  return r;
}

function obsView(o: ObsRow | undefined, topN: number) {
  if (!o) return null;
  const c = classify(o, topN);
  return { id: o.id, observed_on: ymd(o.observed_on), position: c.status === "found" ? o.position : null, status: c.status, label: c.status === "error" ? "Lỗi provider" : c.status === "outside_top_n" ? `Ngoài top ${topN}` : c.status === "not_checked" ? "Chưa kiểm tra" : c.label, error: o.error, url: o.url, serp_features: o.serp_features ?? [], provider: o.provider, captured_at: iso(o.captured_at) };
}

/** Biến động = vị trí kỳ trước - vị trí hiện tại (dương = cải thiện); chỉ khi cả hai found. */
export function rankChange(cur: ReturnType<typeof obsView>, prev: ReturnType<typeof obsView>) {
  if (!cur || !prev) return { value: null, direction: "not_comparable" as const, reason_null: "Chưa đủ hai lần quan sát" };
  if (cur.status === "error" || prev.status === "error") return { value: null, direction: "not_comparable" as const, reason_null: "Một lần quan sát lỗi provider: không tính là rớt hạng" };
  if (cur.status === "not_checked" || prev.status === "not_checked") return { value: null, direction: "not_comparable" as const, reason_null: "Có lần chưa kiểm tra: thiếu dữ liệu, không phải rớt hạng" };
  if (cur.status === "outside_top_n" && prev.status === "outside_top_n") return { value: null, direction: "not_comparable" as const, reason_null: "Cả hai lần đều ngoài top N" };
  if (cur.status === "outside_top_n" || prev.status === "outside_top_n") return { value: null, direction: cur.status === "outside_top_n" ? ("left_top_n" as const) : ("entered_top_n" as const), reason_null: cur.status === "outside_top_n" ? "Rời khỏi top N đã quan sát: không quy thành số hạng" : "Mới vào top N: không có vị trí kỳ trước" };
  const v = (prev.position as number) - (cur.position as number);
  return { value: v, direction: v > 0 ? ("improved" as const) : v < 0 ? ("declined" as const) : ("unchanged" as const), reason_null: null };
}

async function gscPositions(ctx: Ctx, siteId: string, texts: string[]) {
  if (!texts.length) return new Map<string, { position: number | null; impressions: number }>();
  const rows = await ctx.q<{ query: string; pos: number | null; imp: number }>(
    "SELECT lower(query) AS query, CASE WHEN sum(impressions) > 0 THEN sum(position_sum) / sum(impressions) ELSE NULL END::float AS pos, sum(impressions)::int AS imp FROM gsc_facts WHERE site_id = $1 AND aggregation_type = 'query' AND lower(query) = ANY($2) AND date BETWEEN $3 AND $4 GROUP BY lower(query)",
    [siteId, texts.map((x) => x.toLowerCase()), PERIOD.start, PERIOD.end]
  );
  return new Map(rows.map((r) => [r.query, { position: r.pos === null ? null : Math.round(r.pos * 10) / 10, impressions: r.imp }]));
}

const TRACK_SQL = "SELECT t.id, t.site_id, t.keyword_id, k.text AS keyword, k.intent, k.locale AS kw_locale, t.engine, t.locale, t.geo, t.device, t.top_n, t.frequency, t.provider, t.status, t.created_at FROM rank_tracks t JOIN keywords k ON k.id = t.keyword_id WHERE t.project_id = $1 AND t.site_id = $2";

export async function register(app: FastifyInstance) {
  app.get("/api/v1/rank-tracks", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("rank.read");
    const p = ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const qy = req.query as { engine?: string; geo?: string; device?: string; status?: string; cursor?: string; limit?: string };
    const tracks = await ctx.q<TrackRow>(`${TRACK_SQL} ORDER BY k.text, t.geo, t.device`, [p.id, site.id]);
    const ids = tracks.map((t) => t.id);
    const obs = ids.length ? await ctx.q<ObsRow>("SELECT id, track_id, observed_on::text, position, url, serp_features, status, error, provider, captured_at FROM rank_observations WHERE track_id = ANY($1) ORDER BY observed_on DESC, captured_at DESC", [ids]) : [];
    const gsc = await gscPositions(ctx, site.id, tracks.map((t) => t.keyword));
    const all = tracks.map((t) => {
      const list = obs.filter((o) => o.track_id === t.id);
      const cur = obsView(list[0], t.top_n);
      const prev = obsView(list[1], t.top_n);
      const g = gsc.get(t.keyword.toLowerCase());
      return {
        id: t.id, keyword_id: t.keyword_id, keyword: t.keyword, intent: t.intent, engine: t.engine, locale: t.locale, geo: t.geo, device: t.device, top_n: t.top_n, frequency: t.frequency, provider: t.provider, status: t.status,
        scope_label: `${t.engine === "google" ? "Google" : t.engine} · ${t.geo} · ${t.device === "mobile" ? "Mobile" : "Desktop"} · ${t.locale}`,
        current: cur, previous: prev, change: rankChange(cur, prev),
        gsc_avg_position: g ? { value: g.position, impressions: g.impressions, period: `${PERIOD.start}..${PERIOD.end}`, source: "GSC query (aggregate, mọi vị trí và thiết bị)" } : { value: null, impressions: 0, period: `${PERIOD.start}..${PERIOD.end}`, source: "GSC", reason_null: "Không có hàng query trong GSC cho từ khoá này (có thể bị ẩn danh)" },
        created_at: iso(t.created_at)
      };
    });
    const filtered = all.filter((r) => (!qy.engine || r.engine === qy.engine) && (!qy.geo || r.geo === qy.geo) && (!qy.device || r.device === qy.device) && (!qy.status || r.current?.status === qy.status || (qy.status === "not_checked" && !r.current)));
    const filters = { engine: qy.engine ?? null, geo: qy.geo ?? null, device: qy.device ?? null, status: qy.status ?? null };
    const page = pageOf(filtered, qy.cursor, qy.limit ? Number(qy.limit) : 50, `${p.id}:${site.id}:${JSON.stringify(filters)}`);
    const count = (f: (r: (typeof all)[number]) => boolean) => filtered.filter(f).length;
    const tracked = new Set(tracks.map((t) => t.keyword_id));
    const options = await ctx.q<{ id: string; text: string; locale: string }>("SELECT id, text, locale FROM keywords WHERE project_id = $1 AND site_id = $2 AND status <> 'excluded' ORDER BY text LIMIT 200", [p.id, site.id]);
    const dataThrough = obs.filter((o) => o.status !== "not_checked").reduce<string | null>((a, o) => (!a || o.observed_on > a ? o.observed_on : a), null);
    const latestCapture = obs.reduce<Date | null>((a, o) => (!a || new Date(o.captured_at) > a ? new Date(o.captured_at) : a), null);
    const warnings: string[] = [];
    const errs = count((r) => r.current?.status === "error");
    if (errs) warnings.push(`${errs} từ khoá lỗi provider ở lần gần nhất: hiển thị "Lỗi provider", không tính là rớt hạng`);
    return sendOk(reply, {
      site: siteRef(site),
      summary: {
        tracked: filtered.length,
        improved: count((r) => r.change.direction === "improved"),
        declined: count((r) => r.change.direction === "declined"),
        unchanged: count((r) => r.change.direction === "unchanged"),
        outside_top_n: count((r) => r.current?.status === "outside_top_n"),
        errors: errs,
        not_checked: count((r) => !r.current || r.current.status === "not_checked"),
        not_comparable: count((r) => r.change.value === null),
        definition: "Biến động chỉ tính khi hai lần quan sát liên tiếp đều tìm thấy URL; lỗi/ngoài top N/chưa kiểm tra không quy thành số"
      },
      items: page.items,
      filter_options: { engines: [...new Set(all.map((r) => r.engine))], geos: [...new Set(all.map((r) => r.geo))], devices: [...new Set(all.map((r) => r.device))] },
      keyword_options: options.map((k) => ({ ...k, tracked: tracked.has(k.id) })),
      source: { provider: [...new Set(tracks.map((t) => t.provider))].join(", ") || null, captured_at: iso(latestCapture), timezone: ctx.tenant.timezone },
      gsc_note: "Vị trí trung bình GSC là trung bình có trọng số impressions trên mọi vị trí, thiết bị và địa điểm; không phải thứ hạng cố định và không so trực tiếp với SERP snapshot một địa điểm"
    }, ctx.meta({ site_id: site.id, data_through: dataThrough, freshness: dataThrough ? "fresh" : "unknown", completeness: errs ? "partial" : "complete", definition_version: "rank_v1", warnings }), { page: page.page });
  });

  app.get("/api/v1/rank-observations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("rank.read");
    const p = ctx.requireProject();
    const trackId = (req.query as { track_id?: string }).track_id;
    if (!trackId) throw new DomainError("VALIDATION_FAILED", "Thiếu track_id", { fieldErrors: { track_id: "Bắt buộc" } });
    const t = (await ctx.q<TrackRow>("SELECT t.id, t.site_id, t.keyword_id, k.text AS keyword, k.intent, k.locale AS kw_locale, t.engine, t.locale, t.geo, t.device, t.top_n, t.frequency, t.provider, t.status, t.created_at FROM rank_tracks t JOIN keywords k ON k.id = t.keyword_id WHERE t.id = $1 AND t.project_id = $2", [trackId, p.id]))[0];
    if (!t) throw new DomainError("NOT_FOUND");
    const site = await ctx.site(t.site_id);
    const obs = await ctx.q<ObsRow>("SELECT id, track_id, observed_on::text, position, url, serp_features, status, error, provider, captured_at FROM rank_observations WHERE track_id = $1 ORDER BY observed_on, captured_at", [t.id]);
    const items = obs.map((o) => obsView(o, t.top_n)!);
    const gaps: string[] = [];
    for (let i = 1; i < items.length; i++) {
      const d = (Date.parse(items[i].observed_on!) - Date.parse(items[i - 1].observed_on!)) / 86_400_000;
      if (t.frequency === "weekly" && d > 7) gaps.push(`Thiếu quan sát giữa ${items[i - 1].observed_on} và ${items[i].observed_on}`);
    }
    return sendOk(reply, {
      track: { id: t.id, keyword: t.keyword, engine: t.engine, locale: t.locale, geo: t.geo, device: t.device, top_n: t.top_n, frequency: t.frequency, provider: t.provider },
      items,
      gaps,
      chart_note: "Trục vị trí đảo ngược (số nhỏ là tốt hơn). Điểm lỗi, ngoài top N hoặc chưa kiểm tra không được nối đường"
    }, ctx.meta({ site_id: site.id, data_through: items.filter((x) => x.status !== "not_checked").at(-1)?.observed_on ?? null, freshness: "fresh", completeness: items.some((x) => x.status === "error") ? "partial" : "complete", definition_version: "rank_v1" }));
  });

  /** Thêm theo dõi: chọn keyword + geo + device; trùng scope → trả bộ theo dõi đã có (dedupe). */
  app.post("/api/v1/rank-tracks", async (req, reply) =>
    withIdempotency(req, reply, "POST /rank-tracks", async () => {
      const ctx = req.ctx;
      ctx.require("rank.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({
        keyword_id: z.string().min(1),
        geo: z.string().trim().min(2).max(80),
        device: z.enum(["mobile", "desktop"]),
        engine: z.enum(["google", "bing"]).optional(),
        top_n: z.union([z.literal(10), z.literal(20), z.literal(50), z.literal(100)]).optional(),
        frequency: z.enum(["daily", "weekly"]).optional()
      }).parse(req.body ?? {});
      const kw = (await ctx.q<{ id: string; site_id: string; locale: string; text: string; project_id: string }>("SELECT id, site_id, locale, text, project_id FROM keywords WHERE id = $1", [body.keyword_id]))[0];
      if (!kw || kw.project_id !== p.id) throw new DomainError("NOT_FOUND", "Từ khoá không thuộc dự án");
      const site = await ctx.site(kw.site_id);
      const engine = body.engine ?? "google";
      const existing = (await ctx.q<{ id: string }>("SELECT id FROM rank_tracks WHERE keyword_id = $1 AND engine = $2 AND locale = $3 AND geo = $4 AND device = $5", [kw.id, engine, kw.locale, body.geo, body.device]))[0];
      if (existing) return { status: 200, body: { data: { id: existing.id, deduplicated: true, note: "Đã có bộ theo dõi cùng từ khoá, công cụ, locale, địa điểm và thiết bị" }, meta: ctx.meta({ site_id: site.id }) } };
      const provider = (await ctx.q<{ label: string }>("SELECT label FROM connections WHERE project_id = $1 AND provider = 'serp_provider' AND status = 'connected' LIMIT 1", [p.id]))[0]?.label ?? "serp_provider (mock)";
      const id = newId("rt");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO rank_tracks (id, tenant_id, project_id, site_id, keyword_id, engine, locale, geo, device, top_n, frequency, provider, status, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'active',$13)", [id, ctx.tenant.id, p.id, site.id, kw.id, engine, kw.locale, body.geo, body.device, body.top_n ?? 100, body.frequency ?? "weekly", provider, ctx.nowIso()]);
        await q.query("INSERT INTO rank_observations (id, tenant_id, track_id, observed_on, position, url, serp_features, status, error, provider, captured_at) VALUES ($1,$2,$3,$4,NULL,NULL,ARRAY[]::text[],'not_checked',NULL,$5,$6)", [newId("ro"), ctx.tenant.id, id, ctx.nowIso().slice(0, 10), provider, ctx.nowIso()]);
        await ctx.audit(q, { action: "rank.track_create", object_type: "rank_track", object_id: id, summary: `Theo dõi "${kw.text}" · ${engine} · ${body.geo} · ${body.device} · top ${body.top_n ?? 100}` });
      });
      return { status: 201, body: { data: { id, deduplicated: false, status: "not_checked", note: "Lần kiểm tra đầu chạy theo lịch của provider; chưa có vị trí (không phải hạng 100)" }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );
}
