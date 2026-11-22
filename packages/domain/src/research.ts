/** Từ khoá, cụm, thứ hạng (S08, S09, S33). */
import { hashPayload } from "./hash";

/** Identity từ khoá có locale (T037): cùng chữ khác locale là hai keyword. */
export function keywordIdentity(text: string, locale: string): { normalized_text: string; key: string } {
  const normalized_text = text.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");
  return { normalized_text, key: `${locale.toLowerCase()}|${normalized_text}` };
}

/** Volume thiếu là N/A, không phải 0 nhu cầu (T038). */
export function volumeLabel(v: { low: number | null; high: number | null; point: number | null } | null): string {
  if (!v || (v.point === null && v.low === null && v.high === null)) return "N/A (provider không trả volume)";
  if (v.low !== null && v.high !== null && v.low !== v.high) return `${v.low.toLocaleString("vi-VN")}–${v.high.toLocaleString("vi-VN")}`;
  return (v.point ?? v.low ?? v.high ?? 0).toLocaleString("vi-VN");
}

/** Preview hash của phép phân cụm: input đổi → commit bị từ chối (T040). */
export function clusterPreviewHash(input: { keyword_ids: string[]; keyword_versions: Record<string, number>; method: string; params: Record<string, unknown> }): string {
  return `sha256:${hashPayload({ ...input, keyword_ids: [...input.keyword_ids].sort() })}`;
}

/** Cảnh báo cụm trộn intent (T039). */
export function mixedIntent(members: { intent: string }[]): { mixed: boolean; distribution: Record<string, number> } {
  const distribution: Record<string, number> = {};
  for (const m of members) distribution[m.intent] = (distribution[m.intent] ?? 0) + 1;
  const kinds = Object.keys(distribution).filter((k) => k !== "mixed");
  const buy = kinds.some((k) => k === "transactional" || k === "commercial");
  const learn = kinds.includes("informational");
  return { mixed: buy && learn, distribution };
}

/** Phân loại quan sát thứ hạng: tìm thấy / ngoài top N / lỗi / chưa kiểm (T049). */
export type RankStatus = "found" | "outside_top_n" | "error" | "not_checked";
export function rankStatus(obs: { position: number | null; top_n: number; error: string | null; checked: boolean }): { status: RankStatus; label: string } {
  if (!obs.checked) return { status: "not_checked", label: "Chưa kiểm tra" };
  if (obs.error) return { status: "error", label: `Lỗi provider: ${obs.error}` };
  if (obs.position === null) return { status: "outside_top_n", label: `Ngoài top ${obs.top_n}` };
  return { status: "found", label: `#${obs.position}` };
}

/** SERP chỉ so khi cùng engine/geo/device/locale (T042). */
export function serpComparable(a: { engine: string; geo: string; device: string; locale: string }, b: { engine: string; geo: string; device: string; locale: string }): { comparable: boolean; differences: string[] } {
  const differences = (["engine", "geo", "device", "locale"] as const).filter((k) => a[k] !== b[k]).map((k) => `${k}: ${a[k]} ≠ ${b[k]}`);
  return { comparable: differences.length === 0, differences };
}
