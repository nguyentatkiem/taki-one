/**
 * Số thập phân cho tiền và tỷ lệ (docs/02_data_api.md mục 1): không dùng IEEE754 float.
 * Bản sao Decimal riêng của dự án: độ chính xác 40 chữ số, làm tròn mặc định ROUND_HALF_UP.
 * Tiền truyền qua API là chuỗi decimal ('20000000'); khoản chi trả bắt buộc nguyên VND.
 */
import DecimalJs from "decimal.js";

export const Decimal = DecimalJs.clone({ precision: 40, rounding: DecimalJs.ROUND_HALF_UP, toExpNeg: -30, toExpPos: 40 });
export type Decimal = InstanceType<typeof Decimal>;
export type DecimalInput = Decimal | string | number | bigint;

export function D(v: DecimalInput | null | undefined): Decimal {
  if (v === null || v === undefined) return new Decimal(0);
  if (typeof v === "bigint") return new Decimal(v.toString());
  if (typeof v === "number" && !Number.isFinite(v)) throw new Error("Giá trị số không hữu hạn");
  return new Decimal(v as string | number | Decimal);
}

export function isDecimalString(s: unknown): s is string {
  return typeof s === "string" && /^-?\d+(\.\d+)?$/.test(s.trim());
}

export type RoundingMode = "half_up" | "half_even" | "down" | "up";

const MODE: Record<RoundingMode, DecimalJs.Rounding> = {
  half_up: DecimalJs.ROUND_HALF_UP,
  half_even: DecimalJs.ROUND_HALF_EVEN,
  down: DecimalJs.ROUND_DOWN,
  up: DecimalJs.ROUND_UP
};

/** Làm tròn tới bội số `unit` (1 = đồng, 1000 = nghìn đồng). Chỉ dùng ở stage policy quy định. */
export function roundTo(v: DecimalInput, unit: DecimalInput = 1, mode: RoundingMode = "half_up"): Decimal {
  const u = D(unit);
  if (u.lte(0)) throw new Error("Đơn vị làm tròn phải dương");
  return D(v).div(u).toDecimalPlaces(0, MODE[mode]).mul(u);
}

/** Chuỗi decimal chuẩn hoá (không mũ, bỏ số 0 thừa). */
export function dstr(v: DecimalInput): string {
  const d = D(v);
  return d.isZero() ? "0" : d.toFixed();
}

/** Chuỗi tiền nguyên VND (đã làm tròn theo policy trước đó). Ném lỗi nếu còn phần lẻ. */
export function vndString(v: DecimalInput): string {
  const d = D(v);
  if (!d.isInteger()) throw new Error(`Khoản tiền VND phải là số nguyên: ${d.toFixed()}`);
  return d.toFixed(0);
}

export function dsum(values: DecimalInput[]): Decimal {
  return values.reduce<Decimal>((a, b) => a.plus(D(b)), new Decimal(0));
}

export function dmin(a: DecimalInput, b: DecimalInput): Decimal {
  return DecimalJs.min(D(a), D(b)) as Decimal;
}

export function dmax(a: DecimalInput, b: DecimalInput): Decimal {
  return DecimalJs.max(D(a), D(b)) as Decimal;
}

/** Tỷ lệ phần trăm hiển thị từ ratio string '0.05' → 5. */
export function ratioToPercent(r: DecimalInput): Decimal {
  return D(r).mul(100);
}
