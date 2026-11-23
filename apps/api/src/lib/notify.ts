/**
 * Tạo thông báo có trọng tâm (đặc tả mục 2, 15): nhắc tên, việc được giao, yêu cầu duyệt, lịch, thông báo bắt buộc, hệ thống.
 * - Chống gửi lặp: dedupe_key duy nhất theo người nhận.
 * - Tắt thông báo nhóm/giờ yên lặng không làm mất yêu cầu giao việc hoặc yêu cầu duyệt cá nhân: bản ghi trong app luôn được tạo;
 *   giờ yên lặng chỉ hoãn kênh đẩy (push/email) và ghi suppressed_reason.
 * - Không chép nội dung nhạy cảm: tiêu đề/nội dung ngắn; khi mở, đối tượng được kiểm tra quyền lại.
 * Dùng được trong request (ctx) và trong consumer/job (q + tenant).
 */
import type { Queryable } from "@taki/db";
import { inQuietHours, localParts, newId } from "@taki/domain";
import type { NotificationCategory } from "@taki/contracts";
import { realtime } from "../realtime";

export interface NotifyInput {
  tenant_id: string;
  member_ids: string[];
  category: NotificationCategory | "announcement";
  kind: string;
  title: string;
  body?: string | null;
  link?: string | null;
  object_type?: string | null;
  object_id?: string | null;
  actor_member_id?: string | null;
  priority?: "normal" | "high" | "urgent";
  /** Khoá chống lặp (theo người nhận). Mặc định: kind:object_id */
  dedupe_key?: string | null;
  at: string;
  /** Không gửi cho chính người thực hiện (mặc định true) */
  skip_actor?: boolean;
}

const ALWAYS_IN_APP = new Set(["task", "approval", "announcement"]);

export async function notify(q: Queryable, n: NotifyInput): Promise<string[]> {
  const ids: string[] = [];
  const recipients = [...new Set(n.member_ids)].filter((m) => !(n.skip_actor !== false && m === n.actor_member_id));
  if (!recipients.length) return ids;
  const prefs = (await q.query<{ member_id: string; channels: any; quiet_enabled: boolean; quiet_start: string | null; quiet_end: string | null; focus_until: Date | null }>("SELECT member_id, channels, quiet_enabled, quiet_start, quiet_end, focus_until FROM notification_prefs WHERE member_id = ANY($1)", [recipients])).rows;
  const tz = (await q.query<{ id: string; timezone: string; status: string }>("SELECT id, timezone, status FROM members WHERE id = ANY($1)", [recipients])).rows;
  for (const mid of recipients) {
    const m = tz.find((x) => x.id === mid);
    if (!m || m.status === "offboarded") continue;
    const p = prefs.find((x) => x.member_id === mid);
    const cat = n.category;
    const ch = p?.channels?.[cat] ?? { in_app: true, push: true, email: false };
    if (ch.in_app === false && !ALWAYS_IN_APP.has(cat) && n.priority !== "urgent") continue;
    const local = localParts(n.at, m.timezone || "Asia/Ho_Chi_Minh");
    const quiet = Boolean(p?.quiet_enabled && inQuietHours(local.minutes, p.quiet_start, p.quiet_end));
    const focus = Boolean(p?.focus_until && new Date(p.focus_until).getTime() > Date.parse(n.at));
    const channels = ["in_app"];
    let suppressed: string | null = null;
    if (n.priority === "urgent" || (!quiet && !focus)) {
      if (ch.push) channels.push("push");
      if (ch.email) channels.push("email");
    } else suppressed = quiet ? "quiet_hours" : "focus_mode";
    const id = newId("ntf");
    const dedupe = n.dedupe_key ?? (n.object_id ? `${n.kind}:${n.object_id}` : null);
    const r = await q.query<{ id: string }>(
      `INSERT INTO notifications (id, tenant_id, member_id, category, kind, title, body, link, object_type, object_id, actor_member_id, priority, dedupe_key, suppressed_reason, channels, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) ON CONFLICT (tenant_id, member_id, dedupe_key) DO NOTHING RETURNING id`,
      [id, n.tenant_id, mid, cat, n.kind, n.title.slice(0, 200), n.body ? n.body.slice(0, 300) : null, n.link ?? null, n.object_type ?? null, n.object_id ?? null, n.actor_member_id ?? null, n.priority ?? "normal", dedupe, suppressed, channels, n.at]
    );
    if (r.rows[0]) {
      ids.push(id);
      // Phát ngay: notify được gọi trong consumer (đã ở luồng sau commit của sự kiện nguồn)
      realtime.publish(n.tenant_id, [mid], { type: "notification.created", data: { id, category: cat, kind: n.kind, title: n.title, link: n.link ?? null, priority: n.priority ?? "normal" }, at: n.at });
    }
  }
  return ids;
}
