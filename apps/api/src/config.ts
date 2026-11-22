import { resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { DEMO_ANCHOR } from "@taki/test-fixtures";

export interface AppConfig {
  appMode: "demo" | "live";
  port: number;
  host: string;
  databaseUrl: string | null;
  pgliteDir: string | null;
  sessionSecret: string;
  signedUrlSecret: string;
  demoAnchor: string;
  liveEnabled: { meta: boolean; tiktok: boolean; google: boolean };
  embeddedWorkers: boolean;
  secureCookies: boolean;
}

const ROOT = resolve(import.meta.dirname, "../../..");

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const appMode = env.APP_MODE === "live" ? "live" : "demo";
  const databaseUrl = env.DATABASE_URL?.trim() || null;
  const ephemeral = randomBytes(32).toString("hex");
  return {
    appMode,
    port: Number(env.API_PORT ?? 3561),
    host: env.API_HOST ?? "127.0.0.1",
    databaseUrl,
    pgliteDir: databaseUrl ? null : env.PGLITE_DIR ?? resolve(ROOT, ".data/pglite"),
    sessionSecret: env.SESSION_SECRET || ephemeral,
    signedUrlSecret: env.SIGNED_URL_SECRET || ephemeral,
    demoAnchor: env.DEMO_NOW_ANCHOR || DEMO_ANCHOR,
    liveEnabled: { meta: env.LIVE_META_ENABLED === "true", tiktok: env.LIVE_TIKTOK_ENABLED === "true", google: env.LIVE_GOOGLE_ENABLED === "true" },
    // Worker nhúng khi dùng PGlite (một tiến trình); Postgres thật thì chạy apps/worker-*
    embeddedWorkers: env.EMBEDDED_WORKERS ? env.EMBEDDED_WORKERS === "true" : !databaseUrl,
    secureCookies: env.NODE_ENV === "production"
  };
}
