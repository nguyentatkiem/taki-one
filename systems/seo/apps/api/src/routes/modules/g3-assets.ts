/**
 * S17 Thư viện hình ảnh và media (/assets).
 * Upload JSON base64: tối đa 5MB, chỉ PNG/JPEG/WEBP/GIF, kiểm tra magic bytes (khai báo khác nội dung → từ chối,
 * ghi lại scan_status rejected), checksum sha256, lưu theo thư mục tenant. Quyền sử dụng sửa với expected_version;
 * thiếu license là blocker khi xuất bản (T050). Alt rỗng hợp lệ cho ảnh trang trí (T051).
 * Tải về qua URL ký HMAC có hạn; hết hạn → 403, tạo lại theo quyền hiện tại (T005); URL tenant khác không dùng được.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { DomainError } from "@taki/contracts";
import { newId } from "@taki/domain";
import { hmac, safeEqual } from "@taki/domain/hash";
import { createHash } from "node:crypto";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import { loadContent, loadRevision, requireAny, todayIn, userNames } from "./g3-shared";

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const ALLOWED = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" } as const;
type AllowedMime = keyof typeof ALLOWED;
const SIGNED_TTL_SECONDS = 600;

/** Nhận dạng định dạng theo magic bytes (không tin phần mở rộng hay mime khai báo). */
export function sniffImage(buf: Buffer): AllowedMime | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 6 && (buf.subarray(0, 6).toString("latin1") === "GIF87a" || buf.subarray(0, 6).toString("latin1") === "GIF89a")) return "image/gif";
  if (buf.length >= 12 && buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

export function imageSize(buf: Buffer, mime: AllowedMime): { width: number | null; height: number | null } {
  try {
    if (mime === "image/png" && buf.length >= 24) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (mime === "image/gif" && buf.length >= 10) return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    if (mime === "image/jpeg") {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const m = buf[i + 1];
        if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
        i += 2 + buf.readUInt16BE(i + 2);
      }
    }
    if (mime === "image/webp" && buf.length >= 30) {
      const kind = buf.subarray(12, 16).toString("latin1");
      if (kind === "VP8 ") return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      if (kind === "VP8L") {
        const b0 = buf[21], b1 = buf[22], b2 = buf[23], b3 = buf[24];
        return { width: 1 + (((b1 & 0x3f) << 8) | b0), height: 1 + (((b3 & 0xf) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)) };
      }
      if (kind === "VP8X") return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    }
  } catch {
    /* kích thước không đọc được: để null */
  }
  return { width: null, height: null };
}

/** Quyền sử dụng do server suy ra; client không tự đặt "cleared" khi thiếu license. */
export function deriveRights(a: { license_type: string; license_ref: string | null; license_expires: string | null; restricted?: boolean }, today: string): { status: "cleared" | "pending" | "restricted" | "expired"; reason: string | null } {
  if (a.restricted) return { status: "restricted", reason: "Đánh dấu hạn chế sử dụng" };
  if (a.license_expires && a.license_expires < today) return { status: "expired", reason: `License hết hạn ${a.license_expires}` };
  if (a.license_type === "unknown") return { status: "pending", reason: "Chưa rõ license: không đưa vào lệnh xuất bản" };
  if (["licensed", "stock"].includes(a.license_type) && !a.license_ref?.trim()) return { status: "pending", reason: "Thiếu số hợp đồng/mã license" };
  return { status: "cleared", reason: null };
}

function signFor(secret: string, tenantId: string, assetId: string, exp: number): string {
  return hmac(secret, `${tenantId}:${assetId}:${exp}`);
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c] ?? c);
}

function placeholderSvg(name: string, w: number | null, h: number | null): string {
  const W = 800;
  const H = Math.max(120, Math.round(W * ((h ?? 450) / (w ?? 800))));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#EAF2FB"/><rect x="24" y="24" width="${W - 48}" height="${H - 48}" rx="12" fill="none" stroke="#9DBFE3" stroke-dasharray="8 8"/><text x="${W / 2}" y="${H / 2 - 8}" font-family="Arial, sans-serif" font-size="24" fill="#032D60" text-anchor="middle">${escapeXml(name)}</text><text x="${W / 2}" y="${H / 2 + 26}" font-family="Arial, sans-serif" font-size="16" fill="#5A6B85" text-anchor="middle">Ảnh minh hoạ (không có tệp gốc)</text></svg>`;
}

async function assetInProject(ctx: Ctx, id: string) {
  const a = (await ctx.q<any>("SELECT * FROM assets WHERE id = $1 AND project_id = $2", [id, ctx.requireProject().id]))[0];
  if (!a) throw new DomainError("NOT_FOUND");
  return a;
}

function assetOut(a: any, today: string, extra: Record<string, unknown> = {}) {
  const expiredNow = a.license_expires && String(a.license_expires).slice(0, 10) < today;
  const problem = a.scan_status !== "clean" ? `Quét tệp: ${a.scan_status}` : a.rights_status !== "cleared" ? (a.rights_status === "pending" ? "Thiếu license" : a.rights_status === "expired" ? "License hết hạn" : "Hạn chế sử dụng") : expiredNow ? "License hết hạn" : null;
  return { ...a, license_expires: a.license_expires ? String(a.license_expires).slice(0, 10) : null, created_at: iso(a.created_at), updated_at: iso(a.updated_at), problem, publishable: problem === null, ...extra };
}

export async function registerAssets(app: FastifyInstance) {
  app.get("/api/v1/assets", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("asset.read");
    const p = ctx.requireProject();
    const qs = req.query as { site_id?: string; rights?: string; q?: string; usage?: string };
    if (qs.site_id) await ctx.site(qs.site_id);
    const list = await ctx.q<any>(
      `SELECT a.*, (SELECT count(*)::int FROM asset_usages u WHERE u.asset_id = a.id) AS usage_count, (SELECT count(*)::int FROM asset_variants v WHERE v.asset_id = a.id) AS variant_count
       FROM assets a WHERE a.project_id = $1 AND ($2::text IS NULL OR a.site_id = $2) AND ($3::text IS NULL OR a.rights_status = $3) AND ($4::text IS NULL OR a.filename ILIKE '%' || $4 || '%' OR coalesce(a.alt_text,'') ILIKE '%' || $4 || '%')
       ORDER BY a.updated_at DESC, a.id`,
      [p.id, qs.site_id || null, qs.rights || null, qs.q?.trim() || null]
    );
    const today = todayIn(ctx);
    const names = await userNames(ctx, list.map((a: any) => a.uploaded_by));
    let items = list.map((a: any) => assetOut(a, today, { uploaded_by_name: names.get(a.uploaded_by) ?? a.uploaded_by }));
    if (qs.usage === "used") items = items.filter((a: any) => a.usage_count > 0);
    if (qs.usage === "unused") items = items.filter((a: any) => a.usage_count === 0);
    if (qs.usage === "problem") items = items.filter((a: any) => a.problem);
    const all = list.map((a: any) => assetOut(a, today));
    return sendOk(reply, {
      items,
      summary: { total: all.length, bytes: all.reduce((s: number, a: any) => s + Number(a.bytes), 0), problems: all.filter((a: any) => a.problem).length, missing_alt: all.filter((a: any) => !a.decorative && (a.alt_text === null || !String(a.alt_text).trim())).length, by_rights: Object.fromEntries(["cleared", "pending", "restricted", "expired"].map((s) => [s, all.filter((a: any) => a.rights_status === s).length])) },
      limits: { max_bytes: MAX_UPLOAD_BYTES, mime_types: Object.keys(ALLOWED) }
    }, ctx.meta({ warnings: ["Ảnh thiếu quyền hoặc hết hạn license không được đưa vào lệnh xuất bản (preflight chặn)"] }));
  });

  app.get("/api/v1/assets/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("asset.read");
    const a = await assetInProject(ctx, (req.params as { id: string }).id);
    const usages = await ctx.q<any>("SELECT u.id, u.content_id, u.revision_id, u.block_id, c.title, c.state, c.current_revision_id FROM asset_usages u JOIN content_items c ON c.id = u.content_id WHERE u.asset_id = $1 ORDER BY c.title", [a.id]);
    const variants = await ctx.q("SELECT id, label, width, height, format, bytes FROM asset_variants WHERE asset_id = $1 ORDER BY width DESC", [a.id]);
    const audit = await ctx.q<any>("SELECT id, actor_name, action, summary, occurred_at FROM audit_events WHERE object_type = 'asset' AND object_id = $1 ORDER BY occurred_at DESC LIMIT 20", [a.id]);
    const names = await userNames(ctx, [a.uploaded_by]);
    const today = todayIn(ctx);
    const contents = await ctx.q("SELECT id, title, state FROM content_items WHERE project_id = $1 AND state NOT IN ('archived','published_verified','monitoring','publishing','scheduled') ORDER BY title", [ctx.requireProject().id]);
    return sendOk(reply, {
      asset: assetOut(a, today, { uploaded_by_name: names.get(a.uploaded_by) ?? a.uploaded_by }),
      rights_check: deriveRights({ license_type: a.license_type, license_ref: a.license_ref, license_expires: a.license_expires ? String(a.license_expires).slice(0, 10) : null, restricted: a.rights_status === "restricted" }, today),
      usages: usages.map((u: any) => ({ ...u, outdated_revision: Boolean(u.revision_id && u.revision_id !== u.current_revision_id) })),
      variants,
      audit: audit.map((x: any) => ({ ...x, occurred_at: iso(x.occurred_at) })),
      attachable_contents: contents,
      can: { manage: ctx.has("asset.manage"), attach: ctx.has("asset.manage") || ctx.has("content.edit") }
    }, ctx.meta());
  });

  app.post("/api/v1/assets/uploads", { bodyLimit: 7_500_000 }, async (req, reply) =>
    withIdempotency(req, reply, "POST /assets/uploads", async () => {
      const ctx = req.ctx;
      ctx.require("asset.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({
        filename: z.string().trim().min(1).max(200),
        mime_type: z.string().min(3).max(80),
        data_base64: z.string().min(4).max(7_200_000),
        site_id: z.string().min(1).optional(),
        alt_text: z.string().trim().max(250).optional(),
        decorative: z.boolean().optional(),
        caption: z.string().trim().max(300).optional(),
        creator: z.string().trim().max(200).optional(),
        license_type: z.enum(["owned", "licensed", "stock", "user_generated", "unknown"]).optional(),
        license_ref: z.string().trim().max(200).optional(),
        license_expires: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
      }).parse(req.body ?? {});
      const site = body.site_id ? await ctx.site(body.site_id) : await ctx.pickSite(null);
      if (!(body.mime_type in ALLOWED)) throw new DomainError("VALIDATION_FAILED", "Chỉ nhận ảnh PNG, JPEG, WEBP hoặc GIF", { fieldErrors: { mime_type: "Định dạng không được phép" } });
      const b64 = body.data_base64.replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new DomainError("VALIDATION_FAILED", "Dữ liệu base64 không hợp lệ", { fieldErrors: { data_base64: "Không phải base64" } });
      const buf = Buffer.from(b64, "base64");
      if (!buf.length) throw new DomainError("VALIDATION_FAILED", "Tệp rỗng", { fieldErrors: { data_base64: "Tệp rỗng" } });
      if (buf.length > MAX_UPLOAD_BYTES) throw new DomainError("VALIDATION_FAILED", `Tệp ${(buf.length / 1048576).toFixed(1)}MB vượt giới hạn 5MB`, { fieldErrors: { data_base64: "Quá 5MB" } });
      const declared = body.mime_type as AllowedMime;
      const detected = sniffImage(buf);
      const checksum = `sha256:${createHash("sha256").update(buf).digest("hex")}`;
      const filename = body.filename.replace(/[/\\]/g, "_").replace(/[\u0000-\u001f]/g, "");
      const id = newId("ast");
      const now = ctx.nowIso();
      if (detected !== declared) {
        // Ghi nhận lần tải bị từ chối (không lưu tệp) để kiểm toán, rồi trả lỗi
        await ctx.tx(async (q) => {
          await q.query(
            "INSERT INTO assets (id, tenant_id, project_id, site_id, filename, mime_type, bytes, checksum, storage_ref, license_type, rights_status, scan_status, uploaded_by, version, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'rejected://khong-luu','unknown','restricted','rejected',$9,1,$10,$10)",
            [id, ctx.tenant.id, p.id, site.id, filename, declared, buf.length, checksum, ctx.user.id, now]
          );
          await ctx.audit(q, { action: "asset.upload_rejected", object_type: "asset", object_id: id, summary: `Từ chối "${filename}": khai báo ${declared} nhưng nội dung ${detected ?? "không phải ảnh được phép"}`, after: { checksum } });
        });
        throw new DomainError("VALIDATION_FAILED", `Nội dung tệp không khớp định dạng khai báo (${declared}); magic bytes: ${detected ?? "không nhận dạng được"}. Tệp không được lưu.`, { fieldErrors: { data_base64: "Sai định dạng" }, context: { asset_id: id, scan_status: "rejected" } });
      }
      const ext = ALLOWED[declared];
      const dir = join(ctx.config.objectStoreDir, ctx.tenant.id, "assets");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `${id}.${ext}`), buf);
      const dims = imageSize(buf, declared);
      const today = todayIn(ctx, site.timezone);
      const lic = { license_type: body.license_type ?? "unknown", license_ref: body.license_ref ?? null, license_expires: body.license_expires ?? null };
      const rights = deriveRights(lic, today);
      const decorative = body.decorative ?? false;
      const alt = decorative ? "" : body.alt_text ?? null;
      const dup = await ctx.q<{ id: string; filename: string }>("SELECT id, filename FROM assets WHERE project_id = $1 AND checksum = $2 AND scan_status = 'clean' LIMIT 1", [p.id, checksum]);
      await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO assets (id, tenant_id, project_id, site_id, filename, mime_type, bytes, width, height, checksum, storage_ref, alt_text, caption, license_type, license_ref, license_expires, rights_status, scan_status, uploaded_by, creator, decorative, version, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'clean',$18,$19,$20,1,$21,$21)`,
          [id, ctx.tenant.id, p.id, site.id, filename, declared, buf.length, dims.width, dims.height, checksum, `obj://${ctx.tenant.id}/assets/${id}.${ext}`, alt, body.caption ?? null, lic.license_type, lic.license_ref, lic.license_expires, rights.status, ctx.user.id, body.creator ?? null, decorative, now]
        );
        await ctx.audit(q, { action: "asset.upload", object_type: "asset", object_id: id, summary: `Tải lên "${filename}" (${declared}, ${buf.length} byte), quyền: ${rights.status}`, after: { checksum, rights_status: rights.status } });
      });
      const a = await assetInProject(ctx, id);
      return { status: 201, body: { data: { asset: assetOut(a, today), rights_reason: rights.reason, duplicate_of: dup[0] ?? null }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  app.patch("/api/v1/assets/:id/rights", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /assets/:id/rights", async () => {
      const ctx = req.ctx;
      ctx.require("asset.manage");
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({ expected_version: z.number().int().min(1), license_type: z.enum(["owned", "licensed", "stock", "user_generated", "unknown"]), license_ref: z.string().trim().max(200).nullable().optional(), license_expires: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), creator: z.string().trim().max(200).nullable().optional(), restricted: z.boolean().optional() }).parse(req.body ?? {});
      const a = await assetInProject(ctx, id);
      if (a.scan_status !== "clean") throw new DomainError("CONFLICT", "Tệp chưa qua quét an toàn: không cập nhật quyền");
      const today = todayIn(ctx);
      const lic = { license_type: body.license_type, license_ref: body.license_ref ?? null, license_expires: body.license_expires ?? null, restricted: body.restricted };
      const rights = deriveRights(lic, today);
      const out = await ctx.tx(async (q) => {
        const cur = (await q.query<{ version: number; rights_status: string }>("SELECT version, rights_status FROM assets WHERE id = $1 FOR UPDATE", [id])).rows[0];
        assertVersion(cur.version, body.expected_version, "Ảnh");
        await q.query("UPDATE assets SET license_type = $2, license_ref = $3, license_expires = $4, rights_status = $5, creator = coalesce($6, creator), version = version + 1, updated_at = $7 WHERE id = $1", [id, lic.license_type, lic.license_ref, lic.license_expires, rights.status, body.creator === undefined ? null : body.creator, ctx.nowIso()]);
        await ctx.audit(q, { action: "asset.rights_update", object_type: "asset", object_id: id, summary: `Quyền sử dụng: ${cur.rights_status} → ${rights.status} (${lic.license_type}${lic.license_ref ? `, ${lic.license_ref}` : ""}${lic.license_expires ? `, hạn ${lic.license_expires}` : ""})`, before: { rights_status: cur.rights_status }, after: { rights_status: rights.status } });
        return { id, rights_status: rights.status, reason: rights.reason, version: cur.version + 1 };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.patch("/api/v1/assets/:id/alt", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /assets/:id/alt", async () => {
      const ctx = req.ctx;
      ctx.require("asset.manage");
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({ expected_version: z.number().int().min(1), alt_text: z.string().trim().max(250), decorative: z.boolean(), caption: z.string().trim().max(300).nullable().optional() }).parse(req.body ?? {});
      await assetInProject(ctx, id);
      if (!body.decorative && !body.alt_text) throw new DomainError("VALIDATION_FAILED", "Ảnh có nội dung cần mô tả alt; ảnh trang trí thì đánh dấu trang trí (alt rỗng hợp lệ)", { fieldErrors: { alt_text: "Bắt buộc với ảnh không trang trí" } });
      const words = body.alt_text.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
      const counts = new Map<string, number>();
      for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
      const stuffed = [...counts.entries()].filter(([, n]) => n >= 3).map(([w]) => w);
      if (stuffed.length) throw new DomainError("VALIDATION_FAILED", `Alt lặp từ "${stuffed.join(", ")}": mô tả ảnh theo ngữ cảnh, không nhồi từ khoá`, { fieldErrors: { alt_text: "Nghi nhồi từ khoá" } });
      const out = await ctx.tx(async (q) => {
        const cur = (await q.query<{ version: number }>("SELECT version FROM assets WHERE id = $1 FOR UPDATE", [id])).rows[0];
        assertVersion(cur.version, body.expected_version, "Ảnh");
        await q.query("UPDATE assets SET alt_text = $2, decorative = $3, caption = CASE WHEN $4::boolean THEN $5 ELSE caption END, version = version + 1, updated_at = $6 WHERE id = $1", [id, body.decorative ? "" : body.alt_text, body.decorative, body.caption !== undefined, body.caption ?? null, ctx.nowIso()]);
        await ctx.audit(q, { action: "asset.alt_update", object_type: "asset", object_id: id, summary: body.decorative ? "Đánh dấu ảnh trang trí (alt rỗng)" : `Alt: ${body.alt_text}` });
        return { id, version: cur.version + 1 };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/assets/:id/usages", async (req, reply) =>
    withIdempotency(req, reply, "POST /assets/:id/usages", async () => {
      const ctx = req.ctx;
      requireAny(ctx, "asset.manage", "content.edit");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({ content_id: z.string().min(1), block_id: z.string().min(1).max(40).optional() }).parse(req.body ?? {});
      const a = await assetInProject(ctx, id);
      if (a.scan_status !== "clean") throw new DomainError("CONFLICT", "Tệp bị từ chối khi quét: không gắn vào bài");
      const out = await ctx.tx(async (q) => {
        const item = await loadContent(q, p.id, body.content_id);
        const rev = await loadRevision(q, item.id, item.current_revision_id);
        if (body.block_id && !rev?.body.blocks.some((b) => b.id === body.block_id)) throw new DomainError("VALIDATION_FAILED", `Bài không có block ${body.block_id}`, { fieldErrors: { block_id: "Không tồn tại" } });
        const ex = (await q.query("SELECT id FROM asset_usages WHERE asset_id = $1 AND content_id = $2 AND block_id IS NOT DISTINCT FROM $3", [id, item.id, body.block_id ?? null])).rows[0];
        if (ex) throw new DomainError("CONFLICT", "Ảnh đã gắn vào vị trí này");
        const uid = newId("au");
        await q.query("INSERT INTO asset_usages (id, tenant_id, asset_id, content_id, revision_id, block_id) VALUES ($1,$2,$3,$4,$5,$6)", [uid, ctx.tenant.id, id, item.id, item.current_revision_id, body.block_id ?? null]);
        await ctx.audit(q, { action: "asset.attach", object_type: "asset", object_id: id, summary: `Gắn vào "${item.title}"${body.block_id ? ` (block ${body.block_id})` : ""}${a.rights_status !== "cleared" ? `; quyền ${a.rights_status}: preflight sẽ chặn xuất bản` : ""}` });
        return { id: uid, warning: a.rights_status !== "cleared" ? "Ảnh chưa đủ quyền sử dụng: bài sẽ bị chặn khi xuất bản cho tới khi cập nhật license" : null };
      });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.delete("/api/v1/asset-usages/:id", async (req, reply) =>
    withIdempotency(req, reply, "DELETE /asset-usages/:id", async () => {
      const ctx = req.ctx;
      requireAny(ctx, "asset.manage", "content.edit");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const out = await ctx.tx(async (q) => {
        const u = (await q.query<{ id: string; asset_id: string; content_id: string; block_id: string | null }>("SELECT u.id, u.asset_id, u.content_id, u.block_id FROM asset_usages u JOIN content_items c ON c.id = u.content_id WHERE u.id = $1 AND c.project_id = $2", [id, p.id])).rows[0];
        if (!u) throw new DomainError("NOT_FOUND");
        await q.query("DELETE FROM asset_usages WHERE id = $1", [id]);
        await ctx.audit(q, { action: "asset.detach", object_type: "asset", object_id: u.asset_id, summary: `Gỡ ảnh khỏi nội dung ${u.content_id}${u.block_id ? ` (block ${u.block_id})` : ""}` });
        return { id, removed: true };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  /** URL tải tạm: ký HMAC theo tenant + asset + hạn; tạo theo quyền hiện tại mỗi lần gọi. */
  app.get("/api/v1/assets/:id/signed-url", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("asset.read");
    const a = await assetInProject(ctx, (req.params as { id: string }).id);
    if (a.scan_status !== "clean") throw new DomainError("CONFLICT", "Tệp bị từ chối khi quét: không cấp liên kết tải");
    const exp = Math.floor(ctx.now().getTime() / 1000) + SIGNED_TTL_SECONDS;
    const sig = signFor(ctx.config.signedUrlSecret, ctx.tenant.id, a.id, exp);
    return sendOk(reply, { url: `/api/v1/assets/${a.id}/raw?exp=${exp}&sig=${sig}`, expires_at: new Date(exp * 1000).toISOString(), ttl_seconds: SIGNED_TTL_SECONDS }, ctx.meta());
  });

  app.get("/api/v1/assets/:id/raw", async (req, reply) => {
    const ctx = req.ctx;
    const id = (req.params as { id: string }).id;
    const qs = req.query as { exp?: string; sig?: string };
    const exp = Number(qs.exp);
    if (!qs.sig || !Number.isInteger(exp)) throw new DomainError("FORBIDDEN_SCOPE", "Thiếu chữ ký liên kết tải");
    // Chữ ký gắn tenant hiện tại: liên kết của tenant khác không khớp → 403 (không tra cứu asset)
    if (!safeEqual(qs.sig, signFor(ctx.config.signedUrlSecret, ctx.tenant.id, id, exp))) throw new DomainError("FORBIDDEN_SCOPE", "Chữ ký liên kết không hợp lệ cho phạm vi hiện tại");
    if (ctx.now().getTime() > exp * 1000) throw new DomainError("FORBIDDEN_SCOPE", "Liên kết tải đã hết hạn; tạo liên kết mới theo quyền hiện tại", { context: { expired: true } });
    ctx.require("asset.read");
    const a = await assetInProject(ctx, id);
    if (a.scan_status !== "clean") throw new DomainError("FORBIDDEN_SCOPE", "Tệp bị từ chối khi quét");
    reply.header("x-content-type-options", "nosniff").header("cache-control", "private, max-age=60").header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    const ref = String(a.storage_ref);
    if (ref.startsWith("fixture://")) {
      return reply.type("image/svg+xml; charset=utf-8").header("content-disposition", `inline; filename="${encodeURIComponent(a.filename)}.svg"`).send(placeholderSvg(a.filename, a.width, a.height));
    }
    const prefix = `obj://${ctx.tenant.id}/`;
    if (!ref.startsWith(prefix)) throw new DomainError("NOT_FOUND");
    const base = resolve(ctx.config.objectStoreDir, ctx.tenant.id);
    const path = resolve(base, ref.slice(prefix.length));
    if (!path.startsWith(base + sep)) throw new DomainError("NOT_FOUND");
    let data: Buffer;
    try {
      data = await readFile(path);
    } catch {
      throw new DomainError("NOT_FOUND", "Không tìm thấy tệp lưu trữ");
    }
    return reply.type(a.mime_type).header("content-disposition", `inline; filename="${encodeURIComponent(a.filename)}"`).send(data);
  });
}
