import { describe, expect, it } from "vitest";
import { projectBalances } from "@taki/domain";
import { DEMO_A_EXPECTED } from "@taki/fixtures";
import { openDb, seedFixtures } from "./index";

describe("Nạp DEMO-A vào PGlite (migration + RLS + trigger sổ)", () => {
  it("AC40 sổ dựng lại khớp kỳ vọng; projection bằng trigger khớp rebuild; bất biến DB chặn sửa/xoá/âm", async () => {
    const db = await openDb({});
    const r = await seedFixtures(db);
    expect(r.rows).toBeGreaterThan(100);
    const entries = await db.tq<{ type: string; amount_minor: string; from_bucket: string | null; to_bucket: string | null }>("tn_taki", "SELECT type, amount_minor::text, from_bucket, to_bucket FROM commission_entries ORDER BY occurred_at, code");
    const b = projectBalances(entries);
    expect({ gross: Number(b.gross_earned), rev: Number(b.reversed), net: Number(b.net_earned), h: Number(b.holding), a: Number(b.available), r: Number(b.reserved), p: Number(b.paid) })
      .toEqual({ gross: DEMO_A_EXPECTED.gross_earned, rev: DEMO_A_EXPECTED.reversed, net: DEMO_A_EXPECTED.net_earned, h: DEMO_A_EXPECTED.holding, a: DEMO_A_EXPECTED.available, r: DEMO_A_EXPECTED.reserved, p: DEMO_A_EXPECTED.paid });
    const proj = await db.tq<{ h: string; a: string; r: string; p: string }>("tn_taki", "SELECT sum(holding_minor)::text h, sum(available_minor)::text a, sum(reserved_minor)::text r, sum(paid_minor)::text p FROM partner_balances");
    expect(proj[0]).toEqual({ h: "600000", a: "800000", r: "0", p: "800000" });
    // Không Earn cho O-008, O-010
    const bad = await db.tq("tn_taki", "SELECT 1 FROM commission_entries WHERE order_line_id IN ('O-008-L1','O-010-L1')");
    expect(bad.length).toBe(0);
    // RLS: Beta chỉ thấy đơn của mình
    const beta = await db.tq<{ id: string }>("tn_beta", "SELECT id FROM order_lines");
    expect(beta.map((x) => x.id)).toEqual(["BETA-O-001-L1"]);
    // Sổ append-only; projection không âm; chồng policy bị chặn
    await expect(db.tenantTx("tn_taki", (q) => q.query("UPDATE commission_entries SET amount_minor = 1 WHERE code = 'LED-E01'"))).rejects.toThrow();
    await expect(db.tenantTx("tn_taki", (q) => q.query("DELETE FROM commission_entries WHERE code = 'LED-E01'"))).rejects.toThrow();
    await expect(db.tenantTx("tn_taki", (q) => q.query("INSERT INTO commission_entries (id, tenant_id, code, partner_id, order_line_id, type, amount_minor, from_bucket, to_bucket, source_key, period_code, actor_id, occurred_at, created_at) VALUES ('x','tn_taki','LED-X','ptn_001','O-001-L1','Reserve', 999999, 'Available','Reserved','k:x','2026-11','t', now(), now())"))).rejects.toThrow();
    await expect(db.tenantTx("tn_taki", (q) => q.query("INSERT INTO policy_versions (id, tenant_id, policy_code, version, program_id, scope_key, title, state, rule_json, content_hash, effective_from, created_at, updated_at) VALUES ('pv2','tn_taki','POL-01',2,'prg_01','PRG-01:all','v2','active','{}','h','2026-12-01T00:00:00Z', now(), now())"))).rejects.toThrow(/TAKI_INVARIANT/);
    // Kỳ đã chốt không nhận bút toán
    await expect(db.tenantTx("tn_taki", (q) => q.query("INSERT INTO commission_entries (id, tenant_id, code, partner_id, order_line_id, type, amount_minor, from_bucket, to_bucket, source_key, period_code, actor_id, occurred_at, created_at) VALUES ('y','tn_taki','LED-Y','ptn_001','O-002-L1','Earn', 1, NULL,'Holding','k:y','2026-10','t', now(), now())"))).rejects.toThrow(/đã chốt/);
    await db.close();
  });
});
