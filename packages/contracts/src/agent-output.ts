/**
 * Bản zod của docs/spec/contracts/agent-output.schema.json (strict: additionalProperties false).
 * Output agent luôn được parse bằng các schema này; evidence/policy/hash được server xác minh lại.
 */
import { z } from "zod";

export const zEvidenceRef = z.strictObject({ snapshot_id: z.string().min(1), locator: z.string().optional(), source_version: z.string().optional() });
export type EvidenceRef = z.infer<typeof zEvidenceRef>;

export const CHANGE_OPERATIONS = ["content.create", "content.update", "content.schedule", "links.patch", "schema.patch", "redirect.patch", "robots.patch", "canonical.patch"] as const;
export type ChangeOperation = (typeof CHANGE_OPERATIONS)[number];

export const zChangeInput = z.strictObject({
  site_id: z.string().min(1),
  operation: z.enum(CHANGE_OPERATIONS),
  target_ids: z.array(z.string().min(1)).min(1),
  content_revision_id: z.string().optional(),
  base_remote_hash: z.string().optional(),
  evidence_snapshot_ids: z.array(z.string()).optional(),
  policy_version_id: z.string().min(1),
  approval_ids: z.array(z.string()).optional(),
  expected_version: z.number().int().min(0),
  requested_mode: z.enum(["preview", "execute"])
});
export type ChangeInput = z.infer<typeof zChangeInput>;

export const zAgentResult = z.strictObject({
  status: z.enum(["completed", "blocked", "needs_review", "failed"]),
  summary: z.string().min(1),
  evidence_refs: z.array(zEvidenceRef),
  assumptions: z.array(z.string()),
  missing_inputs: z.array(z.string()),
  confidence_basis: z.string().min(1),
  proposed_actions: z.array(zChangeInput),
  stop_reason: z.string().optional()
});
export type AgentResult = z.infer<typeof zAgentResult>;

export const INTENTS = ["informational", "commercial", "transactional", "navigational", "mixed"] as const;
export type Intent = (typeof INTENTS)[number];

export const zBriefInput = z.strictObject({
  site_id: z.string().min(1),
  locale: z.string().min(2).max(16),
  audience: z.string().min(3),
  intent: z.enum(INTENTS),
  target_url: z.string().optional(),
  unique_value: z.string().min(10),
  questions: z.array(z.string().min(1)),
  evidence_refs: z.array(zEvidenceRef).optional(),
  cta: z.string().optional(),
  expected_version: z.number().int().min(0).optional()
});

export const zCrawlInput = z.strictObject({
  site_id: z.string().min(1),
  seeds: z.array(z.string().url()).min(1),
  allowed_hosts: z.array(z.string().min(1)).min(1),
  excluded_paths: z.array(z.string()).optional(),
  max_urls: z.number().int().min(1).max(1_000_000),
  requests_per_second: z.number().gt(0).max(10),
  render_budget: z.number().int().min(0).optional(),
  respect_robots: z.literal(true),
  mode: z.enum(["dry_run", "execute"])
});

export const zVisibilityInput = z.strictObject({
  site_id: z.string().min(1),
  prompt_set_id: z.string().min(1),
  prompt_set_version: z.string().min(1),
  surface: z.enum(["first_party_report", "model_api", "consumer_ui", "serp_provider"]),
  collection_method: z.string().min(1),
  locale: z.string().min(2),
  geography: z.string().optional(),
  repetitions: z.number().int().min(1).max(20),
  budget_id: z.string().min(1)
});

export const zExperimentInput = z.strictObject({
  site_id: z.string().min(1),
  hypothesis: z.string().min(10),
  primary_metric: z.string().min(1),
  unit_type: z.enum(["page", "template", "url_group", "site_phase"]),
  treatment_ids: z.array(z.string()).min(1),
  comparison_ids: z.array(z.string()).optional(),
  baseline_snapshot_ids: z.array(z.string()).min(1),
  observation_days: z.number().int().min(1).max(365),
  analysis_plan: z.string().min(10),
  stopping_criteria: z.string().optional(),
  guardrail_metrics: z.array(z.string()).optional()
});

export const AUTONOMY_LEVELS = ["observe", "suggest", "draft", "reviewed_publish", "bounded_auto"] as const;
export const zPolicyInput = z.strictObject({
  site_id: z.string().min(1),
  name: z.string().min(3),
  autonomy_level: z.enum(AUTONOMY_LEVELS),
  allow_operations: z.array(z.enum(CHANGE_OPERATIONS)),
  allowed_paths: z.array(z.string()),
  blocked_paths: z.array(z.string()),
  max_changed_urls_per_day: z.number().int().min(0),
  monthly_ai_budget_minor: z.number().int().min(0),
  currency: z.string().length(3),
  required_approver_roles: z.array(z.string()),
  expected_version: z.number().int().min(0)
});

export const zApprovalInput = z.strictObject({
  changeset_id: z.string().min(1),
  decision: z.enum(["approve", "reject"]),
  expected_payload_hash: z.string().min(8),
  comment: z.string().max(2000).optional(),
  expected_version: z.number().int().min(0)
});
