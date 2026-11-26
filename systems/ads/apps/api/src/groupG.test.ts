/**
 * Nhóm G: S20 Quản trị và nhật ký, S22 Thiết lập doanh nghiệp lần đầu.
 * Tiêu chí riêng: auditor không sửa được nhật ký bằng API; user bị thu hồi không tiếp tục duyệt qua tab cũ;
 * doanh nghiệp chưa có CRM vẫn vào app nhưng tối ưu lợi nhuận và chất lượng lead ghi chưa đủ dữ liệu.
 * Kèm T04, T05, T07, T59, T65, T68.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PERMISSIONS } from "@taki/contracts";
import { createTestApp, type Agent, type TestApp } from "./testkit";

const T1 = "tn_taki_demo";
const T2 = "tn_demo_b";
let t: TestApp;
let khanh: Agent;
let seq = 0;
const key = (p: string) => `g-${p}-${String(++seq).padStart(4, "0")}`;

beforeAll(async () => {
  t = await createTestApp();
  khanh = await t.login("nguyenkhanh@example.com", T1);
});
afterAll(async () => t?.close());

describe("S20 Thành viên: danh sách, mời, gán quyền", () => {
  it("danh sách thành viên có vai trò, phạm vi, trạng thái; không tự sửa chính mình", async () => {
    const r = await khanh.get("/api/v1/memberships");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    const self = d.items.find((m: any) => m.id === "mem_khanh");
    expect(self.is_self).toBe(true);
    expect(self.edit_reason).toContain("chính mình");
    const mai = d.items.find((m: any) => m.id === "mem_mai");
    expect(mai.scope.brand_ids).toEqual(["brand_abs"]);
    expect(mai.scope.label).toContain("AI Business Systems");
    expect(d.items.every((m: any) => !("secret_ref" in m))).toBe(true);
    // Quản trị có member.grant_any: cấp được mọi vai trò, vai trò vượt quyền mình được đánh dấu để bắt lý do
    const roles = Object.fromEntries(d.roles.map((x: any) => [x.key, x]));
    expect(d.can_grant_any).toBe(true);
    expect(roles.tenant_admin.grantable).toBe(true);
    expect(roles.tenant_admin.beyond_my_permissions).toBe(false);
    expect(roles.viewer.beyond_my_permissions).toBe(false);
    expect(roles.marketing_lead.grantable).toBe(true);
    expect(roles.marketing_lead.beyond_my_permissions).toBe(true);
    expect(roles.marketing_lead.budget_beyond).toContain("Gửi xuất bản chiến dịch");
    expect(roles.auditor.grantable).toBe(true);
    expect(roles.auditor.beyond_my_permissions).toBe(true); // thiếu audit.export
    expect(r.body).not.toContain("demo://");
  });

  it("lọc theo vai trò, trạng thái và tìm kiếm", async () => {
    const r = await khanh.get("/api/v1/memberships?role=media_buyer");
    expect(r.json().data.items.map((m: any) => m.id).sort()).toEqual(["mem_hoang", "mem_mai"]);
    const s = await khanh.get(`/api/v1/memberships?q=${encodeURIComponent("tuan@")}`);
    expect(s.json().data.items.map((m: any) => m.id)).toEqual(["mem_tuan"]);
  });

  it("mời qua email @example.com: tạo user + membership, kích hoạt ngay trong demo; T05 bỏ qua tenant_id trong body", async () => {
    const body = { email: "Moi.Vien@example.com", name: "Thành Viên Mới", roles: ["viewer"], scope: { brand_ids: ["brand_abs"], account_ids: null }, tenant_id: T2 };
    const r = await khanh.post("/api/v1/memberships/invite", body, { "idempotency-key": key("invite") });
    expect(r.statusCode).toBe(201);
    const d = r.json().data;
    expect(d.status).toBe("active");
    expect(d.activated_immediately).toBe(true);
    expect(d.note_vi).toContain("demo");
    const rows = await t.db.userTx(d.user_id, (q) => q.query<any>("SELECT tenant_id, roles, scope_json, status FROM memberships WHERE user_id = $1", [d.user_id]));
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0].tenant_id).toBe(T1);
    expect(rows.rows[0].scope_json.brand_ids).toEqual(["brand_abs"]);
    expect(await t.db.tq(T2, "SELECT id FROM memberships WHERE user_id = $1", [d.user_id])).toHaveLength(0);
    const user = await t.login("moi.vien@example.com");
    expect((await user.get("/api/v1/overview")).statusCode).toBe(200);
    const ev = await khanh.get(`/api/v1/audit-events?action=membership.invited&object_id=${d.membership_id}`);
    expect(ev.json().data.items).toHaveLength(1);
    expect(ev.json().data.items[0].summary).toContain("moi.vien@example.com");
  });

  it("mời lại người đang hoạt động bị từ chối; email ngoài example.com bị chặn trong demo; thiếu Idempotency-Key bị chặn", async () => {
    const dup = await khanh.post("/api/v1/memberships/invite", { email: "moi.vien@example.com", name: "Thành Viên Mới", roles: ["viewer"] }, { "idempotency-key": key("invite") });
    expect(dup.statusCode).toBe(409);
    const ext = await khanh.post("/api/v1/memberships/invite", { email: "ai.do@gmail.com", name: "Ai Đó", roles: ["viewer"] }, { "idempotency-key": key("invite") });
    expect(ext.statusCode).toBe(422);
    expect(ext.json().error.field_errors.email).toBeTruthy();
    const nokey = await khanh.post("/api/v1/memberships/invite", { email: "x1@example.com", name: "Không Khoá", roles: ["viewer"] });
    expect(nokey.statusCode).toBe(422);
  });

  it("cấp vai trò vượt quyền người cấp: bắt buộc lý do, ghi nhật ký riêng có quyền ngân sách", async () => {
    const noReason = await khanh.post("/api/v1/memberships/invite", { email: "leo.thang@example.com", name: "Leo Thang", roles: ["marketing_lead"] }, { "idempotency-key": key("invite") });
    expect(noReason.statusCode).toBe(422);
    expect(noReason.json().error.field_errors.reason).toBeTruthy();
    expect(noReason.json().error.details.roles[0].budget_permissions).toContain("campaign_draft.publish");
    const short = await khanh.post("/api/v1/memberships/invite", { email: "leo.thang@example.com", name: "Leo Thang", roles: ["marketing_lead"], reason: "ok" }, { "idempotency-key": key("invite") });
    expect(short.statusCode).toBe(422);
    const ok = await khanh.post("/api/v1/memberships/invite", { email: "leo.thang@example.com", name: "Leo Thang", roles: ["marketing_lead"], reason: "Trưởng marketing mới nhận việc" }, { "idempotency-key": key("invite") });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().data.granted_beyond_self).toEqual(["marketing_lead"]);
    const ev = (await khanh.get(`/api/v1/audit-events?action=membership.grant_beyond_self&object_id=${ok.json().data.membership_id}`)).json().data.items;
    expect(ev).toHaveLength(1);
    expect(ev[0].summary).toContain("Trưởng marketing mới nhận việc");
    expect(ev[0].summary).toContain("quyền ngân sách");
    expect(ev[0].summary).toContain("leo.thang@example.com");

    // Sửa thành viên: chỉ vai trò thêm mới bị kiểm; vai trò vượt quyền cũng cần lý do
    const v = (await t.db.tq<any>(T1, "SELECT version FROM memberships WHERE id = 'mem_hanh'"))[0].version;
    const p = await khanh.patch("/api/v1/memberships/mem_hanh", { roles: ["finance", "auditor"], version: v }, { "idempotency-key": key("patch") });
    expect(p.statusCode).toBe(422);
    const p2 = await khanh.patch("/api/v1/memberships/mem_hanh", { roles: ["finance", "auditor"], reason: "Kiêm kiểm toán nội bộ quý 4", version: v }, { "idempotency-key": key("patch") });
    expect(p2.statusCode).toBe(200);
    expect(p2.json().data.granted_beyond_self).toEqual(["auditor"]);
    const ev2 = (await khanh.get("/api/v1/audit-events?action=membership.grant_beyond_self&object_id=mem_hanh")).json().data.items;
    expect(ev2).toHaveLength(1);
    expect(ev2[0].summary).not.toContain("quyền ngân sách");
    // Trả lại như cũ cho các test sau
    await t.db.tq(T1, "UPDATE memberships SET roles = '{finance}' WHERE id = 'mem_hanh'");
  });

  it("không có member.grant_any thì vẫn không tự nâng quyền (403)", async () => {
    const { checkGrant } = await import("./routes/settings");
    const { permissionsForRoles } = await import("@taki/contracts");
    // Người quản lý thành viên nhưng không có member.grant_any: chỉ cấp được vai trò nằm trong quyền mình
    const plain = permissionsForRoles(["ceo", "tenant_admin"]);
    plain.delete("member.grant_any");
    expect(checkGrant((p) => plain.has(p), ["viewer"])).toEqual([]);
    expect(() => checkGrant((p) => plain.has(p), ["marketing_lead"], "có lý do dài")).toThrow(/vượt quyền/);
    // Quản trị thuần có member.grant_any: cấp CEO được nhưng phải có lý do, nhật ký nêu quyền ngân sách
    const admin = permissionsForRoles(["tenant_admin"]);
    expect(checkGrant((p) => admin.has(p), ["tenant_admin"])).toEqual([]);
    expect(() => checkGrant((p) => admin.has(p), ["ceo"])).toThrow(/lý do/);
    expect(checkGrant((p) => admin.has(p), ["ceo"], "CEO mới nhậm chức")[0].budget).toContain("recommendation.approve");
  });

  it("không tự sửa membership của chính mình", async () => {
    const r = await khanh.patch("/api/v1/memberships/mem_khanh", { roles: ["ceo", "tenant_admin", "viewer"], version: 1 }, { "idempotency-key": key("patch") });
    expect(r.statusCode).toBe(403);
    expect(r.json().error.message_vi).toContain("chính mình");
  });

  it("vai trò và phạm vi độc lập; version lệch trả 409", async () => {
    const before = (await t.db.tq<any>(T1, "SELECT roles, version FROM memberships WHERE id = 'mem_nam'"))[0];
    const s = await khanh.patch("/api/v1/memberships/mem_nam", { scope: { brand_ids: ["brand_academy"], account_ids: null }, version: before.version }, { "idempotency-key": key("patch") });
    expect(s.statusCode).toBe(200);
    expect(s.json().data.roles).toEqual(before.roles);
    const r = await khanh.patch("/api/v1/memberships/mem_nam", { roles: ["sales_manager", "viewer"], version: s.json().data.version }, { "idempotency-key": key("patch") });
    expect(r.statusCode).toBe(200);
    const after = (await t.db.tq<any>(T1, "SELECT roles, scope_json FROM memberships WHERE id = 'mem_nam'"))[0];
    expect(after.scope_json.brand_ids).toEqual(["brand_academy"]);
    expect(after.roles).toEqual(["sales_manager", "viewer"]);
    const stale = await khanh.patch("/api/v1/memberships/mem_nam", { roles: ["viewer"], version: before.version }, { "idempotency-key": key("patch") });
    expect(stale.statusCode).toBe(409);
  });

  it("T05 không sửa được membership của tenant khác", async () => {
    const r = await khanh.patch("/api/v1/memberships/mem_thanh_b", { roles: ["viewer"], version: 1 }, { "idempotency-key": key("patch") });
    expect(r.statusCode).toBe(404);
  });
});

describe("S20 T04 đổi vai trò hoặc thu hồi khi tab duyệt đang mở", () => {
  it("đổi vai trò: lần bấm duyệt kế tiếp bị server từ chối", async () => {
    const mh = await t.login("minhanh@example.com");
    const rec = (await mh.get("/api/v1/recommendations/rec_meta_budget")).json().data;
    expect(rec.can_approve_reason).toBeNull();
    const v = (await t.db.tq<any>(T1, "SELECT version FROM memberships WHERE id = 'mem_minhanh'"))[0].version;
    const p = await khanh.patch("/api/v1/memberships/mem_minhanh", { roles: ["viewer"], version: v }, { "idempotency-key": key("patch") });
    expect(p.statusCode).toBe(200);
    const a = await mh.post("/api/v1/approvals", { proposal_id: "rec_meta_budget", decision: "approve", payload_hash: rec.payload_hash }, { "idempotency-key": key("approve") });
    expect(a.statusCode).toBe(403);
    expect(a.json().error.code).toBe("TENANT_FORBIDDEN");
    await t.db.tq(T1, "UPDATE memberships SET roles = '{marketing_lead}' WHERE id = 'mem_minhanh'");
  });

  it("thu hồi: phiên bị vô hiệu, tab cũ không duyệt được, đăng nhập lại cũng không vào được", async () => {
    const mh = await t.login("minhanh@example.com");
    const rec = (await mh.get("/api/v1/recommendations/rec_meta_budget")).json().data;
    const v = (await t.db.tq<any>(T1, "SELECT version FROM memberships WHERE id = 'mem_minhanh'"))[0].version;
    const noReason = await khanh.patch("/api/v1/memberships/mem_minhanh", { status: "revoked", version: v }, { "idempotency-key": key("revoke") });
    expect(noReason.statusCode).toBe(422);
    const r = await khanh.patch("/api/v1/memberships/mem_minhanh", { status: "revoked", reason: "Nghỉ việc, thu hồi quyền", version: v }, { "idempotency-key": key("revoke") });
    expect(r.statusCode).toBe(200);
    expect(r.json().data.sessions_revoked).toBeGreaterThanOrEqual(1);
    const a = await mh.post("/api/v1/approvals", { proposal_id: "rec_meta_budget", decision: "approve", payload_hash: rec.payload_hash }, { "idempotency-key": key("approve") });
    expect([401, 403]).toContain(a.statusCode);
    expect((await mh.get("/api/v1/overview")).statusCode).toBe(401);
    await expect(t.login("minhanh@example.com")).rejects.toThrow();
    const s = (await t.db.tq<any>(T1, "SELECT state FROM recommendations WHERE id = 'rec_meta_budget'"))[0];
    expect(s.state).toBe("awaiting_approval");
    const ev = await khanh.get("/api/v1/audit-events?action=membership.revoked&object_id=mem_minhanh");
    expect(ev.json().data.items[0].summary).toContain("Nghỉ việc");
    // Kích hoạt lại marketing lead = cấp lại vai trò vượt quyền CEO + quản trị: cần lý do, ghi nhật ký riêng
    const v2 = (await t.db.tq<any>(T1, "SELECT version FROM memberships WHERE id = 'mem_minhanh'"))[0].version;
    const re = await khanh.patch("/api/v1/memberships/mem_minhanh", { status: "active", version: v2 }, { "idempotency-key": key("reactivate") });
    expect(re.statusCode).toBe(422);
    const re2 = await khanh.patch("/api/v1/memberships/mem_minhanh", { status: "active", reason: "Quay lại làm việc", version: v2 }, { "idempotency-key": key("reactivate") });
    expect(re2.statusCode).toBe(200);
    expect(re2.json().data.action).toBe("membership.reactivated");
    expect(re2.json().data.granted_beyond_self).toEqual(["marketing_lead"]);
    await t.db.tq(T1, "UPDATE memberships SET status = 'active' WHERE id = 'mem_minhanh'");
  });
});

describe("S20 Vai trò và tóm tắt", () => {
  it("ma trận vai trò × quyền: quản trị không có quyền ngân sách; kiểm toán chỉ xem", async () => {
    const r = await khanh.get("/api/v1/roles");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    const roles = Object.fromEntries(d.roles.map((x: any) => [x.key, x]));
    expect(roles.tenant_admin.budget_authority).toBe(false);
    expect(roles.ceo.budget_authority).toBe(true);
    const lv = (role: string, g: string) => roles[role].groups.find((x: any) => x.key === g).level;
    expect(lv("auditor", "audit")).toBe("full");
    expect(lv("auditor", "members")).toBe("read");
    expect(lv("auditor", "campaign")).toBe("none");
    expect(lv("tenant_admin", "members")).toBe("full");
    const all = d.groups.flatMap((g: any) => g.permissions.map((p: any) => p.key));
    expect(new Set(all).size).toBe(PERMISSIONS.length);
    expect(all.length).toBe(PERMISSIONS.length);
    expect(d.notes.join(" ")).toContain("Quyền vượt ngân sách không phát sinh");
  });

  it("tóm tắt thẻ chỉ số lấy từ dữ liệu thật", async () => {
    const r = await khanh.get("/api/v1/settings/summary");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.permissions_total).toBe(PERMISSIONS.length);
    expect(d.members.active).toBeGreaterThanOrEqual(10);
    expect(d.audit.last_30d).toBeGreaterThan(0);
    expect(d.can.audit_export).toBe(false);
  });
});

describe("S20 Nhật ký append-only", () => {
  it("auditor xem được nhưng không sửa, không xoá nhật ký và không quản lý thành viên", async () => {
    const tuan = await t.login("tuan@example.com");
    expect((await tuan.get("/api/v1/audit-events")).statusCode).toBe(200);
    expect((await tuan.patch("/api/v1/audit-events/aud_04", { summary: "sửa" }, { "idempotency-key": key("x") })).statusCode).toBe(404);
    expect((await tuan.del("/api/v1/audit-events/aud_04", { "idempotency-key": key("x") })).statusCode).toBe(404);
    expect((await tuan.post("/api/v1/audit-events", { summary: "giả" }, { "idempotency-key": key("x") })).statusCode).toBe(404);
    expect((await tuan.patch("/api/v1/memberships/mem_hoang", { roles: ["viewer"], version: 1 }, { "idempotency-key": key("x") })).statusCode).toBe(403);
    expect((await tuan.post("/api/v1/memberships/invite", { email: "z@example.com", name: "Zed", roles: ["viewer"] }, { "idempotency-key": key("x") })).statusCode).toBe(403);
    expect((await tuan.patch("/api/v1/settings/security", { audit_retention_months: 12, reason: "rút ngắn", version: 0 }, { "idempotency-key": key("x") })).statusCode).toBe(403);
    // Cơ sở dữ liệu chặn UPDATE/DELETE kể cả khi gọi trực tiếp
    await expect(t.db.tq(T1, "UPDATE audit_events SET summary = 'x' WHERE id = 'aud_04'")).rejects.toThrow();
    await expect(t.db.tq(T1, "DELETE FROM audit_events WHERE id = 'aud_04'")).rejects.toThrow();
    const still = (await t.db.tq<any>(T1, "SELECT summary FROM audit_events WHERE id = 'aud_04'"))[0];
    expect(still.summary).toBe("Duyệt đề xuất (payload hash khớp)");
  });

  it("tìm theo request ID, correlation ID, người thực hiện, hành động", async () => {
    const byReq = (await khanh.get("/api/v1/audit-events?request_id=req_aud_04")).json().data.items;
    expect(byReq).toHaveLength(1);
    expect(byReq[0].correlation_id).toBe("corr_rec_hist_verified");
    expect(byReq[0].action_label).toBe("Duyệt đề xuất");
    const byCorr = await khanh.get("/api/v1/audit-events?correlation_id=corr_rec_hist_verified");
    expect(byCorr.json().page.total).toBe(6);
    const byActor = (await khanh.get("/api/v1/audit-events?actor=usr_hoang&correlation_id=corr_rec_hist_verified")).json().data.items;
    expect(byActor.map((e: any) => e.id)).toEqual(["aud_03"]);
    const byAction = (await khanh.get("/api/v1/audit-events?action=action.")).json().data.items;
    expect(byAction.length).toBeGreaterThanOrEqual(5);
    expect(byAction.every((e: any) => e.action.startsWith("action."))).toBe(true);
    const q = (await khanh.get(`/api/v1/audit-events?q=${encodeURIComponent("Đặng Mai")}`)).json().data.items;
    expect(q.map((e: any) => e.id)).toContain("aud_12");
  });

  it("T65 phân trang cursor không trùng, không bỏ dòng", async () => {
    const p1 = await khanh.get("/api/v1/audit-events?limit=4");
    const ids1 = p1.json().data.items.map((e: any) => e.id);
    const next = p1.json().page.next_cursor;
    expect(next).toBeTruthy();
    const p2 = await khanh.get(`/api/v1/audit-events?limit=4&cursor=${next}`);
    const ids2 = p2.json().data.items.map((e: any) => e.id);
    expect(ids1.filter((x: string) => ids2.includes(x))).toHaveLength(0);
    const all = (await khanh.get("/api/v1/audit-events?limit=8")).json().data.items.map((e: any) => e.id);
    expect([...ids1, ...ids2]).toEqual(all);
  });

  it("T68 truy nguyên KPI → đề xuất → duyệt → lệnh → kết quả theo correlation_id", async () => {
    const r = await khanh.get("/api/v1/audit-events/trace?correlation_id=corr_rec_hist_verified");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.complete).toBe(true);
    const st = Object.fromEntries(d.stages.map((s: any) => [s.key, s]));
    expect(st.goal.items[0].id).toBe("gp_2026_11");
    expect(st.goal.events.map((e: any) => e.id)).toContain("aud_01");
    expect(st.proposal.items[0].id).toBe("rec_hist_verified");
    expect(st.approval.items[0].id).toBe("apv_hist_verified");
    expect(st.approval.items[0].detail).toContain("khớp");
    expect(st.action.items[0].id).toBe("ap_hist_verified");
    expect(st.result.items.map((i: any) => i.id)).toEqual(expect.arrayContaining(["op_hist_verified", "lr_hcm_budget"]));
    expect(d.events.map((e: any) => e.id)).toEqual(["aud_01", "aud_03", "aud_04", "aud_05", "aud_06", "aud_07", "aud_08"]);
    const viaReq = await khanh.get("/api/v1/audit-events/trace?request_id=req_aud_06");
    expect(viaReq.json().data.correlation_id).toBe("corr_rec_hist_verified");
    const partial = (await khanh.get("/api/v1/audit-events/trace?correlation_id=corr_gp_2026_11")).json().data;
    expect(partial.complete).toBe(false);
    expect(partial.missing).toContain("Đề xuất");
    expect((await khanh.get("/api/v1/audit-events/trace?correlation_id=corr_khong_co")).statusCode).toBe(404);
  });

  it("T59 + T07 xuất CSV theo quyền audit.export: che email, che secret, chống CSV injection, ghi nhật ký việc xuất", async () => {
    await t.db.tq(T1, "INSERT INTO audit_events (id, tenant_id, actor, actor_name, action, object_type, object_id, summary, correlation_id, request_id, occurred_at) VALUES ('aud_g_secret', $1, 'system', 'Gateway', 'connection.refreshed', 'connection', 'conn_meta', '=HYPERLINK(\"x\") access_token=EAAabcdefghijk12345 cho lien.he@example.com', 'corr_g_secret', 'req_g_secret', '2026-11-29T01:00:00Z')", [T1]);
    // Người không có audit.export (CEO + quản trị) bị từ chối
    const denied = await khanh.get("/api/v1/audit-events/export");
    expect(denied.statusCode).toBe(403);
    const tuan = await t.login("tuan@example.com");
    const r = await tuan.get("/api/v1/audit-events/export?days=30");
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toContain("text/csv");
    expect(r.headers["content-disposition"]).toContain("attachment");
    expect(r.headers["x-pii-redacted"]).toBe("true");
    const csv = r.body;
    expect(csv.split("\r\n")[0]).toContain("event_id,occurred_at_utc");
    expect(csv).toContain("aud_04");
    expect(csv).not.toContain("EAAabcdefghijk12345");
    expect(csv).toContain("[REDACTED]");
    expect(csv).not.toContain("lien.he@example.com");
    expect(csv).toContain("l***@example.com");
    expect(csv).toContain("\"'=HYPERLINK");
    // Danh sách trên giao diện cũng không lộ secret
    const list = (await tuan.get("/api/v1/audit-events?request_id=req_g_secret")).json().data.items[0];
    expect(list.summary).not.toContain("EAAabcdefghijk12345");
    const ev = (await tuan.get("/api/v1/audit-events?action=audit.exported&actor=usr_tuan")).json().data.items;
    expect(ev.length).toBe(1);
    expect(ev[0].summary).toContain("đã che");
  });
});

describe("S20 Bảo mật: bốn mắt, lưu trữ, phiên", () => {
  let admin2: Agent;
  it("cấu hình lưu trữ cần lý do, version và ghi nhật ký; không cho dưới 12 tháng", async () => {
    const g = (await khanh.get("/api/v1/settings/security")).json().data;
    expect(g.four_eyes).toBe(true);
    expect(g.retention.is_default).toBe(true);
    expect(g.version).toBe(0);
    const bad = await khanh.patch("/api/v1/settings/security", { audit_retention_months: 6, reason: "Thử rút ngắn", version: 0 }, { "idempotency-key": key("sec") });
    expect(bad.statusCode).toBe(422);
    const ok = await khanh.patch("/api/v1/settings/security", { audit_retention_months: 36, raw_retention_days: 730, reason: "Theo chính sách lưu trữ 2026", version: 0 }, { "idempotency-key": key("sec") });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.retention.audit_retention_months).toBe(36);
    expect(ok.json().data.version).toBe(1);
    const stale = await khanh.patch("/api/v1/settings/security", { audit_retention_months: 24, reason: "Bản cũ của tab khác", version: 0 }, { "idempotency-key": key("sec") });
    expect(stale.statusCode).toBe(409);
    const ev = (await khanh.get("/api/v1/audit-events?action=settings.retention_updated")).json().data.items;
    expect(ev[0].summary).toContain("24 → 36 tháng");
  });

  it("tắt bốn mắt cần policy.approve: quản trị viên thuần bị 403, CEO được", async () => {
    const inv = await khanh.post("/api/v1/memberships/invite", { email: "quantri2@example.com", name: "Quản Trị Hai", roles: ["tenant_admin"] }, { "idempotency-key": key("invite") });
    expect(inv.statusCode).toBe(201);
    admin2 = await t.login("quantri2@example.com");
    const v = (await admin2.get("/api/v1/settings/security")).json().data;
    expect(v.can_disable_four_eyes).toBe(false);
    const denied = await admin2.patch("/api/v1/settings/security", { four_eyes: false, reason: "Muốn tự duyệt", version: v.version }, { "idempotency-key": key("sec") });
    expect(denied.statusCode).toBe(403);
    const off = await khanh.patch("/api/v1/settings/security", { four_eyes: false, reason: "Thử nghiệm đội nhỏ", version: v.version }, { "idempotency-key": key("sec") });
    expect(off.statusCode).toBe(200);
    expect(off.json().data.four_eyes).toBe(false);
    const on = await admin2.patch("/api/v1/settings/security", { four_eyes: true, reason: "Bật lại bốn mắt", version: off.json().data.version }, { "idempotency-key": key("sec") });
    expect(on.statusCode).toBe(200);
    expect(on.json().data.four_eyes).toBe(true);
  });

  it("thu hồi một phiên đăng nhập: phiên đó bị đăng xuất ở request kế tiếp", async () => {
    const g = (await khanh.get("/api/v1/settings/security")).json().data;
    const s = g.sessions.find((x: any) => x.email === "quantri2@example.com");
    expect(s).toBeTruthy();
    expect(JSON.stringify(g.sessions)).not.toMatch(/ses_/);
    const mine = g.sessions.find((x: any) => x.is_current);
    const self = await khanh.post("/api/v1/settings/sessions/revoke", { handle: mine.handle, reason: "Tự đăng xuất" }, { "idempotency-key": key("ses") });
    expect(self.statusCode).toBe(422);
    const r = await khanh.post("/api/v1/settings/sessions/revoke", { handle: s.handle, reason: "Máy lạ đăng nhập" }, { "idempotency-key": key("ses") });
    expect(r.statusCode).toBe(200);
    expect((await admin2.get("/api/v1/overview")).statusCode).toBe(401);
  });
});

describe("S22 Thiết lập doanh nghiệp lần đầu", () => {
  it("doanh nghiệp chưa có CRM vẫn vào app; tối ưu lợi nhuận và chất lượng lead ghi chưa đủ dữ liệu", async () => {
    const ly = await t.login("lythanh@example.com");
    expect((await ly.get("/api/v1/overview")).statusCode).toBe(200);
    const r = await ly.get("/api/v1/onboarding");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.tenant.id).toBe(T2);
    const st = Object.fromEntries(d.steps.map((s: any) => [s.key, s.status]));
    expect(st).toEqual({ company: "done", brands: "done", knowledge: "done", connections: "done", crm: "pending", goals: "done" });
    expect(d.progress).toMatchObject({ done: 5, total: 6 });
    const cap = Object.fromEntries(d.capabilities.map((c: any) => [c.key, c]));
    expect(cap.profit_optimization.ready).toBe(false);
    expect(cap.profit_optimization.reason).toContain("Chưa đủ dữ liệu");
    expect(cap.profit_optimization.reason).toContain("CRM");
    expect(cap.lead_quality.ready).toBe(false);
    expect(cap.lead_quality.reason).toContain("Chưa đủ dữ liệu");
    expect(cap.ads_reporting.ready).toBe(true);
    expect(d.missing.map((m: any) => m.step)).toEqual(["crm"]);
  });

  it("bỏ qua CRM: checklist vẫn giữ việc còn thiếu, không coi là đã có dữ liệu; bước bắt buộc và bước đã có dữ liệu không bỏ qua được", async () => {
    const ly = await t.login("lythanh@example.com");
    const r = await ly.post("/api/v1/onboarding/skip", { step: "crm" }, { "idempotency-key": key("skip") });
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.steps.find((s: any) => s.key === "crm").status).toBe("skipped");
    expect(d.progress.done).toBe(5);
    expect(d.missing).toEqual([expect.objectContaining({ step: "crm", skipped: true })]);
    expect(d.capabilities.find((c: any) => c.key === "profit_optimization").ready).toBe(false);
    const ob = (await t.db.system.query<any>("SELECT onboarding FROM tenants WHERE id = $1", [T2])).rows[0].onboarding;
    expect(ob.skipped).toContain("crm");
    expect(ob.completed).not.toContain("crm");
    expect((await ly.post("/api/v1/onboarding/skip", { step: "company" }, { "idempotency-key": key("skip") })).statusCode).toBe(422);
    expect((await ly.post("/api/v1/onboarding/skip", { step: "connections" }, { "idempotency-key": key("skip") })).statusCode).toBe(422);
  });

  it("lưu thông tin doanh nghiệp: bắt buộc tên, ngành, múi giờ, tiền tệ; T05 không đổi được tenant khác", async () => {
    const ly = await t.login("lythanh@example.com");
    const g = (await ly.get("/api/v1/onboarding")).json().data;
    const base = { name: "Công ty Minh Hoạ B", sector: "Bán lẻ", timezone: "Asia/Ho_Chi_Minh", currency: "VND", owner_user_id: "usr_thanh", tax_code: "0109876543", website: "https://b.example.com", staff_size: "11-50", legal_form: "Công ty cổ phần", address: "Hà Nội (minh hoạ)" };
    const missing = await ly.patch("/api/v1/onboarding", { step: "company", data: { ...base, sector: "" }, version: g.tenant.version }, { "idempotency-key": key("ob") });
    expect(missing.statusCode).toBe(422);
    expect(missing.json().error.field_errors["data.sector"]).toBeTruthy();
    const tz = await ly.patch("/api/v1/onboarding", { step: "company", data: { ...base, timezone: "Mars/Olympus" }, version: g.tenant.version }, { "idempotency-key": key("ob") });
    expect(tz.statusCode).toBe(422);
    const cur = await ly.patch("/api/v1/onboarding", { step: "company", data: { ...base, currency: "USD" }, version: g.tenant.version }, { "idempotency-key": key("ob") });
    expect(cur.statusCode).toBe(422);
    expect(cur.json().error.field_errors["data.currency"]).toContain("khoá");
    const owner = await ly.patch("/api/v1/onboarding", { step: "company", data: { ...base, owner_user_id: "usr_hoang" }, version: g.tenant.version }, { "idempotency-key": key("ob") });
    expect(owner.statusCode).toBe(422);
    const ok = await ly.patch("/api/v1/onboarding", { step: "company", data: { ...base, name: "Công ty Minh Hoạ B (đã cập nhật)" }, version: g.tenant.version, tenant_id: T1 }, { "idempotency-key": key("ob") });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.tenant.name).toBe("Công ty Minh Hoạ B (đã cập nhật)");
    expect(ok.json().data.profile.tax_code).toBe("0109876543");
    expect(ok.json().data.owner.name).toBe("Lý Thanh");
    const t1 = (await t.db.system.query<any>("SELECT name FROM tenants WHERE id = $1", [T1])).rows[0];
    expect(t1.name).toBe("TAKI GROUP");
    const stale = await ly.patch("/api/v1/onboarding", { step: "company", data: base, version: g.tenant.version }, { "idempotency-key": key("ob") });
    expect(stale.statusCode).toBe(409);
    const nokey = await ly.patch("/api/v1/onboarding", { step: "company", data: base, version: ok.json().data.tenant.version });
    expect(nokey.statusCode).toBe(422);
    const ev = (await ly.get("/api/v1/audit-events?action=onboarding.company_saved")).json().data.items;
    expect(ev).toHaveLength(1);
  });

  it("hoàn tất chỉ bật chế độ quan sát: không nâng autonomy tài khoản; trả năng lực chưa đủ dữ liệu", async () => {
    const ly = await t.login("lythanh@example.com");
    const before = await t.db.tq<any>(T2, "SELECT id, autonomy FROM ad_accounts ORDER BY id");
    const r = await ly.post("/api/v1/onboarding/complete", {}, { "idempotency-key": key("done") });
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.default_autonomy).toBe("observation");
    expect(d.autonomy_raised).toBe(0);
    expect(d.already_completed).toBe(false);
    expect(d.missing_capabilities.map((c: any) => c.key)).toEqual(expect.arrayContaining(["profit_optimization", "lead_quality"]));
    const after = await t.db.tq<any>(T2, "SELECT id, autonomy FROM ad_accounts ORDER BY id");
    expect(after).toEqual(before);
    expect(after.every((a: any) => a.autonomy === "observation")).toBe(true);
    const again = await ly.post("/api/v1/onboarding/complete", {}, { "idempotency-key": key("done") });
    expect(again.json().data.already_completed).toBe(true);
    // Vẫn vào được các màn khác sau khi hoàn tất
    expect((await ly.get("/api/v1/overview")).statusCode).toBe(200);
  });

  it("tenant đầy đủ dữ liệu: 6/6, hoàn tất không đổi autonomy đang có của tài khoản", async () => {
    const g = (await khanh.get("/api/v1/onboarding")).json().data;
    expect(g.progress.done).toBe(6);
    expect(g.capabilities.find((c: any) => c.key === "profit_optimization").ready).toBe(true);
    const before = await t.db.tq<any>(T1, "SELECT id, autonomy FROM ad_accounts ORDER BY id");
    const r = await khanh.post("/api/v1/onboarding/complete", {}, { "idempotency-key": key("done") });
    expect(r.statusCode).toBe(200);
    expect(await t.db.tq<any>(T1, "SELECT id, autonomy FROM ad_accounts ORDER BY id")).toEqual(before);
  });

  it("quyền: kiểm toán không xem được thiết lập; marketing lead xem được nhưng không sửa", async () => {
    const tuan = await t.login("tuan@example.com");
    expect((await tuan.get("/api/v1/onboarding")).statusCode).toBe(403);
    const mh = await t.login("minhanh@example.com");
    const g = await mh.get("/api/v1/onboarding");
    expect(g.statusCode).toBe(200);
    expect(g.json().data.can_manage).toBe(false);
    const p = await mh.post("/api/v1/onboarding/skip", { step: "goals" }, { "idempotency-key": key("skip") });
    expect(p.statusCode).toBe(403);
  });
});
