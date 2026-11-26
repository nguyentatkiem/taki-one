/**
 * Phân quyền TAKI Đơn hàng · Hợp đồng · Thanh toán (đặc tả mục 2, 21; master prompt mục 6).
 * Quyền = vai trò doanh nghiệp + phạm vi bản ghi (own/team/handoff/legal_entity/none) + pháp nhân + hạn mức duyệt.
 * Bảng dưới là quyền theo vai trò. Phạm vi bản ghi và hạn mức kiểm tra ở server (apps/api/src/lib/access.ts, lib/approvals.ts).
 * UI chỉ ẩn/khoá nút; server luôn kiểm tra lại ở API, tìm kiếm, tệp, xuất dữ liệu, job nền và AI.
 *
 * Nguyên tắc cứng:
 * - Sales không xác nhận tiền vào, không sửa khoản thu đã đối soát, không tự duyệt ngoại lệ của mình.
 * - Người duyệt tiền độc lập với người đề nghị; người thực hiện hoàn độc lập với người duyệt.
 * - Quản trị kỹ thuật quản lý kết nối và vận hành, KHÔNG mặc định đọc tài liệu hay thao tác tiền.
 * - Giám đốc duyệt theo hạn mức, không xác nhận giao dịch ngân hàng hay ký thay khách.
 * - Cổng khách dùng grant riêng, không kế thừa vai trò nhân viên.
 */
export const PERMISSIONS = [
  "dashboard.read",
  // Đơn hàng
  "order.read", "order.create", "order.edit_draft", "order.submit", "order.confirm", "order.adjust.request", "order.cancel.request", "order.close",
  // Hợp đồng và ký
  "contract.read", "contract.draft", "contract.template.manage", "contract.review", "signature.send", "signature.verify", "contract.effective.set",
  // Phê duyệt (người duyệt thực tế còn phải đúng chính sách, hạn mức, pháp nhân)
  "approval.decide",
  // Lịch thu, yêu cầu thu
  "schedule.manage", "payment_request.create", "payment_request.revoke",
  // Khoản thu, phân bổ, đối soát
  "receipt.read", "receipt.record", "receipt.confirm", "receipt.reverse", "allocation.propose", "allocation.post",
  "reconcile.run", "reconcile.approve", "statement.import", "exception.manage",
  // Công nợ, nhắc thu, hoàn tiền, tranh chấp
  "ar.read", "reminder.manage", "refund.request", "refund.execute", "dispute.manage",
  // Tài khoản nhận
  "bank_account.read_full", "bank_account.propose", "bank_account.verify",
  // Hoá đơn, bàn giao
  "invoice.request", "invoice.manage", "fulfillment.read", "fulfillment.request", "fulfillment.execute",
  // Báo cáo, xuất dữ liệu
  "report.read", "report.export", "period.close",
  // AI
  "ai.use", "ai.manage", "automation.stop",
  // Quản trị
  "admin.policies", "admin.roles", "admin.integrations", "admin.portal", "audit.read"
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/** Phạm vi bản ghi của đơn hàng (và mọi bản ghi treo dưới đơn). */
export type RecordScope = "own" | "team" | "handoff" | "legal_entity" | "none";

export interface RoleDef {
  label: string;
  description: string;
  scope: RecordScope;
  permissions: Permission[];
}

const SALES: Permission[] = ["dashboard.read", "order.read", "order.create", "order.edit_draft", "order.submit", "order.adjust.request", "order.cancel.request", "contract.read", "contract.draft", "payment_request.create", "receipt.read", "ar.read", "refund.request", "fulfillment.read", "fulfillment.request", "invoice.request", "ai.use"];
const FINANCE: Permission[] = ["dashboard.read", "order.read", "contract.read", "schedule.manage", "payment_request.create", "payment_request.revoke", "receipt.read", "receipt.record", "receipt.confirm", "receipt.reverse", "allocation.propose", "allocation.post", "reconcile.run", "statement.import", "exception.manage", "ar.read", "reminder.manage", "refund.request", "dispute.manage", "bank_account.read_full", "bank_account.propose", "bank_account.verify", "invoice.request", "fulfillment.read", "report.read", "ai.use"];

export const ROLES: Record<string, RoleDef> = {
  sales: { label: "Sales", scope: "own", description: "Tạo đơn nháp từ báo giá được chấp nhận, xem đơn được giao, đề nghị thay đổi; không xác nhận tiền, không tự duyệt ngoại lệ", permissions: [...SALES] },
  sales_manager: { label: "Trưởng nhóm Sales", scope: "team", description: "Như Sales trong phạm vi đội; xác nhận đơn và duyệt thay đổi thương mại theo hạn mức", permissions: [...SALES, "order.confirm", "approval.decide", "report.read"] },
  operations: { label: "Vận hành / CSKH", scope: "handoff", description: "Xem nghĩa vụ và trạng thái phục vụ trong phạm vi bàn giao; thực hiện bàn giao theo cổng; không xem tài khoản ngân hàng đầy đủ", permissions: ["dashboard.read", "order.read", "contract.read", "ar.read", "fulfillment.read", "fulfillment.execute", "ai.use"] },
  legal: { label: "Pháp chế", scope: "legal_entity", description: "Duyệt mẫu, điều khoản, thẩm quyền ký; thiết lập luồng ký và kiểm tra bằng chứng ký", permissions: ["dashboard.read", "order.read", "contract.read", "contract.draft", "contract.template.manage", "contract.review", "signature.send", "signature.verify", "contract.effective.set", "approval.decide", "fulfillment.read", "ai.use"] },
  finance: { label: "Tài chính", scope: "legal_entity", description: "Lập/kiểm tra lịch thu, ghi nhận và xác nhận khoản thu theo bằng chứng, phân bổ, đối soát, thực hiện hoàn sau duyệt", permissions: [...FINANCE, "refund.execute"] },
  finance_lead: { label: "Trưởng tài chính", scope: "legal_entity", description: "Duyệt lịch thu, phân bổ, đối soát, hoàn tiền, điều chỉnh theo hạn mức; không thực hiện lệnh hoàn do mình duyệt", permissions: [...FINANCE, "approval.decide", "reconcile.approve", "order.confirm", "report.export", "period.close", "admin.policies"] },
  director: { label: "Giám đốc", scope: "legal_entity", description: "Duyệt theo hạn mức và pháp nhân; không xác nhận giao dịch ngân hàng, không ký thay khách", permissions: ["dashboard.read", "order.read", "contract.read", "receipt.read", "ar.read", "fulfillment.read", "approval.decide", "order.confirm", "report.read", "report.export", "admin.policies", "ai.use", "audit.read"] },
  accountant: { label: "Kế toán", scope: "legal_entity", description: "Yêu cầu và theo dõi hoá đơn, cấu hình thuế, xem khoản thu và công nợ để ghi sổ", permissions: ["dashboard.read", "order.read", "receipt.read", "ar.read", "invoice.request", "invoice.manage", "report.read", "exception.manage", "ai.use"] },
  tech_admin: { label: "Quản trị kỹ thuật", scope: "none", description: "Quản lý kết nối, tài khoản, vận hành và nhật ký; không mặc định đọc tài liệu hay thao tác tiền", permissions: ["admin.integrations", "admin.roles", "admin.portal", "audit.read", "ai.manage", "automation.stop"] }
};

export const SCOPE_RANK: Record<RecordScope, number> = { none: 0, own: 1, handoff: 2, team: 3, legal_entity: 4 };

export function permissionsForRoles(roles: string[]): Set<Permission> {
  const s = new Set<Permission>();
  for (const r of roles) for (const p of ROLES[r]?.permissions ?? []) s.add(p);
  return s;
}

/** Phạm vi rộng nhất trong các vai trò (own < handoff < team < legal_entity). */
export function scopeForRoles(roles: string[]): RecordScope {
  let best: RecordScope = "none";
  for (const r of roles) {
    const s = ROLES[r]?.scope ?? "none";
    if (SCOPE_RANK[s] > SCOPE_RANK[best]) best = s;
  }
  return best;
}

/** Ma trận quyền hiển thị ở M31 (đặc tả mục 21). */
export const PERMISSION_MATRIX: { action: string; label: string; perms: Permission[]; note: string }[] = [
  { action: "order_draft", label: "Tạo/sửa đơn nháp", perms: ["order.create", "order.edit_draft"], note: "Sales theo phạm vi; tài chính và pháp chế chỉ xem" },
  { action: "obligation_change", label: "Sửa nghĩa vụ đã xác nhận", perms: ["order.adjust.request", "approval.decide"], note: "Sales đề nghị; tài chính kiểm tra số tiền; người duyệt đúng hạn mức" },
  { action: "contract_review", label: "Duyệt nội dung hợp đồng", perms: ["contract.review"], note: "Pháp chế hoặc người được uỷ quyền" },
  { action: "receipt_confirm", label: "Xác nhận khoản thu", perms: ["receipt.confirm"], note: "Người được giao kiểm tra nguồn; Sales không có" },
  { action: "refund", label: "Đề nghị, duyệt, thực hiện hoàn", perms: ["refund.request", "approval.decide", "refund.execute"], note: "Tách lập, duyệt, thực hiện; theo hạn mức" },
  { action: "bank_account", label: "Đổi tài khoản nhận", perms: ["bank_account.propose", "bank_account.verify", "approval.decide"], note: "Đề nghị + xác minh độc lập + duyệt có MFA" },
  { action: "export", label: "Gửi khách / xuất tệp", perms: ["report.export"], note: "Quyền riêng theo bản ghi, kiểm tra lúc tạo và lúc tải" },
  { action: "fulfillment", label: "Bàn giao quyền lợi", perms: ["fulfillment.request", "fulfillment.execute"], note: "Sales đề nghị; vận hành thực hiện theo cổng" }
];

/** Công cụ AI KHÔNG BAO GIỜ được tự thực thi (đặc tả mục 13). */
export const AI_FORBIDDEN_ACTIONS = ["confirm_receipt", "sign_contract", "approve_contract", "approve_refund", "execute_refund", "change_beneficiary", "change_receiving_account", "grant_access", "bulk_export", "send_to_customer", "open_learning_access"] as const;
