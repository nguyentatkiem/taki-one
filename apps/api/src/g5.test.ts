/**
 * Test nhóm G5 (thương mại): M19 bảng giá + đề xuất giá, M20 báo giá có phiên bản, M21/M39 phê duyệt, M23 đơn hàng và bàn giao,
 * M24 thanh toán đọc từ nguồn tài chính. Nghiệm thu AC10, AC11, AC12, AC13 (thắng chưa thu), AC14, AC15, AC16.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { LightMyRequestResponse } from "fastify";
import { writeOutbox } from "@taki/runtime";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";
import { orderSystemSim } from "./routes/modules/g5-shared";

let t: TestApp;
let ma: Agent; // Minh Anh, sales B2B (người soạn)
let hung: Agent; // trưởng nhóm B2B
let trung: Agent; // giám đốc kinh doanh
let linh: Agent; // tài chính
let my: Agent; // CSKH
let duc: Agent; // sales khoá học (OPP-202, OPP-204)
let thao: Agent; // sales khoá học (OPP-201, OPP-203)
let tuan: Agent; // sales B2B (OPP-103, OPP-109)

beforeAll(async () => {
  t = await createTestApp();
  ma = await t.login("minhanh@taki.demo");
  hung = await t.login("hung@taki.demo");
  trung = await t.login("trung@taki.demo");
  linh = await t.login("linh@taki.demo");
  my = await t.login("my@taki.demo");
  duc = await t.login("duc@taki.demo");
  thao = await t.login("thao@taki.demo");
  tuan = await t.login("tuan@taki.demo");
});
afterAll(async () => {
  await t.close();
});

function data(r: LightMyRequestResponse) {
  if (r.statusCode >= 300) throw new Error(`HTTP ${r.statusCode}: ${r.body}`);
  return r.json().data;
}
const sql = (s: string, p: unknown[] = []) => t.db.tq<any>("tn_taki", s, p);
const now = () => t.clock.nowIso();

async function approvalOf(versionId: string, status = "pending") {
  return (await sql("SELECT * FROM approval_requests WHERE object_type = 'quote_version' AND object_id = $1 AND status = $2 ORDER BY requested_at DESC LIMIT 1", [versionId, status]))[0];
}
async function versionRow(id: string) {
  return (await sql("SELECT id, status, version, version_no FROM quote_versions WHERE id = $1", [id]))[0];
}
const VERSION_BODY = (pct: string, extra: Record<string, unknown> = {}) => ({
  lines: [{ product_id: "prd_coaching_ai", quantity: "1" }],
  order_discount_pct: pct,
  valid_until: "2026-12-05",
  payment_terms: "Thanh toán 50% khi ký, 50% trước buổi cuối",
  terms: "Điều khoản minh hoạ (mô phỏng)",
  discount_reason: "Khách cam kết 25 học viên",
  ...extra
});

/** Mô phỏng G3 chốt thắng: ghi lần đóng + outbox OpportunityWon bằng SQL (không phụ thuộc route G3). */
async function simulateWon(oppId: string, closureId: string, amount: string, owner: string) {
  await t.db.tenantTx("tn_taki", async (q) => {
    const o = (await q.query<any>("SELECT version, customer_id, pipeline_id FROM opportunities WHERE id = $1", [oppId])).rows[0];
    const won = (await q.query<any>("SELECT id FROM pipeline_stages WHERE pipeline_id = $1 AND is_won", [o.pipeline_id])).rows[0];
    const v = Number(o.version) + 1;
    await q.query("UPDATE opportunities SET status = 'won', stage_id = $2, agreed_amount = $3, closed_at = $4, version = $5 WHERE id = $1", [oppId, won.id, amount, now(), v]);
    await q.query("INSERT INTO opportunity_closures (id, tenant_id, opportunity_id, outcome, amount, currency, note, evidence, opportunity_version, closed_by, closed_at) VALUES ($1,'tn_taki',$2,'won',$3,'VND','Chốt thắng (test G5)',$4,$5,$6,$7)", [closureId, oppId, amount, JSON.stringify({ kind: "test" }), v, owner, now()]);
    await writeOutbox(q, { tenant_id: "tn_taki", aggregate_type: "opportunity", aggregate_id: oppId, aggregate_version: v, type: "OpportunityWon", payload: { opportunity_id: oppId, closure_id: closureId, opportunity_version: v, agreed_amount: amount, currency: "VND", customer_id: o.customer_id }, correlation_id: `trc_test_${closureId}`, at: now() });
  });
  await t.drain();
}

async function replayWon(oppId: string, closureId: string) {
  await t.db.tenantTx("tn_taki", (q) => writeOutbox(q, { tenant_id: "tn_taki", aggregate_type: "opportunity", aggregate_id: oppId, aggregate_version: 99, type: "OpportunityWon", payload: { opportunity_id: oppId, closure_id: closureId }, correlation_id: `trc_replay_${closureId}`, at: now() }));
  await t.drain();
}

// ------------------------------------------------------------------------------------------------ Khung đọc theo vai trò

describe("Các màn G5 đọc được theo vai trò (không lỗi máy chủ)", () => {
  it("M19, M20, M21, M23, M24, M39 trả dữ liệu đã lọc quyền cho sales, trưởng nhóm, giám đốc, tài chính, CSKH", async () => {
    const reads: [Agent, string, number][] = [
      [ma, "/api/v1/products", 200], [ma, "/api/v1/quotes", 200], [ma, "/api/v1/quotes/quo_102", 200], [ma, "/api/v1/approvals?view=requested", 200], [ma, "/api/v1/approvals/apr_q102_v3", 200],
      [ma, "/api/v1/orders", 200], [ma, "/api/v1/handoffs/hof_101", 200], [ma, "/api/v1/payments", 200], [ma, "/api/v1/payments/ord_101/reconcile", 200], [ma, "/api/v1/orders/ord_101", 200],
      [hung, "/api/v1/approvals", 200], [hung, "/api/v1/approvals/apr_pcr_workshop", 200], [trung, "/api/v1/approvals?view=all", 200], [trung, "/api/v1/products/prd_workshop", 200],
      [linh, "/api/v1/payments", 200], [linh, "/api/v1/orders", 200], [linh, "/api/v1/quotes", 200], [my, "/api/v1/orders", 200], [my, "/api/v1/handoffs", 200], [my, "/api/v1/handoffs/hof_101", 200],
      [ma, "/api/v1/handoffs/hof_103", 404], [ma, "/api/v1/approvals/apr_pcr_workshop", 404], [my, "/api/v1/quotes/quo_102", 404]
    ];
    for (const [a, url, code] of reads) {
      const r = await a.get(url);
      expect(`${url} ${r.statusCode}`).toBe(`${url} ${code}`);
    }
    const hungList = data(await hung.get("/api/v1/approvals"));
    expect(hungList.items.map((x: any) => x.id)).toContain("apr_q102_v3");
    expect(hungList.counts.to_decide).toBeGreaterThan(0);
    const myOrders = data(await my.get("/api/v1/orders"));
    expect(myOrders.items.map((x: any) => x.handoff?.id).sort()).toEqual(["hof_101", "hof_103", "hof_190", "hof_201"]);
    const q = data(await ma.get("/api/v1/quotes/quo_g5_104"));
    expect(q.versions[0].tax_state).toBe("not_configured");
    expect(q.actions.submit_reason).toBeNull();
  });
});

// ------------------------------------------------------------------------------------------------ M19

describe("M19 danh mục sản phẩm và đề xuất giá", () => {
  it("đọc danh mục chuẩn: phiên bản giá đang hiệu lực, sản phẩm chưa cấu hình thuế, chính sách giảm minh hoạ", async () => {
    const d = data(await ma.get("/api/v1/products"));
    const coaching = d.items.find((p: any) => p.id === "prd_coaching_ai");
    expect(coaching.current_price.price).toBe("80000000");
    expect(coaching.current_price.price_version).toBe(2);
    expect(coaching.prices.find((x: any) => x.price_version === 1).status).toBe("retired");
    expect(d.items.find((p: any) => p.id === "prd_ai_agent").current_price.tax_state).toBe("not_configured");
    expect(d.policy.tiers.map((x: any) => x.approver)).toEqual(["none", "team_lead", "sales_director"]);
    expect(d.can_propose).toBe(false);
  });

  it("sales không đề xuất giá; người đề xuất không tự duyệt; giám đốc duyệt tạo phiên bản giá mới, báo giá đã chấp nhận giữ snapshot", async () => {
    const denied = await ma.post("/api/v1/products/prd_community/price-proposals", { proposed_price: "6500000", effective_from: "2026-11-23", reason: "Điều chỉnh giá cộng đồng năm 2027" }, idem());
    expect(denied.statusCode).toBe(403);
    const p = data(await hung.post("/api/v1/products/prd_community/price-proposals", { proposed_price: "6500000", effective_from: "2026-11-23", reason: "Điều chỉnh giá cộng đồng năm 2027" }, idem()));
    expect(p.approver_member_ids).toEqual(expect.arrayContaining(["mem_trung"]));
    expect(p.approver_member_ids).not.toContain("mem_hung");
    const self = await hung.post(`/api/v1/approvals/${p.approval_id}/decide`, { decision: "approved", expected_version: 1 }, idem());
    expect(self.statusCode).toBe(403);
    expect(self.json().code).toBe("SEGREGATION_VIOLATION");
    data(await trung.post(`/api/v1/approvals/${p.approval_id}/decide`, { decision: "approved", expected_version: 1 }, idem()));
    const prices = await sql("SELECT price_version, price::text AS price, status FROM product_prices WHERE product_id = 'prd_community' ORDER BY price_version");
    expect(prices.map((x) => [x.price_version, x.status])).toEqual([[1, "retired"], [2, "active"]]);
    const q090 = await sql("SELECT unit_price::text AS unit_price, product_version FROM quote_lines WHERE quote_version_id = 'qv_190_1'");
    expect(Number(q090[0].unit_price)).toBe(6000000);
    expect(q090[0].product_version).toBe(1);
    expect((await sql("SELECT status FROM price_change_requests WHERE id = $1", [p.id]))[0].status).toBe("approved");
  });
});

// ------------------------------------------------------------------------------------------------ M20

describe("M20 soạn báo giá và quyền đọc", () => {
  it("sales không đọc báo giá cơ hội người khác; danh sách đã lọc quyền", async () => {
    expect((await ma.get("/api/v1/quotes/quo_103")).statusCode).toBe(404);
    const list = data(await ma.get("/api/v1/quotes?limit=200"));
    const codes = list.items.map((x: any) => x.code);
    expect(codes).toEqual(expect.arrayContaining(["Q-102", "Q-101", "Q-104"]));
    expect(codes).not.toContain("Q-103");
    expect(codes).not.toContain("Q-109");
    expect(codes).not.toContain("Q-201");
  });

  it("tài chính đọc báo giá cơ hội đã thắng để đối soát, không đọc cơ hội đang mở, không soạn được", async () => {
    const q101 = data(await linh.get("/api/v1/quotes/quo_101"));
    expect(q101.access).toBe("read");
    expect(q101.versions[0].status).toBe("accepted");
    expect((await linh.get("/api/v1/quotes/quo_102")).statusCode).toBe(404);
    const w = await linh.post("/api/v1/quotes/quo_101/versions", VERSION_BODY("0"), idem());
    expect([403, 404]).toContain(w.statusCode);
  });

  it("ví dụ đặc tả: 80.000.000 giảm 10% = 72.000.000 trước thuế, tính decimal ở máy chủ, giá snapshot từ bảng giá", async () => {
    const q = data(await ma.post("/api/v1/quotes", { opportunity_id: "opp_105" }, idem()));
    expect(q.code).toMatch(/^Q-\d+$/);
    const injected = await ma.post(`/api/v1/quotes/${q.id}/versions`, { ...VERSION_BODY("10"), lines: [{ product_id: "prd_coaching_ai", quantity: "1", unit_price: "1000" }] }, idem());
    expect(injected.statusCode).toBe(422);
    const v = data(await ma.post(`/api/v1/quotes/${q.id}/versions`, VERSION_BODY("10"), idem()));
    expect(v.totals).toMatchObject({ subtotal: "80000000", discount_total: "8000000", net_before_tax: "72000000", tax_state: "configured", tax_amount: "7200000", total: "79200000" });
    expect(v.approval_tier).toBe("team_lead");
    const lines = await sql("SELECT unit_price::text AS unit_price, product_version, product_name FROM quote_lines WHERE quote_version_id = $1", [v.version_id]);
    expect(Number(lines[0].unit_price)).toBe(80000000);
    expect(lines[0].product_version).toBe(2);
    const noReason = await ma.post(`/api/v1/quotes/${q.id}/versions`, VERSION_BODY("12", { discount_reason: "" }), idem());
    expect(noReason.statusCode).toBe(422);
  });

  it("Q-109 đã duyệt nhưng chưa cấu hình thuế: phát hành bị chặn 422 TAX_NOT_CONFIGURED", async () => {
    const r = await tuan.post("/api/v1/quote-versions/qv_109_1/issue", { expected_version: 1 }, idem());
    expect(r.statusCode).toBe(422);
    expect(r.json().code).toBe("TAX_NOT_CONFIGURED");
    expect((await versionRow("qv_109_1")).status).toBe("approved");
  });
});

// ------------------------------------------------------------------------------------------------ M21 / AC10-AC12

describe("AC11 hai người duyệt cùng lúc", () => {
  it("chỉ quyết định đầu tiên hợp lệ; người sau nhận ALREADY_DECIDED; decisions + audit ghi cả hai", async () => {
    const det = data(await hung.get("/api/v1/approvals/apr_q102_v3"));
    expect(det.can_decide).toBe(true);
    expect(det.object.version.net_before_tax).toBe("72000000");
    expect(det.is_current).toBe(true);
    const [a, b] = await Promise.all([
      hung.post("/api/v1/approvals/apr_q102_v3/decide", { decision: "approved", expected_version: 1 }, idem()),
      trung.post("/api/v1/approvals/apr_q102_v3/decide", { decision: "approved", expected_version: 1 }, idem())
    ]);
    const codes = [a, b].map((r) => r.statusCode).sort();
    expect(codes).toEqual([200, 409]);
    const loser = [a, b].find((r) => r.statusCode === 409)!;
    expect(loser.json().code).toBe("ALREADY_DECIDED");
    const decisions = await sql("SELECT outcome, decided_by FROM approval_decisions WHERE request_id = 'apr_q102_v3' ORDER BY outcome");
    expect(decisions.map((d) => d.outcome).sort()).toEqual(["accepted", "rejected_duplicate"]);
    const audit = await sql("SELECT outcome, actor_id FROM audit_events WHERE object_type = 'approval_request' AND object_id = 'apr_q102_v3' AND action = 'approval.decide'");
    expect(audit.map((x) => x.outcome).sort()).toEqual(["allowed", "denied"]);
    expect((await versionRow("qv_102_3")).status).toBe("approved");
    expect((await t.db.system.query<any>("SELECT count(*)::int AS n FROM outbox_events WHERE type = 'QuoteApproved' AND aggregate_id = 'qv_102_3'")).rows[0].n).toBe(1);
  });
});

describe("AC10 duyệt báo giá rồi đổi giá", () => {
  let v4 = "";
  it("đổi giá sau duyệt tạo phiên bản mới cần duyệt lại; bản đã duyệt cũ không phát hành được", async () => {
    const r = data(await ma.post("/api/v1/quotes/quo_102/versions", VERSION_BODY("8"), idem()));
    v4 = r.version_id;
    expect(r.version_no).toBe(4);
    expect(r.superseded_version_ids).toContain("qv_102_3");
    expect((await versionRow("qv_102_3")).status).toBe("superseded");
    const old = await ma.post("/api/v1/quote-versions/qv_102_3/issue", { expected_version: (await versionRow("qv_102_3")).version }, idem());
    expect(old.statusCode).toBe(422);
    expect(old.json().code).toBe("QUOTE_NOT_ISSUABLE");
    const s = data(await ma.post(`/api/v1/quote-versions/${v4}/submit`, { expected_version: 1 }, idem()));
    expect(s.status).toBe("pending_approval");
    expect(s.tier).toBe("team_lead");
  });

  it("nút duyệt trên thẻ cũ không có tác dụng: APPROVAL_STALE / ALREADY_DECIDED", async () => {
    const apr4 = await approvalOf(v4);
    data(await ma.post("/api/v1/quotes/quo_102/versions", VERSION_BODY("8", { payment_terms: "Thanh toán 100% trước khai giảng" }), idem()));
    expect((await sql("SELECT status FROM approval_requests WHERE id = $1", [apr4.id]))[0].status).toBe("invalidated");
    const det = data(await hung.get(`/api/v1/approvals/${apr4.id}`));
    expect(det.can_decide).toBe(false);
    expect(det.blocker.code).toBe("APPROVAL_STALE");
    const stale = await hung.post(`/api/v1/approvals/${apr4.id}/decide`, { decision: "approved", expected_version: apr4.version }, idem());
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe("APPROVAL_STALE");
    expect((await versionRow(v4)).status).toBe("superseded");
    const again = await hung.post("/api/v1/approvals/apr_q102_v3/decide", { decision: "approved", expected_version: 2 }, idem());
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe("ALREADY_DECIDED");
    expect((await sql("SELECT outcome FROM approval_decisions WHERE request_id = $1", [apr4.id])).map((x) => x.outcome)).toEqual(["rejected_stale"]);
  });
});

describe("AC12 sales tự duyệt giảm giá của mình", () => {
  it("người đề nghị bị chặn SEGREGATION_VIOLATION kể cả gọi API trực tiếp; có audit từ chối", async () => {
    const q = data(await ma.get("/api/v1/quotes/quo_102"));
    const v5 = q.versions.find((v: any) => v.id === q.current_version_id);
    expect(v5.version_no).toBe(5);
    data(await ma.post(`/api/v1/quote-versions/${v5.id}/submit`, { expected_version: v5.version }, idem()));
    const apr = await approvalOf(v5.id);
    expect(apr.approver_member_ids).toEqual(expect.arrayContaining(["mem_hung", "mem_trung"]));
    const self = await ma.post(`/api/v1/approvals/${apr.id}/decide`, { decision: "approved", expected_version: 1 }, idem());
    expect(self.statusCode).toBe(403);
    expect(self.json().code).toBe("SEGREGATION_VIOLATION");
    expect((await sql("SELECT status FROM approval_requests WHERE id = $1", [apr.id]))[0].status).toBe("pending");
    const audit = await sql("SELECT outcome FROM audit_events WHERE object_id = $1 AND actor_id = 'mem_minhanh' AND action = 'approval.decide'", [apr.id]);
    expect(audit.map((x) => x.outcome)).toEqual(["denied"]);
  });

  it("người soạn phiên bản (khác người gửi duyệt) cũng không tự duyệt; người có thẩm quyền khác duyệt được", async () => {
    const r = data(await trung.post("/api/v1/quotes/quo_102/versions", VERSION_BODY("12"), idem()));
    data(await ma.post(`/api/v1/quote-versions/${r.version_id}/submit`, { expected_version: 1 }, idem()));
    const apr = await approvalOf(r.version_id);
    expect(apr.approver_member_ids).toContain("mem_trung");
    const author = await trung.post(`/api/v1/approvals/${apr.id}/decide`, { decision: "approved", expected_version: 1 }, idem());
    expect(author.statusCode).toBe(403);
    expect(author.json().code).toBe("SEGREGATION_VIOLATION");
    const ok = data(await hung.post(`/api/v1/approvals/${apr.id}/decide`, { decision: "approved", expected_version: 1 }, idem()));
    expect(ok.status).toBe("approved");
    expect((await versionRow(r.version_id)).status).toBe("approved");
  });

  it("phát hành thay thế bản đã phát hành; khách chấp nhận thì bất biến (QUOTE_IMMUTABLE); link xem có hạn, thu hồi được", async () => {
    const q = data(await ma.get("/api/v1/quotes/quo_102"));
    const cur = q.versions.find((v: any) => v.id === q.current_version_id);
    expect(cur.status).toBe("approved");
    const iss = data(await ma.post(`/api/v1/quote-versions/${cur.id}/issue`, { expected_version: cur.version }, idem()));
    expect(iss.superseded_version_ids).toContain("qv_102_2");
    const after = await versionRow(cur.id);
    data(await ma.post(`/api/v1/quote-versions/${cur.id}/accept`, { evidence_note: "Email xác nhận của anh Phạm Văn An", expected_version: after.version }, idem()));
    const imm = await ma.post("/api/v1/quotes/quo_102/versions", VERSION_BODY("5"), idem());
    expect(imm.statusCode).toBe(409);
    expect(imm.json().code).toBe("QUOTE_IMMUTABLE");
    const link = (await ma.post(`/api/v1/quote-versions/${cur.id}/share-links`, { expires_in_hours: 24 }, idem())).json().data;
    expect(link.token).toMatch(/^tn_taki\./);
    const stored = await sql("SELECT token_hash FROM quote_share_links WHERE id = $1", [link.id]);
    expect(stored[0].token_hash).not.toContain(link.token.split(".")[1]);
    expect(link.url).toMatch(/^\/q\//);
    const pub = await t.app.inject({ method: "GET", url: link.api_url });
    expect(pub.statusCode).toBe(200);
    const body = pub.json().data;
    expect(body.net_before_tax).toBe("70400000");
    expect(body.status).toBe("accepted");
    expect(body).not.toHaveProperty("opportunity");
    expect(body).not.toHaveProperty("owner");
    expect(JSON.stringify(body)).not.toContain("mem_");
    data(await ma.post(`/api/v1/quote-share-links/${link.id}/revoke`, {}, idem()));
    expect((await t.app.inject({ method: "GET", url: link.api_url })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "GET", url: "/api/v1/public/quotes/tn_taki.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" })).statusCode).toBe(404);
  });
});

// ------------------------------------------------------------------------------------------------ M23 / AC13, AC16

describe("AC13 chốt thắng nhưng chưa thanh toán", () => {
  it("sau OpportunityWon có order_link + handoff waiting_payment; hiện Chưa thu; không ghi đã thu, không cấp quyền học", async () => {
    await simulateWon("opp_204", "clo_g5t_204", "12000000", "mem_duc");
    const links = await sql("SELECT * FROM order_links WHERE business_key = 'won:clo_g5t_204'");
    expect(links).toHaveLength(1);
    expect(links[0].status).toBe("linked");
    expect(links[0].external_order_id).toBeTruthy();
    const hs = await sql("SELECT * FROM handoffs WHERE closure_id = 'clo_g5t_204'");
    expect(hs).toHaveLength(1);
    expect(hs[0].status).toBe("not_sent");
    expect(hs[0].enrollment_state).toBe("waiting_payment");
    expect(hs[0].target_system).toBe("lms");
    expect(await sql("SELECT * FROM payment_events WHERE order_link_id = $1", [links[0].id])).toHaveLength(0);
    const pay = data(await duc.get(`/api/v1/payments/${links[0].id}`));
    expect(pay.collection).toBe("unpaid");
    expect(pay.net_received).toBeNull();
    expect(pay.gross_received).toBeNull();
    const orders = data(await duc.get("/api/v1/orders"));
    const row = orders.items.find((x: any) => x.closure.id === "clo_g5t_204");
    expect(row.opportunity.status).toBe("won");
    expect(row.handoff.enrollment_state).toBe("waiting_payment");
    expect(row.payment.collection).toBe("unpaid");
    // Thu một phần: vẫn chờ thanh toán, không yêu cầu ghi danh
    const w = await t.webhook("finance", { kind: "received", external_order_id: links[0].external_order_id, aggregate_version: 1, amount: "6000000", occurred_at: now() }, { eventId: "fin-g5t-204-1" });
    expect(w.statusCode).toBe(200);
    expect((await sql("SELECT enrollment_state FROM handoffs WHERE closure_id = 'clo_g5t_204'"))[0].enrollment_state).toBe("waiting_payment");
    expect((await sql("SELECT count(*)::int AS n FROM handoffs WHERE enrollment_state = 'granted'"))[0].n).toBe(0);
  });
});

describe("AC16 tạo đơn thành công nhưng timeout", () => {
  it("retry/đối soát tra theo business key, chỉ liên kết MỘT đơn; phát lại sự kiện không tạo đơn/bàn giao mới", async () => {
    orderSystemSim.failNext("timeout");
    await simulateWon("opp_203", "clo_g5t_203", "12000000", "mem_thao");
    let link = (await sql("SELECT * FROM order_links WHERE business_key = 'won:clo_g5t_203'"))[0];
    expect(link.status).toBe("needs_reconcile");
    expect(link.external_order_id).toBeNull();
    expect(orderSystemSim.lookup("tn_taki", "won:clo_g5t_203")).toHaveLength(1);
    const calls = orderSystemSim.createCalls;
    t.clock.advance(2);
    await t.drain();
    link = (await sql("SELECT * FROM order_links WHERE business_key = 'won:clo_g5t_203'"))[0];
    expect(link.status).toBe("linked");
    expect(link.external_order_id).toBe(orderSystemSim.lookup("tn_taki", "won:clo_g5t_203")[0].external_order_id);
    expect(orderSystemSim.createCalls).toBe(calls);
    await replayWon("opp_203", "clo_g5t_203");
    const rec = data(await thao.post(`/api/v1/orders/${link.id}/reconcile`, {}, idem()));
    expect(rec.status).toBe("linked");
    expect(await sql("SELECT id FROM order_links WHERE closure_id = 'clo_g5t_203'")).toHaveLength(1);
    expect(await sql("SELECT id FROM handoffs WHERE closure_id = 'clo_g5t_203'")).toHaveLength(1);
    expect(orderSystemSim.lookup("tn_taki", "won:clo_g5t_203")).toHaveLength(1);
    expect(orderSystemSim.createCalls).toBe(calls);
  });
});

// ------------------------------------------------------------------------------------------------ M24 / AC14, AC15

describe("AC14 webhook thanh toán trùng hoặc sai thứ tự", () => {
  const ev = (v: number, amount: string, kind = "received") => ({ kind, external_order_id: "ORD-2026-0202", aggregate_version: v, amount, occurred_at: now() });
  const snap = async () => (await sql("SELECT gross_received::text AS g, net_received::text AS n, outstanding::text AS o, aggregate_version AS v, gaps FROM payment_snapshots WHERE order_link_id = 'ord_202'"))[0];

  it("event trùng không cộng; event đến sai thứ tự không ghi đè version mới; đối soát khớp nguồn; thanh toán đạt → yêu cầu ghi danh (không cấp quyền)", async () => {
    expect(data(await t.webhook("finance", ev(2, "4000000"), { eventId: "fin-202-v2" })).processed).toBe(true);
    expect(Number((await snap()).g)).toBe(4000000);
    const dup = data(await t.webhook("finance", ev(2, "4000000"), { eventId: "fin-202-v2" }));
    expect(dup.duplicate).toBe(true);
    expect(Number((await snap()).g)).toBe(4000000);
    expect(await sql("SELECT id FROM payment_events WHERE order_link_id = 'ord_202'")).toHaveLength(2);

    data(await t.webhook("finance", ev(4, "2000000"), { eventId: "fin-202-v4" }));
    let s = await snap();
    expect(Number(s.g)).toBe(6000000);
    expect(s.gaps).toEqual([3]);
    const partial = await duc.get("/api/v1/payments/ord_202");
    expect(partial.json().data.completeness).toBe("partial");
    expect(partial.json().meta.completeness).toBe("partial");

    const late = data(await t.webhook("finance", ev(3, "3900000"), { eventId: "fin-202-v3" }));
    expect(late.result.late_event).toBe(true);
    s = await snap();
    expect(Number(s.g)).toBe(9900000);
    expect(Number(s.o)).toBe(0);
    expect(s.v).toBe(4);
    expect(s.gaps).toEqual([]);

    // Snapshot cũ (version 1) đến muộn không ghi đè trạng thái version mới
    data(await t.webhook("finance", { kind: "snapshot", external_order_id: "ORD-2026-0202", aggregate_version: 1, gross_received: "0", refunded: "0", order_total: "9900000", occurred_at: now() }, { eventId: "fin-202-old-snapshot" }));
    s = await snap();
    expect(Number(s.g)).toBe(9900000);
    expect(s.v).toBe(4);

    const rec = data(await linh.get("/api/v1/payments/ord_202/reconcile"));
    expect(rec.all_match).toBe(true);
    expect(rec.ledger).toHaveLength(5);
    const h = (await sql("SELECT enrollment_state FROM handoffs WHERE id = 'hof_202'"))[0];
    expect(h.enrollment_state).toBe("requested");
    expect((await t.db.system.query<any>("SELECT count(*)::int AS n FROM outbox_events WHERE type = 'PaymentUpdated' AND aggregate_id = 'ord_202'")).rows[0].n).toBe(4);
    expect((await t.db.system.query<any>("SELECT count(*)::int AS n FROM outbox_events WHERE type = 'EnrollmentRequested' AND aggregate_id = 'hof_202'")).rows[0].n).toBe(1);
  });

  it("chữ ký sai hoặc quá hạn bị từ chối", async () => {
    expect((await t.webhook("finance", ev(9, "1000"), { eventId: "fin-bad-sig", badSignature: true })).statusCode).toBe(401);
    expect((await t.webhook("finance", ev(9, "1000"), { eventId: "fin-old", ageSeconds: 3600 })).statusCode).toBe(401);
    expect(Number((await snap()).g)).toBe(9900000);
  });
});

describe("AC15 hoàn tiền sau khi đã thu", () => {
  it("thu ròng = thu − hoàn; lịch sử thu và hoàn giữ riêng; không xoá giao dịch", async () => {
    const fixture = data(await linh.get("/api/v1/payments/ord_201"));
    expect(fixture).toMatchObject({ gross_received: "13200000", refunded: "2000000", net_received: "11200000" });
    data(await t.webhook("finance", { kind: "refunded", external_order_id: "ORD-2026-0103", aggregate_version: 3, amount: "1000000", occurred_at: now() }, { eventId: "fin-103-refund-1" }));
    const p = data(await tuan.get("/api/v1/payments/ord_103"));
    expect(p).toMatchObject({ gross_received: "27500000", refunded: "1000000", net_received: "26500000", outstanding: "1000000" });
    expect(p.receipts).toHaveLength(1);
    expect(p.refunds).toHaveLength(1);
    expect((await sql("SELECT kind FROM payment_events WHERE order_link_id = 'ord_103' ORDER BY aggregate_version")).map((x) => x.kind)).toEqual(["order_total", "received", "refunded"]);
  });
});

describe("Không ai sửa tiền trong CRM; quyền đọc thanh toán", () => {
  it("không có endpoint sửa tiền cho sales, trưởng nhóm, giám đốc, tài chính", async () => {
    for (const a of [ma, hung, trung, linh]) {
      expect((await a.patch("/api/v1/payments/ord_101", { net_received: "82500000", expected_version: 1 }, idem())).statusCode).toBe(404);
      expect((await a.put("/api/v1/payments/ord_101", { gross_received: "82500000" }, idem())).statusCode).toBe(404);
      expect((await a.post("/api/v1/payments/ord_101", { amount: "32500000" }, idem())).statusCode).toBe(404);
      expect((await a.del("/api/v1/payments/ord_101", idem())).statusCode).toBe(404);
    }
    const p = data(await ma.get("/api/v1/payments/ord_101"));
    expect(p).toMatchObject({ order_total: "82500000", gross_received: "50000000", net_received: "50000000", outstanding: "32500000", collection: "partial" });
    expect((await ma.post("/api/v1/payments/ord_101/recompute", {}, idem())).statusCode).toBe(403);
    expect(data(await linh.post("/api/v1/payments/ord_101/recompute", {}, idem())).net_received).toBe("50000000");
  });

  it("sales chỉ thấy đơn của mình; tài chính thấy mọi đơn đã thắng; tổng chỉ tính trên dòng đã lọc", async () => {
    const mine = data(await ma.get("/api/v1/payments"));
    const ids = mine.items.map((x: any) => x.order_link_id);
    expect(ids).toContain("ord_101");
    expect(ids).not.toContain("ord_103");
    expect(ids).not.toContain("ord_202");
    expect(mine.totals.VND.net_received).toBe("50000000");
    const fin = data(await linh.get("/api/v1/payments"));
    expect(fin.items.map((x: any) => x.order_link_id)).toEqual(expect.arrayContaining(["ord_101", "ord_103", "ord_201", "ord_202"]));
    expect((await ma.get("/api/v1/payments/ord_103")).statusCode).toBe(404);
  });
});

describe("M23 bàn giao: gửi, nhận, cần bổ sung, hoàn tất", () => {
  const cur = async (id: string) => (await sql("SELECT status, version FROM handoffs WHERE id = $1", [id]))[0];
  it("CSKH không thấy bàn giao chưa gửi; sales gửi; CSKH yêu cầu bổ sung, nhận, hoàn tất; outbox HandoffAccepted", async () => {
    expect((await my.get("/api/v1/handoffs/hof_202")).statusCode).toBe(404);
    expect((await ma.post("/api/v1/handoffs/hof_202/send", { expected_version: (await cur("hof_202")).version }, idem())).statusCode).toBe(404);
    data(await duc.post("/api/v1/handoffs/hof_202/send", { expected_version: (await cur("hof_202")).version, receiver_member_id: "mem_my" }, idem()));
    data(await my.post("/api/v1/handoffs/hof_202/needs-info", { note: "Cần lịch học dự kiến của khách", expected_version: (await cur("hof_202")).version }, idem()));
    data(await duc.post("/api/v1/handoffs/hof_202/send", { expected_version: (await cur("hof_202")).version, schedule: "Lớp tối thứ Ba, khai giảng 01/12/2026" }, idem()));
    data(await my.post("/api/v1/handoffs/hof_202/receive", { expected_version: (await cur("hof_202")).version }, idem()));
    const d = data(await my.get("/api/v1/handoffs/hof_202"));
    expect(d.status).toBe("received");
    expect(d.package.checklist.find((c: any) => c.key === "schedule").done).toBe(true);
    data(await my.post("/api/v1/handoffs/hof_202/complete", { expected_version: (await cur("hof_202")).version }, idem()));
    expect((await cur("hof_202")).status).toBe("completed");
    expect((await t.db.system.query<any>("SELECT count(*)::int AS n FROM outbox_events WHERE type = 'HandoffAccepted' AND aggregate_id = 'hof_202'")).rows[0].n).toBe(1);
    expect((await sql("SELECT enrollment_state FROM handoffs WHERE id = 'hof_202'"))[0].enrollment_state).toBe("requested");
  });
});

describe("Webhook đơn hàng và việc định kỳ (hết hạn báo giá, bật giá đến ngày hiệu lực)", () => {
  it("webhook orders cập nhật đơn theo mã nguồn; mã đơn khác mã đã liên kết không ghi đè mà chuyển cần đối soát", async () => {
    const up = data(await t.webhook("orders", { type: "order.updated", external_order_id: "ORD-2026-0101", due_date: "2026-12-15" }, { eventId: "ord-101-upd-1" }));
    expect(up.processed).toBe(true);
    expect((await sql("SELECT due_date::text AS d, status FROM order_links WHERE id = 'ord_101'"))[0]).toMatchObject({ d: "2026-12-15", status: "linked" });
    const link = (await sql("SELECT id, external_order_id FROM order_links WHERE business_key = 'won:clo_g5t_204'"))[0];
    data(await t.webhook("orders", { type: "order.confirmed", business_key: "won:clo_g5t_204", external_order_id: "ORD-KHAC-9999" }, { eventId: "ord-204-mismatch" }));
    const after = (await sql("SELECT external_order_id, status, last_error FROM order_links WHERE id = $1", [link.id]))[0];
    expect(after.external_order_id).toBe(link.external_order_id);
    expect(after.status).toBe("needs_reconcile");
    const unknown = await t.webhook("orders", { type: "order.confirmed", business_key: "won:khong-ton-tai", external_order_id: "ORD-X" }, { eventId: "ord-unknown" });
    expect(unknown.statusCode).toBe(202);
    expect(unknown.json().data.processed).toBe(false);
  });

  it("báo giá đã phát hành quá hiệu lực chuyển Hết hạn; giá đã duyệt bật khi đến ngày hiệu lực", async () => {
    const q = data(await ma.post("/api/v1/quotes", { opportunity_id: "opp_108" }, idem()));
    const v = data(await ma.post(`/api/v1/quotes/${q.id}/versions`, { lines: [{ product_id: "prd_workshop", quantity: "1" }], valid_until: "2026-12-05", payment_terms: "Thanh toán một lần sau workshop" }, idem()));
    expect(data(await ma.post(`/api/v1/quote-versions/${v.version_id}/submit`, { expected_version: 1 }, idem())).status).toBe("approved");
    data(await ma.post(`/api/v1/quote-versions/${v.version_id}/issue`, { expected_version: 2 }, idem()));
    data(await trung.post("/api/v1/approvals/apr_pcr_workshop/decide", { decision: "approved", expected_version: 1 }, idem()));
    expect((await sql("SELECT status FROM product_prices WHERE product_id = 'prd_workshop' AND price_version = 2"))[0].status).toBe("scheduled");
    const { tickScheduler } = await import("@taki/runtime");
    t.clock.advance(41 * 24 * 60);
    await tickScheduler(t.deps);
    expect((await versionRow(v.version_id)).status).toBe("expired");
    const prices = await sql("SELECT price_version, status FROM product_prices WHERE product_id = 'prd_workshop' ORDER BY price_version");
    expect(prices.map((x) => x.status)).toEqual(["retired", "active"]);
    expect(Number((await sql("SELECT unit_price::text AS p FROM quote_lines WHERE quote_version_id = $1", [v.version_id]))[0].p)).toBe(25000000);
  });
});
