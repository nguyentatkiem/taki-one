/**
 * Thông báo trong ứng dụng (SLA lead, phê duyệt, bàn giao, AI…). Chống gửi lặp bằng dedupe_key theo người nhận.
 * Không chép nội dung nhạy cảm: tiêu đề/nội dung ngắn; khi mở, bản ghi được kiểm tra quyền lại.
 * Dùng được trong request (truyền q của transaction) và trong consumer/job.
 */
import type { Queryable } from "@taki/db";
import { newId } from "@taki/domain";
import { realtime } from "../realtime";

export interface NotifyInput {
  tenant_id: string;
  member_ids: (string | null | undefined)[];
  kind: string;
  title: string;
  body?: string | null;
  link?: string | null;
  object_type?: string | null;
  object_id?: string | null;
  actor_member_id?: string | null;
  priority?: "normal" | "high";
  /** Khoá chống lặp theo người nhận. Mặc định: kind:object_id */
  dedupe_key?: string | null;
  at: string;
  /** Không gửi cho chính người thực hiện (mặc định true) */
  skip_actor?: boolean;
}

export async function notify(q: Queryable, n: NotifyInput): Promise<string[]> {
  const ids: string[] = [];
  const recipients = [...new Set(n.member_ids.filter(Boolean) as string[])].filter((m) => !(n.skip_actor !== false && m === n.actor_member_id));
  if (!recipients.length) return ids;
  const active = new Set((await q.query<{ id: string }>("SELECT id FROM members WHERE id = ANY($1) AND status IN ('active','on_leave')", [recipients])).rows.map((r) => r.id));
  for (const mid of recipients) {
    if (!active.has(mid)) continue;
    const id = newId("ntf");
    const dedupe = n.dedupe_key ?? (n.object_id ? `${n.kind}:${n.object_id}` : null);
    const r = await q.query<{ id: string }>(
      `INSERT INTO notifications (id, tenant_id, member_id, kind, title, body, link, object_type, object_id, priority, dedupe_key, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (tenant_id, member_id, dedupe_key) DO NOTHING RETURNING id`,
      [id, n.tenant_id, mid, n.kind, n.title.slice(0, 200), n.body ? n.body.slice(0, 300) : null, n.link ?? null, n.object_type ?? null, n.object_id ?? null, n.priority ?? "normal", dedupe, n.at]
    );
    if (r.rows[0]) {
      ids.push(id);
      realtime.publish(n.tenant_id, [mid], { type: "notification.created", data: { id, kind: n.kind, title: n.title, link: n.link ?? null }, at: n.at });
    }
  }
  return ids;
}
