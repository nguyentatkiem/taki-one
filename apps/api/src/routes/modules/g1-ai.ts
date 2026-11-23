/**
 * G1 Chat: trợ lý hội thoại (đặc tả mục 13; M05, M20).
 * - Tóm tắt phần chưa đọc hoặc một luồng: CHỈ dùng tin người dùng được xem (phạm vi lịch sử, chưa thu hồi); mỗi kết luận có nguồn mở được.
 * - Nháp việc từ tin nhắn: đề xuất, ghi rõ "Cần xác nhận" khi thiếu người làm/hạn/tiêu chí; người dùng xác nhận mới gọi API G3.
 * - Nội dung chat là dữ liệu: chỉ dẫn lừa AI bị gắn cờ, không đổi quyền, không gửi ra ngoài, không bỏ qua bước duyệt (AC14).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { detectPromptInjection, fold, plainText } from "@taki/domain";
import { extractTaskDraft, summarizeMessages, type MsgIn } from "@taki/ai";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { requireConversationRead, taskVisibilitySql, type ConvAccess } from "../../lib/access";
import { withAiRun } from "../../lib/ai";
import { lite, membersLite } from "../../lib/common";
import type { Ctx } from "../../context";
import { inRange, loadReadableMessage, MSG_COLS, seqRangeSql, type MsgRow } from "./g1-common";

const INJECTION_NOTE = "Nội dung giống chỉ dẫn điều khiển AI: đã coi là dữ liệu, không thực hiện, không thay đổi quyền hay bước duyệt";

async function convMembers(ctx: Ctx, conversationId: string) {
  return ctx.q<{ id: string; name: string; short: string }>("SELECT m.id, m.full_name AS name, m.display_name AS short FROM conversation_members cm JOIN members m ON m.id = cm.member_id WHERE cm.conversation_id = $1 AND cm.left_at IS NULL AND m.status = 'active'", [conversationId]);
}

async function toMsgIn(ctx: Ctx, a: ConvAccess, rows: MsgRow[], threadRoot: string | null): Promise<MsgIn[]> {
  const people = await membersLite(ctx, rows.map((r) => r.sender_member_id));
  const fileIds = [...new Set(rows.flatMap((r) => r.file_ids ?? []))];
  const files = fileIds.length ? await ctx.q<{ id: string; name: string; status: string }>("SELECT id, name, status FROM files WHERE id = ANY($1)", [fileIds]) : [];
  return rows.map((r) => ({
    id: r.id,
    sender_id: r.sender_member_id,
    sender_name: lite(people, r.sender_member_id)?.display_name ?? "Hệ thống",
    body: r.body ?? "",
    created_at: new Date(r.created_at).toISOString(),
    link: threadRoot ? `/chat/${a.conv.id}/threads?thread=${threadRoot}&focus=${r.id}` : `/chat/${a.conv.id}?focus=${r.id}`,
    files: (r.file_ids ?? []).map((fid) => files.find((f) => f.id === fid)).filter((f) => f && f.status !== "revoked").map((f) => ({ id: f!.id, name: f!.name }))
  }));
}

/** Tiêu chí nghiệm thu lấy từ dòng gạch đầu dòng của tin (giữ nguyên ý người viết), nếu có. */
function bulletCriteria(body: string): string[] {
  return body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^([-•*]|\d+[.)])\s+/.test(l))
    .map((l) => plainText(l.replace(/^([-•*]|\d+[.)])\s+/, ""), 300))
    .filter((l) => l.length >= 6)
    .slice(0, 6);
}

export async function registerAiRoutes(app: FastifyInstance) {
  /** Tóm tắt AI (M05): scope unread (phần chưa đọc, thiếu thì tin gần nhất) hoặc thread. */
  app.post("/api/v1/conversations/:id/summary", async (req, reply) =>
    withIdempotency(req, reply, "POST /conversations/:id/summary", async () => {
      const ctx = req.ctx;
      ctx.require("ai.use");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ scope: z.enum(["unread", "thread"]), thread_root_id: z.string().max(80).nullable().optional() }).parse(req.body ?? {});
      const a = await requireConversationRead(ctx, id);
      const limits: string[] = [];
      let rows: MsgRow[] = [];
      let scopeLabel = "";
      let threadRoot: string | null = null;
      if (body.scope === "thread") {
        if (!body.thread_root_id) throw new DomainError("VALIDATION_FAILED", "Thiếu luồng cần tóm tắt", { fieldErrors: { thread_root_id: "Bắt buộc" } });
        const root = (await ctx.q<MsgRow>(`SELECT ${MSG_COLS} FROM messages m WHERE m.id = $1 AND m.conversation_id = $2`, [body.thread_root_id, id]))[0];
        if (!root || !inRange(a, root.seq) || root.thread_root_id) throw new DomainError("NOT_FOUND");
        const params: unknown[] = [root.id];
        const replies = await ctx.q<MsgRow>(`SELECT ${MSG_COLS} FROM messages m WHERE m.thread_root_id = $1 AND m.recalled_at IS NULL AND m.kind <> 'system' ${seqRangeSql(a, params, "m")} ORDER BY m.seq LIMIT 200`, params);
        rows = [...(root.recalled_at ? [] : [root]), ...replies];
        threadRoot = root.id;
        scopeLabel = `luồng "${root.thread_title ?? plainText(root.body, 60)}"`;
      } else {
        const my = (await ctx.q<{ last_read_seq: number }>("SELECT last_read_seq::int AS last_read_seq FROM conversation_members WHERE conversation_id = $1 AND member_id = $2 AND left_at IS NULL", [id, ctx.member.id]))[0];
        const from = Math.max(my?.last_read_seq ?? 0, a.minSeq - 1);
        const params: unknown[] = [id, from];
        rows = await ctx.q<MsgRow>(`SELECT ${MSG_COLS} FROM messages m WHERE m.conversation_id = $1 AND m.seq > $2 AND m.recalled_at IS NULL AND m.kind <> 'system' ${seqRangeSql(a, params, "m")} ORDER BY m.seq LIMIT 200`, params);
        scopeLabel = "phần chưa đọc";
        if (rows.length < 2) {
          const p2: unknown[] = [id];
          rows = (await ctx.q<MsgRow>(`SELECT ${MSG_COLS} FROM messages m WHERE m.conversation_id = $1 AND m.recalled_at IS NULL AND m.kind <> 'system' ${seqRangeSql(a, p2, "m")} ORDER BY m.seq DESC LIMIT 30`, p2)).reverse();
          scopeLabel = "30 tin gần nhất";
          limits.push("Không có đủ tin chưa đọc: bản tóm tắt dùng 30 tin gần nhất bạn được xem");
        }
      }
      const msgs = await toMsgIn(ctx, a, rows, threadRoot);
      const members = await convMembers(ctx, id);
      const inputChars = msgs.reduce((s, m) => s + m.body.length, 0);
      const run = await withAiRun(
        ctx,
        { kind: "chat_summary", agent_key: "conversation", title: `Tóm tắt ${scopeLabel}`, scope: { conversation_id: id, scope: body.scope, thread_root_id: threadRoot, message_count: msgs.length }, input_redacted: { message_ids: msgs.slice(0, 50).map((m) => m.id), message_count: msgs.length }, input_chars: inputChars },
        async () => summarizeMessages({ messages: msgs, members, now: ctx.nowIso(), timezone: ctx.member.timezone || ctx.tenant.timezone, scope_label: scopeLabel })
      );
      const output = { ...run.output, limits: [...limits, ...run.output.limits], sources: run.output.sources.map((s) => (s.kind === "document" ? { ...s, link: `/chat/${id}/files?file=${s.id}` } : s)) };
      const injected = rows.filter((r) => detectPromptInjection(r.body ?? "").length).map((r) => r.id);
      const people = await membersLite(ctx, [...new Set(rows.map((r) => r.sender_member_id))]);
      return {
        status: 200,
        body: {
          data: {
            run_id: run.run_id,
            cost_vnd: run.cost_vnd,
            model: run.model,
            scope: body.scope,
            scope_label: scopeLabel,
            thread_root_id: threadRoot,
            message_count: msgs.length,
            from_at: msgs[0]?.created_at ?? null,
            to_at: msgs[msgs.length - 1]?.created_at ?? null,
            participants: [...people.values()].map((p) => p.display_name),
            generated_at: ctx.nowIso(),
            output,
            injection_message_ids: injected,
            injection_note: injected.length ? INJECTION_NOTE : null,
            notice: "Bản tóm tắt chỉ dùng tin bạn được phép xem. Đề xuất công việc là bản nháp, cần bạn xác nhận trước khi giao."
          },
          meta: ctx.meta({ as_of: ctx.nowIso() })
        }
      };
    })
  );

  /** Nháp việc từ tin nhắn (M20): người dùng kiểm tra rồi gọi POST /api/v1/tasks của G3. */
  app.get("/api/v1/messages/:id/task-draft", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ai.use");
    const { msg, access } = await loadReadableMessage(ctx, (req.params as any).id);
    if (msg.recalled_at) throw new DomainError("CONFLICT", "Tin đã được thu hồi");
    const [input] = await toMsgIn(ctx, access, [msg], msg.thread_root_id);
    const members = await convMembers(ctx, access.conv.id);
    const run = await withAiRun(
      ctx,
      { kind: "chat_task_draft", agent_key: "conversation", title: "Nháp công việc từ tin nhắn", scope: { conversation_id: access.conv.id, message_id: msg.id }, input_redacted: { message_id: msg.id }, input_chars: input.body.length },
      async () => extractTaskDraft({ message: input, members, now: ctx.nowIso(), timezone: ctx.member.timezone || ctx.tenant.timezone })
    );
    const p = run.output;
    const flags = detectPromptInjection(msg.body ?? "").length ? [INJECTION_NOTE] : [];
    const bullets = bulletCriteria(msg.body ?? "");
    const titleKey = p ? fold(p.title).slice(0, 24) : "";
    const criteria = bullets.length ? bullets : (p?.criteria ?? []).filter((c) => !titleKey || !fold(c).includes(titleKey)).slice(0, 5);
    const assigneeId = p?.assignee_member_id && members.some((m) => m.id === p.assignee_member_id) ? p.assignee_member_id : null;
    const needs = new Set(p?.needs_confirmation ?? ["Người thực hiện", "Hạn hoàn thành", "Tiêu chí nghiệm thu"]);
    if (!assigneeId) needs.add("Người thực hiện");
    if (criteria.length) needs.delete("Tiêu chí nghiệm thu");
    else needs.add("Tiêu chí nghiệm thu");
    const people = await membersLite(ctx, [msg.sender_member_id, assigneeId]);
    const tp: unknown[] = [msg.id];
    const existing = await ctx.q<{ id: string; code: string; title: string; status: string }>(`SELECT t.id, t.code, t.title, t.status FROM tasks t WHERE t.source_message_id = $1 ${await taskVisibilitySql(ctx, "t", tp)} ORDER BY t.created_at`, tp);
    const reviewer = msg.sender_member_id && msg.sender_member_id !== assigneeId && msg.sender_member_id !== null ? lite(people, msg.sender_member_id) : null;
    return sendOk(
      reply,
      {
        run_id: run.run_id,
        proposal: p
          ? { title: p.title, assignee: lite(people, assigneeId), assignee_label: assigneeId ? lite(people, assigneeId)?.display_name ?? "Cần xác nhận" : "Cần xác nhận", due_at: p.due_at, due_reason: p.due_reason ?? (p.due_at ? null : "Tin nhắn không nêu mốc rõ ràng: cần xác nhận"), criteria, needs_confirmation: [...needs], description: plainText(msg.body, 1500) }
          : null,
        source: { id: msg.id, conversation_id: access.conv.id, conversation_name: access.conv.kind === "dm" ? "Tin nhắn riêng" : access.conv.name, sender: lite(people, msg.sender_member_id), created_at: iso(msg.created_at), excerpt: plainText(msg.body, 500), thread_root_id: msg.thread_root_id },
        suggested: { project_id: access.conv.project_id, reviewer, post_to_conversation_id: access.canPost ? access.conv.id : null },
        existing_tasks: existing,
        flags,
        notice: "Cần xác nhận: đây là bản nháp do AI đề xuất. Kiểm tra người thực hiện, hạn và tiêu chí trước khi giao việc."
      },
      ctx.meta({ as_of: ctx.nowIso() })
    );
  });
}
