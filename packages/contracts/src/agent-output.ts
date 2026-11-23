/**
 * Bản zod của docs/spec/contracts/agent-output.schema.json (strict: additionalProperties false).
 * Output agent luôn được parse bằng schema này; evidence tồn tại, quyền, scope, human gate do server kiểm tra lại.
 * ID nội bộ của hệ thống là chuỗi opaque (không bắt buộc dạng UUID) nhưng phải tồn tại trong scope.
 */
import { z } from "zod";

export const AGENT_ROLES = {
  A01: { code: "data_quality", label: "Chất lượng dữ liệu", tools: ["read_import_errors", "read_schema", "propose_data_fix"], human: "HR nghiệp vụ" },
  A02: { code: "attendance_assistant", label: "Trợ lý chấm công", tools: ["read_attendance", "read_roster", "read_leave", "propose_time_correction"], human: "Quản lý / HR" },
  A03: { code: "roster_planner", label: "Lập lịch ca", tools: ["read_demand", "read_skills", "read_availability", "propose_roster"], human: "Quản lý" },
  A04: { code: "payroll_reviewer", label: "Rà soát và giải thích lương", tools: ["read_payroll_trace", "compare_periods", "propose_payroll_issue"], human: "C&B" },
  A05: { code: "policy_knowledge", label: "Tri thức quy chế", tools: ["search_policy", "read_rule_sources", "propose_policy_review"], human: "Chuyên viên quy chế" },
  A06: { code: "performance_coach", label: "Coach hiệu suất", tools: ["read_scorecard", "read_checkins", "propose_coaching"], human: "Quản lý và nhân viên" },
  A07: { code: "people_analyst", label: "Phân tích nguồn lực", tools: ["read_aggregates", "propose_hypothesis"], human: "Lãnh đạo" },
  A08: { code: "workflow_supervisor", label: "Điều phối quy trình", tools: ["read_task_state", "plan_jobs", "propose_lesson"], human: "Chủ sở hữu quy trình" }
} as const;

export type AgentRoleKey = keyof typeof AGENT_ROLES;

export const PROPOSAL_ACTIONS = ["data_fix_draft", "time_correction_draft", "roster_draft", "payroll_issue", "policy_review_task", "coaching_draft", "analytics_hypothesis", "lesson_draft"] as const;

const zOpaqueId = z.string().min(1).max(120);

export const zAgentEvidenceRef = z.strictObject({ snapshot_id: zOpaqueId, locator: z.string().min(1), as_of: z.string().min(10) });

export const zAgentOutput = z.strictObject({
  schema_version: z.literal("1.0"),
  task_id: zOpaqueId,
  status: z.enum(["complete", "needs_review", "insufficient_data", "blocked"]),
  scope: z.strictObject({ tenant_id: zOpaqueId, legal_entity_id: zOpaqueId, resource_ids: z.array(zOpaqueId) }),
  observations: z.array(z.strictObject({ text: z.string().min(1), evidence_refs: z.array(zAgentEvidenceRef).min(1) })),
  proposals: z.array(z.strictObject({ action_type: z.enum(PROPOSAL_ACTIONS), target_id: zOpaqueId, expected_version: z.number().int().min(1), rationale: z.string().min(1), required_human_role: z.string().min(1) })),
  missing_inputs: z.array(z.string()),
  assumptions: z.array(z.string())
});

export type AgentOutput = z.infer<typeof zAgentOutput>;
