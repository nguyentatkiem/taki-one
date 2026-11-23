/**
 * G3 · M12 Pipeline bán hàng, M13/M36 Chi tiết cơ hội: danh sách/board, tạo, chi tiết, sửa (expected_version), chuyển giai đoạn.
 * - Quyền bản ghi CHỈ qua lib/access.ts: danh sách/đếm/tổng tiền tính trên bản ghi đọc được; ngoài phạm vi → 404.
 * - PATCH không nhận giai đoạn/trạng thái/giá trị chốt/tiền thu (đặc tả mục 16); đổi giai đoạn qua POST /transition (máy chủ kiểm missingCriteria, AC08).
 * - Sửa đồng thời: 409 VERSION_CONFLICT kèm bản mới nhất, không ghi đè im lặng (AC09).
 * - Cảnh báo lâu ngày chỉ là cảnh báo: KHÔNG tự đổi cơ hội thành mất (đặc tả mục 9).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ACTIVITY_KIND_LABELS, APPROVAL_STATUS_LABELS, DomainError, zDate, zId, zIsoTime, zMoney, zVersion } from "@taki/contracts";
import { fold, missingCriteria, newId } from "@taki/domain";
import { dateStr, iso, money, pageOf, pickSort, sendOk, sortRows } from "../../http";
import { activityVisibilitySql, customerVisibilitySql, opportunityVisibilitySql, requireCustomer, requireOpportunity } from "../../lib/access";
import { actorOf, membersLite } from "../../lib/common";
import { createOpportunity, opportunityFacts } from "../../lib/crm";
import { withIdempotency } from "../../lib/idempotency";
import { notify } from "../../lib/notify";
import type { Ctx } from "../../context";
import {
  audienceOf, criteriaView, customerNames, daysSince, factsOf, firstOpenStage, liteOf, loadCollections, loadPipelines, loadQuoteVersions, loadStages, periodOf, productNames, quoteStatusLabel,
  risksOf, stageView, statusLabel, sumMoney, versionConflict, weighted, type StageRow
} from "./g3-shared";

function canListOpportunities(ctx: Ctx): boolean {
  return ctx.has("opportunity.read") || ctx.scope === "shared_only" || ctx.extraScopes.includes("handoff");
}

/** Pipeline mặc định theo đội của người xem (Sales khoá học → B2C, còn lại → B2B), sau đó pipeline có nhiều cơ hội đọc được nhất. */
async function defaultPipelineId(ctx: Ctx, pipelines: { id: string; kind: string }[]): Promise<string | null> {
  if (!pipelines.length) return null;
  const team = ctx.member.team_id ? (await ctx.q<{ kind: string }>("SELECT kind FROM teams WHERE id = $1", [ctx.member.team_id]))[0] : undefined;
  const want = team?.kind === "sales_b2c" ? "b2c" : team?.kind === "sales_b2b" ? "b2b" : null;
  const byKind = want ? pipelines.find((p) => p.kind === want) : undefined;
  if (byKind) return byKind.id;
  const params: unknown[] = [];
  const vis = opportunityVisibilitySql(ctx, "o", params);
  const counts = await ctx.q<{ pipeline_id: string; n: number }>(`SELECT o.pipeline_id, count(*)::int AS n FROM opportunities o WHERE o.status = 'open' AND ${vis} GROUP BY o.pipeline_id ORDER BY n DESC`, params);
  return counts.find((c) => pipelines.some((p) => p.id === c.pipeline_id))?.pipeline_id ?? pipelines[0].id;
}

const zListQ = z.object({
  pipeline_id: z.string().max(80).optional(),
  owner: z.string().max(80).optional(),
  stage: z.string().max(80).optional(),
  status: z.enum(["open", "won", "lost", "all"]).optional(),
  q: z.string().max(200).optional(),
  view: z.enum(["board", "list"]).optional(),
  period: z.string().max(20).optional(),
  sort: z.string().max(40).optional(),
  cursor: z.string().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional()
});

const SORTS = ["code", "amount", "expected_close_date", "next_action_due_at", "stage_age_days", "age_days", "updated_at", "customer_name", "stage_position"] as const;

const zCreate = z.strictObject({
  customer_id: zId,
  pipeline_id: zId,
  name: z.string().trim().min(2, "Tên cơ hội tối thiểu 2 ký tự").max(200),
  product_interest: zId.nullable().optional(),
  amount: zMoney.nullable().optional(),
  expected_close_date: zDate.nullable().optional(),
  next_action: z.string().trim().max(300).nullable().optional(),
  next_action_due_at: zIsoTime.nullable().optional(),
  contact_id: zId.nullable().optional(),
  account_id: zId.nullable().optional(),
  owner_id: zId.nullable().optional(),
  need: z.string().trim().max(2000).nullable().optional()
});

/** Trường không được sửa qua PATCH: giai đoạn, trạng thái, giá trị chốt, tiền thu, bằng chứng (đi qua command riêng hoặc nguồn tài chính). */
const PATCH_FORBIDDEN: Record<string, string> = {
  stage_id: "Đổi giai đoạn qua lệnh chuyển giai đoạn (POST /transition)",
  stage: "Đổi giai đoạn qua lệnh chuyển giai đoạn (POST /transition)",
  status: "Đổi trạng thái qua lệnh chốt hoặc mở lại",
  agreed_amount: "Giá trị chốt ghi khi chốt thắng (POST /close)",
  closed_at: "Ngày chốt ghi khi chốt (POST /close)",
  close_reason_code: "Lý do mất ghi khi chốt mất (POST /close)",
  won_evidence: "Bằng chứng thắng đi qua yêu cầu duyệt",
  net_received: "Tiền thực thu chỉ đọc từ hệ thống tài chính",
  gross_received: "Tiền thực thu chỉ đọc từ hệ thống tài chính",
  refunded: "Tiền hoàn chỉ đọc từ hệ thống tài chính",
  paid_amount: "Tiền thực thu chỉ đọc từ hệ thống tài chính",
  payment_status: "Trạng thái thanh toán chỉ đọc từ hệ thống tài chính",
  currency: "Không đổi tiền tệ của cơ hội đang có giá trị"
};

const zPatch = z.strictObject({
  expected_version: zVersion,
  name: z.string().trim().min(2).max(200).optional(),
  product_interest: zId.nullable().optional(),
  need: z.string().trim().max(2000).nullable().optional(),
  amount: zMoney.nullable().optional(),
  expected_close_date: zDate.nullable().optional(),
  next_action: z.string().trim().min(2, "Bước tiếp tối thiểu 2 ký tự").max(300).optional(),
  next_action_due_at: zIsoTime.optional(),
  contact_id: zId.nullable().optional(),
  decision_maker_contact_id: zId.nullable().optional(),
  decision_maker_state: z.enum(["known", "unknown_declared"]).nullable().optional(),
  owner_id: zId.optional(),
  reason: z.string().trim().max(500).optional()
});

const zTransition = z.strictObject({ to_stage_id: zId, expected_version: zVersion, note: z.string().trim().max(500).optional() });

/** Liên hệ thuộc khách hàng (trực tiếp hoặc qua doanh nghiệp của khách). */
async function contactBelongs(ctx: Ctx, customerId: string, contactId: string): Promise<boolean> {
  const r = await ctx.q(
    `SELECT 1 FROM contacts ct WHERE ct.id = $2 AND ct.merged_into_id IS NULL AND (ct.customer_id = $1 OR EXISTS (SELECT 1 FROM account_contacts ac JOIN accounts a ON a.id = ac.account_id WHERE ac.contact_id = ct.id AND a.customer_id = $1)
       OR EXISTS (SELECT 1 FROM customers c WHERE c.id = $1 AND c.contact_id = ct.id)) LIMIT 1`,
    [customerId, contactId]
  );
  return r.length > 0;
}

/** Đổi người phụ trách: trưởng nhóm trong đội mình phụ trách, giám đốc toàn doanh nghiệp. */
async function assertCanAssign(ctx: Ctx, ownerId: string) {
  if (ownerId === ctx.member.id) return;
  if (!ctx.has("lead.assign")) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền giao cơ hội cho người khác", { context: { missing_permission: "lead.assign" } });
  const m = (await ctx.q<{ id: string; status: string; team_id: string | null }>("SELECT id, status, team_id FROM members WHERE id = $1", [ownerId]))[0];
  if (!m) throw new DomainError("VALIDATION_FAILED", "Người phụ trách không hợp lệ", { fieldErrors: { owner_id: "Không hợp lệ" } });
  if (m.status === "left" || m.status === "locked") throw new DomainError("MEMBER_INACTIVE", "Người phụ trách đã nghỉ việc hoặc bị khoá", { fieldErrors: { owner_id: "Không còn hoạt động" } });
  if (ctx.scope === "team") {
    const inTeam = await ctx.q("SELECT 1 FROM team_memberships WHERE member_id = $1 AND team_id = ANY($2) LIMIT 1", [ownerId, ctx.ledTeamIds]);
    if (!inTeam.length && !(m.team_id && ctx.ledTeamIds.includes(m.team_id))) throw new DomainError("SCOPE_DENIED", "Chỉ giao cơ hội cho thành viên đội bạn phụ trách");
  } else if (ctx.scope !== "tenant") throw new DomainError("SCOPE_DENIED", "Bạn không có quyền giao cơ hội cho người khác");
}

function assertFutureDue(ctx: Ctx, due: string, field = "next_action_due_at") {
  if (Date.parse(due) < ctx.now().getTime() - 60_000) throw new DomainError("VALIDATION_FAILED", "Hạn bước tiếp phải ở thời điểm sau hiện tại", { fieldErrors: { [field]: "Hạn đã qua" } });
}

export async function registerOpportunityRoutes(app: FastifyInstance) {
  /** M12: board/danh sách theo pipeline; tổng theo cột chỉ trên bản ghi đọc được. */
  app.get("/api/v1/opportunities", async (req, reply) => {
    const ctx = req.ctx;
    if (!canListOpportunities(ctx)) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền xem pipeline");
    const f = zListQ.parse(req.query ?? {});
    const pipelines = await loadPipelines(ctx);
    const pipelineId = f.pipeline_id && f.pipeline_id !== "default" ? f.pipeline_id : await defaultPipelineId(ctx, pipelines);
    const pipeline = pipelines.find((p) => p.id === pipelineId);
    if (!pipeline) throw new DomainError("NOT_FOUND", "Không thấy pipeline");
    const period = periodOf(ctx, f.period);
    const stages = await loadStages(ctx, [pipeline.id]);
    const params: unknown[] = [pipeline.id];
    const where = ["o.pipeline_id = $1", "o.is_test = false", opportunityVisibilitySql(ctx, "o", params)];
    if (f.owner) {
      params.push(f.owner === "me" ? ctx.member.id : f.owner);
      where.push(`o.owner_id = $${params.length}`);
    }
    if (f.stage) {
      params.push(f.stage);
      where.push(`o.stage_id = $${params.length}`);
    }
    if (f.q?.trim()) {
      params.push(`%${fold(f.q)}%`);
      where.push(`o.search_text LIKE $${params.length}`);
    }
    const status = f.status ?? "all";
    if (status !== "all") {
      params.push(status);
      where.push(`o.status = $${params.length}`);
    }
    const raw = await ctx.q<any>(`SELECT o.* FROM opportunities o WHERE ${where.join(" AND ")}`, params);
    // Kỳ: cơ hội đóng lọc theo ngày đóng; cơ hội mở lọc theo ngày dự kiến chốt khi chọn kỳ cụ thể
    const rows = raw.filter((o) => {
      if (o.status === "open") {
        if (!period.openFilter) return true;
        const d = dateStr(o.expected_close_date);
        return d !== null && d >= period.fromDate && d < period.toDate;
      }
      const c = iso(o.closed_at);
      return c !== null && c >= period.from && c < period.to;
    });
    const ids = rows.map((r) => r.id);
    // Tuần tự (PGlite một kết nối)
    const members = await membersLite(ctx, rows.map((r) => r.owner_id));
    const customers = await customerNames(ctx, rows.map((r) => r.customer_id));
    const products = await productNames(ctx, rows.map((r) => r.product_interest));
    const quotes = await loadQuoteVersions(ctx, ids);
    const today = ctx.today();
    const nowIso = ctx.nowIso();
    const stageById = new Map(stages.map((s) => [s.id, s]));
    const openStages = stages.filter((s) => s.active && !s.is_won && !s.is_lost);
    const items = rows.map((o) => {
      const st = stageById.get(o.stage_id);
      const facts = factsOf(o, quotes, today);
      const myQuotes = quotes.filter((q) => q.opportunity_id === o.id);
      const pending = myQuotes.find((q) => q.status === "pending_approval");
      const latest = [...myQuotes].sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""))[myQuotes.length - 1];
      const nextStage = st && o.status === "open" ? openStages.find((s) => s.position > st.position) ?? null : null;
      const gates: Record<string, { key: string; label: string }[]> = {};
      if (o.status === "open") for (const s of stages.filter((x) => x.active && !x.is_lost)) if (s.id !== o.stage_id) gates[s.id] = missingCriteria(s.entry_criteria, facts);
      const display = o.status === "won" ? { key: "won", label: "Đã chốt", tone: "success" } : o.status === "lost" ? { key: "lost", label: "Mất", tone: "danger" } : pending ? { key: "pending_approval", label: "Chờ duyệt", tone: "warning" } : { key: "open", label: "Đang xử lý", tone: "info" };
      const cust = customers.get(o.customer_id);
      const prod = products.get(o.product_interest);
      return {
        id: o.id, code: o.code, name: o.name, status: o.status, status_label: statusLabel(o.status), display_status: display, version: Number(o.version),
        customer: cust ? { id: cust.id, code: cust.code, display_name: cust.display_name, kind: cust.kind } : null, customer_name: cust?.display_name ?? null,
        product: prod ? { id: prod.id, name: prod.name } : null,
        amount: money(o.amount), agreed_amount: money(o.agreed_amount), currency: o.currency, probability: st?.probability ?? null, weighted_amount: o.status === "open" ? weighted(money(o.amount), st?.probability) : null,
        expected_close_date: dateStr(o.expected_close_date), closed_at: iso(o.closed_at), close_reason_code: o.close_reason_code ?? null,
        stage_id: o.stage_id, stage_name: st?.name ?? null, stage_position: st?.position ?? null, stage_age_days: daysSince(iso(o.stage_entered_at), nowIso), age_days: daysSince(iso(o.created_at), nowIso),
        next_action: o.next_action ?? null, next_action_due_at: iso(o.next_action_due_at), owner: liteOf(members, o.owner_id), team_id: o.team_id ?? null,
        risks: risksOf(ctx, o), quote: latest ? { quote_id: latest.quote_id, code: latest.quote_code, version_no: latest.version_no, status: latest.status, status_label: quoteStatusLabel(latest.status), pending_version_no: pending?.version_no ?? null } : null,
        next_stage: nextStage ? { id: nextStage.id, name: nextStage.name, missing: gates[nextStage.id] ?? [] } : null, gates,
        updated_at: iso(o.updated_at)
      };
    });
    const totals = {
      open_count: items.filter((i) => i.status === "open").length,
      open_amount: sumMoney(items.filter((i) => i.status === "open").map((i) => i.amount)),
      weighted_amount: sumMoney(items.filter((i) => i.status === "open").map((i) => i.weighted_amount)),
      won_count: items.filter((i) => i.status === "won").length,
      won_amount: sumMoney(items.filter((i) => i.status === "won").map((i) => i.agreed_amount)),
      lost_count: items.filter((i) => i.status === "lost").length,
      missing_amount_count: items.filter((i) => i.status === "open" && i.amount === null).length,
      currency: ctx.setting("default_currency", "VND")
    };
    const ownerMap = await membersLite(ctx, raw.map((r) => r.owner_id));
    const owners = [...ownerMap.values()].map((m) => liteOf(ownerMap, m.id)).sort((a, b) => (a!.display_name ?? "").localeCompare(b!.display_name ?? "", "vi"));
    const meta = ctx.meta({
      as_of: nowIso, freshness: "fresh", completeness: "complete", definition_version: "pipeline_board_v1",
      warnings: [period.key === "current" ? "Cột Thắng/Mất chỉ gồm cơ hội đóng trong tháng hiện tại" : `Cơ hội mở lọc theo ngày dự kiến chốt, cơ hội đóng theo ngày đóng trong kỳ ${period.label}`, "Tổng tiền là giá trị kỳ vọng trước thuế, chỉ trên cơ hội bạn được xem"].concat(totals.missing_amount_count ? [`${totals.missing_amount_count} cơ hội mở chưa có giá trị (không tính là 0)`] : [])
    });
    const head = { pipeline: { id: pipeline.id, name: pipeline.name, kind: pipeline.kind, code: pipeline.code, require_next_action: pipeline.require_next_action, config_version: pipeline.config_version }, pipelines: pipelines.map((p) => ({ id: p.id, name: p.name, kind: p.kind, code: p.code })), period: { key: period.key, label: period.label, from: period.fromDate, to: period.toDate }, owners, totals };
    if ((f.view ?? "board") === "list") {
      const sort = pickSort(f.sort, SORTS, "expected_close_date", "asc");
      const sorted = sortRows(items as any[], sort.key, sort.dir);
      const { items: pageItems, page } = pageOf(sorted, f.cursor, f.limit ?? 50, `g3list:${ctx.member.id}:${pipeline.id}:${f.owner ?? ""}:${f.stage ?? ""}:${status}:${f.q ?? ""}:${period.key}:${sort.key}:${sort.dir}`);
      return sendOk(reply, { ...head, view: "list", rows: pageItems, sort: `${sort.dir === "desc" ? "-" : ""}${sort.key}` }, meta, { page });
    }
    const columnStages: StageRow[] = [...stages.filter((s) => s.active), ...stages.filter((s) => !s.active && items.some((i) => i.stage_id === s.id))];
    const columns = columnStages.map((s) => {
      const list = items.filter((i) => i.stage_id === s.id);
      list.sort((a, b) => (a.status === "open" ? (a.next_action_due_at ?? "9999").localeCompare(b.next_action_due_at ?? "9999") : (b.closed_at ?? "").localeCompare(a.closed_at ?? "")));
      return {
        ...stageView(s),
        count: list.length,
        total_amount: sumMoney(list.map((i) => (s.is_won ? i.agreed_amount : i.amount))),
        weighted_amount: s.is_won || s.is_lost ? null : sumMoney(list.map((i) => i.weighted_amount)),
        items: list
      };
    });
    return sendOk(reply, { ...head, view: "board", columns }, meta);
  });

  /** Lựa chọn cho form tạo cơ hội: pipeline, sản phẩm, khách đọc được (tìm theo tên/mã), người nhận được giao. */
  app.get("/api/v1/opportunities/options", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("opportunity.edit");
    const f = z.object({ q: z.string().max(100).optional(), customer_id: z.string().max(80).optional() }).parse(req.query ?? {});
    const pipelines = await loadPipelines(ctx);
    const stages = await loadStages(ctx, pipelines.map((p) => p.id));
    const products = await ctx.q<any>("SELECT p.id, p.name, p.sku, p.segment, pp.price::text AS price, pp.currency FROM products p LEFT JOIN product_prices pp ON pp.product_id = p.id AND pp.status = 'active' WHERE p.active ORDER BY p.name");
    let customers: any[] = [];
    if (ctx.has("customer.read") && (f.q?.trim() || f.customer_id)) {
      const params: unknown[] = [];
      const vis = customerVisibilitySql(ctx, "c", params);
      let cond: string;
      if (f.customer_id) {
        params.push(f.customer_id);
        cond = `c.id = $${params.length}`;
      } else {
        params.push(`%${fold(f.q!)}%`);
        cond = `c.search_text LIKE $${params.length}`;
      }
      customers = await ctx.q<any>(`SELECT c.id, c.code, c.display_name, c.kind, c.account_id, c.team_id FROM customers c WHERE c.merged_into_id IS NULL AND c.is_test = false AND ${cond} AND ${vis} ORDER BY c.display_name LIMIT 20`, params);
      const cids = customers.map((c) => c.id);
      const contacts = cids.length
        ? await ctx.q<any>(
            `SELECT DISTINCT ct.id, ct.display_name, ct.title, COALESCE(ct.customer_id, a.customer_id, c2.id) AS customer_id FROM contacts ct
               LEFT JOIN account_contacts ac ON ac.contact_id = ct.id LEFT JOIN accounts a ON a.id = ac.account_id LEFT JOIN customers c2 ON c2.contact_id = ct.id
              WHERE ct.merged_into_id IS NULL AND (ct.customer_id = ANY($1) OR a.customer_id = ANY($1) OR c2.id = ANY($1))`,
            [cids]
          )
        : [];
      customers = customers.map((c) => ({ id: c.id, code: c.code, display_name: c.display_name, kind: c.kind, account_id: c.account_id, contacts: contacts.filter((x) => x.customer_id === c.id).map((x) => ({ id: x.id, display_name: x.display_name, title: x.title })) }));
    }
    let assignees: any[] = [];
    if (ctx.has("lead.assign")) {
      const rows = ctx.scope === "tenant"
        ? await ctx.q<any>("SELECT m.id FROM members m JOIN memberships ms ON ms.member_id = m.id WHERE m.status IN ('active','on_leave') AND ms.status = 'active' AND (ms.roles && ARRAY['sales','team_lead','sales_director']::text[])")
        : await ctx.q<any>("SELECT DISTINCT tm.member_id AS id FROM team_memberships tm JOIN members m ON m.id = tm.member_id WHERE tm.team_id = ANY($1) AND m.status IN ('active','on_leave')", [ctx.ledTeamIds]);
      const map = await membersLite(ctx, rows.map((r) => r.id));
      assignees = [...map.values()].map((m) => liteOf(map, m.id));
    }
    return sendOk(reply, {
      pipelines: pipelines.map((p) => ({ id: p.id, name: p.name, kind: p.kind, require_next_action: p.require_next_action, first_stage: (() => { const s = firstOpenStage(stages.filter((x) => x.pipeline_id === p.id)); return s ? { id: s.id, name: s.name } : null; })() })),
      products: products.map((p) => ({ id: p.id, name: p.name, sku: p.sku, segment: p.segment, price: money(p.price), currency: p.currency ?? "VND" })),
      customers,
      assignees,
      me: { id: ctx.member.id, display_name: ctx.member.display_name },
      can_assign: ctx.has("lead.assign"),
      can_search_customers: ctx.has("customer.read")
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Tạo cơ hội (M12 nút Tạo cơ hội; G2 dùng từ hồ sơ khách). Bắt buộc bước tiếp có hạn khi pipeline yêu cầu. */
  app.post("/api/v1/opportunities", async (req, reply) =>
    withIdempotency(req, reply, "POST /opportunities", async () => {
      const ctx = req.ctx;
      ctx.require("opportunity.edit");
      const b = zCreate.parse(req.body ?? {});
      const cust = await requireCustomer(ctx, b.customer_id, "read");
      const pl = (await ctx.q<{ id: string; active: boolean; require_next_action: boolean }>("SELECT id, active, require_next_action FROM pipelines WHERE id = $1", [b.pipeline_id]))[0];
      if (!pl || !pl.active) throw new DomainError("VALIDATION_FAILED", "Pipeline không hợp lệ", { fieldErrors: { pipeline_id: "Không hợp lệ" } });
      if (b.product_interest) {
        const p = (await ctx.q("SELECT 1 FROM products WHERE id = $1 AND active", [b.product_interest]))[0];
        if (!p) throw new DomainError("VALIDATION_FAILED", "Sản phẩm không hợp lệ", { fieldErrors: { product_interest: "Không hợp lệ" } });
      }
      if (b.contact_id && !(await contactBelongs(ctx, b.customer_id, b.contact_id))) throw new DomainError("VALIDATION_FAILED", "Người liên hệ không thuộc khách hàng này", { fieldErrors: { contact_id: "Không thuộc khách hàng" } });
      if (b.account_id) {
        const a = (await ctx.q("SELECT 1 FROM accounts WHERE id = $1 AND customer_id = $2", [b.account_id, b.customer_id]))[0];
        if (!a) throw new DomainError("VALIDATION_FAILED", "Doanh nghiệp không thuộc khách hàng này", { fieldErrors: { account_id: "Không thuộc khách hàng" } });
      }
      const ownerId = b.owner_id ?? ctx.member.id;
      await assertCanAssign(ctx, ownerId);
      if (pl.require_next_action && (!b.next_action?.trim() || !b.next_action_due_at)) throw new DomainError("VALIDATION_FAILED", "Cơ hội đang mở phải có bước tiếp và hạn thực hiện", { fieldErrors: { ...(!b.next_action?.trim() ? { next_action: "Bắt buộc" } : {}), ...(!b.next_action_due_at ? { next_action_due_at: "Bắt buộc" } : {}) } });
      if (b.next_action_due_at) assertFutureDue(ctx, b.next_action_due_at);
      const created = await ctx.tx(async (q) => {
        const r = await createOpportunity(q, actorOf(ctx), {
          customer_id: b.customer_id, contact_id: b.contact_id ?? (cust.row.kind === "person" ? cust.row.contact_id : null), account_id: b.account_id ?? cust.row.account_id ?? null, pipeline_id: b.pipeline_id, owner_id: ownerId,
          name: b.name, product_interest: b.product_interest ?? null, need: b.need ?? null, amount: b.amount ?? null, currency: ctx.setting("default_currency", "VND"), expected_close_date: b.expected_close_date ?? null,
          next_action: b.next_action ?? null, next_action_due_at: b.next_action_due_at ?? null
        });
        await ctx.audit(q, { action: "opportunity.create", object_type: "opportunity", object_id: r.id, summary: `Tạo cơ hội ${r.code} cho ${cust.row.display_name}`, after: { pipeline_id: b.pipeline_id, stage_id: r.stage_id, amount: b.amount ?? null, owner_id: ownerId } });
        if (ownerId !== ctx.member.id) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [ownerId], kind: "opportunity.assigned", title: `Bạn được giao cơ hội ${r.code}`, body: `${b.name} · ${cust.row.display_name}`, link: `/opportunities/${r.id}`, object_type: "opportunity", object_id: r.id, actor_member_id: ctx.member.id, at: ctx.nowIso() });
        return r;
      });
      ctx.emit({ to: [...new Set([ownerId, ctx.member.id])], type: "opportunity.updated", data: { id: created.id } });
      return { status: 201, body: { data: { id: created.id, code: created.code, stage_id: created.stage_id, version: 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** M13/M36: chi tiết cơ hội (khách, sản phẩm, giá trị trước thuế, người quyết định, nhu cầu, tiêu chí, rủi ro, báo giá, lịch sử, hoạt động, thanh toán chỉ đọc). */
  app.get("/api/v1/opportunities/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const acc = await requireOpportunity(ctx, id, "read");
    const o = acc.row;
    const detail = await buildDetail(ctx, o, acc.access);
    return sendOk(reply, detail, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: detail.collection === null ? "partial" : "complete", definition_version: "opportunity_detail_v1", ...(detail.collection === null ? { redacted_fields: ["collection"] } : {}) }));
  });

  /** Sửa cơ hội với expected_version. Không sửa giai đoạn, trạng thái, giá trị chốt hay tiền thu. */
  app.patch("/api/v1/opportunities/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /opportunities/:id", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = (req.body ?? {}) as Record<string, unknown>;
      const forbidden = Object.keys(body).filter((k) => k in PATCH_FORBIDDEN);
      if (forbidden.length) throw new DomainError("VALIDATION_FAILED", "Không sửa trực tiếp giai đoạn, trạng thái, giá trị chốt hoặc tiền thu; dùng lệnh chuyển giai đoạn, chốt hoặc nguồn tài chính", { fieldErrors: Object.fromEntries(forbidden.map((k) => [k, PATCH_FORBIDDEN[k]])) });
      const b = zPatch.parse(body);
      ctx.require("opportunity.edit");
      const { row } = await requireOpportunity(ctx, id, "edit");
      if (Number(row.version) !== Number(b.expected_version)) throw versionConflict(row);
      if (row.status !== "open") throw new DomainError("CONFLICT", "Cơ hội đã đóng; mở lại (cần quyền và lý do) trước khi sửa", { context: { status: row.status } });
      const pl = (await ctx.q<{ require_next_action: boolean }>("SELECT require_next_action FROM pipelines WHERE id = $1", [row.pipeline_id]))[0];
      const set: Record<string, unknown> = {};
      const changed: string[] = [];
      const put = (k: string, v: unknown, cur: unknown) => {
        const norm = (x: unknown) => (x === undefined ? null : x instanceof Date ? x.toISOString() : x);
        if (String(norm(v)) !== String(norm(cur))) {
          set[k] = v;
          changed.push(k);
        }
      };
      if (b.name !== undefined) put("name", b.name, row.name);
      if (b.product_interest !== undefined) {
        if (b.product_interest && !(await ctx.q("SELECT 1 FROM products WHERE id = $1 AND active", [b.product_interest])).length) throw new DomainError("VALIDATION_FAILED", "Sản phẩm không hợp lệ", { fieldErrors: { product_interest: "Không hợp lệ" } });
        put("product_interest", b.product_interest, row.product_interest);
      }
      if (b.need !== undefined) put("need", b.need?.trim() ? b.need.trim() : null, row.need);
      if (b.amount !== undefined) put("amount", b.amount, money(row.amount));
      if (b.expected_close_date !== undefined) put("expected_close_date", b.expected_close_date, dateStr(row.expected_close_date));
      if (b.next_action !== undefined) put("next_action", b.next_action, row.next_action);
      if (b.next_action_due_at !== undefined) {
        const cur = iso(row.next_action_due_at);
        if (new Date(b.next_action_due_at).toISOString() !== cur) {
          assertFutureDue(ctx, b.next_action_due_at);
          set.next_action_due_at = new Date(b.next_action_due_at).toISOString();
          changed.push("next_action_due_at");
        }
      }
      if (b.contact_id !== undefined) {
        if (b.contact_id && !(await contactBelongs(ctx, row.customer_id, b.contact_id))) throw new DomainError("VALIDATION_FAILED", "Người liên hệ không thuộc khách hàng này", { fieldErrors: { contact_id: "Không thuộc khách hàng" } });
        put("contact_id", b.contact_id, row.contact_id);
      }
      if (b.decision_maker_contact_id !== undefined || b.decision_maker_state !== undefined) {
        let dmId = b.decision_maker_contact_id !== undefined ? b.decision_maker_contact_id : row.decision_maker_contact_id;
        let dmState = b.decision_maker_state !== undefined ? b.decision_maker_state : row.decision_maker_state;
        if (b.decision_maker_contact_id) dmState = "known";
        if (b.decision_maker_state === "unknown_declared") dmId = null;
        if (dmId && !(await contactBelongs(ctx, row.customer_id, dmId))) throw new DomainError("VALIDATION_FAILED", "Người quyết định không thuộc khách hàng này", { fieldErrors: { decision_maker_contact_id: "Không thuộc khách hàng" } });
        if (!dmId && dmState === "known") dmState = null;
        put("decision_maker_contact_id", dmId, row.decision_maker_contact_id);
        put("decision_maker_state", dmState, row.decision_maker_state);
      }
      let ownerChange: { from: string; to: string; team_id: string | null } | null = null;
      if (b.owner_id !== undefined && b.owner_id !== row.owner_id) {
        await assertCanAssign(ctx, b.owner_id);
        if (!b.reason || b.reason.length < 5) throw new DomainError("VALIDATION_FAILED", "Đổi người phụ trách cần lý do tối thiểu 5 ký tự", { fieldErrors: { reason: "Bắt buộc" } });
        const t = (await ctx.q<{ team_id: string | null }>("SELECT team_id FROM members WHERE id = $1", [b.owner_id]))[0];
        ownerChange = { from: row.owner_id, to: b.owner_id, team_id: t?.team_id ?? row.team_id };
        set.owner_id = b.owner_id;
        set.team_id = ownerChange.team_id;
        changed.push("owner_id");
      }
      const nextAction = (set.next_action ?? row.next_action) as string | null;
      const nextDue = set.next_action_due_at ?? row.next_action_due_at;
      if (pl?.require_next_action && (!nextAction?.trim() || !nextDue)) throw new DomainError("VALIDATION_FAILED", "Cơ hội đang mở phải có bước tiếp và hạn thực hiện", { fieldErrors: { next_action: "Bắt buộc", next_action_due_at: "Bắt buộc" } });
      if (!changed.length) return { status: 200, body: { data: { id, version: Number(row.version), changed: [] }, meta: ctx.meta() } };
      const cust = (await ctx.q<{ display_name: string }>("SELECT display_name FROM customers WHERE id = $1", [row.customer_id]))[0];
      const audience = await audienceOf(ctx, { owner_id: (set.owner_id as string) ?? row.owner_id, team_id: (set.team_id as string | null) ?? row.team_id });
      if (ownerChange) audience.push(ownerChange.from);
      const now = ctx.nowIso();
      const updated = await ctx.tx(async (q) => {
        const cols = Object.keys(set);
        const params: unknown[] = [id, b.expected_version, now, fold(`${row.code} ${(set.name as string) ?? row.name} ${cust?.display_name ?? ""}`)];
        const assigns = cols.map((c) => {
          params.push(set[c]);
          return `${c} = $${params.length}`;
        });
        const r = await q.query<any>(`UPDATE opportunities SET ${assigns.join(", ")}, search_text = $4, updated_at = $3, version = version + 1 WHERE id = $1 AND version = $2 RETURNING *`, params);
        if (!r.rows[0]) {
          const cur = (await q.query<any>("SELECT * FROM opportunities WHERE id = $1", [id])).rows[0];
          throw versionConflict(cur);
        }
        const before = Object.fromEntries(changed.map((k) => [k, k === "amount" ? money(row[k]) : k === "expected_close_date" ? dateStr(row[k]) : k === "next_action_due_at" ? iso(row[k]) : row[k] ?? null]));
        const after = Object.fromEntries(changed.map((k) => [k, set[k] ?? null]));
        await ctx.audit(q, { action: ownerChange ? "opportunity.reassign" : "opportunity.update", object_type: "opportunity", object_id: id, summary: `Cập nhật ${row.code}: ${changed.join(", ")}`, reason: b.reason ?? null, before, after });
        if (ownerChange) {
          await notify(q, { tenant_id: ctx.tenant.id, member_ids: [ownerChange.to], kind: "opportunity.assigned", title: `Bạn được giao cơ hội ${row.code}`, body: `${row.name} · ${cust?.display_name ?? ""}`, link: `/opportunities/${id}`, object_type: "opportunity", object_id: id, actor_member_id: ctx.member.id, at: now, dedupe_key: `opportunity.assigned:${id}:${Number(row.version) + 1}` });
          await ctx.outbox(q, { aggregate_type: "opportunity", aggregate_id: id, aggregate_version: Number(r.rows[0].version), type: "OpportunityOwnerChanged", payload: { opportunity_id: id, from_owner_id: ownerChange.from, to_owner_id: ownerChange.to, opportunity_version: Number(r.rows[0].version) } });
        }
        return r.rows[0];
      });
      ctx.emit({ to: [...new Set(audience)], type: "opportunity.updated", data: { id } });
      return { status: 200, body: { data: { id, version: Number(updated.version), changed }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Chuyển giai đoạn: máy chủ kiểm tiêu chí vào giai đoạn (422 STAGE_GATE_FAILED context.missing, AC08) và phiên bản (409). Thắng/Mất qua lệnh chốt. */
  app.post("/api/v1/opportunities/:id/transition", async (req, reply) =>
    withIdempotency(req, reply, "POST /opportunities/:id/transition", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const b = zTransition.parse(req.body ?? {});
      ctx.require("opportunity.edit");
      const { row } = await requireOpportunity(ctx, id, "edit");
      const stages = await loadStages(ctx, [row.pipeline_id]);
      const target = stages.find((s) => s.id === b.to_stage_id);
      if (!target || !target.active) throw new DomainError("VALIDATION_FAILED", "Giai đoạn không thuộc pipeline của cơ hội hoặc đã ngừng dùng", { fieldErrors: { to_stage_id: "Không hợp lệ" } });
      if (Number(row.version) !== Number(b.expected_version)) throw versionConflict(row);
      if (row.status !== "open") throw new DomainError("CONFLICT", "Cơ hội đã đóng; mở lại trước khi chuyển giai đoạn", { context: { status: row.status } });
      if (target.is_won || target.is_lost) throw new DomainError("CONFLICT", `Chuyển sang "${target.name}" phải qua màn chốt thắng hoặc chốt mất (M22)`, { context: { use_close: true, outcome: target.is_won ? "won" : "lost", close_url: `/opportunities/${id}/close?outcome=${target.is_won ? "won" : "lost"}` } });
      if (target.id === row.stage_id) throw new DomainError("VALIDATION_FAILED", "Cơ hội đang ở giai đoạn này", { fieldErrors: { to_stage_id: "Trùng giai đoạn hiện tại" } });
      const from = stages.find((s) => s.id === row.stage_id);
      const audience = await audienceOf(ctx, row);
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const cur = (await q.query<any>("SELECT * FROM opportunities WHERE id = $1", [id])).rows[0];
        if (Number(cur.version) !== Number(b.expected_version)) throw versionConflict(cur);
        const facts = await opportunityFacts(q, cur, ctx.today());
        const missing = missingCriteria(target.entry_criteria, facts);
        if (missing.length) throw new DomainError("STAGE_GATE_FAILED", `Chưa đủ điều kiện vào "${target.name}": ${missing.map((m) => m.label).join("; ")}`, { context: { missing, stage_id: target.id, stage_name: target.name, from_stage_id: cur.stage_id } });
        const r = await q.query<any>("UPDATE opportunities SET stage_id = $3, stage_entered_at = $4, updated_at = $4, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'open' RETURNING version", [id, b.expected_version, target.id, now]);
        if (!r.rows[0]) throw versionConflict((await q.query<any>("SELECT * FROM opportunities WHERE id = $1", [id])).rows[0]);
        const version = Number(r.rows[0].version);
        await q.query("INSERT INTO opportunity_stage_history (id, tenant_id, opportunity_id, from_stage_id, to_stage_id, amount, probability, changed_by, changed_at, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [newId("osh"), ctx.tenant.id, id, cur.stage_id, target.id, cur.amount, target.probability, ctx.member.id, now, b.note ?? null]);
        await ctx.outbox(q, { aggregate_type: "opportunity", aggregate_id: id, aggregate_version: version, type: "OpportunityStageChanged", payload: { opportunity_id: id, from_stage_id: cur.stage_id, to_stage_id: target.id, opportunity_version: version } });
        await ctx.audit(q, { action: "opportunity.transition", object_type: "opportunity", object_id: id, summary: `${row.code}: ${from?.name ?? cur.stage_id} → ${target.name}`, before: { stage_id: cur.stage_id }, after: { stage_id: target.id }, reason: b.note ?? null });
        return { version };
      });
      ctx.emit({ to: audience, type: "opportunity.updated", data: { id } });
      return { status: 200, body: { data: { id, from_stage_id: row.stage_id, stage_id: target.id, stage_name: target.name, version: out.version }, meta: ctx.meta() } };
    }, { required: true })
  );
}

/** Dựng chi tiết cơ hội (đọc ngoài transaction). */
export async function buildDetail(ctx: Ctx, o: Record<string, any>, access: string) {
  const nowIso = ctx.nowIso();
  const today = ctx.today();
  const allStages = await loadStages(ctx, [o.pipeline_id]);
  const stages = allStages.filter((s) => s.active || s.id === o.stage_id);
  const stageName = (sid: string | null) => allStages.find((s) => s.id === sid)?.name ?? null;
  const pipeline = (await ctx.q<any>("SELECT id, code, name, kind, require_next_action, config_version FROM pipelines WHERE id = $1", [o.pipeline_id]))[0];
  const cust = (await ctx.q<any>("SELECT id, code, display_name, kind, owner_id FROM customers WHERE id = $1", [o.customer_id]))[0];
  const contactIds = [o.contact_id, o.decision_maker_contact_id].filter(Boolean);
  const contacts = contactIds.length ? await ctx.q<any>("SELECT id, display_name, title FROM contacts WHERE id = ANY($1)", [contactIds]) : [];
  const product = o.product_interest ? (await productNames(ctx, [o.product_interest])).get(o.product_interest) ?? null : null;
  const quotes = await loadQuoteVersions(ctx, [o.id]);
  const facts = factsOf(o, quotes, today);
  const current = stages.find((s) => s.id === o.stage_id);
  const openStages = stages.filter((s) => s.active && !s.is_won && !s.is_lost);
  const nextStage = current && o.status === "open" ? openStages.find((s) => s.position > current.position) ?? stages.find((s) => s.is_won) ?? null : null;
  const history = await ctx.q<any>("SELECT id, from_stage_id, to_stage_id, amount::text AS amount, probability::text AS probability, changed_by, changed_at, note FROM opportunity_stage_history WHERE opportunity_id = $1 ORDER BY changed_at DESC, id DESC", [o.id]);
  const closures = await ctx.q<any>("SELECT id, outcome, amount::text AS amount, currency, reason_code, note, competitor, evidence, opportunity_version, closed_by, closed_at FROM opportunity_closures WHERE opportunity_id = $1 ORDER BY closed_at DESC, opportunity_version DESC", [o.id]);
  const reasons = await ctx.q<any>("SELECT code, label FROM loss_reasons");
  const reasonLabel = (c: string | null) => (c ? reasons.find((r) => r.code === c)?.label ?? c : null);
  const ap: unknown[] = [o.id];
  const activities = await ctx.q<any>(
    `SELECT a.id, a.kind, a.subject, a.body, a.status, a.start_at, a.end_at, a.due_at, a.done_at, a.outcome, a.outcome_note, a.next_step, a.owner_id, a.is_private, a.created_at
       FROM activities a WHERE a.opportunity_id = $1 AND ${activityVisibilitySql(ctx, "a", ap)} ORDER BY COALESCE(a.done_at, a.start_at, a.due_at, a.created_at) DESC LIMIT 12`,
    ap
  );
  const approvals = await ctx.q<any>("SELECT id, object_type, object_id, title, status, tier, requested_by, requested_at, approver_member_ids, decided_by, decided_at, summary, reason FROM approval_requests WHERE opportunity_id = $1 AND status IN ('pending','approved','rejected','changes_requested') ORDER BY requested_at DESC LIMIT 20", [o.id]);
  const memberIds = [o.owner_id, ...history.map((h) => h.changed_by), ...closures.map((c) => c.closed_by), ...activities.map((a) => a.owner_id), ...approvals.flatMap((a) => [a.requested_by, a.decided_by, ...(a.approver_member_ids ?? [])])];
  const members = await membersLite(ctx, memberIds);
  const collections = ctx.has("payment.read") ? await loadCollections(ctx, [o.id]) : null;
  const team = o.team_id ? (await ctx.q<any>("SELECT id, name FROM teams WHERE id = $1", [o.team_id]))[0] ?? null : null;

  // Cảnh báo lấy từ dữ liệu (báo giá chờ duyệt, hết hạn, chưa cấu hình thuế, bằng chứng chờ duyệt)
  const alerts: { tone: "warning" | "info" | "danger"; text: string; link?: string }[] = [];
  for (const q of quotes.filter((x) => x.status === "pending_approval")) {
    const apr = approvals.find((a) => a.object_type === "quote_version" && a.object_id === q.id && a.status === "pending");
    const who = apr ? (apr.approver_member_ids ?? []).map((m: string) => members.get(m)?.display_name).filter(Boolean).join(" hoặc ") : "";
    alerts.push({ tone: "warning", text: `Báo giá ${q.quote_code} v${q.version_no} chờ duyệt${q.discount_pct && q.discount_pct !== "0" ? ` giảm ${q.discount_pct}%` : ""}${who ? ` (người duyệt: ${who})` : ""}. Chưa được gửi bản này cho khách.`, link: `/quotes/${q.quote_id}` });
  }
  for (const q of quotes.filter((x) => (x.status === "approved" || x.status === "issued") && x.valid_until && x.valid_until < today)) alerts.push({ tone: "danger", text: `Báo giá ${q.quote_code} v${q.version_no} đã hết hạn ngày ${(q.valid_until ?? "").split("-").reverse().join("/")}.`, link: `/quotes/${q.quote_id}` });
  for (const q of quotes.filter((x) => x.tax_state === "not_configured" && !["superseded", "cancelled", "rejected"].includes(x.status))) alerts.push({ tone: "warning", text: `Báo giá ${q.quote_code} v${q.version_no} có sản phẩm chưa cấu hình thuế: chưa phát hành được bản thanh toán cuối.`, link: `/quotes/${q.quote_id}` });
  const pendingEvidence = approvals.find((a) => a.object_type === "won_evidence" && a.status === "pending");
  if (pendingEvidence) alerts.push({ tone: "info", text: "Bằng chứng thắng đang chờ trưởng nhóm duyệt. Chưa chốt thắng được cho tới khi duyệt.", link: `/approvals/${pendingEvidence.id}` });
  if (o.status === "won") alerts.push({ tone: "info", text: "Thắng không đồng nghĩa đã thu tiền: trạng thái thu tiền đọc từ hệ thống tài chính." });

  const timeline: { at: string; kind: string; title: string; detail: string | null; actor: string | null; tone: string; link?: string }[] = [];
  for (const a of activities) timeline.push({ at: iso(a.done_at ?? a.start_at ?? a.due_at ?? a.created_at)!, kind: "activity", title: `${ACTIVITY_KIND_LABELS[a.kind] ?? a.kind}: ${a.subject}`, detail: a.outcome_note ?? a.body ?? null, actor: members.get(a.owner_id)?.display_name ?? null, tone: a.status === "done" ? "success" : "info" });
  for (const q of quotes) timeline.push({ at: (q.submitted_at ?? q.created_at)!, kind: "quote", title: `Báo giá ${q.quote_code} · Phiên bản ${q.version_no}`, detail: `${quoteStatusLabel(q.status)}${q.discount_pct && q.discount_pct !== "0" ? ` · giảm ${q.discount_pct}%` : ""}${q.net_before_tax ? ` · ${Number(q.net_before_tax).toLocaleString("vi-VN")} đ trước thuế` : ""}`, actor: null, tone: q.status === "pending_approval" ? "warning" : q.status === "accepted" ? "success" : "info", link: `/quotes/${q.quote_id}` });
  for (const h of history) timeline.push({ at: iso(h.changed_at)!, kind: "stage", title: h.from_stage_id ? `Chuyển giai đoạn: ${stageName(h.from_stage_id) ?? h.from_stage_id} → ${stageName(h.to_stage_id) ?? h.to_stage_id}` : `Tạo cơ hội ở giai đoạn ${stageName(h.to_stage_id) ?? h.to_stage_id}`, detail: h.note ?? null, actor: members.get(h.changed_by)?.display_name ?? null, tone: "info" });
  for (const c of closures) timeline.push({ at: iso(c.closed_at)!, kind: "closure", title: c.outcome === "won" ? "Chốt thắng" : c.outcome === "lost" ? "Chốt mất" : "Mở lại cơ hội", detail: [c.outcome === "lost" ? reasonLabel(c.reason_code) : null, c.note].filter(Boolean).join(" · ") || null, actor: members.get(c.closed_by)?.display_name ?? null, tone: c.outcome === "won" ? "success" : c.outcome === "lost" ? "danger" : "warning" });
  timeline.sort((a, b) => b.at.localeCompare(a.at));

  const canEdit = access === "edit" && ctx.has("opportunity.edit");
  // Lần đóng bị mở lại sau đó thì không còn hiệu lực (báo cáo dùng lần đóng hợp lệ cuối)
  const ordered = [...closures].sort((a, b) => iso(a.closed_at)!.localeCompare(iso(b.closed_at)!) || a.opportunity_version - b.opportunity_version);
  const closureView = closures.map((c) => {
    const idx = ordered.findIndex((x) => x.id === c.id);
    const reopenedLater = c.outcome !== "reopened" && ordered.slice(idx + 1).some((x) => x.outcome === "reopened");
    return { id: c.id, outcome: c.outcome, amount: money(c.amount), currency: c.currency, reason_code: c.reason_code ?? null, reason_label: reasonLabel(c.reason_code), note: c.note ?? null, competitor: c.competitor ?? null, evidence: c.evidence ?? null, opportunity_version: Number(c.opportunity_version), closed_by: liteOf(members, c.closed_by), closed_at: iso(c.closed_at), valid: c.outcome !== "reopened" && !reopenedLater };
  });

  return {
    id: o.id, code: o.code, name: o.name, status: o.status, status_label: statusLabel(o.status), version: Number(o.version), currency: o.currency,
    amount: money(o.amount), agreed_amount: money(o.agreed_amount), expected_close_date: dateStr(o.expected_close_date), closed_at: iso(o.closed_at),
    close_reason_code: o.close_reason_code ?? null, close_reason_label: reasonLabel(o.close_reason_code), close_note: o.close_note ?? null, competitor: o.competitor ?? null,
    need: o.need ?? null, product_interest: o.product_interest ?? null, product,
    customer: cust ? { id: cust.id, code: cust.code, display_name: cust.display_name, kind: cust.kind } : null,
    contact: contacts.find((c) => c.id === o.contact_id) ?? null,
    decision_maker: contacts.find((c) => c.id === o.decision_maker_contact_id) ?? null, decision_maker_state: o.decision_maker_state ?? null,
    owner: liteOf(members, o.owner_id), team,
    pipeline: pipeline ? { id: pipeline.id, code: pipeline.code, name: pipeline.name, kind: pipeline.kind, require_next_action: pipeline.require_next_action, config_version: pipeline.config_version } : null,
    stages: stages.map((s) => ({ ...stageView(s), is_current: s.id === o.stage_id, missing: o.status === "open" && s.id !== o.stage_id && !s.is_lost ? missingCriteria(s.entry_criteria, facts) : [] })),
    stage: current ? { id: current.id, name: current.name, probability: current.probability, position: current.position, entered_at: iso(o.stage_entered_at), age_days: daysSince(iso(o.stage_entered_at), nowIso), is_won: current.is_won, is_lost: current.is_lost } : null,
    age_days: daysSince(iso(o.created_at), nowIso),
    next_action: o.next_action ?? null, next_action_due_at: iso(o.next_action_due_at),
    next_stage: nextStage ? { id: nextStage.id, name: nextStage.name, is_won: nextStage.is_won, criteria: criteriaView(nextStage.entry_criteria).map((c) => ({ ...c, ok: !missingCriteria([c.key], facts).length })) } : null,
    risks: risksOf(ctx, o),
    quotes: [...new Set(quotes.map((q) => q.quote_id))].map((qid) => {
      const vs = quotes.filter((q) => q.quote_id === qid);
      return { id: qid, code: vs[0].quote_code, current_version_id: vs[0].current_version_id, versions: vs.map((v) => ({ id: v.id, version_no: v.version_no, status: v.status, status_label: quoteStatusLabel(v.status), subtotal: v.subtotal, discount_total: v.discount_total, discount_pct: v.discount_pct, net_before_tax: v.net_before_tax, tax_state: v.tax_state, total: v.total, valid_until: v.valid_until, approval_tier: v.approval_tier, submitted_at: v.submitted_at, issued_at: v.issued_at, accepted_at: v.accepted_at })) };
    }),
    alerts,
    approvals: approvals.map((a) => ({ id: a.id, object_type: a.object_type, object_id: a.object_id, title: a.title, status: a.status, status_label: APPROVAL_STATUS_LABELS[a.status] ?? a.status, tier: a.tier, requested_by: liteOf(members, a.requested_by), requested_at: iso(a.requested_at), approvers: (a.approver_member_ids ?? []).map((m: string) => liteOf(members, m)).filter(Boolean), decided_by: liteOf(members, a.decided_by), decided_at: iso(a.decided_at), summary: a.summary ?? {} })),
    won_evidence: o.won_evidence ?? null,
    stage_history: history.map((h) => ({ id: h.id, from_stage_id: h.from_stage_id, from_stage_name: stageName(h.from_stage_id), to_stage_id: h.to_stage_id, to_stage_name: stageName(h.to_stage_id), amount: money(h.amount), probability: money(h.probability), changed_by: liteOf(members, h.changed_by), changed_at: iso(h.changed_at), note: h.note ?? null })),
    closures: closureView,
    activities: activities.map((a) => ({ id: a.id, kind: a.kind, kind_label: ACTIVITY_KIND_LABELS[a.kind] ?? a.kind, subject: a.subject, body: a.body ?? null, status: a.status, at: iso(a.done_at ?? a.start_at ?? a.due_at ?? a.created_at), outcome: a.outcome ?? null, outcome_note: a.outcome_note ?? null, next_step: a.next_step ?? null, owner: liteOf(members, a.owner_id), is_private: a.is_private })),
    timeline,
    collection: collections ? collections.get(o.id) ?? null : null,
    permissions: {
      edit: canEdit && o.status === "open",
      transition: canEdit && o.status === "open",
      close: canEdit && ctx.has("opportunity.close") && o.status === "open",
      reopen: access === "edit" && ctx.has("opportunity.reopen") && o.status !== "open",
      create_quote: canEdit && ctx.has("quote.create") && o.status === "open",
      request_won_evidence: canEdit && ctx.has("opportunity.close") && o.status === "open",
      assign: canEdit && ctx.has("lead.assign"),
      log_activity: ctx.has("activity.use") && access !== "none"
    },
    last_customer_reply_at: iso(o.last_customer_reply_at), last_activity_at: iso(o.last_activity_at), created_at: iso(o.created_at), updated_at: iso(o.updated_at),
    original_opportunity_id: o.original_opportunity_id ?? null, source_lead_id: o.source_lead_id ?? null
  };
}

export type OpportunityDetail = Awaited<ReturnType<typeof buildDetail>>;
