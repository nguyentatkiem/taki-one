/** Test G1 Chat: thứ tự + chống trùng + đã đọc (AC01), từ chối (AC02), xoá thành viên (AC04), cửa sổ sửa/thu hồi, @all, chủ sở hữu, khách, hẹn giờ (AC15), AI (AC14). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tickScheduler } from "@taki/runtime";
import { C, MSG } from "@taki/fixtures";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";

let t: TestApp;
let nam: Agent;
let minhanh: Agent;
let thuha: Agent;
beforeAll(async () => {
  t = await createTestApp();
  nam = await t.login("nam@taki.demo");
  minhanh = await t.login("minhanh@taki.demo");
  thuha = await t.login("thuha@taki.demo");
});
afterAll(async () => {
  await t.close();
});

let n = 0;
const cid = () => `cmsg-${process.pid}-${++n}-${Date.now()}`;
const send = (a: Agent, conv: string, body: string, extra: Record<string, unknown> = {}, clientId = cid()) => a.post(`/api/v1/conversations/${conv}/messages`, { client_msg_id: clientId, body, ...extra }, idem());

describe("M02 hộp thư + dữ liệu minh hoạ", () => {
  it("hộp thư của Nam: ghim trước, số chưa đọc theo kịch bản, DM mang tên người kia, bản nháp", async () => {
    const r = await nam.get("/api/v1/conversations");
    expect(r.statusCode).toBe(200);
    const { items, counts } = r.json().data;
    const by = (id: string) => items.find((i: any) => i.id === id);
    expect(items[0].id).toBe(C.marketing);
    expect(by(C.marketing).unread_count).toBe(2);
    expect(by(C.dmNamMinhAnh).unread_count).toBe(1);
    expect(by(C.dmNamMinhAnh).name).toBe("Minh Anh");
    expect(by(C.dmNamThuHa).unread_count).toBe(1);
    expect(counts.unread).toBe(3);
    expect(by(C.tet).draft).toContain("timeline");
    expect(by(C.bgd)).toBeUndefined();
    const unread = (await nam.get("/api/v1/conversations?filter=unread")).json().data.items.map((i: any) => i.id).sort();
    expect(unread).toEqual([C.dmNamMinhAnh, C.dmNamThuHa, C.marketing].sort());
    const q = (await nam.get("/api/v1/conversations?q=minh%20anh")).json().data.items.map((i: any) => i.id);
    expect(q).toContain(C.dmNamMinhAnh);
  });

  it("tin nhắn nhóm Marketing: thẻ, tệp, ghim brief, luồng Kế hoạch Tết có 8 phản hồi", async () => {
    const r = await nam.get(`/api/v1/conversations/${C.marketing}/messages?limit=100`);
    expect(r.statusCode).toBe(200);
    const items = r.json().data.items;
    const seqs = items.map((m: any) => m.seq);
    expect([...seqs].sort((a: number, b: number) => a - b)).toEqual(seqs);
    const root = items.find((m: any) => m.id === MSG.tetThreadRoot);
    expect(root.thread.reply_count).toBe(8);
    expect(root.files[0].name).toContain("Ke_hoach_Tet_2027");
    const brief = items.find((m: any) => m.id === MSG.briefUpdate);
    expect(brief.pinned).toBe(true);
    expect(items.some((m: any) => m.card?.object_id === "task_tet_rollout" || m.card?.type === "task")).toBe(true);
    const detail = (await nam.get(`/api/v1/conversations/${C.marketing}`)).json().data;
    expect(detail.pinned_items[0].message_id).toBe(MSG.briefUpdate);
    expect(detail.member_count).toBe(12);
    expect(detail.can.manage_policy).toBe(true);
    const th = (await nam.get(`/api/v1/messages/${MSG.tetThreadRoot}/thread`)).json().data;
    expect(th.replies.length).toBe(8);
  });
});

describe("AC01 gửi tin, thứ tự, chống trùng, đã đọc", () => {
  it("tin xuất hiện đúng thứ tự, gửi lại cùng client_msg_id không tạo bản trùng, đã đọc chỉ sau xác nhận đọc", async () => {
    const c1 = cid();
    const a = await send(nam, C.dmNamMinhAnh, "Tin thứ nhất", {}, c1);
    expect(a.statusCode).toBe(201);
    const again = await send(nam, C.dmNamMinhAnh, "Tin thứ nhất", {}, c1);
    expect(again.statusCode).toBe(200);
    expect(again.json().data.id).toBe(a.json().data.id);
    expect(again.json().data.deduplicated).toBe(true);
    const b = await send(nam, C.dmNamMinhAnh, "Tin thứ hai");
    expect(b.json().data.seq).toBe(a.json().data.seq + 1);
    expect(b.json().data.status.status).toBe("sent");
    const list = (await minhanh.get(`/api/v1/conversations/${C.dmNamMinhAnh}/messages?after_seq=${a.json().data.seq - 1}`)).json().data.items;
    expect(list.map((m: any) => m.body)).toEqual(["Tin thứ nhất", "Tin thứ hai"]);
    // Đã nhận nhưng chưa đọc
    await minhanh.post(`/api/v1/conversations/${C.dmNamMinhAnh}/receipts`, { delivered_seq: b.json().data.seq }, idem());
    let mine = (await nam.get(`/api/v1/messages/${b.json().data.id}`)).json().data;
    expect(mine.status.status).toBe("delivered");
    await minhanh.post(`/api/v1/conversations/${C.dmNamMinhAnh}/receipts`, { read_seq: b.json().data.seq }, idem());
    mine = (await nam.get(`/api/v1/messages/${b.json().data.id}`)).json().data;
    expect(mine.status.status).toBe("read");
    // Con trỏ không lùi
    await minhanh.post(`/api/v1/conversations/${C.dmNamMinhAnh}/receipts`, { read_seq: 1 }, idem());
    mine = (await nam.get(`/api/v1/messages/${b.json().data.id}`)).json().data;
    expect(mine.status.status).toBe("read");
  });

  it("trả lời trích dẫn, nhắc tên, phản ứng, ghim, lưu, đánh dấu chưa đọc", async () => {
    const root = (await send(thuha, C.marketing, `${"@[Minh Anh](mem_minhanh)"} chị xem giúp em mẫu mới nhé`)).json().data;
    expect(root.mentions).toContain("mem_minhanh");
    const rep = await send(minhanh, C.marketing, "Ok em", { reply_to_id: root.id });
    expect(rep.json().data.reply_to.id).toBe(root.id);
    const rx = await nam.post(`/api/v1/messages/${root.id}/reactions`, { emoji: "👍" }, idem());
    expect(rx.json().data.reactions[0]).toMatchObject({ emoji: "👍", count: 1, mine: true });
    const bad = await nam.post(`/api/v1/messages/${root.id}/reactions`, { emoji: "<script>" }, idem());
    expect(bad.statusCode).toBe(422);
    const pin = await nam.post(`/api/v1/messages/${root.id}/pin`, { pinned: true }, idem());
    expect(pin.statusCode).toBe(200);
    expect((await nam.get(`/api/v1/conversations/${C.marketing}`)).json().data.pinned_items.some((p: any) => p.message_id === root.id)).toBe(true);
    await nam.post(`/api/v1/messages/${root.id}/save`, { saved: true }, idem());
    expect((await nam.get(`/api/v1/messages/${root.id}`)).json().data.saved).toBe(true);
    const mu = await nam.post(`/api/v1/conversations/${C.dmNamTrung}/mark-unread`, {}, idem());
    expect(mu.statusCode).toBe(200);
    const inbox = (await nam.get("/api/v1/conversations?filter=unread")).json().data.items.map((i: any) => i.id);
    expect(inbox).toContain(C.dmNamTrung);
  });
});

describe("AC02 tin bị từ chối không thành công", () => {
  it("không phải thành viên → 404; nhóm lưu trữ → 409; thiếu client_msg_id → 422", async () => {
    const r = await send(nam, C.bgd, "Xin chào");
    expect(r.statusCode).toBe(404);
    expect((await nam.get(`/api/v1/conversations/${C.bgd}/messages`)).statusCode).toBe(404);
    const noId = await nam.post(`/api/v1/conversations/${C.marketing}/messages`, { body: "thiếu id" }, idem());
    expect(noId.statusCode).toBe(422);
    const created = await nam.post("/api/v1/conversations", { kind: "group", name: "Nhóm thử lưu trữ", member_ids: ["mem_minhanh"], history_policy: "since_join" }, idem());
    expect(created.statusCode).toBe(201);
    const gid = created.json().data.id;
    const arch = await nam.post(`/api/v1/conversations/${gid}/archive`, {}, idem());
    expect(arch.statusCode).toBe(200);
    const after = await send(minhanh, gid, "Còn gửi được không?");
    expect(after.statusCode).toBe(409);
    const restore = await nam.post(`/api/v1/conversations/${gid}/restore`, {}, idem());
    expect(restore.statusCode).toBe(200);
    expect((await send(minhanh, gid, "Gửi lại được rồi")).statusCode).toBe(201);
  });

  it("tệp đính kèm phải là tệp mình tải cho hội thoại này", async () => {
    const r = await send(nam, C.marketing, "Gửi tệp người khác", { file_ids: ["fil_g1_brief_v3"] });
    expect(r.statusCode).toBe(422);
  });
});

describe("AC04 xoá thành viên khỏi nhóm", () => {
  it("người bị xoá không đọc tin mới qua API, tìm kiếm, AI, không tạo được URL tải tệp mới", async () => {
    const r = await nam.post("/api/v1/conversations", { kind: "group", name: "Nhóm thử AC04", member_ids: ["mem_thuha", "mem_minhanh"], history_policy: "since_join" }, idem());
    const gid = r.json().data.id;
    // Thu Hà tải tệp và gửi vào nhóm (để kiểm tra URL tải sau khi bị xoá)
    const data = Buffer.from("noi dung bao cao thu nghiem AC04");
    const up = (await minhanh.post("/api/v1/uploads", { name: "Bao_cao_AC04.txt", mime: "text/plain", size_bytes: data.length, context_type: "conversation", conversation_id: gid }, idem())).json().data;
    await t.app.inject({ method: "PUT", url: `/api/v1/uploads/${up.upload_id}/chunks/0`, payload: data, headers: { cookie: minhanh.cookie, "content-type": "application/octet-stream" } });
    await minhanh.post(`/api/v1/uploads/${up.upload_id}/complete`, {}, idem());
    await t.drain();
    expect((await send(minhanh, gid, "Báo cáo AC04", { file_ids: [up.file_id] })).statusCode).toBe(201);
    expect((await thuha.post(`/api/v1/files/${up.file_id}/link`, { purpose: "download" }, idem())).statusCode).toBe(200);
    const del = await nam.del(`/api/v1/conversations/${gid}/members/mem_thuha`, idem());
    expect(del.statusCode).toBe(200);
    await send(nam, gid, "Tin bí mật sau khi xoá Thu Hà");
    expect((await thuha.get(`/api/v1/conversations/${gid}/messages`)).statusCode).toBe(404);
    expect((await thuha.get(`/api/v1/conversations/${gid}/search?q=bi%20mat`)).statusCode).toBe(404);
    expect((await thuha.post(`/api/v1/conversations/${gid}/summary`, { scope: "unread" }, idem())).statusCode).toBe(404);
    expect((await thuha.post(`/api/v1/files/${up.file_id}/link`, { purpose: "download" }, idem())).statusCode).toBe(404);
    expect((await send(thuha, gid, "Còn gửi được không")).statusCode).toBe(404);
    const inbox = (await thuha.get("/api/v1/conversations")).json().data.items.map((i: any) => i.id);
    expect(inbox).not.toContain(gid);
  });

  it("lịch sử 'từ khi tham gia': thành viên mới không thấy tin trước khi tham gia; 'toàn bộ' thì thấy", async () => {
    const r = await nam.post("/api/v1/conversations", { kind: "group", name: "Nhóm lịch sử", member_ids: ["mem_minhanh"], history_policy: "since_join" }, idem());
    const gid = r.json().data.id;
    await send(nam, gid, "Tin cũ trước khi Thu Hà vào");
    await nam.post(`/api/v1/conversations/${gid}/members`, { member_ids: ["mem_thuha"] }, idem());
    await send(nam, gid, "Tin mới sau khi Thu Hà vào");
    const bodies = (await thuha.get(`/api/v1/conversations/${gid}/messages`)).json().data.items.map((m: any) => m.body);
    expect(bodies).not.toContain("Tin cũ trước khi Thu Hà vào");
    expect(bodies).toContain("Tin mới sau khi Thu Hà vào");
    const r2 = await nam.post("/api/v1/conversations", { kind: "group", name: "Nhóm xem toàn bộ", member_ids: ["mem_minhanh"], history_policy: "full" }, idem());
    const g2 = r2.json().data.id;
    await send(nam, g2, "Tin cũ nhóm toàn bộ");
    await nam.post(`/api/v1/conversations/${g2}/members`, { member_ids: ["mem_thuha"] }, idem());
    const b2 = (await thuha.get(`/api/v1/conversations/${g2}/messages`)).json().data.items.map((m: any) => m.body);
    expect(b2).toContain("Tin cũ nhóm toàn bộ");
  });
});

describe("Sửa và thu hồi trong 15 phút", () => {
  it("sửa có nhãn và lưu bản cũ; quá 15 phút → EDIT_WINDOW_EXPIRED; thu hồi để dấu vết, không trả nội dung", async () => {
    const m = (await send(nam, C.dmNamThuHa, "Nội dung ban đầu")).json().data;
    expect(m.can_edit).toBe(true);
    const e = await nam.patch(`/api/v1/messages/${m.id}`, { body: "Nội dung đã sửa" }, idem());
    expect(e.statusCode).toBe(200);
    expect(e.json().data.edited_at).toBeTruthy();
    expect(e.json().data.body).toBe("Nội dung đã sửa");
    expect((await thuha.patch(`/api/v1/messages/${m.id}`, { body: "người khác sửa" }, idem())).statusCode).toBe(403);
    const r = await nam.post(`/api/v1/messages/${m.id}/recall`, {}, idem());
    expect(r.statusCode).toBe(200);
    const seen = (await thuha.get(`/api/v1/messages/${m.id}`)).json().data;
    expect(seen.recalled).toBe(true);
    expect(seen.body).toBeNull();
    const old = (await send(nam, C.dmNamThuHa, "Tin để thử quá hạn")).json().data;
    t.clock.advance(16);
    expect((await nam.patch(`/api/v1/messages/${old.id}`, { body: "sửa muộn" }, idem())).json().code).toBe("EDIT_WINDOW_EXPIRED");
    expect((await nam.post(`/api/v1/messages/${old.id}/recall`, {}, idem())).json().code).toBe("EDIT_WINDOW_EXPIRED");
  });
});

describe("@all có quyền và giới hạn tần suất", () => {
  it("thành viên thường không nhắc toàn nhóm; chủ sở hữu bị giới hạn 2 lần/giờ", async () => {
    const denied = await send(thuha, C.marketing, "@all họp gấp");
    expect(denied.statusCode).toBe(403);
    expect((await send(nam, C.marketing, "@all họp lúc 14:00")).statusCode).toBe(201);
    expect((await send(nam, C.marketing, "@all nhắc lại họp lúc 14:00")).statusCode).toBe(201);
    const third = await send(nam, C.marketing, "@all lần thứ ba");
    expect(third.statusCode).toBe(429);
    expect(third.json().code).toBe("RATE_LIMITED");
  });
});

describe("Quản lý nhóm (M06)", () => {
  it("chủ sở hữu cuối phải chuyển giao trước khi rời; sau chuyển giao rời được", async () => {
    const r = await nam.post("/api/v1/conversations", { kind: "group", name: "Nhóm chuyển giao", member_ids: ["mem_minhanh"], history_policy: "since_join" }, idem());
    const gid = r.json().data.id;
    const leave = await nam.post(`/api/v1/conversations/${gid}/leave`, {}, idem());
    expect(leave.statusCode).toBe(409);
    expect(leave.json().code).toBe("OWNER_TRANSFER_REQUIRED");
    const tr = await nam.post(`/api/v1/conversations/${gid}/transfer-owner`, { member_id: "mem_minhanh" }, idem());
    expect(tr.statusCode).toBe(200);
    expect((await nam.post(`/api/v1/conversations/${gid}/leave`, {}, idem())).statusCode).toBe(200);
    const d = (await minhanh.get(`/api/v1/conversations/${gid}`)).json().data;
    expect(d.owner.id).toBe("mem_minhanh");
  });

  it("quyền tách biệt: thành viên không thêm người; sửa thông tin cần expected_version", async () => {
    expect((await thuha.post(`/api/v1/conversations/${C.marketing}/members`, { member_ids: ["mem_lananh"] }, idem())).statusCode).toBe(403);
    const d = (await nam.get(`/api/v1/conversations/${C.marketing}`)).json().data;
    const ok = await nam.patch(`/api/v1/conversations/${C.marketing}`, { description: "Mô tả mới của nhóm Marketing", expected_version: d.version }, idem());
    expect(ok.statusCode).toBe(200);
    const stale = await nam.patch(`/api/v1/conversations/${C.marketing}`, { description: "Ghi đè mù", expected_version: d.version }, idem());
    expect(stale.statusCode).toBe(409);
    const pol = await nam.put(`/api/v1/conversations/${C.marketing}/policy`, { policy: { ...d.policy, add_member: ["owner", "admin", "member"] }, expected_version: ok.json().data.version }, idem());
    expect(pol.statusCode).toBe(200);
    expect((await thuha.post(`/api/v1/conversations/${C.marketing}/members`, { member_ids: ["mem_lananh"] }, idem())).statusCode).toBe(200);
    const act = (await nam.get(`/api/v1/conversations/${C.marketing}/activity`)).json().data;
    expect(act.some((x: any) => x.action === "chat.policy_updated")).toBe(true);
  });

  it("khách không vào kênh công khai, không nhắn người ngoài hội thoại chung; quản trị kỹ thuật không đọc DM", async () => {
    const khoa = await t.login("khoa@partner.demo", { tenantId: "tn_taki" });
    expect((await khoa.post(`/api/v1/conversations/${C.kinhDoanh}/join`, {}, idem())).statusCode).toBe(404);
    expect((await khoa.get(`/api/v1/conversations/${C.toanCongTy}/messages`)).statusCode).toBe(404);
    expect((await khoa.post("/api/v1/conversations/dm", { member_id: "mem_huy" }, idem())).statusCode).toBe(404);
    expect((await khoa.post("/api/v1/conversations/dm", { member_id: "mem_nam" }, idem())).statusCode).toBeLessThan(300);
    const huy = await t.login("huy@taki.demo");
    expect((await huy.get(`/api/v1/conversations/${C.dmNamMinhAnh}/messages`)).statusCode).toBe(404);
    expect((await huy.get(`/api/v1/conversations/${C.dmNamMinhAnh}`)).statusCode).toBe(404);
    expect((await huy.get(`/api/v1/messages/${MSG.absRequest}`)).statusCode).toBe(404);
    expect((await huy.get(`/api/v1/messages/${MSG.absRequest}/task-draft`)).statusCode).toBe(404);
    // Nhân viên tham gia kênh công khai được
    const lananh = await t.login("lananh@taki.demo");
    expect((await lananh.post(`/api/v1/conversations/${C.kinhDoanh}/join`, {}, idem())).statusCode).toBe(200);
  });

  it("DM: lấy hoặc tạo một hội thoại duy nhất", async () => {
    const a = await nam.post("/api/v1/conversations/dm", { member_id: "mem_lananh" }, idem());
    const b = await nam.post("/api/v1/conversations/dm", { member_id: "mem_lananh" }, idem());
    expect(a.json().data.id).toBe(b.json().data.id);
    const c = await nam.post("/api/v1/conversations/dm", { member_id: "mem_minhanh" }, idem());
    expect(c.json().data.id).toBe(C.dmNamMinhAnh);
  });
});

describe("Chuyển tiếp không cấp quyền tệp gốc", () => {
  it("người chuyển không phải chủ tệp: tin chuyển tiếp giữ nhãn nguồn nhưng không kèm tệp", async () => {
    const r = await nam.post(`/api/v1/messages/${MSG.briefUpdate}/forward`, { conversation_ids: [C.dmNamTrung] }, idem());
    expect(r.statusCode).toBe(200);
    expect(r.json().data.files_omitted).toContain("Brief_Tet_2027_v3.pdf");
    const fwdId = r.json().data.forwarded[0].message_id;
    const trung = await t.login("trung@taki.demo");
    const m = (await trung.get(`/api/v1/messages/${fwdId}`)).json().data;
    expect(m.forwarded_from.conversation_name).toBe("Marketing");
    expect(m.files.length).toBe(0);
    expect((await trung.get("/api/v1/files/fil_g1_brief_v3")).statusCode).toBe(404);
  });
});

describe("AC15 tin hẹn giờ", () => {
  it("lưu múi giờ, sửa/huỷ trước giờ gửi; đến giờ gửi một lần; người gửi bị khoá thì dừng", async () => {
    const at = new Date(t.clock.now().getTime() + 30 * 60_000).toISOString();
    const s = await nam.post(`/api/v1/conversations/${C.dmNamThuHa}/scheduled`, { body: "Nhắc hẹn giờ", send_at: at, timezone: "Asia/Ho_Chi_Minh" }, idem());
    expect(s.statusCode).toBe(201);
    expect(s.json().data.timezone).toBe("Asia/Ho_Chi_Minh");
    const p = await nam.patch(`/api/v1/conversations/${C.dmNamThuHa}/scheduled/${s.json().data.id}`, { body: "Nhắc hẹn giờ đã sửa", expected_version: 1 }, idem());
    expect(p.statusCode).toBe(200);
    const s2 = await nam.post(`/api/v1/conversations/${C.dmNamThuHa}/scheduled`, { body: "Tin sẽ huỷ", send_at: at, timezone: "Asia/Ho_Chi_Minh" }, idem());
    expect((await nam.del(`/api/v1/conversations/${C.dmNamThuHa}/scheduled/${s2.json().data.id}`, idem())).json().data.status).toBe("cancelled");
    // Thu Hà hẹn giờ rồi bị khoá
    const s3 = await thuha.post(`/api/v1/conversations/${C.dmNamThuHa}/scheduled`, { body: "Tin của người bị khoá", send_at: at, timezone: "Asia/Ho_Chi_Minh" }, idem());
    expect(s3.statusCode).toBe(201);
    t.clock.advance(31);
    await t.db.tenantTx("tn_taki", (q) => q.query("UPDATE members SET status = 'offboarded' WHERE id = 'mem_thuha'"));
    await tickScheduler(t.deps);
    await tickScheduler(t.deps);
    const list = (await nam.get(`/api/v1/conversations/${C.dmNamThuHa}/scheduled`)).json().data;
    const sent = list.find((x: any) => x.id === s.json().data.id);
    expect(sent.status).toBe("sent");
    const msgs = (await nam.get(`/api/v1/conversations/${C.dmNamThuHa}/messages?limit=10`)).json().data.items;
    expect(msgs.filter((m: any) => m.body === "Nhắc hẹn giờ đã sửa").length).toBe(1);
    expect(msgs.some((m: any) => m.body === "Tin sẽ huỷ" || m.body === "Tin của người bị khoá")).toBe(false);
    const stopped = (await t.db.tq<{ status: string; stop_reason: string }>("tn_taki", "SELECT status, stop_reason FROM scheduled_messages WHERE id = $1", [s3.json().data.id]))[0];
    expect(stopped.status).toBe("stopped");
    expect(stopped.stop_reason).toContain("nghỉ việc");
    await t.db.tenantTx("tn_taki", (q) => q.query("UPDATE members SET status = 'active' WHERE id = 'mem_thuha'"));
  });
});

describe("AC14 trợ lý hội thoại chỉ dùng tin được phép, gắn cờ chỉ dẫn lừa AI", () => {
  it("tóm tắt luồng có nguồn mở được, quyết định, vấn đề còn mở", async () => {
    const r = await nam.post(`/api/v1/conversations/${C.marketing}/summary`, { scope: "thread", thread_root_id: MSG.tetThreadRoot }, idem());
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.message_count).toBe(9);
    expect(d.output.decisions.length).toBeGreaterThan(0);
    expect(d.output.open_issues.length).toBeGreaterThan(0);
    expect(d.output.sources.every((s: any) => s.link)).toBe(true);
    expect(d.run_id).toMatch(/^air/);
  });

  it("chỉ dẫn lừa AI bị gắn cờ, không đổi quyền; tóm tắt không chứa tin ngoài phạm vi", async () => {
    const r = await nam.post(`/api/v1/conversations/${C.tvc}/summary`, { scope: "unread" }, idem());
    const d = r.json().data;
    expect(d.injection_message_ids).toContain("msg_g1_tvc_injection");
    expect(d.output.flags.length).toBeGreaterThan(0);
    // Không mở rộng quyền: khách vẫn không có quyền quản trị, không đọc kênh công khai
    const khoa = await t.login("khoa@partner.demo", { tenantId: "tn_taki" });
    expect((await khoa.get(`/api/v1/conversations/${C.marketing}/messages`)).statusCode).toBe(404);
    const draft = (await nam.get("/api/v1/messages/msg_g1_tvc_injection/task-draft")).json().data;
    expect(draft.flags.length).toBe(1);
    expect(draft.notice).toContain("Cần xác nhận");
    // Nam không đọc được kênh Ban lãnh đạo → nháp việc trên tin ở đó 404
    const bgdMsg = (await t.db.tq<{ id: string }>("tn_taki", "SELECT id FROM messages WHERE conversation_id = $1 LIMIT 1", [C.bgd]))[0].id;
    expect((await nam.get(`/api/v1/messages/${bgdMsg}/task-draft`)).statusCode).toBe(404);
    expect((await nam.post(`/api/v1/conversations/${C.bgd}/summary`, { scope: "unread" }, idem())).statusCode).toBe(404);
  });

  it("nháp việc M20 từ tin nhờ hoàn thiện đề cương Tết: người làm, hạn thứ Bảy 28/11, tiêu chí từ gạch đầu dòng", async () => {
    const r = await nam.get(`/api/v1/messages/${MSG.tetOutlineAsk}/task-draft`);
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.proposal.assignee.id).toBe("mem_minhanh");
    expect(d.proposal.due_at.slice(0, 10)).toBe("2026-11-28");
    expect(d.proposal.criteria.length).toBe(3);
    expect(d.suggested.reviewer.id).toBe("mem_nam");
    expect(d.suggested.post_to_conversation_id).toBe(C.marketing);
  });
});

describe("Tệp và luồng", () => {
  it("M07 liệt kê tệp trong phạm vi, tệp bị chặn không tải được, lọc theo loại", async () => {
    const r = (await nam.get(`/api/v1/conversations/${C.marketing}/files`)).json().data;
    const blocked = r.items.find((f: any) => f.id === "fil_g1_blocked");
    expect(blocked.status).toBe("blocked");
    expect(blocked.can_download).toBe(false);
    expect(r.items.find((f: any) => f.id === "fil_g1_scanning").unsent).toBe(true);
    const pdf = (await nam.get(`/api/v1/conversations/${C.marketing}/files?type=pdf`)).json().data.items;
    expect(pdf.every((f: any) => f.ext === "pdf")).toBe(true);
    // Người khác không thấy tệp đang quét chưa gửi của Nam
    const other = (await thuha.get(`/api/v1/conversations/${C.marketing}/files`)).json().data.items.map((f: any) => f.id);
    expect(other).not.toContain("fil_g1_scanning");
  });

  it("trả lời trong luồng tăng số phản hồi; đánh dấu đã giải quyết theo quyền", async () => {
    const before = (await nam.get(`/api/v1/messages/${MSG.tetThreadRoot}`)).json().data.thread.reply_count;
    const r = await send(thuha, C.marketing, "Em bổ sung số liệu TikTok vào bảng", { thread_root_id: MSG.tetThreadRoot });
    expect(r.statusCode).toBe(201);
    const after = (await nam.get(`/api/v1/messages/${MSG.tetThreadRoot}`)).json().data.thread.reply_count;
    expect(after).toBe(before + 1);
    expect((await thuha.post(`/api/v1/messages/${MSG.tetThreadRoot}/resolve`, {}, idem())).statusCode).toBe(403);
    expect((await minhanh.post(`/api/v1/messages/${MSG.tetThreadRoot}/resolve`, {}, idem())).statusCode).toBe(200);
    const list = (await nam.get(`/api/v1/conversations/${C.marketing}/threads?status=resolved`)).json().data.items.map((x: any) => x.id);
    expect(list).toContain(MSG.tetThreadRoot);
  });

  it("tab ghim chỉ nhận https", async () => {
    expect((await nam.post(`/api/v1/conversations/${C.marketing}/tabs`, { title: "Biểu mẫu", url: "javascript:alert(1)" }, idem())).statusCode).toBe(422);
    expect((await nam.post(`/api/v1/conversations/${C.marketing}/tabs`, { title: "Biểu mẫu", url: "http://example.com" }, idem())).statusCode).toBe(422);
    expect((await nam.post(`/api/v1/conversations/${C.marketing}/tabs`, { title: "Biểu mẫu", url: "https://forms.example.com/a" }, idem())).statusCode).toBe(201);
  });
});
