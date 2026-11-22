/**
 * Fixtures bổ sung của nhóm màn G1 (xem docs/DEV_GUIDE.md). Chỉ nhóm G1 sửa file này.
 * Trả về các dòng cần chèn thêm theo bảng; extraOrder liệt kê bảng mới do migration 051_g1.sql tạo.
 */
import type { Row } from "../util";

export const extraOrder: string[] = [];

export function tables(): Record<string, Row[]> {
  return {};
}
