/**
 * M20 Soạn báo giá + danh sách /quotes + link xem cho khách. Đặc tả mục 11, AC10.
 * - Phiên bản bất biến sau phát hành; sửa giá/dòng/điều khoản = phiên bản mới (đơn giá, tên, phiên bản giá snapshot từ bảng giá đang hiệu lực),
 *   tính calculateQuote (decimal) ở máy chủ, content hash, cấp duyệt theo chính sách đang active; bản cũ chưa phát hành bị thay thế và
 *   yêu cầu duyệt chờ của bản cũ hết hiệu lực (nút duyệt trên bản cũ trả APPROVAL_STALE).
 * - Gửi duyệt: trong hạn mức → được duyệt ngay (ghi yêu cầu tự duyệt); vượt → approval_request cho người có thẩm quyền.
 * - Phát hành: thuế chưa cấu hình → 422 TAX_NOT_CONFIGURED; thay thế bản đã phát hành trước. Khách chấp nhận → bất biến (QUOTE_IMMUTABLE).
 * - Link xem: token ngẫu nhiên chỉ lưu hash, có hạn, thu hồi được; GET /api/v1/public/quotes/:token chỉ trả nội dung tối thiểu.
 */
import type { FastifyInstance } from "fastify";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { DomainError, zDate, zId, zMoney, zPercent, zReason, zVersion, type ResponseMeta } from "@taki/contracts";
import type { Queryable } from "@taki/db";
import { D, approvalTierFor, assertTransition, calculateQuote, fold, localParts, newId, type QuoteLineInput } from "@taki/domain";
import { sha256 } from "@taki/domain/hash";
import { quoteContentHash } from "@taki/domain/quote-hash";
import { registerSchedulerTick, writeOutbox } from "@taki/runtime";
import { opportunityVisibilitySql, requireOpportunity, requireQuote } from "../../lib/access";
import { createApprovalRequest, invalidatePendingApprovals, registerApprovalHandler } from "../../lib/approvals";
import { actorOf, assertVersion, membersLite } from "../../lib/common";
import { nextCode } from "../../lib/crm";
import { withIdempotency } from "../../lib/idempotency";
import { notify } from "../../lib/notify";
import { dateStr, iso, money, pageOf, pickSort, sendOk, sortRows } from "../../http";
import type { ServerDeps } from "../../server";
import { activePolicy, activePrices, addDays, approvalDto, ctxQ, lineDto, TIER_LABELS, versionDto } from "./g5-shared";

const OPEN_STATES = ["draft", "pending_approval", "approved", "rejected", "changes_requested"];

/** Phê duyệt phiên bản báo giá: chỉ hợp lệ khi phiên bản còn là bản hiện hành, đang chờ duyệt, đúng số phiên bản và hash nội dung. */
registerApprovalHandler("quote_version", {
  async check(q, req) {
    const v = (await q.query("SELECT qv.id, qv.status, qv.version_no, qv.content_hash, qu.current_version_id FROM quote_versions qv JOIN quotes qu ON qu.id = qv.quote_id WHERE qv.id = $1", [req.object_id])).rows[0];
    if (!v || v.status !== "pending_approval" || v.current_version_id !== v.id || Number(v.version_no) !== Number(req.entity_version) || v.content_hash !== req.content_hash) {
      throw new DomainError("APPROVAL_STALE", "Phiên bản báo giá này không còn hiện hành hoặc nội dung đã đổi; mở phiên bản mới để duyệt");
    }
  },
  async author(q, req) {
    return (await q.query<{ prepared_by: string }>("SELECT prepared_by FROM quote_versions WHERE id = $1", [req.object_id])).rows[0]?.prepared_by ?? null;
  },
  async apply(q, req, decision, actor) {
    const v = (await q.query("SELECT id, quote_id, status, version_no, content_hash, version FROM quote_versions WHERE id = $1", [req.object_id])).rows[0];
    assertTransition("quote_version", v.status, decision);
    await q.query(`UPDATE quote_versions SET status = $2, ${decision === "approved" ? "approved_at = $3," : ""} updated_at = $3, version = version + 1 WHERE id = $1`, [v.id, decision, actor.now]);
    await q.query("UPDATE quotes SET updated_at = $2 WHERE id = $1", [v.quote_id, actor.now]);
    if (decision === "approved") {
      await writeOutbox(q, { tenant_id: req.tenant_id, aggregate_type: "quote_version", aggregate_id: v.id, aggregate_version: Number(v.version) + 1, type: "QuoteApproved", payload: { quote_id: v.quote_id, quote_version_id: v.id, version_no: Number(v.version_no), content_hash: v.content_hash, approval_id: req.id, tier: req.tier }, correlation_id: actor.trace_id, actor_ref: actor.member_id, at: actor.now });
    }
  },
  link(req) {
    return `/quotes/${req.quote_id}?version=${req.object_id}`;
  }
});

const zLine = z.strictObject({
  product_id: zId,
  quantity: z.string().trim().regex(/^\d{1,6}(\.\d{1,2})?$/, "Số lượng dạng số, tối đa 2 chữ số thập phân"),
  line_discount_pct: zPercent.nullable().optional(),
  line_discount_amount: zMoney.nullable().optional()
});

const zVersionBody = z.strictObject({
  lines: z.array(zLine).min(1, "Báo giá cần ít nhất một dòng hàng").max(50),
  order_discount_pct: zPercent.nullable().optional(),
  order_discount_amount: zMoney.nullable().optional(),
  valid_until: zDate,
  payment_terms: z.string().trim().min(3, "Nhập điều kiện thanh toán").max(1000),
  terms: z.string().trim().max(5000).nullable().optional(),
  discount_reason: z.string().trim().max(1000).nullable().optional(),
  expected_version: zVersion.optional()
});

const blank = (v: string | null | undefined) => (v === null || v === undefined || v.trim() === "" || Number(v) === 0 ? null : v.trim());

/** Dựng dòng báo giá từ danh mục: đơn giá + tên + phiên bản giá snapshot từ bảng giá đang hiệu lực (không nhận giá từ client). */
async function snapshotLines(q: Queryable, lines: z.infer<typeof zLine>[], today: string): Promise<{ inputs: QuoteLineInput[]; units: Map<string, string | null> }> {
  const ids = [...new Set(lines.map((l) => l.product_id))];
  const products = new Map((await q.query("SELECT id, name, unit, active FROM products WHERE id = ANY($1)", [ids])).rows.map((p) => [p.id as string, p]));
  const prices = await activePrices(q, ids, today);
  const fe: Record<string, string> = {};
  const inputs: QuoteLineInput[] = lines.map((l, i) => {
    const p = products.get(l.product_id);
    const pr = prices.get(l.product_id);
    if (!p || !p.active) fe[`lines.${i}.product_id`] = "Sản phẩm không có trong danh mục đang bán";
    else if (!pr) fe[`lines.${i}.product_id`] = "Sản phẩm chưa có giá đang hiệu lực";
    return {
      product_id: l.product_id, product_version: pr?.price_version ?? 0, product_name: p?.name ?? "", quantity: l.quantity, unit_price: pr?.price ?? "0",
      line_discount_pct: blank(l.line_discount_pct), line_discount_amount: blank(l.line_discount_amount), tax_rate: pr?.tax_state === "configured" ? pr.tax_rate : null, tax_configured: pr?.tax_state === "configured"
    };
  });
  if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Dòng hàng chưa hợp lệ", { fieldErrors: fe });
  return { inputs, units: new Map([...products.values()].map((p) => [p.id as string, (p.unit as string) ?? null])) };
}

async function insertVersion(q: Queryable, tenantId: string, v: { id: string; quote_id: string; version_no: number; currency: string; inputs: QuoteLineInput[]; units: Map<string, string | null>; order_discount_pct: string | null; order_discount_amount: string | null; valid_until: string; payment_terms: string | null; terms: string | null; discount_reason: string | null; tier: string; prepared_by: string; supersedes: string | null; now: string }) {
  const calc = calculateQuote({ currency: v.currency, lines: v.inputs, order_discount_pct: v.order_discount_pct, order_discount_amount: v.order_discount_amount });
  const hash = quoteContentHash({ currency: v.currency, lines: v.inputs, order_discount_pct: v.order_discount_pct, order_discount_amount: v.order_discount_amount, valid_until: v.valid_until, payment_terms: v.payment_terms, terms: v.terms });
  await q.query(
    `INSERT INTO quote_versions (id, tenant_id, quote_id, version_no, status, currency, order_discount_pct, order_discount_amount, subtotal, discount_total, discount_pct, net_before_tax, tax_state, tax_amount, total, valid_until, payment_terms, terms, discount_reason, approval_tier, content_hash, prepared_by, supersedes_version_id, created_at, updated_at, version)
     VALUES ($1,$2,$3,$4,'draft',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$23,1)`,
    [v.id, tenantId, v.quote_id, v.version_no, v.currency, v.order_discount_pct, v.order_discount_amount, calc.subtotal, calc.discount_total, calc.discount_pct, calc.net_before_tax, calc.tax_state, calc.tax_amount, calc.total, v.valid_until, v.payment_terms, v.terms, v.discount_reason, v.tier, hash, v.prepared_by, v.supersedes, v.now]
  );
  for (const [i, l] of calc.lines.entries()) {
    const src = v.inputs[i];
    await q.query(
      `INSERT INTO quote_lines (id, tenant_id, quote_version_id, line_no, product_id, product_version, product_name, unit, quantity, unit_price, line_discount_pct, line_discount_amount, line_subtotal, line_discount, order_discount_alloc, line_net, tax_state, tax_rate, line_tax)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
      [`ql_${v.id}_${l.line_no}`, tenantId, v.id, l.line_no, l.product_id, l.product_version, l.product_name, v.units.get(l.product_id) ?? null, l.quantity, l.unit_price, src.line_discount_pct ?? null, src.line_discount_amount ?? null, l.line_subtotal, l.line_discount, l.order_discount_alloc, l.line_net, l.tax_state, l.tax_rate, l.line_tax]
    );
  }
  return { calc, hash };
}

/** Phiên bản + quote + cơ hội cho lệnh trên phiên bản (đọc NGOÀI transaction). */
async function loadVersionForCommand(ctx: import("../../context").Ctx, versionId: string) {
  const v = (await ctx.q("SELECT * FROM quote_versions WHERE id = $1", [versionId]))[0];
  if (!v) throw new DomainError("NOT_FOUND");
  const r = await requireQuote(ctx, v.quote_id, "edit");
  const accepted = (await ctx.q("SELECT id FROM quote_versions WHERE quote_id = $1 AND status = 'accepted'", [v.quote_id]))[0];
  return { v, quote: r.quote, opportunity: r.opportunity, acceptedId: (accepted?.id as string | undefined) ?? null };
}

function publicMeta(tenantId: string, reqId: string, asOf: string | null): ResponseMeta {
  return { request_id: reqId, trace_id: `trc_${reqId.replace(/^req_?/, "")}`, mode: "demo", as_of: asOf, freshness: "fresh", completeness: "complete", definition_version: null, warnings: [], scope: { tenant_id: tenantId, member_id: null, roles: [] } };
}

export async function registerQuotes(app: FastifyInstance, deps: ServerDeps) {
  // ---------------------------------------------------------------- Danh sách /quotes
  app.get("/api/v1/quotes", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("quote.create", "quote.approve", "opportunity.read", "payment.read");
    const f = z.object({ status: z.string().max(40).optional(), q: z.string().max(100).optional(), opportunity_id: z.string().max(80).optional(), owner: z.enum(["mine", "all"]).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional(), sort: z.string().max(40).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    const vis = opportunityVisibilitySql(ctx, "o", params);
    let where = vis;
    if (f.opportunity_id) { params.push(f.opportunity_id); where += ` AND qu.opportunity_id = $${params.length}`; }
    if (f.owner === "mine") { params.push(ctx.member.id); where += ` AND qu.owner_id = $${params.length}`; }
    const rows = await ctx.q(
      `SELECT qu.id, qu.code, qu.opportunity_id, qu.customer_id, qu.currency, qu.owner_id, qu.current_version_id, qu.updated_at, o.code AS opp_code, o.name AS opp_name, o.status AS opp_status, c.display_name AS customer_name, c.search_text AS c_search,
              qv.version_no, qv.status, qv.subtotal, qv.discount_total, qv.discount_pct, qv.net_before_tax, qv.tax_state, qv.total, qv.valid_until, qv.approval_tier, qv.updated_at AS version_updated_at,
              (SELECT ar.id FROM approval_requests ar WHERE ar.object_type = 'quote_version' AND ar.object_id = qv.id AND ar.status = 'pending' LIMIT 1) AS pending_approval_id,
              (SELECT count(*)::int FROM quote_versions x WHERE x.quote_id = qu.id) AS version_count
         FROM quotes qu JOIN opportunities o ON o.id = qu.opportunity_id JOIN customers c ON c.id = qu.customer_id LEFT JOIN quote_versions qv ON qv.id = qu.current_version_id
        WHERE ${where}`,
      params
    );
    const today = ctx.today();
    let list = rows.map((r) => ({
      id: r.id as string, code: r.code as string, opportunity: { id: r.opportunity_id, code: r.opp_code, name: r.opp_name, status: r.opp_status }, customer: { id: r.customer_id, name: r.customer_name }, owner_id: r.owner_id as string,
      current: r.current_version_id ? { id: r.current_version_id, version_no: Number(r.version_no), status: r.status as string, subtotal: money(r.subtotal), discount_total: money(r.discount_total), discount_pct: money(r.discount_pct), net_before_tax: money(r.net_before_tax), tax_state: r.tax_state as string, total: money(r.total), valid_until: dateStr(r.valid_until), approval_tier: r.approval_tier as string, expired_due: r.status === "issued" && dateStr(r.valid_until)! < today } : null,
      pending_approval_id: r.pending_approval_id ?? null, version_count: Number(r.version_count), currency: r.currency as string, updated_at: iso(r.version_updated_at ?? r.updated_at), _search: `${String(r.code).toLowerCase()} ${String(r.opp_code).toLowerCase()} ${r.c_search ?? ""}`
    }));
    if (f.status) list = list.filter((x) => (f.status === "open" ? OPEN_STATES.includes(x.current?.status ?? "") : x.current?.status === f.status));
    if (f.q?.trim()) {
      const needle = fold(f.q);
      list = list.filter((x) => x._search.includes(needle) || fold(x.customer.name).includes(needle));
    }
    const sort = pickSort(f.sort, ["updated_at", "code", "net_before_tax"] as const, "updated_at");
    const sorted = sortRows(list.map((x) => ({ ...x, net_before_tax: x.current?.net_before_tax ? Number(x.current.net_before_tax) : null })), sort.key, sort.dir);
    const owners = await membersLite(ctx, sorted.map((x) => x.owner_id));
    const counts: Record<string, number> = {};
    const sums: Record<string, string> = {};
    for (const x of list) {
      const st = x.current?.status ?? "none";
      counts[st] = (counts[st] ?? 0) + 1;
      if (x.current?.net_before_tax && OPEN_STATES.concat(["issued"]).includes(st)) sums[x.currency] = D(sums[x.currency] ?? "0").plus(D(x.current.net_before_tax)).toFixed();
    }
    const { items, page } = pageOf(sorted, f.cursor, f.limit ?? 50, `quotes:${ctx.member.id}:${f.status ?? ""}:${f.q ?? ""}:${f.owner ?? ""}:${f.opportunity_id ?? ""}:${f.sort ?? ""}`);
    return sendOk(reply, { items: items.map(({ _search, net_before_tax, ...x }) => ({ ...x, owner: owners.get(x.owner_id) ?? null })), summary: { total: list.length, by_status: counts, open_net_before_tax: sums }, can_create: ctx.has("quote.create") }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }), { page });
  });

  // ---------------------------------------------------------------- Tạo báo giá
  app.post("/api/v1/quotes", async (req, reply) =>
    withIdempotency(req, reply, "POST /quotes", async () => {
      const ctx = req.ctx;
      ctx.require("quote.create");
      const body = z.strictObject({ opportunity_id: zId }).parse(req.body ?? {});
      const { row: opp } = await requireOpportunity(ctx, body.opportunity_id, "edit");
      if (opp.status !== "open") throw new DomainError("CONFLICT", "Cơ hội đã đóng; mở lại cơ hội trước khi soạn báo giá mới");
      const today = ctx.today();
      const lines = opp.product_interest ? [{ product_id: opp.product_interest as string, quantity: "1" }] : [];
      let snap: { inputs: QuoteLineInput[]; units: Map<string, string | null> } = { inputs: [], units: new Map() };
      if (lines.length) snap = await snapshotLines(ctxQ(ctx), lines, today).catch(() => ({ inputs: [], units: new Map() }));
      const policy = await activePolicy(ctxQ(ctx));
      const closeDate = dateStr(opp.expected_close_date);
      const validUntil = closeDate && closeDate > today ? closeDate : addDays(today, 14);
      const quoteId = newId("quo");
      const versionId = newId("qv");
      const out = await ctx.tx(async (q) => {
        const code = await nextCode(q, ctx.tenant.id, "Q");
        await q.query("INSERT INTO quotes (id, tenant_id, code, opportunity_id, customer_id, currency, owner_id, current_version_id, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,1)", [quoteId, ctx.tenant.id, code, opp.id, opp.customer_id, opp.currency ?? "VND", ctx.member.id, versionId, ctx.nowIso()]);
        const r = await insertVersion(q, ctx.tenant.id, { id: versionId, quote_id: quoteId, version_no: 1, currency: opp.currency ?? "VND", inputs: snap.inputs, units: snap.units, order_discount_pct: null, order_discount_amount: null, valid_until: validUntil, payment_terms: null, terms: null, discount_reason: null, tier: approvalTierFor("0", policy.tiers), prepared_by: ctx.member.id, supersedes: null, now: ctx.nowIso() });
        await ctx.audit(q, { action: "quote.create", object_type: "quote", object_id: quoteId, summary: `Tạo báo giá ${code} cho ${opp.code}`, after: { version_no: 1, net_before_tax: r.calc.net_before_tax } });
        await ctx.outbox(q, { aggregate_type: "quote", aggregate_id: quoteId, type: "QuoteCreated", payload: { quote_id: quoteId, opportunity_id: opp.id, quote_version_id: versionId } });
        return { code };
      });
      ctx.emit({ to: [ctx.member.id, opp.owner_id], type: "quote.updated", data: { id: quoteId, opportunity_id: opp.id } });
      return { status: 201, body: { data: { id: quoteId, code: out.code, version_id: versionId }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Chi tiết báo giá (M20)
  app.get("/api/v1/quotes/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const { quote, opportunity: opp, access } = await requireQuote(ctx, id, "read");
    const versions = await ctx.q("SELECT * FROM quote_versions WHERE quote_id = $1 ORDER BY version_no DESC", [id]);
    const lines = await ctx.q("SELECT * FROM quote_lines WHERE quote_version_id = ANY($1) ORDER BY line_no", [versions.map((v) => v.id)]);
    const approvals = (await ctx.q("SELECT * FROM approval_requests WHERE object_type = 'quote_version' AND quote_id = $1 ORDER BY requested_at DESC", [id])).map(approvalDto);
    const decisions = await ctx.q("SELECT id, request_id, decision, reason, entity_version, decided_by, decided_at, outcome FROM approval_decisions WHERE request_id = ANY($1) ORDER BY decided_at", [approvals.map((a) => a.id)]);
    const links = access === "edit" ? await ctx.q("SELECT id, quote_version_id, created_by, created_at, expires_at, revoked_at, view_count FROM quote_share_links WHERE quote_version_id = ANY($1) ORDER BY created_at DESC", [versions.map((v) => v.id)]) : [];
    const customer = (await ctx.q("SELECT id, code, display_name FROM customers WHERE id = $1", [quote.customer_id]))[0] ?? null;
    const stage = (await ctx.q("SELECT name FROM pipeline_stages WHERE id = $1", [opp.stage_id]))[0]?.name ?? null;
    const policy = await activePolicy(ctxQ(ctx));
    const today = ctx.today();
    const prices = access === "edit" ? await activePrices(ctxQ(ctx), null, today) : new Map();
    const catalog = access === "edit" ? (await ctx.q("SELECT id, sku, name, unit, kind FROM products WHERE active ORDER BY name")).map((p) => ({ ...p, price: prices.get(p.id) ?? null })) : [];
    const memberIds = [quote.owner_id, opp.owner_id, ...versions.flatMap((v) => [v.prepared_by, v.issued_by]), ...approvals.flatMap((a) => [a.requested_by, a.decided_by, ...a.approver_member_ids]), ...decisions.map((d) => d.decided_by), ...links.map((l) => l.created_by)];
    const members = await membersLite(ctx, memberIds);
    const accepted = versions.find((v) => v.status === "accepted");
    const current = versions.find((v) => v.id === quote.current_version_id) ?? versions[0] ?? null;
    const edit = access === "edit";
    const why = (ok: boolean, msg: string) => (ok ? null : msg);
    const currentStatus = current?.status as string | undefined;
    const actions = {
      can_edit: edit && !accepted && opp.status === "open",
      new_version_reason: !edit ? "Bạn chỉ có quyền xem báo giá này" : accepted ? "Khách đã chấp nhận phiên bản " + accepted.version_no + "; báo giá bất biến" : opp.status !== "open" ? "Cơ hội đã đóng" : null,
      submit_reason: !edit ? "Bạn chỉ có quyền xem" : why(currentStatus === "draft", "Chỉ gửi duyệt phiên bản nháp hiện hành") ?? why(Number(current?.subtotal ?? 0) > 0, "Phiên bản chưa có dòng hàng"),
      issue_reason: !edit ? "Bạn chỉ có quyền xem" : why(currentStatus === "approved", currentStatus === "pending_approval" ? "Đang chờ duyệt giảm giá" : "Chỉ phát hành phiên bản đã được duyệt") ?? why(current?.tax_state === "configured", "Chưa cấu hình thuế: chặn phát hành bản thanh toán cuối") ?? why(Boolean(current && dateStr(current.valid_until)! >= today), "Phiên bản đã quá hạn hiệu lực"),
      accept_reason: !edit ? "Bạn chỉ có quyền xem" : why(versions.some((v) => v.status === "issued"), "Chưa có phiên bản đã phát hành"),
      share_reason: !edit ? "Bạn chỉ có quyền xem" : why(versions.some((v) => v.status === "issued" || v.status === "accepted"), "Chỉ tạo link cho phiên bản đã phát hành")
    };
    const data = {
      id: quote.id, code: quote.code, currency: quote.currency, current_version_id: quote.current_version_id, version: Number(quote.version), created_at: iso(quote.created_at), updated_at: iso(quote.updated_at),
      owner: members.get(quote.owner_id) ?? null,
      customer, opportunity: { id: opp.id, code: opp.code, name: opp.name, status: opp.status, stage_name: stage, amount: money(opp.amount), expected_close_date: dateStr(opp.expected_close_date), owner: members.get(opp.owner_id) ?? null, team_id: opp.team_id },
      versions: versions.map((v) => ({ ...versionDto(v), expired_due: v.status === "issued" && dateStr(v.valid_until)! < today, lines: lines.filter((l) => l.quote_version_id === v.id).map(lineDto), approvals: approvals.filter((a) => a.object_id === v.id).map((a) => a.id) })),
      approvals: approvals.map((a) => ({ ...a, decisions: decisions.filter((d) => d.request_id === a.id).map((d) => ({ ...d, decided_at: iso(d.decided_at) })) })),
      share_links: links.map((l) => ({ id: l.id, quote_version_id: l.quote_version_id, created_by: l.created_by, created_at: iso(l.created_at), expires_at: iso(l.expires_at), revoked_at: iso(l.revoked_at), view_count: Number(l.view_count), active: !l.revoked_at && iso(l.expires_at)! > ctx.nowIso() })),
      members: Object.fromEntries(members),
      policy: { ...policy, tiers: policy.tiers.map((t) => ({ ...t, label: TIER_LABELS[t.approver] ?? t.approver })) },
      catalog,
      access,
      actions,
      today
    };
    return sendOk(reply, data, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", definition_version: policy.id }));
  });

  // ---------------------------------------------------------------- Phiên bản mới
  app.post("/api/v1/quotes/:id/versions", async (req, reply) =>
    withIdempotency(req, reply, "POST /quotes/:id/versions", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = zVersionBody.parse(req.body ?? {});
      const { quote, opportunity: opp } = await requireQuote(ctx, id, "edit");
      const versions = await ctx.q("SELECT id, version_no, status, version FROM quote_versions WHERE quote_id = $1 ORDER BY version_no", [id]);
      const accepted = versions.find((v) => v.status === "accepted");
      if (accepted) throw new DomainError("QUOTE_IMMUTABLE", `Khách đã chấp nhận phiên bản ${accepted.version_no}; báo giá giữ bất biến`);
      if (opp.status !== "open") throw new DomainError("CONFLICT", "Cơ hội đã đóng; không tạo phiên bản báo giá mới");
      if (body.expected_version !== undefined) assertVersion(quote.version, body.expected_version, "Báo giá");
      const today = ctx.today();
      if (body.valid_until < today) throw new DomainError("VALIDATION_FAILED", "Hiệu lực phải từ hôm nay trở đi", { fieldErrors: { valid_until: "Chọn ngày từ hôm nay trở đi" } });
      const q0 = ctxQ(ctx);
      const snap = await snapshotLines(q0, body.lines, today);
      const odp = blank(body.order_discount_pct);
      const oda = blank(body.order_discount_amount);
      const calc = calculateQuote({ currency: quote.currency, lines: snap.inputs, order_discount_pct: odp, order_discount_amount: oda });
      if (Object.keys(calc.errors).length) throw new DomainError("VALIDATION_FAILED", Object.values(calc.errors)[0], { fieldErrors: calc.errors });
      const policy = await activePolicy(q0);
      const tier = approvalTierFor(calc.discount_pct, policy.tiers);
      const reason = body.discount_reason?.trim() || null;
      if (tier !== "none" && (!reason || reason.length < 5)) throw new DomainError("VALIDATION_FAILED", "Giảm vượt hạn mức tự quyết cần lý do (tối thiểu 5 ký tự)", { fieldErrors: { discount_reason: "Nhập lý do giảm giá" } });
      const nextNo = Math.max(0, ...versions.map((v) => Number(v.version_no))) + 1;
      const toSupersede = versions.filter((v) => OPEN_STATES.includes(v.status));
      const newVid = newId("qv");
      const out = await ctx.tx(async (q) => {
        const upd = await q.query("UPDATE quotes SET current_version_id = $2, updated_at = $3, version = version + 1 WHERE id = $1 AND version = $4 RETURNING version", [id, newVid, ctx.nowIso(), quote.version]);
        if (!upd.rows.length) throw new DomainError("VERSION_CONFLICT", "Báo giá vừa được người khác cập nhật; tải lại trước khi tạo phiên bản");
        for (const v of toSupersede) {
          assertTransition("quote_version", v.status, "superseded");
          await q.query("UPDATE quote_versions SET status = 'superseded', updated_at = $2, version = version + 1 WHERE id = $1", [v.id, ctx.nowIso()]);
        }
        const affected = toSupersede.length ? (await q.query<{ id: string; approver_member_ids: string[] }>("SELECT id, approver_member_ids FROM approval_requests WHERE status = 'pending' AND object_type = 'quote_version' AND object_id = ANY($1)", [toSupersede.map((v) => v.id)])).rows : [];
        const invalidated = await invalidatePendingApprovals(q, { object_type: "quote_version", object_ids: toSupersede.map((v) => v.id) }, `Đã có phiên bản mới v${nextNo}: sửa giá/dòng/điều khoản cần duyệt lại`, ctx.nowIso());
        const r = await insertVersion(q, ctx.tenant.id, { id: newVid, quote_id: id, version_no: nextNo, currency: quote.currency, inputs: snap.inputs, units: snap.units, order_discount_pct: odp, order_discount_amount: oda, valid_until: body.valid_until, payment_terms: body.payment_terms, terms: body.terms?.trim() || null, discount_reason: reason, tier, prepared_by: ctx.member.id, supersedes: quote.current_version_id, now: ctx.nowIso() });
        await ctx.audit(q, { action: "quote.version_created", object_type: "quote", object_id: id, summary: `Tạo ${quote.code} / v${nextNo}; thay thế ${toSupersede.length} phiên bản chưa phát hành, ${invalidated} yêu cầu duyệt hết hiệu lực`, reason, after: { version_no: nextNo, net_before_tax: r.calc.net_before_tax, discount_pct: r.calc.discount_pct, tier } });
        await ctx.outbox(q, { aggregate_type: "quote", aggregate_id: id, aggregate_version: Number(upd.rows[0].version), type: "QuoteVersionCreated", payload: { quote_id: id, quote_version_id: newVid, version_no: nextNo, superseded: toSupersede.map((v) => v.id) } });
        const approvers = [...new Set(affected.flatMap((a) => a.approver_member_ids))];
        for (const a of affected) await notify(q, { tenant_id: ctx.tenant.id, member_ids: a.approver_member_ids, kind: "approval.invalidated", title: `Yêu cầu duyệt ${quote.code} đã hết hiệu lực`, body: `Đã có phiên bản v${nextNo}; quyết định trên bản cũ không còn tác dụng`, link: `/approvals/${a.id}`, object_type: "approval_request", object_id: a.id, actor_member_id: ctx.member.id, dedupe_key: `approval.invalidated:${a.id}`, at: ctx.nowIso() });
        return { calc: r.calc, hash: r.hash, invalidated, approvers };
      });
      ctx.emit({ to: [ctx.member.id, opp.owner_id, quote.owner_id], type: "quote.updated", data: { id } });
      if (out.approvers.length) {
        ctx.emit({ to: out.approvers, type: "approval.updated", data: { quote_id: id } });
        ctx.emit({ to: out.approvers, type: "badge.changed", data: {} });
      }
      return { status: 201, body: { data: { quote_id: id, version_id: newVid, version_no: nextNo, approval_tier: tier, approval_tier_label: TIER_LABELS[tier], totals: { subtotal: out.calc.subtotal, discount_total: out.calc.discount_total, discount_pct: out.calc.discount_pct, net_before_tax: out.calc.net_before_tax, tax_state: out.calc.tax_state, tax_amount: out.calc.tax_amount, total: out.calc.total }, content_hash: out.hash, invalidated_approvals: out.invalidated, superseded_version_ids: toSupersede.map((v) => v.id) }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Gửi duyệt
  app.post("/api/v1/quote-versions/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /quote-versions/:id/submit", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: zVersion }).parse(req.body ?? {});
      const { v, quote, opportunity: opp, acceptedId } = await loadVersionForCommand(ctx, id);
      if (acceptedId) throw new DomainError("QUOTE_IMMUTABLE");
      if (quote.current_version_id !== v.id) throw new DomainError("CONFLICT", "Phiên bản này không còn là bản hiện hành của báo giá");
      assertTransition("quote_version", v.status, "pending_approval");
      assertVersion(v.version, body.expected_version, "Phiên bản báo giá");
      const lineCount = Number((await ctx.q("SELECT count(*)::int AS n FROM quote_lines WHERE quote_version_id = $1", [id]))[0]?.n ?? 0);
      if (!lineCount) throw new DomainError("VALIDATION_FAILED", "Phiên bản chưa có dòng hàng", { fieldErrors: { lines: "Thêm ít nhất một dòng" } });
      const policy = await activePolicy(ctxQ(ctx));
      const tier = approvalTierFor(money(v.discount_pct), policy.tiers);
      if (tier !== "none" && !(v.discount_reason ?? "").trim()) throw new DomainError("VALIDATION_FAILED", "Giảm vượt hạn mức tự quyết cần lý do", { fieldErrors: { discount_reason: "Nhập lý do giảm giá" } });
      const now = ctx.nowIso();
      const summary = { list: money(v.subtotal), discount: money(v.discount_total), net_before_tax: money(v.net_before_tax), discount_pct: money(v.discount_pct), tax_state: v.tax_state, tax_amount: money(v.tax_amount), total: money(v.total), currency: v.currency, valid_until: dateStr(v.valid_until) };
      const customer = (await ctx.q("SELECT display_name FROM customers WHERE id = $1", [quote.customer_id]))[0]?.display_name ?? "";
      const title = `${quote.code} / v${v.version_no} · ${customer} · giảm ${money(v.discount_pct) ?? "0"}%`;
      const out = await ctx.tx(async (q) => {
        const status = tier === "none" ? "approved" : "pending_approval";
        const upd = await q.query(`UPDATE quote_versions SET status = $2, submitted_at = $3, ${tier === "none" ? "approved_at = $3," : ""} approval_tier = $4, updated_at = $3, version = version + 1 WHERE id = $1 AND version = $5 AND status = 'draft' RETURNING version`, [id, status, now, tier, body.expected_version]);
        if (!upd.rows.length) throw new DomainError("VERSION_CONFLICT", "Phiên bản vừa thay đổi; tải lại trước khi gửi duyệt", { currentVersion: Number(v.version) });
        await invalidatePendingApprovals(q, { object_type: "quote_version", quote_id: quote.id }, `Gửi duyệt phiên bản v${v.version_no} thay thế yêu cầu cũ`, now);
        let approvalId: string;
        let approvers: string[] = [];
        if (tier === "none") {
          approvalId = newId("apr");
          await q.query(
            `INSERT INTO approval_requests (id, tenant_id, object_type, object_id, quote_id, opportunity_id, entity_version, content_hash, tier, title, summary, reason, requested_by, requested_at, approver_member_ids, approver_role, status, decided_at, decision_reason, version)
             VALUES ($1,$2,'quote_version',$3,$4,$5,$6,$7,'none',$8,$9,$10,$11,$12,'{}',NULL,'approved',$12,$13,2)`,
            [approvalId, ctx.tenant.id, id, quote.id, opp.id, Number(v.version_no), v.content_hash, title, JSON.stringify({ ...summary, auto: true }), v.discount_reason ?? null, ctx.member.id, now, `Tự duyệt theo hạn mức${policy.id ? ` (${policy.id})` : ""}: giảm không vượt mức sales tự quyết`]
          );
          await ctx.outbox(q, { aggregate_type: "quote_version", aggregate_id: id, aggregate_version: Number(upd.rows[0].version), type: "QuoteApproved", payload: { quote_id: quote.id, quote_version_id: id, version_no: Number(v.version_no), content_hash: v.content_hash, approval_id: approvalId, tier } });
        } else {
          approvalId = await createApprovalRequest(q, actorOf(ctx), { object_type: "quote_version", object_id: id, quote_id: quote.id, opportunity_id: opp.id, entity_version: Number(v.version_no), content_hash: v.content_hash, tier, title, summary, reason: v.discount_reason, team_id: opp.team_id, due_at: new Date(ctx.now().getTime() + 86_400_000).toISOString() });
          approvers = (await q.query<{ approver_member_ids: string[] }>("SELECT approver_member_ids FROM approval_requests WHERE id = $1", [approvalId])).rows[0]?.approver_member_ids ?? [];
          await notify(q, { tenant_id: ctx.tenant.id, member_ids: approvers, kind: "approval.requested", title: `Báo giá chờ duyệt: ${title}`, body: v.discount_reason ?? null, link: `/approvals/${approvalId}`, object_type: "approval_request", object_id: approvalId, actor_member_id: ctx.member.id, priority: "high", at: now });
        }
        await ctx.audit(q, { action: "quote.submit", object_type: "quote_version", object_id: id, summary: `Gửi duyệt ${quote.code} / v${v.version_no} (${TIER_LABELS[tier]})`, reason: v.discount_reason ?? null, after: { status, tier, approval_id: approvalId } });
        return { status, approvalId, approvers };
      });
      ctx.emit({ to: [ctx.member.id, opp.owner_id, ...out.approvers], type: "quote.updated", data: { id: quote.id } });
      if (out.approvers.length) {
        ctx.emit({ to: out.approvers, type: "approval.updated", data: { id: out.approvalId } });
        ctx.emit({ to: out.approvers, type: "badge.changed", data: {} });
      }
      return { status: 200, body: { data: { version_id: id, status: out.status, approval_id: out.approvalId, tier, tier_label: TIER_LABELS[tier], approver_member_ids: out.approvers }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Phát hành
  app.post("/api/v1/quote-versions/:id/issue", async (req, reply) =>
    withIdempotency(req, reply, "POST /quote-versions/:id/issue", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: zVersion }).parse(req.body ?? {});
      const { v, quote, opportunity: opp, acceptedId } = await loadVersionForCommand(ctx, id);
      if (acceptedId) throw new DomainError("QUOTE_IMMUTABLE");
      if (v.status !== "approved") throw new DomainError("QUOTE_NOT_ISSUABLE", v.status === "pending_approval" ? "Phiên bản đang chờ duyệt giảm giá" : v.status === "issued" ? "Phiên bản đã phát hành" : "Chỉ phát hành phiên bản đã được duyệt", { context: { status: v.status } });
      if (v.tax_state !== "configured") throw new DomainError("TAX_NOT_CONFIGURED", "Chưa cấu hình thuế cho sản phẩm trong báo giá; không phát hành bản thanh toán cuối", { context: { quote_version_id: id } });
      if (quote.current_version_id !== v.id) throw new DomainError("QUOTE_NOT_ISSUABLE", "Phiên bản không còn là bản hiện hành");
      if (dateStr(v.valid_until)! < ctx.today()) throw new DomainError("QUOTE_NOT_ISSUABLE", "Phiên bản đã quá hạn hiệu lực; tạo phiên bản mới");
      if (v.approval_tier !== "none") {
        const ok = (await ctx.q("SELECT 1 FROM approval_requests WHERE object_type = 'quote_version' AND object_id = $1 AND status = 'approved' AND content_hash = $2", [id, v.content_hash])).length;
        if (!ok) throw new DomainError("QUOTE_NOT_ISSUABLE", "Không tìm thấy quyết định duyệt khớp nội dung phiên bản");
      }
      assertVersion(v.version, body.expected_version, "Phiên bản báo giá");
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const upd = await q.query("UPDATE quote_versions SET status = 'issued', issued_at = $2, issued_by = $3, updated_at = $2, version = version + 1 WHERE id = $1 AND version = $4 AND status = 'approved' RETURNING version", [id, now, ctx.member.id, body.expected_version]);
        if (!upd.rows.length) throw new DomainError("VERSION_CONFLICT", "Phiên bản vừa thay đổi; tải lại", { currentVersion: Number(v.version) });
        const old = await q.query<{ id: string }>("UPDATE quote_versions SET status = 'superseded', updated_at = $3, version = version + 1 WHERE quote_id = $1 AND id <> $2 AND status IN ('issued','expired') RETURNING id", [quote.id, id, now]);
        await q.query("UPDATE quotes SET updated_at = $2, version = version + 1 WHERE id = $1", [quote.id, now]);
        await ctx.outbox(q, { aggregate_type: "quote_version", aggregate_id: id, aggregate_version: Number(upd.rows[0].version), type: "QuoteIssued", payload: { quote_id: quote.id, quote_version_id: id, version_no: Number(v.version_no), content_hash: v.content_hash, superseded: old.rows.map((r) => r.id) } });
        await ctx.audit(q, { action: "quote.issue", object_type: "quote_version", object_id: id, summary: `Phát hành ${quote.code} / v${v.version_no}${old.rows.length ? `; thay thế ${old.rows.length} bản đã phát hành trước` : ""}`, after: { net_before_tax: money(v.net_before_tax), total: money(v.total) } });
        return { superseded: old.rows.map((r) => r.id) };
      });
      ctx.emit({ to: [ctx.member.id, opp.owner_id], type: "quote.updated", data: { id: quote.id } });
      return { status: 200, body: { data: { version_id: id, status: "issued", issued_at: now, superseded_version_ids: out.superseded }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Khách chấp nhận
  app.post("/api/v1/quote-versions/:id/accept", async (req, reply) =>
    withIdempotency(req, reply, "POST /quote-versions/:id/accept", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ evidence_note: zReason, evidence_kind: z.enum(["customer_email", "signed_document", "customer_portal", "verbal_confirmed"]).default("customer_email"), expected_version: zVersion }).parse(req.body ?? {});
      const { v, quote, opportunity: opp, acceptedId } = await loadVersionForCommand(ctx, id);
      if (acceptedId) throw new DomainError("QUOTE_IMMUTABLE", "Khách đã chấp nhận một phiên bản của báo giá này; giữ bất biến");
      if (v.status !== "issued") throw new DomainError("CONFLICT", "Chỉ ghi nhận khách chấp nhận cho phiên bản đã phát hành", { context: { status: v.status } });
      if (dateStr(v.valid_until)! < ctx.today()) throw new DomainError("CONFLICT", "Phiên bản đã quá hạn hiệu lực; phát hành phiên bản mới");
      assertVersion(v.version, body.expected_version, "Phiên bản báo giá");
      const now = ctx.nowIso();
      const evidence = { kind: body.evidence_kind, note: body.evidence_note, recorded_by: ctx.member.id, recorded_at: now };
      await ctx.tx(async (q) => {
        const upd = await q.query("UPDATE quote_versions SET status = 'accepted', accepted_at = $2, acceptance_evidence = $3, updated_at = $2, version = version + 1 WHERE id = $1 AND version = $4 AND status = 'issued' RETURNING version", [id, now, JSON.stringify(evidence), body.expected_version]);
        if (!upd.rows.length) throw new DomainError("VERSION_CONFLICT", "Phiên bản vừa thay đổi; tải lại", { currentVersion: Number(v.version) });
        // Bản nháp/chờ duyệt mới hơn không còn ý nghĩa khi khách đã chấp nhận bản đã phát hành
        const moot = await q.query<{ id: string }>("UPDATE quote_versions SET status = 'cancelled', cancelled_reason = 'Khách đã chấp nhận phiên bản đã phát hành', updated_at = $3, version = version + 1 WHERE quote_id = $1 AND id <> $2 AND status IN ('draft','pending_approval','approved','rejected','changes_requested') RETURNING id", [quote.id, id, now]);
        if (moot.rows.length) await invalidatePendingApprovals(q, { object_type: "quote_version", object_ids: moot.rows.map((r) => r.id) }, "Khách đã chấp nhận phiên bản đã phát hành", now);
        await q.query("UPDATE quotes SET current_version_id = $2, updated_at = $3, version = version + 1 WHERE id = $1", [quote.id, id, now]);
        await ctx.outbox(q, { aggregate_type: "quote_version", aggregate_id: id, aggregate_version: Number(upd.rows[0].version), type: "QuoteAccepted", payload: { quote_id: quote.id, quote_version_id: id, opportunity_id: opp.id, version_no: Number(v.version_no) } });
        await ctx.audit(q, { action: "quote.accept", object_type: "quote_version", object_id: id, summary: `Ghi nhận khách chấp nhận ${quote.code} / v${v.version_no}`, reason: body.evidence_note, after: evidence });
      });
      ctx.emit({ to: [ctx.member.id, opp.owner_id], type: "quote.updated", data: { id: quote.id } });
      ctx.emit({ to: [opp.owner_id], type: "opportunity.updated", data: { id: opp.id } });
      return { status: 200, body: { data: { version_id: id, status: "accepted", accepted_at: now }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Huỷ phiên bản
  app.post("/api/v1/quote-versions/:id/cancel", async (req, reply) =>
    withIdempotency(req, reply, "POST /quote-versions/:id/cancel", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason, expected_version: zVersion }).parse(req.body ?? {});
      const { v, quote } = await loadVersionForCommand(ctx, id);
      if (v.status === "accepted") throw new DomainError("QUOTE_IMMUTABLE");
      assertTransition("quote_version", v.status, "cancelled");
      assertVersion(v.version, body.expected_version, "Phiên bản báo giá");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        const upd = await q.query("UPDATE quote_versions SET status = 'cancelled', cancelled_reason = $2, updated_at = $3, version = version + 1 WHERE id = $1 AND version = $4 RETURNING id", [id, body.reason, now, body.expected_version]);
        if (!upd.rows.length) throw new DomainError("VERSION_CONFLICT", "Phiên bản vừa thay đổi; tải lại");
        await invalidatePendingApprovals(q, { object_type: "quote_version", object_ids: [id] }, `Phiên bản đã huỷ: ${body.reason}`, now);
        await ctx.audit(q, { action: "quote.cancel", object_type: "quote_version", object_id: id, summary: `Huỷ ${quote.code} / v${v.version_no}`, reason: body.reason });
      });
      ctx.emit({ to: [ctx.member.id], type: "quote.updated", data: { id: quote.id } });
      return { status: 200, body: { data: { version_id: id, status: "cancelled" }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Link xem cho khách
  /**
   * Không lưu token ở bất kỳ đâu (kể cả bộ nhớ chống lặp Idempotency-Key): chỉ trả một lần trong response, CSDL lưu sha256.
   * Bấm lặp tạo link khác (vô hại: link cũ tự hết hạn hoặc thu hồi được).
   */
  app.post("/api/v1/quote-versions/:id/share-links", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const body = z.strictObject({ expires_in_hours: z.number().int().min(1).max(720).default(72) }).parse(req.body ?? {});
    const v = (await ctx.q("SELECT id, quote_id, status, version_no FROM quote_versions WHERE id = $1", [id]))[0];
    if (!v) throw new DomainError("NOT_FOUND");
    const { quote } = await requireQuote(ctx, v.quote_id, "edit");
    if (v.status !== "issued" && v.status !== "accepted") throw new DomainError("QUOTE_NOT_ISSUABLE", "Chỉ tạo link xem cho phiên bản đã phát hành");
    const token = `${ctx.tenant.id}.${randomBytes(32).toString("base64url")}`;
    const linkId = newId("qsl");
    const expires = new Date(ctx.now().getTime() + body.expires_in_hours * 3_600_000).toISOString();
    await ctx.tx(async (q) => {
      await q.query("INSERT INTO quote_share_links (id, tenant_id, quote_version_id, token_hash, created_by, created_at, expires_at, view_count) VALUES ($1,$2,$3,$4,$5,$6,$7,0)", [linkId, ctx.tenant.id, id, sha256(token), ctx.member.id, ctx.nowIso(), expires]);
      await ctx.audit(q, { action: "quote.share_link_created", object_type: "quote_version", object_id: id, summary: `Tạo link xem ${quote.code} / v${v.version_no}, hết hạn sau ${body.expires_in_hours} giờ` });
    });
    return sendOk(reply, { id: linkId, token, url: `/q/${token}`, api_url: `/api/v1/public/quotes/${token}`, expires_at: expires, note: "Link chỉ hiển thị một lần; hệ thống chỉ lưu mã băm" }, ctx.meta(), { status: 201 });
  });

  app.post("/api/v1/quote-share-links/:id/revoke", async (req, reply) =>
    withIdempotency(req, reply, "POST /quote-share-links/:id/revoke", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      z.strictObject({ reason: z.string().max(500).optional() }).parse(req.body ?? {});
      const l = (await ctx.q("SELECT l.id, l.revoked_at, v.quote_id FROM quote_share_links l JOIN quote_versions v ON v.id = l.quote_version_id WHERE l.id = $1", [id]))[0];
      if (!l) throw new DomainError("NOT_FOUND");
      await requireQuote(ctx, l.quote_id, "edit");
      await ctx.tx(async (q) => {
        await q.query("UPDATE quote_share_links SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL", [id, ctx.nowIso()]);
        await ctx.audit(q, { action: "quote.share_link_revoked", object_type: "quote_share_link", object_id: id, summary: "Thu hồi link xem báo giá" });
      });
      return { status: 200, body: { data: { id, revoked: true }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Link công khai: token ngẫu nhiên có hạn; chỉ nội dung tối thiểu của phiên bản đã phát hành (không id nội bộ, không người phụ trách). */
  app.get("/api/v1/public/quotes/:token", async (req, reply) => {
    const { token } = req.params as { token: string };
    const m = /^([a-z0-9_]{2,40})\.([A-Za-z0-9_-]{30,80})$/.exec(token);
    const notFound = () => reply.status(404).type("application/problem+json").send({ type: "https://taki-crm.local/problems/not_found", title: "Không tìm thấy", status: 404, code: "NOT_FOUND", detail: "Link không tồn tại, đã hết hạn hoặc đã bị thu hồi", message: "Link không tồn tại, đã hết hạn hoặc đã bị thu hồi", request_id: String(req.id), retryable: false });
    if (!m) return notFound();
    const tenantId = m[1];
    const tenant = (await deps.db.system.query<{ id: string }>("SELECT id FROM tenants WHERE id = $1 AND status = 'active'", [tenantId])).rows[0];
    if (!tenant) return notFound();
    const now = deps.clock.nowIso();
    const link = (await deps.db.tq(tenantId, "SELECT l.id, l.quote_version_id, l.expires_at, l.revoked_at FROM quote_share_links l WHERE l.token_hash = $1", [sha256(token)]))[0];
    if (!link || link.revoked_at || iso(link.expires_at)! <= now) return notFound();
    const v = (await deps.db.tq(tenantId, "SELECT v.*, q.code, c.display_name AS customer_name FROM quote_versions v JOIN quotes q ON q.id = v.quote_id JOIN customers c ON c.id = q.customer_id WHERE v.id = $1", [link.quote_version_id]))[0];
    if (!v || (v.status !== "issued" && v.status !== "accepted")) return notFound();
    const lines = await deps.db.tq(tenantId, "SELECT product_name, unit, quantity, unit_price, line_subtotal, line_discount, order_discount_alloc, line_net, tax_rate, line_tax FROM quote_lines WHERE quote_version_id = $1 ORDER BY line_no", [v.id]);
    await deps.db.tenantTx(tenantId, (q) => q.query("UPDATE quote_share_links SET view_count = view_count + 1 WHERE id = $1", [link.id]));
    const data = {
      quote_code: v.code, version_no: Number(v.version_no), status: v.status, status_label: v.status === "accepted" ? "Khách đã chấp nhận" : "Đã phát hành", customer_name: v.customer_name, currency: v.currency,
      lines: lines.map((l) => ({ product_name: l.product_name, unit: l.unit, quantity: money(l.quantity), unit_price: money(l.unit_price), line_subtotal: money(l.line_subtotal), line_discount: money(l.line_discount), order_discount_alloc: money(l.order_discount_alloc), line_net: money(l.line_net), tax_rate: money(l.tax_rate), line_tax: money(l.line_tax) })),
      subtotal: money(v.subtotal), discount_total: money(v.discount_total), net_before_tax: money(v.net_before_tax), tax_state: v.tax_state, tax_amount: money(v.tax_amount), total: money(v.total),
      valid_until: dateStr(v.valid_until), payment_terms: v.payment_terms ?? null, terms: v.terms ?? null, issued_at: iso(v.issued_at), link_expires_at: iso(link.expires_at), note: "Báo giá mô phỏng (dữ liệu demo)"
    };
    return reply.status(200).send({ data, meta: publicMeta(tenantId, String(req.id), iso(v.issued_at)) });
  });
}

/** Việc định kỳ: hết hạn phiên bản đã phát hành quá hiệu lực; bật phiên bản giá đã duyệt khi đến ngày hiệu lực. */
registerSchedulerTick(async (deps) => {
  const tenants = (await deps.db.system.query<{ id: string; timezone: string }>("SELECT id, timezone FROM tenants WHERE status = 'active'")).rows;
  for (const t of tenants) {
    const now = deps.clock.nowIso();
    const today = localParts(deps.clock.now(), t.timezone || "Asia/Ho_Chi_Minh").date;
    await deps.db.tenantTx(t.id, async (q) => {
      const ex = await q.query<{ id: string; quote_id: string }>("UPDATE quote_versions SET status = 'expired', updated_at = $2, version = version + 1 WHERE status = 'issued' AND valid_until < $1 RETURNING id, quote_id", [today, now]);
      for (const r of ex.rows) await writeOutbox(q, { tenant_id: t.id, aggregate_type: "quote_version", aggregate_id: r.id, type: "QuoteExpired", payload: { quote_id: r.quote_id, quote_version_id: r.id }, correlation_id: `trc_tick_${now}`, actor_ref: "system:scheduler", at: now });
      const due = (await q.query<{ id: string; product_id: string; effective_from: string }>("SELECT id, product_id, effective_from::text AS effective_from FROM product_prices WHERE status = 'scheduled' AND effective_from <= $1 ORDER BY price_version", [today])).rows;
      for (const p of due) {
        await q.query("UPDATE product_prices SET status = 'retired', effective_to = $2 WHERE product_id = $1 AND status = 'active'", [p.product_id, p.effective_from]);
        await q.query("UPDATE product_prices SET status = 'active' WHERE id = $1", [p.id]);
      }
    });
  }
});

export { OPEN_STATES };
