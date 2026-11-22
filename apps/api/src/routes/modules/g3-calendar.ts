/**
 * S18 Lịch biên tập và xuất bản (/calendar). Lưu giờ địa phương + timezone + UTC; giờ không tồn tại hoặc
 * trùng do DST phải chọn rõ (không lấy giờ trình duyệt làm nguồn duy nhất). Lịch dự kiến (planned/approved) khác
 * lịch đã gửi CMS: chỉ "lên lịch thật" mới tạo changeset content.schedule qua gateway. Trạng thái CMS đã nhận/đã
 * đăng được suy ra từ command + verify của worker, không ghi tay. Huỷ lịch đã gửi CMS phải đối soát remote (T055).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { assertTransition, CONTENT_TRANSITIONS, localToUtc, newId, SCHEDULE_TRANSITIONS } from "@taki/domain";
import { createChangeset } from "@taki/runtime";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { actorOf, assertVersion, gatewayCtx } from "../../lib/scope";
import { loadContent, loadRevision, rows, userNames } from "./g3-shared";

const zLocal = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Định dạng YYYY-MM-DDTHH:mm");

export function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Đổi giờ địa phương → UTC; DST nonexistent/ambiguous phải được người dùng chọn rõ. */
export function resolveLocal(local: string, tz: string, choice?: string | null): string {
  if (!validTimezone(tz)) throw new DomainError("VALIDATION_FAILED", `Múi giờ không hợp lệ: ${tz}`, { fieldErrors: { timezone: "Không hợp lệ" } });
  let r: ReturnType<typeof localToUtc>;
  try {
    r = localToUtc(local, tz);
  } catch (e) {
    throw new DomainError("VALIDATION_FAILED", (e as Error).message, { fieldErrors: { local_datetime: "Sai định dạng" } });
  }
  if (r.issue === "nonexistent") throw new DomainError("VALIDATION_FAILED", `Giờ ${local.replace("T", " ")} không tồn tại ở ${tz} (chuyển giờ mùa hè). Chọn giờ khác.`, { fieldErrors: { local_datetime: "Giờ không tồn tại do DST" }, context: { issue: "nonexistent", candidates: [] } });
  if (r.issue === "ambiguous") {
    if (!choice) throw new DomainError("VALIDATION_FAILED", `Giờ ${local.replace("T", " ")} xảy ra hai lần ở ${tz} (lùi giờ). Chọn rõ thời điểm UTC.`, { fieldErrors: { utc_choice: "Cần chọn một trong hai thời điểm" }, context: { issue: "ambiguous", candidates: r.candidates } });
    const norm = new Date(choice).toISOString();
    if (!r.candidates.includes(norm)) throw new DomainError("VALIDATION_FAILED", "Thời điểm UTC chọn không khớp giờ địa phương", { fieldErrors: { utc_choice: "Không khớp" }, context: { issue: "ambiguous", candidates: r.candidates } });
    return norm;
  }
  return r.utc!;
}

interface ScheduleRow { id: string; project_id: string; site_id: string; content_id: string; changeset_id: string | null; local_datetime: string; timezone: string; utc_at: unknown; state: string; remote_schedule_id: string | null; channel: string; created_by: string; cancelled_by: string | null; cancel_reason: string | null; version: number; created_at: unknown; updated_at: unknown }

async function loadSchedule(q: Queryable, projectId: string, id: string): Promise<ScheduleRow> {
  const s = (await rows<ScheduleRow>(q, "SELECT * FROM schedules WHERE id = $1 AND project_id = $2 FOR UPDATE", [id, projectId]))[0];
  if (!s) throw new DomainError("NOT_FOUND");
  return s;
}

function contentReady(item: { state: string; approved_revision_id: string | null; current_revision_id: string | null }) {
  return item.state === "approved" && Boolean(item.approved_revision_id) && item.approved_revision_id === item.current_revision_id;
}

/** Trạng thái hiển thị: lịch đã tạo changeset lấy theo command/verify của worker (không ghi tay "đã đăng"). */
function effectiveState(s: { state: string }, cmd: { state: string; verification: { state?: string } | null } | null): { state: string; derived: boolean } {
  if (s.state !== "scheduled_local" || !cmd) return { state: s.state, derived: false };
  if (cmd.verification?.state === "published_verified") return { state: "published_verified", derived: true };
  if (cmd.state === "succeeded") return { state: "accepted_remote", derived: true };
  return { state: s.state, derived: false };
}

function addDays(ymd: string, n: number): string {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

async function cancelSchedule(ctx: Ctx, id: string, expectedVersion: number, reason: string) {
  const p = ctx.requireProject();
  return ctx.tx(async (q) => {
    const s = await loadSchedule(q, p.id, id);
    assertVersion(s.version, expectedVersion, "Lịch");
    if (["cancelled", "failed", "published_verified", "accepted_remote"].includes(s.state)) throw new DomainError("CONFLICT", `Lịch đang ${s.state}: không huỷ được bằng thao tác này`);
    let note = "Huỷ lịch dự kiến (chưa gửi CMS)";
    if (s.state === "scheduled_local" && s.changeset_id) {
      const cs = (await rows<{ id: string; status: string }>(q, "SELECT id, status FROM changesets WHERE id = $1", [s.changeset_id]))[0];
      const cmd = (await rows<{ state: string }>(q, "SELECT state FROM action_commands WHERE changeset_id = $1 ORDER BY created_at DESC LIMIT 1", [s.changeset_id]))[0];
      if (cmd || (cs && !["draft", "preflight_failed", "ready", "awaiting_approval", "approved", "invalidated", "cancelled"].includes(cs.status))) {
        throw new DomainError("CONFLICT", `Lịch đã gửi tới CMS (changeset ${s.changeset_id} đang ${cmd?.state ?? cs?.status}): cần changeset huỷ lịch trên CMS và đối soát remote trước khi báo huỷ xong`, { context: { changeset_id: s.changeset_id } });
      }
      if (cs && cs.status !== "cancelled") {
        await q.query("UPDATE changeset_approvals SET state = 'invalidated' WHERE changeset_id = $1 AND state IN ('approved','pending')", [cs.id]);
        await q.query("UPDATE changesets SET status = 'cancelled', updated_at = $2, version = version + 1 WHERE id = $1", [cs.id, ctx.nowIso()]);
      }
      const item = await loadContent(q, p.id, s.content_id, true);
      if (item.state === "scheduled") {
        assertTransition("content", CONTENT_TRANSITIONS, item.state, "approved");
        await q.query("UPDATE content_items SET state = 'approved', updated_at = $2, version = version + 1 WHERE id = $1", [item.id, ctx.nowIso()]);
      }
      note = `Huỷ lịch nội bộ; changeset ${s.changeset_id} chưa gửi CMS nên được huỷ, không cần đối soát remote`;
    }
    assertTransition("schedule", SCHEDULE_TRANSITIONS, s.state, "cancelled");
    await q.query("UPDATE schedules SET state = 'cancelled', cancelled_by = $2, cancel_reason = $3, updated_at = $4, version = version + 1 WHERE id = $1", [s.id, ctx.user.id, reason, ctx.nowIso()]);
    await ctx.audit(q, { action: "schedule.cancel", object_type: "schedule", object_id: s.id, summary: `${note}. Lý do: ${reason}`, before: { state: s.state }, after: { state: "cancelled" } });
    return { id: s.id, state: "cancelled", version: s.version + 1, note };
  });
}

export async function registerCalendar(app: FastifyInstance) {
  app.get("/api/v1/calendar", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("calendar.read");
    const p = ctx.requireProject();
    const qs = req.query as { month?: string; site_id?: string };
    if (qs.site_id) await ctx.site(qs.site_id);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: ctx.tenant.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(ctx.now());
    const month = qs.month && /^\d{4}-\d{2}$/.test(qs.month) ? qs.month : today.slice(0, 7);
    const first = `${month}-01`;
    const dow = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7; // Thứ Hai = 0
    const gridStart = addDays(first, -dow);
    const gridEnd = addDays(gridStart, 41);
    const list = await ctx.q<any>(
      `SELECT s.*, c.title, c.state AS content_state, c.author_display, c.expert_user_id, c.approved_revision_id, c.current_revision_id, c.target_url, cs.status AS changeset_status,
         (SELECT row_to_json(a) FROM (SELECT state, verification FROM action_commands WHERE changeset_id = s.changeset_id ORDER BY created_at DESC LIMIT 1) a) AS command
       FROM schedules s JOIN content_items c ON c.id = s.content_id LEFT JOIN changesets cs ON cs.id = s.changeset_id
       WHERE s.project_id = $1 AND ($2::text IS NULL OR s.site_id = $2) AND left(s.local_datetime, 10) BETWEEN $3 AND $4 ORDER BY s.utc_at`,
      [p.id, qs.site_id || null, gridStart, gridEnd]
    );
    const names = await userNames(ctx, list.flatMap((s: any) => [s.created_by, s.cancelled_by, s.expert_user_id]));
    const active = list.filter((s: any) => !["cancelled", "failed"].includes(s.state));
    const weekOf = (ymd: string) => addDays(ymd, -((new Date(`${ymd}T00:00:00Z`).getUTCDay() + 6) % 7));
    const items = list.map((s: any) => {
      const eff = effectiveState(s, s.command);
      const date = s.local_datetime.slice(0, 10);
      const ready = contentReady(s);
      const conflicts: string[] = [];
      if (!["cancelled", "failed"].includes(s.state)) {
        if (!ready && !["publishing", "published_verified", "monitoring"].includes(s.content_state)) {
          const hoursLeft = (Date.parse(String(iso(s.utc_at))) - ctx.now().getTime()) / 3_600_000;
          if (hoursLeft < 48) conflicts.push("Chưa duyệt nội dung mà còn dưới 48 giờ tới lịch đăng");
        }
        if (s.expert_user_id) {
          const load = active.filter((x: any) => x.expert_user_id === s.expert_user_id && weekOf(x.local_datetime.slice(0, 10)) === weekOf(date) && !contentReady(x)).length;
          if (load >= 3) conflicts.push(`Chuyên gia ${names.get(s.expert_user_id)} có ${load} bài cần duyệt trong tuần`);
        }
        const same = active.filter((x: any) => x.id !== s.id && x.site_id === s.site_id && String(iso(x.utc_at)).slice(0, 13) === String(iso(s.utc_at)).slice(0, 13)).length;
        if (same) conflicts.push("Trùng giờ đăng với bài khác cùng website");
      }
      return {
        id: s.id, content_id: s.content_id, title: s.title, content_state: s.content_state, author: s.author_display, expert_name: s.expert_user_id ? names.get(s.expert_user_id) : null,
        local_datetime: s.local_datetime, timezone: s.timezone, utc_at: iso(s.utc_at), date, state: s.state, effective_state: eff.state, derived_from_command: eff.derived,
        remote_confirmed: ["accepted_remote", "published_verified"].includes(eff.state), changeset_id: s.changeset_id, changeset_status: s.changeset_status, command_state: s.command?.state ?? null,
        content_ready: ready, review_deadline: ready ? null : addDays(date, -2), created_by_name: names.get(s.created_by) ?? s.created_by, cancelled_by_name: s.cancelled_by ? names.get(s.cancelled_by) : null, cancel_reason: s.cancel_reason, version: s.version, conflicts
      };
    });
    const scheduledIds = new Set(active.map((s: any) => s.content_id));
    const allActive = await ctx.q<{ content_id: string }>("SELECT content_id FROM schedules WHERE project_id = $1 AND state NOT IN ('cancelled','failed','published_verified')", [p.id]);
    for (const a of allActive) scheduledIds.add(a.content_id);
    const candidates = await ctx.q<any>("SELECT id, title, state, author_display, approved_revision_id, current_revision_id, site_id FROM content_items WHERE project_id = $1 AND state IN ('approved','editorial_review','factual_review','drafting','changes_requested') AND ($2::text IS NULL OR site_id = $2) ORDER BY state, title", [p.id, qs.site_id || null]);
    const nowMs = ctx.now().getTime();
    const sites = await ctx.sites();
    return sendOk(reply, {
      month, grid_start: gridStart, grid_end: gridEnd, today,
      items,
      week_queue: items.filter((s: any) => !["cancelled", "failed"].includes(s.state) && Date.parse(s.utc_at) >= nowMs && Date.parse(s.utc_at) < nowMs + 7 * 86_400_000),
      unscheduled: candidates.filter((c: any) => !scheduledIds.has(c.id)).map((c: any) => ({ id: c.id, title: c.title, state: c.state, author: c.author_display, ready: contentReady(c), site_id: c.site_id })),
      sites: sites.map((s) => ({ id: s.id, domain: s.domain, timezone: s.timezone })),
      can: { manage: ctx.has("calendar.manage"), commit: ctx.has("calendar.manage") && ctx.has("publish.request") }
    }, ctx.meta({ warnings: ["Lịch dự kiến khác lịch CMS đã xác nhận; trạng thái CMS lấy từ lệnh xuất bản và bước xác minh"] }));
  });

  app.post("/api/v1/schedules", async (req, reply) =>
    withIdempotency(req, reply, "POST /schedules", async () => {
      const ctx = req.ctx;
      ctx.require("calendar.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({ content_id: z.string().min(1), local_datetime: zLocal, timezone: z.string().min(1).max(64).optional(), utc_choice: z.string().optional() }).parse(req.body ?? {});
      // PGlite một kết nối: nạp cache site TRƯỚC transaction (ctx.site trong tx không mở truy vấn lồng)
      await ctx.sites();
      const out = await ctx.tx(async (q) => {
        const item = await loadContent(q, p.id, body.content_id);
        const site = await ctx.site(item.site_id);
        const tz = body.timezone ?? site.timezone;
        const utc = resolveLocal(body.local_datetime, tz, body.utc_choice);
        if (Date.parse(utc) <= ctx.now().getTime()) throw new DomainError("VALIDATION_FAILED", "Thời điểm đăng đã qua", { fieldErrors: { local_datetime: "Phải ở tương lai" } });
        if (["archived", "published_verified", "monitoring", "publishing"].includes(item.state)) throw new DomainError("CONFLICT", `Bài đang ${item.state}: không đặt lịch đăng`);
        const ex = await rows(q, "SELECT id FROM schedules WHERE content_id = $1 AND state NOT IN ('cancelled','failed','published_verified')", [item.id]);
        if (ex.length) throw new DomainError("CONFLICT", "Bài đã có lịch đang hiệu lực: kéo/đổi lịch đó thay vì tạo lịch mới");
        const state = contentReady(item) ? "approved" : "planned";
        const id = newId("sch");
        const now = ctx.nowIso();
        await q.query("INSERT INTO schedules (id, tenant_id, project_id, site_id, content_id, changeset_id, local_datetime, timezone, utc_at, state, channel, created_by, version, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,NULL,$6,$7,$8,$9,'cms',$10,1,$11,$11)", [id, ctx.tenant.id, p.id, item.site_id, item.id, body.local_datetime, tz, utc, state, ctx.user.id, now]);
        await ctx.audit(q, { action: "schedule.create", object_type: "schedule", object_id: id, summary: `Lịch ${state === "planned" ? "dự kiến (bài chưa duyệt, không tự đăng)" : "cho bản đã duyệt"}: ${body.local_datetime.replace("T", " ")} ${tz} = ${utc}`, after: { utc_at: utc, state } });
        return { id, state, utc_at: utc, timezone: tz, local_datetime: body.local_datetime, version: 1 };
      });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Kéo lịch: chỉ đổi lịch dự kiến; lịch đã gửi CMS cần changeset đổi lịch. */
  app.patch("/api/v1/schedules/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /schedules/:id", async () => {
      const ctx = req.ctx;
      ctx.require("calendar.manage");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({ expected_version: z.number().int().min(1), local_datetime: zLocal, timezone: z.string().min(1).max(64).optional(), utc_choice: z.string().optional() }).parse(req.body ?? {});
      const out = await ctx.tx(async (q) => {
        const s = await loadSchedule(q, p.id, id);
        assertVersion(s.version, body.expected_version, "Lịch");
        if (!["planned", "approved"].includes(s.state)) throw new DomainError("CONFLICT", "Lịch đã gửi CMS: đổi lịch cần changeset mới, không kéo trực tiếp");
        const tz = body.timezone ?? s.timezone;
        const utc = resolveLocal(body.local_datetime, tz, body.utc_choice);
        if (Date.parse(utc) <= ctx.now().getTime()) throw new DomainError("VALIDATION_FAILED", "Thời điểm đăng đã qua", { fieldErrors: { local_datetime: "Phải ở tương lai" } });
        await q.query("UPDATE schedules SET local_datetime = $2, timezone = $3, utc_at = $4, updated_at = $5, version = version + 1 WHERE id = $1", [s.id, body.local_datetime, tz, utc, ctx.nowIso()]);
        await ctx.audit(q, { action: "schedule.move", object_type: "schedule", object_id: s.id, summary: `Đổi lịch dự kiến ${s.local_datetime.replace("T", " ")} → ${body.local_datetime.replace("T", " ")} ${tz} (không tự đăng)`, before: { utc_at: iso(s.utc_at) }, after: { utc_at: utc } });
        return { id: s.id, state: s.state, utc_at: utc, version: s.version + 1 };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Lên lịch thật: chỉ bản đã duyệt; tạo changeset content.schedule qua gateway (preflight + duyệt theo hash). */
  app.post("/api/v1/schedules/:id/commit", async (req, reply) =>
    withIdempotency(req, reply, "POST /schedules/:id/commit", async () => {
      const ctx = req.ctx;
      ctx.require("calendar.manage", "publish.request");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({ expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const out = await ctx.tx(async (q) => {
        const s = await loadSchedule(q, p.id, id);
        assertVersion(s.version, body.expected_version, "Lịch");
        if (!["planned", "approved"].includes(s.state)) throw new DomainError("CONFLICT", `Lịch đang ${s.state}`);
        const item = await loadContent(q, p.id, s.content_id, true);
        if (!contentReady(item)) throw new DomainError("HARD_BLOCKER", "Bài chưa được duyệt nội dung cho bản hiện tại: lịch chỉ là dự kiến, không gửi CMS");
        if (Date.parse(String(iso(s.utc_at))) <= ctx.now().getTime()) throw new DomainError("VALIDATION_FAILED", "Thời điểm đăng đã qua: đổi lịch trước");
        const rev = (await loadRevision(q, item.id, item.approved_revision_id))!;
        if (s.state === "planned") assertTransition("schedule", SCHEDULE_TRANSITIONS, "planned", "approved");
        assertTransition("schedule", SCHEDULE_TRANSITIONS, "approved", "scheduled_local");
        assertTransition("content", CONTENT_TRANSITIONS, item.state, "scheduled");
        const cs = await createChangeset(q, gatewayCtx(ctx), actorOf(ctx), {
          site_id: item.site_id, operation: "content.schedule", title: `Lên lịch: ${item.title} (${s.local_datetime.replace("T", " ")} ${s.timezone})`, target_ids: [item.id], scope_urls: [item.target_url],
          content_id: item.id, content_revision_id: rev.id, after_payload: { title: rev.title, slug: rev.slug, status: "future", body_hash: rev.body_hash, author: item.author_display, scheduled_utc: iso(s.utc_at), scheduled_local: s.local_datetime, timezone: s.timezone }
        });
        await q.query("UPDATE schedules SET state = 'scheduled_local', changeset_id = $2, updated_at = $3, version = version + 1 WHERE id = $1", [s.id, cs.id, ctx.nowIso()]);
        await q.query("UPDATE content_items SET state = 'scheduled', updated_at = $2, version = version + 1 WHERE id = $1", [item.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "schedule.commit", object_type: "schedule", object_id: s.id, summary: `Tạo changeset ${cs.id} content.schedule cho revision ${rev.revision_no}; cần preflight và duyệt theo hash trước khi gửi CMS`, after: { changeset_id: cs.id } });
        return { id: s.id, state: "scheduled_local", changeset_id: cs.id, version: s.version + 1 };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/schedules/:id/cancel", async (req, reply) =>
    withIdempotency(req, reply, "POST /schedules/:id/cancel", async () => {
      const ctx = req.ctx;
      ctx.require("calendar.manage");
      const body = z.strictObject({ expected_version: z.number().int().min(1), reason: z.string().trim().min(5).max(500) }).parse(req.body ?? {});
      const out = await cancelSchedule(ctx, (req.params as { id: string }).id, body.expected_version, body.reason);
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.delete("/api/v1/schedules/:id", async (req, reply) =>
    withIdempotency(req, reply, "DELETE /schedules/:id", async () => {
      const ctx = req.ctx;
      ctx.require("calendar.manage");
      const qs = z.object({ expected_version: z.coerce.number().int().min(1), reason: z.string().trim().min(5).max(500) }).parse(req.query ?? {});
      const out = await cancelSchedule(ctx, (req.params as { id: string }).id, qs.expected_version, qs.reason);
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );
}
