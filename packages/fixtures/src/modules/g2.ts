/** Fixtures bổ sung của nhóm G2 (chỉ nhóm G2 sửa file này). Bảng mới phải khai báo trong extraOrder. */
import type { Row } from "../util";

export const g2 = {
  key: "g2",
  extraOrder: [] as string[],
  tables(_core: Record<string, Row[]>): Record<string, Row[]> {
    return {};
  },
  finalize(_all: Record<string, Row[]>): void {}
};
