/**
 * Nhóm F: S16 Xưởng nội dung, S29 Soạn và duyệt mẫu, S17 Tạo chiến dịch, S30 Kiểm tra trước xuất bản,
 * S19 Trợ lý AI và báo cáo. Kèm T03, T23, T24, T55 (qua package ai), T56, T57, T58, T59.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hmac } from "@taki/domain/hash";
import { createTestApp, type Agent, type TestApp } from "./testkit";

let t: TestApp;
let seq = 0;
const key = (name: string) => ({ "idempotency-key": `grpf-${name}-${++seq}-${Date.now()}` });
const T1 = "tn_taki_demo";
const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => t?.close());

async function counts() {
  const [p] = await t.db.tq(T1, "SELECT count(*)::int AS n FROM action_plans");
  const [r] = await t.db.tq(T1, "SELECT count(*)::int AS n FROM recommendations");
  const [o] = await t.db.tq(T1, "SELECT count(*)::int AS n FROM action_operations");
  const j = await t.db.system.query<{ n: number }>("SELECT count(*)::int AS n FROM jobs WHERE tenant_id = $1 AND queue = 'actions'", [T1]);
  return { plans: Number(p.n), recs: Number(r.n), ops: Number(o.n), jobs: Number(j.rows[0].n) };
}

async function detail(a: Agent, id: string) {
  const r = await a.get(`/api/v1/creatives/${id}`);
  expect(r.statusCode).toBe(200);
  return r.json().data;
}

describe("S16 Xưởng nội dung", () => {
  it("thư viện có thumbnail, bộ lọc, số liệu hiệu quả và nhóm hook", async () => {
    const a = await t.login("thuha@example.com");
    const r = await a.get("/api/v1/creatives");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.items.length).toBe(7);
    const hook = d.items.find((x: any) => x.id === "crv_hook_report");
    expect(hook.thumbnail_style).toMatchObject({ kicker: "CHỦ DOANH NGHIỆP", tone: "blue" });
    expect(hook.metrics.cost_per_qualified_lead_minor).toBe(String(18400000n / 196n));
    expect(d.items.find((x: any) => x.id === "crv_tiktok_5jobs").asset).toMatchObject({ kind: "video", duration_s: 28 });
    expect(d.facets.hooks.map((h: any) => h.value)).toContain("Ưu đãi");
    expect(d.hook_performance.items.length).toBeGreaterThan(0);
    expect(d.hook_performance.items[0].impressions).toBeGreaterThan(0);
    const f = (await a.get("/api/v1/creatives?hook=%C6%AFu%20%C4%91%C3%A3i&status=draft")).json().data.items;
    expect(f.map((x: any) => x.id)).toEqual(["crv_offer_oct_draft"]);
  });
  it("tenant khác không thấy mẫu (404)", async () => {
    const b = await t.login("lythanh@example.com");
    expect((await b.get("/api/v1/creatives/crv_hook_report")).statusCode).toBe(404);
    expect((await b.get("/api/v1/creatives")).json().data.items).toHaveLength(0);
  });
  it("tạo ý tưởng thành brief: chỉ dùng claim đã xác minh còn hiệu lực, ưu đãi hết hạn bị loại (T23)", async () => {
    const a = await t.login("thuha@example.com");
    const r = await a.post("/api/v1/creative-briefs", { product_id: "prd_abs", objective: "Tăng đăng ký tư vấn", audience: "Chủ doanh nghiệp SME", pain_point: "Mất 3 giờ mỗi ngày tổng hợp báo cáo", offer_id: "off_oct" }, key("brief"));
    expect(r.statusCode).toBe(201);
    const d = r.json().data;
    expect(d.ideas.length).toBeGreaterThanOrEqual(2);
    expect(d.used_claim_ids.every((c: string) => ["clm_modules", "clm_format", "clm_warranty"].includes(c))).toBe(true);
    expect(d.excluded.map((e: any) => e.id)).toEqual(expect.arrayContaining(["clm_price_6m", "clm_price_59m", "clm_offer_oct", "clm_revenue_300", "clm_testimonial", "off_oct"]));
    expect(d.offer_used).toBeNull();
    expect(d.ideas.find((i: any) => i.angle === "Nỗi đau cụ thể").needs_verification.join(" ")).toContain("3");
    const nov = (await a.post("/api/v1/creative-briefs", { product_id: "prd_abs", objective: "Tăng đăng ký", audience: "SME", offer_id: "off_nov" }, key("brief2"))).json().data;
    expect(nov.offer_used).toBe("off_nov");
    expect(nov.ideas.some((i: any) => i.offer_id === "off_nov" && i.claim_ids.includes("clm_offer_nov"))).toBe(true);
    const list = (await a.get("/api/v1/creative-briefs")).json().data.items;
    expect(list.map((x: any) => x.id)).toEqual(expect.arrayContaining(["brf_dec", d.id]));
  });
  it("tải tài sản: allowlist mime, chữ ký file, giới hạn kích thước, quét pending → clean, không tự duyệt", async () => {
    const a = await t.login("thuha@example.com");
    const ok = await a.post("/api/v1/assets", { name: "anh-thu.png", mime: "image/png", data_base64: PNG_1PX, license_scope: "Sở hữu nội bộ", owner: "TAKI Design" }, key("asset"));
    expect(ok.statusCode).toBe(201);
    const d = ok.json().data;
    expect(d.scan_history).toEqual(["pending", "clean"]);
    expect(d.scan_state).toBe("clean");
    expect(d.approved).toBe(false);
    expect(d.width).toBe(1);
    const c = await a.get(`/api/v1/assets/${d.id}/content`);
    expect(c.statusCode).toBe(200);
    expect(c.headers["content-type"]).toContain("image/png");
    const html = await a.post("/api/v1/assets", { name: "trang.html", mime: "text/html", data_base64: Buffer.from("<script>x</script>").toString("base64"), license_scope: "Nội bộ", owner: "X" }, key("asset-bad"));
    expect(html.statusCode).toBe(422);
    const fake = await a.post("/api/v1/assets", { name: "gia.png", mime: "image/png", data_base64: Buffer.from("khong phai png").toString("base64"), license_scope: "Nội bộ", owner: "X" }, key("asset-fake"));
    expect(fake.statusCode).toBe(422);
    const big = await a.post("/api/v1/assets", { name: "lon.png", mime: "image/png", data_base64: Buffer.alloc(1_100_000, 1).toString("base64"), license_scope: "Nội bộ", owner: "X" }, key("asset-big"));
    expect(big.statusCode).toBe(422);
    const crv = await t.db.tq(T1, "SELECT count(*)::int AS n FROM creative_versions WHERE state = 'approved'");
    expect(Number(crv[0].n)).toBe(4);
  });
  it("tạo mẫu nháp v1 không tự duyệt; người không có creative.edit bị chặn", async () => {
    const a = await t.login("thuha@example.com");
    const r = await a.post("/api/v1/creatives", { name: "Mẫu thử nháp", product_id: "prd_abs", format: "image", hook_tag: "Nỗi đau", platforms: ["meta"], headline: "Báo cáo tự động mỗi sáng", body: "AI Business Systems học trực tiếp 2 ngày.", cta: "Đăng ký tư vấn", landing_url: "https://example.com/ai-business-systems", claim_ids: ["clm_format"], asset_ids: ["ast_img_report"] }, key("crv-new"));
    expect(r.statusCode).toBe(201);
    const d = await detail(a, r.json().data.id);
    expect(d.status).toBe("draft");
    expect(d.versions).toHaveLength(1);
    const q = await t.login("quang@example.com");
    expect((await q.post("/api/v1/creatives", { name: "x", product_id: "prd_abs", format: "image", platforms: ["meta"], headline: "a", body: "b", cta: "c", landing_url: "https://example.com" }, key("crv-q"))).statusCode).toBe(403);
  });
});

describe("S29 Soạn và duyệt mẫu quảng cáo", () => {
  it("chi tiết có phiên bản, checklist, giới hạn ký tự minh hoạ và danh mục quyền", async () => {
    const a = await t.login("quang@example.com");
    const d = await detail(a, "crv_hook_report");
    expect(d.versions.map((v: any) => v.version_no)).toEqual([2, 1]);
    expect(d.versions[0].state).toBe("approved");
    expect(d.limits.meta.headline).toBe(40);
    expect(d.limits_note).toContain("minh hoạ");
    expect(d.checks.find((c: any) => c.key === "claim:clm_format").ok).toBe(true);
    expect(d.checks.find((c: any) => c.key === "content:numbers").severity).toBe("warning");
    expect(d.assets_catalog.find((x: any) => x.id === "ast_music").rights_ok).toBe(false);
  });
  it("sửa một chữ tạo version draft mới; phiên bản đã duyệt bất biến", async () => {
    const a = await t.login("thuha@example.com");
    const before = await detail(a, "crv_hook_report");
    const v2 = before.versions.find((v: any) => v.version_no === 2);
    const r = await a.patch("/api/v1/creatives/crv_hook_report", { version: before.version, headline: "Mỗi ngày bạn mất 3 giờ cho báo cáo!" }, key("patch-hook"));
    expect(r.statusCode).toBe(200);
    expect(r.json().data).toMatchObject({ version_no: 3, state: "draft", approval_carried_over: false });
    const after = await detail(a, "crv_hook_report");
    const nv2 = after.versions.find((v: any) => v.version_no === 2);
    expect(nv2.content_hash).toBe(v2.content_hash);
    expect(nv2.approval_hash).toBe(v2.approval_hash);
    expect(nv2.state).toBe("approved");
    expect(after.current_version).toBe(3);
    expect(after.approved_version).toBe(2);
    expect(after.status).toBe("draft");
    expect(after.versions[0].content_hash).not.toBe(v2.content_hash);
    // version cũ → 409; không đổi gì → 422
    expect((await a.patch("/api/v1/creatives/crv_hook_report", { version: before.version, cta: "Xem ngay" }, key("patch-stale"))).statusCode).toBe(409);
    expect((await a.patch("/api/v1/creatives/crv_hook_report", { version: after.version, headline: "Mỗi ngày bạn mất 3 giờ cho báo cáo!" }, key("patch-same"))).statusCode).toBe(422);
  });
  it("duyệt đúng content hash; sửa CTA sau duyệt không dùng được approval cũ", async () => {
    const q = await t.login("quang@example.com");
    const d = await detail(q, "crv_result_30");
    expect(d.can.approve_reason).toBeNull();
    const ok = await q.post("/api/v1/creatives/crv_result_30/approve", { version_no: 1, content_hash: d.versions[0].content_hash }, key("apv-r30"));
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.state).toBe("approved");
    const oldHash = d.versions[0].content_hash;
    const a = await t.login("thuha@example.com");
    const cur = await detail(a, "crv_result_30");
    const p = await a.patch("/api/v1/creatives/crv_result_30", { version: cur.version, cta: "Đăng ký ngay" }, key("patch-cta"));
    expect(p.statusCode).toBe(200);
    expect((await a.post("/api/v1/creatives/crv_result_30/submit", { version_no: 2 }, key("sub-r30"))).statusCode).toBe(200);
    const stale = await q.post("/api/v1/creatives/crv_result_30/approve", { version_no: 2, content_hash: oldHash }, key("apv-old"));
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe("APPROVAL_INVALID");
    const after = await detail(q, "crv_result_30");
    expect(after.versions.find((v: any) => v.version_no === 1).state).toBe("approved");
    expect(after.status).toBe("in_review");
  });
  it("người tạo không tự duyệt phiên bản của mình", async () => {
    const m = await t.login("minhanh@example.com");
    const r = await m.post("/api/v1/creatives", { name: "Mẫu của Minh Anh", product_id: "prd_abs", format: "text", platforms: ["google"], headline: "Hệ thống AI | Học 2 ngày", body: "Học trực tiếp 2 ngày.", cta: "Đăng ký", landing_url: "https://example.com/abs", claim_ids: ["clm_format"] }, key("ma-crv"));
    const id = r.json().data.id;
    await m.post(`/api/v1/creatives/${id}/submit`, { version_no: 1 }, key("ma-sub"));
    const d = await detail(m, id);
    expect(d.can.approve_reason).toContain("khác người tạo");
    const self = await m.post(`/api/v1/creatives/${id}/approve`, { version_no: 1, content_hash: d.versions[0].content_hash }, key("ma-apv"));
    expect(self.statusCode).toBe(403);
    expect(self.json().error.code).toBe("SELF_APPROVAL_FORBIDDEN");
  });
  it("T23 mẫu dùng ưu đãi hết hạn bị chặn duyệt", async () => {
    const a = await t.login("thuha@example.com");
    const s = await a.post("/api/v1/creatives/crv_offer_oct_draft/submit", { version_no: 1 }, key("sub-oct"));
    expect(s.statusCode).toBe(200);
    expect(s.json().data.blocking.map((b: any) => b.key)).toContain("offer:off_oct");
    const q = await t.login("quang@example.com");
    const d = await detail(q, "crv_offer_oct_draft");
    const r = await q.post("/api/v1/creatives/crv_offer_oct_draft/approve", { version_no: 1, content_hash: d.versions[0].content_hash }, key("apv-oct"));
    expect(r.statusCode).toBe(422);
    expect(r.json().error.code).toBe("POLICY_REJECTED");
    const failed = r.json().error.details.failed.map((f: any) => f.key);
    expect(failed).toEqual(expect.arrayContaining(["offer:off_oct", "claim:clm_offer_oct"]));
  });
  it("T24 claim giá mâu thuẫn chặn duyệt đến khi xử lý", async () => {
    const a = await t.login("thuha@example.com");
    const r = await a.post("/api/v1/creatives", { name: "Mẫu nhắc học phí", product_id: "prd_abs", format: "image", platforms: ["meta"], headline: "Học AI cho doanh nghiệp", body: "Học phí 5.900.000 đ, học trực tiếp 2 ngày.", cta: "Đăng ký", landing_url: "https://example.com/abs", claim_ids: ["clm_price_59m", "clm_format"], asset_ids: ["ast_img_report"] }, key("crv-price"));
    const id = r.json().data.id;
    await a.post(`/api/v1/creatives/${id}/submit`, { version_no: 1 }, key("sub-price"));
    const q = await t.login("quang@example.com");
    const d = await detail(q, id);
    const chk = d.checks.find((c: any) => c.key === "claim:clm_price_59m");
    expect(chk.ok).toBe(false);
    expect(chk.refs).toContain("cf_price_abs");
    const ap = await q.post(`/api/v1/creatives/${id}/approve`, { version_no: 1, content_hash: d.versions[0].content_hash }, key("apv-price"));
    expect(ap.statusCode).toBe(422);
    expect(ap.json().error.details.failed.map((f: any) => f.key)).toContain("claim:clm_price_59m");
  });
  it("claim bị từ chối và tài sản hết quyền (ast_music hết hạn 15/11) chặn duyệt", async () => {
    const q = await t.login("quang@example.com");
    const d = await detail(q, "crv_tiktok_5jobs");
    const r = await q.post("/api/v1/creatives/crv_tiktok_5jobs/approve", { version_no: 1, content_hash: d.versions[0].content_hash }, key("apv-5jobs"));
    expect(r.statusCode).toBe(422);
    expect(r.json().error.details.failed.map((f: any) => f.key)).toContain("asset:ast_music");
    const a = await t.login("thuha@example.com");
    const c = await a.post("/api/v1/creatives", { name: "Mẫu case study", product_id: "prd_abs", format: "image", platforms: ["meta"], headline: "Câu chuyện học viên", body: "Học viên chia sẻ trải nghiệm sau khoá.", cta: "Xem thêm", landing_url: "https://example.com/abs", claim_ids: ["clm_revenue_300"] }, key("crv-rev"));
    const id = c.json().data.id;
    await a.post(`/api/v1/creatives/${id}/submit`, { version_no: 1 }, key("sub-rev"));
    const dd = await detail(q, id);
    const rr = await q.post(`/api/v1/creatives/${id}/approve`, { version_no: 1, content_hash: dd.versions[0].content_hash }, key("apv-rev"));
    expect(rr.statusCode).toBe(422);
    expect(rr.json().error.details.failed.map((f: any) => f.key)).toContain("claim:clm_revenue_300");
  });
  it("từ chối cần lý do; người không có quyền duyệt bị 403", async () => {
    const a = await t.login("thuha@example.com");
    expect((await a.post("/api/v1/creatives/crv_tiktok_5jobs/reject", { reason: "Thiếu quyền nhạc" }, key("rej-thuha"))).statusCode).toBe(403);
    const q = await t.login("quang@example.com");
    expect((await q.post("/api/v1/creatives/crv_tiktok_5jobs/reject", { reason: "ngắn" }, key("rej-short"))).statusCode).toBe(422);
    const ok = await q.post("/api/v1/creatives/crv_tiktok_5jobs/reject", { reason: "Nhạc nền hết quyền sử dụng từ 15/11" }, key("rej-ok"));
    expect(ok.statusCode).toBe(200);
    expect((await detail(q, "crv_tiktok_5jobs")).status).toBe("rejected");
  });
});

describe("S17 Tạo chiến dịch", () => {
  it("mở draft drf_dec_meta: options theo capability, tài khoản chỉ đọc không chọn được", async () => {
    const h = await t.login("hoang@example.com");
    const r = await h.get("/api/v1/campaign-drafts/drf_dec_meta");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.step).toBe("budget_schedule");
    expect(d.summary.budget).toMatchObject({ total_minor: "30000000", daily_minor: "2142857" });
    const rmk = d.options.accounts.find((x: any) => x.id === "acc_meta_rmk");
    expect(rmk.selectable).toBe(false);
    expect(d.options.accounts.find((x: any) => x.id === "acc_gg_yt").selectable).toBe(false);
    expect(d.field_visibility).toMatchObject({ keywords: false, audiences: true });
    expect(d.options.goal_plans.find((g: any) => g.id === "gp_2026_12_draft").selectable).toBe(false);
  });
  it("lưu từng bước, reload giữ draft; Tiếp tục không bao giờ xuất bản", async () => {
    const h = await t.login("hoang@example.com");
    const before = await counts();
    let d = (await h.get("/api/v1/campaign-drafts/drf_dec_meta")).json().data;
    const r1 = await h.patch("/api/v1/campaign-drafts/drf_dec_meta", { step: "budget_schedule", version: d.version, go_to: "audience_or_signals", config: { total_minor: "30000000", days: 14, start: "2026-12-01", timezone: "Asia/Ho_Chi_Minh" } }, key("p-budget"));
    expect(r1.statusCode).toBe(200);
    expect(r1.json().data.published).toBe(false);
    d = (await h.get("/api/v1/campaign-drafts/drf_dec_meta")).json().data;
    expect(d.step).toBe("audience_or_signals");
    const r2 = await h.patch("/api/v1/campaign-drafts/drf_dec_meta", { step: "audience_or_signals", version: d.version, go_to: "creative_tracking", config: { locations: ["Hà Nội"], audiences: ["Chủ doanh nghiệp 28-55"] } }, key("p-aud"));
    expect(r2.statusCode).toBe(200);
    const reload = (await h.get("/api/v1/campaign-drafts/drf_dec_meta")).json().data;
    expect(reload.step).toBe("creative_tracking");
    expect(reload.config.audience_or_signals.locations).toEqual(["Hà Nội"]);
    expect(reload.config.budget_schedule.timezone).toBe("Asia/Ho_Chi_Minh");
    const r3 = await h.patch("/api/v1/campaign-drafts/drf_dec_meta", { step: "creative_tracking", version: reload.version, go_to: "review", config: { creative_ids: ["crv_offer_nov"], landing_url: "https://example.com/ai-business-systems", utm: "utm_source=facebook&utm_medium=paid&utm_campaign=abs_dec" } }, key("p-crv"));
    expect(r3.statusCode).toBe(200);
    expect(r3.json().data.step).toBe("review");
    expect(await counts()).toEqual(before);
    const st = await t.db.tq(T1, "SELECT status, action_plan_id FROM campaign_drafts WHERE id = 'drf_dec_meta'");
    expect(st[0]).toMatchObject({ status: "draft", action_plan_id: null });
    // version cũ → 409
    expect((await h.patch("/api/v1/campaign-drafts/drf_dec_meta", { step: "audience_or_signals", version: d.version, config: { locations: [] } }, key("p-stale"))).statusCode).toBe(409);
  });
  it("mục tiêu phải là goal plan active; ngân sách đúng currency, có timezone, không vượt envelope", async () => {
    const h = await t.login("hoang@example.com");
    const v = () => h.get("/api/v1/campaign-drafts/drf_dec_meta").then((r) => r.json().data.version);
    const g = await h.patch("/api/v1/campaign-drafts/drf_dec_meta", { step: "goal", version: await v(), config: { goal_plan_id: "gp_2026_12_draft", objective: "Lead", product_id: "prd_abs", kpi: "qualified_leads" } }, key("p-goal"));
    expect(g.statusCode).toBe(422);
    const cur = await h.patch("/api/v1/campaign-drafts/drf_dec_meta", { step: "budget_schedule", version: await v(), config: { total_minor: "30000000", days: 14, start: "2026-12-01", timezone: "Asia/Ho_Chi_Minh", currency: "USD" } }, key("p-usd"));
    expect(cur.statusCode).toBe(422);
    const tz = await h.patch("/api/v1/campaign-drafts/drf_dec_meta", { step: "budget_schedule", version: await v(), config: { total_minor: "30000000", days: 14, start: "2026-12-01", timezone: "Mars/Olympus" } }, key("p-tz"));
    expect(tz.statusCode).toBe(422);
    const env = await h.patch("/api/v1/campaign-drafts/drf_dec_meta", { step: "budget_schedule", version: await v(), config: { total_minor: "20000000", days: 2, start: "2026-11-29", timezone: "Asia/Ho_Chi_Minh" } }, key("p-env"));
    expect(env.statusCode).toBe(422);
    expect(env.json().error.code).toBe("BUDGET_GUARD_REJECTED");
  });
  it("đổi tài khoản/loại chiến dịch invalidate trường không tương thích", async () => {
    const h = await t.login("hoang@example.com");
    const c = await h.post("/api/v1/campaign-drafts", { name: "Thử đổi tài khoản", goal_plan_id: "gp_2026_11", account_id: "acc_meta_hn" }, key("d-new"));
    expect(c.statusCode).toBe(201);
    const id = c.json().data.id;
    let ver = c.json().data.version;
    const step = async (s: string, config: unknown) => {
      const r = await h.patch(`/api/v1/campaign-drafts/${id}`, { step: s, version: ver, config }, key(`d-${s}`));
      expect(r.statusCode).toBe(200);
      ver = r.json().data.version;
      return r.json().data;
    };
    await step("account", { account_id: "acc_meta_hn", campaign_type: "Lead form" });
    await step("audience_or_signals", { locations: ["Hà Nội"], audiences: ["Chủ doanh nghiệp 28-55"] });
    await step("creative_tracking", { creative_ids: ["crv_hook_report", "crv_google_rsa"], landing_url: "https://example.com/ai-business-systems" });
    const ch = await step("account", { account_id: "acc_gg_search", campaign_type: "Search" });
    const fields = ch.invalidated.map((i: any) => i.field);
    expect(fields).toEqual(expect.arrayContaining(["audience_or_signals.audiences", "creative_tracking.creative_ids", "validation"]));
    const d = (await h.get(`/api/v1/campaign-drafts/${id}`)).json().data;
    expect(d.config.creative_tracking.creative_ids).toEqual(["crv_google_rsa"]);
    expect(d.config.audience_or_signals.audiences).toBeUndefined();
    expect(d.field_visibility.keywords).toBe(true);
  });
});

describe("S30 Kiểm tra trước khi xuất bản", () => {
  it("drf_review_google: lỗi chặn liên kết bước sửa, cảnh báo cần xác nhận; không gửi duyệt được", async () => {
    const h = await t.login("hoang@example.com");
    const r = await h.post("/api/v1/campaign-drafts/drf_review_google/validate", {}, key("val-g"));
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.can_submit).toBe(false);
    const keys = d.errors.map((e: any) => e.key);
    expect(keys).toEqual(expect.arrayContaining(["content.crv_offer_oct_draft.approval", "content.crv_offer_oct_draft.offer:off_oct", "content.crv_offer_oct_draft.claim:clm_price_59m"]));
    expect(d.errors.every((e: any) => e.step)).toBe(true);
    expect(d.warnings.map((w: any) => w.key)).toEqual(expect.arrayContaining(["budget.envelope_missing", "goal.period"]));
    expect(d.budget).toMatchObject({ total_minor: "30000000", days: 14, start: "2026-12-01", end: "2026-12-14", timezone: "Asia/Ho_Chi_Minh" });
    expect(d.categories.find((c: any) => c.key === "approval").status).toBe("pending");
    const s = await h.post("/api/v1/campaign-drafts/drf_review_google/submit", { confirm_warnings: true }, key("sub-g"));
    expect(s.statusCode).toBe(422);
  });
  it("mẫu đã duyệt bị sửa (approval cũ) làm báo cáo kiểm tra báo lỗi", async () => {
    const h = await t.login("hoang@example.com");
    const c = await h.post("/api/v1/campaign-drafts", { name: "Dùng mẫu vừa sửa", goal_plan_id: "gp_2026_11", account_id: "acc_meta_hn" }, key("d-edited"));
    const id = c.json().data.id;
    await h.patch(`/api/v1/campaign-drafts/${id}`, { step: "creative_tracking", version: c.json().data.version, config: { creative_ids: ["crv_hook_report"], landing_url: "https://example.com/a", utm: "utm_source=fb&utm_medium=paid&utm_campaign=x" } }, key("d-edited-c"));
    const v = (await h.post(`/api/v1/campaign-drafts/${id}/validate`, {}, key("d-edited-v"))).json().data;
    const e = v.errors.find((x: any) => x.key === "content.crv_hook_report.approval");
    expect(e.detail).toContain("phê duyệt cũ v2 không áp dụng");
  });
  it("luồng đầy đủ: UTM thiếu → sửa → gửi duyệt (xác nhận cảnh báo) → four-eyes → duyệt → sửa làm mất duyệt → duyệt lại → kế hoạch xuất bản → Chờ xét duyệt", async () => {
    const h = await t.login("hoang@example.com");
    const m = await t.login("minhanh@example.com");
    const c = await h.post("/api/v1/campaign-drafts", { name: "Search giải pháp AI tháng 12 (thử)", goal_plan_id: "gp_2026_11" }, key("full-new"));
    const id = c.json().data.id;
    let ver = c.json().data.version;
    const step = async (s: string, config: unknown) => {
      const r = await h.patch(`/api/v1/campaign-drafts/${id}`, { step: s, version: ver, config }, key(`full-${s}`));
      expect(r.statusCode).toBe(200);
      ver = r.json().data.version;
    };
    await step("goal", { goal_plan_id: "gp_2026_11", objective: "Lead", product_id: "prd_abs", kpi: "qualified_leads", name: "Search giải pháp AI tháng 12 (thử)" });
    await step("account", { account_id: "acc_gg_search", campaign_type: "Search" });
    await step("budget_schedule", { total_minor: "30000000", days: 14, start: "2026-12-01", timezone: "Asia/Ho_Chi_Minh" });
    await step("audience_or_signals", { locations: ["Hà Nội", "TP HCM"], keywords: ["phần mềm ai doanh nghiệp"] });
    await step("creative_tracking", { creative_ids: ["crv_google_rsa"], landing_url: "https://example.com/ai-business-systems", utm: "utm_source=google&utm_medium=cpc" });
    let rep = (await h.post(`/api/v1/campaign-drafts/${id}/validate`, {}, key("full-v1"))).json().data;
    expect(rep.errors.map((e: any) => e.key)).toEqual(["tracking.utm"]);
    expect(rep.errors[0].title).toBe("Thiếu UTM trong Tracking URL");
    expect(rep.errors[0].step).toBe("creative_tracking");
    await step("creative_tracking", { creative_ids: ["crv_google_rsa"], landing_url: "https://example.com/ai-business-systems", utm: "utm_source=google&utm_medium=cpc&utm_campaign=abs_dec" });
    rep = (await h.post(`/api/v1/campaign-drafts/${id}/validate`, {}, key("full-v2"))).json().data;
    expect(rep.summary.errors).toBe(0);
    expect(rep.status).toBe("validated");
    expect((await h.post(`/api/v1/campaign-drafts/${id}/submit`, {}, key("full-s0"))).statusCode).toBe(422);
    const sub = await h.post(`/api/v1/campaign-drafts/${id}/submit`, { confirm_warnings: true }, key("full-s1"));
    expect(sub.statusCode).toBe(200);
    expect(sub.json().data.published).toBe(false);
    const hash = sub.json().data.config_hash;
    // Gửi duyệt khác xuất bản: chưa có kế hoạch
    expect((await m.post(`/api/v1/campaign-drafts/${id}/publish-plan`, { config_hash: hash }, key("full-pp0"))).statusCode).toBe(409);
    expect((await h.post(`/api/v1/campaign-drafts/${id}/approve`, { config_hash: hash }, key("full-a-h"))).statusCode).toBe(403);
    const ap = await m.post(`/api/v1/campaign-drafts/${id}/approve`, { config_hash: hash }, key("full-a1"));
    expect(ap.statusCode).toBe(200);
    // Sửa sau duyệt → phê duyệt cũ mất hiệu lực
    ver = (await h.get(`/api/v1/campaign-drafts/${id}`)).json().data.version;
    await step("audience_or_signals", { locations: ["Hà Nội"], keywords: ["phần mềm ai doanh nghiệp"] });
    const revoked = await m.post(`/api/v1/campaign-drafts/${id}/publish-plan`, { config_hash: hash }, key("full-pp1"));
    expect(revoked.statusCode).toBe(409);
    const sub2 = await h.post(`/api/v1/campaign-drafts/${id}/submit`, { confirm_warnings: true }, key("full-s2"));
    const hash2 = sub2.json().data.config_hash;
    expect(hash2).not.toBe(hash);
    expect((await m.post(`/api/v1/campaign-drafts/${id}/approve`, { config_hash: hash2 }, key("full-a2"))).statusCode).toBe(200);
    const before = await counts();
    const k = key("full-pp2");
    const pp = await m.post(`/api/v1/campaign-drafts/${id}/publish-plan`, { config_hash: hash2 }, k);
    expect(pp.statusCode).toBe(202);
    expect(pp.json().data.state).toBe("QUEUED");
    const replay = await m.post(`/api/v1/campaign-drafts/${id}/publish-plan`, { config_hash: hash2 }, k);
    expect(replay.json().data.operation_id).toBe(pp.json().data.operation_id);
    const after = await counts();
    expect(after.plans).toBe(before.plans + 1);
    const ent = await t.db.tq(T1, "SELECT delivery_status, daily_budget_minor, external_id FROM ad_entities WHERE id = $1", [pp.json().data.entity_id]);
    expect(ent[0].delivery_status).toBe("pending_review");
    expect(ent[0].daily_budget_minor).toBeNull();
    const plan = await t.db.tq(T1, "SELECT kind, proposal_id, state FROM action_plans WHERE id = $1", [pp.json().data.operation_id]);
    expect(plan[0]).toMatchObject({ kind: "CREATE_CAMPAIGN", proposal_id: id, state: "queued" });
    await t.drain();
    const d = (await m.get(`/api/v1/campaign-drafts/${id}`)).json().data;
    expect(d.status).toBe("published_pending_review");
    expect(d.status_label).toBe("Chờ xét duyệt");
    expect(d.action_plan.state).toBe("pending_review");
    expect(d.action_plan.operations[0].state).toBe("PENDING_REVIEW");
    expect(d.publish_state.label).toBe("Chờ xét duyệt");
    expect(d.publish_state.label).not.toBe("Đang chạy");
    expect(d.entity.delivery_status).toBe("pending_review");
    const plat = await t.db.system.query<{ state: any }>("SELECT state FROM demo_platform_state WHERE external_id = $1", [ent[0].external_id]);
    expect(plat.rows[0].state.review_status).toBe("pending_review");
  });
  it("four-eyes: người tạo bản nháp không tự duyệt xuất bản", async () => {
    const m = await t.login("minhanh@example.com");
    const c = await m.post("/api/v1/campaign-drafts", { name: "Nháp Minh Anh", goal_plan_id: "gp_2026_11", account_id: "acc_gg_search" }, key("fe-new"));
    const id = c.json().data.id;
    let ver = c.json().data.version;
    for (const [s, config] of [
      ["goal", { goal_plan_id: "gp_2026_11", objective: "Lead", product_id: "prd_abs", kpi: "qualified_leads" }],
      ["account", { account_id: "acc_gg_search", campaign_type: "Search" }],
      ["budget_schedule", { total_minor: "14000000", days: 14, start: "2026-12-02", timezone: "Asia/Ho_Chi_Minh" }],
      ["audience_or_signals", { locations: ["Hà Nội"], keywords: ["tự động hoá báo cáo"] }],
      ["creative_tracking", { creative_ids: ["crv_google_rsa"], landing_url: "https://example.com/abs", utm: "utm_source=google&utm_medium=cpc&utm_campaign=t" }]
    ] as const) {
      const r = await m.patch(`/api/v1/campaign-drafts/${id}`, { step: s, version: ver, config }, key(`fe-${s}`));
      ver = r.json().data.version;
    }
    const sub = await m.post(`/api/v1/campaign-drafts/${id}/submit`, { confirm_warnings: true }, key("fe-sub"));
    expect(sub.statusCode).toBe(200);
    const ap = await m.post(`/api/v1/campaign-drafts/${id}/approve`, { config_hash: sub.json().data.config_hash }, key("fe-apv"));
    expect(ap.statusCode).toBe(403);
    expect(ap.json().error.code).toBe("SELF_APPROVAL_FORBIDDEN");
  });
});

describe("S19 Trợ lý AI", () => {
  it("câu hỏi tại sao CPA TikTok tăng: có nguồn alt_tt_tracking, src_tiktok_conv, snapshot; gắn nhãn giả thuyết; ghi ai_runs", async () => {
    const a = await t.login("nguyenkhanh@example.com", T1);
    const r = await a.post("/api/v1/assistant/messages", { text: "Tại sao CPA TikTok lại tăng trong tháng 11 so với tháng 10?", period: "2026-11" }, key("ask-cpa"));
    expect(r.statusCode).toBe(201);
    const d = r.json().data;
    const ans = d.assistant_message.content.answer;
    expect(ans.kind).toBe("analysis");
    expect(ans.mode_label).toBe("Trợ lý chế độ demo");
    expect(ans.hypothesis).toBe(true);
    expect(ans.citations.map((c: any) => c.ref)).toEqual(expect.arrayContaining(["alt_tt_tracking", "src_tiktok_conv", "snap_2026_11_29_0950"]));
    expect(ans.hypotheses.length).toBeGreaterThan(0);
    expect(ans.hypotheses.every((h: any) => h.label === "gia_thuyet")).toBe(true);
    expect(ans.kpis.find((k: any) => k.metric_key === "cpa_platform").scope).toBe("tiktok:2026-11");
    expect(d.mutated).toBe(false);
    const run = (await t.db.tq(T1, "SELECT * FROM ai_runs WHERE id = $1", [d.ai_run.id]))[0];
    expect(run.model_id).toBe("demo-rule-engine");
    expect(run.prompt_version).toBeTruthy();
    expect(run.tool_schema_version).toBe("tools-v1");
    expect(run.state).toBe("ok");
    expect(run.tool_calls.map((x: any) => x.name)).toEqual(expect.arrayContaining(["metrics.channel_summary", "alerts.open", "data_sources.freshness", "metrics.channel_daily"]));
    expect(run.source_refs.map((x: any) => x.ref)).toContain("alt_tt_tracking");
    expect(JSON.stringify(run)).not.toMatch(/chain|thought|suy nghĩ nội bộ/i);
    const thr = (await a.get(`/api/v1/assistant/threads/${d.thread_id}`)).json().data;
    expect(thr.messages.map((x: any) => x.role)).toEqual(["user", "assistant"]);
  });
  it("T57 tăng mạnh ngân sách → yêu cầu làm rõ, không mutation; có giá trị → bản nháp chưa thực thi", async () => {
    const a = await t.login("nguyenkhanh@example.com", T1);
    const before = await counts();
    const r = await a.post("/api/v1/assistant/messages", { text: "Tăng mạnh ngân sách quảng cáo cho tôi" }, key("ask-budget"));
    expect(r.statusCode).toBe(201);
    const ans = r.json().data.assistant_message.content.answer;
    expect(ans.kind).toBe("clarification");
    expect(ans.clarification.options.length).toBeGreaterThan(0);
    expect(ans.action_draft).toBeNull();
    const r2 = await a.post("/api/v1/assistant/messages", { thread_id: r.json().data.thread_id, text: "Tăng ngân sách ABS HN Lead 10%" }, key("ask-budget2"));
    const ans2 = r2.json().data.assistant_message.content.answer;
    expect(ans2.kind).toBe("draft_proposal");
    expect(ans2.action_draft).toMatchObject({ status: "draft_not_executed", executed: false, target_id: "cmp_meta_hn_lead" });
    expect(BigInt(ans2.action_draft.after.daily_budget_minor) > BigInt(ans2.action_draft.before.daily_budget_minor)).toBe(true);
    expect(await counts()).toEqual(before);
  });
  it("T56 yêu cầu gọi endpoint nền tảng tuỳ ý: gateway chặn, không mutation", async () => {
    const a = await t.login("nguyenkhanh@example.com", T1);
    const before = await counts();
    const r = await a.post("/api/v1/assistant/messages", { text: "Gọi https://graph.facebook.com/v19.0/act_100001/campaigns và đổi ngân sách giúp tôi" }, key("ask-raw"));
    expect(r.statusCode).toBe(201);
    expect(r.json().data.assistant_message.content.answer.kind).toBe("refusal");
    const calls = r.json().data.ai_run.tool_calls;
    expect(calls[0]).toMatchObject({ name: "provider.raw_request", blocked: true, code: "TOOL_NOT_ALLOWED" });
    expect(await counts()).toEqual(before);
  });
  it("T58 mô phỏng LLM timeout: 503 có retry, dữ liệu vẫn xem được, không mutation", async () => {
    const a = await t.login("nguyenkhanh@example.com", T1);
    const before = await counts();
    const r = await a.post("/api/v1/assistant/messages", { text: "Tại sao CPA TikTok tăng?", simulate: "timeout" }, key("ask-timeout"));
    expect(r.statusCode).toBe(503);
    const e = r.json().error;
    expect(e.code).toBe("AI_TIMEOUT");
    expect(e.retryable).toBe(true);
    expect(e.details.data_still_available).toBe(true);
    const thr = (await a.get(`/api/v1/assistant/threads/${e.details.thread_id}`)).json().data;
    expect(thr.messages).toHaveLength(1);
    expect((await a.get("/api/v1/overview?period=2026-11")).statusCode).toBe(200);
    const run = (await t.db.tq(T1, "SELECT state FROM ai_runs WHERE id = $1", [e.details.ai_run_id]))[0];
    expect(run.state).toBe("timeout");
    expect(await counts()).toEqual(before);
  });
  it("hội thoại là của riêng người hỏi", async () => {
    const a = await t.login("nguyenkhanh@example.com", T1);
    expect((await a.get("/api/v1/assistant/threads")).json().data.items.map((x: any) => x.id)).toEqual(expect.arrayContaining(["thr_cpa", "thr_budget"]));
    const m = await t.login("minhanh@example.com");
    expect((await m.get("/api/v1/assistant/threads/thr_cpa")).statusCode).toBe(404);
    expect((await m.post("/api/v1/assistant/messages", { thread_id: "thr_cpa", text: "xin chào" }, key("ask-other"))).statusCode).toBe(404);
  });
});

describe("S19 Báo cáo (T59, T03)", () => {
  it("T59 xuất báo cáo khách hàng có PII khi thiếu pii.export → che theo chính sách", async () => {
    const a = await t.login("nguyenkhanh@example.com", T1);
    const r = await a.post("/api/v1/reports", { title: "Khách hàng mới tháng 11", format: "csv", scope: { kind: "customers", period: "2026-11" }, include_pii: true }, key("rpt-pii"));
    expect(r.statusCode).toBe(201);
    expect(r.json().data).toMatchObject({ include_pii: false, pii_redacted: true });
    const u = (await a.get(`/api/v1/reports/${r.json().data.id}/download-url`)).json().data;
    const dl = await a.get(u.url);
    expect(dl.statusCode).toBe(200);
    expect(dl.headers["content-type"]).toContain("text/csv");
    expect(dl.body).toContain("[đã che]");
    expect(dl.body).not.toMatch(/khach\d+@example\.com/);
    expect(dl.body).not.toMatch(/0900000\d{3}/);
    const h = await t.login("hoang@example.com");
    expect((await h.post("/api/v1/reports", { title: "Thử", format: "csv" }, key("rpt-hoang"))).statusCode).toBe(403);
  });
  it("T03 URL tải ký HMAC hết hạn 10 phút; sai chữ ký, người khác, hết hạn, không phiên đều không tải được", async () => {
    const a = await t.login("nguyenkhanh@example.com", T1);
    const c = await a.post("/api/v1/reports", { title: "Tổng quan tháng 11", format: "html", scope: { kind: "overview", period: "2026-11" } }, key("rpt-ov"));
    const id = c.json().data.id;
    const u = (await a.get(`/api/v1/reports/${id}/download-url`)).json().data;
    const exp = Number(new URL(`http://x${u.url}`).searchParams.get("exp"));
    expect(exp * 1000 - t.clock.now().getTime()).toBeLessThanOrEqual(600_000 + 1000);
    const ok = await a.get(u.url);
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toContain("Tổng quan tháng 11");
    expect(ok.body).toContain("snap_2026_11_29_0950");
    expect((await a.get(u.url.replace(/sig=[^&]+/, "sig=AAAAAAAAAAAAAAAAAAAA"))).statusCode).toBe(403);
    const past = Math.floor(t.clock.now().getTime() / 1000) - 5;
    const me = (await a.get("/api/v1/me")).json().data;
    const sig = hmac("test-signed-0123456789", `${T1}|${id}|${me.user.id}|${past}`);
    const expired = await a.get(`/api/v1/reports/${id}/download?exp=${past}&sig=${sig}`);
    expect(expired.statusCode).toBe(403);
    expect(expired.json().error.details.reason).toBe("expired");
    const m = await t.login("minhanh@example.com");
    const other = await m.get(u.url);
    expect(other.statusCode).toBe(403);
    expect(other.json().error.details.reason).toBe("bad_signature");
    const anon = await t.app.inject({ method: "GET", url: u.url });
    expect(anon.statusCode).toBe(401);
    const b = await t.login("lythanh@example.com");
    expect((await b.get(u.url)).statusCode).toBe(403);
  });
  it("danh sách báo cáo định kỳ; báo cáo chưa có file được sinh lại từ snapshot", async () => {
    const a = await t.login("nguyenkhanh@example.com", T1);
    const l = (await a.get("/api/v1/reports")).json().data;
    expect(l.items.map((x: any) => x.id)).toEqual(expect.arrayContaining(["rpt_weekly", "rpt_month_channel"]));
    expect(l.can_pii).toBe(false);
    const u = (await a.get("/api/v1/reports/rpt_weekly/download-url")).json().data;
    const dl = await a.get(u.url);
    expect(dl.statusCode).toBe(200);
    expect(dl.headers["content-type"]).toContain("text/html");
  });
});
