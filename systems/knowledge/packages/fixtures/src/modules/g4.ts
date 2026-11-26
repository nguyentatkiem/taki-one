/** Fixtures bổ sung của nhóm G4 (chỉ nhóm G4 sửa file này). Bảng mới phải khai báo trong extraOrder. */
import type { Row } from "../util";

export const g4 = {
  key: "g4",
  extraOrder: [] as string[],
  tables(_core: Record<string, Row[]>): Record<string, Row[]> {
    return {};
  },
  finalize(_all: Record<string, Row[]>): void {}
};
