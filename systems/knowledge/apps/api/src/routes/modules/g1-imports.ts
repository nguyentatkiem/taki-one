/**
 * G1 · Nạp tài liệu (M05), theo dõi xử lý (M06), kiểm tra OCR (M07), đối chiếu trùng (M08).
 * - POST /imports (tệp, JSON base64) và POST /imports/url: Idempotency-Key bắt buộc; quét TRƯỚC mọi xử lý; lỗi → cách ly, không parse,
 *   không lập chỉ mục, lưu lý do (AC06); URL chặn TRƯỚC truy cập, kiểm lại IP ở mỗi bước chuyển hướng (AC07); gửi lại cùng khoá →
 *   cùng kết quả, không tạo bản trùng, không gửi thông báo lặp (AC08).
 * - OCR thiếu: giữ trang + toạ độ, không tự điền; nhập tay cần người kiểm tra + bằng chứng (AC10).
 * - Trùng hash khác quyền: không hợp nhất quyền; người phụ trách chọn liên kết hoặc giữ riêng; provenance giữ nguyên (AC09).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { CLASSIFICATION, DOC_TYPE, DomainError, IMPORT_STATE, zClassification, zDocType, zExpectedVersion, zReason } from "@taki/contracts";
import { assertTransition, canTransition, checkFile, fold, newId, renderGaps, splitSections } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { fileHash, versionHash } from "@taki/domain/server";
import type { Ctx } from "../../context";
import { iso, pageOf, problem, sendOk } from "../../http";
import { idemKey, withIdempotency } from "../../lib/idempotency";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { aclSnapshot, canSeeNonCurrent, decide, loadDocuments, requireDocument, type AclSnapshot, type DocRow } from "../../lib/access";
import { notify } from "../../lib/notify";
import { nextCode } from "../../lib/serving";
import { putObject } from "../../lib/storage";
import { enqueueJob } from "@taki/runtime";
import { loadSpaces, requireActiveMember, requireSpace, spaceReadable, urlRef, type SpaceRow } from "../../lib/g1-common";
import { processImport, setStep, step, type ImportRow, type ImportStep } from "../../lib/g1-pipeline";
import { safeFetch } from "../../lib/g1-web";
import type { ServerDeps } from "../../server";

const zUpload = z.strictObject({
  source_kind: z.literal("upload"),
  file_name: z.string().trim().min(1).max(200).regex(/^[^/\\]+$/, "Tên tệp không chứa đường dẫn"),
  declared_mime: z.string().trim().max(120).optional(),
  content_base64: z.string().min(1).max(40_000_000),
  classification: zClassification,
  owner_id: z.string().min(1).max(80),
  space_id: z.string().min(1).max(80),
  target_document_id: z.string().max(80).optional(),
  checker_id: z.string().max(80).optional(),
  name: z.string().trim().min(3).max(160).optional(),
  doc_type: zDocType.optional()
});

const zUrlImport = z.strictObject({
  url: z.string().trim().min(8).max(2000),
  classification: zClassification,
  owner_id: z.string().min(1).max(80),
  space_id: z.string().min(1).max(80),
  target_document_id: z.string().max(80).optional(),
  checker_id: z.string().max(80).optional(),
  name: z.string().trim().min(3).max(160).optional(),
  doc_type: zDocType.optional()
});

const zResolveGap = z.strictObject({
  action: z.enum(["manual_value", "accept_missing"]),
  value: z.string().trim().max(500).optional(),
  evidence_ref: z.string().trim().max(500).optional(),
  note: z.string().trim().max(1000).optional(),
  expected_version: zExpectedVersion
});

const zResolveDup = z.strictObject({ decision: z.enum(["link", "keep_separate", "dismiss"]), reason: zReason, expected_version: zExpectedVersion });

const ATTENTION = ["quarantined", "failed", "blocked", "review"];

interface ImportScope {
  snap: AclSnapshot;
  spaces: Map<string, SpaceRow>;
  docs: Map<string, DocRow>;
  readable: Set<string>;
}

async function importScope(ctx: Ctx): Promise<ImportScope> {
  const snap = await aclSnapshot(ctx);
  const spaces = new Map((await loadSpaces(ctx)).map((s) => [s.id, s]));
  const docs = new Map((await loadDocuments(ctx)).map((d) => [d.id, d]));
  const readable = new Set([...docs.values()].filter((d) => decide(snap, ctx.principal, d, "read").allowed).map((d) => d.id));
  return { snap, spaces, docs, readable };
}

/** Đợt nạp hiện cho: người tạo, chủ sở hữu, người kiểm tra; hoặc người có vai trò nạp/kiểm tra mà ĐỌC được không gian + tài liệu liên quan. */
function canSeeImport(ctx: Ctx, sc: ImportScope, r: ImportRow): boolean {
  const me = ctx.member.id;
  const docId = r.document_id ?? r.target_document_id;
  if (docId && !sc.readable.has(docId) && sc.docs.has(docId)) {
    // Tài liệu liên quan ngoài quyền đọc: chỉ người trực tiếp của đợt nạp mới thấy dòng (không lộ tên tài liệu)
    return r.created_by === me || r.owner_member_id === me || r.checker_member_id === me;
  }
  if (r.created_by === me || r.owner_member_id === me || r.checker_member_id === me) return true;
  if (!(ctx.has("import.review") || ctx.has("import.create") || ctx.has("taxonomy.manage"))) return false;
  const sp = r.space_id ? sc.spaces.get(r.space_id) : null;
  if (docId && sc.readable.has(docId)) return true;
  if (sp && spaceReadable(sc.snap, ctx.principal, sp) && r.classification !== "secret" && r.classification !== "restricted") return true;
  return false;
}

async function loadImport(ctx: Ctx, id: string): Promise<{ row: ImportRow; scope: ImportScope }> {
  const row = (await ctx.q<ImportRow>("SELECT * FROM imports WHERE id = $1 OR code = $1", [id]))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  const scope = await importScope(ctx);
  if (!canSeeImport(ctx, scope, row)) throw new DomainError("NOT_FOUND");
  return { row, scope };
}

const SOURCE_LABEL: Record<string, string> = { upload: "Tệp tải lên", url: "URL được phép", connector: "Nguồn kết nối (mô phỏng)", contribution: "Góp tri thức" };

async function serializeImports(ctx: Ctx, sc: ImportScope, rows: ImportRow[]) {
  const versionIds = rows.map((r) => r.version_id).filter(Boolean) as string[];
  const versions = versionIds.length ? await ctx.q<{ id: string; label: string; content_state: string; processing_state: string; author_member_id: string | null }>("SELECT id, label, content_state, processing_state, author_member_id FROM document_versions WHERE id = ANY($1)", [versionIds]) : [];
  const ids = rows.map((r) => r.id);
  const gaps = ids.length ? await ctx.q<{ import_id: string; open: number; total: number }>("SELECT import_id, count(*) FILTER (WHERE status = 'open')::int AS open, count(*)::int AS total FROM extraction_gaps WHERE import_id = ANY($1) GROUP BY import_id", [ids]) : [];
  const dups = ids.length ? await ctx.q<{ id: string; code: string; status: string; import_id: string; match_kind: string }>("SELECT id, code, status, import_id, match_kind FROM duplicate_candidates WHERE import_id = ANY($1) ORDER BY code", [ids]) : [];
  const people = await membersLite(ctx, rows.flatMap((r) => [r.owner_member_id, r.checker_member_id, r.created_by]));
  const me = ctx.member.id;
  return rows.map((r) => {
    const docId = r.document_id ?? r.target_document_id;
    const docVisible = Boolean(docId && sc.readable.has(docId));
    const d = docId && docVisible ? sc.docs.get(docId) : null;
    const v = r.version_id && docVisible ? versions.find((x) => x.id === r.version_id) : null;
    const g = gaps.find((x) => x.import_id === r.id);
    const mine = r.created_by === me || r.owner_member_id === me || r.checker_member_id === me;
    const canAct = mine || ctx.has("import.review");
    const hasOriginal = r.artifacts.some((a) => a.kind === "original" && !a.quarantined);
    const cancelReason = !canAct ? "Chỉ người nạp, chủ sở hữu hoặc người kiểm tra được huỷ" : canTransition("import", r.state, "cancelled") ? null : `Không huỷ được ở trạng thái "${IMPORT_STATE[r.state]?.label ?? r.state}"`;
    const retryReason = !canAct ? "Chỉ người nạp, chủ sở hữu hoặc người kiểm tra được thử lại" : r.state !== "failed" ? "Chỉ thử lại đợt nạp lỗi; tệp cách ly không được xử lý lại" : !hasOriginal ? "Không có bản gốc an toàn để xử lý lại (URL bị chặn: tạo đợt nạp mới)" : null;
    return {
      id: r.id, code: r.code, name: r.name, source_kind: r.source_kind, source_label: SOURCE_LABEL[r.source_kind] ?? r.source_kind, source_ref: r.source_kind === "url" ? r.source_ref : null,
      file_name: r.file_name, mime_declared: r.mime_declared, mime_detected: r.mime_detected, size_bytes: r.size_bytes, sha256: r.sha256,
      classification: r.classification, classification_label: CLASSIFICATION[r.classification]?.label ?? r.classification,
      owner: lite(people, r.owner_member_id), checker: lite(people, r.checker_member_id), created_by: lite(people, r.created_by),
      space: r.space_id && sc.spaces.get(r.space_id) ? { id: r.space_id, name: sc.spaces.get(r.space_id)!.name } : null,
      state: r.state, steps: r.steps, reason: r.reason,
      document: d ? { id: d.id, code: d.code, title: d.title } : docId && !docVisible ? { id: null, code: null, title: null, hidden_reason: "Tài liệu liên quan ngoài phạm vi bạn được xem" } : null,
      version: v ? { id: v.id, label: v.label, content_state: v.content_state, processing_state: v.processing_state } : null,
      gaps_open: g ? g.open : 0, gaps_total: g ? g.total : 0,
      duplicates: dups.filter((x) => x.import_id === r.id).map((x) => ({ id: x.id, code: x.code, status: x.status, match_kind: x.match_kind })),
      created_at: iso(r.created_at), updated_at: iso(r.updated_at), row_version: r.version,
      needs_attention: ATTENTION.includes(r.state),
      actions: { cancel: { allowed: !cancelReason, reason: cancelReason }, retry: { allowed: !retryReason, reason: retryReason }, open_ocr: Boolean(g && g.total) || r.state === "blocked" || r.state === "review" }
    };
  });
}

/** Snapshot ACL dự kiến của đợt nạp (không cấp quyền rộng hơn không gian + chủ sở hữu). */
function aclPlan(space: SpaceRow, classification: string, owner: string, checker: string | null, creator: string): { subject: string; action: string; via: string }[] {
  const out = [{ subject: `space:${space.id}`, action: "read", via: classification === "restricted" || classification === "secret" ? "Không áp dụng: mức này cần grant trực tiếp" : "Theo quyền không gian" }, { subject: `member:${owner}`, action: "manage", via: "Chủ sở hữu" }, { subject: `member:${creator}`, action: "edit", via: "Người nạp" }];
  if (classification === "restricted" || classification === "secret") for (const m of [creator, owner, checker]) if (m) out.push({ subject: `member:${m}`, action: "read", via: "Grant trực tiếp khi tạo" });
  return out;
}

interface Prepared {
  space: SpaceRow;
  owner: { id: string };
  checker: { id: string } | null;
  target: DocRow | null;
}

async function prepare(ctx: Ctx, b: { owner_id: string; space_id: string; checker_id?: string; target_document_id?: string; classification: string }): Promise<Prepared> {
  ctx.require("import.create");
  const space = await requireSpace(ctx, b.space_id);
  const owner = await requireActiveMember(ctx, b.owner_id, "owner_id");
  const checker = b.checker_id ? await requireActiveMember(ctx, b.checker_id, "checker_id") : ctx.has("import.review") ? { id: ctx.member.id } : { id: owner.id };
  const target = b.target_document_id ? await requireDocument(ctx, b.target_document_id, "edit") : null;
  if (target && target.space_id !== space.id) throw new DomainError("VALIDATION_FAILED", "Tài liệu đích thuộc không gian khác", { fieldErrors: { space_id: "Chọn đúng không gian của tài liệu đích" } });
  return { space, owner, checker, target };
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  // ------------------------------------------------------------------ M05 nạp tệp
  app.post("/api/v1/imports", { bodyLimit: 42 * 1024 * 1024 }, async (req, reply) =>
    withIdempotency(req, reply, "POST /imports", async () => {
      const ctx = req.ctx;
      const b = zUpload.parse(req.body ?? {});
      const p = await prepare(ctx, b);
      const bytes = Buffer.from(b.content_base64, "base64");
      if (!bytes.length || Math.abs(Math.ceil((b.content_base64.replace(/=+$/, "").length * 3) / 4) - bytes.length) > 3) throw new DomainError("VALIDATION_FAILED", "Nội dung tệp không phải base64 hợp lệ", { fieldErrors: { content_base64: "Mã hoá base64" } });
      const sha = fileHash(bytes);
      const key = `${ctx.member.id}:${idemKey(req)}`;
      const requestHash = hashPayload({ kind: "upload", sha, file_name: b.file_name, declared_mime: b.declared_mime ?? null, classification: b.classification, owner: b.owner_id, space: p.space.id, target: b.target_document_id ?? null, checker: b.checker_id ?? null, name: b.name ?? null, doc_type: b.doc_type ?? null });
      // Phòng thủ tầng DB: cùng khoá (kể cả khi bản ghi chống lặp đã hết hạn) → trả đúng đợt nạp cũ, không tạo bản trùng
      const prev = (await ctx.q<ImportRow>("SELECT * FROM imports WHERE idempotency_key = $1", [key]))[0];
      if (prev) {
        if (prev.request_hash !== requestHash) throw new DomainError("IDEMPOTENCY_CONFLICT");
        const sc = await importScope(ctx);
        return { status: prev.state === "quarantined" ? 422 : 202, body: prev.state === "quarantined" ? problem("FILE_REJECTED", ctx.traceId, prev.reason ?? undefined, undefined, { import_id: prev.id, import_code: prev.code }) : { data: { import: (await serializeImports(ctx, sc, [prev]))[0], job_id: null, replay: true }, meta: ctx.meta() } };
      }
      const check = checkFile({ bytes, file_name: b.file_name, declared_mime: b.declared_mime ?? null, max_bytes: Number(ctx.setting("max_file_mb", 20)) * 1024 * 1024 });
      const id = newId("imp");
      const objectKey = check.ok ? `t/${ctx.tenant.id}/imports/${id}/original` : `t/${ctx.tenant.id}/quarantine/${id}/original`;
      putObject(objectKey, bytes);
      const at = ctx.nowIso();
      const notifyTo = [p.owner.id, p.checker?.id ?? ""].filter(Boolean);
      const out = await ctx.tx(async (q) => {
        const code = await nextCode(q, ctx.tenant.id, "IMP");
        const reasons = check.reasons.map((r) => r.message);
        const steps: ImportStep[] = [
          step(code, "receive", "done", 1, `${b.file_name} · ${bytes.length} byte`, at),
          step(code, "scan", check.ok ? "done" : "failed", 1, check.ok ? `Kiểu thực tế ${check.detected_mime}; không phát hiện mã độc` : reasons.join("; "), at),
          step(code, "extract", check.ok ? "pending" : "skipped", 1, check.ok ? null : "Tệp cách ly: không phân tích", at),
          step(code, "ocr", check.ok ? "pending" : "skipped", 1, null, at),
          step(code, "dedupe", check.ok ? "pending" : "skipped", 1, null, at),
          step(code, "index", check.ok ? "pending" : "skipped", 1, check.ok ? "Chỉ lập chỉ mục sau khi phát hành" : "Tệp cách ly: không lập chỉ mục", at)
        ];
        // Đạt quét sơ bộ → "Đã tiếp nhận" chờ job (job quét lại rồi mới trích xuất); lỗi → cách ly ngay
        const state = check.ok ? "queued" : "quarantined";
        if (!check.ok) {
          assertTransition("import", "queued", "scanning");
          assertTransition("import", "scanning", "quarantined");
        }
        await q.query(
          `INSERT INTO imports (id, tenant_id, code, idempotency_key, request_hash, name, source_kind, source_ref, file_name, mime_declared, mime_detected, size_bytes, sha256, classification, owner_member_id, checker_member_id, space_id, target_document_id, acl_snapshot, state, steps, reason, artifacts, created_by, created_at, updated_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,'upload',$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$24,1)`,
          [id, ctx.tenant.id, code, key, requestHash, b.name?.trim() || b.file_name.replace(/\.[a-z0-9]{1,6}$/i, ""), `upload://${code}/${b.file_name}`, b.file_name, b.declared_mime ?? null, check.detected_mime, bytes.length, sha, b.classification, p.owner.id, p.checker?.id ?? null, p.space.id, p.target?.id ?? null, JSON.stringify(aclPlan(p.space, b.classification, p.owner.id, p.checker?.id ?? null, ctx.member.id)), state, JSON.stringify(steps), check.ok ? null : `Cách ly: ${reasons.join("; ")}. Không phân tích, không lập chỉ mục.`, JSON.stringify([{ kind: "original", ref: objectKey, quarantined: !check.ok }, { kind: "request_meta", doc_type: b.doc_type ?? "knowledge", title: b.name ?? null, attempt: 1 }]), ctx.member.id, at]
        );
        let jobId: string | null = null;
        if (check.ok) {
          const j = await enqueueJob(q, { tenant_id: ctx.tenant.id, queue: "import", kind: "import.process", payload: { import_id: id }, dedupe_key: `import:${id}:v1`, correlation_id: ctx.traceId, run_after: at, created_by: ctx.member.id });
          jobId = j.id;
          await ctx.audit(q, { action: "import.received", object_type: "import", object_id: id, summary: `Tiếp nhận ${code} (${b.file_name}); quét đạt, chờ trích xuất`, after: { sha256: sha, mime: check.detected_mime, size: bytes.length } });
          await ctx.outbox(q, { aggregate_type: "import", aggregate_id: id, type: "ImportReceived", payload: { import_id: id, code } });
          await notify(q, { tenant_id: ctx.tenant.id, member_ids: notifyTo, category: "import", kind: "import.assigned", title: `${code}: đợt nạp mới bạn phụ trách`, link: "/imports", object_type: "import", object_id: id, actor_member_id: ctx.member.id, dedupe_key: `import:${id}:assigned`, at });
        } else {
          await ctx.audit(q, { action: "import.quarantined", object_type: "import", object_id: id, summary: `Cách ly ${code} (${b.file_name}): ${reasons.join("; ")}`, after: { sha256: sha, declared: b.declared_mime ?? null, detected: check.detected_mime, reasons: check.reasons.map((r) => r.code) } });
          await ctx.outbox(q, { aggregate_type: "import", aggregate_id: id, type: "ImportQuarantined", payload: { import_id: id, code } });
          await notify(q, { tenant_id: ctx.tenant.id, member_ids: notifyTo, category: "import", kind: "import.quarantined", title: `${code} bị cách ly: tệp không an toàn hoặc sai kiểu`, link: "/imports", object_type: "import", object_id: id, actor_member_id: ctx.member.id, dedupe_key: `import:${id}:quarantined`, priority: "high", at });
        }
        return { code, jobId };
      });
      ctx.emit({ to: [ctx.member.id, ...notifyTo], type: "import.updated", data: { id } });
      if (!check.ok) return { status: 422, body: problem("FILE_REJECTED", ctx.traceId, `Tệp bị cách ly (${out.code}): ${check.reasons.map((r) => r.message).join("; ")}`, undefined, { import_id: id, import_code: out.code, reasons: check.reasons.map((r) => r.code) }, undefined, ctx.requestId) };
      const row = (await ctx.q<ImportRow>("SELECT * FROM imports WHERE id = $1", [id]))[0];
      const sc = await importScope(ctx);
      return { status: 202, body: { data: { import: (await serializeImports(ctx, sc, [row]))[0], job_id: out.jobId, status_url: out.jobId ? `/api/v1/jobs/${out.jobId}` : null }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------------ M05 nạp URL (chặn SSRF trước truy cập)
  app.post("/api/v1/imports/url", async (req, reply) =>
    withIdempotency(req, reply, "POST /imports/url", async () => {
      const ctx = req.ctx;
      const b = zUrlImport.parse(req.body ?? {});
      const p = await prepare(ctx, b);
      const key = `${ctx.member.id}:${idemKey(req)}`;
      const ref = urlRef(b.url);
      const requestHash = hashPayload({ kind: "url", url: b.url, classification: b.classification, owner: b.owner_id, space: p.space.id, target: b.target_document_id ?? null, checker: b.checker_id ?? null, name: b.name ?? null });
      const prev = (await ctx.q<ImportRow>("SELECT * FROM imports WHERE idempotency_key = $1", [key]))[0];
      if (prev) {
        if (prev.request_hash !== requestHash) throw new DomainError("IDEMPOTENCY_CONFLICT");
        const sc = await importScope(ctx);
        return { status: prev.state === "failed" ? 422 : 202, body: prev.state === "failed" ? problem("URL_BLOCKED", ctx.traceId, prev.reason ?? undefined, undefined, { import_id: prev.id, import_code: prev.code }) : { data: { import: (await serializeImports(ctx, sc, [prev]))[0], job_id: null, replay: true }, meta: ctx.meta() } };
      }
      // Kiểm tra TRƯỚC truy cập; mỗi bước chuyển hướng kiểm lại allowlist + DNS + IP lúc kết nối
      const fetched = safeFetch(b.url, { allowlist: ctx.setting("url_allowlist", []), dns: ctx.setting("demo_dns", {}), dnsConnect: (ctx.tenant.settings.demo_dns_connect as Record<string, string[]> | undefined) ?? undefined });
      const id = newId("imp");
      const at = ctx.nowIso();
      let bytes: Buffer | null = null;
      let check: ReturnType<typeof checkFile> | null = null;
      let objectKey: string | null = null;
      if (fetched.ok && fetched.final) {
        bytes = Buffer.from(fetched.final.body, "utf8");
        check = checkFile({ bytes, file_name: fetched.final.content_type === "text/markdown" ? "trang.md" : "trang.txt", declared_mime: null, max_bytes: Number(ctx.setting("max_file_mb", 20)) * 1024 * 1024 });
        objectKey = check.ok ? `t/${ctx.tenant.id}/imports/${id}/original` : `t/${ctx.tenant.id}/quarantine/${id}/original`;
        putObject(objectKey, bytes);
      }
      const blocked = !fetched.ok ? fetched.blocked : null;
      const scanFail = check && !check.ok ? check.reasons.map((r) => r.message).join("; ") : null;
      const notifyTo = [p.owner.id, p.checker?.id ?? ""].filter(Boolean);
      const out = await ctx.tx(async (q) => {
        const code = await nextCode(q, ctx.tenant.id, "IMP");
        for (const h of fetched.hops) {
          await q.query("INSERT INTO connector_calls (id, tenant_id, connector, operation, request_key, object_type, object_id, outcome, external_id, error, actor_id, created_at) VALUES ($1,$2,'web','fetch',$3,'import',$4,$5,NULL,$6,$7,$8)", [newId("ccl"), ctx.tenant.id, `${code}:hop${h.index}`, id, h.check === "ok" ? "ok" : "blocked", h.check === "ok" ? null : `${h.check}: ${h.message}`, ctx.member.id, at]);
        }
        const hopNote = fetched.hops.map((h) => `Bước ${h.index}: ${h.url_ref} → ${h.check === "ok" ? (h.status === 200 ? "đạt, đã tải" : `đạt, chuyển hướng ${h.status}`) : `CHẶN (${h.message})`}`).join(" | ");
        const state = blocked ? "failed" : scanFail ? "quarantined" : "queued";
        if (state !== "queued") {
          assertTransition("import", "queued", "scanning");
          assertTransition("import", "scanning", state);
        }
        const steps: ImportStep[] = [
          step(code, "receive", "done", 1, ref, at),
          step(code, "url_check", blocked ? "failed" : "done", 1, hopNote, at),
          step(code, "scan", blocked ? "skipped" : scanFail ? "failed" : "done", 1, blocked ? "Không truy cập URL bị chặn" : scanFail ?? `Kiểu thực tế ${check?.detected_mime}`, at),
          step(code, "extract", state === "queued" ? "pending" : "skipped", 1, null, at),
          step(code, "ocr", state === "queued" ? "pending" : "skipped", 1, null, at),
          step(code, "dedupe", state === "queued" ? "pending" : "skipped", 1, null, at),
          step(code, "index", state === "queued" ? "pending" : "skipped", 1, state === "queued" ? "Chỉ lập chỉ mục sau khi phát hành" : "Không lập chỉ mục", at)
        ];
        const reason = blocked ? `URL bị chặn trước khi truy cập: ${blocked.message}` : scanFail ? `Cách ly: ${scanFail}` : null;
        await q.query(
          `INSERT INTO imports (id, tenant_id, code, idempotency_key, request_hash, name, source_kind, source_ref, file_name, mime_declared, mime_detected, size_bytes, sha256, classification, owner_member_id, checker_member_id, space_id, target_document_id, acl_snapshot, state, steps, reason, artifacts, created_by, created_at, updated_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,'url',$7,NULL,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$23,1)`,
          [id, ctx.tenant.id, code, key, requestHash, b.name?.trim() || `Trang ${blocked?.host ?? fetched.hops[0]?.host ?? "web"}`, ref, fetched.final?.content_type ?? null, check?.detected_mime ?? null, bytes?.length ?? null, bytes ? fileHash(bytes) : null, b.classification, p.owner.id, p.checker?.id ?? null, p.space.id, p.target?.id ?? null, JSON.stringify(aclPlan(p.space, b.classification, p.owner.id, p.checker?.id ?? null, ctx.member.id)), state, JSON.stringify(steps), reason, JSON.stringify([...(objectKey ? [{ kind: "original", ref: objectKey, quarantined: Boolean(scanFail) }] : []), { kind: "request_meta", doc_type: b.doc_type ?? "knowledge", title: b.name ?? null, attempt: 1, hops: fetched.hops }]), ctx.member.id, at]
        );
        let jobId: string | null = null;
        if (state === "queued") {
          jobId = (await enqueueJob(q, { tenant_id: ctx.tenant.id, queue: "import", kind: "import.process", payload: { import_id: id }, dedupe_key: `import:${id}:v1`, correlation_id: ctx.traceId, run_after: at, created_by: ctx.member.id })).id;
          await ctx.audit(q, { action: "import.received", object_type: "import", object_id: id, summary: `Tiếp nhận ${code} từ ${ref}; ${fetched.hops.length} bước đều qua kiểm tra`, after: { hops: fetched.hops.map((h) => ({ host: h.host, check: h.check })) } });
          await ctx.outbox(q, { aggregate_type: "import", aggregate_id: id, type: "ImportReceived", payload: { import_id: id, code } });
          await notify(q, { tenant_id: ctx.tenant.id, member_ids: notifyTo, category: "import", kind: "import.assigned", title: `${code}: đợt nạp URL mới bạn phụ trách`, link: "/imports", object_type: "import", object_id: id, actor_member_id: ctx.member.id, dedupe_key: `import:${id}:assigned`, at });
        } else {
          await ctx.audit(q, { action: blocked ? "import.url_blocked" : "import.quarantined", object_type: "import", object_id: id, summary: `${code}: ${reason}`, outcome: "denied", after: { hops: fetched.hops.map((h) => ({ index: h.index, host: h.host, ips: h.ips, check: h.check })) } });
          await ctx.outbox(q, { aggregate_type: "import", aggregate_id: id, type: blocked ? "ImportBlocked" : "ImportQuarantined", payload: { import_id: id, code } });
        }
        return { code, jobId, state, reason };
      });
      ctx.emit({ to: [ctx.member.id, ...notifyTo], type: "import.updated", data: { id } });
      if (out.state !== "queued") {
        const pcode = blocked ? "URL_BLOCKED" : "FILE_REJECTED";
        return { status: 422, body: problem(pcode, ctx.traceId, `${out.code}: ${out.reason}`, undefined, { import_id: id, import_code: out.code, blocked_code: blocked?.code ?? null, hop: blocked?.hop ?? null, host: blocked?.host ?? null }, undefined, ctx.requestId) };
      }
      const row = (await ctx.q<ImportRow>("SELECT * FROM imports WHERE id = $1", [id]))[0];
      const sc = await importScope(ctx);
      return { status: 202, body: { data: { import: (await serializeImports(ctx, sc, [row]))[0], job_id: out.jobId, status_url: out.jobId ? `/api/v1/jobs/${out.jobId}` : null }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Tuỳ chọn cho M05: không gian nạp được, host URL được phép (không lộ DNS/IP), giới hạn kích thước, kiểu tệp nhận. */
  app.get("/api/v1/imports/options", async (req, reply) => {
    const ctx = req.ctx;
    const sc = await importScope(ctx);
    const spaces = [...sc.spaces.values()].filter((s) => spaceReadable(sc.snap, ctx.principal, s)).map((s) => ({ id: s.id, code: s.code, name: s.name, default_classification: s.default_classification }));
    const canCreate = ctx.has("import.create");
    return sendOk(reply, {
      can_create: canCreate, reason: canCreate ? null : "Vai trò của bạn không có quyền nạp nguồn",
      spaces: canCreate ? spaces : [], url_allowlist: canCreate ? ctx.setting("url_allowlist", []) : [], max_file_mb: Number(ctx.setting("max_file_mb", 20)),
      accepted: [{ ext: "pdf", mime: "application/pdf" }, { ext: "docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }, { ext: "txt", mime: "text/plain" }, { ext: "md", mime: "text/markdown" }, { ext: "png", mime: "image/png" }, { ext: "jpg", mime: "image/jpeg" }],
      default_checker: ctx.has("import.review") ? { id: ctx.member.id, display_name: ctx.member.display_name } : null,
      ocr_connected: false, ocr_note: "Dịch vụ OCR chưa kết nối: ảnh/PDF scan được ghi THIẾU để kiểm tra thủ công, không đoán nội dung"
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  // ------------------------------------------------------------------ M06 theo dõi xử lý
  app.get("/api/v1/imports", async (req, reply) => {
    const ctx = req.ctx;
    const f = z.object({ state: z.string().max(20).optional(), attention: z.enum(["0", "1"]).optional(), owner: z.string().max(80).optional(), source: z.string().max(20).optional(), q: z.string().max(120).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(100).optional() }).parse(req.query ?? {});
    const sc = await importScope(ctx);
    const all = (await ctx.q<ImportRow>("SELECT * FROM imports ORDER BY updated_at DESC, code DESC")).filter((r) => canSeeImport(ctx, sc, r));
    const summary: Record<string, number> = {};
    for (const r of all) summary[r.state] = (summary[r.state] ?? 0) + 1;
    let rows = all;
    if (f.q?.trim()) rows = rows.filter((r) => fold(`${r.code} ${r.name} ${r.file_name ?? ""}`).includes(fold(f.q!)));
    if (f.state) rows = rows.filter((r) => r.state === f.state);
    if (f.attention === "1") rows = rows.filter((r) => ATTENTION.includes(r.state));
    if (f.owner) rows = rows.filter((r) => r.owner_member_id === f.owner);
    if (f.source) rows = rows.filter((r) => r.source_kind === f.source);
    const { items, page } = pageOf(rows, f.cursor, f.limit ?? 25, `imports:${ctx.member.id}:${hashPayload({ ...f, cursor: null, limit: null })}`, 100);
    const data = await serializeImports(ctx, sc, items);
    const firstAttention = all.find((r) => ATTENTION.includes(r.state));
    return sendOk(reply, { items: data, summary, attention_total: all.filter((r) => ATTENTION.includes(r.state)).length, first_attention: firstAttention ? { id: firstAttention.id, code: firstAttention.code, state: firstAttention.state } : null, can_create: ctx.has("import.create") }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }), { page });
  });

  app.get("/api/v1/imports/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const { row, scope } = await loadImport(ctx, id);
    const [item] = await serializeImports(ctx, scope, [row]);
    const meta = row.artifacts.find((a) => a.kind === "request_meta") as { hops?: unknown[]; doc_type?: string } | undefined;
    const artifacts = row.artifacts.filter((a) => a.kind === "original" || a.kind === "extraction").map((a) => ({ kind: a.kind, label: a.kind === "original" ? (a.quarantined ? "Bản gốc (vùng cách ly)" : "Bản gốc") : "Bản trích xuất (lưu riêng, không ghi đè bản gốc)", quarantined: Boolean(a.quarantined) }));
    return sendOk(reply, { ...item, artifacts, hops: meta?.hops ?? [], doc_type: meta?.doc_type ?? null, doc_type_label: meta?.doc_type ? DOC_TYPE[meta.doc_type] ?? meta.doc_type : null, acl_snapshot: row.acl_snapshot }, ctx.meta({ as_of: iso(row.updated_at) }));
  });

  app.post("/api/v1/imports/:id/cancel", async (req, reply) =>
    withIdempotency(req, reply, "POST /imports/:id/cancel", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const b = z.strictObject({ reason: zReason, expected_version: zExpectedVersion }).parse(req.body ?? {});
      const { row, scope } = await loadImport(ctx, id);
      const [item] = await serializeImports(ctx, scope, [row]);
      if (!item.actions.cancel.allowed) throw new DomainError(item.actions.cancel.reason?.startsWith("Chỉ") ? "SCOPE_DENIED" : "CONFLICT", item.actions.cancel.reason ?? "Không huỷ được");
      assertVersion(row.version, b.expected_version, "Đợt nạp");
      // Ghi rõ artifact đã tạo để người phụ trách xử lý (không xoá tài liệu/bản nháp đã tạo)
      const created: string[] = [];
      if (row.artifacts.some((a) => a.kind === "original")) created.push("Bản gốc trong kho lưu trữ");
      if (row.artifacts.some((a) => a.kind === "extraction")) created.push("Bản trích xuất");
      if (row.document_id && item.document?.code) created.push(`Tài liệu ${item.document.code}${item.version ? ` bản ${item.version.label} (nháp, giữ lại)` : ""}`);
      const at = ctx.nowIso();
      await ctx.tx(async (q) => {
        assertTransition("import", row.state, "cancelled");
        const steps = row.steps.map((s) => (s.state === "pending" || s.state === "running" ? { ...s, state: "skipped" as const, note: "Huỷ đợt nạp" } : s));
        const upd = await q.query("UPDATE imports SET state = 'cancelled', steps = $3, reason = $4, updated_at = $5, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [row.id, b.expected_version, JSON.stringify(steps), `Đã huỷ: ${b.reason}${created.length ? `. Đã tạo trước khi huỷ: ${created.join(", ")}` : ""}`, at]);
        if (!upd.rows.length) throw new DomainError("VERSION_CONFLICT", "Đợt nạp vừa thay đổi", { currentVersion: row.version });
        await ctx.audit(q, { action: "import.cancelled", object_type: "import", object_id: row.id, summary: `Huỷ ${row.code}`, reason: b.reason, after: { artifacts_created: created } });
        await ctx.outbox(q, { aggregate_type: "import", aggregate_id: row.id, aggregate_version: row.version + 1, type: "ImportCancelled", payload: { import_id: row.id } });
      });
      ctx.emit({ to: [ctx.member.id, row.owner_member_id, row.checker_member_id ?? ""].filter(Boolean), type: "import.updated", data: { id: row.id } });
      return { status: 200, body: { data: { id: row.id, state: "cancelled", artifacts_created: created }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/imports/:id/retry", async (req, reply) =>
    withIdempotency(req, reply, "POST /imports/:id/retry", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: zExpectedVersion }).parse(req.body ?? {});
      const { row, scope } = await loadImport(ctx, id);
      const [item] = await serializeImports(ctx, scope, [row]);
      if (!item.actions.retry.allowed) throw new DomainError(item.actions.retry.reason?.startsWith("Chỉ người") ? "SCOPE_DENIED" : "CONFLICT", item.actions.retry.reason ?? "Không thử lại được");
      assertVersion(row.version, b.expected_version, "Đợt nạp");
      const at = ctx.nowIso();
      const attempt = Number(row.artifacts.find((a) => a.kind === "request_meta")?.attempt ?? 1) + 1;
      const jobId = await ctx.tx(async (q) => {
        assertTransition("import", "failed", "queued");
        const artifacts = row.artifacts.map((a) => (a.kind === "request_meta" ? { ...a, attempt } : a));
        let steps = setStep(row.steps, row.code, "extract", "pending", attempt, `Thử lại lần ${attempt}`, at);
        steps = setStep(steps, row.code, "index", "pending", attempt, "Chỉ lập chỉ mục sau khi phát hành", at);
        const upd = await q.query("UPDATE imports SET state = 'queued', steps = $3, artifacts = $4, reason = NULL, updated_at = $5, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version", [row.id, b.expected_version, JSON.stringify(steps), JSON.stringify(artifacts), at]);
        if (!upd.rows.length) throw new DomainError("VERSION_CONFLICT", "Đợt nạp vừa thay đổi", { currentVersion: row.version });
        // Khoá chống trùng theo phiên bản đợt nạp: bấm lặp cùng phiên bản không tạo job thứ hai
        const j = await enqueueJob(q, { tenant_id: ctx.tenant.id, queue: "import", kind: "import.process", payload: { import_id: row.id }, dedupe_key: `import:${row.id}:v${row.version + 1}`, correlation_id: ctx.traceId, run_after: at, created_by: ctx.member.id });
        await ctx.audit(q, { action: "import.retried", object_type: "import", object_id: row.id, summary: `Thử lại ${row.code} (lần ${attempt})` });
        return j.id;
      });
      ctx.emit({ to: [ctx.member.id], type: "import.updated", data: { id: row.id } });
      return { status: 202, body: { data: { id: row.id, state: "queued", job_id: jobId, status_url: `/api/v1/jobs/${jobId}`, attempt }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------------ M07 kiểm tra OCR và nguồn
  app.get("/api/v1/imports/:id/extraction", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const { row, scope } = await loadImport(ctx, id);
    const [item] = await serializeImports(ctx, scope, [row]);
    const docId = row.document_id;
    let doc: DocRow | null = null;
    type VersionFull = { id: string; label: string; content: string; content_state: string; processing_state: string; revision: number; content_hash: string; author_member_id: string | null };
    let version: VersionFull | null = null;
    if (docId) {
      doc = await requireDocument(ctx, docId, "read");
      if (row.version_id) {
        version = (await ctx.q<VersionFull>("SELECT id, label, content, content_state, processing_state, revision, content_hash, author_member_id FROM document_versions WHERE id = $1", [row.version_id]))[0] ?? null;
        if (version && version.content_state !== "current" && !(await canSeeNonCurrent(ctx, doc, version.author_member_id))) throw new DomainError("NOT_FOUND");
      }
    }
    const gaps = await ctx.q<{ id: string; page: number | null; bbox: { x: number; y: number; w: number; h: number } | null; field_label: string; reason: string; status: string; resolved_value: string | null; resolved_by: string | null; resolved_at: string | null; evidence_ref: string | null; created_at: string }>("SELECT id, page, bbox, field_label, reason, status, resolved_value, resolved_by, resolved_at, evidence_ref, created_at FROM extraction_gaps WHERE import_id = $1 OR ($2::text IS NOT NULL AND version_id = $2) ORDER BY page NULLS LAST, created_at", [row.id, row.version_id]);
    const src = row.source_artifact_id ? (await ctx.q<{ id: string; kind: string; file_name: string | null; mime: string | null; size_bytes: number | null; sha256: string; original_object_key: string | null; extraction_object_key: string | null; created_at: string }>("SELECT id, kind, file_name, mime, size_bytes, sha256, original_object_key, extraction_object_key, created_at FROM source_artifacts WHERE id = $1", [row.source_artifact_id]))[0] : null;
    const text = version?.content ?? "";
    const sections = text ? splitSections(text).map((s) => ({ section_path: s.section_path, title: s.section_title, page: s.page, text: renderGaps(s.text) })) : [];
    const pages = [...new Set(sections.map((s) => s.page).filter((p): p is number => p !== null))].sort((a, b) => a - b);
    const people = await membersLite(ctx, [row.checker_member_id, ...gaps.map((g) => g.resolved_by)]);
    const isChecker = row.checker_member_id === ctx.member.id;
    const docActs = doc ? { edit: decide(scope.snap, ctx.principal, doc, "edit").allowed, review: decide(scope.snap, ctx.principal, doc, "review").allowed } : { edit: false, review: false };
    const resolveReason = !ctx.has("import.review") ? "Cần vai trò kiểm tra nạp nguồn (import.review)" : !(isChecker || docActs.edit || docActs.review) ? "Chỉ người kiểm tra được giao hoặc người biên soạn/duyệt tài liệu được xác nhận" : null;
    const openGaps = gaps.filter((g) => g.status === "open");
    const confirmReason = resolveReason ?? (!version ? "Chưa có bản nháp để xác nhận" : version.content_state !== "draft" ? "Bản đã gửi duyệt; không sửa trực tiếp" : openGaps.length ? `Còn ${openGaps.length} chỗ thiếu chưa xử lý` : !["review", "blocked"].includes(row.state) ? `Đợt nạp đang ở trạng thái "${IMPORT_STATE[row.state]?.label ?? row.state}"` : null);
    // Tóm tắt TẤT ĐỊNH: liệt kê phần thiếu, không suy đoán giá trị (AC10)
    const summary = [
      `${sections.length} mục trích xuất${pages.length ? ` trên ${pages.length} trang có đánh dấu` : ""}.`,
      ...gaps.map((g) => g.status === "open" ? `Thiếu: ${g.field_label}${g.page ? ` (trang ${g.page})` : ""}. Chưa có dữ liệu đáng tin; không tự điền.` : g.status === "accepted_missing" ? `Giữ thiếu: ${g.field_label}${g.page ? ` (trang ${g.page})` : ""}; cần bổ sung bản gốc.` : `Đã nhập tay có bằng chứng: ${g.field_label}${g.page ? ` (trang ${g.page})` : ""}.`)
    ];
    return sendOk(reply, {
      import: item,
      document: doc ? { id: doc.id, code: doc.code, title: doc.title, classification: doc.classification } : null,
      version: version ? { id: version.id, label: version.label, content_state: version.content_state, processing_state: version.processing_state, revision: version.revision, content_hash: version.content_hash } : null,
      original: src ? { kind: src.kind, file_name: src.file_name, mime: src.mime, size_bytes: src.size_bytes, sha256: src.sha256, stored: Boolean(src.original_object_key), extraction_stored: Boolean(src.extraction_object_key), received_at: iso(src.created_at) } : row.file_name ? { kind: row.source_kind, file_name: row.file_name, mime: row.mime_detected, size_bytes: row.size_bytes, sha256: row.sha256, stored: row.artifacts.some((a) => a.kind === "original"), extraction_stored: false, received_at: iso(row.created_at) } : null,
      pages, page_count: pages.length ? Math.max(...pages) : null, page_count_reason: pages.length ? null : "Chưa xác định số trang từ bản trích xuất",
      sections,
      gaps: gaps.map((g) => ({ ...g, resolved_at: iso(g.resolved_at), created_at: iso(g.created_at), resolved_by: lite(people, g.resolved_by) })),
      summary,
      checker: lite(people, row.checker_member_id),
      permissions: { resolve: { allowed: !resolveReason, reason: resolveReason }, confirm: { allowed: !confirmReason, reason: confirmReason } }
    }, ctx.meta({ as_of: iso(row.updated_at), completeness: openGaps.length ? "partial" : "complete", missing_reasons: Object.fromEntries(openGaps.map((g) => [g.field_label, "OCR không đọc được; chưa có dữ liệu đáng tin"])), warnings: openGaps.length ? ["Bản trích xuất còn chỗ thiếu: không dùng để trả lời AI và không tự điền"] : [] }));
  });

  async function requireChecker(ctx: Ctx, row: ImportRow, scope: ImportScope): Promise<DocRow> {
    ctx.require("import.review");
    if (!row.document_id) throw new DomainError("CONFLICT", "Đợt nạp chưa tạo bản nháp");
    const doc = await requireDocument(ctx, row.document_id, "read");
    const ok = row.checker_member_id === ctx.member.id || decide(scope.snap, ctx.principal, doc, "edit").allowed || decide(scope.snap, ctx.principal, doc, "review").allowed;
    if (!ok) throw new DomainError("SCOPE_DENIED", "Chỉ người kiểm tra được giao hoặc người biên soạn/duyệt tài liệu được xác nhận phần trích xuất");
    return doc;
  }

  app.post("/api/v1/imports/:id/gaps/:gap/resolve", async (req, reply) =>
    withIdempotency(req, reply, "POST /imports/:id/gaps/:gap/resolve", async () => {
      const ctx = req.ctx;
      const { id, gap } = req.params as { id: string; gap: string };
      const b = zResolveGap.parse(req.body ?? {});
      const { row, scope } = await loadImport(ctx, id);
      await requireChecker(ctx, row, scope);
      const g = (await ctx.q<{ id: string; status: string; field_label: string; page: number | null; bbox: unknown }>("SELECT id, status, field_label, page, bbox FROM extraction_gaps WHERE id = $1 AND (import_id = $2 OR version_id = $3)", [gap, row.id, row.version_id ?? ""]))[0];
      if (!g) throw new DomainError("NOT_FOUND");
      if (g.status !== "open") throw new DomainError("ALREADY_DECIDED", "Chỗ thiếu này đã được xử lý");
      assertVersion(row.version, b.expected_version, "Đợt nạp");
      if (b.action === "manual_value") {
        const fe: Record<string, string> = {};
        if (!b.value?.trim()) fe.value = "Nhập giá trị đọc từ bản gốc";
        if (!b.evidence_ref || b.evidence_ref.trim().length < 5) fe.evidence_ref = "Giá trị nhập tay phải có bằng chứng (vị trí bản gốc, biên bản đối chiếu, tệp đính kèm)";
        if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Giá trị nhập tay cần kèm bằng chứng đối chiếu bản gốc", { fieldErrors: fe });
      }
      const at = ctx.nowIso();
      await ctx.tx(async (q) => {
        const st = b.action === "manual_value" ? "resolved_manual" : "accepted_missing";
        // Giữ nguyên trang + toạ độ; chỉ ghi giá trị khi có bằng chứng (AC10)
        const upd = await q.query("UPDATE extraction_gaps SET status = $2, resolved_value = $3, resolved_by = $4, resolved_at = $5, evidence_ref = $6 WHERE id = $1 AND status = 'open' RETURNING id", [g.id, st, b.action === "manual_value" ? b.value!.trim() : null, ctx.member.id, at, b.action === "manual_value" ? b.evidence_ref!.trim() : b.note?.trim() || null]);
        if (!upd.rows.length) throw new DomainError("ALREADY_DECIDED", "Chỗ thiếu này đã được xử lý");
        await q.query("UPDATE imports SET updated_at = $2, version = version + 1 WHERE id = $1", [row.id, at]);
        await ctx.audit(q, { action: b.action === "manual_value" ? "extraction.manual_value" : "extraction.accept_missing", object_type: "import", object_id: row.id, summary: b.action === "manual_value" ? `Nhập tay "${g.field_label}"${g.page ? ` trang ${g.page}` : ""} có bằng chứng` : `Giữ thiếu "${g.field_label}"${g.page ? ` trang ${g.page}` : ""}, cần bổ sung`, reason: b.note ?? null, after: { gap_id: g.id, page: g.page, bbox: g.bbox, evidence_ref: b.evidence_ref ?? null } });
      });
      ctx.emit({ to: [ctx.member.id, row.owner_member_id], type: "import.updated", data: { id: row.id } });
      return { status: 200, body: { data: { gap_id: g.id, status: b.action === "manual_value" ? "resolved_manual" : "accepted_missing", page: g.page, bbox: g.bbox }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Xác nhận bản trích xuất: áp giá trị nhập tay (có bằng chứng) vào bản NHÁP, giữ đánh dấu cho phần còn thiếu; không phát hành. */
  app.post("/api/v1/imports/:id/confirm", async (req, reply) =>
    withIdempotency(req, reply, "POST /imports/:id/confirm", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: zExpectedVersion, note: z.string().trim().max(1000).optional() }).parse(req.body ?? {});
      const { row, scope } = await loadImport(ctx, id);
      const doc = await requireChecker(ctx, row, scope);
      assertVersion(row.version, b.expected_version, "Đợt nạp");
      if (!["review", "blocked"].includes(row.state)) throw new DomainError("CONFLICT", `Đợt nạp đang ở trạng thái "${IMPORT_STATE[row.state]?.label ?? row.state}"`);
      const v = row.version_id ? (await ctx.q<{ id: string; content: string; content_state: string; processing_state: string; revision: number; label: string }>("SELECT id, content, content_state, processing_state, revision, label FROM document_versions WHERE id = $1", [row.version_id]))[0] : null;
      if (!v) throw new DomainError("CONFLICT", "Đợt nạp chưa có bản nháp");
      if (v.content_state !== "draft") throw new DomainError("CONFLICT", `Bản ${v.label} không còn là nháp; mọi thay đổi phải tạo phiên bản mới`);
      const gaps = await ctx.q<{ id: string; field_label: string; page: number | null; status: string; resolved_value: string | null; evidence_ref: string | null }>("SELECT id, field_label, page, status, resolved_value, evidence_ref FROM extraction_gaps WHERE import_id = $1 OR version_id = $2", [row.id, v.id]);
      const open = gaps.filter((g) => g.status === "open");
      if (open.length) throw new DomainError("GATE_FAILED", `Còn ${open.length} chỗ thiếu chưa xử lý; không tự điền`, { context: { missing: open.map((g) => ({ key: g.id, label: `${g.field_label}${g.page ? ` (trang ${g.page})` : ""}` })) } });
      // Áp giá trị nhập tay đúng vị trí đánh dấu (khớp nhãn); phần "giữ thiếu" để nguyên đánh dấu
      let content = v.content;
      for (const g of gaps.filter((x) => x.status === "resolved_manual")) {
        const re = new RegExp(`\\[\\[THIẾU:\\s*${g.field_label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^\\]]*\\]\\]`);
        content = content.replace(re, `${g.resolved_value} (nhập tay, đối chiếu bản gốc: ${g.evidence_ref})`);
      }
      const at = ctx.nowIso();
      const newHash = versionHash(content);
      await ctx.tx(async (q) => {
        const upd = await q.query("UPDATE imports SET state = 'ready', steps = $3, reason = $4, updated_at = $5, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [row.id, b.expected_version, JSON.stringify(setStep(row.steps, row.code, "ocr", "done", 1, `Đã kiểm tra thủ công bởi ${ctx.member.display_name}`, at)), gaps.some((g) => g.status === "accepted_missing") ? "Đã xác nhận; còn phần giữ thiếu cần bổ sung bản gốc" : null, at]);
        if (!upd.rows.length) throw new DomainError("VERSION_CONFLICT", "Đợt nạp vừa thay đổi", { currentVersion: row.version });
        assertTransition("import", row.state, "ready");
        await q.query("UPDATE document_versions SET content = $2, content_hash = $3, revision = CASE WHEN content_hash = $3 THEN revision ELSE revision + 1 END, processing_state = 'ready', processing_note = $4, updated_at = $5 WHERE id = $1 AND content_state = 'draft'", [v.id, content, newHash, `Trích xuất đã được ${ctx.member.display_name} xác nhận`, at]);
        await ctx.audit(q, { action: "extraction.confirmed", object_type: "import", object_id: row.id, summary: `Xác nhận bản trích xuất ${row.code} cho ${doc.code} ${v.label}`, reason: b.note ?? null, after: { version_id: v.id, manual: gaps.filter((g) => g.status === "resolved_manual").length, kept_missing: gaps.filter((g) => g.status === "accepted_missing").length } });
        await ctx.outbox(q, { aggregate_type: "import", aggregate_id: row.id, aggregate_version: row.version + 1, type: "ImportReady", payload: { import_id: row.id, document_id: doc.id, version_id: v.id } });
      });
      ctx.emit({ to: [ctx.member.id, row.owner_member_id], type: "import.updated", data: { id: row.id } });
      ctx.emit({ to: [ctx.member.id, row.owner_member_id], type: "version.updated", data: { id: v.id, document_id: doc.id } });
      return { status: 200, body: { data: { id: row.id, state: "ready", version_id: v.id, content_hash: newHash, document_id: doc.id }, meta: ctx.meta({ warnings: ["Bản nháp chưa phát hành; cần gửi duyệt theo quy trình"] }) } };
    }, { required: true })
  );

  // ------------------------------------------------------------------ M08 đối chiếu trùng
  app.get("/api/v1/duplicates", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("duplicate.resolve", "import.review");
    const f = z.object({ status: z.enum(["open", "linked", "kept_separate", "dismissed", "all"]).optional(), suggestion: z.enum(["link", "keep_separate", "verify"]).optional() }).parse(req.query ?? {});
    const sc = await importScope(ctx);
    const rows = await ctx.q<{ id: string; code: string; label: string; import_id: string | null; source_artifact_id: string | null; candidate_document_id: string | null; candidate_version_id: string | null; match_kind: string; similarity: string | null; acl_differs: boolean; suggestion: string; status: string; resolution_note: string | null; resolved_by: string | null; resolved_at: string | null; created_at: string; version: number }>("SELECT * FROM duplicate_candidates ORDER BY code");
    const imports = new Map((await ctx.q<ImportRow>("SELECT * FROM imports WHERE id = ANY($1)", [rows.map((r) => r.import_id).filter(Boolean)])).map((r) => [r.id, r]));
    // Chỉ hiện cặp mà tài liệu chuẩn (nếu có) và đợt nạp (nếu có) nằm trong quyền xem
    const visible = rows.filter((r) => (!r.candidate_document_id || sc.readable.has(r.candidate_document_id)) && (!r.import_id || (imports.has(r.import_id) && canSeeImport(ctx, sc, imports.get(r.import_id)!))));
    const srcs = await ctx.q<{ id: string; kind: string; file_name: string | null; mime: string | null; size_bytes: number | null; sha256: string; acl_snapshot: { subject: string; action: string }[]; created_by: string; created_at: string; document_id: string | null }>("SELECT id, kind, file_name, mime, size_bytes, sha256, acl_snapshot, created_by, created_at, document_id FROM source_artifacts WHERE id = ANY($1)", [visible.map((r) => r.source_artifact_id).filter(Boolean)]);
    const vers = await ctx.q<{ id: string; label: string; content_hash: string; content_state: string }>("SELECT id, label, content_hash, content_state FROM document_versions WHERE id = ANY($1)", [visible.map((r) => r.candidate_version_id).filter(Boolean)]);
    const docIds = [...new Set(visible.map((r) => r.candidate_document_id).filter(Boolean))] as string[];
    const grants = docIds.length ? await ctx.q<{ resource_type: string; resource_id: string; subject_type: string; subject_id: string; action: string; effect: string }>("SELECT resource_type, resource_id, subject_type, subject_id, action, effect FROM acl_grants WHERE revoked_at IS NULL AND action IN ('read','manage') AND ((resource_type = 'document' AND resource_id = ANY($1)) OR (resource_type = 'space' AND resource_id = ANY($2)))", [docIds, docIds.map((d) => sc.docs.get(d)!.space_id)]) : [];
    const orgs = new Map((await ctx.q<{ id: string; name: string }>("SELECT id, name FROM org_units")).map((o) => [o.id, o.name]));
    const people = await membersLite(ctx, [...visible.map((r) => r.resolved_by), ...srcs.map((s) => s.created_by), ...grants.filter((g) => g.subject_type === "member").map((g) => g.subject_id), ...srcs.flatMap((s) => (s.acl_snapshot ?? []).map((a) => String(a.subject).replace(/^member:/, "")))]);
    const label = (t: string, id: string) => (t === "org" ? orgs.get(id) ?? "Đơn vị" : t === "member" ? people.get(id)?.display_name ?? "Thành viên" : t === "role" ? `Vai trò ${id}` : t === "space" ? sc.spaces.get(id)?.name ?? "Không gian" : t === "agent" ? `Agent ${id}` : "Mọi thành viên");
    const subj = (s: string) => {
      if (s.startsWith("member:")) return label("member", s.slice(7));
      if (s.startsWith("space:")) return `Không gian ${label("space", s.slice(6))}`;
      if (s.startsWith("org_")) return label("org", s);
      return s;
    };
    const items = visible
      .filter((r) => (f.status && f.status !== "all" ? r.status === f.status : f.status === "all" ? true : true))
      .filter((r) => !f.suggestion || r.suggestion === f.suggestion)
      .map((r) => {
        const s = srcs.find((x) => x.id === r.source_artifact_id);
        const v = vers.find((x) => x.id === r.candidate_version_id);
        const d = r.candidate_document_id ? sc.docs.get(r.candidate_document_id) : null;
        const imp = r.import_id ? imports.get(r.import_id) : null;
        const mine = r.status === "open";
        const canResolve = ctx.has("duplicate.resolve");
        return {
          id: r.id, code: r.code, label: r.label, match_kind: r.match_kind, similarity: r.similarity === null ? null : Number(r.similarity), acl_differs: r.acl_differs, suggestion: r.suggestion, status: r.status,
          hash_equal: Boolean(s && v && s.sha256 === v.content_hash),
          source: s ? { id: s.id, kind: s.kind, file_name: s.file_name, mime: s.mime, size_bytes: s.size_bytes, sha256: s.sha256, received_at: iso(s.created_at), received_by: lite(people, s.created_by), acl: (s.acl_snapshot ?? []).map((a) => ({ subject: subj(String(a.subject)), action: a.action })) } : null,
          import: imp ? { id: imp.id, code: imp.code, state: imp.state, classification: imp.classification, space: imp.space_id ? sc.spaces.get(imp.space_id)?.name ?? null : null } : null,
          candidate: d ? { document_id: d.id, code: d.code, title: d.title, classification: d.classification, space: sc.spaces.get(d.space_id)?.name ?? null, version: v ? { id: v.id, label: v.label, content_hash: v.content_hash, content_state: v.content_state } : null, acl: grants.filter((g) => (g.resource_type === "document" && g.resource_id === d.id) || (g.resource_type === "space" && g.resource_id === d.space_id)).map((g) => ({ subject: label(g.subject_type, g.subject_id), action: g.action, effect: g.effect, via: g.resource_type === "space" ? "Không gian" : "Tài liệu" })) } : null,
          resolution_note: r.resolution_note, resolved_by: lite(people, r.resolved_by), resolved_at: iso(r.resolved_at), created_at: iso(r.created_at), row_version: r.version,
          decisions: { link: { allowed: mine && canResolve && Boolean(d), reason: !canResolve ? "Cần quyền đối chiếu trùng" : !mine ? "Đã có quyết định" : !d ? "Chưa có tài liệu chuẩn để liên kết" : null }, keep_separate: { allowed: mine && canResolve, reason: !canResolve ? "Cần quyền đối chiếu trùng" : !mine ? "Đã có quyết định" : null }, dismiss: { allowed: mine && canResolve && !imp, reason: !canResolve ? "Cần quyền đối chiếu trùng" : !mine ? "Đã có quyết định" : imp ? "Đợt nạp đang chờ: chọn liên kết hoặc giữ riêng" : null } }
        };
      });
    const summary = { open: visible.filter((r) => r.status === "open").length, total: visible.length };
    return sendOk(reply, { items, summary, can_resolve: ctx.has("duplicate.resolve") }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", warnings: ["Cùng hash chưa đủ để gộp quyền: quyền đọc của từng nguồn giữ riêng"] }));
  });

  app.post("/api/v1/duplicates/:id/resolve", async (req, reply) =>
    withIdempotency(req, reply, "POST /duplicates/:id/resolve", async () => {
      const ctx = req.ctx;
      ctx.require("duplicate.resolve");
      const { id } = req.params as { id: string };
      const b = zResolveDup.parse(req.body ?? {});
      const r = (await ctx.q<{ id: string; code: string; import_id: string | null; source_artifact_id: string | null; candidate_document_id: string | null; candidate_version_id: string | null; status: string; version: number }>("SELECT id, code, import_id, source_artifact_id, candidate_document_id, candidate_version_id, status, version FROM duplicate_candidates WHERE id = $1 OR code = $1", [id]))[0];
      if (!r) throw new DomainError("NOT_FOUND");
      const doc = r.candidate_document_id ? await requireDocument(ctx, r.candidate_document_id, "read") : null;
      let imp: ImportRow | null = null;
      if (r.import_id) imp = (await loadImport(ctx, r.import_id)).row;
      if (r.status !== "open") throw new DomainError("ALREADY_DECIDED", "Cặp trùng này đã có quyết định");
      assertVersion(r.version, b.expected_version, "Cặp trùng");
      if (b.decision === "link" && !doc) throw new DomainError("VALIDATION_FAILED", "Không có tài liệu chuẩn để liên kết", { fieldErrors: { decision: "Chọn giữ riêng hoặc bỏ gợi ý" } });
      if (b.decision === "dismiss" && imp) throw new DomainError("VALIDATION_FAILED", "Đợt nạp đang chờ quyết định: chọn liên kết hoặc giữ riêng", { fieldErrors: { decision: "Chọn liên kết hoặc giữ riêng" } });
      const at = ctx.nowIso();
      const status = b.decision === "link" ? "linked" : b.decision === "keep_separate" ? "kept_separate" : "dismissed";
      const aclKey = (g: { id: string }[]) => g.map((x) => x.id).sort().join(",");
      const before = doc ? await ctx.q<{ id: string }>("SELECT id FROM acl_grants WHERE resource_type = 'document' AND resource_id = $1 AND revoked_at IS NULL", [doc.id]) : [];
      const out = await ctx.tx(async (q) => {
        const upd = await q.query("UPDATE duplicate_candidates SET status = $3, resolution_note = $4, resolved_by = $5, resolved_at = $6, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'open' RETURNING id", [r.id, b.expected_version, status, b.reason, ctx.member.id, at]);
        if (!upd.rows.length) throw new DomainError("VERSION_CONFLICT", "Cặp trùng vừa được xử lý bởi người khác", { currentVersion: r.version });
        let importOutcome: string | null = null;
        if (imp) {
          if (b.decision === "link") {
            // Liên kết: KHÔNG tạo bản trùng, KHÔNG đổi quyền tài liệu chuẩn hay ACL snapshot của nguồn tải lên; provenance giữ nguyên
            const cur = (await q.query<ImportRow>("SELECT * FROM imports WHERE id = $1 FOR UPDATE", [imp.id])).rows[0];
            if (cur.state !== "review") throw new DomainError("CONFLICT", "Đợt nạp không còn chờ quyết định trùng");
            assertTransition("import", "review", "ready");
            const steps = setStep(setStep(cur.steps, cur.code, "dedupe", "done", 1, `Liên kết với ${doc!.code} (${r.code}); quyền mỗi nguồn giữ riêng`, at), cur.code, "index", "skipped", 1, "Không tạo bản trùng", at);
            await q.query("UPDATE imports SET state = 'ready', steps = $2, reason = $3, document_id = $4, updated_at = $5, version = version + 1 WHERE id = $1", [cur.id, JSON.stringify(steps), `Đã liên kết với ${doc!.code} (${r.code}); không tạo bản trùng, quyền của từng nguồn giữ riêng`, doc!.id, at]);
            importOutcome = "linked";
          } else {
            const res = await processImport(q, ctx.tenant.id, imp.id, at, { skipDuplicate: true });
            importOutcome = res.outcome;
          }
        }
        const after = doc ? (await q.query<{ id: string }>("SELECT id FROM acl_grants WHERE resource_type = 'document' AND resource_id = $1 AND revoked_at IS NULL", [doc.id])).rows : [];
        if (aclKey(before) !== aclKey(after)) throw new DomainError("CONFLICT", "Phát hiện thay đổi quyền khi xử lý trùng; đã huỷ thao tác");
        await ctx.audit(q, { action: `duplicate.${status}`, object_type: "duplicate", object_id: r.id, summary: `${r.code}: ${b.decision === "link" ? `liên kết với ${doc?.code}` : b.decision === "keep_separate" ? "giữ riêng" : "bỏ gợi ý"}; không hợp nhất quyền`, reason: b.reason, before: { status: "open", acl_grants: before.length }, after: { status, acl_grants: after.length, source_artifact_id: r.source_artifact_id, candidate_version_id: r.candidate_version_id, import_outcome: importOutcome } });
        await ctx.outbox(q, { aggregate_type: "duplicate", aggregate_id: r.id, aggregate_version: r.version + 1, type: "DuplicateResolved", payload: { duplicate_id: r.id, decision: b.decision } });
        return { importOutcome };
      });
      ctx.emit({ to: [ctx.member.id, imp?.owner_member_id ?? ""].filter(Boolean), type: "import.updated", data: { id: imp?.id ?? r.id } });
      const finalImport = imp ? (await ctx.q<{ document_id: string | null; state: string }>("SELECT document_id, state FROM imports WHERE id = $1", [imp.id]))[0] : null;
      return { status: 200, body: { data: { id: r.id, status, acl_changed: false, import_outcome: out.importOutcome, import_state: finalImport?.state ?? null, document_id: finalImport?.document_id ?? doc?.id ?? null }, meta: ctx.meta() } };
    }, { required: true })
  );
}
