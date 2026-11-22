import { resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { DEMO_ANCHOR } from "@taki/fixtures";

export interface AppConfig {
  appMode: "demo" | "live";
  port: number;
  host: string;
  databaseUrl: string | null;
  pgliteDir: string | null;
  objectStoreDir: string;
  sessionSecret: string;
  signedUrlSecret: string;
  demoAnchor: string;
  aiProvider: "demo" | "claude";
  aiModel: string;
  live: { gsc: boolean; ga4: boolean; wordpress: boolean; crawl: boolean };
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
    port: Number(env.API_PORT ?? 3771),
    host: env.API_HOST ?? "127.0.0.1",
    databaseUrl,
    pgliteDir: databaseUrl ? null : env.PGLITE_DIR ?? resolve(ROOT, ".data/pglite"),
    objectStoreDir: env.OBJECT_STORE_DIR || resolve(ROOT, ".data/objects"),
    sessionSecret: env.SESSION_SECRET || ephemeral,
    signedUrlSecret: env.SIGNED_URL_SECRET || ephemeral,
    demoAnchor: env.DEMO_NOW_ANCHOR || DEMO_ANCHOR,
    aiProvider: env.AI_PROVIDER === "claude" ? "claude" : "demo",
    aiModel: env.AI_MODEL || "claude-sonnet-5-5",
    live: { gsc: env.LIVE_GSC_ENABLED === "true", ga4: env.LIVE_GA4_ENABLED === "true", wordpress: env.LIVE_WORDPRESS_ENABLED === "true", crawl: env.LIVE_CRAWL_ENABLED === "true" },
    embeddedWorkers: env.EMBEDDED_WORKERS ? env.EMBEDDED_WORKERS === "true" : !databaseUrl,
    secureCookies: env.NODE_ENV === "production"
  };
}
