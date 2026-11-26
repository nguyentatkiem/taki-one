/**
 * Nhóm G4: đối soát, công nợ, nhắc thu, hoàn tiền, tranh chấp (M21-M25, M39, M40). Xem docs/notes/g4.md.
 *   g4-recon.ts    đối soát hai lớp, phiên đối soát (duyệt "reconciliation"), nhập sao kê, ngoại lệ
 *   g4-ar.ts       công nợ và tuổi nợ, nhắc thanh toán (duyệt "reminder"), lịch nhắc tự động
 *   g4-refunds.ts  hoàn tiền (duyệt "refund_request", thực hiện, tra soát), tranh chấp
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerAr } from "./g4-ar";
import { registerRecon } from "./g4-recon";
import { registerRefunds } from "./g4-refunds";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  await registerRecon(app, deps);
  await registerAr(app, deps);
  await registerRefunds(app, deps);
}
