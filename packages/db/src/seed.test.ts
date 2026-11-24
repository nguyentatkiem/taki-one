import { describe, expect, it } from "vitest";
import { openDb, seedFixtures } from "./index";

describe("Nạp DEMO-K vào PGlite (migration + RLS + fixtures)", () => {
  it("đủ 12 phiên bản / 11 tài liệu và đúng nhóm vòng đời", async () => {
    const db = await openDb({});
    const r = await seedFixtures(db);
    expect(r.rows).toBeGreaterThan(200);
    const rows = await db.tq<{ content_state: string; processing_state: string }>("tn_taki", "SELECT content_state, processing_state FROM document_versions");
    expect(rows.length).toBe(12);
    const docs = await db.tq<{ n: number }>("tn_taki", "SELECT count(*)::int AS n FROM documents");
    expect(docs[0].n).toBe(11);
    // RLS: tenant Beta chỉ thấy tài liệu của mình
    const beta = await db.tq<{ code: string }>("tn_beta", "SELECT code FROM documents");
    expect(beta.map((x) => x.code)).toEqual(["KB-001"]);
    // Bất biến: không sửa nội dung bản hiện hành
    await expect(db.tenantTx("tn_taki", (q) => q.query("UPDATE document_versions SET content = 'x' WHERE id = 'ver_kb002_v1'"))).rejects.toThrow(/TAKI_INVARIANT/);
    // Một bản hiện hành theo tài liệu + phạm vi
    await expect(db.tenantTx("tn_taki", (q) => q.query("UPDATE releases SET state = 'current' WHERE document_id = 'doc_kb011'"))).resolves.toBeTruthy();
    await expect(db.tenantTx("tn_taki", (q) => q.query("INSERT INTO releases (id, tenant_id, code, document_id, version_id, effective_from, state, released_by, released_at) VALUES ('rel_x','tn_taki','REL-X','doc_kb002','ver_kb002_v2', now(), 'current', 'mem_hung', now())"))).rejects.toThrow();
    await db.close();
  });
});
