/**
 * Test nhóm G1 · Kho và nhập nguồn: thư viện theo ACL (M03), bộ sưu tập không mở rộng quyền (AC05), tệp nguy hiểm bị cách ly (AC06),
 * chặn SSRF trước truy cập + kiểm lại IP mỗi bước chuyển hướng (AC07), nạp lại cùng khoá (AC08), trùng hash khác quyền (AC09),
 * OCR thiếu ô (AC10), nguồn Drive đổi/mất quyền (AC11), góp tri thức nháp riêng (M38).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CONTENT } from "@taki/fixtures";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";
import { DEMO_WEB_HITS } from "./lib/g1-web";

let t: TestApp;
let lananh: Agent;
let minhanh: Agent;
let hung: Agent;
let thao: Agent;
let mai: Agent;

const T = "tn_taki";
const b64 = (s: string | Buffer) => (typeof s === "string" ? Buffer.from(s, "utf8") : s).toString("base64");
const upload = (over: Record<string, unknown> = {}) => ({ source_kind: "upload", file_name: "tai-lieu.md", declared_mime: "text/markdown", content_base64: b64("# Tài liệu\n\n## §1 Mục\nNội dung.\n"), classification: "internal", owner_id: "mem_lananh", space_id: "sp_sales", ...over });
const urlImport = (url: string, over: Record<string, unknown> = {}) => ({ url, classification: "internal", owner_id: "mem_lananh", space_id: "sp_sales", ...over });
async function setSettings(patch: Record<string, unknown>) {
  await t.db.system.query("UPDATE tenants SET settings = settings || $2::jsonb WHERE id = $1", [T, JSON.stringify(patch)]);
}
async function grantIds(doc: string) {
  return (await t.db.tq<{ id: string }>(T, "SELECT id FROM acl_grants WHERE resource_type = 'document' AND resource_id = $1 AND revoked_at IS NULL ORDER BY id", [doc])).map((r) => r.id);
}

beforeAll(async () => {
  t = await createTestApp();
  lananh = await t.login("lananh@taki.demo");
  minhanh = await t.login("minhanh@taki.demo");
  hung = await t.login("hung@taki.demo");
  thao = await t.login("thao@taki.demo");
  mai = await t.login("mai@taki.demo");
});
afterAll(async () => {
  await t.close();
});

describe("M03 thư viện tài liệu theo ACL", () => {
  it("nhân viên Sales: chỉ bản đã phát hành trong quyền, không thấy tài liệu Hạn chế HR hay bản nháp; tổng số cùng ACL", async () => {
    const r = await minhanh.get("/api/v1/library?limit=100");
    expect(r.statusCode).toBe(200);
    const body = r.json();
    const codes = body.data.items.map((i: any) => i.code);
    expect(codes).toContain("KB-001");
    expect(codes).toContain("KB-002");
    expect(codes).not.toContain("KB-003");
    expect(codes).not.toContain("KB-007");
    expect(codes).not.toContain("KB-009");
    expect(codes).not.toContain("KB-010");
    expect(body.page.total).toBe(codes.length);
    expect(r.body).not.toContain("Checklist onboarding");
    const kb2 = body.data.items.find((i: any) => i.code === "KB-002");
    expect(kb2.display_version.label).toBe("v1");
    expect(kb2.pending_version).toBeNull();
    const working = (await minhanh.get("/api/v1/library?view=working")).json();
    expect(working.data.items).toEqual([]);
    expect(working.page.total).toBe(0);
  });
  it("người biên soạn thấy bản nháp mình phụ trách; bốn trục độc lập, KB-005 đến hạn rà soát", async () => {
    const all = (await lananh.get("/api/v1/library?view=all&limit=100")).json().data.items;
    const kb2 = all.find((i: any) => i.code === "KB-002");
    expect(kb2.pending_version).toMatchObject({ label: "v2", content_state: "in_review" });
    expect(all.find((i: any) => i.code === "KB-007").display_version.content_state).toBe("draft");
    // KB-010 là nháp của Nam: Lan Anh đọc được không gian nhưng không phải người biên soạn → không thấy
    expect(all.map((i: any) => i.code)).not.toContain("KB-010");
    const kb5 = all.find((i: any) => i.code === "KB-005");
    expect(kb5.axes).toMatchObject({ content_state: "current", processing_state: "ready", index_state: "ready", review_state: "due" });
    expect(kb5.ai_readiness).toBe("ready");
    const due = (await lananh.get("/api/v1/library?review=due")).json();
    expect(due.data.items.map((i: any) => i.code)).toEqual(["KB-005"]);
  });
  it("phân trang có cursor gắn bộ lọc; cursor của bộ lọc khác bị từ chối", async () => {
    const p1 = (await minhanh.get("/api/v1/library?limit=2")).json();
    expect(p1.data.items).toHaveLength(2);
    expect(p1.page.next_cursor).toBeTruthy();
    const p2 = await minhanh.get(`/api/v1/library?limit=2&cursor=${p1.page.next_cursor}`);
    expect(p2.statusCode).toBe(200);
    expect(p2.json().data.items[0].code).not.toBe(p1.data.items[0].code);
    const bad = await minhanh.get(`/api/v1/library?limit=2&type=sop&cursor=${p1.page.next_cursor}`);
    expect(bad.statusCode).toBe(403);
  });
  it("Thêm tài liệu: tạo tài liệu + v1 nháp, trường chưa biết ghi Unknown, cần Idempotency-Key, nhân viên không được tạo", async () => {
    const body = { title: "Hướng dẫn xử lý học viên bảo lưu", type: "knowledge", space_id: "sp_cskh", classification: "internal" };
    expect((await lananh.post("/api/v1/documents", body)).statusCode).toBe(422);
    expect((await minhanh.post("/api/v1/documents", body, idem())).statusCode).toBe(403);
    const r = await lananh.post("/api/v1/documents", { ...body, owner_id: "mem_thao" }, idem());
    expect(r.statusCode).toBe(201);
    const d = r.json().data;
    expect(d.code).toBe("KB-013");
    expect(d.missing_metadata.map((m: any) => m.key)).toEqual(expect.arrayContaining(["applies_to", "review", "content"]));
    const doc = (await t.db.tq(T, "SELECT applies_to, origin, owner_member_id FROM documents WHERE id = $1", [d.document_id]))[0];
    expect(doc.applies_to).toBe("Unknown");
    expect(doc.owner_member_id).toBe("mem_thao");
    const v = (await t.db.tq(T, "SELECT content_state, index_state FROM document_versions WHERE document_id = $1", [d.document_id]))[0];
    expect(v).toMatchObject({ content_state: "draft", index_state: "none" });
    // Nhân viên CSKH đọc được không gian nhưng bản nháp không nằm trong thư viện mặc định
    const maiLib = (await mai.get("/api/v1/library?limit=100")).json().data.items.map((i: any) => i.code);
    expect(maiLib).not.toContain("KB-013");
    // Không gian ngoài quyền → 404, không lộ
    expect((await lananh.post("/api/v1/documents", { ...body, space_id: "sp_hr" }, idem())).statusCode).toBe(404);
  });
});

describe("AC05 thêm tài liệu Hạn chế vào bộ công ty không mở rộng ACL", () => {
  it("không đổi grant, không tăng epoch, cảnh báo quyền thực tế; nhân viên vẫn không thấy", async () => {
    const before = await grantIds("doc_kb003");
    const epochBefore = (await t.db.tq<{ epoch: string }>(T, "SELECT epoch FROM acl_epochs"))[0].epoch;
    const col = (await lananh.get("/api/v1/collections/col_company_handbook")).json().data;
    expect(col.items.map((i: any) => i.code).sort()).toEqual(["KB-001", "KB-006"]);
    const r = await lananh.post("/api/v1/collections/col_company_handbook/items", { document_id: "doc_kb003", expected_version: col.version }, idem());
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.acl_changed).toBe(false);
    expect(d.access.narrower_than_collection).toBe(true);
    expect(d.access.readers_count).toBeLessThan(d.access.collection_audience_count);
    expect(d.access.warning).toContain("KHÔNG mở rộng quyền");
    expect(r.json().meta.warnings[0]).toContain("KHÔNG mở rộng quyền");
    expect(await grantIds("doc_kb003")).toEqual(before);
    expect((await t.db.tq<{ epoch: string }>(T, "SELECT epoch FROM acl_epochs"))[0].epoch).toBe(epochBefore);
    // Người Sales: không đọc được tài liệu, không thấy trong bộ, số đếm không lộ
    expect((await minhanh.get("/api/v1/documents/doc_kb003/my-access")).statusCode).toBe(404);
    const colMa = (await minhanh.get("/api/v1/collections/col_company_handbook")).json().data;
    expect(colMa.items.map((i: any) => i.code)).not.toContain("KB-003");
    const list = (await minhanh.get("/api/v1/collections")).json().data;
    const company = list.spaces.flatMap((s: any) => s.collections).find((c: any) => c.id === "col_company_handbook");
    expect(company.visible_count).toBe(2);
    expect(JSON.stringify(list)).not.toContain("Checklist onboarding");
    // Người có quyền thấy ghi chú quyền thực tế trên mục
    const colLa = (await lananh.get("/api/v1/collections/col_company_handbook")).json().data;
    expect(colLa.items.find((i: any) => i.code === "KB-003").access_note).toContain("grant trực tiếp");
    // Gửi lại phiên bản cũ → xung đột, không ghi đè im lặng
    expect((await lananh.post("/api/v1/collections/col_company_handbook/items", { document_id: "doc_kb001", expected_version: col.version }, idem())).statusCode).toBe(409);
  });
  it("tạo bộ sưu tập cần quyền quản trị taxonomy", async () => {
    expect((await minhanh.post("/api/v1/collections", { space_id: "sp_sales", name: "Bộ thử" }, idem())).statusCode).toBe(403);
    const r = await lananh.post("/api/v1/collections", { space_id: "sp_sales", name: "Tư vấn khoá học", audience_label: "Đội Sales" }, idem());
    expect(r.statusCode).toBe(201);
    expect(r.json().data.code).toMatch(/^COL-\d{3}$/);
  });
});

describe("AC06 tệp sai MIME hoặc mã độc bị cách ly", () => {
  it("EICAR: cách ly, không trích xuất, không tạo tài liệu/chỉ mục, lưu lý do", async () => {
    const docsBefore = (await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM documents"))[0].n;
    const srcBefore = (await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM source_artifacts"))[0].n;
    const eicar = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
    const r = await lananh.post("/api/v1/imports", upload({ file_name: "ghi-chu.txt", declared_mime: "text/plain", content_base64: b64(eicar) }), idem());
    expect(r.statusCode).toBe(422);
    expect(r.json().code).toBe("FILE_REJECTED");
    const impId = r.json().safe_context.import_id;
    await t.drain();
    const imp = (await t.db.tq<any>(T, "SELECT state, reason, steps, document_id, version_id, source_artifact_id FROM imports WHERE id = $1", [impId]))[0];
    expect(imp.state).toBe("quarantined");
    expect(imp.reason).toContain("EICAR");
    expect(imp.document_id).toBeNull();
    expect(imp.source_artifact_id).toBeNull();
    expect(imp.steps.find((s: any) => s.key === "extract").state).toBe("skipped");
    expect(imp.steps.find((s: any) => s.key === "index").state).toBe("skipped");
    expect((await t.db.system.query<{ n: number }>("SELECT count(*)::int AS n FROM jobs WHERE kind = 'import.process' AND payload->>'import_id' = $1", [impId])).rows[0].n).toBe(0);
    expect((await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM documents"))[0].n).toBe(docsBefore);
    expect((await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM source_artifacts"))[0].n).toBe(srcBefore);
    expect((await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM extraction_gaps WHERE import_id = $1", [impId]))[0].n).toBe(0);
    const audit = await t.db.tq(T, "SELECT action FROM audit_events WHERE object_id = $1", [impId]);
    expect(audit.map((a) => a.action)).toContain("import.quarantined");
  });
  it("tệp thực thi khai là PDF và ảnh PNG đặt tên .pdf đều bị cách ly với lý do sai kiểu", async () => {
    const exe = Buffer.concat([Buffer.from([0x4d, 0x5a, 0x90, 0x00]), Buffer.alloc(64, 1)]);
    const a = await lananh.post("/api/v1/imports", upload({ file_name: "huong-dan.pdf", declared_mime: "application/pdf", content_base64: b64(exe) }), idem());
    expect(a.statusCode).toBe(422);
    expect(a.json().safe_context.reasons).toContain("mime_not_allowed");
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 2)]);
    const b = await lananh.post("/api/v1/imports", upload({ file_name: "bao-cao.pdf", declared_mime: "application/pdf", content_base64: b64(png) }), idem());
    expect(b.statusCode).toBe(422);
    expect(b.json().safe_context.reasons).toContain("mime_mismatch");
    const list = (await lananh.get("/api/v1/imports?state=quarantined")).json().data.items;
    expect(list.length).toBeGreaterThanOrEqual(3);
    expect(list.every((i: any) => i.actions.retry.allowed === false)).toBe(true);
  });
});

describe("AC07 URL nội bộ bị chặn trước truy cập, kiểm lại IP ở từng bước chuyển hướng", () => {
  const blocked = async (url: string) => {
    const r = await lananh.post("/api/v1/imports/url", urlImport(url), idem());
    expect(r.statusCode).toBe(422);
    expect(r.json().code).toBe("URL_BLOCKED");
    return r.json().safe_context as { import_id: string; blocked_code: string; hop: number };
  };
  it("localhost, IP nội bộ, metadata, host ngoài allowlist bị chặn ngay bước đầu", async () => {
    expect((await blocked("http://localhost/quan-tri")).blocked_code).toBe("private_host");
    expect((await blocked("http://127.0.0.1/")).blocked_code).toBe("private_ip");
    expect((await blocked("http://169.254.169.254/latest/meta-data/")).blocked_code).toBe("private_ip");
    expect((await blocked("http://10.0.0.5/tai-lieu")).blocked_code).toBe("private_ip");
    expect((await blocked("https://ngoai-danh-sach.example.com/x")).blocked_code).toBe("not_allowlisted");
    expect((await blocked("ftp://docs.taki.demo/x")).blocked_code).toBe("scheme");
    expect(DEMO_WEB_HITS.get("169.254.169.254/latest/meta-data/") ?? 0).toBe(0);
  });
  it("chuyển hướng sang IP nội bộ/metadata/localhost bị chặn ở bước chuyển hướng, đích không bị truy cập", async () => {
    const a = await blocked("https://docs.taki.demo/chuyen-huong-metadata");
    expect(a.hop).toBe(1);
    expect(a.blocked_code).toBe("private_ip");
    const l = await blocked("https://docs.taki.demo/chuyen-huong-localhost");
    expect(l).toMatchObject({ hop: 1, blocked_code: "private_host" });
    // Kể cả khi intranet nằm trong allowlist, DNS mô phỏng trỏ 10.20.0.5 → chặn
    await setSettings({ url_allowlist: ["docs.taki.demo", "kb.taki.demo", "intranet.taki.demo", "rebind.taki.demo"] });
    const b = await blocked("https://docs.taki.demo/chuyen-huong-noi-bo");
    expect(b).toMatchObject({ hop: 1, blocked_code: "private_ip" });
    expect(DEMO_WEB_HITS.get("intranet.taki.demo/quan-tri") ?? 0).toBe(0);
    expect(DEMO_WEB_HITS.get("169.254.169.254/latest/meta-data/") ?? 0).toBe(0);
    const calls = await t.db.tq<{ outcome: string; request_key: string }>(T, "SELECT outcome, request_key FROM connector_calls WHERE connector = 'web' AND object_id = $1 ORDER BY request_key", [b.import_id]);
    expect(calls.map((c) => c.outcome)).toEqual(["ok", "blocked"]);
    const imp = (await t.db.tq<any>(T, "SELECT state, reason, document_id FROM imports WHERE id = $1", [b.import_id]))[0];
    expect(imp.state).toBe("failed");
    expect(imp.document_id).toBeNull();
    expect(imp.reason).toContain("10.20.0.5");
  });
  it("DNS của host trong allowlist trỏ nội bộ, hoặc đổi sang nội bộ lúc kết nối → chặn", async () => {
    expect((await blocked("https://rebind.taki.demo/tai-lieu")).blocked_code).toBe("private_ip");
    expect(DEMO_WEB_HITS.get("rebind.taki.demo/tai-lieu") ?? 0).toBe(0);
    await setSettings({ demo_dns_connect: { "kb.taki.demo": ["10.0.0.7"] } });
    expect((await blocked("https://kb.taki.demo/chuyen-huong-hop-le")).blocked_code).toBe("connect_private_ip");
    await setSettings({ demo_dns_connect: { "kb.taki.demo": ["203.0.113.99"] } });
    expect((await blocked("https://kb.taki.demo/chuyen-huong-hop-le")).blocked_code).toBe("dns_changed");
    await setSettings({ demo_dns_connect: {} });
    expect((await blocked("https://docs.taki.demo/vong-lap-1")).blocked_code).toBe("too_many_redirects");
  });
  it("URL hợp lệ qua chuyển hướng hợp lệ: tải nội dung, tạo bản nháp (không phát hành)", async () => {
    const r = await lananh.post("/api/v1/imports/url", urlImport("https://kb.taki.demo/chuyen-huong-hop-le?token=bi-mat", { name: "Hướng dẫn tư vấn từ web" }), idem());
    expect(r.statusCode).toBe(202);
    const imp = r.json().data.import;
    expect(imp.source_ref).toBe("https://kb.taki.demo/chuyen-huong-hop-le");
    expect(r.body).not.toContain("bi-mat");
    await t.drain();
    const row = (await t.db.tq<any>(T, "SELECT state, document_id, version_id FROM imports WHERE id = $1", [imp.id]))[0];
    expect(row.state).toBe("ready");
    const v = (await t.db.tq<any>(T, "SELECT content, content_state, index_state FROM document_versions WHERE id = $1", [row.version_id]))[0];
    expect(v).toMatchObject({ content_state: "draft", index_state: "none" });
    expect(v.content).toContain("Chưa xác nhận");
    // HTML: script không được giữ lại
    const h = await lananh.post("/api/v1/imports/url", urlImport("https://docs.taki.demo/trang-html"), idem());
    expect(h.statusCode).toBe(202);
    await t.drain();
    const hv = (await t.db.tq<any>(T, "SELECT v.content FROM imports i JOIN document_versions v ON v.id = i.version_id WHERE i.id = $1", [h.json().data.import.id]))[0];
    expect(hv.content).toContain("Giờ mở cửa");
    expect(hv.content).not.toContain("alert");
  });
});

describe("AC08 nạp lại cùng Idempotency-Key", () => {
  it("cùng khoá + cùng nội dung → cùng kết quả, một đợt nạp, một job, không gửi thông báo lặp", async () => {
    const key = idem("ac08");
    const body = upload({ file_name: "quy-trinh-bao-luu.md", content_base64: b64("# Quy trình bảo lưu (thử AC08)\n\n## §1 Tiếp nhận\nHọc viên gửi yêu cầu bảo lưu qua CSKH; ghi rõ lý do.\n"), owner_id: "mem_hung", space_id: "sp_sales" });
    const a = await lananh.post("/api/v1/imports", body, key);
    expect(a.statusCode).toBe(202);
    const b = await lananh.post("/api/v1/imports", body, key);
    expect(b.statusCode).toBe(202);
    expect(b.headers["idempotent-replay"]).toBe("true");
    expect(b.json().data.import.id).toBe(a.json().data.import.id);
    const id = a.json().data.import.id;
    await t.drain();
    const c = await lananh.post("/api/v1/imports", body, key);
    expect(c.json()).toEqual(a.json());
    expect((await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM imports WHERE file_name = 'quy-trinh-bao-luu.md'"))[0].n).toBe(1);
    expect((await t.db.system.query<{ n: number }>("SELECT count(*)::int AS n FROM jobs WHERE kind = 'import.process' AND payload->>'import_id' = $1", [id])).rows[0].n).toBe(1);
    expect((await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM document_versions WHERE import_id = $1", [id]))[0].n).toBe(1);
    const ntf = await t.db.tq<{ kind: string; n: number }>(T, "SELECT kind, count(*)::int AS n FROM notifications WHERE member_id = 'mem_hung' AND object_id = $1 GROUP BY kind ORDER BY kind", [id]);
    expect(ntf).toEqual([{ kind: "import.assigned", n: 1 }, { kind: "import.ready", n: 1 }]);
    // Khoá chống lặp tầng HTTP hết hạn: khoá idempotency của đợt nạp ở DB vẫn trả đúng đợt cũ
    const ntfTotal = (await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM notifications WHERE object_id = $1", [id]))[0].n;
    await t.db.tq(T, "DELETE FROM idempotency_keys WHERE key LIKE $1", [`%:${key["idempotency-key"]}`]);
    const d = await lananh.post("/api/v1/imports", body, key);
    expect(d.statusCode).toBe(202);
    expect(d.json().data.replay).toBe(true);
    expect(d.json().data.import.id).toBe(id);
    expect((await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM notifications WHERE object_id = $1", [id]))[0].n).toBe(ntfTotal);
    // Cùng khoá, khác nội dung → 409
    const e = await lananh.post("/api/v1/imports", { ...body, classification: "restricted" }, key);
    expect(e.statusCode).toBe(409);
  });
});

describe("AC09 cùng hash khác ACL không hợp nhất quyền", () => {
  it("DUP-001: liên kết không đổi grant tài liệu chuẩn, không đổi ACL snapshot nguồn, provenance giữ nguyên", async () => {
    expect((await minhanh.get("/api/v1/duplicates")).statusCode).toBe(403);
    const list = (await lananh.get("/api/v1/duplicates")).json().data.items;
    const d1 = list.find((d: any) => d.code === "DUP-001");
    expect(d1).toMatchObject({ hash_equal: true, acl_differs: true, suggestion: "link", status: "open" });
    expect(d1.source.acl[0].subject).toBe("Tuấn");
    expect(d1.candidate.acl.length).toBeGreaterThan(0);
    const before = await grantIds("doc_kb002");
    const srcBefore = (await t.db.tq(T, "SELECT * FROM source_artifacts WHERE id = 'src_dup1'"))[0];
    expect((await minhanh.post("/api/v1/duplicates/dup_001/resolve", { decision: "link", reason: "Cùng nội dung", expected_version: 1 }, idem())).statusCode).toBe(403);
    expect((await lananh.post("/api/v1/duplicates/dup_001/resolve", { decision: "merge_acl", reason: "Gộp quyền", expected_version: 1 }, idem())).statusCode).toBe(422);
    const r = await lananh.post("/api/v1/duplicates/dup_001/resolve", { decision: "link", reason: "Cùng nội dung KB-002 v1; dùng bản chuẩn, quyền giữ riêng", expected_version: d1.row_version }, idem());
    expect(r.statusCode).toBe(200);
    expect(r.json().data).toMatchObject({ status: "linked", acl_changed: false });
    expect(await grantIds("doc_kb002")).toEqual(before);
    const srcAfter = (await t.db.tq(T, "SELECT * FROM source_artifacts WHERE id = 'src_dup1'"))[0];
    expect(srcAfter).toEqual(srcBefore);
    const row = (await t.db.tq<any>(T, "SELECT status, source_artifact_id, candidate_version_id, resolved_by FROM duplicate_candidates WHERE id = 'dup_001'"))[0];
    expect(row).toMatchObject({ status: "linked", source_artifact_id: "src_dup1", candidate_version_id: "ver_kb002_v1", resolved_by: "mem_lananh" });
    const again = await lananh.post("/api/v1/duplicates/dup_001/resolve", { decision: "keep_separate", reason: "Đổi ý giữ riêng", expected_version: d1.row_version + 1 }, idem());
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe("ALREADY_DECIDED");
  });
  it("nạp tệp cùng bytes với KB-002 v1 nhưng khác ACL: không tự gộp; giữ riêng tạo tài liệu với quyền riêng", async () => {
    const docsBefore = (await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM documents"))[0].n;
    const before = await grantIds("doc_kb002");
    const r = await lananh.post("/api/v1/imports", upload({ file_name: "sop-lead-ban-sao.md", content_base64: b64(CONTENT.KB002_V1), classification: "restricted", space_id: "sp_cskh", name: "SOP lead bản sao CSKH" }), idem());
    expect(r.statusCode).toBe(202);
    const id = r.json().data.import.id;
    await t.drain();
    const imp = (await lananh.get(`/api/v1/imports/${id}`)).json().data;
    expect(imp.state).toBe("review");
    expect(imp.document).toBeNull();
    expect(imp.duplicates[0].match_kind).toBe("same_hash");
    expect((await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM documents"))[0].n).toBe(docsBefore);
    const dup = (await lananh.get("/api/v1/duplicates")).json().data.items.find((d: any) => d.import?.id === id);
    expect(dup).toMatchObject({ acl_differs: true, hash_equal: true });
    expect(dup.decisions.dismiss.allowed).toBe(false);
    const k = await lananh.post(`/api/v1/duplicates/${dup.id}/resolve`, { decision: "keep_separate", reason: "Bản CSKH giữ riêng, quyền riêng", expected_version: dup.row_version }, idem());
    expect(k.statusCode).toBe(200);
    expect(k.json().data.import_state).toBe("ready");
    const newDoc = k.json().data.document_id;
    expect(newDoc).not.toBe("doc_kb002");
    const nd = (await t.db.tq<any>(T, "SELECT classification, space_id FROM documents WHERE id = $1", [newDoc]))[0];
    expect(nd).toMatchObject({ classification: "restricted", space_id: "sp_cskh" });
    const grants = await t.db.tq<{ subject_type: string }>(T, "SELECT subject_type FROM acl_grants WHERE resource_type = 'document' AND resource_id = $1", [newDoc]);
    expect(grants.every((g) => g.subject_type === "member")).toBe(true);
    expect(await grantIds("doc_kb002")).toEqual(before);
    // Người Sales đọc KB-002 nhưng KHÔNG đọc được bản riêng mức Hạn chế
    expect((await minhanh.get(`/api/v1/documents/${newDoc}/my-access`)).statusCode).toBe(404);
  });
});

describe("AC10 OCR thiếu ô bảng", () => {
  it("đánh dấu thiếu giữ trang + toạ độ, tóm tắt không tự điền; chưa xử lý thì không xác nhận được", async () => {
    const r = await lananh.get("/api/v1/imports/imp_001/extraction");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    const gap = d.gaps[0];
    expect(gap).toMatchObject({ field_label: "Thời hạn xử lý", page: 3, bbox: { x: 120, y: 340, w: 200, h: 40 }, status: "open", resolved_value: null });
    expect(d.sections.map((s: any) => s.text).join("\n")).toContain("[Không đọc được: Thời hạn xử lý]");
    expect(d.summary.join(" ")).toContain("Thiếu: Thời hạn xử lý (trang 3)");
    expect(d.permissions.confirm.allowed).toBe(false);
    expect(r.json().meta.completeness).toBe("partial");
    expect(d.checker.id).toBe("mem_lananh");
    const c = await lananh.post("/api/v1/imports/imp_001/confirm", { expected_version: d.import.row_version }, idem());
    expect(c.statusCode).toBe(422);
    expect(c.json().code).toBe("GATE_FAILED");
    expect(c.json().safe_context.missing[0].label).toContain("Thời hạn xử lý");
  });
  it("nhập tay cần người kiểm tra và bằng chứng; xác nhận áp vào bản nháp, không phát hành", async () => {
    const d = (await lananh.get("/api/v1/imports/imp_001/extraction")).json().data;
    const gap = d.gaps[0];
    // Nhân viên CSKH có quyền nạp nhưng không phải người kiểm tra → 403
    const m = await mai.post(`/api/v1/imports/imp_001/gaps/${gap.id}/resolve`, { action: "manual_value", value: "5 ngày làm việc", evidence_ref: "Bản giấy trang 3", expected_version: d.import.row_version }, idem());
    expect(m.statusCode).toBe(403);
    // Người ngoài phạm vi → 404
    expect((await minhanh.get("/api/v1/imports/imp_001/extraction")).statusCode).toBe(404);
    const noEvidence = await lananh.post(`/api/v1/imports/imp_001/gaps/${gap.id}/resolve`, { action: "manual_value", value: "5 ngày làm việc", expected_version: d.import.row_version }, idem());
    expect(noEvidence.statusCode).toBe(422);
    expect(noEvidence.json().field_errors.evidence_ref).toBeTruthy();
    const ok = await lananh.post(`/api/v1/imports/imp_001/gaps/${gap.id}/resolve`, { action: "manual_value", value: "5 ngày làm việc", evidence_ref: "Đối chiếu bản giấy trang 3, biên bản CSKH-2026-11", expected_version: d.import.row_version }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data).toMatchObject({ status: "resolved_manual", page: 3, bbox: { x: 120, y: 340, w: 200, h: 40 } });
    const g = (await t.db.tq<any>(T, "SELECT status, resolved_value, resolved_by, evidence_ref, page, bbox FROM extraction_gaps WHERE id = $1", [gap.id]))[0];
    expect(g).toMatchObject({ status: "resolved_manual", resolved_by: "mem_lananh", page: 3 });
    expect(g.evidence_ref).toContain("bản giấy");
    const d2 = (await lananh.get("/api/v1/imports/imp_001/extraction")).json().data;
    expect(d2.permissions.confirm.allowed).toBe(true);
    const c = await lananh.post("/api/v1/imports/imp_001/confirm", { expected_version: d2.import.row_version }, idem());
    expect(c.statusCode).toBe(200);
    const v = (await t.db.tq<any>(T, "SELECT content, content_state, processing_state, index_state FROM document_versions WHERE id = 'ver_kb007_v1'"))[0];
    expect(v).toMatchObject({ content_state: "draft", processing_state: "ready", index_state: "none" });
    expect(v.content).toContain("5 ngày làm việc (nhập tay, đối chiếu bản gốc:");
    expect(v.content).not.toContain("[[THIẾU");
    expect((await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM chunks WHERE document_id = 'doc_kb007'"))[0].n).toBe(0);
    expect((await t.db.tq<any>(T, "SELECT state FROM imports WHERE id = 'imp_001'"))[0].state).toBe("ready");
  });
  it("tệp nạp mới có ô thiếu: giữ đánh dấu khi chọn giữ thiếu, không đoán số", async () => {
    const text = "# Bảng phí dịch vụ (scan)\n\n<!-- trang 2 -->\n## §1 Phí bảo lưu\nMức phí: [[THIẾU: Mức phí bảo lưu | trang 2 | 40,220,180,30]]\n";
    const r = await lananh.post("/api/v1/imports", upload({ file_name: "bang-phi-scan.md", content_base64: b64(text), owner_id: "mem_lananh" }), idem());
    expect(r.statusCode).toBe(202);
    const id = r.json().data.import.id;
    await t.drain();
    const d = (await lananh.get(`/api/v1/imports/${id}/extraction`)).json().data;
    expect(d.import.state).toBe("review");
    expect(d.version.processing_state).toBe("needs_review");
    expect(d.gaps[0]).toMatchObject({ field_label: "Mức phí bảo lưu", page: 2, bbox: { x: 40, y: 220, w: 180, h: 30 } });
    const res = await lananh.post(`/api/v1/imports/${id}/gaps/${d.gaps[0].id}/resolve`, { action: "accept_missing", note: "Chờ bản gốc từ kế toán", expected_version: d.import.row_version }, idem());
    expect(res.statusCode).toBe(200);
    const d2 = (await lananh.get(`/api/v1/imports/${id}/extraction`)).json().data;
    expect((await lananh.post(`/api/v1/imports/${id}/confirm`, { expected_version: d2.import.row_version }, idem())).statusCode).toBe(200);
    const v = (await t.db.tq<any>(T, "SELECT content FROM document_versions WHERE id = $1", [d.version.id]))[0];
    expect(v.content).toContain("[[THIẾU: Mức phí bảo lưu");
    expect(v.content).not.toMatch(/Mức phí: \d/);
  });
});

describe("M06 theo dõi xử lý", () => {
  it("danh sách theo quyền: người quản trị tri thức thấy đợt nạp trong phạm vi; nhân viên không có vai trò nạp chỉ thấy đợt của mình", async () => {
    const la = (await lananh.get("/api/v1/imports?limit=100")).json();
    const codes = la.data.items.map((i: any) => i.code);
    expect(codes).toEqual(expect.arrayContaining(["IMP-001", "IMP-005"]));
    expect(la.data.attention_total).toBeGreaterThan(0);
    const imp5 = la.data.items.find((i: any) => i.code === "IMP-005");
    expect(imp5.state).toBe("quarantined");
    expect(imp5.actions.retry.allowed).toBe(false);
    const ma = (await minhanh.get("/api/v1/imports")).json();
    expect(ma.data.items).toEqual([]);
    expect(ma.page.total).toBe(0);
    // Bước có mã tác vụ
    expect(la.data.items.find((i: any) => i.code === "IMP-001").steps.every((s: any) => s.task_id)).toBe(true);
  });
  it("huỷ đợt nạp đang chờ ghi rõ artifact đã tạo; không huỷ được đợt đã cách ly", async () => {
    const r = await lananh.post("/api/v1/imports", upload({ file_name: "huy-thu.md", content_base64: b64("# Huỷ thử\n\n## §1 A\nNội dung huỷ thử khác biệt.\n") }), idem());
    const imp = r.json().data.import;
    const c = await lananh.post(`/api/v1/imports/${imp.id}/cancel`, { reason: "Nạp nhầm tệp", expected_version: imp.row_version }, idem());
    expect(c.statusCode).toBe(200);
    expect(c.json().data.artifacts_created).toContain("Bản gốc trong kho lưu trữ");
    await t.drain();
    const row = (await t.db.tq<any>(T, "SELECT state, document_id FROM imports WHERE id = $1", [imp.id]))[0];
    expect(row).toMatchObject({ state: "cancelled", document_id: null });
    const q = (await lananh.get("/api/v1/imports?state=quarantined")).json().data.items[0];
    const bad = await lananh.post(`/api/v1/imports/${q.id}/cancel`, { reason: "Thử huỷ", expected_version: q.row_version }, idem());
    expect(bad.statusCode).toBe(409);
  });
});

describe("M38 góp tri thức từ thực tế", () => {
  it("nháp riêng; ghi âm cần xác nhận thông báo; người duyệt chỉ thấy khi người góp chủ động gửi", async () => {
    const noConsent = await minhanh.post("/api/v1/contributions", { topic: "Ghi âm buổi tư vấn", kind: "audio" }, idem());
    expect(noConsent.statusCode).toBe(422);
    expect(noConsent.json().field_errors.audio_consent).toBeTruthy();
    const audio = await minhanh.post("/api/v1/contributions", { topic: "Ghi âm buổi tư vấn", kind: "audio", audio_consent: { acknowledged: true, notice_version: "TB-THU-AM-01" }, attachment_ref: "Ghi âm trên máy, chưa tải lên" }, idem());
    expect(audio.statusCode).toBe(201);
    expect(audio.json().data.audio_consent_at).toBeTruthy();
    const r = await minhanh.post("/api/v1/contributions", { topic: "Bổ sung FAQ tư vấn", kind: "text", body: "Cần câu trả lời chuẩn khi khách thiếu thông tin.", reviewer_id: "mem_hung", target_document_id: "doc_kb002" }, idem());
    expect(r.statusCode).toBe(201);
    const c = r.json().data;
    expect(c.status).toBe("private_draft");
    expect((await hung.get("/api/v1/contributions")).json().data.items.map((i: any) => i.id)).not.toContain(c.id);
    // Tài liệu ngoài quyền → 404
    expect((await minhanh.post("/api/v1/contributions", { topic: "Góp cho HR", kind: "text", body: "x", target_document_id: "doc_kb003" }, idem())).statusCode).toBe(404);
    const s = await minhanh.post(`/api/v1/contributions/${c.id}/submit`, { expected_version: c.row_version }, idem());
    expect(s.statusCode).toBe(200);
    expect(s.json().data.status).toBe("submitted");
    expect((await hung.get("/api/v1/contributions")).json().data.items.map((i: any) => i.id)).toContain(c.id);
    const n = await t.db.tq(T, "SELECT kind FROM notifications WHERE member_id = 'mem_hung' AND object_id = $1", [c.id]);
    expect(n.map((x) => x.kind)).toEqual(["contribution.submitted"]);
    expect((await minhanh.put(`/api/v1/contributions/${c.id}`, { topic: "Sửa sau khi gửi", kind: "text", body: "x", expected_version: 2 }, idem())).statusCode).toBe(409);
  });
});

describe("AC11 nguồn Drive đổi và mất quyền", () => {
  it("nội dung mới → bản ứng viên nháp, KHÔNG ghi đè bản đã duyệt; đồng bộ lại không tạo bản trùng", async () => {
    const cur = (await t.db.tq<any>(T, "SELECT content_hash, content_state FROM document_versions WHERE id = 'ver_kb004_v1'"))[0];
    const ptr = (await t.db.tq<any>(T, "SELECT version_id, revision FROM current_pointers WHERE document_id = 'doc_kb004'"))[0];
    expect((await minhanh.post("/api/v1/connectors/drive/simulate-change", { remote_file_id: "DRIVE-FILE-004", change: "content" }, idem())).statusCode).toBe(403);
    expect((await lananh.post("/api/v1/connectors/drive/simulate-change", { remote_file_id: "DRIVE-FILE-004", change: "content" }, idem())).statusCode).toBe(200);
    const s = await lananh.post("/api/v1/connectors/drive/sync", { remote_file_id: "DRIVE-FILE-004" }, idem());
    expect(s.statusCode).toBe(200);
    const res = s.json().data.results[0];
    expect(res.outcome).toBe("candidate_created");
    const vers = await t.db.tq<any>(T, "SELECT id, version_no, content_state, content_hash, content FROM document_versions WHERE document_id = 'doc_kb004' ORDER BY version_no");
    expect(vers.map((v) => v.content_state)).toEqual(["current", "draft"]);
    expect(vers[0].content_hash).toBe(cur.content_hash);
    expect(vers[1].id).toBe(res.candidate_version_id);
    expect(vers[1].content).toContain("mô phỏng r13");
    expect((await t.db.tq<any>(T, "SELECT version_id, revision FROM current_pointers WHERE document_id = 'doc_kb004'"))[0]).toEqual(ptr);
    const again = await lananh.post("/api/v1/connectors/drive/sync", { remote_file_id: "DRIVE-FILE-004" }, idem());
    expect(again.json().data.results[0].outcome).toBe("candidate_exists");
    expect((await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM document_versions WHERE document_id = 'doc_kb004'"))[0].n).toBe(2);
    // Người Sales vẫn đọc bản hiện hành v1 qua cổng
    expect((await minhanh.get("/api/v1/source/anc_kb004v1_s1")).statusCode).toBe(200);
    const imp = await t.db.tq<any>(T, "SELECT source_kind, state, version_id FROM imports WHERE idempotency_key = 'connector:drive:DRIVE-FILE-004:r13'");
    expect(imp[0]).toMatchObject({ source_kind: "connector", state: "ready", version_id: res.candidate_version_id });
  });
  it("webhook Drive: revision mới cập nhật bản ứng viên; sự kiện cũ đến muộn bị bỏ qua", async () => {
    const ev = { id: "evt_drive_g1_1", type: "FileChanged", merchant_account: "DRIVE-TAKI", data: { remote_file_id: "DRIVE-FILE-004", revision: "r14", content: "# Hướng dẫn giọng thương hiệu\n\n## §1 Giọng\nBản r14 từ webhook (mô phỏng).\n" } };
    expect((await t.webhook("drive", ev)).statusCode).toBe(202);
    await t.drain();
    const vers = await t.db.tq<any>(T, "SELECT content_state, content FROM document_versions WHERE document_id = 'doc_kb004' ORDER BY version_no");
    expect(vers.map((v) => v.content_state)).toEqual(["current", "draft"]);
    expect(vers[1].content).toContain("Bản r14 từ webhook");
    const stale = { ...ev, id: "evt_drive_g1_0", data: { remote_file_id: "DRIVE-FILE-004", revision: "r13", content: "cũ" } };
    expect((await t.webhook("drive", stale)).statusCode).toBe(202);
    await t.drain();
    const inbox = (await t.db.system.query<{ outcome: string }>("SELECT outcome FROM webhook_inbox WHERE event_id = 'evt_drive_g1_0'")).rows[0];
    expect(inbox.outcome).toBe("ignored_stale_revision");
    expect((await t.db.tq<any>(T, "SELECT content FROM document_versions WHERE document_id = 'doc_kb004' AND version_no = 2"))[0].content).toContain("r14");
  });
  it("mất quyền nguồn → chặn phục vụ ngay qua recordRevocation(source_access_lost); đồng bộ lại không thu hồi lặp", async () => {
    expect((await lananh.post("/api/v1/connectors/drive/simulate-change", { remote_file_id: "DRIVE-FILE-004", change: "access_lost" }, idem())).statusCode).toBe(200);
    const s = await lananh.post("/api/v1/connectors/drive/sync", { remote_file_id: "DRIVE-FILE-004" }, idem());
    expect(s.json().data.results[0].outcome).toBe("blocked");
    const rv = await t.db.tq<any>(T, "SELECT kind, document_id FROM revocations WHERE document_id = 'doc_kb004'");
    expect(rv.map((r) => r.kind)).toEqual(["source_access_lost"]);
    const src = await minhanh.get("/api/v1/source/anc_kb004v1_s1");
    expect(src.statusCode).toBe(403);
    expect(src.json().code).toBe("REVOKED");
    expect((await t.db.tq<any>(T, "SELECT serving_blocked_reason FROM documents WHERE id = 'doc_kb004'"))[0].serving_blocked_reason).toContain("Mất quyền đọc nguồn");
    const again = await lananh.post("/api/v1/connectors/drive/sync", { remote_file_id: "DRIVE-FILE-004" }, idem());
    expect(again.json().data.results[0].outcome).toBe("already_blocked");
    expect((await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM revocations WHERE document_id = 'doc_kb004'"))[0].n).toBe(1);
    const n = await t.db.tq(T, "SELECT kind FROM notifications WHERE member_id = 'mem_nam' AND kind = 'source.access_lost'");
    expect(n).toHaveLength(1);
    const lib = (await minhanh.get("/api/v1/library?limit=100")).json().data.items.find((i: any) => i.code === "KB-004");
    expect(lib.ai_readiness).not.toBe("ready");
  });
});
