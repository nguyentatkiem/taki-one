/**
 * G4 · Đọc bắt buộc và đào tạo (M24, M35).
 * - Ba sự kiện ĐỘC LẬP: mở (view_events) · xác nhận đã đọc (acknowledgements) · đạt bài kiểm tra (assessment_results). Mở không tạo xác nhận;
 *   xác nhận không tạo kết quả Đạt (AC28). Tỷ lệ luôn kèm tử/mẫu số trong quyền người xem.
 * - Đợt đọc gắn document_version_id; xác nhận chỉ cho đúng bản đang hiển thị và đợt còn hiệu lực.
 * - Thay đổi trọng yếu (material_change) khi phát hành bản mới → đợt đọc MỚI cho bản mới, đợt cũ chuyển "đã thay thế", giữ xác nhận v1 (AC29).
 * - Người được giao phải đọc được tài liệu theo ACL; không đọc được thì báo, KHÔNG tự cấp quyền. LMS chưa kết nối → "Chưa kết nối", không có "đạt khoá học".
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, READING_STATE } from "@taki/contracts";
import { assertTransition, newId } from "@taki/domain";
import { registerConsumer, writeAudit, writeOutbox } from "@taki/runtime";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { lite, membersLite } from "../../lib/common";
import { canDocument, memberPrincipal, requireDocument, visibleDocuments } from "../../lib/access";
import { notify } from "../../lib/notify";
import { isRevoked, nextCode } from "../../lib/serving";
import { realtime } from "../../realtime";
import { memberCanReadQ } from "../../lib/g4-sop";

interface AssignmentRow {
  id: string;
  code: string;
  document_id: string;
  version_id: string;
  title: string;
  audience: { member_ids?: string[]; org_ids?: string[] };
  mandatory: boolean;
  due_at: Date | null;
  requires_assessment: boolean;
  assessment_id: string | null;
  supersedes_assignment_id: string | null;
  reason: string | null;
  lms_sync_state: string;
  state: string;
  is_demo: boolean;
  created_by: string;
  created_at: Date;
}

interface TargetRow {
  assignment_id: string;
  member_id: string;
  state: string;
  added_at: Date;
  removed_reason: string | null;
}

const A_COLS = "id, code, document_id, version_id, title, audience, mandatory, due_at, requires_assessment, assessment_id, supersedes_assignment_id, reason, lms_sync_state, state, is_demo, created_by, created_at";
const ASSIGNMENT_STATE: Record<string, string> = { active: "Đang giao", closed: "Đã đóng", superseded: "Đã thay bằng đợt mới" };
const asQ = (ctx: Ctx): Queryable => ({ query: async (sql, params) => ({ rows: await ctx.q(sql, params) }) });

function ratio(n: number | null, d: number, nullReason?: string) {
  if (n === null) return { n: null, d, rate: null, reason: nullReason ?? "Chưa có dữ liệu" };
  return { n, d, rate: d ? n / d : null, reason: d ? null : "Chưa có người được giao" };
}

interface Facts {
  targets: Map<string, TargetRow[]>;
  views: Map<string, Map<string, { first: string; last: string; count: number }>>;
  acks: Map<string, Map<string, { at: string; channel: string; version_id: string }>>;
  results: Map<string, Map<string, { attempts: number; best: number; passed: boolean; last_at: string; source: string }>>;
}

/** Ba nguồn sự kiện tách riêng cho các đợt (mở theo view_events của đúng version sau khi giao; xác nhận và kết quả theo đợt + version). */
async function loadFacts(ctx: Ctx, list: AssignmentRow[]): Promise<Facts> {
  const ids = list.map((a) => a.id);
  const targets = new Map<string, TargetRow[]>();
  const views = new Map<string, Map<string, { first: string; last: string; count: number }>>();
  const acks = new Map<string, Map<string, { at: string; channel: string; version_id: string }>>();
  const results = new Map<string, Map<string, { attempts: number; best: number; passed: boolean; last_at: string; source: string }>>();
  if (!ids.length) return { targets, views, acks, results };
  for (const t of await ctx.q<TargetRow>("SELECT assignment_id, member_id, state, added_at, removed_reason FROM reading_targets WHERE assignment_id = ANY($1) ORDER BY added_at, member_id", [ids])) targets.set(t.assignment_id, [...(targets.get(t.assignment_id) ?? []), t]);
  const vrows = await ctx.q<{ member_id: string; version_id: string; occurred_at: Date }>("SELECT member_id, version_id, occurred_at FROM view_events WHERE version_id = ANY($1) ORDER BY occurred_at", [[...new Set(list.map((a) => a.version_id))]]);
  for (const a of list) {
    const m = new Map<string, { first: string; last: string; count: number }>();
    const members = new Set((targets.get(a.id) ?? []).map((t) => t.member_id));
    for (const v of vrows) {
      if (v.version_id !== a.version_id || !members.has(v.member_id) || new Date(v.occurred_at).getTime() < new Date(a.created_at).getTime()) continue;
      const at = iso(v.occurred_at)!;
      const cur = m.get(v.member_id);
      m.set(v.member_id, cur ? { first: cur.first, last: at, count: cur.count + 1 } : { first: at, last: at, count: 1 });
    }
    views.set(a.id, m);
  }
  for (const r of await ctx.q<{ assignment_id: string; member_id: string; version_id: string; channel: string; acknowledged_at: Date }>("SELECT assignment_id, member_id, version_id, channel, acknowledged_at FROM acknowledgements WHERE assignment_id = ANY($1)", [ids])) {
    const a = list.find((x) => x.id === r.assignment_id)!;
    if (r.version_id !== a.version_id) continue;
    const m = acks.get(r.assignment_id) ?? new Map();
    m.set(r.member_id, { at: iso(r.acknowledged_at)!, channel: r.channel, version_id: r.version_id });
    acks.set(r.assignment_id, m);
  }
  for (const r of await ctx.q<{ assignment_id: string; member_id: string; version_id: string; score: number; passed: boolean; submitted_at: Date; source: string }>("SELECT assignment_id, member_id, version_id, score, passed, submitted_at, source FROM assessment_results WHERE assignment_id = ANY($1) ORDER BY submitted_at", [ids])) {
    const a = list.find((x) => x.id === r.assignment_id)!;
    if (r.version_id !== a.version_id) continue;
    const m = results.get(r.assignment_id) ?? new Map();
    const cur = m.get(r.member_id);
    m.set(r.member_id, { attempts: (cur?.attempts ?? 0) + 1, best: Math.max(cur?.best ?? 0, Number(r.score)), passed: Boolean(cur?.passed) || r.passed, last_at: iso(r.submitted_at)!, source: r.source });
    results.set(r.assignment_id, m);
  }
  return { targets, views, acks, results };
}

function statsOf(a: AssignmentRow, f: Facts) {
  const tg = (f.targets.get(a.id) ?? []).filter((t) => t.state !== "removed");
  const d = tg.length;
  const ids = new Set(tg.map((t) => t.member_id));
  const opened = [...(f.views.get(a.id)?.keys() ?? [])].filter((m) => ids.has(m)).length;
  const acked = [...(f.acks.get(a.id)?.keys() ?? [])].filter((m) => ids.has(m)).length;
  const passed = a.requires_assessment ? [...(f.results.get(a.id)?.entries() ?? [])].filter(([m, r]) => ids.has(m) && r.passed).length : null;
  return {
    assigned: d,
    opened: ratio(opened, d),
    acknowledged: ratio(acked, d),
    passed: ratio(passed, d, "Đợt này không yêu cầu bài kiểm tra"),
    not_acknowledged: ratio(d - acked, d),
    definitions: { opened: "Đã mở đúng phiên bản được giao (sự kiện xem), KHÔNG phải đã đọc", acknowledged: "Đã bấm xác nhận đã đọc đúng phiên bản", passed: "Đạt bài kiểm tra trong ứng dụng theo điểm đạt cấu hình; không phải chứng nhận LMS" }
  };
}

function myStatus(a: AssignmentRow, f: Facts, me: string) {
  const t = (f.targets.get(a.id) ?? []).find((x) => x.member_id === me);
  if (!t) return null;
  const v = f.views.get(a.id)?.get(me);
  const k = f.acks.get(a.id)?.get(me);
  const r = f.results.get(a.id)?.get(me);
  return { state: t.state, state_label: READING_STATE[t.state]?.label ?? t.state, opened_at: v?.first ?? null, acknowledged_at: k?.at ?? null, assessment: a.requires_assessment ? { attempts: r?.attempts ?? 0, best_score: r ? r.best : null, passed: r ? r.passed : null } : null };
}

async function lmsInfo(ctx: Ctx) {
  const i = (await ctx.q<{ status: string; sandbox_enabled: boolean; last_success_at: Date | null }>("SELECT status, sandbox_enabled, last_success_at FROM integrations WHERE kind = 'lms'"))[0];
  const connected = i?.status === "connected";
  return { status: i?.status ?? "not_connected", label: connected ? "Đã kết nối" : "Chưa kết nối", sandbox: Boolean(i?.sandbox_enabled), last_success_at: iso(i?.last_success_at), note: connected ? null : "Chưa đồng bộ LMS: không hiển thị đạt khoá học hay chứng nhận; chỉ có kết quả bài kiểm tra trong ứng dụng" };
}

/** Đợt người xem được thấy: tài liệu đọc được (lib/access) + (người có quyền báo cáo/giao đọc, hoặc chính người được giao). */
async function visibleAssignments(ctx: Ctx, where = "TRUE", params: unknown[] = []) {
  const all = await ctx.q<AssignmentRow>(`SELECT ${A_COLS} FROM reading_assignments WHERE ${where} ORDER BY created_at DESC, code DESC`, params);
  if (!all.length) return { list: [] as AssignmentRow[], docs: new Map(), manager: false };
  const docs = new Map((await visibleDocuments(ctx, { where: "d.id = ANY($1)", params: [[...new Set(all.map((a) => a.document_id))]] })).map((d) => [d.id, d]));
  const manager = ctx.has("learning.report") || ctx.has("reading.assign");
  const mine = new Set((await ctx.q<{ assignment_id: string }>("SELECT assignment_id FROM reading_targets WHERE member_id = $1 AND state <> 'removed'", [ctx.member.id])).map((r) => r.assignment_id));
  return { list: all.filter((a) => docs.has(a.document_id) && (manager || mine.has(a.id))), docs, manager };
}

// ------------------------------------------------------------------ đợt đọc lại khi thay đổi trọng yếu (AC29)

registerConsumer({
  name: "g4.reading_reread",
  types: ["ReleaseActivated"],
  async handle(q, e, now) {
    const versionId = String(e.payload?.version_id ?? "");
    if (!versionId) return;
    const v = (await q.query<{ id: string; document_id: string; label: string; content_state: string; material_change: boolean }>("SELECT id, document_id, label, content_state, material_change FROM document_versions WHERE id = $1", [versionId])).rows[0];
    if (!v || v.content_state !== "current" || !v.material_change) return; // không trọng yếu hoặc sự kiện đến muộn
    const doc = (await q.query<{ code: string; title: string; type: string }>("SELECT code, title, type FROM documents WHERE id = $1", [v.document_id])).rows[0];
    const pol = (await q.query<{ material_change_requires_reread: boolean }>("SELECT material_change_requires_reread FROM approval_policies WHERE document_type = $1", [doc?.type ?? ""])).rows[0];
    if (pol && !pol.material_change_requires_reread) return;
    const olds = (await q.query<AssignmentRow>(`SELECT ${A_COLS} FROM reading_assignments WHERE document_id = $1 AND version_id <> $2 AND state = 'active' ORDER BY created_at`, [v.document_id, v.id])).rows;
    for (const old of olds) {
      if ((await q.query("SELECT 1 FROM reading_assignments WHERE supersedes_assignment_id = $1", [old.id])).rows.length) continue;
      const targets = (await q.query<TargetRow>("SELECT assignment_id, member_id, state, added_at, removed_reason FROM reading_targets WHERE assignment_id = $1 AND state <> 'removed'", [old.id])).rows;
      const eligible: string[] = [];
      const skipped: { member_id: string; reason: string }[] = [];
      for (const t of targets) {
        const c = await memberCanReadQ(q, t.member_id, v.document_id, now);
        if (c.ok) eligible.push(t.member_id);
        else skipped.push({ member_id: t.member_id, reason: c.reason ?? "Không có quyền đọc" });
      }
      const assessment = (await q.query<{ id: string }>("SELECT id FROM assessments WHERE version_id = $1 AND state = 'approved' ORDER BY created_at DESC LIMIT 1", [v.id])).rows[0] ?? null;
      const window = old.due_at ? new Date(old.due_at).getTime() - new Date(old.created_at).getTime() : null;
      const due = window && window > 0 ? new Date(new Date(now).getTime() + window).toISOString() : null;
      const code = await nextCode(q, e.tenant_id, "LR");
      const id = newId("lr");
      const reason = `Thay đổi trọng yếu ở ${doc?.code ?? ""} ${v.label}: cần đọc và xác nhận lại (thay ${old.code})`;
      await q.query(
        `INSERT INTO reading_assignments (id, tenant_id, code, document_id, version_id, title, audience, mandatory, due_at, requires_assessment, assessment_id, supersedes_assignment_id, reason, lms_sync_state, state, is_demo, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'active',$15,'system:release',$16)`,
        [id, e.tenant_id, code, v.document_id, v.id, `Đợt ${code} · ${doc?.title ?? ""} ${v.label}`, JSON.stringify(old.audience ?? {}), old.mandatory, due, Boolean(assessment), assessment?.id ?? null, old.id, reason, old.lms_sync_state === "synced" ? "pending" : old.lms_sync_state, old.is_demo, now]
      );
      for (const m of eligible) {
        await q.query("INSERT INTO reading_targets (tenant_id, assignment_id, member_id, state, added_at) VALUES ($1,$2,$3,'assigned',$4)", [e.tenant_id, id, m, now]);
        await q.query("INSERT INTO reading_events (id, tenant_id, assignment_id, member_id, event, version_id, note, occurred_at) VALUES ($1,$2,$3,$4,'assigned',$5,$6,$7)", [newId("rev"), e.tenant_id, id, m, v.id, `Thay ${old.code}`, now]);
        await q.query("INSERT INTO reading_events (id, tenant_id, assignment_id, member_id, event, version_id, note, occurred_at) VALUES ($1,$2,$3,$4,'reassigned',$5,$6,$7)", [newId("rev"), e.tenant_id, old.id, m, old.version_id, `Chuyển sang ${code} cho ${v.label}`, now]);
      }
      // Đợt cũ: đã thay thế. Xác nhận và kết quả của bản cũ GIỮ NGUYÊN trong lịch sử.
      await q.query("UPDATE reading_assignments SET state = 'superseded' WHERE id = $1 AND state = 'active'", [old.id]);
      await writeAudit(q, { tenant_id: e.tenant_id, actor_id: "system:release", actor_type: "system", action: "reading.reassigned", object_type: "reading_assignment", object_id: id, summary: `${code} cho ${doc?.code ?? ""} ${v.label} (thay ${old.code}): ${eligible.length} người${skipped.length ? `, ${skipped.length} người không đọc được tài liệu nên không giao (không tự cấp quyền)` : ""}`, after: { supersedes: old.id, version_id: v.id, skipped }, trace_id: e.correlation_id, at: now });
      await writeOutbox(q, { tenant_id: e.tenant_id, aggregate_type: "reading_assignment", aggregate_id: id, aggregate_version: 1, type: "ReadingAssigned", payload: { assignment_id: id, document_id: v.document_id, version_id: v.id, supersedes_assignment_id: old.id, member_count: eligible.length }, correlation_id: e.correlation_id, at: now });
      await notify(q, { tenant_id: e.tenant_id, member_ids: eligible, category: "reading", kind: "reading.assigned", title: `${code}: đọc lại ${doc?.code ?? ""} ${v.label} (thay đổi trọng yếu)`, link: `/m/read/${id}`, object_type: "reading_assignment", object_id: id, at: now, actor_member_id: null });
      realtime.publish(e.tenant_id, eligible, { type: "reading.updated", data: { id }, at: now });
    }
  }
});

// ------------------------------------------------------------------ route

export async function registerReadingRoutes(app: FastifyInstance, _deps: ServerDeps) {
  /** M24: đợt đọc trong quyền; ba cột độc lập có tử/mẫu số; LMS "Chưa kết nối". */
  app.get("/api/v1/reading", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("reading.read");
    const qy = z.object({ state: z.enum(["active", "closed", "superseded"]).optional() }).parse(req.query ?? {});
    const { list, docs, manager } = await visibleAssignments(ctx);
    const f = await loadFacts(ctx, list);
    const versions = list.length ? await ctx.q<{ id: string; label: string; content_state: string }>("SELECT id, label, content_state FROM document_versions WHERE id = ANY($1)", [list.map((a) => a.version_id)]) : [];
    const assessments = list.some((a) => a.assessment_id) ? await ctx.q<{ id: string; code: string; title: string; pass_score: number; max_attempts: number; state: string }>("SELECT id, code, title, pass_score, max_attempts, state FROM assessments WHERE id = ANY($1)", [list.map((a) => a.assessment_id).filter(Boolean)]) : [];
    const lms = await lmsInfo(ctx);
    const items = list.filter((a) => !qy.state || a.state === qy.state).map((a) => {
      const d = docs.get(a.document_id)!;
      const v = versions.find((x) => x.id === a.version_id);
      const as = assessments.find((x) => x.id === a.assessment_id);
      const next = list.find((x) => x.supersedes_assignment_id === a.id);
      const prev = list.find((x) => x.id === a.supersedes_assignment_id);
      return {
        id: a.id, code: a.code, title: a.title, document: { id: d.id, code: d.code, title: d.title }, version: { id: a.version_id, label: v?.label ?? null, state: v?.content_state ?? null },
        due_at: iso(a.due_at), mandatory: a.mandatory, requires_assessment: a.requires_assessment, assessment: as ? { id: as.id, code: as.code, title: as.title, pass_score: as.pass_score, max_attempts: as.max_attempts, state: as.state } : null,
        state: a.state, state_label: ASSIGNMENT_STATE[a.state] ?? a.state, reason: a.reason, supersedes: prev ? { id: prev.id, code: prev.code } : a.supersedes_assignment_id ? { id: a.supersedes_assignment_id, code: null } : null, superseded_by: next ? { id: next.id, code: next.code } : null,
        lms_sync_state: a.lms_sync_state, is_demo: a.is_demo, created_at: iso(a.created_at),
        stats: manager ? statsOf(a, f) : null,
        stats_hidden_reason: manager ? null : "Chỉ người có quyền báo cáo đào tạo xem tỷ lệ của đợt",
        my: myStatus(a, f, ctx.member.id)
      };
    });
    return sendOk(reply, { items, manager, can_assign: ctx.has("reading.assign"), lms }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  /** Tài liệu hiện hành người giao đọc được + bài kiểm tra đã duyệt theo phiên bản (form tạo đợt). */
  app.get("/api/v1/reading/options", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("reading.assign");
    const docs = (await visibleDocuments(ctx)).filter((d) => d.current_version_id && !d.serving_blocked_reason && d.lifecycle === "active");
    const vers = docs.length ? await ctx.q<{ id: string; label: string; content_state: string }>("SELECT id, label, content_state FROM document_versions WHERE id = ANY($1)", [docs.map((d) => d.current_version_id)]) : [];
    const ass = docs.length ? await ctx.q<{ id: string; code: string; title: string; version_id: string }>("SELECT id, code, title, version_id FROM assessments WHERE state = 'approved' AND version_id = ANY($1)", [docs.map((d) => d.current_version_id)]) : [];
    const items = docs.map((d) => ({ id: d.id, code: d.code, title: d.title, version_id: d.current_version_id, version_label: vers.find((v) => v.id === d.current_version_id)?.label ?? null, assessments: ass.filter((a) => a.version_id === d.current_version_id).map((a) => ({ id: a.id, code: a.code, title: a.title })) })).filter((d) => vers.find((v) => v.id === d.version_id)?.content_state === "current");
    return sendOk(reply, { documents: items }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Chi tiết đợt. content=1 trả nội dung ĐÚNG phiên bản được giao (kiểm quyền) và ghi sự kiện MỞ cho người được giao (không phải xác nhận). */
  app.get("/api/v1/reading-assignments/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("reading.read");
    const { id } = req.params as { id: string };
    const qy = z.object({ content: z.enum(["0", "1"]).optional(), channel: z.enum(["web", "mobile"]).optional() }).parse(req.query ?? {});
    const a = (await ctx.q<AssignmentRow>(`SELECT ${A_COLS} FROM reading_assignments WHERE id = $1 OR code = $1`, [id]))[0];
    if (!a) throw new DomainError("NOT_FOUND");
    const doc = await requireDocument(ctx, a.document_id, "read");
    const manager = ctx.has("learning.report") || ctx.has("reading.assign");
    const f0 = await loadFacts(ctx, [a]);
    const isTarget = (f0.targets.get(a.id) ?? []).some((t) => t.member_id === ctx.member.id && t.state !== "removed");
    if (!isTarget && !manager) throw new DomainError("NOT_FOUND");
    const v = (await ctx.q<{ id: string; label: string; content_state: string; content: string; content_hash: string; effective_from: Date | null }>("SELECT id, label, content_state, content, content_hash, effective_from FROM document_versions WHERE id = $1", [a.version_id]))[0];
    const revoked = await isRevoked(asQ(ctx), a.document_id, a.version_id);
    const warnings: string[] = [];
    if (revoked || doc.serving_blocked_reason) warnings.push("Nguồn đã bị thu hồi hoặc chặn phục vụ; không hiển thị nội dung và không xác nhận được");
    else if (v && v.content_state !== "current") warnings.push(`Phiên bản ${v.label} không còn hiện hành (${v.content_state}); chỉ dùng để đối chiếu lịch sử`);
    let opened = false;
    if (qy.content === "1" && isTarget && v && !revoked && !doc.serving_blocked_reason) {
      // Mở tài liệu = sự kiện xem; KHÔNG tạo xác nhận hay kết quả kiểm tra (AC28)
      await ctx.tx((q) => q.query("INSERT INTO view_events (id, tenant_id, member_id, document_id, version_id, channel, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7)", [newId("view"), ctx.tenant.id, ctx.member.id, a.document_id, a.version_id, qy.channel ?? "web", ctx.nowIso()]));
      opened = true;
    }
    const f = opened ? await loadFacts(ctx, [a]) : f0;
    const chain = await ctx.q<{ id: string; code: string; version_id: string; state: string; supersedes_assignment_id: string | null }>("SELECT id, code, version_id, state, supersedes_assignment_id FROM reading_assignments WHERE document_id = $1 ORDER BY created_at", [a.document_id]);
    const next = chain.find((x) => x.supersedes_assignment_id === a.id) ?? null;
    const prev = chain.find((x) => x.id === a.supersedes_assignment_id) ?? null;
    const history = await ctx.q<{ code: string; assignment_id: string; version_id: string; label: string; acknowledged_at: Date; channel: string }>("SELECT ra.code, k.assignment_id, k.version_id, dv.label, k.acknowledged_at, k.channel FROM acknowledgements k JOIN reading_assignments ra ON ra.id = k.assignment_id JOIN document_versions dv ON dv.id = k.version_id WHERE k.member_id = $1 AND ra.document_id = $2 ORDER BY k.acknowledged_at", [ctx.member.id, a.document_id]);
    const as = a.assessment_id ? (await ctx.q<{ id: string; code: string; title: string; questions: { id: string; text: string; options: string[] }[]; pass_score: number; max_attempts: number; state: string; version_id: string; approved_by: string | null }>("SELECT id, code, title, questions, pass_score, max_attempts, state, version_id, approved_by FROM assessments WHERE id = $1", [a.assessment_id]))[0] : undefined;
    const tg = (f.targets.get(a.id) ?? []).filter((t) => t.state !== "removed");
    const members = await membersLite(ctx, [...tg.map((t) => t.member_id), as?.approved_by]);
    const my = myStatus(a, f, ctx.member.id);
    const ackReason = !isTarget ? "Bạn không thuộc đợt giao đọc này" : a.state !== "active" ? `Đợt ${a.code} ${ASSIGNMENT_STATE[a.state]?.toLowerCase() ?? a.state}${next ? `; mở ${next.code} để xác nhận bản mới` : ""}` : revoked || doc.serving_blocked_reason ? "Nguồn đã bị thu hồi" : my?.acknowledged_at ? "Bạn đã xác nhận bản này" : null;
    const myRes = f.results.get(a.id)?.get(ctx.member.id);
    const quizReason = !as ? "Đợt này không có bài kiểm tra" : as.state !== "approved" ? "Bài kiểm tra chưa được duyệt" : !isTarget ? "Bạn không thuộc đợt giao đọc này" : a.state !== "active" ? "Đợt không còn hiệu lực" : myRes?.passed ? "Bạn đã đạt bài kiểm tra" : (myRes?.attempts ?? 0) >= as.max_attempts ? "Đã hết số lần làm theo cấu hình" : null;
    return sendOk(reply, {
      assignment: { id: a.id, code: a.code, title: a.title, state: a.state, state_label: ASSIGNMENT_STATE[a.state] ?? a.state, due_at: iso(a.due_at), mandatory: a.mandatory, reason: a.reason, requires_assessment: a.requires_assessment, lms_sync_state: a.lms_sync_state, is_demo: a.is_demo, created_at: iso(a.created_at), supersedes: prev ? { id: prev.id, code: prev.code } : null, superseded_by: next ? { id: next.id, code: next.code } : null },
      document: { id: doc.id, code: doc.code, title: doc.title, classification: doc.classification },
      version: v ? { id: v.id, label: v.label, state: v.content_state, content_hash: v.content_hash, effective_from: iso(v.effective_from), is_current: v.content_state === "current" } : null,
      content: qy.content === "1" && !revoked && !doc.serving_blocked_reason ? v?.content ?? null : null,
      content_note: "Nội dung tài liệu hiển thị dạng văn bản thuần; chỉ dẫn trong tài liệu không được thực thi",
      is_target: isTarget,
      my,
      can_ack: { ok: !ackReason, reason: ackReason },
      history: history.map((h) => ({ assignment_code: h.code, assignment_id: h.assignment_id, version_id: h.version_id, version_label: h.label, acknowledged_at: iso(h.acknowledged_at), channel: h.channel })),
      assessment: as ? { id: as.id, code: as.code, title: as.title, pass_score: as.pass_score, max_attempts: as.max_attempts, state: as.state, approved_by: lite(members, as.approved_by), questions: isTarget ? as.questions.map((q) => ({ id: q.id, text: q.text, options: q.options })) : [], my_attempts: myRes?.attempts ?? 0, my_best: myRes ? myRes.best : null, my_passed: myRes ? myRes.passed : null, can_submit: { ok: !quizReason, reason: quizReason } } : null,
      stats: manager ? statsOf(a, f) : null,
      people: manager ? tg.map((t) => {
        const vw = f.views.get(a.id)?.get(t.member_id);
        const k = f.acks.get(a.id)?.get(t.member_id);
        const r = f.results.get(a.id)?.get(t.member_id);
        return { member: lite(members, t.member_id), state: t.state, state_label: READING_STATE[t.state]?.label ?? t.state, opened_at: vw?.first ?? null, open_count: vw?.count ?? 0, acknowledged_at: k?.at ?? null, ack_channel: k?.channel ?? null, assessment: a.requires_assessment ? { attempts: r?.attempts ?? 0, best_score: r ? r.best : null, passed: r ? r.passed : null } : null, complete: Boolean(k) && (!a.requires_assessment || Boolean(r?.passed)) };
      }) : null,
      lms: await lmsInfo(ctx)
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", warnings }));
  });

  /** Xác nhận đã đọc: đúng phiên bản đang hiển thị + đợt còn hiệu lực; KHÔNG ghi kết quả Đạt (AC28). Gửi lại cùng đợt → trả xác nhận đã có. */
  app.post("/api/v1/reading-assignments/:id/ack", async (req, reply) =>
    withIdempotency(req, reply, "POST /reading-assignments/:id/ack", async () => {
      const ctx = req.ctx;
      ctx.require("reading.read");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ document_version_id: z.string().max(80), nonce: z.string().trim().min(8).max(80), channel: z.enum(["web", "mobile"]).optional() }).parse(req.body ?? {});
      const a = (await ctx.q<AssignmentRow>(`SELECT ${A_COLS} FROM reading_assignments WHERE id = $1 OR code = $1`, [id]))[0];
      if (!a) throw new DomainError("NOT_FOUND");
      await requireDocument(ctx, a.document_id, "read");
      const t = (await ctx.q<TargetRow>("SELECT assignment_id, member_id, state, added_at, removed_reason FROM reading_targets WHERE assignment_id = $1 AND member_id = $2", [a.id, ctx.member.id]))[0];
      if (!t || t.state === "removed") throw new DomainError("SCOPE_DENIED", "Bạn không thuộc đợt giao đọc này");
      if (a.state !== "active") {
        const next = (await ctx.q<{ id: string; code: string }>("SELECT id, code FROM reading_assignments WHERE supersedes_assignment_id = $1", [a.id]))[0];
        throw new DomainError("CONFLICT", `Đợt ${a.code} không còn hiệu lực${next ? `; đã có đợt ${next.code} cho bản mới, mở đợt đó để xác nhận` : ""}`, { context: { state: a.state, next_assignment_id: next?.id ?? null } });
      }
      if (body.document_version_id !== a.version_id) throw new DomainError("VERSION_CONFLICT", "Bạn đang xem phiên bản khác phiên bản được giao; tải lại đúng bản rồi xác nhận", { context: { assigned_version_id: a.version_id } });
      if (await isRevoked(asQ(ctx), a.document_id, a.version_id)) throw new DomainError("REVOKED", "Phiên bản đã bị thu hồi; không xác nhận đọc");
      const existing = (await ctx.q<{ id: string; acknowledged_at: Date }>("SELECT id, acknowledged_at FROM acknowledgements WHERE assignment_id = $1 AND member_id = $2 AND version_id = $3", [a.id, ctx.member.id, a.version_id]))[0];
      if (existing) return { status: 200, body: { data: { acknowledgement_id: existing.id, acknowledged_at: iso(existing.acknowledged_at), already: true, assessment_passed: null, note: "Đã xác nhận trước đó; xác nhận không phải kết quả bài kiểm tra" }, meta: ctx.meta() } };
      const at = ctx.nowIso();
      const ackId = await ctx.tx(async (q) => {
        const k = newId("ack");
        const ins = await q.query<{ id: string }>("INSERT INTO acknowledgements (id, tenant_id, assignment_id, member_id, version_id, nonce, channel, acknowledged_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (assignment_id, member_id, version_id) DO NOTHING RETURNING id", [k, ctx.tenant.id, a.id, ctx.member.id, a.version_id, body.nonce, body.channel ?? "web", at]);
        if (!ins.rows.length) return null;
        if (t.state === "assigned") {
          assertTransition("reading", t.state, "acknowledged");
          await q.query("UPDATE reading_targets SET state = 'acknowledged' WHERE assignment_id = $1 AND member_id = $2 AND state = 'assigned'", [a.id, ctx.member.id]);
        }
        await q.query("INSERT INTO reading_events (id, tenant_id, assignment_id, member_id, event, version_id, note, occurred_at) VALUES ($1,$2,$3,$4,'acknowledged',$5,$6,$7)", [newId("rev"), ctx.tenant.id, a.id, ctx.member.id, a.version_id, body.channel === "mobile" ? "Xác nhận trên điện thoại" : null, at]);
        await ctx.audit(q, { action: "reading.acknowledged", object_type: "reading_assignment", object_id: a.id, summary: `${ctx.member.display_name} xác nhận đã đọc ${a.code} (đúng phiên bản được giao)`, after: { version_id: a.version_id, channel: body.channel ?? "web" } });
        await ctx.outbox(q, { aggregate_type: "reading_assignment", aggregate_id: a.id, type: "ReadingAcknowledged", payload: { assignment_id: a.id, member_id: ctx.member.id, version_id: a.version_id } });
        return k;
      });
      if (!ackId) {
        const ex = (await ctx.q<{ id: string; acknowledged_at: Date }>("SELECT id, acknowledged_at FROM acknowledgements WHERE assignment_id = $1 AND member_id = $2 AND version_id = $3", [a.id, ctx.member.id, a.version_id]))[0];
        return { status: 200, body: { data: { acknowledgement_id: ex?.id ?? null, acknowledged_at: iso(ex?.acknowledged_at), already: true, assessment_passed: null }, meta: ctx.meta() } };
      }
      ctx.emit({ to: [ctx.member.id, a.created_by].filter((x) => !x.startsWith("system")), type: "reading.updated", data: { id: a.id } });
      ctx.emit({ to: [ctx.member.id], type: "badge.changed", data: {} });
      return { status: 201, body: { data: { acknowledgement_id: ackId, acknowledged_at: at, already: false, assessment_passed: null, note: "Đã xác nhận đọc đúng phiên bản. Xác nhận KHÔNG thay bài kiểm tra và không phải chứng nhận đào tạo." }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Nộp bài kiểm tra: kết quả RIÊNG (assessment_results), không tạo xác nhận đã đọc, không phải chứng nhận LMS. */
  app.post("/api/v1/assessments/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /assessments/:id/submit", async () => {
      const ctx = req.ctx;
      ctx.require("reading.read");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ assignment_id: z.string().max(80), answers: z.array(z.number().int().min(0).max(20)).max(50) }).parse(req.body ?? {});
      const as = (await ctx.q<{ id: string; code: string; version_id: string; questions: { id: string; answer: number }[]; answer_key_version: number; pass_score: number; max_attempts: number; state: string }>("SELECT id, code, version_id, questions, answer_key_version, pass_score, max_attempts, state FROM assessments WHERE id = $1 OR code = $1", [id]))[0];
      if (!as) throw new DomainError("NOT_FOUND");
      const a = (await ctx.q<AssignmentRow>(`SELECT ${A_COLS} FROM reading_assignments WHERE id = $1 OR code = $1`, [body.assignment_id]))[0];
      if (!a || a.assessment_id !== as.id) throw new DomainError("NOT_FOUND");
      await requireDocument(ctx, a.document_id, "read");
      const t = (await ctx.q<TargetRow>("SELECT assignment_id, member_id, state FROM reading_targets WHERE assignment_id = $1 AND member_id = $2", [a.id, ctx.member.id]))[0];
      if (!t || t.state === "removed") throw new DomainError("SCOPE_DENIED", "Bạn không thuộc đợt giao đọc này");
      if (a.state !== "active") throw new DomainError("CONFLICT", "Đợt không còn hiệu lực");
      if (as.state !== "approved") throw new DomainError("CONFLICT", "Bài kiểm tra chưa được người có thẩm quyền duyệt");
      if (as.version_id !== a.version_id) throw new DomainError("CONFLICT", "Bài kiểm tra thuộc phiên bản khác phiên bản được giao");
      const prev = await ctx.q<{ attempt: number; passed: boolean }>("SELECT attempt, passed FROM assessment_results WHERE assignment_id = $1 AND member_id = $2 ORDER BY attempt", [a.id, ctx.member.id]);
      if (prev.some((p) => p.passed)) throw new DomainError("CONFLICT", "Bạn đã đạt bài kiểm tra này");
      if (prev.length >= as.max_attempts) throw new DomainError("CONFLICT", `Đã hết số lần làm theo cấu hình (${as.max_attempts} lần)`);
      if (body.answers.length !== as.questions.length) throw new DomainError("VALIDATION_FAILED", `Cần trả lời đủ ${as.questions.length} câu`, { fieldErrors: { answers: "Chưa đủ câu" } });
      const correct = as.questions.filter((q, i) => body.answers[i] === q.answer).length;
      const score = Math.round((correct * 100) / Math.max(1, as.questions.length));
      const passed = score >= as.pass_score;
      const attempt = prev.length + 1;
      const at = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO assessment_results (id, tenant_id, assessment_id, assignment_id, member_id, version_id, attempt, score, passed, answer_key_version, source, submitted_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'app06_quiz',$11)", [newId("asr"), ctx.tenant.id, as.id, a.id, ctx.member.id, a.version_id, attempt, score, passed, as.answer_key_version, at]);
        await q.query("INSERT INTO reading_events (id, tenant_id, assignment_id, member_id, event, version_id, note, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [newId("rev"), ctx.tenant.id, a.id, ctx.member.id, passed ? "assessment_passed" : "assessment_failed", a.version_id, `${as.code} lần ${attempt}: ${score}/100`, at]);
        await ctx.audit(q, { action: passed ? "assessment.passed" : "assessment.failed", object_type: "reading_assignment", object_id: a.id, summary: `${ctx.member.display_name} làm ${as.code} lần ${attempt}: ${score}/100 (${passed ? "đạt" : "chưa đạt"})` });
        await ctx.outbox(q, { aggregate_type: "reading_assignment", aggregate_id: a.id, type: "AssessmentSubmitted", payload: { assignment_id: a.id, assessment_id: as.id, member_id: ctx.member.id, attempt, passed } });
      });
      ctx.emit({ to: [ctx.member.id], type: "reading.updated", data: { id: a.id } });
      return { status: 201, body: { data: { attempt, score, passed, pass_score: as.pass_score, max_attempts: as.max_attempts, remaining: Math.max(0, as.max_attempts - attempt), note: "Kết quả bài kiểm tra trong ứng dụng; không thay xác nhận đã đọc và không phải chứng nhận LMS." }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Tạo đợt đọc gắn đúng phiên bản hiện hành; người không đọc được tài liệu bị báo, KHÔNG tự cấp quyền. */
  app.post("/api/v1/reading-assignments", async (req, reply) =>
    withIdempotency(req, reply, "POST /reading-assignments", async () => {
      const ctx = req.ctx;
      ctx.require("reading.assign");
      const body = z.strictObject({ document_id: z.string().max(80), version_id: z.string().max(80).optional(), member_ids: z.array(z.string().max(80)).max(200).optional(), org_ids: z.array(z.string().max(80)).max(20).optional(), due_at: z.string().datetime({ offset: true }).optional(), mandatory: z.boolean().optional(), requires_assessment: z.boolean().optional(), reason: z.string().trim().min(5).max(500) }).parse(req.body ?? {});
      const doc = await requireDocument(ctx, body.document_id, "read");
      const versionId = body.version_id ?? doc.current_version_id;
      const v = versionId ? (await ctx.q<{ id: string; label: string; content_state: string }>("SELECT id, label, content_state FROM document_versions WHERE id = $1 AND document_id = $2", [versionId, doc.id]))[0] : undefined;
      if (!v || v.content_state !== "current") throw new DomainError("CONFLICT", "Chỉ giao đọc phiên bản đang hiện hành", { fieldErrors: { version_id: "Không phải bản hiện hành" } });
      if (body.due_at && Date.parse(body.due_at) <= ctx.now().getTime()) throw new DomainError("VALIDATION_FAILED", "Hạn phải ở tương lai", { fieldErrors: { due_at: "Đã qua" } });
      const orgMembers = body.org_ids?.length ? (await ctx.q<{ id: string }>("SELECT id FROM members WHERE status = 'active' AND org_unit_id = ANY($1)", [body.org_ids])).map((r) => r.id) : [];
      const wanted = [...new Set([...(body.member_ids ?? []), ...orgMembers])];
      if (!wanted.length) throw new DomainError("VALIDATION_FAILED", "Chọn ít nhất một người hoặc đơn vị", { fieldErrors: { member_ids: "Bắt buộc" } });
      const eligible: string[] = [];
      const skipped: { member_id: string; reason: string }[] = [];
      for (const mid of wanted) {
        const p = await memberPrincipal(ctx, mid).catch(() => null);
        if (!p || !p.roles.length) skipped.push({ member_id: mid, reason: "Thành viên không còn hoạt động" });
        else if (!(await canDocument(ctx, doc, "read", [p]))) skipped.push({ member_id: mid, reason: "Không có quyền đọc tài liệu; cần cấp quyền qua quản trị (hệ thống không tự cấp)" });
        else eligible.push(mid);
      }
      if (!eligible.length) throw new DomainError("VALIDATION_FAILED", "Không ai trong đối tượng đọc được tài liệu; cấp quyền trước khi giao đọc", { context: { skipped } });
      let assessmentId: string | null = null;
      if (body.requires_assessment) {
        assessmentId = (await ctx.q<{ id: string }>("SELECT id FROM assessments WHERE version_id = $1 AND state = 'approved' ORDER BY created_at DESC LIMIT 1", [v.id]))[0]?.id ?? null;
        if (!assessmentId) throw new DomainError("VALIDATION_FAILED", "Chưa có bài kiểm tra được duyệt cho phiên bản này", { fieldErrors: { requires_assessment: "Chưa có bài kiểm tra" } });
      }
      const at = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const code = await nextCode(q, ctx.tenant.id, "LR");
        const aid = newId("lr");
        await q.query(
          `INSERT INTO reading_assignments (id, tenant_id, code, document_id, version_id, title, audience, mandatory, due_at, requires_assessment, assessment_id, reason, lms_sync_state, state, is_demo, created_by, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'not_connected','active',$13,$14,$15)`,
          [aid, ctx.tenant.id, code, doc.id, v.id, `Đợt ${code} · ${doc.title} ${v.label}`, JSON.stringify({ member_ids: body.member_ids ?? [], org_ids: body.org_ids ?? [] }), body.mandatory ?? true, body.due_at ?? null, Boolean(assessmentId), assessmentId, body.reason, ctx.isDemoTenant, ctx.member.id, at]
        );
        for (const m of eligible) {
          await q.query("INSERT INTO reading_targets (tenant_id, assignment_id, member_id, state, added_at) VALUES ($1,$2,$3,'assigned',$4)", [ctx.tenant.id, aid, m, at]);
          await q.query("INSERT INTO reading_events (id, tenant_id, assignment_id, member_id, event, version_id, occurred_at) VALUES ($1,$2,$3,$4,'assigned',$5,$6)", [newId("rev"), ctx.tenant.id, aid, m, v.id, at]);
        }
        await ctx.audit(q, { action: "reading.assigned", object_type: "reading_assignment", object_id: aid, summary: `${code}: giao đọc ${doc.code} ${v.label} cho ${eligible.length} người${skipped.length ? `; ${skipped.length} người không đọc được tài liệu nên không giao` : ""}`, reason: body.reason, after: { version_id: v.id, skipped } });
        await ctx.outbox(q, { aggregate_type: "reading_assignment", aggregate_id: aid, type: "ReadingAssigned", payload: { assignment_id: aid, document_id: doc.id, version_id: v.id, member_count: eligible.length } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: eligible, category: "reading", kind: "reading.assigned", title: `${code}: đọc và xác nhận ${doc.code} ${v.label}`, link: `/m/read/${aid}`, object_type: "reading_assignment", object_id: aid, actor_member_id: ctx.member.id, at });
        return { id: aid, code };
      });
      ctx.emit({ to: [...eligible, ctx.member.id], type: "reading.updated", data: { id: out.id } });
      return { status: 201, body: { data: { ...out, version_id: v.id, targets: eligible.length, skipped, lms: "Chưa kết nối: không tạo giao học ở LMS" }, meta: ctx.meta({ warnings: skipped.length ? [`${skipped.length} người không đọc được tài liệu nên không được giao (không tự cấp quyền)`] : [] }) } };
    }, { required: true })
  );
}
