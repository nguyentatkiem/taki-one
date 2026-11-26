/**
 * G2 · Cổng đối tác (M35): link cá nhân và tài nguyên còn hiệu lực. Đối tác lấy từ phiên (portalPartner), KHÔNG nhận partner_id từ client.
 * Sao chép link không đồng nghĩa đã đăng bài hay gửi cho khách; link .test là minh hoạ, tracking chưa triển khai thật.
 */
import type { FastifyInstance } from "fastify";
import { ASSET_STATE, DomainError, labelOf } from "@taki/contracts";
import { z } from "zod";
import type { ServerDeps } from "../../server";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { portalPartner } from "../../lib/access";
import { loadMembership, membershipBlocker } from "../../lib/membership";
import { createReferralLink, listLinks, useAsset } from "./g2-tools";

const KIND_LABEL: Record<string, string> = { post: "Văn bản", faq: "Tài liệu", video: "Video", image: "Hình ảnh", message: "Thông điệp" };

export async function registerPortal(app: FastifyInstance, _deps: ServerDeps) {
  /** Link cá nhân của đối tác + lựa chọn tạo link mới (membership của mình, landing được phép, chiến dịch đang chạy). */
  app.get("/api/v1/portal/links", async (req, reply) => {
    const ctx = req.ctx;
    const partner = portalPartner(ctx);
    const items = await listLinks(ctx, { partnerIds: [partner.id] });
    const now = ctx.nowIso();
    const ms = await ctx.q<{ id: string; code: string; program_id: string; program_code: string; program_name: string }>("SELECT m.id, m.code, m.program_id, pr.code AS program_code, pr.name AS program_name FROM partner_memberships m JOIN programs pr ON pr.id = m.program_id WHERE m.partner_id = $1 ORDER BY pr.code", [partner.id]);
    const memberships = await ctx.tx(async (q) => {
      const out = [];
      for (const m of ms) {
        const row = await loadMembership(q, m.id);
        const b = row ? membershipBlocker(row, now) : { code: "MEMBERSHIP_INACTIVE", message: "Không có membership" };
        out.push({ id: m.id, code: m.code, program_id: m.program_id, program_code: m.program_code, program_name: m.program_name, usable: !b, blocker: b?.message ?? null });
      }
      return out;
    });
    const programIds = ms.map((m) => m.program_id);
    const landings = programIds.length ? await ctx.q<{ id: string; code: string; title: string; host: string; program_id: string }>("SELECT d.id, d.code, d.title, d.host, d.program_id FROM landings d JOIN programs pr ON pr.id = d.program_id WHERE d.program_id = ANY($1) AND d.allowed AND d.state = 'active' AND d.host = ANY(pr.landing_hosts) ORDER BY d.code", [programIds]) : [];
    const campaigns = programIds.length ? await ctx.q<{ id: string; code: string; name: string; program_id: string; landing_id: string | null }>("SELECT id, code, name, program_id, landing_id FROM campaigns WHERE program_id = ANY($1) AND state = 'active' ORDER BY code", [programIds]) : [];
    // Cổng: không trả mã nội bộ của người tạo, chỉ thông tin link của chính đối tác
    const safe = items.map(({ partner_id: _p, ...rest }) => rest);
    return sendOk(
      reply,
      { items: safe, memberships, landings, campaigns, note: "Địa chỉ .test chỉ minh hoạ. Sao chép link không tự đăng bài hoặc gửi cho khách.", tracking: ctx.isDemoTenant ? "Chưa triển khai" : "Theo cấu hình" },
      ctx.meta({ as_of: now, warnings: ctx.isDemoTenant ? ["Link mô phỏng: chưa có tracking thật."] : [] })
    );
  });

  /** Đối tác tự tạo link (membership của mình phải dùng được: Active + đã chấp thuận đúng phiên bản điều khoản). */
  app.post("/api/v1/portal/links", async (req, reply) =>
    withIdempotency(req, reply, "POST /portal/links", async () => {
      const ctx = req.ctx;
      const partner = portalPartner(ctx);
      const b = z.strictObject({ membership_id: z.string().min(1).max(60).optional(), landing_id: z.string().min(1).max(60), campaign_id: z.string().min(1).max(60), channel_label: z.string().trim().min(2).max(80).optional() }).parse(req.body ?? {});
      let membershipId = b.membership_id;
      if (!membershipId) {
        const c = (await ctx.q<{ program_id: string }>("SELECT program_id FROM campaigns WHERE id = $1 OR code = $1", [b.campaign_id]))[0];
        const m = c ? (await ctx.q<{ id: string }>("SELECT id FROM partner_memberships WHERE partner_id = $1 AND program_id = $2 ORDER BY created_at DESC LIMIT 1", [partner.id, c.program_id]))[0] : undefined;
        if (!m) throw new DomainError("NOT_FOUND", "Bạn chưa tham gia chương trình của chiến dịch này");
        membershipId = m.id;
      }
      const out = await createReferralLink(ctx, { membership_id: membershipId, landing_id: b.landing_id, campaign_id: b.campaign_id, channel_label: b.channel_label }, { partnerId: partner.id });
      const { partner_id: _p, ...safe } = out;
      return { status: 201, body: { data: { ...safe, note: "Link đã tạo. Sao chép link không tự đăng bài hoặc gửi cho khách." }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Tài nguyên còn hiệu lực của chương trình mình tham gia; tài nguyên đã dùng nhưng bị thu hồi hiển thị cảnh báo. */
  app.get("/api/v1/portal/assets", async (req, reply) => {
    const ctx = req.ctx;
    const partner = portalPartner(ctx);
    const today = ctx.today();
    const rows = await ctx.q<any>(
      `SELECT a.id, a.code, a.kind, a.title, a.body, a.content_version, a.state, a.expires_on::text AS expires_on, a.revoked_at, a.revoke_reason, pr.code AS program_code,
              (SELECT max(u.used_at) FROM asset_usages u WHERE u.asset_id = a.id AND u.partner_id = $1) AS used_at
         FROM assets a JOIN programs pr ON pr.id = a.program_id
        WHERE a.program_id IN (SELECT program_id FROM partner_memberships WHERE partner_id = $1)
        ORDER BY a.code`,
      [partner.id]
    );
    const eff = (a: any) => (a.state === "active" && a.expires_on && a.expires_on < today ? "expired" : a.state);
    const dto = (a: any) => ({ id: a.id, code: a.code, kind: a.kind, kind_label: KIND_LABEL[a.kind] ?? a.kind, title: a.title, description: a.body, content_version: Number(a.content_version), state: eff(a), state_label: labelOf(ASSET_STATE, eff(a)), expires_on: a.expires_on, program_code: a.program_code, used_at: iso(a.used_at), revoked_at: iso(a.revoked_at), revoke_reason: a.revoke_reason });
    return sendOk(
      reply,
      { items: rows.filter((a) => eff(a) === "active").map(dto), revoked_used: rows.filter((a) => eff(a) !== "active" && a.used_at).map(dto), note: "Chỉ tải bản còn hiệu lực. Nội dung thu hồi bị chặn tải mới; ngừng dùng bản đã tải." },
      ctx.meta({ as_of: ctx.nowIso() })
    );
  });

  /** Tải/sao chép tài nguyên: thu hồi hoặc hết hạn → REVOKED (chặn tải mới). */
  app.post("/api/v1/portal/assets/:id/use", async (req, reply) =>
    withIdempotency(req, reply, "POST /portal/assets/:id/use", async () => {
      const ctx = req.ctx;
      const partner = portalPartner(ctx);
      z.strictObject({}).parse(req.body ?? {});
      const out = await useAsset(ctx, (req.params as { id: string }).id, partner.id);
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );
}
