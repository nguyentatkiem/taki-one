/**
 * G2 · Công cụ giới thiệu: chiến dịch (M10), kho nội dung (M11, nguồn App 06 mô phỏng), link + QR (M12), coupon (M13),
 * redirect công khai /api/v1/r/:token (AC11, AC13).
 * Quyền: program.read (xem chiến dịch/tài nguyên), campaign.manage, asset.manage, link.manage, coupon.manage.
 * Link/coupon thuộc đối tác: danh sách lọc theo phạm vi (lib/access partnerFilter); membership phải dùng được (assertMembershipUsable, AC06/AC07).
 */
import type { FastifyInstance, FastifyReply } from "fastify";
import type { Queryable } from "@taki/db";
import { ASSET_STATE, DomainError, LINK_STATE, PROGRAM_STATE, labelOf, zDate, zExpectedVersion, zIsoTime, zReason } from "@taki/contracts";
import { TransitionError, containsPii, newId } from "@taki/domain";
import { z } from "zod";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { iso, sendOk, dateStr } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { nextCode } from "../../lib/codes";
import { assertVersion, membersLite } from "../../lib/common";
import { auditDenied, canSeePartner, partnerFilter, visiblePartnerIds } from "../../lib/access";
import { assertMembershipUsable, loadMembership, membershipBlocker } from "../../lib/membership";
import { notify } from "../../lib/notify";
import { effectiveVersion } from "../../lib/g2-policy";
import { assertDestination, destinationWithUtm, linkExpiry, linkStats, linkStatus, linkUrl, newLinkToken, type LinkRow } from "../../lib/g2-links";
import { loadProgram } from "./g2-programs";

const ASSET_KIND_LABEL: Record<string, string> = { post: "Văn bản", faq: "Tài liệu", video: "Video", image: "Hình ảnh", message: "Thông điệp" };
const CAMPAIGN_MACHINE: Record<string, string[]> = { draft: ["active"], active: ["paused", "ended"], paused: ["active", "ended"], ended: [] };

async function app06Status(ctx: Ctx): Promise<{ status: string; sandbox: boolean; label: string }> {
  const r = (await ctx.q<{ status: string; sandbox_enabled: boolean }>("SELECT status, sandbox_enabled FROM integrations WHERE kind = 'app06'"))[0];
  const connected = r?.status === "connected";
  return { status: r?.status ?? "not_connected", sandbox: Boolean(r?.sandbox_enabled), label: connected ? "Nguồn App 06" : "Nguồn App 06 · Bản thiết kế mẫu (chưa kết nối thật)" };
}

// ---------------------------------------------------------------- Link: tạo dùng chung cho nhân viên và cổng

export interface LinkCreateInput { membership_id: string; landing_id: string; campaign_id: string; destination_url?: string; channel_label?: string }

/**
 * Tạo link (ReferralLinkCreate). Đọc NGOÀI transaction, ghi trong transaction.
 * partnerId: phiên cổng → membership phải thuộc đúng đối tác (khác → 404).
 */
export async function createReferralLink(ctx: Ctx, b: LinkCreateInput, opts: { partnerId?: string } = {}) {
  const m = (await ctx.q<{ id: string; code: string; partner_id: string; program_id: string; valid_to: string | null }>("SELECT id, code, partner_id, program_id, valid_to::text FROM partner_memberships WHERE id = $1 OR code = $1", [b.membership_id]))[0];
  if (!m || (opts.partnerId ? m.partner_id !== opts.partnerId : !(await canSeePartner(ctx, m.partner_id)))) {
    if (opts.partnerId) await auditDenied(ctx, "membership", b.membership_id, "Đối tác tạo link trên membership không thuộc mình");
    throw new DomainError("NOT_FOUND", "Không tìm thấy membership trong phạm vi của bạn");
  }
  const program = (await ctx.q<{ id: string; code: string; landing_hosts: string[]; ends_on: string | null; state: string }>("SELECT id, code, landing_hosts, ends_on::text, state FROM programs WHERE id = $1", [m.program_id]))[0];
  const campaign = (await ctx.q<{ id: string; code: string; program_id: string; state: string; landing_id: string | null }>("SELECT id, code, program_id, state, landing_id FROM campaigns WHERE id = $1 OR code = $1", [b.campaign_id]))[0];
  if (!campaign || campaign.program_id !== m.program_id) throw new DomainError("VALIDATION_FAILED", "Chiến dịch không thuộc chương trình của membership", { fieldErrors: { campaign_id: "Không thuộc chương trình" } });
  if (campaign.state !== "active") throw new DomainError("GATE_FAILED", `Chiến dịch ${campaign.code} chưa hoạt động`, { fieldErrors: { campaign_id: "Chưa hoạt động" } });
  if (program.state !== "active") throw new DomainError("GATE_FAILED", `Chương trình ${program.code} chưa mở`);
  const landing = (await ctx.q<{ id: string; code: string; program_id: string | null; url: string; host: string; allowed: boolean; state: string; title: string }>("SELECT id, code, program_id, url, host, allowed, state, title FROM landings WHERE id = $1 OR code = $1", [b.landing_id]))[0];
  if (!landing || landing.program_id !== m.program_id) throw new DomainError("URL_BLOCKED", "Landing không thuộc chương trình của membership", { fieldErrors: { landing_id: "Không thuộc chương trình" } });
  if (!landing.allowed || landing.state !== "active" || !program.landing_hosts.map((h) => h.toLowerCase()).includes(landing.host.toLowerCase())) throw new DomainError("URL_BLOCKED", `Landing ${landing.code} không thuộc danh sách được phép`, { fieldErrors: { landing_id: "Không được phép" } });
  // Đích đến: landing được phép (mặc định) hoặc link sâu cùng host đã qua kiểm tra (AC11)
  assertDestination(landing.url, [landing.host]);
  const dest = b.destination_url ? assertDestination(b.destination_url, [landing.host]).toString() : null;
  if (b.channel_label && containsPii(b.channel_label)) throw new DomainError("VALIDATION_FAILED", "Tên kênh không được chứa email hoặc số điện thoại", { fieldErrors: { channel_label: "Có dữ liệu cá nhân" } });
  const now = ctx.nowIso();
  const domain = String(ctx.setting("link_domain", "go.example.test"));
  const exp = linkExpiry(now, program.ends_on, m.valid_to);
  return ctx.tx(async (q) => {
    await assertMembershipUsable(q, m.id, now, opts.partnerId);
    const id = newId("lnk");
    const code = await nextCode(q, ctx.tenant.id, "LNK");
    let token = newLinkToken();
    for (let i = 0; i < 5 && (await q.query("SELECT 1 FROM referral_links WHERE token = $1", [token])).rows.length; i++) token = newLinkToken();
    const url = linkUrl(domain, token);
    if (containsPii(url)) throw new DomainError("VALIDATION_FAILED", "Link sinh ra chứa dữ liệu nhận dạng; thử lại");
    const utm = { utm_source: "partner", utm_medium: "referral", utm_campaign: campaign.code };
    await q.query("INSERT INTO referral_links (id, tenant_id, code, token, partner_id, membership_id, landing_id, campaign_id, url, utm, channel_label, expires_at, state, simulated, created_by, created_at, destination_url) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'active',$13,$14,$15,$16)", [id, ctx.tenant.id, code, token, m.partner_id, m.id, landing.id, campaign.id, url, JSON.stringify(utm), b.channel_label ?? null, exp.expires_at, ctx.isDemoTenant, ctx.member.id, now, dest]);
    await ctx.audit(q, { action: "referral_link.created", object_type: "referral_link", object_id: id, summary: `Tạo link ${code} (${m.code}, ${campaign.code}, ${landing.code})`, after: { landing: landing.code, campaign: campaign.code, deep_link: Boolean(dest), expires_at: exp.expires_at } });
    await ctx.outbox(q, { aggregate_type: "referral_link", aggregate_id: id, aggregate_version: 1, type: "ReferralLinkCreated", payload: { id, code, partner_id: m.partner_id, membership_id: m.id, version: 1 } });
    return { id, code, url, expires_at: exp.expires_at, state: "active", expiry_basis: exp.basis, simulated: ctx.isDemoTenant, tracking: ctx.isDemoTenant ? "Chưa triển khai" : "Theo cấu hình", destination: dest ?? landing.url, landing: { code: landing.code, title: landing.title, host: landing.host }, campaign: campaign.code, partner_id: m.partner_id };
  });
}

/** Danh sách link trong phạm vi (phiên cổng: chỉ của mình). */
export async function listLinks(ctx: Ctx, filter: { partnerIds: "all" | string[]; state?: string; campaign?: string; partner?: string }) {
  const rows = await ctx.q<LinkRow & { partner_code: string; partner_name: string; m_code: string; m_state: string; m_valid_to: string | null; p_status: string; program_code: string; landing_code: string; landing_title: string; landing_host: string; landing_url: string; campaign_code: string | null; campaign_name: string | null }>(
    `SELECT l.*, p.code AS partner_code, p.name AS partner_name, m.code AS m_code, m.state AS m_state, m.valid_to::text AS m_valid_to, p.status AS p_status, pr.code AS program_code,
            d.code AS landing_code, d.title AS landing_title, d.host AS landing_host, d.url AS landing_url, c.code AS campaign_code, c.name AS campaign_name
       FROM referral_links l JOIN partners p ON p.id = l.partner_id JOIN partner_memberships m ON m.id = l.membership_id JOIN programs pr ON pr.id = m.program_id
       JOIN landings d ON d.id = l.landing_id LEFT JOIN campaigns c ON c.id = l.campaign_id
      ORDER BY l.created_at DESC`
  );
  const now = ctx.nowIso();
  const visible = rows.filter((r) => filter.partnerIds === "all" || filter.partnerIds.includes(r.partner_id)).filter((r) => (!filter.partner || r.partner_code === filter.partner || r.partner_id === filter.partner) && (!filter.campaign || r.campaign_code === filter.campaign));
  const stats = await ctx.tx((q) => linkStats(q, visible.map((r) => r.id)));
  const mapped = visible.map((r) => {
    const st = linkStatus(r, { state: r.m_state, valid_to: r.m_valid_to, partner_status: r.p_status }, now);
    return {
      id: r.id,
      code: r.code,
      url: r.url,
      state: st.state,
      state_label: labelOf(LINK_STATE, st.state),
      state_reason: st.reason,
      stored_state: r.state,
      expires_at: iso(r.expires_at),
      partner_id: r.partner_id,
      partner_code: r.partner_code,
      partner_name: r.partner_name,
      membership_code: r.m_code,
      program_code: r.program_code,
      landing: { code: r.landing_code, title: r.landing_title, host: r.landing_host, url: r.landing_url },
      destination: r.destination_url ?? r.landing_url,
      campaign: r.campaign_code ? { code: r.campaign_code, name: r.campaign_name } : null,
      channel_label: r.channel_label,
      simulated: r.simulated,
      tracking: r.simulated ? "Chưa triển khai" : "Theo cấu hình",
      created_at: iso(r.created_at),
      stats: stats.get(r.id) ?? { clicks_valid: 0, clicks_invalid: 0, tracking_gaps: 0 }
    };
  });
  return filter.state ? mapped.filter((x) => x.state === filter.state) : mapped;
}

/** Tài nguyên: dùng (tải/sao chép) bản còn hiệu lực; thu hồi/hết hạn → chặn tải mới (REVOKED). Ghi asset_usages để báo khi thu hồi. */
export async function useAsset(ctx: Ctx, ref: string, partnerId: string) {
  const a = (await ctx.q<{ id: string; code: string; title: string; kind: string; body: string | null; source_ref: string | null; state: string; expires_on: string | null; program_id: string | null; content_version: number; revoke_reason: string | null }>("SELECT id, code, title, kind, body, source_ref, state, expires_on::text, program_id, content_version, revoke_reason FROM assets WHERE id = $1 OR code = $1", [ref]))[0];
  const ms = await ctx.q<{ id: string; program_id: string }>("SELECT id, program_id FROM partner_memberships WHERE partner_id = $1", [partnerId]);
  if (!a || !a.program_id || !ms.some((m) => m.program_id === a.program_id)) {
    await auditDenied(ctx, "asset", ref, "Đối tác truy cập tài nguyên ngoài chương trình của mình");
    throw new DomainError("NOT_FOUND");
  }
  if (a.state === "revoked") throw new DomainError("REVOKED", `Tài nguyên ${a.code} đã bị thu hồi${a.revoke_reason ? `: ${a.revoke_reason}` : ""}. Không tải mới; ngừng dùng bản đã có nếu còn.`);
  if (a.state === "expired" || (a.expires_on && a.expires_on < ctx.today())) throw new DomainError("REVOKED", `Tài nguyên ${a.code} đã hết hạn sử dụng`);
  const now = ctx.nowIso();
  const membership = ms.find((m) => m.program_id === a.program_id)!;
  await ctx.tx(async (q) => {
    const mb = await loadMembership(q, membership.id);
    const block = mb ? membershipBlocker(mb, now) : { code: "MEMBERSHIP_INACTIVE" as const, message: "Không có membership" };
    if (block) throw new DomainError(block.code, block.message);
    const r = await q.query("INSERT INTO asset_usages (id, tenant_id, asset_id, partner_id, content_version, used_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id, asset_id, partner_id, content_version) DO NOTHING RETURNING id", [newId("asu"), ctx.tenant.id, a.id, partnerId, a.content_version, now]);
    if (r.rows.length) {
      await ctx.audit(q, { action: "asset.used", object_type: "asset", object_id: a.id, summary: `Tải/sao chép ${a.code} v${a.content_version}` });
      await ctx.outbox(q, { aggregate_type: "asset", aggregate_id: a.id, type: "AssetUsed", payload: { id: a.id, partner_id: partnerId, content_version: a.content_version } });
    }
  });
  return { id: a.id, code: a.code, title: a.title, kind: a.kind, kind_label: ASSET_KIND_LABEL[a.kind] ?? a.kind, content_version: Number(a.content_version), body: a.body, source_ref: a.source_ref, used_at: now, note: "Sao chép nội dung không đồng nghĩa đã đăng bài hay gửi cho khách." };
}

// ---------------------------------------------------------------- Đăng ký route

const zCampaignCreate = z.strictObject({
  program_id: z.string().min(1).max(60),
  name: z.string().trim().min(3).max(120),
  landing_id: z.string().min(1).max(60),
  products: z.array(z.string().trim().regex(/^[A-Z0-9][A-Z0-9-]{1,29}$/)).max(20).optional(),
  audience: z.string().trim().max(200).optional(),
  starts_on: zDate.nullable().optional(),
  ends_on: zDate.nullable().optional()
});

const zLinkCreate = z.strictObject({
  membership_id: z.string().min(1).max(60),
  landing_id: z.string().min(1).max(60),
  campaign_id: z.string().min(1).max(60),
  destination_url: z.string().trim().max(500).optional(),
  channel_label: z.string().trim().min(2).max(80).optional()
});

const zCouponCreate = z.strictObject({
  membership_id: z.string().min(1).max(60),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{2,23}$/, "Mã 3-24 ký tự chữ hoa, số, gạch nối"),
  products: z.array(z.string().trim().regex(/^[A-Z0-9][A-Z0-9-]{1,29}$/)).max(20).optional(),
  valid_from: zIsoTime,
  valid_to: zIsoTime,
  usage_limit: z.number().int().min(1).max(1_000_000).nullable().optional(),
  stacking_rule: z.string().trim().max(200).optional(),
  conditions: z.string().trim().max(500).optional()
});

export async function registerTools(app: FastifyInstance, deps: ServerDeps) {
  // ------------------------------------------------------------ Chiến dịch

  app.get("/api/v1/campaigns", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("program.read");
    const qy = z.object({ program: z.string().max(40).optional(), state: z.string().max(20).optional() }).parse(req.query ?? {});
    const rows = await ctx.q<any>(
      `SELECT c.*, c.starts_on::text AS starts_on, c.ends_on::text AS ends_on, p.code AS program_code, p.name AS program_name, d.code AS landing_code, d.host AS landing_host, d.url AS landing_url,
              (SELECT count(*)::int FROM assets a WHERE a.campaign_id = c.id AND a.state = 'active') AS assets_active,
              (SELECT count(*)::int FROM assets a WHERE a.campaign_id = c.id AND a.state <> 'active') AS assets_inactive,
              (SELECT count(*)::int FROM referral_links l WHERE l.campaign_id = c.id) AS links
         FROM campaigns c JOIN programs p ON p.id = c.program_id LEFT JOIN landings d ON d.id = c.landing_id ORDER BY c.code`
    );
    const list = rows.filter((r) => (!qy.program || r.program_code === qy.program) && (!qy.state || r.state === qy.state));
    const people = await membersLite(ctx, list.map((r) => r.owner_member_id));
    return sendOk(reply, list.map((r) => ({ id: r.id, code: r.code, name: r.name, program: { code: r.program_code, name: r.program_name }, landing: r.landing_code ? { code: r.landing_code, host: r.landing_host, url: r.landing_url } : null, products: r.products, audience: r.audience, starts_on: dateStr(r.starts_on), ends_on: dateStr(r.ends_on), state: r.state, state_label: labelOf(PROGRAM_STATE, r.state), owner: people.get(r.owner_member_id) ?? null, assets_active: Number(r.assets_active), assets_inactive: Number(r.assets_inactive), links: Number(r.links), version: Number(r.version) })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** M10 · chi tiết chiến dịch + tình trạng triển khai (chương trình có bản hiệu lực, nội dung đã duyệt, đo lường click/lead/đơn). */
  app.get("/api/v1/campaigns/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("program.read");
    const ref = (req.params as { id: string }).id;
    const c = (await ctx.q<any>("SELECT c.*, c.starts_on::text AS starts_on, c.ends_on::text AS ends_on FROM campaigns c WHERE c.id = $1 OR c.code = $1", [ref]))[0];
    if (!c) throw new DomainError("NOT_FOUND");
    const program = await loadProgram(ctx, c.program_id);
    const now = ctx.nowIso();
    const owner = await membersLite(ctx, [c.owner_member_id]);
    const scope = await visiblePartnerIds(ctx);
    const src = await app06Status(ctx);
    const data = await ctx.tx(async (q) => {
      const landing = c.landing_id ? (await q.query("SELECT id, code, title, url, host, allowed, state FROM landings WHERE id = $1", [c.landing_id])).rows[0] ?? null : null;
      const assets = (await q.query<any>("SELECT id, code, kind, title, body, state, content_version, expires_on::text AS expires_on, source_ref, revoked_at FROM assets WHERE campaign_id = $1 ORDER BY code", [c.id])).rows;
      const eff = await effectiveVersion(q, program.id, now);
      const links = (await q.query<{ id: string; code: string; partner_id: string }>("SELECT id, code, partner_id FROM referral_links WHERE campaign_id = $1", [c.id])).rows.filter((l) => scope === "all" || scope.includes(l.partner_id));
      const stats = await linkStats(q, links.map((l) => l.id));
      const sum = (k: "clicks_valid" | "clicks_invalid" | "tracking_gaps") => [...stats.values()].reduce((s, x) => s + x[k], 0);
      // Đơn ghi nhận từ link của chiến dịch: người hưởng có bằng chứng thắng là click của link thuộc chiến dịch
      const codes = links.map((l) => `${l.code}@%`);
      const orders = codes.length ? Number((await q.query<{ n: number }>("SELECT count(DISTINCT ol.order_id)::int AS n FROM order_lines ol JOIN attribution_decisions ad ON ad.id = ol.attribution_decision_id WHERE ad.winner_evidence_id LIKE ANY($1)", [codes])).rows[0].n) : 0;
      return { landing, assets, eff, links: links.length, clicks_valid: sum("clicks_valid"), clicks_invalid: sum("clicks_invalid"), tracking_gaps: sum("tracking_gaps"), orders };
    });
    const textKinds = new Set(["post", "faq", "message"]);
    const group = (kinds: (k: string) => boolean) => data.assets.filter((a: any) => kinds(a.kind));
    const text = group((k) => textKinds.has(k));
    const media = group((k) => !textKinds.has(k));
    const activeCount = data.assets.filter((a: any) => a.state === "active").length;
    const revokedCount = data.assets.filter((a: any) => a.state === "revoked").length;
    return sendOk(
      reply,
      {
        id: c.id,
        code: c.code,
        name: c.name,
        state: c.state,
        state_label: labelOf(PROGRAM_STATE, c.state),
        version: Number(c.version),
        program: { id: program.id, code: program.code, name: program.name, state: program.state },
        products: c.products,
        products_label: c.products.length ? `${c.products.join(", ")}${ctx.isDemoTenant ? " · Ví dụ" : ""}` : "Chưa chọn sản phẩm",
        landing: data.landing,
        audience: c.audience ?? null,
        starts_on: dateStr(c.starts_on),
        ends_on: dateStr(c.ends_on),
        schedule_label: c.starts_on ? `${dateStr(c.starts_on)}${c.ends_on ? ` đến ${dateStr(c.ends_on)}` : ""}` : "Theo lịch được duyệt",
        owner: owner.get(c.owner_member_id) ?? null,
        asset_groups: [
          { key: "text", title: "Bộ thông điệp và FAQ", count: text.length, active: text.filter((a: any) => a.state === "active").length, status: text.length ? (ctx.isDemoTenant ? "Bản mẫu · Cần xác nhận nội dung" : "Đã duyệt") : "Chưa có tài nguyên" },
          { key: "media", title: "Ảnh và video giới thiệu", count: media.length, active: media.filter((a: any) => a.state === "active").length, status: media.length ? (src.status === "connected" ? "Liên kết kho App 06" : "Liên kết kho App 06 · mô phỏng") : "Chưa có tài nguyên" }
        ],
        assets: data.assets.map((a: any) => ({ id: a.id, code: a.code, kind: a.kind, kind_label: ASSET_KIND_LABEL[a.kind] ?? a.kind, title: a.title, state: a.state, state_label: labelOf(ASSET_STATE, a.state) })),
        deployment: [
          { key: "program", label: "Chương trình", detail: "Kiểm tra phiên bản hiệu lực", ok: Boolean(data.eff) && program.state === "active", value: data.eff ? `${data.eff.policy_code} v${data.eff.version} đang hiệu lực${data.eff.demo_only ? " (tỷ lệ ví dụ)" : ""}` : "Chưa có phiên bản hiệu lực" },
          { key: "content", label: "Nội dung", detail: "Chỉ dùng tài nguyên đã duyệt", ok: activeCount > 0, value: `${activeCount} còn hiệu lực · ${revokedCount} đã thu hồi` },
          { key: "measurement", label: "Đo lường", detail: "Phân biệt click, lead và đơn", ok: true, value: `${data.clicks_valid} click hợp lệ · ${data.tracking_gaps} lượt thiếu căn cứ (không consent) · ${data.orders} đơn ghi nhận qua link · lead chưa gắn chiến dịch` }
        ],
        measurement: { links: data.links, clicks_valid: data.clicks_valid, clicks_invalid: data.clicks_invalid, tracking_gaps: data.tracking_gaps, orders_attributed: data.orders, leads: null, leads_reason: "Lead từ CRM chưa gắn mã chiến dịch (CRM chưa kết nối)" },
        simulated: ctx.isDemoTenant,
        source: src
      },
      ctx.meta({ as_of: now, version: Number(c.version), warnings: ctx.isDemoTenant ? ["Bản mô phỏng. Landing và các kết nối chưa được triển khai thật."] : [], missing_reasons: { leads: "Lead từ CRM chưa gắn mã chiến dịch (CRM chưa kết nối)" } })
    );
  });

  app.post("/api/v1/campaigns", async (req, reply) =>
    withIdempotency(req, reply, "POST /campaigns", async () => {
      const ctx = req.ctx;
      ctx.require("campaign.manage");
      const b = zCampaignCreate.parse(req.body ?? {});
      const p = await loadProgram(ctx, b.program_id);
      const landing = (await ctx.q<{ id: string; code: string; program_id: string | null; host: string; url: string; allowed: boolean; state: string }>("SELECT id, code, program_id, host, url, allowed, state FROM landings WHERE id = $1 OR code = $1", [b.landing_id]))[0];
      if (!landing || landing.program_id !== p.id || !landing.allowed || landing.state !== "active" || !p.landing_hosts.includes(landing.host)) throw new DomainError("URL_BLOCKED", "Chỉ chọn landing được phép của chương trình", { fieldErrors: { landing_id: "Không được phép" } });
      const products = b.products ?? p.products;
      const bad = products.filter((x) => !p.products.includes(x));
      if (bad.length) throw new DomainError("VALIDATION_FAILED", `Sản phẩm ${bad.join(", ")} không thuộc chương trình ${p.code}`, { fieldErrors: { products: "Không thuộc chương trình" } });
      if (b.starts_on && b.ends_on && b.ends_on <= b.starts_on) throw new DomainError("VALIDATION_FAILED", "Ngày kết thúc phải sau ngày bắt đầu", { fieldErrors: { ends_on: "Phải sau ngày bắt đầu" } });
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const id = newId("cp");
        const code = await nextCode(q, ctx.tenant.id, "CP");
        await q.query("INSERT INTO campaigns (id, tenant_id, code, program_id, name, landing_id, products, audience, starts_on, ends_on, state, owner_member_id, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'draft',$11,$12,1)", [id, ctx.tenant.id, code, p.id, b.name, landing.id, products, b.audience ?? null, b.starts_on ?? null, b.ends_on ?? null, ctx.member.id, now]);
        await ctx.audit(q, { action: "campaign.created", object_type: "campaign", object_id: id, summary: `Tạo chiến dịch nháp ${code} · ${b.name}`, after: { program: p.code, landing: landing.code, products } });
        await ctx.outbox(q, { aggregate_type: "campaign", aggregate_id: id, aggregate_version: 1, type: "CampaignCreated", payload: { id, code, version: 1 } });
        return { id, code, state: "draft", version: 1 };
      });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Mở chiến dịch: chương trình đang chạy, có chính sách hiệu lực, landing được phép. */
  app.post("/api/v1/campaigns/:id/activate", async (req, reply) =>
    withIdempotency(req, reply, "POST /campaigns/:id/activate", async () => {
      const ctx = req.ctx;
      ctx.require("campaign.manage");
      const ref = (req.params as { id: string }).id;
      const b = z.strictObject({ expected_version: zExpectedVersion }).parse(req.body ?? {});
      const c = (await ctx.q<any>("SELECT * FROM campaigns WHERE id = $1 OR code = $1", [ref]))[0];
      if (!c) throw new DomainError("NOT_FOUND");
      assertVersion(c.version, b.expected_version, `Chiến dịch ${c.code}`);
      if (!CAMPAIGN_MACHINE[c.state]?.includes("active")) throw new TransitionError("campaign", c.state, "active");
      const p = await loadProgram(ctx, c.program_id);
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        const missing: string[] = [];
        if (p.state !== "active") missing.push(`Chương trình ${p.code} chưa mở`);
        if (!(await effectiveVersion(q, p.id, now))) missing.push("Chưa có phiên bản chính sách hiệu lực");
        const l = c.landing_id ? (await q.query<{ allowed: boolean; state: string; host: string }>("SELECT allowed, state, host FROM landings WHERE id = $1", [c.landing_id])).rows[0] : null;
        if (!l || !l.allowed || l.state !== "active" || !p.landing_hosts.includes(l.host)) missing.push("Landing không thuộc danh sách được phép");
        if (missing.length) throw new DomainError("GATE_FAILED", `Chưa mở được chiến dịch: ${missing.join("; ")}`, { context: { missing } });
        const r = await q.query("UPDATE campaigns SET state = 'active', version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [c.id, c.version]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT");
        await ctx.audit(q, { action: "campaign.activated", object_type: "campaign", object_id: c.id, summary: `Mở chiến dịch ${c.code}`, before: { state: c.state }, after: { state: "active" } });
        await ctx.outbox(q, { aggregate_type: "campaign", aggregate_id: c.id, aggregate_version: Number(c.version) + 1, type: "CampaignActivated", payload: { id: c.id, version: Number(c.version) + 1 } });
      });
      return { status: 200, body: { data: { id: c.id, code: c.code, state: "active", version: Number(c.version) + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Kho nội dung (App 06 mô phỏng)

  /** M11 · tài nguyên theo chương trình/chiến dịch/định dạng; mặc định chỉ bản còn hiệu lực. */
  app.get("/api/v1/assets", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("program.read");
    const qy = z.object({ program: z.string().max(40).optional(), campaign: z.string().max(40).optional(), kind: z.string().max(20).optional(), state: z.enum(["current", "all", "revoked", "expired"]).optional() }).parse(req.query ?? {});
    const rows = await ctx.q<any>("SELECT a.*, a.expires_on::text AS expires_on, p.code AS program_code, c.code AS campaign_code, (SELECT count(DISTINCT u.partner_id)::int FROM asset_usages u WHERE u.asset_id = a.id) AS used_by FROM assets a LEFT JOIN programs p ON p.id = a.program_id LEFT JOIN campaigns c ON c.id = a.campaign_id ORDER BY a.code");
    const today = ctx.today();
    const effState = (a: any) => (a.state === "active" && a.expires_on && a.expires_on < today ? "expired" : a.state);
    const st = qy.state ?? "current";
    const list = rows
      .filter((a) => (!qy.program || a.program_code === qy.program) && (!qy.campaign || a.campaign_code === qy.campaign) && (!qy.kind || a.kind === qy.kind))
      .filter((a) => (st === "all" ? true : st === "current" ? effState(a) === "active" : effState(a) === st));
    const src = await app06Status(ctx);
    return sendOk(
      reply,
      { items: list.map((a) => ({ id: a.id, code: a.code, kind: a.kind, kind_label: ASSET_KIND_LABEL[a.kind] ?? a.kind, title: a.title, description: a.body, content_version: Number(a.content_version), source_ref: a.source_ref, source_label: src.label, state: effState(a), state_label: labelOf(ASSET_STATE, effState(a)), expires_on: a.expires_on, revoked_at: iso(a.revoked_at), revoke_reason: a.revoke_reason, program_code: a.program_code, campaign_code: a.campaign_code, used_by: Number(a.used_by), version: Number(a.version) })), source: src, kinds: ASSET_KIND_LABEL, note: "Chỉ tải bản còn hiệu lực. Nội dung thu hồi sẽ chặn tải mới và cảnh báo người đang sử dụng." },
      ctx.meta({ as_of: ctx.nowIso(), freshness: src.status === "connected" ? "fresh" : "unknown", warnings: src.status === "connected" ? [] : ["App 06 chưa kết nối: tài nguyên là bản thiết kế mẫu."] })
    );
  });

  app.get("/api/v1/assets/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("program.read");
    const ref = (req.params as { id: string }).id;
    const a = (await ctx.q<any>("SELECT a.*, a.expires_on::text AS expires_on, p.code AS program_code, c.code AS campaign_code FROM assets a LEFT JOIN programs p ON p.id = a.program_id LEFT JOIN campaigns c ON c.id = a.campaign_id WHERE a.id = $1 OR a.code = $1", [ref]))[0];
    if (!a) throw new DomainError("NOT_FOUND");
    const f = await partnerFilter(ctx, "u.partner_id", 2);
    const usages = await ctx.q<any>(`SELECT u.content_version, u.used_at, u.revocation_notified_at, p.code AS partner_code, p.name AS partner_name FROM asset_usages u JOIN partners p ON p.id = u.partner_id WHERE u.asset_id = $1 AND ${f.sql} ORDER BY u.used_at DESC`, [a.id, ...f.params]);
    const src = await app06Status(ctx);
    return sendOk(reply, { id: a.id, code: a.code, kind: a.kind, kind_label: ASSET_KIND_LABEL[a.kind] ?? a.kind, title: a.title, description: a.body, content_version: Number(a.content_version), source_ref: a.source_ref, source_label: src.label, state: a.state, state_label: labelOf(ASSET_STATE, a.state), expires_on: a.expires_on, revoked_at: iso(a.revoked_at), revoke_reason: a.revoke_reason, program_code: a.program_code, campaign_code: a.campaign_code, version: Number(a.version), usages: usages.map((u) => ({ partner_code: u.partner_code, partner_name: u.partner_name, content_version: Number(u.content_version), used_at: iso(u.used_at), revocation_notified_at: iso(u.revocation_notified_at) })) }, ctx.meta({ as_of: ctx.nowIso(), version: Number(a.version) }));
  });

  /** Thu hồi: chặn tải mới, báo cho đối tác đã dùng (notify). Không giả định thu hồi được bản đã phát tán. */
  app.post("/api/v1/assets/:id/revoke", async (req, reply) =>
    withIdempotency(req, reply, "POST /assets/:id/revoke", async () => {
      const ctx = req.ctx;
      ctx.require("asset.manage");
      const ref = (req.params as { id: string }).id;
      const b = z.strictObject({ reason: zReason, expected_version: zExpectedVersion }).parse(req.body ?? {});
      const a = (await ctx.q<any>("SELECT * FROM assets WHERE id = $1 OR code = $1", [ref]))[0];
      if (!a) throw new DomainError("NOT_FOUND");
      assertVersion(a.version, b.expected_version, `Tài nguyên ${a.code}`);
      if (a.state === "revoked") throw new DomainError("CONFLICT", "Tài nguyên đã bị thu hồi trước đó");
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const r = await q.query("UPDATE assets SET state = 'revoked', revoked_at = $3, revoke_reason = $4, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [a.id, a.version, now, b.reason]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT");
        const users = (await q.query<{ partner_id: string }>("SELECT DISTINCT partner_id FROM asset_usages WHERE asset_id = $1", [a.id])).rows.map((x) => x.partner_id);
        const members = users.length ? (await q.query<{ id: string }>("SELECT id FROM members WHERE kind = 'partner' AND status = 'active' AND partner_id = ANY($1)", [users])).rows.map((x) => x.id) : [];
        const sent = await notify(q, { tenant_id: ctx.tenant.id, member_ids: members, category: "asset", kind: "asset.revoked", title: `Tài nguyên ${a.code} · ${a.title} đã bị thu hồi`, body: `Ngừng sử dụng bản đã tải. Lý do: ${b.reason}`.slice(0, 300), link: "/p/link", object_type: "asset", object_id: a.id, actor_member_id: ctx.member.id, at: now, priority: "high", dedupe_key: `asset.revoked:${a.id}` });
        if (users.length) await q.query("UPDATE asset_usages SET revocation_notified_at = $2 WHERE asset_id = $1 AND revocation_notified_at IS NULL", [a.id, now]);
        await ctx.audit(q, { action: "asset.revoked", object_type: "asset", object_id: a.id, summary: `Thu hồi ${a.code}; báo ${users.length} đối tác đã dùng`, reason: b.reason, before: { state: a.state }, after: { state: "revoked", notified_partners: users.length } });
        await ctx.outbox(q, { aggregate_type: "asset", aggregate_id: a.id, aggregate_version: Number(a.version) + 1, type: "AssetRevoked", payload: { id: a.id, version: Number(a.version) + 1, partners_notified: users.length } });
        return { notified_partners: users.length, notifications: sent.length };
      });
      return { status: 200, body: { data: { id: a.id, code: a.code, state: "revoked", version: Number(a.version) + 1, ...out, note: "Đã chặn tải mới. Bản đã phát tán ngoài hệ thống không thể tự thu hồi; đã gửi cảnh báo cho người đã dùng." }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Link giới thiệu (nhân viên)

  /** Lựa chọn cho form tạo link/coupon: membership trong phạm vi (kèm tình trạng dùng được), landing được phép, chiến dịch đang chạy. */
  app.get("/api/v1/referral-links/options", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("link.manage", "coupon.manage", "program.read");
    const scope = await visiblePartnerIds(ctx);
    const now = ctx.nowIso();
    const ms = await ctx.q<any>("SELECT m.id, m.code, m.partner_id, m.program_id, p.code AS partner_code, p.name AS partner_name, pr.code AS program_code, pr.name AS program_name FROM partner_memberships m JOIN partners p ON p.id = m.partner_id JOIN programs pr ON pr.id = m.program_id ORDER BY p.code, pr.code");
    const visible = ms.filter((m) => scope === "all" || scope.includes(m.partner_id));
    const blockers = await ctx.tx(async (q) => {
      const out = new Map<string, { code: string; message: string } | null>();
      for (const m of visible) {
        const row = await loadMembership(q, m.id);
        out.set(m.id, row ? membershipBlocker(row, now) : { code: "MEMBERSHIP_INACTIVE", message: "Không có membership" });
      }
      return out;
    });
    const landings = await ctx.q<any>("SELECT d.id, d.code, d.title, d.url, d.host, d.program_id, pr.code AS program_code FROM landings d JOIN programs pr ON pr.id = d.program_id WHERE d.allowed AND d.state = 'active' AND d.host = ANY(pr.landing_hosts) ORDER BY d.code");
    const campaigns = await ctx.q<any>("SELECT c.id, c.code, c.name, c.program_id, c.landing_id, c.state FROM campaigns c ORDER BY c.code");
    return sendOk(reply, {
      memberships: visible.map((m) => ({ id: m.id, code: m.code, partner_id: m.partner_id, partner_code: m.partner_code, partner_name: m.partner_name, program_id: m.program_id, program_code: m.program_code, program_name: m.program_name, usable: !blockers.get(m.id), blocker: blockers.get(m.id)?.message ?? null, blocker_code: blockers.get(m.id)?.code ?? null })),
      landings: landings.map((d) => ({ id: d.id, code: d.code, title: d.title, url: d.url, host: d.host, program_id: d.program_id, program_code: d.program_code })),
      campaigns: campaigns.map((c) => ({ id: c.id, code: c.code, name: c.name, program_id: c.program_id, landing_id: c.landing_id, state: c.state, usable: c.state === "active" })),
      link_domain: String(ctx.setting("link_domain", "go.example.test")),
      simulated: ctx.isDemoTenant
    }, ctx.meta({ as_of: now }));
  });

  app.get("/api/v1/referral-links", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("program.read", "link.manage");
    const qy = z.object({ partner: z.string().max(40).optional(), state: z.enum(["active", "expired", "blocked"]).optional(), campaign: z.string().max(40).optional() }).parse(req.query ?? {});
    const items = await listLinks(ctx, { partnerIds: await visiblePartnerIds(ctx), ...qy });
    return sendOk(reply, { items, note: "Link không chứa dữ liệu khách hoặc khoá bí mật. URL đích phải thuộc danh sách cho phép. UTM chỉ phục vụ phân tích, không tự chứng minh quyền hưởng hoa hồng." }, ctx.meta({ as_of: ctx.nowIso(), warnings: ctx.isDemoTenant ? ["Địa chỉ .test chỉ dùng minh hoạ. Bản thiết kế chưa tạo link hoặc QR hoạt động thật."] : [] }));
  });

  /** ReferralLinkCreate (+ destination_url tuỳ chọn, channel_label): 201 link; allowlist; token ngẫu nhiên không PII. */
  app.post("/api/v1/referral-links", async (req, reply) =>
    withIdempotency(req, reply, "POST /referral-links", async () => {
      const ctx = req.ctx;
      ctx.require("link.manage");
      const b = zLinkCreate.parse(req.body ?? {});
      const out = await createReferralLink(ctx, b);
      ctx.emit({ to: "tenant", type: "partner.updated", data: { id: out.partner_id } });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Coupon

  app.get("/api/v1/coupons", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("program.read", "coupon.manage");
    const qy = z.object({ program: z.string().max(40).optional(), state: z.string().max(20).optional(), month: z.string().regex(/^\d{4}-\d{2}$/).optional() }).parse(req.query ?? {});
    const f = await partnerFilter(ctx, "c.partner_id", 1);
    const rows = await ctx.q<any>(`SELECT c.*, p.code AS partner_code, p.name AS partner_name, pr.code AS program_code, m.code AS membership_code FROM coupons c JOIN partners p ON p.id = c.partner_id JOIN programs pr ON pr.id = c.program_id JOIN partner_memberships m ON m.id = c.membership_id WHERE ${f.sql} ORDER BY c.code`, f.params);
    const app05 = (await ctx.q<{ status: string }>("SELECT status FROM integrations WHERE kind = 'app05'"))[0];
    const confirmed = app05?.status === "connected";
    const list = rows
      .filter((c) => (!qy.program || c.program_code === qy.program) && (!qy.state || c.state === qy.state))
      .filter((c) => !qy.month || (new Date(c.valid_from).toISOString().slice(0, 7) <= qy.month && new Date(c.valid_to).toISOString().slice(0, 7) >= qy.month));
    const now = Date.parse(ctx.nowIso());
    const STATE_LABEL: Record<string, string> = { active: "Đang dùng", paused: "Tạm dừng", expired: "Hết hạn", blocked: "Bị khoá" };
    return sendOk(
      reply,
      {
        items: list.map((c) => {
          const expired = new Date(c.valid_to).getTime() < now;
          const state = expired && c.state === "active" ? "expired" : c.state;
          return { id: c.id, code: c.code, partner_id: c.partner_id, partner_code: c.partner_code, partner_name: c.partner_name, program_code: c.program_code, membership_code: c.membership_code, discount_label: c.discount_label, discount_confirmed: confirmed, products: c.products, valid_from: iso(c.valid_from), valid_to: iso(c.valid_to), usage_limit: c.usage_limit, used_count: Number(c.used_count), stacking_rule: c.stacking_rule, conditions: c.conditions, state, status_label: !confirmed && state === "active" ? "Bản mẫu" : STATE_LABEL[state] ?? state, version: Number(c.version) };
        }),
        note: "Coupon giảm giá không tự bảo đảm hoa hồng. Người hưởng được quyết định trước khi khoá attribution.",
        discount_source: confirmed ? "App 05" : "Chờ App 05 xác nhận (chưa kết nối)"
      },
      ctx.meta({ as_of: ctx.nowIso(), warnings: confirmed ? [] : ["Giá và giảm giá do App 05 xác nhận; App 05 chưa kết nối nên quy tắc giảm giá là bản mẫu."] })
    );
  });

  /** Tạo coupon: gắn chương trình + đối tác (qua membership dùng được). Giảm giá do App 05 xác nhận; attribution tách riêng. */
  app.post("/api/v1/coupons", async (req, reply) =>
    withIdempotency(req, reply, "POST /coupons", async () => {
      const ctx = req.ctx;
      ctx.require("coupon.manage");
      const b = zCouponCreate.parse(req.body ?? {});
      if (containsPii(b.code)) throw new DomainError("VALIDATION_FAILED", "Mã không được chứa số điện thoại hay email", { fieldErrors: { code: "Có dữ liệu cá nhân" } });
      const from = new Date(b.valid_from).toISOString();
      const to = new Date(b.valid_to).toISOString();
      if (to <= from) throw new DomainError("VALIDATION_FAILED", "Hết hạn phải sau ngày bắt đầu", { fieldErrors: { valid_to: "Phải sau ngày bắt đầu" } });
      if (to <= ctx.nowIso()) throw new DomainError("VALIDATION_FAILED", "Hạn dùng đã qua", { fieldErrors: { valid_to: "Đã qua" } });
      const m = (await ctx.q<{ id: string; code: string; partner_id: string; program_id: string }>("SELECT id, code, partner_id, program_id FROM partner_memberships WHERE id = $1 OR code = $1", [b.membership_id]))[0];
      if (!m || !(await canSeePartner(ctx, m.partner_id))) throw new DomainError("NOT_FOUND", "Không tìm thấy membership trong phạm vi của bạn");
      const p = await loadProgram(ctx, m.program_id);
      if (p.ends_on && to.slice(0, 10) > p.ends_on) throw new DomainError("VALIDATION_FAILED", `Hạn coupon vượt ngày kết thúc chương trình ${p.ends_on}`, { fieldErrors: { valid_to: "Vượt hạn chương trình" } });
      const products = b.products ?? p.products;
      const bad = products.filter((x) => !p.products.includes(x));
      if (bad.length) throw new DomainError("VALIDATION_FAILED", `Sản phẩm ${bad.join(", ")} không thuộc ${p.code}`, { fieldErrors: { products: "Không thuộc chương trình" } });
      const dup = await ctx.q("SELECT 1 FROM coupons WHERE code = $1", [b.code]);
      if (dup.length) throw new DomainError("CONFLICT", `Mã ${b.code} đã tồn tại`, { fieldErrors: { code: "Đã tồn tại" } });
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        await assertMembershipUsable(q, m.id, now);
        const id = newId("cpn");
        await q.query("INSERT INTO coupons (id, tenant_id, code, partner_id, membership_id, program_id, discount_label, products, valid_from, valid_to, usage_limit, used_count, stacking_rule, conditions, state, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,0,$12,$13,'active',$14,$15,1)", [id, ctx.tenant.id, b.code, m.partner_id, m.id, p.id, "Chờ App 05 xác nhận", products, from, to, b.usage_limit ?? null, b.stacking_rule ?? "Không cộng dồn với khuyến mại khác (chờ App 05 xác nhận)", b.conditions ?? "Giá và giảm giá do App 05 xác nhận; coupon không tự bảo đảm hoa hồng", ctx.member.id, now]);
        await ctx.audit(q, { action: "coupon.created", object_type: "coupon", object_id: id, summary: `Tạo coupon ${b.code} cho ${m.code}`, after: { products, valid_from: from, valid_to: to, usage_limit: b.usage_limit ?? null } });
        await ctx.outbox(q, { aggregate_type: "coupon", aggregate_id: id, aggregate_version: 1, type: "CouponCreated", payload: { id, code: b.code, partner_id: m.partner_id, version: 1 } });
        return { id, code: b.code, state: "active", discount_label: "Chờ App 05 xác nhận", attribution_note: "Coupon giảm giá không tự bảo đảm hoa hồng; người hưởng quyết định theo quy tắc ghi nhận trước khi khoá attribution." };
      });
      ctx.emit({ to: "tenant", type: "partner.updated", data: { id: m.partner_id } });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Redirect công khai (không phiên)

  /**
   * GET /api/v1/r/:token?consent=0|1[&format=json]. Không có req.ctx: tra tenant theo token (mỗi tenant đang hoạt động, RLS vẫn áp).
   * - consent=1: touchpoint click (khách truy cập ẩn danh, không định danh khách CRM); link không hợp lệ → click invalid có lý do.
   * - không consent: chỉ ghi tracking_gaps (thiếu căn cứ), KHÔNG ghi touchpoint định danh (AC13).
   * - link hết hạn / membership hoặc đối tác bị khoá: 410 nêu rõ tình trạng, không chuyển hướng ghi nhận.
   * Đích luôn kiểm lại allowlist (chặn open redirect, AC11).
   */
  app.get("/api/v1/r/:token", async (req, reply) => {
    const { token } = req.params as { token: string };
    const qy = (req.query ?? {}) as { consent?: string; format?: string };
    const consent = qy.consent === "1" || qy.consent === "true";
    const json = qy.format === "json";
    const notFound = (r: FastifyReply) => r.status(404).send({ code: "NOT_FOUND", detail: "Link không tồn tại hoặc không còn dùng được", retryable: false });
    if (!/^[a-z0-9-]{6,64}$/.test(token)) return notFound(reply);
    const now = deps.clock.nowIso();
    const tenants = (await deps.db.system.query<{ id: string }>("SELECT id FROM tenants WHERE status = 'active' ORDER BY id")).rows;
    for (const t of tenants) {
      const found = await deps.db.tenantTx(t.id, async (q: Queryable) => {
        const l = (await q.query<any>("SELECT l.*, d.url AS landing_url, d.host AS landing_host, d.allowed AS landing_allowed, d.state AS landing_state, pr.landing_hosts, m.state AS m_state, m.valid_to::text AS m_valid_to, p.status AS p_status FROM referral_links l JOIN landings d ON d.id = l.landing_id JOIN partner_memberships m ON m.id = l.membership_id JOIN programs pr ON pr.id = m.program_id JOIN partners p ON p.id = l.partner_id WHERE l.token = $1", [token])).rows[0];
        if (!l) return null;
        const st = linkStatus(l, { state: l.m_state, valid_to: l.m_valid_to, partner_status: l.p_status }, now);
        let dest: string | null = null;
        try {
          if (!l.landing_allowed || l.landing_state !== "active" || !(l.landing_hosts as string[]).includes(l.landing_host)) throw new DomainError("URL_BLOCKED");
          dest = destinationWithUtm(assertDestination(l.destination_url ?? l.landing_url, [l.landing_host]).toString(), l.utm);
        } catch {
          dest = null;
        }
        const state = dest ? st.state : "blocked";
        const reason = dest ? st.reason : "Đích đến không còn thuộc danh sách được phép";
        let tracking: "recorded" | "invalid_recorded" | "gap";
        let visitor: string | null = null;
        if (consent) {
          const cookieVis = (req.cookies as Record<string, string | undefined>)?.taki_vis;
          visitor = cookieVis && /^vis_[a-z0-9]{12,32}$/.test(cookieVis) ? cookieVis : `vis_${newLinkToken(16)}`;
          await q.query("INSERT INTO touchpoints (id, tenant_id, kind, link_id, coupon_id, partner_id, membership_id, visitor_ref, customer_ref, consent, valid, invalid_reason, utm, occurred_at, received_at) VALUES ($1,$2,'click',$3,NULL,$4,$5,$6,NULL,true,$7,$8,$9,$10,$10)", [newId("tp"), t.id, l.id, l.partner_id, l.membership_id, visitor, state === "active", state === "active" ? null : reason, JSON.stringify(l.utm ?? {}), now]);
          tracking = state === "active" ? "recorded" : "invalid_recorded";
        } else {
          await q.query("INSERT INTO tracking_gaps (id, tenant_id, link_id, reason, occurred_at) VALUES ($1,$2,$3,$4,$5)", [newId("tg"), t.id, l.id, state === "active" ? "Không có consent tracking: không ghi định danh, chỉ đếm thiếu căn cứ" : `Không có consent tracking; ${reason}`, now]);
          tracking = "gap";
        }
        return { state, reason, dest, tracking, visitor, landing_url: l.landing_url, simulated: l.simulated };
      });
      if (!found) continue;
      reply.header("x-taki-tracking", found.tracking);
      if (found.visitor && consent) reply.header("set-cookie", `taki_vis=${found.visitor}; Path=/; Max-Age=2592000; SameSite=Lax; HttpOnly; Secure`);
      if (found.state !== "active" || !found.dest) {
        return reply.status(410).send({ data: { state: found.state, state_label: labelOf(LINK_STATE, found.state), message: found.reason, tracking: found.tracking, redirect_to: null, note: "Link không ghi nhận giới thiệu mới. Bạn vẫn có thể truy cập trang chương trình trực tiếp." } });
      }
      if (json) return reply.status(200).send({ data: { state: "active", redirect_to: found.dest, tracking: found.tracking, simulated: found.simulated, note: found.tracking === "gap" ? "Không có consent: không ghi định danh; lượt truy cập ghi là thiếu căn cứ." : "Đã ghi click hợp lệ (ẩn danh). Click không phải là người mua." } });
      return reply.status(302).header("location", found.dest).send();
    }
    return notFound(reply);
  });
}
