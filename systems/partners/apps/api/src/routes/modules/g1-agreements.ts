/**
 * G1 · Thoả thuận hợp tác có phiên bản (M06). Đặc tả mục 3, 16; AC06.
 * - GET /agreements, GET /agreements/:code (phiên bản, hash, chấp thuận theo phạm vi, membership cần chấp thuận lại).
 * - POST /agreements/:code/versions: phát hành phiên bản mới (bản cũ superseded). Thay đổi TRỌNG YẾU → mọi membership còn hiệu lực
 *   đổi agreement_version_required = phiên bản mới (KHÔNG ghi là đã chấp thuận) → hoạt động mới bị chặn TERMS_NOT_ACCEPTED tới khi
 *   đối tác chấp thuận qua cổng. Không coi bản mẫu là hợp đồng đã ký: bằng chứng ký thật nằm ở App 05 (chưa kết nối).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zId } from "@taki/contracts";
import { newId } from "@taki/domain";
import { fileHash } from "@taki/domain/server";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { lite, membersLite } from "../../lib/common";
import { requirePartner, visiblePartnerIds } from "../../lib/access";
import { notify } from "../../lib/notify";
import { AGREEMENT_COLUMNS, LIVE_MEMBERSHIP_STATES, portalMembersOf, type AgreementRow } from "../../lib/g1-applications";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";

export const zAgreementVersion = z.strictObject({
  expected_version: z.number().int().min(0),
  title: z.string().trim().min(3).max(200).optional(),
  body: z.string().trim().min(20, "Nội dung điều khoản tối thiểu 20 ký tự").max(20000),
  material_change: z.boolean(),
  reason: z.string().trim().min(5, "Cần ghi lý do tối thiểu 5 ký tự").max(2000),
  program_id: zId.optional()
});

/** Tách thân điều khoản thành mục đánh số ("1. Tiêu đề\nNội dung"). */
export function sectionsOf(body: string): { title: string; text: string }[] {
  return body
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const [first, ...rest] = block.split("\n");
      return rest.length ? { title: first.trim(), text: rest.join("\n").trim() } : { title: "", text: first.trim() };
    });
}

export function presentVersion(a: AgreementRow) {
  return {
    id: a.id,
    code: a.code,
    version: a.version,
    title: a.title,
    body: a.body,
    sections: sectionsOf(a.body),
    content_hash: a.content_hash,
    material_change: a.material_change,
    state: a.state,
    state_label: a.state === "active" ? "Đang hiệu lực" : a.state === "superseded" ? "Đã thay thế" : "Nháp",
    effective_from: iso(a.effective_from),
    source_ref: a.source_ref,
    created_at: iso(a.created_at)
  };
}

async function signatureStatus(ctx: Ctx): Promise<{ label: string; connected: boolean }> {
  const app05 = (await ctx.q<{ status: string }>("SELECT status FROM integrations WHERE kind = 'app05'"))[0];
  const connected = app05?.status === "connected";
  return { label: connected ? "Theo tài liệu ký App 05" : "Chưa kết nối thật", connected };
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/agreements", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("partner.read", "agreement.manage");
    const rows = await ctx.q<AgreementRow & { program_code: string | null }>(`SELECT ${AGREEMENT_COLUMNS.split(", ").map((c) => `a.${c}`).join(", ")}, pr.code AS program_code FROM agreements a LEFT JOIN programs pr ON pr.id = a.program_id ORDER BY a.code, a.version DESC`);
    const scope = await visiblePartnerIds(ctx);
    const pending = await ctx.q<{ agreement_code: string; n: number }>(`SELECT agreement_code, count(*)::int AS n FROM partner_memberships WHERE state = ANY($1) AND COALESCE(agreement_version_accepted, 0) < agreement_version_required ${scope === "all" ? "" : "AND partner_id = ANY($2)"} GROUP BY agreement_code`, scope === "all" ? [[...LIVE_MEMBERSHIP_STATES]] : [[...LIVE_MEMBERSHIP_STATES], scope]);
    const byCode = new Map<string, (typeof rows)[number][]>();
    for (const r of rows) byCode.set(r.code, [...(byCode.get(r.code) ?? []), r]);
    const items = [...byCode.entries()].map(([code, list]) => {
      const cur = list.find((x) => x.state === "active") ?? list[0];
      return { code, program_code: cur.program_code, title: cur.title, current_version: cur.version, state: cur.state, content_hash: cur.content_hash, effective_from: iso(cur.effective_from), versions: list.length, memberships_pending_acceptance: pending.find((p) => p.agreement_code === code)?.n ?? 0 };
    });
    return sendOk(reply, items, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.get("/api/v1/agreements/:code", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("partner.read", "agreement.manage");
    const code = (req.params as { code: string }).code;
    const qy = z.object({ partner: z.string().max(40).optional(), version: z.coerce.number().int().min(1).optional() }).parse(req.query ?? {});
    const versions = await ctx.q<AgreementRow>(`SELECT ${AGREEMENT_COLUMNS} FROM agreements WHERE code = $1 ORDER BY version DESC`, [code]);
    if (!versions.length) throw new DomainError("NOT_FOUND");
    const current = versions.find((v) => v.state === "active") ?? versions[0];
    const viewing = qy.version ? versions.find((v) => v.version === qy.version) : current;
    if (!viewing) throw new DomainError("NOT_FOUND", "Không có phiên bản này");
    const program = current.program_id ? (await ctx.q<{ id: string; code: string; name: string }>("SELECT id, code, name FROM programs WHERE id = $1", [current.program_id]))[0] ?? null : null;
    const scope = await visiblePartnerIds(ctx);
    const scopeSql = scope === "all" ? "TRUE" : "x.partner_id = ANY($2)";
    const scopeParams = scope === "all" ? [] : [scope];
    const acceptances = await ctx.q<{ id: string; agreement_version: number; content_hash: string; partner_id: string; partner_code: string; partner_name: string; membership_id: string | null; actor_id: string; evidence_ref: string; accepted_at: Date }>(`SELECT x.id, x.agreement_version, x.content_hash, x.partner_id, p.code AS partner_code, p.name AS partner_name, x.membership_id, x.actor_id, x.evidence_ref, x.accepted_at FROM agreement_acceptances x JOIN partners p ON p.id = x.partner_id WHERE x.agreement_code = $1 AND ${scopeSql} ORDER BY x.accepted_at DESC`, [code, ...scopeParams]);
    const memberships = await ctx.q<{ id: string; code: string; state: string; partner_id: string; partner_code: string; partner_name: string; agreement_version_required: number; agreement_version_accepted: number | null; version: number }>(`SELECT x.id, x.code, x.state, x.partner_id, p.code AS partner_code, p.name AS partner_name, x.agreement_version_required, x.agreement_version_accepted, x.version FROM partner_memberships x JOIN partners p ON p.id = x.partner_id WHERE x.agreement_code = $1 AND ${scopeSql} ORDER BY p.code`, [code, ...scopeParams]);
    const people = await membersLite(ctx, acceptances.map((a) => a.actor_id));
    let focus = null;
    if (qy.partner) {
      const p = await requirePartner(ctx, qy.partner);
      const acc = acceptances.filter((a) => a.partner_id === p.id).sort((a, b) => b.agreement_version - a.agreement_version)[0] ?? null;
      const mbs = memberships.filter((m) => m.partner_id === p.id);
      focus = {
        partner: { id: p.id, code: p.code, name: p.name },
        accepted_version: acc?.agreement_version ?? null,
        accepted_hash: acc?.content_hash ?? null,
        accepted_at: acc ? iso(acc.accepted_at) : null,
        evidence_ref: acc?.evidence_ref ?? null,
        accepted_hash_matches_version: acc ? versions.find((v) => v.version === acc.agreement_version)?.content_hash === acc.content_hash : null,
        memberships: mbs.map((m) => ({ code: m.code, state: m.state, required: m.agreement_version_required, accepted: m.agreement_version_accepted, needs_acceptance: (m.agreement_version_accepted ?? 0) < m.agreement_version_required }))
      };
    }
    const sig = await signatureStatus(ctx);
    return sendOk(reply, {
      code,
      program,
      current: presentVersion(current),
      viewing: presentVersion(viewing),
      versions: versions.map((v) => ({ version: v.version, title: v.title, state: v.state, state_label: v.state === "active" ? "Đang hiệu lực" : v.state === "superseded" ? "Đã thay thế" : "Nháp", content_hash: v.content_hash, material_change: v.material_change, effective_from: iso(v.effective_from), created_at: iso(v.created_at) })),
      acceptances: acceptances.map((a) => ({ id: a.id, version: a.agreement_version, content_hash: a.content_hash, partner: { id: a.partner_id, code: a.partner_code, name: a.partner_name }, actor: lite(people, a.actor_id), evidence_ref: a.evidence_ref, accepted_at: iso(a.accepted_at) })),
      memberships: memberships.map((m) => ({ id: m.id, code: m.code, state: m.state, partner: { id: m.partner_id, code: m.partner_code, name: m.partner_name }, required: m.agreement_version_required, accepted: m.agreement_version_accepted, needs_acceptance: (m.agreement_version_accepted ?? 0) < m.agreement_version_required })),
      partners: [...new Map(memberships.map((m) => [m.partner_code, { code: m.partner_code, name: m.partner_name }])).values()],
      focus,
      signature: sig,
      document_source: "App 05",
      is_template: true,
      can_publish: ctx.has("agreement.manage")
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: scope === "all" ? "complete" : "partial", version: current.version }));
  });

  app.post("/api/v1/agreements/:code/versions", async (req, reply) =>
    withIdempotency(req, reply, "POST /agreements/:code/versions", async () => {
      const ctx = req.ctx;
      ctx.require("agreement.manage");
      const code = (req.params as { code: string }).code;
      if (!/^AGR-[A-Z0-9-]{1,20}$/.test(code)) throw new DomainError("VALIDATION_FAILED", "Mã thoả thuận dạng AGR-xxx", { fieldErrors: { code: "Mã thoả thuận dạng AGR-xxx" } });
      const body = zAgreementVersion.parse(req.body ?? {});
      const latest = (await ctx.q<AgreementRow>(`SELECT ${AGREEMENT_COLUMNS} FROM agreements WHERE code = $1 ORDER BY version DESC LIMIT 1`, [code]))[0] ?? null;
      const latestVersion = latest?.version ?? 0;
      if (body.expected_version !== latestVersion) throw new DomainError("VERSION_CONFLICT", `Thoả thuận ${code} đã có phiên bản v${latestVersion} (bạn soạn từ v${body.expected_version}). Tải lại.`, { currentVersion: latestVersion, context: { current_version: latestVersion } });
      let programId = latest?.program_id ?? null;
      if (!latest) {
        if (!body.program_id) throw new DomainError("VALIDATION_FAILED", "Thoả thuận mới cần chương trình", { fieldErrors: { program_id: "Chọn chương trình" } });
        const p = (await ctx.q<{ id: string }>("SELECT id FROM programs WHERE id = $1 OR code = $1", [body.program_id]))[0];
        if (!p) throw new DomainError("VALIDATION_FAILED", "Chương trình không tồn tại", { fieldErrors: { program_id: "Chọn chương trình trong danh sách" } });
        const other = (await ctx.q<{ code: string }>("SELECT code FROM agreements WHERE program_id = $1 AND state = 'active' LIMIT 1", [p.id]))[0];
        if (other) throw new DomainError("CONFLICT", `Chương trình đã có thoả thuận ${other.code} đang hiệu lực; phát hành phiên bản mới của ${other.code}`);
        programId = p.id;
      } else if (body.program_id) throw new DomainError("VALIDATION_FAILED", "Không đổi chương trình của thoả thuận đã có", { fieldErrors: { program_id: "Bỏ trường này" } });
      if (latest && latest.body.trim() === body.body.trim()) throw new DomainError("VALIDATION_FAILED", "Nội dung điều khoản không thay đổi so với phiên bản hiện hành", { fieldErrors: { body: "Nội dung chưa thay đổi" } });
      const version = latestVersion + 1;
      const hash = fileHash(body.body);
      const id = newId("agr");
      const now = ctx.nowIso();
      const title = body.title ?? latest?.title ?? `${code} · Điều khoản chương trình`;
      const r = await ctx.tx(async (q) => {
        await q.query("UPDATE agreements SET state = 'superseded' WHERE code = $1 AND state = 'active'", [code]);
        await q.query("INSERT INTO agreements (id, tenant_id, code, version, program_id, title, body, content_hash, material_change, state, effective_from, source_ref, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'active',$10,$11,$10)", [id, ctx.tenant.id, code, version, programId, title, body.body, hash, body.material_change, now, latest?.source_ref ?? "App 10 · bản soạn (tài liệu ký App 05 chưa kết nối thật)"]);
        let affected: { id: string; code: string; partner_id: string }[] = [];
        if (body.material_change && latest) {
          // Thay đổi trọng yếu: yêu cầu chấp thuận lại; KHÔNG đổi agreement_version_accepted (không ghi là đã chấp thuận)
          affected = (await q.query<{ id: string; code: string; partner_id: string }>("UPDATE partner_memberships SET agreement_version_required = $2, updated_at = $3, version = version + 1 WHERE agreement_code = $1 AND state = ANY($4) AND agreement_version_required < $2 RETURNING id, code, partner_id", [code, version, now, [...LIVE_MEMBERSHIP_STATES]])).rows;
          for (const m of affected) await q.query("INSERT INTO membership_events (id, tenant_id, membership_id, from_state, to_state, reason, actor_id, occurred_at) SELECT $1, $2, id, state, state, $3, $4, $5 FROM partner_memberships WHERE id = $6", [newId("mbe"), ctx.tenant.id, `Cần chấp thuận lại ${code} v${version} (thay đổi trọng yếu): ${body.reason}`, ctx.member.id, now, m.id]);
        }
        await ctx.audit(q, { action: "agreement.version_published", object_type: "agreement", object_id: id, summary: `Phát hành ${code} v${version}${body.material_change ? ` (thay đổi trọng yếu: ${affected.length} membership cần chấp thuận lại)` : " (không trọng yếu)"}`, reason: body.reason, before: latest ? { version: latest.version, hash: latest.content_hash } : null, after: { version, hash, material_change: body.material_change, memberships_reaccept: affected.map((m) => m.code) } });
        await ctx.outbox(q, { aggregate_type: "agreement", aggregate_id: id, aggregate_version: version, type: "AgreementVersionPublished", payload: { id, code, version, content_hash: hash, material_change: body.material_change } });
        if (affected.length) {
          const members = await portalMembersOf(q, [...new Set(affected.map((m) => m.partner_id))]);
          await notify(q, { tenant_id: ctx.tenant.id, member_ids: members, category: "policy", kind: "agreement.reaccept", title: `Điều khoản ${code} có phiên bản v${version}: cần chấp thuận để tiếp tục tạo link, lead mới`, link: "/p/join/terms", object_type: "agreement", object_id: id, actor_member_id: ctx.member.id, at: now, dedupe_key: `agreement.reaccept:${code}:${version}` });
        }
        return affected;
      });
      ctx.emit({ to: "tenant", type: "partner.updated", data: { id } });
      return { status: 201, body: { data: { id, code, version, state: "active", revision: version, content_hash: hash, material_change: body.material_change, memberships_requiring_acceptance: r.map((m) => m.code), as_of: now, correlation_id: ctx.traceId }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true })
  );
}
