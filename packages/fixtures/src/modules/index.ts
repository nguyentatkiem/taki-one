/**
 * Dữ liệu bổ sung của từng nhóm màn hình (G1-G6). Mỗi nhóm thêm file modules/gN.ts export `module: FixtureModule`
 * rồi thêm vào mảng MODULES. Không sửa dữ liệu DEMO-A trong demo.ts (số liệu dashboard phải giữ đúng đặc tả).
 */
import type { Row } from "../util";

export interface FixtureModule {
  name: string;
  /** Bảng mới của nhóm (phải có trong extraOrder) hoặc dòng bổ sung vào bảng có sẵn. Nhận bảng hiện có để tham chiếu. */
  tables: (existing: Record<string, Row[]>) => Record<string, Row[]>;
  extraOrder: string[];
  finalize?: (tables: Record<string, Row[]>) => void;
}

export const MODULES: FixtureModule[] = [];
