/** Test lõi: tách phiên nhân viên/đối tác, sự kiện nguồn có chữ ký (chống trùng, sai thứ tự), lõi sổ (recompute, release, projection). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_A_EXPECTED } from "@taki/fixtures";
import { createTestApp, idem, type TestApp } from "./testkit";
import { partnerBalances, recomputeLine, releaseDue, verifyProjection } from "./lib/ledger";
import { registerSourceHandler } from "./lib/source-events";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => t.close());

describe("Phiên tách loại nhân viên / đối tác", () => {
  it("đối tác không đăng nhập được cổng nhân viên và ngược lại; cookie không dùng chéo", async () => {
    const staffAsPartner = await t.app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email: "minhan@doitac.demo", password: "Taki@2026demo" } });
    expect(staffAsPartner.statusCode).toBe(401);
    const partnerAsStaff = await t.app.inject({ method: "POST", url: "/api/v1/portal/auth/session", payload: { email: "lananh@taki.demo", password: "Taki@2026demo" } });
    expect(partnerAsStaff.statusCode).toBe(401);
    const p = await t.loginPartner("minhan@doitac.demo");
    const me = await p.get("/api/v1/portal/me");
    expect(me.statusCode).toBe(200);
    expect(me.json().data.partner.code).toBe("P-001");
    // Cookie cổng không dùng được endpoint quản trị
    expect((await p.get("/api/v1/reference")).statusCode).toBe(401);
    const s = await t.login("lananh@taki.demo");
    expect((await s.get("/api/v1/reference")).statusCode).toBe(200);
    expect((await s.get("/api/v1/portal/me")).statusCode).toBe(401);
  });
});

describe("Sự kiện nguồn có chữ ký", () => {
  it("chữ ký sai bị từ chối; cùng event_id → không xử lý lại; khác nội dung → 409", async () => {
    const env = { event_id: "evt_core_1", tenant_id: "tn_taki", aggregate_id: "X-1", aggregate_version: 1, occurred_at: "2026-11-24T02:00:00Z", schema_version: "1", correlation_id: "c1", event_type: "LeadAccepted", payload: { lead: "x" } };
    expect((await t.sourceEvent(env, { badSignature: true })).statusCode).toBe(401);
    expect((await t.sourceEvent({ ...env, tenant_id: "tn_beta" })).statusCode).toBe(403);
    const a = await t.sourceEvent(env);
    expect(a.statusCode).toBe(202);
    const b = await t.sourceEvent(env);
    expect(b.json().data.duplicate).toBe(true);
    expect((await t.sourceEvent({ ...env, payload: { lead: "khác" } })).statusCode).toBe(409);
  });

  it("sự kiện có thứ tự đến sớm chờ predecessor rồi tự xử lý chuỗi", async () => {
    const seen: string[] = [];
    registerSourceHandler("LineAllocationChanged", async (_q, ev) => {
      seen.push(ev.event_id);
      return { status: "processed", result: {} };
    });
    const base = { tenant_id: "tn_taki", aggregate_id: "O-006", occurred_at: "2026-11-24T02:00:00Z", schema_version: "1", correlation_id: "c2", event_type: "LineAllocationChanged", payload: {} };
    await t.sourceEvent({ ...base, event_id: "evt_alloc_v3", aggregate_version: 3 });
    await t.drain();
    expect(seen).toEqual([]);
    const s = await t.login("huy@taki.demo");
    const inbox = (await s.get("/api/v1/source-events/inbox")).json().data as { event_id: string; status: string }[];
    expect(inbox.find((x) => x.event_id === "evt_alloc_v3")?.status).toBe("waiting_predecessor");
    await t.sourceEvent({ ...base, event_id: "evt_alloc_v2", aggregate_version: 2 });
    await t.drain();
    expect(seen).toEqual(["evt_alloc_v2", "evt_alloc_v3"]);
  });
});

describe("Lõi sổ hoa hồng", () => {
  it("projection khớp dựng lại từ bút toán (AC40) và đúng DEMO-A", async () => {
    const r = await t.db.tenantTx("tn_taki", (q) => verifyProjection(q));
    expect(r.ok).toBe(true);
    const b = await t.db.tenantTx("tn_taki", (q) => partnerBalances(q));
    const sum = (f: string) => Object.values(b).reduce((s, x) => s + Number(x[f]), 0);
    expect([sum("holding"), sum("available"), sum("reserved"), sum("paid"), sum("net_earned")]).toEqual([DEMO_A_EXPECTED.holding, DEMO_A_EXPECTED.available, DEMO_A_EXPECTED.reserved, DEMO_A_EXPECTED.paid, DEMO_A_EXPECTED.net_earned]);
  });

  it("thu thêm đợt 2 của O-002 chỉ ghi delta; gọi lại cùng sự kiện không ghi trùng; release giữ Holding khi dịch vụ chưa đạt", async () => {
    const at = t.clock.nowIso();
    await t.db.tenantTx("tn_taki", (q) => q.query("INSERT INTO receipt_allocations (id, tenant_id, payment_ref, order_line_id, amount_minor, source_event_id, source_version, reconciled_at, received_at) VALUES ('rca_t2','tn_taki','RCPT-T2','O-002-L1',3000000,'evt_t2',4,$1,$1)", [at]));
    const r1 = await t.db.tenantTx("tn_taki", (q) => recomputeLine(q, "tn_taki", "O-002-L1", { sourceKey: "evt_t2", actorId: "test", at }));
    expect([r1.status, r1.delta, r1.target]).toEqual(["posted", "300000", "600000"]);
    const r2 = await t.db.tenantTx("tn_taki", (q) => recomputeLine(q, "tn_taki", "O-002-L1", { sourceKey: "evt_t2", actorId: "test", at }));
    expect(r2.status).toBe("unchanged");
    const rel = await t.db.tenantTx("tn_taki", (q) => releaseDue(q, "tn_taki", at, "test", ["O-002-L1"]));
    expect(rel.released).toEqual([]);
    expect(rel.kept[0].reason).toMatch(/Dịch vụ chưa đạt/);
    void idem;
  });
});
