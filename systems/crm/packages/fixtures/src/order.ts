/** Thứ tự chèn bảng (bảng cha trước bảng con). Module nhóm thêm extraOrder của mình nếu có bảng mới. */
export const CORE_ORDER = [
  "tenants", "users", "teams", "members", "team_memberships", "memberships", "member_leaves", "record_shares", "notifications", "saved_filters", "code_sequences",
  "products", "product_prices", "price_change_requests", "discount_policies",
  "pipelines", "pipeline_stages", "pipeline_config_versions", "loss_reasons",
  "customers", "contacts", "accounts", "account_contacts",
  "campaigns", "routing_rules", "scoring_rule_sets", "import_batches", "leads", "import_rows", "lead_events", "lead_owner_history", "touchpoints", "duplicate_candidates", "merge_records", "attribution_changes",
  "consents", "suppressions", "customer_segments", "segment_members", "data_requests",
  "opportunities", "opportunity_stage_history", "opportunity_closures",
  "activities", "message_templates", "inbox_threads", "inbox_messages", "care_sequences", "sequence_enrollments", "sequence_step_runs",
  "quotes", "quote_versions", "quote_lines", "quote_share_links", "approval_requests", "approval_decisions",
  "order_links", "payment_events", "payment_snapshots", "handoffs", "customer_entitlements", "support_cases",
  "marketing_costs", "sales_targets", "forecast_snapshots", "forecast_commits", "export_jobs",
  "ai_agents", "ai_runs", "ai_budgets", "ai_drafts", "assistant_threads", "assistant_messages", "ai_evaluations",
  "integrations", "webhook_receipts", "backups", "restore_tests", "ops_alerts", "automation_freezes", "audit_events"
];
