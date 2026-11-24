/**
 * Test nhóm G2: chính sách có phiên bản (AC08, AC09), cấp bậc theo kỳ (AC10), link chặn open redirect (AC11),
 * không consent tracking (AC13), link không PII, tài nguyên thu hồi chặn tải mới, chương trình/coupon/chiến dịch.
 * Sự kiện nguồn mô phỏng App 05 qua POST /api/v1/sandbox/source-events (nhân viên có source.ingest: lananh).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POL1_RULE } from "@taki/fixtures";
import { containsPii } from "@taki/domain";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";
import { syncPolicyStates } from "./lib/g2-policy";

const T = "tn_taki";

async function one<R = Record<string, any>>(t: TestApp, sql: string, params: unknown[] = []): Promise<R> {
  return (await t.db.tq(T, sql, params))[0] as R;
}

function sandbox(agent: Agent) {
  return (eventId: string, aggregate: string, version: number, type: string, payload: Record<string, unknown>, occurredAt: string) =>
    agent.post("/api/v1/sandbox/source-events", { event_id: eventId, aggregate_id: aggregate, aggregate_version: version, occurred_at: occurredAt, schema_version: "1", correlation_id: `corr-${eventId}`, event_type: type, payload, process_now: true }, idem("g2-evt"));
}

/** Lan Anh tạo nháp + gửi duyệt; Lan Anh không tự duyệt được; Trung (owner, step-up) duyệt theo hash. */
async function approvedDraft(t: TestApp, rateBps: number) {
  const la = await t.login("lananh@taki.demo");
  const r = await la.post("/api/v1/policies/POL-01/versions", { rule_json: { ...POL1_RULE, rate_bps: rateBps }, change_note: `Đề xuất tỷ lệ minh hoạ ${rateBps} bps` }, idem("g2-pol"));
  expect(r.statusCode, r.body).toBe(201);
  const v = r.json().data as { id: string; version: number; content_hash: string };
  const s = await la.post(`/api/v1/policies/${v.id}/submit`, { expected_version: 1 }, idem("g2-pol"));
  expect(s.statusCode, s.body).toBe(200);
  expect(s.json().data.state).toBe("review");
  const self = await la.post(`/api/v1/policies/${v.id}/decide`, { decision: "approve", expected_hash: v.content_hash, reason: "Tự duyệt đề xuất của mình" }, idem("g2-pol"));
  expect(self.statusCode).toBe(403);
  const tr = await t.login("trung@taki.demo", { stepUp: true });
  const d = await tr.post(`/api/v1/policies/${v.id}/decide`, { decision: "approve", expected_hash: v.content_hash, reason: "Đồng ý tỷ lệ minh hoạ, chờ phát hành" }, idem("g2-pol"));
  expect(d.statusCode, d.body).toBe(200);
  expect(d.json().data.approval.state).toBe("approved");
  return { ...v, la, tr };
}

describe("G2 · chính sách có phiên bản (AC08, AC09)", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => t.close());

  it("AC08 phát hành v2 chồng hiệu lực v1 cùng scope bị từ chối POLICY_OVERLAP; lệnh end_previous hợp lệ kết thúc v1 nguyên tử", async () => {
    const v2 = await approvedDraft(t, 1200);
    expect(v2.version).toBe(2);
    const from = "2026-12-01T00:00:00+07:00";
    // Chưa duyệt bản khác: chặn publish thiếu phê duyệt đã kiểm ở approvedDraft (state review + approval approved)
    const overlap = await v2.tr.post(`/api/v1/policies/${v2.id}/publish`, { version: 2, content_hash: v2.content_hash, effective_from: from }, idem("g2-pub"));
    expect(overlap.statusCode, overlap.body).toBe(409);
    expect(overlap.json().code).toBe("POLICY_OVERLAP");
    expect(overlap.json().safe_context.conflicts.map((c: { label: string }) => c.label)).toEqual(["POL-01 v1"]);
    // Không có gì bị đổi (nguyên tử)
    const v1 = await one(t, "SELECT state, effective_to FROM policy_versions WHERE id = 'pol_01_v1'");
    expect([v1.state, v1.effective_to]).toEqual(["active", null]);
    expect((await one(t, "SELECT state FROM policy_versions WHERE id = $1", [v2.id])).state).toBe("review");
    // Không phát hành hồi tố
    const past = await v2.tr.post(`/api/v1/policies/${v2.id}/publish`, { version: 2, content_hash: v2.content_hash, effective_from: "2026-11-01T00:00:00+07:00", end_previous: true }, idem("g2-pub"));
    expect(past.statusCode).toBe(422);
    // Hash lệch → 409
    const wrongHash = await v2.tr.post(`/api/v1/policies/${v2.id}/publish`, { version: 2, content_hash: "sha256:" + "0".repeat(64), effective_from: from, end_previous: true }, idem("g2-pub"));
    expect(wrongHash.json().code).toBe("CONTENT_HASH_MISMATCH");
    // Người đề xuất (không có quyền duyệt) không phát hành được
    const byProposer = await v2.la.post(`/api/v1/policies/${v2.id}/publish`, { version: 2, content_hash: v2.content_hash, effective_from: from, end_previous: true }, idem("g2-pub"));
    expect(byProposer.statusCode).toBe(403);
    // Lệnh hợp lệ: kết thúc v1 tại ngày hiệu lực v2, cùng transaction
    const ok = await v2.tr.post(`/api/v1/policies/${v2.id}/publish`, { version: 2, content_hash: v2.content_hash, effective_from: from, end_previous: true }, idem("g2-pub"));
    expect(ok.statusCode, ok.body).toBe(202);
    expect(ok.json().data.state).toBe("scheduled");
    expect(ok.json().data.ended_previous).toEqual(["POL-01 v1"]);
    const after = (await v2.tr.get("/api/v1/policies/POL-01")).json().data;
    const byV = (n: number) => after.versions.find((x: { version: number }) => x.version === n);
    expect(byV(1).effective_to).toBe(new Date(from).toISOString());
    expect(byV(1).state).toBe("active");
    expect(byV(2).state).toBe("scheduled");
    expect(byV(2).effective_from).toBe(new Date(from).toISOString());
    expect(after.current.version).toBe(1);
    // v3 bắt đầu TRƯỚC v2 đã lên lịch: không kết thúc được v2 (bắt đầu sau) → POLICY_OVERLAP
    const v3 = await approvedDraft(t, 1100);
    const clash = await v3.tr.post(`/api/v1/policies/${v3.id}/publish`, { version: v3.version, content_hash: v3.content_hash, effective_from: "2026-11-28T00:00:00+07:00", end_previous: true }, idem("g2-pub"));
    expect(clash.statusCode).toBe(409);
    expect(clash.json().code).toBe("POLICY_OVERLAP");
    expect((await one(t, "SELECT effective_to FROM policy_versions WHERE id = 'pol_01_v1'")).effective_to).not.toBeNull();
    // Chốt chặn cuối ở DB: đặt thẳng bản chồng hiệu lực bị trigger từ chối
    await expect(t.db.tenantTx(T, (q) => q.query("UPDATE policy_versions SET state = 'scheduled', effective_from = '2026-11-28T00:00:00+07:00' WHERE id = $1", [v3.id]))).rejects.toThrow(/chồng nhau/);
    // Nội dung bản đã phát hành không sửa được
    await expect(t.db.tenantTx(T, (q) => q.query("UPDATE policy_versions SET rule_json = '{}'::jsonb WHERE id = 'pol_01_v1'"))).rejects.toThrow(/Không sửa nội dung/);
  });

  it("AC09 O-001 ghim v1 10%: thu tiếp vẫn 10%; đơn xác nhận sau effective_from dùng v2 12%", async () => {
    const la = await t.login("lananh@taki.demo");
    const ev = sandbox(la);
    const v2 = await one<{ id: string; state: string }>(t, "SELECT id, state FROM policy_versions WHERE policy_code = 'POL-01' AND version = 2");
    expect(v2.state).toBe("scheduled");
    // O-001 đã ghim v1; đợt thu tiếp (đơn đã thu đủ E) không đổi target 10%
    const r1 = await ev("evt_g2_o001_rcpt_b", "O-001", 3, "ReceiptReconciled", { payment_ref: "RCPT-001B", allocations: [{ line_id: "O-001-L1", amount_minor: 1_000_000 }] }, t.clock.nowIso());
    expect(r1.statusCode, r1.body).toBe(202);
    expect(r1.json().data.processed.status).toBe("processed");
    const o1 = await one(t, "SELECT policy_version_id, rate_bps FROM order_lines WHERE id = 'O-001-L1'");
    expect([o1.policy_version_id, Number(o1.rate_bps)]).toEqual(["pol_01_v1", 1000]);
    const o1Earn = await one(t, "SELECT COALESCE(sum(amount_minor),0)::text s FROM commission_entries WHERE order_line_id = 'O-001-L1' AND type = 'Earn'");
    expect(o1Earn.s).toBe("1000000");
    expect((await one(t, "SELECT count(*)::int n FROM commission_entries WHERE source_key LIKE '%evt_g2_o001_rcpt_b%'")).n).toBe(0);
    // O-002 (ghim v1) thu thêm 3 triệu → Earn 300.000 (10%), không phải 360.000 (12%)
    const r2 = await ev("evt_g2_o002_rcpt_b", "O-002", 3, "ReceiptReconciled", { payment_ref: "RCPT-002B", allocations: [{ line_id: "O-002-L1", amount_minor: 3_000_000 }] }, t.clock.nowIso());
    expect(r2.json().data.processed.status).toBe("processed");
    const e2 = await one(t, "SELECT amount_minor::text a, policy_version_id FROM commission_entries WHERE source_key = 'earn:evt_g2_o002_rcpt_b:O-002-L1'");
    expect([e2.a, e2.policy_version_id]).toEqual(["300000", "pol_01_v1"]);

    // Tiến đồng hồ qua effective_from (01/12/2026 00:00 giờ VN)
    t.clock.advance(7 * 24 * 60 + 60);
    const sync = await t.db.tenantTx(T, (q) => syncPolicyStates(q, T, t.clock.nowIso()));
    expect(sync.activated).toContain(v2.id);
    expect(sync.retired).toContain("pol_01_v1");
    const la2 = await t.login("lananh@taki.demo");
    const ev2 = sandbox(la2);
    // Đơn xác nhận ngay trước ngày hiệu lực vẫn ghim v1
    const before = await ev2("evt_g2_o200_ord", "O-200", 1, "OrderConfirmed", { order_id: "O-200", customer_ref: "CRM-CUS-200", customer_code: "KH-***200", confirmed_at: "2026-11-30T16:59:00.000Z", coupon_code: "MA-DEMO", lines: [{ line_id: "O-200-L1", product_code: "SP-01", eligible_value_minor: 5_000_000 }] }, "2026-11-30T16:59:00.000Z");
    expect(before.json().data.processed.status).toBe("processed");
    const l200 = await one(t, "SELECT policy_version_id, rate_bps, attribution_state, partner_id FROM order_lines WHERE id = 'O-200-L1'");
    expect([l200.policy_version_id, Number(l200.rate_bps), l200.attribution_state, l200.partner_id]).toEqual(["pol_01_v1", 1000, "locked", "ptn_001"]);
    // Đơn mới sau hiệu lực → ghim v2 12%
    const now = t.clock.nowIso();
    const ord = await ev2("evt_g2_o201_ord", "O-201", 1, "OrderConfirmed", { order_id: "O-201", customer_ref: "CRM-CUS-201", customer_code: "KH-***201", coupon_code: "MA-DEMO", lines: [{ line_id: "O-201-L1", product_code: "SP-01", eligible_value_minor: 5_000_000 }] }, now);
    expect(ord.json().data.processed.status).toBe("processed");
    const l201 = await one(t, "SELECT policy_version_id, rate_bps, attribution_state FROM order_lines WHERE id = 'O-201-L1'");
    expect([l201.policy_version_id, Number(l201.rate_bps), l201.attribution_state]).toEqual([v2.id, 1200, "locked"]);
    const rc = await ev2("evt_g2_o201_rcpt", "O-201", 2, "ReceiptReconciled", { payment_ref: "RCPT-201", allocations: [{ line_id: "O-201-L1", amount_minor: 5_000_000 }] }, now);
    expect(rc.json().data.processed.status).toBe("processed");
    const e201 = await one(t, "SELECT amount_minor::text a, policy_version_id FROM commission_entries WHERE source_key = 'earn:evt_g2_o201_rcpt:O-201-L1'");
    expect([e201.a, e201.policy_version_id]).toEqual(["600000", v2.id]);
    // O-001 vẫn 10% sau khi v2 hiệu lực
    expect((await one(t, "SELECT rate_bps FROM order_lines WHERE id = 'O-001-L1'")).rate_bps).toBe(1000);
    const view = (await la2.get("/api/v1/policies/POL-01")).json().data;
    expect(view.current.version).toBe(2);
    expect(view.versions.find((x: { version: number }) => x.version === 1).state).toBe("retired");
  });
});

describe("G2 · mô phỏng chính sách (M08) không ghi sổ", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => t.close());

  it("M08 phép tính O-004 đúng ảnh: cơ sở thu 5tr, hoàn 3tr, ròng 2tr, target 200.000, đã ghi trước hoàn 500.000, bút toán −300.000", async () => {
    const la = await t.login("lananh@taki.demo");
    const r = await la.get("/api/v1/policies/POL-01?order=O-004");
    expect(r.statusCode, r.body).toBe(200);
    const ex = r.json().data.example;
    expect([ex.collected_capped_minor, ex.refunded_minor, ex.basis_minor, ex.target_minor, ex.recorded_before_refund_minor, ex.entry_needed_minor, ex.ledger_net_minor, ex.matches]).toEqual(["5000000", "3000000", "2000000", "200000", "500000", "-300000", "200000", true]);
    expect(ex.policy).toBe("POL-01 v1");
    expect(r.json().data.current.rule_json.rate_bps).toBe(1000);
  });

  it("mô phỏng bản nháp liệt kê từng đơn bị ảnh hưởng mà KHÔNG đổi sổ", async () => {
    const la = await t.login("lananh@taki.demo");
    const before = await one(t, "SELECT count(*)::int n, COALESCE(sum(amount_minor),0)::text s FROM commission_entries");
    const d = await la.post("/api/v1/policies/POL-01/versions", { rule_json: { ...POL1_RULE, rate_bps: 1200 }, change_note: "Mô phỏng tỷ lệ 12%" }, idem());
    const id = d.json().data.id;
    const sim = await la.post(`/api/v1/policies/${id}/simulate`, {});
    expect(sim.statusCode, sim.body).toBe(200);
    const s = sim.json().data;
    const o4 = s.lines.find((l: { order_id: string }) => l.order_id === "O-004");
    expect([o4.current_target_minor, o4.simulated_target_minor, o4.difference_minor, o4.status]).toEqual(["200000", "240000", "40000", "pinned_would_differ"]);
    const o8 = s.lines.find((l: { order_id: string }) => l.order_id === "O-008");
    expect(o8.status).toBe("blocked");
    expect(s.totals.applied_to_ledger_minor).toBe("0");
    expect(s.totals.current_target_minor).toBe("2200000");
    expect(s.totals.simulated_target_minor).toBe("2640000");
    // Thử rule chưa lưu trên nháp
    const alt = await la.post(`/api/v1/policies/${id}/simulate`, { rule_json: { ...POL1_RULE, rate_bps: 800 } });
    expect(alt.json().data.lines.find((l: { order_id: string }) => l.order_id === "O-001").simulated_target_minor).toBe("800000");
    const after = await one(t, "SELECT count(*)::int n, COALESCE(sum(amount_minor),0)::text s FROM commission_entries");
    expect(after).toEqual(before);
    // rule sai schema bị từ chối (không lưu đoạn văn tự do)
    const bad = await la.post("/api/v1/policies/POL-01/versions", { rule_json: { ...POL1_RULE, rate_bps: 12.5 }, change_note: "Tỷ lệ thập phân" }, idem());
    expect(bad.statusCode).toBe(422);
    const badTax = await la.post("/api/v1/policies/POL-01/versions", { rule_json: { ...POL1_RULE, tax_configuration: { vat: 10 } }, change_note: "Thử ghi cứng thuế" }, idem());
    expect(badTax.statusCode).toBe(422);
    // Mutation thiếu Idempotency-Key bị từ chối
    expect((await la.post("/api/v1/policies/POL-01/versions", { rule_json: POL1_RULE, change_note: "Không có khoá chống lặp" })).statusCode).toBe(422);
  });
});

describe("G2 · cấp bậc theo kỳ (AC10)", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => t.close());

  it("AC10 cấp kỳ trước đã chốt; hoàn tới muộn → ghi điều chỉnh đúng kỳ mở, không đổi cấp đã chốt, không đổi rate đã ghim", async () => {
    const la = await t.login("lananh@taki.demo");
    const tr = await t.login("trung@taki.demo", { stepUp: true });
    const view = (await la.get("/api/v1/tiers?program=PRG-01")).json().data;
    expect(view.configured).toBe(false);
    expect(view.rules.map((r: { status_label: string }) => r.status_label)).toEqual(["Ngưỡng chưa cấu hình", "Ngưỡng chưa cấu hình", "Ngưỡng chưa cấu hình"]);
    expect(view.principles.recruitment_bonus).toBe(false);
    // Chưa cấu hình ngưỡng → không chốt được (không tự điền)
    const blocked = await la.post("/api/v1/tiers/compute", { program_id: "PRG-01", basis_period: "2026-10" }, idem());
    expect(blocked.statusCode).toBe(422);
    expect(blocked.json().code).toBe("GATE_FAILED");
    // Không thưởng tuyển người
    const recruit = await tr.put("/api/v1/tiers/rules", { program_id: "PRG-01", expected_hash: view.rules_hash, reason: "Thử thưởng tuyển người", rules: [{ tier: "SILVER", min_basis_minor: 5_000_000, rate_bps: null, bonus: { rule_id: "BONUS-01", amount_minor: 100_000, cap_minor: 500_000, condition: "recruitment_count" } }] }, idem());
    expect(recruit.statusCode).toBe(422);
    // Quản lý kênh không tự cấu hình ngưỡng (cần chủ doanh nghiệp)
    expect((await la.put("/api/v1/tiers/rules", { program_id: "PRG-01", expected_hash: view.rules_hash, reason: "Thử tự cấu hình", rules: [{ tier: "BRONZE", min_basis_minor: 0, rate_bps: null }] }, idem())).statusCode).toBe(403);
    const cfg = await tr.put("/api/v1/tiers/rules", { program_id: "PRG-01", expected_hash: view.rules_hash, reason: "Ngưỡng ví dụ để kiểm thử chốt cấp", rules: [{ tier: "BRONZE", min_basis_minor: 0, rate_bps: null }, { tier: "SILVER", min_basis_minor: 5_000_000, rate_bps: null }, { tier: "GOLD", min_basis_minor: 20_000_000, rate_bps: null }] }, idem());
    expect(cfg.statusCode, cfg.body).toBe(200);
    expect(cfg.json().data.configured).toBe(true);

    // Đơn kỳ 10/2026 (kỳ đã chốt) tới muộn: ghi kỳ mở 2026-11 với kỳ gốc 2026-10
    const ev = sandbox(la);
    await ev("evt_g2_o101_ord", "O-101", 1, "OrderConfirmed", { order_id: "O-101", customer_ref: "CRM-CUS-101", customer_code: "KH-***101", coupon_code: "MA-DEMO", lines: [{ line_id: "O-101-L1", product_code: "SP-01", eligible_value_minor: 10_000_000 }] }, "2026-10-20T03:00:00.000Z");
    const rc = await ev("evt_g2_o101_rcpt", "O-101", 2, "ReceiptReconciled", { payment_ref: "RCPT-101", allocations: [{ line_id: "O-101-L1", amount_minor: 10_000_000 }] }, "2026-10-21T03:00:00.000Z");
    expect(rc.json().data.processed.status).toBe("processed");
    const earn = await one(t, "SELECT amount_minor::text a, period_code, period_of_origin FROM commission_entries WHERE source_key = 'earn:evt_g2_o101_rcpt:O-101-L1'");
    expect(earn).toEqual({ a: "1000000", period_code: "2026-11", period_of_origin: "2026-10" });

    // Chốt cấp kỳ 10 → áp dụng kỳ 11
    const c1 = await la.post("/api/v1/tiers/compute", { program_id: "PRG-01", basis_period: "2026-10" }, idem());
    expect(c1.statusCode, c1.body).toBe(200);
    expect(c1.json().data.applies_to_period).toBe("2026-11");
    const p1 = c1.json().data.results.find((r: { partner_code: string }) => r.partner_code === "P-001");
    expect([p1.status, p1.tier, p1.basis_minor]).toEqual(["locked", "SILVER", "10000000"]);
    // Kỳ chưa chốt không chốt cấp được
    expect((await la.post("/api/v1/tiers/compute", { program_id: "PRG-01", basis_period: "2026-11" }, idem())).json().code).toBe("GATE_FAILED");

    // Hoàn tới muộn (xảy ra 28/10, báo về sau khi đã chốt)
    const rf = await ev("evt_g2_o101_ref", "O-101", 3, "RefundConfirmed", { refund_ref: "REF-101", allocations: [{ line_id: "O-101-L1", amount_minor: 6_000_000 }] }, "2026-10-28T03:00:00.000Z");
    expect(rf.json().data.processed.status).toBe("processed");
    const rev = await one(t, "SELECT type, amount_minor::text a, period_code, period_of_origin FROM commission_entries WHERE order_line_id = 'O-101-L1' AND type = 'Reverse'");
    expect(rev).toEqual({ type: "Reverse", a: "600000", period_code: "2026-11", period_of_origin: "2026-10" });
    // Rate đã ghim không đổi
    const line = await one(t, "SELECT policy_version_id, rate_bps FROM order_lines WHERE id = 'O-101-L1'");
    expect([line.policy_version_id, Number(line.rate_bps)]).toEqual(["pol_01_v1", 1000]);

    // Kiểm lại cấp: giữ SILVER đã chốt, ghi điều chỉnh mang sang kỳ mở
    const c2 = await la.post("/api/v1/tiers/compute", { program_id: "PRG-01", basis_period: "2026-10" }, idem());
    const p1b = c2.json().data.results.find((r: { partner_code: string }) => r.partner_code === "P-001");
    expect([p1b.status, p1b.tier, p1b.recomputed_basis_minor, p1b.recomputed_tier, p1b.delta_minor, p1b.carry_to_period]).toEqual(["adjusted", "SILVER", "4000000", "BRONZE", "-6000000", "2026-11"]);
    expect((await one(t, "SELECT tier, basis_minor::text b FROM partner_tiers WHERE partner_id = 'ptn_001' AND applies_to_period = '2026-11'"))).toEqual({ tier: "SILVER", b: "10000000" });
    // Gọi lại không ghi trùng điều chỉnh
    const c3 = await la.post("/api/v1/tiers/compute", { program_id: "PRG-01", basis_period: "2026-10" }, idem());
    expect(c3.json().data.results.find((r: { partner_code: string }) => r.partner_code === "P-001").status).toBe("unchanged");
    expect((await one(t, "SELECT count(*)::int n FROM tier_adjustments")).n).toBe(1);
    // Mô phỏng kỳ 11 thấy điều chỉnh mang sang (không chốt)
    const sim = (await la.post("/api/v1/tiers/simulate", { program_id: "PRG-01", basis_period: "2026-11" })).json().data;
    const s1 = sim.rows.find((r: { partner_code: string }) => r.partner_code === "P-001");
    expect(s1.carried_minor).toBe("-6000000");
    const v = (await la.get("/api/v1/tiers?program=PRG-01")).json().data;
    expect(v.adjustments).toHaveLength(1);
    expect(v.assignments.find((a: { partner_code: string }) => a.partner_code === "P-001").tier).toBe("SILVER");
  });
});

describe("G2 · link, redirect, tài nguyên, coupon, chương trình (AC11, AC13)", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => t.close());
  const base = { membership_id: "MB-003", landing_id: "LDG-01", campaign_id: "CP-001" };

  it("AC11 domain ngoài allowlist hoặc tham số redirect → URL_BLOCKED", async () => {
    const la = await t.login("lananh@taki.demo");
    const blocked = [
      "https://evil.example.com/ai",
      "https://learn.example.test.evil.com/ai",
      "http://learn.example.test/ai",
      "https://learn.example.test/ai?next=https://evil.example.com",
      "https://learn.example.test/ai?redirect=/dang-nhap",
      "https://learn.example.test/ai?url=%2F%2Fevil.example.com",
      "https://user:pw@learn.example.test/ai",
      "https://learn.example.test/ai?email=khach@example.com",
      "javascript:alert(1)"
    ];
    for (const u of blocked) {
      const r = await la.post("/api/v1/referral-links", { ...base, destination_url: u }, idem());
      expect(r.statusCode, `${u} ${r.body}`).toBe(422);
      expect(r.json().code, u).toBe("URL_BLOCKED");
    }
    const ok = await la.post("/api/v1/referral-links", { ...base, destination_url: "https://learn.example.test/ai?utm_content=bai-1" }, idem());
    expect(ok.statusCode, ok.body).toBe(201);
    expect(ok.json().data.destination).toBe("https://learn.example.test/ai?utm_content=bai-1");
  });

  it("link không chứa PII hay khoá nội bộ; token ngẫu nhiên; contract ReferralLink", async () => {
    const la = await t.login("lananh@taki.demo");
    const a = await la.post("/api/v1/referral-links", base, idem());
    const b = await la.post("/api/v1/referral-links", base, idem());
    expect(a.statusCode, a.body).toBe(201);
    const d = a.json().data;
    for (const k of ["id", "url", "expires_at", "state"]) expect(d[k]).toBeTruthy();
    expect(d.state).toBe("active");
    expect(containsPii(d.url)).toBe(false);
    for (const s of ["p-003", "ptn_", "mb_", "mb-003", "thuha", "tn_taki", "lananh"]) expect(d.url.toLowerCase()).not.toContain(s);
    const token = d.url.split("/r/")[1];
    expect(token).toMatch(/^[a-z2-9]{16}$/);
    expect(b.json().data.url).not.toBe(d.url);
    expect(d.tracking).toBe("Chưa triển khai");
    // Membership chưa chấp thuận đúng phiên bản điều khoản → TERMS_NOT_ACCEPTED (AC06 dùng chung assertMembershipUsable)
    await t.db.tenantTx(T, (q) => q.query("UPDATE partner_memberships SET agreement_version_required = 2 WHERE id = 'mb_004'"));
    const terms = await la.post("/api/v1/referral-links", { ...base, membership_id: "MB-004" }, idem());
    expect(terms.json().code).toBe("TERMS_NOT_ACCEPTED");
    await t.db.tenantTx(T, (q) => q.query("UPDATE partner_memberships SET agreement_version_required = 1 WHERE id = 'mb_004'"));
    // Đối tác tự tạo link trên membership của mình; dùng membership người khác → 404
    const p1 = await t.loginPartner("minhan@doitac.demo");
    const own = await p1.post("/api/v1/portal/links", { landing_id: "LDG-01", campaign_id: "CP-001" }, idem());
    expect(own.statusCode, own.body).toBe(201);
    expect(own.json().data.partner_id).toBeUndefined();
    const other = await p1.post("/api/v1/portal/links", { membership_id: "MB-003", landing_id: "LDG-01", campaign_id: "CP-001" }, idem());
    expect(other.statusCode).toBe(404);
    const mine = (await p1.get("/api/v1/portal/links")).json().data.items as { code: string }[];
    expect(mine.map((x) => x.code)).toContain("LNK-001");
    expect(mine.every((x) => !("partner_id" in x))).toBe(true);
  });

  it("AC13 truy cập landing không consent → không ghi touchpoint định danh, ghi thiếu căn cứ", async () => {
    const tp = async () => Number((await one(t, "SELECT count(*)::int n FROM touchpoints WHERE link_id = 'lnk_001'")).n);
    const gap = async () => Number((await one(t, "SELECT count(*)::int n FROM tracking_gaps WHERE link_id = 'lnk_001'")).n);
    const tp0 = await tp();
    const gap0 = await gap();
    const r = await t.app.inject({ method: "GET", url: "/api/v1/r/demo-p001" });
    expect(r.statusCode).toBe(302);
    expect(String(r.headers.location)).toMatch(/^https:\/\/learn\.example\.test\/ai\?/);
    expect(r.headers["x-taki-tracking"]).toBe("gap");
    expect(r.headers["set-cookie"]).toBeUndefined();
    expect(await tp()).toBe(tp0);
    expect(await gap()).toBe(gap0 + 1);
    const noConsent = await t.app.inject({ method: "GET", url: "/api/v1/r/demo-p001?consent=0&format=json" });
    expect(noConsent.json().data.tracking).toBe("gap");
    expect(await tp()).toBe(tp0);
    // Có consent → click ẩn danh (không gắn khách CRM)
    const c = await t.app.inject({ method: "GET", url: "/api/v1/r/demo-p001?consent=1" });
    expect(c.statusCode).toBe(302);
    expect(c.headers["x-taki-tracking"]).toBe("recorded");
    expect(await tp()).toBe(tp0 + 1);
    const last = await one(t, "SELECT consent, valid, customer_ref, visitor_ref FROM touchpoints WHERE link_id = 'lnk_001' ORDER BY received_at DESC LIMIT 1");
    expect([last.consent, last.valid, last.customer_ref]).toEqual([true, true, null]);
    expect(String(last.visitor_ref)).toMatch(/^vis_/);
    // Số liệu link: phân biệt click hợp lệ và lượt thiếu căn cứ
    const la = await t.login("lananh@taki.demo");
    const l1 = (await la.get("/api/v1/referral-links?partner=P-001")).json().data.items.find((x: { code: string }) => x.code === "LNK-001");
    expect(l1.stats.tracking_gaps).toBe(gap0 + 2);
    expect(l1.stats.clicks_valid).toBeGreaterThanOrEqual(1);
    // Token không tồn tại → 404 không lộ gì
    expect((await t.app.inject({ method: "GET", url: "/api/v1/r/khongtontai99" })).statusCode).toBe(404);
    // Membership bị khoá → 410 nêu rõ tình trạng, click ghi là không hợp lệ (có consent) hoặc thiếu căn cứ
    await t.db.tenantTx(T, (q) => q.query("UPDATE partner_memberships SET state = 'suspended' WHERE id = 'mb_003'"));
    const locked = await t.app.inject({ method: "GET", url: "/api/v1/r/demo-p003?consent=1" });
    expect(locked.statusCode).toBe(410);
    expect(locked.json().data.state).toBe("blocked");
    const inv = await one(t, "SELECT valid, invalid_reason FROM touchpoints WHERE link_id = 'lnk_003' ORDER BY received_at DESC LIMIT 1");
    expect(inv.valid).toBe(false);
    expect(String(inv.invalid_reason)).toMatch(/Membership/);
    await t.db.tenantTx(T, (q) => q.query("UPDATE partner_memberships SET state = 'active' WHERE id = 'mb_003'"));
  });

  it("tài nguyên thu hồi chặn tải mới và báo người đã dùng", async () => {
    const p1 = await t.loginPartner("minhan@doitac.demo");
    const use = await p1.post("/api/v1/portal/assets/AS-001/use", {}, idem());
    expect(use.statusCode, use.body).toBe(200);
    expect(use.json().data.code).toBe("AS-001");
    const la = await t.login("lananh@taki.demo");
    const a = (await la.get("/api/v1/assets/AS-001")).json().data;
    expect(a.usages.map((u: { partner_code: string }) => u.partner_code)).toEqual(["P-001"]);
    const rv = await la.post("/api/v1/assets/AS-001/revoke", { reason: "Thông điệp cũ không còn đúng điều kiện chương trình", expected_version: a.version }, idem());
    expect(rv.statusCode, rv.body).toBe(200);
    expect(rv.json().data.notified_partners).toBe(1);
    const again = await p1.post("/api/v1/portal/assets/AS-001/use", {}, idem());
    expect(again.statusCode).toBe(403);
    expect(again.json().code).toBe("REVOKED");
    const p3 = await t.loginPartner("thuha@doitac.demo");
    expect((await p3.post("/api/v1/portal/assets/AS-001/use", {}, idem())).json().code).toBe("REVOKED");
    const n1 = (await p1.get("/api/v1/portal/notifications")).json().data as { title: string; link: string }[];
    expect(n1.some((n) => n.title.includes("AS-001"))).toBe(true);
    const n3 = (await p3.get("/api/v1/portal/notifications")).json().data as { title: string }[];
    expect(n3.some((n) => n.title.includes("AS-001"))).toBe(false);
    const pa = (await p1.get("/api/v1/portal/assets")).json().data;
    expect(pa.items.map((x: { code: string }) => x.code)).not.toContain("AS-001");
    expect(pa.revoked_used.map((x: { code: string }) => x.code)).toContain("AS-001");
    const current = (await la.get("/api/v1/assets")).json().data.items as { code: string }[];
    expect(current.map((x) => x.code)).not.toContain("AS-001");
    // Thu hồi lần hai với phiên bản cũ → 409
    expect((await la.post("/api/v1/assets/AS-001/revoke", { reason: "Thu hồi lại lần nữa", expected_version: a.version }, idem())).statusCode).toBe(409);
  });

  it("coupon: giảm giá chờ App 05, attribution tách riêng; tạo cần membership dùng được; danh sách theo phạm vi", async () => {
    const la = await t.login("lananh@taki.demo");
    const list = (await la.get("/api/v1/coupons")).json().data;
    expect(list.items.map((c: { code: string }) => c.code)).toEqual(["AP-DEMO", "HA-DEMO", "MA-DEMO"]);
    expect(list.items.every((c: { status_label: string; discount_label: string }) => c.status_label === "Bản mẫu" && c.discount_label === "Chờ App 05 xác nhận")).toBe(true);
    const ok = await la.post("/api/v1/coupons", { membership_id: "MB-004", code: "hn-demo", valid_from: "2026-11-24T00:00:00+07:00", valid_to: "2026-12-31T23:59:00+07:00", usage_limit: 20 }, idem());
    expect(ok.statusCode, ok.body).toBe(201);
    expect(ok.json().data.code).toBe("HN-DEMO");
    expect(ok.json().data.attribution_note).toMatch(/không tự bảo đảm hoa hồng/);
    expect((await la.post("/api/v1/coupons", { membership_id: "MB-004", code: "HN-DEMO", valid_from: "2026-11-24T00:00:00+07:00", valid_to: "2026-12-31T23:59:00+07:00" }, idem())).statusCode).toBe(409);
    expect((await la.post("/api/v1/coupons", { membership_id: "MB-001", code: "0912345678", valid_from: "2026-11-24T00:00:00+07:00", valid_to: "2026-12-31T23:59:00+07:00" }, idem())).statusCode).toBe(422);
    await t.db.tenantTx(T, (q) => q.query("UPDATE partner_memberships SET state = 'suspended' WHERE id = 'mb_002'"));
    const susp = await la.post("/api/v1/coupons", { membership_id: "MB-002", code: "AP-MOI", valid_from: "2026-11-24T00:00:00+07:00", valid_to: "2026-12-31T23:59:00+07:00" }, idem());
    expect(susp.json().code).toBe("MEMBERSHIP_INACTIVE");
    await t.db.tenantTx(T, (q) => q.query("UPDATE partner_memberships SET state = 'active' WHERE id = 'mb_002'"));
    // Admin kỹ thuật không xem coupon/chương trình
    const huy = await t.login("huy@taki.demo");
    expect((await huy.get("/api/v1/coupons")).statusCode).toBe(403);
    expect((await huy.get("/api/v1/programs")).statusCode).toBe(403);
  });

  it("chương trình mới là nháp, chưa đủ điều kiện thì không mở được; chiến dịch chỉ dùng landing được phép", async () => {
    const la = await t.login("lananh@taki.demo");
    const list = (await la.get("/api/v1/programs")).json().data.items;
    const prg1 = list.find((p: { code: string }) => p.code === "PRG-01");
    const prg2 = list.find((p: { code: string }) => p.code === "PRG-02");
    expect([prg1.policy_label, prg1.products_label, prg1.status_label]).toEqual(["POL-01 / v1", "SP-01", "Demo hoạt động"]);
    expect([prg2.policy_label, prg2.products_label, prg2.status_label]).toEqual(["Chưa phát hành", "Chờ cấu hình", "Bản nháp"]);
    const c = await la.post("/api/v1/programs", { name: "Tư vấn chuyển đổi số", products: ["SP-09"], audience: ["company"], landing_hosts: ["consult.example.test"] }, idem());
    expect(c.statusCode, c.body).toBe(201);
    expect(c.json().data.code).toBe("PRG-03");
    const act = await la.post(`/api/v1/programs/PRG-03/activate`, { expected_version: 1 }, idem());
    expect(act.statusCode).toBe(422);
    expect(act.json().code).toBe("GATE_FAILED");
    expect(act.json().safe_context.missing.map((m: { key: string }) => m.key)).toEqual(expect.arrayContaining(["eligibility", "policy", "landing", "agreement", "dates"]));
    // Landing ngoài tên miền được phép của chương trình bị chặn
    const evil = await la.post("/api/v1/programs/PRG-03/landings", { title: "Landing lạ", url: "https://evil.example.com/a" }, idem());
    expect(evil.json().code).toBe("URL_BLOCKED");
    const ld = await la.post("/api/v1/programs/PRG-03/landings", { title: "Landing tư vấn", url: "https://consult.example.test/chuyen-doi-so" }, idem());
    expect(ld.statusCode, ld.body).toBe(201);
    expect(ld.json().data.code).toBe("LDG-02");
    // Chiến dịch PRG-01 không được dùng landing của PRG-03
    const cpBad = await la.post("/api/v1/campaigns", { program_id: "PRG-01", name: "Chiến dịch thử", landing_id: "LDG-02" }, idem());
    expect(cpBad.json().code).toBe("URL_BLOCKED");
    const cp = await la.post("/api/v1/campaigns", { program_id: "PRG-01", name: "Chiến dịch hội thảo AI", landing_id: "LDG-01" }, idem());
    expect(cp.statusCode, cp.body).toBe(201);
    expect(cp.json().data.code).toBe("CP-002");
    // Chiến dịch nháp chưa tạo link được
    const lk = await la.post("/api/v1/referral-links", { ...base, campaign_id: "CP-002" }, idem());
    expect(lk.json().code).toBe("GATE_FAILED");
    const on = await la.post("/api/v1/campaigns/CP-002/activate", { expected_version: 1 }, idem());
    expect(on.statusCode, on.body).toBe(200);
    // M10: chi tiết CP-001
    const d = (await la.get("/api/v1/campaigns/CP-001")).json().data;
    expect(d.landing.host).toBe("learn.example.test");
    expect(d.deployment.map((x: { label: string }) => x.label)).toEqual(["Chương trình", "Nội dung", "Đo lường"]);
    expect(d.owner.display_name).toBe("Lan Anh");
  });
});
