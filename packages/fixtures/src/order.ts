/** Thứ tự chèn fixtures (bảng cha trước bảng con). Nhóm thêm bảng mới khai báo extraOrder trong modules/gN.ts. */
export const CORE_ORDER = [
  "tenants", "users", "provider_accounts", "org_units", "members", "memberships", "approval_policies", "acl_epochs", "service_flags", "integrations", "code_sequences",
  "programs", "policy_versions", "tier_rules", "agreements", "partners", "partner_applications", "application_revisions", "partner_memberships", "membership_events", "agreement_acceptances",
  "landings", "campaigns", "assets", "referral_links", "coupons", "crm_customers", "referrals", "lead_cases", "touchpoints",
  "periods", "order_lines", "receipt_allocations", "refund_allocations", "source_event_inbox", "source_aggregates", "attribution_decisions", "commission_entries",
  "statements", "payout_profiles", "payout_settings", "payout_batches", "payout_lines", "payment_attempts", "payout_status_events", "sandbox_external",
  "disputes", "risk_cases"
];
