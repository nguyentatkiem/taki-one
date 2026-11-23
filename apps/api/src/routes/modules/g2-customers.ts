/**
 * G2 · Khách hàng: danh sách (M09 danh sách), tạo thủ công (gợi ý trùng theo liên hệ đã xác minh), hồ sơ 360 (M09/M35),
 * dòng thời gian gộp nhiều nguồn (lọc quyền TỪNG mục), sửa hồ sơ có expected_version, gợi ý trùng và hợp nhất có kiểm soát.
 * Ngoài phạm vi → 404 (không lộ tồn tại). Đếm/tổng chỉ trên bản ghi đã lọc quyền.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { D, dstr, fold, newId, normalizeEmail, normalizePhone, snippet, detectPromptInjection } from "@taki/domain";
import { iso, money, pageOf, pickSort, sendOk, sortRows, dateStr } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { actorOf, assertVersion, lite, membersLite } from "../../lib/common";
import { activityVisibilitySql, canSeeContactDetails, customerAccess, customerVisibilitySql, leadVisibilitySql, maskContactFields, opportunityVisibilitySql, requireCustomer, threadVisibilitySql } from "../../lib/access";
import { contactability, nextCode } from "../../lib/crm";
import { notify } from "../../lib/notify";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";
import {
  CUSTOMER_CONTACTS_SQL, KIND_LABELS, LIFECYCLE_LABELS, ROLE_LABELS, activeRelation, assertAssignableOwner, contactSearchText, findContactDuplicates, normalizeContactInput, qOf, readableCustomerIds, recordDuplicate, refreshCustomerSearch, requireContact
} from "./g2-shared";

const zRole = z.enum(["decision_maker", "influencer", "champion", "accountant", "technical", "user", "other"]);
const CONTACT_MATRIX: { channel: string; purpose: string; label: string }[] = [
  { channel: "phone", purpose: "care", label: "Gọi chăm sóc" },
  { channel: "email", purpose: "care", label: "Email chăm sóc" },
  { channel: "email", purpose: "marketing", label: "Email tiếp thị" },
  { channel: "zalo", purpose: "care", label: "Zalo chăm sóc" }
];

function p(params: unknown[], v: unknown): string {
  params.push(v);
  return `$${params.length}`;
}

/** Điều kiện tìm kiếm khách hàng: tên có/không dấu, mã, email, điện thoại chuẩn hoá (qua liên hệ của khách). */
export function customerSearchSql(alias: string, q: string, params: unknown[]): string {
  const words = fold(q).split(" ").filter(Boolean).slice(0, 8);
  const parts: string[] = [];
  if (words.length) parts.push(`(${words.map((w) => `${alias}.search_text LIKE ${p(params, `%${w}%`)}`).join(" AND ")})`);
  parts.push(`upper(${alias}.code) = ${p(params, q.trim().toUpperCase())}`);
  const ph = normalizePhone(q);
  const em = normalizeEmail(q);
  const conds: string[] = [];
  if (ph.ok && ph.e164) conds.push(`ctq.phone_norm = ${p(params, ph.e164)}`);
  if (em.ok && em.normalized) conds.push(`lower(ctq.email_norm) = lower(${p(params, em.normalized)})`);
  if (conds.length) parts.push(`EXISTS (SELECT 1 FROM contacts ctq WHERE ctq.merged_into_id IS NULL AND (${conds.join(" OR ")}) AND (ctq.customer_id = ${alias}.id OR EXISTS (SELECT 1 FROM account_contacts acq JOIN accounts aq ON aq.id = acq.account_id WHERE acq.contact_id = ctq.id AND aq.customer_id = ${alias}.id)))`);
  return `(${parts.join(" OR ")})`;
}

/** Thông tin tóm tắt của khách cho danh sách/tìm kiếm (đã lọc quyền trước khi gọi). */
async function enrichCustomers(ctx: Ctx, rows: Record<string, any>[]) {
  const ids = rows.map((r) => r.id);
  if (!ids.length) return [];
  const oParams: unknown[] = [ids];
  const oVis = opportunityVisibilitySql(ctx, "o", oParams);
  const sums = await ctx.q<{ customer_id: string; currency: string; n: number; amount: string | null }>(`SELECT o.customer_id, o.currency, count(*)::int AS n, sum(o.amount)::text AS amount FROM opportunities o WHERE o.customer_id = ANY($1) AND o.status = 'open' AND ${oVis} GROUP BY o.customer_id, o.currency`, oParams);
  const nParams: unknown[] = [ids];
  const nVis = opportunityVisibilitySql(ctx, "o", nParams);
  const next = await ctx.q<{ customer_id: string; id: string; code: string; next_action: string | null; next_action_due_at: Date | null }>(`SELECT DISTINCT ON (o.customer_id) o.customer_id, o.id, o.code, o.next_action, o.next_action_due_at FROM opportunities o WHERE o.customer_id = ANY($1) AND o.status = 'open' AND ${nVis} ORDER BY o.customer_id, o.next_action_due_at ASC NULLS LAST`, nParams);
  const personContactIds = rows.filter((r) => r.kind === "person" && r.contact_id).map((r) => r.contact_id);
  const accIds = rows.filter((r) => r.account_id).map((r) => r.account_id);
  const pc = personContactIds.length ? await ctx.q("SELECT id, display_name, email, phone, phone_norm, title, verified_at FROM contacts WHERE id = ANY($1)", [personContactIds]) : [];
  const oc = accIds.length ? await ctx.q("SELECT DISTINCT ON (ac.account_id) ac.account_id, ct.id, ct.display_name, ct.email, ct.phone, ct.phone_norm, ct.title, ct.verified_at FROM account_contacts ac JOIN contacts ct ON ct.id = ac.contact_id WHERE ac.account_id = ANY($1) AND ct.merged_into_id IS NULL ORDER BY ac.account_id, ac.is_primary DESC, ac.created_at", [accIds]) : [];
  const members = await membersLite(ctx, rows.map((r) => r.owner_id));
  return rows.map((r) => {
    const s = sums.filter((x) => x.customer_id === r.id);
    const nx = next.find((x) => x.customer_id === r.id);
    const contact = r.kind === "person" ? pc.find((x) => x.id === r.contact_id) : oc.find((x) => x.account_id === r.account_id);
    const c = contact ? maskContactFields(ctx, { id: contact.id, display_name: contact.display_name, title: contact.title ?? null, email: contact.email ?? null, phone: contact.phone_norm ?? contact.phone ?? null, verified: Boolean(contact.verified_at) }) : null;
    return {
      id: r.id, code: r.code, kind: r.kind, kind_label: KIND_LABELS[r.kind], display_name: r.display_name, region: r.region, lifecycle: r.lifecycle, lifecycle_label: LIFECYCLE_LABELS[r.lifecycle] ?? r.lifecycle,
      segment: r.segment, tags: r.tags ?? [], owner: lite(members, r.owner_id), team_id: r.team_id, primary_contact: c,
      open_opportunities: s.reduce((a, x) => a + x.n, 0), open_amounts: s.map((x) => ({ currency: x.currency, amount: money(x.amount) })),
      open_amount_vnd: money(s.find((x) => x.currency === "VND")?.amount ?? null),
      next_action: nx ? { opportunity_id: nx.id, code: nx.code, text: nx.next_action, due_at: iso(nx.next_action_due_at) } : null,
      next_due: nx ? iso(nx.next_action_due_at) : null,
      is_test: r.is_test, created_at: iso(r.created_at), updated_at: iso(r.updated_at), version: r.version, link: `/customers/${r.id}`
    };
  });
}

export async function segmentVisibleToMe(ctx: Ctx, segmentId: string) {
  const s = (await ctx.q("SELECT * FROM customer_segments WHERE id = $1 AND (owner_id = $2 OR visibility = 'tenant' OR (visibility = 'team' AND team_id = ANY($3)))", [segmentId, ctx.member.id, ctx.teamIds]))[0];
  if (!s) throw new DomainError("NOT_FOUND");
  return s;
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  // ---------------------------------------------------------------- Danh sách khách hàng
  app.get("/api/v1/customers", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("customer.read");
    const f = z.object({
      q: z.string().max(120).optional(), kind: z.enum(["person", "organization"]).optional(), lifecycle: z.enum(["prospect", "customer", "former"]).optional(),
      owner: z.string().max(80).optional(), team: z.string().max(80).optional(), segment_id: z.string().max(80).optional(), region: z.string().max(80).optional(),
      open: z.enum(["0", "1"]).optional(), include_test: z.enum(["0", "1"]).optional(), sort: z.string().max(40).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional()
    }).parse(req.query ?? {});
    const params: unknown[] = [];
    const where = ["c.merged_into_id IS NULL", customerVisibilitySql(ctx, "c", params)];
    if (f.include_test !== "1") where.push("c.is_test = false");
    if (f.kind) where.push(`c.kind = ${p(params, f.kind)}`);
    if (f.lifecycle) where.push(`c.lifecycle = ${p(params, f.lifecycle)}`);
    if (f.owner) where.push(`c.owner_id = ${p(params, f.owner === "me" ? ctx.member.id : f.owner)}`);
    if (f.team) where.push(`c.team_id = ${p(params, f.team)}`);
    if (f.region) where.push(`c.region = ${p(params, f.region)}`);
    if (f.q?.trim()) where.push(customerSearchSql("c", f.q, params));
    if (f.segment_id) {
      await segmentVisibleToMe(ctx, f.segment_id);
      where.push(`EXISTS (SELECT 1 FROM segment_members sm WHERE sm.segment_id = ${p(params, f.segment_id)} AND sm.customer_id = c.id)`);
    }
    const rows = await ctx.q(`SELECT c.* FROM customers c WHERE ${where.join(" AND ")} ORDER BY c.created_at DESC`, params);
    let list = await enrichCustomers(ctx, rows);
    if (f.open === "1") list = list.filter((r) => r.open_opportunities > 0);
    const s = pickSort(f.sort, ["display_name", "code", "created_at", "updated_at", "next_due", "open_amount"] as const, "updated_at", "desc");
    const sortable = list.map((r) => ({ ...r, open_amount: r.open_amount_vnd === null ? null : Number(r.open_amount_vnd) }));
    const sorted = sortRows(sortable, s.key, s.dir);
    const scopeKey = `customers:${ctx.member.id}:${fold(JSON.stringify({ ...f, cursor: undefined, limit: undefined }))}`;
    const pg = pageOf(sorted, f.cursor, f.limit ?? 50, scopeKey);
    const byLifecycle: Record<string, number> = {};
    for (const r of list) byLifecycle[r.lifecycle] = (byLifecycle[r.lifecycle] ?? 0) + 1;
    const openVnd = list.reduce((a, r) => (r.open_amount_vnd ? a.plus(D(r.open_amount_vnd)) : a), D(0));
    const summary = { total: list.length, by_lifecycle: byLifecycle, persons: list.filter((r) => r.kind === "person").length, organizations: list.filter((r) => r.kind === "organization").length, with_open_opportunity: list.filter((r) => r.open_opportunities > 0).length, open_amount_vnd: list.some((r) => r.open_amount_vnd) ? dstr(openVnd) : null };
    return sendOk(reply, { items: pg.items, summary, sort: `${s.dir === "desc" ? "-" : ""}${s.key}`, can: { create: ctx.has("customer.edit"), export: ctx.has("data.export"), merge: ctx.has("customer.merge"), segments: ctx.has("segment.manage") } }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", definition_version: "customers-list-v1", warnings: canSeeContactDetails(ctx) ? [] : ["Thông tin liên hệ đã được che theo quyền của bạn"] }), { page: pg.page });
  });

  // ---------------------------------------------------------------- Tạo khách hàng thủ công
  app.post("/api/v1/customers", async (req, reply) =>
    withIdempotency(req, reply, "POST /customers", async () => {
      const ctx = req.ctx;
      ctx.require("customer.edit");
      const body = z.strictObject({
        kind: z.enum(["person", "organization"]),
        display_name: z.string().trim().min(2).max(200),
        region: z.string().trim().max(80).nullable().optional(),
        tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
        owner_id: z.string().max(80).optional(),
        contact: z.strictObject({ display_name: z.string().trim().min(2).max(120).optional(), email: z.string().max(200).nullable().optional(), phone: z.string().max(40).nullable().optional(), title: z.string().max(120).nullable().optional(), role: zRole.optional() }).optional(),
        link_contact_id: z.string().max(80).optional(),
        account: z.strictObject({ legal_name: z.string().trim().min(2).max(200).optional(), short_name: z.string().trim().max(120).nullable().optional(), tax_code: z.string().trim().max(20).nullable().optional(), industry: z.string().trim().max(120).nullable().optional(), size_band: z.string().trim().max(40).nullable().optional(), website: z.string().trim().max(200).nullable().optional(), address: z.string().trim().max(300).nullable().optional() }).optional(),
        confirm_duplicates: z.boolean().optional()
      }).parse(req.body ?? {});
      const ownerId = body.owner_id ?? ctx.member.id;
      const owner = await assertAssignableOwner(ctx, ownerId);
      if (body.kind === "person" && body.link_contact_id) throw new DomainError("VALIDATION_FAILED", "Khách cá nhân cần người liên hệ riêng; liên kết người đã có chỉ dùng cho doanh nghiệp", { fieldErrors: { link_contact_id: "Không áp dụng cho khách cá nhân" } });
      let linked: Record<string, any> | null = null;
      if (body.link_contact_id) linked = (await requireContact(ctx, body.link_contact_id, "read")).row;
      if (!linked && body.kind === "organization" && !body.contact?.display_name?.trim()) throw new DomainError("VALIDATION_FAILED", "Doanh nghiệp cần tên người liên hệ (không dùng tên công ty làm tên người)", { fieldErrors: { "contact.display_name": "Nhập họ tên người liên hệ" } });
      const contact = linked ? null : normalizeContactInput({ display_name: body.contact?.display_name ?? body.display_name, email: body.contact?.email, phone: body.contact?.phone, title: body.contact?.title });
      // Gợi ý trùng: liên hệ cùng điện thoại/email + doanh nghiệp cùng mã số thuế (cùng doanh nghiệp, RLS chặn chéo)
      const hits = contact ? await findContactDuplicates(ctx, contact) : [];
      const taxHits = body.account?.tax_code ? await ctx.q<{ id: string; customer_id: string | null }>("SELECT id, customer_id FROM accounts WHERE tax_code = $1", [body.account.tax_code]) : [];
      const readable = await readableCustomerIds(ctx, [...hits.flatMap((h) => h.customer_ids), ...taxHits.map((t) => t.customer_id)]);
      const visibleHits = hits.filter((h) => h.customer_ids.some((id) => readable.has(id)));
      const visibleTax = taxHits.filter((t) => t.customer_id && readable.has(t.customer_id));
      if ((visibleHits.length || visibleTax.length) && !body.confirm_duplicates) {
        const custRows = await ctx.q<{ id: string; code: string; display_name: string }>("SELECT id, code, display_name FROM customers WHERE id = ANY($1)", [[...readable]]);
        const candidates = [
          ...visibleHits.flatMap((h) => h.customer_ids.filter((id) => readable.has(id)).map((id) => ({ customer_id: id, code: custRows.find((c) => c.id === id)?.code, display_name: custRows.find((c) => c.id === id)?.display_name, contact_id: h.contact_id, contact_name: h.contact_name, match_on: h.match_on, shared_contact: h.phone_shared || (h.match_on === "phone" && !h.same_name), link: `/customers/${id}` }))),
          ...visibleTax.map((t) => ({ customer_id: t.customer_id, code: custRows.find((c) => c.id === t.customer_id)?.code, display_name: custRows.find((c) => c.id === t.customer_id)?.display_name, contact_id: null, contact_name: null, match_on: "tax_code", shared_contact: false, link: `/customers/${t.customer_id}` }))
        ];
        throw new DomainError("DUPLICATE_SUSPECTED", "Có hồ sơ có thể trùng trong phạm vi của bạn. Xem gợi ý; điện thoại dùng chung không đủ để coi là cùng một người.", { context: { candidates } });
      }
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const id = newId("cus");
        const code = await nextCode(q, ctx.tenant.id, "KH");
        let accountId: string | null = null;
        if (body.kind === "organization") {
          accountId = newId("acc");
          const a = body.account ?? {};
          const legal = a.legal_name ?? body.display_name;
          await q.query(
            `INSERT INTO accounts (id, tenant_id, customer_id, legal_name, short_name, tax_code, industry, size_band, website, address, parent_account_id, search_text, created_by, created_at, updated_at, version) VALUES ($1,$2,NULL,$3,$4,$5,$6,$7,$8,$9,NULL,$10,$11,$12,$12,1)`,
            [accountId, ctx.tenant.id, legal, a.short_name ?? body.display_name, a.tax_code ?? null, a.industry ?? null, a.size_band ?? null, a.website ?? null, a.address ?? null, fold(`${legal} ${a.short_name ?? ""} ${a.tax_code ?? ""}`), ctx.member.id, now]
          );
        }
        let contactId: string | null = linked?.id ?? null;
        if (contact) {
          contactId = newId("con");
          await q.query(
            `INSERT INTO contacts (id, tenant_id, customer_id, display_name, email, email_norm, phone, phone_norm, phone_raw, phone_shared, verified_at, title, city, search_text, merged_into_id, created_by, created_at, updated_at, version)
             VALUES ($1,$2,NULL,$3,$4,$5,$6,$7,$8,false,NULL,$9,$10,$11,NULL,$12,$13,$13,1)`,
            [contactId, ctx.tenant.id, contact.display_name, contact.email, contact.email_norm, contact.phone, contact.phone_norm, contact.phone_raw, contact.title, body.region ?? null, contactSearchText(contact), ctx.member.id, now]
          );
        }
        await q.query(
          `INSERT INTO customers (id, tenant_id, code, kind, display_name, contact_id, account_id, owner_id, team_id, lifecycle, segment, region, tags, source_lead_id, merged_into_id, is_test, search_text, created_by, created_at, updated_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'prospect',$10,$11,$12,NULL,NULL,false,'',$13,$14,$14,1)`,
          [id, ctx.tenant.id, code, body.kind, body.display_name, body.kind === "person" ? contactId : null, accountId, ownerId, owner.team_id, body.kind === "organization" ? "B2B" : "B2C", body.region ?? null, body.tags ?? [], ctx.member.id, now]
        );
        if (accountId) await q.query("UPDATE accounts SET customer_id = $2 WHERE id = $1", [accountId, id]);
        if (body.kind === "person" && contactId) await q.query("UPDATE contacts SET customer_id = $2 WHERE id = $1", [contactId, id]);
        if (accountId && contactId) {
          await q.query("INSERT INTO account_contacts (id, tenant_id, account_id, contact_id, role, is_primary, valid_from, valid_to, note, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,true,$6,NULL,NULL,$7,$8,1)", [newId("ac"), ctx.tenant.id, accountId, contactId, body.contact?.role ?? "decision_maker", ctx.today(), ctx.member.id, now]);
        }
        // Ghi ứng viên trùng (kể cả hồ sơ ngoài phạm vi của người tạo) để người có quyền hợp nhất xem xét; KHÔNG tự hợp nhất
        if (contactId && contact) for (const h of hits) await recordDuplicate(q, ctx.tenant.id, { object_type: "contact", a_id: h.contact_id, b_id: contactId, match_on: h.match_on, shared: h.phone_shared, same_name: h.same_name, at: now, note: h.match_on === "phone" ? "Trùng số điện thoại khi tạo khách thủ công: chỉ gợi ý" : "Trùng email khi tạo khách thủ công: chỉ gợi ý" });
        await refreshCustomerSearch(q, id);
        await ctx.audit(q, { action: "customer.create", object_type: "customer", object_id: id, summary: `Tạo khách hàng ${code} ${body.display_name}`, after: { kind: body.kind, owner_id: ownerId, duplicates_suggested: visibleHits.length + visibleTax.length, confirmed: Boolean(body.confirm_duplicates) } });
        await ctx.outbox(q, { aggregate_type: "customer", aggregate_id: id, aggregate_version: 1, type: "CustomerCreated", payload: { customer_id: id } });
        if (ownerId !== ctx.member.id) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [ownerId], kind: "customer.assigned", title: `Bạn được giao khách hàng ${code}`, body: body.display_name, link: `/customers/${id}`, object_type: "customer", object_id: id, actor_member_id: ctx.member.id, at: now });
        return { id, code, account_id: accountId, contact_id: contactId };
      });
      ctx.emit({ to: [...new Set([ownerId, ctx.member.id])], type: "customer.updated", data: { id: out.id } });
      return { status: 201, body: { data: { ...out, link: `/customers/${out.id}`, suggested_duplicates: visibleHits.length + visibleTax.length }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Hồ sơ khách hàng 360
  app.get("/api/v1/customers/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const { row: c, access } = await requireCustomer(ctx, id, "read");
    const today = ctx.today();
    const contactRows = await ctx.q(`SELECT ct.* FROM contacts ct WHERE ${CUSTOMER_CONTACTS_SQL} ORDER BY ct.created_at, ct.display_name`, [id]);
    const contactIds = contactRows.map((r) => r.id);
    const rels = contactIds.length ? await ctx.q(`SELECT ac.*, a.legal_name, a.short_name, a.customer_id AS account_customer_id, a.parent_account_id FROM account_contacts ac JOIN accounts a ON a.id = ac.account_id WHERE ac.contact_id = ANY($1) ORDER BY ac.is_primary DESC, ac.created_at`, [contactIds]) : [];
    const relReadable = await readableCustomerIds(ctx, rels.map((r) => r.account_customer_id));
    const qq = qOf(ctx);
    const contacts = [];
    for (const ct of contactRows) {
      const checks = [];
      for (const m of CONTACT_MATRIX) {
        const r = await contactability(qq, { customer_id: id, contact_id: ct.id, channel: m.channel, purpose: m.purpose });
        const hasMethod = m.channel === "phone" || m.channel === "zalo" ? Boolean(ct.phone_norm) : m.channel === "email" ? Boolean(ct.email_norm) : true;
        checks.push({ ...m, allowed: r.allowed && hasMethod, reason: !hasMethod ? "Chưa có thông tin liên hệ cho kênh này" : r.reason, consent_status: r.consent_status, suppressed: r.suppressed });
      }
      const relations = rels.filter((r) => r.contact_id === ct.id && (r.account_customer_id === id || relReadable.has(r.account_customer_id))).map((r) => ({
        id: r.id, account_id: r.account_id, account_name: r.short_name ?? r.legal_name, legal_name: r.legal_name, customer_id: r.account_customer_id, own: r.account_customer_id === id, role: r.role, role_label: ROLE_LABELS[r.role] ?? r.role,
        is_primary: r.is_primary, valid_from: dateStr(r.valid_from), valid_to: dateStr(r.valid_to), state: activeRelation(r.valid_from, r.valid_to, today), note: r.note, version: r.version
      }));
      const masked = maskContactFields(ctx, { id: ct.id, display_name: ct.display_name, title: ct.title, email: ct.email, phone: ct.phone_norm ?? ct.phone, phone_shared: ct.phone_shared, verified_at: iso(ct.verified_at), city: ct.city, version: ct.version });
      contacts.push({ ...masked, is_primary: ct.id === c.contact_id || relations.some((r) => r.own && r.is_primary), relations, other_organizations: relations.filter((r) => !r.own).length, contactability: checks, callable: !masked.contact_masked && Boolean(ct.phone_norm) && checks.find((x) => x.channel === "phone")!.allowed });
    }
    // Doanh nghiệp + chi nhánh
    const accounts = await ctx.q("SELECT a.* FROM accounts a WHERE a.customer_id = $1 OR a.parent_account_id IN (SELECT id FROM accounts WHERE customer_id = $1) ORDER BY a.parent_account_id NULLS FIRST, a.created_at", [id]);
    // Cơ hội đọc được
    const oParams: unknown[] = [id];
    const oVis = opportunityVisibilitySql(ctx, "o", oParams);
    const opps = await ctx.q(`SELECT o.*, ps.name AS stage_name, ps.probability::text AS probability, pl.name AS pipeline_name, pr.name AS product_name FROM opportunities o JOIN pipeline_stages ps ON ps.id = o.stage_id JOIN pipelines pl ON pl.id = o.pipeline_id LEFT JOIN products pr ON pr.id = o.product_interest WHERE o.customer_id = $1 AND ${oVis} ORDER BY (o.status = 'open') DESC, o.next_action_due_at ASC NULLS LAST, o.created_at DESC`, oParams);
    const oppIds = opps.map((o) => o.id);
    const quotes = oppIds.length ? await ctx.q("SELECT qu.id, qu.code, qu.opportunity_id, qv.id AS version_id, qv.version_no, qv.status, qv.net_before_tax::text AS net_before_tax, qv.discount_pct::text AS discount_pct, qv.total::text AS total, qv.tax_state, qv.currency, qv.updated_at FROM quotes qu LEFT JOIN quote_versions qv ON qv.id = qu.current_version_id WHERE qu.opportunity_id = ANY($1) ORDER BY qu.created_at DESC", [oppIds]) : [];
    const canPay = ctx.has("payment.read");
    const orders = oppIds.length && canPay ? await ctx.q("SELECT ol.id, ol.opportunity_id, ol.external_order_id, ol.status, ol.order_total::text AS order_total, ol.currency, ol.source_system, ps.gross_received::text AS gross_received, ps.refunded::text AS refunded, ps.net_received::text AS net_received, ps.outstanding::text AS outstanding, ps.as_of, ps.cancelled FROM order_links ol LEFT JOIN payment_snapshots ps ON ps.order_link_id = ol.id WHERE ol.opportunity_id = ANY($1) ORDER BY ol.requested_at DESC", [oppIds]) : [];
    const handoffs = oppIds.length ? await ctx.q("SELECT h.id, h.opportunity_id, h.status, h.target_system, h.enrollment_state, h.receiver_member_id, h.sent_at, h.received_at, h.completed_at, h.created_at FROM handoffs h WHERE h.opportunity_id = ANY($1) ORDER BY h.created_at DESC", [oppIds]) : [];
    const consents = await ctx.q("SELECT * FROM consents WHERE (customer_id = $1 OR contact_id = ANY($2)) ORDER BY recorded_at DESC", [id, contactIds]);
    const suppressions = await ctx.q("SELECT * FROM suppressions WHERE lifted_at IS NULL AND (customer_id = $1 OR contact_id = ANY($2)) ORDER BY created_at DESC", [id, contactIds]);
    const segments = await ctx.q("SELECT s.id, s.name, s.kind, s.visibility FROM customer_segments s JOIN segment_members sm ON sm.segment_id = s.id WHERE sm.customer_id = $1 AND (s.owner_id = $2 OR s.visibility = 'tenant' OR (s.visibility = 'team' AND s.team_id = ANY($3))) ORDER BY s.name", [id, ctx.member.id, ctx.teamIds]);
    const ents = await ctx.q("SELECT e.*, pr.name AS product_name FROM customer_entitlements e JOIN products pr ON pr.id = e.product_id WHERE e.customer_id = $1 ORDER BY e.ends_on ASC NULLS LAST", [id]);
    const cases = await ctx.q("SELECT * FROM support_cases WHERE customer_id = $1 ORDER BY (status <> 'resolved') DESC, opened_at DESC", [id]);
    const canDr = ctx.has("data_request.manage") || ctx.has("consent.manage");
    const drs = canDr ? await ctx.q("SELECT * FROM data_requests WHERE customer_id = $1 ORDER BY created_at DESC", [id]) : [];
    // Nguồn: hiển thị nguồn của lead gốc; liên kết chỉ khi đọc được lead
    let source: Record<string, unknown> | null = null;
    if (c.source_lead_id) {
      const lParams: unknown[] = [c.source_lead_id];
      const lv = leadVisibilitySql(ctx, "l", lParams);
      const l = (await ctx.q(`SELECT l.id, l.code, l.source, l.source_system, l.utm, l.campaign_id, cp.name AS campaign_name, (${lv}) AS visible FROM leads l LEFT JOIN campaigns cp ON cp.id = l.campaign_id WHERE l.id = $1`, lParams))[0];
      if (l) source = { source: l.source, source_system: l.source_system, campaign: l.campaign_name ?? null, utm_source: l.utm?.utm_source ?? null, lead: l.visible ? { id: l.id, code: l.code, link: `/leads/${l.id}` } : null };
    }
    // Gợi ý trùng: chỉ khi hồ sơ còn lại cũng đọc được (không lộ hồ sơ ngoài quyền, AC04)
    const dups = await ctx.q("SELECT * FROM duplicate_candidates WHERE status = 'open' AND ((object_type = 'customer' AND (a_id = $1 OR b_id = $1)) OR (object_type = 'contact' AND (a_id = ANY($2) OR b_id = ANY($2))))", [id, contactIds]);
    const dupOut = [];
    for (const d of dups) {
      let otherCustomerIds: string[] = [];
      if (d.object_type === "customer") otherCustomerIds = [d.a_id === id ? d.b_id : d.a_id];
      else {
        const otherContact = contactIds.includes(d.a_id) ? d.b_id : d.a_id;
        otherCustomerIds = (await ctx.q<{ customer_id: string }>("SELECT customer_id FROM contacts WHERE id = $1 AND customer_id IS NOT NULL UNION SELECT a.customer_id FROM account_contacts ac JOIN accounts a ON a.id = ac.account_id WHERE ac.contact_id = $1", [otherContact])).map((r) => r.customer_id).filter((x) => x !== id);
      }
      const vis = await readableCustomerIds(ctx, otherCustomerIds);
      for (const oid of vis) {
        const oc = (await ctx.q("SELECT id, code, display_name FROM customers WHERE id = $1", [oid]))[0];
        if (oc) dupOut.push({ id: d.id, object_type: d.object_type, match_on: d.match_on, confidence: d.confidence, shared_contact: d.shared_contact, note: d.note, other: { id: oc.id, code: oc.code, display_name: oc.display_name, link: `/customers/${oc.id}` } });
      }
    }
    const members = await membersLite(ctx, [c.owner_id, ...opps.map((o) => o.owner_id), ...handoffs.map((h) => h.receiver_member_id), ...consents.map((x) => x.recorded_by), ...suppressions.map((x) => x.created_by), ...drs.map((x) => x.owner_id)]);
    const oppOut = opps.map((o) => {
      const qs = quotes.filter((x) => x.opportunity_id === o.id);
      return {
        id: o.id, code: o.code, name: o.name, status: o.status, stage: { id: o.stage_id, name: o.stage_name, probability: o.probability }, pipeline: { id: o.pipeline_id, name: o.pipeline_name }, product: o.product_interest ? { id: o.product_interest, name: o.product_name } : null,
        need: o.need, amount: money(o.amount), agreed_amount: money(o.agreed_amount), currency: o.currency, expected_close_date: dateStr(o.expected_close_date), next_action: o.next_action, next_action_due_at: iso(o.next_action_due_at), owner: lite(members, o.owner_id),
        contact_id: o.contact_id, closed_at: iso(o.closed_at), original_opportunity_id: o.original_opportunity_id, renewal_reason: o.renewal_reason, version: o.version, link: `/opportunities/${o.id}`,
        quotes: qs.map((x) => ({ id: x.id, code: x.code, version_id: x.version_id, version_no: x.version_no, status: x.status, net_before_tax: money(x.net_before_tax), discount_pct: x.discount_pct, total: money(x.total), tax_state: x.tax_state, currency: x.currency, link: `/quotes/${x.id}` }))
      };
    });
    const open = oppOut.filter((o) => o.status === "open");
    const focus = open.find((o) => o.next_action_due_at) ?? open[0] ?? null;
    const sumBy = (list: typeof oppOut, key: "amount" | "agreed_amount") => {
      const m = new Map<string, ReturnType<typeof D>>();
      for (const o of list) if (o[key]) m.set(o.currency, (m.get(o.currency) ?? D(0)).plus(D(o[key]!)));
      return [...m.entries()].map(([currency, v]) => ({ currency, amount: dstr(v) }));
    };
    const blockingCases = cases.filter((x) => x.blocks_upsell && x.status !== "resolved");
    const can = {
      edit: access === "edit" && ctx.has("customer.edit"),
      merge: ctx.has("customer.merge") && access === "edit",
      manage_consent: ctx.has("consent.manage"),
      create_opportunity: ctx.has("opportunity.edit") && access === "edit",
      create_task: ctx.has("activity.use"),
      share: access === "edit",
      ask_ai: ctx.has("ai.use"),
      open_inbox: ctx.has("inbox.read"),
      data_request: canDr,
      manage_data_request: ctx.has("data_request.manage")
    };
    const owner = lite(members, c.owner_id);
    const data = {
      customer: {
        id: c.id, code: c.code, kind: c.kind, kind_label: KIND_LABELS[c.kind], display_name: c.display_name, lifecycle: c.lifecycle, lifecycle_label: LIFECYCLE_LABELS[c.lifecycle] ?? c.lifecycle, segment: c.segment, region: c.region, tags: c.tags ?? [],
        owner, team_id: c.team_id, is_test: c.is_test, created_at: iso(c.created_at), updated_at: iso(c.updated_at), version: c.version, primary_contact_id: c.contact_id, account_id: c.account_id
      },
      access,
      can,
      source,
      contacts,
      accounts: accounts.map((a) => ({ id: a.id, legal_name: a.legal_name, short_name: a.short_name, tax_code: a.tax_code, industry: a.industry, size_band: a.size_band, website: a.website, address: a.address, parent_account_id: a.parent_account_id, is_main: a.id === c.account_id, version: a.version, link: `/accounts/${a.id}` })),
      opportunities: oppOut,
      totals: { open_count: open.length, open_amounts: sumBy(open, "amount"), won_count: oppOut.filter((o) => o.status === "won").length, won_amounts: sumBy(oppOut.filter((o) => o.status === "won"), "agreed_amount"), definition: "Chỉ tính cơ hội bạn được xem; tiền mở là giá trị kỳ vọng trước thuế, tiền thắng là agreed_amount" },
      focus: focus ? { ...focus, pending_quote: focus.quotes.find((x) => x.status === "pending_approval") ?? null } : null,
      orders: canPay ? orders.map((o) => ({ id: o.id, opportunity_id: o.opportunity_id, external_order_id: o.external_order_id, status: o.status, order_total: money(o.order_total), currency: o.currency, source_system: o.source_system, gross_received: money(o.gross_received), refunded: money(o.refunded), net_received: money(o.net_received), outstanding: money(o.outstanding), as_of: iso(o.as_of), cancelled: o.cancelled ?? false, link: `/payments?order=${o.id}` })) : null,
      orders_hidden_reason: canPay ? null : "Bạn không có quyền xem thanh toán",
      handoffs: handoffs.map((h) => ({ id: h.id, opportunity_id: h.opportunity_id, status: h.status, target_system: h.target_system, enrollment_state: h.enrollment_state, receiver: lite(members, h.receiver_member_id), sent_at: iso(h.sent_at), received_at: iso(h.received_at), completed_at: iso(h.completed_at), link: `/orders?handoff=${h.id}` })),
      consents: consents.map((x) => ({ id: x.id, contact_id: x.contact_id, channel: x.channel, purpose: x.purpose, status: x.status, source: x.source, text_version: x.text_version, recorded_at: iso(x.recorded_at), recorded_by: lite(members, x.recorded_by), revoked_at: iso(x.revoked_at), superseded_at: iso(x.superseded_at), current: !x.superseded_at, note: x.note })),
      suppressions: suppressions.map((x) => ({ id: x.id, contact_id: x.contact_id, channel: x.channel, purpose: x.purpose, reason: x.reason, created_by: lite(members, x.created_by), created_at: iso(x.created_at) })),
      segments: segments.map((s) => ({ id: s.id, name: s.name, kind: s.kind, link: `/segments?id=${s.id}` })),
      entitlements: ents.map((e) => ({ id: e.id, product: { id: e.product_id, name: e.product_name }, opportunity_id: e.opportunity_id, starts_on: dateStr(e.starts_on), ends_on: dateStr(e.ends_on), benefits: e.benefits ?? [], status: e.status, source_system: e.source_system })),
      support_cases: cases.map((x) => ({ id: x.id, code: x.code, subject: x.subject, severity: x.severity, status: x.status, blocks_upsell: x.blocks_upsell, opened_at: iso(x.opened_at), resolved_at: iso(x.resolved_at), source_system: x.source_system })),
      upsell_blocked: blockingCases.length > 0,
      data_requests: drs.map((d) => ({ id: d.id, kind: d.kind, status: d.status, identity_verified: d.identity_verified, owner: lite(members, d.owner_id), requested_via: d.requested_via, note: d.note, created_at: iso(d.created_at), due_at: iso(d.due_at), closed_at: iso(d.closed_at), version: d.version })),
      duplicates: dupOut
    };
    return sendOk(reply, data, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", version: c.version, definition_version: "customer-360-v1", redacted_fields: canSeeContactDetails(ctx) ? [] : ["phone", "email"], warnings: [...(c.is_test ? ["Bản ghi kiểm thử: loại khỏi báo cáo"] : []), ...(canPay ? [] : ["Thanh toán ẩn theo quyền"])] }));
  });

  // ---------------------------------------------------------------- Dòng thời gian (lọc quyền từng mục)
  app.get("/api/v1/customers/:id/timeline", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const f = z.object({ kind: z.enum(["activity", "message", "quote", "closure", "payment", "handoff", "support"]).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(100).optional() }).parse(req.query ?? {});
    await requireCustomer(ctx, id, "read");
    const contactIds = (await ctx.q<{ id: string }>(`SELECT ct.id FROM contacts ct WHERE ${CUSTOMER_CONTACTS_SQL}`, [id])).map((r) => r.id);
    const items: any[] = [];
    const want = (k: string) => !f.kind || f.kind === k;
    if (want("activity")) {
      const params: unknown[] = [id, contactIds];
      const vis = activityVisibilitySql(ctx, "a", params);
      const rows = await ctx.q(`SELECT a.*, o.code AS opp_code FROM activities a LEFT JOIN opportunities o ON o.id = a.opportunity_id WHERE (a.customer_id = $1 OR a.contact_id = ANY($2) OR o.customer_id = $1) AND ${vis}`, params);
      for (const a of rows) {
        const at = a.done_at ?? a.start_at ?? a.due_at ?? a.created_at;
        // Tóm tắt AI chỉ lên dòng thời gian khi người dùng đã xác nhận (bản nháp chưa xác nhận không hiện)
        const confirmedSummary = a.ai_summary_confirmed_at && a.ai_summary_draft?.final_text ? String(a.ai_summary_draft.final_text) : null;
        const body = confirmedSummary ?? a.outcome_note ?? a.body ?? null;
        items.push({ id: `activity:${a.id}`, kind: "activity", source_type: "activity", source_id: a.id, sub_kind: a.kind, at: iso(at), author_id: a.created_by ?? a.owner_id, source_label: a.source === "manual" ? "CRM" : a.source, title: a.subject, summary: body ? snippet(String(body), "", 140).text : null, status: a.status, private: a.is_private, flags: body ? detectPromptInjection(String(body)).length > 0 : false, opportunity: a.opportunity_id ? { id: a.opportunity_id, code: a.opp_code } : null, link: `/activities?activity=${a.id}` });
      }
    }
    if (want("message")) {
      const params: unknown[] = [id, contactIds, ctx.member.id];
      const vis = threadVisibilitySql(ctx, "t", params);
      const rows = await ctx.q(`SELECT m.*, t.channel, t.subject AS thread_subject FROM inbox_messages m JOIN inbox_threads t ON t.id = m.thread_id WHERE (t.customer_id = $1 OR t.contact_id = ANY($2)) AND (m.status <> 'draft' OR m.author_member_id = $3) AND ${vis}`, params);
      for (const m of rows) {
        items.push({ id: `message:${m.id}`, kind: "message", source_type: "inbox_message", source_id: m.id, sub_kind: m.direction, at: iso(m.sent_at ?? m.created_at), author_id: m.direction === "out" ? m.author_member_id : null, author_label: m.direction === "in" ? "Khách hàng" : null, source_label: `Hộp thư ${m.channel}`, title: m.direction === "in" ? `Khách gửi: ${m.thread_subject ?? "tin nhắn"}` : `Gửi khách: ${m.thread_subject ?? "tin nhắn"}`, summary: snippet(String(m.body ?? ""), "", 140).text, status: m.status, flags: (m.injection_flags ?? []).length > 0, opportunity: null, link: `/inbox?thread=${m.thread_id}` });
      }
    }
    // Báo giá, kết quả chốt, thanh toán, bàn giao: theo cơ hội đọc được
    const oParams: unknown[] = [id];
    const oVis = opportunityVisibilitySql(ctx, "o", oParams);
    const visibleOpps = await ctx.q<{ id: string; code: string }>(`SELECT o.id, o.code FROM opportunities o WHERE o.customer_id = $1 AND ${oVis}`, oParams);
    const oppIds = visibleOpps.map((o) => o.id);
    const oppCode = (oid: string) => ({ id: oid, code: visibleOpps.find((o) => o.id === oid)?.code ?? null });
    if (want("quote") && oppIds.length) {
      const rows = await ctx.q("SELECT qv.*, qu.code, qu.opportunity_id FROM quote_versions qv JOIN quotes qu ON qu.id = qv.quote_id WHERE qu.opportunity_id = ANY($1)", [oppIds]);
      const QS: Record<string, string> = { draft: "nháp", pending_approval: "đang chờ duyệt", approved: "đã duyệt", rejected: "bị từ chối", changes_requested: "yêu cầu sửa", issued: "đã phát hành", accepted: "khách đã chấp nhận", expired: "hết hạn", cancelled: "đã huỷ", superseded: "đã được thay thế" };
      for (const v of rows) {
        const at = v.accepted_at ?? v.issued_at ?? v.approved_at ?? v.submitted_at ?? v.created_at;
        const disc = v.discount_pct && Number(v.discount_pct) > 0 ? `giảm ${Number(v.discount_pct)}%, ` : "";
        items.push({ id: `quote:${v.id}`, kind: "quote", source_type: "quote_version", source_id: v.id, at: iso(at), author_id: v.prepared_by, source_label: "Báo giá", title: `Báo giá ${v.code} · Phiên bản ${v.version_no}`, summary: `${disc}trước thuế ${money(v.net_before_tax)} ${v.currency}, ${QS[v.status] ?? v.status}${v.tax_state === "not_configured" ? ", chưa cấu hình thuế" : ""}`, status: v.status, amount: money(v.net_before_tax), currency: v.currency, opportunity: oppCode(v.opportunity_id), link: `/quotes/${v.quote_id}` });
      }
    }
    if (want("closure") && oppIds.length) {
      const rows = await ctx.q("SELECT cl.*, lr.label AS reason_label FROM opportunity_closures cl LEFT JOIN loss_reasons lr ON lr.code = cl.reason_code WHERE cl.opportunity_id = ANY($1)", [oppIds]);
      for (const cl of rows) {
        const title = cl.outcome === "won" ? "Chốt thắng" : cl.outcome === "lost" ? "Chốt mất" : "Mở lại cơ hội";
        items.push({ id: `closure:${cl.id}`, kind: "closure", source_type: "opportunity_closure", source_id: cl.id, at: iso(cl.closed_at), author_id: cl.closed_by, source_label: "Pipeline", title: `${title} ${oppCode(cl.opportunity_id).code ?? ""}`.trim(), summary: cl.outcome === "lost" ? [cl.reason_label, cl.note].filter(Boolean).join(" · ") : cl.note, status: cl.outcome, amount: money(cl.amount), currency: cl.currency, opportunity: oppCode(cl.opportunity_id), link: `/opportunities/${cl.opportunity_id}` });
      }
    }
    if (want("payment") && oppIds.length && ctx.has("payment.read")) {
      const rows = await ctx.q("SELECT ps.*, ol.opportunity_id, ol.external_order_id, ol.currency FROM payment_snapshots ps JOIN order_links ol ON ol.id = ps.order_link_id WHERE ol.opportunity_id = ANY($1)", [oppIds]);
      for (const ps of rows) {
        items.push({ id: `payment:${ps.order_link_id}`, kind: "payment", source_type: "payment_snapshot", source_id: ps.order_link_id, at: iso(ps.as_of), author_id: null, author_label: "Hệ thống tài chính", source_label: "Tài chính (đối soát)", title: `Thanh toán đơn ${ps.external_order_id ?? ps.order_link_id}`, summary: `Đã thu ròng ${money(ps.net_received)} ${ps.currency}${ps.outstanding !== null ? `, còn phải thu ${money(ps.outstanding)}` : ""}${Number(ps.refunded) > 0 ? `, đã hoàn ${money(ps.refunded)}` : ""}`, status: ps.cancelled ? "cancelled" : Number(ps.outstanding ?? 1) <= 0 ? "paid" : "partial", amount: money(ps.net_received), currency: ps.currency, opportunity: oppCode(ps.opportunity_id), link: `/payments?order=${ps.order_link_id}` });
      }
    }
    if (want("handoff") && oppIds.length) {
      const HS: Record<string, string> = { not_sent: "chưa gửi", sent: "đã gửi", received: "đã nhận", needs_info: "cần bổ sung", completed: "hoàn tất" };
      const rows = await ctx.q("SELECT * FROM handoffs WHERE opportunity_id = ANY($1)", [oppIds]);
      for (const h of rows) items.push({ id: `handoff:${h.id}`, kind: "handoff", source_type: "handoff", source_id: h.id, at: iso(h.completed_at ?? h.received_at ?? h.sent_at ?? h.created_at), author_id: h.created_by, source_label: "Bàn giao", title: `Bàn giao ${h.target_system === "cskh" ? "CSKH" : h.target_system === "lms" ? "đào tạo" : "vận hành"}`, summary: `Trạng thái: ${HS[h.status] ?? h.status}${h.enrollment_state !== "not_applicable" ? ` · ghi danh: ${h.enrollment_state === "waiting_payment" ? "chờ thanh toán" : h.enrollment_state === "requested" ? "đã yêu cầu" : h.enrollment_state}` : ""}`, status: h.status, opportunity: oppCode(h.opportunity_id), link: `/orders?handoff=${h.id}` });
    }
    if (want("support")) {
      const rows = await ctx.q("SELECT * FROM support_cases WHERE customer_id = $1", [id]);
      for (const s of rows) items.push({ id: `support:${s.id}`, kind: "support", source_type: "support_case", source_id: s.id, at: iso(s.resolved_at ?? s.opened_at), author_id: null, author_label: "CSKH", source_label: "Hệ thống CSKH", title: `Yêu cầu hỗ trợ ${s.code}`, summary: `${s.subject}${s.blocks_upsell && s.status !== "resolved" ? " · đang chặn bán thêm" : ""}`, status: s.status, opportunity: null, link: null });
    }
    items.sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? "")) || a.id.localeCompare(b.id));
    const pg = pageOf(items, f.cursor, f.limit ?? 30, `timeline:${id}:${ctx.member.id}:${f.kind ?? "all"}`);
    const members = await membersLite(ctx, pg.items.map((i) => i.author_id));
    const out = pg.items.map((i) => ({ ...i, author: lite(members, i.author_id), author_id: undefined }));
    return sendOk(reply, out, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", definition_version: "customer-timeline-v1", warnings: ctx.has("payment.read") ? [] : ["Thanh toán ẩn theo quyền"] }), { page: pg.page });
  });

  // ---------------------------------------------------------------- Sửa hồ sơ
  app.patch("/api/v1/customers/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /customers/:id", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({
        expected_version: z.number().int(),
        display_name: z.string().trim().min(2).max(200).optional(), region: z.string().trim().max(80).nullable().optional(), tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
        segment: z.enum(["B2B", "B2C"]).nullable().optional(), lifecycle: z.enum(["prospect", "customer", "former"]).optional(), owner_id: z.string().max(80).optional(), reason: z.string().trim().max(500).optional()
      }).parse(req.body ?? {});
      ctx.require("customer.edit");
      const { row } = await requireCustomer(ctx, id, "edit");
      assertVersion(row.version, body.expected_version, "Hồ sơ khách hàng");
      let newOwnerTeam: string | null = row.team_id;
      if (body.owner_id && body.owner_id !== row.owner_id) {
        if (!body.reason || body.reason.length < 3) throw new DomainError("VALIDATION_FAILED", "Đổi người phụ trách cần lý do", { fieldErrors: { reason: "Bắt buộc khi đổi người phụ trách" } });
        const m = await assertAssignableOwner(ctx, body.owner_id);
        newOwnerTeam = m.team_id;
      }
      const next = {
        display_name: body.display_name ?? row.display_name, region: body.region === undefined ? row.region : body.region, tags: body.tags ?? row.tags, segment: body.segment === undefined ? row.segment : body.segment,
        lifecycle: body.lifecycle ?? row.lifecycle, owner_id: body.owner_id ?? row.owner_id, team_id: newOwnerTeam
      };
      const now = ctx.nowIso();
      const version = await ctx.tx(async (q) => {
        const r = await q.query<{ version: number }>("UPDATE customers SET display_name = $3, region = $4, tags = $5, segment = $6, lifecycle = $7, owner_id = $8, team_id = $9, updated_at = $10, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version", [id, body.expected_version, next.display_name, next.region, next.tags, next.segment, next.lifecycle, next.owner_id, next.team_id, now]);
        if (!r.rows.length) {
          const cur = (await q.query<{ version: number }>("SELECT version FROM customers WHERE id = $1", [id])).rows[0];
          throw new DomainError("VERSION_CONFLICT", "Hồ sơ khách hàng vừa được người khác cập nhật", { currentVersion: cur?.version, context: { current_version: cur?.version } });
        }
        await refreshCustomerSearch(q, id);
        await ctx.audit(q, { action: next.owner_id !== row.owner_id ? "customer.reassign" : "customer.update", object_type: "customer", object_id: id, summary: `Cập nhật hồ sơ ${row.code}`, reason: body.reason ?? null, before: { display_name: row.display_name, region: row.region, tags: row.tags, segment: row.segment, lifecycle: row.lifecycle, owner_id: row.owner_id }, after: next });
        if (next.owner_id !== row.owner_id) {
          await notify(q, { tenant_id: ctx.tenant.id, member_ids: [next.owner_id], kind: "customer.assigned", title: `Bạn được giao khách hàng ${row.code}`, body: next.display_name, link: `/customers/${id}`, object_type: "customer", object_id: id, actor_member_id: ctx.member.id, at: now, dedupe_key: `customer.assigned:${id}:${now}` });
        }
        return r.rows[0].version;
      });
      ctx.emit({ to: [...new Set([row.owner_id, next.owner_id, ctx.member.id])], type: "customer.updated", data: { id } });
      return { status: 200, body: { data: { id, version }, meta: ctx.meta({ version }) } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Gợi ý trùng (chỉ cặp mà cả hai bên đều đọc được)
  app.get("/api/v1/customers/duplicates", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("customer.read");
    const rows = await ctx.q("SELECT * FROM duplicate_candidates WHERE object_type IN ('customer','contact') AND status = 'open' ORDER BY created_at DESC");
    const out = [];
    for (const d of rows) {
      const side = async (oid: string) => d.object_type === "customer" ? [oid] : (await ctx.q<{ customer_id: string }>("SELECT customer_id FROM contacts WHERE id = $1 AND customer_id IS NOT NULL UNION SELECT a.customer_id FROM account_contacts ac JOIN accounts a ON a.id = ac.account_id WHERE ac.contact_id = $1", [oid])).map((r) => r.customer_id);
      const [aIds, bIds] = [await side(d.a_id), await side(d.b_id)];
      const vis = await readableCustomerIds(ctx, [...aIds, ...bIds]);
      const a = aIds.find((x) => vis.has(x));
      const b = bIds.find((x) => vis.has(x) && x !== a);
      if (!a || !b) continue;
      const cs = await ctx.q("SELECT id, code, display_name, kind, owner_id FROM customers WHERE id = ANY($1)", [[a, b]]);
      out.push({ id: d.id, object_type: d.object_type, match_on: d.match_on, confidence: d.confidence, shared_contact: d.shared_contact, note: d.note, created_at: iso(d.created_at), a: cs.find((x) => x.id === a), b: cs.find((x) => x.id === b) });
    }
    return sendOk(reply, out, ctx.meta({ as_of: ctx.nowIso(), warnings: ["Gợi ý trùng chỉ để xem xét; hệ thống không tự hợp nhất"] }));
  });

  app.post("/api/v1/customers/duplicates/:id/dismiss", async (req, reply) =>
    withIdempotency(req, reply, "POST /customers/duplicates/:id/dismiss", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: z.string().trim().min(3).max(500) }).parse(req.body ?? {});
      ctx.require("customer.edit");
      const d = (await ctx.q("SELECT * FROM duplicate_candidates WHERE id = $1 AND object_type IN ('customer','contact') AND status = 'open'", [id]))[0];
      if (!d) throw new DomainError("NOT_FOUND");
      const ids = d.object_type === "customer" ? [d.a_id, d.b_id] : [...(await ctx.q<{ customer_id: string }>("SELECT customer_id FROM contacts WHERE id = ANY($1) AND customer_id IS NOT NULL UNION SELECT a.customer_id FROM account_contacts ac JOIN accounts a ON a.id = ac.account_id WHERE ac.contact_id = ANY($1)", [[d.a_id, d.b_id]])).map((r) => r.customer_id)];
      for (const cid of ids) if ((await customerAccess(ctx, cid)).access !== "edit") throw new DomainError("NOT_FOUND");
      await ctx.tx(async (q) => {
        await q.query("UPDATE duplicate_candidates SET status = 'dismissed', resolved_by = $2, resolved_at = $3, note = coalesce(note,'') || $4 WHERE id = $1", [id, ctx.member.id, ctx.nowIso(), ` · Bỏ qua: ${body.reason}`]);
        await ctx.audit(q, { action: "duplicate.dismiss", object_type: "duplicate_candidate", object_id: id, summary: "Bỏ qua gợi ý trùng", reason: body.reason });
      });
      return { status: 200, body: { data: { id, status: "dismissed" }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Hợp nhất khách hàng (quyền riêng, so sánh trường, số quan hệ bị ảnh hưởng)
  async function mergeContext(ctx: Ctx, primaryId: string, mergedId: string) {
    ctx.require("customer.merge");
    if (primaryId === mergedId) throw new DomainError("VALIDATION_FAILED", "Chọn hai hồ sơ khác nhau", { fieldErrors: { merged_id: "Trùng hồ sơ chính" } });
    const a = await requireCustomer(ctx, primaryId, "edit");
    const b = await requireCustomer(ctx, mergedId, "edit");
    const count = async (sql: string) => Number((await ctx.q<{ n: number }>(sql, [mergedId]))[0]?.n ?? 0);
    const affected = {
      opportunities: await count("SELECT count(*)::int AS n FROM opportunities WHERE customer_id = $1"),
      activities: await count("SELECT count(*)::int AS n FROM activities WHERE customer_id = $1"),
      quotes: await count("SELECT count(*)::int AS n FROM quotes WHERE customer_id = $1"),
      inbox_threads: await count("SELECT count(*)::int AS n FROM inbox_threads WHERE customer_id = $1"),
      consents: await count("SELECT count(*)::int AS n FROM consents WHERE customer_id = $1"),
      suppressions: await count("SELECT count(*)::int AS n FROM suppressions WHERE customer_id = $1"),
      contacts: await count("SELECT count(*)::int AS n FROM contacts WHERE customer_id = $1"),
      accounts: await count("SELECT count(*)::int AS n FROM accounts WHERE customer_id = $1"),
      segment_members: await count("SELECT count(*)::int AS n FROM segment_members WHERE customer_id = $1"),
      entitlements: await count("SELECT count(*)::int AS n FROM customer_entitlements WHERE customer_id = $1"),
      support_cases: await count("SELECT count(*)::int AS n FROM support_cases WHERE customer_id = $1"),
      handoffs: await count("SELECT count(*)::int AS n FROM handoffs WHERE customer_id = $1"),
      order_links: await count("SELECT count(*)::int AS n FROM order_links WHERE customer_id = $1"),
      data_requests: await count("SELECT count(*)::int AS n FROM data_requests WHERE customer_id = $1"),
      sequence_enrollments: await count("SELECT count(*)::int AS n FROM sequence_enrollments WHERE customer_id = $1"),
      touchpoints: await count("SELECT count(*)::int AS n FROM touchpoints WHERE customer_id = $1"),
      record_shares_kept: await count("SELECT count(*)::int AS n FROM record_shares WHERE object_type = 'customer' AND object_id = $1 AND revoked_at IS NULL")
    };
    const shared = (await ctx.q("SELECT 1 FROM duplicate_candidates WHERE status = 'open' AND shared_contact AND ((object_type = 'customer' AND ((a_id = $1 AND b_id = $2) OR (a_id = $2 AND b_id = $1))))", [primaryId, mergedId])).length > 0;
    const members = await membersLite(ctx, [a.row.owner_id, b.row.owner_id]);
    const F = ["display_name", "region", "segment", "lifecycle", "owner_id", "tags"] as const;
    const fields = F.map((k) => {
      const av = a.row[k];
      const bv = b.row[k];
      const show = (v: any) => (k === "owner_id" ? lite(members, v)?.display_name ?? v : Array.isArray(v) ? v.join(", ") : v);
      return { key: k, label: { display_name: "Tên hiển thị", region: "Khu vực", segment: "Nhóm khách", lifecycle: "Vòng đời", owner_id: "Người phụ trách", tags: "Thẻ" }[k], primary: show(av), merged: show(bv), conflict: JSON.stringify(av ?? null) !== JSON.stringify(bv ?? null) };
    });
    return { a: a.row, b: b.row, affected, shared, fields };
  }

  app.get("/api/v1/customers/merge/preview", async (req, reply) => {
    const ctx = req.ctx;
    const { primary_id, merged_id } = z.object({ primary_id: z.string().max(80), merged_id: z.string().max(80) }).parse(req.query ?? {});
    const m = await mergeContext(ctx, primary_id, merged_id);
    const brief = (r: any) => ({ id: r.id, code: r.code, display_name: r.display_name, kind: r.kind, version: r.version });
    return sendOk(reply, { primary: brief(m.a), merged: brief(m.b), fields: m.fields, affected: m.affected, shared_contact: m.shared, kind_mismatch: m.a.kind !== m.b.kind, rules: ["Không xoá giao dịch, sự đồng ý liên hệ hay lịch sử chủ sở hữu", "Hồ sơ bị hợp nhất được giữ và trỏ về hồ sơ chính (merge_records)", "Chia sẻ trên hồ sơ cũ không tự mở rộng sang hồ sơ chính"] }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/customers/merge", async (req, reply) =>
    withIdempotency(req, reply, "POST /customers/merge", async () => {
      const ctx = req.ctx;
      const choice = z.enum(["primary", "merged"]);
      const body = z.strictObject({
        primary_id: z.string().max(80), merged_id: z.string().max(80), reason: z.string().trim().min(5).max(500), candidate_id: z.string().max(160).optional(),
        acknowledge_shared_contact: z.boolean().optional(), expected_versions: z.strictObject({ primary: z.number().int(), merged: z.number().int() }),
        field_choices: z.strictObject({ display_name: choice.optional(), region: choice.optional(), segment: choice.optional(), lifecycle: choice.optional(), owner_id: choice.optional(), tags: z.enum(["primary", "merged", "union"]).optional() }).optional()
      }).parse(req.body ?? {});
      const m = await mergeContext(ctx, body.primary_id, body.merged_id);
      assertVersion(m.a.version, body.expected_versions.primary, "Hồ sơ chính");
      assertVersion(m.b.version, body.expected_versions.merged, "Hồ sơ bị hợp nhất");
      if (m.a.kind !== m.b.kind) throw new DomainError("VALIDATION_FAILED", "Không hợp nhất khách cá nhân với doanh nghiệp; dùng quan hệ người liên hệ của doanh nghiệp", { fieldErrors: { merged_id: "Khác loại khách" } });
      if (m.shared && !body.acknowledge_shared_contact) throw new DomainError("VALIDATION_FAILED", "Hai hồ sơ chỉ trùng điện thoại dùng chung (gia đình, tổng đài). Xác nhận đã kiểm tra là cùng một người trước khi hợp nhất.", { fieldErrors: { acknowledge_shared_contact: "Cần xác nhận" }, context: { shared_contact: true } });
      const fc = body.field_choices ?? {};
      const pick = (k: "display_name" | "region" | "segment" | "lifecycle" | "owner_id") => (fc[k] === "merged" ? m.b[k] : m.a[k]);
      const tags = fc.tags === "merged" ? m.b.tags : fc.tags === "union" ? [...new Set([...(m.a.tags ?? []), ...(m.b.tags ?? [])])] : m.a.tags;
      const ownerId = pick("owner_id");
      const ownerTeam = ownerId === m.a.owner_id ? m.a.team_id : m.b.team_id;
      const now = ctx.nowIso();
      const P = body.primary_id;
      const MG = body.merged_id;
      const recId = newId("mrg");
      await ctx.tx(async (q) => {
        const up = await q.query("UPDATE customers SET display_name = $3, region = $4, segment = $5, lifecycle = $6, owner_id = $7, team_id = $8, tags = $9, updated_at = $10, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [P, body.expected_versions.primary, pick("display_name"), pick("region"), pick("segment"), pick("lifecycle"), ownerId, ownerTeam, tags, now]);
        if (!up.rows.length) throw new DomainError("VERSION_CONFLICT", "Hồ sơ chính vừa thay đổi");
        const mg = await q.query("UPDATE customers SET merged_into_id = $3, updated_at = $4, version = version + 1 WHERE id = $1 AND version = $2 AND merged_into_id IS NULL RETURNING id", [MG, body.expected_versions.merged, P, now]);
        if (!mg.rows.length) throw new DomainError("VERSION_CONFLICT", "Hồ sơ bị hợp nhất vừa thay đổi");
        // Trỏ quan hệ sang hồ sơ chính; KHÔNG xoá giao dịch, đồng ý liên hệ, lịch sử chủ sở hữu
        for (const t of ["opportunities", "activities", "quotes", "inbox_threads", "consents", "suppressions", "contacts", "accounts", "customer_entitlements", "support_cases", "handoffs", "order_links", "data_requests", "touchpoints"]) {
          await q.query(`UPDATE ${t} SET customer_id = $1 WHERE customer_id = $2`, [P, MG]);
        }
        await q.query("UPDATE sequence_enrollments se SET customer_id = $1 WHERE se.customer_id = $2 AND NOT EXISTS (SELECT 1 FROM sequence_enrollments x WHERE x.sequence_id = se.sequence_id AND x.customer_id = $1)", [P, MG]);
        await q.query("INSERT INTO segment_members (tenant_id, segment_id, customer_id, added_at, added_by) SELECT tenant_id, segment_id, $1, added_at, added_by FROM segment_members WHERE customer_id = $2 ON CONFLICT DO NOTHING", [P, MG]);
        await q.query("DELETE FROM segment_members WHERE customer_id = $1", [MG]);
        await q.query("UPDATE duplicate_candidates SET status = 'merged', resolved_by = $3, resolved_at = $4 WHERE status = 'open' AND object_type = 'customer' AND ((a_id = $1 AND b_id = $2) OR (a_id = $2 AND b_id = $1))", [P, MG, ctx.member.id, now]);
        if (body.candidate_id) await q.query("UPDATE duplicate_candidates SET status = 'merged', resolved_by = $2, resolved_at = $3 WHERE id = $1 AND status = 'open'", [body.candidate_id, ctx.member.id, now]);
        await q.query("INSERT INTO merge_records (id, tenant_id, object_type, primary_id, merged_id, field_choices, affected, reason, merged_by, merged_at) VALUES ($1,$2,'customer',$3,$4,$5,$6,$7,$8,$9)", [recId, ctx.tenant.id, P, MG, JSON.stringify({ ...fc, tags: fc.tags ?? "primary" }), JSON.stringify(m.affected), body.reason, ctx.member.id, now]);
        await refreshCustomerSearch(q, P);
        await ctx.audit(q, { action: "customer.merge", object_type: "customer", object_id: P, summary: `Hợp nhất ${m.b.code} vào ${m.a.code}`, reason: body.reason, before: { primary: m.a.code, merged: m.b.code }, after: { merge_record_id: recId, affected: m.affected } });
        await ctx.outbox(q, { aggregate_type: "customer", aggregate_id: P, aggregate_version: m.a.version + 1, type: "CustomerMerged", payload: { primary_id: P, merged_id: MG, merge_record_id: recId } });
      });
      ctx.emit({ to: [...new Set([m.a.owner_id, m.b.owner_id, ctx.member.id])], type: "customer.updated", data: { id: P, merged_id: MG } });
      return { status: 200, body: { data: { primary_id: P, merged_id: MG, merge_record_id: recId, affected: m.affected, link: `/customers/${P}` }, meta: ctx.meta() } };
    }, { required: true })
  );
}
