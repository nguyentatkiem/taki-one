/**
 * G2 · Tìm kiếm toàn cục (đặc tả mục 4): tên có hoặc không dấu, mã bản ghi, email hoặc điện thoại đã chuẩn hoá (normalizePhone)
 * trên lead, khách hàng, cơ hội. Áp dụng quyền TRƯỚC khi đếm và hiển thị: tổng chỉ đếm bản ghi đọc được, không rò rỉ số bản ghi cấm.
 * Thu hồi chia sẻ có hiệu lực ngay (visibility SQL đọc record_shares mỗi request, AC20). RLS chặn chéo doanh nghiệp.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { LEAD_STATUS_LABELS, OPPORTUNITY_STATUS_LABELS } from "@taki/contracts";
import { fold, normalizeEmail, normalizePhone } from "@taki/domain";
import { iso, money, sendOk } from "../../http";
import { lite, membersLite } from "../../lib/common";
import { customerVisibilitySql, leadVisibilitySql, maskContactFields, opportunityVisibilitySql } from "../../lib/access";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { customerSearchSql } from "./g2-customers";
import { KIND_LABELS, LIFECYCLE_LABELS } from "./g2-shared";

function p(params: unknown[], v: unknown): string {
  params.push(v);
  return `$${params.length}`;
}

/** Tìm kiếm toàn cục có lọc quyền (dùng chung cho /api/v1/search và cầu nối TAKI ONE /api/taki/v1/search). */
export async function runCrmSearch(ctx: Ctx, f: { q: string; types?: string; limit?: number }) {
  const types = new Set((f.types ?? "customer,lead,opportunity").split(",").map((s) => s.trim()));
  const limit = f.limit ?? 10;
  const q = f.q;
  const words = fold(q).split(" ").filter(Boolean).slice(0, 8);
  const ph = normalizePhone(q);
  const em = normalizeEmail(q);
  const interpreted = { folded: fold(q), phone: ph.ok ? ph.e164 : null, email: em.ok ? em.normalized : null, code: /^[A-Za-z]{1,4}-\d{1,6}$/.test(q) ? q.toUpperCase() : null };
  const groups: Record<string, { total: number; items: unknown[]; available: boolean; reason?: string }> = {};

  if (types.has("customer")) {
    if (!ctx.has("customer.read")) groups.customer = { total: 0, items: [], available: false, reason: "Bạn không có quyền xem khách hàng" };
    else {
      const params: unknown[] = [];
      const cond = customerSearchSql("c", q, params);
      const vis = customerVisibilitySql(ctx, "c", params);
      const ph = p(params, `%${interpreted.folded}%`);
      const rows = await ctx.q(`SELECT c.id, c.code, c.kind, c.display_name, c.region, c.lifecycle, c.owner_id, c.contact_id, c.account_id, c.is_test FROM customers c WHERE c.merged_into_id IS NULL AND ${cond} AND ${vis} ORDER BY (c.search_text LIKE ${ph}) DESC, c.display_name`, params);
      const pick = rows.slice(0, limit);
      const members = await membersLite(ctx, pick.map((r) => r.owner_id));
      const cids = pick.filter((r) => r.contact_id).map((r) => r.contact_id);
      const cons = cids.length ? await ctx.q("SELECT id, phone_norm, email FROM contacts WHERE id = ANY($1)", [cids]) : [];
      groups.customer = {
        total: rows.length, available: true,
        items: pick.map((r) => {
          const ct = cons.find((x) => x.id === r.contact_id);
          const m = ct ? maskContactFields(ctx, { phone: ct.phone_norm, email: ct.email }) : null;
          return { type: "customer", id: r.id, code: r.code, title: r.display_name, subtitle: [KIND_LABELS[r.kind], r.region, LIFECYCLE_LABELS[r.lifecycle]].filter(Boolean).join(" · "), contact: m ? [m.phone, m.email].filter(Boolean).join(" · ") : null, status: r.lifecycle, status_label: LIFECYCLE_LABELS[r.lifecycle], owner: lite(members, r.owner_id), is_test: r.is_test, link: `/customers/${r.id}` };
        })
      };
    }
  }

  if (types.has("lead")) {
    if (!ctx.has("lead.read") && ctx.scope !== "shared_only") groups.lead = { total: 0, items: [], available: false, reason: "Bạn không có quyền xem lead" };
    else {
      const params: unknown[] = [];
      const parts: string[] = [];
      if (words.length) parts.push(`(${words.map((w) => `l.search_text LIKE ${p(params, `%${w}%`)}`).join(" AND ")})`);
      parts.push(`upper(l.code) = ${p(params, q.toUpperCase())}`);
      if (interpreted.phone) parts.push(`l.phone_norm = ${p(params, interpreted.phone)}`);
      if (interpreted.email) parts.push(`lower(l.email_norm) = lower(${p(params, interpreted.email)})`);
      const vis = leadVisibilitySql(ctx, "l", params);
      const ph = p(params, `%${interpreted.folded}%`);
      const rows = await ctx.q(`SELECT l.id, l.code, l.full_name, l.org_name, l.status, l.owner_id, l.phone_norm, l.email, l.is_test, l.received_at FROM leads l WHERE l.merged_into_id IS NULL AND (${parts.join(" OR ")}) AND ${vis} ORDER BY (l.search_text LIKE ${ph}) DESC, l.received_at DESC`, params);
      const pick = rows.slice(0, limit);
      const members = await membersLite(ctx, pick.map((r) => r.owner_id));
      groups.lead = {
        total: rows.length, available: true,
        items: pick.map((r) => {
          const m = maskContactFields(ctx, { phone: r.phone_norm, email: r.email });
          return { type: "lead", id: r.id, code: r.code, title: r.full_name ?? r.org_name ?? r.code, subtitle: r.org_name ?? null, contact: [m.phone, m.email].filter(Boolean).join(" · ") || null, status: r.status, status_label: LEAD_STATUS_LABELS[r.status] ?? r.status, owner: lite(members, r.owner_id), is_test: r.is_test, at: iso(r.received_at), link: `/leads/${r.id}` };
        })
      };
    }
  }

  if (types.has("opportunity")) {
    const params: unknown[] = [];
    const parts: string[] = [];
    if (words.length) parts.push(`(${words.map((w) => `o.search_text LIKE ${p(params, `%${w}%`)}`).join(" AND ")})`);
    parts.push(`upper(o.code) = ${p(params, q.toUpperCase())}`);
    const vis = opportunityVisibilitySql(ctx, "o", params);
    const ph = p(params, `%${interpreted.folded}%`);
    const rows = await ctx.q(`SELECT o.id, o.code, o.name, o.status, o.amount::text AS amount, o.currency, o.owner_id, o.is_test, ps.name AS stage_name, c.display_name AS customer_name FROM opportunities o JOIN pipeline_stages ps ON ps.id = o.stage_id JOIN customers c ON c.id = o.customer_id WHERE (${parts.join(" OR ")}) AND ${vis} ORDER BY (o.search_text LIKE ${ph}) DESC, (o.status = 'open') DESC, o.updated_at DESC`, params);
    const pick = rows.slice(0, limit);
    const members = await membersLite(ctx, pick.map((r) => r.owner_id));
    groups.opportunity = {
      total: rows.length, available: true,
      items: pick.map((r) => ({ type: "opportunity", id: r.id, code: r.code, title: `${r.name} · ${r.customer_name}`, subtitle: r.stage_name, amount: money(r.amount), currency: r.currency, status: r.status, status_label: OPPORTUNITY_STATUS_LABELS[r.status] ?? r.status, owner: lite(members, r.owner_id), is_test: r.is_test, link: `/opportunities/${r.id}` }))
    };
  }
  const total = Object.values(groups).reduce((a, g) => a + g.total, 0);
  return { q, interpreted, total, groups };
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/search", async (req, reply) => {
    const ctx = req.ctx;
    const f = z.object({ q: z.string().trim().min(2, "Nhập ít nhất 2 ký tự").max(120), types: z.string().max(60).optional(), limit: z.coerce.number().int().min(1).max(50).optional() }).parse(req.query ?? {});
    const r = await runCrmSearch(ctx, f);
    return sendOk(reply, r, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", definition_version: "search-v1", warnings: ["Kết quả và số đếm chỉ gồm bản ghi bạn được xem"] }));
  });
}
