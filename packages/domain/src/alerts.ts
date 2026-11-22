/**
 * Cảnh báo (đặc tả mục 11, S12). Gộp theo fingerprint + window: lặp lại thì tăng count
 * thay vì gửi thông báo độc lập.
 */
import type { AlertState } from "@taki/contracts";

export function alertFingerprint(input: { rule_id: string; entity_id: string; category: string }): string {
  return `${input.category}:${input.rule_id}:${input.entity_id}`;
}

export interface AlertRow {
  fingerprint: string;
  state: AlertState;
  count: number;
  first_seen: string;
  last_seen: string;
  snoozed_until: string | null;
}

/** Trả về hành động khi có lần kích hoạt mới. */
export function onAlertFired(existing: AlertRow | null, firedAt: string, windowHours: number): { action: "create" } | { action: "increment"; count: number } | { action: "suppress_snoozed" } {
  if (!existing || existing.state === "resolved") return { action: "create" };
  if (existing.state === "snoozed" && existing.snoozed_until && new Date(existing.snoozed_until) > new Date(firedAt)) {
    return { action: "suppress_snoozed" };
  }
  const age = (new Date(firedAt).getTime() - new Date(existing.first_seen).getTime()) / 3_600_000;
  if (age > windowHours && existing.state === "open") return { action: "increment", count: existing.count + 1 };
  return { action: "increment", count: existing.count + 1 };
}

const ALERT_FLOW: Record<AlertState, AlertState[]> = {
  open: ["acknowledged", "investigating", "snoozed", "resolved"],
  acknowledged: ["investigating", "snoozed", "resolved"],
  investigating: ["resolved", "snoozed"],
  snoozed: ["open", "acknowledged", "investigating", "resolved"],
  resolved: ["open"]
};

export function validateAlertTransition(from: AlertState, to: AlertState, input: { snooze_until?: string | null; resolution_reason?: string | null; auto_verified?: boolean; now: Date }): string | null {
  if (!ALERT_FLOW[from].includes(to)) return `Không chuyển được từ ${from} sang ${to}`;
  if (to === "snoozed") {
    if (!input.snooze_until) return "Tạm ẩn phải có thời hạn";
    if (new Date(input.snooze_until).getTime() <= input.now.getTime()) return "Thời hạn tạm ẩn phải ở tương lai";
  }
  if (to === "resolved" && !input.auto_verified && !(input.resolution_reason && input.resolution_reason.trim().length >= 5)) {
    return "Đóng cảnh báo cần lý do hoặc bằng chứng tự xác minh";
  }
  return null;
}
