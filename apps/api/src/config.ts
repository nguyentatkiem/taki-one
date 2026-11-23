import { resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  sessionIdleMinutes: number;
  demoAnchor: string;
  aiProvider: "demo" | "claude";
  aiModel: string;
  /** Secret webhook theo nguồn (chỉ đọc từ biến môi trường/kho bí mật; KHÔNG trả về client, không ghi log). */
  webhookSecrets: Record<string, string>;
  /** Origin công khai của web (để dựng magic link cổng khách). */
  webOrigin: string;
  embeddedWorkers: boolean;
  secureCookies: boolean;
}

const ROOT = resolve(import.meta.dirname, "../../..");

/** Demo không đặt SESSION_SECRET: dùng khoá ngẫu nhiên lưu ở .data (gitignore) để phiên không mất khi API khởi động lại. */
function devSecret(name: string): string {
  const dir = resolve(ROOT, ".data");
  const file = resolve(dir, `${name}.secret`);
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  mkdirSync(dir, { recursive: true });
  const v = randomBytes(32).toString("hex");
  writeFileSync(file, v, { mode: 0o600 });
  return v;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const appMode = env.APP_MODE === "live" ? "live" : "demo";
  const databaseUrl = env.DATABASE_URL?.trim() || null;
  const ephemeral = randomBytes(32).toString("hex");
  const fallback = (name: string) => (appMode === "demo" && !env.VITEST ? devSecret(name) : ephemeral);
  return {
    appMode,
    port: Number(env.API_PORT ?? 3891),
    host: env.API_HOST ?? "127.0.0.1",
    databaseUrl,
    pgliteDir: databaseUrl ? null : env.PGLITE_DIR ?? resolve(ROOT, ".data/pglite"),
    objectStoreDir: env.OBJECT_STORE_DIR || resolve(ROOT, ".data/objects"),
    sessionSecret: env.SESSION_SECRET || fallback("session"),
    signedUrlSecret: env.SIGNED_URL_SECRET || fallback("signed-url"),
    sessionIdleMinutes: Number(env.SESSION_IDLE_MINUTES ?? (appMode === "demo" ? 480 : 30)),
    demoAnchor: env.DEMO_NOW_ANCHOR || DEMO_ANCHOR,
    aiProvider: env.AI_PROVIDER === "claude" ? "claude" : "demo",
    aiModel: env.AI_MODEL || "claude-sonnet-5-5",
    webhookSecrets: {
      bank_demo: env.WEBHOOK_SECRET_BANK_DEMO || fallback("webhook-bank-demo"),
      gateway_demo: env.WEBHOOK_SECRET_GATEWAY_DEMO || fallback("webhook-gateway-demo"),
      esign_sandbox: env.WEBHOOK_SECRET_ESIGN_SANDBOX || fallback("webhook-esign-sandbox"),
      invoice_sandbox: env.WEBHOOK_SECRET_INVOICE_SANDBOX || fallback("webhook-invoice-sandbox"),
      lms_sandbox: env.WEBHOOK_SECRET_LMS_SANDBOX || fallback("webhook-lms-sandbox"),
      crm: env.WEBHOOK_SECRET_CRM || fallback("webhook-crm")
    },
    webOrigin: env.WEB_ORIGIN || "http://127.0.0.1:3890",
    embeddedWorkers: env.EMBEDDED_WORKERS ? env.EMBEDDED_WORKERS === "true" : !databaseUrl,
    secureCookies: env.NODE_ENV === "production"
  };
}
