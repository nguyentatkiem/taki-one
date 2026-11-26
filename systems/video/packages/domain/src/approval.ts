import { hashObject } from './hash';

/**
 * Phê duyệt gắn phiên bản cụ thể và hash payload (đặc tả mục 12).
 * Mọi thay đổi video, caption, thumbnail, kênh đích sau duyệt làm vô hiệu phê duyệt liên quan.
 * Đổi lịch trong khung policy cho phép không thuộc payload (vẫn ghi log ở tầng service).
 */
export type VideoPayload = {
  video_version_id: string;
  media_checksum: string | null;
  caption: string | null;
  thumbnail_key: string | null;
};

export type PublicationPayload = VideoPayload & { channel_id: string };

export function videoPayloadHash(p: VideoPayload): string {
  return hashObject({ kind: 'video', ...p });
}

export function publicationPayloadHash(p: PublicationPayload): string {
  return hashObject({ kind: 'publication', ...p });
}

export type ApprovalLike = { decision: string; payload_hash: string; subject_version?: number };

/** Phê duyệt chỉ có hiệu lực khi đã duyệt và hash khớp đúng bản đang xét. */
export function approvalIsEffective(a: ApprovalLike | null | undefined, currentHash: string): boolean {
  return !!a && a.decision === 'approved' && a.payload_hash === currentHash;
}

/** Đổi lịch có giữ được duyệt không: chỉ khi nằm trong khung policy cho phép. */
export function rescheduleKeepsApproval(oldAt: Date | null, newAt: Date, windowMinutes: number): boolean {
  if (!oldAt) return false;
  return Math.abs(newAt.getTime() - oldAt.getTime()) <= windowMinutes * 60_000;
}
