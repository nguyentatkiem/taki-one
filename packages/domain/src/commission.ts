/**
 * Lõi thuần App 10 (đặc tả mục 6, 7, 8, 10; master prompt "COMMISSION ENGINE"):
 * - Tiền là số nguyên đơn vị nhỏ nhất (VND = đồng) xử lý bằng bigint; tỷ lệ là basis points. KHÔNG dùng float.
 * - B = max(0, min(E, C) − R); Target = round_half_up(B × rate_bps / 10000). Mỗi sự kiện chỉ ghi delta giữa target mới và tổng đã ghi.
 * - Sổ gồm bút toán bất biến; số dư là projection dựng lại được: net = Holding + Available + Reserved + Paid − Recoverable.
 * - Attribution demo POL-01 v1: lead được bảo vệ → coupon hợp lệ → click cuối trong cửa sổ; đồng hạng → PendingReview.
 * File này không phụ thuộc node:crypto để dùng được ở cả web (hiển thị) lẫn máy chủ.
 */

export type MinorLike = bigint | number | string;

/** Chuyển giá trị tiền (bigint | số nguyên | chuỗi số nguyên) sang bigint; từ chối số lẻ, NaN, boolean. */
export function toMinor(v: MinorLike | null | undefined, name = "amount"): bigint {
  if (v === null || v === undefined) throw new RangeError(`${name} bắt buộc`);
  if (typeof v === "bigint") return v;
  if (typeof v === "boolean") throw new RangeError(`${name} phải là số nguyên`);
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) throw new RangeError(`${name} phải là số nguyên an toàn (đơn vị nhỏ nhất)`);
    return BigInt(v);
  }
  const s = String(v).trim();
  if (!/^-?\d+$/.test(s)) throw new RangeError(`${name} phải là số nguyên (nhận "${s.slice(0, 20)}")`);
  return BigInt(s);
}

export function nonNegative(v: MinorLike, name = "amount"): bigint {
  const b = toMinor(v, name);
  if (b < 0n) throw new RangeError(`${name} không được âm`);
  return b;
}

const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a > b ? a : b);

/** round_half_up(n / d) cho n ≥ 0, d > 0. */
export function divRoundHalfUp(n: bigint, d: bigint): bigint {
  if (d <= 0n) throw new RangeError("Mẫu số phải dương");
  if (n < 0n) throw new RangeError("Tử số không âm");
  return (n * 2n + d) / (2n * d);
}

export class CommissionInputError extends Error {
  constructor(public code: "REFUND_EXCEEDS_BASIS" | "INVALID_INPUT", message: string) {
    super(message);
  }
}

export interface TargetInput {
  /** E: giá trị đủ điều kiện của dòng (sau giảm giá phân bổ, loại thuế/vận chuyển/quà tặng). */
  eligible: MinorLike;
  /** C: tiền thu đã đối soát được App 05 phân bổ cho phần đủ điều kiện. */
  collected: MinorLike;
  /** R: hoàn/chargeback đã xác nhận của chính phần đó. */
  refunded: MinorLike;
  rateBps: number;
}

export interface TargetResult {
  eligible: bigint;
  collected_capped: bigint;
  refunded: bigint;
  basis: bigint;
  rate_bps: number;
  target: bigint;
}

/** Hoa hồng mục tiêu lũy kế của một dòng. Hoàn vượt min(E, C) → ngoại lệ xác minh nguồn (không âm thầm cắt). */
export function commissionTarget(i: TargetInput): TargetResult {
  const E = nonNegative(i.eligible, "eligible");
  const C = nonNegative(i.collected, "collected");
  const R = nonNegative(i.refunded, "refunded");
  if (!Number.isInteger(i.rateBps) || i.rateBps < 0 || i.rateBps > 10000) throw new CommissionInputError("INVALID_INPUT", "rate_bps phải là số nguyên 0..10000");
  const cap = min(E, C);
  if (R > cap) throw new CommissionInputError("REFUND_EXCEEDS_BASIS", `Hoàn ${R} vượt cơ sở đã thu ${cap}; cần xác minh nguồn`);
  const basis = max(0n, cap - R);
  return { eligible: E, collected_capped: cap, refunded: R, basis, rate_bps: i.rateBps, target: divRoundHalfUp(basis * BigInt(i.rateBps), 10000n) };
}

/** Delta cần ghi = target mới − tổng đã ghi cho cùng dòng + policy (dương: Earn; âm: đảo/thu hồi). */
export function cumulativeDelta(newTarget: MinorLike, alreadyPosted: MinorLike): bigint {
  return toMinor(newTarget) - toMinor(alreadyPosted);
}

// ---------------------------------------------------------------- Sổ hoa hồng

export const LEDGER_TYPES = ["Earn", "Reverse", "Release", "Reserve", "Unreserve", "Settle", "Recover"] as const;
export type LedgerType = (typeof LEDGER_TYPES)[number];
export const BUCKETS = ["Holding", "Available", "Reserved", "Paid", "Recoverable"] as const;
export type Bucket = (typeof BUCKETS)[number];

/** Luật bucket của từng loại bút toán. Earn/Reverse/Recover đổi tổng; Release/Reserve/Unreserve/Settle chỉ chuyển bucket (tổng không đổi). */
export const LEDGER_RULES: Record<LedgerType, { from: (Bucket | null)[]; to: (Bucket | null)[]; changesTotal: boolean }> = {
  Earn: { from: [null], to: ["Holding", "Available"], changesTotal: true },
  Reverse: { from: ["Holding", "Available"], to: [null], changesTotal: true },
  Release: { from: ["Holding"], to: ["Available"], changesTotal: false },
  Reserve: { from: ["Available"], to: ["Reserved"], changesTotal: false },
  Unreserve: { from: ["Reserved"], to: ["Available"], changesTotal: false },
  Settle: { from: ["Reserved"], to: ["Paid"], changesTotal: false },
  /** Hoàn sau chi: nghĩa vụ phải thu hồi (không rút tiền tài khoản đối tác, không xoá lịch sử đã chi). */
  Recover: { from: [null], to: ["Recoverable"], changesTotal: true }
};

export interface EntryLike {
  type: string;
  amount_minor: MinorLike;
  from_bucket: string | null;
  to_bucket: string | null;
}

export function validateEntry(e: EntryLike): void {
  const rule = LEDGER_RULES[e.type as LedgerType];
  if (!rule) throw new RangeError(`Loại bút toán không hợp lệ: ${e.type}`);
  const amt = toMinor(e.amount_minor);
  if (amt <= 0n) throw new RangeError("Bút toán phải có số tiền dương; chiều tăng giảm thể hiện bằng loại và bucket");
  if (!rule.from.includes((e.from_bucket ?? null) as Bucket | null)) throw new RangeError(`${e.type} không nhận bucket nguồn ${e.from_bucket}`);
  if (!rule.to.includes((e.to_bucket ?? null) as Bucket | null)) throw new RangeError(`${e.type} không nhận bucket đích ${e.to_bucket}`);
}

export interface Balances {
  holding: bigint;
  available: bigint;
  reserved: bigint;
  paid: bigint;
  recoverable: bigint;
  /** Tổng Earn (trước đảo). */
  gross_earned: bigint;
  /** Tổng Reverse. */
  reversed: bigint;
  /** Tổng Recover (nghĩa vụ phát sinh sau chi). */
  recovered: bigint;
  /** Earn − Reverse − Recover. */
  net_earned: bigint;
}

export function emptyBalances(): Balances {
  return { holding: 0n, available: 0n, reserved: 0n, paid: 0n, recoverable: 0n, gross_earned: 0n, reversed: 0n, recovered: 0n, net_earned: 0n };
}

const KEY: Record<Bucket, keyof Balances> = { Holding: "holding", Available: "available", Reserved: "reserved", Paid: "paid", Recoverable: "recoverable" };

/** Dựng số dư từ bút toán (projection). Ném lỗi nếu bút toán sai luật hoặc bucket âm (bất biến sổ). */
export function projectBalances(entries: EntryLike[], opts: { allowNegative?: boolean } = {}): Balances {
  const b = emptyBalances();
  for (const e of entries) {
    validateEntry(e);
    const amt = toMinor(e.amount_minor);
    if (e.from_bucket) (b[KEY[e.from_bucket as Bucket]] as bigint) -= amt;
    if (e.to_bucket) (b[KEY[e.to_bucket as Bucket]] as bigint) += amt;
    if (e.type === "Earn") b.gross_earned += amt;
    if (e.type === "Reverse") b.reversed += amt;
    if (e.type === "Recover") b.recovered += amt;
  }
  b.net_earned = b.gross_earned - b.reversed - b.recovered;
  if (!opts.allowNegative) {
    for (const k of ["holding", "available", "reserved", "paid", "recoverable"] as const) if (b[k] < 0n) throw new RangeError(`Bucket ${k} âm (${b[k]}): bút toán sai thứ tự hoặc thiếu`);
  }
  const identity = b.holding + b.available + b.reserved + b.paid - b.recoverable;
  if (identity !== b.net_earned) throw new RangeError(`Bất biến sổ lệch: buckets ${identity} ≠ net ${b.net_earned}`);
  return b;
}

/** Số dư dạng chuỗi cho JSON (bigint không serialize). */
export function balancesToJson(b: Balances): Record<keyof Balances, string> {
  return Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.toString()])) as Record<keyof Balances, string>;
}

export interface ReversalPlan {
  entries: { type: "Reverse" | "Recover"; amount: bigint; from_bucket: Bucket | null; to_bucket: Bucket | null }[];
  /** Phần chạm khoản đang giữ cho lệnh chi: KHÔNG tự đảo, KHÔNG tự trả về Available; tạo ngoại lệ chờ kết quả chi (AC26). */
  blocked_reserved: bigint;
}

/**
 * Kế hoạch đảo khi target giảm (hoàn/điều chỉnh): trừ Đang giữ trước, rồi Khả dụng; phần đang Reserved → ngoại lệ;
 * phần đã Paid → Recover (phải thu hồi theo chính sách, AC25). Tổng các phần = |delta|.
 */
export function planReversal(lineBalances: Pick<Balances, "holding" | "available" | "reserved" | "paid">, amount: MinorLike): ReversalPlan {
  let rest = nonNegative(amount, "reversal");
  const out: ReversalPlan = { entries: [], blocked_reserved: 0n };
  const take = (have: bigint) => {
    const t = min(have, rest);
    rest -= t;
    return t;
  };
  const h = take(lineBalances.holding);
  if (h > 0n) out.entries.push({ type: "Reverse", amount: h, from_bucket: "Holding", to_bucket: null });
  const a = take(lineBalances.available);
  if (a > 0n) out.entries.push({ type: "Reverse", amount: a, from_bucket: "Available", to_bucket: null });
  const r = take(lineBalances.reserved);
  if (r > 0n) out.blocked_reserved = r;
  const p = take(lineBalances.paid);
  if (p > 0n) out.entries.push({ type: "Recover", amount: p, from_bucket: null, to_bucket: "Recoverable" });
  if (rest > 0n) throw new RangeError(`Đảo vượt số đã ghi của dòng (${rest} còn lại)`);
  return out;
}

/**
 * Phân bổ theo phần dư lớn nhất (Hamilton) cho giảm giá cấp đơn: tỷ trọng giá trị đủ điều kiện, tie-break line_id ổn định,
 * tổng phân bổ luôn bằng đúng số tiền nguồn (đặc tả mục 7).
 */
export function allocateLargestRemainder(total: MinorLike, lines: { line_id: string; weight: MinorLike }[]): { line_id: string; amount: bigint }[] {
  const T = nonNegative(total, "total");
  const ws = lines.map((l) => ({ line_id: l.line_id, w: nonNegative(l.weight, "weight") }));
  const sw = ws.reduce((s, x) => s + x.w, 0n);
  if (!ws.length) return [];
  if (sw === 0n) throw new CommissionInputError("INVALID_INPUT", "Tổng tỷ trọng bằng 0: không phân bổ được, cần dữ liệu nguồn");
  const base = ws.map((x) => ({ line_id: x.line_id, floor: (T * x.w) / sw, rem: (T * x.w) % sw }));
  let left = T - base.reduce((s, x) => s + x.floor, 0n);
  const order = [...base].sort((a, b) => (b.rem > a.rem ? 1 : b.rem < a.rem ? -1 : a.line_id.localeCompare(b.line_id)));
  const extra = new Map<string, bigint>();
  for (const o of order) {
    if (left <= 0n) break;
    extra.set(o.line_id, 1n);
    left -= 1n;
  }
  return base.map((x) => ({ line_id: x.line_id, amount: x.floor + (extra.get(x.line_id) ?? 0n) }));
}

// ---------------------------------------------------------------- Attribution

export type EvidenceKind = "lead" | "coupon" | "click";
export const PRIORITY_RULE: Record<EvidenceKind, "accepted_protected_lead" | "valid_coupon" | "last_eligible_click"> = {
  lead: "accepted_protected_lead",
  coupon: "valid_coupon",
  click: "last_eligible_click"
};

export interface EvidenceCandidate {
  id: string;
  kind: EvidenceKind | "utm";
  partner_id: string;
  membership_id: string | null;
  /** Thời điểm phát sinh từ nguồn. */
  occurred_at: string;
  /** Thời điểm máy chủ nhận (sự kiện muộn sau khi khoá → mở xem xét, không sửa trực tiếp). */
  received_at?: string | null;
  /** lead: CRM đã chấp nhận; coupon: hợp lệ và được áp trước xác nhận; click: hợp lệ + có consent tracking. */
  valid: boolean;
  /** Lý do không hợp lệ nếu có. */
  invalid_reason?: string | null;
  /** lead: hạn bảo vệ (nếu nguồn cung cấp); mặc định occurred_at + lead_protection_days. */
  protected_until?: string | null;
  /** Membership còn hiệu lực tại thời điểm xác nhận đơn. */
  membership_active?: boolean;
}

export interface AttributionPolicy {
  priority: ("accepted_protected_lead" | "valid_coupon" | "last_eligible_click")[];
  lead_protection_days: number;
  click_window_days: number;
  max_recipients_per_line: number;
}

export interface ConsideredEvidence {
  id: string;
  kind: string;
  partner_id: string;
  eligible: boolean;
  reason: string;
}

export interface AttributionResult {
  state: "locked" | "none" | "pending_review";
  rule: "accepted_protected_lead" | "valid_coupon" | "last_eligible_click" | "none";
  winner: { evidence_id: string; partner_id: string; membership_id: string | null } | null;
  considered: ConsideredEvidence[];
  reason_code: string;
}

const DAY = 86_400_000;

function eligibility(c: EvidenceCandidate, confirmedAt: number, p: AttributionPolicy): { ok: boolean; reason: string } {
  if (c.kind === "utm") return { ok: false, reason: "UTM chỉ phục vụ phân tích, không đủ làm bằng chứng" };
  if (!c.valid) return { ok: false, reason: c.invalid_reason || "Bằng chứng không hợp lệ" };
  if (c.membership_active === false) return { ok: false, reason: "Membership không hoạt động tại thời điểm xác nhận đơn" };
  const at = Date.parse(c.occurred_at);
  if (!Number.isFinite(at)) return { ok: false, reason: "Thiếu thời điểm phát sinh" };
  if (at > confirmedAt) return { ok: false, reason: "Phát sinh sau thời điểm xác nhận đơn" };
  if (c.kind === "lead") {
    const until = c.protected_until ? Date.parse(c.protected_until) : at + p.lead_protection_days * DAY;
    if (confirmedAt > until) return { ok: false, reason: `Lead hết thời gian bảo vệ ${p.lead_protection_days} ngày` };
    return { ok: true, reason: `Lead được CRM chấp nhận, còn bảo vệ tới ${new Date(until).toISOString()}` };
  }
  if (c.kind === "click") {
    if (confirmedAt - at > p.click_window_days * DAY) return { ok: false, reason: `Click ngoài cửa sổ ${p.click_window_days} ngày trước xác nhận đơn` };
    return { ok: true, reason: `Click hợp lệ trong cửa sổ ${p.click_window_days} ngày` };
  }
  return { ok: true, reason: "Coupon hợp lệ, được áp trước khi xác nhận đơn" };
}

/**
 * Quyết định attribution của một dòng tại order_confirmed_at. Áp đúng thứ tự ưu tiên của policy; lưu MỌI bằng chứng đã xét
 * (cả bị loại). Cùng mức ưu tiên có nhiều đối tác khác nhau (click: cùng thời điểm cuối) → PendingReview, không chọn ngẫu nhiên.
 */
export function decideAttribution(candidates: EvidenceCandidate[], confirmedAtIso: string, policy: AttributionPolicy): AttributionResult {
  const confirmedAt = Date.parse(confirmedAtIso);
  const considered: ConsideredEvidence[] = [];
  const eligibleByRule = new Map<string, EvidenceCandidate[]>();
  for (const c of candidates) {
    const e = eligibility(c, confirmedAt, policy);
    considered.push({ id: c.id, kind: c.kind, partner_id: c.partner_id, eligible: e.ok, reason: e.reason });
    if (e.ok && c.kind !== "utm") {
      const rule = PRIORITY_RULE[c.kind];
      eligibleByRule.set(rule, [...(eligibleByRule.get(rule) ?? []), c]);
    }
  }
  for (const rule of policy.priority) {
    const list = eligibleByRule.get(rule) ?? [];
    if (!list.length) continue;
    let pick: EvidenceCandidate[] = list;
    if (rule === "last_eligible_click") {
      const latest = Math.max(...list.map((c) => Date.parse(c.occurred_at)));
      pick = list.filter((c) => Date.parse(c.occurred_at) === latest);
    }
    const partners = [...new Set(pick.map((c) => c.partner_id))];
    if (partners.length > policy.max_recipients_per_line) {
      for (const c of considered) if (pick.some((x) => x.id === c.id)) c.reason += " · đồng hạng với bằng chứng của đối tác khác";
      return { state: "pending_review", rule: rule, winner: null, considered, reason_code: "tie_same_priority" };
    }
    const w = [...pick].sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at) || a.id.localeCompare(b.id))[0];
    for (const c of considered) if (c.eligible && c.id !== w.id) c.reason += c.partner_id === w.partner_id ? " · cùng đối tác, không thay người hưởng" : ` · bị loại vì ưu tiên thấp hơn ${rule}`;
    return { state: "locked", rule, winner: { evidence_id: w.id, partner_id: w.partner_id, membership_id: w.membership_id }, considered, reason_code: rule };
  }
  return { state: "none", rule: "none", winner: null, considered, reason_code: candidates.length ? "no_eligible_evidence" : "no_evidence" };
}

// ---------------------------------------------------------------- Link, che dữ liệu

/** URL đích phải là https, host thuộc allowlist landing, không userinfo, không tham số chuyển hướng tuỳ ý (AC11). */
export function checkLandingUrl(url: string, allowedHosts: string[]): { ok: true; host: string } | { ok: false; reason: string } {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { ok: false, reason: "URL không hợp lệ" };
  }
  if (u.protocol !== "https:") return { ok: false, reason: "Chỉ chấp nhận https" };
  if (u.username || u.password) return { ok: false, reason: "URL chứa thông tin đăng nhập" };
  const host = u.hostname.toLowerCase();
  if (!allowedHosts.map((h) => h.toLowerCase()).includes(host)) return { ok: false, reason: `Tên miền ${host} không thuộc danh sách landing được phép` };
  for (const [k, v] of u.searchParams) {
    if (/^(next|redirect|redirect_uri|return|returnto|return_to|url|target|dest|destination|continue|goto)$/i.test(k) && /^(https?:)?\/\//i.test(v)) return { ok: false, reason: "Không nhận tham số chuyển hướng tới địa chỉ ngoài" };
  }
  return { ok: true, host };
}

const PII_PATTERNS = [/@/, /\b0\d{9,10}\b/, /\+84\d{9,10}/, /\b\d{9,12}\b/];
/** Link/QR không chứa email, số điện thoại hay khoá nội bộ (AC34, M12). */
export function containsPii(s: string): boolean {
  return PII_PATTERNS.some((p) => p.test(decodeURIComponent(s)));
}

export function maskPhone(p: string | null | undefined): string | null {
  if (!p) return null;
  const d = p.replace(/\D/g, "");
  if (d.length < 6) return "•••";
  return `${d.slice(0, 3)}••••${d.slice(-3)}`;
}

export function maskEmail(e: string | null | undefined): string | null {
  if (!e || !e.includes("@")) return e ? "•••" : null;
  const [u, d] = e.split("@");
  return `${u.slice(0, 1)}•••@${d}`;
}

/** Số tài khoản chỉ hiện đuôi (đặc tả mục 10). */
export function maskAccount(last4: string | null | undefined): string | null {
  if (!last4) return null;
  return `•••• ${last4.slice(-4)}`;
}

// ---------------------------------------------------------------- Hiển thị tiền ở UI (không float)

/** "800000" → "800.000 đ". */
export function vnd(minor: MinorLike | null | undefined): string {
  if (minor === null || minor === undefined) return "Chưa xác định";
  const b = toMinor(minor);
  const neg = b < 0n;
  const s = (neg ? -b : b).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${neg ? "-" : ""}${s} đ`;
}

/** "2200000" → "2,2 triệu" (rút gọn, chỉ để hiển thị; số đầy đủ ở chi tiết). */
export function vndShort(minor: MinorLike | null | undefined): string {
  if (minor === null || minor === undefined) return "Chưa xác định";
  const b = toMinor(minor);
  const neg = b < 0n;
  const a = neg ? -b : b;
  const fmt = (whole: bigint, frac: bigint, unit: string) => `${neg ? "-" : ""}${whole}${frac ? `,${frac.toString().replace(/0+$/, "")}` : ""} ${unit}`;
  if (a >= 1_000_000_000n) return fmt(a / 1_000_000_000n, ((a % 1_000_000_000n) * 10n) / 1_000_000_000n, "tỷ");
  if (a >= 1_000_000n) {
    const whole = a / 1_000_000n;
    const frac = ((a % 1_000_000n) * 10n) / 1_000_000n;
    return fmt(whole, frac, "triệu");
  }
  return vnd(b);
}
