/**
 * Động cơ tự động hoá và việc định kỳ của G7.
 * - message.created + quy tắc thẻ "#todo" → công việc NHÁP (status draft, người tạo = chủ quy tắc). Chống trùng bằng task_source_keys
 *   (một tin nguồn + một quy tắc = một bản nháp). Giao việc cho người khác luôn là bản nháp, người dùng kiểm tra rồi mới giao.
 * - Nhắc việc quá hạn sau N giờ: thông báo cho người làm, chống gửi lặp bằng dedupe_key; tôn trọng giờ yên lặng (notify).
 * - Dừng tự động hoá (automation_freezes) chặn cả quy tắc lẫn tác tử.
 * - Hết hạn khách (membership → revoked + thu hồi phiên), lời mời, truy cập điều tra; nghỉ việc hẹn ngày hiệu lực.
 * - executeOffboard: khoá tài khoản, thu hồi phiên, dừng tin hẹn giờ, tắt quy tắc, lập danh sách bàn giao; KHÔNG xoá lịch sử (AC15).
 */
import type { Queryable } from "@taki/db";
import { extractTaskDraft } from "@taki/ai";
import { fold, newId, plainText, searchText, localParts } from "@taki/domain";
import { registerConsumer, registerSchedulerTick, writeAudit, type RuntimeDeps } from "@taki/runtime";
import { notify } from "../../lib/notify";
import { frozenQ } from "./g7-common";

const OPEN_TASK = ["draft", "assigned", "accepted", "in_progress", "blocked", "review", "declined"];

// ============================================================== Quy tắc "#todo" → công việc nháp

registerConsumer({
  name: "g7-rule-message-tag",
  types: ["message.created"],
  async handle(q, e, now) {
    const p = e.payload as { conversation_id: string; seq: number; sender_member_id: string | null };
    if (!p.sender_member_id) return;
    const rules = (await q.query<{ id: string; name: string; config: any; scope: string; owner_member_id: string; agent_id: string | null }>("SELECT id, name, config, scope, owner_member_id, agent_id FROM ai_rules WHERE enabled AND trigger = 'message_tag' AND action = 'create_task_draft'")).rows;
    if (!rules.length) return;
    const msg = (await q.query<{ id: string; body: string; kind: string }>("SELECT id, body, kind FROM messages WHERE conversation_id = $1 AND seq = $2", [p.conversation_id, p.seq])).rows[0];
    if (!msg || msg.kind !== "text") return;
    const folded = fold(msg.body);
    for (const rule of rules) {
      const tag = String(rule.config?.tag ?? "#todo");
      if (!folded.includes(fold(tag))) continue;
      const convs: string[] = Array.isArray(rule.config?.conversation_ids) ? rule.config.conversation_ids : [];
      if (rule.scope === "personal" && p.sender_member_id !== rule.owner_member_id) continue;
      if (rule.scope === "team" && convs.length && !convs.includes(p.conversation_id)) continue;
      // Chủ quy tắc phải đang đọc được hội thoại nguồn (thành viên đang hoạt động) và còn làm việc
      const owner = (await q.query<{ ok: boolean }>("SELECT EXISTS (SELECT 1 FROM conversation_members cm JOIN members m ON m.id = cm.member_id WHERE cm.conversation_id = $1 AND cm.member_id = $2 AND cm.left_at IS NULL AND m.status = 'active') AS ok", [p.conversation_id, rule.owner_member_id])).rows[0];
      if (!owner?.ok) continue;
      const agent = rule.agent_id ? (await q.query<{ enabled: boolean }>("SELECT enabled FROM ai_agents WHERE id = $1", [rule.agent_id])).rows[0] : null;
      if (agent && !agent.enabled) continue;
      if ((await frozenQ(q, rule.agent_id, rule.id)).frozen) continue;
      const taskId = newId("task");
      const fresh = await q.query("INSERT INTO task_source_keys (tenant_id, source_message_id, idempotency_key, task_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING task_id", [e.tenant_id, msg.id, `rule:${rule.id}`, taskId]);
      if (!fresh.rows.length) continue;
      const members = (await q.query<{ id: string; full_name: string; display_name: string }>("SELECT m.id, m.full_name, m.display_name FROM conversation_members cm JOIN members m ON m.id = cm.member_id WHERE cm.conversation_id = $1 AND cm.left_at IS NULL AND m.status = 'active'", [p.conversation_id])).rows;
      const clean = msg.body.replace(new RegExp(tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "").trim();
      const draft = extractTaskDraft({ message: { id: msg.id, sender_id: p.sender_member_id, sender_name: "", body: clean || msg.body, created_at: now, link: "" }, members: members.map((m) => ({ id: m.id, name: m.full_name, short: m.display_name })), now, timezone: "Asia/Ho_Chi_Minh" });
      const title = (draft?.title || plainText(clean, 100) || "Việc từ tin nhắn #todo").slice(0, 200);
      const conv = (await q.query<{ project_id: string | null }>("SELECT project_id FROM conversations WHERE id = $1", [p.conversation_id])).rows[0];
      const code = `TD-${taskId.slice(-6).toUpperCase()}`;
      const description = `Tạo tự động từ tin nhắn có ${tag} theo quy tắc "${rule.name}". Bản nháp: cần kiểm tra người làm, hạn và tiêu chí trước khi giao.`;
      await q.query(
        `INSERT INTO tasks (id, tenant_id, code, project_id, title, description, assignee_member_id, collaborator_ids, reviewer_member_id, created_by, priority, status, requires_review, original_due_at, due_at,
           acceptance_criteria, checklist, tags, progress, source_message_id, source_conversation_id, kanban_rank, created_at, updated_at, version, search_text)
         VALUES ($1,$2,$3,$4,$5,$6,$7,ARRAY[]::text[],NULL,$8,'medium','draft',true,$9,$9,$10,'[]'::jsonb,ARRAY['todo']::text[],0,$11,$12,0,$13,$13,1,$14)`,
        [taskId, e.tenant_id, code, null, title, description, draft?.assignee_member_id ?? null, rule.owner_member_id, draft?.due_at ?? null, JSON.stringify((draft?.criteria ?? []).map((t, i) => ({ id: `ac${i + 1}`, text: t, met: false }))), msg.id, p.conversation_id, now, searchText(title, code, description)]
      );
      await q.query("INSERT INTO task_events (id, tenant_id, task_id, actor_member_id, action, from_status, to_status, reason, data, created_at) VALUES ($1,$2,$3,$4,'created',NULL,'draft',$5,$6,$7)", [newId("tev"), e.tenant_id, taskId, rule.owner_member_id, `Quy tắc tự động: ${rule.name}`, JSON.stringify({ rule_id: rule.id, source_message_id: msg.id, project_hint: conv?.project_id ?? null }), now]);
      await q.query(
        "INSERT INTO ai_runs (id, tenant_id, agent_id, rule_id, kind, title, delegated_by, actor, scope, input_redacted, output, tool_calls, status, progress, started_at, finished_at, duration_ms, cost_vnd, tokens, created_at) VALUES ($1,$2,$3,$4,'rule.create_task_draft',$5,$6,$7,$8,$9,$10,$11,'succeeded',100,$12,$12,0,0,0,$12)",
        [newId("air"), e.tenant_id, rule.agent_id, rule.id, `Quy tắc ${tag}: tạo việc nháp`, rule.owner_member_id, `rule:${rule.id}`, JSON.stringify({ conversation_id: p.conversation_id, message_id: msg.id }), JSON.stringify({ chars: msg.body.length }), JSON.stringify({ task_id: taskId, code }), JSON.stringify([{ tool: "create_task_draft", at: now, result: "ok" }]), now]
      );
      await q.query("UPDATE ai_rules SET last_run_at = $2, run_count = run_count + 1 WHERE id = $1", [rule.id, now]);
      await notify(q, { tenant_id: e.tenant_id, member_ids: [rule.owner_member_id], category: "task", kind: "task.draft_created", title: `Đã tạo bản nháp công việc từ tin nhắn ${tag}`, body: title, link: `/tasks/${taskId}`, object_type: "task", object_id: taskId, actor_member_id: null, dedupe_key: `todo:${msg.id}:${rule.id}`, at: now });
    }
  }
});

// ============================================================== Nhắc việc quá hạn

async function overdueReminders(q: Queryable, tenantId: string, now: string) {
  const rules = (await q.query<{ id: string; name: string; config: any; scope: string; owner_member_id: string; agent_id: string | null }>("SELECT id, name, config, scope, owner_member_id, agent_id FROM ai_rules WHERE enabled AND trigger = 'task_overdue' AND action = 'remind_owner'")).rows;
  for (const rule of rules) {
    if ((await frozenQ(q, rule.agent_id, rule.id)).frozen) continue;
    const agent = rule.agent_id ? (await q.query<{ enabled: boolean }>("SELECT enabled FROM ai_agents WHERE id = $1", [rule.agent_id])).rows[0] : null;
    if (agent && !agent.enabled) continue;
    const hours = Number(rule.config?.hours ?? 24);
    const cutoff = new Date(Date.parse(now) - hours * 3_600_000).toISOString();
    const params: unknown[] = [cutoff];
    let scope = "TRUE";
    if (rule.scope === "personal") { params.push(rule.owner_member_id); scope = `t.assignee_member_id = $${params.length}`; }
    else if (rule.scope === "team") {
      params.push(rule.owner_member_id);
      const o = `$${params.length}`;
      scope = `(t.assignee_member_id = ${o} OR m.manager_id = ${o} OR t.project_id IN (SELECT project_id FROM project_members WHERE member_id = ${o} AND role = 'manager'))`;
    }
    const tasks = (await q.query<{ id: string; code: string; title: string; assignee_member_id: string; due_at: Date }>(
      `SELECT t.id, t.code, t.title, t.assignee_member_id, t.due_at FROM tasks t JOIN members m ON m.id = t.assignee_member_id
       WHERE t.status IN ('assigned','accepted','in_progress','blocked') AND t.due_at < $1 AND m.status = 'active' AND ${scope} ORDER BY t.due_at LIMIT 200`,
      params
    )).rows;
    const reminded: string[] = [];
    for (const t of tasks) {
      const ids = await notify(q, { tenant_id: tenantId, member_ids: [t.assignee_member_id], category: "task", kind: "task.overdue_reminder", title: `Công việc quá hạn hơn ${hours} giờ: ${t.code}`, body: t.title, link: `/tasks/${t.id}`, object_type: "task", object_id: t.id, actor_member_id: null, dedupe_key: `overdue:${rule.id}:${t.id}:${new Date(t.due_at).toISOString()}`, priority: "high", at: now });
      if (ids.length) reminded.push(t.id);
    }
    if (reminded.length) {
      await q.query("UPDATE ai_rules SET last_run_at = $2, run_count = run_count + 1 WHERE id = $1", [rule.id, now]);
      await q.query(
        "INSERT INTO ai_runs (id, tenant_id, agent_id, rule_id, kind, title, delegated_by, actor, scope, input_redacted, output, tool_calls, status, progress, started_at, finished_at, duration_ms, cost_vnd, tokens, created_at) VALUES ($1,$2,$3,$4,'rule.remind_overdue',$5,$6,$7,$8,$9,$10,$11,'succeeded',100,$12,$12,0,0,0,$12)",
        [newId("air"), tenantId, rule.agent_id, rule.id, `Nhắc việc quá hạn sau ${hours} giờ`, rule.owner_member_id, `rule:${rule.id}`, JSON.stringify({ scope: rule.scope }), JSON.stringify({ task_count: tasks.length }), JSON.stringify({ reminded: reminded.length, task_ids: reminded.slice(0, 50) }), JSON.stringify([{ tool: "send_reminder", at: now, result: "ok" }]), now]
      );
    }
  }
}

// ============================================================== Nghỉ việc (AC15)

export interface OffboardInput { tenantId: string; caseId: string; memberId: string; actorId: string; actorName: string; defaultTo: string | null; reason: string | null; now: string; traceId: string }

/** Chạy các bước nghỉ việc trong transaction của người gọi. Giữ nguyên tin nhắn, công việc, tài liệu (chỉ đổi người phụ trách khi bàn giao). */
export async function executeOffboard(q: Queryable, i: OffboardInput): Promise<{ status: string; steps: any[]; items: number; sessions: number; scheduled_stopped: number }> {
  const m = (await q.query<{ id: string; user_id: string | null; full_name: string; timezone: string }>("SELECT id, user_id, full_name, timezone FROM members WHERE id = $1", [i.memberId])).rows[0];
  if (!m) throw new Error("Không có thành viên");
  const today = localParts(i.now, m.timezone || "Asia/Ho_Chi_Minh").date;
  await q.query("UPDATE memberships SET status = 'revoked', valid_to = $3, updated_at = $4, version = version + 1 WHERE member_id = $1 AND tenant_id = $2", [i.memberId, i.tenantId, today, i.now]);
  await q.query("UPDATE members SET status = 'offboarded', offboarded_at = $2, presence = 'offline', updated_at = $2, version = version + 1 WHERE id = $1", [i.memberId, i.now]);
  const ses = m.user_id ? (await q.query("UPDATE sessions SET revoked_at = $3, revoked_reason = 'offboarded' WHERE user_id = $1 AND (tenant_id = $2 OR tenant_id IS NULL) AND revoked_at IS NULL RETURNING id", [m.user_id, i.tenantId, i.now])).rows.length : 0;
  const items: { type: string; id: string; title: string; role: string; status: string; to: string | null; note: string | null }[] = [];
  const sched = (await q.query<{ id: string; body: string; send_at: Date }>("UPDATE scheduled_messages SET status = 'stopped', stop_reason = $2, updated_at = $3, version = version + 1 WHERE sender_member_id = $1 AND status = 'scheduled' RETURNING id, body, send_at", [i.memberId, `Người gửi đã nghỉ việc (hồ sơ ${i.caseId})`, i.now])).rows;
  for (const s of sched) items.push({ type: "scheduled_message", id: s.id, title: `Tin hẹn giờ: ${plainText(s.body, 80)}`, role: "sender", status: "stopped", to: null, note: "Dừng tự động khi khoá tài khoản" });
  const rules = (await q.query("UPDATE ai_rules SET enabled = false, updated_at = $2, version = version + 1 WHERE owner_member_id = $1 AND enabled RETURNING id", [i.memberId, i.now])).rows.length;
  const tasks = (await q.query<{ id: string; code: string; title: string; assignee_member_id: string | null; reviewer_member_id: string | null }>("SELECT id, code, title, assignee_member_id, reviewer_member_id FROM tasks WHERE (assignee_member_id = $1 OR reviewer_member_id = $1) AND status = ANY($2) ORDER BY due_at NULLS LAST", [i.memberId, OPEN_TASK])).rows;
  for (const t of tasks) {
    if (t.assignee_member_id === i.memberId) items.push({ type: "task", id: t.id, title: `${t.code} ${t.title}`, role: "assignee", status: "pending", to: i.defaultTo, note: null });
    if (t.reviewer_member_id === i.memberId) items.push({ type: "task", id: t.id, title: `${t.code} ${t.title} (người duyệt)`, role: "reviewer", status: "pending", to: i.defaultTo, note: null });
  }
  for (const c of (await q.query<{ id: string; name: string | null }>("SELECT id, name FROM conversations WHERE owner_member_id = $1 AND status = 'active' AND kind <> 'dm'", [i.memberId])).rows) items.push({ type: "conversation", id: c.id, title: `Nhóm ${c.name ?? c.id}`, role: "owner", status: "pending", to: i.defaultTo, note: null });
  for (const d of (await q.query<{ id: string; title: string }>("SELECT id, title FROM documents WHERE owner_member_id = $1 AND status = 'active'", [i.memberId])).rows) items.push({ type: "document", id: d.id, title: d.title, role: "owner", status: "pending", to: i.defaultTo, note: null });
  for (const p of (await q.query<{ id: string; name: string }>("SELECT id, name FROM projects WHERE owner_member_id = $1 AND status = 'active'", [i.memberId])).rows) items.push({ type: "project", id: p.id, title: `Dự án ${p.name}`, role: "owner", status: "pending", to: i.defaultTo, note: null });
  for (const a of (await q.query<{ id: string; code: string; title: string }>("SELECT id, code, title FROM approval_requests WHERE state IN ('pending','changes_requested') AND $1 = ANY(approver_member_ids)", [i.memberId])).rows) items.push({ type: "approval", id: a.id, title: `${a.code} ${a.title}`, role: "approver", status: "pending", to: i.defaultTo, note: null });
  for (const it of items) {
    await q.query("INSERT INTO handover_items (id, tenant_id, case_id, object_type, object_id, title, to_member_id, status, done_at, role, note, done_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)", [newId("hov"), i.tenantId, i.caseId, it.type, it.id, it.title.slice(0, 300), it.to, it.status, it.status === "pending" ? null : i.now, it.role, it.note, it.status === "pending" ? null : i.actorId]);
  }
  const pending = items.filter((x) => x.status === "pending").length;
  const steps = [
    { key: "lock_account", label: "Khoá tài khoản và thu hồi phiên đăng nhập", status: "done", count: ses, at: i.now },
    { key: "scheduled_messages", label: "Dừng tin hẹn giờ", status: "done", count: sched.length, at: i.now },
    { key: "automation", label: "Tắt quy tắc tự động của người nghỉ", status: "done", count: rules, at: i.now },
    { key: "handover", label: "Lập danh sách bàn giao", status: pending ? "pending" : "done", count: items.length, at: i.now },
    { key: "keep_history", label: "Giữ lịch sử tin nhắn, công việc, tài liệu theo chính sách lưu trữ", status: "done", count: null, at: i.now }
  ];
  const status = pending ? "in_progress" : "completed";
  await q.query("UPDATE offboarding_cases SET steps = $2, status = $3, completed_at = $4, version = version + 1 WHERE id = $1", [i.caseId, JSON.stringify(steps), status, status === "completed" ? i.now : null]);
  await writeAudit(q, { tenant_id: i.tenantId, actor_id: i.actorId, actor_name: i.actorName, actor_type: i.actorId === "system" ? "system" : "user", action: "member.offboarded", object_type: "member", object_id: i.memberId, summary: `Nghỉ việc: ${m.full_name}; thu hồi ${ses} phiên, dừng ${sched.length} tin hẹn giờ, ${pending} mục chờ bàn giao`, reason: i.reason, after: { case_id: i.caseId, sessions: ses, scheduled: sched.length, handover: items.length }, trace_id: i.traceId, at: i.now });
  if (pending && i.defaultTo) await notify(q, { tenant_id: i.tenantId, member_ids: [i.defaultTo], category: "system", kind: "handover.proposed", title: `Bạn được đề xuất nhận bàn giao từ ${m.full_name}`, body: `${pending} mục chờ nhân sự xác nhận chuyển giao`, link: null, object_type: "offboarding", object_id: i.caseId, actor_member_id: i.actorId, dedupe_key: `handover:${i.caseId}`, at: i.now });
  return { status, steps, items: items.length, sessions: ses, scheduled_stopped: sched.length };
}

// ============================================================== Hết hạn khách, lời mời, truy cập điều tra; nghỉ việc hẹn ngày

async function expiries(q: Queryable, tenantId: string, now: string) {
  const guests = (await q.query<{ member_id: string; user_id: string; full_name: string }>(
    `SELECT ms.member_id, ms.user_id, m.full_name FROM memberships ms JOIN members m ON m.id = ms.member_id
     WHERE ms.tenant_id = $1 AND ms.kind = 'guest' AND ms.status = 'active' AND ((m.guest_expires_at IS NOT NULL AND m.guest_expires_at <= $2) OR (ms.valid_to IS NOT NULL AND ms.valid_to <= $3::date))`,
    [tenantId, now, localParts(now, "Asia/Ho_Chi_Minh").date]
  )).rows;
  for (const g of guests) {
    await q.query("UPDATE memberships SET status = 'revoked', updated_at = $3, version = version + 1 WHERE member_id = $1 AND tenant_id = $2", [g.member_id, tenantId, now]);
    await q.query("UPDATE members SET presence = 'offline', updated_at = $2 WHERE id = $1", [g.member_id, now]);
    await q.query("UPDATE sessions SET revoked_at = $3, revoked_reason = 'guest_expired' WHERE user_id = $1 AND tenant_id = $2 AND revoked_at IS NULL", [g.user_id, tenantId, now]);
    await writeAudit(q, { tenant_id: tenantId, actor_id: "system", actor_name: "Hệ thống", actor_type: "system", action: "guest.expired", object_type: "member", object_id: g.member_id, summary: `Quyền khách của ${g.full_name} hết hạn; đã thu hồi truy cập`, trace_id: `trc_tick_${now}`, at: now });
  }
  await q.query("UPDATE invitations SET status = 'expired' WHERE status = 'pending' AND expires_at <= $1", [now]);
  const grants = (await q.query<{ id: string }>("UPDATE access_grants SET status = 'expired', version = version + 1 WHERE status = 'approved' AND expires_at <= $1 RETURNING id", [now])).rows;
  for (const g of grants) await writeAudit(q, { tenant_id: tenantId, actor_id: "system", actor_name: "Hệ thống", actor_type: "system", action: "access_grant.expired", object_type: "access_grant", object_id: g.id, summary: "Truy cập điều tra hết hạn", trace_id: `trc_tick_${now}`, at: now });
  const due = (await q.query<{ id: string; member_id: string; initiated_by: string; default_handover_member_id: string | null; reason: string | null }>("SELECT id, member_id, initiated_by, default_handover_member_id, reason FROM offboarding_cases WHERE status = 'in_progress' AND effective_at <= $1 AND steps = '[]'::jsonb", [now])).rows;
  for (const c of due) {
    const actor = (await q.query<{ full_name: string }>("SELECT full_name FROM members WHERE id = $1", [c.initiated_by])).rows[0];
    await executeOffboard(q, { tenantId, caseId: c.id, memberId: c.member_id, actorId: c.initiated_by, actorName: actor?.full_name ?? "Hệ thống", defaultTo: c.default_handover_member_id, reason: c.reason, now, traceId: `trc_tick_${now}` });
  }
}

/** Chạy một lượt định kỳ cho mọi doanh nghiệp đang hoạt động (test gọi trực tiếp qua tickScheduler). */
export async function g7Tick(deps: RuntimeDeps) {
  const now = deps.clock.nowIso();
  const tenants = (await deps.db.system.query<{ id: string }>("SELECT id FROM tenants WHERE status = 'active'")).rows;
  for (const t of tenants) {
    await deps.db.tenantTx(t.id, (q) => overdueReminders(q, t.id, now));
    await deps.db.tenantTx(t.id, (q) => expiries(q, t.id, now));
  }
}

registerSchedulerTick(g7Tick);
