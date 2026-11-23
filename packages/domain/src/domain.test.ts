/** Test lõi nghiệp vụ thuần: tìm kiếm không dấu, nhắc tên, KPI (đặc tả mục 12, AC11), tỷ lệ đúng hạn (AC06), luật công việc (AC05), trạng thái tin (AC01). */
import { describe, expect, it } from "vitest";
import { fold, matches, snippet, parseMentions, plainText, initials } from "./text";
import { scoreMetric, scoreScorecard, validateWeights, onTimeRate, workload } from "./kpi";
import { taskCommandDenied, availableTaskCommands, dueChangeDenied, checklistProgress, type TaskActorView } from "./tasks";
import { messageStatus, withinEditWindow, inQuietHours, mentionAllAllowed } from "./messages";
import { canTransition } from "./state";

describe("Văn bản tiếng Việt", () => {
  it("bỏ dấu và khớp có dấu/không dấu", () => {
    expect(fold("Đề cương ABS")).toBe("de cuong abs");
    expect(matches("Mời mọi người góp ý Đề cương ABS", "de cuong abs")).toBe(true);
    expect(matches("Kế hoạch Tết", "đề cương")).toBe(false);
  });
  it("đoạn trích giữ dấu và tô sáng đúng vị trí", () => {
    const s = snippet("Anh đã rà soát lại Đề cương ABS, có vài góp ý", "de cuong abs");
    const [a, b] = s.highlights[0];
    expect(s.text.slice(a, b)).toBe("Đề cương ABS");
  });
  it("nhắc tên và văn bản thuần", () => {
    const body = "Nhờ @[Minh Anh](mem_minhanh) xem giúp, @all lưu ý";
    expect(parseMentions(body)).toEqual({ member_ids: ["mem_minhanh"], all: true });
    expect(plainText(body)).toBe("Nhờ @Minh Anh xem giúp, @all lưu ý");
    expect(initials("Nguyễn Hoàng Nam")).toBe("HN");
  });
});

describe("KPI (mục 12, AC11)", () => {
  it("ví dụ đặc tả: 60% × 90% + 40% × 80% = 86%", () => {
    const r = scoreScorecard([
      { id: "k1", direction: "milestone", weight: 60, target: null, actual: null, milestones_total: 10, milestones_done: 9 },
      { id: "k2", direction: "higher_better", weight: 40, target: 100000, actual: 80000 }
    ]);
    expect(r.total).toBeCloseTo(0.86, 4);
    expect(r.metrics[0].contribution).toBeCloseTo(0.54, 4);
  });
  it("mục tiêu 0 không chia cho 0; thiếu dữ liệu không coi là 0 hay 100%", () => {
    expect(scoreMetric({ id: "a", direction: "higher_better", weight: 50, target: 0, actual: 5 }).completion).toBeNull();
    expect(scoreMetric({ id: "b", direction: "lower_better", weight: 50, target: 0, actual: 0 }).completion).toBeNull();
    expect(scoreMetric({ id: "c", direction: "lower_better", weight: 50, target: 0, actual: 0, zero_target_rule: "exact_zero_full" }).completion).toBe(1);
    const r = scoreScorecard([{ id: "x", direction: "higher_better", weight: 100, target: 10, actual: null }]);
    expect(r.total).toBeNull();
    expect(r.reason_null).toMatch(/Chưa đủ dữ liệu/);
  });
  it("trần vượt mục tiêu theo cấu hình; mặc định tối đa 100%", () => {
    expect(scoreMetric({ id: "a", direction: "higher_better", weight: 100, target: 10, actual: 15 }).completion).toBe(1);
    expect(scoreMetric({ id: "a", direction: "higher_better", weight: 100, target: 10, actual: 15, cap: 1.2 }).completion).toBe(1.2);
  });
  it("tổng trọng số phải đúng 100", () => {
    expect(validateWeights([60, 40])).toBeNull();
    expect(validateWeights([60, 30])).toMatch(/90/);
  });
  it("tỷ lệ đúng hạn dùng hạn gốc, có mẫu số; việc huỷ không tính (AC06)", () => {
    const p = { from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z" };
    const r = onTimeRate([
      { id: "t1", status: "done", original_due_at: "2026-11-10T10:00:00Z", due_at: "2026-11-20T10:00:00Z", completed_at: "2026-11-15T10:00:00Z", requires_review: true },
      { id: "t2", status: "done", original_due_at: "2026-11-12T10:00:00Z", due_at: "2026-11-12T10:00:00Z", completed_at: "2026-11-11T10:00:00Z", requires_review: true },
      { id: "t3", status: "cancelled", original_due_at: "2026-11-13T10:00:00Z", due_at: null, completed_at: null, requires_review: true },
      { id: "t4", status: "in_progress", original_due_at: "2026-11-14T10:00:00Z", due_at: null, completed_at: null, requires_review: true }
    ], p);
    expect(r.denominator).toBe(2);
    expect(r.rate_original).toBe(0.5);
    expect(r.rate_current).toBe(1);
    expect(r.due_not_done).toEqual(["t4"]);
    expect(r.excluded.map((e) => e.id)).toContain("t3");
  });
  it("tải công việc chỉ quy ra % khi có ước lượng và năng lực", () => {
    expect(workload([{ estimate_hours: 4 }, { estimate_hours: null }], 40).percent).toBeNull();
    expect(workload([{ estimate_hours: 10 }, { estimate_hours: 10 }], 40).percent).toBe(0.5);
  });
});

describe("Công việc (mục 9, AC05)", () => {
  const base: TaskActorView = { status: "review", assignee_id: "mem_a", reviewer_id: "mem_r", created_by: "mem_c", requires_review: true, allow_direct_complete: false, collaborator_ids: [] };
  it("người làm không tự nghiệm thu khi có người duyệt khác", () => {
    expect(taskCommandDenied(base, "approve", { member_id: "mem_a", is_project_manager: false })).toBeTruthy();
    expect(taskCommandDenied(base, "approve", { member_id: "mem_r", is_project_manager: false })).toBeNull();
  });
  it("việc cần nghiệm thu không hoàn tất trực tiếp", () => {
    expect(taskCommandDenied({ ...base, status: "in_progress" }, "complete", { member_id: "mem_a", is_project_manager: false })).toMatch(/nghiệm thu/);
  });
  it("chỉ người được giao nhận/từ chối; lệnh khả dụng theo người xem", () => {
    const t = { ...base, status: "assigned" as const };
    expect(availableTaskCommands(t, { member_id: "mem_a", is_project_manager: false })).toEqual(expect.arrayContaining(["accept", "decline", "start"]));
    expect(availableTaskCommands(t, { member_id: "mem_x", is_project_manager: false })).toEqual([]);
  });
  it("đổi hạn cần lý do; tiến độ checklist", () => {
    expect(dueChangeDenied({ reason: "", new_due_at: "a", current_due_at: "b" })).toBeTruthy();
    expect(dueChangeDenied({ reason: "Đối tác lùi lịch", new_due_at: "a", current_due_at: "b" })).toBeNull();
    expect(checklistProgress([{ done: true }, { done: true }, { done: true }, { done: false }])).toEqual({ done: 3, total: 4, percent: 75 });
  });
  it("máy trạng thái", () => {
    expect(canTransition("task", "review", "in_progress")).toBe(true);
    expect(canTransition("task", "done", "assigned")).toBe(false);
    expect(canTransition("approval_request", "approved", "rejected")).toBe(false);
  });
});

describe("Tin nhắn (mục 5, AC01)", () => {
  it("Đã gửi khác Đã nhận khác Đã đọc", () => {
    const r = [{ member_id: "s", last_delivered_seq: 10, last_read_seq: 10 }, { member_id: "b", last_delivered_seq: 0, last_read_seq: 0 }];
    expect(messageStatus(5, "s", r).status).toBe("sent");
    expect(messageStatus(5, "s", [r[0], { member_id: "b", last_delivered_seq: 5, last_read_seq: 0 }]).status).toBe("delivered");
    expect(messageStatus(5, "s", [r[0], { member_id: "b", last_delivered_seq: 5, last_read_seq: 5 }]).status).toBe("read");
  });
  it("cửa sổ sửa, giờ yên lặng qua nửa đêm, giới hạn @all", () => {
    expect(withinEditWindow("2026-11-24T02:00:00Z", "2026-11-24T02:14:00Z", 15)).toBe(true);
    expect(withinEditWindow("2026-11-24T02:00:00Z", "2026-11-24T02:16:00Z", 15)).toBe(false);
    expect(inQuietHours(23 * 60, "22:00", "07:00")).toBe(true);
    expect(inQuietHours(8 * 60, "22:00", "07:00")).toBe(false);
    expect(mentionAllAllowed(["2026-11-24T02:00:00Z", "2026-11-24T02:10:00Z"], "2026-11-24T02:30:00Z", 2, 60)).toBe(false);
  });
});
