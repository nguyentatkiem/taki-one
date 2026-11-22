/**
 * S06 Tài khoản quảng cáo và S23 Kết nối tài khoản, kiểm tra quyền.
 * - Danh sách, chi tiết tài khoản trong phạm vi (scopedAccountIds); capability snapshot có hạn, unknown không bao giờ là supported.
 * - Probe tạo snapshot mới (probeDemoCapabilities) nhưng không nâng cấp capability đã biết là unknown/unsupported.
 * - Thu hồi quyền ghi và ngắt kết nối huỷ ngay các thao tác chưa gửi (QUEUED) của tài khoản, có audit.
 * - OAuth mô phỏng (demo): state ngẫu nhiên, chỉ lưu sha256 + hạn; state sai hoặc hết hạn thì huỷ kết nối (T06).
 *   Token không bao giờ ra client; secret_ref chỉ là tham chiếu nội bộ và không xuất hiện trong response nào.
 */
import type { FastifyInstance } from "fastify";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { AUTONOMY_LABEL, CAPABILITY_KEYS, CAPABILITY_LABEL, CONNECTION_STATE_LABEL, DomainError, PLATFORM_LABEL, type AutonomyLevel, type CapabilityKey, type CapabilityState, type ConnectionState, type Platform } from "@taki/contracts";
import { newId } from "@taki/domain";
import { safeEqual, sha256 } from "@taki/domain/hash";
import { DEMO_DISCOVERABLE_ACCOUNTS, probeDemoCapabilities } from "@taki/connectors";
import type { Queryable } from "@taki/db";
import type { ServerDeps } from "../server";
import type { Ctx } from "../context";
import { iso, pageOf, pickSort, sendOk, sortRows } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { audit, outbox } from "../lib/audit";

type Caps = Record<string, { state: CapabilityState; reason: string }>;

const PROVIDERS = ["meta", "tiktok", "google"] as const;
/** Phạm vi OAuth minh hoạ theo từng nền tảng: đọc và ghi tách riêng. */
const SCOPES: Record<Platform, { read: string[]; write: string[] }> = {
  meta: { read: ["ads_read"], write: ["ads_management"] },
  tiktok: { read: ["report.read"], write: ["campaign.write"] },
  google: { read: ["adwords.read"], write: ["adwords.write"] }
};
/** Capability cần quyền ghi: bị thu hồi khi rút quyền ghi hoặc ngắt kết nối. */
const WRITE_CAPS: CapabilityKey[] = ["create_campaign", "update_budget", "pause_entity", "create_creative", "upload_conversion", "manage_rules"];
const STATE_TTL_MS = 10 * 60_000;
const SNAPSHOT_TTL_MS = 24 * 3_600_000;
const SORTS = ["name", "provider_rank", "connection_state", "autonomy", "last_sync_at"] as const;

const hasWriteScope = (scopes: string[]) => scopes.some((s) => /write|management/.test(s));
const isProvider = (p: string): p is Platform => (PROVIDERS as readonly string[]).includes(p);

function apiVersion(provider: string) {
  return `demo-${provider}-adapter-1`;
}

/** Tóm tắt snapshot. Snapshot hết hạn: mọi capability coi như unknown khi quyết định (gateway cũng làm vậy). */
function capSummary(caps: Caps | null, expiresAt: unknown, now: Date) {
  const exp = expiresAt instanceof Date ? expiresAt : expiresAt ? new Date(String(expiresAt)) : null;
  const expired = !caps || !exp || exp.getTime() <= now.getTime();
  const counts: Record<CapabilityState, number> = { supported: 0, unsupported: 0, requires_access: 0, unknown: 0 };
  for (const k of CAPABILITY_KEYS) {
    const st = caps?.[k]?.state ?? "unknown";
    counts[expired ? "unknown" : st] += 1;
  }
  return { total: CAPABILITY_KEYS.length, expired, ...counts };
}

function capList(caps: Caps | null, expired: boolean) {
  return CAPABILITY_KEYS.map((k) => {
    const c = caps?.[k] ?? { state: "unknown" as CapabilityState, reason: "Chưa có thông tin capability" };
    return {
      key: k,
      label: CAPABILITY_LABEL[k],
      state: c.state,
      reason: c.reason,
      write: WRITE_CAPS.includes(k),
      // Quyết định thật: chỉ supported trong snapshot còn hạn mới được dùng
      effective_state: expired ? ("unknown" as CapabilityState) : c.state,
      usable: !expired && c.state === "supported"
    };
  });
}

/** Gộp kết quả probe: không nâng một capability đã biết là unknown/unsupported lên supported chỉ bằng probe chung. */
function mergeProbe(prev: Caps | null, probed: Caps): Caps {
  const out: Caps = {};
  for (const k of CAPABILITY_KEYS) {
    const p = probed[k] ?? { state: "unknown", reason: "Không có thông tin capability" };
    const old = prev?.[k];
    if (p.state === "supported" && old && (old.state === "unknown" || old.state === "unsupported")) {
      const keep = old.reason.startsWith("Giữ giới hạn đã biết") ? old.reason : `Giữ giới hạn đã biết: ${old.reason}. Cần kiểm thử hợp đồng API trước khi bật`;
      out[k] = { state: old.state, reason: keep };
    } else {
      out[k] = { state: p.state, reason: p.reason || "Đã kiểm tra trên tài khoản demo" };
    }
  }
  return out;
}

/** Phạm vi quyền hiệu lực của một tài khoản: tài khoản đã bị rút quyền ghi thì bỏ phạm vi ghi. */
function effectiveScopes(scopes: string[], writeEnabled: boolean) {
  return writeEnabled ? scopes : scopes.filter((s) => !/write|management/.test(s));
}

function probeFor(provider: Platform, connectionState: string, scopes: string[], prev: Caps | null): Caps {
  return mergeProbe(prev, probeDemoCapabilities(provider, connectionState, scopes) as Caps);
}

function connectionLabel(s: string) {
  return CONNECTION_STATE_LABEL[s as ConnectionState] ?? s;
}

/** Huỷ các thao tác chưa gửi (QUEUED) của tài khoản: không gửi lên nền tảng nữa, giải phóng giữ chỗ ngân sách, đóng plan. */
async function cancelQueuedOperations(q: Queryable, ctx: Ctx, accountIds: string[], code: string, message: string) {
  if (!accountIds.length) return { cancelled: [] as { id: string; plan_id: string; target_id: string }[], plans: [] as { id: string; state: string }[] };
  const now = ctx.nowIso();
  const cancelled = (
    await q.query<{ id: string; plan_id: string; target_id: string }>(
      "UPDATE action_operations SET state = 'CANCELLED', error_code = $2, error_message = $3, next_attempt_at = NULL, lease_owner = NULL, lease_until = NULL, updated_at = $4, version = version + 1 WHERE account_id = ANY($1) AND state = 'QUEUED' RETURNING id, plan_id, target_id",
      [accountIds, code, message, now]
    )
  ).rows;
  for (const op of cancelled) {
    const r = (await q.query<{ id: string; envelope_id: string; amount_minor: string | bigint; state: string }>("SELECT id, envelope_id, amount_minor, state FROM budget_reservations WHERE action_id = $1 FOR UPDATE", [op.id])).rows[0];
    if (r && r.state === "held") {
      await q.query("UPDATE budget_reservations SET state = 'released', updated_at = $2 WHERE id = $1", [r.id, now]);
      await q.query("UPDATE budget_envelopes SET reserved_minor = GREATEST(reserved_minor - $2, 0), updated_at = $3, version = version + 1 WHERE id = $1", [r.envelope_id, String(r.amount_minor), now]);
    }
  }
  const planIds = [...new Set(cancelled.map((o) => o.plan_id))];
  const plans: { id: string; state: string }[] = [];
  for (const pid of planIds) {
    const plan = (await q.query<{ id: string; proposal_id: string | null; correlation_id: string; title: string; state: string }>("SELECT id, proposal_id, correlation_id, title, state FROM action_plans WHERE id = $1 FOR UPDATE", [pid])).rows[0];
    if (!plan) continue;
    const ops = (await q.query<{ state: string }>("SELECT state FROM action_operations WHERE plan_id = $1", [pid])).rows;
    const n = cancelled.filter((o) => o.plan_id === pid).length;
    await audit(q, ctx, { action: "action.cancelled", object_type: "action_plan", object_id: pid, summary: `Huỷ ${n} thao tác chưa gửi của "${plan.title}": ${message}`, correlation_id: plan.correlation_id });
    if (ops.some((o) => ["QUEUED", "SUBMITTED", "UNKNOWN", "RECONCILING"].includes(o.state))) {
      plans.push({ id: pid, state: plan.state });
      continue;
    }
    const verified = ops.filter((o) => o.state === "VERIFIED" || o.state === "PENDING_REVIEW").length;
    const next = ops.every((o) => o.state === "CANCELLED") ? "cancelled" : verified > 0 ? "partial" : "failed";
    await q.query("UPDATE action_plans SET state = $2, summary = summary || $3::jsonb, updated_at = $4, version = version + 1 WHERE id = $1 AND state IN ('queued','executing')", [pid, next, JSON.stringify({ cancelled: n, cancel_reason: message }), now]);
    // Job thực thi còn trong hàng đợi không còn việc để gửi: đóng để worker không chạy lại kế hoạch
    await q.query("UPDATE jobs SET state = 'done', last_error = $3, updated_at = $4 WHERE tenant_id = $1 AND queue = 'actions' AND kind = 'execute_plan' AND state = 'queued' AND payload->>'plan_id' = $2", [ctx.tenant.id, pid, `Đã huỷ: ${message}`, now]);
    if (plan.proposal_id) {
      await q.query("UPDATE recommendations SET state = $2, blocked_reason = $3, updated_at = $4, version = version + 1 WHERE id = $1 AND state IN ('approved','scheduled','executing')", [plan.proposal_id, next, message, now]);
    }
    await outbox(q, ctx, "action.cancelled", pid, { plan_id: pid, cancelled: n, reason: code }, plan.correlation_id);
    plans.push({ id: pid, state: next });
  }
  return { cancelled, plans };
}

async function insertSnapshot(q: Queryable, ctx: Ctx, accountId: string, provider: string, caps: Caps) {
  const id = newId("cap");
  const checked = ctx.nowIso();
  const expires = new Date(ctx.now().getTime() + SNAPSHOT_TTL_MS).toISOString();
  await q.query("INSERT INTO capability_snapshots (id, tenant_id, account_id, api_version, capabilities, checked_at, expires_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$6)", [id, ctx.tenant.id, accountId, apiVersion(provider), JSON.stringify(caps), checked, expires]);
  return { id, api_version: apiVersion(provider), checked_at: checked, expires_at: expires };
}

async function latestSnapshot(q: Queryable, accountId: string) {
  return (await q.query<{ id: string; api_version: string; capabilities: Caps; checked_at: Date; expires_at: Date }>("SELECT id, api_version, capabilities, checked_at, expires_at FROM capability_snapshots WHERE account_id = $1 ORDER BY checked_at DESC, created_at DESC LIMIT 1", [accountId])).rows[0] ?? null;
}

/** Ngưỡng dữ liệu cũ theo nguồn số liệu của từng nền tảng (chính sách riêng nguồn). */
async function freshnessByProvider(ctx: Ctx): Promise<Record<string, number>> {
  const rows = await ctx.q<{ connector_type: string; quality_policy: Record<string, unknown> }>("SELECT connector_type, quality_policy FROM data_sources WHERE connector_type IN ('meta_insights','tiktok_reporting','google_ads_reporting')");
  const out: Record<string, number> = { meta: 6, tiktok: 6, google: 6 };
  for (const r of rows) {
    const p = r.connector_type.startsWith("meta") ? "meta" : r.connector_type.startsWith("tiktok") ? "tiktok" : "google";
    out[p] = Number(r.quality_policy?.max_freshness_hours ?? out[p]);
  }
  return out;
}

const ACCOUNT_SQL = `SELECT a.id, a.name, a.external_id, a.provider, a.brand_id, b.name AS brand_name, a.currency, a.timezone, a.connection_id,
    c.label AS connection_label, c.status AS connection_status, c.granted_scopes, c.revoked_at AS connection_revoked_at,
    a.connection_state, a.write_enabled, a.autonomy, a.last_sync_at, a.notes, a.version, a.created_at,
    u.name AS connected_by_name, u.email AS connected_by_email, u.phone_masked AS connected_by_phone,
    s.id AS snapshot_id, s.api_version, s.capabilities, s.checked_at, s.expires_at,
    (SELECT count(*) FROM action_operations o WHERE o.account_id = a.id AND o.tenant_id = a.tenant_id AND o.state = 'QUEUED')::int AS queued_operations,
    CASE a.provider WHEN 'meta' THEN 1 WHEN 'tiktok' THEN 2 ELSE 3 END AS provider_rank
  FROM ad_accounts a
  JOIN connections c ON c.id = a.connection_id AND c.tenant_id = a.tenant_id
  LEFT JOIN brands b ON b.id = a.brand_id AND b.tenant_id = a.tenant_id
  LEFT JOIN users u ON u.id = c.created_by
  LEFT JOIN LATERAL (SELECT cs.id, cs.api_version, cs.capabilities, cs.checked_at, cs.expires_at FROM capability_snapshots cs WHERE cs.account_id = a.id AND cs.tenant_id = a.tenant_id ORDER BY cs.checked_at DESC, cs.created_at DESC LIMIT 1) s ON true`;

function accountItem(ctx: Ctx, r: any, fresh: Record<string, number>) {
  const now = ctx.now();
  const summary = capSummary(r.capabilities ?? null, r.expires_at, now);
  const ageH = r.last_sync_at ? (now.getTime() - new Date(r.last_sync_at).getTime()) / 3_600_000 : null;
  const threshold = fresh[r.provider] ?? 6;
  const broken = ["expired", "revoked", "error"].includes(r.connection_state);
  const sync_status = broken ? "failed" : ageH === null ? "never" : ageH > threshold ? "stale" : "ok";
  const readOnly = !r.write_enabled;
  const manage = ctx.has("account.manage");
  return {
    id: r.id,
    name: r.name,
    external_id: r.external_id,
    provider: r.provider,
    provider_label: PLATFORM_LABEL[r.provider as Platform] ?? r.provider,
    brand_id: r.brand_id,
    brand_name: r.brand_name,
    currency: r.currency,
    timezone: r.timezone,
    connection_id: r.connection_id,
    connection_label: r.connection_label,
    connection_status: r.connection_status,
    connection_state: r.connection_state,
    connection_state_label: connectionLabel(r.connection_state),
    write_enabled: r.write_enabled,
    access: r.write_enabled ? "read_write" : "read",
    access_label: r.write_enabled ? "Đọc & ghi" : "Chỉ đọc",
    autonomy: r.autonomy,
    autonomy_label: AUTONOMY_LABEL[r.autonomy as AutonomyLevel] ?? r.autonomy,
    // Mức tự động chỉ có hiệu lực khi tài khoản có quyền ghi
    autonomy_effective: r.write_enabled && !broken ? r.autonomy : "observation",
    last_sync_at: iso(r.last_sync_at),
    sync_status,
    sync_age_hours: ageH === null ? null : Math.round(ageH * 10) / 10,
    sync_threshold_hours: threshold,
    capability: { snapshot_id: r.snapshot_id ?? null, api_version: r.api_version ?? null, checked_at: iso(r.checked_at), expires_at: iso(r.expires_at), ...summary },
    queued_operations: Number(r.queued_operations ?? 0),
    connected_by: r.connected_by_name ? { name: r.connected_by_name, email: r.connected_by_email, phone_masked: r.connected_by_phone } : null,
    version: r.version,
    can_probe_reason: !ctx.has("account.connect") ? "Bạn không có quyền kiểm tra quyền kết nối" : r.connection_state === "revoked" ? "Kết nối đã bị ngắt, cần kết nối lại" : null,
    can_revoke_write_reason: !manage ? "Chỉ quản trị doanh nghiệp được thu hồi quyền ghi" : readOnly ? "Tài khoản đã ở chế độ chỉ đọc" : null,
    can_disconnect_reason: !manage ? "Chỉ quản trị doanh nghiệp được ngắt kết nối" : r.connection_status === "revoked" ? "Kết nối đã được ngắt" : null
  };
}

const zListQuery = z.object({
  provider: z.enum(PROVIDERS).optional(),
  status: z.enum(["healthy", "expired", "read_only", "revoked", "error", "pending"]).optional(),
  access: z.enum(["read", "read_write"]).optional(),
  autonomy: z.enum(["observation", "recommend", "bounded", "portfolio"]).optional(),
  q: z.string().max(80).optional(),
  sort: z.string().optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().optional()
});

async function loadConnection(ctx: Ctx, id: string) {
  const c = (await ctx.q<any>("SELECT id, provider, label, status, granted_scopes, requested_access, oauth_state_hash, oauth_state_expires_at, is_demo, revoked_at, created_by, created_at, updated_at, version FROM connections WHERE id = $1", [id]))[0];
  if (!c) throw new DomainError("NOT_FOUND");
  return c;
}

/** Thông tin kết nối an toàn để trả ra client: không có secret_ref, không có hash state. */
function publicConnection(c: any, accountCount?: number) {
  return {
    id: c.id,
    provider: c.provider,
    provider_label: PLATFORM_LABEL[c.provider as Platform] ?? c.provider,
    label: c.label,
    status: c.status,
    status_label: connectionLabel(c.status),
    granted_scopes: c.granted_scopes ?? [],
    granted_access: c.status === "pending" || c.status === "revoked" ? null : hasWriteScope(c.granted_scopes ?? []) ? "read_write" : "read",
    requested_access: c.requested_access ?? null,
    is_demo: c.is_demo,
    revoked_at: iso(c.revoked_at),
    created_at: iso(c.created_at),
    account_count: accountCount ?? null,
    version: c.version
  };
}

/** Kiểm tra mọi tài khoản của kết nối nằm trong phạm vi người dùng (thao tác cấp kết nối). */
async function assertConnectionInScope(ctx: Ctx, connectionId: string) {
  const scope = await ctx.scopedAccountIds();
  if (!scope) return;
  const accs = await ctx.q<{ id: string }>("SELECT id FROM ad_accounts WHERE connection_id = $1", [connectionId]);
  if (accs.some((a) => !scope.includes(a.id))) throw new DomainError("NOT_FOUND");
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  // ---------- S06 danh sách tài khoản ----------
  app.get("/api/v1/ad-accounts", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("account.read");
    const f = zListQuery.parse(req.query ?? {});
    const scope = await ctx.scopedAccountIds();
    const fresh = await freshnessByProvider(ctx);
    const all = await ctx.q<any>(`${ACCOUNT_SQL} WHERE ($1::text[] IS NULL OR a.id = ANY($1))`, [scope]);
    const like = f.q ? f.q.trim().toLowerCase() : "";
    const filtered = all.filter(
      (r) =>
        (!f.provider || r.provider === f.provider) &&
        (!f.status || r.connection_state === f.status) &&
        (!f.access || (f.access === "read_write") === Boolean(r.write_enabled)) &&
        (!f.autonomy || r.autonomy === f.autonomy) &&
        (!like || String(r.name).toLowerCase().includes(like) || String(r.external_id).toLowerCase().includes(like) || String(r.id).toLowerCase().includes(like))
    );
    const s = pickSort(f.sort, SORTS, "provider_rank");
    const sorted = f.sort ? sortRows(filtered, s.key, s.dir) : [...filtered].sort((a, b) => a.provider_rank - b.provider_rank || String(a.name).localeCompare(String(b.name), "vi"));
    const { items, page } = pageOf(sorted, f.cursor, f.limit ?? 50);
    const by = (pred: (r: any) => boolean) => all.filter(pred).length;
    const total = all.length;
    const pct = (n: number) => (total ? n / total : null);
    const healthy = by((r) => r.connection_state === "healthy");
    const attention = by((r) => ["expired", "error", "revoked", "pending"].includes(r.connection_state));
    const readOnly = by((r) => !r.write_enabled && !["expired", "error", "revoked", "pending"].includes(r.connection_state));
    const writeCount = by((r) => r.write_enabled);
    const conns = await ctx.q<any>(
      `SELECT c.id, c.provider, c.label, c.status, c.granted_scopes, c.requested_access, c.is_demo, c.revoked_at, c.created_at, c.version, c.created_by,
         (SELECT count(*) FROM ad_accounts a WHERE a.connection_id = c.id AND a.tenant_id = c.tenant_id)::int AS account_count
       FROM connections c WHERE c.provider IN ('meta','tiktok','google') ORDER BY c.created_at, c.id`
    );
    const visibleConns = scope ? conns.filter((c) => all.some((a) => a.connection_id === c.id) || c.created_by === ctx.user.id) : conns;
    return sendOk(
      reply,
      {
        items: items.map((r) => accountItem(ctx, r, fresh)),
        summary: {
          total,
          by_provider: Object.fromEntries(PROVIDERS.map((p) => [p, by((r) => r.provider === p)])),
          healthy,
          healthy_ratio: pct(healthy),
          needs_attention: attention,
          needs_attention_ratio: pct(attention),
          read_only: readOnly,
          read_only_ratio: pct(readOnly),
          write_enabled: writeCount,
          write_enabled_ratio: pct(writeCount),
          read_only_total: total - writeCount,
          by_state: Object.fromEntries(["healthy", "expired", "read_only", "revoked", "error", "pending"].map((st) => [st, by((r) => r.connection_state === st)])),
          by_autonomy: Object.fromEntries(["observation", "recommend", "bounded", "portfolio"].map((a) => [a, by((r) => r.autonomy === a)])),
          bounded_effective: by((r) => r.write_enabled && r.connection_state === "healthy" && ["bounded", "portfolio"].includes(r.autonomy)),
          queued_operations: all.reduce((a, r) => a + Number(r.queued_operations ?? 0), 0),
          last_sync_at: iso(all.reduce<Date | null>((m, r) => (r.last_sync_at && (!m || new Date(r.last_sync_at) > m) ? new Date(r.last_sync_at) : m), null))
        },
        connections: visibleConns.map((c) => publicConnection(c, c.account_count)),
        can_connect: ctx.has("account.connect"),
        can_manage: ctx.has("account.manage")
      },
      await ctx.meta(),
      { page }
    );
  });

  // ---------- S06 chi tiết tài khoản (Drawer) ----------
  app.get("/api/v1/ad-accounts/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("account.read");
    const { id } = req.params as { id: string };
    const r = (await ctx.q<any>(`${ACCOUNT_SQL} WHERE a.id = $1`, [id]))[0];
    if (!r) throw new DomainError("NOT_FOUND");
    await ctx.assertAccountInScope(id);
    const fresh = await freshnessByProvider(ctx);
    const item = accountItem(ctx, r, fresh);
    const history = await ctx.q<any>("SELECT id, api_version, capabilities, checked_at, expires_at FROM capability_snapshots WHERE account_id = $1 ORDER BY checked_at DESC, created_at DESC LIMIT 6", [id]);
    const queued = await ctx.q<any>(
      "SELECT o.id, o.plan_id, o.op_kind, o.target_id, e.name AS target_name, o.state, o.created_at FROM action_operations o LEFT JOIN ad_entities e ON e.id = o.target_id AND e.tenant_id = o.tenant_id WHERE o.account_id = $1 AND o.state IN ('QUEUED','SUBMITTED','UNKNOWN','RECONCILING') ORDER BY o.created_at DESC LIMIT 20",
      [id]
    );
    const entities = await ctx.q<{ entity_type: string; n: number }>("SELECT entity_type, count(*)::int AS n FROM ad_entities WHERE account_id = $1 GROUP BY entity_type", [id]);
    const sameConn = await ctx.q<{ id: string; name: string }>("SELECT id, name FROM ad_accounts WHERE connection_id = $1 ORDER BY name", [r.connection_id]);
    const trail = await ctx.q<any>("SELECT action, summary, actor_name, occurred_at FROM audit_events WHERE object_id IN ($1, $2) ORDER BY occurred_at DESC LIMIT 10", [id, r.connection_id]);
    const now = ctx.now();
    return sendOk(
      reply,
      {
        ...item,
        notes: r.notes,
        created_at: iso(r.created_at),
        connection: { id: r.connection_id, label: r.connection_label, status: r.connection_status, status_label: connectionLabel(r.connection_status), granted_scopes: r.granted_scopes ?? [], revoked_at: iso(r.connection_revoked_at), accounts: sameConn },
        capabilities: capList(r.capabilities ?? null, item.capability.expired),
        snapshot_history: history.map((h) => {
          const sm = capSummary(h.capabilities, h.expires_at, now);
          return { id: h.id, api_version: h.api_version, checked_at: iso(h.checked_at), expires_at: iso(h.expires_at), supported: sm.supported, unknown: sm.unknown, requires_access: sm.requires_access, unsupported: sm.unsupported, expired: sm.expired };
        }),
        pending_operations: queued.map((o) => ({ ...o, created_at: iso(o.created_at) })),
        entity_counts: Object.fromEntries(entities.map((e) => [e.entity_type, Number(e.n)])),
        audit: trail.map((t) => ({ ...t, occurred_at: iso(t.occurred_at) }))
      },
      await ctx.meta({ snapshot_id: r.snapshot_id ?? null })
    );
  });

  // ---------- S06 kiểm tra quyền (probe) ----------
  app.post("/api/v1/ad-accounts/:id/probe", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("account.connect");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, "POST /ad-accounts/:id/probe", async () => {
      const acc = (await ctx.q<any>("SELECT a.id, a.name, a.provider, a.connection_state, a.write_enabled, c.status AS connection_status, c.granted_scopes FROM ad_accounts a JOIN connections c ON c.id = a.connection_id AND c.tenant_id = a.tenant_id WHERE a.id = $1", [id]))[0];
      if (!acc) throw new DomainError("NOT_FOUND");
      await ctx.assertAccountInScope(id);
      if (acc.connection_state === "revoked" || acc.connection_status === "revoked") throw new DomainError("CAPABILITY_UNAVAILABLE", "Kết nối đã bị ngắt. Cần kết nối lại trước khi kiểm tra quyền.");
      const result = await ctx.tx(async (q) => {
        const prev = await latestSnapshot(q, id);
        const state = acc.connection_status === "expired" ? "expired" : acc.connection_state;
        const caps = probeFor(acc.provider, state, effectiveScopes(acc.granted_scopes ?? [], acc.write_enabled), prev?.capabilities ?? null);
        const snap = await insertSnapshot(q, ctx, id, acc.provider, caps);
        const sm = capSummary(caps, snap.expires_at, ctx.now());
        await audit(q, ctx, { action: "account.probed", object_type: "ad_account", object_id: id, summary: `Kiểm tra quyền ${acc.name}: ${sm.supported}/${sm.total} hỗ trợ, ${sm.unknown} chưa rõ, ${sm.requires_access} cần cấp quyền` });
        return { snapshot: { ...snap, ...sm }, capabilities: capList(caps, false) };
      });
      return { status: 201, body: { data: { account_id: id, ...result }, meta: await ctx.meta() } };
    }, { required: true });
  });

  // ---------- S06 thu hồi quyền ghi ----------
  app.post("/api/v1/ad-accounts/:id/revoke-write", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("account.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, "POST /ad-accounts/:id/revoke-write", async () => {
      const b = z.object({ reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500), version: z.number().int().positive() }).parse(req.body ?? {});
      await ctx.assertAccountInScope(id);
      const result = await ctx.tx(async (q) => {
        const acc = (await q.query<any>("SELECT id, name, provider, connection_state, write_enabled, version FROM ad_accounts WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!acc) throw new DomainError("NOT_FOUND");
        if (acc.version !== b.version) throw new DomainError("CONFLICT");
        if (!acc.write_enabled) throw new DomainError("CONFLICT", "Tài khoản đã ở chế độ chỉ đọc");
        const now = ctx.nowIso();
        const nextState = acc.connection_state === "healthy" ? "read_only" : acc.connection_state;
        await q.query("UPDATE ad_accounts SET write_enabled = false, connection_state = $2, updated_at = $3, version = version + 1 WHERE id = $1", [id, nextState, now]);
        const prev = await latestSnapshot(q, id);
        const caps: Caps = { ...(prev?.capabilities ?? {}) };
        for (const k of WRITE_CAPS) caps[k] = { state: "requires_access", reason: `Quyền ghi nội bộ đã bị thu hồi: ${b.reason}` };
        for (const k of CAPABILITY_KEYS) caps[k] ??= { state: "unknown", reason: "Chưa có thông tin capability" };
        await insertSnapshot(q, ctx, id, acc.provider, caps);
        const c = await cancelQueuedOperations(q, ctx, [id], "WRITE_REVOKED", `Quyền ghi của ${acc.name} đã bị thu hồi trước khi gửi`);
        await audit(q, ctx, { action: "account.write_revoked", object_type: "ad_account", object_id: id, summary: `Thu hồi quyền ghi ${acc.name} (${b.reason}); huỷ ${c.cancelled.length} thao tác chưa gửi` });
        await outbox(q, ctx, "account.write_revoked", id, { account_id: id, cancelled_operations: c.cancelled.length });
        return { account_id: id, write_enabled: false, connection_state: nextState, cancelled_operations: c.cancelled, plans: c.plans };
      });
      return { status: 200, body: { data: result, meta: await ctx.meta() } };
    }, { required: true });
  });

  // ---------- Danh sách kết nối (không có secret) ----------
  app.get("/api/v1/connections", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("account.read");
    const scope = await ctx.scopedAccountIds();
    const rows = await ctx.q<any>(
      `SELECT c.id, c.provider, c.label, c.status, c.granted_scopes, c.requested_access, c.is_demo, c.revoked_at, c.created_at, c.version, c.created_by,
         (SELECT count(*) FROM ad_accounts a WHERE a.connection_id = c.id AND a.tenant_id = c.tenant_id)::int AS account_count,
         (SELECT array_agg(a.id) FROM ad_accounts a WHERE a.connection_id = c.id AND a.tenant_id = c.tenant_id) AS account_ids
       FROM connections c WHERE c.provider IN ('meta','tiktok','google') ORDER BY c.created_at DESC, c.id`
    );
    const visible = scope ? rows.filter((c) => (c.account_ids ?? []).some((a: string) => scope.includes(a)) || c.created_by === ctx.user.id) : rows;
    return sendOk(reply, { items: visible.map((c) => publicConnection(c, c.account_count)), can_connect: ctx.has("account.connect"), can_manage: ctx.has("account.manage") }, await ctx.meta());
  });

  // ---------- S23 bắt đầu uỷ quyền (mô phỏng) ----------
  app.post("/api/v1/connections/start", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("account.connect");
    return withIdempotency(req, reply, "POST /connections/start", async () => {
      const b = z.object({ provider: z.enum(PROVIDERS), requested: z.enum(["read", "read_write"]), label: z.string().trim().min(2).max(80).optional() }).parse(req.body ?? {});
      const id = newId("conn");
      const state = randomBytes(32).toString("base64url");
      const expires = new Date(ctx.now().getTime() + STATE_TTL_MS).toISOString();
      const label = b.label ?? `${PLATFORM_LABEL[b.provider]} (demo) · kết nối mới`;
      const requestedScopes = b.requested === "read_write" ? [...SCOPES[b.provider].read, ...SCOPES[b.provider].write] : SCOPES[b.provider].read;
      await ctx.tx(async (q) => {
        await q.query(
          "INSERT INTO connections (id, tenant_id, provider, label, secret_ref, status, granted_scopes, oauth_state_hash, oauth_state_expires_at, requested_access, is_demo, created_by, created_at, updated_at) VALUES ($1,$2,$3,$4,NULL,'pending','{}',$5,$6,$7,true,$8,$9,$9)",
          [id, ctx.tenant.id, b.provider, label, sha256(state), expires, b.requested, ctx.user.id, ctx.nowIso()]
        );
        await audit(q, ctx, { action: "connection.started", object_type: "connection", object_id: id, summary: `Bắt đầu uỷ quyền ${PLATFORM_LABEL[b.provider]} (${b.requested === "read" ? "chỉ đọc" : "đọc và ghi"}), mô phỏng demo` });
      });
      return {
        status: 201,
        body: {
          data: {
            connection_id: id,
            provider: b.provider,
            requested: b.requested,
            requested_scopes: requestedScopes,
            state,
            state_expires_at: expires,
            next_step: "DEMO_CONSENT",
            consent: {
              kind: "demo",
              title: "Mô phỏng màn uỷ quyền của nền tảng (demo)",
              note: "Bản demo không gọi mạng tới nền tảng và không bao giờ yêu cầu mật khẩu. Khi chạy thật, bước này mở trang uỷ quyền chính thức của nền tảng.",
              options: b.requested === "read_write" ? ["read_write", "read", "denied"] : ["read", "denied"]
            }
          },
          meta: await ctx.meta()
        }
      };
    }, { required: true });
  });

  // ---------- S23 callback: kiểm state hash + hạn; sai thì huỷ kết nối (T06) ----------
  app.post("/api/v1/connections/callback", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("account.connect");
    return withIdempotency(req, reply, "POST /connections/callback", async () => {
      const b = z.object({ connection_id: z.string().min(1).max(80), state: z.string().min(1).max(200), granted: z.enum(["read", "read_write", "denied"]) }).parse(req.body ?? {});
      const c = await loadConnection(ctx, b.connection_id);
      if (c.status !== "pending") throw new DomainError("CONFLICT", "Kết nối không còn ở bước chờ uỷ quyền. Hãy bắt đầu lại.");
      const expired = !c.oauth_state_expires_at || new Date(c.oauth_state_expires_at).getTime() <= ctx.now().getTime();
      const match = Boolean(c.oauth_state_hash) && safeEqual(sha256(b.state), c.oauth_state_hash);
      const sameUser = c.created_by === ctx.user.id;
      if (!match || expired || !sameUser) {
        const why = !match ? "State OAuth không khớp" : expired ? "State OAuth đã hết hạn" : "State OAuth được cấp cho người dùng khác";
        // Huỷ kết nối trong transaction riêng (đã commit) rồi mới báo lỗi
        await ctx.tx(async (q) => {
          await q.query("UPDATE connections SET status = 'revoked', revoked_at = $2, oauth_state_hash = NULL, oauth_state_expires_at = NULL, updated_at = $2, version = version + 1 WHERE id = $1 AND status = 'pending'", [c.id, ctx.nowIso()]);
          await audit(q, ctx, { action: "connection.cancelled", object_type: "connection", object_id: c.id, summary: `${why}: huỷ kết nối, không lưu quyền nào` });
          await outbox(q, ctx, "connection.revoked", c.id, { connection_id: c.id, reason: "invalid_oauth_state" });
        });
        throw new DomainError("VALIDATION_FAILED", `${why}. Kết nối đã bị huỷ, vui lòng bắt đầu lại.`, { details: { connection_id: c.id, connection_status: "revoked" } });
      }
      const provider = c.provider as Platform;
      if (b.granted === "denied") {
        await ctx.tx(async (q) => {
          await q.query("UPDATE connections SET status = 'revoked', revoked_at = $2, oauth_state_hash = NULL, oauth_state_expires_at = NULL, updated_at = $2, version = version + 1 WHERE id = $1", [c.id, ctx.nowIso()]);
          await audit(q, ctx, { action: "connection.denied", object_type: "connection", object_id: c.id, summary: `Người dùng từ chối uỷ quyền ${PLATFORM_LABEL[provider]}: chưa kết nối` });
        });
        return { status: 200, body: { data: { connection_id: c.id, status: "revoked", connected: false, granted_access: null, write_denied: false, message_vi: "Bạn đã từ chối uỷ quyền. Chưa có kết nối nào được tạo." }, meta: await ctx.meta() } };
      }
      // Không cấp vượt mức đã xin; từ chối quyền ghi vẫn kết nối chỉ đọc được
      const effective = c.requested_access === "read" ? "read" : b.granted;
      const scopes = effective === "read_write" ? [...SCOPES[provider].read, ...SCOPES[provider].write] : SCOPES[provider].read;
      const status = effective === "read_write" ? "healthy" : "read_only";
      await ctx.tx(async (q) => {
        // Token minh hoạ chỉ là tham chiếu trong kho bí mật; không bao giờ trả ra API hay ghi log
        await q.query(
          "UPDATE connections SET status = $2, granted_scopes = $3, secret_ref = $4, oauth_state_hash = NULL, oauth_state_expires_at = NULL, updated_at = $5, version = version + 1 WHERE id = $1",
          [c.id, status, scopes, `demo-vault://connections/${c.id}`, ctx.nowIso()]
        );
        await audit(q, ctx, { action: "connection.authorized", object_type: "connection", object_id: c.id, summary: `Uỷ quyền ${PLATFORM_LABEL[provider]}: ${effective === "read" ? "chỉ đọc" : "đọc và ghi"}${c.requested_access === "read_write" && effective === "read" ? " (nền tảng không cấp quyền ghi)" : ""}` });
        await outbox(q, ctx, "connection.authorized", c.id, { connection_id: c.id, access: effective });
      });
      return {
        status: 200,
        body: {
          data: {
            connection_id: c.id,
            status,
            connected: true,
            granted_access: effective,
            granted_scopes: scopes,
            write_denied: c.requested_access === "read_write" && effective === "read",
            next_step: "DISCOVER_ACCOUNTS"
          },
          meta: await ctx.meta()
        }
      };
    }, { required: true });
  });

  // ---------- S23 danh sách tài khoản nền tảng trả về (không nhập tay) ----------
  app.get("/api/v1/connections/:id/discover", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("account.connect");
    const { id } = req.params as { id: string };
    const c = await loadConnection(ctx, id);
    if (!["healthy", "read_only"].includes(c.status)) throw new DomainError("CONFLICT", "Kết nối chưa được uỷ quyền hoặc đã bị huỷ");
    const provider = c.provider as Platform;
    if (!isProvider(provider)) throw new DomainError("VALIDATION_FAILED", "Nguồn này không phải nền tảng quảng cáo");
    const list = DEMO_DISCOVERABLE_ACCOUNTS[provider] ?? [];
    const existing = list.length ? await ctx.q<{ id: string; external_id: string; connection_id: string }>("SELECT id, external_id, connection_id FROM ad_accounts WHERE provider = $1 AND external_id = ANY($2)", [provider, list.map((a) => a.external_id)]) : [];
    const brandScope = await ctx.scopedBrandIds();
    const brands = await ctx.q<{ id: string; name: string }>("SELECT id, name FROM brands WHERE ($1::text[] IS NULL OR id = ANY($1)) ORDER BY name", [brandScope]);
    const preview = probeDemoCapabilities(provider, c.status, c.granted_scopes ?? []) as Caps;
    return sendOk(
      reply,
      {
        connection: publicConnection(c),
        accounts: list.map((a) => {
          const ex = existing.find((e) => e.external_id === a.external_id);
          return { ...a, already_connected: Boolean(ex), account_id: ex?.id ?? null };
        }),
        brands,
        probe_preview: capList(preview, false),
        source: "Danh sách tài khoản do nền tảng trả về sau uỷ quyền (adapter demo, không gọi mạng)"
      },
      await ctx.meta()
    );
  });

  // ---------- S23 kiểm tra quyền cho tài khoản chọn (không ghi DB) ----------
  app.post("/api/v1/connections/:id/probe", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("account.connect");
    const { id } = req.params as { id: string };
    const b = z.object({ external_ids: z.array(z.string().min(1).max(80)).min(1).max(20) }).parse(req.body ?? {});
    const c = await loadConnection(ctx, id);
    if (!["healthy", "read_only"].includes(c.status)) throw new DomainError("CONFLICT", "Kết nối chưa được uỷ quyền hoặc đã bị huỷ");
    const provider = c.provider as Platform;
    const list = DEMO_DISCOVERABLE_ACCOUNTS[provider] ?? [];
    const unknownIds = b.external_ids.filter((x) => !list.some((a) => a.external_id === x));
    if (unknownIds.length) throw new DomainError("VALIDATION_FAILED", "Tài khoản không nằm trong danh sách nền tảng trả về cho kết nối này", { fieldErrors: { external_ids: unknownIds.join(", ") } });
    const caps = probeDemoCapabilities(provider, c.status, c.granted_scopes ?? []) as Caps;
    const items = capList(caps, false);
    const readOk = items.filter((i) => ["read_insights", "read_entities"].includes(i.key)).every((i) => i.usable);
    const writeOk = items.filter((i) => ["update_budget", "pause_entity"].includes(i.key)).every((i) => i.usable);
    return sendOk(
      reply,
      {
        connection_id: id,
        granted_access: hasWriteScope(c.granted_scopes ?? []) ? "read_write" : "read",
        checked_at: ctx.nowIso(),
        api_version: apiVersion(provider),
        persisted: false,
        results: b.external_ids.map((x) => ({ external_id: x, name: list.find((a) => a.external_id === x)?.name ?? x, read_ok: readOk, write_ok: writeOk, capabilities: items }))
      },
      await ctx.meta()
    );
  });

  // ---------- S23 xác nhận: tạo tài khoản + capability snapshot ----------
  app.post("/api/v1/connections/:id/accounts", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("account.connect");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, "POST /connections/:id/accounts", async () => {
      const b = z.object({ external_ids: z.array(z.string().min(1).max(80)).min(1, "Chọn ít nhất một tài khoản").max(20), brand_id: z.string().min(1, "Chọn thương hiệu sở hữu") }).parse(req.body ?? {});
      const c = await loadConnection(ctx, id);
      if (!["healthy", "read_only"].includes(c.status)) throw new DomainError("CONFLICT", "Kết nối chưa được uỷ quyền hoặc đã bị huỷ");
      const provider = c.provider as Platform;
      const list = DEMO_DISCOVERABLE_ACCOUNTS[provider] ?? [];
      const picked = [...new Set(b.external_ids)];
      const unknownIds = picked.filter((x) => !list.some((a) => a.external_id === x));
      if (unknownIds.length) throw new DomainError("VALIDATION_FAILED", "Tài khoản phải thuộc danh sách nền tảng trả về theo quyền OAuth đã cấp", { fieldErrors: { external_ids: unknownIds.join(", ") } });
      const brand = (await ctx.q<{ id: string; name: string }>("SELECT id, name FROM brands WHERE id = $1", [b.brand_id]))[0];
      const brandScope = await ctx.scopedBrandIds();
      if (!brand || (brandScope && !brandScope.includes(brand.id))) throw new DomainError("VALIDATION_FAILED", "Thương hiệu không hợp lệ", { fieldErrors: { brand_id: "Chọn thương hiệu trong phạm vi của bạn" } });
      const dup = await ctx.q<{ external_id: string }>("SELECT external_id FROM ad_accounts WHERE provider = $1 AND external_id = ANY($2)", [provider, picked]);
      if (dup.length) throw new DomainError("CONFLICT", `Tài khoản đã được kết nối: ${dup.map((d) => d.external_id).join(", ")}`);
      const write = hasWriteScope(c.granted_scopes ?? []);
      const created = await ctx.tx(async (q) => {
        const out = [];
        for (const ext of picked) {
          const meta = list.find((a) => a.external_id === ext)!;
          const accId = newId("acc");
          try {
            await q.query("SAVEPOINT add_acc");
            await q.query(
              "INSERT INTO ad_accounts (id, tenant_id, connection_id, brand_id, provider, external_id, name, currency, timezone, connection_state, write_enabled, autonomy, last_sync_at, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'observation',NULL,$12,$12)",
              [accId, ctx.tenant.id, id, brand.id, provider, ext, meta.name, meta.currency, meta.timezone, c.status === "healthy" ? "healthy" : "read_only", write, ctx.nowIso()]
            );
            await q.query("RELEASE SAVEPOINT add_acc");
          } catch (e) {
            await q.query("ROLLBACK TO SAVEPOINT add_acc");
            if ((e as { code?: string }).code === "23505") throw new DomainError("CONFLICT", `Tài khoản ${ext} đã thuộc một doanh nghiệp khác hoặc đã được kết nối`);
            throw e;
          }
          const caps = probeFor(provider, c.status, c.granted_scopes ?? [], null);
          const snap = await insertSnapshot(q, ctx, accId, provider, caps);
          const sm = capSummary(caps, snap.expires_at, ctx.now());
          await audit(q, ctx, { action: "account.connected", object_type: "ad_account", object_id: accId, summary: `Kết nối ${meta.name} (${write ? "đọc và ghi" : "chỉ đọc"}) cho ${brand.name}; kiểm tra quyền ${sm.supported}/${sm.total} hỗ trợ` });
          await outbox(q, ctx, "account.connected", accId, { account_id: accId, connection_id: id, access: write ? "read_write" : "read" });
          out.push({ id: accId, name: meta.name, external_id: ext, access: write ? "read_write" : "read", connection_state: c.status === "healthy" ? "healthy" : "read_only", snapshot: { ...snap, ...sm }, capabilities: capList(caps, false) });
        }
        return out;
      });
      return { status: 201, body: { data: { connection_id: id, accounts: created }, meta: await ctx.meta() } };
    }, { required: true });
  });

  // ---------- S06 ngắt kết nối: thu hồi ghi, huỷ thao tác chưa gửi ----------
  app.post("/api/v1/connections/:id/disconnect", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("account.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, "POST /connections/:id/disconnect", async () => {
      const b = z.object({ reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500), version: z.number().int().positive().optional() }).parse(req.body ?? {});
      await loadConnection(ctx, id);
      await assertConnectionInScope(ctx, id);
      const result = await ctx.tx(async (q) => {
        const c = (await q.query<any>("SELECT id, provider, label, status, version FROM connections WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (b.version !== undefined && c.version !== b.version) throw new DomainError("CONFLICT");
        if (c.status === "revoked") throw new DomainError("CONFLICT", "Kết nối đã được ngắt");
        const now = ctx.nowIso();
        await q.query("UPDATE connections SET status = 'revoked', revoked_at = $2, secret_ref = NULL, oauth_state_hash = NULL, oauth_state_expires_at = NULL, updated_at = $2, version = version + 1 WHERE id = $1", [id, now]);
        const accs = (await q.query<{ id: string; name: string; provider: string }>("UPDATE ad_accounts SET connection_state = 'revoked', write_enabled = false, updated_at = $2, version = version + 1 WHERE connection_id = $1 RETURNING id, name, provider", [id, now])).rows;
        for (const a of accs) {
          const caps: Caps = {};
          for (const k of CAPABILITY_KEYS) caps[k] = { state: "requires_access", reason: "Kết nối đã bị ngắt, cần uỷ quyền lại" };
          await insertSnapshot(q, ctx, a.id, a.provider, caps);
        }
        const sources = (await q.query<{ id: string }>("UPDATE data_sources SET status = 'disconnected', updated_at = $2, version = version + 1 WHERE connection_id = $1 RETURNING id", [id, now])).rows;
        const cx = await cancelQueuedOperations(q, ctx, accs.map((a) => a.id), "CONNECTION_REVOKED", `Kết nối ${c.label} đã bị ngắt trước khi gửi`);
        await audit(q, ctx, { action: "connection.revoked", object_type: "connection", object_id: id, summary: `Ngắt kết nối ${c.label} (${b.reason}): ${accs.length} tài khoản chuyển sang đã thu hồi, huỷ ${cx.cancelled.length} thao tác chưa gửi` });
        await outbox(q, ctx, "connection.revoked", id, { connection_id: id, accounts: accs.map((a) => a.id), cancelled_operations: cx.cancelled.length });
        return { connection_id: id, status: "revoked", accounts: accs.map((a) => ({ id: a.id, name: a.name, connection_state: "revoked", write_enabled: false })), data_sources_disconnected: sources.map((s) => s.id), cancelled_operations: cx.cancelled, plans: cx.plans };
      });
      return { status: 200, body: { data: result, meta: await ctx.meta() } };
    }, { required: true });
  });
}
