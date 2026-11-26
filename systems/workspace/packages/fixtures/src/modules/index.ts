/**
 * Module fixtures của 7 nhóm màn hình. Mỗi nhóm chỉ sửa file của mình (modules/gN.ts).
 * tables(world) nhận bảng đã có (xương sống + nhóm trước) để tham chiếu; finalize() chạy sau cùng để cập nhật
 * cột tổng hợp (ví dụ conversations.last_seq, last_message_at) từ dữ liệu của mọi nhóm.
 */
import type { Row } from "../util";
import * as g1 from "./g1";
import * as g2 from "./g2";
import * as g3 from "./g3";
import * as g4 from "./g4";
import * as g5 from "./g5";
import * as g6 from "./g6";
import * as g7 from "./g7";

export interface FixtureModule {
  tables: (world: Record<string, Row[]>) => Record<string, Row[]>;
  extraOrder: string[];
  finalize?: (all: Record<string, Row[]>) => void;
}

export const MODULES: FixtureModule[] = [g2, g3, g4, g5, g6, g7, g1];
