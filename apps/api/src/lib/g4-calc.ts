/**
 * G4 · Tính hoa hồng, sổ, hoàn, kỳ đối soát, bảng kê: hàm đọc/dựng dùng chung (nhận q của transaction, KHÔNG gọi ctx.q).
 * Đặc tả mục 7, 8, 9; master prompt "COMMISSION ENGINE", "SỔ VÀ CHI TRẢ".
 *
 * - lineCalculation: E, C, R, B = max(0, min(E, C) − R), target theo tỷ lệ ĐÃ GHIM trên dòng, đã ghi (projection dòng), chênh lệch,
 *   từng bước lũy kế theo sự kiện nguồn (RCPT/REF) và bút toán thật đã ghi cho từng bước (M18, AC19, AC20, AC24).
 * - Bảng kê: ứng viên bút toán của đối tác trong kỳ CHƯA thuộc bảng kê gốc nào đang hiệu lực (một entry chỉ vào một bảng kê gốc),
 *   snapshot ổn định + content_hash (contentHash), số đầu kỳ dựng từ các kỳ trước.
 * - Kỳ: bảng kiểm Earn − Reverse, biến động bucket, Reserved, batch nháp không đổi số dư, ngoại lệ nguồn (M21, AC40).
 * Tiền luôn là bigint trong tính toán và chuỗi số nguyên khi trả ra; không dùng float.
 */
import type { Queryable } from "@taki/db";
import { CommissionInputError, commissionTarget, emptyBalances, projectBalances, toMinor, type Balances } from "@taki/domain";
import { contentHash } from "@taki/domain/server";
import { blockingReason, maturityOf } from "./ledger";

export type Visible = "all" | string[];

export const str = (v: bigint | null | undefined): string | null => (v === null || v === undefined ? null : v.toString());
export function isoOf(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  return new Date(String(v)).toISOString();
}
export function dateOf(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}
const big = (v: unknown): bigint => (v === null || v === undefined ? 0n : toMinor(v as string));

/** Điều kiện phạm vi đối tác cho SQL động (thêm tham số vào mảng params). */
export function scopeSql(col: string, visible: Visible, params: unknown[]): string {
  if (visible === "all") return "TRUE";
  params.push(visible);
  return `${col} = ANY($${params.length})`;
}

// ---------------------------------------------------------------- Bút toán

export const ENTRY_COLS =
  "e.id, e.code, e.partner_id, e.order_line_id, e.policy_version_id, e.type, e.amount_minor::text AS amount_minor, e.currency, e.from_bucket, e.to_bucket, e.source_key, e.source_ref, e.target_after_minor::text AS target_after_minor, e.period_code, e.period_of_origin, e.payout_line_id, e.adjustment_id, e.reason, e.actor_id, e.occurred_at, e.created_at";

export interface EntryOut {
  id: string;
  code: string;
  partner_id: string;
  order_line_id: string | null;
  policy_version_id: string | null;
  type: string;
  amount_minor: string;
  /** Ảnh hưởng tới tổng hoa hồng ròng: Earn +, Reverse/Recover −, chuyển bucket 0. */
  signed_minor: string;
  currency: string;
  from_bucket: string | null;
  to_bucket: string | null;
  source_key: string;
  source_ref: string | null;
  target_after_minor: string | null;
  period_code: string;
  period_of_origin: string | null;
  payout_line_id: string | null;
  adjustment_id: string | null;
  reason: string | null;
  actor_id: string;
  occurred_at: string;
  created_at: string;
}

export function signedOf(type: string, amount: bigint): bigint {
  if (type === "Earn") return amount;
  if (type === "Reverse" || type === "Recover") return -amount;
  return 0n;
}

export function normEntry(r: Record<string, any>): EntryOut {
  const amount = big(r.amount_minor);
  return {
    id: r.id,
    code: r.code,
    partner_id: r.partner_id,
    order_line_id: r.order_line_id ?? null,
    policy_version_id: r.policy_version_id ?? null,
    type: r.type,
    amount_minor: amount.toString(),
    signed_minor: signedOf(r.type, amount).toString(),
    currency: r.currency ?? "VND",
    from_bucket: r.from_bucket ?? null,
    to_bucket: r.to_bucket ?? null,
    source_key: r.source_key,
    source_ref: r.source_ref ?? null,
    target_after_minor: r.target_after_minor ?? null,
    period_code: r.period_code,
    period_of_origin: r.period_of_origin ?? null,
    payout_line_id: r.payout_line_id ?? null,
    adjustment_id: r.adjustment_id ?? null,
    reason: r.reason ?? null,
    actor_id: r.actor_id,
    occurred_at: isoOf(r.occurred_at)!,
    created_at: isoOf(r.created_at)!
  };
}

/** Bút toán thuộc sự kiện nguồn (event_id) theo khoá nghiệp vụ của lõi sổ: earn:/reverse:/recover:<event_id>:<line>... */
export function entryOfEvent(e: { source_key: string }, eventId: string): boolean {
  return ["earn", "reverse", "recover"].some((p) => e.source_key.startsWith(`${p}:${eventId}:`));
}

export function balancesJson(b: Balances): Record<string, string> {
  return { holding: b.holding.toString(), available: b.available.toString(), reserved: b.reserved.toString(), paid: b.paid.toString(), recoverable: b.recoverable.toString(), gross_earned: b.gross_earned.toString(), reversed: b.reversed.toString(), recovered: b.recovered.toString(), net_earned: b.net_earned.toString() };
}

export function addBalances(a: Balances, b: Balances): Balances {
  const out = emptyBalances();
  for (const k of Object.keys(out) as (keyof Balances)[]) out[k] = a[k] + b[k];
  return out;
}

// ---------------------------------------------------------------- Trạng thái hoa hồng của dòng

export interface StateLabel {
  key: string;
  label: string;
  tone: "success" | "warning" | "danger" | "info" | "neutral" | "pending";
}

const BLOCK_STATE: Record<string, StateLabel> = {
  cancelled: { key: "cancelled", label: "Đơn huỷ", tone: "neutral" },
  attribution_pending: { key: "attribution_pending", label: "Chờ xét attribution", tone: "warning" },
  risk_review: { key: "risk", label: "Đang kiểm tra rủi ro", tone: "warning" },
  risk_hold: { key: "risk", label: "Đang kiểm tra rủi ro", tone: "warning" },
  no_attribution: { key: "none", label: "Không có attribution", tone: "neutral" },
  pending_data: { key: "pending_data", label: "Chờ dữ liệu phân bổ", tone: "warning" },
  no_policy: { key: "no_policy", label: "Chưa ghim policy", tone: "warning" }
};

export function lineState(block: { code: string } | null, collected: bigint, bal: { holding: bigint; available: bigint; reserved: bigint; paid: bigint; recoverable: bigint; earned_net: bigint }, exceeds: boolean): StateLabel {
  if (block) return BLOCK_STATE[block.code] ?? { key: block.code, label: "Chưa đủ điều kiện", tone: "warning" };
  if (exceeds) return { key: "exception", label: "Ngoại lệ: hoàn vượt cơ sở đã thu", tone: "danger" };
  if (collected === 0n) return { key: "not_collected", label: "Chưa thu", tone: "neutral" };
  if (bal.holding > 0n) return { key: "holding", label: "Đang giữ", tone: "pending" };
  if (bal.reserved > 0n) return { key: "reserved", label: "Đã giữ cho lệnh chi", tone: "info" };
  if (bal.available > 0n) return { key: "available", label: "Khả dụng", tone: "success" };
  if (bal.paid > 0n && bal.recoverable === 0n) return { key: "paid", label: "Đã chi", tone: "success" };
  if (bal.recoverable > 0n) return { key: "recoverable", label: "Phải thu hồi sau chi", tone: "warning" };
  return { key: "none", label: "Không phát sinh", tone: "neutral" };
}

// ---------------------------------------------------------------- Chi tiết tính một dòng (M18)

export interface CalcStep {
  kind: "receipt" | "refund" | "adjustment";
  ref: string;
  event_id: string | null;
  source_version: number | null;
  at: string | null;
  amount_minor: string | null;
  collected_after: string;
  refunded_after: string;
  /** Target lũy kế sau bước (null khi chưa có tỷ lệ ghim hoặc hoàn vượt cơ sở). */
  target_after: string | null;
  /** Chênh lệch theo công thức: target sau bước − target trước bước. */
  formula_delta: string | null;
  /** Tổng ảnh hưởng của bút toán thật đã ghi cho bước (Earn +, Reverse/Recover −). */
  posted_delta: string;
  entries: EntryOut[];
  posted: boolean;
  exceeds_basis: boolean;
}

export async function lineEntries(q: Queryable, lineId: string): Promise<EntryOut[]> {
  return (await q.query(`SELECT ${ENTRY_COLS} FROM commission_entries e WHERE e.order_line_id = $1 ORDER BY e.occurred_at, e.created_at, e.code`, [lineId])).rows.map(normEntry);
}

export async function lineBalanceRow(q: Queryable, lineId: string, partnerId: string | null) {
  const zero = { holding: 0n, available: 0n, reserved: 0n, paid: 0n, recoverable: 0n, earned_net: 0n };
  if (!partnerId) return zero;
  const r = (await q.query<Record<string, string>>("SELECT holding_minor::text h, available_minor::text a, reserved_minor::text r, paid_minor::text p, recoverable_minor::text rc, earned_net_minor::text n FROM line_balances WHERE order_line_id = $1 AND partner_id = $2", [lineId, partnerId])).rows[0];
  if (!r) return zero;
  return { holding: BigInt(r.h), available: BigInt(r.a), reserved: BigInt(r.r), paid: BigInt(r.p), recoverable: BigInt(r.rc), earned_net: BigInt(r.n) };
}

/** Tính lại toàn bộ phép tính một dòng từ nguồn đã lưu + bút toán đã ghi. `at` để đánh giá maturity. */
export async function lineCalculation(q: Queryable, lineId: string, at: string) {
  const line = (await q.query("SELECT * FROM order_lines WHERE id = $1", [lineId])).rows[0];
  if (!line) return null;
  const receipts = (await q.query("SELECT payment_ref, amount_minor::text amount_minor, source_event_id, source_version, reconciled_at, received_at FROM receipt_allocations WHERE order_line_id = $1 ORDER BY source_version, reconciled_at, received_at, id", [lineId])).rows;
  const refunds = (await q.query("SELECT refund_ref, amount_minor::text amount_minor, source_event_id, source_version, confirmed_at, received_at FROM refund_allocations WHERE order_line_id = $1 ORDER BY source_version, confirmed_at, received_at, id", [lineId])).rows;
  const entries = await lineEntries(q, lineId);
  const policy = line.policy_version_id ? (await q.query("SELECT pv.id, pv.policy_code, pv.version, pv.title, pv.demo_only, pv.state, pr.code AS program_code, pr.name AS program_name FROM policy_versions pv LEFT JOIN programs pr ON pr.id = pv.program_id WHERE pv.id = $1", [line.policy_version_id])).rows[0] ?? null : null;
  const partner = line.partner_id ? (await q.query("SELECT id, code, name, kind FROM partners WHERE id = $1", [line.partner_id])).rows[0] ?? null : null;
  const attribution = line.attribution_decision_id ? (await q.query("SELECT revision, state, rule, reason, reason_code, decided_at, winner_evidence_id FROM attribution_decisions WHERE id = $1", [line.attribution_decision_id])).rows[0] ?? null : null;
  const exceptions = (await q.query("SELECT code, kind, amount_minor::text amount_minor, source_ref, state, note, created_at, resolved_at FROM commission_exceptions WHERE order_line_id = $1 ORDER BY created_at", [lineId])).rows.map((x: any) => ({ ...x, created_at: isoOf(x.created_at), resolved_at: isoOf(x.resolved_at) }));
  const recoverables = (await q.query("SELECT r.code, r.partner_id, r.refund_ref, r.amount_minor::text amount_minor, r.treatment, r.state, r.note, r.created_at, e.code AS entry_code FROM recoverables r LEFT JOIN commission_entries e ON e.id = r.entry_id WHERE r.order_line_id = $1 ORDER BY r.created_at", [lineId])).rows.map((x: any) => ({ ...x, created_at: isoOf(x.created_at) }));
  const block = await blockingReason(q, line);

  const E = big(line.eligible_value_minor);
  const C = receipts.reduce((s: bigint, r: any) => s + big(r.amount_minor), 0n);
  const R = refunds.reduce((s: bigint, r: any) => s + big(r.amount_minor), 0n);
  const rate: number | null = line.rate_bps === null || line.rate_bps === undefined ? null : Number(line.rate_bps);
  const capped = E < C ? E : C;
  const exceeds = R > capped;
  const basis = exceeds ? null : capped - R;
  let target: bigint | null = null;
  if (rate !== null && !exceeds) target = commissionTarget({ eligible: E, collected: C, refunded: R, rateBps: rate }).target;

  // Từng bước lũy kế theo thứ tự phiên bản nguồn (thu trước hoàn cùng phiên bản)
  type Ev = { kind: "receipt" | "refund"; ref: string; event_id: string; amount: bigint; version: number; at: string | null; received: string | null };
  const events: Ev[] = [
    ...receipts.map((r: any) => ({ kind: "receipt" as const, ref: r.payment_ref, event_id: r.source_event_id, amount: big(r.amount_minor), version: Number(r.source_version), at: isoOf(r.reconciled_at), received: isoOf(r.received_at) })),
    ...refunds.map((r: any) => ({ kind: "refund" as const, ref: r.refund_ref, event_id: r.source_event_id, amount: big(r.amount_minor), version: Number(r.source_version), at: isoOf(r.confirmed_at), received: isoOf(r.received_at) }))
  ].sort((a, b) => a.version - b.version || String(a.received ?? "").localeCompare(String(b.received ?? "")) || (a.kind === b.kind ? 0 : a.kind === "receipt" ? -1 : 1));
  const steps: CalcStep[] = [];
  let c = 0n;
  let r = 0n;
  let prev: bigint | null = 0n;
  const matched = new Set<string>();
  for (const ev of events) {
    if (ev.kind === "receipt") c += ev.amount;
    else r += ev.amount;
    let t: bigint | null = null;
    let ex = false;
    if (rate !== null) {
      try {
        t = commissionTarget({ eligible: E, collected: c, refunded: r, rateBps: rate }).target;
      } catch (e) {
        if (e instanceof CommissionInputError && e.code === "REFUND_EXCEEDS_BASIS") ex = true;
        else throw e;
      }
    }
    const own = entries.filter((x) => entryOfEvent(x, ev.event_id));
    own.forEach((x) => matched.add(x.id));
    const posted = own.reduce((s, x) => s + BigInt(x.signed_minor), 0n);
    steps.push({ kind: ev.kind, ref: ev.ref, event_id: ev.event_id, source_version: ev.version, at: ev.at, amount_minor: ev.amount.toString(), collected_after: c.toString(), refunded_after: r.toString(), target_after: str(t), formula_delta: t !== null && prev !== null ? (t - prev).toString() : null, posted_delta: posted.toString(), entries: own, posted: own.length > 0, exceeds_basis: ex });
    if (t !== null) prev = t;
  }
  // Bút toán đổi tiền không gắn sự kiện thu/hoàn (quyết định attribution, điều chỉnh có duyệt...)
  for (const x of entries.filter((y) => !matched.has(y.id) && BigInt(y.signed_minor) !== 0n)) {
    steps.push({ kind: "adjustment", ref: x.source_ref ?? x.code, event_id: null, source_version: null, at: x.occurred_at, amount_minor: null, collected_after: C.toString(), refunded_after: R.toString(), target_after: x.target_after_minor, formula_delta: null, posted_delta: x.signed_minor, entries: [x], posted: true, exceeds_basis: false });
  }
  const bal = await lineBalanceRow(q, lineId, line.partner_id);
  const recorded = bal.earned_net;
  const lastPosted = [...steps].reverse().find((s) => s.posted && BigInt(s.posted_delta) !== 0n) ?? null;
  const last_change = lastPosted
    ? (() => {
        const after = lastPosted.entries.map((x) => x.target_after_minor).filter((v): v is string => v !== null).pop() ?? lastPosted.target_after;
        const delta = BigInt(lastPosted.posted_delta);
        return { kind: lastPosted.kind, ref: lastPosted.ref, event_id: lastPosted.event_id, target_after: after, previous_target: after === null ? null : (BigInt(after) - delta).toString(), delta: delta.toString(), entry_codes: lastPosted.entries.map((x) => x.code) };
      })()
    : null;
  const state = lineState(block, C, bal, exceeds);
  const sources = [
    { code: line.id, label: "Snapshot dòng hàng", kind: "snapshot" },
    ...receipts.map((x: any) => ({ code: x.payment_ref, label: "Thu đã đối soát", kind: "receipt" })),
    ...refunds.map((x: any) => ({ code: x.refund_ref, label: "Hoàn đã xác nhận", kind: "refund" }))
  ].filter((v, i, a) => a.findIndex((y) => y.code === v.code) === i);
  return {
    order_id: line.order_id as string,
    line_id: line.id as string,
    line_no: Number(line.line_no),
    product_code: line.product_code as string,
    product_name: line.product_name as string,
    customer_code: line.customer_code as string,
    customer_ref: line.customer_ref as string,
    order_status: line.order_status as string,
    confirmed_at: isoOf(line.confirmed_at),
    period_code: line.period_code as string | null,
    currency: line.currency as string,
    partner,
    policy: policy ? { id: policy.id, code: policy.policy_code, version: Number(policy.version), title: policy.title, demo_only: Boolean(policy.demo_only), state: policy.state, program_code: policy.program_code, program_name: policy.program_name, rate_bps: rate } : null,
    attribution: { state: line.attribution_state as string, revision: attribution ? Number(attribution.revision) : null, rule: attribution?.rule ?? null, reason: attribution?.reason ?? null, decided_at: isoOf(attribution?.decided_at) },
    allocation_state: line.allocation_state as string,
    eligible_minor: E.toString(),
    collected_minor: C.toString(),
    collected_capped_minor: capped.toString(),
    refunded_minor: R.toString(),
    basis_minor: str(basis),
    rate_bps: rate,
    target_minor: str(target),
    recorded_minor: recorded.toString(),
    /** Chênh lệch còn treo (target − đã ghi): khác 0 khi dòng đang bị chặn, hoàn chạm khoản đã giữ cho lệnh chi, hoặc chưa xử lý. */
    outstanding_delta_minor: target === null ? null : (target - recorded).toString(),
    exceeds_basis: exceeds,
    last_change,
    steps,
    entries,
    balances: { holding: bal.holding.toString(), available: bal.available.toString(), reserved: bal.reserved.toString(), paid: bal.paid.toString(), recoverable: bal.recoverable.toString(), earned_net: bal.earned_net.toString() },
    state,
    blocking: block,
    maturity: { ...maturityOf(line, at), service_eligible: Boolean(line.service_eligible), hold_until: isoOf(line.hold_until), note: line.maturity_note ?? null },
    exceptions,
    recoverables,
    receipts: receipts.map((x: any) => ({ payment_ref: x.payment_ref, amount_minor: big(x.amount_minor).toString(), source_event_id: x.source_event_id, source_version: Number(x.source_version), reconciled_at: isoOf(x.reconciled_at) })),
    refunds: refunds.map((x: any) => ({ refund_ref: x.refund_ref, amount_minor: big(x.amount_minor).toString(), source_event_id: x.source_event_id, source_version: Number(x.source_version), confirmed_at: isoOf(x.confirmed_at) })),
    sources,
    formula: "B = max(0, min(E, C) − R); Target = round_half_up(B × rate_bps / 10000); mỗi sự kiện chỉ ghi chênh lệch giữa target mới và số đã ghi"
  };
}

export type LineCalc = NonNullable<Awaited<ReturnType<typeof lineCalculation>>>;

/** Bản che cho cổng đối tác: bỏ mã khách CRM nội bộ và tham chiếu nội bộ của bút toán. */
export function maskCalcForPartner(c: LineCalc) {
  const { customer_ref: _c, ...rest } = c;
  return { ...rest, entries: c.entries.map(({ actor_id: _a, source_key: _k, ...e }) => e), steps: c.steps.map((s) => ({ ...s, entries: s.entries.map(({ actor_id: _a, source_key: _k, ...e }) => e) })) };
}

// ---------------------------------------------------------------- Bảng kê (M22, M38)

export async function periodRow(q: Queryable, idOrCode: string) {
  const p = (await q.query("SELECT id, code, starts_on, ends_on, timezone, cut_off, state, finalized_at, finalized_by, version FROM periods WHERE id = $1 OR code = $1", [idOrCode])).rows[0];
  if (!p) return null;
  return { id: p.id as string, code: p.code as string, starts_on: dateOf(p.starts_on)!, ends_on: dateOf(p.ends_on)!, timezone: p.timezone as string, cut_off: isoOf(p.cut_off)!, state: p.state as string, finalized_at: isoOf(p.finalized_at), finalized_by: p.finalized_by as string | null, version: Number(p.version) };
}

/** Bút toán của đối tác trong kỳ (ghi trước cut-off) CHƯA thuộc bảng kê gốc đang hiệu lực nào (trừ `excludeId`). */
export async function statementCandidates(q: Queryable, partnerId: string, periodCode: string, cutOff: string, excludeId: string | null): Promise<(EntryOut & { order_id: string | null; policy_label: string | null })[]> {
  const rows = (
    await q.query(
      `SELECT ${ENTRY_COLS}, ol.order_id, pv.policy_code, pv.version AS policy_version FROM commission_entries e
       LEFT JOIN order_lines ol ON ol.id = e.order_line_id LEFT JOIN policy_versions pv ON pv.id = e.policy_version_id
       WHERE e.partner_id = $1 AND e.period_code = $2 AND e.created_at <= $3
         AND NOT EXISTS (SELECT 1 FROM statements s WHERE s.partner_id = e.partner_id AND s.state <> 'superseded' AND ($4::text IS NULL OR s.id <> $4) AND e.code = ANY(s.ledger_refs))
       ORDER BY e.occurred_at, e.created_at, e.code`,
      [partnerId, periodCode, cutOff, excludeId]
    )
  ).rows;
  return rows.map((r: any) => ({ ...normEntry(r), order_id: r.order_id ?? null, policy_label: r.policy_code ? `${r.policy_code}/v${r.policy_version}` : null }));
}

/** Số dư đầu kỳ: dựng từ mọi bút toán của đối tác ở các kỳ trước. */
export async function openingBalances(q: Queryable, partnerId: string, periodCode: string): Promise<Balances> {
  const rows = (await q.query<{ type: string; amount_minor: string; from_bucket: string | null; to_bucket: string | null }>("SELECT type, amount_minor::text amount_minor, from_bucket, to_bucket FROM commission_entries WHERE partner_id = $1 AND period_code < $2", [partnerId, periodCode])).rows;
  return projectBalances(rows, { allowNegative: true });
}

/** Khoản chưa đủ dữ liệu / đang kiểm tra của đối tác trong kỳ (không vào Earn, liệt kê để đối tác biết). */
export async function pendingItems(q: Queryable, partnerId: string, periodCode: string): Promise<{ order_id: string; line_id: string; code: string; label: string }[]> {
  const out: { order_id: string; line_id: string; code: string; label: string }[] = [];
  const lines = (await q.query("SELECT ol.*, (SELECT COALESCE(sum(amount_minor),0)::text FROM receipt_allocations ra WHERE ra.order_line_id = ol.id) AS collected FROM order_lines ol WHERE ol.partner_id = $1 AND ol.period_code = $2 ORDER BY ol.order_id, ol.line_no", [partnerId, periodCode])).rows;
  for (const l of lines) {
    const b = await blockingReason(q, l);
    if (b && b.code !== "cancelled" && (big(l.collected) > 0n || b.code === "pending_data")) out.push({ order_id: l.order_id, line_id: l.id, code: b.code, label: b.label });
  }
  const ex = (await q.query("SELECT x.code, x.kind, x.note, x.order_line_id, ol.order_id FROM commission_exceptions x LEFT JOIN order_lines ol ON ol.id = x.order_line_id WHERE x.partner_id = $1 AND x.state = 'open' ORDER BY x.created_at", [partnerId])).rows;
  for (const x of ex) if (!out.some((o) => o.line_id === x.order_line_id && x.kind === "pending_allocation")) out.push({ order_id: x.order_id, line_id: x.order_line_id, code: x.kind, label: `${x.code}: ${x.note}` });
  return out;
}

export interface StatementBuild {
  snapshot: Record<string, unknown>;
  hash: string;
  refs: string[];
  movement: Balances;
  opening: Balances;
  closing: Balances | null;
  totals: { earned: bigint; reversed: bigint; recovered: bigint; released: bigint; reserved: bigint; unreserved: bigint; settled: bigint };
  pending: { order_id: string; line_id: string; code: string; label: string }[];
  supplement_of: string[];
}

/** Dựng snapshot bảng kê (ổn định để hash) từ ứng viên bút toán. Bảng bổ sung (đã có bảng gốc cùng kỳ) chỉ chứa bút toán mới. */
export async function buildStatement(q: Queryable, x: { partner: { id: string; code: string; name: string }; period: string; cut_off: string; revision: number; root_code: string; exclude_id: string | null }): Promise<StatementBuild> {
  const entries = await statementCandidates(q, x.partner.id, x.period, x.cut_off, x.exclude_id);
  const others = (await q.query<{ code: string }>("SELECT code FROM statements WHERE partner_id = $1 AND period_code = $2 AND state <> 'superseded' AND ($3::text IS NULL OR id <> $3) ORDER BY code", [x.partner.id, x.period, x.exclude_id])).rows.map((r) => r.code);
  const opening = await openingBalances(q, x.partner.id, x.period);
  const movement = projectBalances(entries, { allowNegative: true });
  const closing = others.length ? null : addBalances(opening, movement);
  const sum = (t: string) => entries.filter((e) => e.type === t).reduce((s, e) => s + BigInt(e.amount_minor), 0n);
  const totals = { earned: sum("Earn"), reversed: sum("Reverse"), recovered: sum("Recover"), released: sum("Release"), reserved: sum("Reserve"), unreserved: sum("Unreserve"), settled: sum("Settle") };
  const pending = await pendingItems(q, x.partner.id, x.period);
  const byOrder = new Map<string, { order_id: string | null; line_id: string | null; earned: bigint; reversed: bigint; recovered: bigint; net: bigint }>();
  for (const e of entries) {
    const k = e.order_line_id ?? "_";
    const cur = byOrder.get(k) ?? { order_id: e.order_id, line_id: e.order_line_id, earned: 0n, reversed: 0n, recovered: 0n, net: 0n };
    if (e.type === "Earn") cur.earned += BigInt(e.amount_minor);
    if (e.type === "Reverse") cur.reversed += BigInt(e.amount_minor);
    if (e.type === "Recover") cur.recovered += BigInt(e.amount_minor);
    cur.net += BigInt(e.signed_minor);
    byOrder.set(k, cur);
  }
  const snapshot = {
    schema: "g4.statement.v1",
    partner: { id: x.partner.id, code: x.partner.code, name: x.partner.name },
    period: x.period,
    cut_off: x.cut_off,
    revision: x.revision,
    root_code: x.root_code,
    supplement_of: others,
    currency: "VND",
    opening: balancesJson(opening),
    entries: entries.map((e) => ({ code: e.code, type: e.type, amount_minor: e.amount_minor, from_bucket: e.from_bucket, to_bucket: e.to_bucket, order_id: e.order_id, line_id: e.order_line_id, source_ref: e.source_ref, policy: e.policy_label, occurred_at: e.occurred_at, period_of_origin: e.period_of_origin })),
    totals: Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, v.toString()])),
    movement: balancesJson(movement),
    closing: closing ? balancesJson(closing) : null,
    by_order: [...byOrder.values()].map((o) => ({ order_id: o.order_id, line_id: o.line_id, earned: o.earned.toString(), reversed: o.reversed.toString(), recovered: o.recovered.toString(), net: o.net.toString() })),
    pending_items: pending,
    policies: [...new Set(entries.map((e) => e.policy_label).filter(Boolean))]
  };
  return { snapshot, hash: contentHash(snapshot), refs: entries.map((e) => e.code), movement, opening, closing, totals, pending, supplement_of: others };
}

/** Chi tiết bảng kê từ bút toán bất biến đã tham chiếu (ledger_refs). Dùng cho cả bảng kê mẫu DEMO-A lẫn bảng mới. */
export async function statementView(q: Queryable, s: Record<string, any>) {
  const refs: string[] = s.ledger_refs ?? [];
  const entries = refs.length
    ? (await q.query(`SELECT ${ENTRY_COLS}, ol.order_id, ol.customer_code, pv.policy_code, pv.version AS policy_version FROM commission_entries e LEFT JOIN order_lines ol ON ol.id = e.order_line_id LEFT JOIN policy_versions pv ON pv.id = e.policy_version_id WHERE e.code = ANY($1) AND e.partner_id = $2 ORDER BY e.occurred_at, e.created_at, e.code`, [refs, s.partner_id])).rows.map((r: any) => ({ ...normEntry(r), order_id: r.order_id ?? null, customer_code: r.customer_code ?? null, policy_label: r.policy_code ? `${r.policy_code}/v${r.policy_version}` : null }))
    : [];
  const snap = (s.snapshot ?? {}) as Record<string, any>;
  const movement = projectBalances(entries, { allowNegative: true });
  const opening = snap.opening ? Object.fromEntries(Object.entries(snap.opening).map(([k, v]) => [k, BigInt(String(v))])) as unknown as Balances : { ...emptyBalances(), net_earned: big(s.opening_minor) };
  const supplementOf: string[] = Array.isArray(snap.supplement_of) ? snap.supplement_of : [];
  const closing = supplementOf.length ? null : addBalances(opening, movement);
  const byOrder = new Map<string, { order_id: string | null; line_id: string | null; customer_code: string | null; earned: bigint; reversed: bigint; recovered: bigint; net: bigint; entries: string[] }>();
  for (const e of entries) {
    const k = e.order_line_id ?? "_";
    const cur = byOrder.get(k) ?? { order_id: e.order_id, line_id: e.order_line_id, customer_code: e.customer_code, earned: 0n, reversed: 0n, recovered: 0n, net: 0n, entries: [] as string[] };
    if (e.type === "Earn") cur.earned += BigInt(e.amount_minor);
    if (e.type === "Reverse") cur.reversed += BigInt(e.amount_minor);
    if (e.type === "Recover") cur.recovered += BigInt(e.amount_minor);
    cur.net += BigInt(e.signed_minor);
    cur.entries.push(e.code);
    byOrder.set(k, cur);
  }
  const earned = movement.gross_earned;
  const reversed = movement.reversed;
  const recovered = movement.recovered;
  return {
    entries,
    movement: balancesJson(movement),
    opening: balancesJson(opening),
    closing: closing ? balancesJson(closing) : null,
    supplement_of: supplementOf,
    totals: { earned: earned.toString(), reversed: reversed.toString(), recovered: recovered.toString(), net: (earned - reversed - recovered).toString(), released: s.released_minor === undefined ? null : big(s.released_minor).toString(), reserved_moved: big(s.reserved_minor).toString(), settled: big(s.settled_minor).toString() },
    by_order: [...byOrder.values()].map((o) => ({ order_id: o.order_id, line_id: o.line_id, customer_code: o.customer_code, earned: o.earned.toString(), reversed: o.reversed.toString(), recovered: o.recovered.toString(), net: o.net.toString(), entries: o.entries })),
    pending_items: (Array.isArray(s.pending_items) ? s.pending_items : snap.pending_items ?? []) as { order_id: string; line_id: string; code: string; label: string }[]
  };
}

// ---------------------------------------------------------------- Kỳ đối soát (M21)

export async function periodChecklist(q: Queryable, code: string, visible: Visible) {
  const period = await periodRow(q, code);
  if (!period) return null;
  const params: unknown[] = [period.code];
  const scope = scopeSql("e.partner_id", visible, params);
  const entries = (await q.query(`SELECT ${ENTRY_COLS}, p.code AS partner_code, p.name AS partner_name, ol.order_id FROM commission_entries e JOIN partners p ON p.id = e.partner_id LEFT JOIN order_lines ol ON ol.id = e.order_line_id WHERE e.period_code = $1 AND ${scope} ORDER BY e.occurred_at, e.code`, params)).rows.map((r: any) => ({ ...normEntry(r), partner_code: r.partner_code as string, partner_name: r.partner_name as string, order_id: (r.order_id ?? null) as string | null }));
  const movement = projectBalances(entries, { allowNegative: true });
  const p2: unknown[] = [period.code];
  const scope2 = scopeSql("e.partner_id", visible, p2);
  const before = (await q.query<{ type: string; amount_minor: string; from_bucket: string | null; to_bucket: string | null }>(`SELECT type, amount_minor::text amount_minor, from_bucket, to_bucket FROM commission_entries e WHERE e.period_code < $1 AND ${scope2}`, p2)).rows;
  const opening = projectBalances(before, { allowNegative: true });
  const closing = addBalances(opening, movement);
  const sumT = (t: string) => entries.filter((e) => e.type === t).reduce((s, e) => s + BigInt(e.amount_minor), 0n);
  const earners = new Map<string, { id: string; code: string; name: string }>();
  for (const e of entries) if (e.type === "Earn") earners.set(e.partner_id, { id: e.partner_id, code: e.partner_code, name: e.partner_name });

  // Ngoại lệ nguồn: dòng có tiền thu nhưng chưa được đưa vào Earn (rủi ro, attribution chờ xét, thiếu phân bổ)
  const p3: unknown[] = [period.code];
  const lineScope = visible === "all" ? "TRUE" : (p3.push(visible), `ol.partner_id = ANY($${p3.length})`);
  const lines = (await q.query(`SELECT ol.*, p.code AS partner_code, (SELECT COALESCE(sum(amount_minor),0)::text FROM receipt_allocations ra WHERE ra.order_line_id = ol.id) AS collected FROM order_lines ol LEFT JOIN partners p ON p.id = ol.partner_id WHERE ol.period_code = $1 AND ${lineScope} ORDER BY ol.order_id, ol.line_no`, p3)).rows;
  const sourceExceptions: { order_id: string; line_id: string; code: string; label: string; partner_code: string | null; collected_minor: string; refs: string[] }[] = [];
  for (const l of lines) {
    const kind = l.attribution_state === "risk_review" ? "risk_review" : l.attribution_state === "pending_review" ? "attribution_pending" : l.allocation_state === "pending_data" ? "pending_data" : null;
    if (!kind) continue;
    if (kind !== "pending_data" && big(l.collected) === 0n) continue;
    const refs: string[] = [];
    for (const r of (await q.query<{ code: string }>("SELECT code FROM risk_cases WHERE $1 = ANY(order_line_ids) AND state IN ('open','investigating') ORDER BY code", [l.id])).rows) refs.push(r.code);
    for (const r of (await q.query<{ code: string }>("SELECT code FROM lead_cases WHERE order_line_id = $1 AND state = 'open' ORDER BY code", [l.id])).rows) refs.push(r.code);
    for (const r of (await q.query<{ code: string }>("SELECT code FROM disputes WHERE order_line_id = $1 AND state IN ('open','investigating') ORDER BY code", [l.id])).rows) refs.push(r.code);
    const label = kind === "risk_review" ? "Đang kiểm tra tín hiệu rủi ro: chưa ghi hoa hồng" : kind === "attribution_pending" ? "Tranh chấp attribution: chưa trả cho bên nào" : "Thiếu phân bổ tiền thu theo dòng: chờ dữ liệu, không chia đều";
    sourceExceptions.push({ order_id: l.order_id, line_id: l.id, code: kind, label, partner_code: l.partner_code ?? null, collected_minor: big(l.collected).toString(), refs });
  }
  const p4: unknown[] = [period.code];
  const exScope = visible === "all" ? "TRUE" : (p4.push(visible), `x.partner_id = ANY($${p4.length})`);
  const openExceptions = (await q.query(`SELECT x.code, x.kind, x.amount_minor::text amount_minor, x.note, x.source_ref, x.order_line_id, ol.order_id, x.created_at FROM commission_exceptions x LEFT JOIN order_lines ol ON ol.id = x.order_line_id WHERE x.state = 'open' AND ol.period_code = $1 AND ${exScope} ORDER BY x.created_at`, p4)).rows.map((x: any) => ({ ...x, created_at: isoOf(x.created_at) }));
  const inbox = (await q.query("SELECT i.event_id, i.event_type, i.aggregate_id, i.aggregate_version, i.status, i.occurred_at FROM source_event_inbox i WHERE i.status IN ('received','waiting_predecessor','pending_data','exception') AND EXISTS (SELECT 1 FROM order_lines ol WHERE ol.order_id = i.aggregate_id AND ol.period_code = $1) ORDER BY i.received_at", [period.code])).rows.map((x: any) => ({ ...x, occurred_at: isoOf(x.occurred_at) }));

  // Lệnh chi: Reserved đang giữ và batch nháp (nháp KHÔNG reserve nên không đổi số dư)
  const batches = (await q.query("SELECT b.id, b.code, b.state, b.gross_minor::text gross_minor, b.net_minor::text net_minor, b.blocking, b.period_code, (SELECT count(*)::int FROM commission_entries e JOIN payout_lines pl ON pl.id = e.payout_line_id WHERE pl.batch_id = b.id AND e.type = 'Reserve') AS reserve_entries FROM payout_batches b WHERE (b.period_code = $1 OR b.period_code IS NULL) AND b.state NOT IN ('closed','cancelled','rejected') ORDER BY b.code", [period.code])).rows.map((b: any) => ({ id: b.id, code: b.code, state: b.state, gross_minor: b.gross_minor, net_minor: b.net_minor, blocking: b.blocking ?? [], reserve_entries: Number(b.reserve_entries) }));
  const drafts = batches.filter((b) => b.state === "draft");
  const reserving = batches.filter((b) => b.state !== "draft");

  const p5: unknown[] = [period.code];
  const stScope = scopeSql("s.partner_id", visible, p5);
  const statements = (await q.query(`SELECT s.id, s.code, s.state, s.revision, s.content_hash, p.code AS partner_code, p.name AS partner_name FROM statements s JOIN partners p ON p.id = s.partner_id WHERE s.period_code = $1 AND ${stScope} ORDER BY s.code`, p5)).rows;
  const lateHere = entries.filter((e) => e.period_of_origin);
  const p6: unknown[] = [period.code];
  const lateScope = scopeSql("e.partner_id", visible, p6);
  const lateElsewhere = (await q.query(`SELECT ${ENTRY_COLS} FROM commission_entries e WHERE e.period_of_origin = $1 AND ${lateScope} ORDER BY e.occurred_at, e.code`, p6)).rows.map(normEntry);
  const next = (await q.query<{ code: string; state: string }>("SELECT code, state FROM periods WHERE code > $1 ORDER BY code LIMIT 1", [period.code])).rows[0] ?? null;

  const earn = sumT("Earn");
  const reverse = sumT("Reverse");
  const recover = sumT("Recover");
  const net = earn - reverse - recover;
  const bucketsNet = movement.holding + movement.available + movement.reserved + movement.paid - movement.recoverable;
  const checks = [
    { key: "earn_reverse", label: recover > 0n ? "Earn − Reverse − Recover" : "Earn − Reverse", parts: recover > 0n ? [earn, reverse, recover].map(String) : [earn, reverse].map(String), result_minor: net.toString(), ok: true, note: null as string | null },
    { key: "buckets", label: movement.recoverable > 0n ? "Holding + Available + Reserved + Paid − Phải thu hồi" : movement.reserved > 0n ? "Holding + Available + Reserved + Paid" : "Holding + Available + Paid", parts: (movement.recoverable > 0n ? [movement.holding, movement.available, movement.reserved, movement.paid, movement.recoverable] : movement.reserved > 0n ? [movement.holding, movement.available, movement.reserved, movement.paid] : [movement.holding, movement.available, movement.paid]).map(String), result_minor: bucketsNet.toString(), ok: bucketsNet === net, note: bucketsNet === net ? null : "Lệch giữa tổng bucket và Earn ròng: cần kiểm tra sổ" },
    { key: "reserved", label: "Reserved", parts: [movement.reserved.toString()], result_minor: movement.reserved.toString(), ok: true, note: reserving.length ? `Đang giữ cho ${reserving.map((b) => `${b.code} (${b.state})`).join(", ")}` : "Chưa có batch reserve" },
    ...drafts.map((b) => ({ key: `draft_batch:${b.code}`, label: `Batch nháp ${b.code}`, parts: [String(b.gross_minor)], result_minor: "0", ok: b.reserve_entries === 0, note: b.reserve_entries === 0 ? (b.blocking.length ? "Chưa đủ điều kiện chi · Không thay số dư" : "Nháp chưa reserve · Không thay số dư") : "Nháp nhưng có bút toán Reserve: cần kiểm tra" }))
  ];
  return {
    period,
    partners_with_earn: [...earners.values()].sort((a, b) => a.code.localeCompare(b.code)),
    totals: { earn: earn.toString(), reverse: reverse.toString(), recover: recover.toString(), net: net.toString(), release: sumT("Release").toString(), reserve: sumT("Reserve").toString(), unreserve: sumT("Unreserve").toString(), settle: sumT("Settle").toString(), entries: entries.length },
    movement: balancesJson(movement),
    opening: balancesJson(opening),
    closing: balancesJson(closing),
    checks,
    source_exceptions: sourceExceptions,
    open_exceptions: openExceptions,
    inbox_pending: inbox,
    draft_batches: drafts,
    reserving_batches: reserving,
    statements: statements.map((s: any) => ({ id: s.id, code: s.code, state: s.state, revision: Number(s.revision), content_hash: s.content_hash, partner_code: s.partner_code, partner_name: s.partner_name })),
    late_entries: lateHere.map((e) => ({ code: e.code, type: e.type, amount_minor: e.amount_minor, partner_code: e.partner_code, order_id: e.order_id, period_of_origin: e.period_of_origin, source_ref: e.source_ref, occurred_at: e.occurred_at })),
    late_elsewhere: lateElsewhere.map((e) => ({ code: e.code, type: e.type, amount_minor: e.amount_minor, period_code: e.period_code, source_ref: e.source_ref })),
    next_period: next
  };
}

export type PeriodChecklist = NonNullable<Awaited<ReturnType<typeof periodChecklist>>>;
