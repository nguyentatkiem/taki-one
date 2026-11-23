/**
 * Dữ liệu bổ sung của từng nhóm màn hình (G1-G6): mỗi nhóm chỉ sửa file modules/gN.ts của mình.
 * Không sửa dữ liệu DEMO-A trong demo.ts (số liệu dashboard phải giữ đúng đặc tả).
 */
import type { Row } from "../util";

export interface FixtureModule {
  name: string;
  /** Bảng mới của nhóm (phải có trong extraOrder) hoặc dòng bổ sung vào bảng có sẵn. Nhận bảng hiện có để tham chiếu. */
  tables: (existing: Record<string, Row[]>) => Record<string, Row[]>;
  extraOrder: string[];
  finalize?: (tables: Record<string, Row[]>) => void;
}

import { module as g1 } from "./g1";
import { module as g2 } from "./g2";
import { module as g3 } from "./g3";
import { module as g4 } from "./g4";
import { module as g5 } from "./g5";
import { module as g6 } from "./g6";

export const MODULES: FixtureModule[] = [g1, g2, g3, g4, g5, g6];
