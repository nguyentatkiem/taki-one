/**
 * G4 · Hoàn huỷ và thu hồi (M20, AC24, AC25, đặc tả mục 8).
 * Ảnh hưởng của một khoản hoàn lên từng dòng: target trước hoàn → điều chỉnh → target sau hoàn, Reverse (từ Đang giữ/Khả dụng),
 * Recover (hoàn sau chi: nghĩa vụ phải thu hồi, KHÔNG rút tiền tài khoản đối tác, Paid lịch sử giữ nguyên), phần chạm khoản đang giữ
 * cho lệnh chi (ngoại lệ, giữ reservation). Số liệu lấy từ bút toán thật đã ghi cho sự kiện hoàn (khoá reverse:/recover:<event_id>).
 */
import type { Queryable } from "@taki/db";
import { toMinor } from "@taki/domain";
import { isoOf, lineCalculation, type Visible } from "./g4-calc";

export interface RefundLineView {
  line_id: string;
  order_id: string;
  partner: { id: string; code: string; name: string } | null;
  refund_minor: string;
  source_event_id: string;
  source_version: number;
  confirmed_at: string | null;
  eligible_minor: string;
  collected_minor: string;
  refunded_total_minor: string;
  before_target_minor: string | null;
  adjustment_minor: string | null;
  after_target_minor: string | null;
  applied: boolean;
  reverse_minor: string;
  reverse_from: { bucket: string; amount_minor: string }[];
  recover_minor: string;
  blocked_reserved_minor: string;
  paid_line_minor: string;
  available_line_minor: string;
  holding_line_minor: string;
  recoverable_line_minor: string;
  entries: { code: string; type: string; amount_minor: string; from_bucket: string | null; to_bucket: string | null; source_ref: string | null; target_after_minor: string | null; period_code: string; period_of_origin: string | null }[];
  recoverables: { code: string; amount_minor: string; treatment: string; state: string; note: string | null }[];
  exceptions: { code: string; kind: string; amount_minor: string | null; state: string; note: string }[];
  status: { key: "applied" | "exception" | "blocked" | "no_effect"; label: string };
  source_matched: boolean;
}

const big = (v: unknown) => (v === null || v === undefined ? 0n : toMinor(v as string));

async function lineEffect(q: Queryable, ref: string, a: Record<string, any>, at: string): Promise<RefundLineView | null> {
  const calc = await lineCalculation(q, a.order_line_id, at);
  if (!calc) return null;
  const step = calc.steps.find((s) => s.kind === "refund" && s.event_id === a.source_event_id && s.ref === ref) ?? null;
  const entries = step?.entries ?? [];
  const reverse = entries.filter((e) => e.type === "Reverse");
  const recover = entries.filter((e) => e.type === "Recover");
  const posted = step ? BigInt(step.posted_delta) : 0n;
  const afterPosted = entries.map((e) => e.target_after_minor).filter((v): v is string => v !== null).pop() ?? null;
  const exceptions = calc.exceptions.filter((x: any) => x.source_ref === ref).map((x: any) => ({ code: x.code, kind: x.kind, amount_minor: x.amount_minor ?? null, state: x.state, note: x.note }));
  const blockedReserved = exceptions.filter((x) => x.kind === "reversal_on_reserved" && x.state === "open").reduce((s, x) => s + big(x.amount_minor), 0n);
  let before: bigint | null = null;
  let adjustment: bigint | null = null;
  let after: bigint | null = null;
  if (entries.length && afterPosted !== null) {
    after = BigInt(afterPosted);
    adjustment = posted - blockedReserved;
    before = after - adjustment;
  } else if (step && step.target_after !== null && step.formula_delta !== null) {
    after = BigInt(step.target_after);
    adjustment = BigInt(step.formula_delta);
    before = after - adjustment;
  }
  const status: RefundLineView["status"] = exceptions.some((x) => x.state === "open")
    ? { key: "exception", label: "Ngoại lệ cần xác minh: giữ nguyên reservation, không trả về Khả dụng" }
    : entries.length
      ? { key: "applied", label: recover.length ? "Đã đảo và ghi khoản phải thu hồi" : "Đã đảo theo target mới" }
      : calc.blocking
        ? { key: "blocked", label: `Không đổi sổ: ${calc.blocking.label}` }
        : { key: "no_effect", label: "Không phát sinh bút toán (dòng chưa ghi hoa hồng)" };
  return {
    line_id: calc.line_id,
    order_id: calc.order_id,
    partner: calc.partner ? { id: calc.partner.id, code: calc.partner.code, name: calc.partner.name } : null,
    refund_minor: big(a.amount_minor).toString(),
    source_event_id: a.source_event_id,
    source_version: Number(a.source_version),
    confirmed_at: isoOf(a.confirmed_at),
    eligible_minor: calc.eligible_minor,
    collected_minor: calc.collected_minor,
    refunded_total_minor: calc.refunded_minor,
    before_target_minor: before === null ? null : before.toString(),
    adjustment_minor: adjustment === null ? null : adjustment.toString(),
    after_target_minor: after === null ? null : after.toString(),
    applied: entries.length > 0,
    reverse_minor: reverse.reduce((s, e) => s + BigInt(e.amount_minor), 0n).toString(),
    reverse_from: reverse.map((e) => ({ bucket: e.from_bucket ?? "", amount_minor: e.amount_minor })),
    recover_minor: recover.reduce((s, e) => s + BigInt(e.amount_minor), 0n).toString(),
    blocked_reserved_minor: blockedReserved.toString(),
    paid_line_minor: calc.balances.paid,
    available_line_minor: calc.balances.available,
    holding_line_minor: calc.balances.holding,
    recoverable_line_minor: calc.balances.recoverable,
    entries: entries.map((e) => ({ code: e.code, type: e.type, amount_minor: e.amount_minor, from_bucket: e.from_bucket, to_bucket: e.to_bucket, source_ref: e.source_ref, target_after_minor: e.target_after_minor, period_code: e.period_code, period_of_origin: e.period_of_origin })),
    recoverables: calc.recoverables.filter((r: any) => r.refund_ref === ref).map((r: any) => ({ code: r.code, amount_minor: r.amount_minor, treatment: r.treatment, state: r.state, note: r.note ?? null })),
    exceptions,
    status,
    source_matched: entries.length > 0 && entries.every((e) => e.source_ref === ref)
  };
}

const visibleLine = (visible: Visible, partnerId: string | null) => (visible === "all" ? true : Boolean(partnerId && visible.includes(partnerId)));

/** Chi tiết một khoản hoàn (theo refund_ref hoặc event_id). null = không có trong phạm vi. */
export async function refundDetail(q: Queryable, ref: string, visible: Visible, at: string, demo: boolean) {
  const allocs = (await q.query("SELECT ra.refund_ref, ra.order_line_id, ra.amount_minor::text amount_minor, ra.source_event_id, ra.source_version, ra.confirmed_at, ra.received_at, ol.partner_id FROM refund_allocations ra JOIN order_lines ol ON ol.id = ra.order_line_id WHERE ra.refund_ref = $1 OR ra.source_event_id = $1 ORDER BY ra.order_line_id", [ref])).rows.filter((a: any) => visibleLine(visible, a.partner_id));
  if (!allocs.length) {
    // Có thể đang chờ sự kiện trước (sai thứ tự) hoặc bị từ chối: chưa có phân bổ hoàn lưu trong sổ
    const inbox = (await q.query("SELECT event_id, producer, aggregate_id, aggregate_version, status, result, payload, occurred_at, received_at FROM source_event_inbox WHERE event_type = 'RefundConfirmed' AND (event_id = $1 OR payload->>'refund_ref' = $1) ORDER BY received_at DESC LIMIT 1", [ref])).rows[0];
    if (!inbox) return null;
    const lines = (await q.query<{ id: string; partner_id: string | null }>("SELECT id, partner_id FROM order_lines WHERE order_id = $1", [inbox.aggregate_id])).rows;
    if (!lines.some((l) => visibleLine(visible, l.partner_id)) && !(visible === "all")) return null;
    return {
      refund_ref: String(inbox.payload?.refund_ref ?? ref),
      order_ids: [inbox.aggregate_id as string],
      source: { producer: inbox.producer, label: `${inbox.producer === "app05" ? "App 05" : inbox.producer}${demo ? " · Dữ liệu demo" : ""}`, event_id: inbox.event_id, version: Number(inbox.aggregate_version), status: inbox.status, occurred_at: isoOf(inbox.occurred_at), received_at: isoOf(inbox.received_at) },
      status: { key: inbox.status, label: inbox.status === "waiting_predecessor" ? "Chờ sự kiện trước: chưa áp dụng, không bỏ qua" : inbox.status === "rejected" ? "Bị từ chối: thiếu dữ liệu nguồn" : "Đã nhận, chờ xử lý" },
      kind: null,
      total_refund_minor: (Array.isArray(inbox.payload?.allocations) ? inbox.payload.allocations : []).reduce((s: bigint, x: any) => s + big(x.amount_minor), 0n).toString(),
      lines: [] as RefundLineView[],
      totals: null,
      pending: true,
      note: inbox.result?.note ?? null
    };
  }
  const first = allocs[0];
  const inbox = (await q.query("SELECT event_id, producer, status, aggregate_version, occurred_at, received_at FROM source_event_inbox WHERE event_id = $1", [first.source_event_id])).rows[0] ?? null;
  const lines: RefundLineView[] = [];
  for (const a of allocs) {
    const v = await lineEffect(q, first.refund_ref, a, at);
    if (v) lines.push(v);
  }
  const sum = (f: (l: RefundLineView) => string | null) => lines.reduce((s, l) => s + big(f(l)), 0n).toString();
  const total = lines.reduce((s, l) => s + BigInt(l.refund_minor), 0n);
  const full = lines.every((l) => BigInt(l.refunded_total_minor) >= (BigInt(l.collected_minor) < BigInt(l.eligible_minor) ? BigInt(l.collected_minor) : BigInt(l.eligible_minor)));
  const anyException = lines.some((l) => l.status.key === "exception");
  const producer = inbox?.producer ?? "app05";
  return {
    refund_ref: first.refund_ref as string,
    order_ids: [...new Set(lines.map((l) => l.order_id))],
    source: { producer, label: `${producer === "app05" ? "App 05" : producer}${demo ? " · Dữ liệu demo" : ""}`, event_id: first.source_event_id as string, version: Number(first.source_version), status: inbox?.status ?? "processed", occurred_at: isoOf(first.confirmed_at), received_at: isoOf(first.received_at) },
    status: anyException ? { key: "exception", label: "Ngoại lệ cần xác minh" } : { key: "confirmed", label: demo ? "Đã xác nhận mẫu" : "Đã xác nhận" },
    kind: full ? "full" : "partial",
    total_refund_minor: total.toString(),
    lines,
    totals: { before_target_minor: sum((l) => l.before_target_minor), adjustment_minor: sum((l) => l.adjustment_minor), after_target_minor: sum((l) => l.after_target_minor), reverse_minor: sum((l) => l.reverse_minor), recover_minor: sum((l) => l.recover_minor), blocked_reserved_minor: sum((l) => l.blocked_reserved_minor), paid_line_minor: sum((l) => l.paid_line_minor), available_line_minor: sum((l) => l.available_line_minor) },
    pending: false,
    note: "Hoàn sau khi đã chi tạo khoản cần thu hồi hoặc bù trừ theo chính sách; không tự rút tiền đối tác."
  };
}

export type RefundDetail = NonNullable<Awaited<ReturnType<typeof refundDetail>>>;

/** Danh sách khoản hoàn trong phạm vi (đã áp dụng + đang chờ sự kiện trước). */
export async function refundList(q: Queryable, visible: Visible, at: string, demo: boolean, partnerId: string | null) {
  const refs = (await q.query<{ refund_ref: string; partner_id: string | null; confirmed_at: Date }>("SELECT ra.refund_ref, ol.partner_id, max(ra.confirmed_at) confirmed_at FROM refund_allocations ra JOIN order_lines ol ON ol.id = ra.order_line_id GROUP BY ra.refund_ref, ol.partner_id ORDER BY max(ra.confirmed_at) DESC LIMIT 300")).rows.filter((r) => visibleLine(visible, r.partner_id) && (!partnerId || r.partner_id === partnerId));
  const seen = new Set<string>();
  const out: RefundDetail[] = [];
  for (const r of refs) {
    if (seen.has(r.refund_ref)) continue;
    seen.add(r.refund_ref);
    const d = await refundDetail(q, r.refund_ref, visible, at, demo);
    if (d) out.push(d);
  }
  const waiting = (await q.query("SELECT event_id, payload->>'refund_ref' AS refund_ref, aggregate_id FROM source_event_inbox WHERE event_type = 'RefundConfirmed' AND status IN ('received','waiting_predecessor','rejected') ORDER BY received_at DESC LIMIT 50")).rows;
  for (const w of waiting) {
    const ref = String(w.refund_ref ?? w.event_id);
    if (seen.has(ref)) continue;
    const lines = (await q.query<{ partner_id: string | null }>("SELECT partner_id FROM order_lines WHERE order_id = $1", [w.aggregate_id])).rows;
    if (partnerId && !lines.some((l) => l.partner_id === partnerId)) continue;
    const d = await refundDetail(q, ref, visible, at, demo);
    if (d) {
      seen.add(ref);
      out.push(d);
    }
  }
  return out;
}
