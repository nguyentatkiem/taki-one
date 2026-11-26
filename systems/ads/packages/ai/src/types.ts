/**
 * Kiểu dữ liệu của trợ lý AI (đặc tả mục 10, 17). Câu trả lời là dữ liệu có cấu trúc, mỗi số liệu
 * và nguồn phải truy về kết quả tool đọc; phần suy luận gắn nhãn giả thuyết; không lưu chain of thought.
 */

export const DEMO_MODE_LABEL = "Trợ lý chế độ demo" as const;
export const DEMO_MODEL_ID = "demo-rule-engine";
export const PROMPT_VERSION = "assistant-vi-2026.11-1";
export const TOOL_SCHEMA_VERSION = "tools-v1";

export type Provider = "meta" | "tiktok" | "google";

export type SourceKind = "metric_snapshot" | "data_source" | "alert" | "recommendation" | "claim" | "conflict" | "policy" | "campaign" | "sync_job" | "goal_plan";

export interface SourceRef {
  ref: string;
  kind: SourceKind;
  label: string;
  detail?: string | null;
  href?: string | null;
  as_of?: string | null;
}

export type MetricUnit = "money" | "count" | "ratio";

/** Một số liệu do tool đọc trả về. scope dạng "tiktok:2026-11". value: tiền là chuỗi minor units, tỷ lệ là số, null = N/A. */
export interface MetricRef {
  key: string;
  scope: string;
  label: string;
  value: string | number | null;
  unit: MetricUnit;
  snapshot_id: string | null;
  source_ref: string;
}

export type ToolName =
  | "metrics.channel_summary"
  | "metrics.channel_daily"
  | "metrics.campaigns"
  | "alerts.open"
  | "data_sources.freshness"
  | "recommendations.pending"
  | "knowledge.verified_claims"
  | "policy.current"
  | "proposal.prepare_draft";

export interface ToolOutput<T = unknown> {
  data: T;
  metrics?: MetricRef[];
  sources?: SourceRef[];
}

export type ToolHandler<T = unknown> = (args: Record<string, unknown>) => Promise<ToolOutput<T>>;

export interface ToolCallRecord {
  seq: number;
  name: string;
  kind: "read" | "draft" | "unknown";
  args: Record<string, unknown>;
  ok: boolean;
  blocked: boolean;
  code: string | null;
  message_vi: string | null;
  duration_ms: number;
  metrics: number;
  sources: number;
}

export interface ToolCallOutcome<T = unknown> {
  record: ToolCallRecord;
  output: ToolOutput<T> | null;
}

// ---------- Dữ liệu của từng tool đọc ----------

export interface PeriodInfo {
  key: string;
  label: string;
  start: string;
  end: string;
  prev_key: string;
  prev_label: string;
}

export interface ChannelTotals {
  provider: Provider;
  spend_minor: string;
  impressions: number;
  link_clicks: number;
  platform_leads: number;
}

export interface ChannelSummaryData {
  period: PeriodInfo;
  snapshot_id: string | null;
  as_of: string | null;
  current: ChannelTotals[];
  previous: ChannelTotals[];
  qualified_leads: Record<string, number>;
  accounts_in_scope: number;
}

export interface ChannelDailyData {
  provider: Provider;
  snapshot_id: string | null;
  days: { date: string; spend_minor: string; impressions: number; link_clicks: number; platform_leads: number }[];
}

export interface CampaignRow {
  id: string;
  name: string;
  provider: Provider;
  account_id: string;
  account_name: string;
  daily_budget_minor: string | null;
  spend_minor: string;
  platform_leads: number;
  delivery_status: string;
  config_version: number;
  write_enabled: boolean;
}

export interface CampaignsData {
  campaigns: CampaignRow[];
}

export interface AlertRow {
  id: string;
  title: string;
  summary: string;
  severity: string;
  state: string;
  category: string;
  provider: Provider | null;
  entity_id: string | null;
  diagnosis: { hypotheses?: string[]; recommended_next_step?: string; missing_evidence?: string[] } | null;
  caused_by_alert_id: string | null;
}

export interface AlertsData {
  alerts: AlertRow[];
}

export interface SourceFreshnessRow {
  id: string;
  name: string;
  status: string;
  provider: Provider | null;
  watermark: string | null;
  age_hours: number | null;
  max_freshness_hours: number;
}

export interface FreshnessData {
  sources: SourceFreshnessRow[];
}

export interface PendingRecsData {
  items: { id: string; title: string; provider: string; state: string; kind: string; blocked_reason: string | null }[];
}

export interface ClaimsData {
  claims: { id: string; subject: string; value: string; valid_until: string | null; document_id: string }[];
  conflicts: { id: string; subject: string; claim_ids: string[] }[];
}

export interface PolicyData {
  policy: null | { id: string; version: number; max_delta_pct: number; max_daily_budget_minor: string; requires_approval: boolean };
}

export interface ActionDraft {
  kind: "UPDATE_DAILY_BUDGET";
  target_id: string;
  target_name: string;
  provider: Provider;
  before: { daily_budget_minor: string };
  after: { daily_budget_minor: string };
  delta_minor: string;
  delta_pct: number | null;
  currency: string;
  policy_note: string;
  within_policy: boolean;
  status: "draft_not_executed";
  executed: false;
  next_step_vi: string;
}

export interface DraftData {
  draft: ActionDraft;
}

// ---------- Câu trả lời ----------

export interface Statement {
  text: string;
  source_refs: string[];
  label: "du_lieu" | "gia_thuyet";
}

export interface KpiItem {
  metric_key: string;
  scope: string;
  label: string;
  unit: MetricUnit;
  value: string | number | null;
  previous: string | number | null;
  previous_scope: string | null;
  change: number | null;
  tone: "good" | "bad" | "neutral";
  source_ref: string;
}

export interface ActionSuggestion {
  title: string;
  impact_vi: string;
  priority: "high" | "medium" | "low";
  requires_approval: true;
  href: string | null;
  source_refs: string[];
}

export type AnswerKind = "analysis" | "clarification" | "draft_proposal" | "summary" | "refusal" | "fallback";

export interface AssistantAnswer {
  kind: AnswerKind;
  intent: string;
  title: string;
  summary: string;
  hypothesis: boolean;
  kpis: KpiItem[];
  series: null | { labels: string[]; dates: string[]; cpa: (number | null)[]; ctr: (number | null)[]; source_ref: string; note: string };
  facts: Statement[];
  hypotheses: Statement[];
  decomposition: null | { parts: { key: string; label: string; share: number; change: number | null }[]; note: string };
  actions: ActionSuggestion[];
  action_draft: ActionDraft | null;
  clarification: null | { question: string; options: { label: string; text: string }[] };
  table: null | { columns: string[]; rows: (string | number | null)[][]; source_ref: string };
  citations: SourceRef[];
  metric_refs: MetricRef[];
  limitations: string[];
  mode_label: typeof DEMO_MODE_LABEL;
  scope: { period: string; period_label: string; as_of: string | null; snapshot_id: string | null };
}

export interface PlannedCall {
  name: string;
  args: Record<string, unknown>;
}

export interface ModelInput {
  question: string;
  history: { role: "user" | "assistant"; text: string }[];
  period: string;
  now_iso: string;
  simulate?: "timeout" | null;
}

/**
 * Giao diện mô hình: hôm nay là bộ quy tắc xác định; sau này gắn LLM thật bằng cách cài đặt lại
 * plan/compose (vẫn chỉ được gọi tool qua gateway, kết quả vẫn qua validator).
 */
export interface AssistantModel {
  readonly model_id: string;
  readonly prompt_version: string;
  /** Chọn tool cần gọi. Gọi lặp tối đa vài vòng; trả [] khi đủ dữ liệu. */
  plan(input: ModelInput, previous: ToolCallOutcome[]): Promise<PlannedCall[]>;
  /** Soạn câu trả lời chỉ từ kết quả tool. */
  compose(input: ModelInput, results: ToolCallOutcome[]): Promise<AssistantAnswer>;
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

export interface AssistantRunResult {
  state: "ok" | "rejected_by_validator" | "timeout" | "error";
  answer: AssistantAnswer | null;
  tool_calls: ToolCallRecord[];
  source_refs: SourceRef[];
  validation: ValidationResult;
  model_id: string;
  prompt_version: string;
  tool_schema_version: string;
  duration_ms: number;
  error: null | { code: string; message_vi: string; retryable: boolean };
}
