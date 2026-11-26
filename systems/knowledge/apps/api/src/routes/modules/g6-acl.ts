/**
 * G6 · M31 Quyền, bảo mật và nhật ký.
 *  GET  /admin/permissions          vai trò, ma trận quyền (PERMISSION_MATRIX), chính sách phân loại/duyệt, kế thừa theo không gian, epoch
 *  GET  /admin/acl/inspect          quyền hiệu lực của một người/agent trên tài liệu, kèm lý do (deny ưu tiên); không lộ tài liệu người xem không đọc được
 *  GET  /admin/acl/grants           grant trên một tài liệu (trực tiếp + kế thừa từ không gian)
 *  POST /admin/acl/grants           cấp/từ chối quyền trên tài liệu (tăng epoch, ACLChanged, acl_grant_events)
 *  POST /admin/acl/grants/:id/revoke thu hồi grant (tăng epoch, ACLChanged, acl_grant_events)
 *  GET  /audit                      nhật ký trong phạm vi (sự kiện gắn tài liệu chỉ hiện khi người xem đọc được tài liệu đó)
 * Quyền vai trò qua ctx.require; quyền bản ghi CHỈ qua lib/access. Thay đổi làm HẸP quyền (thu hồi grant allow, thêm deny) được ghi
 * thêm vào nhật ký ngoài DB để khôi phục từ bản sao lưu cũ không mở lại quyền đã thu hồi (AC39).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ACL_ACTION_LABEL, ACL_ACTIONS, CLASSIFICATION, DomainError, PERMISSION_MATRIX, ROLES, permissionsForRoles, zAclAction, zIsoTime, zReason, type Permission } from "@taki/contracts";
import { ACL_REASON_LABEL, newId, type AclAction, type Principal } from "@taki/domain";
import { iso, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { agentPrincipal, auditDenied, canDocument, inspectPrincipal, invalidateAcl, loadDocuments, memberPrincipal, requireDocument, visibleDocuments, type DocRow } from "../../lib/access";
import { bumpEpoch, policyEpoch } from "../../lib/serving";
import { appendJournal } from "../../lib/storage";
import { lite, membersLite } from "../../lib/common";
import { asQ, rolesCanRead } from "../../lib/g6-scope";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";

/** Quyền vai trò tương ứng với hành động bản ghi (quyền hiệu lực = vai trò ∩ grant bản ghi). */
const ROLE_PERM_FOR: Record<AclAction, Permission> = { read: "doc.read", edit: "doc.edit", submit: "doc.submit", review: "approval.decide", publish: "release.publish", revoke: "doc.revoke", export: "doc.export", manage: "acl.manage" };

interface GrantRow {
  id: string;
  subject_type: string;
  subject_id: string;
  resource_type: string;
  resource_id: string;
  action: string;
  effect: string;
  expires_at: Date | null;
  reason: string | null;
  granted_by: string;
  granted_at: Date;
  revoked_at: Date | null;
  revoked_by: string | null;
  policy_epoch: number | string;
}

/** Nhãn chủ thể/tài nguyên của grant (tên người, đơn vị, vai trò, agent, không gian). */
async function labeler(ctx: Ctx, grants: GrantRow[]) {
  const members = await membersLite(ctx, grants.flatMap((g) => [g.subject_type === "member" ? g.subject_id : null, g.granted_by, g.revoked_by]));
  const orgs = new Map((await ctx.q<{ id: string; name: string }>("SELECT id, name FROM org_units")).map((o) => [o.id, o.name]));
  const agents = new Map((await ctx.q<{ id: string; name: string }>("SELECT id, name FROM agents")).map((a) => [a.id, a.name]));
  const spaces = new Map((await ctx.q<{ id: string; name: string }>("SELECT id, name FROM spaces")).map((s) => [s.id, s.name]));
  const subject = (t: string, id: string) =>
    t === "member" ? `Người: ${lite(members, id)?.full_name ?? id}` : t === "org" ? `Đơn vị: ${orgs.get(id) ?? id}` : t === "role" ? `Vai trò: ${ROLES[id]?.label ?? id}` : t === "agent" ? `Agent: ${agents.get(id) ?? id}` : "Mọi thành viên";
  const describe = (g: GrantRow, docs?: Map<string, DocRow>) => ({
    id: g.id,
    subject_type: g.subject_type,
    subject_id: g.subject_id,
    subject_label: subject(g.subject_type, g.subject_id),
    resource_type: g.resource_type,
    resource_id: g.resource_id,
    resource_label: g.resource_type === "space" ? `Không gian ${spaces.get(g.resource_id) ?? g.resource_id} (kế thừa)` : g.resource_type === "document" ? `Tài liệu ${docs?.get(g.resource_id)?.code ?? g.resource_id}` : `Bộ sưu tập ${g.resource_id} (không cấp quyền)`,
    action: g.action,
    action_label: ACL_ACTION_LABEL[g.action as AclAction] ?? g.action,
    effect: g.effect,
    effect_label: g.effect === "deny" ? "Từ chối (ưu tiên)" : "Cho phép",
    expires_at: iso(g.expires_at),
    reason: g.reason,
    granted_by: lite(members, g.granted_by),
    granted_at: iso(g.granted_at),
    revoked_at: iso(g.revoked_at),
    revoked_by: lite(members, g.revoked_by),
    policy_epoch: Number(g.policy_epoch),
    live: !g.revoked_at && (!g.expires_at || new Date(g.expires_at).getTime() > ctx.now().getTime())
  });
  return { describe, subject };
}

/** Ghi audit truy cập bị chặn với đúng loại đối tượng (không lưu nội dung; chỉ mã người gọi đã gửi). */
async function auditDeny(ctx: Ctx, objectType: string, objectId: string, action: string, reason: string) {
  await ctx.tx((q) => ctx.audit(q, { action: `access.denied.${action}`, object_type: objectType, object_id: objectId.slice(0, 80), summary: `Từ chối ${action}: ${reason}`, outcome: "denied" })).catch(() => undefined);
}

/** Tìm tài liệu theo id/mã trong doanh nghiệp hiện tại; không thấy → audit từ chối + 404 (không lộ tồn tại ở doanh nghiệp khác, AC01). */
async function findDocumentOr404(ctx: Ctx, idOrCode: string, action: string): Promise<DocRow> {
  const d = (await loadDocuments(ctx, "d.id = $1 OR d.code = $1", [idOrCode]))[0];
  if (!d) {
    await auditDenied(ctx, idOrCode.slice(0, 80), action, "not_found_in_tenant");
    throw new DomainError("NOT_FOUND");
  }
  return requireDocument(ctx, d.id, "read");
}

/**
 * Thẩm quyền cấp/thu hồi grant trên tài liệu: phải ĐỌC được tài liệu (ngoài quyền → 404) và
 *  - tài liệu Hạn chế/Mật hoặc grant hành động "manage": cần quyền quản lý (manage) trên chính tài liệu;
 *  - còn lại: vai trò acl.manage hoặc quyền manage trên tài liệu.
 * Admin kỹ thuật không đọc được nội dung nên không cấp được quyền nội dung (grant riêng do chủ sở hữu cấp).
 */
async function assertGrantAuthority(ctx: Ctx, doc: DocRow, action: string) {
  const manage = await canDocument(ctx, doc, "manage");
  if (doc.classification === "restricted" || doc.classification === "secret" || action === "manage") {
    if (!manage) throw new DomainError("SCOPE_DENIED", `Tài liệu mức ${CLASSIFICATION[doc.classification]?.label ?? doc.classification} hoặc quyền quản lý chỉ do người có quyền quản lý chính tài liệu cấp hoặc thu hồi`, { context: { classification: doc.classification } });
    return;
  }
  if (!manage && !ctx.has("acl.manage")) throw new DomainError("SCOPE_DENIED", "Bạn cần vai trò quản trị quyền (acl.manage) hoặc quyền quản lý tài liệu để thay đổi grant", { context: { missing_any_of: ["acl.manage", "manage(document)"] } });
}

const zGrant = z.strictObject({
  subject_type: z.enum(["member", "org", "role", "agent"]),
  subject_id: z.string().min(1).max(80),
  document_id: z.string().min(1).max(80),
  action: zAclAction,
  effect: z.enum(["allow", "deny"]),
  expires_at: zIsoTime.optional().nullable(),
  reason: zReason,
  acknowledge_impact: z.literal(true, { message: "Cần xác nhận đã xem phạm vi ảnh hưởng" })
});

export async function registerAcl(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/admin/permissions", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("acl.inspect", "acl.manage", "audit.read", "admin.ops", "admin.integrations", "admin.roles", "retention.manage");
    const memberships = await ctx.q<{ member_id: string; roles: string[] }>("SELECT member_id, roles FROM memberships WHERE status = 'active'");
    const mem = await membersLite(ctx, memberships.map((m) => m.member_id));
    const roles = Object.entries(ROLES).map(([key, r]) => {
      const holders = memberships.filter((m) => m.roles.includes(key)).map((m) => lite(mem, m.member_id)).filter(Boolean);
      return { key, label: r.label, description: r.description, permissions: r.permissions, can_read_content: r.permissions.includes("doc.read"), content_note: r.permissions.includes("doc.read") ? "Đọc theo grant bản ghi (ACL), không bypass" : "Không tự có quyền đọc nội dung; cần grant riêng và vai trò có quyền đọc", members: holders };
    });
    const policies = await ctx.q("SELECT level, label, rank, ai_allowed, download_allowed, export_requires_grant, external_share_allowed, requires_document_grant, requires_member_grant, link_ttl_seconds, offline_cache_allowed, retention_note, policy_version FROM classification_policies ORDER BY rank");
    const approvalPolicies = await ctx.q("SELECT document_type, require_separate_author, min_reviewers, reviewer_roles, require_step_up, review_cycle_days, review_block_when_overdue, description, policy_version FROM approval_policies ORDER BY document_type");
    const spaces = await ctx.q<{ id: string; code: string; name: string; default_classification: string }>("SELECT id, code, name, default_classification FROM spaces ORDER BY code");
    const spaceGrants = await ctx.q<GrantRow>("SELECT * FROM acl_grants WHERE resource_type = 'space' AND revoked_at IS NULL ORDER BY resource_id, subject_type, subject_id");
    const { describe } = await labeler(ctx, spaceGrants);
    const docs = await visibleDocuments(ctx);
    const delegations = await ctx.q<{ id: string; from_member_id: string; to_member_id: string; actions: string[]; document_types: string[] | null; ends_at: Date; reason: string }>("SELECT id, from_member_id, to_member_id, actions, document_types, ends_at, reason FROM delegations WHERE status = 'active' AND ends_at > $1 ORDER BY ends_at", [ctx.nowIso()]);
    const dmem = await membersLite(ctx, delegations.flatMap((d) => [d.from_member_id, d.to_member_id]));
    const ep = (await ctx.q<{ epoch: string | number; changed_at: Date; reason: string | null }>("SELECT epoch, changed_at, reason FROM acl_epochs LIMIT 1"))[0];
    const data = {
      as_of: ctx.nowIso(),
      roles,
      matrix: PERMISSION_MATRIX,
      acl_actions: ACL_ACTIONS.map((a) => ({ key: a, label: ACL_ACTION_LABEL[a], role_permission: ROLE_PERM_FOR[a] })),
      classification_policies: policies,
      approval_policies: approvalPolicies,
      inheritance: {
        note: "Quyền kế thừa từ không gian chỉ áp cho tài liệu Công khai/Nội bộ; Hạn chế/Mật cần grant trực tiếp trên tài liệu. Bộ sưu tập không cấp quyền.",
        spaces: spaces.map((s) => ({ ...s, grants: spaceGrants.filter((g) => g.resource_id === s.id).map((g) => describe(g)) }))
      },
      delegations: delegations.map((d) => ({ id: d.id, from: lite(dmem, d.from_member_id), to: lite(dmem, d.to_member_id), actions: d.actions, document_types: d.document_types, ends_at: iso(d.ends_at), reason: d.reason })),
      epoch: ep ? { epoch: Number(ep.epoch), changed_at: iso(ep.changed_at), reason: ep.reason } : null,
      documents: docs.map((d) => ({ id: d.id, code: d.code, title: d.title, classification: d.classification, space_id: d.space_id })),
      capabilities: {
        inspect: ctx.has("acl.inspect") || ctx.has("acl.manage"),
        manage_acl: ctx.has("acl.manage"),
        audit: ctx.has("audit.read"),
        retention: ctx.has("retention.manage"),
        ops: ctx.has("admin.ops"),
        integrations: ctx.has("admin.integrations"),
        step_up_required: ctx.user.mfa_enabled
      },
      rules: [
        "Từ chối tường minh (deny) luôn ưu tiên hơn cho phép.",
        "Mọi API, xuất file, tìm kiếm, hỏi AI và job đều kiểm tra quyền ở máy chủ.",
        "Admin hệ thống không mặc định xem tài liệu mật; quyền kỹ thuật không đồng nghĩa quyền đọc nội dung."
      ]
    };
    return sendOk(reply, data, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  /** Quyền hiệu lực (M31 "Xem quyền hiệu lực"). member= hoặc agent=; document= (id hoặc mã) tuỳ chọn. */
  app.get("/api/v1/admin/acl/inspect", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("acl.inspect", "acl.manage");
    const q = z.object({ member: z.string().min(1).max(80).optional(), agent: z.string().min(1).max(80).optional(), document: z.string().min(1).max(80).optional() }).parse(req.query ?? {});
    if (!q.member && !q.agent) throw new DomainError("VALIDATION_FAILED", "Chọn người hoặc agent cần xem quyền", { fieldErrors: { member: "Bắt buộc chọn người hoặc agent" } });
    let target: Principal;
    let targetInfo: Record<string, unknown>;
    if (q.member) {
      target = await memberPrincipal(ctx, q.member).catch(async (e) => {
        await auditDeny(ctx, "member", q.member!, "inspect_member", "not_found_in_tenant");
        throw e;
      });
      const m = lite(await membersLite(ctx, [target.id]), target.id);
      targetInfo = { kind: "member", id: target.id, display_name: m?.display_name ?? target.id, full_name: m?.full_name ?? null, title: m?.title ?? null, roles: target.roles, role_labels: target.roles.map((r) => ROLES[r]?.label ?? r), role_can_read: rolesCanRead(target.roles), org_ids: target.org_ids };
    } else {
      const a = (await ctx.q<{ id: string; name: string; status: string; org_unit_id: string | null }>("SELECT id, name, status, org_unit_id FROM agents WHERE id = $1", [q.agent]))[0];
      if (!a) {
        await auditDeny(ctx, "agent", q.agent!, "inspect_agent", "not_found_in_tenant");
        throw new DomainError("NOT_FOUND");
      }
      target = a.status === "active" ? await agentPrincipal(ctx, a.id) : { kind: "agent", id: a.id, org_ids: a.org_unit_id ? [a.org_unit_id] : [], roles: [] };
      targetInfo = { kind: "agent", id: a.id, display_name: a.name, status: a.status, roles: [], role_labels: ["Service principal (agent)"], role_can_read: true, org_ids: target.org_ids };
    }
    const docs = q.document ? [await findDocumentOr404(ctx, q.document, "inspect")] : await loadDocuments(ctx);
    const rows = await inspectPrincipal(ctx, target, docs);
    const allGrants = rows.length ? await ctx.q<GrantRow>("SELECT * FROM acl_grants WHERE (resource_type = 'document' AND resource_id = ANY($1)) OR (resource_type = 'space' AND resource_id = ANY($2))", [rows.map((r) => r.document_id), [...new Set(docs.map((d) => d.space_id))]]) : [];
    const docMap = new Map(docs.map((d) => [d.id, d]));
    const { describe } = await labeler(ctx, allGrants);
    const byId = new Map(allGrants.map((g) => [g.id, g]));
    const perms = target.kind === "member" ? permissionsForRoles(target.roles) : null;
    const pol = new Map((await ctx.q<{ level: string; label: string; ai_allowed: boolean; download_allowed: boolean; requires_document_grant: boolean; requires_member_grant: boolean }>("SELECT level, label, ai_allowed, download_allowed, requires_document_grant, requires_member_grant FROM classification_policies")).map((p) => [p.level, p]));
    const out = rows.map((r) => ({
      document_id: r.document_id,
      code: r.code,
      title: r.title,
      classification: r.classification,
      classification_label: CLASSIFICATION[r.classification]?.label ?? r.classification,
      policy: pol.get(r.classification) ?? null,
      actions: (Object.keys(r.decisions) as AclAction[]).map((a) => {
        const d = r.decisions[a];
        const roleOk = perms ? perms.has(ROLE_PERM_FOR[a]) : true;
        const roleBlocksRead = Boolean(perms && !perms.has("doc.read"));
        const reasonLabel = roleBlocksRead ? "Vai trò không có quyền đọc nội dung (quyền kỹ thuật không đồng nghĩa quyền đọc)" : ACL_REASON_LABEL[d.reason];
        return {
          action: a,
          label: ACL_ACTION_LABEL[a],
          record_allowed: d.allowed,
          role_permission: ROLE_PERM_FOR[a],
          role_allowed: roleOk,
          effective: d.allowed && roleOk,
          reason: roleBlocksRead ? "role_cannot_read" : d.reason,
          reason_label: d.allowed && !roleOk ? `Grant cho phép nhưng vai trò thiếu quyền ${ROLE_PERM_FOR[a]}` : reasonLabel,
          matched: d.matched.map((id) => byId.get(id)).filter(Boolean).map((g) => describe(g!, docMap))
        };
      })
    }));
    await ctx.tx((tq) => ctx.audit(tq, { action: "acl.inspected", object_type: target.kind === "member" ? "member" : "agent", object_id: target.id, summary: `Xem quyền hiệu lực trên ${out.length} tài liệu` }));
    return sendOk(reply, { target: targetInfo, rows: out, note: "Chỉ hiện tài liệu bạn đọc được. Deny ưu tiên; quyền hiệu lực là giao của vai trò, grant bản ghi và mức phân loại." }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.get("/api/v1/admin/acl/grants", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("acl.inspect", "acl.manage");
    const q = z.object({ document: z.string().min(1).max(80) }).parse(req.query ?? {});
    const doc = await findDocumentOr404(ctx, q.document, "list_grants");
    const grants = await ctx.q<GrantRow>("SELECT * FROM acl_grants WHERE (resource_type = 'document' AND resource_id = $1) OR (resource_type = 'space' AND resource_id = $2) ORDER BY revoked_at NULLS FIRST, resource_type, effect DESC, granted_at", [doc.id, doc.space_id]);
    const { describe } = await labeler(ctx, grants);
    const canChange = await (async () => {
      try {
        await assertGrantAuthority(ctx, doc, "read");
        return { allowed: true, reason: null as string | null };
      } catch (e) {
        return { allowed: false, reason: (e as Error).message };
      }
    })();
    const docMap = new Map([[doc.id, doc]]);
    return sendOk(reply, { document: { id: doc.id, code: doc.code, title: doc.title, classification: doc.classification, version: doc.version }, grants: grants.map((g) => describe(g, docMap)), can_change: canChange, epoch: await policyEpoch(asQ(ctx)) }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.post("/api/v1/admin/acl/grants", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/acl/grants", async () => {
      const ctx = req.ctx;
      ctx.require("doc.read");
      const body = zGrant.parse(req.body ?? {});
      const doc = await findDocumentOr404(ctx, body.document_id, "grant");
      await assertGrantAuthority(ctx, doc, body.action);
      if (ctx.user.mfa_enabled) ctx.requireStepUp();
      // Chủ thể phải thuộc doanh nghiệp hiện tại
      const subjectOk =
        body.subject_type === "member" ? (await ctx.q("SELECT 1 FROM members WHERE id = $1 AND status = 'active'", [body.subject_id])).length > 0
        : body.subject_type === "org" ? (await ctx.q("SELECT 1 FROM org_units WHERE id = $1", [body.subject_id])).length > 0
        : body.subject_type === "role" ? Boolean(ROLES[body.subject_id])
        : (await ctx.q("SELECT 1 FROM agents WHERE id = $1", [body.subject_id])).length > 0;
      if (!subjectOk) throw new DomainError("VALIDATION_FAILED", "Chủ thể không thuộc doanh nghiệp hoặc không còn hoạt động", { fieldErrors: { subject_id: "Không hợp lệ" } });
      if (doc.classification === "secret" && body.effect === "allow" && !["member", "agent"].includes(body.subject_type)) throw new DomainError("VALIDATION_FAILED", "Tài liệu mức Mật chỉ cấp quyền chỉ đích danh người hoặc agent", { fieldErrors: { subject_type: "Chỉ người hoặc agent" } });
      if (body.expires_at && Date.parse(body.expires_at) <= ctx.now().getTime()) throw new DomainError("VALIDATION_FAILED", "Thời hạn phải ở tương lai", { fieldErrors: { expires_at: "Phải sau thời điểm hiện tại" } });
      const dup = await ctx.q("SELECT id FROM acl_grants WHERE subject_type = $1 AND subject_id = $2 AND resource_type = 'document' AND resource_id = $3 AND action = $4 AND effect = $5 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > $6)", [body.subject_type, body.subject_id, doc.id, body.action, body.effect, ctx.nowIso()]);
      if (dup.length) throw new DomainError("CONFLICT", "Grant giống hệt đang còn hiệu lực; không tạo bản trùng", { context: { grant_id: dup[0].id } });
      const id = newId("acl");
      const at = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const epoch = await bumpEpoch(q, ctx.tenant.id, `Cấp grant ${body.action}/${body.effect} trên ${doc.code}`, at);
        await q.query("INSERT INTO acl_grants (id, tenant_id, subject_type, subject_id, resource_type, resource_id, action, effect, expires_at, reason, granted_by, granted_at, policy_epoch) VALUES ($1,$2,$3,$4,'document',$5,$6,$7,$8,$9,$10,$11,$12)", [id, ctx.tenant.id, body.subject_type, body.subject_id, doc.id, body.action, body.effect, body.expires_at ?? null, body.reason, ctx.member.id, at, epoch]);
        await q.query("INSERT INTO acl_grant_events (id, tenant_id, grant_id, event, actor_id, reason, epoch, occurred_at) VALUES ($1,$2,$3,'granted',$4,$5,$6,$7)", [newId("age"), ctx.tenant.id, id, ctx.member.id, body.reason, epoch, at]);
        await ctx.audit(q, { action: "acl.granted", object_type: "acl_grant", object_id: id, summary: `${body.effect === "deny" ? "Từ chối" : "Cấp"} ${ACL_ACTION_LABEL[body.action]} trên ${doc.code} cho ${body.subject_type}:${body.subject_id}`, reason: body.reason, after: { subject_type: body.subject_type, subject_id: body.subject_id, document_id: doc.id, action: body.action, effect: body.effect, expires_at: body.expires_at ?? null, epoch } });
        await ctx.outbox(q, { aggregate_type: "acl_grant", aggregate_id: id, aggregate_version: epoch, type: "ACLChanged", payload: { grant_id: id, document_id: doc.id, change: "granted", effect: body.effect, action: body.action, epoch } });
        // Thêm deny làm HẸP quyền: ghi nhật ký ngoài DB để khôi phục từ bản sao lưu cũ vẫn áp lại (AC39)
        if (body.effect === "deny") {
          const seq = Number((await q.query<{ v: string }>("SELECT nextval('revocation_journal_seq')::text AS v")).rows[0].v);
          appendJournal(ctx.tenant.id, { seq, kind: "acl_deny_added", grant: { id, subject_type: body.subject_type, subject_id: body.subject_id, resource_type: "document", resource_id: doc.id, action: body.action, effect: "deny", expires_at: body.expires_at ?? null, reason: body.reason, granted_by: ctx.member.id, granted_at: at, policy_epoch: epoch }, epoch, at });
        }
        return { epoch };
      });
      invalidateAcl(ctx);
      ctx.emit({ to: "tenant", type: "document.updated", data: { id: doc.id } });
      return { status: 201, body: { data: { grant_id: id, document_id: doc.id, document_code: doc.code, epoch: out.epoch, impact: "Epoch quyền tăng: cache câu trả lời và ngữ cảnh theo quyền cũ bị vô hiệu ở lần dùng sau" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/admin/acl/grants/:id/revoke", async (req, reply) =>
    withIdempotency(req, reply, "POST /admin/acl/grants/:id/revoke", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason, acknowledge_impact: z.literal(true, { message: "Cần xác nhận đã xem phạm vi ảnh hưởng" }) }).parse(req.body ?? {});
      const g = (await ctx.q<GrantRow>("SELECT * FROM acl_grants WHERE id = $1", [id]))[0];
      if (!g) {
        await auditDeny(ctx, "acl_grant", id, "revoke_grant", "not_found_in_tenant");
        throw new DomainError("NOT_FOUND");
      }
      let docCode = g.resource_id;
      if (g.resource_type === "document") {
        const doc = await requireDocument(ctx, g.resource_id, "read");
        await assertGrantAuthority(ctx, doc, g.action);
        docCode = doc.code;
      } else {
        ctx.require("acl.manage");
        const inSpace = (await visibleDocuments(ctx, { where: "d.space_id = $1", params: [g.resource_id] })).length;
        if (!inSpace) throw new DomainError("NOT_FOUND");
      }
      if (ctx.user.mfa_enabled) ctx.requireStepUp();
      if (g.revoked_at) throw new DomainError("ALREADY_DECIDED", "Grant này đã được thu hồi trước đó");
      const at = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const r = await q.query("UPDATE acl_grants SET revoked_at = $2, revoked_by = $3 WHERE id = $1 AND revoked_at IS NULL RETURNING id", [id, at, ctx.member.id]);
        if (!r.rows.length) throw new DomainError("ALREADY_DECIDED", "Grant này đã được thu hồi trước đó");
        const epoch = await bumpEpoch(q, ctx.tenant.id, `Thu hồi grant ${id}`, at);
        await q.query("INSERT INTO acl_grant_events (id, tenant_id, grant_id, event, actor_id, reason, epoch, occurred_at) VALUES ($1,$2,$3,'revoked',$4,$5,$6,$7)", [newId("age"), ctx.tenant.id, id, ctx.member.id, body.reason, epoch, at]);
        await ctx.audit(q, { action: "acl.revoked", object_type: "acl_grant", object_id: id, summary: `Thu hồi grant ${ACL_ACTION_LABEL[g.action as AclAction] ?? g.action} (${g.effect}) trên ${docCode}`, reason: body.reason, before: { subject_type: g.subject_type, subject_id: g.subject_id, action: g.action, effect: g.effect }, after: { revoked_at: at, epoch } });
        await ctx.outbox(q, { aggregate_type: "acl_grant", aggregate_id: id, aggregate_version: epoch, type: "ACLChanged", payload: { grant_id: id, resource_type: g.resource_type, resource_id: g.resource_id, change: "revoked", effect: g.effect, action: g.action, epoch } });
        // Thu hồi grant cho phép làm HẸP quyền: ghi nhật ký ngoài DB (khôi phục bản sao lưu cũ không mở lại quyền, AC39)
        if (g.effect === "allow") {
          const seq = Number((await q.query<{ v: string }>("SELECT nextval('revocation_journal_seq')::text AS v")).rows[0].v);
          appendJournal(ctx.tenant.id, { seq, kind: "acl_grant_revoked", grant_id: id, resource_type: g.resource_type, resource_id: g.resource_id, revoked_at: at, revoked_by: ctx.member.id, epoch, at });
        }
        return { epoch };
      });
      invalidateAcl(ctx);
      ctx.emit({ to: "tenant", type: "document.updated", data: { id: g.resource_id } });
      return { status: 200, body: { data: { grant_id: id, revoked_at: at, epoch: out.epoch, impact: "Link tải, nguồn trích dẫn và hội thoại cũ được kiểm quyền lại ở lần dùng tiếp theo; nội dung đã đọc ngoài hệ thống không thu hồi được" }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Nhật ký trong phạm vi: sự kiện gắn tài liệu chỉ hiện khi người xem đọc được tài liệu đó. Không chứa toàn văn nội dung. */
  app.get("/api/v1/audit", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("audit.read");
    const q = z.object({
      object_type: z.string().max(40).optional(),
      object_id: z.string().max(80).optional(),
      document: z.string().max(80).optional(),
      action: z.string().max(60).optional(),
      outcome: z.enum(["allowed", "denied"]).optional(),
      actor: z.string().max(80).optional(),
      cursor: z.string().max(400).optional(),
      limit: z.coerce.number().int().min(1).max(200).optional()
    }).parse(req.query ?? {});
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replace("?", `$${params.length}`)); };
    if (q.object_type) add("object_type = ?", q.object_type);
    if (q.object_id) add("object_id = ?", q.object_id);
    if (q.action) add("action LIKE ?", `${q.action}%`);
    if (q.outcome) add("outcome = ?", q.outcome);
    if (q.actor) add("actor_id = ?", q.actor);
    const rows = await ctx.q<{ id: string; actor_id: string; actor_name: string | null; actor_type: string; action: string; object_type: string; object_id: string; summary: string; reason: string | null; outcome: string; trace_id: string; occurred_at: Date }>(
      `SELECT id, actor_id, actor_name, actor_type, action, object_type, object_id, summary, reason, outcome, trace_id, occurred_at FROM audit_events ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY occurred_at DESC, id DESC LIMIT 1000`,
      params
    );
    // Ánh xạ đối tượng → tài liệu để lọc theo quyền đọc
    const readable = new Set((await visibleDocuments(ctx)).map((d) => d.id));
    const allDocs = new Set((await ctx.q<{ id: string }>("SELECT id FROM documents")).map((d) => d.id));
    const verDoc = new Map((await ctx.q<{ id: string; document_id: string }>("SELECT id, document_id FROM document_versions")).map((v) => [v.id, v.document_id]));
    const relDoc = new Map((await ctx.q<{ id: string; document_id: string }>("SELECT id, document_id FROM releases")).map((v) => [v.id, v.document_id]));
    const aprDoc = new Map((await ctx.q<{ id: string; version_id: string | null }>("SELECT id, version_id FROM approvals")).map((a) => [a.id, a.version_id ? verDoc.get(a.version_id) ?? null : null]));
    const grantDoc = new Map((await ctx.q<{ id: string; resource_type: string; resource_id: string }>("SELECT id, resource_type, resource_id FROM acl_grants")).map((g) => [g.id, g.resource_type === "document" ? g.resource_id : null]));
    const holdDoc = new Map((await ctx.q<{ id: string; document_id: string }>("SELECT id, document_id FROM legal_holds UNION ALL SELECT id, document_id FROM deletion_requests UNION ALL SELECT id, document_id FROM revocations")).map((r) => [r.id, r.document_id]));
    const docOf = (r: { object_type: string; object_id: string }): string | null | undefined => {
      switch (r.object_type) {
        case "document":
          return r.object_id;
        case "document_version":
          return verDoc.get(r.object_id) ?? null;
        case "release":
          return relDoc.get(r.object_id) ?? null;
        case "approval":
          return aprDoc.get(r.object_id) ?? null;
        case "acl_grant":
          return grantDoc.get(r.object_id) ?? undefined;
        case "legal_hold":
        case "deletion_request":
        case "revocation":
          return holdDoc.get(r.object_id) ?? null;
        default:
          return undefined; // đối tượng không gắn tài liệu (kết nối, cờ vận hành, phiên, sao lưu...)
      }
    };
    let docFilter: string | null = null;
    if (q.document) docFilter = (await findDocumentOr404(ctx, q.document, "audit")).id;
    const visible = rows.filter((r) => {
      const d = docOf(r);
      if (docFilter && d !== docFilter) return false;
      if (d === undefined) return true;
      if (d === null) return false;
      // Mã tài liệu không thuộc doanh nghiệp (truy cập bị chặn từ ngoài): chỉ còn mã thô, không có nội dung → hiện được
      if (!allDocs.has(d)) return true;
      return readable.has(d);
    });
    const scopeKey = `audit:${ctx.member.id}:${JSON.stringify({ ...q, cursor: undefined, limit: undefined })}`;
    const { items, page } = pageOf(visible, q.cursor, q.limit ?? 50, scopeKey);
    return sendOk(reply, items.map((r) => ({ ...r, occurred_at: iso(r.occurred_at), document_id: docOf(r) ?? null })), ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: rows.length >= 1000 ? "partial" : "complete", warnings: rows.length >= 1000 ? ["Chỉ xét 1000 sự kiện gần nhất khớp bộ lọc; thu hẹp bộ lọc để xem cũ hơn"] : [] }), { page });
  });
}
