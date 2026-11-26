/**
 * CỔNG PHỤC VỤ — nguồn duy nhất cho mọi lần phục vụ nội dung (tìm kiếm, hỏi AI, agent, mở nguồn, tải, xuất).
 * Đặc tả mục 5, 10, 14; AC15–AC18, AC33, AC39:
 *  - Chỉ phục vụ bản HIỆN HÀNH theo con trỏ nguyên tử (current_pointers) + thế hệ chỉ mục đang phục vụ của đúng bản đó.
 *    Bản mới hiệu lực mà chưa có chỉ mục → "AI chưa sẵn sàng", KHÔNG dùng bản cũ đã hết hiệu lực, không trộn chunk hai bản.
 *  - Nhật ký thu hồi (revocations) chặn ngay tại cổng, TRƯỚC khi dọn index/cache bất đồng bộ; sự kiện cũ phát lại không khôi phục.
 *  - Epoch quyền tăng khi ACL/thu hồi đổi → cache context/answer theo epoch cũ vô hiệu.
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { fold, newId, splitSections, type AclAction, type Principal } from "@taki/domain";
import { versionHash } from "@taki/domain/server";
import { registerJobHandler, registerSchedulerTick, enqueueJob, writeAudit, writeOutbox } from "@taki/runtime";
import type { Ctx } from "../context";
import { aclSnapshot, decideFor, loadDocuments, type DocRow } from "./access";
import { appendJournal } from "./storage";

// ------------------------------------------------------------------ mã hiển thị, epoch

/** Mã hiển thị tăng dần theo tiền tố (UPDATE ... RETURNING giữ khoá dòng, không dùng max+1). */
export async function nextCode(q: Queryable, tenantId: string, prefix: string, width = 3): Promise<string> {
  const r = await q.query<{ v: number }>("INSERT INTO code_sequences (tenant_id, prefix, next_value) VALUES ($1,$2,2) ON CONFLICT (tenant_id, prefix) DO UPDATE SET next_value = code_sequences.next_value + 1 RETURNING next_value - 1 AS v", [tenantId, prefix]);
  return `${prefix}-${String(r.rows[0].v).padStart(width, "0")}`;
}

export async function policyEpoch(q: Queryable): Promise<number> {
  const r = await q.query<{ epoch: string | number }>("SELECT epoch FROM acl_epochs LIMIT 1");
  return Number(r.rows[0]?.epoch ?? 1);
}

export async function bumpEpoch(q: Queryable, tenantId: string, reason: string, at: string): Promise<number> {
  const r = await q.query<{ epoch: string | number }>("INSERT INTO acl_epochs (tenant_id, epoch, changed_at, reason) VALUES ($1, 2, $2, $3) ON CONFLICT (tenant_id) DO UPDATE SET epoch = acl_epochs.epoch + 1, changed_at = $2, reason = $3 RETURNING epoch", [tenantId, at, reason]);
  await q.query("DELETE FROM answer_cache WHERE tenant_id = $1", [tenantId]);
  return Number(r.rows[0].epoch);
}

export async function flagEnabled(q: Queryable, key: "ai_retrieval" | "connectors" | "traffic" | "exports"): Promise<boolean> {
  const r = await q.query<{ enabled: boolean }>("SELECT enabled FROM service_flags WHERE key = $1", [key]);
  return r.rows[0]?.enabled !== false;
}

const asQ = (ctx: Ctx): Queryable => ({ query: async (sql, params) => ({ rows: await ctx.q(sql, params) }) });

// ------------------------------------------------------------------ chỉ mục

/** Mô phỏng lỗi dựng chỉ mục (demo/test, AC16). Bản thật: lỗi của dịch vụ chỉ mục. */
export const INDEX_FAILURE_SIMULATION = new Set<string>();

/**
 * Dựng thế hệ chỉ mục cho một phiên bản: building → ready (hoặc failed). Nếu bản này đang là con trỏ hiện hành và chưa có
 * thế hệ phục vụ → nâng lên serving (nguyên tử trong cùng transaction), thế hệ cũ của bản khác KHÔNG bị trộn vào.
 */
export async function buildGeneration(q: Queryable, tenantId: string, versionId: string, at: string): Promise<{ generation_id: string; state: string; chunk_count: number }> {
  const v = (await q.query<{ id: string; document_id: string; content: string; content_state: string; label: string }>("SELECT id, document_id, content, content_state, label FROM document_versions WHERE id = $1", [versionId])).rows[0];
  if (!v) throw new DomainError("NOT_FOUND", "Không có phiên bản");
  const existing = (await q.query<{ id: string; state: string; chunk_count: number }>("SELECT id, state, chunk_count FROM index_generations WHERE version_id = $1 AND state IN ('ready','serving') ORDER BY created_at DESC LIMIT 1", [versionId])).rows[0];
  if (existing) return { generation_id: existing.id, state: existing.state, chunk_count: existing.chunk_count };
  const gid = newId("gen");
  await q.query("INSERT INTO index_generations (id, tenant_id, document_id, version_id, state, chunk_count, retriever_version, created_at) VALUES ($1,$2,$3,$4,'building',0,'kw-1',$5)", [gid, tenantId, v.document_id, versionId, at]);
  await q.query("UPDATE document_versions SET index_state = 'building', updated_at = $2 WHERE id = $1", [versionId, at]);
  if (INDEX_FAILURE_SIMULATION.has(versionId)) {
    await q.query("UPDATE index_generations SET state = 'failed', error = $2 WHERE id = $1", [gid, "Dịch vụ chỉ mục trả lỗi (mô phỏng)"]);
    await q.query("UPDATE document_versions SET index_state = 'failed', updated_at = $2 WHERE id = $1", [versionId, at]);
    return { generation_id: gid, state: "failed", chunk_count: 0 };
  }
  const sections = splitSections(v.content);
  let i = 0;
  for (const s of sections) {
    i++;
    const ancId = `anc_${versionId.replace(/^ver_/, "")}_${s.anchor_key.replace("§", "s").replace(/\./g, "_")}`;
    await q.query("INSERT INTO citation_anchors (id, tenant_id, document_id, version_id, section_path, section_title, page, start_offset, end_offset, excerpt_hash, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING", [ancId, tenantId, v.document_id, versionId, s.section_path, s.section_title, s.page, s.start_offset, s.end_offset, versionHash(s.text), at]);
    await q.query("INSERT INTO chunks (id, tenant_id, generation_id, document_id, version_id, anchor_id, section_path, section_title, page, start_offset, end_offset, text, context_prefix, text_folded, excerpt_hash, flags, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)", [`chk_${gid}_${i}`, tenantId, gid, v.document_id, versionId, ancId, s.section_path, s.section_title, s.page, s.start_offset, s.end_offset, s.text, s.context_prefix, fold(`${s.context_prefix} ${s.text}`), versionHash(s.text), [], at]);
  }
  await q.query("UPDATE index_generations SET state = 'ready', chunk_count = $2, ready_at = $3 WHERE id = $1", [gid, sections.length, at]);
  await q.query("UPDATE document_versions SET index_state = 'ready', updated_at = $2 WHERE id = $1", [versionId, at]);
  // Bản đang hiện hành mà chưa có chỉ mục phục vụ → nâng thế hệ này lên phục vụ
  const ptr = (await q.query<{ version_id: string | null; serving_generation_id: string | null }>("SELECT version_id, serving_generation_id FROM current_pointers WHERE document_id = $1 AND scope_key = 'default' FOR UPDATE", [v.document_id])).rows[0];
  if (ptr && ptr.version_id === versionId && !ptr.serving_generation_id && !(await isRevoked(q, v.document_id, versionId))) {
    await q.query("UPDATE index_generations SET state = 'serving', serving_at = $2 WHERE id = $1", [gid, at]);
    await q.query("UPDATE current_pointers SET serving_generation_id = $2, revision = revision + 1, updated_at = $3 WHERE document_id = $1 AND scope_key = 'default'", [v.document_id, gid, at]);
    await writeOutbox(q, { tenant_id: tenantId, aggregate_type: "document", aggregate_id: v.document_id, type: "IndexReady", payload: { document_id: v.document_id, version_id: versionId, generation_id: gid }, correlation_id: `trc_${gid}`, at });
    return { generation_id: gid, state: "serving", chunk_count: sections.length };
  }
  return { generation_id: gid, state: "ready", chunk_count: sections.length };
}

/** Job dựng chỉ mục (queue maintenance, kind index.build). Kiểm lại trạng thái bản ngay trước khi chạy. */
registerJobHandler("maintenance", "index.build", async (deps, job) => {
  const versionId = String(job.payload.version_id);
  const out = await deps.db.tenantTx(job.tenant_id, (q) => buildGeneration(q, job.tenant_id, versionId, deps.clock.nowIso()));
  if (out.state === "failed") return { state: "failed", error: "Dựng chỉ mục lỗi", result: out };
  return { state: "done", result: out };
});

export async function enqueueIndexBuild(q: Queryable, tenantId: string, versionId: string, at: string, correlationId: string) {
  return enqueueJob(q, { tenant_id: tenantId, queue: "maintenance", kind: "index.build", payload: { version_id: versionId }, dedupe_key: `index:${versionId}:${at}`, correlation_id: correlationId, run_after: at });
}

// ------------------------------------------------------------------ con trỏ hiện hành, phát hành

/**
 * Đổi con trỏ hiện hành NGUYÊN TỬ (AC17): khoá dòng con trỏ, kiểm revision, chuyển bản cũ sang Đã thay thế, bản mới sang Hiện hành,
 * thế hệ chỉ mục: nếu bản mới đã có thế hệ ready → serving, ngược lại con trỏ không có thế hệ phục vụ (AI chưa sẵn sàng);
 * thế hệ của bản cũ nghỉ — KHÔNG dùng bản cũ đã hết hiệu lực để trả lời.
 */
export async function switchPointer(q: Queryable, a: { tenantId: string; documentId: string; versionId: string; releaseId: string; scopeKey?: string; expectedRevision?: number | null; at: string; actor: string; correlationId: string }): Promise<{ revision: number; serving_generation_id: string | null; previous_version_id: string | null }> {
  const scope = a.scopeKey ?? "default";
  const ptr = (await q.query<{ version_id: string | null; serving_generation_id: string | null; revision: number }>("SELECT version_id, serving_generation_id, revision FROM current_pointers WHERE document_id = $1 AND scope_key = $2 FOR UPDATE", [a.documentId, scope])).rows[0];
  if (a.expectedRevision !== undefined && a.expectedRevision !== null && ptr && ptr.revision !== a.expectedRevision) throw new DomainError("RELEASE_OVERLAP", `Con trỏ hiện hành đã đổi (revision ${ptr.revision}, bạn gửi ${a.expectedRevision})`, { currentVersion: ptr.revision });
  if (await isRevoked(q, a.documentId, a.versionId)) throw new DomainError("REVOKED", "Phiên bản này đã bị thu hồi; không phát hành lại từ sự kiện cũ");
  const prev = ptr?.version_id ?? null;
  if (prev && prev !== a.versionId) {
    await q.query("UPDATE document_versions SET content_state = 'superseded', effective_to = $2, replaced_by_version_id = $3, updated_at = $2 WHERE id = $1 AND content_state = 'current'", [prev, a.at, a.versionId]);
    await q.query("UPDATE releases SET state = 'superseded', effective_to = COALESCE(effective_to, $3), version = version + 1 WHERE document_id = $1 AND scope_key = $2 AND state = 'current'", [a.documentId, scope, a.at]);
    await q.query("UPDATE index_generations SET state = 'retired', retired_at = $2 WHERE version_id = $1 AND state IN ('serving','ready')", [prev, a.at]);
  }
  await q.query("UPDATE releases SET state = 'current', activated_at = $2, version = version + 1 WHERE id = $1", [a.releaseId, a.at]);
  await q.query("UPDATE document_versions SET content_state = 'current', effective_from = COALESCE(effective_from, $2), updated_at = $2 WHERE id = $1", [a.versionId, a.at]);
  const gen = (await q.query<{ id: string }>("SELECT id FROM index_generations WHERE version_id = $1 AND state IN ('ready','serving') ORDER BY created_at DESC LIMIT 1", [a.versionId])).rows[0];
  if (gen) await q.query("UPDATE index_generations SET state = 'serving', serving_at = $2 WHERE id = $1", [gen.id, a.at]);
  const genId = gen?.id ?? null;
  let revision = 1;
  if (ptr) {
    revision = ptr.revision + 1;
    await q.query("UPDATE current_pointers SET version_id = $3, release_id = $4, serving_generation_id = $5, revision = $6, updated_at = $7 WHERE document_id = $1 AND scope_key = $2", [a.documentId, scope, a.versionId, a.releaseId, genId, revision, a.at]);
  } else {
    await q.query("INSERT INTO current_pointers (tenant_id, document_id, scope_key, version_id, release_id, serving_generation_id, revision, updated_at) VALUES ($1,$2,$3,$4,$5,$6,1,$7)", [a.tenantId, a.documentId, scope, a.versionId, a.releaseId, genId, a.at]);
  }
  // Kỳ rà soát tính lại từ ngày bản mới có hiệu lực (nếu tài liệu có chu kỳ rà soát)
  await q.query("UPDATE documents SET current_version_id = $2, lifecycle = 'active', review_due_at = CASE WHEN review_cycle_days IS NOT NULL THEN ((($3::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) + review_cycle_days) ELSE review_due_at END, updated_at = $3, version = version + 1 WHERE id = $1", [a.documentId, a.versionId, a.at]);
  await writeOutbox(q, { tenant_id: a.tenantId, aggregate_type: "document", aggregate_id: a.documentId, aggregate_version: revision, type: "ReleaseActivated", payload: { document_id: a.documentId, version_id: a.versionId, release_id: a.releaseId, previous_version_id: prev, ai_ready: Boolean(genId) }, correlation_id: a.correlationId, actor_ref: a.actor, at: a.at });
  return { revision, serving_generation_id: genId, previous_version_id: prev };
}

/** Kích hoạt các bản phát hành đã đến hạn (job định kỳ + gọi trước mỗi lần phục vụ). Idempotent. */
export async function activateDueReleases(q: Queryable, tenantId: string, at: string): Promise<number> {
  const due = (await q.query<{ id: string; document_id: string; version_id: string; scope_key: string }>("SELECT id, document_id, version_id, scope_key FROM releases WHERE state = 'scheduled' AND effective_from <= $1 ORDER BY effective_from", [at])).rows;
  for (const r of due) {
    if (await isRevoked(q, r.document_id, r.version_id)) {
      await q.query("UPDATE releases SET state = 'cancelled', version = version + 1 WHERE id = $1", [r.id]);
      continue;
    }
    await switchPointer(q, { tenantId, documentId: r.document_id, versionId: r.version_id, releaseId: r.id, scopeKey: r.scope_key, at, actor: "system:scheduler", correlationId: `trc_${r.id}` });
    await writeAudit(q, { tenant_id: tenantId, actor_id: "system:scheduler", actor_type: "system", action: "release.activated", object_type: "release", object_id: r.id, summary: "Đến ngày hiệu lực: đổi con trỏ hiện hành", trace_id: `trc_${r.id}`, at });
  }
  return due.length;
}

export async function activateDue(ctx: Ctx): Promise<void> {
  const n = await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM releases WHERE state = 'scheduled' AND effective_from <= $1", [ctx.nowIso()]);
  if (n[0]?.n) await ctx.tx((q) => activateDueReleases(q, ctx.tenant.id, ctx.nowIso()));
}

/** Bộ lập lịch: đến ngày hiệu lực thì đổi con trỏ (lưu UTC, hiển thị Asia/Ho_Chi_Minh). */
registerSchedulerTick(async (deps) => {
  const tenants = (await deps.db.system.query<{ id: string }>("SELECT id FROM tenants WHERE status = 'active'")).rows;
  for (const t of tenants) await deps.db.tenantTx(t.id, (q) => activateDueReleases(q, t.id, deps.clock.nowIso()));
});

registerJobHandler("maintenance", "release.activate_due", async (deps, job) => {
  const n = await deps.db.tenantTx(job.tenant_id, (q) => activateDueReleases(q, job.tenant_id, deps.clock.nowIso()));
  return { state: "done", result: { activated: n } } as any;
});

// ------------------------------------------------------------------ thu hồi

export async function isRevoked(q: Queryable, documentId: string, versionId?: string | null): Promise<boolean> {
  const r = await q.query("SELECT 1 FROM revocations WHERE document_id = $1 AND (version_id IS NULL OR version_id = $2) LIMIT 1", [documentId, versionId ?? ""]);
  return r.rows.length > 0;
}

/**
 * Thu hồi khẩn cấp (AC18): ghi nhật ký (DB + nhật ký ngoài DB cho khôi phục), chặn cổng phục vụ NGAY trong transaction,
 * tăng epoch (vô hiệu cache), rồi mới xếp job dọn chỉ mục/cache/bản xuất bất đồng bộ có đối soát hoàn tất.
 */
export async function recordRevocation(q: Queryable, a: { tenantId: string; documentId: string; versionId?: string | null; reason: string; kind?: "content" | "source_access_lost" | "legal" | "delete_request"; scope?: Record<string, unknown>; actor: string; at: string; correlationId: string }): Promise<{ revocation_id: string; code: string; epoch: number; cleanup_job_id: string; journal_seq: number }> {
  const code = await nextCode(q, a.tenantId, "RV");
  const epoch = await bumpEpoch(q, a.tenantId, `Thu hồi ${code}`, a.at);
  const seq = Number((await q.query<{ v: string }>("SELECT nextval('revocation_journal_seq')::text AS v")).rows[0].v);
  const id = newId("rv");
  await q.query("INSERT INTO revocations (id, tenant_id, code, document_id, version_id, scope, reason, kind, epoch, revoked_by, revoked_at, journal_seq) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)", [id, a.tenantId, code, a.documentId, a.versionId ?? null, JSON.stringify(a.scope ?? {}), a.reason, a.kind ?? "content", epoch, a.actor, a.at, seq]);
  appendJournal(a.tenantId, { seq, code, document_id: a.documentId, version_id: a.versionId ?? null, kind: a.kind ?? "content", reason: a.reason, revoked_at: a.at, epoch });
  // Cổng phục vụ: con trỏ không còn thế hệ phục vụ; bản bị thu hồi chuyển trạng thái (không xoá lịch sử)
  if (a.versionId) {
    await q.query("UPDATE document_versions SET content_state = 'revoked', updated_at = $2 WHERE id = $1 AND content_state IN ('current','superseded','archived','approved')", [a.versionId, a.at]);
  } else {
    await q.query("UPDATE document_versions SET content_state = 'revoked', updated_at = $2 WHERE document_id = $1 AND content_state IN ('current','superseded','archived','approved')", [a.documentId, a.at]);
  }
  await q.query("UPDATE releases SET state = CASE WHEN state = 'scheduled' THEN 'cancelled' ELSE 'revoked' END, effective_to = COALESCE(effective_to, $2), version = version + 1 WHERE document_id = $1 AND state IN ('current','scheduled') AND ($3::text IS NULL OR version_id = $3)", [a.documentId, a.at, a.versionId ?? null]);
  await q.query("UPDATE current_pointers SET version_id = NULL, release_id = NULL, serving_generation_id = NULL, revision = revision + 1, updated_at = $2 WHERE document_id = $1 AND ($3::text IS NULL OR version_id = $3)", [a.documentId, a.at, a.versionId ?? null]);
  await q.query("UPDATE documents SET serving_blocked_reason = $2, current_version_id = CASE WHEN $3::text IS NULL OR current_version_id = $3 THEN NULL ELSE current_version_id END, updated_at = $4, version = version + 1 WHERE id = $1", [a.documentId, `Đã thu hồi (${code}): ${a.reason}`, a.versionId ?? null, a.at]);
  const cleanCode = await nextCode(q, a.tenantId, "CL");
  const cleanupId = newId("cl");
  const items = [
    { key: "serving_gate", label: "Chặn ở cổng phục vụ", state: "done" },
    { key: "index", label: "Xoá chunk chỉ mục", state: "queued" },
    { key: "answer_cache", label: "Vô hiệu cache câu trả lời", state: "done" },
    { key: "download_tokens", label: "Vô hiệu link tải qua gateway", state: "queued" },
    { key: "bundles", label: "Chặn nguồn trong gói agent", state: "queued" },
    { key: "exports", label: "Thu hồi tệp xuất do hệ quản lý", state: "queued" }
  ];
  await q.query("INSERT INTO cleanup_jobs (id, tenant_id, code, kind, document_id, revocation_id, state, items, reconciliation, created_by, created_at) VALUES ($1,$2,$3,'revocation',$4,$5,'queued',$6,'{}',$7,$8)", [cleanupId, a.tenantId, cleanCode, a.documentId, id, JSON.stringify(items), a.actor, a.at]);
  await enqueueJob(q, { tenant_id: a.tenantId, queue: "maintenance", kind: "cleanup.revocation", payload: { cleanup_id: cleanupId }, dedupe_key: `cleanup:${cleanupId}`, correlation_id: a.correlationId, run_after: a.at });
  await writeOutbox(q, { tenant_id: a.tenantId, aggregate_type: "document", aggregate_id: a.documentId, aggregate_version: seq, type: "DocumentRevoked", payload: { document_id: a.documentId, version_id: a.versionId ?? null, revocation_id: id, epoch }, correlation_id: a.correlationId, actor_ref: a.actor, at: a.at });
  return { revocation_id: id, code, epoch, cleanup_job_id: cleanupId, journal_seq: seq };
}

/** Job dọn sau thu hồi: chạy bất đồng bộ, kiểm lại nhật ký trước khi xoá, đối soát phần còn lại. */
registerJobHandler("maintenance", "cleanup.revocation", async (deps, job) => {
  const cleanupId = String(job.payload.cleanup_id);
  const at = deps.clock.nowIso();
  const out = await deps.db.tenantTx(job.tenant_id, async (q) => {
    const c = (await q.query<{ id: string; document_id: string; revocation_id: string; items: any[] }>("SELECT id, document_id, revocation_id, items FROM cleanup_jobs WHERE id = $1", [cleanupId])).rows[0];
    if (!c) return { skipped: true };
    const rv = (await q.query<{ version_id: string | null }>("SELECT version_id FROM revocations WHERE id = $1", [c.revocation_id])).rows[0];
    const vfilter = rv?.version_id ?? null;
    await q.query("DELETE FROM chunks WHERE document_id = $1 AND ($2::text IS NULL OR version_id = $2)", [c.document_id, vfilter]);
    await q.query("UPDATE index_generations SET state = 'purged', retired_at = COALESCE(retired_at, $3) WHERE document_id = $1 AND ($2::text IS NULL OR version_id = $2) AND state <> 'purged'", [c.document_id, vfilter, at]);
    await q.query("UPDATE document_versions SET index_state = 'none' WHERE document_id = $1 AND ($2::text IS NULL OR id = $2) AND content_state = 'revoked'", [c.document_id, vfilter]);
    await q.query("UPDATE download_tokens SET expires_at = LEAST(expires_at, $2) WHERE document_id = $1", [c.document_id, at]);
    await q.query("UPDATE exports SET status = 'revoked' WHERE $1 = ANY(source_versions) OR EXISTS (SELECT 1 FROM document_versions v WHERE v.document_id = $1 AND v.id = ANY(exports.source_versions))", [c.document_id]);
    const bundles = (await q.query<{ bundle_id: string }>("SELECT DISTINCT bv.bundle_id FROM bundle_versions bv, jsonb_array_elements(bv.sources) s WHERE s->>'document_id' = $1", [c.document_id])).rows;
    for (const b of bundles) await q.query("UPDATE knowledge_bundles SET state = CASE WHEN state IN ('active','review') THEN 'suspended' ELSE state END, suspended_reason = $2, updated_at = $3, version = version + 1 WHERE id = $1", [b.bundle_id, "Nguồn trong gói đã bị thu hồi", at]);
    const remaining = Number((await q.query<{ n: number }>("SELECT count(*)::int AS n FROM chunks WHERE document_id = $1 AND ($2::text IS NULL OR version_id = $2)", [c.document_id, vfilter])).rows[0].n);
    const items = c.items.map((i: any) => ({ ...i, state: remaining && i.key === "index" ? "partial" : "done" }));
    await q.query("UPDATE cleanup_jobs SET state = $2, items = $3, reconciliation = $4, finished_at = $5 WHERE id = $1", [cleanupId, remaining ? "partial" : "done", JSON.stringify(items), JSON.stringify({ remaining_chunks: remaining, bundles_suspended: bundles.length, checked_at: at }), at]);
    return { remaining, bundles: bundles.length };
  });
  return { state: "done", result: out } as any;
});

// ------------------------------------------------------------------ đọc qua cổng

export type GateReason = "ok" | "revoked" | "blocked" | "no_current" | "not_indexed" | "index_failed" | "policy_denied" | "ai_disabled";

export interface GateRow {
  document_id: string;
  version_id: string | null;
  generation_id: string | null;
  reason: GateReason;
}

/** Trạng thái cổng cho các tài liệu (đã lọc quyền trước đó). */
export async function gateFor(q: Queryable, docs: DocRow[], opts: { ai: boolean; aiAllowedByLevel: Map<string, boolean>; extraRevoked?: string[] }): Promise<Map<string, GateRow>> {
  const out = new Map<string, GateRow>();
  if (!docs.length) return out;
  const ids = docs.map((d) => d.id);
  const ptrs = (await q.query<{ document_id: string; version_id: string | null; serving_generation_id: string | null }>("SELECT document_id, version_id, serving_generation_id FROM current_pointers WHERE document_id = ANY($1) AND scope_key = 'default'", [ids])).rows;
  const revoked = new Set((await q.query<{ document_id: string; version_id: string | null }>("SELECT document_id, version_id FROM revocations WHERE document_id = ANY($1)", [ids])).rows.map((r) => `${r.document_id}|${r.version_id ?? "*"}`));
  const failed = new Set((await q.query<{ version_id: string }>("SELECT v.id AS version_id FROM document_versions v WHERE v.document_id = ANY($1) AND v.index_state = 'failed'", [ids])).rows.map((r) => r.version_id));
  for (const d of docs) {
    const p = ptrs.find((x) => x.document_id === d.id);
    const vid = p?.version_id ?? null;
    let reason: GateReason = "ok";
    if (revoked.has(`${d.id}|*`) || (vid && revoked.has(`${d.id}|${vid}`)) || opts.extraRevoked?.includes(d.id)) reason = "revoked";
    else if (d.serving_blocked_reason || d.lifecycle !== "active") reason = "blocked";
    else if (!vid) reason = "no_current";
    else if (opts.ai && opts.aiAllowedByLevel.get(d.classification) === false) reason = "policy_denied";
    else if (!p?.serving_generation_id) reason = failed.has(vid) ? "index_failed" : "not_indexed";
    out.set(d.id, { document_id: d.id, version_id: vid, generation_id: reason === "ok" ? p!.serving_generation_id : null, reason });
  }
  return out;
}

export interface ServingChunk {
  id: string;
  document_id: string;
  code: string;
  title: string;
  doc_type: string;
  classification: string;
  space_id: string;
  version_id: string;
  version_label: string;
  effective_from: string | null;
  review_due_at: string | null;
  anchor_id: string;
  section_path: string;
  section_title: string | null;
  page: number | null;
  text: string;
  context_prefix: string;
  text_folded: string;
  flags: string[];
}

/**
 * Lấy các đoạn ĐƯỢC PHỤC VỤ cho principal(s): lọc tenant (RLS) + ACL + phân loại + cổng TRƯỚC khi đọc nội dung (AC02, AC34).
 * purpose 'answer' | 'agent' còn bị chặn khi runbook tắt AI retrieval hoặc mức phân loại không cho AI.
 */
export async function servingChunks(ctx: Ctx, opts: { purpose: "search" | "answer" | "agent" | "eval"; principals?: Principal[]; documentIds?: string[]; extraRevoked?: string[] }): Promise<{ chunks: ServingChunk[]; not_ready: { document_id: string; code: string; title: string; reason: GateReason }[]; allowed_documents: number; denied_documents: number }> {
  await activateDue(ctx);
  const ai = opts.purpose !== "search";
  if (ai && !(await flagEnabled(asQ(ctx), "ai_retrieval"))) throw new DomainError("AUTOMATION_FROZEN", "AI retrieval đang tắt theo runbook");
  const snap = await aclSnapshot(ctx);
  const ps = opts.principals ?? [ctx.principal];
  const all = await loadDocuments(ctx, opts.documentIds ? "d.id = ANY($1)" : "TRUE", opts.documentIds ? [opts.documentIds] : []);
  const allowed = all.filter((d) => decideFor(snap, ps, d, "read").allowed);
  const levels = new Map([...snap.policies.values()].map((p) => [p.level, p.ai_allowed]));
  const gate = await gateFor(asQ(ctx), allowed, { ai, aiAllowedByLevel: levels, extraRevoked: opts.extraRevoked });
  const ok = [...gate.values()].filter((g) => g.reason === "ok");
  const notReady = allowed.filter((d) => ["not_indexed", "index_failed"].includes(gate.get(d.id)!.reason)).map((d) => ({ document_id: d.id, code: d.code, title: d.title, reason: gate.get(d.id)!.reason }));
  if (!ok.length) return { chunks: [], not_ready: notReady, allowed_documents: allowed.length, denied_documents: all.length - allowed.length };
  const rows = await ctx.q<ServingChunk>(
    `SELECT c.id, c.document_id, d.code, d.title, d.type AS doc_type, d.classification, d.space_id, c.version_id, v.label AS version_label, v.effective_from, d.review_due_at::text AS review_due_at,
            c.anchor_id, c.section_path, c.section_title, c.page, c.text, c.context_prefix, c.text_folded, c.flags
       FROM chunks c JOIN documents d ON d.id = c.document_id JOIN document_versions v ON v.id = c.version_id
      WHERE c.generation_id = ANY($1) ORDER BY d.code, c.start_offset`,
    [ok.map((g) => g.generation_id)]
  );
  // Phòng thủ: chunk phải đúng version của con trỏ (không trộn thế hệ)
  const byDoc = new Map(ok.map((g) => [g.document_id, g.version_id]));
  return { chunks: rows.filter((r) => byDoc.get(r.document_id) === r.version_id).map((r) => ({ ...r, effective_from: r.effective_from ? new Date(r.effective_from).toISOString() : null })), not_ready: notReady, allowed_documents: allowed.length, denied_documents: all.length - allowed.length };
}

/**
 * Đọc nguồn qua cổng (GET /source/:anchor_id, AC03, AC04): kiểm quyền HIỆN TẠI + nhật ký thu hồi mỗi lần.
 * Bản đã thay thế vẫn mở được để đối chiếu nhưng gắn cảnh báo "không còn hiện hành"; bản bị thu hồi/chặn thì từ chối.
 */
export async function readSource(ctx: Ctx, anchorId: string, action: AclAction = "read"): Promise<{ document: DocRow; version: { id: string; label: string; content_state: string; effective_from: string | null; effective_to: string | null }; anchor: { id: string; section_path: string; section_title: string | null; page: number | null; start_offset: number; end_offset: number }; content: string; stale: boolean; warnings: string[] }> {
  const anc = (await ctx.q<{ id: string; document_id: string; version_id: string; section_path: string; section_title: string | null; page: number | null; start_offset: number; end_offset: number }>("SELECT id, document_id, version_id, section_path, section_title, page, start_offset, end_offset FROM citation_anchors WHERE id = $1", [anchorId]))[0];
  if (!anc) throw new DomainError("NOT_FOUND", "Không có nguồn khả dụng trong phạm vi");
  const doc = (await loadDocuments(ctx, "d.id = $1", [anc.document_id]))[0];
  if (!doc) throw new DomainError("NOT_FOUND", "Không có nguồn khả dụng trong phạm vi");
  const snap = await aclSnapshot(ctx);
  if (!decideFor(snap, [ctx.principal], doc, action).allowed) throw new DomainError("NOT_FOUND", "Không có nguồn khả dụng trong phạm vi");
  if (await isRevoked(asQ(ctx), doc.id, anc.version_id)) throw new DomainError("REVOKED", "Nguồn đã bị thu hồi; không mở lại qua ứng dụng");
  if (doc.serving_blocked_reason) throw new DomainError("REVOKED", "Nguồn đang bị chặn phục vụ");
  const v = (await ctx.q<{ id: string; label: string; content: string; content_state: string; effective_from: Date | null; effective_to: Date | null }>("SELECT id, label, content, content_state, effective_from, effective_to FROM document_versions WHERE id = $1", [anc.version_id]))[0];
  if (!v) throw new DomainError("NOT_FOUND");
  const warnings: string[] = [];
  const stale = v.content_state !== "current";
  if (stale) warnings.push(`Phiên bản ${v.label} không còn hiện hành (trạng thái: ${v.content_state}); chỉ dùng để đối chiếu`);
  const content = v.content.slice(anc.start_offset, anc.end_offset).trim() || v.content;
  return { document: doc, version: { id: v.id, label: v.label, content_state: v.content_state, effective_from: v.effective_from ? new Date(v.effective_from).toISOString() : null, effective_to: v.effective_to ? new Date(v.effective_to).toISOString() : null }, anchor: { id: anc.id, section_path: anc.section_path, section_title: anc.section_title, page: anc.page, start_offset: anc.start_offset, end_offset: anc.end_offset }, content, stale, warnings };
}
