/**
 * G7 · M29 Trợ lý AI doanh nghiệp + M30 Quản lý AI và tự động hoá.
 * - Trợ lý tri thức chỉ dùng tài liệu người hỏi đọc được (documentAccess từng tài liệu, phiên bản hiện hành); thu hồi quyền → nguồn bị loại
 *   ở lần hỏi sau và ẩn ở lịch sử. Nội dung tài liệu là dữ liệu: chỉ dẫn lừa AI chỉ bị gắn cờ (AC14). Đề xuất hành động là bản nháp.
 * - Tác tử: mức hành động, công cụ (cấm → TOOL_DENIED; công cụ luôn cần xác nhận được đánh dấu), quyền truy cập, hạn mức; mọi sửa có nhật ký.
 * - Lần chạy: dừng idempotent, thử lại chống trùng bằng idempotency_key, không lặp hành động đã thành công.
 * - Dừng toàn bộ / theo tác tử / theo quy tắc: withAiRun chặn AUTOMATION_FROZEN.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AI_ALWAYS_CONFIRM_TOOLS, AI_FORBIDDEN_TOOLS, DomainError, ROLES, zAiOutput, type AiOutput, type AiProposal } from "@taki/contracts";
import { answerFromDocuments, validate, type DocIn } from "@taki/ai";
import { addDays, fold, newId, plainText } from "@taki/domain";
import type { Ctx } from "../../context";
import { dateStr, iso, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, isFrozen, lite } from "../../lib/common";
import { documentAccess } from "../../lib/access";
import { withAiRun } from "../../lib/ai";
import type { ServerDeps } from "../../server";
import { ACTION_LEVEL_LABELS, AGENT_TOOLS, RIGHT_LABELS, RULE_ACTION_LABELS, RULE_SCOPE_LABELS, RULE_TRIGGER_LABELS, SUPPORTED_RULE_ENGINES, dmy, liteMap, monthsOf, stateLabel, weekOf, isoOrNull } from "./g7-common";

// ============================================================== Trợ lý tri thức

interface ReadableDoc { id: string; title: string; code: string | null; category: string; version_no: number; updated_at: string; valid_until: string | null; effective_from: string | null; status: string }

/** Chia nội dung phiên bản hiện hành thành đoạn (không lưu toàn văn vào ai_runs). */
function chunksOf(text: string): { text: string; locator: string }[] {
  const parts = text
    .split(/\n{2,}|\n(?=\s*(?:[-•*]|\d+[.)]))/)
    .flatMap((p) => p.split(/\n/))
    .map((p) => p.replace(/^\s*[-•*]\s*/, "").trim())
    .filter((p) => p.length >= 12);
  const out: { text: string; locator: string }[] = [];
  for (const p of parts) {
    if (p.length <= 600) out.push({ text: p, locator: `Đoạn ${out.length + 1}` });
    else for (let i = 0; i < p.length; i += 500) out.push({ text: p.slice(i, i + 500), locator: `Đoạn ${out.length + 1}` });
    if (out.length >= 80) break;
  }
  return out;
}

/** Tài liệu người hỏi đọc được + nội dung phiên bản hiện hành. Gọi NGOÀI ctx.tx. */
async function readableDocuments(ctx: Ctx): Promise<{ docs: DocIn[]; meta: Map<string, ReadableDoc> }> {
  const all = await ctx.q<{ id: string }>("SELECT id FROM documents WHERE status <> 'archived' ORDER BY updated_at DESC LIMIT 400");
  const meta = new Map<string, ReadableDoc>();
  for (const { id } of all) {
    const a = await documentAccess(ctx, id);
    if (!a?.access.read) continue;
    const d = a.doc;
    meta.set(id, { id, title: d.title, code: d.code ?? null, category: d.category, version_no: Number(d.current_version_no ?? 1), updated_at: iso(d.updated_at)!, valid_until: dateStr(d.valid_until), effective_from: dateStr(d.effective_from), status: d.status });
  }
  if (!meta.size) return { docs: [], meta };
  const ids = [...meta.keys()];
  const versions = await ctx.q<{ document_id: string; version_no: number; content_text: string | null; preview_text: string | null }>(
    "SELECT v.document_id, v.version_no, v.content_text, f.preview_text FROM document_versions v LEFT JOIN files f ON f.id = v.file_id WHERE v.document_id = ANY($1)",
    [ids]
  );
  const docs: DocIn[] = [];
  for (const m of meta.values()) {
    const v = versions.find((x) => x.document_id === m.id && Number(x.version_no) === m.version_no);
    const text = v?.content_text ?? v?.preview_text ?? "";
    if (!text.trim()) continue;
    // Tài liệu đã đánh dấu hết hiệu lực mà chưa có ngày: coi như hết hiệu lực từ lần cập nhật cuối để AI nêu xung đột
    const validUntil = m.valid_until ?? (m.status === "expired" ? addDays(m.updated_at.slice(0, 10), -1) : null);
    docs.push({ id: m.id, title: m.title, code: m.code, version: `v${m.version_no}`, updated_at: m.updated_at, effective_from: m.effective_from, valid_until: validUntil, link: `/documents/${m.id}`, chunks: chunksOf(text) });
  }
  return { docs, meta };
}

/** Đề xuất hành động dạng bản nháp (không tự thực thi; người dùng xác nhận mở form của nhóm sở hữu). */
function withProposals(out: AiOutput, question: string, today: string): AiOutput {
  if (out.status === "insufficient_data" || !out.sources.length) return out;
  const f = fold(`${question} ${out.sources.map((s) => s.label).join(" ")}`);
  const ids = out.sources.map((s) => s.id).slice(0, 5);
  const next = weekOf(addDays(today, 7));
  let p: AiProposal | null = null;
  if (/lam viec tu xa|remote|wfh/.test(f) && /lam viec tu xa|remote|wfh|dang ky|de nghi/.test(fold(question))) {
    p = { kind: "request_draft", title: `Soạn đề nghị làm việc từ xa tuần ${dmy(next.start).slice(0, 5)} - ${dmy(addDays(next.start, 4))} theo đúng mẫu công ty`, assignee_member_id: null, assignee_label: "Người duyệt: quản lý trực tiếp", due_at: null, due_reason: "Gửi trước ngày làm việc từ xa theo hướng dẫn trong tài liệu nguồn", criteria: ["Ghi rõ ngày làm việc từ xa trong tuần", "Đính kèm kế hoạch công việc của tuần"], needs_confirmation: ["Ngày làm việc từ xa", "Người duyệt"], source_ids: ids };
  } else if (/nghi phep/.test(fold(question))) {
    p = { kind: "request_draft", title: "Soạn đơn xin nghỉ phép theo mẫu công ty", assignee_member_id: null, assignee_label: "Người duyệt: quản lý trực tiếp", due_at: null, due_reason: null, criteria: ["Ghi rõ ngày nghỉ và người nhận bàn giao"], needs_confirmation: ["Ngày nghỉ", "Người duyệt"], source_ids: ids };
  }
  if (p) out.proposals.push(p);
  return validate(out);
}

interface RequestDraft { proposal_index: number; endpoint: string; body: { kind: string; title: string; description: string; approver_member_ids: string[] } }

function requestDrafts(ctx: Ctx, out: AiOutput | null): RequestDraft[] {
  if (!out) return [];
  const res: RequestDraft[] = [];
  out.proposals.forEach((p, i) => {
    if (p.kind !== "request_draft") return;
    const title = p.title.replace(/^Soạn\s+/i, "").replace(/\s+theo đúng mẫu công ty$/i, "").replace(/^./, (c) => c.toUpperCase());
    const src = out.sources.filter((s) => p.source_ids.includes(s.id)).map((s) => s.label);
    const description = [...p.criteria.map((c) => `- ${c}`), src.length ? `Căn cứ: ${src.join("; ")}` : ""].filter(Boolean).join("\n");
    res.push({ proposal_index: i, endpoint: "/api/v1/approvals", body: { kind: /nghi phep/.test(fold(p.title)) ? "leave" : "other", title, description, approver_member_ids: ctx.member.manager_id ? [ctx.member.manager_id] : [] } });
  });
  return res;
}

/** Nguồn tài liệu của một câu trả lời, kiểm tra lại quyền ở thời điểm xem (thu hồi quyền → ẩn nguồn). */
async function sourceDocs(ctx: Ctx, out: AiOutput | null) {
  if (!out) return [];
  const res = [];
  for (const s of out.sources.filter((x) => x.kind === "document")) {
    const a = await documentAccess(ctx, s.id);
    if (!a?.access.read) {
      res.push({ id: s.id, available: false, title: null, code: null, version: s.version, updated_at: null, valid_until: null, expired: false, link: null });
      continue;
    }
    const d = a.doc;
    const validUntil = dateStr(d.valid_until);
    res.push({ id: s.id, available: true, title: d.title as string, code: (d.code as string) ?? null, version: `v${d.current_version_no}`, cited_version: s.version, updated_at: iso(d.updated_at), valid_until: validUntil, expired: d.status === "expired" || Boolean(validUntil && validUntil < ctx.today()), link: `/documents/${s.id}` });
  }
  return res;
}

async function followUps(ctx: Ctx, meta: Map<string, ReadableDoc> | null, out: AiOutput | null): Promise<string[]> {
  const used = new Set((out?.sources ?? []).map((s) => s.id));
  let list: ReadableDoc[];
  if (meta) list = [...meta.values()];
  else {
    const rows = await ctx.q<{ id: string }>("SELECT id FROM documents WHERE status = 'active' AND category IN ('policy','guide') ORDER BY updated_at DESC LIMIT 12");
    list = [];
    for (const r of rows) {
      const a = await documentAccess(ctx, r.id);
      if (a?.access.read) list.push({ id: r.id, title: a.doc.title, code: a.doc.code, category: a.doc.category, version_no: a.doc.current_version_no, updated_at: iso(a.doc.updated_at)!, valid_until: dateStr(a.doc.valid_until), effective_from: null, status: a.doc.status });
      if (list.length >= 6) break;
    }
  }
  return list
    .filter((d) => !used.has(d.id) && d.status === "active" && ["policy", "guide"].includes(d.category))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .slice(0, 3)
    .map((d) => d.title);
}

async function messageView(ctx: Ctx, m: { id: string; role: string; body: string; output: AiOutput | null; run_id: string | null; created_at: unknown }, meta: Map<string, ReadableDoc> | null = null, withFollowUps = false) {
  const out = m.output ? (zAiOutput.safeParse(m.output).success ? (m.output as AiOutput) : null) : null;
  return {
    id: m.id,
    role: m.role,
    body: m.body,
    created_at: iso(m.created_at),
    run_id: m.run_id,
    output: out,
    source_docs: m.role === "assistant" ? await sourceDocs(ctx, out) : [],
    request_drafts: m.role === "assistant" ? requestDrafts(ctx, out) : [],
    follow_ups: m.role === "assistant" && withFollowUps ? await followUps(ctx, meta, out) : []
  };
}

// ============================================================== Báo cáo tuần (tác tử report)

/** Tổng hợp việc của đội từ bảng tasks thành AiOutput có nguồn (mỗi ý trỏ tới việc cụ thể). Chỉ đọc. */
async function buildWeeklyReport(ctx: Ctx, departmentId: string): Promise<{ output: AiOutput; taskCount: number; depName: string; week: { start: string; end: string } }> {
  const dep = (await ctx.q<{ id: string; name: string }>("SELECT id, name FROM departments WHERE id = $1", [departmentId]))[0];
  if (!dep) throw new DomainError("NOT_FOUND", "Không có phòng ban này");
  const week = weekOf(ctx.today());
  const tasks = await ctx.q<{ id: string; code: string; title: string; status: string; due_at: Date | null; completed_at: Date | null; assignee_member_id: string | null; blocked_reason: string | null }>(
    "SELECT t.id, t.code, t.title, t.status, t.due_at, t.completed_at, t.assignee_member_id, t.blocked_reason FROM tasks t JOIN members m ON m.id = t.assignee_member_id WHERE m.department_id = $1 AND t.status NOT IN ('draft','cancelled') ORDER BY t.due_at NULLS LAST LIMIT 500",
    [departmentId]
  );
  const now = ctx.now().getTime();
  const weekStartMs = Date.parse(`${week.start}T00:00:00+07:00`);
  const open = new Set(["assigned", "accepted", "in_progress", "blocked", "review"]);
  const done = tasks.filter((t) => t.status === "done" && t.completed_at && new Date(t.completed_at).getTime() >= weekStartMs);
  const doing = tasks.filter((t) => ["accepted", "in_progress"].includes(t.status));
  const review = tasks.filter((t) => t.status === "review");
  const blocked = tasks.filter((t) => t.status === "blocked");
  const overdue = tasks.filter((t) => open.has(t.status) && t.due_at && new Date(t.due_at).getTime() < now);
  const out: AiOutput = { schema_version: "1.0", status: "complete", summary: [], decisions: [], open_issues: [], conflicts: [], proposals: [], sources: [], limits: [], flags: [] };
  const add = (label: string, list: typeof tasks) => { if (list.length) out.summary.push({ text: `${label}: ${list.length} việc`, source_ids: list.slice(0, 20).map((t) => t.id) }); };
  add("Hoàn thành trong tuần", done);
  add("Đang làm", doing);
  add("Chờ nghiệm thu", review);
  for (const t of overdue.slice(0, 5)) out.open_issues.push({ text: `${t.code} ${t.title}: quá hạn từ ${dmy(iso(t.due_at)!.slice(0, 10))}`, source_ids: [t.id] });
  for (const t of blocked.slice(0, 5)) if (!overdue.includes(t)) out.open_issues.push({ text: `${t.code} ${t.title}: bị chặn${t.blocked_reason ? ` (${plainText(t.blocked_reason, 80)})` : ""}`, source_ids: [t.id] });
  const usedIds = new Set([...out.summary.flatMap((s) => s.source_ids), ...out.open_issues.flatMap((s) => s.source_ids)]);
  for (const t of tasks.filter((x) => usedIds.has(x.id)).slice(0, 40)) out.sources.push({ kind: "task", id: t.id, label: `${t.code} ${t.title}`.slice(0, 300), locator: null, version: null, link: `/tasks/${t.id}` });
  // Nguồn phải đủ cho mọi source_ids
  const srcIds = new Set(out.sources.map((s) => s.id));
  out.summary = out.summary.map((s) => ({ ...s, source_ids: s.source_ids.filter((x) => srcIds.has(x)) })).filter((s) => s.source_ids.length);
  out.open_issues = out.open_issues.filter((s) => s.source_ids.every((x) => srcIds.has(x)));
  if (!tasks.length) {
    out.status = "insufficient_data";
    out.limits.push(`Phòng ${dep.name} chưa có công việc đã giao trong hệ thống: chưa đủ dữ liệu để lập báo cáo tuần`);
  }
  out.limits.push(`Tuần ${dmy(week.start)} - ${dmy(week.end)}; chỉ dựa trên trạng thái công việc trong hệ thống, không dùng số tin nhắn, giờ online hay camera`);
  return { output: validate(out), taskCount: tasks.length, depName: dep.name, week };
}

async function runWeeklyReport(ctx: Ctx, departmentId: string, idempotencyKey: string | null) {
  const pre = await buildWeeklyReport(ctx, departmentId);
  const r = await withAiRun(ctx, {
    kind: "report.weekly",
    agent_key: "report",
    title: `Tổng hợp báo cáo tuần - Team ${pre.depName}`,
    scope: { department_id: departmentId, week_start: pre.week.start, week_end: pre.week.end },
    input_redacted: { department_id: departmentId, task_count: pre.taskCount },
    input_chars: 400 + pre.taskCount * 120,
    idempotency_key: idempotencyKey
  }, async () => pre.output);
  return { run_id: r.run_id, output: r.output, cost_vnd: r.cost_vnd };
}

// ============================================================== View helpers

async function runViews(ctx: Ctx, rows: any[]) {
  const people = await liteMap(ctx, rows.flatMap((r) => [r.delegated_by, r.cancelled_by]));
  const agents = new Map((await ctx.q<{ id: string; name: string; key: string }>("SELECT id, name, key FROM ai_agents")).map((a) => [a.id, a]));
  const rules = new Map((await ctx.q<{ id: string; name: string }>("SELECT id, name FROM ai_rules")).map((a) => [a.id, a]));
  return rows.map((r) => {
    const out = r.output as any;
    const summary = out && Array.isArray(out.summary) ? out.summary.map((s: any) => s.text).slice(0, 3) : out?.note ? [String(out.note)] : out?.task_id ? [`Đã tạo bản nháp công việc ${out.code ?? out.task_id}`] : out?.reminded ? [`Đã nhắc ${out.reminded} việc quá hạn`] : [];
    return {
      id: r.id,
      agent: r.agent_id ? agents.get(r.agent_id) ?? null : null,
      rule: r.rule_id ? rules.get(r.rule_id) ?? null : null,
      kind: r.kind,
      title: r.title,
      actor: r.actor,
      delegated_by: lite(people, r.delegated_by),
      scope: r.scope,
      input_redacted: r.input_redacted,
      result_summary: summary,
      output_status: out?.status ?? null,
      status: r.status,
      status_label: stateLabel(r.status),
      progress: Number(r.progress),
      error: r.error,
      started_at: isoOrNull(r.started_at),
      finished_at: isoOrNull(r.finished_at),
      duration_ms: r.duration_ms === null ? null : Number(r.duration_ms),
      cost_vnd: Number(r.cost_vnd),
      tokens: Number(r.tokens),
      cancelled_by: lite(people, r.cancelled_by),
      retryable: ["failed", "cancelled", "stopped_budget"].includes(r.status) && r.kind === "report.weekly" && Boolean(r.scope?.department_id),
      stoppable: ["queued", "running"].includes(r.status),
      created_at: iso(r.created_at),
      version: r.version
    };
  });
}

async function agentStats(ctx: Ctx) {
  const m = monthsOf(ctx.nowIso());
  const rows = await ctx.q<{ agent_id: string | null; cost: string; runs: number; prev_runs: number; prev_cost: string }>(
    `SELECT agent_id, COALESCE(sum(cost_vnd) FILTER (WHERE created_at >= $1 AND created_at < $3), 0)::text AS cost, count(*) FILTER (WHERE created_at >= $1 AND created_at < $3)::int AS runs,
            count(*) FILTER (WHERE created_at >= $2 AND created_at < $1)::int AS prev_runs, COALESCE(sum(cost_vnd) FILTER (WHERE created_at >= $2 AND created_at < $1), 0)::text AS prev_cost
     FROM ai_runs GROUP BY agent_id`,
    [m.start, m.prevStart, m.next]
  );
  return new Map(rows.map((r) => [r.agent_id ?? "", { cost_vnd: Number(r.cost), runs: r.runs, prev_runs: r.prev_runs, prev_cost_vnd: Number(r.prev_cost), change_pct: r.prev_runs ? (r.runs - r.prev_runs) / r.prev_runs : null }]));
}

async function agentView(ctx: Ctx, a: any, stats: Map<string, any>, running: any[], freezes: any[], people: Map<string, any>, deps: Map<string, string>) {
  const s = stats.get(a.id) ?? { cost_vnd: 0, runs: 0, prev_runs: 0, prev_cost_vnd: 0, change_pct: null };
  const access = (a.access ?? {}) as { audience?: string; departments?: string[]; grants?: { principal: string; id: string | null; rights: string[] }[] };
  const grants = (access.grants ?? []).map((g) => ({
    ...g,
    label: g.principal === "company" ? "Toàn công ty" : g.principal === "department" ? deps.get(g.id ?? "") ?? g.id : g.principal === "role" ? `Vai trò ${ROLES[g.id ?? ""]?.label ?? g.id}` : people.get(g.id ?? "")?.display_name ?? g.id,
    rights_label: g.rights.map((r) => RIGHT_LABELS[r] ?? r).join(", ")
  }));
  const frozen = freezes.find((f) => f.scope_type === "tenant" || (f.scope_type === "agent" && f.scope_id === a.id)) ?? null;
  return {
    id: a.id,
    key: a.key,
    name: a.name,
    description: a.description,
    enabled: a.enabled,
    action_level: a.action_level,
    action_level_label: ACTION_LEVEL_LABELS[a.action_level] ?? a.action_level,
    tools: (a.tools as string[]).map((t) => ({ key: t, label: AGENT_TOOLS[t]?.label ?? t, write: AGENT_TOOLS[t]?.write ?? true, always_confirm: (AI_ALWAYS_CONFIRM_TOOLS as readonly string[]).includes(t) })),
    access: { audience: access.audience ?? "company", departments: access.departments ?? [], grants },
    owner: lite(people, a.owner_member_id),
    monthly_budget_vnd: a.monthly_budget_vnd === null ? null : Number(a.monthly_budget_vnd),
    budget_used_pct: a.monthly_budget_vnd ? s.cost_vnd / Number(a.monthly_budget_vnd) : null,
    schedule: a.schedule,
    month: s,
    running: running.filter((r) => r.agent_id === a.id).map((r) => ({ id: r.id, title: r.title, progress: Number(r.progress), started_at: isoOrNull(r.started_at), status: r.status, note: r.input_redacted?.note ?? null })),
    status: !a.enabled ? "disabled" : frozen ? "frozen" : running.some((r) => r.agent_id === a.id) ? "running" : "idle",
    frozen: frozen ? { id: frozen.id, scope_type: frozen.scope_type, reason: frozen.reason } : null,
    run_supported: a.key === "report",
    version: a.version,
    updated_at: iso(a.updated_at)
  };
}

async function loadAgentsContext(ctx: Ctx) {
  const [agents, running, freezes, stats, depRows] = [
    await ctx.q("SELECT * FROM ai_agents ORDER BY CASE WHEN enabled THEN 0 ELSE 1 END, name"),
    await ctx.q("SELECT id, agent_id, rule_id, title, progress, started_at, status, input_redacted FROM ai_runs WHERE status IN ('queued','running') ORDER BY started_at DESC"),
    await ctx.q("SELECT * FROM automation_freezes WHERE active ORDER BY frozen_at DESC"),
    await agentStats(ctx),
    await ctx.q<{ id: string; name: string }>("SELECT id, name FROM departments")
  ];
  const people = await liteMap(ctx, [...agents.map((a: any) => a.owner_member_id), ...freezes.map((f: any) => f.frozen_by), ...agents.flatMap((a: any) => (a.access?.grants ?? []).filter((g: any) => g.principal === "member").map((g: any) => g.id))]);
  const deps = new Map(depRows.map((d) => [d.id, d.name]));
  return { agents, running, freezes, stats, people, deps };
}

function freezeView(f: any, people: Map<string, any>, names: Map<string, string>) {
  return { id: f.id, scope_type: f.scope_type, scope_id: f.scope_id, scope_label: f.scope_type === "tenant" ? "Toàn bộ tự động hoá" : names.get(f.scope_id) ?? f.scope_id, reason: f.reason, frozen_by: lite(people, f.frozen_by), frozen_at: iso(f.frozen_at) };
}

async function ruleViews(ctx: Ctx, rows: any[]) {
  const people = await liteMap(ctx, rows.map((r) => r.owner_member_id));
  const agents = new Map((await ctx.q<{ id: string; name: string }>("SELECT id, name FROM ai_agents")).map((a) => [a.id, a.name]));
  const freezes = await ctx.q<{ scope_type: string; scope_id: string | null; reason: string }>("SELECT scope_type, scope_id, reason FROM automation_freezes WHERE active");
  const manage = ctx.has("automation.manage");
  return rows.map((r) => {
    const engine = SUPPORTED_RULE_ENGINES.has(`${r.trigger}:${r.action}`);
    const fr = freezes.find((f) => f.scope_type === "tenant" || (f.scope_type === "rule" && f.scope_id === r.id) || (f.scope_type === "agent" && f.scope_id === r.agent_id));
    return {
      id: r.id,
      name: r.name,
      description: r.description,
      trigger: r.trigger,
      trigger_label: RULE_TRIGGER_LABELS[r.trigger] ?? r.trigger,
      action: r.action,
      action_label: RULE_ACTION_LABELS[r.action] ?? r.action,
      scope: r.scope,
      scope_label: RULE_SCOPE_LABELS[r.scope] ?? r.scope,
      config: r.config,
      owner: lite(people, r.owner_member_id),
      agent: r.agent_id ? { id: r.agent_id, name: agents.get(r.agent_id) ?? r.agent_id } : null,
      enabled: r.enabled,
      engine_supported: engine,
      engine_note: engine ? null : "Động cơ cho loại quy tắc này chưa chạy trong bản hiện tại; chưa bật được",
      frozen: fr ? fr.reason : null,
      drafts_only: r.action === "create_task_draft",
      last_run_at: isoOrNull(r.last_run_at),
      run_count: Number(r.run_count),
      can_edit: manage || (r.scope === "personal" && r.owner_member_id === ctx.member.id),
      version: r.version,
      updated_at: iso(r.updated_at)
    };
  });
}

async function budgetView(ctx: Ctx) {
  const m = monthsOf(ctx.nowIso());
  const b = (await ctx.q<{ limit_vnd: string; spent_vnd: string; version: number | null; updated_at: Date }>("SELECT limit_vnd, spent_vnd, version, updated_at FROM ai_budgets WHERE month = $1", [m.month]))[0];
  const prev = (await ctx.q<{ limit_vnd: string; spent_vnd: string }>("SELECT limit_vnd, spent_vnd FROM ai_budgets WHERE month = $1", [m.prev]))[0];
  const runs = (await ctx.q<{ cur: number; prev: number; cur_cost: string; prev_cost: string }>(
    "SELECT count(*) FILTER (WHERE created_at >= $1 AND created_at < $3)::int AS cur, count(*) FILTER (WHERE created_at >= $2 AND created_at < $1)::int AS prev, COALESCE(sum(cost_vnd) FILTER (WHERE created_at >= $1 AND created_at < $3),0)::text AS cur_cost, COALESCE(sum(cost_vnd) FILTER (WHERE created_at >= $2 AND created_at < $1),0)::text AS prev_cost FROM ai_runs",
    [m.start, m.prevStart, m.next]
  ))[0];
  const byAgent = await ctx.q<{ agent_id: string | null; name: string | null; cost: string; runs: number; budget: string | null }>(
    "SELECT r.agent_id, a.name, COALESCE(sum(r.cost_vnd),0)::text AS cost, count(*)::int AS runs, a.monthly_budget_vnd::text AS budget FROM ai_runs r LEFT JOIN ai_agents a ON a.id = r.agent_id WHERE r.created_at >= $1 AND r.created_at < $2 GROUP BY r.agent_id, a.name, a.monthly_budget_vnd ORDER BY sum(r.cost_vnd) DESC",
    [m.start, m.next]
  );
  const limit = b ? Number(b.limit_vnd) : null;
  const spent = b ? Number(b.spent_vnd) : Number(runs?.cur_cost ?? 0);
  return {
    month: m.month,
    limit_vnd: limit,
    spent_vnd: spent,
    used_pct: limit ? spent / limit : null,
    remaining_vnd: limit === null ? null : Math.max(0, limit - spent),
    exceeded: limit !== null && spent >= limit,
    runs: runs?.cur ?? 0,
    prev_month: m.prev,
    prev_runs: runs?.prev ?? 0,
    prev_spent_vnd: prev ? Number(prev.spent_vnd) : Number(runs?.prev_cost ?? 0),
    runs_change_pct: runs?.prev ? (runs.cur - runs.prev) / runs.prev : null,
    by_agent: byAgent.map((x) => ({ agent_id: x.agent_id, name: x.name ?? "Quy tắc tự động", cost_vnd: Number(x.cost), runs: x.runs, budget_vnd: x.budget === null ? null : Number(x.budget), used_pct: x.budget ? Number(x.cost) / Number(x.budget) : null })),
    version: b ? b.version ?? 1 : 0,
    updated_at: b ? iso(b.updated_at) : null
  };
}

// ============================================================== Schemas

const zAsk = z.strictObject({ question: z.string().trim().min(2, "Nhập câu hỏi").max(2000), thread_id: z.string().max(80).nullable().optional() });
const zAccess = z.strictObject({
  audience: z.enum(["company", "department", "members"]),
  departments: z.array(z.string().max(60)).max(20),
  grants: z.array(z.strictObject({ principal: z.enum(["company", "department", "role", "member"]), id: z.string().max(80).nullable(), rights: z.array(z.enum(["use", "view_results", "configure", "edit", "stop"])).min(1) })).max(20)
});
const zAgentPatch = z.strictObject({
  enabled: z.boolean().optional(),
  action_level: z.enum(["read", "draft", "execute_after_confirm"]).optional(),
  tools: z.array(z.string().max(60)).max(20).optional(),
  access: zAccess.optional(),
  monthly_budget_vnd: z.number().int().min(0).max(10_000_000_000).nullable().optional(),
  reason: z.string().trim().max(500).optional(),
  expected_version: z.number().int()
});
const zRuleCreate = z.strictObject({
  name: z.string().trim().min(3).max(160),
  description: z.string().trim().max(500).optional(),
  trigger: z.enum(["message_tag", "task_overdue", "schedule", "meeting_ended"]),
  action: z.enum(["create_task_draft", "remind_owner", "summarize_unread", "draft_minutes", "weekly_report"]),
  scope: z.enum(["personal", "team", "company"]),
  config: z.record(z.string(), z.unknown()).optional(),
  agent_id: z.string().max(80).nullable().optional(),
  enabled: z.boolean().optional()
});
const zRulePatch = z.strictObject({
  name: z.string().trim().min(3).max(160).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  enabled: z.boolean().optional(),
  scope: z.enum(["personal", "team", "company"]).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  expected_version: z.number().int()
});

function validateRuleConfig(trigger: string, action: string, config: Record<string, unknown>): Record<string, unknown> {
  if (trigger === "message_tag") {
    const tag = String(config.tag ?? "#todo").trim();
    if (!/^#[\p{L}\p{N}_-]{2,30}$/u.test(tag)) throw new DomainError("VALIDATION_FAILED", "Thẻ phải bắt đầu bằng # và dài 2-30 ký tự", { fieldErrors: { "config.tag": "Không hợp lệ" } });
    const convs = Array.isArray(config.conversation_ids) ? (config.conversation_ids as unknown[]).map(String).slice(0, 20) : [];
    if (action !== "create_task_draft") throw new DomainError("VALIDATION_FAILED", "Quy tắc theo thẻ tin nhắn chỉ tạo công việc nháp");
    return { tag, conversation_ids: convs };
  }
  if (trigger === "task_overdue") {
    const hours = Number(config.hours ?? 24);
    if (!Number.isInteger(hours) || hours < 1 || hours > 720) throw new DomainError("VALIDATION_FAILED", "Số giờ quá hạn từ 1 đến 720", { fieldErrors: { "config.hours": "Không hợp lệ" } });
    if (action !== "remind_owner") throw new DomainError("VALIDATION_FAILED", "Quy tắc quá hạn chỉ nhắc người phụ trách");
    return { hours };
  }
  return config;
}

// ============================================================== Routes

export async function registerAiRoutes(app: FastifyInstance, _deps: ServerDeps) {
  // ---------------------------------------------------------------- Trợ lý (M29)
  app.post("/api/v1/assistant/ask", async (req, reply) =>
    withIdempotency(req, reply, "POST /assistant/ask", async () => {
      const ctx = req.ctx;
      ctx.require("ai.use");
      const body = zAsk.parse(req.body ?? {});
      let threadId = body.thread_id ?? null;
      if (threadId) {
        const th = (await ctx.q("SELECT id FROM assistant_threads WHERE id = $1 AND member_id = $2", [threadId, ctx.member.id]))[0];
        if (!th) throw new DomainError("NOT_FOUND");
      }
      const { docs, meta } = await readableDocuments(ctx);
      const today = ctx.today();
      const chars = Math.min(60_000, body.question.length + docs.reduce((s, d) => s + d.chunks.reduce((x, c) => x + c.text.length, 0), 0));
      const run = await withAiRun(ctx, {
        kind: "assistant.ask",
        agent_key: "knowledge",
        title: `Hỏi trợ lý tri thức: ${plainText(body.question, 60)}`,
        scope: { member_id: ctx.member.id, document_count: docs.length, document_ids: docs.map((d) => d.id).slice(0, 50) },
        input_redacted: { question_chars: body.question.length, document_count: docs.length },
        input_chars: chars,
        // Chống trùng ở tầng HTTP (Idempotency-Key); lần gọi lỗi được phép gửi lại mà không đụng khoá của lần chạy thất bại
        idempotency_key: null
      }, async () => withProposals(answerFromDocuments({ question: body.question, docs, today }), body.question, today));
      const output = run.output;
      const now = ctx.nowIso();
      const userMsgId = newId("asm");
      const aiMsgId = newId("asm");
      const answerText = output.summary.map((s) => s.text).join("\n") || output.limits[0] || "Không có câu trả lời";
      await ctx.tx(async (q) => {
        if (!threadId) {
          threadId = newId("ast");
          await q.query("INSERT INTO assistant_threads (id, tenant_id, member_id, title, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$5)", [threadId, ctx.tenant.id, ctx.member.id, plainText(body.question, 80), now]);
        } else await q.query("UPDATE assistant_threads SET updated_at = $2 WHERE id = $1", [threadId, now]);
        await q.query("INSERT INTO assistant_messages (id, tenant_id, thread_id, role, body, output, run_id, created_at) VALUES ($1,$2,$3,'user',$4,NULL,NULL,$5)", [userMsgId, ctx.tenant.id, threadId, body.question, now]);
        await q.query("INSERT INTO assistant_messages (id, tenant_id, thread_id, role, body, output, run_id, created_at) VALUES ($1,$2,$3,'assistant',$4,$5,$6,$7)", [aiMsgId, ctx.tenant.id, threadId, answerText, JSON.stringify(output), run.run_id, new Date(Date.parse(now) + 1).toISOString()]);
      });
      const message = await messageView(ctx, { id: aiMsgId, role: "assistant", body: answerText, output, run_id: run.run_id, created_at: now }, meta, true);
      return { status: 201, body: { data: { thread_id: threadId, user_message: { id: userMsgId, role: "user", body: body.question, created_at: now }, message, cost_vnd: run.cost_vnd, documents_considered: docs.length }, meta: ctx.meta({ as_of: now, warnings: output.flags }) } };
    }, { required: true })
  );

  app.get("/api/v1/assistant/threads", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ai.use");
    const rows = await ctx.q<{ id: string; title: string; created_at: Date; updated_at: Date; n: number }>(
      "SELECT t.id, t.title, t.created_at, t.updated_at, (SELECT count(*)::int FROM assistant_messages m WHERE m.thread_id = t.id) AS n FROM assistant_threads t WHERE t.member_id = $1 ORDER BY t.updated_at DESC LIMIT 100",
      [ctx.member.id]
    );
    return sendOk(reply, rows.map((r) => ({ id: r.id, title: r.title, created_at: iso(r.created_at), updated_at: iso(r.updated_at), message_count: r.n })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Gợi ý mở đầu: tài liệu chính sách/hướng dẫn người dùng đọc được (không viết cứng). */
  app.get("/api/v1/assistant/suggestions", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ai.use");
    const list = await followUps(ctx, null, null);
    return sendOk(reply, { follow_ups: list, scope_label: "Tài liệu bạn được quyền xem" }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.get("/api/v1/assistant/threads/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ai.use");
    const { id } = req.params as { id: string };
    const th = (await ctx.q<{ id: string; title: string; created_at: Date; updated_at: Date }>("SELECT id, title, created_at, updated_at FROM assistant_threads WHERE id = $1 AND member_id = $2", [id, ctx.member.id]))[0];
    if (!th) throw new DomainError("NOT_FOUND");
    const msgs = await ctx.q<{ id: string; role: string; body: string; output: AiOutput | null; run_id: string | null; created_at: Date }>("SELECT id, role, body, output, run_id, created_at FROM assistant_messages WHERE thread_id = $1 ORDER BY created_at, id", [id]);
    const lastAi = [...msgs].reverse().find((m) => m.role === "assistant")?.id;
    const views = [];
    for (const m of msgs) views.push(await messageView(ctx, m, null, m.id === lastAi));
    return sendOk(reply, { id: th.id, title: th.title, created_at: iso(th.created_at), updated_at: iso(th.updated_at), messages: views }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  // ---------------------------------------------------------------- Tác tử (M30)
  app.get("/api/v1/automation/agents", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("ai.manage", "automation.manage", "automation.stop");
    const c = await loadAgentsContext(ctx);
    const items = [];
    for (const a of c.agents) items.push(await agentView(ctx, a, c.stats, c.running, c.freezes, c.people, c.deps));
    const names = new Map<string, string>([...c.agents.map((a: any) => [a.id, a.name] as [string, string]), ...(await ctx.q<{ id: string; name: string }>("SELECT id, name FROM ai_rules")).map((r) => [r.id, r.name] as [string, string])]);
    const rulesCount = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM ai_rules"))[0].n;
    return sendOk(reply, {
      items,
      counts: { agents: items.length, rules: rulesCount, running: c.running.length },
      freezes: c.freezes.map((f: any) => freezeView(f, c.people, names)),
      tenant_frozen: c.freezes.some((f: any) => f.scope_type === "tenant"),
      tool_catalog: Object.entries(AGENT_TOOLS).map(([k, v]) => ({ key: k, ...v, always_confirm: (AI_ALWAYS_CONFIRM_TOOLS as readonly string[]).includes(k) })),
      forbidden_tools: [...AI_FORBIDDEN_TOOLS],
      can: { manage: ctx.has("ai.manage"), automation: ctx.has("automation.manage"), stop: ctx.has("automation.stop") }
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.get("/api/v1/automation/agents/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("ai.manage", "automation.manage", "automation.stop");
    const { id } = req.params as { id: string };
    const c = await loadAgentsContext(ctx);
    const a = c.agents.find((x: any) => x.id === id);
    if (!a) throw new DomainError("NOT_FOUND");
    const view = await agentView(ctx, a, c.stats, c.running, c.freezes, c.people, c.deps);
    const recent = await runViews(ctx, await ctx.q("SELECT * FROM ai_runs WHERE agent_id = $1 ORDER BY created_at DESC LIMIT 10", [id]));
    const rules = await ruleViews(ctx, await ctx.q("SELECT * FROM ai_rules WHERE agent_id = $1 ORDER BY enabled DESC, name", [id]));
    return sendOk(reply, { ...view, recent_runs: recent, rules }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.patch("/api/v1/automation/agents/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /automation/agents/:id", async () => {
      const ctx = req.ctx;
      ctx.require("ai.manage");
      const { id } = req.params as { id: string };
      const body = zAgentPatch.parse(req.body ?? {});
      const a = (await ctx.q<any>("SELECT * FROM ai_agents WHERE id = $1", [id]))[0];
      if (!a) throw new DomainError("NOT_FOUND");
      assertVersion(a.version, body.expected_version, "Tác tử");
      const tools: string[] = body.tools ?? a.tools;
      const denied = tools.filter((t) => (AI_FORBIDDEN_TOOLS as readonly string[]).includes(t));
      if (denied.length) {
        await ctx.tx((q) => ctx.audit(q, { action: "ai_agent.updated", object_type: "ai_agent", object_id: id, summary: `Từ chối cấp công cụ cấm cho ${a.name}: ${denied.join(", ")}`, outcome: "denied" }));
        throw new DomainError("TOOL_DENIED", `Công cụ không bao giờ được cấp cho tác tử: ${denied.join(", ")}`, { context: { denied } });
      }
      const unknown = tools.filter((t) => !AGENT_TOOLS[t]);
      if (unknown.length) throw new DomainError("VALIDATION_FAILED", `Công cụ không có trong danh mục: ${unknown.join(", ")}`, { fieldErrors: { tools: "Không hợp lệ" } });
      const level = body.action_level ?? a.action_level;
      if (level === "read" && tools.some((t) => AGENT_TOOLS[t].write)) throw new DomainError("VALIDATION_FAILED", "Mức Chỉ đọc và đề xuất không dùng công cụ ghi; đổi mức hành động hoặc bỏ công cụ ghi", { fieldErrors: { action_level: "Không khớp công cụ" } });
      const after = { enabled: body.enabled ?? a.enabled, action_level: level, tools, access: body.access ?? a.access, monthly_budget_vnd: body.monthly_budget_vnd === undefined ? a.monthly_budget_vnd : body.monthly_budget_vnd };
      const changed = await ctx.tx(async (q) => {
        const r = await q.query("UPDATE ai_agents SET enabled = $2, action_level = $3, tools = $4, access = $5, monthly_budget_vnd = $6, updated_at = $7, version = version + 1 WHERE id = $1 AND version = $8 RETURNING version", [id, after.enabled, after.action_level, after.tools, JSON.stringify(after.access), after.monthly_budget_vnd, ctx.nowIso(), body.expected_version]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Tác tử vừa được người khác sửa", { currentVersion: a.version });
        await ctx.audit(q, { action: "ai_agent.updated", object_type: "ai_agent", object_id: id, summary: `Sửa tác tử ${a.name}`, reason: body.reason ?? null, before: { enabled: a.enabled, action_level: a.action_level, tools: a.tools, access: a.access, monthly_budget_vnd: a.monthly_budget_vnd === null ? null : Number(a.monthly_budget_vnd) }, after });
        return r.rows[0].version;
      });
      const c = await loadAgentsContext(ctx);
      const view = await agentView(ctx, c.agents.find((x: any) => x.id === id), c.stats, c.running, c.freezes, c.people, c.deps);
      return { status: 200, body: { data: { ...view, version: changed }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/automation/agents/:id/run", async (req, reply) =>
    withIdempotency(req, reply, "POST /automation/agents/:id/run", async () => {
      const ctx = req.ctx;
      ctx.requireAny("ai.manage", "automation.manage");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ department_id: z.string().max(60).optional() }).parse(req.body ?? {});
      const a = (await ctx.q<any>("SELECT * FROM ai_agents WHERE id = $1", [id]))[0];
      if (!a) throw new DomainError("NOT_FOUND");
      if (a.key !== "report") throw new DomainError("CAPABILITY_UNAVAILABLE", "Chạy ngay chỉ hỗ trợ tác tử báo cáo tuần. Tác tử khác chạy khi người dùng gọi từ màn hình gốc (chat, họp, tài liệu).");
      const dep = body.department_id ?? (a.access?.departments ?? [])[0] ?? ctx.member.department_id;
      if (!dep) throw new DomainError("VALIDATION_FAILED", "Chọn phòng ban cần tổng hợp", { fieldErrors: { department_id: "Bắt buộc" } });
      const r = await runWeeklyReport(ctx, dep, null);
      const view = (await runViews(ctx, await ctx.q("SELECT * FROM ai_runs WHERE id = $1", [r.run_id])))[0];
      return { status: 201, body: { data: { run: view, output: r.output }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Lần chạy
  app.get("/api/v1/automation/runs", async (req, reply) => {
    const ctx = req.ctx;
    const qy = z.object({ agent_id: z.string().max(80).optional(), status: z.string().max(40).optional(), rule_id: z.string().max(80).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(100).optional(), mine: z.enum(["0", "1"]).optional() }).parse(req.query ?? {});
    const manager = ctx.has("ai.manage") || ctx.has("automation.manage") || ctx.has("automation.stop");
    if (!manager) ctx.require("ai.use");
    const params: unknown[] = [];
    let where = "TRUE";
    if (!manager || qy.mine === "1") { params.push(ctx.member.id); where += ` AND delegated_by = $${params.length}`; }
    if (qy.agent_id) { params.push(qy.agent_id); where += ` AND agent_id = $${params.length}`; }
    if (qy.rule_id) { params.push(qy.rule_id); where += ` AND rule_id = $${params.length}`; }
    if (qy.status) { params.push(qy.status.split(",")); where += ` AND status = ANY($${params.length})`; }
    const rows = await ctx.q(`SELECT * FROM ai_runs WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT 1000`, params);
    const { items, page } = pageOf(rows, qy.cursor, qy.limit ?? 25, `runs:${ctx.member.id}:${qy.agent_id ?? ""}:${qy.status ?? ""}:${qy.rule_id ?? ""}:${qy.mine ?? ""}`);
    return sendOk(reply, await runViews(ctx, items), ctx.meta({ as_of: ctx.nowIso() }), { page });
  });

  app.get("/api/v1/automation/runs/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const r = (await ctx.q<any>("SELECT * FROM ai_runs WHERE id = $1", [id]))[0];
    const manager = ctx.has("ai.manage") || ctx.has("automation.manage") || ctx.has("automation.stop");
    if (!r || (!manager && r.delegated_by !== ctx.member.id)) throw new DomainError("NOT_FOUND");
    const v = (await runViews(ctx, [r]))[0];
    return sendOk(reply, { ...v, output: r.output, tool_calls: r.tool_calls }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/automation/runs/:id/stop", async (req, reply) =>
    withIdempotency(req, reply, "POST /automation/runs/:id/stop", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: z.string().trim().max(300).optional() }).parse(req.body ?? {});
      const r = (await ctx.q<any>("SELECT * FROM ai_runs WHERE id = $1", [id]))[0];
      if (!r) throw new DomainError("NOT_FOUND");
      if (!ctx.has("automation.stop") && r.delegated_by !== ctx.member.id) throw new DomainError(ctx.has("ai.manage") ? "SCOPE_DENIED" : "NOT_FOUND");
      let stopped = false;
      if (["queued", "running"].includes(r.status)) {
        stopped = await ctx.tx(async (q) => {
          const u = await q.query("UPDATE ai_runs SET status = 'cancelled', cancelled_by = $2, finished_at = $3, error = $4, version = version + 1 WHERE id = $1 AND status IN ('queued','running') RETURNING id", [id, ctx.member.id, ctx.nowIso(), `Dừng bởi ${ctx.member.display_name}${body.reason ? `: ${body.reason}` : ""}. Bước đã hoàn tất không bị lặp lại hay hoàn tác.`]);
          if (!u.rows.length) return false;
          await ctx.audit(q, { action: "ai_run.stopped", object_type: "ai_run", object_id: id, summary: `Dừng tác vụ AI "${r.title ?? r.kind}" ở ${r.progress}%`, reason: body.reason ?? null });
          return true;
        });
      }
      const fresh = (await runViews(ctx, await ctx.q("SELECT * FROM ai_runs WHERE id = $1", [id])))[0];
      if (stopped) ctx.emit({ to: [...new Set([ctx.member.id, r.delegated_by].filter(Boolean))], type: "ai.run_updated", data: { run_id: id, status: "cancelled" } });
      return { status: 200, body: { data: { run: fresh, already_finished: !stopped }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/automation/runs/:id/retry", async (req, reply) =>
    withIdempotency(req, reply, "POST /automation/runs/:id/retry", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const r = (await ctx.q<any>("SELECT * FROM ai_runs WHERE id = $1", [id]))[0];
      const manager = ctx.has("ai.manage") || ctx.has("automation.manage");
      if (!r || (!manager && r.delegated_by !== ctx.member.id)) throw new DomainError("NOT_FOUND");
      if (r.status === "succeeded") throw new DomainError("CONFLICT", "Tác vụ đã thành công; không lặp lại hành động đã hoàn tất");
      if (["queued", "running"].includes(r.status)) throw new DomainError("CONFLICT", "Tác vụ đang chạy");
      if (r.kind !== "report.weekly" || !r.scope?.department_id) throw new DomainError("CAPABILITY_UNAVAILABLE", "Chỉ thử lại được tác vụ có đầu vào đã lưu (báo cáo tuần). Tác vụ khác: người dùng chạy lại từ màn hình gốc.");
      const base = `retry:${id}`;
      const prior = await ctx.q<{ id: string; status: string; idempotency_key: string }>("SELECT id, status, idempotency_key FROM ai_runs WHERE idempotency_key = $1 OR idempotency_key LIKE $2 ORDER BY created_at DESC", [base, `${base}:%`]);
      const live = prior.find((p) => ["succeeded", "running", "queued"].includes(p.status));
      if (live) {
        const v = (await runViews(ctx, await ctx.q("SELECT * FROM ai_runs WHERE id = $1", [live.id])))[0];
        return { status: 200, body: { data: { run: v, deduplicated: true }, meta: ctx.meta() } };
      }
      const key = prior.length ? `${base}:${prior.length + 1}` : base;
      const res = await runWeeklyReport(ctx, r.scope.department_id, key);
      await ctx.tx((q) => ctx.audit(q, { action: "ai_run.retried", object_type: "ai_run", object_id: id, summary: `Thử lại tác vụ "${r.title}" (lần chạy mới ${res.run_id})` }));
      const v = (await runViews(ctx, await ctx.q("SELECT * FROM ai_runs WHERE id = $1", [res.run_id])))[0];
      return { status: 201, body: { data: { run: v, deduplicated: false }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Dừng / mở lại tự động hoá
  app.post("/api/v1/automation/freeze", async (req, reply) =>
    withIdempotency(req, reply, "POST /automation/freeze", async () => {
      const ctx = req.ctx;
      ctx.require("automation.stop");
      const body = z.strictObject({ scope: z.enum(["tenant", "agent", "rule"]), scope_id: z.string().max(80).nullable().optional(), reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500) }).parse(req.body ?? {});
      const scopeId = body.scope === "tenant" ? null : body.scope_id ?? null;
      if (body.scope !== "tenant") {
        if (!scopeId) throw new DomainError("VALIDATION_FAILED", "Chọn tác tử hoặc quy tắc cần dừng", { fieldErrors: { scope_id: "Bắt buộc" } });
        const ok = (await ctx.q(`SELECT 1 FROM ${body.scope === "agent" ? "ai_agents" : "ai_rules"} WHERE id = $1`, [scopeId])).length;
        if (!ok) throw new DomainError("NOT_FOUND");
      }
      const existing = (await ctx.q<any>("SELECT * FROM automation_freezes WHERE active AND scope_type = $1 AND COALESCE(scope_id,'') = $2", [body.scope, scopeId ?? ""]))[0];
      if (existing) return { status: 200, body: { data: { id: existing.id, scope_type: existing.scope_type, scope_id: existing.scope_id, reason: existing.reason, deduplicated: true, cancelled_runs: 0 }, meta: ctx.meta() } };
      const fid = newId("frz");
      const cancelled = await ctx.tx(async (q) => {
        await q.query("INSERT INTO automation_freezes (id, tenant_id, scope_type, scope_id, reason, active, frozen_by, frozen_at) VALUES ($1,$2,$3,$4,$5,true,$6,$7)", [fid, ctx.tenant.id, body.scope, scopeId, body.reason, ctx.member.id, ctx.nowIso()]);
        const cond = body.scope === "tenant" ? "TRUE" : body.scope === "agent" ? "agent_id = $4" : "rule_id = $4";
        const params: unknown[] = [ctx.member.id, ctx.nowIso(), `Dừng do tạm dừng tự động hoá: ${body.reason}`];
        if (scopeId) params.push(scopeId);
        const r = await q.query(`UPDATE ai_runs SET status = 'cancelled', cancelled_by = $1, finished_at = $2, error = $3, version = version + 1 WHERE status IN ('queued','running') AND ${cond} RETURNING id`, params);
        await ctx.audit(q, { action: "automation.frozen", object_type: "automation_freeze", object_id: fid, summary: body.scope === "tenant" ? "Dừng toàn bộ tự động hoá và AI" : `Dừng ${body.scope === "agent" ? "tác tử" : "quy tắc"} ${scopeId}`, reason: body.reason, after: { scope: body.scope, scope_id: scopeId, cancelled_runs: r.rows.length } });
        return r.rows.length;
      });
      return { status: 201, body: { data: { id: fid, scope_type: body.scope, scope_id: scopeId, reason: body.reason, deduplicated: false, cancelled_runs: cancelled }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/automation/unfreeze", async (req, reply) =>
    withIdempotency(req, reply, "POST /automation/unfreeze", async () => {
      const ctx = req.ctx;
      ctx.require("automation.stop");
      const body = z.strictObject({ freeze_id: z.string().max(80), reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500) }).parse(req.body ?? {});
      const f = (await ctx.q<any>("SELECT * FROM automation_freezes WHERE id = $1", [body.freeze_id]))[0];
      if (!f) throw new DomainError("NOT_FOUND");
      if (!f.active) return { status: 200, body: { data: { id: f.id, active: false, already_inactive: true }, meta: ctx.meta() } };
      await ctx.tx(async (q) => {
        await q.query("UPDATE automation_freezes SET active = false, unfrozen_by = $2, unfrozen_at = $3, unfreeze_reason = $4 WHERE id = $1", [f.id, ctx.member.id, ctx.nowIso(), body.reason]);
        await ctx.audit(q, { action: "automation.unfrozen", object_type: "automation_freeze", object_id: f.id, summary: f.scope_type === "tenant" ? "Mở lại toàn bộ tự động hoá" : `Mở lại ${f.scope_type} ${f.scope_id}`, reason: body.reason });
      });
      return { status: 200, body: { data: { id: f.id, active: false, already_inactive: false }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Quy tắc tự động
  app.get("/api/v1/automation/rules", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ai.use");
    const manager = ctx.has("automation.manage") || ctx.has("ai.manage") || ctx.has("automation.stop");
    const rows = manager ? await ctx.q("SELECT * FROM ai_rules ORDER BY enabled DESC, created_at, name") : await ctx.q("SELECT * FROM ai_rules WHERE owner_member_id = $1 ORDER BY enabled DESC, created_at", [ctx.member.id]);
    return sendOk(reply, await ruleViews(ctx, rows), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/automation/rules", async (req, reply) =>
    withIdempotency(req, reply, "POST /automation/rules", async () => {
      const ctx = req.ctx;
      ctx.require("ai.use");
      const body = zRuleCreate.parse(req.body ?? {});
      if (body.scope !== "personal") ctx.require("automation.manage");
      const config = validateRuleConfig(body.trigger, body.action, body.config ?? {});
      const enabled = Boolean(body.enabled);
      if (enabled && !SUPPORTED_RULE_ENGINES.has(`${body.trigger}:${body.action}`)) throw new DomainError("CAPABILITY_UNAVAILABLE", "Động cơ cho loại quy tắc này chưa chạy trong bản hiện tại; lưu ở trạng thái tắt");
      if (body.agent_id && !(await ctx.q("SELECT 1 FROM ai_agents WHERE id = $1", [body.agent_id])).length) throw new DomainError("VALIDATION_FAILED", "Tác tử không tồn tại", { fieldErrors: { agent_id: "Không hợp lệ" } });
      const id = newId("rule");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO ai_rules (id, tenant_id, name, description, trigger, config, action, scope, owner_member_id, agent_id, enabled, run_count, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,0,$12,$12,1)", [id, ctx.tenant.id, body.name, body.description ?? null, body.trigger, JSON.stringify(config), body.action, body.scope, ctx.member.id, body.agent_id ?? null, enabled, now]);
        await ctx.audit(q, { action: "ai_rule.created", object_type: "ai_rule", object_id: id, summary: `Tạo quy tắc "${body.name}" (${RULE_SCOPE_LABELS[body.scope]})`, after: { trigger: body.trigger, action: body.action, scope: body.scope, enabled } });
      });
      return { status: 201, body: { data: (await ruleViews(ctx, await ctx.q("SELECT * FROM ai_rules WHERE id = $1", [id])))[0], meta: ctx.meta() } };
    }, { required: true })
  );

  app.patch("/api/v1/automation/rules/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /automation/rules/:id", async () => {
      const ctx = req.ctx;
      ctx.require("ai.use");
      const { id } = req.params as { id: string };
      const body = zRulePatch.parse(req.body ?? {});
      const r = (await ctx.q<any>("SELECT * FROM ai_rules WHERE id = $1", [id]))[0];
      const manager = ctx.has("automation.manage");
      if (!r || (!manager && r.owner_member_id !== ctx.member.id)) throw new DomainError("NOT_FOUND");
      if (!manager && (r.scope !== "personal" || (body.scope && body.scope !== "personal"))) throw new DomainError("SCOPE_DENIED", "Quy tắc nhóm hoặc toàn công ty cần quyền quản lý tự động hoá");
      assertVersion(r.version, body.expected_version, "Quy tắc");
      const enabled = body.enabled ?? r.enabled;
      if (enabled && !r.enabled && !SUPPORTED_RULE_ENGINES.has(`${r.trigger}:${r.action}`)) throw new DomainError("CAPABILITY_UNAVAILABLE", "Động cơ cho loại quy tắc này chưa chạy trong bản hiện tại; chưa bật được");
      const config = body.config ? validateRuleConfig(r.trigger, r.action, body.config) : r.config;
      const after = { name: body.name ?? r.name, description: body.description === undefined ? r.description : body.description, enabled, scope: body.scope ?? r.scope, config };
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE ai_rules SET name = $2, description = $3, enabled = $4, scope = $5, config = $6, updated_at = $7, version = version + 1 WHERE id = $1 AND version = $8 RETURNING id", [id, after.name, after.description, after.enabled, after.scope, JSON.stringify(after.config), ctx.nowIso(), body.expected_version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Quy tắc vừa được người khác sửa", { currentVersion: r.version });
        await ctx.audit(q, { action: "ai_rule.updated", object_type: "ai_rule", object_id: id, summary: enabled !== r.enabled ? `${enabled ? "Bật" : "Tắt"} quy tắc "${after.name}"` : `Sửa quy tắc "${after.name}"`, before: { enabled: r.enabled, scope: r.scope, config: r.config }, after: { enabled, scope: after.scope, config } });
      });
      return { status: 200, body: { data: (await ruleViews(ctx, await ctx.q("SELECT * FROM ai_rules WHERE id = $1", [id])))[0], meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Chi phí & hạn mức
  app.get("/api/v1/automation/budget", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("ai.manage", "automation.manage", "automation.stop");
    return sendOk(reply, await budgetView(ctx), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.patch("/api/v1/automation/budget", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /automation/budget", async () => {
      const ctx = req.ctx;
      ctx.require("ai.manage");
      const body = z.strictObject({ limit_vnd: z.number().int().min(0).max(10_000_000_000), reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500), expected_version: z.number().int() }).parse(req.body ?? {});
      const m = monthsOf(ctx.nowIso());
      const b = (await ctx.q<{ limit_vnd: string; version: number | null }>("SELECT limit_vnd, version FROM ai_budgets WHERE month = $1", [m.month]))[0];
      assertVersion(b ? b.version ?? 1 : 0, body.expected_version, "Hạn mức");
      await ctx.tx(async (q) => {
        if (!b) await q.query("INSERT INTO ai_budgets (tenant_id, month, limit_vnd, spent_vnd, updated_at, version) VALUES ($1,$2,$3,0,$4,1)", [ctx.tenant.id, m.month, body.limit_vnd, ctx.nowIso()]);
        else {
          const u = await q.query("UPDATE ai_budgets SET limit_vnd = $2, updated_at = $3, version = COALESCE(version,1) + 1 WHERE month = $1 AND COALESCE(version,1) = $4 RETURNING month", [m.month, body.limit_vnd, ctx.nowIso(), body.expected_version]);
          if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Hạn mức vừa được người khác sửa");
        }
        await ctx.audit(q, { action: "ai_budget.updated", object_type: "ai_budget", object_id: m.month, summary: `Đổi hạn mức AI tháng ${m.month}: ${Number(b?.limit_vnd ?? 0).toLocaleString("vi-VN")} đ → ${body.limit_vnd.toLocaleString("vi-VN")} đ`, reason: body.reason, before: { limit_vnd: b ? Number(b.limit_vnd) : null }, after: { limit_vnd: body.limit_vnd } });
      });
      return { status: 200, body: { data: await budgetView(ctx), meta: ctx.meta() } };
    }, { required: true })
  );

  /** Trạng thái dừng hiện hành (cho banner ở M29/M30). */
  app.get("/api/v1/automation/status", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ai.use");
    const f = await isFrozen(ctx, {});
    const agent = (await ctx.q<{ enabled: boolean; id: string }>("SELECT id, enabled FROM ai_agents WHERE key = 'knowledge'"))[0];
    const fa = agent ? await isFrozen(ctx, { agent_id: agent.id }) : f;
    const b = await budgetView(ctx);
    return sendOk(reply, { tenant_frozen: f.frozen, frozen_reason: fa.reason, assistant_available: Boolean(agent?.enabled) && !fa.frozen && !b.exceeded, assistant_disabled: agent ? !agent.enabled : false, budget_exceeded: b.exceeded }, ctx.meta({ as_of: ctx.nowIso() }));
  });
}
