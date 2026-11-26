/** Thứ tự chèn bảng (bảng cha trước bảng con). Module nhóm thêm extraOrder của mình nếu có bảng mới. */
export const CORE_ORDER = [
  "tenants", "users", "departments", "branches", "members", "memberships", "notification_prefs",
  "conversations", "conversation_members", "projects", "project_members",
  "files", "messages", "message_edits", "message_reactions", "thread_follows", "saved_items", "pinned_items", "scheduled_messages", "conversation_tabs",
  "file_refs", "upload_sessions", "signed_urls", "documents", "document_versions", "document_permissions", "document_comments", "share_links",
  "tasks", "task_source_keys", "task_events", "task_due_changes", "task_evidence", "task_comments",
  "meetings", "meeting_attendees", "calendar_events", "recording_consents", "meeting_recordings", "transcript_segments", "meeting_minutes",
  "approval_requests", "approval_versions", "approval_decisions",
  "communities", "community_members", "polls", "poll_options", "poll_votes", "recognitions", "recognition_cheers",
  "posts", "post_reactions", "post_comments", "comment_likes", "content_reports", "moderation_actions",
  "announcements", "announcement_versions", "announcement_recipients", "announcement_views", "announcement_acks",
  "goal_periods", "goals", "kpis", "kpi_updates", "goal_changes", "performance_feedback", "member_capacity", "blockers",
  "review_cycles", "reviews", "review_versions",
  "ai_agents", "ai_rules", "ai_runs", "ai_budgets", "assistant_threads", "assistant_messages",
  "invitations", "offboarding_cases", "handover_items", "access_grants", "retention_policies", "integrations", "backups", "restore_tests", "security_alerts",
  "automation_freezes", "notifications", "audit_events"
];
