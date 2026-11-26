/**
 * S14 Brief nội dung chuyên sâu (/briefs, /briefs/:id). Mỗi lần lưu tạo brief_revisions bất biến; sửa với
 * expected_version. Brief thiếu giá trị riêng hoặc nguồn không được gửi duyệt/duyệt (T045). Người viết brief
 * không tự duyệt. Duyệt lưu approved_hash của revision hiện tại; sửa sau duyệt đưa brief về nháp.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, INTENTS } from "@taki/contracts";
import { bodyHash, newId, wordCount, type ContentBody } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import { projectMembers, requireAny, rows, SLUG_RE, userNames } from "./g3-shared";

const zEvidence = z.strictObject({ snapshot_id: z.string().min(1).max(80), locator: z.string().max(200).optional(), source_version: z.string().max(40).optional() });
const zOutline = z.strictObject({ heading: z.string().trim().min(2).max(200), reason: z.string().trim().max(400), source_ids: z.array(z.string().min(1).max(80)).max(10).optional() });

const zFields = {
  title: z.string().trim().min(3).max(300),
  locale: z.string().min(2).max(16),
  audience: z.string().trim().max(1000),
  intent: z.enum(INTENTS),
  target_url: z.string().url().max(500).nullable(),
  unique_value: z.string().trim().max(2000),
  questions: z.array(z.string().trim().min(1).max(300)).max(30),
  outline: z.array(zOutline).max(40),
  cta: z.string().trim().max(300).nullable(),
  evidence_refs: z.array(zEvidence).max(30),
  internal_links: z.array(z.string().url().max(500)).max(30),
  acceptance: z.array(z.string().trim().min(1).max(300)).max(20),
  owner_user_id: z.string().min(1).max(80),
  expert_user_id: z.string().min(1).max(80).nullable(),
  primary_keyword_id: z.string().min(1).max(80).nullable(),
  cluster_id: z.string().min(1).max(80).nullable()
};
const SNAPSHOT_KEYS = Object.keys(zFields) as (keyof typeof zFields)[];

const zCreate = z.strictObject({
  site_id: z.string().min(1),
  title: zFields.title,
  intent: zFields.intent,
  locale: zFields.locale.optional(),
  audience: zFields.audience.optional(),
  target_url: zFields.target_url.optional(),
  unique_value: zFields.unique_value.optional(),
  questions: zFields.questions.optional(),
  outline: zFields.outline.optional(),
  cta: zFields.cta.optional(),
  evidence_refs: zFields.evidence_refs.optional(),
  internal_links: zFields.internal_links.optional(),
  acceptance: zFields.acceptance.optional(),
  owner_user_id: zFields.owner_user_id.optional(),
  expert_user_id: zFields.expert_user_id.optional(),
  primary_keyword_id: zFields.primary_keyword_id.optional(),
  cluster_id: zFields.cluster_id.optional()
});
const zRevision = z.strictObject({
  expected_version: z.number().int().min(1),
  rationale: z.string().trim().max(300).optional(),
  title: zFields.title.optional(),
  locale: zFields.locale.optional(),
  audience: zFields.audience.optional(),
  intent: zFields.intent.optional(),
  target_url: zFields.target_url.optional(),
  unique_value: zFields.unique_value.optional(),
  questions: zFields.questions.optional(),
  outline: zFields.outline.optional(),
  cta: zFields.cta.optional(),
  evidence_refs: zFields.evidence_refs.optional(),
  internal_links: zFields.internal_links.optional(),
  acceptance: zFields.acceptance.optional(),
  owner_user_id: zFields.owner_user_id.optional(),
  expert_user_id: zFields.expert_user_id.optional(),
  primary_keyword_id: zFields.primary_keyword_id.optional(),
  cluster_id: zFields.cluster_id.optional()
});

export interface BriefRow {
  id: string; project_id: string; site_id: string; title: string; locale: string; audience: string; intent: string; primary_keyword_id: string | null; cluster_id: string | null; target_url: string | null;
  unique_value: string; questions: string[]; outline: { heading: string; reason: string; source_ids?: string[] }[]; cta: string | null; evidence_refs: { snapshot_id: string; locator?: string; source_version?: string }[];
  internal_links: string[]; acceptance: string[]; owner_user_id: string | null; expert_user_id: string | null; status: string; approved_by: string | null; approved_at: unknown; approved_hash: string | null; revision: number; version: number; created_at: unknown; updated_at: unknown;
}

function snapshotOf(b: Record<string, unknown>) {
  return Object.fromEntries(SNAPSHOT_KEYS.map((k) => [k, b[k] ?? null]));
}

export async function loadBrief(q: Queryable, projectId: string, id: string, lock = false): Promise<BriefRow> {
  const b = (await rows<BriefRow>(q, `SELECT * FROM briefs WHERE id = $1 AND project_id = $2${lock ? " FOR UPDATE" : ""}`, [id, projectId]))[0];
  if (!b) throw new DomainError("NOT_FOUND");
  return b;
}

interface DocRef { id: string; title: string; rights: string; state: string; kind: string }

/** Kiểm tra brief đủ điều kiện duyệt. hard = chặn gửi duyệt/duyệt; soft = cảnh báo. */
export function briefReadiness(b: BriefRow, docs: DocRef[]) {
  const ev = b.evidence_refs ?? [];
  const badEv = ev.filter((e) => {
    const d = docs.find((x) => x.id === e.snapshot_id);
    return !d || ["revoked", "superseded"].includes(d.state);
  });
  const items = [
    { key: "audience", label: "Người đọc mục tiêu", ok: Boolean(b.audience?.trim()), hard: true, detail: b.audience?.trim() ? null : "Chưa mô tả người đọc" },
    { key: "intent", label: "Ý định tìm kiếm", ok: Boolean(b.intent), hard: true, detail: null },
    { key: "questions", label: "Câu hỏi cần giải đáp", ok: (b.questions ?? []).length > 0, hard: true, detail: (b.questions ?? []).length ? null : "Chưa có câu hỏi người đọc" },
    { key: "outline", label: "Outline có lý do", ok: (b.outline ?? []).length > 0 && b.outline.every((o) => o.reason?.trim()), hard: true, detail: !(b.outline ?? []).length ? "Chưa có outline" : b.outline.some((o) => !o.reason?.trim()) ? "Có mục outline chưa ghi lý do" : null },
    { key: "unique_value", label: "Giá trị riêng", ok: (b.unique_value ?? "").trim().length >= 20, hard: true, detail: (b.unique_value ?? "").trim().length >= 20 ? null : "Cần ghi giá trị riêng (ví dụ thực tế, dữ liệu riêng, góc nhìn chuyên gia); không chỉ chép H2 đối thủ" },
    { key: "evidence", label: "Nguồn dự kiến", ok: ev.length > 0 && badEv.length === 0, hard: true, detail: !ev.length ? "Chưa gắn nguồn" : badEv.length ? `Nguồn không tồn tại hoặc đã thu hồi: ${badEv.map((e) => e.snapshot_id).join(", ")}` : null },
    { key: "owner", label: "Người chịu trách nhiệm", ok: Boolean(b.owner_user_id), hard: true, detail: null },
    { key: "cta", label: "CTA", ok: Boolean(b.cta?.trim()), hard: true, detail: b.cta?.trim() ? null : "Chưa có CTA" },
    { key: "acceptance", label: "Tiêu chí hoàn thành", ok: (b.acceptance ?? []).length > 0, hard: true, detail: (b.acceptance ?? []).length ? null : "Chưa có tiêu chí hoàn thành" },
    { key: "target_url", label: "URL đích", ok: Boolean(b.target_url), hard: false, detail: b.target_url ? null : "Chưa có URL đích (sẽ tạo từ slug khi viết)" },
    { key: "internal_links", label: "Link nội bộ cần có", ok: (b.internal_links ?? []).length > 0, hard: false, detail: (b.internal_links ?? []).length ? null : "Chưa liệt kê link nội bộ" },
    { key: "expert", label: "Chuyên gia duyệt", ok: Boolean(b.expert_user_id), hard: false, detail: b.expert_user_id ? null : "Chưa chọn chuyên gia" }
  ];
  const missing = items.filter((i) => i.hard && !i.ok);
  return { ok: missing.length === 0, items, missing: missing.map((m) => m.label), warnings: items.filter((i) => !i.hard && !i.ok).map((i) => i.label) };
}

async function projectDocs(ctx: Ctx): Promise<DocRef[]> {
  return ctx.q<DocRef>("SELECT id, title, rights, state, kind FROM source_documents WHERE project_id = $1 ORDER BY title", [ctx.requireProject().id]);
}

function assertReady(b: BriefRow, docs: DocRef[], action: string) {
  const r = briefReadiness(b, docs);
  if (!r.ok) {
    throw new DomainError("HARD_BLOCKER", `Brief chưa đủ để ${action}: thiếu ${r.missing.join(", ")}`, { fieldErrors: Object.fromEntries(r.items.filter((i) => i.hard && !i.ok).map((i) => [i.key, i.detail ?? "Bắt buộc"])) });
  }
}

async function validateRefs(ctx: Ctx, input: Partial<Record<string, unknown>>) {
  const members = await projectMembers(ctx);
  for (const k of ["owner_user_id", "expert_user_id"] as const) {
    const v = input[k] as string | null | undefined;
    if (v && !members.some((m) => m.id === v)) throw new DomainError("VALIDATION_FAILED", "Người được chọn không thuộc dự án", { fieldErrors: { [k]: "Không thuộc dự án" } });
  }
  const p = ctx.requireProject();
  if (input.primary_keyword_id && !(await ctx.q("SELECT 1 FROM keywords WHERE id = $1 AND project_id = $2", [input.primary_keyword_id, p.id])).length) throw new DomainError("VALIDATION_FAILED", "Từ khoá không thuộc dự án", { fieldErrors: { primary_keyword_id: "Không tồn tại" } });
  if (input.cluster_id && !(await ctx.q("SELECT 1 FROM keyword_clusters WHERE id = $1 AND project_id = $2", [input.cluster_id, p.id])).length) throw new DomainError("VALIDATION_FAILED", "Cụm không thuộc dự án", { fieldErrors: { cluster_id: "Không tồn tại" } });
  const ev = (input.evidence_refs as { snapshot_id: string }[] | undefined) ?? [];
  const outlineSrc = ((input.outline as { source_ids?: string[] }[] | undefined) ?? []).flatMap((o) => o.source_ids ?? []);
  const ids = [...new Set([...ev.map((e) => e.snapshot_id), ...outlineSrc])];
  if (ids.length) {
    const found = await ctx.q<{ id: string }>("SELECT id FROM source_documents WHERE id = ANY($1) AND project_id = $2", [ids, p.id]);
    const missing = ids.filter((i) => !found.some((f) => f.id === i));
    if (missing.length) throw new DomainError("VALIDATION_FAILED", `Nguồn không tồn tại trong dự án: ${missing.join(", ")}`, { fieldErrors: { evidence_refs: "Nguồn không tồn tại" } });
  }
}

function briefOut(b: BriefRow) {
  return { ...b, approved_at: iso(b.approved_at), created_at: iso(b.created_at), updated_at: iso(b.updated_at) };
}

export async function registerBriefs(app: FastifyInstance) {
  app.get("/api/v1/briefs", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("brief.read");
    const p = ctx.requireProject();
    const qs = req.query as { status?: string; site_id?: string; q?: string };
    if (qs.site_id) await ctx.site(qs.site_id);
    const list = await ctx.q<BriefRow & { content_count: number }>("SELECT b.*, (SELECT count(*)::int FROM content_items c WHERE c.brief_id = b.id) AS content_count FROM briefs b WHERE b.project_id = $1 AND ($2::text IS NULL OR b.status = $2) AND ($3::text IS NULL OR b.site_id = $3) AND ($4::text IS NULL OR b.title ILIKE '%' || $4 || '%') ORDER BY b.updated_at DESC", [p.id, qs.status || null, qs.site_id || null, qs.q?.trim() || null]);
    const docs = await projectDocs(ctx);
    const names = await userNames(ctx, list.flatMap((b) => [b.owner_user_id, b.expert_user_id, b.approved_by]));
    const counts = await ctx.q<{ status: string; n: number }>("SELECT status, count(*)::int AS n FROM briefs WHERE project_id = $1 GROUP BY status", [p.id]);
    return sendOk(reply, {
      items: list.map((b) => {
        const r = briefReadiness(b, docs);
        return { id: b.id, site_id: b.site_id, title: b.title, locale: b.locale, intent: b.intent, status: b.status, revision: b.revision, version: b.version, target_url: b.target_url, owner_name: b.owner_user_id ? names.get(b.owner_user_id) : null, expert_name: b.expert_user_id ? names.get(b.expert_user_id) : null, approved_by_name: b.approved_by ? names.get(b.approved_by) : null, approved_at: iso(b.approved_at), updated_at: iso(b.updated_at), content_count: b.content_count, evidence_count: (b.evidence_refs ?? []).length, ready: r.ok, missing: r.missing };
      }),
      counts: Object.fromEntries(counts.map((c) => [c.status, c.n]))
    }, ctx.meta({ warnings: ["Brief chưa duyệt không được chuyển thành nội dung hay lịch xuất bản tự động"] }));
  });

  /** Điền sẵn form tạo brief từ chủ đề (S10 mở /briefs?topic_id=...). Chỉ đọc, không tạo gì. */
  app.get("/api/v1/briefs/prefill", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("brief.read");
    const p = ctx.requireProject();
    const topicId = (req.query as { topic_id?: string }).topic_id;
    if (!topicId) throw new DomainError("VALIDATION_FAILED", "Thiếu topic_id", { fieldErrors: { topic_id: "Bắt buộc" } });
    const t = (await ctx.q<{ id: string; name: string; intent: string | null; site_id: string; cluster_id: string | null; primary_url: string | null; reader_goal: string | null }>("SELECT id, name, intent, site_id, cluster_id, primary_url, reader_goal FROM topics WHERE id = $1 AND project_id = $2", [topicId, p.id]))[0];
    if (!t) throw new DomainError("NOT_FOUND");
    const intent = (INTENTS as readonly string[]).includes(t.intent ?? "") ? t.intent : null;
    return sendOk(reply, { topic_id: t.id, title: t.name, intent, site_id: t.site_id, cluster_id: t.cluster_id, target_url: t.primary_url, audience: t.reader_goal }, ctx.meta({ site_id: t.site_id }));
  });

  app.get("/api/v1/briefs/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("brief.read");
    const p = ctx.requireProject();
    const b = await ctx.tx((q) => loadBrief(q, p.id, (req.params as { id: string }).id));
    const docs = await projectDocs(ctx);
    const revisions = await ctx.q<{ id: string; revision: number; hash: string; author_id: string; created_at: unknown; snapshot: Record<string, unknown> }>("SELECT id, revision, hash, author_id, created_at, snapshot FROM brief_revisions WHERE brief_id = $1 ORDER BY revision DESC", [b.id]);
    const contents = await ctx.q("SELECT id, title, slug, state, current_revision_id FROM content_items WHERE brief_id = $1 ORDER BY created_at", [b.id]);
    const runs = await ctx.q<{ id: string; status: string; output: unknown; mission: string; created_at: unknown; finished_at: unknown; stop_reason: string | null; created_by: string }>("SELECT id, status, output, mission, created_at, finished_at, stop_reason, created_by FROM agent_runs WHERE project_id = $1 AND agent_code = 'A06' AND mission LIKE $2 ORDER BY created_at DESC LIMIT 5", [p.id, `Gợi ý brief ${b.id}:%`]);
    const kw = b.primary_keyword_id ? (await ctx.q<{ text: string; volume_point: number | null }>("SELECT text, volume_point FROM keywords WHERE id = $1", [b.primary_keyword_id]))[0] ?? null : null;
    const cl = b.cluster_id ? (await ctx.q<{ name: string }>("SELECT name FROM keyword_clusters WHERE id = $1", [b.cluster_id]))[0] ?? null : null;
    const members = await projectMembers(ctx);
    const names = await userNames(ctx, [b.owner_user_id, b.expert_user_id, b.approved_by, ...revisions.map((r) => r.author_id), ...runs.map((r) => r.created_by)]);
    const readiness = briefReadiness(b, docs);
    const latest = revisions[0] ?? null;
    const isAuthor = ctx.user.id === b.owner_user_id || ctx.user.id === latest?.author_id;
    const keywords = await ctx.q("SELECT id, text FROM keywords WHERE project_id = $1 AND site_id = $2 AND status = 'active' ORDER BY volume_point DESC NULLS LAST LIMIT 100", [p.id, b.site_id]);
    const clusters = await ctx.q("SELECT id, name FROM keyword_clusters WHERE project_id = $1 AND site_id = $2 AND status = 'active' ORDER BY name", [p.id, b.site_id]);
    return sendOk(reply, {
      brief: briefOut(b),
      approved_revision: revisions.find((r) => r.hash === b.approved_hash)?.revision ?? null,
      readiness,
      evidence: (b.evidence_refs ?? []).map((e) => ({ ...e, document: docs.find((d) => d.id === e.snapshot_id) ?? null })),
      sources: docs,
      revisions: revisions.map((r) => ({ id: r.id, revision: r.revision, hash: r.hash, author_id: r.author_id, author_name: names.get(r.author_id) ?? r.author_id, created_at: iso(r.created_at), is_approved: r.hash === b.approved_hash, snapshot: r.snapshot })),
      contents,
      ai_suggestions: runs.map((r) => ({ id: r.id, status: r.status, output: r.output, stop_reason: r.stop_reason, created_at: iso(r.created_at), finished_at: iso(r.finished_at), created_by_name: names.get(r.created_by) ?? r.created_by })),
      keyword: kw,
      cluster: cl,
      keywords,
      clusters,
      members,
      names: { owner: b.owner_user_id ? names.get(b.owner_user_id) : null, expert: b.expert_user_id ? names.get(b.expert_user_id) : null, approved_by: b.approved_by ? names.get(b.approved_by) : null },
      can: {
        edit: ctx.has("brief.manage") && b.status !== "archived",
        submit: ctx.has("brief.manage") && ["draft", "changes_requested"].includes(b.status),
        approve: ctx.has("brief.approve") && b.status === "in_review" && !isAuthor,
        approve_reason: !ctx.has("brief.approve") ? "Cần quyền duyệt brief" : b.status !== "in_review" ? "Brief chưa ở trạng thái chờ duyệt" : isAuthor ? "Người viết brief không tự duyệt" : null,
        create_content: (ctx.has("content.edit") || ctx.has("brief.manage")) && b.status === "approved",
        ai: ctx.has("agent.run")
      }
    }, ctx.meta({ site_id: b.site_id }));
  });

  app.post("/api/v1/briefs", async (req, reply) =>
    withIdempotency(req, reply, "POST /briefs", async () => {
      const ctx = req.ctx;
      ctx.require("brief.manage");
      const p = ctx.requireProject();
      const body = zCreate.parse(req.body ?? {});
      const site = await ctx.site(body.site_id);
      await validateRefs(ctx, body);
      const id = newId("br");
      const now = ctx.nowIso();
      const row = {
        title: body.title, locale: body.locale ?? site.default_locale, audience: body.audience ?? "", intent: body.intent, target_url: body.target_url ?? null, unique_value: body.unique_value ?? "",
        questions: body.questions ?? [], outline: body.outline ?? [], cta: body.cta ?? null, evidence_refs: body.evidence_refs ?? [], internal_links: body.internal_links ?? [], acceptance: body.acceptance ?? [],
        owner_user_id: body.owner_user_id ?? ctx.user.id, expert_user_id: body.expert_user_id ?? null, primary_keyword_id: body.primary_keyword_id ?? null, cluster_id: body.cluster_id ?? null
      };
      const snap = snapshotOf(row);
      const hash = `sha256:${hashPayload(snap)}`;
      await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO briefs (id, tenant_id, project_id, site_id, title, locale, audience, intent, primary_keyword_id, cluster_id, target_url, unique_value, questions, outline, cta, evidence_refs, internal_links, acceptance, owner_user_id, expert_user_id, status, revision, version, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,'draft',1,1,$21,$21)`,
          [id, ctx.tenant.id, p.id, site.id, row.title, row.locale, row.audience, row.intent, row.primary_keyword_id, row.cluster_id, row.target_url, row.unique_value, JSON.stringify(row.questions), JSON.stringify(row.outline), row.cta, JSON.stringify(row.evidence_refs), JSON.stringify(row.internal_links), JSON.stringify(row.acceptance), row.owner_user_id, row.expert_user_id, now]
        );
        await q.query("INSERT INTO brief_revisions (id, tenant_id, brief_id, revision, snapshot, hash, author_id, created_at) VALUES ($1,$2,$3,1,$4,$5,$6,$7)", [newId("brv"), ctx.tenant.id, id, JSON.stringify(snap), hash, ctx.user.id, now]);
        await ctx.audit(q, { action: "brief.create", object_type: "brief", object_id: id, summary: `Tạo brief "${row.title}"`, after: { hash } });
      });
      return { status: 201, body: { data: { id, status: "draft", revision: 1, version: 1, hash }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  app.post("/api/v1/briefs/:id/revisions", async (req, reply) =>
    withIdempotency(req, reply, "POST /briefs/:id/revisions", async () => {
      const ctx = req.ctx;
      ctx.require("brief.manage");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = zRevision.parse(req.body ?? {});
      await validateRefs(ctx, body);
      const out = await ctx.tx(async (q) => {
        const b = await loadBrief(q, p.id, id, true);
        assertVersion(b.version, body.expected_version, "Brief");
        if (b.status === "archived") throw new DomainError("CONFLICT", "Brief đã lưu trữ");
        const next: Record<string, unknown> = { ...b };
        for (const k of SNAPSHOT_KEYS) if (body[k] !== undefined) next[k] = body[k];
        const before = snapshotOf(b as unknown as Record<string, unknown>);
        const snap = snapshotOf(next);
        const hash = `sha256:${hashPayload(snap)}`;
        if (hashPayload(before) === hashPayload(snap)) return { unchanged: true, id: b.id, status: b.status, revision: b.revision, version: b.version, hash };
        const intentChanged = before.intent !== snap.intent;
        const status = b.status === "approved" ? "draft" : b.status;
        const rev = b.revision + 1;
        await q.query(
          `UPDATE briefs SET title = $2, locale = $3, audience = $4, intent = $5, target_url = $6, unique_value = $7, questions = $8, outline = $9, cta = $10, evidence_refs = $11, internal_links = $12, acceptance = $13,
             owner_user_id = $14, expert_user_id = $15, primary_keyword_id = $16, cluster_id = $17, status = $18, revision = $19, version = version + 1, updated_at = $20 WHERE id = $1`,
          [b.id, snap.title, snap.locale, snap.audience, snap.intent, snap.target_url, snap.unique_value, JSON.stringify(snap.questions), JSON.stringify(snap.outline), snap.cta, JSON.stringify(snap.evidence_refs), JSON.stringify(snap.internal_links), JSON.stringify(snap.acceptance), snap.owner_user_id, snap.expert_user_id, snap.primary_keyword_id, snap.cluster_id, status, rev, ctx.nowIso()]
        );
        await q.query("INSERT INTO brief_revisions (id, tenant_id, brief_id, revision, snapshot, hash, author_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [newId("brv"), ctx.tenant.id, b.id, rev, JSON.stringify(snap), hash, ctx.user.id, ctx.nowIso()]);
        const changed = SNAPSHOT_KEYS.filter((k) => hashPayload(before[k]) !== hashPayload(snap[k]));
        await ctx.audit(q, { action: "brief.revise", object_type: "brief", object_id: b.id, summary: `Revision ${rev}: sửa ${changed.join(", ")}${b.status === "approved" ? " (sau duyệt: quay về nháp, cần duyệt lại)" : ""}${body.rationale ? `. ${body.rationale}` : ""}`, before: { revision: b.revision, status: b.status }, after: { revision: rev, status, hash, intent_changed: intentChanged } });
        return { unchanged: false, id: b.id, status, revision: rev, version: b.version + 1, hash, reapproval_required: b.status === "approved" };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/briefs/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /briefs/:id/submit", async () => {
      const ctx = req.ctx;
      ctx.require("brief.manage");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({ expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const docs = await projectDocs(ctx);
      const out = await ctx.tx(async (q) => {
        const b = await loadBrief(q, p.id, id, true);
        assertVersion(b.version, body.expected_version, "Brief");
        if (!["draft", "changes_requested"].includes(b.status)) throw new DomainError("CONFLICT", `Brief đang ${b.status}: chỉ gửi duyệt bản nháp hoặc bản được yêu cầu sửa`);
        assertReady(b, docs, "gửi duyệt");
        await q.query("UPDATE briefs SET status = 'in_review', version = version + 1, updated_at = $2 WHERE id = $1", [b.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "brief.submit", object_type: "brief", object_id: b.id, summary: `Gửi duyệt revision ${b.revision}` });
        return { id: b.id, status: "in_review", version: b.version + 1 };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/briefs/:id/approval", async (req, reply) =>
    withIdempotency(req, reply, "POST /briefs/:id/approval", async () => {
      const ctx = req.ctx;
      ctx.require("brief.approve");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({ decision: z.enum(["approve", "request_changes"]), expected_version: z.number().int().min(1), comment: z.string().trim().max(1000).optional() }).parse(req.body ?? {});
      const docs = await projectDocs(ctx);
      const out = await ctx.tx(async (q) => {
        const b = await loadBrief(q, p.id, id, true);
        assertVersion(b.version, body.expected_version, "Brief");
        if (b.status !== "in_review") throw new DomainError("CONFLICT", "Brief chưa ở trạng thái chờ duyệt");
        const latest = (await rows<{ hash: string; author_id: string; revision: number }>(q, "SELECT hash, author_id, revision FROM brief_revisions WHERE brief_id = $1 ORDER BY revision DESC LIMIT 1", [b.id]))[0];
        if (body.decision === "approve") {
          if (ctx.user.id === b.owner_user_id || ctx.user.id === latest?.author_id) throw new DomainError("SELF_APPROVAL_FORBIDDEN", "Người viết brief không tự duyệt brief của mình");
          assertReady(b, docs, "duyệt");
          await q.query("UPDATE briefs SET status = 'approved', approved_by = $2, approved_at = $3, approved_hash = $4, version = version + 1, updated_at = $3 WHERE id = $1", [b.id, ctx.user.id, ctx.nowIso(), latest.hash]);
          await ctx.audit(q, { action: "brief.approve", object_type: "brief", object_id: b.id, summary: `Duyệt brief revision ${latest.revision}${body.comment ? `: ${body.comment}` : ""}`, after: { approved_hash: latest.hash } });
          await ctx.outbox(q, { aggregate_type: "brief", aggregate_id: b.id, type: "BriefApproved", payload: { hash: latest.hash, revision: latest.revision } });
          return { id: b.id, status: "approved", approved_hash: latest.hash, version: b.version + 1 };
        }
        if (!body.comment || body.comment.length < 5) throw new DomainError("VALIDATION_FAILED", "Ghi rõ cần sửa gì (ít nhất 5 ký tự)", { fieldErrors: { comment: "Bắt buộc khi yêu cầu sửa" } });
        await q.query("UPDATE briefs SET status = 'changes_requested', version = version + 1, updated_at = $2 WHERE id = $1", [b.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "brief.request_changes", object_type: "brief", object_id: b.id, summary: `Yêu cầu sửa: ${body.comment}` });
        return { id: b.id, status: "changes_requested", version: b.version + 1 };
      });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Tạo nội dung từ brief ĐÃ DUYỆT: revision 1 dựng từ outline; tác giả là người thật. */
  app.post("/api/v1/briefs/:id/content", async (req, reply) =>
    withIdempotency(req, reply, "POST /briefs/:id/content", async () => {
      const ctx = req.ctx;
      requireAny(ctx, "content.edit", "brief.manage");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({ slug: z.string().regex(SLUG_RE, "Slug chỉ gồm chữ thường không dấu, số và dấu gạch nối").max(120), title: z.string().trim().min(3).max(300).optional(), content_type: z.enum(["article", "landing", "product", "category", "location", "faq", "guide", "comparison"]).optional(), author_user_id: z.string().min(1).optional() }).parse(req.body ?? {});
      const members = await projectMembers(ctx);
      const authorId = body.author_user_id ?? ctx.user.id;
      const author = members.find((m) => m.id === authorId);
      if (!author) throw new DomainError("VALIDATION_FAILED", "Tác giả phải là người thật thuộc dự án", { fieldErrors: { author_user_id: "Không thuộc dự án" } });
      // PGlite một kết nối: nạp cache site TRƯỚC transaction (ctx.site trong tx không mở truy vấn lồng)
      await ctx.sites();
      const out = await ctx.tx(async (q) => {
        const b = await loadBrief(q, p.id, id);
        if (b.status !== "approved") throw new DomainError("CONFLICT", "Chỉ tạo nội dung từ brief đã duyệt (brief chưa duyệt không đi tiếp sang viết/xuất bản)");
        const site = await ctx.site(b.site_id);
        const dup = await rows(q, "SELECT id FROM content_items WHERE site_id = $1 AND locale = $2 AND slug = $3", [b.site_id, b.locale, body.slug]);
        if (dup.length) throw new DomainError("CONFLICT", `Slug "${body.slug}" đã được bài khác dùng`, { fieldErrors: { slug: "Slug trùng" } });
        const type = body.content_type ?? "article";
        const targetUrl = `https://${site.domain}/blog/${body.slug}/`;
        const blocks: ContentBody["blocks"] = [];
        let n = 0;
        for (const o of b.outline) {
          blocks.push({ id: `b${++n}`, type: "heading", text: o.heading });
          blocks.push({ id: `b${++n}`, type: "paragraph", text: "" });
        }
        if (b.cta) blocks.push({ id: `b${++n}`, type: "cta", text: b.cta });
        if (!blocks.length) blocks.push({ id: "b1", type: "heading", text: b.title });
        const cbody: ContentBody = { blocks };
        const cid = newId("cnt");
        const rid = newId("rev");
        const now = ctx.nowIso();
        const title = body.title ?? b.title;
        await q.query(
          `INSERT INTO content_items (id, tenant_id, project_id, site_id, brief_id, title, slug, locale, target_url, content_type, state, author_user_id, author_display, reviewer_user_id, expert_user_id, current_revision_id, primary_keyword_id, cluster_id, meta_title, cta, word_count, version, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'drafting',$11,$12,$13,$14,NULL,$15,$16,$6,$17,0,1,$18,$18)`,
          [cid, ctx.tenant.id, p.id, b.site_id, b.id, title, body.slug, b.locale, targetUrl, type, author.id, author.name, b.approved_by, b.expert_user_id, b.primary_keyword_id, b.cluster_id, b.cta, now]
        );
        await q.query("INSERT INTO content_revisions (id, tenant_id, content_id, revision_no, base_revision_id, body, body_hash, title, slug, meta_title, meta_description, author_id, source, rationale, created_at) VALUES ($1,$2,$3,1,NULL,$4,$5,$6,$7,$6,NULL,$8,'user',$9,$10)", [rid, ctx.tenant.id, cid, JSON.stringify(cbody), bodyHash(cbody), title, body.slug, ctx.user.id, `Khung từ brief ${b.id} revision ${b.revision}`, now]);
        await q.query("UPDATE content_items SET current_revision_id = $2, word_count = $3 WHERE id = $1", [cid, rid, wordCount(cbody)]);
        await ctx.audit(q, { action: "content.create_from_brief", object_type: "content", object_id: cid, summary: `Tạo nội dung từ brief đã duyệt ${b.id} (hash ${String(b.approved_hash).slice(0, 19)}…), tác giả ${author.name}`, after: { brief_hash: b.approved_hash, slug: body.slug } });
        return { id: cid, revision_id: rid, state: "drafting", target_url: targetUrl };
      });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );
}
