/**
 * G5 dùng chung: nhãn trạng thái, áp kết quả từ hệ thống hoá đơn / LMS-vận hành (dùng cho lệnh gửi, tra soát và webhook),
 * kết xuất tài liệu mô phỏng (hoá đơn XML/PDF, hợp đồng) cho cả nhân viên lẫn cổng khách.
 * Mọi hàm nhận `q` (transaction đã đặt tenant): gọi được trong ctx.tx, consumer outbox và processor webhook.
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { D, assertTransition, dsum, localParts, newId, renderClause } from "@taki/domain";
import { contentHash } from "@taki/domain/server";
import { writeAudit, writeOutbox } from "@taki/runtime";
import { iso, money } from "../../http";

export interface Actor {
  id: string;
  name: string | null;
  type: "user" | "agent" | "system";
}

export interface WriteMeta {
  tenantId: string;
  at: string;
  traceId: string;
  actor: Actor;
}

// ---------------------------------------------------------------- Nhãn

export const INVOICE_KIND_LABEL: Record<string, string> = { original: "Hoá đơn gốc", adjustment: "Hoá đơn điều chỉnh", replacement: "Hoá đơn thay thế" };

/** Cột "Trạng thái" M26: trạng thái phát hành nhìn từ nguồn có thẩm quyền (không tự suy "đã phát hành"). */
export const INVOICE_ISSUE_LABEL: Record<string, string> = {
  draft: "Nháp",
  needs_info: "Chưa phát hành",
  pending_accounting: "Chờ kế toán",
  submitted: "Đã gửi, chờ nguồn xác nhận",
  unknown: "Chưa rõ kết quả · cần tra soát",
  issued: "Có chứng từ",
  failed: "Chưa phát hành được",
  cancelled: "Đã huỷ"
};

export const INVOICE_TONE: Record<string, string> = { draft: "neutral", needs_info: "warning", pending_accounting: "pending", submitted: "pending", unknown: "warning", issued: "success", failed: "danger", cancelled: "neutral" };

export const MISSING_FIELD_LABEL: Record<string, string> = {
  "buyer.legal_name": "Tên pháp lý bên mua",
  "buyer.tax_code": "Mã số thuế bên mua",
  "buyer.address": "Địa chỉ bên mua",
  "buyer.invoice_email": "Email nhận hoá đơn",
  lines: "Dòng hàng",
  related_invoice: "Hoá đơn gốc đã phát hành (để điều chỉnh/thay thế)"
};

/** Cột "Nội dung" M26. */
export function invoiceContentLabel(kind: string, status: string): string {
  if (status === "issued") return "Đã nhận từ nguồn";
  if (status === "needs_info") return "Bổ sung thông tin";
  if (status === "unknown") return "Chờ tra soát nguồn";
  if (kind === "adjustment") return "Yêu cầu điều chỉnh";
  if (kind === "replacement") return "Yêu cầu thay thế";
  return "Yêu cầu phát hành";
}

/** Cột "Thực hiện" M27 (nhãn theo ảnh mẫu). */
export const FULFILLMENT_LABEL: Record<string, string> = {
  not_eligible: "Đang chặn",
  ready: "Sẵn sàng",
  sent: "Đã gửi",
  unknown: "Chưa rõ kết quả",
  accepted: "Đã tiếp nhận",
  in_progress: "Đang triển khai",
  completed: "Hoàn tất",
  failed: "Lỗi bàn giao",
  cancelled: "Đã huỷ"
};

export const FULFILLMENT_TONE: Record<string, string> = { not_eligible: "warning", ready: "info", sent: "pending", unknown: "warning", accepted: "info", in_progress: "info", completed: "success", failed: "danger", cancelled: "neutral" };

export const TARGET_LABEL: Record<string, string> = { lms: "LMS (quyền học)", operations: "Vận hành" };

/** Ngày kinh doanh theo múi giờ doanh nghiệp (consumer/processor không có ctx). */
export async function tenantToday(q: Queryable, tenantId: string, at: string): Promise<string> {
  const t = (await q.query<{ timezone: string; settings: Record<string, unknown> | null }>("SELECT timezone, settings FROM tenants WHERE id = $1", [tenantId])).rows[0];
  const tz = (t?.settings?.business_timezone as string | undefined) || t?.timezone || "Asia/Ho_Chi_Minh";
  return localParts(new Date(at), tz).date;
}

/** Tiền tố mã khi pháp nhân chưa có dãy số riêng (không trùng giữa các pháp nhân). */
export async function legalEntityCode(q: Queryable, le: string): Promise<string> {
  return (await q.query<{ code: string }>("SELECT code FROM legal_entities WHERE id = $1", [le])).rows[0]?.code ?? "LE";
}

// ---------------------------------------------------------------- Hoá đơn

export interface InvoiceRequestRow {
  id: string;
  code: string;
  order_id: string;
  legal_entity_id: string;
  kind: string;
  related_invoice_id: string | null;
  status: string;
  version: number;
  provider_request_key: string;
  lines_snapshot: any;
  buyer_snapshot: any;
  tax_snapshot: any;
  dataset: string;
}

/** Số hoá đơn mô phỏng suy từ mã yêu cầu (tất định: gửi lại cùng khoá không làm nhảy số). */
export function simulatedInvoiceNumber(code: string): { external_id: string; invoice_no: string; series: string } {
  const digits = code.replace(/\D/g, "") || "0";
  return { external_id: `SBX-INV-${code}`, invoice_no: `DEMO-${digits.padStart(7, "0")}`, series: "DEMO" };
}

export function linesTotal(lines: any[]): { net: string | null; tax: string | null; total: string | null } {
  if (!Array.isArray(lines) || !lines.length) return { net: null, tax: null, total: null };
  if (lines.some((l) => l.amount !== undefined && l.amount !== null)) {
    const t = dsum(lines.map((l) => String(l.amount ?? l.total ?? "0")));
    return { net: null, tax: null, total: money(t.toFixed(2)) };
  }
  if (lines.some((l) => l.tax_state === "unknown" || l.total === null || l.total === undefined)) return { net: money(dsum(lines.map((l) => String(l.net ?? "0"))).toFixed(2)), tax: null, total: null };
  return {
    net: money(dsum(lines.map((l) => String(l.net ?? "0"))).toFixed(2)),
    tax: money(dsum(lines.map((l) => String(l.tax_amount ?? "0"))).toFixed(2)),
    total: money(dsum(lines.map((l) => String(l.total ?? "0"))).toFixed(2))
  };
}

/**
 * Ghi kết quả phát hành từ nguồn (mô phỏng): MỘT hoá đơn cho một yêu cầu. Gọi lặp (tra soát + webhook trùng) không tạo bản thứ hai:
 * đã có chứng từ của yêu cầu → giữ nguyên; trùng (provider, external_id) → dùng bản có sẵn (AC31).
 */
export async function applyInvoiceIssued(q: Queryable, m: WriteMeta, req: InvoiceRequestRow, src: { external_id: string; invoice_no: string | null; series: string | null; issued_at: string | null }): Promise<{ document_id: string; created: boolean }> {
  const existing = (await q.query<{ id: string }>("SELECT id FROM invoice_documents WHERE invoice_request_id = $1 AND status <> 'cancelled' ORDER BY received_at LIMIT 1", [req.id])).rows[0];
  if (existing && req.status === "issued") return { document_id: existing.id, created: false };
  let docId = existing?.id ?? null;
  let created = false;
  if (!docId) {
    const id = newId("invdoc");
    const ins = await q.query<{ id: string }>(
      "INSERT INTO invoice_documents (id, tenant_id, invoice_request_id, provider, external_id, invoice_no, series, status, issued_at, xml_document_id, pdf_document_id, is_simulated, received_at) VALUES ($1,$2,$3,'invoice_sandbox',$4,$5,$6,'issued',$7,$8,$9,true,$10) ON CONFLICT (provider, external_id) DO NOTHING RETURNING id",
      [id, m.tenantId, req.id, src.external_id, src.invoice_no, src.series, src.issued_at ?? m.at, `doc_${id}_xml`, `doc_${id}_pdf`, m.at]
    );
    if (ins.rows[0]) {
      docId = id;
      created = true;
      for (const fmt of ["xml", "pdf"] as const) {
        await q.query(
          "INSERT INTO documents (id, tenant_id, legal_entity_id, kind, object_type, object_id, file_name, mime, size_bytes, sha256, storage_key, scan_status, quarantined, legal_hold, retention_policy, is_simulated, uploaded_by, created_at) VALUES ($1,$2,$3,$4,'invoice_document',$5,$6,$7,$8,$9,$10,'clean',false,false,$11,true,NULL,$12)",
          [`doc_${id}_${fmt}`, m.tenantId, req.legal_entity_id, fmt === "xml" ? "invoice_xml" : "invoice_pdf", id, `${src.invoice_no ?? src.external_id}.${fmt}`, fmt === "xml" ? "application/xml" : "application/pdf", fmt === "xml" ? 9_000 : 41_000, contentHash({ external_id: src.external_id, invoice_no: src.invoice_no, fmt }), `generated:invoice:${id}:${fmt}`, "Theo cấu hình lưu trữ của kế toán", m.at]
        );
      }
    } else {
      docId = (await q.query<{ id: string }>("SELECT id FROM invoice_documents WHERE provider = 'invoice_sandbox' AND external_id = $1", [src.external_id])).rows[0]?.id ?? null;
      if (!docId) throw new DomainError("CONFLICT", "Không xác định được chứng từ từ nguồn");
    }
  }
  if (req.status !== "issued") {
    assertTransition("invoice_request", req.status === "failed" ? "unknown" : req.status, "issued");
    await q.query("UPDATE invoice_requests SET status = 'issued', last_checked_at = $2, failure_reason = NULL, version = version + 1 WHERE id = $1", [req.id, m.at]);
    if (req.related_invoice_id && (req.kind === "adjustment" || req.kind === "replacement")) {
      await q.query("UPDATE invoice_documents SET status = $2 WHERE id = $1 AND status = 'issued'", [req.related_invoice_id, req.kind === "adjustment" ? "adjusted" : "replaced"]);
    }
    await writeAudit(q, { tenant_id: m.tenantId, legal_entity_id: req.legal_entity_id, actor_id: m.actor.id, actor_name: m.actor.name, actor_type: m.actor.type, action: "invoice.issued", object_type: "invoice_request", object_id: req.id, summary: `${req.code}: nhận kết quả phát hành từ nguồn (MÔ PHỎNG) số ${src.invoice_no ?? src.external_id}`, before: { status: req.status }, after: { status: "issued", external_id: src.external_id, invoice_no: src.invoice_no }, trace_id: m.traceId, at: m.at });
    await writeOutbox(q, { tenant_id: m.tenantId, legal_entity_id: req.legal_entity_id, aggregate_type: "invoice_request", aggregate_id: req.id, aggregate_version: req.version + 1, type: "InvoiceIssued", payload: { invoice_request_id: req.id, code: req.code, order_id: req.order_id, invoice_document_id: docId, external_id: src.external_id, invoice_no: src.invoice_no, is_simulated: true }, correlation_id: m.traceId, actor_ref: m.actor.id, at: m.at });
  }
  return { document_id: docId!, created };
}

export async function markInvoiceFailed(q: Queryable, m: WriteMeta, req: InvoiceRequestRow, reason: string, action: string) {
  assertTransition("invoice_request", req.status, "failed");
  await q.query("UPDATE invoice_requests SET status = 'failed', failure_reason = $2, last_checked_at = $3, version = version + 1 WHERE id = $1", [req.id, reason.slice(0, 500), m.at]);
  await writeAudit(q, { tenant_id: m.tenantId, legal_entity_id: req.legal_entity_id, actor_id: m.actor.id, actor_name: m.actor.name, actor_type: m.actor.type, action, object_type: "invoice_request", object_id: req.id, summary: `${req.code}: ${reason}`, before: { status: req.status }, after: { status: "failed" }, trace_id: m.traceId, at: m.at });
}

// ---------------------------------------------------------------- Bàn giao

export interface FulfillmentRow {
  id: string;
  code: string;
  order_id: string;
  order_version: number;
  legal_entity_id: string;
  target: "lms" | "operations";
  status: string;
  version: number;
  request_key: string;
  external_id: string | null;
  accepted_at: string | null;
  requested_by: string;
  dataset: string;
}

const FUL_RANK: Record<string, number> = { ready: 0, sent: 1, unknown: 1, failed: 1, accepted: 2, in_progress: 3, completed: 4, cancelled: 9 };

/** Áp trạng thái hệ thống đích (chỉ tiến; không lùi theo thời điểm đến). Trả nhãn kết quả. */
export async function applyFulfillmentState(q: Queryable, m: WriteMeta, f: FulfillmentRow, next: "accepted" | "in_progress" | "completed" | "failed", src: { external_id?: string | null; at?: string | null; error?: string | null }): Promise<string> {
  if (f.status === "cancelled") return "ignored_cancelled";
  if (next === "failed") {
    if (["completed"].includes(f.status)) return "ignored_stale";
    if (f.status === "failed") return "duplicate";
    assertTransition("fulfillment", f.status, "failed");
    await q.query("UPDATE fulfillment_requests SET status = 'failed', error = $2, last_checked_at = $3, version = version + 1 WHERE id = $1", [f.id, (src.error ?? "Hệ thống đích báo lỗi").slice(0, 500), m.at]);
    await writeAudit(q, { tenant_id: m.tenantId, legal_entity_id: f.legal_entity_id, actor_id: m.actor.id, actor_name: m.actor.name, actor_type: m.actor.type, action: "fulfillment.failed", object_type: "fulfillment_request", object_id: f.id, summary: `${f.code}: hệ thống đích báo lỗi (${src.error ?? "không rõ"})`, before: { status: f.status }, after: { status: "failed" }, trace_id: m.traceId, at: m.at });
    await writeOutbox(q, { tenant_id: m.tenantId, legal_entity_id: f.legal_entity_id, aggregate_type: "fulfillment_request", aggregate_id: f.id, aggregate_version: f.version + 1, type: "FulfillmentFailed", payload: { fulfillment_request_id: f.id, order_id: f.order_id, order_version: f.order_version, code: f.code }, correlation_id: m.traceId, actor_ref: m.actor.id, at: m.at });
    return "applied";
  }
  if ((FUL_RANK[f.status] ?? 0) >= FUL_RANK[next] && f.status !== "failed") return "duplicate";
  // Đi qua từng bước của máy trạng thái (sent/unknown → accepted → in_progress/completed)
  let cur = f.status;
  if (cur === "failed") cur = "unknown"; // tra soát thấy đã nhận sau khi báo lỗi tạm: chỉ khi nguồn khẳng định
  const steps: string[] = [];
  if (FUL_RANK[cur] < 2) steps.push("accepted");
  if (next === "in_progress" && cur !== "in_progress") steps.push("in_progress");
  if (next === "completed") steps.push("completed");
  for (const s of steps) {
    assertTransition("fulfillment", cur, s);
    cur = s;
  }
  const acceptedAt = f.accepted_at ?? src.at ?? m.at;
  await q.query(
    "UPDATE fulfillment_requests SET status = $2, external_id = COALESCE(external_id, $3), accepted_at = COALESCE(accepted_at, $4), completed_at = CASE WHEN $2 = 'completed' THEN COALESCE(completed_at, $5) ELSE completed_at END, error = NULL, last_checked_at = $5, version = version + 1 WHERE id = $1",
    [f.id, cur, src.external_id ?? null, acceptedAt, m.at]
  );
  await writeAudit(q, { tenant_id: m.tenantId, legal_entity_id: f.legal_entity_id, actor_id: m.actor.id, actor_name: m.actor.name, actor_type: m.actor.type, action: `fulfillment.${cur}`, object_type: "fulfillment_request", object_id: f.id, summary: `${f.code}: hệ thống đích xác nhận ${FULFILLMENT_LABEL[cur]?.toLowerCase() ?? cur}${src.external_id ? ` (${src.external_id})` : ""}`, before: { status: f.status }, after: { status: cur, external_id: src.external_id ?? f.external_id }, trace_id: m.traceId, at: m.at });
  const type = cur === "completed" ? "FulfillmentCompleted" : "FulfillmentAccepted";
  await writeOutbox(q, { tenant_id: m.tenantId, legal_entity_id: f.legal_entity_id, aggregate_type: "fulfillment_request", aggregate_id: f.id, aggregate_version: f.version + 1, type, payload: { fulfillment_request_id: f.id, order_id: f.order_id, order_version: f.order_version, code: f.code, status: cur, external_id: src.external_id ?? f.external_id }, correlation_id: m.traceId, actor_ref: m.actor.id, at: m.at });
  return "applied";
}

// ---------------------------------------------------------------- Kết xuất tài liệu mô phỏng

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Hoá đơn mô phỏng (XML hoặc bản đọc). Ghi rõ MÔ PHỎNG: không phải hoá đơn có giá trị, không thay hoá đơn chính thức. */
export async function renderInvoiceDocument(q: Queryable, doc: { object_id: string; kind: string; file_name: string; sha256: string }): Promise<{ mime: string; body: string }> {
  const r = (await q.query<any>(
    `SELECT d.external_id, d.invoice_no, d.series, d.status, d.issued_at, d.is_simulated, r.code, r.kind, r.buyer_snapshot, r.lines_snapshot, r.tax_snapshot, o.code AS order_code, le.name AS seller
     FROM invoice_documents d JOIN invoice_requests r ON r.id = d.invoice_request_id JOIN orders o ON o.id = r.order_id JOIN legal_entities le ON le.id = r.legal_entity_id WHERE d.id = $1`,
    [doc.object_id]
  )).rows[0];
  if (!r) throw new DomainError("NOT_FOUND");
  const lines: any[] = Array.isArray(r.lines_snapshot) ? r.lines_snapshot : [];
  const tot = linesTotal(lines);
  const b = r.buyer_snapshot ?? {};
  if (doc.kind === "invoice_xml") {
    const body = [
      `<?xml version="1.0" encoding="UTF-8"?>`,
      `<!-- MÔ PHỎNG: tệp minh hoạ từ môi trường hoá đơn sandbox. Không phải hoá đơn điện tử có giá trị pháp lý hay kế toán. -->`,
      `<HoaDonMoPhong>`,
      `  <MoPhong>true</MoPhong>`,
      `  <MaNguon>${esc(r.external_id)}</MaNguon>`,
      `  <KyHieu>${esc(r.series)}</KyHieu>`,
      `  <SoHoaDon>${esc(r.invoice_no)}</SoHoaDon>`,
      `  <Loai>${esc(INVOICE_KIND_LABEL[r.kind] ?? r.kind)}</Loai>`,
      `  <TrangThaiNguon>${esc(r.status)}</TrangThaiNguon>`,
      `  <ThoiDiemNguonXacNhan>${esc(iso(r.issued_at))}</ThoiDiemNguonXacNhan>`,
      `  <YeuCau>${esc(r.code)}</YeuCau><DonHang>${esc(r.order_code)}</DonHang>`,
      `  <NguoiBan>${esc(r.seller)}</NguoiBan>`,
      `  <NguoiMua><Ten>${esc(b.legal_name)}</Ten><MST>${esc(b.tax_code)}</MST><DiaChi>${esc(b.address)}</DiaChi></NguoiMua>`,
      `  <DongHang>`,
      ...lines.map((l, i) => `    <Dong stt="${i + 1}"><Ten>${esc(l.name)}</Ten><SoLuong>${esc(l.quantity)}</SoLuong><DonGia>${esc(l.unit_price)}</DonGia><ThanhTien>${esc(l.net ?? l.amount)}</ThanhTien><ThueSuat>${esc(l.tax_rate)}</ThueSuat><TienThue>${esc(l.tax_amount)}</TienThue><TongCong>${esc(l.total ?? l.amount)}</TongCong></Dong>`),
      `  </DongHang>`,
      `  <TongTien>${esc(tot.total)}</TongTien>`,
      `</HoaDonMoPhong>`
    ].join("\n");
    return { mime: "application/xml; charset=utf-8", body };
  }
  const body = [
    "BẢN MÔ PHỎNG · KHÔNG PHẢI HOÁ ĐƠN ĐIỆN TỬ CÓ GIÁ TRỊ",
    "Trạng thái chính thức chỉ lấy từ hệ thống hoá đơn có thẩm quyền khi đã kết nối thật.",
    "",
    `Số hoá đơn (nguồn mô phỏng): ${r.invoice_no ?? "chưa có"} · Ký hiệu ${r.series ?? "chưa có"} · Mã nguồn ${r.external_id}`,
    `Loại: ${INVOICE_KIND_LABEL[r.kind] ?? r.kind} · Yêu cầu ${r.code} · Đơn ${r.order_code}`,
    `Người bán: ${r.seller}`,
    `Người mua: ${b.legal_name ?? "chưa có"} · MST ${b.tax_code ?? "chưa có"} · ${b.address ?? ""}`,
    "",
    ...lines.map((l, i) => `${i + 1}. ${l.name} · ${l.quantity ?? ""} × ${l.unit_price ?? ""} · thành tiền ${l.net ?? l.amount ?? ""} · thuế ${l.tax_amount ?? "chưa xác định"} · cộng ${l.total ?? l.amount ?? ""}`),
    "",
    `Tổng cộng: ${tot.total ?? "chưa xác định"} VND`,
    `Hash tệp: ${doc.sha256}`
  ].join("\n");
  return { mime: "text/plain; charset=utf-8", body };
}

/** Hợp đồng (bản kết xuất/bản đã ký) cho cổng khách: nội dung điều khoản đã điền, ghi rõ MÔ PHỎNG. */
export async function renderContractForPortal(q: Queryable, doc: { kind: string; object_type: string; object_id: string; file_name: string; sha256: string }): Promise<{ mime: string; body: string }> {
  const versionId = doc.object_type === "contract_version" ? doc.object_id : (await q.query<{ contract_version_id: string }>("SELECT contract_version_id FROM signature_envelopes WHERE id = $1", [doc.object_id])).rows[0]?.contract_version_id;
  const v = versionId ? (await q.query<any>("SELECT v.version, v.content, v.content_hash, c.code, c.title FROM contract_versions v JOIN contracts c ON c.id = v.contract_id WHERE v.id = $1", [versionId])).rows[0] : null;
  if (!v) throw new DomainError("NOT_FOUND");
  const content = v.content ?? {};
  const vars: Record<string, string | null> = content.variables ?? {};
  const clauses: any[] = Array.isArray(content.clauses) ? content.clauses : [];
  const body = [
    `TÀI LIỆU MÔ PHỎNG · ${v.code} v${v.version} · ${v.title}`,
    doc.kind === "signed_file" ? "Bản đã ký trong môi trường ký mô phỏng (không có giá trị pháp lý)." : "Bản kết xuất để xem/ký (môi trường mô phỏng).",
    "",
    ...clauses.flatMap((c) => [String(c.title ?? ""), renderClause(String(c.text ?? ""), vars), ""]),
    `Hash nội dung: ${v.content_hash}`,
    `Hash tệp: ${doc.sha256}`
  ].join("\n");
  return { mime: "text/plain; charset=utf-8", body };
}

/** So sánh số tiền chuỗi (không qua số thực). */
export function gte(a: string | null | undefined, b: string | null | undefined): boolean {
  return D(a ?? "0").gte(D(b ?? "0"));
}

