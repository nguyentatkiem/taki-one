/**
 * Fixtures bổ sung của nhóm màn G5 (xem docs/DEV_GUIDE.md). Chỉ nhóm G5 sửa file này.
 * Trả về các dòng cần chèn thêm theo bảng; extraOrder liệt kê bảng mới do migration 055_g5.sql tạo.
 */
import type { Row } from "../util";

export const extraOrder: string[] = [];

export function tables(): Record<string, Row[]> {
  return {};
}
