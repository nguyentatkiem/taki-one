/**
 * CRM, doanh thu và phân bổ (đặc tả mục 9, S11).
 * Cùng một đơn có thể được nhiều nền tảng tự nhận công nhưng doanh thu gốc chỉ ghi một lần.
 */
export interface OrderInput {
  source: string;
  external_id: string;
  gross_minor: bigint;
  discount_minor: bigint;
  refunded_minor: bigint;
  currency: string;
  state: "paid" | "pending" | "refunded" | "cancelled";
}

export function netRevenue(o: OrderInput): bigint {
  if (o.state === "cancelled" || o.state === "pending") return 0n;
  const net = o.gross_minor - o.discount_minor - o.refunded_minor;
  return net > 0n ? net : 0n;
}

/** Khử trùng đơn theo (source, external_id); trả danh sách duy nhất, giữ bản mới nhất. */
export function dedupeOrders<T extends { source: string; external_id: string }>(orders: T[]): T[] {
  const m = new Map<string, T>();
  for (const o of orders) m.set(`${o.source}::${o.external_id}`, o);
  return [...m.values()];
}

export interface AssignmentInput {
  order_id: string;
  touchpoint_id: string | null;
  channel: string | null;
  weight: number;
  model_version: string;
}

export function validateAssignments(assignments: AssignmentInput[]): { ok: boolean; errors: string[] } {
  const byOrder = new Map<string, number>();
  const errors: string[] = [];
  for (const a of assignments) {
    if (a.weight < 0 || a.weight > 1) errors.push(`Trọng số đơn ${a.order_id} ngoài [0,1]`);
    const key = `${a.order_id}::${a.model_version}`;
    byOrder.set(key, (byOrder.get(key) ?? 0) + a.weight);
  }
  for (const [k, w] of byOrder) if (w > 1 + 1e-9) errors.push(`Tổng trọng số ${k} = ${w.toFixed(3)} vượt 1`);
  return { ok: errors.length === 0, errors };
}

export interface AllocationResult {
  by_channel: Record<string, bigint>;
  unallocated_minor: bigint;
  unmatched_order_ids: string[];
}

/**
 * Phân bổ doanh thu net theo trọng số. Phần chưa phân bổ giữ riêng; đơn thiếu touchpoint vào unmatched,
 * không tự gán kênh thắng.
 */
export function allocateRevenue(orders: { id: string; net_minor: bigint }[], assignments: AssignmentInput[], modelVersion: string): AllocationResult {
  const byChannel: Record<string, bigint> = {};
  let unallocated = 0n;
  const unmatched: string[] = [];
  for (const o of orders) {
    const as = assignments.filter((a) => a.order_id === o.id && a.model_version === modelVersion && a.channel);
    if (!as.length) {
      unmatched.push(o.id);
      unallocated += o.net_minor;
      continue;
    }
    let allocated = 0n;
    for (const a of as) {
      const amt = (o.net_minor * BigInt(Math.round(a.weight * 1_000_000))) / 1_000_000n;
      byChannel[a.channel!] = (byChannel[a.channel!] ?? 0n) + amt;
      allocated += amt;
    }
    unallocated += o.net_minor - allocated;
  }
  return { by_channel: byChannel, unallocated_minor: unallocated, unmatched_order_ids: unmatched };
}

/** Tổng giá trị nền tảng tự nhận: chỉ hiển thị riêng, không bao giờ cộng thành doanh thu thật. */
export function platformClaimedOverlap(businessNetMinor: bigint, platformClaims: Record<string, bigint>): { platform_sum_minor: bigint; over_claim_minor: bigint } {
  const s = Object.values(platformClaims).reduce((a, b) => a + b, 0n);
  return { platform_sum_minor: s, over_claim_minor: s > businessNetMinor ? s - businessNetMinor : 0n };
}
