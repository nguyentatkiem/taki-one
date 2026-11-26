/**
 * G6 · M26 Dự báo doanh số.
 * - GET  /api/v1/forecast: pipeline có trọng số (xác suất quy ước của giai đoạn HIỆN TẠI), cam kết quản lý hiển thị RIÊNG (không cộng dồn),
 *   mục tiêu (sales_targets), rủi ro, danh sách snapshot đã chốt.
 * - POST /api/v1/forecast/snapshots (forecast.commit): chụp lines kèm xác suất tại thời điểm chụp; không có API sửa (đổi cấu hình giai đoạn sau đó không viết lại).
 * - GET  /api/v1/forecast/snapshots/:id: xem snapshot (dòng ngoài phạm vi hiện tại bị ẩn, chỉ trả số lượng).
 * - POST /api/v1/forecast/commits (forecast.commit): cam kết quản lý có người chốt + lý do.
 * Xác suất giai đoạn là cấu hình quy ước, KHÔNG phải dự đoán AI đã kiểm chứng.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zMoney } from "@taki/contracts";
import { D, dstr, newId } from "@taki/domain";
import type { Ctx } from "../../context";
import { iso, money, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { lite, membersLite } from "../../lib/common";
import { opportunityVisibilitySql } from "../../lib/access";
import {
  FORECAST_DEFINITION_VERSION, METRIC_DEFINITIONS, filtersOut, loadClosed, loadOpen, loadTargets, monthsOf, ownerCond, parseFilters, pushParam, resolveScope, revenueOf, salesTeamIds, targetFor, weightedLine, weightedOf,
  type OpenRow, type ReportFilters, type ReportScope
} from "./g6-common";

const REPORT_PERMS = ["report.self", "report.team", "report.org"] as const;

interface Line extends OpenRow { included: "in_period" | "slipped"; weighted: string | null }

/** Khoá phạm vi của snapshot/cam kết: (đội, người). */
export function commitKey(ctx: Ctx, scope: ReportScope): { team_id: string | null; owner_id: string | null } {
  if (scope.member) return { team_id: null, owner_id: scope.member };
  if (scope.team) return { team_id: scope.team, owner_id: null };
  if (scope.level === "self") return { team_id: null, owner_id: ctx.member.id };
  if (scope.level === "team" && (scope.teamIds ?? []).length === 1) return { team_id: scope.teamIds![0], owner_id: null };
  return { team_id: null, owner_id: null };
}

/** Snapshot đọc được: toàn doanh nghiệp (report.org); đội mình phụ trách hoặc người trong đội; của chính mình. */
function snapshotVisibility(ctx: Ctx, scope: ReportScope, alias: string, params: unknown[]): string {
  if (scope.level === "org") return "TRUE";
  if (scope.level === "team") return `(${alias}.team_id = ANY(${pushParam(params, scope.teamIds ?? [])}) OR ${alias}.owner_id = ANY(${pushParam(params, scope.memberIds ?? [ctx.member.id])}))`;
  return `${alias}.owner_id = ${pushParam(params, ctx.member.id)}`;
}

export async function computeForecast(ctx: Ctx, f: ReportFilters, scope: ReportScope) {
  const open = await loadOpen(ctx, scope);
  const lines: Line[] = [];
  const later: OpenRow[] = [];
  const noDate: OpenRow[] = [];
  for (const o of open) {
    if (!o.expected_close_date) noDate.push(o);
    else if (o.expected_close_date >= f.toDate) later.push(o);
    else if (o.expected_close_date >= f.fromDate) lines.push({ ...o, included: "in_period", weighted: weightedLine(o.amount, o.probability) });
    else if (f.isCurrent) lines.push({ ...o, included: "slipped", weighted: weightedLine(o.amount, o.probability), risks: o.risks.some((r) => r.key === "close_date_passed") ? o.risks : [...o.risks, { key: "close_date_passed", label: "Ngày dự kiến chốt đã qua" }] });
  }
  const cur = lines.filter((l) => l.currency === f.currency);
  const openTotal = dstr(cur.filter((l) => l.amount !== null).reduce((a, l) => a.plus(D(l.amount!)), D(0)));
  const weighted = weightedOf(cur);
  const closed = await loadClosed(ctx, f, scope);
  const won = revenueOf(closed, f.currency);
  const months = monthsOf(f);
  const targets = await loadTargets(ctx, months, f.currency);
  const key = commitKey(ctx, scope);
  let target;
  if (key.owner_id) target = targetFor(targets, months, { member: key.owner_id });
  else if (key.team_id) target = targetFor(targets, months, { teams: [key.team_id], members: scope.memberIds });
  else if (scope.level === "team") target = targetFor(targets, months, { teams: scope.teamIds, members: scope.memberIds });
  else target = targetFor(targets, months, { teams: await salesTeamIds(ctx), members: [...new Set(targets.filter((t) => t.member_id).map((t) => t.member_id!))] });

  const cp: unknown[] = [f.period, key.team_id, key.owner_id];
  const commits = await ctx.q<any>("SELECT id, period, team_id, owner_id, amount::text AS amount, currency, opportunity_ids, reason, committed_by, committed_at FROM forecast_commits WHERE period = $1 AND team_id IS NOT DISTINCT FROM $2 AND owner_id IS NOT DISTINCT FROM $3 ORDER BY committed_at DESC, id DESC LIMIT 5", cp);
  const sp: unknown[] = [f.period];
  const snaps = await ctx.q<any>(`SELECT s.id, s.period, s.team_id, s.owner_id, s.definition_version, s.open_total::text AS open_total, s.weighted_total::text AS weighted_total, s.commit_total::text AS commit_total, s.won_total::text AS won_total, s.target::text AS target, s.currency, jsonb_array_length(s.lines) AS line_count, s.note, s.taken_by, s.taken_at FROM forecast_snapshots s WHERE s.period = $1 AND ${snapshotVisibility(ctx, scope, "s", sp)} ORDER BY s.taken_at DESC, s.id DESC LIMIT 20`, sp);

  // Rủi ro tổng hợp (cảnh báo, không tự đổi trạng thái cơ hội)
  const riskMap = new Map<string, { key: string; label: string; count: number; amount: ReturnType<typeof D> }>();
  for (const l of lines) for (const r of l.risks) {
    const e = riskMap.get(r.key) ?? { key: r.key, label: r.label, count: 0, amount: D(0) };
    e.count++;
    if (l.amount && l.currency === f.currency) e.amount = e.amount.plus(D(l.amount));
    riskMap.set(r.key, e);
  }
  // Theo người phụ trách
  const owners = [...new Set([...lines.map((l) => l.owner_id), ...closed.map((c) => c.owner_id)])];
  const byOwner = owners.map((id) => {
    const ls = cur.filter((l) => l.owner_id === id);
    const t = targetFor(targets, months, { member: id });
    return { owner_id: id, open_total: dstr(ls.filter((l) => l.amount !== null).reduce((a, l) => a.plus(D(l.amount!)), D(0))), weighted_total: weightedOf(ls), won_total: revenueOf(closed.filter((c) => c.owner_id === id), f.currency).value, target: t.value, lines: ls.length };
  });
  return { lines, later, noDate, openTotal, weighted, won, target, commits, snaps, risks: [...riskMap.values()].map((r) => ({ key: r.key, label: r.label, count: r.count, amount: dstr(r.amount) })), byOwner, key };
}

const zSnapshot = z.strictObject({
  period: z.string().trim().max(12),
  kind: z.enum(["month", "week", "quarter"]).optional(),
  tz: z.string().trim().max(64).optional(),
  team: z.string().trim().max(80).nullable().optional(),
  member: z.string().trim().max(80).nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  note: z.string().trim().max(500).optional()
});

const zCommit = z.strictObject({
  period: z.string().trim().max(12),
  kind: z.enum(["month", "week", "quarter"]).optional(),
  tz: z.string().trim().max(64).optional(),
  team_id: z.string().trim().max(80).nullable().optional(),
  owner_id: z.string().trim().max(80).nullable().optional(),
  amount: zMoney,
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  opportunity_ids: z.array(z.string().max(80)).max(200).optional(),
  reason: z.string().trim().min(10, "Cần ghi lý do cam kết tối thiểu 10 ký tự").max(1000)
});

export async function register(app: FastifyInstance) {
  app.get("/api/v1/forecast", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny(...REPORT_PERMS);
    const f = parseFilters(ctx, req.query);
    const scope = await resolveScope(ctx, f);
    const r = await computeForecast(ctx, f, scope);
    const people = await membersLite(ctx, [...r.lines.map((l) => l.owner_id), ...r.byOwner.map((b) => b.owner_id), ...r.commits.map((c) => c.committed_by), ...r.snaps.map((s) => s.taken_by), ...(r.key.owner_id ? [r.key.owner_id] : [])]);
    const teams = scope.level === "org" ? await ctx.q("SELECT id, code, name FROM teams WHERE kind IN ('sales_b2b','sales_b2c') ORDER BY code") : scope.level === "team" ? await ctx.q("SELECT id, code, name FROM teams WHERE id = ANY($1) ORDER BY code", [scope.teamIds ?? []]) : [];
    const warnings: string[] = [];
    const missing: Record<string, string> = {};
    const missingAmount = r.lines.filter((l) => l.amount === null);
    if (missingAmount.length) warnings.push(`${missingAmount.length} cơ hội thiếu giá trị kỳ vọng: không tính là 0 (${missingAmount.map((l) => l.code).join(", ")})`);
    if (r.noDate.length) warnings.push(`${r.noDate.length} cơ hội mở chưa có ngày dự kiến chốt nên chưa xếp vào kỳ nào`);
    const other = r.lines.filter((l) => l.currency !== f.currency);
    if (other.length) warnings.push(`${other.length} cơ hội bằng tiền tệ khác ${f.currency}: không cộng khi chưa có tỷ giá`);
    if (r.target.reason_null) missing.target = r.target.reason_null;
    if (!r.commits.length) missing.commit = "Chưa có cam kết quản lý cho phạm vi và kỳ này";
    const latest = r.commits[0] ?? null;
    return sendOk(
      reply,
      {
        filters: filtersOut(f, scope),
        teams,
        scope_key: r.key,
        can_commit: ctx.has("forecast.commit"),
        totals: {
          open_total: r.openTotal,
          open_count: r.lines.filter((l) => l.currency === f.currency).length,
          weighted_total: r.weighted,
          won_total: r.won.value,
          won_count: r.won.count,
          target: r.target.value,
          target_source: r.target.source,
          target_reason: r.target.reason_null,
          gap_to_target: r.target.value ? dstr(D(r.target.value).minus(D(r.won.value))) : null,
          currency: f.currency
        },
        commit: latest ? { id: latest.id, amount: money(latest.amount), currency: latest.currency, reason: latest.reason, opportunity_ids: latest.opportunity_ids, committed_by: lite(people, latest.committed_by), committed_at: iso(latest.committed_at), note: "Cam kết là nhận định của quản lý, hiển thị riêng, không cộng vào pipeline có trọng số" } : null,
        commit_history: r.commits.map((c) => ({ id: c.id, amount: money(c.amount), currency: c.currency, reason: c.reason, committed_by: lite(people, c.committed_by), committed_at: iso(c.committed_at) })),
        lines: r.lines.map((l) => ({ opportunity_id: l.id, code: l.code, name: l.name, customer_name: l.customer_name, owner: lite(people, l.owner_id), stage_id: l.stage_id, stage_name: l.stage_name, probability: l.probability.replace(/\.0+$/, ""), amount: l.amount, weighted: l.weighted, currency: l.currency, expected_close_date: l.expected_close_date, included: l.included, risks: l.risks, href: `/opportunities/${l.id}` })),
        later: { count: r.later.length, open_total: dstr(r.later.filter((l) => l.currency === f.currency && l.amount !== null).reduce((a, l) => a.plus(D(l.amount!)), D(0))), weighted_total: weightedOf(r.later.filter((l) => l.currency === f.currency)) },
        no_close_date: r.noDate.map((o) => ({ opportunity_id: o.id, code: o.code, name: o.name, href: `/opportunities/${o.id}` })),
        risks: r.risks,
        by_owner: r.byOwner.map((b) => ({ ...b, owner: lite(people, b.owner_id) })),
        snapshots: r.snaps.map((s) => ({ id: s.id, period: s.period, team_id: s.team_id, owner_id: s.owner_id, matches_scope: s.team_id === r.key.team_id && s.owner_id === r.key.owner_id, definition_version: s.definition_version, open_total: money(s.open_total), weighted_total: money(s.weighted_total), commit_total: money(s.commit_total), won_total: money(s.won_total), target: money(s.target), currency: s.currency, line_count: Number(s.line_count), note: s.note, taken_by: lite(people, s.taken_by), taken_at: iso(s.taken_at) })),
        definitions: { weighted: METRIC_DEFINITIONS.weighted_pipeline.formula, commit: METRIC_DEFINITIONS.commit.formula, scope: "Cơ hội đang mở có ngày dự kiến chốt trong kỳ; với kỳ hiện tại, cơ hội đã qua ngày dự kiến chốt mà chưa đóng được tính vào kỳ này và gắn rủi ro.", probability_note: "Xác suất là cấu hình quy ước của giai đoạn, không phải dự đoán AI đã được kiểm chứng." }
      },
      ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: missingAmount.length ? "partial" : "complete", definition_version: FORECAST_DEFINITION_VERSION, warnings, missing_reasons: missing })
    );
  });

  app.get("/api/v1/forecast/snapshots/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny(...REPORT_PERMS);
    const { id } = req.params as { id: string };
    const scope = await resolveScope(ctx, { team: null, member: null });
    const sp: unknown[] = [id];
    const s = (await ctx.q<any>(`SELECT s.*, s.open_total::text AS open_total, s.weighted_total::text AS weighted_total, s.commit_total::text AS commit_total, s.won_total::text AS won_total, s.target::text AS target FROM forecast_snapshots s WHERE s.id = $1 AND ${snapshotVisibility(ctx, scope, "s", sp)}`, sp))[0];
    if (!s) throw new DomainError("NOT_FOUND");
    const lines = (s.lines ?? []) as any[];
    const vp: unknown[] = [lines.map((l) => l.opportunity_id)];
    const vis = new Map((await ctx.q<any>(`SELECT o.id, o.status, ps.name AS stage_name, ps.probability::text AS probability FROM opportunities o JOIN pipeline_stages ps ON ps.id = o.stage_id WHERE o.id = ANY($1) AND ${opportunityVisibilitySql(ctx, "o", vp)}`, vp)).map((r) => [r.id, r]));
    const people = await membersLite(ctx, [s.taken_by, ...lines.map((l) => l.owner_id)]);
    const shown = lines.filter((l) => vis.has(l.opportunity_id));
    return sendOk(
      reply,
      {
        id: s.id,
        period: s.period,
        team_id: s.team_id,
        owner_id: s.owner_id,
        definition_version: s.definition_version,
        open_total: money(s.open_total),
        weighted_total: money(s.weighted_total),
        commit_total: money(s.commit_total),
        won_total: money(s.won_total),
        target: money(s.target),
        currency: s.currency,
        note: s.note,
        taken_by: lite(people, s.taken_by),
        taken_at: iso(s.taken_at),
        lines: shown.map((l) => {
          const now = vis.get(l.opportunity_id);
          return { ...l, owner: lite(people, l.owner_id), current: now ? { status: now.status, stage_name: now.stage_name, probability: String(now.probability).replace(/\.0+$/, "") } : null, href: `/opportunities/${l.opportunity_id}` };
        }),
        hidden_lines: lines.length - shown.length,
        immutable_note: "Snapshot giữ xác suất và giá trị tại thời điểm chụp; đổi cấu hình giai đoạn hoặc cập nhật cơ hội sau đó không viết lại snapshot."
      },
      ctx.meta({ as_of: iso(s.taken_at), freshness: "fresh", completeness: lines.length === shown.length ? "complete" : "partial", definition_version: s.definition_version })
    );
  });

  app.post("/api/v1/forecast/snapshots", async (req, reply) =>
    withIdempotency(req, reply, "POST /forecast/snapshots", async () => {
      const ctx = req.ctx;
      ctx.require("forecast.commit");
      const body = zSnapshot.parse(req.body ?? {});
      const f = parseFilters(ctx, { period: body.period, kind: body.kind, tz: body.tz, team: body.team ?? undefined, member: body.member ?? undefined, currency: body.currency });
      const scope = await resolveScope(ctx, f);
      const r = await computeForecast(ctx, f, scope);
      const id = newId("fcs");
      const at = ctx.nowIso();
      const lines = r.lines.filter((l) => l.currency === f.currency).map((l) => ({ opportunity_id: l.id, code: l.code, name: l.name, customer_name: l.customer_name, owner_id: l.owner_id, stage_id: l.stage_id, stage_name: l.stage_name, probability: l.probability, amount: l.amount, weighted: l.weighted, expected_close_date: l.expected_close_date, included: l.included }));
      const commitTotal = r.commits[0]?.amount ?? null;
      await ctx.tx(async (q) => {
        await q.query(
          "INSERT INTO forecast_snapshots (id, tenant_id, period, team_id, owner_id, definition_version, open_total, weighted_total, commit_total, won_total, target, currency, lines, note, taken_by, taken_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)",
          [id, ctx.tenant.id, f.period, r.key.team_id, r.key.owner_id, FORECAST_DEFINITION_VERSION, r.openTotal, r.weighted, commitTotal, r.won.value, r.target.value, f.currency, JSON.stringify(lines), body.note ?? null, ctx.member.id, at]
        );
        await ctx.audit(q, { action: "forecast.snapshot", object_type: "forecast_snapshot", object_id: id, summary: `Chốt snapshot dự báo ${f.label}: trọng số ${r.weighted} ${f.currency}, ${lines.length} cơ hội`, after: { period: f.period, team_id: r.key.team_id, owner_id: r.key.owner_id, weighted_total: r.weighted, open_total: r.openTotal } });
      });
      return { status: 201, body: { data: { id, period: f.period, team_id: r.key.team_id, owner_id: r.key.owner_id, open_total: r.openTotal, weighted_total: r.weighted, commit_total: money(commitTotal), won_total: r.won.value, target: r.target.value, currency: f.currency, line_count: lines.length, lines, taken_at: at, definition_version: FORECAST_DEFINITION_VERSION }, meta: ctx.meta({ as_of: at, definition_version: FORECAST_DEFINITION_VERSION }) } };
    }, { required: true })
  );

  app.post("/api/v1/forecast/commits", async (req, reply) =>
    withIdempotency(req, reply, "POST /forecast/commits", async () => {
      const ctx = req.ctx;
      ctx.require("forecast.commit");
      const body = zCommit.parse(req.body ?? {});
      const f = parseFilters(ctx, { period: body.period, kind: body.kind, tz: body.tz, currency: body.currency });
      const scope = await resolveScope(ctx, { team: body.team_id ?? null, member: body.owner_id ?? null });
      const key = commitKey(ctx, scope);
      const ids = [...new Set(body.opportunity_ids ?? [])];
      if (ids.length) {
        const vp: unknown[] = [ids];
        const ok = await ctx.q<{ id: string }>(`SELECT o.id FROM opportunities o WHERE o.id = ANY($1) AND o.is_test = false AND ${ownerCond("o.owner_id", scope, vp)} AND ${opportunityVisibilitySql(ctx, "o", vp)}`, vp);
        if (ok.length !== ids.length) throw new DomainError("VALIDATION_FAILED", "Có cơ hội không tồn tại hoặc ngoài phạm vi cam kết", { fieldErrors: { opportunity_ids: "Chỉ chọn cơ hội trong phạm vi của bạn" } });
      }
      const id = newId("fcm");
      const at = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO forecast_commits (id, tenant_id, period, owner_id, team_id, amount, currency, opportunity_ids, reason, committed_by, committed_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,1)", [id, ctx.tenant.id, f.period, key.owner_id, key.team_id, body.amount, f.currency, ids, body.reason, ctx.member.id, at]);
        await ctx.audit(q, { action: "forecast.commit", object_type: "forecast_commit", object_id: id, summary: `Cam kết dự báo ${f.label}: ${body.amount} ${f.currency}`, reason: body.reason, after: { period: f.period, team_id: key.team_id, owner_id: key.owner_id, amount: body.amount, opportunity_ids: ids } });
      });
      const people = await membersLite(ctx, [ctx.member.id]);
      return { status: 201, body: { data: { id, period: f.period, team_id: key.team_id, owner_id: key.owner_id, amount: money(body.amount), currency: f.currency, opportunity_ids: ids, reason: body.reason, committed_by: lite(people, ctx.member.id), committed_at: at }, meta: ctx.meta({ as_of: at }) } };
    }, { required: true })
  );
}
