/**
 * Worker thực thi lệnh (action gateway) cho môi trường Postgres thật (DATABASE_URL).
 * Nhiều worker chạy song song an toàn: claim job bằng SKIP LOCKED, lease + fencing token.
 */
import { openDb } from "@taki/db";
import { anchoredClock, systemClock } from "@taki/domain";
import { startWorkerLoop } from "@taki/runtime";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("worker-actions cần DATABASE_URL (Postgres thật). Bản demo PGlite đã chạy worker nhúng trong API.");
  process.exit(1);
}
const appMode = process.env.APP_MODE === "live" ? "live" : "demo";
const db = await openDb({ databaseUrl: url });
const clock = appMode === "demo" && process.env.DEMO_NOW_ANCHOR ? anchoredClock(process.env.DEMO_NOW_ANCHOR) : systemClock();
const stop = startWorkerLoop(
  {
    db,
    clock,
    adapterConfig: { appMode, liveEnabled: { meta: process.env.LIVE_META_ENABLED === "true", tiktok: process.env.LIVE_TIKTOK_ENABLED === "true", google: process.env.LIVE_GOOGLE_ENABLED === "true" } },
    workerId: `worker-actions-${process.pid}`,
    log: (m, e) => console.warn(`[worker-actions] ${m}`, e)
  },
  ["actions"]
);
console.log("worker-actions đang chạy");
process.on("SIGTERM", async () => {
  stop();
  await db.close();
  process.exit(0);
});
