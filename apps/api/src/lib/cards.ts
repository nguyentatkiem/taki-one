/**
 * Thẻ tương tác trong chat (đặc tả mục 8). Thẻ là cửa sổ nhìn vào bản ghi chính: dữ liệu có cấu trúc + danh sách loại cho phép,
 * KHÔNG chạy HTML/JavaScript do người gửi hoặc AI tạo. Server tính trạng thái mới nhất và nút hành động theo người xem;
 * người không còn quyền thấy thẻ "không còn quyền xem". Nhấn vào thẻ cũ không được duyệt hồ sơ đã bị thay thế:
 * mọi hành động gửi kèm expected_version, server trả CARD_STALE/VERSION_CONFLICT khi phiên bản lệch.
 *
 * Nhóm sở hữu bản ghi đăng ký resolver: registerCardResolver("task", async (ctx, ids) => Map<id, CardView | null>).
 * null = không có quyền hoặc không tồn tại (UI hiển thị trạng thái không còn quyền).
 */
import type { Ctx } from "../context";
import type { MemberLite } from "./common";

export type CardType = "task" | "meeting" | "approval" | "poll" | "document" | "announcement" | "report";

export interface CardAction {
  key: string;
  label: string;
  tone: "primary" | "secondary" | "danger" | "success";
  method: "POST" | "PATCH";
  /** Đường dẫn API /api/v1/... Thân request do UI gửi: { ...body, expected_version: card.version } */
  endpoint: string;
  body?: Record<string, unknown>;
  /** Yêu cầu nhập lý do (ví dụ Từ chối, Yêu cầu sửa) */
  requires_reason?: boolean;
  /** Mở trang chi tiết thay vì gọi API (ví dụ "Mở chi tiết", "Xem hồ sơ") */
  href?: string;
  disabled_reason?: string | null;
}

export interface CardField {
  label: string;
  value: string;
  tone?: "danger" | "warning" | "success" | "muted";
  icon?: "calendar" | "user" | "flag" | "clock" | "file" | "users" | "map" | "check";
}

export interface CardView {
  type: CardType;
  object_id: string;
  version: number;
  code: string | null;
  title: string;
  subtitle?: string | null;
  status: string;
  status_label: string;
  status_tone: "neutral" | "info" | "success" | "warning" | "danger" | "pending";
  owner?: MemberLite | null;
  fields: CardField[];
  progress?: { value: number; label: string } | null;
  /** Khảo sát: phương án và kết quả theo quyền */
  options?: { id: string; label: string; votes: number | null; percent: number | null; mine: boolean }[] | null;
  notice?: string | null;
  actions: CardAction[];
  link: string;
}

export type CardResolver = (ctx: Ctx, ids: string[]) => Promise<Map<string, CardView | null>>;

const RESOLVERS = new Map<CardType, CardResolver>();

export function registerCardResolver(type: CardType, fn: CardResolver) {
  RESOLVERS.set(type, fn);
}

/**
 * Giải quyết thẻ cho một trang tin nhắn. Trả Map theo `${type}:${id}`. Loại chưa có resolver → thẻ tối thiểu chỉ đọc.
 * Gọi NGOÀI transaction.
 */
export async function resolveCards(ctx: Ctx, refs: { type: string; id: string; version: number | null }[]): Promise<Map<string, (CardView & { stale: boolean }) | { denied: true; type: string; object_id: string }>> {
  const out = new Map<string, any>();
  const byType = new Map<string, Set<string>>();
  for (const r of refs) {
    if (!byType.has(r.type)) byType.set(r.type, new Set());
    byType.get(r.type)!.add(r.id);
  }
  for (const [type, ids] of byType) {
    const fn = RESOLVERS.get(type as CardType);
    const res = fn ? await fn(ctx, [...ids]) : new Map<string, CardView | null>();
    for (const id of ids) {
      const v = res.get(id);
      out.set(`${type}:${id}`, v ? { ...v } : { denied: true, type, object_id: id });
    }
  }
  for (const r of refs) {
    const v = out.get(`${r.type}:${r.id}`);
    if (v && !v.denied) v.stale = r.version !== null && r.version !== undefined && Number(r.version) < Number(v.version);
  }
  return out;
}

export function registeredCardTypes(): string[] {
  return [...RESOLVERS.keys()];
}
