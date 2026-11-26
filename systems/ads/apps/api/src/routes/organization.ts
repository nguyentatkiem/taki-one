/**
 * S02 Doanh nghiệp và thương hiệu (UI_02).
 * GET /api/v1/organizations: tenant + cây brand + chi nhánh + người phụ trách + năng lực vận hành, chỉ trong phạm vi brand của người xem.
 * POST /api/v1/brands, PATCH /api/v1/brands/:id, POST /api/v1/brands/:id/versions.
 * Tiêu chí: người chỉ có quyền một brand không thấy doanh thu và tài khoản của brand khác (brand ngoài phạm vi chỉ hiện tên ở cây, khoá).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, ROLES, type Permission } from "@taki/contracts";
import { newId } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import type { Queryable } from "@taki/db";
import type { ServerDeps } from "../server";
import type { Ctx } from "../context";
import { iso, minor, num, sendOk } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { audit, outbox } from "../lib/audit";
import { pctChange, resolvePeriod } from "../lib/metrics";

export function requireAny(ctx: Ctx, ...perms: Permission[]) {
  if (!perms.some((p) => ctx.has(p))) throw new DomainError("TENANT_FORBIDDEN", "Bạn không có quyền thực hiện thao tác này", { details: { missing_permission: perms.join(" | ") } });
}

const ROLE_LABEL: Record<string, string> = Object.fromEntries(Object.entries(ROLES).map(([k, v]) => [k, v.label]));
export const roleLabels = (roles: string[]) => roles.map((r) => ROLE_LABEL[r] ?? r);

export async function usersByIds(ctx: Ctx, ids: (string | null | undefined)[]): Promise<Map<string, { id: string; name: string; email: string; phone_masked: string | null }>> {
  const uniq = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (!uniq.length) return new Map();
  // users là bảng hệ thống (không RLS); chỉ đọc đúng các id đã lấy từ dữ liệu trong tenant
  const r = await ctx.db.system.query<{ id: string; name: string; email: string; phone_masked: string | null }>("SELECT id, name, email, phone_masked FROM users WHERE id = ANY($1)", [uniq]);
  return new Map(r.rows.map((u) => [u.id, u]));
}

const zColor = z.string().trim().regex(/^#[0-9A-Fa-f]{6}$/, "Mã màu dạng #RRGGBB");
const zSettings = z
  .object({
    code: z.string().trim().regex(/^[A-Z0-9-]{2,12}$/, "Mã thương hiệu 2-12 ký tự in hoa, số hoặc gạch nối").nullable().optional(),
    sector: z.string().trim().max(120).nullable().optional(),
    status: z.enum(["active", "paused", "archived"]).optional(),
    identity: z
      .object({ primary_color: zColor.nullable().optional(), secondary_color: zColor.nullable().optional(), font: z.string().trim().max(60).nullable().optional(), slogan: z.string().trim().max(160).nullable().optional() })
      .strict()
      .optional(),
    channels: z
      .object({ website: z.string().trim().max(200).nullable().optional(), fanpage: z.string().trim().max(200).nullable().optional(), domains: z.array(z.string().trim().min(3).max(120)).max(10).optional() })
      .strict()
      .optional(),
    tone: z.string().trim().max(200).nullable().optional(),
    forbidden_claims: z.array(z.string().trim().min(2).max(120)).max(30).optional(),
    ai: z.object({ require_human_review: z.boolean().optional(), notes: z.string().trim().max(500).nullable().optional() }).strict().optional()
  })
  .strict();

const zBranch = z.object({
  name: z.string().trim().min(2, "Tên chi nhánh tối thiểu 2 ký tự").max(80),
  address: z.string().trim().max(200).nullable().optional(),
  sales_capacity_daily: z.number().int().min(0, "Năng lực không âm").max(100000).nullable().optional(),
  staff: z.number().int().min(0, "Nhân sự không âm").max(100000).nullable().optional()
});
const zBranches = z
  .array(zBranch)
  .max(50)
  .refine((a) => new Set(a.map((b) => b.name.toLowerCase())).size === a.length, "Tên chi nhánh bị trùng");

const zName = z.string().trim().min(2, "Tên thương hiệu từ 2 đến 120 ký tự").max(120, "Tên thương hiệu từ 2 đến 120 ký tự");

const zCreateBrand = z.object({
  name: zName,
  parent_brand_id: z.string().min(1).nullable().optional(),
  owner_id: z.string().min(1, "Chọn chủ sở hữu"),
  description: z.string().trim().max(500).nullable().optional(),
  branches: zBranches.optional(),
  settings: zSettings.optional()
});

const zPatchBrand = z.object({
  version: z.number().int().positive(),
  name: zName.optional(),
  parent_brand_id: z.string().min(1).nullable().optional(),
  owner_id: z.string().min(1).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  branches: zBranches.optional(),
  settings: zSettings.optional(),
  reason: z.string().trim().max(300).optional()
});

function settingsView(s: any) {
  const x = s ?? {};
  return {
    code: x.code ?? null,
    sector: x.sector ?? null,
    status: (x.status ?? "active") as string,
    identity: { primary_color: x.identity?.primary_color ?? null, secondary_color: x.identity?.secondary_color ?? null, font: x.identity?.font ?? null, slogan: x.identity?.slogan ?? null },
    channels: { website: x.channels?.website ?? null, fanpage: x.channels?.fanpage ?? null, domains: (x.channels?.domains ?? []) as string[] },
    content_rules: { tone: x.tone ?? null, forbidden_claims: (x.forbidden_claims ?? []) as string[] },
    ai: { require_human_review: x.ai?.require_human_review ?? true, notes: x.ai?.notes ?? null }
  };
}

function mergeSettings(old: any, patch: z.infer<typeof zSettings> | undefined) {
  if (!patch) return old ?? {};
  const o = old ?? {};
  return {
    ...o,
    ...patch,
    identity: patch.identity ? { ...(o.identity ?? {}), ...patch.identity } : o.identity,
    channels: patch.channels ? { ...(o.channels ?? {}), ...patch.channels } : o.channels,
    ai: patch.ai ? { ...(o.ai ?? {}), ...patch.ai } : o.ai
  };
}

function snapshotOf(b: any) {
  return { name: b.name, parent_brand_id: b.parent_brand_id ?? null, owner_id: b.owner_id ?? null, description: b.description ?? null, branches: b.branches ?? [], settings: b.settings ?? {} };
}

/**
 * meta có phạm vi: ghi chú snapshot dùng chung có thể nêu tên tài khoản ngoài phạm vi của người xem
 * (ví dụ tài khoản của brand khác). Với người bị giới hạn phạm vi, thay ghi chú đó bằng thông điệp chung.
 */
export async function scopedMeta(ctx: Ctx) {
  const m = await ctx.meta();
  const scope = await ctx.scopedAccountIds();
  if (!scope || !m.warnings.length) return m;
  const outside = await ctx.q<{ name: string }>("SELECT name FROM ad_accounts WHERE NOT (id = ANY($1))", [scope]);
  const brandsOutside = await ctx.q<{ name: string }>("SELECT name FROM brands WHERE NOT (id = ANY($1))", [(await ctx.scopedBrandIds()) ?? []]);
  const names = [...outside.map((o) => o.name), ...brandsOutside.map((b) => b.name)];
  const warnings = m.warnings.map((w) => (names.some((n) => w.includes(n)) ? "Một phần dữ liệu của doanh nghiệp đang thiếu hoặc trễ; chi tiết nằm ngoài phạm vi bạn được xem" : w));
  return { ...m, warnings };
}

async function assertActiveMember(q: Queryable, ctx: Ctx, userId: string) {
  const r = await q.query("SELECT 1 FROM memberships WHERE tenant_id = $1 AND user_id = $2 AND status = 'active'", [ctx.tenant.id, userId]);
  if (!r.rows.length) throw new DomainError("VALIDATION_FAILED", "Chủ sở hữu phải là thành viên đang hoạt động của doanh nghiệp", { fieldErrors: { owner_id: "Không phải thành viên đang hoạt động" } });
}

async function assertBrandInScope(ctx: Ctx, brandId: string) {
  const scope = await ctx.scopedBrandIds();
  if (scope && !scope.includes(brandId)) throw new DomainError("NOT_FOUND");
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/organizations", async (req, reply) => {
    const ctx = req.ctx;
    requireAny(ctx, "org.read", "overview.read");
    const p = resolvePeriod(ctx);
    const scopeBrands = await ctx.scopedBrandIds();
    const scopeAccounts = await ctx.scopedAccountIds();
    const tenant = (await ctx.db.system.query<any>("SELECT id, name, legal_name, sector, timezone, currency, status, created_at FROM tenants WHERE id = $1", [ctx.tenant.id])).rows[0];
    const all = await ctx.q<any>("SELECT * FROM brands ORDER BY created_at, id");
    const byId = new Map(all.map((b) => [b.id, b]));
    const visible = scopeBrands ? all.filter((b) => scopeBrands.includes(b.id)) : all;
    const visibleIds = new Set(visible.map((b) => b.id));
    // Brand tổ tiên ngoài phạm vi: chỉ hiện tên trên cây để định vị, không kèm số liệu
    const locked = new Set<string>();
    for (const b of visible) {
      let parent = b.parent_brand_id as string | null;
      let guard = 0;
      while (parent && !visibleIds.has(parent) && !locked.has(parent) && guard++ < 50) {
        locked.add(parent);
        parent = byId.get(parent)?.parent_brand_id ?? null;
      }
    }
    const ids = [...visibleIds];
    const canRevenue = ctx.has("revenue.read");
    const canAccounts = ctx.has("account.read") || ctx.has("org.read");
    const canTeam = ctx.has("org.read") || ctx.has("member.read");

    const [products, accounts, campaigns, spend, revenue, versions] = await Promise.all([
      ctx.q<{ brand_id: string; n: string }>("SELECT brand_id, count(*)::text AS n FROM products WHERE brand_id = ANY($1) GROUP BY brand_id", [ids]),
      ctx.q<any>("SELECT id, name, provider, brand_id, connection_state, write_enabled, autonomy, last_sync_at FROM ad_accounts WHERE brand_id = ANY($1) AND ($2::text[] IS NULL OR id = ANY($2)) ORDER BY provider, name", [ids, scopeAccounts]),
      ctx.q<{ brand_id: string; n: string }>(
        "SELECT a.brand_id, count(*)::text AS n FROM ad_entities e JOIN ad_accounts a ON a.id = e.account_id AND a.tenant_id = e.tenant_id WHERE e.entity_type = 'campaign' AND e.delivery_status = 'active' AND a.brand_id = ANY($1) AND ($2::text[] IS NULL OR a.id = ANY($2)) GROUP BY a.brand_id",
        [ids, scopeAccounts]
      ),
      ctx.q<{ brand_id: string; cur: string | null; prev: string | null }>(
        `SELECT a.brand_id, sum(f.value) FILTER (WHERE f.date BETWEEN $1 AND $2)::text AS cur, sum(f.value) FILTER (WHERE f.date BETWEEN $3 AND $4)::text AS prev
         FROM metric_facts f JOIN ad_entities e ON e.id = f.entity_id AND e.tenant_id = f.tenant_id JOIN ad_accounts a ON a.id = f.account_id AND a.tenant_id = f.tenant_id
         WHERE e.entity_type = 'campaign' AND f.metric_key = 'spend' AND a.brand_id = ANY($5) AND ($6::text[] IS NULL OR f.account_id = ANY($6)) GROUP BY a.brand_id`,
        [p.start, p.end, p.prev.start, p.prev.end, ids, scopeAccounts]
      ),
      canRevenue
        ? ctx.q<{ brand_id: string; cur: string; prev: string; orders: string }>(
            `SELECT o.brand_id,
                    coalesce(sum(o.net_minor) FILTER (WHERE (o.ordered_at AT TIME ZONE $5)::date BETWEEN $1 AND $2), 0)::text AS cur,
                    coalesce(sum(o.net_minor) FILTER (WHERE (o.ordered_at AT TIME ZONE $5)::date BETWEEN $3 AND $4), 0)::text AS prev,
                    count(*) FILTER (WHERE o.state = 'paid' AND (o.ordered_at AT TIME ZONE $5)::date BETWEEN $1 AND $2)::text AS orders
             FROM orders o WHERE o.brand_id = ANY($6) GROUP BY o.brand_id`,
            [p.start, p.end, p.prev.start, p.prev.end, ctx.tenant.timezone, ids]
          )
        : Promise.resolve([] as { brand_id: string; cur: string; prev: string; orders: string }[]),
      ctx.q<any>("SELECT id, brand_id, version_no, kind, changed_fields, note, actor_id, snapshot_hash, created_at FROM brand_versions WHERE brand_id = ANY($1) ORDER BY created_at DESC LIMIT 200", [ids])
    ]);
    const members = canTeam ? await ctx.q<{ id: string; user_id: string; roles: string[]; scope_json: any; status: string }>("SELECT id, user_id, roles, scope_json, status FROM memberships WHERE tenant_id = $1 AND status = 'active' ORDER BY created_at, id", [ctx.tenant.id]) : [];
    const users = await usersByIds(ctx, [...visible.map((b) => b.owner_id), ...members.map((m) => m.user_id), ...versions.map((v) => v.actor_id)]);
    const ancestorsOf = (id: string) => {
      const out: string[] = [];
      let cur: string | null = id;
      let guard = 0;
      while (cur && guard++ < 50) {
        out.push(cur);
        cur = byId.get(cur)?.parent_brand_id ?? null;
      }
      return out;
    };
    const productN = new Map(products.map((r) => [r.brand_id, num(r.n)]));
    const campN = new Map(campaigns.map((r) => [r.brand_id, num(r.n)]));
    const spendM = new Map(spend.map((r) => [r.brand_id, r]));
    const revM = new Map(revenue.map((r) => [r.brand_id, r]));

    const brands = visible.map((b) => {
      const sp = spendM.get(b.id);
      const rv = revM.get(b.id);
      const acc = canAccounts ? accounts.filter((a) => a.brand_id === b.id) : [];
      const chain = ancestorsOf(b.id);
      const team = canTeam
        ? members
            .filter((m) => !m.scope_json?.brand_ids || (m.scope_json.brand_ids as string[]).some((x) => chain.includes(x)))
            .map((m) => ({ membership_id: m.id, user_id: m.user_id, name: users.get(m.user_id)?.name ?? m.user_id, roles: m.roles, role_labels: roleLabels(m.roles), is_owner: m.user_id === b.owner_id, scope: m.scope_json?.brand_ids ? "brand" : "tenant" }))
            .sort((x, y) => Number(y.is_owner) - Number(x.is_owner) || x.name.localeCompare(y.name, "vi"))
        : null;
      const owner = b.owner_id ? users.get(b.owner_id) : null;
      const ownerMembership = members.find((m) => m.user_id === b.owner_id);
      const spendCur = sp?.cur ? minor(sp.cur) : "0";
      const spendPrev = sp?.prev ? minor(sp.prev) : "0";
      return {
        id: b.id,
        name: b.name,
        parent_brand_id: b.parent_brand_id ?? null,
        parent_name: b.parent_brand_id ? byId.get(b.parent_brand_id)?.name ?? null : null,
        path: chain.slice().reverse().map((id) => ({ id, name: byId.get(id)?.name ?? id, accessible: visibleIds.has(id) })),
        description: b.description ?? null,
        owner: owner ? { id: owner.id, name: owner.name, email: owner.email, phone_masked: owner.phone_masked, role_labels: ownerMembership ? roleLabels(ownerMembership.roles) : [] } : null,
        branches: (b.branches ?? []).map((x: any) => ({ name: x.name, address: x.address ?? null, sales_capacity_daily: x.sales_capacity_daily ?? null, staff: x.staff ?? null })),
        settings: settingsView(b.settings),
        created_at: iso(b.created_at),
        updated_at: iso(b.updated_at),
        version: b.version,
        metrics: {
          products: productN.get(b.id) ?? 0,
          active_campaigns: campN.get(b.id) ?? 0,
          ad_accounts: canAccounts ? acc.length : null,
          spend_minor: spendCur,
          spend_prev_minor: spendPrev,
          spend_change: pctChange(Number(spendCur), Number(spendPrev)),
          revenue_net_minor: canRevenue ? (rv ? minor(rv.cur) : "0") : null,
          revenue_prev_minor: canRevenue ? (rv ? minor(rv.prev) : "0") : null,
          revenue_change: canRevenue ? pctChange(Number(rv?.cur ?? 0), Number(rv?.prev ?? 0)) : null,
          orders: canRevenue ? num(rv?.orders ?? 0) : null,
          scope_note: "Chỉ tính riêng thương hiệu này, không gồm thương hiệu con"
        },
        accounts: acc.map((a) => ({ id: a.id, name: a.name, provider: a.provider, connection_state: a.connection_state, write_enabled: a.write_enabled, autonomy: a.autonomy, last_sync_at: iso(a.last_sync_at) })),
        team,
        versions: versions
          .filter((v) => v.brand_id === b.id)
          .slice(0, 20)
          .map((v) => ({ id: v.id, version_no: v.version_no, kind: v.kind, changed_fields: v.changed_fields, note: v.note, actor_name: v.actor_id ? users.get(v.actor_id)?.name ?? v.actor_id : null, snapshot_hash: v.snapshot_hash, created_at: iso(v.created_at) }))
      };
    });

    const shown = all.filter((b) => visibleIds.has(b.id) || locked.has(b.id));
    const shownIds = new Set(shown.map((b) => b.id));
    const ordered: any[] = [];
    const walk = (parent: string | null, depth: number) => {
      if (depth > 50) return;
      for (const b of shown.filter((x) => (x.parent_brand_id && shownIds.has(x.parent_brand_id) ? x.parent_brand_id : null) === parent)) {
        ordered.push(b);
        walk(b.id, depth + 1);
      }
    };
    walk(null, 0);
    const tree = ordered.map((b) => ({ id: b.id, name: b.name, parent_brand_id: b.parent_brand_id ?? null, locked: !visibleIds.has(b.id), status: visibleIds.has(b.id) ? settingsView(b.settings).status : null }));
    const canManage = ctx.has("org.manage") || ctx.has("brand.manage");
    return sendOk(
      reply,
      {
        tenant: { id: tenant.id, name: tenant.name, legal_name: tenant.legal_name, sector: tenant.sector, timezone: tenant.timezone, reporting_currency: tenant.currency, status: tenant.status, created_at: iso(tenant.created_at) },
        period: { key: p.key, label: p.label, start: p.start, end: p.end, prev_key: p.prev.key },
        scope: { limited: Boolean(scopeBrands), brand_ids: scopeBrands },
        can: {
          create_brand: ctx.has("brand.manage"),
          edit: canManage,
          transfer_owner: ctx.has("brand.manage"),
          save_version: canManage,
          view_revenue: canRevenue,
          view_accounts: canAccounts,
          view_team: canTeam
        },
        tree,
        brands,
        members: ctx.has("brand.manage") ? members.map((m) => ({ user_id: m.user_id, name: users.get(m.user_id)?.name ?? m.user_id, email: users.get(m.user_id)?.email ?? null, role_labels: roleLabels(m.roles) })) : [],
        totals: {
          brands: visible.length,
          branches: visible.reduce((a, b) => a + (b.branches?.length ?? 0), 0),
          products: [...productN.values()].reduce((a, b) => a + b, 0),
          ad_accounts: canAccounts ? accounts.length : null
        }
      },
      await scopedMeta(ctx)
    );
  });

  app.post("/api/v1/brands", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("brand.manage");
    return withIdempotency(
      req,
      reply,
      "POST /brands",
      async () => {
        const b = zCreateBrand.parse(req.body ?? {});
        const scope = await ctx.scopedBrandIds();
        if (b.parent_brand_id) {
          const parent = (await ctx.q<any>("SELECT id FROM brands WHERE id = $1", [b.parent_brand_id]))[0];
          if (!parent || (scope && !scope.includes(parent.id))) throw new DomainError("VALIDATION_FAILED", "Thương hiệu cha không tồn tại trong doanh nghiệp", { fieldErrors: { parent_brand_id: "Không tìm thấy trong doanh nghiệp hoặc ngoài phạm vi của bạn" } });
        } else if (scope) {
          throw new DomainError("TENANT_FORBIDDEN", "Phạm vi của bạn giới hạn theo thương hiệu, cần chọn thương hiệu cha trong phạm vi");
        }
        const id = newId("brand");
        const settings = mergeSettings({}, b.settings);
        const row = { name: b.name, parent_brand_id: b.parent_brand_id ?? null, owner_id: b.owner_id, description: b.description ?? null, branches: b.branches ?? [], settings };
        await ctx.tx(async (q) => {
          await assertActiveMember(q, ctx, b.owner_id);
          await q.query("INSERT INTO brands (id, tenant_id, name, parent_brand_id, owner_id, description, branches, settings, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)", [
            id, ctx.tenant.id, row.name, row.parent_brand_id, row.owner_id, row.description, JSON.stringify(row.branches), JSON.stringify(row.settings), ctx.nowIso()
          ]);
          const h = hashPayload(row);
          await q.query("INSERT INTO brand_versions (id, tenant_id, brand_id, version_no, kind, snapshot, snapshot_hash, changed_fields, note, actor_id, created_at) VALUES ($1,$2,$3,1,'created',$4,$5,$6,$7,$8,$9)", [
            newId("bv"), ctx.tenant.id, id, JSON.stringify(row), h, Object.keys(row), "Tạo thương hiệu", ctx.user.id, ctx.nowIso()
          ]);
          await audit(q, ctx, { action: "brand.created", object_type: "brand", object_id: id, summary: `Tạo thương hiệu ${row.name}`, after_hash: h });
          await outbox(q, ctx, "brand.created", id, { id, parent_brand_id: row.parent_brand_id });
        });
        return { status: 201, body: { data: { id, version: 1 }, meta: await scopedMeta(ctx) } };
      },
      { required: true }
    );
  });

  app.patch("/api/v1/brands/:id", async (req, reply) => {
    const ctx = req.ctx;
    requireAny(ctx, "org.manage", "brand.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(
      req,
      reply,
      `PATCH /brands/${id}`,
      async () => {
        const b = zPatchBrand.parse(req.body ?? {});
        const cur = (await ctx.q<any>("SELECT * FROM brands WHERE id = $1", [id]))[0];
        if (!cur) throw new DomainError("NOT_FOUND");
        await assertBrandInScope(ctx, id);
        if (cur.version !== b.version) throw new DomainError("CONFLICT", "Thương hiệu đã được người khác cập nhật. Vui lòng tải lại để xem phiên bản mới.", { details: { current_version: cur.version } });
        const before = snapshotOf(cur);
        const next = { ...before };
        const changed: string[] = [];
        if (b.name !== undefined && b.name !== cur.name) { next.name = b.name; changed.push("name"); }
        if (b.description !== undefined && (b.description ?? null) !== (cur.description ?? null)) { next.description = b.description ?? null; changed.push("description"); }
        if (b.branches !== undefined && hashPayload(b.branches) !== hashPayload(cur.branches ?? [])) { next.branches = b.branches; changed.push("branches"); }
        if (b.settings !== undefined) {
          const merged = mergeSettings(cur.settings, b.settings);
          if (hashPayload(settingsView(merged)) !== hashPayload(settingsView(cur.settings))) { next.settings = merged; changed.push("settings"); }
        }
        if (b.parent_brand_id !== undefined && (b.parent_brand_id ?? null) !== (cur.parent_brand_id ?? null)) {
          const scope = await ctx.scopedBrandIds();
          if (b.parent_brand_id) {
            if (b.parent_brand_id === id) throw new DomainError("VALIDATION_FAILED", "Thương hiệu không thể trực thuộc chính nó", { fieldErrors: { parent_brand_id: "Tạo chu trình trong cây" } });
            const parent = (await ctx.q<any>("SELECT id FROM brands WHERE id = $1", [b.parent_brand_id]))[0];
            if (!parent || (scope && !scope.includes(parent.id))) throw new DomainError("VALIDATION_FAILED", "Thương hiệu cha không tồn tại trong doanh nghiệp", { fieldErrors: { parent_brand_id: "Không tìm thấy trong doanh nghiệp" } });
            const desc = await ctx.q<{ id: string }>("WITH RECURSIVE t AS (SELECT id FROM brands WHERE parent_brand_id = $1 UNION SELECT b.id FROM brands b JOIN t ON b.parent_brand_id = t.id) SELECT id FROM t", [id]);
            if (desc.some((d) => d.id === b.parent_brand_id)) throw new DomainError("VALIDATION_FAILED", "Không thể chuyển thương hiệu vào dưới thương hiệu con của nó (tạo chu trình)", { fieldErrors: { parent_brand_id: "Tạo chu trình trong cây" } });
          } else if (scope) {
            throw new DomainError("TENANT_FORBIDDEN", "Phạm vi của bạn không cho phép đưa thương hiệu lên cấp gốc");
          }
          next.parent_brand_id = b.parent_brand_id ?? null;
          changed.push("parent_brand_id");
        }
        const ownerChanged = b.owner_id !== undefined && b.owner_id !== cur.owner_id;
        if (ownerChanged) {
          // Chuyển chủ sở hữu luôn cần brand.manage, kể cả khi có org.manage
          ctx.require("brand.manage");
          next.owner_id = b.owner_id!;
          changed.push("owner_id");
        }
        if (!changed.length) throw new DomainError("VALIDATION_FAILED", "Không có thay đổi nào so với phiên bản hiện tại");
        const beforeHash = hashPayload(before);
        const afterHash = hashPayload(next);
        const newVersion = cur.version + 1;
        const versionId = newId("bv");
        const users = ownerChanged ? await usersByIds(ctx, [cur.owner_id, b.owner_id]) : new Map();
        await ctx.tx(async (q) => {
          if (ownerChanged) await assertActiveMember(q, ctx, b.owner_id!);
          const u = await q.query(
            "UPDATE brands SET name = $2, parent_brand_id = $3, owner_id = $4, description = $5, branches = $6, settings = $7, version = version + 1, updated_at = $8 WHERE id = $1 AND version = $9 RETURNING id",
            [id, next.name, next.parent_brand_id, next.owner_id, next.description, JSON.stringify(next.branches), JSON.stringify(next.settings), ctx.nowIso(), cur.version]
          );
          if (!u.rows.length) throw new DomainError("CONFLICT");
          const kind = ownerChanged && changed.length === 1 ? "owner" : "edit";
          await q.query("INSERT INTO brand_versions (id, tenant_id, brand_id, version_no, kind, snapshot, snapshot_hash, changed_fields, note, actor_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [
            versionId, ctx.tenant.id, id, newVersion, kind, JSON.stringify(next), afterHash, changed, b.reason ?? null, ctx.user.id, ctx.nowIso()
          ]);
          if (ownerChanged) {
            await audit(q, ctx, { action: "brand.owner_transferred", object_type: "brand", object_id: id, summary: `Chuyển chủ sở hữu ${next.name}: ${users.get(cur.owner_id)?.name ?? "chưa có"} → ${users.get(b.owner_id!)?.name ?? b.owner_id}`, before_hash: beforeHash, after_hash: afterHash });
          }
          if (!ownerChanged || changed.length > 1) {
            await audit(q, ctx, { action: "brand.updated", object_type: "brand", object_id: id, summary: `Cập nhật ${next.name} lên phiên bản ${newVersion}: ${changed.filter((c) => c !== "owner_id").join(", ")}`, before_hash: beforeHash, after_hash: afterHash });
          }
          await outbox(q, ctx, "brand.updated", id, { id, version: newVersion, changed_fields: changed });
        });
        return { status: 200, body: { data: { id, version: newVersion, version_id: versionId, changed_fields: changed, before_hash: beforeHash, after_hash: afterHash }, meta: await scopedMeta(ctx) } };
      },
      { required: true }
    );
  });

  // Lưu phiên bản: chụp cấu hình hiện tại để đối chiếu, không đổi nội dung thương hiệu
  app.post("/api/v1/brands/:id/versions", async (req, reply) => {
    const ctx = req.ctx;
    requireAny(ctx, "org.manage", "brand.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(
      req,
      reply,
      `POST /brands/${id}/versions`,
      async () => {
        const b = z.object({ version: z.number().int().positive(), note: z.string().trim().min(3, "Ghi chú tối thiểu 3 ký tự").max(200) }).parse(req.body ?? {});
        const cur = (await ctx.q<any>("SELECT * FROM brands WHERE id = $1", [id]))[0];
        if (!cur) throw new DomainError("NOT_FOUND");
        await assertBrandInScope(ctx, id);
        if (cur.version !== b.version) throw new DomainError("CONFLICT", "Thương hiệu đã đổi sau khi bạn mở trang. Vui lòng tải lại trước khi lưu phiên bản.");
        const snap = snapshotOf(cur);
        const h = hashPayload(snap);
        const vid = newId("bv");
        await ctx.tx(async (q) => {
          await q.query("INSERT INTO brand_versions (id, tenant_id, brand_id, version_no, kind, snapshot, snapshot_hash, changed_fields, note, actor_id, created_at) VALUES ($1,$2,$3,$4,'checkpoint',$5,$6,'{}',$7,$8,$9)", [
            vid, ctx.tenant.id, id, cur.version, JSON.stringify(snap), h, b.note, ctx.user.id, ctx.nowIso()
          ]);
          await audit(q, ctx, { action: "brand.version_saved", object_type: "brand", object_id: id, summary: `Lưu phiên bản ${cur.version} của ${cur.name}: ${b.note}`, before_hash: h, after_hash: h });
        });
        return { status: 201, body: { data: { id: vid, brand_id: id, version_no: cur.version, snapshot_hash: h }, meta: await scopedMeta(ctx) } };
      },
      { required: true }
    );
  });
}
