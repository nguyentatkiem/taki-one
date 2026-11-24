/**
 * Fixtures bổ sung của nhóm G2 (chỉ nhóm G2 sửa file này). Bảng mới phải khai báo trong extraOrder.
 * - Dãy mã POL (POL-01 đã có) và LDG (LDG-01 đã có) để mã mới không trùng.
 * - Điều kiện tham gia PRG-01 dạng cấu hình (cột programs.eligibility của migration 052). PRG-02 để trống = "chưa cấu hình".
 * Toàn bộ là dữ liệu minh hoạ, không phải chính sách TAKI đã duyệt.
 */
import { PRG1, T } from "../ids";
import type { Row } from "../util";

export const PRG1_ELIGIBILITY = {
  requirements: ["Hồ sơ đăng ký đã được thẩm định", "Chấp thuận AGR-001 đúng phiên bản hiện hành", "Kênh giới thiệu thuộc danh sách được phép"],
  documents: ["Bằng chứng quản lý kênh (đối tác cá nhân)", "Giấy phép kinh doanh (đối tác doanh nghiệp)"],
  note: "Ví dụ thiết kế, chờ chủ doanh nghiệp duyệt"
};

export const g2 = {
  key: "g2",
  extraOrder: ["tier_adjustments"] as string[],
  tables(core: Record<string, Row[]>): Record<string, Row[]> {
    const have = new Set((core.code_sequences ?? []).filter((r) => r.tenant_id === T).map((r) => String(r.prefix)));
    const seq: Row[] = [
      ["POL", 1],
      ["LDG", 1]
    ]
      .filter(([p]) => !have.has(String(p)))
      .map(([prefix, v]) => ({ tenant_id: T, prefix, last_value: v }));
    return { code_sequences: seq };
  },
  finalize(all: Record<string, Row[]>): void {
    const prg1 = (all.programs ?? []).find((p) => p.id === PRG1);
    if (prg1 && prg1.eligibility === undefined) prg1.eligibility = PRG1_ELIGIBILITY;
  }
};
