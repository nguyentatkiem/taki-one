/** Bộ công cụ test API: PGlite trong bộ nhớ + fixtures + inject có cookie phiên. */
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { openDb, seedFixtures, type Db } from "@taki/db";
import { fixedClock, type Clock } from "@taki/domain";
import { drainQueues, type RuntimeDeps } from "@taki/runtime";
import { DEMO_ANCHOR } from "@taki/fixtures";
import { loadConfig } from "./config";
import { buildServer } from "./server";
import { SESSION_COOKIE } from "./context";

export interface TestApp {
  app: FastifyInstance;
  db: Db;
  clock: Clock & { advance(minutes: number): void };
  deps: RuntimeDeps;
  drain(): Promise<void>;
  login(email: string, opts?: { tenantId?: string; projectId?: string }): Promise<Agent>;
  close(): Promise<void>;
}

export interface Agent {
  cookie: string;
  get(url: string): Promise<LightMyRequestResponse>;
  post(url: string, body?: unknown, headers?: Record<string, string>): Promise<LightMyRequestResponse>;
  patch(url: string, body?: unknown, headers?: Record<string, string>): Promise<LightMyRequestResponse>;
  put(url: string, body?: unknown, headers?: Record<string, string>): Promise<LightMyRequestResponse>;
  del(url: string, headers?: Record<string, string>): Promise<LightMyRequestResponse>;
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
  void fixedClock;
  const config = { ...loadConfig({ APP_MODE: "demo", SESSION_SECRET: "test-secret-0123456789", SIGNED_URL_SECRET: "test-signed-0123456789" } as NodeJS.ProcessEnv), pgliteDir: null, embeddedWorkers: false };
  const app = await buildServer({ db, clock, config });
  const deps: RuntimeDeps = { db, clock, workerId: "test", appMode: "demo", live: { gsc: false, ga4: false, wordpress: false, crawl: false }, aiProvider: "demo" };
  const mkAgent = (cookie: string): Agent => ({
    cookie,
    get: (url) => app.inject({ method: "GET", url, headers: { cookie } }),
    post: (url, body, headers = {}) => app.inject({ method: "POST", url, payload: (body ?? {}) as object, headers: { cookie, ...headers } }),
    patch: (url, body, headers = {}) => app.inject({ method: "PATCH", url, payload: (body ?? {}) as object, headers: { cookie, ...headers } }),
    put: (url, body, headers = {}) => app.inject({ method: "PUT", url, payload: (body ?? {}) as object, headers: { cookie, ...headers } }),
    del: (url, headers = {}) => app.inject({ method: "DELETE", url, headers: { cookie, ...headers } })
  });
  return {
    app,
    db,
    clock,
    deps,
    drain: () => drainQueues(deps),
    async login(email, opts = {}) {
      const r = await app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email } });
      if (r.statusCode !== 200) throw new Error(`login ${email} lỗi ${r.statusCode} ${r.body}`);
      const set = r.cookies.find((c) => c.name === SESSION_COOKIE);
      const cookie = `${SESSION_COOKIE}=${set!.value}`;
      if (opts.tenantId) {
        const s = await app.inject({ method: "POST", url: "/api/v1/auth/select-tenant", payload: { tenant_id: opts.tenantId }, headers: { cookie } });
        if (s.statusCode !== 200) throw new Error(`select tenant lỗi ${s.body}`);
      }
      if (opts.projectId) {
        const s = await app.inject({ method: "POST", url: "/api/v1/auth/select-project", payload: { project_id: opts.projectId }, headers: { cookie } });
        if (s.statusCode !== 200) throw new Error(`select project lỗi ${s.body}`);
      }
      return mkAgent(cookie);
    },
    async close() {
      await app.close();
      await db.close();
    }
  };
}
