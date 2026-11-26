/**
 * G2 · LINK GIỚI THIỆU, QR, REDIRECT CÔNG KHAI (đặc tả mục 5; AC11, AC13).
 * - Token ngẫu nhiên (bảng chữ không gây nhầm), KHÔNG chứa email, điện thoại, mã đối tác hay khoá nội bộ; kiểm containsPii trước khi lưu.
 * - Đích đến chỉ là landing được phép của chương trình: https, đúng host của landing, không tham số chuyển hướng, không dữ liệu cá nhân → URL_BLOCKED.
 * - Redirect công khai /api/v1/r/:token (không có phiên): tra tenant theo token, kiểm tình trạng (hết hạn, membership/đối tác bị khoá),
 *   có consent → touchpoint click (định danh khách truy cập ẩn danh); không consent → chỉ ghi tracking_gaps (thiếu căn cứ), không touchpoint định danh.
 */
import { randomBytes } from "node:crypto";
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { checkLandingUrl, containsPii, localParts } from "@taki/domain";

const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/** Token ngẫu nhiên 16 ký tự (~78 bit). Không có chuỗi số dài (tránh giống số điện thoại/tài khoản). */
export function newLinkToken(len = 16): string {
  for (let attempt = 0; attempt < 20; attempt++) {
    const bytes = randomBytes(len);
    let s = "";
    for (let i = 0; i < len; i++) s += ALPHABET[bytes[i] % ALPHABET.length];
    if (!containsPii(s) && !/\d{6,}/.test(s)) return s;
  }
  throw new Error("Không sinh được token an toàn");
}

export function linkUrl(domain: string, token: string): string {
  return `https://${domain}/r/${token}`;
}

const REDIRECT_PARAM = /^(next|redirect|redirect_url|redirect_uri|return|returnto|return_to|returnurl|url|uri|target|dest|destination|continue|goto|go|to|out|link|forward)$/i;

/**
 * Kiểm URL đích (AC11). allowedHosts: host của landing đã chọn (allowlist chương trình). Ném URL_BLOCKED kèm lý do.
 * Chặt hơn checkLandingUrl: mọi tham số mang tên chuyển hướng đều bị chặn (kể cả đường dẫn tương đối), không nhận dữ liệu cá nhân trong URL.
 */
export function assertDestination(url: string, allowedHosts: string[]): URL {
  const base = checkLandingUrl(url, allowedHosts);
  if (!base.ok) throw new DomainError("URL_BLOCKED", base.reason, { fieldErrors: { destination_url: base.reason } });
  const u = new URL(url);
  for (const [k] of u.searchParams) {
    if (REDIRECT_PARAM.test(k)) throw new DomainError("URL_BLOCKED", "Không nhận tham số chuyển hướng trong URL đích (chặn open redirect)", { fieldErrors: { destination_url: `Tham số "${k}" không được phép` } });
  }
  if (/\/\/|\\/.test(u.pathname)) throw new DomainError("URL_BLOCKED", "Đường dẫn đích không hợp lệ", { fieldErrors: { destination_url: "Đường dẫn chứa ký tự chuyển hướng" } });
  if (u.port && u.port !== "443") throw new DomainError("URL_BLOCKED", "Không nhận cổng tuỳ ý", { fieldErrors: { destination_url: "Cổng không được phép" } });
  let decoded = url;
  try {
    decoded = decodeURIComponent(url);
  } catch {
    throw new DomainError("URL_BLOCKED", "URL đích mã hoá không hợp lệ", { fieldErrors: { destination_url: "Mã hoá không hợp lệ" } });
  }
  if (containsPii(decoded)) throw new DomainError("URL_BLOCKED", "URL đích chứa dữ liệu cá nhân (email, số điện thoại); link không được mang thông tin khách", { fieldErrors: { destination_url: "Có dữ liệu cá nhân" } });
  return u;
}

export interface LinkRow {
  id: string;
  code: string;
  token: string;
  partner_id: string;
  membership_id: string;
  landing_id: string;
  campaign_id: string | null;
  url: string;
  utm: Record<string, string>;
  channel_label: string | null;
  expires_at: Date | string;
  state: string;
  simulated: boolean;
  destination_url: string | null;
  created_by: string;
  created_at: Date | string;
}

export interface LinkStatus {
  state: "active" | "expired" | "blocked";
  reason: string | null;
}

/** Tình trạng link tại thời điểm: hết hạn, membership/đối tác bị khoá → hiển thị rõ, không ghi nhận giới thiệu mới. */
export function linkStatus(l: { state: string; expires_at: Date | string }, m: { state: string; valid_to: string | null; partner_status: string } | null, atIso: string): LinkStatus {
  if (l.state === "blocked") return { state: "blocked", reason: "Link đã bị khoá" };
  if (l.state === "expired" || new Date(l.expires_at).getTime() <= Date.parse(atIso)) return { state: "expired", reason: "Link đã hết hạn" };
  if (!m) return { state: "blocked", reason: "Không tìm thấy membership của link" };
  if (m.partner_status === "suspended" || m.partner_status === "terminated") return { state: "blocked", reason: "Đối tác đang tạm khoá hoặc đã chấm dứt: link không ghi nhận giới thiệu mới" };
  if (m.state !== "active") return { state: "blocked", reason: `Membership đang ${m.state === "suspended" ? "tạm khoá" : m.state === "terminated" ? "chấm dứt" : "chưa hoạt động"}: link không ghi nhận giới thiệu mới` };
  const today = localParts(atIso, "Asia/Ho_Chi_Minh").date;
  if (m.valid_to && today >= String(m.valid_to).slice(0, 10)) return { state: "expired", reason: "Membership đã hết hiệu lực" };
  return { state: "active", reason: null };
}

/** Đích đến cuối cùng (landing hoặc link sâu đã kiểm) + UTM phân tích. UTM KHÔNG phải bằng chứng hưởng hoa hồng. */
export function destinationWithUtm(dest: string, utm: Record<string, string> | null): string {
  const u = new URL(dest);
  for (const [k, v] of Object.entries(utm ?? {})) if (/^utm_[a-z]+$/.test(k) && typeof v === "string" && !u.searchParams.has(k)) u.searchParams.set(k, v);
  return u.toString();
}

/** Hạn link: theo chương trình (ngày kết thúc) hoặc membership, tối đa 90 ngày (mặc định minh hoạ, chờ cấu hình). */
export function linkExpiry(nowIso: string, programEndsOn: string | null, membershipValidTo: string | null): { expires_at: string; basis: string } {
  const max = Date.parse(nowIso) + 90 * 86_400_000;
  const cands: { at: number; basis: string }[] = [{ at: max, basis: "Mặc định minh hoạ 90 ngày (chờ cấu hình chương trình)" }];
  if (programEndsOn) cands.push({ at: Date.parse(`${String(programEndsOn).slice(0, 10)}T23:59:59+07:00`), basis: "Theo ngày kết thúc chương trình" });
  if (membershipValidTo) cands.push({ at: Date.parse(`${String(membershipValidTo).slice(0, 10)}T00:00:00+07:00`), basis: "Theo ngày hết hiệu lực membership" });
  cands.sort((a, b) => a.at - b.at);
  return { expires_at: new Date(cands[0].at).toISOString(), basis: cands[0].basis };
}

/** Số lượt theo link: click hợp lệ (có consent), click không hợp lệ, lượt thiếu căn cứ (không consent). Không coi click là người mua. */
export async function linkStats(q: Queryable, linkIds: string[]): Promise<Map<string, { clicks_valid: number; clicks_invalid: number; tracking_gaps: number }>> {
  const out = new Map<string, { clicks_valid: number; clicks_invalid: number; tracking_gaps: number }>();
  if (!linkIds.length) return out;
  for (const id of linkIds) out.set(id, { clicks_valid: 0, clicks_invalid: 0, tracking_gaps: 0 });
  const tps = (await q.query<{ link_id: string; valid: boolean; n: number }>("SELECT link_id, valid, count(*)::int AS n FROM touchpoints WHERE kind = 'click' AND link_id = ANY($1) GROUP BY link_id, valid", [linkIds])).rows;
  for (const t of tps) {
    const s = out.get(t.link_id)!;
    if (t.valid) s.clicks_valid += Number(t.n);
    else s.clicks_invalid += Number(t.n);
  }
  const gaps = (await q.query<{ link_id: string; n: number }>("SELECT link_id, count(*)::int AS n FROM tracking_gaps WHERE link_id = ANY($1) GROUP BY link_id", [linkIds])).rows;
  for (const g of gaps) out.get(g.link_id)!.tracking_gaps = Number(g.n);
  return out;
}
