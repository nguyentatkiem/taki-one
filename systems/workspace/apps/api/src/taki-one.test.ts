import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHmac, randomBytes } from "node:crypto";
import { ROLES, WORKSPACE_NAV_ADMIN, WORKSPACE_NAV_MAIN, permissionsForRoles } from "@taki/contracts";
import { createTestApp, type TestApp } from "./testkit";
import { SESSION_COOKIE } from "./context";

const SECRET = "ab".repeat(40);
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
function assertion(over: Record<string, unknown> = {}, secret = SECRET): string {
  const now = Math.floor(Date.now() / 1000);
  const p = b64({ v: 1, aud: "workspace", email: "nam@taki.demo", iat: now, exp: now + 60, jti: randomBytes(8).toString("hex"), ...over });
  return `${p}.${createHmac("sha256", secret).update(p).digest("base64url")}`;
}
const bearer = (secret = SECRET) => ({ authorization: `Bearer ${createHmac("sha256", secret).update("summary:workspace").digest("hex")}` });

describe("Cầu nối TAKI ONE", () => {
  let t: TestApp;
  beforeAll(async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    t = await createTestApp();
  });
  afterAll(async () => {
    delete process.env.TAKI_ONE_SECRET;
    await t.close();
  });
  const sso = (a: string) => t.app.inject({ method: "POST", url: "/api/taki/v1/sso", payload: { assertion: a } });

  it("summary.access (v1.3): quyền thật của nam (team_lead) và trung (director); không email thì không có access", async () => {
    const get = (email?: string) => t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { ...bearer(), ...(email ? { "x-taki-one-email": email } : {}) } });
    const a = (await get("nam@taki.demo")).json().access;
    const p = permissionsForRoles(["team_lead"]);
    expect(a.account).toBe("nam@taki.demo");
    expect(a.roles).toEqual([{ key: "team_lead", label: ROLES.team_lead.label }]);
    expect(a.can).toEqual({
      read: p.has("chat.use") || p.has("task.use") || p.has("feed.read"),
      create: p.has("task.use") || p.has("project.create") || p.has("meeting.create") || p.has("feed.post"),
      approve: p.has("approval.decide"),
      export: false,
      admin: p.has("admin.roles")
    });
    expect(a.can.read).toBe(true);
    expect(a.adminPath).toBe("/admin/members?tab=roles");
    expect(a.sensitive.length).toBeLessThanOrEqual(6);
    const d = (await get("trung@taki.demo")).json().access;
    expect(d.roles.map((x: { key: string }) => x.key)).toEqual(["director"]);
    expect(d.mfa).toBe(true);
    expect((await get()).json().access).toBeUndefined();
  });

  it("SSO hợp lệ tạo phiên, cookie gọi được /api/v1/me", async () => {
    const r = await sso(assertion());
    expect(r.statusCode).toBe(200);
    expect(r.json().data.ok).toBe(true);
    expect(r.json().data.user.email).toBe("nam@taki.demo");
    expect(r.json().data.tenant_id).toBeTruthy();
    const c = r.cookies.find((x) => x.name === SESSION_COOKIE)!;
    expect(c.path).toBe("/");
    const me = await t.app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie: `${SESSION_COOKIE}=${c.value}` } });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.current.member.email).toBe("nam@taki.demo");
    const s = await t.db.system.query<{ device_label: string }>("SELECT device_label FROM sessions ORDER BY created_at DESC LIMIT 1");
    expect(s.rows[0].device_label).toBe("TAKI ONE SSO");
  });

  it("tài khoản nhiều doanh nghiệp: tenant_id để trống", async () => {
    const r = await sso(assertion({ email: "khoa@partner.demo" }));
    expect(r.statusCode).toBe(200);
    expect(r.json().data.tenant_id).toBeNull();
  });

  it("từ chối chữ ký sai, sai aud, hết hạn, quá 120 giây, jti dùng lại, email lạ", async () => {
    expect((await sso(assertion({}, "cd".repeat(40)))).statusCode).toBe(401);
    expect((await sso(assertion({ aud: "crm" }))).statusCode).toBe(401);
    const now = Math.floor(Date.now() / 1000);
    expect((await sso(assertion({ iat: now - 200, exp: now - 100 }))).statusCode).toBe(401);
    expect((await sso(assertion({ exp: now + 500 }))).statusCode).toBe(401);
    const a = assertion();
    expect((await sso(a)).statusCode).toBe(200);
    expect((await sso(a)).statusCode).toBe(401);
    const r = await sso(assertion({ email: "khong-co@taki.demo" }));
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ error: "SSO_USER_NOT_FOUND" });
    const off = await sso(assertion({ email: "cuong@taki.demo" }));
    expect(off.statusCode).toBe(403);
  });

  it("summary: sai token 401, đúng token trả đúng schema", async () => {
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary" })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: bearer("cd".repeat(40)) })).statusCode).toBe(401);
    const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { ...bearer(), "x-taki-one-email": "nam@taki.demo" } });
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.schemaVersion).toBe("1.0");
    expect(j.moduleId).toBe("workspace");
    expect(j.tenantId).toMatch(/^ten_|^t/);
    expect(j.tenantName).toBeTruthy();
    expect(j.metrics.length).toBeGreaterThanOrEqual(4);
    expect(j.metrics.length).toBeLessThanOrEqual(8);
    const keys = j.metrics.map((m: any) => m.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const m of j.metrics) {
      expect(m.key).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(m.label.length).toBeLessThanOrEqual(120);
      expect(Number.isFinite(m.value)).toBe(true);
      expect(["VND", "count", "percent"]).toContain(m.unit);
    }
    // số thật: khớp với đếm trực tiếp
    const open = await t.db.tq(j.tenantId, "SELECT count(*)::int AS n FROM tasks WHERE status IN ('assigned','accepted','in_progress','blocked','review')");
    expect(j.metrics.find((m: any) => m.key === "open_tasks").value).toBe(open[0].n);
    expect(j.links.length).toBeGreaterThanOrEqual(3);
    for (const l of j.links) expect(l.path.startsWith("/")).toBe(true);
    expect(JSON.stringify(j)).not.toMatch(/content|message/i);
  });

  it("summary: có nav đúng cấu trúc, khớp menu web, lọc theo quyền", async () => {
    const get = async (email?: string) => (await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { ...bearer(), ...(email ? { "x-taki-one-email": email } : {}) } })).json();
    const full = (await get()).nav;
    const total = (n: any[]) => n.reduce((a, g) => a + g.items.length, 0);
    expect(Array.isArray(full)).toBe(true);
    expect(full.length).toBeGreaterThan(0);
    expect(total(full)).toBe(WORKSPACE_NAV_MAIN.length + WORKSPACE_NAV_ADMIN.length);
    expect(total(full)).toBeLessThanOrEqual(60);
    const paths: string[] = [];
    for (const g of full) {
      expect(typeof g.group).toBe("string");
      expect(g.items.length).toBeGreaterThan(0);
      for (const i of g.items) {
        expect(i.label.length).toBeGreaterThan(0);
        expect(i.label.length).toBeLessThanOrEqual(60);
        expect(i.path.startsWith("/")).toBe(true);
        paths.push(i.path);
      }
    }
    expect(new Set(paths).size).toBe(paths.length);
    expect(full[0].items.map((i: any) => i.label)).toEqual(["Chat", "Bảng tin", "Công việc", "Dự án", "Lịch", "Tài liệu", "Danh bạ", "Hiệu suất", "Phê duyệt", "Trợ lý AI"]);
    // lọc theo quyền: tài khoản thường không thấy hết nhóm Quản trị nếu thiếu quyền; luôn là tập con của menu đầy đủ
    const nam = (await get("nam@taki.demo")).nav;
    expect(total(nam)).toBeGreaterThan(0);
    expect(total(nam)).toBeLessThanOrEqual(total(full));
    for (const g of nam) for (const i of g.items) expect(paths).toContain(i.path);
  });

  it("approvals: 401 sai token, đúng schema, total khớp DB, lọc theo email, không lộ chat", async () => {
    const ap = (secret = SECRET) => ({ authorization: `Bearer ${createHmac("sha256", secret).update("approvals:workspace").digest("hex")}` });
    const url = "/api/taki/v1/approvals";
    expect((await t.app.inject({ method: "GET", url })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url, headers: ap("cd".repeat(40)) })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url, headers: bearer() })).statusCode).toBe(401);
    const r = await t.app.inject({ method: "GET", url, headers: ap() });
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.schemaVersion).toBe("1.0");
    expect(j.moduleId).toBe("workspace");
    const n = await t.db.tq(j.tenantId, "SELECT count(*)::int AS n FROM approval_requests WHERE state = 'pending'");
    expect(j.total).toBe(n[0].n);
    expect(j.items.length).toBe(Math.min(50, j.total));
    for (const i of j.items) {
      expect(typeof i.id).toBe("string");
      expect(i.title.length).toBeGreaterThan(0);
      expect(i.kind.length).toBeLessThanOrEqual(40);
      expect(["pending", "overdue"]).toContain(i.status);
      expect([null, "high", "medium", "low"]).toContain(i.priority);
      expect(i.amountVnd === null || Number.isInteger(i.amountVnd)).toBe(true);
      expect(Number.isNaN(Date.parse(i.createdAt))).toBe(false);
      expect(i.path).toBe(`/approvals?id=${i.id}`);
    }
    for (let k = 1; k < j.items.length; k++) expect(j.items[k - 1].createdAt >= j.items[k].createdAt).toBe(true);
    expect(JSON.stringify(j)).not.toMatch(/"(body|content|message)"/);
    // theo email: tập con của hàng chờ tenant, khớp đếm theo quyền xem
    const e = await t.app.inject({ method: "GET", url, headers: { ...ap(), "x-taki-one-email": "nam@taki.demo" } });
    expect(e.statusCode).toBe(200);
    const ej = e.json();
    const uid = (await t.db.system.query<{ id: string }>("SELECT id FROM users WHERE lower(email) = 'nam@taki.demo'")).rows[0].id;
    const mem = await t.db.tq(ej.tenantId, "SELECT member_id AS id FROM memberships WHERE user_id = $1", [uid]);
    const own = await t.db.tq(ej.tenantId, "SELECT count(*)::int AS n FROM approval_requests WHERE state = 'pending' AND (requester_member_id = $1 OR $1 = ANY(approver_member_ids))", [mem[0].id]);
    expect(ej.total).toBe(own[0].n);
    expect(ej.tenantId).toBeTruthy();
    const none = await t.app.inject({ method: "GET", url, headers: { ...ap(), "x-taki-one-email": "khong-co@taki.demo" } });
    expect(none.json().total).toBe(0);
  });

  it("search (v1.6): 401 sai token, 403 email lạ, việc/dự án theo đúng phạm vi người xem, không lộ mô tả", async () => {
    const tok = (scope: string) => ({ authorization: `Bearer ${createHmac("sha256", SECRET).update(`${scope}:workspace`).digest("hex")}` });
    const search = (q: string, email?: string, h = tok("search")) => t.app.inject({ method: "GET", url: `/api/taki/v1/search?q=${encodeURIComponent(q)}&limit=8`, headers: { ...h, ...(email ? { "x-taki-one-email": email } : {}) } });
    expect((await search("tet", "nam@taki.demo", bearer())).statusCode).toBe(401);
    expect((await search("tet")).statusCode).toBe(403);
    expect((await search("tet", "khong-co@taki.demo")).statusCode).toBe(403);
    expect((await search("t", "nam@taki.demo")).json().items).toEqual([]);
    // Danh sách việc mỗi người thấy, lấy qua chính trang /api/v1/tasks bằng phiên SSO của họ
    const visible = async (email: string) => {
      const r = await sso(assertion({ email }));
      const c = r.cookies.find((x) => x.name === SESSION_COOKIE)!;
      const l = await t.app.inject({ method: "GET", url: "/api/v1/tasks?view=team&status=all", headers: { cookie: `${SESSION_COOKIE}=${c.value}` } });
      return (l.json().data.groups as { items: { id: string; title: string }[] }[]).flatMap((g) => g.items);
    };
    const namTasks = await visible("nam@taki.demo");
    expect(namTasks.length).toBeGreaterThan(0);
    const row = namTasks[0];
    const word = row.title.split(/\s+/).filter((w) => w.length >= 4)[0];
    const r = await search(row.title, "nam@taki.demo");
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b).toMatchObject({ schemaVersion: "1.0", moduleId: "workspace" });
    expect(b.items.some((i: { path: string }) => i.path === `/tasks/${row.id}`)).toBe(true);
    for (const i of b.items) { expect(Object.keys(i).sort()).toEqual(["path", "subtitle", "title", "type"]); expect(i.path.startsWith("/")).toBe(true); }
    // tìm không dấu theo một từ
    expect((await search(word.normalize("NFD").replace(/[\u0300-\u036f]/g, ""), "nam@taki.demo")).json().items.length).toBeGreaterThan(0);
    // mọi việc trả cho trung đều nằm trong danh sách trung được xem
    const trungIds = new Set((await visible("trung@taki.demo")).map((x) => `/tasks/${x.id}`));
    const tr = (await search(row.title, "trung@taki.demo")).json().items.filter((i: { type: string }) => i.type === "Công việc");
    for (const i of tr) expect(trungIds.has(i.path)).toBe(true);
  });

  it("actions/task (v1.8): tạo đúng người, idempotent theo khoá, không hạn thì nháp, kiểm quyền", async () => {
    const h = (key: string, email = "nam@taki.demo", scope = "actions") => ({ authorization: `Bearer ${createHmac("sha256", SECRET).update(`${scope}:workspace`).digest("hex")}`, "x-taki-one-email": email, "idempotency-key": key });
    const post = (headers: Record<string, string>, payload: unknown) => t.app.inject({ method: "POST", url: "/api/taki/v1/actions/task", headers, payload: payload as any });
    expect((await post(h("k1", "nam@taki.demo", "summary"), { title: "Việc thử" })).statusCode).toBe(401);
    expect((await post(h("k1", "khong-co@taki.demo"), { title: "Việc thử" })).statusCode).toBe(403);
    expect((await post({ ...h("k1"), "idempotency-key": "" }, { title: "Việc thử" })).statusCode).toBe(400);
    const body = { title: "Gọi lại khách Đại Việt về công nợ", description: "Soạn bởi trợ lý", dueDate: "2030-01-15", source: "TAKI ONE · Trợ lý" };
    const a = await post(h("k-a"), body);
    expect(a.statusCode).toBe(200);
    const ja = a.json();
    expect(ja).toMatchObject({ ok: true, status: "assigned" });
    expect(ja.path).toBe(`/tasks/${ja.id}`);
    const again = await post(h("k-a"), body);
    expect(again.json().id).toBe(ja.id);
    const tn = (await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { ...bearer(), "x-taki-one-email": "nam@taki.demo" } })).json().tenantId as string;
    const db = (await t.db.tq<{ title: string; status: string; tags: string[]; description: string; assignee_email: string; due_at: Date }>(tn,
      "SELECT t.title, t.status, t.tags, t.description, m.email AS assignee_email, t.due_at FROM tasks t JOIN members m ON m.id = t.assignee_member_id WHERE t.id = $1", [ja.id]))[0];
    expect(db).toMatchObject({ title: body.title, status: "accepted", assignee_email: "nam@taki.demo" });
    expect(db.tags).toContain("TAKI ONE");
    expect(db.description).toContain("Nguồn: TAKI ONE · Trợ lý");
    expect(new Date(db.due_at).toISOString()).toBe("2030-01-15T11:00:00.000Z");
    const n = (await t.db.tq<{ n: string }>(tn, "SELECT count(*)::text AS n FROM tasks WHERE title = $1", [body.title]))[0].n;
    expect(n).toBe("1");
    const d = await post(h("k-b"), { title: "Chuẩn bị tài liệu buổi đào tạo AI" });
    expect(d.json()).toMatchObject({ ok: true, status: "draft" });
    // phiên ngắn đã bị thu hồi
    const open = (await t.db.system.query<{ n: string }>("SELECT count(*)::text AS n FROM sessions WHERE device_label = 'TAKI ONE · Trợ lý' AND revoked_at IS NULL")).rows[0].n;
    expect(open).toBe("0");
    expect((await post(h("k-c"), { title: "ab" })).statusCode).toBe(422);
  });

  it("không có TAKI_ONE_SECRET (hoặc quá ngắn) thì 404", async () => {
    const saved = process.env.TAKI_ONE_SECRET;
    try {
      delete process.env.TAKI_ONE_SECRET;
      expect((await sso(assertion())).statusCode).toBe(404);
      expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: bearer() })).statusCode).toBe(404);
      expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/approvals" })).statusCode).toBe(404);
      process.env.TAKI_ONE_SECRET = "ngan";
      expect((await sso(assertion())).statusCode).toBe(404);
    } finally {
      process.env.TAKI_ONE_SECRET = saved;
    }
  });
});
