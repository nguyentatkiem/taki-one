/** Fixtures bổ sung của nhóm G1 (chỉ nhóm G1 sửa file này). Bảng mới phải khai báo trong extraOrder. */
import type { Row } from "../util";

export const g1 = {
  key: "g1",
  extraOrder: [] as string[],
  tables(_core: Record<string, Row[]>): Record<string, Row[]> {
    return {};
  },
  finalize(_all: Record<string, Row[]>): void {}
};
