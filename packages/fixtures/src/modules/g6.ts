/** Fixtures bổ sung của nhóm G6 (chỉ nhóm G6 sửa file này). Bảng mới phải khai báo trong extraOrder. */
import type { Row } from "../util";

export const g6 = {
  key: "g6",
  extraOrder: [] as string[],
  tables(_core: Record<string, Row[]>): Record<string, Row[]> {
    return {};
  },
  finalize(_all: Record<string, Row[]>): void {}
};
