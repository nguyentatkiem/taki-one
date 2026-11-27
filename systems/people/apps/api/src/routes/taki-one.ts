/**
 * Cầu nối TAKI ONE (hợp đồng docs/BRIDGE_CONTRACT.md v1): SSO một lần + số liệu tóm tắt + yêu cầu chờ duyệt (v1.2).
 * Chỉ bật khi có TAKI_ONE_SECRET (>= 32 ký tự); không có thì mọi route /api/taki/v1/* trả 404.
 * SSO tạo phiên bằng đúng hàm của đăng nhập demo (issueSession), bỏ bước email-demo; summary chỉ đọc, chỉ tổng hợp, không lương từng người.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { NAV_GROUPS, permissionsForRoles, ROLES, type Permission } from "@taki/contracts";
import { localParts } from "@taki/domain";
import type { ServerDeps } from "../server";
import { buildCtx } from "../context";
import { authHelpers } from "./auth";
import { visiblePendingApprovals } from "./modules/g2-approvals";
import { kindMeta } from "./modules/g2-common";
import { employeeDirectory } from "../lib/scope";
import { loadUnits } from "./modules/g1-shared";

/**
 * Mục 6 hợp đồng (v1.3): quyền thật của tài khoản SSO, suy từ permissionsForRoles (cùng nguồn với kiểm quyền API).
 * Ánh xạ: read = employee.read | overview.read | performance.read; create = employee.edit | contract.manage | roster.manage | onboarding.manage;
 * approve = approval.decide | leave.approve | overtime.approve | payroll.approve | comp.approve | org.approve;
 * export = report.export | payroll.export | pii.export; admin = access.manage.
 */
export function accessOf(account: string, roles: string[], perms: Set<Permission>, mfa: boolean) {
  const any = (...ps: Permission[]) => ps.some((p) => perms.has(p));
  const sensitive: string[] = [];
  if (perms.has("pii.read")) sensitive.push("Thông tin cá nhân nhân viên");
  if (any("payroll.read", "comp.read")) sensitive.push("Lương và đãi ngộ");
  if (perms.has("bank.read")) sensitive.push("Tài khoản ngân hàng nhân viên");
  if (perms.has("time.read")) sensitive.push("Chấm công");
  if (perms.has("performance.read")) sensitive.push("Đánh giá hiệu suất");
  if (perms.has("audit.read")) sensitive.push("Nhật ký kiểm toán");
  return {
    account,
    roles: [...new Set(roles)].map((key) => ({ key, label: ROLES[key]?.label ?? key })),
    can: {
      read: any("employee.read", "overview.read", "performance.read"),
      create: any("employee.edit", "contract.manage", "roster.manage", "onboarding.manage"),
      approve: any("approval.decide", "leave.approve", "overtime.approve", "payroll.approve", "comp.approve", "org.approve"),
      export: any("report.export", "payroll.export", "pii.export"),
      admin: perms.has("access.manage")
    },
    mfa,
    sensitive: sensitive.slice(0, 6),
    adminPath: "/settings?tab=roles"
  };
}

const MODULE_ID = "people";
/** Bỏ dấu tiếng Việt + thường hoá để so khớp. */
function fold(v: string): string {
  return v.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "d").toLowerCase();
}
const MODULE_LINKS = [
  { label: "Tổng quan", path: "/overview" },
  { label: "Hồ sơ nhân sự", path: "/employees" },
  { label: "Chấm công", path: "/attendance" },
  { label: "Bảng công", path: "/timesheets" },
  { label: "Nghỉ phép", path: "/leave" },
  { label: "Phê duyệt", path: "/approvals" },
  { label: "Kỳ lương", path: "/payroll/runs" },
  { label: "Đánh giá hiệu suất", path: "/performance/reviews" }
];

/** Menu trái đầy đủ cho vỏ: cùng nguồn NAV_GROUPS với web (packages/contracts/src/nav.ts). perms undefined = không lọc quyền. */
export function buildNav(perms?: ReadonlySet<string>) {
  return NAV_GROUPS
    .map((g) => ({
      group: g.label,
      items: g.items.filter((i) => !perms || !i.perms || i.perms.some((p) => perms.has(p))).map((i) => ({ label: i.label, path: i.href }))
    }))
    .filter((g) => g.items.length);
}

function secretOf(): string | null {
  const s = process.env.TAKI_ONE_SECRET?.trim();
  return s && s.length >= 32 ? s : null;
}

function eq(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

const usedJti = new Map<string, number>();
const hits = new Map<string, { n: number; reset: number }>();

function limited(ip: string, nowMs: number): boolean {
  const h = hits.get(ip);
  if (!h || h.reset <= nowMs) {
    hits.set(ip, { n: 1, reset: nowMs + 60_000 });
    return false;
  }
  h.n++;
  return h.n > 30;
}

interface Payload { v: number; aud: string; email: string; iat: number; exp: number; jti: string }

function verifyAssertion(raw: unknown, secret: string, nowSec: number): Payload | null {
  if (typeof raw !== "string") return null;
  const parts = raw.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [p, s] = parts;
  const expected = createHmac("sha256", secret).update(p).digest("base64url");
  if (!eq(s, expected)) return null;
  let d: Payload;
  try { d = JSON.parse(Buffer.from(p, "base64url").toString("utf8")); } catch { return null; }
  if (!d || d.v !== 1 || d.aud !== MODULE_ID) return null;
  if (typeof d.email !== "string" || !d.email || typeof d.jti !== "string" || !d.jti) return null;
  if (!Number.isFinite(d.iat) || !Number.isFinite(d.exp) || d.exp <= nowSec || d.exp - d.iat > 120) return null;
  return d;
}

export async function register(app: FastifyInstance, deps: ServerDeps) {
  const { db, clock } = deps;
  const { workspacesOf, issueSession, membership, entitiesOf } = authHelpers(deps);
  const notFound = (reply: { status(n: number): { send(b: unknown): unknown } }) => reply.status(404).send({ error: "NOT_FOUND" });

  app.post("/api/taki/v1/sso", async (req, reply) => {
    const secret = secretOf();
    if (!secret) return notFound(reply);
    // Hạn chứng nhận tính theo giờ thật của máy (clock demo bị neo ngày, không dùng cho chữ ký của vỏ).
    const nowMs = Date.now();
    if (limited(req.ip, nowMs)) return reply.status(429).send({ error: "RATE_LIMITED" });
    const nowSec = Math.floor(nowMs / 1000);
    for (const [k, exp] of usedJti) if (exp <= nowSec) usedJti.delete(k);
    const body = (req.body ?? {}) as { assertion?: unknown };
    const d = verifyAssertion(body.assertion, secret, nowSec);
    if (!d) return reply.status(401).send({ error: "SSO_INVALID" });
    if (usedJti.has(d.jti)) return reply.status(401).send({ error: "SSO_INVALID" });
    usedJti.set(d.jti, d.exp);
    const user = (await db.system.query<{ id: string; name: string; email: string; status: string; is_service: boolean }>("SELECT id, name, email, status, is_service FROM users WHERE lower(email) = lower($1)", [d.email])).rows[0];
    const ws = user && user.status === "active" && !user.is_service ? await workspacesOf(user.id) : [];
    if (!user || !ws.length) return reply.status(403).send({ error: "SSO_USER_NOT_FOUND" });
    const { tenantId } = await issueSession(req, reply, user, ws, "Đăng nhập qua TAKI ONE SSO");
    return { data: { ok: true, user: { email: user.email, name: user.name }, tenant_id: tenantId } };
  });

  type T = { id: string; name: string; timezone: string };
  async function pickTenant(email: string | undefined): Promise<T | null> {
    const all = (await db.system.query<T>("SELECT id, name, timezone FROM tenants WHERE status = 'active' ORDER BY id")).rows;
    if (email) {
      const u = (await db.system.query<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1) AND status = 'active' AND NOT is_service", [email])).rows[0];
      if (u) {
        const ws = (await workspacesOf(u.id)).map((w) => w.tenant_id).sort();
        const hit = all.find((t) => t.id === ws[0]);
        if (hit) return hit;
      }
    }
    // Không có email hợp lệ: doanh nghiệp đang hoạt động có nhiều hồ sơ nhân sự nhất (ổn định, tránh chọn không gian kiểm thử rỗng).
    let best: T | null = null;
    let bestN = -1;
    for (const t of all) {
      const c = Number((await db.tq<{ v: string }>(t.id, "SELECT count(*)::text AS v FROM employments"))[0]?.v ?? 0);
      if (c > bestN) { best = t; bestN = c; }
    }
    return best;
  }

  app.get("/api/taki/v1/summary", async (req: FastifyRequest, reply) => {
    const secret = secretOf();
    if (!secret) return notFound(reply);
    const auth = String(req.headers.authorization ?? "");
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const want = createHmac("sha256", secret).update(`summary:${MODULE_ID}`).digest("hex");
    if (!token || !eq(token, want)) return reply.status(401).send({ error: "UNAUTHORIZED" });
    const emailHdr = req.headers["x-taki-one-email"];
    const tenant = await pickTenant(typeof emailHdr === "string" && emailHdr.trim() ? emailHdr.trim() : undefined);
    if (!tenant) return reply.status(404).send({ error: "NO_TENANT" });
    // Lọc menu theo quyền của tài khoản trong X-Taki-One-Email (cùng logic quyền với web); không xác định được thì trả đầy đủ.
    let perms: Set<string> | undefined;
    let access: ReturnType<typeof accessOf> | undefined;
    if (typeof emailHdr === "string" && emailHdr.trim()) {
      const u = (await db.system.query<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1) AND status = 'active' AND NOT is_service", [emailHdr.trim()])).rows[0];
      const m = u ? await membership(tenant.id, u.id) : null;
      if (m && m.status === "active") {
        perms = permissionsForRoles(m.roles);
        const info = (await db.system.query<{ email: string; mfa_enabled: boolean }>("SELECT email, mfa_enabled FROM users WHERE id = $1", [u!.id])).rows[0];
        access = accessOf(info?.email ?? emailHdr.trim(), m.roles, perms as Set<Permission>, Boolean(info?.mfa_enabled));
      }
    }
    const today = localParts(clock.now(), tenant.timezone).date;
    const n = async (sql: string, params: unknown[] = []) => Number((await db.tq<{ v: string }>(tenant.id, sql, params))[0]?.v ?? 0);
    const [active, late, openExc, leave, ot, approvals, openRuns] = await Promise.all([
      n("SELECT count(*)::text AS v FROM employments WHERE status = 'active'"),
      n("SELECT count(DISTINCT employment_id)::text AS v FROM timesheet_days WHERE business_date = $1 AND late_minutes > 0", [today]),
      n("SELECT count(*)::text AS v FROM time_exceptions WHERE status = 'open'"),
      n("SELECT count(*)::text AS v FROM leave_requests WHERE status = 'submitted'"),
      n("SELECT count(*)::text AS v FROM overtime_requests WHERE status IN ('submitted','escalated')"),
      n("SELECT count(*)::text AS v FROM approval_requests WHERE state = 'pending'"),
      n("SELECT count(*)::text AS v FROM payroll_runs WHERE status IN ('draft','calculating','calculated','checked','approved')")
    ]);
    const gross = await n("SELECT round(COALESCE((totals->>'gross')::numeric, 0))::text AS v FROM payroll_runs WHERE status NOT IN ('cancelled','failed') AND totals IS NOT NULL ORDER BY period DESC, version DESC, created_at DESC LIMIT 1");
    const metrics = [
      { key: "active_employees", label: "Nhân sự đang làm việc", value: active, unit: "count" },
      { key: "late_today", label: "Người đi muộn hôm nay", value: late, unit: "count" },
      { key: "open_time_exceptions", label: "Bất thường chấm công chưa xử lý", value: openExc, unit: "count" },
      { key: "pending_leave_requests", label: "Đơn nghỉ phép chờ duyệt", value: leave, unit: "count" },
      { key: "pending_overtime_requests", label: "Đơn tăng ca chờ duyệt", value: ot, unit: "count" },
      { key: "pending_approvals", label: "Yêu cầu phê duyệt đang chờ", value: approvals, unit: "count" },
      { key: "open_payroll_runs", label: "Kỳ lương đang mở (chưa khoá)", value: openRuns, unit: "count" },
      { key: "latest_payroll_gross", label: "Tổng quỹ lương gộp kỳ gần nhất (VND)", value: gross, unit: "VND" }
    ];
    return { schemaVersion: "1.0", moduleId: MODULE_ID, tenantId: tenant.id, tenantName: tenant.name, updatedAt: clock.nowIso(), metrics, links: MODULE_LINKS, nav: buildNav(perms), ...(access ? { access } : {}) };
  });

  /** Yêu cầu chờ duyệt (BRIDGE_CONTRACT mục 5). Chỉ đọc; duyệt/từ chối làm trong app (trang /approvals). */
  app.get("/api/taki/v1/approvals", async (req: FastifyRequest, reply) => {
    const secret = secretOf();
    if (!secret) return notFound(reply);
    const auth = String(req.headers.authorization ?? "");
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const want = createHmac("sha256", secret).update(`approvals:${MODULE_ID}`).digest("hex");
    if (!token || !eq(token, want)) return reply.status(401).send({ error: "UNAUTHORIZED" });
    const emailHdr = req.headers["x-taki-one-email"];
    const email = typeof emailHdr === "string" && emailHdr.trim() ? emailHdr.trim() : undefined;
    const tenant = await pickTenant(email);
    if (!tenant) return reply.status(404).send({ error: "NO_TENANT" });

    type Row = { id: string; kind: string; subject_type: string; subject_id: string; title: string; requested_by: string | null; assignee_id: string | null; due_at: string | Date | null; created_at: string | Date };
    let rows: Row[] = [];
    let showTotals = true; // tổng kỳ lương (không phải lương cá nhân) chỉ hiện khi vai trò được thấy tổng hợp lương
    if (!email) {
      rows = await db.tq<Row>(tenant.id, "SELECT id, kind, subject_type, subject_id, title, requested_by, due_at, created_at FROM approval_requests WHERE state = 'pending'");
    } else {
      const u = (await db.system.query<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1) AND status = 'active' AND NOT is_service", [email])).rows[0];
      const m = u ? await membership(tenant.id, u.id) : null;
      if (u && m && m.status === "active") {
        const seen = new Map<string, Row>();
        for (const e of await entitiesOf(tenant.id, m)) {
          const session = { id: "taki-one-bridge", user_id: u.id, tenant_id: tenant.id, legal_entity_id: e.id, mfa_verified_at: null, last_seen_at: null };
          let ctx;
          try { ctx = await buildCtx({ id: "taki-one" } as unknown as FastifyRequest, deps, session); } catch { continue; }
          showTotals = showTotals && (ctx.has("payroll.read") || ctx.has("overview.payroll_aggregate"));
          for (const a of await visiblePendingApprovals(ctx)) seen.set(a.id, a as unknown as Row);
        }
        rows = [...seen.values()];
      }
    }
    const ms = (v: string | Date | null) => (v ? new Date(v).getTime() : NaN);
    rows.sort((a, b) => ms(b.created_at) - ms(a.created_at) || a.id.localeCompare(b.id));
    const total = rows.length;
    const top = rows.slice(0, 50);

    // Tên người tạo (bảng users là bảng hệ thống, chỉ lấy tên hiển thị)
    const uids = [...new Set(top.map((r) => r.requested_by).filter((x): x is string => Boolean(x) && !String(x).startsWith("emp:") && x !== "system"))];
    const names = new Map<string, string>(uids.length ? (await db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [uids])).rows.map((x) => [x.id, x.name]) : []);
    // Người tạo là nhân viên tự gửi (requested_by = "emp:<mã hồ sơ>"): lấy họ tên từ hồ sơ
    const eids = [...new Set(top.map((r) => r.requested_by).filter((x): x is string => typeof x === "string" && x.startsWith("emp:")).map((x) => x.slice(4)))];
    if (eids.length) for (const e of await db.tq<{ id: string; full_name: string }>(tenant.id, "SELECT em.id, p.full_name FROM employments em JOIN persons p ON p.id = em.person_id WHERE em.id = ANY($1)", [eids])) names.set(`emp:${e.id}`, e.full_name);
    // Số tiền: chỉ tổng kỳ của bảng lương (gross); mọi loại khác, đặc biệt lương/thưởng từng người, là null
    const runIds = top.filter((r) => r.subject_type === "payroll_run").map((r) => r.subject_id);
    const gross = new Map<string, number>();
    if (runIds.length && showTotals) {
      for (const r of await db.tq<{ id: string; v: string | null }>(tenant.id, "SELECT id, round((totals->>'gross')::numeric)::text AS v FROM payroll_runs WHERE id = ANY($1) AND totals IS NOT NULL", [runIds])) {
        if (r.v !== null && Number.isFinite(Number(r.v))) gross.set(r.id, Number(r.v));
      }
    }
    const realNow = Date.now(); // đồng hồ demo neo ngày giả; quá hạn tính theo giờ thật
    const items = top.map((r) => {
      const due = ms(r.due_at);
      const overdue = Number.isFinite(due) && due < realNow;
      const requester = r.requested_by ? names.get(r.requested_by) ?? null : null;
      const priority: "high" | "medium" | "low" | null = !Number.isFinite(due) ? null : overdue ? "high" : due - realNow < 2 * 86_400_000 ? "medium" : "low";
      return {
        id: r.id,
        title: r.title.slice(0, 200),
        kind: kindMeta(r.kind).label.slice(0, 40),
        amountVnd: gross.get(r.subject_id) ?? null,
        status: overdue ? "overdue" : "pending",
        priority,
        requester,
        createdAt: new Date(r.created_at).toISOString(),
        dueAt: Number.isFinite(due) ? new Date(due).toISOString() : null,
        path: "/approvals"
      };
    });
    return { schemaVersion: "1.0", moduleId: MODULE_ID, tenantId: tenant.id, total, items };
  });

  /**
   * Tìm kiếm xuyên hệ (BRIDGE_CONTRACT mục 9): nhân viên và đơn vị trong phạm vi được giao của người xem.
   * Không trả lương, định danh, điện thoại, email cá nhân. Dùng đúng employeeDirectory/loadUnits + scope như trang /employees, /organization.
   */
  app.get("/api/taki/v1/search", async (req: FastifyRequest, reply) => {
    const secret = secretOf();
    if (!secret) return notFound(reply);
    const auth = String(req.headers.authorization ?? "");
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const want = createHmac("sha256", secret).update(`search:${MODULE_ID}`).digest("hex");
    if (!token || !eq(token, want)) return reply.status(401).send({ error: "UNAUTHORIZED" });
    const emailHdr = req.headers["x-taki-one-email"];
    const email = typeof emailHdr === "string" && emailHdr.trim() ? emailHdr.trim() : "";
    const u = email ? (await db.system.query<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1) AND status = 'active' AND NOT is_service", [email])).rows[0] : undefined;
    const tenant = u ? await pickTenant(email) : null;
    const m = u && tenant ? await membership(tenant.id, u.id) : null;
    if (!u || !tenant || !m || m.status !== "active") return reply.status(403).send({ error: "FORBIDDEN" });
    const q = String((req.query as { q?: unknown })?.q ?? "").trim().slice(0, 100);
    const limit = Math.min(20, Math.max(1, Number((req.query as { limit?: unknown })?.limit) || 8));
    if (fold(q).length < 2) return { schemaVersion: "1.0", moduleId: MODULE_ID, items: [] };
    const needle = fold(q);
    type Item = { type: string; title: string; subtitle: string; path: string; score: number };
    const out: Item[] = [];
    const seen = new Set<string>();
    for (const e of await entitiesOf(tenant.id, m)) {
      const session = { id: "taki-one-bridge", user_id: u.id, tenant_id: tenant.id, legal_entity_id: e.id, mfa_verified_at: null, last_seen_at: null };
      let ctx;
      try { ctx = await buildCtx({ id: "taki-one" } as unknown as FastifyRequest, deps, session); } catch { continue; }
      if (ctx.has("employee.read")) {
        for (const x of await employeeDirectory(ctx, { includeEnded: false })) {
          const title = fold(x.full_name), code = fold(x.employee_code);
          const hay = `${code} ${title} ${fold(x.position_title ?? "")} ${fold(x.unit_name ?? "")}`;
          if (!hay.includes(needle) || seen.has(`e:${x.employment_id}`)) continue;
          seen.add(`e:${x.employment_id}`);
          const score = code === needle ? 0 : title.startsWith(needle) || code.startsWith(needle) ? 1 : title.includes(needle) ? 2 : 3;
          out.push({ type: "Nhân viên", title: x.full_name, subtitle: [x.employee_code, x.position_title, x.unit_name].filter(Boolean).join(" · "), path: `/employees/${x.employment_id}`, score });
        }
      }
      if (ctx.has("org.read") && ctx.scope.mode !== "self") {
        const visible = ctx.scope.mode === "units" ? new Set(ctx.scope.unit_ids ?? []) : null;
        for (const un of await loadUnits(ctx, e.id, ctx.today())) {
          if (visible && !visible.has(un.id)) continue;
          const hay = `${fold(un.code)} ${fold(un.name)}`;
          if (!hay.includes(needle) || seen.has(`u:${un.id}`)) continue;
          seen.add(`u:${un.id}`);
          out.push({ type: "Đơn vị", title: un.name, subtitle: `${un.code} · ${e.name ?? "Pháp nhân"}`, path: "/organization", score: fold(un.name).startsWith(needle) ? 1 : 2 });
        }
      }
    }
    out.sort((a, b) => a.score - b.score || a.title.localeCompare(b.title, "vi"));
    return { schemaVersion: "1.0", moduleId: MODULE_ID, items: out.slice(0, limit).map(({ score: _s, ...i }) => i) };
  });
}
