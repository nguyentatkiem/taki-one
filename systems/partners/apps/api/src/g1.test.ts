/**
 * Test nhóm G1: danh sách/export trong phạm vi, hồ sơ 360 và quyền tài khoản nhận tiền, hồ sơ đăng ký (AC04), duyệt đúng revision (AC05),
 * điều khoản phiên bản mới (AC06), khoá membership giữ sổ (AC07), cổng đăng ký M34.
 * Các describe chạy tuần tự trên CÙNG một app (trạng thái nối tiếp: AGR-002 cho PRG-02 được tạo ở khối đầu).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";
import { assertMembershipUsable } from "./lib/membership";

let t: TestApp;
let lananh: Agent;
const AGR002_BODY = [
  "1. Sản phẩm và kênh\nGiới thiệu dịch vụ coaching thuộc PRG-02 qua kênh được cho phép.",
  "2. Ghi nhận và hoa hồng\nTheo chính sách PRG-02 khi được phê duyệt; hiện chưa áp dụng tỷ lệ nào.",
  "3. Điều kiện chi trả\nHồ sơ nhận tiền và các khoản khấu trừ cần được xác nhận."
].join("\n\n");

beforeAll(async () => {
  t = await createTestApp();
  lananh = await t.login("lananh@taki.demo");
});
afterAll(async () => t.close());

const ledgerOf = async (partnerId: string) =>
  t.db.tenantTx("tn_taki", async (q) => ({
    balances: (await q.query("SELECT holding_minor::text h, available_minor::text a, reserved_minor::text r, paid_minor::text p, recoverable_minor::text rc, gross_earned_minor::text g, reversed_minor::text rv, entry_count, version FROM partner_balances WHERE partner_id = $1", [partnerId])).rows[0],
    entries: (await q.query("SELECT count(*)::int n, COALESCE(sum(amount_minor), 0)::text s, string_agg(code, ',' ORDER BY code) codes FROM commission_entries WHERE partner_id = $1", [partnerId])).rows[0]
  }));

describe("M02 danh sách đối tác và export trong phạm vi", () => {
  it("quản lý kênh thấy 4 đối tác; một chủ thể có nhiều membership sau khi mời vào PRG-02", async () => {
    const r = await lananh.get("/api/v1/partners");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.items.map((x: any) => x.code)).toEqual(["P-001", "P-002", "P-003", "P-004"]);
    expect(d.items[0]).toMatchObject({ kind_label: "Cộng tác viên", status_label: "Hoạt động", programs: ["PRG-01"] });
    expect(d.summary.total_in_scope).toBe(4);

    // Mời vào PRG-02 khi chưa có thoả thuận → chặn rõ (membership cần điều khoản hiệu lực)
    const blocked = await lananh.post("/api/v1/partners/invite", { partner_id: "P-001", program_id: "PRG-02" }, idem());
    expect(blocked.statusCode).toBe(422);
    expect(blocked.json().code).toBe("GATE_FAILED");
    // Phát hành AGR-002 v1 cho PRG-02 rồi mời
    const agr = await lananh.post("/api/v1/agreements/AGR-002/versions", { expected_version: 0, program_id: "PRG-02", body: AGR002_BODY, material_change: false, reason: "Soạn điều khoản mẫu cho PRG-02" }, idem());
    expect(agr.statusCode).toBe(201);
    expect(agr.json().data).toMatchObject({ code: "AGR-002", version: 1, state: "active" });
    const inv = await lananh.post("/api/v1/partners/invite", { partner_id: "P-001", program_id: "PRG-02", note: "Mời thử chương trình coaching" }, idem());
    expect(inv.statusCode).toBe(201);
    expect(inv.json().data.membership.state).toBe("invited");
    const again = await lananh.post("/api/v1/partners/invite", { partner_id: "P-001", program_id: "PRG-02" }, idem());
    expect(again.statusCode).toBe(409);

    const prg2 = (await lananh.get("/api/v1/partners?program=PRG-02")).json().data;
    expect(prg2.items.map((x: any) => x.code)).toEqual(["P-001"]);
    expect(prg2.items[0].programs).toEqual(["PRG-01", "PRG-02"]);
    expect(prg2.items[0].memberships.map((m: any) => m.state)).toEqual(["active", "invited"]);
    // Trạng thái đối tác không đổi vì lời mời (membership mời chưa hoạt động)
    expect(prg2.items[0].status).toBe("active");
  });

  it("export CSV chỉ trong phạm vi, cần quyền riêng; doanh nghiệp khác không thấy đối tác TAKI", async () => {
    const csv = await lananh.get("/api/v1/partners/export");
    expect(csv.statusCode).toBe(200);
    expect(csv.headers["content-type"]).toMatch(/text\/csv/);
    const lines = csv.body.replace(/^﻿/, "").trim().split("\n");
    expect(lines[0]).toContain("Mã đối tác");
    expect(lines.slice(1).map((l) => l.split(",")[0])).toEqual(["P-001", "P-002", "P-003", "P-004"]);
    // Không xuất liên hệ/định danh
    expect(csv.body).not.toContain("091••••201");
    expect(csv.body).not.toContain("PEOPLE-PARTNER");
    const audit = await t.db.tenantTx("tn_taki", (q) => q.query("SELECT count(*)::int n FROM audit_events WHERE action = 'partner.export'"));
    expect(audit.rows[0].n).toBeGreaterThanOrEqual(1);

    const sales = await t.login("minhanh@taki.demo");
    expect((await sales.get("/api/v1/partners/export")).statusCode).toBe(403);

    const beta = await t.login("thanh@beta.demo");
    const bl = (await beta.get("/api/v1/partners")).json().data;
    expect(bl.items).toEqual([]);
    expect(bl.summary.total_in_scope).toBe(0);
    const bcsv = await beta.get("/api/v1/partners/export");
    expect(bcsv.statusCode).toBe(200);
    expect(bcsv.body).not.toContain("Minh An");
    expect(bcsv.body.replace(/^﻿/, "").trim().split("\n")).toHaveLength(1);
    expect((await beta.get("/api/v1/partners/P-001")).statusCode).toBe(404);
  });
});

describe("Quyền hồ sơ đối tác 360 và tài khoản nhận tiền", () => {
  it("sales chỉ thấy đối tác có lead mình phụ trách; đối tác ngoài phạm vi → 404; không thấy số dư hay tài khoản", async () => {
    const sales = await t.login("minhanh@taki.demo");
    const list = (await sales.get("/api/v1/partners")).json().data;
    expect(list.items.map((x: any) => x.code)).toEqual(["P-001", "P-003", "P-004"]);
    expect(list.summary.total_in_scope).toBe(3);
    const out = await sales.get("/api/v1/partners/P-002");
    expect(out.statusCode).toBe(404);
    expect(out.body).not.toContain("An Phát");
    expect((await sales.get("/api/v1/partners?q=an%20phat")).json().data.items).toEqual([]);
    const own = await sales.get("/api/v1/partners/P-001");
    expect(own.statusCode).toBe(200);
    const d = own.json().data;
    expect(d.balances).toBeNull();
    expect(d.balances_reason).toBe("Không có quyền xem hoa hồng");
    expect(d.payout_profile).toEqual({ visible: false, label: "Chỉ người có quyền được xem" });
    expect(own.body).not.toContain("4821");
  });

  it("admin kỹ thuật không xem được danh sách, hồ sơ 360 hay tài khoản nhận tiền", async () => {
    const huy = await t.login("huy@taki.demo");
    for (const url of ["/api/v1/partners", "/api/v1/partners/P-001", "/api/v1/partners/export", "/api/v1/agreements/AGR-001", "/api/v1/applications"]) {
      const r = await huy.get(url);
      expect([403, 404]).toContain(r.statusCode);
      expect(r.body).not.toContain("4821");
      expect(r.body).not.toContain("Minh An");
    }
  });

  it("360 của P-001: số dư từ partner_balances; tài khoản nhận tiền che theo quyền riêng", async () => {
    // hung: quản lý kênh, KHÔNG có payout_profile.read_masked
    const hung = await t.login("hung@taki.demo");
    const h = await hung.get("/api/v1/partners/P-001");
    expect(h.statusCode).toBe(200);
    const hd = h.json().data;
    expect(hd.partner).toMatchObject({ code: "P-001", kind_short: "CTV", status_label: "Hoạt động" });
    expect(hd.balances).toMatchObject({ net_earned: "1300000", available: "200000", holding: "300000", reserved: "0", paid: "800000" });
    expect(hd.earn_orders).toEqual(["O-001", "O-002"]);
    expect(hd.memberships[0]).toMatchObject({ code: "MB-001", agreement_code: "AGR-001", policy: { code: "POL-01", version: 1 } });
    expect(hd.payout_profile).toEqual({ visible: false, label: "Chỉ người có quyền được xem" });
    expect(h.body).not.toContain("4821");
    expect(h.json().meta.redacted_fields).toContain("payout_profile");
    expect(hd.todos.map((x: any) => x.title)).toEqual(expect.arrayContaining(["Xem bảng kê kỳ 11 (ST-001)", "Đối soát O-002"]));
    // mai: vận hành đối soát có quyền xem bản che, không bao giờ có số đầy đủ/cipher
    const mai = await t.login("mai@taki.demo");
    const m = await mai.get("/api/v1/partners/P-001");
    expect(m.json().data.payout_profile).toMatchObject({ visible: true, masked: "•••• 4821", state: "pending_verification" });
    expect(m.body).not.toContain("enc:demo");
    expect(m.body).not.toContain("fingerprint");
    expect(m.json().data.todos.map((x: any) => x.title)).toContain("Hồ sơ chi trả");
  });
});

describe("Hồ sơ đăng ký và thẩm định", () => {
  let code = "";
  it("AC04 hồ sơ thiếu chấp thuận: gửi thẩm định → validation rõ từng trường, vẫn Draft", async () => {
    expect((await lananh.post("/api/v1/partner-applications", { partner_type: "collaborator" })).statusCode).toBe(422); // thiếu Idempotency-Key
    const c = await lananh.post("/api/v1/partner-applications", { partner_type: "collaborator", applicant_name: "Ứng viên Kiểm thử", contact_ref: "0912 345 678", channel: "Trang cá nhân", program_id: "PRG-01" }, idem());
    expect(c.statusCode).toBe(201);
    const d = c.json().data;
    expect(d).toMatchObject({ state: "draft", revision: 1 });
    expect(d.application.contact_masked).toBe("091••••678");
    expect(c.body).not.toContain("0912345678");
    expect(c.body).not.toContain("0912 345 678");
    code = d.application.code;

    const s = await lananh.post(`/api/v1/partner-applications/${code}/submit`, { expected_revision: 1 }, idem());
    expect(s.statusCode).toBe(422);
    expect(s.json().code).toBe("CONSENT_REQUIRED");
    expect(s.json().field_errors.consent_ref).toMatch(/mục đích xử lý dữ liệu/);
    expect(s.json().detail).toMatch(/vẫn là bản nháp/);
    const after = (await lananh.get(`/api/v1/applications/${code}`)).json().data;
    expect(after).toMatchObject({ state: "draft", revision: 1, consent: false });
    expect(after.missing.map((m: any) => m.field)).toEqual(["consent_ref"]);

    // Thiếu nhiều trường: liệt kê đủ
    const empty = await lananh.post("/api/v1/partner-applications", {}, idem());
    const s2 = await lananh.post(`/api/v1/partner-applications/${empty.json().data.code}/submit`, { expected_revision: 1 }, idem());
    expect(s2.statusCode).toBe(422);
    expect(Object.keys(s2.json().field_errors).sort()).toEqual(["applicant_name", "channel", "consent_ref", "contact_ref", "program_id"]);

    // Bổ sung chấp thuận → revision 2 → gửi được
    const u = await lananh.put(`/api/v1/partner-applications/${code}`, { expected_revision: 1, consent: true }, idem());
    expect(u.statusCode).toBe(200);
    expect(u.json().data.revision).toBe(2);
    const ok = await lananh.post(`/api/v1/partner-applications/${code}/submit`, { expected_revision: 2 }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.state).toBe("submitted");
  });

  it("duyệt hồ sơ tạo đối tác Pending + membership Pending, CHƯA Active; kích hoạt cần chấp thuận đúng phiên bản", async () => {
    const hung = await t.login("hung@taki.demo");
    const r = await hung.post(`/api/v1/applications/${code}/decisions`, { decision: "approve", expected_revision: 2, reason: "Đủ thông tin kênh và chấp thuận dữ liệu" }, idem());
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.state).toBe("approved");
    expect(d.partner.created).toBe(true);
    expect(d.membership.state).toBe("pending");
    const p = (await hung.get(`/api/v1/partners/${d.partner.code}`)).json().data;
    expect(p.partner.status).toBe("pending");
    expect(p.memberships[0]).toMatchObject({ state: "pending", needs_acceptance: true, usable: false });
    const act = await hung.post(`/api/v1/memberships/${d.membership.code}/activate`, { expected_version: p.memberships[0].version }, idem());
    expect(act.statusCode).toBe(422);
    expect(act.json().code).toBe("TERMS_NOT_ACCEPTED");
    const acc = await t.db.tenantTx("tn_taki", (q) => q.query("SELECT count(*)::int n FROM agreement_acceptances WHERE partner_id = $1", [d.partner.id]));
    expect(acc.rows[0].n).toBe(0);
  });

  it("AC05 reviewer mở revision 1, tác giả sửa revision 2 → duyệt revision 1 bị 409 stale", async () => {
    const thuha = await t.loginPartner("thuha@doitac.demo");
    const c = await thuha.post("/api/v1/portal/applications", { partner_type: "affiliate", channel: "Blog cá nhân", program_id: "PRG-02", consent: true }, idem());
    expect(c.statusCode).toBe(201);
    const app = c.json().data.application;
    expect((await thuha.post(`/api/v1/portal/applications/${app.id}/submit`, { expected_revision: 1 }, idem())).statusCode).toBe(200);
    // Reviewer mở bản đang xem: revision 1
    const view = (await lananh.get(`/api/v1/applications/${app.code}`)).json().data;
    expect(view).toMatchObject({ revision: 1, state: "submitted" });
    expect(view.allowed_decisions.approve).toBeNull();
    // Tác giả sửa → revision 2 (vẫn chờ thẩm định)
    const u = await thuha.put(`/api/v1/portal/applications/${app.id}`, { expected_revision: 1, channel: "Blog cá nhân và nhóm học viên" }, idem());
    expect(u.statusCode).toBe(200);
    expect(u.json().data).toMatchObject({ revision: 2, state: "submitted" });
    // Duyệt trên revision 1 → 409, yêu cầu xem lại; không tạo membership
    const stale = await lananh.post(`/api/v1/applications/${app.code}/decisions`, { decision: "approve", expected_revision: 1, reason: "Duyệt theo bản đã xem" }, idem());
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe("APPROVAL_STALE");
    expect(stale.json().current_version).toBe(2);
    expect(stale.json().detail).toMatch(/Tải lại/);
    const still = (await lananh.get(`/api/v1/applications/${app.code}`)).json().data;
    expect(still).toMatchObject({ state: "submitted", revision: 2 });
    expect(still.revisions.map((r: any) => r.revision)).toEqual([2, 1]);
    expect(still.revisions[0].content_hash).not.toBe(still.revisions[1].content_hash);
    const mb = await t.db.tenantTx("tn_taki", (q) => q.query("SELECT count(*)::int n FROM partner_memberships WHERE partner_id = 'ptn_003' AND program_id = 'prg_02'"));
    expect(mb.rows[0].n).toBe(0);
    // Xem lại revision 2 rồi duyệt → membership Pending (chưa Active), đối tác giữ nguyên trạng thái
    const ok = await lananh.post(`/api/v1/applications/${app.code}/decisions`, { decision: "approve", expected_revision: 2, reason: "Đã xem lại revision 2" }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.membership.state).toBe("pending");
    expect(ok.json().data.partner).toMatchObject({ code: "P-003", created: false });
    // Đã quyết định → quyết định lần nữa bị chặn
    const twice = await lananh.post(`/api/v1/applications/${app.code}/decisions`, { decision: "reject", expected_revision: 2, reason: "Thử quyết định lại" }, idem());
    expect(twice.statusCode).toBe(409);
  });

  it("hồ sơ nhạy cảm (doanh nghiệp): người lập không tự duyệt; người khác yêu cầu bổ sung được", async () => {
    const hung = await t.login("hung@taki.demo");
    const c = await hung.post("/api/v1/partner-applications", { partner_type: "company", applicant_name: "Công ty Mẫu Kiểm Thử", contact_ref: "lienhe@mau.example.test", channel: "Website doanh nghiệp", program_id: "PRG-01", consent: true, reviewer_member_id: "mem_lananh" }, idem());
    expect(c.statusCode).toBe(201);
    const a = c.json().data.application;
    expect(a.sensitive).toBe(true);
    expect(a.contact_masked).toBe("l•••@mau.example.test");
    expect((await hung.post(`/api/v1/partner-applications/${a.code}/submit`, { expected_revision: 1 }, idem())).statusCode).toBe(200);
    const self = await hung.post(`/api/v1/applications/${a.code}/decisions`, { decision: "approve", expected_revision: 1, reason: "Tự duyệt hồ sơ mình lập" }, idem());
    expect(self.statusCode).toBe(403);
    expect(self.json().code).toBe("SEGREGATION_VIOLATION");
    const view = (await hung.get(`/api/v1/applications/${a.code}`)).json().data;
    expect(view.allowed_decisions.approve).toMatch(/không tự quyết định/);
    const ri = await lananh.post(`/api/v1/applications/${a.code}/decisions`, { decision: "request_info", expected_revision: 1, reason: "Bổ sung giấy phép kinh doanh" }, idem());
    expect(ri.statusCode).toBe(200);
    expect(ri.json().data.state).toBe("needs_info");
    // needs_info chỉ còn từ chối hoặc chờ gửi lại
    const approve = await lananh.post(`/api/v1/applications/${a.code}/decisions`, { decision: "approve", expected_revision: 1, reason: "Duyệt khi đang chờ bổ sung" }, idem());
    expect(approve.statusCode).toBe(409);
    const denied = await t.db.tenantTx("tn_taki", (q) => q.query("SELECT count(*)::int n FROM audit_events WHERE action = 'application.self_review_denied' AND outcome = 'denied'"));
    expect(denied.rows[0].n).toBe(1);
  });

  it("hàng chờ thẩm định và hồ sơ mẫu AP-001 revision 2 (chỉ còn từ chối)", async () => {
    const r = await lananh.get("/api/v1/applications?state=needs_info");
    expect(r.statusCode).toBe(200);
    expect(r.json().data.items.map((x: any) => x.code)).toContain("AP-001");
    const d = (await lananh.get("/api/v1/applications/AP-001")).json().data;
    expect(d).toMatchObject({ revision: 2, state: "needs_info", requester_label: "Ứng viên mẫu", reviewer: { display_name: "Lan Anh" } });
    expect(d.checks.map((c: any) => c.label)).toEqual(["Thông tin kênh đã khai báo", "Điều khoản chương trình", "Kết quả kiểm tra trùng"]);
    expect(d.allowed_decisions.reject).toBeNull();
    expect(d.allowed_decisions.request_info).toMatch(/chờ người gửi bổ sung/);
    const sales = await t.login("minhanh@taki.demo");
    expect((await sales.get("/api/v1/applications")).statusCode).toBe(403);
  });
});

describe("Thoả thuận và membership", () => {
  it("AC06 phát hành AGR-001 v2 trọng yếu → membership cần chấp thuận v2; tạo hoạt động mới bị TERMS_NOT_ACCEPTED; chấp thuận qua cổng thì dùng được", async () => {
    const cur = (await lananh.get("/api/v1/agreements/AGR-001?partner=P-001")).json().data;
    expect(cur.current.version).toBe(1);
    expect(cur.focus).toMatchObject({ accepted_version: 1, accepted_hash_matches_version: true });
    expect(cur.signature.label).toBe("Chưa kết nối thật");
    const body = cur.current.body.replace("Theo POL-01 v1", "Theo chính sách hiệu lực tại thời điểm xác nhận đơn");
    const sales = await t.login("minhanh@taki.demo");
    expect((await sales.post("/api/v1/agreements/AGR-001/versions", { expected_version: 1, body, material_change: true, reason: "Không có quyền" }, idem())).statusCode).toBe(403);
    const stale = await lananh.post("/api/v1/agreements/AGR-001/versions", { expected_version: 0, body, material_change: true, reason: "Bản soạn cũ" }, idem());
    expect(stale.statusCode).toBe(409);
    const pub = await lananh.post("/api/v1/agreements/AGR-001/versions", { expected_version: 1, body, material_change: true, reason: "Đổi căn cứ ghi nhận hoa hồng (thay đổi trọng yếu)" }, idem());
    expect(pub.statusCode).toBe(201);
    expect(pub.json().data.version).toBe(2);
    expect(pub.json().data.memberships_requiring_acceptance).toEqual(expect.arrayContaining(["MB-001", "MB-002", "MB-003", "MB-004"]));

    // Không ghi là đã chấp thuận: accepted vẫn v1, không có bằng chứng v2
    const p1 = (await lananh.get("/api/v1/partners/P-001")).json().data;
    const mb1 = p1.memberships.find((m: any) => m.code === "MB-001");
    expect(mb1).toMatchObject({ agreement_version_required: 2, agreement_version_accepted: 1, needs_acceptance: true, usable: false, blocker: { code: "TERMS_NOT_ACCEPTED" } });
    const noAcc = await t.db.tenantTx("tn_taki", (q) => q.query("SELECT count(*)::int n FROM agreement_acceptances WHERE agreement_code = 'AGR-001' AND agreement_version = 2"));
    expect(noAcc.rows[0].n).toBe(0);
    // Tạo link/referral mới đi qua assertMembershipUsable → chặn
    await expect(t.db.tenantTx("tn_taki", (q) => assertMembershipUsable(q, "MB-001", t.clock.nowIso(), "ptn_001"))).rejects.toMatchObject({ code: "TERMS_NOT_ACCEPTED" });

    // Cổng: đối tác xem điều khoản mới, chấp thuận đúng phiên bản + hash
    const minhan = await t.loginPartner("minhan@doitac.demo");
    const pa = (await minhan.get("/api/v1/portal/agreements")).json().data;
    const a2 = pa.agreements.find((a: any) => a.code === "AGR-001");
    expect(a2).toMatchObject({ version: 2, needs_acceptance: true, accepted_this_version: false });
    expect(pa.memberships.find((m: any) => m.code === "MB-001")).toMatchObject({ usable: false, needs_acceptance: true });
    const wrongHash = await minhan.post("/api/v1/portal/agreements/AGR-001/accept", { version: 2, content_hash: `sha256:${"0".repeat(64)}`, confirm: true }, idem());
    expect(wrongHash.statusCode).toBe(409);
    expect(wrongHash.json().code).toBe("CONTENT_HASH_MISMATCH");
    const oldVer = await minhan.post("/api/v1/portal/agreements/AGR-001/accept", { version: 1, content_hash: cur.current.content_hash, confirm: true }, idem());
    expect(oldVer.statusCode).toBe(409);
    const injected = await minhan.post("/api/v1/portal/agreements/AGR-001/accept", { version: 2, content_hash: a2.content_hash, confirm: true, partner_id: "ptn_002" }, idem());
    expect(injected.statusCode).toBe(422);
    expect((await minhan.post("/api/v1/portal/agreements/AGR-999/accept", { version: 1, content_hash: a2.content_hash, confirm: true }, idem())).statusCode).toBe(404);
    const ok = await minhan.post("/api/v1/portal/agreements/AGR-001/accept", { version: 2, content_hash: a2.content_hash, confirm: true }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.memberships_updated).toEqual(["MB-001"]);
    expect(ok.json().data.memberships[0]).toMatchObject({ code: "MB-001", usable: true });
    const row = await t.db.tenantTx("tn_taki", (q) => q.query("SELECT agreement_version, content_hash, actor_id, evidence_ref, membership_id FROM agreement_acceptances WHERE agreement_code = 'AGR-001' AND partner_id = 'ptn_001' AND agreement_version = 2"));
    expect(row.rows[0]).toMatchObject({ agreement_version: 2, content_hash: a2.content_hash, actor_id: "mem_p001", membership_id: "mb_001" });
    expect(row.rows[0].evidence_ref).toMatch(/^EVD-ACC-P-001-AGR-001-v2/);
    const usable = await t.db.tenantTx("tn_taki", (q) => assertMembershipUsable(q, "MB-001", t.clock.nowIso(), "ptn_001"));
    expect(usable.agreement_version_accepted).toBe(2);
    // Đối tác khác vẫn bị chặn tới khi tự chấp thuận
    await expect(t.db.tenantTx("tn_taki", (q) => assertMembershipUsable(q, "MB-002", t.clock.nowIso()))).rejects.toMatchObject({ code: "TERMS_NOT_ACCEPTED" });
    // Phiên đối tác không dùng được để đọc dữ liệu đối tác khác
    expect((await minhan.get("/api/v1/partners/P-002")).statusCode).toBe(401);
  });

  it("AC07 tạm khoá MB-001 của P-001: chặn hoạt động mới, giữ nguyên sổ hoa hồng, số dư và lịch sử", async () => {
    const before = await ledgerOf("ptn_001");
    expect(before.balances).toMatchObject({ h: "300000", a: "200000", r: "0", p: "800000" });
    const mb = (await lananh.get("/api/v1/memberships/MB-001")).json().data;
    expect(mb.state).toBe("active");
    expect((await lananh.post("/api/v1/memberships/MB-001/suspend", { expected_version: mb.version }, idem())).statusCode).toBe(422); // thiếu lý do
    const conflict = await lananh.post("/api/v1/memberships/MB-001/suspend", { expected_version: mb.version - 1, reason: "Kiểm tra nội dung quảng cáo" }, idem());
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().code).toBe("VERSION_CONFLICT");
    const s = await lananh.post("/api/v1/memberships/MB-001/suspend", { expected_version: mb.version, reason: "Tạm khoá để kiểm tra nội dung quảng cáo" }, idem());
    expect(s.statusCode).toBe(200);
    expect(s.json().data.membership).toMatchObject({ state: "suspended", usable: false, blocker: { code: "MEMBERSHIP_INACTIVE" } });
    // Chặn hoạt động mới
    await expect(t.db.tenantTx("tn_taki", (q) => assertMembershipUsable(q, "MB-001", t.clock.nowIso(), "ptn_001"))).rejects.toMatchObject({ code: "MEMBERSHIP_INACTIVE" });
    // Sổ và số dư KHÔNG đổi
    const after = await ledgerOf("ptn_001");
    expect(after).toEqual(before);
    // Lịch sử có lý do, 360 vẫn hiện số dư cũ
    const ev = await t.db.tenantTx("tn_taki", (q) => q.query("SELECT from_state, to_state, reason, actor_id FROM membership_events WHERE membership_id = 'mb_001' AND to_state = 'suspended'"));
    expect(ev.rows[0]).toMatchObject({ from_state: "active", to_state: "suspended", reason: "Tạm khoá để kiểm tra nội dung quảng cáo", actor_id: "mem_lananh" });
    const p = (await lananh.get("/api/v1/partners/P-001")).json().data;
    expect(p.balances).toMatchObject({ holding: "300000", available: "200000", paid: "800000", net_earned: "1300000" });
    expect(p.memberships.find((m: any) => m.code === "MB-001").actions.reinstate).toBeNull();
    expect(p.history.some((h: any) => h.detail === "Tạm khoá để kiểm tra nội dung quảng cáo")).toBe(true);
    // Kích hoạt (không phải mở lại) trên membership tạm khoá bị chặn; mở lại có lý do → dùng được, sổ vẫn nguyên
    const v2 = s.json().data.membership.version;
    expect((await lananh.post("/api/v1/memberships/MB-001/activate", { expected_version: v2 }, idem())).statusCode).toBe(409);
    const re = await lananh.post("/api/v1/memberships/MB-001/reinstate", { expected_version: v2, reason: "Đã kiểm tra xong nội dung" }, idem());
    expect(re.statusCode).toBe(200);
    expect(re.json().data.membership).toMatchObject({ state: "active", usable: true });
    expect((await ledgerOf("ptn_001")).entries).toEqual(before.entries);
  });

  it("chấm dứt membership mời (PRG-02) có lý do; không xoá lịch sử; đối tác vẫn hoạt động nhờ membership khác", async () => {
    const p = (await lananh.get("/api/v1/partners/P-001")).json().data;
    const inv = p.memberships.find((m: any) => m.program.code === "PRG-02");
    expect(inv.state).toBe("invited");
    const r = await lananh.post(`/api/v1/memberships/${inv.code}/terminate`, { expected_version: inv.version, reason: "Đối tác không tham gia PRG-02" }, idem());
    expect(r.statusCode).toBe(200);
    expect(r.json().data).toMatchObject({ membership: { state: "terminated", valid_to: "2026-11-24" }, partner_status: "active" });
    // Lên lịch chấm dứt từ ngày tương lai: vẫn hoạt động tới ngày đó, không đổi trạng thái đối tác, không đụng sổ
    const p4 = (await lananh.get("/api/v1/memberships/MB-004")).json().data;
    const before4 = await ledgerOf("ptn_004");
    const sch = await lananh.post("/api/v1/memberships/MB-004/terminate", { expected_version: p4.version, reason: "Kết thúc hợp tác theo thoả thuận", effective_on: "2026-12-01" }, idem());
    expect(sch.statusCode).toBe(200);
    expect(sch.json().data).toMatchObject({ membership: { state: "active", valid_to: "2026-12-01" }, partner_status: "active" });
    expect(await ledgerOf("ptn_004")).toEqual(before4);
    expect((await lananh.post("/api/v1/memberships/MB-004/terminate", { expected_version: sch.json().data.membership.version, reason: "Ngày trong quá khứ", effective_on: "2026-11-01" }, idem())).statusCode).toBe(422);
    const sales = await t.login("minhanh@taki.demo");
    expect((await sales.post(`/api/v1/memberships/MB-001/suspend`, { expected_version: 1, reason: "Sales không có quyền" }, idem())).statusCode).toBe(403);
  });
});

describe("M34 cổng đăng ký tham gia chương trình", () => {
  it("lưu nháp không kích hoạt; consent bắt buộc mới gửi; không nhận partner_id; hồ sơ của đối tác khác → 404", async () => {
    const anphat = await t.loginPartner("anphat@doitac.demo");
    const opts = (await anphat.get("/api/v1/portal/applications")).json().data;
    expect(opts.programs.find((x: any) => x.code === "PRG-01")).toMatchObject({ can_apply: false, member_state: "active" });
    expect(opts.programs.find((x: any) => x.code === "PRG-02")).toMatchObject({ can_apply: true });
    expect(opts.default_partner_type).toBe("company");
    // Đã tham gia PRG-01 → không đăng ký lại
    expect((await anphat.post("/api/v1/portal/applications", { program_id: "PRG-01", channel: "Website" }, idem())).statusCode).toBe(409);
    // Không nhận định danh đối tác từ body
    expect((await anphat.post("/api/v1/portal/applications", { program_id: "PRG-02", partner_id: "ptn_001" }, idem())).statusCode).toBe(422);
    const c = await anphat.post("/api/v1/portal/applications", { partner_type: "company", channel: "Website doanh nghiệp", program_id: "PRG-02" }, idem());
    expect(c.statusCode).toBe(201);
    const a = c.json().data.application;
    expect(a).toMatchObject({ state: "draft", consent: false, program_code: "PRG-02" });
    expect(c.json().data.note).toMatch(/chưa kích hoạt membership/);
    const mb = await t.db.tenantTx("tn_taki", (q) => q.query("SELECT count(*)::int n FROM partner_memberships WHERE partner_id = 'ptn_002' AND program_id = 'prg_02'"));
    expect(mb.rows[0].n).toBe(0);
    const s = await anphat.post(`/api/v1/portal/applications/${a.id}/submit`, { expected_revision: 1 }, idem());
    expect(s.statusCode).toBe(422);
    expect(s.json().code).toBe("CONSENT_REQUIRED");
    expect((await anphat.get("/api/v1/portal/applications")).json().data.items[0]).toMatchObject({ code: a.code, state: "draft" });
    // Đối tác khác dò hồ sơ → 404 nhất quán + ghi nhận từ chối
    const minhan = await t.loginPartner("minhan@doitac.demo");
    expect((await minhan.put(`/api/v1/portal/applications/${a.id}`, { expected_revision: 1, consent: true }, idem())).statusCode).toBe(404);
    expect((await minhan.post(`/api/v1/portal/applications/${a.code}/submit`, { expected_revision: 1 }, idem())).statusCode).toBe(404);
    expect((await minhan.get("/api/v1/portal/applications")).json().data.items.map((x: any) => x.code)).not.toContain(a.code);
    const denied = await t.db.tenantTx("tn_taki", (q) => q.query("SELECT count(*)::int n FROM audit_events WHERE action = 'access.denied' AND object_type = 'application' AND actor_id = 'mem_p001'"));
    expect(denied.rows[0].n).toBeGreaterThanOrEqual(2);
    // Chấp thuận → revision 2 → gửi được
    const u = await anphat.put(`/api/v1/portal/applications/${a.id}`, { expected_revision: 1, consent: true }, idem());
    expect(u.json().data).toMatchObject({ revision: 2, application: { consent: true } });
    const ok = await anphat.post(`/api/v1/portal/applications/${a.id}/submit`, { expected_revision: 2 }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.application.state).toBe("submitted");
    // Phiên đối tác không gọi được endpoint thẩm định của nhân viên
    expect((await anphat.post(`/api/v1/applications/${a.code}/decisions`, { decision: "approve", expected_revision: 2, reason: "Tự duyệt" }, idem())).statusCode).toBe(401);
  });
});
