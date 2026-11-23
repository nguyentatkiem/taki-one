/**
 * Điều kiện chuyển giai đoạn cơ hội (đặc tả mục 9, AC08): máy chủ kiểm tra; giao diện kéo thả chỉ là một cách gọi cùng API.
 * Mỗi giai đoạn cấu hình danh sách tiêu chí (entry_criteria). Thiếu tiêu chí → trả danh sách trường còn thiếu, không đổi giai đoạn.
 */
export const STAGE_CRITERIA = {
  next_action: "Có bước tiếp theo và hạn thực hiện",
  amount: "Có giá trị kỳ vọng (trước thuế)",
  expected_close_date: "Có ngày dự kiến chốt",
  need: "Đã ghi nhu cầu của khách",
  product_interest: "Đã chọn sản phẩm quan tâm",
  decision_maker: "Đã có người tham gia quyết định hoặc ghi rõ chưa xác định",
  valid_quote: "Có báo giá hợp lệ (được duyệt hoặc đã phát hành, còn hạn)",
  acceptance_evidence: "Có bằng chứng khách chấp nhận (báo giá đã chấp nhận hoặc bằng chứng được duyệt)"
} as const;

export type StageCriterion = keyof typeof STAGE_CRITERIA;

export interface OpportunityFacts {
  next_action: string | null;
  next_action_due_at: string | null;
  amount: string | null;
  expected_close_date: string | null;
  need: string | null;
  product_interest: string | null;
  decision_maker_contact_id: string | null;
  decision_maker_state: string | null;
  /** Báo giá hợp lệ: có phiên bản ở trạng thái approved/issued/accepted và chưa hết hạn. */
  has_valid_quote: boolean;
  /** Bằng chứng chấp nhận: phiên bản báo giá accepted hoặc bằng chứng đã được duyệt. */
  has_acceptance_evidence: boolean;
}

export function missingCriteria(criteria: string[], f: OpportunityFacts): { key: StageCriterion; label: string }[] {
  const out: { key: StageCriterion; label: string }[] = [];
  for (const c of criteria as StageCriterion[]) {
    let ok = true;
    switch (c) {
      case "next_action": ok = Boolean(f.next_action?.trim()) && Boolean(f.next_action_due_at); break;
      case "amount": ok = f.amount !== null && f.amount !== "" && Number(f.amount) > 0; break;
      case "expected_close_date": ok = Boolean(f.expected_close_date); break;
      case "need": ok = Boolean(f.need?.trim()); break;
      case "product_interest": ok = Boolean(f.product_interest); break;
      case "decision_maker": ok = Boolean(f.decision_maker_contact_id) || f.decision_maker_state === "unknown_declared"; break;
      case "valid_quote": ok = f.has_valid_quote; break;
      case "acceptance_evidence": ok = f.has_acceptance_evidence; break;
      default: ok = true;
    }
    if (!ok && STAGE_CRITERIA[c]) out.push({ key: c, label: STAGE_CRITERIA[c] });
  }
  return out;
}

/** Cảnh báo cơ hội lâu ngày (không tự đổi thành mất): quá ngưỡng ở giai đoạn, thiếu bước tiếp, lịch chốt quá hạn, khách không phản hồi. */
export function opportunityRisks(o: { status: string; stage_entered_at: string | null; next_action: string | null; next_action_due_at: string | null; expected_close_date: string | null; last_customer_reply_at: string | null }, nowIso: string, today: string, stageAgeLimitDays = 14, silentDays = 7): { key: string; label: string }[] {
  if (o.status !== "open") return [];
  const out: { key: string; label: string }[] = [];
  const now = Date.parse(nowIso);
  if (o.stage_entered_at && now - Date.parse(o.stage_entered_at) > stageAgeLimitDays * 86_400_000) out.push({ key: "stage_age", label: `Ở giai đoạn hiện tại quá ${stageAgeLimitDays} ngày` });
  if (!o.next_action || !o.next_action_due_at) out.push({ key: "no_next_action", label: "Thiếu bước tiếp có hạn" });
  else if (Date.parse(o.next_action_due_at) < now) out.push({ key: "next_action_overdue", label: "Bước tiếp đã quá hạn" });
  if (o.expected_close_date && o.expected_close_date < today) out.push({ key: "close_date_passed", label: "Ngày dự kiến chốt đã qua" });
  if (o.last_customer_reply_at && now - Date.parse(o.last_customer_reply_at) > silentDays * 86_400_000) out.push({ key: "customer_silent", label: `Khách chưa phản hồi quá ${silentDays} ngày` });
  return out;
}
