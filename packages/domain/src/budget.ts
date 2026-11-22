/**
 * Sổ chi phí (đặc tả mục 18): estimated, reserved, actual, refunded, released.
 * Cam kết = actual − refunded + phần reserved còn mở. Không cộng hai loại tiền với nhau.
 */
export type LedgerEntry = {
  id: string;
  entry_type: 'estimated' | 'reserved' | 'actual' | 'refunded' | 'released';
  amount_minor: number | string | bigint;
  currency: string;
  reservation_id?: string | null;
};

export type CurrencyTotals = {
  currency: string;
  actual: number;
  refunded: number;
  reserved_open: number;
  estimated: number;
  committed: number; // actual - refunded + reserved_open
};

const n = (v: number | string | bigint) => Number(v);

export function totalsByCurrency(entries: LedgerEntry[]): Record<string, CurrencyTotals> {
  const out: Record<string, CurrencyTotals> = {};
  const get = (c: string) => (out[c] ??= { currency: c, actual: 0, refunded: 0, reserved_open: 0, estimated: 0, committed: 0 });
  const reservations = new Map<string, { amount: number; consumed: number; currency: string }>();
  for (const e of entries) if (e.entry_type === 'reserved') reservations.set(e.id, { amount: n(e.amount_minor), consumed: 0, currency: e.currency });
  for (const e of entries) {
    const tot = get(e.currency);
    if (e.entry_type === 'actual') tot.actual += n(e.amount_minor);
    if (e.entry_type === 'refunded') tot.refunded += n(e.amount_minor);
    if (e.entry_type === 'estimated') tot.estimated += n(e.amount_minor);
    if ((e.entry_type === 'actual' || e.entry_type === 'released') && e.reservation_id) {
      const r = reservations.get(e.reservation_id);
      if (r) r.consumed += n(e.amount_minor);
    }
  }
  for (const r of reservations.values()) get(r.currency).reserved_open += Math.max(0, r.amount - r.consumed);
  for (const tot of Object.values(out)) tot.committed = tot.actual - tot.refunded + tot.reserved_open;
  return out;
}

export function canReserve(limitMinor: number | null | undefined, committedMinor: number, amountMinor: number): boolean {
  if (limitMinor == null) return true; // không đặt hạn mức ở phạm vi này
  return committedMinor + amountMinor <= limitMinor;
}

const DECIMALS: Record<string, number> = { VND: 0, USD: 2, EUR: 2, JPY: 0 };

export function minorToMajor(minor: number, currency: string): number {
  return minor / 10 ** (DECIMALS[currency] ?? 2);
}
export function majorToMinor(major: number, currency: string): number {
  return Math.round(major * 10 ** (DECIMALS[currency] ?? 2));
}
