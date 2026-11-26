/**
 * G3 · S14 Xếp ca và đổi ca.
 * GET /rosters · GET /rosters/effective · POST /rosters · POST /rosters/:id/assignments · POST /roster-simulations · POST /rosters/:id/publish
 * POST /shift-swaps · POST /shift-swaps/:id/respond · POST /shift-swaps/:id/decide
 * - Mô phỏng: trùng ca (T037, chặn công bố), nghỉ giữa hai ca, thiếu kỹ năng có bằng chứng, coverage theo nhu cầu, sửa lịch quá khứ.
 * - Công bố tạo phiên bản + hash; bản trước bị thay thế. Bản nháp không ảnh hưởng mobile/payroll (chỉ đọc bản đã công bố, T038).
 * - Đổi ca có người đề nghị/nhận/quản lý; làm thiếu coverage → chặn hoặc chuyển HR duyệt theo nhu cầu phủ ca (T039).
 * - Gợi ý lịch là quy tắc tất định (kỹ năng, khả dụng, nghỉ giữa ca, số ca đã xếp), KHÔNG dùng thuộc tính nhạy cảm.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import type { Queryable } from "@taki/db";
import { addDays, dateList, dayOfWeek, localParts, localToUtc, materializeShift, newId, proposalHash, restBetween, shiftsOverlap, type MaterializedShift } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import { createApproval, decideApproval, registerApprovalHandler, type ApprovalRow } from "../../lib/approvals";
import type { Ctx } from "../../context";
import { assertCanSee, dmy, envOf, pendingApproval, routeApprover } from "./g3-common";
import { loadTemplates, resolveTemplate, toTemplate, ymd, PUBLISHED_ASSIGNMENTS_SQL, type CalcEnv, type TemplateRow } from "./g3-time-calc";

const dateZ = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const AssignZ = z.strictObject({ employment_id: z.string().max(80), business_date: dateZ, shift_template_id: z.string().max(80).nullable(), replace_assignment_id: z.string().max(120).nullable().optional(), expected_version: z.number().int(), dry_run: z.boolean().default(false) });
const CreateDraftZ = z.strictObject({ unit_id: z.string().max(80), period: z.string().regex(/^\d{4}-\d{2}$/), note: z.string().trim().max(300).optional() });
const SimZ = z.strictObject({ roster_version_id: z.string().max(80), propose: z.boolean().default(false) });
const PublishZ = z.strictObject({ expected_version: z.number().int(), note: z.string().trim().max(300).optional() });
const SwapZ = z.strictObject({ from_assignment_id: z.string().max(120), to_employment_id: z.string().max(80), to_assignment_id: z.string().max(120).nullable().optional(), reason: z.string().trim().min(5).max(500), recipient_consent: z.boolean().default(false), acknowledge_warnings: z.boolean().default(false) });
const RespondZ = z.strictObject({ accept: z.boolean(), expected_version: z.number().int() });
const DecideZ = z.strictObject({ decision: z.enum(["approved", "rejected"]), reason: z.string().trim().max(1000).optional(), expected_subject_hash: z.string().max(200).optional() });

const q2 = (ctx: Ctx): Queryable => ({ query: async (sql, p) => ({ rows: await ctx.q(sql, p) }) });

export const SCHEDULING_CRITERIA = "Kỹ năng có bằng chứng, khả dụng (không nghỉ, không trùng ca), thời gian nghỉ giữa hai ca, số ca đã xếp trong tuần. Không dùng thuộc tính nhạy cảm (tuổi, giới tính, sức khoẻ, thai sản, tôn giáo, dân tộc...) để xếp hay suy đoán khả năng làm việc.";

interface AsgRow { id: string; roster_version_id: string; employment_id: string; business_date: string; shift_template_id: string; status: string; location_id?: string | null }
interface VersionRow { id: string; legal_entity_id: string; unit_id: string; period_from: string; period_to: string; version_no: number; status: string; published_hash: string | null; published_at: string | null; published_by: string | null; note: string | null; version: number; created_at: string }
export interface SimIssue { code: string; severity: "blocker" | "warning"; message: string; employment_id?: string; business_date?: string; shift_code?: string; assignment_ids?: string[] }
interface CoverageRow { date: string; shift_code: string; required: number; assigned: number; gap: number; skill: string | null; on_gap: string; requirement_id: string }
export interface SimResult { blockers: SimIssue[]; warnings: SimIssue[]; coverage: CoverageRow[]; stats: { assignments: number; employees: number } }

const normVersion = (r: Record<string, any>): VersionRow => ({ ...r, period_from: ymd(r.period_from), period_to: ymd(r.period_to), version_no: Number(r.version_no), version: Number(r.version), published_at: r.published_at ? iso(r.published_at) : null, created_at: iso(r.created_at)! } as VersionRow);
const normAsg = (r: Record<string, any>): AsgRow => ({ id: r.id, roster_version_id: r.roster_version_id, employment_id: r.employment_id, business_date: ymd(r.business_date), shift_template_id: r.shift_template_id, status: r.status, location_id: r.location_id ?? null });

interface RosterData {
  version: VersionRow;
  templates: TemplateRow[];
  assignments: AsgRow[];
  published: AsgRow[] | null;
  emps: Map<string, { code: string; name: string; hire: string; last: string | null; title: string | null }>;
  skills: Map<string, Set<string>>;
  reqs: { id: string; shift_code: string; weekdays: number[]; required_count: number; skill_code: string | null; on_gap: string }[];
  minRest: number;
  leaves: Map<string, { start: number; end: number; label: string }[]>;
}

async function loadVersion(q: Queryable, entityId: string, id: string): Promise<VersionRow | null> {
  const r = (await q.query("SELECT * FROM roster_versions WHERE id = $1 AND legal_entity_id = $2", [id, entityId])).rows[0];
  return r ? normVersion(r) : null;
}

/** Tải dữ liệu mô phỏng cho một phiên bản roster (đơn vị + tháng). */
async function loadRosterData(q: Queryable, env: CalcEnv, version: VersionRow): Promise<RosterData> {
  const templates = await loadTemplates(q, env.legal_entity_id);
  const assignments = (await q.query("SELECT * FROM shift_assignments WHERE roster_version_id = $1 AND status = 'planned' ORDER BY business_date, employment_id", [version.id])).rows.map(normAsg);
  const published = version.status === "draft" ? (await q.query("SELECT sa.* FROM shift_assignments sa JOIN roster_versions rv ON rv.id = sa.roster_version_id WHERE rv.legal_entity_id = $1 AND rv.unit_id = $2 AND rv.period_from = $3 AND rv.status = 'published' AND sa.status = 'planned'", [env.legal_entity_id, version.unit_id, version.period_from])).rows.map(normAsg) : null;
  const empRows = (await q.query(
    `SELECT DISTINCT em.id, em.employee_code, p.full_name, em.hire_date, em.last_work_date, pos.title FROM employments em JOIN persons p ON p.id = em.person_id
       JOIN assignments a ON a.employment_id = em.id AND a.unit_id = $2 AND a.valid_from < $4 AND (a.valid_to IS NULL OR a.valid_to > $3)
       LEFT JOIN positions pos ON pos.id = a.position_id
      WHERE em.legal_entity_id = $1 AND em.hire_date < $4 AND (em.last_work_date IS NULL OR em.last_work_date >= $3)`,
    [env.legal_entity_id, version.unit_id, version.period_from, version.period_to]
  )).rows;
  const emps = new Map(empRows.map((r) => [r.id as string, { code: r.employee_code, name: r.full_name, hire: ymd(r.hire_date), last: r.last_work_date ? ymd(r.last_work_date) : null, title: r.title ?? null }]));
  for (const a of assignments) if (!emps.has(a.employment_id)) {
    const r = (await q.query("SELECT em.id, em.employee_code, p.full_name, em.hire_date, em.last_work_date FROM employments em JOIN persons p ON p.id = em.person_id WHERE em.id = $1", [a.employment_id])).rows[0];
    if (r) emps.set(r.id, { code: r.employee_code, name: r.full_name, hire: ymd(r.hire_date), last: r.last_work_date ? ymd(r.last_work_date) : null, title: null });
  }
  const ids = [...emps.keys()];
  const skillRows = (await q.query("SELECT employment_id, skill_code FROM shift_skill_evidence WHERE employment_id = ANY($1) AND valid_from <= $2 AND (valid_to IS NULL OR valid_to > $2)", [ids, version.period_from])).rows;
  const skills = new Map<string, Set<string>>();
  for (const s of skillRows) (skills.get(s.employment_id) ?? skills.set(s.employment_id, new Set()).get(s.employment_id)!).add(s.skill_code);
  const reqs = (await q.query("SELECT id, shift_code, weekdays, required_count, skill_code, on_gap FROM shift_coverage_requirements WHERE legal_entity_id = $1 AND unit_id = $2 AND valid_from <= $3 AND (valid_to IS NULL OR valid_to > $3)", [env.legal_entity_id, version.unit_id, version.period_from])).rows.map((r) => ({ id: r.id, shift_code: r.shift_code, weekdays: (r.weekdays ?? []).map(Number), required_count: Number(r.required_count), skill_code: r.skill_code ?? null, on_gap: r.on_gap }));
  const profile = (await q.query("SELECT min_rest_minutes FROM time_rule_profiles WHERE legal_entity_id = $1 ORDER BY valid_from DESC LIMIT 1", [env.legal_entity_id])).rows[0];
  const lv = (await q.query("SELECT lr.employment_id, lr.start_at, lr.end_at, lt.name, lt.privacy_level FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE lr.employment_id = ANY($1) AND lr.status = 'approved' AND lr.end_at > $2 AND lr.start_at < $3", [ids, new Date(localToUtc(version.period_from, "00:00", env.timezone)).toISOString(), new Date(localToUtc(version.period_to, "00:00", env.timezone)).toISOString()])).rows;
  const leaves = new Map<string, { start: number; end: number; label: string }[]>();
  for (const l of lv) (leaves.get(l.employment_id) ?? leaves.set(l.employment_id, []).get(l.employment_id)!).push({ start: Date.parse(iso(l.start_at)!), end: Date.parse(iso(l.end_at)!), label: l.privacy_level === "sensitive" ? "Vắng (lý do riêng)" : l.name });
  return { version, templates, assignments, published, emps, skills, reqs, minRest: Number(profile?.min_rest_minutes ?? 720), leaves };
}

function mat(rd: RosterData, a: AsgRow, tz: string): { shift: MaterializedShift; tpl: TemplateRow } | null {
  const tpl = resolveTemplate(rd.templates, a.shift_template_id, a.business_date);
  if (!tpl) return null;
  return { shift: materializeShift(a.business_date, toTemplate(tpl), tz), tpl };
}

/** Mô phỏng lịch: chỉ các ngày từ hôm nay trở đi bị chặn/cảnh báo (quá khứ là lịch sử, sửa qua quy trình sửa công). */
export function simulateRoster(rd: RosterData, set: AsgRow[], env: CalcEnv): SimResult {
  const blockers: SimIssue[] = [];
  const warnings: SimIssue[] = [];
  const tz = env.timezone;
  const name = (id: string) => rd.emps.get(id)?.code ?? id;
  const byEmp = new Map<string, { a: AsgRow; shift: MaterializedShift; tpl: TemplateRow }[]>();
  for (const a of set) {
    const m = mat(rd, a, tz);
    if (!m) { blockers.push({ code: "UNKNOWN_TEMPLATE", severity: "blocker", message: `Ca ${a.shift_template_id} không tồn tại`, employment_id: a.employment_id, business_date: a.business_date, assignment_ids: [a.id] }); continue; }
    (byEmp.get(a.employment_id) ?? byEmp.set(a.employment_id, []).get(a.employment_id)!).push({ a, ...m });
    const emp = rd.emps.get(a.employment_id);
    if (a.business_date >= env.today && emp && (a.business_date < emp.hire || (emp.last && a.business_date > emp.last))) blockers.push({ code: "OUTSIDE_EMPLOYMENT", severity: "blocker", message: `${name(a.employment_id)} không trong thời gian làm việc ngày ${dmy(a.business_date)}`, employment_id: a.employment_id, business_date: a.business_date, assignment_ids: [a.id] });
    if (a.business_date >= env.today) {
      const have = rd.skills.get(a.employment_id) ?? new Set();
      const miss = (m.tpl.required_skills ?? []).filter((s) => !have.has(s));
      if (miss.length) warnings.push({ code: "SKILL_MISSING", severity: "warning", message: `${name(a.employment_id)} chưa có bằng chứng kỹ năng ${miss.join(", ")} cho ca ${m.tpl.code} ngày ${dmy(a.business_date)}`, employment_id: a.employment_id, business_date: a.business_date, shift_code: m.tpl.code, assignment_ids: [a.id] });
      const lv = (rd.leaves.get(a.employment_id) ?? []).find((l) => l.start <= m.shift.blocks[0].start && l.end >= m.shift.blocks[m.shift.blocks.length - 1].end);
      if (lv) warnings.push({ code: "LEAVE_CONFLICT", severity: "warning", message: `${name(a.employment_id)} có đơn nghỉ đã duyệt ngày ${dmy(a.business_date)} (${lv.label})`, employment_id: a.employment_id, business_date: a.business_date, assignment_ids: [a.id] });
    }
  }
  for (const [emp, list] of byEmp) {
    list.sort((x, y) => x.shift.blocks[0].start - y.shift.blocks[0].start);
    for (let i = 1; i < list.length; i++) {
      const p = list[i - 1];
      const c = list[i];
      if (c.a.business_date < env.today) continue;
      if (shiftsOverlap(p.shift, c.shift)) blockers.push({ code: "OVERLAP", severity: "blocker", message: `${name(emp)} bị xếp hai ca trùng giờ (${p.tpl.code} ${dmy(p.a.business_date)} và ${c.tpl.code} ${dmy(c.a.business_date)})`, employment_id: emp, business_date: c.a.business_date, shift_code: c.tpl.code, assignment_ids: [p.a.id, c.a.id] });
      else {
        const rest = restBetween(p.shift, c.shift);
        if (rest < rd.minRest) warnings.push({ code: "REST_SHORT", severity: "warning", message: `${name(emp)} nghỉ giữa hai ca ${Math.floor(rest / 60)} giờ ${rest % 60} phút, thấp hơn ${rd.minRest / 60} giờ theo quy tắc (${dmy(p.a.business_date)} → ${dmy(c.a.business_date)})`, employment_id: emp, business_date: c.a.business_date, assignment_ids: [p.a.id, c.a.id] });
      }
    }
  }
  const coverage: CoverageRow[] = [];
  const codeOf = new Map(set.map((a) => [a.id, resolveTemplate(rd.templates, a.shift_template_id, a.business_date)?.code ?? null]));
  for (const d of dateList(rd.version.period_from, rd.version.period_to)) {
    for (const r of rd.reqs) {
      if (!r.weekdays.includes(dayOfWeek(d))) continue;
      const assigned = new Set(set.filter((a) => a.business_date === d && codeOf.get(a.id) === r.shift_code && (!r.skill_code || rd.skills.get(a.employment_id)?.has(r.skill_code))).map((a) => a.employment_id)).size;
      const gap = Math.max(0, r.required_count - assigned);
      coverage.push({ date: d, shift_code: r.shift_code, required: r.required_count, assigned, gap, skill: r.skill_code, on_gap: r.on_gap, requirement_id: r.id });
      if (gap && d >= env.today) blockers.push({ code: "COVERAGE_GAP", severity: "blocker", message: `Ca ${r.shift_code} ngày ${dmy(d)} thiếu ${gap} người${r.skill_code ? ` có kỹ năng ${r.skill_code}` : ""} (cần ${r.required_count}, đã xếp ${assigned})`, business_date: d, shift_code: r.shift_code });
    }
  }
  if (rd.published && rd.version.status === "draft") {
    const key = (a: AsgRow) => `${a.employment_id}|${a.business_date}|${resolveTemplate(rd.templates, a.shift_template_id, a.business_date)?.code}`;
    const pub = new Set(rd.published.filter((a) => a.business_date < env.today).map(key));
    const dr = new Set(set.filter((a) => a.business_date < env.today).map(key));
    const diff = [...pub].filter((k) => !dr.has(k)).concat([...dr].filter((k) => !pub.has(k)));
    if (diff.length) blockers.push({ code: "PAST_CHANGE", severity: "blocker", message: `${diff.length} thay đổi lịch cho ngày đã qua; chỉnh lịch quá khứ phải qua quy trình sửa công` });
  }
  return { blockers, warnings, coverage, stats: { assignments: set.length, employees: byEmp.size } };
}

/** Gợi ý tất định cho bản nháp: bỏ ca trùng (ca chưa có trong bản công bố), lấp vị trí thiếu bằng người rảnh có kỹ năng. */
function suggest(rd: RosterData, set: AsgRow[], sim: SimResult, env: CalcEnv) {
  const out: { action: "remove" | "assign"; employment_id: string; employee_code: string; business_date: string; shift_code: string; shift_template_id: string | null; assignment_id?: string; reason: string }[] = [];
  const pubKeys = new Set((rd.published ?? []).map((a) => `${a.employment_id}|${a.business_date}|${a.shift_template_id}`));
  for (const b of sim.blockers.filter((x) => x.code === "OVERLAP")) {
    const ids = b.assignment_ids ?? [];
    const drop = set.filter((a) => ids.includes(a.id)).find((a) => !pubKeys.has(`${a.employment_id}|${a.business_date}|${a.shift_template_id}`)) ?? set.find((a) => a.id === ids[ids.length - 1]);
    if (drop) out.push({ action: "remove", employment_id: drop.employment_id, employee_code: rd.emps.get(drop.employment_id)?.code ?? drop.employment_id, business_date: drop.business_date, shift_code: resolveTemplate(rd.templates, drop.shift_template_id, drop.business_date)?.code ?? "", shift_template_id: drop.shift_template_id, assignment_id: drop.id, reason: "Bỏ ca gây trùng giờ (ca thêm trong bản nháp)" });
  }
  const weekCount = (emp: string, d: string) => set.filter((a) => a.employment_id === emp && Math.abs(Date.parse(a.business_date) - Date.parse(d)) < 4 * 86_400_000).length;
  for (const g of sim.coverage.filter((c) => c.gap > 0 && c.date >= env.today)) {
    const tpl = rd.templates.filter((t) => t.code === g.shift_code).find((t) => t.valid_from <= g.date && (!t.valid_to || g.date < t.valid_to));
    if (!tpl) continue;
    const shift = materializeShift(g.date, toTemplate(tpl), env.timezone);
    const cands = [...rd.emps.entries()].filter(([id, e]) => {
      if (g.date < e.hire || (e.last && g.date > e.last)) return false;
      if (g.skill && !rd.skills.get(id)?.has(g.skill)) return false;
      if (set.some((a) => a.employment_id === id && a.business_date === g.date)) return false;
      if ((rd.leaves.get(id) ?? []).some((l) => l.start < shift.blocks[shift.blocks.length - 1].end && l.end > shift.blocks[0].start)) return false;
      for (const a of set.filter((x) => x.employment_id === id && Math.abs(Date.parse(x.business_date) - Date.parse(g.date)) <= 86_400_000)) {
        const m = mat(rd, a, env.timezone);
        if (m && (shiftsOverlap(m.shift, shift) || restBetween(m.shift, shift) < rd.minRest)) return false;
      }
      return true;
    }).sort((x, y) => weekCount(x[0], g.date) - weekCount(y[0], g.date) || x[1].code.localeCompare(y[1].code)).slice(0, g.gap);
    for (const [id, e] of cands) out.push({ action: "assign", employment_id: id, employee_code: e.code, business_date: g.date, shift_code: g.shift_code, shift_template_id: tpl.id, reason: `Có kỹ năng ${g.skill ?? "phù hợp"}, rảnh ngày ${dmy(g.date)}, đủ nghỉ giữa ca, ít ca trong tuần` });
  }
  return out;
}

export function rosterHash(set: AsgRow[]): string {
  return `roster:${hashPayload(set.map((a) => [a.employment_id, a.business_date, a.shift_template_id]).sort()).slice(0, 24)}`;
}
const swapHash = (s: { roster_version_id: string; business_date: string; from_employment_id: string; from_assignment_id: string; to_employment_id: string; to_assignment_id: string | null }) =>
  proposalHash({ roster_version_id: s.roster_version_id, business_date: s.business_date, from: s.from_employment_id, from_assignment: s.from_assignment_id, to: s.to_employment_id, to_assignment: s.to_assignment_id });

function unitInScope(ctx: Ctx, unitId: string) {
  if (ctx.scope.mode === "entity") return true;
  if (ctx.scope.mode === "units") return (ctx.scope.unit_ids ?? []).includes(unitId);
  return false;
}

function mondayOf(d: string) {
  const w = dayOfWeek(d);
  return addDays(d, w === 0 ? -6 : 1 - w);
}

/** Áp dụng đổi ca đã duyệt vào bản công bố (phiên bản dòng + hash mới) và các bản nháp cùng kỳ còn khớp. */
async function applySwap(ctx: Ctx, q: Queryable, swapId: string) {
  const s = (await q.query("SELECT * FROM shift_swap_requests WHERE id = $1", [swapId])).rows[0];
  const from = (await q.query("SELECT * FROM shift_assignments WHERE id = $1 AND status = 'planned'", [s.from_assignment_id])).rows[0];
  const to = s.to_assignment_id ? (await q.query("SELECT * FROM shift_assignments WHERE id = $1 AND status = 'planned'", [s.to_assignment_id])).rows[0] : null;
  if (!from || (s.to_assignment_id && !to)) throw new DomainError("APPROVAL_STALE", "Lịch đã thay đổi sau khi đề nghị đổi ca; cần tạo đề nghị mới");
  const now = ctx.nowIso();
  await q.query("UPDATE shift_assignments SET status = 'swapped' WHERE id = ANY($1)", [[from.id, ...(to ? [to.id] : [])]]);
  const newIds: string[] = [];
  const ins = async (emp: string, tplId: string, loc: string | null) => {
    const id = newId("sa");
    newIds.push(id);
    await q.query("INSERT INTO shift_assignments (id, tenant_id, roster_version_id, employment_id, business_date, shift_template_id, location_id, status, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'planned',$8)", [id, ctx.tenant.id, from.roster_version_id, emp, from.business_date, tplId, loc, now]);
  };
  await ins(s.to_employment_id, from.shift_template_id, from.location_id);
  if (to) await ins(s.from_employment_id, to.shift_template_id, to.location_id);
  const all = (await q.query("SELECT * FROM shift_assignments WHERE roster_version_id = $1 AND status = 'planned'", [from.roster_version_id])).rows.map(normAsg);
  const hash = rosterHash(all);
  await q.query("UPDATE roster_versions SET published_hash = $2, note = COALESCE(note || ' | ', '') || $3, version = version + 1 WHERE id = $1", [from.roster_version_id, hash, `Đổi ca ${swapId} ngày ${dmy(ymd(from.business_date))}`]);
  // Bản nháp cùng đơn vị/kỳ: phản ánh đổi ca nếu ô còn khớp lịch gốc
  const rv = (await q.query("SELECT unit_id, period_from FROM roster_versions WHERE id = $1", [from.roster_version_id])).rows[0];
  const drafts = (await q.query("SELECT id FROM roster_versions WHERE unit_id = $1 AND period_from = $2 AND status = 'draft'", [rv.unit_id, rv.period_from])).rows;
  for (const d of drafts) {
    const a1 = (await q.query("SELECT id FROM shift_assignments WHERE roster_version_id = $1 AND employment_id = $2 AND business_date = $3 AND shift_template_id = $4 AND status = 'planned' LIMIT 1", [d.id, s.from_employment_id, from.business_date, from.shift_template_id])).rows[0];
    const a2 = to ? (await q.query("SELECT id FROM shift_assignments WHERE roster_version_id = $1 AND employment_id = $2 AND business_date = $3 AND shift_template_id = $4 AND status = 'planned' LIMIT 1", [d.id, s.to_employment_id, to.business_date, to.shift_template_id])).rows[0] : null;
    if (a1) await q.query("UPDATE shift_assignments SET employment_id = $2 WHERE id = $1", [a1.id, s.to_employment_id]);
    if (a2) await q.query("UPDATE shift_assignments SET employment_id = $2 WHERE id = $1", [a2.id, s.from_employment_id]);
    if (a1 || a2) await q.query("UPDATE roster_versions SET version = version + 1 WHERE id = $1", [d.id]);
  }
  await q.query("UPDATE shift_swap_requests SET status = 'applied', decided_by = COALESCE(decided_by, $2), decided_at = COALESCE(decided_at, $3), version = version + 1 WHERE id = $1", [swapId, ctx.user.id, now]);
  await ctx.outbox(q, { aggregate_type: "roster_version", aggregate_id: from.roster_version_id, type: "RosterAmended", payload: { roster_version_id: from.roster_version_id, swap_id: swapId, hash } });
  return { swap_id: swapId, status: "applied", new_assignment_ids: newIds, roster_hash: hash };
}

registerApprovalHandler("roster_publish", {
  permission: "roster.manage",
  currentHash: async (_ctx, q, a) => {
    if (a.subject_type !== "shift_swap") return null;
    const s = (await q.query("SELECT * FROM shift_swap_requests WHERE id = $1", [a.subject_id])).rows[0];
    return s ? swapHash({ roster_version_id: s.roster_version_id, business_date: ymd(s.business_date), from_employment_id: s.from_employment_id, from_assignment_id: s.from_assignment_id, to_employment_id: s.to_employment_id, to_assignment_id: s.to_assignment_id ?? null }) : null;
  },
  validate: async (_ctx, q, a, d) => {
    if (a.subject_type !== "shift_swap") throw new DomainError("CAPABILITY_UNAVAILABLE", "Loại phê duyệt lịch không hỗ trợ đối tượng này");
    const s = (await q.query("SELECT status, from_assignment_id, to_assignment_id FROM shift_swap_requests WHERE id = $1", [a.subject_id])).rows[0];
    if (!s) throw new DomainError("NOT_FOUND");
    if (s.status !== "pending_approval") throw new DomainError("CONFLICT", `Đề nghị đổi ca đang ở trạng thái ${s.status}`);
    if (d.decision === "approved") {
      const ok = (await q.query("SELECT count(*)::int AS n FROM shift_assignments WHERE id = ANY($1) AND status = 'planned'", [[s.from_assignment_id, ...(s.to_assignment_id ? [s.to_assignment_id] : [])]])).rows[0];
      if (Number(ok.n) !== (s.to_assignment_id ? 2 : 1)) throw new DomainError("APPROVAL_STALE", "Lịch đã thay đổi sau khi đề nghị đổi ca");
    }
  },
  apply: async (ctx: Ctx, q: Queryable, a: ApprovalRow, d) => {
    if (d.decision === "rejected") {
      await q.query("UPDATE shift_swap_requests SET status = 'rejected', decided_by = $2, decided_at = $3, decision_reason = $4, version = version + 1 WHERE id = $1", [a.subject_id, ctx.user.id, ctx.nowIso(), d.reason ?? null]);
      return { swap_id: a.subject_id, status: "rejected" };
    }
    await q.query("UPDATE shift_swap_requests SET status = 'approved', decided_by = $2, decided_at = $3, decision_reason = $4, version = version + 1 WHERE id = $1", [a.subject_id, ctx.user.id, ctx.nowIso(), d.reason ?? null]);
    return applySwap(ctx, q, a.subject_id);
  }
});

/** Kiểm tra đổi ca trên bản đang công bố: trùng ca (chặn), coverage mới thiếu (chặn hoặc chuyển duyệt), cảnh báo nghỉ giữa ca/kỹ năng. */
async function evaluateSwap(q: Queryable, env: CalcEnv, swap: { roster_version_id: string; business_date: string; from_assignment_id: string; from_employment_id: string; to_employment_id: string; to_assignment_id: string | null }) {
  const version = (await loadVersion(q, env.legal_entity_id, swap.roster_version_id))!;
  const rd = await loadRosterData(q, env, version);
  const before = simulateRoster(rd, rd.assignments, env);
  const set = rd.assignments.map((a) => (a.id === swap.from_assignment_id ? { ...a, employment_id: swap.to_employment_id } : a.id === swap.to_assignment_id ? { ...a, employment_id: swap.from_employment_id } : a));
  const after = simulateRoster(rd, set, env);
  const involved = new Set([swap.from_employment_id, swap.to_employment_id]);
  const near = (d?: string) => !d || Math.abs(Date.parse(d) - Date.parse(swap.business_date)) <= 86_400_000;
  const overlaps = after.blockers.filter((b) => b.code === "OVERLAP" && involved.has(b.employment_id ?? "") && near(b.business_date));
  const gaps = after.coverage.filter((c) => c.date === swap.business_date && c.gap > (before.coverage.find((x) => x.date === c.date && x.requirement_id === c.requirement_id)?.gap ?? 0));
  const warnings = after.warnings.filter((w) => involved.has(w.employment_id ?? "") && near(w.business_date) && !before.warnings.some((x) => x.code === w.code && x.message === w.message));
  return { overlaps, gaps, warnings, blockGap: gaps.some((g) => g.on_gap === "block"), escalateGap: gaps.some((g) => g.on_gap === "escalate") };
}

export async function registerRosterRoutes(app: FastifyInstance) {
  app.get("/api/v1/rosters", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("roster.manage", "time.read");
    const e = ctx.requireEntity();
    const env = envOf(ctx);
    const qs = z.object({ unit_id: z.string().max(80).optional(), week_start: dateZ.optional(), version_id: z.string().max(80).optional() }).parse(req.query ?? {});
    const unitsAll = await ctx.q(`SELECT DISTINCT rv.unit_id AS id, (SELECT r.name FROM org_unit_revisions r WHERE r.unit_id = rv.unit_id ORDER BY r.valid_from DESC LIMIT 1) AS name,
                                          bool_or(rv.status = 'draft') AS has_draft FROM roster_versions rv WHERE rv.legal_entity_id = $1 GROUP BY rv.unit_id ORDER BY rv.unit_id`, [e.id]);
    const units = unitsAll.filter((u) => unitInScope(ctx, u.id));
    if (!units.length) throw new DomainError("SCOPE_DENIED", "Không có đơn vị nào trong phạm vi được xếp ca");
    const unitId = qs.unit_id ?? units.find((u) => u.has_draft)?.id ?? units[0].id;
    if (!units.some((u) => u.id === unitId)) throw new DomainError("NOT_FOUND");
    const versions = (await ctx.q("SELECT * FROM roster_versions WHERE legal_entity_id = $1 AND unit_id = $2 ORDER BY period_from DESC, version_no DESC", [e.id, unitId])).map(normVersion);
    let sel = qs.version_id ? versions.find((v) => v.id === qs.version_id) ?? null : null;
    if (qs.version_id && !sel) throw new DomainError("NOT_FOUND");
    // tuần mặc định: tuần đầu tiên bản nháp khác bản công bố (từ hôm nay), ngược lại tuần hiện tại
    let weekStart = qs.week_start ? mondayOf(qs.week_start) : null;
    const draft = versions.find((v) => v.status === "draft");
    if (!weekStart && draft && !sel) {
      const rd = await loadRosterData(q2(ctx), env, draft);
      const pubKey = new Set((rd.published ?? []).map((a) => `${a.employment_id}|${a.business_date}|${a.shift_template_id}`));
      const dKey = new Set(rd.assignments.map((a) => `${a.employment_id}|${a.business_date}|${a.shift_template_id}`));
      const changed = [...rd.assignments.filter((a) => !pubKey.has(`${a.employment_id}|${a.business_date}|${a.shift_template_id}`)).map((a) => a.business_date), ...(rd.published ?? []).filter((a) => !dKey.has(`${a.employment_id}|${a.business_date}|${a.shift_template_id}`)).map((a) => a.business_date)].filter((d) => d >= env.today).sort();
      if (changed.length) weekStart = mondayOf(changed[0]);
    }
    weekStart ??= mondayOf(env.today);
    const week = dateList(weekStart, addDays(weekStart, 7));
    sel ??= versions.find((v) => v.status === "draft" && v.period_from <= week[0] && week[0] < v.period_to) ?? versions.find((v) => v.status === "draft" && week.some((d) => v.period_from <= d && d < v.period_to)) ?? versions.find((v) => v.status === "published" && v.period_from <= week[0] && week[0] < v.period_to) ?? versions[0];
    const rd = await loadRosterData(q2(ctx), env, sel);
    const sim = simulateRoster(rd, rd.assignments, env);
    // ô ngoài kỳ của phiên bản chọn → bản đang công bố
    const outside = week.filter((d) => !(sel!.period_from <= d && d < sel!.period_to));
    const pubOutside = outside.length ? (await ctx.q(`${PUBLISHED_ASSIGNMENTS_SQL} AND rv.unit_id = $2 AND sa.business_date = ANY($3)`, [e.id, unitId, outside])).map((r) => ({ ...normAsg(r), roster_version_id: r.roster_version_id })) : [];
    const pubKeys = new Set((rd.published ?? []).map((a) => `${a.employment_id}|${a.business_date}|${a.shift_template_id}`));
    const conflictIds = new Set(sim.blockers.flatMap((b) => b.assignment_ids ?? []));
    const warnIds = new Set(sim.warnings.flatMap((b) => b.assignment_ids ?? []));
    const lp = (ms: number) => { const p = localParts(ms, env.timezone); return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`; };
    const cellOf = (a: AsgRow, source: string) => {
      const m = mat(rd, a, env.timezone);
      const night = Boolean(m?.shift.cross_midnight) || (m ? localParts(m.shift.blocks[0].start, env.timezone).hour >= 18 : false);
      return { assignment_id: a.id, shift_template_id: a.shift_template_id, code: m?.tpl.code ?? "?", name: m?.tpl.name ?? a.shift_template_id, color: m?.tpl.color ?? null, start: m ? lp(m.shift.blocks[0].start) : null, end: m ? lp(m.shift.blocks[m.shift.blocks.length - 1].end) : null, kind: night ? "night" : "day", source, changed: source === "draft" && !pubKeys.has(`${a.employment_id}|${a.business_date}|${a.shift_template_id}`), conflict: conflictIds.has(a.id), warning: warnIds.has(a.id) };
    };
    const inWeek = [...rd.assignments.filter((a) => week.includes(a.business_date)), ...pubOutside];
    const empIds = [...new Set([...[...rd.emps.entries()].filter(([, v]) => v.hire <= week[6] && (!v.last || v.last >= week[0])).map(([k]) => k), ...inWeek.map((a) => a.employment_id)])];
    const vis = await ctx.visibleEmploymentIds();
    const rows = empIds.filter((id) => !vis || vis.includes(id)).sort((a, b) => (rd.emps.get(a)?.code ?? a).localeCompare(rd.emps.get(b)?.code ?? b)).map((id) => {
      const emp = rd.emps.get(id);
      const cells: Record<string, unknown> = {};
      for (const d of week) {
        const items = inWeek.filter((a) => a.employment_id === id && a.business_date === d).map((a) => cellOf(a, outside.includes(d) ? "published" : sel!.status === "draft" ? "draft" : "published"));
        const dayStart = localToUtc(d, "00:00", env.timezone);
        const lv = (rd.leaves.get(id) ?? []).find((l) => l.start < dayStart + 86_400_000 && l.end > dayStart);
        cells[d] = { items, leave: lv?.label ?? null, employed: Boolean(emp && d >= emp.hire && (!emp.last || d <= emp.last)) };
      }
      return { employment_id: id, employee_code: emp?.code ?? id, full_name: emp?.name ?? id, title: emp?.title ?? null, skills: [...(rd.skills.get(id) ?? [])], cells };
    });
    const swaps = await ctx.q(`SELECT s.*, fe.employee_code AS from_code, fp.full_name AS from_name, te.employee_code AS to_code, tp.full_name AS to_name FROM shift_swap_requests s
       JOIN employments fe ON fe.id = s.from_employment_id JOIN persons fp ON fp.id = fe.person_id JOIN employments te ON te.id = s.to_employment_id JOIN persons tp ON tp.id = te.person_id
      WHERE s.legal_entity_id = $1 AND s.unit_id = $2 ORDER BY s.created_at DESC LIMIT 20`, [e.id, unitId]);
    const swapItems = [];
    for (const s of swaps) {
      const apr = s.status === "pending_approval" ? await pendingApproval(q2(ctx), "shift_swap", s.id) : null;
      const canDecide = Boolean(apr && apr.state === "pending" && ctx.has("roster.manage") && apr.requested_by !== ctx.user.id && ![s.from_employment_id, s.to_employment_id].includes(ctx.scope.employment_id) && (apr.assignee_id === ctx.user.id || (apr.assignee_role && ctx.roles.includes(apr.assignee_role))));
      const self = ctx.scope.employment_id === s.from_employment_id || ctx.scope.employment_id === s.to_employment_id;
      swapItems.push({ id: s.id, business_date: ymd(s.business_date), from: { employment_id: s.from_employment_id, code: s.from_code, name: s.from_name, assignment_id: s.from_assignment_id }, to: { employment_id: s.to_employment_id, code: s.to_code, name: s.to_name, assignment_id: s.to_assignment_id }, reason: self || ctx.has("roster.manage") ? s.reason : null, status: s.status, checks: s.checks, coverage_gap: s.coverage_gap, proposal_hash: s.proposal_hash, recipient_response: s.recipient_response, created_at: iso(s.created_at), version: Number(s.version), approval: apr ? { id: apr.id, state: apr.state, assignee_role: apr.assignee_role, subject_hash: apr.subject_hash, can_decide: canDecide, can_decide_reason: canDecide ? null : apr.requested_by === ctx.user.id ? "Người gửi không tự duyệt" : "Bạn không phải người được giao duyệt" } : null, can_respond: s.status === "proposed" && (ctx.scope.employment_id === s.to_employment_id || ctx.has("roster.manage")) });
    }
    const templates = rd.templates.filter((t) => t.status === "active" && t.valid_from <= week[6] && (!t.valid_to || t.valid_to > week[0])).map((t) => {
      const m = materializeShift(week[0], toTemplate(t), env.timezone);
      return { id: t.id, code: t.code, name: t.name, color: t.color, start: t.blocks[0].start, end: t.blocks[t.blocks.length - 1].end, cross_midnight: m.cross_midnight, required_skills: t.required_skills, revision: t.revision };
    });
    const isDraft = sel.status === "draft";
    const blockersWeek = sim.blockers.filter((b) => !b.business_date || week.includes(b.business_date));
    return sendOk(reply, {
      units, unit_id: unitId, week_start: weekStart, week_dates: week,
      versions: versions.map((v) => ({ id: v.id, period_from: v.period_from, period_to: v.period_to, version_no: v.version_no, status: v.status, published_hash: v.published_hash, published_at: v.published_at, note: v.note, version: v.version })),
      selected_version: { id: sel.id, status: sel.status, version_no: sel.version_no, version: sel.version, period_from: sel.period_from, period_to: sel.period_to, published_hash: sel.published_hash, note: sel.note },
      templates, rows,
      coverage: sim.coverage.filter((c) => week.includes(c.date)),
      simulation: { blockers: sim.blockers, warnings: sim.warnings, blockers_in_week: blockersWeek.length, counts: { blockers: sim.blockers.length, warnings: sim.warnings.length } },
      swaps: swapItems,
      criteria: SCHEDULING_CRITERIA,
      today: env.today,
      can: {
        edit: isDraft && ctx.has("roster.manage"), edit_reason: !isDraft ? "Bản đã công bố chỉ thay đổi qua đổi ca hoặc bản nháp mới" : !ctx.has("roster.manage") ? "Cần quyền xếp ca" : null,
        publish: isDraft && ctx.has("roster.publish") && sim.blockers.length === 0, publish_reason: !isDraft ? "Phiên bản đang chọn đã công bố" : !ctx.has("roster.publish") ? "Cần quyền công bố lịch" : sim.blockers.length ? `Còn ${sim.blockers.length} lỗi chặn (trùng ca, thiếu người...)` : null,
        create_draft: !versions.some((v) => v.status === "draft" && v.period_from === sel!.period_from) && ctx.has("roster.manage") && sel.status === "published", create_draft_reason: versions.some((v) => v.status === "draft" && v.period_from === sel!.period_from) ? "Đã có bản nháp cho kỳ này" : !ctx.has("roster.manage") ? "Cần quyền xếp ca" : null,
        swap: ctx.has("roster.manage") || Boolean(ctx.scope.employment_id && ctx.has("self.portal"))
      }
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", definition_version: sel.published_hash ?? `nháp v${sel.version}` }));
  });

  app.get("/api/v1/rosters/effective", async (req, reply) => {
    const ctx = req.ctx;
    const e = ctx.requireEntity();
    const env = envOf(ctx);
    const qs = z.object({ employment_id: z.string().max(80).optional(), from: dateZ, to: dateZ }).parse(req.query ?? {});
    const empId = qs.employment_id ?? ctx.scope.employment_id;
    if (!empId) throw new DomainError("SCOPE_DENIED", "Tài khoản không gắn hồ sơ nhân sự");
    await assertCanSee(ctx, empId, ["time.read", "roster.manage"]);
    if (qs.to < qs.from || dateList(qs.from, addDays(qs.to, 1)).length > 62) throw new DomainError("VALIDATION_FAILED", "Khoảng ngày không hợp lệ (tối đa 62 ngày)");
    const rows = await ctx.q(`${PUBLISHED_ASSIGNMENTS_SQL} AND sa.employment_id = $2 AND sa.business_date >= $3 AND sa.business_date <= $4 ORDER BY sa.business_date`, [e.id, empId, qs.from, qs.to]);
    const templates = await loadTemplates(q2(ctx), e.id);
    const drafts = await ctx.q("SELECT DISTINCT rv.id FROM shift_assignments sa JOIN roster_versions rv ON rv.id = sa.roster_version_id WHERE rv.legal_entity_id = $1 AND rv.status = 'draft' AND sa.employment_id = $2 AND sa.business_date >= $3 AND sa.business_date <= $4", [e.id, empId, qs.from, qs.to]);
    const lp = (ms: number) => { const p = localParts(ms, env.timezone); return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`; };
    return sendOk(reply, {
      employment_id: empId,
      shifts: rows.map((r) => {
        const d = ymd(r.business_date);
        const t = resolveTemplate(templates, r.shift_template_id, d);
        const m = t ? materializeShift(d, toTemplate(t), env.timezone) : null;
        return { business_date: d, assignment_id: r.id, roster_version_id: r.roster_version_id, shift_template_id: t?.id ?? r.shift_template_id, code: t?.code ?? null, name: t?.name ?? null, start: m ? lp(m.blocks[0].start) : null, end: m ? lp(m.blocks[m.blocks.length - 1].end) : null, paid_minutes: m?.expected_minutes ?? null };
      }),
      unpublished_drafts: drafts.map((d) => d.id),
      note: "Chỉ lịch đã công bố có hiệu lực cho chấm công di động và bảng công; bản nháp không ảnh hưởng."
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/rosters", async (req, reply) =>
    withIdempotency(req, reply, "POST /rosters", async () => {
      const ctx = req.ctx;
      ctx.require("roster.manage");
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const b = CreateDraftZ.parse(req.body ?? {});
      if (!unitInScope(ctx, b.unit_id)) throw new DomainError("NOT_FOUND");
      const from = `${b.period}-01`;
      const pub = (await ctx.q("SELECT * FROM roster_versions WHERE legal_entity_id = $1 AND unit_id = $2 AND period_from = $3 AND status = 'published'", [e.id, b.unit_id, from]))[0];
      if (!pub) throw new DomainError("NOT_FOUND", "Chưa có lịch đã công bố cho đơn vị và kỳ này");
      const dr = await ctx.q("SELECT id FROM roster_versions WHERE legal_entity_id = $1 AND unit_id = $2 AND period_from = $3 AND status = 'draft'", [e.id, b.unit_id, from]);
      if (dr.length) throw new DomainError("CONFLICT", "Đã có bản nháp cho kỳ này", { context: { roster_version_id: dr[0].id } });
      const out = await ctx.tx(async (q) => {
        const n = Number((await q.query<{ n: number }>("SELECT COALESCE(max(version_no),0)::int AS n FROM roster_versions WHERE legal_entity_id = $1 AND unit_id = $2 AND period_from = $3", [e.id, b.unit_id, from])).rows[0].n) + 1;
        const id = `rv_${b.unit_id}_${b.period.replace("-", "")}_${n}`;
        await q.query("INSERT INTO roster_versions (id, tenant_id, legal_entity_id, unit_id, period_from, period_to, version_no, status, note, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,'draft',$8,$9,$10,1)", [id, ctx.tenant.id, e.id, b.unit_id, from, ymd(pub.period_to), n, b.note ?? null, ctx.user.id, env.now]);
        const rows = (await q.query("SELECT * FROM shift_assignments WHERE roster_version_id = $1 AND status = 'planned'", [pub.id])).rows;
        for (const r of rows) await q.query("INSERT INTO shift_assignments (id, tenant_id, roster_version_id, employment_id, business_date, shift_template_id, location_id, status, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'planned',$8)", [newId("sa"), ctx.tenant.id, id, r.employment_id, ymd(r.business_date), r.shift_template_id, r.location_id, env.now]);
        await ctx.audit(q, { action: "roster.draft_created", object_type: "roster_version", object_id: id, summary: `Tạo bản nháp lịch ${b.unit_id} ${b.period} từ ${pub.id}` });
        return { id, version_no: n, status: "draft", copied_assignments: rows.length };
      });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/rosters/:id/assignments", async (req, reply) =>
    withIdempotency(req, reply, "POST /rosters/:id/assignments", async () => {
      const ctx = req.ctx;
      ctx.require("roster.manage");
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const { id } = req.params as { id: string };
      const b = AssignZ.parse(req.body ?? {});
      const v = await loadVersion(q2(ctx), e.id, id);
      if (!v || !unitInScope(ctx, v.unit_id)) throw new DomainError("NOT_FOUND");
      if (v.status !== "draft") throw new DomainError("CONFLICT", "Chỉ sửa trực tiếp bản nháp; lịch đã công bố đổi qua đề nghị đổi ca");
      assertVersion(v.version, b.expected_version, "Bản nháp lịch");
      await ctx.assertEmploymentVisible(b.employment_id);
      if (b.business_date <= env.today) throw new DomainError("VALIDATION_FAILED", "Không sửa lịch ngày đã qua hoặc hôm nay; dùng quy trình sửa công", { fieldErrors: { business_date: "Từ ngày mai" } });
      if (!(v.period_from <= b.business_date && b.business_date < v.period_to)) throw new DomainError("VALIDATION_FAILED", "Ngày ngoài kỳ của bản nháp", { fieldErrors: { business_date: "Ngoài kỳ" } });
      const rd = await loadRosterData(q2(ctx), env, v);
      if (!rd.emps.has(b.employment_id)) throw new DomainError("VALIDATION_FAILED", "Nhân sự không thuộc đơn vị của lịch", { fieldErrors: { employment_id: "Ngoài đơn vị" } });
      if (b.shift_template_id && !rd.templates.some((t) => t.id === b.shift_template_id && t.status === "active")) throw new DomainError("VALIDATION_FAILED", "Ca không hợp lệ", { fieldErrors: { shift_template_id: "Không hợp lệ" } });
      const replace = b.replace_assignment_id ? rd.assignments.find((a) => a.id === b.replace_assignment_id) : null;
      if (b.replace_assignment_id && (!replace || replace.employment_id !== b.employment_id || replace.business_date !== b.business_date)) throw new DomainError("NOT_FOUND");
      let set = [...rd.assignments];
      const newAsg: AsgRow | null = b.shift_template_id ? { id: replace?.id ?? `new_${b.employment_id}_${b.business_date}`, roster_version_id: v.id, employment_id: b.employment_id, business_date: b.business_date, shift_template_id: b.shift_template_id, status: "planned" } : null;
      if (replace) set = set.filter((a) => a.id !== replace.id);
      else if (!b.shift_template_id) set = set.filter((a) => !(a.employment_id === b.employment_id && a.business_date === b.business_date));
      if (newAsg) set.push(newAsg);
      const sim = simulateRoster(rd, set, env);
      const cellIssues = [...sim.blockers, ...sim.warnings].filter((x) => x.employment_id === b.employment_id && x.business_date && Math.abs(Date.parse(x.business_date) - Date.parse(b.business_date)) <= 86_400_000 || (x.code === "COVERAGE_GAP" && x.business_date === b.business_date));
      if (b.dry_run) return { status: 200, body: { data: { dry_run: true, issues: cellIssues, simulation: { counts: { blockers: sim.blockers.length, warnings: sim.warnings.length } } }, meta: ctx.meta() } };
      const out = await ctx.tx(async (q) => {
        if (replace) await q.query(b.shift_template_id ? "UPDATE shift_assignments SET shift_template_id = $2 WHERE id = $1" : "DELETE FROM shift_assignments WHERE id = $1", b.shift_template_id ? [replace.id, b.shift_template_id] : [replace.id]);
        else if (!b.shift_template_id) await q.query("DELETE FROM shift_assignments WHERE roster_version_id = $1 AND employment_id = $2 AND business_date = $3", [v.id, b.employment_id, b.business_date]);
        if (newAsg && !replace) await q.query("INSERT INTO shift_assignments (id, tenant_id, roster_version_id, employment_id, business_date, shift_template_id, status, created_at) VALUES ($1,$2,$3,$4,$5,$6,'planned',$7)", [newId("sa"), ctx.tenant.id, v.id, b.employment_id, b.business_date, b.shift_template_id, env.now]);
        const u = await q.query("UPDATE roster_versions SET version = version + 1 WHERE id = $1 AND version = $2 RETURNING version", [v.id, b.expected_version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Bản nháp vừa thay đổi", { currentVersion: v.version });
        await q.query("INSERT INTO roster_simulations (id, tenant_id, legal_entity_id, roster_version_id, roster_row_version, input_hash, blocker_count, warning_count, result, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [newId("rsim"), ctx.tenant.id, e.id, v.id, Number(u.rows[0].version), rosterHash(set), sim.blockers.length, sim.warnings.length, JSON.stringify({ blockers: sim.blockers, warnings: sim.warnings.slice(0, 100) }), ctx.user.id, env.now]);
        await ctx.audit(q, { action: "roster.assignment_changed", object_type: "roster_version", object_id: v.id, summary: `${b.shift_template_id ? "Xếp" : "Bỏ"} ca ${rd.emps.get(b.employment_id)?.code ?? ""} ngày ${dmy(b.business_date)} trong bản nháp` });
        return { roster_version_id: v.id, version: Number(u.rows[0].version), issues: cellIssues, simulation: { counts: { blockers: sim.blockers.length, warnings: sim.warnings.length } } };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/roster-simulations", async (req, reply) =>
    withIdempotency(req, reply, "POST /roster-simulations", async () => {
      const ctx = req.ctx;
      ctx.requireAny("roster.manage", "time.read");
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const b = SimZ.parse(req.body ?? {});
      const v = await loadVersion(q2(ctx), e.id, b.roster_version_id);
      if (!v || !unitInScope(ctx, v.unit_id)) throw new DomainError("NOT_FOUND");
      const rd = await loadRosterData(q2(ctx), env, v);
      const sim = simulateRoster(rd, rd.assignments, env);
      const suggestions = b.propose ? suggest(rd, rd.assignments, sim, env) : [];
      const simId = newId("rsim");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO roster_simulations (id, tenant_id, legal_entity_id, roster_version_id, roster_row_version, input_hash, blocker_count, warning_count, result, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [simId, ctx.tenant.id, e.id, v.id, v.version, rosterHash(rd.assignments), sim.blockers.length, sim.warnings.length, JSON.stringify({ blockers: sim.blockers, warnings: sim.warnings.slice(0, 100), suggestions }), ctx.user.id, env.now]);
      });
      return { status: 200, body: { data: { simulation_id: simId, roster_version_id: v.id, version: v.version, status: v.status, ...sim, suggestions, criteria: SCHEDULING_CRITERIA, note: b.propose ? "Gợi ý là lịch nháp tất định để người lập lịch xem xét; không tự áp dụng hay công bố." : null }, meta: ctx.meta({ as_of: env.now }) } };
    }, { required: false })
  );

  app.post("/api/v1/rosters/:id/publish", async (req, reply) =>
    withIdempotency(req, reply, "POST /rosters/:id/publish", async () => {
      const ctx = req.ctx;
      ctx.require("roster.publish");
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const { id } = req.params as { id: string };
      const b = PublishZ.parse(req.body ?? {});
      const v = await loadVersion(q2(ctx), e.id, id);
      if (!v || !unitInScope(ctx, v.unit_id)) throw new DomainError("NOT_FOUND");
      if (v.status !== "draft") throw new DomainError("CONFLICT", "Phiên bản này đã công bố hoặc bị thay thế");
      assertVersion(v.version, b.expected_version, "Bản nháp lịch");
      const rd = await loadRosterData(q2(ctx), env, v);
      const sim = simulateRoster(rd, rd.assignments, env);
      if (sim.blockers.length) throw new DomainError("BLOCKERS_OPEN", `Chưa thể công bố: còn ${sim.blockers.length} lỗi chặn`, { context: { blockers: sim.blockers.slice(0, 50) } });
      const hash = rosterHash(rd.assignments);
      const out = await ctx.tx(async (q) => {
        const prev = (await q.query<{ id: string }>("UPDATE roster_versions SET status = 'superseded', version = version + 1 WHERE legal_entity_id = $1 AND unit_id = $2 AND period_from = $3 AND status = 'published' RETURNING id", [e.id, v.unit_id, v.period_from])).rows.map((r) => r.id);
        const u = await q.query("UPDATE roster_versions SET status = 'published', published_hash = $2, published_by = $3, published_at = $4, note = COALESCE($5, note), version = version + 1 WHERE id = $1 AND version = $6 AND status = 'draft' RETURNING version", [v.id, hash, ctx.user.id, env.now, b.note ?? null, b.expected_version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Bản nháp vừa thay đổi", { currentVersion: v.version });
        // Đề nghị đổi ca trên bản cũ không còn khớp: huỷ và vô hiệu approval
        const stale = (await q.query<{ id: string }>("UPDATE shift_swap_requests SET status = 'cancelled', decision_reason = 'Lịch mới đã công bố', version = version + 1 WHERE roster_version_id = ANY($1) AND status IN ('proposed','accepted','pending_approval') RETURNING id", [prev])).rows.map((r) => r.id);
        if (stale.length) await q.query("UPDATE approval_requests SET state = 'invalidated', updated_at = $2, version = version + 1 WHERE subject_type = 'shift_swap' AND subject_id = ANY($1) AND state = 'pending'", [stale, env.now]);
        await ctx.audit(q, { action: "roster.published", object_type: "roster_version", object_id: v.id, summary: `Công bố lịch ${v.unit_id} (${v.period_from}) phiên bản ${v.version_no}; thay thế ${prev.join(", ") || "không có"}`, reason: b.note ?? null, after: { hash } });
        await ctx.outbox(q, { aggregate_type: "roster_version", aggregate_id: v.id, aggregate_version: Number(u.rows[0].version), type: "RosterPublished", payload: { roster_version_id: v.id, unit_id: v.unit_id, period_from: v.period_from, hash, superseded: prev } });
        return { id: v.id, status: "published", published_hash: hash, superseded: prev, cancelled_swaps: stale, warnings: sim.warnings.length };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/shift-swaps", async (req, reply) =>
    withIdempotency(req, reply, "POST /shift-swaps", async () => {
      const ctx = req.ctx;
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const b = SwapZ.parse(req.body ?? {});
      const from = (await ctx.q("SELECT sa.*, rv.unit_id, rv.status AS rv_status FROM shift_assignments sa JOIN roster_versions rv ON rv.id = sa.roster_version_id WHERE sa.id = $1 AND rv.legal_entity_id = $2", [b.from_assignment_id, e.id]))[0];
      if (!from) throw new DomainError("NOT_FOUND");
      const manager = ctx.has("roster.manage");
      const selfReq = from.employment_id === ctx.scope.employment_id;
      if (!manager && !(selfReq && ctx.has("self.portal"))) throw new DomainError("NOT_FOUND");
      await ctx.assertEmploymentVisible(from.employment_id);
      if (manager && !unitInScope(ctx, from.unit_id) && !selfReq) throw new DomainError("NOT_FOUND");
      if (from.rv_status !== "published" || from.status !== "planned") throw new DomainError("CONFLICT", "Chỉ đổi ca trên lịch đang công bố");
      const date = ymd(from.business_date);
      if (date <= env.today) throw new DomainError("VALIDATION_FAILED", "Chỉ đổi ca cho ngày từ mai trở đi", { fieldErrors: { from_assignment_id: "Ngày đã qua" } });
      if (b.to_employment_id === from.employment_id) throw new DomainError("VALIDATION_FAILED", "Người nhận phải khác người đề nghị", { fieldErrors: { to_employment_id: "Khác người đề nghị" } });
      const toEmp = (await ctx.q("SELECT id FROM employments WHERE id = $1 AND legal_entity_id = $2", [b.to_employment_id, e.id]))[0];
      if (!toEmp) throw new DomainError("NOT_FOUND");
      let to: Record<string, any> | null = null;
      if (b.to_assignment_id) {
        to = (await ctx.q("SELECT * FROM shift_assignments WHERE id = $1 AND roster_version_id = $2 AND status = 'planned'", [b.to_assignment_id, from.roster_version_id]))[0] ?? null;
        if (!to || to.employment_id !== b.to_employment_id || ymd(to.business_date) !== date) throw new DomainError("VALIDATION_FAILED", "Ca của người nhận không hợp lệ (cùng ngày, cùng lịch đang công bố)", { fieldErrors: { to_assignment_id: "Không hợp lệ" } });
        if (to.shift_template_id === from.shift_template_id) throw new DomainError("VALIDATION_FAILED", "Hai ca giống nhau, không cần đổi", { fieldErrors: { to_assignment_id: "Cùng ca" } });
      }
      const draft = { roster_version_id: from.roster_version_id as string, business_date: date, from_assignment_id: from.id as string, from_employment_id: from.employment_id as string, to_employment_id: b.to_employment_id, to_assignment_id: (to?.id as string) ?? null };
      const ev = await evaluateSwap(q2(ctx), env, draft);
      const checks = { blockers: [...ev.overlaps, ...ev.gaps.filter((g) => g.on_gap === "block").map((g) => ({ code: "COVERAGE_GAP", severity: "blocker", message: `Ca ${g.shift_code} ngày ${dmy(g.date)} thiếu ${g.gap} người${g.skill ? ` có kỹ năng ${g.skill}` : ""} sau khi đổi` }))], warnings: ev.warnings, coverage: ev.gaps };
      if (checks.blockers.length) throw new DomainError("BLOCKERS_OPEN", "Không thể đổi ca: " + checks.blockers.map((x) => x.message).join("; "), { context: { checks } });
      if (ev.warnings.length && !b.acknowledge_warnings && manager) throw new DomainError("VALIDATION_FAILED", "Đổi ca có cảnh báo cần xác nhận đã xem", { fieldErrors: { acknowledge_warnings: "Cần xác nhận" }, context: { checks } });
      const hash = swapHash(draft);
      const consent = manager && b.recipient_consent;
      const needsApproval = ev.escalateGap || ev.warnings.length > 0 || !ctx.has("roster.publish");
      const status = !consent ? "proposed" : needsApproval ? "pending_approval" : "approved";
      await ctx.visibleEmploymentIds();
      const id = newId("swp");
      const out = await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO shift_swap_requests (id, tenant_id, legal_entity_id, unit_id, roster_version_id, business_date, from_employment_id, from_assignment_id, to_employment_id, to_assignment_id, reason, status, checks, coverage_gap, proposal_hash, requested_by, recipient_response, responded_by, responded_at, created_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,1)`,
          [id, ctx.tenant.id, e.id, from.unit_id, from.roster_version_id, date, from.employment_id, from.id, b.to_employment_id, to?.id ?? null, b.reason, status === "approved" ? "approved" : status, JSON.stringify(checks), ev.escalateGap, hash, ctx.user.id, consent ? "accepted_via_manager" : null, consent ? ctx.user.id : null, consent ? env.now : null, env.now]
        );
        let approvalId: string | null = null;
        let applied = null;
        if (status === "pending_approval") {
          const route = ev.escalateGap ? { assignee_role: "hr_ops", assignee_id: null } : await routeApprover(q, from.employment_id, date, ctx.user.id);
          approvalId = await createApproval(ctx, q, { kind: "roster_publish", subject_type: "shift_swap", subject_id: id, subject_hash: hash, title: `Đổi ca ngày ${dmy(date)}${ev.escalateGap ? " (thiếu người, cần HR duyệt)" : ""}`, summary: [...ev.gaps.map((g) => `Thiếu ${g.gap} người ca ${g.shift_code}`), ...ev.warnings.map((w) => w.message)].join("; ").slice(0, 500) || null, requested_for_employment_id: from.employment_id, assignee_role: route.assignee_role, assignee_id: route.assignee_id });
          await q.query("UPDATE shift_swap_requests SET approval_id = $2 WHERE id = $1", [id, approvalId]);
        } else if (status === "approved") applied = await applySwap(ctx, q, id);
        await ctx.audit(q, { action: "shift_swap.created", object_type: "shift_swap", object_id: id, summary: `Đề nghị đổi ca ngày ${dmy(date)} (${applied ? "đã áp dụng" : status})`, reason: b.reason });
        return { id, status: applied ? "applied" : status, approval_id: approvalId, coverage_gap: ev.escalateGap, escalated_to: ev.escalateGap ? "hr_ops" : null, checks, applied };
      });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/shift-swaps/:id/respond", async (req, reply) =>
    withIdempotency(req, reply, "POST /shift-swaps/:id/respond", async () => {
      const ctx = req.ctx;
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const { id } = req.params as { id: string };
      const b = RespondZ.parse(req.body ?? {});
      const s = (await ctx.q("SELECT * FROM shift_swap_requests WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!s) throw new DomainError("NOT_FOUND");
      const recipient = s.to_employment_id === ctx.scope.employment_id;
      if (!recipient && !(ctx.has("roster.manage") && unitInScope(ctx, s.unit_id))) throw new DomainError("NOT_FOUND");
      assertVersion(Number(s.version), b.expected_version, "Đề nghị đổi ca");
      if (s.status !== "proposed") throw new DomainError("CONFLICT", "Đề nghị không còn chờ người nhận");
      await ctx.visibleEmploymentIds();
      const out = await ctx.tx(async (q) => {
        if (!b.accept) {
          await q.query("UPDATE shift_swap_requests SET status = 'declined', recipient_response = 'declined', responded_by = $2, responded_at = $3, version = version + 1 WHERE id = $1", [id, ctx.user.id, env.now]);
          return { id, status: "declined" };
        }
        const ev = await evaluateSwap(q, env, { roster_version_id: s.roster_version_id, business_date: ymd(s.business_date), from_assignment_id: s.from_assignment_id, from_employment_id: s.from_employment_id, to_employment_id: s.to_employment_id, to_assignment_id: s.to_assignment_id });
        if (ev.overlaps.length || ev.blockGap) throw new DomainError("BLOCKERS_OPEN", "Lịch đã thay đổi, đổi ca này gây trùng ca hoặc thiếu người", { context: { overlaps: ev.overlaps, gaps: ev.gaps } });
        await q.query("UPDATE shift_swap_requests SET status = 'pending_approval', recipient_response = 'accepted', responded_by = $2, responded_at = $3, coverage_gap = $4, checks = $5, version = version + 1 WHERE id = $1", [id, ctx.user.id, env.now, ev.escalateGap, JSON.stringify({ blockers: [], warnings: ev.warnings, coverage: ev.gaps })]);
        const route = ev.escalateGap ? { assignee_role: "hr_ops", assignee_id: null } : await routeApprover(q, s.from_employment_id, ymd(s.business_date), s.requested_by);
        const aprId = await createApproval(ctx, q, { kind: "roster_publish", subject_type: "shift_swap", subject_id: id, subject_hash: s.proposal_hash, title: `Đổi ca ngày ${dmy(ymd(s.business_date))}${ev.escalateGap ? " (thiếu người, cần HR duyệt)" : ""}`, requested_for_employment_id: s.from_employment_id, assignee_role: route.assignee_role, assignee_id: route.assignee_id });
        await q.query("UPDATE shift_swap_requests SET approval_id = $2 WHERE id = $1", [id, aprId]);
        return { id, status: "pending_approval", approval_id: aprId };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/shift-swaps/:id/decide", async (req, reply) =>
    withIdempotency(req, reply, "POST /shift-swaps/:id/decide", async () => {
      const ctx = req.ctx;
      ctx.require("roster.manage");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const b = DecideZ.parse(req.body ?? {});
      const s = (await ctx.q("SELECT * FROM shift_swap_requests WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!s || !unitInScope(ctx, s.unit_id)) throw new DomainError("NOT_FOUND");
      if ([s.from_employment_id, s.to_employment_id].includes(ctx.scope.employment_id)) throw new DomainError("SEGREGATION_VIOLATION", "Không tự duyệt đổi ca của chính mình");
      const apr = await pendingApproval(q2(ctx), "shift_swap", id);
      if (!apr || apr.state !== "pending") throw new DomainError("CONFLICT", "Đề nghị đổi ca không còn chờ duyệt");
      await ctx.visibleEmploymentIds();
      const out = await ctx.tx((q) => decideApproval(ctx, q, apr.id, { decision: b.decision, reason: b.reason ?? null, expected_subject_hash: b.expected_subject_hash ?? null }));
      return { status: 200, body: { data: { approval: { id: out.approval.id, state: out.approval.state }, result: out.result ?? null }, meta: ctx.meta() } };
    }, { required: true })
  );
}

