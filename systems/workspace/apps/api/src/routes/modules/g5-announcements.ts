/**
 * G5 thông báo bắt buộc (đặc tả mục 11, AC08):
 * - Người nhận chốt khi phát hành (announcement_recipients), hạn xác nhận, phiên bản; sửa nội dung quan trọng tạo phiên bản mới.
 * - Phiên bản yêu cầu xác nhận lại: xác nhận phiên bản cũ KHÔNG được tính.
 * - Lượt xem (announcement_views) và xác nhận (announcement_acks) đo riêng: mở trang KHÔNG suy diễn là đã xác nhận.
 * - Danh sách xác nhận theo phạm vi: người phát hành / announcement.manage thấy toàn bộ; trưởng nhóm chỉ thấy người mình quản lý trực tiếp; nhân viên 403.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { newId, searchText } from "@taki/domain";
import { sendOk, iso } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, membersLite, lite } from "../../lib/common";
import { announcementReadable, directReports, fileReadable, requireConversationPost, type FileRow } from "../../lib/access";
import { registerCardResolver, type CardView } from "../../lib/cards";
import { emitCardUpdated, postCard } from "../../lib/messages";
import { notify } from "../../lib/notify";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";
import { assertAudienceAllowed, audienceInfo, type AudienceType } from "./g5-lib";

const COMPANY_CHANNEL = "cv_toan_cong_ty";

interface AnnRow { id: string; title: string; issuer_department_id: string | null; issuer_member_id: string; current_version_no: number; audience_type: AudienceType; audience_ids: string[]; audience_label: string; ack_deadline: string | null; status: string; post_id: string | null; published_at: string | null; created_at: string; updated_at: string; version: number; department_name: string | null }
interface VersionRow { version_no: number; body: string; changes: string[]; file_ids: string[]; requires_reack: boolean; created_by: string; created_at: string }

async function loadAnn(ctx: Ctx, id: string): Promise<AnnRow | null> {
  return (await ctx.q<AnnRow>("SELECT a.*, d.name AS department_name FROM announcements a LEFT JOIN departments d ON d.id = a.issuer_department_id WHERE a.id = $1", [id]))[0] ?? null;
}

async function loadVersions(ctx: Ctx, id: string): Promise<VersionRow[]> {
  const rows = await ctx.q<VersionRow & { changes: unknown }>("SELECT version_no, body, changes, file_ids, requires_reack, created_by, created_at FROM announcement_versions WHERE announcement_id = $1 ORDER BY version_no", [id]);
  return rows.map((r) => ({ ...r, changes: Array.isArray(r.changes) ? (r.changes as string[]) : typeof r.changes === "string" ? JSON.parse(r.changes) : [] }));
}

/** Phiên bản mốc xác nhận: phiên bản gần nhất (≤ hiện hành) yêu cầu xác nhận lại; xác nhận từ mốc này trở đi mới được tính. */
export function ackBaseline(versions: { version_no: number; requires_reack: boolean }[], current: number): number {
  let base = 1;
  for (const v of versions) if (v.version_no <= current && (v.requires_reack || v.version_no === 1)) base = Math.max(base, v.version_no);
  return base;
}

async function requireAnnRead(ctx: Ctx, id: string): Promise<AnnRow> {
  ctx.require("feed.read");
  const a = await loadAnn(ctx, id);
  if (!a || a.status === "draft" || !(await announcementReadable(ctx, id))) throw new DomainError("NOT_FOUND");
  return a;
}

function canManage(ctx: Ctx, a: AnnRow): boolean {
  return a.issuer_member_id === ctx.member.id || ctx.has("announcement.manage");
}

/** Phạm vi danh sách xác nhận của người xem: toàn bộ / người quản lý trực tiếp / không có quyền. */
async function statusScope(ctx: Ctx, a: AnnRow): Promise<{ scope: "all" | "direct_reports"; members: string[] } | null> {
  const recipients = (await ctx.q<{ member_id: string }>("SELECT member_id FROM announcement_recipients WHERE announcement_id = $1", [a.id])).map((r) => r.member_id);
  if (canManage(ctx, a)) return { scope: "all", members: recipients };
  if (ctx.has("performance.team")) {
    const reports = new Set(await directReports(ctx));
    return { scope: "direct_reports", members: recipients.filter((m) => reports.has(m)) };
  }
  return null;
}

async function myStatus(ctx: Ctx, a: AnnRow, baseline: number) {
  const recipient = (await ctx.q("SELECT 1 FROM announcement_recipients WHERE announcement_id = $1 AND member_id = $2", [a.id, ctx.member.id])).length > 0;
  const acks = await ctx.q<{ version_no: number; acked_at: string }>("SELECT version_no, acked_at FROM announcement_acks WHERE announcement_id = $1 AND member_id = $2 ORDER BY version_no DESC", [a.id, ctx.member.id]);
  const view = (await ctx.q<{ first_viewed_at: string }>("SELECT first_viewed_at FROM announcement_views WHERE announcement_id = $1 AND member_id = $2 AND version_no = $3", [a.id, ctx.member.id, a.current_version_no]))[0];
  const valid = acks.find((x) => Number(x.version_no) >= baseline) ?? null;
  const older = acks.find((x) => Number(x.version_no) < baseline) ?? null;
  return {
    recipient,
    acked: Boolean(valid),
    acked_version: valid ? Number(valid.version_no) : null,
    acked_at: valid ? iso(valid.acked_at) : null,
    previous_acked_version: !valid && older ? Number(older.version_no) : null,
    viewed_at: view ? iso(view.first_viewed_at) : null
  };
}

async function attachAnnFiles(ctx: Ctx, fileIds: string[]): Promise<FileRow[]> {
  if (!fileIds.length) return [];
  const rows = await ctx.q<FileRow>("SELECT * FROM files WHERE id = ANY($1)", [fileIds]);
  for (const id of fileIds) {
    const f = rows.find((r) => r.id === id);
    if (!f || !(await fileReadable(ctx, f))) throw new DomainError("NOT_FOUND", "Không tìm thấy tệp đính kèm", { fieldErrors: { file_ids: id } });
    if (f.status === "blocked") throw new DomainError("FILE_BLOCKED");
    if (f.status !== "ready" && f.owner_member_id !== ctx.member.id) throw new DomainError("FILE_NOT_READY");
  }
  return rows;
}

async function linkFiles(ctx: Ctx, q: Parameters<Parameters<Ctx["tx"]>[0]>[0], annId: string, files: FileRow[]) {
  for (const f of files) {
    if (f.owner_member_id === ctx.member.id && f.context_type === "announcement" && !f.context_id) await q.query("UPDATE files SET context_id = $2 WHERE id = $1 AND context_id IS NULL", [f.id, annId]);
    else if (!(f.context_type === "announcement" && f.context_id === annId)) await q.query("INSERT INTO file_refs (id, tenant_id, file_id, target_type, target_id, shared_by, mode, created_at) VALUES ($1,$2,$3,'announcement',$4,$5,'reference',$6)", [newId("frf"), ctx.tenant.id, f.id, annId, ctx.member.id, ctx.nowIso()]);
  }
}

// ---------------------------------------------------------------- Thẻ thông báo trong chat

registerCardResolver("announcement", async (ctx, ids) => {
  const out = new Map<string, CardView | null>();
  for (const id of ids) {
    const a = await loadAnn(ctx, id);
    if (!a || a.status === "draft" || ctx.isGuest || !(await announcementReadable(ctx, id))) {
      out.set(id, null);
      continue;
    }
    const versions = await loadVersions(ctx, id);
    const base = ackBaseline(versions, a.current_version_no);
    const me = await myStatus(ctx, a, base);
    const overdue = Boolean(a.ack_deadline && Date.parse(a.ack_deadline) < ctx.now().getTime());
    const issuer = (await membersLite(ctx, [a.issuer_member_id])).get(a.issuer_member_id) ?? null;
    const status = !me.recipient ? "info" : me.acked ? "acked" : overdue ? "overdue" : "pending";
    out.set(id, {
      type: "announcement",
      object_id: id,
      version: Number(a.current_version_no),
      code: `Phiên bản ${a.current_version_no}`,
      title: `${a.title} - Phiên bản ${a.current_version_no}`,
      subtitle: a.department_name ? (/^(Ban|Phòng)\s/.test(a.department_name) ? a.department_name : `Phòng ${a.department_name}`) : null,
      status,
      status_label: status === "acked" ? `Đã xác nhận phiên bản ${me.acked_version}` : status === "overdue" ? "Quá hạn xác nhận" : status === "pending" ? "Chờ bạn xác nhận" : "Thông báo bắt buộc",
      status_tone: status === "acked" ? "success" : status === "overdue" ? "danger" : status === "pending" ? "warning" : "info",
      owner: issuer,
      fields: [
        { label: "Hạn xác nhận", value: a.ack_deadline ? new Intl.DateTimeFormat("vi-VN", { timeZone: ctx.member.timezone || "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit", year: "numeric", hour12: false }).format(new Date(a.ack_deadline)) : "Không đặt hạn", tone: overdue && !me.acked ? "danger" : undefined, icon: "clock" },
        { label: "Đối tượng", value: a.audience_label, icon: "users" }
      ],
      notice: me.previous_acked_version ? `Bạn đã xác nhận phiên bản ${me.previous_acked_version}; phiên bản ${a.current_version_no} yêu cầu xác nhận lại.` : "Xác nhận chỉ được ghi khi bạn bấm nút trong trang chi tiết, không suy diễn từ việc xem.",
      actions: [
        ...(me.recipient && !me.acked ? [{ key: "ack", label: "Đã đọc và xác nhận", tone: "primary" as const, method: "POST" as const, endpoint: `/api/v1/announcements/${id}/ack`, href: `/announcements/${id}` }] : []),
        { key: "policy", label: "Xem chính sách", tone: "secondary" as const, method: "POST" as const, endpoint: `/api/v1/announcements/${id}`, href: `/announcements/${id}#noi-dung` }
      ],
      link: `/announcements/${id}`
    });
  }
  return out;
});

export async function registerAnnouncementRoutes(app: FastifyInstance, _deps: ServerDeps) {
  /** Thông báo bắt buộc của tôi chưa xác nhận phiên bản hiện hành (vùng riêng trên bảng tin). */
  app.get("/api/v1/announcements/pending", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("feed.read");
    const rows = await ctx.q<AnnRow & { version_created_at: string; base: number; viewed: boolean }>(
      `SELECT a.*, d.name AS department_name, v.created_at AS version_created_at,
              (SELECT max(x.version_no) FROM announcement_versions x WHERE x.announcement_id = a.id AND x.version_no <= a.current_version_no AND (x.requires_reack OR x.version_no = 1)) AS base,
              EXISTS (SELECT 1 FROM announcement_views w WHERE w.announcement_id = a.id AND w.member_id = $1 AND w.version_no = a.current_version_no) AS viewed
       FROM announcements a JOIN announcement_recipients r ON r.announcement_id = a.id AND r.member_id = $1
       LEFT JOIN departments d ON d.id = a.issuer_department_id
       LEFT JOIN announcement_versions v ON v.announcement_id = a.id AND v.version_no = a.current_version_no
       WHERE a.status = 'published'
         AND NOT EXISTS (SELECT 1 FROM announcement_acks k WHERE k.announcement_id = a.id AND k.member_id = $1 AND k.version_no >= COALESCE((SELECT max(x.version_no) FROM announcement_versions x WHERE x.announcement_id = a.id AND x.version_no <= a.current_version_no AND (x.requires_reack OR x.version_no = 1)), 1))
       ORDER BY a.ack_deadline NULLS LAST, a.updated_at DESC`,
      [ctx.member.id]
    );
    const now = ctx.now().getTime();
    return sendOk(
      reply,
      rows.map((a) => ({ id: a.id, title: a.title, display_title: `${a.title} - Phiên bản ${a.current_version_no}`, version_no: Number(a.current_version_no), issuer_department: a.department_name, published_at: iso(a.version_created_at ?? a.updated_at), ack_deadline: iso(a.ack_deadline), overdue: Boolean(a.ack_deadline && Date.parse(String(iso(a.ack_deadline))) < now), viewed: a.viewed })),
      ctx.meta({ as_of: ctx.nowIso() })
    );
  });

  /** Chi tiết bản hiện hành; ghi lượt xem (KHÔNG suy diễn xác nhận). */
  app.get("/api/v1/announcements/:id", async (req, reply) => {
    const ctx = req.ctx;
    const a = await requireAnnRead(ctx, (req.params as any).id);
    const versions = await loadVersions(ctx, a.id);
    const cur = versions.find((v) => v.version_no === Number(a.current_version_no)) ?? versions[versions.length - 1];
    const base = ackBaseline(versions, a.current_version_no);
    const recipient = (await ctx.q("SELECT 1 FROM announcement_recipients WHERE announcement_id = $1 AND member_id = $2", [a.id, ctx.member.id])).length > 0;
    if (recipient) await ctx.tx((q) => q.query("INSERT INTO announcement_views (tenant_id, announcement_id, version_no, member_id, first_viewed_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [ctx.tenant.id, a.id, a.current_version_no, ctx.member.id, ctx.nowIso()]));
    const me = await myStatus(ctx, a, base);
    const people = await membersLite(ctx, [a.issuer_member_id]);
    const scope = await statusScope(ctx, a);
    const total = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM announcement_recipients WHERE announcement_id = $1", [a.id]))[0]?.n ?? 0;
    const overdue = Boolean(a.ack_deadline && Date.parse(String(iso(a.ack_deadline))) < ctx.now().getTime());
    return sendOk(
      reply,
      {
        id: a.id,
        title: a.title,
        display_title: `${a.title} - Phiên bản ${a.current_version_no}`,
        version: Number(a.version),
        version_no: Number(a.current_version_no),
        baseline_version: base,
        requires_reack: Boolean(cur?.requires_reack),
        body: cur?.body ?? "",
        changes: cur?.changes ?? [],
        file_ids: cur?.file_ids ?? [],
        versions: versions.map((v) => ({ version_no: v.version_no, created_at: iso(v.created_at), requires_reack: v.requires_reack, changes_count: v.changes.length })),
        issuer: lite(people, a.issuer_member_id),
        issuer_department: a.department_name,
        published_at: iso(cur?.created_at ?? a.published_at),
        first_published_at: iso(a.published_at),
        ack_deadline: iso(a.ack_deadline),
        overdue,
        status: a.status,
        audience: { type: a.audience_type, ids: a.audience_ids, label: a.audience_label, count: total },
        me: { ...me, viewed_at: me.viewed_at ?? (recipient ? ctx.nowIso() : null) },
        can: {
          ack: me.recipient && !me.acked && a.status === "published",
          ack_disabled_reason: !me.recipient ? "Bạn không thuộc danh sách người nhận thông báo này" : me.acked ? `Bạn đã xác nhận phiên bản ${me.acked_version}` : a.status !== "published" ? "Thông báo đã đóng" : null,
          view_status: Boolean(scope),
          status_scope: scope?.scope ?? null,
          manage: canManage(ctx, a),
          remind: Boolean(scope)
        }
      },
      ctx.meta({ as_of: ctx.nowIso(), warnings: ["Lượt xem và xác nhận được đo riêng: mở trang không được tính là đã xác nhận."] })
    );
  });

  /** Xác nhận đã đọc: nút rõ ràng, chỉ phiên bản hiện hành (AC08). */
  app.post("/api/v1/announcements/:id/ack", async (req, reply) =>
    withIdempotency(req, reply, "POST /announcements/:id/ack", async () => {
      const ctx = req.ctx;
      const a = await requireAnnRead(ctx, (req.params as any).id);
      const body = z.strictObject({ version_no: z.number().int().min(1).optional(), expected_version: z.number().int().optional() }).parse(req.body ?? {});
      const versionNo = body.version_no ?? body.expected_version;
      if (!versionNo) throw new DomainError("VALIDATION_FAILED", "Thiếu phiên bản cần xác nhận", { fieldErrors: { version_no: "Bắt buộc" } });
      if (a.status !== "published") throw new DomainError("CONFLICT", "Thông báo đã đóng");
      const recipient = (await ctx.q("SELECT 1 FROM announcement_recipients WHERE announcement_id = $1 AND member_id = $2", [a.id, ctx.member.id])).length > 0;
      if (!recipient) throw new DomainError("CONFLICT", "Bạn không thuộc danh sách người nhận thông báo này");
      if (Number(versionNo) !== Number(a.current_version_no)) throw new DomainError("VERSION_CONFLICT", `Thông báo đã có phiên bản ${a.current_version_no}. Đọc phiên bản mới trước khi xác nhận.`, { currentVersion: Number(a.current_version_no), context: { current_version_no: Number(a.current_version_no) } });
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO announcement_views (tenant_id, announcement_id, version_no, member_id, first_viewed_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [ctx.tenant.id, a.id, a.current_version_no, ctx.member.id, now]);
        const r = await q.query("INSERT INTO announcement_acks (tenant_id, announcement_id, version_no, member_id, acked_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING acked_at", [ctx.tenant.id, a.id, a.current_version_no, ctx.member.id, now]);
        if (r.rows.length) {
          await ctx.audit(q, { action: "announcement.ack", object_type: "announcement", object_id: a.id, summary: `Xác nhận đã đọc "${a.title}" phiên bản ${a.current_version_no}` });
          await ctx.outbox(q, { aggregate_type: "announcement", aggregate_id: a.id, aggregate_version: Number(a.current_version_no), type: "announcement.acknowledged", payload: { announcement_id: a.id, version_no: Number(a.current_version_no) } });
        }
      });
      const versions = await loadVersions(ctx, a.id);
      const me = await myStatus(ctx, a, ackBaseline(versions, a.current_version_no));
      ctx.emit({ to: [ctx.member.id], type: "card.updated", data: { card_type: "announcement", object_id: a.id, version: Number(a.current_version_no) } });
      return { status: 200, body: { data: { id: a.id, version_no: Number(a.current_version_no), ...me }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Tình trạng xác nhận theo phạm vi của người xem. */
  app.get("/api/v1/announcements/:id/status", async (req, reply) => {
    const ctx = req.ctx;
    const a = await requireAnnRead(ctx, (req.params as any).id);
    const scope = await statusScope(ctx, a);
    if (!scope) throw new DomainError("SCOPE_DENIED", "Chỉ người phát hành, người quản lý thông báo hoặc trưởng nhóm (với người mình quản lý trực tiếp) xem được danh sách xác nhận");
    const { filter } = z.object({ filter: z.enum(["all", "acked", "not_acked"]).default("all") }).parse(req.query ?? {});
    const versions = await loadVersions(ctx, a.id);
    const base = ackBaseline(versions, a.current_version_no);
    const acks = await ctx.q<{ member_id: string; acked_at: string; version_no: number }>("SELECT DISTINCT ON (member_id) member_id, acked_at, version_no FROM announcement_acks WHERE announcement_id = $1 AND version_no >= $2 AND member_id = ANY($3) ORDER BY member_id, version_no DESC", [a.id, base, scope.members]);
    const views = await ctx.q<{ member_id: string; first_viewed_at: string }>("SELECT member_id, first_viewed_at FROM announcement_views WHERE announcement_id = $1 AND version_no = $2 AND member_id = ANY($3)", [a.id, a.current_version_no, scope.members]);
    const people = await membersLite(ctx, scope.members);
    const rows = scope.members.map((m) => {
      const ack = acks.find((x) => x.member_id === m);
      const view = views.find((x) => x.member_id === m);
      const p = lite(people, m);
      return { member: p, department: p?.department_name ?? null, acked: Boolean(ack), acked_at: ack ? iso(ack.acked_at) : null, viewed_at: view ? iso(view.first_viewed_at) : null };
    });
    const acked = rows.filter((r) => r.acked).length;
    const byDept = new Map<string, { department: string; total: number; acked: number }>();
    for (const r of rows) {
      const k = r.department ?? "Khác";
      const d = byDept.get(k) ?? { department: k, total: 0, acked: 0 };
      d.total++;
      if (r.acked) d.acked++;
      byDept.set(k, d);
    }
    const list = rows
      .filter((r) => (filter === "acked" ? r.acked : filter === "not_acked" ? !r.acked : true))
      .sort((x, y) => Number(x.acked) - Number(y.acked) || String(x.member?.display_name ?? "").localeCompare(String(y.member?.display_name ?? ""), "vi"));
    return sendOk(
      reply,
      {
        scope: scope.scope,
        scope_label: scope.scope === "all" ? "Toàn bộ người nhận" : "Người bạn quản lý trực tiếp",
        version_no: Number(a.current_version_no),
        baseline_version: base,
        total: rows.length,
        acked,
        not_acked: rows.length - acked,
        viewed_not_acked: rows.filter((r) => !r.acked && r.viewed_at).length,
        pct: rows.length ? acked / rows.length : null,
        ack_deadline: iso(a.ack_deadline),
        by_department: scope.scope === "all" ? [...byDept.values()].sort((x, y) => x.department.localeCompare(y.department, "vi")) : [],
        members: list
      },
      ctx.meta({ as_of: ctx.nowIso(), warnings: rows.length ? [] : ["Không có người nhận trong phạm vi của bạn"] })
    );
  });

  /** Phát hành thông báo bắt buộc: chốt người nhận theo đối tượng; có thể phát thẻ vào kênh Toàn công ty. */
  app.post("/api/v1/announcements", async (req, reply) =>
    withIdempotency(req, reply, "POST /announcements", async () => {
      const ctx = req.ctx;
      ctx.require("announcement.manage");
      const body = z.strictObject({
        title: z.string().trim().min(5, "Tiêu đề ít nhất 5 ký tự").max(200),
        body: z.string().trim().min(10, "Nội dung ít nhất 10 ký tự").max(20000),
        changes: z.array(z.string().trim().min(1).max(300)).max(20).default([]),
        file_ids: z.array(z.string().max(80)).max(10).default([]),
        audience: z.strictObject({ type: z.enum(["company", "department", "members"]), ids: z.array(z.string().max(80)).max(500).default([]) }),
        ack_deadline: z.string().max(40).refine((v) => !Number.isNaN(Date.parse(v)), "Thời điểm không hợp lệ").nullable().optional(),
        post_card_to_company: z.boolean().default(false)
      }).parse(req.body ?? {});
      if (body.ack_deadline && Date.parse(body.ack_deadline) <= ctx.now().getTime()) throw new DomainError("VALIDATION_FAILED", "Hạn xác nhận phải ở tương lai", { fieldErrors: { ack_deadline: "Phải sau thời điểm hiện tại" } });
      const type = body.audience.type as AudienceType;
      const ids = type === "company" ? [] : [...new Set(body.audience.ids)];
      if (type !== "company") await assertAudienceAllowed(ctx, type, ids).catch((e) => { if ((e as DomainError).code === "SCOPE_DENIED") return; throw e; });
      const aud = await audienceInfo(ctx, type, ids);
      if (!aud.count) throw new DomainError("VALIDATION_FAILED", "Đối tượng nhận không có ai", { fieldErrors: { "audience.ids": "Không có người nhận" } });
      const files = await attachAnnFiles(ctx, body.file_ids);
      if (body.post_card_to_company) await requireConversationPost(ctx, COMPANY_CHANNEL);
      const id = newId("ann");
      const now = ctx.nowIso();
      const label = type === "company" ? "Toàn bộ nhân viên" : aud.label;
      await ctx.tx(async (q) => {
        await q.query(
          "INSERT INTO announcements (id, tenant_id, title, issuer_department_id, issuer_member_id, current_version_no, audience_type, audience_ids, audience_label, ack_deadline, status, published_at, created_at, updated_at, version, search_text) VALUES ($1,$2,$3,$4,$5,1,$6,$7,$8,$9,'published',$10,$10,$10,1,$11)",
          [id, ctx.tenant.id, body.title, ctx.member.department_id, ctx.member.id, type, ids, label, body.ack_deadline ? new Date(Date.parse(body.ack_deadline)).toISOString() : null, now, searchText(body.title, body.body)]
        );
        await q.query("INSERT INTO announcement_versions (id, tenant_id, announcement_id, version_no, body, changes, file_ids, requires_reack, created_by, created_at) VALUES ($1,$2,$3,1,$4,$5,$6,true,$7,$8)", [newId("annv"), ctx.tenant.id, id, body.body, JSON.stringify(body.changes), body.file_ids, ctx.member.id, now]);
        for (let i = 0; i < aud.member_ids.length; i += 500) {
          const chunk = aud.member_ids.slice(i, i + 500);
          await q.query("INSERT INTO announcement_recipients (tenant_id, announcement_id, member_id) SELECT $1, $2, unnest($3::text[]) ON CONFLICT DO NOTHING", [ctx.tenant.id, id, chunk]);
        }
        await linkFiles(ctx, q, id, files);
        await ctx.audit(q, { action: "announcement.publish", object_type: "announcement", object_id: id, summary: `Phát hành thông báo bắt buộc "${body.title}" cho ${label} (${aud.count} người)` });
        await ctx.outbox(q, { aggregate_type: "announcement", aggregate_id: id, aggregate_version: 1, type: "announcement.published", payload: { announcement_id: id, version_no: 1, recipients: aud.count } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: aud.member_ids, category: "announcement", kind: "announcement.published", title: `Thông báo bắt buộc: ${body.title}`, body: "Vui lòng đọc và xác nhận trước hạn", link: `/announcements/${id}`, object_type: "announcement", object_id: id, actor_member_id: ctx.member.id, priority: "high", dedupe_key: `ann:${id}:v1`, at: now });
        if (body.post_card_to_company) await postCard(ctx, q, COMPANY_CHANNEL, { type: "announcement", object_id: id, version: 1, body: body.title });
      });
      return { status: 201, body: { data: { id, version_no: 1, recipients: aud.count, audience_label: label }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Phiên bản mới (nội dung quan trọng): xác nhận cũ không tính cho phiên bản yêu cầu xác nhận lại. */
  app.post("/api/v1/announcements/:id/versions", async (req, reply) =>
    withIdempotency(req, reply, "POST /announcements/:id/versions", async () => {
      const ctx = req.ctx;
      const a = await requireAnnRead(ctx, (req.params as any).id);
      if (!canManage(ctx, a)) throw new DomainError("SCOPE_DENIED", "Chỉ người phát hành hoặc người quản lý thông báo được tạo phiên bản mới");
      const body = z.strictObject({
        body: z.string().trim().min(10, "Nội dung ít nhất 10 ký tự").max(20000),
        changes: z.array(z.string().trim().min(1).max(300)).min(1, "Liệt kê ít nhất một thay đổi").max(20),
        requires_reack: z.boolean().default(true),
        file_ids: z.array(z.string().max(80)).max(10).optional(),
        ack_deadline: z.string().max(40).refine((v) => !Number.isNaN(Date.parse(v)), "Thời điểm không hợp lệ").nullable().optional(),
        expected_version: z.number().int()
      }).parse(req.body ?? {});
      assertVersion(a.version, body.expected_version, "Thông báo");
      const versions = await loadVersions(ctx, a.id);
      const prev = versions[versions.length - 1];
      const fileIds = body.file_ids ?? prev?.file_ids ?? [];
      const files = body.file_ids ? await attachAnnFiles(ctx, body.file_ids) : [];
      const next = Number(a.current_version_no) + 1;
      const now = ctx.nowIso();
      const deadline = body.ack_deadline !== undefined ? (body.ack_deadline ? new Date(Date.parse(body.ack_deadline)).toISOString() : null) : iso(a.ack_deadline);
      const recipients = (await ctx.q<{ member_id: string }>("SELECT member_id FROM announcement_recipients WHERE announcement_id = $1", [a.id])).map((r) => r.member_id);
      await ctx.tx(async (q) => {
        const r = await q.query("UPDATE announcements SET current_version_no = $3, updated_at = $4, ack_deadline = $5, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version", [a.id, a.version, next, now, deadline]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Thông báo đã thay đổi, tải lại trước khi tạo phiên bản", { currentVersion: Number(a.version) + 1 });
        await q.query("INSERT INTO announcement_versions (id, tenant_id, announcement_id, version_no, body, changes, file_ids, requires_reack, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [newId("annv"), ctx.tenant.id, a.id, next, body.body, JSON.stringify(body.changes), fileIds, body.requires_reack, ctx.member.id, now]);
        await linkFiles(ctx, q, a.id, files);
        await ctx.audit(q, { action: "announcement.new_version", object_type: "announcement", object_id: a.id, summary: `Phát hành phiên bản ${next} của "${a.title}"${body.requires_reack ? " (yêu cầu xác nhận lại)" : ""}`, before: { version_no: a.current_version_no }, after: { version_no: next, requires_reack: body.requires_reack } });
        await ctx.outbox(q, { aggregate_type: "announcement", aggregate_id: a.id, aggregate_version: next, type: "announcement.version_published", payload: { announcement_id: a.id, version_no: next, requires_reack: body.requires_reack } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: recipients, category: "announcement", kind: "announcement.new_version", title: `${a.title} - Phiên bản ${next}`, body: body.requires_reack ? "Phiên bản mới yêu cầu xác nhận lại" : "Phiên bản mới (không cần xác nhận lại)", link: `/announcements/${a.id}`, object_type: "announcement", object_id: a.id, actor_member_id: ctx.member.id, priority: body.requires_reack ? "high" : "normal", dedupe_key: `ann:${a.id}:v${next}`, at: now });
      });
      await emitCardUpdated(ctx, "announcement", a.id, next);
      return { status: 201, body: { data: { id: a.id, version_no: next, requires_reack: body.requires_reack, version: Number(a.version) + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Nhắc người chưa xác nhận trong phạm vi của người gửi (chống lặp theo ngày). */
  app.post("/api/v1/announcements/:id/remind", async (req, reply) =>
    withIdempotency(req, reply, "POST /announcements/:id/remind", async () => {
      const ctx = req.ctx;
      const a = await requireAnnRead(ctx, (req.params as any).id);
      const scope = await statusScope(ctx, a);
      if (!scope) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền nhắc người nhận thông báo này");
      const versions = await loadVersions(ctx, a.id);
      const base = ackBaseline(versions, a.current_version_no);
      const acked = new Set((await ctx.q<{ member_id: string }>("SELECT DISTINCT member_id FROM announcement_acks WHERE announcement_id = $1 AND version_no >= $2", [a.id, base])).map((r) => r.member_id));
      const targets = scope.members.filter((m) => !acked.has(m) && m !== ctx.member.id);
      const today = ctx.today();
      const sent = await ctx.tx(async (q) => {
        const ids = await notify(q, { tenant_id: ctx.tenant.id, member_ids: targets, category: "announcement", kind: "announcement.remind", title: `Nhắc xác nhận: ${a.title} - Phiên bản ${a.current_version_no}`, body: a.ack_deadline ? "Vui lòng đọc và xác nhận trước hạn" : "Vui lòng đọc và xác nhận", link: `/announcements/${a.id}`, object_type: "announcement", object_id: a.id, actor_member_id: ctx.member.id, priority: "high", dedupe_key: `ann_remind:${a.id}:v${a.current_version_no}:${today}`, at: ctx.nowIso() });
        await ctx.audit(q, { action: "announcement.remind", object_type: "announcement", object_id: a.id, summary: `Nhắc ${ids.length}/${targets.length} người chưa xác nhận "${a.title}" phiên bản ${a.current_version_no} (${scope.scope === "all" ? "toàn bộ" : "người quản lý trực tiếp"})` });
        return ids.length;
      });
      return { status: 200, body: { data: { reminded: sent, not_acked: targets.length, already_reminded_today: targets.length - sent, scope: scope.scope }, meta: ctx.meta() } };
    }, { required: true })
  );
}
