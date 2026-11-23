/**
 * S02 Cơ cấu tổ chức và định biên: cây đơn vị theo hiệu lực, định biên (vị trí, headcount, FTE tách riêng),
 * mô phỏng điều chuyển (quản lý, người duyệt, cost center, quyền), đề xuất (org.propose) và duyệt (org.approve) tách riêng.
 * Đề xuất gắn org version lúc mô phỏng; cây đổi trong lúc xem → VERSION_CONFLICT / APPROVAL_STALE, yêu cầu mô phỏng lại.
 * Áp dụng tạo bản hiệu lực mới, không chuyển dữ liệu cũ sang đơn vị mới theo hồi tố (T019, T020).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { addDays, findManagerCycle, findParentCycle, fteTotal, newId, proposalHash } from "@taki/domain";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { createApproval, invalidateApprovals, registerApprovalHandler, type ApprovalRow } from "../../lib/approvals";
import type { ServerDeps } from "../../server";
import {
  ancestors, assertNotLocked, currentOrgVersion, decideVia, descendants, employmentNames, loadUnits, lockedThrough, planAssignmentChange,
  readerOf, unitApprovers, userNames, vnDate, writeAssignmentChange, zDate, zDecision, zId, zReason, type Src, type UnitNode
} from "./g1-shared";

const zChange = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("create_unit"),
    code: z.string().trim().regex(/^[A-Z0-9-]{2,20}$/, "Mã đơn vị 2-20 ký tự in hoa, số hoặc gạch nối"),
    name: z.string().trim().min(2, "Tên tối thiểu 2 ký tự").max(120),
    unit_kind: z.enum(["division", "department", "team", "branch"]),
    parent_id: zId,
    cost_center: z.string().trim().regex(/^[A-Z0-9-]{2,20}$/, "Cost center 2-20 ký tự in hoa/số").optional().nullable(),
    location_id: zId.optional().nullable(),
    head_employment_id: zId.optional().nullable()
  }),
  z.strictObject({ kind: z.literal("move_unit"), unit_id: zId, new_parent_id: zId }),
  z.strictObject({ kind: z.literal("rename_unit"), unit_id: zId, name: z.string().trim().min(2, "Tên tối thiểu 2 ký tự").max(120) }),
  z.strictObject({ kind: z.literal("change_head"), unit_id: zId, head_employment_id: zId.nullable(), reassign_reports: z.boolean().default(true) }),
  z.strictObject({
    kind: z.literal("transfer"),
    employment_id: zId,
    to_unit_id: zId,
    to_position_id: zId.optional().nullable(),
    manager_employment_id: zId.optional().nullable(),
    fte: z.enum(["1", "0.75", "0.5", "0.25"]).optional()
  })
]);
type Change = z.infer<typeof zChange>;

const zSimulate = z.strictObject({ change: zChange, effective_from: zDate });
const zPropose = z.strictObject({ change: zChange, effective_from: zDate, reason: zReason, expected_org_version: z.number().int().min(0) });

export function orgChangeHash(c: { id: string; kind: string; payload: unknown; effective_from: string; base_org_version: number }): string {
  return proposalHash({ id: c.id, kind: c.kind, payload: c.payload, effective_from: c.effective_from, base_org_version: Number(c.base_org_version) });
}

interface OrgChangeRow {
  id: string;
  legal_entity_id: string;
  kind: string;
  title: string;
  payload: Change;
  effective_from: string;
  base_org_version: number;
  impact: Record<string, unknown>;
  proposal_hash: string;
  status: string;
  approval_id: string | null;
  reason: string | null;
  applied_org_version: number | null;
  created_by: string;
  created_at: string;
  decided_by: string | null;
  decided_at: string | null;
  version: number;
}

const CHANGE_COLS = "id, legal_entity_id, kind, title, payload, effective_from::text AS effective_from, base_org_version, impact, proposal_hash, status, approval_id, reason, applied_org_version, created_by, created_at, decided_by, decided_at, version";

interface Analysis {
  title: string;
  payload: Change;
  impact: Record<string, unknown>;
  warnings: string[];
}

async function activeHeadcount(src: Src, entityId: string, date: string, unitIds: string[]): Promise<number> {
  const r = await readerOf(src)<{ n: number }>(
    `SELECT count(DISTINCT a.employment_id)::int AS n FROM assignments a JOIN employments em ON em.id = a.employment_id
      WHERE em.legal_entity_id = $1 AND a.unit_id = ANY($2) AND a.valid_from <= $3 AND (a.valid_to IS NULL OR a.valid_to > $3)`, [entityId, unitIds, date]);
  return Number(r[0]?.n ?? 0);
}

/** Kiểm tra và (tuỳ chọn) tính ảnh hưởng của một thay đổi tổ chức. phase=apply chạy trong transaction, chỉ dùng q. */
async function analyze(ctx: Ctx, src: Src, entityId: string, change: Change, eff: string, phase: "propose" | "apply"): Promise<Analysis> {
  const rd = readerOf(src);
  const units = await loadUnits(src, entityId, eff);
  const unitOf = (id: string) => units.find((u) => u.id === id);
  const needUnit = (id: string, field: string) => {
    const u = unitOf(id);
    if (!u) throw new DomainError("VALIDATION_FAILED", "Đơn vị không tồn tại hoặc chưa có hiệu lực tại ngày này", { fieldErrors: { [field]: "Không hợp lệ" } });
    return u;
  };
  const withImpact = phase === "propose";
  const warnings: string[] = [];
  const lt = await lockedThrough(src, entityId);
  const payrollNote = `Kỳ đã khoá${lt ? ` (đến hết ${vnDate(lt)})` : ""} không bị sửa; phân bổ chi phí theo hiệu lực từ ${vnDate(eff)}.`;

  if (change.kind === "transfer") {
    const emp = (await rd<{ id: string; status: string; employee_code: string; full_name: string }>("SELECT em.id, em.status, em.employee_code, p.full_name FROM employments em JOIN persons p ON p.id = em.person_id WHERE em.id = $1 AND em.legal_entity_id = $2", [change.employment_id, entityId]))[0];
    if (!emp) throw new DomainError("NOT_FOUND");
    if (phase === "propose") await ctx.assertEmploymentVisible(emp.id);
    if (emp.status === "ended") throw new DomainError("VALIDATION_FAILED", "Nhân sự đã nghỉ việc, không điều chuyển được", { fieldErrors: { employment_id: "Đã nghỉ" } });
    needUnit(change.to_unit_id, "to_unit_id");
    const plan = await planAssignmentChange(src, entityId, { employment_id: emp.id, effective_from: eff, unit_id: change.to_unit_id, position_id: change.to_position_id ?? undefined, manager_employment_id: change.manager_employment_id ?? undefined, fte: change.fte, source_change_id: "simulate" }, units);
    const b = plan.before;
    const a = plan.after;
    if (b.unit_id === a.unit_id && b.position_id === a.position_id && b.manager_employment_id === a.manager_employment_id && b.fte === a.fte) throw new DomainError("VALIDATION_FAILED", "Không có thay đổi so với phân công hiện tại", { fieldErrors: { to_unit_id: "Không đổi" } });
    const title = `Điều chuyển ${emp.employee_code} từ ${unitOf(b.unit_id)?.name ?? b.unit_id} sang ${unitOf(a.unit_id)?.name ?? a.unit_id}`;
    const payload: Change = { ...change, to_position_id: a.position_id, manager_employment_id: a.manager_employment_id };
    if (!withImpact) return { title, payload, impact: {}, warnings };
    const pos = await rd<{ id: string; title: string }>("SELECT id, title FROM positions WHERE id = ANY($1)", [[b.position_id, a.position_id].filter(Boolean)]);
    const posTitle = (id: string | null) => pos.find((p) => p.id === id)?.title ?? null;
    const mgr = await employmentNames(src, [b.manager_employment_id, a.manager_employment_id]);
    const before = addDays(eff, -1);
    const fromHc = await activeHeadcount(src, entityId, before, [b.unit_id]);
    const toHc = await activeHeadcount(src, entityId, before, [a.unit_id]);
    const openRuns = await rd<{ id: string; title: string }>("SELECT id, title FROM payroll_runs WHERE legal_entity_id = $1 AND status NOT IN ('locked','cancelled') AND earning_to >= $2 AND population @> jsonb_build_array($3::text)", [entityId, eff, emp.id]);
    if (openRuns.length) warnings.push(`Kỳ lương đang mở có người này (${openRuns.map((r) => r.title).join(", ")}): cần tính lại sau khi áp dụng`);
    return {
      title,
      payload,
      warnings,
      impact: {
        employees: [{ employment_id: emp.id, employee_code: emp.employee_code, full_name: emp.full_name }],
        unit: { before: { id: b.unit_id, name: unitOf(b.unit_id)?.name ?? null }, after: { id: a.unit_id, name: unitOf(a.unit_id)?.name ?? null } },
        position: { before: { id: b.position_id, title: posTitle(b.position_id) }, after: { id: a.position_id, title: posTitle(a.position_id) } },
        manager: { before: b.manager_employment_id ? { employment_id: b.manager_employment_id, name: mgr.get(b.manager_employment_id)?.full_name ?? null } : null, after: a.manager_employment_id ? { employment_id: a.manager_employment_id, name: mgr.get(a.manager_employment_id)?.full_name ?? null } : null },
        cost_center: { before: b.cost_center, after: a.cost_center },
        fte: { before: b.fte, after: a.fte },
        approvers: { before: await unitApprovers(ctx, units, b.unit_id), after: await unitApprovers(ctx, units, a.unit_id) },
        headcount: b.unit_id === a.unit_id ? [] : [{ unit_id: b.unit_id, unit_name: unitOf(b.unit_id)?.name ?? null, before: fromHc, after: fromHc - 1 }, { unit_id: a.unit_id, unit_name: unitOf(a.unit_id)?.name ?? null, before: toHc, after: toHc + 1 }],
        permissions: [
          `Quản lý đơn vị mới thấy hồ sơ từ ngày hiệu lực ${vnDate(eff)}; không mở quyền xem lương hay dữ liệu nhạy cảm trước đó`,
          "Quản lý đơn vị cũ mất quyền xem hồ sơ từ ngày hiệu lực",
          "Quyền xem lương vẫn chỉ theo quyền C&B (comp.read), không theo vị trí quản lý"
        ],
        payroll: payrollNote,
        roster: `Lịch ca từ ${vnDate(eff)} cần xếp theo đơn vị mới; lịch đã công bố trước đó giữ nguyên.`,
        warnings
      }
    };
  }

  if (change.kind === "move_unit") {
    const u = needUnit(change.unit_id, "unit_id");
    needUnit(change.new_parent_id, "new_parent_id");
    if (!u.parent_id) throw new DomainError("VALIDATION_FAILED", "Không di chuyển đơn vị gốc của pháp nhân", { fieldErrors: { unit_id: "Đơn vị gốc" } });
    if (u.parent_id === change.new_parent_id) throw new DomainError("VALIDATION_FAILED", "Đơn vị cha mới trùng đơn vị cha hiện tại", { fieldErrors: { new_parent_id: "Không đổi" } });
    const cycle = findParentCycle(units.map((x) => ({ id: x.id, parent_id: x.parent_id })), { id: u.id, parent_id: change.new_parent_id });
    if (cycle) {
      const path = cycle.map((id) => unitOf(id)?.name ?? id);
      throw new DomainError("VALIDATION_FAILED", `Tạo vòng lặp cây tổ chức: ${path.join(" → ")}`, { fieldErrors: { new_parent_id: "Tạo vòng lặp" }, context: { cycle, cycle_names: path } });
    }
    const title = `Chuyển ${u.name} sang trực thuộc ${unitOf(change.new_parent_id)?.name}`;
    if (!withImpact) return { title, payload: change, impact: {}, warnings };
    const sub = descendants(units, u.id);
    const n = await activeHeadcount(src, entityId, addDays(eff, -1), sub);
    const after = units.map((x) => (x.id === u.id ? { ...x, parent_id: change.new_parent_id } : x));
    return {
      title, payload: change, warnings,
      impact: {
        employees_count: n,
        unit: { before: { id: u.parent_id, name: unitOf(u.parent_id)?.name ?? null }, after: { id: change.new_parent_id, name: unitOf(change.new_parent_id)?.name ?? null } },
        approvers: { before: await unitApprovers(ctx, units, u.id), after: await unitApprovers(ctx, after as UnitNode[], u.id) },
        cost_center: { before: u.cost_center, after: u.cost_center },
        permissions: [`Quản lý đơn vị cha mới thấy ${n} hồ sơ từ ${vnDate(eff)}; quản lý cũ mất quyền từ ngày đó`, "Không mở quyền xem lương theo vị trí quản lý"],
        payroll: payrollNote,
        roster: "Lịch ca không đổi; người duyệt phép/OT theo đơn vị cha mới từ ngày hiệu lực."
      }
    };
  }

  if (change.kind === "rename_unit") {
    const u = needUnit(change.unit_id, "unit_id");
    if (u.name === change.name) throw new DomainError("VALIDATION_FAILED", "Tên mới trùng tên hiện tại", { fieldErrors: { name: "Không đổi" } });
    return { title: `Đổi tên ${u.name} thành ${change.name}`, payload: change, warnings, impact: withImpact ? { unit: { before: { id: u.id, name: u.name }, after: { id: u.id, name: change.name } }, payroll: payrollNote, permissions: ["Không đổi quyền"] } : {} };
  }

  if (change.kind === "change_head") {
    const u = needUnit(change.unit_id, "unit_id");
    if (u.head_employment_id === change.head_employment_id) throw new DomainError("VALIDATION_FAILED", "Trưởng đơn vị không đổi", { fieldErrors: { head_employment_id: "Không đổi" } });
    if (change.head_employment_id) {
      const h = (await rd<{ status: string }>("SELECT status FROM employments WHERE id = $1 AND legal_entity_id = $2", [change.head_employment_id, entityId]))[0];
      if (!h || h.status === "ended") throw new DomainError("VALIDATION_FAILED", "Trưởng đơn vị mới không hợp lệ hoặc đã nghỉ", { fieldErrors: { head_employment_id: "Không hợp lệ" } });
    }
    const reports = change.reassign_reports && u.head_employment_id
      ? await rd<{ employment_id: string }>(`SELECT a.employment_id FROM assignments a WHERE a.unit_id = $1 AND a.manager_employment_id = $2 AND a.valid_from <= $3 AND (a.valid_to IS NULL OR a.valid_to > $3) AND a.employment_id <> $4`, [u.id, u.head_employment_id, eff, change.head_employment_id ?? ""])
      : [];
    if (change.head_employment_id && reports.length) {
      const mgrRows = await rd<{ employment_id: string; manager_id: string | null }>(`SELECT a.employment_id, a.manager_employment_id AS manager_id FROM assignments a JOIN employments em ON em.id = a.employment_id WHERE em.legal_entity_id = $1 AND a.valid_from <= $2 AND (a.valid_to IS NULL OR a.valid_to > $2)`, [entityId, eff]);
      for (const r of reports) {
        const cyc = findManagerCycle(mgrRows, { employment_id: r.employment_id, manager_id: change.head_employment_id });
        if (cyc) {
          const names = await employmentNames(src, cyc);
          throw new DomainError("VALIDATION_FAILED", `Tạo vòng lặp quản lý: ${cyc.map((x) => names.get(x)?.employee_code ?? x).join(" → ")}`, { fieldErrors: { head_employment_id: "Vòng lặp quản lý" }, context: { cycle: cyc } });
        }
      }
    }
    const names = await employmentNames(src, [u.head_employment_id, change.head_employment_id]);
    const title = `Thay trưởng ${u.name}: ${names.get(change.head_employment_id ?? "")?.full_name ?? "để trống"}`;
    const payload: Change = { ...change, reassign_reports: change.reassign_reports };
    if (!withImpact) return { title, payload, impact: { reports: reports.map((r) => r.employment_id) }, warnings };
    return {
      title, payload, warnings,
      impact: {
        employees_count: reports.length,
        manager: { before: u.head_employment_id ? { employment_id: u.head_employment_id, name: names.get(u.head_employment_id)?.full_name ?? null } : null, after: change.head_employment_id ? { employment_id: change.head_employment_id, name: names.get(change.head_employment_id)?.full_name ?? null } : null },
        cost_center: { before: u.cost_center, after: u.cost_center },
        permissions: [`Trưởng đơn vị mới quản lý ${reports.length} người từ ${vnDate(eff)}; không cấp quyền hồi tố vào lương hay dữ liệu trước ngày hiệu lực`, "Quyền phạm vi tài khoản quản lý thay đổi qua mục Quản trị, không tự cấp"],
        payroll: payrollNote,
        roster: "Người duyệt phép/OT của đơn vị đổi từ ngày hiệu lực."
      }
    };
  }

  // create_unit
  const parent = needUnit(change.parent_id, "parent_id");
  const dup = await rd("SELECT id FROM org_units WHERE legal_entity_id = $1 AND code = $2", [entityId, change.code]);
  if (dup.length) throw new DomainError("VALIDATION_FAILED", "Mã đơn vị đã tồn tại trong pháp nhân", { fieldErrors: { code: "Đã tồn tại" } });
  if (change.head_employment_id) {
    const h = (await rd<{ status: string }>("SELECT status FROM employments WHERE id = $1 AND legal_entity_id = $2", [change.head_employment_id, entityId]))[0];
    if (!h || h.status === "ended") throw new DomainError("VALIDATION_FAILED", "Trưởng đơn vị không hợp lệ", { fieldErrors: { head_employment_id: "Không hợp lệ" } });
  }
  return {
    title: `Thêm đơn vị ${change.name} (${change.code}) trực thuộc ${parent.name}`,
    payload: { ...change, cost_center: change.cost_center ?? null, location_id: change.location_id ?? parent.location_id, head_employment_id: change.head_employment_id ?? null },
    warnings,
    impact: withImpact ? { unit: { before: null, after: { id: null, name: change.name } }, employees_count: 0, cost_center: { before: null, after: change.cost_center ?? null }, permissions: ["Đơn vị mới chưa có quản lý được giao phạm vi; cấp phạm vi qua mục Quản trị"], payroll: payrollNote } : {}
  };
}

/** Ghi bản hiệu lực mới của đơn vị (đóng bản hiện tại tại ngày hiệu lực). */
async function writeUnitRevision(ctx: Ctx, q: Queryable, u: UnitNode, eff: string, patch: Partial<Pick<UnitNode, "name" | "parent_id" | "head_employment_id">>, orgVersion: number, changeId: string) {
  const later = (await q.query<{ id: string; valid_from: string }>("SELECT id, valid_from::text AS valid_from FROM org_unit_revisions WHERE unit_id = $1 AND valid_from > $2", [u.id, eff])).rows;
  if (later.length) throw new DomainError("TEMPORAL_OVERLAP", `Đơn vị đã có thay đổi khác từ ${vnDate(later[0].valid_from)}`, { context: { conflicts: later } });
  const now = ctx.nowIso();
  const next = { name: patch.name ?? u.name, parent_id: patch.parent_id === undefined ? u.parent_id : patch.parent_id, head: patch.head_employment_id === undefined ? u.head_employment_id : patch.head_employment_id };
  if (u.valid_from === eff) {
    await q.query("UPDATE org_unit_revisions SET name = $2, parent_id = $3, head_employment_id = $4, org_version = $5, source_change_id = $6, recorded_at = $7 WHERE id = $1", [u.revision_id, next.name, next.parent_id, next.head, orgVersion, changeId, now]);
    return;
  }
  await q.query("UPDATE org_unit_revisions SET valid_to = $2 WHERE id = $1", [u.revision_id, eff]);
  await q.query(
    "INSERT INTO org_unit_revisions (id, tenant_id, unit_id, parent_id, name, cost_center, head_employment_id, location_id, valid_from, valid_to, org_version, source_change_id, recorded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
    [newId("our"), ctx.tenant.id, u.id, next.parent_id, next.name, u.cost_center, next.head, u.location_id, eff, u.valid_to, orgVersion, changeId, now]
  );
}

async function loadChange(src: Src, id: string): Promise<OrgChangeRow | null> {
  return (await readerOf(src)<OrgChangeRow>(`SELECT ${CHANGE_COLS} FROM org_changes WHERE id = $1`, [id]))[0] ?? null;
}

/** Áp dụng đề xuất đã duyệt trong transaction (gọi từ handler phê duyệt). */
async function applyChange(ctx: Ctx, q: Queryable, row: OrgChangeRow): Promise<{ org_version: number }> {
  const eff = row.effective_from;
  if (eff < ctx.today()) throw new DomainError("VALIDATION_FAILED", `Ngày hiệu lực ${vnDate(eff)} đã qua; không áp dụng hồi tố. Cần mô phỏng và đề xuất lại.`);
  await assertNotLocked(q, row.legal_entity_id, eff);
  const cur = await currentOrgVersion(q, row.legal_entity_id);
  if (cur.version_no !== Number(row.base_org_version)) throw new DomainError("APPROVAL_STALE", "Cây tổ chức đã đổi sau khi mô phỏng; cần mô phỏng và đề xuất lại");
  const an = await analyze(ctx, q, row.legal_entity_id, row.payload, eff, "apply");
  const ver = cur.version_no + 1;
  const units = await loadUnits(q, row.legal_entity_id, eff);
  const ch = row.payload;
  if (ch.kind === "transfer") {
    const plan = await planAssignmentChange(q, row.legal_entity_id, { employment_id: ch.employment_id, effective_from: eff, unit_id: ch.to_unit_id, position_id: ch.to_position_id ?? undefined, manager_employment_id: ch.manager_employment_id ?? undefined, fte: ch.fte, source_change_id: row.id }, units);
    await writeAssignmentChange(ctx, q, plan, { employment_id: ch.employment_id, effective_from: eff, source_change_id: row.id });
  } else if (ch.kind === "move_unit") {
    await writeUnitRevision(ctx, q, units.find((u) => u.id === ch.unit_id)!, eff, { parent_id: ch.new_parent_id }, ver, row.id);
  } else if (ch.kind === "rename_unit") {
    await writeUnitRevision(ctx, q, units.find((u) => u.id === ch.unit_id)!, eff, { name: ch.name }, ver, row.id);
  } else if (ch.kind === "change_head") {
    await writeUnitRevision(ctx, q, units.find((u) => u.id === ch.unit_id)!, eff, { head_employment_id: ch.head_employment_id }, ver, row.id);
    const reports = ((an.impact.reports as string[] | undefined) ?? []);
    for (const emp of reports) {
      const plan = await planAssignmentChange(q, row.legal_entity_id, { employment_id: emp, effective_from: eff, manager_employment_id: ch.head_employment_id, source_change_id: row.id }, units);
      await writeAssignmentChange(ctx, q, plan, { employment_id: emp, effective_from: eff, source_change_id: row.id });
    }
  } else {
    const unitId = `u_${ch.code.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`;
    await q.query("INSERT INTO org_units (id, tenant_id, legal_entity_id, code, kind, status, created_at) VALUES ($1,$2,$3,$4,$5,'active',$6)", [unitId, ctx.tenant.id, row.legal_entity_id, ch.code, ch.unit_kind, ctx.nowIso()]);
    await q.query(
      "INSERT INTO org_unit_revisions (id, tenant_id, unit_id, parent_id, name, cost_center, head_employment_id, location_id, valid_from, valid_to, org_version, source_change_id, recorded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NULL,$10,$11,$12)",
      [newId("our"), ctx.tenant.id, unitId, ch.parent_id, ch.name, ch.cost_center ?? null, ch.head_employment_id ?? null, ch.location_id ?? null, eff, ver, row.id, ctx.nowIso()]
    );
  }
  await q.query("INSERT INTO org_versions (id, tenant_id, legal_entity_id, version_no, effective_from, approved_by, approved_at, change_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$7)", [newId("orgv"), ctx.tenant.id, row.legal_entity_id, ver, eff, ctx.user.id, ctx.nowIso(), row.id]);
  await q.query("UPDATE org_changes SET status = 'applied', applied_org_version = $2, decided_by = $3, decided_at = $4, version = version + 1 WHERE id = $1", [row.id, ver, ctx.user.id, ctx.nowIso()]);
  // Đề xuất khác dựa trên phiên bản cũ: mất hiệu lực, cần mô phỏng lại
  const stale = (await q.query<{ id: string }>("UPDATE org_changes SET status = 'stale', version = version + 1 WHERE legal_entity_id = $1 AND status = 'pending' AND id <> $2 RETURNING id", [row.legal_entity_id, row.id])).rows;
  for (const s of stale) await invalidateApprovals(ctx, q, "org_change", s.id, `Cây tổ chức đã đổi sang phiên bản ${ver}`);
  await ctx.outbox(q, { aggregate_type: "org_change", aggregate_id: row.id, type: "OrgChangeApplied", payload: { change_id: row.id, kind: row.kind, org_version: ver, effective_from: eff } });
  return { org_version: ver };
}

registerApprovalHandler("org_change", {
  permission: "org.approve",
  async currentHash(_ctx, q, a: ApprovalRow) {
    const row = await loadChange(q, a.subject_id);
    if (!row || row.status !== "pending") return `stale:${row?.status ?? "missing"}`;
    const cur = await currentOrgVersion(q, row.legal_entity_id);
    if (cur.version_no !== Number(row.base_org_version)) return `stale:orgv${cur.version_no}`;
    return orgChangeHash(row);
  },
  async apply(ctx, q, a, d) {
    const row = await loadChange(q, a.subject_id);
    if (!row) throw new DomainError("NOT_FOUND");
    if (d.decision === "rejected") {
      await q.query("UPDATE org_changes SET status = 'rejected', decided_by = $2, decided_at = $3, version = version + 1 WHERE id = $1", [row.id, ctx.user.id, ctx.nowIso()]);
      return { status: "rejected" };
    }
    const r = await applyChange(ctx, q, row);
    await ctx.audit(q, { action: "org_change.applied", object_type: "org_change", object_id: row.id, summary: `Áp dụng thay đổi tổ chức: ${row.title} (phiên bản ${r.org_version}, hiệu lực ${vnDate(row.effective_from)})`, reason: d.reason ?? null });
    return { status: "applied", org_version: r.org_version };
  }
});

function changeView(r: OrgChangeRow, names: Map<string, string>, approval: { state: string } | undefined) {
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    payload: r.payload,
    effective_from: r.effective_from,
    base_org_version: Number(r.base_org_version),
    applied_org_version: r.applied_org_version === null ? null : Number(r.applied_org_version),
    impact: r.impact,
    proposal_hash: r.proposal_hash,
    status: r.status,
    reason: r.reason,
    approval_id: r.approval_id,
    approval_state: approval?.state ?? null,
    created_by: r.created_by,
    created_by_name: names.get(r.created_by) ?? null,
    created_at: iso(r.created_at),
    decided_by_name: r.decided_by ? names.get(r.decided_by) ?? null : null,
    decided_at: iso(r.decided_at),
    version: Number(r.version)
  };
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  /** Cây đơn vị + định biên theo hiệu lực. Không chứa tiền lương. Quản lý chỉ thấy đơn vị được giao. */
  app.get("/api/v1/org-units", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("org.read");
    const e = ctx.requireEntity();
    const { as_of } = z.object({ as_of: zDate.optional() }).parse(req.query ?? {});
    const asOf = as_of ?? ctx.today();
    const all = await loadUnits(ctx, e.id, asOf);
    const visibleIds = ctx.scope.mode === "units" ? new Set(ctx.scope.unit_ids ?? []) : ctx.scope.mode === "self" ? new Set<string>() : null;
    const units = visibleIds ? all.filter((u) => visibleIds.has(u.id)) : all;
    const asg = await ctx.q<{ employment_id: string; unit_id: string; position_id: string | null; fte: string }>(
      `SELECT a.employment_id, a.unit_id, a.position_id, a.fte::text AS fte FROM assignments a JOIN employments em ON em.id = a.employment_id
        WHERE em.legal_entity_id = $1 AND a.valid_from <= $2 AND (a.valid_to IS NULL OR a.valid_to > $2)`, [e.id, asOf]);
    const positions = await ctx.q<{ id: string; code: string; title: string; unit_id: string; job_family: string; grade: string | null; headcount_budget: number; fte_budget: string; status: string }>(
      "SELECT id, code, title, unit_id, job_family, grade, headcount_budget, fte_budget::text AS fte_budget, status FROM positions WHERE legal_entity_id = $1 AND status <> 'closed' ORDER BY code", [e.id]);
    const heads = await employmentNames(ctx, units.map((u) => u.head_employment_id));
    const view = units.map((u) => {
      const sub = descendants(all, u.id);
      const direct = asg.filter((a) => a.unit_id === u.id);
      const inSub = asg.filter((a) => sub.includes(a.unit_id));
      const posSub = positions.filter((p) => sub.includes(p.unit_id));
      return {
        id: u.id, code: u.code, kind: u.kind, status: u.status, name: u.name,
        parent_id: visibleIds && u.parent_id && !visibleIds.has(u.parent_id) ? null : u.parent_id,
        cost_center: u.cost_center, location_id: u.location_id,
        head_employment_id: u.head_employment_id, head_name: u.head_employment_id ? heads.get(u.head_employment_id)?.full_name ?? null : null, head_code: u.head_employment_id ? heads.get(u.head_employment_id)?.employee_code ?? null : null,
        valid_from: u.valid_from, valid_to: u.valid_to, org_version: u.org_version,
        headcount: direct.length, headcount_total: inSub.length,
        fte: fteTotal(direct.map((a) => a.fte)), fte_total: fteTotal(inSub.map((a) => a.fte)),
        positions_budget_total: posSub.reduce((s, p) => s + Number(p.headcount_budget), 0),
        fte_budget_total: fteTotal(posSub.map((p) => p.fte_budget)),
        budget_note: posSub.length ? null : "Định biên được giao ở đơn vị cấp trên"
      };
    });
    const visibleUnitIds = new Set(units.map((u) => u.id));
    const posView = positions
      .filter((p) => !visibleIds || visibleUnitIds.has(p.unit_id) || units.some((u) => ancestors(all, u.id).includes(p.unit_id)))
      .map((p) => {
        const held = asg.filter((a) => a.position_id === p.id && (!visibleIds || visibleUnitIds.has(a.unit_id)));
        return { ...p, headcount_budget: Number(p.headcount_budget), unit_name: all.find((u) => u.id === p.unit_id)?.name ?? null, headcount_actual: held.length, fte_actual: fteTotal(held.map((a) => a.fte)), variance: held.length - Number(p.headcount_budget), partial: Boolean(visibleIds) };
      });
    const ver = await currentOrgVersion(ctx, e.id);
    const versions = await ctx.q<{ version_no: number; effective_from: string; approved_by: string | null; approved_at: string | null; change_id: string | null }>("SELECT version_no, effective_from::text AS effective_from, approved_by, approved_at, change_id FROM org_versions WHERE legal_entity_id = $1 ORDER BY version_no DESC", [e.id]);
    const changeTitles = await ctx.q<{ id: string; title: string }>("SELECT id, title FROM org_changes WHERE id = ANY($1)", [versions.map((v) => v.change_id).filter(Boolean)]);
    const names = await userNames(ctx, versions.map((v) => v.approved_by));
    const pending = await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM org_changes WHERE legal_entity_id = $1 AND status = 'pending'", [e.id]);
    const roots = view.filter((u) => !u.parent_id || !visibleUnitIds.has(u.parent_id));
    const totalHc = visibleIds ? view.filter((u) => roots.includes(u)).reduce((s, u) => s + u.headcount_total, 0) : asg.length;
    return sendOk(reply, {
      as_of: asOf,
      org_version: { version_no: ver.version_no, effective_from: ver.effective_from },
      pending_changes: Number(pending[0]?.n ?? 0),
      units: view,
      positions: posView,
      totals: {
        headcount: totalHc,
        fte: visibleIds ? fteTotal(roots.map((u) => u.fte_total)) : fteTotal(asg.map((a) => a.fte)),
        positions_budget: posView.reduce((s, p) => s + p.headcount_budget, 0),
        fte_budget: fteTotal(posView.map((p) => p.fte_budget))
      },
      versions: versions.map((v) => ({ version_no: Number(v.version_no), effective_from: v.effective_from, approved_by_name: v.approved_by ? names.get(v.approved_by) ?? null : null, approved_at: iso(v.approved_at), change_id: v.change_id, change_title: changeTitles.find((c) => c.id === v.change_id)?.title ?? null })),
      scope_partial: Boolean(visibleIds)
    }, ctx.meta({ as_of: asOf, freshness: "fresh", completeness: visibleIds ? "partial" : "complete", definition_version: `org_v${ver.version_no}`, warnings: visibleIds ? ["Chỉ hiển thị đơn vị trong phạm vi được giao"] : [] }));
  });

  /** Danh sách đề xuất thay đổi tổ chức (theo phạm vi). */
  app.get("/api/v1/org-changes", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("org.read");
    const e = ctx.requireEntity();
    const { status } = z.object({ status: z.enum(["pending", "applied", "rejected", "stale", "cancelled", "all"]).default("all") }).parse(req.query ?? {});
    let rows = await ctx.q<OrgChangeRow>(`SELECT ${CHANGE_COLS} FROM org_changes WHERE legal_entity_id = $1 ${status === "all" ? "" : "AND status = $2"} ORDER BY created_at DESC LIMIT 100`, status === "all" ? [e.id] : [e.id, status]);
    if (ctx.scope.mode !== "entity") {
      const vis = await ctx.visibleEmploymentIds();
      const units = new Set(ctx.scope.unit_ids ?? []);
      rows = rows.filter((r) => {
        const p = r.payload as Record<string, unknown>;
        return (typeof p.employment_id === "string" && vis?.includes(p.employment_id)) || [p.unit_id, p.to_unit_id, p.parent_id, p.new_parent_id].some((u) => typeof u === "string" && units.has(u));
      });
    }
    const names = await userNames(ctx, rows.flatMap((r) => [r.created_by, r.decided_by]));
    const aprs = await ctx.q<{ id: string; state: string }>("SELECT id, state FROM approval_requests WHERE id = ANY($1)", [rows.map((r) => r.approval_id).filter(Boolean)]);
    return sendOk(reply, rows.map((r) => changeView(r, names, aprs.find((a) => a.id === r.approval_id))), ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  /** Mô phỏng (không ghi): xem trước ảnh hưởng tới quản lý, người duyệt, cost center, quyền, định biên. */
  app.post("/api/v1/org-changes/simulate", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("org.propose", "org.approve");
    const e = ctx.requireEntity();
    const body = zSimulate.parse(req.body ?? {});
    if (body.effective_from < ctx.today()) throw new DomainError("VALIDATION_FAILED", "Thay đổi tổ chức không áp dụng hồi tố; chọn ngày từ hôm nay", { fieldErrors: { effective_from: `Từ ${vnDate(ctx.today())}` } });
    await assertNotLocked(ctx, e.id, body.effective_from);
    const ver = await currentOrgVersion(ctx, e.id);
    const an = await analyze(ctx, ctx, e.id, body.change, body.effective_from, "propose");
    return sendOk(reply, { title: an.title, payload: an.payload, effective_from: body.effective_from, base_org_version: ver.version_no, impact: an.impact, warnings: an.warnings }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", definition_version: `org_v${ver.version_no}`, warnings: an.warnings }));
  });

  /** Đề xuất thay đổi (org.propose): cần org version hiện tại; cây đổi trong lúc xem → 409, mô phỏng lại. */
  app.post("/api/v1/org-changes", async (req, reply) =>
    withIdempotency(req, reply, "POST /org-changes", async () => {
      const ctx = req.ctx;
      ctx.require("org.propose");
      const e = ctx.requireEntity();
      const body = zPropose.parse(req.body ?? {});
      if (body.effective_from < ctx.today()) throw new DomainError("VALIDATION_FAILED", "Thay đổi tổ chức không áp dụng hồi tố; chọn ngày từ hôm nay", { fieldErrors: { effective_from: `Từ ${vnDate(ctx.today())}` } });
      await assertNotLocked(ctx, e.id, body.effective_from);
      const ver = await currentOrgVersion(ctx, e.id);
      if (ver.version_no !== body.expected_org_version) throw new DomainError("VERSION_CONFLICT", `Cây tổ chức đã đổi (phiên bản ${ver.version_no}, bạn mô phỏng trên ${body.expected_org_version}). Mô phỏng lại trước khi gửi.`, { currentVersion: ver.version_no, context: { current_version: ver.version_no } });
      const an = await analyze(ctx, ctx, e.id, body.change, body.effective_from, "propose");
      const id = newId("orgc");
      const hash = orgChangeHash({ id, kind: body.change.kind, payload: an.payload, effective_from: body.effective_from, base_org_version: ver.version_no });
      const empId = an.payload.kind === "transfer" ? an.payload.employment_id : null;
      const out = await ctx.tx(async (q) => {
        const now = ctx.nowIso();
        await q.query(
          "INSERT INTO org_changes (id, tenant_id, legal_entity_id, kind, title, payload, effective_from, base_org_version, impact, proposal_hash, status, reason, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending',$11,$12,$13,1)",
          [id, ctx.tenant.id, e.id, body.change.kind, an.title, JSON.stringify(an.payload), body.effective_from, ver.version_no, JSON.stringify(an.impact), hash, body.reason, ctx.user.id, now]
        );
        const aprId = await createApproval(ctx, q, { kind: "org_change", subject_type: "org_change", subject_id: id, subject_version: 1, subject_hash: hash, title: `${an.title} từ ${vnDate(body.effective_from)}`, summary: body.reason, requested_for_employment_id: empId, assignee_role: "ceo", due_at: new Date(ctx.now().getTime() + 7 * 86_400_000).toISOString() });
        await q.query("UPDATE org_changes SET approval_id = $2 WHERE id = $1", [id, aprId]);
        await ctx.audit(q, { action: "org_change.proposed", object_type: "org_change", object_id: id, summary: `Đề xuất: ${an.title} (hiệu lực ${vnDate(body.effective_from)}, trên phiên bản ${ver.version_no})`, reason: body.reason });
        await ctx.outbox(q, { aggregate_type: "org_change", aggregate_id: id, type: "OrgChangeProposed", payload: { change_id: id, approval_id: aprId, proposal_hash: hash } });
        return (await loadChange(q, id))!;
      });
      const names = await userNames(ctx, [out.created_by]);
      return { status: 201, body: { data: changeView(out, names, { state: "pending" }), meta: ctx.meta({ warnings: an.warnings }) } };
    }, { required: true })
  );

  /** Duyệt/từ chối (org.approve): người đề xuất không tự duyệt; hash hoặc org version lệch → APPROVAL_STALE. */
  app.post("/api/v1/org-changes/:id/approve", async (req, reply) =>
    withIdempotency(req, reply, "POST /org-changes/:id/approve", async () => {
      const ctx = req.ctx;
      ctx.require("org.approve");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = zDecision.parse(req.body ?? {});
      const row = await loadChange(ctx, id);
      if (!row || row.legal_entity_id !== e.id) throw new DomainError("NOT_FOUND");
      if (row.status !== "pending") throw new DomainError(row.status === "stale" ? "APPROVAL_STALE" : "CONFLICT", row.status === "stale" ? "Đề xuất dựa trên phiên bản cây cũ; cần mô phỏng và đề xuất lại" : `Đề xuất đã ở trạng thái ${row.status}`);
      const r = await decideVia(ctx, row.approval_id, body);
      const after = (await loadChange(ctx, id))!;
      const names = await userNames(ctx, [after.created_by, after.decided_by]);
      return { status: 200, body: { data: { change: changeView(after, names, { state: r.approval.state }), approval: { id: r.approval.id, state: r.approval.state }, result: r.result ?? null }, meta: ctx.meta() } };
    }, { required: true })
  );
}
