/** Test lõi: đăng nhập (mật khẩu, MFA, chọn doanh nghiệp), cách ly tenant, tải tệp từng phần, quyền tệp, badges. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { DEMO_PASSWORD } from "@taki/fixtures";
import { createTestApp, idem, type TestApp } from "./testkit";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

describe("M01 đăng nhập", () => {
  it("sai mật khẩu và email không tồn tại trả cùng thông điệp (không lộ tài khoản)", async () => {
    const a = await t.app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email: "nam@taki.demo", password: "sai" } });
    const b = await t.app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email: "khongco@taki.demo", password: "sai" } });
    expect(a.statusCode).toBe(401);
    expect(b.statusCode).toBe(401);
    expect(a.json().detail).toBe(b.json().detail);
  });

  it("tài khoản bật MFA phải qua bước mã trước khi có phiên", async () => {
    const r = await t.app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email: "huy@taki.demo", password: DEMO_PASSWORD } });
    expect(r.statusCode).toBe(200);
    expect(r.json().data.mfa_required).toBe(true);
    expect(r.cookies.find((c) => c.name === "taki_ws_sid")).toBeUndefined();
    const bad = await t.app.inject({ method: "POST", url: "/api/v1/auth/mfa", payload: { challenge_id: r.json().data.challenge_id, code: "000000" } });
    expect(bad.statusCode).toBe(401);
  });

  it("người thuộc hai doanh nghiệp phải chọn không gian; /me trả vai trò và hồ sơ", async () => {
    const r = await t.app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email: "khoa@partner.demo", password: DEMO_PASSWORD } });
    expect(r.json().data.needs_workspace).toBe(true);
    expect(r.json().data.workspaces.map((w: any) => w.tenant_id).sort()).toEqual(["tn_beta", "tn_taki"]);
    const nam = await t.login("nam@taki.demo");
    const me = (await nam.get("/api/v1/me")).json().data.current;
    expect(me.member.display_name).toBe("Hoàng Nam");
    expect(me.roles).toEqual(["team_lead"]);
  });

  it("khách chỉ thấy người cùng hội thoại trong bộ chọn người", async () => {
    const khoa = await t.login("khoa@partner.demo", { tenantId: "tn_taki" });
    const list = (await khoa.get("/api/v1/members/picker")).json().data.map((m: any) => m.id);
    expect(list).toContain("mem_nam");
    expect(list).not.toContain("mem_huy");
  });
});

describe("Tải tệp từng phần (AC03)", () => {
  it("ngắt giữa chừng, tiếp tục phần còn thiếu, xác minh mã kiểm tra, người khác chỉ tải khi đã kiểm tra an toàn", async () => {
    const nam = await t.login("nam@taki.demo");
    const minhanh = await t.login("minhanh@taki.demo");
    const data = Buffer.alloc(5 * 1024 * 1024 * 2 + 1000, 7);
    const sum = createHash("sha256").update(data).digest("hex");
    const start = await nam.post("/api/v1/uploads", { name: "Ke_hoach.pdf", mime: "application/pdf", size_bytes: data.length, context_type: "conversation", conversation_id: "cv_marketing" }, idem());
    expect(start.statusCode).toBe(201);
    const u = start.json().data;
    expect(u.total_chunks).toBe(3);
    const put = (i: number) => t.app.inject({ method: "PUT", url: `/api/v1/uploads/${u.upload_id}/chunks/${i}`, payload: data.subarray(i * u.chunk_size, Math.min(data.length, (i + 1) * u.chunk_size)), headers: { cookie: nam.cookie, "content-type": "application/octet-stream" } });
    expect((await put(0)).statusCode).toBe(200);
    // mất mạng: hỏi lại trạng thái
    const st = (await nam.get(`/api/v1/uploads/${u.upload_id}`)).json().data;
    expect(st.missing_chunks).toEqual([1, 2]);
    expect((await put(1)).statusCode).toBe(200);
    expect((await put(2)).statusCode).toBe(200);
    const done = await nam.post(`/api/v1/uploads/${u.upload_id}/complete`, { checksum: sum }, idem());
    expect(done.statusCode).toBe(200);
    expect(done.json().data.status).toBe("scanning");
    // người khác chưa tải được khi đang kiểm tra (không có tin chứa tệp → 404, có tin → FILE_NOT_READY)
    expect((await minhanh.post(`/api/v1/files/${u.file_id}/link`, { purpose: "download" }, idem())).statusCode).toBe(404);
    await t.drain();
    const f = (await nam.get(`/api/v1/files/${u.file_id}`)).json().data;
    expect(f.status).toBe("ready");
  });

  it("tệp có đuôi thực thi bị chặn sau kiểm tra và không có liên kết tải", async () => {
    const nam = await t.login("nam@taki.demo");
    const data = Buffer.from("echo hello");
    const u = (await nam.post("/api/v1/uploads", { name: "cai_dat.exe", mime: "application/octet-stream", size_bytes: data.length, context_type: "conversation", conversation_id: "cv_marketing" }, idem())).json().data;
    await t.app.inject({ method: "PUT", url: `/api/v1/uploads/${u.upload_id}/chunks/0`, payload: data, headers: { cookie: nam.cookie, "content-type": "application/octet-stream" } });
    await nam.post(`/api/v1/uploads/${u.upload_id}/complete`, {}, idem());
    await t.drain();
    const f = (await nam.get(`/api/v1/files/${u.file_id}`)).json().data;
    expect(f.status).toBe("blocked");
    expect(f.can_download).toBe(false);
    expect((await nam.post(`/api/v1/files/${u.file_id}/link`, { purpose: "download" }, idem())).statusCode).toBe(403);
  });

  it("vượt dung lượng cho phép bị từ chối", async () => {
    const nam = await t.login("nam@taki.demo");
    const r = await nam.post("/api/v1/uploads", { name: "lon.mp4", mime: "video/mp4", size_bytes: 300 * 1024 * 1024, context_type: "conversation", conversation_id: "cv_marketing" }, idem());
    expect(r.statusCode).toBe(413);
  });
});

describe("Cách ly doanh nghiệp", () => {
  it("RLS: truy vấn không có tenant không thấy dữ liệu", async () => {
    const none = await t.db.tq("", "SELECT id FROM members");
    expect(none).toHaveLength(0);
    const beta = await t.db.tq<{ tenant_id: string }>("tn_beta", "SELECT DISTINCT tenant_id FROM members");
    expect(beta.map((r) => r.tenant_id)).toEqual(["tn_beta"]);
  });

  it("nhật ký là append-only với runtime role", async () => {
    await expect(t.db.tq("tn_taki", "UPDATE audit_events SET summary = 'x'")).rejects.toThrow();
  });

  it("badges trả số chưa đọc", async () => {
    const nam = await t.login("nam@taki.demo");
    const b = (await nam.get("/api/v1/badges")).json().data;
    expect(typeof b.chat_conversations).toBe("number");
  });
});
