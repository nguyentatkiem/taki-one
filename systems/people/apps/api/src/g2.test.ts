/**
 * Nghiệm thu nhóm G2: cổng nhân viên (S09), hộp phê duyệt + uỷ quyền (S10), tổng quan chấm công (S11),
 * nhật ký log gốc (S12), chấm công di động (S15), nhận log thiết bị (webhook ký HMAC, đồng bộ phát lại).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runQueueOnce } from "@taki/runtime";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";
import { demoDeviceSecret, deviceSignature } from "./routes/modules/g2-clock";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

const q = async <T = any>(sql: string, params: unknown[] = [], tenant = "tn_taki"): Promise<T[]> => (await t.db.tq(tenant, sql, params)) as T[];
const outbox = async (type: string, aggregateId?: string) => (await t.db.system.query<any>(`SELECT * FROM outbox_events WHERE type = $1${aggregateId ? " AND aggregate_id = $2" : ""}`, aggregateId ? [type, aggregateId] : [type])).rows;

async function webhook(app: TestApp, connectorId: string, body: unknown, opts: { tenant?: string; ts?: number; badSig?: boolean } = {}) {
  const tenant = opts.tenant ?? "tn_taki";
  const ts = opts.ts ?? Math.floor(app.clock.now().getTime() / 1000);
  let sig = deviceSignature(demoDeviceSecret(`demo://${connectorId}/v1`), ts, tenant, connectorId, body);
  if (opts.badSig) sig = sig.slice(0, -4) + "AAAA";
  return app.app.inject({ method: "POST", url: `/api/v1/device-webhooks/${connectorId}`, payload: body as object, headers: { "x-taki-tenant": tenant, "x-device-signature": `t=${ts},v1=${sig}` } });
}

let clockN = 0;
function clockBody(extra: Record<string, unknown> = {}) {
  clockN++;
  return { client_event_id: `g2test-${process.pid}-${clockN}-${Date.now()}`, occurred_at: "2026-12-02T09:20:00+07:00", timezone: "Asia/Ho_Chi_Minh", site_id: "loc_hn", direction: "IN", source: "mobile", ...extra };
}

async function decide(a: Agent, id: string, decision: "approved" | "rejected" | "changes_requested", opts: { hash?: string | null; reason?: string; key?: Record<string, string> } = {}) {
  let hash = opts.hash;
  if (hash === undefined && decision === "approved") hash = (await a.get(`/api/v1/approvals/${id}`)).json().data?.subject_hash ?? null;
  return a.post(`/api/v1/approvals/${id}/decisions`, { decision, ...(hash ? { expected_subject_hash: hash } : {}), ...(opts.reason ? { reason: opts.reason } : {}) }, opts.key ?? idem("dec"));
}

describe("S09 Cổng nhân viên", () => {
  it("portal của NV001: ca hôm nay 08:30-17:30 theo lịch công bố, số dư phép 6 ngày từ ledger, yêu cầu của tôi, không dữ liệu đồng nghiệp", async () => {
    const linh = await t.login("linh@example.com");
    const r = await linh.get("/api/v1/me/portal");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.self.employee_code).toBe("NV001");
    expect(d.today.shift.start_local).toBe("08:30");
    expect(d.today.shift.end_local).toBe("17:30");
    expect(d.leave.primary.available_days).toBe("6");
    expect(d.leave.primary.reserved).toBe(960);
    expect(d.requests.pending_count).toBeGreaterThanOrEqual(1);
    expect(d.requests.items.some((x: { id: string }) => x.id === "lr_nv001_1221")).toBe(true);
    expect(d.week).toHaveLength(7);
    expect(JSON.stringify(d)).not.toContain("emp_nv002");
    expect(d.beneficiary.current.account_last4).toMatch(/^\d{4}$/);
    expect(JSON.stringify(d)).not.toContain("tok_acct");
  });

  it("T004 employee_id/employment_id client gửi bị bỏ qua: luôn dùng hồ sơ của phiên", async () => {
    const linh = await t.login("linh@example.com");
    const ps = await linh.get("/api/v1/me/payslips?employment_id=emp_nv002");
    expect(ps.statusCode).toBe(200);
    expect(ps.json().data.items.length).toBeGreaterThan(0);
    expect(ps.json().data.items.every((x: { id: string }) => x.id.endsWith("_nv001"))).toBe(true);
    expect(ps.json().meta.warnings.join(" ")).toContain("bỏ qua");
    const r = await linh.post("/api/v1/me/profile-requests", { employment_id: "emp_nv002", employee_id: "emp_nv002", field: "preferred_name", new_value: "Linh Hoàng", reason: "Đổi tên thường gọi cho thẻ nhân viên" }, idem());
    expect(r.statusCode).toBe(201);
    const row = (await q("SELECT employment_id FROM profile_change_requests WHERE id = $1", [r.json().data.id]))[0];
    expect(row.employment_id).toBe("emp_nv001");
    expect(r.json().meta.warnings.join(" ")).toContain("employment_id");
  });

  it("T082 nhân viên chỉ mở được phiếu lương đã công bố của mình; phiếu đồng nghiệp → 404", async () => {
    const linh = await t.login("linh@example.com");
    const own = await linh.get("/api/v1/me/payslips/ps_run_2026_10_reg_1_nv001");
    expect(own.statusCode).toBe(200);
    expect(own.json().data.totals.net).toBe("17979500");
    expect(own.json().data.lines.length).toBeGreaterThan(0);
    expect((await linh.get("/api/v1/me/payslips/ps_run_2026_10_reg_1_nv002")).statusCode).toBe(404);
    const nam = await t.login("nam@example.com");
    const list = (await nam.get("/api/v1/me/payslips")).json().data.items as { id: string }[];
    expect(list.every((x) => x.id.endsWith("_nv002"))).toBe(true);
    expect((await nam.get("/api/v1/me/payslips/ps_run_2026_10_reg_1_nv001")).statusCode).toBe(404);
  });

  it("T083 đã xem ≠ đã chi: trạng thái chi trả là trục riêng; mở phiếu không đổi chi trả hay ticket", async () => {
    const linh = await t.login("linh@example.com");
    const slipId = "ps_run_2026_10_reg_1_nv001";
    const before = (await linh.get("/api/v1/me/payslips")).json().data.items.find((x: { id: string }) => x.id === slipId);
    expect(before.status).toBe("viewed");
    expect(before.payment_state).toBe("settled");
    // ngân hàng chưa rõ kết quả: phiếu vẫn "đã xem" nhưng chi trả là "đang đối soát", không phải "đã chi"
    await t.db.tenantTx("tn_taki", (x) => x.query("UPDATE payment_instructions SET state = 'unknown' WHERE employment_id = 'emp_nv001' AND obligation_id IN (SELECT id FROM payment_obligations WHERE run_id = 'run_2026_10_reg_1')"));
    await t.db.tenantTx("tn_taki", (x) => x.query("UPDATE payslips SET status = 'published', first_viewed_at = NULL WHERE id = $1", [slipId]));
    const tickets = await q("SELECT id, status FROM payroll_tickets ORDER BY id");
    const audits0 = (await q("SELECT count(*)::int AS n FROM audit_events WHERE action = 'payslip.opened' AND object_id = $1", [slipId]))[0].n;
    const opened = await linh.get(`/api/v1/me/payslips/${slipId}`);
    expect(opened.statusCode).toBe(200);
    expect(opened.json().data.payment_state).toBe("unknown");
    expect(opened.json().data.payment_state_label).toContain("đối soát");
    expect(await outbox("PayslipOpened", slipId)).toHaveLength(1);
    // G2 không tự sửa bảng phiếu lương của G5; trạng thái chi trả và ticket giữ nguyên
    expect((await q("SELECT status FROM payslips WHERE id = $1", [slipId]))[0].status).toBe("published");
    expect((await q("SELECT state FROM payment_instructions WHERE employment_id = 'emp_nv001' AND obligation_id IN (SELECT id FROM payment_obligations WHERE run_id = 'run_2026_10_reg_1')"))[0].state).toBe("unknown");
    expect(await q("SELECT id, status FROM payroll_tickets ORDER BY id")).toEqual(tickets);
    expect((await q("SELECT count(*)::int AS n FROM audit_events WHERE action = 'payslip.opened' AND object_id = $1", [slipId]))[0].n).toBe(audits0 + 1);
  });

  it("đổi tài khoản nhận lương: bắt buộc step-up, chỉ lưu token + 4 số cuối, C&B xác minh (cũng cần step-up) rồi mới áp dụng", async () => {
    const linh = await t.login("linh@example.com");
    const raw = "0123456789012";
    const payload = { bank_code: "NHB", bank_name: "Ngân hàng B (minh hoạ)", account_number: raw, holder_name: "Hoàng Mai Linh", reason: "Chuyển sang tài khoản chính chủ mới" };
    const no = await linh.post("/api/v1/me/beneficiary-changes", payload, idem());
    expect(no.statusCode).toBe(401);
    expect(no.json().code).toBe("STEP_UP_REQUIRED");
    await linh.stepUp();
    const r = await linh.post("/api/v1/me/beneficiary-changes", payload, idem());
    expect(r.statusCode).toBe(201);
    expect(r.json().data.account_last4).toBe("9012");
    expect(r.body).not.toContain(raw);
    const reqId = r.json().data.id;
    const aprId = r.json().data.approval_id;
    // số tài khoản thô không tồn tại ở bất kỳ bảng nào
    for (const tbl of ["beneficiary_versions", "beneficiary_change_requests", "audit_events", "approval_requests", "idempotency_keys"]) {
      const rows = await q(`SELECT * FROM ${tbl}`);
      expect(JSON.stringify(rows)).not.toContain(raw);
    }
    expect(JSON.stringify((await t.db.system.query("SELECT payload FROM outbox_events")).rows)).not.toContain(raw);
    const me = (await linh.get("/api/v1/me/beneficiary")).json().data;
    expect(JSON.stringify(me)).not.toContain("tok_acct");
    expect(me.requests[0].status).toBe("pending_verification");
    expect(me.current.account_last4).not.toBe("9012");
    // C&B xác minh: thiếu step-up → chặn; có step-up → áp dụng
    const trang = await t.login("trang@example.com");
    const inbox = (await trang.get("/api/v1/approvals?group=pay")).json().data.items as { id: string; can_decide: boolean }[];
    expect(inbox.find((x) => x.id === aprId)?.can_decide).toBe(true);
    const noStep = await decide(trang, aprId, "approved");
    expect(noStep.statusCode).toBe(401);
    expect(noStep.json().code).toBe("STEP_UP_REQUIRED");
    await trang.stepUp();
    const ok = await decide(trang, aprId, "approved");
    expect(ok.statusCode).toBe(200);
    const vers = await q("SELECT status, account_last4 FROM beneficiary_versions WHERE employment_id = 'emp_nv001' ORDER BY created_at");
    expect(vers.filter((v) => v.status === "active")).toHaveLength(1);
    expect(vers.find((v) => v.status === "active").account_last4).toBe("9012");
    expect(vers.some((v) => v.status === "superseded")).toBe(true);
    expect((await q("SELECT status FROM beneficiary_change_requests WHERE id = $1", [reqId]))[0].status).toBe("applied");
    const evt = await outbox("BeneficiaryVersionChanged");
    expect(evt).toHaveLength(1);
    expect(Object.keys(evt[0].payload).sort()).toEqual(["beneficiary_version_id", "employment_id", "previous_version_id", "request_id"]);
  });
});

describe("S10 Hộp phê duyệt và uỷ quyền", () => {
  it("yêu cầu sửa hồ sơ → approval profile_change cho HR; duyệt đúng hash → áp vào hồ sơ, phiên bản tăng, nhân viên nhận thông báo", async () => {
    const linh = await t.login("linh@example.com");
    const r = await linh.post("/api/v1/me/profile-requests", { field: "phone", new_value: "0912 345 678", reason: "Đổi số điện thoại liên hệ" }, idem());
    expect(r.statusCode).toBe(201);
    const aprId = r.json().data.approval_id;
    const ver0 = (await q("SELECT version FROM persons WHERE id = 'per_nv001'"))[0].version;
    const lan = await t.login("lan@example.com");
    const list = (await lan.get("/api/v1/approvals?tab=pending&group=people")).json().data;
    const item = list.items.find((x: { id: string }) => x.id === aprId);
    expect(item.can_decide).toBe(true);
    expect(item.kind_label).toBe("Sửa hồ sơ");
    const det = (await lan.get(`/api/v1/approvals/${aprId}`)).json().data;
    expect(det.subject.after.value).toBe("0912345678");
    expect(det.timeline).toHaveLength(3);
    const ok = await decide(lan, aprId, "approved", { hash: det.subject_hash });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.result.status).toBe("applied");
    const p = (await q("SELECT phone, version FROM persons WHERE id = 'per_nv001'"))[0];
    expect(p.phone).toBe("0912345678");
    expect(p.version).toBe(ver0 + 1);
    expect((await q("SELECT count(*)::int AS n FROM notifications WHERE user_id = 'usr_linh' AND kind = 'profile_change_applied'"))[0].n).toBe(1);
  });

  it("T064 quyết định gửi hai lần cùng Idempotency-Key → một quyết định; khác key → CONFLICT", async () => {
    const linh = await t.login("linh@example.com");
    const r = await linh.post("/api/v1/me/profile-requests", { field: "personal_email", new_value: "linh.moi@example.net", reason: "Email cá nhân mới" }, idem());
    const aprId = r.json().data.approval_id;
    const lan = await t.login("lan@example.com");
    const hash = (await lan.get(`/api/v1/approvals/${aprId}`)).json().data.subject_hash;
    const key = idem("t064");
    const a1 = await decide(lan, aprId, "approved", { hash, key });
    const a2 = await decide(lan, aprId, "approved", { hash, key });
    expect(a1.statusCode).toBe(200);
    expect(a2.statusCode).toBe(200);
    expect(a2.headers["idempotent-replay"]).toBe("true");
    expect(a2.json()).toEqual(a1.json());
    expect((await q("SELECT count(*)::int AS n FROM approval_decisions WHERE request_id = $1", [aprId]))[0].n).toBe(1);
    const a3 = await decide(lan, aprId, "approved", { hash });
    expect(a3.statusCode).toBe(409);
    expect(a3.json().code).toBe("CONFLICT");
    expect((await q("SELECT count(*)::int AS n FROM approval_decisions WHERE request_id = $1", [aprId]))[0].n).toBe(1);
  });

  it("SEGREGATION_VIOLATION: người gửi không tự duyệt yêu cầu của chính mình (nút bị khoá kèm lý do, server chặn, ghi audit)", async () => {
    const lan = await t.login("lan@example.com");
    const r = await lan.post("/api/v1/me/profile-requests", { field: "preferred_name", new_value: "Lan Anh", reason: "Tên thường gọi trên hệ thống" }, idem());
    expect(r.statusCode).toBe(201);
    const aprId = r.json().data.approval_id;
    const item = (await lan.get("/api/v1/approvals?tab=pending")).json().data.items.find((x: { id: string }) => x.id === aprId);
    expect(item.can_decide).toBe(false);
    expect(item.self_request).toBe(true);
    expect(item.block_reason).toContain("tự duyệt");
    const d = await decide(lan, aprId, "approved", { hash: r.json().data.subject_hash });
    expect(d.statusCode).toBe(403);
    expect(d.json().code).toBe("SEGREGATION_VIOLATION");
    expect((await q("SELECT count(*)::int AS n FROM approval_decisions WHERE request_id = $1", [aprId]))[0].n).toBe(0);
    expect((await q("SELECT count(*)::int AS n FROM audit_events WHERE action = 'approval.denied' AND object_id = $1", [aprId]))[0].n).toBeGreaterThanOrEqual(1);
  });

  it("APPROVAL_STALE: hash người duyệt xem khác bản đang chờ, hoặc hồ sơ đổi sau khi gửi duyệt", async () => {
    const linh = await t.login("linh@example.com");
    const r = await linh.post("/api/v1/me/profile-requests", { field: "address", new_value: "Số 1 đường Minh Hoạ, Hà Đông", reason: "Chuyển nhà" }, idem());
    const aprId = r.json().data.approval_id;
    const lan = await t.login("lan@example.com");
    const wrong = await decide(lan, aprId, "approved", { hash: "khong-dung-hash" });
    expect(wrong.statusCode).toBe(409);
    expect(wrong.json().code).toBe("APPROVAL_STALE");
    await t.db.tenantTx("tn_taki", (x) => x.query("UPDATE persons SET version = version + 1 WHERE id = 'per_nv001'"));
    const item = (await lan.get(`/api/v1/approvals/${aprId}`)).json().data;
    expect(item.stale).toBe(true);
    expect(item.can_decide).toBe(false);
    const stale = await decide(lan, aprId, "approved", { hash: item.subject_hash });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe("APPROVAL_STALE");
    // từ chối thì không cần hash nhưng bắt buộc lý do
    expect((await decide(lan, aprId, "rejected")).statusCode).toBe(422);
    const rej = await decide(lan, aprId, "changes_requested", { reason: "Vui lòng gửi lại sau khi cập nhật hồ sơ" });
    expect(rej.statusCode).toBe(200);
    expect((await q("SELECT status FROM profile_change_requests WHERE id = $1", [r.json().data.id]))[0].status).toBe("rejected");
  });

  it("quản lý không thấy và không duyệt được yêu cầu của người ngoài phạm vi (404, không lộ tồn tại)", async () => {
    const nam = await t.login("nam@example.com");
    const list = (await nam.get("/api/v1/approvals?tab=pending")).json().data.items as { id: string }[];
    expect(list.some((x) => x.id === "apr_lr_nv044_1214")).toBe(false);
    expect(list.some((x) => x.id === "apr_lr_nv001_1221")).toBe(true);
    expect((await nam.get("/api/v1/approvals/apr_lr_nv044_1214")).statusCode).toBe(404);
    const d = await nam.post("/api/v1/approvals/apr_lr_nv044_1214/decisions", { decision: "rejected", reason: "Thử duyệt ngoài phạm vi" }, idem());
    expect(d.statusCode).toBe(404);
    expect((await q("SELECT count(*)::int AS n FROM approval_decisions WHERE request_id = 'apr_lr_nv044_1214'"))[0].n).toBe(0);
    const my = await t.login("my@example.com");
    expect((await my.get("/api/v1/approvals?tab=pending")).json().data.items.some((x: { id: string }) => x.id === "apr_lr_nv044_1214")).toBe(true);
  });

  it("loại phê duyệt chưa có module xử lý → CAPABILITY_UNAVAILABLE, không ghi quyết định", async () => {
    await t.db.tenantTx("tn_taki", (x) => x.query("INSERT INTO approval_requests (id, tenant_id, legal_entity_id, kind, subject_type, subject_id, subject_version, subject_hash, title, requested_by, assignee_role, state, created_at, updated_at, version) VALUES ('apr_g2_unknown','tn_taki','le_taki','g2_khong_co_handler','misc','x1',1,'h1','Loại thử chưa hỗ trợ','usr_bao','hr_ops','pending',$1,$1,1)", [t.clock.nowIso()]));
    const lan = await t.login("lan@example.com");
    const item = (await lan.get("/api/v1/approvals/apr_g2_unknown")).json().data;
    expect(item.can_decide).toBe(false);
    expect(item.handler_registered).toBe(false);
    const d = await decide(lan, "apr_g2_unknown", "approved", { hash: "h1" });
    expect(d.statusCode).toBe(422);
    expect(d.json().code).toBe("CAPABILITY_UNAVAILABLE");
    expect((await q("SELECT state FROM approval_requests WHERE id = 'apr_g2_unknown'"))[0].state).toBe("pending");
  });

  it("uỷ quyền không vượt quyền người uỷ quyền; người được uỷ quyền duyệt theo uỷ quyền còn hiệu lực (ghi delegated_from)", async () => {
    const nam = await t.login("nam@example.com");
    const over = await nam.post("/api/v1/delegations", { delegate_user_id: "usr_lan", kinds: ["payroll_approve"], valid_from: "2026-12-02T09:00:00+07:00", valid_to: "2026-12-05T18:00:00+07:00", reason: "Thử uỷ quyền vượt quyền" }, idem());
    expect(over.statusCode).toBe(403);
    expect(over.json().code).toBe("SCOPE_DENIED");
    const self = await nam.post("/api/v1/delegations", { delegate_user_id: "usr_nam", kinds: ["clock_explanation"], valid_from: "2026-12-02T09:00:00+07:00", valid_to: "2026-12-05T18:00:00+07:00", reason: "Tự uỷ quyền" }, idem());
    expect(self.statusCode).toBe(422);
    const ok = await nam.post("/api/v1/delegations", { delegate_user_id: "usr_lan", kinds: ["clock_explanation"], valid_from: "2026-12-02T09:00:00+07:00", valid_to: "2026-12-05T18:00:00+07:00", reason: "Đi gặp khách hàng 3 ngày" }, idem());
    expect(ok.statusCode).toBe(201);
    const dup = await nam.post("/api/v1/delegations", { delegate_user_id: "usr_lan", kinds: ["clock_explanation"], valid_from: "2026-12-03T09:00:00+07:00", valid_to: "2026-12-04T18:00:00+07:00", reason: "Trùng khoảng" }, idem());
    expect(dup.statusCode).toBe(422);
    expect(dup.json().code).toBe("TEMPORAL_OVERLAP");
    // giải trình của NV001 giao cho quản lý trực tiếp (nam); lan duyệt theo uỷ quyền
    const linh = await t.login("linh@example.com");
    const ev = await linh.post("/api/v1/clock-events", clockBody({ occurred_at: "2026-12-02T07:40:00+07:00", location_status: "denied" }), idem());
    const ex = await linh.post("/api/v1/clock-explanations", { event_id: ev.json().data.event_id, kind: "location_unverified", reason: "Điện thoại tắt định vị vì hết pin, tôi có mặt tại văn phòng" }, idem());
    expect(ex.statusCode).toBe(201);
    expect(ex.json().data.assignee_role).toBe("manager");
    const lan = await t.login("lan@example.com");
    const item = (await lan.get("/api/v1/approvals?tab=pending")).json().data.items.find((x: { id: string }) => x.id === ex.json().data.approval_id);
    expect(item.via).toBe("delegation");
    expect(item.delegated_from.id).toBe("usr_nam");
    expect(item.can_decide).toBe(true);
    const d = await decide(lan, ex.json().data.approval_id, "approved");
    expect(d.statusCode).toBe(200);
    expect((await q("SELECT delegated_from FROM approval_decisions WHERE request_id = $1", [ex.json().data.approval_id]))[0].delegated_from).toBe("usr_nam");
    expect((await q("SELECT proof_state FROM clock_event_proofs WHERE event_id = $1", [ev.json().data.event_id]))[0].proof_state).toBe("explanation_accepted");
  });

  it("duyệt hàng loạt chỉ cho cùng loại; mỗi yêu cầu kiểm tra quyền và hash riêng", async () => {
    const linh = await t.login("linh@example.com");
    const nam = await t.login("nam@example.com");
    const r1 = await linh.post("/api/v1/me/profile-requests", { field: "address", new_value: "Số 9 phố Minh Hoạ, Hà Đông", reason: "Cập nhật địa chỉ mới" }, idem());
    const r2 = await nam.post("/api/v1/me/profile-requests", { field: "preferred_name", new_value: "Nam Vũ", reason: "Tên thường gọi trong nhóm" }, idem());
    expect(r1.statusCode).toBe(201);
    expect(r2.statusCode).toBe(201);
    const lan = await t.login("lan@example.com");
    const mixed = await lan.post("/api/v1/approvals/bulk-decisions", { ids: [r1.json().data.approval_id, "apr_lr_nv001_1221"], decision: "approved", expected_hashes: {} }, idem());
    expect(mixed.statusCode).toBe(422);
    const ok = await lan.post("/api/v1/approvals/bulk-decisions", { ids: [r1.json().data.approval_id, r2.json().data.approval_id], decision: "approved", expected_hashes: { [r1.json().data.approval_id]: r1.json().data.subject_hash, [r2.json().data.approval_id]: "sai-hash" } }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.ok).toBe(1);
    expect(ok.json().data.results.find((x: { id: string }) => x.id === r2.json().data.approval_id).code).toBe("APPROVAL_STALE");
  });

  it("cross-tenant: người tenant Beta không thấy, không quyết định approval và không đọc log của tenant chính", async () => {
    const thanh = await t.login("thanh@example.com");
    const list = (await thanh.get("/api/v1/approvals?tab=pending")).json().data.items as { id: string }[];
    expect(list.some((x) => x.id.startsWith("apr_lr_") || x.id.startsWith("apr_run"))).toBe(false);
    expect((await thanh.get("/api/v1/approvals/apr_lr_nv001_1221")).statusCode).toBe(404);
    expect((await thanh.post("/api/v1/approvals/apr_lr_nv001_1221/decisions", { decision: "rejected", reason: "Thử chéo tenant" }, idem())).statusCode).toBe(404);
    const evId = (await q("SELECT id FROM attendance_events WHERE employment_id = 'emp_nv001' LIMIT 1"))[0].id;
    expect((await thanh.get(`/api/v1/attendance-events/${evId}`)).statusCode).toBe(404);
    const ev = (await thanh.get("/api/v1/attendance-events?from=2026-12-01&to=2026-12-02")).json().data.items;
    expect(ev).toHaveLength(0);
    expect((await q("SELECT count(*)::int AS n FROM approval_requests", [], "tn_beta"))[0].n).toBe(0);
  });

  it("nhân viên không vào được hộp phê duyệt và nhật ký log; quản lý chỉ thấy log của đội mình", async () => {
    const linh = await t.login("linh@example.com");
    expect((await linh.get("/api/v1/approvals")).statusCode).toBe(403);
    expect((await linh.get("/api/v1/attendance-events")).statusCode).toBe(403);
    expect((await linh.get("/api/v1/attendance-summary")).statusCode).toBe(403);
    const nam = await t.login("nam@example.com");
    const items = (await nam.get("/api/v1/attendance-events?from=2026-12-01&to=2026-12-02&limit=200")).json().data.items as { employee_code: string }[];
    expect(items.length).toBeGreaterThan(0);
    const codes = new Set(items.map((x) => x.employee_code));
    const team = new Set((await nam.get("/api/v1/directory")).json().data.map((x: { employee_code: string }) => x.employee_code));
    expect([...codes].every((c) => team.has(c))).toBe(true);
    const sum = (await nam.get("/api/v1/attendance-summary")).json().data;
    expect(sum.counts.scheduled_count).toBeLessThanOrEqual(18);
  });
});

describe("S15 Chấm công di động", () => {
  it("T036 server tự tính vùng từ toạ độ + sai số + bán kính, không tin cờ inside_geofence client gửi", async () => {
    const linh = await t.login("linh@example.com");
    const far = await linh.post("/api/v1/clock-events", clockBody({ location: { latitude: 21.0285, longitude: 105.8542, accuracy_m: 12 }, inside_geofence: true }), idem());
    expect(far.statusCode).toBe(201);
    const d = far.json().data;
    expect(d.geofence.result).toBe("outside");
    expect(d.geofence.computed_by).toBe("server");
    expect(d.proof_state).toBe("needs_review");
    expect(d.review_reasons.join(" ")).toContain("tự báo");
    const row = (await q("SELECT geofence_result, status FROM attendance_events WHERE id = $1", [d.event_id]))[0];
    expect(row).toEqual({ geofence_result: "outside", status: "accepted" });
    expect((await q("SELECT client_claim_inside FROM clock_event_proofs WHERE event_id = $1", [d.event_id]))[0].client_claim_inside).toBe(true);
    const near = await linh.post("/api/v1/clock-events", clockBody({ direction: "OUT", occurred_at: "2026-12-02T09:25:00+07:00", location: { latitude: 20.9801, longitude: 105.7901, accuracy_m: 10 }, inside_geofence: false }), idem());
    expect(near.json().data.geofence.result).toBe("inside");
    expect(near.json().data.proof_state).toBe("verified");
  });

  it("T010 từ chối GPS hoặc sai số lớn: vẫn chấm được, chờ giải trình, không kết luận gian lận; giải trình gửi quản lý", async () => {
    const linh = await t.login("linh@example.com");
    const denied = await linh.post("/api/v1/clock-events", clockBody({ occurred_at: "2026-12-02T08:20:00+07:00", location_status: "denied" }), idem());
    expect(denied.statusCode).toBe(201);
    expect(denied.json().data.status).toBe("accepted");
    expect(denied.json().data.geofence.result).toBe("not_collected");
    expect(denied.json().data.proof_state).toBe("needs_review");
    expect(denied.json().data.message).toContain("không phải kết luận vi phạm");
    const blurry = await linh.post("/api/v1/clock-events", clockBody({ occurred_at: "2026-12-02T08:21:00+07:00", location: { latitude: 20.98, longitude: 105.79, accuracy_m: 300 } }), idem());
    expect(blurry.json().data.geofence.result).toBe("uncertain");
    expect(blurry.json().data.review_reasons.join(" ")).toContain("vượt ngưỡng");
    const sites = (await linh.get("/api/v1/clock-sites")).json().data;
    expect(sites.policy.continuous_tracking).toBe(false);
    expect(sites.policy.biometric_enabled).toBe(false);
    expect(sites.needs_review.some((x: { id: string }) => x.id === denied.json().data.event_id)).toBe(true);
    expect(sites.recent.every((x: { proof_state: string }) => !/fraud|violation/.test(x.proof_state))).toBe(true);
    const ex = await linh.post("/api/v1/clock-explanations", { event_id: denied.json().data.event_id, kind: "location_unverified", reason: "Tôi tắt định vị nhầm, đã có mặt tại văn phòng Hà Đông" }, idem());
    expect(ex.statusCode).toBe(201);
    const again = await linh.post("/api/v1/clock-explanations", { event_id: denied.json().data.event_id, kind: "other", reason: "Gửi lại giải trình lần hai cho cùng lần chấm" }, idem());
    expect(again.statusCode).toBe(409);
    const nam = await t.login("nam@example.com");
    const item = (await nam.get("/api/v1/approvals?group=time")).json().data.items.find((x: { id: string }) => x.id === ex.json().data.approval_id);
    expect(item.can_decide).toBe(true);
    expect((await nam.get(`/api/v1/approvals/${ex.json().data.approval_id}`)).json().data.subject.evidence.join(" ")).toContain("không phải bằng chứng gian lận");
  });

  it("T035 offline gửi lại nhiều lần cùng client_event_id: một event, máy chủ xác nhận cùng event_id; khác nội dung → CONFLICT", async () => {
    const linh = await t.login("linh@example.com");
    const body = clockBody({ occurred_at: "2026-12-02T08:05:00+07:00", offline: true, client_queued_at: "2026-12-02T08:05:01+07:00", location: { latitude: 20.9801, longitude: 105.7901, accuracy_m: 8 } });
    const r1 = await linh.post("/api/v1/clock-events", body, idem());
    const r2 = await linh.post("/api/v1/clock-events", body, idem());
    const r3 = await linh.post("/api/v1/clock-events", body, idem());
    expect(r1.statusCode).toBe(201);
    expect(r1.json().data.duplicate).toBe(false);
    expect(r1.json().data.proof_state).toBe("needs_review");
    expect(r2.statusCode).toBe(200);
    expect(r2.json().data.duplicate).toBe(true);
    expect(r3.json().data.event_id).toBe(r1.json().data.event_id);
    expect((await q("SELECT count(*)::int AS n FROM attendance_events WHERE client_event_id = $1", [body.client_event_id]))[0].n).toBe(1);
    expect(await outbox("AttendanceEventAccepted", r1.json().data.event_id)).toHaveLength(1);
    const changed = await linh.post("/api/v1/clock-events", { ...body, occurred_at: "2026-12-02T08:06:00+07:00" }, idem());
    expect(changed.statusCode).toBe(409);
    const late = await linh.post("/api/v1/clock-events", clockBody({ occurred_at: "2026-11-25T08:00:00+07:00", offline: true }), idem());
    expect(late.statusCode).toBe(422);
  });

  it("log chấp nhận ghi outbox AttendanceEventAccepted chỉ mang employment_id, business_date, event_id", async () => {
    const linh = await t.login("linh@example.com");
    const r = await linh.post("/api/v1/clock-events", clockBody({ occurred_at: "2026-12-02T09:28:00+07:00", direction: "out", location: { latitude: 20.9802, longitude: 105.79, accuracy_m: 5 } }), idem());
    const ev = await outbox("AttendanceEventAccepted", r.json().data.event_id);
    expect(ev).toHaveLength(1);
    expect(ev[0].payload).toEqual({ employment_id: "emp_nv001", business_date: "2026-12-02", event_id: r.json().data.event_id });
  });
});

describe("Nhận log thiết bị (webhook ký HMAC)", () => {
  const evBody = (events: Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({ device_id: "dev_hn_01", batch_id: "b-g2-1", events, ...extra });

  it("T025 webhook gửi cùng event hai lần → một event logic, một outbox", async () => {
    const body = evBody([{ device_event_id: "g2-t025-a", user_code: "NV040", occurred_at: "2026-12-02T09:05:00+07:00", direction: "out" }, { device_event_id: "g2-t025-b", user_code: "NV041", occurred_at: "2026-12-02T09:06:00+07:00", direction: "out" }]);
    const r1 = await webhook(t, "con_dev_hn", body);
    expect(r1.statusCode).toBe(200);
    expect(r1.json().data.accepted).toBe(2);
    const r2 = await webhook(t, "con_dev_hn", body);
    expect(r2.json().data.accepted).toBe(0);
    expect(r2.json().data.duplicates).toBe(2);
    expect(r2.json().data.events.map((x: { event_id: string }) => x.event_id)).toEqual(r1.json().data.events.map((x: { event_id: string }) => x.event_id));
    expect((await q("SELECT count(*)::int AS n FROM attendance_events WHERE source_key = 'con_dev_hn:g2-t025-a'"))[0].n).toBe(1);
    expect(await outbox("AttendanceEventAccepted", r1.json().data.events[0].event_id)).toHaveLength(1);
  });

  it("T026 hai event hợp lệ cùng giây, khác source ID đều được giữ; thiếu ID → fingerprint ổn định theo bản ghi gốc + lô", async () => {
    const same = "2026-12-02T09:07:30+07:00";
    const r = await webhook(t, "con_dev_hn", evBody([{ device_event_id: "g2-t026-1", user_code: "NV042", occurred_at: same, direction: "in" }, { device_event_id: "g2-t026-2", user_code: "NV042", occurred_at: same, direction: "in" }]));
    expect(r.json().data.accepted).toBe(2);
    const ids = r.json().data.events.map((x: { event_id: string }) => x.event_id);
    expect(new Set(ids).size).toBe(2);
    const fp = evBody([{ user_code: "NV043", occurred_at: "2026-12-02T09:08:00+07:00", direction: "in", raw: "NV043;2026-12-02 09:08:00;IN" }], { batch_id: "file-0812" });
    const f1 = await webhook(t, "con_dev_hn", fp);
    const f2 = await webhook(t, "con_dev_hn", fp);
    expect(f1.json().data.events[0].key_kind).toBe("fingerprint");
    expect(f1.json().data.accepted).toBe(1);
    expect(f2.json().data.duplicates).toBe(1);
    expect(f2.json().data.events[0].event_id).toBe(f1.json().data.events[0].event_id);
  });

  it("chữ ký sai, hết hạn hoặc sai tenant → 401; connector chưa xác minh đẩy log → CAPABILITY_UNAVAILABLE; mã chưa ánh xạ → chờ, không tính công", async () => {
    const body = evBody([{ device_event_id: "g2-sig-1", user_code: "NV044", occurred_at: "2026-12-02T09:09:00+07:00", direction: "in" }]);
    expect((await webhook(t, "con_dev_hn", body, { badSig: true })).statusCode).toBe(401);
    expect((await webhook(t, "con_dev_hn", body, { ts: Math.floor(t.clock.now().getTime() / 1000) - 3600 })).statusCode).toBe(401);
    expect((await webhook(t, "con_dev_hn", body, { tenant: "tn_beta" })).statusCode).toBe(401);
    expect((await q("SELECT count(*)::int AS n FROM attendance_events WHERE source_key = 'con_dev_hn:g2-sig-1'"))[0].n).toBe(0);
    const hcm = await webhook(t, "con_dev_hcm", { device_id: "dev_hcm_01", events: [{ device_event_id: "x1", user_code: "NV020", occurred_at: "2026-12-02T08:00:00+07:00", direction: "unknown" }] });
    expect(hcm.statusCode).toBe(422);
    expect(hcm.json().code).toBe("CAPABILITY_UNAVAILABLE");
    const unm = await webhook(t, "con_dev_hn", evBody([{ device_event_id: "g2-unmapped-1", user_code: "KHONGCO99", occurred_at: "2026-12-02T09:09:30+07:00", direction: "in" }]));
    expect(unm.json().data.pending).toBe(1);
    expect(await outbox("AttendanceEventAccepted", unm.json().data.events[0].event_id)).toHaveLength(0);
  });

  it("T027 thiết bị lệch 180 giây: giữ giờ gốc, hiển thị mô hình hiệu chỉnh có version; duyệt mô hình không sửa log gốc", async () => {
    const raw = "2026-12-02T09:10:00+07:00";
    const r = await webhook(t, "con_dev_hn", { device_id: "dev_hn_02", batch_id: "b-drift", events: [{ device_event_id: "g2-drift-1", user_code: "NV045", occurred_at: raw, direction: "in" }] });
    const id = r.json().data.events[0].event_id;
    const lan = await t.login("lan@example.com");
    const d1 = (await lan.get(`/api/v1/attendance-events/${id}`)).json().data;
    expect(d1.occurred_at).toBe("2026-12-02T02:10:00.000Z");
    expect(d1.correction.raw_kept).toBe(true);
    expect(d1.correction.proposed_model.drift_seconds).toBe(180);
    expect(d1.correction.corrected_occurred_at).toBeNull();
    expect(d1.correction.preview_corrected_at).toBe("2026-12-02T02:07:00.000Z");
    expect(d1.editable).toBe(false);
    const ap = await lan.post("/api/v1/clock-correction-models/ccm_hn02_1/approve", { expected_version: 1, reason: "Đối chiếu 40 log với máy sảnh, lệch ổn định" }, idem());
    expect(ap.statusCode).toBe(200);
    expect(ap.json().data.raw_events_changed).toBe(0);
    const d2 = (await lan.get(`/api/v1/attendance-events/${id}`)).json().data;
    expect(d2.occurred_at).toBe("2026-12-02T02:10:00.000Z");
    expect(d2.correction.corrected_occurred_at).toBe("2026-12-02T02:07:00.000Z");
    expect(d2.drift.status).toBe("approved");
    expect(iso((await q("SELECT occurred_at FROM attendance_events WHERE id = $1", [id]))[0].occurred_at)).toBe("2026-12-02T02:10:00.000Z");
    // log gốc append-only: vai trò ứng dụng không UPDATE/DELETE được
    await expect(t.db.tenantTx("tn_taki", (x) => x.query("UPDATE attendance_events SET occurred_at = now() WHERE id = $1", [id]))).rejects.toThrow();
    expect((await lan.del(`/api/v1/attendance-events/${id}`, idem())).statusCode).toBe(404);
  });
});

describe("S11 Tổng quan chấm công và đồng bộ thiết bị", () => {
  it("T034 thiết bị TP.HCM mất kết nối: dữ liệu một phần, người chưa có log xếp 'chưa đủ nguồn', không kết luận vắng mặt", async () => {
    const lan = await t.login("lan@example.com");
    const r = await lan.get("/api/v1/attendance-summary");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(r.json().meta.completeness).toBe("partial");
    expect(r.json().meta.missing_reasons.absent_count).toBeTruthy();
    expect(d.counts.absent_count).toBeNull();
    expect(d.counts.source_incomplete_count).toBeGreaterThanOrEqual(10);
    const c = d.counts;
    expect(c.present_count + c.approved_leave_count + c.trip_count + c.not_started_count + c.source_incomplete_count + c.unresolved_count).toBe(c.scheduled_count);
    const hcm = d.by_location.find((x: { location_id: string }) => x.location_id === "loc_hcm");
    expect(hcm.present_count).toBe(0);
    expect(hcm.source_incomplete_count).toBe(hcm.scheduled_count - hcm.approved_leave_count - hcm.trip_count);
    expect(d.people.every((p: { category: string }) => ["source_incomplete", "unresolved", "not_started"].includes(p.category))).toBe(true);
    expect(JSON.stringify(d.people)).not.toContain("absent");
    expect(d.devices.find((x: { id: string }) => x.id === "dev_hcm_01").effective_status).toBe("offline");
    // heatmap: người chưa đủ nguồn không vào mẫu số, ô TP.HCM hôm nay không hiện 0% như vắng
    const cell = d.heatmap.find((h: { date: string }) => h.date === d.date).cells.find((x: { location_id: string }) => x.location_id === "loc_hcm");
    expect(cell.ratio).toBeNull();
    expect(cell.partial).toBe(true);
    expect(r.json().meta.warnings.join(" ")).toContain("không kết luận vắng mặt");
  });

  it("đồng bộ thiết bị: 202 + job; thiết bị không phản hồi → job blocked, không báo thành công giả; có heartbeat → phát lại từ checkpoint, dedupe, hết thiếu nguồn", async () => {
    const lan = await t.login("lan@example.com");
    const s1 = await lan.post("/api/v1/device-syncs", { connector_id: "con_dev_hcm", reason: "Thử đồng bộ khi máy mất kết nối" }, idem());
    expect(s1.statusCode).toBe(202);
    const job1 = s1.json().data.job_id;
    while (await runQueueOnce(t.deps, "import")) { /* chạy hết hàng đợi import */ }
    const j1 = (await lan.get(`/api/v1/jobs/${job1}`)).json().data;
    expect(j1.state).toBe("blocked");
    expect((await q("SELECT status, new_count FROM device_sync_runs WHERE id = $1", [s1.json().data.run_id]))[0]).toEqual({ status: "failed", new_count: 0 });
    // máy kết nối lại và gửi heartbeat (connector HCM chưa xác minh đẩy log nhưng được gửi heartbeat)
    const hb = await webhook(t, "con_dev_hcm", { device_id: "dev_hcm_01", heartbeat: true });
    expect(hb.statusCode).toBe(200);
    expect(hb.json().data.device_status).toBe("online");
    const s2 = await lan.post("/api/v1/device-syncs", { connector_id: "con_dev_hcm", overlap_minutes: 30 }, idem());
    const dupReq = await lan.post("/api/v1/device-syncs", { connector_id: "con_dev_hcm", overlap_minutes: 30 }, idem());
    expect(dupReq.json().data.job_id).toBe(s2.json().data.job_id);
    expect(dupReq.json().data.deduplicated).toBe(true);
    while (await runQueueOnce(t.deps, "import")) { /* chạy hết hàng đợi import */ }
    const j2 = (await lan.get(`/api/v1/jobs/${s2.json().data.job_id}`)).json().data;
    expect(j2.state).toBe("done");
    expect(j2.result.new).toBe(17);
    const after = (await lan.get("/api/v1/attendance-summary")).json().data;
    const hcm = after.by_location.find((x: { location_id: string }) => x.location_id === "loc_hcm");
    expect(hcm.source_incomplete_count).toBe(0);
    expect(hcm.present_count).toBeGreaterThan(10);
    // phát lại lần nữa: toàn bộ là overlap trùng, không ghi thêm
    const s3 = await lan.post("/api/v1/device-syncs", { connector_id: "con_dev_hcm", overlap_minutes: 60 }, idem());
    while (await runQueueOnce(t.deps, "import")) { /* chạy hết hàng đợi import */ }
    const j3 = (await lan.get(`/api/v1/jobs/${s3.json().data.job_id}`)).json().data;
    expect(j3.result.new).toBe(0);
    expect(j3.result.duplicates).toBeGreaterThanOrEqual(17);
    expect((await q("SELECT count(*)::int AS n FROM attendance_events WHERE device_id = 'dev_hcm_01' AND occurred_at >= '2026-12-02T00:00:00Z'"))[0].n).toBe(17);
  });

  it("T008 (job) nhân viên không yêu cầu đồng bộ thiết bị; job chờ kiểm tra lại quyền người yêu cầu trước khi ghi, mất quyền → invalid_scope", async () => {
    const linh = await t.login("linh@example.com");
    expect((await linh.post("/api/v1/device-syncs", { connector_id: "con_dev_hn" }, idem())).statusCode).toBe(403);
    const lan = await t.login("lan@example.com");
    const s = await lan.post("/api/v1/device-syncs", { connector_id: "con_dev_hn" }, idem());
    expect(s.statusCode).toBe(202);
    // quyền bị thu hồi trong lúc job chờ → job invalid_scope, không ghi log
    await t.db.tenantTx("tn_taki", (x) => x.query("UPDATE memberships SET roles = ARRAY['employee'] WHERE user_id = 'usr_lan'"));
    while (await runQueueOnce(t.deps, "import")) { /* chạy */ }
    await t.db.tenantTx("tn_taki", (x) => x.query("UPDATE memberships SET roles = ARRAY['hr_ops'] WHERE user_id = 'usr_lan'"));
    const lan2 = await t.login("lan@example.com");
    expect((await lan2.get(`/api/v1/jobs/${s.json().data.job_id}`)).json().data.state).toBe("invalid_scope");
    expect((await q("SELECT count(*)::int AS n FROM attendance_events WHERE source_key = 'con_dev_hn:dev_hn_01-b0001'"))[0].n).toBe(0);
  });
});

describe("S12 Nhật ký chấm công gốc", () => {
  it("lọc theo thời điểm nhận khác thời điểm xảy ra; không trả toạ độ; log về muộn sau khoá kỳ liên kết điều chỉnh, đối soát không sửa log", async () => {
    const lan = await t.login("lan@example.com");
    const rec = (await lan.get("/api/v1/attendance-events?basis=received&from=2026-11-20&to=2026-11-20&flag=late&q=NV050&limit=200")).json().data;
    const lateEv = rec.items.find((x: { employee_code: string; occurred_at: string }) => x.employee_code === "NV050" && x.occurred_at.startsWith("2026-10-30"));
    expect(lateEv).toBeTruthy();
    expect(lateEv.late).toBe(true);
    const occ = (await lan.get("/api/v1/attendance-events?basis=occurred&from=2026-11-20&to=2026-11-20&q=NV050&limit=200")).json().data;
    expect(occ.items.some((x: { id: string }) => x.id === lateEv.id)).toBe(false);
    expect(JSON.stringify(rec.items)).not.toMatch(/"lat"|"lng"/);
    const det = (await lan.get(`/api/v1/attendance-events/${lateEv.id}`)).json().data;
    expect(det.processing.adjustments[0].id).toBe("tadj_nv050_1030");
    expect(det.masked_payload.source_key).toContain("***");
    const rc = (await lan.get("/api/v1/event-reconciliations")).json().data;
    const cand = rc.late_candidates.find((x: { event_id: string }) => x.event_id === lateEv.id);
    expect(cand.after_lock).toBe(true);
    expect(cand.adjustment.id).toBe("tadj_nv050_1030");
    const before = (await q("SELECT count(*)::int AS n FROM attendance_events"))[0].n;
    const post = await lan.post("/api/v1/event-reconciliations", { kind: "late_events", device_id: "dev_hn_01", from: "2026-10-30", to: "2026-10-30", reason: "Đối soát log phát lại 20/11 của máy sảnh" }, idem());
    expect(post.statusCode).toBe(201);
    expect(post.json().data.raw_events_changed).toBe(0);
    expect(post.json().data.items.find((x: { event_id: string }) => x.event_id === lateEv.id).finding).toBe("after_lock_adjusted");
    expect((await q("SELECT count(*)::int AS n FROM attendance_events"))[0].n).toBe(before);
  });

  it("đồng bộ máy Hà Nội phát lại có overlap: log trong bộ nhớ thiết bị vào mới, phần overlap được dedupe", async () => {
    const huy = await t.login("huy@example.com");
    const s = await huy.post("/api/v1/device-syncs", { connector_id: "con_dev_hn", device_id: "dev_hn_01", overlap_minutes: 30 }, idem());
    expect(s.statusCode).toBe(202);
    while (await runQueueOnce(t.deps, "import")) { /* chạy */ }
    const run = (await q("SELECT status, new_count, duplicate_count FROM device_sync_runs WHERE id = $1", [s.json().data.run_id]))[0];
    expect(run.status).toBe("done");
    expect(run.new_count).toBe(2);
    expect(run.duplicate_count).toBeGreaterThan(0);
    const again = await huy.post("/api/v1/device-syncs", { connector_id: "con_dev_hn", device_id: "dev_hn_01", overlap_minutes: 30 }, idem());
    while (await runQueueOnce(t.deps, "import")) { /* chạy */ }
    expect((await q("SELECT new_count FROM device_sync_runs WHERE id = $1", [again.json().data.run_id]))[0].new_count).toBe(0);
  });
});

describe("T118 biểu mẫu: lỗi theo trường cho form có nhãn", () => {
  it("lỗi validate trả field_errors theo đúng tên trường của form (hồ sơ, giải trình, uỷ quyền, chấm công)", async () => {
    const linh = await t.login("linh@example.com");
    const p = await linh.post("/api/v1/me/profile-requests", { field: "phone", new_value: "12ab", reason: "Số mới" }, idem());
    expect(p.statusCode).toBe(422);
    expect(p.json().field_errors.new_value).toBeTruthy();
    const e = await linh.post("/api/v1/clock-explanations", { business_date: "2026-12-01", kind: "other", reason: "ngắn" }, idem());
    expect(e.statusCode).toBe(422);
    expect(e.json().field_errors.reason).toBeTruthy();
    const c = await linh.post("/api/v1/clock-events", { ...clockBody(), timezone: "Sao_Hoa/Khong_Co" }, idem());
    expect(c.statusCode).toBe(422);
    expect(c.json().field_errors.timezone).toBeTruthy();
    const nam = await t.login("nam@example.com");
    const d = await nam.post("/api/v1/delegations", { delegate_user_id: "usr_lan", kinds: ["leave"], valid_from: "2026-12-10T08:00:00+07:00", valid_to: "2026-12-09T08:00:00+07:00", reason: "Ngày kết thúc trước ngày bắt đầu" }, idem());
    expect(d.statusCode).toBe(422);
    expect(d.json().field_errors.valid_to).toBeTruthy();
    expect((await linh.post("/api/v1/me/profile-requests", { field: "phone", new_value: "0912345679", reason: "Thiếu khoá" })).statusCode).toBe(422);
  });
});

describe("T008 uỷ quyền có thời hạn (đồng hồ chạy tới)", () => {
  let t2: TestApp;
  beforeAll(async () => {
    t2 = await createTestApp();
  });
  afterAll(async () => {
    await t2.close();
  });

  it("T008 dlg_nam_to_lan chỉ hiệu lực 20-27/12: trước hạn không thấy, trong hạn thấy và được duyệt, hết hạn giữa chừng thì quyết định bị từ chối khi kiểm tra lại", async () => {
    const before = await t2.login("lan@example.com");
    expect((await before.get("/api/v1/approvals?tab=pending")).json().data.items.some((x: { id: string }) => x.id === "apr_lr_nv001_1221")).toBe(false);
    expect((await before.post("/api/v1/approvals/apr_lr_nv001_1221/decisions", { decision: "rejected", reason: "Chưa tới hạn uỷ quyền" }, idem())).statusCode).toBe(403);
    // 21/12 10:00 giờ VN: trong hạn uỷ quyền
    t2.clock.advance(19 * 1440 + 30);
    const lan = await t2.login("lan@example.com");
    const list = (await lan.get("/api/v1/approvals?tab=pending")).json().data;
    const item = list.items.find((x: { id: string }) => x.id === "apr_lr_nv001_1221");
    expect(item).toBeTruthy();
    expect(item.via).toBe("delegation");
    expect(item.delegated_from.id).toBe("usr_nam");
    expect(list.delegations.some((d: { id: string; state: string }) => d.id === "dlg_nam_to_lan" && d.state === "active")).toBe(true);
    const hash = (await lan.get("/api/v1/approvals/apr_lr_nv001_1221")).json().data.subject_hash;
    // người duyệt mở yêu cầu rồi để đó; uỷ quyền hết hạn (28/12) trước khi bấm duyệt
    t2.clock.advance(7 * 1440);
    const lan2 = await t2.login("lan@example.com");
    expect((await lan2.get("/api/v1/approvals?tab=pending")).json().data.items.some((x: { id: string }) => x.id === "apr_lr_nv001_1221")).toBe(false);
    const d = await lan2.post("/api/v1/approvals/apr_lr_nv001_1221/decisions", { decision: "approved", expected_subject_hash: hash }, idem());
    expect(d.statusCode).toBe(403);
    expect(d.json().code).toBe("SCOPE_DENIED");
    expect(d.json().detail).toContain("uỷ quyền");
    expect((await t2.db.tq("tn_taki", "SELECT count(*)::int AS n FROM approval_decisions WHERE request_id = 'apr_lr_nv001_1221'"))[0].n).toBe(0);
    const dl = (await lan2.get("/api/v1/delegations")).json().data.items.find((x: { id: string }) => x.id === "dlg_nam_to_lan");
    expect(dl.state).toBe("expired");
  });

  it("T008 uỷ quyền tạo mới hết hạn trong lúc người nhận đang mở yêu cầu → kiểm tra lại khi quyết định và từ chối", async () => {
    const nam = await t2.login("nam@example.com");
    const now = t2.clock.now().getTime();
    const dl = await nam.post("/api/v1/delegations", { delegate_user_id: "usr_lan", kinds: ["clock_explanation"], valid_from: new Date(now - 60_000).toISOString(), valid_to: new Date(now + 60 * 60_000).toISOString(), reason: "Họp ngoài văn phòng một giờ" }, idem());
    expect(dl.statusCode).toBe(201);
    const linh = await t2.login("linh@example.com");
    const occurred = new Date(now - 10 * 60_000).toISOString();
    const ev = await linh.post("/api/v1/clock-events", { client_event_id: `t008-${Date.now()}`, occurred_at: occurred, timezone: "Asia/Ho_Chi_Minh", site_id: "loc_hn", direction: "IN", location_status: "denied" }, idem());
    expect(ev.statusCode).toBe(201);
    const ex = await linh.post("/api/v1/clock-explanations", { event_id: ev.json().data.event_id, kind: "location_unverified", reason: "Điện thoại không bật được định vị trong toà nhà" }, idem());
    const lan = await t2.login("lan@example.com");
    const det = (await lan.get(`/api/v1/approvals/${ex.json().data.approval_id}`)).json().data;
    expect(det.can_decide).toBe(true);
    t2.clock.advance(90);
    const d = await lan.post(`/api/v1/approvals/${ex.json().data.approval_id}/decisions`, { decision: "approved", expected_subject_hash: det.subject_hash }, idem());
    expect(d.statusCode).toBe(403);
    expect(d.json().code).toBe("SCOPE_DENIED");
    // quản lý trực tiếp vẫn duyệt được
    const nam2 = await t2.login("nam@example.com");
    expect((await nam2.post(`/api/v1/approvals/${ex.json().data.approval_id}/decisions`, { decision: "approved", expected_subject_hash: det.subject_hash }, idem())).statusCode).toBe(200);
  });
});

function iso(v: unknown): string {
  return v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString();
}
