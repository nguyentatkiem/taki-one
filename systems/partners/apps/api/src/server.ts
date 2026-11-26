/**
 * Fastify app. API nội bộ /api/v1 của TAKI Đối tác · CTV · Affiliate (App 10). Hợp đồng nội bộ đề xuất (api_contract.yaml), không phải API của CRM/App 05.
 * - Nhân viên: cookie taki_pos_sid (phiên staff) + membership kiểm tra mỗi request → req.ctx; quyền bản ghi ở lib/access.ts.
 * - Cổng đối tác (/api/v1/portal/*): cookie taki_pos_psid (phiên partner), ctx.partner lấy từ phiên; token đối tác KHÔNG dùng được endpoint quản trị
 *   và phiên nhân viên không gọi được endpoint cổng (không giả danh đối tác).
 * - Sự kiện nguồn (/api/v1/source-events, /api/v1/webhooks/*): producer ký HMAC, tenant suy từ producer mapping, inbox chống trùng trước khi xử lý.
 * Sự kiện thời gian thực chỉ phát sau khi response thành công. Log không chứa cookie, token, secret hay nội dung tài liệu.
 */
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import type { Db } from "@taki/db";
import type { Clock } from "@taki/domain";
import { newId, scrubTelemetry } from "@taki/domain";
import { redact } from "@taki/domain/hash";
import type { AppConfig } from "./config";
import { PORTAL_COOKIE, SESSION_COOKIE, buildCtx, flushEvents, loadSession, verifySessionCookie } from "./context";
import { bigintReplacer, mapError, problem } from "./http";
import { registerAuthRoutes } from "./routes/auth";
import { registerModuleRoutes } from "./routes";
import { registerTakiOneRoutes } from "./routes/taki-one";

export interface ServerDeps {
  db: Db;
  clock: Clock;
  config: AppConfig;
  /** Thu thập route (sinh OpenAPI từ route thật). */
  onRoute?: (method: string | string[], url: string) => void;
}

const PUBLIC_ROUTES = new Set(["/api/v1/auth/session", "/api/v1/auth/mfa", "/api/v1/auth/demo-info", "/api/v1/health", "/api/v1/auth/logout", "/api/v1/auth/recover", "/api/v1/portal/auth/session", "/api/v1/portal/auth/logout", "/api/v1/source-events"]);
const PUBLIC_PREFIXES = ["/api/v1/webhooks/", "/api/v1/r/"];
const SESSION_ONLY_ROUTES = new Set(["/api/v1/me", "/api/v1/me/workspaces", "/api/v1/auth/select-tenant", "/api/v1/portal/me"]);

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: string;
  }
}

export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? "warn", redact: ["req.headers.cookie", "req.headers.authorization", "req.headers[\"x-signature\"]"] },
    genReqId: () => newId("req"),
    bodyLimit: 2 * 1024 * 1024,
    trustProxy: true
  });
  if (deps.onRoute) app.addHook("onRoute", (o) => deps.onRoute!(o.method, o.url));
  app.setReplySerializer((payload) => JSON.stringify(payload, bigintReplacer));
  await app.register(cookie, { secret: deps.config.sessionSecret });
  // Giữ raw body để xác thực chữ ký webhook (HMAC trên đúng byte nhận được)
  app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
    const raw = String(body ?? "");
    req.rawBody = raw;
    try {
      done(null, raw.length ? JSON.parse(raw) : {});
    } catch (e) {
      (e as { statusCode?: number }).statusCode = 400;
      done(e as Error, undefined);
    }
  });
  // Tệp tải lên (nạp tài liệu): nhận byte thô, kiểm MIME/kích thước/mã độc ở lib (không tin Content-Type client)
  app.addContentTypeParser(["application/octet-stream", "application/pdf", "text/plain", "text/markdown", "image/png", "image/jpeg", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"], { parseAs: "buffer", bodyLimit: 25 * 1024 * 1024 }, (_req, body, done) => {
    done(null, body);
  });
  app.decorateRequest("ctx", null as any);
  app.decorateRequest("sessionInfo", null as any);

  app.addHook("onRequest", async (req, reply) => {
    reply.header("x-request-id", req.id);
    reply.header("cache-control", "no-store");
    const path = req.url.split("?")[0];
    if (!path.startsWith("/api/v1/") || PUBLIC_ROUTES.has(path) || PUBLIC_PREFIXES.some((p) => path.startsWith(p))) return;
    const trace = `trc_${String(req.id).replace(/^req_?/, "")}`;
    // Tách loại phiên: cổng đối tác chỉ nhận cookie phiên partner; mọi endpoint khác chỉ nhận cookie phiên staff
    const portal = path.startsWith("/api/v1/portal/");
    const sid = verifySessionCookie(req.cookies[portal ? PORTAL_COOKIE : SESSION_COOKIE], deps.config.sessionSecret);
    const loaded = sid ? await loadSession(deps.db, deps.clock, sid, deps.config.sessionIdleMinutes) : null;
    const session = loaded && loaded.kind === (portal ? "partner" : "staff") ? loaded : null;
    if (!session) return reply.status(401).type("application/problem+json").send(problem("AUTH_REQUIRED", trace, undefined, undefined, undefined, undefined, String(req.id)));
    req.sessionInfo = session;
    await deps.db.system.query("UPDATE sessions SET last_seen_at = $2 WHERE id = $1", [session.id, deps.clock.nowIso()]);
    if (SESSION_ONLY_ROUTES.has(path)) return;
    if (!session.tenant_id) return reply.status(403).type("application/problem+json").send(problem("SCOPE_DENIED", trace, "Chưa chọn doanh nghiệp", undefined, undefined, undefined, String(req.id)));
    try {
      req.ctx = await buildCtx(req, deps, session);
    } catch (e) {
      const m = mapError(e);
      return reply.status(m.status).type("application/problem+json").send(problem(m.code, trace, m.detail, undefined, undefined, undefined, String(req.id)));
    }
  });

  app.addHook("onResponse", async (req, reply) => {
    if (req.ctx && reply.statusCode < 400 && req.ctx.pendingEvents.length) await flushEvents(req.ctx).catch(() => undefined);
  });

  app.setErrorHandler((err, req, reply) => {
    const m = mapError(err);
    if (req.ctx) req.ctx.pendingEvents.length = 0;
    const trace = req.ctx?.traceId ?? `trc_${String(req.id).replace(/^req_?/, "")}`;
    if (m.status >= 500) req.log.error({ err: redact(String((err as Error)?.stack ?? err)), body: scrubTelemetry(req.body) }, "Lỗi hệ thống");
    reply.status(m.status).type("application/problem+json").send(problem(m.code, trace, m.status >= 500 ? undefined : m.detail, m.fieldErrors, m.context, m.currentVersion, String(req.id)));
  });
  app.setNotFoundHandler((req, reply) => reply.status(404).type("application/problem+json").send(problem("NOT_FOUND", `trc_${req.id}`, "Không có API này", undefined, undefined, undefined, String(req.id))));

  app.get("/api/v1/health", async () => ({ data: { ok: true, mode: deps.config.appMode, db: deps.db.kind, now: deps.clock.nowIso(), ai_provider: deps.config.aiProvider } }));

  const auth = await registerAuthRoutes(app, deps);
  await registerTakiOneRoutes(app, deps, auth);
  await registerModuleRoutes(app, deps);
  return app;
}
