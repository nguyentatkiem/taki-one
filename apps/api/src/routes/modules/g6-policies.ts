/**
 * S38 Quyền tự động và giới hạn chi phí. Vòng đời hai bước: đề xuất (policy.propose) → duyệt (policy.approve,
 * người duyệt ≠ người đề xuất) → kích hoạt (policy_revisions bất biến, bản cũ superseded). Đề xuất của agent tự nâng
 * ngân sách/quyền/hạn mức bị đánh dấu bằng isSelfEscalation và không thể duyệt/kích hoạt (T094, có audit).
 * Mô phỏng chạy evaluatePolicy + computeRisk cho thao tác mẫu, không phát lệnh thật. Ngân sách: cap, settled (actual),
 * reserved, forecast + confidence tách riêng; không gộp reserved vào actual (T095).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AUTONOMY_LEVELS, CHANGE_OPERATIONS, DomainError, ROLES, zPolicyInput } from "@taki/contracts";
import { available, computeRisk, evaluatePolicy, isSelfEscalation, newId, type AutomationPolicy } from "@taki/domain";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { actorOf, assertVersion } from "../../lib/scope";
import { qstr, userNames } from "./g6-common";

interface PolicyRow { id: string; project_id: string; site_id: string; name: string; autonomy_level: AutomationPolicy["autonomy_level"]; allow_operations: string[]; allowed_paths: string[]; blocked_paths: string[]; max_changed_urls_per_day: number; monthly_ai_budget_minor: string; currency: string; required_approver_roles: string[]; two_person_rule: boolean; state: string; version: number; proposed_by: string; proposed_by_type: "user" | "agent"; reviewed_by: string | null; activated_by: string | null; activated_at: Date | null; supersedes_id: string | null; created_at: Date; updated_at: Date }

const POL_COLS = "id, project_id, site_id, name, autonomy_level, allow_operations, allowed_paths, blocked_paths, max_changed_urls_per_day, monthly_ai_budget_minor::text AS monthly_ai_budget_minor, currency, required_approver_roles, two_person_rule, state, version, proposed_by, proposed_by_type, reviewed_by, activated_by, activated_at, supersedes_id, created_at, updated_at";

export const LEVEL_LABEL: Record<string, string> = { observe: "Quan sát", suggest: "Đề xuất", draft: "Soạn nháp", reviewed_publish: "Xuất bản có duyệt", bounded_auto: "Tự động có giới hạn" };
const HIGH_RISK_OPS = ["redirect.patch", "canonical.patch", "robots.patch"];

const FIELDS: (keyof PolicyRow)[] = ["autonomy_level", "allow_operations", "allowed_paths", "blocked_paths", "max_changed_urls_per_day", "monthly_ai_budget_minor", "required_approver_roles", "two_person_rule"];

function norm(v: unknown): unknown {
  if (Array.isArray(v)) return [...v].map(String).sort();
  if (typeof v === "bigint") return Number(v);
  return v;
}

export function policyChanges(p: PolicyRow, base: PolicyRow | null) {
  if (!base) return [];
  const out: { field: string; from: number | string | string[]; to: number | string | string[] }[] = [];
  for (const f of FIELDS) {
    const a = norm(base[f]);
    const b = norm(p[f]);
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    const conv = (v: unknown) => (f === "monthly_ai_budget_minor" ? Number(v) : typeof v === "boolean" ? String(v) : (v as number | string | string[]));
    out.push({ field: f, from: conv(base[f]), to: conv(p[f]) });
  }
  return out;
}

/** Vi phạm tự nâng quyền: luật domain + nới đường dẫn/bỏ quy tắc hai người do agent đề xuất. */
export function escalationViolations(p: PolicyRow, base: PolicyRow | null): string[] {
  const changes = policyChanges(p, base);
  const v = isSelfEscalation({ actor_type: p.proposed_by_type, changes });
  if (p.proposed_by_type === "agent") {
    for (const c of changes) {
      if (c.field === "allowed_paths" && Array.isArray(c.to) && Array.isArray(c.from) && c.to.some((x) => !(c.from as string[]).includes(x))) v.push("Agent không được tự mở rộng đường dẫn được phép");
      if (c.field === "blocked_paths" && Array.isArray(c.to) && Array.isArray(c.from) && (c.from as string[]).some((x) => !(c.to as string[]).includes(x))) v.push("Agent không được tự bỏ đường dẫn bị chặn");
      if (c.field === "two_person_rule" && c.from === "true" && c.to === "false") v.push("Agent không được tự bỏ quy tắc hai người");
    }
    if (!base) v.push("Agent chỉ được đề xuất thay đổi trên policy đang hiệu lực, không tạo policy mới");
  }
  return v;
}

function asDomain(p: PolicyRow, forceActive = false): AutomationPolicy {
  return { id: p.id, version: p.version, autonomy_level: p.autonomy_level, allow_operations: p.allow_operations, allowed_paths: p.allowed_paths, blocked_paths: p.blocked_paths, max_changed_urls_per_day: p.max_changed_urls_per_day, required_approver_roles: p.required_approver_roles, two_person_rule: p.two_person_rule, state: (forceActive ? "active" : p.state) as AutomationPolicy["state"] };
}

async function loadPolicy(ctx: Ctx, id: string): Promise<PolicyRow> {
  const p = ctx.requireProject();
  const r = (await ctx.q<PolicyRow>(`SELECT ${POL_COLS} FROM automation_policies WHERE id = $1 AND project_id = $2`, [id, p.id]))[0];
  if (!r) throw new DomainError("NOT_FOUND");
  return r;
}

async function basePolicy(ctx: Ctx, p: PolicyRow): Promise<PolicyRow | null> {
  if (!p.supersedes_id) return null;
  return (await ctx.q<PolicyRow>(`SELECT ${POL_COLS} FROM automation_policies WHERE id = $1`, [p.supersedes_id]))[0] ?? null;
}

async function changedLast24h(ctx: Ctx, siteId: string): Promise<number> {
  const since = new Date(ctx.now().getTime() - 86_400_000).toISOString();
  const r = await ctx.q<{ n: number }>("SELECT count(DISTINCT target_id)::int AS n FROM action_commands WHERE site_id = $1 AND state IN ('succeeded','executing','unknown','reconciling','partial') AND updated_at >= $2", [siteId, since]);
  return r[0]?.n ?? 0;
}

/** Ma trận quyền theo mức tự động, tính bằng evaluatePolicy (không viết cứng). */
function permissionMatrix(sample: { allowed_paths: string[] } | null) {
  const paths = sample?.allowed_paths.length ? [sample.allowed_paths[0].replace(/\*$/, "vi-du/")] : ["/blog/vi-du/"];
  const rows = [
    { key: "read", label: "Đọc dữ liệu", op: null as string | null },
    { key: "research", label: "Nghiên cứu, phân tích", op: null },
    { key: "draft", label: "Soạn nháp trong hệ thống", op: null },
    { key: "publish", label: "Xuất bản nội dung (1 URL)", op: "content.update" },
    { key: "links", label: "Link nội bộ (5 URL)", op: "links.patch" },
    { key: "redirect", label: "Redirect, canonical, robots", op: "redirect.patch" }
  ];
  return rows.map((r) => ({
    key: r.key,
    label: r.label,
    cells: Object.fromEntries(AUTONOMY_LEVELS.map((lvl) => {
      if (!r.op) {
        if (r.key === "draft") return [lvl, lvl === "observe" ? { status: "blocked", detail: "Chỉ đọc" } : { status: "allowed", detail: lvl === "suggest" ? "Chỉ là đề xuất" : "Bản nháp nội bộ" }];
        return [lvl, { status: "allowed", detail: "Không ghi website" }];
      }
      const pol: AutomationPolicy = { id: "matrix", version: 1, autonomy_level: lvl, allow_operations: [...CHANGE_OPERATIONS], allowed_paths: [], blocked_paths: [], max_changed_urls_per_day: 1000, required_approver_roles: ["seo_lead"], two_person_rule: true, state: "active" };
      const n = r.key === "links" ? 5 : 1;
      const d = evaluatePolicy(pol, { operation: r.op, paths: Array.from({ length: n }, (_, i) => `${paths[0]}${i}`), changed_today: 0, frozen: false });
      if (!d.allowed) return [lvl, { status: "blocked", detail: d.blockers[0] ?? "Không cho phép" }];
      return [lvl, d.requires_approval ? { status: "approval", detail: `Rủi ro ${d.risk}: cần duyệt` } : { status: "auto", detail: `Rủi ro ${d.risk}: tự động trong hạn mức` }];
    }))
  }));
}

const zSample = z.strictObject({ operation: z.string().min(3).max(40), paths: z.array(z.string().min(1).max(300)).min(1).max(200), sitewide: z.boolean().optional(), template_wide: z.boolean().optional(), label: z.string().max(120).optional() });

export async function register(app: FastifyInstance) {
  app.get("/api/v1/policies", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("policy.read");
    const p = ctx.requireProject();
    const siteId = qstr(req.query, "site_id");
    if (siteId) await ctx.site(siteId);
    const rows = await ctx.q<PolicyRow>(`SELECT ${POL_COLS} FROM automation_policies WHERE project_id = $1 AND ($2::text IS NULL OR site_id = $2) ORDER BY CASE state WHEN 'active' THEN 0 WHEN 'pending_activation' THEN 1 WHEN 'draft' THEN 2 ELSE 3 END, updated_at DESC`, [p.id, siteId]);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const names = await userNames(ctx, rows.flatMap((r) => [r.proposed_by, r.reviewed_by, r.activated_by]));
    const sites = await ctx.sites();
    const canCost = ctx.has("cost.read");
    const items = await Promise.all(rows.map(async (r) => {
      const base = r.supersedes_id ? byId.get(r.supersedes_id) ?? (await basePolicy(ctx, r)) : null;
      const violations = escalationViolations(r, base);
      return {
        ...r,
        monthly_ai_budget_minor: canCost ? r.monthly_ai_budget_minor : null,
        domain: sites.find((s) => s.id === r.site_id)?.domain ?? null,
        level_label: LEVEL_LABEL[r.autonomy_level],
        created_at: iso(r.created_at), updated_at: iso(r.updated_at), activated_at: iso(r.activated_at),
        proposed_by_name: r.proposed_by_type === "agent" ? "AI service (A12 đề xuất)" : names[r.proposed_by] ?? r.proposed_by,
        reviewed_by_name: r.reviewed_by ? names[r.reviewed_by] ?? r.reviewed_by : null,
        activated_by_name: r.activated_by ? names[r.activated_by] ?? r.activated_by : null,
        changes: policyChanges(r, base).map((c) => (!canCost && c.field === "monthly_ai_budget_minor" ? { ...c, from: "ẩn", to: "ẩn" } : c)),
        violations,
        high_risk_ops: r.allow_operations.filter((o) => HIGH_RISK_OPS.includes(o)),
        changed_24h: r.state === "active" ? await changedLast24h(ctx, r.site_id) : null
      };
    }));
    const revisions = await ctx.q<{ id: string; policy_id: string; version: number; note: string | null; author_id: string; created_at: Date }>("SELECT r.id, r.policy_id, r.version, r.note, r.author_id, r.created_at FROM policy_revisions r JOIN automation_policies p ON p.id = r.policy_id WHERE p.project_id = $1 ORDER BY r.created_at DESC LIMIT 30", [p.id]);
    const rnames = await userNames(ctx, revisions.map((r) => r.author_id));
    const isAgent = actorOf(ctx).type === "agent";
    return sendOk(reply, {
      items,
      matrix: permissionMatrix(items.find((x) => x.state === "active") ?? null),
      levels: AUTONOMY_LEVELS.map((l) => ({ key: l, label: LEVEL_LABEL[l] })),
      revisions: revisions.map((r) => ({ ...r, created_at: iso(r.created_at), author_name: rnames[r.author_id] ?? r.author_id })),
      roles: Object.entries(ROLES).filter(([k]) => k !== "ai_service").map(([k, v]) => ({ key: k, label: v.label })),
      sites: sites.map((s) => ({ id: s.id, domain: s.domain })),
      can: { propose: ctx.has("policy.propose") && !isAgent, approve: ctx.has("policy.approve") && !isAgent, view_cost: canCost },
      rules: ["Thay đổi canonical/robots/redirect luôn qua quy trình rủi ro cao và cần duyệt", "Người đề xuất không tự duyệt; agent không gọi được endpoint cấp quyền", "Mọi thay đổi có expected_version và ghi audit; policy_revisions bất biến"]
    }, ctx.meta());
  });

  app.get("/api/v1/policies/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("policy.read");
    const pol = await loadPolicy(ctx, (req.params as { id: string }).id);
    const base = await basePolicy(ctx, pol);
    const revisions = await ctx.q<{ id: string; version: number; snapshot: unknown; note: string | null; author_id: string; created_at: Date }>("SELECT id, version, snapshot, note, author_id, created_at FROM policy_revisions WHERE policy_id = $1 ORDER BY version DESC", [pol.id]);
    const audit = await ctx.q<{ id: string; actor_name: string | null; actor_type: string; action: string; summary: string; occurred_at: Date }>("SELECT id, actor_name, actor_type, action, summary, occurred_at FROM audit_events WHERE object_id = $1 ORDER BY occurred_at DESC LIMIT 30", [pol.id]);
    const names = await userNames(ctx, [...revisions.map((r) => r.author_id), pol.proposed_by, pol.reviewed_by ?? "", pol.activated_by ?? ""].filter(Boolean));
    const canCost = ctx.has("cost.read");
    const sites = await ctx.sites();
    return sendOk(reply, {
      ...pol,
      monthly_ai_budget_minor: canCost ? pol.monthly_ai_budget_minor : null,
      created_at: iso(pol.created_at), updated_at: iso(pol.updated_at), activated_at: iso(pol.activated_at),
      domain: sites.find((x) => x.id === pol.site_id)?.domain ?? null,
      level_label: LEVEL_LABEL[pol.autonomy_level],
      proposed_by_name: pol.proposed_by_type === "agent" ? "AI service (A12 đề xuất)" : names[pol.proposed_by] ?? pol.proposed_by,
      reviewed_by_name: pol.reviewed_by ? names[pol.reviewed_by] ?? pol.reviewed_by : null,
      activated_by_name: pol.activated_by ? names[pol.activated_by] ?? pol.activated_by : null,
      high_risk_ops: pol.allow_operations.filter((o) => HIGH_RISK_OPS.includes(o)),
      changed_24h: pol.state === "active" ? await changedLast24h(ctx, pol.site_id) : null,
      base: base ? { id: base.id, name: base.name, version: base.version, state: base.state } : null,
      changes: policyChanges(pol, base).map((c) => (!canCost && c.field === "monthly_ai_budget_minor" ? { ...c, from: "ẩn", to: "ẩn" } : c)),
      violations: escalationViolations(pol, base),
      revisions: revisions.map((r) => ({ ...r, created_at: iso(r.created_at), author_name: names[r.author_id] ?? r.author_id })),
      audit: audit.map((a) => ({ ...a, occurred_at: iso(a.occurred_at) }))
    }, ctx.meta({ site_id: pol.site_id }));
  });

  app.post("/api/v1/policies", async (req, reply) =>
    withIdempotency(req, reply, "POST /policies", async () => {
      const ctx = req.ctx;
      ctx.require("policy.propose");
      const p = ctx.requireProject();
      const body = zPolicyInput.extend({ two_person_rule: z.boolean().optional(), note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const site = await ctx.site(body.site_id);
      const badRoles = body.required_approver_roles.filter((r) => !ROLES[r] || r === "ai_service");
      if (!body.required_approver_roles.length || badRoles.length) throw new DomainError("VALIDATION_FAILED", "Cần ít nhất một vai trò người duyệt hợp lệ (không phải AI service)", { fieldErrors: { required_approver_roles: badRoles.join(", ") || "Bắt buộc" } });
      const active = (await ctx.q<PolicyRow>(`SELECT ${POL_COLS} FROM automation_policies WHERE site_id = $1 AND state = 'active' LIMIT 1`, [site.id]))[0] ?? null;
      assertVersion(active?.version ?? 0, body.expected_version, "Policy đang hiệu lực của site");
      const actor = actorOf(ctx);
      const id = newId("pol");
      const draft: PolicyRow = { id, project_id: p.id, site_id: site.id, name: body.name, autonomy_level: body.autonomy_level, allow_operations: body.allow_operations, allowed_paths: body.allowed_paths, blocked_paths: body.blocked_paths, max_changed_urls_per_day: body.max_changed_urls_per_day, monthly_ai_budget_minor: String(body.monthly_ai_budget_minor), currency: body.currency.toUpperCase(), required_approver_roles: body.required_approver_roles, two_person_rule: body.two_person_rule ?? active?.two_person_rule ?? ctx.tenant.two_person_rule, state: "draft", version: 1, proposed_by: ctx.user.id, proposed_by_type: actor.type, reviewed_by: null, activated_by: null, activated_at: null, supersedes_id: active?.id ?? null, created_at: ctx.now(), updated_at: ctx.now() };
      const violations = escalationViolations(draft, active);
      await ctx.tx(async (q) => {
        await q.query(
          "INSERT INTO automation_policies (id, tenant_id, project_id, site_id, name, autonomy_level, allow_operations, allowed_paths, blocked_paths, max_changed_urls_per_day, monthly_ai_budget_minor, currency, required_approver_roles, two_person_rule, state, version, proposed_by, proposed_by_type, supersedes_id, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'draft',1,$15,$16,$17,$18,$18)",
          [id, ctx.tenant.id, p.id, site.id, draft.name, draft.autonomy_level, draft.allow_operations, draft.allowed_paths, draft.blocked_paths, draft.max_changed_urls_per_day, draft.monthly_ai_budget_minor, draft.currency, draft.required_approver_roles, draft.two_person_rule, ctx.user.id, actor.type, draft.supersedes_id, ctx.nowIso()]
        );
        await ctx.audit(q, { action: "policy.propose", object_type: "automation_policy", object_id: id, summary: `Đề xuất policy "${draft.name}" (${LEVEL_LABEL[draft.autonomy_level]}) cho ${site.domain}${active ? `, thay ${active.id} v${active.version}` : ""}${body.note ? `. ${body.note}` : ""}`, after: { changes: policyChanges(draft, active), violations }, actor_type: actor.type });
      });
      return { status: 201, body: { data: { id, state: "draft", version: 1, supersedes_id: draft.supersedes_id, violations }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  for (const action of ["approve", "activate", "revoke"] as const) {
    app.post(`/api/v1/policies/:id/${action}`, async (req, reply) =>
      withIdempotency(req, reply, `POST /policies/:id/${action}`, async () => {
        const ctx = req.ctx;
        ctx.require("policy.approve");
        if (actorOf(ctx).type === "agent") throw new DomainError("FORBIDDEN_SCOPE", "Agent không được gọi endpoint duyệt hoặc kích hoạt quyền");
        const body = z.strictObject({ expected_version: z.number().int().min(0), comment: z.string().trim().max(1000).optional(), reason: z.string().trim().max(1000).optional() }).parse(req.body ?? {});
        const pol = await loadPolicy(ctx, (req.params as { id: string }).id);
        assertVersion(pol.version, body.expected_version, "Policy");
        const base = await basePolicy(ctx, pol);
        if (action === "revoke") {
          if (!["draft", "pending_activation", "active"].includes(pol.state)) throw new DomainError("CONFLICT", `Policy đang ${pol.state}, không thu hồi được`);
          if (!body.reason || body.reason.length < 5) throw new DomainError("VALIDATION_FAILED", "Cần lý do thu hồi tối thiểu 5 ký tự", { fieldErrors: { reason: "Bắt buộc" } });
          await ctx.tx(async (q) => {
            await q.query("UPDATE automation_policies SET state = 'revoked', updated_at = $2, version = version + 1 WHERE id = $1", [pol.id, ctx.nowIso()]);
            await ctx.audit(q, { action: "policy.revoke", object_type: "automation_policy", object_id: pol.id, summary: `Thu hồi policy "${pol.name}" (${pol.state}). ${body.reason}${pol.state === "active" ? ". Site không còn policy hiệu lực: mọi lệnh ghi tự động bị chặn" : ""}`, before: { state: pol.state }, after: { state: "revoked" } });
          });
          return { status: 200, body: { data: { id: pol.id, state: "revoked", version: pol.version + 1 }, meta: ctx.meta() } };
        }
        if (pol.proposed_by === ctx.user.id) throw new DomainError("SELF_APPROVAL_FORBIDDEN", "Người đề xuất policy không tự duyệt hoặc kích hoạt");
        const violations = escalationViolations(pol, base);
        if (violations.length) {
          await ctx.tx((q) => ctx.audit(q, { action: "policy.escalation_blocked", object_type: "automation_policy", object_id: pol.id, summary: `Chặn ${action === "approve" ? "duyệt" : "kích hoạt"} policy do vi phạm tự nâng quyền: ${violations.join("; ")}`, after: { violations } }));
          throw new DomainError("POLICY_REJECTED", `Đề xuất vi phạm tự nâng quyền nên không thể ${action === "approve" ? "duyệt" : "kích hoạt"}: ${violations.join("; ")}`, { context: { violations } });
        }
        if (action === "approve") {
          if (pol.state !== "draft") throw new DomainError("CONFLICT", `Chỉ duyệt policy ở trạng thái nháp (hiện ${pol.state})`);
          await ctx.tx(async (q) => {
            await q.query("UPDATE automation_policies SET state = 'pending_activation', reviewed_by = $2, updated_at = $3, version = version + 1 WHERE id = $1", [pol.id, ctx.user.id, ctx.nowIso()]);
            await ctx.audit(q, { action: "policy.approve", object_type: "automation_policy", object_id: pol.id, summary: `Duyệt policy "${pol.name}", chờ kích hoạt${body.comment ? `. ${body.comment}` : ""}`, before: { state: pol.state }, after: { state: "pending_activation", changes: policyChanges(pol, base) } });
          });
          return { status: 200, body: { data: { id: pol.id, state: "pending_activation", version: pol.version + 1 }, meta: ctx.meta() } };
        }
        if (pol.state !== "pending_activation") throw new DomainError("CONFLICT", pol.state === "draft" ? "Cần duyệt trước khi kích hoạt" : `Policy đang ${pol.state}`);
        const highRisk = pol.allow_operations.some((o) => HIGH_RISK_OPS.includes(o));
        if (highRisk && pol.two_person_rule && pol.reviewed_by === ctx.user.id) throw new DomainError("SELF_APPROVAL_FORBIDDEN", "Policy có thao tác rủi ro cao: người kích hoạt phải khác người đã duyệt (quy tắc hai người)");
        const newVersion = pol.version + 1;
        const snapshot = { ...pol, created_at: iso(pol.created_at), updated_at: iso(pol.updated_at), activated_at: ctx.nowIso(), state: "active", version: newVersion, activated_by: ctx.user.id };
        await ctx.tx(async (q) => {
          const old = await q.query<{ id: string; version: number }>("UPDATE automation_policies SET state = 'superseded', updated_at = $3, version = version + 1 WHERE site_id = $1 AND state = 'active' AND id <> $2 RETURNING id, version", [pol.site_id, pol.id, ctx.nowIso()]);
          await q.query("UPDATE automation_policies SET state = 'active', activated_by = $2, activated_at = $3, updated_at = $3, version = $4 WHERE id = $1", [pol.id, ctx.user.id, ctx.nowIso(), newVersion]);
          await q.query("INSERT INTO policy_revisions (id, tenant_id, policy_id, version, snapshot, author_id, note, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [newId("polrev"), ctx.tenant.id, pol.id, newVersion, JSON.stringify(snapshot), ctx.user.id, body.comment ?? `Kích hoạt, thay ${old.rows.map((x) => x.id).join(", ") || "không có policy trước"}`, ctx.nowIso()]);
          await ctx.audit(q, { action: "policy.activate", object_type: "automation_policy", object_id: pol.id, summary: `Kích hoạt policy "${pol.name}" v${newVersion}; ${old.rows.length ? `bản cũ ${old.rows.map((x) => x.id).join(", ")} chuyển superseded` : "không có bản cũ"}`, before: base ? { id: base.id, max_changed_urls_per_day: base.max_changed_urls_per_day, monthly_ai_budget_minor: base.monthly_ai_budget_minor } : null, after: { max_changed_urls_per_day: pol.max_changed_urls_per_day, monthly_ai_budget_minor: pol.monthly_ai_budget_minor } });
          await ctx.outbox(q, { aggregate_type: "automation_policy", aggregate_id: pol.id, aggregate_version: newVersion, type: "PolicyActivated", payload: { site_id: pol.site_id, superseded: old.rows.map((x) => x.id) } });
        });
        return { status: 200, body: { data: { id: pol.id, state: "active", version: newVersion }, meta: ctx.meta() } };
      }, { required: true })
    );
  }

  /** Mô phỏng: chạy policy engine cho thao tác mẫu; không ghi gì, không phát lệnh. */
  app.post("/api/v1/policies/:id/simulate", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("policy.read");
    const body = z.strictObject({ samples: z.array(zSample).max(10).optional() }).parse(req.body ?? {});
    const pol = await loadPolicy(ctx, (req.params as { id: string }).id);
    const frozen = await ctx.isFrozen(pol.site_id);
    const changed = await changedLast24h(ctx, pol.site_id);
    const historical = await ctx.q<{ operation: string; scope_urls: string[]; title: string }>("SELECT operation, scope_urls, title FROM changesets WHERE site_id = $1 ORDER BY created_at DESC LIMIT 3", [pol.site_id]);
    const pathOf = (u: string) => u.replace(/^https?:\/\/[^/]+/, "") || "/";
    const samples = body.samples ?? [
      ...historical.map((h) => ({ operation: h.operation, paths: (h.scope_urls ?? []).map(pathOf), label: `Lịch sử: ${h.title}` })),
      { operation: "links.patch", paths: Array.from({ length: 30 }, (_, i) => `/blog/bai-${i + 1}/`), label: "Batch 30 link nội bộ" },
      { operation: "content.create", paths: ["/gio-hang/khuyen-mai/"], label: "Tạo trang trong vùng giỏ hàng" },
      { operation: "robots.patch", paths: ["/robots.txt"], sitewide: true, label: "Sửa robots.txt toàn site" }
    ];
    const results = samples.filter((s) => s.paths.length).slice(0, 8).map((s) => {
      const d = evaluatePolicy(asDomain(pol, true), { operation: s.operation, paths: s.paths, changed_today: changed, frozen: frozen.frozen, sitewide: (s as { sitewide?: boolean }).sitewide, template_wide: (s as { template_wide?: boolean }).template_wide });
      return { label: (s as { label?: string }).label ?? s.operation, operation: s.operation, url_count: s.paths.length, paths_preview: s.paths.slice(0, 3), ...d, risk_check: computeRisk(s.operation, { url_count: s.paths.length, sitewide: (s as { sitewide?: boolean }).sitewide, template_wide: (s as { template_wide?: boolean }).template_wide }) };
    });
    return sendOk(reply, { policy_id: pol.id, policy_state: pol.state, simulated_as: "active", changed_24h: changed, frozen, results, note: pol.state === "active" ? "Mô phỏng trên policy đang hiệu lực; không phát lệnh thật" : "Mô phỏng như khi policy đã kích hoạt; không phát lệnh thật" }, ctx.meta({ site_id: pol.site_id }));
  });

  app.get("/api/v1/budgets", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("policy.read");
    const p = ctx.requireProject();
    const month = qstr(req.query, "month") ?? ctx.nowIso().slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) throw new DomainError("VALIDATION_FAILED", "Tháng dạng YYYY-MM");
    const canCost = ctx.has("cost.read");
    const rows = await ctx.q<{ id: string; category: string; cap_minor: string; currency: string; settled_minor: string; reserved_minor: string; forecast_minor: string | null; forecast_confidence: string | null; version: number }>("SELECT id, category, cap_minor::text AS cap_minor, currency, settled_minor::text AS settled_minor, reserved_minor::text AS reserved_minor, forecast_minor::text AS forecast_minor, forecast_confidence, version FROM budgets WHERE project_id = $1 AND period_month = $2 ORDER BY category", [p.id, month]);
    const items = rows.map((b) => {
      const cap = BigInt(b.cap_minor);
      const settled = BigInt(b.settled_minor);
      const reserved = BigInt(b.reserved_minor);
      const av = available({ cap_minor: cap, settled_minor: settled, reserved_minor: reserved });
      const hide = (v: string | null) => (canCost ? v : null);
      return {
        id: b.id, category: b.category, currency: b.currency, version: b.version,
        cap_minor: hide(b.cap_minor), actual_minor: hide(b.settled_minor), reserved_minor: hide(b.reserved_minor), available_minor: hide(av.toString()),
        forecast_minor: hide(b.forecast_minor), forecast_confidence: b.forecast_confidence,
        used_rate: canCost && cap > 0n ? Number((settled * 10_000n) / cap) / 10_000 : null,
        committed_rate: canCost && cap > 0n ? Number(((settled + reserved) * 10_000n) / cap) / 10_000 : null,
        forecast_over_cap: canCost && b.forecast_minor !== null ? BigInt(b.forecast_minor) > cap : null,
        blocks_new_jobs: av === 0n
      };
    });
    const reservations = canCost ? await ctx.q<{ id: string; budget_id: string; category: string; purpose: string; estimated_minor: string; reserved_minor: string; actual_minor: string | null; state: string; release_reason: string | null; created_at: Date; settled_at: Date | null; job_id: string | null }>("SELECT r.id, r.budget_id, b.category, r.purpose, r.estimated_minor::text AS estimated_minor, r.reserved_minor::text AS reserved_minor, r.actual_minor::text AS actual_minor, r.state, r.release_reason, r.created_at, r.settled_at, r.job_id FROM budget_reservations r JOIN budgets b ON b.id = r.budget_id WHERE b.project_id = $1 AND b.period_month = $2 ORDER BY r.created_at DESC LIMIT 50", [p.id, month]) : [];
    const usage = canCost ? await ctx.q<{ id: string; category: string; units: string; unit: string; cost_minor: string; currency: string; source: string; job_id: string | null; occurred_at: Date }>("SELECT id, category, units::text AS units, unit, cost_minor::text AS cost_minor, currency, source, job_id, occurred_at FROM usage_events WHERE project_id = $1 AND to_char(occurred_at, 'YYYY-MM') = $2 ORDER BY occurred_at DESC LIMIT 50", [p.id, month]) : [];
    const totals: Record<string, { cap: bigint; actual: bigint; reserved: bigint; forecast: bigint }> = {};
    if (canCost) for (const b of rows) {
      const t = (totals[b.currency] ??= { cap: 0n, actual: 0n, reserved: 0n, forecast: 0n });
      t.cap += BigInt(b.cap_minor); t.actual += BigInt(b.settled_minor); t.reserved += BigInt(b.reserved_minor); t.forecast += BigInt(b.forecast_minor ?? "0");
    }
    return sendOk(reply, {
      month,
      items,
      totals: Object.fromEntries(Object.entries(totals).map(([k, t]) => [k, { cap_minor: t.cap.toString(), actual_minor: t.actual.toString(), reserved_minor: t.reserved.toString(), forecast_minor: t.forecast.toString() }])),
      reservations: reservations.map((r) => ({ ...r, created_at: iso(r.created_at), settled_at: iso(r.settled_at) })),
      usage: usage.map((u) => ({ ...u, occurred_at: iso(u.occurred_at) })),
      cost_hidden: !canCost,
      definition: "Actual = đã settle; reserved = đang giữ chỗ cho job chưa xong; forecast kèm độ tin cậy riêng. Không gộp reserved vào actual. Hết khả dụng thì chặn job mới, không tự nâng hạn mức."
    }, ctx.meta({ warnings: canCost ? [] : ["Số tiền ngân sách được ẩn (cần quyền cost.read)"] }));
  });
}
