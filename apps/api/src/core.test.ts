/** Test lõi: đăng nhập (M01), MFA, chọn doanh nghiệp, cách ly tenant, phạm vi bản ghi, nghỉ việc thu hồi phiên, lõi nghiệp vụ thuần. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_PASSWORD } from "@taki/fixtures";
import { addBusinessMinutes, approvalTierFor, calculateQuote, foldPaymentLedger, missingCriteria, normalizeEmail, normalizePhone, routeLead, scoreLead, DEFAULT_SCORE_RULES, leadFacts, periodBounds, ratio } from "@taki/domain";
import { createTestApp, type TestApp } from "./testkit";
import { customerAccess, leadAccess, opportunityAccess } from "./lib/access";
import { buildCtx } from "./context";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

describe("M01 đăng nhập và chọn doanh nghiệp", () => {
  it("sai mật khẩu và email không tồn tại trả cùng thông điệp (không lộ tài khoản)", async () => {
    const a = await t.app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email: "minhanh@taki.demo", password: "sai" } });
    const b = await t.app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email: "khongco@taki.demo", password: "sai" } });
    expect(a.statusCode).toBe(401);
    expect(b.statusCode).toBe(401);
    expect(a.json().detail).toBe(b.json().detail);
    expect(a.json().correlation_id).toBeTruthy();
  });

  it("tài khoản bật MFA phải qua bước mã trước khi có phiên", async () => {
    const r = await t.app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email: "trung@taki.demo", password: DEMO_PASSWORD } });
    expect(r.json().data.mfa_required).toBe(true);
    expect(r.cookies.find((c) => c.name === "taki_crm_sid")).toBeUndefined();
    const bad = await t.app.inject({ method: "POST", url: "/api/v1/auth/mfa", payload: { challenge_id: r.json().data.challenge_id, code: "000000" } });
    expect(bad.statusCode).toBe(401);
  });

  it("chủ sở hữu hai doanh nghiệp phải chọn không gian; vào đúng vai trò", async () => {
    const r = await t.app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email: "quang@group.demo", password: DEMO_PASSWORD } });
    expect(r.json().data.needs_workspace).toBe(true);
    expect(r.json().data.workspaces.map((w: any) => w.tenant_id).sort()).toEqual(["tn_beta", "tn_taki"]);
    const ma = await t.login("minhanh@taki.demo");
    const me = (await ma.get("/api/v1/me")).json().data.current;
    expect(me.member.display_name).toBe("Minh Anh");
    expect(me.roles).toEqual(["sales"]);
    expect(me.scope).toBe("own");
  });

  it("nhân viên đã nghỉ việc không đăng nhập được", async () => {
    const r = await t.app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email: "khanh@taki.demo", password: DEMO_PASSWORD } });
    expect(r.statusCode).toBe(401);
  });
});

describe("Cách ly doanh nghiệp và phạm vi bản ghi", () => {
  async function ctxFor(email: string, tenantId?: string) {
    const agent = await t.login(email, { tenantId });
    const sid = agent.cookie.split("=")[1];
    const id = sid.slice(0, sid.lastIndexOf("."));
    const s = (await t.db.system.query<any>("SELECT id, user_id, tenant_id, mfa_verified_at, last_seen_at, created_at FROM sessions WHERE id = $1", [id])).rows[0];
    return buildCtx({ id: "req_test" } as any, { db: t.db, clock: t.clock, config: t.config }, { ...s, created_at: new Date(s.created_at).toISOString(), mfa_verified_at: null, last_seen_at: null });
  }

  it("RLS: truy vấn trong doanh nghiệp Beta không thấy dữ liệu TAKI", async () => {
    const taki = await t.db.tq("tn_beta", "SELECT count(*)::int AS n FROM leads WHERE id = 'lead_101'");
    expect(taki[0].n).toBe(0);
  });

  it("sales chỉ đọc bản ghi được giao; trưởng nhóm đọc cả đội; quản trị kỹ thuật không đọc nội dung khách", async () => {
    const ma = await ctxFor("minhanh@taki.demo");
    expect((await opportunityAccess(ma, "opp_102")).access).toBe("edit");
    expect((await opportunityAccess(ma, "opp_109")).access).toBe("none");
    expect((await leadAccess(ma, "lead_105")).access).toBe("none");
    const hung = await ctxFor("hung@taki.demo");
    expect((await opportunityAccess(hung, "opp_109")).access).toBe("edit");
    expect((await opportunityAccess(hung, "opp_201")).access).toBe("none");
    const huy = await (async () => {
      const agent = await t.login("huy@taki.demo");
      return agent;
    })();
    const r = await huy.get("/api/v1/me");
    expect(r.json().data.current.scope).toBe("none");
  });

  it("tài chính đọc cơ hội thắng để đối soát nhưng không sửa; CSKH chỉ thấy hồ sơ đã bàn giao", async () => {
    const linh = await ctxFor("linh@taki.demo");
    expect((await opportunityAccess(linh, "opp_101")).access).toBe("read");
    expect((await opportunityAccess(linh, "opp_102")).access).toBe("none");
    const my = await ctxFor("my@taki.demo");
    expect((await customerAccess(my, "cus_minhan")).access).toBe("none");
  });
});

describe("Lõi nghiệp vụ thuần", () => {
  it("chuẩn hoá điện thoại/email theo đặc tả mục 5", () => {
    expect(normalizePhone("0912 000 101").e164).toBe("+84912000101");
    expect(normalizePhone("+84 912-000-101").e164).toBe("+84912000101");
    expect(normalizePhone("12345").ok).toBe(false);
    expect(normalizePhone("abc").ok).toBe(false);
    expect(normalizeEmail("  An.Pham+crm@MinhAn.VN ").normalized).toBe("An.Pham+crm@minhan.vn");
    expect(normalizeEmail("khong-hop-le").ok).toBe(false);
  });

  it("ví dụ đặc tả: 80.000.000 giảm 10% còn 72.000.000 trước thuế, cần trưởng nhóm duyệt", () => {
    const r = calculateQuote({ currency: "VND", lines: [{ product_id: "p", product_version: 2, product_name: "Coaching AI", quantity: "1", unit_price: "80000000", tax_rate: "10", tax_configured: true }], order_discount_pct: "10" });
    expect(r.subtotal).toBe("80000000");
    expect(r.discount_total).toBe("8000000");
    expect(r.net_before_tax).toBe("72000000");
    expect(r.total).toBe("79200000");
    expect(approvalTierFor(r.discount_pct)).toBe("team_lead");
    expect(approvalTierFor("5")).toBe("none");
    expect(approvalTierFor("15.01")).toBe("sales_director");
  });

  it("thiếu cấu hình thuế: tổng thanh toán để trống (không tự mặc định thuế)", () => {
    const r = calculateQuote({ currency: "VND", lines: [{ product_id: "p", product_version: 1, product_name: "AI Agent", quantity: "1", unit_price: "150000000", tax_rate: null, tax_configured: false }] });
    expect(r.tax_state).toBe("not_configured");
    expect(r.total).toBeNull();
  });

  it("giảm dòng rồi giảm toàn đơn, phân bổ không lệch tổng", () => {
    const r = calculateQuote({ currency: "VND", lines: [
      { product_id: "a", product_version: 1, product_name: "A", quantity: "3", unit_price: "333333", line_discount_pct: "10", tax_rate: "10", tax_configured: true },
      { product_id: "b", product_version: 1, product_name: "B", quantity: "1", unit_price: "100001", tax_rate: "10", tax_configured: true }
    ], order_discount_amount: "50001" });
    const sumNet = r.lines.reduce((a, l) => a + Number(l.line_net), 0);
    expect(String(sumNet)).toBe(r.net_before_tax);
    expect(Number(r.subtotal) - Number(r.discount_total)).toBe(Number(r.net_before_tax));
  });

  it("SLA ngoài giờ bắt đầu ở khung làm việc kế tiếp (AC07)", () => {
    // Chủ nhật 22/11 21:16 → hạn nhận 15 phút làm việc = 08:45 Thứ Hai
    expect(addBusinessMinutes("2026-11-22T14:16:00Z", 15)).toBe("2026-11-23T01:45:00.000Z");
    // Qua giờ nghỉ trưa 12:00-13:30
    expect(addBusinessMinutes("2026-11-23T04:50:00Z", 30)).toBe("2026-11-23T06:50:00.000Z");
  });

  it("chia lead bỏ qua người nghỉ phép/nghỉ việc; không ai đủ điều kiện thì vào hàng chờ có lý do (AC06)", () => {
    const rule = { id: "r", name: "B2C", priority: 1, active: true, conditions: { kind: "b2c" }, target_team_id: "t", strategy: "weighted_round_robin" as const, weights: {}, duty_member_id: "lead" };
    const m = (id: string, x: Partial<any> = {}) => ({ id, team_id: "t", status: "active", accepts_leads: true, on_leave: false, open_leads: 0, lead_capacity: 5, skills: [], regions: [], ...x });
    const d = routeLead({ kind: "b2c", product_interest: null, region: null, source: "form", existing_owner_id: null }, [rule], [m("a", { on_leave: true }), m("b", { status: "left" }), m("c")], {});
    expect(d.owner_id).toBe("c");
    const q = routeLead({ kind: "b2c", product_interest: null, region: null, source: "form", existing_owner_id: null }, [rule], [m("a", { on_leave: true })], {});
    expect(q.owner_id).toBeNull();
    expect(q.queue_reason).toContain("Không có nhân viên đủ điều kiện");
    expect(q.duty_member_id).toBe("lead");
  });

  it("điểm lead 0-100, liệt kê dữ liệu thiếu thay vì bịa", () => {
    const r = scoreLead(leadFacts({ kind: "b2b", source: "form", product_interest: "x", need: null, region: "Hà Nội", qualification: { decision_role: "decision_maker" }, engagement: {} }), { version: 1, fit_max: 60, engagement_max: 40, rules: DEFAULT_SCORE_RULES });
    expect(r.score).toBeGreaterThan(0);
    expect(r.score).toBeLessThanOrEqual(100);
    expect(r.missing.map((x) => x.field)).toContain("need");
    expect(r.missing.map((x) => x.field)).toContain("company_size");
  });

  it("điều kiện giai đoạn báo đúng trường còn thiếu (AC08)", () => {
    const miss = missingCriteria(["next_action", "valid_quote"], { next_action: "Gọi", next_action_due_at: null, amount: null, expected_close_date: null, need: null, product_interest: null, decision_maker_contact_id: null, decision_maker_state: null, has_valid_quote: false, has_acceptance_evidence: false });
    expect(miss.map((m) => m.key)).toEqual(["next_action", "valid_quote"]);
  });

  it("sổ thanh toán: trùng không cộng, sai thứ tự không ghi đè, hoàn tiền giữ riêng (AC14, AC15)", () => {
    const evs = [
      { event_id: "e2", aggregate_version: 2, kind: "received" as const, amount: "5000000", occurred_at: "2026-11-02" },
      { event_id: "e1", aggregate_version: 1, kind: "order_total" as const, amount: "13200000", occurred_at: "2026-11-01" },
      { event_id: "e2", aggregate_version: 2, kind: "received" as const, amount: "5000000", occurred_at: "2026-11-02" },
      { event_id: "e3", aggregate_version: 3, kind: "received" as const, amount: "8200000", occurred_at: "2026-11-03" },
      { event_id: "e4", aggregate_version: 4, kind: "refunded" as const, amount: "2000000", occurred_at: "2026-11-10" }
    ];
    const s = foldPaymentLedger(evs);
    expect(s.gross_received).toBe("13200000");
    expect(s.refunded).toBe("2000000");
    expect(s.net_received).toBe("11200000");
    expect(s.outstanding).toBe("2000000");
    expect(s.aggregate_version).toBe(4);
  });

  it("tỷ lệ mẫu số 0 là null; kỳ báo cáo theo timezone (AC21, AC23)", () => {
    expect(ratio(0, 0)).toBeNull();
    const vn = periodBounds("month", "2026-11", "Asia/Ho_Chi_Minh");
    expect(vn.from).toBe("2026-10-31T17:00:00.000Z");
    const utc = periodBounds("month", "2026-11", "UTC");
    expect(utc.from).toBe("2026-11-01T00:00:00.000Z");
  });
});
