/**
 * G3 · Sổ mâu thuẫn nguồn (đặc tả mục 6: "so phạm vi, thẩm quyền và hiệu lực; nếu không có quy tắc rõ, giữ Conflict và chuyển owner;
 * không mặc định tài liệu mới nhất đúng hơn"). AC22 phía DNA.
 * - GET /conflicts, GET /conflicts/:id: chỉ hiện mâu thuẫn có ít nhất một nguồn người xem được thấy; nguồn ngoài quyền bị che tên.
 * - POST /conflicts: ghi nhận mâu thuẫn giữa các tuyên bố DNA và/hoặc đoạn tài liệu hiện hành; trùng bộ nguồn đang mở → giữ bản cũ.
 * - POST /conflicts/:id/resolve: chỉ chủ sở hữu mâu thuẫn hoặc người có dna.manage; căn cứ BẮT BUỘC là phạm vi/thẩm quyền/hiệu lực/
 *   quyết định chủ sở hữu (không có lựa chọn "mới hơn", ràng buộc cả ở DB); ghi lý do + audit + outbox cùng transaction.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Queryable } from "@taki/db";
import { DomainError, zExpectedVersion, zId } from "@taki/contracts";
import { assertTransition, fold, newId } from "@taki/domain";
import type { ServerDeps } from "../../server";
import { sendOk, iso } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, lite, membersLite, type MemberLite } from "../../lib/common";
import { nextCode } from "../../lib/serving";
import { notify } from "../../lib/notify";
import { BASIS_LABEL, CONFLICT_STATUS, MASKED_SOURCE, canSeeStatement, docAccess, loadRefs, loadStatement, loadStatements, resolveAnchor, statusOf, type StatementRow } from "../../lib/g3-dna";
import type { Ctx } from "../../context";
import type { Tone } from "@taki/contracts";

export interface ConflictSource { statement_id?: string; statement_code?: string; document_id?: string | null; version_id?: string | null; anchor_id?: string | null; label?: string | null }

export interface ConflictRow {
  id: string;
  code: string;
  topic: string;
  keywords: string[];
  scope_label: string;
  sources: ConflictSource[];
  status: string;
  owner_member_id: string | null;
  resolution: string | null;
  resolution_basis: string | null;
  kept_refs: unknown;
  resolved_by: string | null;
  resolved_at: Date | string | null;
  created_by: string;
  created_at: Date | string;
  version: number;
}

const CONFLICT_COLUMNS = "id, code, topic, keywords, scope_label, sources, status, owner_member_id, resolution, resolution_basis, kept_refs, resolved_by, resolved_at, created_by, created_at, version";

export interface ConflictSourceView { kind: "statement" | "document"; visible: boolean; statement_id: string | null; statement_code: string | null; claim: string | null; status: { key: string; label: string; tone: Tone } | null; document_id: string | null; anchor_id: string | null; label: string }

export interface ConflictView {
  id: string;
  code: string;
  topic: string;
  scope_label: string;
  status: { key: string; label: string; tone: Tone };
  owner: MemberLite | null;
  sources: ConflictSourceView[];
  statements: { id: string; code: string; claim: string; status: { key: string; label: string; tone: Tone }; scope_label: string }[];
  resolution: string | null;
  resolution_basis: { key: string; label: string } | null;
  resolved_by: MemberLite | null;
  resolved_at: string | null;
  created_by: MemberLite | null;
  created_at: string | null;
  version: number;
  can_resolve: { allowed: boolean; reason: string | null };
  rule: string;
}

/** Tuyên bố gắn với mâu thuẫn: theo statement_id trong nguồn hoặc cùng neo nguồn (anchor) với một nguồn tài liệu. */
export function linkedStatements(cf: Pick<ConflictRow, "sources">, statements: StatementRow[]): StatementRow[] {
  const ids = new Set(cf.sources.map((s) => s.statement_id).filter(Boolean) as string[]);
  const anchors = new Set(cf.sources.filter((s) => !s.statement_id).map((s) => s.anchor_id).filter(Boolean) as string[]);
  return statements.filter((s) => ids.has(s.id) || (s.source_anchor_id && anchors.has(s.source_anchor_id)));
}

function sourceKey(s: ConflictSource): string {
  return s.statement_id ? `st:${s.statement_id}` : `anc:${s.anchor_id ?? s.document_id ?? ""}`;
}

export async function loadConflicts(ctx: Ctx, where = "TRUE", params: unknown[] = []): Promise<ConflictRow[]> {
  return ctx.q<ConflictRow & Record<string, unknown>>(`SELECT ${CONFLICT_COLUMNS} FROM knowledge_conflicts WHERE ${where} ORDER BY created_at DESC, code DESC`, params);
}

/** View đã lọc quyền: mâu thuẫn không có nguồn nào người xem thấy được bị bỏ (không lộ chủ đề, số lượng). */
export async function conflictViews(ctx: Ctx, rows: ConflictRow[]): Promise<ConflictView[]> {
  if (!rows.length) return [];
  const access = await docAccess(ctx);
  const all = await loadStatements(ctx);
  const stMap = new Map(all.map((s) => [s.id, s]));
  const mem = await membersLite(ctx, rows.flatMap((r) => [r.owner_member_id, r.resolved_by, r.created_by]));
  const out: ConflictView[] = [];
  for (const r of rows) {
    const sources: ConflictSourceView[] = (r.sources ?? []).map((src) => {
      if (src.statement_id) {
        const st = stMap.get(src.statement_id);
        const vis = Boolean(st && canSeeStatement(ctx, st));
        const docOk = !src.document_id || access.readable.has(src.document_id);
        return { kind: "statement", visible: vis, statement_id: vis ? src.statement_id : null, statement_code: vis ? st!.code : null, claim: vis ? st!.claim : null, status: vis ? statusOf(st!.status) : null, document_id: vis && docOk ? src.document_id ?? null : null, anchor_id: vis && docOk ? src.anchor_id ?? null : null, label: vis ? (docOk ? `${st!.code}${src.label ? ` · ${src.label}` : ""}` : `${st!.code} · ${MASKED_SOURCE}`) : MASKED_SOURCE };
      }
      const ok = Boolean(src.document_id && access.readable.has(src.document_id));
      return { kind: "document", visible: ok, statement_id: null, statement_code: null, claim: null, status: null, document_id: ok ? src.document_id ?? null : null, anchor_id: ok ? src.anchor_id ?? null : null, label: ok ? src.label ?? access.readable.get(src.document_id!)!.code : MASKED_SOURCE };
    });
    if (!sources.some((s) => s.visible)) continue;
    const linked = linkedStatements(r, all).filter((s) => canSeeStatement(ctx, s));
    const owner = r.owner_member_id === ctx.member.id;
    const canResolve = r.status !== "open" ? { allowed: false, reason: "Mâu thuẫn đã được xử lý" } : ctx.has("dna.manage") || owner ? { allowed: true, reason: null } : { allowed: false, reason: "Chỉ chủ sở hữu mâu thuẫn hoặc người quản lý DNA quyết định" };
    out.push({
      id: r.id,
      code: r.code,
      topic: r.topic,
      scope_label: r.scope_label,
      status: { key: r.status, ...(CONFLICT_STATUS[r.status] ?? { label: r.status, tone: "neutral" as Tone }) },
      owner: lite(mem, r.owner_member_id),
      sources,
      statements: linked.map((s) => ({ id: s.id, code: s.code, claim: s.claim, status: statusOf(s.status), scope_label: s.scope_label })),
      resolution: r.resolution,
      resolution_basis: r.resolution_basis ? { key: r.resolution_basis, label: BASIS_LABEL[r.resolution_basis] ?? r.resolution_basis } : null,
      resolved_by: lite(mem, r.resolved_by),
      resolved_at: r.resolved_at ? iso(r.resolved_at) : null,
      created_by: lite(mem, r.created_by),
      created_at: r.created_at ? iso(r.created_at) : null,
      version: Number(r.version),
      can_resolve: canResolve,
      rule: "So phạm vi, thẩm quyền và hiệu lực; không chọn nguồn chỉ vì mới hơn"
    });
  }
  return out;
}

/**
 * Mở mâu thuẫn mới hoặc GIỮ mâu thuẫn đang mở có cùng nguồn (gộp nguồn mới vào). Gọi TRONG transaction (chỉ dùng q).
 * Tuyên bố liên quan chuyển "Mâu thuẫn" (không tuyên bố nào thắng chỉ vì mới hơn), giao việc cho chủ sở hữu, audit + outbox.
 */
export async function openOrJoinConflict(q: Queryable, ctx: Ctx, args: { topic: string; scope_label: string; keywords: string[]; owner_member_id: string; sources: ConflictSource[]; statements: StatementRow[]; reason: string }): Promise<{ id: string; code: string; created: boolean }> {
  const open = (await q.query<ConflictRow>(`SELECT ${CONFLICT_COLUMNS} FROM knowledge_conflicts WHERE status = 'open' ORDER BY created_at`)).rows;
  const keys = new Set(args.sources.map(sourceKey));
  const existing = open.find((c) => (c.sources ?? []).some((s) => keys.has(sourceKey(s))));
  let id: string;
  let code: string;
  let created = false;
  let version = 1;
  if (existing) {
    const have = new Set((existing.sources ?? []).map(sourceKey));
    const merged = [...(existing.sources ?? []), ...args.sources.filter((s) => !have.has(sourceKey(s)))];
    const r = await q.query<{ version: number }>("UPDATE knowledge_conflicts SET sources = $2, version = version + 1 WHERE id = $1 RETURNING version", [existing.id, JSON.stringify(merged)]);
    id = existing.id;
    code = existing.code;
    version = Number(r.rows[0]?.version ?? existing.version);
  } else {
    id = newId("cf");
    code = await nextCode(q, ctx.tenant.id, "CF");
    created = true;
    await q.query("INSERT INTO knowledge_conflicts (id, tenant_id, code, topic, keywords, scope_label, sources, status, owner_member_id, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,'open',$8,$9,$10,1)", [id, ctx.tenant.id, code, args.topic, args.keywords, args.scope_label, JSON.stringify(args.sources), args.owner_member_id, ctx.member.id, ctx.nowIso()]);
  }
  for (const s of args.statements) {
    if (s.status === "conflict") continue;
    assertTransition("dna", s.status, "conflict");
    await q.query("UPDATE dna_statements SET status = 'conflict', updated_at = $2, version = version + 1 WHERE id = $1", [s.id, ctx.nowIso()]);
    await ctx.audit(q, { action: "dna.statement_conflict", object_type: "dna_statement", object_id: s.id, summary: `${s.code} chuyển Mâu thuẫn (${code}); không tự chọn bản mới hơn`, reason: args.reason, before: { status: s.status }, after: { status: "conflict", conflict: code } });
    await ctx.outbox(q, { aggregate_type: "dna_statement", aggregate_id: s.id, aggregate_version: Number(s.version) + 1, type: "DnaStatementConflicted", payload: { id: s.id, version: Number(s.version) + 1, conflict_id: id } });
  }
  await q.query("INSERT INTO review_tasks (id, tenant_id, kind, object_id, title, assignee_member_id, status, due_at, dedupe_key, created_at) VALUES ($1,$2,'conflict',$3,$4,$5,'open',NULL,$6,$7) ON CONFLICT (tenant_id, dedupe_key) DO NOTHING", [newId("rvt"), ctx.tenant.id, id, `Xử lý mâu thuẫn ${code}: ${args.topic}`.slice(0, 200), args.owner_member_id, `conflict:${id}`, ctx.nowIso()]);
  await notify(q, { tenant_id: ctx.tenant.id, member_ids: [args.owner_member_id], category: "review", kind: "dna.conflict", title: `Mâu thuẫn ${code} chờ bạn quyết định`, link: `/dna?conflict=${id}`, object_type: "knowledge_conflict", object_id: id, actor_member_id: ctx.member.id, at: ctx.nowIso(), dedupe_key: `conflict:${id}:${version}` });
  await ctx.audit(q, { action: created ? "conflict.opened" : "conflict.extended", object_type: "knowledge_conflict", object_id: id, summary: `${code} ${created ? "mở" : "giữ, bổ sung nguồn"} · ${args.topic}`, reason: args.reason, after: { sources: args.sources.length, owner: args.owner_member_id } });
  await ctx.outbox(q, { aggregate_type: "knowledge_conflict", aggregate_id: id, aggregate_version: version, type: created ? "KnowledgeConflictOpened" : "KnowledgeConflictUpdated", payload: { id, version } });
  return { id, code, created };
}

async function loadConflict(ctx: Ctx, idOrCode: string): Promise<{ row: ConflictRow; view: ConflictView }> {
  const row = (await loadConflicts(ctx, "id = $1 OR code = $1", [idOrCode]))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  const view = (await conflictViews(ctx, [row]))[0];
  if (!view) throw new DomainError("NOT_FOUND");
  return { row, view };
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/conflicts", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("dna.read", "doc.read");
    const { status } = z.object({ status: z.enum(["open", "resolved", "dismissed", "all"]).optional() }).parse(req.query ?? {});
    const rows = !status || status === "all" ? await loadConflicts(ctx) : await loadConflicts(ctx, "status = $1", [status]);
    const items = await conflictViews(ctx, rows);
    return sendOk(reply, { items, total: items.length, open: items.filter((c) => c.status.key === "open").length }, ctx.meta({ as_of: ctx.nowIso(), completeness: "complete" }));
  });

  app.get("/api/v1/conflicts/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("dna.read", "doc.read");
    const { view } = await loadConflict(ctx, (req.params as { id: string }).id);
    return sendOk(reply, view, ctx.meta({ as_of: ctx.nowIso(), version: view.version }));
  });

  app.post("/api/v1/conflicts", async (req, reply) =>
    withIdempotency(req, reply, "POST /conflicts", async () => {
      const ctx = req.ctx;
      ctx.requireAny("dna.contribute", "dna.manage", "dna.verify");
      const body = z.strictObject({
        topic: z.string().trim().min(5, "Chủ đề tối thiểu 5 ký tự").max(200),
        scope_label: z.string().trim().min(2).max(200),
        keywords: z.array(z.string().trim().min(2).max(60)).max(12).optional(),
        statement_ids: z.array(zId).max(10).optional(),
        anchor_ids: z.array(zId).max(10).optional(),
        owner_member_id: zId.optional(),
        note: z.string().trim().min(5).max(1000)
      }).parse(req.body ?? {});
      const statements: StatementRow[] = [];
      for (const sid of [...new Set(body.statement_ids ?? [])]) {
        const s = await loadStatement(ctx, sid);
        if (!["verified", "pending_verification", "conflict"].includes(s.status)) throw new DomainError("VALIDATION_FAILED", `Tuyên bố ${s.code} không ở trạng thái có thể mâu thuẫn`, { fieldErrors: { statement_ids: `${s.code}: ${statusOf(s.status).label}` } });
        statements.push(s);
      }
      const sources: ConflictSource[] = statements.map((s) => ({ statement_id: s.id, statement_code: s.code, document_id: s.source_document_id, version_id: s.source_version_id, anchor_id: s.source_anchor_id, label: s.source_label }));
      for (const aid of [...new Set(body.anchor_ids ?? [])]) {
        const a = await resolveAnchor(ctx, aid);
        sources.push({ document_id: a.document_id, version_id: a.version_id, anchor_id: a.anchor_id, label: a.label });
      }
      if (sources.length < 2) throw new DomainError("VALIDATION_FAILED", "Cần ít nhất hai nguồn (tuyên bố hoặc đoạn tài liệu) để ghi nhận mâu thuẫn", { fieldErrors: { statement_ids: "Chọn ít nhất hai nguồn" } });
      // Giữ mâu thuẫn đang mở có cùng bộ nguồn: không tạo bản trùng
      const keys = sources.map(sourceKey);
      const openRows = await loadConflicts(ctx, "status = 'open'");
      const dup = openRows.find((c) => keys.every((k) => (c.sources ?? []).some((s) => sourceKey(s) === k)));
      if (dup) {
        const view = (await conflictViews(ctx, [dup]))[0];
        return { status: 200, body: { data: { conflict: view, existing: true }, meta: ctx.meta({ warnings: [`Mâu thuẫn ${dup.code} đang mở với cùng nguồn; giữ nguyên, không tạo bản mới`] }) } };
      }
      let owner = body.owner_member_id ?? null;
      if (owner) {
        const m = (await ctx.q<{ id: string }>("SELECT id FROM members WHERE id = $1 AND status = 'active'", [owner]))[0];
        if (!m) throw new DomainError("VALIDATION_FAILED", "Chủ sở hữu không hợp lệ", { fieldErrors: { owner_member_id: "Không có thành viên đang hoạt động này" } });
      } else {
        const refs = await loadRefs(ctx);
        owner = (statements[0] && refs.pillars.get(statements[0].pillar)?.owner_member_id) || statements[0]?.owner_member_id || null;
        if (!owner && sources[0]?.document_id) owner = (await ctx.q<{ owner_member_id: string | null }>("SELECT owner_member_id FROM documents WHERE id = $1", [sources[0].document_id]))[0]?.owner_member_id ?? null;
        owner = owner ?? ctx.member.id;
      }
      const keywords = body.keywords?.length ? body.keywords.map((k) => fold(k)) : [fold(body.topic)];
      const res = await ctx.tx((q) => openOrJoinConflict(q, ctx, { topic: body.topic, scope_label: body.scope_label, keywords, owner_member_id: owner!, sources, statements, reason: body.note }));
      ctx.emit({ to: "tenant", type: "dna.updated", data: { id: res.id } });
      const { view } = await loadConflict(ctx, res.id);
      return { status: res.created ? 201 : 200, body: { data: { conflict: view, existing: !res.created }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/conflicts/:id/resolve", async (req, reply) =>
    withIdempotency(req, reply, "POST /conflicts/:id/resolve", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({
        outcome: z.enum(["keep", "dismiss"]),
        keep_statement_ids: z.array(zId).max(10).optional(),
        keep_anchor_ids: z.array(zId).max(10).optional(),
        basis: z.enum(["scope", "authority", "effective_period", "owner_decision"], { message: "Căn cứ phải là phạm vi, thẩm quyền, thời gian hiệu lực hoặc quyết định của chủ sở hữu (không chọn theo độ mới)" }),
        resolution: z.string().trim().min(10, "Ghi lý do giải quyết tối thiểu 10 ký tự").max(2000),
        expected_version: zExpectedVersion
      }).parse(req.body ?? {});
      const { row } = await loadConflict(ctx, (req.params as { id: string }).id);
      if (!(ctx.has("dna.manage") || row.owner_member_id === ctx.member.id)) throw new DomainError("SCOPE_DENIED", "Chỉ chủ sở hữu mâu thuẫn hoặc người quản lý DNA được giải quyết");
      if (row.status !== "open") throw new DomainError("ALREADY_DECIDED", "Mâu thuẫn đã được xử lý");
      assertVersion(row.version, body.expected_version, "Mâu thuẫn");
      const linked = linkedStatements(row, await loadStatements(ctx));
      const keep = new Set(body.keep_statement_ids ?? []);
      const keepAnchors = new Set(body.keep_anchor_ids ?? []);
      if (body.outcome === "keep") {
        for (const k of keep) if (!linked.some((s) => s.id === k)) throw new DomainError("VALIDATION_FAILED", "Tuyên bố được giữ không thuộc mâu thuẫn này", { fieldErrors: { keep_statement_ids: k } });
        const anchors = new Set(row.sources.map((s) => s.anchor_id).filter(Boolean) as string[]);
        for (const a of keepAnchors) if (!anchors.has(a)) throw new DomainError("VALIDATION_FAILED", "Nguồn được giữ không thuộc mâu thuẫn này", { fieldErrors: { keep_anchor_ids: a } });
        if (!keep.size && !keepAnchors.size) throw new DomainError("VALIDATION_FAILED", "Chọn nguồn hoặc tuyên bố được giữ", { fieldErrors: { keep_statement_ids: "Bắt buộc khi giữ một bên" } });
        if (linked.length && !keep.size) throw new DomainError("VALIDATION_FAILED", "Mâu thuẫn có tuyên bố DNA: chọn tuyên bố được giữ", { fieldErrors: { keep_statement_ids: "Bắt buộc" } });
      }
      // Trạng thái đích của từng tuyên bố; xác nhận lại (verified) cần dna.verify + xác thực lại, nếu không về Chờ xác minh
      const canVerify = ctx.has("dna.verify");
      const plan = linked.filter((s) => s.status === "conflict").map((s) => {
        const sourced = Boolean(s.source_version_id || s.evidence);
        let target: string;
        if (body.outcome === "keep") target = keep.has(s.id) ? (sourced && canVerify ? "verified" : "pending_verification") : "rejected";
        else target = sourced && canVerify && s.verified_by ? "verified" : "pending_verification";
        assertTransition("dna", s.status, target);
        return { s, target };
      });
      if (plan.some((p) => p.target === "verified")) ctx.requireStepUp();
      const now = ctx.nowIso();
      const status = body.outcome === "keep" ? "resolved" : "dismissed";
      const kept = { statement_ids: [...keep], anchor_ids: [...keepAnchors] };
      const participants = new Set<string>();
      await ctx.tx(async (q) => {
        const u = await q.query<{ version: number }>("UPDATE knowledge_conflicts SET status = $3, resolution = $4, resolution_basis = $5, kept_refs = $6, resolved_by = $7, resolved_at = $8, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'open' RETURNING version", [row.id, body.expected_version, status, body.resolution, body.basis, JSON.stringify(kept), ctx.member.id, now]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Mâu thuẫn vừa được người khác cập nhật", { currentVersion: Number(row.version) + 1 });
        for (const { s, target } of plan) {
          if (target === "verified") await q.query("UPDATE dna_statements SET status = 'verified', verified_by = $2, verified_at = $3, review_due_at = COALESCE(review_due_at, ($3::timestamptz + interval '180 days')::date), updated_at = $3, version = version + 1 WHERE id = $1", [s.id, ctx.member.id, now]);
          else await q.query("UPDATE dna_statements SET status = $2, updated_at = $3, version = version + 1 WHERE id = $1", [s.id, target, now]);
          await q.query("UPDATE dna_answers SET status = $2, updated_at = $3, version = version + 1 WHERE statement_id = $1 AND status <> $2", [s.id, target, now]);
          await ctx.audit(q, { action: "dna.statement_conflict_resolved", object_type: "dna_statement", object_id: s.id, summary: `${s.code}: ${statusOf(target).label} sau khi giải quyết ${row.code}`, reason: body.resolution, before: { status: s.status }, after: { status: target, basis: body.basis } });
          await ctx.outbox(q, { aggregate_type: "dna_statement", aggregate_id: s.id, aggregate_version: Number(s.version) + 1, type: target === "verified" ? "DnaStatementVerified" : target === "rejected" ? "DnaStatementRejected" : "DnaStatementReopened", payload: { id: s.id, version: Number(s.version) + 1, conflict_id: row.id } });
          for (const m of [s.owner_member_id, s.created_by]) if (m) participants.add(m);
        }
        await q.query("UPDATE review_tasks SET status = 'done', done_at = $2 WHERE kind = 'conflict' AND object_id = $1 AND status = 'open'", [row.id, now]);
        await ctx.audit(q, { action: "conflict.resolved", object_type: "knowledge_conflict", object_id: row.id, summary: `${row.code} ${CONFLICT_STATUS[status].label} · căn cứ: ${BASIS_LABEL[body.basis]}`, reason: body.resolution, before: { status: "open" }, after: { status, basis: body.basis, kept } });
        await ctx.outbox(q, { aggregate_type: "knowledge_conflict", aggregate_id: row.id, aggregate_version: Number(u.rows[0].version), type: "KnowledgeConflictResolved", payload: { id: row.id, version: Number(u.rows[0].version), basis: body.basis } });
        if (row.created_by) participants.add(row.created_by);
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [...participants], category: "review", kind: "dna.conflict_resolved", title: `Mâu thuẫn ${row.code} đã được xử lý`, link: `/dna?conflict=${row.id}`, object_type: "knowledge_conflict", object_id: row.id, actor_member_id: ctx.member.id, at: now, dedupe_key: `conflict_resolved:${row.id}` });
      });
      ctx.emit({ to: "tenant", type: "dna.updated", data: { id: row.id } });
      const { view } = await loadConflict(ctx, row.id);
      return { status: 200, body: { data: { conflict: view, statements: plan.map((p) => ({ id: p.s.id, code: p.s.code, status: statusOf(p.target) })) }, meta: ctx.meta({ version: view.version }) } };
    }, { required: true })
  );
}
