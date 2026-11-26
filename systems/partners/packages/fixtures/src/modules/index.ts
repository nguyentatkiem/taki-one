import type { Row } from "../util";
import { g1 } from "./g1";
import { g2 } from "./g2";
import { g3 } from "./g3";
import { g4 } from "./g4";
import { g5 } from "./g5";
import { g6 } from "./g6";

export interface FixtureModule {
  key: string;
  extraOrder: string[];
  tables(core: Record<string, Row[]>): Record<string, Row[]>;
  finalize?(all: Record<string, Row[]>): void;
}

export const MODULES: FixtureModule[] = [g1, g2, g3, g4, g5, g6];
