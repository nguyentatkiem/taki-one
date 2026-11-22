/** Kiểu và tiện ích dùng chung cho màn đề xuất (S13, S26, S32). */
import type { Tone } from "@taki/design-system";
import { money } from "@/lib/format";

export interface RecItem {
  id: string; kind: string; kind_label: string; title: string; provider: string; account_id: string; target_id: string; target_name: string | null; priority: "high" | "medium" | "low";
  state: string; state_label: string; before: Record<string, any>; after: Record<string, any>; delta_minor: string | null; delta_pct: number | null; estimated_budget_delta_minor: string;
  currency: string; risk_level: string; confidence: Record<string, any>; reason: string; blocked_reason: string | null; created_by: string; created_at: string; expires_at: string; payload_hash: string; evidence_snapshot_id: string; policy_version: number; version: number;
}

export const PRIORITY: Record<string, { label: string; tone: Tone }> = { high: { label: "Ưu tiên cao", tone: "danger" }, medium: { label: "Trung bình", tone: "warning" }, low: { label: "Thấp", tone: "neutral" } };
export function stateTone(s: string): Tone {
  return s === "verified" ? "success" : s === "awaiting_approval" ? "pending" : s === "blocked" || s === "failed" || s === "rejected" ? "danger" : s === "expired" || s === "cancelled" ? "neutral" : s === "partial" ? "warning" : "info";
}

export function describeChange(r: Pick<RecItem, "before" | "after" | "kind">): { before: string; after: string } {
  if (r.after?.daily_budget_minor !== undefined) return { before: `${money(r.before.daily_budget_minor)}/ngày`, after: `${money(r.after.daily_budget_minor)}/ngày` };
  if (r.after?.keywords) return { before: `${r.before.keywords.length} từ khoá đang chạy`, after: `Tạm dừng ${r.after.keywords.length} từ khoá` };
  if (r.after?.status) return { before: r.before.status === "active" ? "Đang chạy" : r.before.status, after: r.after.status === "paused" ? "Tạm dừng" : r.after.status };
  return { before: JSON.stringify(r.before), after: JSON.stringify(r.after) };
}

