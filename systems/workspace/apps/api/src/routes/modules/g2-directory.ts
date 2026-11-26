/**
 * G2 · Danh bạ và hồ sơ (M16, đặc tả mục 4, 14): tìm người có dấu/không dấu theo tên, email, chức danh, chuyên môn;
 * hồ sơ không có dữ liệu nhạy cảm (lương, giấy tờ, số điện thoại cá nhân); khách không xem được danh bạ (403).
 * Sơ đồ tổ chức phản ánh quan hệ báo cáo, không cấp quyền đọc chat.
 * Sửa hồ sơ: chính mình (giới thiệu, chuyên môn, giờ làm); directory.manage (chức danh, phòng ban, quản lý trực tiếp). Có expected_version + nhật ký.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { fold, searchText } from "@taki/domain";
import { dateStr, iso, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { taskVisibilitySql } from "../../lib/access";
import { assertVersion, lite, membersLite } from "../../lib/common";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";

const PRESENCE_LABEL: Record<string, string> = { online: "Đang hoạt động", away: "Tạm vắng", busy: "Đang bận", in_meeting: "Đang họp", offline: "Ngoại tuyến", focus: "Tập trung" };
const CONTACT_LABEL: Record<string, string> = { chat: "Nhắn tin", call: "Gọi", email: "Email", phone_ext: "Số nội bộ" };
const TASK_STATUS: Record<string, string> = { draft: "Nháp", assigned: "Chờ nhận", declined: "Từ chối", accepted: "Đã nhận", in_progress: "Đang làm", blocked: "Bị chặn", review: "Chờ nghiệm thu", done: "Hoàn thành", cancelled: "Đã huỷ" };

interface MemberRow {
  id: string; employee_code: string | null; full_name: string; display_name: string; email: string; phone_ext: string | null; avatar_url: string | null; avatar_color: string | null; title: string | null;
  department_id: string | null; branch_id: string | null; manager_id: string | null; work_location: string | null; timezone: string; work_hours: string | null; bio: string | null; skills: string[];
  contact_methods: string[]; kind: string; status: string; presence: string; presence_note: string | null; presence_updated_at: string | null; joined_at: string | null; version: number;
}

function requireDirectory(ctx: Ctx) {
  // Khách không có directory.read → 403 (đặc tả mục 14: khách không tìm danh bạ)
  ctx.require("directory.read");
}

function likePatterns(q: string): string[] {
  return fold(q).split(" ").filter(Boolean).slice(0, 8).map((w) => `%${w.replace(/[\\%_]/g, "\\$&")}%`);
}

export async function registerDirectory(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/directory", async (req, reply) => {
    const ctx = req.ctx;
    requireDirectory(ctx);
    const qp = z.object({
      q: z.string().max(100).optional(), department_id: z.string().max(80).optional(), title: z.string().max(120).optional(), status: z.enum(["online", "away", "busy", "in_meeting", "offline", "focus", "available"]).optional(),
      branch_id: z.string().max(80).optional(), sort: z.enum(["name", "-name", "department"]).default("name"), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional()
    }).parse(req.query ?? {});
    const params: unknown[] = [];
    let base = "m.kind = 'employee' AND m.status = 'active'";
    if (qp.q?.trim()) {
      params.push(likePatterns(qp.q));
      base += ` AND m.search_text LIKE ALL($${params.length}::text[])`;
    }
    if (qp.branch_id) { params.push(qp.branch_id); base += ` AND m.branch_id = $${params.length}`; }
    const rows = await ctx.q<MemberRow & { department_name: string | null }>(
      `SELECT m.*, d.name AS department_name FROM members m LEFT JOIN departments d ON d.id = m.department_id WHERE ${base} ORDER BY m.display_name LIMIT 2000`,
      params
    );
    // Bộ lọc mặt (đếm trên kết quả theo từ khoá, trước lọc phòng ban/chức danh/trạng thái)
    const deptCount = new Map<string, { id: string; name: string; count: number }>();
    const titleCount = new Map<string, number>();
    for (const r of rows) {
      if (r.department_id) deptCount.set(r.department_id, { id: r.department_id, name: r.department_name ?? "", count: (deptCount.get(r.department_id)?.count ?? 0) + 1 });
      if (r.title) titleCount.set(r.title, (titleCount.get(r.title) ?? 0) + 1);
    }
    let list = rows;
    if (qp.department_id) list = list.filter((r) => r.department_id === qp.department_id);
    if (qp.title) list = list.filter((r) => r.title === qp.title);
    if (qp.status) list = list.filter((r) => (qp.status === "available" ? ["online", "focus"].includes(r.presence) : r.presence === qp.status));
    list = [...list].sort((a, b) => {
      if (qp.sort === "department") return (a.department_name ?? "").localeCompare(b.department_name ?? "", "vi") || a.display_name.localeCompare(b.display_name, "vi");
      const c = a.display_name.localeCompare(b.display_name, "vi");
      return qp.sort === "-name" ? -c : c;
    });
    const { items, page } = pageOf(list, qp.cursor, qp.limit ?? 50, `dir:${ctx.member.id}:${JSON.stringify({ ...qp, cursor: undefined, limit: undefined })}`);
    const map = await membersLite(ctx, items.map((r) => r.id));
    return sendOk(reply, {
      items: items.map((r) => ({
        id: r.id, display_name: r.display_name, full_name: r.full_name, title: r.title, department: r.department_id ? { id: r.department_id, name: r.department_name } : null,
        presence: r.presence, presence_label: PRESENCE_LABEL[r.presence] ?? r.presence, online: map.get(r.id)?.online ?? false, avatar_color: r.avatar_color, avatar_url: r.avatar_url, kind: r.kind, status: r.status,
        email: r.contact_methods.includes("email") ? r.email : null
      })),
      total: list.length,
      facets: {
        departments: [...deptCount.values()].sort((a, b) => a.name.localeCompare(b.name, "vi")),
        titles: [...titleCount.entries()].map(([title, count]) => ({ title, count })).sort((a, b) => a.title.localeCompare(b.title, "vi")),
        statuses: Object.entries(PRESENCE_LABEL).map(([key, label]) => ({ key, label }))
      }
    }, ctx.meta({ as_of: ctx.nowIso() }), { page });
  });

  /** Sơ đồ tổ chức: quan hệ báo cáo + phòng ban. Không cấp quyền đọc chat cá nhân. */
  app.get("/api/v1/directory/org", async (req, reply) => {
    const ctx = req.ctx;
    requireDirectory(ctx);
    const rows = await ctx.q<{ id: string; manager_id: string | null; department_id: string | null }>("SELECT id, manager_id, department_id FROM members WHERE kind = 'employee' AND status = 'active' ORDER BY display_name");
    const departments = await ctx.q<{ id: string; code: string; name: string; parent_id: string | null; head_member_id: string | null; color: string | null }>("SELECT id, code, name, parent_id, head_member_id, color FROM departments ORDER BY code");
    const map = await membersLite(ctx, rows.map((r) => r.id));
    const ids = new Set(rows.map((r) => r.id));
    return sendOk(reply, {
      nodes: rows.map((r) => ({ member: lite(map, r.id), manager_id: r.manager_id && ids.has(r.manager_id) ? r.manager_id : null, department_id: r.department_id, reports: rows.filter((x) => x.manager_id === r.id).length })),
      departments,
      note: "Sơ đồ phản ánh quan hệ báo cáo, không cấp quyền đọc chat cá nhân."
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Hồ sơ nhân viên (không có dữ liệu nhạy cảm) + công việc chung mà người xem có quyền. */
  app.get("/api/v1/directory/:id", async (req, reply) => {
    const ctx = req.ctx;
    requireDirectory(ctx);
    const { id } = req.params as { id: string };
    const m = (await ctx.q<MemberRow>("SELECT * FROM members WHERE id = $1", [id]))[0];
    if (!m || m.kind !== "employee") throw new DomainError("NOT_FOUND");
    const dept = m.department_id ? (await ctx.q<{ id: string; name: string; code: string }>("SELECT id, name, code FROM departments WHERE id = $1", [m.department_id]))[0] ?? null : null;
    const branch = m.branch_id ? (await ctx.q<{ id: string; name: string; address: string | null }>("SELECT id, name, address FROM branches WHERE id = $1", [m.branch_id]))[0] ?? null : null;
    const reports = (await ctx.q<{ id: string }>("SELECT id FROM members WHERE manager_id = $1 AND status = 'active' AND kind = 'employee' ORDER BY display_name", [m.id])).map((r) => r.id);
    const params: unknown[] = [m.id];
    const vis = await taskVisibilitySql(ctx, "t", params);
    const tasks = await ctx.q<{ id: string; code: string; title: string; status: string; due_at: string | null; progress: number; project_name: string | null; assignee_member_id: string | null }>(
      `SELECT t.id, t.code, t.title, t.status, t.due_at, t.progress, t.assignee_member_id, p.name AS project_name FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
       WHERE (t.assignee_member_id = $1 OR t.reviewer_member_id = $1 OR $1 = ANY(t.collaborator_ids) OR t.created_by = $1) AND t.status NOT IN ('cancelled', 'draft') ${vis}
       ORDER BY (t.status = 'done'), t.due_at NULLS LAST LIMIT 10`,
      params
    );
    const map = await membersLite(ctx, [m.id, m.manager_id, ...reports, ...tasks.map((t) => t.assignee_member_id)]);
    const me = lite(map, m.id)!;
    const self = m.id === ctx.member.id;
    const manage = ctx.has("directory.manage");
    const methods = m.status === "active" ? m.contact_methods : [];
    return sendOk(reply, {
      id: m.id,
      employee_code: m.employee_code,
      full_name: m.full_name,
      display_name: m.display_name,
      avatar_url: m.avatar_url,
      avatar_color: m.avatar_color,
      title: m.title,
      department: dept,
      branch,
      work_location: m.work_location,
      manager: lite(map, m.manager_id),
      direct_reports: reports.map((r) => lite(map, r)).filter(Boolean),
      timezone: m.timezone,
      work_hours: m.work_hours,
      contact_methods: methods.map((k) => ({ key: k, label: CONTACT_LABEL[k] ?? k })),
      email: methods.includes("email") ? m.email : null,
      phone_ext: methods.includes("phone_ext") ? m.phone_ext : null,
      bio: m.bio,
      skills: m.skills ?? [],
      status: m.status,
      presence: m.presence,
      presence_label: m.status === "offboarded" ? "Đã nghỉ việc" : PRESENCE_LABEL[m.presence] ?? m.presence,
      presence_note: m.presence_note,
      online: me.online,
      joined_at: dateStr(m.joined_at),
      shared_tasks: tasks.map((t) => ({ id: t.id, code: t.code, title: t.title, status: t.status, status_label: TASK_STATUS[t.status] ?? t.status, due_at: iso(t.due_at), progress: t.progress, project_name: t.project_name, assignee: lite(map, t.assignee_member_id) })),
      is_self: self,
      can: { message: !self && m.status === "active" && methods.includes("chat"), call: !self && m.status === "active" && methods.includes("call"), schedule: !self && m.status === "active", edit_self: self, manage },
      version: self || manage ? Number(m.version) : null,
      note: "Danh bạ nội bộ không hiển thị lương, giấy tờ hay dữ liệu nhạy cảm."
    }, ctx.meta({ as_of: iso(m.presence_updated_at) ?? ctx.nowIso() }));
  });

  /** Sửa hồ sơ: chính mình (giới thiệu, chuyên môn, giờ làm) hoặc directory.manage (chức danh, phòng ban, quản lý trực tiếp). */
  app.patch("/api/v1/directory/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /directory/:id", async () => {
      const ctx = req.ctx;
      requireDirectory(ctx);
      const { id } = req.params as { id: string };
      const body = z.strictObject({
        bio: z.string().trim().max(600).nullable().optional(),
        skills: z.array(z.string().trim().min(1).max(40)).max(15).optional(),
        work_hours: z.string().trim().max(60).nullable().optional(),
        title: z.string().trim().min(2).max(120).optional(),
        department_id: z.string().max(80).optional(),
        manager_id: z.string().max(80).nullable().optional(),
        expected_version: z.number().int(),
        reason: z.string().trim().max(300).optional()
      }).parse(req.body ?? {});
      const m = (await ctx.q<MemberRow>("SELECT * FROM members WHERE id = $1", [id]))[0];
      if (!m || m.kind !== "employee") throw new DomainError("NOT_FOUND");
      const self = m.id === ctx.member.id;
      const manage = ctx.has("directory.manage");
      const selfFields = ["bio", "skills", "work_hours"] as const;
      const adminFields = ["title", "department_id", "manager_id"] as const;
      const touchesSelf = selfFields.some((k) => body[k] !== undefined);
      const touchesAdmin = adminFields.some((k) => body[k] !== undefined);
      if (!touchesSelf && !touchesAdmin) throw new DomainError("VALIDATION_FAILED", "Không có trường nào để cập nhật");
      if (touchesAdmin && !manage) throw new DomainError("SCOPE_DENIED", "Chỉ Nhân sự được đổi chức danh, phòng ban hoặc quản lý trực tiếp", { context: { missing_permission: "directory.manage" } });
      if (touchesSelf && !self && !manage) throw new DomainError("SCOPE_DENIED", "Bạn chỉ sửa được hồ sơ của chính mình");
      if (m.status !== "active") throw new DomainError("MEMBER_INACTIVE", "Hồ sơ đã nghỉ việc chỉ lưu lịch sử, không sửa");
      assertVersion(m.version, body.expected_version, "Hồ sơ");
      if (body.department_id !== undefined && !(await ctx.q("SELECT 1 FROM departments WHERE id = $1", [body.department_id])).length) throw new DomainError("VALIDATION_FAILED", "Phòng ban không tồn tại", { fieldErrors: { department_id: "Không hợp lệ" } });
      if (body.manager_id) {
        if (body.manager_id === m.id) throw new DomainError("VALIDATION_FAILED", "Không thể tự quản lý chính mình", { fieldErrors: { manager_id: "Không hợp lệ" } });
        const mgr = (await ctx.q<{ status: string; kind: string }>("SELECT status, kind FROM members WHERE id = $1", [body.manager_id]))[0];
        if (!mgr || mgr.kind !== "employee") throw new DomainError("VALIDATION_FAILED", "Quản lý trực tiếp không hợp lệ", { fieldErrors: { manager_id: "Không hợp lệ" } });
        if (mgr.status !== "active") throw new DomainError("MEMBER_INACTIVE", "Quản lý trực tiếp đã nghỉ việc hoặc bị khoá");
        // Chống vòng báo cáo: người được chọn không được nằm dưới hồ sơ này
        const all = await ctx.q<{ id: string; manager_id: string | null }>("SELECT id, manager_id FROM members");
        const parent = new Map(all.map((x) => [x.id, x.manager_id]));
        let cur: string | null | undefined = body.manager_id;
        for (let i = 0; cur && i < 50; i++) {
          if (cur === m.id) throw new DomainError("VALIDATION_FAILED", "Quan hệ báo cáo bị vòng lặp", { fieldErrors: { manager_id: "Tạo vòng báo cáo" } });
          cur = parent.get(cur);
        }
      }
      const next = {
        bio: body.bio !== undefined ? body.bio : m.bio,
        skills: body.skills !== undefined ? [...new Set(body.skills)] : m.skills,
        work_hours: body.work_hours !== undefined ? body.work_hours : m.work_hours,
        title: body.title ?? m.title,
        department_id: body.department_id ?? m.department_id,
        manager_id: body.manager_id !== undefined ? body.manager_id : m.manager_id
      };
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      for (const k of Object.keys(next) as (keyof typeof next)[]) if (JSON.stringify(next[k]) !== JSON.stringify((m as any)[k])) { before[k] = (m as any)[k]; after[k] = next[k]; }
      const now = ctx.nowIso();
      const version = await ctx.tx(async (q) => {
        const u = await q.query<{ version: number }>(
          "UPDATE members SET bio = $2, skills = $3, work_hours = $4, title = $5, department_id = $6, manager_id = $7, search_text = $8, updated_at = $9, version = version + 1 WHERE id = $1 AND version = $10 RETURNING version",
          [m.id, next.bio, next.skills, next.work_hours, next.title, next.department_id, next.manager_id, searchText(m.full_name, m.display_name, m.email, next.title, next.skills.join(" ")), now, body.expected_version]
        );
        if (!u.rows[0]) throw new DomainError("VERSION_CONFLICT", "Hồ sơ vừa được cập nhật ở nơi khác. Tải lại trước khi lưu.");
        await ctx.audit(q, { action: touchesAdmin ? "directory.profile_admin_update" : "directory.profile_update", object_type: "member", object_id: m.id, summary: `Cập nhật hồ sơ ${m.full_name}: ${Object.keys(after).join(", ") || "không đổi"}`, reason: body.reason ?? null, before, after });
        await ctx.outbox(q, { aggregate_type: "member", aggregate_id: m.id, aggregate_version: u.rows[0].version, type: "member.profile_updated", payload: { member_id: m.id, fields: Object.keys(after) } });
        return u.rows[0].version;
      });
      return { status: 200, body: { data: { id: m.id, version: Number(version), changed: Object.keys(after) }, meta: ctx.meta() } };
    }, { required: true })
  );
}
