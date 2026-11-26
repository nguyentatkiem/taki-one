/**
 * Chính sách tự động (đặc tả mục 14, S27). AI không tự nâng autonomy, KPI, trần chi hoặc quyền.
 */
import type { ActionKind, AutonomyLevel, CapabilityKey, CapabilityState } from "@taki/contracts";
import { ACTION_CAPABILITY } from "@taki/contracts";

export interface AutonomyPolicy {
  version: number;
  autonomy: AutonomyLevel;
  allowed_actions: ActionKind[];
  account_scope: string[]; // id tài khoản trong phạm vi
  max_daily_budget_minor: bigint; // trần ngân sách ngày mỗi target
  max_delta_pct: number; // mức tăng tối đa mỗi lần (0.3 = 30%)
  max_cumulative_delta_pct: number; // tổng tăng trong cửa sổ cooldown dài
  cooldown_hours: number;
  quiet_hours: { start: number; end: number } | null; // giờ địa phương
  requires_approval: boolean;
  currency: string;
}

export interface PolicyEvaluationInput {
  policy: AutonomyPolicy;
  action: ActionKind;
  account_id: string;
  before_daily_minor?: bigint;
  after_daily_minor?: bigint;
  last_change_at?: string | null;
  cumulative_delta_pct_in_window?: number;
  now: Date;
  local_hour: number;
  actor_kind: "human" | "agent" | "rule";
}

export interface PolicyEvaluation {
  allowed: boolean;
  requires_approval: boolean;
  violations: { code: string; message_vi: string }[];
}

export function evaluatePolicy(i: PolicyEvaluationInput): PolicyEvaluation {
  const v: { code: string; message_vi: string }[] = [];
  const p = i.policy;
  if (!p.allowed_actions.includes(i.action)) v.push({ code: "ACTION_NOT_ALLOWED", message_vi: "Hành động không nằm trong danh sách cho phép của chính sách" });
  if (!p.account_scope.includes(i.account_id)) v.push({ code: "ACCOUNT_OUT_OF_SCOPE", message_vi: "Tài khoản nằm ngoài phạm vi chính sách" });
  if (i.after_daily_minor !== undefined) {
    if (i.after_daily_minor > p.max_daily_budget_minor) v.push({ code: "ABOVE_CEILING", message_vi: "Ngân sách sau thay đổi vượt trần ngày của chính sách" });
    if (i.before_daily_minor !== undefined && i.before_daily_minor > 0n && i.after_daily_minor > i.before_daily_minor) {
      const pct = Number(((i.after_daily_minor - i.before_daily_minor) * 10000n) / i.before_daily_minor) / 10000;
      if (pct > p.max_delta_pct + 1e-9) v.push({ code: "ABOVE_MAX_DELTA", message_vi: `Mức tăng ${(pct * 100).toFixed(1)}% vượt giới hạn ${(p.max_delta_pct * 100).toFixed(0)}% mỗi lần` });
      const cum = (i.cumulative_delta_pct_in_window ?? 0) + pct;
      if (cum > p.max_cumulative_delta_pct + 1e-9) v.push({ code: "ABOVE_CUMULATIVE_DELTA", message_vi: "Tổng mức tăng trong cửa sổ vượt giới hạn tích luỹ" });
    }
  }
  if (i.last_change_at) {
    const hours = (i.now.getTime() - new Date(i.last_change_at).getTime()) / 3_600_000;
    if (hours < p.cooldown_hours) v.push({ code: "COOLDOWN", message_vi: `Còn trong thời gian chờ ${p.cooldown_hours} giờ kể từ lần đổi trước` });
  }
  if (p.quiet_hours && i.actor_kind !== "human") {
    const { start, end } = p.quiet_hours;
    const inQuiet = start <= end ? i.local_hour >= start && i.local_hour < end : i.local_hour >= start || i.local_hour < end;
    if (inQuiet) v.push({ code: "QUIET_HOURS", message_vi: "Đang trong giờ yên lặng, tự động hoá không gửi lệnh" });
  }
  if (p.autonomy === "observation" && i.actor_kind !== "human") v.push({ code: "OBSERVATION_ONLY", message_vi: "Chính sách ở chế độ quan sát, không thực thi tự động" });
  const requiresApproval = p.requires_approval || p.autonomy === "recommend" || i.actor_kind === "agent";
  return { allowed: v.length === 0, requires_approval: requiresApproval, violations: v };
}

/** Các trường chính sách mà agent/AI không bao giờ được tự sửa. */
export const AGENT_FORBIDDEN_POLICY_FIELDS = ["max_daily_budget_minor", "autonomy", "allowed_actions", "account_scope", "max_delta_pct", "max_cumulative_delta_pct", "requires_approval"] as const;

export function validatePolicyChange(input: {
  actor_kind: "human" | "agent" | "rule";
  changed_fields: string[];
  creator_permissions: Set<string>;
  creator_account_scope: string[] | null;
  new_policy: AutonomyPolicy;
  capabilities: Record<string, Partial<Record<CapabilityKey, CapabilityState>>>;
}): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (input.actor_kind !== "human") {
    const forbidden = input.changed_fields.filter((f) => (AGENT_FORBIDDEN_POLICY_FIELDS as readonly string[]).includes(f));
    if (forbidden.length) errors.push(`Agent không được tự sửa: ${forbidden.join(", ")}`);
  }
  if (!input.creator_permissions.has("automation.manage")) errors.push("Người tạo không có quyền quản lý tự động hoá");
  if (input.creator_account_scope) {
    const outside = input.new_policy.account_scope.filter((a) => !input.creator_account_scope!.includes(a));
    if (outside.length) errors.push("Phạm vi chính sách vượt phạm vi quyền của người tạo");
  }
  // Allowed actions phải là tập con capabilities được hỗ trợ trên MỌI tài khoản trong scope
  for (const action of input.new_policy.allowed_actions) {
    const cap = ACTION_CAPABILITY[action];
    for (const acc of input.new_policy.account_scope) {
      const st = input.capabilities[acc]?.[cap] ?? "unknown";
      if (st !== "supported") errors.push(`Tài khoản ${acc} chưa hỗ trợ ${cap} (${st}) cho hành động ${action}`);
    }
  }
  if (input.new_policy.max_delta_pct <= 0 || input.new_policy.max_delta_pct > 1) errors.push("Mức tăng tối đa phải trong (0, 100%]");
  if (input.new_policy.cooldown_hours <= 0) errors.push("Thời gian chờ phải dương");
  if (input.new_policy.max_daily_budget_minor <= 0n) errors.push("Trần ngân sách ngày phải dương");
  return { ok: errors.length === 0, errors };
}
