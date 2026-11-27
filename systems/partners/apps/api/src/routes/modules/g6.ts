/**
 * Route nhóm G6 (M01, M28-M33 + tìm kiếm toàn cục). Chỉ đọc là chính; mutation duy nhất: hỏi trợ lý AI (lưu hội thoại) và cờ runbook.
 *
 * Nhân viên:  GET /dashboard · GET /reports/performance · GET /reports/ranking · POST /ai/ask · GET /ai/conversations(/:id)
 *             GET /admin/permissions · GET /admin/effective-permissions?member= · GET /audit · GET /admin/integrations
 *             POST /admin/flags/:key · GET /search?q=
 * Cổng:       GET /portal/home · POST /portal/ai/ask · GET /portal/ai/conversations(/:id)
 * Phạm vi bản ghi CHỈ qua lib/access.ts; ngoài phạm vi → 404 không lộ nội dung (AC01, AC02). Số liệu có as_of, kỳ, currency, mẫu số.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { DomainError, PERMISSION_MATRIX, zListQuery, zReason } from "@taki/contracts";
import { fold, newId } from "@taki/domain";
import type { Ctx } from "../../context";
import { iso, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { auditDenied, portalPartner, requirePartner } from "../../lib/access";
import { balancesFor, computeDashboard, computePerformance, CURRENCY, moneyJson, periodLabel, scopeOf, TZ } from "../../lib/g6-metrics";
import { answerText, runAssistant, type AiResult } from "../../lib/g6-ai";
import { effectivePermissions, FLAG_INFO, integrationsSnapshot, roleCounts, roleDetails, roleSummaryRows } from "../../lib/g6-admin";
import type { ServerDeps } from "../../server";

const DEF = "G6-METRICS-1";
const zPeriodOrAll = z.union([z.string().regex(/^\d{4}-\d{2}$/, "Kỳ dạng YYYY-MM"), z.literal("all")]);
const zAsk = z.strictObject({ question: z.string().trim().min(3, "Nhập câu hỏi tối thiểu 3 ký tự").max(1000), context_ref: z.string().trim().min(2).max(80).regex(/^[\w:.-]+$/, "Mã tham chiếu không hợp lệ").optional() });
const AI_STATUS_LABEL: Record<string, string> = { answered: "Đã trả lời", insufficient_data: "Thiếu dữ liệu", refused: "Từ chối", injection_ignored: "Bỏ qua lệnh trong nội dung" };

function demoWarnings(ctx: Ctx): string[] {
  return ctx.tenant.is_demo ? ["Dữ liệu mô phỏng DEMO-A: không phải kết quả kinh doanh hay chính sách TAKI đã ban hành."] : [];
}

async function aclEpoch(ctx: Ctx): Promise<number | null> {
  const r = (await ctx.q<{ epoch: string }>("SELECT epoch::text FROM acl_epochs"))[0];
  return r ? Number(r.epoch) : null;
}

async function assertAiEnabled(ctx: Ctx) {
  const f = (await ctx.q<{ enabled: boolean; reason: string | null }>("SELECT enabled, reason FROM service_flags WHERE key = 'ai_assistant'"))[0];
  if ((f && !f.enabled) || ctx.tenant.settings.ai_enabled === false) throw new DomainError("AUTOMATION_FROZEN", `Trợ lý AI đang tạm tắt theo runbook${f?.reason ? `: ${f.reason}` : ""}`);
}

function convDto(row: any, epoch: number | null) {
  const stale = row.acl_epoch !== null && row.acl_epoch !== undefined && epoch !== null && Number(row.acl_epoch) !== epoch;
  return {
    id: row.id,
    principal_kind: row.principal_kind,
    question: row.question,
    status: row.status,
    status_label: AI_STATUS_LABEL[row.status] ?? row.status,
    // Ngữ cảnh tạo trước khi đổi quyền: không hiển thị lại câu trả lời/nguồn, yêu cầu hỏi lại để kiểm quyền mới
    answer: stale ? null : row.answer,
    paragraphs: stale ? [] : String(row.answer ?? "").split("\n\n").filter(Boolean),
    sources: stale ? [] : row.sources ?? [],
    missing: stale ? [] : row.missing ?? [],
    flags: row.flags ?? [],
    policy_version: row.policy_version,
    stale_acl: stale,
    created_at: iso(row.created_at)
  };
}

/** Lưu hội thoại (đã che) + audit trong CÙNG transaction. Không ghi nội dung câu hỏi vào audit (không PII trong log rộng quyền). */
async function saveConversation(ctx: Ctx, r: AiResult) {
  const id = newId("aic");
  const epoch = await aclEpoch(ctx);
  const at = ctx.nowIso();
  const flags = [...new Set([...r.flags, ...(r.denied ? [`tool_denied:${r.denied.requested_action}`] : [])])];
  await ctx.tx(async (q) => {
    await q.query(
      "INSERT INTO ai_conversations (id, tenant_id, principal_kind, principal_id, partner_scope, question, status, answer, sources, missing, flags, policy_version, acl_epoch, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)",
      [id, ctx.tenant.id, ctx.actorKind, ctx.member.id, r.partner_scope, r.stored_question, r.status, answerText(r), JSON.stringify(r.sources), JSON.stringify(r.missing), flags, r.policy_version, epoch, at]
    );
    await ctx.audit(q, { action: r.denied ? "ai.tool_denied" : "ai.ask", object_type: "ai_conversation", object_id: id, summary: `Trợ lý AI chỉ đọc · ${r.intent} · ${AI_STATUS_LABEL[r.status]}${r.denied ? " · TOOL_DENIED" : ""}${flags.includes("prompt_injection") ? " · gắn cờ prompt injection" : ""}`, outcome: r.status === "refused" ? "denied" : "allowed" });
  });
  return { id, epoch, at, flags };
}

function askDto(saved: { id: string; at: string; flags: string[]; epoch: number | null }, r: AiResult) {
  return {
    id: saved.id,
    status: r.status,
    status_label: AI_STATUS_LABEL[r.status],
    intent: r.intent,
    paragraphs: r.paragraphs,
    answer: answerText(r),
    sources: r.sources,
    missing: r.missing,
    flags: saved.flags,
    denied: r.denied,
    calculation: r.calculation,
    policy_version: r.policy_version,
    suggestions: r.suggestions,
    tools: { read_only: true, write_tools: [] as string[] },
    acl_epoch: saved.epoch,
    created_at: saved.at,
    note: "Câu trả lời tất định từ dữ liệu trong phạm vi quyền. AI chỉ giải thích, không thay chính sách hoặc quyết định chi."
  };
}

/** Cổng: tham số đối tác khác trên URL → 404 nhất quán + audit (AC02). Tham số trùng chính mình được bỏ qua. */
async function guardPortalQuery(ctx: Ctx, query: unknown) {
  const me = portalPartner(ctx);
  const qy = (query ?? {}) as Record<string, unknown>;
  for (const k of ["partner", "partner_id", "partner_code", "partnerId"]) {
    if (qy[k] === undefined) continue;
    const v = String(qy[k]);
    if (v !== me.id && v.toUpperCase() !== me.code.toUpperCase()) {
      await auditDenied(ctx, "partner", v, "Đối tác dùng tham số đối tác khác trên cổng");
      throw new DomainError("NOT_FOUND");
    }
  }
  return me;
}

const likeEsc = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Tìm kiếm toàn cục theo phạm vi đối tác của người xem (dùng chung cho /api/v1/search và cầu nối TAKI ONE). */
export async function runPartnerSearch(ctx: Ctx, term: string) {
  const scope = await scopeOf(ctx);
  const up = `%${likeEsc(term.toUpperCase())}%`;
  const folded = `%${likeEsc(fold(term))}%`;
  const groups: { key: string; label: string; items: { code: string; title: string; subtitle: string | null; href: string }[] }[] = [];
  const ids = scope.ids;
  if (ctx.has("partner.read") && ids.length) {
    const rows = await ctx.q<{ code: string; name: string; kind: string; status: string }>("SELECT code, name, kind, status FROM partners WHERE id = ANY($1) AND (search_text LIKE $2 OR upper(code) LIKE $3) ORDER BY code LIMIT 8", [ids, folded, up]);
    if (rows.length) groups.push({ key: "partners", label: "Đối tác", items: rows.map((r) => ({ code: r.code, title: `${r.code} · ${r.name}`, subtitle: r.status === "active" ? "Hoạt động" : r.status, href: `/partners/${r.code}` })) });
  }
  if (ctx.has("order.read") && (scope.all || ids.length)) {
    const rows = await ctx.q<{ order_id: string; partner_code: string | null; attribution_state: string; order_status: string }>(
      `SELECT DISTINCT ON (ol.order_id) ol.order_id, p.code AS partner_code, ol.attribution_state, ol.order_status FROM order_lines ol LEFT JOIN partners p ON p.id = ol.partner_id
        WHERE (upper(ol.order_id) LIKE $1 OR upper(ol.id) LIKE $1) ${scope.all ? "" : "AND ol.partner_id = ANY($2)"} ORDER BY ol.order_id LIMIT 8`,
      scope.all ? [up] : [up, ids]
    );
    if (rows.length) groups.push({ key: "orders", label: "Đơn", items: rows.map((r) => ({ code: r.order_id, title: r.order_id, subtitle: [r.partner_code ?? "Chưa có người hưởng", r.order_status === "cancelled" ? "Đã huỷ" : null].filter(Boolean).join(" · "), href: `/attribution/${r.order_id}` })) });
  }
  if (ctx.has("statement.read") && ids.length) {
    const rows = await ctx.q<{ code: string; period_code: string; partner_code: string }>("SELECT s.code, s.period_code, p.code AS partner_code FROM statements s JOIN partners p ON p.id = s.partner_id WHERE s.partner_id = ANY($1) AND upper(s.code) LIKE $2 ORDER BY s.code LIMIT 8", [ids, up]);
    if (rows.length) groups.push({ key: "statements", label: "Bảng kê", items: rows.map((r) => ({ code: r.code, title: r.code, subtitle: `${r.partner_code} · kỳ ${r.period_code}`, href: `/statements/${r.code}` })) });
  }
  if (ctx.has("payout.read") && (scope.all || ids.length)) {
    const rows = await ctx.q<{ code: string; state: string }>(
      `SELECT b.code, b.state FROM payout_batches b WHERE upper(b.code) LIKE $1 ${scope.all ? "" : "AND EXISTS (SELECT 1 FROM payout_lines pl WHERE pl.batch_id = b.id AND pl.partner_id = ANY($2))"} ORDER BY b.code LIMIT 8`,
      scope.all ? [up] : [up, ids]
    );
    if (rows.length) groups.push({ key: "batches", label: "Đợt chi", items: rows.map((r) => ({ code: r.code, title: r.code, subtitle: r.state, href: `/payouts/${r.code}` })) });
  }
  if (ctx.has("dispute.read") && ids.length) {
    const rows = await ctx.q<{ code: string; object_ref: string }>("SELECT code, object_ref FROM disputes WHERE partner_id = ANY($1) AND upper(code) LIKE $2 ORDER BY code LIMIT 8", [ids, up]);
    if (rows.length) groups.push({ key: "disputes", label: "Khiếu nại", items: rows.map((r) => ({ code: r.code, title: r.code, subtitle: r.object_ref, href: `/disputes/${r.code}` })) });
  }
  if (ctx.has("risk.read") && ids.length) {
    const rows = await ctx.q<{ code: string }>("SELECT code FROM risk_cases WHERE partner_id = ANY($1) AND upper(code) LIKE $2 ORDER BY code LIMIT 8", [ids, up]);
    if (rows.length) groups.push({ key: "risk", label: "Rủi ro", items: rows.map((r) => ({ code: r.code, title: r.code, subtitle: null, href: `/risk/${r.code}` })) });
  }
  if (ctx.has("ledger.read") && ids.length) {
    const rows = await ctx.q<{ code: string; type: string }>("SELECT code, type FROM commission_entries WHERE partner_id = ANY($1) AND upper(code) LIKE $2 ORDER BY code LIMIT 8", [ids, up]);
    if (rows.length) groups.push({ key: "ledger", label: "Bút toán", items: rows.map((r) => ({ code: r.code, title: r.code, subtitle: r.type, href: `/ledger?entry=${r.code}` })) });
  }
  return groups;
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  // ============================================================================================ M01 tổng quan
  app.get("/api/v1/dashboard", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("dashboard.read");
    const d = await computeDashboard(ctx);
    const redacted = d.money_visible ? undefined : ["commission", "basis", "unified.draft_batch_gross_minor"];
    return sendOk(reply, d, ctx.meta({ as_of: d.as_of, freshness: "fresh", completeness: "complete", definition_version: DEF, warnings: demoWarnings(ctx), ...(redacted ? { redacted_fields: redacted, missing_reasons: { commission: "Vai trò không có quyền xem số tiền hoa hồng" } } : {}) }));
  });

  // ============================================================================================ M28 hiệu quả theo đối tác
  const perfQuery = z.object({ period: zPeriodOrAll.optional(), program: z.string().max(40).optional(), status: z.enum(["all", "earning", "not_eligible"]).optional(), partner: z.string().max(80).optional() });

  async function perfFilters(ctx: Ctx, req: FastifyRequest) {
    const qy = perfQuery.parse(req.query ?? {});
    const period = qy.period === "all" ? null : qy.period ?? ctx.today().slice(0, 7);
    let program: { id: string; code: string; name: string } | null = null;
    if (qy.program && qy.program !== "all") {
      program = (await ctx.q<{ id: string; code: string; name: string }>("SELECT id, code, name FROM programs WHERE code = $1 OR id = $1", [qy.program]))[0] ?? null;
      if (!program) throw new DomainError("NOT_FOUND");
    }
    const partner = qy.partner ? await requirePartner(ctx, qy.partner) : null;
    return { period, program, status: qy.status ?? "all", partner };
  }

  app.get("/api/v1/reports/performance", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("report.read");
    const f = await perfFilters(ctx, req);
    const res = await computePerformance(ctx, { period: f.period, programId: f.program?.id ?? null, partnerIds: f.partner ? [f.partner.id] : null });
    const money = ctx.has("commission.read");
    let rows = res.rows;
    if (f.status === "earning") rows = rows.filter((r) => r.eligible);
    if (f.status === "not_eligible") rows = rows.filter((r) => !r.eligible);
    const strip = <T extends Record<string, unknown>>(r: T) => (money ? r : Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k.endsWith("_minor") ? null : v])));
    const asOf = ctx.nowIso();
    const programs = await ctx.q("SELECT code, name, state FROM programs ORDER BY code");
    const periods = await ctx.q("SELECT code, state FROM periods ORDER BY code DESC");
    return sendOk(
      reply,
      moneyJson({
        as_of: asOf,
        timezone: TZ,
        currency: CURRENCY,
        period: { code: f.period, label: periodLabel(f.period), basis: "Đơn xác nhận trong kỳ (giờ Việt Nam); số tiền lũy kế tới thời điểm tính" },
        program: f.program ? { code: f.program.code, name: f.program.name } : null,
        status: f.status,
        definitions: {
          net_basis: "Cơ sở ròng tạo Earn = Σ max(0, min(giá trị đủ điều kiện, tiền thu đã đối soát) − hoàn) của các đơn đã phát sinh Earn",
          net_commission: "Hoa hồng ròng = Earn − Reverse − thu hồi của các đơn đó (theo sổ)",
          available: "Khả dụng hiện tại của đối tác theo sổ (không lọc theo kỳ); batch nháp chưa làm giảm khả dụng",
          denominator: "Mẫu số: số đơn ghi nhận cho đối tác trong kỳ; số đơn tạo Earn; số đối tác trong phạm vi"
        },
        rows: rows.map(strip),
        by_program: money ? res.byProgram : res.byProgram.map(strip),
        totals: money ? res.totals : strip(res.totals as any),
        excluded_orders: res.excludedOrders,
        filters: { programs, periods },
        money_visible: money
      }),
      ctx.meta({ as_of: asOf, freshness: "fresh", completeness: "complete", definition_version: DEF, warnings: [...demoWarnings(ctx), ...(res.excludedOrders.length ? [`${res.excludedOrders.join(" và ")} chưa vào cơ sở tạo Earn.`] : [])] })
    );
  });

  // ============================================================================================ M29 xếp hạng chất lượng
  app.get("/api/v1/reports/ranking", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ranking.read");
    const f = await perfFilters(ctx, req);
    const res = await computePerformance(ctx, { period: f.period, programId: f.program?.id ?? null });
    const ranked = res.rows
      .filter((r) => r.net_basis_minor !== null && r.net_basis_minor > 0n)
      .sort((a, b) => (b.net_basis_minor! > a.net_basis_minor! ? 1 : b.net_basis_minor! < a.net_basis_minor! ? -1 : a.partner.code.localeCompare(b.partner.code)));
    const asOf = ctx.nowIso();
    // KHÔNG trả hoa hồng cá nhân: chỉ một chỉ số (cơ sở thu ròng) + số đơn
    const items = ranked.map((r, i) => ({
      rank: i + 1,
      partner: { code: r.partner.code, name: r.partner.display_consent ? r.partner.name : null, name_hidden: !r.partner.display_consent },
      metric_value_minor: r.net_basis_minor!.toString(),
      orders_with_earn: r.orders_with_earn,
      has_partial_refund: (r.refunded_minor ?? 0n) > 0n,
      note: (r.refunded_minor ?? 0n) > 0n ? `${r.orders_with_earn} đơn, có hoàn một phần` : `${r.orders_with_earn} đơn tạo Earn`
    }));
    const notRanked = res.rows.filter((r) => !ranked.includes(r)).map((r) => ({ code: r.partner.code, reason: "Chưa có đơn tạo Earn trong kỳ" }));
    return sendOk(
      reply,
      {
        as_of: asOf,
        timezone: TZ,
        currency: CURRENCY,
        period: { code: f.period, label: periodLabel(f.period) },
        visibility: { key: "internal_managers", label: "Chỉ nội bộ quản lý", public: false },
        criteria: {
          metric: "net_basis",
          metric_label: "Cơ sở thu ròng",
          definition: "Σ max(0, min(giá trị đủ điều kiện, tiền thu đã đối soát) − hoàn) của đơn đã tạo Earn, theo đơn xác nhận trong kỳ",
          denominator: "Số đơn tạo Earn của từng đối tác (hiện trong cột Ghi chú)",
          cohort: "Đối tác trong phạm vi có ít nhất một đơn tạo Earn trong kỳ",
          cohort_size: items.length,
          tie_break: "Bằng nhau thì xếp theo mã đối tác",
          exclusions: ["Đơn đang kiểm tra rủi ro hoặc chờ quyết định attribution", "Đơn chưa thu, đơn huỷ", "Đối tác chưa có đơn tạo Earn"],
          not_shown: ["Hoa hồng cá nhân", "Tài khoản nhận tiền", "Thông tin khách"],
          name_rule: "Tên chỉ hiển thị khi đối tác đã chấp thuận hiển thị; nếu không chỉ hiện mã",
          quality_note: "Đây không phải điểm chất lượng tổng hợp. Muốn xếp chất lượng cần thêm tỷ lệ hoàn, khiếu nại và kích thước cohort."
        },
        items,
        not_ranked: notRanked,
        small_cohort: items.length < 5
      },
      ctx.meta({ as_of: asOf, freshness: "fresh", completeness: "complete", definition_version: DEF, warnings: [...demoWarnings(ctx), ...(items.length < 5 ? [`Cohort nhỏ (${items.length} đối tác): xếp hạng chỉ minh hoạ.`] : [])] })
    );
  });

  // ============================================================================================ M30 trợ lý AI chỉ đọc
  app.post("/api/v1/ai/ask", async (req, reply) =>
    withIdempotency(
      req,
      reply,
      "POST /ai/ask",
      async () => {
        const ctx = req.ctx;
        ctx.require("ai.use");
        const body = zAsk.parse(req.body ?? {});
        await assertAiEnabled(ctx);
        const r = await runAssistant(ctx, body);
        const saved = await saveConversation(ctx, r);
        return { status: 200, body: { data: askDto(saved, r), meta: ctx.meta({ as_of: saved.at, freshness: "fresh", completeness: r.status === "insufficient_data" ? "partial" : "complete", warnings: demoWarnings(ctx) }) } };
      },
      { required: true }
    )
  );

  app.get("/api/v1/ai/conversations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ai.use");
    const qy = zListQuery.extend({ all: z.enum(["0", "1"]).optional() }).parse(req.query ?? {});
    const all = qy.all === "1" && ctx.has("audit.read");
    const rows = await ctx.q(`SELECT * FROM ai_conversations WHERE ${all ? "TRUE" : "principal_id = $1 AND principal_kind = 'staff'"} ORDER BY created_at DESC LIMIT 500`, all ? [] : [ctx.member.id]);
    const epoch = await aclEpoch(ctx);
    const { items, page } = pageOf(rows.map((r) => convDto(r, epoch)), qy.cursor, qy.limit ?? 20, `ai:${ctx.member.id}:${all}`);
    return sendOk(reply, items, ctx.meta({ as_of: ctx.nowIso() }), { page });
  });

  app.get("/api/v1/ai/conversations/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ai.use");
    const { id } = req.params as { id: string };
    const row = (await ctx.q("SELECT * FROM ai_conversations WHERE id = $1", [id]))[0];
    if (!row || (row.principal_id !== ctx.member.id && !ctx.has("audit.read"))) throw new DomainError("NOT_FOUND");
    return sendOk(reply, convDto(row, await aclEpoch(ctx)), ctx.meta({ as_of: iso(row.created_at) }));
  });

  // ============================================================================================ M31 phân quyền và nhật ký
  app.get("/api/v1/admin/permissions", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("acl.inspect", "audit.read", "admin.roles");
    const counts = await roleCounts(ctx);
    const segregation = await ctx.q("SELECT object_type, require_separate_maker, approver_roles, require_step_up, sensitive_only, description FROM approval_policies ORDER BY object_type");
    const members = ctx.has("acl.inspect")
      ? await ctx.q("SELECT m.id, m.display_name, m.full_name, m.title, m.kind FROM members m WHERE m.status = 'active' ORDER BY m.kind, m.display_name")
      : [];
    const epoch = await aclEpoch(ctx);
    return sendOk(
      reply,
      {
        summary_rows: roleSummaryRows(counts),
        roles: roleDetails(counts),
        permission_matrix: PERMISSION_MATRIX,
        segregation,
        members,
        acl_epoch: epoch,
        can_inspect_others: ctx.has("acl.inspect"),
        can_read_audit: ctx.has("audit.read"),
        notes: ["Tài khoản nhận tiền, export và giả lập hỗ trợ có quyền riêng.", "Mọi quyết định lưu audit."]
      },
      ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" })
    );
  });

  app.get("/api/v1/admin/effective-permissions", async (req, reply) => {
    const ctx = req.ctx;
    const { member } = z.object({ member: z.string().min(1).max(120).optional() }).parse(req.query ?? {});
    const target = member ?? ctx.member.id;
    if (target !== ctx.member.id && target !== ctx.member.email) ctx.require("acl.inspect");
    const r = await effectivePermissions(ctx, target);
    if (!r) throw new DomainError("NOT_FOUND");
    return sendOk(reply, { ...r, acl_epoch: await aclEpoch(ctx) }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  app.get("/api/v1/audit", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("audit.read");
    const qy = zListQuery.extend({ object_type: z.string().max(60).optional(), action: z.string().max(80).optional(), outcome: z.enum(["allowed", "denied"]).optional(), actor: z.string().max(80).optional() }).parse(req.query ?? {});
    const params: unknown[] = [ctx.tenant.id];
    let where = "tenant_id = $1";
    if (qy.object_type) {
      params.push(qy.object_type);
      where += ` AND object_type = $${params.length}`;
    }
    if (qy.action) {
      params.push(`${likeEsc(qy.action)}%`);
      where += ` AND action LIKE $${params.length}`;
    }
    if (qy.outcome) {
      params.push(qy.outcome);
      where += ` AND outcome = $${params.length}`;
    }
    if (qy.actor) {
      params.push(qy.actor);
      where += ` AND actor_id = $${params.length}`;
    }
    if (qy.q?.trim()) {
      params.push(`%${likeEsc(qy.q.trim().toLowerCase())}%`);
      where += ` AND (lower(summary) LIKE $${params.length} OR lower(object_id) LIKE $${params.length} OR lower(action) LIKE $${params.length})`;
    }
    const rows = await ctx.q(`SELECT id, actor_id, actor_name, actor_type, action, object_type, object_id, summary, reason, outcome, occurred_at FROM audit_events WHERE ${where} ORDER BY occurred_at DESC, id DESC LIMIT 1000`, params);
    const { items, page } = pageOf(rows.map((r: any) => ({ ...r, occurred_at: iso(r.occurred_at) })), qy.cursor, qy.limit ?? 25, `audit:${JSON.stringify([qy.object_type, qy.action, qy.outcome, qy.actor, qy.q])}`);
    return sendOk(reply, items, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: rows.length >= 1000 ? "partial" : "complete" }), { page });
  });

  // ============================================================================================ M32 kết nối và chất lượng dữ liệu
  app.get("/api/v1/admin/integrations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("admin.integrations", "admin.ops", "source.ingest", "audit.read");
    const snap = await integrationsSnapshot(ctx);
    const warnings = [...demoWarnings(ctx), ...(snap.summary.not_connected ? [`${snap.summary.not_connected}/${snap.summary.connectors_total} nguồn chưa kết nối thật; số liệu nghiệp vụ là mô phỏng.`] : [])];
    return sendOk(reply, { ...snap, as_of: ctx.nowIso(), can_change_flags: ctx.has("admin.ops") }, ctx.meta({ as_of: ctx.nowIso(), freshness: snap.summary.not_connected ? "unknown" : "fresh", completeness: snap.summary.not_connected ? "partial" : "complete", warnings }));
  });

  app.post("/api/v1/admin/flags/:key", async (req, reply) =>
    withIdempotency(
      req,
      reply,
      "POST /admin/flags/:key",
      async () => {
        const ctx = req.ctx;
        ctx.require("admin.ops");
        const { key } = z.object({ key: z.enum(["ai_assistant", "connectors", "payout_dispatch", "traffic", "exports"]) }).parse(req.params ?? {});
        const body = z.strictObject({ enabled: z.boolean(), reason: zReason, expected_enabled: z.boolean() }).parse(req.body ?? {});
        ctx.requireStepUp();
        const cur = (await ctx.q<{ enabled: boolean }>("SELECT enabled FROM service_flags WHERE key = $1", [key]))[0];
        if (!cur) throw new DomainError("NOT_FOUND");
        if (cur.enabled !== body.expected_enabled) throw new DomainError("VERSION_CONFLICT", `Cờ ${FLAG_INFO[key].label} đã được đổi (hiện ${cur.enabled ? "bật" : "tắt"}); tải lại trước khi đổi`, { context: { current_enabled: cur.enabled } });
        const at = ctx.nowIso();
        let changed = false;
        if (cur.enabled !== body.enabled) {
          await ctx.tx(async (q) => {
            const upd = await q.query("UPDATE service_flags SET enabled = $2, reason = $3, changed_by = $4, changed_at = $5 WHERE key = $1 AND enabled = $6 RETURNING key", [key, body.enabled, body.reason, ctx.member.id, at, body.expected_enabled]);
            if (!upd.rows.length) throw new DomainError("VERSION_CONFLICT", "Cờ vừa được người khác đổi; tải lại trước khi đổi");
            await ctx.audit(q, { action: "service_flag.set", object_type: "service_flag", object_id: key, summary: `${FLAG_INFO[key].label}: ${body.enabled ? "bật" : "tắt"} theo runbook`, reason: body.reason, before: { enabled: cur.enabled }, after: { enabled: body.enabled } });
            await ctx.outbox(q, { aggregate_type: "service_flag", aggregate_id: key, type: "ServiceFlagChanged", payload: { key, enabled: body.enabled } });
          });
          changed = true;
          ctx.emit({ to: "tenant", type: "badge.changed", data: { flag: key } });
        }
        return { status: 200, body: { data: { key, label: FLAG_INFO[key].label, enabled: body.enabled, changed, changed_at: changed ? at : null }, meta: ctx.meta({ as_of: at }) } };
      },
      { required: true }
    )
  );

  // ============================================================================================ tìm kiếm toàn cục (thanh trên)
  app.get("/api/v1/search", async (req, reply) => {
    const ctx = req.ctx;
    const { q } = z.object({ q: z.string().trim().max(100).optional() }).parse(req.query ?? {});
    const term = (q ?? "").trim();
    const asOf = ctx.nowIso();
    if (term.length < 2) return sendOk(reply, { q: term, groups: [], total: 0, hint: "Nhập tối thiểu 2 ký tự" }, ctx.meta({ as_of: asOf }));
    const groups = await runPartnerSearch(ctx, term);
    return sendOk(reply, { q: term, groups, total: groups.reduce((a, g) => a + g.items.length, 0) }, ctx.meta({ as_of: asOf, freshness: "fresh", completeness: "complete" }));
  });

  // ============================================================================================ M33 trang chủ cổng
  app.get("/api/v1/portal/home", async (req, reply) => {
    const ctx = req.ctx;
    const me = await guardPortalQuery(ctx, req.query);
    const asOf = ctx.nowIso();
    // CÙNG nguồn với desktop: projection partner_balances (ledger.partnerBalances)
    const b = (await balancesFor(ctx, [me.id]))[me.id] ?? {};
    const v = (k: string) => b[k] ?? "0";
    const holding = await ctx.q<{ order_id: string }>("SELECT DISTINCT ol.order_id FROM line_balances lb JOIN order_lines ol ON ol.id = lb.order_line_id WHERE lb.partner_id = $1 AND lb.holding_minor > 0 ORDER BY ol.order_id", [me.id]);
    const programs = await ctx.q<{ code: string; name: string; state: string; agreement_code: string; required: number; accepted: number | null }>("SELECT pr.code, pr.name, m.state, m.agreement_code, m.agreement_version_required AS required, m.agreement_version_accepted AS accepted FROM partner_memberships m JOIN programs pr ON pr.id = m.program_id WHERE m.partner_id = $1 ORDER BY pr.code", [me.id]);
    const settings = (await ctx.q<{ deductions_confirmed: boolean; eligibility_confirmed: boolean }>("SELECT deductions_confirmed, eligibility_confirmed FROM payout_settings"))[0];
    const confirmed = Boolean(settings?.deductions_confirmed && settings?.eligibility_confirmed);
    const tasks: { key: string; title: string; subtitle: string | null; href: string; tone: "info" | "warning" }[] = [];
    for (const s of await ctx.q<{ code: string; period_code: string }>("SELECT code, period_code FROM statements WHERE partner_id = $1 AND state = 'issued' ORDER BY code", [me.id])) tasks.push({ key: `st:${s.code}`, title: `Xác nhận bảng kê ${s.code}`, subtitle: `Kỳ ${s.period_code.slice(5)}/${s.period_code.slice(0, 4)}`, href: "/p/statement", tone: "warning" });
    for (const m of programs) if (m.state !== "terminated" && (m.accepted === null || Number(m.accepted) < Number(m.required))) tasks.push({ key: `agr:${m.code}`, title: `Chấp thuận ${m.agreement_code} v${m.required}`, subtitle: `Cần để tiếp tục giới thiệu trong ${m.code}`, href: "/p/join", tone: "warning" });
    const profile = (await ctx.q<{ state: string }>("SELECT state FROM payout_profiles WHERE partner_id = $1 ORDER BY profile_version DESC LIMIT 1", [me.id]))[0];
    if (!profile) tasks.push({ key: "profile:none", title: "Khai báo tài khoản nhận tiền", subtitle: "Cần trước khi được chi", href: "/p/profile", tone: "warning" });
    else if (profile.state === "pending_verification") tasks.push({ key: "profile:pending", title: "Tài khoản nhận tiền đang chờ xác minh", subtitle: "TAKI xác minh độc lập trước khi chi", href: "/p/profile", tone: "info" });
    else if (profile.state === "rejected") tasks.push({ key: "profile:rejected", title: "Tài khoản nhận tiền chưa được chấp nhận", subtitle: "Gửi lại yêu cầu ở mục Hồ sơ", href: "/p/profile", tone: "warning" });
    for (const r of await ctx.q<{ code: string; partner_message: string | null; order_line_ids: string[] }>("SELECT code, partner_message, order_line_ids FROM risk_cases WHERE partner_id = $1 AND state IN ('open','investigating') ORDER BY created_at", [me.id])) {
      const orders = r.order_line_ids?.length ? (await ctx.q<{ order_id: string }>("SELECT DISTINCT order_id FROM order_lines WHERE id = ANY($1) AND partner_id = $2 ORDER BY order_id", [r.order_line_ids, me.id])).map((x) => x.order_id) : [];
      tasks.push({ key: `risk:${r.code}`, title: orders.length ? `Đơn ${orders.join(", ")} đang được kiểm tra thêm` : "Có đơn đang được kiểm tra thêm", subtitle: r.partner_message, href: "/p/support", tone: "info" });
    }
    for (const d of await ctx.q<{ code: string; object_ref: string }>("SELECT code, object_ref FROM disputes WHERE partner_id = $1 AND state IN ('open','investigating') ORDER BY created_at", [me.id])) tasks.push({ key: `dsp:${d.code}`, title: `Khiếu nại ${d.code} đang xử lý`, subtitle: `Đối tượng ${d.object_ref}`, href: "/p/support", tone: "info" });
    return sendOk(
      reply,
      {
        partner: { code: me.code, name: me.name, kind: me.kind, status: me.status },
        programs: programs.map((p) => ({ code: p.code, name: p.name, state: p.state })),
        balances: { available_minor: v("available"), holding_minor: v("holding"), reserved_minor: v("reserved"), paid_minor: v("paid"), recoverable_minor: v("recoverable"), net_earned_minor: v("net_earned"), gross_earned_minor: v("gross_earned"), reversed_minor: v("reversed") },
        labels: { reserved: "Đang chờ chi", not_net: "CHƯA PHẢI SỐ THỰC NHẬN" },
        holding_orders: holding.map((h) => h.order_id),
        payout_settings_confirmed: confirmed,
        net_payout_note: confirmed ? "Số thực nhận bằng số được chi trừ khấu trừ và phí theo cấu hình đã xác nhận." : "Số thực nhận còn phụ thuộc khấu trừ, phí và điều kiện chi được xác nhận.",
        tasks,
        source: "partner_balances",
        as_of: asOf,
        currency: CURRENCY,
        timezone: TZ
      },
      ctx.meta({ as_of: asOf, freshness: "fresh", completeness: "complete", warnings: demoWarnings(ctx) })
    );
  });

  app.post("/api/v1/portal/ai/ask", async (req, reply) =>
    withIdempotency(
      req,
      reply,
      "POST /portal/ai/ask",
      async () => {
        const ctx = req.ctx;
        portalPartner(ctx);
        const body = zAsk.parse(req.body ?? {});
        await assertAiEnabled(ctx);
        const r = await runAssistant(ctx, body);
        const saved = await saveConversation(ctx, r);
        return { status: 200, body: { data: askDto(saved, r), meta: ctx.meta({ as_of: saved.at, freshness: "fresh", completeness: r.status === "insufficient_data" ? "partial" : "complete", warnings: demoWarnings(ctx) }) } };
      },
      { required: true }
    )
  );

  app.get("/api/v1/portal/ai/conversations", async (req, reply) => {
    const ctx = req.ctx;
    const me = await guardPortalQuery(ctx, req.query);
    const qy = zListQuery.parse(req.query ?? {});
    const rows = await ctx.q("SELECT * FROM ai_conversations WHERE principal_id = $1 AND principal_kind = 'partner' AND partner_scope = $2 ORDER BY created_at DESC LIMIT 200", [ctx.member.id, me.id]);
    const epoch = await aclEpoch(ctx);
    const { items, page } = pageOf(rows.map((r) => convDto(r, epoch)), qy.cursor, qy.limit ?? 20, `pai:${ctx.member.id}`);
    return sendOk(reply, items, ctx.meta({ as_of: ctx.nowIso() }), { page });
  });

  app.get("/api/v1/portal/ai/conversations/:id", async (req, reply) => {
    const ctx = req.ctx;
    const me = portalPartner(ctx);
    const { id } = req.params as { id: string };
    const row = (await ctx.q("SELECT * FROM ai_conversations WHERE id = $1", [id]))[0];
    if (!row || row.principal_id !== ctx.member.id || row.partner_scope !== me.id) {
      await auditDenied(ctx, "ai_conversation", id, "Đối tác truy cập hội thoại AI không thuộc mình");
      throw new DomainError("NOT_FOUND");
    }
    return sendOk(reply, convDto(row, await aclEpoch(ctx)), ctx.meta({ as_of: iso(row.created_at) }));
  });
}
