/**
 * Action gateway (docs/01_product.md mục 13): mọi thay đổi remote đi qua changeset → preflight → policy →
 * approval gắn payload_hash → command có idempotency key → worker. Server tính lại hash và risk; không tin client.
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { changesetHash, commandKey, computeRisk, evaluateApprovals, evaluatePolicy, newId, requirementFor, type ApprovalRecord, type AutomationPolicy, type RiskLevel } from "@taki/domain";
import type { CmsAdapter, RemotePost } from "@taki/connectors";
import { enqueueJob, writeAudit, writeOutbox } from "./common";

export interface Actor { id: string; name: string; roles: string[]; type: "user" | "agent" }
export interface GatewayCtx { tenant_id: string; project_id: string; trace_id: string; now: string; two_person_rule: boolean }

export interface ChangesetRow {
  id: string; tenant_id: string; project_id: string; site_id: string; operation: string; title: string;
  target_ids: string[]; scope_urls: string[]; content_id: string | null; content_revision_id: string | null; base_remote_hash: string | null;
  before_snapshot: unknown; after_payload: Record<string, unknown>; payload_hash: string; risk: RiskLevel; policy_id: string | null; policy_version: number | null;
  preflight: { ran_at: string; checks: PreflightCheck[] } | null; status: string; mode: string; created_by: string; created_by_type: string; version: number; expires_at: string | null; created_at: string;
}

export interface PreflightCheck { key: string; label: string; status: "pass" | "warn" | "block"; detail?: string }

const HIGH_RISK_OPS = new Set(["redirect.patch", "canonical.patch", "robots.patch", "domain.move"]);

export function recomputeHash(c: Pick<ChangesetRow, "site_id" | "operation" | "target_ids" | "content_revision_id" | "base_remote_hash" | "after_payload" | "scope_urls" | "policy_id" | "policy_version">): string {
  return changesetHash({ site_id: c.site_id, operation: c.operation, target_ids: c.target_ids, content_revision_id: c.content_revision_id ?? null, base_remote_hash: c.base_remote_hash ?? null, after_payload: c.after_payload, scope_urls: c.scope_urls, policy_version_id: `${c.policy_id}@${c.policy_version}` });
}

export async function activePolicy(q: Queryable, siteId: string): Promise<AutomationPolicy | null> {
  const r = await q.query<AutomationPolicy & { id: string }>("SELECT id, version, autonomy_level, allow_operations, allowed_paths, blocked_paths, max_changed_urls_per_day, required_approver_roles, two_person_rule, state FROM automation_policies WHERE site_id = $1 AND state = 'active' ORDER BY version DESC LIMIT 1", [siteId]);
  return r.rows[0] ?? null;
}

export async function isFrozenScope(q: Queryable, projectId: string, siteId: string): Promise<string | null> {
  const r = await q.query<{ reason: string }>("SELECT reason FROM automation_freezes WHERE active AND (scope_type = 'tenant' OR (scope_type = 'project' AND scope_id = $1) OR (scope_type = 'site' AND scope_id = $2)) LIMIT 1", [projectId, siteId]);
  return r.rows[0]?.reason ?? null;
}

export async function changedToday(q: Queryable, siteId: string, now: string): Promise<number> {
  const since = new Date(Date.parse(now) - 86_400_000).toISOString();
  const r = await q.query<{ n: number }>("SELECT coalesce(sum(jsonb_array_length(c.scope_urls)), 0)::int AS n FROM action_commands a JOIN changesets c ON c.id = a.changeset_id WHERE a.site_id = $1 AND a.state IN ('succeeded','executing','queued','unknown','reconciling') AND a.created_at > $2", [siteId, since]);
  return r.rows[0]?.n ?? 0;
}

function pathsOf(urls: string[]): string[] {
  return urls.map((u) => {
    try {
      return new URL(u).pathname;
    } catch {
      return u;
    }
  });
}

/** Tạo changeset: risk và hash do server tính. */
export async function createChangeset(q: Queryable, g: GatewayCtx, actor: Actor, input: { site_id: string; operation: string; title: string; target_ids: string[]; scope_urls: string[]; content_id?: string | null; content_revision_id?: string | null; base_remote_hash?: string | null; before_snapshot?: unknown; after_payload: Record<string, unknown>; mode?: "preview" | "execute" | "canary"; sitewide?: boolean; template_wide?: boolean }): Promise<ChangesetRow> {
  const policy = await activePolicy(q, input.site_id);
  const risk = computeRisk(input.operation, { url_count: Math.max(1, input.scope_urls.length), sitewide: input.sitewide, template_wide: input.template_wide });
  const row = {
    id: newId("cs"), tenant_id: g.tenant_id, project_id: g.project_id, site_id: input.site_id, operation: input.operation, title: input.title,
    target_ids: input.target_ids, scope_urls: input.scope_urls, content_id: input.content_id ?? null, content_revision_id: input.content_revision_id ?? null,
    base_remote_hash: input.base_remote_hash ?? null, before_snapshot: input.before_snapshot ?? null, after_payload: input.after_payload,
    policy_id: policy?.id ?? null, policy_version: policy?.version ?? null, risk, mode: input.mode ?? "execute"
  };
  const payload_hash = recomputeHash(row);
  await q.query(
    `INSERT INTO changesets (id, tenant_id, project_id, site_id, operation, title, target_ids, scope_urls, content_id, content_revision_id, base_remote_hash, before_snapshot, after_payload, payload_hash, risk, policy_id, policy_version, status, mode, expires_at, created_by, created_by_type, version, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'draft',$18,$19,$20,$21,1,$22,$22)`,
    [row.id, row.tenant_id, row.project_id, row.site_id, row.operation, row.title, JSON.stringify(row.target_ids), JSON.stringify(row.scope_urls), row.content_id, row.content_revision_id, row.base_remote_hash, JSON.stringify(row.before_snapshot), JSON.stringify(row.after_payload), payload_hash, risk, row.policy_id, row.policy_version, row.mode, new Date(Date.parse(g.now) + 3 * 86_400_000).toISOString(), actor.id, actor.type, g.now]
  );
  await writeAudit(q, { tenant_id: g.tenant_id, project_id: g.project_id, actor_id: actor.id, actor_name: actor.name, actor_type: actor.type, action: "changeset.create", object_type: "changeset", object_id: row.id, summary: `Tạo changeset ${input.operation} (${risk})`, after: { payload_hash, scope_urls: input.scope_urls }, trace_id: g.trace_id, at: g.now });
  await writeOutbox(q, { tenant_id: g.tenant_id, project_id: g.project_id, aggregate_type: "changeset", aggregate_id: row.id, type: "ChangesetCreated", payload: { risk, operation: input.operation }, correlation_id: g.trace_id, at: g.now });
  return (await loadChangeset(q, row.id))!;
}

export async function loadChangeset(q: Queryable, id: string): Promise<ChangesetRow | null> {
  const r = await q.query<ChangesetRow>("SELECT * FROM changesets WHERE id = $1", [id]);
  const c = r.rows[0];
  if (!c) return null;
  return { ...c, created_at: new Date(c.created_at as unknown as string).toISOString(), expires_at: c.expires_at ? new Date(c.expires_at as unknown as string).toISOString() : null };
}

/** Preflight (mục 13): capability, slug, nội dung, claim, media, remote revision, policy, freeze, lịch. */
/** Dữ kiện remote đọc TRƯỚC khi mở transaction (không giữ transaction DB khi gọi hệ thống ngoài). */
export interface RemoteFacts { available: boolean; slugOwner: RemotePost | null; current: RemotePost | null; readable: boolean }

export async function collectRemoteFacts(cms: CmsAdapter | null, c: Pick<ChangesetRow, "operation" | "after_payload">, remoteId: string | null): Promise<RemoteFacts> {
  if (!cms) return { available: false, slugOwner: null, current: null, readable: false };
  try {
    const slug = String((c.after_payload as { slug?: string }).slug ?? "");
    const slugOwner = c.operation === "content.create" && slug ? await cms.findBySlug(slug) : null;
    const current = remoteId ? await cms.read(remoteId) : null;
    return { available: true, slugOwner, current, readable: remoteId ? current !== null : true };
  } catch {
    return { available: true, slugOwner: null, current: null, readable: false };
  }
}

export async function runPreflight(q: Queryable, g: GatewayCtx, actor: Actor, changesetId: string, remote: RemoteFacts): Promise<{ changeset: ChangesetRow; checks: PreflightCheck[]; blocked: boolean }> {
  const c = await loadChangeset(q, changesetId);
  if (!c) throw new DomainError("NOT_FOUND");
  if (["queued", "executing", "succeeded", "unknown", "reconciling", "cancelled"].includes(c.status)) throw new DomainError("CONFLICT", `Changeset đang ở trạng thái ${c.status}, không chạy lại preflight`);
  const checks: PreflightCheck[] = [];
  const add = (key: string, label: string, status: PreflightCheck["status"], detail?: string) => checks.push({ key, label, status, detail });

  // Capability của CMS theo kết nối thực tế
  const isContent = c.operation.startsWith("content.");
  if (isContent || c.operation === "links.patch" || c.operation === "schema.patch") {
    const conn = (await q.query<{ id: string; status: string }>("SELECT id, status FROM connections WHERE site_id = $1 AND provider IN ('wordpress','shopify','webflow') ORDER BY created_at LIMIT 1", [c.site_id])).rows[0];
    if (!conn || conn.status !== "connected" || !remote.available) add("permission", "Quyền xuất bản (capability)", "block", conn ? `Kết nối CMS đang ${conn.status}` : "Website chưa kết nối CMS");
    else {
      const capName = c.operation === "content.schedule" ? "posts.schedule" : "posts.publish";
      const cap = (await q.query<{ status: string }>("SELECT status FROM capability_checks WHERE connection_id = $1 AND capability = $2", [conn.id, capName])).rows[0];
      if (!cap || cap.status !== "supported") add("permission", "Quyền xuất bản (capability)", "block", `${capName} = ${cap?.status ?? "unknown"}: unknown không được coi là supported`);
      else add("permission", "Quyền xuất bản (capability)", "pass", `${capName} = supported`);
      const seo = (await q.query<{ status: string }>("SELECT status FROM capability_checks WHERE connection_id = $1 AND capability = 'seo_plugin_fields.write'", [conn.id])).rows[0];
      add("seo_fields", "Trường SEO được hỗ trợ", seo?.status === "supported" ? "pass" : "warn", seo?.status === "supported" ? undefined : "seo_plugin_fields.write chưa xác minh: meta description không ghi qua API");
    }
  }

  if (isContent && c.content_id) {
    const item = (await q.query<{ state: string; slug: string; author_display: string | null; approved_revision_id: string | null; current_revision_id: string | null; cms_resource_id: string | null }>("SELECT state, slug, author_display, approved_revision_id, current_revision_id, cms_resource_id FROM content_items WHERE id = $1", [c.content_id])).rows[0];
    if (!item) add("title_body_media", "Nội dung tồn tại", "block", "Không tìm thấy nội dung");
    else {
      const rev = (await q.query<{ body_hash: string; title: string }>("SELECT body_hash, title FROM content_revisions WHERE id = $1", [c.content_revision_id])).rows[0];
      if (!rev) add("title_body_media", "Tiêu đề, thân bài", "block", "Không có revision");
      else if (rev.body_hash !== (c.after_payload as { body_hash?: string }).body_hash) add("title_body_media", "Tiêu đề, thân bài", "block", "Hash thân bài trong payload khác revision");
      else add("title_body_media", "Tiêu đề, thân bài, media", "pass");
      const approvedRev = item.approved_revision_id;
      const contentApproval = (await q.query<{ n: number }>("SELECT count(*)::int AS n FROM content_approvals WHERE content_id = $1 AND revision_id = $2 AND state = 'approved' AND stage = 'final'", [c.content_id, c.content_revision_id])).rows[0]?.n ?? 0;
      // Khôi phục: revision đích từng qua duyệt cuối vẫn hợp lệ (vẫn chạy mọi kiểm tra khác, kể cả remote revision)
      const restoreOk = Boolean((c as ChangesetRow & { restore_of?: string | null }).restore_of) && contentApproval > 0;
      if ((approvedRev !== c.content_revision_id && !restoreOk) || contentApproval === 0) add("content_approved", "Revision đã qua duyệt nội dung", "block", "Revision trong changeset chưa được duyệt nội dung (không xuất bản bản chưa duyệt)");
      else add("content_approved", "Revision đã qua duyệt nội dung", "pass");
      add("author", "Tác giả thật", item.author_display ? "pass" : "block", item.author_display ? item.author_display : "Thiếu tác giả thật");
      const badClaims = (await q.query<{ id: string; status: string; importance: string }>("SELECT c.id, c.status, c.importance FROM content_claim_links l JOIN claims c ON c.id = l.claim_id WHERE l.content_id = $1 AND c.status <> 'verified'", [c.content_id])).rows;
      const hard = badClaims.filter((x) => x.importance === "high" || x.status === "revoked");
      add("claims", "Claim có bằng chứng hiệu lực", hard.length ? "block" : badClaims.length ? "warn" : "pass", badClaims.length ? badClaims.map((x) => `${x.id} (${x.status})`).join(", ") : undefined);
      const badAssets = (await q.query<{ id: string; rights_status: string }>("SELECT a.id, a.rights_status FROM asset_usages u JOIN assets a ON a.id = u.asset_id WHERE u.content_id = $1 AND (a.rights_status <> 'cleared' OR a.scan_status <> 'clean')", [c.content_id])).rows;
      add("media_rights", "Quyền media", badAssets.length ? "block" : "pass", badAssets.length ? badAssets.map((a) => `${a.id} (${a.rights_status})`).join(", ") : undefined);
      // Slug collision và remote revision
      if (remote.available) {
        if (c.operation === "content.create") {
          const ex = remote.slugOwner;
          const marker = `taki:${c.tenant_id}:${c.id}`;
          add("slug_collision", "Slug không trùng trên CMS", ex && ex.marker !== marker ? "block" : "pass", ex && ex.marker !== marker ? `Đã có bài remote ${ex.remote_id} cùng slug` : undefined);
        } else if (c.operation === "content.update" && item.cms_resource_id) {
          const res = (await q.query<{ remote_id: string; remote_revision: number; current_hash: string }>("SELECT remote_id, remote_revision, current_hash FROM cms_resources WHERE id = $1", [item.cms_resource_id])).rows[0];
          const cur = res ? remote.current : null;
          if (!cur || !remote.readable) add("remote_revision", "Bản remote chưa bị sửa ngoài hệ thống", "block", "Không đọc được bản remote");
          else if (cur.remote_revision !== res!.remote_revision || cur.body_hash !== c.base_remote_hash) add("remote_revision", "Bản remote chưa bị sửa ngoài hệ thống", "block", `REMOTE_VERSION_CHANGED: remote revision ${cur.remote_revision} (${cur.modified_by}), hệ thống ghi nhận ${res!.remote_revision}. Cần đọc lại, gộp và duyệt lại.`);
          else add("remote_revision", "Bản remote chưa bị sửa ngoài hệ thống", "pass");
        }
      }
    }
  }

  // Policy + freeze + hạn mức
  const policy = await activePolicy(q, c.site_id);
  const frozen = await isFrozenScope(q, c.project_id, c.site_id);
  const decision = evaluatePolicy(policy, { operation: c.operation, paths: pathsOf(c.scope_urls), changed_today: await changedToday(q, c.site_id, g.now), frozen: Boolean(frozen) });
  for (const b of decision.blockers) add("policy", "Chính sách tự động", "block", b);
  if (!decision.blockers.length) add("policy", "Chính sách tự động", "pass", `Risk ${decision.risk}; ${decision.requires_approval ? "cần duyệt" : "không cần duyệt"}`);
  if (c.risk !== decision.risk && policy) add("risk", "Risk do server tính", "warn", `Risk tính lại: ${decision.risk}`);
  if (HIGH_RISK_OPS.has(c.operation)) add("high_risk", "Thay đổi rủi ro cao", "warn", "Robots/canonical/redirect/domain cần người duyệt cấp cao khác người tạo");

  const blocked = checks.some((x) => x.status === "block");
  const nextStatus = blocked ? "preflight_failed" : "awaiting_approval";
  await q.query("UPDATE changesets SET preflight = $2, status = $3, risk = $4, updated_at = $5, version = version + 1 WHERE id = $1", [c.id, JSON.stringify({ ran_at: g.now, checks }), nextStatus, decision.risk, g.now]);
  await writeAudit(q, { tenant_id: g.tenant_id, project_id: g.project_id, actor_id: actor.id, actor_name: actor.name, actor_type: actor.type, action: "changeset.preflight", object_type: "changeset", object_id: c.id, summary: blocked ? `Preflight có ${checks.filter((x) => x.status === "block").length} lỗi chặn` : "Preflight đạt", trace_id: g.trace_id, at: g.now });
  return { changeset: (await loadChangeset(q, c.id))!, checks, blocked };
}

export async function loadApprovals(q: Queryable, changesetId: string): Promise<ApprovalRecord[]> {
  const r = await q.query<ApprovalRecord & { expires_at: Date }>("SELECT id, tenant_id, changeset_id, payload_hash, reviewer_user_id AS reviewer_id, reviewer_roles, decision, state, expires_at FROM changeset_approvals WHERE changeset_id = $1 ORDER BY created_at", [changesetId]);
  return r.rows.map((a) => ({ ...a, expires_at: new Date(a.expires_at).toISOString() }));
}

/** Duyệt/từ chối bản hash hiện tại. expected_payload_hash phải khớp hash server tính lại (T053-T056). */
export async function decideChangeset(q: Queryable, g: GatewayCtx, actor: Actor, input: { changeset_id: string; decision: "approve" | "reject"; expected_payload_hash: string; expected_version: number; comment?: string }) {
  const c = await loadChangeset(q, input.changeset_id);
  if (!c) throw new DomainError("NOT_FOUND");
  if (c.version !== input.expected_version) throw new DomainError("VERSION_CONFLICT", "Changeset đã thay đổi sau khi bạn mở", { context: { current_version: c.version } });
  const current = recomputeHash(c);
  if (current !== c.payload_hash) throw new DomainError("APPROVAL_INVALID", "Hash lưu trữ không khớp nội dung: changeset bị sửa ngoài luồng, cần tạo lại");
  if (input.expected_payload_hash !== current) throw new DomainError("APPROVAL_INVALID", "Bạn đang duyệt một phiên bản khác bản hiện tại", { context: { current_hash: current } });
  if (!["awaiting_approval", "approved"].includes(c.status)) throw new DomainError("CONFLICT", `Changeset đang ${c.status}: chỉ duyệt được khi đã qua preflight`);
  const req = requirementFor(c.risk, { twoPersonForCritical: g.two_person_rule });
  if (input.decision === "approve") {
    if (req.forbidSelf && actor.id === c.created_by) throw new DomainError("SELF_APPROVAL_FORBIDDEN");
    if (!actor.roles.some((r) => req.roles.includes(r))) throw new DomainError("FORBIDDEN_SCOPE", `Risk ${c.risk} cần vai trò ${req.roles.join(" hoặc ")}`);
    if (c.preflight?.checks.some((x) => x.status === "block")) throw new DomainError("HARD_BLOCKER", "Preflight còn lỗi chặn");
  }
  const id = newId("apr");
  await q.query("INSERT INTO changeset_approvals (id, tenant_id, changeset_id, payload_hash, reviewer_user_id, reviewer_roles, decision, comment, state, expires_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [id, g.tenant_id, c.id, current, actor.id, actor.roles, input.decision, input.comment ?? null, input.decision === "approve" ? "approved" : "rejected", new Date(Date.parse(g.now) + 2 * 86_400_000).toISOString(), g.now]);
  const approvals = await loadApprovals(q, c.id);
  const ev = evaluateApprovals({ tenant_id: g.tenant_id, changeset_id: c.id, current_hash: current, creator_id: c.created_by, now: g.now, requirement: req, approvals });
  const status = input.decision === "reject" ? "cancelled" : ev.ok ? "approved" : "awaiting_approval";
  await q.query("UPDATE changesets SET status = $2, updated_at = $3, version = version + 1 WHERE id = $1", [c.id, status, g.now]);
  await writeAudit(q, { tenant_id: g.tenant_id, project_id: g.project_id, actor_id: actor.id, actor_name: actor.name, actor_type: actor.type, action: input.decision === "approve" ? "changeset.approve" : "changeset.reject", object_type: "changeset", object_id: c.id, summary: `${input.decision === "approve" ? "Duyệt" : "Từ chối"} bản ${current.slice(0, 19)}…${ev.ok ? " (đủ người duyệt)" : ""}`, after: { payload_hash: current, comment: input.comment ?? null }, trace_id: g.trace_id, at: g.now });
  if (status === "approved") await writeOutbox(q, { tenant_id: g.tenant_id, project_id: g.project_id, aggregate_type: "changeset", aggregate_id: c.id, type: "ChangesetApproved", payload: { payload_hash: current }, correlation_id: g.trace_id, at: g.now });
  return { approval_id: id, status, evaluation: ev, requirement: req };
}

/** Sửa nội dung/target làm mọi approval cũ mất hiệu lực. */
export async function invalidateApprovals(q: Queryable, changesetId: string, now: string): Promise<number> {
  const r = await q.query("UPDATE changeset_approvals SET state = 'invalidated' WHERE changeset_id = $1 AND state IN ('approved','pending') RETURNING id", [changesetId]);
  await q.query("UPDATE changesets SET status = CASE WHEN status IN ('approved','awaiting_approval','ready') THEN 'draft' ELSE status END, updated_at = $2, version = version + 1 WHERE id = $1", [changesetId, now]);
  return r.rows.length;
}

/**
 * Yêu cầu thực thi: kiểm tra lại hash, approval, policy, freeze; tạo command với idempotency key cố định
 * (bấm hai lần không tạo hai lệnh). Trả 202 kèm job.
 */
export async function requestExecute(q: Queryable, g: GatewayCtx, actor: Actor, changesetId: string): Promise<{ command_id: string; job_id: string; created: boolean; state: string }> {
  const c = await loadChangeset(q, changesetId);
  if (!c) throw new DomainError("NOT_FOUND");
  const existing = (await q.query<{ id: string; state: string }>("SELECT id, state FROM action_commands WHERE changeset_id = $1 ORDER BY created_at DESC LIMIT 1", [c.id])).rows[0];
  if (existing && ["queued", "executing", "unknown", "reconciling", "succeeded", "manual_review"].includes(existing.state)) {
    const job = (await q.query<{ id: string }>("SELECT id FROM jobs WHERE queue = 'publish' AND payload->>'command_id' = $1 ORDER BY created_at DESC LIMIT 1", [existing.id])).rows[0];
    if (existing.state === "unknown" || existing.state === "reconciling") throw new DomainError("REMOTE_UNKNOWN", "Lệnh trước đang chưa rõ kết quả và đang đối soát: không gửi lại mù", { context: { command_id: existing.id } });
    return { command_id: existing.id, job_id: job?.id ?? "", created: false, state: existing.state };
  }
  const current = recomputeHash(c);
  if (current !== c.payload_hash) throw new DomainError("APPROVAL_INVALID", "Nội dung changeset không khớp hash đã duyệt");
  if (c.status !== "approved") throw new DomainError("APPROVAL_INVALID", `Changeset đang ${c.status}: cần duyệt bản hiện tại trước khi thực thi`);
  const req = requirementFor(c.risk, { twoPersonForCritical: g.two_person_rule });
  const ev = evaluateApprovals({ tenant_id: g.tenant_id, changeset_id: c.id, current_hash: current, creator_id: c.created_by, now: g.now, requirement: req, approvals: await loadApprovals(q, c.id) });
  if (!ev.ok) throw new DomainError("APPROVAL_INVALID", ev.problems.join("; "));
  if (!c.preflight || c.preflight.checks.some((x) => x.status === "block")) throw new DomainError("HARD_BLOCKER", "Preflight chưa đạt");
  if (Date.parse(g.now) - Date.parse(c.preflight.ran_at) > 24 * 3_600_000) throw new DomainError("DATA_STALE", "Preflight đã quá 24 giờ, cần chạy lại");
  const frozen = await isFrozenScope(q, c.project_id, c.site_id);
  if (frozen) throw new DomainError("AUTOMATION_FROZEN", `Đang dừng tự động hoá: ${frozen}`);
  const policy = await activePolicy(q, c.site_id);
  const decision = evaluatePolicy(policy, { operation: c.operation, paths: pathsOf(c.scope_urls), changed_today: await changedToday(q, c.site_id, g.now), frozen: false });
  if (!decision.allowed) throw new DomainError("POLICY_REJECTED", decision.blockers.join("; "));
  const target = c.target_ids[0];
  const key = commandKey({ tenant_id: g.tenant_id, changeset_id: c.id, operation: c.operation, target_id: target, payload_hash: current });
  const cmdId = newId("cmd");
  const ins = await q.query<{ id: string }>(
    `INSERT INTO action_commands (id, tenant_id, changeset_id, site_id, operation, target_id, idempotency_key, payload_hash, state, attempts, max_attempts, fence_token, remote_marker, created_at, updated_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'queued',0,3,0,$9,$10,$10,1) ON CONFLICT (tenant_id, idempotency_key) DO NOTHING RETURNING id`,
    [cmdId, g.tenant_id, c.id, c.site_id, c.operation, target, key, current, `taki:${g.tenant_id}:${c.id}`, g.now]
  );
  const commandId = ins.rows[0]?.id ?? (await q.query<{ id: string }>("SELECT id FROM action_commands WHERE tenant_id = $1 AND idempotency_key = $2", [g.tenant_id, key])).rows[0].id;
  await q.query("UPDATE changesets SET status = 'queued', updated_at = $2, version = version + 1 WHERE id = $1", [c.id, g.now]);
  if (c.content_id) await q.query("UPDATE content_items SET state = CASE WHEN state IN ('approved','scheduled') THEN 'publishing' ELSE state END, updated_at = $2 WHERE id = $1", [c.content_id, g.now]);
  const job = await enqueueJob(q, { tenant_id: g.tenant_id, project_id: g.project_id, queue: "publish", kind: "publish.execute", payload: { command_id: commandId }, dedupe_key: `execute:${commandId}:1`, correlation_id: g.trace_id, run_after: g.now, priority: 2, created_by: actor.id });
  await writeAudit(q, { tenant_id: g.tenant_id, project_id: g.project_id, actor_id: actor.id, actor_name: actor.name, actor_type: actor.type, action: "changeset.execute_requested", object_type: "changeset", object_id: c.id, summary: `Yêu cầu thực thi ${c.operation}; command ${commandId}`, after: { idempotency_key: key }, trace_id: g.trace_id, at: g.now });
  await writeOutbox(q, { tenant_id: g.tenant_id, project_id: g.project_id, aggregate_type: "changeset", aggregate_id: c.id, type: "ChangesetQueued", payload: { command_id: commandId }, correlation_id: g.trace_id, at: g.now });
  return { command_id: commandId, job_id: job.id, created: Boolean(ins.rows[0]), state: "queued" };
}
