/**
 * Route của nhóm G4: tính hoa hồng, sổ, hoàn huỷ, kỳ đối soát, bảng kê, cổng hoa hồng/bảng kê (M18-M22, M37, M38).
 * Tách file: g4-ledger.ts (M18, M19, M20, release), g4-statements.ts (M21, M22), g4-portal.ts (M37, M38).
 * Ghi chú bàn giao: docs/notes/g4.md.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerLedger } from "./g4-ledger";
import { registerPortal } from "./g4-portal";
import { registerStatements } from "./g4-statements";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  await registerLedger(app, deps);
  await registerStatements(app, deps);
  await registerPortal(app, deps);
}
