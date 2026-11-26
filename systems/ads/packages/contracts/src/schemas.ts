import { z } from "zod";
import { ACTION_KINDS } from "./enums";

/** Chuỗi số nguyên không âm biểu diễn tiền minor units. */
export const zMinor = z.string().regex(/^\d{1,18}$/, "Số tiền phải là số nguyên không âm (đơn vị nhỏ nhất)");
export const zCurrency = z.string().regex(/^[A-Z]{3}$/, "Mã tiền tệ ISO 3 chữ");

export const zCreateProposal = z.object({
  kind: z.enum(ACTION_KINDS),
  target_id: z.string().min(1),
  before: z.record(z.string(), z.unknown()),
  after: z.record(z.string(), z.unknown()),
  expected_config_version: z.number().int().nonnegative(),
  evidence_snapshot_id: z.string().min(1),
  policy_version: z.number().int().positive(),
  reason: z.string().min(5).max(1000),
  evaluation_after_hours: z.number().int().positive().max(24 * 60)
});
export type CreateProposalInput = z.infer<typeof zCreateProposal>;

export const zApprovalDecision = z.object({
  proposal_id: z.string().min(1),
  decision: z.enum(["approve", "reject", "request_changes"]),
  payload_hash: z.string().min(16),
  reason: z.string().max(1000).optional()
});
export type ApprovalDecisionInput = z.infer<typeof zApprovalDecision>;

export const zGoalAssumptions = z.object({
  revenue_target_minor: zMinor,
  budget_ceiling_minor: zMinor,
  aov_minor: zMinor,
  close_rate: z.number().gt(0, "Tỷ lệ chốt phải lớn hơn 0").lte(1, "Tỷ lệ chốt không quá 100%"),
  contribution_margin: z.number().gte(0).lte(1),
  retained_contribution_per_customer_minor: zMinor.optional(),
  conversion_lag_days: z.number().int().min(0).max(120),
  currency: zCurrency
});
export type GoalAssumptionsInput = z.infer<typeof zGoalAssumptions>;

export const zLogin = z.object({
  email: z.string().email("Email chưa đúng định dạng"),
  return_to: z.string().optional()
});

export const zSelectTenant = z.object({ tenant_id: z.string().min(1) });
