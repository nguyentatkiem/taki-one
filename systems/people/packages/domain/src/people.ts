/**
 * Tổ chức, riêng tư và chỉ số nguồn lực (docs/01_product.md mục 6, 16, 17).
 */
import { D, dstr, dsum } from "./decimal";

/** Phát hiện vòng lặp cây tổ chức khi đặt parent mới (T019). Trả về đường vòng hoặc null. */
export function findParentCycle(nodes: { id: string; parent_id: string | null }[], change: { id: string; parent_id: string | null }): string[] | null {
  const parent = new Map(nodes.map((n) => [n.id, n.parent_id]));
  parent.set(change.id, change.parent_id);
  const path: string[] = [change.id];
  let cur = change.parent_id;
  const guard = nodes.length + 2;
  for (let i = 0; cur && i < guard; i++) {
    path.push(cur);
    if (cur === change.id) return path;
    cur = parent.get(cur) ?? null;
  }
  return null;
}

/** Vòng lặp quản lý trực tiếp (A quản lý B, B quản lý A). */
export function findManagerCycle(managers: { employment_id: string; manager_id: string | null }[], change: { employment_id: string; manager_id: string | null }): string[] | null {
  return findParentCycle(managers.map((m) => ({ id: m.employment_id, parent_id: m.manager_id })), { id: change.employment_id, parent_id: change.manager_id });
}

/** Ngưỡng riêng tư: nhóm nhỏ hơn ngưỡng bị ẩn (T094, T116). */
export function privacyGate(count: number, threshold: number): { visible: boolean; reason: string | null } {
  if (count < threshold) return { visible: false, reason: `Nhóm có ${count} phản hồi/người, nhỏ hơn ngưỡng ${threshold}; ẩn để tránh nhận diện cá nhân` };
  return { visible: true, reason: null };
}

/** Ẩn/ghép dòng báo cáo nhỏ hơn ngưỡng vào nhóm "Khác (đã gộp)". Áp dụng cả drill-down và export. */
export function suppressSmallGroups<T extends { label: string; count: number }>(rows: T[], threshold: number, merge: (a: T[]) => T): { rows: T[]; suppressed: number } {
  const small = rows.filter((r) => r.count < threshold);
  const big = rows.filter((r) => r.count >= threshold);
  if (!small.length) return { rows, suppressed: 0 };
  const merged = merge(small);
  // nếu gộp vẫn nhỏ hơn ngưỡng thì ẩn hẳn
  return { rows: merged.count >= threshold ? [...big, merged] : big, suppressed: small.length };
}

/** Tỷ lệ nghỉ việc = số nghỉ / headcount bình quân; mẫu số 0 → null (T114). */
export function turnoverRate(exits: number, averageHeadcount: number): { value: string | null; reason_null: string | null } {
  if (averageHeadcount <= 0) return { value: null, reason_null: "Headcount bình quân bằng 0" };
  return { value: dstr(D(exits).div(averageHeadcount)), reason_null: null };
}

export function averageHeadcount(opening: number, closing: number): number {
  return (opening + closing) / 2;
}

/** FTE tổng = Σ allocation; headcount là số người, hai chỉ số không đồng nhất (T113). */
export function fteTotal(allocations: string[]): string {
  return dstr(dsum(allocations));
}

/** Chi phí nhân sự doanh nghiệp = gross + phần doanh nghiệp đóng + chi phí khác được định nghĩa; không bằng net (T115). */
export function laborCost(p: { gross: string; employer_contributions: string; other_defined_costs: string }): string {
  return dstr(D(p.gross).plus(D(p.employer_contributions)).plus(D(p.other_defined_costs)));
}

/** Thuộc tính không được dùng để chấm điểm/xếp loại bất lợi (T104). */
export const PROTECTED_ATTRIBUTES = ["age", "gender", "pregnancy", "maternity", "health", "disability", "union_membership", "religion", "ethnicity", "personality", "emotion", "marital_status"] as const;

export function usesProtectedAttribute(features: string[]): string[] {
  const set = new Set<string>(PROTECTED_ATTRIBUTES);
  return features.filter((f) => set.has(f.toLowerCase()));
}

/** Mức năng lực chỉ nâng khi có bằng chứng công việc được đánh giá, không chỉ hoàn thành khoá học (T105). */
export function skillLevelAfter(p: { current: number; course_completed: boolean; work_evidence_assessed: boolean; assessed_level: number | null }): { level: number; reason: string } {
  if (p.work_evidence_assessed && p.assessed_level !== null) return { level: p.assessed_level, reason: "Đánh giá lại dựa trên bằng chứng công việc" };
  if (p.course_completed) return { level: p.current, reason: "Hoàn thành học phần nhưng chưa có bằng chứng công việc; giữ nguyên mức" };
  return { level: p.current, reason: "Chưa có thay đổi" };
}
