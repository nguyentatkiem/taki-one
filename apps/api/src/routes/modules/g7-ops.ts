/**
 * M32 Kết nối và nhật ký hệ thống (đặc tả mục 16, 17; AC28): kết nối (trạng thái, đồng bộ cuối, lỗi, bản ghi bị ảnh hưởng), kiểm tra
 * kết nối MÔ PHỎNG (không gọi bên ngoài), webhook nhận vào + phát lại có kiểm soát (processReceipt), outbox chờ/độ trễ, dead letter,
 * nhật ký audit (lọc đối tượng/người/thời gian), cảnh báo vận hành, sao lưu MÃ HOÁ + kiểm thử khôi phục vào CSDL cô lập có bằng chứng
 * (đếm dòng + checksum theo bảng, RLS, ACL chia sẻ theo thành viên, ánh xạ hợp nhất, audit chống sửa, đo RPO/RTO).
 * Quản trị kỹ thuật không đọc nội dung khách: payload webhook chỉ hiện tên trường.
 */
import type { FastifyInstance } from "fastify";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { newId } from "@taki/domain";
import { stableStringify } from "@taki/domain/hash";
import { insertRows, openDb, type Db } from "@taki/db";
import { registerJobHandler, type RuntimeDeps } from "@taki/runtime";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { iso, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { acceptJob, membersLite } from "../../lib/common";
import { processReceipt, webhookProcessor } from "../../lib/webhook";
import { customerVisibilitySql, leadVisibilitySql, opportunityVisibilitySql } from "../../lib/access";
import { g7Config, memberCtx, openAlert } from "./g7-shared";

const SOURCE_OF: Record<string, string> = { website_form: "lead_form", finance: "finance", orders: "orders" };
const CATEGORY_LABEL: Record<string, string> = { workspace: "Việc, lịch và thẻ CRM", ads: "Lead, UTM, chi phí", finance: "Thu và hoàn đối soát", lms: "Yêu cầu ghi danh", orders: "Đơn hàng liên kết", messaging: "Gửi tin cho khách", hr: "Danh tính, nghỉ phép", website: "Form đăng ký" };
const STATUS_LABEL: Record<string, string> = { not_connected: "Chưa kết nối", evaluating: "Đang đánh giá", connected: "Kết nối mô phỏng", error: "Lỗi", disabled: "Đã tắt" };
const WH_STATUS: Record<string, string> = { accepted: "Đã nhận", processed: "Đã xử lý", rejected_signature: "Sai chữ ký", rejected_replay: "Chặn phát lại (quá hạn)", duplicate: "Trùng, đã bỏ", failed: "Lỗi xử lý", dead_letter: "Hàng lỗi cuối" };

/** Bảng không đưa vào bản sao lưu nghiệp vụ (hạ tầng, phiên, khoá chống lặp, chính bản sao lưu). */
const BACKUP_EXCLUDE = new Set(["jobs", "outbox_events", "inbox_receipts", "dead_letters", "idempotency_keys", "sessions", "login_attempts", "mfa_challenges", "password_resets", "schema_migrations", "backups", "restore_tests", "tenants", "users"]);
const RPO_MAX_MIN = 24 * 60;
const RTO_MAX_MIN = 4 * 60;

// ---------------------------------------------------------------- Mã hoá bản sao lưu

function backupKey(tenant: string): Buffer {
  return createHash("sha256").update(`${g7Config().signedUrlSecret}:backup:${tenant}`).digest();
}
function encrypt(tenant: string, plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", backupKey(tenant), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `v1:${iv.toString("base64")}:${c.getAuthTag().toString("base64")}:${enc.toString("base64")}`;
}
function decrypt(tenant: string, blob: string): string {
  const [v, iv, tag, data] = blob.split(":");
  if (v !== "v1") throw new Error("Định dạng bản sao lưu không hỗ trợ");
  const d = createDecipheriv("aes-256-gcm", backupKey(tenant), Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(data, "base64")), d.final()]).toString("utf8");
}

const norm = (rows: unknown[]) => JSON.parse(JSON.stringify(rows)) as Record<string, unknown>[];
function checksum(rows: Record<string, unknown>[]): string {
  const sorted = [...rows].map((r) => stableStringify(r)).sort();
  return createHash("sha256").update(sorted.join("\n")).digest("hex");
}

/** Bảng nghiệp vụ có tenant_id theo thứ tự khoá ngoại (cha trước con) + cột tự tham chiếu. */
async function tenantTables(db: Db, tenant: string): Promise<{ order: string[]; selfRefs: Record<string, string[]> }> {
  const tables = (await db.tq<{ table_name: string }>(tenant, "SELECT DISTINCT c.table_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_name = c.table_name AND t.table_schema = c.table_schema WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'")).map((r) => r.table_name).filter((t) => !BACKUP_EXCLUDE.has(t));
  const fks = await db.tq<{ child: string; parent: string; col: string }>(tenant, "SELECT con.conrelid::regclass::text AS child, con.confrelid::regclass::text AS parent, a.attname AS col FROM pg_constraint con JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = ANY(con.conkey) WHERE con.contype = 'f'");
  const set = new Set(tables);
  const deps = new Map<string, Set<string>>(tables.map((t) => [t, new Set<string>()]));
  const selfRefs: Record<string, string[]> = {};
  for (const f of fks) {
    if (!set.has(f.child)) continue;
    if (f.child === f.parent) (selfRefs[f.child] ??= []).push(f.col);
    else if (set.has(f.parent)) deps.get(f.child)!.add(f.parent);
  }
  const order: string[] = [];
  const seen = new Set<string>();
  const visit = (t: string, stack: Set<string>) => {
    if (seen.has(t) || stack.has(t)) return;
    stack.add(t);
    for (const p of [...deps.get(t)!].sort()) visit(p, stack);
    stack.delete(t);
    seen.add(t);
    order.push(t);
  };
  for (const t of [...tables].sort()) visit(t, new Set());
  return { order, selfRefs };
}

/** Mẫu kiểm tra ACL: tập bản ghi mỗi thành viên đang hoạt động đọc được (hash), để so sau khôi phục. */
async function aclProbe(db: Db, deps: { db: Db; clock: RuntimeDeps["clock"] }, tenant: string): Promise<Record<string, Record<string, { n: number; hash: string }>>> {
  const members = await db.tq<{ member_id: string }>(tenant, "SELECT ms.member_id FROM memberships ms JOIN members m ON m.id = ms.member_id WHERE ms.status = 'active' AND m.status IN ('active','on_leave') ORDER BY ms.member_id");
  const out: Record<string, Record<string, { n: number; hash: string }>> = {};
  for (const m of members) {
    let ctx: Ctx;
    try {
      ctx = await memberCtx({ db, clock: deps.clock }, tenant, m.member_id, `probe_${m.member_id}`);
    } catch {
      continue;
    }
    const sets: Record<string, string[]> = {};
    const lp: unknown[] = [];
    sets.lead = ctx.has("lead.read") || ctx.scope === "shared_only" ? (await ctx.q<{ id: string }>(`SELECT l.id FROM leads l WHERE ${leadVisibilitySql(ctx, "l", lp)} ORDER BY l.id`, lp)).map((r) => r.id) : [];
    const cp: unknown[] = [];
    sets.customer = ctx.has("customer.read") ? (await ctx.q<{ id: string }>(`SELECT c.id FROM customers c WHERE ${customerVisibilitySql(ctx, "c", cp)} ORDER BY c.id`, cp)).map((r) => r.id) : [];
    const op: unknown[] = [];
    sets.opportunity = (await ctx.q<{ id: string }>(`SELECT o.id FROM opportunities o WHERE ${opportunityVisibilitySql(ctx, "o", op)} ORDER BY o.id`, op)).map((r) => r.id);
    out[m.member_id] = Object.fromEntries(Object.entries(sets).map(([k, ids]) => [k, { n: ids.length, hash: createHash("sha256").update(ids.join(",")).digest("hex") }]));
  }
  return out;
}

async function runBackup(deps: RuntimeDeps, tenant: string, backupId: string) {
  const db = deps.db;
  const b = (await db.tq(tenant, "SELECT * FROM backups WHERE id = $1", [backupId]))[0];
  if (!b || b.status !== "running") return;
  try {
    const { order, selfRefs } = await tenantTables(db, tenant);
    const data: Record<string, Record<string, unknown>[]> = {};
    const manifestTables: Record<string, { rows: number; checksum: string }> = {};
    for (const t of order) {
      const rows = norm(await db.tq(tenant, `SELECT * FROM ${t}`));
      data[t] = rows;
      manifestTables[t] = { rows: rows.length, checksum: checksum(rows) };
    }
    const tenantRow = norm((await db.system.query("SELECT * FROM tenants WHERE id = $1", [tenant])).rows);
    const userIds = [...new Set((data.memberships ?? []).map((m) => String(m.user_id)))];
    const users = norm((await db.system.query("SELECT id, name, email, status, mfa_enabled, is_service, created_at FROM users WHERE id = ANY($1)", [userIds])).rows);
    const now = deps.clock.nowIso();
    const merges = (data.merge_records ?? []).map((m) => ({ object_type: m.object_type, primary_id: m.primary_id, merged_id: m.merged_id }));
    const audits = data.audit_events ?? [];
    const manifest = {
      format: "taki-crm-backup-v1", tenant_id: tenant, taken_at: now, order, self_refs: selfRefs, tables: manifestTables,
      acl_probe: await aclProbe(db, deps, tenant),
      active_shares: (data.record_shares ?? []).filter((s) => !s.revoked_at && (!s.expires_at || String(s.expires_at) > now)).length,
      merge_records: merges.length,
      audit: { rows: audits.length, last_at: audits.reduce((m, a) => (String(a.occurred_at) > m ? String(a.occurred_at) : m), "") }
    };
    const plain = JSON.stringify({ tenant: tenantRow, users, data });
    const enc = encrypt(tenant, plain);
    const rowCounts = Object.fromEntries(Object.entries(manifestTables).map(([k, v]) => [k, v.rows]));
    await db.tenantTx(tenant, async (q) => {
      await q.query("UPDATE backups SET status = 'succeeded', row_counts = $2, checksum = $3, finished_at = $4, snapshot_enc = $5, snapshot_bytes = $6, manifest = $7 WHERE id = $1", [backupId, JSON.stringify(rowCounts), createHash("sha256").update(stableStringify(manifestTables)).digest("hex"), now, enc, Buffer.byteLength(enc), JSON.stringify(manifest)]);
      await q.query("INSERT INTO audit_events (id, tenant_id, actor_id, actor_name, actor_type, action, object_type, object_id, summary, outcome, trace_id, occurred_at) VALUES ($1,$2,$3,'Hệ thống','system','backup.completed','backup',$4,$5,'allowed',$6,$7)", [newId("aud"), tenant, b.created_by ?? "system", backupId, `Sao lưu mã hoá ${Object.keys(manifestTables).length} bảng, ${Object.values(rowCounts).reduce((a, n) => a + Number(n), 0)} dòng`, `trc_${backupId}`, now]);
    });
  } catch (e) {
    await db.tenantTx(tenant, async (q) => {
      await q.query("UPDATE backups SET status = 'failed', finished_at = $2, manifest = $3 WHERE id = $1", [backupId, deps.clock.nowIso(), JSON.stringify({ error: String((e as Error).message).slice(0, 300) })]);
      await openAlert(q, { tenant_id: tenant, now: deps.clock.nowIso() }, { kind: "backup_failed", severity: "high", detail: "Sao lưu thất bại; kiểm tra nhật ký", object_type: "backup", object_id: backupId });
    });
  }
}

interface Check { key: string; label: string; ok: boolean; detail: string; evidence?: Record<string, unknown> }

/** Khôi phục vào CSDL CÔ LẬP (PGlite bộ nhớ, migration đầy đủ, RLS bật) rồi đối chiếu với manifest. */
async function runRestoreTest(deps: RuntimeDeps, tenant: string, backupId: string, requestedBy: string) {
  const db = deps.db;
  const b = (await db.tq(tenant, "SELECT * FROM backups WHERE id = $1", [backupId]))[0];
  if (!b) return;
  const checks: Check[] = [];
  const now = deps.clock.nowIso();
  const manifest = b.manifest ?? {};
  let iso2: Db | null = null;
  const t0 = performance.now();
  try {
    const plain = decrypt(tenant, String(b.snapshot_enc));
    checks.push({ key: "decrypt", label: "Giải mã bản sao lưu (AES-256-GCM, xác thực toàn vẹn)", ok: true, detail: `${Number(b.snapshot_bytes ?? 0).toLocaleString("vi-VN")} byte` });
    const snap = JSON.parse(plain) as { tenant: Record<string, unknown>[]; users: Record<string, unknown>[]; data: Record<string, Record<string, unknown>[]> };
    iso2 = await openDb({});
    const isoDb = iso2;
    await isoDb.systemTx(async (q) => {
      await insertRows(q, "tenants", snap.tenant);
      await insertRows(q, "users", snap.users);
    });
    const order: string[] = manifest.order ?? Object.keys(snap.data);
    const selfRefs: Record<string, string[]> = manifest.self_refs ?? {};
    await isoDb.tenantTx(tenant, async (q) => {
      for (const t of order) {
        const rows = snap.data[t] ?? [];
        if (!rows.length) continue;
        const cols = selfRefs[t] ?? [];
        const first = rows.filter((r) => cols.every((c) => r[c] === null || r[c] === undefined));
        const rest = rows.filter((r) => !first.includes(r));
        await insertRows(q, t, first);
        await insertRows(q, t, rest);
      }
    });
    // 1) Số dòng + checksum theo bảng
    const mismatch: string[] = [];
    let totalRows = 0;
    for (const t of order) {
      const rows = norm(await isoDb.tq(tenant, `SELECT * FROM ${t}`));
      totalRows += rows.length;
      const m = manifest.tables?.[t];
      if (!m || m.rows !== rows.length || m.checksum !== checksum(rows)) mismatch.push(`${t} (${rows.length}/${m?.rows ?? "?"})`);
    }
    checks.push({ key: "row_counts", label: "Số dòng và checksum theo bảng khớp bản sao lưu", ok: !mismatch.length, detail: mismatch.length ? `Lệch: ${mismatch.slice(0, 6).join(", ")}` : `${order.length} bảng, ${totalRows} dòng khớp`, evidence: { tables: order.length, rows: totalRows } });
    // 2) RLS: doanh nghiệp khác không thấy dòng nào; bảng chính bật FORCE RLS
    const leak = await isoDb.tq<{ n: number }>("tn_rls_probe", "SELECT (SELECT count(*) FROM leads)::int + (SELECT count(*) FROM customers)::int + (SELECT count(*) FROM record_shares)::int + (SELECT count(*) FROM audit_events)::int AS n");
    const forced = await isoDb.tq<{ relname: string; f: boolean }>(tenant, "SELECT relname, relforcerowsecurity AS f FROM pg_class WHERE relname = ANY($1)", [["leads", "customers", "opportunities", "record_shares", "audit_events", "activities", "inbox_messages"]]);
    const rlsOk = leak[0].n === 0 && forced.length === 7 && forced.every((r) => r.f);
    checks.push({ key: "rls", label: "Cách ly doanh nghiệp (RLS) sau khôi phục", ok: rlsOk, detail: rlsOk ? "Truy vấn từ doanh nghiệp khác thấy 0 dòng; 7 bảng chính bật FORCE RLS" : "RLS không đạt", evidence: { other_tenant_rows: leak[0].n } });
    // 3) ACL: chia sẻ bản ghi + tập bản ghi đọc được của từng thành viên khớp trước sao lưu
    const probe = await aclProbe(isoDb, { db: isoDb, clock: deps.clock }, tenant);
    const before = (manifest.acl_probe ?? {}) as Record<string, Record<string, { n: number; hash: string }>>;
    const diff = Object.keys(before).filter((m) => stableStringify(before[m]) !== stableStringify(probe[m] ?? {}));
    const activeShares = (await isoDb.tq<{ n: number }>(tenant, "SELECT count(*)::int AS n FROM record_shares WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > $1)", [String(manifest.taken_at ?? now)]))[0].n;
    const aclOk = !diff.length && Object.keys(before).length > 0 && activeShares === Number(manifest.active_shares ?? -1);
    checks.push({ key: "acl", label: "Quyền đọc theo thành viên và chia sẻ bản ghi (record_shares) khớp", ok: aclOk, detail: aclOk ? `${Object.keys(before).length} thành viên, ${activeShares} chia sẻ còn hiệu lực khớp` : `Lệch quyền: ${diff.slice(0, 5).join(", ") || "số chia sẻ"}`, evidence: { members_checked: Object.keys(before).length, active_shares: activeShares } });
    // 4) Ánh xạ hợp nhất (merge_records): bản ghi chính và bản ghi bị hợp nhất đều còn
    const merges = await isoDb.tq<{ object_type: string; primary_id: string; merged_id: string }>(tenant, "SELECT object_type, primary_id, merged_id FROM merge_records");
    let broken = 0;
    for (const m of merges) {
      const table = m.object_type === "lead" ? "leads" : m.object_type === "contact" ? "contacts" : "customers";
      const n = (await isoDb.tq<{ n: number }>(tenant, `SELECT count(*)::int AS n FROM ${table} WHERE id = ANY($1)`, [[m.primary_id, m.merged_id]]))[0].n;
      if (n !== 2) broken++;
    }
    const mergeOk = merges.length === Number(manifest.merge_records ?? 0) && broken === 0;
    checks.push({ key: "merge_mapping", label: "Ánh xạ mã bản ghi hợp nhất (merge_records)", ok: mergeOk, detail: `${merges.length} bản ghi hợp nhất, ${broken} ánh xạ hỏng`, evidence: { merges: merges.length, broken } });
    // 5) Audit: đủ dòng + chống sửa (runtime role không UPDATE được)
    const auditN = (await isoDb.tq<{ n: number }>(tenant, "SELECT count(*)::int AS n FROM audit_events"))[0].n;
    let appendOnly = false;
    try {
      await isoDb.tenantTx(tenant, (q) => q.query("UPDATE audit_events SET summary = summary WHERE id = (SELECT id FROM audit_events LIMIT 1)"));
    } catch {
      appendOnly = true;
    }
    const auditOk = auditN === Number(manifest.audit?.rows ?? -1) && appendOnly;
    checks.push({ key: "audit", label: "Nhật ký kiểm soát khôi phục đủ và chống sửa", ok: auditOk, detail: `${auditN} dòng audit; ${appendOnly ? "UPDATE bị từ chối (append-only)" : "UPDATE KHÔNG bị chặn"}`, evidence: { rows: auditN, append_only: appendOnly } });
  } catch (e) {
    checks.push({ key: "restore", label: "Khôi phục vào môi trường cô lập", ok: false, detail: String((e as Error).message).slice(0, 300) });
  } finally {
    if (iso2) await iso2.close().catch(() => undefined);
  }
  const rtoMin = Number(((performance.now() - t0) / 60_000).toFixed(2));
  const rpoMin = b.finished_at ? Math.max(0, Math.round((Date.parse(now) - Date.parse(iso(b.finished_at)!)) / 60_000)) : null;
  checks.push({ key: "rpo", label: `RPO ≤ ${RPO_MAX_MIN / 60} giờ`, ok: rpoMin !== null && rpoMin <= RPO_MAX_MIN, detail: rpoMin === null ? "Chưa có thời điểm sao lưu" : `Dữ liệu có thể mất tối đa ${rpoMin} phút (từ lúc sao lưu tới lúc kiểm thử)` });
  checks.push({ key: "rto", label: `RTO ≤ ${RTO_MAX_MIN / 60} giờ`, ok: rtoMin <= RTO_MAX_MIN, detail: `Thời gian khôi phục + kiểm tra đo được ${rtoMin} phút (môi trường demo)` });
  const passed = checks.every((c) => c.ok);
  await db.tenantTx(tenant, async (q) => {
    await q.query("INSERT INTO restore_tests (id, tenant_id, backup_id, status, checks, rpo_minutes, rto_minutes, run_by, run_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [newId("rst"), tenant, backupId, passed ? "passed" : "failed", JSON.stringify(checks), rpoMin, rtoMin, requestedBy, now]);
    await q.query("INSERT INTO audit_events (id, tenant_id, actor_id, actor_name, actor_type, action, object_type, object_id, summary, outcome, trace_id, occurred_at) VALUES ($1,$2,$3,'Hệ thống','system','backup.restore_tested','backup',$4,$5,'allowed',$6,$7)", [newId("aud"), tenant, requestedBy, backupId, `Kiểm thử khôi phục ${passed ? "đạt" : "không đạt"}: RPO ${rpoMin ?? "?"} phút, RTO ${rtoMin} phút`, `trc_${backupId}`, now]);
    if (!passed) await openAlert(q, { tenant_id: tenant, now }, { kind: "restore_failed", severity: "high", detail: `Kiểm thử khôi phục không đạt: ${checks.filter((c) => !c.ok).map((c) => c.label).join("; ")}`, object_type: "backup", object_id: backupId });
  });
}

registerJobHandler("maintenance", "g7_backup", async (deps, job) => {
  await runBackup(deps, job.tenant_id, String(job.payload.backup_id));
  return { state: "done" };
});
registerJobHandler("maintenance", "g7_restore_test", async (deps, job) => {
  await runRestoreTest(deps, job.tenant_id, String(job.payload.backup_id), String(job.payload.requested_by ?? job.created_by ?? "system"));
  return { state: "done" };
});

// ---------------------------------------------------------------- Routes

const zReason = z.strictObject({ reason: z.string().trim().min(5, "Ghi lý do (tối thiểu 5 ký tự)").max(300) });

function testIntegration(i: Record<string, any>): { ok: boolean; state: string; message: string } {
  switch (i.status) {
    case "not_connected": return { ok: false, state: "not_connected", message: "Chưa kết nối: chưa có cấu hình đã xác minh; không gọi hệ thống bên ngoài." };
    case "evaluating": return { ok: false, state: "evaluating", message: "Đang đánh giá khả năng kết nối; chưa bật cho nghiệp vụ." };
    case "disabled": return { ok: false, state: "disabled", message: "Kết nối đã tắt." };
    case "error": return { ok: false, state: "error", message: `Kết nối đang lỗi: ${i.last_error ?? "chưa rõ nguyên nhân"}` };
    default:
      if (!i.secret_ref) return { ok: false, state: "misconfigured", message: "Thiếu tham chiếu bí mật trong secret manager." };
      return { ok: true, state: "connected", message: "Kết nối mô phỏng phản hồi bình thường (sandbox, không gọi hệ thống bên ngoài)." };
  }
}

export async function registerOps(app: FastifyInstance, deps: ServerDeps) {
  app.get("/api/v1/admin/integrations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("admin.integrations", "audit.read", "webhook.replay");
    const rows = await ctx.q("SELECT * FROM integrations ORDER BY CASE status WHEN 'error' THEN 0 WHEN 'connected' THEN 1 WHEN 'evaluating' THEN 2 ELSE 3 END, name");
    const tests = await ctx.q("SELECT DISTINCT ON (object_id) object_id, after_redacted, occurred_at, actor_name FROM audit_events WHERE action = 'integration.tested' ORDER BY object_id, occurred_at DESC");
    const wh = await ctx.q("SELECT source, count(*) FILTER (WHERE status IN ('failed','dead_letter'))::int AS failed, count(*) FILTER (WHERE status = 'processed')::int AS processed, max(received_at) AS last FROM webhook_receipts GROUP BY source");
    const people = await membersLite(ctx, rows.map((r) => r.owner_member_id));
    const t = new Map(tests.map((x) => [x.object_id, x]));
    const w = new Map(wh.map((x) => [x.source, x]));
    return sendOk(reply, rows.map((r) => {
      const lt = t.get(r.id);
      const ws = SOURCE_OF[r.key] ? w.get(SOURCE_OF[r.key]) : null;
      return {
        id: r.id, key: r.key, name: r.name, category: r.category, role_label: CATEGORY_LABEL[r.category] ?? r.category, status: r.status, status_label: STATUS_LABEL[r.status] ?? r.status, simulated: r.status === "connected",
        capabilities: r.capabilities ?? {}, has_secret: Boolean(r.secret_ref), last_sync_at: iso(r.last_sync_at), last_error: r.last_error, last_error_at: iso(r.last_error_at), affected_records: r.affected_records,
        owner: people.get(r.owner_member_id) ?? null, note: r.note, version: r.version,
        last_check: lt ? { at: iso(lt.occurred_at), by: lt.actor_name, ...(lt.after_redacted ?? {}) } : null,
        webhook: ws ? { source: SOURCE_OF[r.key], failed: ws.failed, processed: ws.processed, last_received_at: iso(ws.last) } : null
      };
    }), ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }));
  });

  /** Kiểm tra kết nối MÔ PHỎNG: không gọi bên ngoài, chỉ đánh giá cấu hình/trạng thái đã xác minh; ghi audit. */
  app.post("/api/v1/admin/integrations/:id/test", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/integrations/:id/test", async () => {
      const ctx = req.ctx;
      ctx.require("admin.integrations");
      const { id } = req.params as { id: string };
      const ids = id === "all" ? (await ctx.q("SELECT id FROM integrations ORDER BY name")).map((r) => r.id) : [id];
      const rows = await ctx.q("SELECT * FROM integrations WHERE id = ANY($1)", [ids]);
      if (!rows.length) throw new DomainError("NOT_FOUND");
      const results = rows.map((r) => ({ id: r.id, name: r.name, ...testIntegration(r), at: ctx.nowIso() }));
      await ctx.tx(async (q) => {
        for (const r of results) await ctx.audit(q, { action: "integration.tested", object_type: "integration", object_id: r.id, summary: `Kiểm tra kết nối ${r.name}: ${r.ok ? "đạt (mô phỏng)" : r.message}`, after: { ok: r.ok, state: r.state, message: r.message }, outcome: "allowed" });
      });
      ctx.emit({ to: [ctx.member.id], type: "integration.updated", data: { ids } });
      return { status: 200, body: { data: results, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  app.get("/api/v1/admin/webhooks", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("admin.integrations", "webhook.replay", "audit.read");
    const q = z.object({ status: z.string().max(30).optional(), source: z.string().max(40).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query ?? {});
    const p: unknown[] = [];
    const where: string[] = [];
    if (q.status) { p.push(q.status); where.push(`status = $${p.length}`); }
    if (q.source) { p.push(q.source); where.push(`source = $${p.length}`); }
    const rows = await ctx.q(`SELECT * FROM webhook_receipts ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY received_at DESC, id LIMIT 500`, p);
    const people = await membersLite(ctx, rows.map((r) => r.replayed_by));
    const items = rows.map((r) => ({
      id: r.id, source: r.source, event_id: r.event_id, event_type: r.event_type, status: r.status, status_label: WH_STATUS[r.status] ?? r.status, signature_ok: r.signature_ok, error: r.error, attempts: r.attempts,
      payload_fields: r.payload_redacted && typeof r.payload_redacted === "object" ? Object.keys(r.payload_redacted) : [], correlation_id: r.correlation_id, sent_at: iso(r.sent_at), received_at: iso(r.received_at), processed_at: iso(r.processed_at),
      replayed_by: r.replayed_by ? people.get(r.replayed_by) ?? null : null,
      can_replay: ["failed", "dead_letter"].includes(r.status) && r.signature_ok && Boolean(webhookProcessor(r.source)),
      replay_blocked_reason: !["failed", "dead_letter"].includes(r.status) ? "Chỉ phát lại sự kiện lỗi" : !r.signature_ok ? "Không phát lại sự kiện sai chữ ký" : !webhookProcessor(r.source) ? `Chưa có bộ xử lý cho nguồn ${r.source}` : null
    }));
    const page = pageOf(items, q.cursor, q.limit ?? 50, `wh:${q.status ?? ""}:${q.source ?? ""}`);
    const sum = (await ctx.q("SELECT count(*) FILTER (WHERE status = 'duplicate')::int AS duplicate, count(*) FILTER (WHERE status IN ('failed','dead_letter'))::int AS failed, count(*) FILTER (WHERE status IN ('rejected_signature','rejected_replay'))::int AS rejected, count(*) FILTER (WHERE status = 'processed')::int AS processed FROM webhook_receipts"))[0];
    return sendOk(reply, { items: page.items, summary: sum }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }), { page: page.page });
  });

  /** Phát lại có kiểm soát: chỉ sự kiện lỗi, chữ ký hợp lệ; dùng cùng bộ xử lý của nguồn (processReceipt); ghi người phát lại. */
  app.post("/api/v1/admin/webhooks/:id/replay", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/webhooks/:id/replay", async () => {
      const ctx = req.ctx;
      ctx.require("webhook.replay");
      const { id } = req.params as { id: string };
      const body = zReason.parse(req.body ?? {});
      const r = (await ctx.q("SELECT * FROM webhook_receipts WHERE id = $1", [id]))[0];
      if (!r) throw new DomainError("NOT_FOUND");
      if (!["failed", "dead_letter"].includes(r.status)) throw new DomainError("CONFLICT", "Chỉ phát lại sự kiện đang lỗi");
      if (!r.signature_ok) throw new DomainError("WEBHOOK_SIGNATURE_INVALID", "Không phát lại sự kiện sai chữ ký");
      if (!webhookProcessor(r.source)) throw new DomainError("CAPABILITY_UNAVAILABLE", `Chưa có bộ xử lý cho nguồn ${r.source}`);
      const res = await processReceipt(ctx.db, ctx.clock, r.source, { receipt_id: r.id, tenant_id: ctx.tenant.id, event_id: r.event_id, correlation_id: r.correlation_id, payload: r.payload_redacted });
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("UPDATE webhook_receipts SET replayed_by = $2 WHERE id = $1", [id, ctx.member.id]);
        await ctx.audit(q, { action: "webhook.replayed", object_type: "webhook_receipt", object_id: id, summary: `Phát lại webhook ${r.source}/${r.event_id}: ${res.ok ? "đã xử lý" : "vẫn lỗi"}`, reason: body.reason, after: { ok: res.ok, error: res.error ? String(res.error).slice(0, 200) : null } });
        if (res.ok) await q.query("UPDATE ops_alerts SET status = 'resolved', resolved_at = $2, resolved_by = $3 WHERE object_id = $1 AND status <> 'resolved'", [id, now, ctx.member.id]);
        else await openAlert(q, { tenant_id: ctx.tenant.id, now }, { kind: "webhook_failed", severity: "high", detail: `Phát lại webhook ${r.source}/${r.event_id} vẫn lỗi`, object_type: "webhook_receipt", object_id: id });
      });
      const after = (await ctx.q("SELECT status, attempts, error, processed_at FROM webhook_receipts WHERE id = $1", [id]))[0];
      ctx.emit({ to: [ctx.member.id], type: "integration.updated", data: { webhook_id: id } });
      return { status: 200, body: { data: { id, ok: res.ok, status: after.status, attempts: after.attempts, error: after.error, processed_at: iso(after.processed_at) }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true })
  );

  /** Hàng đợi: outbox chờ + độ trễ, job lỗi, dead letter, webhook trùng/lỗi (bảng hệ thống lọc theo doanh nghiệp). */
  app.get("/api/v1/admin/queues", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("admin.integrations", "audit.read");
    const now = ctx.nowIso();
    const ob = (await deps.db.system.query<{ pending: number; oldest: Date | null; published_hour: number }>("SELECT count(*) FILTER (WHERE published_at IS NULL)::int AS pending, min(occurred_at) FILTER (WHERE published_at IS NULL) AS oldest, count(*) FILTER (WHERE published_at > $2)::int AS published_hour FROM outbox_events WHERE tenant_id = $1", [ctx.tenant.id, new Date(ctx.now().getTime() - 3_600_000).toISOString()])).rows[0];
    const jobs = (await deps.db.system.query("SELECT id, queue, kind, state, attempts, last_error, updated_at FROM jobs WHERE tenant_id = $1 AND state IN ('failed','dead','blocked','invalid_scope') ORDER BY updated_at DESC LIMIT 20", [ctx.tenant.id])).rows;
    const pendingJobs = (await deps.db.system.query<{ n: number }>("SELECT count(*)::int AS n FROM jobs WHERE tenant_id = $1 AND state IN ('queued','running')", [ctx.tenant.id])).rows[0].n;
    const dl = (await deps.db.system.query("SELECT id, source, error_class, redacted_payload, operator_note, resolved_at, created_at FROM dead_letters WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 20", [ctx.tenant.id])).rows;
    const wh = (await ctx.q("SELECT count(*) FILTER (WHERE status = 'duplicate')::int AS duplicate, count(*) FILTER (WHERE status IN ('failed','dead_letter'))::int AS failed, max(received_at) AS last_received, max(processed_at) AS last_processed FROM webhook_receipts"))[0];
    const runs = (await ctx.q("SELECT count(*) FILTER (WHERE status IN ('queued','running'))::int AS active FROM ai_runs"))[0];
    const lag = ob.oldest ? Math.max(0, Math.round((ctx.now().getTime() - new Date(ob.oldest).getTime()) / 60_000)) : 0;
    return sendOk(reply, {
      outbox: { pending: ob.pending, oldest_at: iso(ob.oldest), lag_minutes: ob.pending ? lag : 0, published_last_hour: ob.published_hour },
      jobs: { pending: pendingJobs, failed: jobs.map((j) => ({ id: j.id, queue: j.queue, kind: j.kind, state: j.state, attempts: j.attempts, error: j.last_error, updated_at: iso(j.updated_at) })) },
      dead_letters: dl.map((d) => ({ id: d.id, source: d.source, error_class: d.error_class, fields: d.redacted_payload && typeof d.redacted_payload === "object" ? Object.keys(d.redacted_payload) : [], note: d.operator_note, resolved_at: iso(d.resolved_at), created_at: iso(d.created_at) })),
      webhooks: { duplicate_dropped: wh.duplicate, failed: wh.failed, last_received_at: iso(wh.last_received), last_processed_at: iso(wh.last_processed) },
      ai_runs_active: runs.active
    }, ctx.meta({ as_of: now, freshness: "fresh" }));
  });

  app.post("/api/v1/admin/dead-letters/:id/resolve", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/dead-letters/:id/resolve", async () => {
      const ctx = req.ctx;
      ctx.require("admin.integrations");
      const { id } = req.params as { id: string };
      const body = zReason.parse(req.body ?? {});
      const r = await deps.db.system.query("UPDATE dead_letters SET resolved_at = $3, operator_note = $4 WHERE id = $1 AND tenant_id = $2 AND resolved_at IS NULL RETURNING id", [id, ctx.tenant.id, ctx.nowIso(), body.reason]);
      if (!r.rows.length) throw new DomainError("NOT_FOUND");
      await ctx.tx((q) => ctx.audit(q, { action: "dead_letter.resolved", object_type: "dead_letter", object_id: id, summary: "Đóng mục hàng lỗi cuối", reason: body.reason }));
      return { status: 200, body: { data: { id }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Nhật ký kiểm soát (append-only): lọc đối tượng, người, hành động, kết quả, khoảng thời gian. */
  app.get("/api/v1/admin/audit", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("audit.read");
    const q = z.object({ object_type: z.string().max(40).optional(), object_id: z.string().max(80).optional(), actor_id: z.string().max(80).optional(), action: z.string().max(60).optional(), outcome: z.enum(["allowed", "denied"]).optional(), from: z.string().max(40).optional(), to: z.string().max(40).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query ?? {});
    const p: unknown[] = [];
    const where: string[] = [];
    const add = (sql: string, v: unknown) => { p.push(v); where.push(sql.replace("?", `$${p.length}`)); };
    if (q.object_type) add("object_type = ?", q.object_type);
    if (q.object_id) add("object_id = ?", q.object_id);
    if (q.actor_id) add("actor_id = ?", q.actor_id);
    if (q.action) add("action LIKE ?", `${q.action}%`);
    if (q.outcome) add("outcome = ?", q.outcome);
    if (q.from && !Number.isNaN(Date.parse(q.from))) add("occurred_at >= ?", new Date(q.from).toISOString());
    if (q.to && !Number.isNaN(Date.parse(q.to))) add("occurred_at < ?", new Date(q.to).toISOString());
    const rows = await ctx.q(`SELECT id, actor_id, actor_name, actor_type, action, object_type, object_id, summary, reason, outcome, trace_id, occurred_at FROM audit_events ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY occurred_at DESC, id DESC LIMIT 1000`, p);
    const key = `audit:${stableStringify({ ...q, cursor: undefined, limit: undefined })}`;
    const page = pageOf(rows.map((r) => ({ ...r, occurred_at: iso(r.occurred_at) })), q.cursor, q.limit ?? 50, key);
    const types = (await ctx.q("SELECT DISTINCT object_type FROM audit_events ORDER BY object_type")).map((r) => r.object_type);
    return sendOk(reply, { items: page.items, object_types: types }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }), { page: page.page });
  });

  app.get("/api/v1/admin/alerts", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("admin.integrations", "admin.security", "audit.read", "automation.stop");
    const q = z.object({ status: z.enum(["open", "acknowledged", "resolved", "all"]).optional() }).parse(req.query ?? {});
    const st = q.status ?? "all";
    const rows = await ctx.q(`SELECT * FROM ops_alerts ${st === "all" ? "" : "WHERE status = $1"} ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END, CASE severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, created_at DESC LIMIT 100`, st === "all" ? [] : [st]);
    const people = await membersLite(ctx, rows.map((r) => r.resolved_by));
    return sendOk(reply, rows.map((r) => ({ id: r.id, kind: r.kind, severity: r.severity, detail: r.detail, object_type: r.object_type, object_id: r.object_id, status: r.status, created_at: iso(r.created_at), resolved_at: iso(r.resolved_at), resolved_by: r.resolved_by ? people.get(r.resolved_by) ?? null : null })), ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }));
  });

  for (const action of ["ack", "resolve"] as const) {
    app.post(`/api/v1/admin/alerts/:id/${action}`, async (req, reply) =>
      withIdempotency(req, reply, `POST /admin/alerts/:id/${action}`, async () => {
        const ctx = req.ctx;
        ctx.requireAny("admin.integrations", "admin.security", "automation.stop");
        const { id } = req.params as { id: string };
        const body = z.strictObject({ note: z.string().trim().max(300).optional() }).parse(req.body ?? {});
        const ok = await ctx.tx(async (q) => {
          const r = action === "ack"
            ? await q.query("UPDATE ops_alerts SET status = 'acknowledged' WHERE id = $1 AND status = 'open' RETURNING id", [id])
            : await q.query("UPDATE ops_alerts SET status = 'resolved', resolved_at = $2, resolved_by = $3 WHERE id = $1 AND status <> 'resolved' RETURNING id", [id, ctx.nowIso(), ctx.member.id]);
          if (r.rows.length) await ctx.audit(q, { action: `ops_alert.${action === "ack" ? "acknowledged" : "resolved"}`, object_type: "ops_alert", object_id: id, summary: action === "ack" ? "Nhận xử lý cảnh báo" : "Đóng cảnh báo", reason: body.note ?? null });
          return r.rows.length > 0;
        });
        if (!ok) throw new DomainError("CONFLICT", "Cảnh báo đã được xử lý hoặc không tồn tại");
        return { status: 200, body: { data: { id, status: action === "ack" ? "acknowledged" : "resolved" }, meta: ctx.meta() } };
      }, { required: true })
    );
  }

  app.get("/api/v1/admin/backups", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("admin.backup", "audit.read");
    const rows = await ctx.q("SELECT id, kind, status, encrypted, row_counts, checksum, started_at, finished_at, created_by, snapshot_bytes, (snapshot_enc IS NOT NULL) AS restorable, manifest->>'note' AS note FROM backups ORDER BY started_at DESC LIMIT 30");
    const tests = await ctx.q("SELECT * FROM restore_tests ORDER BY run_at DESC LIMIT 20");
    const people = await membersLite(ctx, [...rows.map((r) => r.created_by), ...tests.map((t) => t.run_by)]);
    const last = rows.find((r) => r.status === "succeeded");
    const rpoNow = last?.finished_at ? Math.round((ctx.now().getTime() - new Date(last.finished_at).getTime()) / 60_000) : null;
    return sendOk(reply, {
      policy: { rpo_max_minutes: RPO_MAX_MIN, rto_max_minutes: RTO_MAX_MIN, encrypted: true, schedule: "Hằng ngày 02:00 (theo lịch vận hành)" },
      current_rpo_minutes: rpoNow,
      backups: rows.map((r) => ({ id: r.id, kind: r.kind, status: r.status, encrypted: r.encrypted, tables: Object.keys(r.row_counts ?? {}).length, rows: Object.values(r.row_counts ?? {}).reduce((a: number, n) => a + Number(n), 0), checksum: r.checksum ? String(r.checksum).slice(0, 16) : null, started_at: iso(r.started_at), finished_at: iso(r.finished_at), created_by: r.created_by ? people.get(r.created_by) ?? null : null, bytes: r.snapshot_bytes, restorable: r.restorable, note: r.note })),
      restore_tests: tests.map((t) => ({ id: t.id, backup_id: t.backup_id, status: t.status, checks: t.checks, rpo_minutes: t.rpo_minutes, rto_minutes: t.rto_minutes === null ? null : Number(t.rto_minutes), run_by: people.get(t.run_by) ?? null, run_at: iso(t.run_at) }))
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }));
  });

  app.post("/api/v1/admin/backups", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/backups", async () => {
      const ctx = req.ctx;
      ctx.require("admin.backup");
      ctx.requireStepUp();
      const id = newId("bkp");
      return ctx.tx(async (q) => {
        await q.query("INSERT INTO backups (id, tenant_id, kind, status, encrypted, row_counts, started_at, created_by) VALUES ($1,$2,'manual','running',true,'{}',$3,$4)", [id, ctx.tenant.id, ctx.nowIso(), ctx.member.id]);
        await ctx.audit(q, { action: "backup.requested", object_type: "backup", object_id: id, summary: "Yêu cầu sao lưu thủ công (mã hoá)" });
        return acceptJob(ctx, q, { queue: "maintenance", kind: "g7_backup", payload: { backup_id: id }, dedupe_key: `g7backup:${id}` }, { backup_id: id });
      });
    }, { required: true })
  );

  app.post("/api/v1/admin/backups/:id/restore-test", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/backups/:id/restore-test", async () => {
      const ctx = req.ctx;
      ctx.require("admin.backup");
      ctx.requireStepUp();
      const { id } = req.params as { id: string };
      const b = (await ctx.q("SELECT id, status, (snapshot_enc IS NOT NULL) AS restorable FROM backups WHERE id = $1", [id]))[0];
      if (!b) throw new DomainError("NOT_FOUND");
      if (b.status !== "succeeded" || !b.restorable) throw new DomainError("VALIDATION_FAILED", "Bản sao lưu này không kèm dữ liệu khôi phục (bản ghi mẫu hoặc chưa xong); tạo bản sao lưu mới");
      return ctx.tx(async (q) => {
        await ctx.audit(q, { action: "backup.restore_test_requested", object_type: "backup", object_id: id, summary: "Yêu cầu kiểm thử khôi phục vào môi trường cô lập" });
        return acceptJob(ctx, q, { queue: "maintenance", kind: "g7_restore_test", payload: { backup_id: id }, dedupe_key: `g7restore:${id}:${newId("r")}` }, { backup_id: id });
      });
    }, { required: true })
  );
}

