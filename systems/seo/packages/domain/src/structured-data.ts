/**
 * Schema.org: tách syntax validation, semantic alignment (dữ kiện hiện trên trang) và eligibility.
 * Không bịa rating hay dữ kiện không có trên trang. Valid không đảm bảo rich result (S27).
 */
const REQUIRED: Record<string, string[]> = {
  Article: ["headline", "author", "datePublished"],
  BlogPosting: ["headline", "author", "datePublished"],
  FAQPage: ["mainEntity"],
  Product: ["name"],
  Organization: ["name", "url"],
  LocalBusiness: ["name", "address"],
  BreadcrumbList: ["itemListElement"],
  Course: ["name", "description", "provider"],
  Person: ["name"]
};

export interface SchemaValidation {
  syntax: { ok: boolean; errors: string[] };
  semantic: { ok: boolean; mismatches: string[] };
  eligibility: { status: "possible" | "not_applicable" | "unknown"; note: string };
  type: string | null;
}

export function validateStructuredData(jsonText: string, visible: Record<string, string | number | null>): SchemaValidation {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(jsonText);
  } catch (e) {
    return { syntax: { ok: false, errors: [`JSON không hợp lệ: ${(e as Error).message}`] }, semantic: { ok: false, mismatches: [] }, eligibility: { status: "unknown", note: "Chưa parse được" }, type: null };
  }
  const errors: string[] = [];
  if (obj["@context"] !== "https://schema.org" && obj["@context"] !== "http://schema.org") errors.push("@context phải là https://schema.org");
  const type = typeof obj["@type"] === "string" ? (obj["@type"] as string) : null;
  if (!type) errors.push("Thiếu @type");
  for (const k of REQUIRED[type ?? ""] ?? []) if (obj[k] === undefined || obj[k] === null || obj[k] === "") errors.push(`Thiếu thuộc tính bắt buộc ${k} cho ${type}`);
  const mismatches: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (k.startsWith("@")) continue;
    if (k === "aggregateRating" || k === "review") {
      if (visible[k] === undefined || visible[k] === null) mismatches.push(`${k} không hiển thị trên trang: không được thêm vào markup`);
      continue;
    }
    if (typeof v === "string" || typeof v === "number") {
      if (k in visible && visible[k] !== null && String(visible[k]) !== String(v)) mismatches.push(`${k} trong markup ("${v}") khác nội dung hiển thị ("${visible[k]}")`);
      if (!(k in visible) && ["price", "priceCurrency", "ratingValue"].includes(k)) mismatches.push(`${k} không có trên trang`);
    }
  }
  const eligibilityTypes = ["Article", "BlogPosting", "FAQPage", "Product", "BreadcrumbList", "Course", "LocalBusiness"];
  return {
    syntax: { ok: errors.length === 0, errors },
    semantic: { ok: mismatches.length === 0, mismatches },
    eligibility: type && eligibilityTypes.includes(type) ? { status: "possible", note: "Có thể đủ điều kiện hiển thị kết quả nâng cao; Google không bảo đảm hiển thị" } : { status: "not_applicable", note: "Loại này không gắn với kết quả nâng cao phổ biến" },
    type
  };
}
