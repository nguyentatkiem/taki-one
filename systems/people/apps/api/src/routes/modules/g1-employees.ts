/**
 * S03 Danh sách nhân sự + S04 Hồ sơ 360.
 * - Danh sách theo phạm vi, lọc đơn vị/trạng thái/loại HĐ, cursor; tìm theo mã, tên, chức danh (không theo CCCD/điện thoại, T006).
 * - Thêm nhân sự: Person tách Employment; trùng điện thoại/email không tự gộp mà trả ứng viên trùng (T014); tái tuyển tạo Employment mới (T013).
 * - Nhập CSV hai pha preview/commit, idempotent theo file hash + mapping version (T015); ngày không ISO phải chọn định dạng (T024).
 * - Xuất danh sách theo phạm vi (không lương) bằng job 202, nội dung hết hạn, chỉ người tạo tải được.
 * - Hồ sơ 360: che PII/ngân hàng/lương ở server; lịch sử theo hiệu lực; thay đổi hồ sơ có hiệu lực từ ngày, không hồi tố (T009, T020).
 */
import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { z } from "zod";
import { DomainError, permissionsForRoles } from "@taki/contracts";
import { isIsoDate, localParts, maskTail, newId, toCsv } from "@taki/domain";
import { stillOwns, registerJobHandler } from "@taki/runtime";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../../context";
import { entityAllowed, expandUnits, membershipActive, type MembershipRow } from "../../context";
import { dateStr, iso, money, pageOf, pickSort, sendOk, sortRows } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { acceptJob, employeeDirectory, type EmployeeBrief } from "../../lib/scope";
import type { ServerDeps } from "../../server";
import {
  assertNotLocked, assignmentsOf, defaultManager, descendants, employmentNames, loadUnits, planAssignmentChange, readerOf, userNames,
  vnDate, writeAssignmentChange, zDate, zId, zReason, type UnitNode
} from "./g1-shared";

const EMP_TYPES = ["full_time", "part_time", "contractor", "intern", "collaborator"] as const;
const FTES = ["1", "0.75", "0.5", "0.25"] as const;

// ---------------------------------------------------------------- tiện ích

function normPhone(v: string | null | undefined): string | null {
  if (!v) return null;
  const d = v.replace(/[^\d]/g, "");
  if (!d) return null;
  return d.startsWith("84") && d.length === 11 ? `0${d.slice(2)}` : d;
}

function normEmail(v: string | null | undefined): string | null {
  const s = (v ?? "").trim().toLowerCase();
  return s || null;
}

/** Danh sách người hiện có (để phát hiện trùng): không dùng điện thoại làm khoá, chỉ để gợi ý đối soát. */
async function personIndex(src: Ctx | Queryable, entityId: string) {
  const rows = await readerOf(src)<{ id: string; full_name: string; phone: string | null; personal_email: string | null; codes: string[] | null; open_count: number }>(
    `SELECT p.id, p.full_name, p.phone, p.personal_email, array_remove(array_agg(em.employee_code ORDER BY em.employee_code), NULL) AS codes,
            count(em.id) FILTER (WHERE em.status <> 'ended')::int AS open_count
       FROM persons p LEFT JOIN employments em ON em.person_id = p.id AND em.legal_entity_id = $1
      WHERE p.status = 'active' GROUP BY p.id, p.full_name, p.phone, p.personal_email`, [entityId]);
  return rows.map((r) => ({ ...r, phoneN: normPhone(r.phone), emailN: normEmail(r.personal_email), codes: r.codes ?? [], open_count: Number(r.open_count) }));
}
type PersonIdx = Awaited<ReturnType<typeof personIndex>>;

function matchPersons(idx: PersonIdx, phone: string | null, email: string | null) {
  const out: { person_id: string; full_name: string; employee_codes: string[]; match_on: string[] }[] = [];
  for (const p of idx) {
    const m: string[] = [];
    if (phone && p.phoneN === phone) m.push("phone");
    if (email && p.emailN === email) m.push("email");
    if (m.length) out.push({ person_id: p.id, full_name: p.full_name, employee_codes: p.codes, match_on: m });
  }
  return out;
}

/** Mã nhân sự kế tiếp trong pháp nhân (đọc trong transaction để không trùng). */
async function nextCodes(q: Queryable, entityId: string, n: number): Promise<string[]> {
  const rows = (await q.query<{ employee_code: string }>("SELECT employee_code FROM employments WHERE legal_entity_id = $1", [entityId])).rows;
  const counts = new Map<string, { n: number; max: number; width: number }>();
  for (const r of rows) {
    const m = /^([A-Z]+)(\d+)$/.exec(r.employee_code);
    if (!m) continue;
    const c = counts.get(m[1]) ?? { n: 0, max: 0, width: m[2].length };
    c.n++;
    c.max = Math.max(c.max, Number(m[2]));
    c.width = Math.max(c.width, m[2].length);
    counts.set(m[1], c);
  }
  const best = [...counts.entries()].sort((a, b) => b[1].n - a[1].n)[0] ?? ["NV", { n: 0, max: 0, width: 3 }];
  return Array.from({ length: n }, (_, i) => `${best[0]}${String(best[1].max + i + 1).padStart(best[1].width, "0")}`);
}

interface NewEmployment {
  person_id: string | null;
  full_name: string;
  birth_date: string | null;
  phone: string | null;
  personal_email: string | null;
  hire_date: string;
  employment_type: (typeof EMP_TYPES)[number];
  unit_id: string;
  position_id: string;
  fte: string;
  probation_end: string | null;
  location_id: string | null;
  source: string;
}

/** Tạo Person (nếu mới) + Employment + Assignment trong transaction. */
async function insertEmployment(ctx: Ctx, q: Queryable, entityId: string, code: string, n: NewEmployment, units: UnitNode[], changeRef: string) {
  const now = ctx.nowIso();
  let personId = n.person_id;
  if (!personId) {
    personId = newId("per");
    await q.query(
      "INSERT INTO persons (id, tenant_id, full_name, birth_date, personal_email, phone, address, source, status, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,NULL,$7,'active',$8,$8,1)",
      [personId, ctx.tenant.id, n.full_name, n.birth_date, n.personal_email, n.phone, n.source, now]
    );
  }
  const empId = newId("emp");
  const status = n.hire_date > ctx.today() ? "prehire" : "active";
  const unit = units.find((u) => u.id === n.unit_id)!;
  await q.query(
    `INSERT INTO employments (id, tenant_id, legal_entity_id, person_id, employee_code, employment_type, work_status, pay_group_id, location_id, work_email, hire_date, probation_end, status, source, created_at, updated_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,(SELECT id FROM pay_groups WHERE legal_entity_id = $3 ORDER BY code LIMIT 1),$8,NULL,$9,$10,$11,$12,$13,$13,1)`,
    [empId, ctx.tenant.id, entityId, personId, code, n.employment_type, n.probation_end ? "probation" : "official", n.location_id ?? unit.location_id, n.hire_date, n.probation_end, status, n.source, now]
  );
  await q.query(
    "INSERT INTO assignments (id, tenant_id, employment_id, position_id, unit_id, manager_employment_id, fte, cost_center, valid_from, valid_to, source_change_id, recorded_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NULL,$10,$11,1)",
    [`asg_${empId}_1`, ctx.tenant.id, empId, n.position_id, n.unit_id, defaultManager(units, n.unit_id, empId), n.fte, unit.cost_center, n.hire_date, changeRef, now]
  );
  return { employment_id: empId, person_id: personId, employee_code: code, status };
}

async function validatePosition(src: Ctx | Queryable, entityId: string, units: UnitNode[], unitId: string, positionId: string): Promise<string | null> {
  const unit = units.find((u) => u.id === unitId);
  if (!unit) return "Đơn vị không tồn tại hoặc chưa hiệu lực";
  const pos = (await readerOf(src)<{ unit_id: string; status: string }>("SELECT unit_id, status FROM positions WHERE id = $1 AND legal_entity_id = $2", [positionId, entityId]))[0];
  if (!pos || pos.status === "closed") return "Vị trí không tồn tại";
  const chain: string[] = [];
  let cur: UnitNode | undefined = unit;
  for (let i = 0; cur && i < units.length + 1; i++) {
    chain.push(cur.id);
    cur = cur.parent_id ? units.find((x) => x.id === cur!.parent_id) : undefined;
  }
  return chain.includes(pos.unit_id) ? null : "Vị trí không thuộc đơn vị (hoặc đơn vị cha)";
}

// ---------------------------------------------------------------- CSV nhập

type DateFmt = "DD/MM/YYYY" | "MM/DD/YYYY" | "YYYY-MM-DD";

export function parseCsv(text: string): string[][] {
  const s = text.replace(/^﻿/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQ = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQ) {
      if (c === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; } else inQ = false;
      } else cell += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
}

/** Ngày không phải ISO cần định dạng được chọn rõ; không đoán 03/04 (T024). */
export function parseImportDate(v: string, fmt: DateFmt | null): { ok: true; value: string } | { ok: false; code: string; message: string } {
  const s = v.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return isIsoDate(s) ? { ok: true, value: s } : { ok: false, code: "DATE_INVALID", message: `Ngày "${s}" không hợp lệ` };
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (!m) return { ok: false, code: "DATE_INVALID", message: `Ngày "${s}" không đúng định dạng` };
  if (!fmt) return { ok: false, code: "DATE_FORMAT_REQUIRED", message: `Ngày "${s}" không rõ định dạng (ngày/tháng hay tháng/ngày); chọn định dạng ngày trong mapping, hệ thống không tự đoán` };
  if (fmt === "YYYY-MM-DD") return { ok: false, code: "DATE_FORMAT_MISMATCH", message: `Ngày "${s}" không khớp định dạng đã chọn YYYY-MM-DD` };
  const [a, b] = [Number(m[1]), Number(m[2])];
  const [d, mo] = fmt === "DD/MM/YYYY" ? [a, b] : [b, a];
  const iso = `${m[3]}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return isIsoDate(iso) && Number(iso.slice(5, 7)) === mo && Number(iso.slice(8, 10)) === d ? { ok: true, value: iso } : { ok: false, code: "DATE_INVALID", message: `Ngày "${s}" không hợp lệ theo định dạng ${fmt}` };
}

const TYPE_ALIASES: Record<string, (typeof EMP_TYPES)[number]> = {
  full_time: "full_time", "toàn thời gian": "full_time", "toan thoi gian": "full_time",
  part_time: "part_time", "bán thời gian": "part_time", "ban thoi gian": "part_time",
  intern: "intern", "thực tập": "intern", "thuc tap": "intern",
  contractor: "contractor", "khoán": "contractor", "khoan": "contractor",
  collaborator: "collaborator", "cộng tác viên": "collaborator", "cong tac vien": "collaborator"
};

const zMapping = z.strictObject({
  full_name: z.string().trim().min(1).max(80),
  birth_date: z.string().trim().max(80).optional().nullable(),
  phone: z.string().trim().max(80).optional().nullable(),
  personal_email: z.string().trim().max(80).optional().nullable(),
  unit_code: z.string().trim().min(1).max(80),
  position_code: z.string().trim().min(1).max(80),
  hire_date: z.string().trim().min(1).max(80),
  employment_type: z.string().trim().max(80).optional().nullable()
});

const zImport = z.strictObject({
  file_name: z.string().trim().min(1).max(200).regex(/\.(csv|txt)$/i, "Chỉ nhận tệp .csv (xuất từ Excel)"),
  content: z.string().min(1).max(1_000_000, "Tệp quá lớn (tối đa 1 MB)"),
  mapping_version: z.string().trim().min(1).max(60),
  mapping: zMapping,
  date_format: z.enum(["DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD"]).optional().nullable()
});

interface PreviewRow {
  row_no: number;
  values: { full_name: string; birth_date: string | null; phone: string | null; personal_email: string | null; unit_code: string; position_code: string; hire_date: string | null; employment_type: string };
  status: "ok" | "error" | "duplicate" | "committed" | "skipped";
  errors: { field: string; code: string; message: string }[];
  created_employment_id?: string | null;
  created_employee_code?: string | null;
}

async function buildPreview(ctx: Ctx, entityId: string, body: z.infer<typeof zImport>) {
  const grid = parseCsv(body.content);
  if (grid.length < 2) throw new DomainError("VALIDATION_FAILED", "Tệp không có dòng dữ liệu", { fieldErrors: { content: "Thiếu dòng dữ liệu" } });
  if (grid.length > 2001) throw new DomainError("VALIDATION_FAILED", "Tối đa 2.000 dòng mỗi lần nhập", { fieldErrors: { content: "Quá nhiều dòng" } });
  const header = grid[0].map((h) => h.trim());
  const col = (name: string | null | undefined) => (name ? header.indexOf(name) : -1);
  const missing = (["full_name", "unit_code", "position_code", "hire_date"] as const).filter((k) => col(body.mapping[k]) < 0);
  if (missing.length) throw new DomainError("VALIDATION_FAILED", "Mapping trỏ tới cột không có trong tệp", { fieldErrors: Object.fromEntries(missing.map((k) => [`mapping.${k}`, `Không thấy cột "${body.mapping[k]}"`])) });
  const units = await loadUnits(ctx, entityId, ctx.today());
  const positions = await ctx.q<{ id: string; code: string; unit_id: string }>("SELECT id, code, unit_id FROM positions WHERE legal_entity_id = $1 AND status <> 'closed'", [entityId]);
  const idx = await personIndex(ctx, entityId);
  const seenPhone = new Map<string, number>();
  const rows: PreviewRow[] = [];
  const candidates: { row_no: number; person_id: string; match_on: string[]; incoming: Record<string, unknown> }[] = [];
  for (let i = 1; i < grid.length; i++) {
    const r = grid[i];
    const get = (k: keyof typeof body.mapping) => { const c = col(body.mapping[k]); return c >= 0 ? (r[c] ?? "").trim() : ""; };
    const errors: PreviewRow["errors"] = [];
    const raw = { full_name: get("full_name"), birth_date: get("birth_date"), phone: get("phone"), personal_email: get("personal_email"), unit_code: get("unit_code"), position_code: get("position_code"), hire_date: get("hire_date"), employment_type: get("employment_type") };
    for (const [k, v] of Object.entries(raw)) if (/^[=+\-@\t\r]/.test(v)) errors.push({ field: k, code: "FORMULA_LIKE", message: "Ô bắt đầu bằng ký tự công thức (=, +, -, @); sửa tệp nguồn" });
    if (!raw.full_name) errors.push({ field: "full_name", code: "REQUIRED", message: "Thiếu họ tên" });
    let hire: string | null = null;
    if (!raw.hire_date) errors.push({ field: "hire_date", code: "REQUIRED", message: "Thiếu ngày vào" });
    else { const d = parseImportDate(raw.hire_date, body.date_format ?? null); if (d.ok) hire = d.value; else errors.push({ field: "hire_date", code: d.code, message: d.message }); }
    let birth: string | null = null;
    if (raw.birth_date) { const d = parseImportDate(raw.birth_date, body.date_format ?? null); if (d.ok) birth = d.value; else errors.push({ field: "birth_date", code: d.code, message: d.message }); }
    const unit = units.find((u) => u.code === raw.unit_code);
    if (!unit) errors.push({ field: "unit_code", code: "UNKNOWN_UNIT", message: `Không có đơn vị mã "${raw.unit_code}"` });
    const pos = positions.find((p) => p.code === raw.position_code);
    if (!pos) errors.push({ field: "position_code", code: "UNKNOWN_POSITION", message: `Không có vị trí mã "${raw.position_code}"` });
    else if (unit) { const bad = await validatePosition(ctx, entityId, units, unit.id, pos.id); if (bad) errors.push({ field: "position_code", code: "POSITION_UNIT_MISMATCH", message: bad }); }
    const typeKey = (raw.employment_type || "full_time").toLowerCase();
    const etype = TYPE_ALIASES[typeKey];
    if (!etype) errors.push({ field: "employment_type", code: "UNKNOWN_TYPE", message: `Loại hợp đồng "${raw.employment_type}" không hợp lệ` });
    const phone = normPhone(raw.phone);
    if (raw.phone && (!phone || phone.length < 9 || phone.length > 11)) errors.push({ field: "phone", code: "PHONE_INVALID", message: "Số điện thoại không hợp lệ" });
    const email = normEmail(raw.personal_email);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push({ field: "personal_email", code: "EMAIL_INVALID", message: "Email không hợp lệ" });
    if (phone && seenPhone.has(phone)) errors.push({ field: "phone", code: "DUPLICATE_IN_FILE", message: `Trùng số điện thoại với dòng ${seenPhone.get(phone)} trong cùng tệp` });
    if (phone && !seenPhone.has(phone)) seenPhone.set(phone, i + 1);
    const matches = errors.length ? [] : matchPersons(idx, phone, email);
    for (const m of matches) candidates.push({ row_no: i + 1, person_id: m.person_id, match_on: m.match_on, incoming: { full_name: raw.full_name, phone_masked: maskTail(phone) } });
    rows.push({ row_no: i + 1, values: { full_name: raw.full_name, birth_date: birth, phone, personal_email: email, unit_code: raw.unit_code, position_code: raw.position_code, hire_date: hire, employment_type: etype ?? raw.employment_type }, status: errors.length ? "error" : matches.length ? "duplicate" : "ok", errors });
  }
  return { rows, candidates, file_hash: `sha256:${createHash("sha256").update(body.content).digest("hex")}` };
}

interface BatchRow {
  id: string;
  legal_entity_id: string | null;
  kind: string;
  file_name: string;
  file_hash: string;
  mapping_version: string;
  date_format: string | null;
  status: string;
  total_rows: number;
  ok_rows: number;
  error_rows: number;
  preview: PreviewRow[];
  created_by: string;
  created_at: string;
  committed_at: string | null;
}

async function batchView(ctx: Ctx, b: BatchRow, extra: Record<string, unknown> = {}) {
  const cands = await ctx.q<{ id: string; row_no: number; person_id: string; match_on: string[]; resolution: string }>("SELECT id, row_no, person_id, match_on, resolution FROM duplicate_candidates WHERE import_batch_id = $1 ORDER BY row_no, person_id", [b.id]);
  const persons = await ctx.q<{ id: string; full_name: string; codes: string[] | null }>("SELECT p.id, p.full_name, array_remove(array_agg(em.employee_code ORDER BY em.employee_code), NULL) AS codes FROM persons p LEFT JOIN employments em ON em.person_id = p.id AND em.legal_entity_id = $2 WHERE p.id = ANY($1) GROUP BY p.id, p.full_name", [cands.map((c) => c.person_id), b.legal_entity_id]);
  const pii = ctx.canSeeField("pii");
  const rows = (b.preview ?? []).map((r) => ({
    row_no: r.row_no,
    full_name: r.values.full_name,
    birth_date: pii ? r.values.birth_date : null,
    phone_masked: maskTail(r.values.phone),
    email_masked: r.values.personal_email ? `${r.values.personal_email.slice(0, 2)}***@${r.values.personal_email.split("@")[1] ?? ""}` : null,
    unit_code: r.values.unit_code,
    position_code: r.values.position_code,
    hire_date: r.values.hire_date,
    employment_type: r.values.employment_type,
    status: r.status,
    errors: r.errors,
    created_employee_code: r.created_employee_code ?? null,
    candidates: cands.filter((c) => c.row_no === r.row_no).map((c) => ({ id: c.id, person_id: c.person_id, full_name: persons.find((p) => p.id === c.person_id)?.full_name ?? null, employee_codes: persons.find((p) => p.id === c.person_id)?.codes ?? [], match_on: c.match_on, resolution: c.resolution }))
  }));
  const needsDate = rows.some((r) => r.errors.some((e) => e.code === "DATE_FORMAT_REQUIRED"));
  return {
    id: b.id, file_name: b.file_name, file_hash: b.file_hash, mapping_version: b.mapping_version, date_format: b.date_format, status: b.status,
    total_rows: rows.length, ok_rows: rows.filter((r) => r.status === "ok").length, error_rows: rows.filter((r) => r.status === "error").length,
    duplicate_rows: rows.filter((r) => r.status === "duplicate").length, committed_rows: rows.filter((r) => r.status === "committed").length,
    needs_date_format: needsDate, created_at: iso(b.created_at), committed_at: iso(b.committed_at), rows, ...extra
  };
}

const BATCH_COLS = "id, legal_entity_id, kind, file_name, file_hash, mapping_version, date_format, status, total_rows, ok_rows, error_rows, preview, created_by, created_at, committed_at";

// ---------------------------------------------------------------- xuất danh sách (job)

const EXPORT_COLUMNS = ["employee_code", "full_name", "unit_name", "position_title", "employment_type", "status", "hire_date", "manager"];
const EXPORT_HEADERS = ["Mã nhân sự", "Họ và tên", "Đơn vị", "Chức danh", "Loại hợp đồng", "Trạng thái", "Ngày vào", "Quản lý trực tiếp"];

registerJobHandler("export", "g1.employee_list", async (deps, job) => {
  const exportId = String(job.payload.export_id ?? "");
  const userId = String(job.payload.requested_by ?? job.created_by ?? "");
  const tenant = (await deps.db.system.query<{ timezone: string }>("SELECT timezone FROM tenants WHERE id = $1", [job.tenant_id])).rows[0];
  const today = localParts(deps.clock.now(), tenant?.timezone ?? "Asia/Ho_Chi_Minh").date;
  const exp = (await deps.db.tq<{ id: string; legal_entity_id: string; filters: Record<string, string>; status: string; created_by: string }>(job.tenant_id, "SELECT id, legal_entity_id, filters, status, created_by FROM employee_exports WHERE id = $1", [exportId]))[0];
  if (!exp || exp.created_by !== userId) return { state: "invalid_scope", error: "Không tìm thấy yêu cầu xuất của người tạo" };
  // Kiểm tra lại quyền + phạm vi ngay trước khi tạo tệp (quyền có thể đã bị thu hồi sau khi xếp hàng)
  const mem = (await deps.db.tq<MembershipRow>(job.tenant_id, "SELECT id, roles, legal_entity_ids, scope_mode, unit_ids, employment_id, field_denies, status, valid_from::text, valid_to::text FROM memberships WHERE user_id = $1", [userId]))[0];
  const perms = permissionsForRoles(mem?.roles ?? []);
  if (!membershipActive(mem, today) || !entityAllowed(mem, exp.legal_entity_id) || !perms.has("report.export") || !perms.has("employee.read")) {
    await deps.db.tq(job.tenant_id, "UPDATE employee_exports SET status = 'failed', error = $2 WHERE id = $1", [exportId, "Quyền xuất đã thay đổi"]);
    return { state: "invalid_scope", error: "Người yêu cầu không còn quyền xuất danh sách" };
  }
  const frozen = await deps.db.tq(job.tenant_id, "SELECT id FROM automation_freezes WHERE active AND (scope_type = 'tenant' OR (scope_type = 'legal_entity' AND scope_id = $1))", [exp.legal_entity_id]);
  if (frozen.length) return { state: "blocked", error: "Tự động hoá đang dừng" };
  let ids: string[] | null = null;
  if (mem.scope_mode === "self") ids = mem.employment_id ? [mem.employment_id] : [];
  else if (mem.scope_mode === "units") {
    const units = await expandUnits((sql, p) => deps.db.tq(job.tenant_id, sql, p), mem.unit_ids ?? [], today);
    const r = await deps.db.tq<{ employment_id: string }>(job.tenant_id, "SELECT DISTINCT a.employment_id FROM assignments a JOIN employments em ON em.id = a.employment_id WHERE em.legal_entity_id = $1 AND a.unit_id = ANY($2) AND a.valid_from <= $3 AND (a.valid_to IS NULL OR a.valid_to > $3)", [exp.legal_entity_id, units, today]);
    ids = r.map((x) => x.employment_id);
  }
  const f = exp.filters ?? {};
  const rows = await deps.db.tq<Record<string, unknown>>(job.tenant_id,
    `SELECT em.id, em.employee_code, p.full_name, ur.name AS unit_name, a.unit_id, pos.title AS position_title, em.employment_type, em.status, em.hire_date::text AS hire_date, mp.full_name AS manager
       FROM employments em JOIN persons p ON p.id = em.person_id
       LEFT JOIN LATERAL (SELECT * FROM assignments x WHERE x.employment_id = em.id AND x.valid_from <= $2 ORDER BY x.valid_from DESC LIMIT 1) a ON true
       LEFT JOIN LATERAL (SELECT name FROM org_unit_revisions r WHERE r.unit_id = a.unit_id AND r.valid_from <= $2 AND (r.valid_to IS NULL OR r.valid_to > $2) LIMIT 1) ur ON true
       LEFT JOIN positions pos ON pos.id = a.position_id
       LEFT JOIN employments me ON me.id = a.manager_employment_id LEFT JOIN persons mp ON mp.id = me.person_id
      WHERE em.legal_entity_id = $1 ${ids ? "AND em.id = ANY($3)" : ""} ORDER BY em.employee_code`, ids ? [exp.legal_entity_id, today, ids] : [exp.legal_entity_id, today]);
  const filtered = rows.filter((r) => (!f.status || f.status === "all" ? r.status !== "ended" : r.status === f.status) && (!f.employment_type || r.employment_type === f.employment_type) && (!f.unit_ids || String(f.unit_ids).split(",").includes(String(r.unit_id))) && (!f.q || `${r.employee_code} ${r.full_name}`.toLowerCase().includes(String(f.q).toLowerCase())));
  const csv = toCsv(filtered, EXPORT_COLUMNS, EXPORT_HEADERS);
  if (!(await stillOwns(deps, job))) return { state: "cancelled", error: "Mất quyền xử lý job (lease)" };
  await deps.db.tq(job.tenant_id, "UPDATE employee_exports SET status = 'ready', content = $2, row_count = $3, checksum = $4, job_id = $5 WHERE id = $1", [exportId, csv, filtered.length, `sha256:${createHash("sha256").update(csv).digest("hex")}`, job.id]);
  return { state: "done", result: { export_id: exportId, row_count: filtered.length, download_url: `/api/v1/employee-exports/${exportId}/download` } };
});

// ---------------------------------------------------------------- schema thay đổi hồ sơ

const zEmpChange = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("assignment"),
    employment_id: zId,
    effective_from: zDate,
    reason: zReason,
    expected_version: z.number().int().min(1),
    unit_id: zId.optional(),
    position_id: zId.optional(),
    manager_employment_id: zId.nullable().optional(),
    fte: z.enum(FTES).optional()
  }),
  z.strictObject({
    kind: z.literal("contact"),
    employment_id: zId,
    reason: zReason,
    expected_version: z.number().int().min(1),
    phone: z.string().trim().regex(/^\+?\d[\d ]{8,13}$/, "Số điện thoại không hợp lệ").optional().nullable(),
    personal_email: z.string().trim().max(120).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Email không hợp lệ").optional().nullable(),
    address: z.string().trim().max(300).optional().nullable(),
    preferred_name: z.string().trim().max(80).optional().nullable()
  })
]);

const zNewEmployee = z.strictObject({
  full_name: z.string().trim().min(2, "Họ tên tối thiểu 2 ký tự").max(120),
  birth_date: zDate.optional().nullable(),
  phone: z.string().trim().regex(/^\+?\d[\d ]{8,13}$/, "Số điện thoại không hợp lệ").optional().nullable(),
  personal_email: z.string().trim().max(120).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Email không hợp lệ").optional().nullable(),
  hire_date: zDate,
  employment_type: z.enum(EMP_TYPES),
  unit_id: zId,
  position_id: zId,
  fte: z.enum(FTES).default("1"),
  probation_end: zDate.optional().nullable(),
  location_id: zId.optional().nullable(),
  duplicate_resolution: z.discriminatedUnion("mode", [z.strictObject({ mode: z.literal("new_person") }), z.strictObject({ mode: z.literal("link_existing"), person_id: zId })]).optional()
});

function changeView(ctx: Ctx, r: Record<string, any>, names: Map<string, string>) {
  const pii = ctx.canSeeField("pii");
  const hide = r.kind === "contact" && !pii;
  return {
    id: r.id, employment_id: r.employment_id, kind: r.kind, effective_from: dateStr(r.effective_from), status: r.status, reason: r.reason,
    before: hide ? null : r.before_data, after: hide ? null : r.after_data, impact: r.impact,
    created_by_name: names.get(r.created_by) ?? null, created_at: iso(r.created_at), redacted: hide
  };
}

// ---------------------------------------------------------------- route

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  /** S03 danh sách nhân sự theo phạm vi; không chứa lương/định danh/điện thoại. */
  app.get("/api/v1/employees", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("employee.read");
    const e = ctx.requireEntity();
    const f = z.object({
      q: z.string().trim().max(100).optional(),
      unit_id: zId.optional(),
      status: z.enum(["active", "prehire", "exiting", "ended", "current", "all"]).default("current"),
      employment_type: z.enum(EMP_TYPES).optional(),
      sort: z.string().max(40).optional(),
      cursor: z.string().max(500).optional(),
      limit: z.coerce.number().int().min(1).max(200).default(20)
    }).parse(req.query ?? {});
    const today = ctx.today();
    const all = await employeeDirectory(ctx, { includeEnded: true });
    const units = await loadUnits(ctx, e.id, today);
    const unitSet = f.unit_id ? new Set(descendants(units, f.unit_id)) : null;
    const persons = await ctx.q<{ id: string; person_id: string }>("SELECT id, person_id FROM employments WHERE legal_entity_id = $1", [e.id]);
    const personOf = new Map(persons.map((p) => [p.id, p.person_id]));
    const perPerson = new Map<string, number>();
    for (const p of persons) perPerson.set(p.person_id, (perPerson.get(p.person_id) ?? 0) + 1);
    const managerNames = await employmentNames(ctx, all.map((x) => x.manager_employment_id));
    const term = f.q?.toLowerCase();
    let rows = all.filter((x) => {
      if (f.status === "current" ? x.status === "ended" : f.status !== "all" && x.status !== f.status) return false;
      if (unitSet && (!x.unit_id || !unitSet.has(x.unit_id))) return false;
      if (f.employment_type && x.employment_type !== f.employment_type) return false;
      if (term && term.length >= 1) {
        const hay = `${x.employee_code} ${x.full_name} ${x.position_title ?? ""} ${x.unit_name ?? ""}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    }).map((x: EmployeeBrief) => ({
      employment_id: x.employment_id, person_id: personOf.get(x.employment_id) ?? null, employee_code: x.employee_code, full_name: x.full_name,
      unit_id: x.unit_id, unit_name: x.unit_name, position_id: x.position_id, position_title: x.position_title, job_family: x.job_family,
      employment_type: x.employment_type, work_status: x.work_status, status: x.status, hire_date: x.hire_date, exit_date: x.exit_date, fte: x.fte,
      manager_employment_id: x.manager_employment_id, manager_name: x.manager_employment_id ? managerNames.get(x.manager_employment_id)?.full_name ?? null : null,
      employment_count: perPerson.get(personOf.get(x.employment_id) ?? "") ?? 1
    }));
    const s = pickSort(f.sort, ["employee_code", "full_name", "hire_date", "unit_name", "status", "position_title"] as const, "employee_code", "asc");
    rows = sortRows(rows, s.key, s.dir);
    const scopeKey = `${e.id}:${JSON.stringify({ q: f.q ?? null, u: f.unit_id ?? null, s: f.status, t: f.employment_type ?? null, o: `${s.dir === "desc" ? "-" : ""}${s.key}` })}`;
    const page = pageOf(rows, f.cursor, f.limit, scopeKey);
    const summary = { headcount: all.filter((x) => x.status === "active" || x.status === "exiting").length, active: all.filter((x) => x.status === "active").length, exiting: all.filter((x) => x.status === "exiting").length, prehire: all.filter((x) => x.status === "prehire").length, ended: all.filter((x) => x.status === "ended").length };
    const dup = ctx.has("employee.edit") ? await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM duplicate_candidates WHERE resolution = 'pending' AND (legal_entity_id = $1 OR legal_entity_id IS NULL)", [e.id]) : [];
    return sendOk(reply, { items: page.items, summary, pending_duplicates: dup[0] ? Number(dup[0].n) : null }, ctx.meta({ as_of: today, freshness: "fresh", completeness: ctx.scope.mode === "entity" ? "complete" : "partial", warnings: ctx.scope.mode === "units" ? ["Chỉ gồm nhân sự thuộc đơn vị được giao"] : [] }), { page: page.page });
  });

  /** Thêm nhân sự: trùng điện thoại/email → 409 kèm ứng viên trùng; HR chọn tạo người mới hoặc gắn người cũ (tái tuyển). */
  app.post("/api/v1/employees", async (req, reply) =>
    withIdempotency(req, reply, "POST /employees", async () => {
      const ctx = req.ctx;
      ctx.require("employee.edit");
      const e = ctx.requireEntity();
      const b = zNewEmployee.parse(req.body ?? {});
      if (b.probation_end && b.probation_end <= b.hire_date) throw new DomainError("VALIDATION_FAILED", "Ngày kết thúc thử việc phải sau ngày vào", { fieldErrors: { probation_end: "Phải sau ngày vào" } });
      const units = await loadUnits(ctx, e.id, b.hire_date);
      const bad = await validatePosition(ctx, e.id, units, b.unit_id, b.position_id);
      if (bad) throw new DomainError("VALIDATION_FAILED", bad, { fieldErrors: { position_id: bad } });
      const phone = normPhone(b.phone);
      const email = normEmail(b.personal_email);
      const idx = await personIndex(ctx, e.id);
      let personId: string | null = null;
      if (b.duplicate_resolution?.mode === "link_existing") {
        const target = b.duplicate_resolution.person_id;
        const p = idx.find((x) => x.id === target);
        if (!p) throw new DomainError("NOT_FOUND");
        if (p.open_count > 0) throw new DomainError("CONFLICT", "Người này đang có quan hệ lao động chưa kết thúc trong pháp nhân; không tạo thêm", { fieldErrors: { "duplicate_resolution.person_id": "Đang có hợp đồng hiệu lực" } });
        personId = p.id;
      } else if (!b.duplicate_resolution) {
        const matches = matchPersons(idx, phone, email);
        if (matches.length) {
          throw new DomainError("CONFLICT", `Phát hiện ${matches.length} hồ sơ có cùng ${[...new Set(matches.flatMap((m) => m.match_on))].map((m) => (m === "phone" ? "số điện thoại" : "email")).join("/")}. Hệ thống không tự gộp; chọn tạo người mới hoặc gắn với người đã có sau khi đối soát.`, { context: { duplicate_candidates: matches.map((m) => ({ person_id: m.person_id, full_name: m.full_name, employee_codes: m.employee_codes, match_on: m.match_on })) } });
        }
      }
      const out = await ctx.tx(async (q) => {
        const [code] = await nextCodes(q, e.id, 1);
        const created = await insertEmployment(ctx, q, e.id, code, { person_id: personId, full_name: b.full_name, birth_date: b.birth_date ?? null, phone, personal_email: email, hire_date: b.hire_date, employment_type: b.employment_type, unit_id: b.unit_id, position_id: b.position_id, fte: b.fte, probation_end: b.probation_end ?? null, location_id: b.location_id ?? null, source: "manual" }, units, "manual_create");
        await ctx.audit(q, { action: personId ? "employment.rehired" : "employment.created", object_type: "employment", object_id: created.employment_id, summary: `${personId ? "Tái tuyển (Employment mới cho người đã có)" : "Thêm nhân sự"} ${code}, vào làm ${vnDate(b.hire_date)}` });
        await ctx.outbox(q, { aggregate_type: "employment", aggregate_id: created.employment_id, type: "EmploymentCreated", payload: { employment_id: created.employment_id, person_id: created.person_id, rehire: Boolean(personId) } });
        return created;
      });
      return { status: 201, body: { data: { ...out, rehire: Boolean(personId) }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Ứng viên trùng hồ sơ chờ đối soát (không tự gộp, T014). */
  app.get("/api/v1/duplicate-candidates", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("employee.edit", "employee.import");
    const e = ctx.requireEntity();
    const { status } = z.object({ status: z.enum(["pending", "all"]).default("pending") }).parse(req.query ?? {});
    const rows = await ctx.q<Record<string, any>>(`SELECT id, source, import_batch_id, row_no, person_id, other_person_id, match_on, incoming, resolution, resolved_by, resolved_at, note, created_at, version FROM duplicate_candidates WHERE (legal_entity_id = $1 OR legal_entity_id IS NULL) ${status === "pending" ? "AND resolution = 'pending'" : ""} ORDER BY created_at DESC`, [e.id]);
    const persons = await ctx.q<{ id: string; full_name: string; codes: string[] | null }>("SELECT p.id, p.full_name, array_remove(array_agg(em.employee_code ORDER BY em.employee_code), NULL) AS codes FROM persons p LEFT JOIN employments em ON em.person_id = p.id AND em.legal_entity_id = $2 WHERE p.id = ANY($1) GROUP BY p.id, p.full_name", [rows.flatMap((r) => [r.person_id, r.other_person_id]).filter(Boolean), e.id]);
    const pv = (id: string | null) => (id ? { person_id: id, full_name: persons.find((p) => p.id === id)?.full_name ?? null, employee_codes: persons.find((p) => p.id === id)?.codes ?? [] } : null);
    return sendOk(reply, rows.map((r) => ({ id: r.id, source: r.source, import_batch_id: r.import_batch_id, row_no: r.row_no, person: pv(r.person_id), other_person: pv(r.other_person_id), match_on: r.match_on, incoming: r.incoming, resolution: r.resolution, note: r.note, created_at: iso(r.created_at), version: Number(r.version) })), ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.post("/api/v1/duplicate-candidates/:id/resolve", async (req, reply) =>
    withIdempotency(req, reply, "POST /duplicate-candidates/:id/resolve", async () => {
      const ctx = req.ctx;
      ctx.require("employee.edit");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const b = z.strictObject({ resolution: z.enum(["not_duplicate"]), note: zReason, expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const row = (await ctx.q<{ id: string; version: number; source: string; resolution: string }>("SELECT id, version, source, resolution FROM duplicate_candidates WHERE id = $1 AND (legal_entity_id = $2 OR legal_entity_id IS NULL)", [id, e.id]))[0];
      if (!row) throw new DomainError("NOT_FOUND");
      if (row.source === "import") throw new DomainError("CONFLICT", "Ứng viên trùng từ lô nhập được xử lý khi xác nhận nhập");
      if (Number(row.version) !== b.expected_version) throw new DomainError("VERSION_CONFLICT", "Ứng viên trùng đã được cập nhật", { currentVersion: Number(row.version) });
      await ctx.tx(async (q) => {
        await q.query("UPDATE duplicate_candidates SET resolution = $2, note = $3, resolved_by = $4, resolved_at = $5, version = version + 1 WHERE id = $1", [id, b.resolution, b.note, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "duplicate.resolved", object_type: "duplicate_candidate", object_id: id, summary: "Xác nhận không trùng người (giữ hai hồ sơ riêng)", reason: b.note });
      });
      return { status: 200, body: { data: { id, resolution: b.resolution }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Nhập CSV pha 1 (xem trước): cùng file + mapping version → trả lô đã có, không tạo trùng (T015). */
  app.post("/api/v1/employee-imports", async (req, reply) =>
    withIdempotency(req, reply, "POST /employee-imports", async () => {
      const ctx = req.ctx;
      ctx.require("employee.import");
      const e = ctx.requireEntity();
      const body = zImport.parse(req.body ?? {});
      const hash = `sha256:${createHash("sha256").update(body.content).digest("hex")}`;
      const existing = (await ctx.q<BatchRow>(`SELECT ${BATCH_COLS} FROM import_batches WHERE kind = 'employees' AND file_hash = $1 AND mapping_version = $2`, [hash, body.mapping_version]))[0];
      if (existing && existing.legal_entity_id !== e.id) throw new DomainError("CONFLICT", "Tệp với mapping này đã được nhập ở pháp nhân khác");
      if (existing && existing.status === "committed") return { status: 200, body: { data: await batchView(ctx, existing, { already_committed: true, reused: true }), meta: ctx.meta({ warnings: ["Tệp và mapping này đã được nhập trước đó; không tạo hồ sơ trùng"] }) } };
      const pv = await buildPreview(ctx, e.id, body);
      const id = existing?.id ?? newId("imb");
      await ctx.tx(async (q) => {
        const now = ctx.nowIso();
        const counts = { total: pv.rows.length, ok: pv.rows.filter((r) => r.status === "ok").length, err: pv.rows.filter((r) => r.status === "error").length };
        if (existing) {
          await q.query("UPDATE import_batches SET date_format = $2, preview = $3, errors = $4, total_rows = $5, ok_rows = $6, error_rows = $7 WHERE id = $1 AND status = 'preview'", [id, body.date_format ?? null, JSON.stringify(pv.rows), JSON.stringify(pv.rows.filter((r) => r.errors.length).map((r) => ({ row_no: r.row_no, errors: r.errors }))), counts.total, counts.ok, counts.err]);
          await q.query("DELETE FROM duplicate_candidates WHERE import_batch_id = $1 AND resolution = 'pending'", [id]);
        } else {
          await q.query(
            "INSERT INTO import_batches (id, tenant_id, legal_entity_id, kind, file_name, file_hash, mapping_version, date_format, status, total_rows, ok_rows, error_rows, errors, preview, created_by, created_at) VALUES ($1,$2,$3,'employees',$4,$5,$6,$7,'preview',$8,$9,$10,$11,$12,$13,$14)",
            [id, ctx.tenant.id, e.id, body.file_name, hash, body.mapping_version, body.date_format ?? null, counts.total, counts.ok, counts.err, JSON.stringify(pv.rows.filter((r) => r.errors.length).map((r) => ({ row_no: r.row_no, errors: r.errors }))), JSON.stringify(pv.rows), ctx.user.id, now]
          );
        }
        for (const c of pv.candidates) await q.query("INSERT INTO duplicate_candidates (id, tenant_id, legal_entity_id, source, import_batch_id, row_no, person_id, match_on, incoming, resolution, created_at, version) VALUES ($1,$2,$3,'import',$4,$5,$6,$7,$8,'pending',$9,1)", [newId("dup"), ctx.tenant.id, e.id, id, c.row_no, c.person_id, c.match_on, JSON.stringify(c.incoming), now]);
        await ctx.audit(q, { action: "employee_import.previewed", object_type: "import_batch", object_id: id, summary: `Xem trước nhập ${body.file_name}: ${counts.total} dòng, ${counts.ok} hợp lệ, ${counts.err} lỗi, ${pv.candidates.length} ứng viên trùng` });
      });
      const b = (await ctx.q<BatchRow>(`SELECT ${BATCH_COLS} FROM import_batches WHERE id = $1`, [id]))[0];
      return { status: existing ? 200 : 201, body: { data: await batchView(ctx, b, { already_committed: false, reused: Boolean(existing) }), meta: ctx.meta() } };
    }, { required: true })
  );

  app.get("/api/v1/employee-imports/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("employee.import");
    const e = ctx.requireEntity();
    const { id } = req.params as { id: string };
    const b = (await ctx.q<BatchRow>(`SELECT ${BATCH_COLS} FROM import_batches WHERE id = $1 AND kind = 'employees' AND legal_entity_id = $2`, [id, e.id]))[0];
    if (!b) throw new DomainError("NOT_FOUND");
    return sendOk(reply, await batchView(ctx, b, { already_committed: b.status === "committed" }), ctx.meta({ as_of: iso(b.committed_at ?? b.created_at), freshness: "fresh", completeness: "complete" }));
  });

  /** Nhập CSV pha 2 (ghi): chỉ sau khi chọn định dạng ngày và xử lý từng dòng trùng; commit lặp lại không tạo trùng. */
  app.post("/api/v1/employee-imports/:id/commit", async (req, reply) =>
    withIdempotency(req, reply, "POST /employee-imports/:id/commit", async () => {
      const ctx = req.ctx;
      ctx.require("employee.import", "employee.edit");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ resolutions: z.array(z.strictObject({ row_no: z.number().int().min(2), action: z.enum(["new_person", "link_existing", "skip"]), person_id: zId.optional() })).max(2000).default([]) }).parse(req.body ?? {});
      const b = (await ctx.q<BatchRow>(`SELECT ${BATCH_COLS} FROM import_batches WHERE id = $1 AND kind = 'employees' AND legal_entity_id = $2`, [id, e.id]))[0];
      if (!b) throw new DomainError("NOT_FOUND");
      if (b.status === "committed") return { status: 200, body: { data: await batchView(ctx, b, { already_committed: true }), meta: ctx.meta({ warnings: ["Lô đã được nhập trước đó; không tạo thêm hồ sơ"] }) } };
      if (b.status !== "preview") throw new DomainError("CONFLICT", `Lô đang ở trạng thái ${b.status}`);
      const rows = b.preview ?? [];
      const needDate = rows.filter((r) => r.errors.some((x) => x.code === "DATE_FORMAT_REQUIRED")).map((r) => r.row_no);
      if (needDate.length) throw new DomainError("BLOCKERS_OPEN", "Chưa chọn định dạng ngày cho tệp; xem trước lại với định dạng rõ ràng", { fieldErrors: { date_format: "Bắt buộc" }, context: { rows: needDate } });
      const cands = await ctx.q<{ id: string; row_no: number; person_id: string }>("SELECT id, row_no, person_id FROM duplicate_candidates WHERE import_batch_id = $1", [id]);
      const res = new Map(body.resolutions.map((r) => [r.row_no, r]));
      const unresolved = rows.filter((r) => r.status === "duplicate" && !res.has(r.row_no)).map((r) => r.row_no);
      if (unresolved.length) throw new DomainError("BLOCKERS_OPEN", `Còn ${unresolved.length} dòng trùng chưa đối soát (dòng ${unresolved.join(", ")})`, { context: { rows: unresolved } });
      const idx = await personIndex(ctx, e.id);
      for (const r of body.resolutions) {
        const row = rows.find((x) => x.row_no === r.row_no);
        if (!row) throw new DomainError("VALIDATION_FAILED", `Không có dòng ${r.row_no}`, { fieldErrors: { resolutions: `Dòng ${r.row_no} không tồn tại` } });
        if (r.action === "link_existing") {
          if (!r.person_id || !cands.some((c) => c.row_no === r.row_no && c.person_id === r.person_id)) throw new DomainError("VALIDATION_FAILED", `Dòng ${r.row_no}: chỉ gắn được với hồ sơ nằm trong danh sách ứng viên trùng`, { fieldErrors: { resolutions: "Hồ sơ không hợp lệ" } });
          if ((idx.find((p) => p.id === r.person_id)?.open_count ?? 0) > 0) throw new DomainError("CONFLICT", `Dòng ${r.row_no}: người này đang có quan hệ lao động hiệu lực trong pháp nhân`, { context: { row_no: r.row_no } });
        }
      }
      const units = await loadUnits(ctx, e.id, ctx.today());
      const positions = await ctx.q<{ id: string; code: string }>("SELECT id, code FROM positions WHERE legal_entity_id = $1", [e.id]);
      const toCreate = rows.filter((r) => r.status === "ok" || (r.status === "duplicate" && res.get(r.row_no)?.action !== "skip"));
      const unitsByHire = new Map<string, UnitNode[]>();
      for (const r of toCreate) if (r.values.hire_date && !unitsByHire.has(r.values.hire_date)) unitsByHire.set(r.values.hire_date, await loadUnits(ctx, e.id, r.values.hire_date));
      const out = await ctx.tx(async (q) => {
        const guard = await q.query("UPDATE import_batches SET status = 'committed', committed_at = $2 WHERE id = $1 AND status = 'preview' RETURNING id", [id, ctx.nowIso()]);
        if (!guard.rows.length) throw new DomainError("CONFLICT", "Lô đang được xác nhận bởi yêu cầu khác");
        const codes = await nextCodes(q, e.id, toCreate.length);
        const created: { row_no: number; employment_id: string; employee_code: string; rehire: boolean }[] = [];
        const updated: PreviewRow[] = rows.map((r) => ({ ...r }));
        for (const [i, r] of toCreate.entries()) {
          const decision = res.get(r.row_no);
          const unitsAt = unitsByHire.get(r.values.hire_date!) ?? units;
          const unit = unitsAt.find((u) => u.code === r.values.unit_code)!;
          const pos = positions.find((p) => p.code === r.values.position_code)!;
          const c = await insertEmployment(ctx, q, e.id, codes[i], { person_id: decision?.action === "link_existing" ? decision.person_id! : null, full_name: r.values.full_name, birth_date: r.values.birth_date, phone: r.values.phone, personal_email: r.values.personal_email, hire_date: r.values.hire_date!, employment_type: r.values.employment_type as (typeof EMP_TYPES)[number], unit_id: unit.id, position_id: pos.id, fte: r.values.employment_type === "part_time" ? "0.5" : "1", probation_end: null, location_id: null, source: `import:${id}` }, unitsAt, `import:${id}`);
          created.push({ row_no: r.row_no, employment_id: c.employment_id, employee_code: c.employee_code, rehire: decision?.action === "link_existing" });
          const u = updated.find((x) => x.row_no === r.row_no)!;
          u.status = "committed";
          u.created_employment_id = c.employment_id;
          u.created_employee_code = c.employee_code;
        }
        for (const r of updated) if (r.status === "duplicate") r.status = "skipped";
        for (const r of body.resolutions) {
          const resolution = r.action === "skip" ? "skip" : r.action;
          if (r.action === "link_existing") {
            await q.query("UPDATE duplicate_candidates SET resolution = CASE WHEN person_id = $3 THEN 'link_existing' ELSE 'not_duplicate' END, resolved_by = $4, resolved_at = $5, version = version + 1 WHERE import_batch_id = $1 AND row_no = $2", [id, r.row_no, r.person_id, ctx.user.id, ctx.nowIso()]);
          } else await q.query("UPDATE duplicate_candidates SET resolution = $3, resolved_by = $4, resolved_at = $5, version = version + 1 WHERE import_batch_id = $1 AND row_no = $2", [id, r.row_no, resolution, ctx.user.id, ctx.nowIso()]);
        }
        await q.query("UPDATE import_batches SET preview = $2, ok_rows = $3 WHERE id = $1", [id, JSON.stringify(updated), created.length]);
        await ctx.audit(q, { action: "employee_import.committed", object_type: "import_batch", object_id: id, summary: `Nhập ${created.length} hồ sơ từ ${b.file_name} (${created.filter((c) => c.rehire).length} gắn người đã có)` });
        await ctx.outbox(q, { aggregate_type: "import_batch", aggregate_id: id, type: "EmployeesImported", payload: { batch_id: id, count: created.length } });
        return created;
      });
      const after = (await ctx.q<BatchRow>(`SELECT ${BATCH_COLS} FROM import_batches WHERE id = $1`, [id]))[0];
      return { status: 200, body: { data: await batchView(ctx, after, { already_committed: false, created: out }), meta: ctx.meta() } };
    }, { required: true })
  );

  /** Xuất danh sách theo phạm vi (không lương): 202 + job; tệp hết hạn sau 24 giờ. */
  app.post("/api/v1/employee-exports", async (req, reply) =>
    withIdempotency(req, reply, "POST /employee-exports", async () => {
      const ctx = req.ctx;
      ctx.require("report.export", "employee.read");
      const e = ctx.requireEntity();
      const b = z.strictObject({ filters: z.strictObject({ q: z.string().trim().max(100).optional(), unit_id: zId.optional(), status: z.enum(["active", "prehire", "exiting", "ended", "all"]).optional(), employment_type: z.enum(EMP_TYPES).optional() }).default({}) }).parse(req.body ?? {});
      const units = b.filters.unit_id ? descendants(await loadUnits(ctx, e.id, ctx.today()), b.filters.unit_id) : null;
      const filters = { q: b.filters.q ?? null, status: b.filters.status ?? null, employment_type: b.filters.employment_type ?? null, unit_ids: units ? units.join(",") : null };
      const id = newId("exp");
      const scopeHash = `scope:${createHash("sha256").update(JSON.stringify({ e: e.id, m: ctx.scope.mode, u: ctx.scope.unit_ids, s: ctx.scope.employment_id })).digest("hex").slice(0, 24)}`;
      return ctx.tx(async (q) => {
        await q.query("INSERT INTO employee_exports (id, tenant_id, legal_entity_id, filters, scope_hash, columns, status, created_by, created_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6,'queued',$7,$8,$9)", [id, ctx.tenant.id, e.id, JSON.stringify(filters), scopeHash, EXPORT_COLUMNS, ctx.user.id, ctx.nowIso(), new Date(ctx.now().getTime() + 86_400_000).toISOString()]);
        await ctx.audit(q, { action: "employee_export.requested", object_type: "employee_export", object_id: id, summary: "Yêu cầu xuất danh sách nhân sự theo phạm vi (không lương)" });
        return acceptJob(reply, ctx, q, { queue: "export", kind: "g1.employee_list", payload: { export_id: id }, dedupe_key: `g1.employee_list:${id}` }, { export_id: id });
      });
    }, { required: true })
  );

  app.get("/api/v1/employee-exports/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("report.export");
    const { id } = req.params as { id: string };
    const r = (await ctx.q<{ id: string; status: string; row_count: number | null; created_by: string; created_at: string; expires_at: string; job_id: string | null; error: string | null }>("SELECT id, status, row_count, created_by, created_at, expires_at, job_id, error FROM employee_exports WHERE id = $1", [id]))[0];
    if (!r || r.created_by !== ctx.user.id) throw new DomainError("NOT_FOUND");
    const expired = new Date(r.expires_at).getTime() <= ctx.now().getTime();
    return sendOk(reply, { id: r.id, status: expired ? "expired" : r.status, row_count: r.row_count, created_at: iso(r.created_at), expires_at: iso(r.expires_at), error: r.error, download_url: r.status === "ready" && !expired ? `/api/v1/employee-exports/${r.id}/download` : null }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.get("/api/v1/employee-exports/:id/download", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("report.export", "employee.read");
    const { id } = req.params as { id: string };
    const r = (await ctx.q<{ id: string; status: string; content: string | null; created_by: string; expires_at: string; legal_entity_id: string }>("SELECT id, status, content, created_by, expires_at, legal_entity_id FROM employee_exports WHERE id = $1", [id]))[0];
    if (!r || r.created_by !== ctx.user.id || r.legal_entity_id !== ctx.entity?.id) throw new DomainError("NOT_FOUND");
    if (new Date(r.expires_at).getTime() <= ctx.now().getTime()) throw new DomainError("CONFLICT", "Tệp xuất đã hết hạn; tạo yêu cầu xuất mới");
    if (r.status !== "ready" || r.content === null) throw new DomainError("CONFLICT", "Tệp chưa sẵn sàng");
    await ctx.tx((q) => ctx.audit(q, { action: "employee_export.downloaded", object_type: "employee_export", object_id: id, summary: "Tải tệp danh sách nhân sự (không lương)" }));
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="danh-sach-nhan-su-${ctx.today()}.csv"`).send(`﻿${r.content}`);
  });

  /** S04 Hồ sơ 360: che PII/ngân hàng/lương ở server; nhân viên chỉ xem hồ sơ của mình (người khác → 404). */
  app.get("/api/v1/employees/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("employee.read", "self.portal");
    const e = ctx.requireEntity();
    const { id } = req.params as { id: string };
    const isSelf = id === ctx.scope.employment_id;
    if (!ctx.has("employee.read") && !isSelf) throw new DomainError("NOT_FOUND");
    await ctx.assertEmploymentVisible(id);
    const today = ctx.today();
    const em = (await ctx.q<Record<string, any>>(
      `SELECT em.id, em.person_id, em.employee_code, em.employment_type, em.work_status, em.status, em.hire_date::text AS hire_date, em.probation_end::text AS probation_end,
              em.exit_date::text AS exit_date, em.last_work_date::text AS last_work_date, em.work_email, em.location_id, l.name AS location_name, em.version,
              p.full_name, p.preferred_name, p.birth_date::text AS birth_date, p.phone, p.personal_email, p.address, p.national_id_masked, p.version AS person_version
         FROM employments em JOIN persons p ON p.id = em.person_id LEFT JOIN locations l ON l.id = em.location_id WHERE em.id = $1`, [id]))[0];
    const redacted = new Set<string>();
    const canPii = ctx.canSeeField("pii") || isSelf;
    const canBank = ctx.canSeeField("bank") || isSelf;
    const canComp = ctx.canSeeField("comp");
    const personal = { birth_date: em.birth_date, phone: em.phone, personal_email: em.personal_email, address: em.address, national_id_masked: em.national_id_masked };
    if (!canPii) for (const k of Object.keys(personal)) { (personal as Record<string, unknown>)[k] = null; redacted.add(k); }
    const units = await loadUnits(ctx, e.id, today);
    const asg = await assignmentsOf(ctx, id);
    const cur = asg.find((a) => a.valid_from <= today && (a.valid_to === null || a.valid_to > today)) ?? asg[asg.length - 1] ?? null;
    const posRows = await ctx.q<{ id: string; title: string; job_family: string; grade: string | null }>("SELECT id, title, job_family, grade FROM positions WHERE id = ANY($1)", [asg.map((a) => a.position_id).filter(Boolean)]);
    const allUnitNames = await ctx.q<{ unit_id: string; name: string; valid_from: string }>("SELECT unit_id, name, valid_from::text AS valid_from FROM org_unit_revisions WHERE unit_id = ANY($1) ORDER BY valid_from", [asg.map((a) => a.unit_id)]);
    const unitNameAt = (uid: string, d: string) => [...allUnitNames].reverse().find((x) => x.unit_id === uid && x.valid_from <= d)?.name ?? allUnitNames.find((x) => x.unit_id === uid)?.name ?? uid;
    const mgrs = await employmentNames(ctx, asg.map((a) => a.manager_employment_id));
    const assignments = asg.map((a, i) => {
      const prev = asg[i - 1];
      const type = !prev ? "Tuyển dụng" : prev.unit_id !== a.unit_id ? "Điều chuyển đơn vị" : prev.position_id !== a.position_id ? "Đổi vị trí" : prev.manager_employment_id !== a.manager_employment_id ? "Đổi quản lý trực tiếp" : prev.fte !== a.fte ? "Đổi tỷ lệ làm việc" : "Cập nhật phân công";
      return { id: a.id, valid_from: a.valid_from, valid_to: a.valid_to, unit_id: a.unit_id, unit_name: unitNameAt(a.unit_id, a.valid_from), position_title: posRows.find((p) => p.id === a.position_id)?.title ?? null, manager_name: a.manager_employment_id ? mgrs.get(a.manager_employment_id)?.full_name ?? null : null, cost_center: a.cost_center, fte: a.fte, change_type: type, effective_now: a === cur && a.valid_from <= today };
    }).reverse();
    const contract = (await ctx.q<Record<string, any>>("SELECT id, contract_no, kind, revision, status, effective_from::text AS effective_from, effective_to::text AS effective_to, signed_at, signature_provider, signer_name, terms_summary FROM contract_revisions WHERE employment_id = $1 AND status IN ('active','signed') AND effective_from <= $2 AND (effective_to IS NULL OR effective_to > $2) ORDER BY revision DESC LIMIT 1", [id, today]))[0]
      ?? (await ctx.q<Record<string, any>>("SELECT id, contract_no, kind, revision, status, effective_from::text AS effective_from, effective_to::text AS effective_to, signed_at, signature_provider, signer_name, terms_summary FROM contract_revisions WHERE employment_id = $1 AND status NOT IN ('draft','cancelled') ORDER BY revision DESC LIMIT 1", [id]))[0] ?? null;
    let compensation: Record<string, unknown> | null = null;
    if (canComp) {
      const c = (await ctx.q<Record<string, any>>("SELECT id, base_amount, allowances, valid_from::text AS valid_from, valid_to::text AS valid_to, status FROM compensation_revisions WHERE employment_id = $1 AND status IN ('active','approved','superseded') AND valid_from <= $2 AND (valid_to IS NULL OR valid_to > $2) ORDER BY valid_from DESC LIMIT 1", [id, today]))[0];
      compensation = c ? { revision_id: c.id, base_amount: money(c.base_amount), allowances: (c.allowances ?? []).map((a: Record<string, unknown>) => ({ code: a.code, label: a.label, amount: money(a.amount) })), valid_from: c.valid_from, valid_to: c.valid_to } : null;
    } else redacted.add("compensation");
    let bank: Record<string, unknown> | null = null;
    if (canBank) {
      const b = (await ctx.q<Record<string, any>>("SELECT bank_name, account_last4, status, verified_at FROM beneficiary_versions WHERE employment_id = $1 AND status IN ('active','pending_verification') ORDER BY valid_from DESC LIMIT 1", [id]))[0];
      bank = b ? { bank_name: b.bank_name, account_masked: `***${b.account_last4}`, status: b.status, verified: Boolean(b.verified_at) } : null;
    } else redacted.add("bank");
    const docs = canPii ? await ctx.q<Record<string, any>>("SELECT id, kind, title, classification, status, expires_on::text AS expires_on FROM personal_documents WHERE employment_id = $1 ORDER BY created_at DESC", [id]) : [];
    if (!canPii) redacted.add("documents");
    const others = await ctx.q<{ id: string; employee_code: string; status: string; hire_date: string; exit_date: string | null; legal_entity_id: string }>("SELECT id, employee_code, status, hire_date::text AS hire_date, exit_date::text AS exit_date, legal_entity_id FROM employments WHERE person_id = $1 ORDER BY hire_date", [em.person_id]);
    const onb = (await ctx.q<Record<string, any>>("SELECT id, status, probation_status FROM onboarding_cases WHERE employment_id = $1 ORDER BY created_at DESC LIMIT 1", [id]))[0] ?? null;
    const off = (await ctx.q<Record<string, any>>("SELECT id, status, last_work_date::text AS last_work_date FROM offboarding_cases WHERE employment_id = $1 ORDER BY created_at DESC LIMIT 1", [id]))[0] ?? null;
    const unit = cur ? units.find((u) => u.id === cur.unit_id) : null;
    const pos = cur ? posRows.find((p) => p.id === cur.position_id) : null;
    const mgr = cur?.manager_employment_id ? mgrs.get(cur.manager_employment_id) : null;
    const contractView = contract ? { id: contract.id, contract_no: contract.contract_no, kind: contract.kind, revision: Number(contract.revision), status: contract.status, effective_from: contract.effective_from, effective_to: contract.effective_to, signed_at: iso(contract.signed_at), signature_provider: contract.signature_provider, signer_name: contract.signer_name, base_amount: canComp ? money(contract.terms_summary?.base) : null } : null;
    if (contract && !canComp) redacted.add("contract_terms");
    return sendOk(reply, {
      employment_id: em.id, person_id: em.person_id, employee_code: em.employee_code, full_name: em.full_name, preferred_name: em.preferred_name,
      status: em.status, work_status: em.work_status, employment_type: em.employment_type, hire_date: em.hire_date, probation_end: em.probation_end, exit_date: em.exit_date, last_work_date: em.last_work_date,
      work_email: em.work_email, location: em.location_id ? { id: em.location_id, name: em.location_name } : null,
      unit: cur ? { id: cur.unit_id, name: unit?.name ?? unitNameAt(cur.unit_id, today) } : null,
      position: pos ? { id: pos.id, title: pos.title, job_family: pos.job_family, grade: pos.grade } : null,
      manager: cur?.manager_employment_id && mgr ? { employment_id: cur.manager_employment_id, employee_code: mgr.employee_code, full_name: mgr.full_name } : null,
      fte: cur?.fte ?? null, cost_center: cur?.cost_center ?? null,
      personal, bank, compensation, contract: contractView, documents: docs,
      employments: others.filter((o) => o.legal_entity_id === e.id).map((o) => ({ employment_id: o.id, employee_code: o.employee_code, status: o.status, hire_date: o.hire_date, exit_date: o.exit_date, is_current: o.id === id })),
      other_entities_count: others.filter((o) => o.legal_entity_id !== e.id).length,
      assignments,
      onboarding: onb ? { case_id: onb.id, status: onb.status, probation_status: onb.probation_status } : null,
      offboarding: off ? { case_id: off.id, status: off.status, last_work_date: off.last_work_date } : null,
      access: { viewer_roles: ctx.roles, scope_mode: ctx.scope.mode, is_self: isSelf, can_see: { pii: canPii, bank: canBank, comp: canComp }, can_edit: ctx.has("employee.edit"), note: "Ngân hàng chỉ hiển thị 4 số cuối; số định danh luôn được che. Quản lý không mặc nhiên xem lương, ngân hàng hay giấy tờ." },
      version: Number(em.version), person_version: Number(em.person_version)
    }, ctx.meta({ as_of: today, freshness: "fresh", completeness: "complete", redacted_fields: [...redacted] }));
  });

  /** Lịch sử theo hiệu lực: phân công, quan hệ lao động, hợp đồng; lương chỉ khi có quyền comp (không mở hồi tố theo vị trí quản lý). */
  app.get("/api/v1/employees/:id/history", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("employee.read", "self.portal");
    const e = ctx.requireEntity();
    const { id } = req.params as { id: string };
    if (!ctx.has("employee.read") && id !== ctx.scope.employment_id) throw new DomainError("NOT_FOUND");
    await ctx.assertEmploymentVisible(id);
    const { as_of } = z.object({ as_of: zDate.optional() }).parse(req.query ?? {});
    const asOf = as_of ?? ctx.today();
    const redacted = new Set<string>();
    const em = (await ctx.q<{ person_id: string }>("SELECT person_id FROM employments WHERE id = $1", [id]))[0];
    const emps = await ctx.q<{ id: string; employee_code: string; hire_date: string; exit_date: string | null; status: string }>("SELECT id, employee_code, hire_date::text AS hire_date, exit_date::text AS exit_date, status FROM employments WHERE person_id = $1 AND legal_entity_id = $2 ORDER BY hire_date", [em.person_id, e.id]);
    const events: { date: string; kind: string; title: string; detail: string | null; recorded_at: string | null; employment_code: string }[] = [];
    const asg = await assignmentsOf(ctx, id);
    const unitNames = await ctx.q<{ unit_id: string; name: string }>("SELECT DISTINCT ON (unit_id) unit_id, name FROM org_unit_revisions WHERE unit_id = ANY($1) ORDER BY unit_id, valid_from DESC", [asg.map((a) => a.unit_id)]);
    const posRows = await ctx.q<{ id: string; title: string }>("SELECT id, title FROM positions WHERE id = ANY($1)", [asg.map((a) => a.position_id).filter(Boolean)]);
    const mg = await employmentNames(ctx, asg.map((a) => a.manager_employment_id));
    const code = emps.find((x) => x.id === id)?.employee_code ?? "";
    for (const x of emps) {
      events.push({ date: x.hire_date, kind: "employment", title: x.id === id ? "Bắt đầu quan hệ lao động" : `Quan hệ lao động trước (${x.employee_code})`, detail: x.id === id ? null : "Tái tuyển: cùng một người, quan hệ lao động khác", recorded_at: null, employment_code: x.employee_code });
      if (x.exit_date) events.push({ date: x.exit_date, kind: "employment", title: `Kết thúc quan hệ lao động ${x.employee_code}`, detail: null, recorded_at: null, employment_code: x.employee_code });
    }
    asg.forEach((a, i) => {
      if (i === 0) return;
      const p = asg[i - 1];
      const parts: string[] = [];
      if (p.unit_id !== a.unit_id) parts.push(`Đơn vị: ${unitNames.find((u) => u.unit_id === p.unit_id)?.name ?? p.unit_id} → ${unitNames.find((u) => u.unit_id === a.unit_id)?.name ?? a.unit_id}`);
      if (p.position_id !== a.position_id) parts.push(`Vị trí: ${posRows.find((x) => x.id === p.position_id)?.title ?? "N/A"} → ${posRows.find((x) => x.id === a.position_id)?.title ?? "N/A"}`);
      if (p.manager_employment_id !== a.manager_employment_id) parts.push(`Quản lý: ${mg.get(p.manager_employment_id ?? "")?.full_name ?? "không có"} → ${mg.get(a.manager_employment_id ?? "")?.full_name ?? "không có"}`);
      if (p.cost_center !== a.cost_center) parts.push(`Cost center: ${p.cost_center ?? "N/A"} → ${a.cost_center ?? "N/A"}`);
      if (p.fte !== a.fte) parts.push(`FTE: ${p.fte} → ${a.fte}`);
      events.push({ date: a.valid_from, kind: "assignment", title: parts.length ? "Thay đổi phân công" : "Cập nhật phân công", detail: parts.join("; ") || null, recorded_at: null, employment_code: code });
    });
    const ctrs = await ctx.q<Record<string, any>>("SELECT id, employment_id, contract_no, kind, revision, status, effective_from::text AS effective_from, effective_to::text AS effective_to, created_at FROM contract_revisions WHERE employment_id = ANY($1) ORDER BY effective_from, revision", [emps.map((x) => x.id)]);
    for (const c of ctrs) events.push({ date: c.effective_from, kind: "contract", title: `${c.kind === "appendix" ? "Phụ lục" : "Hợp đồng"} ${c.contract_no} (bản ${c.revision})`, detail: `Trạng thái: ${c.status}`, recorded_at: iso(c.created_at), employment_code: emps.find((x) => x.id === c.employment_id)?.employee_code ?? code });
    let comp: Record<string, any>[] = [];
    if (ctx.canSeeField("comp")) {
      comp = await ctx.q<Record<string, any>>("SELECT id, base_amount, valid_from::text AS valid_from, valid_to::text AS valid_to, status, reason, created_at FROM compensation_revisions WHERE employment_id = $1 ORDER BY valid_from", [id]);
      for (const c of comp) events.push({ date: c.valid_from, kind: "compensation", title: `Cơ cấu thu nhập: lương cơ bản ${money(c.base_amount)} đ`, detail: `${c.status}${c.reason ? ` · ${c.reason}` : ""}`, recorded_at: iso(c.created_at), employment_code: code });
    } else redacted.add("compensation_history");
    const changes = await ctx.q<Record<string, any>>("SELECT id, kind, effective_from::text AS effective_from, status, reason, created_at FROM employee_changes WHERE employment_id = $1 AND kind = 'contact' ORDER BY created_at", [id]);
    for (const c of changes) events.push({ date: c.effective_from, kind: "contact", title: "Cập nhật thông tin liên hệ", detail: ctx.canSeeField("pii") ? c.reason : null, recorded_at: iso(c.created_at), employment_code: code });
    events.sort((a, b) => b.date.localeCompare(a.date));
    const atAsOf = asg.find((a) => a.valid_from <= asOf && (a.valid_to === null || a.valid_to > asOf)) ?? null;
    const ctrAt = ctrs.filter((c) => c.employment_id === id && !["draft", "cancelled", "pending_signature"].includes(c.status) && c.effective_from <= asOf && (!c.effective_to || c.effective_to > asOf)).pop() ?? null;
    const compAt = comp.filter((c) => ["active", "approved", "superseded"].includes(c.status) && c.valid_from <= asOf && (!c.valid_to || c.valid_to > asOf)).pop() ?? null;
    return sendOk(reply, {
      as_of: asOf,
      effective_on_as_of: {
        assignment: atAsOf ? { unit_name: unitNames.find((u) => u.unit_id === atAsOf.unit_id)?.name ?? atAsOf.unit_id, position_title: posRows.find((p) => p.id === atAsOf.position_id)?.title ?? null, manager_name: mg.get(atAsOf.manager_employment_id ?? "")?.full_name ?? null, cost_center: atAsOf.cost_center, fte: atAsOf.fte, valid_from: atAsOf.valid_from, valid_to: atAsOf.valid_to } : null,
        contract: ctrAt ? { contract_no: ctrAt.contract_no, kind: ctrAt.kind, status: ctrAt.status, effective_from: ctrAt.effective_from, effective_to: ctrAt.effective_to } : null,
        compensation: ctx.canSeeField("comp") ? (compAt ? { base_amount: money(compAt.base_amount), valid_from: compAt.valid_from, valid_to: compAt.valid_to } : null) : null
      },
      // Có as_of: chỉ sự kiện có hiệu lực tới ngày đó; không có: gồm cả thay đổi đã lên lịch
      events: as_of ? events.filter((x) => x.date <= asOf) : events
    }, ctx.meta({ as_of: asOf, freshness: "fresh", completeness: "complete", redacted_fields: [...redacted] }));
  });

  app.get("/api/v1/employee-changes", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("employee.read");
    ctx.requireEntity();
    const { employment_id } = z.object({ employment_id: zId }).parse(req.query ?? {});
    await ctx.assertEmploymentVisible(employment_id);
    const rows = await ctx.q<Record<string, any>>("SELECT * FROM employee_changes WHERE employment_id = $1 ORDER BY created_at DESC", [employment_id]);
    const names = await userNames(ctx, rows.map((r) => r.created_by));
    return sendOk(reply, rows.map((r) => changeView(ctx, r, names)), ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", redacted_fields: ctx.canSeeField("pii") ? [] : ["before", "after"] }));
  });

  /** Thay đổi hồ sơ có hiệu lực từ ngày: không hồi tố, không vào kỳ đã khoá (PERIOD_LOCKED); quản lý mới không được quyền xem lương. */
  app.post("/api/v1/employee-changes", async (req, reply) =>
    withIdempotency(req, reply, "POST /employee-changes", async () => {
      const ctx = req.ctx;
      ctx.require("employee.edit");
      const e = ctx.requireEntity();
      const b = zEmpChange.parse(req.body ?? {});
      await ctx.assertEmploymentVisible(b.employment_id);
      const emp = (await ctx.q<{ status: string; version: number; person_id: string; employee_code: string }>("SELECT status, version, person_id, employee_code FROM employments WHERE id = $1", [b.employment_id]))[0];
      if (emp.status === "ended") throw new DomainError("CONFLICT", "Hồ sơ đã kết thúc quan hệ lao động; không đổi phân công");
      const changeId = newId("emc");
      const names = await userNames(ctx, [ctx.user.id]);
      if (b.kind === "assignment") {
        await assertNotLocked(ctx, e.id, b.effective_from);
        if (b.effective_from < ctx.today()) throw new DomainError("VALIDATION_FAILED", "Không áp dụng hồi tố; chọn ngày hiệu lực từ hôm nay", { fieldErrors: { effective_from: `Từ ${vnDate(ctx.today())}` } });
        if (Number(emp.version) !== b.expected_version) throw new DomainError("VERSION_CONFLICT", "Hồ sơ đã thay đổi sau khi bạn mở", { currentVersion: Number(emp.version) });
        const units = await loadUnits(ctx, e.id, b.effective_from);
        const plan = await planAssignmentChange(ctx, e.id, { employment_id: b.employment_id, effective_from: b.effective_from, unit_id: b.unit_id, position_id: b.position_id, manager_employment_id: b.manager_employment_id, fte: b.fte, source_change_id: changeId }, units);
        const bf = plan.before;
        const af = plan.after;
        if (bf.unit_id === af.unit_id && bf.position_id === af.position_id && bf.manager_employment_id === af.manager_employment_id && bf.fte === af.fte) throw new DomainError("VALIDATION_FAILED", "Không có thay đổi so với phân công hiện tại");
        const mn = await employmentNames(ctx, [bf.manager_employment_id, af.manager_employment_id]);
        const unitName = (u: string) => units.find((x) => x.id === u)?.name ?? u;
        const before = { unit: unitName(bf.unit_id), position_id: bf.position_id, manager: mn.get(bf.manager_employment_id ?? "")?.full_name ?? null, cost_center: bf.cost_center, fte: bf.fte };
        const after = { unit: unitName(af.unit_id), position_id: af.position_id, manager: mn.get(af.manager_employment_id ?? "")?.full_name ?? null, cost_center: af.cost_center, fte: af.fte };
        const impact = { cost_center: bf.cost_center !== af.cost_center ? { before: bf.cost_center, after: af.cost_center, from: b.effective_from } : null, manager_changed: bf.manager_employment_id !== af.manager_employment_id, notes: ["Phân bổ chi phí theo hiệu lực; kỳ đã khoá giữ nguyên", "Quản lý mới thấy hồ sơ từ ngày hiệu lực, không được cấp quyền xem lương hay dữ liệu nhạy cảm trước đó"] };
        const status = b.effective_from > ctx.today() ? "scheduled" : "applied";
        const row = await ctx.tx(async (q) => {
          const g = await q.query("UPDATE employments SET version = version + 1, updated_at = $3 WHERE id = $1 AND version = $2 RETURNING id", [b.employment_id, b.expected_version, ctx.nowIso()]);
          if (!g.rows.length) throw new DomainError("VERSION_CONFLICT", "Hồ sơ đã thay đổi sau khi bạn mở");
          await writeAssignmentChange(ctx, q, plan, { employment_id: b.employment_id, effective_from: b.effective_from, source_change_id: changeId });
          await q.query("INSERT INTO employee_changes (id, tenant_id, employment_id, kind, effective_from, before_data, after_data, impact, reason, status, created_by, created_at, version) VALUES ($1,$2,$3,'assignment',$4,$5,$6,$7,$8,$9,$10,$11,1)", [changeId, ctx.tenant.id, b.employment_id, b.effective_from, JSON.stringify(before), JSON.stringify(after), JSON.stringify(impact), b.reason, status, ctx.user.id, ctx.nowIso()]);
          await ctx.audit(q, { action: "employment.assignment_changed", object_type: "employment", object_id: b.employment_id, summary: `Đổi phân công ${emp.employee_code} hiệu lực ${vnDate(b.effective_from)}`, reason: b.reason, before, after });
          await ctx.outbox(q, { aggregate_type: "employment", aggregate_id: b.employment_id, type: "EmploymentAssignmentChanged", payload: { employment_id: b.employment_id, change_id: changeId, effective_from: b.effective_from } });
          return (await q.query("SELECT * FROM employee_changes WHERE id = $1", [changeId])).rows[0];
        });
        return { status: 201, body: { data: changeView(ctx, row, names), meta: ctx.meta() } };
      }
      // contact: dữ liệu cá nhân, cần quyền xem PII
      if (!ctx.canSeeField("pii")) throw new DomainError("SCOPE_DENIED", "Cập nhật liên hệ cần quyền xem dữ liệu cá nhân");
      const p = (await ctx.q<Record<string, any>>("SELECT phone, personal_email, address, preferred_name, version FROM persons WHERE id = $1", [emp.person_id]))[0];
      if (Number(p.version) !== b.expected_version) throw new DomainError("VERSION_CONFLICT", "Thông tin cá nhân đã thay đổi sau khi bạn mở", { currentVersion: Number(p.version) });
      const fields = ["phone", "personal_email", "address", "preferred_name"] as const;
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      for (const k of fields) if (b[k] !== undefined && (b[k] ?? null) !== (p[k] ?? null)) { before[k] = p[k] ?? null; after[k] = k === "phone" ? normPhone(b[k]) : b[k] ?? null; }
      if (!Object.keys(after).length) throw new DomainError("VALIDATION_FAILED", "Không có thay đổi");
      const row = await ctx.tx(async (q) => {
        const sets = Object.keys(after).map((k, i) => `${k} = $${i + 3}`).join(", ");
        const g = await q.query(`UPDATE persons SET ${sets}, updated_at = $${Object.keys(after).length + 3}, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id`, [emp.person_id, b.expected_version, ...Object.values(after), ctx.nowIso()]);
        if (!g.rows.length) throw new DomainError("VERSION_CONFLICT", "Thông tin cá nhân đã thay đổi sau khi bạn mở");
        await q.query("INSERT INTO employee_changes (id, tenant_id, employment_id, kind, effective_from, before_data, after_data, impact, reason, status, created_by, created_at, version) VALUES ($1,$2,$3,'contact',$4,$5,$6,'{}'::jsonb,$7,'applied',$8,$9,1)", [changeId, ctx.tenant.id, b.employment_id, ctx.today(), JSON.stringify(before), JSON.stringify(after), b.reason, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "person.contact_changed", object_type: "person", object_id: emp.person_id, summary: `Cập nhật liên hệ của ${emp.employee_code} (${Object.keys(after).join(", ")})`, reason: b.reason });
        return (await q.query("SELECT * FROM employee_changes WHERE id = $1", [changeId])).rows[0];
      });
      return { status: 201, body: { data: changeView(ctx, row, names), meta: ctx.meta() } };
    }, { required: true })
  );
}
