/**
 * S16 Xưởng nội dung + S29 Soạn và duyệt mẫu quảng cáo.
 * Phiên bản đã duyệt bất biến: mọi lần sửa tạo version draft mới (content_hash = hashPayload).
 * Duyệt đúng content hash, người duyệt khác người tạo, chặn khi preflight lỗi (ưu đãi hết hạn T23,
 * claim mâu thuẫn T24, claim bị từ chối, tài sản hết quyền). Tải tài sản: allowlist mime, giới hạn kích thước,
 * quét pending → clean, không tự duyệt. Brief AI chỉ dùng claim đã xác minh còn hiệu lực.
 */
import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { localDate, newId } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { containsCommitment, extractNumbers, generateBrief, numberBackedBy, type BriefClaim } from "@taki/ai";
import type { ServerDeps } from "../server";
import type { Ctx } from "../context";
import { iso, minor, num, pageOf, pickSort, sendOk, sortRows, ymd } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { audit, outbox } from "../lib/audit";
import { resolvePeriod } from "../lib/metrics";

export const CREATIVE_STATUS_LABEL: Record<string, string> = { draft: "Bản nháp", in_review: "Chờ duyệt", approved: "Đã duyệt", rejected: "Từ chối", archived: "Lưu trữ" };
export const FORMAT_LABEL: Record<string, string> = { image: "Ảnh", video: "Video", text: "Văn bản" };
const PLATFORMS = ["meta", "tiktok", "google"] as const;

/** Giới hạn ký tự minh hoạ theo loại quảng cáo. Cần kiểm tra lại theo tài liệu nền tảng hiện hành trước khi dùng thật. */
export const CHAR_LIMITS: Record<string, { label: string; headline: number | null; body: number; description: number | null; headline_split?: boolean }> = {
  meta: { label: "Meta · Feed", headline: 40, body: 125, description: 30 },
  tiktok: { label: "TikTok · In-feed", headline: null, body: 100, description: null },
  google: { label: "Google · Search (RSA)", headline: 30, body: 90, description: null, headline_split: true }
};
export const LIMITS_NOTE = "Giới hạn ký tự là mức minh hoạ của hệ thống, cần kiểm tra lại theo tài liệu nền tảng hiện hành. Xem trước không giống tuyệt đối mọi vị trí hiển thị.";

export const ASSET_MIME_ALLOWLIST: Record<string, string> = { "image/png": "Ảnh PNG", "image/jpeg": "Ảnh JPG", "image/webp": "Ảnh WEBP", "video/mp4": "Video MP4" };
export const MAX_ASSET_BYTES = 1_000_000;

export interface VersionContent {
  headline: string;
  body: string;
  cta: string;
  landing_url: string;
  description?: string;
}

export interface VersionInput {
  content: VersionContent;
  asset_ids: string[];
  claim_ids: string[];
  offer_id: string | null;
}

export interface PreflightCheck {
  key: string;
  group: "claim" | "asset" | "offer" | "content" | "url" | "limit";
  label: string;
  ok: boolean;
  severity: "error" | "warning" | "info";
  detail: string;
  refs: string[];
}

export function contentHash(v: VersionInput): string {
  return hashPayload({ content: v.content, assets: v.asset_ids, claims: v.claim_ids, offer: v.offer_id });
}

function platformsOf(tags: string[] | null | undefined): string[] {
  const p = (tags ?? []).filter((t) => (PLATFORMS as readonly string[]).includes(t));
  return p.length ? p : ["meta"];
}

function vnDate(d: string | null): string {
  if (!d) return "không thời hạn";
  const s = d.slice(0, 10);
  return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
}

export function validLandingUrl(u: string): string | null {
  try {
    const url = new URL(u);
    if (url.protocol !== "https:") return "URL trang đích phải dùng https";
    if (!url.hostname.includes(".")) return "Tên miền trang đích không hợp lệ";
    if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.)/.test(url.hostname)) return "Không dùng địa chỉ nội bộ cho trang đích";
    return null;
  } catch {
    return "URL trang đích không hợp lệ";
  }
}

/** Kiểm tra trước khi duyệt/xuất bản một phiên bản mẫu (đọc dữ liệu hiện tại, không tin số đã lưu). */
export async function preflightVersion(ctx: Ctx, v: VersionInput, tags: string[] | null): Promise<{ checks: PreflightCheck[]; errors: PreflightCheck[]; warnings: PreflightCheck[] }> {
  const today = localDate(ctx.now(), ctx.tenant.timezone);
  const checks: PreflightCheck[] = [];
  const claims = v.claim_ids.length ? await ctx.q<any>("SELECT id, subject, claim_key, value, verification, valid_from::text AS valid_from, valid_until::text AS valid_until, product_id FROM knowledge_claims WHERE id = ANY($1)", [v.claim_ids]) : [];
  const conflicts = v.claim_ids.length ? await ctx.q<any>("SELECT id, subject, claim_ids FROM knowledge_conflicts WHERE state <> 'resolved' AND claim_ids && $1::text[]", [v.claim_ids]) : [];
  for (const id of v.claim_ids) {
    const c = claims.find((x) => x.id === id);
    if (!c) {
      checks.push({ key: `claim:${id}`, group: "claim", label: `Claim ${id}`, ok: false, severity: "error", detail: "Không tìm thấy claim trong doanh nghiệp", refs: [id] });
      continue;
    }
    const cf = conflicts.find((x) => (x.claim_ids as string[]).includes(id));
    let problem: string | null = null;
    if (cf) problem = `Mâu thuẫn chưa xử lý: ${cf.subject} (${cf.id}). Chặn xuất bản đến khi giải quyết.`;
    else if (c.verification === "rejected") problem = "Claim đã bị từ chối khi kiểm duyệt";
    else if (c.verification === "expired" || (c.valid_until && c.valid_until < today)) problem = `Claim hết hiệu lực từ ${vnDate(c.valid_until)}`;
    else if (c.verification === "conflict") problem = "Claim đang ở trạng thái mâu thuẫn";
    else if (c.verification !== "verified") problem = "Claim chưa được xác minh nguồn";
    else if (c.valid_from > today) problem = `Claim chỉ có hiệu lực từ ${vnDate(c.valid_from)}`;
    checks.push({ key: `claim:${id}`, group: "claim", label: `“${c.value}”`, ok: !problem, severity: "error", detail: problem ?? `Đã xác minh, hiệu lực đến ${vnDate(c.valid_until)}`, refs: cf ? [id, cf.id] : [id] });
  }
  if (!v.claim_ids.length) checks.push({ key: "claim:none", group: "claim", label: "Không dùng claim", ok: true, severity: "info", detail: "Nội dung không viện dẫn claim nào", refs: [] });

  const assets = v.asset_ids.length ? await ctx.q<any>("SELECT id, name, mime, license_scope, owner, expires_at::text AS expires_at, scan_state FROM assets WHERE id = ANY($1)", [v.asset_ids]) : [];
  for (const id of v.asset_ids) {
    const a = assets.find((x) => x.id === id);
    if (!a) {
      checks.push({ key: `asset:${id}`, group: "asset", label: `Tài sản ${id}`, ok: false, severity: "error", detail: "Không tìm thấy tài sản", refs: [id] });
      continue;
    }
    let problem: string | null = null;
    if (a.expires_at && a.expires_at < today) problem = `Quyền sử dụng hết hạn từ ${vnDate(a.expires_at)} (${a.license_scope})`;
    else if (/^chưa/i.test(String(a.license_scope))) problem = `Chưa đủ quyền sử dụng: ${a.license_scope}`;
    else if (a.scan_state === "pending") problem = "Tài sản đang chờ quét, chưa được xem trước hoặc dùng";
    else if (a.scan_state === "rejected") problem = "Tài sản bị từ chối khi quét";
    checks.push({ key: `asset:${id}`, group: "asset", label: `Quyền tài sản: ${a.name}`, ok: !problem, severity: "error", detail: problem ?? `${a.license_scope}, ${a.expires_at ? `hiệu lực đến ${vnDate(a.expires_at)}` : "không thời hạn"}`, refs: [id] });
  }

  let offerText: string[] = [];
  if (v.offer_id) {
    const o = (await ctx.q<any>("SELECT id, name, status, start_at, end_at FROM offers WHERE id = $1", [v.offer_id]))[0];
    if (!o) checks.push({ key: `offer:${v.offer_id}`, group: "offer", label: "Ưu đãi", ok: false, severity: "error", detail: "Không tìm thấy ưu đãi", refs: [v.offer_id] });
    else {
      offerText = [o.name];
      const now = ctx.now().getTime();
      const end = new Date(o.end_at).getTime();
      let problem: string | null = null;
      if (o.status !== "active") problem = `Ưu đãi đang ở trạng thái ${o.status === "expired" ? "hết hạn" : o.status === "draft" ? "nháp" : o.status}`;
      else if (new Date(o.start_at).getTime() > now) problem = "Ưu đãi chưa bắt đầu";
      else if (end <= now) problem = `Ưu đãi đã hết hạn lúc ${iso(o.end_at)}`;
      checks.push({ key: `offer:${o.id}`, group: "offer", label: `Ưu đãi: ${o.name}`, ok: !problem, severity: "error", detail: problem ?? `Còn hiệu lực đến ${vnDate(localDate(new Date(o.end_at), ctx.tenant.timezone))}`, refs: [o.id] });
      if (!problem && end - now < 3 * 86_400_000) checks.push({ key: `offer_ending:${o.id}`, group: "offer", label: "Ưu đãi sắp hết hạn", ok: false, severity: "warning", detail: `Hết hạn sau ${Math.max(1, Math.ceil((end - now) / 86_400_000))} ngày; cần thay hoặc tạm dừng mẫu trước hạn`, refs: [o.id] });
    }
  }

  const texts = [v.content.headline, v.content.body, v.content.description ?? ""].filter(Boolean);
  const commit = texts.some((t) => containsCommitment(t));
  checks.push({ key: "content:commitment", group: "content", label: "Không có câu cam kết doanh thu, thu nhập", ok: !commit, severity: "error", detail: commit ? "Nội dung có câu cam kết doanh thu hoặc thu nhập, vi phạm quy định nội dung" : "Không phát hiện câu cam kết", refs: ["clm_policy_noguarantee"] });
  const backing = [...claims.filter((c) => c.verification === "verified").map((c) => String(c.value)), ...offerText];
  const unbacked = [...new Set(texts.flatMap((t) => extractNumbers(t)).filter((n) => !numberBackedBy(n, backing)))];
  checks.push({ key: "content:numbers", group: "content", label: "Con số trong nội dung có nguồn", ok: unbacked.length === 0, severity: "warning", detail: unbacked.length ? `Cần xác minh: ${unbacked.join(", ")}` : "Mọi con số đều có claim đã xác minh", refs: [] });
  checks.push({ key: "content:cta", group: "content", label: "Có lời kêu gọi hành động", ok: Boolean(v.content.cta?.trim()), severity: "error", detail: v.content.cta?.trim() ? v.content.cta : "Thiếu CTA", refs: [] });
  const urlErr = validLandingUrl(v.content.landing_url ?? "");
  checks.push({ key: "url:landing", group: "url", label: "URL trang đích hợp lệ", ok: !urlErr, severity: "error", detail: urlErr ?? v.content.landing_url, refs: [] });

  for (const p of platformsOf(tags)) {
    const lim = CHAR_LIMITS[p];
    if (lim.headline) {
      const parts = lim.headline_split ? v.content.headline.split("|").map((s) => s.trim()) : [v.content.headline];
      const over = parts.filter((s) => [...s].length > lim.headline!);
      checks.push({ key: `limit:${p}:headline`, group: "limit", label: `Tiêu đề ${lim.label} ≤ ${lim.headline} ký tự`, ok: over.length === 0, severity: "error", detail: over.length ? `Vượt giới hạn minh hoạ: ${over.map((s) => `${[...s].length} ký tự`).join(", ")}` : `${Math.max(...parts.map((s) => [...s].length))}/${lim.headline}`, refs: [] });
    }
    const bl = [...(v.content.body ?? "")].length;
    checks.push({ key: `limit:${p}:body`, group: "limit", label: `Nội dung ${lim.label} ≤ ${lim.body} ký tự`, ok: bl <= lim.body, severity: "error", detail: `${bl}/${lim.body}${bl > lim.body ? " (vượt giới hạn minh hoạ)" : ""}`, refs: [] });
    if (lim.description && v.content.description) {
      const dl = [...v.content.description].length;
      checks.push({ key: `limit:${p}:description`, group: "limit", label: `Mô tả ${lim.label} ≤ ${lim.description} ký tự`, ok: dl <= lim.description, severity: "error", detail: `${dl}/${lim.description}`, refs: [] });
    }
  }
  const errors = checks.filter((c) => !c.ok && c.severity === "error");
  const warnings = checks.filter((c) => !c.ok && c.severity === "warning");
  return { checks, errors, warnings };
}

function versionInput(row: any): VersionInput {
  return { content: row.content, asset_ids: row.asset_ids ?? [], claim_ids: row.claim_ids ?? [], offer_id: row.offer_id ?? null };
}

function changedFields(prev: any | null, cur: any): string[] {
  if (!prev) return ["Tạo phiên bản ban đầu"];
  const out: string[] = [];
  const label: Record<string, string> = { headline: "tiêu đề", body: "nội dung chính", cta: "CTA", landing_url: "URL trang đích", description: "mô tả ngắn" };
  for (const k of Object.keys(label)) if ((prev.content?.[k] ?? "") !== (cur.content?.[k] ?? "")) out.push(label[k]);
  if (JSON.stringify(prev.asset_ids ?? []) !== JSON.stringify(cur.asset_ids ?? [])) out.push("tài sản");
  if (JSON.stringify(prev.claim_ids ?? []) !== JSON.stringify(cur.claim_ids ?? [])) out.push("claim");
  if ((prev.offer_id ?? null) !== (cur.offer_id ?? null)) out.push("ưu đãi");
  return out.length ? [`Cập nhật ${out.join(", ")}`] : ["Không đổi nội dung"];
}

async function loadCreative(ctx: Ctx, id: string): Promise<any> {
  const brands = await ctx.scopedBrandIds();
  const c = (await ctx.q<any>("SELECT c.*, p.name AS product_name FROM creatives c LEFT JOIN products p ON p.id = c.product_id AND p.tenant_id = c.tenant_id WHERE c.id = $1", [id]))[0];
  if (!c || (brands && c.brand_id && !brands.includes(c.brand_id))) throw new DomainError("NOT_FOUND");
  return c;
}

/** Trạng thái duyệt hiện hành của mẫu: dùng ở S17/S30 (approval cũ không áp cho nội dung đã sửa). */
export async function creativePublishState(ctx: Ctx, ids: string[]) {
  if (!ids.length) return [];
  const rows = await ctx.q<any>(
    `SELECT c.id, c.name, c.status, c.tags, c.format, c.current_version, c.approved_version, c.thumbnail_style, c.brand_id, v.id AS version_id, v.content, v.asset_ids, v.claim_ids, v.offer_id, v.content_hash, v.approval_hash, v.state AS version_state
     FROM creatives c LEFT JOIN creative_versions v ON v.creative_id = c.id AND v.tenant_id = c.tenant_id AND v.version_no = c.current_version WHERE c.id = ANY($1)`,
    [ids]
  );
  const out = [];
  for (const id of ids) {
    const r = rows.find((x) => x.id === id);
    if (!r) {
      out.push({ id, found: false as const });
      continue;
    }
    const approvedCurrent = r.version_state === "approved" && r.approval_hash === r.content_hash && r.approved_version === r.current_version;
    const pf = await preflightVersion(ctx, versionInput(r), r.tags);
    out.push({ id, found: true as const, name: r.name, status: r.status, tags: r.tags as string[], format: r.format, thumbnail_style: r.thumbnail_style, current_version: r.current_version, approved_version: r.approved_version, version_state: r.version_state, approved_current: approvedCurrent, content: r.content as VersionContent, content_hash: r.content_hash, preflight: pf });
  }
  return out;
}

function listItem(c: any, assets: any[], headline: string | null) {
  const m = c.metrics ?? {};
  const asset = (c.first_asset_id && assets.find((a) => a.id === c.first_asset_id)) || null;
  const spend = m.spend_minor !== undefined ? minor(m.spend_minor) : null;
  const ql = m.qualified_leads !== undefined ? Number(m.qualified_leads) : null;
  return {
    id: c.id,
    name: c.name,
    product_id: c.product_id,
    product_name: c.product_name,
    brand_id: c.brand_id,
    format: c.format,
    format_label: FORMAT_LABEL[c.format] ?? c.format,
    hook_tag: c.hook_tag,
    message_tag: c.message_tag,
    tags: c.tags,
    platforms: platformsOf(c.tags),
    status: c.status,
    status_label: CREATIVE_STATUS_LABEL[c.status] ?? c.status,
    current_version: c.current_version,
    approved_version: c.approved_version,
    thumbnail_style: c.thumbnail_style ?? {},
    headline,
    metrics: {
      ctr: m.ctr !== undefined ? Number(m.ctr) : null,
      spend_minor: spend,
      qualified_leads: ql,
      cost_per_qualified_lead_minor: spend !== null && ql ? (BigInt(spend) / BigInt(ql)).toString() : null,
      has_data: m.ctr !== undefined || m.spend_minor !== undefined
    },
    asset: asset ? { id: asset.id, name: asset.name, mime: asset.mime, width: asset.width, height: asset.height, duration_s: asset.duration_s === null ? null : Number(asset.duration_s), kind: String(asset.mime).startsWith("video/") ? "video" : String(asset.mime).startsWith("image/") ? "image" : "audio" } : null,
    created_by: c.created_by,
    created_at: iso(c.created_at),
    updated_at: iso(c.updated_at),
    version: c.version
  };
}

const zContent = {
  headline: z.string().trim().min(1, "Nhập tiêu đề").max(200),
  body: z.string().trim().min(1, "Nhập nội dung chính").max(1000),
  cta: z.string().trim().min(1, "Nhập CTA").max(40),
  landing_url: z.string().trim().max(500),
  description: z.string().trim().max(200).optional()
};

async function assertRefs(ctx: Ctx, input: { asset_ids?: string[]; claim_ids?: string[]; offer_id?: string | null; product_id?: string | null }) {
  const fe: Record<string, string> = {};
  if (input.asset_ids?.length) {
    const r = await ctx.q<{ id: string }>("SELECT id FROM assets WHERE id = ANY($1)", [input.asset_ids]);
    const miss = input.asset_ids.filter((x) => !r.some((y) => y.id === x));
    if (miss.length) fe.asset_ids = `Không tìm thấy tài sản: ${miss.join(", ")}`;
  }
  if (input.claim_ids?.length) {
    const r = await ctx.q<{ id: string }>("SELECT id FROM knowledge_claims WHERE id = ANY($1)", [input.claim_ids]);
    const miss = input.claim_ids.filter((x) => !r.some((y) => y.id === x));
    if (miss.length) fe.claim_ids = `Không tìm thấy claim: ${miss.join(", ")}`;
  }
  if (input.offer_id) {
    const r = await ctx.q("SELECT id FROM offers WHERE id = $1", [input.offer_id]);
    if (!r.length) fe.offer_id = "Không tìm thấy ưu đãi";
  }
  if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Tham chiếu không hợp lệ", { fieldErrors: fe });
}

function checkUrlInput(u: string) {
  const err = validLandingUrl(u);
  if (err) throw new DomainError("VALIDATION_FAILED", err, { fieldErrors: { landing_url: err } });
}

function detectSignature(buf: Buffer, mime: string): boolean {
  if (mime === "image/png") return buf.length > 24 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (mime === "image/jpeg") return buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (mime === "image/webp") return buf.length > 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP";
  if (mime === "video/mp4") return buf.length > 12 && buf.subarray(4, 8).toString("ascii") === "ftyp";
  return false;
}

/** Quét xác định: chữ ký file khớp mime, không chứa mã nhúng. Kết quả: clean hoặc rejected. */
function scanBytes(buf: Buffer, mime: string): { state: "clean" | "rejected"; reason: string } {
  if (!detectSignature(buf, mime)) return { state: "rejected", reason: "Nội dung file không khớp định dạng khai báo" };
  const head = buf.subarray(0, Math.min(buf.length, 4096)).toString("latin1").toLowerCase();
  if (head.includes("<script") || head.includes("<?php") || head.includes("javascript:")) return { state: "rejected", reason: "Phát hiện mã nhúng trong file" };
  return { state: "clean", reason: "Chữ ký file hợp lệ, không phát hiện mã nhúng" };
}

function assetRow(a: any, today: string) {
  const exp = ymd(a.expires_at);
  const expired = Boolean(exp && exp < today);
  const noRights = /^chưa/i.test(String(a.license_scope));
  return {
    id: a.id,
    name: a.name,
    mime: a.mime,
    kind: String(a.mime).startsWith("video/") ? "video" : String(a.mime).startsWith("image/") ? "image" : "audio",
    width: a.width,
    height: a.height,
    duration_s: a.duration_s === null || a.duration_s === undefined ? null : Number(a.duration_s),
    license_scope: a.license_scope,
    owner: a.owner,
    expires_at: exp,
    scan_state: a.scan_state,
    rights_ok: !expired && !noRights,
    rights_note: expired ? `Hết quyền từ ${vnDate(exp)}` : noRights ? a.license_scope : exp ? `Hiệu lực đến ${vnDate(exp)}` : "Không thời hạn",
    usable: !expired && !noRights && a.scan_state === "clean",
    created_at: iso(a.created_at)
  };
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  // ---------- S16 Thư viện ----------
  app.get("/api/v1/creatives", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("creative.read");
    const q = z.object({ hook: z.string().max(60).optional(), message: z.string().max(60).optional(), product: z.string().max(60).optional(), status: z.string().max(60).optional(), format: z.enum(["image", "video", "text"]).optional(), platform: z.enum(["meta", "tiktok", "google"]).optional(), sort: z.string().optional(), cursor: z.string().optional(), limit: z.coerce.number().optional() }).parse(req.query ?? {});
    const brands = await ctx.scopedBrandIds();
    const all = await ctx.q<any>(
      `SELECT c.*, p.name AS product_name, v.content AS current_content, v.asset_ids[1] AS first_asset_id
       FROM creatives c LEFT JOIN products p ON p.id = c.product_id AND p.tenant_id = c.tenant_id
       LEFT JOIN creative_versions v ON v.creative_id = c.id AND v.tenant_id = c.tenant_id AND v.version_no = c.current_version
       WHERE c.status <> 'archived' AND ($1::text[] IS NULL OR c.brand_id = ANY($1))`,
      [brands]
    );
    const statuses = q.status ? q.status.split(",") : null;
    const rows = all.filter((c) => (!q.hook || c.hook_tag === q.hook) && (!q.message || c.message_tag === q.message) && (!q.product || c.product_id === q.product) && (!statuses || statuses.includes(c.status)) && (!q.format || c.format === q.format) && (!q.platform || platformsOf(c.tags).includes(q.platform)));
    const assets = await ctx.q<any>("SELECT id, name, mime, width, height, duration_s FROM assets");
    const items = rows.map((c) => ({ ...listItem(c, assets, c.current_content?.headline ?? null), ctr_sort: c.metrics?.ctr !== undefined ? Number(c.metrics.ctr) : null, leads_sort: c.metrics?.qualified_leads ?? null }));
    const s = pickSort(q.sort, ["created_at", "ctr_sort", "leads_sort", "name"] as const, "created_at");
    const sorted = sortRows(items, s.key, q.sort ? s.dir : "desc");
    const { items: page, page: pageInfo } = pageOf(sorted, q.cursor, q.limit ?? 24);
    const facet = (key: string) => {
      const m = new Map<string, number>();
      for (const c of all) if (c[key]) m.set(c[key], (m.get(c[key]) ?? 0) + 1);
      return [...m.entries()].map(([value, count]) => ({ value, count })).sort((a, b) => a.value.localeCompare(b.value, "vi"));
    };
    const products = await ctx.q<any>("SELECT id, name FROM products WHERE status = 'active' ORDER BY name");
    const nowMs = ctx.now().getTime();
    const offers = (await ctx.q<any>("SELECT id, name, status, product_id, start_at, end_at FROM offers ORDER BY start_at DESC")).map((o) => {
      const usable = o.status === "active" && new Date(o.start_at).getTime() <= nowMs && new Date(o.end_at).getTime() > nowMs;
      return { id: o.id, name: o.name, product_id: o.product_id, status: o.status, end_at: iso(o.end_at), usable, note: usable ? "Còn hiệu lực" : o.status === "draft" ? "Đang soạn, chưa dùng được" : "Đã hết hạn, không dùng cho nội dung mới" };
    });
    // Hiệu quả theo nhóm hook: số liệu nền tảng cấp mẫu (ad) trong kỳ hiện tại
    const p = resolvePeriod(ctx);
    const scope = await ctx.scopedAccountIds();
    const perf = await ctx.q<{ creative_id: string; metric_key: string; v: string }>(
      `SELECT e.config->>'creative_id' AS creative_id, f.metric_key, sum(f.value)::text AS v
       FROM metric_facts f JOIN ad_entities e ON e.id = f.entity_id AND e.tenant_id = f.tenant_id
       WHERE e.entity_type = 'ad' AND f.metric_key IN ('impressions','link_clicks','spend') AND f.date BETWEEN $1 AND $2 AND ($3::text[] IS NULL OR f.account_id = ANY($3))
       GROUP BY 1, 2`,
      [p.start, p.end, scope]
    );
    const byHook = new Map<string, { hook: string; impressions: number; link_clicks: number; spend_minor: bigint; creatives: Set<string> }>();
    for (const r of perf) {
      const c = all.find((x) => x.id === r.creative_id);
      if (!c?.hook_tag) continue;
      const g = byHook.get(c.hook_tag) ?? { hook: c.hook_tag, impressions: 0, link_clicks: 0, spend_minor: 0n, creatives: new Set<string>() };
      g.creatives.add(c.id);
      if (r.metric_key === "impressions") g.impressions += num(r.v);
      if (r.metric_key === "link_clicks") g.link_clicks += num(r.v);
      if (r.metric_key === "spend") g.spend_minor += BigInt(minor(r.v));
      byHook.set(c.hook_tag, g);
    }
    const hookPerf = [...byHook.values()].map((g) => ({ hook: g.hook, impressions: g.impressions, link_clicks: g.link_clicks, spend_minor: g.spend_minor.toString(), ctr: g.impressions ? Math.round((g.link_clicks / g.impressions) * 1_000_000) / 1_000_000 : null, creatives: [...g.creatives] })).sort((a, b) => b.impressions - a.impressions);
    const counts: Record<string, number> = {};
    for (const c of all) counts[c.status] = (counts[c.status] ?? 0) + 1;
    return sendOk(reply, {
      items: page,
      counts,
      facets: { hooks: facet("hook_tag"), messages: facet("message_tag"), formats: facet("format").map((f) => ({ ...f, label: FORMAT_LABEL[f.value] ?? f.value })), statuses: Object.entries(CREATIVE_STATUS_LABEL).filter(([k]) => k !== "archived").map(([value, label]) => ({ value, label, count: counts[value] ?? 0 })), products, offers },
      hook_performance: { period: p.key, period_label: p.label, source: "Nền tảng quảng cáo · số liệu cấp mẫu", items: hookPerf },
      can_edit: ctx.has("creative.edit"),
      can_approve: ctx.has("creative.approve")
    }, await ctx.meta(), { page: pageInfo });
  });

  app.get("/api/v1/creatives/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("creative.read");
    const { id } = req.params as { id: string };
    const c = await loadCreative(ctx, id);
    const today = localDate(ctx.now(), ctx.tenant.timezone);
    const versions = await ctx.q<any>("SELECT v.*, cu.name AS created_by_name, au.name AS approved_by_name FROM creative_versions v LEFT JOIN users cu ON cu.id = v.created_by LEFT JOIN users au ON au.id = v.approved_by WHERE v.creative_id = $1 ORDER BY v.version_no DESC", [id]);
    const assetsAll = await ctx.q<any>("SELECT * FROM assets ORDER BY created_at DESC, id");
    const claimsAll = await ctx.q<any>("SELECT id, subject, claim_key, value, verification, valid_from::text AS valid_from, valid_until::text AS valid_until, product_id, document_id FROM knowledge_claims WHERE product_id = $1 OR product_id IS NULL ORDER BY subject", [c.product_id]);
    const openConf = await ctx.q<any>("SELECT id, subject, claim_ids FROM knowledge_conflicts WHERE state <> 'resolved'");
    const offers = await ctx.q<any>("SELECT id, name, status, start_at, end_at, claim_ids FROM offers WHERE product_id = $1 ORDER BY start_at DESC", [c.product_id]);
    const vlist = [];
    for (let i = 0; i < versions.length; i++) {
      const v = versions[i];
      const prev = versions[i + 1] ?? null;
      const pf = await preflightVersion(ctx, versionInput(v), c.tags);
      vlist.push({
        id: v.id,
        version_no: v.version_no,
        state: v.state,
        state_label: CREATIVE_STATUS_LABEL[v.state] ?? v.state,
        is_current: v.version_no === c.current_version,
        is_approved_version: v.version_no === c.approved_version,
        content: v.content,
        asset_ids: v.asset_ids,
        claim_ids: v.claim_ids,
        offer_id: v.offer_id,
        content_hash: v.content_hash,
        approval_hash: v.approval_hash,
        approved_by: v.approved_by,
        approved_by_name: v.approved_by_name,
        approved_at: iso(v.approved_at),
        created_by: v.created_by,
        created_by_name: v.created_by_name,
        created_at: iso(v.created_at),
        changes: changedFields(prev, v),
        check_summary: { errors: pf.errors.length, warnings: pf.warnings.length, ok: pf.errors.length === 0 }
      });
    }
    const current = versions.find((v) => v.version_no === c.current_version) ?? versions[0];
    const pf = current ? await preflightVersion(ctx, versionInput(current), c.tags) : { checks: [], errors: [], warnings: [] };
    const usage = await ctx.q<any>(
      `SELECT ad.id, ad.name, ad.delivery_status, cmp.id AS campaign_id, cmp.name AS campaign_name, a.name AS account_name, a.provider
       FROM ad_entities ad JOIN ad_entities st ON st.id = ad.parent_id AND st.tenant_id = ad.tenant_id JOIN ad_entities cmp ON cmp.id = st.parent_id AND cmp.tenant_id = ad.tenant_id
       JOIN ad_accounts a ON a.id = ad.account_id AND a.tenant_id = ad.tenant_id
       WHERE ad.entity_type = 'ad' AND ad.config->>'creative_id' = $1 AND ($2::text[] IS NULL OR ad.account_id = ANY($2)) ORDER BY cmp.name LIMIT 30`,
      [id, await ctx.scopedAccountIds()]
    );
    const isCreator = current?.created_by === ctx.user.id;
    const editReason = !ctx.has("creative.edit") ? "Bạn không có quyền sửa mẫu (creative.edit)" : c.status === "archived" ? "Mẫu đã lưu trữ" : null;
    const submitReason = !ctx.has("creative.edit") ? "Bạn không có quyền gửi duyệt" : current?.state !== "draft" ? `Phiên bản hiện tại đang ở trạng thái ${CREATIVE_STATUS_LABEL[current?.state] ?? current?.state}` : null;
    const approveReason = !ctx.has("creative.approve")
      ? "Bạn không có quyền duyệt mẫu (creative.approve)"
      : current?.state !== "in_review"
        ? current?.state === "approved" ? "Phiên bản hiện tại đã được duyệt" : "Phiên bản hiện tại chưa được gửi duyệt"
        : isCreator
          ? "Người duyệt phải khác người tạo phiên bản"
          : pf.errors.length
            ? `Chưa đạt kiểm tra: ${pf.errors.map((e) => e.label).join("; ")}`
            : null;
    const rejectReason = !ctx.has("creative.approve") ? "Bạn không có quyền từ chối mẫu" : current?.state !== "in_review" ? "Chỉ từ chối phiên bản đang chờ duyệt" : null;
    return sendOk(reply, {
      ...listItem({ ...c, first_asset_id: current?.asset_ids?.[0] ?? null }, assetsAll, current?.content?.headline ?? null),
      versions: vlist,
      current_version_detail: vlist.find((v) => v.is_current) ?? null,
      checks: pf.checks,
      check_summary: { errors: pf.errors.length, warnings: pf.warnings.length, ok: pf.errors.length === 0 },
      limits: CHAR_LIMITS,
      limits_note: LIMITS_NOTE,
      assets_catalog: assetsAll.map((a) => assetRow(a, today)),
      claims_catalog: claimsAll.filter((x) => !String(x.claim_key).startsWith("capacity.")).map((x) => {
        const cf = openConf.find((f) => (f.claim_ids as string[]).includes(x.id));
        const usable = x.verification === "verified" && !cf && x.valid_from <= today && (!x.valid_until || x.valid_until >= today);
        return { id: x.id, subject: x.subject, value: x.value, verification: x.verification, valid_until: x.valid_until, conflict_id: cf?.id ?? null, usable, note: cf ? `Mâu thuẫn: ${cf.subject}` : usable ? `Đã xác minh${x.valid_until ? `, đến ${vnDate(x.valid_until)}` : ""}` : x.verification === "verified" ? "Hết hiệu lực" : x.verification === "rejected" ? "Bị từ chối" : x.verification === "expired" ? "Hết hiệu lực" : "Chưa xác minh" };
      }),
      offers_catalog: offers.map((o) => {
        const now = ctx.now().getTime();
        const usable = o.status === "active" && new Date(o.start_at).getTime() <= now && new Date(o.end_at).getTime() > now;
        return { id: o.id, name: o.name, status: o.status, start_at: iso(o.start_at), end_at: iso(o.end_at), usable, note: usable ? `Đến ${vnDate(localDate(new Date(o.end_at), ctx.tenant.timezone))}` : o.status === "draft" ? "Đang soạn" : "Đã hết hạn" };
      }),
      usage: usage.map((u) => ({ ...u })),
      can: { edit_reason: editReason, submit_reason: submitReason, approve_reason: approveReason, reject_reason: rejectReason, variant_reason: editReason },
      four_eyes_note: "Người duyệt phải khác người tạo phiên bản; duyệt gắn với mã nội dung (content hash)."
    }, await ctx.meta());
  });

  // Tạo mẫu nháp v1 (từ ý tưởng brief, biến thể hoặc soạn mới). Không tự duyệt.
  app.post("/api/v1/creatives", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("creative.edit");
    return withIdempotency(req, reply, "POST /creatives", async () => {
      const b = z.object({
        name: z.string().trim().min(3, "Tên mẫu tối thiểu 3 ký tự").max(160),
        product_id: z.string().min(2),
        format: z.enum(["image", "video", "text"]),
        hook_tag: z.string().trim().max(60).optional(),
        message_tag: z.string().trim().max(60).optional(),
        platforms: z.array(z.enum(PLATFORMS)).min(1).max(3),
        ...zContent,
        asset_ids: z.array(z.string()).max(10).default([]),
        claim_ids: z.array(z.string()).max(20).default([]),
        offer_id: z.string().nullable().optional(),
        thumbnail_style: z.object({ kicker: z.string().max(40), title: z.string().max(80), sub: z.string().max(80), tone: z.enum(["blue", "navy", "orange", "purple", "green", "red", "gray"]) }).optional(),
        source: z.object({ brief_id: z.string().optional(), idea_key: z.string().optional(), copy_of: z.string().optional() }).optional()
      }).parse(req.body ?? {});
      const product = (await ctx.q<any>("SELECT id, name, brand_id FROM products WHERE id = $1", [b.product_id]))[0];
      if (!product) throw new DomainError("VALIDATION_FAILED", "Sản phẩm không tồn tại", { fieldErrors: { product_id: "Chọn sản phẩm hợp lệ" } });
      const brands = await ctx.scopedBrandIds();
      if (brands && !brands.includes(product.brand_id)) throw new DomainError("TENANT_FORBIDDEN", "Sản phẩm ngoài phạm vi thương hiệu của bạn");
      checkUrlInput(b.landing_url);
      await assertRefs(ctx, b);
      if (b.source?.copy_of) await loadCreative(ctx, b.source.copy_of);
      const id = newId("crv");
      const content: VersionContent = { headline: b.headline, body: b.body, cta: b.cta, landing_url: b.landing_url, ...(b.description ? { description: b.description } : {}) };
      const vin: VersionInput = { content, asset_ids: b.asset_ids, claim_ids: b.claim_ids, offer_id: b.offer_id ?? null };
      const ch = contentHash(vin);
      const style = b.thumbnail_style ?? { kicker: (b.hook_tag ?? product.name).toUpperCase().slice(0, 40), title: b.headline.slice(0, 80), sub: b.cta, tone: "blue" as const };
      const tags = [...b.platforms, ...(b.hook_tag ? [b.hook_tag.toLowerCase()] : [])];
      await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO creatives (id, tenant_id, product_id, brand_id, name, current_version, approved_version, status, format, hook_tag, message_tag, tags, thumbnail_style, metrics, created_by, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,1,NULL,'draft',$6,$7,$8,$9,$10,'{}'::jsonb,$11,$12,$12)`,
          [id, ctx.tenant.id, product.id, product.brand_id, b.name, b.format, b.hook_tag ?? null, b.message_tag ?? null, tags, JSON.stringify(style), ctx.user.id, ctx.nowIso()]
        );
        await q.query(
          "INSERT INTO creative_versions (id, tenant_id, creative_id, version_no, content, asset_ids, claim_ids, offer_id, content_hash, state, created_by, created_at) VALUES ($1,$2,$3,1,$4,$5,$6,$7,$8,'draft',$9,$10)",
          [`${id}_v1`, ctx.tenant.id, id, JSON.stringify(content), b.asset_ids, b.claim_ids, b.offer_id ?? null, ch, ctx.user.id, ctx.nowIso()]
        );
        await audit(q, ctx, { action: "creative.created", object_type: "creative", object_id: id, summary: `Tạo mẫu nháp "${b.name}" v1${b.source?.brief_id ? ` từ brief ${b.source.brief_id}` : b.source?.copy_of ? ` (biến thể của ${b.source.copy_of})` : ""}`, after_hash: ch });
        await outbox(q, ctx, "creative.created", id, { id, version_no: 1 });
      });
      return { status: 201, body: { data: { id, version_no: 1, state: "draft", content_hash: ch }, meta: await ctx.meta() } };
    }, { required: true });
  });

  // Sửa: luôn tạo phiên bản draft mới; phiên bản đã duyệt không bao giờ bị ghi đè
  app.patch("/api/v1/creatives/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("creative.edit");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `PATCH /creatives/${id}`, async () => {
      const b = z.object({
        version: z.number().int(),
        headline: zContent.headline.optional(),
        body: zContent.body.optional(),
        cta: zContent.cta.optional(),
        landing_url: zContent.landing_url.optional(),
        description: zContent.description,
        asset_ids: z.array(z.string()).max(10).optional(),
        claim_ids: z.array(z.string()).max(20).optional(),
        offer_id: z.string().nullable().optional(),
        change_note: z.string().max(200).optional()
      }).parse(req.body ?? {});
      const c = await loadCreative(ctx, id);
      if (c.status === "archived") throw new DomainError("CONFLICT", "Mẫu đã lưu trữ, không sửa được");
      if (c.version !== b.version) throw new DomainError("CONFLICT", "Mẫu vừa được người khác cập nhật. Tải lại trước khi sửa.");
      const latest = (await ctx.q<any>("SELECT * FROM creative_versions WHERE creative_id = $1 ORDER BY version_no DESC LIMIT 1", [id]))[0];
      const base = versionInput(latest);
      const content: VersionContent = {
        headline: b.headline ?? base.content.headline,
        body: b.body ?? base.content.body,
        cta: b.cta ?? base.content.cta,
        landing_url: b.landing_url ?? base.content.landing_url
      };
      const desc = b.description !== undefined ? b.description : base.content.description;
      if (desc) content.description = desc;
      const vin: VersionInput = { content, asset_ids: b.asset_ids ?? base.asset_ids, claim_ids: b.claim_ids ?? base.claim_ids, offer_id: b.offer_id !== undefined ? b.offer_id : base.offer_id };
      if (b.landing_url !== undefined) checkUrlInput(b.landing_url);
      await assertRefs(ctx, vin);
      const ch = contentHash(vin);
      if (ch === latest.content_hash) throw new DomainError("VALIDATION_FAILED", "Không có thay đổi nào so với phiên bản hiện tại");
      const no = latest.version_no + 1;
      await ctx.tx(async (q) => {
        const lock = (await q.query<any>("SELECT version, current_version FROM creatives WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (lock.version !== b.version) throw new DomainError("CONFLICT", "Mẫu vừa được người khác cập nhật. Tải lại trước khi sửa.");
        await q.query(
          "INSERT INTO creative_versions (id, tenant_id, creative_id, version_no, content, asset_ids, claim_ids, offer_id, content_hash, state, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'draft',$10,$11)",
          [`${id}_v${no}`, ctx.tenant.id, id, no, JSON.stringify(content), vin.asset_ids, vin.claim_ids, vin.offer_id, ch, ctx.user.id, ctx.nowIso()]
        );
        // Phiên bản đang chờ duyệt trước đó (nếu có) không còn là bản hiện hành: trả về nháp để không duyệt nhầm
        await q.query("UPDATE creative_versions SET state = 'draft' WHERE creative_id = $1 AND state = 'in_review' AND version_no < $2", [id, no]);
        await q.query("UPDATE creatives SET current_version = $2, status = 'draft', updated_at = $3, version = version + 1 WHERE id = $1", [id, no, ctx.nowIso()]);
        await audit(q, ctx, { action: "creative.version_created", object_type: "creative_version", object_id: `${id}_v${no}`, summary: `Tạo phiên bản nháp v${no}: ${changedFields(latest, { ...vin, content })[0]}${b.change_note ? ` (${b.change_note})` : ""}. Phiên bản đã duyệt giữ nguyên.`, before_hash: latest.content_hash, after_hash: ch });
      });
      return { status: 200, body: { data: { id, version_no: no, state: "draft", content_hash: ch, previous_version_no: latest.version_no, approved_version: c.approved_version, approval_carried_over: false }, meta: await ctx.meta() } };
    }, { required: true });
  });

  app.post("/api/v1/creatives/:id/submit", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("creative.edit");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /creatives/${id}/submit`, async () => {
      const b = z.object({ version_no: z.number().int().positive() }).parse(req.body ?? {});
      const c = await loadCreative(ctx, id);
      if (b.version_no !== c.current_version) throw new DomainError("CONFLICT", `Chỉ gửi duyệt phiên bản hiện hành v${c.current_version}`);
      const v = (await ctx.q<any>("SELECT * FROM creative_versions WHERE creative_id = $1 AND version_no = $2", [id, b.version_no]))[0];
      if (v.state !== "draft") throw new DomainError("CONFLICT", `Phiên bản đang ở trạng thái ${CREATIVE_STATUS_LABEL[v.state]}`);
      const pf = await preflightVersion(ctx, versionInput(v), c.tags);
      await ctx.tx(async (q) => {
        await q.query("UPDATE creative_versions SET state = 'in_review' WHERE id = $1 AND state = 'draft'", [v.id]);
        await q.query("UPDATE creatives SET status = 'in_review', updated_at = $2, version = version + 1 WHERE id = $1", [id, ctx.nowIso()]);
        await audit(q, ctx, { action: "creative.submitted", object_type: "creative_version", object_id: v.id, summary: `Gửi duyệt v${v.version_no} (${pf.errors.length} lỗi chặn, ${pf.warnings.length} cảnh báo)`, after_hash: v.content_hash });
      });
      return { status: 200, body: { data: { id, version_no: v.version_no, state: "in_review", content_hash: v.content_hash, blocking: pf.errors.map((e) => ({ key: e.key, label: e.label, detail: e.detail })), warnings: pf.warnings.map((e) => ({ key: e.key, label: e.label, detail: e.detail })) }, meta: await ctx.meta() } };
    }, { required: true });
  });

  app.post("/api/v1/creatives/:id/approve", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("creative.approve");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /creatives/${id}/approve`, async () => {
      const b = z.object({ version_no: z.number().int().positive(), content_hash: z.string().min(16).max(128) }).parse(req.body ?? {});
      const c = await loadCreative(ctx, id);
      const v = (await ctx.q<any>("SELECT * FROM creative_versions WHERE creative_id = $1 AND version_no = $2", [id, b.version_no]))[0];
      if (!v) throw new DomainError("NOT_FOUND");
      if (b.version_no !== c.current_version) throw new DomainError("APPROVAL_INVALID", `Chỉ duyệt phiên bản hiện hành v${c.current_version}`);
      if (v.content_hash !== b.content_hash) throw new DomainError("APPROVAL_INVALID", "Nội dung đã thay đổi so với bản bạn xem. Tải lại và duyệt đúng phiên bản.");
      if (v.state !== "in_review") throw new DomainError("CONFLICT", v.state === "approved" ? "Phiên bản đã được duyệt" : "Phiên bản chưa được gửi duyệt");
      if (v.created_by === ctx.user.id) throw new DomainError("SELF_APPROVAL_FORBIDDEN", "Người duyệt phải khác người tạo phiên bản");
      const pf = await preflightVersion(ctx, versionInput(v), c.tags);
      if (pf.errors.length) throw new DomainError("POLICY_REJECTED", `Chưa duyệt được: ${pf.errors.map((e) => `${e.label} (${e.detail})`).join("; ")}`, { details: { failed: pf.errors.map((e) => ({ key: e.key, group: e.group, label: e.label, detail: e.detail, refs: e.refs })) } });
      const approvalId = newId("apv");
      await ctx.tx(async (q) => {
        const upd = await q.query("UPDATE creative_versions SET state = 'approved', approval_hash = content_hash, approved_by = $2, approved_at = $3 WHERE id = $1 AND state = 'in_review' AND content_hash = $4 RETURNING id", [v.id, ctx.user.id, ctx.nowIso(), b.content_hash]);
        if (!upd.rows.length) throw new DomainError("CONFLICT", "Phiên bản vừa thay đổi, vui lòng tải lại");
        await q.query("UPDATE creatives SET status = 'approved', approved_version = $2, updated_at = $3, version = version + 1 WHERE id = $1", [id, v.version_no, ctx.nowIso()]);
        await q.query(
          "INSERT INTO approvals (id, tenant_id, proposal_type, proposal_id, payload_hash, actor_id, decision, reason, expires_at, revoked, created_at) VALUES ($1,$2,'creative_version',$3,$4,$5,'approve',NULL,$6,false,$7) ON CONFLICT DO NOTHING",
          [approvalId, ctx.tenant.id, v.id, v.content_hash, ctx.user.id, new Date(ctx.now().getTime() + 365 * 86_400_000).toISOString(), ctx.nowIso()]
        );
        await audit(q, ctx, { action: "creative.approved", object_type: "creative_version", object_id: v.id, summary: `Duyệt phiên bản ${v.version_no} (content hash ${String(v.content_hash).slice(0, 12)})`, after_hash: v.content_hash });
        await outbox(q, ctx, "creative.approved", id, { version_no: v.version_no, content_hash: v.content_hash });
      });
      return { status: 200, body: { data: { id, version_no: v.version_no, state: "approved", approval_hash: v.content_hash, warnings: pf.warnings.map((w) => ({ key: w.key, label: w.label, detail: w.detail })) }, meta: await ctx.meta() } };
    }, { required: true });
  });

  app.post("/api/v1/creatives/:id/reject", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("creative.approve");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /creatives/${id}/reject`, async () => {
      const b = z.object({ version_no: z.number().int().positive().optional(), reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500) }).parse(req.body ?? {});
      const c = await loadCreative(ctx, id);
      const no = b.version_no ?? c.current_version;
      const v = (await ctx.q<any>("SELECT * FROM creative_versions WHERE creative_id = $1 AND version_no = $2", [id, no]))[0];
      if (!v) throw new DomainError("NOT_FOUND");
      if (v.state !== "in_review") throw new DomainError("CONFLICT", "Chỉ từ chối phiên bản đang chờ duyệt");
      await ctx.tx(async (q) => {
        await q.query("UPDATE creative_versions SET state = 'rejected' WHERE id = $1", [v.id]);
        await q.query("UPDATE creatives SET status = 'rejected', updated_at = $2, version = version + 1 WHERE id = $1 AND current_version = $3", [id, ctx.nowIso(), no]);
        await q.query("INSERT INTO approvals (id, tenant_id, proposal_type, proposal_id, payload_hash, actor_id, decision, reason, expires_at, revoked, created_at) VALUES ($1,$2,'creative_version',$3,$4,$5,'reject',$6,$7,false,$8)", [newId("apv"), ctx.tenant.id, v.id, v.content_hash, ctx.user.id, b.reason, ctx.nowIso(), ctx.nowIso()]);
        await audit(q, ctx, { action: "creative.rejected", object_type: "creative_version", object_id: v.id, summary: `Từ chối phiên bản ${no}: ${b.reason}` });
      });
      return { status: 200, body: { data: { id, version_no: no, state: "rejected" }, meta: await ctx.meta() } };
    }, { required: true });
  });

  // ---------- Brief ----------
  app.get("/api/v1/creative-briefs", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("creative.read");
    const rows = await ctx.q<any>("SELECT b.*, p.name AS product_name, u.name AS created_by_name, o.name AS offer_name FROM creative_briefs b LEFT JOIN products p ON p.id = b.product_id AND p.tenant_id = b.tenant_id LEFT JOIN users u ON u.id = b.created_by LEFT JOIN offers o ON o.id = b.offer_id AND o.tenant_id = b.tenant_id ORDER BY b.created_at DESC, b.id");
    const claimIds = [...new Set(rows.flatMap((r) => r.evidence_claim_ids ?? []))];
    const claims = claimIds.length ? await ctx.q<any>("SELECT id, subject, value FROM knowledge_claims WHERE id = ANY($1)", [claimIds]) : [];
    const items = rows.map((r) => {
      const raw = r.ideas;
      const ideas = Array.isArray(raw) ? raw : raw?.ideas ?? [];
      return {
        id: r.id,
        product_id: r.product_id,
        product_name: r.product_name,
        audience: r.audience,
        objective: r.objective,
        pain_point: r.pain_point,
        offer_id: r.offer_id,
        offer_name: r.offer_name,
        placement: r.placement,
        format: r.format,
        evidence: (r.evidence_claim_ids ?? []).map((cid: string) => claims.find((c) => c.id === cid) ?? { id: cid, subject: cid, value: "" }),
        ideas: ideas.map((i: any, k: number) => ({ key: i.key ?? `idea_${k + 1}`, angle: i.angle ?? "", hook: i.hook ?? "", headline: i.headline ?? i.hook ?? "", body: i.body ?? "", cta: i.cta ?? "Đăng ký tư vấn", script: i.script ?? [], claim_ids: i.claim_ids ?? r.evidence_claim_ids ?? [], offer_id: i.offer_id ?? null, needs_verification: i.needs_verification ?? [] })),
        excluded: Array.isArray(raw) ? [] : raw?.excluded ?? [],
        warnings: Array.isArray(raw) ? [] : raw?.warnings ?? [],
        created_by_name: r.created_by_name,
        created_at: iso(r.created_at)
      };
    });
    return sendOk(reply, { items, can_create: ctx.has("creative.edit") }, await ctx.meta());
  });

  app.post("/api/v1/creative-briefs", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("creative.edit");
    return withIdempotency(req, reply, "POST /creative-briefs", async () => {
      const b = z.object({
        product_id: z.string().min(2),
        objective: z.string().trim().min(2, "Chọn mục tiêu nội dung").max(120),
        audience: z.string().trim().min(2, "Nhập đối tượng").max(200),
        pain_point: z.string().trim().max(200).optional(),
        offer_id: z.string().nullable().optional(),
        placement: z.string().trim().max(120).optional(),
        format: z.string().trim().max(120).optional()
      }).parse(req.body ?? {});
      const product = (await ctx.q<any>("SELECT id, name, brand_id FROM products WHERE id = $1", [b.product_id]))[0];
      if (!product) throw new DomainError("VALIDATION_FAILED", "Sản phẩm không tồn tại", { fieldErrors: { product_id: "Chọn sản phẩm hợp lệ" } });
      const claims = await ctx.q<any>("SELECT id, subject, claim_key, value, verification, valid_from::text AS valid_from, valid_until::text AS valid_until, product_id FROM knowledge_claims WHERE product_id = $1", [product.id]);
      const conf = await ctx.q<any>("SELECT claim_ids FROM knowledge_conflicts WHERE state <> 'resolved'");
      const inConflict = new Set(conf.flatMap((c) => c.claim_ids as string[]));
      const offer = b.offer_id ? (await ctx.q<any>("SELECT id, name, status, start_at, end_at, claim_ids FROM offers WHERE id = $1 AND product_id = $2", [b.offer_id, product.id]))[0] : null;
      if (b.offer_id && !offer) throw new DomainError("VALIDATION_FAILED", "Ưu đãi không thuộc sản phẩm", { fieldErrors: { offer_id: "Chọn ưu đãi của sản phẩm" } });
      const result = generateBrief({
        product: { id: product.id, name: product.name },
        objective: b.objective,
        audience: b.audience,
        pain_point: b.pain_point ?? null,
        offer: offer ? { id: offer.id, name: offer.name, status: offer.status, start_at: iso(offer.start_at)!, end_at: iso(offer.end_at)!, claim_ids: offer.claim_ids ?? [] } : null,
        claims: claims.map((c): BriefClaim => ({ ...c, in_open_conflict: inConflict.has(c.id) })),
        today: localDate(ctx.now(), ctx.tenant.timezone),
        now_iso: ctx.nowIso(),
        format: b.format ?? null,
        placement: b.placement ?? null
      });
      const id = newId("brf");
      await ctx.tx(async (q) => {
        await q.query(
          "INSERT INTO creative_briefs (id, tenant_id, product_id, audience, objective, pain_point, offer_id, evidence_claim_ids, placement, format, ideas, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
          [id, ctx.tenant.id, product.id, b.audience, b.objective, b.pain_point ?? null, result.offer_used, result.used_claim_ids, b.placement ?? null, b.format ?? null, JSON.stringify({ ideas: result.ideas, excluded: result.excluded, warnings: result.warnings, model_id: result.model_id, prompt_version: result.prompt_version }), ctx.user.id, ctx.nowIso()]
        );
        await audit(q, ctx, { action: "creative_brief.created", object_type: "creative_brief", object_id: id, summary: `Tạo brief ${result.ideas.length} ý tưởng từ ${result.used_claim_ids.length} claim đã xác minh (${result.model_id})` });
      });
      return { status: 201, body: { data: { id, product_id: product.id, product_name: product.name, ideas: result.ideas, used_claim_ids: result.used_claim_ids, excluded: result.excluded, warnings: result.warnings, offer_used: result.offer_used, model_id: result.model_id, mode_label: "Trợ lý chế độ demo" }, meta: await ctx.meta() } };
    }, { required: true });
  });

  // ---------- Tài sản ----------
  app.get("/api/v1/assets", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("creative.read");
    const today = localDate(ctx.now(), ctx.tenant.timezone);
    const rows = await ctx.q<any>("SELECT * FROM assets ORDER BY created_at DESC, id");
    return sendOk(reply, { items: rows.map((a) => assetRow(a, today)), mime_allowlist: Object.keys(ASSET_MIME_ALLOWLIST), max_bytes: MAX_ASSET_BYTES }, await ctx.meta());
  });

  app.post("/api/v1/assets", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("creative.edit");
    return withIdempotency(req, reply, "POST /assets", async () => {
      const b = z.object({
        name: z.string().trim().min(3).max(120).regex(/^[\p{L}\p{N} ._()-]+$/u, "Tên file chỉ gồm chữ, số, khoảng trắng và . _ ( ) -"),
        mime: z.string().max(80),
        data_base64: z.string().min(8).max(Math.ceil((MAX_ASSET_BYTES * 4) / 3) + 8, `File vượt giới hạn ${MAX_ASSET_BYTES / 1_000_000} MB của bản demo`),
        license_scope: z.string().trim().min(3, "Nhập phạm vi quyền sử dụng").max(160),
        owner: z.string().trim().min(2, "Nhập chủ sở hữu").max(120),
        expires_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional()
      }).parse(req.body ?? {});
      if (!ASSET_MIME_ALLOWLIST[b.mime]) throw new DomainError("VALIDATION_FAILED", `Loại file ${b.mime} không được phép. Chỉ nhận ${Object.values(ASSET_MIME_ALLOWLIST).join(", ")}.`, { fieldErrors: { mime: "Loại file không được phép" } });
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b.data_base64)) throw new DomainError("VALIDATION_FAILED", "Dữ liệu file không đúng base64", { fieldErrors: { data_base64: "Không đọc được file" } });
      const buf = Buffer.from(b.data_base64, "base64");
      if (buf.length > MAX_ASSET_BYTES) throw new DomainError("VALIDATION_FAILED", `File ${buf.length} byte vượt giới hạn ${MAX_ASSET_BYTES} byte của bản demo`, { fieldErrors: { data_base64: "File quá lớn" } });
      if (!detectSignature(buf, b.mime)) throw new DomainError("VALIDATION_FAILED", "Nội dung file không khớp định dạng khai báo, đã chặn trước khi lưu", { fieldErrors: { mime: "Chữ ký file không khớp" } });
      const checksum = createHash("sha256").update(buf).digest("hex");
      const dup = (await ctx.q<any>("SELECT * FROM assets WHERE checksum = $1", [checksum]))[0];
      const today = localDate(ctx.now(), ctx.tenant.timezone);
      if (dup) return { status: 200, body: { data: { ...assetRow(dup, today), duplicate: true, scan_history: [dup.scan_state], approved: false }, meta: await ctx.meta() } };
      let width: number | null = null;
      let height: number | null = null;
      if (b.mime === "image/png") {
        width = buf.readUInt32BE(16);
        height = buf.readUInt32BE(20);
      }
      const id = newId("ast");
      const key = `${ctx.tenant.id}/assets/${id}`;
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO storage_objects (key, tenant_id, mime, content, created_at) VALUES ($1,$2,$3,$4,$5)", [key, ctx.tenant.id, b.mime, buf, ctx.nowIso()]);
        await q.query("INSERT INTO assets (id, tenant_id, name, storage_key, mime, width, height, duration_s, checksum, license_scope, owner, expires_at, scan_state, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,$8,$9,$10,$11,'pending',$12)", [id, ctx.tenant.id, b.name, key, b.mime, width, height, checksum, b.license_scope, b.owner, b.expires_at ?? null, ctx.nowIso()]);
        await audit(q, ctx, { action: "asset.uploaded", object_type: "asset", object_id: id, summary: `Tải tài sản "${b.name}" (${b.mime}, ${buf.length} byte), chờ quét`, after_hash: checksum });
      });
      // Quét trước khi cho xem trước; upload không tự duyệt mẫu nào
      const scan = scanBytes(buf, b.mime);
      await ctx.tx(async (q) => {
        await q.query("UPDATE assets SET scan_state = $2 WHERE id = $1 AND scan_state = 'pending'", [id, scan.state]);
        await audit(q, ctx, { action: "asset.scanned", object_type: "asset", object_id: id, summary: `Kết quả quét: ${scan.state === "clean" ? "sạch" : "từ chối"} (${scan.reason})` });
      });
      const row = (await ctx.q<any>("SELECT * FROM assets WHERE id = $1", [id]))[0];
      return { status: 201, body: { data: { ...assetRow(row, today), duplicate: false, scan_history: ["pending", scan.state], scan_reason: scan.reason, approved: false, note: "Tài sản mới không tự được duyệt. Gắn vào mẫu và duyệt phiên bản trước khi dùng." }, meta: await ctx.meta() } };
    }, { required: true });
  });

  app.get("/api/v1/assets/:id/content", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("creative.read");
    const { id } = req.params as { id: string };
    const a = (await ctx.q<any>("SELECT id, name, mime, storage_key, scan_state FROM assets WHERE id = $1", [id]))[0];
    if (!a) throw new DomainError("NOT_FOUND");
    if (a.scan_state !== "clean") throw new DomainError("CONFLICT", "Tài sản chưa quét xong hoặc bị từ chối, không cho xem trước");
    const obj = (await ctx.q<any>("SELECT mime, content FROM storage_objects WHERE key = $1", [a.storage_key]))[0];
    if (!obj) throw new DomainError("NOT_FOUND", "Tài sản minh hoạ không có file gốc");
    reply.header("content-type", obj.mime).header("x-content-type-options", "nosniff").header("content-disposition", `inline; filename="${encodeURIComponent(a.name)}"`);
    return reply.send(Buffer.from(obj.content));
  });
}
