/**
 * Trạng thái tin nhắn (đặc tả mục 5, AC01, AC02): Đang gửi, Đã gửi, Đã nhận, Đã đọc, Gửi lỗi.
 * Đã gửi = máy chủ đã ghi nhận (không đồng nghĩa đã đọc). Đã nhận chỉ khi có xác nhận từ thiết bị người nhận.
 * Đã đọc chỉ sau xác nhận đọc. Trạng thái "Đang gửi" và "Gửi lỗi" chỉ tồn tại ở client.
 */
export type ServerMessageStatus = "sent" | "delivered" | "read";

export interface ReceiptCursor {
  member_id: string;
  last_delivered_seq: number;
  last_read_seq: number;
}

/**
 * Trạng thái một tin của người gửi, dựa trên con trỏ xác nhận của những người nhận khác.
 * Hội thoại nhóm: Đã đọc khi mọi người nhận đã đọc; trả thêm số người đã đọc để hiển thị.
 */
export function messageStatus(seq: number, senderId: string, receipts: ReceiptCursor[]): { status: ServerMessageStatus; read_count: number; delivered_count: number; recipients: number } {
  const others = receipts.filter((r) => r.member_id !== senderId);
  const recipients = others.length;
  const read = others.filter((r) => r.last_read_seq >= seq).length;
  const delivered = others.filter((r) => r.last_delivered_seq >= seq || r.last_read_seq >= seq).length;
  let status: ServerMessageStatus = "sent";
  if (recipients > 0 && delivered === recipients) status = "delivered";
  if (recipients > 0 && read === recipients) status = "read";
  return { status, read_count: read, delivered_count: delivered, recipients };
}

/** Sửa/thu hồi trong cửa sổ cấu hình (mặc định 15 phút). */
export function withinEditWindow(createdAtIso: string, nowIso: string, windowMinutes: number): boolean {
  return Date.parse(nowIso) - Date.parse(createdAtIso) <= windowMinutes * 60_000;
}

/** Giờ yên lặng theo múi giờ người dùng: "22:00"–"07:00" qua nửa đêm. */
export function inQuietHours(localMinutes: number, start: string | null, end: string | null): boolean {
  if (!start || !end) return false;
  const toM = (s: string) => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
  const a = toM(start);
  const b = toM(end);
  if (a === b) return false;
  return a < b ? localMinutes >= a && localMinutes < b : localMinutes >= a || localMinutes < b;
}

/** Nhắc toàn nhóm có giới hạn tần suất: tối đa N lần trong cửa sổ phút. */
export function mentionAllAllowed(recentAllMentionsIso: string[], nowIso: string, limit = 2, windowMinutes = 60): boolean {
  const since = Date.parse(nowIso) - windowMinutes * 60_000;
  return recentAllMentionsIso.filter((t) => Date.parse(t) >= since).length < limit;
}
