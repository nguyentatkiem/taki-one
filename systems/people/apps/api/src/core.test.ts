/** Test lõi: đăng nhập, phạm vi pháp nhân/đơn vị/bản thân, cách ly tenant, step-up, idempotency, job scope. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, idem, type TestApp } from "./testkit";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

describe("Đăng nhập và phạm vi", () => {
  it("/me trả vai trò, pháp nhân, phạm vi và hồ sơ của chính mình", async () => {
    const a = await t.login("linh@example.com");
    const r = await a.get("/api/v1/me");
    expect(r.statusCode).toBe(200);
    const cur = r.json().data.current;
    expect(cur.roles).toEqual(["employee"]);
    expect(cur.entity.id).toBe("le_taki");
    expect(cur.scope.mode).toBe("self");
    expect(cur.self.employee_code).toBe("NV001");
  });

  it("nhân viên chỉ thấy chính mình trong danh bạ; quản lý thấy đúng nhóm 18 người", async () => {
    const linh = await t.login("linh@example.com");
    const d1 = (await linh.get("/api/v1/directory")).json().data;
    expect(d1.map((x: { employee_code: string }) => x.employee_code)).toEqual(["NV001"]);
    const nam = await t.login("nam@example.com");
    const d2 = (await nam.get("/api/v1/directory")).json().data;
    expect(d2).toHaveLength(18);
    expect(d2.every((x: { unit_id: string }) => x.unit_id === "u_sales_hn")).toBe(true);
    const hr = await t.login("lan@example.com");
    const all = (await hr.get("/api/v1/directory")).json().data as { status: string }[];
    expect(all.filter((x) => x.status === "active" || x.status === "exiting")).toHaveLength(120);
    expect(all.filter((x) => x.status === "prehire")).toHaveLength(1);
  });

  it("T005 C&B chỉ được giao pháp nhân TAKI DEMO: chọn pháp nhân khác → 404", async () => {
    const a = await t.login("trang@example.com");
    const r = await a.post("/api/v1/auth/select-entity", { legal_entity_id: "le_lab" });
    expect(r.statusCode).toBe(404);
    const hr = await t.login("lan@example.com");
    expect((await hr.post("/api/v1/auth/select-entity", { legal_entity_id: "le_lab" })).statusCode).toBe(200);
    expect((await hr.get("/api/v1/directory")).json().data).toHaveLength(4);
  });

  it("T001 người tenant Beta không thấy nhân sự tenant chính, không xác nhận ID tồn tại", async () => {
    const b = await t.login("thanh@example.com");
    const d = (await b.get("/api/v1/directory")).json().data;
    expect(d.every((x: { employee_code: string }) => x.employee_code.startsWith("BT"))).toBe(true);
    const s = (await b.get("/api/v1/search?q=NV001")).json().data;
    expect(s.employees).toHaveLength(0);
  });

  it("đăng nhập sai email không tiết lộ tài khoản; tài khoản dịch vụ AI không đăng nhập được", async () => {
    const r = await t.app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email: "khong-co@example.com" } });
    expect(r.statusCode).toBe(401);
    const s = await t.app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email: "ai-service@demo.taki.invalid" } });
    expect(s.statusCode).toBe(401);
  });

  it("chưa đăng nhập → 401 Problem Details có request_id", async () => {
    const r = await t.app.inject({ method: "GET", url: "/api/v1/directory" });
    expect(r.statusCode).toBe(401);
    expect(r.json()).toMatchObject({ code: "AUTH_REQUIRED" });
    expect(r.json().request_id).toBeTruthy();
  });

  it("T119 phiên không hoạt động quá ngưỡng bị vô hiệu, phải đăng nhập lại", async () => {
    const a = await t.login("trang@example.com");
    expect((await a.get("/api/v1/me")).statusCode).toBe(200);
    t.clock.advance(9 * 60);
    expect((await a.get("/api/v1/directory")).statusCode).toBe(401);
  });

  it("step-up: mã sai bị từ chối và ghi audit; mã demo đúng mở 15 phút", async () => {
    const a = await t.login("minh@example.com");
    expect((await a.post("/api/v1/auth/step-up", { code: "000000" })).statusCode).toBe(401);
    await a.stepUp();
    const me = (await a.get("/api/v1/me")).json().data.current;
    expect(me.step_up_valid_until).toBeTruthy();
  });

  it("idempotency: cùng key + cùng payload trả lại kết quả; khác payload → 409", async () => {
    const a = await t.login("linh@example.com");
    const h = idem("ntf");
    const r1 = await a.post("/api/v1/notifications/ntf_linh_payslip_10/read", {}, h);
    const r2 = await a.post("/api/v1/notifications/ntf_linh_payslip_10/read", {}, h);
    expect(r1.statusCode).toBe(200);
    expect(r2.headers["idempotent-replay"]).toBe("true");
    const r3 = await a.post("/api/v1/notifications/ntf_linh_payslip_10/read", { x: 1 }, h);
    expect(r3.statusCode).toBe(409);
  });

  it("thông báo của người khác không đọc được", async () => {
    const a = await t.login("linh@example.com");
    const r = await a.post("/api/v1/notifications/ntf_minh_run_11/read", {}, idem());
    expect(r.statusCode).toBe(404);
  });
});
