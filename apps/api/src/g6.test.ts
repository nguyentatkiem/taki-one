/**
 * Test nhóm G6 (điều hành, quyền, kết nối, vận hành): M01 dashboard, M02 việc của tôi, M30 sức khoẻ kho, M31 quyền/nhật ký/lưu giữ/runbook,
 * M32 kết nối, M33 di động. Nghiệm thu: AC40 (đối soát DEMO-K theo quyền), AC01 (cách ly doanh nghiệp qua API G6), AC04 (link tải sau thu hồi
 * grant), AC38 (xoá có giữ pháp lý), AC39 (khôi phục áp lại nhật ký thu hồi trước khi mở traffic).
 * Các khối chạy tuần tự trên cùng một DB (trạng thái nối tiếp); khối đổi đồng hồ đăng nhập lại sau khi đổi.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, idem, type TestApp } from "./testkit";
import { recordRevocation } from "./lib/serving";
import { assertCallable } from "./lib/connectors";
import { putObject, readJournal } from "./lib/storage";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

const countsOf = (d: any) => Object.fromEntries(d.lifecycle.buckets.map((b: any) => [b.key, b.count]));
const TAKI_NAMES = ["DNA nền tảng", "SOP tiếp nhận lead", "Checklist onboarding", "Phân loại dữ liệu", "Lan Anh", "KB-002"];
const TAKI_SECRETS = [...TAKI_NAMES, "doc_kb002"];

describe("M01/M30 · AC40 đối soát DEMO-K theo quyền và thời điểm chốt", () => {
  it("AC40: Lan Anh (quyền đọc toàn kho + quản trị chất lượng) thấy 6/2/1/1/1/1 = 12 phiên bản, 11 tài liệu; rà soát không là nhóm riêng", async () => {
    const la = await t.login("lananh@taki.demo");
    const r = await la.get("/api/v1/dashboard");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.scope.readable_documents).toBe(11);
    expect(countsOf(d)).toEqual({ current: 6, pending_review: 2, draft: 1, ingestion_error: 1, archived: 1, revoked: 1 });
    expect(d.lifecycle.total).toBe(12);
    expect(d.lifecycle.documents).toBe(11);
    expect(d.lifecycle.buckets.reduce((a: number, b: any) => a + b.count, 0)).toBe(12);
    expect(d.lifecycle.buckets.map((b: any) => b.key)).not.toContain("review_due");
    expect(d.cards.current).toMatchObject({ count: 6, ai_ready: 6 });
    expect(d.cards.pending_review.count).toBe(2);
    expect(d.cards.review_due).toMatchObject({ count: 1, of_current: 6, codes: ["KB-005"] });
    // Bộ kiểm thử AI: 30 ca, chưa chạy, KHÔNG có điểm giả
    expect(d.cards.eval).toMatchObject({ cases: 30, datasets: 3, state: "not_run", score: null, passed: null });
    expect(d.cards.eval.null_reason).toContain("Chưa chạy");
    expect(r.json().meta.as_of).toBe(t.clock.nowIso());
    const titles = d.attention.map((a: any) => a.title).join(" | ");
    expect(titles).toContain("SOP tiếp nhận lead v2");
    expect(titles).toContain("KB-007");
    expect(titles).toContain("thu hồi");
  });

  it("AC40: Trung (giám đốc, chủ sở hữu DNA) cũng có quyền đọc toàn kho → cùng 12 phiên bản", async () => {
    const trung = await t.login("trung@taki.demo");
    const d = (await trung.get("/api/v1/dashboard")).json().data;
    expect(d.scope.readable_documents).toBe(11);
    expect(d.lifecycle.total).toBe(12);
    expect(countsOf(d)).toEqual({ current: 6, pending_review: 2, draft: 1, ingestion_error: 1, archived: 1, revoked: 1 });
  });

  it("AC40: người khác thấy mẫu số theo quyền (nhân viên Sales không thấy nháp của người khác; kiểm soát nội bộ không đọc CSKH/Nhân sự)", async () => {
    const ma = await t.login("minhanh@taki.demo");
    const m = (await ma.get("/api/v1/dashboard")).json();
    expect(m.data.lifecycle.total).toBe(7);
    expect(countsOf(m.data)).toEqual({ current: 5, pending_review: 0, draft: 0, ingestion_error: 0, archived: 1, revoked: 1 });
    expect(m.data.scope.hidden_unpublished).toBe(2);
    expect(m.meta.warnings.join(" ")).toContain("không được tính");
    const hoa = await t.login("hoa@taki.demo");
    const h = (await hoa.get("/api/v1/dashboard")).json().data;
    expect(h.lifecycle.total).toBe(9);
    expect(h.lifecycle.documents).toBe(8);
    expect(countsOf(h)).toEqual({ current: 5, pending_review: 1, draft: 1, ingestion_error: 0, archived: 1, revoked: 1 });
    const hh = (await hoa.get("/api/v1/health/repository")).json().data;
    const ai = hh.metrics.find((x: any) => x.key === "current_ai_ready");
    expect([ai.numerator, ai.denominator]).toEqual([5, 9]);
  });

  it("AC40: KB-005 quá hạn rà soát vẫn nằm trong nhóm hiện hành, tổng vẫn 12 (không thành phiên bản thứ 13)", async () => {
    t.clock.advance(3 * 1440);
    const la = await t.login("lananh@taki.demo");
    const d = (await la.get("/api/v1/dashboard")).json().data;
    expect(d.lifecycle.total).toBe(12);
    expect(countsOf(d).current).toBe(6);
    expect(d.cards.review_due).toMatchObject({ count: 1, overdue: 1 });
    t.clock.advance(-3 * 1440);
  });

  it("M30: tỷ lệ có tử/mẫu số theo quyền + thời điểm; lượt xem không chứng minh nội dung đúng", async () => {
    const la = await t.login("lananh@taki.demo");
    const r = await la.get("/api/v1/health/repository");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    const m = Object.fromEntries(d.metrics.map((x: any) => [x.key, x]));
    expect([m.current_ai_ready.numerator, m.current_ai_ready.denominator, m.current_ai_ready.ratio]).toEqual([6, 12, 0.5]);
    expect([m.review_due.numerator, m.review_due.denominator, m.review_due.items]).toEqual([1, 6, ["KB-005"]]);
    expect([m.pending_review.numerator, m.pending_review.denominator]).toEqual([2, 12]);
    expect(m.pending_review.items).toEqual(expect.arrayContaining(["KB-002/v2", "KB-009/v1"]));
    expect([m.ingestion_error.numerator, m.ingestion_error.denominator, m.ingestion_error.items]).toEqual([1, 12, ["KB-007"]]);
    expect(m.no_owner.numerator).toBe(0);
    expect(m.gaps_open.numerator).toBeGreaterThan(0);
    expect(d.approval_time.decided).toBeGreaterThan(0);
    expect(d.approval_time.avg_hours).not.toBeNull();
    expect(d.usage.note).toContain("không chứng minh nội dung đúng");
    expect(d.note).toContain("12 phiên bản thuộc 11 tài liệu");
    expect(d.review_queue.map((x: any) => x.code)).toEqual(expect.arrayContaining(["KB-005", "KB-007"]));
    expect(r.json().meta.as_of).toBeTruthy();
    // Nhân viên không có quyền xem chất lượng kho
    const ma = await t.login("minhanh@taki.demo");
    expect((await ma.get("/api/v1/health/repository")).statusCode).toBe(403);
  });
});

describe("M02/M33 · việc của tôi chỉ gồm việc có quyền; hạn rà soát không tự thành đã duyệt", () => {
  it("Lan Anh: bản mình gửi đang chờ Hùng, rà soát KB-005, lỗi OCR KB-007, khoảng trống", async () => {
    const la = await t.login("lananh@taki.demo");
    const d = (await la.get("/api/v1/my-work")).json().data;
    const kinds = d.items.map((i: any) => i.kind);
    expect(kinds).toEqual(expect.arrayContaining(["approval_mine", "review_due", "import_blocked"]));
    const mine = d.items.find((i: any) => i.kind === "approval_mine");
    expect(mine.title).toContain("SOP tiếp nhận lead v2");
    expect(mine.detail).toContain("Hùng");
    expect(mine.actionable).toBe(false);
    const rev = d.items.find((i: any) => i.kind === "review_due");
    expect(rev.object.code).toBe("KB-005");
    expect(rev.note).toContain("KHÔNG tự thành đã duyệt");
    expect(d.items.some((i: any) => i.object.code === "IMP-001" && i.href === "/imports/imp_001/ocr")).toBe(true);
    expect(d.items.some((i: any) => i.object.code === "GAP-001" || i.object.code === "GAP-002")).toBe(true);
    expect(d.counts.to_approve).toBe(0);
    expect(d.priority_item_id).not.toBe(mine.id);
    expect(d.responsibilities.find((r: any) => r.role === "Biên soạn").member.display_name).toBe("Lan Anh");
    // Đọc việc không đổi trạng thái tài liệu
    const v = await t.db.tq("tn_taki", "SELECT content_state FROM document_versions WHERE id = 'ver_kb005_v1'");
    expect(v[0].content_state).toBe("current");
  });

  it("Hùng có việc phải duyệt KB-002 v2; Minh Anh không thấy duyệt của người khác; Khoa có đợt đọc chưa xác nhận", async () => {
    const hung = await t.login("hung@taki.demo");
    const h = (await hung.get("/api/v1/my-work")).json().data;
    const todo = h.items.find((i: any) => i.kind === "approval_todo");
    expect(todo.object.code).toBe("KB-002");
    expect(h.counts.to_approve).toBe(1);
    const ma = await t.login("minhanh@taki.demo");
    const m = (await ma.get("/api/v1/my-work")).json().data;
    expect(m.items.some((i: any) => i.group === "approval")).toBe(false);
    const khoa = await t.login("khoa@taki.demo");
    const k = (await khoa.get("/api/v1/my-work")).json().data;
    expect(k.items.some((i: any) => i.kind === "reading" && i.object.code === "LR-001")).toBe(true);
  });

  it("M33: điện thoại dùng cùng quyền và nguồn dữ liệu (bộ sưu tập chỉ đếm tài liệu trong quyền)", async () => {
    const la = await t.login("lananh@taki.demo");
    const l = (await la.get("/api/v1/m/home")).json().data;
    const work = (await la.get("/api/v1/my-work")).json().data;
    expect(l.work.total).toBe(work.counts.total);
    expect(l.recent.length).toBeGreaterThan(0);
    expect(l.collections.map((c: any) => c.name)).toContain("Onboarding");
    const ma = await t.login("minhanh@taki.demo");
    const m = (await ma.get("/api/v1/m/home")).json().data;
    expect(m.collections.map((c: any) => c.name)).not.toContain("Onboarding");
    expect(m.recent[0].code).toBe("KB-002");
    expect(m.recent[0].reason).toBe("Bạn đã mở");
  });
});

describe("AC01 · cách ly doanh nghiệp trên API của G6", () => {
  it("AC01: tài khoản Beta gọi dashboard/my-work/m-home chỉ thấy dữ liệu Beta (không nội dung, tên hay số lượng của TAKI)", async () => {
    const thanh = await t.login("thanh@beta.demo");
    const dash = await thanh.get("/api/v1/dashboard");
    expect(dash.statusCode).toBe(200);
    expect(dash.json().data.lifecycle.total).toBe(1);
    expect(dash.json().data.lifecycle.documents).toBe(1);
    expect(dash.json().data.cards.eval.cases).toBe(0);
    for (const url of ["/api/v1/dashboard", "/api/v1/my-work", "/api/v1/m/home"]) {
      const body = (await thanh.get(url)).body;
      for (const s of TAKI_SECRETS) expect(body).not.toContain(s);
    }
    // Không có vai trò quản trị: bị chặn bằng vai trò
    expect((await thanh.get("/api/v1/health/repository")).statusCode).toBe(403);
    expect((await thanh.get("/api/v1/admin/acl/inspect?member=mem_thanh&document=doc_kb001")).statusCode).toBe(403);
  });

  it("AC01: kiểm soát nội bộ của Beta (có acl.inspect/health.read/audit.read) xem quyền tài liệu TAKI → 404 không lộ, có audit denied", async () => {
    const ks = await t.login("kiemsoat@beta.demo");
    const ins = await ks.get("/api/v1/admin/acl/inspect?member=mem_thanh&document=doc_kb001");
    expect(ins.statusCode).toBe(404);
    for (const s of TAKI_SECRETS) expect(ins.body).not.toContain(s);
    const insMember = await ks.get("/api/v1/admin/acl/inspect?member=mem_lananh");
    expect(insMember.statusCode).toBe(404);
    // Cùng mã KB-001 ở Beta trả tài liệu của Beta, không phải của TAKI
    const own = await ks.get("/api/v1/admin/acl/inspect?member=mem_thanh&document=KB-001");
    expect(own.statusCode).toBe(200);
    expect(own.json().data.rows[0].title).toBe("Sổ tay nội bộ Beta");
    const health = await ks.get("/api/v1/health/repository");
    expect(health.statusCode).toBe(200);
    expect(health.json().data.totals).toMatchObject({ versions: 1, documents: 1 });
    for (const s of TAKI_SECRETS) expect(health.body).not.toContain(s);
    const grants = await ks.get("/api/v1/admin/acl/grants?document=doc_kb002");
    expect(grants.statusCode).toBe(404);
    // Truy cập bị chặn có audit outcome denied (ở doanh nghiệp của người gọi; TAKI không nhận dòng nào từ Beta)
    const aud = await t.db.tq("tn_beta", "SELECT action, outcome FROM audit_events WHERE object_id = 'doc_kb001' AND outcome = 'denied'");
    expect(aud.map((a) => a.action)).toEqual(expect.arrayContaining(["access.denied.inspect"]));
    const leaked = await t.db.tq("tn_taki", "SELECT count(*)::int AS n FROM audit_events WHERE actor_id = 'mem_kiemsoat_beta'");
    expect(leaked[0].n).toBe(0);
    // Nhật ký của Beta chỉ có lần thử của chính người gọi (mã thô họ đã gửi), không có tên hay nội dung của TAKI
    const audit = await ks.get("/api/v1/audit?limit=200");
    expect(audit.statusCode).toBe(200);
    for (const s of TAKI_NAMES) expect(audit.body).not.toContain(s);
    expect(audit.json().data.find((e: any) => e.object_id === "mem_lananh").object_type).toBe("member");
  });
});

describe("M31 · quyền hiệu lực, grant, AC04", () => {
  it("M31: ma trận quyền, vai trò; admin kỹ thuật không mặc định đọc nội dung (quyền hiệu lực có lý do)", async () => {
    const la = await t.login("lananh@taki.demo");
    const p = (await la.get("/api/v1/admin/permissions")).json().data;
    expect(p.matrix.length).toBe(7);
    expect(p.roles.find((r: any) => r.key === "tech_admin").can_read_content).toBe(false);
    expect(p.documents.length).toBe(11);
    const ins = (await la.get("/api/v1/admin/acl/inspect?member=mem_huy&document=KB-001")).json().data;
    expect(ins.target.role_can_read).toBe(false);
    const read = ins.rows[0].actions.find((a: any) => a.action === "read");
    expect(read.effective).toBe(false);
    expect(read.reason).toBe("role_cannot_read");
    // Nhân viên Sales trên tài liệu Hạn chế: không có grant trực tiếp
    const ma = (await la.get("/api/v1/admin/acl/inspect?member=mem_minhanh&document=KB-003")).json().data;
    expect(ma.rows[0].actions.find((a: any) => a.action === "read").effective).toBe(false);
    // Huy không có quyền xem quyền hiệu lực
    const huy = await t.login("huy@taki.demo");
    expect((await huy.get("/api/v1/admin/acl/inspect?member=mem_minhanh")).statusCode).toBe(403);
  });

  it("M31: deny ưu tiên allow; cấp/thu hồi tăng epoch, ghi acl_grant_events + ACLChanged; tài liệu Hạn chế chỉ người quản lý tài liệu cấp", async () => {
    const la = await t.login("lananh@taki.demo");
    const ma = await t.login("minhanh@taki.demo");
    expect((await ma.get("/api/v1/source/anc_kb001v1_s6")).statusCode).toBe(200);
    const ep0 = Number((await t.db.tq("tn_taki", "SELECT epoch FROM acl_epochs"))[0].epoch);
    const deny = await la.post("/api/v1/admin/acl/grants", { subject_type: "member", subject_id: "mem_minhanh", document_id: "KB-001", action: "read", effect: "deny", reason: "Thử nghiệm chặn tạm thời", acknowledge_impact: true }, idem());
    expect(deny.statusCode).toBe(201);
    const denyId = deny.json().data.grant_id;
    expect(deny.json().data.epoch).toBe(ep0 + 1);
    expect((await ma.get("/api/v1/source/anc_kb001v1_s6")).statusCode).toBe(404);
    const ins = (await la.get("/api/v1/admin/acl/inspect?member=mem_minhanh&document=KB-001")).json().data;
    const read = ins.rows[0].actions.find((a: any) => a.action === "read");
    expect(read.reason).toBe("explicit_deny");
    expect(read.matched[0].id).toBe(denyId);
    expect(readJournal("tn_taki").some((e) => e.kind === "acl_deny_added" && e.grant.id === denyId)).toBe(true);
    // Thiếu xác nhận phạm vi ảnh hưởng → 422
    expect((await la.post(`/api/v1/admin/acl/grants/${denyId}/revoke`, { reason: "Kết thúc thử nghiệm" }, idem())).statusCode).toBe(422);
    const rv = await la.post(`/api/v1/admin/acl/grants/${denyId}/revoke`, { reason: "Kết thúc thử nghiệm", acknowledge_impact: true }, idem());
    expect(rv.statusCode).toBe(200);
    expect((await ma.get("/api/v1/source/anc_kb001v1_s6")).statusCode).toBe(200);
    const ev = await t.db.tq("tn_taki", "SELECT event FROM acl_grant_events WHERE grant_id = $1 ORDER BY occurred_at, event", [denyId]);
    expect(ev.map((e) => e.event).sort()).toEqual(["granted", "revoked"]);
    const ob = await t.db.system.query<{ n: number }>("SELECT count(*)::int AS n FROM outbox_events WHERE type = 'ACLChanged' AND aggregate_id = $1", [denyId]);
    expect(ob.rows[0].n).toBe(2);
    // Lan Anh có acl.manage nhưng không quản lý KB-003 (Hạn chế) → không cấp được; Huy không đọc nội dung → không cấp được
    const r1 = await la.post("/api/v1/admin/acl/grants", { subject_type: "member", subject_id: "mem_minhanh", document_id: "doc_kb003", action: "read", effect: "allow", reason: "Thử cấp quyền", acknowledge_impact: true }, idem());
    expect(r1.statusCode).toBe(403);
    const huy = await t.login("huy@taki.demo", { stepUp: true });
    expect((await huy.post("/api/v1/admin/acl/grants", { subject_type: "member", subject_id: "mem_huy", document_id: "doc_kb001", action: "read", effect: "allow", reason: "Thử tự cấp quyền", acknowledge_impact: true }, idem())).statusCode).toBe(403);
  });

  it("AC04: link tải qua gateway bị từ chối sau khi THU HỒI GRANT dù link chưa hết hạn; có audit denied", async () => {
    const trang = await t.login("trang@taki.demo");
    const ma = await t.login("minhanh@taki.demo");
    expect((await ma.post("/api/v1/documents/doc_kb003/download-link", {}, idem())).statusCode).toBe(404);
    const g = await trang.post("/api/v1/admin/acl/grants", { subject_type: "member", subject_id: "mem_minhanh", document_id: "doc_kb003", action: "read", effect: "allow", reason: "Hỗ trợ nhóm Sales đọc checklist tạm thời", acknowledge_impact: true }, idem());
    expect(g.statusCode).toBe(201);
    const grantId = g.json().data.grant_id;
    const link = await ma.post("/api/v1/documents/doc_kb003/download-link", {}, idem());
    expect(link.statusCode).toBe(200);
    const { url, expires_at } = link.json().data;
    expect((await ma.get(url)).statusCode).toBe(200);
    const rv = await trang.post(`/api/v1/admin/acl/grants/${grantId}/revoke`, { reason: "Hết thời gian hỗ trợ", acknowledge_impact: true }, idem());
    expect(rv.statusCode).toBe(200);
    expect(Date.parse(expires_at)).toBeGreaterThan(t.clock.now().getTime());
    const again = await ma.get(url);
    expect(again.statusCode).toBe(404);
    expect(again.body).not.toContain("hồ sơ nhân sự");
    const aud = await t.db.tq("tn_taki", "SELECT outcome FROM audit_events WHERE action = 'document.download_denied' AND object_id = 'doc_kb003'");
    expect(aud.map((a) => a.outcome)).toContain("denied");
    // Thu hồi grant làm hẹp quyền: ghi nhật ký ngoài DB để khôi phục không mở lại
    expect(readJournal("tn_taki").some((e) => e.kind === "acl_grant_revoked" && e.grant_id === grantId)).toBe(true);
    // Thu hồi lần hai → đã quyết định
    expect((await trang.post(`/api/v1/admin/acl/grants/${grantId}/revoke`, { reason: "Thu hồi lần nữa", acknowledge_impact: true }, idem())).statusCode).toBe(409);
  });

  it("Nhật ký trong phạm vi: kiểm soát nội bộ không thấy sự kiện của tài liệu mình không đọc được (KB-003)", async () => {
    const hoa = await t.login("hoa@taki.demo");
    const r = await hoa.get("/api/v1/audit?limit=200");
    expect(r.statusCode).toBe(200);
    expect(r.json().data.length).toBeGreaterThan(0);
    expect(r.json().data.some((e: any) => e.document_id === "doc_kb003")).toBe(false);
    expect(r.body).not.toContain("KB-003");
    expect((await hoa.get("/api/v1/audit?document=doc_kb003")).statusCode).toBe(404);
    const ma = await t.login("minhanh@taki.demo");
    expect((await ma.get("/api/v1/audit")).statusCode).toBe(403);
  });
});

describe("M32 · kết nối và runbook", () => {
  it("M32: tất cả Chưa kết nối (nhãn mô phỏng), secret không trả về; tạm dừng chặn lời gọi; tiếp tục về đúng trạng thái cũ", async () => {
    const huy = await t.login("huy@taki.demo", { stepUp: true });
    const r = await huy.get("/api/v1/admin/integrations");
    expect(r.statusCode).toBe(200);
    const items = r.json().data.items;
    expect(items.length).toBe(7);
    expect(items.every((i: any) => i.status === "not_connected")).toBe(true);
    expect(items.find((i: any) => i.kind === "workspace").connection_label).toBe("Chưa kết nối thật · đang dùng mô phỏng");
    expect(items.find((i: any) => i.kind === "lms").connection_label).toBe("Chưa kết nối · không có mô phỏng");
    expect(r.body).not.toContain("secret_ref");
    const ws = items.find((i: any) => i.kind === "workspace");
    const p = await huy.post("/api/v1/admin/integrations/workspace/pause", { reason: "Bảo trì kết nối Workspace", expected_version: ws.version }, idem());
    expect(p.statusCode).toBe(200);
    expect(p.json().data.status).toBe("paused");
    await expect(t.db.tenantTx("tn_taki", (q) => assertCallable(q, "workspace"))).rejects.toThrow(/tạm dừng/);
    const stale = await huy.post("/api/v1/admin/integrations/workspace/resume", { reason: "Hết bảo trì", expected_version: ws.version }, idem());
    expect(stale.statusCode).toBe(409);
    const res = await huy.post("/api/v1/admin/integrations/workspace/resume", { reason: "Hết bảo trì", expected_version: ws.version + 1 }, idem());
    expect(res.json().data.status).toBe("not_connected");
    // Quản trị tri thức xem được nhưng không thao tác
    const la = await t.login("lananh@taki.demo");
    const lv = (await la.get("/api/v1/admin/integrations")).json().data;
    expect(lv.can_manage).toBe(false);
    expect(lv.items[0].recent_calls).toBeNull();
    expect((await la.post("/api/v1/admin/integrations/drive/pause", { reason: "Thử dừng", expected_version: 1 }, idem())).statusCode).toBe(403);
  });

  it("Runbook: dừng kết nối tạm dừng mọi kết nối; đóng traffic chặn người dùng (trừ admin kỹ thuật) rồi mở lại", async () => {
    const huy = await t.login("huy@taki.demo", { stepUp: true });
    const off = await huy.post("/api/v1/admin/flags/connectors", { enabled: false, reason: "Sự cố nhà cung cấp (diễn tập)", acknowledge_impact: true }, idem());
    expect(off.statusCode).toBe(200);
    expect(off.json().data.integrations_affected).toBe(7);
    const resumeOne = await huy.post("/api/v1/admin/integrations/drive/resume", { reason: "Thử mở một kết nối", expected_version: Number((await t.db.tq("tn_taki", "SELECT version FROM integrations WHERE kind = 'drive'"))[0].version) }, idem());
    expect(resumeOne.statusCode).toBe(409);
    const on = await huy.post("/api/v1/admin/flags/connectors", { enabled: true, reason: "Hết sự cố", acknowledge_impact: true }, idem());
    expect(on.json().data.integrations_affected).toBe(7);
    expect((await t.db.tq("tn_taki", "SELECT DISTINCT status FROM integrations")).map((x) => x.status)).toEqual(["not_connected"]);

    const ma = await t.login("minhanh@taki.demo");
    const close = await huy.post("/api/v1/admin/flags/traffic", { enabled: false, reason: "Bảo trì khẩn cấp (diễn tập)", acknowledge_impact: true }, idem());
    expect(close.statusCode).toBe(200);
    const blocked = await ma.get("/api/v1/dashboard");
    expect(blocked.statusCode).toBe(503);
    expect(blocked.json().code).toBe("MAINTENANCE");
    expect((await huy.get("/api/v1/admin/ops")).statusCode).toBe(200);
    const open = await huy.post("/api/v1/admin/flags/traffic", { enabled: true, reason: "Kết thúc bảo trì", acknowledge_impact: true }, idem());
    expect(open.statusCode).toBe(200);
    expect((await ma.get("/api/v1/dashboard")).statusCode).toBe(200);
    // Lan Anh không có quyền vận hành
    const la = await t.login("lananh@taki.demo");
    expect((await la.post("/api/v1/admin/flags/ai_retrieval", { enabled: false, reason: "Thử tắt AI", acknowledge_impact: true }, idem())).statusCode).toBe(403);
  });
});

describe("AC38 · xoá có giữ pháp lý: phục vụ và bytes là hai trạng thái tách biệt", () => {
  it("AC38: KB-011 đang giữ pháp lý → yêu cầu xoá ẩn khỏi phục vụ ngay (delete_request), bytes KHÔNG xoá (held)", async () => {
    const la = await t.login("lananh@taki.demo");
    expect((await la.post("/api/v1/documents/doc_kb011/delete-request", { reason: "Xoá quy trình cũ", acknowledge_impact: true }, idem())).statusCode).toBe(403);
    const huong = await t.login("huong@taki.demo");
    const key = idem();
    const r = await huong.post("/api/v1/documents/doc_kb011/delete-request", { reason: "Xoá quy trình lead 2025 theo đề nghị chủ sở hữu", acknowledge_impact: true }, key);
    expect(r.statusCode).toBe(201);
    const d = r.json().data;
    expect(d.serving_state).toBe("hidden");
    expect(d.bytes_state).toBe("held");
    expect(d.hold.id).toBe("lh_001");
    expect(d.purge).toBeNull();
    // Gửi lại cùng khoá → cùng kết quả, không tạo bản trùng
    const again = await huong.post("/api/v1/documents/doc_kb011/delete-request", { reason: "Xoá quy trình lead 2025 theo đề nghị chủ sở hữu", acknowledge_impact: true }, key);
    expect(again.headers["idempotent-replay"]).toBe("true");
    expect(again.json().data.code).toBe(d.code);
    const rv = await t.db.tq("tn_taki", "SELECT kind FROM revocations WHERE document_id = 'doc_kb011'");
    expect(rv.map((x) => x.kind)).toEqual(["delete_request"]);
    const doc = await t.db.tq("tn_taki", "SELECT serving_blocked_reason, legal_hold FROM documents WHERE id = 'doc_kb011'");
    expect(doc[0].serving_blocked_reason).toBeTruthy();
    expect(doc[0].legal_hold).toBe(true);
    expect((await t.db.tq("tn_taki", "SELECT count(*)::int AS n FROM cleanup_jobs WHERE document_id = 'doc_kb011' AND kind = 'purge'"))[0].n).toBe(0);
    await t.drain();
    const del = await t.db.tq("tn_taki", "SELECT serving_state, bytes_state, hold_id FROM deletion_requests WHERE document_id = 'doc_kb011'");
    expect(del).toEqual([{ serving_state: "hidden", bytes_state: "held", hold_id: "lh_001" }]);
    const content = await t.db.tq("tn_taki", "SELECT length(content)::int AS n FROM document_versions WHERE document_id = 'doc_kb011'");
    expect(content[0].n).toBeGreaterThan(0);
    // Giao diện lưu giữ hiển thị đúng hai trạng thái
    const ret = (await huong.get("/api/v1/admin/retention")).json().data;
    const row = ret.deletion_requests.find((x: any) => x.document.code === "KB-011");
    expect(row.serving_label).toBe("Đã ẩn khỏi phục vụ");
    expect(row.bytes_label).toContain("KHÔNG xoá");
    // Yêu cầu xoá lần hai cho cùng tài liệu bị chặn
    expect((await huong.post("/api/v1/documents/doc_kb011/delete-request", { reason: "Gửi lần nữa", acknowledge_impact: true }, idem())).statusCode).toBe(409);
  });

  it("AC38: tài liệu không bị giữ được lên lịch xoá vật lý; đặt giữ pháp lý sau đó chặn xoá; job kiểm giữ ngay trước khi xoá", async () => {
    const huong = await t.login("huong@taki.demo");
    const r = await huong.post("/api/v1/documents/doc_kb012/delete-request", { reason: "Xoá bảng giá cũ đã thu hồi", acknowledge_impact: true }, idem());
    expect(r.statusCode).toBe(201);
    expect(r.json().data.bytes_state).toBe("purge_scheduled");
    expect(r.json().data.purge.cleanup_code).toMatch(/^CL-/);
    const h = await huong.post("/api/v1/documents/doc_kb012/legal-hold", { reason: "Phát sinh yêu cầu kiểm toán bảng giá", acknowledge_impact: true }, idem());
    expect(h.statusCode).toBe(201);
    expect(h.json().data.deletion_requests_held).toEqual([r.json().data.code]);
    const r2 = await huong.post("/api/v1/documents/doc_kb010/delete-request", { reason: "Xoá bản giọng cũ không dùng", acknowledge_impact: true }, idem());
    expect(r2.json().data.bytes_state).toBe("purge_scheduled");
    t.clock.advance(25 * 60);
    await t.drain();
    const dels = await t.db.tq<{ document_id: string; bytes_state: string }>("tn_taki", "SELECT document_id, bytes_state FROM deletion_requests WHERE document_id IN ('doc_kb012','doc_kb010') ORDER BY document_id");
    expect(dels).toEqual([{ document_id: "doc_kb010", bytes_state: "purge_scheduled" }, { document_id: "doc_kb012", bytes_state: "held" }]);
    const cl = await t.db.tq<{ document_id: string; state: string; reconciliation: any }>("tn_taki", "SELECT document_id, state, reconciliation FROM cleanup_jobs WHERE kind = 'purge' ORDER BY document_id");
    expect(cl.find((c) => c.document_id === "doc_kb012")!.state).toBe("blocked_by_hold");
    // Xoá vật lý chưa hoàn tất được báo đối soát rõ (nội dung DB bất biến cần quy trình riêng), không tuyên bố đã xoá
    const kb10 = cl.find((c) => c.document_id === "doc_kb010")!;
    expect(kb10.state).toBe("partial");
    expect(kb10.reconciliation.remaining).toContain("db_content");
  });
});

describe("AC39 · khôi phục áp lại nhật ký thu hồi trước khi mở traffic", () => {
  it("AC39: sao lưu → thu hồi KB-006 + thu hồi grant → khôi phục bản sao lưu cũ: áp nhật ký, kiểm con trỏ, dựng chỉ mục đúng thế hệ, rồi mới mở traffic", async () => {
    const huy = await t.login("huy@taki.demo", { stepUp: true });
    const trang = await t.login("trang@taki.demo");
    const ma = await t.login("minhanh@taki.demo");
    // Grant có trước bản sao lưu, bị thu hồi SAU bản sao lưu
    const g = await trang.post("/api/v1/admin/acl/grants", { subject_type: "member", subject_id: "mem_minhanh", document_id: "doc_kb003", action: "read", effect: "allow", reason: "Hỗ trợ đọc checklist trước sao lưu", acknowledge_impact: true }, idem());
    const grantId = g.json().data.grant_id;
    expect((await ma.get("/api/v1/source/anc_kb003v1_s2")).statusCode).toBe(200);
    const bk = await huy.post("/api/v1/admin/backups", { note: "Bản sao lưu trước diễn tập" }, idem());
    expect(bk.statusCode).toBe(201);
    const backup = bk.json().data;
    expect(backup.checksum).toMatch(/^sha256:/);
    // Sau sao lưu: thu hồi KB-006 (nhật ký DB + ngoài DB) và thu hồi grant
    const rv = await t.db.tenantTx("tn_taki", (q) => recordRevocation(q, { tenantId: "tn_taki", documentId: "doc_kb006", reason: "Quy định bảo mật cũ không còn áp dụng", actor: "mem_huong", at: t.clock.nowIso(), correlationId: "trc_ac39" }));
    expect((await trang.post(`/api/v1/admin/acl/grants/${grantId}/revoke`, { reason: "Hết thời gian hỗ trợ", acknowledge_impact: true }, idem())).statusCode).toBe(200);
    expect((await ma.get("/api/v1/source/anc_kb006v1_s1")).statusCode).toBe(403);
    // Mô phỏng thảm hoạ: DB khôi phục từ bản cũ sẽ KHÔNG còn dòng thu hồi mới (xoá bằng quyền chủ DB, ngoài vai trò ứng dụng)
    await t.db.system.query("RESET ROLE");
    await t.db.system.query("DELETE FROM revocations WHERE tenant_id = 'tn_taki' AND code = $1", [rv.code]);
    await t.db.system.query("SET ROLE taki_app");

    const pv = await huy.get(`/api/v1/admin/restore-drills/preview?backup_id=${backup.id}`);
    expect(pv.statusCode).toBe(200);
    expect(pv.json().data.journal_after_backup.map((e: any) => e.code ?? e.grant_id)).toEqual(expect.arrayContaining([rv.code, grantId]));

    const dr = await huy.post("/api/v1/admin/restore-drills", { backup_id: backup.id, reason: "Diễn tập khôi phục định kỳ", acknowledge_impact: true }, idem());
    expect(dr.statusCode).toBe(201);
    const drill = dr.json().data;
    expect(drill.failure).toBeNull();
    expect(drill.state).toBe("verified");
    expect(drill.traffic_opened).toBe(true);
    expect(drill.steps.map((s: any) => s.key)).toEqual(["close_traffic", "verify_backup", "restore_tables", "apply_journal", "verify_pointers", "rebuild_index", "verify_gate", "open_traffic"]);
    expect(drill.steps.every((s: any) => s.state === "done")).toBe(true);
    const restored = drill.steps.find((s: any) => s.key === "restore_tables").detail;
    expect(restored.restored_rows.document_versions).toBe(12);
    expect(restored.restored_rows.chunks).toBeGreaterThan(0);
    const journal = drill.steps.find((s: any) => s.key === "apply_journal").detail;
    expect(journal.revoked_documents).toContain("doc_kb006");
    expect(journal.entries_after_backup).toBeGreaterThanOrEqual(2);
    expect(journal.revocation_rows_reinserted).toBe(1);
    expect(journal.grants_revoked_again).toBe(1);
    // Chỉ ghi số đo được, không tuyên bố đạt RPO/RTO
    expect(typeof drill.measured.rpo_minutes).toBe("number");
    expect(typeof drill.measured.rto_seconds).toBe("number");
    expect(drill.measured.note).toContain("không đánh giá đạt");

    // Sau khôi phục: dòng thu hồi được áp lại từ nhật ký ngoài DB, tài liệu vẫn bị chặn
    const back = await t.db.tq("tn_taki", "SELECT revoked_by FROM revocations WHERE code = $1", [rv.code]);
    expect(back[0].revoked_by).toBe("system:journal_replay");
    const ma2 = await t.login("minhanh@taki.demo");
    const src = await ma2.get("/api/v1/source/anc_kb006v1_s1");
    expect(src.statusCode).toBe(403);
    expect(src.json().code).toBe("REVOKED");
    const v6 = await t.db.tq("tn_taki", "SELECT content_state FROM document_versions WHERE id = 'ver_kb006_v1'");
    expect(v6[0].content_state).toBe("revoked");
    expect((await t.db.tq("tn_taki", "SELECT count(*)::int AS n FROM chunks WHERE document_id = 'doc_kb006'"))[0].n).toBe(0);
    // Grant thu hồi sau sao lưu không được mở lại
    expect((await t.db.tq("tn_taki", "SELECT revoked_at FROM acl_grants WHERE id = $1", [grantId]))[0].revoked_at).not.toBeNull();
    expect((await ma2.get("/api/v1/source/anc_kb003v1_s2")).statusCode).toBe(404);
    // Chỉ mục dựng lại đúng thế hệ: KB-001 có thế hệ mới đang phục vụ, chunk đúng phiên bản
    const ptr = await t.db.tq("tn_taki", "SELECT version_id, serving_generation_id FROM current_pointers WHERE document_id = 'doc_kb001'");
    expect(ptr[0].version_id).toBe("ver_kb001_v1");
    expect(ptr[0].serving_generation_id).not.toBe("gen_kb001_v1");
    const wrong = await t.db.tq("tn_taki", "SELECT count(*)::int AS n FROM chunks WHERE document_id = 'doc_kb001' AND (generation_id <> $1 OR version_id <> 'ver_kb001_v1')", [ptr[0].serving_generation_id]);
    expect(wrong[0].n).toBe(0);
    expect((await ma2.get("/api/v1/source/anc_kb001v1_s6")).statusCode).toBe(200);
    expect((await t.db.tq("tn_taki", "SELECT enabled FROM service_flags WHERE key = 'traffic'"))[0].enabled).toBe(true);
    // Diễn tập được ghi lại từng bước
    const row = await t.db.tq("tn_taki", "SELECT state, traffic_opened, jsonb_array_length(steps)::int AS n FROM restore_drills WHERE id = $1", [drill.id]);
    expect(row[0]).toEqual({ state: "verified", traffic_opened: true, n: 8 });
  });

  it("AC39: bản sao lưu bị sửa (checksum sai) → diễn tập dừng, GIỮ đóng traffic, không mở phục vụ", async () => {
    const huy = await t.login("huy@taki.demo", { stepUp: true });
    const bk = (await huy.post("/api/v1/admin/backups", { note: "Bản sẽ bị làm hỏng" }, idem())).json().data;
    const obj = (await t.db.tq("tn_taki", "SELECT object_key FROM backups WHERE id = $1", [bk.id]))[0].object_key;
    putObject(obj, JSON.stringify({ format: "taki-kos-backup@1", tenant_id: "tn_taki", tables: {} }));
    const dr = (await huy.post("/api/v1/admin/restore-drills", { backup_id: bk.id, reason: "Thử khôi phục bản hỏng", acknowledge_impact: true }, idem())).json().data;
    expect(dr.state).toBe("failed");
    expect(dr.traffic_opened).toBe(false);
    expect(dr.steps.find((s: any) => s.key === "verify_backup").state).toBe("failed");
    expect(dr.steps.find((s: any) => s.key === "open_traffic").state).toBe("skipped");
    const ma = await t.login("minhanh@taki.demo");
    expect((await ma.get("/api/v1/dashboard")).statusCode).toBe(503);
    // Admin kỹ thuật mở lại sau khi xử lý (có lý do + xác nhận)
    expect((await huy.post("/api/v1/admin/flags/traffic", { enabled: true, reason: "Đã kiểm tra, dữ liệu hiện tại không bị đổi", acknowledge_impact: true }, idem())).statusCode).toBe(200);
    expect((await ma.get("/api/v1/dashboard")).statusCode).toBe(200);
  });
});
