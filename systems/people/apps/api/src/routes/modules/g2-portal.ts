/**
 * S09 Cổng nhân viên (/api/v1/me/...): lịch, công, số dư phép (ledger), yêu cầu của tôi, phiếu lương đã công bố của tôi,
 * KPI của tôi, yêu cầu sửa hồ sơ (approval profile_change) và đổi tài khoản nhận lương (step-up + approval beneficiary_change, P06).
 * Danh tính luôn lấy từ phiên (ctx.scope.employment_id); employee_id/employment_id client gửi bị bỏ qua (T004).
 * G2 chỉ ĐỌC bảng của nhóm khác (ca, phép, phiếu lương); trạng thái "đã xem" của phiếu do G5 cập nhật qua outbox PayslipOpened.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { addDays, balanceOf, dayOfWeek, localParts, localToUtc, newId, proposalHash, toDays, type LedgerEntry } from "@taki/domain";
import { hashPayload, hmac } from "@taki/domain/hash";
import type { Queryable } from "@taki/db";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { money, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { createApproval, registerApprovalHandler, type ApprovalRow } from "../../lib/approvals";
import { employeeDirectory } from "../../lib/scope";
import { ctxRead, dateStr, holderMasked, identityWarning, iso, maskValue, plusDays, publishedShifts, selfEmployment, shiftBrief, stripIdentity, TZ_DEFAULT } from "./g2-common";

const PROFILE_FIELDS = { preferred_name: "preferred_name", phone: "phone", personal_email: "personal_email", address: "address" } as const;
type ProfileField = keyof typeof PROFILE_FIELDS;
export const PROFILE_FIELD_LABEL: Record<ProfileField, string> = { preferred_name: "Tên thường gọi", phone: "Số điện thoại", personal_email: "Email cá nhân", address: "Địa chỉ liên hệ" };

const PENDING_STATES = new Set(["submitted", "proposed", "reviewed", "pending_verification", "open", "in_progress", "waiting_employee", "reopened", "escalated"]);

const PAYMENT_LABEL: Record<string, string> = {
  settled: "Đã chi (ngân hàng xác nhận)",
  failed: "Chi lỗi, bộ phận lương đang xử lý",
  unknown: "Đang đối soát với ngân hàng",
  reconciling: "Đang đối soát với ngân hàng",
  needs_review: "Đang đối soát với ngân hàng",
  exported: "Đã lập lệnh chi, chưa có xác nhận ngân hàng",
  submitted: "Đã gửi ngân hàng, chưa có xác nhận",
  acknowledged: "Ngân hàng đã nhận lệnh, chưa xác nhận chi",
  prepared: "Đang chuẩn bị lệnh chi",
  superseded: "Lệnh cũ đã thay thế",
  cancelled: "Lệnh chi đã huỷ",
  none: "Chưa có lệnh chi"
};

// ---------- hash cho approval ----------

async function profileHash(q: Queryable, requestId: string): Promise<string | null> {
  const r = (await q.query<any>("SELECT r.id, r.field, r.new_value, r.person_id, r.status, p.version AS person_version FROM profile_change_requests r JOIN persons p ON p.id = r.person_id WHERE r.id = $1", [requestId])).rows[0];
  if (!r) return null;
  if (r.status !== "submitted") return `closed:${r.status}`;
  return proposalHash({ request_id: r.id, field: r.field, value_hash: hashPayload(r.new_value), person_id: r.person_id, person_version: Number(r.person_version) });
}

async function beneficiaryHash(q: Queryable, requestId: string): Promise<string | null> {
  const r = (await q.query<any>("SELECT r.id, r.status, b.id AS version_id, b.account_token, b.account_last4, b.bank_code, b.status AS version_status FROM beneficiary_change_requests r JOIN beneficiary_versions b ON b.id = r.beneficiary_version_id WHERE r.id = $1", [requestId])).rows[0];
  if (!r) return null;
  if (r.status !== "pending_verification" || r.version_status !== "pending_verification") return `closed:${r.status}:${r.version_status}`;
  return proposalHash({ request_id: r.id, version_id: r.version_id, token: r.account_token, last4: r.account_last4, bank_code: r.bank_code });
}

async function notifyUser(ctx: Ctx, q: Queryable, userId: string | null | undefined, n: { kind: string; title: string; body?: string | null; link?: string | null }) {
  if (!userId || userId.startsWith("emp:") || userId === "system") return;
  await q.query("INSERT INTO notifications (id, tenant_id, user_id, kind, title, body, link, read_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,$8)", [newId("ntf"), ctx.tenant.id, userId, n.kind, n.title, n.body ?? null, n.link ?? null, ctx.nowIso()]);
}

// ---------- approval handlers (S10 gọi chung qua POST /approvals/:id/decisions) ----------

registerApprovalHandler("profile_change", {
  permission: "employee.edit",
  currentHash: (_ctx, q, a) => profileHash(q, a.subject_id),
  apply: async (ctx, q, a: ApprovalRow, d) => {
    const r = (await q.query<any>("SELECT * FROM profile_change_requests WHERE id = $1", [a.subject_id])).rows[0];
    if (!r) throw new DomainError("NOT_FOUND");
    if (r.status !== "submitted") throw new DomainError("CONFLICT", `Yêu cầu đã ở trạng thái ${r.status}`);
    const now = ctx.nowIso();
    if (d.decision === "approved") {
      const col = PROFILE_FIELDS[r.field as ProfileField];
      if (!col) throw new DomainError("VALIDATION_FAILED", "Trường hồ sơ không được phép sửa qua cổng nhân viên");
      const upd = await q.query(`UPDATE persons SET ${col} = $2, updated_at = $3, version = version + 1 WHERE id = $1 AND version = $4 RETURNING version`, [r.person_id, r.new_value, now, r.person_version]);
      if (!upd.rows.length) throw new DomainError("APPROVAL_STALE", "Hồ sơ đã thay đổi sau khi gửi yêu cầu; cần gửi lại");
      await q.query("UPDATE profile_change_requests SET status = 'applied', decided_by = $2, decided_at = $3, decision_reason = $4, version = version + 1 WHERE id = $1", [r.id, ctx.user.id, now, d.reason ?? null]);
      await ctx.outbox(q, { aggregate_type: "person", aggregate_id: r.person_id, type: "PersonProfileChanged", payload: { person_id: r.person_id, employment_id: r.employment_id, field: r.field, request_id: r.id } });
      await notifyUser(ctx, q, r.created_by, { kind: "profile_change_applied", title: `Yêu cầu sửa ${PROFILE_FIELD_LABEL[r.field as ProfileField] ?? r.field} đã được duyệt`, link: "/me" });
      return { request_id: r.id, status: "applied" };
    }
    await q.query("UPDATE profile_change_requests SET status = 'rejected', decided_by = $2, decided_at = $3, decision_reason = $4, version = version + 1 WHERE id = $1", [r.id, ctx.user.id, now, d.reason ?? null]);
    await notifyUser(ctx, q, r.created_by, { kind: "profile_change_rejected", title: `Yêu cầu sửa ${PROFILE_FIELD_LABEL[r.field as ProfileField] ?? r.field} chưa được duyệt`, body: "Mở cổng nhân viên để xem lý do.", link: "/me" });
    return { request_id: r.id, status: "rejected" };
  }
});

registerApprovalHandler("beneficiary_change", {
  permission: "bank.read",
  currentHash: (_ctx, q, a) => beneficiaryHash(q, a.subject_id),
  validate: async (ctx, _q, _a, d) => {
    // Xác minh tài khoản nhận lương là thao tác nhạy cảm: người xác minh cũng phải xác thực lại (P06)
    if (d.decision === "approved") ctx.requireStepUp();
  },
  apply: async (ctx, q, a, d) => {
    const r = (await q.query<any>("SELECT * FROM beneficiary_change_requests WHERE id = $1", [a.subject_id])).rows[0];
    if (!r) throw new DomainError("NOT_FOUND");
    if (r.status !== "pending_verification") throw new DomainError("CONFLICT", `Yêu cầu đã ở trạng thái ${r.status}`);
    const now = ctx.nowIso();
    const today = ctx.today();
    if (d.decision === "approved") {
      await q.query("UPDATE beneficiary_versions SET status = 'superseded', valid_to = $3, version = version + 1 WHERE employment_id = $1 AND status = 'active' AND id <> $2", [r.employment_id, r.beneficiary_version_id, today]);
      const upd = await q.query("UPDATE beneficiary_versions SET status = 'active', verified_by = $2, verified_at = $3, valid_from = $4, version = version + 1 WHERE id = $1 AND status = 'pending_verification' RETURNING id", [r.beneficiary_version_id, ctx.user.id, now, today]);
      if (!upd.rows.length) throw new DomainError("APPROVAL_STALE", "Phiên bản tài khoản đã thay đổi");
      await q.query("UPDATE beneficiary_change_requests SET status = 'applied', decided_by = $2, decided_at = $3, decision_reason = $4, version = version + 1 WHERE id = $1", [r.id, ctx.user.id, now, d.reason ?? null]);
      // Chỉ mang id: G4/G5 tính lại beneficiary_hash, approval lương gắn hash cũ sẽ không còn khớp (P06)
      await ctx.outbox(q, { aggregate_type: "beneficiary", aggregate_id: r.beneficiary_version_id, type: "BeneficiaryVersionChanged", payload: { employment_id: r.employment_id, beneficiary_version_id: r.beneficiary_version_id, previous_version_id: r.previous_version_id, request_id: r.id } });
      await notifyUser(ctx, q, r.created_by, { kind: "beneficiary_verified", title: "Tài khoản nhận lương mới đã được xác minh", body: "Áp dụng cho các lần chi sau thời điểm xác minh.", link: "/me" });
      return { request_id: r.id, status: "applied" };
    }
    await q.query("UPDATE beneficiary_versions SET status = 'rejected', version = version + 1 WHERE id = $1 AND status = 'pending_verification'", [r.beneficiary_version_id]);
    await q.query("UPDATE beneficiary_change_requests SET status = 'rejected', decided_by = $2, decided_at = $3, decision_reason = $4, version = version + 1 WHERE id = $1", [r.id, ctx.user.id, now, d.reason ?? null]);
    await notifyUser(ctx, q, r.created_by, { kind: "beneficiary_rejected", title: "Yêu cầu đổi tài khoản nhận lương chưa được xác minh", body: "Tài khoản hiện tại vẫn giữ nguyên. Mở cổng nhân viên để xem lý do.", link: "/me" });
    return { request_id: r.id, status: "rejected" };
  }
});

// ---------- đọc dữ liệu cổng ----------

interface LeaveTypeBalance { leave_type_id: string; code: string; name: string; available_minutes: number; available_days: string; opening: number; accrual: number; carryover: number; adjustment: number; taken: number; reserved: number; expired: number }

async function leaveBalances(ctx: Ctx, employmentId: string, entityId: string): Promise<LeaveTypeBalance[]> {
  const rows = await ctx.q<any>(
    `SELECT ll.leave_type_id, lt.code, lt.name, ll.kind, ll.minutes, ll.source_type, ll.source_id, ll.operation, ll.revision, ll.effective_date::text AS effective_date
       FROM leave_ledger ll JOIN leave_types lt ON lt.id = ll.leave_type_id
      WHERE ll.employment_id = $1 AND lt.legal_entity_id = $2 AND lt.deducts_balance`,
    [employmentId, entityId]
  );
  const byType = new Map<string, { code: string; name: string; entries: LedgerEntry[] }>();
  for (const r of rows) {
    const g = byType.get(r.leave_type_id) ?? { code: r.code as string, name: r.name as string, entries: [] as LedgerEntry[] };
    g.entries.push({ kind: r.kind, minutes: Number(r.minutes), source_type: r.source_type, source_id: r.source_id, operation: r.operation, revision: Number(r.revision), effective_date: r.effective_date });
    byType.set(r.leave_type_id, g);
  }
  return [...byType.entries()].map(([id, g]) => {
    const b = balanceOf(g.entries);
    return { leave_type_id: id, code: g.code, name: g.name, available_minutes: b.available, available_days: toDays(b.available), opening: b.opening, accrual: b.accrual, carryover: b.carryover, adjustment: b.adjustment, taken: b.taken, reserved: b.reserved, expired: b.expired };
  });
}

interface MyRequest { id: string; kind: string; kind_label: string; title: string; status: string; pending: boolean; created_at: string | null; approval: { id: string; state: string } | null; link: string }

async function myRequests(ctx: Ctx, employmentId: string): Promise<MyRequest[]> {
  const fmt = (d: string | null) => (d ? d.slice(0, 10).split("-").reverse().join("/") : "");
  const localDate = (v: unknown) => (v ? localParts(new Date(String(v instanceof Date ? v.toISOString() : v)), TZ_DEFAULT).date : null);
  const approvals = await ctx.q<{ id: string; subject_id: string; state: string }>("SELECT id, subject_id, state FROM approval_requests WHERE requested_for_employment_id = $1 ORDER BY created_at", [employmentId]);
  const apr = new Map(approvals.map((a) => [a.subject_id, { id: a.id, state: a.state }]));
  const out: MyRequest[] = [];
  const push = (r: Omit<MyRequest, "pending" | "approval">) => out.push({ ...r, pending: PENDING_STATES.has(r.status), approval: apr.get(r.id) ?? null });
  for (const r of await ctx.q<any>("SELECT lr.id, lr.created_at, lr.status, lr.start_at, lr.end_at, lr.minutes, lt.name AS type_name FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE lr.employment_id = $1", [employmentId])) {
    const from = localDate(r.start_at);
    const to = localDate(r.end_at);
    push({ id: r.id, kind: "leave", kind_label: "Nghỉ phép", title: `${r.type_name}: ${fmt(from)}${to && to !== from ? ` - ${fmt(to)}` : ""} (${toDays(Number(r.minutes))} ngày)`, status: r.status, created_at: iso(r.created_at), link: "/leave" });
  }
  for (const r of await ctx.q<any>("SELECT id, created_at, status, business_date::text AS business_date FROM time_corrections WHERE employment_id = $1", [employmentId])) push({ id: r.id, kind: "time_correction", kind_label: "Giải trình / sửa công", title: `Sửa công ngày ${fmt(r.business_date)}`, status: r.status, created_at: iso(r.created_at), link: "/attendance/exceptions" });
  for (const r of await ctx.q<any>("SELECT id, created_at, status, business_date::text AS business_date, requested_minutes FROM overtime_requests WHERE employment_id = $1", [employmentId])) push({ id: r.id, kind: "overtime", kind_label: "Làm thêm giờ", title: `Làm thêm ${Number(r.requested_minutes)} phút ngày ${fmt(r.business_date)}`, status: r.status, created_at: iso(r.created_at), link: "/overtime" });
  for (const r of await ctx.q<any>("SELECT id, created_at, status, date_from::text AS date_from, date_to::text AS date_to, kind FROM business_trips WHERE employment_id = $1", [employmentId])) push({ id: r.id, kind: "business_trip", kind_label: r.kind === "remote" ? "Làm từ xa" : "Công tác", title: `${r.kind === "remote" ? "Làm từ xa" : "Công tác"} ${fmt(r.date_from)} - ${fmt(r.date_to)}`, status: r.status, created_at: iso(r.created_at), link: "/overtime" });
  for (const r of await ctx.q<any>("SELECT id, created_at, status, field FROM profile_change_requests WHERE employment_id = $1", [employmentId])) push({ id: r.id, kind: "profile_change", kind_label: "Sửa hồ sơ", title: `Sửa ${PROFILE_FIELD_LABEL[r.field as ProfileField] ?? r.field}`, status: r.status, created_at: iso(r.created_at), link: "/me" });
  for (const r of await ctx.q<any>("SELECT id, created_at, status, account_last4 FROM beneficiary_change_requests WHERE employment_id = $1", [employmentId])) push({ id: r.id, kind: "beneficiary_change", kind_label: "Đổi tài khoản nhận lương", title: `Tài khoản mới đuôi ${r.account_last4}`, status: r.status, created_at: iso(r.created_at), link: "/me" });
  for (const r of await ctx.q<any>("SELECT id, created_at, status, business_date::text AS business_date FROM clock_explanations WHERE employment_id = $1", [employmentId])) push({ id: r.id, kind: "clock_explanation", kind_label: "Giải trình chấm công", title: `Giải trình chấm công ngày ${fmt(r.business_date)}`, status: r.status, created_at: iso(r.created_at), link: "/clock" });
  for (const r of await ctx.q<any>("SELECT id, created_at, status, subject FROM payroll_tickets WHERE employment_id = $1", [employmentId])) push({ id: r.id, kind: "payroll_ticket", kind_label: "Hỏi đáp phiếu lương", title: String(r.subject), status: r.status, created_at: iso(r.created_at), link: "/payslips" });
  return out.sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
}

interface MyPayslip { id: string; period: string; version: number; status: string; published_at: string | null; first_viewed_at: string | null; run_id: string; run_title: string; run_type: string; payment_date: string | null; payment_state: string; payment_state_label: string; open_tickets: number }

async function myPayslips(ctx: Ctx, employmentId: string, entityId: string): Promise<MyPayslip[]> {
  const rows = await ctx.q<any>(
    `SELECT ps.id, ps.period, ps.version, ps.status, ps.published_at, ps.first_viewed_at, ps.run_id, r.title, r.run_type, r.payment_date::text AS payment_date
       FROM payslips ps JOIN payroll_runs r ON r.id = ps.run_id
      WHERE ps.employment_id = $1 AND r.legal_entity_id = $2 AND ps.status IN ('published','viewed')
      ORDER BY ps.published_at DESC, ps.id`,
    [employmentId, entityId]
  );
  const pay = await ctx.q<any>("SELECT po.run_id, pi.state, pi.attempt_no FROM payment_instructions pi JOIN payment_obligations po ON po.id = pi.obligation_id WHERE pi.employment_id = $1 ORDER BY pi.attempt_no", [employmentId]);
  const payByRun = new Map<string, string>();
  for (const p of pay) payByRun.set(p.run_id, p.state);
  const tickets = await ctx.q<any>("SELECT payslip_id, count(*)::int AS n FROM payroll_tickets WHERE employment_id = $1 AND status NOT IN ('resolved','closed') GROUP BY payslip_id", [employmentId]);
  const tk = new Map(tickets.map((t) => [t.payslip_id, Number(t.n)]));
  return rows.map((r) => {
    const st = payByRun.get(r.run_id) ?? "none";
    return { id: r.id, period: r.period, version: Number(r.version), status: r.status, published_at: iso(r.published_at), first_viewed_at: iso(r.first_viewed_at), run_id: r.run_id, run_title: r.title, run_type: r.run_type, payment_date: r.payment_date, payment_state: st, payment_state_label: PAYMENT_LABEL[st] ?? st, open_tickets: tk.get(r.id) ?? 0 };
  });
}

function weekDates(today: string): string[] {
  const dow = dayOfWeek(today); // 0 = CN
  const monday = addDays(today, dow === 0 ? -6 : 1 - dow);
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

async function scheduleDays(ctx: Ctx, employmentId: string, entityId: string, from: string, toIncl: string) {
  const shifts = await publishedShifts(ctxRead(ctx), entityId, [employmentId], from, toIncl);
  const startMs = localToUtc(from, "00:00", TZ_DEFAULT);
  const endMs = localToUtc(addDays(toIncl, 1), "00:00", TZ_DEFAULT);
  const leaves = await ctx.q<any>("SELECT lr.id, lr.status, lr.start_at, lr.end_at, lt.name FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE lr.employment_id = $1 AND lr.status IN ('approved','submitted') AND lr.start_at < $3 AND lr.end_at > $2", [employmentId, new Date(startMs).toISOString(), new Date(endMs).toISOString()]);
  const trips = await ctx.q<any>("SELECT kind, date_from::text AS date_from, date_to::text AS date_to, status FROM business_trips WHERE employment_id = $1 AND status = 'approved' AND date_from <= $3 AND date_to >= $2", [employmentId, from, toIncl]);
  const hol = await ctx.q<any>("SELECT h.date::text AS date, h.name FROM holidays h JOIN holiday_calendars c ON c.id = h.calendar_id WHERE c.legal_entity_id = $1 AND h.date >= $2 AND h.date <= $3", [entityId, from, toIncl]);
  const holMap = new Map(hol.map((h) => [h.date, h.name]));
  const days: { date: string; weekday: number; shift: ReturnType<typeof shiftBrief>; leave: { id: string; name: string; status: string; part: "full" | "partial" } | null; trip: string | null; holiday: string | null }[] = [];
  for (let d = from; d <= toIncl; d = addDays(d, 1)) {
    const s = shifts.get(`${employmentId}|${d}`) ?? null;
    const brief = shiftBrief(s);
    const dayStart = localToUtc(d, "00:00", TZ_DEFAULT);
    const dayEnd = localToUtc(addDays(d, 1), "00:00", TZ_DEFAULT);
    const lv = leaves.find((l) => Date.parse(iso(l.start_at)!) < dayEnd && Date.parse(iso(l.end_at)!) > dayStart);
    let part: "full" | "partial" = "full";
    if (lv && brief) {
      const ls = Date.parse(iso(lv.start_at)!);
      const le = Date.parse(iso(lv.end_at)!);
      part = ls <= Date.parse(brief.start!) && le >= Date.parse(brief.end!) ? "full" : "partial";
    }
    const tr = trips.find((t) => t.date_from <= d && t.date_to >= d);
    days.push({ date: d, weekday: dayOfWeek(d), shift: brief, leave: lv ? { id: lv.id, name: lv.name, status: lv.status, part } : null, trip: tr ? (tr.kind === "remote" ? "Làm từ xa" : "Công tác") : null, holiday: holMap.get(d) ?? null });
  }
  return days;
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  /** Tổng hợp cổng nhân viên của chính người đăng nhập. */
  app.get("/api/v1/me/portal", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("self.portal");
    const e = ctx.requireEntity();
    const me = await selfEmployment(ctx);
    const today = ctx.today();
    const warnings = identityWarning(Object.keys((req.query ?? {}) as Record<string, unknown>).filter((k) => ["employee_id", "employment_id"].includes(k)));
    const dir = (await employeeDirectory(ctx, { ids: [me.id], includeEnded: true }))[0] ?? null;
    const loc = me.location_id ? (await ctx.q<any>("SELECT id, name FROM locations WHERE id = $1", [me.location_id]))[0] ?? null : null;
    const week = await scheduleDays(ctx, me.id, e.id, weekDates(today)[0], weekDates(today)[6]);
    const todayRow = week.find((d) => d.date === today) ?? null;
    const dayStart = new Date(localToUtc(today, "00:00", TZ_DEFAULT)).toISOString();
    const dayEnd = new Date(localToUtc(addDays(today, 1), "00:00", TZ_DEFAULT)).toISOString();
    const events = await ctx.q<any>(
      `SELECT ae.id, ae.occurred_at, ae.received_at, ae.direction, ae.source, ae.geofence_result, p.proof_state
         FROM attendance_events ae LEFT JOIN clock_event_proofs p ON p.event_id = ae.id
        WHERE ae.employment_id = $1 AND ae.legal_entity_id = $2 AND ae.occurred_at >= $3 AND ae.occurred_at < $4 AND ae.status <> 'rejected'
        ORDER BY ae.occurred_at`,
      [me.id, e.id, dayStart, dayEnd]
    );
    const balances = await leaveBalances(ctx, me.id, e.id);
    const requests = await myRequests(ctx, me.id);
    const slips = await myPayslips(ctx, me.id, e.id);
    const sc = (await ctx.q<any>("SELECT id, title, period, status, coverage::text AS coverage, final_score::text AS final_score, observed_subtotal::text AS observed_subtotal, score_status FROM scorecards WHERE employment_id = $1 AND legal_entity_id = $2 ORDER BY effective_from DESC, version DESC LIMIT 1", [me.id, e.id]))[0] ?? null;
    const person = (await ctx.q<any>("SELECT version, preferred_name, phone, personal_email, address FROM persons WHERE id = $1", [me.person_id]))[0];
    const ben = await ctx.q<any>("SELECT id, bank_name, account_last4, holder_name_masked, valid_from::text AS valid_from, status FROM beneficiary_versions WHERE employment_id = $1 AND status IN ('active','pending_verification') ORDER BY valid_from DESC", [me.id]);
    const unread = Number((await ctx.q<any>("SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL", [ctx.user.id]))[0]?.n ?? 0);
    const last = events[events.length - 1];
    const missing: Record<string, string> = {};
    if (!sc) missing.kpi = "Chưa có thẻ điểm KPI được giao cho bạn trong kỳ này";
    if (!todayRow?.shift) missing.today_shift = "Không có ca theo lịch đã công bố hôm nay";
    return sendOk(reply, {
      self: { employment_id: me.id, employee_code: me.employee_code, full_name: me.full_name, unit_name: dir?.unit_name ?? null, position_title: dir?.position_title ?? null, location: loc, status: me.status, hire_date: me.hire_date },
      today: { date: today, shift: todayRow?.shift ?? null, leave: todayRow?.leave ?? null, trip: todayRow?.trip ?? null, holiday: todayRow?.holiday ?? null },
      week,
      attendance: {
        events: events.map((x) => ({ id: x.id, occurred_at: iso(x.occurred_at), received_at: iso(x.received_at), direction: x.direction, source: x.source, proof_state: x.proof_state ?? (x.source === "mobile" ? (x.geofence_result === "inside" ? "verified" : "recorded") : null) })),
        state: !events.length ? "not_clocked" : last.direction === "out" ? "clocked_out" : "clocked_in",
        next_action: !events.length || last.direction === "out" ? "in" : "out"
      },
      leave: { balances, primary: balances.find((b) => b.code === "AL") ?? balances[0] ?? null, as_of: today },
      requests: { pending_count: requests.filter((r) => r.pending).length, total: requests.length, items: requests.slice(0, 6) },
      payslips: { count: slips.length, latest: slips[0] ? { id: slips[0].id, period: slips[0].period, status: slips[0].status, run_title: slips[0].run_title } : null },
      kpi: sc ? { id: sc.id, title: sc.title, period: sc.period, status: sc.status, coverage: sc.coverage, final_score: sc.final_score, observed_subtotal: sc.observed_subtotal, score_status: sc.score_status } : null,
      profile: { version: Number(person?.version ?? 1), preferred_name: person?.preferred_name ?? null, phone_masked: maskValue("phone", person?.phone), personal_email_masked: maskValue("personal_email", person?.personal_email), address_masked: maskValue("address", person?.address) },
      beneficiary: { current: ben.find((b) => b.status === "active") ? (({ id, bank_name, account_last4, holder_name_masked, valid_from, status }) => ({ id, bank_name, account_last4, holder_name_masked, valid_from, status }))(ben.find((b) => b.status === "active")) : null, pending: ben.filter((b) => b.status === "pending_verification").map((b) => ({ id: b.id, bank_name: b.bank_name, account_last4: b.account_last4, status: b.status })) },
      notifications_unread: unread,
      privacy_notice: "Chỉ bạn và người được phân quyền mới xem được thông tin cá nhân của bạn."
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", warnings, missing_reasons: missing }));
  });

  /** Lịch làm việc theo tháng (chỉ lịch đã công bố). */
  app.get("/api/v1/me/schedule", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("self.portal");
    const e = ctx.requireEntity();
    const me = await selfEmployment(ctx);
    const { month } = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional() }).parse(req.query ?? {});
    const m = month ?? ctx.today().slice(0, 7);
    const from = `${m}-01`;
    const next = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 1)).toISOString().slice(0, 10);
    const days = await scheduleDays(ctx, me.id, e.id, from, addDays(next, -1));
    return sendOk(reply, { month: m, days }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", definition_version: "roster:published" }));
  });

  /** Mọi yêu cầu của tôi (nghỉ, sửa công, OT, công tác, hồ sơ, tài khoản nhận, giải trình, hỏi đáp phiếu lương). */
  app.get("/api/v1/me/requests", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("self.portal");
    ctx.requireEntity();
    const me = await selfEmployment(ctx);
    const { status } = z.object({ status: z.enum(["pending", "all"]).optional() }).parse(req.query ?? {});
    let items = await myRequests(ctx, me.id);
    if (status === "pending") items = items.filter((x) => x.pending);
    return sendOk(reply, { items, pending_count: items.filter((x) => x.pending).length }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  /** Yêu cầu sửa hồ sơ → approval profile_change cho HR; giá trị mới chỉ áp khi được duyệt. */
  app.post("/api/v1/me/profile-requests", async (req, reply) =>
    withIdempotency(req, reply, "POST /me/profile-requests", async () => {
      const ctx = req.ctx;
      ctx.require("self.portal");
      ctx.requireEntity();
      const { body: raw, ignored } = stripIdentity(req.body);
      const body = z.strictObject({
        field: z.enum(["preferred_name", "phone", "personal_email", "address"]),
        new_value: z.string().trim().min(1, "Bắt buộc").max(300),
        reason: z.string().trim().min(5, "Tối thiểu 5 ký tự").max(500),
        expected_person_version: z.number().int().positive().optional()
      }).superRefine((v, c) => {
        if (v.field === "phone" && !/^(\+84|0)\d{9,10}$/.test(v.new_value.replace(/[\s.]/g, ""))) c.addIssue({ code: "custom", path: ["new_value"], message: "Số điện thoại Việt Nam không hợp lệ (bắt đầu 0 hoặc +84, 10-11 số)" });
        if (v.field === "personal_email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.new_value)) c.addIssue({ code: "custom", path: ["new_value"], message: "Email không hợp lệ" });
        if (v.field === "address" && v.new_value.length < 5) c.addIssue({ code: "custom", path: ["new_value"], message: "Địa chỉ quá ngắn" });
        if (v.field === "preferred_name" && v.new_value.length > 80) c.addIssue({ code: "custom", path: ["new_value"], message: "Tối đa 80 ký tự" });
      }).parse(raw);
      const me = await selfEmployment(ctx);
      const newValue = body.field === "phone" ? body.new_value.replace(/[\s.]/g, "") : body.new_value;
      const person = (await ctx.q<any>("SELECT id, version, preferred_name, phone, personal_email, address FROM persons WHERE id = $1", [me.person_id]))[0];
      if (!person) throw new DomainError("NOT_FOUND");
      if (body.expected_person_version !== undefined && Number(person.version) !== body.expected_person_version) throw new DomainError("VERSION_CONFLICT", `Hồ sơ đã thay đổi (phiên bản hiện tại ${person.version})`, { currentVersion: Number(person.version) });
      const open = await ctx.q("SELECT id FROM profile_change_requests WHERE employment_id = $1 AND field = $2 AND status = 'submitted'", [me.id, body.field]);
      if (open.length) throw new DomainError("CONFLICT", "Đã có yêu cầu sửa trường này đang chờ duyệt");
      if (String(person[body.field] ?? "") === newValue) throw new DomainError("VALIDATION_FAILED", "Giá trị mới trùng giá trị hiện tại", { fieldErrors: { new_value: "Không có thay đổi" } });
      const id = newId("pcr");
      const hash = proposalHash({ request_id: id, field: body.field, value_hash: hashPayload(newValue), person_id: person.id, person_version: Number(person.version) });
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO profile_change_requests (id, tenant_id, legal_entity_id, employment_id, person_id, field, old_value_masked, new_value, new_value_masked, reason, person_version, proposal_hash, approval_id, status, created_by, created_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NULL,'submitted',$13,$14,1)`,
          [id, ctx.tenant.id, ctx.entity!.id, me.id, person.id, body.field, maskValue(body.field, person[body.field]), newValue, maskValue(body.field, newValue), body.reason, Number(person.version), hash, ctx.user.id, now]
        );
        const approvalId = await createApproval(ctx, q, { kind: "profile_change", subject_type: "profile_change_request", subject_id: id, subject_version: Number(person.version), subject_hash: hash, title: `Sửa hồ sơ ${me.employee_code}: ${PROFILE_FIELD_LABEL[body.field]}`, summary: body.reason, requested_for_employment_id: me.id, assignee_role: "hr_ops", due_at: plusDays(now, 3) });
        await q.query("UPDATE profile_change_requests SET approval_id = $2 WHERE id = $1", [id, approvalId]);
        await ctx.audit(q, { action: "profile_change.requested", object_type: "profile_change_request", object_id: id, summary: `Nhân viên ${me.employee_code} đề nghị sửa ${PROFILE_FIELD_LABEL[body.field]}`, reason: body.reason });
        await ctx.outbox(q, { aggregate_type: "profile_change_request", aggregate_id: id, type: "ProfileChangeRequested", payload: { request_id: id, employment_id: me.id, field: body.field, approval_id: approvalId } });
        return approvalId;
      });
      return { status: 201, body: { data: { id, field: body.field, status: "submitted", new_value_masked: maskValue(body.field, newValue), approval_id: out, subject_hash: hash }, meta: ctx.meta({ warnings: identityWarning(ignored) }) } };
    }, { required: true })
  );

  /** Tài khoản nhận lương của tôi: chỉ ngân hàng + 4 số cuối, không token, không số thô. */
  app.get("/api/v1/me/beneficiary", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("self.portal");
    ctx.requireEntity();
    const me = await selfEmployment(ctx);
    const rows = await ctx.q<any>("SELECT id, bank_code, bank_name, account_last4, holder_name_masked, valid_from::text AS valid_from, valid_to::text AS valid_to, status, verified_at, created_at FROM beneficiary_versions WHERE employment_id = $1 ORDER BY created_at DESC", [me.id]);
    const reqs = await ctx.q<any>("SELECT id, status, account_last4, bank_name, created_at, decided_at, decision_reason FROM beneficiary_change_requests WHERE employment_id = $1 ORDER BY created_at DESC", [me.id]);
    return sendOk(reply, {
      current: rows.find((r) => r.status === "active") ? (({ id, bank_code, bank_name, account_last4, holder_name_masked, valid_from, status }) => ({ id, bank_code, bank_name, account_last4, holder_name_masked, valid_from, status }))(rows.find((r) => r.status === "active")) : null,
      versions: rows.map((r) => ({ id: r.id, bank_name: r.bank_name, account_last4: r.account_last4, valid_from: r.valid_from, valid_to: r.valid_to, status: r.status, verified_at: iso(r.verified_at) })),
      requests: reqs.map((r) => ({ id: r.id, status: r.status, bank_name: r.bank_name, account_last4: r.account_last4, created_at: iso(r.created_at), decided_at: iso(r.decided_at), decision_reason: r.decision_reason })),
      policy: { step_up_required: true, verification: "Bộ phận C&B xác minh độc lập trước khi áp dụng; lương chỉ chi vào tài khoản đã xác minh", stored: "Hệ thống chỉ lưu mã thay thế (token) và 4 số cuối" }
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  /** Đổi tài khoản nhận lương: step-up bắt buộc, tạo phiên bản chờ xác minh + approval cho C&B (P06). */
  app.post("/api/v1/me/beneficiary-changes", async (req, reply) =>
    withIdempotency(req, reply, "POST /me/beneficiary-changes", async () => {
      const ctx = req.ctx;
      ctx.require("self.portal");
      ctx.requireEntity();
      ctx.requireStepUp();
      const { body: raw, ignored } = stripIdentity(req.body);
      const body = z.strictObject({
        bank_code: z.string().trim().regex(/^[A-Za-z0-9]{2,20}$/, "Mã ngân hàng 2-20 ký tự chữ/số"),
        bank_name: z.string().trim().min(2).max(100),
        account_number: z.string().trim().transform((s) => s.replace(/[\s.-]/g, "")).pipe(z.string().regex(/^\d{6,20}$/, "Số tài khoản 6-20 chữ số")),
        holder_name: z.string().trim().min(2).max(100),
        reason: z.string().trim().min(5, "Tối thiểu 5 ký tự").max(300)
      }).parse(raw);
      const me = await selfEmployment(ctx);
      const tokenValue = `tok_acct_${hmac(ctx.config.sessionSecret, `acct:${ctx.tenant.id}:${body.bank_code.toUpperCase()}:${body.account_number}`).slice(0, 24)}`;
      const last4 = body.account_number.slice(-4);
      const versions = await ctx.q<any>("SELECT id, account_token, status FROM beneficiary_versions WHERE employment_id = $1", [me.id]);
      if (versions.some((v) => v.status === "pending_verification")) throw new DomainError("CONFLICT", "Đã có yêu cầu đổi tài khoản đang chờ xác minh");
      const current = versions.find((v) => v.status === "active") ?? null;
      if (current && current.account_token === tokenValue) throw new DomainError("VALIDATION_FAILED", "Tài khoản mới trùng tài khoản đang dùng", { fieldErrors: { account_number: "Không có thay đổi" } });
      const reqId = newId("bcr");
      const verId = newId("ben");
      const now = ctx.nowIso();
      const holder = holderMasked(body.holder_name);
      const hash = proposalHash({ request_id: reqId, version_id: verId, token: tokenValue, last4, bank_code: body.bank_code.toUpperCase() });
      const approvalId = await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO beneficiary_versions (id, tenant_id, employment_id, bank_code, bank_name, account_token, account_last4, holder_name_masked, valid_from, valid_to, status, verified_by, verified_at, change_request_id, created_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NULL,'pending_verification',NULL,NULL,$10,$11,1)`,
          [verId, ctx.tenant.id, me.id, body.bank_code.toUpperCase(), body.bank_name, tokenValue, last4, holder, ctx.today(), reqId, now]
        );
        await q.query(
          `INSERT INTO beneficiary_change_requests (id, tenant_id, legal_entity_id, employment_id, beneficiary_version_id, previous_version_id, bank_code, bank_name, account_last4, holder_name_masked, reason, proposal_hash, approval_id, status, step_up_verified_at, created_by, created_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NULL,'pending_verification',$13,$14,$15,1)`,
          [reqId, ctx.tenant.id, ctx.entity!.id, me.id, verId, current?.id ?? null, body.bank_code.toUpperCase(), body.bank_name, last4, holder, body.reason, hash, ctx.session.mfa_verified_at, ctx.user.id, now]
        );
        const aid = await createApproval(ctx, q, { kind: "beneficiary_change", subject_type: "beneficiary_change_request", subject_id: reqId, subject_hash: hash, title: `Xác minh tài khoản nhận lương mới ${me.employee_code} (đuôi ${last4})`, summary: body.reason, requested_for_employment_id: me.id, assignee_role: "cb_maker", due_at: plusDays(now, 2), expires_at: plusDays(now, 14) });
        await q.query("UPDATE beneficiary_change_requests SET approval_id = $2 WHERE id = $1", [reqId, aid]);
        await ctx.audit(q, { action: "beneficiary_change.requested", object_type: "beneficiary_change_request", object_id: reqId, summary: `Nhân viên ${me.employee_code} đề nghị đổi tài khoản nhận lương (đuôi ${last4}), đã xác thực lại`, reason: body.reason });
        await ctx.outbox(q, { aggregate_type: "beneficiary_change_request", aggregate_id: reqId, type: "BeneficiaryChangeRequested", payload: { request_id: reqId, employment_id: me.id, approval_id: aid } });
        return aid;
      });
      return { status: 201, body: { data: { id: reqId, status: "pending_verification", bank_name: body.bank_name, account_last4: last4, holder_name_masked: holder, approval_id: approvalId }, meta: ctx.meta({ warnings: identityWarning(ignored) }) } };
    }, { required: true })
  );

  /** Phiếu lương đã công bố của tôi (không số tiền trong danh sách). Trạng thái chi trả là trục riêng, đã xem ≠ đã chi (T083). */
  app.get("/api/v1/me/payslips", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("self.portal");
    const e = ctx.requireEntity();
    const me = await selfEmployment(ctx);
    const warnings = identityWarning(Object.keys((req.query ?? {}) as Record<string, unknown>).filter((k) => ["employee_id", "employment_id"].includes(k)));
    const items = await myPayslips(ctx, me.id, e.id);
    return sendOk(reply, { items }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", warnings }));
  });

  /** Chi tiết phiếu của tôi (T082): chỉ phiếu của chính mình, đúng phiên bản đã công bố; ghi vết mở phiếu. */
  app.get("/api/v1/me/payslips/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("self.portal");
    const e = ctx.requireEntity();
    const me = await selfEmployment(ctx);
    const { id } = req.params as { id: string };
    const slip = (await myPayslips(ctx, me.id, e.id)).find((s) => s.id === id);
    if (!slip) throw new DomainError("NOT_FOUND");
    const ps = (await ctx.q<any>("SELECT calculation_id, calc_hash, superseded_by FROM payslips WHERE id = $1 AND employment_id = $2", [id, me.id]))[0];
    const calc = (await ctx.q<any>("SELECT id, totals, demo_unverified, engine_version, output_hash FROM payroll_calculations WHERE id = $1 AND employment_id = $2", [ps.calculation_id, me.id]))[0] ?? null;
    const lines = calc ? await ctx.q<any>("SELECT seq, code, label, category, amount FROM payroll_calc_lines WHERE calculation_id = $1 ORDER BY seq", [calc.id]) : [];
    const t = calc?.totals ?? {};
    const warnings: string[] = [];
    if (calc?.demo_unverified) warnings.push("Phiếu tính ở chế độ minh hoạ; bộ quy tắc thuế/BH chưa được xác minh chính thức");
    if (calc && calc.output_hash !== ps.calc_hash) warnings.push("Phiếu đã có phiên bản tính khác; liên hệ C&B");
    const missing: Record<string, string> = {};
    if (!calc) missing.lines = "Chưa có dữ liệu tính lương gắn với phiếu này";
    await ctx.tx(async (q) => {
      await ctx.audit(q, { action: "payslip.opened", object_type: "payslip", object_id: id, summary: `Nhân viên ${me.employee_code} mở phiếu lương ${slip.period} (phiên bản ${slip.version})` });
      // G5 sở hữu trạng thái phiếu: lần mở đầu tiên của phiếu "published" được báo qua outbox để G5 chuyển sang "viewed"
      if (slip.status === "published") await ctx.outbox(q, { aggregate_type: "payslip", aggregate_id: id, aggregate_version: slip.version, type: "PayslipOpened", payload: { payslip_id: id, employment_id: me.id, version: slip.version, opened_at: ctx.nowIso() } });
    });
    return sendOk(reply, {
      ...slip,
      lines: lines.map((l) => ({ seq: Number(l.seq), code: l.code, label: l.label, category: l.category, amount: money(l.amount) })),
      totals: calc ? { gross: money(t.gross), insurance_employee: money(t.insurance_employee), pit: money(t.pit), deductions: money(t.deductions), reimbursements: money(t.reimbursements), net: money(t.net), payable: money(t.payable), paid_minutes: t.paid_minutes ?? null, standard_minutes: t.standard_minutes ?? null } : null,
      engine_version: calc?.engine_version ?? null,
      note: "Đã xem phiếu không có nghĩa là đã nhận tiền hay đồng ý; bạn vẫn có thể gửi câu hỏi cho C&B."
    }, ctx.meta({ as_of: slip.published_at, freshness: "fresh", completeness: calc ? "complete" : "incomplete", warnings, missing_reasons: missing, version: slip.version }));
  });
}

export { dateStr };
