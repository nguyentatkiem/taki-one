/** Fixtures bổ sung của nhóm G5 (chỉ nhóm G5 sửa file này). Bảng mới phải khai báo trong extraOrder. */
import type { Row } from "../util";

export const g5 = {
  key: "g5",
  extraOrder: [] as string[],
  tables(_core: Record<string, Row[]>): Record<string, Row[]> {
    return {};
  },
  finalize(_all: Record<string, Row[]>): void {}
};
