/**
 * S04 Kết nối và chất lượng dữ liệu (/connections).
 * - Token/secret không bao giờ trả về client; secret_ref (tham chiếu vault) chỉ hiện với người có connection.manage.
 * - Capability unknown KHÔNG trở thành supported khi chưa có contract test thật (T012). Bản demo chỉ cập nhật
 *   checked_at + test_result và giữ nguyên unknown.
 * - OAuth: state ngẫu nhiên (lưu hash), PKCE S256, redirect_uri theo allowlist, hết hạn 10 phút, dùng một lần.
 *   Callback là route PUBLIC: state sai/hết hạn/đã dùng/khác người → từ chối và không lưu gì (T009).
 *   Bản demo không gọi Google: URL ủy quyền là URL minh hoạ trỏ về callback nội bộ, gắn nhãn rõ.
 * - Thu hồi: status revoked, xoá secret_ref, hạ capability, vô hiệu kế hoạch ghi chưa thực thi; giữ lịch sử.
 */
import type { FastifyInstance } from "fastify";
import { randomBytes, createHash } from "node:crypto";
import { z } from "zod";
import { DomainError, zReason } from "@taki/contracts";
import { newId, ratio } from "@taki/domain";
import { redact, sha256 } from "@taki/domain/hash";
import { writeAudit, writeOutbox } from "@taki/runtime";
import { SESSION_COOKIE, loadSession, projectAllowed, verifySessionCookie, type Ctx, type MembershipRow } from "../../context";
import type { ServerDeps } from "../../server";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import {
  CAPABILITY_REGISTRY, CMS_PROVIDERS, CONNECT_METHOD, DEMO_READ_SCOPES, OAUTH_PROVIDERS, PROVIDER_NAME, connectionFreshness, invalidateWritePlans, isWriteCapability, requireAny, type Freshness
} from "./g1-shared";

const DEFAULT_REDIRECTS = ["http://127.0.0.1:3770/api/v1/connections/oauth/callback", "http://localhost:3770/api/v1/connections/oauth/callback"];
const STATE_TTL_MIN = 10;

/** Allowlist redirect_uri: so khớp tuyệt đối (không prefix). Cấu hình qua OAUTH_REDIRECT_ALLOWLIST (phân tách dấu phẩy). */
export function redirectAllowlist(): string[] {
  const env = (process.env.OAUTH_REDIRECT_ALLOWLIST ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return env.length ? env : DEFAULT_REDIRECTS;
}

const b64url = (b: Buffer) => b.toString("base64url");

interface ConnFull {
  id: string; project_id: string; site_id: string | null; provider: string; label: string; mode: string; account_ref: string | null; status: string; secret_ref: string | null; scopes: string[];
  api_version: string | null; last_sync_at: Date | null; data_through: string | null; expected_lag_days: number; completeness: string; last_error: string | null; limitations: string[];
  created_at: Date; updated_at: Date; version: number; revoked_at: Date | null; revoked_reason: string | null; domain: string | null;
}
interface CapRow { id: string; connection_id: string; capability: string; status: string; account_scope: string | null; api_version: string | null; documentation_ref: string | null; test_result: string | null; note: string | null; checked_at: Date | null }

const CONN_COLS = "c.id, c.project_id, c.site_id, c.provider, c.label, c.mode, c.account_ref, c.status, c.secret_ref, c.scopes, c.api_version, c.last_sync_at, c.data_through::text AS data_through, c.expected_lag_days, c.completeness, c.last_error, c.limitations, c.created_at, c.updated_at, c.version, c.revoked_at, c.revoked_reason, s.domain";

async function loadConn(ctx: Ctx, id: string): Promise<ConnFull> {
  const p = ctx.requireProject();
  const c = (await ctx.q<ConnFull>(`SELECT ${CONN_COLS} FROM connections c LEFT JOIN sites s ON s.id = c.site_id WHERE c.id = $1`, [id]))[0];
  if (!c || c.project_id !== p.id) throw new DomainError("NOT_FOUND");
  return c;
}

function capView(provider: string, c: CapRow) {
  return { id: c.id, capability: c.capability, status: c.status, write: isWriteCapability(provider, c.capability), account_scope: c.account_scope, api_version: c.api_version, documentation_ref: c.documentation_ref, test_result: c.test_result, note: c.note, checked_at: iso(c.checked_at) };
}

function connView(ctx: Ctx, c: ConnFull, caps: CapRow[]) {
  const freshness = connectionFreshness(ctx, c);
  const capabilities = caps.filter((x) => x.connection_id === c.id).map((x) => capView(c.provider, x));
  const writes = capabilities.filter((x) => x.write);
  const writeReady = c.status === "connected" && writes.some((x) => x.status === "supported");
  const manage = ctx.has("connection.manage");
  const method = CONNECT_METHOD[c.provider] ?? "secret";
  const hours = c.last_sync_at ? Math.round(((ctx.now().getTime() - new Date(c.last_sync_at).getTime()) / 3_600_000) * 10) / 10 : null;
  return {
    id: c.id,
    provider: c.provider,
    provider_name: PROVIDER_NAME[c.provider] ?? c.provider,
    label: c.label,
    mode: c.mode,
    status: c.status,
    account_ref: c.account_ref,
    scopes: c.scopes,
    api_version: c.api_version,
    site_id: c.site_id,
    site_domain: c.domain,
    last_sync_at: iso(c.last_sync_at),
    hours_since_sync: hours,
    data_through: c.data_through,
    expected_lag_days: c.expected_lag_days,
    freshness,
    completeness: c.completeness,
    limitations: c.limitations,
    last_error: c.last_error ? redact(c.last_error) : null,
    has_secret: Boolean(c.secret_ref),
    ...(manage ? { secret_ref: c.secret_ref } : {}),
    revoked_at: iso(c.revoked_at),
    revoked_reason: c.revoked_reason,
    version: c.version,
    connect_method: method,
    capabilities,
    write_capabilities: writes.length,
    write_ready: writeReady,
    write_note: !writes.length ? "Nguồn chỉ đọc" : writeReady ? `Ghi được: ${writes.filter((x) => x.status === "supported").map((x) => x.capability).join(", ")}` : c.status !== "connected" ? `Chặn ghi: kết nối đang ${c.status}` : "Chặn ghi: capability ghi chưa xác minh (unknown không được coi là supported)",
    can: {
      sync: ctx.has("connection.sync") && c.status === "connected",
      check: (ctx.has("connection.sync") || manage) && c.status !== "revoked",
      connect: manage && method === "oauth" && c.status !== "connected",
      revoke: manage && c.status !== "revoked" && c.status !== "not_connected"
    },
    disabled_reason: {
      sync: !ctx.has("connection.sync") ? "Cần quyền đồng bộ nguồn" : c.status === "expired" ? "Token hết hạn: cấp quyền lại trước khi đồng bộ; vẫn đọc được snapshot cũ (stale)" : c.status === "revoked" ? "Kết nối đã thu hồi" : c.status !== "connected" ? "Chưa kết nối" : null,
      connect: !manage ? "Cần quyền quản trị kết nối (Tenant Admin)" : method !== "oauth" ? (method === "import" ? "Nguồn nhập theo file/bản xuất định kỳ; chưa có luồng nhập trên màn này" : "Provider dùng secret/API key: cần vault production, bản demo không nhận secret") : c.status === "connected" ? "Đã kết nối" : null,
      revoke: !manage ? "Cần quyền quản trị kết nối (Tenant Admin)" : c.status === "revoked" ? "Đã thu hồi" : c.status === "not_connected" ? "Chưa có credential để thu hồi" : null
    }
  };
}

const FRESH_RANK: Record<Freshness, number> = { fresh: 0, unknown: 1, delayed: 2, stale: 3 };

export async function registerConnections(app: FastifyInstance, deps: ServerDeps) {
  app.get("/api/v1/connections", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("connection.read");
    const p = ctx.requireProject();
    const f = z.object({ site_id: z.string().max(80).optional(), provider: z.string().max(40).optional(), status: z.string().max(20).optional() }).parse(req.query ?? {});
    if (f.site_id) await ctx.site(f.site_id);
    const all = await ctx.q<ConnFull>(`SELECT ${CONN_COLS} FROM connections c LEFT JOIN sites s ON s.id = c.site_id WHERE c.project_id = $1 ORDER BY c.created_at, c.id`, [p.id]);
    const rows = all.filter((c) => (!f.site_id || c.site_id === f.site_id || c.site_id === null) && (!f.provider || c.provider === f.provider) && (!f.status || c.status === f.status));
    const ids = all.map((c) => c.id);
    const [caps, syncs, parts, dq] = ids.length
      ? await Promise.all([
          ctx.q<CapRow>("SELECT id, connection_id, capability, status, account_scope, api_version, documentation_ref, test_result, note, checked_at FROM capability_checks WHERE connection_id = ANY($1) ORDER BY capability", [ids]),
          ctx.q("SELECT id, connection_id, source, partition_key, window_start::text, window_end::text, state, watermark, checkpoint, row_count, checksum, data_through::text, error, retry_after, job_id, started_at, finished_at, created_at FROM sync_jobs WHERE connection_id = ANY($1) ORDER BY created_at DESC LIMIT 60", [ids]),
          ctx.q("SELECT id, connection_id, source, partition_key, revision, row_count, checksum, schema_hash, state, data_through::text, note, ingested_at FROM source_partitions WHERE connection_id = ANY($1) ORDER BY partition_key, revision DESC", [ids]),
          ctx.q<{ id: string; connection_id: string; check_type: string; status: string; detail: string; observed_at: Date }>("SELECT id, connection_id, check_type, status, detail, observed_at FROM data_quality_checks WHERE connection_id = ANY($1) ORDER BY observed_at DESC", [ids])
        ])
      : [[], [], [], []];
    const views = rows.map((c) => connView(ctx, c, caps));
    const byId = new Map(all.map((c) => [c.id, c]));
    const label = (cid: string) => (byId.get(cid) ? `${PROVIDER_NAME[byId.get(cid)!.provider] ?? byId.get(cid)!.provider}` : cid);
    const sites = await ctx.sites();
    // Provider kỳ vọng nhưng chưa cấu hình: hiển thị "Chưa cấu hình", không giả là đã kết nối.
    const expected = ["gsc", "ga4", ...new Set(sites.map((s) => (CMS_PROVIDERS as readonly string[]).includes(s.cms_type) ? s.cms_type : "wordpress")), "crm", "serp_provider", "bing_wmt"];
    const notConfigured = [...new Set(expected)].filter((prov) => !all.some((c) => c.provider === prov)).map((prov) => ({ provider: prov, provider_name: PROVIDER_NAME[prov] ?? prov, status: "not_configured", connect_method: CONNECT_METHOD[prov] ?? "secret" }));
    const connected = all.filter((c) => c.status === "connected");
    const dqPass = dq.filter((d) => d.status === "pass").length;
    const quality = {
      completeness: ratio(connected.filter((c) => c.completeness === "complete").length, connected.length, { zero: "Chưa có nguồn đã kết nối" }),
      consistency: ratio(dqPass, dq.length, { zero: "Chưa có kiểm tra chất lượng" }),
      on_time: ratio(connected.filter((c) => connectionFreshness(ctx, c) === "fresh").length, connected.filter((c) => c.data_through).length, { zero: "Chưa có nguồn có ngày dữ liệu" }),
      open_issues: dq.filter((d) => d.status !== "pass").length + all.filter((c) => ["expired", "error"].includes(c.status)).length,
      checks: { pass: dqPass, warn: dq.filter((d) => d.status === "warn").length, fail: dq.filter((d) => d.status === "fail").length },
      definitions: { completeness: "Nguồn đã kết nối có completeness = complete / nguồn đã kết nối", consistency: "Kiểm tra chất lượng đạt / tổng kiểm tra", on_time: "Nguồn có data_through trong độ trễ kỳ vọng / nguồn có ngày dữ liệu" }
    };
    const issues: { kind: string; severity: string; title: string; connection_id: string | null; action: "check" | "connect" | "sync" | "none" }[] = [];
    for (const c of all) {
      if (c.status === "expired") issues.push({ kind: "connection_expired", severity: "high", title: `${label(c.id)}: token hết hạn, chặn ghi, snapshot cũ gắn nhãn stale`, connection_id: c.id, action: "connect" });
      if (c.status === "error") issues.push({ kind: "connection_error", severity: "high", title: `${label(c.id)}: lỗi kết nối`, connection_id: c.id, action: "check" });
      if (c.status === "pending_auth") issues.push({ kind: "pending_auth", severity: "medium", title: `${label(c.id)}: đang chờ cấp quyền OAuth`, connection_id: c.id, action: "connect" });
      const unknownWrites = caps.filter((x) => x.connection_id === c.id && x.status === "unknown" && isWriteCapability(c.provider, x.capability));
      if (unknownWrites.length && c.status === "connected") issues.push({ kind: "capability_unknown", severity: "medium", title: `${label(c.id)}: ${unknownWrites.map((x) => x.capability).join(", ")} chưa xác minh quyền ghi`, connection_id: c.id, action: "check" });
    }
    for (const d of dq.filter((x) => x.status !== "pass")) issues.push({ kind: d.check_type, severity: d.status === "fail" ? "high" : "medium", title: `${label(d.connection_id)}: ${d.detail}`, connection_id: d.connection_id, action: "sync" });
    for (const s of (syncs as any[]).filter((x) => ["rate_limited", "quarantined", "needs_reauth", "failed"].includes(x.state)).slice(0, 5)) issues.push({ kind: `sync_${s.state}`, severity: s.state === "needs_reauth" ? "high" : "medium", title: `${label(s.connection_id)}: đồng bộ ${s.partition_key} ${s.state === "rate_limited" ? "bị giới hạn tần suất (giữ checkpoint)" : s.state === "quarantined" ? "bị cách ly" : s.state === "needs_reauth" ? "cần cấp quyền lại" : "thất bại"}`, connection_id: s.connection_id, action: s.state === "needs_reauth" ? "connect" : "sync" });
    for (const n of notConfigured) issues.push({ kind: "not_configured", severity: "low", title: `${n.provider_name}: chưa cấu hình`, connection_id: null, action: "none" });
    const sevRank: Record<string, number> = { high: 0, medium: 1, low: 2 };
    issues.sort((a, b) => sevRank[a.severity] - sevRank[b.severity]);
    const primary = all.find((c) => c.provider === "gsc" && (c.account_ref ?? "").startsWith("sc-domain:")) ?? all.find((c) => c.provider === "gsc") ?? null;
    const fr = primary ? connectionFreshness(ctx, primary) : "unknown";
    const worst = connected.reduce<Freshness>((w, c) => (c.data_through && FRESH_RANK[connectionFreshness(ctx, c)] > FRESH_RANK[w] ? connectionFreshness(ctx, c) : w), "fresh");
    const warnings: string[] = [];
    for (const c of all) if (c.status === "expired") warnings.push(`${c.label}: token hết hạn; số liệu chỉ tới ${c.data_through ?? "chưa rõ"} (stale), mọi thao tác ghi bị chặn`);
    for (const c of connected) if (c.data_through && connectionFreshness(ctx, c) !== "fresh") warnings.push(`${c.label}: dữ liệu tới ${c.data_through} (${connectionFreshness(ctx, c) === "stale" ? "cũ" : "trễ"} so với độ trễ kỳ vọng ${c.expected_lag_days} ngày)`);
    if (ctx.config.appMode === "demo") warnings.push("Chế độ minh hoạ: kết nối và đồng bộ dùng adapter demo, không gọi API Google/CMS thật");
    return sendOk(reply, {
      project: { id: p.id, name: p.name },
      connections: views,
      not_configured: notConfigured,
      sync_jobs: (syncs as any[]).map((s) => ({ ...s, provider: byId.get(s.connection_id)?.provider ?? null, error: s.error ? redact(s.error) : null, retry_after: iso(s.retry_after), started_at: iso(s.started_at), finished_at: iso(s.finished_at), created_at: iso(s.created_at) })),
      partitions: (parts as any[]).map((x) => ({ ...x, provider: byId.get(x.connection_id)?.provider ?? null, ingested_at: iso(x.ingested_at) })),
      quality_checks: dq.map((d) => ({ ...d, provider: byId.get(d.connection_id)?.provider ?? null, observed_at: iso(d.observed_at) })),
      quality,
      issues: issues.slice(0, 20),
      oauth: { providers: OAUTH_PROVIDERS, redirect_allowlist: ctx.has("connection.manage") ? redirectAllowlist() : null, mode: ctx.config.appMode },
      sites: sites.map((s) => ({ id: s.id, domain: s.domain, verified: s.verified, cms_type: s.cms_type }))
    }, ctx.meta({ site_id: f.site_id ?? null, data_through: primary?.data_through ?? null, freshness: connected.length ? (FRESH_RANK[worst] > FRESH_RANK[fr] ? worst : fr) : "unknown", completeness: connected.some((c) => c.completeness !== "complete") ? "partial" : connected.length ? "complete" : "unknown", definition_version: "connections_v1", warnings }));
  });

  /** Kiểm tra capability (Kiểm tra quyền). Demo: cập nhật checked_at + test_result; unknown giữ nguyên unknown. */
  app.post("/api/v1/connections/:id/check", async (req, reply) =>
    withIdempotency(req, reply, "POST /connections/:id/check", async () => {
      const ctx = req.ctx;
      requireAny(ctx, "connection.sync", "connection.manage");
      const c = await loadConn(ctx, (req.params as { id: string }).id);
      z.strictObject({}).parse(req.body ?? {});
      if (c.status === "revoked") throw new DomainError("CONFLICT", "Kết nối đã thu hồi: cấp quyền lại trước khi kiểm tra");
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const existing = (await q.query<CapRow>("SELECT id, connection_id, capability, status, account_scope, api_version, documentation_ref, test_result, note, checked_at FROM capability_checks WHERE connection_id = $1", [c.id])).rows;
        for (const r of CAPABILITY_REGISTRY[c.provider] ?? []) {
          if (existing.some((e) => e.capability === r.capability)) continue;
          const id = newId("cap");
          await q.query("INSERT INTO capability_checks (id, tenant_id, connection_id, capability, status, documentation_ref, test_result, note, checked_at) VALUES ($1,$2,$3,$4,'unknown',$5,'Chưa chạy contract test',$6,NULL)", [id, ctx.tenant.id, c.id, r.capability, r.doc, r.note ?? null]);
          existing.push({ id, connection_id: c.id, capability: r.capability, status: "unknown", account_scope: null, api_version: null, documentation_ref: r.doc, test_result: null, note: r.note ?? null, checked_at: null });
        }
        const changes: { capability: string; from: string; to: string }[] = [];
        let writeDowngrade = false;
        for (const e of existing) {
          let status = e.status;
          let result: string;
          if (c.status === "expired" || c.status === "error") {
            status = e.status === "unsupported" ? "unsupported" : e.status === "unknown" ? "unknown" : "degraded";
            result = `Kết nối đang ${c.status === "expired" ? "hết hạn token" : "lỗi"}: không kiểm tra được, cần cấp quyền lại`;
          } else if (c.status === "not_connected" || c.status === "pending_auth") {
            status = e.status === "unsupported" ? "unsupported" : "unknown";
            result = "Chưa kết nối: chưa kiểm tra được capability";
          } else if (e.status === "supported") {
            result = ctx.config.appMode === "demo" ? "Contract test adapter minh hoạ đạt (demo); chưa chạy contract test live" : "Giữ kết quả contract test gần nhất; chưa chạy lại contract test live";
          } else if (e.status === "unknown") {
            result = "Chưa chạy contract test live: giữ unknown (không coi là supported)";
          } else if (e.status === "degraded") {
            result = "Cần contract test live để khôi phục; giữ degraded";
          } else {
            result = "Không hỗ trợ theo tài liệu/kiểm tra trước đó";
          }
          if (status !== e.status) {
            changes.push({ capability: e.capability, from: e.status, to: status });
            if (e.status === "supported" && isWriteCapability(c.provider, e.capability)) writeDowngrade = true;
          }
          await q.query("UPDATE capability_checks SET status = $2, test_result = $3, checked_at = $4, api_version = coalesce(api_version, $5) WHERE id = $1", [e.id, status, result, now, c.api_version]);
        }
        // Capability ghi bị hạ cấp → kế hoạch ghi phụ thuộc chưa thực thi mất hiệu lực (docs/01 mục 6).
        const inv = writeDowngrade && c.site_id ? await invalidateWritePlans(q, c.site_id, `Capability ghi của ${c.provider} bị hạ cấp khi kiểm tra`, now) : { changesets: 0, commands: 0 };
        await ctx.audit(q, { action: "connection.check", object_type: "connection", object_id: c.id, summary: `Kiểm tra ${existing.length} capability của ${c.label} (${ctx.config.appMode === "demo" ? "demo, chưa chạy contract test live" : "live"}); ${changes.length} thay đổi${inv.changesets ? `, vô hiệu ${inv.changesets} changeset` : ""}`, after: { changes } });
        return { checked: existing.length, changes, invalidated: inv };
      });
      const caps = await ctx.q<CapRow>("SELECT id, connection_id, capability, status, account_scope, api_version, documentation_ref, test_result, note, checked_at FROM capability_checks WHERE connection_id = $1 ORDER BY capability", [c.id]);
      return { status: 200, body: { data: { connection_id: c.id, ...out, capabilities: caps.map((x) => capView(c.provider, x)), note: "unknown không được coi là supported; chỉ contract test thật mới nâng trạng thái" }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Bắt đầu OAuth: state ngẫu nhiên (lưu hash) + PKCE S256 + redirect allowlist. Demo trả URL minh hoạ. */
  app.post("/api/v1/connections/auth/start", async (req, reply) =>
    withIdempotency(req, reply, "POST /connections/auth/start", async () => {
      const ctx = req.ctx;
      ctx.require("connection.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({ connection_id: z.string().max(80).optional(), provider: z.enum(OAUTH_PROVIDERS).optional(), site_id: z.string().max(80).optional(), redirect_uri: z.string().max(500).optional() })
        .refine((b) => Boolean(b.connection_id) !== Boolean(b.provider), "Chọn một trong connection_id hoặc provider").parse(req.body ?? {});
      const allow = redirectAllowlist();
      const redirectUri = body.redirect_uri ?? allow[0];
      if (!allow.includes(redirectUri)) throw new DomainError("SCOPE_UNSAFE", "redirect_uri không nằm trong allowlist", { fieldErrors: { redirect_uri: "Không được phép" } });
      const conn: ConnFull | null = body.connection_id ? await loadConn(ctx, body.connection_id) : null;
      const provider = conn?.provider ?? body.provider!;
      if (!(OAUTH_PROVIDERS as readonly string[]).includes(provider)) throw new DomainError("CAPABILITY_UNAVAILABLE", `${PROVIDER_NAME[provider] ?? provider} không dùng OAuth: cần form secret/API key qua vault (chưa có ở bản demo)`);
      if (conn?.status === "connected") throw new DomainError("CONFLICT", "Kết nối đang hoạt động; thu hồi trước nếu cần cấp lại");
      if (ctx.config.appMode !== "demo") throw new DomainError("CAPABILITY_UNAVAILABLE", "Chưa cấu hình OAuth client cho provider ở môi trường live; cần tra tài liệu chính thức, cấu hình client và contract test trước");
      const site = body.site_id ? await ctx.site(body.site_id) : conn?.site_id ? await ctx.site(conn.site_id) : await ctx.pickSite(null);
      const state = b64url(randomBytes(32));
      const verifier = b64url(randomBytes(48));
      const challenge = b64url(createHash("sha256").update(verifier).digest());
      const now = ctx.nowIso();
      const expires = new Date(ctx.now().getTime() + STATE_TTL_MIN * 60_000).toISOString();
      const connId = await ctx.tx(async (q) => {
        let id = conn?.id ?? null;
        if (!id) {
          id = newId("con");
          await q.query(
            "INSERT INTO connections (id, tenant_id, project_id, site_id, provider, label, mode, account_ref, status, secret_ref, scopes, api_version, last_sync_at, data_through, expected_lag_days, completeness, last_error, limitations, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,'demo',NULL,'pending_auth',NULL,ARRAY[]::text[],NULL,NULL,NULL,2,'unknown',NULL,$7,$8,$8,1)",
            [id, ctx.tenant.id, p.id, site.id, provider, `${PROVIDER_NAME[provider]} · ${site.domain} (chờ cấp quyền)`, ["Chế độ minh hoạ: không gọi API Google thật"], now]
          );
          for (const r of CAPABILITY_REGISTRY[provider] ?? []) await q.query("INSERT INTO capability_checks (id, tenant_id, connection_id, capability, status, documentation_ref, test_result, note, checked_at) VALUES ($1,$2,$3,$4,'unknown',$5,'Chưa chạy contract test',$6,NULL)", [newId("cap"), ctx.tenant.id, id, r.capability, r.doc, r.note ?? null]);
        } else {
          await q.query("UPDATE connections SET status = 'pending_auth', updated_at = $2, version = version + 1 WHERE id = $1 AND status <> 'connected'", [id, now]);
        }
        await q.query("INSERT INTO oauth_states (state, tenant_id, user_id, connection_id, provider, code_challenge, redirect_uri, created_at, expires_at, consumed_at, code_verifier, project_id, outcome) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NULL,$10,$11,NULL)", [sha256(state), ctx.tenant.id, ctx.user.id, id, provider, challenge, redirectUri, now, expires, verifier, p.id]);
        await ctx.audit(q, { action: "connection.oauth_start", object_type: "connection", object_id: id, summary: `Bắt đầu cấp quyền OAuth ${PROVIDER_NAME[provider]} (minh hoạ, PKCE S256, hết hạn ${STATE_TTL_MIN} phút)` });
        return id;
      });
      const demoCode = `demo_${b64url(randomBytes(12))}`;
      const authorizeUrl = `${redirectUri}?${new URLSearchParams({ state, code: demoCode }).toString()}`;
      return {
        status: 201,
        body: {
          data: {
            connection_id: connId,
            provider,
            mode: "demo",
            authorize_url: authorizeUrl,
            authorize_label: "URL ủy quyền minh hoạ: mở để giả lập người dùng đồng ý. Không gọi Google, không tạo token thật.",
            code_challenge_method: "S256",
            expires_at: expires,
            redirect_uri: redirectUri
          },
          meta: ctx.meta()
        }
      };
    }, { required: true })
  );

  /** Callback OAuth (PUBLIC). Từ chối mọi state sai/hết hạn/đã dùng/khác người; không lưu token (T009). */
  app.get("/api/v1/connections/oauth/callback", async (req, reply) => {
    const { db, clock, config } = deps;
    const qs = (req.query ?? {}) as Record<string, unknown>;
    const reject = (reason: string) => reply.redirect(`/connections?oauth=error&reason=${encodeURIComponent(reason)}`, 303);
    const state = typeof qs.state === "string" ? qs.state : "";
    const code = typeof qs.code === "string" ? qs.code : "";
    const sid = verifySessionCookie(req.cookies?.[SESSION_COOKIE], config.sessionSecret);
    const session = sid ? await loadSession(db, clock, sid) : null;
    if (!session || !session.tenant_id) return reject("session_required");
    if (!/^[A-Za-z0-9_-]{20,128}$/.test(state)) return reject("state_invalid");
    const tenantId = session.tenant_id;
    const now = clock.nowIso();
    // Đọc tên người dùng NGOÀI transaction (PGlite một kết nối: truy vấn lồng trong transaction sẽ chờ vô hạn).
    const user = (await db.system.query<{ name: string }>("SELECT name FROM users WHERE id = $1", [session.user_id])).rows[0];
    const result = await db.tenantTx(tenantId, async (q) => {
      const st = (await q.query<{ state: string; user_id: string; connection_id: string; provider: string; code_challenge: string | null; code_verifier: string | null; expires_at: Date; consumed_at: Date | null; project_id: string | null }>("SELECT state, user_id, connection_id, provider, code_challenge, code_verifier, expires_at, consumed_at, project_id FROM oauth_states WHERE state = $1 FOR UPDATE", [sha256(state)])).rows[0];
      if (!st || st.user_id !== session.user_id) return { ok: false as const, reason: "state_invalid" };
      if (st.consumed_at) return { ok: false as const, reason: "state_used" };
      if (new Date(st.expires_at).getTime() <= clock.now().getTime()) return { ok: false as const, reason: "state_expired" };
      const mem = (await q.query<MembershipRow>("SELECT id, roles, project_ids, project_roles, status FROM memberships WHERE user_id = $1", [session.user_id])).rows[0];
      if (!mem || mem.status !== "active" || (st.project_id && !projectAllowed(mem, st.project_id))) return { ok: false as const, reason: "state_invalid" };
      if (typeof qs.error === "string") {
        await q.query("UPDATE oauth_states SET consumed_at = $2, outcome = 'denied' WHERE state = $1", [st.state, now]);
        return { ok: false as const, reason: "denied" };
      }
      // PKCE: verifier phải khớp challenge đã gửi (S256).
      const pkceOk = Boolean(st.code_verifier && st.code_challenge && b64url(createHash("sha256").update(st.code_verifier).digest()) === st.code_challenge);
      if (!pkceOk || !code) return { ok: false as const, reason: "code_invalid" };
      if (config.appMode !== "demo" || !code.startsWith("demo_")) {
        await q.query("UPDATE oauth_states SET consumed_at = $2, outcome = 'live_exchange_unavailable' WHERE state = $1", [st.state, now]);
        return { ok: false as const, reason: "live_not_configured" };
      }
      await q.query("UPDATE oauth_states SET consumed_at = $2, outcome = 'connected_demo' WHERE state = $1", [st.state, now]);
      // Không có token thật: secret_ref là tham chiếu minh hoạ, không chứa secret.
      await q.query(
        "UPDATE connections SET status = 'connected', mode = 'demo', secret_ref = $2, scopes = $3, account_ref = coalesce(account_ref, $4), last_error = NULL, revoked_at = NULL, revoked_reason = NULL, limitations = (SELECT array_agg(DISTINCT x) FROM unnest(limitations || $5::text[]) AS x), updated_at = $6, version = version + 1 WHERE id = $1",
        [st.connection_id, `vault://demo/${st.connection_id}`, DEMO_READ_SCOPES[st.provider] ?? [], `${st.provider} (demo)`, ["Kết nối minh hoạ (demo): không có token thật, không gọi API Google"], now]
      );
      await writeAudit(q, { tenant_id: tenantId, project_id: st.project_id, actor_id: session.user_id, actor_name: user?.name ?? null, actor_type: "user", action: "connection.oauth_callback", object_type: "connection", object_id: st.connection_id, summary: `Cấp quyền ${PROVIDER_NAME[st.provider] ?? st.provider} (minh hoạ): không lưu token thật; capability giữ unknown tới khi có contract test`, trace_id: `trc_${String(req.id).replace(/^req_?/, "")}`, at: now });
      return { ok: true as const, connection_id: st.connection_id };
    });
    if (!result.ok) return reject(result.reason);
    return reply.redirect(`/connections?oauth=success&connection_id=${encodeURIComponent(result.connection_id)}`, 303);
  });

  /** Thu hồi kết nối: giữ lịch sử, xoá tham chiếu secret, hạ capability, vô hiệu kế hoạch ghi chưa thực thi. */
  app.post("/api/v1/connections/:id/revoke", async (req, reply) =>
    withIdempotency(req, reply, "POST /connections/:id/revoke", async () => {
      const ctx = req.ctx;
      ctx.require("connection.manage");
      const c = await loadConn(ctx, (req.params as { id: string }).id);
      const body = z.strictObject({ expected_version: z.number().int(), reason: zReason }).parse(req.body ?? {});
      if (c.status === "revoked") throw new DomainError("CONFLICT", "Kết nối đã thu hồi");
      assertVersion(c.version, body.expected_version, "Kết nối");
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        await q.query("UPDATE connections SET status = 'revoked', secret_ref = NULL, revoked_at = $2, revoked_reason = $3, last_error = $4, updated_at = $2, version = version + 1 WHERE id = $1", [c.id, now, body.reason, `Đã thu hồi: ${body.reason}`]);
        await q.query("UPDATE capability_checks SET status = CASE WHEN status = 'unsupported' THEN 'unsupported' WHEN status = 'unknown' THEN 'unknown' ELSE 'degraded' END, note = 'Kết nối đã thu hồi', checked_at = $2 WHERE connection_id = $1", [c.id, now]);
        await q.query("UPDATE oauth_states SET consumed_at = $2, outcome = 'revoked' WHERE connection_id = $1 AND consumed_at IS NULL", [c.id, now]);
        const syncs = await q.query<{ id: string; job_id: string | null }>("UPDATE sync_jobs SET state = 'failed', error = 'Kết nối đã thu hồi', finished_at = $2 WHERE connection_id = $1 AND state IN ('queued','rate_limited') RETURNING id, job_id", [c.id, now]);
        const jobIds = syncs.rows.map((s) => s.job_id).filter((x): x is string => Boolean(x));
        if (jobIds.length) await q.query("UPDATE jobs SET state = 'cancelled', last_error = 'Kết nối đã thu hồi', updated_at = $3 WHERE tenant_id = $1 AND id = ANY($2) AND state = 'queued'", [ctx.tenant.id, jobIds, now]);
        const isCms = (CMS_PROVIDERS as readonly string[]).includes(c.provider);
        const inv = isCms && c.site_id ? await invalidateWritePlans(q, c.site_id, `Kết nối ${c.provider} đã thu hồi`, now) : { changesets: 0, commands: 0 };
        await ctx.audit(q, { action: "connection.revoke", object_type: "connection", object_id: c.id, summary: `Thu hồi ${c.label}: ${body.reason}. Dừng ${syncs.rows.length} đồng bộ đang chờ, vô hiệu ${inv.changesets} changeset và ${inv.commands} lệnh ghi chưa thực thi. Giữ dữ liệu lịch sử`, before: { status: c.status }, after: { status: "revoked" } });
        await ctx.outbox(q, { aggregate_type: "connection", aggregate_id: c.id, aggregate_version: c.version + 1, type: "ConnectionRevoked", payload: { provider: c.provider, site_id: c.site_id } });
        return { cancelled_syncs: syncs.rows.length, invalidated_changesets: inv.changesets, cancelled_commands: inv.commands };
      });
      return { status: 200, body: { data: { connection_id: c.id, status: "revoked", version: c.version + 1, ...out, history_kept: true }, meta: ctx.meta() } };
    }, { required: true })
  );
}
