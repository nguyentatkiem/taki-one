/**
 * Khởi động API. Demo: PGlite nhúng (.data/pglite), tự nạp dữ liệu minh hoạ lần đầu, worker chạy nhúng.
 * Production/pilot: DATABASE_URL Postgres thật; chạy worker riêng bằng `pnpm worker`.
 */
import { openDb, isSeeded, seedFixtures } from "@taki/db";
import { anchoredClock, scrubTelemetry, systemClock } from "@taki/domain";
import { startWorkerLoop, QUEUES } from "@taki/runtime";
import { loadConfig } from "./config";
import { buildServer } from "./server";
import "./jobs";

const config = loadConfig();
if (config.appMode === "live" && (!process.env.SESSION_SECRET || !process.env.SIGNED_URL_SECRET || !process.env.PAYOUT_PROFILE_KEY)) {
  console.error("[api] Chế độ live bắt buộc đặt SESSION_SECRET, SIGNED_URL_SECRET và PAYOUT_PROFILE_KEY (secret manager). Dừng khởi động.");
  process.exit(1);
}
const db = await openDb({ databaseUrl: config.databaseUrl, dataDir: config.pgliteDir });
if (config.appMode === "demo" && !(await isSeeded(db))) {
  const r = await seedFixtures(db);
  console.log(`[api] Đã nạp dữ liệu minh hoạ: ${r.rows} dòng / ${r.tables} bảng`);
}
const clock = config.appMode === "demo" ? anchoredClock(config.demoAnchor) : systemClock();
const app = await buildServer({ db, clock, config });
let stopWorkers: (() => void) | null = null;
if (config.embeddedWorkers) {
  stopWorkers = startWorkerLoop({ db, clock, workerId: `api-embedded-${process.pid}`, appMode: config.appMode, aiProvider: config.aiProvider, log: (m, e) => console.warn(`[worker] ${m}`, JSON.stringify(scrubTelemetry(e ?? {}))) }, [...QUEUES.filter((q) => q !== "outbox"), "outbox", "scheduler"]);
}
await app.listen({ port: config.port, host: config.host });
console.log(`[api] TAKI Partner OS API http://${config.host}:${config.port} · chế độ ${config.appMode} · DB ${db.kind}${config.embeddedWorkers ? " · worker nhúng" : ""}`);

const shutdown = async () => {
  stopWorkers?.();
  await app.close();
  await db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
