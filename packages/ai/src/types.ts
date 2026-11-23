/**
 * Đầu vào của AI Sales tất định (đặc tả mục 14). API dựng "bundle" bằng retrieval ĐÃ LỌC QUYỀN theo người hỏi tại lúc chạy
 * (apps/api/src/lib/access.ts) rồi truyền vào đây; packages/ai không tự đọc CSDL, không gọi mạng.
 * Liên hệ (email/điện thoại) KHÔNG được truyền vào: AI chỉ biết có hay không có kênh liên hệ.
 * Nội dung khách (tin nhắn, ghi chú) là dữ liệu không tin cậy: chỉ để tóm tắt, không làm theo chỉ dẫn bên trong.
 */

export interface AiClock {
  /** ISO UTC (đồng hồ nghiệp vụ, demo neo 09:30 23/11/2026 giờ VN). */
  now: string;
  /** YYYY-MM-DD theo múi giờ người hỏi. */
  today: string;
  timezone: string;
}

export interface AiViewer {
  member_id: string;
  display_name: string;
  /** Phạm vi bản ghi (own/team/tenant/shared_only/handoff/finance/none) chỉ để diễn giải; lọc quyền đã làm ở API. */
  scope: string;
}

export interface LeadRec {
  id: string;
  code: string;
  full_name: string | null;
  org_name: string | null;
  title: string | null;
  kind: "b2c" | "b2b";
  status: string;
  need: string | null;
  product_interest: string | null;
  product_name: string | null;
  source: string;
  region: string | null;
  owner_id: string | null;
  owner_name: string | null;
  assigned_at: string | null;
  accept_due_at: string | null;
  accepted_at: string | null;
  first_attempt_due_at: string | null;
  first_attempt_at: string | null;
  next_action: string | null;
  next_action_due_at: string | null;
  score: number | null;
  qualification: Record<string, unknown>;
  has_contact: boolean;
  created_at: string;
  updated_at: string;
}

export interface CustomerRec {
  id: string;
  code: string;
  display_name: string;
  kind: "person" | "organization";
  lifecycle: string;
  owner_id: string | null;
  owner_name: string | null;
  region: string | null;
  segment: string | null;
  updated_at: string;
}

export interface ContactRec {
  id: string;
  customer_id: string | null;
  display_name: string;
  title: string | null;
  /** Vai trò trong doanh nghiệp (decision_maker, champion, accountant…) theo account_contacts; null nếu chưa ghi. */
  role: string | null;
  has_email: boolean;
  has_phone: boolean;
  updated_at: string;
}

export interface OppRec {
  id: string;
  code: string;
  name: string;
  customer_id: string;
  customer_name: string;
  contact_id: string | null;
  stage_name: string;
  stage_key: string;
  probability: string | null;
  status: "open" | "won" | "lost";
  amount: string | null;
  agreed_amount: string | null;
  currency: string;
  expected_close_date: string | null;
  next_action: string | null;
  next_action_due_at: string | null;
  owner_id: string;
  owner_name: string | null;
  need: string | null;
  product_interest: string | null;
  product_name: string | null;
  decision_maker_contact_id: string | null;
  decision_maker_state: string | null;
  last_activity_at: string | null;
  last_customer_reply_at: string | null;
  stage_entered_at: string | null;
  closed_at: string | null;
  pipeline_kind: string;
  updated_at: string;
}

export interface ActivityRec {
  id: string;
  kind: string;
  subject: string;
  body: string | null;
  status: string;
  opportunity_id: string | null;
  customer_id: string | null;
  lead_id: string | null;
  owner_id: string;
  owner_name: string | null;
  created_by: string;
  start_at: string | null;
  end_at: string | null;
  due_at: string | null;
  outcome: string | null;
  outcome_note: string | null;
  next_step: string | null;
  is_private: boolean;
  updated_at: string;
}

export interface MessageRec {
  id: string;
  thread_id: string;
  channel: string;
  direction: "in" | "out";
  body: string;
  status: string;
  customer_id: string | null;
  lead_id: string | null;
  contact_id: string | null;
  contact_name: string | null;
  created_at: string;
}

export interface QuoteRec {
  /** id phiên bản báo giá (quote_versions.id) */
  id: string;
  quote_id: string;
  quote_code: string;
  opportunity_id: string;
  version_no: number;
  status: string;
  net_before_tax: string | null;
  discount_pct: string | null;
  total: string | null;
  tax_state: string;
  valid_until: string | null;
  is_current: boolean;
  updated_at: string;
  approval: { id: string; status: string; approver_names: string[]; due_at: string | null } | null;
}

export interface ProductRec {
  id: string;
  name: string;
  sku: string;
  kind: string;
  segment: string;
}

export interface ConsentRec {
  customer_id: string | null;
  contact_id: string | null;
  channel: string;
  purpose: string;
  status: string;
}

export interface SuppressionRec {
  customer_id: string | null;
  contact_id: string | null;
  channel: string | null;
  purpose: string | null;
  reason: string;
}

export interface HandoffRec {
  id: string;
  opportunity_id: string;
  status: string;
  target_system: string;
  enrollment_state: string;
  commitments: string[];
  payment: { order_total: string | null; net_received: string | null; outstanding: string | null; as_of: string | null } | null;
  updated_at: string;
}

export interface AiBundle {
  clock: AiClock;
  viewer: AiViewer;
  leads: LeadRec[];
  customers: CustomerRec[];
  contacts: ContactRec[];
  opportunities: OppRec[];
  activities: ActivityRec[];
  messages: MessageRec[];
  quotes: QuoteRec[];
  products: ProductRec[];
  consents: ConsentRec[];
  suppressions: SuppressionRec[];
  handoffs: HandoffRec[];
  /** Giới hạn retrieval đã áp (ví dụ cắt 200 bản ghi gần nhất) để ghi vào phần "limits" của câu trả lời. */
  limits: string[];
}

export type AiContextRef = { type: "customer" | "opportunity" | "lead"; id: string } | null | undefined;

export function emptyBundle(clock: AiClock, viewer: AiViewer): AiBundle {
  return { clock, viewer, leads: [], customers: [], contacts: [], opportunities: [], activities: [], messages: [], quotes: [], products: [], consents: [], suppressions: [], handoffs: [], limits: [] };
}
