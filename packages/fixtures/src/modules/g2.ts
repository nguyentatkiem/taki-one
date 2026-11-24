/**
 * Fixtures bổ sung của nhóm G2 (chỉ nhóm G2 sửa file này). Bảng mới phải khai báo trong extraOrder.
 * Bình luận minh hoạ trên KB-002 v2 (bản chờ duyệt) cho màn Biên soạn và cộng tác (M10). Dữ liệu giả định, không đổi số đếm DEMO-K.
 */
import type { Row } from "../util";
import { M, T, VER } from "../ids";
import { vn } from "../util";

export const g2 = {
  key: "g2",
  extraOrder: ["document_comments"] as string[],
  tables(_core: Record<string, Row[]>): Record<string, Row[]> {
    return {
      document_comments: [
        { id: "cmt_kb002v2_1", tenant_id: T, version_id: VER(2, 2), anchor_id: "§3", body: "Đã bổ sung cảnh báo cho trưởng nhóm khi bàn giao quá hạn ở bước 04.", author_member_id: M("lananh"), resolved: false, created_at: vn("2026-11-23", "16:20") },
        { id: "cmt_kb002v2_2", tenant_id: T, version_id: VER(2, 2), anchor_id: "§3", body: "Cần kiểm tra vai trò người nhận khi bàn giao trước khi duyệt.", author_member_id: M("hung"), resolved: false, created_at: vn("2026-11-24", "08:45") }
      ]
    };
  },
  finalize(_all: Record<string, Row[]>): void {}
};
