/** Bộ công cụ test API: PGlite trong bộ nhớ + fixtures + inject có cookie phiên + chạy worker đồng bộ. */
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { openDb, seedFixtures, type Db } from "@taki/db";
import { type Clock } from "@taki/domain";
import { drainQueues, type RuntimeDeps } from "@taki/runtime";
import { DEMO_ANCHOR, DEMO_MFA_CODE, DEMO_PASSWORD } from "@taki/fixtures";
import { loadConfig } from "./config";
import { buildServer } from "./server";
import { PORTAL_COOKIE, SESSION_COOKIE } from "./context";
import { DEMO_STEP_UP_CODE } from "./routes/auth";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setObjectRoot } from "./lib/storage";
import { signWebhook } from "@taki/domain/server";
import "./jobs";

export interface TestApp {
  app: FastifyInstance;
  db: Db;
  clock: Clock & { advance(minutes: number): void };
  deps: RuntimeDeps;
  drain(): Promise<void>;
  login(email: string, opts?: { tenantId?: string; stepUp?: boolean; password?: string }): Promise<Agent>;
  /** Đăng nhập cổng đối tác (cookie phiên partner). stepUp: xác thực tăng cường trong cổng. */
  loginPartner(email: string, opts?: { stepUp?: boolean }): Promise<Agent>;
  /** Đẩy sự kiện nguồn có chữ ký producer tới POST /api/v1/source-events (hoặc chữ ký sai/quá hạn). */
  sourceEvent(env: Record<string, unknown>, opts?: { producer?: string; account?: string; badSignature?: boolean; ageSeconds?: number; idempotencyKey?: string }): Promise<LightMyRequestResponse>;
  /** Gửi sự kiện mô phỏng (CRM/Workspace/People/Drive) có chữ ký đúng (hoặc sai/quá hạn) tới /api/v1/webhooks/:provider. */
  webhook(provider: string, event: { id: string; type: string; merchant_account: string; data: Record<string, unknown> }, opts?: { badSignature?: boolean; ageSeconds?: number }): Promise<LightMyRequestResponse>;
  config: ReturnType<typeof loadConfig>;
  close(): Promise<void>;
}

export interface Agent {
  cookie: string;
  get(url: string): Promise<LightMyRequestResponse>;
  post(url: string, body?: unknown, headers?: Record<string, string>): Promise<LightMyRequestResponse>;
  patch(url: string, body?: unknown, headers?: Record<string, string>): Promise<LightMyRequestResponse>;
  put(url: string, body?: unknown, headers?: Record<string, string>): Promise<LightMyRequestResponse>;
  del(url: string, headers?: Record<string, string>): Promise<LightMyRequestResponse>;
  stepUp(): Promise<void>;
}

let keyN = 0;
/** Header Idempotency-Key mới cho mỗi lần gọi. */
export function idem(prefix = "test"): Record<string, string> {
  keyN++;
  return { "idempotency-key": `${prefix}-${process.pid}-${keyN}-${Date.now()}` };
}

export async function createTestApp(): Promise<TestApp> {
  const db = await openDb({});
  await seedFixtures(db);
  let offset = 0;
  const base = Date.parse(DEMO_ANCHOR);
  const clock = {
    now: () => new Date(base + offset),
    nowIso: () => new Date(base + offset).toISOString(),
    advance: (minutes: number) => { offset += minutes * 60_000; }
  };
  const config = { ...loadConfig({ APP_MODE: "demo", SESSION_SECRET: "test-secret-0123456789", SIGNED_URL_SECRET: "test-signed-0123456789", VITEST: "1" } as NodeJS.ProcessEnv), pgliteDir: null, embeddedWorkers: false };
  const app = await buildServer({ db, clock, config });
  const deps: RuntimeDeps = { db, clock, workerId: "test", appMode: "demo", aiProvider: "demo" };
  setObjectRoot(mkdtempSync(join(tmpdir(), "taki-pos-objects-")));
  const mkAgent = (cookie: string): Agent => {
    const a: Agent = {
      cookie,
      get: (url) => app.inject({ method: "GET", url, headers: { cookie } }),
      post: (url, body, headers = {}) => app.inject({ method: "POST", url, payload: (body ?? {}) as object, headers: { cookie, ...headers } }),
      patch: (url, body, headers = {}) => app.inject({ method: "PATCH", url, payload: (body ?? {}) as object, headers: { cookie, ...headers } }),
      put: (url, body, headers = {}) => app.inject({ method: "PUT", url, payload: (body ?? {}) as object, headers: { cookie, ...headers } }),
      del: (url, headers = {}) => app.inject({ method: "DELETE", url, headers: { cookie, ...headers } }),
      async stepUp() {
        const r = await app.inject({ method: "POST", url: "/api/v1/auth/step-up", payload: { code: DEMO_STEP_UP_CODE }, headers: { cookie } });
        if (r.statusCode !== 200) throw new Error(`step-up lỗi ${r.statusCode} ${r.body}`);
      }
    };
    return a;
  };
  return {
    app,
    db,
    clock,
    deps,
    drain: () => drainQueues(deps),
    config,
    webhook(provider, event, opts = {}) {
      const raw = JSON.stringify(event);
      const ts = Math.floor(clock.now().getTime() / 1000) - (opts.ageSeconds ?? 0);
      const secret = opts.badSignature ? "sai-bi-mat" : config.webhookSecrets[provider] ?? "x";
      return app.inject({ method: "POST", url: `/api/v1/webhooks/${provider}`, payload: raw, headers: { "content-type": "application/json", "x-taki-signature": signWebhook(secret, raw, ts) } });
    },
    async login(email, opts = {}) {
      let r = await app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email, password: opts.password ?? DEMO_PASSWORD, tenant_hint: opts.tenantId } });
      if (r.statusCode !== 200) throw new Error(`login ${email} lỗi ${r.statusCode} ${r.body}`);
      const first = r.json().data;
      if (first.mfa_required) {
        r = await app.inject({ method: "POST", url: "/api/v1/auth/mfa", payload: { challenge_id: first.challenge_id, code: DEMO_MFA_CODE } });
        if (r.statusCode !== 200) throw new Error(`mfa ${email} lỗi ${r.statusCode} ${r.body}`);
      }
      const set = r.cookies.find((c) => c.name === SESSION_COOKIE);
      const cookie = `${SESSION_COOKIE}=${set!.value}`;
      if (opts.tenantId) {
        const s = await app.inject({ method: "POST", url: "/api/v1/auth/select-tenant", payload: { tenant_id: opts.tenantId }, headers: { cookie } });
        if (s.statusCode !== 200) throw new Error(`select tenant lỗi ${s.body}`);
      }
      const agent = mkAgent(cookie);
      if (opts.stepUp) await agent.stepUp();
      return agent;
    },
    async loginPartner(email, opts = {}) {
      const r = await app.inject({ method: "POST", url: "/api/v1/portal/auth/session", payload: { email, password: DEMO_PASSWORD } });
      if (r.statusCode !== 200) throw new Error(`login đối tác ${email} lỗi ${r.statusCode} ${r.body}`);
      const set = r.cookies.find((c) => c.name === PORTAL_COOKIE);
      const agent = mkAgent(`${PORTAL_COOKIE}=${set!.value}`);
      if (opts.stepUp) {
        const s = await app.inject({ method: "POST", url: "/api/v1/portal/auth/step-up", payload: { code: DEMO_STEP_UP_CODE }, headers: { cookie: agent.cookie } });
        if (s.statusCode !== 200) throw new Error(`step-up cổng lỗi ${s.statusCode} ${s.body}`);
      }
      return agent;
    },
    sourceEvent(env, opts = {}) {
      const raw = JSON.stringify(env);
      const producer = opts.producer ?? "app05";
      const ts = Math.floor(clock.now().getTime() / 1000) - (opts.ageSeconds ?? 0);
      const secret = opts.badSignature ? "sai-bi-mat" : config.webhookSecrets[producer] ?? "x";
      return app.inject({ method: "POST", url: "/api/v1/source-events", payload: raw, headers: { "content-type": "application/json", "x-source-producer": producer, "x-source-account": opts.account ?? "APP05-TAKI", "x-source-signature": signWebhook(secret, raw, ts), "idempotency-key": opts.idempotencyKey ?? String(env.event_id ?? "missing") } });
    },
    async close() {
      await app.close();
      await db.close();
    }
  };
}
