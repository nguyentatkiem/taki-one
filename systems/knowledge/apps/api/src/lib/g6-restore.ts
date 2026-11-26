/**
 * G6 · sao lưu và diễn tập khôi phục (đặc tả mục 14; master prompt mục 9; AC39).
 *
 * Sao lưu: ảnh chụp NHẤT QUÁN (một transaction) các bảng phục vụ của doanh nghiệp ra kho byte (JSON + sha256), kèm mốc nhật ký thu hồi.
 * Khôi phục (chạy khi traffic ĐÃ đóng):
 *   1. kiểm toàn vẹn object (checksum, đúng doanh nghiệp)
 *   2. khôi phục bảng từ bản sao lưu (upsert; bảng xoá được thì bỏ dòng mới hơn bản sao lưu)
 *   3. áp nhật ký thu hồi NGOÀI DB mới nhất (readJournal): thu hồi tài liệu, thu hồi grant, deny mới, giữ pháp lý
 *   4. kiểm con trỏ hiện hành
 *   5. dựng lại chỉ mục đúng thế hệ của bản hiện hành
 *   6. kiểm cổng phục vụ: mọi tài liệu trong nhật ký thu hồi phải bị chặn
 * Mở traffic chỉ khi các bước kiểm đạt. Không tự tuyên bố đạt RPO/RTO: chỉ ghi số đo được trong lần diễn tập.
 *
 * Giới hạn đã biết (ghi rõ trong bước): bảng append-only (revocations, audit_events, acl_grant_events) và bảng runtime không được
 * xoá (documents, document_versions, releases) KHÔNG bị lùi về bản sao lưu bằng vai trò ứng dụng; dòng mới hơn được giữ và báo cáo.
 */
import { createHash } from "node:crypto";
import type { Queryable } from "@taki/db";
import { newId } from "@taki/domain";
import { buildGeneration } from "./serving";
import { putObject, readJournal, readObject, objectExists } from "./storage";

export const BACKUP_TABLES = ["documents", "document_versions", "releases", "current_pointers", "index_generations", "citation_anchors", "chunks", "acl_grants", "acl_epochs", "revocations", "legal_holds", "deletion_requests"] as const;

/** Bảng khôi phục đủ (upsert + bỏ dòng mới hơn bản sao lưu). */
const FULL = ["index_generations", "citation_anchors", "chunks", "current_pointers", "acl_grants"];
/** Bảng chỉ upsert: không xoá được bằng vai trò ứng dụng, hoặc là kiểm soát lưu giữ (giữ dòng mới hơn: an toàn theo hướng giữ lại). */
const UPSERT_ONLY = ["documents", "document_versions", "releases", "legal_holds", "deletion_requests"];
const PK: Record<string, string[]> = {
  documents: ["id"], document_versions: ["id"], releases: ["id"], current_pointers: ["tenant_id", "document_id", "scope_key"], index_generations: ["id"],
  citation_anchors: ["id"], chunks: ["id"], acl_grants: ["id"], legal_holds: ["id"], deletion_requests: ["id"], acl_epochs: ["tenant_id"], revocations: ["id"]
};
/** Thứ tự upsert (bảng cha trước). */
const UPSERT_ORDER = ["documents", "document_versions", "releases", "index_generations", "citation_anchors", "chunks", "current_pointers", "acl_grants", "legal_holds", "deletion_requests"];

export interface BackupPayload {
  format: "taki-kos-backup@1";
  tenant_id: string;
  created_at: string;
  journal_seq: number;
  tables: Record<string, Record<string, any>[]>;
}

export function backupKey(tenantId: string, backupId: string) {
  return `backups/${tenantId}/${backupId}.json`;
}

export function sha256(s: string) {
  return `sha256:${createHash("sha256").update(s).digest("hex")}`;
}

/** Mốc nhật ký: số thứ tự lớn nhất đã cấp (mục nhật ký sau sao lưu có số lớn hơn). */
export async function journalCutoff(q: Queryable, tenantId: string): Promise<number> {
  const seqRow = (await q.query<{ last_value: string; is_called: boolean }>("SELECT last_value::text AS last_value, is_called FROM revocation_journal_seq")).rows[0];
  const seqNow = seqRow ? Number(seqRow.last_value) - (seqRow.is_called ? 0 : 1) : 0;
  const dbMax = Number((await q.query<{ m: string | null }>("SELECT max(journal_seq)::text AS m FROM revocations")).rows[0]?.m ?? 0);
  const fileMax = readJournal(tenantId).reduce((m, e) => Math.max(m, Number(e.seq ?? 0)), 0);
  return Math.max(seqNow, dbMax, fileMax);
}

/** Ảnh chụp nhất quán các bảng phục vụ (gọi TRONG transaction, RLS giới hạn đúng doanh nghiệp). */
export async function snapshotTables(q: Queryable, tenantId: string, at: string): Promise<{ payload: BackupPayload; rowCount: number }> {
  const tables: Record<string, Record<string, any>[]> = {};
  let rowCount = 0;
  for (const t of BACKUP_TABLES) {
    const rows = (await q.query<{ r: Record<string, any> }>(`SELECT to_jsonb(x) AS r FROM ${t} x`)).rows.map((r) => r.r);
    tables[t] = rows;
    rowCount += rows.length;
  }
  return { payload: { format: "taki-kos-backup@1", tenant_id: tenantId, created_at: at, journal_seq: await journalCutoff(q, tenantId), tables }, rowCount };
}

export function writeBackupObject(key: string, payload: BackupPayload): { checksum: string; size: number } {
  const raw = JSON.stringify(payload);
  putObject(key, raw);
  return { checksum: sha256(raw), size: Buffer.byteLength(raw) };
}

export function loadBackupObject(key: string, checksum: string | null, tenantId: string): { payload: BackupPayload | null; ok: boolean; problem: string | null } {
  if (!objectExists(key)) return { payload: null, ok: false, problem: "Không tìm thấy object sao lưu trong kho byte" };
  const raw = readObject(key).toString("utf8");
  if (checksum && sha256(raw) !== checksum) return { payload: null, ok: false, problem: "Checksum object sao lưu không khớp (có thể đã bị sửa hoặc hỏng)" };
  let payload: BackupPayload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return { payload: null, ok: false, problem: "Object sao lưu không đọc được" };
  }
  if (payload.format !== "taki-kos-backup@1") return { payload: null, ok: false, problem: "Định dạng sao lưu không hỗ trợ" };
  if (payload.tenant_id !== tenantId) return { payload: null, ok: false, problem: "Bản sao lưu thuộc doanh nghiệp khác" };
  return { payload, ok: true, problem: null };
}

async function columnsOf(q: Queryable, table: string): Promise<string[]> {
  return (await q.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position", [table])).rows.map((r) => r.column_name);
}

async function upsertRows(q: Queryable, table: string, rows: Record<string, any>[]): Promise<number> {
  if (!rows.length) return 0;
  const cols = await columnsOf(q, table);
  const pk = PK[table];
  const list = cols.map((c) => `"${c}"`).join(",");
  const upd = cols.filter((c) => !pk.includes(c)).map((c) => `"${c}" = EXCLUDED."${c}"`).join(", ");
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200);
    await q.query(`INSERT INTO ${table} (${list}) SELECT ${list} FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb) ON CONFLICT (${pk.join(",")}) DO UPDATE SET ${upd}`, [JSON.stringify(chunk)]);
  }
  return rows.length;
}

const keyOf = (table: string, r: Record<string, any>) => PK[table].map((k) => String(r[k])).join("|");

export interface StepResult {
  key: string;
  label: string;
  state: "done" | "failed" | "skipped";
  started_at: string;
  duration_ms: number;
  detail: Record<string, unknown>;
  note?: string | null;
}

/** Bước 2: khôi phục bảng từ bản sao lưu. */
export async function restoreTables(q: Queryable, payload: BackupPayload, at: string): Promise<Record<string, unknown>> {
  const detail: Record<string, unknown> = {};
  // Dòng hiện có (để biết dòng mới hơn bản sao lưu)
  const live: Record<string, Set<string>> = {};
  for (const t of [...FULL, ...UPSERT_ONLY]) {
    const pk = PK[t];
    live[t] = new Set((await q.query<Record<string, any>>(`SELECT ${pk.map((k) => `"${k}"`).join(",")} FROM ${t}`)).rows.map((r) => keyOf(t, r)));
  }
  const inBackup: Record<string, Set<string>> = {};
  for (const t of [...FULL, ...UPSERT_ONLY]) inBackup[t] = new Set((payload.tables[t] ?? []).map((r) => keyOf(t, r)));
  // Bỏ dòng mới hơn bản sao lưu ở bảng khôi phục đủ (chunk trước thế hệ chỉ mục vì khoá ngoại)
  const removed: Record<string, number> = {};
  for (const t of ["chunks", "index_generations", "citation_anchors", "current_pointers", "acl_grants"]) {
    const extra = [...live[t]].filter((k) => !inBackup[t].has(k));
    removed[t] = extra.length;
    if (!extra.length) continue;
    if (t === "current_pointers") {
      for (const k of extra) {
        const [, doc, scope] = k.split("|");
        await q.query("DELETE FROM current_pointers WHERE document_id = $1 AND scope_key = $2", [doc, scope]);
      }
    } else {
      await q.query(`DELETE FROM ${t} WHERE id = ANY($1)`, [extra]);
    }
  }
  // Bản phát hành mới hơn (không xoá được): huỷ hiệu lực để không trùng bản hiện hành của bản sao lưu
  const newerReleases = [...live.releases].filter((k) => !inBackup.releases.has(k));
  if (newerReleases.length) await q.query("UPDATE releases SET state = 'cancelled', version = version + 1 WHERE id = ANY($1) AND state IN ('current','scheduled')", [newerReleases]);
  const kept: Record<string, number> = {};
  for (const t of UPSERT_ONLY) kept[t] = [...live[t]].filter((k) => !inBackup[t].has(k)).length;
  const restored: Record<string, number> = {};
  for (const t of UPSERT_ORDER) {
    const rows = payload.tables[t] ?? [];
    if (t === "releases") {
      // Hai lượt để không vi phạm "một bản hiện hành cho mỗi tài liệu + phạm vi"
      const cur = rows.filter((r) => r.state === "current");
      const rest = rows.filter((r) => r.state !== "current");
      await q.query("UPDATE releases SET state = 'superseded', version = version + 1 WHERE state = 'current' AND id <> ALL($1)", [cur.map((r) => r.id)]);
      restored[t] = (await upsertRows(q, t, rest)) + (await upsertRows(q, t, cur));
      continue;
    }
    restored[t] = await upsertRows(q, t, rows);
  }
  // Epoch: lấy max để không lùi epoch (cache theo epoch cũ không được dùng lại); tăng thêm ở bước áp nhật ký
  const ep = payload.tables.acl_epochs?.[0];
  if (ep) await q.query("UPDATE acl_epochs SET epoch = GREATEST(epoch, $1::bigint), changed_at = $2, reason = 'Khôi phục từ bản sao lưu'", [ep.epoch, at]);
  detail.restored_rows = restored;
  detail.removed_newer_rows = removed;
  detail.newer_rows_kept = kept;
  detail.newer_releases_cancelled = newerReleases.length;
  detail.not_restored = ["revocations (append-only, nhật ký ngoài DB áp lại ở bước sau)", "audit_events, acl_grant_events (append-only, lưu riêng)"];
  return detail;
}

/** Áp tác dụng chặn phục vụ của một mục thu hồi tài liệu (giống recordRevocation, không tạo mã mới hay mục nhật ký mới). */
async function applyDocumentRevocation(q: Queryable, tenantId: string, e: Record<string, any>, at: string): Promise<{ inserted: boolean }> {
  const exists = (await q.query("SELECT 1 FROM revocations WHERE code = $1", [e.code])).rows.length > 0;
  if (!exists) {
    await q.query("INSERT INTO revocations (id, tenant_id, code, document_id, version_id, scope, reason, kind, epoch, revoked_by, revoked_at, journal_seq) VALUES ($1,$2,$3,$4,$5,'{}',$6,$7,$8,'system:journal_replay',$9,$10)", [newId("rv"), tenantId, e.code, e.document_id, e.version_id ?? null, e.reason ?? "Áp lại từ nhật ký thu hồi", e.kind ?? "content", e.epoch ?? 1, e.revoked_at ?? at, e.seq]);
  }
  const vid = e.version_id ?? null;
  if (vid) await q.query("UPDATE document_versions SET content_state = 'revoked', updated_at = $2 WHERE id = $1 AND content_state IN ('current','superseded','archived','approved')", [vid, at]);
  else await q.query("UPDATE document_versions SET content_state = 'revoked', updated_at = $2 WHERE document_id = $1 AND content_state IN ('current','superseded','archived','approved')", [e.document_id, at]);
  await q.query("UPDATE releases SET state = CASE WHEN state = 'scheduled' THEN 'cancelled' ELSE 'revoked' END, effective_to = COALESCE(effective_to, $2), version = version + 1 WHERE document_id = $1 AND state IN ('current','scheduled') AND ($3::text IS NULL OR version_id = $3)", [e.document_id, at, vid]);
  await q.query("UPDATE current_pointers SET version_id = NULL, release_id = NULL, serving_generation_id = NULL, revision = revision + 1, updated_at = $2 WHERE document_id = $1 AND ($3::text IS NULL OR version_id = $3)", [e.document_id, at, vid]);
  await q.query("UPDATE documents SET serving_blocked_reason = COALESCE(serving_blocked_reason, $2), current_version_id = CASE WHEN $3::text IS NULL OR current_version_id = $3 THEN NULL ELSE current_version_id END, updated_at = $4, version = version + 1 WHERE id = $1", [e.document_id, `Đã thu hồi (${e.code}): áp lại từ nhật ký khi khôi phục`, vid, at]);
  await q.query("DELETE FROM chunks WHERE document_id = $1 AND ($2::text IS NULL OR version_id = $2)", [e.document_id, vid]);
  await q.query("UPDATE index_generations SET state = 'purged', retired_at = COALESCE(retired_at, $3) WHERE document_id = $1 AND ($2::text IS NULL OR version_id = $2) AND state <> 'purged'", [e.document_id, vid, at]);
  return { inserted: !exists };
}

/** Bước 3: áp nhật ký ngoài DB mới nhất (idempotent). */
export async function applyJournal(q: Queryable, tenantId: string, backupSeq: number, at: string): Promise<Record<string, unknown>> {
  const entries = readJournal(tenantId).sort((a, b) => Number(a.seq ?? 0) - Number(b.seq ?? 0));
  const after = entries.filter((e) => Number(e.seq ?? 0) > backupSeq);
  let revocationRowsReinserted = 0;
  let docRevocations = 0;
  let grantsRevoked = 0;
  let deniesRestored = 0;
  let holdsRestored = 0;
  const revokedDocs = new Set<string>();
  for (const e of entries) {
    const kind = String(e.kind ?? "content");
    if (["content", "source_access_lost", "legal", "delete_request"].includes(kind) && e.document_id) {
      const r = await applyDocumentRevocation(q, tenantId, e, at);
      if (r.inserted) revocationRowsReinserted++;
      docRevocations++;
      revokedDocs.add(String(e.document_id));
    } else if (kind === "acl_grant_revoked" && e.grant_id) {
      const r = await q.query("UPDATE acl_grants SET revoked_at = $2, revoked_by = $3 WHERE id = $1 AND revoked_at IS NULL RETURNING id", [e.grant_id, e.revoked_at ?? at, e.revoked_by ?? "system:journal_replay"]);
      grantsRevoked += r.rows.length;
    } else if (kind === "acl_deny_added" && e.grant?.id) {
      const g = e.grant;
      const r = await q.query("INSERT INTO acl_grants (id, tenant_id, subject_type, subject_id, resource_type, resource_id, action, effect, expires_at, reason, granted_by, granted_at, policy_epoch) VALUES ($1,$2,$3,$4,$5,$6,$7,'deny',$8,$9,$10,$11,$12) ON CONFLICT (id) DO NOTHING RETURNING id", [g.id, tenantId, g.subject_type, g.subject_id, g.resource_type, g.resource_id, g.action, g.expires_at ?? null, g.reason ?? null, g.granted_by ?? "system:journal_replay", g.granted_at ?? at, g.policy_epoch ?? 1]);
      deniesRestored += r.rows.length;
    } else if (kind === "legal_hold_placed" && e.hold?.id) {
      const h = e.hold;
      const r = await q.query("INSERT INTO legal_holds (id, tenant_id, document_id, reason, active, placed_by, placed_at) VALUES ($1,$2,$3,$4,true,$5,$6) ON CONFLICT (id) DO NOTHING RETURNING id", [h.id, tenantId, h.document_id, h.reason ?? "Áp lại từ nhật ký", h.placed_by ?? "system:journal_replay", h.placed_at ?? at]);
      holdsRestored += r.rows.length;
    }
  }
  // Cờ giữ pháp lý trên tài liệu đồng bộ theo bảng legal_holds
  await q.query("UPDATE documents d SET legal_hold = EXISTS (SELECT 1 FROM legal_holds h WHERE h.document_id = d.id AND h.active) WHERE d.legal_hold IS DISTINCT FROM EXISTS (SELECT 1 FROM legal_holds h WHERE h.document_id = d.id AND h.active)");
  // Tăng epoch vượt mọi epoch đã thấy: cache theo quyền cũ không được dùng lại sau khôi phục
  const maxJournalEpoch = entries.reduce((m, e) => Math.max(m, Number(e.epoch ?? 0)), 0);
  const ep = await q.query<{ epoch: string }>("UPDATE acl_epochs SET epoch = GREATEST(epoch, $1::bigint) + 1, changed_at = $2, reason = 'Khôi phục: áp nhật ký thu hồi' RETURNING epoch::text AS epoch", [maxJournalEpoch, at]);
  await q.query("DELETE FROM answer_cache");
  return {
    journal_entries: entries.length,
    entries_after_backup: after.length,
    after_backup: after.map((e) => ({ seq: Number(e.seq), kind: e.kind ?? "content", code: e.code ?? null, document_id: e.document_id ?? null, grant_id: e.grant_id ?? e.grant?.id ?? null })),
    document_revocations_applied: docRevocations,
    revocation_rows_reinserted: revocationRowsReinserted,
    grants_revoked_again: grantsRevoked,
    deny_grants_restored: deniesRestored,
    legal_holds_restored: holdsRestored,
    revoked_documents: [...revokedDocs],
    epoch_after: Number(ep.rows[0]?.epoch ?? 0)
  };
}

/** Bước 4: kiểm con trỏ hiện hành (một bản hiện hành mỗi tài liệu, không trỏ bản bị thu hồi, tài liệu không bị chặn). */
export async function verifyPointers(q: Queryable, at: string): Promise<{ ok: boolean; detail: Record<string, unknown> }> {
  const ptrs = (await q.query<{ document_id: string; version_id: string | null; serving_generation_id: string | null }>("SELECT document_id, version_id, serving_generation_id FROM current_pointers WHERE scope_key = 'default'")).rows;
  const issues: { document_id: string; issue: string }[] = [];
  let fixedDocPointer = 0;
  for (const p of ptrs) {
    if (!p.version_id) continue;
    const v = (await q.query<{ content_state: string; document_id: string }>("SELECT content_state, document_id FROM document_versions WHERE id = $1", [p.version_id])).rows[0];
    if (!v || v.document_id !== p.document_id) issues.push({ document_id: p.document_id, issue: "Con trỏ trỏ tới phiên bản không thuộc tài liệu" });
    else if (v.content_state !== "current") issues.push({ document_id: p.document_id, issue: `Con trỏ trỏ tới bản ở trạng thái ${v.content_state}` });
    const rv = (await q.query("SELECT 1 FROM revocations WHERE document_id = $1 AND (version_id IS NULL OR version_id = $2) LIMIT 1", [p.document_id, p.version_id])).rows.length;
    if (rv) issues.push({ document_id: p.document_id, issue: "Con trỏ trỏ tới bản đã thu hồi" });
    const d = (await q.query<{ current_version_id: string | null }>("SELECT current_version_id FROM documents WHERE id = $1", [p.document_id])).rows[0];
    if (d && d.current_version_id !== p.version_id) {
      await q.query("UPDATE documents SET current_version_id = $2, updated_at = $3 WHERE id = $1", [p.document_id, p.version_id, at]);
      fixedDocPointer++;
    }
  }
  const multi = (await q.query<{ document_id: string; n: number }>("SELECT document_id, count(*)::int AS n FROM document_versions WHERE content_state = 'current' GROUP BY document_id HAVING count(*) > 1")).rows;
  for (const m of multi) issues.push({ document_id: m.document_id, issue: `${m.n} bản cùng ở trạng thái hiện hành` });
  const orphan = (await q.query<{ id: string; document_id: string }>("SELECT v.id, v.document_id FROM document_versions v WHERE v.content_state = 'current' AND NOT EXISTS (SELECT 1 FROM current_pointers p WHERE p.document_id = v.document_id AND p.version_id = v.id)")).rows;
  for (const o of orphan) issues.push({ document_id: o.document_id, issue: "Bản hiện hành không có con trỏ" });
  return { ok: issues.length === 0, detail: { pointers_checked: ptrs.filter((p) => p.version_id).length, documents_cache_fixed: fixedDocPointer, issues } };
}

/** Bước 5: dựng lại chỉ mục đúng thế hệ cho từng bản hiện hành (thế hệ cũ nghỉ, chunk cũ bỏ, không trộn hai bản). */
export async function rebuildIndex(q: Queryable, tenantId: string, at: string): Promise<{ ok: boolean; detail: Record<string, unknown> }> {
  const ptrs = (await q.query<{ document_id: string; version_id: string }>("SELECT document_id, version_id FROM current_pointers WHERE scope_key = 'default' AND version_id IS NOT NULL ORDER BY document_id")).rows;
  const rebuilt: { document_id: string; version_id: string; generation_id: string; state: string; chunk_count: number; chunks_match_version: boolean }[] = [];
  for (const p of ptrs) {
    await q.query("DELETE FROM chunks WHERE document_id = $1", [p.document_id]);
    await q.query("UPDATE index_generations SET state = 'retired', retired_at = COALESCE(retired_at, $2) WHERE document_id = $1 AND state IN ('serving','ready','building')", [p.document_id, at]);
    await q.query("UPDATE current_pointers SET serving_generation_id = NULL, updated_at = $2 WHERE document_id = $1 AND scope_key = 'default'", [p.document_id, at]);
    const g = await buildGeneration(q, tenantId, p.version_id, at);
    const wrong = Number((await q.query<{ n: number }>("SELECT count(*)::int AS n FROM chunks WHERE generation_id = $1 AND version_id <> $2", [g.generation_id, p.version_id])).rows[0].n);
    rebuilt.push({ document_id: p.document_id, version_id: p.version_id, generation_id: g.generation_id, state: g.state, chunk_count: g.chunk_count, chunks_match_version: wrong === 0 });
  }
  // Tài liệu không có bản hiện hành: không còn chunk nào được phục vụ
  const stray = Number((await q.query<{ n: number }>("SELECT count(*)::int AS n FROM chunks c WHERE NOT EXISTS (SELECT 1 FROM current_pointers p WHERE p.document_id = c.document_id AND p.serving_generation_id = c.generation_id)")).rows[0].n);
  const ok = rebuilt.every((r) => r.chunks_match_version) && stray === 0;
  return { ok, detail: { rebuilt, serving: rebuilt.filter((r) => r.state === "serving").length, failed: rebuilt.filter((r) => r.state === "failed").map((r) => r.document_id), stray_chunks: stray } };
}

/** Bước 6: kiểm cổng phục vụ: tài liệu trong nhật ký thu hồi phải bị chặn (không con trỏ, không chunk, có lý do chặn). */
export async function verifyGate(q: Queryable, revokedDocs: string[]): Promise<{ ok: boolean; detail: Record<string, unknown> }> {
  const all = (await q.query<{ document_id: string }>("SELECT DISTINCT document_id FROM revocations")).rows.map((r) => r.document_id);
  const docs = [...new Set([...all, ...revokedDocs])];
  const leaks: { document_id: string; issue: string }[] = [];
  for (const d of docs) {
    const rvAll = (await q.query("SELECT 1 FROM revocations WHERE document_id = $1 AND version_id IS NULL LIMIT 1", [d])).rows.length > 0;
    if (!rvAll) continue; // thu hồi theo phiên bản: con trỏ đã được kiểm ở bước 4
    const ptr = (await q.query<{ version_id: string | null; serving_generation_id: string | null }>("SELECT version_id, serving_generation_id FROM current_pointers WHERE document_id = $1", [d])).rows.find((p) => p.version_id || p.serving_generation_id);
    if (ptr) leaks.push({ document_id: d, issue: "Còn con trỏ hoặc thế hệ phục vụ" });
    const chunks = Number((await q.query<{ n: number }>("SELECT count(*)::int AS n FROM chunks WHERE document_id = $1", [d])).rows[0].n);
    if (chunks) leaks.push({ document_id: d, issue: `Còn ${chunks} chunk` });
    const doc = (await q.query<{ serving_blocked_reason: string | null }>("SELECT serving_blocked_reason FROM documents WHERE id = $1", [d])).rows[0];
    if (doc && !doc.serving_blocked_reason) leaks.push({ document_id: d, issue: "Tài liệu chưa gắn lý do chặn phục vụ" });
  }
  return { ok: leaks.length === 0, detail: { revoked_documents_checked: docs.length, leaks } };
}
