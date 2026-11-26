/**
 * G2 · vòng đời tài liệu: đọc có nguồn (AC28), biên soạn xung đột (AC12), duyệt stale (AC13, AC37), tách tác giả (AC14),
 * phát hành hẹn ngày (AC15), chỉ mục lỗi (AC16), chuyển phiên bản nguyên tử (AC17), thu hồi khẩn cấp (AC18), phục hồi bản cũ (AC19),
 * báo lỗi tạo yêu cầu sửa (M40), so sánh đúng hai hash (M11).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";
import { buildGeneration, INDEX_FAILURE_SIMULATION } from "./lib/serving";

const T = "tn_taki";
const n = async (t: TestApp, sql: string, params: unknown[] = []) => Number((await t.db.tq<{ n: number }>(T, sql, params))[0].n);

/**
 * Chạy job nền. Job "maintenance:index.build" thành công trả `error: undefined` khiến runtime.finishJob gọi redact(undefined) (lỗi lõi, ghi ở
 * docs/notes/g2.md mục Cần ghép) nên test dựng chỉ mục bằng đúng hàm lõi buildGeneration rồi đánh dấu job, sau đó chạy các hàng đợi còn lại.
 */
async function drain(t: TestApp) {
  const jobs = await t.db.system.query<{ id: string; tenant_id: string; payload: { version_id: string } }>("SELECT id, tenant_id, payload FROM jobs WHERE queue = 'maintenance' AND kind = 'index.build' AND state = 'queued'");
  for (const j of jobs.rows) {
    const out = await t.db.tenantTx(j.tenant_id, (q) => buildGeneration(q, j.tenant_id, j.payload.version_id, t.clock.nowIso()));
    await t.db.system.query("UPDATE jobs SET state = $2, result = $3, updated_at = $4 WHERE id = $1", [j.id, out.state === "failed" ? "failed" : "done", JSON.stringify(out), t.clock.nowIso()]);
  }
  await t.drain();
}

describe("G2 · KB-002: đọc, biên soạn, duyệt, phát hành, thu hồi", () => {
  let t: TestApp;
  let hung: Agent;
  let la: Agent;
  let ma: Agent;
  let hashA = "";
  let newApprovalId = "";
  beforeAll(async () => {
    t = await createTestApp();
    hung = await t.login("hung@taki.demo");
    la = await t.login("lananh@taki.demo");
    ma = await t.login("minhanh@taki.demo");
  });
  afterAll(async () => {
    await t.close();
  });

  it("AC28: mở tài liệu chỉ ghi view_events, KHÔNG tạo xác nhận đọc hay kết quả đạt", async () => {
    const ack0 = await n(t, "SELECT count(*)::int AS n FROM acknowledgements");
    const res0 = await n(t, "SELECT count(*)::int AS n FROM assessment_results");
    const evt0 = await n(t, "SELECT count(*)::int AS n FROM reading_events WHERE member_id = 'mem_khoa'");
    const view0 = await n(t, "SELECT count(*)::int AS n FROM view_events WHERE member_id = 'mem_khoa'");
    const khoa = await t.login("khoa@taki.demo");
    const r = await khoa.get("/api/v1/documents/doc_kb002?channel=mobile");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.version.label).toBe("v1");
    expect(d.version.is_current).toBe(true);
    expect(d.version.content).toContain("Bước 02");
    expect(d.view_recorded).toBe(true);
    // Nhân viên không thấy bản đang chờ duyệt
    expect(d.versions.map((v: any) => v.label)).toEqual(["v1"]);
    expect(await n(t, "SELECT count(*)::int AS n FROM view_events WHERE member_id = 'mem_khoa'")).toBe(view0 + 1);
    expect(await n(t, "SELECT count(*)::int AS n FROM acknowledgements")).toBe(ack0);
    expect(await n(t, "SELECT count(*)::int AS n FROM assessment_results")).toBe(res0);
    expect(await n(t, "SELECT count(*)::int AS n FROM reading_events WHERE member_id = 'mem_khoa'")).toBe(evt0);
    const target = await t.db.tq<{ state: string }>(T, "SELECT state FROM reading_targets WHERE assignment_id = 'lr_001' AND member_id = 'mem_khoa'");
    expect(target[0].state).toBe("assigned");
  });

  it("M09: chủ sở hữu thấy phiên bản, hiệu lực, lượt duyệt, lịch sử phát hành, sẵn sàng AI", async () => {
    const d = (await hung.get("/api/v1/documents/doc_kb002")).json().data;
    expect(d.document.owner.display_name).toBe("Hùng");
    expect(d.document.review_due_at).toBe("2027-02-24");
    expect(d.versions.map((v: any) => v.label)).toEqual(["v2", "v1"]);
    expect(d.version.ai_readiness).toBe("ready");
    expect(d.version.effective_from).toBe("2026-11-23T17:00:00.000Z");
    expect(d.approvals.find((a: any) => a.code === "APR-001").state).toBe("pending");
    expect(d.releases.some((r: any) => r.version_label === "v1" && r.state === "current")).toBe(true);
    expect(d.working_version.label).toBe("v2");
    // Mở bản không hiện hành có cảnh báo rõ
    const v2 = (await hung.get("/api/v1/documents/doc_kb002?version=v2")).json();
    expect(v2.meta.warnings.join(" ")).toContain("KHÔNG phải bản hiện hành");
  });

  it("AC13: reviewer mở hash A; tác giả sửa thành hash B; duyệt với hash A → 409 APPROVAL_STALE, yêu cầu xem lại B", async () => {
    const a = (await hung.get("/api/v1/approvals/apr_kb002_v2")).json().data;
    hashA = a.approval.content_hash;
    expect(a.approval.can_decide).toBe(true);
    expect(a.content).toContain("cảnh báo cho trưởng nhóm");
    expect(a.diff.summary.modified).toBeGreaterThan(0);
    const draft = (await la.get("/api/v1/documents/doc_kb002/draft")).json().data;
    expect(draft.working.label).toBe("v2");
    expect(draft.working.revision).toBe(1);
    const save = await la.put("/api/v1/documents/doc_kb002/draft", { content: `${draft.working.content}\nGhi chú: cảnh báo gửi qua Workspace.\n`, base_revision: 1 }, idem());
    expect(save.statusCode).toBe(200);
    const s = save.json().data;
    expect(s.stale_approvals).toBe(1);
    expect(s.revision).toBe(2);
    expect(s.content_state).toBe("draft");
    expect(s.content_hash).not.toBe(hashA);
    const dec = await hung.post("/api/v1/approvals/apr_kb002_v2/decide", { decision: "approve", version_hash: hashA, reason: "Đồng ý" }, idem());
    expect(dec.statusCode).toBe(409);
    expect(dec.json().code).toBe("APPROVAL_STALE");
    const ap = await t.db.tq<{ state: string }>(T, "SELECT state FROM approvals WHERE id = 'apr_kb002_v2'");
    expect(ap[0].state).toBe("stale");
    const v = await t.db.tq<{ content_state: string }>(T, "SELECT content_state FROM document_versions WHERE id = 'ver_kb002_v2'");
    expect(v[0].content_state).toBe("draft");
    expect(await n(t, "SELECT count(*)::int AS n FROM outbox_events WHERE type = 'VersionApproved' AND aggregate_id = 'ver_kb002_v2'")).toBe(0);
    const again = (await hung.get("/api/v1/approvals/apr_kb002_v2")).json();
    expect(again.data.approval.stale).toBe(true);
    expect(again.data.approval.can_decide).toBe(false);
    expect(again.data.current.content_hash).toBe(s.content_hash);
    expect(again.meta.warnings.join(" ")).toContain("hết hiệu lực");
  });

  it("AC12: hai người cùng base revision lưu hai bản khác → một bên 409, cả hai nháp được giữ để đối chiếu", async () => {
    const base = (await la.get("/api/v1/documents/doc_kb002/draft")).json().data.working;
    expect(base.revision).toBe(2);
    const r1 = await la.put("/api/v1/documents/doc_kb002/draft", { content: `${base.content}Bản của Lan Anh.\n`, base_revision: 2 }, idem());
    const r2 = await hung.put("/api/v1/documents/doc_kb002/draft", { content: `${base.content}Bản của Hùng.\n`, base_revision: 2 }, idem());
    expect(r1.statusCode).toBe(200);
    expect(r1.json().data.revision).toBe(3);
    expect(r2.statusCode).toBe(409);
    expect(r2.json().code).toBe("VERSION_CONFLICT");
    expect(r2.json().current_version).toBe(3);
    const rows = await t.db.tq<{ outcome: string; saved_by: string; content: string; revision: number; base_revision: number }>(T, "SELECT outcome, saved_by, content, revision, base_revision FROM draft_revisions WHERE version_id = 'ver_kb002_v2' AND base_revision = 2");
    expect(rows.find((r) => r.outcome === "saved")?.content).toContain("Bản của Lan Anh");
    const conflict = rows.find((r) => r.outcome === "conflict");
    expect(conflict?.saved_by).toBe("mem_hung");
    expect(conflict?.content).toContain("Bản của Hùng");
    // Không ghi đè im lặng: nội dung hiện tại là bản đã lưu trước
    const cur = await t.db.tq<{ content: string }>(T, "SELECT content FROM document_versions WHERE id = 'ver_kb002_v2'");
    expect(cur[0].content).toContain("Bản của Lan Anh");
    expect(cur[0].content).not.toContain("Bản của Hùng");
    // Màn biên soạn hiển thị bản xung đột để đối chiếu
    const draft = (await la.get("/api/v1/documents/doc_kb002/draft")).json().data;
    expect(draft.revisions.some((r: any) => r.outcome === "conflict" && r.content.includes("Bản của Hùng"))).toBe(true);
    // Hợp nhất bằng If-Match (ETag) đúng revision hiện tại
    const merged = await la.put("/api/v1/documents/doc_kb002/draft", { content: `${base.content}Bản của Lan Anh.\nBản của Hùng.\n` }, { ...idem(), "if-match": "\"3\"" });
    expect(merged.statusCode).toBe(200);
    expect(merged.json().data.revision).toBe(4);
    // Thiếu khoá chống lặp hoặc thiếu revision → từ chối
    expect((await la.put("/api/v1/documents/doc_kb002/draft", { content: "x", base_revision: 4 })).statusCode).toBe(422);
    expect((await la.put("/api/v1/documents/doc_kb002/draft", { content: "x" }, idem())).statusCode).toBe(422);
  });

  it("AC37: quyết định với hash cũ sau khi có bản mới bị từ chối, không có hàng đợi tự duyệt; tải lại rồi quyết định mới", async () => {
    const w = (await la.get("/api/v1/documents/doc_kb002/draft")).json().data.working;
    const sub = await la.post(`/api/v1/versions/${w.id}/submit`, { content_hash: w.content_hash, reviewers: ["mem_hung"] }, idem());
    expect(sub.statusCode).toBe(202);
    newApprovalId = sub.json().data.approval_id;
    // Người duyệt mất mạng khi đang xem hash A, có mạng lại và bấm duyệt với hash cũ
    const offline = await hung.post(`/api/v1/approvals/${newApprovalId}/decide`, { decision: "approve", version_hash: hashA, reason: "Duyệt sau khi có mạng" }, idem());
    expect(offline.statusCode).toBe(409);
    expect(offline.json().code).toBe("APPROVAL_STALE");
    expect(offline.json().safe_context.expected_hash).toBe(w.content_hash);
    const old = await hung.post("/api/v1/approvals/apr_kb002_v2/decide", { decision: "approve", version_hash: hashA, reason: "Duyệt lại bản cũ" }, idem());
    expect(old.statusCode).toBe(409);
    expect(old.json().code).toBe("APPROVAL_STALE");
    await drain(t);
    const st = await t.db.tq<{ state: string }>(T, "SELECT state FROM approvals WHERE id = $1", [newApprovalId]);
    expect(st[0].state).toBe("pending");
    expect((await t.db.tq<{ content_state: string }>(T, "SELECT content_state FROM document_versions WHERE id = 'ver_kb002_v2'"))[0].content_state).toBe("in_review");
    expect(await n(t, "SELECT count(*)::int AS n FROM approval_decisions WHERE approval_id = $1 AND outcome = 'rejected_stale'", [newApprovalId])).toBe(1);
    expect(await n(t, "SELECT count(*)::int AS n FROM outbox_events WHERE type = 'VersionApproved' AND aggregate_id = 'ver_kb002_v2'")).toBe(0);
    // Tải lại bản mới và quyết định mới
    const fresh = (await hung.get(`/api/v1/approvals/${newApprovalId}`)).json().data;
    expect(fresh.approval.content_hash).toBe(w.content_hash);
    expect(fresh.approval.can_decide).toBe(true);
    const ok = await hung.post(`/api/v1/approvals/${newApprovalId}/decide`, { decision: "approve", version_hash: fresh.approval.content_hash, reason: "Đúng nội dung và phạm vi" }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.state).toBe("approved");
    expect((await t.db.tq<{ content_state: string }>(T, "SELECT content_state FROM document_versions WHERE id = 'ver_kb002_v2'"))[0].content_state).toBe("approved");
  });

  it("AC15: bản đã duyệt hẹn ngày mai → hôm nay vẫn phục vụ v1; người không có quyền không thấy bản tương lai", async () => {
    const tomorrow = "2026-11-25T01:00:00.000Z"; // 08:00 ngày 25/11/2026 giờ Việt Nam
    const pv = (await hung.get(`/api/v1/releases/preview?version_id=ver_kb002_v2&effective_from=${encodeURIComponent(tomorrow)}&predecessor=ver_kb002_v1&organization_ids=org_sales`)).json().data;
    expect(pv.ok).toBe(true);
    expect(pv.immediate).toBe(false);
    expect(pv.effective_local).toBe("25/11/2026 08:00");
    expect(pv.impact.runs.some((r: any) => r.code === "RUN-001" && r.uses_version)).toBe(true);
    const bad = await hung.post("/api/v1/releases", { version_id: "ver_kb002_v2", scope: { organization_ids: ["org_sales"] }, effective_from: tomorrow, predecessor: null }, idem());
    expect(bad.statusCode).toBe(409);
    expect(bad.json().code).toBe("RELEASE_OVERLAP");
    expect((await ma.post("/api/v1/releases", { version_id: "ver_kb002_v2", scope: {}, effective_from: tomorrow, predecessor: "ver_kb002_v1" }, idem())).statusCode).toBe(403);
    const rel = await hung.post("/api/v1/releases", { version_id: "ver_kb002_v2", scope: { organization_ids: ["org_sales"] }, effective_from: tomorrow, predecessor: "ver_kb002_v1" }, idem());
    expect(rel.statusCode).toBe(202);
    expect(rel.json().data.state).toBe("scheduled");
    const stored = await t.db.tq<{ effective_from: Date; source_timezone: string; state: string }>(T, "SELECT effective_from, source_timezone, state FROM releases WHERE id = $1", [rel.json().data.release_id]);
    expect(new Date(stored[0].effective_from).toISOString()).toBe(tomorrow);
    expect(stored[0].source_timezone).toBe("Asia/Ho_Chi_Minh");
    const overlap = await hung.post("/api/v1/releases", { version_id: "ver_kb002_v2", scope: { organization_ids: ["org_sales"] }, effective_from: tomorrow, predecessor: "ver_kb002_v1" }, idem());
    expect(overlap.statusCode).toBe(409);
    expect(overlap.json().code).toBe("RELEASE_OVERLAP");
    await drain(t); // dựng sẵn chỉ mục v2 (chưa phục vụ)
    const d = (await ma.get("/api/v1/documents/doc_kb002")).json().data;
    expect(d.version.label).toBe("v1");
    expect(d.version.is_current).toBe(true);
    expect(d.versions.map((v: any) => v.label)).toEqual(["v1"]);
    expect((await ma.get("/api/v1/documents/doc_kb002?version=ver_kb002_v2")).statusCode).toBe(404);
    expect((await ma.get("/api/v1/documents/doc_kb002/versions")).json().data.map((v: any) => v.label)).toEqual(["v1"]);
    const relMa = (await ma.get("/api/v1/releases")).json().data;
    expect(relMa.releases.some((r: any) => r.state === "scheduled")).toBe(false);
    expect(relMa.candidates).toHaveLength(0);
    expect((await ma.get("/api/v1/documents/doc_kb002/compare?a=v1&b=v2")).statusCode).toBe(404);
    const src = await ma.get("/api/v1/source/anc_kb002v1_s3");
    expect(src.statusCode).toBe(200);
    expect(src.json().data.stale).toBe(false);
    expect((await t.db.tq<{ version_id: string }>(T, "SELECT version_id FROM current_pointers WHERE document_id = 'doc_kb002'"))[0].version_id).toBe("ver_kb002_v1");
    const relHung = (await hung.get("/api/v1/releases")).json().data;
    expect(relHung.releases.some((r: any) => r.state === "scheduled" && r.version_label === "v2")).toBe(true);
  });

  it("AC17: đến hạn → đúng một bản hiện hành theo phạm vi; v1 Đã thay thế; không ghép chunk v1 với v2", async () => {
    t.clock.advance(24 * 60);
    // Phiên đăng nhập hết hạn sau một ngày không hoạt động: đăng nhập lại
    hung = await t.login("hung@taki.demo");
    ma = await t.login("minhanh@taki.demo");
    const d = (await ma.get("/api/v1/documents/doc_kb002")).json().data;
    expect(d.version.label).toBe("v2");
    expect(d.version.is_current).toBe(true);
    expect(d.version.ai_readiness).toBe("ready");
    expect(await n(t, "SELECT count(*)::int AS n FROM releases WHERE document_id = 'doc_kb002' AND state = 'current'")).toBe(1);
    const states = await t.db.tq<{ id: string; content_state: string }>(T, "SELECT id, content_state FROM document_versions WHERE document_id = 'doc_kb002' ORDER BY version_no");
    expect(states.map((s) => s.content_state)).toEqual(["superseded", "current"]);
    const ptr = (await t.db.tq<{ version_id: string; serving_generation_id: string }>(T, "SELECT version_id, serving_generation_id FROM current_pointers WHERE document_id = 'doc_kb002'"))[0];
    expect(ptr.version_id).toBe("ver_kb002_v2");
    expect(ptr.serving_generation_id).toBeTruthy();
    const vs = await t.db.tq<{ version_id: string }>(T, "SELECT DISTINCT version_id FROM chunks WHERE generation_id = $1", [ptr.serving_generation_id]);
    expect(vs.map((v) => v.version_id)).toEqual(["ver_kb002_v2"]);
    expect((await t.db.tq<{ state: string }>(T, "SELECT state FROM index_generations WHERE id = 'gen_kb002_v1'"))[0].state).toBe("retired");
    const old = (await ma.get("/api/v1/documents/doc_kb002?version=ver_kb002_v1")).json();
    expect(old.data.version.content_state).toBe("superseded");
    expect(old.meta.warnings.join(" ")).toContain("KHÔNG phải bản hiện hành");
  });

  it("AC18: thu hồi bởi người có grant revoke → cổng chặn ngay, job dọn bất đồng bộ có đối soát", async () => {
    expect((await ma.post("/api/v1/documents/doc_kb002/revoke", { reason: "Thử thu hồi khi không có quyền", scope: {}, expected_version: "ver_kb002_v2" }, idem())).statusCode).toBe(403);
    const pv = (await hung.get("/api/v1/documents/doc_kb002/revoke-preview")).json().data;
    expect(pv.can_revoke).toBe(true);
    expect(pv.current_version.label).toBe("v2");
    expect(pv.impact.readings.some((r: any) => r.code === "LR-001")).toBe(true);
    expect(pv.impact.bundles.some((b: any) => b.code === "BUNDLE-SALES-01")).toBe(true);
    expect(pv.access).toContain("Đơn vị Đội Sales");
    const stale = await hung.post("/api/v1/documents/doc_kb002/revoke", { reason: "Phát hiện sai quy định bàn giao", scope: {}, expected_version: "ver_kb002_v1" }, idem());
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe("VERSION_CONFLICT");
    const rv = await hung.post("/api/v1/documents/doc_kb002/revoke", { reason: "Phát hiện sai quy định bàn giao", scope: { organization_ids: ["org_sales"] }, expected_version: "ver_kb002_v2" }, idem());
    expect(rv.statusCode).toBe(200);
    expect(rv.json().data.serving).toBe("blocked");
    // Cổng chặn NGAY, trước khi job dọn chạy
    const cl0 = await t.db.tq<{ state: string }>(T, "SELECT state FROM cleanup_jobs WHERE id = $1", [rv.json().data.cleanup_job_id]);
    expect(cl0[0].state).toBe("queued");
    expect(await n(t, "SELECT count(*)::int AS n FROM chunks WHERE version_id = 'ver_kb002_v2'")).toBeGreaterThan(0);
    const src = await ma.get("/api/v1/source/anc_kb002_v2_s3");
    expect(src.statusCode).toBe(403);
    expect(src.json().code).toBe("REVOKED");
    const d = (await ma.get("/api/v1/documents/doc_kb002")).json().data;
    expect(d.version.content).toBeNull();
    expect(d.version.content_withheld_reason).toContain("thu hồi");
    expect(d.view_recorded).toBe(false);
    await drain(t);
    const cl = await t.db.tq<{ state: string; reconciliation: any }>(T, "SELECT state, reconciliation FROM cleanup_jobs WHERE id = $1", [rv.json().data.cleanup_job_id]);
    expect(cl[0].state).toBe("done");
    expect(cl[0].reconciliation.remaining_chunks).toBe(0);
    expect(await n(t, "SELECT count(*)::int AS n FROM chunks WHERE version_id = 'ver_kb002_v2'")).toBe(0);
    // Không thế hệ chỉ mục nào của tài liệu còn phục vụ (v1 đã nghỉ, v2 đã xoá)
    expect(await n(t, "SELECT count(*)::int AS n FROM index_generations WHERE document_id = 'doc_kb002' AND state = 'serving'")).toBe(0);
    expect(await n(t, "SELECT count(*)::int AS n FROM outbox_events WHERE type = 'DocumentRevoked' AND aggregate_id = 'doc_kb002'")).toBe(1);
    expect(await n(t, "SELECT count(*)::int AS n FROM audit_events WHERE action = 'document.revoked' AND object_id = 'doc_kb002'")).toBe(1);
    const list = (await hung.get("/api/v1/releases")).json().data;
    expect(list.revocations[0].cleanup.state).toBe("done");
  });
});

describe("G2 · KB-005: chỉ mục lỗi (AC16) và phục hồi bản cũ qua duyệt + phát hành mới (AC19)", () => {
  let t: TestApp;
  let la: Agent;
  let huong: Agent;
  let ma: Agent;
  let v2 = "";
  beforeAll(async () => {
    t = await createTestApp();
    la = await t.login("lananh@taki.demo");
    huong = await t.login("huong@taki.demo");
    ma = await t.login("minhanh@taki.demo");
  });
  afterAll(async () => {
    if (v2) INDEX_FAILURE_SIMULATION.delete(v2);
    await t.close();
  });

  async function submitAndApprove(versionId: string) {
    const w = (await la.get("/api/v1/documents/doc_kb005/draft")).json().data.working;
    expect(w.id).toBe(versionId);
    const sub = await la.post(`/api/v1/versions/${versionId}/submit`, { content_hash: w.content_hash, reviewers: ["mem_huong"] }, idem());
    expect(sub.statusCode).toBe(202);
    const apr = (await huong.get(`/api/v1/approvals/${sub.json().data.approval_id}`)).json().data;
    expect(apr.approval.can_decide).toBe(true);
    const dec = await huong.post(`/api/v1/approvals/${apr.approval.id}/decide`, { decision: "approve", version_hash: apr.approval.content_hash, reason: "Đúng phạm vi và thẩm quyền" }, idem());
    expect(dec.statusCode).toBe(200);
  }

  it("AC16: phát hành khi chỉ mục lỗi → có hiệu lực nhưng AI chưa sẵn sàng, không trộn chunk của v1", async () => {
    const c = await la.post("/api/v1/documents/doc_kb005/versions", { change_reason: "Làm rõ phạm vi mức Hạn chế (CR-001)" }, idem());
    expect(c.statusCode).toBe(201);
    v2 = c.json().data.version_id;
    expect(c.json().data.label).toBe("v2");
    // Chỉ một bản đang biên soạn
    expect((await la.post("/api/v1/documents/doc_kb005/versions", { change_reason: "Tạo thêm bản nháp" }, idem())).statusCode).toBe(409);
    const w = (await la.get("/api/v1/documents/doc_kb005/draft")).json().data.working;
    const save = await la.put("/api/v1/documents/doc_kb005/draft", { content: w.content.replace("Các mức gồm", "Bốn mức gồm"), base_revision: w.revision }, idem());
    expect(save.statusCode).toBe(200);
    INDEX_FAILURE_SIMULATION.add(v2);
    await submitAndApprove(v2);
    await drain(t);
    expect((await t.db.tq<{ index_state: string }>(T, "SELECT index_state FROM document_versions WHERE id = $1", [v2]))[0].index_state).toBe("failed");
    const noPred = await huong.post("/api/v1/releases", { version_id: v2, scope: { organization_ids: ["org_company"] }, effective_from: t.clock.nowIso(), predecessor: null }, idem());
    expect(noPred.json().code).toBe("RELEASE_OVERLAP");
    const rel = await huong.post("/api/v1/releases", { version_id: v2, scope: { organization_ids: ["org_company"] }, effective_from: t.clock.nowIso(), predecessor: "ver_kb005_v1" }, idem());
    expect(rel.statusCode).toBe(202);
    expect(rel.json().data.state).toBe("current");
    expect(rel.json().data.ai_ready).toBe(false);
    const d = (await ma.get("/api/v1/documents/doc_kb005")).json().data;
    expect(d.version.id).toBe(v2);
    expect(d.version.is_current).toBe(true);
    expect(d.version.ai_readiness).toBe("index_failed");
    const ptr = (await t.db.tq<{ version_id: string; serving_generation_id: string | null }>(T, "SELECT version_id, serving_generation_id FROM current_pointers WHERE document_id = 'doc_kb005'"))[0];
    expect(ptr.version_id).toBe(v2);
    expect(ptr.serving_generation_id).toBeNull();
    expect(await n(t, "SELECT count(*)::int AS n FROM index_generations WHERE document_id = 'doc_kb005' AND state = 'serving'")).toBe(0);
    expect((await t.db.tq<{ state: string }>(T, "SELECT state FROM index_generations WHERE id = 'gen_kb005_v1'"))[0].state).toBe("retired");
    expect((await t.db.tq<{ content_state: string }>(T, "SELECT content_state FROM document_versions WHERE id = 'ver_kb005_v1'"))[0].content_state).toBe("superseded");
    const rl = (await huong.get("/api/v1/releases")).json().data;
    expect(rl.releases.find((r: any) => r.document.code === "KB-005" && r.state === "current").ai_readiness).toBe("index_failed");
    INDEX_FAILURE_SIMULATION.delete(v2);
  });

  it("AC19: v2 lỗi bị thu hồi, phục hồi v1 → phiên bản MỚI qua duyệt + phát hành mới; không xoá audit, không hạ số version", async () => {
    const rv = await huong.post("/api/v1/documents/doc_kb005/revoke", { reason: "Bản v2 lỗi chỉ mục và sai phạm vi", scope: {}, expected_version: v2 }, idem());
    expect(rv.statusCode).toBe(200);
    expect((await ma.get("/api/v1/source/anc_kb005v1_s2")).statusCode).toBe(403);
    const audit0 = await n(t, "SELECT count(*)::int AS n FROM audit_events");
    const approvals0 = await n(t, "SELECT count(*)::int AS n FROM approvals a JOIN document_versions v ON v.id = a.object_id WHERE v.document_id = 'doc_kb005'");
    // Không phục hồi từ bản đã thu hồi
    expect((await la.post("/api/v1/documents/doc_kb005/restore-version", { from_version_id: v2, reason: "Dùng lại bản lỗi" }, idem())).statusCode).toBe(409);
    const r = await la.post("/api/v1/documents/doc_kb005/restore-version", { from_version_id: "ver_kb005_v1", reason: "Dùng lại chính sách v1 trong lúc sửa v2" }, idem());
    expect(r.statusCode).toBe(201);
    const v3 = r.json().data;
    expect(v3.label).toBe("v3");
    expect(v3.version_no).toBe(3);
    expect(v3.restored_from_version_id).toBe("ver_kb005_v1");
    const rows = await t.db.tq<{ id: string; version_no: number; content_state: string; content: string }>(T, "SELECT id, version_no, content_state, content FROM document_versions WHERE document_id = 'doc_kb005' ORDER BY version_no");
    expect(rows.map((x) => [x.version_no, x.content_state])).toEqual([[1, "superseded"], [2, "revoked"], [3, "draft"]]);
    expect(rows[2].content).toBe(rows[0].content);
    // Bản phục hồi phải qua duyệt
    const early = await huong.post("/api/v1/releases", { version_id: v3.version_id, scope: {}, effective_from: t.clock.nowIso(), predecessor: null }, idem());
    expect(early.statusCode).toBe(422);
    expect(early.json().code).toBe("GATE_FAILED");
    await submitAndApprove(v3.version_id);
    await drain(t);
    const rel = await huong.post("/api/v1/releases", { version_id: v3.version_id, scope: { organization_ids: ["org_company"] }, effective_from: t.clock.nowIso(), predecessor: null }, idem());
    expect(rel.statusCode).toBe(202);
    expect(rel.json().data.state).toBe("current");
    expect(rel.json().data.ai_ready).toBe(true);
    expect(rel.json().data.serving_unblocked).toBe(true);
    const d = (await ma.get("/api/v1/documents/doc_kb005")).json().data;
    expect(d.version.label).toBe("v3");
    expect(d.version.ai_readiness).toBe("ready");
    expect(d.version.content).toContain("Các mức gồm");
    const restoreRel = await t.db.tq<{ is_restore: boolean; state: string }>(T, "SELECT is_restore, state FROM releases WHERE version_id = $1", [v3.version_id]);
    expect(restoreRel[0]).toEqual({ is_restore: true, state: "current" });
    // Bản thu hồi vẫn bị chặn; lịch sử và số version giữ nguyên
    const old = (await ma.get(`/api/v1/documents/doc_kb005?version=${v2}`)).json().data;
    expect(old.version.content).toBeNull();
    expect(await n(t, "SELECT max(version_no)::int AS n FROM document_versions WHERE document_id = 'doc_kb005'")).toBe(3);
    expect(await n(t, "SELECT count(*)::int AS n FROM audit_events")).toBeGreaterThan(audit0);
    expect(await n(t, "SELECT count(*)::int AS n FROM audit_events WHERE action = 'document.revoked' AND object_id = 'doc_kb005'")).toBe(1);
    expect(await n(t, "SELECT count(*)::int AS n FROM audit_events WHERE action = 'version.restore_draft'")).toBe(1);
    expect(await n(t, "SELECT count(*)::int AS n FROM approvals a JOIN document_versions v ON v.id = a.object_id WHERE v.document_id = 'doc_kb005'")).toBe(approvals0 + 1);
    expect(await n(t, "SELECT count(*)::int AS n FROM revocations WHERE document_id = 'doc_kb005'")).toBe(1);
  });
});

describe("G2 · tách tác giả (AC14), so sánh hai hash (M11), báo lỗi (M40), metadata, quyền", () => {
  let t: TestApp;
  let hung: Agent;
  let ma: Agent;
  beforeAll(async () => {
    t = await createTestApp();
    hung = await t.login("hung@taki.demo");
    ma = await t.login("minhanh@taki.demo");
  });
  afterAll(async () => {
    await t.close();
  });

  it("M11: so sánh đúng hai hash theo mục §, nêu lý do, người đề nghị và phạm vi ảnh hưởng", async () => {
    const r = await hung.get("/api/v1/documents/doc_kb002/compare?a=ver_kb002_v1&b=ver_kb002_v2");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    const s3 = d.sections.find((s: any) => s.path === "§3");
    expect(s3.change).toBe("modified");
    expect(s3.paragraphs.find((p: any) => p.kind === "modified").added_sentences.join(" ")).toContain("cảnh báo cho trưởng nhóm");
    expect(d.summary.modified).toBe(1);
    expect(d.reason).toContain("cảnh báo trưởng nhóm");
    expect(d.requested_by.display_name).toBe("Lan Anh");
    expect(d.impact.runs.find((x: any) => x.code === "RUN-001").uses_version).toBe(true);
    const bad = await hung.get(`/api/v1/documents/doc_kb002/compare?a=ver_kb002_v1&b=ver_kb002_v2&b_hash=sha256:${"0".repeat(64)}`);
    expect(bad.statusCode).toBe(409);
    expect(bad.json().code).toBe("CONTENT_HASH_MISMATCH");
  });

  it("Quyền: admin kỹ thuật không thấy hàng chờ duyệt, không duyệt được", async () => {
    const huy = await t.login("huy@taki.demo");
    expect((await huy.get("/api/v1/approvals?view=all")).json().data.items).toHaveLength(0);
    expect((await huy.get("/api/v1/approvals/apr_kb002_v2")).statusCode).toBe(404);
    expect((await huy.post("/api/v1/approvals/apr_kb002_v2/decide", { decision: "approve", version_hash: "x", reason: "thử" }, idem())).statusCode).toBe(403);
    const list = (await hung.get("/api/v1/approvals")).json().data;
    expect(list.items.map((i: any) => i.code)).toEqual(["APR-001"]);
    expect(list.counts.todo).toBe(1);
  });

  it("AC14: người có vai trò reviewer tự soạn SOP rồi gọi thẳng API approve → từ chối ở máy chủ", async () => {
    const a = (await hung.get("/api/v1/approvals/apr_kb002_v2")).json().data.approval;
    const rc = await hung.post("/api/v1/approvals/apr_kb002_v2/decide", { decision: "request_changes", version_hash: a.content_hash, reason: "Bổ sung vai trò người nhận" }, idem());
    expect(rc.statusCode).toBe(200);
    expect(rc.json().data.state).toBe("changes_requested");
    const w = (await hung.get("/api/v1/documents/doc_kb002/draft")).json().data.working;
    expect(w.content_state).toBe("draft");
    const save = await hung.put("/api/v1/documents/doc_kb002/draft", { content: `${w.content}Người nhận bàn giao phải có vai trò Sales còn hiệu lực.\n`, base_revision: w.revision }, idem());
    expect(save.statusCode).toBe(200);
    const hash = save.json().data.content_hash;
    // Chặn ngay khi gửi: tự chọn mình làm người duyệt
    const self = await hung.post("/api/v1/versions/ver_kb002_v2/submit", { content_hash: hash, reviewers: ["mem_hung"] }, idem());
    expect(self.statusCode).toBe(403);
    expect(self.json().code).toBe("SEGREGATION_VIOLATION");
    // Người duyệt khác phải có grant review (thiết lập cho tình huống thử)
    const noGrant = await hung.post("/api/v1/versions/ver_kb002_v2/submit", { content_hash: hash, reviewers: ["mem_trung"] }, idem());
    expect(noGrant.statusCode).toBe(422);
    await t.db.tq(T, "INSERT INTO acl_grants (id, tenant_id, subject_type, subject_id, resource_type, resource_id, action, effect, reason, granted_by, granted_at, policy_epoch) VALUES ('acl_t_trung_review', $1, 'member', 'mem_trung', 'document', 'doc_kb002', 'review', 'allow', 'Thử AC14', 'mem_lananh', now(), 1)", [T]);
    const sub = await hung.post("/api/v1/versions/ver_kb002_v2/submit", { content_hash: hash, reviewers: ["mem_trung"] }, idem());
    expect(sub.statusCode).toBe(202);
    const aid = sub.json().data.approval_id;
    // Gọi thẳng API approve (bỏ qua giao diện)
    const direct = await hung.post(`/api/v1/approvals/${aid}/decide`, { decision: "approve", version_hash: hash, reason: "Tự duyệt" }, idem());
    expect(direct.statusCode).toBe(403);
    expect(direct.json().code).toBe("SEGREGATION_VIOLATION");
    expect((await t.db.tq<{ state: string }>(T, "SELECT state FROM approvals WHERE id = $1", [aid]))[0].state).toBe("pending");
    expect(await n(t, "SELECT count(*)::int AS n FROM approval_decisions WHERE approval_id = $1 AND outcome = 'rejected_policy' AND decided_by = 'mem_hung'", [aid])).toBe(1);
    expect(await n(t, "SELECT count(*)::int AS n FROM audit_events WHERE action = 'approval.self_approve_denied' AND object_id = $1", [aid])).toBe(1);
    const view = (await hung.get(`/api/v1/approvals/${aid}`)).json().data.approval;
    expect(view.can_decide).toBe(false);
    expect(view.decide_blocked_reason).toContain("Tác giả không tự duyệt");
    // Người duyệt hợp lệ vẫn quyết định được
    const trung = await t.login("trung@taki.demo");
    const ok = await trung.post(`/api/v1/approvals/${aid}/decide`, { decision: "approve", version_hash: hash, reason: "Đúng thẩm quyền" }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.state).toBe("approved");
  });

  it("M40: báo lỗi nghiêm trọng tạo yêu cầu sửa + việc cho chủ sở hữu quyết định thu hồi; không sửa trực tiếp; chống lặp", async () => {
    const hash0 = (await t.db.tq<{ content_hash: string }>(T, "SELECT content_hash FROM document_versions WHERE id = 'ver_kb005_v1'"))[0].content_hash;
    const secs = (await ma.get("/api/v1/documents/doc_kb005/sections")).json().data;
    const s2 = secs.sections.find((s: any) => s.path === "§2");
    expect(s2.anchor_id).toBe("anc_kb005v1_s2");
    const key = idem();
    const body = { document_id: "doc_kb005", anchor_id: s2.anchor_id, kind: "risk", severity: "critical", description: "Đoạn §2 có thể khiến tài liệu dự án bị gắn sai mức bảo mật", evidence: "Ghi chú họp Sales 24/11 (minh hoạ)", channel: "mobile" };
    const r = await ma.post("/api/v1/change-requests", body, key);
    expect(r.statusCode).toBe(201);
    const cr = r.json().data;
    expect(cr.owner.id).toBe("mem_lananh");
    expect(cr.revoke_decision_by_owner).toBe(true);
    expect(cr.document_changed).toBe(false);
    expect(cr.section_label).toBe("§2 · Bốn mức phân loại");
    const again = await ma.post("/api/v1/change-requests", body, key);
    expect(again.json().data.id).toBe(cr.id);
    expect(await n(t, "SELECT count(*)::int AS n FROM change_requests WHERE requested_by = 'mem_minhanh' AND document_id = 'doc_kb005' AND severity = 'critical'")).toBe(1);
    const task = await t.db.tq<{ assignee_member_id: string; title: string; kind: string }>(T, "SELECT assignee_member_id, title, kind FROM review_tasks WHERE object_id = $1", [cr.id]);
    expect(task[0]).toMatchObject({ assignee_member_id: "mem_lananh", kind: "change_request" });
    expect(task[0].title).toContain("thu hồi");
    expect(await n(t, "SELECT count(*)::int AS n FROM notifications WHERE member_id = 'mem_lananh' AND kind = 'change_request.severe' AND priority = 'urgent'")).toBe(1);
    expect((await t.db.tq<{ content_hash: string }>(T, "SELECT content_hash FROM document_versions WHERE id = 'ver_kb005_v1'"))[0].content_hash).toBe(hash0);
    expect(await n(t, "SELECT count(*)::int AS n FROM revocations WHERE document_id = 'doc_kb005'")).toBe(0);
    // Không sửa trực tiếp: nhân viên không có quyền biên soạn
    expect((await ma.put("/api/v1/documents/doc_kb005/draft", { content: "Sửa trực tiếp", base_revision: 1 }, idem())).statusCode).toBe(403);
    // Đoạn nguồn phải thuộc đúng phiên bản; tài liệu ngoài quyền → 404
    expect((await ma.post("/api/v1/change-requests", { ...body, anchor_id: "anc_kb001v1_s6" }, idem())).statusCode).toBe(422);
    expect((await ma.post("/api/v1/change-requests", { ...body, document_id: "doc_kb003", anchor_id: null }, idem())).statusCode).toBe(404);
    // Ai thấy yêu cầu: người gửi và chủ sở hữu; đồng nghiệp khác không thấy
    const la = await t.login("lananh@taki.demo");
    expect((await la.get("/api/v1/change-requests?document_id=doc_kb005")).json().data.some((c: any) => c.id === cr.id)).toBe(true);
    const tuan = await t.login("tuan@taki.demo");
    expect((await tuan.get("/api/v1/change-requests")).json().data.some((c: any) => c.id === cr.id)).toBe(false);
    expect((await ma.get("/api/v1/change-requests/targets?q=KB-003")).json().data).toHaveLength(0);
  });

  it("Gửi duyệt thiếu metadata tối thiểu → 422 METADATA_INCOMPLETE (không tạo lượt duyệt)", async () => {
    const nam = await t.login("nam@taki.demo");
    const w = (await nam.get("/api/v1/documents/doc_kb010/draft")).json().data;
    expect(w.missing_metadata.map((m: any) => m.key)).toContain("review");
    const r = await nam.post(`/api/v1/versions/${w.working.id}/submit`, { content_hash: w.working.content_hash, reviewers: ["mem_trung"] }, idem());
    expect(r.statusCode).toBe(422);
    expect(r.json().code).toBe("METADATA_INCOMPLETE");
    expect(r.json().safe_context.missing.map((m: any) => m.key)).toContain("review");
    expect(await n(t, "SELECT count(*)::int AS n FROM approvals WHERE object_id = 'ver_kb010_v1'")).toBe(0);
  });
});
