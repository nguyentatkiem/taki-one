import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { openDb, type Db } from "./client";
import { seedFixtures } from "./seed";

let db: Db;
beforeAll(async () => {
  db = await openDb({});
  await seedFixtures(db);
});
afterAll(async () => db?.close());

describe("Seed và cách ly tenant (T01, T02, T05)", () => {
  it("fixture tổng tháng 11 đúng đặc tả", async () => {
    const [s] = await db.tq("tn_taki_demo", "SELECT sum(value) AS spend FROM metric_facts f JOIN ad_entities e ON e.id = f.entity_id AND e.tenant_id = f.tenant_id WHERE e.entity_type = 'campaign' AND f.metric_key = 'spend' AND f.date BETWEEN '2026-11-01' AND '2026-11-29'");
    expect(String(s.spend)).toBe("120000000");
    const [o] = await db.tq("tn_taki_demo", "SELECT sum(net_minor) AS net, count(*) FILTER (WHERE is_new_customer) AS customers FROM orders WHERE ordered_at >= '2026-10-31T17:00:00Z' AND ordered_at < '2026-11-30T17:00:00Z'");
    expect(String(o.net)).toBe("600000000");
    expect(Number(o.customers)).toBe(100);
    const [l] = await db.tq("tn_taki_demo", "SELECT count(*) AS n FROM leads WHERE status IN ('qualified','converted')");
    expect(Number(l.n)).toBe(1000);
    const [oct] = await db.tq("tn_taki_demo", "SELECT sum(value) AS spend FROM metric_facts f JOIN ad_entities e ON e.id = f.entity_id AND e.tenant_id = f.tenant_id WHERE e.entity_type = 'campaign' AND f.metric_key = 'spend' AND f.date BETWEEN '2026-10-01' AND '2026-10-31'");
    expect(String(oct.spend)).toBe("100000000");
  });
  it("tenant A không thấy dữ liệu tenant B kể cả khi truy vấn theo ID", async () => {
    const rows = await db.tq("tn_taki_demo", "SELECT id FROM ad_accounts WHERE id = 'acc_b_meta'");
    expect(rows).toHaveLength(0);
    const all = await db.tq("tn_demo_b", "SELECT DISTINCT tenant_id FROM orders");
    expect(all.map((r) => r.tenant_id)).toEqual(["tn_demo_b"]);
  });
  it("không có tenant thì không thấy dòng nào (RLS)", async () => {
    const r = await db.system.query("SELECT count(*) AS n FROM ad_accounts");
    expect(Number(r.rows[0].n)).toBe(0);
  });
  it("không ghi được dòng mang tenant_id khác tenant phiên", async () => {
    await expect(db.tq("tn_taki_demo", "INSERT INTO brands (id, tenant_id, name) VALUES ('brand_x', 'tn_demo_b', 'Chen ngang')")).rejects.toThrow(/row-level security/);
  });
  it("audit_events append-only", async () => {
    await expect(db.tq("tn_taki_demo", "UPDATE audit_events SET summary = 'sửa' WHERE id = 'aud_01'")).rejects.toThrow();
    await expect(db.tq("tn_taki_demo", "DELETE FROM audit_events WHERE id = 'aud_01'")).rejects.toThrow();
  });
  it("T11 upsert metric theo khoá tự nhiên không cộng trùng", async () => {
    const sql = `INSERT INTO metric_facts (tenant_id, entity_id, account_id, provider, metric_key, date, value, snapshot_id) VALUES ('tn_taki_demo','cmp_meta_hn_lead','acc_meta_hn','meta','spend','2026-11-29', 999, 'snap_test')
      ON CONFLICT (tenant_id, entity_id, metric_key, date, dimensions_key, attribution, time_basis) DO UPDATE SET value = EXCLUDED.value, snapshot_id = EXCLUDED.snapshot_id`;
    await db.tq("tn_taki_demo", sql);
    await db.tq("tn_taki_demo", sql);
    const r = await db.tq("tn_taki_demo", "SELECT count(*) AS n, max(value) AS v FROM metric_facts WHERE entity_id='cmp_meta_hn_lead' AND metric_key='spend' AND date='2026-11-29' AND dimensions_key=''");
    expect(Number(r[0].n)).toBe(1);
    expect(String(r[0].v)).toBe("999");
  });
});
