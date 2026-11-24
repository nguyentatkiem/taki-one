/**
 * G1 · Cổng đối tác: đăng ký tham gia chương trình trên di động (M34) và xem/chấp thuận điều khoản.
 * - Đối tác lấy từ PHIÊN (portalPartner), KHÔNG nhận partner_id từ URL/body (strictObject từ chối trường lạ).
 * - Hồ sơ đối tác khác → 404 nhất quán + auditDenied (AC02).
 * - Lưu nháp không kích hoạt membership; thiếu chấp thuận mục đích xử lý dữ liệu → 422 CONSENT_REQUIRED, vẫn Draft (AC04).
 * - Chấp thuận điều khoản gắn đúng phiên bản + hash + chủ thể + bằng chứng (bất biến); lệch hash → 409 (AC06).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import * as E from "@taki/contracts";
import { DomainError, zId } from "@taki/contracts";
import { newId } from "@taki/domain";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { auditDenied, portalPartner } from "../../lib/access";
import { notify } from "../../lib/notify";
import { AGREEMENT_COLUMNS, APPLICATION_COLUMNS, LIVE_MEMBERSHIP_STATES, type AgreementRow, type ApplicationRow, missingForSubmit } from "../../lib/g1-applications";
import { createApplication, submitApplication, updateApplication } from "./g1-applications";
import { MEMBERSHIP_SELECT, presentMembership, type MembershipFull } from "./g1-memberships";
import { presentVersion } from "./g1-agreements";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";

const zPortalFields = {
  partner_type: z.enum(["company", "collaborator", "affiliate"]).optional(),
  channel: z.string().trim().max(200).nullable().optional(),
  program_id: zId.nullable().optional(),
  consent: z.boolean().optional()
};
export const zPortalApplicationCreate = z.strictObject(zPortalFields);
export const zPortalApplicationUpdate = z.strictObject({ ...zPortalFields, expected_revision: z.number().int().min(1) });
export const zPortalSubmit = z.strictObject({ expected_revision: z.number().int().min(1) });
export const zPortalAccept = z.strictObject({
  version: z.number().int().min(1),
  content_hash: z.string().regex(/^sha256:[0-9a-f]{64}$/, "Hash nội dung dạng sha256:<64 hex>"),
  confirm: z.literal(true, { message: "Cần xác nhận đã đọc toàn bộ điều khoản" })
});

/** Hồ sơ cổng của CHÍNH đối tác trong phiên; khác → 404 + ghi nhận truy cập bị từ chối. */
async function ownApplication(ctx: Ctx, idOrCode: string): Promise<ApplicationRow & { program_code: string | null; program_name: string | null }> {
  const p = portalPartner(ctx);
  const a = (await ctx.q<ApplicationRow & { program_code: string | null; program_name: string | null }>(`SELECT ${APPLICATION_COLUMNS.split(", ").map((c) => `a.${c}`).join(", ")}, pr.code AS program_code, pr.name AS program_name FROM partner_applications a LEFT JOIN programs pr ON pr.id = a.program_id WHERE (a.id = $1 OR a.code = $1)`, [idOrCode]))[0];
  if (!a || a.partner_id !== p.id || a.source !== "portal") {
    await auditDenied(ctx, "application", idOrCode, "Đối tác truy cập hồ sơ không thuộc mình");
    throw new DomainError("NOT_FOUND");
  }
  return a;
}

function presentOwn(a: ApplicationRow & { program_code?: string | null; program_name?: string | null }) {
  return {
    id: a.id,
    code: a.code,
    partner_type: a.partner_type,
    partner_type_label: E.PARTNER_KIND[a.partner_type]?.label ?? a.partner_type,
    channel: a.channel,
    program_id: a.program_id,
    program_code: a.program_code ?? null,
    program_name: a.program_name ?? null,
    consent: Boolean(a.consent_ref),
    state: a.state,
    state_label: E.APPLICATION_STATE[a.state]?.label ?? a.state,
    state_tone: E.APPLICATION_STATE[a.state]?.tone ?? "neutral",
    revision: a.revision,
    info_request: a.info_request,
    decision_reason: a.state === "rejected" || a.state === "needs_info" ? a.decision_reason : null,
    missing: missingForSubmit(a).map((m) => ({ field: m.field, label: m.label })),
    editable: ["draft", "submitted", "needs_info"].includes(a.state),
    can_submit: ["draft", "needs_info"].includes(a.state),
    updated_at: iso(a.updated_at)
  };
}

async function assertProgramOpenForPartner(ctx: Ctx, programId: string | null | undefined, exceptAppId?: string) {
  if (!programId) return;
  const p = portalPartner(ctx);
  const prog = (await ctx.q<{ id: string; code: string; state: string }>("SELECT id, code, state FROM programs WHERE id = $1 OR code = $1", [programId]))[0];
  if (!prog) throw new DomainError("VALIDATION_FAILED", "Chương trình không tồn tại", { fieldErrors: { program_id: "Chọn chương trình trong danh sách" } });
  const live = await ctx.q("SELECT 1 FROM partner_memberships WHERE partner_id = $1 AND program_id = $2 AND state = ANY($3)", [p.id, prog.id, [...LIVE_MEMBERSHIP_STATES]]);
  if (live.length) throw new DomainError("CONFLICT", `Bạn đã tham gia ${prog.code}; không cần đăng ký lại`, { fieldErrors: { program_id: "Đã tham gia chương trình này" } });
  const open = await ctx.q<{ code: string }>("SELECT code FROM partner_applications WHERE partner_id = $1 AND program_id = $2 AND state IN ('draft','submitted','needs_info') AND ($3::text IS NULL OR id <> $3)", [p.id, prog.id, exceptAppId ?? null]);
  if (open.length) throw new DomainError("CONFLICT", `Đã có hồ sơ ${open[0].code} đang mở cho ${prog.code}; sửa hồ sơ đó`, { fieldErrors: { program_id: "Đã có hồ sơ đang mở" } });
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  // ------------------------------------------------------------------ M34: đăng ký tham gia chương trình
  app.get("/api/v1/portal/applications", async (req, reply) => {
    const ctx = req.ctx;
    const p = portalPartner(ctx);
    const rows = await ctx.q<ApplicationRow & { program_code: string | null; program_name: string | null }>(`SELECT ${APPLICATION_COLUMNS.split(", ").map((c) => `a.${c}`).join(", ")}, pr.code AS program_code, pr.name AS program_name FROM partner_applications a LEFT JOIN programs pr ON pr.id = a.program_id WHERE a.partner_id = $1 AND a.source = 'portal' ORDER BY a.updated_at DESC`, [p.id]);
    const programs = await ctx.q<{ id: string; code: string; name: string; state: string; member_state: string | null }>("SELECT pr.id, pr.code, pr.name, pr.state, (SELECT m.state FROM partner_memberships m WHERE m.partner_id = $1 AND m.program_id = pr.id AND m.state = ANY($2) LIMIT 1) AS member_state FROM programs pr WHERE pr.state <> 'ended' ORDER BY pr.code", [p.id, [...LIVE_MEMBERSHIP_STATES]]);
    const pendingTerms = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM partner_memberships WHERE partner_id = $1 AND state = ANY($2) AND COALESCE(agreement_version_accepted, 0) < agreement_version_required", [p.id, [...LIVE_MEMBERSHIP_STATES]]))[0]?.n ?? 0;
    return sendOk(reply, {
      items: rows.map(presentOwn),
      programs: programs.map((x) => ({ id: x.id, code: x.code, name: x.name, state: x.state, state_label: E.PROGRAM_STATE[x.state]?.label ?? x.state, member_state: x.member_state, member_state_label: x.member_state ? E.MEMBERSHIP_STATE[x.member_state]?.label ?? x.member_state : null, can_apply: !x.member_state })),
      default_partner_type: p.kind,
      kinds: Object.entries(E.PARTNER_KIND).map(([k, v]) => ({ key: k, label: v.label })),
      terms_pending: pendingTerms
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }));
  });

  app.post("/api/v1/portal/applications", async (req, reply) =>
    withIdempotency(req, reply, "POST /portal/applications", async () => {
      const ctx = req.ctx;
      const p = portalPartner(ctx);
      const body = zPortalApplicationCreate.parse(req.body ?? {});
      await assertProgramOpenForPartner(ctx, body.program_id);
      const r = await createApplication(ctx, { ...body, partner_type: body.partner_type ?? (p.kind as "company" | "collaborator" | "affiliate") }, { source: "portal", partnerId: p.id, applicantName: p.name });
      const a = await ownApplication(ctx, r.id);
      return { status: 201, body: { data: { id: a.id, state: a.state, revision: a.revision, as_of: ctx.nowIso(), correlation_id: ctx.traceId, application: presentOwn(a), note: "Đã lưu nháp. Lưu nháp chưa kích hoạt membership." }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  app.put("/api/v1/portal/applications/:id", async (req, reply) =>
    withIdempotency(req, reply, "PUT /portal/applications/:id", async () => {
      const ctx = req.ctx;
      const body = zPortalApplicationUpdate.parse(req.body ?? {});
      const a = await ownApplication(ctx, (req.params as { id: string }).id);
      if (body.program_id !== undefined && body.program_id && body.program_id !== a.program_id) await assertProgramOpenForPartner(ctx, body.program_id, a.id);
      const r = await updateApplication(ctx, a, body, { portal: true });
      const after = await ownApplication(ctx, a.id);
      return { status: 200, body: { data: { id: after.id, state: after.state, revision: after.revision, changed: r.changed, as_of: ctx.nowIso(), correlation_id: ctx.traceId, application: presentOwn(after) }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  app.post("/api/v1/portal/applications/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /portal/applications/:id/submit", async () => {
      const ctx = req.ctx;
      const body = zPortalSubmit.parse(req.body ?? {});
      const a = await ownApplication(ctx, (req.params as { id: string }).id);
      const r = await submitApplication(ctx, a, body.expected_revision);
      const after = await ownApplication(ctx, a.id);
      return { status: 200, body: { data: { id: r.id, state: r.state, revision: r.revision, as_of: ctx.nowIso(), correlation_id: ctx.traceId, application: presentOwn(after), note: "Đã gửi để kiểm tra. Membership chỉ hoạt động sau khi hồ sơ được duyệt và bạn chấp thuận điều khoản." }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  // ------------------------------------------------------------------ điều khoản: xem và chấp thuận
  app.get("/api/v1/portal/agreements", async (req, reply) => {
    const ctx = req.ctx;
    const p = portalPartner(ctx);
    const mbs = await ctx.q<MembershipFull>(`${MEMBERSHIP_SELECT} WHERE m.partner_id = $1 ORDER BY pr.code`, [p.id]);
    const codes = [...new Set(mbs.filter((m) => (LIVE_MEMBERSHIP_STATES as readonly string[]).includes(m.state)).map((m) => m.agreement_code))];
    const current = codes.length ? await ctx.q<AgreementRow>(`SELECT ${AGREEMENT_COLUMNS} FROM agreements WHERE code = ANY($1) AND state = 'active'`, [codes]) : [];
    const accepted = await ctx.q<{ agreement_code: string; agreement_version: number; content_hash: string; evidence_ref: string; accepted_at: Date }>("SELECT agreement_code, agreement_version, content_hash, evidence_ref, accepted_at FROM agreement_acceptances WHERE partner_id = $1 ORDER BY accepted_at DESC", [p.id]);
    return sendOk(reply, {
      memberships: mbs.map((m) => {
        const pm = presentMembership(ctx, m);
        return { id: pm.id, code: pm.code, program: pm.program, state: pm.state, state_label: pm.state_label, state_tone: pm.state_tone, agreement_code: pm.agreement_code, required: pm.agreement_version_required, accepted: pm.agreement_version_accepted, needs_acceptance: pm.needs_acceptance, usable: pm.usable, blocker: pm.blocker };
      }),
      agreements: current.map((a) => {
        const v = presentVersion(a);
        const mine = accepted.filter((x) => x.agreement_code === a.code);
        const needs = mbs.some((m) => m.agreement_code === a.code && (LIVE_MEMBERSHIP_STATES as readonly string[]).includes(m.state) && (m.agreement_version_accepted ?? 0) < m.agreement_version_required);
        return { code: v.code, version: v.version, title: v.title, sections: v.sections, content_hash: v.content_hash, material_change: v.material_change, effective_from: v.effective_from, needs_acceptance: needs, accepted_this_version: mine.some((x) => x.agreement_version === a.version), history: mine.map((x) => ({ version: x.agreement_version, content_hash: x.content_hash, evidence_ref: x.evidence_ref, accepted_at: iso(x.accepted_at) })) };
      })
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }));
  });

  app.post("/api/v1/portal/agreements/:code/accept", async (req, reply) =>
    withIdempotency(req, reply, "POST /portal/agreements/:code/accept", async () => {
      const ctx = req.ctx;
      const p = portalPartner(ctx);
      const code = (req.params as { code: string }).code;
      const body = zPortalAccept.parse(req.body ?? {});
      const mbs = await ctx.q<{ id: string; code: string; owner_member_id: string | null }>("SELECT id, code, owner_member_id FROM partner_memberships WHERE partner_id = $1 AND agreement_code = $2 AND state = ANY($3) ORDER BY code", [p.id, code, [...LIVE_MEMBERSHIP_STATES]]);
      if (!mbs.length) {
        await auditDenied(ctx, "agreement", code, "Đối tác chấp thuận thoả thuận không gắn với membership của mình");
        throw new DomainError("NOT_FOUND");
      }
      const agr = (await ctx.q<AgreementRow>(`SELECT ${AGREEMENT_COLUMNS} FROM agreements WHERE code = $1 AND version = $2`, [code, body.version]))[0];
      if (!agr) throw new DomainError("NOT_FOUND", "Không có phiên bản điều khoản này");
      if (agr.state !== "active") throw new DomainError("APPROVAL_STALE", `${code} v${body.version} không còn hiệu lực; tải lại để đọc phiên bản mới`, { context: { version: body.version } });
      if (agr.content_hash !== body.content_hash) throw new DomainError("CONTENT_HASH_MISMATCH", "Nội dung điều khoản đã đổi so với bản bạn đang đọc. Tải lại và đọc lại trước khi chấp thuận.");
      const existing = (await ctx.q<{ id: string; evidence_ref: string; accepted_at: Date }>("SELECT id, evidence_ref, accepted_at FROM agreement_acceptances WHERE agreement_id = $1 AND partner_id = $2", [agr.id, p.id]))[0];
      const now = ctx.nowIso();
      const evidence = existing?.evidence_ref ?? `EVD-ACC-${p.code}-${code}-v${agr.version} · Cổng đối tác · phiên …${ctx.session.id.slice(-6)} · ${now}`;
      const updated = await ctx.tx(async (q) => {
        if (!existing) {
          await q.query("INSERT INTO agreement_acceptances (id, tenant_id, agreement_id, agreement_code, agreement_version, content_hash, partner_id, membership_id, actor_id, evidence_ref, accepted_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [newId("acc"), ctx.tenant.id, agr.id, code, agr.version, agr.content_hash, p.id, mbs[0].id, ctx.member.id, evidence, now]);
        }
        const rows = (await q.query<{ id: string; code: string; version: number }>("UPDATE partner_memberships SET agreement_version_accepted = $3, updated_at = $4, version = version + 1 WHERE partner_id = $1 AND agreement_code = $2 AND state = ANY($5) AND COALESCE(agreement_version_accepted, 0) < $3 RETURNING id, code, version", [p.id, code, agr.version, now, [...LIVE_MEMBERSHIP_STATES]])).rows;
        if (!existing || rows.length) {
          await ctx.audit(q, { action: "agreement.accepted", object_type: "agreement", object_id: agr.id, summary: `${p.code} chấp thuận ${code} v${agr.version} qua cổng đối tác${rows.length ? ` (${rows.map((r) => r.code).join(", ")})` : ""}`, after: { version: agr.version, hash: agr.content_hash, evidence_ref: evidence, memberships: rows.map((r) => r.code) } });
          await ctx.outbox(q, { aggregate_type: "agreement", aggregate_id: agr.id, aggregate_version: agr.version, type: "AgreementAccepted", payload: { agreement_id: agr.id, code, version: agr.version, partner_id: p.id, memberships: rows.map((r) => r.id) } });
          const owners = [...new Set(mbs.map((m) => m.owner_member_id).filter(Boolean) as string[])];
          await notify(q, { tenant_id: ctx.tenant.id, member_ids: owners, category: "application", kind: "agreement.accepted", title: `${p.code} đã chấp thuận ${code} v${agr.version}`, link: `/agreements/${code}?partner=${p.code}`, object_type: "agreement", object_id: agr.id, actor_member_id: ctx.member.id, at: now, dedupe_key: `agreement.accepted:${agr.id}:${p.id}` });
        }
        return rows;
      });
      ctx.emit({ to: "tenant", type: "partner.updated", data: { id: p.id } });
      const after = await ctx.q<MembershipFull>(`${MEMBERSHIP_SELECT} WHERE m.partner_id = $1 AND m.agreement_code = $2 ORDER BY m.code`, [p.id, code]);
      return {
        status: 200,
        body: {
          data: {
            id: agr.id,
            state: "accepted",
            revision: agr.version,
            code,
            version: agr.version,
            content_hash: agr.content_hash,
            evidence_ref: evidence,
            accepted_at: existing ? iso(existing.accepted_at) : now,
            memberships_updated: updated.map((r) => r.code),
            memberships: after.map((m) => {
              const pm = presentMembership(ctx, m);
              return { code: pm.code, state: pm.state, state_label: pm.state_label, usable: pm.usable, blocker: pm.blocker };
            }),
            as_of: now,
            correlation_id: ctx.traceId
          },
          meta: ctx.meta({ as_of: now })
        }
      };
    }, { required: true })
  );
}
