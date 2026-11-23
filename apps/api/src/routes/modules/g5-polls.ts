/**
 * G5 khảo sát (đặc tả mục 8 thẻ khảo sát, hợp đồng DEV_GUIDE):
 * - Ghi rõ ẩn danh hay định danh trước khi gửi; kết quả theo results_visibility (always | after_vote | owner_only).
 * - Ẩn danh: không lưu member_id, chỉ voter_hash = hmac(bí mật máy chủ, thành viên + khảo sát) để chống bỏ phiếu hai lần;
 *   API không bao giờ trả danh sách người bỏ phiếu của khảo sát ẩn danh, không ghi audit/outbox gắn người bỏ phiếu.
 * - Thẻ poll trong chat: nút từng phương án (gửi phiếu ngay), Xem kết quả theo quyền.
 */
import type { FastifyInstance } from "fastify";
import { createHmac } from "node:crypto";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { newId } from "@taki/domain";
import { hmac } from "@taki/domain/hash";
import { sendOk, iso } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { membersLite, lite, type MemberLite } from "../../lib/common";
import { conversationAccess, groupCan, requireConversationPost } from "../../lib/access";
import { registerCardResolver, type CardAction, type CardView } from "../../lib/cards";
import { emitCardUpdated, postCard } from "../../lib/messages";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";
import { audienceMemberIds, loadPost, postAccess } from "./g5-lib";

/** Trùng khoá với fixtures (packages/fixtures/src/modules/g5.ts): chỉ dùng cho phiếu minh hoạ ở chế độ demo. */
const DEMO_POLL_PEPPER = "taki-demo-poll-pepper";

interface PollRow { id: string; question: string; anonymous: boolean; multiple: boolean; results_visibility: "always" | "after_vote" | "owner_only"; closes_at: string | null; status: string; context_type: "post" | "conversation"; context_id: string; created_by: string; created_at: string; version: number }

function voterHashes(ctx: Ctx, pollId: string): string[] {
  const main = hmac(ctx.config.sessionSecret, `poll:${ctx.member.id}:${pollId}`);
  if (ctx.config.appMode !== "demo") return [main];
  return [main, createHmac("sha256", DEMO_POLL_PEPPER).update(`${ctx.member.id}:${pollId}`).digest("base64url")];
}

async function loadPoll(ctx: Ctx, id: string): Promise<PollRow | null> {
  return (await ctx.q<PollRow>("SELECT id, question, anonymous, multiple, results_visibility, closes_at, status, context_type, context_id, created_by, created_at, version FROM polls WHERE id = $1", [id]))[0] ?? null;
}

async function pollReadable(ctx: Ctx, p: PollRow): Promise<boolean> {
  if (p.created_by === ctx.member.id) return true;
  if (p.context_type === "conversation") return Boolean((await conversationAccess(ctx, p.context_id))?.canRead);
  if (ctx.isGuest) return false;
  const post = await loadPost(ctx, p.context_id);
  return Boolean(post && (await postAccess(ctx, post)).read && post.status === "published");
}

function contextLink(p: PollRow): string {
  return p.context_type === "post" ? `/feed/${p.context_id}#khao-sat` : `/chat/${p.context_id}`;
}

export interface PollView {
  id: string;
  question: string;
  anonymous: boolean;
  multiple: boolean;
  results_visibility: string;
  closes_at: string | null;
  closed: boolean;
  context_type: string;
  context_id: string;
  link: string;
  created_by: MemberLite | null;
  created_at: string | null;
  version: number;
  voted: boolean;
  my_option_ids: string[];
  total_voters: number | null;
  results_visible: boolean;
  results_hidden_reason: string | null;
  identity_note: string;
  can_vote: boolean;
  vote_disabled_reason: string | null;
  options: { id: string; label: string; position: number; votes: number | null; percent: number | null; mine: boolean; voters: MemberLite[] | null }[];
}

async function pollView(ctx: Ctx, p: PollRow): Promise<PollView> {
  const hashes = voterHashes(ctx, p.id);
  const options = await ctx.q<{ id: string; label: string; position: number }>("SELECT id, label, position FROM poll_options WHERE poll_id = $1 ORDER BY position, id", [p.id]);
  const mine = (await ctx.q<{ option_id: string }>("SELECT option_id FROM poll_votes WHERE poll_id = $1 AND (voter_hash = ANY($2) OR member_id = $3)", [p.id, hashes, ctx.member.id])).map((r) => r.option_id);
  const voted = mine.length > 0;
  const closed = p.status === "closed" || Boolean(p.closes_at && Date.parse(String(iso(p.closes_at))) <= ctx.now().getTime());
  const owner = p.created_by === ctx.member.id;
  const visible = owner || p.results_visibility === "always" || (p.results_visibility === "after_vote" && (voted || closed));
  const hiddenReason = visible ? null : p.results_visibility === "owner_only" ? "Chỉ người tạo khảo sát xem được kết quả" : "Kết quả hiển thị sau khi bạn bỏ phiếu";
  let counts = new Map<string, number>();
  let total: number | null = null;
  let voters = new Map<string, string[]>();
  if (visible) {
    counts = new Map((await ctx.q<{ option_id: string; n: number }>("SELECT option_id, count(*)::int AS n FROM poll_votes WHERE poll_id = $1 GROUP BY option_id", [p.id])).map((r) => [r.option_id, r.n]));
    total = (await ctx.q<{ n: number }>("SELECT count(DISTINCT voter_hash)::int AS n FROM poll_votes WHERE poll_id = $1", [p.id]))[0]?.n ?? 0;
    // Định danh: hiện tên người chọn; ẩn danh: KHÔNG bao giờ trả người bỏ phiếu
    if (!p.anonymous) {
      const rows = await ctx.q<{ option_id: string; member_id: string }>("SELECT option_id, member_id FROM poll_votes WHERE poll_id = $1 AND member_id IS NOT NULL ORDER BY created_at", [p.id]);
      for (const r of rows) voters.set(r.option_id, [...(voters.get(r.option_id) ?? []), r.member_id]);
    }
  }
  const people = await membersLite(ctx, [p.created_by, ...[...voters.values()].flat()]);
  const reason = closed ? "Khảo sát đã đóng" : voted ? "Bạn đã bỏ phiếu" : null;
  return {
    id: p.id,
    question: p.question,
    anonymous: p.anonymous,
    multiple: p.multiple,
    results_visibility: p.results_visibility,
    closes_at: iso(p.closes_at),
    closed,
    context_type: p.context_type,
    context_id: p.context_id,
    link: contextLink(p),
    created_by: lite(people, p.created_by),
    created_at: iso(p.created_at),
    version: Number(p.version),
    voted,
    my_option_ids: mine,
    total_voters: total,
    results_visible: visible,
    results_hidden_reason: hiddenReason,
    identity_note: p.anonymous ? "Khảo sát ẩn danh: không ai (kể cả người tạo) thấy bạn chọn phương án nào." : "Khảo sát định danh: người xem kết quả thấy tên bạn cạnh phương án đã chọn.",
    can_vote: !reason,
    vote_disabled_reason: reason,
    options: options.map((o) => {
      const n = visible ? counts.get(o.id) ?? 0 : null;
      return { id: o.id, label: o.label, position: o.position, votes: n, percent: n !== null && total ? Math.round((n / total) * 100) : n !== null ? 0 : null, mine: mine.includes(o.id), voters: visible && !p.anonymous ? (voters.get(o.id) ?? []).map((m) => lite(people, m)).filter(Boolean) as MemberLite[] : null };
    })
  };
}

async function requirePollRead(ctx: Ctx, id: string): Promise<PollRow> {
  const p = await loadPoll(ctx, id);
  if (!p || !(await pollReadable(ctx, p))) throw new DomainError("NOT_FOUND");
  return p;
}

// ---------------------------------------------------------------- Thẻ khảo sát trong chat

registerCardResolver("poll", async (ctx, ids) => {
  const out = new Map<string, CardView | null>();
  for (const id of ids) {
    const p = await loadPoll(ctx, id);
    if (!p || !(await pollReadable(ctx, p))) {
      out.set(id, null);
      continue;
    }
    const v = await pollView(ctx, p);
    const actions: CardAction[] = [];
    if (v.can_vote && !v.multiple) for (const o of v.options) actions.push({ key: `vote_${o.id}`, label: `Gửi phiếu: ${o.label}`, tone: "secondary", method: "POST", endpoint: `/api/v1/polls/${id}/vote`, body: { option_ids: [o.id] } });
    if (v.can_vote && v.multiple) actions.push({ key: "choose", label: "Chọn phương án", tone: "primary", method: "POST", endpoint: `/api/v1/polls/${id}/vote`, href: v.link });
    actions.push({ key: "results", label: "Xem kết quả", tone: "secondary", method: "POST", endpoint: `/api/v1/polls/${id}`, href: v.link, disabled_reason: v.results_visible ? null : v.results_hidden_reason });
    out.set(id, {
      type: "poll",
      object_id: id,
      version: v.version,
      code: null,
      title: v.question,
      subtitle: v.anonymous ? "Ẩn danh" : "Định danh",
      status: v.closed ? "closed" : v.voted ? "voted" : "open",
      status_label: v.closed ? "Đã đóng" : v.voted ? "Bạn đã bỏ phiếu" : "Đang mở",
      status_tone: v.closed ? "neutral" : v.voted ? "success" : "info",
      owner: v.created_by,
      fields: [
        { label: "Hình thức", value: v.anonymous ? "Ẩn danh" : "Định danh", icon: "users" },
        ...(v.closes_at ? [{ label: "Hạn", value: new Intl.DateTimeFormat("vi-VN", { timeZone: ctx.member.timezone || "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit", hour12: false }).format(new Date(v.closes_at)), icon: "clock" as const }] : []),
        ...(v.total_voters !== null ? [{ label: "Đã bỏ phiếu", value: `${v.total_voters} người`, icon: "check" as const }] : [])
      ],
      options: v.options.map((o) => ({ id: o.id, label: o.label, votes: o.votes, percent: o.percent, mine: o.mine })),
      notice: `${v.identity_note}${v.results_hidden_reason ? ` ${v.results_hidden_reason}.` : ""}`,
      actions,
      link: v.link
    });
  }
  return out;
});

export async function registerPollRoutes(app: FastifyInstance, _deps: ServerDeps) {
  app.post("/api/v1/polls", async (req, reply) =>
    withIdempotency(req, reply, "POST /polls", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({
        question: z.string().trim().min(3, "Câu hỏi ít nhất 3 ký tự").max(300),
        options: z.array(z.string().trim().min(1).max(120)).min(2, "Cần ít nhất 2 phương án").max(10),
        anonymous: z.boolean({ error: "Chọn ẩn danh hay định danh" }),
        multiple: z.boolean().default(false),
        results_visibility: z.enum(["always", "after_vote", "owner_only"]).default("after_vote"),
        closes_at: z.string().max(40).refine((v) => !Number.isNaN(Date.parse(v)), "Thời điểm không hợp lệ").nullable().optional(),
        context_type: z.enum(["conversation", "post"]),
        context_id: z.string().max(80)
      }).parse(req.body ?? {});
      const labels = body.options.map((o) => o.toLowerCase());
      if (new Set(labels).size !== labels.length) throw new DomainError("VALIDATION_FAILED", "Các phương án không được trùng nhau", { fieldErrors: { options: "Trùng phương án" } });
      if (body.closes_at && Date.parse(body.closes_at) <= ctx.now().getTime()) throw new DomainError("VALIDATION_FAILED", "Hạn khảo sát phải ở tương lai", { fieldErrors: { closes_at: "Phải sau thời điểm hiện tại" } });
      if (body.context_type === "conversation") {
        const a = await requireConversationPost(ctx, body.context_id);
        if (!groupCan(a, "create_card")) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền tạo thẻ trong nhóm này");
      } else {
        ctx.require("feed.post");
        const post = await loadPost(ctx, body.context_id);
        if (!post || !(await postAccess(ctx, post)).read) throw new DomainError("NOT_FOUND");
        if (post.author_member_id !== ctx.member.id) throw new DomainError("SCOPE_DENIED", "Chỉ tác giả bài viết được thêm khảo sát");
        if (post.poll_id) throw new DomainError("CONFLICT", "Bài viết đã có khảo sát");
      }
      const id = newId("poll");
      const now = ctx.nowIso();
      const message = await ctx.tx(async (q) => {
        await q.query("INSERT INTO polls (id, tenant_id, question, anonymous, multiple, results_visibility, closes_at, status, context_type, context_id, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,'open',$8,$9,$10,$11,1)", [id, ctx.tenant.id, body.question, body.anonymous, body.multiple, body.results_visibility, body.closes_at ? new Date(Date.parse(body.closes_at)).toISOString() : null, body.context_type, body.context_id, ctx.member.id, now]);
        for (const [i, label] of body.options.entries()) await q.query("INSERT INTO poll_options (id, tenant_id, poll_id, label, position) VALUES ($1,$2,$3,$4,$5)", [newId("pop"), ctx.tenant.id, id, label, i + 1]);
        await ctx.audit(q, { action: "poll.create", object_type: "poll", object_id: id, summary: `Tạo khảo sát ${body.anonymous ? "ẩn danh" : "định danh"} "${body.question}"` });
        if (body.context_type === "post") {
          await q.query("UPDATE posts SET poll_id = $2, updated_at = $3, version = version + 1 WHERE id = $1 AND poll_id IS NULL", [body.context_id, id, now]);
          return null;
        }
        return postCard(ctx, q, body.context_id, { type: "poll", object_id: id, version: 1, body: body.question });
      });
      const view = await pollView(ctx, (await loadPoll(ctx, id))!);
      return { status: 201, body: { data: { ...view, message_id: message?.id ?? null }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.get("/api/v1/polls/:id", async (req, reply) => {
    const ctx = req.ctx;
    const p = await requirePollRead(ctx, (req.params as any).id);
    return sendOk(reply, await pollView(ctx, p), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/polls/:id/vote", async (req, reply) =>
    withIdempotency(req, reply, "POST /polls/:id/vote", async () => {
      const ctx = req.ctx;
      const p = await requirePollRead(ctx, (req.params as any).id);
      const body = z.strictObject({ option_ids: z.array(z.string().max(80)).min(1, "Chọn ít nhất một phương án").max(10), expected_version: z.number().int() }).parse(req.body ?? {});
      if (Number(body.expected_version) !== Number(p.version)) throw new DomainError("CARD_STALE", "Khảo sát đã thay đổi, tải lại trước khi bỏ phiếu", { currentVersion: Number(p.version) });
      const closed = p.status === "closed" || Boolean(p.closes_at && Date.parse(String(iso(p.closes_at))) <= ctx.now().getTime());
      if (closed) throw new DomainError("CONFLICT", "Khảo sát đã đóng");
      const optionIds = [...new Set(body.option_ids)];
      if (!p.multiple && optionIds.length > 1) throw new DomainError("VALIDATION_FAILED", "Khảo sát chỉ cho chọn một phương án", { fieldErrors: { option_ids: "Chọn một phương án" } });
      const valid = (await ctx.q<{ id: string }>("SELECT id FROM poll_options WHERE poll_id = $1 AND id = ANY($2)", [p.id, optionIds])).map((r) => r.id);
      if (valid.length !== optionIds.length) throw new DomainError("VALIDATION_FAILED", "Phương án không hợp lệ", { fieldErrors: { option_ids: "Không thuộc khảo sát" } });
      const hashes = voterHashes(ctx, p.id);
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        const ex = await q.query("SELECT 1 FROM poll_votes WHERE poll_id = $1 AND (voter_hash = ANY($2) OR member_id = $3) LIMIT 1", [p.id, hashes, ctx.member.id]);
        if (ex.rows.length) throw new DomainError("CONFLICT", "Bạn đã bỏ phiếu cho khảo sát này");
        for (const opt of optionIds) await q.query("INSERT INTO poll_votes (id, tenant_id, poll_id, option_id, member_id, voter_hash, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)", [newId("pvt"), ctx.tenant.id, p.id, opt, p.anonymous ? null : ctx.member.id, hashes[0], p.anonymous ? `${now.slice(0, 10)}T00:00:00.000Z` : now]);
        // Định danh mới ghi sự kiện gắn người bỏ phiếu; ẩn danh không để lại dấu vết người bỏ phiếu (thời điểm chỉ lưu theo ngày)
        if (!p.anonymous) await ctx.outbox(q, { aggregate_type: "poll", aggregate_id: p.id, aggregate_version: Number(p.version), type: "poll.voted", payload: { poll_id: p.id } });
      });
      if (p.context_type === "conversation") await emitCardUpdated(ctx, "poll", p.id, Number(p.version));
      else {
        const post = await loadPost(ctx, p.context_id);
        if (post) ctx.emit({ to: await audienceMemberIds(ctx, post.audience_type, post.audience_ids), type: "post.updated", data: { id: post.id, change: "poll" } });
      }
      return { status: 200, body: { data: await pollView(ctx, p), meta: ctx.meta() } };
    }, { required: true })
  );
}
