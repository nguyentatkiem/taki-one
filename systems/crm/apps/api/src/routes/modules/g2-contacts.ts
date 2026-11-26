/**
 * G2 · Doanh nghiệp và người liên hệ (M10), quyền liên hệ theo kênh + mục đích có lịch sử, danh sách chặn,
 * yêu cầu dữ liệu cá nhân (xuất/sửa/xoá) tối thiểu, hợp nhất liên hệ.
 * Một người thuộc nhiều doanh nghiệp qua quan hệ có thời hạn (account_contacts), không nhân bản danh tính.
 * Rút lại đồng ý: thêm suppression TRƯỚC, rồi ghi đồng ý mới, outbox ConsentRevoked, audit.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { CHANNEL_LABELS, DomainError, PURPOSE_LABELS } from "@taki/contracts";
import { assertTransition, fold, newId } from "@taki/domain";
import { dateStr, iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { customerVisibilitySql, maskContactFields, opportunityVisibilitySql, requireCustomer } from "../../lib/access";
import { contactability } from "../../lib/crm";
import { notify } from "../../lib/notify";
import type { ServerDeps } from "../../server";
import {
  CUSTOMER_CONTACTS_SQL, ROLE_LABELS, activeRelation, contactSearchText, customersOfContact, findContactDuplicates, normalizeContactInput, qOf, readableCustomerIds, recordDuplicate, refreshCustomerSearch, requireAccount, requireContact
} from "./g2-shared";

const zRole = z.enum(["decision_maker", "influencer", "champion", "accountant", "technical", "user", "other"]);
const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày dạng YYYY-MM-DD");
const zChannel = z.enum(["phone", "sms", "email", "zalo", "messenger"]);
const zPurpose = z.enum(["marketing", "transactional", "care"]);

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  // ---------------------------------------------------------------- Doanh nghiệp (M10)
  app.get("/api/v1/accounts/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const { row: a, access, customer } = await requireAccount(ctx, id, "read");
    const today = ctx.today();
    const parent = a.parent_account_id ? (await ctx.q("SELECT id, legal_name, short_name, customer_id FROM accounts WHERE id = $1", [a.parent_account_id]))[0] : null;
    const branches = await ctx.q("SELECT id, legal_name, short_name, address, customer_id FROM accounts WHERE parent_account_id = $1 ORDER BY legal_name", [id]);
    const family = [id, ...(parent ? [parent.id] : []), ...branches.map((b) => b.id)];
    const rels = await ctx.q("SELECT ac.*, a.legal_name, a.short_name, ct.display_name, ct.title, ct.email, ct.phone, ct.phone_norm, ct.verified_at, ct.phone_shared, ct.version AS contact_version FROM account_contacts ac JOIN accounts a ON a.id = ac.account_id JOIN contacts ct ON ct.id = ac.contact_id WHERE ac.account_id = ANY($1) AND ct.merged_into_id IS NULL ORDER BY (ac.account_id = $2) DESC, ac.is_primary DESC, ac.created_at", [family, id]);
    const contactIds = [...new Set(rels.map((r) => r.contact_id))];
    // Quan hệ khác của cùng người (một danh tính, nhiều quan hệ): chỉ doanh nghiệp đọc được
    const others = contactIds.length ? await ctx.q("SELECT ac.id, ac.contact_id, ac.account_id, ac.role, ac.valid_from, ac.valid_to, a.legal_name, a.short_name, a.customer_id FROM account_contacts ac JOIN accounts a ON a.id = ac.account_id WHERE ac.contact_id = ANY($1) AND NOT (ac.account_id = ANY($2))", [contactIds, family]) : [];
    const readable = await readableCustomerIds(ctx, others.map((o) => o.customer_id));
    const famCustomers = await readableCustomerIds(ctx, [customer.id, parent?.customer_id, ...branches.map((b) => b.customer_id)]);
    const members = await membersLite(ctx, [customer.owner_id]);
    const owners = new Map((await ctx.q<{ id: string; owner_id: string }>("SELECT id, owner_id FROM customers WHERE id = ANY($1)", [[...famCustomers]])).map((r) => [r.id, r.owner_id]));
    const ownerMembers = await membersLite(ctx, [...owners.values()]);
    const oParams: unknown[] = [customer.id];
    const oVis = opportunityVisibilitySql(ctx, "o", oParams);
    const opps = await ctx.q(`SELECT o.id, o.code, o.name, o.status, o.amount::text AS amount, o.currency, o.decision_maker_contact_id FROM opportunities o WHERE o.customer_id = $1 AND ${oVis} ORDER BY o.created_at DESC`, oParams);
    const accCustomer = (accountId: string): string | null => (accountId === id ? customer.id : accountId === parent?.id ? parent.customer_id : branches.find((b) => b.id === accountId)?.customer_id ?? null);
    const relations = rels.filter((r) => { const cid = accCustomer(r.account_id); return r.account_id === id || (cid !== null && famCustomers.has(cid)); }).map((r) => {
      const masked = maskContactFields(ctx, { email: r.email, phone: r.phone_norm ?? r.phone });
      const ownerCustomer = accCustomer(r.account_id) ?? customer.id;
      return {
        id: r.id, account_id: r.account_id, account_name: r.short_name ?? r.legal_name, is_this_account: r.account_id === id,
        contact: { id: r.contact_id, display_name: r.display_name, title: r.title, email: masked.email, phone: masked.phone, contact_masked: masked.contact_masked, verified: Boolean(r.verified_at), phone_shared: r.phone_shared, version: r.contact_version },
        role: r.role, role_label: ROLE_LABELS[r.role] ?? r.role, is_primary: r.is_primary, valid_from: dateStr(r.valid_from), valid_to: dateStr(r.valid_to), state: activeRelation(r.valid_from, r.valid_to, today), note: r.note, version: r.version,
        owner: lite(ownerMembers, owners.get(ownerCustomer) ?? customer.owner_id),
        decision_maker_on: opps.filter((o) => o.decision_maker_contact_id === r.contact_id).map((o) => ({ id: o.id, code: o.code })),
        other_relations: others.filter((o) => o.contact_id === r.contact_id && readable.has(o.customer_id)).map((o) => ({ id: o.id, account_id: o.account_id, account_name: o.short_name ?? o.legal_name, role: o.role, role_label: ROLE_LABELS[o.role] ?? o.role, valid_from: dateStr(o.valid_from), valid_to: dateStr(o.valid_to), state: activeRelation(o.valid_from, o.valid_to, today), customer_id: o.customer_id, link: `/accounts/${o.account_id}` }))
      };
    });
    return sendOk(reply, {
      account: { id: a.id, legal_name: a.legal_name, short_name: a.short_name, tax_code: a.tax_code, industry: a.industry, size_band: a.size_band, website: a.website, address: a.address, version: a.version, created_at: iso(a.created_at), updated_at: iso(a.updated_at) },
      customer: { id: customer.id, code: customer.code, display_name: customer.display_name, lifecycle: customer.lifecycle, owner: lite(members, customer.owner_id), link: `/customers/${customer.id}` },
      parent: parent ? { id: parent.id, name: parent.short_name ?? parent.legal_name, link: `/accounts/${parent.id}` } : null,
      branches: branches.map((b) => ({ id: b.id, name: b.short_name ?? b.legal_name, address: b.address, link: `/accounts/${b.id}` })),
      relations,
      opportunities: opps.map((o) => ({ id: o.id, code: o.code, name: o.name, status: o.status, amount: o.amount, currency: o.currency, link: `/opportunities/${o.id}` })),
      decision_makers: relations.filter((r) => r.role === "decision_maker" && r.state === "active").map((r) => r.contact.display_name),
      can: { edit: access === "edit" && ctx.has("customer.edit"), add_contact: access === "edit" && ctx.has("customer.edit") }
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", version: a.version }));
  });

  app.patch("/api/v1/accounts/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /accounts/:id", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: z.number().int(), legal_name: z.string().trim().min(2).max(200).optional(), short_name: z.string().trim().max(120).nullable().optional(), tax_code: z.string().trim().max(20).nullable().optional(), industry: z.string().trim().max(120).nullable().optional(), size_band: z.string().trim().max(40).nullable().optional(), website: z.string().trim().max(200).nullable().optional(), address: z.string().trim().max(300).nullable().optional() }).parse(req.body ?? {});
      ctx.require("customer.edit");
      const { row, customer } = await requireAccount(ctx, id, "edit");
      assertVersion(row.version, body.expected_version, "Doanh nghiệp");
      const n: Record<string, any> = {};
      for (const k of ["legal_name", "short_name", "tax_code", "industry", "size_band", "website", "address"] as const) n[k] = body[k] === undefined ? row[k] : body[k];
      const version = await ctx.tx(async (q) => {
        const r = await q.query<{ version: number }>("UPDATE accounts SET legal_name = $3, short_name = $4, tax_code = $5, industry = $6, size_band = $7, website = $8, address = $9, search_text = $10, updated_at = $11, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version", [id, body.expected_version, n.legal_name, n.short_name, n.tax_code, n.industry, n.size_band, n.website, n.address, fold(`${n.legal_name} ${n.short_name ?? ""} ${n.tax_code ?? ""}`), ctx.nowIso()]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Doanh nghiệp vừa được cập nhật", { currentVersion: row.version + 1 });
        if (row.customer_id) await refreshCustomerSearch(q, row.customer_id);
        await ctx.audit(q, { action: "account.update", object_type: "account", object_id: id, summary: `Cập nhật doanh nghiệp ${n.legal_name}`, before: row, after: n });
        return r.rows[0].version;
      });
      ctx.emit({ to: [customer.owner_id, ctx.member.id], type: "customer.updated", data: { id: customer.id } });
      return { status: 200, body: { data: { id, version }, meta: ctx.meta({ version }) } };
    }, { required: true })
  );

  /** Thêm người liên hệ cho doanh nghiệp: tạo mới (gợi ý trùng) hoặc liên kết người đã có (một danh tính, nhiều quan hệ). */
  app.post("/api/v1/accounts/:id/contacts", async (req, reply) =>
    withIdempotency(req, reply, "POST /accounts/:id/contacts", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({
        contact_id: z.string().max(80).optional(),
        contact: z.strictObject({ display_name: z.string().trim().min(2).max(120), email: z.string().max(200).nullable().optional(), phone: z.string().max(40).nullable().optional(), title: z.string().max(120).nullable().optional() }).optional(),
        role: zRole, is_primary: z.boolean().optional(), valid_from: zDate.nullable().optional(), valid_to: zDate.nullable().optional(), note: z.string().trim().max(300).nullable().optional(), confirm_duplicates: z.boolean().optional()
      }).parse(req.body ?? {});
      ctx.require("customer.edit");
      const { row: acc, customer } = await requireAccount(ctx, id, "edit");
      if (!body.contact_id && !body.contact) throw new DomainError("VALIDATION_FAILED", "Chọn người liên hệ đã có hoặc nhập người mới", { fieldErrors: { contact: "Bắt buộc" } });
      if (body.valid_from && body.valid_to && body.valid_to < body.valid_from) throw new DomainError("VALIDATION_FAILED", "Ngày kết thúc phải sau ngày bắt đầu", { fieldErrors: { valid_to: "Sau ngày bắt đầu" } });
      let contactId = body.contact_id ?? null;
      let created = false;
      const n = body.contact ? normalizeContactInput(body.contact) : null;
      if (contactId) {
        await requireContact(ctx, contactId, "read");
        const existing = await ctx.q("SELECT id FROM account_contacts WHERE account_id = $1 AND contact_id = $2 AND (valid_to IS NULL OR valid_to >= $3)", [id, contactId, ctx.today()]);
        if (existing.length) throw new DomainError("CONFLICT", "Người này đã có quan hệ còn hiệu lực với doanh nghiệp", { context: { account_contact_id: existing[0].id } });
      } else if (n) {
        const hits = await findContactDuplicates(ctx, n);
        const readable = await readableCustomerIds(ctx, hits.flatMap((h) => h.customer_ids));
        const visible = hits.filter((h) => h.customer_ids.some((c) => readable.has(c)));
        if (visible.length && !body.confirm_duplicates) {
          throw new DomainError("DUPLICATE_SUSPECTED", "Có người liên hệ cùng điện thoại hoặc email. Nếu là cùng một người, liên kết người đã có thay vì tạo mới.", { context: { candidates: visible.map((h) => ({ contact_id: h.contact_id, contact_name: h.contact_name, match_on: h.match_on, shared_contact: h.phone_shared || (h.match_on === "phone" && !h.same_name) })) } });
        }
        (req as any).g2Hits = hits;
      }
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        if (!contactId && n) {
          contactId = newId("con");
          created = true;
          await q.query(`INSERT INTO contacts (id, tenant_id, customer_id, display_name, email, email_norm, phone, phone_norm, phone_raw, phone_shared, verified_at, title, city, search_text, merged_into_id, created_by, created_at, updated_at, version) VALUES ($1,$2,NULL,$3,$4,$5,$6,$7,$8,false,NULL,$9,NULL,$10,NULL,$11,$12,$12,1)`, [contactId, ctx.tenant.id, n.display_name, n.email, n.email_norm, n.phone, n.phone_norm, n.phone_raw, n.title, contactSearchText(n), ctx.member.id, now]);
          for (const h of ((req as any).g2Hits ?? []) as Awaited<ReturnType<typeof findContactDuplicates>>) await recordDuplicate(q, ctx.tenant.id, { object_type: "contact", a_id: h.contact_id, b_id: contactId, match_on: h.match_on, shared: h.phone_shared, same_name: h.same_name, at: now, note: "Trùng khi thêm người liên hệ doanh nghiệp: chỉ gợi ý" });
        }
        if (body.is_primary) await q.query("UPDATE account_contacts SET is_primary = false WHERE account_id = $1", [id]);
        const acId = newId("ac");
        await q.query("INSERT INTO account_contacts (id, tenant_id, account_id, contact_id, role, is_primary, valid_from, valid_to, note, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,1)", [acId, ctx.tenant.id, id, contactId, body.role, Boolean(body.is_primary), body.valid_from ?? ctx.today(), body.valid_to ?? null, body.note ?? null, ctx.member.id, now]);
        if (acc.customer_id) await refreshCustomerSearch(q, acc.customer_id);
        await ctx.audit(q, { action: created ? "contact.create" : "contact.link", object_type: "account_contact", object_id: acId, summary: created ? `Thêm người liên hệ mới vào ${acc.legal_name}` : `Liên kết người liên hệ đã có vào ${acc.legal_name} (không nhân bản danh tính)`, after: { contact_id: contactId, role: body.role, valid_from: body.valid_from ?? null, valid_to: body.valid_to ?? null } });
        return { account_contact_id: acId, contact_id: contactId!, created_contact: created };
      });
      ctx.emit({ to: [customer.owner_id, ctx.member.id], type: "customer.updated", data: { id: customer.id } });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.patch("/api/v1/account-contacts/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /account-contacts/:id", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: z.number().int(), role: zRole.optional(), is_primary: z.boolean().optional(), valid_from: zDate.nullable().optional(), valid_to: zDate.nullable().optional(), note: z.string().trim().max(300).nullable().optional() }).parse(req.body ?? {});
      ctx.require("customer.edit");
      const row = (await ctx.q("SELECT * FROM account_contacts WHERE id = $1", [id]))[0];
      if (!row) throw new DomainError("NOT_FOUND");
      const { customer } = await requireAccount(ctx, row.account_id, "edit");
      assertVersion(row.version, body.expected_version, "Quan hệ người liên hệ");
      const vf = body.valid_from === undefined ? dateStr(row.valid_from) : body.valid_from;
      const vt = body.valid_to === undefined ? dateStr(row.valid_to) : body.valid_to;
      if (vf && vt && vt < vf) throw new DomainError("VALIDATION_FAILED", "Ngày kết thúc phải sau ngày bắt đầu", { fieldErrors: { valid_to: "Sau ngày bắt đầu" } });
      const version = await ctx.tx(async (q) => {
        if (body.is_primary) await q.query("UPDATE account_contacts SET is_primary = false WHERE account_id = $1 AND id <> $2", [row.account_id, id]);
        const r = await q.query<{ version: number }>("UPDATE account_contacts SET role = $3, is_primary = $4, valid_from = $5, valid_to = $6, note = $7, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version", [id, body.expected_version, body.role ?? row.role, body.is_primary ?? row.is_primary, vf, vt, body.note === undefined ? row.note : body.note]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Quan hệ vừa được cập nhật", { currentVersion: row.version + 1 });
        await ctx.audit(q, { action: "account_contact.update", object_type: "account_contact", object_id: id, summary: "Cập nhật vai trò/thời hạn quan hệ người liên hệ", before: { role: row.role, valid_from: dateStr(row.valid_from), valid_to: dateStr(row.valid_to) }, after: { role: body.role ?? row.role, valid_from: vf, valid_to: vt } });
        return r.rows[0].version;
      });
      ctx.emit({ to: [customer.owner_id, ctx.member.id], type: "customer.updated", data: { id: customer.id } });
      return { status: 200, body: { data: { id, version }, meta: ctx.meta({ version }) } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Người liên hệ
  /** Tìm người liên hệ đọc được (để liên kết người đã có vào doanh nghiệp khác). */
  app.get("/api/v1/contacts", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("customer.read");
    const { q } = z.object({ q: z.string().trim().min(2).max(120) }).parse(req.query ?? {});
    const params: unknown[] = [];
    const words = fold(q).split(" ").filter(Boolean).slice(0, 6);
    const cond = words.map((w) => { params.push(`%${w}%`); return `ct.search_text LIKE $${params.length}`; }).join(" AND ");
    const rows = await ctx.q(`SELECT ct.* FROM contacts ct WHERE ct.merged_into_id IS NULL AND ${cond} ORDER BY ct.display_name LIMIT 50`, params);
    const out = [];
    for (const r of rows) {
      const custs = await customersOfContact(ctx, r.id);
      const vis = await readableCustomerIds(ctx, custs);
      if (!vis.size) continue;
      const names = await ctx.q<{ id: string; display_name: string }>("SELECT id, display_name FROM customers WHERE id = ANY($1)", [[...vis]]);
      out.push({ ...maskContactFields(ctx, { id: r.id, display_name: r.display_name, title: r.title, email: r.email, phone: r.phone_norm ?? r.phone }), customers: names });
      if (out.length >= 20) break;
    }
    return sendOk(reply, out, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Thêm người liên hệ cho khách cá nhân/doanh nghiệp (doanh nghiệp: tạo quan hệ với doanh nghiệp chính). */
  app.post("/api/v1/customers/:id/contacts", async (req, reply) =>
    withIdempotency(req, reply, "POST /customers/:id/contacts", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ display_name: z.string().trim().min(2).max(120), email: z.string().max(200).nullable().optional(), phone: z.string().max(40).nullable().optional(), title: z.string().max(120).nullable().optional(), role: zRole.optional(), confirm_duplicates: z.boolean().optional() }).parse(req.body ?? {});
      ctx.require("customer.edit");
      const { row: c } = await requireCustomer(ctx, id, "edit");
      const n = normalizeContactInput(body);
      const hits = await findContactDuplicates(ctx, n);
      const readable = await readableCustomerIds(ctx, hits.flatMap((h) => h.customer_ids));
      const visible = hits.filter((h) => h.customer_ids.some((x) => readable.has(x)));
      if (visible.length && !body.confirm_duplicates) throw new DomainError("DUPLICATE_SUSPECTED", "Có người liên hệ cùng điện thoại hoặc email trong phạm vi của bạn", { context: { candidates: visible.map((h) => ({ contact_id: h.contact_id, contact_name: h.contact_name, match_on: h.match_on, shared_contact: h.phone_shared || (h.match_on === "phone" && !h.same_name) })) } });
      const now = ctx.nowIso();
      const contactId = newId("con");
      await ctx.tx(async (q) => {
        await q.query(`INSERT INTO contacts (id, tenant_id, customer_id, display_name, email, email_norm, phone, phone_norm, phone_raw, phone_shared, verified_at, title, city, search_text, merged_into_id, created_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,false,NULL,$10,$11,$12,NULL,$13,$14,$14,1)`, [contactId, ctx.tenant.id, c.kind === "person" ? id : null, n.display_name, n.email, n.email_norm, n.phone, n.phone_norm, n.phone_raw, n.title, c.region, contactSearchText(n), ctx.member.id, now]);
        if (c.kind === "organization" && c.account_id) await q.query("INSERT INTO account_contacts (id, tenant_id, account_id, contact_id, role, is_primary, valid_from, valid_to, note, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,false,$6,NULL,NULL,$7,$8,1)", [newId("ac"), ctx.tenant.id, c.account_id, contactId, body.role ?? "other", ctx.today(), ctx.member.id, now]);
        for (const h of hits) await recordDuplicate(q, ctx.tenant.id, { object_type: "contact", a_id: h.contact_id, b_id: contactId, match_on: h.match_on, shared: h.phone_shared, same_name: h.same_name, at: now, note: "Trùng khi thêm người liên hệ: chỉ gợi ý" });
        await refreshCustomerSearch(q, id);
        await ctx.audit(q, { action: "contact.create", object_type: "contact", object_id: contactId, summary: `Thêm người liên hệ cho ${c.code}`, after: { customer_id: id, role: body.role ?? null } });
      });
      ctx.emit({ to: [c.owner_id, ctx.member.id], type: "customer.updated", data: { id } });
      return { status: 201, body: { data: { contact_id: contactId }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.patch("/api/v1/contacts/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /contacts/:id", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: z.number().int(), display_name: z.string().trim().min(2).max(120).optional(), email: z.string().max(200).nullable().optional(), phone: z.string().max(40).nullable().optional(), title: z.string().max(120).nullable().optional(), city: z.string().max(80).nullable().optional(), phone_shared: z.boolean().optional(), mark_verified: z.boolean().optional() }).parse(req.body ?? {});
      ctx.require("customer.edit");
      const { row, customer_ids } = await requireContact(ctx, id, "edit");
      assertVersion(row.version, body.expected_version, "Người liên hệ");
      const n = normalizeContactInput({ display_name: body.display_name ?? row.display_name, email: body.email === undefined ? row.email : body.email, phone: body.phone === undefined ? row.phone_raw ?? row.phone : body.phone, title: body.title === undefined ? row.title : body.title }, "contact", false);
      const methodChanged = n.phone_norm !== row.phone_norm || (n.email_norm ?? null) !== (row.email_norm ?? null);
      const verifiedAt = body.mark_verified ? ctx.nowIso() : methodChanged ? null : row.verified_at;
      const version = await ctx.tx(async (q) => {
        const r = await q.query<{ version: number }>("UPDATE contacts SET display_name = $3, email = $4, email_norm = $5, phone = $6, phone_norm = $7, phone_raw = $8, title = $9, city = $10, phone_shared = $11, verified_at = $12, search_text = $13, updated_at = $14, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version", [id, body.expected_version, n.display_name, n.email, n.email_norm, n.phone, n.phone_norm, n.phone_raw, n.title, body.city === undefined ? row.city : body.city, body.phone_shared ?? row.phone_shared, verifiedAt, contactSearchText(n), ctx.nowIso()]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Người liên hệ vừa được cập nhật", { currentVersion: row.version + 1 });
        for (const cid of customer_ids) await refreshCustomerSearch(q, cid);
        await ctx.audit(q, { action: "contact.update", object_type: "contact", object_id: id, summary: `Cập nhật người liên hệ ${n.display_name}${methodChanged ? " (đổi phương thức liên hệ: cần xác minh lại)" : ""}`, before: { title: row.title, phone_shared: row.phone_shared }, after: { title: n.title, phone_shared: body.phone_shared ?? row.phone_shared, method_changed: methodChanged } });
        return r.rows[0].version;
      });
      return { status: 200, body: { data: { id, version, verified: Boolean(verifiedAt) }, meta: ctx.meta({ version }) } };
    }, { required: true })
  );

  /** Hợp nhất liên hệ: trỏ quan hệ/đồng ý/hoạt động sang liên hệ chính; giữ bản ghi cũ (merged_into_id) + merge_records. */
  app.post("/api/v1/contacts/merge", async (req, reply) =>
    withIdempotency(req, reply, "POST /contacts/merge", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ primary_id: z.string().max(80), merged_id: z.string().max(80), reason: z.string().trim().min(5).max(500), acknowledge_shared_contact: z.boolean().optional(), expected_versions: z.strictObject({ primary: z.number().int(), merged: z.number().int() }), field_choices: z.strictObject({ display_name: z.enum(["primary", "merged"]).optional(), email: z.enum(["primary", "merged"]).optional(), phone: z.enum(["primary", "merged"]).optional(), title: z.enum(["primary", "merged"]).optional() }).optional() }).parse(req.body ?? {});
      ctx.require("customer.merge");
      if (body.primary_id === body.merged_id) throw new DomainError("VALIDATION_FAILED", "Chọn hai người liên hệ khác nhau");
      const a = await requireContact(ctx, body.primary_id, "edit");
      const b = await requireContact(ctx, body.merged_id, "edit");
      assertVersion(a.row.version, body.expected_versions.primary, "Liên hệ chính");
      assertVersion(b.row.version, body.expected_versions.merged, "Liên hệ bị hợp nhất");
      const sharedPhone = (a.row.phone_shared || b.row.phone_shared) && a.row.phone_norm && a.row.phone_norm === b.row.phone_norm && fold(a.row.display_name) !== fold(b.row.display_name);
      if (sharedPhone && !body.acknowledge_shared_contact) throw new DomainError("VALIDATION_FAILED", "Hai người chỉ trùng điện thoại dùng chung. Xác nhận đã kiểm tra là cùng một người trước khi hợp nhất.", { fieldErrors: { acknowledge_shared_contact: "Cần xác nhận" } });
      const fc = body.field_choices ?? {};
      const src = (k: "display_name" | "title") => (fc[k] === "merged" ? b.row[k] : a.row[k]);
      const email = fc.email === "merged" ? { email: b.row.email, email_norm: b.row.email_norm } : { email: a.row.email ?? b.row.email, email_norm: a.row.email_norm ?? b.row.email_norm };
      const phone = fc.phone === "merged" ? { phone: b.row.phone, phone_norm: b.row.phone_norm, phone_raw: b.row.phone_raw } : { phone: a.row.phone ?? b.row.phone, phone_norm: a.row.phone_norm ?? b.row.phone_norm, phone_raw: a.row.phone_raw ?? b.row.phone_raw };
      const P = body.primary_id;
      const MG = body.merged_id;
      const now = ctx.nowIso();
      const recId = newId("mrg");
      const affected: Record<string, number> = {};
      await ctx.tx(async (q) => {
        const up = await q.query("UPDATE contacts SET display_name = $3, title = $4, email = $5, email_norm = $6, phone = $7, phone_norm = $8, phone_raw = $9, search_text = $10, updated_at = $11, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [P, body.expected_versions.primary, src("display_name"), src("title"), email.email, email.email_norm, phone.phone, phone.phone_norm, phone.phone_raw, contactSearchText({ display_name: src("display_name"), email: email.email, phone_norm: phone.phone_norm, title: src("title") }), now]);
        if (!up.rows.length) throw new DomainError("VERSION_CONFLICT", "Liên hệ chính vừa thay đổi");
        const mg = await q.query("UPDATE contacts SET merged_into_id = $3, updated_at = $4, version = version + 1 WHERE id = $1 AND version = $2 AND merged_into_id IS NULL RETURNING id", [MG, body.expected_versions.merged, P, now]);
        if (!mg.rows.length) throw new DomainError("VERSION_CONFLICT", "Liên hệ bị hợp nhất vừa thay đổi");
        for (const [t, col] of [["account_contacts", "contact_id"], ["consents", "contact_id"], ["suppressions", "contact_id"], ["activities", "contact_id"], ["inbox_threads", "contact_id"], ["opportunities", "contact_id"], ["opportunities", "decision_maker_contact_id"], ["customers", "contact_id"], ["sequence_enrollments", "contact_id"]] as const) {
          const r = await q.query(`UPDATE ${t} SET ${col} = $1 WHERE ${col} = $2 RETURNING 1`, [P, MG]);
          affected[`${t}.${col}`] = r.rows.length;
        }
        await q.query("UPDATE duplicate_candidates SET status = 'merged', resolved_by = $3, resolved_at = $4 WHERE status = 'open' AND object_type = 'contact' AND ((a_id = $1 AND b_id = $2) OR (a_id = $2 AND b_id = $1))", [P, MG, ctx.member.id, now]);
        await q.query("INSERT INTO merge_records (id, tenant_id, object_type, primary_id, merged_id, field_choices, affected, reason, merged_by, merged_at) VALUES ($1,$2,'contact',$3,$4,$5,$6,$7,$8,$9)", [recId, ctx.tenant.id, P, MG, JSON.stringify(fc), JSON.stringify(affected), body.reason, ctx.member.id, now]);
        for (const cid of new Set([...a.customer_ids, ...b.customer_ids])) await refreshCustomerSearch(q, cid);
        await ctx.audit(q, { action: "contact.merge", object_type: "contact", object_id: P, summary: `Hợp nhất người liên hệ ${b.row.display_name} vào ${a.row.display_name}`, reason: body.reason, after: { merge_record_id: recId, affected } });
      });
      return { status: 200, body: { data: { primary_id: P, merged_id: MG, merge_record_id: recId, affected }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Quyền liên hệ theo kênh + mục đích (có lịch sử)
  app.get("/api/v1/customers/:id/consents", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    await requireCustomer(ctx, id, "read");
    const contacts = await ctx.q(`SELECT ct.id, ct.display_name, ct.phone_norm, ct.email_norm FROM contacts ct WHERE ${CUSTOMER_CONTACTS_SQL}`, [id]);
    const ids = contacts.map((c) => c.id);
    const history = await ctx.q("SELECT * FROM consents WHERE customer_id = $1 OR contact_id = ANY($2) ORDER BY recorded_at DESC", [id, ids]);
    const sup = await ctx.q("SELECT * FROM suppressions WHERE customer_id = $1 OR contact_id = ANY($2) ORDER BY created_at DESC", [id, ids]);
    const members = await membersLite(ctx, [...history.map((h) => h.recorded_by), ...sup.map((s) => s.created_by), ...sup.map((s) => s.lifted_by)]);
    const qq = qOf(ctx);
    const matrix = [];
    for (const c of contacts) for (const ch of ["phone", "email", "zalo", "sms"]) for (const pu of ["care", "transactional", "marketing"]) {
      const r = await contactability(qq, { customer_id: id, contact_id: c.id, channel: ch, purpose: pu });
      matrix.push({ contact_id: c.id, contact_name: c.display_name, channel: ch, channel_label: CHANNEL_LABELS[ch], purpose: pu, purpose_label: PURPOSE_LABELS[pu], ...r });
    }
    return sendOk(reply, {
      history: history.map((h) => ({ id: h.id, contact_id: h.contact_id, channel: h.channel, purpose: h.purpose, status: h.status, source: h.source, text_version: h.text_version, recorded_at: iso(h.recorded_at), recorded_by: lite(members, h.recorded_by), revoked_at: iso(h.revoked_at), superseded_at: iso(h.superseded_at), current: !h.superseded_at, note: h.note })),
      suppressions: sup.map((s) => ({ id: s.id, contact_id: s.contact_id, channel: s.channel, purpose: s.purpose, reason: s.reason, created_by: lite(members, s.created_by), created_at: iso(s.created_at), lifted_at: iso(s.lifted_at), lifted_by: lite(members, s.lifted_by), active: !s.lifted_at })),
      matrix,
      note: "Kết quả kiểm tra tại thời điểm xem; hệ thống kiểm tra lại ngay trước khi gửi hoặc lập việc"
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }));
  });

  app.post("/api/v1/customers/:id/consents", async (req, reply) =>
    withIdempotency(req, reply, "POST /customers/:id/consents", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ contact_id: z.string().max(80).nullable().optional(), channel: zChannel, purpose: zPurpose, status: z.enum(["granted", "denied", "withdrawn", "unknown"]), source: z.string().trim().min(3).max(200), text_version: z.string().trim().max(40).nullable().optional(), note: z.string().trim().max(300).nullable().optional() }).parse(req.body ?? {});
      ctx.require("consent.manage");
      const { row: c } = await requireCustomer(ctx, id, "read");
      if (body.contact_id) {
        const ids = (await ctx.q<{ id: string }>(`SELECT ct.id FROM contacts ct WHERE ${CUSTOMER_CONTACTS_SQL}`, [id])).map((r) => r.id);
        if (!ids.includes(body.contact_id)) throw new DomainError("VALIDATION_FAILED", "Người liên hệ không thuộc khách hàng này", { fieldErrors: { contact_id: "Không hợp lệ" } });
      }
      const now = ctx.nowIso();
      const revoke = body.status === "withdrawn" || body.status === "denied";
      const consentId = newId("cst");
      const out = await ctx.tx(async (q) => {
        let suppressionId: string | null = null;
        // 1. Từ chối/rút lại: cập nhật danh sách chặn TRƯỚC khi lập hoặc gửi việc mới
        if (revoke) {
          const exists = (await q.query<{ id: string }>("SELECT id FROM suppressions WHERE lifted_at IS NULL AND customer_id = $1 AND coalesce(contact_id,'') = coalesce($2,'') AND channel = $3 AND purpose = $4", [id, body.contact_id ?? null, body.channel, body.purpose])).rows[0];
          if (exists) suppressionId = exists.id;
          else {
            suppressionId = newId("sup");
            await q.query("INSERT INTO suppressions (id, tenant_id, customer_id, contact_id, lead_id, channel, purpose, reason, created_by, created_at) VALUES ($1,$2,$3,$4,NULL,$5,$6,$7,$8,$9)", [suppressionId, ctx.tenant.id, id, body.contact_id ?? null, body.channel, body.purpose, `Khách ${body.status === "withdrawn" ? "rút lại đồng ý" : "từ chối"} ${PURPOSE_LABELS[body.purpose].toLowerCase()} qua ${CHANNEL_LABELS[body.channel]} (${body.source})`, ctx.member.id, now]);
          }
        }
        // 2. Giữ lịch sử: bản ghi cũ cùng kênh + mục đích được đánh dấu thay thế, không ghi đè
        await q.query("UPDATE consents SET superseded_at = $5 WHERE superseded_at IS NULL AND customer_id = $1 AND coalesce(contact_id,'') = coalesce($2,'') AND channel = $3 AND purpose = $4", [id, body.contact_id ?? null, body.channel, body.purpose, now]);
        await q.query("INSERT INTO consents (id, tenant_id, customer_id, contact_id, lead_id, channel, purpose, status, source, text_version, recorded_at, recorded_by, revoked_at, superseded_at, note) VALUES ($1,$2,$3,$4,NULL,$5,$6,$7,$8,$9,$10,$11,$12,NULL,$13)", [consentId, ctx.tenant.id, id, body.contact_id ?? null, body.channel, body.purpose, body.status, body.source, body.text_version ?? null, now, ctx.member.id, revoke ? now : null, body.note ?? null]);
        await ctx.audit(q, { action: revoke ? "consent.revoke" : "consent.record", object_type: "customer", object_id: id, summary: `${revoke ? "Rút lại/từ chối" : "Ghi nhận"} quyền liên hệ ${CHANNEL_LABELS[body.channel]} · ${PURPOSE_LABELS[body.purpose]} của ${c.code}`, reason: body.note ?? body.source, after: { consent_id: consentId, status: body.status, suppression_id: suppressionId } });
        if (revoke) await ctx.outbox(q, { aggregate_type: "customer", aggregate_id: id, aggregate_version: c.version, type: "ConsentRevoked", payload: { customer_id: id, contact_id: body.contact_id ?? null, consent_id: consentId, channel: body.channel, purpose: body.purpose, suppression_id: suppressionId } });
        return { consent_id: consentId, suppression_id: suppressionId };
      });
      const warnings: string[] = [];
      if (body.status === "granted") {
        const still = await ctx.q("SELECT id FROM suppressions WHERE lifted_at IS NULL AND (customer_id = $1 OR contact_id = $2) AND (channel IS NULL OR channel = $3) AND (purpose IS NULL OR purpose = $4)", [id, body.contact_id ?? "", body.channel, body.purpose]);
        if (still.length) warnings.push("Khách vẫn đang trong danh sách chặn cho kênh/mục đích này; gỡ chặn là thao tác riêng có lý do");
      }
      ctx.emit({ to: [c.owner_id, ctx.member.id], type: "customer.updated", data: { id } });
      return { status: 201, body: { data: out, meta: ctx.meta({ warnings }) } };
    }, { required: true })
  );

  app.post("/api/v1/customers/:id/suppressions", async (req, reply) =>
    withIdempotency(req, reply, "POST /customers/:id/suppressions", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ contact_id: z.string().max(80).nullable().optional(), channel: zChannel.nullable().optional(), purpose: zPurpose.nullable().optional(), reason: z.string().trim().min(3).max(300) }).parse(req.body ?? {});
      ctx.require("consent.manage");
      const { row: c } = await requireCustomer(ctx, id, "read");
      const sid = newId("sup");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO suppressions (id, tenant_id, customer_id, contact_id, lead_id, channel, purpose, reason, created_by, created_at) VALUES ($1,$2,$3,$4,NULL,$5,$6,$7,$8,$9)", [sid, ctx.tenant.id, id, body.contact_id ?? null, body.channel ?? null, body.purpose ?? null, body.reason, ctx.member.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "suppression.add", object_type: "customer", object_id: id, summary: `Thêm danh sách chặn liên hệ cho ${c.code}`, reason: body.reason, after: { suppression_id: sid, channel: body.channel ?? null, purpose: body.purpose ?? null } });
        await ctx.outbox(q, { aggregate_type: "customer", aggregate_id: id, aggregate_version: c.version, type: "ConsentRevoked", payload: { customer_id: id, contact_id: body.contact_id ?? null, channel: body.channel ?? null, purpose: body.purpose ?? null, suppression_id: sid } });
      });
      ctx.emit({ to: [c.owner_id, ctx.member.id], type: "customer.updated", data: { id } });
      return { status: 201, body: { data: { id: sid }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/suppressions/:id/lift", async (req, reply) =>
    withIdempotency(req, reply, "POST /suppressions/:id/lift", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: z.string().trim().min(5).max(300) }).parse(req.body ?? {});
      ctx.require("consent.manage");
      const s = (await ctx.q("SELECT * FROM suppressions WHERE id = $1 AND lifted_at IS NULL", [id]))[0];
      if (!s || !s.customer_id) throw new DomainError("NOT_FOUND");
      const { row: c } = await requireCustomer(ctx, s.customer_id, "edit");
      await ctx.tx(async (q) => {
        await q.query("UPDATE suppressions SET lifted_at = $2, lifted_by = $3 WHERE id = $1 AND lifted_at IS NULL", [id, ctx.nowIso(), ctx.member.id]);
        await ctx.audit(q, { action: "suppression.lift", object_type: "customer", object_id: c.id, summary: `Gỡ danh sách chặn liên hệ của ${c.code}`, reason: body.reason, before: { suppression_id: id, reason: s.reason } });
      });
      ctx.emit({ to: [c.owner_id, ctx.member.id], type: "customer.updated", data: { id: c.id } });
      return { status: 200, body: { data: { id, lifted: true }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Yêu cầu dữ liệu cá nhân (xuất/sửa/xoá) tối thiểu
  app.post("/api/v1/customers/:id/data-requests", async (req, reply) =>
    withIdempotency(req, reply, "POST /customers/:id/data-requests", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ kind: z.enum(["export", "correct", "delete"]), requested_via: z.string().trim().min(3).max(200), note: z.string().trim().max(500).nullable().optional(), due_at: z.string().datetime({ offset: true }).nullable().optional() }).parse(req.body ?? {});
      ctx.requireAny("consent.manage", "data_request.manage");
      const { row: c } = await requireCustomer(ctx, id, "read");
      // Người chịu trách nhiệm: chính người tiếp nhận nếu có quyền xử lý; nếu không, giám đốc kinh doanh (nhân sự đồng bộ từ HR)
      const owner = ctx.has("data_request.manage") ? ctx.member.id : (await ctx.q<{ id: string }>("SELECT m.id FROM members m JOIN memberships ms ON ms.member_id = m.id WHERE 'sales_director' = ANY(ms.roles) AND ms.status = 'active' AND m.status = 'active' ORDER BY (m.hr_source_ref IS NULL), m.id LIMIT 1"))[0]?.id ?? null;
      const drId = newId("dr");
      const due = body.due_at ?? new Date(ctx.now().getTime() + 14 * 86_400_000).toISOString();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO data_requests (id, tenant_id, customer_id, kind, status, identity_verified, owner_id, requested_via, note, created_by, created_at, due_at, closed_at, version) VALUES ($1,$2,$3,$4,'open',false,$5,$6,$7,$8,$9,$10,NULL,1)", [drId, ctx.tenant.id, id, body.kind, owner, body.requested_via, body.note ?? null, ctx.member.id, ctx.nowIso(), due]);
        await ctx.audit(q, { action: "data_request.create", object_type: "customer", object_id: id, summary: `Tiếp nhận yêu cầu ${body.kind === "export" ? "xuất" : body.kind === "correct" ? "sửa" : "xoá"} dữ liệu của ${c.code}`, after: { data_request_id: drId } });
        if (owner) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [owner], kind: "data_request.created", title: `Yêu cầu dữ liệu cá nhân của ${c.code}`, body: "Cần kiểm tra danh tính và quy tắc lưu giữ trước khi xử lý", link: `/customers/${id}?tab=consent`, object_type: "data_request", object_id: drId, actor_member_id: ctx.member.id, at: ctx.nowIso() });
      });
      return { status: 201, body: { data: { id: drId, status: "open", owner_id: owner }, meta: ctx.meta({ warnings: ["Yêu cầu đi vào quy trình có người chịu trách nhiệm; hệ thống không tự xoá dữ liệu. Hạn lưu và nghĩa vụ giữ dữ liệu theo chính sách của doanh nghiệp."] }) } };
    }, { required: true })
  );

  app.post("/api/v1/data-requests/:id/transition", async (req, reply) =>
    withIdempotency(req, reply, "POST /data-requests/:id/transition", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ to: z.enum(["in_progress", "completed", "rejected"]), expected_version: z.number().int(), identity_verified: z.boolean().optional(), note: z.string().trim().min(3).max(500) }).parse(req.body ?? {});
      ctx.require("data_request.manage");
      const d = (await ctx.q("SELECT * FROM data_requests WHERE id = $1", [id]))[0];
      if (!d || !d.customer_id) throw new DomainError("NOT_FOUND");
      await requireCustomer(ctx, d.customer_id, "read");
      assertVersion(d.version, body.expected_version, "Yêu cầu dữ liệu");
      assertTransition("data_request", d.status, body.to);
      const verified = body.identity_verified ?? d.identity_verified;
      if (body.to === "completed" && !verified) throw new DomainError("VALIDATION_FAILED", "Cần kiểm tra danh tính người yêu cầu trước khi hoàn tất", { fieldErrors: { identity_verified: "Bắt buộc" } });
      const version = await ctx.tx(async (q) => {
        const r = await q.query<{ version: number }>("UPDATE data_requests SET status = $3, identity_verified = $4, note = coalesce(note,'') || $5, closed_at = $6, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version", [id, body.expected_version, body.to, verified, ` · ${body.note}`, body.to === "in_progress" ? null : ctx.nowIso()]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Yêu cầu vừa thay đổi");
        await ctx.audit(q, { action: `data_request.${body.to}`, object_type: "data_request", object_id: id, summary: `Chuyển yêu cầu dữ liệu sang ${body.to}`, reason: body.note });
        return r.rows[0].version;
      });
      return { status: 200, body: { data: { id, status: body.to, version }, meta: ctx.meta({ version }) } };
    }, { required: true })
  );

  // Danh sách khách cần cho bộ chọn (liên kết doanh nghiệp): tên + mã, đã lọc quyền
  app.get("/api/v1/customers-lookup", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("customer.read");
    const { q } = z.object({ q: z.string().trim().max(120).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    const where = ["c.merged_into_id IS NULL", customerVisibilitySql(ctx, "c", params)];
    if (q) for (const w of fold(q).split(" ").filter(Boolean).slice(0, 6)) { params.push(`%${w}%`); where.push(`c.search_text LIKE $${params.length}`); }
    const rows = await ctx.q(`SELECT c.id, c.code, c.display_name, c.kind FROM customers c WHERE ${where.join(" AND ")} ORDER BY c.display_name LIMIT 30`, params);
    return sendOk(reply, rows, ctx.meta());
  });
}
