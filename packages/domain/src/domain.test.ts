import { describe, expect, it } from "vitest";
import { agingTotals, allocateByLargestRemainder, applyWaterfall, calculateOrder, checkAllocate, checkRefund, dsum, D, dstr, orderLedger, receiptBalance, receiptOrderAvailable, rebalanceSchedule, totalsReconcile, validateSchedule, type AllocationEntry, type RefundLite } from "./index";
import { contentHash, signWebhook, statementFingerprint, verifyWebhook } from "./server";
import { diffClauses, missingVariables } from "./contract";

const AS_OF = "2026-11-23";

/** Bộ DEMO-A (đặc tả mục 12) dựng ở mức thuần để kiểm tra định nghĩa, độc lập với fixtures DB. */
const entries: AllocationEntry[] = [
  { receipt_id: "TX-001", order_id: "DH-201", amount: "60000000", entry_type: "allocate", status: "posted", effective_date: "2026-11-18" },
  { receipt_id: "TX-002", order_id: "DH-201", amount: "30000000", entry_type: "allocate", status: "posted", effective_date: "2026-11-20" },
  { receipt_id: "TX-002", order_id: "DH-201", amount: "6000000", entry_type: "refund", status: "posted", effective_date: "2026-11-21" },
  { receipt_id: "TX-003", order_id: "DH-202", amount: "20000000", entry_type: "allocate", status: "posted", effective_date: "2026-11-14" },
  { receipt_id: "TX-004", order_id: "DH-203", amount: "40000000", entry_type: "allocate", status: "posted", effective_date: "2026-11-19" }
];
const refunds: RefundLite[] = [{ receipt_id: "TX-002", order_id: "DH-201", amount: "6000000", status: "succeeded" }];
const orders = [
  { id: "DH-201", original: "120000000", adj: [{ delta: "-6000000", status: "approved" }], inst: [["2026-11-20", "60000000"], ["2026-11-30", "30000000"], ["2026-12-20", "24000000"]] },
  { id: "DH-202", original: "80000000", adj: [], inst: [["2026-11-15", "30000000"], ["2026-11-30", "10000000"], ["2026-12-05", "40000000"]] },
  { id: "DH-203", original: "40000000", adj: [], inst: [["2026-11-20", "40000000"]] },
  { id: "DH-204", original: "20000000", adj: [], inst: [["2026-11-10", "20000000"]] }
] as const;
const receipts = [
  { id: "TX-001", amount: "60000000", status: "confirmed" as const },
  { id: "TX-002", amount: "30000000", status: "confirmed" as const },
  { id: "TX-003", amount: "20000000", status: "confirmed" as const },
  { id: "TX-004", amount: "40000000", status: "confirmed" as const },
  { id: "TX-005", amount: "5000000", status: "confirmed" as const },
  { id: "TX-006", amount: "2000000", status: "pending_verification" as const }
];

describe("DEMO-A (AC38)", () => {
  const ledgers = orders.map((o) => ({ o, l: orderLedger({ original_total: o.original, adjustments: [...o.adj], entries: entries.filter((e) => e.order_id === o.id), as_of: AS_OF }) }));
  it("từng đơn đúng đặc tả", () => {
    const m = Object.fromEntries(ledgers.map((x) => [x.o.id, x.l]));
    expect(m["DH-201"]).toMatchObject({ obligation: "114000000", gross_allocated: "90000000", refunded: "6000000", net_allocated: "84000000", receivable: "30000000", payment_status: "partial" });
    expect(m["DH-202"]).toMatchObject({ obligation: "80000000", net_allocated: "20000000", receivable: "60000000" });
    expect(m["DH-203"]).toMatchObject({ obligation: "40000000", net_allocated: "40000000", receivable: "0", payment_status: "paid" });
    expect(m["DH-204"]).toMatchObject({ obligation: "20000000", net_allocated: "0", receivable: "20000000", payment_status: "unpaid" });
  });
  it("tổng 254 / 150 / 6 / 144 / 110, quá hạn 30, chưa tới hạn 80", () => {
    const sum = (k: keyof (typeof ledgers)[number]["l"]) => dstr(dsum(ledgers.map((x) => x.l[k] as string)));
    expect(sum("original")).toBe("260000000");
    expect(sum("adjustments_down")).toBe("6000000");
    expect(sum("obligation")).toBe("254000000");
    expect(sum("gross_allocated")).toBe("150000000");
    expect(sum("refunded")).toBe("6000000");
    expect(sum("net_allocated")).toBe("144000000");
    expect(sum("receivable")).toBe("110000000");
    const items = ledgers.flatMap((x) => applyWaterfall(x.o.inst.map(([d, a], i) => ({ id: `${x.o.id}-${i + 1}`, seq: i + 1, amount: a, due_date: d })), x.l.net_allocated, AS_OF).items);
    const ag = agingTotals(items);
    expect(ag.overdue).toBe("30000000");
    expect(ag.d8_30).toBe("30000000");
    expect(ag.not_due).toBe("80000000");
    expect(ag.total).toBe("110000000");
    const dh201 = items.filter((i) => i.id.startsWith("DH-201"));
    expect(dh201.map((i) => i.allocated_net)).toEqual(["60000000", "24000000", "0"]);
    const dh202 = items.filter((i) => i.id.startsWith("DH-202"));
    expect(dh202[0]).toMatchObject({ remaining: "10000000", days_overdue: 8, bucket: "d8_30" });
  });
  it("toàn sổ: thu xác nhận 155, thu ròng 149, chưa phân bổ 5; TX-006 không tính", () => {
    const bals = receipts.map((r) => receiptBalance(r, entries, refunds));
    expect(dstr(dsum(bals.map((b) => b.captured)))).toBe("155000000");
    expect(dstr(dsum(bals.map((b) => D(b.captured).minus(b.refunded))))).toBe("149000000");
    expect(dstr(dsum(bals.map((b) => b.unallocated)))).toBe("5000000");
    expect(bals[5].captured).toBe("0");
    expect(bals[1]).toMatchObject({ unallocated: "0", refundable: "24000000" });
  });
});

describe("Hoàn tiền và giảm nghĩa vụ (AC26, AC27)", () => {
  const e: AllocationEntry[] = [
    { receipt_id: "R1", order_id: "O", amount: "90000000", entry_type: "allocate", status: "posted" },
    { receipt_id: "R1", order_id: "O", amount: "6000000", entry_type: "refund", status: "posted" }
  ];
  it("hoàn nhưng không giảm nghĩa vụ: còn 36", () => {
    expect(orderLedger({ original_total: "120000000", adjustments: [], entries: e }).receivable).toBe("36000000");
  });
  it("hoàn đồng thời giảm nghĩa vụ: còn 30", () => {
    expect(orderLedger({ original_total: "120000000", adjustments: [{ delta: "-6000000", status: "approved" }], entries: e }).receivable).toBe("30000000");
  });
  it("điều chỉnh chưa duyệt không đổi nghĩa vụ", () => {
    expect(orderLedger({ original_total: "120000000", adjustments: [{ delta: "-6000000", status: "pending_approval" }], entries: e }).obligation).toBe("120000000");
  });
});

describe("Giữ chỗ số dư (AC21, AC28)", () => {
  it("đề xuất phân bổ giữ chỗ: người sau thấy số dư mới", () => {
    const r = { id: "TX-005", amount: "5000000", status: "confirmed" as const };
    const first: AllocationEntry = { receipt_id: "TX-005", order_id: "DH-202", amount: "5000000", entry_type: "allocate", status: "proposed" };
    expect(checkAllocate(receiptBalance(r, [], []), "5000000").ok).toBe(true);
    const after = receiptBalance(r, [first], []);
    expect(after.available_to_allocate).toBe("0");
    expect(checkAllocate(after, "5000000")).toMatchObject({ ok: false, shortfall: "5000000" });
  });
  it("hai yêu cầu hoàn đồng thời không vượt số đã phân bổ", () => {
    const r = { id: "R", amount: "30000000", status: "confirmed" as const };
    const e: AllocationEntry[] = [{ receipt_id: "R", order_id: "O", amount: "30000000", entry_type: "allocate", status: "posted" }];
    const ref1: RefundLite = { receipt_id: "R", order_id: "O", amount: "20000000", status: "pending_approval" };
    const bal = receiptBalance(r, e, [ref1]);
    expect(bal.refundable).toBe("10000000");
    const oa = receiptOrderAvailable("R", "O", e, [ref1]);
    expect(checkRefund(bal, "15000000", oa).ok).toBe(false);
    expect(checkRefund(bal, "10000000", oa).ok).toBe(true);
  });
  it("khoản chờ kiểm tra không phân bổ, không hoàn được", () => {
    const b = receiptBalance({ id: "X", amount: "2000000", status: "pending_verification" }, [], []);
    expect(b.available_to_allocate).toBe("0");
    expect(checkRefund(b, "1").ok).toBe(false);
  });
});

describe("Tính đơn (AC03, AC05)", () => {
  it("thuế chưa xác định chặn tổng cuối, không mặc định 0%", () => {
    const t = calculateOrder({ currency: "VND", lines: [{ key: "A", quantity: "1", unit_price: "1000000", tax_state: "unknown" }] });
    expect(t.total).toBeNull();
    expect(t.tax_complete).toBe(false);
    expect(t.blockers[0].code).toBe("TAX_NOT_CONFIGURED");
  });
  it("giảm toàn đơn nhiều dòng: tổng dòng khớp tổng đơn, phần dư theo phần lẻ lớn nhất", () => {
    const t = calculateOrder({
      currency: "VND",
      lines: [
        { key: "A", quantity: "1", unit_price: "333333", tax_state: "configured", tax_rate: "0.1" },
        { key: "B", quantity: "1", unit_price: "333333", tax_state: "configured", tax_rate: "0.1" },
        { key: "C", quantity: "1", unit_price: "333334", tax_state: "configured", tax_rate: "0.1" }
      ],
      order_discount: "100001"
    });
    expect(dstr(dsum(t.lines.map((l) => l.order_discount_share)))).toBe("100001");
    expect(t.subtotal).toBe("899999");
    expect(totalsReconcile(t)).toBe(true);
    expect(allocateByLargestRemainder("10", ["1", "1", "1"]).map(dstr)).toEqual(["4", "3", "3"]);
  });
});

describe("Lịch thu (AC13, AC14, AC15)", () => {
  it("tổng lịch lệch đơn bị từ chối, chỉ rõ phần lệch", () => {
    const v = validateSchedule([{ amount: "40000000" }, { amount: "30000000" }], "80000000");
    expect(v.ok).toBe(false);
    expect(v.diff).toBe("-10000000");
  });
  it("đợt chưa có hạn không vào quá hạn", () => {
    const w = applyWaterfall([{ id: "a", seq: 1, amount: "10", due_date: null }], "0", AS_OF);
    expect(w.items[0].bucket).toBe("no_due");
    expect(agingTotals(w.items).overdue).toBe("0");
  });
  it("giảm nghĩa vụ 6 triệu: lịch DH-201 60/30/30 → 60/30/24", () => {
    const r = rebalanceSchedule([{ id: "1", seq: 1, amount: "60000000", due_date: "2026-11-20" }, { id: "2", seq: 2, amount: "30000000", due_date: "2026-11-30" }, { id: "3", seq: 3, amount: "30000000", due_date: "2026-12-20" }], "84000000", "-6000000", AS_OF);
    expect(r.items.map((i) => i.amount)).toEqual(["60000000", "30000000", "24000000"]);
  });
});

describe("Hợp đồng, webhook, sao kê", () => {
  it("hash đổi khi nội dung đổi (AC07)", () => {
    expect(contentHash({ a: 1, b: 2 })).toBe(contentHash({ b: 2, a: 1 }));
    expect(contentHash({ a: 1 })).not.toBe(contentHash({ a: 2 }));
  });
  it("biến thiếu được chỉ rõ (AC08)", () => {
    expect(missingVariables([{ key: "buyer.rep", label: "Đại diện bên mua", required: true }], { "buyer.rep": " " }).map((v) => v.key)).toEqual(["buyer.rep"]);
  });
  it("so sánh điều khoản", () => {
    const d = diffClauses([{ key: "a", title: "A", text: "1" }], [{ key: "a", title: "A", text: "2" }, { key: "b", title: "B", text: "x" }]);
    expect(d.map((x) => x.change)).toEqual(["changed", "added"]);
  });
  it("webhook sai chữ ký hoặc quá hạn bị từ chối (AC18)", () => {
    const body = JSON.stringify({ id: "evt_1" });
    const h = signWebhook("s3cret", body, 1000);
    expect(verifyWebhook("s3cret", body, h, 1000).ok).toBe(true);
    expect(verifyWebhook("other", body, h, 1000).reason).toBe("signature_mismatch");
    expect(verifyWebhook("s3cret", body, h, 2000).reason).toBe("timestamp_out_of_tolerance");
  });
  it("fingerprint sao kê không gộp mù hai giao dịch cùng tiền/ngày", () => {
    const a = statementFingerprint({ namespace: "bank_demo", account: "A", date: AS_OF, amount: "5000000", description: "CK", occurrence: 1 });
    const b = statementFingerprint({ namespace: "bank_demo", account: "A", date: AS_OF, amount: "5000000", description: "CK", occurrence: 2 });
    expect(a).not.toBe(b);
  });
});
