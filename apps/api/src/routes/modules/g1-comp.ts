/**
 * S07 Cơ cấu thu nhập và lịch sử lương (quyền comp.read; người duyệt comp.approve).
 * - Lịch sử effective-dated, không ghi đè: duyệt bản mới thì bản trước đóng valid_to = ngày hiệu lực mới, trạng thái superseded.
 * - Chồng hiệu lực trái phép → 422 TEMPORAL_OVERLAP kèm khoảng xung đột, không chọn tuỳ tiện (T018).
 * - Phụ lục/thay lương giữa tháng → tách đoạn trong kỳ (T017, dữ liệu NV045).
 * - Gửi duyệt khoá hash; duyệt xong ghi approval_hash; dữ liệu trọng yếu đổi → approval kỳ lương đang mở mất hiệu lực.
 * - Lương hợp đồng, thu nhập chịu thuế và nền đóng BH là ba khái niệm riêng: màn này chỉ quản lý lương hợp đồng/phụ cấp và cờ phân loại.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { D, dstr, dsum, monthRange, newId, overlaps, proposalHash, segmentPeriod } from "@taki/domain";
import { iso, money, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { employeeDirectory } from "../../lib/scope";
import { createApproval, invalidateApprovals, registerApprovalHandler } from "../../lib/approvals";
import type { ServerDeps } from "../../server";
import { assertNotLocked, decideVia, readerOf, userNames, vnDate, zDate, zDecision, zId, zMoney, zReason, type Src } from "./g1-shared";

interface CompRow {
  id: string;
  employment_id: string;
  pay_basis: string;
  base_amount: string;
  currency: string;
  allowances: { code: string; label: string; amount: string | number; taxable: boolean; insurable: boolean; prorate?: boolean }[];
  valid_from: string;
  valid_to: string | null;
  status: string;
  reason: string | null;
  contract_revision_id: string | null;
  approval_hash: string | null;
  approved_by: string | null;
  approved_at: string | null;
  created_by: string;
  created_at: string;
  version: number;
}

const COLS = "id, employment_id, pay_basis, base_amount::text AS base_amount, currency, allowances, valid_from::text AS valid_from, valid_to::text AS valid_to, status, reason, contract_revision_id, approval_hash, approved_by, approved_at, created_by, created_at, version";
const PAYABLE = new Set(["active", "approved", "superseded"]);
/** Bản tham gia kiểm tra chồng hiệu lực (đề xuất đang mở cũng tính để không có hai đề xuất cạnh tranh). */
const OCCUPYING = new Set(["active", "approved", "superseded", "pending", "draft"]);

async function revisionsOf(src: Src, employmentId: string): Promise<CompRow[]> {
  return readerOf(src)<CompRow>(`SELECT ${COLS} FROM compensation_revisions WHERE employment_id = $1 ORDER BY valid_from, created_at`, [employmentId]);
}

/** Hash phiên bản người duyệt thấy (bản chờ duyệt không sửa được; sửa tạo bản khác). */
export function compHash(r: { id: string; base_amount: string; allowances: unknown; valid_from: string; valid_to: string | null; version: number }): string {
  return proposalHash({ id: r.id, base: money(r.base_amount), allowances: r.allowances, from: r.valid_from, to: r.valid_to, version: Number(r.version) });
}

/**
 * Kiểm tra chồng hiệu lực (T018). Cho phép duy nhất: bản đang áp dụng mở (chưa có ngày kết thúc) bắt đầu trước bản mới
 * → khi duyệt sẽ đóng tại ngày hiệu lực mới. Mọi chồng khác → TEMPORAL_OVERLAP.
 */
export function checkOverlap(all: CompRow[], cand: { id: string; valid_from: string; valid_to: string | null }): { predecessor: CompRow | null } {
  const others = all.filter((r) => r.id !== cand.id && OCCUPYING.has(r.status));
  const pred = others.filter((r) => (r.status === "active" || r.status === "approved") && r.valid_from < cand.valid_from && r.valid_to === null).sort((a, b) => b.valid_from.localeCompare(a.valid_from))[0] ?? null;
  const range = { from: cand.valid_from, to: cand.valid_to };
  const conflicts = others.filter((r) => r !== pred && overlaps({ from: r.valid_from, to: r.valid_to }, range));
  if (pred && cand.valid_to !== null) conflicts.push(pred);
  if (conflicts.length) {
    throw new DomainError("TEMPORAL_OVERLAP", `Khoảng hiệu lực ${vnDate(cand.valid_from)} - ${cand.valid_to ? vnDate(cand.valid_to) : "không thời hạn"} chồng với ${conflicts.length} bản khác; hệ thống không chọn tuỳ tiện một bản`, {
      fieldErrors: { valid_from: "Chồng hiệu lực" },
      context: { conflicts: conflicts.map((c) => ({ id: c.id, from: c.valid_from, to: c.valid_to, status: c.status })) }
    });
  }
  return { predecessor: pred };
}

function totalOf(r: CompRow): string {
  return dstr(D(r.base_amount).plus(dsum(r.allowances.map((a) => String(a.amount)))));
}

function revView(r: CompRow, today: string, names: Map<string, string>, approval: { id: string; state: string; subject_hash: string } | undefined) {
  const effectiveNow = PAYABLE.has(r.status) && r.valid_from <= today && (r.valid_to === null || r.valid_to > today);
  return {
    id: r.id, pay_basis: r.pay_basis, currency: r.currency, base_amount: money(r.base_amount),
    allowances: r.allowances.map((a) => ({ code: a.code, label: a.label, amount: money(a.amount), taxable: a.taxable, insurable: a.insurable, prorate: a.prorate ?? false })),
    allowances_total: dstr(dsum(r.allowances.map((a) => String(a.amount)))), contract_total: totalOf(r),
    valid_from: r.valid_from, valid_to: r.valid_to, status: r.status,
    display_state: effectiveNow ? "effective" : r.status === "approved" ? "scheduled" : r.status === "superseded" || (PAYABLE.has(r.status) && r.valid_to !== null && r.valid_to <= today) ? "ended" : r.status,
    reason: r.reason, contract_revision_id: r.contract_revision_id, approval_hash: r.approval_hash,
    approved_by_name: r.approved_by ? names.get(r.approved_by) ?? null : null, approved_at: iso(r.approved_at),
    created_by_name: names.get(r.created_by) ?? null, created_at: iso(r.created_at), version: Number(r.version),
    approval: approval ?? null
  };
}

registerApprovalHandler("compensation", {
  permission: "comp.approve",
  async currentHash(_ctx, q, a) {
    const r = (await readerOf(q)<CompRow>(`SELECT ${COLS} FROM compensation_revisions WHERE id = $1`, [a.subject_id]))[0];
    if (!r || r.status !== "pending" || Number(r.version) !== Number(a.subject_version)) return `stale:${r?.status ?? "missing"}:${r?.version ?? 0}`;
    return a.subject_hash;
  },
  async validate(_ctx, q, a, d) {
    if (d.decision !== "approved") return;
    const r = (await readerOf(q)<CompRow>(`SELECT ${COLS} FROM compensation_revisions WHERE id = $1`, [a.subject_id]))[0];
    if (!r) throw new DomainError("NOT_FOUND");
    checkOverlap(await revisionsOf(q, r.employment_id), r);
  },
  async apply(ctx, q, a, d) {
    const r = (await readerOf(q)<CompRow>(`SELECT ${COLS} FROM compensation_revisions WHERE id = $1`, [a.subject_id]))[0];
    if (!r) throw new DomainError("NOT_FOUND");
    const now = ctx.nowIso();
    if (d.decision === "rejected") {
      await q.query("UPDATE compensation_revisions SET status = 'rejected', version = version + 1 WHERE id = $1", [r.id]);
      return { status: "rejected" };
    }
    const { predecessor } = checkOverlap(await revisionsOf(q, r.employment_id), r);
    // Không ghi đè: bản trước đóng tại ngày hiệu lực mới, giữ nguyên số tiền và hash duyệt cũ
    if (predecessor) await q.query("UPDATE compensation_revisions SET valid_to = $2, status = 'superseded', version = version + 1 WHERE id = $1 AND version = $3", [predecessor.id, r.valid_from, predecessor.version]);
    const status = r.valid_from <= ctx.today() ? "active" : "approved";
    await q.query("UPDATE compensation_revisions SET status = $2, approval_hash = $3, approved_by = $4, approved_at = $5, version = version + 1 WHERE id = $1", [r.id, status, a.subject_hash, ctx.user.id, now]);
    // Kỳ lương chưa khoá có người này và kỳ hưởng chạm ngày hiệu lực: approval cũ mất hiệu lực, cần tính lại
    const runs = (await q.query<{ id: string }>("SELECT id FROM payroll_runs WHERE legal_entity_id = $1 AND status IN ('calculated','checked','approved') AND earning_to >= $2 AND population @> jsonb_build_array($3::text)", [a.legal_entity_id, r.valid_from, r.employment_id])).rows;
    for (const run of runs) await invalidateApprovals(ctx, q, "payroll_run", run.id, "Cơ cấu thu nhập của nhân sự trong kỳ đã thay đổi");
    await ctx.outbox(q, { aggregate_type: "compensation_revision", aggregate_id: r.id, type: "CompensationApproved", payload: { revision_id: r.id, employment_id: r.employment_id, valid_from: r.valid_from, approval_hash: a.subject_hash, superseded_id: predecessor?.id ?? null, affected_runs: runs.map((x) => x.id) } });
    return { status, superseded_id: predecessor?.id ?? null, affected_runs: runs.map((x) => x.id) };
  }
});

const zAllowance = z.strictObject({
  code: z.string().trim().regex(/^[A-Z][A-Z0-9_]{1,30}$/, "Mã thành phần in hoa, ví dụ ALW_MEAL"),
  label: z.string().trim().min(2).max(80),
  amount: zMoney,
  taxable: z.boolean(),
  insurable: z.boolean(),
  prorate: z.boolean().default(false)
});

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  /** Danh sách nhân sự kèm lương hợp đồng hiện hành (chỉ C&B/người duyệt có comp.read; quản lý/IT → 403, T002). */
  app.get("/api/v1/compensation", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("comp.read");
    if (!ctx.canSeeField("comp")) throw new DomainError("SCOPE_DENIED", "Trường lương bị chặn theo chính sách trường của bạn");
    const e = ctx.requireEntity();
    const f = z.object({ q: z.string().trim().max(100).optional(), cursor: z.string().max(500).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query ?? {});
    const today = ctx.today();
    const dir = await employeeDirectory(ctx);
    const params: unknown[] = [e.id, today];
    const filter = await ctx.empFilter("c.employment_id", params);
    const cur = await ctx.q<{ employment_id: string; base_amount: string; allowances: CompRow["allowances"]; valid_from: string }>(
      `SELECT c.employment_id, c.base_amount::text AS base_amount, c.allowances, c.valid_from::text AS valid_from FROM compensation_revisions c JOIN employments em ON em.id = c.employment_id
        WHERE em.legal_entity_id = $1 AND c.status IN ('active','approved','superseded') AND c.valid_from <= $2 AND (c.valid_to IS NULL OR c.valid_to > $2) ${filter}`, params);
    const pend = await ctx.q<{ employment_id: string; n: number }>("SELECT employment_id, count(*)::int AS n FROM compensation_revisions WHERE status IN ('draft','pending') GROUP BY employment_id");
    const q = f.q?.toLowerCase();
    const rows = dir.filter((d) => !q || `${d.employee_code} ${d.full_name}`.toLowerCase().includes(q)).map((d) => {
      const c = cur.find((x) => x.employment_id === d.employment_id);
      return { employment_id: d.employment_id, employee_code: d.employee_code, full_name: d.full_name, unit_name: d.unit_name, position_title: d.position_title, status: d.status, base_amount: c ? money(c.base_amount) : null, allowances_total: c ? dstr(dsum(c.allowances.map((a) => String(a.amount)))) : null, valid_from: c?.valid_from ?? null, missing_reason: c ? null : "Chưa có cơ cấu thu nhập hiệu lực hôm nay", pending_changes: Number(pend.find((p) => p.employment_id === d.employment_id)?.n ?? 0) };
    });
    const page = pageOf(rows, f.cursor, f.limit, `${e.id}:comp:${q ?? ""}`);
    return sendOk(reply, page.items, ctx.meta({ as_of: today, freshness: "fresh", completeness: "complete" }), { page: page.page });
  });

  /** Chi tiết cơ cấu thu nhập 1 người: lịch sử, bản hiện hành, thành phần, đoạn hiệu lực trong tháng (T017). */
  app.get("/api/v1/compensation/:employmentId", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("comp.read");
    if (!ctx.canSeeField("comp")) throw new DomainError("SCOPE_DENIED", "Trường lương bị chặn theo chính sách trường của bạn");
    const e = ctx.requireEntity();
    const { employmentId } = req.params as { employmentId: string };
    await ctx.assertEmploymentVisible(employmentId);
    const { as_of } = z.object({ as_of: zDate.optional() }).parse(req.query ?? {});
    const asOf = as_of ?? ctx.today();
    const today = ctx.today();
    const [emp] = await employeeDirectory(ctx, { ids: [employmentId], includeEnded: true });
    const revs = await revisionsOf(ctx, employmentId);
    const aprs = await ctx.q<{ id: string; subject_id: string; state: string; subject_hash: string }>("SELECT id, subject_id, state, subject_hash FROM approval_requests WHERE kind = 'compensation' AND subject_id = ANY($1) ORDER BY created_at DESC", [revs.map((r) => r.id)]);
    const names = await userNames(ctx, revs.flatMap((r) => [r.created_by, r.approved_by]));
    const payable = revs.filter((r) => PAYABLE.has(r.status));
    const current = payable.find((r) => r.valid_from <= asOf && (r.valid_to === null || r.valid_to > asOf)) ?? null;
    const month = monthRange(asOf.slice(0, 7));
    let segments: { from: string; to: string; revision_id: string; base_amount: string | null }[] = [];
    const warnings: string[] = [];
    try {
      segments = segmentPeriod(month.from, month.to, payable.map((r) => ({ ...r, from: r.valid_from, to: r.valid_to }))).map((s) => ({ from: s.from, to: s.to, revision_id: s.item.id, base_amount: money(s.item.base_amount) }));
    } catch (err) {
      warnings.push(`Dữ liệu hiệu lực chồng nhau trong kỳ: ${(err as Error).message}`);
    }
    const variable = await ctx.q<{ id: string; code: string; label: string; amount: string; state: string; period: string; taxable: boolean; insurable: boolean }>("SELECT id, code, label, amount::text AS amount, state, period, taxable, insurable FROM earning_events WHERE employment_id = $1 AND period = $2 AND state IN ('earned','approved') ORDER BY code", [employmentId, asOf.slice(0, 7)]);
    const components = current ? [
      { code: "BASE", label: "Lương cơ bản", type: "base", amount: money(current.base_amount), taxable: true, insurable: true, prorate: true, valid_from: current.valid_from, valid_to: current.valid_to },
      ...current.allowances.map((a) => ({ code: a.code, label: a.label, type: "allowance", amount: money(a.amount), taxable: a.taxable, insurable: a.insurable, prorate: a.prorate ?? false, valid_from: current.valid_from, valid_to: current.valid_to })),
      ...variable.map((v) => ({ code: v.code, label: `${v.label}${v.state === "approved" ? "" : " (chưa duyệt)"}`, type: "variable", amount: money(v.amount), taxable: v.taxable, insurable: v.insurable, prorate: false, valid_from: month.from, valid_to: month.to }))
    ] : [];
    const variableTotal = dstr(dsum(variable.map((v) => v.amount)));
    const contractTotal = current ? totalOf(current) : null;
    return sendOk(reply, {
      employee: emp ? { employment_id: emp.employment_id, employee_code: emp.employee_code, full_name: emp.full_name, position_title: emp.position_title, unit_name: emp.unit_name, status: emp.status } : null,
      as_of: asOf,
      current: current ? revView(current, today, names, undefined) : null,
      summary: current ? { base_amount: money(current.base_amount), allowances_total: dstr(dsum(current.allowances.map((a) => String(a.amount)))), variable_expected: variableTotal, variable_note: "Khoản biến đổi là dự kiến theo kỳ, không thuộc lương hợp đồng; khoản chưa duyệt không vào bảng lương", contract_total: contractTotal, expected_total: dstr(D(contractTotal ?? "0").plus(variableTotal)), period: asOf.slice(0, 7) } : null,
      concepts_note: "Lương hợp đồng, thu nhập chịu thuế và nền đóng bảo hiểm là ba khái niệm riêng: thu nhập chịu thuế và nền BH được xác định theo hồ sơ quy tắc (rule pack + hồ sơ thuế/BH), không suy ra trực tiếp từ bảng này.",
      components,
      segments,
      revisions: revs.slice().reverse().map((r) => revView(r, today, names, aprs.find((a) => a.subject_id === r.id))),
      pending: revs.filter((r) => r.status === "draft" || r.status === "pending").map((r) => r.id)
    }, ctx.meta({ as_of: asOf, freshness: "fresh", completeness: current ? "complete" : "partial", warnings, ...(current ? {} : { missing_reasons: { current: "Chưa có cơ cấu thu nhập hiệu lực tại ngày này" } }) }));
  });

  /** Đề xuất điều chỉnh (bản nháp): kiểm tra chồng hiệu lực và kỳ đã khoá ngay khi tạo. */
  app.post("/api/v1/compensation-changes", async (req, reply) =>
    withIdempotency(req, reply, "POST /compensation-changes", async () => {
      const ctx = req.ctx;
      ctx.require("comp.propose");
      if (!ctx.canSeeField("comp")) throw new DomainError("SCOPE_DENIED");
      const e = ctx.requireEntity();
      const b = z.strictObject({ employment_id: zId, base_amount: zMoney, allowances: z.array(zAllowance).max(20).default([]), valid_from: zDate, valid_to: zDate.optional().nullable(), reason: zReason, contract_revision_id: zId.optional().nullable() }).parse(req.body ?? {});
      await ctx.assertEmploymentVisible(b.employment_id);
      if (b.valid_to && b.valid_to <= b.valid_from) throw new DomainError("VALIDATION_FAILED", "Ngày kết thúc phải sau ngày hiệu lực", { fieldErrors: { valid_to: "Sau ngày hiệu lực" } });
      if (new Set(b.allowances.map((a) => a.code)).size !== b.allowances.length) throw new DomainError("VALIDATION_FAILED", "Mã thành phần phụ cấp bị trùng", { fieldErrors: { allowances: "Trùng mã" } });
      const emp = (await ctx.q<{ status: string; hire_date: string; exit_date: string | null; employee_code: string }>("SELECT status, hire_date::text AS hire_date, exit_date::text AS exit_date, employee_code FROM employments WHERE id = $1", [b.employment_id]))[0];
      if (emp.status === "ended") throw new DomainError("CONFLICT", "Nhân sự đã nghỉ việc");
      if (b.valid_from < emp.hire_date || (emp.exit_date && b.valid_from >= emp.exit_date)) throw new DomainError("VALIDATION_FAILED", "Ngày hiệu lực ngoài thời gian làm việc", { fieldErrors: { valid_from: "Ngoài thời gian làm việc" } });
      await assertNotLocked(ctx, e.id, b.valid_from, "valid_from");
      if (b.contract_revision_id) { const c = await ctx.q("SELECT id FROM contract_revisions WHERE id = $1 AND employment_id = $2", [b.contract_revision_id, b.employment_id]); if (!c.length) throw new DomainError("VALIDATION_FAILED", "Hợp đồng nguồn không thuộc nhân sự này", { fieldErrors: { contract_revision_id: "Không hợp lệ" } }); }
      const id = newId("comp");
      checkOverlap(await revisionsOf(ctx, b.employment_id), { id, valid_from: b.valid_from, valid_to: b.valid_to ?? null });
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO compensation_revisions (id, tenant_id, employment_id, pay_basis, base_amount, currency, allowances, valid_from, valid_to, status, reason, contract_revision_id, created_by, created_at, version) VALUES ($1,$2,$3,'monthly',$4,'VND',$5,$6,$7,'draft',$8,$9,$10,$11,1)", [id, ctx.tenant.id, b.employment_id, b.base_amount, JSON.stringify(b.allowances), b.valid_from, b.valid_to ?? null, b.reason, b.contract_revision_id ?? null, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "compensation.drafted", object_type: "compensation_revision", object_id: id, summary: `Tạo đề xuất cơ cấu thu nhập ${emp.employee_code} hiệu lực ${vnDate(b.valid_from)}`, reason: b.reason });
      });
      const r = (await revisionsOf(ctx, b.employment_id)).find((x) => x.id === id)!;
      const names = await userNames(ctx, [r.created_by]);
      return { status: 201, body: { data: revView(r, ctx.today(), names, undefined), meta: ctx.meta() } };
    }, { required: true })
  );

  /** Gửi duyệt: khoá hash phiên bản; người duyệt cuối (comp.approve) quyết định. */
  app.post("/api/v1/compensation-changes/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /compensation-changes/:id/submit", async () => {
      const ctx = req.ctx;
      ctx.require("comp.propose");
      ctx.requireEntity();
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const r = (await ctx.q<CompRow>(`SELECT ${COLS} FROM compensation_revisions WHERE id = $1`, [id]))[0];
      if (!r) throw new DomainError("NOT_FOUND");
      await ctx.assertEmploymentVisible(r.employment_id);
      if (r.status !== "draft") throw new DomainError("CONFLICT", "Chỉ gửi duyệt bản nháp; bản đã gửi không sửa, cần tạo bản khác");
      if (Number(r.version) !== b.expected_version) throw new DomainError("VERSION_CONFLICT", "Bản nháp đã thay đổi", { currentVersion: Number(r.version) });
      checkOverlap(await revisionsOf(ctx, r.employment_id), r);
      const emp = (await ctx.q<{ employee_code: string }>("SELECT employee_code FROM employments WHERE id = $1", [r.employment_id]))[0];
      const aprId = await ctx.tx(async (q) => {
        const g = await q.query<{ version: number }>("UPDATE compensation_revisions SET status = 'pending', version = version + 1 WHERE id = $1 AND version = $2 RETURNING version", [id, b.expected_version]);
        if (!g.rows.length) throw new DomainError("VERSION_CONFLICT", "Bản nháp đã thay đổi");
        const v = Number(g.rows[0].version);
        const a = await createApproval(ctx, q, { kind: "compensation", subject_type: "compensation_revision", subject_id: id, subject_version: v, subject_hash: compHash({ ...r, version: v }), title: `Điều chỉnh cơ cấu thu nhập ${emp.employee_code} từ ${vnDate(r.valid_from)}`, summary: r.reason, requested_for_employment_id: r.employment_id, assignee_role: "final_approver", due_at: new Date(ctx.now().getTime() + 7 * 86_400_000).toISOString() });
        await ctx.audit(q, { action: "compensation.submitted", object_type: "compensation_revision", object_id: id, summary: `Gửi duyệt cơ cấu thu nhập ${emp.employee_code}` });
        await ctx.outbox(q, { aggregate_type: "compensation_revision", aggregate_id: id, type: "CompensationSubmitted", payload: { revision_id: id, approval_id: a } });
        return a;
      });
      const after = (await revisionsOf(ctx, r.employment_id)).find((x) => x.id === id)!;
      const apr = (await ctx.q<{ id: string; state: string; subject_hash: string }>("SELECT id, state, subject_hash FROM approval_requests WHERE id = $1", [aprId]))[0];
      return { status: 200, body: { data: revView(after, ctx.today(), await userNames(ctx, [after.created_by]), apr), meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/compensation-changes/:id/approve", async (req, reply) =>
    withIdempotency(req, reply, "POST /compensation-changes/:id/approve", async () => {
      const ctx = req.ctx;
      ctx.require("comp.approve");
      ctx.requireEntity();
      const { id } = req.params as { id: string };
      const b = zDecision.parse(req.body ?? {});
      const r = (await ctx.q<CompRow>(`SELECT ${COLS} FROM compensation_revisions WHERE id = $1`, [id]))[0];
      if (!r) throw new DomainError("NOT_FOUND");
      await ctx.assertEmploymentVisible(r.employment_id);
      const apr = (await ctx.q<{ id: string }>("SELECT id FROM approval_requests WHERE kind = 'compensation' AND subject_id = $1 AND state = 'pending' ORDER BY created_at DESC LIMIT 1", [id]))[0];
      const res = await decideVia(ctx, apr?.id ?? null, b);
      const after = (await revisionsOf(ctx, r.employment_id)).find((x) => x.id === id)!;
      return { status: 200, body: { data: { revision: revView(after, ctx.today(), await userNames(ctx, [after.created_by, after.approved_by]), undefined), approval: { id: res.approval.id, state: res.approval.state }, result: res.result ?? null }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Huỷ bản nháp của chính mình (không xoá lịch sử). */
  app.post("/api/v1/compensation-changes/:id/cancel", async (req, reply) =>
    withIdempotency(req, reply, "POST /compensation-changes/:id/cancel", async () => {
      const ctx = req.ctx;
      ctx.require("comp.propose");
      ctx.requireEntity();
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: z.number().int().min(1), reason: zReason }).parse(req.body ?? {});
      const r = (await ctx.q<CompRow>(`SELECT ${COLS} FROM compensation_revisions WHERE id = $1`, [id]))[0];
      if (!r) throw new DomainError("NOT_FOUND");
      await ctx.assertEmploymentVisible(r.employment_id);
      if (r.status !== "draft") throw new DomainError("CONFLICT", "Chỉ huỷ bản nháp");
      await ctx.tx(async (q) => {
        const g = await q.query("UPDATE compensation_revisions SET status = 'cancelled', version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [id, b.expected_version]);
        if (!g.rows.length) throw new DomainError("VERSION_CONFLICT", "Bản nháp đã thay đổi");
        await ctx.audit(q, { action: "compensation.cancelled", object_type: "compensation_revision", object_id: id, summary: "Huỷ bản nháp cơ cấu thu nhập", reason: b.reason });
      });
      return { status: 200, body: { data: { id, status: "cancelled" }, meta: ctx.meta() } };
    }, { required: true })
  );
}
