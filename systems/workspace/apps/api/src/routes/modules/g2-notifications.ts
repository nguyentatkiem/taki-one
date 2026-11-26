/**
 * G2 · Trung tâm thông báo (M10, M38, đặc tả mục 2, 15): nhóm Nhắc đến tôi, Công việc, Phê duyệt, Lịch, Hệ thống
 * (+ thông báo bắt buộc). Đọc/chưa đọc, tạm hoãn, đánh dấu tất cả, mở đúng đối tượng.
 * Mỗi mục kiểm tra lại quyền đối tượng khi trả về: mất quyền → tiêu đề chung, ẩn nội dung, không có nút hành động.
 * Phê duyệt/Từ chối: UI mở chi tiết GET /api/v1/approvals/:id (G3) rồi gọi POST /api/v1/approvals/:id/decide; nút ở đây chỉ mô tả hành động.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { localParts, localToUtc, addDays } from "@taki/domain";
import { iso, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { conversationAccess, objectReadable } from "../../lib/access";
import { lite, membersLite } from "../../lib/common";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";

export const NOTIFICATION_CATS = ["mention", "task", "approval", "calendar", "system", "announcement"] as const;
type Cat = (typeof NOTIFICATION_CATS)[number];
const CAT_LABEL: Record<Cat, string> = { mention: "Nhắc đến tôi", task: "Công việc", approval: "Phê duyệt", calendar: "Lịch", system: "Hệ thống", announcement: "Thông báo bắt buộc" };
/** Tiêu đề chung khi người nhận không còn quyền xem đối tượng (không lộ tên tài liệu, nhóm, công việc). */
const GENERIC_TITLE: Record<Cat, string> = {
  mention: "Bạn được nhắc đến trong một cuộc trò chuyện",
  task: "Có cập nhật về một công việc",
  approval: "Có cập nhật về một yêu cầu phê duyệt",
  calendar: "Có cập nhật về một lịch họp",
  system: "Có cập nhật về một nội dung",
  announcement: "Có cập nhật về một thông báo"
};
export const NO_ACCESS_BODY = "Bạn không còn quyền xem nội dung này";
const APPROVAL_STATE_LABEL: Record<string, string> = { pending: "Chờ duyệt", changes_requested: "Yêu cầu sửa", approved: "Đã duyệt", rejected: "Từ chối", withdrawn: "Đã rút", superseded: "Đã thay thế" };

interface NRow { id: string; member_id: string; category: Cat; kind: string; title: string; body: string | null; link: string | null; object_type: string | null; object_id: string | null; actor_member_id: string | null; priority: string; read_at: string | null; snoozed_until: string | null; acted_at: string | null; created_at: string }
interface ApprovalRow { id: string; code: string; state: string; approver_member_ids: string[]; requester_member_id: string; version: number; current_version_no: number }

/** Quyền đối tượng của thông báo (tin nhắn kiểm tra hội thoại + phạm vi lịch sử; còn lại dùng objectReadable). */
async function objectOk(ctx: Ctx, type: string | null, id: string | null): Promise<boolean> {
  if (!type || !id) return true;
  if (type === "message") {
    const m = (await ctx.q<{ conversation_id: string; seq: number; recalled_at: string | null }>("SELECT conversation_id, seq::int AS seq, recalled_at FROM messages WHERE id = $1", [id]))[0];
    if (!m || m.recalled_at) return false;
    const a = await conversationAccess(ctx, m.conversation_id);
    return Boolean(a?.canRead && m.seq >= a.minSeq);
  }
  return objectReadable(ctx, type, id);
}

function isActionable(n: NRow, approvals: Map<string, ApprovalRow>, me: string): boolean {
  if (n.acted_at) return false;
  if (n.category === "approval") {
    const a = n.object_type === "approval" && n.object_id ? approvals.get(n.object_id) : null;
    return Boolean(a && a.state === "pending" && a.approver_member_ids.includes(me));
  }
  if (n.category === "task" || n.category === "mention") return !n.read_at;
  if (n.category === "announcement") return !n.read_at && n.kind === "announcement.required";
  return false;
}

interface NAction { key: string; label: string; kind: "link" | "approval"; tone: "primary" | "secondary" | "danger"; href?: string | null; approval_id?: string; decision?: "approved" | "rejected" | "changes_requested"; requires_reason?: boolean }

function actionsFor(n: NRow, approvals: Map<string, ApprovalRow>, me: string): NAction[] {
  const href = n.link;
  switch (n.category) {
    case "mention":
      return href ? [{ key: "reply", label: "Trả lời", kind: "link", tone: "secondary", href }] : [];
    case "task":
      return href ? [{ key: "open_task", label: "Xem công việc", kind: "link", tone: "primary", href }] : [];
    case "calendar":
      return href ? [{ key: "open_calendar", label: "Xem lịch", kind: "link", tone: "primary", href }] : [];
    case "announcement":
      return href ? [{ key: "open_announcement", label: n.kind === "announcement.required" ? "Đọc và xác nhận" : "Xem thông báo", kind: "link", tone: "primary", href }] : [];
    case "approval": {
      const a = n.object_type === "approval" && n.object_id ? approvals.get(n.object_id) : null;
      if (a && a.state === "pending" && a.approver_member_ids.includes(me) && !n.acted_at) {
        return [
          { key: "approve", label: "Phê duyệt", kind: "approval", tone: "primary", approval_id: a.id, decision: "approved" },
          { key: "reject", label: "Từ chối", kind: "approval", tone: "secondary", approval_id: a.id, decision: "rejected", requires_reason: true },
          { key: "changes", label: "Yêu cầu sửa", kind: "approval", tone: "secondary", approval_id: a.id, decision: "changes_requested", requires_reason: true }
        ];
      }
      return href ? [{ key: "open", label: "Xem chi tiết", kind: "link", tone: "secondary", href }] : [];
    }
    default:
      return href ? [{ key: "open", label: "Xem", kind: "link", tone: "secondary", href }] : [];
  }
}

async function loadMine(ctx: Ctx, id: string): Promise<NRow> {
  const n = (await ctx.q<NRow>("SELECT * FROM notifications WHERE id = $1 AND member_id = $2", [id, ctx.member.id]))[0];
  if (!n) throw new DomainError("NOT_FOUND");
  return n;
}

async function countsFor(ctx: Ctx) {
  const rows = await ctx.q<{ category: Cat; unread: number; total: number }>(
    "SELECT category, count(*) FILTER (WHERE read_at IS NULL)::int AS unread, count(*)::int AS total FROM notifications WHERE member_id = $1 AND (snoozed_until IS NULL OR snoozed_until <= $2) GROUP BY category",
    [ctx.member.id, ctx.nowIso()]
  );
  const by = Object.fromEntries(NOTIFICATION_CATS.map((c) => [c, { label: CAT_LABEL[c], unread: 0, total: 0 }])) as Record<Cat, { label: string; unread: number; total: number }>;
  for (const r of rows) if (by[r.category]) by[r.category] = { label: CAT_LABEL[r.category], unread: r.unread, total: r.total };
  return by;
}

function emitChanged(ctx: Ctx, data: Record<string, unknown>) {
  ctx.emit({ to: [ctx.member.id], type: "notification.updated", data });
  ctx.emit({ to: [ctx.member.id], type: "badge.changed", data: { kind: "notifications" } });
}

export async function registerNotifications(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/notifications", async (req, reply) => {
    const ctx = req.ctx;
    const qp = z.object({ category: z.enum(NOTIFICATION_CATS).optional(), state: z.enum(["unread", "all", "actionable", "read", "snoozed"]).default("all"), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(100).optional() }).parse(req.query ?? {});
    const now = ctx.nowIso();
    const rows = await ctx.q<NRow>(
      `SELECT * FROM notifications WHERE member_id = $1 AND ${qp.state === "snoozed" ? "snoozed_until > $2" : "(snoozed_until IS NULL OR snoozed_until <= $2)"} ORDER BY created_at DESC LIMIT 500`,
      [ctx.member.id, now]
    );
    const apprIds = [...new Set(rows.filter((r) => r.object_type === "approval" && r.object_id).map((r) => r.object_id!))];
    const approvals = new Map((apprIds.length ? await ctx.q<ApprovalRow>("SELECT id, code, state, approver_member_ids, requester_member_id, version, current_version_no FROM approval_requests WHERE id = ANY($1)", [apprIds]) : []).map((a) => [a.id, a]));
    const me = ctx.member.id;
    // Quyền đối tượng kiểm tra lại mỗi lần (có bộ nhớ trong request, không lưu giữa các request)
    const okCache = new Map<string, boolean>();
    const okOf = async (n: NRow) => {
      const key = `${n.object_type}:${n.object_id}`;
      if (!okCache.has(key)) okCache.set(key, await objectOk(ctx, n.object_type, n.object_id));
      return okCache.get(key)!;
    };
    const actionableIds = new Set<string>();
    for (const r of rows) if (isActionable(r, approvals, me) && (await okOf(r))) actionableIds.add(r.id);
    const inCat = qp.category ? rows.filter((r) => r.category === qp.category) : rows;
    const filtered = inCat.filter((r) => (qp.state === "unread" ? !r.read_at : qp.state === "read" ? Boolean(r.read_at) : qp.state === "actionable" ? actionableIds.has(r.id) : true));
    const { items, page } = pageOf(filtered, qp.cursor, qp.limit ?? 30, `ntf:${me}:${qp.category ?? "all"}:${qp.state}`);
    const map = await membersLite(ctx, items.map((r) => r.actor_member_id));
    const out = [];
    for (const n of items) {
      const ok = await okOf(n);
      const a = n.object_type === "approval" && n.object_id ? approvals.get(n.object_id) : null;
      out.push({
        id: n.id, category: n.category, category_label: CAT_LABEL[n.category] ?? n.category, kind: n.kind, priority: n.priority,
        title: ok ? n.title : GENERIC_TITLE[n.category] ?? "Có cập nhật mới", body: ok ? n.body : NO_ACCESS_BODY, link: ok ? n.link : null, restricted: !ok,
        actor: ok ? lite(map, n.actor_member_id) : null, object: ok && n.object_type ? { type: n.object_type, id: n.object_id } : null,
        created_at: iso(n.created_at), read: Boolean(n.read_at), read_at: iso(n.read_at), acted_at: iso(n.acted_at), snoozed_until: iso(n.snoozed_until),
        actionable: actionableIds.has(n.id), actions: ok ? actionsFor(n, approvals, me) : [],
        approval: ok && a ? { id: a.id, code: a.code, state: a.state, state_label: APPROVAL_STATE_LABEL[a.state] ?? a.state, version: Number(a.version), version_no: a.current_version_no } : null
      });
    }
    const categories = await countsFor(ctx);
    const unread = Object.values(categories).reduce((s, c) => s + c.unread, 0);
    const snoozed = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM notifications WHERE member_id = $1 AND snoozed_until > $2", [me, now]))[0]?.n ?? 0;
    return sendOk(reply, {
      items: out,
      categories,
      totals: { all: rows.length, unread, read: rows.filter((r) => r.read_at).length, actionable: actionableIds.size, snoozed },
      filter: { category: qp.category ?? null, state: qp.state }
    }, ctx.meta({ as_of: now }), { page });
  });

  const markRoute = (path: string, label: string, apply: (n: NRow, ctx: Ctx) => { sql: string; params: unknown[] }, schema: z.ZodTypeAny = z.strictObject({})) =>
    app.post(`/api/v1/notifications/:id/${path}`, async (req, reply) =>
      withIdempotency(req, reply, `POST /notifications/:id/${path}`, async () => {
        const ctx = req.ctx;
        const body = schema.parse(req.body ?? {});
        const n = await loadMine(ctx, (req.params as { id: string }).id);
        const u = apply(n, ctx);
        void body;
        const r = await ctx.tx((q) => q.query<NRow>(u.sql, u.params));
        const row = r.rows[0];
        emitChanged(ctx, { id: n.id, action: path });
        return { status: 200, body: { data: { id: n.id, read: Boolean(row?.read_at), read_at: iso(row?.read_at), acted_at: iso(row?.acted_at), snoozed_until: iso(row?.snoozed_until), message: label }, meta: ctx.meta() } };
      }, { required: true })
    );

  markRoute("read", "Đã đánh dấu đã đọc", (n, ctx) => ({ sql: "UPDATE notifications SET read_at = COALESCE(read_at, $2) WHERE id = $1 RETURNING *", params: [n.id, ctx.nowIso()] }));
  markRoute("unread", "Đã đánh dấu chưa đọc", (n) => ({ sql: "UPDATE notifications SET read_at = NULL WHERE id = $1 RETURNING *", params: [n.id] }));

  /** Ghi nhận đã xử lý (sau khi mở đối tượng hoặc đã quyết định ở API của nhóm sở hữu). Không tự thực hiện hành động thay người dùng. */
  app.post("/api/v1/notifications/:id/act", async (req, reply) =>
    withIdempotency(req, reply, "POST /notifications/:id/act", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ action: z.string().max(40).optional() }).parse(req.body ?? {});
      const n = await loadMine(ctx, (req.params as { id: string }).id);
      if (!(await objectOk(ctx, n.object_type, n.object_id))) throw new DomainError("NOT_FOUND");
      const now = ctx.nowIso();
      const r = await ctx.tx((q) => q.query<NRow>("UPDATE notifications SET acted_at = COALESCE(acted_at, $2), read_at = COALESCE(read_at, $2) WHERE id = $1 RETURNING *", [n.id, now]));
      emitChanged(ctx, { id: n.id, action: body.action ?? "act" });
      return { status: 200, body: { data: { id: n.id, read: true, acted_at: iso(r.rows[0].acted_at), action: body.action ?? null }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Tạm hoãn: preset "1h" | "tomorrow" (08:00 ngày mai theo múi giờ người dùng) hoặc thời điểm cụ thể (tối đa 30 ngày). */
  app.post("/api/v1/notifications/:id/snooze", async (req, reply) =>
    withIdempotency(req, reply, "POST /notifications/:id/snooze", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ until: z.string().datetime({ offset: true }).optional(), preset: z.enum(["1h", "3h", "tomorrow"]).optional() }).parse(req.body ?? {});
      const n = await loadMine(ctx, (req.params as { id: string }).id);
      const nowMs = ctx.now().getTime();
      let until: number;
      if (body.until) until = Date.parse(body.until);
      else if (body.preset === "1h") until = nowMs + 3_600_000;
      else if (body.preset === "3h") until = nowMs + 3 * 3_600_000;
      else if (body.preset === "tomorrow") until = localToUtc(addDays(localParts(ctx.now(), ctx.member.timezone).date, 1), "08:00", ctx.member.timezone);
      else throw new DomainError("VALIDATION_FAILED", "Chọn thời điểm tạm hoãn", { fieldErrors: { until: "Bắt buộc" } });
      if (until <= nowMs) throw new DomainError("VALIDATION_FAILED", "Thời điểm tạm hoãn phải sau hiện tại", { fieldErrors: { until: "Không hợp lệ" } });
      if (until > nowMs + 30 * 86_400_000) throw new DomainError("VALIDATION_FAILED", "Chỉ tạm hoãn tối đa 30 ngày", { fieldErrors: { until: "Quá xa" } });
      const at = new Date(until).toISOString();
      await ctx.tx((q) => q.query("UPDATE notifications SET snoozed_until = $2 WHERE id = $1", [n.id, at]));
      emitChanged(ctx, { id: n.id, action: "snooze" });
      return { status: 200, body: { data: { id: n.id, snoozed_until: at }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/notifications/:id/unsnooze", async (req, reply) =>
    withIdempotency(req, reply, "POST /notifications/:id/unsnooze", async () => {
      const ctx = req.ctx;
      const n = await loadMine(ctx, (req.params as { id: string }).id);
      await ctx.tx((q) => q.query("UPDATE notifications SET snoozed_until = NULL WHERE id = $1", [n.id]));
      emitChanged(ctx, { id: n.id, action: "unsnooze" });
      return { status: 200, body: { data: { id: n.id, snoozed_until: null }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Đánh dấu tất cả đã đọc (theo loại nếu có). Không chạm thông báo đang tạm hoãn. */
  app.post("/api/v1/notifications/read-all", async (req, reply) =>
    withIdempotency(req, reply, "POST /notifications/read-all", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ category: z.enum(NOTIFICATION_CATS).nullable().optional() }).parse(req.body ?? {});
      const now = ctx.nowIso();
      const r = await ctx.tx((q) => q.query<{ id: string }>("UPDATE notifications SET read_at = $2 WHERE member_id = $1 AND read_at IS NULL AND (snoozed_until IS NULL OR snoozed_until <= $2) AND ($3::text IS NULL OR category = $3) RETURNING id", [ctx.member.id, now, body.category ?? null]));
      emitChanged(ctx, { action: "read_all", category: body.category ?? null, count: r.rows.length });
      return { status: 200, body: { data: { updated: r.rows.length, category: body.category ?? null }, meta: ctx.meta() } };
    }, { required: true })
  );
}
