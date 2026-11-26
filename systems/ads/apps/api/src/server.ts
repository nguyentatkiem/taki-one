/**
 * Fastify app. API nội bộ /api/v1 (không phải endpoint của Meta/TikTok/Google).
 * Tenant lấy từ phiên; mọi route nghiệp vụ đi qua buildCtx (membership kiểm tra mỗi request).
 */
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import { DomainError } from "@taki/contracts";
import type { Db } from "@taki/db";
import type { Clock } from "@taki/domain";
import { newId } from "@taki/domain";
import { redact } from "@taki/domain/hash";
import type { AppConfig } from "./config";
import { SESSION_COOKIE, buildCtx, loadSession, verifySessionCookie, type SessionInfo } from "./context";
import { bigintReplacer, errorBody, mapError } from "./http";
import { registerAuthRoutes } from "./routes/auth";
import { registerModuleRoutes } from "./routes";

export interface ServerDeps {
  db: Db;
  clock: Clock;
  config: AppConfig;
}

const PUBLIC_ROUTES = new Set(["/api/v1/auth/session", "/api/v1/auth/demo-users", "/api/v1/health", "/api/v1/auth/logout"]);
const SESSION_ONLY_ROUTES = new Set(["/api/v1/me", "/api/v1/me/workspaces", "/api/v1/auth/select-tenant"]);

export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? "warn", redact: ["req.headers.cookie", "req.headers.authorization"] },
    genReqId: () => newId("req"),
    bodyLimit: 2 * 1024 * 1024,
    trustProxy: true
  });
  app.setReplySerializer((payload) => JSON.stringify(payload, bigintReplacer));
  await app.register(cookie, { secret: deps.config.sessionSecret });

  app.decorateRequest("ctx", null as any);
  app.decorateRequest("sessionInfo", null as any);

  app.addHook("onRequest", async (req, reply) => {
    reply.header("x-request-id", req.id);
    reply.header("cache-control", "no-store");
    const path = req.url.split("?")[0];
    if (!path.startsWith("/api/v1/") || PUBLIC_ROUTES.has(path)) return;
    const sid = verifySessionCookie(req.cookies[SESSION_COOKIE], deps.config.sessionSecret);
    const session = sid ? await loadSession(deps.db, deps.clock, sid) : null;
    if (!session) {
      return reply.status(401).send(errorBody("UNAUTHENTICATED", `corr_${req.id}`));
    }
    (req as FastifyRequest & { sessionInfo: SessionInfo }).sessionInfo = session;
    if (SESSION_ONLY_ROUTES.has(path)) return;
    if (!session.tenant_id) return reply.status(403).send(errorBody("TENANT_FORBIDDEN", `corr_${req.id}`, "Chưa chọn doanh nghiệp"));
    req.ctx = await buildCtx(req, deps, session);
  });

  app.setErrorHandler((err, req, reply) => {
    const m = mapError(err);
    const corr = req.ctx?.correlationId ?? `corr_${req.id}`;
    if (m.status >= 500) req.log.error({ err: redact(String((err as Error)?.stack ?? err)) }, "Lỗi hệ thống");
    reply.status(m.status).send(errorBody(m.code, corr, m.status >= 500 ? undefined : m.message, m.fieldErrors, m.details));
  });
  app.setNotFoundHandler((req, reply) => reply.status(404).send(errorBody("NOT_FOUND", `corr_${req.id}`, "Không có API này")));

  app.get("/api/v1/health", async () => ({ data: { ok: true, mode: deps.config.appMode, db: deps.db.kind, now: deps.clock.nowIso() } }));

  await registerAuthRoutes(app, deps);
  await registerModuleRoutes(app, deps);
  return app;
}

export function forbid(msg?: string): never {
  throw new DomainError("TENANT_FORBIDDEN", msg);
}

declare module "fastify" {
  interface FastifyRequest {
    sessionInfo: SessionInfo;
  }
}
