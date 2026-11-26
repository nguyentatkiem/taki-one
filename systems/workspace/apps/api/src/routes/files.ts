/**
 * Truyền tệp (đặc tả mục 7, AC03, AC04): tải từng phần, tiếp tục sau mất mạng, kiểm tra dung lượng/định dạng/mã kiểm tra,
 * kiểm tra an toàn trước khi người khác tải, URL tải ngắn hạn kiểm tra lại quyền ở mỗi lần truy cập.
 * Trạng thái: uploading → scanning → ready | blocked | failed; revoked khi thu hồi.
 * Dịch vụ quét không hoạt động: tệp ở trạng thái chờ (scanning), không mặc định phát hành.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { newId, searchText } from "@taki/domain";
import { registerJobHandler, writeAudit, writeOutbox, enqueueJob } from "@taki/runtime";
import { sendOk, iso } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { fileDownloadAllowed, fileReadable, objectReadable, requireConversationPost, type FileRow } from "../lib/access";
import { membersLite, lite } from "../lib/common";
import { assembleChunks, demoScan, extOf, listChunks, objectExists, objectStream, previewKindOf, putObject, readObject, setObjectRoot, writeChunk } from "../lib/storage";
import { realtime } from "../realtime";
import type { Ctx } from "../context";
import type { ServerDeps } from "../server";

const CONTEXT_TYPES = ["conversation", "post", "task", "document", "meeting", "approval", "review", "goal", "announcement", "ai", "profile"] as const;

export const zCreateUpload = z.strictObject({
  name: z.string().trim().min(1).max(255),
  mime: z.string().trim().min(1).max(120),
  size_bytes: z.number().int().min(1),
  context_type: z.enum(CONTEXT_TYPES),
  context_id: z.string().max(80).nullable().optional(),
  conversation_id: z.string().max(80).nullable().optional(),
  image_quality: z.enum(["original", "optimized"]).nullable().optional(),
  checksum: z.string().max(100).nullable().optional()
});

/** Hiển thị tệp cho UI (không lộ storage_key). */
export async function fileView(ctx: Ctx, f: any, owners?: Map<string, any>) {
  const map = owners ?? (await membersLite(ctx, [f.owner_member_id]));
  const readable = await fileReadable(ctx, f);
  const mine = f.owner_member_id === ctx.member.id;
  const downloadable = readable && f.status === "ready" && (await fileDownloadAllowed(ctx, f));
  return {
    id: f.id,
    name: f.name,
    mime: f.mime,
    size_bytes: Number(f.size_bytes),
    ext: extOf(f.name),
    status: f.status,
    blocked_reason: f.status === "blocked" ? f.blocked_reason : null,
    preview_kind: f.preview_kind,
    thumbnail_color: f.thumbnail_color ?? null,
    width: f.width ?? null,
    height: f.height ?? null,
    duration_seconds: f.duration_seconds ?? null,
    image_quality: f.image_quality ?? null,
    owner: lite(map, f.owner_member_id),
    context_type: f.context_type,
    context_id: f.context_id,
    conversation_id: f.conversation_id,
    created_at: iso(f.created_at),
    ready_at: iso(f.ready_at),
    can_preview: readable && (f.status === "ready" || mine) && f.status !== "blocked" && f.status !== "revoked" && f.preview_kind !== "none",
    can_download: downloadable,
    readable
  };
}

/** Tạo nội dung cho tệp minh hoạ chưa có byte (PDF tối giản, ảnh SVG, văn bản) để xem trước/tải được trong bản demo. */
function seedContent(f: any): { data: Buffer; mime: string } {
  const title = String(f.name).replace(/\.[a-z0-9]+$/i, "").replace(/_/g, " ");
  const text: string = f.preview_text ?? title;
  if (f.preview_kind === "image") {
    const color = f.thumbnail_color ?? "#1260E8";
    const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]!);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" viewBox="0 0 1200 800"><rect width="1200" height="800" fill="${color}"/><rect x="60" y="60" width="1080" height="680" rx="24" fill="#ffffff" opacity="0.12"/><text x="100" y="380" font-family="Arial, sans-serif" font-size="72" font-weight="700" fill="#ffffff">${esc(title).slice(0, 40)}</text><text x="100" y="470" font-family="Arial, sans-serif" font-size="36" fill="#ffffff" opacity="0.85">TAKI WORKSPACE · ảnh minh hoạ</text></svg>`;
    return { data: Buffer.from(svg), mime: "image/svg+xml" };
  }
  if (f.preview_kind === "pdf") return { data: minimalPdf(title, text), mime: "application/pdf" };
  return { data: Buffer.from(`${title}\n\n${text}\n`), mime: f.preview_kind === "text" ? "text/plain; charset=utf-8" : "application/octet-stream" };
}

/** PDF một trang, chữ ASCII (bỏ dấu) để trình xem PDF của trình duyệt hiển thị được trong bản demo. */
function minimalPdf(title: string, body: string): Buffer {
  const ascii = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").replace(/[^\x20-\x7E]/g, " ").replace(/[()\\]/g, " ");
  const lines = [ascii(title), "", ...ascii(body).match(/.{1,90}(\s|$)/g)!.slice(0, 40).map((l) => l.trim())];
  const content = ["BT", "/F1 18 Tf", "56 780 Td", `(${lines[0]}) Tj`, "/F1 11 Tf", ...lines.slice(1).flatMap((l) => ["0 -18 Td", `(${l}) Tj`]), "ET"].join("\n");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

registerJobHandler("files", "scan", async (deps, job) => {
  const { file_id } = job.payload as { file_id: string };
  const tenant = (await deps.db.system.query<{ settings: any }>("SELECT settings FROM tenants WHERE id = $1", [job.tenant_id])).rows[0];
  if (tenant?.settings?.scanner_online === false) return { state: "retry", run_after: new Date(deps.clock.now().getTime() + 60_000).toISOString(), error: "Dịch vụ kiểm tra an toàn chưa hoạt động: tệp giữ ở trạng thái chờ", retry_class: "scanner_offline" };
  const f = (await deps.db.tq<{ id: string; name: string; storage_key: string; status: string; mime: string; owner_member_id: string; conversation_id: string | null; size_bytes: string }>(job.tenant_id, "SELECT id, name, storage_key, status, mime, owner_member_id, conversation_id, size_bytes FROM files WHERE id = $1", [file_id]))[0];
  if (!f || f.status !== "scanning") return { state: "done", result: { skipped: true } };
  const v = demoScan(f.name, f.storage_key);
  const kind = previewKindOf(f.mime, f.name);
  let previewText: string | null = null;
  if (v.verdict === "clean" && kind === "text") previewText = readObject(f.storage_key).toString("utf8").slice(0, 20000);
  const now = deps.clock.nowIso();
  await deps.db.tenantTx(job.tenant_id, async (q) => {
    await q.query("UPDATE files SET status = $2, scan_result = $3, blocked_reason = $4, preview_kind = $5, preview_text = COALESCE($6, preview_text), ready_at = CASE WHEN $2 = 'ready' THEN $7::timestamptz ELSE ready_at END, search_text = $8 WHERE id = $1", [f.id, v.verdict === "clean" ? "ready" : "blocked", v.verdict, v.reason, kind, previewText, now, searchText(f.name, previewText?.slice(0, 2000))]);
    await writeOutbox(q, { tenant_id: job.tenant_id, aggregate_type: "file", aggregate_id: f.id, type: "file.scan_completed", payload: { file_id: f.id, verdict: v.verdict, conversation_id: f.conversation_id }, correlation_id: job.correlation_id, at: now });
    if (v.verdict === "blocked") await writeAudit(q, { tenant_id: job.tenant_id, actor_id: "system", actor_type: "system", action: "file.blocked", object_type: "file", object_id: f.id, summary: `Chặn tệp ${f.name}: ${v.reason}`, trace_id: job.correlation_id, at: now });
  });
  const to = [f.owner_member_id];
  if (f.conversation_id) to.push(...(await deps.db.tq<{ member_id: string }>(job.tenant_id, "SELECT member_id FROM conversation_members WHERE conversation_id = $1 AND left_at IS NULL", [f.conversation_id])).map((r) => r.member_id));
  realtime.publish(job.tenant_id, to, { type: "file.updated", data: { file_id: f.id, status: v.verdict === "clean" ? "ready" : "blocked", conversation_id: f.conversation_id }, at: now });
  return { state: "done", result: { verdict: v.verdict } };
});

export async function register(app: FastifyInstance, deps: ServerDeps) {
  setObjectRoot(deps.config.objectStoreDir);

  /** Bắt đầu tải lên: kiểm tra dung lượng và quyền ngữ cảnh. Trả upload_id, file_id, kích thước phần. */
  app.post("/api/v1/uploads", async (req, reply) =>
    withIdempotency(req, reply, "POST /uploads", async () => {
      const ctx = req.ctx;
      ctx.require("files.use");
      const body = zCreateUpload.parse(req.body ?? {});
      const maxMb = ctx.setting("max_file_mb", 250);
      if (body.size_bytes > maxMb * 1024 * 1024) throw new DomainError("FILE_TOO_LARGE", `Tệp vượt giới hạn ${maxMb} MB`, { context: { max_mb: maxMb } });
      if (body.conversation_id) await requireConversationPost(ctx, body.conversation_id);
      if (body.context_id && body.context_type !== "conversation" && body.context_type !== "ai" && body.context_type !== "profile" && !(await objectReadable(ctx, body.context_type, body.context_id))) throw new DomainError("NOT_FOUND");
      const chunk = deps.config.chunkSize;
      const total = Math.max(1, Math.ceil(body.size_bytes / chunk));
      const fileId = newId("fil");
      const uploadId = newId("upl");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query(
          "INSERT INTO files (id, tenant_id, owner_member_id, name, mime, size_bytes, status, image_quality, preview_kind, context_type, context_id, conversation_id, created_at, search_text) VALUES ($1,$2,$3,$4,$5,$6,'uploading',$7,$8,$9,$10,$11,$12,$13)",
          [fileId, ctx.tenant.id, ctx.member.id, body.name, body.mime, body.size_bytes, body.image_quality ?? null, previewKindOf(body.mime, body.name), body.context_type, body.context_id ?? null, body.conversation_id ?? null, now, searchText(body.name)]
        );
        await q.query("INSERT INTO upload_sessions (id, tenant_id, member_id, file_id, name, mime, size_bytes, chunk_size, total_chunks, received_chunks, expected_checksum, status, created_at, updated_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,ARRAY[]::int[],$10,'open',$11,$11,$12)", [uploadId, ctx.tenant.id, ctx.member.id, fileId, body.name, body.mime, body.size_bytes, chunk, total, body.checksum ?? null, now, new Date(ctx.now().getTime() + 24 * 3_600_000).toISOString()]);
      });
      return { status: 201, body: { data: { upload_id: uploadId, file_id: fileId, chunk_size: chunk, total_chunks: total, received_chunks: [] }, meta: ctx.meta() } };
    })
  );

  async function loadUpload(ctx: Ctx, id: string) {
    const u = (await ctx.q<{ id: string; member_id: string; file_id: string; total_chunks: number; chunk_size: number; size_bytes: string; received_chunks: number[]; status: string; expected_checksum: string | null; name: string; expires_at: Date }>("SELECT id, member_id, file_id, total_chunks, chunk_size, size_bytes, received_chunks, status, expected_checksum, name, expires_at FROM upload_sessions WHERE id = $1", [id]))[0];
    if (!u || u.member_id !== ctx.member.id) throw new DomainError("NOT_FOUND");
    return u;
  }

  /** Trạng thái phiên tải (để tiếp tục sau mất mạng: chỉ gửi các phần còn thiếu). */
  app.get("/api/v1/uploads/:id", async (req, reply) => {
    const ctx = req.ctx;
    const u = await loadUpload(ctx, (req.params as any).id);
    const onDisk = listChunks(ctx.tenant.id, u.id);
    const received = [...new Set([...u.received_chunks.filter((i) => onDisk.includes(i))])].sort((a, b) => a - b);
    return sendOk(reply, { upload_id: u.id, file_id: u.file_id, status: u.status, total_chunks: u.total_chunks, chunk_size: u.chunk_size, received_chunks: received, missing_chunks: Array.from({ length: u.total_chunks }, (_, i) => i).filter((i) => !received.includes(i)) }, ctx.meta());
  });

  /** Gửi một phần (application/octet-stream). Gửi lại cùng phần là idempotent (ghi đè cùng nội dung). */
  app.put("/api/v1/uploads/:id/chunks/:index", async (req, reply) => {
    const ctx = req.ctx;
    const { id, index } = req.params as { id: string; index: string };
    const i = Number(index);
    const u = await loadUpload(ctx, id);
    if (u.status !== "open" && u.status !== "paused") throw new DomainError("CONFLICT", "Phiên tải đã kết thúc");
    if (!Number.isInteger(i) || i < 0 || i >= u.total_chunks) throw new DomainError("VALIDATION_FAILED", "Số thứ tự phần không hợp lệ");
    const buf = req.body as Buffer;
    if (!Buffer.isBuffer(buf) || !buf.length) throw new DomainError("VALIDATION_FAILED", "Thiếu nội dung phần (application/octet-stream)");
    const expected = i === u.total_chunks - 1 ? Number(u.size_bytes) - u.chunk_size * (u.total_chunks - 1) : u.chunk_size;
    if (buf.length !== expected) throw new DomainError("VALIDATION_FAILED", `Phần ${i} có ${buf.length} byte, cần ${expected}`);
    writeChunk(ctx.tenant.id, u.id, i, buf);
    const r = await ctx.tx((q) => q.query<{ received_chunks: number[] }>("UPDATE upload_sessions SET received_chunks = (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(array_append(received_chunks, $2::int)) x), status = 'open', updated_at = $3 WHERE id = $1 RETURNING received_chunks", [u.id, i, ctx.nowIso()]));
    return sendOk(reply, { upload_id: u.id, received: r.rows[0].received_chunks.length, total_chunks: u.total_chunks }, ctx.meta());
  });

  /** Hoàn tất: ghép phần, xác minh mã kiểm tra, chuyển sang kiểm tra an toàn (job). */
  app.post("/api/v1/uploads/:id/complete", async (req, reply) =>
    withIdempotency(req, reply, "POST /uploads/:id/complete", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ checksum: z.string().max(100).nullable().optional() }).parse(req.body ?? {});
      const u = await loadUpload(ctx, (req.params as any).id);
      if (u.status === "completed") {
        const f = (await ctx.q("SELECT * FROM files WHERE id = $1", [u.file_id]))[0];
        return { status: 200, body: { data: await fileView(ctx, f), meta: ctx.meta() } };
      }
      const onDisk = listChunks(ctx.tenant.id, u.id);
      const missing = Array.from({ length: u.total_chunks }, (_, i) => i).filter((i) => !onDisk.includes(i));
      if (missing.length) throw new DomainError("CONFLICT", `Còn thiếu ${missing.length} phần`, { context: { missing_chunks: missing.slice(0, 50) } });
      const a = assembleChunks(ctx.tenant.id, u.id, u.total_chunks, u.file_id);
      const expected = body.checksum ?? u.expected_checksum;
      const norm = (s: string) => s.replace(/^sha256:/, "").toLowerCase();
      if (expected && norm(expected) !== norm(a.checksum)) {
        await ctx.tx(async (q) => {
          await q.query("UPDATE upload_sessions SET status = 'failed', updated_at = $2 WHERE id = $1", [u.id, ctx.nowIso()]);
          await q.query("UPDATE files SET status = 'failed', checksum = $2 WHERE id = $1", [u.file_id, a.checksum]);
        });
        throw new DomainError("CHECKSUM_MISMATCH");
      }
      if (a.size !== Number(u.size_bytes)) throw new DomainError("VALIDATION_FAILED", "Dung lượng sau ghép không khớp");
      await ctx.tx(async (q) => {
        await q.query("UPDATE upload_sessions SET status = 'completed', updated_at = $2 WHERE id = $1", [u.id, ctx.nowIso()]);
        await q.query("UPDATE files SET status = 'scanning', storage_key = $2, checksum = $3 WHERE id = $1", [u.file_id, a.key, a.checksum]);
        await enqueueJob(q, { tenant_id: ctx.tenant.id, queue: "files", kind: "scan", payload: { file_id: u.file_id }, dedupe_key: `scan:${u.file_id}`, correlation_id: ctx.traceId, run_after: ctx.nowIso(), created_by: ctx.member.id });
        await ctx.outbox(q, { aggregate_type: "file", aggregate_id: u.file_id, type: "file.uploaded", payload: { file_id: u.file_id } });
      });
      const f = (await ctx.q("SELECT * FROM files WHERE id = $1", [u.file_id]))[0];
      return { status: 200, body: { data: await fileView(ctx, f), meta: ctx.meta() } };
    })
  );

  app.post("/api/v1/uploads/:id/abort", async (req, reply) =>
    withIdempotency(req, reply, "POST /uploads/:id/abort", async () => {
      const ctx = req.ctx;
      const u = await loadUpload(ctx, (req.params as any).id);
      if (u.status === "completed") throw new DomainError("CONFLICT", "Tệp đã tải xong");
      await ctx.tx(async (q) => {
        await q.query("UPDATE upload_sessions SET status = 'aborted', updated_at = $2 WHERE id = $1", [u.id, ctx.nowIso()]);
        await q.query("UPDATE files SET status = 'failed' WHERE id = $1 AND status = 'uploading'", [u.file_id]);
      });
      return { status: 200, body: { data: { upload_id: u.id, status: "aborted" }, meta: ctx.meta() } };
    })
  );

  /** Metadata tệp + quyền xem/tải của người hiện tại. Không có quyền → 404 (không lộ tồn tại). */
  app.get("/api/v1/files/:id", async (req, reply) => {
    const ctx = req.ctx;
    const f = (await ctx.q<FileRow & Record<string, any>>("SELECT * FROM files WHERE id = $1", [(req.params as any).id]))[0];
    if (!f || !(await fileReadable(ctx, f))) throw new DomainError("NOT_FOUND");
    return sendOk(reply, await fileView(ctx, f), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Nhiều tệp một lần (đính kèm tin nhắn/bài viết). Tệp không đọc được bị bỏ qua. */
  app.get("/api/v1/files", async (req, reply) => {
    const ctx = req.ctx;
    const { ids } = z.object({ ids: z.string().max(4000) }).parse(req.query ?? {});
    const list = ids.split(",").filter(Boolean).slice(0, 100);
    const rows = list.length ? await ctx.q<any>("SELECT * FROM files WHERE id = ANY($1)", [list]) : [];
    const owners = await membersLite(ctx, rows.map((r) => r.owner_member_id));
    const out = [];
    for (const r of rows) if (await fileReadable(ctx, r)) out.push(await fileView(ctx, r, owners));
    return sendOk(reply, out, ctx.meta());
  });

  /** URL ngắn hạn (5 phút) để xem/tải; quyền và trạng thái được kiểm tra lại cả khi tạo lẫn khi dùng. */
  app.post("/api/v1/files/:id/link", async (req, reply) =>
    withIdempotency(req, reply, "POST /files/:id/link", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ purpose: z.enum(["download", "preview"]) }).parse(req.body ?? {});
      const f = (await ctx.q<any>("SELECT * FROM files WHERE id = $1", [(req.params as any).id]))[0];
      if (!f || !(await fileReadable(ctx, f))) throw new DomainError("NOT_FOUND");
      if (f.status === "blocked") throw new DomainError("FILE_BLOCKED");
      if (f.status === "revoked") throw new DomainError("NOT_FOUND");
      if (f.status !== "ready" && f.owner_member_id !== ctx.member.id) throw new DomainError("FILE_NOT_READY");
      if (f.status !== "ready" && body.purpose === "download") throw new DomainError("FILE_NOT_READY");
      if (body.purpose === "download" && !(await fileDownloadAllowed(ctx, f))) throw new DomainError("SCOPE_DENIED", "Bạn chỉ có quyền xem, không có quyền tải tệp này");
      const id = newId("sgn");
      const expires = new Date(ctx.now().getTime() + 5 * 60_000).toISOString();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO signed_urls (id, tenant_id, file_id, member_id, purpose, expires_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)", [id, ctx.tenant.id, f.id, ctx.member.id, body.purpose, expires, ctx.nowIso()]);
        if (body.purpose === "download") await ctx.audit(q, { action: "file.download_link", object_type: "file", object_id: f.id, summary: `Tạo liên kết tải ${f.name}` });
      });
      return { status: 200, body: { data: { url: `/api/v1/files/raw/${id}`, expires_at: expires, purpose: body.purpose }, meta: ctx.meta() } };
    })
  );

  /** Tải byte qua URL ngắn hạn. Kiểm tra lại: còn hạn, đúng người, tệp vẫn đọc được (gỡ quyền có hiệu lực ngay). */
  app.get("/api/v1/files/raw/:token", async (req, reply) => {
    const ctx = req.ctx;
    const s = (await ctx.q<{ id: string; file_id: string; member_id: string; purpose: string; expires_at: Date }>("SELECT id, file_id, member_id, purpose, expires_at FROM signed_urls WHERE id = $1", [(req.params as any).token]))[0];
    if (!s || s.member_id !== ctx.member.id || new Date(s.expires_at).getTime() <= ctx.now().getTime()) throw new DomainError("NOT_FOUND", "Liên kết đã hết hạn hoặc không hợp lệ");
    const f = (await ctx.q<any>("SELECT * FROM files WHERE id = $1", [s.file_id]))[0];
    if (!f || !(await fileReadable(ctx, f)) || f.status === "blocked" || f.status === "revoked") throw new DomainError("NOT_FOUND");
    if (f.status !== "ready" && f.owner_member_id !== ctx.member.id) throw new DomainError("FILE_NOT_READY");
    if (s.purpose === "download" && !(await fileDownloadAllowed(ctx, f))) throw new DomainError("NOT_FOUND");
    let mime = f.mime;
    if (!objectExists(f.storage_key)) {
      const seed = seedContent(f);
      const key = f.storage_key ?? `seed/${ctx.tenant.id}/${f.id}`;
      putObject(key, seed.data);
      mime = seed.mime;
      if (!f.storage_key) await ctx.tx((q) => q.query("UPDATE files SET storage_key = $2 WHERE id = $1", [f.id, key]));
      f.storage_key = key;
    } else if (String(f.storage_key).startsWith("seed/")) mime = seedContent(f).mime;
    await ctx.tx((q) => q.query("UPDATE signed_urls SET used_at = COALESCE(used_at, $2) WHERE id = $1", [s.id, ctx.nowIso()]));
    const inline = s.purpose === "preview";
    const filename = encodeURIComponent(f.name);
    reply.header("content-type", mime);
    reply.header("content-disposition", `${inline ? "inline" : "attachment"}; filename*=UTF-8''${filename}`);
    reply.header("x-content-type-options", "nosniff");
    // Bản xem trước không chạy macro hay mã nhúng. PDF không dùng "sandbox" vì trình xem PDF của trình duyệt
    // không chạy trong ngữ cảnh sandbox; vẫn chặn script/kết nối bằng default-src 'none'.
    const isPdf = /pdf/.test(mime);
    reply.header("content-security-policy", `${isPdf ? "" : "sandbox; "}default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; object-src 'self'`);
    reply.header("cache-control", "private, no-store");
    return reply.send(objectStream(f.storage_key));
  });

  /** Thu hồi tệp (người tải lên): người khác không mở được nữa; không thu hồi được bản đã tải về. */
  app.post("/api/v1/files/:id/revoke", async (req, reply) =>
    withIdempotency(req, reply, "POST /files/:id/revoke", async () => {
      const ctx = req.ctx;
      const f = (await ctx.q<any>("SELECT * FROM files WHERE id = $1", [(req.params as any).id]))[0];
      if (!f || !(await fileReadable(ctx, f))) throw new DomainError("NOT_FOUND");
      if (f.owner_member_id !== ctx.member.id && !ctx.has("admin.security")) throw new DomainError("SCOPE_DENIED", "Chỉ người tải lên được thu hồi tệp");
      await ctx.tx(async (q) => {
        await q.query("UPDATE files SET status = 'revoked', revoked_at = $2 WHERE id = $1", [f.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "file.revoked", object_type: "file", object_id: f.id, summary: `Thu hồi tệp ${f.name}` });
      });
      if (f.conversation_id) ctx.emit({ to: { conversation: f.conversation_id }, type: "file.updated", data: { file_id: f.id, status: "revoked", conversation_id: f.conversation_id } });
      return { status: 200, body: { data: { id: f.id, status: "revoked", note: "Thu hồi không xoá được bản người khác đã tải về" }, meta: ctx.meta() } };
    })
  );
}
