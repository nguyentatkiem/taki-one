/**
 * S11 Tổng quan chấm công + S12 Nhật ký chấm công gốc + đồng bộ thiết bị (P01).
 * - Mẫu số là người được phân ca theo lịch đã công bố; các nhóm đếm rời nhau. Thiết bị mất kết nối → "chưa đủ nguồn",
 *   KHÔNG đổi người chưa có log thành vắng mặt; absent_count luôn null kèm lý do (T034).
 * - Đồng bộ: job 202 phát lại từ checkpoint có overlap, dedupe theo source_key; thiết bị không phản hồi → job blocked, không báo thành công giả.
 * - Log gốc bất biến: không có API sửa/xoá; lệch giờ hiển thị raw + mô hình hiệu chỉnh có version (T027); đối soát ghi phát hiện, không sửa log.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, permissionsForRoles } from "@taki/contracts";
import { addDays, dayOfWeek, localParts, localToUtc, newId } from "@taki/domain";
import { registerJobHandler, stillOwns, writeAudit, type ClaimedJob, type JobOutcome, type RuntimeDeps } from "@taki/runtime";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { expandUnits } from "../../context";
import { pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { acceptJob, employeeDirectory, type EmployeeBrief } from "../../lib/scope";
import { businessDateFor, ctxRead, dateStr, emitAttendanceAccepted, hhmm, insertAttendanceEvent, iso, mapDeviceUsers, maskMiddle, materialize, publishedShifts, readOf, sourceHash, TZ_DEFAULT, type PublishedShift } from "./g2-common";

// ---------- sức khoẻ thiết bị ----------

interface DeviceRow { id: string; name: string; kind: string; location_id: string | null; connector_id: string | null; direction_mode: string; clock_drift_sec: number; heartbeat_interval_min: number; last_heartbeat_at: string | null; last_event_at: string | null; event_watermark: string | null; status: string; biometric_enabled: boolean; timezone: string }

function deviceHealth(d: DeviceRow, nowMs: number) {
  const hb = d.last_heartbeat_at ? Date.parse(iso(d.last_heartbeat_at)!) : null;
  const wm = d.event_watermark ? Date.parse(iso(d.event_watermark)!) : null;
  const interval = Math.max(1, Number(d.heartbeat_interval_min)) * 60_000;
  const overdue = hb === null || nowMs - hb > 2 * interval;
  const offline = d.kind !== "mobile" && (d.status === "offline" || d.status === "retired" || overdue);
  // Dữ liệu đầy đủ tới: thiết bị còn liên lạc → tới lần heartbeat/log cuối; mất liên lạc → tới lúc mất liên lạc
  const completeUntil = d.kind === "mobile" ? null : offline ? hb ?? wm : Math.max(hb ?? 0, wm ?? 0) || null;
  return { offline, overdue_minutes: hb === null ? null : Math.max(0, Math.round((nowMs - hb) / 60_000)), complete_until: completeUntil, tolerance_ms: 2 * interval, effective_status: d.kind === "mobile" ? "online" : offline ? "offline" : d.status };
}

async function loadDevices(ctx: Ctx, entityId: string): Promise<DeviceRow[]> {
  return ctx.q<DeviceRow>("SELECT id, name, kind, location_id, connector_id, direction_mode, clock_drift_sec, heartbeat_interval_min, last_heartbeat_at, last_event_at, event_watermark, status, biometric_enabled, timezone FROM devices WHERE legal_entity_id = $1 ORDER BY id", [entityId]);
}

// ---------- phân loại công trong ngày ----------

type Category = "present" | "approved_leave" | "trip" | "not_started" | "source_incomplete" | "unresolved";

interface PersonDay {
  employment_id: string;
  employee_code: string;
  full_name: string;
  unit_name: string | null;
  location_id: string | null;
  date: string;
  shift_code: string;
  shift_start: string;
  category: Category;
  late_minutes: number | null;
  first_event_at: string | null;
  source_devices: string[];
  note: string | null;
}

interface DayInputs {
  people: EmployeeBrief[];
  shifts: Map<string, PublishedShift>;
  leaves: { employment_id: string; start: number; end: number }[];
  trips: { employment_id: string; from: string; to: string }[];
  events: Map<string, { at: number; direction: string; device_id: string | null }[]>;
  devicesByEmp: Map<string, string[]>;
  health: Map<string, ReturnType<typeof deviceHealth> & { name: string }>;
  nowMs: number;
}

function classifyDay(date: string, inp: DayInputs): PersonDay[] {
  const out: PersonDay[] = [];
  for (const p of inp.people) {
    if (p.status === "prehire" || p.hire_date > date || (p.exit_date && date >= p.exit_date)) continue;
    const s = inp.shifts.get(`${p.employment_id}|${date}`);
    if (!s) continue;
    const m = materialize(s);
    const start = m.blocks[0].start;
    const end = m.blocks[m.blocks.length - 1].end;
    const grace = (s.template.grace_min ?? 5) * 60_000;
    const evs = (inp.events.get(p.employment_id) ?? []).filter((x) => x.at >= m.window.start && x.at < m.window.end).sort((a, b) => a.at - b.at);
    const leaveMin = inp.leaves.filter((l) => l.employment_id === p.employment_id).reduce((acc, l) => acc + m.paid_schedule.reduce((a, sp) => a + Math.max(0, Math.min(sp.end, l.end) - Math.max(sp.start, l.start)), 0), 0) / 60_000;
    const trip = inp.trips.some((t) => t.employment_id === p.employment_id && t.from <= date && t.to >= date);
    const devs = inp.devicesByEmp.get(p.employment_id) ?? [];
    let category: Category;
    let late: number | null = null;
    let note: string | null = null;
    const first = evs.find((x) => x.direction !== "out") ?? evs[0];
    if (leaveMin >= m.expected_minutes - 1) category = "approved_leave";
    else if (trip) category = "trip";
    else if (first) {
      category = "present";
      late = first.at > start + grace ? Math.round((first.at - start) / 60_000) : 0;
      if (leaveMin > 0) note = "Có nghỉ một phần đã duyệt";
    } else if (inp.nowMs < start + grace) category = "not_started";
    else {
      const horizon = Math.min(inp.nowMs, end);
      const incomplete = devs.filter((d) => {
        const h = inp.health.get(d);
        return h && h.complete_until !== null && h.complete_until < horizon - h.tolerance_ms;
      });
      if (incomplete.length) {
        category = "source_incomplete";
        note = `Thiết bị ${incomplete.map((d) => inp.health.get(d)?.name ?? d).join(", ")} chưa gửi đủ dữ liệu; chưa kết luận`;
      } else {
        category = "unresolved";
        note = leaveMin > 0 ? "Có nghỉ một phần, phần còn lại chưa có log" : "Chưa có log trong cửa sổ ca; cần kiểm tra, chưa kết luận vắng";
      }
    }
    out.push({ employment_id: p.employment_id, employee_code: p.employee_code, full_name: p.full_name, unit_name: p.unit_name, location_id: p.location_id, date, shift_code: s.code, shift_start: hhmm(start), category, late_minutes: late, first_event_at: first ? new Date(first.at).toISOString() : null, source_devices: devs, note });
  }
  return out;
}

function countOf(rows: PersonDay[]) {
  const c = { scheduled_count: rows.length, present_count: 0, late_count: 0, approved_leave_count: 0, trip_count: 0, not_started_count: 0, source_incomplete_count: 0, unresolved_count: 0, absent_count: null as number | null };
  for (const r of rows) {
    if (r.category === "present") {
      c.present_count++;
      if ((r.late_minutes ?? 0) > 0) c.late_count++;
    } else if (r.category === "approved_leave") c.approved_leave_count++;
    else if (r.category === "trip") c.trip_count++;
    else if (r.category === "not_started") c.not_started_count++;
    else if (r.category === "source_incomplete") c.source_incomplete_count++;
    else c.unresolved_count++;
  }
  return c;
}

// ---------- đồng bộ thiết bị (job) ----------

const SYNC_KIND = "g2.device_sync";

async function runDeviceSync(deps: RuntimeDeps, job: ClaimedJob): Promise<JobOutcome> {
  const p = job.payload as { run_id: string; connector_id: string; device_id?: string | null; requested_by: string };
  const tenantId = job.tenant_id;
  const now = deps.clock.nowIso();
  const nowMs = deps.clock.now().getTime();
  const markRun = async (status: string, patch: Record<string, unknown>) => {
    await deps.db.tenantTx(tenantId, (q) => q.query("UPDATE device_sync_runs SET status = $2, error = $3, finished_at = $4, device_results = COALESCE($5::jsonb, device_results) WHERE id = $1", [p.run_id, status, patch.error ?? null, now, patch.device_results ? JSON.stringify(patch.device_results) : null]));
  };
  // Đọc + kiểm tra lại quyền/phạm vi/freeze ngay trước side effect (T008, T110)
  const pre = await deps.db.tenantTx(tenantId, async (q) => {
    const run = (await q.query<any>("SELECT * FROM device_sync_runs WHERE id = $1", [p.run_id])).rows[0];
    const con = (await q.query<any>("SELECT id, legal_entity_id, kind, status, capability, checkpoint FROM connectors WHERE id = $1", [p.connector_id])).rows[0];
    const mem = (await q.query<any>("SELECT roles, legal_entity_ids, status, valid_from::text AS valid_from, valid_to::text AS valid_to FROM memberships WHERE tenant_id = $1 AND user_id = $2", [tenantId, p.requested_by])).rows[0];
    const freeze = (await q.query<any>("SELECT id, reason FROM automation_freezes WHERE active AND (scope_type = 'tenant' OR (scope_type = 'legal_entity' AND scope_id = $1)) LIMIT 1", [job.legal_entity_id ?? ""])).rows[0];
    const devs = (await q.query<any>("SELECT id, name, kind, status, connector_id, heartbeat_interval_min, last_heartbeat_at, event_watermark, timezone, direction_mode FROM devices WHERE connector_id = $1 ORDER BY id", [p.connector_id])).rows;
    return { run, con, mem, freeze, devs };
  });
  if (!pre.run) return { state: "failed", error: "Không tìm thấy lượt đồng bộ" };
  const today = localParts(deps.clock.now(), TZ_DEFAULT).date;
  const memOk = pre.mem && pre.mem.status === "active" && (!pre.mem.valid_from || pre.mem.valid_from <= today) && (!pre.mem.valid_to || today < pre.mem.valid_to) && (!pre.mem.legal_entity_ids || pre.mem.legal_entity_ids.includes(job.legal_entity_id)) && (() => { const ps = permissionsForRoles(pre.mem.roles); return ps.has("time.ingest") || ps.has("time.close"); })();
  if (!memOk || !pre.con || pre.con.legal_entity_id !== job.legal_entity_id) {
    await markRun("invalid_scope", { error: "Người yêu cầu không còn quyền đồng bộ hoặc connector ngoài phạm vi" });
    return { state: "invalid_scope", error: "Người yêu cầu không còn quyền đồng bộ thiết bị trong phạm vi này" };
  }
  if (pre.freeze) {
    await markRun("blocked", { error: `Tự động hoá đang dừng: ${pre.freeze.reason}` });
    return { state: "blocked", error: `Tự động hoá đang dừng: ${pre.freeze.reason}` };
  }
  if (["disabled", "not_configured"].includes(pre.con.status)) {
    await markRun("blocked", { error: "Connector đang tắt hoặc chưa cấu hình" });
    return { state: "blocked", error: "Connector đang tắt hoặc chưa cấu hình" };
  }
  await deps.db.tenantTx(tenantId, (q) => q.query("UPDATE device_sync_runs SET status = 'running', started_at = $2 WHERE id = $1", [p.run_id, now]));
  const replayFrom = pre.run.replay_from ? Date.parse(iso(pre.run.replay_from)!) : nowMs - 86_400_000;
  const targets = pre.devs.filter((d: any) => !p.device_id || d.id === p.device_id).filter((d: any) => d.kind !== "mobile");
  const plan: { device: any; reachable: boolean; error?: string; overlap: number; buffer: any[] }[] = [];
  await deps.db.tenantTx(tenantId, async (q) => {
    for (const d of targets) {
      const hb = d.last_heartbeat_at ? Date.parse(iso(d.last_heartbeat_at)!) : 0;
      const reachable = d.status !== "offline" && d.status !== "retired" && nowMs - hb <= 2 * Number(d.heartbeat_interval_min) * 60_000;
      if (!reachable) {
        plan.push({ device: d, reachable: false, error: `Thiết bị không phản hồi từ ${hb ? new Date(hb).toISOString() : "chưa rõ"}`, overlap: 0, buffer: [] });
        continue;
      }
      // Adapter mock: thiết bị gửi lại toàn bộ log từ replay_from (gồm phần overlap đã nhận) + log còn trong bộ nhớ chưa đẩy
      const overlap = (await q.query<any>("SELECT count(*)::int AS n FROM attendance_events WHERE device_id = $1 AND occurred_at >= $2 AND occurred_at <= $3", [d.id, new Date(replayFrom).toISOString(), now])).rows[0]?.n ?? 0;
      const buffer = (await q.query<any>("SELECT device_event_id, user_code, occurred_at, direction, raw FROM mock_device_buffer WHERE device_id = $1 AND occurred_at >= $2 AND occurred_at <= $3 ORDER BY occurred_at", [d.id, new Date(replayFrom).toISOString(), now])).rows;
      plan.push({ device: d, reachable: true, overlap: Number(overlap), buffer });
    }
  });
  if (!(await stillOwns(deps, job))) return { state: "failed", error: "Mất quyền giữ job (lease hết hạn), không ghi kết quả" };
  const entityId = job.legal_entity_id as string;
  const summary = await deps.db.tenantTx(tenantId, async (q) => {
    const read = readOf(q);
    let fetched = 0;
    let fresh = 0;
    let dup = 0;
    let unmapped = 0;
    const results: Record<string, unknown>[] = [];
    for (const pl of plan) {
      if (!pl.reachable) {
        results.push({ device_id: pl.device.id, reachable: false, error: pl.error });
        continue;
      }
      let dNew = 0;
      let dDup = pl.overlap;
      let maxOcc: string | null = null;
      for (const b of pl.buffer) {
        const occurredIso = iso(b.occurred_at)!;
        const tz = pl.device.timezone ?? TZ_DEFAULT;
        const d = localParts(occurredIso, tz).date;
        const empId = (await mapDeviceUsers(read, pl.device.id, [b.user_code], d)).get(b.user_code) ?? null;
        const direction = pl.device.direction_mode === "unknown" ? "unknown" : b.direction;
        const stored = await insertAttendanceEvent(q, tenantId, entityId, {
          source: "device", source_key: `${pl.device.connector_id}:${b.device_event_id}`, connector_id: pl.device.connector_id, device_id: pl.device.id, device_event_id: b.device_event_id, client_event_id: null,
          employment_id: empId, device_user_code: b.user_code, occurred_at: occurredIso, direction, timezone: tz, accuracy_m: null, lat: null, lng: null, location_id: null, geofence_result: "not_collected",
          source_hash: sourceHash({ connector: pl.device.connector_id, device: pl.device.id, raw: b.raw ?? null, device_event_id: b.device_event_id }), status: empId ? "accepted" : "pending", reject_reason: empId ? null : "Chưa ánh xạ mã chấm công với hồ sơ nhân sự", batch_id: p.run_id
        }, now);
        if (stored.created) {
          dNew++;
          if (!empId) unmapped++;
          if (!maxOcc || occurredIso > maxOcc) maxOcc = occurredIso;
          if (empId) await emitAttendanceAccepted(q, { tenant_id: tenantId, legal_entity_id: entityId, employment_id: empId, business_date: await businessDateFor(read, entityId, empId, occurredIso, tz), event_id: stored.id, correlation_id: job.correlation_id, actor_ref: p.requested_by, at: now });
        } else dDup++;
      }
      fetched += pl.overlap + pl.buffer.length;
      fresh += dNew;
      dup += dDup;
      await q.query("UPDATE devices SET last_heartbeat_at = $2 WHERE id = $1", [pl.device.id, now]);
      if (maxOcc) await q.query("UPDATE devices SET last_event_at = GREATEST(COALESCE(last_event_at, $2::timestamptz), $2::timestamptz), event_watermark = GREATEST(COALESCE(event_watermark, $2::timestamptz), $2::timestamptz) WHERE id = $1", [pl.device.id, maxOcc]);
      results.push({ device_id: pl.device.id, reachable: true, fetched: pl.overlap + pl.buffer.length, new: dNew, duplicates: dDup });
    }
    const reachable = plan.filter((x) => x.reachable).length;
    const status = !plan.length ? "done" : reachable === plan.length ? "done" : reachable === 0 ? "failed" : "partial";
    const seq = /^seq:(\d+)$/.exec(String(pre.con.checkpoint ?? ""));
    const checkpointTo = reachable ? (seq ? `seq:${Number(seq[1]) + fresh}` : `ts:${now}`) : null;
    const error = reachable < plan.length ? plan.filter((x) => !x.reachable).map((x) => `${x.device.name}: ${x.error}`).join("; ") : null;
    await q.query("UPDATE device_sync_runs SET status = $2, fetched_count = $3, new_count = $4, duplicate_count = $5, unmapped_count = $6, device_results = $7, checkpoint_to = $8, replay_to = $9, error = $10, finished_at = $9 WHERE id = $1", [p.run_id, status, fetched, fresh, dup, unmapped, JSON.stringify(results), checkpointTo, now, error]);
    if (reachable) await q.query("UPDATE connectors SET last_sync_at = $2, checkpoint = $3, status = CASE WHEN status IN ('offline','degraded','healthy') THEN $4 ELSE status END WHERE id = $1", [p.connector_id, now, checkpointTo, reachable === plan.length ? "healthy" : "degraded"]);
    await writeAudit(q, { tenant_id: tenantId, legal_entity_id: entityId, actor_id: p.requested_by, actor_type: "system", action: "device_sync.finished", object_type: "connector", object_id: p.connector_id, summary: `Đồng bộ ${p.connector_id}: ${status}, ${fresh} log mới, ${dup} trùng (overlap), ${plan.length - reachable} thiết bị không phản hồi`, trace_id: job.correlation_id, at: now });
    return { status, fetched, new: fresh, duplicates: dup, unmapped, devices: results, error };
  });
  if (summary.status === "failed") return { state: "blocked", error: summary.error ?? "Thiết bị không phản hồi", result: summary };
  return { state: "done", result: summary };
}

registerJobHandler("import", SYNC_KIND, runDeviceSync);

// ---------- nhật ký log gốc ----------

interface EventRow { id: string; source: string; source_key: string; connector_id: string | null; device_id: string | null; device_event_id: string | null; client_event_id: string | null; employment_id: string | null; device_user_code: string | null; occurred_at: string; received_at: string; direction: string; timezone: string; accuracy_m: string | null; location_id: string | null; geofence_result: string | null; source_hash: string; status: string; reject_reason: string | null; batch_id: string | null; correction_id: string | null; employee_code: string | null; full_name: string | null; device_name: string | null; proof_state: string | null }

interface ModelRow { id: string; device_id: string; drift_seconds: number; valid_from: string; valid_to: string | null; evidence: string; status: string; approved_by: string | null; version: number; created_at: string; proposed_by: string | null; decided_at: string | null; decision_reason: string | null }

function modelFor(models: ModelRow[], deviceId: string | null, occurredMs: number): { approved: ModelRow | null; proposed: ModelRow | null } {
  if (!deviceId) return { approved: null, proposed: null };
  const fits = (m: ModelRow) => m.device_id === deviceId && Date.parse(iso(m.valid_from)!) <= occurredMs && (!m.valid_to || Date.parse(iso(m.valid_to)!) > occurredMs);
  const approved = models.filter((m) => m.status === "approved" && fits(m)).sort((a, b) => b.version - a.version)[0] ?? null;
  const proposed = models.filter((m) => m.status === "proposed" && fits(m)).sort((a, b) => b.version - a.version)[0] ?? null;
  return { approved, proposed };
}

function eventDto(r: EventRow, models: ModelRow[], flags: { duplicate: boolean }) {
  const occ = Date.parse(iso(r.occurred_at)!);
  const rec = Date.parse(iso(r.received_at)!);
  const mf = modelFor(models, r.device_id, occ);
  return {
    id: r.id,
    employment_id: r.employment_id,
    employee_code: r.employee_code ?? r.device_user_code,
    full_name: r.full_name,
    direction: r.direction,
    occurred_at: iso(r.occurred_at),
    received_at: iso(r.received_at),
    delay_seconds: Math.round((rec - occ) / 1000),
    late: rec - occ > 30 * 60_000,
    source: r.source,
    device_id: r.device_id,
    device_name: r.device_name,
    connector_id: r.connector_id,
    device_event_id: r.device_event_id,
    accuracy_m: r.accuracy_m === null ? null : Number(r.accuracy_m),
    geofence_result: r.geofence_result,
    proof_state: r.proof_state ?? null,
    status: r.status,
    reject_reason: r.reject_reason,
    batch_id: r.batch_id,
    correction_id: r.correction_id,
    possible_duplicate: flags.duplicate,
    drift: mf.approved ? { model_id: mf.approved.id, version: Number(mf.approved.version), status: "approved", drift_seconds: Number(mf.approved.drift_seconds), corrected_occurred_at: new Date(occ - Number(mf.approved.drift_seconds) * 1000).toISOString() } : mf.proposed ? { model_id: mf.proposed.id, version: Number(mf.proposed.version), status: "proposed", drift_seconds: Number(mf.proposed.drift_seconds), corrected_occurred_at: null } : null
  };
}

function duplicateFlags(rows: EventRow[]): Set<string> {
  const byEmp = new Map<string, EventRow[]>();
  for (const r of rows) {
    const k = r.employment_id ?? `code:${r.device_user_code}`;
    (byEmp.get(k) ?? byEmp.set(k, []).get(k)!).push(r);
  }
  const dup = new Set<string>();
  for (const list of byEmp.values()) {
    list.sort((a, b) => String(iso(a.occurred_at)).localeCompare(String(iso(b.occurred_at))));
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1];
      const b = list[i];
      if (a.direction === b.direction && a.direction !== "unknown" && Date.parse(iso(b.occurred_at)!) - Date.parse(iso(a.occurred_at)!) <= 5 * 60_000) {
        dup.add(a.id);
        dup.add(b.id);
      }
    }
  }
  return dup;
}

const EVENT_COLS = `ae.id, ae.source, ae.source_key, ae.connector_id, ae.device_id, ae.device_event_id, ae.client_event_id, ae.employment_id, ae.device_user_code, ae.occurred_at, ae.received_at, ae.direction, ae.timezone,
  ae.accuracy_m::text AS accuracy_m, ae.location_id, ae.geofence_result, ae.source_hash, ae.status, ae.reject_reason, ae.batch_id, ae.correction_id, em.employee_code, p.full_name, d.name AS device_name, cp.proof_state`;
const EVENT_JOINS = `FROM attendance_events ae LEFT JOIN employments em ON em.id = ae.employment_id LEFT JOIN persons p ON p.id = em.person_id LEFT JOIN devices d ON d.id = ae.device_id LEFT JOIN clock_event_proofs cp ON cp.event_id = ae.id`;

async function loadModels(ctx: Ctx, entityId: string): Promise<ModelRow[]> {
  return ctx.q<ModelRow>("SELECT m.id, m.device_id, m.drift_seconds, m.valid_from, m.valid_to, m.evidence, m.status, m.approved_by, m.version, m.created_at, m.proposed_by, m.decided_at, m.decision_reason FROM clock_correction_models m JOIN devices d ON d.id = m.device_id WHERE d.legal_entity_id = $1 ORDER BY m.device_id, m.version", [entityId]);
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  /** Tổng quan chấm công trong ngày theo phạm vi: số người được phân ca và các nhóm rời nhau; sức khoẻ thiết bị; heatmap tuần. */
  app.get("/api/v1/attendance-summary", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("time.read");
    const e = ctx.requireEntity();
    const f = z.object({ date: z.iso.date().optional(), unit_id: z.string().max(80).optional(), location_id: z.string().max(80).optional(), shift_code: z.string().max(20).optional() }).parse(req.query ?? {});
    const today = ctx.today();
    const date = f.date ?? today;
    const nowMs = ctx.now().getTime();
    let people = await employeeDirectory(ctx, { includeEnded: true, asOf: date });
    if (f.unit_id) {
      const units = new Set(await expandUnits((sql, p) => ctx.q(sql, p), [f.unit_id], date));
      people = people.filter((x) => x.unit_id && units.has(x.unit_id));
    }
    if (f.location_id) people = people.filter((x) => x.location_id === f.location_id);
    const ids = people.map((x) => x.employment_id);
    const dow = dayOfWeek(date);
    const monday = addDays(date, dow === 0 ? -6 : 1 - dow);
    const week = Array.from({ length: 5 }, (_, i) => addDays(monday, i)).filter((d) => d <= today);
    if (!week.includes(date)) week.push(date);
    const from = week[0] < date ? week[0] : date;
    let shifts = await publishedShifts(ctxRead(ctx), e.id, ids, from, date);
    if (f.shift_code) shifts = new Map([...shifts].filter(([, s]) => s.code === f.shift_code));
    const rangeStart = new Date(localToUtc(from, "00:00", TZ_DEFAULT) - 6 * 3_600_000).toISOString();
    const rangeEnd = new Date(localToUtc(addDays(date, 1), "00:00", TZ_DEFAULT) + 12 * 3_600_000).toISOString();
    const leaves = (await ctx.q<any>("SELECT employment_id, start_at, end_at FROM leave_requests WHERE status = 'approved' AND employment_id = ANY($1) AND start_at < $3 AND end_at > $2", [ids, rangeStart, rangeEnd])).map((l) => ({ employment_id: l.employment_id, start: Date.parse(iso(l.start_at)!), end: Date.parse(iso(l.end_at)!) }));
    const trips = (await ctx.q<any>("SELECT employment_id, date_from::text AS date_from, date_to::text AS date_to FROM business_trips WHERE status = 'approved' AND employment_id = ANY($1) AND date_from <= $3 AND date_to >= $2", [ids, from, date])).map((t) => ({ employment_id: t.employment_id, from: t.date_from, to: t.date_to }));
    const evRows = await ctx.q<any>("SELECT employment_id, occurred_at, direction, device_id FROM attendance_events WHERE legal_entity_id = $1 AND status = 'accepted' AND employment_id = ANY($2) AND occurred_at >= $3 AND occurred_at < $4", [e.id, ids, rangeStart, rangeEnd]);
    const events = new Map<string, { at: number; direction: string; device_id: string | null }[]>();
    for (const r of evRows) (events.get(r.employment_id) ?? events.set(r.employment_id, []).get(r.employment_id)!).push({ at: Date.parse(iso(r.occurred_at)!), direction: r.direction, device_id: r.device_id });
    const maps = await ctx.q<any>("SELECT employment_id, device_id FROM device_identity_maps WHERE employment_id = ANY($1) AND valid_from <= $2 AND (valid_to IS NULL OR valid_to >= $2)", [ids, date]);
    const devicesByEmp = new Map<string, string[]>();
    for (const m of maps) (devicesByEmp.get(m.employment_id) ?? devicesByEmp.set(m.employment_id, []).get(m.employment_id)!).push(m.device_id);
    const devices = await loadDevices(ctx, e.id);
    const mobile = devices.find((d) => d.kind === "mobile");
    for (const id of ids) if (!devicesByEmp.has(id) && mobile) devicesByEmp.set(id, [mobile.id]);
    const health = new Map(devices.map((d) => [d.id, { ...deviceHealth(d, nowMs), name: d.name }]));
    const inp: DayInputs = { people, shifts, leaves, trips, events, devicesByEmp, health, nowMs };
    const rows = classifyDay(date, inp);
    const counts = countOf(rows);
    const locs = await ctx.q<any>("SELECT id, name FROM locations WHERE legal_entity_id = $1 ORDER BY code", [e.id]);
    const locName = new Map(locs.map((l) => [l.id, l.name]));
    const byLocation = locs.map((l) => ({ location_id: l.id, name: l.name, ...countOf(rows.filter((r) => r.location_id === l.id)) })).filter((x) => x.scheduled_count > 0);
    const heatmap = week.sort().map((d) => {
      const dayRows = d === date ? rows : classifyDay(d, inp);
      return {
        date: d,
        weekday: dayOfWeek(d),
        cells: locs.map((l) => {
          const c = countOf(dayRows.filter((r) => r.location_id === l.id));
          // Mẫu số chỉ gồm người cần có log và nguồn đã đủ: thiếu nguồn không bị tính như vắng (T034)
          const denom = c.scheduled_count - c.approved_leave_count - c.trip_count - c.not_started_count - c.source_incomplete_count;
          return { location_id: l.id, present: c.present_count, scheduled: c.scheduled_count, evaluable: denom, source_incomplete: c.source_incomplete_count, ratio: denom > 0 ? (c.present_count / denom).toFixed(4) : null, partial: c.source_incomplete_count > 0 };
        }).filter((x) => x.scheduled > 0)
      };
    });
    const exc = await (async () => {
      const params: unknown[] = [e.id, date];
      const flt = await ctx.empFilter("te.employment_id", params);
      return Number((await ctx.q<any>(`SELECT count(*)::int AS n FROM time_exceptions te WHERE te.legal_entity_id = $1 AND te.business_date = $2 AND te.status IN ('open','explained')${flt}`, params))[0]?.n ?? 0);
    })();
    const connectors = await ctx.q<any>("SELECT id, name, status, mode, verified, capability, last_sync_at, checkpoint FROM connectors WHERE legal_entity_id = $1 AND kind = 'attendance_device' ORDER BY id", [e.id]);
    const runs = await ctx.q<any>("SELECT id, connector_id, device_id, job_id, status, new_count, duplicate_count, fetched_count, unmapped_count, error, requested_by, created_at, finished_at FROM device_sync_runs WHERE legal_entity_id = $1 ORDER BY created_at DESC LIMIT 6", [e.id]);
    const isToday = date === today;
    const deviceList = devices.map((d) => {
      const h = health.get(d.id)!;
      const affected = rows.filter((r) => r.category === "source_incomplete" && r.source_devices.includes(d.id)).length;
      return { id: d.id, name: d.name, kind: d.kind, location_id: d.location_id, location_name: d.location_id ? locName.get(d.location_id) ?? null : null, connector_id: d.connector_id, status: d.status, effective_status: h.effective_status, last_heartbeat_at: iso(d.last_heartbeat_at), last_event_at: iso(d.last_event_at), event_watermark: iso(d.event_watermark), heartbeat_overdue_minutes: h.overdue_minutes, complete_until: h.complete_until ? new Date(h.complete_until).toISOString() : null, clock_drift_sec: Number(d.clock_drift_sec), direction_mode: d.direction_mode, biometric_enabled: d.biometric_enabled, affected_people: affected };
    });
    const offline = deviceList.filter((d) => d.effective_status === "offline");
    const partial = counts.source_incomplete_count > 0 || (isToday && offline.length > 0);
    const warnings: string[] = [];
    for (const d of offline) warnings.push(`${d.name} mất kết nối${d.last_heartbeat_at ? ` từ ${d.last_heartbeat_at}` : ""}; ${d.affected_people} người chưa có log được xếp "chưa đủ nguồn", không kết luận vắng mặt`);
    if (counts.unresolved_count) warnings.push(`${counts.unresolved_count} người chưa có log trong cửa sổ ca dù nguồn đủ: cần kiểm tra, chưa kết luận vắng`);
    const lastSync = connectors.map((c) => iso(c.last_sync_at)).filter(Boolean).sort().pop() ?? null;
    return sendOk(reply, {
      date,
      is_today: isToday,
      counts,
      sync_state: partial ? "partial" : "complete",
      last_sync_at: lastSync,
      by_location: byLocation,
      heatmap,
      open_exceptions: exc,
      people: rows.filter((r) => r.category !== "present" && r.category !== "approved_leave" && r.category !== "trip").map((r) => ({ ...r, location_name: r.location_id ? locName.get(r.location_id) ?? null : null })),
      late: rows.filter((r) => r.category === "present" && (r.late_minutes ?? 0) > 0).map((r) => ({ employment_id: r.employment_id, employee_code: r.employee_code, full_name: r.full_name, unit_name: r.unit_name, shift_code: r.shift_code, shift_start: r.shift_start, first_event_at: r.first_event_at, late_minutes: r.late_minutes })),
      devices: deviceList,
      connectors: connectors.map((c) => ({ id: c.id, name: c.name, status: c.status, mode: c.mode, verified: c.verified, replay: Boolean(c.capability?.replay), push_webhook: Boolean(c.capability?.push_webhook), direction: c.capability?.direction ?? null, last_sync_at: iso(c.last_sync_at), checkpoint: c.checkpoint })),
      sync_runs: runs.map((r) => ({ id: r.id, connector_id: r.connector_id, device_id: r.device_id, job_id: r.job_id, status: r.status, new_count: Number(r.new_count), duplicate_count: Number(r.duplicate_count), fetched_count: Number(r.fetched_count), unmapped_count: Number(r.unmapped_count), error: r.error, created_at: iso(r.created_at), finished_at: iso(r.finished_at) })),
      definitions: { denominator: "Người được phân ca theo lịch đã công bố trong ngày", present: "Có ít nhất một log hợp lệ trong cửa sổ ca", source_incomplete: "Chưa có log nhưng thiết bị của người đó chưa gửi đủ dữ liệu tới thời điểm cần xét", unresolved: "Chưa có log dù nguồn đủ; cần kiểm tra hoặc giải trình", absent: "Hệ thống không tự kết luận vắng mặt từ log" }
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: partial ? "delayed" : "fresh", completeness: partial ? "partial" : "complete", definition_version: "attendance-summary@1", warnings, missing_reasons: { absent_count: "Không kết luận vắng mặt từ dữ liệu log; người chưa có log được xếp chưa xử lý hoặc chưa đủ nguồn (T034)" } }));
  });

  /** Lượt đồng bộ gần đây (để theo dõi job 202). */
  app.get("/api/v1/device-syncs", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("time.read", "time.ingest");
    const e = ctx.requireEntity();
    const { connector_id } = z.object({ connector_id: z.string().max(80).optional() }).parse(req.query ?? {});
    const params: unknown[] = [e.id];
    let w = "";
    if (connector_id) {
      params.push(connector_id);
      w = " AND connector_id = $2";
    }
    const runs = await ctx.q<any>(`SELECT * FROM device_sync_runs WHERE legal_entity_id = $1${w} ORDER BY created_at DESC LIMIT 20`, params);
    return sendOk(reply, runs.map((r) => ({ id: r.id, connector_id: r.connector_id, device_id: r.device_id, job_id: r.job_id, status: r.status, overlap_minutes: Number(r.overlap_minutes), replay_from: iso(r.replay_from), replay_to: iso(r.replay_to), checkpoint_from: r.checkpoint_from, checkpoint_to: r.checkpoint_to, fetched_count: Number(r.fetched_count), new_count: Number(r.new_count), duplicate_count: Number(r.duplicate_count), unmapped_count: Number(r.unmapped_count), device_results: r.device_results, error: r.error, reason: r.reason, created_at: iso(r.created_at), finished_at: iso(r.finished_at) })), ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  /** Yêu cầu đồng bộ thiết bị: trả 202 + job; phát lại từ checkpoint có overlap (mặc định 30 phút), dedupe khi nhập lại. */
  app.post("/api/v1/device-syncs", async (req, reply) =>
    withIdempotency(req, reply, "POST /device-syncs", async () => {
      const ctx = req.ctx;
      ctx.requireAny("time.ingest", "time.close");
      const e = ctx.requireEntity();
      const body = z.strictObject({
        connector_id: z.string().min(2).max(80),
        device_id: z.string().min(2).max(80).optional().nullable(),
        overlap_minutes: z.number().int().min(0).max(240).default(30),
        replay_from: z.iso.datetime({ offset: true }).optional().nullable(),
        reason: z.string().trim().max(300).optional().nullable()
      }).parse(req.body ?? {});
      const con = (await ctx.q<any>("SELECT id, kind, status, capability, checkpoint FROM connectors WHERE id = $1 AND legal_entity_id = $2", [body.connector_id, e.id]))[0];
      if (!con || con.kind !== "attendance_device") throw new DomainError("NOT_FOUND");
      if (["disabled", "not_configured"].includes(con.status) || !con.capability?.replay) throw new DomainError("CAPABILITY_UNAVAILABLE", "Connector chưa xác minh khả năng phát lại từ checkpoint");
      const devs = await ctx.q<any>("SELECT id, event_watermark FROM devices WHERE connector_id = $1 AND kind <> 'mobile'", [con.id]);
      if (body.device_id && !devs.some((d) => d.id === body.device_id)) throw new DomainError("VALIDATION_FAILED", "Thiết bị không thuộc connector", { fieldErrors: { device_id: "Không hợp lệ" } });
      const open = (await ctx.q<any>("SELECT id, job_id FROM device_sync_runs WHERE connector_id = $1 AND status IN ('queued','running') ORDER BY created_at DESC LIMIT 1", [con.id]))[0];
      if (open?.job_id) return { status: 202, body: { data: { job_id: open.job_id, status_url: `/api/v1/jobs/${open.job_id}`, state: "queued", deduplicated: true, run_id: open.id }, meta: ctx.meta({ warnings: ["Đã có lượt đồng bộ đang chạy cho connector này; dùng lại lượt đó"] }) } };
      const marks = devs.filter((d) => !body.device_id || d.id === body.device_id).map((d) => (d.event_watermark ? Date.parse(iso(d.event_watermark)!) : null)).filter((x): x is number => x !== null);
      const base = body.replay_from ? Date.parse(body.replay_from) : marks.length ? Math.min(...marks) : ctx.now().getTime() - 86_400_000;
      const replayFrom = new Date(base - body.overlap_minutes * 60_000).toISOString();
      const runId = newId("dsr");
      const now = ctx.nowIso();
      const res = await ctx.tx(async (q) => {
        await q.query("INSERT INTO device_sync_runs (id, tenant_id, legal_entity_id, connector_id, device_id, job_id, status, checkpoint_from, replay_from, overlap_minutes, reason, requested_by, created_at) VALUES ($1,$2,$3,$4,$5,NULL,'queued',$6,$7,$8,$9,$10,$11)", [runId, ctx.tenant.id, e.id, con.id, body.device_id ?? null, con.checkpoint, replayFrom, body.overlap_minutes, body.reason ?? null, ctx.user.id, now]);
        const r = await acceptJob(reply, ctx, q, { queue: "import", kind: SYNC_KIND, payload: { run_id: runId, connector_id: con.id, device_id: body.device_id ?? null }, dedupe_key: `${SYNC_KIND}:${ctx.tenant.id}:${runId}` }, { run_id: runId, replay_from: replayFrom, overlap_minutes: body.overlap_minutes });
        await q.query("UPDATE device_sync_runs SET job_id = $2 WHERE id = $1", [runId, (r.body.data as { job_id: string }).job_id]);
        await ctx.audit(q, { action: "device_sync.requested", object_type: "connector", object_id: con.id, summary: `Yêu cầu đồng bộ ${con.id} từ ${replayFrom} (overlap ${body.overlap_minutes} phút)`, reason: body.reason ?? null });
        return r;
      });
      return res;
    }, { required: true })
  );

  /** Nhật ký log gốc: lọc theo thời điểm xảy ra hoặc thời điểm nhận, nguồn, thiết bị, hướng, cờ. Không có toạ độ thô. */
  app.get("/api/v1/attendance-events", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("time.read", "audit.read");
    const e = ctx.requireEntity();
    const today = ctx.today();
    const f = z.object({
      basis: z.enum(["occurred", "received"]).default("occurred"),
      from: z.iso.date().optional(),
      to: z.iso.date().optional(),
      source: z.enum(["device", "mobile", "qr", "csv", "correction"]).optional(),
      device_id: z.string().max(80).optional(),
      direction: z.enum(["in", "out", "unknown"]).optional(),
      flag: z.enum(["duplicate", "late", "drift", "needs_review", "unmapped"]).optional(),
      q: z.string().trim().max(60).optional(),
      sort: z.enum(["occurred_at", "-occurred_at", "received_at", "-received_at"]).default("-occurred_at"),
      cursor: z.string().max(400).optional(),
      limit: z.coerce.number().int().min(1).max(200).optional()
    }).parse(req.query ?? {});
    const to = f.to ?? today;
    const from = f.from ?? addDays(to, -1);
    if (from > to) throw new DomainError("VALIDATION_FAILED", "Khoảng ngày không hợp lệ", { fieldErrors: { from: "Phải trước ngày kết thúc" } });
    if (addDays(from, 62) < to) throw new DomainError("VALIDATION_FAILED", "Khoảng lọc tối đa 62 ngày", { fieldErrors: { from: "Thu hẹp khoảng ngày" } });
    const col = f.basis === "received" ? "ae.received_at" : "ae.occurred_at";
    const params: unknown[] = [e.id, new Date(localToUtc(from, "00:00", TZ_DEFAULT)).toISOString(), new Date(localToUtc(addDays(to, 1), "00:00", TZ_DEFAULT)).toISOString()];
    let where = `ae.legal_entity_id = $1 AND ${col} >= $2 AND ${col} < $3`;
    if (f.source) { params.push(f.source); where += ` AND ae.source = $${params.length}`; }
    if (f.device_id) { params.push(f.device_id); where += ` AND ae.device_id = $${params.length}`; }
    if (f.direction) { params.push(f.direction); where += ` AND ae.direction = $${params.length}`; }
    if (f.flag === "unmapped") where += " AND ae.employment_id IS NULL";
    if (f.flag === "needs_review") where += " AND cp.proof_state = 'needs_review'";
    if (f.q) { params.push(`%${f.q.toLowerCase()}%`); where += ` AND (lower(em.employee_code) LIKE $${params.length} OR lower(p.full_name) LIKE $${params.length} OR lower(ae.device_user_code) LIKE $${params.length})`; }
    const vis = await ctx.visibleEmploymentIds();
    if (vis) { params.push(vis); where += ` AND ae.employment_id = ANY($${params.length})`; }
    const rows = await ctx.q<EventRow>(`SELECT ${EVENT_COLS} ${EVENT_JOINS} WHERE ${where}`, params);
    const models = await loadModels(ctx, e.id);
    const dups = duplicateFlags(rows);
    let list = rows.map((r) => eventDto(r, models, { duplicate: dups.has(r.id) }));
    if (f.flag === "duplicate") list = list.filter((x) => x.possible_duplicate);
    if (f.flag === "late") list = list.filter((x) => x.late);
    if (f.flag === "drift") list = list.filter((x) => x.drift);
    const key = f.sort.replace(/^-/, "") as "occurred_at" | "received_at";
    const desc = f.sort.startsWith("-");
    list.sort((a, b) => (desc ? -1 : 1) * String(a[key]).localeCompare(String(b[key])) || a.id.localeCompare(b.id));
    const summary = { total: list.length, by_source: list.reduce((acc, x) => ({ ...acc, [x.source]: (acc[x.source] ?? 0) + 1 }), {} as Record<string, number>), possible_duplicates: list.filter((x) => x.possible_duplicate).length, late: list.filter((x) => x.late).length, unmapped: list.filter((x) => !x.employment_id).length };
    const { items, page } = pageOf(list, f.cursor, f.limit ?? 50, `${e.id}:${JSON.stringify({ ...f, cursor: undefined, limit: undefined, from, to })}`);
    const devices = await ctx.q<any>("SELECT id, name, kind, clock_drift_sec, status FROM devices WHERE legal_entity_id = $1 ORDER BY id", [e.id]);
    return sendOk(reply, { from, to, basis: f.basis, summary, items, devices: devices.map((d) => ({ id: d.id, name: d.name, kind: d.kind, clock_drift_sec: Number(d.clock_drift_sec), status: d.status })), immutable: true }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", definition_version: "attendance-events@1" }), { page });
  });

  /** Chi tiết một log gốc (chỉ đọc): payload đã che, lệch giờ + mô hình hiệu chỉnh, chuỗi xử lý (ghép, ngoại lệ, điều chỉnh). */
  app.get("/api/v1/attendance-events/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("time.read", "audit.read");
    const e = ctx.requireEntity();
    const { id } = req.params as { id: string };
    const r = (await ctx.q<EventRow>(`SELECT ${EVENT_COLS} ${EVENT_JOINS} WHERE ae.id = $1 AND ae.legal_entity_id = $2`, [id, e.id]))[0];
    if (!r) throw new DomainError("NOT_FOUND");
    if (r.employment_id) await ctx.assertEmploymentVisible(r.employment_id);
    else if (ctx.scope.mode !== "entity") throw new DomainError("NOT_FOUND");
    const models = await loadModels(ctx, e.id);
    const occ = Date.parse(iso(r.occurred_at)!);
    const near = r.employment_id ? await ctx.q<EventRow>(`SELECT ${EVENT_COLS} ${EVENT_JOINS} WHERE ae.employment_id = $1 AND ae.occurred_at >= $2 AND ae.occurred_at <= $3 ORDER BY ae.occurred_at`, [r.employment_id, new Date(occ - 10 * 60_000).toISOString(), new Date(occ + 10 * 60_000).toISOString()]) : [r];
    const dups = duplicateFlags(near);
    const dto = eventDto(r, models, { duplicate: dups.has(r.id) });
    const intervals = await ctx.q<any>("SELECT id, business_date::text AS business_date, start_at, end_at, confidence, calc_version FROM work_intervals WHERE in_event_id = $1 OR out_event_id = $1", [id]);
    const exceptions = await ctx.q<any>("SELECT id, business_date::text AS business_date, category, status, detail FROM time_exceptions WHERE $1 = ANY(event_ids)", [id]);
    const adjustments = await ctx.q<any>("SELECT id, target_period, status, reason FROM time_adjustments WHERE source_ref = $1", [id]);
    const proof = (await ctx.q<any>("SELECT proof_state, geofence_result, location_status, distance_m::text AS distance_m, accuracy_m::text AS accuracy_m, radius_m, accuracy_threshold_m, offline, client_claim_inside, review_reasons, policy_version, explanation_id FROM clock_event_proofs WHERE event_id = $1", [id]))[0] ?? null;
    const dev = r.device_id ? (await ctx.q<any>("SELECT id, name, kind, clock_drift_sec, direction_mode, timezone FROM devices WHERE id = $1", [r.device_id]))[0] ?? null : null;
    const mf = modelFor(models, r.device_id, occ);
    const timeline = [
      { at: dto.occurred_at, title: r.source === "mobile" ? "Nhân viên bấm chấm công trên điện thoại" : r.source === "correction" ? "Sự kiện sửa công được tạo (log gốc giữ nguyên)" : "Thiết bị ghi nhận (giờ theo đồng hồ thiết bị)", state: "done" },
      { at: dto.received_at, title: "Máy chủ nhận và lưu log gốc (bất biến)", state: "done" },
      { at: null, title: intervals.length ? `Đã ghép vào khoảng làm ngày ${intervals[0].business_date}` : exceptions.length ? `Gắn với ngoại lệ ${exceptions.map((x) => x.category).join(", ")}` : "Chờ tính công / sẵn sàng đối soát", state: intervals.length || exceptions.length ? "done" : "current" }
    ];
    return sendOk(reply, {
      ...dto,
      timezone: r.timezone,
      source_hash: r.source_hash,
      masked_payload: {
        source_key: maskMiddle(r.source_key, 6),
        device_user_code: maskMiddle(r.device_user_code, 2),
        client_event_id: maskMiddle(r.client_event_id, 3),
        location: r.source === "mobile" ? "Toạ độ đã che; chỉ dùng để máy chủ tính vùng" : "Không thu thập",
        biometric: "Không lưu ảnh hay mẫu sinh trắc học"
      },
      device: dev ? { id: dev.id, name: dev.name, kind: dev.kind, clock_drift_sec: Number(dev.clock_drift_sec), direction_mode: dev.direction_mode, timezone: dev.timezone } : null,
      correction: {
        raw_occurred_at: dto.occurred_at,
        raw_kept: true,
        approved_model: mf.approved ? { id: mf.approved.id, version: Number(mf.approved.version), drift_seconds: Number(mf.approved.drift_seconds), evidence: mf.approved.evidence, valid_from: iso(mf.approved.valid_from) } : null,
        proposed_model: mf.proposed ? { id: mf.proposed.id, version: Number(mf.proposed.version), drift_seconds: Number(mf.proposed.drift_seconds), evidence: mf.proposed.evidence, valid_from: iso(mf.proposed.valid_from) } : null,
        corrected_occurred_at: mf.approved ? new Date(occ - Number(mf.approved.drift_seconds) * 1000).toISOString() : null,
        preview_corrected_at: !mf.approved && mf.proposed ? new Date(occ - Number(mf.proposed.drift_seconds) * 1000).toISOString() : null,
        note: mf.approved ? "Giờ hiệu chỉnh tính từ mô hình đã duyệt; giờ gốc giữ nguyên" : mf.proposed ? "Mô hình hiệu chỉnh đang chờ duyệt; chưa áp dụng" : null
      },
      proof: proof ? { ...proof, distance_m: proof.distance_m === null ? null : Number(proof.distance_m), accuracy_m: proof.accuracy_m === null ? null : Number(proof.accuracy_m) } : null,
      processing: { intervals: intervals.map((x) => ({ ...x, start_at: iso(x.start_at), end_at: iso(x.end_at) })), exceptions, adjustments },
      nearby: near.filter((x) => x.id !== r.id).map((x) => ({ id: x.id, occurred_at: iso(x.occurred_at), direction: x.direction, source: x.source, device_id: x.device_id })),
      timeline,
      editable: false,
      edit_disabled_reason: "Log gốc bất biến: không sửa hay xoá. Cần điều chỉnh thì tạo đề nghị sửa công (sự kiện mới có phê duyệt)."
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  /** Mô hình hiệu chỉnh lệch giờ theo thiết bị (có version + bằng chứng). */
  app.get("/api/v1/clock-correction-models", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("time.read", "audit.read");
    const e = ctx.requireEntity();
    const models = await loadModels(ctx, e.id);
    return sendOk(reply, models.map((m) => ({ id: m.id, device_id: m.device_id, drift_seconds: Number(m.drift_seconds), valid_from: iso(m.valid_from), valid_to: iso(m.valid_to), evidence: m.evidence, status: m.status, version: Number(m.version), approved_by: m.approved_by, proposed_by: m.proposed_by, decided_at: iso(m.decided_at), created_at: iso(m.created_at) })), ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  /** Đề xuất mô hình hiệu chỉnh mới (version tăng theo thiết bị). */
  app.post("/api/v1/clock-correction-models", async (req, reply) =>
    withIdempotency(req, reply, "POST /clock-correction-models", async () => {
      const ctx = req.ctx;
      ctx.requireAny("time.close", "time.ingest");
      const e = ctx.requireEntity();
      const body = z.strictObject({ device_id: z.string().min(2).max(80), drift_seconds: z.number().int().min(-3600).max(3600), valid_from: z.iso.datetime({ offset: true }), evidence: z.string().trim().min(10).max(1000) }).parse(req.body ?? {});
      const dev = (await ctx.q<any>("SELECT id FROM devices WHERE id = $1 AND legal_entity_id = $2", [body.device_id, e.id]))[0];
      if (!dev) throw new DomainError("NOT_FOUND");
      const maxV = Number((await ctx.q<any>("SELECT COALESCE(max(version),0)::int AS v FROM clock_correction_models WHERE device_id = $1", [dev.id]))[0]?.v ?? 0);
      const id = newId("ccm");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO clock_correction_models (id, tenant_id, device_id, drift_seconds, valid_from, valid_to, evidence, status, approved_by, version, created_at, proposed_by) VALUES ($1,$2,$3,$4,$5,NULL,$6,'proposed',NULL,$7,$8,$9)", [id, ctx.tenant.id, dev.id, body.drift_seconds, new Date(body.valid_from).toISOString(), body.evidence, maxV + 1, ctx.nowIso(), ctx.user.id]);
        await ctx.audit(q, { action: "clock_model.proposed", object_type: "clock_correction_model", object_id: id, summary: `Đề xuất hiệu chỉnh ${body.drift_seconds} giây cho ${dev.id} (v${maxV + 1})` });
      });
      return { status: 201, body: { data: { id, device_id: dev.id, version: maxV + 1, status: "proposed" }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Duyệt mô hình hiệu chỉnh: không sửa log gốc; người đề xuất không tự duyệt. */
  app.post("/api/v1/clock-correction-models/:id/approve", async (req, reply) =>
    withIdempotency(req, reply, "POST /clock-correction-models/:id/approve", async () => {
      const ctx = req.ctx;
      ctx.require("time.close");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: z.number().int().positive(), reason: z.string().trim().min(5).max(500) }).parse(req.body ?? {});
      const m = (await ctx.q<any>("SELECT m.* FROM clock_correction_models m JOIN devices d ON d.id = m.device_id WHERE m.id = $1 AND d.legal_entity_id = $2", [id, e.id]))[0];
      if (!m) throw new DomainError("NOT_FOUND");
      if (m.proposed_by && m.proposed_by === ctx.user.id) throw new DomainError("SEGREGATION_VIOLATION", "Người đề xuất mô hình không được tự duyệt");
      if (m.status !== "proposed") throw new DomainError("CONFLICT", `Mô hình đang ở trạng thái ${m.status}`);
      if (Number(m.version) !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Mô hình đã thay đổi (phiên bản hiện tại ${m.version})`, { currentVersion: Number(m.version) });
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("UPDATE clock_correction_models SET status = 'retired', valid_to = $2 WHERE device_id = $1 AND status = 'approved' AND id <> $3", [m.device_id, iso(m.valid_from), id]);
        const u = await q.query("UPDATE clock_correction_models SET status = 'approved', approved_by = $2, decided_at = $3, decision_reason = $4 WHERE id = $1 AND status = 'proposed' RETURNING id", [id, ctx.user.id, now, body.reason]);
        if (!u.rows.length) throw new DomainError("CONFLICT", "Mô hình vừa được xử lý bởi người khác");
        await ctx.audit(q, { action: "clock_model.approved", object_type: "clock_correction_model", object_id: id, summary: `Duyệt hiệu chỉnh ${m.drift_seconds} giây cho ${m.device_id} (v${m.version}); log gốc giữ nguyên`, reason: body.reason });
        await ctx.outbox(q, { aggregate_type: "device", aggregate_id: m.device_id, aggregate_version: Number(m.version), type: "ClockCorrectionModelApproved", payload: { device_id: m.device_id, model_id: id, version: Number(m.version), valid_from: iso(m.valid_from) } });
      });
      return { status: 200, body: { data: { id, status: "approved", version: Number(m.version), raw_events_changed: 0 }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Đối soát: danh sách phiên đã ghi + ứng viên log về muộn (nhận sau xảy ra > 12 giờ) trong 60 ngày. */
  app.get("/api/v1/event-reconciliations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("time.read", "audit.read");
    const e = ctx.requireEntity();
    const recs = await ctx.q<any>("SELECT * FROM event_reconciliations WHERE legal_entity_id = $1 ORDER BY created_at DESC LIMIT 20", [e.id]);
    const since = new Date(ctx.now().getTime() - 60 * 86_400_000).toISOString();
    const params: unknown[] = [e.id, since];
    const flt = await ctx.empFilter("ae.employment_id", params);
    const late = await ctx.q<any>(`SELECT ae.id, ae.employment_id, em.employee_code, ae.device_id, ae.occurred_at, ae.received_at, ae.direction, ae.batch_id FROM attendance_events ae LEFT JOIN employments em ON em.id = ae.employment_id WHERE ae.legal_entity_id = $1 AND ae.received_at >= $2 AND ae.received_at - ae.occurred_at > interval '12 hours'${flt} ORDER BY ae.received_at DESC LIMIT 50`, params);
    const adj = late.length ? await ctx.q<any>("SELECT id, source_ref, status, target_period FROM time_adjustments WHERE source_ref = ANY($1)", [late.map((x) => x.id)]) : [];
    const periods = await ctx.q<any>("SELECT id, period, date_from::text AS date_from, date_to::text AS date_to, status, locked_at FROM time_periods WHERE legal_entity_id = $1", [e.id]);
    const names = await ctx.db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [[...new Set(recs.map((r) => r.created_by))]]);
    const nm = new Map(names.rows.map((x) => [x.id, x.name]));
    return sendOk(reply, {
      items: recs.map((r) => ({ id: r.id, kind: r.kind, device_id: r.device_id, window_from: dateStr(r.window_from), window_to: dateStr(r.window_to), expected_count: r.expected_count, stats: r.stats, items: r.items, status: r.status, reason: r.reason, created_by: nm.get(r.created_by) ?? r.created_by, created_at: iso(r.created_at) })),
      late_candidates: late.map((x) => {
        const d = localParts(iso(x.occurred_at)!, TZ_DEFAULT).date;
        const per = periods.find((p) => p.date_from <= d && p.date_to >= d);
        const a = adj.find((y) => y.source_ref === x.id);
        return { event_id: x.id, employee_code: x.employee_code, device_id: x.device_id, direction: x.direction, occurred_at: iso(x.occurred_at), received_at: iso(x.received_at), batch_id: x.batch_id, period: per?.period ?? null, period_status: per?.status ?? null, after_lock: Boolean(per?.locked_at && Date.parse(iso(x.received_at)!) > Date.parse(iso(per.locked_at)!)), adjustment: a ? { id: a.id, status: a.status, target_period: a.target_period } : null };
      })
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  /** Ghi phiên đối soát: đếm log trong cửa sổ, log về muộn, log sau khoá kỳ (cần điều chỉnh), nghi trùng; không sửa log gốc. */
  app.post("/api/v1/event-reconciliations", async (req, reply) =>
    withIdempotency(req, reply, "POST /event-reconciliations", async () => {
      const ctx = req.ctx;
      ctx.requireAny("time.close", "time.ingest");
      const e = ctx.requireEntity();
      const body = z.strictObject({
        kind: z.enum(["late_events", "device_window"]),
        device_id: z.string().min(2).max(80).optional().nullable(),
        from: z.iso.date(),
        to: z.iso.date(),
        expected_count: z.number().int().min(0).max(1_000_000).optional().nullable(),
        reason: z.string().trim().min(5, "Tối thiểu 5 ký tự").max(500)
      }).parse(req.body ?? {});
      if (body.from > body.to || addDays(body.from, 62) < body.to) throw new DomainError("VALIDATION_FAILED", "Khoảng ngày không hợp lệ (tối đa 62 ngày)", { fieldErrors: { from: "Không hợp lệ" } });
      if (body.device_id && !(await ctx.q("SELECT id FROM devices WHERE id = $1 AND legal_entity_id = $2", [body.device_id, e.id])).length) throw new DomainError("NOT_FOUND");
      const params: unknown[] = [e.id, new Date(localToUtc(body.from, "00:00", TZ_DEFAULT)).toISOString(), new Date(localToUtc(addDays(body.to, 1), "00:00", TZ_DEFAULT)).toISOString()];
      let w = "ae.legal_entity_id = $1 AND ae.occurred_at >= $2 AND ae.occurred_at < $3";
      if (body.device_id) { params.push(body.device_id); w += ` AND ae.device_id = $${params.length}`; }
      w += await ctx.empFilter("ae.employment_id", params);
      const rows = await ctx.q<EventRow>(`SELECT ${EVENT_COLS} ${EVENT_JOINS} WHERE ${w}`, params);
      const periods = await ctx.q<any>("SELECT id, period, date_from::text AS date_from, date_to::text AS date_to, status, locked_at FROM time_periods WHERE legal_entity_id = $1", [e.id]);
      const lateRows = rows.filter((r) => Date.parse(iso(r.received_at)!) - Date.parse(iso(r.occurred_at)!) > 30 * 60_000);
      const adj = lateRows.length ? await ctx.q<any>("SELECT id, source_ref, status FROM time_adjustments WHERE source_ref = ANY($1)", [lateRows.map((r) => r.id)]) : [];
      const items = lateRows.map((r) => {
        const d = localParts(iso(r.occurred_at)!, TZ_DEFAULT).date;
        const per = periods.find((p) => p.date_from <= d && p.date_to >= d);
        const afterLock = Boolean(per?.locked_at && Date.parse(iso(r.received_at)!) > Date.parse(iso(per.locked_at)!));
        const a = adj.find((y) => y.source_ref === r.id);
        return { event_id: r.id, employee_code: r.employee_code, occurred_at: iso(r.occurred_at), received_at: iso(r.received_at), period: per?.period ?? null, period_status: per?.status ?? null, finding: afterLock ? (a ? "after_lock_adjusted" : "after_lock_needs_adjustment") : "late_before_lock_recalculated", adjustment_id: a?.id ?? null };
      });
      const dupCount = duplicateFlags(rows).size;
      const stats = { stored_count: rows.length, late_count: lateRows.length, after_lock_count: items.filter((i) => i.finding.startsWith("after_lock")).length, needs_adjustment: items.filter((i) => i.finding === "after_lock_needs_adjustment").length, possible_duplicates: dupCount, unmapped: rows.filter((r) => !r.employment_id).length };
      const status = stats.needs_adjustment > 0 ? "needs_adjustment" : body.expected_count !== undefined && body.expected_count !== null ? (body.expected_count === rows.length ? "matched" : "mismatch") : "reviewed";
      const id = newId("erc");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO event_reconciliations (id, tenant_id, legal_entity_id, kind, device_id, window_from, window_to, expected_count, stats, items, status, reason, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)", [id, ctx.tenant.id, e.id, body.kind, body.device_id ?? null, body.from, body.to, body.expected_count ?? null, JSON.stringify(stats), JSON.stringify(items.slice(0, 200)), status, body.reason, ctx.user.id, now]);
        await ctx.audit(q, { action: "event_reconciliation.recorded", object_type: "event_reconciliation", object_id: id, summary: `Đối soát log ${body.from} → ${body.to}${body.device_id ? ` (${body.device_id})` : ""}: ${status}, ${rows.length} log, ${stats.late_count} về muộn`, reason: body.reason });
        await ctx.outbox(q, { aggregate_type: "event_reconciliation", aggregate_id: id, type: "EventReconciliationRecorded", payload: { reconciliation_id: id, device_id: body.device_id ?? null, status, needs_adjustment: stats.needs_adjustment } });
      });
      return { status: 201, body: { data: { id, status, stats, items, raw_events_changed: 0 }, meta: ctx.meta({ as_of: now, warnings: stats.needs_adjustment ? ["Có log về sau khi khoá kỳ chưa có điều chỉnh: tạo điều chỉnh hồi tố ở màn Khoá kỳ công, không sửa kỳ đã khoá"] : [] }) } };
    }, { required: true })
  );
}
