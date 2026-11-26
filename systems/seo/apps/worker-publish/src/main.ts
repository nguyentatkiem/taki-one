/**
 * Worker publish riêng tiến trình (dùng khi DATABASE_URL trỏ Postgres thật). Demo PGlite chạy worker nhúng trong API.
 */
import { openDb } from "@taki/db";
import { systemClock } from "@taki/domain";
import { startWorkerLoop } from "@taki/runtime";

const url = process.env.DATABASE_URL?.trim();
if (!url) {
  console.error("Worker publish cần DATABASE_URL (Postgres thật). Ở demo PGlite, worker đã chạy nhúng trong tiến trình API.");
  process.exit(1);
}
const db = await openDb({ databaseUrl: url });
const live = { gsc: process.env.LIVE_GSC_ENABLED === "true", ga4: process.env.LIVE_GA4_ENABLED === "true", wordpress: process.env.LIVE_WORDPRESS_ENABLED === "true", crawl: process.env.LIVE_CRAWL_ENABLED === "true" };
const stop = startWorkerLoop({ db, clock: systemClock(), workerId: `worker-publish-${process.pid}`, appMode: process.env.APP_MODE === "live" ? "live" : "demo", live, aiProvider: process.env.AI_PROVIDER === "claude" ? "claude" : "demo", log: (m, e) => console.warn(`[worker-publish] ${m}`, JSON.stringify(e ?? {})) }, ["publish", "outbox", "scheduler"]);
console.log("[worker-publish] đang chạy");
const shutdown = async () => { stop(); await db.close(); process.exit(0); };
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
