/**
 * S04 Sản phẩm và ưu đãi (UI_04).
 * GET /api/v1/products, GET /api/v1/products/:id, POST /api/v1/products, PATCH /api/v1/products/:id (sửa giá tạo product_versions),
 * POST /api/v1/products/:id/offers (ưu đãi mới là draft), POST /api/v1/offers/:id/publish (chỉ khi claim đã xác minh, còn hiệu lực, thời gian hợp lệ).
 * Tiêu chí: creative dùng ưu đãi hết hạn bị chặn (crv_offer_oct_draft dùng off_oct) và được báo ở chi tiết sản phẩm.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zMinor } from "@taki/contracts";
import { localDate, newId } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import type { ServerDeps } from "../server";
import type { Ctx } from "../context";
import { iso, minor, num, pageOf, pickSort, sendOk, sortRows, ymd } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { audit, outbox } from "../lib/audit";
import { resolvePeriod } from "../lib/metrics";
import { scopedMeta, usersByIds } from "./organization";
import { claimStatus, claimView, isValidDate, loadClaims, localMidnightIso, todayLocal, type ClaimRow } from "./knowledge";

export const PRODUCT_STATUS_LABEL: Record<string, string> = { active: "Đang bán", coming_soon: "Sắp ra mắt", paused: "Tạm ngưng", discontinued: "Ngừng bán" };

/** Trạng thái hiển thị của ưu đãi tại thời điểm `now`. */
export function offerDisplay(o: { status: string; start_at: unknown; end_at: unknown }, now: Date): { code: string; label: string; tone: "success" | "warning" | "danger" | "info" | "neutral" | "pending" } {
  const end = new Date(String(iso(o.end_at))).getTime();
  const start = new Date(String(iso(o.start_at))).getTime();
  if (o.status === "archived") return { code: "archived", label: "Lưu trữ", tone: "neutral" };
  if (o.status === "expired" || end <= now.getTime()) return { code: "expired", label: "Hết hạn", tone: "neutral" };
  if (o.status === "draft") return { code: "draft", label: "Nháp", tone: "pending" };
  if (start > now.getTime()) return { code: "scheduled", label: "Sắp áp dụng", tone: "info" };
  return { code: "active", label: "Đang áp dụng", tone: "success" };
}

export interface EvidenceIssue { code: string; severity: "block" | "warn"; message: string; ref: string }

/**
 * Kiểm tra bằng chứng của một phiên bản mẫu quảng cáo: ưu đãi hết hạn hoặc chưa phát hành, claim hết hạn,
 * chưa xác minh, đang mâu thuẫn, bị từ chối hoặc nguồn bị thu hồi đều chặn xuất bản (T23, T24).
 */
export function evaluateCreativeEvidence(v: { offer_id: string | null; claim_ids: string[] }, offers: Map<string, any>, claims: Map<string, ClaimRow>, now: Date, today: string): EvidenceIssue[] {
  const out: EvidenceIssue[] = [];
  if (v.offer_id) {
    const o = offers.get(v.offer_id);
    if (!o) out.push({ code: "OFFER_MISSING", severity: "block", message: `Ưu đãi ${v.offer_id} không còn tồn tại`, ref: v.offer_id });
    else {
      const d = offerDisplay(o, now);
      if (d.code === "expired") out.push({ code: "OFFER_EXPIRED", severity: "block", message: `Dùng ưu đãi "${o.name}" đã hết hạn ngày ${localDate(new Date(String(iso(o.end_at))))}`, ref: o.id });
      else if (d.code === "draft") out.push({ code: "OFFER_NOT_PUBLISHED", severity: "block", message: `Ưu đãi "${o.name}" chưa được phát hành`, ref: o.id });
      else if (d.code === "archived") out.push({ code: "OFFER_ARCHIVED", severity: "block", message: `Ưu đãi "${o.name}" đã lưu trữ`, ref: o.id });
      else if (new Date(String(iso(o.end_at))).getTime() - now.getTime() < 3 * 86_400_000) out.push({ code: "OFFER_EXPIRING", severity: "warn", message: `Ưu đãi "${o.name}" hết hạn trong vòng 3 ngày`, ref: o.id });
    }
  }
  for (const id of v.claim_ids) {
    const c = claims.get(id);
    if (!c) {
      out.push({ code: "CLAIM_MISSING", severity: "block", message: `Claim ${id} không tìm thấy`, ref: id });
      continue;
    }
    const st = claimStatus(c, today);
    const map: Record<string, string> = { expired: "CLAIM_EXPIRED", conflict: "CLAIM_CONFLICT", unverified: "CLAIM_UNVERIFIED", rejected: "CLAIM_REJECTED", revoked: "SOURCE_REVOKED", not_yet_valid: "CLAIM_NOT_YET_VALID" };
    if (st.code !== "ok") out.push({ code: map[st.code], severity: "block", message: `"${c.subject}" (${c.value}): ${st.label.toLowerCase()}`, ref: c.id });
  }
  return out;
}

async function expireOffers(ctx: Ctx) {
  await ctx.q("UPDATE offers SET status = 'expired', version = version + 1, updated_at = $1 WHERE tenant_id = $2 AND status = 'active' AND end_at <= $1", [ctx.nowIso(), ctx.tenant.id]);
}

async function productInScope(ctx: Ctx, id: string): Promise<any> {
  const p = (await ctx.q<any>("SELECT p.*, b.name AS brand_name FROM products p JOIN brands b ON b.id = p.brand_id AND b.tenant_id = p.tenant_id WHERE p.tenant_id = $1 AND p.id = $2", [ctx.tenant.id, id]))[0];
  if (!p) throw new DomainError("NOT_FOUND");
  const scope = await ctx.scopedBrandIds();
  if (scope && !scope.includes(p.brand_id)) throw new DomainError("NOT_FOUND");
  return p;
}

async function openPriceConflict(ctx: Ctx, product: any): Promise<string | null> {
  const r = await ctx.q<{ id: string }>(
    "SELECT k.id FROM knowledge_conflicts k WHERE k.tenant_id = $1 AND k.state IN ('open','needs_info') AND EXISTS (SELECT 1 FROM knowledge_claims c WHERE c.id = ANY(k.claim_ids) AND c.tenant_id = k.tenant_id AND c.claim_key = $2) LIMIT 1",
    [ctx.tenant.id, `price.${product.sku}`]
  );
  return r[0]?.id ?? null;
}

/** Ngày "YYYY-MM-DD" (đầu hoặc cuối ngày theo timezone doanh nghiệp) hoặc ISO datetime có múi giờ. */
function toInstant(v: string, tz: string, endOfDay: boolean): string | null {
  if (isValidDate(v)) {
    if (!endOfDay) return localMidnightIso(v, tz);
    const next = new Date(`${v}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    return new Date(new Date(localMidnightIso(next.toISOString().slice(0, 10), tz)).getTime() - 1000).toISOString();
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

const zSku = z.string().trim().toUpperCase().pipe(z.string().regex(/^[A-Z0-9][A-Z0-9._-]{1,39}$/, "SKU 2-40 ký tự: chữ in hoa, số, dấu chấm, gạch"));
const zStatus = z.enum(["active", "coming_soon", "paused", "discontinued"]);

const zCreate = z.object({
  brand_id: z.string().min(1, "Chọn thương hiệu"),
  sku: zSku,
  name: z.string().trim().min(2, "Tên sản phẩm 2-160 ký tự").max(160),
  description: z.string().trim().max(500).nullable().optional(),
  price_minor: zMinor,
  variable_cost_minor: zMinor,
  currency: z.string().regex(/^[A-Z]{3}$/, "Mã tiền tệ ISO 3 chữ"),
  capacity_daily: z.number().int().min(0, "Năng lực không âm").max(1_000_000).nullable().optional(),
  inventory: z.number().int().min(0, "Tồn kho không âm").max(100_000_000).nullable().optional(),
  status: zStatus.default("active")
});

const zPatch = z.object({
  version: z.number().int().positive(),
  name: z.string().trim().min(2).max(160).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  price_minor: zMinor.optional(),
  variable_cost_minor: zMinor.optional(),
  capacity_daily: z.number().int().min(0, "Năng lực không âm").max(1_000_000).nullable().optional(),
  inventory: z.number().int().min(0, "Tồn kho không âm").max(100_000_000).nullable().optional(),
  status: zStatus.optional(),
  reason: z.string().trim().max(300).optional()
});

const zOffer = z.object({
  name: z.string().trim().min(3, "Tên ưu đãi 3-160 ký tự").max(160),
  start_at: z.string().min(10),
  end_at: z.string().min(10),
  conditions: z.string().trim().max(500).nullable().optional(),
  discount_minor: zMinor.default("0"),
  claim_ids: z.array(z.string().min(1)).max(10).default([])
});

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/products", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("product.read");
    const q = z.object({ status: z.string().max(40).optional(), q: z.string().max(120).optional(), brand_id: z.string().max(80).optional(), sort: z.string().max(40).optional(), cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query ?? {});
    await expireOffers(ctx);
    const now = ctx.now();
    const p = resolvePeriod(ctx);
    const scope = await ctx.scopedBrandIds();
    const all = (await ctx.q<any>("SELECT p.*, b.name AS brand_name FROM products p JOIN brands b ON b.id = p.brand_id AND b.tenant_id = p.tenant_id WHERE p.tenant_id = $1", [ctx.tenant.id])).filter((x) => !scope || scope.includes(x.brand_id));
    const ids = all.map((x) => x.id);
    const [offers, orders, versions] = await Promise.all([
      ctx.q<any>("SELECT id, product_id, name, status, start_at, end_at FROM offers WHERE tenant_id = $1 AND product_id = ANY($2)", [ctx.tenant.id, ids]),
      ctx.q<{ product_id: string; n: string }>("SELECT product_id, count(*)::text AS n FROM orders WHERE tenant_id = $1 AND state = 'paid' AND product_id = ANY($2) AND (ordered_at AT TIME ZONE $3)::date BETWEEN $4 AND $5 GROUP BY product_id", [ctx.tenant.id, ids, ctx.tenant.timezone, p.start, p.end]),
      ctx.q<{ product_id: string; n: string }>("SELECT product_id, count(*)::text AS n FROM product_versions WHERE tenant_id = $1 AND product_id = ANY($2) GROUP BY product_id", [ctx.tenant.id, ids])
    ]);
    const orderN = new Map(orders.map((o) => [o.product_id, num(o.n)]));
    const versionN = new Map(versions.map((o) => [o.product_id, num(o.n)]));
    let rows = all.map((x) => {
      const offs = offers.filter((o) => o.product_id === x.id).map((o) => ({ ...o, d: offerDisplay(o, now) }));
      const price = BigInt(String(x.price_minor));
      const cost = BigInt(String(x.variable_cost_minor));
      const cap = x.capacity_daily === null ? null : Number(x.capacity_daily);
      const sold = orderN.get(x.id) ?? 0;
      return {
        id: x.id,
        sku: x.sku,
        name: x.name,
        description: x.description ?? null,
        brand_id: x.brand_id,
        brand_name: x.brand_name,
        status: x.status,
        status_label: PRODUCT_STATUS_LABEL[x.status] ?? x.status,
        price_minor: price.toString(),
        variable_cost_minor: cost.toString(),
        contribution_minor: (price - cost).toString(),
        contribution_margin: price > 0n ? Number(((price - cost) * 10000n) / price) / 10000 : null,
        currency: x.currency,
        capacity_daily: cap,
        inventory: x.inventory === null ? null : Number(x.inventory),
        orders_in_period: sold,
        capacity_utilization: cap ? sold / (cap * p.days_elapsed) : null,
        active_offers: offs.filter((o) => o.d.code === "active").length,
        offers_total: offs.length,
        nearest_offer_end: offs.filter((o) => o.d.code === "active").map((o) => iso(o.end_at)!).sort()[0] ?? null,
        current_version: x.current_version,
        versions: versionN.get(x.id) ?? 0,
        created_at: iso(x.created_at),
        version: x.version
      };
    });
    if (q.status) rows = rows.filter((r) => q.status!.split(",").includes(r.status));
    if (q.brand_id) rows = rows.filter((r) => r.brand_id === q.brand_id);
    if (q.q?.trim()) {
      const n = q.q.trim().toLowerCase();
      rows = rows.filter((r) => r.name.toLowerCase().includes(n) || r.sku.toLowerCase().includes(n));
    }
    const s = pickSort(q.sort, ["name", "price_minor", "created_at", "capacity_daily"] as const, "created_at");
    const sorted = sortRows(rows, s.key, q.sort ? s.dir : "asc");
    const { items, page } = pageOf(sorted, q.cursor, q.limit ?? 50);
    // Tổng hợp trên danh sách trong phạm vi, chỉ cộng cùng tiền tệ báo cáo
    const same = all.filter((x) => x.currency === ctx.tenant.currency);
    const sumPrice = same.reduce((a, x) => a + BigInt(String(x.price_minor)), 0n);
    const sumCost = same.reduce((a, x) => a + BigInt(String(x.variable_cost_minor)), 0n);
    const avg = (v: bigint, n: number) => (n ? ((v * 2n + BigInt(n)) / (2n * BigInt(n))).toString() : null);
    const capTotal = all.reduce((a, x) => a + (x.capacity_daily === null ? 0 : Number(x.capacity_daily)), 0);
    const soldTotal = all.reduce((a, x) => a + (x.capacity_daily === null ? 0 : orderN.get(x.id) ?? 0), 0);
    const brands = (await ctx.q<any>("SELECT id, name FROM brands WHERE tenant_id = $1 ORDER BY created_at", [ctx.tenant.id])).filter((b) => !scope || scope.includes(b.id));
    return sendOk(
      reply,
      {
        items,
        summary: {
          total: all.length,
          avg_price_minor: avg(sumPrice, same.length),
          avg_variable_cost_minor: avg(sumCost, same.length),
          currency: ctx.tenant.currency,
          other_currency_products: all.length - same.length,
          active_offers: offers.filter((o) => offerDisplay(o, now).code === "active").length,
          capacity_daily_total: capTotal,
          capacity_period: capTotal * p.days_elapsed,
          orders_in_period: soldTotal,
          capacity_utilization: capTotal ? soldTotal / (capTotal * p.days_elapsed) : null,
          period: { key: p.key, label: p.label, days_elapsed: p.days_elapsed, days_total: p.days_total },
          definitions: {
            avg_price: "Trung bình cộng giá niêm yết của các sản phẩm cùng tiền tệ báo cáo trong phạm vi bạn xem",
            capacity_utilization: "Số đơn đã thanh toán trong kỳ chia cho năng lực phục vụ theo ngày nhân số ngày đã qua của kỳ"
          }
        },
        brands,
        can: { create: ctx.has("product.manage"), edit: ctx.has("product.manage") }
      },
      await scopedMeta(ctx),
      { page }
    );
  });

  app.get("/api/v1/products/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("product.read");
    const { id } = req.params as { id: string };
    await expireOffers(ctx);
    const x = await productInScope(ctx, id);
    const now = ctx.now();
    const today = todayLocal(ctx);
    const p = resolvePeriod(ctx);
    const [versions, offers, orders, creatives, auditRows] = await Promise.all([
      ctx.q<any>("SELECT * FROM product_versions WHERE tenant_id = $1 AND product_id = $2 ORDER BY version_no DESC", [ctx.tenant.id, id]),
      ctx.q<any>("SELECT * FROM offers WHERE tenant_id = $1 AND product_id = $2 ORDER BY start_at DESC", [ctx.tenant.id, id]),
      ctx.q<{ n: string }>("SELECT count(*)::text AS n FROM orders WHERE tenant_id = $1 AND state = 'paid' AND product_id = $2 AND (ordered_at AT TIME ZONE $3)::date BETWEEN $4 AND $5", [ctx.tenant.id, id, ctx.tenant.timezone, p.start, p.end]),
      ctx.q<any>(
        `SELECT c.id AS creative_id, c.name, c.status, c.current_version, c.format, v.id AS version_id, v.version_no, v.state, v.offer_id, v.claim_ids
         FROM creatives c JOIN creative_versions v ON v.creative_id = c.id AND v.tenant_id = c.tenant_id AND v.version_no = c.current_version
         WHERE c.tenant_id = $1 AND (c.product_id = $2 OR v.offer_id IN (SELECT id FROM offers WHERE product_id = $2)) ORDER BY c.name`,
        [ctx.tenant.id, id]
      ),
      ctx.q<any>("SELECT action, actor_name, summary, occurred_at, object_type, object_id FROM audit_events WHERE (object_type = 'product' AND object_id = $1) OR (object_type = 'offer' AND object_id IN (SELECT id FROM offers WHERE product_id = $1)) ORDER BY occurred_at DESC LIMIT 30", [id])
    ]);
    const productClaims = await loadClaims(ctx, { productId: id });
    const extraIds = [...new Set([...offers.flatMap((o) => o.claim_ids as string[]), ...creatives.flatMap((c) => c.claim_ids as string[])])].filter((cid) => !productClaims.some((c) => c.id === cid));
    const extra = extraIds.length ? await loadClaims(ctx, { ids: extraIds }) : [];
    const claimMap = new Map<string, ClaimRow>([...productClaims, ...extra].map((c) => [c.id, c]));
    const offerMap = new Map(offers.map((o) => [o.id, o]));
    const users = await usersByIds(ctx, [...versions.map((v) => v.verified_by), ...productClaims.map((c) => c.reviewer_id)]);
    const price = BigInt(String(x.price_minor));
    const cost = BigInt(String(x.variable_cost_minor));
    const cap = x.capacity_daily === null ? null : Number(x.capacity_daily);
    const sold = num(orders[0]?.n);
    const conflictId = await openPriceConflict(ctx, x);
    const evidence = creatives.map((c) => {
      const issues = evaluateCreativeEvidence({ offer_id: c.offer_id, claim_ids: c.claim_ids }, offerMap, claimMap, now, today);
      return { creative_id: c.creative_id, name: c.name, format: c.format, creative_status: c.status, version_id: c.version_id, version_no: c.version_no, version_state: c.state, offer_id: c.offer_id, claim_ids: c.claim_ids, blocked: issues.some((i) => i.severity === "block"), issues };
    });
    const offerView = (o: any) => {
      const d = offerDisplay(o, now);
      const cl = (o.claim_ids as string[]).map((cid) => claimMap.get(cid)).filter(Boolean) as ClaimRow[];
      const check = publishChecks(o, cl, x, now, ctx.tenant.timezone);
      return {
        id: o.id,
        name: o.name,
        status: o.status,
        display: d,
        start_at: iso(o.start_at),
        end_at: iso(o.end_at),
        conditions: o.conditions,
        discount_minor: minor(o.discount_minor),
        claim_ids: o.claim_ids,
        claims: cl.map((c) => ({ id: c.id, subject: c.subject, value: c.value, status: claimStatus(c, today) })),
        publish_ready: o.status === "draft" && check.every((k) => k.ok),
        publish_checks: o.status === "draft" ? check : [],
        version: o.version
      };
    };
    return sendOk(
      reply,
      {
        id: x.id,
        sku: x.sku,
        name: x.name,
        description: x.description ?? null,
        brand_id: x.brand_id,
        brand_name: x.brand_name,
        status: x.status,
        status_label: PRODUCT_STATUS_LABEL[x.status] ?? x.status,
        currency: x.currency,
        price_minor: price.toString(),
        variable_cost_minor: cost.toString(),
        contribution_minor: (price - cost).toString(),
        contribution_margin: price > 0n ? Number(((price - cost) * 10000n) / price) / 10000 : null,
        capacity: {
          capacity_daily: cap,
          period: { key: p.key, label: p.label, days_elapsed: p.days_elapsed, days_total: p.days_total },
          capacity_period: cap === null ? null : cap * p.days_total,
          orders_in_period: sold,
          utilization: cap ? sold / (cap * p.days_elapsed) : null,
          remaining_in_period: cap === null ? null : Math.max(0, cap * p.days_total - sold),
          projected_orders: p.days_elapsed ? Math.round((sold / p.days_elapsed) * p.days_total) : null,
          projection_note: "Dự phóng tuyến tính theo nhịp đơn đã thanh toán từ đầu kỳ, không phải cam kết",
          definition: "Đơn đã thanh toán trong kỳ chia cho năng lực/ngày nhân số ngày đã qua"
        },
        inventory: x.inventory === null ? null : Number(x.inventory),
        current_version: x.current_version,
        created_at: iso(x.created_at),
        updated_at: iso(x.updated_at),
        version: x.version,
        price_versions: versions.map((v) => ({
          id: v.id,
          version_no: v.version_no,
          is_current: v.version_no === x.current_version,
          effective_at: iso(v.effective_at),
          price_minor: v.values_json?.price_minor ?? null,
          variable_cost_minor: v.values_json?.variable_cost_minor ?? null,
          source_claim_id: v.values_json?.source_claim_id ?? null,
          condition: v.values_json?.condition ?? null,
          reason: v.reason,
          verified_by_name: v.verified_by ? users.get(v.verified_by)?.name ?? v.verified_by : null,
          created_at: iso(v.created_at)
        })),
        offers: offers.map(offerView),
        evidence_claims: productClaims.map((c) => claimView(c, today, users)),
        creative_evidence: evidence,
        blocked_creatives: evidence.filter((e) => e.blocked),
        open_price_conflict_id: conflictId,
        history: auditRows.map((a) => ({ at: iso(a.occurred_at), action: a.action, actor: a.actor_name, summary: a.summary, object_type: a.object_type, object_id: a.object_id })),
        can: {
          edit: ctx.has("product.manage"),
          edit_price_reason: !ctx.has("product.manage") ? "Bạn không có quyền quản lý sản phẩm" : conflictId ? "Giá sản phẩm đang có mâu thuẫn tri thức, cần giải quyết trước khi sửa giá" : null,
          create_offer: ctx.has("product.manage"),
          publish_offer: ctx.has("product.manage")
        }
      },
      await scopedMeta(ctx)
    );
  });

  app.post("/api/v1/products", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("product.manage");
    return withIdempotency(
      req,
      reply,
      "POST /products",
      async () => {
        const b = zCreate.parse(req.body ?? {});
        if (b.currency !== ctx.tenant.currency) throw new DomainError("VALIDATION_FAILED", `Tiền tệ phải trùng tiền tệ báo cáo của doanh nghiệp (${ctx.tenant.currency}) để không cộng lẫn tiền`, { fieldErrors: { currency: `Dùng ${ctx.tenant.currency}` } });
        const brand = (await ctx.q<any>("SELECT id FROM brands WHERE tenant_id = $1 AND id = $2", [ctx.tenant.id, b.brand_id]))[0];
        const scope = await ctx.scopedBrandIds();
        if (!brand || (scope && !scope.includes(brand.id))) throw new DomainError("VALIDATION_FAILED", "Thương hiệu không tồn tại trong doanh nghiệp", { fieldErrors: { brand_id: "Không tìm thấy" } });
        const dup = (await ctx.q<any>("SELECT id FROM products WHERE tenant_id = $1 AND sku = $2", [ctx.tenant.id, b.sku]))[0];
        if (dup) throw new DomainError("CONFLICT", `SKU ${b.sku} đã tồn tại`, { fieldErrors: { sku: "SKU đã tồn tại" }, details: { product_id: dup.id } });
        const id = newId("prd");
        const at = ctx.nowIso();
        const values = { price_minor: b.price_minor, variable_cost_minor: b.variable_cost_minor };
        try {
          await ctx.tx(async (q) => {
            await q.query(
              "INSERT INTO products (id, tenant_id, brand_id, sku, name, description, price_minor, variable_cost_minor, currency, capacity_daily, inventory, status, current_version, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,1,$13,$13)",
              [id, ctx.tenant.id, b.brand_id, b.sku, b.name, b.description ?? null, b.price_minor, b.variable_cost_minor, b.currency, b.capacity_daily ?? null, b.inventory ?? null, b.status, at]
            );
            await q.query("INSERT INTO product_versions (id, tenant_id, product_id, version_no, effective_at, values_json, verified_by, reason, created_at) VALUES ($1,$2,$3,1,$4,$5,NULL,$6,$4)", [newId("pv"), ctx.tenant.id, id, at, JSON.stringify(values), "Khởi tạo sản phẩm"]);
            await audit(q, ctx, { action: "product.created", object_type: "product", object_id: id, summary: `Thêm sản phẩm ${b.sku} · ${b.name}`, after_hash: hashPayload({ ...b }) });
            await outbox(q, ctx, "product.created", id, { id, sku: b.sku });
          });
        } catch (e: any) {
          if (e?.code === "23505") throw new DomainError("CONFLICT", `SKU ${b.sku} đã tồn tại`, { fieldErrors: { sku: "SKU đã tồn tại" } });
          throw e;
        }
        return { status: 201, body: { data: { id, sku: b.sku, version: 1, current_version: 1 }, meta: await scopedMeta(ctx) } };
      },
      { required: true }
    );
  });

  app.patch("/api/v1/products/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("product.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(
      req,
      reply,
      `PATCH /products/${id}`,
      async () => {
        const b = zPatch.parse(req.body ?? {});
        const x = await productInScope(ctx, id);
        if (x.version !== b.version) throw new DomainError("CONFLICT", "Sản phẩm đã được cập nhật bởi người khác. Vui lòng tải lại.", { details: { current_version: x.version } });
        const priceChanged = b.price_minor !== undefined && b.price_minor !== String(x.price_minor);
        const costChanged = b.variable_cost_minor !== undefined && b.variable_cost_minor !== String(x.variable_cost_minor);
        const changed: string[] = [];
        if (priceChanged) changed.push("price_minor");
        if (costChanged) changed.push("variable_cost_minor");
        for (const k of ["name", "description", "capacity_daily", "inventory", "status"] as const) if (b[k] !== undefined && (b[k] ?? null) !== (x[k] ?? null)) changed.push(k);
        if (!changed.length) throw new DomainError("VALIDATION_FAILED", "Không có thay đổi nào so với phiên bản hiện tại");
        if ((priceChanged || costChanged) && (!b.reason || b.reason.length < 5)) throw new DomainError("VALIDATION_FAILED", "Sửa giá hoặc chi phí cần ghi lý do (tối thiểu 5 ký tự)", { fieldErrors: { reason: "Bắt buộc khi sửa giá" } });
        if (priceChanged) {
          const cf = await openPriceConflict(ctx, x);
          if (cf) throw new DomainError("CONFLICT", "Giá sản phẩm đang có mâu thuẫn tri thức chưa giải quyết. Hãy giải quyết mâu thuẫn trước khi sửa giá.", { details: { conflict_id: cf } });
        }
        const at = ctx.nowIso();
        const newPrice = b.price_minor ?? String(x.price_minor);
        const newCost = b.variable_cost_minor ?? String(x.variable_cost_minor);
        let versionNo = x.current_version as number;
        const beforeHash = hashPayload({ price_minor: String(x.price_minor), variable_cost_minor: String(x.variable_cost_minor), name: x.name, description: x.description ?? null, capacity_daily: x.capacity_daily, inventory: x.inventory, status: x.status });
        await ctx.tx(async (q) => {
          if (priceChanged || costChanged) {
            const maxV = (await q.query<{ n: number }>("SELECT coalesce(max(version_no), 0)::int AS n FROM product_versions WHERE tenant_id = $1 AND product_id = $2", [ctx.tenant.id, id])).rows[0];
            versionNo = num(maxV?.n) + 1;
            await q.query("INSERT INTO product_versions (id, tenant_id, product_id, version_no, effective_at, values_json, verified_by, reason, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$5)", [
              newId("pv"), ctx.tenant.id, id, versionNo, at, JSON.stringify({ price_minor: newPrice, variable_cost_minor: newCost, previous_price_minor: String(x.price_minor), previous_variable_cost_minor: String(x.variable_cost_minor) }), ctx.user.id, b.reason
            ]);
          }
          const u = await q.query(
            "UPDATE products SET name = $2, description = $3, price_minor = $4, variable_cost_minor = $5, capacity_daily = $6, inventory = $7, status = $8, current_version = $9, version = version + 1, updated_at = $10 WHERE id = $1 AND version = $11 RETURNING id",
            [id, b.name ?? x.name, b.description !== undefined ? b.description : x.description ?? null, newPrice, newCost, b.capacity_daily !== undefined ? b.capacity_daily : x.capacity_daily, b.inventory !== undefined ? b.inventory : x.inventory, b.status ?? x.status, versionNo, at, x.version]
          );
          if (!u.rows.length) throw new DomainError("CONFLICT");
          await audit(q, ctx, {
            action: priceChanged || costChanged ? "product.price_versioned" : "product.updated",
            object_type: "product",
            object_id: id,
            summary: priceChanged || costChanged ? `Phiên bản giá ${versionNo} của ${x.sku}: giá ${newPrice}, chi phí biến đổi ${newCost}. Lý do: ${b.reason}` : `Cập nhật ${x.sku}: ${changed.join(", ")}`,
            before_hash: beforeHash,
            after_hash: hashPayload({ price_minor: newPrice, variable_cost_minor: newCost, name: b.name ?? x.name, changed })
          });
          await outbox(q, ctx, "product.updated", id, { id, changed });
        });
        return { status: 200, body: { data: { id, version: x.version + 1, current_version: versionNo, changed_fields: changed, price_version_created: priceChanged || costChanged }, meta: await scopedMeta(ctx) } };
      },
      { required: true }
    );
  });

  app.post("/api/v1/products/:id/offers", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("product.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(
      req,
      reply,
      `POST /products/${id}/offers`,
      async () => {
        const b = zOffer.parse(req.body ?? {});
        const x = await productInScope(ctx, id);
        const tz = ctx.tenant.timezone;
        const start = toInstant(b.start_at, tz, false);
        const end = toInstant(b.end_at, tz, true);
        const fe: Record<string, string> = {};
        if (!start) fe.start_at = "Ngày bắt đầu không hợp lệ";
        if (!end) fe.end_at = "Ngày kết thúc không hợp lệ";
        if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Thời gian ưu đãi không hợp lệ", { fieldErrors: fe });
        if (new Date(end!).getTime() <= new Date(start!).getTime()) throw new DomainError("VALIDATION_FAILED", "Ngày hết ưu đãi phải sau ngày bắt đầu", { fieldErrors: { end_at: "Phải sau ngày bắt đầu" } });
        if (new Date(end!).getTime() <= ctx.now().getTime()) throw new DomainError("VALIDATION_FAILED", "Ưu đãi đã qua ngày kết thúc, không tạo ưu đãi hết hạn", { fieldErrors: { end_at: "Đã qua" } });
        if (BigInt(b.discount_minor) > BigInt(String(x.price_minor))) throw new DomainError("VALIDATION_FAILED", "Mức giảm không được lớn hơn giá bán", { fieldErrors: { discount_minor: "Lớn hơn giá bán" } });
        const uniq = [...new Set(b.claim_ids)];
        if (uniq.length) {
          const found = await loadClaims(ctx, { ids: uniq });
          const bad = uniq.filter((cid) => !found.some((c) => c.id === cid && (!c.product_id || c.product_id === id)));
          if (bad.length) throw new DomainError("VALIDATION_FAILED", "Có claim không thuộc sản phẩm này hoặc không tồn tại", { fieldErrors: { claim_ids: bad.join(", ") } });
        }
        const oid = newId("off");
        const at = ctx.nowIso();
        await ctx.tx(async (q) => {
          await q.query("INSERT INTO offers (id, tenant_id, product_id, name, start_at, end_at, conditions, discount_minor, status, claim_ids, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'draft',$9,$10,$10)", [oid, ctx.tenant.id, id, b.name, start, end, b.conditions ?? null, b.discount_minor, uniq, at]);
          await audit(q, ctx, { action: "offer.created", object_type: "offer", object_id: oid, summary: `Tạo ưu đãi nháp "${b.name}" cho ${x.sku}`, after_hash: hashPayload({ ...b, start, end }) });
          await outbox(q, ctx, "offer.created", oid, { id: oid, product_id: id });
        });
        return { status: 201, body: { data: { id: oid, status: "draft", start_at: start, end_at: end, version: 1 }, meta: await scopedMeta(ctx) } };
      },
      { required: true }
    );
  });

  app.post("/api/v1/offers/:id/publish", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("product.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(
      req,
      reply,
      `POST /offers/${id}/publish`,
      async () => {
        const b = z.object({ version: z.number().int().positive() }).parse(req.body ?? {});
        await expireOffers(ctx);
        const o = (await ctx.q<any>("SELECT * FROM offers WHERE tenant_id = $1 AND id = $2", [ctx.tenant.id, id]))[0];
        if (!o) throw new DomainError("NOT_FOUND");
        const x = await productInScope(ctx, o.product_id);
        if (o.version !== b.version) throw new DomainError("CONFLICT", "Ưu đãi đã thay đổi. Vui lòng tải lại.", { details: { current_version: o.version } });
        if (o.status === "active") throw new DomainError("CONFLICT", "Ưu đãi đã được phát hành");
        if (o.status !== "draft") throw new DomainError("VALIDATION_FAILED", o.status === "expired" ? "Ưu đãi đã hết hạn, không phát hành" : "Ưu đãi đã lưu trữ, không phát hành");
        const claims = o.claim_ids.length ? await loadClaims(ctx, { ids: o.claim_ids }) : [];
        const checks = publishChecks(o, claims, x, ctx.now(), ctx.tenant.timezone);
        const failed = checks.filter((c) => !c.ok);
        if (failed.length) throw new DomainError("VALIDATION_FAILED", `Chưa thể phát hành: ${failed.map((f) => f.label).join("; ")}`, { details: { checks } });
        await ctx.tx(async (q) => {
          const u = await q.query("UPDATE offers SET status = 'active', version = version + 1, updated_at = $2 WHERE id = $1 AND version = $3 AND status = 'draft' RETURNING id", [id, ctx.nowIso(), o.version]);
          if (!u.rows.length) throw new DomainError("CONFLICT");
          await audit(q, ctx, { action: "offer.published", object_type: "offer", object_id: id, summary: `Phát hành ưu đãi "${o.name}" (${x.sku}), bằng chứng: ${o.claim_ids.join(", ")}` });
          await outbox(q, ctx, "offer.published", id, { id, product_id: x.id });
        });
        return { status: 200, body: { data: { id, status: "active", version: o.version + 1, checks }, meta: await scopedMeta(ctx) } };
      },
      { required: true }
    );
  });
}

/** Điều kiện phát hành ưu đãi: thời gian hợp lệ và chưa qua; có claim; mọi claim đã xác minh, còn hiệu lực phủ hết thời gian ưu đãi. */
export function publishChecks(o: any, claims: ClaimRow[], product: any, now: Date, tz: string): { key: string; label: string; ok: boolean; detail: string }[] {
  const start = new Date(String(iso(o.start_at)));
  const end = new Date(String(iso(o.end_at)));
  const startDay = localDate(start, tz);
  const endDay = localDate(end, tz);
  const today = localDate(now, tz);
  const out: { key: string; label: string; ok: boolean; detail: string }[] = [];
  out.push({ key: "range", label: "Ngày kết thúc sau ngày bắt đầu", ok: end.getTime() > start.getTime(), detail: `${startDay} đến ${endDay}` });
  out.push({ key: "not_expired", label: "Ưu đãi chưa qua ngày kết thúc", ok: end.getTime() > now.getTime(), detail: `Kết thúc ${iso(o.end_at)}` });
  out.push({ key: "discount", label: "Mức giảm không vượt giá bán", ok: BigInt(minor(o.discount_minor)) <= BigInt(String(product.price_minor)), detail: `Giảm ${minor(o.discount_minor)} trên giá ${String(product.price_minor)}` });
  out.push({ key: "has_claims", label: "Có claim bằng chứng đi kèm", ok: (o.claim_ids as string[]).length > 0, detail: (o.claim_ids as string[]).length ? `${(o.claim_ids as string[]).length} claim` : "Chưa gắn claim nào" });
  for (const cid of o.claim_ids as string[]) {
    const c = claims.find((x) => x.id === cid);
    if (!c) {
      out.push({ key: `claim:${cid}`, label: `Claim ${cid} tồn tại`, ok: false, detail: "Không tìm thấy" });
      continue;
    }
    const st = claimStatus(c, today);
    const from = ymd(c.valid_from)!;
    const until = ymd(c.valid_until);
    const covers = from <= startDay && (!until || until >= endDay);
    out.push({ key: `claim:${cid}`, label: `"${c.subject}" đã xác minh và còn hiệu lực`, ok: st.code === "ok" || (st.code === "not_yet_valid" && !c.doc_revoked_at && c.verification === "verified"), detail: st.code === "ok" ? "Đạt" : st.reasons.join("; ") });
    out.push({ key: `cover:${cid}`, label: `Hiệu lực của "${c.subject}" phủ thời gian ưu đãi`, ok: covers, detail: `Claim ${from}${until ? ` đến ${until}` : " trở đi"}, ưu đãi ${startDay} đến ${endDay}` });
    if (c.product_id && c.product_id !== product.id) out.push({ key: `product:${cid}`, label: `"${c.subject}" thuộc đúng sản phẩm`, ok: false, detail: "Claim thuộc sản phẩm khác" });
  }
  return out;
}
