/**
 * G4 · S22 Bộ quy tắc thuế và BH (rule pack versioned).
 * - Nguồn R03-R06, đối tượng, hiệu lực, basis (ngày trả hoặc kỳ hưởng). Chọn pack theo basis (T056).
 * - Validate: chạy regression cases bằng engine + kiểm tra đủ nguồn/đối tượng; thiếu → needs_review, chặn live (rp_vn_2027_draft).
 * - Kích hoạt theo ngày: người lập gửi → approval rule_pack cho người rà soát KHÁC người lập; verified=false → không kích hoạt.
 * - Thay pack không tự chạy lại kỳ đã khoá. Agent chỉ cảnh báo thay đổi nguồn, không ban hành cách hiểu pháp lý.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { D, assertTransition, calculatePayroll, dstr, newId, selectRulePack, toPolicy, toRulePack, type PayrollCalcInput, type RulePackData } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import { createApproval, decideApproval, registerApprovalHandler } from "../../lib/approvals";
import { RULE_PACK_SELECTABLE, monthBounds, toPackRow } from "./g4-calc";
import { notFound, userNames, zDate, zDecimal, zId, zMoneyPos, zPeriod, zRate } from "./g4-shared";

const ymdOf = (v: unknown) => (v ? String(iso(v)).slice(0, 10) : null);

export function packHash(p: Record<string, any>): string {
  return `rp:${hashPayload({ data: p.data, sources: p.sources ?? [], subject_scope: p.subject_scope ?? {}, effective_from: ymdOf(p.effective_from), effective_to: ymdOf(p.effective_to), basis: p.basis, activate_from: ymdOf(p.activate_from), regression_cases: p.regression_cases ?? [] }).slice(0, 40)}`;
}

/** Thiếu gì để được coi là đủ hồ sơ (nguồn, đối tượng, regression). */
export function completenessOf(p: Record<string, any>): { ok: boolean; missing: string[] } {
  const missing: string[] = [];
  const sources = (p.sources ?? []) as { url?: string }[];
  if (!sources.length || sources.some((s) => !s.url)) missing.push("Nguồn văn bản (URL, ngày kiểm tra)");
  const scope = (p.subject_scope ?? {}) as Record<string, unknown>;
  if (!scope.residency && !(Array.isArray(scope.contract) && scope.contract.length)) missing.push("Đối tượng áp dụng (cư trú, loại hợp đồng)");
  if (!((p.regression_cases ?? []) as unknown[]).length) missing.push("Bộ regression cases");
  if (!p.effective_from) missing.push("Ngày hiệu lực");
  return { ok: missing.length === 0, missing };
}

/** Chạy regression case qua engine thật: thu nhập tính thuế mục tiêu → PIT theo biểu thuế của pack. */
function runCases(pack: Record<string, any>): { name: string; taxable_income: string; expected_pit: string; actual_pit: string | null; status: "pass" | "fail"; error?: string }[] {
  const rp = toRulePack(toPackRow(pack));
  const cases = (pack.regression_cases ?? []) as { name: string; taxable_income: string; expected_pit: string }[];
  return cases.map((c) => {
    try {
      const base = D(c.taxable_income).plus(rp.pit.personal_relief);
      const input: PayrollCalcInput = {
        employment_id: "regression",
        employee_code: "REGRESSION",
        period: { from: "2026-01-01", to: "2026-01-02", payment_date: rp.effective_from },
        calc_mode: "demo",
        policy: toPolicy({ id: "pol_regression", revision: 1, strategy: "monthly_calendar", divisor_days: null, minutes_per_day: 480, rounding: { stage: "line", unit: "1", mode: "half_up" }, ot_base: "base_only" }),
        rule_pack: { ...rp, status: "validated", verified: rp.verified } as RulePackData,
        comp_segments: [{ id: "reg", from: "2026-01-01", to: null, pay_basis: "monthly", base: dstr(base), allowances: [] }],
        standard_days: [{ date: "2026-01-01", standard_minutes: 480 }],
        time_days: [{ date: "2026-01-01", standard_minutes: 480, paid_minutes: 480, unpaid_minutes: 0, night_regular_minutes: 0, ot: [] }],
        variable_items: [],
        statutory: { resident: true, dependants: 0, insurance: { mode: "not_applicable", reason: "regression" }, pit: { mode: "progressive" } },
        time_source: { snapshot_id: null, locked: true },
        calc_scope: "full"
      };
      const r = calculatePayroll(input);
      return { name: c.name, taxable_income: c.taxable_income, expected_pit: c.expected_pit, actual_pit: r.totals.pit, status: D(r.totals.pit).eq(c.expected_pit) && D(r.totals.taxable_income).eq(c.taxable_income) ? "pass" : "fail" };
    } catch (e) {
      return { name: c.name, taxable_income: c.taxable_income, expected_pit: c.expected_pit, actual_pit: null, status: "fail", error: (e as Error).message };
    }
  });
}

/** Kiểm tra cấu trúc dữ liệu pack (bậc tăng dần, tỷ lệ hợp lệ). */
function structuralIssues(data: Record<string, any>): string[] {
  const out: string[] = [];
  const br = (data?.pit?.brackets ?? []) as { upto: string | null; rate: string }[];
  if (!br.length) out.push("Thiếu biểu thuế luỹ tiến");
  let prev = D(0);
  br.forEach((b, i) => {
    if (D(b.rate).lt(0) || D(b.rate).gt(1)) out.push(`Bậc ${i + 1}: thuế suất ngoài [0, 1]`);
    if (b.upto === null && i !== br.length - 1) out.push(`Bậc ${i + 1}: chỉ bậc cuối được không giới hạn`);
    if (b.upto !== null) {
      if (D(b.upto).lte(prev)) out.push(`Bậc ${i + 1}: ngưỡng phải tăng dần`);
      prev = D(b.upto);
    }
  });
  if (br.length && br[br.length - 1].upto !== null) out.push("Bậc cuối phải không giới hạn (upto = null)");
  for (const k of ["employee", "employer"]) for (const r of (data?.insurance?.[k] ?? []) as { code: string; rate: string }[]) if (D(r.rate).lt(0) || D(r.rate).gt(0.5)) out.push(`BH ${k} ${r.code}: tỷ lệ bất thường`);
  if (D(data?.pit?.personal_relief ?? "0").lte(0)) out.push("Giảm trừ bản thân phải dương");
  return out;
}

/** Danh sách quy tắc hiển thị theo tab (không bịa tỷ lệ: mục chưa có dữ liệu ghi rõ thiếu). */
function derivedRules(p: Record<string, any>) {
  const d = p.data ?? {};
  const subject = (p.subject_scope?.residency === "resident" ? "Cá nhân cư trú" : p.subject_scope?.residency === "non_resident" ? "Cá nhân không cư trú" : p.subject_scope?.residency ? "Mọi đối tượng" : "Chưa xác định");
  const status = p.verified ? "Đã xác minh" : "Cần chuyên viên xác minh";
  const eff = ymdOf(p.effective_from);
  const rows: { tab: string; code: string; name: string; value: string | null; subject: string; effective_from: string | null; basis: string; status: string; source_ref: string | null }[] = [];
  const src = (ref: string) => ((p.sources ?? []) as { ref: string }[]).some((s) => s.ref === ref) ? ref : null;
  let n = 0;
  const add = (tab: string, prefix: string, name: string, value: string | null, ref: string) => rows.push({ tab, code: `${prefix}-${String(++n).padStart(2, "0")}`, name, value, subject, effective_from: eff, basis: p.basis === "payment_date" ? "Theo ngày chi trả" : "Theo kỳ hưởng", status, source_ref: src(ref) });
  add("pit", "TNCN", "Giảm trừ bản thân / tháng", d.pit?.personal_relief ?? null, "R03");
  add("pit", "TNCN", "Giảm trừ mỗi người phụ thuộc / tháng", d.pit?.dependant_relief ?? null, "R03");
  ((d.pit?.brackets ?? []) as { upto: string | null; rate: string }[]).forEach((b, i) => add("pit", "TNCN", `Bậc ${i + 1}${b.upto ? ` đến ${b.upto}` : " trở lên"}`, b.rate, "R04"));
  add("pit", "TNCN", "Thuế suất người không cư trú", d.pit?.non_resident_rate ?? null, "R04");
  add("pit", "TNCN", "Phần chênh lệch tiền OT không tính thuế", d.pit?.ot_premium_exempt ? "Có" : "Không", "R03");
  n = 0;
  for (const code of ["BHXH", "BHYT", "BHTN"]) {
    const tab = code.toLowerCase();
    const ee = ((d.insurance?.employee ?? []) as { code: string; rate: string }[]).find((x) => x.code === code);
    const er = ((d.insurance?.employer ?? []) as { code: string; rate: string }[]).find((x) => x.code === code);
    n = 0;
    add(tab, code, "Tỷ lệ người lao động", ee?.rate ?? null, "R05");
    add(tab, code, "Tỷ lệ doanh nghiệp", er?.rate ?? null, "R05");
    add(tab, code, "Trần nền đóng / tháng", d.insurance?.base_cap ?? null, "R05");
    add(tab, code, "Sàn nền đóng / tháng", d.insurance?.base_floor ?? null, "R06");
  }
  n = 0;
  add("min_wage", "LTT", "Lương tối thiểu theo địa bàn", null, "R06");
  return rows;
}

async function packViews(ctx: Ctx, rows: Record<string, any>[]) {
  const ids = rows.map((r) => r.id);
  const approvals = ids.length ? await ctx.q("SELECT id, subject_id, state, stage, subject_hash, requested_by, created_at FROM approval_requests WHERE kind = 'rule_pack' AND subject_id = ANY($1) ORDER BY created_at DESC", [ids]) : [];
  const vals = ids.length ? await ctx.q("SELECT id, rule_pack_id, revision, passed, failed, outcome, completeness, ran_by, ran_at FROM rule_pack_validations WHERE rule_pack_id = ANY($1) ORDER BY ran_at DESC", [ids]) : [];
  const used = ids.length ? await ctx.q<{ id: string; n: number }>("SELECT x AS id, count(*)::int AS n FROM payroll_runs r, unnest(r.rule_pack_ids) x WHERE r.status = 'locked' AND x = ANY($1) GROUP BY x", [ids]) : [];
  const names = await userNames(ctx, [...rows.flatMap((r) => [r.created_by, r.reviewed_by, r.activated_by]), ...vals.map((v) => v.ran_by), ...approvals.map((a) => a.requested_by)]);
  return rows.map((r) => {
    const comp = completenessOf(r);
    const vr = (r.validation_result ?? null) as { passed?: number; failed?: number } | null;
    const pending = approvals.find((a) => a.subject_id === r.id && a.state === "pending") ?? null;
    const reasons: string[] = [];
    if (!["validated", "reviewed"].includes(r.status)) reasons.push(r.status === "needs_review" ? "Cần xem xét: thiếu nguồn/đối tượng hoặc regression chưa đạt" : r.status === "active" ? "Đang hiệu lực" : r.status === "retired" ? "Đã ngừng dùng" : "Chưa validate");
    if (!comp.ok) reasons.push(`Thiếu: ${comp.missing.join(", ")}`);
    if (!vr || !vr.passed || (vr.failed ?? 0) > 0) reasons.push("Regression chưa đạt");
    if (!r.verified) reasons.push("Chưa được chuyên viên xác minh (bộ minh hoạ chỉ chạy demo có nhãn)");
    if (pending) reasons.push("Đang chờ người rà soát");
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      revision: r.revision,
      jurisdiction: r.jurisdiction,
      status: r.status,
      verified: r.verified,
      demo_only: r.demo_only,
      badge: r.verified ? null : "Chưa xác minh, chỉ minh hoạ",
      effective_from: ymdOf(r.effective_from),
      effective_to: ymdOf(r.effective_to),
      activate_from: ymdOf(r.activate_from),
      basis: r.basis,
      data: r.data,
      sources: r.sources ?? [],
      subject_scope: r.subject_scope ?? {},
      regression_cases: r.regression_cases ?? [],
      validation_result: r.validation_result,
      completeness: comp,
      structural_issues: structuralIssues(r.data),
      rules: derivedRules(r),
      created_by: { id: r.created_by, name: names.get(r.created_by) ?? r.created_by },
      reviewed_by: r.reviewed_by ? { id: r.reviewed_by, name: names.get(r.reviewed_by) ?? r.reviewed_by } : null,
      reviewed_at: iso(r.reviewed_at),
      activated_by: r.activated_by ? { id: r.activated_by, name: names.get(r.activated_by) ?? r.activated_by } : null,
      activated_at: iso(r.activated_at),
      created_at: iso(r.created_at),
      version: r.version,
      base_pack_id: r.base_pack_id ?? null,
      change_note: r.change_note ?? null,
      content_hash: packHash(r),
      pending_approval: pending ? { id: pending.id, subject_hash: pending.subject_hash, requested_by: names.get(pending.requested_by) ?? pending.requested_by, requested_by_id: pending.requested_by } : null,
      validations: vals.filter((v) => v.rule_pack_id === r.id).slice(0, 5).map((v) => ({ id: v.id, revision: v.revision, passed: v.passed, failed: v.failed, outcome: v.outcome, completeness: v.completeness, ran_by: names.get(v.ran_by) ?? v.ran_by, ran_at: iso(v.ran_at) })),
      used_by_locked_runs: used.find((u) => u.id === r.id)?.n ?? 0,
      activation: { allowed: reasons.length === 0, reasons }
    };
  });
}

registerApprovalHandler("rule_pack", {
  permission: "rulepack.review",
  currentHash: async (_ctx, q, a) => {
    const p = (await q.query("SELECT * FROM rule_packs WHERE id = $1", [a.subject_id])).rows[0];
    return p ? packHash(p) : null;
  },
  validate: async (ctx, q, a, d) => {
    const p = (await q.query("SELECT * FROM rule_packs WHERE id = $1", [a.subject_id])).rows[0];
    if (!p) throw new DomainError("NOT_FOUND");
    if (p.created_by === ctx.user.id) throw new DomainError("SEGREGATION_VIOLATION", "Người lập bộ quy tắc không được tự rà soát");
    if (d.decision !== "approved") return;
    if (!p.verified) throw new DomainError("RULE_PACK_UNVERIFIED", "Bộ quy tắc chưa được chuyên viên xác minh; không kích hoạt");
    if (!["validated", "reviewed"].includes(p.status)) throw new DomainError("CONFLICT", `Bộ quy tắc đang ở trạng thái ${p.status}`);
    if (!completenessOf(p).ok) throw new DomainError("RULE_PACK_UNVERIFIED", "Thiếu nguồn hoặc đối tượng áp dụng");
  },
  apply: async (ctx, q, a, d) => {
    const p = (await q.query("SELECT * FROM rule_packs WHERE id = $1", [a.subject_id])).rows[0];
    const now = ctx.nowIso();
    if (d.decision !== "approved") {
      await ctx.audit(q, { action: "rule_pack.review_rejected", object_type: "rule_pack", object_id: p.id, summary: `Từ chối kích hoạt ${p.id} r${p.revision}`, reason: d.reason ?? null });
      return { rule_pack_id: p.id, status: p.status };
    }
    let status = p.status as string;
    if (status === "validated") {
      assertTransition("rule_pack", "validated", "reviewed");
      status = "reviewed";
    }
    assertTransition("rule_pack", status, "active");
    const from = ymdOf(p.activate_from) ?? ymdOf(p.effective_from)!;
    await q.query("UPDATE rule_packs SET status = 'active', reviewed_by = $2, reviewed_at = $3, activated_by = $4, activated_at = $3, effective_from = $5, version = version + 1 WHERE id = $1", [p.id, ctx.user.id, now, a.requested_by, from]);
    // Pack cũ cùng mã: đóng hiệu lực tại ngày kích hoạt; KHÔNG chạy lại kỳ đã khoá (kỳ đã khoá giữ id@revision cũ)
    await q.query("UPDATE rule_packs SET effective_to = $3, version = version + 1 WHERE code = $1 AND id <> $2 AND status = 'active' AND effective_from < $3 AND (effective_to IS NULL OR effective_to > $3)", [p.code, p.id, from]);
    const toRetire = (await q.query<{ id: string }>("SELECT id FROM rule_packs WHERE code = $1 AND id <> $2 AND status = 'active' AND effective_from >= $3", [p.code, p.id, from])).rows;
    for (const r of toRetire) {
      assertTransition("rule_pack", "active", "retired");
      await q.query("UPDATE rule_packs SET status = 'retired', version = version + 1 WHERE id = $1", [r.id]);
    }
    await ctx.outbox(q, { aggregate_type: "rule_pack", aggregate_id: p.id, type: "RulePackActivated", payload: { rule_pack_id: p.id, revision: p.revision, activate_from: from, recalculated_locked_runs: 0 } });
    return { rule_pack_id: p.id, status: "active", activate_from: from, locked_runs_recalculated: 0 };
  }
});

const zSource = z.strictObject({ ref: z.string().trim().min(2).max(20), title: z.string().trim().min(3).max(300), url: z.string().trim().regex(/^https:\/\/[^\s]+$/, "URL https"), checked_at: zDate });
const zInsRate = z.strictObject({ code: z.string().regex(/^[A-Z]{2,10}$/), label: z.string().trim().min(2).max(80), rate: zRate });
const zPackVersion = z.strictObject({
  base_pack_id: zId,
  name: z.string().trim().min(5).max(200),
  effective_from: zDate,
  effective_to: zDate.nullable().optional(),
  basis: z.enum(["payment_date", "earning_period"]),
  change_note: z.string().trim().min(5).max(2000),
  sources: z.array(zSource).max(20),
  subject_scope: z.strictObject({ residency: z.enum(["resident", "non_resident", "all"]).optional(), contract: z.array(z.string().max(40)).max(10).optional(), note: z.string().max(500).optional() }),
  changes: z.strictObject({
    personal_relief: zMoneyPos.optional(),
    dependant_relief: zMoneyPos.optional(),
    brackets: z.array(z.strictObject({ upto: zMoneyPos.nullable(), rate: zRate })).min(1).max(10).optional(),
    non_resident_rate: zRate.optional(),
    insurance_base_cap: zMoneyPos.nullable().optional(),
    insurance_base_floor: zMoneyPos.nullable().optional(),
    insurance_employee: z.array(zInsRate).max(6).optional(),
    insurance_employer: z.array(zInsRate).max(6).optional(),
    overtime: z.strictObject({ weekday: zDecimal, weekend: zDecimal, holiday: zDecimal, night_premium: zDecimal, night_ot_extra: zDecimal }).optional()
  }).optional(),
  regression_cases: z.array(z.strictObject({ name: z.string().trim().min(3).max(200), taxable_income: zMoneyPos, expected_pit: zMoneyPos })).max(30).optional()
});

export async function registerRules(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/rule-packs", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("rulepack.manage", "rulepack.review", "statutory.read", "payroll.read");
    const rows = await ctx.q("SELECT * FROM rule_packs ORDER BY code, revision DESC");
    const data = await packViews(ctx, rows);
    const connectors = await ctx.q("SELECT id, kind, name, status, verified FROM connectors WHERE kind IN ('tax','insurance')");
    return sendOk(reply, { packs: data, connectors, agent_rule: "Agent không tự thay luật hoặc tỷ lệ; chỉ cảnh báo thay đổi nguồn có chứng cứ. Profile chưa kiểm chứng chặn tính lương live." }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", warnings: data.some((p) => !p.verified) ? ["Các bộ quy tắc là dữ liệu minh hoạ chưa xác minh; không dùng cho chạy thật"] : [] }));
  });

  /** Chọn pack theo basis (ngày trả hoặc kỳ hưởng) cho một kỳ: dùng cho so sánh và giải thích chuyển tiếp (T056). */
  app.get("/api/v1/rule-packs/resolve", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("rulepack.manage", "rulepack.review", "statutory.read", "payroll.read");
    const f = z.object({ period: zPeriod, payment_date: zDate }).parse(req.query ?? {});
    const b = monthBounds(f.period);
    const packs = (await ctx.q("SELECT id, name, revision, status, verified, jurisdiction, effective_from, effective_to, basis, data, sources FROM rule_packs")).map((r) => ({ ...toPackRow(r), name: r.name, sources: r.sources }));
    const sel = selectRulePack(packs, { to: b.toExcl, payment_date: f.payment_date }, { allowStatuses: RULE_PACK_SELECTABLE });
    const lastEarning = b.last;
    return sendOk(reply, {
      period: f.period,
      payment_date: f.payment_date,
      selected: sel ? { id: sel.id, name: (sel as unknown as { name: string }).name, revision: sel.revision, status: sel.status, verified: sel.verified, basis: sel.basis, basis_date: sel.basis === "payment_date" ? f.payment_date : lastEarning, effective_from: sel.effective_from, effective_to: sel.effective_to, brackets: (sel.data as { pit: { brackets: unknown } }).pit.brackets, sources: (sel as unknown as { sources: unknown }).sources } : null,
      candidates: packs.filter((p) => RULE_PACK_SELECTABLE.includes(p.status)).map((p) => ({ id: p.id, revision: p.revision, status: p.status, basis: p.basis, effective_from: p.effective_from, effective_to: p.effective_to })),
      note: "Bộ quy tắc chọn theo basis của từng bộ: ngày chi trả hoặc ngày cuối kỳ hưởng; giữ nguồn và phiên bản"
    }, ctx.meta({ as_of: ctx.nowIso(), missing_reasons: sel ? undefined : { selected: "Không có bộ quy tắc hiệu lực tại ngày này" } }));
  });

  app.post("/api/v1/rule-pack-versions", async (req, reply) =>
    withIdempotency(req, reply, "POST /rule-pack-versions", async () => {
      const ctx = req.ctx;
      ctx.require("rulepack.manage");
      const body = zPackVersion.parse(req.body ?? {});
      const base = (await ctx.q("SELECT * FROM rule_packs WHERE id = $1", [body.base_pack_id]))[0];
      if (!base) throw new DomainError("VALIDATION_FAILED", "Không tìm thấy bộ quy tắc gốc", { fieldErrors: { base_pack_id: "Không tìm thấy" } });
      if (body.effective_to && body.effective_to <= body.effective_from) throw new DomainError("TEMPORAL_OVERLAP", "Ngày kết thúc phải sau ngày hiệu lực", { fieldErrors: { effective_to: "Không hợp lệ" } });
      const c = body.changes ?? {};
      const bd = base.data as Record<string, any>;
      const data = {
        pit: { ...bd.pit, ...(c.personal_relief ? { personal_relief: c.personal_relief } : {}), ...(c.dependant_relief ? { dependant_relief: c.dependant_relief } : {}), ...(c.brackets ? { brackets: c.brackets } : {}), ...(c.non_resident_rate ? { non_resident_rate: c.non_resident_rate } : {}) },
        insurance: { ...bd.insurance, ...(c.insurance_base_cap !== undefined ? { base_cap: c.insurance_base_cap } : {}), ...(c.insurance_base_floor !== undefined ? { base_floor: c.insurance_base_floor } : {}), ...(c.insurance_employee ? { employee: c.insurance_employee } : {}), ...(c.insurance_employer ? { employer: c.insurance_employer } : {}) },
        overtime: c.overtime ?? bd.overtime
      };
      const structural = structuralIssues(data);
      if (structural.length) throw new DomainError("VALIDATION_FAILED", "Dữ liệu bộ quy tắc không hợp lệ", { fieldErrors: { changes: structural.join("; ") } });
      const id = newId("rp");
      const row = { sources: body.sources, subject_scope: body.subject_scope, regression_cases: body.regression_cases ?? [], effective_from: body.effective_from };
      const comp = completenessOf(row);
      const status = comp.ok ? "draft" : "needs_review";
      return ctx.tx(async (q) => {
        const max = (await q.query<{ v: number | null }>("SELECT max(revision)::int AS v FROM rule_packs WHERE code = $1", [base.code])).rows[0]?.v ?? 0;
        const revision = Number(max) + 1;
        await q.query(
          `INSERT INTO rule_packs (id, tenant_id, jurisdiction, code, name, revision, status, verified, demo_only, effective_from, effective_to, basis, data, sources, subject_scope, regression_cases, validation_result, created_by, created_at, version, base_pack_id, change_note)
           VALUES ($1,$2,$3,$4,$5,$6,$7,false,$8,$9,$10,$11,$12,$13,$14,$15,NULL,$16,$17,1,$18,$19)`,
          [id, ctx.tenant.id, base.jurisdiction, base.code, body.name, revision, status, ctx.tenant.is_demo, body.effective_from, body.effective_to ?? null, body.basis, JSON.stringify(data), JSON.stringify(body.sources), JSON.stringify(body.subject_scope), JSON.stringify(body.regression_cases ?? []), ctx.user.id, ctx.nowIso(), base.id, body.change_note]
        );
        await ctx.audit(q, { action: "rule_pack.drafted", object_type: "rule_pack", object_id: id, summary: `Nạp phiên bản ${base.code} r${revision} (${status === "needs_review" ? "cần xem xét" : "nháp"})`, reason: body.change_note });
        return { status: 201, body: { data: { id, code: base.code, revision, status, completeness: comp }, meta: ctx.meta({ warnings: comp.ok ? [] : [`Thiếu ${comp.missing.join(", ")}: trạng thái cần xem xét, chặn tính lương`] }) } };
      });
    }, { required: true })
  );

  app.post("/api/v1/rule-packs/:id/validate", async (req, reply) =>
    withIdempotency(req, reply, "POST /rule-packs/:id/validate", async () => {
      const ctx = req.ctx;
      ctx.requireAny("rulepack.manage", "rulepack.review");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const p = (await ctx.q("SELECT * FROM rule_packs WHERE id = $1", [id]))[0];
      if (!p) notFound();
      assertVersion(p.version, body.expected_version, "Bộ quy tắc");
      const cases = runCases(p);
      const structural = structuralIssues(p.data);
      const comp = completenessOf(p);
      const passed = cases.filter((c) => c.status === "pass").length;
      const failed = cases.filter((c) => c.status === "fail").length + structural.length;
      const ok = comp.ok && failed === 0 && passed > 0;
      const informational = ["reviewed", "active", "retired"].includes(p.status);
      const outcome = informational ? "informational" : ok ? "validated" : "needs_review";
      const now = ctx.nowIso();
      return ctx.tx(async (q) => {
        let status = p.status as string;
        if (!informational) {
          if (ok && status !== "validated") {
            if (status === "needs_review") { assertTransition("rule_pack", "needs_review", "draft"); status = "draft"; }
            assertTransition("rule_pack", status, "validated");
            status = "validated";
          } else if (!ok && status !== "needs_review") {
            assertTransition("rule_pack", status, "needs_review");
            status = "needs_review";
          }
        }
        const vr = { passed, failed, ran_at: now, note: ok ? "Regression đạt, đủ nguồn và đối tượng (chỉ kiểm tra số học, không phải xác minh pháp lý)" : `Chưa đạt: ${[...comp.missing, ...structural, ...cases.filter((c) => c.status === "fail").map((c) => `case ${c.name}`)].join("; ") || "chưa có regression case"}` };
        await q.query("UPDATE rule_packs SET status = $2, validation_result = $3, version = version + 1 WHERE id = $1", [id, status, JSON.stringify(vr)]);
        const vid = newId("rpv");
        await q.query("INSERT INTO rule_pack_validations (id, tenant_id, rule_pack_id, revision, cases, passed, failed, completeness, outcome, ran_by, ran_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [vid, ctx.tenant.id, id, p.revision, JSON.stringify({ cases, structural }), passed, failed, JSON.stringify(comp), outcome, ctx.user.id, now]);
        await ctx.audit(q, { action: "rule_pack.validated", object_type: "rule_pack", object_id: id, summary: `Validate ${p.code} r${p.revision}: ${passed} đạt, ${failed} lỗi → ${status}` });
        return { status: 200, body: { data: { id, status, outcome, passed, failed, cases, structural_issues: structural, completeness: comp, validation_id: vid }, meta: ctx.meta() } };
      });
    }, { required: true })
  );

  app.post("/api/v1/rule-packs/:id/activate", async (req, reply) =>
    withIdempotency(req, reply, "POST /rule-packs/:id/activate", async () => {
      const ctx = req.ctx;
      ctx.require("rulepack.manage");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: z.number().int().min(1), activate_from: zDate, reason: z.string().trim().min(5).max(2000) }).parse(req.body ?? {});
      const p = (await ctx.q("SELECT * FROM rule_packs WHERE id = $1", [id]))[0];
      if (!p) notFound();
      assertVersion(p.version, body.expected_version, "Bộ quy tắc");
      const comp = completenessOf(p);
      if (p.status === "needs_review" || p.status === "draft" || !comp.ok) throw new DomainError("RULE_PACK_UNVERIFIED", `Bộ quy tắc chưa đủ điều kiện kích hoạt${comp.ok ? " (chưa validate đạt)" : `: thiếu ${comp.missing.join(", ")}`}`, { context: { status: p.status, missing: comp.missing } });
      if (!["validated", "reviewed"].includes(p.status)) throw new DomainError("CONFLICT", `Bộ quy tắc đang ở trạng thái ${p.status}`);
      const vr = (p.validation_result ?? {}) as { passed?: number; failed?: number };
      if (!vr.passed || (vr.failed ?? 0) > 0) throw new DomainError("BLOCKERS_OPEN", "Regression chưa đạt; chạy validate trước khi kích hoạt");
      if (!p.verified) throw new DomainError("RULE_PACK_UNVERIFIED", "Cần chuyên viên xác minh nguồn, đối tượng và hiệu lực trước khi kích hoạt; bộ minh hoạ chỉ chạy demo có nhãn");
      const minDate = [ymdOf(p.effective_from)!, ctx.today()].sort()[1];
      if (body.activate_from < minDate) throw new DomainError("VALIDATION_FAILED", "Không kích hoạt hồi tố: ngày kích hoạt phải từ hôm nay và từ ngày hiệu lực của bộ", { fieldErrors: { activate_from: `Từ ${minDate}` } });
      const pending = await ctx.q("SELECT id FROM approval_requests WHERE kind = 'rule_pack' AND subject_id = $1 AND state = 'pending'", [id]);
      if (pending.length) throw new DomainError("CONFLICT", "Đang chờ người rà soát", { context: { approval_id: pending[0].id } });
      return ctx.tx(async (q) => {
        await q.query("UPDATE rule_packs SET activate_from = $2, version = version + 1 WHERE id = $1", [id, body.activate_from]);
        const fresh = (await q.query("SELECT * FROM rule_packs WHERE id = $1", [id])).rows[0];
        const hash = packHash(fresh);
        const apr = await createApproval(ctx, q, { kind: "rule_pack", subject_type: "rule_pack", subject_id: id, subject_version: fresh.version, subject_hash: hash, title: `Rà soát và kích hoạt ${p.name} (r${p.revision}) từ ${body.activate_from}`, summary: body.reason, assignee_role: "checker", stage: "review", due_at: new Date(ctx.now().getTime() + 5 * 86_400_000).toISOString(), expires_at: new Date(ctx.now().getTime() + 14 * 86_400_000).toISOString() });
        await ctx.audit(q, { action: "rule_pack.activation_requested", object_type: "rule_pack", object_id: id, summary: `Gửi rà soát kích hoạt từ ${body.activate_from}`, reason: body.reason });
        return { status: 201, body: { data: { approval_id: apr, subject_hash: hash, activate_from: body.activate_from }, meta: ctx.meta() } };
      });
    }, { required: true })
  );

  app.post("/api/v1/rule-packs/:id/review", async (req, reply) =>
    withIdempotency(req, reply, "POST /rule-packs/:id/review", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ decision: z.enum(["approved", "rejected"]), reason: z.string().trim().max(2000).optional(), expected_subject_hash: z.string().min(4).max(200) }).parse(req.body ?? {});
      const apr = (await ctx.q<{ id: string }>("SELECT id FROM approval_requests WHERE kind = 'rule_pack' AND subject_id = $1 AND state = 'pending' ORDER BY created_at DESC LIMIT 1", [id]))[0];
      if (!apr) throw new DomainError("CONFLICT", "Không có yêu cầu rà soát đang chờ cho bộ quy tắc này");
      await ctx.visibleEmploymentIds();
      const out = await ctx.tx((q) => decideApproval(ctx, q, apr.id, { decision: body.decision, reason: body.reason ?? null, expected_subject_hash: body.expected_subject_hash }));
      return { status: 200, body: { data: { approval: { id: out.approval.id, state: out.approval.state }, result: out.result ?? null }, meta: ctx.meta() } };
    }, { required: true })
  );

}
