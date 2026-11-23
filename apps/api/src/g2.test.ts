/** Test nhóm G2: tài liệu (M08), tìm kiếm (M09, AC04), thông báo (M10, M38), danh bạ (M16). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fold } from "@taki/domain";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

let seqN = 0;
/** Chèn tin nhắn trực tiếp (dữ liệu kiểm thử độc lập với route của G1). */
async function addMsg(conv: string, sender: string, body: string): Promise<string> {
  return t.db.tenantTx("tn_taki", async (q) => {
    const seq = (await q.query<{ s: number }>("UPDATE conversations SET last_seq = last_seq + 1 WHERE id = $1 RETURNING last_seq::int AS s", [conv])).rows[0].s;
    const id = `msg_g2t_${++seqN}`;
    await q.query("INSERT INTO messages (id, tenant_id, conversation_id, seq, sender_member_id, kind, body, created_at, search_text) VALUES ($1,'tn_taki',$2,$3,$4,'text',$5,$6,$7)", [id, conv, seq, sender, body, t.clock.nowIso(), fold(body)]);
    return id;
  });
}

async function removeFromConversation(conv: string, member: string) {
  await t.db.tenantTx("tn_taki", (q) => q.query("UPDATE conversation_members SET left_at = $3, removed_by = 'mem_nam' WHERE conversation_id = $1 AND member_id = $2", [conv, member, t.clock.nowIso()]));
}

/** Ngữ cảnh request của một phiên đăng nhập (để gọi resolver thẻ như G1 sẽ gọi). */
async function ctxFor(agent: Agent) {
  const { loadConfig } = await import("./config");
  const { buildCtx, loadSession, verifySessionCookie } = await import("./context");
  const config = { ...loadConfig({ APP_MODE: "demo", SESSION_SECRET: "test-secret-0123456789", SIGNED_URL_SECRET: "test-signed-0123456789", VITEST: "1" } as NodeJS.ProcessEnv), pgliteDir: null, embeddedWorkers: false };
  const raw = decodeURIComponent(agent.cookie.slice(agent.cookie.indexOf("=") + 1));
  const sid = verifySessionCookie(raw, config.sessionSecret)!;
  const session = (await loadSession(t.db, t.clock, sid, 24 * 60))!;
  return buildCtx({ id: "req_g2test" } as any, { db: t.db, clock: t.clock, config }, session);
}

async function uploadText(agent: Agent, name: string, content: string, contextType: string, contextId: string | null): Promise<string> {
  const data = Buffer.from(content);
  const start = await agent.post("/api/v1/uploads", { name, mime: "text/plain", size_bytes: data.length, context_type: contextType, context_id: contextId }, idem());
  expect(start.statusCode).toBe(201);
  const u = start.json().data;
  const put = await t.app.inject({ method: "PUT", url: `/api/v1/uploads/${u.upload_id}/chunks/0`, payload: data, headers: { cookie: agent.cookie, "content-type": "application/octet-stream" } });
  expect(put.statusCode).toBe(200);
  expect((await agent.post(`/api/v1/uploads/${u.upload_id}/complete`, {}, idem())).statusCode).toBe(200);
  await t.drain();
  return u.file_id;
}

describe("M09 tìm kiếm toàn cục", () => {
  it("tìm không dấu 'de cuong abs' ra 'Đề cương ABS' có đoạn trích tô sáng", async () => {
    const nam = await t.login("nam@taki.demo");
    const r = await nam.get(`/api/v1/search?q=${encodeURIComponent("de cuong abs")}&type=files`);
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    const doc = d.items.find((i: any) => i.id === "doc_abs_outline");
    expect(doc).toBeTruthy();
    expect(doc.title).toBe("Đề cương ABS");
    expect(doc.link).toBe("/documents/doc_abs_outline");
    expect(doc.snippet.highlights.length).toBeGreaterThan(0);
    const [s, e] = doc.snippet.highlights[0];
    expect(fold(doc.snippet.text.slice(s, e))).toContain("de cuong abs");
    expect(d.counts.files).toBe(d.items.filter((i: any) => i.tab === "files").length);
  });

  it("Nam không thấy tin trong kênh riêng Ban lãnh đạo và số đếm không lộ", async () => {
    await addMsg("cv_ban_lanh_dao", "mem_trung", "Phương án tái cấu trúc khối xyzbimat cần giữ kín");
    await addMsg("cv_marketing", "mem_minhanh", "Cập nhật tiến độ khẩu hiệu Tết cho nhóm");
    const nam = await t.login("nam@taki.demo");
    const r = (await nam.get(`/api/v1/search?q=xyzbimat`)).json().data;
    expect(r.items).toHaveLength(0);
    expect(r.counts.messages).toBe(0);
    expect(r.counts.all).toBe(0);
    const trung = await t.login("trung@taki.demo");
    const r2 = (await trung.get(`/api/v1/search?q=xyzbimat&type=messages`)).json().data;
    expect(r2.counts.messages).toBe(1);
    expect(r2.items[0].source.label).toContain("Ban lãnh đạo");
    // Lọc theo hội thoại không đọc được → 404 (không lộ tồn tại)
    expect((await nam.get(`/api/v1/search?q=xyzbimat&conversation_id=cv_ban_lanh_dao`)).statusCode).toBe(404);
  });

  it("khách không tìm được người hoặc bài viết, chỉ tìm trong hội thoại của mình", async () => {
    const khoa = await t.login("khoa@partner.demo", { tenantId: "tn_taki" });
    expect((await khoa.get(`/api/v1/search?q=minh&type=people`)).statusCode).toBe(403);
    expect((await khoa.get(`/api/v1/search?q=minh&type=posts`)).statusCode).toBe(403);
    await addMsg("cv_tvc_tet", "mem_tuan", "Lịch quay quaykhachtvc sáng thứ Sáu");
    await addMsg("cv_marketing", "mem_thuha", "Nội bộ quaykhachtvc không có khách");
    const r = (await khoa.get(`/api/v1/search?q=quaykhachtvc`)).json().data;
    expect(r.counts.people).toBeNull();
    expect(r.counts.posts).toBeNull();
    expect(r.unavailable).toEqual(expect.arrayContaining(["people", "posts"]));
    expect(r.counts.messages).toBe(1);
    expect(r.items.every((i: any) => i.type !== "person")).toBe(true);
    // Nhân viên vẫn tìm được người (không dấu)
    const nam = await t.login("nam@taki.demo");
    const p = (await nam.get(`/api/v1/search?q=${encodeURIComponent("thiet ke")}&type=people`)).json().data;
    expect(p.items.map((i: any) => i.id)).toContain("mem_quocvu");
  });

  it("AC04: thành viên bị xoá khỏi nhóm không tìm thấy tin mới (và mất quyền tài liệu chia sẻ qua nhóm)", async () => {
    const kl = await t.login("khanhlinh@taki.demo");
    await addMsg("cv_marketing", "mem_nam", "Chốt kịch bản quayac04truoc cho chiến dịch");
    expect((await kl.get(`/api/v1/search?q=quayac04truoc`)).json().data.counts.messages).toBe(1);
    expect((await kl.get(`/api/v1/documents/doc_tet_plan`)).statusCode).toBe(200);
    await removeFromConversation("cv_marketing", "mem_khanhlinh");
    t.clock.advance(1);
    await addMsg("cv_marketing", "mem_nam", "Tin mới sau khi rời nhóm quayac04sau");
    const after = (await kl.get(`/api/v1/search?q=quayac04sau`)).json().data;
    expect(after.counts.messages).toBe(0);
    expect(after.items).toHaveLength(0);
    // Truy cập mới vào tài liệu chia sẻ qua nhóm bị từ chối, URL tải mới cũng bị từ chối
    expect((await kl.get(`/api/v1/documents/doc_tet_plan`)).statusCode).toBe(404);
    expect((await kl.post(`/api/v1/documents/doc_tet_plan/link`, { purpose: "download" }, idem())).statusCode).toBe(404);
    // Khôi phục cho các test sau
    await t.db.tenantTx("tn_taki", (q) => q.query("UPDATE conversation_members SET left_at = NULL, removed_by = NULL WHERE conversation_id = 'cv_marketing' AND member_id = 'mem_khanhlinh'"));
  });
});

describe("M08 tài liệu", () => {
  it("quyền theo hội thoại: Khánh Linh (nhóm Marketing) đọc được doc_tet_plan, người phòng Kinh doanh nhận 404", async () => {
    const kl = await t.login("khanhlinh@taki.demo");
    const r = await kl.get(`/api/v1/documents/doc_tet_plan`);
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.document.title).toBe("Kế hoạch chiến dịch Tết 2027");
    expect(d.versions.map((v: any) => v.version_no)).toEqual([3, 2, 1]);
    expect(d.versions.find((v: any) => v.version_no === 1).note).toBe("Bản nháp ban đầu");
    expect(d.access).toMatchObject({ read: true, edit: false, download: true, manage: false });
    expect(d.viewing.content_text).toContain("Phạm vi triển khai");
    expect(d.comments_count).toBe(5);
    expect(d.share.restricted).toBe(true);
    const kd = await t.login("thanhcong@taki.demo");
    expect((await kd.get(`/api/v1/documents/doc_tet_plan`)).statusCode).toBe(404);
    expect((await kd.get(`/api/v1/documents/doc_tet_plan/comments`)).statusCode).toBe(404);
    // AC07: không đọc qua liên kết trực tiếp tới tệp hoặc URL tải
    expect((await kd.get(`/api/v1/files/fil_g2_tet_v3`)).statusCode).toBe(404);
    expect((await kd.post(`/api/v1/documents/doc_tet_plan/link`, { purpose: "preview" }, idem())).statusCode).toBe(404);
    expect((await kd.get(`/api/v1/search?q=${encodeURIComponent("ke hoach chien dich tet")}&type=files`)).json().data.items.map((i: any) => i.id)).not.toContain("doc_tet_plan");
    const list = (await kd.get(`/api/v1/documents?limit=100`)).json().data.items.map((x: any) => x.id);
    expect(list).not.toContain("doc_tet_plan");
    expect(list).toContain("doc_remote_policy");
    // Bản cũ vẫn xem được
    const v1 = (await kl.get(`/api/v1/documents/doc_tet_plan?version=1`)).json().data;
    expect(v1.viewing.version_no).toBe(1);
    expect(v1.viewing.is_current).toBe(false);
  });

  it("chỉ có quyền xem thì không tải được (doc_abs_outline qua nhóm Marketing)", async () => {
    const kl = await t.login("khanhlinh@taki.demo");
    const d = (await kl.get(`/api/v1/documents/doc_abs_outline`)).json().data;
    expect(d.access.download).toBe(false);
    expect(d.viewing.file.can_download).toBe(false);
    expect(d.reasons.download).toBeTruthy();
    const r = await kl.post(`/api/v1/documents/doc_abs_outline/link`, { purpose: "download" }, idem());
    expect(r.statusCode).toBe(403);
  });

  it("chia sẻ ra ngoài tắt mặc định (CAPABILITY_UNAVAILABLE); liên kết nội bộ yêu cầu đăng nhập và quyền", async () => {
    const ma = await t.login("minhanh@taki.demo");
    const ext = await ma.post(`/api/v1/documents/doc_tet_plan/share-links`, { scope: "external", audience: "doitac@example.com", expires_at: "2026-12-01T00:00:00+07:00", reason: "Gửi đối tác TVC" }, idem());
    expect(ext.statusCode).toBe(422);
    expect(ext.json().code).toBe("CAPABILITY_UNAVAILABLE");
    const int = await ma.post(`/api/v1/documents/doc_tet_plan/share-links`, { scope: "internal" }, idem());
    expect(int.statusCode).toBe(201);
    const token = new URL(`http://x${int.json().data.url}`).searchParams.get("link")!;
    const kl = await t.login("khanhlinh@taki.demo");
    expect((await kl.get(`/api/v1/share-links/${token}`)).statusCode).toBe(200);
    const kd = await t.login("thanhcong@taki.demo");
    expect((await kd.get(`/api/v1/share-links/${token}`)).statusCode).toBe(404);
  });

  it("phiên bản mới giữ bản cũ; expected_version lệch → VERSION_CONFLICT", async () => {
    const ma = await t.login("minhanh@taki.demo");
    const before = (await ma.get(`/api/v1/documents/doc_tet_plan`)).json().data;
    const fileId = await uploadText(ma, "Ke_hoach_Tet_2027_v4.txt", "KẾ HOẠCH CHIẾN DỊCH TẾT 2027 phiên bản 4 bổ sung KPI kênh TikTok", "document", "doc_tet_plan");
    const stale = await ma.post(`/api/v1/documents/doc_tet_plan/versions`, { file_id: fileId, note: "Bổ sung KPI TikTok", expected_version: before.document.version - 1 }, idem());
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe("VERSION_CONFLICT");
    const ok = await ma.post(`/api/v1/documents/doc_tet_plan/versions`, { file_id: fileId, note: "Bổ sung KPI TikTok", expected_version: before.document.version }, idem());
    expect(ok.statusCode).toBe(201);
    expect(ok.json().data.version_no).toBe(4);
    const after = (await ma.get(`/api/v1/documents/doc_tet_plan`)).json().data;
    expect(after.versions.map((v: any) => v.version_no)).toEqual([4, 3, 2, 1]);
    expect(after.viewing.content_text).toContain("phiên bản 4");
    const v3 = (await ma.get(`/api/v1/documents/doc_tet_plan?version=3`)).json().data;
    expect(v3.viewing.content_text).toContain("Phân công");
    // Người quản lý tài liệu (Nam) nhận thông báo phiên bản mới
    const nam = await t.login("nam@taki.demo");
    const n = (await nam.get(`/api/v1/notifications?category=system&state=unread`)).json().data.items;
    expect(n.some((x: any) => x.kind === "document.version" && x.object?.id === "doc_tet_plan")).toBe(true);
  });

  it("khoá khi sửa: người khác không tải phiên bản mới hay khoá chồng; người chỉ xem không khoá được", async () => {
    const th = await t.login("thuha@taki.demo");
    const ma = await t.login("minhanh@taki.demo");
    expect((await th.post(`/api/v1/documents/doc_tet_plan/lock`, {}, idem())).statusCode).toBe(200);
    const doc = (await ma.get(`/api/v1/documents/doc_tet_plan`)).json().data;
    expect(doc.lock.locked_by.id).toBe("mem_thuha");
    const fileId = await uploadText(ma, "Ke_hoach_v5.txt", "Phiên bản 5", "document", "doc_tet_plan");
    const r = await ma.post(`/api/v1/documents/doc_tet_plan/versions`, { file_id: fileId, note: "Thử khi đang khoá", expected_version: doc.document.version }, idem());
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe("CONFLICT");
    expect(r.json().detail).toContain("Thu Hà");
    expect((await ma.post(`/api/v1/documents/doc_tet_plan/lock`, {}, idem())).statusCode).toBe(409);
    const kl = await t.login("khanhlinh@taki.demo");
    expect((await kl.post(`/api/v1/documents/doc_tet_plan/lock`, {}, idem())).statusCode).toBe(403);
    expect((await th.post(`/api/v1/documents/doc_tet_plan/unlock`, {}, idem())).statusCode).toBe(200);
    const r2 = await ma.post(`/api/v1/documents/doc_tet_plan/versions`, { file_id: fileId, note: "Sau khi mở khoá", expected_version: doc.document.version }, idem());
    expect(r2.statusCode).toBe(201);
  });

  it("chia sẻ vào hội thoại: người quản lý cấp quyền đọc; người không quản lý chỉ phát thẻ (thành viên chưa có quyền vẫn 404)", async () => {
    const quocanh = await t.login("quocanh@taki.demo");
    expect((await quocanh.get(`/api/v1/documents/doc_abs_outline`)).statusCode).toBe(404);
    const ma = await t.login("minhanh@taki.demo");
    const r = await ma.post(`/api/v1/documents/doc_abs_outline/share-to-conversation`, { conversation_id: "cv_tet2027", note: "Đề cương ABS để mọi người tham khảo" }, idem());
    expect(r.statusCode).toBe(201);
    expect(r.json().data.granted_read).toBe(true);
    expect((await quocanh.get(`/api/v1/documents/doc_abs_outline`)).statusCode).toBe(200);
    const card = await t.db.tq<{ card_type: string; card_object_id: string }>("tn_taki", "SELECT card_type, card_object_id FROM messages WHERE id = $1", [r.json().data.message_id]);
    expect(card[0]).toMatchObject({ card_type: "document", card_object_id: "doc_abs_outline" });
    // Thu Hà sửa được nhưng không quản lý doc_tet_plan → không cấp quyền cho nhóm dự án
    const th = await t.login("thuha@taki.demo");
    const r2 = await th.post(`/api/v1/documents/doc_tet_plan/share-to-conversation`, { conversation_id: "cv_tet2027" }, idem());
    expect(r2.statusCode).toBe(201);
    expect(r2.json().data.granted_read).toBe(false);
    expect((await quocanh.get(`/api/v1/documents/doc_tet_plan`)).statusCode).toBe(404);
    // Không phải thành viên hội thoại đích → không chia sẻ được
    expect((await th.post(`/api/v1/documents/doc_tet_plan/share-to-conversation`, { conversation_id: "cv_ban_lanh_dao" }, idem())).statusCode).toBe(404);
  });

  it("đổi quyền chỉ người quản lý; thu hồi có hiệu lực ở truy cập mới", async () => {
    const kl = await t.login("khanhlinh@taki.demo");
    expect((await kl.get(`/api/v1/documents/doc_g2_media_budget`)).statusCode).toBe(200);
    expect((await kl.get(`/api/v1/documents/doc_g2_media_budget/permissions`)).statusCode).toBe(403);
    const nam = await t.login("nam@taki.demo");
    const p = (await nam.get(`/api/v1/documents/doc_g2_media_budget/permissions`)).json().data;
    const keep = p.grants.filter((g: any) => g.principal_id !== "mem_khanhlinh").map((g: any) => ({ principal_type: g.principal_type, principal_id: g.principal_id, can_read: g.can_read, can_edit: g.can_edit, can_download: g.can_download }));
    const put = await nam.put(`/api/v1/documents/doc_g2_media_budget/permissions`, { visibility: "restricted", grants: keep, expected_version: p.version, reason: "Khánh Linh chuyển sang việc khác" }, idem());
    expect(put.statusCode).toBe(200);
    expect(put.json().data.revoked).toBe(1);
    expect((await kl.get(`/api/v1/documents/doc_g2_media_budget`)).statusCode).toBe(404);
    // Lưu lại với phiên bản cũ → xung đột
    const again = await nam.put(`/api/v1/documents/doc_g2_media_budget/permissions`, { visibility: "restricted", grants: keep, expected_version: p.version }, idem());
    expect(again.statusCode).toBe(409);
  });

  it("thẻ tài liệu: trạng thái mới nhất, nút theo quyền; người không có quyền nhận thẻ bị chặn", async () => {
    const { resolveCards } = await import("./lib/cards");
    const kl = await ctxFor(await t.login("mailinh@taki.demo"));
    const cards = await resolveCards(kl, [{ type: "document", id: "doc_abs_outline", version: 1 }]);
    const c = cards.get("document:doc_abs_outline") as any;
    expect(c.denied).toBeUndefined();
    expect(c.title).toBe("Đề cương ABS");
    expect(c.stale).toBe(true);
    expect(c.actions.map((a: any) => a.key)).toEqual(["view", "versions"]);
    const kd = await ctxFor(await t.login("thanhcong@taki.demo"));
    const denied = (await resolveCards(kd, [{ type: "document", id: "doc_tet_plan", version: 1 }])).get("document:doc_tet_plan") as any;
    expect(denied.denied).toBe(true);
    expect(JSON.stringify(denied)).not.toContain("Kế hoạch");
  });
});

describe("M10/M38 thông báo", () => {
  it("nhóm theo loại có số chưa đọc; đọc, chưa đọc, tạm hoãn, đọc tất cả", async () => {
    const nam = await t.login("nam@taki.demo");
    const r = (await nam.get(`/api/v1/notifications`)).json().data;
    expect(r.categories.mention.unread).toBe(4);
    expect(r.categories.approval.total).toBeGreaterThanOrEqual(1);
    // Thông báo đang tạm hoãn không hiện trong danh sách
    expect(r.items.some((i: any) => i.id === "ntf_g2_nam_sys_login")).toBe(false);
    const id = "ntf_g2_nam_mention_abs";
    const item = r.items.find((i: any) => i.id === id);
    expect(item.read).toBe(false);
    expect(item.actions[0]).toMatchObject({ key: "reply", label: "Trả lời" });
    expect((await nam.post(`/api/v1/notifications/${id}/read`, {}, idem())).json().data.read).toBe(true);
    expect((await nam.get(`/api/v1/notifications?category=mention&state=unread`)).json().data.items.map((i: any) => i.id)).not.toContain(id);
    expect((await nam.post(`/api/v1/notifications/${id}/unread`, {}, idem())).json().data.read).toBe(false);
    // Tạm hoãn 1 giờ: ẩn, hết hạn thì hiện lại
    const sn = await nam.post(`/api/v1/notifications/${id}/snooze`, { preset: "1h" }, idem());
    expect(sn.statusCode).toBe(200);
    expect((await nam.get(`/api/v1/notifications`)).json().data.items.map((i: any) => i.id)).not.toContain(id);
    t.clock.advance(61);
    expect((await nam.get(`/api/v1/notifications`)).json().data.items.map((i: any) => i.id)).toContain(id);
    // Đọc tất cả theo loại
    const ra = await nam.post(`/api/v1/notifications/read-all`, { category: "mention" }, idem());
    expect(ra.json().data.updated).toBeGreaterThanOrEqual(4);
    const after = (await nam.get(`/api/v1/notifications`)).json().data;
    expect(after.categories.mention.unread).toBe(0);
    expect(after.categories.calendar.unread).toBeGreaterThan(0);
    // Người khác không thao tác được thông báo của Nam
    const ma = await t.login("minhanh@taki.demo");
    expect((await ma.post(`/api/v1/notifications/${id}/read`, {}, idem())).statusCode).toBe(404);
    // Tạm hoãn quá 30 ngày bị từ chối
    expect((await nam.post(`/api/v1/notifications/${id}/snooze`, { until: "2027-03-01T00:00:00+07:00" }, idem())).statusCode).toBe(422);
  });

  it("thông báo về đối tượng đã mất quyền: giữ tiêu đề chung, ẩn nội dung, không có nút hành động", async () => {
    const nam = await t.login("nam@taki.demo");
    const all = (await nam.get(`/api/v1/notifications?limit=100`)).json().data.items;
    const revoked = all.find((i: any) => i.id === "ntf_g2_nam_sys_doc_shared");
    expect(revoked.restricted).toBe(true);
    expect(revoked.body).toBe("Bạn không còn quyền xem nội dung này");
    expect(revoked.title).not.toContain("Ngân sách");
    expect(revoked.link).toBeNull();
    expect(revoked.actions).toHaveLength(0);
    expect(JSON.stringify(revoked)).not.toContain("doc_g2_budget_draft");
    // Mất quyền sau khi bị xoá khỏi nhóm
    await removeFromConversation("cv_tvc_tet", "mem_nam");
    const after = (await nam.get(`/api/v1/notifications?category=mention&limit=100`)).json().data.items;
    const tvc = after.find((i: any) => i.id === "ntf_g2_nam_mention_tvc");
    expect(tvc.restricted).toBe(true);
    expect(tvc.body).toBe("Bạn không còn quyền xem nội dung này");
    expect(tvc.title).not.toContain("TVC");
    expect((await nam.post(`/api/v1/notifications/ntf_g2_nam_mention_tvc/act`, {}, idem())).statusCode).toBe(404);
    await t.db.tenantTx("tn_taki", (q) => q.query("UPDATE conversation_members SET left_at = NULL, removed_by = NULL WHERE conversation_id = 'cv_tvc_tet' AND member_id = 'mem_nam'"));
  });

  it("Cần xử lý: chỉ mục còn quyền và chưa xử lý; đánh dấu đã xử lý sau khi người dùng mở/quyết định", async () => {
    const ma = await t.login("minhanh@taki.demo");
    const r = (await ma.get(`/api/v1/notifications?state=actionable`)).json().data;
    expect(r.totals.actionable).toBe(r.items.length);
    expect(r.items.every((i: any) => i.actionable && !i.restricted)).toBe(true);
    const id = "ntf_g2_minhanh_mention_mkt";
    expect(r.items.map((i: any) => i.id)).toContain(id);
    const a = await ma.post(`/api/v1/notifications/${id}/act`, { action: "reply" }, idem());
    expect(a.statusCode).toBe(200);
    expect((await ma.get(`/api/v1/notifications?state=actionable`)).json().data.items.map((i: any) => i.id)).not.toContain(id);
  });
});

describe("M16 danh bạ", () => {
  it("hồ sơ không có trường nhạy cảm; khách bị 403", async () => {
    const nam = await t.login("nam@taki.demo");
    const r = await nam.get(`/api/v1/directory/mem_minhanh`);
    expect(r.statusCode).toBe(200);
    const p = r.json().data;
    expect(p.full_name).toBe("Nguyễn Minh Anh");
    expect(p.manager.id).toBe("mem_nam");
    expect(p.department.name).toBe("Marketing");
    expect(p.email).toBe("minhanh@taki.demo");
    const allowed = new Set(["id", "employee_code", "full_name", "display_name", "avatar_url", "avatar_color", "title", "department", "branch", "work_location", "manager", "direct_reports", "timezone", "work_hours", "contact_methods", "email", "phone_ext", "bio", "skills", "status", "presence", "presence_label", "presence_note", "online", "joined_at", "shared_tasks", "is_self", "can", "version", "note"]);
    for (const k of Object.keys(p)) expect(allowed.has(k), `trường ${k}`).toBe(true);
    const raw = JSON.stringify(p);
    for (const bad of ["user_id", "search_text", "password", "salary", "luong", "guest_company", "cccd"]) expect(raw).not.toContain(bad);
    expect(p.version).toBeNull();
    const khoa = await t.login("khoa@partner.demo", { tenantId: "tn_taki" });
    expect((await khoa.get(`/api/v1/directory`)).statusCode).toBe(403);
    expect((await khoa.get(`/api/v1/directory/mem_nam`)).statusCode).toBe(403);
    expect((await khoa.get(`/api/v1/directory/org`)).statusCode).toBe(403);
  });

  it("tìm không dấu theo tên, chức danh, chuyên môn; lọc phòng ban", async () => {
    const nam = await t.login("nam@taki.demo");
    const a = (await nam.get(`/api/v1/directory?q=${encodeURIComponent("minh anh")}`)).json().data;
    expect(a.items.map((i: any) => i.id)).toContain("mem_minhanh");
    const b = (await nam.get(`/api/v1/directory?q=${encodeURIComponent("quang cao")}&department_id=dep_mkt`)).json().data;
    expect(b.items.map((i: any) => i.id)).toContain("mem_khanhlinh");
    expect(b.items.every((i: any) => i.department?.id === "dep_mkt")).toBe(true);
    const all = (await nam.get(`/api/v1/directory?limit=200`)).json().data;
    expect(all.items.some((i: any) => i.id === "mem_khoa" || i.id === "mem_cuong")).toBe(false);
    expect(all.facets.departments.length).toBe(8);
    const org = (await nam.get(`/api/v1/directory/org`)).json().data;
    expect(org.nodes.find((n: any) => n.member.id === "mem_minhanh").manager_id).toBe("mem_nam");
  });

  it("sửa hồ sơ: chính mình sửa giới thiệu; không tự đổi chức danh; Nhân sự đổi chức danh có phiên bản", async () => {
    const ma = await t.login("minhanh@taki.demo");
    const me = (await ma.get(`/api/v1/directory/mem_minhanh`)).json().data;
    expect(me.version).toBe(1);
    const ok = await ma.patch(`/api/v1/directory/mem_minhanh`, { bio: "Phụ trách nội dung chiến dịch Tết 2027.", skills: ["Viết nội dung", "SEO"], expected_version: me.version }, idem());
    expect(ok.statusCode).toBe(200);
    expect((await ma.patch(`/api/v1/directory/mem_minhanh`, { title: "Giám đốc", expected_version: 2 }, idem())).statusCode).toBe(403);
    expect((await ma.patch(`/api/v1/directory/mem_thuha`, { bio: "x", expected_version: 1 }, idem())).statusCode).toBe(403);
    const hr = await t.login("ngoclinh@taki.demo");
    expect((await hr.patch(`/api/v1/directory/mem_minhanh`, { title: "Trưởng nhóm Nội dung cấp cao", expected_version: 1 }, idem())).statusCode).toBe(409);
    const r = await hr.patch(`/api/v1/directory/mem_minhanh`, { title: "Trưởng nhóm Nội dung cấp cao", expected_version: 2, reason: "Điều chỉnh chức danh" }, idem());
    expect(r.statusCode).toBe(200);
    // Chống vòng báo cáo
    expect((await hr.patch(`/api/v1/directory/mem_nam`, { manager_id: "mem_minhanh", expected_version: 1 }, idem())).statusCode).toBe(422);
    const nam = await t.login("nam@taki.demo");
    const s = (await nam.get(`/api/v1/directory?q=seo`)).json().data;
    expect(s.items.map((i: any) => i.id)).toContain("mem_minhanh");
  });
});
