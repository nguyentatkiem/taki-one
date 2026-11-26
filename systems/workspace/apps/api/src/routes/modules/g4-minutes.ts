/**
 * M24 Biên bản và việc sau họp (AC10, đặc tả mục 10, 13).
 * - Transcript theo quyền: người tham dự (hoặc chỉ chủ trì nếu bản ghi giới hạn); người nói chưa xác định → "Chưa xác định người nói".
 * - AI tạo bản NHÁP (withAiRun, agent "meeting") chỉ từ transcript có phép (cuộc họp đã thông báo ghi hình).
 * - AI không tự phát hành hay giao việc: chủ trì sửa, duyệt, rồi phát hành; đầu việc chỉ thành việc khi chủ trì xác nhận
 *   (UI gọi POST /api/v1/tasks của G3 rồi PATCH biên bản ghi task_id). Mục chưa rõ người/hạn ghi "Cần xác nhận".
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { assertTransition, detectPromptInjection, fold, newId } from "@taki/domain";
import { draftMinutes } from "@taki/ai";
import { sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { withAiRun } from "../../lib/ai";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { canReadTask, conversationAccess, type TaskAccessRow } from "../../lib/access";
import { appendMessage } from "../../lib/messages";
import { notify } from "../../lib/notify";
import type { Ctx } from "../../context";
import { dmyLocal, emitMeeting, localTime, ms, requireHost, requireMeeting, viewerTz, type MeetingAccess } from "./g4-lib";

interface Ref { start_ms: number; end_ms: number }
interface Point { text: string; refs: Ref[] }
interface Item { id: string; title: string; assignee_member_id: string | null; assignee_label?: string | null; due_at: string | null; due_reason?: string | null; needs_confirmation: string[]; refs: Ref[]; task_id: string | null; accepted: boolean }
interface MinutesRow { id: string; meeting_id: string; status: "draft" | "approved" | "published"; issues: Point[]; decisions: Point[]; action_items: Item[]; notes: string | null; generated_by: string | null; generated_at: Date | null; edited_by: string | null; edited_at: Date | null; approved_by: string | null; approved_at: Date | null; published_at: Date | null; version: number }

const NEEDS_LABEL = "Cần xác nhận";
const zRef = z.strictObject({ start_ms: z.number().int().min(0), end_ms: z.number().int().min(0) });
const zPoint = z.strictObject({ text: z.string().trim().min(1).max(500), refs: z.array(zRef).max(10).optional() });
const zItem = z.strictObject({
  id: z.string().max(60).optional(),
  title: z.string().trim().min(3).max(200),
  assignee_member_id: z.string().max(80).nullable().optional(),
  assignee_label: z.string().max(200).nullable().optional(),
  due_at: z.string().max(40).nullable().optional(),
  due_reason: z.string().max(300).nullable().optional(),
  needs_confirmation: z.array(z.string().max(60)).max(6).optional(),
  refs: z.array(zRef).max(10).optional(),
  task_id: z.string().max(80).nullable().optional(),
  accepted: z.boolean().optional()
});

const STATUS_LABEL: Record<string, string> = { draft: "Bản nháp", approved: "Đã duyệt", published: "Đã phát hành" };

/** Danh sách cần xác nhận do server tính lại: không tự suy đoán người làm hay hạn. */
function needsOf(it: { assignee_member_id: string | null; due_at: string | null }, prev: string[] = []): string[] {
  const out: string[] = [];
  if (!it.assignee_member_id) out.push("Người thực hiện");
  if (!it.due_at) out.push("Hạn hoàn thành");
  if (!it.assignee_member_id && prev.includes("Người nói")) out.push("Người nói");
  return out;
}

async function loadMinutes(ctx: Ctx, meetingId: string): Promise<MinutesRow | null> {
  return (await ctx.q<MinutesRow>("SELECT * FROM meeting_minutes WHERE meeting_id = $1", [meetingId]))[0] ?? null;
}

async function recordingOf(ctx: Ctx, meetingId: string) {
  return (await ctx.q<{ id: string; started_at: Date; ended_at: Date | null; duration_seconds: number | null; access: string; retention_until: Date | string | null; has_transcript: boolean }>("SELECT * FROM meeting_recordings WHERE meeting_id = $1 ORDER BY started_at DESC LIMIT 1", [meetingId]))[0] ?? null;
}

/** Transcript được xem: có bản ghi đã thông báo; quyền theo access của bản ghi (người tham dự | chỉ chủ trì). */
function transcriptAllowed(a: MeetingAccess, rec: { access: string } | null): { ok: boolean; reason: string | null } {
  if (!rec) return { ok: false, reason: "Cuộc họp không được ghi hình nên không có transcript" };
  if (rec.access === "organizer" && !a.isHost) return { ok: false, reason: "Bản ghi và transcript chỉ người chủ trì được xem theo chính sách" };
  return { ok: true, reason: null };
}

async function minutesView(ctx: Ctx, a: MeetingAccess, search: string | null) {
  const { m, attendees, isHost } = a;
  const tz = viewerTz(ctx);
  const rec = await recordingOf(ctx, m.id);
  const allowed = transcriptAllowed(a, rec);
  const segs = allowed.ok ? await ctx.q<{ id: string; seq: number; speaker_member_id: string | null; speaker_label: string | null; start_ms: number; end_ms: number; text: string }>("SELECT id, seq, speaker_member_id, speaker_label, start_ms, end_ms, text FROM transcript_segments WHERE meeting_id = $1 ORDER BY seq", [m.id]) : [];
  const min = await loadMinutes(ctx, m.id);
  const people = await membersLite(ctx, [m.organizer_member_id, ...segs.map((s) => s.speaker_member_id), ...(min?.action_items ?? []).map((i) => i.assignee_member_id), min?.approved_by, min?.edited_by]);
  const base = rec ? ms(rec.started_at) : ms(m.started_at ?? m.start_at);
  const f = search ? fold(search) : null;
  const segments = segs.map((s) => {
    const sp = lite(people, s.speaker_member_id);
    return { id: s.id, seq: s.seq, speaker: sp, speaker_label: sp ? sp.display_name : "Chưa xác định người nói", speaker_known: Boolean(sp), start_ms: s.start_ms, end_ms: s.end_ms, at: new Date(base + s.start_ms).toISOString(), clock: localTime(new Date(base + s.start_ms), new Date(base + s.end_ms), tz).start, text: s.text, flagged: detectPromptInjection(s.text).length > 0 };
  });
  const filtered = f ? segments.filter((s) => fold(s.text).includes(f) || fold(s.speaker_label).includes(f)) : segments;
  const startMs = m.started_at ? ms(m.started_at) : ms(m.start_at);
  const endMs = m.ended_at ? ms(m.ended_at) : ms(m.end_at);
  const items = (min?.action_items ?? []).map((i) => {
    const needs = Array.isArray(i.needs_confirmation) ? i.needs_confirmation : [];
    return {
      ...i,
      assignee: lite(people, i.assignee_member_id),
      assignee_label: i.assignee_member_id ? lite(people, i.assignee_member_id)?.full_name ?? i.assignee_label ?? null : NEEDS_LABEL,
      due_label: i.due_at ? `${localTime(i.due_at, i.due_at, tz).start}, ${dmyLocal(localTime(i.due_at, i.due_at, tz).date)}` : NEEDS_LABEL,
      needs_confirmation: needs,
      needs_label: needs.length ? NEEDS_LABEL : null,
      source: (i.refs ?? []).map((r) => ({ ...r, clock: localTime(new Date(base + r.start_ms), new Date(base + r.end_ms), tz).start }))
    };
  });
  const point = (p: Point) => ({ ...p, source: (p.refs ?? []).map((r) => ({ ...r, clock: localTime(new Date(base + r.start_ms), new Date(base + r.end_ms), tz).start })) });
  return {
    meeting: {
      id: m.id, title: m.title, status: m.status, local: localTime(m.start_at, m.end_at, tz), attendee_count: attendees.length, location: m.location ?? (m.online ? "Phòng họp trực tuyến TAKI" : null),
      duration_seconds: rec?.duration_seconds ?? (m.status === "ended" ? Math.max(0, Math.round((endMs - startMs) / 1000)) : null), organizer: lite(people, m.organizer_member_id),
      source_conversation_id: m.source_conversation_id, recorded: Boolean(rec), recording: rec ? { access: rec.access, retention_until: rec.retention_until ? String(rec.retention_until instanceof Date ? rec.retention_until.toISOString() : rec.retention_until).slice(0, 10) : null, has_transcript: rec.has_transcript } : null
    },
    transcript: { available: allowed.ok && segments.length > 0, reason: allowed.ok ? (segments.length ? null : "Chưa có transcript cho cuộc họp này") : allowed.reason, total: segments.length, segments: filtered, query: search, flags: segments.filter((s) => s.flagged).map((s) => `Đoạn ${s.clock} chứa chỉ dẫn điều khiển AI: AI coi là dữ liệu, không làm theo`) },
    minutes: min
      ? {
          id: min.id, status: min.status, status_label: STATUS_LABEL[min.status], version: Number(min.version), issues: (min.issues ?? []).map(point), decisions: (min.decisions ?? []).map(point), action_items: items, notes: min.notes,
          generated_by: min.generated_by, generated_at: min.generated_at ? new Date(ms(min.generated_at)).toISOString() : null, edited_by: lite(people, min.edited_by), edited_at: min.edited_at ? new Date(ms(min.edited_at)).toISOString() : null,
          approved_by: lite(people, min.approved_by), approved_at: min.approved_at ? new Date(ms(min.approved_at)).toISOString() : null, published_at: min.published_at ? new Date(ms(min.published_at)).toISOString() : null,
          pending_confirmation: items.filter((i) => i.needs_confirmation.length).length, assigned: items.filter((i) => i.task_id).length
        }
      : null,
    can: {
      generate: isHost && allowed.ok && segments.length > 0 && (!min || min.status === "draft"),
      generate_reason: !isHost ? "Chỉ người chủ trì tạo bản nháp biên bản" : !allowed.ok || !segments.length ? "Chưa có transcript có phép để AI lập biên bản" : min && min.status !== "draft" ? "Biên bản đã duyệt, không tạo lại bản nháp" : null,
      edit: isHost && min?.status === "draft",
      approve: isHost && min?.status === "draft",
      publish: isHost && min?.status === "approved",
      assign: isHost && (min?.status === "approved" || min?.status === "published")
    },
    attendees: attendees.map((x) => x.member_id),
    is_host: isHost
  };
}

export async function register(app: FastifyInstance) {
  app.get("/api/v1/meetings/:id/minutes", async (req, reply) => {
    const ctx = req.ctx;
    const { q } = z.object({ q: z.string().max(100).optional() }).parse(req.query ?? {});
    const a = await requireMeeting(ctx, (req.params as { id: string }).id);
    return sendOk(reply, await minutesView(ctx, a, q?.trim() || null), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** AI lập bản nháp từ transcript có phép. Không phát hành, không giao việc. */
  app.post("/api/v1/meetings/:id/minutes/generate", async (req, reply) =>
    withIdempotency(req, reply, "POST /meetings/:id/minutes/generate", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ expected_version: z.number().int().optional() }).parse(req.body ?? {});
      const a = await requireMeeting(ctx, (req.params as { id: string }).id);
      requireHost(a, "Chỉ người chủ trì tạo bản nháp biên bản");
      const { m } = a;
      const rec = await recordingOf(ctx, m.id);
      if (!transcriptAllowed(a, rec).ok) throw new DomainError("CONFLICT", "Chưa có transcript có phép (cuộc họp chưa được ghi hình có thông báo)");
      const segs = await ctx.q<{ id: string; seq: number; speaker_member_id: string | null; start_ms: number; end_ms: number; text: string }>("SELECT id, seq, speaker_member_id, start_ms, end_ms, text FROM transcript_segments WHERE meeting_id = $1 ORDER BY seq", [m.id]);
      if (!segs.length) throw new DomainError("CONFLICT", "Chưa có transcript cho cuộc họp này");
      const existing = await loadMinutes(ctx, m.id);
      if (existing && existing.status !== "draft") throw new DomainError("CONFLICT", "Biên bản đã duyệt, không tạo lại bản nháp");
      if (existing) assertVersion(existing.version, body.expected_version, "Biên bản");
      const people = await membersLite(ctx, a.attendees.map((x) => x.member_id));
      const members = a.attendees.map((x) => ({ id: x.member_id, name: people.get(x.member_id)?.full_name ?? x.member_id, short: people.get(x.member_id)?.display_name ?? "" }));
      const inputChars = segs.reduce((n, s) => n + s.text.length, 0);
      const run = await withAiRun(ctx, { kind: "meeting_minutes", agent_key: "meeting", title: `Biên bản nháp: ${m.title}`, scope: { meeting_id: m.id, segments: segs.length }, input_redacted: { meeting_id: m.id, segment_ids: segs.map((s) => s.id) }, input_chars: inputChars, idempotency_key: `meeting-minutes:${m.id}:v${existing?.version ?? 0}` }, async () =>
        draftMinutes({ segments: segs.map((s) => ({ id: s.id, speaker_member_id: s.speaker_member_id, speaker_name: s.speaker_member_id ? people.get(s.speaker_member_id)?.full_name ?? null : null, start_ms: s.start_ms, end_ms: s.end_ms, text: s.text })), members, now: new Date(ms(m.start_at)).toISOString(), timezone: m.timezone })
      );
      const out = run.output;
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        if (existing) {
          const r = await q.query("UPDATE meeting_minutes SET issues = $3, decisions = $4, action_items = $5, generated_by = 'agent:meeting', generated_at = $6, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'draft' RETURNING id", [existing.id, existing.version, JSON.stringify(out.issues), JSON.stringify(out.decisions), JSON.stringify(out.action_items), now]);
          if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Biên bản vừa thay đổi. Tải lại trước khi tạo lại.");
        } else {
          await q.query("INSERT INTO meeting_minutes (id, tenant_id, meeting_id, status, issues, decisions, action_items, generated_by, generated_at, version) VALUES ($1,$2,$3,'draft',$4,$5,$6,'agent:meeting',$7,1)", [newId("min"), ctx.tenant.id, m.id, JSON.stringify(out.issues), JSON.stringify(out.decisions), JSON.stringify(out.action_items), now]);
        }
        await ctx.audit(q, { action: "meeting.minutes_generate", object_type: "meeting", object_id: m.id, actor_type: "agent", summary: `AI lập bản nháp biên bản: ${out.decisions.length} kết luận, ${out.action_items.length} đầu việc đề xuất (chưa phát hành, chưa giao việc)` });
      });
      emitMeeting(ctx, m, [ctx.member.id], { kind: "minutes", status: "draft" });
      return { status: 200, body: { data: { run_id: run.run_id, cost_vnd: run.cost_vnd, flags: out.flags, ...(await minutesView(ctx, await requireMeeting(ctx, m.id), null)) }, meta: ctx.meta({ warnings: out.flags }) } };
    }, { required: true })
  );

  /**
   * Chủ trì sửa vấn đề/kết luận/đầu việc (người làm, hạn). Bản nháp: sửa toàn bộ. Đã duyệt/phát hành: chỉ ghi nhận
   * task_id cho đầu việc đã giao (việc tạo qua API công việc của G3).
   */
  app.patch("/api/v1/meetings/:id/minutes", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /meetings/:id/minutes", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ expected_version: z.number().int(), issues: z.array(zPoint).max(40).optional(), decisions: z.array(zPoint).max(40).optional(), action_items: z.array(zItem).max(40).optional(), notes: z.string().max(5000).nullable().optional() }).parse(req.body ?? {});
      const a = await requireMeeting(ctx, (req.params as { id: string }).id);
      requireHost(a, "Chỉ người chủ trì sửa biên bản");
      const min = await loadMinutes(ctx, a.m.id);
      if (!min) throw new DomainError("NOT_FOUND", "Chưa có biên bản");
      assertVersion(min.version, body.expected_version, "Biên bản");
      const validIds = new Set(a.attendees.map((x) => x.member_id));
      let items: Item[] = min.action_items ?? [];
      if (body.action_items) {
        const prevById = new Map(items.map((i) => [i.id, i]));
        const next: Item[] = [];
        for (const it of body.action_items) {
          const prev = it.id ? prevById.get(it.id) : undefined;
          const assignee = it.assignee_member_id ?? null;
          if (assignee && !validIds.has(assignee)) {
            const ok = (await ctx.q<{ status: string }>("SELECT status FROM members WHERE id = $1", [assignee]))[0];
            if (!ok) throw new DomainError("VALIDATION_FAILED", "Người thực hiện không hợp lệ", { fieldErrors: { action_items: "Chọn lại người thực hiện" } });
            if (ok.status !== "active") throw new DomainError("MEMBER_INACTIVE");
          }
          const due = it.due_at ? (Number.isNaN(Date.parse(it.due_at)) ? null : new Date(Date.parse(it.due_at)).toISOString()) : null;
          if (it.due_at && !due) throw new DomainError("VALIDATION_FAILED", "Hạn hoàn thành không hợp lệ", { fieldErrors: { action_items: "Hạn không hợp lệ" } });
          next.push({ id: prev?.id ?? it.id ?? newId("item"), title: it.title, assignee_member_id: assignee, assignee_label: null, due_at: due, due_reason: prev && prev.due_at === due ? prev.due_reason ?? null : due ? "Chủ trì xác nhận" : null, needs_confirmation: needsOf({ assignee_member_id: assignee, due_at: due }, prev?.needs_confirmation), refs: it.refs ?? prev?.refs ?? [], task_id: it.task_id ?? prev?.task_id ?? null, accepted: it.accepted ?? Boolean(it.task_id ?? prev?.task_id) });
        }
        items = next;
      }
      if (min.status !== "draft") {
        // Đã duyệt: chỉ cho ghi nhận việc đã giao (task_id) trên đúng các đầu việc đã duyệt.
        const same = (body.issues === undefined && body.decisions === undefined && body.notes === undefined) && items.length === (min.action_items ?? []).length && items.every((it, i) => {
          const p = min.action_items[i];
          return p && p.id === it.id && p.title === it.title && (p.assignee_member_id ?? null) === it.assignee_member_id && (p.due_at ? new Date(ms(p.due_at)).toISOString() : null) === it.due_at;
        });
        if (!same) throw new DomainError("CONFLICT", "Biên bản đã duyệt: chỉ ghi nhận việc đã giao, không sửa nội dung");
        for (const it of items) {
          const prevTask = min.action_items.find((p) => p.id === it.id)?.task_id ?? null;
          if (it.task_id && it.task_id !== prevTask) {
            if (!it.assignee_member_id || !it.due_at) throw new DomainError("CONFLICT", "Đầu việc còn \"Cần xác nhận\" người làm hoặc hạn, chưa giao được");
            const t = (await ctx.q<TaskAccessRow>("SELECT id, project_id, assignee_member_id, reviewer_member_id, created_by, collaborator_ids FROM tasks WHERE id = $1", [it.task_id]))[0];
            if (!t || !(await canReadTask(ctx, t))) throw new DomainError("NOT_FOUND", "Không tìm thấy công việc vừa giao");
          }
          if (prevTask && it.task_id !== prevTask) throw new DomainError("CONFLICT", "Đầu việc đã giao, không đổi liên kết công việc");
        }
      }
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        const r = await q.query(
          "UPDATE meeting_minutes SET issues = COALESCE($3, issues), decisions = COALESCE($4, decisions), action_items = $5, notes = CASE WHEN $6::boolean THEN $7 ELSE notes END, edited_by = $8, edited_at = $9, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id",
          [min.id, min.version, body.issues ? JSON.stringify(body.issues.map((p) => ({ text: p.text, refs: p.refs ?? [] }))) : null, body.decisions ? JSON.stringify(body.decisions.map((p) => ({ text: p.text, refs: p.refs ?? [] }))) : null, JSON.stringify(items), body.notes !== undefined, body.notes ?? null, ctx.member.id, now]
        );
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Biên bản vừa được sửa. Tải lại trước khi lưu.");
        const linked = items.filter((it) => it.task_id && !(min.action_items ?? []).some((p) => p.id === it.id && p.task_id === it.task_id));
        await ctx.audit(q, { action: linked.length ? "meeting.minutes_assign" : "meeting.minutes_edit", object_type: "meeting", object_id: a.m.id, summary: linked.length ? `Chủ trì giao ${linked.length} đầu việc từ biên bản` : "Chủ trì sửa bản nháp biên bản", after: linked.length ? { task_ids: linked.map((x) => x.task_id) } : undefined });
      });
      emitMeeting(ctx, a.m, [ctx.member.id], { kind: "minutes" });
      return { status: 200, body: { data: await minutesView(ctx, await requireMeeting(ctx, a.m.id), null), meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/meetings/:id/minutes/approve", async (req, reply) =>
    withIdempotency(req, reply, "POST /meetings/:id/minutes/approve", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ expected_version: z.number().int() }).parse(req.body ?? {});
      const a = await requireMeeting(ctx, (req.params as { id: string }).id);
      requireHost(a, "Chỉ người chủ trì duyệt biên bản");
      const min = await loadMinutes(ctx, a.m.id);
      if (!min) throw new DomainError("NOT_FOUND", "Chưa có biên bản");
      assertVersion(min.version, body.expected_version, "Biên bản");
      assertTransition("minutes", min.status, "approved");
      if (min.status === "approved") throw new DomainError("CONFLICT", "Biên bản đã duyệt");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        const r = await q.query("UPDATE meeting_minutes SET status = 'approved', approved_by = $3, approved_at = $4, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'draft' RETURNING id", [min.id, min.version, ctx.member.id, now]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Biên bản vừa thay đổi. Tải lại trước khi duyệt.");
        await ctx.audit(q, { action: "meeting.minutes_approve", object_type: "meeting", object_id: a.m.id, summary: `Duyệt biên bản "${a.m.title}"`, before: { status: "draft" }, after: { status: "approved" } });
        await ctx.outbox(q, { aggregate_type: "meeting", aggregate_id: a.m.id, aggregate_version: Number(min.version) + 1, type: "meeting.minutes_approved", payload: { meeting_id: a.m.id } });
      });
      emitMeeting(ctx, a.m, a.attendees.map((x) => x.member_id), { kind: "minutes", status: "approved" });
      return { status: 200, body: { data: await minutesView(ctx, await requireMeeting(ctx, a.m.id), null), meta: ctx.meta() } };
    }, { required: true })
  );

  /** Phát hành biên bản đã duyệt: gửi tóm tắt vào hội thoại nguồn (người chủ trì là người gửi), thông báo người tham dự. */
  app.post("/api/v1/meetings/:id/minutes/publish", async (req, reply) =>
    withIdempotency(req, reply, "POST /meetings/:id/minutes/publish", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ expected_version: z.number().int() }).parse(req.body ?? {});
      const a = await requireMeeting(ctx, (req.params as { id: string }).id);
      requireHost(a, "Chỉ người chủ trì phát hành biên bản");
      const min = await loadMinutes(ctx, a.m.id);
      if (!min) throw new DomainError("NOT_FOUND", "Chưa có biên bản");
      assertVersion(min.version, body.expected_version, "Biên bản");
      if (min.status === "draft") throw new DomainError("CONFLICT", "Duyệt biên bản trước khi phát hành");
      assertTransition("minutes", min.status, "published");
      const warnings: string[] = [];
      let target: string | null = null;
      for (const cid of [a.m.source_conversation_id, a.m.room_conversation_id]) {
        if (!cid) continue;
        const ca = await conversationAccess(ctx, cid);
        if (ca?.canPost) { target = cid; break; }
      }
      if (!target) warnings.push("Không có hội thoại nguồn bạn gửi được tin; biên bản chỉ hiển thị trong trang cuộc họp");
      const tz = viewerTz(ctx);
      const people = await membersLite(ctx, (min.action_items ?? []).map((i) => i.assignee_member_id));
      const lt = localTime(a.m.start_at, a.m.end_at, tz);
      const lines = [
        `Biên bản cuộc họp "${a.m.title}" (${lt.short}) đã được người chủ trì duyệt.`,
        min.decisions?.length ? `Kết luận:\n${min.decisions.map((d) => `- ${d.text}`).join("\n")}` : null,
        min.action_items?.length ? `Đầu việc:\n${min.action_items.map((i) => `- ${i.title} (${i.assignee_member_id ? people.get(i.assignee_member_id)?.display_name ?? "?" : NEEDS_LABEL}, hạn ${i.due_at ? `${dmyLocal(localTime(i.due_at, i.due_at, tz).date)}` : NEEDS_LABEL})${i.task_id ? " · đã giao" : ""}`).join("\n")}` : null,
        `Xem chi tiết: /meetings/${a.m.id}/minutes`
      ].filter(Boolean);
      const recipients = await ctx.q<{ id: string }>("SELECT id FROM members WHERE id = ANY($1)", [a.attendees.map((x) => x.member_id)]);
      const now = ctx.nowIso();
      let messageId: string | null = null;
      await ctx.tx(async (q) => {
        const r = await q.query("UPDATE meeting_minutes SET status = 'published', published_at = $3, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'approved' RETURNING id", [min.id, min.version, now]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Biên bản vừa thay đổi. Tải lại trước khi phát hành.");
        if (target) messageId = (await appendMessage(ctx, q, { conversation_id: target, sender_member_id: ctx.member.id, kind: "text", body: lines.join("\n\n") })).id;
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: recipients.map((x) => x.id), category: "calendar", kind: "meeting.minutes_published", title: `Biên bản họp: ${a.m.title}`, body: `${min.decisions?.length ?? 0} kết luận, ${min.action_items?.length ?? 0} đầu việc`, link: `/meetings/${a.m.id}/minutes`, object_type: "meeting", object_id: a.m.id, actor_member_id: ctx.member.id, dedupe_key: `meeting.minutes_published:${a.m.id}`, at: now });
        await ctx.audit(q, { action: "meeting.minutes_publish", object_type: "meeting", object_id: a.m.id, summary: `Phát hành biên bản "${a.m.title}"${target ? " vào hội thoại nguồn" : ""}` });
        await ctx.outbox(q, { aggregate_type: "meeting", aggregate_id: a.m.id, aggregate_version: Number(min.version) + 1, type: "meeting.minutes_published", payload: { meeting_id: a.m.id, conversation_id: target } });
      });
      emitMeeting(ctx, a.m, a.attendees.map((x) => x.member_id), { kind: "minutes", status: "published" });
      return { status: 200, body: { data: { conversation_id: target, message_id: messageId, ...(await minutesView(ctx, await requireMeeting(ctx, a.m.id), null)) }, meta: ctx.meta({ warnings }) } };
    }, { required: true })
  );
}
