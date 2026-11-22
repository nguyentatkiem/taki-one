/**
 * S19 Xuất bản CMS và kiểm tra: bổ sung cho API gateway có sẵn (changesets, preflight, approvals, commands,
 * reconcile). Ở đây chỉ có: danh sách giàu ngữ cảnh, ngữ cảnh CMS/revision/diff, đối chiếu bản remote (chỉ đọc),
 * tạo changeset từ nội dung đã duyệt (server tự tính payload + base remote hash), và khôi phục = changeset mới
 * dựa trên snapshot, kiểm tra remote revision hiện tại trước (T065). Không ghi "đã đăng" ngoài worker verify.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { diffBodies } from "@taki/domain";
import { cmsFor, createChangeset, loadChangeset, type ChangesetRow } from "@taki/runtime";
import type { RemotePost } from "@taki/connectors";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { actorOf, gatewayCtx } from "../../lib/scope";
import { runtimeDeps } from "../gateway";
import { loadContent, loadRevision, rows, todayIn, userNames, type ContentRow } from "./g3-shared";

async function changesetInProject(ctx: Ctx, id: string): Promise<ChangesetRow> {
  const c = await ctx.tx((q) => loadChangeset(q, id));
  if (!c || c.project_id !== ctx.requireProject().id) throw new DomainError("NOT_FOUND");
  return c;
}

async function readRemote(ctx: Ctx, siteId: string, remoteId: string): Promise<{ available: boolean; post: RemotePost | null; error: string | null }> {
  const cms = await cmsFor(runtimeDeps(ctx), siteId, ctx.tenant.id);
  if (!cms) return { available: false, post: null, error: "Website chưa có adapter CMS khả dụng (capability unavailable)" };
  try {
    return { available: true, post: await cms.read(remoteId), error: null };
  } catch (e) {
    return { available: true, post: null, error: (e as Error).message };
  }
}

/** Revision khớp snapshot trước khi cập nhật (để khôi phục). */
async function restoreTarget(ctx: Ctx, c: ChangesetRow): Promise<{ ok: boolean; reason: string | null; revision_id: string | null; revision_no: number | null }> {
  if (!c.content_id) return { ok: false, reason: "Changeset không gắn nội dung", revision_id: null, revision_no: null };
  if (c.status !== "succeeded") return { ok: false, reason: "Chỉ khôi phục sau khi lệnh trước đã thành công trên CMS", revision_id: null, revision_no: null };
  if (c.operation !== "content.update") return { ok: false, reason: c.operation === "content.create" ? "Bài mới tạo không có bản trước để khôi phục; gỡ bài là quy trình khác cần quyền" : `Không hỗ trợ khôi phục ${c.operation} ở màn này`, revision_id: null, revision_no: null };
  const before = c.before_snapshot as { body_hash?: string } | null;
  if (!before?.body_hash) return { ok: false, reason: "Thiếu snapshot trước thay đổi", revision_id: null, revision_no: null };
  const r = (await ctx.q<{ id: string; revision_no: number }>("SELECT id, revision_no FROM content_revisions WHERE content_id = $1 AND body_hash = $2 ORDER BY revision_no DESC LIMIT 1", [c.content_id, before.body_hash]))[0];
  if (!r) return { ok: false, reason: "Không tìm thấy revision khớp snapshot trước thay đổi", revision_id: null, revision_no: null };
  return { ok: true, reason: null, revision_id: r.id, revision_no: r.revision_no };
}

export async function registerPublishing(app: FastifyInstance) {
  app.get("/api/v1/publishing", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("publish.read");
    const p = ctx.requireProject();
    const qs = req.query as { status?: string; site_id?: string; q?: string };
    if (qs.site_id) await ctx.site(qs.site_id);
    const list = await ctx.q<any>(
      `SELECT c.id, c.site_id, c.operation, c.title, c.risk, c.status, c.content_id, c.created_by, c.created_by_type, c.created_at, c.updated_at, c.scope_urls, c.restore_of, c.version,
         i.title AS content_title, i.state AS content_state,
         (SELECT row_to_json(a) FROM (SELECT id, state, verification, remote_id, updated_at FROM action_commands WHERE changeset_id = c.id ORDER BY created_at DESC LIMIT 1) a) AS command,
         (SELECT count(*)::int FROM changeset_approvals ap WHERE ap.changeset_id = c.id AND ap.state = 'approved' AND ap.payload_hash = c.payload_hash) AS approvals
       FROM changesets c LEFT JOIN content_items i ON i.id = c.content_id
       WHERE c.project_id = $1 AND ($2::text IS NULL OR c.status = $2) AND ($3::text IS NULL OR c.site_id = $3) AND ($4::text IS NULL OR c.title ILIKE '%' || $4 || '%')
       ORDER BY c.updated_at DESC`,
      [p.id, qs.status || null, qs.site_id || null, qs.q?.trim() || null]
    );
    const names = await userNames(ctx, list.map((c: any) => c.created_by));
    const counts = await ctx.q<{ status: string; n: number }>("SELECT status, count(*)::int AS n FROM changesets WHERE project_id = $1 GROUP BY status", [p.id]);
    return sendOk(reply, {
      items: list.map((c: any) => ({ ...c, created_at: iso(c.created_at), updated_at: iso(c.updated_at), created_by_name: names.get(c.created_by) ?? c.created_by, command_state: c.command?.state ?? null, verification_state: c.command?.verification?.state ?? null, remote_id: c.command?.remote_id ?? null })),
      counts: Object.fromEntries(counts.map((c) => [c.status, c.n]))
    }, ctx.meta({ warnings: ["CMS đã nhận (accepted) chưa phải đã đăng; chỉ bước xác minh mới gắn Đã đăng, đã xác minh"] }));
  });

  /** Nội dung đã duyệt (bản hiện tại = bản duyệt) chưa có changeset mở: sẵn sàng tạo changeset. */
  app.get("/api/v1/publishing/candidates", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("publish.read");
    const p = ctx.requireProject();
    const list = await ctx.q<any>(
      `SELECT i.id, i.site_id, i.title, i.slug, i.target_url, i.state, i.author_display, i.approved_revision_id, i.current_revision_id, i.cms_resource_id, r.revision_no, r.body_hash, r.title AS rev_title, r.slug AS rev_slug, res.remote_id, res.remote_revision
       FROM content_items i JOIN content_revisions r ON r.id = i.approved_revision_id LEFT JOIN cms_resources res ON res.id = i.cms_resource_id
       WHERE i.project_id = $1 AND i.state = 'approved' AND i.approved_revision_id = i.current_revision_id
         AND NOT EXISTS (SELECT 1 FROM changesets c WHERE c.content_id = i.id AND c.content_revision_id = i.approved_revision_id AND c.status NOT IN ('cancelled','invalidated','failed'))
       ORDER BY i.updated_at DESC`,
      [p.id]
    );
    return sendOk(reply, list.map((i: any) => ({
      content_id: i.id, site_id: i.site_id, title: i.title, target_url: i.target_url, author: i.author_display, revision_id: i.approved_revision_id, revision_no: i.revision_no,
      operation: i.cms_resource_id ? "content.update" : "content.create", remote_id: i.remote_id ?? null,
      // Payload cho POST /api/v1/changesets (content.create). content.update dùng POST /publishing/from-content để server tự tính base remote hash.
      changeset: i.cms_resource_id ? null : { site_id: i.site_id, operation: "content.create", title: `Đăng bài: ${i.title}`, target_ids: [i.id], scope_urls: [i.target_url], content_id: i.id, content_revision_id: i.approved_revision_id, after_payload: { title: i.rev_title, slug: i.rev_slug, status: "publish", body_hash: i.body_hash, author: i.author_display } }
    })), ctx.meta());
  });

  app.post("/api/v1/publishing/from-content", async (req, reply) =>
    withIdempotency(req, reply, "POST /publishing/from-content", async () => {
      const ctx = req.ctx;
      ctx.require("publish.request");
      const p = ctx.requireProject();
      const body = z.strictObject({ content_id: z.string().min(1) }).parse(req.body ?? {});
      const pre = await ctx.tx(async (q) => {
        const item = await loadContent(q, p.id, body.content_id);
        if (item.state !== "approved" || !item.approved_revision_id || item.approved_revision_id !== item.current_revision_id) throw new DomainError("HARD_BLOCKER", "Chỉ tạo changeset từ bản hiện tại đã qua duyệt cuối");
        const rev = (await loadRevision(q, item.id, item.approved_revision_id))!;
        const res = item.cms_resource_id ? (await rows<{ remote_id: string; remote_revision: number; current_hash: string | null }>(q, "SELECT remote_id, remote_revision, current_hash FROM cms_resources WHERE id = $1", [item.cms_resource_id]))[0] ?? null : null;
        return { item, rev, res };
      });
      let before: Record<string, unknown> | null = null;
      let baseHash: string | null = null;
      if (pre.res) {
        const remote = await readRemote(ctx, pre.item.site_id, pre.res.remote_id);
        if (!remote.post) throw new DomainError("CAPABILITY_UNAVAILABLE", remote.error ?? "Không đọc được bản remote để làm mốc so sánh");
        if (remote.post.remote_revision !== pre.res.remote_revision) throw new DomainError("REMOTE_VERSION_CHANGED", `Bản trên CMS đang ở revision ${remote.post.remote_revision} (${remote.post.modified_by}), hệ thống ghi nhận ${pre.res.remote_revision}: đọc lại, gộp và duyệt lại trước khi cập nhật`, { context: { remote_revision: remote.post.remote_revision, recorded_revision: pre.res.remote_revision } });
        before = { title: remote.post.title, slug: remote.post.slug, status: remote.post.status, body_hash: remote.post.body_hash, remote_revision: remote.post.remote_revision };
        baseHash = remote.post.body_hash;
      }
      const cs = await ctx.tx((q) => createChangeset(q, gatewayCtx(ctx), actorOf(ctx), {
        site_id: pre.item.site_id, operation: pre.res ? "content.update" : "content.create", title: `${pre.res ? "Cập nhật" : "Đăng"} bài: ${pre.item.title}`, target_ids: [pre.item.id], scope_urls: [pre.item.target_url],
        content_id: pre.item.id, content_revision_id: pre.rev.id, base_remote_hash: baseHash, before_snapshot: before,
        after_payload: { title: pre.rev.title, slug: pre.rev.slug, status: "publish", body_hash: pre.rev.body_hash, author: pre.item.author_display }
      }));
      return { status: 201, body: { data: cs, meta: ctx.meta() } };
    }, { required: true })
  );

  app.get("/api/v1/publishing/:id/context", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("publish.read");
    const c = await changesetInProject(ctx, (req.params as { id: string }).id);
    const site = await ctx.site(c.site_id);
    const conn = (await ctx.q<{ id: string; provider: string; status: string; label: string | null }>("SELECT id, provider, status, label FROM connections WHERE site_id = $1 AND provider IN ('wordpress','shopify','webflow') ORDER BY created_at LIMIT 1", [c.site_id]))[0] ?? null;
    const caps = conn ? await ctx.q("SELECT capability, status, note, checked_at FROM capability_checks WHERE connection_id = $1 ORDER BY capability", [conn.id]) : [];
    const data = c.content_id ? await ctx.tx(async (q) => {
      const item: ContentRow = await loadContent(q, c.project_id, c.content_id!);
      const rev = await loadRevision(q, item.id, c.content_revision_id);
      const pub = await loadRevision(q, item.id, item.published_revision_id);
      const res = item.cms_resource_id ? (await rows(q, "SELECT id, provider, remote_id, remote_url, remote_status, remote_revision, current_hash, last_read_at FROM cms_resources WHERE id = $1", [item.cms_resource_id]))[0] ?? null : null;
      const assets = await rows(q, "SELECT a.id, a.filename, a.rights_status, a.scan_status, a.license_expires::text, u.block_id FROM asset_usages u JOIN assets a ON a.id = u.asset_id WHERE u.content_id = $1", [item.id]);
      return { item, rev, pub, res, assets };
    }) : null;
    const schedule = (await ctx.q<any>("SELECT id, local_datetime, timezone, utc_at, state FROM schedules WHERE changeset_id = $1 LIMIT 1", [c.id]))[0] ?? null;
    const restore = await restoreTarget(ctx, c);
    const restores = await ctx.q<{ id: string; status: string; created_at: unknown }>("SELECT id, status, created_at FROM changesets WHERE restore_of = $1 ORDER BY created_at DESC", [c.id]);
    const original = (await ctx.q<{ restore_of: string | null }>("SELECT restore_of FROM changesets WHERE id = $1", [c.id]))[0]?.restore_of ?? null;
    const today = todayIn(ctx, site.timezone);
    return sendOk(reply, {
      site: { id: site.id, domain: site.domain, cms_type: site.cms_type, timezone: site.timezone },
      connection: conn,
      capabilities: caps.map((x: any) => ({ ...x, checked_at: iso(x.checked_at) })),
      content: data ? { id: data.item.id, title: data.item.title, slug: data.item.slug, state: data.item.state, target_url: data.item.target_url, author: data.item.author_display, meta_title: data.item.meta_title, meta_description: data.item.meta_description, approved_revision_id: data.item.approved_revision_id, current_revision_id: data.item.current_revision_id, published_revision_id: data.item.published_revision_id, last_verified_at: iso(data.item.last_verified_at) } : null,
      revision: data?.rev ? { id: data.rev.id, revision_no: data.rev.revision_no, title: data.rev.title, slug: data.rev.slug, body_hash: data.rev.body_hash, meta_title: data.rev.meta_title, meta_description: data.rev.meta_description, body: data.rev.body, is_current: data.rev.id === data.item.current_revision_id, is_approved: data.rev.id === data.item.approved_revision_id } : null,
      published_revision: data?.pub ? { id: data.pub.id, revision_no: data.pub.revision_no } : null,
      diff_from_published: data?.pub && data.rev && data.pub.id !== data.rev.id ? diffBodies(data.pub.body, data.rev.body) : [],
      cms_resource: data?.res ? { ...data.res, last_read_at: iso(data.res.last_read_at) } : null,
      assets: (data?.assets ?? []).map((a: any) => ({ ...a, ok: a.rights_status === "cleared" && a.scan_status === "clean" && !(a.license_expires && a.license_expires < today) })),
      schedule: schedule ? { ...schedule, utc_at: iso(schedule.utc_at) } : null,
      restore: { available: restore.ok && ctx.has("publish.request"), reason: !ctx.has("publish.request") ? "Cần quyền tạo changeset" : restore.reason, revision_no: restore.revision_no },
      restores: restores.map((r) => ({ ...r, created_at: iso(r.created_at) })),
      restore_of: original
    }, ctx.meta({ site_id: c.site_id }));
  });

  /** Đối chiếu bản remote (chỉ đọc): phát hiện sửa ngoài hệ thống trước khi thực thi. */
  app.get("/api/v1/publishing/:id/remote", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("publish.read");
    const c = await changesetInProject(ctx, (req.params as { id: string }).id);
    const res = c.content_id ? (await ctx.q<{ remote_id: string; remote_revision: number; current_hash: string | null }>("SELECT r.remote_id, r.remote_revision, r.current_hash FROM content_items i JOIN cms_resources r ON r.id = i.cms_resource_id WHERE i.id = $1", [c.content_id]))[0] ?? null : null;
    const cmd = (await ctx.q<{ remote_id: string | null }>("SELECT remote_id FROM action_commands WHERE changeset_id = $1 ORDER BY created_at DESC LIMIT 1", [c.id]))[0] ?? null;
    const remoteId = res?.remote_id ?? cmd?.remote_id ?? null;
    if (!remoteId) return sendOk(reply, { checked_at: ctx.nowIso(), available: false, reason: c.operation === "content.create" ? "Bài chưa tồn tại trên CMS (sẽ tạo mới, kiểm tra trùng slug ở preflight)" : "Chưa có ánh xạ tài nguyên CMS", conflict: false }, ctx.meta());
    const r = await readRemote(ctx, c.site_id, remoteId);
    if (!r.post) return sendOk(reply, { checked_at: ctx.nowIso(), available: r.available, reason: r.error ?? "Không đọc được bản remote", conflict: true, remote_id: remoteId }, ctx.meta());
    const revConflict = res ? r.post.remote_revision !== res.remote_revision : false;
    const hashConflict = c.base_remote_hash ? r.post.body_hash !== c.base_remote_hash : false;
    return sendOk(reply, {
      checked_at: ctx.nowIso(), available: true, remote_id: remoteId, remote_revision: r.post.remote_revision, recorded_revision: res?.remote_revision ?? null, remote_hash: r.post.body_hash, base_remote_hash: c.base_remote_hash,
      expected_hash: (c.after_payload as { body_hash?: string }).body_hash ?? null, status: r.post.status, link: r.post.link, modified_by: r.post.modified_by, modified_at: r.post.modified_at,
      conflict: revConflict || hashConflict, reason: revConflict ? `REMOTE_VERSION_CHANGED: remote revision ${r.post.remote_revision} khác bản ghi nhận ${res?.remote_revision}` : hashConflict ? "Nội dung remote khác mốc base của changeset" : null
    }, ctx.meta());
  });

  /** Khôi phục: changeset content.update MỚI từ snapshot trước thay đổi; remote phải chưa bị sửa sau lần đăng. */
  app.post("/api/v1/publishing/:id/restore", async (req, reply) =>
    withIdempotency(req, reply, "POST /publishing/:id/restore", async () => {
      const ctx = req.ctx;
      ctx.require("publish.request");
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({ reason: z.string().trim().min(5).max(500) }).parse(req.body ?? {});
      const c = await changesetInProject(ctx, id);
      const target = await restoreTarget(ctx, c);
      if (!target.ok) throw new DomainError("CONFLICT", target.reason ?? "Không khôi phục được");
      const pre = await ctx.tx(async (q) => {
        const item = await loadContent(q, c.project_id, c.content_id!);
        const rev = (await loadRevision(q, item.id, target.revision_id))!;
        const res = item.cms_resource_id ? (await rows<{ remote_id: string; remote_revision: number; current_hash: string | null }>(q, "SELECT remote_id, remote_revision, current_hash FROM cms_resources WHERE id = $1", [item.cms_resource_id]))[0] : null;
        return { item, rev, res };
      });
      if (!pre.res) throw new DomainError("CONFLICT", "Chưa có ánh xạ tài nguyên CMS");
      const remote = await readRemote(ctx, c.site_id, pre.res.remote_id);
      if (!remote.post) throw new DomainError("CAPABILITY_UNAVAILABLE", remote.error ?? "Không đọc được bản remote");
      if (remote.post.remote_revision !== pre.res.remote_revision || (pre.res.current_hash && remote.post.body_hash !== pre.res.current_hash)) {
        throw new DomainError("REMOTE_VERSION_CHANGED", `Bản trên CMS đã đổi sau lần đăng (revision ${remote.post.remote_revision}, ${remote.post.modified_by}): không khôi phục đè; cần gộp và duyệt lại`, { context: { remote_revision: remote.post.remote_revision, recorded_revision: pre.res.remote_revision } });
      }
      const out = await ctx.tx(async (q) => {
        const cs = await createChangeset(q, gatewayCtx(ctx), actorOf(ctx), {
          site_id: c.site_id, operation: "content.update", title: `Khôi phục: ${pre.item.title} về revision ${pre.rev.revision_no}`, target_ids: [pre.item.id], scope_urls: c.scope_urls,
          content_id: pre.item.id, content_revision_id: pre.rev.id, base_remote_hash: remote.post!.body_hash,
          before_snapshot: { title: remote.post!.title, slug: remote.post!.slug, status: remote.post!.status, body_hash: remote.post!.body_hash, remote_revision: remote.post!.remote_revision },
          after_payload: { title: pre.rev.title, slug: pre.item.slug, status: "publish", body_hash: pre.rev.body_hash, author: pre.item.author_display }
        });
        await q.query("UPDATE changesets SET restore_of = $2 WHERE id = $1", [cs.id, c.id]);
        await ctx.audit(q, { action: "changeset.restore_create", object_type: "changeset", object_id: cs.id, summary: `Changeset khôi phục từ ${c.id} về revision ${pre.rev.revision_no}: ${body.reason}. Preflight yêu cầu revision khôi phục đã qua duyệt nội dung.` });
        return { id: cs.id, restore_of: c.id, revision_no: pre.rev.revision_no, status: cs.status, note: "Khôi phục nội dung không bảo đảm khôi phục thứ hạng hay traffic" };
      });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );
}
