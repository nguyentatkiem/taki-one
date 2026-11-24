/** Fixtures bổ sung của nhóm G3 (chỉ nhóm G3 sửa file này). Bảng mới phải khai báo trong extraOrder. */
import type { Row } from "../util";

export const g3 = {
  key: "g3",
  extraOrder: [] as string[],
  tables(_core: Record<string, Row[]>): Record<string, Row[]> {
    return {};
  },
  finalize(_all: Record<string, Row[]>): void {}
};
