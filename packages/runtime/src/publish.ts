/**
 * Worker xuất bản: execute → (accepted | unknown | conflict | rate limited) → reconcile → verify.
 * Timeout sau khi gửi luôn là unknown; đối soát theo marker + hash trước mọi retry; không tạo bài trùng (P11).
 * Accepted chưa phải published_verified: cần đọc lại remote và kiểm tra URL.
 */
import type { Db, Queryable } from "@taki/db";
import { DemoCmsAdapter, RemoteConflictError, RemoteRateLimitError, RemoteRejectedError, RemoteTimeoutError, type CmsAdapter, type DemoCmsStore, type DemoFault, type RemotePost } from "@taki/connectors";
import { assertTransition, COMMAND_TRANSITIONS, decideReconcile, newId, verifyPublished } from "@taki/domain";
import { addSeconds, assertJobScope, backoff, enqueueJob, writeAudit, writeOutbox, type ClaimedJob, type JobOutcome, type RuntimeDeps } from "./common";

export function demoCmsStore(db: Db, now: () => string): DemoCmsStore {
  const map = (r: any): RemotePost => ({ remote_id: r.remote_id, marker: r.marker, slug: r.slug, title: r.title, status: r.status, body_hash: r.body_hash, remote_revision: Number(r.remote_revision), link: r.link, modified_at: new Date(r.modified_at).toISOString(), modified_by: r.modified_by });
  return {
    list: async (siteId) => (await db.system.query("SELECT * FROM demo_remote_posts WHERE site_id = $1 ORDER BY remote_id", [siteId])).rows.map(map),
    get: async (siteId, remoteId) => {
      const r = (await db.system.query("SELECT * FROM demo_remote_posts WHERE site_id = $1 AND remote_id = $2", [siteId, remoteId])).rows[0];
      return r ? map(r) : null;
    },
    insert: async (siteId, p) => {
      await db.system.query("INSERT INTO demo_remote_posts (site_id, remote_id, marker, slug, title, body_hash, status, remote_revision, link, modified_at, modified_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [siteId, p.remote_id, p.marker, p.slug, p.title, p.body_hash, p.status, p.remote_revision, p.link, p.modified_at, p.modified_by]);
    },
    update: async (siteId, p) => {
      await db.system.query("UPDATE demo_remote_posts SET title = $3, slug = $4, body_hash = $5, status = $6, remote_revision = $7, modified_at = $8, modified_by = $9 WHERE site_id = $1 AND remote_id = $2", [siteId, p.remote_id, p.title, p.slug, p.body_hash, p.status, p.remote_revision, p.modified_at, p.modified_by]);
    },
    nextId: async (siteId) => {
      const r = await db.system.query<{ n: number }>("SELECT coalesce(max(remote_id::int), 9100)::int + 1 AS n FROM demo_remote_posts WHERE site_id = $1 AND remote_id ~ '^[0-9]+$'", [siteId]);
      return String(r.rows[0].n);
    },
    takeFault: async (siteId) => {
      const r = await db.system.query<{ fault: DemoFault }>("UPDATE demo_faults SET remaining = remaining - 1 WHERE ctid = (SELECT ctid FROM demo_faults WHERE site_id = $1 AND remaining > 0 LIMIT 1) RETURNING fault", [siteId]);
      return r.rows[0]?.fault ?? null;
    },
    now
  };
}

/** Chọn adapter CMS cho site. Live WordPress chưa có secret resolver được duyệt → null (capability unavailable). */
export async function cmsFor(deps: RuntimeDeps, siteId: string, tenantId: string): Promise<CmsAdapter | null> {
  const site = (await deps.db.tq<{ domain: string; cms_type: string }>(tenantId, "SELECT domain, cms_type FROM sites WHERE id = $1", [siteId]))[0];
  if (!site || site.cms_type === "none") return null;
  if (deps.appMode === "demo") return new DemoCmsAdapter(demoCmsStore(deps.db, () => deps.clock.nowIso()), siteId, site.domain);
  return null;
}

interface CommandRow { id: string; tenant_id: string; changeset_id: string; site_id: string; operation: string; target_id: string; state: string; attempts: number; max_attempts: number; fence_token: number; remote_marker: string; remote_id: string | null; payload_hash: string }

async function transition(q: Queryable, cmd: CommandRow, to: string, patch: Record<string, unknown> = {}, now: string) {
  assertTransition("command", COMMAND_TRANSITIONS, cmd.state, to);
  const sets = Object.keys(patch).map((k, i) => `${k} = $${i + 4}`);
  await q.query(`UPDATE action_commands SET state = $2, updated_at = $3, version = version + 1${sets.length ? `, ${sets.join(", ")}` : ""} WHERE id = $1`, [cmd.id, to, now, ...Object.values(patch).map((v) => (v !== null && typeof v === "object" ? JSON.stringify(v) : v))]);
  cmd.state = to;
}

async function attempt(q: Queryable, tenant: string, cmd: string, kind: string, outcome: string, detail: string, remoteId: string | null, started: string, now: string, trace: Record<string, unknown> = {}) {
  const n = (await q.query<{ n: number }>("SELECT count(*)::int + 1 AS n FROM publish_attempts WHERE command_id = $1", [cmd])).rows[0].n;
  await q.query("INSERT INTO publish_attempts (id, tenant_id, command_id, attempt_no, kind, outcome, remote_id, detail, request_trace, started_at, finished_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [newId("pa"), tenant, cmd, n, kind, outcome, remoteId, detail, JSON.stringify(trace), started, now]);
}

async function upsertAlert(q: Queryable, a: { tenant_id: string; project_id: string; site_id: string; kind: string; severity: string; title: string; detail: string; link: string; now: string; dedupe: string }) {
  await q.query(
    `INSERT INTO alerts (id, tenant_id, project_id, site_id, kind, severity, title, detail, source, dedupe_key, status, evidence, link, first_seen, last_seen)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'publish_gateway',$9,'open','{}'::jsonb,$10,$11,$11)
     ON CONFLICT (tenant_id, dedupe_key) DO UPDATE SET status = 'open', title = EXCLUDED.title, detail = EXCLUDED.detail, severity = EXCLUDED.severity, last_seen = EXCLUDED.last_seen, resolved_at = NULL`,
    [newId("alr"), a.tenant_id, a.project_id, a.site_id, a.kind, a.severity, a.title, a.detail, a.dedupe, a.link, a.now]
  );
}

function payloadFor(cs: { after_payload: Record<string, any> }) {
  const p = cs.after_payload;
  return { title: String(p.title ?? ""), slug: String(p.slug ?? ""), status: (p.status ?? "publish") as "publish" | "draft" | "future", body_hash: String(p.body_hash ?? ""), author: p.author ?? null, meta_description: p.meta_description ?? null, scheduled_utc: p.scheduled_utc ?? null };
}

interface CsRow { id: string; project_id: string; content_id: string | null; content_revision_id: string | null; after_payload: Record<string, any>; payload_hash: string; status: string; title: string }

async function loadPair(deps: RuntimeDeps, tenantId: string, commandId: string) {
  return deps.db.tenantTx(tenantId, async (q) => {
    const cmd = (await q.query<CommandRow>("SELECT id, tenant_id, changeset_id, site_id, operation, target_id, state, attempts, max_attempts, fence_token::int AS fence_token, remote_marker, remote_id, payload_hash FROM action_commands WHERE id = $1", [commandId])).rows[0];
    const cs = (await q.query<CsRow>("SELECT id, project_id, content_id, content_revision_id, after_payload, payload_hash, status, title FROM changesets WHERE id = $1", [cmd.changeset_id])).rows[0];
    return { cmd, cs };
  });
}

/**
 * Ba pha cho mỗi job: (1) đọc + khoá trong transaction, (2) gọi hệ thống đích NGOÀI transaction,
 * (3) ghi kết quả trong transaction mới chỉ khi còn giữ fence token.
 */
export async function handlePublishJob(deps: RuntimeDeps, job: ClaimedJob): Promise<JobOutcome> {
  const commandId = String(job.payload.command_id ?? "");
  if (!(await assertJobScope(deps, job, "action_commands", commandId))) return { state: "invalid_scope", error: "Job không khớp tenant với command" };
  const started = deps.clock.nowIso();
  const pair = await loadPair(deps, job.tenant_id, commandId);
  const cmsSiteId = pair.cmd.site_id;
  const cms = await cmsFor(deps, cmsSiteId, job.tenant_id);
  const tx = <T>(fn: (q: Queryable) => Promise<T>) => deps.db.tenantTx(job.tenant_id, fn);
  const base = (cs: CsRow, now: string) => ({ tenant_id: job.tenant_id, project_id: cs.project_id, actor_id: "A10", actor_name: "A10 Publisher (gateway)", actor_type: "system" as const, trace_id: job.correlation_id, at: now });

  if (job.kind === "publish.execute") {
    // Pha 1: kiểm tra lại và lấy lease
    const prep = await tx(async (q) => {
      const now = deps.clock.nowIso();
      const { cmd, cs } = { cmd: (await q.query<CommandRow>("SELECT id, tenant_id, changeset_id, site_id, operation, target_id, state, attempts, max_attempts, fence_token::int AS fence_token, remote_marker, remote_id, payload_hash FROM action_commands WHERE id = $1 FOR UPDATE", [commandId])).rows[0], cs: pair.cs };
      if (cmd.state !== "queued") return { skip: `command đang ${cmd.state}` } as const;
      const frozen = (await q.query<{ reason: string }>("SELECT reason FROM automation_freezes WHERE active AND (scope_type = 'tenant' OR (scope_type = 'project' AND scope_id = $1) OR (scope_type = 'site' AND scope_id = $2)) LIMIT 1", [cs.project_id, cmd.site_id])).rows[0];
      if (frozen) {
        await transition(q, cmd, "cancelled", { last_error: `Dừng do freeze: ${frozen.reason}` }, now);
        await q.query("UPDATE changesets SET status = 'approved', updated_at = $2 WHERE id = $1", [cs.id, now]);
        await writeAudit(q, { ...base(cs, now), action: "command.cancelled_by_freeze", object_type: "action_command", object_id: cmd.id, summary: `Không ghi remote vì đang freeze: ${frozen.reason}` });
        return { skip: "freeze" } as const;
      }
      const curCs = (await q.query<{ payload_hash: string }>("SELECT payload_hash FROM changesets WHERE id = $1", [cs.id])).rows[0];
      if (curCs.payload_hash !== cmd.payload_hash) {
        await transition(q, cmd, "cancelled", { last_error: "Hash changeset đổi sau khi tạo command" }, now);
        return { fail: "APPROVAL_INVALID" } as const;
      }
      if (!cms) {
        await transition(q, cmd, "cancelled", { last_error: "CAPABILITY_UNAVAILABLE: không có adapter CMS" }, now);
        await q.query("UPDATE changesets SET status = 'failed', updated_at = $2 WHERE id = $1", [cs.id, now]);
        return { fail: "CAPABILITY_UNAVAILABLE" } as const;
      }
      const leased = await q.query<{ fence_token: number }>("UPDATE action_commands SET state = 'executing', attempts = attempts + 1, lease_owner = $2, lease_until = $3, fence_token = fence_token + 1, updated_at = $4 WHERE id = $1 AND state = 'queued' RETURNING fence_token::int AS fence_token", [cmd.id, deps.workerId, addSeconds(now, 120), now]);
      if (!leased.rows[0]) return { skip: "không lấy được lease" } as const;
      await q.query("UPDATE changesets SET status = 'executing', updated_at = $2 WHERE id = $1", [cs.id, now]);
      const res = cmd.operation === "content.update" || cmd.operation === "content.schedule" ? (await q.query<{ id: string; remote_id: string; remote_revision: number }>("SELECT r.id, r.remote_id, r.remote_revision FROM cms_resources r JOIN content_items c ON c.cms_resource_id = r.id WHERE c.id = $1", [cs.content_id])).rows[0] ?? null : null;
      return { cmd: { ...cmd, state: "executing", fence_token: leased.rows[0].fence_token, attempts: cmd.attempts + 1 }, cs, res } as const;
    });
    if ("skip" in prep) return { state: "done", result: { skipped: prep.skip } };
    if ("fail" in prep) return { state: "failed", error: String(prep.fail) };
    const { cmd, cs, res } = prep;
    const payload = payloadFor(cs);
    // Pha 2: gọi CMS ngoài transaction
    let outcome: { ok: true; remote_id: string; remote_revision?: number } | { ok: false; error: unknown };
    try {
      if (cmd.operation === "content.create" || (cmd.operation === "content.schedule" && !res)) {
        const p2 = cmd.operation === "content.schedule" ? { ...payload, status: "future" as const } : payload;
        outcome = { ok: true, remote_id: (await cms!.create(p2, cmd.remote_marker)).remote_id };
      } else {
        if (!res) throw new RemoteRejectedError(404, "Chưa có ánh xạ tài nguyên CMS cho nội dung này");
        const u = await cms!.update(res.remote_id, payload, res.remote_revision);
        outcome = { ok: true, remote_id: u.remote_id, remote_revision: u.remote_revision };
      }
    } catch (e) {
      outcome = { ok: false, error: e };
    }
    // Pha 3: ghi kết quả (chỉ khi còn giữ fence token)
    return tx(async (q) => {
      const now = deps.clock.nowIso();
      const still = (await q.query<{ fence_token: number; state: string }>("SELECT fence_token::int AS fence_token, state FROM action_commands WHERE id = $1 FOR UPDATE", [cmd.id])).rows[0];
      if (still.fence_token !== cmd.fence_token || still.state !== "executing") return { state: "done" as const, result: { stale_worker: true } };
      const link = `/publishing/${cs.id}`;
      if (outcome.ok) {
        if (res && outcome.remote_revision) await q.query("UPDATE cms_resources SET remote_revision = $2, current_hash = $3, last_read_at = $4 WHERE id = $1", [res.id, outcome.remote_revision, payload.body_hash, now]);
        await transition(q, cmd, "succeeded", { remote_id: outcome.remote_id, outcome: { remote_id: outcome.remote_id, accepted: true }, lease_owner: null, lease_until: null }, now);
        await q.query("UPDATE changesets SET status = 'succeeded', updated_at = $2 WHERE id = $1", [cs.id, now]);
        await attempt(q, job.tenant_id, cmd.id, "execute", "accepted", "CMS đã nhận (accepted, chưa phải verified)", outcome.remote_id, started, now, { marker: cmd.remote_marker });
        await enqueueJob(q, { tenant_id: job.tenant_id, project_id: cs.project_id, queue: "publish", kind: "publish.verify", payload: { command_id: cmd.id }, dedupe_key: `verify:${cmd.id}:${outcome.remote_id}`, correlation_id: job.correlation_id, run_after: addSeconds(now, 30), priority: 3 });
        await writeAudit(q, { ...base(cs, now), action: "command.accepted", object_type: "action_command", object_id: cmd.id, summary: `CMS nhận ${cmd.operation}, remote ${outcome.remote_id}; chờ xác minh` });
        await writeOutbox(q, { tenant_id: job.tenant_id, project_id: cs.project_id, aggregate_type: "action_command", aggregate_id: cmd.id, type: "PublishAccepted", payload: { remote_id: outcome.remote_id }, correlation_id: job.correlation_id, at: now });
        return { state: "done" as const, result: { remote_id: outcome.remote_id } };
      }
      const e = outcome.error;
      if (e instanceof RemoteTimeoutError) {
        await transition(q, cmd, "unknown", { last_error: e.message, lease_owner: null, lease_until: null }, now);
        await q.query("UPDATE changesets SET status = 'unknown', updated_at = $2 WHERE id = $1", [cs.id, now]);
        await attempt(q, job.tenant_id, cmd.id, "execute", "timeout_unknown", e.message, null, started, now, { marker: cmd.remote_marker });
        await enqueueJob(q, { tenant_id: job.tenant_id, project_id: cs.project_id, queue: "publish", kind: "publish.reconcile", payload: { command_id: cmd.id }, dedupe_key: `reconcile:${cmd.id}:${cmd.attempts}`, correlation_id: job.correlation_id, run_after: addSeconds(now, 60), priority: 1 });
        await upsertAlert(q, { tenant_id: job.tenant_id, project_id: cs.project_id, site_id: cmd.site_id, kind: "publish_unknown", severity: "high", title: "Lệnh xuất bản chưa rõ kết quả", detail: `${cs.title}: timeout sau khi gửi. Đang đối soát theo marker, không gửi lại mù.`, link, now, dedupe: `publish_unknown:${cmd.id}` });
        await writeOutbox(q, { tenant_id: job.tenant_id, project_id: cs.project_id, aggregate_type: "action_command", aggregate_id: cmd.id, type: "PublishUnknown", payload: {}, correlation_id: job.correlation_id, at: now });
        return { state: "done" as const, result: { unknown: true } };
      }
      if (e instanceof RemoteRateLimitError) {
        await q.query("UPDATE action_commands SET state = 'queued', lease_owner = NULL, lease_until = NULL, last_error = $2, updated_at = $3 WHERE id = $1", [cmd.id, e.message, now]);
        await q.query("UPDATE changesets SET status = 'queued', updated_at = $2 WHERE id = $1", [cs.id, now]);
        await attempt(q, job.tenant_id, cmd.id, "execute", "rate_limited", e.message, null, started, now);
        return { state: "retry" as const, run_after: addSeconds(now, backoff(job.attempts, e.retryAfterSeconds)), error: e.message, retry_class: "rate_limited" };
      }
      if (e instanceof RemoteConflictError) {
        await transition(q, cmd, "failed", { last_error: `REMOTE_VERSION_CHANGED: ${e.message}`, lease_owner: null, lease_until: null }, now);
        await q.query("UPDATE changesets SET status = 'manual_review', updated_at = $2 WHERE id = $1", [cs.id, now]);
        await attempt(q, job.tenant_id, cmd.id, "execute", "rejected", e.message, null, started, now);
        await upsertAlert(q, { tenant_id: job.tenant_id, project_id: cs.project_id, site_id: cmd.site_id, kind: "remote_version_changed", severity: "high", title: "Bài trên CMS bị sửa ngoài hệ thống", detail: `${cs.title}: không ghi đè. Cần đọc lại, gộp bản nháp và duyệt lại.`, link, now, dedupe: `remote_changed:${cmd.id}` });
        return { state: "done" as const, result: { conflict: true } };
      }
      const msg = (e as Error).message;
      await transition(q, cmd, "failed", { last_error: msg, lease_owner: null, lease_until: null }, now);
      await q.query("UPDATE changesets SET status = 'failed', updated_at = $2 WHERE id = $1", [cs.id, now]);
      await attempt(q, job.tenant_id, cmd.id, "execute", e instanceof RemoteRejectedError ? "rejected" : "error", msg, null, started, now);
      return { state: "done" as const, result: { failed: msg } };
    });
  }

  if (job.kind === "publish.reconcile") {
    const { cmd, cs } = pair;
    if (cmd.state !== "unknown" && cmd.state !== "reconciling") return { state: "done", result: { skipped: `command đang ${cmd.state}` } };
    await tx(async (q) => {
      if (cmd.state === "unknown") await transition(q, cmd, "reconciling", {}, deps.clock.nowIso());
    });
    let found: RemotePost[] | null = null;
    try {
      found = cms ? await cms.findByMarker(cmd.remote_marker) : null;
    } catch {
      found = null;
    }
    return tx(async (q) => {
      const now = deps.clock.nowIso();
      const link = `/publishing/${cs.id}`;
      const d = decideReconcile({ expected_hash: String(cs.after_payload.body_hash ?? ""), found: found ? found.map((f) => ({ remote_id: f.remote_id, content_hash: f.body_hash, state: f.status })) : null, adapter_safe_retry: cms?.safeRetryCreate ?? false, attempts: cmd.attempts, max_attempts: cmd.max_attempts });
      await attempt(q, job.tenant_id, cmd.id, "reconcile", found && found.length ? "found" : "not_found", d.reason, d.next === "succeeded" ? d.remote_id : null, started, now, { marker: cmd.remote_marker, matches: found?.length ?? null });
      if (d.next === "succeeded") {
        await transition(q, cmd, "succeeded", { remote_id: d.remote_id, outcome: { remote_id: d.remote_id, reconciled: true } }, now);
        await q.query("UPDATE changesets SET status = 'succeeded', updated_at = $2 WHERE id = $1", [cs.id, now]);
        await enqueueJob(q, { tenant_id: job.tenant_id, project_id: cs.project_id, queue: "publish", kind: "publish.verify", payload: { command_id: cmd.id }, dedupe_key: `verify:${cmd.id}:${d.remote_id}`, correlation_id: job.correlation_id, run_after: now, priority: 2 });
      } else if (d.next === "queued") {
        await transition(q, cmd, "queued", { last_error: d.reason }, now);
        await q.query("UPDATE changesets SET status = 'queued', updated_at = $2 WHERE id = $1", [cs.id, now]);
        await enqueueJob(q, { tenant_id: job.tenant_id, project_id: cs.project_id, queue: "publish", kind: "publish.execute", payload: { command_id: cmd.id }, dedupe_key: `execute:${cmd.id}:${cmd.attempts + 1}`, correlation_id: job.correlation_id, run_after: now, priority: 2 });
      } else {
        await transition(q, cmd, "manual_review", { last_error: d.reason }, now);
        await q.query("UPDATE changesets SET status = 'manual_review', updated_at = $2 WHERE id = $1", [cs.id, now]);
        await upsertAlert(q, { tenant_id: job.tenant_id, project_id: cs.project_id, site_id: cmd.site_id, kind: "publish_manual_review", severity: "high", title: "Đối soát cần người xem", detail: d.reason, link, now, dedupe: `publish_manual:${cmd.id}` });
      }
      await writeAudit(q, { ...base(cs, now), action: "command.reconciled", object_type: "action_command", object_id: cmd.id, summary: `Đối soát: ${d.reason}` });
      return { state: "done" as const, result: d };
    });
  }

  if (job.kind === "publish.verify") {
    const { cmd, cs } = pair;
    if (cmd.state !== "succeeded" || !cmd.remote_id) return { state: "done", result: { skipped: true } };
    let remote: RemotePost | null = null;
    try {
      remote = cms ? await cms.read(cmd.remote_id) : null;
    } catch {
      remote = null;
    }
    return tx(async (q) => {
      const now = deps.clock.nowIso();
      const link = `/publishing/${cs.id}`;
      const content = cs.content_id ? (await q.query<{ target_url: string }>("SELECT target_url FROM content_items WHERE id = $1", [cs.content_id])).rows[0] : null;
      // Demo: URL trả 200 khi remote ở trạng thái publish. Live: GuardedHttpFetcher kiểm tra HTTP thật.
      const httpStatus = remote ? (remote.status === "publish" ? 200 : 404) : null;
      if (cmd.operation === "content.schedule" && remote && remote.status === "future") {
        const hashOk = remote.body_hash === String(cs.after_payload.body_hash ?? "");
        await q.query("UPDATE action_commands SET verification = $2, updated_at = $3 WHERE id = $1", [cmd.id, JSON.stringify({ state: hashOk ? "accepted_remote" : "failed", problems: hashOk ? [] : ["Nội dung đã lên lịch khác bản đã duyệt"], scheduled: true, verified_at: now, remote_revision: remote.remote_revision }), now]);
        await attempt(q, job.tenant_id, cmd.id, "verify", hashOk ? "verified" : "mismatch", hashOk ? "CMS đã nhận lịch (future); sẽ xác minh lại khi tới giờ đăng" : "Hash bài đã lên lịch khác bản đã duyệt", cmd.remote_id, started, now);
        if (hashOk && cs.content_id) {
          await q.query("UPDATE schedules SET state = 'accepted_remote', remote_schedule_id = $2, updated_at = $3, version = version + 1 WHERE content_id = $1 AND changeset_id = $4 AND state IN ('approved','scheduled_local')", [cs.content_id, remote.remote_id, now, cs.id]);
          await q.query("UPDATE content_items SET state = 'scheduled', updated_at = $2 WHERE id = $1 AND state IN ('approved','publishing')", [cs.content_id, now]);
        }
        await writeAudit(q, { ...base(cs, now), action: "command.schedule_accepted", object_type: "action_command", object_id: cmd.id, summary: hashOk ? `CMS nhận lịch đăng (remote ${remote.remote_id}); chưa phải đã đăng` : "Lịch đăng có nội dung lệch bản duyệt" });
        return { state: "done" as const, result: { scheduled: hashOk } };
      }
      const v = verifyPublished({ remote_state: remote?.status ?? null, remote_hash: remote?.body_hash ?? null, expected_hash: String(cs.after_payload.body_hash ?? ""), http_status: httpStatus, url_matches: Boolean(remote && content && remote.link === content.target_url) });
      await q.query("UPDATE action_commands SET verification = $2, updated_at = $3 WHERE id = $1", [cmd.id, JSON.stringify({ ...v, http_status: httpStatus, verified_at: now, remote_revision: remote?.remote_revision ?? null }), now]);
      await attempt(q, job.tenant_id, cmd.id, "verify", v.state === "published_verified" ? "verified" : "mismatch", v.problems.join("; ") || "Đọc lại remote: trạng thái, hash và URL khớp", cmd.remote_id, started, now);
      if (cs.content_id && remote) {
        const res = (await q.query<{ id: string }>("SELECT id FROM cms_resources WHERE site_id = $1 AND remote_id = $2", [cmd.site_id, cmd.remote_id])).rows[0];
        const resId = res?.id ?? newId("cms");
        if (res) await q.query("UPDATE cms_resources SET remote_status = $2, remote_revision = $3, current_hash = $4, last_read_at = $5, content_id = $6 WHERE id = $1", [resId, remote.status, remote.remote_revision, remote.body_hash, now, cs.content_id]);
        else await q.query("INSERT INTO cms_resources (id, tenant_id, site_id, provider, remote_id, remote_url, remote_type, marker, remote_status, remote_revision, current_hash, content_id, last_read_at) VALUES ($1,$2,$3,$4,$5,$6,'post',$7,$8,$9,$10,$11,$12)", [resId, job.tenant_id, cmd.site_id, cms?.provider ?? "cms", remote.remote_id, remote.link, remote.marker, remote.status, remote.remote_revision, remote.body_hash, cs.content_id, now]);
        if (v.state === "published_verified") {
          await q.query("UPDATE content_items SET state = 'published_verified', published_revision_id = $2, cms_resource_id = $3, last_published_at = coalesce(last_published_at, $4), last_verified_at = $4, updated_at = $4, version = version + 1 WHERE id = $1", [cs.content_id, cs.content_revision_id, resId, now]);
          await q.query("UPDATE site_urls SET http_status = 200, last_crawled_at = $2 WHERE content_id = $1", [cs.content_id, now]);
          await q.query("UPDATE alerts SET status = 'resolved', resolved_at = $2 WHERE link = $1 AND kind IN ('publish_unknown','publish_manual_review') AND status <> 'resolved'", [link, now]);
        }
      }
      await writeAudit(q, { ...base(cs, now), action: "command.verified", object_type: "action_command", object_id: cmd.id, summary: v.state === "published_verified" ? "Đã xác minh: remote đúng nội dung, URL 200" : `Chưa xác minh: ${v.problems.join("; ")}` });
      if (v.state === "published_verified") await writeOutbox(q, { tenant_id: job.tenant_id, project_id: cs.project_id, aggregate_type: "action_command", aggregate_id: cmd.id, type: "PublishVerified", payload: { content_id: cs.content_id }, correlation_id: job.correlation_id, at: now });
      return { state: "done" as const, result: v };
    });
  }
  return { state: "failed", error: `Không biết job ${job.kind}` };
}

/** Command executing mà lease hết hạn (worker chết giữa chừng) → unknown, vì không biết đã gửi hay chưa. */
export async function recoverStuckCommands(deps: RuntimeDeps): Promise<number> {
  const now = deps.clock.nowIso();
  const rows = (await deps.db.system.query<{ tenant_id: string }>("SELECT DISTINCT tenant_id FROM jobs WHERE queue = 'publish'")).rows;
  let n = 0;
  for (const { tenant_id } of rows) {
    n += await deps.db.tenantTx(tenant_id, async (q) => {
      const stuck = (await q.query<{ id: string; changeset_id: string; attempts: number }>("SELECT id, changeset_id, attempts FROM action_commands WHERE state = 'executing' AND lease_until < $1", [now])).rows;
      for (const s of stuck) {
        await q.query("UPDATE action_commands SET state = 'unknown', last_error = 'Lease hết hạn khi đang thực thi: chưa rõ đã gửi hay chưa', lease_owner = NULL, lease_until = NULL, updated_at = $2 WHERE id = $1", [s.id, now]);
        await q.query("UPDATE changesets SET status = 'unknown', updated_at = $2 WHERE id = $1", [s.changeset_id, now]);
        await enqueueJob(q, { tenant_id, queue: "publish", kind: "publish.reconcile", payload: { command_id: s.id }, dedupe_key: `reconcile:${s.id}:lease:${s.attempts}`, correlation_id: `corr_recover_${s.id}`, run_after: now, priority: 1 });
      }
      return stuck.length;
    });
  }
  return n;
}
