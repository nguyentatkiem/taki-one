import { approvalIsEffective } from './approval';

/**
 * Kiểm tra trước khi lên lịch hoặc gửi đăng (đặc tả mục 12, AT04, AT07, AT14).
 * Trả danh sách lý do chặn; rỗng nghĩa là được phép.
 */
export type PublishContext = {
  emergencyStop: boolean;
  mode: 'direct' | 'manual';
  videoVersion: { id: string; status: string; is_current: boolean; qa_blockers: number };
  approval: { decision: string; payload_hash: string } | null;
  currentPayloadHash: string;
  channel: { status: string; timezone: string };
  connection: { status: string; capabilities: Record<string, { supported?: boolean; verified?: boolean }> } | null;
  userCanSchedule: boolean;
  inChannelScope: boolean;
};

export type Blocker = { code: string; message: string };

export function hasCapability(conn: PublishContext['connection'], cap: string): boolean {
  if (!conn || conn.status !== 'connected') return false;
  const c = conn.capabilities?.[cap];
  return !!(c && c.supported && c.verified);
}

export function publishBlockers(ctx: PublishContext): Blocker[] {
  const b: Blocker[] = [];
  if (!ctx.userCanSchedule) b.push({ code: 'forbidden', message: 'Vai trò của bạn không được lên lịch đăng' });
  if (!ctx.inChannelScope) b.push({ code: 'channel_scope', message: 'Kênh nằm ngoài phạm vi được giao' });
  if (ctx.emergencyStop) b.push({ code: 'emergency_stop', message: 'Hệ thống đang dừng khẩn: chặn mọi xuất bản' });
  if (!ctx.videoVersion.is_current) b.push({ code: 'version_superseded', message: 'Phiên bản này không còn là bản hiện hành của video; cần duyệt bản mới' });
  if (ctx.videoVersion.status !== 'approved') b.push({ code: 'version_not_approved', message: 'Phiên bản video chưa được duyệt' });
  if (ctx.videoVersion.qa_blockers > 0) b.push({ code: 'qa_blocker', message: 'Video còn lỗi chặn từ kiểm tra chất lượng' });
  if (!approvalIsEffective(ctx.approval, ctx.currentPayloadHash)) {
    b.push({ code: 'approval_invalid', message: 'Phê duyệt không còn hiệu lực với nội dung hiện tại (video, caption, thumbnail hoặc kênh đã đổi)' });
  }
  if (ctx.channel.status !== 'active') b.push({ code: 'channel_inactive', message: 'Kênh đang mất kết nối hoặc lưu trữ' });
  if (ctx.mode === 'direct') {
    if (!ctx.connection || ctx.connection.status === 'not_connected') {
      b.push({ code: 'not_connected', message: 'Kênh chưa có kết nối đăng trực tiếp; dùng xuất gói thủ công' });
    } else if (ctx.connection.status === 'reconnect_required') {
      b.push({ code: 'reconnect_required', message: 'Kết nối hết hạn hoặc mất quyền; cần kết nối lại' });
    } else if (!hasCapability(ctx.connection, 'publish')) {
      b.push({ code: 'capability_missing', message: 'Kết nối không có quyền đăng (publish) đã xác minh' });
    }
  }
  return b;
}
