/**
 * Tiện ích dùng chung của nhóm G6 (hiệu suất). Đặc tả mục 12: hiệu suất dựa trên mục tiêu thoả thuận, việc đã nghiệm thu và bằng chứng;
 * KHÔNG suy luận từ số tin nhắn, trạng thái online, camera hay cảm xúc. Thiếu dữ liệu là null + lý do, không coi là 0 hay 100%.
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { addDays, localToUtc, newId, scoreScorecard, type MetricInput, type ScorecardResult } from "@taki/domain";
import type { Ctx } from "../../context";
import { dateStr, iso, numOrNull } from "../../http";
import { fileReadable, type FileRow } from "../../lib/access";

export const NO_SURVEILLANCE_NOTE = "Hiệu suất chỉ dựa trên mục tiêu đã thống nhất, công việc đã nghiệm thu và bằng chứng. Không dùng số tin nhắn, giờ online, camera hay cảm xúc trong chat.";
export const NO_AUTO_HR_NOTE = "Kết quả là thông tin tham khảo cho trao đổi giữa nhân viên và quản lý; không tự động dùng để tăng giảm lương hay kỷ luật.";

export const DIRECTION_LABEL: Record<string, string> = { higher_better: "Càng cao càng tốt", lower_better: "Càng thấp càng tốt", binary: "Đạt / chưa đạt", milestone: "Mốc tiến độ" };
export const SOURCE_LABEL: Record<string, string> = { manual: "Nhân viên cập nhật, quản lý xác minh", tasks: "Công việc đã nghiệm thu", integration: "Tích hợp hệ thống nguồn", survey: "Khảo sát" };
export const CYCLE_LABEL: Record<string, string> = { weekly: "Hằng tuần", monthly: "Hằng tháng", quarterly: "Hằng quý" };
export const GOAL_STATUS_LABEL: Record<string, string> = { draft: "Nháp, chưa khoá", locked: "Đã khoá đầu kỳ", closed: "Đã đóng kỳ", cancelled: "Đã huỷ" };
export const UPDATE_STATUS_LABEL: Record<string, string> = { submitted: "Chờ quản lý xác minh", verified: "Đã xác minh", disputed: "Quản lý phản hồi sai lệch" };
export const STAGE_LABEL: Record<string, string> = { self_review: "Tự đánh giá", manager_review: "Quản lý đánh giá", discussion: "Trao đổi", confirmation: "Xác nhận", closed: "Đã chốt", appeal: "Đang xem xét lại" };
export const STAGE_ORDER = ["self_review", "manager_review", "discussion", "confirmation", "closed"] as const;

export interface PeriodRow { id: string; code: string; label: string; start_date: string; end_date: string; status: string }

/** Khách không có dữ liệu hiệu suất: trả 404 để không lộ tồn tại. */
export function denyGuest(ctx: Ctx) {
  if (ctx.isGuest) throw new DomainError("NOT_FOUND");
}

export async function listPeriods(ctx: Ctx): Promise<PeriodRow[]> {
  const rows = await ctx.q<PeriodRow>("SELECT id, code, label, start_date, end_date, status FROM goal_periods ORDER BY start_date");
  return rows.map((r) => ({ ...r, start_date: dateStr(r.start_date)!, end_date: dateStr(r.end_date)! }));
}

/** Kỳ theo mã (YYYY-MM); thiếu mã thì kỳ chứa ngày hôm nay (hoặc kỳ gần nhất). */
export function pickPeriod(list: PeriodRow[], code: string | null | undefined, today: string): PeriodRow {
  if (code) {
    const p = list.find((x) => x.code === code || x.id === code);
    if (!p) throw new DomainError("NOT_FOUND", "Không có kỳ này");
    return p;
  }
  const cur = list.find((p) => p.start_date <= today && today <= p.end_date) ?? [...list].reverse().find((p) => p.start_date <= today) ?? list[0];
  if (!cur) throw new DomainError("NOT_FOUND", "Chưa có kỳ mục tiêu");
  return cur;
}

export function previousPeriod(list: PeriodRow[], p: PeriodRow): PeriodRow | null {
  const before = list.filter((x) => x.end_date < p.start_date);
  return before.length ? before[before.length - 1] : null;
}

/** Khoảng thời gian của kỳ theo múi giờ doanh nghiệp: [from, to) dạng ISO UTC. */
export function periodWindow(p: PeriodRow, timeZone: string): { from: string; to: string } {
  return { from: new Date(localToUtc(p.start_date, "00:00", timeZone)).toISOString(), to: new Date(localToUtc(addDays(p.end_date, 1), "00:00", timeZone)).toISOString() };
}

/** Quan hệ người xem với một thành viên: chính mình hoặc quản lý trực tiếp. review.read_all KHÔNG áp ở màn mục tiêu. */
export async function relationTo(ctx: Ctx, memberId: string): Promise<"self" | "manager" | null> {
  if (memberId === ctx.member.id) return "self";
  const r = (await ctx.q<{ manager_id: string | null; status: string; kind: string }>("SELECT manager_id, status, kind FROM members WHERE id = $1", [memberId]))[0];
  if (r && r.manager_id === ctx.member.id && r.kind === "employee") return "manager";
  return null;
}

export interface KpiRow {
  id: string; goal_id: string; title: string; description: string | null; direction: MetricInput["direction"]; weight: string | number; unit: string | null;
  target: unknown; baseline: unknown; actual: unknown; milestones_total: number | null; milestones_done: number | null; data_source: string; update_cycle: string;
  rule_text: string | null; cap: unknown; zero_target_rule: string | null; position: number; evidence_file_ids: string[]; evidence_links: { label: string; url: string }[] | null;
  updated_by: string | null; updated_at: unknown; version: number;
}

export interface GoalRow {
  id: string; period_id: string; owner_member_id: string; manager_member_id: string | null; title: string; description: string | null; status: string;
  overachieve_cap: unknown; locked_at: unknown; locked_by: string | null; created_at: unknown; updated_at: unknown; version: number;
}

export const KPI_COLS = "id, goal_id, title, description, direction, weight, unit, target, baseline, actual, milestones_total, milestones_done, data_source, update_cycle, rule_text, cap, zero_target_rule, position, evidence_file_ids, evidence_links, updated_by, updated_at, version";
export const GOAL_COLS = "id, period_id, owner_member_id, manager_member_id, title, description, status, overachieve_cap, locked_at, locked_by, created_at, updated_at, version";

export function metricOf(k: KpiRow, goalCap: unknown = null): MetricInput {
  return {
    id: k.id,
    direction: k.direction,
    weight: Number(k.weight),
    target: numOrNull(k.target),
    actual: numOrNull(k.actual),
    baseline: numOrNull(k.baseline),
    milestones_total: k.milestones_total ?? null,
    milestones_done: k.milestones_done ?? null,
    cap: numOrNull(k.cap) ?? numOrNull(goalCap),
    zero_target_rule: k.zero_target_rule === "exact_zero_full" ? "exact_zero_full" : null
  };
}

/** Điểm tổng của một mục tiêu theo domain/kpi.ts. */
export function scoreGoal(g: GoalRow, kpis: KpiRow[]): ScorecardResult {
  return scoreScorecard(kpis.filter((k) => k.goal_id === g.id).sort((a, b) => a.position - b.position).map((k) => metricOf(k, g.overachieve_cap)));
}

/** Kết quả tổng của một thành viên trong kỳ (mục tiêu chính đầu tiên chưa huỷ). null + lý do khi chưa đủ dữ liệu. */
export async function memberPeriodScore(ctx: Ctx, memberId: string, periodId: string): Promise<{ goal_id: string | null; total: number | null; reason_null: string | null }> {
  const g = (await ctx.q<GoalRow>(`SELECT ${GOAL_COLS} FROM goals WHERE owner_member_id = $1 AND period_id = $2 AND status <> 'cancelled' ORDER BY created_at LIMIT 1`, [memberId, periodId]))[0];
  if (!g) return { goal_id: null, total: null, reason_null: "Chưa có mục tiêu trong kỳ" };
  const kpis = await ctx.q<KpiRow>(`SELECT ${KPI_COLS} FROM kpis WHERE goal_id = $1`, [g.id]);
  const s = scoreGoal(g, kpis);
  return { goal_id: g.id, total: s.total, reason_null: s.reason_null };
}

/** Mức đánh giá theo ngưỡng cấu hình của doanh nghiệp (tham khảo, không tự động dùng cho lương/kỷ luật). */
export function bandOf(ctx: Ctx, total: number | null, reason: string | null): { tone: "success" | "info" | "warning" | "neutral"; title: string; text: string } {
  if (total === null) return { tone: "warning", title: "Chưa đủ dữ liệu", text: `${reason ?? "Thiếu số liệu"}. Điểm tổng để trống, không mặc định là 0% hay 100%.` };
  const bands = ctx.setting("performance_bands" as any, [
    { min: 1, label: "Hoàn thành mục tiêu", tone: "success", text: "Đã đạt toàn bộ mục tiêu kỳ này." },
    { min: 0.8, label: "Đạt kỳ vọng", tone: "success", text: "Tiến độ mục tiêu ở mức tốt. Tiếp tục duy trì để hoàn thành 100% trong kỳ tới." },
    { min: 0.6, label: "Cần cải thiện", tone: "warning", text: "Một số KPI chưa đạt; nên trao đổi với quản lý về hỗ trợ cần thiết." },
    { min: 0, label: "Chưa đạt kỳ vọng", tone: "warning", text: "Kết quả thấp hơn kỳ vọng; cần kế hoạch hỗ trợ cụ thể với quản lý." }
  ]) as { min: number; label: string; tone: "success" | "info" | "warning" | "neutral"; text: string }[];
  const b = [...bands].sort((a, z) => z.min - a.min).find((x) => total >= x.min) ?? bands[bands.length - 1];
  return { tone: b.tone, title: b.label, text: b.text };
}

/**
 * Bằng chứng: tệp phải đọc được và không bị chặn/thu hồi. Tệp đã thuộc đúng ngữ cảnh (goal/review) giữ nguyên;
 * tệp khác chỉ chấp nhận khi do chính người dùng tải lên, khi đó thêm file_refs để quản lý đọc được (không chia sẻ tệp của người khác).
 * Gọi NGOÀI transaction; trả danh sách cần thêm file_refs để ghi trong transaction.
 */
export async function checkEvidenceFiles(ctx: Ctx, ids: string[], target: { type: "goal" | "review"; id: string }): Promise<string[]> {
  const uniq = [...new Set(ids)];
  if (!uniq.length) return [];
  const rows = await ctx.q<FileRow & { blocked_reason: string | null }>("SELECT * FROM files WHERE id = ANY($1)", [uniq]);
  const needRef: string[] = [];
  for (const id of uniq) {
    const f = rows.find((r) => r.id === id);
    if (!f || !(await fileReadable(ctx, f))) throw new DomainError("VALIDATION_FAILED", "Tệp bằng chứng không tồn tại hoặc bạn không có quyền", { fieldErrors: { evidence_file_ids: id } });
    if (["blocked", "revoked", "failed"].includes(f.status)) throw new DomainError("VALIDATION_FAILED", "Tệp bằng chứng bị chặn, lỗi hoặc đã thu hồi", { fieldErrors: { evidence_file_ids: id } });
    if (f.context_type === target.type && f.context_id === target.id) continue;
    if (f.owner_member_id !== ctx.member.id) throw new DomainError("VALIDATION_FAILED", "Chỉ dùng tệp do bạn tải lên làm bằng chứng", { fieldErrors: { evidence_file_ids: id } });
    const ref = await ctx.q("SELECT 1 FROM file_refs WHERE file_id = $1 AND target_type = $2 AND target_id = $3 AND revoked_at IS NULL", [id, target.type, target.id]);
    if (!ref.length) needRef.push(id);
  }
  return needRef;
}

export async function addFileRefs(ctx: Ctx, q: Queryable, ids: string[], target: { type: "goal" | "review"; id: string }) {
  for (const fid of ids) await q.query("INSERT INTO file_refs (id, tenant_id, file_id, target_type, target_id, shared_by, mode, created_at) VALUES ($1,$2,$3,$4,$5,$6,'reference',$7)", [newId("frf"), ctx.tenant.id, fid, target.type, target.id, ctx.member.id, ctx.nowIso()]);
}

export { iso, dateStr, numOrNull };
