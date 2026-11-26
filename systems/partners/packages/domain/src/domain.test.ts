import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  allocateLargestRemainder, assertTransition, checkLandingUrl, commissionTarget, containsPii, cumulativeDelta, decideAttribution, divRoundHalfUp,
  maskAccount, maskPhone, planReversal, projectBalances, toMinor, vnd, vndShort, type AttributionPolicy, type EvidenceCandidate
} from "./index";

const POL: AttributionPolicy = { priority: ["accepted_protected_lead", "valid_coupon", "last_eligible_click"], lead_protection_days: 14, click_window_days: 30, max_recipients_per_line: 1 };
const t = (i: { E: number; C: number; R: number; bps?: number }) => commissionTarget({ eligible: i.E, collected: i.C, refunded: i.R, rateBps: i.bps ?? 1000 }).target;

describe("Công thức hoa hồng (tương đương reference_engine.py)", () => {
  it("thu đủ: 10% của 10 triệu = 1 triệu", () => expect(t({ E: 10_000_000, C: 10_000_000, R: 0 })).toBe(1_000_000n));
  it("AC19 thu từng phần: E=6tr, C=3tr → 300.000 (không phải 600.000)", () => expect(t({ E: 6_000_000, C: 3_000_000, R: 0 })).toBe(300_000n));
  it("AC24 hoàn một phần: C=5tr, R=3tr → target 200.000", () => expect(t({ E: 5_000_000, C: 5_000_000, R: 3_000_000 })).toBe(200_000n));
  it("hoàn toàn bộ → 0", () => expect(t({ E: 5_000_000, C: 5_000_000, R: 5_000_000 })).toBe(0n));
  it("chưa thu → 0", () => expect(t({ E: 2_000_000, C: 0, R: 0 })).toBe(0n));
  it("thu vượt E chỉ tính tới E", () => expect(t({ E: 100, C: 120, R: 0 })).toBe(10n));
  it("AC20 làm tròn lũy kế: thu 15 rồi 15 đồng → delta 2 rồi 1, tổng 3", () => {
    const first = t({ E: 30, C: 15, R: 0 });
    const d1 = cumulativeDelta(first, 0);
    const second = t({ E: 30, C: 30, R: 0 });
    const d2 = cumulativeDelta(second, first);
    expect([d1, d2, d1 + d2]).toEqual([2n, 1n, 3n]);
  });
  it("hoàn sau earn tạo delta âm", () => expect(cumulativeDelta(200_000, 500_000)).toBe(-300_000n));
  it("đầu vào sai bị từ chối: âm, lẻ, boolean, hoàn vượt cơ sở", () => {
    expect(() => commissionTarget({ eligible: -1, collected: 0, refunded: 0, rateBps: 1000 })).toThrow();
    expect(() => commissionTarget({ eligible: 100, collected: 10, refunded: 11, rateBps: 1000 })).toThrow(/vượt cơ sở/);
    expect(() => commissionTarget({ eligible: 100, collected: 10.5 as any, refunded: 0, rateBps: 1000 })).toThrow();
    expect(() => commissionTarget({ eligible: true as any, collected: 10, refunded: 0, rateBps: 1000 })).toThrow();
    expect(() => toMinor("1.5")).toThrow();
  });
  it("round half up đúng tại biên .5", () => {
    expect(divRoundHalfUp(15n, 10n)).toBe(2n);
    expect(divRoundHalfUp(14n, 10n)).toBe(1n);
  });
  it("fixture DEMO-A khớp kỳ vọng của bộ bàn giao (demo_fixture.json)", () => {
    const f = JSON.parse(readFileSync(new URL("../../../docs/spec/demo_fixture.json", import.meta.url), "utf8"));
    const out = { gross_earned: 0n, reversed: 0n, net_earned: 0n, holding: 0n, available: 0n, reserved: 0n, paid: 0n };
    for (const o of f.orders) {
      if (o.attribution !== "locked" || !o.partner_id) continue;
      const gross = t({ E: o.eligible_value, C: o.collected, R: 0 });
      const net = t({ E: o.eligible_value, C: o.collected, R: o.refunded });
      out.gross_earned += gross;
      out.reversed += gross - net;
      out.net_earned += net;
      out.paid += BigInt(o.paid);
      if (o.maturity === "holding") out.holding += net;
      else out.available += net - BigInt(o.paid);
    }
    const e = f.expected;
    expect(out).toEqual({ gross_earned: BigInt(e.gross_earned), reversed: BigInt(e.reversed), net_earned: BigInt(e.net_earned), holding: BigInt(e.holding), available: BigInt(e.available), reserved: BigInt(e.reserved), paid: BigInt(e.paid) });
  });
});

describe("Sổ hoa hồng: bucket và bất biến", () => {
  it("dựng lại số dư từ bút toán; tổng ròng = giữ + khả dụng + giữ chi + đã chi − phải thu hồi", () => {
    const b = projectBalances([
      { type: "Earn", amount_minor: 1_000_000, from_bucket: null, to_bucket: "Holding" },
      { type: "Release", amount_minor: 1_000_000, from_bucket: "Holding", to_bucket: "Available" },
      { type: "Reserve", amount_minor: 800_000, from_bucket: "Available", to_bucket: "Reserved" },
      { type: "Settle", amount_minor: 800_000, from_bucket: "Reserved", to_bucket: "Paid" }
    ]);
    expect([b.available, b.paid, b.net_earned]).toEqual([200_000n, 800_000n, 1_000_000n]);
  });
  it("bút toán sai luật bucket hoặc số âm bị từ chối", () => {
    expect(() => projectBalances([{ type: "Release", amount_minor: 1, from_bucket: "Available", to_bucket: "Holding" }])).toThrow();
    expect(() => projectBalances([{ type: "Earn", amount_minor: -5, from_bucket: null, to_bucket: "Holding" }])).toThrow();
    expect(() => projectBalances([{ type: "Reserve", amount_minor: 5, from_bucket: "Available", to_bucket: "Reserved" }])).toThrow(/âm/);
  });
  it("AC25/AC26 kế hoạch đảo: Holding → Available → (Reserved: ngoại lệ) → Paid: Recover", () => {
    const p = planReversal({ holding: 100n, available: 50n, reserved: 30n, paid: 800n }, 980);
    expect(p.entries.map((e) => [e.type, e.from_bucket ?? e.to_bucket, e.amount])).toEqual([["Reverse", "Holding", 100n], ["Reverse", "Available", 50n], ["Recover", "Recoverable", 800n]]);
    expect(p.blocked_reserved).toBe(30n);
    expect(() => planReversal({ holding: 0n, available: 0n, reserved: 0n, paid: 0n }, 1)).toThrow();
  });
  it("phân bổ phần dư lớn nhất: tổng khớp nguồn, tie-break line_id", () => {
    const a = allocateLargestRemainder(100, [{ line_id: "L2", weight: 1 }, { line_id: "L1", weight: 1 }, { line_id: "L3", weight: 1 }]);
    expect(a.reduce((s, x) => s + x.amount, 0n)).toBe(100n);
    expect(a.find((x) => x.line_id === "L1")!.amount).toBe(34n);
  });
});

describe("Attribution POL-01 v1", () => {
  const confirmed = "2026-11-20T03:00:00.000Z";
  const ev = (o: Partial<EvidenceCandidate> & Pick<EvidenceCandidate, "id" | "kind" | "partner_id">): EvidenceCandidate => ({ membership_id: `mb_${o.partner_id}`, occurred_at: "2026-11-15T03:00:00.000Z", valid: true, ...o });
  it("AC15 lead được bảo vệ thắng coupon người khác; lưu bằng chứng bị loại", () => {
    const r = decideAttribution([ev({ id: "lead1", kind: "lead", partner_id: "P-001" }), ev({ id: "cp1", kind: "coupon", partner_id: "P-002" })], confirmed, POL);
    expect(r.state).toBe("locked");
    expect(r.winner?.partner_id).toBe("P-001");
    expect(r.considered.find((c) => c.id === "cp1")?.reason).toMatch(/ưu tiên thấp hơn/);
  });
  it("AC16 không có lead bảo vệ: chọn coupon hợp lệ thay vì click", () => {
    const r = decideAttribution([ev({ id: "lead_old", kind: "lead", partner_id: "P-001", occurred_at: "2026-10-01T00:00:00.000Z" }), ev({ id: "cp1", kind: "coupon", partner_id: "P-002" }), ev({ id: "ck1", kind: "click", partner_id: "P-003", occurred_at: "2026-11-19T00:00:00.000Z" })], confirmed, POL);
    expect([r.state, r.rule, r.winner?.partner_id]).toEqual(["locked", "valid_coupon", "P-002"]);
  });
  it("AC17 click 31 ngày trước xác nhận → NoAttribution", () => {
    const r = decideAttribution([ev({ id: "ck", kind: "click", partner_id: "P-003", occurred_at: "2026-10-20T03:00:00.000Z" })], confirmed, POL);
    expect([r.state, r.winner]).toEqual(["none", null]);
  });
  it("AC18 hai claim ngang ưu tiên → PendingReview, không trả cho ai", () => {
    const r = decideAttribution([ev({ id: "a", kind: "lead", partner_id: "P-004" }), ev({ id: "b", kind: "lead", partner_id: "P-001" })], confirmed, POL);
    expect([r.state, r.winner]).toEqual(["pending_review", null]);
  });
  it("UTM không đủ làm bằng chứng", () => {
    const r = decideAttribution([ev({ id: "u", kind: "utm", partner_id: "P-001" })], confirmed, POL);
    expect(r.state).toBe("none");
  });
});

describe("Link, che dữ liệu, máy trạng thái", () => {
  it("AC11 chặn domain ngoài allowlist và tham số chuyển hướng", () => {
    expect(checkLandingUrl("https://learn.example.test/ai", ["learn.example.test"]).ok).toBe(true);
    expect(checkLandingUrl("https://evil.example.com/", ["learn.example.test"]).ok).toBe(false);
    expect(checkLandingUrl("http://learn.example.test/", ["learn.example.test"]).ok).toBe(false);
    expect(checkLandingUrl("https://learn.example.test/?next=https://evil.com", ["learn.example.test"]).ok).toBe(false);
  });
  it("link không chứa PII; che số điện thoại và tài khoản", () => {
    expect(containsPii("https://go.example.test/r/k7Qx2")).toBe(false);
    expect(containsPii("https://go.example.test/r?email=a@b.vn")).toBe(true);
    expect(maskPhone("0912345678")).toBe("091••••678");
    expect(maskAccount("4821")).toBe("•••• 4821");
  });
  it("hiển thị tiền không dùng float", () => {
    expect(vnd(800000)).toBe("800.000 đ");
    expect(vndShort(2_200_000)).toBe("2,2 triệu");
    expect(vndShort(25_000_000)).toBe("25 triệu");
  });
  it("máy trạng thái: batch Draft không nhảy thẳng Sending; timeout không thành Failed tự động", () => {
    expect(() => assertTransition("batch", "draft", "sending")).toThrow();
    expect(() => assertTransition("payout_line", "unknown", "succeeded")).not.toThrow();
    expect(() => assertTransition("application", "approved", "draft")).toThrow();
  });
});
