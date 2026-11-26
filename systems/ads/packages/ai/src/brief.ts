/**
 * Creative agent (đặc tả mục 15): tạo góc tiếp cận, hook, kịch bản theo mẫu xác định.
 * Chỉ dùng claim đã xác minh, còn hiệu lực, không nằm trong mâu thuẫn đang mở; ưu đãi hết hạn bị loại (T23).
 * Mọi con số không truy được nguồn được đánh dấu needs_verification. Không sinh câu cam kết doanh thu/thu nhập.
 */
import { DEMO_MODEL_ID, PROMPT_VERSION } from "./types";
import { containsCommitment, extractNumbers, numberBackedBy } from "./text";

export interface BriefClaim {
  id: string;
  subject: string;
  claim_key: string;
  value: string;
  verification: string;
  valid_from: string;
  valid_until: string | null;
  product_id: string | null;
  in_open_conflict: boolean;
}

export interface BriefOffer {
  id: string;
  name: string;
  status: string;
  start_at: string;
  end_at: string;
  claim_ids: string[];
}

export interface BriefInput {
  product: { id: string; name: string };
  objective: string;
  audience: string;
  pain_point?: string | null;
  offer?: BriefOffer | null;
  claims: BriefClaim[];
  today: string;
  now_iso: string;
  format?: string | null;
  placement?: string | null;
}

export interface BriefIdea {
  key: string;
  angle: string;
  hook: string;
  script: string[];
  cta: string;
  headline: string;
  body: string;
  claim_ids: string[];
  offer_id: string | null;
  needs_verification: string[];
}

export interface BriefResult {
  ideas: BriefIdea[];
  used_claim_ids: string[];
  excluded: { id: string; reason: string }[];
  warnings: string[];
  offer_used: string | null;
  model_id: string;
  prompt_version: string;
}

const INTERNAL_PREFIX = ["policy.", "capacity.", "sales."];

export function claimEligibility(c: BriefClaim, productId: string, today: string): string | null {
  if (c.product_id !== productId) return "Không thuộc sản phẩm của brief";
  if (INTERNAL_PREFIX.some((p) => c.claim_key.startsWith(p))) return "Thông tin nội bộ, không dùng cho quảng cáo";
  if (c.verification === "rejected") return "Claim đã bị từ chối";
  if (c.verification === "expired") return "Claim đã hết hiệu lực";
  if (c.verification === "conflict" || c.in_open_conflict) return "Claim đang mâu thuẫn chưa xử lý";
  if (c.verification !== "verified") return "Claim chưa được xác minh";
  if (c.valid_from > today) return "Claim chưa đến ngày hiệu lực";
  if (c.valid_until && c.valid_until < today) return "Claim đã hết hiệu lực";
  return null;
}

export function offerUsable(o: BriefOffer, nowIso: string): string | null {
  const now = new Date(nowIso).getTime();
  if (o.status !== "active") return `Ưu đãi "${o.name}" đang ở trạng thái ${o.status === "expired" ? "hết hạn" : o.status}`;
  if (new Date(o.start_at).getTime() > now) return `Ưu đãi "${o.name}" chưa bắt đầu`;
  if (new Date(o.end_at).getTime() <= now) return `Ưu đãi "${o.name}" đã hết hạn`;
  return null;
}

function firstClause(v: string): string {
  return v.split(/[:;]/)[0].trim();
}

export function generateBrief(input: BriefInput): BriefResult {
  const warnings: string[] = [];
  const excluded: { id: string; reason: string }[] = [];
  const eligible: BriefClaim[] = [];
  for (const c of input.claims) {
    const why = claimEligibility(c, input.product.id, input.today);
    if (why) {
      if (c.product_id === input.product.id) excluded.push({ id: c.id, reason: why });
    } else eligible.push(c);
  }
  let offer: BriefOffer | null = null;
  if (input.offer) {
    const why = offerUsable(input.offer, input.now_iso);
    if (why) {
      warnings.push(`${why}; không dùng thông tin ưu đãi trong brief.`);
      excluded.push({ id: input.offer.id, reason: why });
    } else offer = input.offer;
  }
  let pain = (input.pain_point ?? "").trim();
  if (pain && containsCommitment(pain)) {
    warnings.push("Nỗi đau nhập vào chứa câu cam kết doanh thu/thu nhập nên không được dùng.");
    pain = "";
  }
  const byKey = (prefix: string) => eligible.find((c) => c.claim_key.startsWith(prefix));
  const curriculum = byKey("curriculum.");
  const format = byKey("delivery.");
  const support = byKey("support.");
  const offerClaim = offer ? eligible.find((c) => offer!.claim_ids.includes(c.id)) ?? null : null;
  if (offer && !offerClaim) {
    warnings.push(`Ưu đãi "${offer.name}" chưa có claim xác minh còn hiệu lực; không đưa ưu đãi vào brief.`);
    offer = null;
  }
  const offerEnd = offer ? `${offer.end_at.slice(8, 10)}/${offer.end_at.slice(5, 7)}/${offer.end_at.slice(0, 4)}` : null;
  const sourceTexts = [...eligible.map((c) => c.value), ...(offer ? [offer.name, offerEnd!] : [])];
  const verify = (texts: string[]) => {
    const flags: string[] = [];
    for (const t of texts) for (const n of extractNumbers(t)) if (!numberBackedBy(n, sourceTexts) && !numberBackedBy(n, [input.product.name])) flags.push(`Con số “${n}” chưa có nguồn đã xác minh, cần xác minh trước khi dùng`);
    return [...new Set(flags)];
  };
  const product = input.product.name;
  const ideas: BriefIdea[] = [];
  const push = (i: Omit<BriefIdea, "needs_verification" | "key">) => {
    const nv = verify([i.hook, i.headline, i.body, ...i.script]);
    ideas.push({ ...i, key: `idea_${ideas.length + 1}`, needs_verification: nv });
  };
  if (pain) {
    const claims = [curriculum, format].filter((c): c is BriefClaim => Boolean(c));
    push({
      angle: "Nỗi đau cụ thể",
      hook: /[?？]$/.test(pain) ? pain : `${pain}?`,
      headline: /[?？]$/.test(pain) ? pain : `${pain}?`,
      body: [`${product} giúp đội ngũ xử lý việc này có hệ thống.`, format ? `${format.value}.` : null].filter(Boolean).join(" "),
      script: [`Mở: nêu nỗi đau “${pain}” bằng tình huống quen thuộc của ${input.audience.toLowerCase()}.`, curriculum ? `Thân: giới thiệu nội dung (${firstClause(curriculum.value)}).` : `Thân: giới thiệu ${product}.`, format ? `Bằng chứng: ${format.value}.` : "Bằng chứng: bổ sung claim đã xác minh trước khi sản xuất.", "Kết: mời đăng ký tư vấn."],
      cta: "Đăng ký tư vấn",
      claim_ids: claims.map((c) => c.id),
      offer_id: null
    });
  }
  if (format) {
    const claims = [format, curriculum].filter((c): c is BriefClaim => Boolean(c));
    push({
      angle: "Cách làm cụ thể",
      hook: `${product}: ${format.value.charAt(0).toLowerCase()}${format.value.slice(1)}`,
      headline: `${product}: ${firstClause(format.value)}`,
      body: curriculum ? `Nội dung gồm ${curriculum.value.charAt(0).toLowerCase()}${curriculum.value.slice(1)}.` : `${format.value}.`,
      script: ["Mở: một buổi sáng chờ số liệu của chủ doanh nghiệp.", `Thân: ${format.value}.`, curriculum ? `Chi tiết: ${curriculum.value}.` : "Chi tiết: bổ sung nội dung khoá đã xác minh.", "Kết: mời xem chương trình."],
      cta: "Xem chương trình",
      claim_ids: claims.map((c) => c.id),
      offer_id: null
    });
  }
  if (support) {
    push({
      angle: "Giảm rủi ro sau khi học",
      hook: `Học xong vẫn có người đồng hành: ${support.value.charAt(0).toLowerCase()}${support.value.slice(1)}`,
      headline: `${product}: ${firstClause(support.value)}`,
      body: `${support.value}.`,
      script: ["Mở: nỗi lo học xong không áp dụng được.", `Thân: ${support.value}.`, "Kết: mời đăng ký tư vấn để xem lộ trình."],
      cta: "Đăng ký tư vấn",
      claim_ids: [support.id],
      offer_id: null
    });
  }
  if (offer && offerClaim) {
    push({
      angle: "Ưu đãi có thời hạn",
      hook: offerClaim.value,
      headline: offer.name.replace(/^Ưu đãi\s*/i, "").trim() || offer.name,
      body: `${offerClaim.value}. Áp dụng đến ${offerEnd}.`,
      script: ["Mở: nêu ưu đãi và hạn chót rõ ràng.", `Thân: ${offerClaim.value}.`, "Kết: mời nhận ưu đãi trước hạn."],
      cta: "Nhận ưu đãi",
      claim_ids: [offerClaim.id],
      offer_id: offer.id
    });
  }
  if (!ideas.length) warnings.push("Không có claim đã xác minh còn hiệu lực cho sản phẩm này; cần xác minh tri thức trước khi tạo brief.");
  const used = [...new Set(ideas.flatMap((i) => i.claim_ids))];
  // Bảo vệ cuối: không trả ý tưởng có câu cam kết
  const safe = ideas.filter((i) => ![i.hook, i.headline, i.body, ...i.script].some(containsCommitment));
  return { ideas: safe, used_claim_ids: used, excluded, warnings, offer_used: offer?.id ?? null, model_id: DEMO_MODEL_ID, prompt_version: PROMPT_VERSION };
}
