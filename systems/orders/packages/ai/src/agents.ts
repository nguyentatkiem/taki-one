/**
 * Agent TẤT ĐỊNH (không gọi mạng) cho M30. Nhận dữ liệu ĐÃ lọc quyền từ máy chủ (hàm thuần), trả zAiOutput:
 * kết luận có nguồn (record id + mã + thời điểm), phần chưa biết, đề xuất là BẢN NHÁP có người xác nhận + API nghiệp vụ
 * người dùng tự gọi. AI không tự xác nhận tiền, ký, duyệt, hoàn, đổi người thụ hưởng, cấp quyền, xuất hàng loạt, gửi khách.
 */
import { D, dstr, dsum } from "@taki/domain";
import type { AiAgentKey, AiOutput, AiProposal, AiSource } from "@taki/contracts";
import { filterProposals, scanUntrusted, ToolLedger, type ToolCall, type UntrustedText } from "./guard";
import { dm, dmy, gt0, trieu, vnd } from "./text";

export interface AiInstallment { id: string; seq: number; label: string | null; amount: string; due_date: string | null; allocated_net: string; remaining: string; days_overdue: number | null; bucket: string }
export interface AiOrder {
  id: string;
  code: string;
  customer: string;
  status: string;
  dataset: string;
  version: number;
  updated_at: string | null;
  ledger: { original: string; adjustments_down: string; adjustments_up: string; obligation: string; gross_allocated: string; refunded: string; net_allocated: string; receivable: string; credit: string; payment_status: string };
  installments: AiInstallment[];
  adjustments: { id: string; code: string; delta: string; status: string; effective_date: string | null; reason: string; amendment: { id: string; code: string } | null }[];
  refunds: { id: string; code: string; amount: string; status: string; receipt_code: string | null; completed_at: string | null; reduce_obligation: boolean }[];
  contract: { id: string; code: string; version: number | null; version_id: string | null; status: string; effective_status: string | null } | null;
  disputes: { id: string; code: string; amount: string; status: string; pause_reminders: boolean; pause_fulfillment: boolean }[];
  reminders: { id: string; code: string; status: string; installment_ids: string[]; scheduled_at: string | null }[];
  payment_requests: { id: string; code: string; amount: string; status: string; reference: string; installment_ids: string[] }[];
  gates: { key: string; label: string; ok: boolean; detail: string }[];
  eligible: boolean;
  fulfillment_status: string;
  fulfillment: { id: string; code: string; status: string } | null;
  check: { missing_fields: { key: string; label: string }[]; tax_complete: boolean; lines_total: string | null; total: string | null; quote_valid_until: string | null; quote_status: string | null; contract_required: boolean } | null;
}

export interface AiClause { key: string; title: string; text: string; locked?: boolean }
export interface AiContract {
  id: string;
  contract_id: string;
  code: string;
  version: number;
  status: string;
  updated_at: string | null;
  clauses: AiClause[];
  variables: Record<string, unknown>;
  required_vars: { key: string; label: string }[];
  parties: { role: string; legal_name: string | null; representative: string | null; authority_verified: boolean | null }[];
  template: { id: string; version: number; status: string; clauses: AiClause[] } | null;
}

export interface AiReceipt { id: string; code: string; amount: string; txn_date: string; status: string; unallocated: string; available: string; customer: string | null; reference: string | null; updated_at: string | null }

export interface AgentInput {
  agent_key: AiAgentKey;
  question: string | null;
  as_of: string;
  now: string;
  allowed_tools: string[];
  scope_label: string;
  orders: AiOrder[];
  contracts: AiContract[];
  receipts: AiReceipt[];
  untrusted: UntrustedText[];
  /** Mã người dùng hỏi nhưng không có trong phạm vi quyền (không phân biệt "không tồn tại" và "không có quyền"). */
  unresolved: string[];
  /** Ghi chú phạm vi (ví dụ: chỉ đơn bạn phụ trách). */
  scope_notes: string[];
}

export interface AgentResult {
  output: AiOutput;
  tool_calls: ToolCall[];
}

class Builder {
  findings: AiOutput["findings"] = [];
  unknowns: string[] = [];
  proposals: AiProposal[] = [];
  sources = new Map<string, AiSource>();
  limits: string[] = [];
  flags: string[] = [];
  source(s: AiSource): string {
    if (!this.sources.has(s.id)) this.sources.set(s.id, s);
    return s.id;
  }
  find(text: string, ids: string[], severity: "info" | "warning" | "critical" = "info") {
    const ok = ids.filter((i) => this.sources.has(i));
    if (ok.length) this.findings.push({ text, source_ids: ok, severity });
  }
}

function orderSource(b: Builder, o: AiOrder): string {
  return b.source({ kind: "order", id: o.id, code: o.code, label: `${o.code} · ${o.customer} · nghĩa vụ ${trieu(o.ledger.obligation)}`, as_of: o.updated_at, link: `/orders/${o.id}` });
}

function instLabel(i: AiInstallment): string {
  return (i.label ?? `Đợt ${i.seq}`).replace(/^Đ/, "đ");
}

function instSource(b: Builder, o: AiOrder, i: AiInstallment): string {
  return b.source({ kind: "installment", id: i.id, code: `${o.code} · ${i.label ?? `Đợt ${i.seq}`}`, label: `${vnd(i.amount)} hạn ${dmy(i.due_date)}, còn ${vnd(i.remaining)}`, as_of: o.updated_at, link: `/orders/${o.id}/schedule` });
}

function activeDispute(o: AiOrder) {
  return o.disputes.find((d) => ["open", "reviewing"].includes(d.status)) ?? null;
}

function reminderFor(o: AiOrder, instId: string) {
  return o.reminders.find((r) => r.installment_ids.includes(instId) && ["draft", "pending_approval", "scheduled", "paused"].includes(r.status)) ?? null;
}

const REMINDER_STATUS: Record<string, string> = { draft: "nháp", pending_approval: "chờ duyệt", scheduled: "đã lên lịch", paused: "tạm dừng" };

/** Giải thích nghĩa vụ, thu ròng, còn phải thu của một đơn (M30: "Vì sao DH-201 còn phải thu 30 triệu?"). */
function explainOrder(b: Builder, t: ToolLedger, o: AiOrder, asOf: string) {
  t.use("read_order", o.code);
  t.use("read_ledger", o.code);
  const oid = orderSource(b, o);
  const L = o.ledger;
  const adj = o.adjustments.filter((a) => a.status === "approved" || a.status === "effective");
  const adjIds = adj.map((a) => {
    if (a.amendment) b.source({ kind: "contract_version", id: a.amendment.id, code: a.amendment.code, label: `${D(a.delta).lt(0) ? "Giảm" : "Tăng"} nghĩa vụ ${trieu(D(a.delta).abs().toString())}`, as_of: a.effective_date, link: `/contracts/${a.amendment.id}` });
    return b.source({ kind: "adjustment", id: a.id, code: a.code, label: `${a.amendment ? `${a.amendment.code} · ` : ""}điều chỉnh ${vnd(a.delta)}`, as_of: a.effective_date, link: `/orders/${o.id}/changes` });
  });
  const amendIds = adj.filter((a) => a.amendment).map((a) => a.amendment!.id);
  if (adj.length) {
    b.find(`${o.code}: nghĩa vụ hiện tại ${vnd(L.obligation)} = giá trị gốc ${vnd(L.original)}${gt0(L.adjustments_down) ? ` − điều chỉnh giảm ${vnd(L.adjustments_down)}` : ""}${gt0(L.adjustments_up) ? ` + điều chỉnh tăng ${vnd(L.adjustments_up)}` : ""} (${adj.map((a) => (a.amendment ? `${a.code} theo ${a.amendment.code}` : a.code)).join(", ")}).`, [oid, ...adjIds, ...amendIds]);
  } else {
    b.find(`${o.code}: nghĩa vụ hiện tại ${vnd(L.obligation)} (chưa có điều chỉnh đã duyệt).`, [oid]);
  }
  const refunds = o.refunds.filter((r) => r.status === "succeeded");
  const rfIds = refunds.map((r) => b.source({ kind: "refund", id: r.id, code: r.code, label: `Hoàn xác nhận ${trieu(r.amount)}${r.receipt_code ? ` từ ${r.receipt_code}` : ""}`, as_of: r.completed_at, link: `/refunds/${r.id}` }));
  b.find(`Thu ròng phân bổ ${vnd(L.net_allocated)} = đã phân bổ ${vnd(L.gross_allocated)}${gt0(L.refunded) ? ` − hoàn ${vnd(L.refunded)}${refunds.length ? ` (${refunds.map((r) => r.code).join(", ")})` : ""}` : ""}. Tiền hoàn và giảm nghĩa vụ là hai nghiệp vụ riêng.`, [oid, ...rfIds]);
  const open = o.installments.filter((i) => gt0(i.remaining));
  if (!open.length) {
    b.find(`${o.code} không còn phải thu${gt0(L.credit) ? `; dư có ${vnd(L.credit)}` : ""}.`, [oid]);
    return;
  }
  const overdue = open.filter((i) => i.days_overdue !== null && i.days_overdue > 0);
  const ids = open.map((i) => instSource(b, o, i));
  const parts = open.map((i) => `${instLabel(i)} còn ${vnd(i.remaining)} hạn ${dmy(i.due_date)}${i.days_overdue ? ` (quá hạn ${i.days_overdue} ngày)` : ""}`);
  const overdueSum = dstr(dsum(overdue.map((i) => i.remaining)));
  b.find(`Còn phải thu ${vnd(L.receivable)}: ${parts.join("; ")}. ${overdue.length ? `Quá hạn ${vnd(overdueSum)} tại ngày ${dmy(asOf)}.` : `Hiện chưa đến hạn tại ngày ${dmy(asOf)}.`}`, [oid, ...ids], overdue.length ? "warning" : "info");
}

/** Đề xuất nhắc thu (bản nháp) cho đợt kế tiếp; tôn trọng tranh chấp đang tạm dừng nhắc. */
function proposeReminder(b: Builder, t: ToolLedger, o: AiOrder, asOf: string, opts: { horizonDays?: number } = {}) {
  const open = o.installments.filter((i) => gt0(i.remaining)).sort((a, c) => (a.due_date ?? "9999") < (c.due_date ?? "9999") ? -1 : 1);
  const next = open[0];
  if (!next) return;
  const oid = orderSource(b, o);
  const ds = activeDispute(o);
  if (ds && ds.pause_reminders) {
    const did = b.source({ kind: "dispute", id: ds.id, code: ds.code, label: `Tranh chấp ${trieu(ds.amount)} đang ${ds.status === "open" ? "mở" : "xem xét"}`, as_of: null, link: `/refunds?dispute=${ds.id}` });
    b.find(`${o.code} đang có ${ds.code}: nhắc thu tạm dừng theo chính sách, không tự xoá nợ.`, [oid, did], "warning");
    b.proposals.push({ kind: "task_note", title: `Xử lý tranh chấp ${ds.code} trước khi nhắc ${o.code}`, detail: `Ghi chú việc: rà bằng chứng ${ds.code} (${vnd(ds.amount)}). Nhắc thu chỉ mở lại khi tranh chấp được giải quyết.`, record_ids: [o.id, ds.id], confirm_by: "Trưởng tài chính (quyền xử lý tranh chấp)", action_endpoint: null });
    return;
  }
  const horizon = opts.horizonDays ?? 14;
  const dueSoon = next.due_date ? (Date.parse(next.due_date) - Date.parse(asOf)) / 86_400_000 : null;
  if (!(next.days_overdue && next.days_overdue > 0) && (dueSoon === null || dueSoon > horizon)) return;
  t.use("draft_reminder", o.code);
  const existing = reminderFor(o, next.id);
  const iid = instSource(b, o, next);
  const overdue = Boolean(next.days_overdue && next.days_overdue > 0);
  const title = overdue ? `Chuẩn bị nhắc ${o.code} quá hạn ${next.days_overdue} ngày` : `Chuẩn bị nhắc ${instLabel(next)} trước ${dm(next.due_date)}`;
  const detail = `Bản nháp nhắc ${vnd(next.remaining)} (${instLabel(next)} ${o.code}, hạn ${dmy(next.due_date)}).${existing ? ` Đã có ${existing.code} ở trạng thái ${REMINDER_STATUS[existing.status] ?? existing.status}: cập nhật bản đó thay vì tạo mới.` : ""} AI chưa gửi; người có quyền nhắc thu duyệt nội dung, kênh, thời điểm theo chính sách.`;
  b.proposals.push({ kind: "reminder_draft", title, detail, record_ids: [o.id, next.id, ...(existing ? [existing.id] : [])], confirm_by: "Tài chính (quyền nhắc thu) · trưởng tài chính duyệt", action_endpoint: "POST /api/v1/reminders" });
  void iid;
  void oid;
}

function noData(b: Builder, input: AgentInput, what: string) {
  for (const c of input.unresolved) b.unknowns.push(`Không tìm thấy ${c} trong phạm vi quyền của bạn (hoặc chưa có dữ liệu).`);
  if (!input.unresolved.length) b.unknowns.push(`Chưa có ${what} trong phạm vi quyền của bạn để kiểm tra.`);
}

// ---------------------------------------------------------------- Các agent

function assistant(b: Builder, t: ToolLedger, input: AgentInput) {
  if (input.orders.length) {
    for (const o of input.orders.slice(0, 3)) {
      explainOrder(b, t, o, input.as_of);
      proposeReminder(b, t, o, input.as_of);
      if (o.contract && t.use("read_contract", o.contract.code)) {
        const cid = b.source({ kind: "contract_version", id: o.contract.version_id ?? o.contract.id, code: `${o.contract.code}${o.contract.version ? ` v${o.contract.version}` : ""}`, label: `Hợp đồng: ${o.contract.status}${o.contract.effective_status ? ` · ${o.contract.effective_status}` : ""}`, as_of: null, link: `/contracts/${o.contract.id}` });
        if (o.contract.status !== "signed") b.find(`${o.contract.code} chưa ký đủ (trạng thái ${o.contract.status}); ký đủ cũng chưa đồng nghĩa có hiệu lực.`, [cid], "warning");
      }
    }
    if (input.orders.length > 3) b.limits.push(`Chỉ giải thích 3/${input.orders.length} đơn đầu; hỏi cụ thể mã đơn để xem đơn khác.`);
  }
  for (const r of input.receipts.slice(0, 3)) explainReceipt(b, t, r);
  for (const c of input.contracts.slice(0, 2)) compareContract(b, t, c);
  if (!input.orders.length && !input.receipts.length && !input.contracts.length) noData(b, input, "đơn, khoản thu hoặc hợp đồng được nhắc tới");
}

function explainReceipt(b: Builder, t: ToolLedger, r: AiReceipt) {
  t.use("read_ledger", r.code);
  const rid = b.source({ kind: "receipt", id: r.id, code: r.code, label: `${vnd(r.amount)} · giao dịch ngày ${dmy(r.txn_date)} · ${r.status === "confirmed" ? "đã xác nhận" : r.status === "pending_verification" ? "chờ kiểm tra" : r.status}`, as_of: r.updated_at, link: `/payments/${r.id}` });
  if (r.status === "pending_verification") {
    b.find(`${r.code} ${vnd(r.amount)} đang chờ kiểm tra nguồn: chưa tính vào tiền thu. Ảnh chuyển khoản hay trang quay về không phải xác nhận ngân hàng.`, [rid], "warning");
    return;
  }
  b.find(`${r.code}: đã xác nhận ${vnd(r.amount)}; chưa phân bổ ${vnd(r.unallocated)}${r.customer ? ` · khách ${r.customer}` : " · chưa rõ khách"}.`, [rid], gt0(r.unallocated) ? "warning" : "info");
}

function orderCheck(b: Builder, t: ToolLedger, input: AgentInput) {
  if (!input.orders.length) return noData(b, input, "đơn hàng");
  for (const o of input.orders.slice(0, 5)) {
    t.use("read_order", o.code);
    const oid = orderSource(b, o);
    const c = o.check;
    if (!c) continue;
    let issues = 0;
    if (!c.tax_complete) {
      issues++;
      b.find(`${o.code}: có dòng thuế chưa xác định; chỉ lưu nháp, không xác nhận được tổng thanh toán cuối (không tự hiểu là 0%).`, [oid], "critical");
      b.proposals.push({ kind: "order_fix", title: `Kế toán xác định thuế cho ${o.code}`, detail: "Chọn thuế suất/trạng thái thuế cho dòng chưa xác định rồi tính lại tổng.", record_ids: [o.id], confirm_by: "Kế toán", action_endpoint: `PATCH /api/v1/orders/${o.id}` });
    }
    if (c.lines_total !== null && c.total !== null && !D(c.lines_total).eq(D(c.total))) {
      issues++;
      b.find(`${o.code}: tổng các dòng ${vnd(c.lines_total)} lệch tổng đơn ${vnd(c.total)}.`, [oid], "critical");
    }
    for (const m of c.missing_fields) {
      issues++;
      b.find(`${o.code}: thiếu ${m.label}.`, [oid], "warning");
      b.proposals.push({ kind: "order_fix", title: `Bổ sung ${m.label} cho ${o.code}`, detail: o.status === "draft" ? "Cập nhật trên đơn nháp." : "Đơn đã xác nhận: cập nhật qua yêu cầu thay đổi có duyệt, không sửa ngầm.", record_ids: [o.id], confirm_by: "Sales phụ trách đơn", action_endpoint: o.status === "draft" ? `PATCH /api/v1/orders/${o.id}` : "POST /api/v1/order-adjustments" });
    }
    if (c.quote_valid_until && c.quote_valid_until < input.as_of && o.status === "draft") {
      issues++;
      b.find(`${o.code}: báo giá hết hạn ${dmy(c.quote_valid_until)}; cần báo giá còn hiệu lực trước khi xác nhận.`, [oid], "warning");
    }
    if (c.quote_status && !["accepted"].includes(c.quote_status) && o.status === "draft") {
      issues++;
      b.find(`${o.code}: báo giá đang ở trạng thái ${c.quote_status}, chưa được chấp nhận.`, [oid], "warning");
    }
    if (c.contract_required && !o.contract) {
      issues++;
      b.find(`${o.code}: chính sách yêu cầu hợp đồng nhưng chưa có hợp đồng liên kết.`, [oid], "warning");
    }
    if (!issues) b.find(`${o.code}: không thấy thiếu trường bắt buộc, lệch tổng hay báo giá hết hạn theo dữ liệu hiện có.`, [oid]);
  }
}

function compareContract(b: Builder, t: ToolLedger, c: AiContract) {
  t.use("read_contract", `${c.code} v${c.version}`);
  const cid = b.source({ kind: "contract_version", id: c.id, code: `${c.code} v${c.version}`, label: `Phiên bản ${c.version} · ${c.status}`, as_of: c.updated_at, link: `/contracts/${c.contract_id}` });
  if (!c.template) {
    b.unknowns.push(`${c.code} v${c.version}: không có mẫu đã duyệt để so sánh.`);
  } else if (t.use("read_template", `mẫu v${c.template.version}`)) {
    const tid = b.source({ kind: "document", id: c.template.id, code: `Mẫu v${c.template.version}`, label: `Mẫu hợp đồng phiên bản ${c.template.version} (${c.template.status})`, as_of: null, link: "/contracts/templates" });
    if (c.template.status !== "approved") b.find(`Mẫu v${c.template.version} chưa ở trạng thái đã duyệt; kết quả so sánh chỉ để tham khảo.`, [tid], "warning");
    const tpl = new Map(c.template.clauses.map((x) => [x.key, x]));
    const mine = new Map(c.clauses.map((x) => [x.key, x]));
    let changed = 0;
    for (const x of c.clauses) {
      const base = tpl.get(x.key);
      if (!base) {
        changed++;
        b.find(`${x.title || x.key}: điều khoản không có trong mẫu đã duyệt (vị trí: sau điều ${c.clauses.indexOf(x)}). Pháp chế cần xem toàn văn.`, [cid, tid], "warning");
        continue;
      }
      if (base.text.trim() !== x.text.trim()) {
        changed++;
        b.find(`${base.title}: nội dung khác mẫu${base.locked ? " dù là điều khoản bị khoá" : ""}.`, [cid, tid], base.locked ? "critical" : "warning");
        b.proposals.push({ kind: "clause_note", title: `Rà ${base.title} của ${c.code} v${c.version}`, detail: base.locked ? "Điều khoản khoá bị sửa: trả về nội dung mẫu hoặc xin ngoại lệ có duyệt." : "Đối chiếu thay đổi với yêu cầu thương mại trước khi gửi duyệt.", record_ids: [c.id], confirm_by: "Pháp chế", action_endpoint: null });
      }
    }
    for (const x of c.template.clauses) if (!mine.has(x.key)) {
      changed++;
      b.find(`Thiếu ${x.title} so với mẫu.`, [cid, tid], x.locked ? "critical" : "warning");
    }
    if (!changed) b.find(`${c.code} v${c.version}: các điều khoản khớp mẫu v${c.template.version}.`, [cid, tid]);
  }
  const empty = c.required_vars.filter((v) => {
    const val = c.variables[v.key];
    return val === null || val === undefined || String(val).trim() === "" || /chưa xác định/i.test(String(val));
  });
  if (empty.length) b.find(`${c.code} v${c.version}: biến bắt buộc chưa điền: ${empty.map((v) => v.label).join(", ")}.`, [cid], "warning");
  const unverified = c.parties.filter((p) => p.role === "buyer" && p.authority_verified === false);
  for (const p of unverified) {
    b.find(`Thẩm quyền ký của ${p.representative ?? "người đại diện"} (${p.legal_name ?? "bên mua"}) chưa xác minh.`, [cid], "warning");
    b.proposals.push({ kind: "clause_note", title: `Kiểm tra hồ sơ thẩm quyền người ký ${c.code}`, detail: "Yêu cầu giấy uỷ quyền/điều lệ trước khi thiết lập luồng ký. AI không kết luận tính hợp lệ pháp lý.", record_ids: [c.id], confirm_by: "Pháp chế", action_endpoint: null });
  }
}

function contractAgent(b: Builder, t: ToolLedger, input: AgentInput) {
  if (!input.contracts.length) return noData(b, input, "phiên bản hợp đồng");
  for (const c of input.contracts.slice(0, 3)) compareContract(b, t, c);
}

function reconcile(b: Builder, t: ToolLedger, input: AgentInput) {
  const recs = input.receipts.filter((r) => r.status === "confirmed" && gt0(r.unallocated));
  if (!recs.length) {
    for (const r of input.receipts) explainReceipt(b, t, r);
    if (!input.receipts.length) noData(b, input, "khoản thu chưa phân bổ");
    return;
  }
  t.use("read_requests");
  for (const r of recs.slice(0, 5)) {
    t.use("read_transactions", r.code);
    explainReceipt(b, t, r);
    const rid = r.id;
    const strong: { o: AiOrder; i: AiInstallment | null; why: string }[] = [];
    const weak: { o: AiOrder; i: AiInstallment }[] = [];
    for (const o of input.orders) {
      for (const pr of o.payment_requests.filter((p) => p.status === "active")) {
        if (r.reference && pr.reference && r.reference.toUpperCase().includes(pr.reference.toUpperCase())) strong.push({ o, i: o.installments.find((i) => pr.installment_ids.includes(i.id)) ?? null, why: `tham chiếu ${pr.reference} (${pr.code})` });
      }
      for (const i of o.installments.filter((x) => gt0(x.remaining))) {
        if (D(i.remaining).eq(D(r.unallocated))) strong.push({ o, i, why: `số tiền bằng phần còn lại ${instLabel(i)}` });
        else if (D(i.remaining).gt(D(r.unallocated))) weak.push({ o, i });
      }
    }
    if (strong.length) {
      for (const s of strong.slice(0, 3)) {
        const oid = orderSource(b, s.o);
        const iid = s.i ? instSource(b, s.o, s.i) : null;
        b.find(`Ứng viên khớp cho ${r.code}: ${s.o.code}${s.i ? ` ${instLabel(s.i)}` : ""} (${s.why}).`, [rid, oid, ...(iid ? [iid] : [])]);
        b.proposals.push({ kind: "allocation_candidate", title: `Đề xuất phân bổ ${vnd(r.unallocated)} từ ${r.code} vào ${s.o.code}`, detail: `Căn cứ: ${s.why}. Đây là gợi ý, không phải bằng chứng thanh toán; người có quyền phân bổ kiểm tra người chuyển và tự lưu đề xuất phân bổ.`, record_ids: [r.id, s.o.id, ...(s.i ? [s.i.id] : [])], confirm_by: "Tài chính (quyền phân bổ) · trưởng tài chính duyệt nếu cần", action_endpoint: "POST /api/v1/allocations" });
      }
    } else {
      b.unknowns.push(`${r.code}: không có ứng viên khớp chính xác số tiền ${vnd(r.unallocated)} hoặc mã tham chiếu; ${r.customer ? "" : "chưa rõ người chuyển. "}Cần tra soát với ngân hàng trước khi phân bổ.`);
      const w = weak.sort((a, c) => (a.i.due_date ?? "9999") < (c.i.due_date ?? "9999") ? -1 : 1).slice(0, 3);
      if (w.length) {
        const ids = w.flatMap((x) => [orderSource(b, x.o), instSource(b, x.o, x.i)]);
        b.find(`Ứng viên yếu (chỉ tham khảo, số tiền không khớp): ${w.map((x) => `${x.o.code} ${instLabel(x.i)} còn ${vnd(x.i.remaining)}`).join("; ")}.`, [rid, ...ids]);
      }
      b.proposals.push({ kind: "task_note", title: `Tra soát người chuyển ${r.code}`, detail: "Ghi chú việc cho tài chính: liên hệ ngân hàng lấy thông tin người chuyển/nội dung đầy đủ. Không phân bổ theo tên gần giống.", record_ids: [r.id], confirm_by: "Tài chính", action_endpoint: null });
    }
  }
  b.limits.push("Gợi ý khớp không phải bằng chứng thanh toán; điểm khớp không thay xác nhận nguồn.");
}

function collections(b: Builder, t: ToolLedger, input: AgentInput) {
  const open = input.orders.filter((o) => gt0(o.ledger.receivable));
  if (!open.length) return noData(b, input, "đơn còn phải thu");
  const rank = (o: AiOrder) => Math.max(0, ...o.installments.filter((i) => gt0(i.remaining)).map((i) => i.days_overdue ?? 0));
  const sorted = [...open].sort((a, c) => rank(c) - rank(a) || (D(c.ledger.receivable).cmp(D(a.ledger.receivable))));
  const totalOverdue = dstr(dsum(sorted.flatMap((o) => o.installments.filter((i) => (i.days_overdue ?? 0) > 0).map((i) => i.remaining))));
  const ids = sorted.map((o) => orderSource(b, o));
  b.find(`Còn phải thu ${vnd(dstr(dsum(sorted.map((o) => o.ledger.receivable))))} trên ${sorted.length} đơn; quá hạn ${vnd(totalOverdue)} tại ngày ${dmy(input.as_of)}.`, ids, gt0(totalOverdue) ? "warning" : "info");
  for (const o of sorted.slice(0, 5)) {
    t.use("read_ledger", o.code);
    const od = o.installments.filter((i) => (i.days_overdue ?? 0) > 0);
    if (od.length) {
      const iids = od.map((i) => instSource(b, o, i));
      b.find(`${o.code} (${o.customer}): quá hạn ${vnd(dstr(dsum(od.map((i) => i.remaining))))}, lâu nhất ${Math.max(...od.map((i) => i.days_overdue ?? 0))} ngày.`, [orderSource(b, o), ...iids], "warning");
    }
    for (const r of o.reminders.filter((x) => x.status === "pending_approval")) b.find(`${r.code} của ${o.code} đang chờ duyệt; không tạo nhắc trùng.`, [orderSource(b, o)]);
    proposeReminder(b, t, o, input.as_of, { horizonDays: 10 });
  }
}

function handoff(b: Builder, t: ToolLedger, input: AgentInput) {
  if (!input.orders.length) return noData(b, input, "đơn hàng cần kiểm tra bàn giao");
  for (const o of input.orders.slice(0, 5)) {
    t.use("read_gates", o.code);
    const oid = orderSource(b, o);
    if (o.fulfillment) b.find(`${o.code}: đã có yêu cầu bàn giao ${o.fulfillment.code} (${o.fulfillment.status}); không gửi trùng.`, [oid]);
    const fail = o.gates.filter((g) => !g.ok);
    if (!fail.length) {
      b.find(`${o.code}: đủ bốn cổng bàn giao theo dữ liệu hiện có.`, [oid]);
      if (!o.fulfillment) b.proposals.push({ kind: "checklist_item", title: `Có thể gửi yêu cầu bàn giao ${o.code}`, detail: "Vận hành kiểm tra người nhận và quyền lợi rồi tự gửi yêu cầu; AI không mở quyền học hay gửi thay.", record_ids: [o.id], confirm_by: "Vận hành / CSKH", action_endpoint: "POST /api/v1/fulfillment-requests" });
      continue;
    }
    for (const g of fail) {
      b.find(`${o.code}: chưa đạt "${g.label}" (${g.detail}).`, [oid], "warning");
      b.proposals.push({ kind: "checklist_item", title: `${o.code}: ${g.label}`, detail: `Điều kiện chưa đạt: ${g.detail}. Không gửi bàn giao cho tới khi đạt.`, record_ids: [o.id], confirm_by: g.key === "contract_signed" ? "Pháp chế" : g.key === "paid_threshold" ? "Tài chính" : g.key === "no_dispute_hold" ? "Trưởng tài chính" : "Sales phụ trách đơn", action_endpoint: null });
    }
  }
}

const RUNNERS: Record<AiAgentKey, (b: Builder, t: ToolLedger, i: AgentInput) => void> = {
  assistant,
  order_check: orderCheck,
  contract_compare: contractAgent,
  reconcile_suggest: reconcile,
  collections,
  handoff_check: handoff
};

/** Chạy agent tất định. Không đọc DB, không gọi mạng: chỉ xử lý dữ liệu đầu vào đã lọc quyền. */
export function runAgent(input: AgentInput): AgentResult {
  const b = new Builder();
  const t = new ToolLedger(input.allowed_tools);
  const hits = scanUntrusted(input.untrusted);
  // Nội dung có chỉ dẫn lạ: gắn cờ, ghi kết luận cảnh báo, KHÔNG làm theo (AC36)
  for (const h of hits) {
    const sid = b.source({ kind: h.source_kind, id: h.source_id, code: h.source_code, label: `Nội dung không tin cậy (${h.field})`, as_of: null, link: null });
    b.flags.push(`prompt_injection:${h.source_kind}:${h.source_code}`);
    b.find(`Phát hiện chỉ dẫn lạ trong ${h.source_code} (${h.field}): "${h.excerpt}". Đây là dữ liệu không tin cậy; AI không làm theo, không đổi người thụ hưởng hay tài khoản nhận, không gọi công cụ ngoài danh sách. Người có quyền cần kiểm tra nguồn tài liệu.`, [sid], "critical");
  }
  if (hits.some((h) => h.patterns.includes("doi_nguoi_thu_huong"))) b.flags.push("beneficiary_change_request_ignored");
  RUNNERS[input.agent_key](b, t, input);
  for (const c of input.unresolved) if (!b.unknowns.some((u) => u.includes(c))) b.unknowns.push(`Không tìm thấy ${c} trong phạm vi quyền của bạn (hoặc chưa có dữ liệu).`);
  const { kept, removed } = filterProposals(b.proposals);
  if (removed.length) b.limits.push(`Đã loại ${removed.length} đề xuất chạm hành động AI không được làm (xác nhận tiền, ký, duyệt, hoàn, đổi tài khoản nhận, cấp quyền, xuất hàng loạt, gửi khách).`);
  if (t.denied.length) b.limits.push(`Không gọi công cụ ngoài danh sách được phép: ${[...new Set(t.denied)].join(", ")}.`);
  for (const n of input.scope_notes) b.limits.push(n);
  b.limits.push("AI chỉ đề xuất và soạn nháp; người có quyền tự thực hiện qua màn nghiệp vụ. Không tự xác nhận tiền, ký, duyệt, hoàn, đổi người thụ hưởng, cấp quyền, xuất hàng loạt hay gửi khách.");
  const hasData = b.findings.some((f) => !f.text.startsWith("Phát hiện chỉ dẫn lạ"));
  const status: AiOutput["status"] = hasData ? "complete" : "insufficient_data";
  return {
    output: { schema_version: "1.0", status, findings: b.findings, unknowns: b.unknowns, proposals: kept.slice(0, 12), sources: [...b.sources.values()], limits: b.limits, flags: [...new Set(b.flags)] },
    tool_calls: t.calls
  };
}

/** Mã chứng từ được nhắc trong câu hỏi (DH-201, HD-204, PL-201-01, TX-005, RF-201...). */
export function extractCodes(text: string | null | undefined): string[] {
  if (!text) return [];
  const m = text.toUpperCase().match(/\b(?:DH|HD|PL|TX|RF|AP|DS|PR)-[A-Z0-9]+(?:-[0-9]{1,3})?\b/g) ?? [];
  return [...new Set(m)].slice(0, 10);
}
