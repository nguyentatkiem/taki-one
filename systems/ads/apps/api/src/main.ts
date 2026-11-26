/**
 * Khởi động API. Demo: PGlite nhúng (.data/pglite), tự nạp dữ liệu minh hoạ lần đầu, worker chạy nhúng.
 * Production: DATABASE_URL Postgres thật, worker chạy bằng apps/worker-sync và apps/worker-actions.
 */
import { openDb, isSeeded, seedFixtures } from "@taki/db";
import { anchoredClock, systemClock } from "@taki/domain";
import { redact } from "@taki/domain/hash";
import { startWorkerLoop } from "@taki/runtime";
import { loadConfig } from "./config";
import { buildServer } from "./server";

const config = loadConfig();
const db = await openDb({ databaseUrl: config.databaseUrl, dataDir: config.pgliteDir });
if (config.appMode === "demo" && !(await isSeeded(db))) {
  const r = await seedFixtures(db);
  console.log(`[api] Đã nạp dữ liệu minh hoạ: ${r.rows} dòng`);
}
const clock = config.appMode === "demo" ? anchoredClock(config.demoAnchor) : systemClock();
const app = await buildServer({ db, clock, config });
let stopWorkers: (() => void) | null = null;
if (config.embeddedWorkers) {
  stopWorkers = startWorkerLoop({ db, clock, adapterConfig: { appMode: config.appMode, liveEnabled: config.liveEnabled }, workerId: `api-embedded-${process.pid}`, log: (m, e) => console.warn(`[worker] ${m}`, redact(JSON.stringify(e ?? {}))) }, ["actions", "sync", "outbox", "scheduler"]);
}
await app.listen({ port: config.port, host: config.host });
console.log(`[api] TAKI ADS AI OS API chạy tại http://${config.host}:${config.port} · chế độ ${config.appMode} · DB ${db.kind}${config.embeddedWorkers ? " · worker nhúng" : ""}`);

const shutdown = async () => {
  stopWorkers?.();
  await app.close();
  await db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
