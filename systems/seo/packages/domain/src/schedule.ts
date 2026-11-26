/**
 * Lịch xuất bản: lưu giờ địa phương + timezone + UTC. Phát hiện giờ không tồn tại/trùng do DST (S18).
 */
export function localToUtc(localDateTime: string, timeZone: string): { utc: string | null; issue: "ok" | "nonexistent" | "ambiguous"; candidates: string[] } {
  const m = localDateTime.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!m) throw new Error("Định dạng giờ địa phương phải là YYYY-MM-DDTHH:mm");
  const [, y, mo, d, h, mi] = m.map(Number);
  const target = `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`;
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
  const show = (t: number) => {
    const p = fmt.formatToParts(new Date(t));
    const g = (k: string) => p.find((x) => x.type === k)?.value ?? "";
    return `${g("year")}-${g("month")}-${g("day")} ${g("hour") === "24" ? "00" : g("hour")}:${g("minute")}`;
  };
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const candidates: string[] = [];
  for (let off = -14 * 60; off <= 14 * 60; off += 15) {
    const t = guess - off * 60_000;
    if (show(t) === target) candidates.push(new Date(t).toISOString());
  }
  const uniq = [...new Set(candidates)].sort();
  if (uniq.length === 0) return { utc: null, issue: "nonexistent", candidates: [] };
  if (uniq.length > 1) return { utc: null, issue: "ambiguous", candidates: uniq };
  return { utc: uniq[0], issue: "ok", candidates: uniq };
}
