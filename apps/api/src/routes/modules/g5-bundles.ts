/**
 * G5 · M28 Gói tri thức cho AI Agent (đặc tả mục 11, 17; AC33, AC34).
 * Lệnh: tạo gói nháp, tạo phiên bản nháp, gửi duyệt (approval handler "bundle"), quyết định duyệt (lib decideApproval), kích hoạt
 * (cần duyệt đúng manifest_hash + eval run completed đạt ngưỡng + nguồn hợp lệ + xác thực lại), tạm chặn. Không có PATCH status.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AI_FORBIDDEN_ACTIONS, BUNDLE_STATE, DomainError } from "@taki/contracts";
import { assertTransition } from "@taki/domain";
import { iso, sendOk } from "../../http";
import { agentPrincipal, aclSnapshot, decideFor, loadDocuments } from "../../lib/access";
import { createApproval, decideApproval } from "../../lib/approvals";
import { lite, membersLite } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import { notify } from "../../lib/notify";
import { nextCode } from "../../lib/serving";
import { POLICY_VERSION } from "../../lib/g5-engine";
import { buildManifest, bundleReviewers, newBundleId, sourceStatuses, writeBundleVersion, type Manifest, type ManifestSource } from "../../lib/g5-bundles";
import { ACTION_LABEL } from "../../lib/g5-engine";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";

interface BundleRow { id: string; code: string; agent_id: string; purpose: string; current_version_no: number; state: string; suspended_reason: string | null; owner_member_id: string | null; created_by: string; created_at: Date; updated_at: Date; version: number }
interface VersionRow { id: string; bundle_id: string; version_no: number; manifest: Manifest; manifest_hash: string; sources: ManifestSource[]; scope: Record<string, unknown>; policy_version: string; allowed_actions: string[]; expires_at: Date; state: string; eval_run_id: string | null; approval_id: string | null; activated_by: string | null; activated_at: Date | null; created_by: string; created_at: Date }

const BUNDLE_PERMS = ["bundle.manage", "bundle.activate", "eval.run"] as const;
const VERSION_COLS = "id, bundle_id, version_no, manifest, manifest_hash, sources, scope, policy_version, allowed_actions, expires_at, state, eval_run_id, approval_id, activated_by, activated_at, created_by, created_at";

async function loadBundle(ctx: Ctx, idOrCode: string): Promise<BundleRow> {
  const b = (await ctx.q<BundleRow>("SELECT id, code, agent_id, purpose, current_version_no, state, suspended_reason, owner_member_id, created_by, created_at, updated_at, version FROM knowledge_bundles WHERE id = $1 OR code = $1", [idOrCode]))[0];
  if (!b) throw new DomainError("NOT_FOUND", "Không có gói tri thức này");
  return b;
}

async function pendingReviewerOf(ctx: Ctx, bundleId: string): Promise<boolean> {
  const r = await ctx.q("SELECT 1 FROM approvals WHERE object_type = 'bundle' AND object_id LIKE $1 AND state IN ('pending','approved') AND $2 = ANY(reviewers) LIMIT 1", [`${bundleId}_v%`, ctx.member.id]);
  return r.length > 0;
}

async function canView(ctx: Ctx, bundleId: string): Promise<boolean> {
  return BUNDLE_PERMS.some((p) => ctx.has(p)) || (await pendingReviewerOf(ctx, bundleId));
}

/** Chi tiết gói cho người xem: manifest từng phiên bản, tình trạng nguồn (không lộ nguồn ngoài quyền), duyệt, eval, điều kiện kích hoạt. */
async function bundleView(ctx: Ctx, b: BundleRow) {
  const versions = await ctx.q<VersionRow>(`SELECT ${VERSION_COLS} FROM bundle_versions WHERE bundle_id = $1 ORDER BY version_no DESC`, [b.id]);
  const agent = (await ctx.q<{ id: string; name: string; purpose: string; allowed_tools: string[]; status: string; org_unit_id: string | null }>("SELECT id, name, purpose, allowed_tools, status, org_unit_id FROM agents WHERE id = $1", [b.agent_id]))[0] ?? null;
  const ap = agent ? await agentPrincipal(ctx, agent.id).catch(() => null) : null;
  const approvals = await ctx.q<{ id: string; code: string; object_id: string; state: string; reviewers: string[]; content_hash: string; decided_at: Date | null; decided_by: string | null }>("SELECT id, code, object_id, state, reviewers, content_hash, decided_at, decided_by FROM approvals WHERE object_type = 'bundle' AND object_id = ANY($1) ORDER BY created_at DESC", [versions.map((v) => v.id)]);
  const runs = await ctx.q<{ id: string; code: string; state: string; bundle_version: string | null; totals: any; finished_at: Date | null; started_at: Date }>("SELECT id, code, state, bundle_version, totals, finished_at, started_at FROM eval_runs WHERE bundle_version = ANY($1) ORDER BY started_at DESC", [versions.map((v) => v.id)]);
  const orgs = new Map((await ctx.q<{ id: string; name: string }>("SELECT id, name FROM org_units")).map((o) => [o.id, o.name]));
  const people = await membersLite(ctx, [b.owner_member_id, b.created_by, ...approvals.flatMap((a) => a.reviewers), ...versions.map((v) => v.activated_by)]);
  const out = [];
  for (const v of versions) {
    const sources = await sourceStatuses(ctx, v.sources, ap);
    const apr = approvals.find((a) => a.object_id === v.id) ?? null;
    const run = runs.find((r) => r.bundle_version === v.id && r.state === "completed") ?? null;
    const scopeOrgs = ((v.scope?.organization_ids as string[] | undefined) ?? []).map((o) => orgs.get(o) ?? o);
    const forbidden = v.allowed_actions.filter((a) => (AI_FORBIDDEN_ACTIONS as readonly string[]).includes(a));
    const expired = new Date(v.expires_at).getTime() <= ctx.now().getTime();
    const checklist = [
      { key: "sources", label: "Mọi nguồn hợp lệ (hiện hành, không thu hồi, đúng phiên bản, cho phép AI, agent đọc được)", ok: sources.every((s) => s.status === "ok") },
      { key: "approval", label: "Đã duyệt đúng manifest_hash", ok: Boolean(apr && apr.state === "approved" && apr.content_hash === v.manifest_hash) },
      { key: "eval", label: "Có lần kiểm thử đã chạy cho phiên bản này và đạt ngưỡng chốt trước", ok: Boolean(run?.totals?.gate_passed) },
      { key: "actions", label: "Không cấp hành động bên ngoài", ok: forbidden.length === 0 },
      { key: "expiry", label: "Còn hạn sử dụng", ok: !expired }
    ];
    out.push({
      id: v.id, version_no: v.version_no, state: v.state, state_label: BUNDLE_STATE[v.state]?.label ?? v.state, manifest_hash: v.manifest_hash, policy_version: v.policy_version,
      purpose: v.manifest.purpose, scope: { organizations: scopeOrgs, tenant: (v.scope?.tenant as string | undefined) ?? ctx.tenant.short_name },
      allowed_actions: v.allowed_actions, blocked_actions: (AI_FORBIDDEN_ACTIONS as readonly string[]).map((a) => ({ key: a, label: ACTION_LABEL[a as keyof typeof ACTION_LABEL] ?? a })),
      expires_at: iso(v.expires_at), expired, sources, created_at: iso(v.created_at), created_by: v.created_by.startsWith("system") ? { id: v.created_by, display_name: "Hệ thống", full_name: "Hệ thống" } : lite(people, v.created_by),
      approval: apr ? { id: apr.id, code: apr.code, state: apr.state, reviewers: apr.reviewers.map((r) => lite(people, r)), content_hash: apr.content_hash, decided_at: iso(apr.decided_at), i_am_reviewer: apr.reviewers.includes(ctx.member.id) } : null,
      eval_run: run ? { id: run.id, code: run.code, state: run.state, finished_at: iso(run.finished_at), gate_passed: Boolean(run.totals?.gate_passed), passed: run.totals?.passed ?? null, cases: run.totals?.cases ?? null } : null,
      activated_by: lite(people, v.activated_by), activated_at: iso(v.activated_at),
      activation_checklist: checklist, can_activate: checklist.every((c) => c.ok) && ["review", "suspended"].includes(v.state)
    });
  }
  return {
    id: b.id, code: b.code, purpose: b.purpose, state: b.state, state_label: BUNDLE_STATE[b.state]?.label ?? b.state, suspended_reason: b.suspended_reason, current_version_no: b.current_version_no, version: b.version,
    owner: lite(people, b.owner_member_id), created_by: lite(people, b.created_by), created_at: iso(b.created_at), updated_at: iso(b.updated_at),
    agent: agent ? { ...agent, org_name: agent.org_unit_id ? orgs.get(agent.org_unit_id) ?? null : null } : null,
    versions: out,
    rules: ["Gói là manifest có phiên bản; không đóng gói nội dung hay bí mật vào prompt", "Quyền kiểm lúc dùng: người dùng ∩ agent ∩ nguồn của gói", "Nguồn bị thu hồi thì gói bị chặn; nguồn có bản mới thì tạo đề xuất cập nhật, không thay âm thầm"],
    can: { manage: ctx.has("bundle.manage"), activate: ctx.has("bundle.activate"), run_eval: ctx.has("eval.run") }
  };
}

/** Kiểm nguồn khi tạo/gửi: bản hiện hành, người tạo đọc được, agent đọc được, mức bảo mật cho phép AI. */
async function validateSources(ctx: Ctx, docIds: string[], agentId: string): Promise<ManifestSource[]> {
  const docs = await loadDocuments(ctx, "d.id = ANY($1) OR d.code = ANY($1)", [docIds]);
  const snap = await aclSnapshot(ctx);
  const ap = await agentPrincipal(ctx, agentId);
  const missing: { key: string; label: string }[] = [];
  const out: ManifestSource[] = [];
  for (const id of docIds) {
    const d = docs.find((x) => x.id === id || x.code === id);
    if (!d || !decideFor(snap, [ctx.principal], d, "read").allowed) {
      missing.push({ key: id, label: "Nguồn không tồn tại trong phạm vi bạn được xem" });
      continue;
    }
    if (snap.policies.get(d.classification)?.ai_allowed === false) missing.push({ key: d.code, label: `${d.code}: mức bảo mật không cho phép đưa vào gói AI` });
    else if (!decideFor(snap, [ap], d, "read").allowed) missing.push({ key: d.code, label: `${d.code}: agent không có quyền đọc nguồn này (quyền = người dùng ∩ agent)` });
    else if (!d.current_version_id || d.serving_blocked_reason || d.lifecycle !== "active") missing.push({ key: d.code, label: `${d.code}: chưa có bản hiện hành được phục vụ` });
    else {
      const v = (await ctx.q<{ id: string; label: string; content_hash: string }>("SELECT id, label, content_hash FROM document_versions WHERE id = $1", [d.current_version_id]))[0];
      out.push({ document_id: d.id, version_id: v.id, label: `${d.code} ${v.label}`, content_hash: v.content_hash });
    }
  }
  if (missing.length) throw new DomainError("GATE_FAILED", "Nguồn chưa hợp lệ cho gói tri thức", { context: { missing } });
  return out;
}

const zCreate = z.strictObject({
  agent_id: z.string().min(1).max(80),
  purpose: z.string().trim().min(5).max(300),
  source_document_ids: z.array(z.string().min(1).max(80)).min(1).max(20),
  organization_ids: z.array(z.string().max(80)).max(10).optional(),
  expires_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày dạng YYYY-MM-DD"),
  allowed_actions: z.array(z.string().max(60)).max(10).optional(),
  owner_member_id: z.string().max(80).optional()
});

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/bundles", async (req, reply) => {
    const ctx = req.ctx;
    const all = await ctx.q<BundleRow>("SELECT id, code, agent_id, purpose, current_version_no, state, suspended_reason, owner_member_id, created_by, created_at, updated_at, version FROM knowledge_bundles ORDER BY code");
    const perms = BUNDLE_PERMS.some((p) => ctx.has(p));
    const rows = perms ? all : (await Promise.all(all.map(async (b) => ((await pendingReviewerOf(ctx, b.id)) ? b : null)))).filter(Boolean) as BundleRow[];
    if (!perms && !rows.length) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền xem gói tri thức cho agent");
    const items = [];
    for (const b of rows) items.push(await bundleView(ctx, b));
    const agents = await ctx.q<{ id: string; name: string; purpose: string; status: string }>("SELECT id, name, purpose, status FROM agents ORDER BY name");
    // Nguồn có thể đề xuất: tài liệu hiện hành người xem đọc được, mức bảo mật cho phép AI
    const snap = await aclSnapshot(ctx);
    const candidates = (await loadDocuments(ctx, "d.lifecycle = 'active' AND d.current_version_id IS NOT NULL AND d.serving_blocked_reason IS NULL")).filter((d) => decideFor(snap, [ctx.principal], d, "read").allowed && snap.policies.get(d.classification)?.ai_allowed !== false).map((d) => ({ document_id: d.id, code: d.code, title: d.title, classification: d.classification, org_unit_id: d.org_unit_id }));
    const orgs = await ctx.q<{ id: string; name: string }>("SELECT id, name FROM org_units ORDER BY code");
    return sendOk(reply, { items, agents, candidates, orgs, can: { manage: ctx.has("bundle.manage"), activate: ctx.has("bundle.activate"), run_eval: ctx.has("eval.run") } }, ctx.meta({ as_of: ctx.nowIso(), completeness: "complete" }));
  });

  app.get("/api/v1/bundles/:id", async (req, reply) => {
    const ctx = req.ctx;
    const b = await loadBundle(ctx, (req.params as { id: string }).id);
    if (!(await canView(ctx, b.id))) throw new DomainError("NOT_FOUND");
    return sendOk(reply, await bundleView(ctx, b), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** "Tạo bản gói nháp": gói mới với manifest v1 (chỉ nguồn hiện hành, người tạo và agent đọc được, mức bảo mật cho AI). */
  app.post("/api/v1/bundles", async (req, reply) =>
    withIdempotency(req, reply, "POST /bundles", async () => {
      const ctx = req.ctx;
      ctx.require("bundle.manage");
      const body = zCreate.parse(req.body ?? {});
      const bad = (body.allowed_actions ?? []).filter((a) => (AI_FORBIDDEN_ACTIONS as readonly string[]).includes(a));
      if (bad.length) throw new DomainError("TOOL_DENIED", "Gói tri thức chỉ đọc: không cấp hành động bên ngoài", { context: { actions: bad } });
      const agent = (await ctx.q<{ id: string; allowed_tools: string[]; status: string }>("SELECT id, allowed_tools, status FROM agents WHERE id = $1", [body.agent_id]))[0];
      if (!agent) throw new DomainError("VALIDATION_FAILED", "Agent không hợp lệ", { fieldErrors: { agent_id: "Chọn agent" } });
      const notAllowed = (body.allowed_actions ?? []).filter((a) => !agent.allowed_tools.includes(a));
      if (notAllowed.length) throw new DomainError("TOOL_DENIED", "Hành động nằm ngoài danh sách công cụ được phép của agent", { context: { actions: notAllowed } });
      if (body.expires_at <= ctx.today()) throw new DomainError("VALIDATION_FAILED", "Hạn của gói phải sau hôm nay", { fieldErrors: { expires_at: "Chọn ngày trong tương lai" } });
      const sources = await validateSources(ctx, [...new Set(body.source_document_ids)], agent.id);
      const owner = body.owner_member_id ?? ctx.member.id;
      const { manifest, hash } = buildManifest({ purpose: body.purpose, agent_id: agent.id, sources, scope: { organization_ids: body.organization_ids ?? [], tenant: ctx.tenant.short_name }, policy_version: POLICY_VERSION, allowed_actions: body.allowed_actions ?? [], expires_at: `${body.expires_at}T00:00:00.000Z` });
      const out = await ctx.tx(async (q) => {
        const id = newBundleId();
        const code = await nextCode(q, ctx.tenant.id, "BUNDLE");
        const at = ctx.nowIso();
        await q.query("INSERT INTO knowledge_bundles (id, tenant_id, code, agent_id, purpose, current_version_no, state, owner_member_id, created_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,1,'draft',$6,$7,$8,$8,1)", [id, ctx.tenant.id, code, agent.id, body.purpose, owner, ctx.member.id, at]);
        await writeBundleVersion(q, ctx, id, 1, manifest, hash, "draft");
        await ctx.audit(q, { action: "bundle.created", object_type: "bundle", object_id: id, summary: `${code} nháp · ${sources.map((s) => s.label).join(" + ")}`, after: { manifest_hash: hash } });
        await ctx.outbox(q, { aggregate_type: "bundle", aggregate_id: id, type: "BundleDrafted", payload: { bundle_id: id, version_no: 1, manifest_hash: hash } });
        return { id, code };
      });
      ctx.emit({ to: "tenant", type: "bundle.updated", data: { id: out.id } });
      return { status: 201, body: { data: { ...out, version_no: 1, manifest_hash: hash, state: "draft" }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Phiên bản manifest nháp mới từ bản hiện hành của các nguồn (vd. sau đề xuất cập nhật). */
  app.post("/api/v1/bundles/:id/versions", async (req, reply) =>
    withIdempotency(req, reply, "POST /bundles/:id/versions", async () => {
      const ctx = req.ctx;
      ctx.require("bundle.manage");
      const b = await loadBundle(ctx, (req.params as { id: string }).id);
      const body = z.strictObject({ source_document_ids: z.array(z.string().max(80)).min(1).max(20).optional(), purpose: z.string().trim().min(5).max(300).optional(), expires_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      if (b.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Gói đã thay đổi (phiên bản ${b.version})`, { currentVersion: b.version });
      if (b.state === "retired") throw new DomainError("CONFLICT", "Gói đã ngừng dùng");
      const latest = (await ctx.q<VersionRow>(`SELECT ${VERSION_COLS} FROM bundle_versions WHERE bundle_id = $1 ORDER BY version_no DESC LIMIT 1`, [b.id]))[0];
      const docIds = body.source_document_ids ?? latest.sources.map((s) => s.document_id);
      const sources = await validateSources(ctx, docIds, b.agent_id);
      const expires = body.expires_at ? `${body.expires_at}T00:00:00.000Z` : new Date(latest.expires_at).toISOString();
      const { manifest, hash } = buildManifest({ purpose: body.purpose ?? latest.manifest.purpose, agent_id: b.agent_id, sources, scope: latest.scope, policy_version: POLICY_VERSION, allowed_actions: latest.allowed_actions, expires_at: expires });
      const vno = latest.version_no + 1;
      await ctx.tx(async (q) => {
        await writeBundleVersion(q, ctx, b.id, vno, manifest, hash, "draft");
        await q.query("UPDATE knowledge_bundles SET updated_at = $2, version = version + 1 WHERE id = $1", [b.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "bundle.version_drafted", object_type: "bundle", object_id: b.id, summary: `${b.code} v${vno} nháp · ${sources.map((s) => s.label).join(" + ")}`, after: { manifest_hash: hash } });
      });
      ctx.emit({ to: "tenant", type: "bundle.updated", data: { id: b.id } });
      return { status: 201, body: { data: { id: b.id, version_no: vno, manifest_hash: hash, state: "draft" }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Gửi duyệt một phiên bản manifest (draft hoặc đề xuất cập nhật). */
  app.post("/api/v1/bundles/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /bundles/:id/submit", async () => {
      const ctx = req.ctx;
      ctx.require("bundle.manage");
      const b = await loadBundle(ctx, (req.params as { id: string }).id);
      const body = z.strictObject({ version_no: z.number().int().min(1), expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      if (b.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Gói đã thay đổi (phiên bản ${b.version})`, { currentVersion: b.version });
      const v = (await ctx.q<VersionRow>(`SELECT ${VERSION_COLS} FROM bundle_versions WHERE bundle_id = $1 AND version_no = $2`, [b.id, body.version_no]))[0];
      if (!v) throw new DomainError("NOT_FOUND", "Không có phiên bản manifest này");
      if (!["draft", "proposed_update"].includes(v.state)) throw new DomainError("CONFLICT", `Phiên bản đang ở trạng thái "${BUNDLE_STATE[v.state]?.label ?? v.state}", không gửi duyệt được`);
      const ap = await agentPrincipal(ctx, b.agent_id);
      const st = await sourceStatuses(ctx, v.sources, ap);
      const bad = st.filter((s) => s.status !== "ok");
      if (bad.length) throw new DomainError("GATE_FAILED", "Nguồn trong manifest chưa hợp lệ; tạo phiên bản nháp mới từ bản hiện hành", { context: { missing: bad.map((s) => ({ key: s.code ?? "an", label: `${s.code ?? "Nguồn ngoài phạm vi"}: ${s.status_label}` })) } });
      const reviewers = await bundleReviewers(ctx, b.owner_member_id);
      const out = await ctx.tx(async (q) => {
        if (b.state === "draft") assertTransition("bundle", "draft", "review");
        await q.query("UPDATE bundle_versions SET state = 'review' WHERE id = $1", [v.id]);
        const u = await q.query("UPDATE knowledge_bundles SET state = CASE WHEN state = 'draft' THEN 'review' ELSE state END, updated_at = $2, version = version + 1 WHERE id = $1 AND version = $3 RETURNING version", [b.id, ctx.nowIso(), body.expected_version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Gói đã thay đổi", { currentVersion: b.version + 1 });
        const apr = await createApproval(q, ctx, { object_type: "bundle", object_id: v.id, content_hash: v.manifest_hash, title: `${b.code} v${v.version_no} · ${v.manifest.purpose}`, summary: `${v.sources.map((s) => s.label).join(" + ")} · chỉ đọc · hạn ${new Date(v.expires_at).toISOString().slice(0, 10)}`, reviewers, author_member_id: ctx.member.id, policy: null, due_at: new Date(ctx.now().getTime() + 3 * 86_400_000).toISOString() });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: reviewers, category: "approval", kind: "bundle.review_requested", title: `${b.code} v${v.version_no} chờ bạn duyệt manifest`, link: `/bundles?open=${b.id}`, object_type: "approval", object_id: apr.id, actor_member_id: ctx.member.id, at: ctx.nowIso() });
        await ctx.audit(q, { action: "bundle.submitted", object_type: "bundle", object_id: b.id, summary: `${b.code} v${v.version_no} gửi duyệt (${apr.code})`, after: { manifest_hash: v.manifest_hash } });
        await ctx.outbox(q, { aggregate_type: "bundle", aggregate_id: b.id, aggregate_version: b.version + 1, type: "BundleSubmitted", payload: { bundle_id: b.id, version_no: v.version_no, approval_id: apr.id } });
        return apr;
      });
      ctx.emit({ to: reviewers, type: "approval.updated", data: { id: out.id } });
      ctx.emit({ to: "tenant", type: "bundle.updated", data: { id: b.id } });
      return { status: 202, body: { data: { approval_id: out.id, approval_code: out.code, reviewers, version_no: v.version_no, manifest_hash: v.manifest_hash }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Quyết định duyệt manifest ngay tại M28 (dùng chung lib decideApproval: tách tác giả, hash đang xem, người duyệt trong danh sách). */
  app.post("/api/v1/bundles/:id/decide", async (req, reply) =>
    withIdempotency(req, reply, "POST /bundles/:id/decide", async () => {
      const ctx = req.ctx;
      const b = await loadBundle(ctx, (req.params as { id: string }).id);
      const body = z.strictObject({ approval_id: z.string().min(1).max(80), decision: z.enum(["approve", "reject", "request_changes"]), version_hash: z.string().min(10).max(120), reason: z.string().trim().min(5, "Cần ghi lý do tối thiểu 5 ký tự").max(2000) }).parse(req.body ?? {});
      const a = (await ctx.q<{ id: string; object_type: string; object_id: string }>("SELECT id, object_type, object_id FROM approvals WHERE id = $1 OR code = $1", [body.approval_id]))[0];
      if (!a || a.object_type !== "bundle" || !a.object_id.startsWith(`${b.id}_v`)) throw new DomainError("NOT_FOUND", "Không có lượt duyệt này cho gói");
      const r = await decideApproval(ctx, a.id, { decision: body.decision, version_hash: body.version_hash, reason: body.reason });
      ctx.emit({ to: "tenant", type: "bundle.updated", data: { id: b.id } });
      return { status: 200, body: { data: { approval_id: a.id, state: r.state }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Kích hoạt (api_contract ActivateBundleRequest): duyệt đúng hash + eval run đạt ngưỡng chốt trước + nguồn hợp lệ + xác thực lại. */
  app.post("/api/v1/bundles/:id/activate", async (req, reply) =>
    withIdempotency(req, reply, "POST /bundles/:id/activate", async () => {
      const ctx = req.ctx;
      ctx.require("bundle.activate");
      const b = await loadBundle(ctx, (req.params as { id: string }).id);
      const body = z.strictObject({ version: z.string().min(1).max(80), eval_run: z.string().min(1).max(80), approval_id: z.string().min(1).max(80), expected_version: z.number().int().min(1).optional() }).parse(req.body ?? {});
      ctx.requireStepUp();
      const vno = Number(String(body.version).replace(/^.*_v|^v/i, ""));
      const v = (await ctx.q<VersionRow>(`SELECT ${VERSION_COLS} FROM bundle_versions WHERE bundle_id = $1 AND version_no = $2`, [b.id, vno]))[0];
      if (!v) throw new DomainError("NOT_FOUND", "Không có phiên bản manifest này");
      if (body.expected_version !== undefined && b.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Gói đã thay đổi (phiên bản ${b.version})`, { currentVersion: b.version });
      const missing: { key: string; label: string }[] = [];
      if (!["review", "suspended"].includes(v.state)) missing.push({ key: "state", label: `Phiên bản đang "${BUNDLE_STATE[v.state]?.label ?? v.state}", cần gửi duyệt trước` });
      const apr = (await ctx.q<{ id: string; object_id: string; state: string; content_hash: string }>("SELECT id, object_id, state, content_hash FROM approvals WHERE (id = $1 OR code = $1) AND object_type = 'bundle'", [body.approval_id]))[0];
      if (!apr || apr.object_id !== v.id) missing.push({ key: "approval", label: "Lượt duyệt không thuộc phiên bản manifest này" });
      else if (apr.state !== "approved") missing.push({ key: "approval", label: "Lượt duyệt chưa được chấp thuận" });
      else if (apr.content_hash !== v.manifest_hash) missing.push({ key: "approval", label: "Lượt duyệt gắn manifest_hash khác" });
      const run = (await ctx.q<{ id: string; state: string; bundle_version: string | null; totals: any; started_at: Date }>("SELECT id, state, bundle_version, totals, started_at FROM eval_runs WHERE id = $1 OR code = $1", [body.eval_run]))[0];
      if (!run || run.bundle_version !== v.id) missing.push({ key: "eval", label: "Lần kiểm thử không chạy cho phiên bản manifest này" });
      else if (run.state !== "completed") missing.push({ key: "eval", label: "Lần kiểm thử chưa hoàn tất" });
      else if (!run.totals?.gate_passed) missing.push({ key: "eval", label: "Lần kiểm thử chưa đạt ngưỡng chốt trước (rò rỉ, phiên bản dẫn, từ chối khi thiếu căn cứ)" });
      else if (new Date(run.started_at).getTime() < new Date(v.created_at).getTime()) missing.push({ key: "eval", label: "Lần kiểm thử cũ hơn manifest" });
      const st = await sourceStatuses(ctx, v.sources, await agentPrincipal(ctx, b.agent_id));
      for (const s of st.filter((x) => x.status !== "ok")) missing.push({ key: `source:${s.code ?? "an"}`, label: `${s.code ?? "Nguồn ngoài phạm vi"}: ${s.status_label}` });
      if (v.allowed_actions.some((a) => (AI_FORBIDDEN_ACTIONS as readonly string[]).includes(a))) missing.push({ key: "actions", label: "Manifest cấp hành động bên ngoài bị cấm" });
      if (new Date(v.expires_at).getTime() <= ctx.now().getTime()) missing.push({ key: "expiry", label: "Manifest đã hết hạn" });
      if (missing.length) throw new DomainError("GATE_FAILED", "Chưa đủ điều kiện kích hoạt gói", { context: { missing } });
      await ctx.tx(async (q) => {
        const cur = (await q.query<{ state: string; version: number }>("SELECT state, version FROM knowledge_bundles WHERE id = $1 FOR UPDATE", [b.id])).rows[0];
        if (cur.version !== b.version) throw new DomainError("VERSION_CONFLICT", "Gói đã thay đổi trong lúc kích hoạt", { currentVersion: cur.version });
        if (cur.state !== "active") assertTransition("bundle", cur.state, "active");
        await q.query("UPDATE bundle_versions SET state = 'retired' WHERE bundle_id = $1 AND state = 'active' AND id <> $2", [b.id, v.id]);
        await q.query("UPDATE bundle_versions SET state = 'active', eval_run_id = $2, approval_id = $3, activated_by = $4, activated_at = $5 WHERE id = $1", [v.id, run!.id, apr!.id, ctx.member.id, ctx.nowIso()]);
        await q.query("UPDATE knowledge_bundles SET state = 'active', current_version_no = $2, suspended_reason = NULL, updated_at = $3, version = version + 1 WHERE id = $1", [b.id, v.version_no, ctx.nowIso()]);
        await ctx.audit(q, { action: "bundle.activated", object_type: "bundle", object_id: b.id, summary: `${b.code} v${v.version_no} kích hoạt · eval ${run!.id} · duyệt ${apr!.id}`, before: { state: cur.state }, after: { state: "active", manifest_hash: v.manifest_hash } });
        await ctx.outbox(q, { aggregate_type: "bundle", aggregate_id: b.id, aggregate_version: b.version + 1, type: "BundleActivated", payload: { bundle_id: b.id, version_no: v.version_no, manifest_hash: v.manifest_hash } });
      });
      ctx.emit({ to: "tenant", type: "bundle.updated", data: { id: b.id } });
      return { status: 200, body: { data: { id: b.id, code: b.code, state: "active", version_no: v.version_no }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/bundles/:id/suspend", async (req, reply) =>
    withIdempotency(req, reply, "POST /bundles/:id/suspend", async () => {
      const ctx = req.ctx;
      ctx.requireAny("bundle.manage", "bundle.activate");
      const b = await loadBundle(ctx, (req.params as { id: string }).id);
      const body = z.strictObject({ reason: z.string().trim().min(5, "Cần ghi lý do tối thiểu 5 ký tự").max(2000), expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      if (b.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Gói đã thay đổi (phiên bản ${b.version})`, { currentVersion: b.version });
      assertTransition("bundle", b.state, "suspended");
      await ctx.tx(async (q) => {
        await q.query("UPDATE bundle_versions SET state = 'suspended' WHERE bundle_id = $1 AND version_no = $2 AND state = 'active'", [b.id, b.current_version_no]);
        await q.query("UPDATE knowledge_bundles SET state = 'suspended', suspended_reason = $2, updated_at = $3, version = version + 1 WHERE id = $1", [b.id, body.reason, ctx.nowIso()]);
        await ctx.audit(q, { action: "bundle.suspended", object_type: "bundle", object_id: b.id, summary: `${b.code} tạm chặn thủ công`, reason: body.reason });
        await ctx.outbox(q, { aggregate_type: "bundle", aggregate_id: b.id, aggregate_version: b.version + 1, type: "BundleSuspended", payload: { bundle_id: b.id, version_no: b.current_version_no, reason: "manual" } });
      });
      ctx.emit({ to: "tenant", type: "bundle.updated", data: { id: b.id } });
      return { status: 200, body: { data: { id: b.id, state: "suspended", version: b.version + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );
}
