/** Test nhóm G3: công việc, dự án + Kanban, phê duyệt, thẻ task/approval (AC05, AC06, AC12, AC15 phần giao việc). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APPROVAL, TASK } from "@taki/fixtures";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";
import { remindOverdueTasks } from "./routes/modules/g3-tasks";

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

const data = (r: { json(): any }) => r.json().data;

/** Tin nhắn nguồn riêng cho test (không phụ thuộc fixtures của nhóm chat). */
async function seedMessage(id: string, conversationId: string, sender: string, body: string) {
  await t.db.tenantTx("tn_taki", async (q) => {
    const s = (await q.query<{ s: number }>("UPDATE conversations SET last_seq = last_seq + 1 WHERE id = $1 RETURNING last_seq::int AS s", [conversationId])).rows[0].s;
    await q.query("INSERT INTO messages (id, tenant_id, conversation_id, seq, sender_member_id, kind, body, created_at) VALUES ($1,'tn_taki',$2,$3,$4,'text',$5,$6)", [id, conversationId, s, sender, body, t.clock.nowIso()]);
  });
}

async function task(agent: Agent, id: string) {
  const r = await agent.get(`/api/v1/tasks/${id}`);
  expect(r.statusCode).toBe(200);
  return data(r);
}

const future = (days: number, hhmm = "17:00") => {
  const d = new Date(Date.parse(t.clock.nowIso()) + days * 86_400_000).toISOString().slice(0, 10);
  return new Date(`${d}T${hhmm}:00+07:00`).toISOString();
};

describe("Dữ liệu minh hoạ và danh sách", () => {
  it("bảng dự án Tết 2027 đủ cột theo ảnh M18", async () => {
    const b = data(await nam.get("/api/v1/projects/prj_tet2027/board"));
    const counts = Object.fromEntries(b.columns.map((c: any) => [c.key, c.count]));
    expect(counts).toMatchObject({ assigned: 4, in_progress: 3, blocked: 2, review: 2, done: 6 });
    const blocked = b.columns.find((c: any) => c.key === "blocked").items;
    expect(blocked.map((i: any) => i.id)).toContain(TASK.mediaBudget);
    expect(blocked.every((i: any) => i.blocked_reason)).toBe(true);
    const p = data(await nam.get("/api/v1/projects/prj_tet2027"));
    expect(p.progress).toBeGreaterThan(0);
    expect(p.starred).toBe(true);
  });

  it("M17: việc của Minh Anh nhóm theo Hôm nay / Sắp tới / Quá hạn, có số đếm tab", async () => {
    const d = data(await minhanh.get("/api/v1/tasks?view=mine"));
    const g = Object.fromEntries(d.groups.map((x: any) => [x.key, x.items.map((i: any) => i.id)]));
    expect(g.today).toEqual(expect.arrayContaining([TASK.absOutline, TASK.slidePrep]));
    expect(g.upcoming).toContain(TASK.briefReview);
    expect(g.overdue).toContain(TASK.landingUpdate);
    expect(d.counts.assigned_by_me).toBe(4);
    expect(d.counts.all).toBeGreaterThan(d.counts.mine);
    const abs = d.groups.find((x: any) => x.key === "today").items.find((i: any) => i.id === TASK.absOutline);
    expect(abs.due_label.text).toBe("Hôm nay 11:00");
    expect(abs.checklist_progress).toMatchObject({ done: 3, total: 4, percent: 75 });
  });

  it("M19: chi tiết có lịch sử, minh chứng, tiêu chí; tin nguồn chỉ hiện khi đọc được hội thoại nguồn", async () => {
    const d = await task(minhanh, TASK.absOutline);
    expect(d.acceptance_criteria).toHaveLength(3);
    expect(d.evidence[0].file?.name).toBe("De_cuong_ABS_v1.2.pdf");
    expect(d.events.length).toBeGreaterThan(3);
    expect(d.commands.map((c: any) => c.key)).toContain("submit_review");
    // Thu Hà xem được việc (thành viên dự án ABS) nhưng không đọc chat riêng Nam - Minh Anh
    const th = await task(thuha, TASK.absOutline);
    expect(th.source).toEqual({ visible: false, label: "Tin nguồn: bạn không có quyền xem" });
  });
});

describe("Tạo việc từ chat (AC05)", () => {
  it("cùng Idempotency-Key từ một tin nguồn chỉ tạo một việc; thẻ trong hội thoại và Kanban cùng đọc bản ghi", async () => {
    await seedMessage("msg_g3_t1", "cv_dm_nam_minhanh", "mem_nam", "Minh Anh hoàn thiện giúp anh kịch bản đào tạo ABS nhé");
    const body = { title: "Hoàn thiện kịch bản đào tạo ABS", project_id: "prj_abs", assignee_member_id: "mem_minhanh", due_at: future(3), acceptance_criteria: ["Kịch bản đủ 3 buổi"], source_message_id: "msg_g3_t1", post_to_conversation_id: "cv_dm_nam_minhanh" };
    const key = idem("ac05");
    const a = await nam.post("/api/v1/tasks", body, key);
    expect(a.statusCode).toBe(201);
    const b = await nam.post("/api/v1/tasks", body, key);
    expect(data(b).id).toBe(data(a).id);
    const rows = await t.db.tq<{ id: string }>("tn_taki", "SELECT id FROM tasks WHERE source_message_id = 'msg_g3_t1'");
    expect(rows).toHaveLength(1);
    expect(data(a).code).toMatch(/^ABS-\d+$/);
    // Thẻ phát vào hội thoại trỏ tới đúng bản ghi
    const cards = await t.db.tq<{ card_object_id: string; card_version: number }>("tn_taki", "SELECT card_object_id, card_version FROM messages WHERE conversation_id = 'cv_dm_nam_minhanh' AND card_type = 'task' AND card_object_id = $1", [data(a).id]);
    expect(cards).toHaveLength(1);
    // Nhận việc từ nút trên thẻ → Kanban và thẻ cùng thấy trạng thái mới
    const card = data(await minhanh.get(`/api/v1/tasks/${data(a).id}/card`));
    const accept = card.actions.find((x: any) => x.key === "accept");
    expect(accept).toBeTruthy();
    const r = await minhanh.post(accept.endpoint, { ...(accept.body ?? {}), expected_version: card.version }, idem());
    expect(r.statusCode).toBe(200);
    const board = data(await nam.get("/api/v1/projects/prj_abs/board"));
    const onBoard = board.columns.flatMap((c: any) => c.items).find((i: any) => i.id === data(a).id);
    const card2 = data(await minhanh.get(`/api/v1/tasks/${data(a).id}/card`));
    expect(onBoard.status).toBe("accepted");
    expect(card2.status).toBe("accepted");
    expect(onBoard.version).toBe(card2.version);
    // Thẻ cũ bấm lại với phiên bản cũ bị từ chối
    const stale = await minhanh.post(`/api/v1/tasks/${data(a).id}/commands/start`, { expected_version: card.version }, idem());
    expect(stale.statusCode).toBe(409);
  });

  it("gửi đồng thời cùng khoá chỉ sinh một việc", async () => {
    await seedMessage("msg_g3_t2", "cv_dm_nam_minhanh", "mem_nam", "Em lên lịch họp ABS tuần sau giúp anh");
    const body = { title: "Lên lịch họp ABS tuần sau", project_id: "prj_abs", assignee_member_id: "mem_minhanh", due_at: future(2), acceptance_criteria: ["Lịch họp đã gửi"], source_message_id: "msg_g3_t2" };
    const key = idem("ac05c");
    const rs = await Promise.all([nam.post("/api/v1/tasks", body, key), nam.post("/api/v1/tasks", body, key)]);
    expect(rs.some((r) => r.statusCode === 201)).toBe(true);
    const rows = await t.db.tq("tn_taki", "SELECT id FROM tasks WHERE source_message_id = 'msg_g3_t2'");
    expect(rows).toHaveLength(1);
  });

  it("người tạo phải đọc được tin nguồn", async () => {
    await seedMessage("msg_g3_t3", "cv_dm_nam_minhanh", "mem_nam", "Tin riêng");
    const r = await thuha.post("/api/v1/tasks", { title: "Việc từ tin không đọc được", assignee_member_id: "mem_thuha", due_at: future(2), acceptance_criteria: ["x"], source_message_id: "msg_g3_t3" }, idem());
    expect(r.statusCode).toBe(404);
  });

  it("thiếu trường bắt buộc khi giao bị từ chối; người làm đã nghỉ việc → MEMBER_INACTIVE", async () => {
    const miss = await nam.post("/api/v1/tasks", { title: "Thiếu tiêu chí", assignee_member_id: "mem_minhanh", due_at: future(2) }, idem());
    expect(miss.statusCode).toBe(422);
    expect(miss.json().field_errors.acceptance_criteria).toBeTruthy();
    const r = await nam.post("/api/v1/tasks", { title: "Giao cho người đã nghỉ", assignee_member_id: "mem_cuong", due_at: future(2), acceptance_criteria: ["x"] }, idem());
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe("MEMBER_INACTIVE");
  });
});

describe("Luật chuyển trạng thái", () => {
  it("việc cần nghiệm thu không Hoàn thành trực tiếp; người làm không tự nghiệm thu khi có người duyệt khác", async () => {
    let d = await task(minhanh, TASK.absOutline);
    const direct = await minhanh.post(`/api/v1/tasks/${TASK.absOutline}/commands/complete`, { expected_version: d.version }, idem());
    expect(direct.statusCode).toBe(409);
    const sub = await minhanh.post(`/api/v1/tasks/${TASK.absOutline}/commands/submit_review`, { expected_version: d.version }, idem());
    expect(sub.statusCode).toBe(200);
    expect(data(sub).status).toBe("review");
    d = await task(minhanh, TASK.absOutline);
    const self = await minhanh.post(`/api/v1/tasks/${TASK.absOutline}/commands/approve`, { expected_version: d.version }, idem());
    expect(self.statusCode).toBe(403);
    expect(self.json().code).toBe("SEGREGATION_VIOLATION");
    const ok = await nam.post(`/api/v1/tasks/${TASK.absOutline}/commands/approve`, { expected_version: d.version }, idem());
    expect(ok.statusCode).toBe(200);
    expect(data(ok).status).toBe("done");
    const ev = await t.db.tq("tn_taki", "SELECT id FROM outbox_events WHERE type = 'task.completed' AND aggregate_id = $1", [TASK.absOutline]);
    expect(ev.length).toBe(1);
  });

  it("dự án không cho hoàn tất trực tiếp thì việc luôn cần nghiệm thu; giao việc với người duyệt là chính người làm bị chặn", async () => {
    const r = await nam.post("/api/v1/tasks", { title: "Việc đơn giản trong ABS", project_id: "prj_abs", assignee_member_id: "mem_thuha", due_at: future(4), acceptance_criteria: ["x"], requires_review: false }, idem());
    expect(r.statusCode).toBe(201);
    expect(data(r).requires_review).toBe(true);
    const seg = await nam.post("/api/v1/tasks", { title: "Tự duyệt", assignee_member_id: "mem_thuha", reviewer_member_id: "mem_thuha", due_at: future(4), acceptance_criteria: ["x"] }, idem());
    expect(seg.statusCode).toBe(403);
    expect(seg.json().code).toBe("SEGREGATION_VIOLATION");
  });

  it("chuyển trạng thái sai bị chặn; người ngoài vai trò không nhận việc thay", async () => {
    const d = await task(minhanh, TASK.briefReview);
    const wrong = await minhanh.post(`/api/v1/tasks/${TASK.briefReview}/commands/submit_review`, { expected_version: d.version }, idem());
    expect(wrong.statusCode).toBe(409);
    const other = await nam.post(`/api/v1/tasks/${TASK.briefReview}/commands/accept`, { expected_version: d.version }, idem());
    expect(other.statusCode).toBe(403);
    const noReason = await minhanh.post(`/api/v1/tasks/${TASK.briefReview}/commands/decline`, { expected_version: d.version }, idem());
    expect(noReason.statusCode).toBe(422);
  });

  it("nháp chỉ người tạo thấy; giao từ nháp cần đủ hạn và tiêu chí", async () => {
    const draft = await nam.post("/api/v1/tasks", { title: "Ý tưởng chiến dịch hè 2027", project_id: "prj_mkt_q4", status: "draft" }, idem());
    expect(draft.statusCode).toBe(201);
    const id = data(draft).id;
    expect(data(draft).status).toBe("draft");
    expect((await minhanh.get(`/api/v1/tasks/${id}`)).statusCode).toBe(404);
    const early = await nam.post(`/api/v1/tasks/${id}/commands/assign`, { expected_version: 1, assignee_member_id: "mem_thuha" }, idem());
    expect(early.statusCode).toBe(422);
    const p = await nam.patch(`/api/v1/tasks/${id}`, { expected_version: 1, due_at: future(10), acceptance_criteria: ["Có 3 ý tưởng kèm ngân sách"] }, idem());
    expect(p.statusCode).toBe(200);
    const ok = await nam.post(`/api/v1/tasks/${id}/commands/assign`, { expected_version: data(p).version, assignee_member_id: "mem_thuha" }, idem());
    expect(ok.statusCode).toBe(200);
    expect(data(ok).status).toBe("assigned");
    expect(data(ok).assignee.id).toBe("mem_thuha");
  });

  it("báo bị chặn phải nêu nguyên nhân, người cần hỗ trợ và ngày dự kiến gỡ", async () => {
    const d = await task(minhanh, TASK.landingUpdate);
    const bad = await minhanh.post(`/api/v1/tasks/${TASK.landingUpdate}/commands/block`, { expected_version: d.version, blocked: { reason: "Chờ giá mới", helper_member_id: "mem_nam", eta: "" } }, idem());
    expect(bad.statusCode).toBe(422);
    const ok = await minhanh.post(`/api/v1/tasks/${TASK.landingUpdate}/commands/block`, { expected_version: d.version, blocked: { reason: "Chờ phòng Kinh doanh chốt giá khoá mới", helper_member_id: "mem_quocanh", eta: "2026-11-26" } }, idem());
    expect(ok.statusCode).toBe(200);
    expect(data(ok).blocked_helper.id).toBe("mem_quocanh");
  });

  it("từ chối nhận việc kèm lý do và báo người giao", async () => {
    const d = await task(minhanh, TASK.briefReview);
    const r = await minhanh.post(`/api/v1/tasks/${TASK.briefReview}/commands/decline`, { expected_version: d.version, reason: "Em đang dồn việc đề cương, nhờ anh chuyển bạn khác" }, idem());
    expect(r.statusCode).toBe(200);
    expect(data(r).status).toBe("declined");
    const n = await t.db.tq("tn_taki", "SELECT id FROM notifications WHERE member_id = 'mem_nam' AND kind = 'task.declined' AND object_id = $1", [TASK.briefReview]);
    expect(n.length).toBe(1);
  });
});

describe("Đổi hạn (AC06)", () => {
  it("bắt buộc lý do, giữ hạn gốc, ghi người đổi", async () => {
    const id = "task_ct_120";
    const d = await task(nam, id);
    const orig = d.original_due_at;
    const noReason = await nam.post(`/api/v1/tasks/${id}/due`, { due_at: future(5), expected_version: d.version }, idem());
    expect(noReason.statusCode).toBe(422);
    const notManager = await thuha.post(`/api/v1/tasks/${id}/due`, { due_at: future(5), reason: "Em cần thêm thời gian", expected_version: d.version }, idem());
    expect(notManager.statusCode).toBe(403);
    const r1 = await nam.post(`/api/v1/tasks/${id}/due`, { due_at: future(5), reason: "Đối tác đổi lịch duyệt kịch bản", expected_version: d.version }, idem());
    expect(r1.statusCode).toBe(200);
    t.clock.advance(1);
    const r2 = await nam.post(`/api/v1/tasks/${id}/due`, { due_at: future(7), reason: "Bổ sung phân cảnh theo góp ý khách", expected_version: data(r1).version }, idem());
    expect(r2.statusCode).toBe(200);
    const after = await task(nam, id);
    expect(after.original_due_at).toBe(orig);
    expect(after.due_changed).toBe(true);
    expect(after.due_changes).toHaveLength(2);
    expect(after.due_changes[0]).toMatchObject({ reason: "Bổ sung phân cảnh theo góp ý khách" });
    expect(after.due_changes[0].changed_by.id).toBe("mem_nam");
  });
});

describe("Kanban kéo thả", () => {
  it("kéo thả không vượt luật trạng thái và quyền", async () => {
    const board = data(await nam.get("/api/v1/projects/prj_tet2027/board"));
    const find = (id: string) => board.columns.flatMap((c: any) => c.items).find((i: any) => i.id === id);
    const ct131 = find("task_ct_131");
    const jump = await nam.post("/api/v1/projects/prj_tet2027/board/move", { task_id: "task_ct_131", to_status: "done", expected_version: ct131.version }, idem());
    expect(jump.statusCode).toBe(409);
    const ct124 = find("task_ct_124");
    const direct = await nam.post("/api/v1/projects/prj_tet2027/board/move", { task_id: "task_ct_124", to_status: "done", expected_version: ct124.version }, idem());
    expect(direct.statusCode).toBe(409);
    const ct116 = find("task_ct_116");
    const notReviewer = await thuha.post("/api/v1/projects/prj_tet2027/board/move", { task_id: "task_ct_116", to_status: "done", expected_version: ct116.version }, idem());
    expect(notReviewer.statusCode).toBe(403);
    expect(ct116.moves.map((m: any) => m.to).sort()).toEqual(["done", "in_progress"]);
    const thBoard = data(await thuha.get("/api/v1/projects/prj_tet2027/board"));
    expect(thBoard.columns.flatMap((c: any) => c.items).find((i: any) => i.id === "task_ct_116").moves).toEqual([]);
    const ok = await nam.post("/api/v1/projects/prj_tet2027/board/move", { task_id: "task_ct_116", to_status: "done", expected_version: data(await nam.get("/api/v1/tasks/task_ct_116")).version }, idem());
    expect(ok.statusCode).toBe(200);
    expect(data(ok).command).toBe("approve");
  });
});

describe("Phê duyệt", () => {
  it("AC12: hai người duyệt đồng thời chỉ một quyết định được ghi nhận", async () => {
    const trung = await t.login("trung@taki.demo");
    const d = data(await nam.get(`/api/v1/approvals/${APPROVAL.budgetQ4}`));
    const [a, b] = await Promise.all([
      nam.post(`/api/v1/approvals/${APPROVAL.budgetQ4}/decide`, { decision: "approved", expected_version: d.version }, idem()),
      trung.post(`/api/v1/approvals/${APPROVAL.budgetQ4}/decide`, { decision: "rejected", reason: "Chưa đủ số liệu kênh", expected_version: d.version }, idem())
    ]);
    const codes = [a.statusCode, b.statusCode].sort();
    expect(codes).toEqual([200, 409]);
    const loser = a.statusCode === 409 ? a : b;
    expect(["ALREADY_DECIDED", "APPROVAL_STALE"]).toContain(loser.json().code);
    const winner = a.statusCode === 200 ? data(a) : data(b);
    const dec = await t.db.tq("tn_taki", "SELECT id FROM approval_decisions WHERE request_id = $1", [APPROVAL.budgetQ4]);
    expect(dec).toHaveLength(1);
    const after = data(await trung.get(`/api/v1/approvals/${APPROVAL.budgetQ4}`));
    expect(after.state).toBe(winner.state);
    // Thao tác sau nữa thấy trạng thái đã xử lý
    const late = await nam.post(`/api/v1/approvals/${APPROVAL.budgetQ4}/decide`, { decision: "approved", expected_version: after.version }, idem());
    expect(late.statusCode).toBe(409);
    expect(late.json().code).toBe("ALREADY_DECIDED");
    expect(late.json().safe_context.state).toBe(after.state);
  });

  it("phiên bản cũ bị từ chối APPROVAL_STALE sau khi người gửi nộp bản mới", async () => {
    const before = data(await nam.get(`/api/v1/approvals/${APPROVAL.training}`));
    expect(before.state).toBe("changes_requested");
    const nv = await minhanh.post(`/api/v1/approvals/${APPROVAL.training}/versions`, { change_note: "Bổ sung lịch học 3 buổi và chi phí dự kiến", expected_version: before.version }, idem());
    expect(nv.statusCode).toBe(200);
    expect(data(nv).current_version_label).toBe("v2.0");
    const stale = await nam.post(`/api/v1/approvals/${APPROVAL.training}/decide`, { decision: "approved", expected_version: before.version }, idem());
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe("APPROVAL_STALE");
    const detail = data(await nam.get(`/api/v1/approvals/${APPROVAL.training}`));
    expect(detail.versions.map((v: any) => v.label)).toEqual(["v2.0", "v1.0"]);
    const ok = await nam.post(`/api/v1/approvals/${APPROVAL.training}/decide`, { decision: "approved", expected_version: detail.version }, idem());
    expect(ok.statusCode).toBe(200);
  });

  it("người gửi không tự duyệt; yêu cầu sửa bắt buộc lý do", async () => {
    const d = data(await thuha.get(`/api/v1/approvals/${APPROVAL.equipment}`));
    const self = await thuha.post(`/api/v1/approvals/${APPROVAL.equipment}/decide`, { decision: "approved", expected_version: d.version }, idem());
    expect(self.statusCode).toBe(403);
    expect(self.json().code).toBe("SEGREGATION_VIOLATION");
    const noReason = await nam.post(`/api/v1/approvals/${APPROVAL.equipment}/decide`, { decision: "changes_requested", expected_version: d.version }, idem());
    expect(noReason.statusCode).toBe(422);
    const selfApprover = await thuha.post("/api/v1/approvals", { kind: "other", title: "Tự duyệt cho mình", description: "Mô tả đủ mười ký tự", approver_member_ids: ["mem_thuha"] }, idem());
    expect(selfApprover.statusCode).toBe(403);
  });

  it("tạo yêu cầu mới phát thẻ approval vào hội thoại; danh sách theo hộp", async () => {
    const r = await minhanh.post("/api/v1/approvals", { kind: "content", title: "Duyệt nội dung landing Tết", description: "Nhờ anh duyệt nội dung landing page Tết trước khi đăng.", approver_member_ids: ["mem_nam"], source_conversation_id: "cv_marketing" }, idem());
    expect(r.statusCode).toBe(201);
    expect(data(r).card_message_id).toBeTruthy();
    const box = data(await nam.get("/api/v1/approvals?box=to_me"));
    expect(box.items.map((i: any) => i.id)).toContain(data(r).id);
    const card = data(await nam.get(`/api/v1/approvals/${data(r).id}/card`));
    expect(card.actions.map((a: any) => a.label)).toEqual(["Xem hồ sơ", "Duyệt", "Yêu cầu sửa", "Từ chối"]);
    expect(card.actions.find((a: any) => a.key === "reject").requires_reason).toBe(true);
  });
});

describe("Quyền xem", () => {
  it("khách chỉ thấy việc của mình", async () => {
    const khoa = await t.login("khoa@partner.demo", { tenantId: "tn_taki" });
    const d = data(await khoa.get("/api/v1/tasks?view=team&status=all"));
    const ids = d.groups.flatMap((g: any) => g.items.map((i: any) => i.id));
    expect(ids).toEqual(expect.arrayContaining(["task_ct_121", "task_ct_133"]));
    for (const g of d.groups) for (const i of g.items) expect(i.assignee?.id === "mem_khoa" || i.collaborators.some((c: any) => c.id === "mem_khoa")).toBe(true);
    expect((await khoa.get(`/api/v1/tasks/${TASK.tetRollout}`)).statusCode).toBe(404);
    expect((await khoa.get("/api/v1/projects/prj_tet2027/board")).statusCode).toBe(404);
    expect(data(await khoa.get("/api/v1/projects")).items).toHaveLength(0);
  });

  it("resolver thẻ trả null (404) cho người ngoài, thẻ có nút theo vai trò cho người trong cuộc", async () => {
    const outsider = await t.login("thanhcong@taki.demo");
    expect((await outsider.get(`/api/v1/tasks/${TASK.tetRollout}/card`)).statusCode).toBe(404);
    expect((await outsider.get(`/api/v1/approvals/${APPROVAL.tetPlan}/card`)).statusCode).toBe(404);
    expect((await outsider.get(`/api/v1/tasks/${TASK.tetRollout}`)).statusCode).toBe(404);
    const card = data(await minhanh.get(`/api/v1/tasks/${TASK.tetRollout}/card`));
    expect(card.code).toMatch(/^MK-/);
    expect(card.actions.map((a: any) => a.label)).toEqual(expect.arrayContaining(["Cập nhật", "Gửi nghiệm thu", "Mở chi tiết"]));
    const namCard = data(await nam.get(`/api/v1/tasks/${TASK.tetRollout}/card`));
    expect(namCard.actions.map((a: any) => a.label)).not.toContain("Gửi nghiệm thu");
  });
});

describe("Tiến độ, checklist, minh chứng, nhắc việc", () => {
  it("cập nhật tiến độ có ghi chú, tick checklist, thêm minh chứng liên kết", async () => {
    let d = await task(minhanh, TASK.tetRollout);
    const p = await minhanh.post(`/api/v1/tasks/${TASK.tetRollout}/progress`, { progress: 65, note: "Đã xong landing page", expected_version: d.version }, idem());
    expect(p.statusCode).toBe(200);
    expect(data(p).progress).toBe(65);
    d = await task(minhanh, TASK.tetRollout);
    const item = d.checklist.find((c: any) => !c.done);
    const ck = await minhanh.post(`/api/v1/tasks/${TASK.tetRollout}/checklist`, { action: "toggle", item_id: item.id, done: true, expected_version: d.version }, idem());
    expect(ck.statusCode).toBe(200);
    expect(data(ck).checklist_progress.done).toBe(4);
    const ev = await minhanh.post(`/api/v1/tasks/${TASK.tetRollout}/evidence`, { kind: "link", url: "https://taki.demo/landing-tet" }, idem());
    expect(ev.statusCode).toBe(201);
    const bad = await minhanh.post(`/api/v1/tasks/${TASK.tetRollout}/evidence`, { kind: "link", url: "javascript:alert(1)" }, idem());
    expect(bad.statusCode).toBe(422);
    const notMine = await thuha.post(`/api/v1/tasks/${TASK.tetRollout}/progress`, { progress: 10, expected_version: data(ck).version }, idem());
    expect(notMine.statusCode).toBe(403);
  });

  it("nhắc việc quá hạn tối đa một lần mỗi ngày mỗi việc", async () => {
    const count = async () => (await t.db.tq<{ n: number }>("tn_taki", "SELECT count(*)::int AS n FROM notifications WHERE kind = 'task.overdue' AND object_id = 'task_mk_36'"))[0].n;
    await remindOverdueTasks(t.deps);
    await remindOverdueTasks(t.deps);
    expect(await count()).toBe(1);
    t.clock.advance(24 * 60);
    await remindOverdueTasks(t.deps);
    expect(await count()).toBe(2);
  });
});
