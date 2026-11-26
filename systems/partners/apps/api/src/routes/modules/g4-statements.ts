/**
 * G4 · Kỳ đối soát (M21) và bảng kê hoa hồng (M22).
 *  GET  /api/v1/periods, /periods/:code       bảng kiểm Earn − Reverse, biến động bucket, Reserved, batch nháp, ngoại lệ nguồn, sự kiện muộn
 *  POST /api/v1/periods                       mở kỳ mới (open) để nhận sự kiện muộn của kỳ đã chốt
 *  POST /api/v1/periods/:code/close           chốt kỳ (open → closing → finalized); sau đó sự kiện muộn ghi kỳ mở + period_of_origin (AC28)
 *  POST /api/v1/statements                    StatementCreate → Draft snapshot + content_hash; một entry chỉ vào một bảng kê gốc
 *  GET  /api/v1/statements, /statements/:id   danh sách, chi tiết (từng khoản, nguồn, phản hồi, lệnh chi liên quan)
 *  POST /api/v1/statements/:id/issue          phát hành bản nháp còn khớp sổ (expected_hash)
 *  POST /api/v1/statements/:id/reopen         revision mới (bản cũ superseded) + markStale approval payout_batch liên quan
 *  POST /api/v1/statements/:id/finalize       chốt bảng kê đối tác đã xác nhận → StatementFinalized
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zExpectedVersion, zIsoTime, zPeriod, zReason } from "@taki/contracts";
import { assertTransition, newId } from "@taki/domain";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { sendOk } from "../../http";
import { auditDenied, canSeePartner, requirePartner, visiblePartnerIds } from "../../lib/access";
import { markStale } from "../../lib/approvals";
import { nextCode } from "../../lib/codes";
import { assertVersion, membersLite } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import { notify } from "../../lib/notify";
import { verifyProjection } from "../../lib/ledger";
import { buildStatement, dateOf, isoOf, periodChecklist, periodRow, scopeSql, statementCandidates, statementView, type PeriodChecklist } from "../../lib/g4-calc";

const zPeriodCreate = z.strictObject({ code: zPeriod, cut_off: zIsoTime.optional(), reason: z.string().trim().max(500).optional() });
const zPeriodClose = z.strictObject({ expected_version: zExpectedVersion, reason: zReason, acknowledge_warnings: z.boolean().optional() });
const zStatementCreate = z.strictObject({ partner_id: z.string().trim().min(1).max(80), period_id: z.string().trim().min(1).max(80), cut_off: zIsoTime });
const zHash = z.string().trim().min(1).max(100);
const zIssue = z.strictObject({ expected_hash: zHash });
const zReopen = z.strictObject({ expected_hash: zHash, reason: zReason, cut_off: zIsoTime.optional() });
const zStatementList = z.object({ partner_id: z.string().trim().min(1).max(80).optional(), period: zPeriod.optional(), state: z.enum(["draft", "issued", "disputed", "accepted", "finalized", "superseded"]).optional(), include_superseded: z.enum(["0", "1"]).optional() });

const big = (v: unknown): bigint => (v === null || v === undefined ? 0n : BigInt(String(v)));
const vnIso = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+07:00`).toISOString();
function monthBounds(code: string) {
  const [y, m] = code.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { starts_on: `${code}-01`, ends_on: `${code}-${String(last).padStart(2, "0")}` };
}
export function nextMonth(code: string): string {
  const [y, m] = code.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

/** Điều kiện chốt kỳ: chặn cứng (chưa tới cut-off, chưa có kỳ mở kế tiếp, bảng kiểm lệch) và cảnh báo cần xác nhận đã xem. */
export function closeReadiness(c: PeriodChecklist, nowIso: string) {
  const blockers: { code: string; label: string }[] = [];
  const warnings: { code: string; label: string }[] = [];
  if (c.period.state !== "open") blockers.push({ code: "not_open", label: `Kỳ ${c.period.code} không ở trạng thái đang mở` });
  if (Date.parse(nowIso) < Date.parse(c.period.cut_off)) blockers.push({ code: "before_cut_off", label: `Chưa tới cut-off của kỳ (${c.period.cut_off})` });
  if (!c.next_period || c.next_period.state === "finalized") blockers.push({ code: "no_next_period", label: "Cần mở kỳ kế tiếp trước khi chốt để sự kiện muộn ghi vào kỳ mở kèm kỳ gốc" });
  for (const ch of c.checks) if (!ch.ok) blockers.push({ code: `check:${ch.key}`, label: `${ch.label}: ${ch.note ?? "không khớp"}` });
  if (c.source_exceptions.length) warnings.push({ code: "source_exceptions", label: `${c.source_exceptions.length} dòng ngoại lệ nguồn chưa vào Earn (${[...new Set(c.source_exceptions.map((x) => x.order_id))].join(", ")})` });
  if (c.open_exceptions.length) warnings.push({ code: "open_exceptions", label: `${c.open_exceptions.length} ngoại lệ hoa hồng đang mở` });
  if (c.inbox_pending.length) warnings.push({ code: "inbox_pending", label: `${c.inbox_pending.length} sự kiện nguồn chưa xử lý xong (chờ sự kiện trước hoặc thiếu dữ liệu)` });
  const open = c.statements.filter((s) => !["finalized", "superseded", "accepted"].includes(s.state));
  if (open.length) warnings.push({ code: "statements_open", label: `${open.length} bảng kê chưa được xác nhận hoặc chốt (${open.map((s) => s.code).join(", ")})` });
  if (c.draft_batches.length) warnings.push({ code: "draft_batches", label: `${c.draft_batches.length} đợt chi nháp chưa xử lý (${c.draft_batches.map((b) => b.code).join(", ")})` });
  return { allowed: blockers.length === 0, blockers, warnings };
}

/** Bảng kê trong phạm vi người xem (nhân viên: theo phạm vi đối tác; cổng: chỉ của mình). Ngoài phạm vi → 404 + audit với phiên cổng. */
export async function loadStatement(ctx: Ctx, idOrCode: string): Promise<Record<string, any>> {
  const s = (await ctx.q("SELECT s.*, s.opening_minor::text opening_t, s.earned_minor::text earned_t, s.reversed_minor::text reversed_t, s.released_minor::text released_t, s.reserved_minor::text reserved_t, s.settled_minor::text settled_t, s.holding_minor::text holding_t, s.available_minor::text available_t, s.paid_minor::text paid_t, s.recoverable_minor::text recoverable_t, p.code AS partner_code, p.name AS partner_name FROM statements s JOIN partners p ON p.id = s.partner_id WHERE s.id = $1 OR s.code = $1", [idOrCode]))[0];
  const own = s && (ctx.actorKind === "partner" ? s.partner_id === ctx.partner?.id : await canSeePartner(ctx, s.partner_id));
  if (!s || !own) {
    if (ctx.actorKind === "partner") await auditDenied(ctx, "statement", idOrCode, "Đối tác truy cập bảng kê không thuộc mình");
    throw new DomainError("NOT_FOUND");
  }
  return s;
}

export const STATEMENT_LABEL: Record<string, string> = { draft: "Bản nháp", issued: "Đã phát hành, chờ phản hồi", disputed: "Có khiếu nại", accepted: "Đối tác xác nhận", finalized: "Đã chốt", superseded: "Đã thay bằng bản mới" };

/** Chi tiết bảng kê dùng chung cho nhân viên và cổng (cổng: bỏ người lập, lệnh chi nội bộ, khoá nguồn nội bộ). */
export async function statementDetail(ctx: Ctx, s: Record<string, any>, opts: { portal: boolean }) {
  const r = await ctx.tx(async (q) => {
    const view = await statementView(q, s);
    const candidates = s.state === "superseded" ? [] : await statementCandidates(q, s.partner_id, s.period_code, isoOf(s.cut_off)!, s.id);
    const refs: string[] = s.ledger_refs ?? [];
    const fresh = candidates.filter((c) => !refs.includes(c.code));
    const responses = (await q.query("SELECT decision, content_hash, evidence_refs, actor_id, online, responded_at FROM statement_responses WHERE statement_id = $1 ORDER BY responded_at", [s.id])).rows;
    const supersedes = s.supersedes_id ? (await q.query("SELECT id, code, revision, state FROM statements WHERE id = $1", [s.supersedes_id])).rows[0] ?? null : null;
    const supersededBy = (await q.query("SELECT id, code, revision, state FROM statements WHERE supersedes_id = $1 ORDER BY revision DESC LIMIT 1", [s.id])).rows[0] ?? null;
    const period = await periodRow(q, s.period_code);
    const payouts = opts.portal ? [] : (await q.query("SELECT pl.id, pl.status, pl.gross_minor::text gross_minor, pb.id AS batch_id, pb.code AS batch_code, pb.state AS batch_state FROM payout_lines pl JOIN payout_batches pb ON pb.id = pl.batch_id WHERE pl.statement_id = $1 ORDER BY pb.code", [s.id])).rows;
    const approvals = opts.portal || !payouts.length ? [] : (await q.query("SELECT code, object_id, state, decision_reason FROM approvals WHERE object_type = 'payout_batch' AND object_id = ANY($1) ORDER BY created_at", [[...new Set(payouts.map((p: any) => p.batch_id))]])).rows;
    return { view, fresh, responses, supersedes, supersededBy, period, payouts, approvals };
  });
  const people = opts.portal ? new Map() : await membersLite(ctx, [s.prepared_by, ...r.responses.map((x: any) => x.actor_id)]);
  const canPrepare = !opts.portal && ctx.has("statement.prepare");
  const snap = (s.snapshot ?? {}) as Record<string, any>;
  const issueReason = s.state !== "draft" ? "Chỉ phát hành bản nháp" : !canPrepare ? "Cần quyền lập bảng kê" : r.fresh.length ? `Có ${r.fresh.length} bút toán mới sau khi lập nháp: mở lại để lập revision mới` : null;
  const entries = opts.portal ? r.view.entries.map(({ source_key: _k, actor_id: _a, ...e }) => e) : r.view.entries;
  return {
    id: s.id as string,
    code: s.code as string,
    root_code: (snap.root_code as string | undefined) ?? (s.code as string),
    partner: { id: s.partner_id as string, code: s.partner_code as string, name: s.partner_name as string },
    period_code: s.period_code as string,
    period: r.period ? { code: r.period.code, state: r.period.state, cut_off: r.period.cut_off, timezone: r.period.timezone } : null,
    revision: Number(s.revision),
    state: s.state as string,
    state_label: STATEMENT_LABEL[s.state] ?? s.state,
    cut_off: isoOf(s.cut_off),
    content_hash: s.content_hash as string,
    created_at: isoOf(s.created_at),
    issued_at: isoOf(s.issued_at),
    responded_at: isoOf(s.responded_at),
    response: s.response ?? null,
    finalized_at: isoOf(s.finalized_at),
    version: Number(s.version),
    prepared_by: opts.portal ? null : people.get(s.prepared_by) ?? { id: s.prepared_by, display_name: s.prepared_by },
    supersedes: r.supersedes ? { id: r.supersedes.id, code: r.supersedes.code, revision: Number(r.supersedes.revision), state: r.supersedes.state } : null,
    superseded_by: r.supersededBy ? { id: r.supersededBy.id, code: r.supersededBy.code, revision: Number(r.supersededBy.revision), state: r.supersededBy.state } : null,
    supplement_of: r.view.supplement_of,
    totals: r.view.totals,
    opening: r.view.opening,
    movement: r.view.movement,
    closing: r.view.closing,
    by_order: r.view.by_order,
    entries,
    entry_count: r.view.entries.length,
    pending_items: r.view.pending_items,
    responses: r.responses.map((x: any) => ({ decision: x.decision, content_hash: x.content_hash, evidence_refs: x.evidence_refs ?? [], online: Boolean(x.online), responded_at: isoOf(x.responded_at), actor: opts.portal ? null : people.get(x.actor_id)?.display_name ?? x.actor_id })),
    stale: { new_entries: r.fresh.length, codes: r.fresh.map((f) => f.code) },
    payouts: r.payouts.map((p: any) => ({ id: p.id, status: p.status, gross_minor: p.gross_minor, batch_code: p.batch_code, batch_state: p.batch_state, approvals: r.approvals.filter((a: any) => a.object_id === p.batch_id).map((a: any) => ({ code: a.code, state: a.state, reason: a.decision_reason })) })),
    actions: {
      issue: { allowed: issueReason === null, reason: issueReason },
      reopen: { allowed: canPrepare && s.state !== "superseded", reason: s.state === "superseded" ? "Bản này đã được thay bằng revision mới" : !canPrepare ? "Cần quyền lập bảng kê" : null },
      finalize: { allowed: canPrepare && s.state === "accepted", reason: s.state !== "accepted" ? "Chỉ chốt bảng kê đã được đối tác xác nhận" : !canPrepare ? "Cần quyền lập bảng kê" : null },
      respond: { allowed: opts.portal && s.state === "issued", reason: s.state === "draft" ? "Bảng kê chưa phát hành để xác nhận. Khi phát hành, quyết định gắn đúng phiên bản." : s.state !== "issued" ? `Bảng kê ở trạng thái ${STATEMENT_LABEL[s.state] ?? s.state}` : null }
    }
  };
}

export async function registerStatements(app: FastifyInstance, _deps: ServerDeps) {
  // ------------------------------------------------------------ Kỳ đối soát

  app.get("/api/v1/periods", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("period.manage", "statement.read", "ledger.read");
    const visible = await visiblePartnerIds(ctx);
    const periods = await ctx.q("SELECT id, code, starts_on, ends_on, timezone, cut_off, state, finalized_at, finalized_by, version FROM periods ORDER BY code DESC");
    const params: unknown[] = [];
    const scope = scopeSql("e.partner_id", visible, params);
    const sums = await ctx.q<Record<string, any>>(`SELECT e.period_code, count(*)::int n, COALESCE(sum(CASE WHEN e.type = 'Earn' THEN e.amount_minor END), 0)::text earn, COALESCE(sum(CASE WHEN e.type = 'Reverse' THEN e.amount_minor END), 0)::text reverse, COALESCE(sum(CASE WHEN e.type = 'Recover' THEN e.amount_minor END), 0)::text recover, count(*) FILTER (WHERE e.period_of_origin IS NOT NULL)::int late, count(DISTINCT e.partner_id) FILTER (WHERE e.type = 'Earn')::int earners FROM commission_entries e WHERE ${scope} GROUP BY e.period_code`, params);
    const p2: unknown[] = [];
    const st = await ctx.q<{ period_code: string; state: string; n: number }>(`SELECT s.period_code, s.state, count(*)::int n FROM statements s WHERE ${scopeSql("s.partner_id", visible, p2)} GROUP BY s.period_code, s.state`, p2);
    const ex = await ctx.q<{ period_code: string; n: number }>("SELECT ol.period_code, count(*)::int n FROM commission_exceptions x JOIN order_lines ol ON ol.id = x.order_line_id WHERE x.state = 'open' GROUP BY ol.period_code");
    const people = await membersLite(ctx, periods.map((p: any) => p.finalized_by));
    const items = periods.map((p: any) => {
      const s = sums.find((x) => x.period_code === p.code);
      const earn = big(s?.earn);
      const reverse = big(s?.reverse);
      const recover = big(s?.recover);
      return {
        id: p.id,
        code: p.code,
        starts_on: dateOf(p.starts_on),
        ends_on: dateOf(p.ends_on),
        timezone: p.timezone,
        cut_off: isoOf(p.cut_off),
        state: p.state,
        finalized_at: isoOf(p.finalized_at),
        finalized_by: p.finalized_by ? people.get(p.finalized_by)?.display_name ?? p.finalized_by : null,
        version: Number(p.version),
        entries: s ? Number(s.n) : 0,
        earners: s ? Number(s.earners) : 0,
        earn_minor: earn.toString(),
        reverse_minor: reverse.toString(),
        recover_minor: recover.toString(),
        net_minor: (earn - reverse - recover).toString(),
        late_entries: s ? Number(s.late) : 0,
        statements: Object.fromEntries(st.filter((x) => x.period_code === p.code).map((x) => [x.state, Number(x.n)])),
        open_exceptions: visible === "all" ? Number(ex.find((x) => x.period_code === p.code)?.n ?? 0) : null
      };
    });
    const max = periods.length ? String(periods[0].code) : null;
    return sendOk(reply, { items, next_code: max ? nextMonth(max) : null, can_manage: ctx.has("period.manage") }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.get("/api/v1/periods/:code", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("period.manage", "statement.read", "ledger.read");
    const { code } = req.params as { code: string };
    const visible = await visiblePartnerIds(ctx);
    const r = await ctx.tx(async (q) => {
      const c = await periodChecklist(q, code, visible);
      if (!c) return null;
      const v = await verifyProjection(q);
      const inScope = (pid: string) => visible === "all" || visible.includes(pid);
      return { c, projection: { ok: !v.mismatches.some((m) => inScope(m.partner_id)), mismatches: v.mismatches.filter((m) => inScope(m.partner_id)).length } };
    });
    if (!r) throw new DomainError("NOT_FOUND");
    const people = await membersLite(ctx, [r.c.period.finalized_by]);
    const readiness = closeReadiness(r.c, ctx.nowIso());
    if (visible !== "all") readiness.blockers.push({ code: "scope", label: "Chốt kỳ cần phạm vi toàn bộ đối tác" });
    return sendOk(
      reply,
      { ...r.c, period: { ...r.c.period, finalized_by_name: r.c.period.finalized_by ? people.get(r.c.period.finalized_by)?.display_name ?? r.c.period.finalized_by : null }, projection: r.projection, close: { ...readiness, allowed: readiness.blockers.length === 0 && ctx.has("period.manage") }, next_code: nextMonth(r.c.period.code), can_manage: ctx.has("period.manage") },
      ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", definition_version: "Earn − Reverse − Recover = Holding + Available + Reserved + Paid − Phải thu hồi" })
    );
  });

  app.post("/api/v1/periods", async (req, reply) =>
    withIdempotency(
      req,
      reply,
      "POST /periods",
      async () => {
        const ctx = req.ctx;
        ctx.require("period.manage");
        const body = zPeriodCreate.parse(req.body ?? {});
        if ((await ctx.q("SELECT 1 FROM periods WHERE code = $1", [body.code])).length) throw new DomainError("CONFLICT", `Kỳ ${body.code} đã tồn tại`);
        const maxFinal = (await ctx.q<{ m: string | null }>("SELECT max(code) m FROM periods WHERE state = 'finalized'"))[0]?.m ?? null;
        if (maxFinal && body.code <= maxFinal) throw new DomainError("VALIDATION_FAILED", `Không mở kỳ ${body.code} trước hoặc bằng kỳ đã chốt ${maxFinal}`, { fieldErrors: { code: "Chọn kỳ sau kỳ đã chốt gần nhất" } });
        const b = monthBounds(body.code);
        const cutOff = body.cut_off ?? vnIso(b.ends_on, "23:59");
        if (Date.parse(cutOff) < Date.parse(vnIso(b.starts_on, "00:00"))) throw new DomainError("VALIDATION_FAILED", "Cut-off phải sau ngày bắt đầu kỳ", { fieldErrors: { cut_off: "Cut-off trước ngày bắt đầu kỳ" } });
        const id = newId("per");
        await ctx.tx(async (q) => {
          await q.query("INSERT INTO periods (id, tenant_id, code, starts_on, ends_on, timezone, cut_off, state, version) VALUES ($1,$2,$3,$4,$5,'Asia/Ho_Chi_Minh',$6,'open',1)", [id, ctx.tenant.id, body.code, b.starts_on, b.ends_on, cutOff]);
          await ctx.audit(q, { action: "period.opened", object_type: "period", object_id: body.code, summary: `Mở kỳ đối soát ${body.code} (cut-off ${cutOff})`, reason: body.reason ?? null, after: { code: body.code, cut_off: cutOff } });
          await ctx.outbox(q, { aggregate_type: "period", aggregate_id: body.code, aggregate_version: 1, type: "PeriodOpened", payload: { id, code: body.code, version: 1 } });
        });
        ctx.emit({ to: "tenant", type: "statement.updated", data: { id } });
        return { status: 201, body: { data: { id, code: body.code, state: "open", starts_on: b.starts_on, ends_on: b.ends_on, timezone: "Asia/Ho_Chi_Minh", cut_off: cutOff, version: 1 }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
      },
      { required: true }
    )
  );

  app.post("/api/v1/periods/:code/close", async (req, reply) =>
    withIdempotency(
      req,
      reply,
      "POST /periods/:code/close",
      async () => {
        const ctx = req.ctx;
        ctx.require("period.manage");
        const { code } = req.params as { code: string };
        const body = zPeriodClose.parse(req.body ?? {});
        if ((await visiblePartnerIds(ctx)) !== "all") throw new DomainError("SCOPE_DENIED", "Chốt kỳ cần phạm vi toàn bộ đối tác");
        const c = await ctx.tx((q) => periodChecklist(q, code, "all"));
        if (!c) throw new DomainError("NOT_FOUND");
        assertVersion(c.period.version, body.expected_version, `Kỳ ${code}`);
        assertTransition("period", c.period.state, "closing");
        const ready = closeReadiness(c, ctx.nowIso());
        if (ready.blockers.length) throw new DomainError("GATE_FAILED", ready.blockers.map((x) => x.label).join("; "), { context: { blockers: ready.blockers } });
        if (ready.warnings.length && !body.acknowledge_warnings) throw new DomainError("GATE_FAILED", "Cần xác nhận đã xem các cảnh báo trước khi chốt kỳ", { context: { warnings: ready.warnings } });
        const at = ctx.nowIso();
        const version = await ctx.tx(async (q) => {
          const cur = (await q.query<{ state: string; version: number }>("SELECT state, version FROM periods WHERE id = $1 FOR UPDATE", [c.period.id])).rows[0];
          assertTransition("period", cur.state, "closing");
          assertTransition("period", "closing", "finalized");
          const u = await q.query<{ version: number }>("UPDATE periods SET state = 'finalized', finalized_at = $2, finalized_by = $3, version = version + 1 WHERE id = $1 AND version = $4 RETURNING version", [c.period.id, at, ctx.member.id, body.expected_version]);
          if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", `Kỳ ${code} đã thay đổi`, { currentVersion: Number(cur.version) });
          const v = Number(u.rows[0].version);
          await ctx.audit(q, { action: "period.finalized", object_type: "period", object_id: code, summary: `Chốt kỳ ${code}: Earn ${c.totals.earn}, Reverse ${c.totals.reverse}, ròng ${c.totals.net}`, reason: body.reason, before: { state: c.period.state, version: c.period.version }, after: { state: "finalized", version: v, warnings: ready.warnings.map((w) => w.code) } });
          await ctx.outbox(q, { aggregate_type: "period", aggregate_id: code, aggregate_version: v, type: "PeriodFinalized", payload: { id: c.period.id, code, version: v, net_minor: c.totals.net } });
          return v;
        });
        ctx.emit({ to: "tenant", type: "statement.updated", data: { id: c.period.id } });
        return { status: 200, body: { data: { id: c.period.id, code, state: "finalized", version, finalized_at: at, warnings: ready.warnings, next_period: c.next_period }, meta: ctx.meta({ as_of: at }) } };
      },
      { required: true }
    )
  );

  // ------------------------------------------------------------ Bảng kê

  app.get("/api/v1/statements", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("statement.read", "statement.prepare");
    const qy = zStatementList.parse(req.query ?? {});
    const visible = await visiblePartnerIds(ctx);
    const params: unknown[] = [];
    const where = [scopeSql("s.partner_id", visible, params)];
    if (qy.partner_id) {
      const p = await requirePartner(ctx, qy.partner_id);
      params.push(p.id);
      where.push(`s.partner_id = $${params.length}`);
    }
    if (qy.period) {
      params.push(qy.period);
      where.push(`s.period_code = $${params.length}`);
    }
    if (qy.state) {
      params.push(qy.state);
      where.push(`s.state = $${params.length}`);
    } else if (qy.include_superseded === "0") where.push("s.state <> 'superseded'");
    const rows = await ctx.q(`SELECT s.id, s.code, s.partner_id, p.code AS partner_code, p.name AS partner_name, s.period_code, s.revision, s.state, s.cut_off, s.ledger_refs, s.snapshot, s.content_hash, s.issued_at, s.responded_at, s.response, s.finalized_at, s.created_at, s.supersedes_id, s.opening_minor::text opening_minor, s.pending_items, (SELECT x.code FROM statements x WHERE x.id = s.supersedes_id) AS supersedes_code, (SELECT x.code FROM statements x WHERE x.supersedes_id = s.id ORDER BY x.revision DESC LIMIT 1) AS superseded_by_code FROM statements s JOIN partners p ON p.id = s.partner_id WHERE ${where.join(" AND ")} ORDER BY s.period_code DESC, s.code`, params);
    const items = await ctx.tx(async (q) => {
      const out = [];
      for (const s of rows as any[]) {
        const v = await statementView(q, s);
        out.push({ id: s.id, code: s.code, partner: { id: s.partner_id, code: s.partner_code, name: s.partner_name }, period_code: s.period_code, revision: Number(s.revision), state: s.state, state_label: STATEMENT_LABEL[s.state] ?? s.state, cut_off: isoOf(s.cut_off), content_hash: s.content_hash, issued_at: isoOf(s.issued_at), responded_at: isoOf(s.responded_at), response: s.response ?? null, finalized_at: isoOf(s.finalized_at), created_at: isoOf(s.created_at), supersedes_code: s.supersedes_code ?? null, superseded_by_code: s.superseded_by_code ?? null, supplement_of: v.supplement_of, entry_count: v.entries.length, totals: v.totals, closing: v.closing, pending_count: v.pending_items.length });
      }
      return out;
    });
    const counts: Record<string, number> = {};
    for (const i of items) counts[i.state] = (counts[i.state] ?? 0) + 1;
    return sendOk(reply, { items, counts, can_prepare: ctx.has("statement.prepare") }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.get("/api/v1/statements/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("statement.read", "statement.prepare");
    const { id } = req.params as { id: string };
    const s = await loadStatement(ctx, id);
    const d = await statementDetail(ctx, s, { portal: false });
    const warnings: string[] = [];
    if (d.state === "draft" && d.stale.new_entries) warnings.push(`Có ${d.stale.new_entries} bút toán mới sau khi lập nháp; cần mở lại để lập revision mới trước khi phát hành`);
    if (d.pending_items.length) warnings.push(`${d.pending_items.length} khoản chưa đủ dữ liệu, không nằm trong số tiền bảng kê`);
    return sendOk(reply, d, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: d.pending_items.length ? "partial" : "complete", warnings, version: d.version }));
  });

  app.post("/api/v1/statements", async (req, reply) =>
    withIdempotency(
      req,
      reply,
      "POST /statements",
      async () => {
        const ctx = req.ctx;
        ctx.require("statement.prepare");
        const body = zStatementCreate.parse(req.body ?? {});
        const partner = await requirePartner(ctx, body.partner_id);
        const period = (await ctx.q<{ id: string; code: string; starts_on: unknown; cut_off: unknown; state: string }>("SELECT id, code, starts_on, cut_off, state FROM periods WHERE id = $1 OR code = $1", [body.period_id]))[0];
        if (!period) throw new DomainError("NOT_FOUND", "Không tìm thấy kỳ đối soát");
        const start = vnIso(dateOf(period.starts_on)!, "00:00");
        if (Date.parse(body.cut_off) < Date.parse(start) || Date.parse(body.cut_off) > Date.parse(isoOf(period.cut_off)!)) throw new DomainError("VALIDATION_FAILED", "Cut-off của bảng kê phải nằm trong kỳ và không sau cut-off của kỳ", { fieldErrors: { cut_off: `Trong khoảng ${start} đến ${isoOf(period.cut_off)}` } });
        const at = ctx.nowIso();
        const created = await ctx.tx(async (q) => {
          const code = await nextCode(q, ctx.tenant.id, "ST");
          const b = await buildStatement(q, { partner: { id: partner.id, code: partner.code, name: partner.name }, period: period.code, cut_off: body.cut_off, revision: 1, root_code: code, exclude_id: null });
          if (!b.refs.length) {
            if (b.supplement_of.length) throw new DomainError("CONFLICT", `Mọi bút toán của ${partner.code} trong kỳ ${period.code} đã thuộc bảng kê ${b.supplement_of.join(", ")}; không có bút toán mới để lập bảng bổ sung`, { context: { statements: b.supplement_of } });
            throw new DomainError("VALIDATION_FAILED", `Không có bút toán nào của ${partner.code} trong kỳ ${period.code} trước cut-off`, { fieldErrors: { partner_id: "Đối tác chưa có bút toán trong kỳ" } });
          }
          const id = newId("stm");
          const closing = b.closing ?? b.movement;
          await q.query(
            `INSERT INTO statements (id, tenant_id, code, partner_id, period_code, revision, state, cut_off, opening_minor, earned_minor, reversed_minor, released_minor, reserved_minor, settled_minor, holding_minor, available_minor, paid_minor, recoverable_minor, pending_items, ledger_refs, snapshot, content_hash, supersedes_id, prepared_by, created_at, version)
             VALUES ($1,$2,$3,$4,$5,1,'draft',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,NULL,$21,$22,1)`,
            [id, ctx.tenant.id, code, partner.id, period.code, body.cut_off, b.opening.net_earned.toString(), b.totals.earned.toString(), b.totals.reversed.toString(), b.totals.released.toString(), b.totals.reserved.toString(), b.totals.settled.toString(), closing.holding.toString(), closing.available.toString(), closing.paid.toString(), closing.recoverable.toString(), JSON.stringify(b.pending), b.refs, JSON.stringify(b.snapshot), b.hash, ctx.member.id, at]
          );
          await ctx.audit(q, { action: "statement.prepared", object_type: "statement", object_id: id, summary: `Lập bảng kê nháp ${code} cho ${partner.code} kỳ ${period.code} (${b.refs.length} bút toán)`, after: { code, hash: b.hash, refs: b.refs.length, supplement_of: b.supplement_of } });
          await ctx.outbox(q, { aggregate_type: "statement", aggregate_id: id, aggregate_version: 1, type: "StatementPrepared", payload: { id, code, revision: 1, content_hash: b.hash, partner_id: partner.id, period: period.code } });
          return { id, code, hash: b.hash, refs: b.refs.length, supplement_of: b.supplement_of };
        });
        ctx.emit({ to: "tenant", type: "statement.updated", data: { id: created.id } });
        return { status: 201, body: { data: { id: created.id, code: created.code, state: "draft", revision: 1, content_hash: created.hash, entry_count: created.refs, supplement_of: created.supplement_of, as_of: at, correlation_id: ctx.traceId }, meta: ctx.meta({ as_of: at }) } };
      },
      { required: true }
    )
  );

  app.post("/api/v1/statements/:id/issue", async (req, reply) =>
    withIdempotency(
      req,
      reply,
      "POST /statements/:id/issue",
      async () => {
        const ctx = req.ctx;
        ctx.require("statement.prepare");
        const { id } = req.params as { id: string };
        const body = zIssue.parse(req.body ?? {});
        const s = await loadStatement(ctx, id);
        assertTransition("statement", s.state, "issued");
        if (body.expected_hash !== s.content_hash) throw new DomainError("CONTENT_HASH_MISMATCH", "Bảng kê đã đổi so với bản bạn đang xem. Tải lại trước khi phát hành.", { context: { current_hash: s.content_hash } });
        const members = (await ctx.q<{ id: string }>("SELECT id FROM members WHERE partner_id = $1 AND kind = 'partner' AND status = 'active'", [s.partner_id])).map((m) => m.id);
        const at = ctx.nowIso();
        await ctx.tx(async (q) => {
          const fresh = (await statementCandidates(q, s.partner_id, s.period_code, isoOf(s.cut_off)!, s.id)).filter((c) => !(s.ledger_refs ?? []).includes(c.code));
          if (fresh.length) throw new DomainError("CONFLICT", `Bảng kê nháp đã cũ: có ${fresh.length} bút toán mới sau khi lập (${fresh.slice(0, 5).map((f) => f.code).join(", ")}). Mở lại để lập revision mới.`, { context: { new_entries: fresh.map((f) => f.code) } });
          const u = await q.query("UPDATE statements SET state = 'issued', issued_at = $2, version = version + 1 WHERE id = $1 AND version = $3 AND state = 'draft' AND content_hash = $4 RETURNING version", [s.id, at, s.version, s.content_hash]);
          if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Bảng kê đã thay đổi sau khi bạn mở", { currentVersion: Number(s.version) });
          await ctx.audit(q, { action: "statement.issued", object_type: "statement", object_id: s.id, summary: `Phát hành bảng kê ${s.code} revision ${s.revision} cho ${s.partner_code}`, after: { hash: s.content_hash, revision: Number(s.revision) } });
          await ctx.outbox(q, { aggregate_type: "statement", aggregate_id: s.id, aggregate_version: Number(s.revision), type: "StatementIssued", payload: { id: s.id, code: s.code, revision: Number(s.revision), content_hash: s.content_hash } });
          await notify(q, { tenant_id: ctx.tenant.id, member_ids: members, category: "statement", kind: "statement.issued", title: `Bảng kê ${s.code} kỳ ${s.period_code} đã phát hành, chờ bạn xác nhận`, link: "/p/statement", object_type: "statement", object_id: s.id, actor_member_id: ctx.member.id, dedupe_key: `statement.issued:${s.id}`, at });
        });
        ctx.emit({ to: "tenant", type: "statement.updated", data: { id: s.id } });
        if (members.length) ctx.emit({ to: members, type: "statement.updated", data: { id: s.id } });
        return { status: 200, body: { data: { id: s.id, code: s.code, state: "issued", revision: Number(s.revision), content_hash: s.content_hash, issued_at: at, as_of: at, correlation_id: ctx.traceId }, meta: ctx.meta({ as_of: at }) } };
      },
      { required: true }
    )
  );

  app.post("/api/v1/statements/:id/reopen", async (req, reply) =>
    withIdempotency(
      req,
      reply,
      "POST /statements/:id/reopen",
      async () => {
        const ctx = req.ctx;
        ctx.require("statement.prepare");
        const { id } = req.params as { id: string };
        const body = zReopen.parse(req.body ?? {});
        const s = await loadStatement(ctx, id);
        assertTransition("statement", s.state, "superseded");
        if (body.expected_hash !== s.content_hash) throw new DomainError("CONTENT_HASH_MISMATCH", "Bảng kê đã đổi so với bản bạn đang xem. Tải lại trước khi mở lại.", { context: { current_hash: s.content_hash } });
        const cutOff = body.cut_off ?? isoOf(s.cut_off)!;
        const period = (await ctx.q<{ cut_off: unknown }>("SELECT cut_off FROM periods WHERE code = $1", [s.period_code]))[0];
        if (period && Date.parse(cutOff) > Date.parse(isoOf(period.cut_off)!)) throw new DomainError("VALIDATION_FAILED", "Cut-off mới không được sau cut-off của kỳ", { fieldErrors: { cut_off: "Sau cut-off của kỳ" } });
        const root = ((s.snapshot ?? {}) as Record<string, any>).root_code ?? s.code;
        const revision = Number(s.revision) + 1;
        const code = `${root}-R${revision}`;
        const at = ctx.nowIso();
        const created = await ctx.tx(async (q) => {
          const u = await q.query("UPDATE statements SET state = 'superseded', version = version + 1 WHERE id = $1 AND version = $2 AND content_hash = $3 RETURNING id", [s.id, s.version, s.content_hash]);
          if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Bảng kê đã thay đổi sau khi bạn mở", { currentVersion: Number(s.version) });
          const b = await buildStatement(q, { partner: { id: s.partner_id, code: s.partner_code, name: s.partner_name }, period: s.period_code, cut_off: cutOff, revision, root_code: root, exclude_id: null });
          const nid = newId("stm");
          const closing = b.closing ?? b.movement;
          await q.query(
            `INSERT INTO statements (id, tenant_id, code, partner_id, period_code, revision, state, cut_off, opening_minor, earned_minor, reversed_minor, released_minor, reserved_minor, settled_minor, holding_minor, available_minor, paid_minor, recoverable_minor, pending_items, ledger_refs, snapshot, content_hash, supersedes_id, prepared_by, created_at, version)
             VALUES ($1,$2,$3,$4,$5,$6,'draft',$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,1)`,
            [nid, ctx.tenant.id, code, s.partner_id, s.period_code, revision, cutOff, b.opening.net_earned.toString(), b.totals.earned.toString(), b.totals.reversed.toString(), b.totals.released.toString(), b.totals.reserved.toString(), b.totals.settled.toString(), closing.holding.toString(), closing.available.toString(), closing.paid.toString(), closing.recoverable.toString(), JSON.stringify(b.pending), b.refs, JSON.stringify(b.snapshot), b.hash, s.id, ctx.member.id, at]
          );
          // Approval lệnh chi chưa thực thi có dòng thuộc bảng kê cũ hết hiệu lực (đặc tả mục 9: mở lại huỷ approval liên quan)
          const batches = (await q.query<{ batch_id: string; code: string }>("SELECT DISTINCT pl.batch_id, pb.code FROM payout_lines pl JOIN payout_batches pb ON pb.id = pl.batch_id WHERE pl.statement_id = $1", [s.id])).rows;
          let stale = 0;
          for (const bt of batches) stale += await markStale(q, ctx, "payout_batch", bt.batch_id, `Bảng kê ${s.code} mở lại thành ${code} (revision ${revision})`);
          await ctx.audit(q, { action: "statement.reopened", object_type: "statement", object_id: s.id, summary: `Mở lại bảng kê ${s.code} thành ${code}; ${stale} phê duyệt lệnh chi hết hiệu lực`, reason: body.reason, before: { state: s.state, hash: s.content_hash, revision: Number(s.revision) }, after: { code, hash: b.hash, revision } });
          await ctx.outbox(q, { aggregate_type: "statement", aggregate_id: nid, aggregate_version: revision, type: "StatementReopened", payload: { id: nid, code, revision, supersedes_id: s.id, content_hash: b.hash, stale_payout_batches: batches.map((x) => x.code) } });
          return { id: nid, hash: b.hash, refs: b.refs.length, stale, batches: batches.map((x) => x.code) };
        });
        ctx.emit({ to: "tenant", type: "statement.updated", data: { id: created.id } });
        return { status: 201, body: { data: { id: created.id, code, state: "draft", revision, content_hash: created.hash, supersedes: s.code, entry_count: created.refs, stale_approvals: created.stale, payout_batches: created.batches, as_of: at, correlation_id: ctx.traceId }, meta: ctx.meta({ as_of: at }) } };
      },
      { required: true }
    )
  );

  app.post("/api/v1/statements/:id/finalize", async (req, reply) =>
    withIdempotency(
      req,
      reply,
      "POST /statements/:id/finalize",
      async () => {
        const ctx = req.ctx;
        ctx.require("statement.prepare");
        const { id } = req.params as { id: string };
        const body = zIssue.parse(req.body ?? {});
        const s = await loadStatement(ctx, id);
        if (s.state !== "accepted") throw new DomainError("GATE_FAILED", "Chỉ chốt bảng kê đã được đối tác xác nhận; không coi im lặng là đồng ý");
        assertTransition("statement", s.state, "finalized");
        if (body.expected_hash !== s.content_hash) throw new DomainError("CONTENT_HASH_MISMATCH", undefined, { context: { current_hash: s.content_hash } });
        const at = ctx.nowIso();
        await ctx.tx(async (q) => {
          const u = await q.query("UPDATE statements SET state = 'finalized', finalized_at = $2, version = version + 1 WHERE id = $1 AND version = $3 AND state = 'accepted' RETURNING id", [s.id, at, s.version]);
          if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Bảng kê đã thay đổi sau khi bạn mở", { currentVersion: Number(s.version) });
          await ctx.audit(q, { action: "statement.finalized", object_type: "statement", object_id: s.id, summary: `Chốt bảng kê ${s.code} revision ${s.revision}`, after: { hash: s.content_hash } });
          await ctx.outbox(q, { aggregate_type: "statement", aggregate_id: s.id, aggregate_version: Number(s.revision), type: "StatementFinalized", payload: { id: s.id, code: s.code, revision: Number(s.revision), content_hash: s.content_hash, partner_id: s.partner_id, period: s.period_code } });
        });
        ctx.emit({ to: "tenant", type: "statement.updated", data: { id: s.id } });
        return { status: 200, body: { data: { id: s.id, code: s.code, state: "finalized", revision: Number(s.revision), content_hash: s.content_hash, as_of: at, correlation_id: ctx.traceId }, meta: ctx.meta({ as_of: at }) } };
      },
      { required: true }
    )
  );
}
