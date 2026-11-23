/**
 * S26 Thưởng KPI và hoa hồng.
 * - Quy chế versioned (variable_pay_schemes): nguồn, điều kiện, earned → vested → approved → paid.
 * - Hoa hồng tính trên doanh thu ĐÃ THU (collected), không lẫn booked; khoản giữ (hold) loại khỏi tính;
 *   đơn hoàn trả tham chiếu giao dịch gốc: cùng kỳ trừ một lần, khác kỳ tạo điều chỉnh liên kết, gốc đã bị loại thì không trừ lại.
 * - Đổi owner CRM: dùng attribution version có hiệu lực tại ngày thu; bản cũ giữ nguyên.
 * - Thưởng KPI chỉ từ scorecard đã chốt (final), không từ điểm tạm tính; không giảm lương đã hưởng.
 * - Duyệt khoản biến đổi (approval kind variable_pay, người duyệt cuối): khoá snapshot earning; earned → approved, kỳ chi được chọn.
 *   Khoản chưa duyệt không vào payable (T072).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { D, detectPromptInjection, dmax, dstr, dsum, newId, proposalHash, roundTo, totalsHash } from "@taki/domain";
import { sha256 } from "@taki/domain/hash";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../../context";
import { dateStr, iso, money, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { createApproval, decideApproval, registerApprovalHandler } from "../../lib/approvals";
import type { ServerDeps } from "../../server";
import { type Q, addMinutesIso, csvRecords, isIntString, isIsoDate, nameOf, periodLabel, userNames, viaCtx, viaTx } from "./g5-lib";

const VP_READ = ["variable_pay.manage", "variable_pay.approve", "payroll.read"] as const;
const zPeriod = z.string().regex(/^\d{4}-\d{2}$/, "Kỳ dạng YYYY-MM");

const zSim = z.strictObject({ scheme_id: z.string().min(1).max(120), period: zPeriod, employment_ids: z.array(z.string().min(1).max(120)).max(500).optional() });
const zVpa = z.strictObject({
  scheme_id: z.string().min(1).max(120),
  period: zPeriod,
  payout_period: zPeriod,
  simulation_id: z.string().min(1).max(120).optional(),
  expected_simulation_hash: z.string().min(8).max(200).optional(),
  earning_event_ids: z.array(z.string().min(1).max(160)).max(500).optional(),
  note: z.string().trim().max(1000).optional()
});
const zDecide = z.strictObject({ decision: z.enum(["approved", "rejected"]), reason: z.string().trim().max(1000).optional(), expected_subject_hash: z.string().min(8).max(200) });
const zImport = z.strictObject({ scheme_id: z.string().min(1).max(120), period: zPeriod, file_name: z.string().trim().min(1).max(200), csv: z.string().min(1).max(300_000), mode: z.enum(["preview", "commit"]) });

interface Scheme {
  id: string;
  code: string;
  name: string;
  kind: string;
  revision: number;
  rules: Record<string, string>;
  cap: string | null;
  source: string;
  status: string;
  valid_from: string;
  valid_to: string | null;
  version: number;
}

async function loadSchemes(q: Q, entityId: string): Promise<Scheme[]> {
  return (await q("SELECT id, code, name, kind, revision, rules, cap, source, status, valid_from, valid_to, version FROM variable_pay_schemes WHERE legal_entity_id = $1 ORDER BY kind, code, revision", [entityId])).map((s) => ({ ...s, revision: Number(s.revision), version: Number(s.version), cap: money(s.cap), valid_from: dateStr(s.valid_from)!, valid_to: dateStr(s.valid_to), rules: (s.rules ?? {}) as Record<string, string> }));
}

interface TxnFact { ref: string; kind: "booked" | "collected" | "refund"; amount: string; period: string; occurred_on: string; original_ref: string | null; hold: boolean; hold_reason: string | null; customer: string | null; versions: { version: number; employment_id: string; valid_from: string; reason: string | null }[] }

export interface TxnLine { ref: string; kind: string; amount: string; occurred_on: string; decision: "included" | "excluded" | "adjustment"; reason: string; effect: string; attribution_version: number; original_ref: string | null; customer: string | null }
export interface CommissionRow { employment_id: string; employee_code: string; full_name: string; eligible_amount: string; rate: string; commission: string; adjustment: string; cap_applied: boolean; total: string; lines: TxnLine[]; existing: { event_id: string; amount: string; state: string } | null; status: "new" | "exists" | "zero" }
export interface KpiRow { employment_id: string; employee_code: string; full_name: string; event_id: string; event_state: string; amount: string; scorecard: { id: string; status: string; final_score: string | null; coverage: string | null } | null; decision: "included" | "excluded"; reason: string }

/** Kỳ mặc định: tháng vừa kết thúc (khoản biến đổi tính sau khi chốt nguồn của tháng). */
function prevMonth(today: string): string {
  const [y, m] = today.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

function attributionAt(f: TxnFact, day: string) {
  const ok = f.versions.filter((v) => v.valid_from <= day).sort((a, b) => b.version - a.version)[0];
  return ok ?? [...f.versions].sort((a, b) => a.version - b.version)[0];
}

async function simulateCommission(ctx: Ctx, q: Q, scheme: Scheme, period: string, only: Set<string> | null) {
  const e = ctx.requireEntity();
  const rate = D(scheme.rules.rate ?? "0");
  const rows = await q(
    `SELECT external_ref, attribution_version, attribution_valid_from, attribution_reason, employment_id, txn_kind, amount, period, occurred_on, original_ref, hold, hold_reason, customer_label
       FROM vp_source_transactions WHERE legal_entity_id = $1 AND scheme_id = $2
        AND (period = $3 OR external_ref IN (SELECT original_ref FROM vp_source_transactions WHERE legal_entity_id = $1 AND scheme_id = $2 AND period = $3 AND original_ref IS NOT NULL))
      ORDER BY external_ref, attribution_version`, [e.id, scheme.id, period]);
  const facts = new Map<string, TxnFact>();
  for (const r of rows) {
    const f: TxnFact = facts.get(r.external_ref) ?? { ref: r.external_ref, kind: r.txn_kind, amount: money(r.amount)!, period: r.period, occurred_on: dateStr(r.occurred_on)!, original_ref: r.original_ref, hold: Boolean(r.hold), hold_reason: r.hold_reason, customer: r.customer_label, versions: [] };
    f.versions.push({ version: Number(r.attribution_version), employment_id: r.employment_id, valid_from: dateStr(r.attribution_valid_from)!, reason: r.attribution_reason });
    facts.set(r.external_ref, f);
  }
  const done = await q("SELECT source_ref FROM earning_events WHERE source_ref LIKE 'clawback:%' AND state <> 'rejected'");
  const clawed = new Set(done.map((x) => String(x.source_ref).slice("clawback:".length)));
  const per = new Map<string, { eligible: ReturnType<typeof D>; adjustment: ReturnType<typeof D>; lines: TxnLine[] }>();
  const bucket = (emp: string) => {
    const b = per.get(emp) ?? { eligible: D(0), adjustment: D(0), lines: [] };
    per.set(emp, b);
    return b;
  };
  let hold = D(0);
  let booked = D(0);
  for (const f of facts.values()) {
    if (f.period !== period) continue;
    const owner = attributionAt(f, f.occurred_on);
    const later = f.versions.filter((v) => v.version > owner.version && v.employment_id !== owner.employment_id);
    const note = later.length ? ` · Owner CRM đổi (phiên bản ${later[0].version}, từ ${later[0].valid_from}) sau ngày thu: giữ ghi nhận theo phiên bản ${owner.version}` : "";
    const line = (decision: TxnLine["decision"], reason: string, effect: string, emp = owner.employment_id, version = owner.version): void => {
      bucket(emp).lines.push({ ref: f.ref, kind: f.kind, amount: f.amount, occurred_on: f.occurred_on, decision, reason: reason + note, effect, attribution_version: version, original_ref: f.original_ref, customer: f.customer });
    };
    if (f.kind === "booked") {
      booked = booked.plus(D(f.amount));
      line("excluded", "Doanh số đã ký nhưng chưa thu tiền (booked); quy chế chỉ tính doanh thu đã thu", "0");
    } else if (f.kind === "collected") {
      if (f.hold) {
        hold = hold.plus(D(f.amount));
        line("excluded", `Khoản giữ (hold): ${f.hold_reason ?? "theo quy chế"}; loại khỏi tính hoa hồng`, "0");
      } else {
        bucket(owner.employment_id).eligible = bucket(owner.employment_id).eligible.plus(D(f.amount));
        line("included", "Doanh thu đã thu, đủ điều kiện", f.amount);
      }
    } else {
      const orig = f.original_ref ? facts.get(f.original_ref) : undefined;
      if (!orig) line("excluded", "Không tìm thấy giao dịch gốc; cần đối soát thủ công, không tự trừ", "0");
      else if (orig.kind !== "collected") line("excluded", `Giao dịch gốc ${orig.ref} chưa thu tiền nên chưa tính hoa hồng; không trừ`, "0");
      else if (orig.hold) line("excluded", `Giao dịch gốc ${orig.ref} đang giữ (hold), đã loại khỏi tính hoa hồng; không trừ lại lần nữa`, "0");
      else {
        const credited = attributionAt(orig, orig.occurred_on);
        const amt = D(f.amount).abs().gt(D(orig.amount)) ? D(orig.amount).neg() : D(f.amount);
        if (orig.period === period) {
          bucket(credited.employment_id).eligible = bucket(credited.employment_id).eligible.plus(amt);
          line("included", `Hoàn trả trừ theo giao dịch gốc ${orig.ref} cùng kỳ (trừ một lần)`, dstr(amt), credited.employment_id, credited.version);
        } else if (clawed.has(f.ref)) line("excluded", `Đã tạo điều chỉnh cho hoàn trả này trước đó; không trừ hai lần`, "0", credited.employment_id, credited.version);
        else {
          const adj = roundTo(amt.mul(rate), 1);
          bucket(credited.employment_id).adjustment = bucket(credited.employment_id).adjustment.plus(adj);
          line("adjustment", `Điều chỉnh liên kết giao dịch gốc ${orig.ref} kỳ ${orig.period}: chỉ trừ phần hoa hồng đã tính (${dstr(amt)} × ${scheme.rules.rate})`, dstr(adj), credited.employment_id, credited.version);
        }
      }
    }
  }
  const ids = [...per.keys()].filter((id) => !only || only.has(id));
  const emps = ids.length ? await q("SELECT em.id, em.employee_code, p.full_name FROM employments em JOIN persons p ON p.id = em.person_id WHERE em.id = ANY($1) AND em.legal_entity_id = $2", [ids, e.id]) : [];
  const existing = ids.length ? await q("SELECT id, employment_id, amount, state FROM earning_events WHERE scheme_id = $1 AND period = $2 AND employment_id = ANY($3) AND state <> 'rejected' AND category IN ('commission','adjustment')", [scheme.id, period, ids]) : [];
  const out: CommissionRow[] = ids.map((id): CommissionRow => {
    const b = per.get(id)!;
    const emp = emps.find((x) => x.id === id);
    const eligible = dmax(b.eligible, 0);
    let commission = roundTo(eligible.mul(rate), 1);
    let capped = false;
    if (scheme.cap && commission.gt(D(scheme.cap))) {
      commission = D(scheme.cap);
      capped = true;
    }
    const total = commission.plus(b.adjustment);
    const ex = existing.find((x) => x.employment_id === id);
    return { employment_id: id, employee_code: emp?.employee_code ?? id, full_name: emp?.full_name ?? "", eligible_amount: dstr(eligible), rate: scheme.rules.rate ?? "0", commission: dstr(commission), adjustment: dstr(b.adjustment), cap_applied: capped, total: dstr(total), lines: b.lines, existing: ex ? { event_id: ex.id, amount: money(ex.amount)!, state: ex.state } : null, status: ex ? "exists" : total.isZero() ? "zero" : "new" };
  }).filter((r) => emps.some((x) => x.id === r.employment_id)).sort((a, b) => a.employee_code.localeCompare(b.employee_code));
  const lines = out.flatMap((r) => r.lines);
  return {
    kind: "commission" as const,
    rows: out,
    totals: {
      employees: out.length,
      eligible_total: dstr(dsum(out.map((r) => r.eligible_amount))),
      commission_total: dstr(dsum(out.map((r) => r.commission))),
      adjustment_total: dstr(dsum(out.map((r) => r.adjustment))),
      payout_total: dstr(dsum(out.map((r) => r.total))),
      hold_total: dstr(hold),
      booked_total: dstr(booked),
      included_count: lines.filter((l) => l.decision === "included").length,
      excluded_count: lines.filter((l) => l.decision === "excluded").length,
      adjustment_count: lines.filter((l) => l.decision === "adjustment").length,
      rate: scheme.rules.rate ?? null
    }
  };
}

const FINAL_SCORECARD = new Set(["reviewed_final", "closed"]);

async function simulateKpi(ctx: Ctx, q: Q, scheme: Scheme, period: string, only: Set<string> | null) {
  const e = ctx.requireEntity();
  const ev = await q("SELECT ee.id, ee.employment_id, ee.amount, ee.state, em.employee_code, p.full_name FROM earning_events ee JOIN employments em ON em.id = ee.employment_id JOIN persons p ON p.id = em.person_id WHERE em.legal_entity_id = $1 AND ee.scheme_id = $2 AND ee.period = $3 AND ee.state IN ('earned','vested','approved','paid') ORDER BY em.employee_code", [e.id, scheme.id, period]);
  const list = ev.filter((x) => !only || only.has(x.employment_id));
  const sc = list.length ? await q("SELECT id, employment_id, status, final_score, coverage, version FROM scorecards WHERE legal_entity_id = $1 AND period = $2 AND employment_id = ANY($3) ORDER BY version DESC", [e.id, period, list.map((x) => x.employment_id)]) : [];
  const threshold = scheme.rules.threshold ? D(scheme.rules.threshold) : null;
  const rows: KpiRow[] = list.map((x) => {
    const s = sc.find((c) => c.employment_id === x.employment_id);
    const card = s ? { id: s.id, status: s.status, final_score: s.final_score === null ? null : String(Number(s.final_score)), coverage: s.coverage === null ? null : String(Number(s.coverage)) } : null;
    let decision: KpiRow["decision"] = "excluded";
    let reason: string;
    if (!card) reason = "Chưa có scorecard của kỳ; không tạo thưởng";
    else if (!FINAL_SCORECARD.has(card.status) || card.final_score === null) reason = `Scorecard chưa chốt (trạng thái ${card.status}${card.final_score === null ? ", điểm cuối trống" : ""}); không tạo thưởng từ điểm tạm tính`;
    else if (threshold && D(card.final_score).lt(threshold)) reason = `Điểm cuối ${card.final_score} dưới ngưỡng ${scheme.rules.threshold}; không phát sinh thưởng (không giảm lương đã hưởng)`;
    else {
      decision = "included";
      reason = `Scorecard đã chốt, điểm cuối ${card.final_score}${threshold ? ` ≥ ngưỡng ${scheme.rules.threshold}` : ""}`;
    }
    return { employment_id: x.employment_id, employee_code: x.employee_code, full_name: x.full_name, event_id: x.id, event_state: x.state, amount: money(x.amount)!, scorecard: card, decision, reason };
  });
  return {
    kind: "kpi_bonus" as const,
    rows,
    totals: {
      employees: rows.length,
      included_total: dstr(dsum(rows.filter((r) => r.decision === "included").map((r) => r.amount))),
      excluded_total: dstr(dsum(rows.filter((r) => r.decision === "excluded").map((r) => r.amount))),
      included_count: rows.filter((r) => r.decision === "included").length,
      excluded_count: rows.filter((r) => r.decision === "excluded").length,
      threshold: scheme.rules.threshold ?? null
    }
  };
}

async function simulate(ctx: Ctx, q: Q, scheme: Scheme, period: string, only: Set<string> | null) {
  if (scheme.kind === "commission") return simulateCommission(ctx, q, scheme, period, only);
  if (scheme.kind === "kpi_bonus") return simulateKpi(ctx, q, scheme, period, only);
  throw new DomainError("CAPABILITY_UNAVAILABLE", `Chưa hỗ trợ mô phỏng loại quy chế ${scheme.kind}`);
}

function simHash(scheme: Scheme, period: string, sim: Awaited<ReturnType<typeof simulate>>): string {
  const core = sim.kind === "commission"
    ? (sim.rows as CommissionRow[]).map((r) => [r.employment_id, r.eligible_amount, r.commission, r.adjustment, r.total, r.lines.map((l) => [l.ref, l.decision, l.effect, l.attribution_version])])
    : (sim.rows as KpiRow[]).map((r) => [r.employment_id, r.event_id, r.amount, r.decision, r.scorecard?.status ?? null, r.scorecard?.final_score ?? null]);
  return proposalHash({ scheme: `${scheme.id}@${scheme.revision}`, period, core });
}

async function visibleSet(ctx: Ctx): Promise<Set<string> | null> {
  const v = await ctx.visibleEmploymentIds();
  return v ? new Set(v) : null;
}

function intersect(a: Set<string> | null, b: string[] | undefined): Set<string> | null {
  if (!b) return a;
  const s = new Set(b);
  return a ? new Set([...s].filter((x) => a.has(x))) : s;
}

async function snapshotOf(q: Q, ids: string[]) {
  const rows = ids.length ? await q("SELECT id, employment_id, amount, state, version, code, period, scheme_id FROM earning_events WHERE id = ANY($1) ORDER BY id", [ids]) : [];
  const snap = rows.map((r) => ({ id: r.id, employment_id: r.employment_id, amount: money(r.amount)!, state: r.state, version: Number(r.version), code: r.code, period: r.period }));
  return { rows: snap, hash: proposalHash(snap), total: dstr(dsum(snap.map((s) => s.amount))) };
}

/** Handler duyệt khoản biến đổi: khoá snapshot, earned/vested → approved với kỳ chi đã chọn. */
registerApprovalHandler("variable_pay", {
  permission: "variable_pay.approve",
  async currentHash(_ctx, q, a) {
    const b = (await q.query<{ earning_event_ids: string[] }>("SELECT earning_event_ids FROM variable_pay_batches WHERE id = $1", [a.subject_id])).rows[0];
    if (!b) return null;
    return (await snapshotOf(viaTx(q), b.earning_event_ids)).hash;
  },
  async validate(ctx, q, a) {
    ctx.requireStepUp();
    const b = (await q.query<{ status: string; created_by: string }>("SELECT status, created_by FROM variable_pay_batches WHERE id = $1", [a.subject_id])).rows[0];
    if (!b) throw new DomainError("NOT_FOUND");
    if (b.status !== "pending") throw new DomainError("CONFLICT", `Lô khoản biến đổi đang ở trạng thái ${b.status}`);
    if (b.created_by === ctx.user.id) throw new DomainError("SEGREGATION_VIOLATION", "Người lập đề nghị không được tự duyệt khoản biến đổi");
  },
  async apply(ctx, q, a, d) {
    const b = (await q.query<{ earning_event_ids: string[]; payout_period: string }>("SELECT earning_event_ids, payout_period FROM variable_pay_batches WHERE id = $1", [a.subject_id])).rows[0];
    const now = ctx.nowIso();
    if (d.decision === "approved") {
      const r = await q.query("UPDATE earning_events SET state = 'approved', approved_by = $2, approved_at = $3, payout_period = $4, version = version + 1 WHERE id = ANY($1) AND state IN ('earned','vested') RETURNING id", [b.earning_event_ids, ctx.user.id, now, b.payout_period]);
      if (r.rows.length !== b.earning_event_ids.length) throw new DomainError("APPROVAL_STALE", "Một số khoản đã đổi trạng thái sau khi gửi duyệt");
      await q.query("UPDATE variable_pay_batches SET status = 'approved', decided_at = $2, version = version + 1 WHERE id = $1", [a.subject_id, now]);
      await ctx.outbox(q, { aggregate_type: "variable_pay_batch", aggregate_id: a.subject_id, type: "VariablePayApproved", payload: { batch_id: a.subject_id, count: r.rows.length } });
      return { approved: r.rows.length, payout_period: b.payout_period };
    }
    await q.query("UPDATE earning_events SET vp_batch_id = NULL, version = version + 1 WHERE id = ANY($1) AND vp_batch_id = $2", [b.earning_event_ids, a.subject_id]);
    await q.query("UPDATE variable_pay_batches SET status = 'rejected', decided_at = $2, version = version + 1 WHERE id = $1", [a.subject_id, now]);
    return { approved: 0 };
  }
});

export async function registerVariableRoutes(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/bonus-schemes", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny(...VP_READ);
    const e = ctx.requireEntity();
    const schemes = await loadSchemes(viaCtx(ctx), e.id);
    return sendOk(reply, schemes.map((s) => ({ ...s, version_label: `${s.code} v${s.revision}`, effective: `${s.valid_from}${s.valid_to ? ` → ${s.valid_to}` : ""}` })), ctx.meta({ as_of: ctx.today(), definition_version: schemes.map((s) => `${s.code}@${s.revision}`).join(", ") }));
  });

  /** Màn S26: tổng hợp theo kỳ (hoa hồng mô phỏng trực tiếp từ nguồn, thưởng KPI theo scorecard), bảng khoản biến đổi, lô duyệt. */
  app.get("/api/v1/variable-pay", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny(...VP_READ);
    const e = ctx.requireEntity();
    const qp = z.object({ period: zPeriod.optional(), scheme_id: z.string().max(120).optional() }).parse(req.query ?? {});
    const Q = viaCtx(ctx);
    const today = ctx.today();
    const period = qp.period ?? prevMonth(today);
    const schemes = await loadSchemes(Q, e.id);
    const vis = await visibleSet(ctx);
    const params: unknown[] = [e.id, period];
    const scopeSql = await ctx.empFilter("ee.employment_id", params);
    const ev = await ctx.q(
      `SELECT ee.id, ee.employment_id, ee.scheme_id, ee.period, ee.code, ee.label, ee.category, ee.source_ref, ee.amount, ee.state, ee.approved_by, ee.approved_at, ee.payroll_run_id, ee.payout_period, ee.vp_batch_id, ee.attribution_version, ee.reverses_id, ee.version, ee.created_at,
              em.employee_code, p.full_name, r.status AS run_status
         FROM earning_events ee JOIN employments em ON em.id = ee.employment_id JOIN persons p ON p.id = em.person_id LEFT JOIN payroll_runs r ON r.id = ee.payroll_run_id
        WHERE em.legal_entity_id = $1 AND ee.period = $2 AND ee.category IN ('bonus','commission','adjustment')${scopeSql}
        ORDER BY ee.state, em.employee_code, ee.code`, params);
    const canComp = ctx.canSeeField("comp");
    const names = await userNames(ctx, ev.map((x) => x.approved_by));
    const earnings = ev.map((x) => {
      const inPayable = x.state === "approved";
      const paymentStage = x.state === "paid" ? "paid" : x.payroll_run_id && x.run_status === "locked" ? "in_locked_run" : inPayable ? "payable" : x.state === "earned" || x.state === "vested" ? "pending_approval" : x.state;
      return { id: x.id, employment_id: x.employment_id, employee_code: x.employee_code, full_name: x.full_name, scheme_id: x.scheme_id, scheme: schemes.find((s) => s.id === x.scheme_id)?.name ?? null, code: x.code, label: x.label, category: x.category, source_ref: x.source_ref, amount: canComp ? money(x.amount) : null, state: x.state, in_payable: inPayable, payment_stage: paymentStage, payout_period: x.payout_period, approved_by: nameOf(names, x.approved_by), approved_at: iso(x.approved_at), payroll_run_id: x.payroll_run_id, vp_batch_id: x.vp_batch_id, attribution_version: Number(x.attribution_version), version: Number(x.version) };
    });
    const sum = (f: (x: (typeof earnings)[number]) => boolean) => canComp ? dstr(dsum(ev.filter((_, i) => f(earnings[i])).map((x) => money(x.amount)!))) : null;
    // hoa hồng: chạy mô phỏng trực tiếp cho quy chế hoa hồng có nguồn giao dịch trong kỳ
    const srcCounts = await ctx.q("SELECT scheme_id, count(*)::int AS n, max(created_at) AS last_at FROM vp_source_transactions WHERE legal_entity_id = $1 AND period = $2 GROUP BY scheme_id", [e.id, period]);
    const commScheme = schemes.find((s) => s.id === qp.scheme_id && s.kind === "commission") ?? schemes.find((s) => s.kind === "commission" && srcCounts.some((c) => c.scheme_id === s.id));
    const commission = commScheme ? await simulateCommission(ctx, Q, commScheme, period, vis) : null;
    const kpiScheme = schemes.find((s) => s.kind === "kpi_bonus" && s.status === "active");
    const kpi = kpiScheme ? await simulateKpi(ctx, Q, kpiScheme, period, vis) : null;
    const batches = await ctx.q("SELECT b.id, b.scheme_id, b.period, b.payout_period, b.status, b.item_count, b.total_amount, b.snapshot_hash, b.approval_id, b.created_by, b.created_at, b.decided_at, a.state AS approval_state, a.expires_at FROM variable_pay_batches b LEFT JOIN approval_requests a ON a.id = b.approval_id WHERE b.legal_entity_id = $1 AND b.period = $2 ORDER BY b.created_at DESC", [e.id, period]);
    const sims = await ctx.q("SELECT id, scheme_id, scheme_revision, totals, result_hash, created_by, created_at FROM bonus_simulations WHERE legal_entity_id = $1 AND period = $2 ORDER BY created_at DESC LIMIT 5", [e.id, period]);
    const lastImport = (await ctx.q("SELECT id, file_name, status, total_rows, ok_rows, error_rows, created_by, committed_at, created_at FROM import_batches WHERE legal_entity_id = $1 AND kind = 'crm_transactions' ORDER BY created_at DESC LIMIT 1", [e.id]))[0] ?? null;
    const bnames = await userNames(ctx, [...batches.map((b) => b.created_by), ...sims.map((s) => s.created_by), lastImport?.created_by]);
    const periods = (await ctx.q<{ period: string }>("SELECT DISTINCT ee.period FROM earning_events ee JOIN employments em ON em.id = ee.employment_id WHERE em.legal_entity_id = $1 ORDER BY ee.period DESC", [e.id])).map((r) => r.period);
    const redacted = canComp ? [] : ["amount"];
    const hideComm = (c: Awaited<ReturnType<typeof simulateCommission>> | null) => (!c || canComp ? c : { ...c, rows: c.rows.map((r) => ({ ...r, eligible_amount: null, commission: null, adjustment: null, total: null })), totals: { ...c.totals, eligible_total: null, commission_total: null, adjustment_total: null, payout_total: null, hold_total: null, booked_total: null } });
    return sendOk(reply, {
      period,
      periods: [...new Set([period, ...periods])].sort().reverse(),
      schemes: schemes.map((s) => ({ id: s.id, code: s.code, name: s.name, kind: s.kind, revision: s.revision, rate: s.rules.rate ?? null, threshold: s.rules.threshold ?? null, basis: s.rules.basis ?? null, status: s.status, valid_from: s.valid_from, valid_to: s.valid_to, source: s.source, rules: s.rules })),
      commission: commission && commScheme ? { scheme_id: commScheme.id, scheme_name: commScheme.name, scheme_revision: commScheme.revision, ...hideComm(commission)! } : null,
      kpi: kpi && kpiScheme ? { scheme_id: kpiScheme.id, scheme_name: kpiScheme.name, scheme_revision: kpiScheme.revision, rows: kpi.rows.map((r) => ({ ...r, amount: canComp ? r.amount : null })), totals: canComp ? kpi.totals : { ...kpi.totals, included_total: null, excluded_total: null } } : null,
      earnings,
      totals: {
        pending_approval: sum((x) => x.state === "earned" || x.state === "vested"),
        payable: sum((x) => x.in_payable),
        paid: sum((x) => x.state === "paid"),
        counts: earnings.reduce<Record<string, number>>((a, x) => ({ ...a, [x.state]: (a[x.state] ?? 0) + 1 }), {})
      },
      batches: batches.map((b) => ({ id: b.id, scheme_id: b.scheme_id, period: b.period, payout_period: b.payout_period, status: b.status, item_count: Number(b.item_count), total_amount: canComp ? money(b.total_amount) : null, snapshot_hash: b.snapshot_hash, approval_id: b.approval_id, approval_state: b.approval_state, expires_at: iso(b.expires_at), created_by: nameOf(bnames, b.created_by), created_by_me: b.created_by === ctx.user.id, created_at: iso(b.created_at), decided_at: iso(b.decided_at) })),
      simulations: sims.map((s) => ({ id: s.id, scheme_id: s.scheme_id, scheme_revision: Number(s.scheme_revision), result_hash: s.result_hash, totals: canComp ? s.totals : null, created_by: nameOf(bnames, s.created_by), created_at: iso(s.created_at) })),
      sources: { last_import: lastImport ? { id: lastImport.id, file_name: lastImport.file_name, status: lastImport.status, total_rows: Number(lastImport.total_rows), ok_rows: Number(lastImport.ok_rows), error_rows: Number(lastImport.error_rows), by: nameOf(bnames, lastImport.created_by), at: iso(lastImport.committed_at ?? lastImport.created_at) } : null, counts: srcCounts.map((c) => ({ scheme_id: c.scheme_id, count: Number(c.n), last_at: iso(c.last_at) })) },
      can: { simulate: ctx.has("variable_pay.manage"), request_approval: ctx.has("variable_pay.manage"), decide: ctx.has("variable_pay.approve"), import: ctx.has("variable_pay.manage") }
    }, ctx.meta({ as_of: srcCounts.map((c) => iso(c.last_at)).filter(Boolean).sort().pop() ?? ctx.nowIso(), definition_version: schemes.map((s) => `${s.code}@${s.revision}`).join(", "), redacted_fields: redacted, warnings: kpi && kpi.totals.excluded_count ? [`${kpi.totals.excluded_count} khoản thưởng KPI chưa đủ điều kiện (scorecard chưa chốt); không vào bảng lương`] : [] }));
  });

  /** Nhập nguồn giao dịch CRM (preview → commit), ngày ISO, số nguyên, hoàn trả phải có giao dịch gốc; nội dung lạ chỉ gắn cờ. */
  app.post("/api/v1/variable-pay-sources/imports", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("variable_pay.manage");
    const e = ctx.requireEntity();
    return withIdempotency(req, reply, "POST /variable-pay-sources/imports", async () => {
      const body = zImport.parse(req.body ?? {});
      const Q = viaCtx(ctx);
      const scheme = (await loadSchemes(Q, e.id)).find((s) => s.id === body.scheme_id);
      if (!scheme) throw new DomainError("NOT_FOUND");
      if (scheme.kind !== "commission") throw new DomainError("VALIDATION_FAILED", "Chỉ nhập giao dịch cho quy chế hoa hồng", { fieldErrors: { scheme_id: "Không phải quy chế hoa hồng" } });
      const { records } = csvRecords(body.csv, ["external_ref", "employee_code", "kind", "amount", "occurred_on"]);
      if (records.length > 2000) throw new DomainError("VALIDATION_FAILED", "Tệp quá 2.000 dòng");
      const vis = await visibleSet(ctx);
      const codes = [...new Set(records.map((r) => r.employee_code))];
      const emps = await ctx.q<{ id: string; employee_code: string }>("SELECT id, employee_code FROM employments WHERE legal_entity_id = $1 AND employee_code = ANY($2)", [e.id, codes]);
      const refs = [...new Set(records.flatMap((r) => [r.external_ref, r.original_ref].filter(Boolean)))];
      const existing = refs.length ? await ctx.q<{ external_ref: string; attribution_version: number; employment_id: string }>("SELECT external_ref, attribution_version, employment_id FROM vp_source_transactions WHERE legal_entity_id = $1 AND scheme_id = $2 AND external_ref = ANY($3)", [e.id, scheme.id, refs]) : [];
      const inFile = new Set(records.map((r) => r.external_ref));
      const rows = records.map((r, idx) => {
        const errs: string[] = [];
        const emp = emps.find((x) => x.employee_code === r.employee_code);
        if (!emp || (vis && !vis.has(emp.id))) errs.push("Không tìm thấy nhân sự trong phạm vi");
        if (!r.external_ref || r.external_ref.length > 80) errs.push("Thiếu mã giao dịch CRM");
        if (!["booked", "collected", "refund"].includes(r.kind)) errs.push("Loại phải là booked, collected hoặc refund");
        if (!isIntString(r.amount ?? "")) errs.push("Số tiền phải là số nguyên VND, không dấu phân cách");
        else if (r.kind === "refund" && D(r.amount).gte(0)) errs.push("Hoàn trả phải là số âm");
        else if (r.kind !== "refund" && D(r.amount).lte(0)) errs.push("Số tiền phải dương");
        if (!isIsoDate(r.occurred_on ?? "")) errs.push("Ngày phải theo định dạng YYYY-MM-DD (không đoán ngày dạng 03/04)");
        else if (r.occurred_on.slice(0, 7) !== body.period) errs.push(`Ngày giao dịch không thuộc kỳ ${body.period}`);
        if ((r.currency || "VND") !== "VND") errs.push("Chỉ hỗ trợ VND");
        if (r.kind === "refund" && !r.original_ref) errs.push("Hoàn trả phải tham chiếu giao dịch gốc (original_ref)");
        if (r.kind === "refund" && r.original_ref && !inFile.has(r.original_ref) && !existing.some((x) => x.external_ref === r.original_ref)) errs.push("Không tìm thấy giao dịch gốc");
        const prior = existing.filter((x) => x.external_ref === r.external_ref);
        let version = 1;
        let ownerChange = false;
        if (prior.length) {
          if (!r.owner_from || !isIsoDate(r.owner_from)) errs.push("Mã giao dịch đã nhập; đổi owner cần cột owner_from (YYYY-MM-DD)");
          else if (emp && prior.some((p) => p.employment_id === emp.id && Number(p.attribution_version) === Math.max(...prior.map((x) => Number(x.attribution_version))))) errs.push("Owner không đổi so với phiên bản hiện tại");
          else {
            version = Math.max(...prior.map((p) => Number(p.attribution_version))) + 1;
            ownerChange = true;
          }
        }
        const flags = detectPromptInjection(`${r.customer ?? ""} ${r.hold_reason ?? ""}`);
        return { row_no: idx + 2, external_ref: r.external_ref, employee_code: r.employee_code, employment_id: emp?.id ?? null, kind: r.kind, amount: r.amount, occurred_on: r.occurred_on, original_ref: r.original_ref || null, hold: ["true", "1", "x", "co", "có"].includes((r.hold ?? "").toLowerCase()), hold_reason: r.hold_reason || null, customer: r.customer || null, owner_from: r.owner_from || null, attribution_version: version, owner_change: ownerChange, injection_flags: flags, errors: errs };
      });
      const okRows = rows.filter((r) => !r.errors.length);
      if (body.mode === "preview") return { status: 200, body: { data: { mode: "preview", rows, counts: { total: rows.length, ok: okRows.length, errors: rows.length - okRows.length, flagged: rows.filter((r) => r.injection_flags.length).length } }, meta: ctx.meta() } };
      const fileHash = `sha256:${sha256(`${scheme.id}:${body.period}:${body.csv}`)}`;
      const prior = (await ctx.q("SELECT id FROM import_batches WHERE kind = 'crm_transactions' AND file_hash = $1 AND mapping_version = 'crm_generic_v1'", [fileHash]))[0];
      if (prior) throw new DomainError("CONFLICT", "Tệp này đã được nhập; không nhập lần hai", { context: { import_id: prior.id } });
      if (!okRows.length) throw new DomainError("VALIDATION_FAILED", "Không có dòng hợp lệ để ghi");
      const importId = newId("imp");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO import_batches (id, tenant_id, legal_entity_id, kind, file_name, file_hash, mapping_version, date_format, status, total_rows, ok_rows, error_rows, errors, preview, created_by, created_at, committed_at) VALUES ($1,$2,$3,'crm_transactions',$4,$5,'crm_generic_v1','YYYY-MM-DD',$6,$7,$8,$9,$10,'[]'::jsonb,$11,$12,$12)",
          [importId, ctx.tenant.id, e.id, body.file_name, fileHash, okRows.length === rows.length ? "committed" : "partial", rows.length, okRows.length, rows.length - okRows.length, JSON.stringify(rows.filter((r) => r.errors.length).map((r) => ({ row: r.row_no, errors: r.errors }))), ctx.user.id, now]);
        for (const r of okRows) {
          await q.query("INSERT INTO vp_source_transactions (id, tenant_id, legal_entity_id, scheme_id, external_ref, attribution_version, attribution_valid_from, attribution_reason, employment_id, txn_kind, amount, currency, period, occurred_on, original_ref, hold, hold_reason, customer_label, import_batch_id, injection_flags, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'VND',$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)",
            [newId("vpt"), ctx.tenant.id, e.id, scheme.id, r.external_ref, r.attribution_version, r.owner_change ? r.owner_from : `${body.period}-01`, r.owner_change ? "Đổi owner CRM (nhập từ tệp)" : null, r.employment_id, r.kind, r.amount, body.period, r.occurred_on, r.original_ref, r.hold, r.hold_reason, r.customer, importId, JSON.stringify(r.injection_flags), ctx.user.id, now]);
        }
        await ctx.audit(q, { action: "variable_pay.source_imported", object_type: "import_batch", object_id: importId, summary: `Nhập ${okRows.length}/${rows.length} giao dịch CRM cho ${scheme.code} kỳ ${body.period}` });
      });
      return { status: 201, body: { data: { mode: "commit", import_id: importId, rows, counts: { total: rows.length, ok: okRows.length, errors: rows.length - okRows.length, flagged: rows.filter((r) => r.injection_flags.length).length } }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true });
  });

  /** Mô phỏng thưởng/hoa hồng theo quy chế: giao dịch included/excluded có lý do; lưu kết quả + hash. */
  app.post("/api/v1/bonus-simulations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("variable_pay.manage", "variable_pay.approve");
    const e = ctx.requireEntity();
    return withIdempotency(req, reply, "POST /bonus-simulations", async () => {
      const body = zSim.parse(req.body ?? {});
      const Q = viaCtx(ctx);
      const scheme = (await loadSchemes(Q, e.id)).find((s) => s.id === body.scheme_id);
      if (!scheme) throw new DomainError("NOT_FOUND");
      if (scheme.status !== "active") throw new DomainError("VALIDATION_FAILED", "Quy chế chưa có hiệu lực", { fieldErrors: { scheme_id: "Quy chế không active" } });
      const sim = await simulate(ctx, Q, scheme, body.period, intersect(await visibleSet(ctx), body.employment_ids));
      const hash = simHash(scheme, body.period, sim);
      const id = newId("bsim");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO bonus_simulations (id, tenant_id, legal_entity_id, scheme_id, scheme_revision, period, params, results, totals, result_hash, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
          [id, ctx.tenant.id, e.id, scheme.id, scheme.revision, body.period, JSON.stringify({ employment_ids: body.employment_ids ?? null }), JSON.stringify({ kind: sim.kind, rows: sim.rows }), JSON.stringify(sim.totals), hash, ctx.user.id, now]);
        await ctx.audit(q, { action: "variable_pay.simulated", object_type: "bonus_simulation", object_id: id, summary: `Mô phỏng ${scheme.code} v${scheme.revision} kỳ ${body.period} (${sim.rows.length} người)` });
      });
      return { status: 201, body: { data: { id, scheme_id: scheme.id, scheme_revision: scheme.revision, period: body.period, kind: sim.kind, result_hash: hash, rows: sim.rows, totals: sim.totals }, meta: ctx.meta({ as_of: now, definition_version: `${scheme.code}@${scheme.revision}` }) } };
    }, { required: true });
  });

  app.get("/api/v1/bonus-simulations/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny(...VP_READ);
    const e = ctx.requireEntity();
    const { id } = req.params as { id: string };
    const s = (await ctx.q("SELECT id, scheme_id, scheme_revision, period, results, totals, result_hash, created_by, created_at FROM bonus_simulations WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
    if (!s) throw new DomainError("NOT_FOUND");
    const vis = await visibleSet(ctx);
    const res = s.results as { kind: string; rows: { employment_id: string }[] };
    return sendOk(reply, { id: s.id, scheme_id: s.scheme_id, scheme_revision: Number(s.scheme_revision), period: s.period, kind: res.kind, rows: vis ? res.rows.filter((r) => vis.has(r.employment_id)) : res.rows, totals: s.totals, result_hash: s.result_hash, created_at: iso(s.created_at) }, ctx.meta({ as_of: iso(s.created_at) }));
  });

  /** Gửi duyệt khoản biến đổi: từ kết quả mô phỏng (tạo earning 'earned') hoặc danh sách earning có sẵn. */
  app.post("/api/v1/variable-pay-approvals", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("variable_pay.manage");
    const e = ctx.requireEntity();
    return withIdempotency(req, reply, "POST /variable-pay-approvals", async () => {
      const body = zVpa.parse(req.body ?? {});
      if (!body.simulation_id === !body.earning_event_ids) throw new DomainError("VALIDATION_FAILED", "Chọn một trong hai: simulation_id hoặc earning_event_ids", { fieldErrors: { simulation_id: "Chọn một nguồn" } });
      const Q = viaCtx(ctx);
      const scheme = (await loadSchemes(Q, e.id)).find((s) => s.id === body.scheme_id);
      if (!scheme) throw new DomainError("NOT_FOUND");
      const vis = await visibleSet(ctx);
      const toCreate: { employment_id: string; employee_code: string; amount: string; category: string; refs: string[] }[] = [];
      const skipped: { employment_id: string; employee_code: string; reason: string }[] = [];
      let ids: string[] = [];
      if (body.simulation_id) {
        const s = (await ctx.q("SELECT id, scheme_id, period, result_hash FROM bonus_simulations WHERE id = $1 AND legal_entity_id = $2", [body.simulation_id, e.id]))[0];
        if (!s || s.scheme_id !== scheme.id || s.period !== body.period) throw new DomainError("NOT_FOUND");
        if (body.expected_simulation_hash && body.expected_simulation_hash !== s.result_hash) throw new DomainError("APPROVAL_STALE", "Kết quả mô phỏng bạn xem khác bản đã lưu");
        const fresh = await simulate(ctx, Q, scheme, body.period, vis);
        if (simHash(scheme, body.period, fresh) !== s.result_hash) throw new DomainError("APPROVAL_STALE", "Nguồn dữ liệu đã thay đổi sau khi mô phỏng; chạy lại mô phỏng trước khi gửi duyệt");
        if (fresh.kind === "commission") {
          for (const r of fresh.rows as CommissionRow[]) {
            if (r.status === "exists") skipped.push({ employment_id: r.employment_id, employee_code: r.employee_code, reason: `Đã có khoản ghi nhận ${r.existing!.event_id} (${r.existing!.state}); chênh lệch xử lý bằng điều chỉnh` });
            else if (r.status === "zero") skipped.push({ employment_id: r.employment_id, employee_code: r.employee_code, reason: "Không phát sinh hoa hồng" });
            else toCreate.push({ employment_id: r.employment_id, employee_code: r.employee_code, amount: r.total, category: D(r.total).lt(0) ? "adjustment" : "commission", refs: r.lines.filter((l) => l.decision !== "excluded").map((l) => l.ref) });
          }
        } else {
          for (const r of fresh.rows as KpiRow[]) {
            if (r.decision === "included" && (r.event_state === "earned" || r.event_state === "vested")) ids.push(r.event_id);
            else skipped.push({ employment_id: r.employment_id, employee_code: r.employee_code, reason: r.decision === "excluded" ? r.reason : `Khoản đã ở trạng thái ${r.event_state}` });
          }
        }
      } else {
        ids = [...new Set(body.earning_event_ids!)];
        const evs = await ctx.q("SELECT ee.id, ee.employment_id, ee.state, ee.scheme_id, ee.period, ee.vp_batch_id, b.status AS batch_status FROM earning_events ee JOIN employments em ON em.id = ee.employment_id LEFT JOIN variable_pay_batches b ON b.id = ee.vp_batch_id WHERE ee.id = ANY($1) AND em.legal_entity_id = $2", [ids, e.id]);
        if (evs.length !== ids.length || evs.some((x) => vis && !vis.has(x.employment_id))) throw new DomainError("NOT_FOUND");
        for (const x of evs) {
          if (x.scheme_id !== scheme.id || x.period !== body.period) throw new DomainError("VALIDATION_FAILED", `Khoản ${x.id} không thuộc quy chế/kỳ đã chọn`);
          if (x.state !== "earned" && x.state !== "vested") throw new DomainError("CONFLICT", `Khoản ${x.id} đang ở trạng thái ${x.state}; chỉ duyệt khoản earned/vested`);
          if (x.vp_batch_id && x.batch_status === "pending") throw new DomainError("CONFLICT", `Khoản ${x.id} đã nằm trong lô chờ duyệt khác`);
        }
        if (scheme.kind === "kpi_bonus") {
          const sim = await simulateKpi(ctx, Q, scheme, body.period, vis);
          const bad = sim.rows.filter((r) => ids.includes(r.event_id) && r.decision !== "included");
          if (bad.length) throw new DomainError("VALIDATION_FAILED", `Thưởng KPI chỉ duyệt khi scorecard đã chốt (final): ${bad.map((b) => `${b.employee_code} (${b.reason})`).join("; ")}`, { context: { excluded: bad.map((b) => b.event_id) } });
        }
      }
      if (!ids.length && !toCreate.length) throw new DomainError("VALIDATION_FAILED", "Không có khoản đủ điều kiện để gửi duyệt", { context: { skipped } });
      const batchId = newId("vpb");
      const now = ctx.nowIso();
      await ctx.visibleEmploymentIds();
      const result = await ctx.tx(async (q: Queryable) => {
        for (const c of toCreate) {
          const id = newId("ee");
          const r = await q.query("INSERT INTO earning_events (id, tenant_id, employment_id, scheme_id, period, code, label, category, source_ref, amount, currency, state, taxable, insurable, attribution_version, created_at, version, simulation_id, source_txn_refs) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'VND','earned',true,false,1,$11,1,$12,$13) ON CONFLICT DO NOTHING RETURNING id",
            [id, ctx.tenant.id, c.employment_id, scheme.id, body.period, scheme.code, `${scheme.name} ${periodLabel(body.period)}`, c.category, `${scheme.code}:${body.period}:${c.employee_code}`, c.amount, now, body.simulation_id ?? null, c.refs]);
          if (r.rows.length) ids.push(id);
          else skipped.push({ employment_id: c.employment_id, employee_code: c.employee_code, reason: "Khoản đã được ghi nhận trước đó (chống trùng theo mã nguồn)" });
        }
        if (!ids.length) throw new DomainError("CONFLICT", "Các khoản đã được ghi nhận trước đó");
        const snap = await snapshotOf(viaTx(q), ids);
        await q.query("INSERT INTO variable_pay_batches (id, tenant_id, legal_entity_id, scheme_id, period, payout_period, simulation_id, earning_event_ids, snapshot, snapshot_hash, total_amount, item_count, status, note, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'pending',$13,$14,$15,1)",
          [batchId, ctx.tenant.id, e.id, scheme.id, body.period, body.payout_period, body.simulation_id ?? null, snap.rows.map((r) => r.id), JSON.stringify(snap.rows), snap.hash, snap.total, snap.rows.length, body.note ?? null, ctx.user.id, now]);
        await q.query("UPDATE earning_events SET vp_batch_id = $2 WHERE id = ANY($1)", [snap.rows.map((r) => r.id), batchId]);
        const approvalId = await createApproval(ctx, q, { kind: "variable_pay", subject_type: "variable_pay_batch", subject_id: batchId, subject_hash: snap.hash, totals_hash: totalsHash({ total: snap.total, count: snap.rows.length }), title: `Duyệt ${scheme.name} ${periodLabel(body.period)}`, summary: `${snap.rows.length} khoản, kỳ chi ${periodLabel(body.payout_period)}${body.note ? `. ${body.note}` : ""}`, assignee_role: "final_approver", due_at: addMinutesIso(ctx, 3 * 24 * 60), expires_at: addMinutesIso(ctx, 7 * 24 * 60) });
        await q.query("UPDATE variable_pay_batches SET approval_id = $2 WHERE id = $1", [batchId, approvalId]);
        await ctx.audit(q, { action: "variable_pay.approval_requested", object_type: "variable_pay_batch", object_id: batchId, summary: `Gửi duyệt ${snap.rows.length} khoản ${scheme.code} kỳ ${body.period}, kỳ chi ${body.payout_period}` });
        await ctx.outbox(q, { aggregate_type: "variable_pay_batch", aggregate_id: batchId, type: "VariablePayApprovalRequested", payload: { batch_id: batchId, approval_id: approvalId, snapshot_hash: snap.hash } });
        return { approvalId, snap };
      });
      return { status: 201, body: { data: { batch_id: batchId, approval_id: result.approvalId, subject_hash: result.snap.hash, item_count: result.snap.rows.length, total_amount: result.snap.total, state: "pending", skipped, in_payable: false }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true });
  });

  /** Quyết định duyệt lô khoản biến đổi (người duyệt cuối, step-up; gọi decideApproval). */
  app.post("/api/v1/variable-pay-approvals/:id/decide", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("variable_pay.approve");
    const e = ctx.requireEntity();
    ctx.requireStepUp();
    return withIdempotency(req, reply, "POST /variable-pay-approvals/:id/decide", async () => {
      const { id } = req.params as { id: string };
      const body = zDecide.parse(req.body ?? {});
      const b = (await ctx.q<{ approval_id: string | null }>("SELECT approval_id FROM variable_pay_batches WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!b || !b.approval_id) throw new DomainError("NOT_FOUND");
      await ctx.visibleEmploymentIds();
      const res = await ctx.tx((q) => decideApproval(ctx, q, b.approval_id!, { decision: body.decision, reason: body.reason ?? null, expected_subject_hash: body.expected_subject_hash }));
      return { status: 200, body: { data: { batch_id: id, approval: { id: res.approval.id, state: res.approval.state }, result: res.result ?? null }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true });
  });
}
