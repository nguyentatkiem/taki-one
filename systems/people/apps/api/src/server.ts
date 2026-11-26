/**
 * Fastify app. API nội bộ /api/v1 của TAKI PEOPLE OS (không phải endpoint của cơ quan thuế, BH hay ngân hàng).
 * Tenant + pháp nhân + phạm vi lấy từ phiên; membership kiểm tra mỗi request. Tác vụ dài trả 202 + job_id + status_url.
 * Log không chứa cookie, token hay payload lương (redact + scrubTelemetry).
 */
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import type { Db } from "@taki/db";
import type { Clock } from "@taki/domain";
import { newId, scrubTelemetry } from "@taki/domain";
import { redact } from "@taki/domain/hash";
import type { AppConfig } from "./config";
import { SESSION_COOKIE, buildCtx, loadSession, verifySessionCookie } from "./context";
import { bigintReplacer, mapError, problem } from "./http";
import { registerAuthRoutes } from "./routes/auth";
import { registerModuleRoutes } from "./routes";

export interface ServerDeps {
  db: Db;
  clock: Clock;
  config: AppConfig;
}

const PUBLIC_ROUTES = new Set(["/api/v1/auth/session", "/api/v1/auth/demo-users", "/api/v1/health", "/api/v1/auth/logout"]);
const SESSION_ONLY_ROUTES = new Set(["/api/v1/me", "/api/v1/me/workspaces", "/api/v1/auth/select-tenant"]);
/** Route nhận webhook/thiết bị dùng chữ ký riêng của connector, không dùng cookie phiên (vẫn kiểm tra trong handler). */
const SIGNED_ROUTES = [/^\/api\/v1\/device-webhooks\//];

export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? "warn", redact: ["req.headers.cookie", "req.headers.authorization", "req.headers['x-device-signature']"] },
    genReqId: () => newId("req"),
    bodyLimit: 5 * 1024 * 1024,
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
    if (!path.startsWith("/api/v1/") || PUBLIC_ROUTES.has(path) || SIGNED_ROUTES.some((r) => r.test(path))) return;
    const trace = `trc_${String(req.id).replace(/^req_?/, "")}`;
    const sid = verifySessionCookie(req.cookies[SESSION_COOKIE], deps.config.sessionSecret);
    const session = sid ? await loadSession(deps.db, deps.clock, sid, deps.config.sessionIdleMinutes) : null;
    if (!session) return reply.status(401).type("application/problem+json").send(problem("AUTH_REQUIRED", trace, undefined, undefined, undefined, undefined, String(req.id)));
    req.sessionInfo = session;
    await deps.db.system.query("UPDATE sessions SET last_seen_at = $2 WHERE id = $1", [session.id, deps.clock.nowIso()]);
    if (SESSION_ONLY_ROUTES.has(path)) return;
    if (!session.tenant_id) return reply.status(403).type("application/problem+json").send(problem("SCOPE_DENIED", trace, "Chưa chọn doanh nghiệp", undefined, undefined, undefined, String(req.id)));
    req.ctx = await buildCtx(req, deps, session);
  });

  app.setErrorHandler((err, req, reply) => {
    const m = mapError(err);
    const trace = req.ctx?.traceId ?? `trc_${String(req.id).replace(/^req_?/, "")}`;
    if (m.status >= 500) req.log.error({ err: redact(String((err as Error)?.stack ?? err)), body: scrubTelemetry(req.body) }, "Lỗi hệ thống");
    reply.status(m.status).type("application/problem+json").send(problem(m.code, trace, m.status >= 500 ? undefined : m.detail, m.fieldErrors, m.context, m.currentVersion, String(req.id)));
  });
  app.setNotFoundHandler((req, reply) => reply.status(404).type("application/problem+json").send(problem("NOT_FOUND", `trc_${req.id}`, "Không có API này", undefined, undefined, undefined, String(req.id))));

  app.get("/api/v1/health", async () => ({ data: { ok: true, mode: deps.config.appMode, db: deps.db.kind, now: deps.clock.nowIso(), ai_provider: deps.config.aiProvider } }));

  await registerAuthRoutes(app, deps);
  await registerModuleRoutes(app, deps);
  return app;
}
