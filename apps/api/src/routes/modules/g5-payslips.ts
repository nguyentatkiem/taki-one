/**
 * S30 Phiếu lương và khiếu nại.
 * - Phát phiếu theo phiên bản run đã khoá (/payslip-publications); thông báo chỉ báo có phiếu, không chứa số tiền.
 * - Nhân viên chỉ mở phiếu của mình (T082); người khác → 404 không lộ tồn tại.
 * - Đã xem (viewed) ≠ đồng ý ≠ đã chi: trạng thái phiếu và trạng thái thanh toán là hai trục riêng (T083).
 * - Sửa theo điều chỉnh → phiên bản mới, giữ phiên bản cũ (superseded), thông báo riêng không lộ số tiền (T084).
 * - Khiếu nại theo dòng tính: máy trạng thái ticket; C&B xử lý; liên kết điều chỉnh delta có tham chiếu kỳ gốc (T070).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { D, assertTransition, detectPromptInjection, dstr, dsum, newId } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../../context";
import { iso, money, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import type { ServerDeps } from "../../server";
import { type Q, assertAdjustmentFor, loadAdjustment, nameOf, periodLabel, userNames, viaCtx } from "./g5-lib";

const zPublish = z.strictObject({ run_id: z.string().min(1).max(120), expected_run_hash: z.string().min(8).max(200), employment_ids: z.array(z.string().min(1).max(120)).max(2000).optional() });
const zRevision = z.strictObject({ adjustment_id: z.string().min(1).max(160), expected_version: z.number().int().min(1), reason: z.string().trim().min(5).max(1000) });
const zTicket = z.strictObject({ payslip_id: z.string().min(1).max(160), line_code: z.string().trim().min(1).max(40), subject: z.string().trim().min(5).max(200), body: z.string().trim().min(5).max(4000) });
const zTransition = z.strictObject({ to: z.enum(["in_progress", "waiting_employee", "resolved", "reopened", "closed"]), expected_version: z.number().int().min(1), message: z.string().trim().max(4000).optional(), resolution: z.string().trim().max(4000).optional() });
const zMessage = z.strictObject({ body: z.string().trim().min(2).max(4000), expected_version: z.number().int().min(1) });
const zLink = z.strictObject({ adjustment_id: z.string().min(1).max(160), expected_version: z.number().int().min(1) });

type Access = "all" | "self";

function access(ctx: Ctx): Access {
  if (ctx.has("payroll.read") || ctx.has("payslip.publish") || ctx.has("ticket.handle")) return "all";
  if (ctx.has("self.portal")) return "self";
  throw new DomainError("SCOPE_DENIED", "Bạn không có quyền xem phiếu lương");
}

interface SlipRow {
  id: string;
  run_id: string;
  calculation_id: string;
  employment_id: string;
  period: string;
  version: number;
  status: string;
  calc_hash: string;
  published_at: string | null;
  first_viewed_at: string | null;
  superseded_by: string | null;
  adjustment_id: string | null;
  previous_version_id: string | null;
  revision_reason: string | null;
  delta_net: string | null;
  employee_code: string;
  full_name: string;
  run_title: string;
  run_status: string;
  created_at: string;
}

const SLIP_SELECT = `SELECT ps.id, ps.run_id, ps.calculation_id, ps.employment_id, ps.period, ps.version, ps.status, ps.calc_hash, ps.published_at, ps.first_viewed_at, ps.superseded_by, ps.adjustment_id, ps.previous_version_id, ps.revision_reason, ps.delta_net, ps.created_at,
  em.employee_code, p.full_name, r.title AS run_title, r.status AS run_status
  FROM payslips ps JOIN payroll_runs r ON r.id = ps.run_id JOIN employments em ON em.id = ps.employment_id JOIN persons p ON p.id = em.person_id`;

function normSlip(r: Record<string, unknown>): SlipRow {
  return { ...(r as unknown as SlipRow), version: Number(r.version), published_at: iso(r.published_at), first_viewed_at: iso(r.first_viewed_at), created_at: iso(r.created_at)!, delta_net: money(r.delta_net) };
}

/** Phiếu trong phạm vi người xem: self → chỉ phiếu của chính mình và đã phát (không nháp). Ngoài phạm vi → 404. */
async function loadSlipFor(ctx: Ctx, id: string): Promise<{ slip: SlipRow; mode: Access; own: boolean }> {
  const e = ctx.requireEntity();
  const mode = access(ctx);
  const r = (await ctx.q(`${SLIP_SELECT} WHERE ps.id = $1 AND r.legal_entity_id = $2`, [id, e.id]))[0];
  if (!r) throw new DomainError("NOT_FOUND");
  const slip = normSlip(r);
  const own = Boolean(ctx.scope.employment_id && slip.employment_id === ctx.scope.employment_id);
  if (mode === "self") {
    if (!own || slip.status === "draft") throw new DomainError("NOT_FOUND");
  } else if (!own) await ctx.assertEmploymentVisible(slip.employment_id);
  return { slip, mode, own };
}

const PAYMENT_LABEL: Record<string, string> = {
  settled: "Đã chi (ngân hàng xác nhận)", failed: "Chi thất bại, chờ xử lý", unknown: "Đang đối soát (chưa rõ kết quả)", reconciling: "Đang đối soát", needs_review: "Đang đối soát (cần người xem)",
  exported: "Đã xuất tệp, chưa có kết quả", acknowledged: "Ngân hàng đã nhận, chưa chi", prepared: "Đã lập lệnh, chưa xuất tệp", submitted: "Đã gửi, chưa có kết quả",
  not_created: "Chưa tạo lệnh chi", no_payment: "Không có khoản chi", run_not_locked: "Bảng lương chưa khoá"
};

/** Trạng thái thanh toán theo nghĩa vụ (attempt mới nhất), độc lập với trạng thái phiếu. */
async function paymentStates(q: Q, pairs: { run_id: string; employment_id: string; run_status: string }[]): Promise<Map<string, { state: string; label: string; settled_at: string | null; attempts: number; amount: string | null }>> {
  const out = new Map<string, { state: string; label: string; settled_at: string | null; attempts: number; amount: string | null }>();
  if (!pairs.length) return out;
  const runIds = [...new Set(pairs.map((p) => p.run_id))];
  const obls = await q("SELECT id, run_id, employment_id, amount FROM payment_obligations WHERE run_id = ANY($1)", [runIds]);
  const ins = obls.length ? await q("SELECT obligation_id, attempt_no, state, settled_at FROM payment_instructions WHERE obligation_id = ANY($1)", [obls.map((o) => o.id)]) : [];
  for (const p of pairs) {
    const key = `${p.run_id}:${p.employment_id}`;
    if (p.run_status !== "locked") {
      out.set(key, { state: "run_not_locked", label: PAYMENT_LABEL.run_not_locked, settled_at: null, attempts: 0, amount: null });
      continue;
    }
    const o = obls.find((x) => x.run_id === p.run_id && x.employment_id === p.employment_id);
    if (!o) {
      out.set(key, { state: "no_payment", label: PAYMENT_LABEL.no_payment, settled_at: null, attempts: 0, amount: null });
      continue;
    }
    const list = ins.filter((i) => i.obligation_id === o.id && i.state !== "superseded" && i.state !== "cancelled").sort((a, b) => Number(b.attempt_no) - Number(a.attempt_no));
    const last = list[0];
    const state = last ? String(last.state) : "not_created";
    out.set(key, { state, label: PAYMENT_LABEL[state] ?? state, settled_at: last ? iso(last.settled_at) : null, attempts: ins.filter((i) => i.obligation_id === o.id).length, amount: money(o.amount) });
  }
  return out;
}

async function notifyEmployee(ctx: Ctx, q: Queryable, employmentIds: string[], n: { kind: string; title: string; body: string; link: string }) {
  if (!employmentIds.length) return 0;
  const users = (await q.query<{ user_id: string }>("SELECT user_id FROM memberships WHERE employment_id = ANY($1) AND status = 'active'", [employmentIds])).rows;
  for (const u of users) await q.query("INSERT INTO notifications (id, tenant_id, user_id, kind, title, body, link, read_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,$8)", [newId("ntf"), ctx.tenant.id, u.user_id, n.kind, n.title, n.body, n.link, ctx.nowIso()]);
  return users.length;
}

interface TicketRow { id: string; employment_id: string; payslip_id: string | null; line_code: string | null; subject: string; body: string; status: string; assigned_to: string | null; resolution: string | null; adjustment_id: string | null; created_by: string; created_at: string; updated_at: string; version: number; injection_flags: unknown; run_id: string | null; calculation_id: string | null }

async function ticketAccess(ctx: Ctx, id: string) {
  const e = ctx.requireEntity();
  const t = (await ctx.q<TicketRow>("SELECT t.id, t.employment_id, t.payslip_id, t.line_code, t.subject, t.body, t.status, t.assigned_to, t.resolution, t.adjustment_id, t.created_by, t.created_at, t.updated_at, t.version, t.injection_flags, ps.run_id, ps.calculation_id FROM payroll_tickets t JOIN employments em ON em.id = t.employment_id LEFT JOIN payslips ps ON ps.id = t.payslip_id WHERE t.id = $1 AND em.legal_entity_id = $2", [id, e.id]))[0];
  if (!t) throw new DomainError("NOT_FOUND");
  const own = Boolean(ctx.scope.employment_id && t.employment_id === ctx.scope.employment_id);
  const handler = ctx.has("ticket.handle");
  if (!own && !handler) throw new DomainError("NOT_FOUND");
  if (!own) await ctx.assertEmploymentVisible(t.employment_id);
  return { t: { ...t, version: Number(t.version) }, own, handler };
}

export async function registerPayslipRoutes(app: FastifyInstance, _deps: ServerDeps) {
  /** Danh sách phiếu: C&B/kế toán theo pháp nhân (lọc kỳ/run/đơn vị); nhân viên chỉ phiếu của mình. */
  app.get("/api/v1/payslips", async (req, reply) => {
    const ctx = req.ctx;
    const mode = access(ctx);
    const e = ctx.requireEntity();
    const qp = z.object({ period: z.string().regex(/^\d{4}-\d{2}$/).optional(), run_id: z.string().max(120).optional(), unit_id: z.string().max(80).optional(), status: z.string().max(40).optional(), q: z.string().trim().max(100).optional() }).parse(req.query ?? {});
    const Q = viaCtx(ctx);
    const params: unknown[] = [e.id];
    let where = "r.legal_entity_id = $1";
    const runs = mode === "all" ? await ctx.q("SELECT id, title, period, run_type, status, run_hash FROM payroll_runs WHERE legal_entity_id = $1 ORDER BY period DESC, created_at DESC", [e.id]) : [];
    let runId = qp.run_id ?? null;
    if (mode === "self") {
      if (!ctx.scope.employment_id) return sendOk(reply, { mode, runs: [], run: null, items: [], summary: null }, ctx.meta({ missing_reasons: { items: "Tài khoản không gắn hồ sơ nhân viên" } }));
      params.push(ctx.scope.employment_id);
      where += ` AND ps.employment_id = $${params.length} AND ps.status <> 'draft'`;
    } else {
      if (!runId) runId = (qp.period ? runs.find((r) => r.period === qp.period && r.status === "locked") : runs.find((r) => r.status === "locked"))?.id ?? null;
      if (runId) {
        params.push(runId);
        where += ` AND ps.run_id = $${params.length}`;
      }
      where += await ctx.empFilter("ps.employment_id", params);
      if (qp.unit_id) {
        params.push(qp.unit_id, ctx.today());
        where += ` AND EXISTS (SELECT 1 FROM assignments a WHERE a.employment_id = ps.employment_id AND a.unit_id = $${params.length - 1} AND a.valid_from <= $${params.length} AND (a.valid_to IS NULL OR a.valid_to > $${params.length}))`;
      }
    }
    if (qp.status) {
      params.push(qp.status);
      where += ` AND ps.status = $${params.length}`;
    }
    if (qp.q) {
      params.push(`%${qp.q.toLowerCase()}%`);
      where += ` AND (lower(em.employee_code) LIKE $${params.length} OR lower(p.full_name) LIKE $${params.length})`;
    }
    const rows = (await ctx.q(`${SLIP_SELECT} WHERE ${where} ORDER BY ps.period DESC, em.employee_code, ps.version DESC`, params)).map(normSlip);
    const pay = await paymentStates(Q, rows.map((r) => ({ run_id: r.run_id, employment_id: r.employment_id, run_status: r.run_status })));
    const tickets = rows.length ? await ctx.q("SELECT payslip_id, count(*) FILTER (WHERE status NOT IN ('resolved','closed'))::int AS open, count(*)::int AS total FROM payroll_tickets WHERE payslip_id = ANY($1) GROUP BY payslip_id", [rows.map((r) => r.id)]) : [];
    const calcs = rows.length ? await ctx.q("SELECT id, totals FROM payroll_calculations WHERE id = ANY($1)", [rows.map((r) => r.calculation_id)]) : [];
    const canComp = ctx.canSeeField("comp");
    const items = rows.map((r) => {
      const own = r.employment_id === ctx.scope.employment_id;
      const net = (calcs.find((c) => c.id === r.calculation_id)?.totals as Record<string, string> | undefined)?.net ?? null;
      const p = pay.get(`${r.run_id}:${r.employment_id}`)!;
      const t = tickets.find((x) => x.payslip_id === r.id);
      return { id: r.id, run_id: r.run_id, run_title: r.run_title, period: r.period, employment_id: r.employment_id, employee_code: r.employee_code, full_name: r.full_name, version: r.version, status: r.status, published_at: r.published_at, first_viewed_at: r.first_viewed_at, superseded_by: r.superseded_by, adjustment_id: r.adjustment_id, net: own || canComp ? (net === null ? null : dstr(D(net).plus(D(r.delta_net ?? "0")))) : null, payment_state: p.state, payment_label: p.label, tickets_open: t?.open ?? 0, tickets_total: t?.total ?? 0 };
    });
    const current = items.filter((i) => i.status !== "superseded");
    const n = current.length;
    const viewed = current.filter((i) => i.status === "viewed").length;
    const settled = current.filter((i) => i.payment_state === "settled").length;
    const unresolved = current.filter((i) => ["failed", "unknown", "reconciling", "needs_review", "exported", "acknowledged", "prepared", "not_created"].includes(i.payment_state)).length;
    const run = runId ? runs.find((r) => r.id === runId) ?? null : null;
    const lockedWithout = mode === "all" ? await ctx.q("SELECT r.id, r.title, r.run_hash, (SELECT count(*)::int FROM payroll_calculations c WHERE c.run_id = r.id) AS calcs, (SELECT count(*)::int FROM payslips s WHERE s.run_id = r.id AND s.status <> 'superseded') AS slips FROM payroll_runs r WHERE r.legal_entity_id = $1 AND r.status = 'locked' ORDER BY r.period DESC", [e.id]) : [];
    return sendOk(reply, {
      mode,
      runs: runs.map((r) => ({ id: r.id, title: r.title, period: r.period, run_type: r.run_type, status: r.status })),
      run: run ? { id: run.id, title: run.title, period: run.period, status: run.status, run_hash: run.run_hash } : null,
      publishable: lockedWithout.map((r) => ({ run_id: r.id, title: r.title, run_hash: r.run_hash, calculations: Number(r.calcs), published: Number(r.slips), remaining: Number(r.calcs) - Number(r.slips) })),
      items,
      summary: { published: n, viewed, viewed_ratio: n ? viewed / n : null, settled, settled_ratio: n ? settled / n : null, payment_unresolved: unresolved },
      can: { publish: ctx.has("payslip.publish"), handle_tickets: ctx.has("ticket.handle"), open_ticket: Boolean(ctx.scope.employment_id && ctx.has("self.portal")) }
    }, ctx.meta({ as_of: rows.map((r) => r.published_at).filter(Boolean).sort().pop() ?? ctx.nowIso(), redacted_fields: canComp || mode === "self" ? [] : ["net"], warnings: ["Đã xem phiếu không có nghĩa là đồng ý mọi khoản; trạng thái phiếu và thanh toán là hai trục riêng"] }));
  });

  /** Chi tiết phiếu: dòng tính (trace), điều chỉnh, phiên bản, thanh toán (trục riêng), khiếu nại. */
  app.get("/api/v1/payslips/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const { slip, own } = await loadSlipFor(ctx, id);
    const Q = viaCtx(ctx);
    const calc = (await ctx.q("SELECT totals, demo_unverified, output_hash FROM payroll_calculations WHERE id = $1", [slip.calculation_id]))[0];
    const lines = await ctx.q("SELECT seq, code, label, category, amount, formula, source_refs FROM payroll_calc_lines WHERE calculation_id = $1 ORDER BY seq", [slip.calculation_id]);
    const adj = slip.adjustment_id ? await loadAdjustment(Q, slip.adjustment_id) : null;
    const versions = (await ctx.q(`${SLIP_SELECT} WHERE ps.run_id = $1 AND ps.employment_id = $2 ORDER BY ps.version DESC`, [slip.run_id, slip.employment_id])).map(normSlip);
    const pay = (await paymentStates(Q, [{ run_id: slip.run_id, employment_id: slip.employment_id, run_status: slip.run_status }])).get(`${slip.run_id}:${slip.employment_id}`)!;
    const unit = (await ctx.q("SELECT ur.name FROM assignments a JOIN org_unit_revisions ur ON ur.unit_id = a.unit_id AND ur.valid_from <= $2 AND (ur.valid_to IS NULL OR ur.valid_to > $2) WHERE a.employment_id = $1 AND a.valid_from <= $2 ORDER BY a.valid_from DESC LIMIT 1", [slip.employment_id, ctx.today()]))[0];
    const tks = await ctx.q("SELECT id, line_code, subject, body, status, assigned_to, resolution, adjustment_id, created_by, created_at, updated_at, version, injection_flags, due_at FROM payroll_tickets WHERE payslip_id = ANY($1) ORDER BY created_at DESC", [versions.map((v) => v.id)]);
    const msgs = tks.length ? await ctx.q("SELECT id, ticket_id, author_id, author_kind, body, status_after, injection_flags, created_at FROM ticket_messages WHERE ticket_id = ANY($1) ORDER BY created_at", [tks.map((t) => t.id)]) : [];
    const names = await userNames(ctx, [...tks.map((t) => t.assigned_to), ...msgs.map((m) => m.author_id)]);
    const canAmount = own || ctx.canSeeField("comp");
    const totals = (calc?.totals ?? {}) as Record<string, string | null>;
    const deltaNet = adj ? adj.delta_net : null;
    const amt = (v: unknown) => (canAmount ? money(v) : null);
    return sendOk(reply, {
      id: slip.id, version: slip.version, status: slip.status, period: slip.period, period_label: periodLabel(slip.period), run_id: slip.run_id, run_title: slip.run_title, calc_hash: slip.calc_hash, calculation_id: slip.calculation_id,
      employee: { employment_id: slip.employment_id, employee_code: slip.employee_code, full_name: slip.full_name, unit_name: unit?.name ?? null },
      published_at: slip.published_at, first_viewed_at: slip.first_viewed_at, superseded_by: slip.superseded_by, revision_reason: slip.revision_reason, demo_unverified: Boolean(calc?.demo_unverified), own,
      lines: lines.map((l) => ({ seq: Number(l.seq), code: l.code, label: l.label, category: l.category, amount: amt(l.amount), formula: l.formula, source_refs: l.source_refs })),
      adjustment: adj ? { id: adj.id, reason: adj.reason, status: adj.status, original_run_id: adj.original_run_id, delta_net: amt(adj.delta_net), lines: adj.delta_lines.map((l) => ({ code: l.code ?? "ADJ", label: l.label ?? "Điều chỉnh", amount: canAmount ? String(l.amount ?? "0") : null })) } : null,
      totals: { gross: amt(totals.gross), insurance_employee: amt(totals.insurance_employee), pit: amt(totals.pit), deductions: amt(totals.deductions), reimbursements: amt(totals.reimbursements), net: amt(totals.net), adjustment: deltaNet !== null ? amt(deltaNet) : null, net_after_adjustment: canAmount && totals.net !== null && totals.net !== undefined ? dstr(D(totals.net).plus(D(deltaNet ?? "0"))) : null },
      payment: { state: pay.state, label: pay.label, settled_at: pay.settled_at, attempts: pay.attempts, independent_of_view: true },
      versions: versions.map((v) => ({ id: v.id, version: v.version, status: v.status, published_at: v.published_at, first_viewed_at: v.first_viewed_at, superseded_by: v.superseded_by, adjustment_id: v.adjustment_id, revision_reason: v.revision_reason })),
      tickets: tks.map((t) => ({ id: t.id, line_code: t.line_code, subject: t.subject, body: t.body, status: t.status, assigned_to: nameOf(names, t.assigned_to), resolution: t.resolution, adjustment_id: t.adjustment_id, created_at: iso(t.created_at), updated_at: iso(t.updated_at), due_at: iso(t.due_at), version: Number(t.version), injection_flagged: Array.isArray(t.injection_flags) && t.injection_flags.length > 0, messages: msgs.filter((m) => m.ticket_id === t.id).map((m) => ({ id: m.id, author: m.author_kind === "employee" ? "Nhân viên" : nameOf(names, m.author_id), author_kind: m.author_kind, body: m.body, status_after: m.status_after, injection_flagged: Array.isArray(m.injection_flags) && m.injection_flags.length > 0, created_at: iso(m.created_at) })) })),
      can: { mark_viewed: own && slip.status === "published", open_ticket: own && slip.status !== "superseded" && slip.status !== "draft", revise: ctx.has("payslip.publish") && slip.status !== "superseded" }
    }, ctx.meta({ as_of: slip.published_at, redacted_fields: canAmount ? [] : ["amount"], warnings: calc?.demo_unverified ? ["Kết quả minh hoạ: rule pack thuế/BH chưa được chuyên viên xác minh"] : [] }));
  });

  /** Nhân viên mở phiếu của mình: published → viewed. Không đổi trạng thái thanh toán, không đóng khiếu nại (T083). */
  app.post("/api/v1/payslips/:id/view", async (req, reply) =>
    withIdempotency(req, reply, "POST /payslips/:id/view", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const { slip, own } = await loadSlipFor(ctx, id);
      if (!own || slip.status !== "published") return { status: 200, body: { data: { id, status: slip.status, marked: false, first_viewed_at: slip.first_viewed_at }, meta: ctx.meta() } };
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        assertTransition("payslip", "published", "viewed");
        await q.query("UPDATE payslips SET status = 'viewed', first_viewed_at = COALESCE(first_viewed_at, $2) WHERE id = $1 AND status = 'published'", [id, now]);
        await ctx.audit(q, { action: "payslip.viewed", object_type: "payslip", object_id: id, summary: "Nhân viên đã mở phiếu lương (không phải xác nhận đồng ý)" });
      });
      return { status: 200, body: { data: { id, status: "viewed", marked: true, first_viewed_at: now, note: "Đã xem không có nghĩa là đồng ý mọi khoản hay đã nhận tiền" }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true })
  );

  /** Phát phiếu cho bảng lương đã khoá theo đúng phiên bản (hash); bỏ qua người đã có phiếu hiện hành. */
  app.post("/api/v1/payslip-publications", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payslip.publish");
    const e = ctx.requireEntity();
    return withIdempotency(req, reply, "POST /payslip-publications", async () => {
      const body = zPublish.parse(req.body ?? {});
      const run = (await ctx.q("SELECT id, title, period, status, run_hash FROM payroll_runs WHERE id = $1 AND legal_entity_id = $2", [body.run_id, e.id]))[0];
      if (!run) throw new DomainError("NOT_FOUND");
      if (run.status !== "locked") throw new DomainError("CONFLICT", "Chỉ phát phiếu cho bảng lương đã khoá");
      if (run.run_hash !== body.expected_run_hash) throw new DomainError("APPROVAL_STALE", "Phiên bản bảng lương khác phiên bản bạn xem");
      const vis = await ctx.visibleEmploymentIds();
      let calcs = await ctx.q<{ id: string; employment_id: string; employee_code: string; output_hash: string }>("SELECT id, employment_id, employee_code, output_hash FROM payroll_calculations WHERE run_id = $1 ORDER BY employee_code", [run.id]);
      if (body.employment_ids) calcs = calcs.filter((c) => body.employment_ids!.includes(c.employment_id));
      if (vis) calcs = calcs.filter((c) => vis.includes(c.employment_id));
      const existing = await ctx.q<{ id: string; employment_id: string }>("SELECT id, employment_id FROM payslips WHERE run_id = $1 AND status <> 'superseded'", [run.id]);
      const todo = calcs.filter((c) => !existing.some((x) => x.employment_id === c.employment_id));
      const pubId = newId("pub");
      const now = ctx.nowIso();
      const notified = await ctx.tx(async (q) => {
        if (todo.length) await q.query("INSERT INTO payslip_publications (id, tenant_id, legal_entity_id, run_id, run_hash, kind, payslip_count, published_by, published_at) VALUES ($1,$2,$3,$4,$5,'initial',$6,$7,$8)", [pubId, ctx.tenant.id, e.id, run.id, run.run_hash, todo.length, ctx.user.id, now]);
        for (const c of todo) {
          const base = `ps_${run.id}_${c.employee_code.toLowerCase()}`;
          const taken = (await q.query("SELECT 1 FROM payslips WHERE id = $1", [base])).rows.length > 0;
          await q.query("INSERT INTO payslips (id, tenant_id, run_id, calculation_id, employment_id, period, version, status, calc_hash, published_at, first_viewed_at, superseded_by, created_at, publication_id) VALUES ($1,$2,$3,$4,$5,$6,1,'published',$7,$8,NULL,NULL,$8,$9)", [taken ? newId("ps") : base, ctx.tenant.id, run.id, c.id, c.employment_id, run.period, c.output_hash, now, pubId]);
        }
        const n = await notifyEmployee(ctx, q, todo.map((c) => c.employment_id), { kind: "payslip_published", title: `Đã có phiếu lương ${periodLabel(run.period)}`, body: "Mở mục Phiếu lương để xem chi tiết.", link: "/payslips" });
        if (todo.length) {
          await ctx.audit(q, { action: "payslip.published", object_type: "payroll_run", object_id: run.id, summary: `Phát ${todo.length} phiếu lương ${run.title}` });
          await ctx.outbox(q, { aggregate_type: "payroll_run", aggregate_id: run.id, type: "PayslipPublished", payload: { publication_id: pubId, run_id: run.id, count: todo.length } });
        }
        return n;
      });
      return { status: 201, body: { data: { publication_id: todo.length ? pubId : null, published: todo.length, skipped: calcs.length - todo.length, notified, notice: "Thông báo chỉ báo có phiếu, không chứa số tiền" }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true });
  });

  /** Phiên bản phiếu mới theo điều chỉnh đã duyệt (giữ phiên bản cũ để kiểm tra; thông báo riêng không có số tiền). */
  app.post("/api/v1/payslips/:id/revisions", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payslip.publish");
    ctx.requireEntity();
    return withIdempotency(req, reply, "POST /payslips/:id/revisions", async () => {
      const { id } = req.params as { id: string };
      const body = zRevision.parse(req.body ?? {});
      const { slip } = await loadSlipFor(ctx, id);
      if (slip.status === "superseded") throw new DomainError("CONFLICT", "Phiếu đã có phiên bản mới hơn");
      if (slip.status === "draft") throw new DomainError("CONFLICT", "Phiếu chưa phát");
      assertVersion(slip.version, body.expected_version, "Phiếu lương");
      const Q = viaCtx(ctx);
      const adj = await assertAdjustmentFor(Q, await loadAdjustment(Q, body.adjustment_id), { employment_id: slip.employment_id, run_id: slip.run_id, calculation_id: slip.calculation_id });
      if (!["approved", "linked_run"].includes(adj.status)) throw new DomainError("CONFLICT", "Điều chỉnh chưa được duyệt; chưa phát phiên bản mới");
      if (slip.adjustment_id === adj.id) throw new DomainError("CONFLICT", "Phiếu đã phản ánh điều chỉnh này");
      const newSlipId = newId("ps");
      const pubId = newId("pub");
      const now = ctx.nowIso();
      const delta = dstr(dsum([slip.delta_net ?? "0", adj.delta_net]));
      const run = (await ctx.q("SELECT run_hash, period FROM payroll_runs WHERE id = $1", [slip.run_id]))[0];
      await ctx.tx(async (q) => {
        assertTransition("payslip", slip.status, "superseded");
        const up = await q.query("UPDATE payslips SET status = 'superseded', superseded_by = $2 WHERE id = $1 AND status = $3 AND version = $4 RETURNING id", [slip.id, newSlipId, slip.status, slip.version]);
        if (!up.rows.length) throw new DomainError("VERSION_CONFLICT", "Phiếu vừa thay đổi", { currentVersion: slip.version + 1 });
        await q.query("INSERT INTO payslip_publications (id, tenant_id, legal_entity_id, run_id, run_hash, kind, payslip_count, published_by, published_at) VALUES ($1,$2,$3,$4,$5,'revision',1,$6,$7)", [pubId, ctx.tenant.id, ctx.entity!.id, slip.run_id, run.run_hash, ctx.user.id, now]);
        await q.query("INSERT INTO payslips (id, tenant_id, run_id, calculation_id, employment_id, period, version, status, calc_hash, published_at, first_viewed_at, superseded_by, created_at, publication_id, adjustment_id, previous_version_id, revision_reason, delta_net) VALUES ($1,$2,$3,$4,$5,$6,$7,'published',$8,$9,NULL,NULL,$9,$10,$11,$12,$13,$14)",
          [newSlipId, ctx.tenant.id, slip.run_id, slip.calculation_id, slip.employment_id, slip.period, slip.version + 1, `rev:${hashPayload({ prev: slip.calc_hash, adjustment: adj.id, delta: adj.delta_net }).slice(0, 40)}`, now, pubId, adj.id, slip.id, body.reason, delta]);
        await q.query("UPDATE payroll_tickets SET updated_at = $3 WHERE payslip_id = $1 AND adjustment_id = $2", [slip.id, adj.id, now]);
        await notifyEmployee(ctx, q, [slip.employment_id], { kind: "payslip_revised", title: `Phiếu lương ${periodLabel(slip.period)} có phiên bản điều chỉnh`, body: "Phiên bản trước vẫn được lưu để đối chiếu. Mở mục Phiếu lương để xem.", link: "/payslips" });
        await ctx.audit(q, { action: "payslip.revised", object_type: "payslip", object_id: newSlipId, summary: `Phát phiên bản ${slip.version + 1} theo điều chỉnh ${adj.id}; giữ phiên bản ${slip.version}`, reason: body.reason });
        await ctx.outbox(q, { aggregate_type: "payslip", aggregate_id: newSlipId, aggregate_version: slip.version + 1, type: "PayslipPublished", payload: { payslip_id: newSlipId, previous_id: slip.id, adjustment_id: adj.id, kind: "revision" } });
      });
      return { status: 201, body: { data: { id: newSlipId, version: slip.version + 1, previous_id: slip.id, status: "published", adjustment_id: adj.id }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true });
  });

  /** Danh sách khiếu nại: C&B (ticket.handle) theo pháp nhân; nhân viên chỉ của mình. */
  app.get("/api/v1/payroll-tickets", async (req, reply) => {
    const ctx = req.ctx;
    const e = ctx.requireEntity();
    const handler = ctx.has("ticket.handle");
    if (!handler && !ctx.has("self.portal")) throw new DomainError("SCOPE_DENIED");
    const qp = z.object({ status: z.string().max(40).optional(), payslip_id: z.string().max(160).optional() }).parse(req.query ?? {});
    const params: unknown[] = [e.id];
    let where = "em.legal_entity_id = $1";
    if (!handler) {
      if (!ctx.scope.employment_id) return sendOk(reply, [], ctx.meta());
      params.push(ctx.scope.employment_id);
      where += ` AND t.employment_id = $${params.length}`;
    } else where += await ctx.empFilter("t.employment_id", params);
    if (qp.status) {
      params.push(qp.status);
      where += ` AND t.status = $${params.length}`;
    }
    if (qp.payslip_id) {
      params.push(qp.payslip_id);
      where += ` AND t.payslip_id = $${params.length}`;
    }
    const rows = await ctx.q(`SELECT t.id, t.employment_id, t.payslip_id, t.line_code, t.subject, t.body, t.status, t.assigned_to, t.resolution, t.adjustment_id, t.created_at, t.updated_at, t.version, t.injection_flags, t.due_at, em.employee_code, p.full_name, ps.period, ps.run_id, ps.version AS payslip_version
      FROM payroll_tickets t JOIN employments em ON em.id = t.employment_id JOIN persons p ON p.id = em.person_id LEFT JOIN payslips ps ON ps.id = t.payslip_id WHERE ${where} ORDER BY CASE WHEN t.status IN ('resolved','closed') THEN 1 ELSE 0 END, t.created_at DESC LIMIT 200`, params);
    const msgs = rows.length ? await ctx.q("SELECT id, ticket_id, author_id, author_kind, body, status_after, injection_flags, created_at FROM ticket_messages WHERE ticket_id = ANY($1) ORDER BY created_at", [rows.map((r) => r.id)]) : [];
    const adjs = handler && rows.length ? await ctx.q("SELECT id, original_run_id, employment_id, reason, delta_net, status FROM payroll_adjustments WHERE employment_id = ANY($1) AND status <> 'rejected'", [rows.map((r) => r.employment_id)]) : [];
    const names = await userNames(ctx, [...rows.map((r) => r.assigned_to), ...msgs.map((m) => m.author_id)]);
    const canComp = ctx.canSeeField("comp");
    return sendOk(reply, rows.map((t) => ({
      id: t.id, employment_id: t.employment_id, employee_code: t.employee_code, full_name: t.full_name, payslip_id: t.payslip_id, payslip_version: t.payslip_version === null ? null : Number(t.payslip_version), period: t.period, line_code: t.line_code, subject: t.subject, body: t.body, status: t.status, assigned_to: nameOf(names, t.assigned_to), resolution: t.resolution, adjustment_id: t.adjustment_id, created_at: iso(t.created_at), updated_at: iso(t.updated_at), due_at: iso(t.due_at), version: Number(t.version),
      own: t.employment_id === ctx.scope.employment_id,
      injection_flagged: Array.isArray(t.injection_flags) && t.injection_flags.length > 0,
      messages: msgs.filter((m) => m.ticket_id === t.id).map((m) => ({ id: m.id, author: m.author_kind === "employee" ? "Nhân viên" : nameOf(names, m.author_id), author_kind: m.author_kind, body: m.body, status_after: m.status_after, injection_flagged: Array.isArray(m.injection_flags) && m.injection_flags.length > 0, created_at: iso(m.created_at) })),
      candidate_adjustments: adjs.filter((a) => a.employment_id === t.employment_id && a.original_run_id === t.run_id).map((a) => ({ id: a.id, reason: a.reason, status: a.status, delta_net: canComp ? money(a.delta_net) : null }))
    })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Nhân viên mở khiếu nại theo dòng tính trên phiếu của mình. Nội dung chỉ là dữ liệu (gắn cờ nếu có dấu hiệu chèn chỉ dẫn). */
  app.post("/api/v1/payroll-tickets", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("self.portal");
    ctx.requireEntity();
    return withIdempotency(req, reply, "POST /payroll-tickets", async () => {
      const body = zTicket.parse(req.body ?? {});
      const { slip, own } = await loadSlipFor(ctx, body.payslip_id);
      if (!own) throw new DomainError("NOT_FOUND");
      if (slip.status === "draft" || slip.status === "superseded") throw new DomainError("CONFLICT", "Chỉ mở khiếu nại trên phiên bản phiếu hiện hành");
      const codes = (await ctx.q<{ code: string }>("SELECT DISTINCT code FROM payroll_calc_lines WHERE calculation_id = $1", [slip.calculation_id])).map((r) => r.code);
      if (body.line_code !== "OTHER" && !codes.includes(body.line_code)) throw new DomainError("VALIDATION_FAILED", "Dòng tính không có trên phiếu", { fieldErrors: { line_code: "Chọn một dòng trên phiếu hoặc OTHER" } });
      const flags = detectPromptInjection(`${body.subject}\n${body.body}`);
      const id = newId("tkt");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO payroll_tickets (id, tenant_id, employment_id, payslip_id, line_code, subject, body, status, assigned_to, resolution, adjustment_id, created_by, created_at, updated_at, version, injection_flags, due_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'open',NULL,NULL,NULL,$8,$9,$9,1,$10,$11)",
          [id, ctx.tenant.id, slip.employment_id, slip.id, body.line_code, body.subject, body.body, ctx.user.id, now, JSON.stringify(flags), new Date(ctx.now().getTime() + 3 * 86_400_000).toISOString()]);
        await q.query("INSERT INTO ticket_messages (id, tenant_id, ticket_id, author_id, author_kind, body, status_after, injection_flags, created_at) VALUES ($1,$2,$3,$4,'employee',$5,'open',$6,$7)", [newId("tm"), ctx.tenant.id, id, ctx.user.id, body.body, JSON.stringify(flags), now]);
        const cb = (await q.query<{ user_id: string }>("SELECT user_id FROM memberships WHERE 'cb_maker' = ANY(roles) AND status = 'active'")).rows;
        for (const u of cb) await q.query("INSERT INTO notifications (id, tenant_id, user_id, kind, title, body, link, read_at, created_at) VALUES ($1,$2,$3,'payroll_ticket','Có khiếu nại phiếu lương mới',NULL,'/payslips',NULL,$4)", [newId("ntf"), ctx.tenant.id, u.user_id, now]);
        await ctx.audit(q, { action: "payroll_ticket.created", object_type: "payroll_ticket", object_id: id, summary: `Khiếu nại phiếu ${slip.period} dòng ${body.line_code}` });
      });
      return { status: 201, body: { data: { id, status: "open", injection_flagged: flags.length > 0 }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true });
  });

  /** Chuyển trạng thái khiếu nại theo máy trạng thái ticket. Nhân viên: mở lại/đóng sau khi đã xử lý; C&B: tiếp nhận, chờ bổ sung, đã xử lý. */
  app.post("/api/v1/payroll-tickets/:id/transition", async (req, reply) =>
    withIdempotency(req, reply, "POST /payroll-tickets/:id/transition", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = zTransition.parse(req.body ?? {});
      const { t, own, handler } = await ticketAccess(ctx, id);
      const employeeAllowed = own && (body.to === "reopened" || body.to === "closed");
      if (!handler && !employeeAllowed) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền chuyển khiếu nại sang trạng thái này");
      if (own && !handler && !["reopened", "closed"].includes(body.to)) throw new DomainError("SCOPE_DENIED");
      assertVersion(t.version, body.expected_version, "Khiếu nại");
      assertTransition("ticket", t.status, body.to);
      if (body.to === "resolved" && (body.resolution ?? "").length < 5) throw new DomainError("VALIDATION_FAILED", "Kết luận xử lý cần nội dung (tối thiểu 5 ký tự)", { fieldErrors: { resolution: "Bắt buộc" } });
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        const r = await q.query("UPDATE payroll_tickets SET status = $2, resolution = COALESCE($3, resolution), assigned_to = CASE WHEN $4::text IS NOT NULL AND assigned_to IS NULL THEN $4 ELSE assigned_to END, updated_at = $5, version = version + 1 WHERE id = $1 AND version = $6 RETURNING id",
          [id, body.to, body.to === "resolved" ? body.resolution : null, handler && !own ? ctx.user.id : null, now, t.version]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Khiếu nại vừa thay đổi", { currentVersion: t.version + 1 });
        const text = body.message || (body.to === "resolved" ? body.resolution! : body.to === "in_progress" ? "C&B đã tiếp nhận và đang đối chiếu" : body.to === "waiting_employee" ? "C&B cần nhân viên bổ sung thông tin" : body.to === "reopened" ? "Nhân viên mở lại khiếu nại" : "Đã đóng khiếu nại");
        const flags = detectPromptInjection(text);
        await q.query("INSERT INTO ticket_messages (id, tenant_id, ticket_id, author_id, author_kind, body, status_after, injection_flags, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [newId("tm"), ctx.tenant.id, id, ctx.user.id, own && !handler ? "employee" : "cb", text, body.to, JSON.stringify(flags), now]);
        if (!own && ["resolved", "waiting_employee"].includes(body.to)) await notifyEmployee(ctx, q, [t.employment_id], { kind: "payroll_ticket", title: body.to === "resolved" ? "Khiếu nại phiếu lương đã có kết quả" : "C&B cần bạn bổ sung thông tin khiếu nại", body: "Mở mục Phiếu lương để xem.", link: "/payslips" });
        await ctx.audit(q, { action: "payroll_ticket.transition", object_type: "payroll_ticket", object_id: id, summary: `Khiếu nại ${t.status} → ${body.to}` });
      });
      return { status: 200, body: { data: { id, status: body.to, version: t.version + 1 }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true })
  );

  /** Trao đổi trong khiếu nại (append). Nhân viên trả lời khi đang chờ bổ sung → quay lại "đang xử lý". */
  app.post("/api/v1/payroll-tickets/:id/messages", async (req, reply) =>
    withIdempotency(req, reply, "POST /payroll-tickets/:id/messages", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = zMessage.parse(req.body ?? {});
      const { t, own, handler } = await ticketAccess(ctx, id);
      assertVersion(t.version, body.expected_version, "Khiếu nại");
      if (t.status === "closed") throw new DomainError("CONFLICT", "Khiếu nại đã đóng");
      const next = own && !handler && t.status === "waiting_employee" ? "in_progress" : t.status;
      if (next !== t.status) assertTransition("ticket", t.status, next);
      const flags = detectPromptInjection(body.body);
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        const r = await q.query("UPDATE payroll_tickets SET status = $2, updated_at = $3, version = version + 1 WHERE id = $1 AND version = $4 RETURNING id", [id, next, now, t.version]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Khiếu nại vừa thay đổi", { currentVersion: t.version + 1 });
        await q.query("INSERT INTO ticket_messages (id, tenant_id, ticket_id, author_id, author_kind, body, status_after, injection_flags, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [newId("tm"), ctx.tenant.id, id, ctx.user.id, own && !handler ? "employee" : "cb", body.body, next, JSON.stringify(flags), now]);
        await ctx.audit(q, { action: "payroll_ticket.message", object_type: "payroll_ticket", object_id: id, summary: "Thêm trao đổi khiếu nại" });
      });
      return { status: 201, body: { data: { id, status: next, version: t.version + 1, injection_flagged: flags.length > 0 }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true })
  );

  /** C&B liên kết điều chỉnh (delta có tham chiếu kỳ gốc, không nhân đôi full gross) vào khiếu nại (T070). */
  app.post("/api/v1/payroll-tickets/:id/link-adjustment", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ticket.handle");
    ctx.requireEntity();
    return withIdempotency(req, reply, "POST /payroll-tickets/:id/link-adjustment", async () => {
      const { id } = req.params as { id: string };
      const body = zLink.parse(req.body ?? {});
      const { t } = await ticketAccess(ctx, id);
      assertVersion(t.version, body.expected_version, "Khiếu nại");
      if (t.status === "closed") throw new DomainError("CONFLICT", "Khiếu nại đã đóng");
      if (!t.run_id) throw new DomainError("VALIDATION_FAILED", "Khiếu nại không gắn phiếu lương");
      const Q = viaCtx(ctx);
      const adj = await assertAdjustmentFor(Q, await loadAdjustment(Q, body.adjustment_id), { employment_id: t.employment_id, run_id: t.run_id, calculation_id: t.calculation_id });
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        const r = await q.query("UPDATE payroll_tickets SET adjustment_id = $2, updated_at = $3, version = version + 1 WHERE id = $1 AND version = $4 RETURNING id", [id, adj.id, now, t.version]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Khiếu nại vừa thay đổi", { currentVersion: t.version + 1 });
        await q.query("INSERT INTO ticket_messages (id, tenant_id, ticket_id, author_id, author_kind, body, status_after, injection_flags, created_at) VALUES ($1,$2,$3,$4,'cb',$5,$6,'[]'::jsonb,$7)", [newId("tm"), ctx.tenant.id, id, ctx.user.id, `Đã liên kết điều chỉnh ${adj.id} (trạng thái ${adj.status}); theo dõi tới khi chi trả/phiếu điều chỉnh hoàn tất`, t.status, now]);
        await ctx.audit(q, { action: "payroll_ticket.adjustment_linked", object_type: "payroll_ticket", object_id: id, summary: `Liên kết điều chỉnh ${adj.id} tham chiếu kỳ gốc ${adj.original_run_id}` });
      });
      return { status: 200, body: { data: { id, adjustment_id: adj.id, adjustment_status: adj.status, version: t.version + 1 }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true });
  });
}
