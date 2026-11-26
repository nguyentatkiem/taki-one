/**
 * G5 · Tài khoản nhận tiền (đặc tả mục 10; M39; AC03, AC34).
 * - Nhân viên: GET /payout-profiles (quyền riêng payout_profile.read_masked; admin kỹ thuật bị chặn AC03, có audit từ chối),
 *   POST /payout-profiles/:id/verify (người xác minh ≠ người đề nghị, step-up, theo dõi thời gian chờ nếu đã cấu hình).
 * - Cổng: GET /portal/payout-profile (đã che), POST /portal/payout-profile/change-request (step-up cổng; phiên bản mới chờ xác minh;
 *   lệnh chi chưa gửi có dòng của đối tác mất phê duyệt cũ, KHÔNG tự dùng tài khoản mới cho batch cũ).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, PROFILE_STATE, labelOf, zReason } from "@taki/contracts";
import { assertTransition, newId } from "@taki/domain";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { auditDenied, canSeePartner, portalPartner, requirePayoutProfileRead } from "../../lib/access";
import { createApproval } from "../../lib/approvals";
import { withIdempotency } from "../../lib/idempotency";
import { notify } from "../../lib/notify";
import { accountFingerprint, encryptAccount } from "../../lib/secure";
import { maskedProfile, people } from "../../lib/g5-common";
import { applyProfileDecision, invalidateBatches, memberIdsWithRole, profileHash } from "../../lib/g5-handlers";
import { currentProfileOf, profilesOf, type ProfileRow } from "../../lib/g5-payout";
import type { ServerDeps } from "../../server";

const zVerify = z.strictObject({ decision: z.enum(["verify", "reject"]), reason: zReason, expected_version: z.number().int().min(1) });
const zChange = z.strictObject({
  bank_name: z.string().trim().min(2).max(120),
  account_holder: z.string().trim().min(2).max(160),
  account_number: z.string().trim().transform((v) => v.replace(/[\s.-]/g, "")).pipe(z.string().regex(/^\d{6,20}$/, "Số tài khoản gồm 6-20 chữ số")),
  expected_profile_version: z.number().int().min(0)
});

function profileItem(p: ProfileRow) {
  return { ...maskedProfile(p)!, state_label: labelOf(PROFILE_STATE, p.state), partner_id: p.partner_id, version: p.version };
}

async function staffProfiles(ctx: Ctx, partnerRef: string | undefined) {
  const params: unknown[] = [];
  let where = "TRUE";
  if (partnerRef) {
    params.push(partnerRef);
    where = "(p.id = $1 OR p.code = $1)";
  }
  const partners = await ctx.q<{ id: string; code: string; name: string; kind: string }>(`SELECT p.id, p.code, p.name, p.kind FROM partners p WHERE ${where} ORDER BY p.code`, params);
  const visible: { id: string; code: string; name: string; kind: string }[] = [];
  for (const p of partners) if (await canSeePartner(ctx, p.id)) visible.push(p);
  if (partnerRef && !visible.length) throw new DomainError("NOT_FOUND");
  const rows = await ctx.tx((q) => profilesOf(q, visible.map((p) => p.id)));
  const who = await people(ctx, rows.flatMap((r) => [r.requested_by, r.verified_by]));
  const me = ctx.member.id;
  return visible.map((p) => {
    const own = rows.filter((r) => r.partner_id === p.id);
    const current = currentProfileOf(own, p.id);
    return {
      partner: p,
      current: current ? profileItem(current) : null,
      versions: own.map((r) => ({
        ...profileItem(r),
        requested_by: who(r.requested_by),
        verified_by: who(r.verified_by),
        can_verify: { allowed: ctx.has("payout_profile.verify") && r.state === "pending_verification" && r.requested_by !== me, reason: !ctx.has("payout_profile.verify") ? "Cần quyền xác minh tài khoản nhận tiền" : r.requested_by === me ? "Người đề nghị không tự xác minh" : r.state !== "pending_verification" ? "Phiên bản không chờ xác minh" : null }
      }))
    };
  });
}

export async function registerProfileRoutes(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/payout-profiles", async (req, reply) => {
    const ctx = req.ctx;
    const { partner } = z.object({ partner: z.string().max(80).optional() }).parse(req.query ?? {});
    try {
      requirePayoutProfileRead(ctx);
    } catch (e) {
      await auditDenied(ctx, "payout_profile", partner ?? "list", "Đọc tài khoản nhận tiền bị chặn: thiếu quyền riêng (admin kỹ thuật không mặc định được xem)");
      throw e;
    }
    const data = await staffProfiles(ctx, partner);
    return sendOk(reply, data, ctx.meta({ as_of: ctx.nowIso(), completeness: "complete", redacted_fields: ["account_number", "fingerprint"] }));
  });

  app.post("/api/v1/payout-profiles/:id/verify", async (req, reply) =>
    withIdempotency(req, reply, "POST /payout-profiles/:id/verify", async () => {
      const ctx = req.ctx;
      ctx.require("payout_profile.verify");
      const { id } = req.params as { id: string };
      const body = zVerify.parse(req.body ?? {});
      const p = (await ctx.q<ProfileRow>("SELECT id, partner_id, profile_version, state, requested_by, cooldown_until, version FROM payout_profiles WHERE id = $1", [id]))[0];
      if (!p || !(await canSeePartner(ctx, p.partner_id))) throw new DomainError("NOT_FOUND");
      if (p.requested_by === ctx.member.id) {
        await ctx.tx((q) => ctx.audit(q, { action: "payout_profile.self_verify_denied", object_type: "payout_profile", object_id: p.id, summary: "Người đề nghị tự xác minh tài khoản bị chặn", outcome: "denied" }));
        throw new DomainError("SEGREGATION_VIOLATION", "Người đề nghị đổi tài khoản không tự xác minh");
      }
      if (p.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Hồ sơ đã đổi (phiên bản ${p.version})`, { currentVersion: p.version });
      if (p.state !== "pending_verification") throw new DomainError("CONFLICT", `Phiên bản này đang ở trạng thái ${labelOf(PROFILE_STATE, p.state)}`);
      if (body.decision === "verify" && p.cooldown_until && Date.parse(String((p.cooldown_until as unknown) instanceof Date ? (p.cooldown_until as unknown as Date).toISOString() : p.cooldown_until)) > ctx.now().getTime()) throw new DomainError("GATE_FAILED", "Chưa hết thời gian chờ đã cấu hình cho đổi tài khoản");
      ctx.requireStepUp();
      await ctx.tx((q) => applyProfileDecision(q, ctx, p.id, body.decision, body.reason));
      const data = await staffProfiles(ctx, p.partner_id);
      return { status: 200, body: { data: data[0], meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  // ------------------------------------------------------------ cổng đối tác (M39)
  app.get("/api/v1/portal/payout-profile", async (req, reply) => {
    const ctx = req.ctx;
    const partner = portalPartner(ctx);
    const rows = await ctx.tx((q) => profilesOf(q, [partner.id]));
    const current = currentProfileOf(rows, partner.id);
    const verified = rows.find((r) => r.state === "verified") ?? null;
    const latest = rows[0]?.profile_version ?? 0;
    const cooldown = Number(ctx.setting("payout_profile_cooldown_hours" as never, 0 as never) ?? 0);
    return sendOk(
      reply,
      {
        partner: { code: partner.code, name: partner.name },
        current: current ? profileItem(current) : null,
        verified: verified ? profileItem(verified) : null,
        history: rows.map((r) => ({ ...profileItem(r), verified: r.state === "verified" || r.state === "superseded" })),
        latest_profile_version: latest,
        pending_change: rows.some((r) => r.state === "pending_verification"),
        rules: {
          step_up_required: true,
          independent_verification: true,
          cooldown_hours: cooldown > 0 ? cooldown : null,
          cooldown_label: cooldown > 0 ? `Chờ ${cooldown} giờ trước khi xác minh` : "Thời gian chờ: chưa cấu hình",
          old_batches_keep_snapshot: true
        }
      },
      ctx.meta({ as_of: ctx.nowIso(), completeness: "complete" })
    );
  });

  app.post("/api/v1/portal/payout-profile/change-request", async (req, reply) =>
    withIdempotency(req, reply, "POST /portal/payout-profile/change-request", async () => {
      const ctx = req.ctx;
      const partner = portalPartner(ctx);
      const body = zChange.parse(req.body ?? {});
      const stepUpAt = ctx.requireStepUp();
      const secret = ctx.config.payoutProfileKey;
      const fp = accountFingerprint(secret, body.account_number);
      const cooldown = Number(ctx.setting("payout_profile_cooldown_hours" as never, 0 as never) ?? 0);
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const rows = await profilesOf(q, [partner.id]);
        const latest = rows[0]?.profile_version ?? 0;
        if (latest !== body.expected_profile_version) throw new DomainError("VERSION_CONFLICT", `Hồ sơ nhận tiền đã có phiên bản v${latest}; tải lại trước khi đề nghị`, { currentVersion: latest });
        const current = currentProfileOf(rows, partner.id);
        if (current && current.fingerprint === fp) throw new DomainError("VALIDATION_FAILED", "Tài khoản trùng với hồ sơ hiện hành", { fieldErrors: { account_number: "Trùng tài khoản hiện hành" } });
        const nv = latest + 1;
        for (const r of rows.filter((x) => x.state === "pending_verification")) {
          assertTransition("profile", "pending_verification", "rejected");
          await q.query("UPDATE payout_profiles SET state = 'rejected', decision_reason = $2, version = version + 1 WHERE id = $1", [r.id, `Đối tác thay bằng đề nghị v${nv}`]);
          await q.query("UPDATE approvals SET state = 'withdrawn', decision_reason = $2, version = version + 1 WHERE object_type = 'payout_profile' AND object_id = $1 AND state = 'pending'", [r.id, `Thay bằng đề nghị v${nv}`]);
        }
        const id = newId("ppf");
        const last4 = body.account_number.slice(-4);
        await q.query(
          "INSERT INTO payout_profiles (id, tenant_id, partner_id, profile_version, state, bank_name, account_holder, account_last4, account_cipher, fingerprint, requested_by, requested_at, step_up_at, cooldown_until, created_at) VALUES ($1,$2,$3,$4,'pending_verification',$5,$6,$7,$8,$9,$10,$11,$12,$13,$11)",
          [id, ctx.tenant.id, partner.id, nv, body.bank_name, body.account_holder, last4, encryptAccount(secret, body.account_number), fp, ctx.member.id, now, stepUpAt, cooldown > 0 ? new Date(ctx.now().getTime() + cooldown * 3_600_000).toISOString() : null]
        );
        await createApproval(q, ctx, { object_type: "payout_profile", object_id: id, content_hash: profileHash({ id, profile_version: nv, fingerprint: fp }), revision: 1, title: `Tài khoản nhận tiền ${partner.code} v${nv}`, summary: `Đuôi •••• ${last4} · ${body.account_holder}` });
        const stale = await invalidateBatches(q, ctx, { partnerId: partner.id }, `Đối tác ${partner.code} đề nghị đổi tài khoản nhận tiền sang v${nv}`);
        await ctx.audit(q, { action: "payout_profile.change_requested", object_type: "payout_profile", object_id: id, summary: `${partner.code} đề nghị tài khoản nhận tiền v${nv} (đuôi ${last4}); chờ xác minh độc lập`, before: current ? { profile_version: current.profile_version, fingerprint: current.fingerprint } : null, after: { profile_version: nv, fingerprint: fp, invalidated_batches: stale } });
        await ctx.outbox(q, { aggregate_type: "payout_profile", aggregate_id: id, aggregate_version: 1, type: "PayoutProfileChangeRequested", payload: { id, version: 1, profile_version: nv } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: await memberIdsWithRole(q, "approver"), category: "payout", kind: "payout_profile.verify", title: `${partner.code} đề nghị đổi tài khoản nhận tiền v${nv}: cần xác minh độc lập`, link: "/payouts/profiles", object_type: "payout_profile", object_id: id, actor_member_id: ctx.member.id, at: now });
        return { id, nv, stale };
      });
      ctx.emit({ to: "tenant", type: "payout.updated", data: { id: out.id } });
      const rows = await ctx.tx((q) => profilesOf(q, [partner.id]));
      const created = rows.find((r) => r.id === out.id)!;
      return { status: 201, body: { data: { profile: profileItem(created), invalidated_batches: out.stale.length, note: "Phiên bản mới chờ xác minh độc lập; lệnh chi cũ giữ phiên bản đã chốt và cần duyệt lại" }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  void iso;
}
