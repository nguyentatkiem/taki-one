/**
 * Nhóm G5 (S29-S34): đa ngôn ngữ, sản phẩm, địa phương, backlink, thứ hạng, hiện diện AI.
 * Bất biến: T028 (5/16, lỗi ngoài mẫu số), T083-T085 (lỗi/ngoài top N không là rớt hạng), T086-T090,
 * mất link chỉ sau recrawl, gửi review qua API chưa hỗ trợ, ngân sách không tự nâng, cách ly tenant.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";

let t: TestApp;
/** Đăng nhập có giới hạn 10 lần/10 phút mỗi email: dùng lại phiên cho cả file. */
let lanAc: Agent;
let lanAg: Agent;

beforeAll(async () => {
  t = await createTestApp();
  lanAc = await t.login("lan@example.com", { projectId: "prj_academy" });
  lanAg = await t.login("lan@example.com", { projectId: "prj_angia" });
});
afterAll(async () => {
  await t.close();
});

const data = (r: { body: string }) => JSON.parse(r.body).data;
const problem = (r: { body: string }) => JSON.parse(r.body);

describe("S34 hiện diện AI", () => {
  it("T028: vr_golden 20 yêu cầu → 16 hợp lệ, 4 lỗi, 5 citation, tỷ lệ 5/16 = 31,25% (không phải 5/20)", async () => {
    const lan = lanAc;
    const r = await lan.get("/api/v1/visibility-results?run_id=vr_golden");
    expect(r.statusCode).toBe(200);
    const c = data(r).selected.run.counts;
    expect(c.requested).toBe(20);
    expect(c.eligible).toBe(16);
    expect(c.errors).toBe(4);
    expect(c.cited).toBe(5);
    expect(c.rate.value).toBeCloseTo(0.3125, 10);
    expect(c.rate.numerator).toBe(5);
    expect(c.rate.denominator).toBe(16);
    expect(c.rate.value).not.toBeCloseTo(5 / 20, 5);
    expect(c.interval).not.toBeNull();
    expect(c.interval.low).toBeLessThan(0.3125);
    expect(c.interval.high).toBeGreaterThan(0.3125);
    // T086: mention không tính là citation
    expect(c.mention_only).toBeGreaterThanOrEqual(1);
    const resp = data(r).selected.responses as { status: string; site_cited: boolean; brand_mentioned: boolean }[];
    expect(resp.filter((x) => x.status === "error").every((x) => !x.site_cited)).toBe(true);
  });

  it("T087: so vr_golden (v3/sampling_v2) với vr_prev (v2/sampling_v1) bị đánh dấu không so sánh được", async () => {
    const lan = lanAc;
    const d = data(await lan.get("/api/v1/visibility-results?run_id=vr_golden"));
    const cmp = d.selected.comparison;
    expect(cmp.previous_run_id).toBe("vr_prev");
    expect(cmp.comparable).toBe(false);
    expect(cmp.delta).toBeNull();
    expect(cmp.reasons.join(" ")).toContain("v3 ≠ v2");
    expect(cmp.reasons.join(" ")).toContain("sampling_v2 ≠ sampling_v1");
  });

  it("T088/T089: surface tách riêng; báo cáo nền tảng là capability unknown, nhập file chưa hỗ trợ", async () => {
    const lan = lanAc;
    const d = data(await lan.get("/api/v1/visibility-results"));
    expect(d.surfaces.map((s: { surface: string }) => s.surface).sort()).toEqual(["model_api", "serp_provider"]);
    expect(d.layers.first_party.platforms.every((x: { status: string; data: unknown }) => x.status !== "supported" && x.data === null)).toBe(true);
    expect(d.layers.first_party.import.enabled).toBe(false);
    expect(d.layers.referral.available).toBe(true);
    expect(JSON.stringify(d)).not.toContain("độ phủ AI toàn cầu\":");
  });

  it("module chưa bật cho site An Gia → trạng thái rõ ràng, không giả dữ liệu", async () => {
    const lan = lanAg;
    const d = data(await lan.get("/api/v1/visibility-results"));
    expect(d.module_enabled).toBe(false);
    expect(d.how_to_enable.length).toBeGreaterThan(0);
    expect(d.runs).toBeUndefined();
  });

  it("chạy mẫu vượt ngân sách → BUDGET_EXCEEDED, không tạo run; trong hạn mức → 202 và tỷ lệ chỉ trên response hợp lệ", async () => {
    const lan = lanAc;
    const before = (await t.db.tq<{ n: number }>("tn_taki", "SELECT count(*)::int AS n FROM visibility_runs WHERE site_id = 'site_academy'"))[0].n;
    const base = { site_id: "site_academy", prompt_set_id: "ps_academy", prompt_set_version: "v3", surface: "model_api", collection_method: "api_sampling", locale: "vi-VN", geography: "VN", budget_id: "bud_academy_ai_visibility" };
    // Còn 850.000 đ; 10 câu × 4 lần × 25.000 = 1.000.000 đ
    const over = await lan.post("/api/v1/visibility-runs", { ...base, repetitions: 4 }, idem());
    expect(over.statusCode).toBe(422);
    expect(problem(over).code).toBe("BUDGET_EXCEEDED");
    const mid = (await t.db.tq<{ n: number }>("tn_taki", "SELECT count(*)::int AS n FROM visibility_runs WHERE site_id = 'site_academy'"))[0].n;
    expect(mid).toBe(before);
    const ok = await lan.post("/api/v1/visibility-runs", { ...base, repetitions: 2 }, idem());
    expect(ok.statusCode).toBe(202);
    const run = data(ok);
    expect(run.requested).toBe(20);
    expect(run.errors).toBeGreaterThan(0);
    const detail = data(await lan.get(run.status_url));
    expect(detail.run.counts.eligible).toBe(20 - run.errors);
    if (detail.run.counts.rate.value !== null) expect(detail.run.counts.rate.denominator).toBe(detail.run.counts.eligible);
    const res = (await t.db.tq<{ state: string; actual_minor: string }>("tn_taki", "SELECT state, actual_minor::text FROM budget_reservations WHERE id = $1", [run.budget_reservation_id]))[0];
    expect(res.state).toBe("settled");
    expect(BigInt(res.actual_minor)).toBe(25_000n * BigInt(run.eligible));
  });

  it("surface consumer UI chưa hỗ trợ → CAPABILITY_UNAVAILABLE; thiếu quyền chạy → 403", async () => {
    const lan = lanAc;
    const r = await lan.post("/api/v1/visibility-runs", { site_id: "site_academy", prompt_set_id: "ps_academy", prompt_set_version: "v3", surface: "consumer_ui", collection_method: "browser", locale: "vi-VN", repetitions: 1, budget_id: "bud_academy_ai_visibility" }, idem());
    expect(problem(r).code).toBe("CAPABILITY_UNAVAILABLE");
    const thu = await t.login("thu@example.com", { projectId: "prj_academy" });
    const f = await thu.post("/api/v1/visibility-runs", { site_id: "site_academy", prompt_set_id: "ps_academy", prompt_set_version: "v3", surface: "model_api", collection_method: "api_sampling", locale: "vi-VN", repetitions: 1, budget_id: "bud_academy_ai_visibility" }, idem());
    expect(f.statusCode).toBe(403);
  });
});

describe("S33 thứ hạng", () => {
  it("T083/T084: ngoài top 100 và lỗi provider tách biệt; không tính biến động khi một bên lỗi", async () => {
    const lan = lanAc;
    const r = await lan.get("/api/v1/rank-tracks");
    expect(r.statusCode).toBe(200);
    const d = data(r);
    const byId = Object.fromEntries(d.items.map((x: { id: string }) => [x.id, x]));
    expect(byId.rt_crm_la_gi.current.status).toBe("outside_top_n");
    expect(byId.rt_crm_la_gi.current.position).toBeNull();
    expect(byId.rt_crm_la_gi.current.label).toBe("Ngoài top 100");
    expect(byId.rt_chot.current.status).toBe("error");
    expect(byId.rt_chot.current.position).toBeNull();
    expect(byId.rt_chot.change.value).toBeNull();
    expect(byId.rt_chot.change.direction).toBe("not_comparable");
    expect(byId.rt_chot.change.reason_null).toContain("lỗi provider");
    expect(byId.rt_kpi.change).toMatchObject({ value: -4, direction: "declined" });
    expect(byId.rt_ai_la_gi.change).toMatchObject({ value: 2, direction: "improved" });
    expect(d.summary).toMatchObject({ tracked: 10, improved: 4, declined: 1, unchanged: 3, outside_top_n: 1, errors: 1 });
    // T085: GSC average position hiện riêng nguồn
    expect(byId.rt_course_ai.gsc_avg_position.value).toBeCloseTo(5.8, 1);
    expect(byId.rt_course_ai.current.position).toBe(6);
  });

  it("lịch sử: điểm lỗi không có vị trí; thêm theo dõi dedupe theo scope", async () => {
    const lan = lanAc;
    const h = data(await lan.get("/api/v1/rank-observations?track_id=rt_chot"));
    expect(h.items.map((x: { status: string; position: number | null }) => [x.status, x.position])).toEqual([["found", 15], ["error", null]]);
    const dup = await lan.post("/api/v1/rank-tracks", { keyword_id: "kw_chot_sale", geo: "Hà Nội, VN", device: "mobile" }, idem());
    expect(dup.statusCode).toBe(200);
    expect(data(dup)).toMatchObject({ id: "rt_chot", deduplicated: true });
    const created = await lan.post("/api/v1/rank-tracks", { keyword_id: "kw_prompt_ceo", geo: "Hà Nội, VN", device: "desktop", top_n: 50 }, idem());
    expect(created.statusCode).toBe(201);
    const list = data(await lan.get("/api/v1/rank-tracks"));
    const added = list.items.find((x: { id: string }) => x.id === data(created).id);
    expect(added.current.status).toBe("not_checked");
    expect(added.current.position).toBeNull();
  });
});

describe("S29 đa ngôn ngữ", () => {
  it("phát hiện hreflang không reciprocal và chỉ rõ cặp bị ảnh hưởng; cặp landing khoá học ổn", async () => {
    const lan = lanAc;
    const d = data(await lan.get("/api/v1/locales"));
    expect(d.module_enabled).toBe(true);
    expect(d.locales.map((l: { locale: string }) => l.locale)).toEqual(["vi-VN", "en-US"]);
    const g = Object.fromEntries(d.groups.map((x: { group_key: string }) => [x.group_key, x]));
    expect(g.grp_ai_agent.status).toBe("issues");
    const nonRecip = g.grp_ai_agent.issues.find((i: { issue: string }) => i.issue.includes("Không reciprocal"));
    expect(nonRecip).toBeTruthy();
    expect(g.grp_ai_agent.affected_urls).toEqual(expect.arrayContaining(["https://demo.taki.vn/blog/lua-chon-ai-agent-phu-hop/", "https://demo.taki.vn/en/ai-agent-for-sme/"]));
    expect(g.grp_course_ai.status).toBe("ok");
    expect(g.grp_consult.issues.some((i: { issue: string }) => i.issue.includes("404"))).toBe(true);
  });

  it("duyệt bản địa hoá cần đủ tiêu chí + expected_version; module tắt ở REMIN", async () => {
    const lan = lanAc;
    const blocked = await lan.post("/api/v1/localization-reviews", { pair_id: "lp_ai_en", action: "approve", expected_version: 1 }, idem());
    expect(problem(blocked).code).toBe("HARD_BLOCKER");
    const stale = await lan.post("/api/v1/localization-reviews", { pair_id: "lp_ai_en", action: "approve", expected_version: 9, checks: { glossary_ok: true, currency_ok: true, cta_localized: true, examples_ok: true } }, idem());
    expect(problem(stale).code).toBe("VERSION_CONFLICT");
    const ok = await lan.post("/api/v1/localization-reviews", { pair_id: "lp_ai_en", action: "approve", expected_version: 1, checks: { glossary_ok: true, currency_ok: true, cta_localized: true, examples_ok: true } }, idem());
    expect(ok.statusCode).toBe(200);
    expect(data(ok)).toMatchObject({ translation_status: "approved", version: 2 });
    const v = await lan.post("/api/v1/locale-validations", { site_id: "site_academy" }, idem());
    expect(v.statusCode).toBe(201);
    expect(data(v).issues.some((i: { issue: string }) => i.issue.includes("Không reciprocal"))).toBe(true);
    const my = await t.login("my@example.com", { projectId: "prj_remin" });
    expect(data(await my.get("/api/v1/locales")).module_enabled).toBe(false);
  });
});

describe("S31 địa phương", () => {
  it("gửi phản hồi review qua API bị từ chối CAPABILITY_UNAVAILABLE; chỉ đánh dấu gửi thủ công", async () => {
    const lan = lanAg;
    const r = await lan.post("/api/v1/review-replies/rrd_q7_2/send", {}, idem());
    expect(r.statusCode).toBe(422);
    expect(problem(r).code).toBe("CAPABILITY_UNAVAILABLE");
    const st = (await t.db.tq<{ status: string }>("tn_taki", "SELECT status FROM review_reply_drafts WHERE id = 'rrd_q7_2'"))[0];
    expect(st.status).toBe("approved");
    const m = await lan.post("/api/v1/review-replies/rrd_q7_2/mark-sent", { expected_version: 2, note: "Đã gửi trên hồ sơ doanh nghiệp" }, idem());
    expect(m.statusCode).toBe(200);
    expect(data(m).status).toBe("sent_manually");
  });

  it("NAP lệch số điện thoại có nguồn; lưới 3x3 là mẫu đo có toạ độ, ngoài top và lỗi không quy thành số", async () => {
    const lan = lanAg;
    const d = data(await lan.get("/api/v1/branches"));
    expect(d.branches).toHaveLength(3);
    const q7 = d.branches.find((b: { id: string }) => b.id === "br_ag_quan7");
    expect(q7.nap_consistency).toBe("mismatch");
    expect(q7.nap_mismatches[0]).toMatchObject({ field: "phone", other_source: "Hồ sơ doanh nghiệp địa phương" });
    expect(d.capabilities.review_reply_send.status).toBe("unsupported");
    const chk = data(await lan.post("/api/v1/nap-checks", { site_id: "site_angia" }, idem()));
    expect(chk.results.filter((x: { state: string }) => x.state === "mismatch").map((x: { branch_id: string }) => x.branch_id)).toEqual(["br_ag_quan7"]);
    const g = data(await lan.get("/api/v1/local-snapshots?branch_id=br_ag_caugiay"));
    expect(g.points).toHaveLength(9);
    expect(g.stats).toMatchObject({ found: 7, outside_top_n: 1, errors: 1 });
    expect(g.points.every((p: { lat: number; lng: number; captured_at: string }) => p.lat && p.lng && p.captured_at)).toBe(true);
  });
});

describe("S32 backlink", () => {
  it("link mất chưa recrawl không tính là mất; recrawl xác minh mới cập nhật trạng thái", async () => {
    const lan = lanAc;
    const d = data(await lan.get("/api/v1/backlinks"));
    expect(d.summary.lost_verified).toBe(1);
    expect(d.summary.lost_unverified).toBe(2);
    const unv = d.items.filter((b: { state: string }) => b.state === "lost_unverified");
    expect(unv.every((b: { counts_as_lost: boolean }) => !b.counts_as_lost)).toBe(true);
    expect(d.items[0].authority_label).toContain("không phải chỉ số của Google");
    const r1 = data(await lan.post("/api/v1/backlinks/bl_08/recrawl", { expected_version: 1 }, idem()));
    expect(r1.state).toBe("live");
    const r2 = data(await lan.post("/api/v1/backlinks/bl_09/recrawl", { expected_version: 1 }, idem()));
    expect(r2.state).toBe("lost_verified");
    const after = data(await lan.get("/api/v1/backlinks"));
    expect(after.summary).toMatchObject({ lost_verified: 2, lost_unverified: 0 });
  });

  it("đề xuất hợp tác chưa rõ quyền liên hệ không được đánh dấu đã gửi", async () => {
    const lan = lanAc;
    const save = await lan.patch("/api/v1/pr-opportunities/pr_case_study", { outreach_draft: "Chào anh/chị, chúng tôi muốn chia sẻ case study khi khách hàng đồng ý công bố.", expected_version: 1 }, idem());
    expect(save.statusCode).toBe(200);
    const m = await lan.post("/api/v1/pr-opportunities/pr_case_study/mark-sent", { expected_version: 2, note: "Gửi thủ công" }, idem());
    expect(problem(m).code).toBe("POLICY_REJECTED");
  });
});

describe("S30 sản phẩm", () => {
  it("rollout bị chặn khi quality gate chưa đạt; module tắt ở Academy", async () => {
    const lan = lanAg;
    const d = data(await lan.get("/api/v1/products"));
    expect(d.module_enabled).toBe(true);
    expect(d.summary.products).toBe(10);
    const den = d.items.find((p: { id: string }) => p.id === "prd_ag_den_havy");
    expect(den.price_minor).toBeNull();
    expect(den.issues.map((i: { code: string }) => i.code)).toEqual(expect.arrayContaining(["no_price", "stale_source"]));
    const tpl = d.templates.find((x: { id: string }) => x.id === "tv_ag_pdp_v2");
    expect(tpl.blockers.can_propose_rollout).toBe(false);
    const r = await lan.post("/api/v1/commerce-rollouts", { template_version_id: "tv_ag_pdp_v2", action: "propose_rollout", expected_version: tpl.row_version }, idem());
    expect(problem(r).code).toBe("HARD_BLOCKER");
    const pv = data(await lan.post("/api/v1/template-previews", { template_version_id: "tv_ag_pdp_v2" }, idem()));
    expect(pv.edge_cases.find((c: { case: string }) => c.case === "Hết hàng").preview.schema_offer.availability).toBe("https://schema.org/OutOfStock");
    expect(pv.duplicate_check.passed).toBe(false);
    const ac = lanAc;
    expect(data(await ac.get("/api/v1/products")).module_enabled).toBe(false);
  });
});

describe("cô lập tenant và phạm vi", () => {
  it("user tenant Beta không đọc được rank/AI/backlink của Academy", async () => {
    const beta = await t.login("thanh@example.com");
    for (const url of ["/api/v1/rank-tracks?site_id=site_academy", "/api/v1/visibility-results?site_id=site_academy", "/api/v1/backlinks?site_id=site_academy", "/api/v1/locales?site_id=site_academy"]) {
      const r = await beta.get(url);
      expect(r.statusCode).toBe(404);
      expect(r.body).not.toContain("demo.taki.vn");
    }
    const run = await beta.get("/api/v1/visibility-runs/vr_golden");
    expect(run.statusCode).toBe(404);
    const obs = await beta.get("/api/v1/rank-observations?track_id=rt_chot");
    expect(obs.statusCode).toBe(404);
    const own = data(await beta.get("/api/v1/rank-tracks"));
    expect(own.items).toHaveLength(0);
  });

  it("agency viewer huy@example.com chỉ đọc An Gia, không ghi", async () => {
    const huy = await t.login("huy@example.com");
    const r = await huy.get("/api/v1/rank-tracks");
    expect(r.statusCode).toBe(200);
    const d = data(r);
    expect(d.site.id).toBe("site_angia");
    expect(d.items.map((x: { id: string }) => x.id).sort()).toEqual(["rt_g5_ag_q7", "rt_g5_ag_sofa"]);
    expect(r.body).not.toContain("demo.taki.vn");
    const q7 = d.items.find((x: { id: string }) => x.id === "rt_g5_ag_q7");
    expect(q7.current.status).toBe("not_checked");
    expect(q7.change.value).toBeNull();
    expect((await huy.get("/api/v1/rank-tracks?site_id=site_academy")).statusCode).toBe(404);
    expect((await huy.get("/api/v1/visibility-runs/vr_golden")).statusCode).toBe(404);
    expect(data(await huy.get("/api/v1/visibility-results")).module_enabled).toBe(false);
    const w = await huy.post("/api/v1/rank-tracks", { keyword_id: "kw_g5_ag_sofa_hn", geo: "Đà Nẵng, VN", device: "mobile" }, idem());
    expect(w.statusCode).toBe(403);
    const w2 = await huy.post("/api/v1/review-replies/rrd_cg_5/approve", { expected_version: 1 }, idem());
    expect(w2.statusCode).toBe(403);
  });
});
