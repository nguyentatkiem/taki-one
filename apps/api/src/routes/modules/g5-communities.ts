/**
 * G5 cộng đồng và ghi nhận đồng nghiệp (đặc tả mục 11):
 * - Cộng đồng có mô tả, chủ đề, người quản lý, chính sách tham gia (open → vào ngay, request → chờ quản lý duyệt, invite → chỉ khi được mời).
 * - Ghi nhận gồm người nhận, đóng góp cụ thể, giá trị văn hoá (theo cấu hình doanh nghiệp); KHÔNG tự quy đổi thành điểm KPI.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { newId, searchText } from "@taki/domain";
import { sendOk, iso } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { membersLite, lite, type MemberLite } from "../../lib/common";
import { notify } from "../../lib/notify";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";
import { buildPostViews, isCommunityManager, POST_COLS, type PostRow } from "./g5-lib";

interface CommunityRow { id: string; name: string; description: string | null; topics: string[]; icon: string | null; color: string | null; join_policy: string; created_by: string; created_at: string; archived_at: string | null; version: number; member_count: number; post_count: number; my_status: string | null; my_role: string | null; pending_count: number }

async function loadCommunities(ctx: Ctx, where = "c.archived_at IS NULL", params: unknown[] = []): Promise<CommunityRow[]> {
  const p = [ctx.member.id, ...params];
  return ctx.q<CommunityRow>(
    `SELECT c.id, c.name, c.description, c.topics, c.icon, c.color, c.join_policy, c.created_by, c.created_at, c.archived_at, c.version,
            (SELECT count(*)::int FROM community_members cm JOIN members m ON m.id = cm.member_id WHERE cm.community_id = c.id AND cm.status = 'active' AND m.status = 'active') AS member_count,
            (SELECT count(*)::int FROM posts p WHERE p.community_id = c.id AND p.status = 'published') AS post_count,
            (SELECT cm.status FROM community_members cm WHERE cm.community_id = c.id AND cm.member_id = $1) AS my_status,
            (SELECT cm.role FROM community_members cm WHERE cm.community_id = c.id AND cm.member_id = $1) AS my_role,
            (SELECT count(*)::int FROM community_members cm WHERE cm.community_id = c.id AND cm.status = 'pending') AS pending_count
     FROM communities c WHERE ${where} ORDER BY member_count DESC, c.name`,
    p
  );
}

async function communityViews(ctx: Ctx, rows: CommunityRow[]) {
  const managers = rows.length ? await ctx.q<{ community_id: string; member_id: string }>("SELECT community_id, member_id FROM community_members WHERE community_id = ANY($1) AND role = 'manager' AND status = 'active'", [rows.map((r) => r.id)]) : [];
  const people = await membersLite(ctx, managers.map((m) => m.member_id));
  const moderator = ctx.has("feed.moderate");
  return rows.map((r) => {
    const isManager = r.my_role === "manager" && r.my_status === "active";
    return {
      id: r.id,
      name: r.name,
      description: r.description,
      topics: r.topics ?? [],
      icon: r.icon,
      color: r.color,
      join_policy: r.join_policy,
      member_count: r.member_count,
      post_count: r.post_count,
      my_status: r.my_status,
      my_role: r.my_status === "active" ? r.my_role : null,
      managers: managers.filter((m) => m.community_id === r.id).map((m) => lite(people, m.member_id)).filter(Boolean) as MemberLite[],
      pending_count: isManager || moderator ? r.pending_count : null,
      can_manage: isManager || moderator,
      join_disabled_reason: r.join_policy === "invite" && !r.my_status ? "Cộng đồng chỉ nhận thành viên được mời" : null,
      created_at: iso(r.created_at),
      version: Number(r.version)
    };
  });
}

interface RecognitionRow { id: string; from_member_id: string; to_member_id: string; contribution: string; culture_value: string; post_id: string | null; created_at: string; cheers: number; cheered: boolean; cheerers: string[] }

async function loadRecognitions(ctx: Ctx, where = "true", params: unknown[] = [], limit = 50): Promise<RecognitionRow[]> {
  return ctx.q<RecognitionRow>(
    `SELECT r.id, r.from_member_id, r.to_member_id, r.contribution, r.culture_value, r.post_id, r.created_at,
            (SELECT count(*)::int FROM recognition_cheers c WHERE c.recognition_id = r.id) AS cheers,
            EXISTS (SELECT 1 FROM recognition_cheers c WHERE c.recognition_id = r.id AND c.member_id = $1) AS cheered,
            ARRAY(SELECT c.member_id FROM recognition_cheers c WHERE c.recognition_id = r.id ORDER BY c.created_at DESC LIMIT 3) AS cheerers
     FROM recognitions r LEFT JOIN posts p ON p.id = r.post_id
     WHERE (p.id IS NULL OR p.status = 'published') AND ${where} ORDER BY r.created_at DESC LIMIT ${limit}`,
    [ctx.member.id, ...params]
  );
}

async function recognitionViews(ctx: Ctx, rows: RecognitionRow[]) {
  const people = await membersLite(ctx, rows.flatMap((r) => [r.from_member_id, r.to_member_id, ...r.cheerers]));
  return rows.map((r) => ({
    id: r.id,
    to: lite(people, r.to_member_id),
    from: lite(people, r.from_member_id),
    contribution: r.contribution,
    culture_value: r.culture_value,
    post_id: r.post_id,
    created_at: iso(r.created_at),
    cheers: r.cheers,
    cheered_by_me: r.cheered,
    cheerers: r.cheerers.map((id) => lite(people, id)).filter(Boolean),
    mine: r.from_member_id === ctx.member.id
  }));
}

async function requireCommunity(ctx: Ctx, id: string): Promise<CommunityRow> {
  ctx.require("feed.read");
  const c = (await loadCommunities(ctx, "c.id = $2", [id]))[0];
  if (!c || c.archived_at) throw new DomainError("NOT_FOUND");
  return c;
}

export async function registerCommunityRoutes(app: FastifyInstance, _deps: ServerDeps) {
  /** Danh mục cộng đồng: nổi bật (đông thành viên), đã tham gia, số thành viên, mô tả, chủ đề, chính sách tham gia. */
  app.get("/api/v1/communities", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("feed.read");
    const { tab, q } = z.object({ tab: z.enum(["explore", "joined"]).default("explore"), q: z.string().max(100).optional() }).parse(req.query ?? {});
    const all = await communityViews(ctx, await loadCommunities(ctx));
    const filtered = all.filter((c) => (tab === "joined" ? c.my_status === "active" : true) && (!q || searchText(c.name, c.description, c.topics.join(" ")).includes(searchText(q))));
    return sendOk(reply, { featured: all.slice(0, 3), items: filtered, total: all.length, joined: all.filter((c) => c.my_status === "active").length, can_create: ctx.has("community.create") }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/communities", async (req, reply) =>
    withIdempotency(req, reply, "POST /communities", async () => {
      const ctx = req.ctx;
      ctx.require("community.create");
      const body = z.strictObject({
        name: z.string().trim().min(3, "Tên ít nhất 3 ký tự").max(80),
        description: z.string().trim().min(10, "Mô tả ít nhất 10 ký tự").max(500),
        topics: z.array(z.string().trim().min(1).max(40)).max(8).default([]),
        join_policy: z.enum(["open", "request", "invite"]).default("open"),
        icon: z.string().max(40).nullable().optional(),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional()
      }).parse(req.body ?? {});
      const dup = await ctx.q("SELECT 1 FROM communities WHERE lower(name) = lower($1) AND archived_at IS NULL", [body.name]);
      if (dup.length) throw new DomainError("CONFLICT", "Đã có cộng đồng cùng tên", { fieldErrors: { name: "Trùng tên" } });
      const id = newId("cmt");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO communities (id, tenant_id, name, description, topics, icon, color, join_policy, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,1)", [id, ctx.tenant.id, body.name, body.description, body.topics, body.icon ?? null, body.color ?? "#1260E8", body.join_policy, ctx.member.id, now]);
        await q.query("INSERT INTO community_members (tenant_id, community_id, member_id, role, status, joined_at) VALUES ($1,$2,$3,'manager','active',$4)", [ctx.tenant.id, id, ctx.member.id, now]);
        await ctx.audit(q, { action: "community.create", object_type: "community", object_id: id, summary: `Tạo cộng đồng "${body.name}" (chính sách tham gia: ${body.join_policy})` });
      });
      const [view] = await communityViews(ctx, await loadCommunities(ctx, "c.id = $2", [id]));
      return { status: 201, body: { data: view, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Chi tiết cộng đồng + bài viết (chỉ thành viên đang hoạt động xem bài). */
  app.get("/api/v1/communities/:id", async (req, reply) => {
    const ctx = req.ctx;
    const c = await requireCommunity(ctx, (req.params as any).id);
    const [view] = await communityViews(ctx, [c]);
    const member = c.my_status === "active";
    const rows = member ? await ctx.q<PostRow>(`SELECT ${POST_COLS} FROM posts p WHERE p.community_id = $1 AND p.status = 'published' ORDER BY p.pinned DESC, p.published_at DESC LIMIT 30`, [c.id]) : [];
    const posts = await buildPostViews(ctx, rows);
    let pending: unknown[] = [];
    if (view.can_manage) {
      const pr = await ctx.q<{ member_id: string; joined_at: string }>("SELECT member_id, joined_at FROM community_members WHERE community_id = $1 AND status = 'pending' ORDER BY joined_at", [c.id]);
      const people = await membersLite(ctx, pr.map((r) => r.member_id));
      pending = pr.map((r) => ({ member: lite(people, r.member_id), requested_at: iso(r.joined_at) }));
    }
    return sendOk(reply, { ...view, posts, posts_hidden_reason: member ? null : "Tham gia cộng đồng để xem bài viết", pending }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/communities/:id/join", async (req, reply) =>
    withIdempotency(req, reply, "POST /communities/:id/join", async () => {
      const ctx = req.ctx;
      const c = await requireCommunity(ctx, (req.params as any).id);
      if (c.my_status === "active" || c.my_status === "pending") return { status: 200, body: { data: { id: c.id, my_status: c.my_status }, meta: ctx.meta() } };
      if (c.join_policy === "invite") throw new DomainError("SCOPE_DENIED", "Cộng đồng chỉ nhận thành viên được mời");
      const status = c.join_policy === "open" ? "active" : "pending";
      const managers = (await ctx.q<{ member_id: string }>("SELECT member_id FROM community_members WHERE community_id = $1 AND role = 'manager' AND status = 'active'", [c.id])).map((r) => r.member_id);
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO community_members (tenant_id, community_id, member_id, role, status, joined_at) VALUES ($1,$2,$3,'member',$4,$5) ON CONFLICT (community_id, member_id) DO UPDATE SET status = EXCLUDED.status, joined_at = EXCLUDED.joined_at", [ctx.tenant.id, c.id, ctx.member.id, status, ctx.nowIso()]);
        await ctx.audit(q, { action: status === "active" ? "community.join" : "community.join_request", object_type: "community", object_id: c.id, summary: `${status === "active" ? "Tham gia" : "Gửi yêu cầu tham gia"} cộng đồng "${c.name}"` });
        if (status === "pending") await notify(q, { tenant_id: ctx.tenant.id, member_ids: managers, category: "approval", kind: "community.join_request", title: `${ctx.member.display_name} xin tham gia cộng đồng ${c.name}`, link: `/communities?community=${c.id}`, object_type: "community", object_id: c.id, actor_member_id: ctx.member.id, dedupe_key: `community_join:${c.id}:${ctx.member.id}`, at: ctx.nowIso() });
      });
      return { status: 200, body: { data: { id: c.id, my_status: status }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/communities/:id/leave", async (req, reply) =>
    withIdempotency(req, reply, "POST /communities/:id/leave", async () => {
      const ctx = req.ctx;
      const c = await requireCommunity(ctx, (req.params as any).id);
      if (!c.my_status) return { status: 200, body: { data: { id: c.id, my_status: null }, meta: ctx.meta() } };
      if (c.my_role === "manager" && c.my_status === "active") {
        const others = await ctx.q("SELECT 1 FROM community_members WHERE community_id = $1 AND role = 'manager' AND status = 'active' AND member_id <> $2", [c.id, ctx.member.id]);
        if (!others.length) throw new DomainError("OWNER_TRANSFER_REQUIRED", "Bạn là người quản lý duy nhất; chỉ định người quản lý khác trước khi rời cộng đồng");
      }
      await ctx.tx(async (q) => {
        await q.query("DELETE FROM community_members WHERE community_id = $1 AND member_id = $2", [c.id, ctx.member.id]);
        await ctx.audit(q, { action: "community.leave", object_type: "community", object_id: c.id, summary: `Rời cộng đồng "${c.name}"` });
      });
      return { status: 200, body: { data: { id: c.id, my_status: null }, meta: ctx.meta() } };
    }, { required: true })
  );

  for (const decision of ["approve", "reject"] as const) {
    app.post(`/api/v1/communities/:id/members/:mid/${decision}`, async (req, reply) =>
      withIdempotency(req, reply, `POST /communities/:id/members/:mid/${decision}`, async () => {
        const ctx = req.ctx;
        const { id, mid } = req.params as { id: string; mid: string };
        const c = await requireCommunity(ctx, id);
        if (!(await isCommunityManager(ctx, c.id)) && !ctx.has("feed.moderate")) throw new DomainError("SCOPE_DENIED", "Chỉ người quản lý cộng đồng được duyệt thành viên");
        const row = (await ctx.q<{ status: string }>("SELECT status FROM community_members WHERE community_id = $1 AND member_id = $2", [c.id, mid]))[0];
        if (!row) throw new DomainError("NOT_FOUND");
        if (row.status !== "pending") throw new DomainError("ALREADY_DECIDED", "Yêu cầu tham gia đã được xử lý");
        await ctx.tx(async (q) => {
          if (decision === "approve") await q.query("UPDATE community_members SET status = 'active', joined_at = $3 WHERE community_id = $1 AND member_id = $2 AND status = 'pending'", [c.id, mid, ctx.nowIso()]);
          else await q.query("DELETE FROM community_members WHERE community_id = $1 AND member_id = $2 AND status = 'pending'", [c.id, mid]);
          await ctx.audit(q, { action: `community.member_${decision}`, object_type: "community", object_id: c.id, summary: `${decision === "approve" ? "Duyệt" : "Từ chối"} yêu cầu tham gia cộng đồng "${c.name}" của ${mid}` });
          await notify(q, { tenant_id: ctx.tenant.id, member_ids: [mid], category: "system", kind: `community.join_${decision}d`, title: decision === "approve" ? `Bạn đã được duyệt vào cộng đồng ${c.name}` : `Yêu cầu tham gia cộng đồng ${c.name} chưa được duyệt`, link: `/communities?community=${c.id}`, object_type: "community", object_id: c.id, actor_member_id: ctx.member.id, dedupe_key: `community_join_${decision}:${c.id}:${mid}:${ctx.nowIso()}`, at: ctx.nowIso() });
        });
        return { status: 200, body: { data: { id: c.id, member_id: mid, status: decision === "approve" ? "active" : null }, meta: ctx.meta() } };
      }, { required: true })
    );
  }

  // ---------------------------------------------------------------- Ghi nhận đồng nghiệp

  /** Ghi nhận nổi bật trong tháng (nhiều lượt cổ vũ nhất), danh sách và tổng. Không quy đổi thành điểm KPI. */
  app.get("/api/v1/recognitions", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("feed.read");
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30) }).parse(req.query ?? {});
    const items = await recognitionViews(ctx, await loadRecognitions(ctx, "true", [], limit));
    const monthStart = `${ctx.today().slice(0, 7)}-01`;
    const total = (await ctx.q<{ n: number; month: number }>("SELECT count(*)::int AS n, count(*) FILTER (WHERE r.created_at >= $1::date)::int AS month FROM recognitions r LEFT JOIN posts p ON p.id = r.post_id WHERE p.id IS NULL OR p.status = 'published'", [monthStart]))[0];
    const thisMonth = items.filter((r) => (r.created_at ?? "") >= monthStart);
    const featured = [...(thisMonth.length ? thisMonth : items)].sort((a, b) => b.cheers - a.cheers || String(b.created_at).localeCompare(String(a.created_at)))[0] ?? null;
    return sendOk(reply, { featured, items, total: total?.n ?? 0, this_month: total?.month ?? 0, culture_values: ctx.setting("culture_values", []), note: "Ghi nhận không được quy đổi thành điểm KPI hay kết quả đánh giá." }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/recognitions", async (req, reply) =>
    withIdempotency(req, reply, "POST /recognitions", async () => {
      const ctx = req.ctx;
      ctx.require("feed.post");
      const values = ctx.setting("culture_values", []);
      const body = z.strictObject({ to_member_id: z.string().max(80), contribution: z.string().trim().min(10, "Mô tả đóng góp cụ thể ít nhất 10 ký tự").max(1000), culture_value: z.string().trim().min(1).max(100) }).parse(req.body ?? {});
      if (!values.includes(body.culture_value)) throw new DomainError("VALIDATION_FAILED", "Giá trị văn hoá không thuộc danh mục của doanh nghiệp", { fieldErrors: { culture_value: "Chọn trong danh mục" } });
      if (body.to_member_id === ctx.member.id) throw new DomainError("VALIDATION_FAILED", "Không tự gửi ghi nhận cho chính mình", { fieldErrors: { to_member_id: "Chọn đồng nghiệp khác" } });
      const to = (await membersLite(ctx, [body.to_member_id])).get(body.to_member_id);
      if (!to || to.kind !== "employee") throw new DomainError("NOT_FOUND", "Không tìm thấy đồng nghiệp", { fieldErrors: { to_member_id: "Không hợp lệ" } });
      if (to.status !== "active") throw new DomainError("MEMBER_INACTIVE", "Đồng nghiệp đã nghỉ việc hoặc bị khoá");
      const recId = newId("rec");
      const postId = newId("post");
      const now = ctx.nowIso();
      const title = `Ghi nhận dành cho ${to.display_name}${to.department_name ? ` - ${to.department_name}` : ""}`;
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO recognitions (id, tenant_id, from_member_id, to_member_id, contribution, culture_value, post_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [recId, ctx.tenant.id, ctx.member.id, to.id, body.contribution, body.culture_value, postId, now]);
        // Bài ghi nhận hiển thị toàn công ty (nội dung có cấu trúc: người nhận, đóng góp, giá trị văn hoá)
        await q.query(
          `INSERT INTO posts (id, tenant_id, author_member_id, kind, title, body, audience_type, audience_ids, audience_label, recognition_id, allow_comments, status, published_at, created_at, updated_at, version, search_text)
           VALUES ($1,$2,$3,'recognition',$4,$5,'company',ARRAY[]::text[],'Toàn công ty',$6,true,'published',$7,$7,$7,1,$8)`,
          [postId, ctx.tenant.id, ctx.member.id, title, body.contribution, recId, now, searchText(title, body.contribution, body.culture_value)]
        );
        await ctx.audit(q, { action: "recognition.create", object_type: "recognition", object_id: recId, summary: `Ghi nhận ${to.display_name} (${body.culture_value}); không quy đổi thành điểm KPI` });
        await ctx.outbox(q, { aggregate_type: "recognition", aggregate_id: recId, type: "recognition.created", payload: { recognition_id: recId, post_id: postId } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [to.id], category: "mention", kind: "recognition.received", title: `${ctx.member.display_name} đã gửi lời ghi nhận cho bạn`, body: body.culture_value, link: `/feed/${postId}`, object_type: "post", object_id: postId, actor_member_id: ctx.member.id, dedupe_key: `recognition:${recId}`, at: now });
      });
      const [view] = await recognitionViews(ctx, await loadRecognitions(ctx, "r.id = $2", [recId], 1));
      return { status: 201, body: { data: view, meta: ctx.meta() } };
    }, { required: true })
  );

  for (const method of ["post", "delete"] as const) {
    app[method]("/api/v1/recognitions/:id/cheer", async (req, reply) =>
      withIdempotency(req, reply, `${method.toUpperCase()} /recognitions/:id/cheer`, async () => {
        const ctx = req.ctx;
        ctx.require("feed.read");
        const rec = (await loadRecognitions(ctx, "r.id = $2", [(req.params as any).id], 1))[0];
        if (!rec) throw new DomainError("NOT_FOUND");
        await ctx.tx((q) =>
          method === "post"
            ? q.query("INSERT INTO recognition_cheers (tenant_id, recognition_id, member_id, created_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [ctx.tenant.id, rec.id, ctx.member.id, ctx.nowIso()])
            : q.query("DELETE FROM recognition_cheers WHERE recognition_id = $1 AND member_id = $2", [rec.id, ctx.member.id])
        );
        const [view] = await recognitionViews(ctx, await loadRecognitions(ctx, "r.id = $2", [rec.id], 1));
        return { status: 200, body: { data: view, meta: ctx.meta() } };
      }, { required: true })
    );
  }
}
