/** Migration + seed chạy được; RLS cách ly tenant ở runtime role; bảng append-only không sửa được. */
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
  it("nạp hai tenant; pháp nhân chính 120 người đang làm, FTE 114", async () => {
    const n = await db.system.query<{ n: number }>("SELECT count(*)::int AS n FROM tenants");
    expect(n.rows[0].n).toBe(2);
    const hc = await db.tq<{ n: number; fte: string }>("tn_taki", "SELECT count(*)::int AS n, sum(a.fte)::text AS fte FROM employments e JOIN assignments a ON a.employment_id = e.id AND a.valid_to IS NULL OR (a.employment_id = e.id AND a.valid_to > '2026-12-02') WHERE e.legal_entity_id = 'le_taki' AND e.status IN ('active','exiting')");
    expect(hc[0].n).toBe(120);
    expect(Number(hc[0].fte)).toBe(114);
  });

  it("fixture NV001 tháng 10: gross 20.000.000, net 17.979.500", async () => {
    const r = await db.tq<{ totals: { gross: string; net: string; pit: string } }>("tn_taki", "SELECT totals FROM payroll_calculations WHERE run_id = 'run_2026_10_reg_1' AND employee_code = 'NV001'");
    expect(r[0].totals.gross).toBe("20000000");
    expect(r[0].totals.pit).toBe("130500");
    expect(r[0].totals.net).toBe("17979500");
  });

  it("RLS: truy vấn bỏ điều kiện tenant vẫn không thấy dữ liệu tenant khác", async () => {
    const rows = await db.tq<{ tenant_id: string }>("tn_beta", "SELECT DISTINCT tenant_id FROM employments");
    expect(rows.map((r) => r.tenant_id)).toEqual(["tn_beta"]);
    const none = await db.tq("", "SELECT id FROM employments");
    expect(none).toHaveLength(0);
  });

  it("RLS chặn ghi chéo tenant", async () => {
    await expect(db.tq("tn_beta", "INSERT INTO persons (id, tenant_id, full_name, created_at, updated_at) VALUES ('per_x', 'tn_taki', 'x', now(), now())")).rejects.toThrow();
  });

  it("log chấm công, sổ phép, dòng tính lương là append-only với runtime role", async () => {
    await expect(db.tq("tn_taki", "UPDATE attendance_events SET occurred_at = now() WHERE employment_id = 'emp_nv001'")).rejects.toThrow();
    await expect(db.tq("tn_taki", "DELETE FROM leave_ledger WHERE employment_id = 'emp_nv001'")).rejects.toThrow();
    await expect(db.tq("tn_taki", "UPDATE payroll_calc_lines SET amount = 0")).rejects.toThrow();
    await expect(db.tq("tn_taki", "UPDATE audit_events SET summary = 'x'")).rejects.toThrow();
  });
});
