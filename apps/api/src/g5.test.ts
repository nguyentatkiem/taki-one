/** Test nhóm G5: bảng tin, cộng đồng, ghi nhận, khảo sát, thông báo bắt buộc (AC07, AC08). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tickScheduler } from "@taki/runtime";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";

let t: TestApp;
const T = "tn_taki";
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

async function upload(agent: Agent, name: string, mime: string, body: string) {
  const data = Buffer.from(body);
  const u = (await agent.post("/api/v1/uploads", { name, mime, size_bytes: data.length, context_type: "post" }, idem())).json().data;
  await t.app.inject({ method: "PUT", url: `/api/v1/uploads/${u.upload_id}/chunks/0`, payload: data, headers: { cookie: agent.cookie, "content-type": "application/octet-stream" } });
  await agent.post(`/api/v1/uploads/${u.upload_id}/complete`, {}, idem());
  await t.drain();
  return u.file_id as string;
}

describe("Bảng tin (M11)", () => {
  it("khách không đọc bảng tin, bài viết hay thông báo bắt buộc", async () => {
    const khoa = await t.login("khoa@partner.demo", { tenantId: T });
    expect((await khoa.get("/api/v1/feed")).statusCode).toBe(403);
    expect((await khoa.get("/api/v1/posts/post_ai_training")).statusCode).toBe(403);
    expect((await khoa.get("/api/v1/announcements/pending")).statusCode).toBe(403);
    expect((await khoa.get("/api/v1/communities")).statusCode).toBe(403);
  });

  it("bài ghim lên đầu, chỉ bài đọc được, có số phản ứng theo loại, bình luận mới nhất", async () => {
    const nam = await t.login("nam@taki.demo");
    const r = await nam.get("/api/v1/feed");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.pinned.map((p: any) => p.id)).toContain("post_abs_rollout");
    const ids = d.items.map((p: any) => p.id);
    expect(ids).not.toContain("post_abs_rollout");
    expect(ids).toContain("post_ai_training");
    expect(ids).not.toContain("post_kd_discount");
    expect(ids).not.toContain("post_resale");
    const ai = d.items.find((p: any) => p.id === "post_ai_training");
    expect(ai.reactions.like).toBeGreaterThan(0);
    expect(ai.reactions_total).toBe(ai.reactions.like + ai.reactions.love + ai.reactions.celebrate + ai.reactions.insightful);
    expect(ai.comments_count).toBeGreaterThanOrEqual(10);
    expect(ai.latest_comment.member.display_name).toBeTruthy();
    expect(ai.audience.label).toBe("Cộng đồng: Đào tạo & Phát triển");
    expect(ai.audience.count).toBeGreaterThan(30);
    expect(ai.event.can_register).toBe(true);
    // Tab phòng ban chỉ có bài phòng ban
    const dep = (await nam.get("/api/v1/feed?tab=department")).json().data.items;
    expect(dep.every((p: any) => p.audience.type === "department")).toBe(true);
    // Sự kiện đã diễn ra không cho đăng ký
    const tet = dep.find((p: any) => p.id === "post_tet_launch");
    expect(tet.event.can_register).toBe(false);
    expect(tet.event.register_disabled_reason).toBe("Sự kiện đã kết thúc");
  });

  it("vùng Cần xác nhận: thông báo bắt buộc chưa xác nhận phiên bản hiện hành", async () => {
    const nam = await t.login("nam@taki.demo");
    const thuha = await t.login("thuha@taki.demo");
    expect((await nam.get("/api/v1/announcements/pending")).json().data.map((a: any) => a.id)).toEqual(["ann_work_rules"]);
    expect((await thuha.get("/api/v1/announcements/pending")).json().data).toHaveLength(0);
  });
});

describe("AC07 bài chọn phòng ban", () => {
  it("người ngoài phòng Kinh doanh không đọc bài, bình luận hoặc tệp qua liên kết trực tiếp", async () => {
    const nam = await t.login("nam@taki.demo");
    const kd = await t.login("thanhcong@taki.demo");
    expect((await nam.get("/api/v1/posts/post_kd_discount")).statusCode).toBe(404);
    expect((await nam.get("/api/v1/posts/post_kd_discount/comments")).statusCode).toBe(404);
    expect((await nam.post("/api/v1/posts/post_kd_discount/comments", { body: "xin xem" }, idem())).statusCode).toBe(404);
    expect((await nam.put("/api/v1/posts/post_kd_discount/reaction", { emoji: "like" }, idem())).statusCode).toBe(404);
    expect((await nam.get("/api/v1/files/fil_g5_kd_policy")).statusCode).toBe(404);
    expect((await nam.post("/api/v1/files/fil_g5_kd_policy/link", { purpose: "download" }, idem())).statusCode).toBe(404);
    // Người trong phòng đọc được
    expect((await kd.get("/api/v1/posts/post_kd_discount")).statusCode).toBe(200);
    expect((await kd.get("/api/v1/posts/post_kd_discount/comments")).json().data.items.length).toBeGreaterThan(0);
    expect((await kd.post("/api/v1/files/fil_g5_kd_policy/link", { purpose: "download" }, idem())).statusCode).toBe(200);
  });

  it("tệp tải lên với ngữ cảnh bài viết chỉ đọc được bởi đối tượng xem của bài", async () => {
    const quocanh = await t.login("quocanh@taki.demo");
    const nam = await t.login("nam@taki.demo");
    const kd = await t.login("thutrang@taki.demo");
    const fileId = await upload(quocanh, "Bang_gia_noi_bo.pdf", "application/pdf", "%PDF-1.4 bang gia noi bo");
    const r = await quocanh.post("/api/v1/posts", { title: "Bảng giá nội bộ tuần 48", body: "Chỉ phòng Kinh doanh", audience: { type: "department", ids: ["dep_kd"] }, file_ids: [fileId] }, idem());
    expect(r.statusCode).toBe(201);
    const post = r.json().data;
    expect(post.audience.label).toBe("Phòng Kinh doanh");
    expect(post.audience.count).toBe(10);
    expect((await nam.get(`/api/v1/posts/${post.id}`)).statusCode).toBe(404);
    expect((await nam.post(`/api/v1/files/${fileId}/link`, { purpose: "preview" }, idem())).statusCode).toBe(404);
    expect((await kd.post(`/api/v1/files/${fileId}/link`, { purpose: "preview" }, idem())).statusCode).toBe(200);
  });
});

describe("Đăng bài và kiểm tra phạm vi (M12)", () => {
  it("đăng toàn công ty cần quyền; phòng ban khác cần quyền; nhãn phạm vi kèm số người", async () => {
    const nam = await t.login("nam@taki.demo");
    const trung = await t.login("trung@taki.demo");
    const base = { title: "Thông báo thử", body: "Nội dung thử" };
    const company = await nam.post("/api/v1/posts", { ...base, audience: { type: "company", ids: [] } }, idem());
    expect(company.statusCode).toBe(403);
    expect(company.json().code).toBe("SCOPE_DENIED");
    expect((await nam.post("/api/v1/posts", { ...base, audience: { type: "department", ids: ["dep_kd"] } }, idem())).statusCode).toBe(403);
    const missing = await nam.post("/api/v1/posts", { ...base }, idem());
    expect(missing.statusCode).toBe(422);
    const own = await nam.post("/api/v1/posts", { ...base, audience: { type: "department", ids: ["dep_mkt"] } }, idem());
    expect(own.statusCode).toBe(201);
    expect(own.json().data.audience).toMatchObject({ label: "Phòng Marketing", count: 12 });
    const preview = (await nam.get("/api/v1/posts/audience-preview?type=company")).json().data;
    expect(preview.allowed).toBe(false);
    expect(preview.count).toBe(45);
    const ok = await trung.post("/api/v1/posts", { ...base, audience: { type: "company", ids: [] } }, idem());
    expect(ok.statusCode).toBe(201);
    expect(ok.json().data.audience).toMatchObject({ label: "Toàn công ty", count: 45 });
  });

  it("nội dung từ hội thoại riêng tư mà phạm vi rộng hơn cần xác nhận phạm vi (không sao chép im lặng)", async () => {
    const nam = await t.login("nam@taki.demo");
    const body = { title: "Tổng hợp thảo luận nhóm Marketing", body: "Tóm tắt từ nhóm", source_conversation_id: "cv_marketing" };
    const wider = await nam.post("/api/v1/posts", { ...body, audience: { type: "community", ids: ["cmt_ai"] } }, idem());
    expect(wider.statusCode).toBe(422);
    expect(wider.json().code).toBe("SCOPE_CHECK_REQUIRED");
    expect(wider.json().safe_context.sources[0].conversation_id).toBe("cv_marketing");
    const preview = (await nam.get("/api/v1/posts/audience-preview?type=community&ids=cmt_ai&source_conversation_id=cv_marketing")).json().data;
    expect(preview.scope_check_required).toBe(true);
    const confirmed = await nam.post("/api/v1/posts", { ...body, audience: { type: "community", ids: ["cmt_ai"] }, confirm_scope: true }, idem());
    expect(confirmed.statusCode).toBe(201);
    const audit = await t.db.tq<{ action: string }>(T, "SELECT action FROM audit_events WHERE object_id = $1", [confirmed.json().data.id]);
    expect(audit.map((a) => a.action)).toContain("post.scope_confirmed");
    // Cùng phạm vi với nhóm nguồn: không cần xác nhận
    expect((await nam.post("/api/v1/posts", { ...body, audience: { type: "department", ids: ["dep_mkt"] } }, idem())).statusCode).toBe(201);
    // Người viết không đọc được nguồn: không dùng làm nguồn
    expect((await nam.post("/api/v1/posts", { ...body, source_conversation_id: "cv_ban_lanh_dao", audience: { type: "department", ids: ["dep_mkt"] }, confirm_scope: true }, idem())).statusCode).toBe(404);
  });

  it("mở rộng phạm vi khi sửa bài cũng phải kiểm tra lại", async () => {
    const nam = await t.login("nam@taki.demo");
    const p = (await nam.post("/api/v1/posts", { title: "Ghi chú nhóm", body: "Từ nhóm Marketing", source_conversation_id: "cv_marketing", audience: { type: "department", ids: ["dep_mkt"] } }, idem())).json().data;
    const widen = await nam.patch(`/api/v1/posts/${p.id}`, { expected_version: p.version, audience: { type: "community", ids: ["cmt_culture"] } }, idem());
    expect(widen.statusCode).toBe(422);
    expect(widen.json().code).toBe("SCOPE_CHECK_REQUIRED");
    const stale = await nam.patch(`/api/v1/posts/${p.id}`, { expected_version: p.version + 5, title: "x" }, idem());
    expect(stale.statusCode).toBe(409);
    const minhanh = await t.login("minhanh@taki.demo");
    expect((await minhanh.patch(`/api/v1/posts/${p.id}`, { expected_version: p.version, title: "Sửa hộ" }, idem())).statusCode).toBe(403);
  });

  it("hẹn giờ đăng: chưa hiện trên bảng tin, đến giờ thì tự đăng", async () => {
    const nam = await t.login("nam@taki.demo");
    const minhanh = await t.login("minhanh@taki.demo");
    const when = new Date(t.clock.now().getTime() + 2 * 3600_000).toISOString();
    const r = await nam.post("/api/v1/posts", { title: "Lịch họp tuần sau", body: "Thứ Hai 9h", audience: { type: "department", ids: ["dep_mkt"] }, scheduled_at: when }, idem());
    expect(r.statusCode).toBe(201);
    expect(r.json().data.status).toBe("scheduled");
    const id = r.json().data.id;
    expect((await minhanh.get(`/api/v1/posts/${id}`)).statusCode).toBe(404);
    t.clock.advance(150);
    await tickScheduler(t.deps);
    const after = await minhanh.get(`/api/v1/posts/${id}`);
    expect(after.statusCode).toBe(200);
    expect(after.json().data.status).toBe("published");
  });
});

describe("Bình luận, phản ứng, lưu, kiểm duyệt (M13)", () => {
  it("bình luận theo luồng, thích bình luận, phản ứng và lưu bài", async () => {
    const thuha = await t.login("thuha@taki.demo");
    const list = (await thuha.get("/api/v1/posts/post_ai_training/comments?sort=oldest")).json().data;
    const first = list.items[0];
    expect(first.replies.length).toBeGreaterThan(0);
    const reply = await thuha.post("/api/v1/posts/post_ai_training/comments", { body: "Em đăng ký buổi sáng ạ", parent_id: first.replies[0].id }, idem());
    expect(reply.statusCode).toBe(201);
    expect(reply.json().data.parent_id).toBe(first.id);
    const like = await thuha.post(`/api/v1/comments/${first.id}/like`, {}, idem());
    expect(like.json().data.liked).toBe(!first.liked_by_me);
    const unlike = await thuha.post(`/api/v1/comments/${first.id}/like`, {}, idem());
    expect(unlike.json().data.likes).toBe(first.likes);
    const react = await thuha.put("/api/v1/posts/post_ai_training/reaction", { emoji: "celebrate" }, idem());
    expect(react.json().data.my_reaction).toBe("celebrate");
    expect((await thuha.post("/api/v1/posts/post_ai_training/unsave", {}, idem())).json().data.saved).toBe(false);
    const n = await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM notifications WHERE member_id = 'mem_minhanh' AND kind IN ('post.comment','post.reply')");
    expect(n[0].n).toBeGreaterThan(0);
  });

  it("kiểm duyệt cần quyền và lý do, ghi nhật ký, báo tác giả; tác giả đề nghị xem xét", async () => {
    const baongoc = await t.login("baongoc@taki.demo");
    const nam = await t.login("nam@taki.demo");
    const huy = await t.login("huy@taki.demo");
    const minhanh = await t.login("minhanh@taki.demo");
    const p = (await baongoc.get("/api/v1/posts/post_ai_tips")).json().data;
    expect(p.open_reports).toBe(1);
    expect((await nam.post("/api/v1/posts/post_ai_tips/moderate", { action: "hide", reason: "Không phù hợp", expected_version: p.version }, idem())).statusCode).toBe(403);
    expect((await baongoc.post("/api/v1/posts/post_ai_tips/moderate", { action: "hide", expected_version: p.version }, idem())).statusCode).toBe(422);
    expect((await baongoc.post("/api/v1/posts/post_ai_tips/moderate", { action: "hide", reason: "ok", expected_version: p.version }, idem())).statusCode).toBe(422);
    const hide = await baongoc.post("/api/v1/posts/post_ai_tips/moderate", { action: "hide", reason: "Liên kết công cụ chưa được phòng Công nghệ duyệt", expected_version: p.version }, idem());
    expect(hide.statusCode).toBe(200);
    expect(hide.json().data.status).toBe("hidden");
    const ntf = await t.db.tq<{ kind: string; body: string }>(T, "SELECT kind, body FROM notifications WHERE member_id = 'mem_huy' AND object_id = 'post_ai_tips'");
    expect(ntf.some((x) => x.kind === "post.moderated" && x.body.includes("Liên kết công cụ"))).toBe(true);
    const audit = await t.db.tq<{ reason: string }>(T, "SELECT reason FROM audit_events WHERE object_id = 'post_ai_tips' AND action = 'post.moderate.hide'");
    expect(audit[0].reason).toContain("Liên kết công cụ");
    const rep = await t.db.tq<{ status: string }>(T, "SELECT status FROM content_reports WHERE id = 'rpt_g5_ai_tips'");
    expect(rep[0].status).toBe("resolved");
    // Bài đã ẩn: thành viên cộng đồng không đọc được, tác giả vẫn xem và đề nghị xem xét
    expect((await minhanh.get("/api/v1/posts/post_ai_tips")).statusCode).toBe(404);
    const mine = (await huy.get("/api/v1/posts/post_ai_tips")).json().data;
    expect(mine.hidden_reason).toContain("Liên kết công cụ");
    expect(mine.can.appeal).toBe(true);
    expect((await huy.post("/api/v1/posts/post_ai_tips/appeal", { reason: "Công cụ đã có trong danh mục duyệt tháng 11" }, idem())).statusCode).toBe(201);
    expect((await huy.post("/api/v1/posts/post_ai_tips/appeal", { reason: "Gửi lại lần nữa cho chắc" }, idem())).statusCode).toBe(409);
    const ap = await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM notifications WHERE member_id = 'mem_baongoc' AND kind = 'post.appeal'");
    expect(ap[0].n).toBe(1);
  });

  it("báo cáo nội dung báo người kiểm duyệt; đóng bình luận chặn bình luận mới", async () => {
    const thuha = await t.login("thuha@taki.demo");
    const minhanh = await t.login("minhanh@taki.demo");
    const r = await thuha.post("/api/v1/posts/post_abs_rollout/report", { reason: "Thông tin đầu mối đã cũ" }, idem());
    expect(r.statusCode).toBe(201);
    const dup = await thuha.post("/api/v1/posts/post_abs_rollout/report", { reason: "Thông tin đầu mối đã cũ" }, idem());
    expect(dup.json().data.duplicate).toBe(true);
    const n = await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM notifications WHERE member_id = 'mem_baongoc' AND kind = 'post.reported'");
    expect(n[0].n).toBeGreaterThan(0);
    // Quản lý cộng đồng đóng bình luận bài trong cộng đồng của mình
    const p = (await minhanh.get("/api/v1/posts/post_ai_training")).json().data;
    expect(p.can.moderate).toBe(true);
    const close = await minhanh.post("/api/v1/posts/post_ai_training/moderate", { action: "close_comments", reason: "Chuyển hỏi đáp sang buổi học trực tuyến", expected_version: p.version }, idem());
    expect(close.statusCode).toBe(200);
    const c = await thuha.post("/api/v1/posts/post_ai_training/comments", { body: "Em hỏi thêm" }, idem());
    expect(c.statusCode).toBe(409);
  });
});

describe("Cộng đồng và ghi nhận (M14)", () => {
  it("tham gia theo chính sách: mở vào ngay, cần duyệt chờ quản lý, chỉ mời thì từ chối", async () => {
    const thuha = await t.login("thuha@taki.demo");
    const nam = await t.login("nam@taki.demo");
    const huy = await t.login("huy@taki.demo");
    const baongoc = await t.login("baongoc@taki.demo");
    expect((await thuha.post("/api/v1/communities/cmt_ideas/join", {}, idem())).json().data.my_status).toBe("active");
    const req = await nam.post("/api/v1/communities/cmt_dx/join", {}, idem());
    expect(req.json().data.my_status).toBe("pending");
    const ntf = await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM notifications WHERE member_id = 'mem_huy' AND kind = 'community.join_request'");
    expect(ntf[0].n).toBe(1);
    expect((await nam.post("/api/v1/communities/cmt_dx/members/mem_hieu/approve", {}, idem())).statusCode).toBe(403);
    expect((await huy.post("/api/v1/communities/cmt_dx/members/mem_nam/approve", {}, idem())).statusCode).toBe(200);
    const list = (await nam.get("/api/v1/communities?tab=joined")).json().data.items.map((c: any) => c.id);
    expect(list).toContain("cmt_dx");
    expect((await nam.post("/api/v1/communities", { name: "Nhóm chạy bộ", description: "Cùng chạy bộ mỗi sáng thứ Bảy" }, idem())).statusCode).toBe(403);
    const inv = await baongoc.post("/api/v1/communities", { name: "Ban tổ chức sự kiện", description: "Nhóm điều phối sự kiện nội bộ", join_policy: "invite" }, idem());
    expect(inv.statusCode).toBe(201);
    expect((await nam.post(`/api/v1/communities/${inv.json().data.id}/join`, {}, idem())).statusCode).toBe(403);
    // Quản lý duy nhất không rời được
    expect((await baongoc.post(`/api/v1/communities/${inv.json().data.id}/leave`, {}, idem())).statusCode).toBe(409);
  });

  it("ghi nhận theo giá trị văn hoá của doanh nghiệp, không quy đổi thành điểm KPI", async () => {
    const nam = await t.login("nam@taki.demo");
    const list = (await nam.get("/api/v1/recognitions")).json().data;
    expect(list.featured.to.id).toBe("mem_thuha");
    expect(list.featured.cheers).toBeGreaterThan(10);
    const before = await t.db.tq<{ n: number }>(T, "SELECT (SELECT count(*) FROM kpi_updates) + (SELECT count(*) FROM kpis) + (SELECT count(*) FROM performance_feedback) AS n");
    expect((await nam.post("/api/v1/recognitions", { to_member_id: "mem_khanhlinh", contribution: "Tối ưu chiến dịch quảng cáo tuần 47", culture_value: "Giá trị không có" }, idem())).statusCode).toBe(422);
    expect((await nam.post("/api/v1/recognitions", { to_member_id: "mem_nam", contribution: "Tự khen mình một chút", culture_value: "Chủ động" }, idem())).statusCode).toBe(422);
    const ok = await nam.post("/api/v1/recognitions", { to_member_id: "mem_khanhlinh", contribution: "Tối ưu chiến dịch quảng cáo tuần 47 và chia sẻ cách làm cho cả nhóm", culture_value: "Hợp tác" }, idem());
    expect(ok.statusCode).toBe(201);
    const rec = ok.json().data;
    expect(rec.to.id).toBe("mem_khanhlinh");
    const post = (await (await t.login("khanhlinh@taki.demo")).get(`/api/v1/posts/${rec.post_id}`)).json().data;
    expect(post.kind).toBe("recognition");
    expect(post.recognition.culture_value).toBe("Hợp tác");
    const after = await t.db.tq<{ n: number }>(T, "SELECT (SELECT count(*) FROM kpi_updates) + (SELECT count(*) FROM kpis) + (SELECT count(*) FROM performance_feedback) AS n");
    expect(Number(after[0].n)).toBe(Number(before[0].n));
    const cheer = await (await t.login("thuha@taki.demo")).post(`/api/v1/recognitions/${rec.id}/cheer`, {}, idem());
    expect(cheer.json().data.cheers).toBe(1);
  });
});

describe("Khảo sát", () => {
  it("khảo sát ẩn danh: kết quả sau khi bỏ phiếu, không lộ người bỏ phiếu, không bỏ phiếu hai lần", async () => {
    const nam = await t.login("nam@taki.demo");
    const before = (await nam.get("/api/v1/polls/poll_ai_modules")).json().data;
    expect(before.anonymous).toBe(true);
    expect(before.identity_note).toContain("ẩn danh");
    expect(before.results_visible).toBe(false);
    expect(before.options.every((o: any) => o.votes === null && o.voters === null)).toBe(true);
    const v = await nam.post("/api/v1/polls/poll_ai_modules/vote", { option_ids: ["pop_ai_3"], expected_version: before.version }, idem());
    expect(v.statusCode).toBe(200);
    const after = v.json().data;
    expect(after.results_visible).toBe(true);
    expect(after.total_voters).toBe(7);
    expect(after.options.every((o: any) => o.voters === null)).toBe(true);
    expect(after.my_option_ids).toEqual(["pop_ai_3"]);
    const rows = await t.db.tq<{ member_id: string | null }>(T, "SELECT member_id FROM poll_votes WHERE poll_id = 'poll_ai_modules'");
    expect(rows.every((r) => r.member_id === null)).toBe(true);
    expect(JSON.stringify(after)).not.toContain("mem_nam\"");
    const again = await nam.post("/api/v1/polls/poll_ai_modules/vote", { option_ids: ["pop_ai_1"], expected_version: before.version }, idem());
    expect(again.statusCode).toBe(409);
    // Người đã bỏ phiếu trong dữ liệu minh hoạ cũng không bỏ phiếu lại được
    const dt1 = await t.login("quocbao@taki.demo");
    expect((await dt1.post("/api/v1/polls/poll_ai_modules/vote", { option_ids: ["pop_ai_2"], expected_version: before.version }, idem())).statusCode).toBe(409);
    // Phiên bản thẻ lệch → CARD_STALE
    const lan = await t.login("lananh@taki.demo");
    const stale = await lan.post("/api/v1/polls/poll_ai_modules/vote", { option_ids: ["pop_ai_2"], expected_version: 99 }, idem());
    expect(stale.json().code).toBe("CARD_STALE");
  });

  it("khảo sát định danh trong nhóm: người ngoài nhóm không xem được; tạo khảo sát phát thẻ vào nhóm", async () => {
    const nam = await t.login("nam@taki.demo");
    const lan = await t.login("lananh@taki.demo");
    const p = (await nam.get("/api/v1/polls/poll_team_outing")).json().data;
    expect(p.anonymous).toBe(false);
    expect(p.options[0].voters.length).toBeGreaterThan(0);
    expect((await lan.get("/api/v1/polls/poll_team_outing")).statusCode).toBe(404);
    const created = await nam.post("/api/v1/polls", { question: "Chọn màu chủ đạo key visual Tết", options: ["Đỏ", "Vàng"], anonymous: true, context_type: "conversation", context_id: "cv_marketing" }, idem());
    expect(created.statusCode).toBe(201);
    expect(created.json().data.message_id).toBeTruthy();
    const msg = await t.db.tq<{ card_type: string }>(T, "SELECT card_type FROM messages WHERE id = $1", [created.json().data.message_id]);
    expect(msg[0].card_type).toBe("poll");
    expect((await nam.post("/api/v1/polls", { question: "Thiếu chế độ", options: ["A", "B"], context_type: "conversation", context_id: "cv_marketing" }, idem())).statusCode).toBe(422);
    expect((await lan.post("/api/v1/polls", { question: "Không phải thành viên", options: ["A", "B"], anonymous: false, context_type: "conversation", context_id: "cv_marketing" }, idem())).statusCode).toBe(404);
  });
});

describe("Thông báo bắt buộc (M15, AC08)", () => {
  it("danh sách xác nhận theo phạm vi: người phát hành thấy toàn bộ, trưởng nhóm chỉ người mình quản lý, nhân viên 403", async () => {
    const ngoclinh = await t.login("ngoclinh@taki.demo");
    const nam = await t.login("nam@taki.demo");
    const minhanh = await t.login("minhanh@taki.demo");
    const all = (await ngoclinh.get("/api/v1/announcements/ann_work_rules/status")).json().data;
    expect(all.scope).toBe("all");
    expect(all.total).toBe(45);
    expect(all.acked).toBe(38);
    expect(all.viewed_not_acked).toBe(2);
    const team = (await nam.get("/api/v1/announcements/ann_work_rules/status")).json().data;
    expect(team.scope).toBe("direct_reports");
    const managers = await t.db.tq<{ manager_id: string }>(T, "SELECT manager_id FROM members WHERE id = ANY($1)", [team.members.map((m: any) => m.member.id)]);
    expect(managers.every((m) => m.manager_id === "mem_nam")).toBe(true);
    expect(team.total).toBe(8);
    expect((await minhanh.get("/api/v1/announcements/ann_work_rules/status")).statusCode).toBe(403);
    expect((await minhanh.post("/api/v1/announcements/ann_work_rules/remind", {}, idem())).statusCode).toBe(403);
    // Trưởng nhóm nhắc trong phạm vi; nhắc lần hai trong ngày không gửi lặp
    const r1 = (await nam.post("/api/v1/announcements/ann_work_rules/remind", {}, idem())).json().data;
    expect(r1.reminded).toBe(2);
    const r2 = (await nam.post("/api/v1/announcements/ann_work_rules/remind", {}, idem())).json().data;
    expect(r2.reminded).toBe(0);
  });

  it("xem không phải xác nhận; chỉ xác nhận phiên bản hiện hành; phiên bản mới yêu cầu xác nhận lại không tính xác nhận cũ", async () => {
    const nam = await t.login("nam@taki.demo");
    const ngoclinh = await t.login("ngoclinh@taki.demo");
    const thuha = await t.login("thuha@taki.demo");
    const d = (await nam.get("/api/v1/announcements/ann_work_rules")).json().data;
    expect(d.version_no).toBe(2);
    expect(d.changes).toHaveLength(4);
    expect(d.me.acked).toBe(false);
    expect(d.me.previous_acked_version).toBe(1);
    expect(d.can.ack).toBe(true);
    const views = await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM announcement_views WHERE announcement_id = 'ann_work_rules' AND member_id = 'mem_nam' AND version_no = 2");
    expect(views[0].n).toBe(1);
    const acks = await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM announcement_acks WHERE announcement_id = 'ann_work_rules' AND member_id = 'mem_nam' AND version_no = 2");
    expect(acks[0].n).toBe(0);
    const old = await nam.post("/api/v1/announcements/ann_work_rules/ack", { version_no: 1 }, idem());
    expect(old.statusCode).toBe(409);
    expect(old.json().current_version).toBe(2);
    const ok = await nam.post("/api/v1/announcements/ann_work_rules/ack", { version_no: 2 }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.acked_version).toBe(2);
    expect((await nam.get("/api/v1/announcements/pending")).json().data).toHaveLength(0);
    // Phiên bản 3 yêu cầu xác nhận lại
    const cur = (await ngoclinh.get("/api/v1/announcements/ann_work_rules")).json().data;
    expect((await thuha.post("/api/v1/announcements/ann_work_rules/versions", { body: "Nội dung phiên bản ba", changes: ["Sửa điều 4"], expected_version: cur.version }, idem())).statusCode).toBe(403);
    const v3 = await ngoclinh.post("/api/v1/announcements/ann_work_rules/versions", { body: "Phiên bản 3 điều chỉnh quy định bảo mật thông tin.", changes: ["Bổ sung quy định chia sẻ tệp ra ngoài"], requires_reack: true, expected_version: cur.version }, idem());
    expect(v3.statusCode).toBe(201);
    const n3 = (await nam.get("/api/v1/announcements/ann_work_rules")).json().data;
    expect(n3.version_no).toBe(3);
    expect(n3.me.acked).toBe(false);
    expect(n3.me.previous_acked_version).toBe(2);
    const st3 = (await ngoclinh.get("/api/v1/announcements/ann_work_rules/status")).json().data;
    expect(st3.acked).toBe(0);
    expect(st3.baseline_version).toBe(3);
    expect((await nam.post("/api/v1/announcements/ann_work_rules/ack", { version_no: 2 }, idem())).statusCode).toBe(409);
    expect((await thuha.post("/api/v1/announcements/ann_work_rules/ack", { version_no: 3 }, idem())).statusCode).toBe(200);
    // Phiên bản 4 sửa lỗi chính tả, không yêu cầu xác nhận lại: xác nhận phiên bản 3 vẫn được tính
    const v4 = await ngoclinh.post("/api/v1/announcements/ann_work_rules/versions", { body: "Phiên bản 4 sửa lỗi chính tả.", changes: ["Sửa lỗi chính tả điều 2"], requires_reack: false, expected_version: cur.version + 1 }, idem());
    expect(v4.statusCode).toBe(201);
    const th = (await thuha.get("/api/v1/announcements/ann_work_rules")).json().data;
    expect(th.version_no).toBe(4);
    expect(th.me.acked).toBe(true);
    expect(th.me.acked_version).toBe(3);
    expect((await ngoclinh.get("/api/v1/announcements/ann_work_rules/status")).json().data.acked).toBe(1);
  });

  it("phát hành thông báo mới: chốt người nhận theo đối tượng và phát thẻ vào kênh Toàn công ty", async () => {
    const ngoclinh = await t.login("ngoclinh@taki.demo");
    const nam = await t.login("nam@taki.demo");
    expect((await nam.post("/api/v1/announcements", { title: "Thông báo thử", body: "Nội dung thông báo thử", audience: { type: "company", ids: [] } }, idem())).statusCode).toBe(403);
    const r = await ngoclinh.post("/api/v1/announcements", { title: "Lịch nghỉ Tết Nguyên đán 2027", body: "Công ty thông báo lịch nghỉ Tết Nguyên đán 2027 cho toàn bộ nhân viên.", audience: { type: "department", ids: ["dep_mkt"] }, ack_deadline: "2026-12-05T10:00:00Z", post_card_to_company: true }, idem());
    expect(r.statusCode).toBe(201);
    expect(r.json().data.recipients).toBe(12);
    const id = r.json().data.id;
    const card = await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM messages WHERE conversation_id = 'cv_toan_cong_ty' AND card_type = 'announcement' AND card_object_id = $1", [id]);
    expect(card[0].n).toBe(1);
    expect((await nam.get("/api/v1/announcements/pending")).json().data.map((a: any) => a.id)).toContain(id);
    const kd = await t.login("thanhcong@taki.demo");
    expect((await kd.get(`/api/v1/announcements/${id}`)).statusCode).toBe(404);
  });
});

describe("Thẻ khảo sát và thông báo trong chat", () => {
  async function ctxOf(userId: string) {
    const { buildCtx } = await import("./context");
    const { loadConfig } = await import("./config");
    const config = loadConfig({ APP_MODE: "demo", SESSION_SECRET: "test-secret-0123456789", SIGNED_URL_SECRET: "test-signed-0123456789", VITEST: "1" } as NodeJS.ProcessEnv);
    return buildCtx({ id: "req_g5card" } as any, { db: t.db, clock: t.clock, config }, { id: "ses_g5", user_id: userId, tenant_id: T, mfa_verified_at: null, last_seen_at: null, created_at: t.clock.nowIso() });
  }

  it("thẻ poll có nút từng phương án, ghi rõ hình thức; người ngoài nhóm thấy thẻ không còn quyền", async () => {
    const { resolveCards } = await import("./lib/cards");
    const thuha = await ctxOf("usr_thuha");
    const outsider = await ctxOf("usr_lananh");
    const mine = (await resolveCards(thuha, [{ type: "poll", id: "poll_team_outing", version: 1 }])).get("poll:poll_team_outing") as any;
    expect(mine.fields.find((f: any) => f.label === "Hình thức").value).toBe("Định danh");
    expect(mine.status).toBe("voted");
    expect(mine.options.some((o: any) => o.mine)).toBe(true);
    const khanhlinh = await ctxOf("usr_quynh");
    const fresh = (await resolveCards(khanhlinh, [{ type: "poll", id: "poll_team_outing", version: 1 }])).get("poll:poll_team_outing") as any;
    expect(fresh.actions.filter((a: any) => a.key.startsWith("vote_"))).toHaveLength(3);
    expect((await resolveCards(outsider, [{ type: "poll", id: "poll_team_outing", version: 1 }])).get("poll:poll_team_outing")).toMatchObject({ denied: true });
  });

  it("thẻ thông báo: nút Đã đọc và xác nhận mở trang chi tiết (không suy diễn xác nhận)", async () => {
    const { resolveCards } = await import("./lib/cards");
    const yen = await ctxOf("usr_yen");
    const card = (await resolveCards(yen, [{ type: "announcement", id: "ann_work_rules", version: 2 }])).get("announcement:ann_work_rules") as any;
    const ack = card.actions.find((a: any) => a.key === "ack");
    expect(ack.href).toBe("/announcements/ann_work_rules");
    expect(card.actions.find((a: any) => a.key === "policy").label).toBe("Xem chính sách");
    expect(card.stale).toBe(true);
    const acks = await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM announcement_acks WHERE member_id = 'mem_yen' AND version_no >= 2");
    expect(acks[0].n).toBe(0);
  });
});
