/** Định dạng tiền/ngày trong câu trả lời AI (xử lý chuỗi decimal, không qua số thực để tính). */
import { D } from "@taki/domain";

/** "114000000" → "114.000.000 đ". */
export function vnd(v: string | null | undefined): string {
  if (v === null || v === undefined) return "chưa xác định";
  const s = String(v);
  const neg = s.startsWith("-");
  const [int, frac] = s.replace(/^[-+]/, "").split(".");
  const g = int.replace(/^0+(?=\d)/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const f = frac && /[1-9]/.test(frac) ? `,${frac.replace(/0+$/, "")}` : "";
  return `${neg ? "−" : ""}${g}${f} đ`;
}

/** "114000000" → "114 triệu"; "9800000" → "9,8 triệu"; dưới 1 triệu giữ đầy đủ. */
export function trieu(v: string | null | undefined): string {
  if (v === null || v === undefined) return "chưa xác định";
  const d = D(v);
  if (d.abs().lt(1_000_000)) return vnd(v);
  const m = d.div(1_000_000).toDecimalPlaces(1);
  return `${m.toString().replace(".", ",")} triệu`;
}

/** "2026-11-30" → "30/11/2026"; ISO → ngày theo giờ VN. */
export function dmy(v: string | null | undefined): string {
  if (!v) return "chưa có";
  const s = /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : new Date(new Date(v).getTime() + 7 * 3600_000).toISOString().slice(0, 10);
  return s.split("-").reverse().join("/");
}

/** "2026-11-30" → "30/11". */
export function dm(v: string | null | undefined): string {
  if (!v) return "";
  return dmy(v).slice(0, 5);
}

export function gt0(v: string | null | undefined): boolean {
  return v !== null && v !== undefined && D(v).gt(0);
}
