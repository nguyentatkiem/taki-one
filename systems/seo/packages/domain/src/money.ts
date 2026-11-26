import { DomainError } from "@taki/contracts";

/**
 * Tiền lưu dạng bigint minor units + currency ISO. Không dùng floating point cho tiền.
 * VND có 0 chữ số thập phân nên minor = đồng.
 */
export interface Money {
  readonly minor: bigint;
  readonly currency: string;
}

export const CURRENCY_EXPONENT: Record<string, number> = { VND: 0, USD: 2, EUR: 2, JPY: 0, THB: 2, SGD: 2 };

export function money(minor: bigint | number | string, currency: string): Money {
  return { minor: toBigInt(minor), currency };
}

export function toBigInt(v: bigint | number | string | null | undefined): bigint {
  if (v === null || v === undefined) return 0n;
  if (typeof v === "bigint") return v;
  if (typeof v === "number") {
    if (!Number.isFinite(v) || !Number.isInteger(v)) throw new DomainError("VALIDATION_FAILED", "Số tiền phải là số nguyên đơn vị nhỏ nhất");
    return BigInt(v);
  }
  const s = v.trim();
  if (!/^-?\d+$/.test(s)) throw new DomainError("VALIDATION_FAILED", "Số tiền không hợp lệ");
  return BigInt(s);
}

function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new DomainError("VALIDATION_FAILED", `Không cộng trừ tiền khác loại (${a.currency} và ${b.currency}) khi chưa quy đổi có nguồn tỷ giá`);
  }
}

export function add(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return { minor: a.minor + b.minor, currency: a.currency };
}

export function sub(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return { minor: a.minor - b.minor, currency: a.currency };
}

export function sum(items: Money[], currency: string): Money {
  let total = 0n;
  for (const m of items) {
    if (m.currency !== currency) {
      throw new DomainError("VALIDATION_FAILED", `Không cộng raw money khác currency (${m.currency} vào tổng ${currency})`);
    }
    total += m.minor;
  }
  return { minor: total, currency };
}

/** Chia tiền cho số lượng: trả null khi mẫu số bằng 0 (N/A), không trả 0 giả. */
export function divideMoney(m: Money, count: bigint | number): Money | null {
  const d = typeof count === "bigint" ? count : BigInt(Math.trunc(count));
  if (d <= 0n) return null;
  // Làm tròn half-up về minor unit
  const q = m.minor / d;
  const r = m.minor % d;
  const rounded = r * 2n >= d ? q + 1n : q;
  return { minor: rounded, currency: m.currency };
}

/** Tỷ lệ hai khoản tiền (ROAS, MER): trả null khi mẫu số bằng 0. */
export function moneyRatio(numerator: Money, denominator: Money): number | null {
  assertSameCurrency(numerator, denominator);
  if (denominator.minor === 0n) return null;
  return Number((numerator.minor * 10000n) / denominator.minor) / 10000;
}

/** Nhân tiền với tỷ lệ thập phân (ví dụ CPA trần × close rate), làm tròn half-up. */
export function multiply(m: Money, factor: number): Money {
  if (!Number.isFinite(factor)) throw new DomainError("VALIDATION_FAILED", "Hệ số không hợp lệ");
  const scale = 1_000_000n;
  const f = BigInt(Math.round(factor * 1_000_000));
  const raw = m.minor * f;
  const q = raw / scale;
  const r = raw % scale;
  const abs = r < 0n ? -r : r;
  const adj = abs * 2n >= scale ? (raw < 0n ? -1n : 1n) : 0n;
  return { minor: q + adj, currency: m.currency };
}

export function isNegative(m: Money): boolean {
  return m.minor < 0n;
}

export function toDTO(m: Money): { amount_minor: string; currency: string } {
  return { amount_minor: m.minor.toString(), currency: m.currency };
}

export function fromDTO(d: { amount_minor: string; currency: string }): Money {
  return money(d.amount_minor, d.currency);
}

/** Quy đổi chỉ để báo cáo, bắt buộc có tỷ giá, ngày và nguồn. */
export interface FxRate {
  from: string;
  to: string;
  rate: number;
  as_of: string;
  source: string;
}

export function convertForReporting(m: Money, fx: FxRate): Money & { fx: FxRate } {
  if (m.currency !== fx.from) throw new DomainError("VALIDATION_FAILED", "Tỷ giá không khớp loại tiền");
  if (!fx.source || !fx.as_of) throw new DomainError("VALIDATION_FAILED", "Quy đổi tiền tệ cần nguồn và ngày tỷ giá");
  const fromExp = CURRENCY_EXPONENT[fx.from] ?? 2;
  const toExp = CURRENCY_EXPONENT[fx.to] ?? 2;
  const major = Number(m.minor) / 10 ** fromExp;
  const converted = Math.round(major * fx.rate * 10 ** toExp);
  return { minor: BigInt(converted), currency: fx.to, fx };
}
