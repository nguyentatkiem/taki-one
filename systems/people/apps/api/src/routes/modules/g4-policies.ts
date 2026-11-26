/**
 * G4 · S21 Chính sách và công thức tiền lương.
 * - Strategy: monthly_calendar (lịch công chuẩn của kỳ), monthly_fixed_divisor (chia ngày cố định, BẮT BUỘC có lý do), hourly.
 *   Không mặc định chia 26 (T051): bản nháp chia 26 chỉ để so sánh trong chạy thử, không dùng cho kỳ lương.
 * - Công thức DSL giới hạn: khối allowlist (FixedSalary, Proration, Allowance, ...), kiểm tra đơn vị và vòng phụ thuộc.
 *   DSL chỉ mô tả; engine xác định (@taki/domain) là nơi duy nhất tính tiền; không thực thi mã do LLM sinh.
 * - Chạy thử (/pay-policy-tests): chạy engine trên mẫu so sánh hai chính sách + golden case, KHÔNG áp dụng.
 * - Kích hoạt tách khỏi lưu: gửi duyệt → approval pay_policy (người duyệt cuối, khác người lập) → active; hash phiên bản.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import type { Queryable } from "@taki/db";
import { D, dstr, dsum, newId, selectRulePack } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { iso, money, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import { createApproval, decideApproval, registerApprovalHandler } from "../../lib/approvals";
import { RULE_PACK_SELECTABLE, calcEmployee, gatherInputs, monthBounds, toPackRow, type RunSpec } from "./g4-calc";
import { canSeeAmounts, notFound, userNames, zDate, zDecimal, zId, zPeriod } from "./g4-shared";

export const BLOCK_KINDS = ["FixedSalary", "Proration", "Allowance", "Overtime", "Bonus", "Reimbursement", "Insurance", "Tax", "OtherDeduction", "Net"] as const;
type BlockKind = (typeof BLOCK_KINDS)[number];
const BLOCK_META: Record<BlockKind, { label: string; desc: string; op: "+" | "-" | "="; needs?: BlockKind[] }> = {
  FixedSalary: { label: "Lương cố định", desc: "Lương cố định theo HĐ/tháng (cơ cấu thu nhập hiệu lực)", op: "+" },
  Proration: { label: "Điều chỉnh theo công", desc: "Lương × phút được trả / phút chuẩn của kỳ (theo strategy)", op: "+", needs: ["FixedSalary"] },
  Allowance: { label: "Phụ cấp", desc: "Các phụ cấp theo chính sách, treatment thuế/BH riêng từng loại", op: "+" },
  Overtime: { label: "Làm thêm giờ", desc: "Đơn giá giờ × phút OT được duyệt × hệ số rule pack", op: "+", needs: ["FixedSalary"] },
  Bonus: { label: "Thưởng / hoa hồng", desc: "Chỉ khoản đã duyệt theo quy chế", op: "+" },
  Reimbursement: { label: "Hoàn ứng", desc: "Không chịu thuế, không là lương; cộng vào thực lĩnh", op: "+" },
  Insurance: { label: "BH người lao động", desc: "Theo rule pack hoặc số đã xác nhận; nền đóng có sàn/trần", op: "-", needs: ["FixedSalary"] },
  Tax: { label: "Thuế TNCN", desc: "Khấu trừ theo biểu thuế của rule pack, sau giảm trừ", op: "-", needs: ["Insurance"] },
  OtherDeduction: { label: "Khấu trừ khác được phép", desc: "Thu hồi tạm ứng, khoản khấu trừ có căn cứ", op: "-" },
  Net: { label: "Thực lĩnh", desc: "Net = gross - insurance - tax - otherAuthorizedDeductions (+ hoàn ứng)", op: "=" }
};

const zBlock = z.strictObject({ id: z.string().regex(/^[A-Z]{2,4}$/, "Mã khối 2-4 chữ in hoa"), kind: z.enum(BLOCK_KINDS), depends_on: z.array(z.string().regex(/^[A-Z]{2,4}$/)).max(12) });
const zFormula = z.strictObject({ blocks: z.array(zBlock).min(2).max(12) });
type Formula = z.infer<typeof zFormula>;

export const DEFAULT_FORMULA: Formula = {
  blocks: [
    { id: "FS", kind: "FixedSalary", depends_on: [] },
    { id: "PR", kind: "Proration", depends_on: ["FS"] },
    { id: "AL", kind: "Allowance", depends_on: [] },
    { id: "OT", kind: "Overtime", depends_on: ["FS"] },
    { id: "BO", kind: "Bonus", depends_on: [] },
    { id: "IN", kind: "Insurance", depends_on: ["FS", "AL"] },
    { id: "TX", kind: "Tax", depends_on: ["PR", "AL", "OT", "BO", "IN"] },
    { id: "OD", kind: "OtherDeduction", depends_on: [] },
    { id: "NET", kind: "Net", depends_on: ["PR", "AL", "OT", "BO", "IN", "TX", "OD"] }
  ]
};

/** Kiểm tra DSL: chỉ khối allowlist, mã duy nhất, tham chiếu tồn tại, không vòng phụ thuộc, đơn vị đúng (tất cả là tiền VND), đúng một khối Net cuối. */
export function validateFormula(f: Formula): string[] {
  const errs: string[] = [];
  const ids = new Set<string>();
  for (const b of f.blocks) {
    if (ids.has(b.id)) errs.push(`Mã khối ${b.id} bị trùng`);
    ids.add(b.id);
  }
  for (const b of f.blocks) for (const d of b.depends_on) if (!ids.has(d)) errs.push(`Khối ${b.id} tham chiếu ${d} không tồn tại`);
  const nets = f.blocks.filter((b) => b.kind === "Net");
  if (nets.length !== 1) errs.push("Cần đúng một khối Net (thực lĩnh)");
  else if (f.blocks[f.blocks.length - 1].kind !== "Net") errs.push("Khối Net phải đứng cuối");
  const kindOf = new Map(f.blocks.map((b) => [b.id, b.kind]));
  for (const b of f.blocks) {
    const need = BLOCK_META[b.kind].needs ?? [];
    for (const n of need) if (!b.depends_on.some((d) => kindOf.get(d) === n || (n === "FixedSalary" && kindOf.get(d) === "Proration"))) errs.push(`Khối ${b.id} (${b.kind}) cần phụ thuộc khối ${n} để có đơn vị tiền hợp lệ`);
    if (b.kind === "Net" && !b.depends_on.some((d) => ["FixedSalary", "Proration"].includes(kindOf.get(d) ?? ""))) errs.push("Net phải phụ thuộc ít nhất một khối lương");
    if (b.kind !== "Net" && b.depends_on.some((d) => kindOf.get(d) === "Net")) errs.push(`Khối ${b.id} không được phụ thuộc Net`);
  }
  // vòng phụ thuộc
  const graph = new Map(f.blocks.map((b) => [b.id, b.depends_on]));
  const state = new Map<string, number>();
  const visit = (id: string, path: string[]): void => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) {
      errs.push(`Vòng phụ thuộc: ${[...path, id].join(" → ")}`);
      return;
    }
    state.set(id, 1);
    for (const d of graph.get(id) ?? []) visit(d, [...path, id]);
    state.set(id, 2);
  };
  for (const b of f.blocks) visit(b.id, []);
  return [...new Set(errs)];
}

export function formulaText(f: Formula): string {
  return "Net = gross - insurance - tax - otherAuthorizedDeductions" + (f.blocks.some((b) => b.kind === "Reimbursement") ? " + reimbursement" : "");
}

function policyHash(p: Record<string, any>): string {
  return `pol:${hashPayload({ strategy: p.strategy, divisor_days: money(p.divisor_days), divisor_reason: p.divisor_reason ?? null, minutes_per_day: Number(p.minutes_per_day), rounding: p.rounding, ot_base: p.ot_base, component_catalog: p.component_catalog ?? [], formula_ast: p.formula_ast ?? null, valid_from: String(iso(p.valid_from)).slice(0, 10) }).slice(0, 40)}`;
}

async function loadPolicy(q: Queryable, id: string) {
  return (await q.query("SELECT * FROM pay_policies WHERE id = $1", [id])).rows[0] ?? null;
}

registerApprovalHandler("pay_policy", {
  permission: "payroll.approve",
  currentHash: async (_ctx, q, a) => {
    const p = await loadPolicy(q, a.subject_id);
    return p ? policyHash(p) : null;
  },
  validate: async (ctx, q, a, d) => {
    const p = await loadPolicy(q, a.subject_id);
    if (!p) throw new DomainError("NOT_FOUND");
    if (p.created_by === ctx.user.id) throw new DomainError("SEGREGATION_VIOLATION", "Người soạn chính sách không được tự duyệt");
    if (d.decision === "approved") {
      ctx.requireStepUp();
      if (p.status !== "draft" && p.status !== "validated") throw new DomainError("CONFLICT", `Chính sách đang ở trạng thái ${p.status}`);
    }
  },
  apply: async (ctx, q, a, d) => {
    const p = await loadPolicy(q, a.subject_id);
    if (d.decision !== "approved") return { policy_id: p.id, status: p.status };
    const now = ctx.nowIso();
    const from = String(iso(p.valid_from)).slice(0, 10);
    await q.query("UPDATE pay_policies SET status = 'active', approved_hash = $2, approved_by = $3, approved_at = $4, version = version + 1 WHERE id = $1", [p.id, a.subject_hash, ctx.user.id, now]);
    // Không hồi tố: chính sách cũ cùng mã đóng hiệu lực tại ngày bắt đầu của bản mới; bản chưa từng hiệu lực thì ngừng dùng
    await q.query("UPDATE pay_policies SET valid_to = $3, version = version + 1 WHERE legal_entity_id = $1 AND code = $2 AND id <> $4 AND status = 'active' AND valid_from < $3 AND (valid_to IS NULL OR valid_to > $3)", [p.legal_entity_id, p.code, from, p.id]);
    await q.query("UPDATE pay_policies SET status = 'retired', version = version + 1 WHERE legal_entity_id = $1 AND code = $2 AND id <> $4 AND status = 'active' AND valid_from >= $3", [p.legal_entity_id, p.code, from, p.id]);
    await ctx.outbox(q, { aggregate_type: "pay_policy", aggregate_id: p.id, type: "PayPolicyActivated", payload: { policy_id: p.id, revision: p.revision, valid_from: from, approved_hash: a.subject_hash } });
    return { policy_id: p.id, status: "active", valid_from: from };
  }
});

const zCatalogItem = z.strictObject({ code: z.string().regex(/^[A-Z][A-Z0-9_]{1,30}$/), label: z.string().trim().min(2).max(120), classification: z.enum(["earning", "variable", "reimbursement", "deduction"]), taxable: z.union([z.boolean(), z.string().max(60)]), insurable: z.boolean() });
const zPolicyCreate = z.strictObject({
  base_policy_id: zId.optional(),
  name: z.string().trim().min(5).max(200),
  strategy: z.enum(["monthly_calendar", "monthly_fixed_divisor", "hourly"]),
  divisor_days: zDecimal.nullable().optional(),
  divisor_reason: z.string().trim().max(1000).nullable().optional(),
  minutes_per_day: z.number().int().min(60).max(720),
  rounding: z.strictObject({ stage: z.literal("line").optional(), unit: z.enum(["1", "10", "100", "1000"]), mode: z.enum(["half_up", "half_even", "down", "up"]) }),
  ot_base: z.enum(["base_only", "base_plus_insurable_allowance"]),
  valid_from: zDate,
  component_catalog: z.array(zCatalogItem).max(40).optional(),
  formula_ast: zFormula.optional()
});

const zPolicyTest = z.strictObject({ policy_ids: z.array(zId).min(1).max(2), period: zPeriod, employment_ids: z.array(zId).max(20).optional() });

const DEFAULT_SAMPLE = ["NV001", "NV045", "NV119", "NV120", "NV122", "NV010"];

async function policyView(ctx: Ctx, rows: Record<string, any>[]) {
  const ids = rows.map((r) => r.id);
  const approvals = ids.length ? await ctx.q("SELECT id, subject_id, state, stage, subject_hash, requested_by, created_at FROM approval_requests WHERE kind = 'pay_policy' AND subject_id = ANY($1) ORDER BY created_at DESC", [ids]) : [];
  const tests = ids.length ? await ctx.q("SELECT id, policy_ids, period, golden_passed, golden_failed, created_by, created_at, results FROM pay_policy_tests WHERE policy_ids && $1::text[] ORDER BY created_at DESC LIMIT 50", [ids]) : [];
  const groups = await ctx.q("SELECT id, name, policy_id FROM pay_groups WHERE policy_id = ANY($1)", [ids]);
  const names = await userNames(ctx, [...rows.flatMap((r) => [r.created_by, r.approved_by]), ...tests.map((t) => t.created_by)]);
  return rows.map((r) => {
    const f: Formula = r.formula_ast ?? DEFAULT_FORMULA;
    const apr = approvals.find((a) => a.subject_id === r.id) ?? null;
    const test = tests.find((t) => (t.policy_ids as string[]).includes(r.id)) ?? null;
    const golden = test ? ((test.results?.golden ?? []) as { policy_id: string; status: string }[]).filter((g) => g.policy_id === r.id) : [];
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      revision: r.revision,
      strategy: r.strategy,
      divisor_days: money(r.divisor_days),
      divisor_reason: r.divisor_reason ?? null,
      minutes_per_day: r.minutes_per_day,
      rounding: r.rounding,
      ot_base: r.ot_base,
      component_catalog: r.component_catalog ?? [],
      formula_ast: f,
      formula_text: formulaText(f),
      formula_errors: validateFormula(f),
      blocks: f.blocks.map((b) => ({ ...b, label: BLOCK_META[b.kind].label, description: BLOCK_META[b.kind].desc, op: BLOCK_META[b.kind].op })),
      status: r.status,
      approved_hash: r.approved_hash,
      approved_by: r.approved_by ? { id: r.approved_by, name: names.get(r.approved_by) ?? r.approved_by } : null,
      approved_at: iso(r.approved_at),
      valid_from: String(iso(r.valid_from)).slice(0, 10),
      valid_to: r.valid_to ? String(iso(r.valid_to)).slice(0, 10) : null,
      created_by: { id: r.created_by, name: names.get(r.created_by) ?? r.created_by },
      created_at: iso(r.created_at),
      version: r.version,
      content_hash: policyHash(r),
      base_policy_id: r.base_policy_id ?? null,
      used_by_groups: groups.filter((g) => g.policy_id === r.id).map((g) => ({ id: g.id, name: g.name })),
      pending_approval: apr && apr.state === "pending" ? { id: apr.id, state: apr.state, subject_hash: apr.subject_hash, requested_by: apr.requested_by } : null,
      last_approval: apr ? { id: apr.id, state: apr.state } : null,
      latest_test: test ? { id: test.id, period: test.period, created_at: iso(test.created_at), created_by: names.get(test.created_by) ?? test.created_by, golden_pass: golden.filter((g) => g.status === "pass").length, golden_fail: golden.filter((g) => g.status === "fail").length, golden_skipped: golden.filter((g) => g.status === "skipped").length } : null,
      notes: r.strategy === "monthly_fixed_divisor" ? "Chia ngày cố định: chỉ dùng khi có lý do được duyệt; không phải mặc định" : r.strategy === "monthly_calendar" ? "Công chuẩn lấy từ lịch kỳ của từng người (không hằng số 26)" : "Theo giờ: đơn giá × phút được trả"
    };
  });
}

/** Chạy engine trên mẫu với từng chính sách (không ghi kỳ lương). */
async function runPolicyTest(ctx: Ctx, q: Queryable, p: { policies: Record<string, any>[]; period: string; employmentIds: string[] | null }) {
  const e = ctx.requireEntity();
  const b = monthBounds(p.period);
  const snap = (await q.query("SELECT s.id, s.kind FROM time_snapshots s JOIN time_periods tp ON tp.id = s.time_period_id WHERE tp.legal_entity_id = $1 AND tp.period = $2 ORDER BY s.kind = 'locked' DESC, s.created_at DESC LIMIT 1", [e.id, p.period])).rows[0];
  if (!snap) throw new DomainError("SOURCE_INCOMPLETE", `Chưa có snapshot bảng công cho kỳ ${p.period}`);
  const pg = (await q.query("SELECT id, payment_day FROM pay_groups WHERE legal_entity_id = $1 ORDER BY code LIMIT 1", [e.id])).rows[0];
  const payment_date = `${b.toExcl.slice(0, 7)}-${String(pg?.payment_day ?? 5).padStart(2, "0")}`;
  const packs = (await q.query("SELECT id, revision, status, verified, jurisdiction, effective_from, effective_to, basis, data FROM rule_packs")).rows.map(toPackRow);
  const pack = selectRulePack(packs, { to: b.toExcl, payment_date }, { allowStatuses: RULE_PACK_SELECTABLE });
  if (!pack) throw new DomainError("SOURCE_INCOMPLETE", "Không có bộ quy tắc hiệu lực cho kỳ chạy thử");
  let ids = p.employmentIds;
  if (!ids) {
    const r = (await q.query<{ id: string }>("SELECT em.id FROM employments em JOIN time_snapshot_rows sr ON sr.employment_id = em.id AND sr.snapshot_id = $2 WHERE em.legal_entity_id = $1 AND em.employee_code = ANY($3) ORDER BY em.employee_code", [e.id, snap.id, DEFAULT_SAMPLE])).rows;
    ids = r.map((x) => x.id);
  }
  const samples: Record<string, any>[] = [];
  const golden: { name: string; policy_id: string; status: "pass" | "fail" | "skipped"; expected: string | null; actual: string | null; note: string }[] = [];
  const perPolicy: Record<string, { gross: string; net: string }> = {};
  for (const pol of p.policies) {
    const spec: RunSpec = { id: `test_${pol.id}`, legal_entity_id: e.id, pay_group_id: pg?.id ?? "pg", period: p.period, run_type: "regular", version: 1, earning_from: b.from, earning_to: b.last, payment_date, time_snapshot_id: snap.id, policy_id: pol.id, rule_pack_ids: [pack.id], population: ids, calc_scope: "full", variable_scheme_ids: [], statutory_override: null, calc_mode: "demo" };
    const g = await gatherInputs(q, spec, ids);
    const results = ids.filter((id) => g.employees.has(id)).map((id) => calcEmployee(spec, g, id));
    perPolicy[pol.id] = { gross: dstr(dsum(results.map((r) => r.result.totals.gross))), net: dstr(dsum(results.map((r) => r.result.totals.net))) };
    for (const r of results) {
      let s = samples.find((x) => x.employment_id === r.employment_id);
      if (!s) {
        s = { employment_id: r.employment_id, employee_code: r.employee_code, by_policy: {} as Record<string, unknown> };
        samples.push(s);
      }
      const t = r.result.totals;
      s.by_policy[pol.id] = { gross: t.gross, net: t.net, insurance_employee: t.insurance_employee, pit: t.pit, standard_minutes: t.standard_minutes, paid_minutes: t.paid_minutes, base: dstr(dsum(r.result.lines.filter((l) => l.code === "BASE").map((l) => l.amount))), lines: r.result.lines.map((l) => ({ code: l.code, label: l.label, amount: l.amount, raw: l.raw, formula: l.formula, inputs: l.inputs, segment: l.segment ?? null })), issues: r.result.issues.map((i) => ({ severity: i.severity, code: i.code })) };
      // Golden 2: đồng nhất số học (tổng = tổng dòng đã làm tròn; net = gross − BH − thuế − khấu trừ + hoàn ứng) (T057)
      const earn = dsum(r.result.lines.filter((l) => l.category === "earning").map((l) => l.amount));
      const identity = D(t.gross).minus(t.insurance_employee).minus(t.pit).minus(t.deductions).plus(t.reimbursements);
      const unit = D((pol.rounding?.unit as string) ?? "1");
      const allRounded = r.result.lines.every((l) => D(l.amount).mod(unit).isZero());
      golden.push({ name: `Đồng nhất số học ${r.employee_code}`, policy_id: pol.id, status: earn.eq(t.gross) && identity.eq(t.net) && allRounded ? "pass" : "fail", expected: t.net, actual: dstr(identity), note: "Tổng = tổng dòng đã làm tròn; thực lĩnh = gross − BH − thuế − khấu trừ + hoàn ứng; mọi dòng là bội số đơn vị làm tròn" });
    }
    // Golden 1: fixture NV001 kỳ 10/2026 (gross 20.000.000, BH 1.890.000, PIT 130.500, net 17.979.500) chỉ áp dụng cho chiến lược lịch kỳ, làm tròn 1 đồng
    if (pol.strategy === "monthly_calendar" && String(pol.rounding?.unit ?? "1") === "1") {
      const gb = monthBounds("2026-10");
      const gsnap = (await q.query("SELECT s.id FROM time_snapshots s JOIN time_periods tp ON tp.id = s.time_period_id WHERE tp.legal_entity_id = $1 AND tp.period = '2026-10' AND s.kind = 'locked' LIMIT 1", [e.id])).rows[0];
      const nv1 = (await q.query<{ id: string }>("SELECT id FROM employments WHERE legal_entity_id = $1 AND employee_code = 'NV001'", [e.id])).rows[0];
      if (gsnap && nv1) {
        const gspec: RunSpec = { ...spec, id: `golden_${pol.id}`, period: "2026-10", earning_from: gb.from, earning_to: gb.last, payment_date: "2026-11-05", time_snapshot_id: gsnap.id, population: [nv1.id], rule_pack_ids: packs.filter((x) => RULE_PACK_SELECTABLE.includes(x.status)).map((x) => x.id) };
        const gg = await gatherInputs(q, gspec, [nv1.id]);
        const gr = calcEmployee(gspec, gg, nv1.id).result.totals;
        const ok = gr.gross === "20000000" && gr.pit === "130500" && gr.net === "17979500";
        golden.push({ name: "Fixture NV001 kỳ 10/2026", policy_id: pol.id, status: ok ? "pass" : "fail", expected: "17979500", actual: gr.net, note: "gross 20.000.000 − BH 1.890.000 − PIT 130.500 = 17.979.500" });
      } else golden.push({ name: "Fixture NV001 kỳ 10/2026", policy_id: pol.id, status: "skipped", expected: "17979500", actual: null, note: "Thiếu snapshot khoá kỳ 10 hoặc hồ sơ NV001" });
    } else golden.push({ name: "Fixture NV001 kỳ 10/2026", policy_id: pol.id, status: "skipped", expected: "17979500", actual: null, note: "Không áp dụng: fixture vàng định nghĩa cho chiến lược lịch kỳ, làm tròn 1 đồng" });
  }
  if (p.policies.length === 2) {
    const [a, c] = p.policies;
    for (const s of samples) {
      const x = s.by_policy[a.id];
      const y = s.by_policy[c.id];
      s.delta_net = x && y ? dstr(D(y.net).minus(x.net)) : null;
      s.delta_base = x && y ? dstr(D(y.base).minus(x.base)) : null;
    }
  }
  return { snapshot: snap, payment_date, rule_pack: { id: pack.id, revision: pack.revision, verified: pack.verified }, samples, golden, per_policy: perPolicy, sample_ids: ids };
}

export async function registerPolicies(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/pay-policies", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("policy.manage", "payroll.read");
    const e = ctx.requireEntity();
    const rows = await ctx.q("SELECT * FROM pay_policies WHERE legal_entity_id = $1 ORDER BY code, revision DESC", [e.id]);
    const data = await policyView(ctx, rows);
    return sendOk(reply, { policies: data, block_kinds: BLOCK_KINDS.map((k) => ({ kind: k, ...BLOCK_META[k] })), default_formula: DEFAULT_FORMULA }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", definition_version: "people-payroll-engine@1.0.0" }));
  });

  app.post("/api/v1/pay-policies", async (req, reply) =>
    withIdempotency(req, reply, "POST /pay-policies", async () => {
      const ctx = req.ctx;
      ctx.require("policy.manage");
      const e = ctx.requireEntity();
      const body = zPolicyCreate.parse(req.body ?? {});
      const fe: Record<string, string> = {};
      if (body.strategy === "monthly_fixed_divisor") {
        if (!body.divisor_days || D(body.divisor_days).lte(0) || D(body.divisor_days).gt(31)) fe.divisor_days = "Số ngày chia phải trong (0, 31]";
        if (!body.divisor_reason || body.divisor_reason.length < 10) fe.divisor_reason = "Chia ngày cố định cần lý do được duyệt (tối thiểu 10 ký tự); không mặc định 26";
      } else if (body.divisor_days) fe.divisor_days = "Chỉ dùng với chiến lược chia ngày cố định";
      const formula = body.formula_ast ?? DEFAULT_FORMULA;
      const ferr = validateFormula(formula);
      if (ferr.length) fe.formula_ast = ferr.join("; ");
      if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Chính sách chưa hợp lệ", { fieldErrors: fe });
      const base = body.base_policy_id ? (await ctx.q("SELECT * FROM pay_policies WHERE id = $1 AND legal_entity_id = $2", [body.base_policy_id, e.id]))[0] : null;
      if (body.base_policy_id && !base) throw new DomainError("VALIDATION_FAILED", "Không tìm thấy chính sách gốc", { fieldErrors: { base_policy_id: "Không tìm thấy" } });
      const code = base?.code ?? "MONTHLY";
      const id = newId("pol");
      return ctx.tx(async (q) => {
        const max = (await q.query<{ v: number | null }>("SELECT max(revision)::int AS v FROM pay_policies WHERE legal_entity_id = $1 AND code = $2", [e.id, code])).rows[0]?.v ?? 0;
        const revision = Number(max) + 1;
        await q.query(
          `INSERT INTO pay_policies (id, tenant_id, legal_entity_id, code, name, revision, strategy, divisor_days, divisor_reason, minutes_per_day, rounding, ot_base, component_catalog, formula_ast, status, valid_from, created_by, created_at, version, base_policy_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'draft',$15,$16,$17,1,$18)`,
          [id, ctx.tenant.id, e.id, code, body.name, revision, body.strategy, body.divisor_days ?? null, body.divisor_reason ?? null, body.minutes_per_day, JSON.stringify({ stage: "line", unit: body.rounding.unit, mode: body.rounding.mode }), body.ot_base, JSON.stringify(body.component_catalog ?? base?.component_catalog ?? []), JSON.stringify(formula), body.valid_from, ctx.user.id, ctx.nowIso(), base?.id ?? null]
        );
        await ctx.audit(q, { action: "pay_policy.drafted", object_type: "pay_policy", object_id: id, summary: `Soạn chính sách ${body.name} r${revision} (${body.strategy}); bản nháp không ảnh hưởng kỳ đang chạy` });
        return { status: 201, body: { data: { id, code, revision, status: "draft" }, meta: ctx.meta() } };
      });
    }, { required: true })
  );

  app.get("/api/v1/pay-policy-tests", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("policy.manage", "payroll.check", "payroll.calculate");
    if (!canSeeAmounts(ctx)) throw new DomainError("SCOPE_DENIED", "Kết quả chạy thử chứa số tiền cá nhân");
    const e = ctx.requireEntity();
    const { policy_id } = z.object({ policy_id: zId.optional() }).parse(req.query ?? {});
    const rows = await ctx.q("SELECT * FROM pay_policy_tests WHERE legal_entity_id = $1" + (policy_id ? " AND $2 = ANY(policy_ids)" : "") + " ORDER BY created_at DESC LIMIT 10", policy_id ? [e.id, policy_id] : [e.id]);
    return sendOk(reply, rows.map((r) => ({ ...r, created_at: iso(r.created_at) })), ctx.meta());
  });

  app.post("/api/v1/pay-policy-tests", async (req, reply) =>
    withIdempotency(req, reply, "POST /pay-policy-tests", async () => {
      const ctx = req.ctx;
      ctx.requireAny("policy.manage", "payroll.check", "payroll.calculate");
      const e = ctx.requireEntity();
      if (!canSeeAmounts(ctx)) throw new DomainError("SCOPE_DENIED", "Chạy thử trả số tiền từng người: cần quyền xem lương");
      const body = zPolicyTest.parse(req.body ?? {});
      const policies = await ctx.q("SELECT * FROM pay_policies WHERE id = ANY($1) AND legal_entity_id = $2", [body.policy_ids, e.id]);
      if (policies.length !== new Set(body.policy_ids).size) throw new DomainError("VALIDATION_FAILED", "Có chính sách không thuộc pháp nhân", { fieldErrors: { policy_ids: "Không tìm thấy" } });
      policies.sort((a, b) => body.policy_ids.indexOf(a.id) - body.policy_ids.indexOf(b.id));
      if (body.employment_ids) for (const id of body.employment_ids) await ctx.assertEmploymentVisible(id);
      const id = newId("ppt");
      return ctx.tx(async (q) => {
        const r = await runPolicyTest(ctx, q, { policies, period: body.period, employmentIds: body.employment_ids ?? null });
        const gp = r.golden.filter((g) => g.status === "pass").length;
        const gf = r.golden.filter((g) => g.status === "fail").length;
        await q.query("INSERT INTO pay_policy_tests (id, tenant_id, legal_entity_id, policy_ids, period, sample, results, golden_passed, golden_failed, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [id, ctx.tenant.id, e.id, body.policy_ids, body.period, JSON.stringify({ employment_ids: r.sample_ids, snapshot_id: r.snapshot.id }), JSON.stringify({ golden: r.golden, per_policy: r.per_policy, rule_pack: r.rule_pack }), gp, gf, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "pay_policy.tested", object_type: "pay_policy_test", object_id: id, summary: `Chạy thử ${body.policy_ids.join(" vs ")} kỳ ${body.period} trên ${r.samples.length} mẫu (không áp dụng)` });
        return { status: 200, body: { data: { id, period: body.period, policies: policies.map((p) => ({ id: p.id, name: p.name, revision: p.revision, strategy: p.strategy, divisor_days: money(p.divisor_days), status: p.status })), ...r, golden_passed: gp, golden_failed: gf, applied: false, note: "Chạy thử bằng engine xác định trên mẫu; không áp dụng vào kỳ lương nào" }, meta: ctx.meta({ warnings: r.rule_pack.verified ? [] : ["Bộ quy tắc minh hoạ chưa xác minh"] }) } };
      });
    }, { required: true })
  );

  app.post("/api/v1/pay-policies/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /pay-policies/:id/submit", async () => {
      const ctx = req.ctx;
      ctx.require("policy.manage");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: z.number().int().min(1), note: z.string().trim().max(1000).optional() }).parse(req.body ?? {});
      const p = (await ctx.q("SELECT * FROM pay_policies WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!p) notFound();
      assertVersion(p.version, body.expected_version, "Chính sách");
      if (p.status !== "draft" && p.status !== "validated") throw new DomainError("CONFLICT", `Chính sách đang ở trạng thái ${p.status}`);
      const ferr = validateFormula(p.formula_ast ?? DEFAULT_FORMULA);
      if (ferr.length) throw new DomainError("VALIDATION_FAILED", "Công thức DSL chưa hợp lệ", { fieldErrors: { formula_ast: ferr.join("; ") } });
      const test = (await ctx.q("SELECT id, results, created_at FROM pay_policy_tests WHERE $1 = ANY(policy_ids) AND created_at >= $2 ORDER BY created_at DESC LIMIT 1", [id, p.created_at]))[0];
      const golden = ((test?.results?.golden ?? []) as { policy_id: string; status: string }[]).filter((g) => g.policy_id === id);
      if (!test || !golden.length || golden.some((g) => g.status === "fail")) throw new DomainError("BLOCKERS_OPEN", "Cần chạy bộ mẫu (golden cases) đạt cho phiên bản này trước khi gửi duyệt", { context: { test_id: test?.id ?? null } });
      const pending = await ctx.q("SELECT id FROM approval_requests WHERE kind = 'pay_policy' AND subject_id = $1 AND state = 'pending'", [id]);
      if (pending.length) throw new DomainError("CONFLICT", "Chính sách đang chờ duyệt", { context: { approval_id: pending[0].id } });
      const hash = policyHash(p);
      return ctx.tx(async (q) => {
        const apr = await createApproval(ctx, q, { kind: "pay_policy", subject_type: "pay_policy", subject_id: id, subject_version: p.version, subject_hash: hash, title: `Duyệt chính sách lương ${p.name} (r${p.revision})`, summary: body.note ?? `Chiến lược ${p.strategy}; hiệu lực từ ${String(iso(p.valid_from)).slice(0, 10)}; bộ mẫu ${test.id} đạt`, assignee_role: "final_approver", stage: "approve", due_at: new Date(ctx.now().getTime() + 5 * 86_400_000).toISOString(), expires_at: new Date(ctx.now().getTime() + 14 * 86_400_000).toISOString() });
        await ctx.audit(q, { action: "pay_policy.submitted", object_type: "pay_policy", object_id: id, summary: `Gửi duyệt chính sách r${p.revision}`, reason: body.note ?? null });
        return { status: 201, body: { data: { approval_id: apr, subject_hash: hash }, meta: ctx.meta() } };
      });
    }, { required: true })
  );

  app.post("/api/v1/pay-policies/:id/decision", async (req, reply) =>
    withIdempotency(req, reply, "POST /pay-policies/:id/decision", async () => {
      const ctx = req.ctx;
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ decision: z.enum(["approved", "rejected"]), reason: z.string().trim().max(2000).optional(), expected_subject_hash: z.string().min(4).max(200) }).parse(req.body ?? {});
      const p = (await ctx.q("SELECT id FROM pay_policies WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!p) notFound();
      const apr = (await ctx.q<{ id: string }>("SELECT id FROM approval_requests WHERE kind = 'pay_policy' AND subject_id = $1 AND state = 'pending' ORDER BY created_at DESC LIMIT 1", [id]))[0];
      if (!apr) throw new DomainError("CONFLICT", "Không có yêu cầu duyệt đang chờ cho chính sách này");
      await ctx.visibleEmploymentIds();
      const out = await ctx.tx((q) => decideApproval(ctx, q, apr.id, { decision: body.decision, reason: body.reason ?? null, expected_subject_hash: body.expected_subject_hash }));
      return { status: 200, body: { data: { approval: { id: out.approval.id, state: out.approval.state }, result: out.result ?? null }, meta: ctx.meta() } };
    }, { required: true })
  );

}
