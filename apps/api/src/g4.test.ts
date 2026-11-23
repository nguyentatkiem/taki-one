/** Test nhóm G4: lịch, cuộc họp, sảnh chờ/phòng họp, ghi hình, biên bản (AC09, AC10). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MEETING } from "@taki/fixtures";
import { createTestApp, idem, type TestApp } from "./testkit";
import { meetingTick } from "./routes/modules/g4";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

const sql = (query: string, params: unknown[] = []) => t.db.tenantTx("tn_taki", async (q) => (await q.query<any>(query, params)).rows);

describe("AC09 tạo họp qua chat, múi giờ, huỷ họp", () => {
  let id = "";
  it("tạo họp từ chat: phát thẻ vào hội thoại, người được mời nhận thông báo theo múi giờ của mình", async () => {
    await sql("UPDATE members SET timezone = 'Asia/Tokyo' WHERE id = 'mem_thuha'");
    const nam = await t.login("nam@taki.demo");
    const r = await nam.post("/api/v1/meetings", {
      title: "Chốt kịch bản TVC Tết", start_at: "2026-11-27T03:00:00.000Z", end_at: "2026-11-27T04:00:00.000Z", timezone: "Asia/Ho_Chi_Minh",
      attendee_member_ids: ["mem_minhanh", "mem_thuha"], agenda: ["Kịch bản bản 3", "Lịch quay"], source_conversation_id: "cv_marketing", force: true
    }, idem());
    expect(r.statusCode).toBe(201);
    const m = r.json().data;
    id = m.id;
    expect(m.status).toBe("scheduled");
    expect(m.local.text).toContain("10:00 - 11:00 (GMT+7)");
    const card = await sql("SELECT sender_member_id, card_type, card_version FROM messages WHERE conversation_id = 'cv_marketing' AND card_object_id = $1", [id]);
    expect(card).toHaveLength(1);
    expect(card[0].card_type).toBe("meeting");
    const ntf = await sql("SELECT member_id, category, kind, body FROM notifications WHERE object_id = $1 ORDER BY member_id", [id]);
    expect(ntf.map((n: any) => n.member_id)).toEqual(["mem_minhanh", "mem_thuha"]);
    expect(ntf.every((n: any) => n.category === "calendar" && n.kind === "meeting.invited")).toBe(true);
    expect(ntf.find((n: any) => n.member_id === "mem_minhanh").body).toContain("10:00 - 11:00 (GMT+7)");
    expect(ntf.find((n: any) => n.member_id === "mem_thuha").body).toContain("12:00 - 13:00 (GMT+9)");
  });

  it("thẻ hiển thị giờ theo múi giờ người xem và có nút Tham gia/Đồng ý/Có thể/Từ chối", async () => {
    const thuha = await t.login("thuha@taki.demo");
    const c = (await thuha.get(`/api/v1/meetings/${id}/card`)).json().data;
    expect(c.type).toBe("meeting");
    expect(c.fields.find((f: any) => f.label === "Thời gian").value).toContain("12:00 - 13:00 (GMT+9)");
    expect(c.actions.map((a: any) => a.key)).toEqual(expect.arrayContaining(["join", "respond_accepted", "respond_tentative", "respond_declined", "agenda"]));
    // Thẻ trong chat (G1 dựng bằng resolver "meeting" của G4) cũng hiển thị theo múi giờ người xem
    const chat = (await thuha.get("/api/v1/conversations/cv_marketing/messages?limit=10")).json().data.items;
    const inChat = chat.find((x: any) => x.card?.type === "meeting" && x.card.object_id === id);
    expect(inChat.card.fields.find((f: any) => f.label === "Thời gian").value).toContain("GMT+9");
    const minhanh = await t.login("minhanh@taki.demo");
    const c2 = (await minhanh.get(`/api/v1/meetings/${id}/card`)).json().data;
    expect(c2.fields.find((f: any) => f.label === "Thời gian").value).toContain("10:00 - 11:00 (GMT+7)");
    const ok = await minhanh.post(c2.actions.find((a: any) => a.key === "respond_accepted").endpoint, { response: "accepted", expected_version: c2.version }, idem());
    expect(ok.statusCode).toBe(200);
    await sql("UPDATE members SET timezone = 'Asia/Ho_Chi_Minh' WHERE id = 'mem_thuha'");
  });

  it("đổi giờ làm thẻ cũ lệch phiên bản: phản hồi bằng thẻ cũ bị từ chối (CARD_STALE)", async () => {
    const nam = await t.login("nam@taki.demo");
    const before = (await nam.get(`/api/v1/meetings/${id}`)).json().data;
    const p = await nam.patch(`/api/v1/meetings/${id}`, { expected_version: before.version, start_at: "2026-11-27T07:00:00.000Z", end_at: "2026-11-27T08:00:00.000Z", force: true }, idem());
    expect(p.statusCode).toBe(200);
    const thuha = await t.login("thuha@taki.demo");
    const stale = await thuha.post(`/api/v1/meetings/${id}/respond`, { response: "accepted", expected_version: before.version }, idem());
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe("CARD_STALE");
    const minhanh = await t.login("minhanh@taki.demo");
    expect((await minhanh.get(`/api/v1/meetings/${id}`)).json().data.my_response).toBe("pending");
  });

  it("huỷ họp: thu hồi liên kết tham gia, thẻ không còn nút Tham gia, người tham dự được báo", async () => {
    const nam = await t.login("nam@taki.demo");
    const cur = (await nam.get(`/api/v1/meetings/${id}`)).json().data;
    const minhanh = await t.login("minhanh@taki.demo");
    expect((await minhanh.post(`/api/v1/meetings/${id}/cancel`, { reason: "Không phải chủ trì", expected_version: cur.version }, idem())).statusCode).toBe(403);
    const r = await nam.post(`/api/v1/meetings/${id}/cancel`, { reason: "Đối tác dời lịch quay", expected_version: cur.version }, idem());
    expect(r.statusCode).toBe(200);
    expect(r.json().data.status).toBe("cancelled");
    expect(r.json().data.join.open).toBe(false);
    const row = (await sql("SELECT join_token, join_revoked_at FROM meetings WHERE id = $1", [id]))[0];
    expect(row.join_token).toBeNull();
    expect(row.join_revoked_at).not.toBeNull();
    const card = (await minhanh.get(`/api/v1/meetings/${id}/card`)).json().data;
    expect(card.status).toBe("cancelled");
    expect(card.actions.some((a: any) => a.key === "join" || a.key.startsWith("respond_"))).toBe(false);
    const join = await minhanh.post(`/api/v1/meetings/${id}/join`, {}, idem());
    expect(join.statusCode).toBe(409);
    const ntf = await sql("SELECT kind FROM notifications WHERE object_id = $1 AND member_id = 'mem_minhanh' AND kind = 'meeting.cancelled'", [id]);
    expect(ntf).toHaveLength(1);
    const cal = (await minhanh.get("/api/v1/calendar?view=week&date=2026-11-27")).json().data;
    expect(cal.items.find((i: any) => i.id === id).status).toBe("cancelled");
  });
});

describe("Rảnh/bận không lộ tên lịch riêng tư", () => {
  it("lịch nhóm và rảnh/bận chỉ hiện 'Bận' cho sự kiện riêng tư của người khác", async () => {
    const minhanh = await t.login("minhanh@taki.demo");
    const fb = await minhanh.get("/api/v1/calendar/freebusy?member_ids=mem_nam&from=2026-11-25T00:00:00.000Z&to=2026-11-26T00:00:00.000Z");
    expect(fb.statusCode).toBe(200);
    expect(fb.body).not.toContain("Khám sức khoẻ");
    const busy = fb.json().data.members[0].busy;
    expect(busy.some((b: any) => b.label === "Bận" && b.start_at === "2026-11-25T09:30:00.000Z")).toBe(true);
    const team = await minhanh.get("/api/v1/calendar?view=week&date=2026-11-25&scope=team");
    expect(team.statusCode).toBe(200);
    expect(team.body).not.toContain("Khám sức khoẻ");
    expect(team.body).not.toContain("Đưa con đi học thêm");
    const lane = team.json().data.team.find((l: any) => l.member.id === "mem_nam");
    expect(lane.items.some((i: any) => i.kind === "busy" && i.title === "Bận")).toBe(true);
    // Cuộc họp Minh Anh cũng được mời: hiện tên
    expect(lane.items.some((i: any) => i.title === "Demo kế hoạch chiến dịch Tết")).toBe(true);
    const nam = await t.login("nam@taki.demo");
    const mine = (await nam.get("/api/v1/calendar?view=week&date=2026-11-25")).json().data;
    expect(mine.items.some((i: any) => i.title === "Khám sức khoẻ định kỳ")).toBe(true);
    expect(mine.label).toBe("23 - 29/11/2026 (Tuần 48)");
    expect(mine.items.some((i: any) => i.id === MEETING.tetKickoff)).toBe(true);
  });

  it("trùng giờ: cảnh báo không lộ tên lịch, chỉ tiếp tục khi người tạo chọn force", async () => {
    const nam = await t.login("nam@taki.demo");
    const body = { title: "Rà soát key visual", start_at: "2026-11-26T07:15:00.000Z", end_at: "2026-11-26T07:45:00.000Z", timezone: "Asia/Ho_Chi_Minh", attendee_member_ids: ["mem_quocvu"], agenda: [] };
    const r = await nam.post("/api/v1/meetings", body, idem());
    expect(r.statusCode).toBe(409);
    expect(r.json().safe_context.reason).toBe("schedule_conflict");
    expect(r.body).not.toContain("thủ tục ngân hàng");
    const vu = r.json().safe_context.conflicts.find((c: any) => c.member.id === "mem_quocvu");
    expect(vu.busy.every((b: any) => b.label === "Bận")).toBe(true);
    const ok = await nam.post("/api/v1/meetings", { ...body, force: true }, idem());
    expect(ok.statusCode).toBe(201);
    expect(ok.json().meta.warnings[0]).toContain("trùng giờ");
  });
});

describe("AC10 phòng họp và ghi hình", () => {
  const k = MEETING.tetKickoff;
  it("sảnh chờ, chủ trì cho vào, bật ghi hình có thông báo + consent, người vào sau phải xác nhận", async () => {
    const nam = await t.login("nam@taki.demo");
    const minhanh = await t.login("minhanh@taki.demo");
    const j = await nam.post(`/api/v1/meetings/${k}/join`, { mic_on: true }, idem());
    expect(j.statusCode).toBe(200);
    expect(j.json().data.meeting.status).toBe("live");
    expect(j.json().data.room_conversation_id).toBeTruthy();
    // Ghi hình tắt mặc định; nhân viên không phải chủ trì không bật được
    expect(j.json().data.recording.on).toBe(false);
    const rec = await nam.post(`/api/v1/meetings/${k}/recording`, { on: true }, idem());
    expect(rec.statusCode).toBe(200);
    expect(rec.json().data.recording.on).toBe(true);
    const consents = await sql("SELECT member_id, event FROM recording_consents WHERE meeting_id = $1", [k]);
    expect(consents).toEqual([{ member_id: "mem_nam", event: "notified" }]);
    // Minh Anh vào sảnh chờ: phải chờ chủ trì
    const lobby = await minhanh.post(`/api/v1/meetings/${k}/lobby`, { device: { mic: "ok", camera: "denied" }, mic_on: true, cam_on: true }, idem());
    expect(lobby.statusCode).toBe(200);
    expect(lobby.json().data.me.state).toBe("waiting");
    expect(lobby.json().data.me.cam_on).toBe(false);
    const wait = await minhanh.post(`/api/v1/meetings/${k}/join`, {}, idem());
    expect(wait.statusCode).toBe(409);
    expect(wait.json().safe_context.reason).toBe("waiting_lobby");
    expect((await minhanh.post(`/api/v1/meetings/${k}/admit`, { member_id: "mem_minhanh" }, idem())).statusCode).toBe(403);
    expect((await nam.post(`/api/v1/meetings/${k}/admit`, { member_id: "mem_minhanh" }, idem())).statusCode).toBe(200);
    const noAck = await minhanh.post(`/api/v1/meetings/${k}/join`, {}, idem());
    expect(noAck.statusCode).toBe(409);
    expect(noAck.json().safe_context.reason).toBe("recording_ack_required");
    expect(noAck.json().safe_context.recording_notice.text).toContain("ghi hình");
    const ack = await minhanh.post(`/api/v1/meetings/${k}/join`, { acknowledge_recording: true }, idem());
    expect(ack.statusCode).toBe(200);
    const mine = await sql("SELECT event FROM recording_consents WHERE meeting_id = $1 AND member_id = 'mem_minhanh' ORDER BY event", [k]);
    expect(mine.map((x: any) => x.event)).toEqual(["consented", "notified"]);
    expect((await minhanh.post(`/api/v1/meetings/${k}/recording`, { on: false }, idem())).statusCode).toBe(403);
    const room = (await minhanh.get(`/api/v1/meetings/${k}/room`)).json().data;
    expect(room.counts.in_room).toBe(2);
    expect(room.recording.on).toBe(true);
    expect(room.media.sfu_connected).toBe(false);
  });

  it("chỉ người có quyền trình bày (hoặc chủ trì) được trình bày", async () => {
    const nam = await t.login("nam@taki.demo");
    const thuha = await t.login("thuha@taki.demo");
    expect((await thuha.post(`/api/v1/meetings/${k}/join`, { acknowledge_recording: true }, idem())).statusCode).toBe(409); // sảnh chờ
    await nam.post(`/api/v1/meetings/${k}/admit`, { member_id: "mem_thuha" }, idem());
    expect((await thuha.post(`/api/v1/meetings/${k}/join`, { acknowledge_recording: true }, idem())).statusCode).toBe(200);
    const denied = await thuha.post(`/api/v1/meetings/${k}/present`, { on: true }, idem());
    expect(denied.statusCode).toBe(403);
    expect((await thuha.post(`/api/v1/meetings/${k}/permissions`, { member_id: "mem_thuha", can_present: true }, idem())).statusCode).toBe(403);
    expect((await nam.post(`/api/v1/meetings/${k}/permissions`, { member_id: "mem_thuha", can_present: true }, idem())).statusCode).toBe(200);
    expect((await thuha.post(`/api/v1/meetings/${k}/present`, { on: true }, idem())).statusCode).toBe(200);
    const minhanh = await t.login("minhanh@taki.demo");
    expect((await minhanh.post(`/api/v1/meetings/${k}/present`, { on: true }, idem())).statusCode).toBe(200);
    const room = (await nam.get(`/api/v1/meetings/${k}/room`)).json().data;
    expect(room.participants.filter((p: any) => p.presenting).map((p: any) => p.member_id)).toEqual(["mem_minhanh"]);
    const st = await thuha.post(`/api/v1/meetings/${k}/room/state`, { hand_raised: true, audio_only: true, cam_on: true }, idem());
    expect(st.json().data).toMatchObject({ hand_raised: true, audio_only: true, cam_on: false });
  });

  it("chat của phòng họp là hội thoại kind 'meeting' chỉ người tham dự đọc/gửi (API tin nhắn G1)", async () => {
    const minhanh = await t.login("minhanh@taki.demo");
    const room = (await minhanh.get(`/api/v1/meetings/${k}/room`)).json().data;
    const cid = room.room_conversation_id;
    const conv = (await sql("SELECT kind, meeting_id FROM conversations WHERE id = $1", [cid]))[0];
    expect(conv).toEqual({ kind: "meeting", meeting_id: k });
    const sent = await minhanh.post(`/api/v1/conversations/${cid}/messages`, { client_msg_id: "g4-room-chat-1", body: "Em đã cập nhật slide trình bày" }, idem());
    expect([200, 201]).toContain(sent.statusCode);
    const list = await minhanh.get(`/api/v1/conversations/${cid}/messages?limit=20`);
    expect(list.statusCode).toBe(200);
    expect(list.json().data.items.some((x: any) => x.body === "Em đã cập nhật slide trình bày")).toBe(true);
    const ngoclinh = await t.login("ngoclinh@taki.demo");
    expect((await ngoclinh.get(`/api/v1/conversations/${cid}/messages`)).statusCode).toBe(404);
  });

  it("người không tham dự nhận 404 với cuộc họp, phòng, thẻ và biên bản", async () => {
    const ngoclinh = await t.login("ngoclinh@taki.demo");
    for (const url of [`/api/v1/meetings/${k}`, `/api/v1/meetings/${k}/room`, `/api/v1/meetings/${k}/card`, `/api/v1/meetings/${MEETING.tetPlanning}/minutes`]) {
      expect((await ngoclinh.get(url)).statusCode).toBe(404);
    }
    expect((await ngoclinh.post(`/api/v1/meetings/${k}/join`, {}, idem())).statusCode).toBe(404);
    const list = (await ngoclinh.get("/api/v1/meetings")).json().data.items.map((x: any) => x.id);
    expect(list).not.toContain(k);
  });
});

describe("AC10 biên bản: AI chỉ lập nháp, chủ trì duyệt", () => {
  const p = MEETING.tetPlanning;
  it("transcript theo quyền, người nói chưa xác định, đầu việc chưa rõ người/hạn là 'Cần xác nhận'", async () => {
    const minhanh = await t.login("minhanh@taki.demo");
    const r = await minhanh.get(`/api/v1/meetings/${p}/minutes`);
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.transcript.available).toBe(true);
    expect(d.transcript.segments).toHaveLength(12);
    expect(d.transcript.segments.filter((s: any) => !s.speaker_known).map((s: any) => s.speaker_label)).toEqual(["Chưa xác định người nói"]);
    expect(d.minutes.status).toBe("draft");
    expect(d.minutes.decisions).toHaveLength(3);
    expect(d.minutes.action_items).toHaveLength(4);
    const unclear = d.minutes.action_items.filter((i: any) => i.needs_confirmation.length);
    expect(unclear).toHaveLength(1);
    expect(unclear[0].assignee_label).toBe("Cần xác nhận");
    expect(unclear[0].due_label).toBe("Cần xác nhận");
    expect(d.can.approve).toBe(false);
    const search = (await minhanh.get(`/api/v1/meetings/${p}/minutes?q=tiktok`)).json().data;
    expect(search.transcript.segments.length).toBeGreaterThan(0);
    expect(search.transcript.segments.every((s: any) => /tiktok/i.test(s.text))).toBe(true);
  });

  it("AI tạo lại bản nháp không phát hành, không giao việc; chỉ chủ trì duyệt rồi phát hành vào hội thoại nguồn", async () => {
    const nam = await t.login("nam@taki.demo");
    const minhanh = await t.login("minhanh@taki.demo");
    const tasksBefore = (await sql("SELECT count(*)::int AS n FROM tasks"))[0].n;
    const msgsBefore = (await sql("SELECT count(*)::int AS n FROM messages WHERE conversation_id = 'cv_tet2027'"))[0].n;
    const cur = (await nam.get(`/api/v1/meetings/${p}/minutes`)).json().data.minutes;
    expect((await minhanh.post(`/api/v1/meetings/${p}/minutes/generate`, { expected_version: cur.version }, idem())).statusCode).toBe(403);
    const g = await nam.post(`/api/v1/meetings/${p}/minutes/generate`, { expected_version: cur.version }, idem());
    expect(g.statusCode).toBe(200);
    const gd = g.json().data;
    expect(gd.minutes.status).toBe("draft");
    expect(gd.run_id).toMatch(/^air_/);
    expect(gd.minutes.decisions.length).toBeGreaterThan(0);
    const tvc = gd.minutes.action_items.find((i: any) => /TVC/.test(i.title));
    expect(tvc.assignee_member_id).toBeNull();
    expect(tvc.needs_confirmation).toEqual(expect.arrayContaining(["Người thực hiện", "Hạn hoàn thành", "Người nói"]));
    expect(gd.minutes.action_items.every((i: any) => i.task_id === null)).toBe(true);
    expect((await sql("SELECT count(*)::int AS n FROM tasks"))[0].n).toBe(tasksBefore);
    expect((await sql("SELECT count(*)::int AS n FROM messages WHERE conversation_id = 'cv_tet2027'"))[0].n).toBe(msgsBefore);
    // Chủ trì xác nhận người làm/hạn cho mục chưa rõ
    const items = gd.minutes.action_items.map((i: any) => ({ id: i.id, title: i.title, assignee_member_id: i.id === tvc.id ? "mem_tuan" : i.assignee_member_id, due_at: i.id === tvc.id ? "2026-11-30T10:00:00.000Z" : i.due_at, refs: i.refs }));
    const pt = await nam.patch(`/api/v1/meetings/${p}/minutes`, { expected_version: gd.minutes.version, action_items: items }, idem());
    expect(pt.statusCode).toBe(200);
    const fixed = pt.json().data.minutes.action_items.find((i: any) => i.id === tvc.id);
    expect(fixed.needs_confirmation).toEqual([]);
    const v = pt.json().data.minutes.version;
    expect((await minhanh.post(`/api/v1/meetings/${p}/minutes/approve`, { expected_version: v }, idem())).statusCode).toBe(403);
    expect((await nam.post(`/api/v1/meetings/${p}/minutes/publish`, { expected_version: v }, idem())).statusCode).toBe(409);
    const ap = await nam.post(`/api/v1/meetings/${p}/minutes/approve`, { expected_version: v }, idem());
    expect(ap.statusCode).toBe(200);
    expect(ap.json().data.minutes.status).toBe("approved");
    // Đã duyệt: không tạo lại bản nháp, không sửa nội dung
    expect((await nam.post(`/api/v1/meetings/${p}/minutes/generate`, { expected_version: ap.json().data.minutes.version }, idem())).statusCode).toBe(409);
    const edit = await nam.patch(`/api/v1/meetings/${p}/minutes`, { expected_version: ap.json().data.minutes.version, decisions: [{ text: "Sửa sau duyệt" }] }, idem());
    expect(edit.statusCode).toBe(409);
    const pub = await nam.post(`/api/v1/meetings/${p}/minutes/publish`, { expected_version: ap.json().data.minutes.version }, idem());
    expect(pub.statusCode).toBe(200);
    expect(pub.json().data.minutes.status).toBe("published");
    expect(pub.json().data.conversation_id).toBe("cv_tet2027");
    const posted = await sql("SELECT sender_member_id, body FROM messages WHERE id = $1", [pub.json().data.message_id]);
    expect(posted[0].sender_member_id).toBe("mem_nam");
    expect(posted[0].body).toContain("Kết luận");
    expect((await sql("SELECT count(*)::int AS n FROM tasks"))[0].n).toBe(tasksBefore);
  });
});

describe("Lịch, danh sách họp và nhắc họp", () => {
  it("danh sách sắp tới của tôi (M37) và lịch có công việc đến hạn của tôi", async () => {
    const nam = await t.login("nam@taki.demo");
    const r = (await nam.get("/api/v1/meetings")).json().data;
    expect(r.items.length).toBeGreaterThan(3);
    expect(r.items.every((x: any) => x.status !== "ended")).toBe(true);
    const cal = await nam.get("/api/v1/calendar?view=month&date=2026-11-24&tz=Asia/Tokyo");
    expect(cal.statusCode).toBe(200);
    expect(cal.json().data.gmt).toBe("GMT+9");
    expect(Array.isArray(cal.json().data.due_tasks)).toBe(true);
    expect((await nam.get("/api/v1/calendar?tz=Sao/Hoa")).statusCode).toBe(422);
  });

  it("sự kiện cá nhân riêng tư: người tạo thấy tên, người khác chỉ thấy Bận", async () => {
    const nam = await t.login("nam@taki.demo");
    const e = await nam.post("/api/v1/calendar/events", { title: "Hẹn nha sĩ", start_at: "2026-11-30T09:00:00.000Z", end_at: "2026-11-30T10:00:00.000Z", is_private: true }, idem());
    expect(e.statusCode).toBe(201);
    const thuha = await t.login("thuha@taki.demo");
    const fb = await thuha.get("/api/v1/calendar/freebusy?member_ids=mem_nam&from=2026-11-30T00:00:00.000Z&to=2026-12-01T00:00:00.000Z");
    expect(fb.body).not.toContain("nha sĩ");
    expect((await thuha.post("/api/v1/calendar/events", { title: "Sự kiện công ty", start_at: "2026-12-02T02:00:00.000Z", end_at: "2026-12-02T03:00:00.000Z", kind: "company" }, idem())).statusCode).toBe(403);
  });

  it("nhắc trước 15 phút qua thông báo lịch, không gửi lặp", async () => {
    // 13:50 thứ Năm 26/11 giờ VN = 06:50Z; cuộc họp "Triển khai chiến dịch Tết" 14:00 (đang diễn ra do test trên) và "Rà soát key visual" 14:15
    const target = Date.parse("2026-11-26T06:50:00.000Z");
    t.clock.advance((target - t.clock.now().getTime()) / 60_000);
    await meetingTick(t.deps);
    await meetingTick(t.deps);
    const rows = await sql("SELECT member_id, object_id FROM notifications WHERE kind = 'meeting.reminder' AND member_id = 'mem_minhanh'");
    expect(rows.filter((r: any) => r.object_id === MEETING.tetKickoff)).toHaveLength(1);
    const declined = await sql("SELECT 1 FROM notifications WHERE kind = 'meeting.reminder' AND member_id = 'mem_mailinh' AND object_id = $1", [MEETING.tetKickoff]);
    expect(declined).toHaveLength(0);
  });
});
