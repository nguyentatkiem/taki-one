import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, type TestApp } from "./testkit";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => t?.close());

describe("Xác thực và tenant (S21, T01, T04, T05)", () => {
  it("chưa đăng nhập → 401", async () => {
    const r = await t.app.inject({ method: "GET", url: "/api/v1/overview" });
    expect(r.statusCode).toBe(401);
    expect(r.json().error.code).toBe("UNAUTHENTICATED");
  });
  it("email không tồn tại trả thông điệp chung", async () => {
    const r = await t.app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email: "khongco@example.com" } });
    expect(r.statusCode).toBe(401);
    expect(r.json().error.message_vi).toContain("Không đăng nhập được");
  });
  it("user hai tenant phải chọn workspace rõ ràng", async () => {
    const r = await t.app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email: "nguyenkhanh@example.com", return_to: "//evil.example.com" } });
    expect(r.json().data.needs_workspace).toBe(true);
    expect(r.json().data.workspaces).toHaveLength(2);
    expect(r.json().data.return_to).toBe("/overview");
    const cookie = `taki_sid=${r.cookies.find((c) => c.name === "taki_sid")!.value}`;
    const o = await t.app.inject({ method: "GET", url: "/api/v1/overview", headers: { cookie } });
    expect(o.statusCode).toBe(403);
  });
  it("T05 header tenant giả không đổi scope server", async () => {
    const a = await t.login("lythanh@example.com");
    const r = await t.app.inject({ method: "GET", url: "/api/v1/recommendations/rec_meta_budget", headers: { cookie: a.cookie, "x-tenant-id": "tn_taki_demo" } });
    expect(r.statusCode).toBe(404);
  });
  it("T04 thu hồi membership có hiệu lực ngay ở request kế tiếp", async () => {
    const a = await t.login("nam@example.com");
    expect((await a.get("/api/v1/overview")).statusCode).toBe(200);
    await t.db.tq("tn_taki_demo", "UPDATE memberships SET status = 'revoked' WHERE id = 'mem_nam'");
    const r = await a.get("/api/v1/overview");
    expect(r.statusCode).toBe(403);
    await t.db.tq("tn_taki_demo", "UPDATE memberships SET status = 'active' WHERE id = 'mem_nam'");
  });
});

describe("S01 Tổng quan", () => {
  it("fixture: chi 120 triệu, doanh thu 600 triệu, 100 khách, đóng góp sau ads 120 triệu", async () => {
    const a = await t.login("nguyenkhanh@example.com", "tn_taki_demo");
    const r = await a.get("/api/v1/overview?period=2026-11");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    const k = Object.fromEntries(d.kpis.map((x: any) => [x.key, x.value]));
    expect(k.spend).toBe("120000000");
    expect(k.revenue_net).toBe("600000000");
    expect(k.new_customers).toBe(100);
    expect(k.contribution_after_ads).toBe("120000000");
    expect(d.secondary.qualified_leads).toBe(1000);
    expect(d.secondary.cost_per_qualified_lead_minor).toBe("120000");
    expect(d.secondary.cost_per_new_customer_minor).toBe("1200000");
    const ch = Object.fromEntries(d.channels.map((c: any) => [c.provider, c]));
    expect([ch.meta.spend_minor, ch.tiktok.spend_minor, ch.google.spend_minor]).toEqual(["60000000", "30000000", "30000000"]);
    expect([ch.meta.revenue_internal_minor, ch.tiktok.revenue_internal_minor, ch.google.revenue_internal_minor]).toEqual(["300000000", "120000000", "180000000"]);
    expect([ch.meta.new_customers, ch.tiktok.new_customers, ch.google.new_customers]).toEqual([50, 20, 30]);
    // Platform claimed tách riêng, lớn hơn doanh thu thật
    expect(BigInt(d.secondary.platform_claimed_total_minor) > 600000000n).toBe(true);
    expect(d.goal.revenue_target_minor).toBe("720000000");
    expect(r.json().meta.partial).toBe(true);
  });
  it("người chỉ có quyền brand AI Business Systems không thấy tài khoản brand khác", async () => {
    const a = await t.login("mai@example.com");
    const r = await a.get("/api/v1/overview?period=2026-11");
    const ch = Object.fromEntries(r.json().data.channels.map((c: any) => [c.provider, c]));
    expect(ch.google.spend_minor).toBe("25000000"); // không gồm Taki Academy · Search (5 triệu)
  });
});

describe("S13/S26 Đề xuất và phê duyệt", () => {
  it("chi tiết đề xuất Meta 2 triệu → 2,2 triệu là +10%, delta 200.000/ngày", async () => {
    const a = await t.login("minhanh@example.com");
    const r = await a.get("/api/v1/recommendations/rec_meta_budget");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.delta_minor).toBe("200000");
    expect(d.delta_pct).toBe(0.1);
    expect(d.can_approve_reason).toBeNull();
  });
  it("T36 sửa after sau khi gửi duyệt làm hash cũ không dùng được", async () => {
    const a = await t.login("minhanh@example.com");
    const before = (await a.get("/api/v1/recommendations/rec_google_keywords")).json().data;
    const rec = (await t.db.tq("tn_taki_demo", "SELECT version FROM recommendations WHERE id = 'rec_google_keywords'"))[0];
    const p = await a.patch("/api/v1/recommendations/rec_google_keywords", { after: { keywords: ["kw_5", "kw_6", "kw_7", "kw_9"].map((id) => ({ id, status: "paused" })) }, reason: "Giữ lại từ khoá học ai online", version: rec.version });
    expect(p.statusCode).toBe(200);
    expect(p.json().data.payload_hash).not.toBe(before.payload_hash);
    const r = await a.post("/api/v1/approvals", { proposal_id: "rec_google_keywords", decision: "approve", payload_hash: before.payload_hash }, { "idempotency-key": "approve-old-hash-001" });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe("APPROVAL_INVALID");
  });
  it("duyệt → 202 QUEUED, double-click cùng key trả cùng kết quả, worker xác minh", async () => {
    const a = await t.login("minhanh@example.com");
    const d = (await a.get("/api/v1/recommendations/rec_meta_budget")).json().data;
    const body = { proposal_id: "rec_meta_budget", decision: "approve", payload_hash: d.payload_hash };
    const r1 = await a.post("/api/v1/approvals", body, { "idempotency-key": "approve-meta-0001" });
    expect(r1.statusCode).toBe(202);
    expect(r1.json().data.state).toBe("QUEUED");
    const r2 = await a.post("/api/v1/approvals", body, { "idempotency-key": "approve-meta-0001" });
    expect(r2.statusCode).toBe(202);
    expect(r2.json().data.operation_id).toBe(r1.json().data.operation_id);
    const r3 = await a.post("/api/v1/approvals", { ...body, decision: "reject", reason: "đổi ý" }, { "idempotency-key": "approve-meta-0001" });
    expect(r3.statusCode).toBe(409);
    expect(r3.json().error.code).toBe("IDEMPOTENCY_CONFLICT");
    await t.drain();
    const after = (await a.get("/api/v1/recommendations/rec_meta_budget")).json().data;
    expect(after.state).toBe("verified");
    expect(after.action_plan.operations[0].state).toBe("VERIFIED");
    const [e] = await t.db.tq("tn_taki_demo", "SELECT daily_budget_minor FROM ad_entities WHERE id = 'cmp_meta_hn_lead'");
    expect(String(e.daily_budget_minor)).toBe("2200000");
  });
  it("T49 four-eyes: người tạo không tự duyệt", async () => {
    const a = await t.login("hoang@example.com");
    const d = (await a.get("/api/v1/recommendations/rec_google_keywords")).json().data;
    expect(d.can_approve_reason).toContain("quyền");
  });
  it("auditor không duyệt được", async () => {
    const a = await t.login("tuan@example.com");
    const r = await a.post("/api/v1/approvals", { proposal_id: "rec_google_keywords", decision: "approve", payload_hash: "x".repeat(64) }, { "idempotency-key": "auditor-try-0001" });
    expect(r.statusCode).toBe(403);
  });
});
