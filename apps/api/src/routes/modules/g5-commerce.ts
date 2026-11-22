/**
 * S30 SEO sản phẩm và trang mẫu: catalog từ nguồn chính thức (giá, tồn kho, biến thể, nguồn + độ mới),
 * template versions có quality gates, preview edge case, canary nhóm nhỏ trước rollout, facet là quyết định có lý do.
 * Không nhân bản trang chỉ đổi địa danh/từ khoá. Triển khai template thật do Developer làm qua staging/PR;
 * hệ thống ghi quyết định canary/rollout và chặn rollout khi còn blocker (T082).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { iso, minor, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, siteFromQuery } from "../../lib/scope";
import { assertModule, hoursBetween, moduleDisabled, siteRef, userNames } from "./g5-common";

const FRESH_HOURS = 48;

interface ProductRow {
  id: string; sku: string; name: string; url: string; category: string; price_minor: string | null; sale_price_minor: string | null; currency: string;
  availability: string; variants: number; has_image: boolean; unique_content: boolean; missing_specs: string[]; feed_source: string;
  source_updated_at: Date; source_version: string | null; template_version: string; specs: Record<string, string>;
}
interface TemplateRow {
  id: string; site_id: string; template: string; version: string; description: string; status: string; canary_urls: number;
  quality_gates: { key: string; label: string; ok: boolean; detail: string }[]; created_at: Date; row_version: number; canary_product_ids: string[];
  rollout_proposed_by: string | null; rollout_proposed_at: Date | null; decision_note: string | null; updated_at: Date | null;
}

type Issue = { code: string; label: string; severity: "high" | "medium" | "low" };

function productIssues(p: ProductRow, now: Date): Issue[] {
  const out: Issue[] = [];
  const age = hoursBetween(p.source_updated_at, now);
  if (p.price_minor === null) out.push({ code: "no_price", label: "Chưa có giá từ nguồn chính thức", severity: "high" });
  if (age > FRESH_HOURS) out.push({ code: "stale_source", label: `Nguồn giá/tồn kho cũ ${Math.round(age / 24)} ngày`, severity: "high" });
  if (p.availability === "unknown") out.push({ code: "unknown_stock", label: "Tồn kho chưa rõ", severity: "high" });
  if (!p.has_image) out.push({ code: "no_image", label: "Thiếu ảnh sản phẩm", severity: "medium" });
  if (!p.unique_content) out.push({ code: "not_unique", label: "Mô tả trùng nhà cung cấp, thiếu nội dung riêng", severity: "medium" });
  if (p.missing_specs?.length) out.push({ code: "missing_specs", label: `Thiếu thông số: ${p.missing_specs.join(", ")}`, severity: "medium" });
  return out;
}

function productView(p: ProductRow, now: Date) {
  const issues = productIssues(p, now);
  return {
    id: p.id, sku: p.sku, name: p.name, url: p.url, category: p.category,
    price_minor: minor(p.price_minor), sale_price_minor: minor(p.sale_price_minor), currency: p.currency,
    price_reason_null: p.price_minor === null ? "Nguồn chính thức chưa cung cấp giá; không hiển thị giá ước đoán" : null,
    availability: p.availability, variants: p.variants, has_image: p.has_image, unique_content: p.unique_content, missing_specs: p.missing_specs ?? [],
    specs: p.specs ?? {}, source: { feed: p.feed_source, updated_at: iso(p.source_updated_at), version: p.source_version, age_hours: hoursBetween(p.source_updated_at, now), fresh: hoursBetween(p.source_updated_at, now) <= FRESH_HOURS },
    template_version: p.template_version, issues, blockers: issues.filter((i) => i.severity === "high" || i.code === "not_unique").map((i) => i.code)
  };
}

const AVAIL_SCHEMA: Record<string, string | null> = { in_stock: "https://schema.org/InStock", out_of_stock: "https://schema.org/OutOfStock", preorder: "https://schema.org/PreOrder", discontinued: "https://schema.org/Discontinued", unknown: null };
const AVAIL_TEXT: Record<string, string> = { in_stock: "Còn hàng", out_of_stock: "Hết hàng", preorder: "Đặt trước", discontinued: "Ngừng kinh doanh", unknown: "Chưa rõ tồn kho" };

/** Render xem trước tất định cho một sản phẩm theo template; cảnh báo theo edge case. */
function renderPreview(p: ReturnType<typeof productView>, template: TemplateRow) {
  const warnings: string[] = [];
  const price = p.sale_price_minor ?? p.price_minor;
  if (p.price_minor === null) warnings.push("Không có giá: ẩn khối giá và không xuất Offer.price; không tự điền giá");
  if (p.sale_price_minor) warnings.push("Khuyến mại: hiện giá gốc và giá khuyến mại theo feed; schema dùng giá đang bán");
  if (p.availability === "out_of_stock") warnings.push("Hết hàng: giữ URL, hiện trạng thái và gợi ý sản phẩm thay thế; không xoá trang");
  if (p.availability === "discontinued") warnings.push("Ngừng kinh doanh: cân nhắc redirect có duyệt tới sản phẩm thay thế gần nhất (qua changeset)");
  if (p.availability === "preorder") warnings.push("Đặt trước: hiện thời gian giao dự kiến theo feed");
  if (!p.has_image) warnings.push("Thiếu ảnh: không dùng ảnh minh hoạ chung; chặn đưa vào canary");
  if (p.variants > 1) warnings.push(`${p.variants} biến thể: một URL chuẩn, biến thể là tuỳ chọn trên trang (không tạo URL riêng chỉ khác màu)`);
  if (p.missing_specs.length) warnings.push(`Thiếu thông số ${p.missing_specs.join(", ")}: bảng thông số hiển thị 'Chưa có dữ liệu', không suy đoán`);
  if (!p.source.fresh) warnings.push("Nguồn cũ: cập nhật giá/tồn kho từ nguồn trước khi cập nhật schema và nội dung");
  return {
    product_id: p.id, name: p.name, url: p.url, template_version: template.version,
    title: `${p.name} | ${p.category.split("/").pop()}`,
    price_display: price === null ? "Chưa có giá" : null, price_minor: price, original_price_minor: p.sale_price_minor ? p.price_minor : null, currency: p.currency,
    availability_text: AVAIL_TEXT[p.availability] ?? p.availability,
    schema_offer: p.price_minor === null || p.availability === "unknown" ? null : { "@type": "Offer", price: price, priceCurrency: p.currency, availability: AVAIL_SCHEMA[p.availability] },
    specs_table: Object.entries(p.specs).map(([k, v]) => ({ k, v })).concat(p.missing_specs.map((k) => ({ k, v: "Chưa có dữ liệu" }))),
    warnings,
    eligible_for_canary: p.blockers.length === 0 && p.has_image
  };
}

function edgeCases(products: ReturnType<typeof productView>[]) {
  const pick = (label: string, f: (p: ReturnType<typeof productView>) => boolean) => ({ case: label, product: products.find(f) ?? null });
  return [
    pick("Hết hàng", (p) => p.availability === "out_of_stock"),
    pick("Thiếu ảnh", (p) => !p.has_image),
    pick("Khuyến mại", (p) => Boolean(p.sale_price_minor)),
    pick("Nhiều biến thể", (p) => p.variants > 1),
    pick("Thiếu thông số", (p) => p.missing_specs.length > 0),
    pick("Giá chưa có hoặc nguồn cũ", (p) => p.price_minor === null || !p.source.fresh)
  ];
}

/** Kiểm tra trùng: so cặp sản phẩm cùng danh mục, đánh dấu mô tả không riêng (dữ kiện feed). */
function duplicateCheck(products: ReturnType<typeof productView>[]) {
  const notUnique = products.filter((p) => !p.unique_content);
  const sameSpecs: { a: string; b: string; reason: string }[] = [];
  for (let i = 0; i < products.length; i++)
    for (let j = i + 1; j < products.length; j++) {
      const a = products[i];
      const b = products[j];
      const ka = JSON.stringify(a.specs);
      if (a.category === b.category && ka !== "{}" && ka === JSON.stringify(b.specs)) sameSpecs.push({ a: a.id, b: b.id, reason: "Cùng danh mục, bảng thông số giống hệt" });
    }
  return {
    checked: products.length,
    not_unique: notUnique.map((p) => ({ id: p.id, name: p.name, reason: "Mô tả trùng nguồn nhà cung cấp" })),
    duplicate_pairs: sameSpecs,
    passed: notUnique.length === 0 && sameSpecs.length === 0,
    method: "Dữ kiện feed (unique_content, thông số); chưa so văn bản đã render"
  };
}

function templateBlockers(t: TemplateRow, products: ReturnType<typeof productView>[]) {
  const gates = Array.isArray(t.quality_gates) ? t.quality_gates : [];
  const failed = gates.filter((g) => !g.ok).map((g) => ({ code: g.key, label: g.label, detail: g.detail }));
  const scoped = products.filter((p) => p.blockers.length);
  return { failed_gates: failed, products_with_blockers: scoped.map((p) => ({ id: p.id, name: p.name, blockers: p.blockers })), can_propose_rollout: t.status === "canary" && failed.length === 0 };
}

export async function register(app: FastifyInstance) {
  app.get("/api/v1/products", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("specialty.read");
    ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const off = moduleDisabled(site, "commerce");
    if (off) return sendOk(reply, off, ctx.meta({ site_id: site.id }));
    const qy = req.query as { category?: string; issue?: string; q?: string };
    const now = ctx.now();
    const all = (await ctx.q<ProductRow>("SELECT id, sku, name, url, category, price_minor::text, sale_price_minor::text, currency, availability, variants, has_image, unique_content, missing_specs, feed_source, source_updated_at, source_version, template_version, specs FROM product_snapshots WHERE site_id = $1 ORDER BY category, name", [site.id])).map((p) => productView(p, now));
    const items = all.filter((p) => (!qy.category || p.category === qy.category || p.category.startsWith(`${qy.category}/`)) && (!qy.issue || p.issues.some((i) => i.code === qy.issue)) && (!qy.q || `${p.name} ${p.sku}`.toLowerCase().includes(qy.q.toLowerCase())));
    const tree = new Map<string, { name: string; count: number; children: Map<string, number> }>();
    for (const p of all) {
      const [root, child] = p.category.split("/");
      const n = tree.get(root) ?? { name: root, count: 0, children: new Map() };
      n.count++;
      if (child) n.children.set(child, (n.children.get(child) ?? 0) + 1);
      tree.set(root, n);
    }
    const templates = await ctx.q<TemplateRow>("SELECT * FROM template_versions WHERE site_id = $1 ORDER BY template, created_at DESC", [site.id]);
    const facets = await ctx.q<{ id: string; facet: string; example_values: string; policy: string; reason: string; demand_evidence: string | null; inventory_note: string | null; decided_by: string; decided_at: Date; version: number }>("SELECT id, facet, example_values, policy, reason, demand_evidence, inventory_note, decided_by, decided_at, version FROM facet_policies WHERE site_id = $1 ORDER BY facet", [site.id]);
    const names = await userNames(ctx, [...facets.map((f) => f.decided_by), ...templates.map((t) => t.rollout_proposed_by)]);
    const conn = (await ctx.q<{ id: string; label: string; status: string; data_through: string | null; last_sync_at: Date | null }>("SELECT id, label, status, data_through::text, last_sync_at FROM connections WHERE site_id = $1 AND provider = 'catalog_feed' ORDER BY created_at LIMIT 1", [site.id]))[0];
    const byId = new Map(all.map((p) => [p.id, p]));
    const warnings: string[] = [];
    if (!conn) warnings.push("Chưa nối nguồn catalog chính thức: giá và tồn kho để trống, không tự điền");
    const stale = all.filter((p) => !p.source.fresh).length;
    if (stale) warnings.push(`${stale} sản phẩm có nguồn cũ hơn ${FRESH_HOURS} giờ: cập nhật nguồn trước schema và nội dung`);
    const tplView = templates.map((t) => {
      const scope = all.filter((p) => p.template_version === t.version || t.canary_product_ids.includes(p.id));
      const canary = t.canary_product_ids.map((id) => byId.get(id)).filter(Boolean) as ReturnType<typeof productView>[];
      return {
        id: t.id, template: t.template, version: t.version, description: t.description, status: t.status, canary_urls: t.canary_urls,
        canary: canary.map((p) => ({ id: p.id, name: p.name, url: p.url, source_version: p.source.version, blockers: p.blockers })),
        quality_gates: t.quality_gates, gates_passed: (t.quality_gates ?? []).filter((g) => g.ok).length, gates_total: (t.quality_gates ?? []).length,
        blockers: templateBlockers(t, scope), rollout_proposed_by: t.rollout_proposed_by ? names[t.rollout_proposed_by] ?? null : null, rollout_proposed_at: iso(t.rollout_proposed_at),
        decision_note: t.decision_note, created_at: iso(t.created_at), updated_at: iso(t.updated_at), row_version: t.row_version
      };
    });
    const dataThrough = conn?.data_through ?? null;
    return sendOk(reply, {
      module_enabled: true,
      site: siteRef(site),
      source: conn ? { connection_id: conn.id, label: conn.label, status: conn.status, data_through: conn.data_through, last_sync_at: iso(conn.last_sync_at) } : null,
      summary: {
        products: all.length,
        in_stock: all.filter((p) => p.availability === "in_stock").length,
        out_of_stock: all.filter((p) => p.availability === "out_of_stock").length,
        no_price: all.filter((p) => p.price_minor === null).length,
        stale_source: stale,
        no_image: all.filter((p) => !p.has_image).length,
        not_unique: all.filter((p) => !p.unique_content).length,
        missing_specs: all.filter((p) => p.missing_specs.length).length
      },
      categories: [...tree.values()].map((n) => ({ name: n.name, count: n.count, children: [...n.children.entries()].map(([name, count]) => ({ name, path: `${n.name}/${name}`, count })) })),
      items,
      templates: tplView,
      facets: facets.map((f) => ({ ...f, decided_by: names[f.decided_by] ?? null, decided_at: iso(f.decided_at) })),
      rules: ["Không nhân bản trang chỉ đổi địa danh hoặc từ khoá", "Facet không có giá trị tìm kiếm riêng thì không lập chỉ mục hoặc không tạo URL", "Hết hàng hoặc giá đổi: cập nhật nguồn trước schema và nội dung", "Canary nhóm nhỏ URL cụ thể trước khi đề xuất rollout"]
    }, ctx.meta({ site_id: site.id, data_through: dataThrough, freshness: !conn ? "unknown" : stale ? "delayed" : "fresh", completeness: conn ? (stale ? "partial" : "complete") : "unknown", definition_version: "commerce_gate_v1", warnings }));
  });

  /** Xem trước template trên nhiều edge case + kiểm tra trùng. Không ghi gì (preview thuần). */
  app.post("/api/v1/template-previews", async (req, reply) =>
    withIdempotency(req, reply, "POST /template-previews", async () => {
      const ctx = req.ctx;
      ctx.require("specialty.read");
      ctx.requireProject();
      const body = z.strictObject({ template_version_id: z.string().min(1), product_ids: z.array(z.string().min(1)).max(20).optional() }).parse(req.body ?? {});
      const t = (await ctx.q<TemplateRow>("SELECT * FROM template_versions WHERE id = $1", [body.template_version_id]))[0];
      if (!t) throw new DomainError("NOT_FOUND");
      const site = await ctx.site(t.site_id);
      assertModule(site, "commerce");
      const now = ctx.now();
      const products = (await ctx.q<ProductRow>("SELECT id, sku, name, url, category, price_minor::text, sale_price_minor::text, currency, availability, variants, has_image, unique_content, missing_specs, feed_source, source_updated_at, source_version, template_version, specs FROM product_snapshots WHERE site_id = $1 ORDER BY category, name", [site.id])).map((p) => productView(p, now));
      const chosen = body.product_ids?.length ? products.filter((p) => body.product_ids!.includes(p.id)) : [];
      if (body.product_ids?.length && chosen.length !== body.product_ids.length) throw new DomainError("NOT_FOUND", "Có sản phẩm không thuộc website này");
      const cases = edgeCases(products).map((c) => ({ case: c.case, preview: c.product ? renderPreview(c.product, t) : null, missing_reason: c.product ? null : "Catalog hiện không có sản phẩm thuộc trường hợp này" }));
      return {
        status: 200,
        body: {
          data: {
            template: { id: t.id, template: t.template, version: t.version, status: t.status },
            edge_cases: cases,
            selected: chosen.map((p) => renderPreview(p, t)),
            duplicate_check: duplicateCheck(products),
            note: "Xem trước tất định từ dữ kiện feed; không ghi website. Triển khai template do Developer làm qua staging/PR."
          },
          meta: ctx.meta({ site_id: site.id })
        }
      };
    })
  );

  /** Ghi quyết định canary/rollout/rollback (expected_version). Rollout bị chặn khi còn blocker. */
  app.post("/api/v1/commerce-rollouts", async (req, reply) =>
    withIdempotency(req, reply, "POST /commerce-rollouts", async () => {
      const ctx = req.ctx;
      ctx.require("specialty.manage");
      ctx.requireProject();
      const body = z.strictObject({ template_version_id: z.string().min(1), action: z.enum(["start_canary", "propose_rollout", "rollback"]), expected_version: z.number().int().min(1), canary_product_ids: z.array(z.string().min(1)).min(1).max(10).optional(), note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const t = (await ctx.q<TemplateRow>("SELECT * FROM template_versions WHERE id = $1", [body.template_version_id]))[0];
      if (!t) throw new DomainError("NOT_FOUND");
      const site = await ctx.site(t.site_id);
      assertModule(site, "commerce");
      assertVersion(t.row_version, body.expected_version, "Template");
      const now = ctx.now();
      const products = (await ctx.q<ProductRow>("SELECT id, sku, name, url, category, price_minor::text, sale_price_minor::text, currency, availability, variants, has_image, unique_content, missing_specs, feed_source, source_updated_at, source_version, template_version, specs FROM product_snapshots WHERE site_id = $1", [site.id])).map((p) => productView(p, now));
      let status = t.status;
      let canary = t.canary_product_ids;
      let summary = "";
      if (body.action === "start_canary") {
        if (t.status !== "draft") throw new DomainError("CONFLICT", "Chỉ chọn canary cho template ở trạng thái nháp");
        const ids = body.canary_product_ids ?? [];
        if (!ids.length) throw new DomainError("VALIDATION_FAILED", "Chọn 1-10 URL sản phẩm cụ thể cho canary", { fieldErrors: { canary_product_ids: "Bắt buộc" } });
        const chosen = products.filter((p) => ids.includes(p.id));
        if (chosen.length !== ids.length) throw new DomainError("NOT_FOUND", "Có sản phẩm không thuộc website này");
        const bad = chosen.filter((p) => p.blockers.length || !p.has_image);
        if (bad.length) throw new DomainError("HARD_BLOCKER", `URL canary còn blocker: ${bad.map((p) => `${p.name} (${p.blockers.join(", ") || "thiếu ảnh"})`).join("; ")}`, { context: { blocked: bad.map((p) => p.id) } });
        status = "canary";
        canary = ids;
        summary = `Bắt đầu canary ${ids.length} URL cho ${t.template} ${t.version}`;
      } else if (body.action === "propose_rollout") {
        if (t.status !== "canary") throw new DomainError("CONFLICT", "Cần chạy canary trước khi đề xuất rollout");
        const b = templateBlockers(t, products.filter((p) => p.template_version === t.version || t.canary_product_ids.includes(p.id)));
        if (b.failed_gates.length) throw new DomainError("HARD_BLOCKER", `Chưa đề xuất rollout được: ${b.failed_gates.map((g) => g.label).join("; ")}`, { context: { failed_gates: b.failed_gates } });
        summary = `Đề xuất rollout ${t.template} ${t.version} (chờ duyệt, triển khai qua staging/PR)`;
      } else {
        if (!["canary", "rolled_out"].includes(t.status)) throw new DomainError("CONFLICT", "Chỉ rollback template đang canary hoặc đã rollout");
        if (!body.note || body.note.length < 5) throw new DomainError("VALIDATION_FAILED", "Ghi lý do rollback", { fieldErrors: { note: "Tối thiểu 5 ký tự" } });
        status = "rolled_back";
        summary = `Rollback ${t.template} ${t.version}: ${body.note}`;
      }
      const version = await ctx.tx(async (q) => {
        const r = await q.query<{ row_version: number }>(
          "UPDATE template_versions SET status = $2, canary_product_ids = $3, canary_urls = $4, rollout_proposed_by = CASE WHEN $5::boolean THEN $6 ELSE rollout_proposed_by END, rollout_proposed_at = CASE WHEN $5::boolean THEN $7::timestamptz ELSE rollout_proposed_at END, decision_note = COALESCE($8, decision_note), updated_at = $7, row_version = row_version + 1 WHERE id = $1 AND row_version = $9 RETURNING row_version",
          [t.id, status, canary, canary.length, body.action === "propose_rollout", ctx.user.id, ctx.nowIso(), body.note ?? null, t.row_version]
        );
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Template vừa được cập nhật", { context: { current_version: t.row_version + 1 } });
        await ctx.audit(q, { action: `commerce.${body.action}`, object_type: "template_version", object_id: t.id, summary, before: { status: t.status, canary: t.canary_product_ids }, after: { status, canary } });
        return r.rows[0].row_version;
      });
      return { status: 200, body: { data: { id: t.id, status, canary_product_ids: canary, row_version: version, note: "Hệ thống ghi quyết định; triển khai template thật do Developer làm qua staging/PR" }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  /** Đổi chính sách facet: bắt buộc lý do (nhu cầu, tồn kho, crawl). */
  app.post("/api/v1/facet-policies/:id", async (req, reply) =>
    withIdempotency(req, reply, "POST /facet-policies/:id", async () => {
      const ctx = req.ctx;
      ctx.require("specialty.manage");
      ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({ policy: z.enum(["index_follow", "noindex_follow", "no_url"]), reason: z.string().trim().min(10).max(500), expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const f = (await ctx.q<{ id: string; site_id: string; facet: string; policy: string; version: number }>("SELECT id, site_id, facet, policy, version FROM facet_policies WHERE id = $1", [id]))[0];
      if (!f) throw new DomainError("NOT_FOUND");
      const site = await ctx.site(f.site_id);
      assertModule(site, "commerce");
      assertVersion(f.version, body.expected_version, "Chính sách facet");
      await ctx.tx(async (q) => {
        await q.query("UPDATE facet_policies SET policy = $2, reason = $3, decided_by = $4, decided_at = $5, version = version + 1 WHERE id = $1", [f.id, body.policy, body.reason, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "commerce.facet_policy", object_type: "facet_policy", object_id: f.id, summary: `Facet ${f.facet}: ${f.policy} → ${body.policy}. ${body.reason}`, before: { policy: f.policy }, after: { policy: body.policy } });
      });
      return { status: 200, body: { data: { id: f.id, policy: body.policy, version: f.version + 1 }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );
}
