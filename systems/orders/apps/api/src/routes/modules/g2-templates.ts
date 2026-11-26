/**
 * G2 · thư viện mẫu hợp đồng (M09): loại giao dịch, điều khoản khoá/tuỳ chỉnh, biến, ngôn ngữ, ngày hiệu lực, người duyệt, các phiên bản.
 * Mẫu được version hoá và duyệt (pháp chế khác người soạn hoặc giám đốc). Sửa mẫu KHÔNG cập nhật hợp đồng đã phát hành:
 * hợp đồng lưu bản chụp nội dung + template_version_id tại lúc soạn.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zDate } from "@taki/contracts";
import { assertTransition, diffClauses, newId, variablesInText, type Clause, type TemplateVariable } from "@taki/domain";
import { contentHash } from "@taki/domain/server";
import type { Ctx } from "../../context";
import { dateStr, iso, sendOk } from "../../http";
import { createApprovalRequest } from "../../lib/approvals";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import { TEMPLATE_STATUS, appliesLabel, cq, zClause, type TemplateVersionRow } from "./g2-common";

const zVariable = z.strictObject({ key: z.string().regex(/^[a-z][a-z0-9_.]{1,59}$/, "Khoá biến dạng chữ thường, số, dấu chấm, gạch dưới"), label: z.string().trim().min(1).max(120), required: z.boolean() });

export function templateHash(variables: TemplateVariable[], clauses: Clause[]): string {
  return contentHash({ vars: variables, clauses });
}

function validateTemplate(variables: TemplateVariable[], clauses: Clause[]) {
  const fe: Record<string, string> = {};
  const vk = new Set<string>();
  for (const v of variables) {
    if (vk.has(v.key)) fe[`variables.${v.key}`] = "Khoá biến bị trùng";
    vk.add(v.key);
  }
  const ck = new Set<string>();
  for (const c of clauses) {
    if (ck.has(c.key)) fe[`clauses.${c.key}`] = "Khoá điều khoản bị trùng";
    ck.add(c.key);
    const unknown = variablesInText(c.text).filter((k) => !vk.has(k));
    if (unknown.length) fe[`clauses.${c.key}`] = `Điều khoản dùng biến chưa khai báo: ${unknown.join(", ")}`;
  }
  if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Mẫu chưa hợp lệ", { fieldErrors: fe });
}

async function templateList(ctx: Ctx, onlyId?: string) {
  const r = cq(ctx);
  // Thứ tự hiển thị theo loại giao dịch (như M09): B2B coaching, B2C, triển khai AI, phụ lục
  const tpls = await r("SELECT * FROM contract_templates WHERE ($1::text IS NULL OR id = $1 OR code = $1) ORDER BY CASE deal_type WHEN 'b2b_coaching' THEN 1 WHEN 'b2c_course' THEN 2 WHEN 'ai_implementation' THEN 3 WHEN 'amendment' THEN 9 ELSE 5 END, code", [onlyId ?? null]);
  if (onlyId && !tpls.length) throw new DomainError("NOT_FOUND");
  const ids = tpls.map((t: any) => t.id);
  const versions = ids.length ? await r<TemplateVersionRow>("SELECT * FROM template_versions WHERE template_id = ANY($1) ORDER BY version DESC", [ids]) : [];
  const approvals = versions.length ? await r<{ id: string; code: string; object_id: string; state: string; requested_by: string; decided_by: string | null; decided_at: unknown; content_hash: string; version: number }>("SELECT id, code, object_id, state, requested_by, decided_by, decided_at, content_hash, version FROM approval_requests WHERE object_type = 'template_version' AND object_id = ANY($1) ORDER BY created_at DESC", [versions.map((v) => v.id)]) : [];
  // Hợp đồng đang dùng từng phiên bản mẫu (bản chụp, không tự cập nhật khi mẫu đổi)
  const usage = versions.length ? await r<{ template_version_id: string; n: number }>("SELECT template_version_id, count(DISTINCT contract_id)::int AS n FROM contract_versions WHERE template_version_id = ANY($1) GROUP BY template_version_id", [versions.map((v) => v.id)]) : [];
  const people = await membersLite(ctx, [...tpls.map((t: any) => t.owner_member_id), ...versions.flatMap((v) => [v.created_by, v.approved_by]), ...approvals.flatMap((a) => [a.requested_by, a.decided_by])]);
  return tpls.map((t: any) => {
    const vs = versions.filter((v) => v.template_id === t.id);
    const current = vs.find((v) => v.id === t.current_version_id) ?? null;
    const latest = vs[0] ?? null;
    const working = vs.find((v) => v.status === "draft" || v.status === "pending_approval") ?? null;
    const pv = (v: TemplateVersionRow) => {
      const ap = approvals.find((a) => a.object_id === v.id) ?? null;
      const base = vs.find((x) => x.id === t.current_version_id && x.id !== v.id) ?? null;
      return {
        id: v.id,
        version: v.version,
        status: v.status,
        status_label: TEMPLATE_STATUS[v.status]?.label ?? v.status,
        status_tone: TEMPLATE_STATUS[v.status]?.tone ?? "neutral",
        variables: v.variables,
        clauses: v.clauses,
        locked_count: v.clauses.filter((c) => c.locked).length,
        custom_count: v.clauses.filter((c) => !c.locked).length,
        required_vars: v.variables.filter((x) => x.required).length,
        effective_from: dateStr(v.effective_from),
        content_hash: v.content_hash,
        change_note: v.change_note,
        edit_version: v.edit_version,
        created_by: lite(people, v.created_by),
        created_at: iso(v.created_at),
        approved_by: lite(people, v.approved_by),
        approved_at: iso(v.approved_at),
        approval: ap ? { id: ap.id, code: ap.code, state: ap.state, requested_by: lite(people, ap.requested_by), decided_by: lite(people, ap.decided_by), decided_at: iso(ap.decided_at), hash_matches: ap.content_hash === v.content_hash, version: ap.version } : null,
        contracts_using: usage.find((u) => u.template_version_id === v.id)?.n ?? 0,
        diff_vs_current: base && v.status !== "retired" ? diffClauses(base.clauses, v.clauses).filter((d) => d.change !== "unchanged") : []
      };
    };
    return {
      id: t.id,
      code: t.code,
      name: t.name,
      deal_type: t.deal_type,
      party_kind: t.party_kind,
      applies: appliesLabel(t),
      language: t.language,
      language_label: t.language === "vi" ? "Tiếng Việt" : t.language === "en" ? "Tiếng Anh" : t.language,
      status: t.status,
      owner: lite(people, t.owner_member_id),
      current_version: current ? pv(current) : null,
      display_version: latest ? latest.version : null,
      display_status: working ? working.status : current?.status ?? latest?.status ?? null,
      display_status_label: working ? TEMPLATE_STATUS[working.status].label : current ? TEMPLATE_STATUS[current.status]?.label : null,
      working_version_id: working?.id ?? null,
      versions: vs.map(pv)
    };
  });
}

export async function registerTemplateRoutes(app: FastifyInstance) {
  app.get("/api/v1/contract-templates", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("contract.read");
    const items = await templateList(ctx);
    return sendOk(reply, { items, can_manage: ctx.has("contract.template.manage"), can_review: ctx.has("approval.decide") }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.get("/api/v1/contract-templates/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("contract.read");
    const { id } = req.params as { id: string };
    const [item] = await templateList(ctx, id);
    return sendOk(reply, { ...item, can_manage: ctx.has("contract.template.manage") }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  // Tạo phiên bản mẫu nháp (sao từ bản đang dùng)
  app.post("/api/v1/contract-templates/:id/versions", async (req, reply) =>
    withIdempotency(req, reply, "POST /contract-templates/:id/versions", async () => {
      const ctx = req.ctx;
      ctx.require("contract.template.manage");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ base_version_id: z.string().max(80).optional(), change_note: z.string().trim().min(5).max(500) }).parse(req.body ?? {});
      const r = cq(ctx);
      const t = (await r("SELECT * FROM contract_templates WHERE id = $1 OR code = $1", [id]))[0];
      if (!t) throw new DomainError("NOT_FOUND");
      const vs = await r<TemplateVersionRow>("SELECT * FROM template_versions WHERE template_id = $1 ORDER BY version DESC", [t.id]);
      const working = vs.find((v) => v.status === "draft" || v.status === "pending_approval");
      if (working) throw new DomainError("CONFLICT", `Mẫu ${t.name} đang có phiên bản v${working.version} ${TEMPLATE_STATUS[working.status].label.toLowerCase()}; hoàn tất bản đó trước`, { context: { version_id: working.id } });
      const base = vs.find((v) => v.id === (body.base_version_id ?? t.current_version_id)) ?? vs[0];
      if (!base) throw new DomainError("NOT_FOUND", "Không có phiên bản gốc");
      const nv = (vs[0]?.version ?? 0) + 1;
      const vid = newId("tplv");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO template_versions (id, tenant_id, template_id, version, status, variables, clauses, effective_from, content_hash, change_note, created_by, created_at, edit_version) VALUES ($1,$2,$3,$4,'draft',$5,$6,NULL,$7,$8,$9,$10,1)", [vid, ctx.tenant.id, t.id, nv, JSON.stringify(base.variables), JSON.stringify(base.clauses), templateHash(base.variables, base.clauses), body.change_note, ctx.member.id, now]);
        await ctx.audit(q, { action: "template.version_created", object_type: "template_version", object_id: vid, summary: `Tạo phiên bản mẫu ${t.name} v${nv} từ v${base.version}`, reason: body.change_note });
      });
      ctx.emit({ to: "tenant", type: "contract.updated", data: { template_id: t.id } });
      const [item] = await templateList(ctx, t.id);
      return { status: 201, body: { data: { version_id: vid, version: nv, template: item }, meta: ctx.meta() } };
    }, { required: true })
  );

  // Sửa nháp (optimistic theo edit_version)
  app.put("/api/v1/contract-templates/:id/versions/:vid", async (req, reply) =>
    withIdempotency(req, reply, "PUT /contract-templates/:id/versions/:vid", async () => {
      const ctx = req.ctx;
      ctx.require("contract.template.manage");
      const { id, vid } = req.params as { id: string; vid: string };
      const body = z.strictObject({ expected_edit_version: z.number().int().min(1), variables: z.array(zVariable).min(1).max(60), clauses: z.array(zClause).min(1).max(60), effective_from: zDate.nullable().optional(), change_note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const r = cq(ctx);
      const v = (await r<TemplateVersionRow>("SELECT tv.* FROM template_versions tv JOIN contract_templates t ON t.id = tv.template_id WHERE tv.id = $1 AND (t.id = $2 OR t.code = $2)", [vid, id]))[0];
      if (!v) throw new DomainError("NOT_FOUND");
      if (v.status !== "draft") throw new DomainError("CONFLICT", `Phiên bản v${v.version} đã ${TEMPLATE_STATUS[v.status].label.toLowerCase()}: không sửa; tạo phiên bản mới`);
      assertVersion(v.edit_version, body.expected_edit_version, `Mẫu v${v.version}`);
      const clauses: Clause[] = body.clauses.map((c) => ({ key: c.key, title: c.title, text: c.text, locked: Boolean(c.locked) }));
      validateTemplate(body.variables, clauses);
      const hash = templateHash(body.variables, clauses);
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE template_versions SET variables = $3, clauses = $4, effective_from = $5, change_note = COALESCE($6, change_note), content_hash = $7, edit_version = edit_version + 1 WHERE id = $1 AND edit_version = $2 AND status = 'draft' RETURNING id", [v.id, body.expected_edit_version, JSON.stringify(body.variables), JSON.stringify(clauses), body.effective_from ?? null, body.change_note ?? null, hash]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Phiên bản mẫu vừa được người khác lưu; tải lại", { currentVersion: v.edit_version });
        await ctx.audit(q, { action: "template.draft_saved", object_type: "template_version", object_id: v.id, summary: `Lưu nháp mẫu v${v.version} (${clauses.length} điều khoản, ${body.variables.length} biến)`, before: { content_hash: v.content_hash }, after: { content_hash: hash } });
      });
      const [item] = await templateList(ctx, v.template_id);
      return { status: 200, body: { data: item, meta: ctx.meta() } };
    }, { required: true })
  );

  // Gửi duyệt phiên bản mẫu
  app.post("/api/v1/contract-templates/:id/versions/:vid/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /contract-templates/:id/versions/:vid/submit", async () => {
      const ctx = req.ctx;
      ctx.require("contract.template.manage");
      const { id, vid } = req.params as { id: string; vid: string };
      const body = z.strictObject({ expected_edit_version: z.number().int().min(1) }).parse(req.body ?? {});
      const r = cq(ctx);
      const t = (await r("SELECT * FROM contract_templates WHERE id = $1 OR code = $1", [id]))[0];
      const v = t ? (await r<TemplateVersionRow>("SELECT * FROM template_versions WHERE id = $1 AND template_id = $2", [vid, t.id]))[0] : null;
      if (!t || !v) throw new DomainError("NOT_FOUND");
      if (v.status !== "draft") throw new DomainError("CONFLICT", "Chỉ gửi duyệt phiên bản nháp");
      assertVersion(v.edit_version, body.expected_edit_version, `Mẫu v${v.version}`);
      if (!v.effective_from) throw new DomainError("GATE_FAILED", "Chưa đặt ngày hiệu lực của phiên bản mẫu", { context: { missing: [{ key: "effective_from", label: "Ngày hiệu lực của mẫu" }] } });
      validateTemplate(v.variables, v.clauses);
      const le = ctx.legalEntityIds[0];
      if (!le) throw new DomainError("SCOPE_DENIED", "Chưa được giao pháp nhân");
      const a = await ctx.tx(async (q) => {
        assertTransition("template_version", "draft", "pending_approval");
        const u = await q.query("UPDATE template_versions SET status = 'pending_approval' WHERE id = $1 AND status = 'draft' AND edit_version = $2 RETURNING id", [v.id, body.expected_edit_version]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Phiên bản mẫu vừa thay đổi; tải lại", { currentVersion: v.edit_version });
        const a = await createApprovalRequest(q, ctx, { object_type: "template_version", object_id: v.id, object_code: `${t.name} v${v.version}`, order_id: null, object_version: v.version, content_hash: v.content_hash, title: `Phiên bản mẫu ${t.name} v${v.version}`, summary: v.change_note, amount: null, legal_entity_id: le, dataset: "LIVE" });
        await ctx.audit(q, { action: "template.submitted", object_type: "template_version", object_id: v.id, summary: `Gửi duyệt mẫu ${t.name} v${v.version} (${a.code})`, after: { content_hash: v.content_hash } });
        await ctx.outbox(q, { aggregate_type: "template_version", aggregate_id: v.id, aggregate_version: v.version, type: "TemplateVersionSubmitted", payload: { template_id: t.id, version_id: v.id, version: v.version, content_hash: v.content_hash, approval_id: a.id } });
        return a;
      });
      ctx.emit({ to: "tenant", type: "contract.updated", data: { template_id: t.id } });
      const [item] = await templateList(ctx, t.id);
      return { status: 200, body: { data: { approval: { id: a.id, code: a.code }, template: item }, meta: ctx.meta() } };
    }, { required: true })
  );
}
