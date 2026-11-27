/** Cầu nối TAKI ONE: SSO + summary (docs/BRIDGE_CONTRACT.md). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHmac, randomBytes } from "node:crypto";
import { createTestApp, type TestApp } from "./testkit";
import { SESSION_COOKIE } from "./context";
import { NAV_ENTRIES, NAV_GROUP_LABEL, buildTakiOneNav } from "@taki/contracts";

const SECRET = "a".repeat(64);
let t: TestApp;
beforeAll(async () => {
  process.env.TAKI_ONE_SECRET = SECRET;
  t = await createTestApp();
});
afterAll(async () => {
  delete process.env.TAKI_ONE_SECRET;
  await t.close();
});

function assertion(over: Record<string, unknown> = {}, key = SECRET): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = { v: 1, aud: "knowledge", email: "lananh@taki.demo", iat: now, exp: now + 60, jti: randomBytes(8).toString("hex"), ...over };
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${p}.${createHmac("sha256", key).update(p).digest("base64url")}`;
}
const sso = (a: string) => t.app.inject({ method: "POST", url: "/api/taki/v1/sso", payload: { assertion: a } });
const bearer = (key = SECRET) => `Bearer ${createHmac("sha256", key).update("summary:knowledge").digest("hex")}`;

describe("TAKI ONE SSO", () => {
  it("hợp lệ: tạo phiên, cookie gọi được /api/v1/me", async () => {
    const r = await sso(assertion());
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.ok).toBe(true);
    expect(d.user.email).toBe("lananh@taki.demo");
    expect(d.tenant_id).toBeTruthy();
    const c = r.cookies.find((x) => x.name === SESSION_COOKIE)!;
    expect(c).toBeTruthy();
    const me = await t.app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie: `${SESSION_COOKIE}=${c.value}` } });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.user.email).toBe("lananh@taki.demo");
    expect(me.json().data.current.tenant.id).toBe(d.tenant_id);
  });
  it("tài khoản bật MFA vẫn vào được (bỏ bước MFA)", async () => {
    const r = await sso(assertion({ email: "TRUNG@taki.demo" }));
    expect(r.statusCode).toBe(200);
  });
  it("chữ ký sai, sai aud, hết hạn, thời hạn quá dài, jti dùng lại, email không tồn tại bị từ chối", async () => {
    expect((await sso(assertion({}, "b".repeat(64)))).statusCode).toBe(401);
    expect((await sso(assertion({ aud: "crm" }))).statusCode).toBe(401);
    const now = Math.floor(Date.now() / 1000);
    expect((await sso(assertion({ iat: now - 200, exp: now - 100 }))).statusCode).toBe(401);
    expect((await sso(assertion({ exp: now + 500 }))).statusCode).toBe(401);
    const a = assertion();
    expect((await sso(a)).statusCode).toBe(200);
    expect((await sso(a)).statusCode).toBe(401);
    const nf = await sso(assertion({ email: "khong-co@taki.demo" }));
    expect(nf.statusCode).toBe(403);
    expect(nf.json()).toEqual({ error: "SSO_USER_NOT_FOUND" });
    expect((await t.app.inject({ method: "POST", url: "/api/taki/v1/sso", payload: {} })).statusCode).toBe(401);
  });
});

describe("TAKI ONE summary", () => {
  it("sai token 401, không token 401", async () => {
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer("c".repeat(64)) } })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary" })).statusCode).toBe(401);
  });
  it("đúng token: đúng schema, số THẬT khớp database", async () => {
    const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": "lananh@taki.demo" } });
    expect(r.statusCode).toBe(200);
    const s = r.json();
    expect(s.schemaVersion).toBe("1.0");
    expect(s.moduleId).toBe("knowledge");
    expect(s.tenantId).toBe("tn_taki");
    expect(typeof s.tenantName).toBe("string");
    expect(Number.isNaN(Date.parse(s.updatedAt))).toBe(false);
    expect(s.metrics.length).toBeGreaterThanOrEqual(4);
    expect(s.metrics.length).toBeLessThanOrEqual(8);
    expect(new Set(s.metrics.map((m: any) => m.key)).size).toBe(s.metrics.length);
    for (const m of s.metrics) {
      expect(m.key).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(m.label.length).toBeLessThanOrEqual(120);
      expect(Number.isFinite(m.value)).toBe(true);
      expect(["VND", "count", "percent"]).toContain(m.unit);
    }
    expect(s.links.length).toBeGreaterThanOrEqual(3);
    for (const l of s.links) expect(l.path.startsWith("/")).toBe(true);
    const by = Object.fromEntries(s.metrics.map((m: any) => [m.key, m.value]));
    const sops = (await t.db.tq<{ n: number }>("tn_taki", "SELECT count(*)::int AS n FROM sop_definitions WHERE state = 'current'"))[0].n;
    expect(by.active_sops).toBe(sops);
    expect(by.published_documents).toBeGreaterThan(0);
    expect(by.pending_review_versions).toBe(2);
  });
  it("email Beta chọn doanh nghiệp Beta", async () => {
    const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": "thanh@beta.demo" } });
    expect(r.json().tenantId).toBe("tn_beta");
  });
});

describe("TAKI ONE summary: trường nav (chế độ nhúng)", () => {
  const get = (email: string) => t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": email } });
  it("có nav đúng cấu trúc, path bắt đầu bằng /, tối đa 60 mục, nhãn ≤ 60 ký tự", async () => {
    const nav = (await get("lananh@taki.demo")).json().nav as { group: string; items: { label: string; path: string }[] }[];
    expect(Array.isArray(nav)).toBe(true);
    expect(nav.length).toBeGreaterThan(0);
    let count = 0;
    for (const g of nav) {
      expect(typeof g.group).toBe("string");
      expect(g.items.length).toBeGreaterThan(0);
      for (const i of g.items) {
        count++;
        expect(i.path.startsWith("/")).toBe(true);
        expect(i.label.length).toBeGreaterThan(0);
        expect(i.label.length).toBeLessThanOrEqual(60);
      }
    }
    expect(count).toBeLessThanOrEqual(60);
  });
  it("khớp nguồn menu dùng chung với web (cùng thứ tự, nhãn, đường dẫn); không email thì đầy đủ", async () => {
    const full = buildTakiOneNav();
    expect(full[0].group).toBe(NAV_GROUP_LABEL);
    expect(full[0].items).toEqual(NAV_ENTRIES.map((e) => ({ label: e.label, path: e.href })));
    const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer() } });
    expect(r.json().nav).toEqual(full);
  });
  it("lọc theo quyền: tài khoản có quyền thấy tập con của menu đầy đủ, theo đúng thứ tự", async () => {
    const full = NAV_ENTRIES.map((e) => e.href);
    const got = ((await get("lananh@taki.demo")).json().nav[0].items as { path: string }[]).map((i) => i.path);
    expect(got.length).toBeGreaterThan(0);
    expect(got.every((p) => full.includes(p))).toBe(true);
    expect(got).toEqual(full.filter((p) => got.includes(p)));
  });
});

describe("TAKI ONE approvals (v1.2)", () => {
  const abearer = (key = SECRET) => `Bearer ${createHmac("sha256", key).update("approvals:knowledge").digest("hex")}`;
  const get = (email?: string, auth: string | null = abearer()) => t.app.inject({ method: "GET", url: "/api/taki/v1/approvals", headers: { ...(auth ? { authorization: auth } : {}), ...(email ? { "x-taki-one-email": email } : {}) } });
  const check = (b: any, tenant?: string) => {
    expect(b.schemaVersion).toBe("1.0");
    expect(b.moduleId).toBe("knowledge");
    if (tenant) expect(b.tenantId).toBe(tenant);
    expect(b.total).toBeGreaterThanOrEqual(b.items.length);
    expect(b.items.length).toBeLessThanOrEqual(50);
    for (const i of b.items) {
      expect(typeof i.id).toBe("string");
      expect(i.title.length).toBeGreaterThan(0);
      expect(i.kind.length).toBeLessThanOrEqual(40);
      expect(i.amountVnd === null || Number.isInteger(i.amountVnd)).toBe(true);
      expect(["pending", "overdue"]).toContain(i.status);
      expect(["high", "medium", "low", null]).toContain(i.priority);
      expect(i.requester === null || typeof i.requester === "string").toBe(true);
      expect(Number.isNaN(Date.parse(i.createdAt))).toBe(false);
      expect(i.dueAt === null || !Number.isNaN(Date.parse(i.dueAt))).toBe(true);
      expect(i.path.startsWith("/")).toBe(true);
    }
    const times = b.items.map((i: any) => Date.parse(i.createdAt));
    expect(times).toEqual([...times].sort((x: number, y: number) => y - x));
  };
  it("sai token 401, không token 401", async () => {
    expect((await get(undefined, abearer("c".repeat(64)))).statusCode).toBe(401);
    expect((await get(undefined, null)).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/approvals", headers: { authorization: `Bearer ${createHmac("sha256", SECRET).update("summary:knowledge").digest("hex")}` } })).statusCode).toBe(401);
  });
  const countOf = async (tenant: string) => {
    const a = (await t.db.tq<{ n: number }>(tenant, "SELECT count(*)::int AS n FROM approvals a WHERE state = 'pending' AND NOT (version_id IS NOT NULL AND EXISTS (SELECT 1 FROM document_versions v WHERE v.id = a.version_id AND v.content_hash <> a.content_hash))"))[0].n;
    const d = (await t.db.tq<{ n: number }>(tenant, "SELECT count(*)::int AS n FROM dna_statements WHERE status = 'pending_verification'"))[0].n;
    return a + d;
  };
  it("không email: hàng chờ cả tenant (doanh nghiệp hoạt động đầu tiên), đúng schema, total khớp đếm DB", async () => {
    const r = await get();
    expect(r.statusCode).toBe(200);
    const b = r.json();
    check(b);
    expect(b.total).toBe(await countOf(b.tenantId));
  });
  it("có email: lọc theo quyền, tập con của hàng chờ tenant, path trỏ trang thật", async () => {
    const tenantTotal = await countOf("tn_taki");
    expect(tenantTotal).toBeGreaterThan(0);
    const ids = new Set((await t.db.tq<{ id: string }>("tn_taki", "SELECT id FROM approvals WHERE state = 'pending' UNION SELECT id FROM dna_statements WHERE status = 'pending_verification'")).map((r) => r.id));
    for (const email of ["lananh@taki.demo", "trung@taki.demo", "hung@taki.demo", "thao@taki.demo"]) {
      const r = await get(email);
      expect(r.statusCode).toBe(200);
      const b = r.json();
      check(b, "tn_taki");
      for (const i of b.items) { expect(ids.has(i.id)).toBe(true); expect(i.path === `/approvals?open=${i.id}` || i.path === `/dna/statements/${i.id}`).toBe(true); }
      expect(b.total).toBeLessThanOrEqual(tenantTotal);
    }
  });
  it("email Beta chọn doanh nghiệp Beta; không có secret → 404", async () => {
    expect((await get("thanh@beta.demo")).json().tenantId).toBe("tn_beta");
    const saved = process.env.TAKI_ONE_SECRET;
    try {
      delete process.env.TAKI_ONE_SECRET;
      expect((await get()).statusCode).toBe(404);
    } finally {
      process.env.TAKI_ONE_SECRET = saved;
    }
  });
});

describe("TAKI ONE tắt khi không có khoá", () => {
  it("không có TAKI_ONE_SECRET (hoặc ngắn) → 404", async () => {
    const saved = process.env.TAKI_ONE_SECRET;
    try {
      delete process.env.TAKI_ONE_SECRET;
      expect((await sso(assertion())).statusCode).toBe(404);
      expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer() } })).statusCode).toBe(404);
      process.env.TAKI_ONE_SECRET = "ngan";
      expect((await sso(assertion())).statusCode).toBe(404);
    } finally {
      process.env.TAKI_ONE_SECRET = saved;
    }
  });
});

describe("TAKI ONE summary: trường access (v1.3)", () => {
  const get = (email?: string) => t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), ...(email ? { "x-taki-one-email": email } : {}) } });
  it("CEO (chủ sở hữu DNA, có MFA): đọc + duyệt, không quản trị, không xuất", async () => {
    const a = (await get("trung@taki.demo")).json().access;
    expect(a.account).toBe("trung@taki.demo");
    expect(a.roles.map((r: { key: string }) => r.key)).toEqual(["employee", "reviewer", "publisher", "dna_owner"]);
    expect(a.roles.find((r: { key: string }) => r.key === "dna_owner").label).toBe("Chủ sở hữu DNA");
    expect(a.can).toEqual({ read: true, create: true, approve: true, export: false, admin: false });
    expect(a.mfa).toBe(true);
    expect(a.adminPath).toBe("/admin/permissions");
    expect(a.sensitive.length).toBeLessThanOrEqual(6);
  });
  it("Admin kỹ thuật: quản trị nhưng không tự có quyền đọc nội dung", async () => {
    const a = (await get("huy@taki.demo")).json().access;
    expect(a.can.admin).toBe(true);
    expect(a.can.read).toBe(false);
    expect(a.can.approve).toBe(false);
  });
  it("Quản trị tri thức: có xuất; không email thì không có access", async () => {
    expect((await get("lananh@taki.demo")).json().access.can.export).toBe(true);
    expect((await get()).json().access).toBeUndefined();
  });
});

describe("TAKI ONE brain (v1.5 mục 8)", () => {
  const brainBearer = (key = SECRET) => `Bearer ${createHmac("sha256", key).update("brain:knowledge").digest("hex")}`;
  const get = (email?: string, auth = brainBearer()) => t.app.inject({ method: "GET", url: "/api/taki/v1/brain", headers: { authorization: auth, ...(email ? { "x-taki-one-email": email } : {}) } });
  it("sai token, token của summary, không token → 401", async () => {
    expect((await get("trung@taki.demo", brainBearer("c".repeat(64)))).statusCode).toBe(401);
    expect((await get("trung@taki.demo", bearer())).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/brain" })).statusCode).toBe(401);
  });
  it("không email, email lạ, tài khoản không có dna.read (Admin kỹ thuật) → 403", async () => {
    expect((await get()).statusCode).toBe(403);
    expect((await get("khongco@taki.demo")).statusCode).toBe(403);
    expect((await get("huy@taki.demo")).statusCode).toBe(403);
  });
  it("CEO: chỉ tuyên bố đã xác nhận, đúng dạng, khớp DB, không lộ mục chưa xác minh", async () => {
    const r = await get("trung@taki.demo");
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.schemaVersion).toBe("1.0");
    expect(b.moduleId).toBe("knowledge");
    expect(b.tenantId).toBe("tn_taki");
    expect(Number.isNaN(Date.parse(b.updatedAt))).toBe(false);
    expect(b.items.length).toBeGreaterThan(0);
    expect(b.items.length).toBeLessThanOrEqual(300);
    const verified = await t.db.tq<{ id: string; code: string; claim: string }>("tn_taki", "SELECT id, code, claim FROM dna_statements WHERE status = 'verified'");
    const notVerified = await t.db.tq<{ id: string }>("tn_taki", "SELECT id FROM dna_statements WHERE status <> 'verified'");
    expect(notVerified.length).toBeGreaterThan(0);
    const ids = new Set(b.items.map((i: any) => i.id));
    for (const x of notVerified) expect(ids.has(x.id)).toBe(false);
    const dnaItems = b.items.filter((i: any) => i.kind === "dna");
    expect(dnaItems.length).toBe(verified.length);
    for (const i of dnaItems) {
      expect(i.kind).toBe("dna");
      expect(i.status).toBe("verified");
      expect(typeof i.title).toBe("string");
      expect(i.text.length).toBeGreaterThan(0);
      expect(i.text.length).toBeLessThanOrEqual(2000);
      expect(i.path).toMatch(/^\/dna\?pillar=/);
      expect(typeof i.demo).toBe("boolean");
      const row = verified.find((v) => v.id === i.id)!;
      expect(row).toBeTruthy();
      expect(i.source.startsWith(row.code)).toBe(true);
      expect(i.text.startsWith(row.claim.replace(/\s+/g, " ").trim())).toBe(true);
    }
  });
  it("SOP (mục 12): chỉ SOP hiện hành người xem đọc được, kind sop, published, không chép nội dung tài liệu", async () => {
    const b = (await get("trung@taki.demo")).json();
    const sops = b.items.filter((i: any) => i.kind === "sop");
    const current = await t.db.tq<{ id: string; code: string; purpose: string }>("tn_taki", "SELECT s.id, s.code, s.purpose FROM sop_definitions s JOIN document_versions v ON v.id = s.version_id WHERE v.content_state = 'current'");
    const other = await t.db.tq<{ id: string }>("tn_taki", "SELECT s.id FROM sop_definitions s JOIN document_versions v ON v.id = s.version_id WHERE v.content_state <> 'current'");
    expect(current.length).toBeGreaterThan(0);
    expect(sops.length).toBeGreaterThan(0);
    for (const x of other) expect(sops.some((i: any) => i.id === `sop_${x.id}`)).toBe(false);
    for (const i of sops) {
      const row = current.find((c) => `sop_${c.id}` === i.id)!;
      expect(row).toBeTruthy();
      expect(i).toMatchObject({ kind: "sop", status: "published", path: `/sops/${row.id}` });
      expect(i.title.startsWith(row.code)).toBe(true);
      expect(i.text).toContain(`Mục đích: ${row.purpose}`);
      expect(i.text.length).toBeLessThanOrEqual(2000);
    }
  });
  it("không có secret → 404", async () => {
    delete process.env.TAKI_ONE_SECRET;
    try { expect((await get("trung@taki.demo")).statusCode).toBe(404); } finally { process.env.TAKI_ONE_SECRET = SECRET; }
  });
});

describe("TAKI ONE search (v1.6 mục 9)", () => {
  const sb = (key = SECRET) => `Bearer ${createHmac("sha256", key).update("search:knowledge").digest("hex")}`;
  const search = (q: string, email?: string, auth = sb()) => t.app.inject({ method: "GET", url: `/api/taki/v1/search?q=${encodeURIComponent(q)}&limit=8`, headers: { authorization: auth, ...(email ? { "x-taki-one-email": email } : {}) } });
  it("401 sai token / token summary; 403 không email, email lạ", async () => {
    expect((await search("quy", "trung@taki.demo", bearer())).statusCode).toBe(401);
    expect((await search("quy", "trung@taki.demo", sb("d".repeat(64)))).statusCode).toBe(401);
    expect((await search("quy")).statusCode).toBe(403);
    expect((await search("quy", "khongco@taki.demo")).statusCode).toBe(403);
  });
  it("tìm tài liệu theo mã/tiêu đề không dấu, đúng dạng, chỉ tài liệu đọc được; q < 2 ký tự trả rỗng", async () => {
    expect((await search("q", "trung@taki.demo")).json().items).toEqual([]);
    const doc = (await t.db.tq<{ id: string; code: string; title: string }>("tn_taki", "SELECT id, code, title FROM documents WHERE lifecycle = 'active' AND type <> 'sop' ORDER BY code LIMIT 1"))[0];
    const r = await search(doc.code, "trung@taki.demo");
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b).toMatchObject({ schemaVersion: "1.0", moduleId: "knowledge" });
    for (const i of b.items) { expect(Object.keys(i).sort()).toEqual(["path", "subtitle", "title", "type"]); expect(i.path.startsWith("/")).toBe(true); }
    // Khớp đúng quyền: nếu CEO đọc được tài liệu thì có trong kết quả; Admin kỹ thuật (không doc.read) không thấy tài liệu nào
    const plain = doc.title.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D");
    const viaTitle = (await search(plain, "trung@taki.demo")).json().items;
    const seenByCode = b.items.some((i: any) => i.path === `/documents/${doc.id}`);
    expect(viaTitle.some((i: any) => i.path === `/documents/${doc.id}`)).toBe(seenByCode);
    const huy = (await search(doc.code, "huy@taki.demo")).json().items;
    expect(huy.some((i: any) => i.path.startsWith("/documents/"))).toBe(false);
    expect(JSON.stringify(b)).not.toMatch(/content|body_md|markdown/i);
  });
  it("tìm SOP hiện hành và tuyên bố DNA", async () => {
    const sop = (await t.db.tq<{ id: string; code: string }>("tn_taki", "SELECT s.id, s.code FROM sop_definitions s JOIN document_versions v ON v.id = s.version_id WHERE v.content_state = 'current' ORDER BY s.code LIMIT 1"))[0];
    const r1 = (await search(sop.code, "trung@taki.demo")).json().items;
    expect(r1.some((i: any) => i.type === "SOP" && i.path === `/sops/${sop.id}`)).toBe(true);
    const st = (await t.db.tq<{ code: string }>("tn_taki", "SELECT code FROM dna_statements WHERE status = 'verified' ORDER BY code LIMIT 1"))[0];
    const r2 = (await search(st.code, "trung@taki.demo")).json().items;
    expect(r2.some((i: any) => i.type === "DNA doanh nghiệp" && i.path.startsWith("/dna?pillar="))).toBe(true);
    const pending = (await t.db.tq<{ code: string }>("tn_taki", "SELECT code FROM dna_statements WHERE status <> 'verified' ORDER BY code LIMIT 1"))[0];
    if (pending) expect((await search(pending.code, "trung@taki.demo")).json().items.some((i: any) => i.subtitle.startsWith(`${pending.code} `))).toBe(false);
  });
});
