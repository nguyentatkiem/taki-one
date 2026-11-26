/**
 * Attribution: credit theo order/model không vượt 1 (T024); revenue attributed = net revenue × credit,
 * không phải incremental. Hoàn tiền sau kỳ tạo revision, raw order giữ lịch sử (T023).
 */
export interface Credit { order_id: string; model_version: string; touch_id: string; channel: string; credit: number }

export function validateCredits(credits: Credit[]): { ok: boolean; conflicts: { order_id: string; model_version: string; total: number }[] } {
  const sums = new Map<string, number>();
  for (const c of credits) {
    if (c.credit < 0 || c.credit > 1) return { ok: false, conflicts: [{ order_id: c.order_id, model_version: c.model_version, total: c.credit }] };
    const k = `${c.order_id}|${c.model_version}`;
    sums.set(k, (sums.get(k) ?? 0) + c.credit);
  }
  const conflicts = [...sums.entries()].filter(([, t]) => t > 1 + 1e-9).map(([k, total]) => { const [order_id, model_version] = k.split("|"); return { order_id, model_version, total }; });
  return { ok: conflicts.length === 0, conflicts };
}

export interface OrderSnapshot { order_id: string; currency: string; gross_minor: bigint; discount_minor: bigint; refunded_minor: bigint; status: "confirmed" | "cancelled" | "refunded" | "partially_refunded" }

export function netRevenue(o: OrderSnapshot): bigint {
  if (o.status === "cancelled") return 0n;
  const n = o.gross_minor - o.discount_minor - o.refunded_minor;
  return n > 0n ? n : 0n;
}

/** Tổng doanh thu phân bổ cho kênh, tách theo currency (không cộng khác tiền tệ, T025). */
export function attributedRevenue(orders: OrderSnapshot[], credits: Credit[], channel: string, modelVersion: string): Record<string, bigint> {
  const byOrder = new Map(orders.map((o) => [o.order_id, o]));
  const out: Record<string, bigint> = {};
  for (const c of credits) {
    if (c.channel !== channel || c.model_version !== modelVersion) continue;
    const o = byOrder.get(c.order_id);
    if (!o) continue;
    const share = BigInt(Math.round(c.credit * 10_000));
    out[o.currency] = (out[o.currency] ?? 0n) + (netRevenue(o) * share) / 10_000n;
  }
  return out;
}
