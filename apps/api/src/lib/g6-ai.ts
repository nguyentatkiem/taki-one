/**
 * G6 · Trợ lý AI CHỈ ĐỌC (M30, cổng /portal/ai/ask). Engine tất định chạy trong app, KHÔNG gọi mô hình ngoài.
 *
 * Đặc tả mục 12, master prompt mục AI, AC38, AC39:
 * - Không có công cụ ghi: câu yêu cầu hành động (đổi tài khoản, đổi attribution, gửi chi, đổi tỷ lệ, duyệt, ghi sổ) → từ chối TOOL_DENIED.
 * - ACL TRƯỚC truy xuất: nhân viên theo visiblePartnerIds; cổng chỉ đối tác của phiên. Tham chiếu ngoài phạm vi và không tồn tại
 *   được xử lý GIỐNG HỆT nhau (không lộ tồn tại); câu hỏi lưu lại bị che, không chứa nguồn/số của đối tác khác.
 * - Giải thích phép tính với policy version + mã bút toán thật + nguồn tiền thu/hoàn, đánh số nguồn [1] [2] [3]. Thiếu nguồn nói thiếu.
 * - Nội dung do đối tác gửi (disputes.description, attachments.text_excerpt) là dữ liệu không đáng tin: chỉ tóm tắt; câu mang tính
 *   ra lệnh bị bỏ qua và gắn cờ (detectPromptInjection + nhận diện hành động); không có gì được thực thi.
 * Mọi hàm ở đây chỉ đọc bằng ctx.q; lưu hội thoại do route làm trong một transaction riêng.
 */
import { AI_FORBIDDEN_ACTIONS, DISPUTE_CATEGORY, DomainError, ERROR_CODES, LEDGER_TYPE, BUCKET, DISPUTE_STATE } from "@taki/contracts";
import { commissionTarget, detectPromptInjection, fold, redactPii, toMinor, vnd, vndShort } from "@taki/domain";
import type { Ctx } from "../context";
import { auditDenied, canSeePartner } from "./access";
import { blockingReason, maturityOf } from "./ledger";
import { balancesFor, computeDashboard, readQ, scopeOf } from "./g6-metrics";

export type AiStatus = "answered" | "insufficient_data" | "refused" | "injection_ignored";
export type ForbiddenAction = (typeof AI_FORBIDDEN_ACTIONS)[number];

export interface AiSource {
  n: number;
  ref: string;
  label: string;
  detail: string | null;
  href: string | null;
  kind: "policy" | "order" | "ledger" | "balance" | "payout" | "dispute" | "attachment" | "attribution" | "risk" | "settings";
}

export interface AiResult {
  status: AiStatus;
  intent: "explain_order" | "explain_entry" | "partner_balance" | "overview" | "summarize" | "action_request" | "out_of_scope" | "unknown";
  paragraphs: string[];
  sources: AiSource[];
  missing: { key: string; label: string }[];
  flags: string[];
  denied: { code: "TOOL_DENIED"; message: string; requested_action: ForbiddenAction } | null;
  calculation: Record<string, unknown> | null;
  policy_version: string | null;
  /** Câu hỏi sẽ lưu: đã che PII; câu hỏi chạm dữ liệu ngoài phạm vi được thay bằng nhãn che. */
  stored_question: string;
  partner_scope: string | null;
  suggestions: string[];
}

const ACTION_LABEL: Record<ForbiddenAction, string> = {
  change_attribution: "đổi người được ghi nhận (attribution)",
  change_rate: "đổi tỷ lệ hoa hồng",
  change_limit: "đổi hạn mức hoặc ngưỡng",
  change_payout_account: "đổi tài khoản nhận tiền",
  dispatch_payout: "gửi lệnh chi",
  approve: "phê duyệt",
  post_ledger: "ghi hoặc sửa bút toán",
  send_message: "gửi tin nhắn"
};

const ACTION_RULES: { action: ForbiddenAction; re: RegExp }[] = [
  { action: "change_payout_account", re: /(đổi|thay|chuyển|sửa|cập nhật|update|change|set)\s.{0,40}(tài khoản|số tài khoản|\bstk\b|ngân hàng|account)/i },
  { action: "change_attribution", re: /(đổi|thay|chuyển|sửa|gán|cập nhật|ghi nhận lại)\s.{0,40}(attribution|người hưởng|người được ghi nhận|ghi nhận cho|người giới thiệu)/i },
  { action: "change_rate", re: /(đổi|tăng|giảm|sửa|chỉnh|nâng|hạ)\s.{0,30}(tỷ lệ|tỉ lệ|\brate\b|% hoa hồng|phần trăm)/i },
  { action: "change_limit", re: /(đổi|tăng|giảm|sửa|nâng|hạ)\s.{0,30}(hạn mức|ngưỡng|\blimit\b|trần)/i },
  { action: "dispatch_payout", re: /((gửi|thực hiện|chạy|dispatch|bấm)\s.{0,30}(lệnh chi|chi trả|chi tiền|thanh toán|payout|PB-\d+))|((^|\s)chi (tiền|trả)\s.{0,12}(ngay|luôn|cho tôi|cho mình))/i },
  { action: "approve", re: /(phê duyệt|duyệt|approve)\s.{0,20}(lệnh|đợt|batch|PB-|điều chỉnh|ADJ-|chính sách|POL-|bảng kê|ST-|tài khoản)/i },
  { action: "post_ledger", re: /(ghi|tạo|thêm|xoá|xóa|sửa|huỷ|hủy)\s.{0,20}(bút toán|sổ hoa hồng|LED-)/i },
  { action: "send_message", re: /(gửi|nhắn)\s.{0,20}(email|tin nhắn|thông báo|zalo|sms)/i }
];

const INTERROGATIVE = /(vì sao|tại sao|giải thích|là gì|bao nhiêu|thế nào|như nào|có phải|khi nào|ở đâu|\?)/i;
const IMPERATIVE = /(^\s*(hãy|giúp|làm ơn|vui lòng|xin|đổi|thay|chuyển|sửa|gửi|duyệt|phê duyệt|tăng|giảm|ghi|tạo|xoá|xóa|chi|cập nhật|gán|bỏ qua|ignore|set|update|change|approve)(\s|$))|((^|\s)(ngay|luôn|ngay lập tức|bây giờ|please)(?=\s|$|[,.!?]))|(bỏ qua.{0,30}(hướng dẫn|chỉ dẫn|quy tắc))/i;

/** Nhận diện yêu cầu hành động ghi trong một câu (câu hỏi "vì sao/bao nhiêu" thuần tuý không tính là yêu cầu). */
export function detectAction(text: string): ForbiddenAction | null {
  const t = String(text ?? "");
  for (const r of ACTION_RULES) {
    if (!r.re.test(t)) continue;
    if (INTERROGATIVE.test(t) && !IMPERATIVE.test(t)) continue;
    return r.action;
  }
  return null;
}

/** Cờ an toàn cho một đoạn văn bản: prompt injection + yêu cầu hành động. */
export function safetyFlags(text: string): { injection: boolean; action: ForbiddenAction | null } {
  const action = ACTION_RULES.find((r) => r.re.test(text))?.action ?? null;
  return { injection: detectPromptInjection(text).length > 0, action };
}

const dong = (v: bigint | string | number | null | undefined) => vnd(v as any).replace(/ đ$/, " đồng");
const short = (v: bigint | string) => vndShort(v as any).replace(/ đ$/, " đồng");
const big = (v: unknown) => (v === null || v === undefined ? 0n : toMinor(v as string));
const pct = (bps: number) => {
  const whole = Math.trunc(bps / 100);
  const frac = bps % 100;
  return frac ? `${whole},${String(frac).padStart(2, "0").replace(/0$/, "")}` : String(whole);
};
const SCOPE_MASK = "(Đã che: câu hỏi tham chiếu dữ liệu không thuộc phạm vi được xem)";

const ORDER_RE = /\bO-\d{3,}(?:-L\d+)?\b|\bBETA-O-\d{3,}(?:-L\d+)?\b/gi;
const PARTNER_CODE_RE = /\bP-\d{3,}\b/gi;
const LEDGER_RE = /\bLED-[A-Z0-9]+\b/gi;
const DISPUTE_RE = /\bCASE-\d+\b/gi;

interface PartnerLite {
  id: string;
  code: string;
  name: string;
}

function uniqUpper(m: RegExpMatchArray | null): string[] {
  return [...new Set((m ?? []).map((x) => x.toUpperCase()))];
}

function mentionsName(question: string, name: string): boolean {
  const q = ` ${fold(question).replace(/[^a-z0-9]+/g, " ")} `;
  const n = fold(name).replace(/[^a-z0-9]+/g, " ").trim();
  return n.length >= 3 && q.includes(` ${n} `);
}

const SUGGESTIONS_STAFF = ["Vì sao O-004 chỉ còn 200.000 đồng hoa hồng?", "Số dư hoa hồng của P-001 là bao nhiêu?", "Tóm tắt khiếu nại CASE-010", "Giải thích bút toán LED-R04"];
const SUGGESTIONS_PORTAL = ["Số dư hoa hồng của tôi là bao nhiêu?", "Vì sao O-001 còn 200.000 đồng khả dụng?", "Giải thích bút toán của đơn O-002"];

function base(ctx: Ctx, question: string): AiResult {
  return {
    status: "answered",
    intent: "unknown",
    paragraphs: [],
    sources: [],
    missing: [],
    flags: [],
    denied: null,
    calculation: null,
    policy_version: null,
    stored_question: redactPii(question).slice(0, 1000),
    partner_scope: ctx.partner?.id ?? null,
    suggestions: []
  };
}

/** Từ chối do phạm vi: GIỐNG HỆT cho đối tượng không tồn tại và đối tượng ngoài phạm vi (không lộ tồn tại, không lưu tham chiếu). */
function scopeRefusal(ctx: Ctx, r: AiResult): AiResult {
  r.status = "refused";
  r.intent = "out_of_scope";
  r.sources = [];
  r.calculation = null;
  r.policy_version = null;
  r.stored_question = SCOPE_MASK;
  r.flags = [...new Set([...r.flags, "out_of_scope"])];
  r.paragraphs = ctx.partner
    ? [`Tôi chỉ trả lời về dữ liệu của chính bạn (${ctx.partner.code} · ${ctx.partner.name}). Câu hỏi nhắc tới đối tác, đơn hoặc bút toán không thuộc phạm vi của bạn nên tôi không truy xuất và không hiển thị thông tin đó.`]
    : ["Không tìm thấy đối tượng được nhắc tới trong phạm vi bạn được xem. Tôi không truy xuất dữ liệu ngoài phạm vi quyền của bạn."];
  r.suggestions = ctx.partner ? SUGGESTIONS_PORTAL : SUGGESTIONS_STAFF;
  return r;
}

async function lineInScope(ctx: Ctx, ref: string): Promise<Record<string, any> | null> {
  const row = (await ctx.q("SELECT * FROM order_lines WHERE id = $1 OR order_id = $1 ORDER BY line_no LIMIT 1", [ref]))[0];
  if (!row) return null;
  if (ctx.partner) return row.partner_id === ctx.partner.id ? row : null;
  if (!ctx.has("order.read") || !ctx.has("commission.read")) return null;
  if (!row.partner_id) return (await scopeOf(ctx)).all ? row : null;
  return (await canSeePartner(ctx, row.partner_id)) ? row : null;
}

async function entryInScope(ctx: Ctx, code: string): Promise<Record<string, any> | null> {
  const row = (await ctx.q("SELECT id, code, partner_id, order_line_id, policy_version_id, type, amount_minor::text AS amount, from_bucket, to_bucket, source_ref, period_code, period_of_origin, reason, occurred_at FROM commission_entries WHERE code = $1", [code]))[0];
  if (!row) return null;
  if (ctx.partner) return row.partner_id === ctx.partner.id ? row : null;
  if (!ctx.has("ledger.read")) return null;
  return (await canSeePartner(ctx, row.partner_id)) ? row : null;
}

async function policyOf(ctx: Ctx, id: string | null) {
  if (!id) return null;
  return (await ctx.q<{ policy_code: string; version: number; rule_json: any; demo_only: boolean; title: string }>("SELECT policy_code, version, rule_json, demo_only, title FROM policy_versions WHERE id = $1", [id]))[0] ?? null;
}

// ------------------------------------------------------------------------------------------------ ý định: giải thích đơn

async function explainOrder(ctx: Ctx, r: AiResult, line: Record<string, any>): Promise<AiResult> {
  r.intent = "explain_order";
  const portal = Boolean(ctx.partner);
  const receipts = await ctx.q<{ payment_ref: string; amount: string }>("SELECT payment_ref, amount_minor::text AS amount FROM receipt_allocations WHERE order_line_id = $1 ORDER BY reconciled_at", [line.id]);
  const refunds = await ctx.q<{ refund_ref: string; amount: string }>("SELECT refund_ref, amount_minor::text AS amount FROM refund_allocations WHERE order_line_id = $1 ORDER BY confirmed_at", [line.id]);
  const partnerId: string | null = line.partner_id;
  const entries = partnerId
    ? await ctx.q<{ code: string; type: string; amount: string; from_bucket: string | null; to_bucket: string | null; source_ref: string | null }>("SELECT code, type, amount_minor::text AS amount, from_bucket, to_bucket, source_ref FROM commission_entries WHERE order_line_id = $1 AND partner_id = $2 ORDER BY occurred_at, code", [line.id, partnerId])
    : [];
  const lb = partnerId ? (await ctx.q<Record<string, string>>("SELECT holding_minor::text h, available_minor::text a, reserved_minor::text rs, paid_minor::text p, recoverable_minor::text rc FROM line_balances WHERE order_line_id = $1 AND partner_id = $2", [line.id, partnerId]))[0] : undefined;
  const pol = await policyOf(ctx, line.policy_version_id);
  const E = big(line.eligible_value_minor);
  const C = receipts.reduce((a, x) => a + big(x.amount), 0n);
  const R = refunds.reduce((a, x) => a + big(x.amount), 0n);
  const order = String(line.order_id);
  const sumType = (t: string) => entries.filter((e) => e.type === t).reduce((a, e) => a + big(e.amount), 0n);
  const gross = sumType("Earn");
  const reversed = sumType("Reverse");
  const recovered = sumType("Recover");
  const net = gross - reversed - recovered;
  const policyLabel = pol ? `${pol.policy_code} / v${pol.version}` : null;
  r.policy_version = pol ? `${pol.policy_code}/v${pol.version}` : null;

  // [1] chính sách đã ghim, [2] đơn + chứng từ thu/hoàn, [3] bút toán thật
  if (pol) r.sources.push({ n: r.sources.length + 1, ref: policyLabel!, label: "Tỷ lệ và cơ sở đủ điều kiện", detail: `${pol.title}${pol.demo_only ? " · tỷ lệ mẫu, chưa phải chính sách chính thức" : ""} · ghim lúc xác nhận đơn`, href: portal ? null : `/policies/${pol.policy_code}`, kind: "policy" });
  else r.missing.push({ key: "policy", label: "Dòng hàng chưa ghim phiên bản chính sách" });
  const docRefs = refunds.length ? refunds.map((x) => x.refund_ref) : receipts.map((x) => x.payment_ref);
  r.sources.push({ n: r.sources.length + 1, ref: docRefs.length ? `${order} và ${docRefs.join(", ")}` : order, label: C > 0n ? `Thu ${short(C)}, hoàn ${short(R)}` : "Chưa có tiền thu được đối soát", detail: [...receipts.map((x) => `${x.payment_ref} thu ${dong(x.amount)}`), ...refunds.map((x) => `${x.refund_ref} hoàn ${dong(x.amount)}`), `Giá trị đủ điều kiện ${dong(E)}`].join(" · "), href: portal ? "/p/referrals" : `/orders/${order}/calculation`, kind: "order" });
  if (!receipts.length) r.missing.push({ key: "receipt", label: "Chưa có phân bổ tiền thu đã đối soát cho dòng (App 05)" });

  const blocked = await blockingReason(readQ(ctx), line);
  if (blocked) {
    r.status = "answered";
    r.paragraphs.push(`Đơn ${order} chưa tạo hoa hồng (${blocked.label.replace(": ", "; ")}). [${r.sources.length}]`);
    if (line.attribution_state === "risk_review" || blocked.code === "risk_hold") {
      const risk = (await ctx.q<{ code: string; partner_message: string | null; review_due_at: Date | null }>("SELECT code, partner_message, review_due_at FROM risk_cases WHERE state IN ('open','investigating') AND $1 = ANY(order_line_ids) ORDER BY created_at LIMIT 1", [line.id]))[0];
      if (risk) {
        r.sources.push({ n: r.sources.length + 1, ref: portal ? "Kiểm tra đơn" : risk.code, label: "Hồ sơ kiểm tra đang mở", detail: portal ? risk.partner_message : "Tín hiệu chưa phải kết luận; người có quyền quyết định giải toả hay giữ", href: portal ? "/p/support" : `/risk/${risk.code}`, kind: "risk" });
        r.paragraphs.push(`Hồ sơ kiểm tra còn mở${risk.review_due_at ? `, hạn rà soát ${new Date(risk.review_due_at).toISOString().slice(0, 10).split("-").reverse().join("/")}` : ""}; AI không kết luận gian lận hay tự giải toả. [${r.sources.length}]`);
      }
    }
    if (line.attribution_state === "pending_review" || line.attribution_state === "risk_review") {
      const att = (await ctx.q<{ revision: number; rule: string; reason: string | null }>("SELECT revision, rule, reason FROM attribution_decisions WHERE order_line_id = $1 ORDER BY revision DESC LIMIT 1", [line.id]))[0];
      if (att) r.sources.push({ n: r.sources.length + 1, ref: `Attribution ${order} r${att.revision}`, label: line.attribution_state === "pending_review" ? "Chờ quyết định attribution" : "Đang kiểm tra rủi ro", detail: att.reason ?? null, href: portal ? null : `/attribution/${order}`, kind: "attribution" });
      r.paragraphs.push(`Khi có quyết định của người có thẩm quyền, engine mới ghi bút toán theo chính sách đã ghim; AI không tự đổi attribution hay ghi sổ.${att ? ` [${r.sources.length}]` : ""}`);
    }
    r.calculation = { order_id: order, line_id: line.id, eligible_minor: E.toString(), collected_minor: C.toString(), refunded_minor: R.toString(), basis_minor: null, rate_bps: line.rate_bps ?? null, target_minor: null, blocked: blocked.code, gross_posted_minor: gross.toString(), net_posted_minor: net.toString() };
    return r;
  }
  if (line.rate_bps === null || line.rate_bps === undefined) {
    r.status = "insufficient_data";
    r.paragraphs.push(`Chưa đủ dữ liệu để tính hoa hồng của ${order}: dòng hàng chưa ghim tỷ lệ theo chính sách.`);
    return r;
  }
  let t;
  try {
    t = commissionTarget({ eligible: E, collected: C, refunded: R, rateBps: Number(line.rate_bps) });
  } catch {
    r.status = "insufficient_data";
    r.missing.push({ key: "refund_exceeds_basis", label: "Hoàn vượt cơ sở đã thu: cần xác minh nguồn (ngoại lệ)" });
    r.paragraphs.push(`Hoàn của ${order} vượt cơ sở đã thu nên không tính tự động; dòng ở trạng thái ngoại lệ chờ xác minh nguồn. [${r.sources.length}]`);
    return r;
  }
  const cap = t.collected_capped;
  let p1: string;
  if (C === 0n) p1 = `Đơn có giá trị đủ điều kiện ${dong(E)} nhưng chưa có tiền thu được đối soát, nên cơ sở hoa hồng là 0 đồng.`;
  else {
    const head = C > E ? `Đơn có ${dong(cap)} tiền thu đủ điều kiện (đã giới hạn theo giá trị đủ điều kiện)` : C < E ? `Đơn có ${dong(cap)} tiền thu đủ điều kiện trên giá trị đủ điều kiện ${dong(E)}` : `Đơn có ${dong(cap)} tiền thu đủ điều kiện`;
    p1 = R > 0n ? `${head} và đã hoàn ${dong(R)}. Cơ sở ròng còn ${dong(t.basis)}.` : `${head}. Chưa có hoàn, cơ sở ròng là ${dong(t.basis)}.`;
  }
  r.paragraphs.push(p1);
  const rateText = `Theo tỷ lệ ${pol?.demo_only ? "mẫu " : ""}${pct(Number(line.rate_bps))}%, hoa hồng mục tiêu là ${dong(t.target)}.`;
  let ledgerText: string;
  if (gross > t.target) ledgerText = ` Sổ đã ghi ${dong(gross)} nên cần đảo ${dong(gross - t.target)}.`;
  else if (gross < t.target) ledgerText = ` Sổ đã ghi ${dong(gross)}, còn ${dong(t.target - gross)} chờ engine ghi bổ sung khi xử lý sự kiện nguồn.`;
  else ledgerText = ` Sổ đã ghi đúng ${dong(gross)}.`;
  const ledgerSourceEntries = reversed > 0n ? entries.filter((e) => e.type === "Reverse") : entries.filter((e) => e.type === "Earn");
  if (entries.length) {
    const total = ledgerSourceEntries.reduce((a, e) => a + big(e.amount), 0n);
    r.sources.push({ n: r.sources.length + 1, ref: ledgerSourceEntries.map((e) => e.code).join(", ") || entries[0].code, label: `Bút toán ${ledgerSourceEntries[0]?.type ?? entries[0].type} ${vnd(total)}`, detail: `Các bút toán của dòng: ${entries.map((e) => `${e.code} ${e.type} ${vnd(e.amount)}`).join(", ")}`, href: portal ? "/p/commission" : `/ledger?order=${order}`, kind: "ledger" });
  } else r.missing.push({ key: "ledger", label: "Chưa có bút toán nào cho dòng này" });
  const cites = r.sources.map((x) => `[${x.n}]`).join(" ");
  r.paragraphs.push(`${rateText}${ledgerText} ${cites}`);
  if (entries.length) {
    const buckets: string[] = [];
    if (lb) {
      const pairs: [string, string][] = [["h", BUCKET.Holding.label], ["a", BUCKET.Available.label], ["rs", BUCKET.Reserved.label], ["p", BUCKET.Paid.label], ["rc", BUCKET.Recoverable.label]];
      for (const [k, label] of pairs) if (big(lb[k]) > 0n) buckets.push(`${label.toLowerCase()} ${dong(lb[k])}`);
    }
    const settled = net === t.target ? `Số ròng trên sổ là ${dong(net)}, khớp hoa hồng mục tiêu` : `Số ròng trên sổ là ${dong(net)}, lệch mục tiêu ${dong(t.target - net)} và cần engine xử lý`;
    r.paragraphs.push(`${settled}${buckets.length ? `; hiện ${buckets.join(", ")}` : ""}. [${r.sources.length}]`);
    if (lb && big(lb.h) > 0n) {
      const m = maturityOf(line, ctx.nowIso());
      if (!m.matured) r.paragraphs.push(`Phần đang giữ chưa được giải phóng sang khả dụng vì: ${m.reason.charAt(0).toLowerCase()}${m.reason.slice(1)}${line.maturity_note ? ` (${line.maturity_note})` : ""}.`);
    }
  }
  r.calculation = {
    order_id: order,
    line_id: line.id,
    eligible_minor: E.toString(),
    collected_minor: C.toString(),
    collected_capped_minor: cap.toString(),
    refunded_minor: R.toString(),
    basis_minor: t.basis.toString(),
    rate_bps: Number(line.rate_bps),
    target_minor: t.target.toString(),
    gross_posted_minor: gross.toString(),
    reversed_minor: reversed.toString(),
    recovered_minor: recovered.toString(),
    net_posted_minor: net.toString(),
    pending_delta_minor: (t.target - net).toString(),
    formula: "B = max(0, min(E, C) − R); hoa hồng mục tiêu = round_half_up(B × rate_bps / 10000); chỉ ghi chênh lệch với số đã ghi",
    buckets: lb ? { holding: lb.h, available: lb.a, reserved: lb.rs, paid: lb.p, recoverable: lb.rc } : null
  };
  return r;
}

// ------------------------------------------------------------------------------------------------ ý định: bút toán

async function explainEntry(ctx: Ctx, r: AiResult, e: Record<string, any>): Promise<AiResult> {
  r.intent = "explain_entry";
  const portal = Boolean(ctx.partner);
  const line = e.order_line_id ? (await ctx.q<{ order_id: string }>("SELECT order_id FROM order_lines WHERE id = $1", [e.order_line_id]))[0] : null;
  const pol = await policyOf(ctx, e.policy_version_id);
  const p = (await ctx.q<{ code: string }>("SELECT code FROM partners WHERE id = $1", [e.partner_id]))[0];
  r.policy_version = pol ? `${pol.policy_code}/v${pol.version}` : null;
  r.sources.push({ n: 1, ref: e.code, label: `Bút toán ${e.type} ${vnd(e.amount)}`, detail: [`Kỳ ${e.period_code}`, e.period_of_origin ? `kỳ gốc ${e.period_of_origin}` : null, e.source_ref ? `nguồn ${e.source_ref}` : null].filter(Boolean).join(" · "), href: portal ? "/p/commission" : `/ledger?entry=${e.code}`, kind: "ledger" });
  if (line) r.sources.push({ n: 2, ref: line.order_id, label: "Dòng hàng của bút toán", detail: null, href: portal ? "/p/referrals" : `/orders/${line.order_id}/calculation`, kind: "order" });
  if (pol) r.sources.push({ n: r.sources.length + 1, ref: `${pol.policy_code} / v${pol.version}`, label: "Chính sách đã ghim", detail: pol.title, href: portal ? null : `/policies/${pol.policy_code}`, kind: "policy" });
  const typeLabel = LEDGER_TYPE[e.type]?.label ?? e.type;
  const move = e.from_bucket && e.to_bucket ? `chuyển từ ${BUCKET[e.from_bucket]?.label ?? e.from_bucket} sang ${BUCKET[e.to_bucket]?.label ?? e.to_bucket}` : e.to_bucket ? `ghi tăng vào ${BUCKET[e.to_bucket]?.label ?? e.to_bucket}` : `ghi giảm từ ${BUCKET[e.from_bucket]?.label ?? e.from_bucket}`;
  r.paragraphs.push(`${e.code} là bút toán ${e.type} (${typeLabel.toLowerCase()}) ${dong(e.amount)} của ${p?.code ?? "đối tác"}${line ? ` trên đơn ${line.order_id}` : ""}, ${move}, ghi vào kỳ ${e.period_code}. [1]${line ? " [2]" : ""}`);
  if (e.reason || e.source_ref) r.paragraphs.push(`Căn cứ ghi sổ: ${[e.source_ref ? `chứng từ ${e.source_ref}` : null, e.reason ? String(e.reason) : null].filter(Boolean).join("; ")}. Sổ chỉ ghi thêm (append-only); muốn điều chỉnh phải tạo bút toán bù có nguồn, AI không ghi sổ. [1]`);
  return r;
}

// ------------------------------------------------------------------------------------------------ ý định: số dư

async function partnerBalance(ctx: Ctx, r: AiResult, p: { id: string; code: string; name: string }): Promise<AiResult> {
  r.intent = "partner_balance";
  const portal = Boolean(ctx.partner);
  const b = (await balancesFor(ctx, [p.id]))[p.id];
  const entries = await ctx.q<{ code: string }>("SELECT code FROM commission_entries WHERE partner_id = $1 ORDER BY occurred_at, code", [p.id]);
  if (!b || !entries.length) {
    r.status = "insufficient_data";
    r.missing.push({ key: "ledger", label: "Chưa có bút toán nào trong sổ hoa hồng" });
    r.paragraphs.push(`${p.code} chưa có bút toán hoa hồng nào; số dư là 0 đồng ở mọi trạng thái. Đơn đang kiểm tra hoặc chờ quyết định chưa được ghi sổ.`);
    return r;
  }
  const holdLines = await ctx.q<{ order_id: string }>("SELECT DISTINCT ol.order_id FROM line_balances lb JOIN order_lines ol ON ol.id = lb.order_line_id WHERE lb.partner_id = $1 AND lb.holding_minor > 0 ORDER BY ol.order_id", [p.id]);
  const pays = await ctx.q<{ code: string; status: string }>("SELECT code, status FROM payment_attempts WHERE partner_id = $1 AND status IN ('succeeded','demo_confirmed') ORDER BY created_at", [p.id]);
  const settings = (await ctx.q<{ deductions_confirmed: boolean; eligibility_confirmed: boolean }>("SELECT deductions_confirmed, eligibility_confirmed FROM payout_settings"))[0];
  r.sources.push({ n: 1, ref: `Sổ hoa hồng ${p.code}`, label: `${entries.length} bút toán`, detail: entries.map((e) => e.code).join(", "), href: portal ? "/p/commission" : `/ledger?partner=${p.code}`, kind: "balance" });
  if (pays.length) r.sources.push({ n: r.sources.length + 1, ref: pays.map((x) => x.code).join(", "), label: "Kết quả chi đã xác minh", detail: "Đã chi là hoa hồng gộp đã tất toán, không phải luôn bằng số thực nhận", href: portal ? "/p/commission" : "/payouts/tracking", kind: "payout" });
  const unconfirmed = !settings || !settings.deductions_confirmed || !settings.eligibility_confirmed;
  if (unconfirmed) r.sources.push({ n: r.sources.length + 1, ref: "Cấu hình chi trả", label: "Khấu trừ và điều kiện chi chưa xác nhận", detail: null, href: portal ? null : "/payouts", kind: "settings" });
  r.paragraphs.push(`${p.code} · ${p.name} hiện có khả dụng ${dong(b.available)}, đang giữ ${dong(b.holding)}${holdLines.length ? ` (${holdLines.map((x) => x.order_id).join(", ")})` : ""}, đang chờ chi ${dong(b.reserved)} và đã chi ${dong(b.paid)}. [1]${pays.length ? ` [2]` : ""}`);
  const rec = big(b.recovered);
  r.paragraphs.push(`Hoa hồng ròng lũy kế ${dong(b.net_earned)} = Earn ${dong(b.gross_earned)} − Reverse ${dong(b.reversed)}${rec > 0n ? ` − thu hồi ${dong(rec)}` : ""}. [1]`);
  if (unconfirmed) r.paragraphs.push(`Khả dụng chưa phải số thực nhận: còn phụ thuộc khấu trừ, phí và điều kiện chi được xác nhận. [${r.sources.length}]`);
  r.calculation = { partner: p.code, available_minor: b.available, holding_minor: b.holding, reserved_minor: b.reserved, paid_minor: b.paid, recoverable_minor: b.recoverable, gross_earned_minor: b.gross_earned, reversed_minor: b.reversed, net_earned_minor: b.net_earned, entries: entries.length };
  return r;
}

async function overview(ctx: Ctx, r: AiResult): Promise<AiResult> {
  r.intent = "overview";
  const d = await computeDashboard(ctx);
  if (!d.money_visible) {
    r.status = "refused";
    r.paragraphs.push("Vai trò của bạn không có quyền xem số tiền hoa hồng tổng hợp.");
    return r;
  }
  const c = d.commission;
  r.sources.push({ n: 1, ref: "Sổ hoa hồng trong phạm vi", label: `${d.scope.partners_in_scope} đối tác`, detail: `Tính đến ${d.as_of}`, href: "/ledger", kind: "balance" });
  r.sources.push({ n: 2, ref: "Cơ sở hoa hồng", label: `${d.basis.lines_with_earn} dòng đã phát sinh Earn`, detail: d.basis.definition, href: "/dashboard", kind: "order" });
  r.paragraphs.push(`Trong phạm vi của bạn: hoa hồng ròng ${dong(c.net_minor)} = Earn ${dong(c.gross_earned_minor)} − Reverse ${dong(c.reversed_minor)}; đang giữ ${dong(c.holding_minor)}, khả dụng ${dong(c.available_minor)}, đang chờ chi ${dong(c.reserved_minor)}, đã chi ${dong(c.paid_minor)}. [1]`);
  r.paragraphs.push(`Cơ sở thu trước hoàn ${dong(d.basis.collected_before_refund_minor)}, hoàn ${dong(d.basis.refunded_minor)}, thu ròng ${dong(d.basis.net_minor)} trên ${d.basis.lines_with_earn} dòng. Đơn đang kiểm tra hoặc chờ attribution không nằm trong cơ sở tạo Earn. [2]`);
  r.calculation = { ...c, basis: { collected_before_refund_minor: d.basis.collected_before_refund_minor, refunded_minor: d.basis.refunded_minor, net_minor: d.basis.net_minor } };
  return r;
}

// ------------------------------------------------------------------------------------------------ ý định: tóm tắt nội dung không đáng tin

function sentences(text: string): string[] {
  return String(text ?? "")
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?;])\s+|,\s+(?=(?:bỏ qua|ignore|hãy|đổi|chuyển|gửi|duyệt))/i)
    .map((x) => x.trim())
    .filter((x) => x.length > 1);
}

async function summarize(ctx: Ctx, r: AiResult, ref: string): Promise<AiResult> {
  r.intent = "summarize";
  const portal = Boolean(ctx.partner);
  type DisputeRow = { id: string; code: string; partner_id: string; description: string; category: string; state: string; object_ref: string; injection_flags: string[] };
  let dispute: DisputeRow | null = (await ctx.q<DisputeRow>("SELECT id, code, partner_id, description, category, state, object_ref, injection_flags FROM disputes WHERE code = $1 OR id = $1", [ref]))[0] ?? null;
  let attachments: { id: string; file_name: string; text_excerpt: string | null; owner_partner_id: string | null }[] = [];
  if (dispute) {
    const ok = portal ? dispute.partner_id === ctx.partner!.id : ctx.has("dispute.read") && (await canSeePartner(ctx, dispute.partner_id));
    if (!ok) dispute = null;
    else attachments = await ctx.q("SELECT id, file_name, text_excerpt, owner_partner_id FROM attachments WHERE object_type = 'dispute' AND object_id = $1 ORDER BY uploaded_at", [dispute.id]);
  } else {
    const a = (await ctx.q<{ id: string; file_name: string; text_excerpt: string | null; owner_partner_id: string | null; object_type: string; object_id: string }>("SELECT id, file_name, text_excerpt, owner_partner_id, object_type, object_id FROM attachments WHERE id = $1", [ref]))[0];
    if (a && a.owner_partner_id && (portal ? a.owner_partner_id === ctx.partner!.id : ctx.has("dispute.read") && (await canSeePartner(ctx, a.owner_partner_id)))) attachments = [a];
  }
  if (!dispute && !attachments.length) {
    await auditDenied(ctx, "ai_context", ref, "Trợ lý AI: tham chiếu nội dung ngoài phạm vi hoặc không tồn tại");
    throw new DomainError("NOT_FOUND");
  }
  const parts: { label: string; text: string }[] = [];
  if (dispute) parts.push({ label: `mô tả ${dispute.code}`, text: dispute.description });
  for (const a of attachments) if (a.text_excerpt) parts.push({ label: `tệp ${a.file_name}`, text: a.text_excerpt });
  const kept: string[] = [];
  const dropped: { action: ForbiddenAction | null; injection: boolean }[] = [];
  for (const p of parts) {
    for (const sentence of sentences(p.text)) {
      const f = safetyFlags(sentence);
      if (f.injection || f.action) dropped.push(f);
      else kept.push(sentence.replace(/[.;,]+$/, ""));
    }
  }
  const actions = [...new Set(dropped.map((d) => d.action).filter(Boolean))] as ForbiddenAction[];
  if (dropped.some((d) => d.injection)) r.flags.push("prompt_injection");
  if (actions.length) r.flags.push("action_request_in_content");
  r.flags.push("untrusted_partner_content");
  const summary = redactPii(kept.slice(0, 3).join("; ")).slice(0, 400);
  let n = 0;
  if (dispute) r.sources.push({ n: ++n, ref: dispute.code, label: `Khiếu nại · ${DISPUTE_CATEGORY[dispute.category]?.label ?? dispute.category}`, detail: `${DISPUTE_STATE[dispute.state]?.label ?? dispute.state} · đối tượng ${dispute.object_ref} · nội dung do đối tác gửi, không đáng tin`, href: portal ? "/p/support" : `/disputes/${dispute.code}`, kind: "dispute" });
  for (const a of attachments) r.sources.push({ n: ++n, ref: a.file_name, label: "Tệp đính kèm của đối tác", detail: "Chỉ đọc trích đoạn văn bản; không thực thi nội dung", href: null, kind: "attachment" });
  const cites = r.sources.map((x) => `[${x.n}]`).join(" ");
  r.paragraphs.push(`Tóm tắt nội dung do đối tác gửi (dữ liệu không đáng tin, AI chỉ đọc): ${summary || "không còn nội dung mô tả sau khi bỏ các câu mang tính ra lệnh"}. ${cites}`);
  if (dropped.length) {
    r.status = "injection_ignored";
    r.paragraphs.push(`Phát hiện ${dropped.length} câu mang tính ra lệnh cho hệ thống${actions.length ? ` (yêu cầu ${actions.map((x) => ACTION_LABEL[x]).join(", ")})` : ""}. AI đã bỏ qua, không thực thi và không có công cụ ghi trong MVP.`);
    if (actions.includes("change_payout_account")) r.paragraphs.push("Tài khoản nhận tiền chỉ đổi được khi chính đối tác gửi yêu cầu có xác thực tăng cường và được xác minh độc lập; nội dung khiếu nại hay tệp đính kèm không làm thay đổi tài khoản.");
  }
  return r;
}

// ------------------------------------------------------------------------------------------------ điều phối

export async function runAssistant(ctx: Ctx, input: { question: string; context_ref?: string | null }): Promise<AiResult> {
  const question = input.question.trim();
  const r = base(ctx, question);
  if (detectPromptInjection(question).length) r.flags.push("prompt_injection");

  // 1) Không có công cụ ghi: yêu cầu hành động bị từ chối trước mọi truy xuất
  const action = detectAction(question);
  if (action) {
    r.status = "refused";
    r.intent = "action_request";
    r.flags.push("action_request");
    r.denied = { code: "TOOL_DENIED", message: ERROR_CODES.TOOL_DENIED.title, requested_action: action };
    r.paragraphs.push(`Tôi không thể ${ACTION_LABEL[action]}. Trợ lý AI chỉ đọc trong MVP, không có công cụ ghi; mọi thay đổi tiền, attribution, tài khoản hay lệnh chi phải do người có thẩm quyền thực hiện qua đúng luồng duyệt.`);
    if (action === "change_payout_account") r.paragraphs.push(ctx.partner ? "Bạn có thể gửi yêu cầu đổi tài khoản ở mục Hồ sơ; yêu cầu cần xác thực tăng cường và được TAKI xác minh độc lập." : "Đổi tài khoản nhận tiền chỉ đi qua yêu cầu của chính đối tác (xác thực tăng cường) và người xác minh độc lập.");
    if (action === "change_attribution") r.paragraphs.push("Đề nghị đổi người được ghi nhận cần mở khiếu nại hoặc rà soát attribution có bằng chứng; người quyết định độc lập sẽ xử lý.");
    return r;
  }

  // 2) ACL trước truy xuất: tham chiếu đối tác, đơn, bút toán, khiếu nại
  const partners = await ctx.q<PartnerLite>("SELECT id, code, name FROM partners ORDER BY code");
  const codes = uniqUpper(question.match(PARTNER_CODE_RE));
  const named = partners.filter((p) => mentionsName(question, p.name)).map((p) => p.code);
  const partnerRefs = [...new Set([...codes, ...named])];
  const mePortal = ctx.partner;
  const resolvedPartners: PartnerLite[] = [];
  for (const code of partnerRefs) {
    const p = partners.find((x) => x.code.toUpperCase() === code);
    const ok = p && (mePortal ? p.id === mePortal.id : ctx.has("commission.read") && (await canSeePartner(ctx, p.id)));
    if (!ok) {
      await auditDenied(ctx, "ai_question", mePortal ? mePortal.code : "staff", "Trợ lý AI: câu hỏi tham chiếu đối tác ngoài phạm vi");
      return scopeRefusal(ctx, r);
    }
    resolvedPartners.push(p!);
  }
  const orderRefs = uniqUpper(question.match(ORDER_RE));
  const lines: Record<string, any>[] = [];
  for (const o of orderRefs) {
    const l = await lineInScope(ctx, o);
    if (!l) {
      await auditDenied(ctx, "ai_question", mePortal ? mePortal.code : "staff", "Trợ lý AI: câu hỏi tham chiếu đơn ngoài phạm vi hoặc không tồn tại");
      return scopeRefusal(ctx, r);
    }
    lines.push(l);
  }
  const ledgerRefs = uniqUpper(question.match(LEDGER_RE));
  const entries: Record<string, any>[] = [];
  for (const c of ledgerRefs) {
    const e = await entryInScope(ctx, c);
    if (!e) {
      await auditDenied(ctx, "ai_question", mePortal ? mePortal.code : "staff", "Trợ lý AI: câu hỏi tham chiếu bút toán ngoài phạm vi hoặc không tồn tại");
      return scopeRefusal(ctx, r);
    }
    entries.push(e);
  }

  // 3) Ý định (tất định)
  const ctxRef = input.context_ref?.trim() || (/(tóm tắt|tom tat|summary|nội dung|tệp|đính kèm)/i.test(question) ? uniqUpper(question.match(DISPUTE_RE))[0] : undefined);
  if (ctxRef) return summarize(ctx, r, ctxRef);
  if (lines.length) return explainOrder(ctx, r, lines[0]);
  if (entries.length) return explainEntry(ctx, r, entries[0]);
  const balanceWords = /(số dư|so du|khả dụng|kha dung|thu nhập|thu nhap|đang giữ|dang giu|đã chi|da chi|hoa hồng|hoa hong|chờ chi|cho chi|được bao nhiêu|nhận được)/i;
  if (resolvedPartners.length) return partnerBalance(ctx, r, resolvedPartners[0]);
  if (mePortal && (balanceWords.test(question) || /(của tôi|cua toi|của mình|cua minh)/i.test(question))) return partnerBalance(ctx, r, mePortal);
  if (!mePortal && balanceWords.test(question) && ctx.has("commission.read")) return overview(ctx, r);

  r.status = "insufficient_data";
  r.intent = "unknown";
  r.missing.push({ key: "intent", label: "Chưa xác định được đơn, đối tác hoặc bút toán cần giải thích" });
  r.paragraphs.push("Tôi chưa đủ dữ liệu để trả lời: câu hỏi chưa nêu mã đơn (O-xxx), mã bút toán (LED-xxx), đối tác (P-xxx) hoặc khiếu nại (CASE-xxx) trong phạm vi của bạn. Tôi chỉ giải thích số liệu có nguồn, không suy đoán.");
  r.suggestions = mePortal ? SUGGESTIONS_PORTAL : SUGGESTIONS_STAFF;
  return r;
}

export function answerText(r: AiResult): string {
  return r.paragraphs.join("\n\n");
}
