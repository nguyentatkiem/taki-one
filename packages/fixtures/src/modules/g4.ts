/**
 * Fixtures bổ sung của nhóm màn G4 (xem docs/DEV_GUIDE.md). Chỉ nhóm G4 sửa file này.
 * Trả về các dòng cần chèn thêm theo bảng; extraOrder liệt kê bảng mới do migration 054_g4.sql tạo.
 */
import type { Row } from "../util";

export const extraOrder: string[] = [];

export function tables(): Record<string, Row[]> {
  return {};
}
