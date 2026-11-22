/**
 * Đối soát lệnh unknown (P11): tìm remote theo marker, so content hash. Không blind retry create.
 */
export type ReconcileDecision =
  | { next: "succeeded"; reason: string; remote_id: string }
  | { next: "queued"; reason: string }
  | { next: "manual_review"; reason: string }
  | { next: "failed"; reason: string };

export function decideReconcile(input: {
  expected_hash: string;
  found: { remote_id: string; content_hash: string; state: string }[] | null; // null = không đọc được remote
  adapter_safe_retry: boolean;
  attempts: number;
  max_attempts: number;
}): ReconcileDecision {
  if (input.found === null) {
    if (input.attempts >= input.max_attempts) return { next: "manual_review", reason: "Không đọc được trạng thái remote sau nhiều lần, cần người xem" };
    return { next: "manual_review", reason: "Chưa đọc được remote; giữ khoá mutation, không gửi lại" };
  }
  if (input.found.length > 1) return { next: "manual_review", reason: `Có ${input.found.length} bản remote cùng marker, cần người xử lý trùng` };
  const one = input.found[0];
  if (one) {
    if (one.content_hash === input.expected_hash) return { next: "succeeded", reason: "Remote đã có bản đúng nội dung (marker + hash khớp)", remote_id: one.remote_id };
    return { next: "manual_review", reason: "Remote có bản cùng marker nhưng nội dung khác, không ghi đè" };
  }
  if (input.adapter_safe_retry) return { next: "queued", reason: "Chắc chắn chưa tạo và adapter cho phép retry an toàn: gửi lại cùng lệnh logic" };
  return { next: "manual_review", reason: "Không thấy remote nhưng adapter không bảo đảm retry an toàn" };
}

/** Xác minh sau publish: accepted chưa phải verified (T057). */
export function verifyPublished(input: { remote_state: string | null; remote_hash: string | null; expected_hash: string; http_status: number | null; url_matches: boolean }): { state: "published_verified" | "accepted_remote" | "cdn_stale" | "failed"; problems: string[] } {
  const problems: string[] = [];
  if (input.remote_state !== "publish") problems.push(`Trạng thái remote là ${input.remote_state ?? "không đọc được"}`);
  if (input.remote_hash !== input.expected_hash) problems.push("Nội dung remote khác bản đã duyệt");
  if (!input.url_matches) problems.push("URL remote khác URL đích");
  if (input.http_status === null) problems.push("Chưa kiểm tra được HTTP của URL");
  else if (input.http_status !== 200) problems.push(`URL trả HTTP ${input.http_status}`);
  if (!problems.length) return { state: "published_verified", problems };
  if (input.remote_state === "publish" && input.remote_hash === input.expected_hash && input.http_status === 200 && !input.url_matches) return { state: "failed", problems };
  if (input.remote_state === "publish" && input.remote_hash === input.expected_hash && (input.http_status === 404 || input.http_status === null)) return { state: "cdn_stale", problems };
  return { state: input.remote_state === "publish" || input.remote_state === "future" || input.remote_state === "draft" ? "accepted_remote" : "failed", problems };
}
