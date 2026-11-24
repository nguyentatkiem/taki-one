/** Thứ tự chèn fixtures (bảng cha trước bảng con). Nhóm thêm bảng mới khai báo extraOrder trong modules/gN.ts. */
export const CORE_ORDER = [
  "tenants", "users", "provider_accounts", "org_units", "members", "memberships", "classification_policies", "approval_policies", "acl_epochs", "service_flags", "integrations", "agents",
  "spaces", "collections", "documents", "collection_items", "document_versions", "version_snapshots", "approvals", "approval_decisions", "releases", "index_generations", "citation_anchors", "chunks", "current_pointers",
  "code_sequences", "revocations", "cleanup_jobs", "legal_holds", "acl_grants", "source_artifacts", "imports", "extraction_gaps", "duplicate_candidates", "connector_sources", "change_requests", "view_events",
  "dna_pillars", "dna_questions", "dna_layers", "dna_fields", "dna_statements", "dna_answers", "dna_overrides", "knowledge_conflicts",
  "sop_definitions", "process_runs", "step_executions", "step_evidence", "sandbox_external", "sop_exceptions", "sop_improvements",
  "assessments", "reading_assignments", "reading_targets", "acknowledgements", "assessment_results", "reading_events",
  "knowledge_bundles", "bundle_versions", "conversations", "answers", "feedback", "knowledge_gaps", "review_tasks", "contributions",
  "eval_datasets", "eval_cases"
];
