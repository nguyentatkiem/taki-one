/**
 * AC40 · Khôi phục sau sự cố. Thủ tục (docs/notes/g6.md mục Runbook phục hồi):
 *  1. Sao lưu logic toàn bộ bảng (cả bảng hệ thống: phiên, job, outbox, inbox_receipts, dead-letter, webhook inbox) dạng JSON
 *     theo từng doanh nghiệp (RLS) bằng to_jsonb → giữ chính xác numeric, ngày giờ, mảng, jsonb.
 *  2. Khởi tạo cơ sở dữ liệu mới (migration đầy đủ, RLS FORCE, quyền append-only), nạp lại theo thứ tự khoá ngoại.
 *  3. Kiểm tra: số dòng từng bảng, tổng sổ DEMO-A, hash tài liệu/phiên bản hợp đồng, RLS + ACL qua API, phát lại outbox không lặp tác dụng.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "@taki/db";
import { contentHash } from "@taki/domain/server";
import { DEMO_A_EXPECTED, DEMO_MFA_CODE, DEMO_PASSWORD } from "@taki/fixtures";
import { drainQueues, writeOutbox, type RuntimeDeps } from "@taki/runtime";
import { createTestApp, idem, type TestApp } from "./testkit";
import { buildServer } from "./server";
import { SESSION_COOKIE } from "./context";
import { loadBookTotals } from "./lib/ledger";

type Dump = { tables: string[]; rls: Set<string>; rows: Map<string, string[]>; tenantRows: Map<string, Map<string, string[]>> };

async function tableOrder(db: Db): Promise<{ order: string[]; rls: Set<string> }> {
  const tabs = (await db.system.query<{ name: string; rls: boolean }>("SELECT c.relname AS name, c.relrowsecurity AS rls FROM pg_class c WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND c.relname <> 'schema_migrations' ORDER BY c.relname")).rows;
  const fks = (await db.system.query<{ child: string; parent: string }>("SELECT conrelid::regclass::text AS child, confrelid::regclass::text AS parent FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace")).rows;
  const names = tabs.map((t) => t.name);
  const deps = new Map(names.map((n) => [n, new Set(fks.filter((f) => f.child === n && f.parent !== n).map((f) => f.parent))]));
  const order: string[] = [];
  const left = new Set(names);
  while (left.size) {
    const ready = [...left].filter((n) => [...deps.get(n)!].every((p) => !left.has(p))).sort();
    if (!ready.length) throw new Error(`Vòng khoá ngoại giữa các bảng: ${[...left].join(", ")}`);
    for (const n of ready) {
      order.push(n);
      left.delete(n);
    }
  }
  return { order, rls: new Set(tabs.filter((t) => t.rls).map((t) => t.name)) };
}

/** Sao lưu logic: bảng hệ thống đọc trực tiếp; bảng RLS đọc theo từng doanh nghiệp (đúng như ứng dụng). */
async function backup(db: Db): Promise<Dump> {
  const { order, rls } = await tableOrder(db);
  const tenants = (await db.system.query<{ id: string }>("SELECT id FROM tenants ORDER BY id")).rows.map((r) => r.id);
  const rows = new Map<string, string[]>();
  const tenantRows = new Map<string, Map<string, string[]>>();
  for (const t of order) {
    if (!rls.has(t)) {
      rows.set(t, (await db.system.query<{ j: string }>(`SELECT to_jsonb(x)::text AS j FROM ${t} x`)).rows.map((r) => r.j));
      continue;
    }
    for (const ten of tenants) {
      const m = tenantRows.get(ten) ?? new Map<string, string[]>();
      m.set(t, await db.tenantTx(ten, async (q) => (await q.query<{ j: string }>(`SELECT to_jsonb(x)::text AS j FROM ${t} x`)).rows.map((r) => r.j)));
      tenantRows.set(ten, m);
    }
  }
  return { tables: order, rls, rows, tenantRows };
}

/** Nạp lại: bảng hệ thống trước, rồi mỗi doanh nghiệp MỘT transaction (bất biến hoãn tới commit kiểm tra trên dữ liệu đầy đủ). */
async function restore(db: Db, d: Dump): Promise<void> {
  const ins = (t: string, js: string[]) => `INSERT INTO ${t} SELECT * FROM jsonb_populate_recordset(NULL::${t}, $1::jsonb)`;
  await db.systemTx(async (q) => {
    for (const t of d.tables) {
      if (d.rls.has(t)) continue;
      const js = d.rows.get(t) ?? [];
      if (js.length) await q.query(ins(t, js), [`[${js.join(",")}]`]);
    }
  });
  for (const [ten, m] of d.tenantRows) {
    await db.tenantTx(ten, async (q) => {
      for (const t of d.tables) {
        const js = m.get(t) ?? [];
        if (js.length) await q.query(ins(t, js), [`[${js.join(",")}]`]);
      }
    });
  }
}

async function counts(db: Db, d: Dump): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of d.tables) {
    if (!d.rls.has(t)) out[t] = (await db.system.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n;
    else for (const ten of d.tenantRows.keys()) out[`${ten}:${t}`] = (await db.tq<{ n: number }>(ten, `SELECT count(*)::int AS n FROM ${t}`))[0].n;
  }
  return out;
}

async function login(app: FastifyInstance, email: string): Promise<string> {
  let r = await app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email, password: DEMO_PASSWORD } });
  if (r.json().data.mfa_required) r = await app.inject({ method: "POST", url: "/api/v1/auth/mfa", payload: { challenge_id: r.json().data.challenge_id, code: DEMO_MFA_CODE } });
  const c = r.cookies.find((x) => x.name === SESSION_COOKIE)!;
  return `${SESSION_COOKIE}=${c.value}`;
}

let t: TestApp;
let restored: Db;
let dump: Dump;
let restoredApp: FastifyInstance;
const before: Record<string, unknown> = {};

beforeAll(async () => {
  t = await createTestApp();
  // Hoạt động trước sự cố: đề xuất quy tắc (duyệt + thông báo + outbox), chốt ngày, sự kiện tiền → snapshot CRM, xuất dữ liệu
  const la = await t.login("lananh@taki.demo", { stepUp: true });
  const pol = (await la.get("/api/v1/admin/policies")).json().data.policies.map((p: any) => ({ object_type: p.object_type, legal_entity_id: p.legal_entity_id, min_amount: p.min_amount, max_amount: p.max_amount, approver_roles: p.approver_roles, require_step_up: p.require_step_up, allow_self: p.allow_self, separate_executor: p.separate_executor, description: p.object_type === "reminder" ? "Nhắc thu: trưởng tài chính duyệt nội dung, kênh, tần suất (bản 4)" : p.description }));
  expect((await la.post("/api/v1/admin/policies/proposals", { policies: pol, reason: "Cập nhật mô tả quy tắc nhắc thu" }, idem())).statusCode).toBe(201);
  expect((await la.post("/api/v1/period-closes", { as_of: "2026-11-23", dataset: "DEMO-A" }, idem())).statusCode).toBe(201);
  expect((await la.post("/api/v1/exports", { kind: "orders", filters: { dataset: "DEMO-A" } }, idem())).statusCode).toBe(202);
  await t.db.tenantTx("tn_taki", async (q) => {
    await q.query("INSERT INTO allocations (id, tenant_id, legal_entity_id, code, receipt_id, order_id, amount, currency, entry_type, status, effective_date, proposed_by, posted_by, created_at, posted_at, dataset) VALUES ('alc_rs_1','tn_taki','le_taki','AL-RS1','rcpt_tx005','ord_201','5000000','VND','allocate','posted','2026-11-23','mem_thuha','mem_lananh',$1,$1,'DEMO-A')", [t.clock.nowIso()]);
    await writeOutbox(q, { tenant_id: "tn_taki", aggregate_type: "receipt", aggregate_id: "rcpt_tx005", aggregate_version: 2, type: "PaymentBalanceChanged", payload: { receipt_id: "rcpt_tx005", order_id: "ord_201" }, correlation_id: "trc_restore", at: t.clock.nowIso() });
  });
  await t.drain();
  before.totals = (await t.db.tenantTx("tn_taki", (q) => loadBookTotals(q, { legalEntityIds: ["le_taki", "le_edu"], datasets: ["DEMO-A"], asOf: "2026-11-23" }))).totals;
  before.crm = await t.db.tq("tn_taki", "SELECT order_id, aggregate_version, snapshot, updated_at FROM crm_payment_snapshots ORDER BY order_id");
  before.ntf = await t.db.tq("tn_taki", "SELECT count(*)::int AS n FROM notifications");
  before.hashes = await t.db.tq("tn_taki", "SELECT id, content_hash, document_hash, approved_hash FROM contract_versions ORDER BY id");
  before.docs = await t.db.tq("tn_taki", "SELECT id, sha256 FROM documents ORDER BY id");
  // Băm lại nội dung từng phiên bản trên dữ liệu TRƯỚC sự cố (không giả định công thức hash của nhóm sở hữu)
  before.digests = Object.fromEntries((await t.db.tq<{ id: string; content: unknown }>("tn_taki", "SELECT id, content FROM contract_versions")).map((r) => [r.id, contentHash(r.content)]));
  before.export = await t.db.tq("tn_taki", "SELECT id, status, content_sha256 FROM exports");
  // Sao lưu, rồi khôi phục vào cơ sở dữ liệu MỚI
  dump = await backup(t.db);
  restored = await openDb({});
  await restore(restored, dump);
  restoredApp = await buildServer({ db: restored, clock: t.clock, config: t.config });
});

afterAll(async () => {
  await restoredApp?.close();
  await restored?.close();
  await t?.close();
});

describe("AC40 · Khôi phục sau sự cố", () => {
  it("mọi bảng (cả bảng hệ thống) có đủ số dòng sau khôi phục", async () => {
    const a = await counts(t.db, dump);
    const b = await counts(restored, dump);
    expect(b).toEqual(a);
    expect(a["outbox_events"]).toBeGreaterThan(0);
    expect(a["inbox_receipts"]).toBeGreaterThan(0);
    expect(a["tn_taki:audit_events"]).toBeGreaterThan(0);
  });

  it("tổng sổ DEMO-A y hệt (đối soát ledger sau khôi phục)", async () => {
    const after = (await restored.tenantTx("tn_taki", (q) => loadBookTotals(q, { legalEntityIds: ["le_taki", "le_edu"], datasets: ["DEMO-A"], asOf: "2026-11-23" }))).totals;
    expect(after).toEqual(before.totals);
    expect(after.obligation).toBe(DEMO_A_EXPECTED.obligation);
    expect(after.net_receipts_book).toBe(DEMO_A_EXPECTED.net_receipts_book);
  });

  it("hash phiên bản hợp đồng/tài liệu giữ nguyên và nội dung vẫn khớp hash", async () => {
    expect(await restored.tq("tn_taki", "SELECT id, content_hash, document_hash, approved_hash FROM contract_versions ORDER BY id")).toEqual(before.hashes);
    expect(await restored.tq("tn_taki", "SELECT id, sha256 FROM documents ORDER BY id")).toEqual(before.docs);
    const cvs = await restored.tq<{ id: string; content: unknown }>("tn_taki", "SELECT id, content FROM contract_versions");
    expect(Object.fromEntries(cvs.map((cv) => [cv.id, contentHash(cv.content)]))).toEqual(before.digests);
    const ex = await restored.tq<{ id: string; content: string | null; content_sha256: string | null }>("tn_taki", "SELECT id, content, content_sha256 FROM exports WHERE status = 'ready'");
    for (const e of ex) expect(contentHash(e.content)).toBe(e.content_sha256);
  });

  it("RLS còn hiệu lực: doanh nghiệp Beta không thấy dữ liệu TAKI; nhật ký vẫn append-only", async () => {
    expect((await restored.tq("tn_beta", "SELECT id FROM receipts")).length).toBe(0);
    expect((await restored.tq("tn_beta", "SELECT id FROM orders")).map((r) => r.id)).toEqual(["ord_beta_201"]);
    expect((await restored.tq("tn_taki", "SELECT id FROM orders WHERE code = 'DH-201'")).map((r) => r.id)).toEqual(["ord_201"]);
    expect((await restored.tq("tn_beta", "SELECT count(*)::int AS n FROM crm_payment_snapshots WHERE tenant_id = 'tn_taki'"))[0].n).toBe(0);
    await expect(restored.tenantTx("tn_taki", (q) => q.query("UPDATE audit_events SET summary = 'sửa'"))).rejects.toThrow();
  });

  it("ACL qua API trên bản khôi phục: Sales chỉ thấy đơn mình, quản trị kỹ thuật không có số tiền", async () => {
    const ma = await login(restoredApp, "minhanh@taki.demo");
    const d = (await restoredApp.inject({ method: "GET", url: "/api/v1/dashboard?dataset=DEMO-A", headers: { cookie: ma } })).json().data;
    expect(d.chart.rows.map((r: any) => r.code)).toEqual(["DH-201", "DH-202"]);
    const huy = await login(restoredApp, "huy@taki.demo");
    expect((await restoredApp.inject({ method: "GET", url: "/api/v1/dashboard", headers: { cookie: huy } })).statusCode).toBe(403);
    // Tệp xuất trước sự cố vẫn kiểm tra quyền lúc tải (phiên mới, quyền hiện tại)
    const la = await login(restoredApp, "lananh@taki.demo");
    const exId = (before.export as any[])[0].id;
    const dl = await restoredApp.inject({ method: "GET", url: `/api/v1/exports/${exId}/download`, headers: { cookie: la } });
    expect(dl.statusCode).toBe(200);
    expect(dl.body).toContain("DH-201");
  });

  it("phát lại outbox sau khôi phục không lặp tác dụng (inbox_receipts giữ nguyên)", async () => {
    const deps: RuntimeDeps = { db: restored, clock: t.clock, workerId: "restore-test", appMode: "demo", aiProvider: "demo" };
    const inbox0 = (await restored.system.query<{ n: number }>("SELECT count(*)::int AS n FROM inbox_receipts")).rows[0].n;
    const n = (await restored.system.query("UPDATE outbox_events SET published_at = NULL RETURNING id")).rows.length;
    expect(n).toBeGreaterThan(0);
    await drainQueues(deps);
    expect((await restored.system.query<{ n: number }>("SELECT count(*)::int AS n FROM outbox_events WHERE published_at IS NULL")).rows[0].n).toBe(0);
    expect(await restored.tq("tn_taki", "SELECT order_id, aggregate_version, snapshot, updated_at FROM crm_payment_snapshots ORDER BY order_id")).toEqual(before.crm);
    expect(await restored.tq("tn_taki", "SELECT count(*)::int AS n FROM notifications")).toEqual(before.ntf);
    expect((await restored.system.query<{ n: number }>("SELECT count(*)::int AS n FROM inbox_receipts")).rows[0].n).toBe(inbox0);
    const s = (before.crm as any[]).find((x) => x.order_id === "ord_201");
    expect(s.snapshot.net_allocated).toBe("89000000");
  });
});
