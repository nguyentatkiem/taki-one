/**
 * Nhóm C: S09 Quản lý chiến dịch, S10 Chi tiết hiệu quả, S11 Phễu và doanh thu.
 * Tiêu chí riêng từng màn + T17, T18, T19, T20, T22, T34/T42, T59, T65.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PLATFORM_HIERARCHY } from "@taki/contracts";
import { hashPayload } from "@taki/domain/hash";
import { createTestApp, type Agent, type TestApp } from "./testkit";

const T1 = "tn_taki_demo";
let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => t?.close());

/** Đăng nhập một lần cho mỗi người dùng trên mỗi app test (tránh giới hạn tần suất đăng nhập). */
const sessions = new WeakMap<TestApp, Map<string, Agent>>();
async function as(app: TestApp, email: string, tenantId?: string): Promise<Agent> {
  const m = sessions.get(app) ?? new Map<string, Agent>();
  sessions.set(app, m);
  const k = `${email}|${tenantId ?? ""}`;
  if (!m.has(k)) m.set(k, await app.login(email, tenantId));
  return m.get(k)!;
}

async function allPages(get: (url: string) => Promise<any>, base: string): Promise<any[]> {
  const out: any[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 50; i++) {
    const r = await get(`${base}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    expect(r.statusCode).toBe(200);
    const b = r.json();
    out.push(...b.data.items);
    cursor = b.page.next_cursor;
    if (!cursor) break;
  }
  return out;
}

describe("S09 Quản lý chiến dịch: bảng và tổng", () => {
  it("13 chiến dịch tháng 11 khớp fixture: chi 120 triệu, 1000 lead đạt, 100 khách mới", async () => {
    const a = await as(t, "minhanh@example.com");
    const r = await a.get("/api/v1/campaigns?period=2026-11&limit=50");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.items).toHaveLength(13);
    expect(d.totals.rows).toBe(13);
    expect(d.totals.spend_minor).toBe("120000000");
    expect(d.totals.qualified_leads).toBe(1000);
    expect(d.totals.new_customers).toBe(100);
    expect(d.totals.cost_per_qualified_lead_minor).toBe("120000");
    expect(d.totals.cpa_minor).toBe("1200000");
    const hn = d.items.find((i: any) => i.id === "cmp_meta_hn_lead");
    expect(hn.spend_minor).toBe("26000000");
    expect(hn.qualified_leads).toBe(240);
    expect(hn.new_customers).toBe(22);
    expect(hn.daily_budget_minor).toBe("2000000");
    expect(hn.owner.kind).toBe("rule");
    expect(hn.capabilities.pause_entity.state).toBe("supported");
    expect(hn.revenue_internal_minor).toBe("132000000");
    const generic = d.items.find((i: any) => i.id === "cmp_gg_search_generic");
    expect(generic.owner.kind).toBe("native");
    // Mặc định sort chi tiêu giảm dần
    expect(d.items[0].id).toBe("cmp_meta_hn_lead");
    expect(r.json().meta.snapshot_id).toBeTruthy();
  });

  it("T17 CTR tổng = tổng click liên kết / tổng hiển thị, không lấy trung bình các hàng", async () => {
    const a = await as(t, "minhanh@example.com");
    const d = (await a.get("/api/v1/campaigns?period=2026-11&provider=meta&limit=50")).json().data;
    const clicks = d.items.reduce((s: number, i: any) => s + i.link_clicks, 0);
    const impr = d.items.reduce((s: number, i: any) => s + i.impressions, 0);
    expect(d.totals.link_clicks).toBe(clicks);
    expect(d.totals.impressions).toBe(impr);
    expect(d.totals.ctr).toBeCloseTo(clicks / impr, 12);
    const avg = d.items.reduce((s: number, i: any) => s + i.ctr, 0) / d.items.length;
    expect(Math.abs(avg - d.totals.ctr)).toBeGreaterThan(1e-6);
    for (const i of d.items) expect(i.ctr).toBeCloseTo(i.link_clicks / i.impressions, 12);
  });

  it("T18 0 khách mới: CPA N/A có lý do, chi tiêu và 0 kết quả vẫn hiển thị; thiếu ngày đánh dấu một phần", async () => {
    const a = await as(t, "minhanh@example.com");
    const d = (await a.get("/api/v1/campaigns?period=2026-11&q=AI%20Marketing")).json().data;
    expect(d.items).toHaveLength(1);
    const c = d.items[0];
    expect(c.id).toBe("cmp_gg_acad_search");
    expect(c.new_customers).toBe(0);
    expect(c.cpa_minor).toBeNull();
    expect(c.cpa_na_reason).toContain("0 khách mới");
    expect(c.spend_minor).toBe("5000000");
    expect(c.data.partial).toBe(true);
    expect(c.data.missing_days).toBe(1);
    // Token hết hạn: số liệu dừng từ 24/11, không thay ngày thiếu bằng 0
    const v = (await a.get("/api/v1/campaigns?period=2026-11&q=Spark")).json().data.items[0];
    expect(v.data.last_day).toBe("2026-11-24");
    expect(v.data.missing_days).toBe(5);
    expect(v.capabilities.read_insights.state).toBe("unknown");
  });

  it("bộ lọc nền tảng không làm đổi tổng ngoài phạm vi lọc; tổng chỉ tính trong phạm vi lọc", async () => {
    const a = await as(t, "minhanh@example.com");
    const all = (await a.get("/api/v1/campaigns?period=2026-11&limit=50")).json().data;
    const meta = (await a.get("/api/v1/campaigns?period=2026-11&provider=meta&limit=50")).json().data;
    const tt = (await a.get("/api/v1/campaigns?period=2026-11&provider=tiktok&limit=50")).json().data;
    expect(meta.items.every((i: any) => i.provider === "meta")).toBe(true);
    expect(meta.totals.spend_minor).toBe("60000000");
    expect(tt.totals.spend_minor).toBe("30000000");
    expect(meta.totals.new_customers).toBe(50);
    expect(meta.totals.qualified_leads).toBe(500);
    // Tổng theo nền tảng (thẻ phía trên) giữ nguyên khi đổi bộ lọc
    expect(meta.by_provider).toEqual(all.by_provider);
    expect(tt.by_provider).toEqual(all.by_provider);
    expect(all.by_provider.map((p: any) => p.spend_minor)).toEqual(["60000000", "30000000", "30000000"]);
    // Số liệu từng hàng không đổi theo bộ lọc
    for (const m of meta.items) expect(all.items.find((x: any) => x.id === m.id)).toEqual(m);
  });

  it("bộ lọc ngoài allowlist bị từ chối; sort ngoài allowlist quay về mặc định", async () => {
    const a = await as(t, "minhanh@example.com");
    expect((await a.get("/api/v1/campaigns?provider=bing")).statusCode).toBe(422);
    expect((await a.get("/api/v1/campaigns?status=deleted")).statusCode).toBe(422);
    const r = await a.get("/api/v1/campaigns?period=2026-11&sort=password;drop");
    expect(r.statusCode).toBe(200);
    expect(r.json().data.sort).toEqual({ key: "spend_minor", dir: "desc" });
    const owner = (await a.get("/api/v1/campaigns?period=2026-11&owner=native")).json().data;
    expect(owner.items.map((i: any) => i.id)).toEqual(["cmp_gg_search_generic"]);
  });

  it("T65 phân trang cursor + sort: không trùng, không bỏ hàng (kể cả khi giá trị sort bằng nhau)", async () => {
    const a = await as(t, "minhanh@example.com");
    const full = (await a.get("/api/v1/campaigns?period=2026-11&sort=qualified_leads&limit=50")).json().data.items.map((i: any) => i.id);
    const paged = (await allPages((u) => a.get(u), "/api/v1/campaigns?period=2026-11&sort=qualified_leads&limit=4")).map((i: any) => i.id);
    expect(paged).toEqual(full);
    expect(new Set(paged).size).toBe(13);
    const qls = (await a.get("/api/v1/campaigns?period=2026-11&sort=qualified_leads&limit=50")).json().data.items.map((i: any) => i.qualified_leads);
    expect([...qls].sort((x: number, y: number) => x - y)).toEqual(qls);
    const desc = (await allPages((u) => a.get(u), "/api/v1/campaigns?period=2026-11&sort=-cpa_minor&limit=5")).map((i: any) => i.cpa_minor);
    // N/A (null) luôn ở cuối
    expect(desc[desc.length - 1]).toBeNull();
  });

  it("phạm vi brand và tenant: mai không thấy Taki Academy; tenant B không xem được chiến dịch tenant A (T01); auditor không có quyền", async () => {
    const mai = await as(t, "mai@example.com");
    const d = (await mai.get("/api/v1/campaigns?period=2026-11&limit=50")).json().data;
    expect(d.items.find((i: any) => i.id === "cmp_gg_acad_search")).toBeUndefined();
    expect(d.totals.spend_minor).toBe("115000000");
    expect((await mai.get("/api/v1/campaigns/cmp_gg_acad_search")).statusCode).toBe(404);
    const b = await as(t, "lythanh@example.com");
    expect((await b.get("/api/v1/campaigns/cmp_meta_hn_lead")).statusCode).toBe(404);
    const bl = (await b.get("/api/v1/campaigns?period=2026-11")).json().data;
    expect(bl.items.every((i: any) => i.id.startsWith("cmp_b_"))).toBe(true);
    const aud = await as(t, "tuan@example.com");
    expect((await aud.get("/api/v1/campaigns")).statusCode).toBe(403);
  });
});

describe("S09 Chuẩn bị tạm dừng: chỉ tạo đề xuất, kiểm tra quyền từng target", () => {
  it("tạo đề xuất chờ duyệt cho target hợp lệ, loại target thiếu capability/khoá thử nghiệm/không tồn tại, không mutate nền tảng", async () => {
    const a = await as(t, "hoang@example.com");
    const plansBefore = (await t.db.tq(T1, "SELECT count(*)::int AS n FROM action_plans"))[0].n;
    const jobsBefore = (await t.db.system.query<{ n: number }>("SELECT count(*)::int AS n FROM jobs WHERE tenant_id = $1", [T1])).rows[0].n;
    const stateBefore = (await t.db.system.query("SELECT state FROM demo_platform_state WHERE external_id = 'meta-cmp-meta_hn_lead'")).rows[0].state;
    const body = { target_ids: ["cmp_meta_hn_lead", "cmp_meta_rmk_all", "cmp_tt_main_hook", "cmp_tt_video_spark", "cmp_gg_yt_video", "cmp_khong_ton_tai"], kind: "PAUSE_ENTITY", reason: "Rà soát cuối tháng trước khi tạm dừng" };
    const r = await a.post("/api/v1/campaigns/bulk-proposals", body, { "idempotency-key": "bulk-pause-0001" });
    expect(r.statusCode).toBe(207);
    const d = r.json().data;
    const by = Object.fromEntries(d.results.map((x: any) => [x.target_id, x]));
    expect(by.cmp_meta_hn_lead.ok).toBe(true);
    expect(by.cmp_gg_yt_video.ok).toBe(true);
    expect(by.cmp_meta_rmk_all.code).toBe("CAPABILITY_UNAVAILABLE");
    expect(by.cmp_tt_main_hook.code).toBe("EXPERIMENT_LOCKED");
    expect(by.cmp_tt_video_spark.code).toBe("CAPABILITY_UNAVAILABLE");
    expect(by.cmp_khong_ton_tai.code).toBe("NOT_FOUND");
    expect(d.created).toBe(2);
    expect(d.mutated_platform).toBe(false);
    expect(d.next).toBe("/recommendations?state=awaiting_approval");
    // Không có action plan, job hay thay đổi trạng thái nền tảng
    expect((await t.db.tq(T1, "SELECT count(*)::int AS n FROM action_plans"))[0].n).toBe(plansBefore);
    expect((await t.db.system.query<{ n: number }>("SELECT count(*)::int AS n FROM jobs WHERE tenant_id = $1", [T1])).rows[0].n).toBe(jobsBefore);
    expect((await t.db.system.query("SELECT state FROM demo_platform_state WHERE external_id = 'meta-cmp-meta_hn_lead'")).rows[0].state).toEqual(stateBefore);
    const [ent] = await t.db.tq(T1, "SELECT delivery_status FROM ad_entities WHERE id = 'cmp_meta_hn_lead'");
    expect(ent.delivery_status).toBe("active");
    // Đề xuất chờ duyệt có payload hash đúng quy ước
    const [rec] = await t.db.tq(T1, "SELECT * FROM recommendations WHERE id = $1", [by.cmp_meta_hn_lead.recommendation_id]);
    expect(rec.state).toBe("awaiting_approval");
    expect(rec.created_by).toBe("usr_hoang");
    expect(rec.payload_hash).toBe(hashPayload({ kind: "PAUSE_ENTITY", target_id: "cmp_meta_hn_lead", before: rec.before_json, after: rec.after_json, expected_config_version: rec.expected_config_version, evidence_snapshot_id: rec.evidence_snapshot_id, policy_version: rec.policy_version }));
    expect(rec.expected_config_version).toBe(17);
    expect(rec.policy_version).toBe(4);
    const aud = await t.db.tq(T1, "SELECT action FROM audit_events WHERE object_id = $1", [rec.id]);
    expect(aud.map((x: any) => x.action)).toContain("recommendation.created");
    // Gửi lại cùng khoá trả cùng kết quả; khoá mới thì target đã có đề xuất mở bị loại
    const r2 = await a.post("/api/v1/campaigns/bulk-proposals", body, { "idempotency-key": "bulk-pause-0001" });
    expect(r2.statusCode).toBe(207);
    expect(r2.headers["idempotent-replay"]).toBe("true");
    expect(r2.json().data.results).toEqual(d.results);
    const r3 = await a.post("/api/v1/campaigns/bulk-proposals", { ...body, target_ids: ["cmp_meta_hn_lead"] }, { "idempotency-key": "bulk-pause-0002" });
    expect(r3.json().data.results[0].code).toBe("CONFLICT");
    // Danh sách hiển thị đề xuất đang mở thay vì cho chọn lại
    const row = (await a.get("/api/v1/campaigns?period=2026-11&q=ABS%20HN%20Lead")).json().data.items[0];
    expect(row.pause.eligible).toBe(false);
    expect(row.pause.recommendation_id).toBe(by.cmp_meta_hn_lead.recommendation_id);
  });

  it("bulk pause cần quyền phạm vi từng target", async () => {
    const mai = await as(t, "mai@example.com");
    const r = await mai.post("/api/v1/campaigns/bulk-proposals", { target_ids: ["cmp_gg_acad_search", "cmp_meta_hcm_lead"], kind: "PAUSE_ENTITY", reason: "Thử phạm vi tài khoản" }, { "idempotency-key": "bulk-pause-mai-01" });
    expect(r.statusCode).toBe(207);
    const by = Object.fromEntries(r.json().data.results.map((x: any) => [x.target_id, x]));
    expect(by.cmp_gg_acad_search.ok).toBe(false);
    expect(by.cmp_gg_acad_search.code).toBe("TENANT_FORBIDDEN");
    expect(by.cmp_meta_hcm_lead.ok).toBe(true);
    // Tenant khác không chạm được target tenant A
    const b = await as(t, "lythanh@example.com");
    const rb = await b.post("/api/v1/campaigns/bulk-proposals", { target_ids: ["cmp_meta_hn_lead"], kind: "PAUSE_ENTITY", reason: "Thử chéo tenant" }, { "idempotency-key": "bulk-pause-b-0001" });
    expect(rb.statusCode).toBe(403);
  });

  it("thiếu quyền, thiếu Idempotency-Key hoặc lý do ngắn bị từ chối", async () => {
    const aud = await as(t, "tuan@example.com");
    expect((await aud.post("/api/v1/campaigns/bulk-proposals", { target_ids: ["cmp_meta_hn_lead"], kind: "PAUSE_ENTITY", reason: "Không có quyền" }, { "idempotency-key": "bulk-pause-aud-01" })).statusCode).toBe(403);
    const a = await as(t, "hoang@example.com");
    const noKey = await a.post("/api/v1/campaigns/bulk-proposals", { target_ids: ["cmp_meta_hn_rt"], kind: "PAUSE_ENTITY", reason: "Thiếu khoá chống lặp" });
    expect(noKey.statusCode).toBe(422);
    const short = await a.post("/api/v1/campaigns/bulk-proposals", { target_ids: ["cmp_meta_hn_rt"], kind: "PAUSE_ENTITY", reason: "ngắn" }, { "idempotency-key": "bulk-pause-short-1" });
    expect(short.statusCode).toBe(422);
    const kind = await a.post("/api/v1/campaigns/bulk-proposals", { target_ids: ["cmp_meta_hn_rt"], kind: "UPDATE_DAILY_BUDGET", reason: "Sai loại hành động" }, { "idempotency-key": "bulk-pause-kind-1" });
    expect(kind.statusCode).toBe(422);
  });

  it("đề xuất tạm dừng chỉ áp dụng sau khi người khác duyệt và gateway xác minh", async () => {
    const recId = (await t.db.tq(T1, "SELECT id FROM recommendations WHERE kind = 'PAUSE_ENTITY' AND target_id = 'cmp_gg_yt_video' AND state = 'awaiting_approval'"))[0].id;
    const self = await as(t, "hoang@example.com");
    const own = (await self.get(`/api/v1/recommendations/${recId}`)).json().data;
    expect(own.can_approve_reason).not.toBeNull();
    const m = await as(t, "minhanh@example.com");
    const d = (await m.get(`/api/v1/recommendations/${recId}`)).json().data;
    expect(d.can_approve_reason).toBeNull();
    const r = await m.post("/api/v1/approvals", { proposal_id: recId, decision: "approve", payload_hash: d.payload_hash }, { "idempotency-key": "approve-bulk-yt-01" });
    expect(r.statusCode).toBe(202);
    expect(r.json().data.state).toBe("QUEUED");
    await t.drain();
    const [e] = await t.db.tq(T1, "SELECT delivery_status FROM ad_entities WHERE id = 'cmp_gg_yt_video'");
    expect(e.delivery_status).toBe("paused");
    const row = (await m.get("/api/v1/campaigns?period=2026-11&q=YouTube")).json().data.items[0];
    expect(row.delivery_status).toBe("paused");
    expect(row.pause.eligible).toBe(false);
  });
});

describe("S10 Chi tiết hiệu quả", () => {
  it("hồ sơ ABS HN Lead: cấu trúc gốc Meta, ngân sách, phiên bản cấu hình, người điều khiển, capability, đề xuất mở", async () => {
    const a = await as(t, "minhanh@example.com");
    const r = await a.get("/api/v1/campaigns/cmp_meta_hn_lead");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.name).toBe("ABS HN Lead");
    expect(d.provider).toBe("meta");
    expect(d.hierarchy.map((h: any) => h.label)).toEqual(PLATFORM_HIERARCHY.meta);
    expect(d.hierarchy.map((h: any) => h.count)).toEqual([1, 1, 2, 4, 4]);
    expect(d.daily_budget_minor).toBe("2000000");
    expect(d.config_version).toBe(17);
    expect(d.owner.kind).toBe("rule");
    expect(d.capabilities.find((c: any) => c.key === "update_budget").state).toBe("supported");
    const rec = d.open_recommendations.find((x: any) => x.id === "rec_meta_budget");
    expect(rec.stale).toBe(false);
    expect(d.policy.version).toBe(4);
    expect(d.evidence_snapshot_id).toBeTruthy();
    expect(d.can.create_recommendation).toBeNull();
    expect(d.data_freshness.last_fact_date).toBe("2026-11-29");
    // Google giữ cấu trúc riêng
    const g = (await a.get("/api/v1/campaigns/cmp_gg_search_generic")).json().data;
    expect(g.hierarchy.map((h: any) => h.label)).toEqual(PLATFORM_HIERARCHY.google);
    expect(g.structure.keywords).toBe(9);
    // Tài khoản chỉ đọc: không có form ngân sách, có lý do
    const ro = (await a.get("/api/v1/campaigns/cmp_meta_rmk_all")).json().data;
    expect(ro.can.create_recommendation).toContain("không có quyền ghi");
  });

  it("hiệu quả: so sánh kỳ trước cùng độ dài và attribution, độ trưởng thành, nhóm và mẫu từ ad-level facts, chẩn đoán xác định", async () => {
    const a = await as(t, "minhanh@example.com");
    const r = await a.get("/api/v1/campaigns/cmp_meta_hn_lead/performance?period=2026-11&compare=prev");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    const k = Object.fromEntries(d.kpis.map((x: any) => [x.key, x]));
    expect(k.spend.value).toBe("26000000");
    expect(k.qualified_leads.value).toBe(240);
    expect(k.qualified_leads.previous).toBeNull();
    expect(k.qualified_leads.previous_na_reason).toContain("chưa có dữ liệu lead");
    expect(k.ctr_link.value).toBeCloseTo(k.link_clicks.value / Number(d.series.reduce((s: number, x: any) => s + (x.impressions ?? 0), 0)), 12);
    expect(d.compare.days).toBe(29);
    expect(d.compare.start).toBe("2026-10-03");
    expect(d.definitions.comparable).toBe(true);
    expect(d.series).toHaveLength(29);
    expect(d.maturity.immature_days).toContain("2026-11-27");
    expect(d.series.find((s: any) => s.date === "2026-11-28").mature).toBe(false);
    expect(d.ad_sets).toHaveLength(2);
    expect(d.ads).toHaveLength(4);
    const adSpend = d.ads.reduce((s: bigint, x: any) => s + BigInt(x.spend_minor), 0n);
    expect(adSpend.toString()).toBe("26000000");
    for (const ad of d.ads) {
      expect(ad.ctr).toBeCloseTo(ad.link_clicks / ad.impressions, 12);
      expect(ad.qualified_leads).toBeNull();
      expect(ad.qualified_na_reason).toBeTruthy();
      expect(ad.creative?.id).toBeTruthy();
    }
    const setSpend = d.ad_sets.reduce((s: bigint, x: any) => s + BigInt(x.spend_minor), 0n);
    expect(setSpend).toBe(adSpend);
    const g = d.diagnosis;
    expect(g.deterministic).toBe(true);
    expect(g.observed_facts.length).toBeGreaterThanOrEqual(4);
    expect(g.hypotheses.length).toBeGreaterThan(0);
    expect(g.hypotheses.every((h: any) => h.label === "Giả thuyết")).toBe(true);
    expect(g.evidence_refs.length).toBeGreaterThan(0);
    expect(g.missing_evidence.length).toBeGreaterThan(0);
    expect(g.confidence_reason).toContain("cỡ mẫu");
    expect(g.recommended_next_step.label).toBeTruthy();
    const again = (await a.get("/api/v1/campaigns/cmp_meta_hn_lead/performance?period=2026-11&compare=prev")).json().data.diagnosis;
    expect(again.observed_facts).toEqual(g.observed_facts);
    expect(again.hypotheses).toEqual(g.hypotheses);
    // Chiến dịch thiếu ngày: chuỗi để trống ngày thiếu thay vì 0
    const miss = (await a.get("/api/v1/campaigns/cmp_gg_acad_search/performance?period=2026-11")).json();
    expect(miss.data.data_quality.missing_days).toEqual(["2026-11-28"]);
    expect(miss.data.series.find((s: any) => s.date === "2026-11-28").spend_minor).toBeNull();
    expect(miss.meta.partial).toBe(true);
  });

  it("lịch sử thể hiện thay đổi human/native/system, action plans và audit", async () => {
    const a = await as(t, "minhanh@example.com");
    const d = (await a.get("/api/v1/campaigns/cmp_meta_hn_lead/history")).json().data;
    expect(new Set(d.config_changes.map((c: any) => c.source))).toEqual(new Set(["human", "native", "system"]));
    expect(d.action_plans.map((p: any) => p.id)).toContain("ap_hist_001");
    expect(d.audit).not.toBeNull();
    expect(d.rule_runs.length).toBeGreaterThan(0);
    // Người không có operations.read không thấy action plan nhưng thấy lý do
    const ceo = await as(t, "nguyenkhanh@example.com", T1);
    const c = (await ceo.get("/api/v1/campaigns/cmp_meta_hn_lead/history")).json().data;
    expect(c.config_changes.length).toBe(d.config_changes.length);
  });

  it("T34/T42 một human edit thay ngân sách làm đề xuất trước đó stale và không thể áp dụng", async () => {
    const buyer = await as(t, "hoang@example.com");
    const lead = await as(t, "minhanh@example.com");
    const before = (await lead.get("/api/v1/recommendations/rec_meta_budget")).json().data;
    expect(before.stale).toBe(false);
    const sim = await buyer.post("/api/v1/campaigns/cmp_meta_hn_lead/simulate-external-edit", { daily_budget_minor: "2500000", expected_config_version: 17, reason: "Người dùng sửa trực tiếp trên Meta Ads Manager" }, { "idempotency-key": "sim-edit-hn-0001" });
    expect(sim.statusCode).toBe(200);
    const s = sim.json().data;
    expect(s.simulated).toBe(true);
    expect(s.config_version_after).toBe(18);
    expect(s.stale_recommendations).toContain("rec_meta_budget");
    const [chg] = await t.db.tq(T1, "SELECT source, field, before_value, after_value, config_version FROM config_changes WHERE id = $1", [s.change_id]);
    expect(chg).toMatchObject({ source: "human", field: "daily_budget_minor", before_value: "2000000", after_value: "2500000", config_version: 18 });
    const ps = (await t.db.system.query<any>("SELECT state FROM demo_platform_state WHERE external_id = 'meta-cmp-meta_hn_lead'")).rows[0].state;
    expect(ps.daily_budget_minor).toBe("2500000");
    // Đề xuất cũ: stale, không duyệt được, không tạo đề xuất trên phiên bản cũ
    const after = (await lead.get("/api/v1/recommendations/rec_meta_budget")).json().data;
    expect(after.stale).toBe(true);
    expect(after.can_approve_reason).not.toBeNull();
    const ap = await lead.post("/api/v1/approvals", { proposal_id: "rec_meta_budget", decision: "approve", payload_hash: after.payload_hash }, { "idempotency-key": "approve-stale-0001" });
    expect(ap.statusCode).toBe(409);
    expect(ap.json().error.code).toBe("STALE_CONFIGURATION");
    const det = (await lead.get("/api/v1/campaigns/cmp_meta_hn_lead")).json().data;
    expect(det.open_recommendations.find((x: any) => x.id === "rec_meta_budget").stale).toBe(true);
    expect(det.daily_budget_minor).toBe("2500000");
    const hist = (await lead.get("/api/v1/campaigns/cmp_meta_hn_lead/history")).json().data;
    expect(hist.config_changes[0]).toMatchObject({ source: "human", simulated: true });
    const proposal = { kind: "UPDATE_DAILY_BUDGET", target_id: "cmp_meta_hn_lead", before: { daily_budget_minor: "2000000", currency: "VND" }, after: { daily_budget_minor: "2200000", currency: "VND" }, expected_config_version: 17, evidence_snapshot_id: det.evidence_snapshot_id, policy_version: 4, reason: "Đề xuất dựa trên cấu hình cũ", evaluation_after_hours: 72 };
    const old = await buyer.post("/api/v1/recommendations", proposal, { "idempotency-key": "rec-old-version-01" });
    expect(old.statusCode).toBe(409);
    expect(old.json().error.code).toBe("STALE_CONFIGURATION");
    const fresh = await buyer.post("/api/v1/recommendations", { ...proposal, before: { daily_budget_minor: "2500000", currency: "VND" }, after: { daily_budget_minor: "2700000", currency: "VND" }, expected_config_version: det.config_version, reason: "Đề xuất trên cấu hình hiện tại" }, { "idempotency-key": "rec-new-version-01" });
    expect(fresh.statusCode).toBe(201);
    // Mô phỏng lại với phiên bản cũ bị chặn (optimistic concurrency)
    const again = await buyer.post("/api/v1/campaigns/cmp_meta_hn_lead/simulate-external-edit", { daily_budget_minor: "2600000", expected_config_version: 17, reason: "Gửi trên phiên bản cũ" }, { "idempotency-key": "sim-edit-hn-0002" });
    expect(again.statusCode).toBe(409);
  });

  it("mô phỏng sửa ngoài hệ thống cần quyền campaign.plan và Idempotency-Key", async () => {
    const ceo = await as(t, "nguyenkhanh@example.com", T1);
    const r = await ceo.post("/api/v1/campaigns/cmp_meta_hcm_lead/simulate-external-edit", { daily_budget_minor: "700000", expected_config_version: 9, reason: "CEO không có quyền lập kế hoạch" }, { "idempotency-key": "sim-edit-ceo-0001" });
    expect(r.statusCode).toBe(403);
    const buyer = await as(t, "hoang@example.com");
    const noKey = await buyer.post("/api/v1/campaigns/cmp_meta_hcm_lead/simulate-external-edit", { daily_budget_minor: "700000", expected_config_version: 9, reason: "Thiếu khoá chống lặp" });
    expect(noKey.statusCode).toBe(422);
  });
});

describe("S11 Phễu và doanh thu", () => {
  let t2: TestApp;
  beforeAll(async () => {
    t2 = await createTestApp();
  });
  afterAll(async () => t2?.close());

  it("phễu tháng 11: 1000 lead đạt → 100 khách mới, doanh thu thuần 600 triệu, tỷ lệ 10%", async () => {
    const a = await as(t2, "nguyenkhanh@example.com", T1);
    const r = await a.get("/api/v1/revenue/funnel?period=2026-11");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    const st = Object.fromEntries(d.stages.map((s: any) => [s.key, s]));
    expect(st.qualified_leads.value).toBe(1000);
    expect(st.new_customers.value).toBe(100);
    expect(st.qualified_leads.previous).toBeNull();
    expect(st.qualified_leads.previous_na_reason).toBeTruthy();
    expect(d.revenue.net_minor).toBe("600000000");
    expect(d.revenue.gross_minor).toBe("606000000");
    expect(d.revenue.refunded_minor).toBe("6000000");
    expect(d.revenue.net_check_ok).toBe(true);
    const k = Object.fromEntries(d.kpis.map((x: any) => [x.key, x]));
    expect(k.conversion_rate.value).toBeCloseTo(0.1, 12);
    expect(k.revenue_net.previous).toBe("480000000");
    expect(k.revenue_net.change).toBeCloseTo(0.25, 12);
    expect(k.new_customers.previous).toBe(85);
    const rate = d.rates.find((x: any) => x.to === "new_customers");
    expect(rate.value).toBeCloseTo(0.1, 12);
    expect(d.unmatched.open).toBe(3);
    // Người không có revenue.read bị chặn
    const buyer = await as(t2, "hoang@example.com");
    expect((await buyer.get("/api/v1/revenue/funnel")).statusCode).toBe(403);
  });

  it("đối soát 3 cơ sở có nhãn: nền tảng tự nhận có trùng, CRM mỗi đơn một lần, nội bộ cộng đúng doanh thu thuần; tổng trọng số mỗi đơn ≤ 1", async () => {
    const a = await as(t2, "minhanh@example.com");
    const internal = (await a.get("/api/v1/revenue/reconciliation?period=2026-11&basis=internal")).json().data;
    expect(internal.basis_label).toBe("Phân bổ nội bộ");
    const ch = Object.fromEntries(internal.channels.map((c: any) => [c.provider, c]));
    expect([ch.meta.internal_minor, ch.tiktok.internal_minor, ch.google.internal_minor]).toEqual(["300000000", "120000000", "180000000"]);
    expect(internal.totals.internal_minor).toBe("600000000");
    expect(internal.totals.business_net_minor).toBe("600000000");
    expect(internal.totals.unallocated_minor).toBe("0");
    expect(internal.weight_check.ok).toBe(true);
    expect(internal.weight_check.max_weight_sum).toBeLessThanOrEqual(1);
    expect(internal.rows.find((r: any) => r.key === "unallocated")).toBeTruthy();
    for (const c of internal.channels) expect(BigInt(c.diff_minor)).toBe(BigInt(c.platform_claimed_minor) - BigInt(c.internal_minor));
    const platform = (await a.get("/api/v1/revenue/reconciliation?period=2026-11&basis=platform"));
    const pd = platform.json().data;
    expect(pd.basis_label).toBe("Nền tảng tự ghi nhận");
    expect(BigInt(pd.totals.platform_claimed_minor) > BigInt(pd.totals.business_net_minor)).toBe(true);
    expect(BigInt(pd.totals.over_claim_minor) > 0n).toBe(true);
    expect(pd.totals.overlap_orders).toBeGreaterThan(0);
    expect(platform.json().meta.warnings.join(" ")).toContain("trùng");
    const business = (await a.get("/api/v1/revenue/reconciliation?period=2026-11&basis=business")).json().data;
    expect(business.basis_label).toBe("Doanh nghiệp (CRM)");
    expect(business.rows.reduce((s: bigint, r: any) => s + BigInt(r.value_minor), 0n)).toBe(600000000n);
    expect(business.totals.primary_minor).toBe("600000000");
    expect((await a.get("/api/v1/revenue/reconciliation?basis=all")).statusCode).toBe(422);
  });

  it("T19 một đơn hai nền tảng cùng nhận chỉ tạo một đơn và một giá trị net trong business view", async () => {
    const a = await as(t2, "minhanh@example.com");
    const multi = await allPages((u) => a.get(u), "/api/v1/revenue/orders?period=2026-11&view=multi_claimed&limit=7");
    expect(multi).toHaveLength(15);
    for (const o of multi) {
      expect(o.claimed_by.length).toBeGreaterThanOrEqual(2);
      expect(o.net_minor).toBe("6000000");
      expect(o.attribution).toHaveLength(1);
      expect(o.attribution_weight_sum).toBeLessThanOrEqual(1);
    }
    // T65: toàn bộ đơn qua cursor không trùng, mỗi đơn một lần, tổng net = 600 triệu
    const all = await allPages((u) => a.get(u), "/api/v1/revenue/orders?period=2026-11&limit=30");
    const ids = all.map((o: any) => o.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(101);
    expect(all.reduce((s: bigint, o: any) => s + BigInt(o.net_minor), 0n)).toBe(600000000n);
    for (const m of multi) expect(ids.filter((x: string) => x === m.id)).toHaveLength(1);
    const first = (await a.get("/api/v1/revenue/orders?period=2026-11&limit=5")).json();
    expect(first.data.summary.net_minor).toBe("600000000");
    expect(first.data.summary.orders).toBe(101);
  });

  it("T59 không có pii.export thì không lộ thông tin cá nhân khách hàng", async () => {
    // nam@example.com (quản lý bán hàng) có pii.export nên thấy PII; các vai trò khác không
    const nam = await as(t2, "nam@example.com");
    const nr = (await nam.get("/api/v1/revenue/orders?period=2026-11&limit=200")).json().data;
    expect(nr.pii_visible).toBe(true);
    for (const email of ["nguyenkhanh@example.com", "minhanh@example.com"]) {
      const a = await as(t2, email, email.startsWith("nguyenkhanh") ? T1 : undefined);
      const r = await a.get("/api/v1/revenue/orders?period=2026-11&limit=200");
      expect(r.statusCode).toBe(200);
      const d = r.json().data;
      expect(d.pii_visible).toBe(false);
      expect(d.pii_hidden_reason).toContain("pii.export");
      expect(d.items.every((o: any) => o.customer === null)).toBe(true);
      expect(r.body).not.toMatch(/khach\d+@example\.com/);
      expect(r.body).not.toContain("Khách minh hoạ");
      expect(r.body).not.toMatch(/0900000\d{3}/);
    }
  });

  it("T20 hoàn tiền đến muộn: net cập nhật theo ngày đặt đơn và đánh giá chiến dịch cập nhật theo", async () => {
    const a = await as(t2, "minhanh@example.com");
    const late = (await a.get("/api/v1/revenue/orders?period=2026-11&view=late_refund")).json().data.items;
    expect(late).toHaveLength(1);
    expect(late[0].late_refund).toBe(true);
    expect(late[0].refund_lag_days).toBeGreaterThan(7);
    expect(late[0].net_minor).toBe("0");
    expect(late[0].reconciliation_label).toBe("Hoàn tiền muộn");
    // Một hoàn tiền mới đến muộn cho đơn sớm nhất tháng 11 của ABS HN Lead (luồng CRM cập nhật net và phân bổ)
    const [o] = await t2.db.tq(T1, "SELECT o.id FROM orders o JOIN attribution_assignments a ON a.order_id = o.id WHERE a.campaign_entity_id = 'cmp_meta_hn_lead' AND o.state = 'paid' AND o.ordered_at >= '2026-10-31T17:00:00Z' AND o.ordered_at < '2026-11-20T17:00:00Z' ORDER BY o.ordered_at, o.id LIMIT 1");
    expect(o).toBeTruthy();
    const beforeRow = (await a.get("/api/v1/campaigns?period=2026-11&q=ABS%20HN%20Lead")).json().data.items[0];
    await t2.db.tq(T1, "UPDATE orders SET refunded_minor = 6000000, net_minor = 0, state = 'refunded', refunded_at = '2026-11-28T03:00:00Z' WHERE id = $1", [o.id]);
    await t2.db.tq(T1, "UPDATE attribution_assignments SET amount_minor = 0 WHERE order_id = $1", [o.id]);
    const f = (await a.get("/api/v1/revenue/funnel?period=2026-11")).json().data;
    expect(f.revenue.net_minor).toBe("594000000");
    expect(f.revenue.refunded_minor).toBe("12000000");
    expect(f.revenue.late_refunds).toBe(2);
    expect(f.revenue.net_check_ok).toBe(true);
    expect(f.stages.find((s: any) => s.key === "new_customers").value).toBe(99);
    const lateAfter = (await a.get("/api/v1/revenue/orders?period=2026-11&view=late_refund")).json().data.items;
    expect(lateAfter.map((x: any) => x.id)).toContain(o.id);
    const rec = (await a.get("/api/v1/revenue/reconciliation?period=2026-11&basis=internal")).json().data;
    expect(rec.totals.business_net_minor).toBe("594000000");
    expect(rec.totals.unallocated_minor).toBe("0");
    const afterRow = (await a.get("/api/v1/campaigns?period=2026-11&q=ABS%20HN%20Lead")).json().data.items[0];
    expect(afterRow.new_customers).toBe(beforeRow.new_customers - 1);
    expect(afterRow.spend_minor).toBe(beforeRow.spend_minor);
  });

  it("T22 đơn thiếu phân bổ nằm ở hàng đợi chưa khớp, không tự gán kênh thắng dù nền tảng tự nhận", async () => {
    await t2.db.tq(T1, "INSERT INTO orders (id, tenant_id, source, external_id, customer_id, product_id, brand_id, gross_minor, discount_minor, refunded_minor, net_minor, currency, state, ordered_at, is_new_customer) VALUES ('ord_t22', $1, 'crm', 'SO-T22-0001', NULL, 'prd_abs', 'brand_abs', 6000000, 0, 0, 6000000, 'VND', 'paid', '2026-11-20T03:00:00Z', false)", [T1]);
    await t2.db.tq(T1, "INSERT INTO platform_conversion_claims (id, tenant_id, provider, order_external_id, value_minor, currency, attribution_window, claimed_at) VALUES ('pcc_t22', $1, 'meta', 'SO-T22-0001', 6000000, 'VND', '7 ngày click / 1 ngày xem', '2026-11-20T03:00:00Z')", [T1]);
    const a = await as(t2, "minhanh@example.com");
    const before = (await a.get("/api/v1/revenue/reconciliation?period=2026-11&basis=internal")).json().data;
    const meta = before.channels.find((c: any) => c.provider === "meta");
    expect(before.totals.unallocated_minor).toBe("6000000");
    expect(before.weight_check.unattributed_orders).toBe(1);
    expect(meta.internal_minor).toBe("294000000"); // chỉ giảm do hoàn tiền T20, không cộng đơn thiếu phân bổ
    const q = (await a.get("/api/v1/revenue/unmatched")).json().data;
    const item = q.items.find((x: any) => x.external_ref === "SO-T22-0001");
    expect(item.record_type).toBe("order");
    expect(item.state).toBe("open");
    expect(item.actions.match).not.toBeNull();
    const o = (await a.get("/api/v1/revenue/orders?period=2026-11&view=unattributed")).json().data.items;
    expect(o.map((x: any) => x.id)).toEqual(["ord_t22"]);
    expect(o[0].attribution).toEqual([]);
    expect(o[0].claimed_by).toEqual(["meta"]);
    expect(o[0].reconciliation_status).toBe("unattributed");
    // Không thể "khớp" đơn để gán kênh thủ công; chỉ bỏ qua (giữ ở phần chưa phân bổ)
    const lan = await as(t2, "lan@example.com");
    const m = await lan.post(`/api/v1/revenue/unmatched/${item.id}/resolve`, { action: "match", order_id: "ord_t22", reason: "Gán thử cho Meta" }, { "idempotency-key": "resolve-t22-match" });
    expect(m.statusCode).toBe(422);
    const dsm = await lan.post(`/api/v1/revenue/unmatched/${item.id}/resolve`, { action: "dismiss", reason: "Khách mua trực tiếp tại văn phòng, không có điểm chạm quảng cáo" }, { "idempotency-key": "resolve-t22-dismiss" });
    expect(dsm.statusCode).toBe(200);
    expect(dsm.json().data.state).toBe("dismissed");
    const after = (await a.get("/api/v1/revenue/reconciliation?period=2026-11&basis=internal")).json().data;
    expect(after.channels.find((c: any) => c.provider === "meta").internal_minor).toBe("294000000");
    expect(after.totals.unallocated_minor).toBe("6000000");
  });

  it("xử lý bản ghi chưa khớp: quyền data.manage, idempotency, audit, không đổi doanh thu", async () => {
    const lan = await as(t2, "lan@example.com");
    const q = (await lan.get("/api/v1/revenue/unmatched")).json().data;
    expect(q.can_resolve).toBe(true);
    const um1 = q.items.find((x: any) => x.id === "um_1");
    expect(um1.candidates.length).toBeGreaterThan(0);
    const orderId = um1.candidates[0].id;
    const ceo = await as(t2, "nguyenkhanh@example.com", T1);
    const netBefore = (await ceo.get("/api/v1/revenue/funnel?period=2026-11")).json().data.revenue.net_minor;
    const body = { action: "match", order_id: orderId, reason: "Đối chiếu sao kê, khách xác nhận qua điện thoại" };
    const r = await lan.post("/api/v1/revenue/unmatched/um_1/resolve", body, { "idempotency-key": "resolve-um1-0001" });
    expect(r.statusCode).toBe(200);
    expect(r.json().data.state).toBe("matched");
    const replay = await lan.post("/api/v1/revenue/unmatched/um_1/resolve", body, { "idempotency-key": "resolve-um1-0001" });
    expect(replay.headers["idempotent-replay"]).toBe("true");
    const again = await lan.post("/api/v1/revenue/unmatched/um_1/resolve", body, { "idempotency-key": "resolve-um1-0002" });
    expect(again.statusCode).toBe(409);
    const dup = await lan.post("/api/v1/revenue/unmatched/um_2/resolve", { ...body }, { "idempotency-key": "resolve-um2-dup-01" });
    expect(dup.statusCode).toBe(409);
    const [mkt] = await t2.db.tq(T1, "SELECT id FROM orders WHERE product_id = 'prd_mkt' ORDER BY id LIMIT 1");
    const wrong = await lan.post("/api/v1/revenue/unmatched/um_2/resolve", { action: "match", order_id: mkt.id, reason: "Số tiền không khớp" }, { "idempotency-key": "resolve-um2-wrong1" });
    expect(wrong.statusCode).toBe(422);
    const noOrder = await lan.post("/api/v1/revenue/unmatched/um_2/resolve", { action: "match", reason: "Thiếu mã đơn" }, { "idempotency-key": "resolve-um2-noord" });
    expect(noOrder.statusCode).toBe(422);
    const aud = await t2.db.tq(T1, "SELECT action FROM audit_events WHERE object_id = 'um_1'");
    expect(aud.map((x: any) => x.action)).toEqual(["revenue.unmatched_matched"]);
    expect((await ceo.get("/api/v1/revenue/funnel?period=2026-11")).json().data.revenue.net_minor).toBe(netBefore);
    // Người không có data.manage không xử lý được
    const lead = await as(t2, "minhanh@example.com");
    expect((await lead.post("/api/v1/revenue/unmatched/um_3/resolve", { action: "dismiss", reason: "Không có quyền xử lý" }, { "idempotency-key": "resolve-um3-lead1" })).statusCode).toBe(403);
    expect((await lan.post("/api/v1/revenue/unmatched/um_3/resolve", { action: "dismiss", reason: "Thiếu khoá" })).statusCode).toBe(422);
    // Tenant B không thấy bản ghi tenant A
    const b = await as(t2, "lythanh@example.com");
    const bq = (await b.get("/api/v1/revenue/unmatched?state=all")).json().data;
    expect(bq.items.find((x: any) => x.id === "um_2")).toBeUndefined();
  });

  it("tổng trọng số một đơn vượt 1 bị phát hiện trong kiểm tra phân bổ", async () => {
    const [o] = await t2.db.tq(T1, "SELECT a.order_id, a.channel FROM attribution_assignments a JOIN orders o ON o.id = a.order_id WHERE o.state = 'paid' AND (o.ordered_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date BETWEEN '2026-11-01' AND '2026-11-29' ORDER BY a.order_id LIMIT 1");
    await t2.db.tq(T1, "INSERT INTO attribution_assignments (id, tenant_id, order_id, touchpoint_id, channel, campaign_entity_id, model_version, weight, amount_minor, confidence) VALUES ('aa_t_over', $1, $2, NULL, 'google', NULL, 'internal_v1', 0.5, 3000000, 0.5)", [T1, o.order_id]);
    const a = await as(t2, "minhanh@example.com");
    const d = (await a.get("/api/v1/revenue/reconciliation?period=2026-11&basis=internal")).json().data;
    expect(d.weight_check.ok).toBe(false);
    expect(d.weight_check.violations).toBe(1);
    expect(d.weight_check.max_weight_sum).toBeCloseTo(1.5, 6);
  });
});
