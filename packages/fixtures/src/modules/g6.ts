/**
 * Fixtures bổ sung của nhóm G6 (chỉ nhóm G6 sửa file này). Bảng mới phải khai báo trong extraOrder.
 *
 * - Thêm một người kiểm soát nội bộ ở doanh nghiệp Beta (kiemsoat@beta.demo, vai trò employee + auditor) để kiểm thử cách ly
 *   doanh nghiệp (AC01) với các API cần quyền acl.inspect / health.read / audit.read: tài khoản Beta có quyền vai trò đó
 *   vẫn không được thấy nội dung, tên hay số lượng của TAKI.
 * - KHÔNG thêm grant đọc nào: kiểm tra grant thực tế cho thấy Lan Anh (quản trị tri thức) và Trung (giám đốc, chủ sở hữu DNA)
 *   đã đọc được cả 11 tài liệu DEMO-K (xem docs/notes/g6.md), đủ làm "admin demo" đối soát AC40. Admin kỹ thuật (huy) không được cấp.
 */
import { fold } from "@taki/domain";
import { BETA, M, U } from "../ids";
import type { Row } from "../util";

const CREATED = "2026-01-05T02:00:00.000Z";

export const g6 = {
  key: "g6",
  extraOrder: [] as string[],
  tables(core: Record<string, Row[]>): Record<string, Row[]> {
    // Dùng lại hash mật khẩu demo đã tính (tránh tính scrypt lần nữa)
    const passwordHash = core.users?.find((u) => u.id === U("thanh"))?.password_hash ?? null;
    const key = "kiemsoat_beta";
    return {
      users: [{ id: U(key), name: "Đinh Thu Hà", email: "kiemsoat@beta.demo", status: "active", password_hash: passwordHash, mfa_enabled: false, is_service: false, created_at: CREATED }],
      members: [{ id: M(key), tenant_id: BETA, full_name: "Đinh Thu Hà", display_name: "Hà", email: "kiemsoat@beta.demo", title: "Kiểm soát nội bộ (doanh nghiệp Beta)", org_unit_id: "org_beta", manager_id: null, timezone: "Asia/Ho_Chi_Minh", avatar_color: "#A16207", status: "active", search_text: fold("Đinh Thu Hà kiemsoat@beta.demo Kiểm soát nội bộ"), created_at: CREATED, version: 1 }],
      memberships: [{ id: `ms_${key}`, tenant_id: BETA, user_id: U(key), member_id: M(key), roles: ["employee", "auditor"], kind: "employee", status: "active", valid_from: "2026-01-05", valid_to: null, created_at: CREATED, updated_at: CREATED, version: 1 }]
    };
  },
  finalize(_all: Record<string, Row[]>): void {}
};
