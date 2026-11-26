/** Migration + seed chạy được; RLS cách ly tenant ở runtime role (T008). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, seedFixtures, type Db } from "./index";

let db: Db;

beforeAll(async () => {
  db = await openDb({});
  await seedFixtures(db);
});
afterAll(async () => {
  await db.close();
});

describe("migrations và seed", () => {
  it("nạp đủ hai tenant và dữ liệu vàng", async () => {
    const n = await db.system.query<{ n: number }>("SELECT count(*)::int AS n FROM tenants");
    expect(n.rows[0].n).toBe(2);
    const clicks = await db.tq<{ c: number; i: number }>("tn_taki", "SELECT sum(clicks)::int AS c, sum(impressions)::int AS i FROM gsc_facts WHERE site_id = 'site_academy' AND aggregation_type = 'property' AND property_type = 'domain' AND date BETWEEN '2026-11-01' AND '2026-11-28'");
    expect(clicks[0]).toEqual({ c: 48000, i: 1200000 });
  });

  it("RLS: truy vấn bỏ điều kiện tenant vẫn không thấy dữ liệu tenant khác", async () => {
    const rows = await db.tq<{ tenant_id: string }>("tn_beta", "SELECT DISTINCT tenant_id FROM sites");
    expect(rows.map((r) => r.tenant_id)).toEqual(["tn_beta"]);
    const none = await db.tq("", "SELECT id FROM sites");
    expect(none).toHaveLength(0);
  });

  it("RLS chặn ghi chéo tenant", async () => {
    await expect(db.tq("tn_beta", "INSERT INTO brands (id, tenant_id, name) VALUES ('brd_x', 'tn_taki', 'x')")).rejects.toThrow();
  });

  it("revision nội dung bất biến với runtime role", async () => {
    await expect(db.tq("tn_taki", "UPDATE content_revisions SET title = 'sửa' WHERE id = 'rev_ai_1'")).rejects.toThrow();
  });
});
