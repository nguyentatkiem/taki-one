/**
 * Worker riêng tiến trình cho Postgres thật (DATABASE_URL). Demo PGlite chạy worker nhúng trong API.
 * Hàng đợi: notify, ai, report, maintenance, import, integration + outbox + scheduler. Lease + fence token chống ghi kết quả cũ (T110).
 */
import { openDb } from "@taki/db";
import { scrubTelemetry, systemClock } from "@taki/domain";
import { QUEUES, startWorkerLoop } from "@taki/runtime";
import "@taki/api/jobs";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("[worker] Cần DATABASE_URL (Postgres). Bản demo PGlite chạy worker nhúng trong API (pnpm dev).");
  process.exit(1);
}
const db = await openDb({ databaseUrl: url });
const stop = startWorkerLoop({ db, clock: systemClock(), workerId: `worker-${process.pid}`, appMode: process.env.APP_MODE === "live" ? "live" : "demo", aiProvider: process.env.AI_PROVIDER === "claude" ? "claude" : "demo", log: (m, e) => console.warn(`[worker] ${m}`, JSON.stringify(scrubTelemetry(e ?? {}))) }, [...QUEUES, "scheduler"]);
console.log("[worker] Đang chạy hàng đợi:", QUEUES.join(", "));
const shutdown = async () => {
  stop();
  await db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
