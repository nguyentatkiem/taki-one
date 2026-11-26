/** Thứ tự chèn bảng (bảng cha trước bảng con). Module nhóm thêm extraOrder của mình nếu có bảng mới. */
export const CORE_ORDER = [
  "tenants", "users", "provider_accounts", "legal_entities", "teams", "members", "memberships", "approval_policies", "delegations", "doc_sequences", "integrations", "ai_agents", "reminder_policies",
  "customers", "customer_contacts", "products", "crm_opportunities",
  "orders", "order_lines", "order_versions", "order_adjustments", "order_source_receipts",
  "payment_schedule_versions", "installments",
  "contract_templates", "template_versions", "contracts", "contract_orders", "contract_versions", "signature_envelopes", "envelope_signers", "signature_evidence", "signature_events", "contract_obligations", "documents",
  "receiving_accounts", "receiving_account_versions", "payment_requests", "provider_transactions", "receipts", "transaction_evidence", "allocations", "refund_requests", "disputes", "payment_notices",
  "import_batches", "import_rows", "payouts", "reconciliation_batches", "reconciliation_lines", "recon_exceptions", "reminders",
  "approval_requests", "approval_decisions", "invoice_requests", "invoice_documents", "fulfillment_requests", "fulfillment_checklist",
  "portal_users", "portal_grants", "work_items", "notifications", "audit_events", "ai_runs", "sandbox_external"
];
