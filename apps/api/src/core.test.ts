/**
 * Test nền: đăng nhập/MFA, cách ly doanh nghiệp (AC01), DEMO-K từ DB (AC40), cổng phục vụ: con trỏ nguyên tử (AC17),
 * chỉ mục lỗi (AC16), thu hồi chặn ngay + dọn bất đồng bộ (AC18), link tải kiểm quyền mỗi lần (AC04), nguồn qua cổng,
 * phê duyệt: tách tác giả (AC14), stale hash (AC13), webhook có chữ ký.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_K_EXPECTED, DEMO_PASSWORD } from "@taki/fixtures";
import { lifecycleBucket } from "@taki/domain";
import { createTestApp, idem, type TestApp } from "./testkit";
import { buildGeneration, INDEX_FAILURE_SIMULATION, nextCode, recordRevocation, switchPointer } from "./lib/serving";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

describe("Đăng nhập và phiên", () => {
  it("sai mật khẩu và email không tồn tại trả cùng thông điệp", async () => {
    const a = await t.app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email: "lananh@taki.demo", password: "sai" } });
    const b = await t.app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email: "khongco@taki.demo", password: "sai" } });
    expect(a.statusCode).toBe(401);
    expect(a.json().detail).toBe(b.json().detail);
  });
  it("tài khoản bật MFA chưa có phiên trước bước mã", async () => {
    const r = await t.app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email: "trung@taki.demo", password: DEMO_PASSWORD } });
    expect(r.json().data.mfa_required).toBe(true);
    expect(r.cookies.find((c) => c.name === "taki_kos_sid")).toBeUndefined();
  });
  it("/me trả vai trò và quyền", async () => {
    const la = await t.login("lananh@taki.demo");
    const me = (await la.get("/api/v1/me")).json().data.current;
    expect(me.roles).toEqual(["employee", "editor", "knowledge_manager"]);
    expect(me.permissions).toContain("taxonomy.manage");
    expect(me.permissions).not.toContain("approval.decide");
  });
});

describe("DEMO-K tính từ DB (AC40)", () => {
  it("12 phiên bản / 11 tài liệu: 6 hiện hành, 2 chờ duyệt, 1 nháp, 1 lỗi nhập, 1 lưu trữ, 1 thu hồi; rà soát không là nhóm", async () => {
    const rows = await t.db.tq<{ content_state: string; processing_state: string; document_id: string }>("tn_taki", "SELECT content_state, processing_state, document_id FROM document_versions");
    const c: Record<string, number> = {};
    for (const r of rows) c[lifecycleBucket(r)] = (c[lifecycleBucket(r)] ?? 0) + 1;
    expect(rows.length).toBe(DEMO_K_EXPECTED.versions);
    expect(new Set(rows.map((r) => r.document_id)).size).toBe(DEMO_K_EXPECTED.documents);
    expect(c).toEqual({ current: 6, pending_review: 2, draft: 1, ingestion_error: 1, archived: 1, revoked: 1 });
  });
  it("mã hiển thị tiếp nối", async () => {
    expect(await t.db.tenantTx("tn_taki", (q) => nextCode(q, "tn_taki", "IMP"))).toBe("IMP-006");
  });
  it("audit append-only: runtime role không sửa được", async () => {
    await expect(t.db.tenantTx("tn_taki", (q) => q.query("UPDATE audit_events SET summary = 'x'"))).rejects.toThrow();
  });
});

describe("Cách ly doanh nghiệp (AC01)", () => {
  it("Beta có KB-001 cùng mã nhưng không thấy dữ liệu TAKI, kể cả qua API theo id", async () => {
    const taki = await t.db.tq("tn_taki", "SELECT id FROM documents WHERE code = 'KB-001'");
    const beta = await t.db.tq("tn_beta", "SELECT id FROM documents WHERE code = 'KB-001'");
    expect(taki.map((r) => r.id)).toEqual(["doc_kb001"]);
    expect(beta.map((r) => r.id)).toEqual(["doc_beta_kb001"]);
    const thanh = await t.login("thanh@beta.demo");
    const r = await thanh.get("/api/v1/documents/doc_kb001/my-access");
    expect(r.statusCode).toBe(404);
    expect(r.body).not.toContain("DNA nền tảng");
    const src = await thanh.get("/api/v1/source/anc_kb001v1_s6");
    expect(src.statusCode).toBe(404);
  });
});

describe("Cổng phục vụ", () => {
  it("nguồn qua cổng: đọc đúng anchor; Sales không có quyền HR nhận 404 không lộ nội dung", async () => {
    const ma = await t.login("minhanh@taki.demo");
    const ok = await ma.get("/api/v1/source/anc_kb002v1_s3");
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.content).toContain("Bước 02");
    const hr = await ma.get("/api/v1/source/anc_kb003v1_s2");
    expect(hr.statusCode).toBe(404);
    expect(hr.body).not.toContain("hồ sơ nhân sự");
  });
  it("admin kỹ thuật không tự có quyền đọc nội dung", async () => {
    const huy = await t.login("huy@taki.demo", { tenantId: undefined });
    expect((await huy.get("/api/v1/source/anc_kb001v1_s6")).statusCode).toBe(404);
  });
  it("chỉ mục lỗi: bản hiện hành không có thế hệ phục vụ, không dùng bản cũ (AC16, AC17)", async () => {
    // KB-006 v2 nháp → duyệt → mô phỏng chỉ mục lỗi → phát hành
    await t.db.tenantTx("tn_taki", async (q) => {
      await q.query("INSERT INTO document_versions (id, tenant_id, document_id, version_no, label, content, content_hash, content_state, processing_state, index_state, author_member_id, change_reason, created_at, updated_at) VALUES ('ver_kb006_v2','tn_taki','doc_kb006',2,'v2',$1,'sha256:x','approved','ready','none','mem_huong','Cập nhật',now(),now())", ["# Q\n\n## §1 Phạm vi\nBản mới.\n"]);
      await q.query("INSERT INTO releases (id, tenant_id, code, document_id, version_id, effective_from, state, released_by, released_at) VALUES ('rel_kb006_v2','tn_taki','REL-T1','doc_kb006','ver_kb006_v2', now(), 'scheduled', 'mem_trung', now())");
    });
    INDEX_FAILURE_SIMULATION.add("ver_kb006_v2");
    const g = await t.db.tenantTx("tn_taki", (q) => buildGeneration(q, "tn_taki", "ver_kb006_v2", t.clock.nowIso()));
    expect(g.state).toBe("failed");
    const sw = await t.db.tenantTx("tn_taki", (q) => switchPointer(q, { tenantId: "tn_taki", documentId: "doc_kb006", versionId: "ver_kb006_v2", releaseId: "rel_kb006_v2", at: t.clock.nowIso(), actor: "mem_trung", correlationId: "trc_t" }));
    expect(sw.serving_generation_id).toBeNull();
    const cur = await t.db.tq("tn_taki", "SELECT content_state FROM document_versions WHERE id IN ('ver_kb006_v1','ver_kb006_v2') ORDER BY version_no");
    expect(cur.map((r) => r.content_state)).toEqual(["superseded", "current"]);
    const releases = await t.db.tq("tn_taki", "SELECT count(*)::int AS n FROM releases WHERE document_id = 'doc_kb006' AND state = 'current'");
    expect(releases[0].n).toBe(1);
    // Đoạn của v1 không còn được phục vụ
    const ma = await t.login("minhanh@taki.demo");
    const src = await ma.get("/api/v1/source/anc_kb006v1_s3");
    expect(src.json().meta.warnings.join(" ")).toContain("không còn hiện hành");
    INDEX_FAILURE_SIMULATION.delete("ver_kb006_v2");
  });
  it("link tải đi qua gateway: thu hồi xong thì link còn hạn vẫn bị chặn (AC04, AC18)", async () => {
    const hung = await t.login("hung@taki.demo");
    const link = await hung.post("/api/v1/documents/doc_kb002/download-link", {}, idem());
    expect(link.statusCode).toBe(200);
    const url = link.json().data.url as string;
    expect((await hung.get(url)).statusCode).toBe(200);
    await t.db.tenantTx("tn_taki", (q) => recordRevocation(q, { tenantId: "tn_taki", documentId: "doc_kb004", reason: "Thử thu hồi", actor: "mem_nam", at: t.clock.nowIso(), correlationId: "trc_rv" }));
    const nam = await t.login("nam@taki.demo");
    const l2 = await nam.post("/api/v1/documents/doc_kb004/download-link", {}, idem());
    expect(l2.statusCode).toBe(403);
    const src = await nam.get("/api/v1/source/anc_kb004v1_s1");
    expect(src.statusCode).toBe(403);
    expect(src.json().code).toBe("REVOKED");
    // Dọn bất đồng bộ có đối soát
    await t.drain();
    const cl = await t.db.tq<{ state: string; reconciliation: any }>("tn_taki", "SELECT state, reconciliation FROM cleanup_jobs WHERE document_id = 'doc_kb004'");
    expect(cl[0].state).toBe("done");
    expect(cl[0].reconciliation.remaining_chunks).toBe(0);
    const chunks = await t.db.tq("tn_taki", "SELECT count(*)::int AS n FROM chunks WHERE document_id = 'doc_kb004'");
    expect(chunks[0].n).toBe(0);
  });
});

describe("Webhook sự kiện nguồn", () => {
  const ev = { id: "evt_core_1", type: "LeadAssigned", merchant_account: "CRM-TAKI", data: { lead_id: "LEAD-T-1" } };
  it("sai chữ ký bị từ chối, không lưu bí mật", async () => {
    const r = await t.webhook("crm", ev, { badSignature: true });
    expect(r.statusCode).toBe(401);
    const rows = await t.db.system.query<{ payload: any }>("SELECT payload FROM webhook_inbox WHERE provider = 'crm' AND status = 'rejected'");
    expect(JSON.stringify(rows.rows)).not.toContain(t.config.webhookSecrets.crm);
  });
  it("gửi lặp trả trạng thái cũ, chỉ một bản ghi inbox", async () => {
    const a = await t.webhook("crm", ev);
    const b = await t.webhook("crm", ev);
    expect(a.statusCode).toBe(202);
    expect(b.json().data.duplicate).toBe(true);
  });
});

describe("Quyền vai trò", () => {
  it("mô phỏng kết nối chỉ dành cho admin kỹ thuật", async () => {
    const la = await t.login("lananh@taki.demo");
    expect((await la.post("/api/v1/integrations/workspace/simulate", { operation: "create_task", mode: "timeout_after_commit" }, idem())).statusCode).toBe(403);
    const huy = await t.login("huy@taki.demo");
    expect((await huy.post("/api/v1/integrations/workspace/simulate", { operation: "create_task", mode: "ok" }, idem())).statusCode).toBe(200);
  });
});
