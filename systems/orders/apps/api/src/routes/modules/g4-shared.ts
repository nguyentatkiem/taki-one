/**
 * G4 · dùng chung cho đối soát, công nợ, nhắc thu, hoàn tiền, tranh chấp: nhãn trạng thái, quyền bản ghi riêng của nhóm
 * (luôn dựa trên lib/access.ts), cấp số chứng từ không trùng, mô tả nguồn của ngoại lệ.
 * Tiền luôn là chuỗi decimal (money()), tính bằng D()/dsum() của @taki/domain; không dùng số thực.
 */
import type { Queryable } from "@taki/db";
import { DomainError, type Permission, type Tone } from "@taki/contracts";
import type { Ctx } from "../../context";
import { orderVisibilitySql } from "../../lib/access";
import { nextCode } from "../../lib/ledger";

export function hasAny(ctx: Ctx, ...ps: Permission[]): boolean {
  return ps.some((p) => ctx.has(p));
}

/** Trạng thái hiển thị kèm sắc thái (UI luôn hiện chữ, không chỉ màu). */
export interface Label { label: string; tone: Tone }
const L = (label: string, tone: Tone): Label => ({ label, tone });

export const EXC_KIND: Record<string, string> = {
  unknown_customer: "Chưa rõ khách · thiếu mã đơn",
  amount_mismatch: "Lệch tiền",
  duplicate_suspect: "Trùng nghi vấn",
  missing_payout: "Thiếu payout",
  pending_source: "Chờ xác nhận nguồn",
  fingerprint_collision: "Va chạm fingerprint",
  late_event: "Sự kiện đến muộn"
};

export const EXC_STATUS: Record<string, Label> = {
  open: L("Chưa phân công", "warning"),
  assigned: L("Đã phân công", "info"),
  investigating: L("Đang tra soát", "pending"),
  resolved: L("Đã xử lý", "success"),
  dismissed: L("Đã bỏ qua (có lý do)", "neutral")
};

export const RECON_STATUS: Record<string, Label> = {
  open: L("Đang mở", "info"),
  in_review: L("Chờ duyệt khớp", "pending"),
  approved: L("Đã duyệt khớp", "success"),
  reopened: L("Đã mở lại", "warning"),
  closed: L("Đã chốt kỳ", "neutral"),
  cancelled: L("Đã huỷ", "neutral")
};

export const RECON_KIND: Record<string, string> = {
  customer_receipts: "Lớp 1 · Giao dịch khách trả ↔ khoản thu",
  gateway_payout: "Lớp 2 · Cổng thu ↔ tiền ngân hàng nhận",
  bank_statement: "Sao kê ngân hàng (cả hai lớp)"
};

export const LINE_STATUS: Record<string, Label> = {
  matched: L("Khớp", "success"),
  candidate: L("Ứng viên, cần người kiểm tra", "warning"),
  unmatched: L("Chưa khớp", "danger"),
  fee: L("Phí / khấu trừ", "neutral"),
  difference: L("Chênh lệch", "danger"),
  approved: L("Người kiểm tra xác nhận khớp", "success")
};

export const IMPORT_STATUS: Record<string, Label> = {
  uploaded: L("Đã tải lên", "info"),
  validated: L("Đã kiểm tra, chờ ghi", "pending"),
  committed: L("Đã ghi theo lô", "success"),
  rejected: L("Đã loại", "neutral")
};

export const ROW_STATUS: Record<string, Label> = {
  valid: L("Hợp lệ", "success"),
  duplicate: L("Trùng: chỉ liên kết bằng chứng", "info"),
  error: L("Lỗi", "danger"),
  collision: L("Va chạm: chờ người kiểm tra", "warning"),
  committed: L("Đã ghi", "success")
};

export const REMINDER_STATUS: Record<string, Label> = {
  draft: L("Chưa gửi", "neutral"),
  pending_approval: L("Chờ duyệt", "pending"),
  scheduled: L("Đã duyệt, chờ tới giờ gửi", "info"),
  paused: L("Tạm dừng", "warning"),
  sent: L("Đã gửi (mô phỏng)", "success"),
  stopped: L("Đã dừng", "neutral"),
  cancelled: L("Đã huỷ", "neutral")
};

export const REMINDER_TEMPLATES: Record<string, { label: string; subject: string; intro: string }> = {
  due_soon: { label: "Sắp đến hạn", subject: "Nhắc lịch thanh toán sắp đến hạn", intro: "Chúng tôi xin nhắc lịch thanh toán sắp đến hạn theo hợp đồng/đơn hàng dưới đây." },
  overdue_first: { label: "Quá hạn lần 1", subject: "Thông báo khoản thanh toán đã quá hạn", intro: "Theo ghi nhận của chúng tôi, khoản thanh toán dưới đây đã quá hạn. Nếu Quý khách đã thanh toán, vui lòng bỏ qua thư này." },
  overdue_second: { label: "Quá hạn lần 2", subject: "Nhắc lại khoản thanh toán quá hạn", intro: "Chúng tôi nhắc lại khoản thanh toán đã quá hạn dưới đây và sẵn sàng trao đổi nếu Quý khách cần điều chỉnh lịch." }
};

export const CHANNEL_LABEL: Record<string, string> = { email: "Email", zalo: "Zalo", sms: "SMS", phone: "Gọi điện" };

export const BUCKET_LABEL: Record<string, string> = {
  not_due: "Chưa đến hạn",
  d1_7: "Quá hạn 1–7 ngày",
  d8_30: "Quá hạn 8–30 ngày",
  d31_60: "Quá hạn 31–60 ngày",
  d60p: "Quá hạn trên 60 ngày",
  no_due: "Chưa xác định hạn",
  paid: "Đã thu đủ"
};

export const DATASETS = ["DEMO-A", "SCENARIO", "LIVE"] as const;

/**
 * Số chứng từ theo pháp nhân (lib/ledger nextCode) nhưng bảo đảm không đụng mã đã có trong bảng (dữ liệu nhập trước khi có dãy số).
 * `table` là hằng số trong code (không nhận từ client). Gọi trong transaction.
 */
export async function freeCode(q: Queryable, tenantId: string, legalEntityId: string, docType: string, fallbackPrefix: string, table: "refund_requests" | "disputes" | "reminders" | "reconciliation_batches" | "import_batches" | "recon_exceptions" | "allocations"): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const code = await nextCode(q, tenantId, legalEntityId, docType, fallbackPrefix);
    const hit = await q.query(`SELECT 1 FROM ${table} WHERE code = $1 LIMIT 1`, [code]);
    if (!hit.rows.length) return code;
  }
  throw new DomainError("CONFLICT", "Không cấp được số chứng từ mới, vui lòng thử lại");
}

/** Tiền tố mặc định khi pháp nhân chưa có dãy số riêng. */
export function prefixFor(legalEntityId: string, base: string): string {
  return legalEntityId === "le_taki" ? `${base}-` : `${base}E-`;
}

/** Hoàn tiền: phạm vi pháp nhân thấy mọi hồ sơ trong pháp nhân; vai trò hẹp hơn chỉ thấy hồ sơ của đơn mình đọc được hoặc do mình lập. */
export function refundVisibilitySql(ctx: Ctx, alias: string, params: unknown[]): string {
  if (!hasAny(ctx, "refund.request", "refund.execute", "approval.decide", "dispute.manage", "receipt.read")) return "false";
  params.push(ctx.legalEntityIds);
  const le = `${alias}.legal_entity_id = ANY($${params.length})`;
  if (ctx.scope === "legal_entity") return le;
  const ord = orderVisibilitySql(ctx, "rv_o", params);
  params.push(ctx.member.id);
  const me = params.length;
  return `(${le} AND (${alias}.requested_by = $${me} OR EXISTS (SELECT 1 FROM orders rv_o WHERE rv_o.id = ${alias}.order_id AND ${ord})))`;
}

/** Tranh chấp, nhắc thu, công nợ: luôn treo dưới đơn → đọc được khi đọc được đơn (lib/access) + có quyền nghiệp vụ. */
export function orderChildVisibilitySql(ctx: Ctx, alias: string, params: unknown[], perms: Permission[]): string {
  if (!hasAny(ctx, ...perms)) return "false";
  const ord = orderVisibilitySql(ctx, "oc_o", params);
  return `EXISTS (SELECT 1 FROM orders oc_o WHERE oc_o.id = ${alias}.order_id AND ${ord})`;
}

/** Đọc quyền đối soát (sao kê, phiên đối soát, ngoại lệ, payout): chỉ vai trò phạm vi pháp nhân có quyền tài chính tương ứng. */
export function requireFinanceRead(ctx: Ctx) {
  if (!hasAny(ctx, "reconcile.run", "reconcile.approve", "exception.manage", "statement.import")) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền xem đối soát");
  if (ctx.scope !== "legal_entity") throw new DomainError("SCOPE_DENIED", "Đối soát chỉ dành cho vai trò có phạm vi pháp nhân");
}

export function assertLegalEntity(ctx: Ctx, le: string | null | undefined): string {
  if (le) {
    if (!ctx.inLegalEntity(le)) throw new DomainError("NOT_FOUND", "Pháp nhân ngoài phạm vi của bạn");
    return le;
  }
  if (ctx.legalEntityIds.length === 1) return ctx.legalEntityIds[0];
  throw new DomainError("VALIDATION_FAILED", "Chọn pháp nhân", { fieldErrors: { legal_entity_id: "Bắt buộc khi bạn phụ trách nhiều pháp nhân" } });
}

/** Ngày theo timezone doanh nghiệp từ thời điểm ISO. */
export function businessDate(ctx: Ctx, isoAt: string): string {
  const tz = ctx.setting("business_timezone", ctx.tenant.timezone);
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(isoAt));
}

/** Chuỗi thời gian an toàn cho văn bản thuần (nội dung ngân hàng/khách là dữ liệu không tin cậy). */
export function plain(v: unknown, max = 500): string | null {
  if (v === null || v === undefined) return null;
  return String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").slice(0, max);
}
