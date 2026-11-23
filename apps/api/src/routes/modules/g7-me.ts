/**
 * G7 · M40 Cá nhân và cài đặt: hồ sơ (không trường nhạy cảm), trạng thái liên hệ, giờ yên lặng, thông báo theo loại và kênh,
 * thiết bị đã đăng nhập (đánh dấu phiên này, thu hồi phiên khác), xác thực 2 lớp (xác thực lại), đổi mật khẩu (scrypt; thu hồi phiên khác).
 * notification_prefs sửa có phiên bản (expected_version; 409 thì tải lại). Không có hàng → phiên bản 0, lần lưu đầu tạo mới.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import { DomainError, NOTIFICATION_CATEGORIES } from "@taki/contracts";
import { hashPassword } from "@taki/fixtures";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, lite } from "../../lib/common";
import { verifyPassword } from "../auth";
import type { ServerDeps } from "../../server";
import { isoOrNull, liteMap, shortIp } from "./g7-common";
import { memberSearchText } from "./g7-admin";

/** Loại thông báo cấu hình được (thêm Thông báo bắt buộc). Công việc, phê duyệt, thông báo bắt buộc luôn có bản trong app. */
const CATEGORIES: { key: string; label: string; description: string; in_app_locked: boolean }[] = [
  { key: "mention", label: NOTIFICATION_CATEGORIES.mention, description: "Khi ai đó nhắc tên bạn trong chat hoặc bình luận", in_app_locked: false },
  { key: "task", label: NOTIFICATION_CATEGORIES.task, description: "Việc được giao, sắp đến hạn, quá hạn, nghiệm thu", in_app_locked: true },
  { key: "approval", label: NOTIFICATION_CATEGORIES.approval, description: "Hồ sơ cần bạn duyệt và kết quả duyệt", in_app_locked: true },
  { key: "calendar", label: NOTIFICATION_CATEGORIES.calendar, description: "Nhắc lịch họp, thay đổi lịch", in_app_locked: false },
  { key: "announcement", label: "Thông báo bắt buộc", description: "Thông báo cần đọc và xác nhận", in_app_locked: true },
  { key: "system", label: NOTIFICATION_CATEGORIES.system, description: "Bảo mật tài khoản, thay đổi vai trò, bàn giao", in_app_locked: false }
];
const CHANNELS = [
  { key: "in_app", label: "Trong ứng dụng" },
  { key: "push", label: "Thông báo đẩy" },
  { key: "email", label: "Email" }
];
const DEFAULT_CHANNELS: Record<string, { in_app: boolean; push: boolean; email: boolean }> = { mention: { in_app: true, push: true, email: false }, task: { in_app: true, push: true, email: true }, approval: { in_app: true, push: true, email: true }, calendar: { in_app: true, push: true, email: false }, system: { in_app: true, push: false, email: false }, announcement: { in_app: true, push: true, email: true } };

const zHm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Giờ dạng HH:MM");
const zChannel = z.strictObject({ in_app: z.boolean(), push: z.boolean(), email: z.boolean() });

export async function registerMeRoutes(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/me/profile", async (req, reply) => {
    const ctx = req.ctx;
    const m = (await ctx.q<any>("SELECT m.*, d.name AS department_name FROM members m LEFT JOIN departments d ON d.id = m.department_id WHERE m.id = $1", [ctx.member.id]))[0];
    const p = (await ctx.q<any>("SELECT * FROM notification_prefs WHERE member_id = $1", [ctx.member.id]))[0];
    const user = (await ctx.q<{ mfa_enabled: boolean; password_hash: string | null }>("SELECT mfa_enabled, password_hash FROM users WHERE id = $1", [ctx.user.id]))[0];
    const devices = await ctx.q<any>("SELECT id, device_label, platform, ip, created_at, last_seen_at, expires_at FROM sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > $2 AND (tenant_id = $3 OR tenant_id IS NULL) ORDER BY (id = $4) DESC, last_seen_at DESC NULLS LAST", [ctx.user.id, ctx.nowIso(), ctx.tenant.id, ctx.session.id]);
    const people = await liteMap(ctx, [m.manager_id]);
    const channels = { ...DEFAULT_CHANNELS, ...(p?.channels ?? {}) };
    return sendOk(reply, {
      member: { id: m.id, full_name: m.full_name, display_name: m.display_name, email: m.email, title: m.title, employee_code: m.employee_code, department_id: m.department_id, department_name: m.department_name, manager: lite(people, m.manager_id), avatar_color: m.avatar_color, avatar_url: m.avatar_url, kind: m.kind, guest_expires_at: isoOrNull(m.guest_expires_at), timezone: m.timezone, work_hours: m.work_hours, work_location: m.work_location, bio: m.bio, skills: m.skills ?? [], presence: m.presence, presence_note: m.presence_note, version: m.version },
      prefs: { quiet_enabled: p?.quiet_enabled ?? false, quiet_start: p?.quiet_start ?? "22:00", quiet_end: p?.quiet_end ?? "07:00", channels, hide_on_lockscreen: p?.hide_on_lockscreen ?? true, enter_to_send: p?.enter_to_send ?? true, language: p?.language ?? "vi", appearance: p?.appearance ?? "light", focus_until: isoOrNull(p?.focus_until), version: p ? p.version : 0, updated_at: isoOrNull(p?.updated_at) },
      categories: CATEGORIES,
      channels: CHANNELS,
      languages: [{ key: "vi", label: "Tiếng Việt", available: true }, { key: "en", label: "English", available: false, reason: "Giao diện tiếng Anh chưa sẵn sàng" }],
      appearances: [{ key: "light", label: "Sáng", available: true }, { key: "dark", label: "Tối", available: false, reason: "Giao diện tối chưa sẵn sàng" }, { key: "system", label: "Theo thiết bị", available: false, reason: "Cần giao diện tối" }],
      devices: devices.map((d) => ({ id: d.id, device: d.device_label ?? "Thiết bị không rõ", platform: d.platform, ip: shortIp(d.ip), created_at: iso(d.created_at), last_seen_at: isoOrNull(d.last_seen_at), expires_at: iso(d.expires_at), current: d.id === ctx.session.id })),
      security: { mfa_enabled: Boolean(user?.mfa_enabled), mfa_required_by_tenant: Boolean(ctx.tenant.settings.mfa_required), has_password: Boolean(user?.password_hash), step_up_valid_until: ctx.session.mfa_verified_at ? new Date(Date.parse(ctx.session.mfa_verified_at) + 15 * 60_000).toISOString() : null },
      quiet_hours_note: "Tạm dừng thông báo đẩy và email trong khung giờ này (trừ cuộc họp và nhắc việc quan trọng); thông báo vẫn có trong ứng dụng"
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.put("/api/v1/me/preferences", async (req, reply) =>
    withIdempotency(req, reply, "PUT /me/preferences", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({
        quiet_enabled: z.boolean(),
        quiet_start: zHm,
        quiet_end: zHm,
        channels: z.record(z.enum(["mention", "task", "approval", "calendar", "system", "announcement"]), zChannel),
        hide_on_lockscreen: z.boolean(),
        enter_to_send: z.boolean(),
        language: z.enum(["vi", "en"]),
        appearance: z.enum(["light", "dark", "system"]),
        expected_version: z.number().int().min(0)
      }).parse(req.body ?? {});
      if (body.quiet_enabled && body.quiet_start === body.quiet_end) throw new DomainError("VALIDATION_FAILED", "Giờ bắt đầu và kết thúc phải khác nhau", { fieldErrors: { quiet_end: "Trùng giờ bắt đầu" } });
      if (body.language !== "vi") throw new DomainError("CAPABILITY_UNAVAILABLE", "Giao diện tiếng Anh chưa sẵn sàng");
      if (body.appearance !== "light") throw new DomainError("CAPABILITY_UNAVAILABLE", "Giao diện tối chưa sẵn sàng");
      const channels: Record<string, { in_app: boolean; push: boolean; email: boolean }> = { ...DEFAULT_CHANNELS, ...body.channels };
      // Công việc, phê duyệt, thông báo bắt buộc luôn có bản trong ứng dụng (không làm mất yêu cầu cá nhân)
      for (const c of CATEGORIES) if (c.in_app_locked) channels[c.key] = { ...channels[c.key], in_app: true };
      const cur = (await ctx.q<{ version: number; channels: any; quiet_enabled: boolean; quiet_start: string | null; quiet_end: string | null }>("SELECT version, channels, quiet_enabled, quiet_start, quiet_end FROM notification_prefs WHERE member_id = $1", [ctx.member.id]))[0];
      assertVersion(cur ? cur.version : 0, body.expected_version, "Cài đặt cá nhân");
      const now = ctx.nowIso();
      const version = await ctx.tx(async (q) => {
        let v: number;
        if (!cur) {
          await q.query("INSERT INTO notification_prefs (tenant_id, member_id, channels, quiet_enabled, quiet_start, quiet_end, hide_on_lockscreen, enter_to_send, language, appearance, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,1) ON CONFLICT DO NOTHING", [ctx.tenant.id, ctx.member.id, JSON.stringify(channels), body.quiet_enabled, body.quiet_start, body.quiet_end, body.hide_on_lockscreen, body.enter_to_send, body.language, body.appearance, now]);
          v = 1;
        } else {
          const u = await q.query<{ version: number }>("UPDATE notification_prefs SET channels = $2, quiet_enabled = $3, quiet_start = $4, quiet_end = $5, hide_on_lockscreen = $6, enter_to_send = $7, language = $8, appearance = $9, updated_at = $10, version = version + 1 WHERE member_id = $1 AND version = $11 RETURNING version", [ctx.member.id, JSON.stringify(channels), body.quiet_enabled, body.quiet_start, body.quiet_end, body.hide_on_lockscreen, body.enter_to_send, body.language, body.appearance, now, body.expected_version]);
          if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Cài đặt vừa được lưu ở thiết bị khác; tải lại để xem bản mới nhất", { currentVersion: cur.version });
          v = u.rows[0].version;
        }
        await ctx.audit(q, { action: "notification.prefs_updated", object_type: "member", object_id: ctx.member.id, summary: "Cập nhật cài đặt thông báo cá nhân", before: cur ? { quiet_enabled: cur.quiet_enabled, quiet_start: cur.quiet_start, quiet_end: cur.quiet_end } : null, after: { quiet_enabled: body.quiet_enabled, quiet_start: body.quiet_start, quiet_end: body.quiet_end } });
        return v;
      });
      return { status: 200, body: { data: { version, channels, quiet_enabled: body.quiet_enabled, quiet_start: body.quiet_start, quiet_end: body.quiet_end, hide_on_lockscreen: body.hide_on_lockscreen, enter_to_send: body.enter_to_send, language: body.language, appearance: body.appearance, updated_at: now }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.patch("/api/v1/me/profile", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /me/profile", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ bio: z.string().trim().max(500).nullable().optional(), skills: z.array(z.string().trim().min(1).max(40)).max(12).optional(), work_hours: z.string().trim().max(60).nullable().optional(), expected_version: z.number().int() }).parse(req.body ?? {});
      const m = (await ctx.q<any>("SELECT id, full_name, display_name, email, title, skills, bio, work_hours, version FROM members WHERE id = $1", [ctx.member.id]))[0];
      assertVersion(m.version, body.expected_version, "Hồ sơ");
      const after = { bio: body.bio === undefined ? m.bio : body.bio, skills: body.skills ? [...new Set(body.skills)] : m.skills, work_hours: body.work_hours === undefined ? m.work_hours : body.work_hours };
      const version = await ctx.tx(async (q) => {
        const u = await q.query<{ version: number }>("UPDATE members SET bio = $2, skills = $3, work_hours = $4, search_text = $5, updated_at = $6, version = version + 1 WHERE id = $1 AND version = $7 RETURNING version", [m.id, after.bio, after.skills, after.work_hours, memberSearchText({ ...m, skills: after.skills }), ctx.nowIso(), body.expected_version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Hồ sơ vừa được sửa ở nơi khác", { currentVersion: m.version });
        await ctx.audit(q, { action: "profile.updated", object_type: "member", object_id: m.id, summary: "Sửa giới thiệu, chuyên môn, giờ làm việc", after: { skills: after.skills, work_hours: after.work_hours } });
        return u.rows[0].version;
      });
      return { status: 200, body: { data: { ...after, version }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/me/sessions/:id/revoke", async (req, reply) =>
    withIdempotency(req, reply, "POST /me/sessions/:id/revoke", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const s = (await ctx.q<{ id: string; user_id: string; revoked_at: Date | null; device_label: string | null }>("SELECT id, user_id, revoked_at, device_label FROM sessions WHERE id = $1", [id]))[0];
      if (!s || s.user_id !== ctx.user.id) throw new DomainError("NOT_FOUND");
      if (id === ctx.session.id) throw new DomainError("CONFLICT", "Đây là phiên đang dùng; chọn Đăng xuất để kết thúc phiên này");
      if (s.revoked_at) return { status: 200, body: { data: { id, revoked: true, already: true }, meta: ctx.meta() } };
      await ctx.tx(async (q) => {
        await q.query("UPDATE sessions SET revoked_at = $2, revoked_reason = 'user' WHERE id = $1 AND revoked_at IS NULL", [id, ctx.nowIso()]);
        await ctx.audit(q, { action: "session.revoked", object_type: "member", object_id: ctx.member.id, summary: `Tự thu hồi phiên ${s.device_label ?? id}` });
      });
      return { status: 200, body: { data: { id, revoked: true, already: false }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/me/mfa", async (req, reply) =>
    withIdempotency(req, reply, "POST /me/mfa", async () => {
      const ctx = req.ctx;
      ctx.requireStepUp();
      const body = z.strictObject({ enabled: z.boolean() }).parse(req.body ?? {});
      if (!body.enabled && ctx.tenant.settings.mfa_required) throw new DomainError("CONFLICT", "Doanh nghiệp bắt buộc xác thực 2 lớp; không tắt được");
      await ctx.tx(async (q) => {
        await q.query("UPDATE users SET mfa_enabled = $2 WHERE id = $1", [ctx.user.id, body.enabled]);
        await ctx.audit(q, { action: "user.mfa_changed", object_type: "member", object_id: ctx.member.id, summary: body.enabled ? "Bật xác thực 2 lớp" : "Tắt xác thực 2 lớp", after: { mfa_enabled: body.enabled } });
      });
      return { status: 200, body: { data: { mfa_enabled: body.enabled }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/me/password", async (req, reply) =>
    withIdempotency(req, reply, "POST /me/password", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ current_password: z.string().min(1).max(200), new_password: z.string().min(10, "Mật khẩu mới tối thiểu 10 ký tự").max(200) }).parse(req.body ?? {});
      const u = (await ctx.q<{ password_hash: string | null }>("SELECT password_hash FROM users WHERE id = $1", [ctx.user.id]))[0];
      if (!verifyPassword(body.current_password, u?.password_hash ?? null)) {
        await ctx.tx((q) => ctx.audit(q, { action: "user.password_changed", object_type: "member", object_id: ctx.member.id, summary: "Đổi mật khẩu thất bại: mật khẩu hiện tại không đúng", outcome: "denied" }));
        throw new DomainError("VALIDATION_FAILED", "Mật khẩu hiện tại không đúng", { fieldErrors: { current_password: "Không đúng" } });
      }
      if (!/[A-Za-zÀ-ỹ]/.test(body.new_password) || !/\d/.test(body.new_password)) throw new DomainError("VALIDATION_FAILED", "Mật khẩu mới cần có cả chữ và số", { fieldErrors: { new_password: "Cần chữ và số" } });
      if (body.new_password === body.current_password) throw new DomainError("VALIDATION_FAILED", "Mật khẩu mới phải khác mật khẩu hiện tại", { fieldErrors: { new_password: "Trùng mật khẩu cũ" } });
      const hash = hashPassword(body.new_password, randomBytes(12).toString("hex"));
      const revoked = await ctx.tx(async (q) => {
        await q.query("UPDATE users SET password_hash = $2 WHERE id = $1", [ctx.user.id, hash]);
        const r = await q.query("UPDATE sessions SET revoked_at = $3, revoked_reason = 'password_changed' WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL RETURNING id", [ctx.user.id, ctx.session.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "user.password_changed", object_type: "member", object_id: ctx.member.id, summary: `Đổi mật khẩu; thu hồi ${r.rows.length} phiên khác` });
        return r.rows.length;
      });
      return { status: 200, body: { data: { changed: true, other_sessions_revoked: revoked }, meta: ctx.meta() } };
    }, { required: true })
  );
}
