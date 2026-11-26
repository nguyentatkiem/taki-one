/**
 * G7 · M32 Bảo mật và tích hợp: cài đặt bảo mật (xác thực lại + lý do + phiên bản), chính sách lưu trữ theo loại dữ liệu,
 * nhật ký truy cập (chỉ audit.read; thiết bị/IP rút gọn), tích hợp (chưa đánh giá thì không bật: CAPABILITY_UNAVAILABLE),
 * sao lưu + kiểm thử khôi phục đo RPO/RTO thực tế (AC16), cảnh báo bảo mật, truy cập điều tra có lý do/thời hạn/phê duyệt/nhật ký (AC13).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { DomainError } from "@taki/contracts";
import { newId } from "@taki/domain";
import { openDb, insertRows } from "@taki/db";
import type { Ctx } from "../../context";
import { bigintReplacer, iso, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, lite } from "../../lib/common";
import { requireConversationRead } from "../../lib/access";
import { notify } from "../../lib/notify";
import { objectExists, putObject, readObject } from "../../lib/storage";
import type { ServerDeps } from "../../server";
import { AUDIT_ACTION_LABELS, RETENTION_LABELS, isoOrNull, liteMap, shortIp, stateLabel } from "./g7-common";

const SECURITY_VIEW = ["admin.security", "admin.integrations", "admin.backup", "audit.read"] as const;
/** Bảng vận hành/phiên không đưa vào bản sao lưu dữ liệu nghiệp vụ. */
const BACKUP_EXCLUDE = new Set(["jobs", "outbox_events", "dead_letters", "idempotency_keys", "sessions", "mfa_challenges", "signed_urls", "upload_sessions", "login_attempts", "password_resets"]);
const RPO_TARGET_MIN = 24 * 60;
const RTO_TARGET_MIN = 4 * 60;

const INTEGRATION_REQUIREMENTS = [
  "Đánh giá API và quyền của hệ thống đích (phạm vi dữ liệu, giới hạn gọi)",
  "Tài khoản dịch vụ hoặc OAuth giới hạn quyền, thu hồi và luân chuyển khoá được",
  "Webhook ký xác thực, có timestamp, chống replay và hàng đợi thử lại",
  "Thống nhất xử lý sửa hai chiều, xoá, múi giờ và vòng lặp đồng bộ"
];

// ============================================================== Sao lưu và khôi phục

async function backupTables(ctx: Ctx): Promise<string[]> {
  const rows = await ctx.q<{ table_name: string }>(
    "SELECT DISTINCT c.table_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_name = c.table_name AND t.table_schema = c.table_schema WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE' ORDER BY 1"
  );
  return rows.map((r) => r.table_name).filter((t) => !BACKUP_EXCLUDE.has(t));
}

/** Bản sao lưu demo: chụp toàn bộ dữ liệu của doanh nghiệp (không gồm phiên, mật khẩu, hàng đợi) vào kho đối tượng, đếm dòng, checksum. */
async function runBackup(ctx: Ctx, kind: "manual" | "scheduled") {
  const started = ctx.now();
  const t0 = performance.now();
  const tables = await backupTables(ctx);
  const data: Record<string, unknown[]> = {};
  const counts: Record<string, number> = {};
  for (const t of tables) {
    const rows = await ctx.q(`SELECT * FROM "${t}" WHERE tenant_id = $1`, [ctx.tenant.id]);
    data[t] = rows;
    counts[t] = rows.length;
  }
  const tenant = (await ctx.q("SELECT * FROM tenants WHERE id = $1", [ctx.tenant.id]))[0];
  const users = await ctx.q("SELECT id, name, email, status, mfa_enabled, is_service, created_at FROM users WHERE id IN (SELECT user_id FROM memberships WHERE tenant_id = $1)", [ctx.tenant.id]);
  const id = newId("bkp");
  const snapshot = { format: "taki-backup-demo/1", backup_id: id, tenant_id: ctx.tenant.id, taken_at: started.toISOString(), tenant, users, tables: data, row_counts: counts };
  const json = JSON.stringify(snapshot, bigintReplacer);
  const checksum = `sha256:${createHash("sha256").update(json).digest("hex")}`;
  const key = `t/${ctx.tenant.id}/backups/${id}.json`;
  putObject(key, json);
  const finished = new Date(started.getTime() + Math.round(performance.now() - t0)).toISOString();
  await ctx.tx(async (q) => {
    await q.query("INSERT INTO backups (id, tenant_id, kind, status, started_at, finished_at, size_bytes, checksum, location, row_counts) VALUES ($1,$2,$3,'succeeded',$4,$5,$6,$7,$8,$9)", [id, ctx.tenant.id, kind, started.toISOString(), finished, Buffer.byteLength(json), checksum, key, JSON.stringify(counts)]);
    await ctx.audit(q, { action: "backup.run", object_type: "backup", object_id: id, summary: `Sao lưu ${tables.length} bảng, ${Object.values(counts).reduce((a, b) => a + b, 0)} dòng`, after: { tables: tables.length, size_bytes: Buffer.byteLength(json) } });
  });
  return (await ctx.q<any>("SELECT * FROM backups WHERE id = $1", [id]))[0];
}

/** Thứ tự chèn theo khoá ngoại trong CSDL khôi phục (bảng cha trước). */
function topoOrder(tables: string[], edges: { child: string; parent: string }[]): string[] {
  const set = new Set(tables);
  const deps = new Map(tables.map((t) => [t, new Set(edges.filter((e) => e.child === t && e.parent !== t && set.has(e.parent)).map((e) => e.parent))]));
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (t: string, stack: Set<string>) => {
    if (seen.has(t) || stack.has(t)) return;
    stack.add(t);
    for (const p of deps.get(t) ?? []) visit(p, stack);
    stack.delete(t);
    seen.add(t);
    out.push(t);
  };
  for (const t of tables) visit(t, new Set());
  return out;
}

/** Bảng có khoá ngoại tới chính nó: chèn dòng cha trước dòng con. */
function selfOrdered(rows: Record<string, unknown>[], cols: string[]): Record<string, unknown>[] {
  if (!cols.length) return rows;
  const ids = new Set(rows.map((r) => String(r.id)));
  const placed = new Set<string>();
  const out: Record<string, unknown>[] = [];
  let rest = rows;
  while (rest.length) {
    const ready = rest.filter((r) => cols.every((c) => r[c] === null || r[c] === undefined || !ids.has(String(r[c])) || placed.has(String(r[c]))));
    if (!ready.length) return [...out, ...rest];
    for (const r of ready) { out.push(r); placed.add(String(r.id)); }
    rest = rest.filter((r) => !placed.has(String(r.id)));
  }
  return out;
}

/**
 * Kiểm thử khôi phục (AC16): nạp bản sao lưu vào PGlite bộ nhớ MỚI (chạy đủ migration), kiểm số dòng từng bảng, vai trò thành viên,
 * RLS còn chặn doanh nghiệp khác, checksum; đo RTO thực tế (ms) và RPO = khoảng từ bản sao lưu dùng để khôi phục tới hiện tại.
 */
async function runRestoreTest(ctx: Ctx, backupId: string | null) {
  let backup: any = null;
  let note: string | null = null;
  if (backupId) {
    backup = (await ctx.q<any>("SELECT * FROM backups WHERE id = $1 AND status = 'succeeded'", [backupId]))[0];
    if (!backup) throw new DomainError("NOT_FOUND");
    if (!objectExists(backup.location)) throw new DomainError("CONFLICT", "Bản sao lưu này không có tệp dữ liệu (bản ghi minh hoạ); chọn bản khác hoặc để hệ thống tạo bản mới");
  } else {
    const list = await ctx.q<any>("SELECT * FROM backups WHERE status = 'succeeded' ORDER BY finished_at DESC LIMIT 30");
    backup = list.find((b) => objectExists(b.location)) ?? null;
    if (!backup) {
      backup = await runBackup(ctx, "manual");
      note = "Bản sao lưu theo lịch của dữ liệu minh hoạ không có tệp; đã tạo bản sao lưu mới để khôi phục";
    }
  }
  const started = ctx.nowIso();
  const t0 = performance.now();
  const checks: { key: string; label: string; ok: boolean; detail?: unknown }[] = [];
  let error: string | null = null;
  try {
    const raw = readObject(backup.location);
    const sum = `sha256:${createHash("sha256").update(raw).digest("hex")}`;
    checks.push({ key: "checksum", label: "Mã kiểm tra bản sao lưu khớp", ok: sum === backup.checksum });
    const snap = JSON.parse(raw.toString("utf8")) as { tenant_id: string; tenant: Record<string, unknown>; users: Record<string, unknown>[]; tables: Record<string, Record<string, unknown>[]>; row_counts: Record<string, number> };
    if (snap.tenant_id !== ctx.tenant.id) throw new Error("Bản sao lưu thuộc doanh nghiệp khác");
    const rdb = await openDb({});
    try {
      await rdb.systemTx(async (q) => {
        await insertRows(q, "tenants", [snap.tenant]);
        await insertRows(q, "users", snap.users);
      });
      const edges = (await rdb.system.query<{ child: string; parent: string; col: string | null }>("SELECT conrelid::regclass::text AS child, confrelid::regclass::text AS parent, (SELECT attname FROM pg_attribute WHERE attrelid = conrelid AND attnum = conkey[1]) AS col FROM pg_constraint WHERE contype = 'f'")).rows;
      const order = topoOrder(Object.keys(snap.tables), edges);
      await rdb.tenantTx(ctx.tenant.id, async (q) => {
        for (const t of order) await insertRows(q, t, selfOrdered(snap.tables[t] ?? [], edges.filter((e) => e.child === t && e.parent === t && e.col).map((e) => e.col!)));
      });
      const mism: { table: string; expected: number; restored: number }[] = [];
      for (const t of order) {
        const n = Number((await rdb.tq<{ n: number }>(ctx.tenant.id, `SELECT count(*)::int AS n FROM "${t}" WHERE tenant_id = $1`, [ctx.tenant.id]))[0].n);
        if (n !== (snap.row_counts[t] ?? 0)) mism.push({ table: t, expected: snap.row_counts[t] ?? 0, restored: n });
      }
      const total = Object.values(snap.row_counts).reduce((a, b) => a + b, 0);
      checks.push({ key: "row_counts", label: `Số dòng ${order.length} bảng khớp bản sao lưu (${total.toLocaleString("vi-VN")} dòng)`, ok: mism.length === 0, detail: mism.slice(0, 10) });
      const restoredRoles = await rdb.tq<{ member_id: string; roles: string[] }>(ctx.tenant.id, "SELECT member_id, roles FROM memberships WHERE tenant_id = $1", [ctx.tenant.id]);
      const snapRoles = (snap.tables.memberships ?? []) as { member_id: string; roles: string[] }[];
      const rolesOk = snapRoles.length > 0 && snapRoles.every((s) => JSON.stringify(restoredRoles.find((r) => r.member_id === s.member_id)?.roles ?? null) === JSON.stringify(s.roles));
      checks.push({ key: "roles", label: "Vai trò và quyền thành viên được khôi phục", ok: rolesOk });
      const own = Number((await rdb.tq<{ n: number }>(ctx.tenant.id, "SELECT count(*)::int AS n FROM members"))[0].n);
      const probe = Number((await rdb.tq<{ n: number }>("tn_rls_probe", "SELECT count(*)::int AS n FROM members"))[0].n);
      const noCtx = Number((await rdb.system.query<{ n: number }>("SELECT count(*)::int AS n FROM members")).rows[0].n);
      const rlsTables = Number((await rdb.system.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity")).rows[0].n);
      checks.push({ key: "rls", label: "Phân tách doanh nghiệp (RLS) còn hiệu lực sau khôi phục", ok: own > 0 && probe === 0 && noCtx === 0 && rlsTables > 0, detail: { own_members: own, other_tenant_members: probe, without_context: noCtx, tables_with_rls: rlsTables } });
    } finally {
      await rdb.close();
    }
  } catch (e) {
    error = String((e as Error)?.message ?? e).slice(0, 300);
    checks.push({ key: "restore", label: "Nạp dữ liệu vào cơ sở dữ liệu khôi phục", ok: false, detail: error });
  }
  const ms = Math.round(performance.now() - t0);
  const rto = Math.round((ms / 60_000) * 1000) / 1000;
  const rpo = Math.max(0, Math.round(((ctx.now().getTime() - Date.parse(iso(backup.finished_at ?? backup.started_at)!)) / 60_000) * 10) / 10);
  checks.push({ key: "rpo_target", label: `RPO trong mục tiêu ${RPO_TARGET_MIN / 60} giờ`, ok: rpo <= RPO_TARGET_MIN });
  checks.push({ key: "rto_target", label: `RTO trong mục tiêu ${RTO_TARGET_MIN / 60} giờ`, ok: rto <= RTO_TARGET_MIN });
  const ok = checks.every((c) => c.ok);
  const id = newId("rst");
  const finished = new Date(Date.parse(started) + ms).toISOString();
  await ctx.tx(async (q) => {
    await q.query("INSERT INTO restore_tests (id, tenant_id, backup_id, status, started_at, finished_at, rpo_minutes, rto_minutes, checks, run_by, duration_ms, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)", [id, ctx.tenant.id, backup.id, ok ? "succeeded" : "failed", started, finished, rpo, rto, JSON.stringify(checks), ctx.member.id, ms, note ?? error]);
    await ctx.audit(q, { action: "backup.restore_test", object_type: "restore_test", object_id: id, summary: `Kiểm thử khôi phục ${ok ? "đạt" : "không đạt"}: RPO ${rpo} phút, RTO ${(ms / 1000).toFixed(1)} giây`, after: { backup_id: backup.id, rpo_minutes: rpo, rto_minutes: rto, ok } });
  });
  return restoreView((await ctx.q<any>("SELECT * FROM restore_tests WHERE id = $1", [id]))[0], new Map([[ctx.member.id, { id: ctx.member.id, display_name: ctx.member.display_name, full_name: ctx.member.full_name } as any]]));
}

function backupView(b: any) {
  return { id: b.id, kind: b.kind, kind_label: b.kind === "manual" ? "Thủ công" : "Theo lịch", status: b.status, status_label: stateLabel(b.status), started_at: iso(b.started_at), finished_at: isoOrNull(b.finished_at), size_bytes: b.size_bytes === null ? null : Number(b.size_bytes), checksum: b.checksum, row_counts: b.row_counts, restorable: objectExists(b.location) };
}

function restoreView(r: any, people: Map<string, any>) {
  return { id: r.id, backup_id: r.backup_id, status: r.status, status_label: r.status === "succeeded" ? "Đạt" : r.status === "failed" ? "Không đạt" : "Đang chạy", started_at: iso(r.started_at), finished_at: isoOrNull(r.finished_at), rpo_minutes: r.rpo_minutes === null ? null : Number(r.rpo_minutes), rto_minutes: r.rto_minutes === null ? null : Number(r.rto_minutes), duration_ms: r.duration_ms === null || r.duration_ms === undefined ? null : Number(r.duration_ms), checks: r.checks, run_by: lite(people, r.run_by), note: r.note ?? null };
}

// ============================================================== Truy cập điều tra

async function grantViews(ctx: Ctx, rows: any[]) {
  const people = await liteMap(ctx, rows.flatMap((r) => [r.requester_member_id, r.subject_member_id, r.approved_by, r.decided_by, r.revoked_by]));
  const convIds = [...new Set(rows.flatMap((r) => r.target_ids))];
  const convs = convIds.length ? await ctx.q<{ id: string; name: string | null; kind: string }>("SELECT id, name, kind FROM conversations WHERE id = ANY($1)", [convIds]) : [];
  const now = ctx.now().getTime();
  return rows.map((r) => {
    const active = r.status === "approved" && Date.parse(iso(r.starts_at)!) <= now && Date.parse(iso(r.expires_at)!) > now;
    const status = r.status === "approved" && !active && Date.parse(iso(r.expires_at)!) <= now ? "expired" : r.status;
    return {
      id: r.id,
      requester: lite(people, r.requester_member_id),
      subject: lite(people, r.subject_member_id),
      scope: r.scope,
      targets: r.target_ids.map((id: string) => {
        const c = convs.find((x) => x.id === id);
        return { id, label: c ? (c.kind === "dm" ? "Tin nhắn riêng (2 người)" : c.name ?? id) : id };
      }),
      reason: r.reason,
      duration_hours: r.duration_hours ?? Math.round((Date.parse(iso(r.expires_at)!) - Date.parse(iso(r.created_at)!)) / 3_600_000),
      status,
      status_label: { requested: "Chờ duyệt", approved: active ? "Đang hiệu lực" : "Đã duyệt", rejected: "Từ chối", expired: "Hết hạn", revoked: "Đã thu hồi" }[status as string] ?? status,
      active,
      starts_at: iso(r.starts_at),
      expires_at: iso(r.expires_at),
      approved_by: lite(people, r.approved_by),
      approved_at: isoOrNull(r.approved_at),
      decided_by: lite(people, r.decided_by),
      decision_reason: r.decision_reason ?? null,
      revoked_by: lite(people, r.revoked_by),
      created_at: iso(r.created_at),
      can_approve: r.status === "requested" && ctx.has("content.investigate.approve") && r.requester_member_id !== ctx.member.id,
      can_revoke: r.status === "approved" && active && (r.requester_member_id === ctx.member.id || r.approved_by === ctx.member.id || ctx.has("admin.security")),
      can_read: active && r.requester_member_id === ctx.member.id,
      version: r.version
    };
  });
}

// ============================================================== Routes

export async function registerSecurityRoutes(app: FastifyInstance, _deps: ServerDeps) {
  // ---------------------------------------------------------------- Cài đặt bảo mật
  app.get("/api/v1/admin/security", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny(...SECURITY_VIEW);
    const t = (await ctx.q<{ settings: any; version: number }>("SELECT settings, version FROM tenants WHERE id = $1", [ctx.tenant.id]))[0];
    const s = t.settings ?? {};
    const retention = await ctx.q<any>("SELECT * FROM retention_policies ORDER BY data_type");
    const people = await liteMap(ctx, retention.map((r) => r.updated_by));
    const mfa = (await ctx.q<{ enabled: number; total: number }>("SELECT count(*) FILTER (WHERE u.mfa_enabled)::int AS enabled, count(*)::int AS total FROM memberships ms JOIN users u ON u.id = ms.user_id WHERE ms.tenant_id = $1 AND ms.status = 'active'", [ctx.tenant.id]))[0];
    const alerts = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM security_alerts WHERE status = 'open'"))[0].n;
    const lastBackup = (await ctx.q<any>("SELECT * FROM backups ORDER BY started_at DESC LIMIT 1"))[0];
    const lastRestore = (await ctx.q<any>("SELECT * FROM restore_tests ORDER BY started_at DESC LIMIT 1"))[0];
    return sendOk(reply, {
      settings: { mfa_required: Boolean(s.mfa_required), block_anomalous_login: Boolean(s.block_anomalous_login), edit_window_minutes: Number(s.edit_window_minutes ?? 15), recall_window_minutes: Number(s.recall_window_minutes ?? 15), max_file_mb: Number(s.max_file_mb ?? 250), external_share_allowed: Boolean(s.external_share_allowed), scanner_online: s.scanner_online !== false, sso: s.sso ?? null },
      version: t.version,
      retention: retention.map((r) => ({ data_type: r.data_type, label: RETENTION_LABELS[r.data_type] ?? r.data_type, months: r.months, note: r.note, updated_by: lite(people, r.updated_by), updated_at: iso(r.updated_at) })),
      mfa_stats: { enabled_users: mfa.enabled, total_users: mfa.total },
      alerts_open: alerts,
      last_backup: lastBackup ? backupView(lastBackup) : null,
      last_restore_test: lastRestore ? restoreView(lastRestore, await liteMap(ctx, [lastRestore.run_by])) : null,
      can: { security: ctx.has("admin.security"), integrations: ctx.has("admin.integrations"), backup: ctx.has("admin.backup"), audit: ctx.has("audit.read"), investigate_request: ctx.has("content.investigate.request"), investigate_approve: ctx.has("content.investigate.approve") }
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.patch("/api/v1/admin/security", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /admin/security", async () => {
      const ctx = req.ctx;
      ctx.require("admin.security");
      ctx.requireStepUp();
      const body = z.strictObject({
        mfa_required: z.boolean().optional(),
        block_anomalous_login: z.boolean().optional(),
        edit_window_minutes: z.number().int().min(1).max(1440).optional(),
        recall_window_minutes: z.number().int().min(1).max(1440).optional(),
        max_file_mb: z.number().int().min(1).max(2048).optional(),
        external_share_allowed: z.boolean().optional(),
        reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500),
        expected_version: z.number().int()
      }).parse(req.body ?? {});
      const { reason, expected_version, ...patch } = body;
      if (!Object.keys(patch).length) throw new DomainError("VALIDATION_FAILED", "Không có thay đổi");
      const t = (await ctx.q<{ settings: any; version: number }>("SELECT settings, version FROM tenants WHERE id = $1", [ctx.tenant.id]))[0];
      assertVersion(t.version, expected_version, "Cài đặt bảo mật");
      const before = Object.fromEntries(Object.keys(patch).map((k) => [k, t.settings?.[k] ?? null]));
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE tenants SET settings = settings || $2::jsonb, version = version + 1 WHERE id = $1 AND version = $3 RETURNING version", [ctx.tenant.id, JSON.stringify(patch), expected_version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Cài đặt vừa được người khác sửa", { currentVersion: t.version });
        await ctx.audit(q, { action: "security.settings_changed", object_type: "tenant", object_id: ctx.tenant.id, summary: `Đổi cài đặt bảo mật: ${Object.keys(patch).join(", ")}`, reason, before, after: patch });
      });
      return { status: 200, body: { data: { version: t.version + 1, settings: { ...(t.settings ?? {}), ...patch } }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.put("/api/v1/admin/retention/:data_type", async (req, reply) =>
    withIdempotency(req, reply, "PUT /admin/retention/:data_type", async () => {
      const ctx = req.ctx;
      ctx.require("admin.security");
      const { data_type } = z.object({ data_type: z.enum(["chat", "files", "recordings", "reviews", "audit", "ai"]) }).parse(req.params ?? {});
      const body = z.strictObject({ months: z.number().int().min(1).max(120), reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500), note: z.string().trim().max(200).optional() }).parse(req.body ?? {});
      if (data_type === "audit" && body.months < 12) throw new DomainError("VALIDATION_FAILED", "Nhật ký quản trị giữ tối thiểu 12 tháng", { fieldErrors: { months: "Tối thiểu 12" } });
      const prev = (await ctx.q<{ months: number }>("SELECT months FROM retention_policies WHERE data_type = $1", [data_type]))[0];
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO retention_policies (tenant_id, data_type, months, note, updated_by, updated_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id, data_type) DO UPDATE SET months = $3, note = COALESCE($4, retention_policies.note), updated_by = $5, updated_at = $6", [ctx.tenant.id, data_type, body.months, body.note ?? null, ctx.member.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "retention.updated", object_type: "retention_policy", object_id: data_type, summary: `Lưu ${RETENTION_LABELS[data_type]}: ${prev?.months ?? "chưa đặt"} → ${body.months} tháng`, reason: body.reason, before: { months: prev?.months ?? null }, after: { months: body.months } });
      });
      return { status: 200, body: { data: { data_type, label: RETENTION_LABELS[data_type], months: body.months, note_on_delete: "Khi hết hạn, việc xoá tính cả bản xem trước, chỉ mục tìm kiếm và dữ liệu AI; bản sao lưu hết hạn theo lịch đã công bố" }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Nhật ký truy cập
  app.get("/api/v1/admin/audit", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("audit.read");
    const qy = z.object({ actor: z.string().max(80).optional(), action: z.string().max(80).optional(), from: z.string().max(30).optional(), to: z.string().max(30).optional(), outcome: z.enum(["allowed", "denied"]).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    let where = "TRUE";
    if (qy.actor) { params.push(qy.actor); where += ` AND actor_id = $${params.length}`; }
    if (qy.action) { params.push(`${qy.action}%`); where += ` AND action LIKE $${params.length}`; }
    if (qy.from) { params.push(qy.from.length === 10 ? `${qy.from}T00:00:00+07:00` : qy.from); where += ` AND occurred_at >= $${params.length}`; }
    if (qy.to) { params.push(qy.to.length === 10 ? `${qy.to}T23:59:59+07:00` : qy.to); where += ` AND occurred_at <= $${params.length}`; }
    if (qy.outcome) { params.push(qy.outcome); where += ` AND outcome = $${params.length}`; }
    const rows = await ctx.q<any>(`SELECT id, actor_id, actor_name, actor_type, action, object_type, object_id, summary, reason, outcome, after_redacted, occurred_at FROM audit_events WHERE ${where} ORDER BY occurred_at DESC, id DESC LIMIT 1000`, params);
    const { items, page } = pageOf(rows, qy.cursor, qy.limit ?? 25, `audit:${JSON.stringify({ ...qy, cursor: undefined, limit: undefined })}`);
    const people = await liteMap(ctx, items.map((r) => r.actor_id));
    return sendOk(reply, items.map((r) => ({ id: r.id, at: iso(r.occurred_at), actor: lite(people, r.actor_id) ?? { id: r.actor_id, display_name: r.actor_name ?? (r.actor_type === "system" ? "Hệ thống" : r.actor_id), full_name: r.actor_name ?? r.actor_id }, actor_type: r.actor_type, action: r.action, action_label: AUDIT_ACTION_LABELS[r.action] ?? r.action, object_type: r.object_type, object_id: r.object_id, summary: r.summary, reason: r.reason, outcome: r.outcome, device: r.after_redacted?.device ?? null, ip: shortIp(r.after_redacted?.ip) })), ctx.meta({ as_of: ctx.nowIso() }), { page });
  });

  // ---------------------------------------------------------------- Tích hợp
  app.get("/api/v1/admin/integrations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("admin.integrations", "admin.security");
    const rows = await ctx.q<any>("SELECT * FROM integrations ORDER BY CASE status WHEN 'connected' THEN 0 WHEN 'evaluating' THEN 1 ELSE 2 END, name");
    const people = await liteMap(ctx, rows.flatMap((r) => [r.connected_by, r.evaluation_requested_by]));
    return sendOk(reply, rows.map((r) => ({ id: r.id, kind: r.kind, name: r.name, description: r.description, status: r.status, status_label: { not_connected: "Chưa kết nối", evaluating: "Đang đánh giá", connected: "Đã kết nối", error: "Lỗi kết nối", disabled: "Đã tắt" }[r.status as string] ?? r.status, scopes: r.scopes, evaluation_note: r.evaluation_note, evaluation_requested_by: lite(people, r.evaluation_requested_by), evaluation_requested_at: isoOrNull(r.evaluation_requested_at), connected_by: lite(people, r.connected_by), connected_at: isoOrNull(r.connected_at), last_sync_at: isoOrNull(r.last_sync_at), requirements: INTEGRATION_REQUIREMENTS, version: r.version })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/admin/integrations/:id/connect", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/integrations/:id/connect", async () => {
      const ctx = req.ctx;
      ctx.require("admin.integrations");
      const { id } = req.params as { id: string };
      const it = (await ctx.q<any>("SELECT * FROM integrations WHERE id = $1", [id]))[0];
      if (!it) throw new DomainError("NOT_FOUND");
      await ctx.tx((q) => ctx.audit(q, { action: "integration.connect_denied", object_type: "integration", object_id: id, summary: `Yêu cầu kết nối ${it.name}: chưa hỗ trợ khi chưa đánh giá`, outcome: "denied" }));
      throw new DomainError("CAPABILITY_UNAVAILABLE", `Chưa kết nối được ${it.name}: kết nối chỉ bật sau khi đánh giá API và quyền của hệ thống đích. Bạn có thể đưa vào danh sách đánh giá.`, { context: { integration_id: id, status: it.status, requirements: INTEGRATION_REQUIREMENTS, can_request_evaluation: ["not_connected", "error", "disabled"].includes(it.status) } });
    }, { required: true })
  );

  app.post("/api/v1/admin/integrations/:id/evaluate", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/integrations/:id/evaluate", async () => {
      const ctx = req.ctx;
      ctx.require("admin.integrations");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ note: z.string().trim().max(500).optional(), expected_version: z.number().int() }).parse(req.body ?? {});
      const it = (await ctx.q<any>("SELECT * FROM integrations WHERE id = $1", [id]))[0];
      if (!it) throw new DomainError("NOT_FOUND");
      assertVersion(it.version, body.expected_version, "Tích hợp");
      if (it.status === "evaluating") return { status: 200, body: { data: { id, status: "evaluating", already: true }, meta: ctx.meta() } };
      if (it.status === "connected") throw new DomainError("CONFLICT", "Tích hợp đang kết nối");
      await ctx.tx(async (q) => {
        await q.query("UPDATE integrations SET status = 'evaluating', evaluation_note = $2, evaluation_requested_by = $3, evaluation_requested_at = $4, updated_at = $4, version = version + 1 WHERE id = $1", [id, body.note || "Đang đánh giá API và quyền của hệ thống đích", ctx.member.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "integration.evaluation_requested", object_type: "integration", object_id: id, summary: `Đưa ${it.name} vào danh sách đánh giá`, reason: body.note ?? null });
      });
      return { status: 200, body: { data: { id, status: "evaluating", already: false }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/admin/integrations/:id/disconnect", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/integrations/:id/disconnect", async () => {
      const ctx = req.ctx;
      ctx.require("admin.integrations");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500), expected_version: z.number().int() }).parse(req.body ?? {});
      const it = (await ctx.q<any>("SELECT * FROM integrations WHERE id = $1", [id]))[0];
      if (!it) throw new DomainError("NOT_FOUND");
      assertVersion(it.version, body.expected_version, "Tích hợp");
      if (it.status === "not_connected") return { status: 200, body: { data: { id, status: "not_connected", already: true }, meta: ctx.meta() } };
      await ctx.tx(async (q) => {
        await q.query("UPDATE integrations SET status = 'not_connected', scopes = ARRAY[]::text[], secret_ref = NULL, webhook_secret_ref = NULL, connected_by = NULL, connected_at = NULL, updated_at = $2, version = version + 1 WHERE id = $1", [id, ctx.nowIso()]);
        await ctx.audit(q, { action: "integration.disconnected", object_type: "integration", object_id: id, summary: `Ngắt/huỷ đánh giá ${it.name} (thu hồi khoá truy cập)`, reason: body.reason, before: { status: it.status } });
      });
      return { status: 200, body: { data: { id, status: "not_connected", already: false }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Sao lưu và kiểm thử khôi phục (AC16)
  app.get("/api/v1/admin/backups", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("admin.backup", "admin.security");
    const backups = await ctx.q<any>("SELECT * FROM backups ORDER BY started_at DESC LIMIT 30");
    const tests = await ctx.q<any>("SELECT * FROM restore_tests ORDER BY started_at DESC LIMIT 10");
    const people = await liteMap(ctx, tests.map((t) => t.run_by));
    const last = backups.find((b) => b.status === "succeeded");
    return sendOk(reply, {
      policy: { schedule_label: "Hằng ngày lúc 02:00", rpo_target_minutes: RPO_TARGET_MIN, rto_target_minutes: RTO_TARGET_MIN, note: "RPO 24 giờ và RTO 4 giờ là mục tiêu đề xuất khởi đầu, cần diễn tập và duyệt ngân sách" },
      current_rpo_minutes: last ? Math.round(((ctx.now().getTime() - Date.parse(iso(last.finished_at ?? last.started_at)!)) / 60_000) * 10) / 10 : null,
      backups: backups.map(backupView),
      restore_tests: tests.map((t) => restoreView(t, people)),
      can_run: ctx.has("admin.backup")
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/admin/backups/run", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/backups/run", async () => {
      const ctx = req.ctx;
      ctx.require("admin.backup");
      const b = await runBackup(ctx, "manual");
      return { status: 201, body: { data: backupView(b), meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/admin/restore-tests", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/restore-tests", async () => {
      const ctx = req.ctx;
      ctx.require("admin.backup");
      const body = z.strictObject({ backup_id: z.string().max(80).nullable().optional() }).parse(req.body ?? {});
      const r = await runRestoreTest(ctx, body.backup_id ?? null);
      return { status: 201, body: { data: r, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Cảnh báo bảo mật
  app.get("/api/v1/admin/security-alerts", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("admin.security", "audit.read");
    const { status } = z.object({ status: z.enum(["open", "resolved", "all"]).optional() }).parse(req.query ?? {});
    const rows = await ctx.q<any>(`SELECT * FROM security_alerts ${status && status !== "all" ? "WHERE status = $1" : ""} ORDER BY created_at DESC LIMIT 100`, status && status !== "all" ? [status] : []);
    const people = await liteMap(ctx, rows.flatMap((r) => [r.member_id, r.resolved_by]));
    return sendOk(reply, rows.map((r) => ({ id: r.id, kind: r.kind, kind_label: { anomalous_login: "Đăng nhập bất thường", mass_download: "Tải hàng loạt", failed_mfa: "Sai mã xác thực nhiều lần", external_share: "Chia sẻ ra ngoài", backup_failed: "Sao lưu lỗi" }[r.kind as string] ?? r.kind, member: lite(people, r.member_id), detail: r.detail, severity: r.severity, status: r.status, created_at: iso(r.created_at), resolved_at: isoOrNull(r.resolved_at), resolved_by: lite(people, r.resolved_by), resolution_note: r.resolution_note ?? null })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/admin/security-alerts/:id/resolve", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/security-alerts/:id/resolve", async () => {
      const ctx = req.ctx;
      ctx.require("admin.security");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ note: z.string().trim().min(3, "Nhập ghi chú xử lý").max(500) }).parse(req.body ?? {});
      const a = (await ctx.q<any>("SELECT * FROM security_alerts WHERE id = $1", [id]))[0];
      if (!a) throw new DomainError("NOT_FOUND");
      if (a.status === "resolved") return { status: 200, body: { data: { id, status: "resolved", already: true }, meta: ctx.meta() } };
      await ctx.tx(async (q) => {
        await q.query("UPDATE security_alerts SET status = 'resolved', resolved_at = $2, resolved_by = $3, resolution_note = $4 WHERE id = $1", [id, ctx.nowIso(), ctx.member.id, body.note]);
        await ctx.audit(q, { action: "security_alert.resolved", object_type: "security_alert", object_id: id, summary: `Xử lý cảnh báo ${a.kind}`, reason: body.note });
      });
      return { status: 200, body: { data: { id, status: "resolved", already: false }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Truy cập điều tra (quyền riêng, lý do, thời hạn, phê duyệt, nhật ký)
  app.get("/api/v1/admin/access-grants", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("content.investigate.request", "content.investigate.approve", "audit.read");
    const all = ctx.has("content.investigate.approve") || ctx.has("audit.read");
    const rows = all ? await ctx.q<any>("SELECT * FROM access_grants ORDER BY created_at DESC LIMIT 100") : await ctx.q<any>("SELECT * FROM access_grants WHERE requester_member_id = $1 ORDER BY created_at DESC LIMIT 100", [ctx.member.id]);
    return sendOk(reply, await grantViews(ctx, rows), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/admin/access-grants", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/access-grants", async () => {
      const ctx = req.ctx;
      ctx.require("content.investigate.request");
      ctx.requireStepUp();
      const body = z.strictObject({ subject_member_id: z.string().max(80).nullable().optional(), scope: z.enum(["conversation", "member_messages"]), target_ids: z.array(z.string().max(80)).max(10).optional(), reason: z.string().trim().min(20, "Nêu lý do điều tra cụ thể (ít nhất 20 ký tự)").max(1000), duration_hours: z.number().int().min(1).max(72) }).parse(req.body ?? {});
      if (body.scope === "member_messages") throw new DomainError("CAPABILITY_UNAVAILABLE", "Bản hiện tại chỉ cấp truy cập theo từng hội thoại cụ thể; chọn hội thoại cần rà soát");
      if (!body.target_ids?.length) throw new DomainError("VALIDATION_FAILED", "Chọn hội thoại cần rà soát", { fieldErrors: { target_ids: "Bắt buộc" } });
      const convs = await ctx.q<{ id: string }>("SELECT id FROM conversations WHERE id = ANY($1)", [body.target_ids]);
      if (convs.length !== new Set(body.target_ids).size) throw new DomainError("VALIDATION_FAILED", "Có hội thoại không tồn tại", { fieldErrors: { target_ids: "Không hợp lệ" } });
      if (body.subject_member_id && !(await ctx.q("SELECT 1 FROM members WHERE id = $1", [body.subject_member_id])).length) throw new DomainError("VALIDATION_FAILED", "Không có thành viên này", { fieldErrors: { subject_member_id: "Không hợp lệ" } });
      const id = newId("agr");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO access_grants (id, tenant_id, requester_member_id, subject_member_id, scope, target_ids, reason, starts_at, expires_at, status, created_at, version, duration_hours) VALUES ($1,$2,$3,$4,'conversation',$5,$6,$7,$8,'requested',$7,1,$9)", [id, ctx.tenant.id, ctx.member.id, body.subject_member_id ?? null, [...new Set(body.target_ids)], body.reason, now, new Date(ctx.now().getTime() + body.duration_hours * 3_600_000).toISOString(), body.duration_hours]);
        await ctx.audit(q, { action: "access_grant.requested", object_type: "access_grant", object_id: id, summary: `Yêu cầu truy cập điều tra ${body.target_ids!.length} hội thoại trong ${body.duration_hours} giờ`, reason: body.reason });
        const approvers = (await q.query<{ member_id: string }>("SELECT member_id FROM memberships WHERE tenant_id = $1 AND status = 'active' AND 'director' = ANY(roles) AND member_id <> $2", [ctx.tenant.id, ctx.member.id])).rows.map((r) => r.member_id);
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: approvers, category: "approval", kind: "access_grant.requested", title: "Yêu cầu truy cập điều tra cần duyệt", body: `${ctx.member.full_name} yêu cầu truy cập ${body.duration_hours} giờ`, link: "/admin/security?tab=investigation", object_type: "access_grant", object_id: id, actor_member_id: ctx.member.id, at: now });
      });
      return { status: 201, body: { data: (await grantViews(ctx, await ctx.q("SELECT * FROM access_grants WHERE id = $1", [id])))[0], meta: ctx.meta() } };
    }, { required: true })
  );

  const decide = (action: "approve" | "reject") => async (req: any, reply: any) =>
    withIdempotency(req, reply, `POST /admin/access-grants/:id/${action}`, async () => {
      const ctx: Ctx = req.ctx;
      ctx.require("content.investigate.approve");
      ctx.requireStepUp();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: z.string().trim().max(500).optional(), expected_version: z.number().int() }).parse(req.body ?? {});
      const g = (await ctx.q<any>("SELECT * FROM access_grants WHERE id = $1", [id]))[0];
      if (!g) throw new DomainError("NOT_FOUND");
      if (g.requester_member_id === ctx.member.id) throw new DomainError("SEGREGATION_VIOLATION", "Người yêu cầu không tự duyệt truy cập điều tra của mình");
      if (g.status !== "requested") throw new DomainError("ALREADY_DECIDED", `Yêu cầu đã ở trạng thái ${stateLabel(g.status)}`);
      assertVersion(g.version, body.expected_version, "Yêu cầu truy cập");
      if (action === "reject" && (!body.reason || body.reason.length < 5)) throw new DomainError("VALIDATION_FAILED", "Nhập lý do từ chối", { fieldErrors: { reason: "Bắt buộc" } });
      const now = ctx.nowIso();
      const hours = g.duration_hours ?? Math.max(1, Math.round((Date.parse(iso(g.expires_at)!) - Date.parse(iso(g.created_at)!)) / 3_600_000));
      await ctx.tx(async (q) => {
        const u = action === "approve"
          ? await q.query("UPDATE access_grants SET status = 'approved', approved_by = $2, approved_at = $3, decided_by = $2, decision_reason = $4, starts_at = $3, expires_at = $5, version = version + 1 WHERE id = $1 AND status = 'requested' AND version = $6 RETURNING id", [id, ctx.member.id, now, body.reason ?? null, new Date(ctx.now().getTime() + hours * 3_600_000).toISOString(), body.expected_version])
          : await q.query("UPDATE access_grants SET status = 'rejected', decided_by = $2, decision_reason = $3, version = version + 1 WHERE id = $1 AND status = 'requested' AND version = $4 RETURNING id", [id, ctx.member.id, body.reason, body.expected_version]);
        if (!u.rows.length) throw new DomainError("ALREADY_DECIDED");
        await ctx.audit(q, { action: action === "approve" ? "access_grant.approved" : "access_grant.rejected", object_type: "access_grant", object_id: id, summary: action === "approve" ? `Duyệt truy cập điều tra ${hours} giờ` : "Từ chối truy cập điều tra", reason: body.reason ?? null });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [g.requester_member_id], category: "approval", kind: `access_grant.${action}d`, title: action === "approve" ? "Yêu cầu truy cập điều tra đã được duyệt" : "Yêu cầu truy cập điều tra bị từ chối", body: action === "approve" ? `Hiệu lực ${hours} giờ` : body.reason ?? null, link: "/admin/security?tab=investigation", object_type: "access_grant", object_id: id, actor_member_id: ctx.member.id, dedupe_key: `agr:${id}:${action}`, at: now });
      });
      return { status: 200, body: { data: (await grantViews(ctx, await ctx.q("SELECT * FROM access_grants WHERE id = $1", [id])))[0], meta: ctx.meta() } };
    }, { required: true });

  app.post("/api/v1/admin/access-grants/:id/approve", decide("approve"));
  app.post("/api/v1/admin/access-grants/:id/reject", decide("reject"));

  app.post("/api/v1/admin/access-grants/:id/revoke", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/access-grants/:id/revoke", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500) }).parse(req.body ?? {});
      const g = (await ctx.q<any>("SELECT * FROM access_grants WHERE id = $1", [id]))[0];
      const allowed = g && (g.requester_member_id === ctx.member.id || g.approved_by === ctx.member.id || ctx.has("admin.security") || ctx.has("content.investigate.approve"));
      if (!g || !allowed) throw new DomainError("NOT_FOUND");
      if (!["approved", "requested"].includes(g.status)) return { status: 200, body: { data: { id, status: g.status, already: true }, meta: ctx.meta() } };
      await ctx.tx(async (q) => {
        await q.query("UPDATE access_grants SET status = 'revoked', revoked_by = $2, revoked_at = $3, expires_at = LEAST(expires_at, $3), version = version + 1 WHERE id = $1", [id, ctx.member.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "access_grant.revoked", object_type: "access_grant", object_id: id, summary: "Thu hồi truy cập điều tra", reason: body.reason });
      });
      return { status: 200, body: { data: { id, status: "revoked", already: false }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Hội thoại của người cần rà soát (chỉ tên/loại, không nội dung) để chọn phạm vi yêu cầu; việc tra cứu được ghi nhật ký. */
  app.get("/api/v1/admin/investigation-targets", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("content.investigate.request");
    const { member_id } = z.object({ member_id: z.string().max(80) }).parse(req.query ?? {});
    const m = (await ctx.q<{ id: string; full_name: string }>("SELECT id, full_name FROM members WHERE id = $1", [member_id]))[0];
    if (!m) throw new DomainError("NOT_FOUND");
    const rows = await ctx.q<{ id: string; kind: string; name: string | null; others: string[] }>(
      `SELECT c.id, c.kind, c.name, ARRAY(SELECT mb.display_name FROM conversation_members x JOIN members mb ON mb.id = x.member_id WHERE x.conversation_id = c.id AND x.member_id <> $1 ORDER BY mb.display_name LIMIT 3) AS others
       FROM conversations c JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.member_id = $1 WHERE c.kind <> 'meeting' ORDER BY c.kind, c.name`,
      [member_id]
    );
    await ctx.tx((q) => ctx.audit(q, { action: "investigation.targets_listed", object_type: "member", object_id: member_id, summary: `Tra cứu danh sách hội thoại của ${m.full_name} để lập yêu cầu điều tra` }));
    return sendOk(reply, rows.map((r) => ({ id: r.id, kind: r.kind, label: r.kind === "dm" ? `Tin nhắn riêng với ${r.others[0] ?? "thành viên khác"}` : r.name ?? r.id })), ctx.meta({ as_of: ctx.nowIso(), warnings: ["Chỉ hiển thị tên hội thoại, không có nội dung"] }));
  });

  /** Đọc nội dung theo quyền điều tra: chỉ người yêu cầu, khi còn hiệu lực; mỗi lần đọc ghi nhật ký. */
  app.get("/api/v1/admin/access-grants/:id/messages", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const { conversation_id } = z.object({ conversation_id: z.string().max(80) }).parse(req.query ?? {});
    const g = (await ctx.q<any>("SELECT * FROM access_grants WHERE id = $1 AND requester_member_id = $2", [id, ctx.member.id]))[0];
    const now = ctx.now().getTime();
    if (!g || g.status !== "approved" || Date.parse(iso(g.expires_at)!) <= now || Date.parse(iso(g.starts_at)!) > now || !g.target_ids.includes(conversation_id)) throw new DomainError("NOT_FOUND");
    const a = await requireConversationRead(ctx, conversation_id);
    const rows = await ctx.q<{ id: string; seq: number; sender_member_id: string | null; body: string; created_at: Date; recalled_at: Date | null; file_ids: string[] }>("SELECT id, seq::int AS seq, sender_member_id, body, created_at, recalled_at, file_ids FROM messages WHERE conversation_id = $1 AND seq >= $2 ORDER BY seq DESC LIMIT 200", [conversation_id, a.minSeq]);
    const people = await liteMap(ctx, rows.map((r) => r.sender_member_id));
    await ctx.tx((q) => ctx.audit(q, { action: "investigation.read", object_type: "conversation", object_id: conversation_id, summary: `Đọc ${rows.length} tin theo quyền điều tra ${id}`, reason: g.reason }));
    return sendOk(reply, { grant_id: id, conversation: { id: a.conv.id, name: a.conv.name, kind: a.conv.kind }, via: a.via, expires_at: iso(g.expires_at), items: rows.reverse().map((r) => ({ id: r.id, seq: r.seq, sender: lite(people, r.sender_member_id), body: r.recalled_at ? "" : r.body, recalled: Boolean(r.recalled_at), file_count: r.file_ids.length, created_at: iso(r.created_at) })) }, ctx.meta({ as_of: ctx.nowIso(), warnings: ["Truy cập điều tra: mỗi lần mở đều được ghi nhật ký"] }));
  });
}
