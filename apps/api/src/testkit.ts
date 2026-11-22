/** Bộ công cụ test API: PGlite trong bộ nhớ + dữ liệu minh hoạ + inject có cookie phiên. */
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { openDb, seedFixtures, type Db } from "@taki/db";
import { anchoredClock, type Clock } from "@taki/domain";
import { drainQueues, type RuntimeDeps } from "@taki/runtime";
import { DEMO_ANCHOR } from "@taki/test-fixtures";
import { loadConfig } from "./config";
import { buildServer } from "./server";

export interface TestApp {
  app: FastifyInstance;
  db: Db;
  clock: Clock;
  drain(): Promise<void>;
  login(email: string, tenantId?: string): Promise<Agent>;
  close(): Promise<void>;
}

export interface Agent {
  cookie: string;
  get(url: string): Promise<LightMyRequestResponse>;
  post(url: string, body?: unknown, headers?: Record<string, string>): Promise<LightMyRequestResponse>;
  patch(url: string, body?: unknown, headers?: Record<string, string>): Promise<LightMyRequestResponse>;
  del(url: string, headers?: Record<string, string>): Promise<LightMyRequestResponse>;
}

export async function createTestApp(): Promise<TestApp> {
  const db = await openDb({});
  await seedFixtures(db);
  const clock = anchoredClock(DEMO_ANCHOR);
  const config = { ...loadConfig({ APP_MODE: "demo", SESSION_SECRET: "test-secret-0123456789", SIGNED_URL_SECRET: "test-signed-0123456789" } as NodeJS.ProcessEnv), pgliteDir: null, embeddedWorkers: false };
  const app = await buildServer({ db, clock, config });
  const deps: RuntimeDeps = { db, clock, adapterConfig: { appMode: "demo", liveEnabled: { meta: false, tiktok: false, google: false } }, workerId: "test" };
  const mkAgent = (cookie: string): Agent => ({
    cookie,
    get: (url) => app.inject({ method: "GET", url, headers: { cookie } }),
    post: (url, body, headers = {}) => app.inject({ method: "POST", url, payload: (body ?? {}) as object, headers: { cookie, ...headers } }),
    patch: (url, body, headers = {}) => app.inject({ method: "PATCH", url, payload: (body ?? {}) as object, headers: { cookie, ...headers } }),
    del: (url, headers = {}) => app.inject({ method: "DELETE", url, headers: { cookie, ...headers } })
  });
  return {
    app,
    db,
    clock,
    drain: () => drainQueues(deps),
    async login(email, tenantId) {
      const r = await app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email } });
      if (r.statusCode !== 200) throw new Error(`login ${email} lỗi ${r.statusCode} ${r.body}`);
      const set = r.cookies.find((c) => c.name === "taki_sid");
      const cookie = `taki_sid=${set!.value}`;
      if (tenantId) {
        const s = await app.inject({ method: "POST", url: "/api/v1/auth/select-tenant", payload: { tenant_id: tenantId }, headers: { cookie } });
        if (s.statusCode !== 200) throw new Error(`select tenant lỗi ${s.body}`);
      }
      return mkAgent(cookie);
    },
    async close() {
      await app.close();
      await db.close();
    }
  };
}
