/**
 * Đường ống nạp tài liệu của G1 (đặc tả mục 4, 13; AC06, AC08, AC09, AC10, AC11):
 *   tiếp nhận → quét (MIME/kích thước/mã độc, cách ly nếu lỗi) → trích xuất/OCR (chỗ thiếu ghi THIẾU, không đoán)
 *   → đối chiếu trùng (chỉ trong tài liệu người nạp đọc được; cùng hash KHÔNG gộp quyền) → tạo bản NHÁP (không phát hành, không lập chỉ mục).
 * Nguồn kết nối (Drive mô phỏng): nội dung đổi → bản ỨNG VIÊN nháp, KHÔNG ghi đè bản đã duyệt; mất quyền nguồn → chặn phục vụ
 * qua recordRevocation(kind "source_access_lost").
 * Mọi hàm nhận `q` (chạy trong transaction của request hoặc job), không gọi ctx.q.
 */
import type { Queryable } from "@taki/db";
import { assertTransition, checkFile, findOcrGaps, newId, similarity } from "@taki/domain";
import { versionHash } from "@taki/domain/server";
import { registerJobHandler, writeAudit, writeOutbox } from "@taki/runtime";
import { decide, loadAclSnapshot } from "./access";
import { notify } from "./notify";
import { nextCode, recordRevocation } from "./serving";
import { putObject, readObject } from "./storage";
import { extractText } from "./g1-extract";
import { addDraftVersion, createDocumentWithDraft, openVersionOf, principalFromDb, publishRealtime } from "./g1-common";

export interface ImportStep {
  key: string;
  label: string;
  state: "pending" | "running" | "done" | "failed" | "blocked" | "skipped";
  task_id: string;
  note?: string | null;
  at?: string | null;
}

export interface ImportRow {
  id: string;
  code: string;
  idempotency_key: string;
  request_hash: string;
  name: string;
  source_kind: "upload" | "url" | "connector" | "contribution";
  source_ref: string;
  file_name: string | null;
  mime_declared: string | null;
  mime_detected: string | null;
  size_bytes: number | null;
  sha256: string | null;
  classification: string;
  owner_member_id: string;
  checker_member_id: string | null;
  space_id: string | null;
  target_document_id: string | null;
  acl_snapshot: unknown[];
  state: string;
  steps: ImportStep[];
  reason: string | null;
  artifacts: { kind: string; ref?: string; [k: string]: unknown }[];
  source_artifact_id: string | null;
  document_id: string | null;
  version_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  version: number;
}

export const STEP_LABEL: Record<string, string> = {
  receive: "Tiếp nhận",
  url_check: "Kiểm tra URL",
  scan: "Quét tệp",
  extract: "Trích xuất",
  ocr: "OCR",
  dedupe: "Đối chiếu trùng",
  index: "Lập chỉ mục"
};

export function step(code: string, key: string, state: ImportStep["state"], attempt: number, note?: string | null, at?: string | null): ImportStep {
  return { key, label: STEP_LABEL[key] ?? key, state, task_id: `${code}:${key}:${attempt}`, note: note ?? null, at: at ?? null };
}

export function setStep(steps: ImportStep[], code: string, key: string, state: ImportStep["state"], attempt: number, note: string | null, at: string): ImportStep[] {
  const out = steps.map((s) => ({ ...s }));
  const i = out.findIndex((s) => s.key === key);
  const next = step(code, key, state, attempt, note, at);
  if (i >= 0) out[i] = next;
  else {
    // Chèn theo thứ tự chuẩn
    const order = ["receive", "url_check", "scan", "extract", "ocr", "dedupe", "index"];
    const pos = out.findIndex((s) => order.indexOf(s.key) > order.indexOf(key));
    if (pos < 0) out.push(next);
    else out.splice(pos, 0, next);
  }
  return out;
}

function attemptOf(imp: ImportRow): number {
  return Math.max(1, Number(imp.artifacts.find((a) => a.kind === "request_meta")?.attempt ?? 1));
}

async function saveImport(q: Queryable, imp: ImportRow, patch: Partial<ImportRow>, at: string) {
  const next = { ...imp, ...patch };
  if (patch.state && patch.state !== imp.state) assertTransition("import", imp.state, patch.state);
  await q.query(
    "UPDATE imports SET state = $2, steps = $3, reason = $4, artifacts = $5, source_artifact_id = $6, document_id = $7, version_id = $8, updated_at = $9, version = version + 1 WHERE id = $1",
    [imp.id, next.state, JSON.stringify(next.steps), next.reason, JSON.stringify(next.artifacts), next.source_artifact_id, next.document_id, next.version_id, at]
  );
}

async function sysAudit(q: Queryable, tenantId: string, imp: ImportRow, action: string, summary: string, at: string, after?: unknown) {
  await writeAudit(q, { tenant_id: tenantId, actor_id: "system:import", actor_type: "system", action, object_type: "import", object_id: imp.id, summary, after, trace_id: `trc_${imp.id}`, at });
}

async function failImport(q: Queryable, tenantId: string, imp: ImportRow, reason: string, at: string): Promise<{ outcome: string; state: string }> {
  const attempt = attemptOf(imp);
  let steps = setStep(imp.steps, imp.code, "extract", "failed", attempt, reason, at);
  steps = setStep(steps, imp.code, "index", "skipped", attempt, "Không lập chỉ mục khi nạp lỗi", at);
  await saveImport(q, imp, { state: "failed", steps, reason }, at);
  await sysAudit(q, tenantId, imp, "import.failed", `Đợt nạp ${imp.code} lỗi: ${reason}`, at);
  await writeOutbox(q, { tenant_id: tenantId, aggregate_type: "import", aggregate_id: imp.id, aggregate_version: imp.version + 1, type: "ImportFailed", payload: { import_id: imp.id, code: imp.code }, correlation_id: `trc_${imp.id}`, at });
  await notify(q, { tenant_id: tenantId, member_ids: [imp.owner_member_id, imp.checker_member_id ?? ""].filter(Boolean), category: "import", kind: "import.failed", title: `${imp.code} nạp lỗi: cần xử lý`, link: "/imports", object_type: "import", object_id: imp.id, actor_member_id: null, dedupe_key: `import:${imp.id}:failed:${attempt}`, at });
  publishRealtime(tenantId, [imp.created_by, imp.owner_member_id, imp.checker_member_id], "import.updated", { id: imp.id }, at);
  return { outcome: "failed", state: "failed" };
}

/**
 * Xử lý một đợt nạp đã qua quét: trích xuất, đối chiếu trùng, tạo tài liệu/bản nháp. Idempotent: đợt không ở trạng thái chờ xử lý thì bỏ qua
 * (huỷ batch dừng job chưa chạy). `skipDuplicate`: người phụ trách đã chọn "giữ riêng" ở M08.
 */
export async function processImport(q: Queryable, tenantId: string, importId: string, at: string, opts: { skipDuplicate?: boolean } = {}): Promise<{ outcome: string; state: string; document_id?: string | null; version_id?: string | null; duplicate_id?: string | null }> {
  const imp = (await q.query<ImportRow>("SELECT * FROM imports WHERE id = $1 FOR UPDATE", [importId])).rows[0];
  if (!imp) return { outcome: "missing", state: "missing" };
  // Huỷ batch dừng job chưa chạy: chỉ xử lý đợt đang chờ (queued); "giữ riêng" ở M08 xử lý tiếp đợt đang chờ quyết định trùng
  const okFrom = opts.skipDuplicate ? ["review"] : ["queued"];
  if (!okFrom.includes(imp.state) || (opts.skipDuplicate && imp.document_id)) return { outcome: "skipped", state: imp.state };
  const attempt = attemptOf(imp);
  const original = imp.artifacts.find((a) => a.kind === "original");
  const meta = (imp.artifacts.find((a) => a.kind === "request_meta") ?? {}) as { doc_type?: string; title?: string; applies_to?: string; labels?: string[] };
  let bytes: Buffer;
  if (imp.state === "queued") {
    assertTransition("import", "queued", "scanning");
    imp.state = "scanning";
  }
  try {
    bytes = readObject(String(original?.ref ?? ""));
  } catch {
    imp.state = imp.state === "scanning" ? "parsing" : imp.state;
    return failImport(q, tenantId, imp, "Không đọc được bản gốc trong kho lưu trữ", at);
  }
  if (imp.state === "scanning") {
    // Quét lại ngay trước khi xử lý (phòng thủ nhiều lớp): lỗi → cách ly, không phân tích
    const check = checkFile({ bytes, file_name: imp.file_name ?? (imp.mime_detected === "text/markdown" ? "trang.md" : "trang.txt"), declared_mime: imp.source_kind === "upload" ? imp.mime_declared : null, max_bytes: 50 * 1024 * 1024 });
    if (!check.ok) {
      const reason = `Cách ly khi quét lại: ${check.reasons.map((r) => r.message).join("; ")}. Không phân tích, không lập chỉ mục.`;
      let st = setStep(imp.steps, imp.code, "scan", "failed", attempt, reason, at);
      for (const k of ["extract", "ocr", "dedupe", "index"]) st = setStep(st, imp.code, k, "skipped", attempt, null, at);
      await saveImport(q, imp, { state: "quarantined", steps: st, reason }, at);
      await sysAudit(q, tenantId, imp, "import.quarantined", `Cách ly ${imp.code} khi quét lại`, at);
      return { outcome: "quarantined", state: "quarantined" };
    }
    assertTransition("import", "scanning", "parsing");
    imp.state = "parsing";
  }
  const ex = extractText(bytes, imp.mime_detected ?? "", imp.source_kind === "url" ? "url" : "upload");
  if (!ex.text.trim()) return failImport(q, tenantId, imp, ex.warnings.join("; ") || "Không trích xuất được văn bản", at);
  // Bản trích xuất lưu RIÊNG, không ghi đè bản gốc
  const extractionKey = `t/${tenantId}/imports/${imp.id}/extraction.md`;
  putObject(extractionKey, ex.text);
  let steps = setStep(imp.steps, imp.code, "extract", "done", attempt, `Phương pháp: ${ex.method}${ex.warnings.length ? `; ${ex.warnings.join("; ")}` : ""}`, at);
  let srcId = imp.source_artifact_id;
  if (!srcId) {
    srcId = newId("src");
    await q.query(
      "INSERT INTO source_artifacts (id, tenant_id, document_id, kind, connector, remote_id, remote_revision, uri_ref, file_name, mime, size_bytes, sha256, acl_snapshot, original_object_key, extraction_object_key, created_by, created_at) VALUES ($1,$2,NULL,$3,NULL,NULL,NULL,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
      [srcId, tenantId, imp.source_kind === "url" ? "url" : "upload", imp.source_ref, imp.file_name, imp.mime_detected, imp.size_bytes, imp.sha256 ?? versionHash(ex.text), JSON.stringify(imp.acl_snapshot ?? []), original?.ref ?? null, extractionKey, imp.created_by, at]
    );
  }
  const artifacts = [...imp.artifacts.filter((a) => a.kind !== "extraction"), { kind: "extraction", ref: extractionKey, method: ex.method }];
  const textHash = versionHash(ex.text);

  // ---------------- đối chiếu trùng: chỉ xét tài liệu người nạp ĐỌC ĐƯỢC (không lộ tồn tại tài liệu ngoài quyền)
  const principal = await principalFromDb(q, imp.created_by);
  const snap = await loadAclSnapshot(q, at);
  const readable = (d: { id: string; space_id: string; classification: any }) => Boolean(principal && decide(snap, principal, d, "read").allowed);
  if (!opts.skipDuplicate) {
    const same = (await q.query<{ version_id: string; label: string; content_state: string; document_id: string; code: string; space_id: string; classification: any }>(
      `SELECT v.id AS version_id, v.label, v.content_state, d.id AS document_id, d.code, d.space_id, d.classification
         FROM document_versions v JOIN documents d ON d.id = v.document_id
        WHERE v.content_hash = $1 OR v.id IN (SELECT dv.id FROM source_artifacts s JOIN document_versions dv ON dv.source_artifact_id = s.id WHERE s.sha256 = $2 AND s.id <> $3)
        ORDER BY CASE v.content_state WHEN 'current' THEN 0 ELSE 1 END, d.code, v.version_no DESC`,
      [textHash, imp.sha256 ?? "", srcId]
    )).rows.filter((r) => readable({ id: r.document_id, space_id: r.space_id, classification: r.classification }));
    if (same.length) {
      const c = same[0];
      const dupCode = await nextCode(q, tenantId, "DUP");
      const dupId = newId("dup");
      const aclDiffers = imp.space_id !== c.space_id || imp.classification !== c.classification;
      await q.query(
        "INSERT INTO duplicate_candidates (id, tenant_id, code, label, import_id, source_artifact_id, candidate_document_id, candidate_version_id, match_kind, similarity, acl_differs, suggestion, status, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'same_hash',1,$9,'link','open',$10,1)",
        [dupId, tenantId, dupCode, imp.name, imp.id, srcId, c.document_id, c.version_id, aclDiffers, at]
      );
      const reason = `Cùng nội dung với ${c.code} ${c.label} (${dupCode}); chờ người phụ trách chọn liên kết hoặc giữ riêng. Không gộp quyền tự động.`;
      steps = setStep(steps, imp.code, "dedupe", "blocked", attempt, reason, at);
      steps = setStep(steps, imp.code, "index", "pending", attempt, "Chưa tạo bản nháp", at);
      await saveImport(q, imp, { state: "review", steps, reason, artifacts, source_artifact_id: srcId }, at);
      await sysAudit(q, tenantId, imp, "import.duplicate_found", `${imp.code} trùng nội dung ${c.code} ${c.label}: tạo ${dupCode}, không gộp quyền`, at, { duplicate: dupCode, acl_differs: aclDiffers });
      await writeOutbox(q, { tenant_id: tenantId, aggregate_type: "import", aggregate_id: imp.id, aggregate_version: imp.version + 1, type: "ImportNeedsReview", payload: { import_id: imp.id, duplicate_id: dupId }, correlation_id: `trc_${imp.id}`, at });
      await notify(q, { tenant_id: tenantId, member_ids: [imp.owner_member_id, imp.checker_member_id ?? ""].filter(Boolean), category: "import", kind: "import.duplicate", title: `${imp.code} trùng nội dung tài liệu đã có: chọn cách xử lý`, link: "/duplicates", object_type: "import", object_id: imp.id, actor_member_id: null, dedupe_key: `import:${imp.id}:duplicate`, at });
      publishRealtime(tenantId, [imp.created_by, imp.owner_member_id, imp.checker_member_id], "import.updated", { id: imp.id }, at);
      return { outcome: "duplicate", state: "review", duplicate_id: dupId };
    }
  }

  // ---------------- tạo tài liệu / bản nháp (không phát hành, không lập chỉ mục)
  const gaps = findOcrGaps(ex.text);
  const needsReview = gaps.length > 0 || ex.warnings.length > 0;
  const processing = needsReview ? "needs_review" : "ready";
  let documentId: string;
  let versionId: string;
  if (imp.target_document_id) {
    const open = await openVersionOf(q, imp.target_document_id);
    if (open) return failImport(q, tenantId, imp, `Tài liệu đích đang có bản ${open.label} chưa xử lý xong; hoàn tất hoặc rút bản đó trước khi nạp bản mới`, at);
    const v = await addDraftVersion(q, { tenantId, documentId: imp.target_document_id, at, content: ex.text, changeReason: `Nạp bản mới từ ${imp.code}`, processingState: processing, authorId: imp.created_by.startsWith("mem_") ? imp.created_by : null, importId: imp.id, sourceArtifactId: srcId });
    documentId = imp.target_document_id;
    versionId = v.version_id;
  } else {
    const space = (await q.query<{ org_unit_id: string | null }>("SELECT org_unit_id FROM spaces WHERE id = $1", [imp.space_id])).rows[0];
    const d = await createDocumentWithDraft(q, {
      tenantId, at, actor: imp.created_by, spaceId: imp.space_id!, orgUnitId: space?.org_unit_id ?? null, title: meta.title?.trim() || imp.name, type: meta.doc_type ?? "knowledge", classification: imp.classification,
      ownerId: imp.owner_member_id, appliesTo: meta.applies_to ?? "Unknown", origin: imp.source_kind === "url" ? `Nạp từ URL (${imp.code})` : `Tải lên tệp ${imp.file_name ?? ""} (${imp.code})`.replace("  ", " "), labels: meta.labels ?? [],
      content: ex.text, changeReason: `Nạp từ ${imp.code}`, processingState: processing, importId: imp.id, sourceArtifactId: srcId, extraReaders: imp.checker_member_id ? [imp.checker_member_id] : []
    });
    documentId = d.document_id;
    versionId = d.version_id;
  }
  await q.query("UPDATE source_artifacts SET document_id = $2 WHERE id = $1", [srcId, documentId]);
  for (const g of gaps) {
    await q.query("INSERT INTO extraction_gaps (id, tenant_id, import_id, version_id, page, bbox, field_label, reason, status, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'open',$9)", [newId("gap"), tenantId, imp.id, versionId, g.page, g.bbox ? JSON.stringify(g.bbox) : null, g.field_label, "OCR/trích xuất không đọc được; không tự điền dữ kiện", at]);
  }
  // Gần trùng: chỉ GỢI Ý (không xoá, không gộp), so với bản hiện hành của tài liệu người nạp đọc được
  if (!imp.target_document_id && !opts.skipDuplicate) {
    const cur = (await q.query<{ version_id: string; content: string; document_id: string; space_id: string; classification: any }>("SELECT v.id AS version_id, v.content, d.id AS document_id, d.space_id, d.classification FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE v.content_state = 'current'")).rows.filter((r) => readable({ id: r.document_id, space_id: r.space_id, classification: r.classification }));
    let best: { s: number; r: (typeof cur)[number] } | null = null;
    for (const r of cur) {
      const s = similarity(ex.text, r.content);
      if (s >= 0.6 && (!best || s > best.s)) best = { s, r };
    }
    if (best) {
      const dupCode = await nextCode(q, tenantId, "DUP");
      await q.query("INSERT INTO duplicate_candidates (id, tenant_id, code, label, import_id, source_artifact_id, candidate_document_id, candidate_version_id, match_kind, similarity, acl_differs, suggestion, status, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'near_duplicate',$9,$10,'verify','open',$11,1)", [newId("dup"), tenantId, dupCode, imp.name, imp.id, srcId, best.r.document_id, best.r.version_id, Math.round(best.s * 10000) / 10000, imp.space_id !== best.r.space_id || imp.classification !== best.r.classification, at]);
      steps = setStep(steps, imp.code, "dedupe", "done", attempt, `Gần giống một tài liệu đã có (${dupCode}); chỉ là gợi ý, không tự gộp`, at);
    } else steps = setStep(steps, imp.code, "dedupe", "done", attempt, "Không thấy bản trùng trong phạm vi quyền của người nạp", at);
  } else steps = setStep(steps, imp.code, "dedupe", "done", attempt, opts.skipDuplicate ? "Người phụ trách chọn giữ riêng; quyền mỗi nguồn giữ nguyên" : "Nạp bản mới cho tài liệu đã chọn", at);
  const ocrNeeded = ex.method === "none" || gaps.length > 0;
  steps = setStep(steps, imp.code, "ocr", gaps.length ? "blocked" : ocrNeeded ? "done" : "skipped", attempt, gaps.length ? `${gaps.length} chỗ không đọc được; cần người kiểm tra, không tự điền` : ocrNeeded ? null : "Tệp có lớp chữ, không cần OCR", at);
  steps = setStep(steps, imp.code, "index", "pending", attempt, "Chỉ lập chỉ mục sau khi bản được duyệt và phát hành", at);
  const state = needsReview ? "review" : "ready";
  const reason = gaps.length ? `${gaps.length} chỗ thiếu khi trích xuất; cần kiểm tra thủ công` : ex.warnings.length ? ex.warnings.join("; ") : null;
  if (state !== imp.state) assertTransition("import", imp.state, state);
  await q.query("UPDATE imports SET state = $2, steps = $3, reason = $4, artifacts = $5, source_artifact_id = $6, document_id = $7, version_id = $8, updated_at = $9, version = version + 1 WHERE id = $1", [imp.id, state, JSON.stringify(steps), reason, JSON.stringify(artifacts), srcId, documentId, versionId, at]);
  const doc = (await q.query<{ code: string }>("SELECT code FROM documents WHERE id = $1", [documentId])).rows[0];
  await sysAudit(q, tenantId, imp, state === "ready" ? "import.ready" : "import.needs_review", `${imp.code} tạo bản nháp ${doc?.code ?? documentId}${gaps.length ? `; ${gaps.length} chỗ thiếu chờ kiểm tra` : ""}`, at, { document_id: documentId, version_id: versionId, gaps: gaps.length });
  await writeOutbox(q, { tenant_id: tenantId, aggregate_type: "import", aggregate_id: imp.id, aggregate_version: imp.version + 1, type: state === "ready" ? "ImportReady" : "ImportNeedsReview", payload: { import_id: imp.id, document_id: documentId, version_id: versionId }, correlation_id: `trc_${imp.id}`, at });
  await notify(q, { tenant_id: tenantId, member_ids: [imp.owner_member_id, imp.checker_member_id ?? ""].filter(Boolean), category: "import", kind: state === "ready" ? "import.ready" : "import.review_needed", title: state === "ready" ? `${imp.code} đã tạo bản nháp ${doc?.code ?? ""} (chưa phát hành)` : `${imp.code} cần kiểm tra trích xuất`, link: state === "ready" ? `/documents/${documentId}` : `/imports/${imp.id}/ocr`, object_type: "import", object_id: imp.id, actor_member_id: null, dedupe_key: `import:${imp.id}:${state}`, at });
  publishRealtime(tenantId, [imp.created_by, imp.owner_member_id, imp.checker_member_id], "import.updated", { id: imp.id, document_id: documentId }, at);
  return { outcome: state, state, document_id: documentId, version_id: versionId };
}

registerJobHandler("import", "import.process", async (deps, job) => {
  const id = String(job.payload.import_id);
  const out = await deps.db.tenantTx(job.tenant_id, (q) => processImport(q, job.tenant_id, id, deps.clock.nowIso()));
  return { state: "done", result: out };
});

// ------------------------------------------------------------------ nguồn kết nối (Drive mô phỏng)

export interface ConnectorSourceRow {
  id: string;
  integration_kind: string;
  remote_file_id: string;
  remote_revision: string;
  remote_title: string;
  remote_acl: unknown[];
  remote_content: string | null;
  remote_hash: string;
  access_state: "ok" | "lost" | "deleted";
  document_id: string | null;
  last_synced_revision: string | null;
  last_synced_at: string | null;
  candidate_version_id: string | null;
  last_error: string | null;
}

export function revisionNumber(rev: string | null | undefined): number {
  const m = /(\d+)/.exec(rev ?? "");
  return m ? Number(m[1]) : 0;
}

/**
 * Đồng bộ một nguồn: mất quyền/xoá nguồn → chặn phục vụ (recordRevocation kind source_access_lost, một lần);
 * nội dung khác bản hiện hành → tạo/cập nhật bản ỨNG VIÊN nháp (bản hiện hành giữ nguyên nội dung, hash, con trỏ).
 * Idempotent theo (nguồn, revision): đồng bộ lại cùng revision không tạo bản trùng.
 */
export async function syncConnectorSource(q: Queryable, a: { tenantId: string; sourceId: string; at: string; actor: string; correlationId: string }): Promise<{ outcome: string; candidate_version_id?: string | null; revocation_code?: string | null; import_id?: string | null }> {
  const s = (await q.query<ConnectorSourceRow>("SELECT * FROM connector_sources WHERE id = $1 FOR UPDATE", [a.sourceId])).rows[0];
  if (!s) return { outcome: "missing" };
  if (!s.document_id) return { outcome: "unlinked" };
  const doc = (await q.query<{ id: string; code: string; title: string; owner_member_id: string | null; current_version_id: string | null; serving_blocked_reason: string | null }>("SELECT id, code, title, owner_member_id, current_version_id, serving_blocked_reason FROM documents WHERE id = $1", [s.document_id])).rows[0];
  if (!doc) return { outcome: "missing_document" };
  const ownerIds = [doc.owner_member_id ?? ""].filter(Boolean);

  if (s.access_state !== "ok") {
    const already = (await q.query("SELECT 1 FROM revocations WHERE document_id = $1 AND kind = 'source_access_lost' LIMIT 1", [doc.id])).rows.length > 0;
    if (already) return { outcome: "already_blocked" };
    const what = s.access_state === "deleted" ? "Nguồn đã bị xoá" : "Mất quyền đọc nguồn";
    const rv = await recordRevocation(q, { tenantId: a.tenantId, documentId: doc.id, versionId: null, reason: `${what} ${s.integration_kind} ${s.remote_file_id}; chặn phục vụ chờ chủ sở hữu xử lý theo chính sách lưu giữ`, kind: "source_access_lost", actor: a.actor, at: a.at, correlationId: a.correlationId });
    await q.query("UPDATE source_artifacts SET access_lost_at = COALESCE(access_lost_at, $2), tombstoned_at = CASE WHEN $3 THEN COALESCE(tombstoned_at, $2) ELSE tombstoned_at END WHERE connector = $4 AND remote_id = $1", [s.remote_file_id, a.at, s.access_state === "deleted", s.integration_kind]);
    await q.query("UPDATE connector_sources SET last_error = $2, last_synced_at = $3 WHERE id = $1", [s.id, `${what}: đã chặn phục vụ (${rv.code})`, a.at]);
    await writeAudit(q, { tenant_id: a.tenantId, actor_id: a.actor, actor_type: a.actor.startsWith("mem_") ? "user" : "system", action: "source.access_lost", object_type: "document", object_id: doc.id, summary: `${what} ${s.remote_file_id}: chặn phục vụ ${doc.code} (${rv.code})`, trace_id: a.correlationId, at: a.at });
    await writeOutbox(q, { tenant_id: a.tenantId, aggregate_type: "connector_source", aggregate_id: s.id, type: "SourceAccessLost", payload: { source_id: s.id, document_id: doc.id, revocation_id: rv.revocation_id }, correlation_id: a.correlationId, actor_ref: a.actor, at: a.at });
    await notify(q, { tenant_id: a.tenantId, member_ids: ownerIds, category: "revocation", kind: "source.access_lost", title: `${doc.code}: ${what.toLowerCase()}, đã chặn phục vụ`, link: `/documents/${doc.id}`, object_type: "document", object_id: doc.id, actor_member_id: a.actor.startsWith("mem_") ? a.actor : null, dedupe_key: `source_lost:${s.id}`, priority: "high", at: a.at });
    publishRealtime(a.tenantId, ownerIds, "document.updated", { id: doc.id }, a.at);
    return { outcome: "blocked", revocation_code: rv.code };
  }

  const cur = doc.current_version_id ? (await q.query<{ content_hash: string }>("SELECT content_hash FROM document_versions WHERE id = $1", [doc.current_version_id])).rows[0] : null;
  const remoteContent = s.remote_content ?? "";
  if (cur && cur.content_hash === s.remote_hash) {
    await q.query("UPDATE connector_sources SET last_synced_revision = remote_revision, last_synced_at = $2, last_error = NULL WHERE id = $1", [s.id, a.at]);
    return { outcome: "no_change" };
  }
  // Ứng viên đã có cho đúng revision này → không tạo thêm
  if (s.candidate_version_id && s.last_synced_revision === s.remote_revision) return { outcome: "candidate_exists", candidate_version_id: s.candidate_version_id };
  const srcId = newId("src");
  await q.query(
    "INSERT INTO source_artifacts (id, tenant_id, document_id, kind, connector, remote_id, remote_revision, uri_ref, file_name, mime, size_bytes, sha256, acl_snapshot, created_by, created_at) VALUES ($1,$2,$3,'connector',$4,$5,$6,$7,$8,'text/markdown',$9,$10,$11,$12,$13)",
    [srcId, a.tenantId, doc.id, s.integration_kind, s.remote_file_id, s.remote_revision, `${s.integration_kind}://${s.remote_file_id}`, s.remote_title, Buffer.byteLength(remoteContent, "utf8"), s.remote_hash, JSON.stringify(s.remote_acl ?? []), a.actor, a.at]
  );
  let versionId: string;
  let outcome: string;
  const candidate = s.candidate_version_id ? (await q.query<{ id: string; content_state: string }>("SELECT id, content_state FROM document_versions WHERE id = $1", [s.candidate_version_id])).rows[0] : null;
  if (candidate && candidate.content_state === "draft") {
    // Bản ứng viên còn là nháp: cập nhật theo revision mới (bản nháp được phép đổi nội dung)
    await q.query("UPDATE document_versions SET content = $2, content_hash = $3, revision = revision + 1, change_reason = $4, source_artifact_id = $5, updated_at = $6 WHERE id = $1", [candidate.id, remoteContent, versionHash(remoteContent), `Bản ứng viên đồng bộ từ ${s.integration_kind} ${s.remote_file_id} ${s.remote_revision}; chưa duyệt, không thay bản hiện hành`, srcId, a.at]);
    versionId = candidate.id;
    outcome = "candidate_updated";
  } else {
    const open = await openVersionOf(q, doc.id);
    if (open) {
      await q.query("UPDATE connector_sources SET last_error = $2, last_synced_at = $3 WHERE id = $1", [s.id, `Tài liệu đang có bản ${open.label} chưa xử lý; chưa tạo bản ứng viên cho ${s.remote_revision}`, a.at]);
      return { outcome: "pending_open_version" };
    }
    const v = await addDraftVersion(q, { tenantId: a.tenantId, documentId: doc.id, at: a.at, content: remoteContent, changeReason: `Bản ứng viên đồng bộ từ ${s.integration_kind} ${s.remote_file_id} ${s.remote_revision}; chưa duyệt, không thay bản hiện hành`, processingState: "ready", authorId: null, sourceArtifactId: srcId });
    versionId = v.version_id;
    outcome = "candidate_created";
  }
  // Ghi đợt nạp nguồn kết nối (idempotent theo nguồn + revision)
  let importId: string | null = null;
  if (doc.owner_member_id) {
    const key = `connector:${s.integration_kind}:${s.remote_file_id}:${s.remote_revision}`;
    const ex = (await q.query<{ id: string }>("SELECT id FROM imports WHERE idempotency_key = $1", [key])).rows[0];
    if (ex) importId = ex.id;
    else {
      importId = newId("imp");
      const code = await nextCode(q, a.tenantId, "IMP");
      const steps = [step(code, "receive", "done", 1, `Thay đổi từ ${s.integration_kind} ${s.remote_revision}`, a.at), step(code, "scan", "skipped", 1, "Nguồn kết nối chỉ đọc (mô phỏng)", a.at), step(code, "extract", "done", 1, null, a.at), step(code, "ocr", "skipped", 1, null, a.at), step(code, "dedupe", "done", 1, "Cùng tài liệu đã liên kết với nguồn", a.at), step(code, "index", "pending", 1, "Bản ứng viên chỉ lập chỉ mục sau khi duyệt và phát hành", a.at)];
      await q.query(
        "INSERT INTO imports (id, tenant_id, code, idempotency_key, request_hash, name, source_kind, source_ref, file_name, mime_declared, mime_detected, size_bytes, sha256, classification, owner_member_id, checker_member_id, space_id, target_document_id, acl_snapshot, state, steps, reason, artifacts, source_artifact_id, document_id, version_id, created_by, created_at, updated_at, version) SELECT $1,$2,$3,$4,$5,$6,'connector',$7,$8,'text/markdown','text/markdown',$9,$10,d.classification,d.owner_member_id,d.owner_member_id,d.space_id,d.id,$11,'ready',$12,NULL,'[]',$13,d.id,$14,$15,$16,$16,1 FROM documents d WHERE d.id = $17",
        [importId, a.tenantId, code, key, s.remote_hash, `Đồng bộ ${s.remote_title} ${s.remote_revision}`, `${s.integration_kind}://${s.remote_file_id}`, s.remote_title, Buffer.byteLength(remoteContent, "utf8"), s.remote_hash, JSON.stringify(s.remote_acl ?? []), JSON.stringify(steps), srcId, versionId, a.actor, a.at, doc.id]
      );
    }
  }
  await q.query("UPDATE connector_sources SET last_synced_revision = remote_revision, last_synced_at = $2, candidate_version_id = $3, last_error = NULL WHERE id = $1", [s.id, a.at, versionId]);
  await writeAudit(q, { tenant_id: a.tenantId, actor_id: a.actor, actor_type: a.actor.startsWith("mem_") ? "user" : "system", action: "source.candidate", object_type: "document", object_id: doc.id, summary: `${s.remote_file_id} ${s.remote_revision}: ${outcome === "candidate_created" ? "tạo" : "cập nhật"} bản ứng viên nháp cho ${doc.code}; bản hiện hành giữ nguyên`, trace_id: a.correlationId, at: a.at });
  await writeOutbox(q, { tenant_id: a.tenantId, aggregate_type: "connector_source", aggregate_id: s.id, aggregate_version: revisionNumber(s.remote_revision), type: "SourceCandidateCreated", payload: { source_id: s.id, document_id: doc.id, version_id: versionId, remote_revision: s.remote_revision }, correlation_id: a.correlationId, actor_ref: a.actor, at: a.at });
  await notify(q, { tenant_id: a.tenantId, member_ids: ownerIds, category: "import", kind: "source.candidate", title: `${doc.code}: nguồn ${s.integration_kind} có nội dung mới, đã tạo bản ứng viên chờ duyệt`, link: `/documents/${doc.id}`, object_type: "document", object_id: doc.id, actor_member_id: a.actor.startsWith("mem_") ? a.actor : null, dedupe_key: `candidate:${s.id}:${s.remote_revision}`, at: a.at });
  publishRealtime(a.tenantId, ownerIds, "document.updated", { id: doc.id }, a.at);
  return { outcome, candidate_version_id: versionId, import_id: importId };
}
