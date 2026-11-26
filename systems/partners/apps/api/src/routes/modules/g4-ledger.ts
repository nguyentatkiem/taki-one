/**
 * G4 · Tính hoa hồng (M18), sổ hoa hồng (M19), hoàn huỷ và thu hồi (M20), chạy release (AC27).
 *  GET  /api/v1/orders/:id/calculation   E, C, R, B, target lũy kế theo tỷ lệ đã ghim, đã ghi, chênh lệch, từng bước + bút toán, nguồn snapshot/RCPT/REF
 *  GET  /api/v1/commission-ledger         LedgerPage (partner_id, period, type, order, program, cursor) theo phạm vi; tổng trong phạm vi lọc
 *  GET  /api/v1/ledger/verify             dựng lại số dư từ bút toán so với projection (bất biến net = H + A + R + P − Phải thu hồi)
 *  GET  /api/v1/refunds, /refunds/:ref    trước hoàn / điều chỉnh / sau hoàn, đã chi dòng, Reverse, Recover, ngoại lệ
 *  GET  /api/v1/recoverables              nghĩa vụ phải thu hồi sau chi (không tự rút tiền)
 *  POST /api/v1/releases/run              release dòng đủ maturity; dòng chưa đủ giữ Holding và nêu lý do (AC27)
 * Mọi thay đổi tiền chỉ qua lib/ledger.postEntry (release qua lib/g4-release.releaseLines: khoá theo line_balances.version,
 * tránh kẹt tiền khi khoá releaseDue của lõi trùng); route không tính lại tiền bằng tay.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zId, zPeriod } from "@taki/contracts";
import { LEDGER_TYPES } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import type { ServerDeps } from "../../server";
import { pageOf, pickSort, sendOk } from "../../http";
import { requireLine, requirePartner, visiblePartnerIds } from "../../lib/access";
import { withIdempotency } from "../../lib/idempotency";
import { partnerBalances, verifyProjection } from "../../lib/ledger";
import { releaseLines } from "../../lib/g4-release";
import { ENTRY_COLS, balancesJson, isoOf, lineCalculation, normEntry, scopeSql } from "../../lib/g4-calc";
import { refundDetail, refundList } from "../../lib/g4-refunds";
import "../../lib/g4-events";

const zCalcQuery = z.object({ line: zId.optional() });
const zLedgerQuery = z.object({
  partner_id: z.string().trim().min(1).max(80).optional(),
  period: zPeriod.optional(),
  type: z.string().max(120).optional(),
  order: z.string().trim().min(1).max(80).optional(),
  program: z.string().trim().min(1).max(40).optional(),
  q: z.string().trim().max(80).optional(),
  cursor: z.string().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  sort: z.string().max(40).optional()
});
const zRefundQuery = z.object({ partner_id: z.string().trim().min(1).max(80).optional() });
const zRecoverableQuery = z.object({ partner_id: z.string().trim().min(1).max(80).optional(), state: z.enum(["open", "settled", "waived"]).optional() });
const zReleaseRun = z.strictObject({ line_ids: z.array(zId).min(1).max(200).optional(), reason: z.string().trim().max(500).optional() });

export async function registerLedger(app: FastifyInstance, _deps: ServerDeps) {
  /** M18 · Chi tiết tính hoa hồng một dòng (đơn O-004 → dòng đầu; ?line= chọn dòng khác cùng đơn). */
  app.get("/api/v1/orders/:id/calculation", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("commission.read");
    const { id } = req.params as { id: string };
    const qy = zCalcQuery.parse(req.query ?? {});
    const row = await requireLine(ctx, qy.line ?? id);
    if (qy.line && row.order_id !== id && row.id !== id) throw new DomainError("NOT_FOUND");
    const calc = await ctx.tx((q) => lineCalculation(q, row.id, ctx.nowIso()));
    if (!calc) throw new DomainError("NOT_FOUND");
    const visible = await visiblePartnerIds(ctx);
    const siblings = (await ctx.q<{ id: string; line_no: number; product_name: string; partner_id: string | null }>("SELECT id, line_no, product_name, partner_id FROM order_lines WHERE order_id = $1 ORDER BY line_no", [row.order_id])).filter((l) => !l.partner_id || visible === "all" || visible.includes(l.partner_id));
    const warnings: string[] = [];
    if (calc.blocking) warnings.push(calc.blocking.label);
    if (calc.outstanding_delta_minor && calc.outstanding_delta_minor !== "0" && !calc.blocking) warnings.push("Target khác số đã ghi: còn chênh lệch đang treo (ngoại lệ hoặc chờ xử lý sự kiện)");
    if (calc.policy?.demo_only) warnings.push("Tỷ lệ trong policy là ví dụ thiết kế (demo_only), chưa phải chính sách TAKI đã phê duyệt");
    return sendOk(reply, { ...calc, order_lines: siblings.map((l) => ({ id: l.id, line_no: Number(l.line_no), product_name: l.product_name })) }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: calc.blocking ? "partial" : "complete", definition_version: calc.policy ? `${calc.policy.code}/v${calc.policy.version}` : null, warnings }));
  });

  /** M19 · Sổ hoa hồng (LedgerPage). Bút toán bất biến; tổng tính trên toàn bộ kết quả lọc trong phạm vi, không chỉ trang hiện tại. */
  app.get("/api/v1/commission-ledger", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ledger.read");
    const qy = zLedgerQuery.parse(req.query ?? {});
    const visible = await visiblePartnerIds(ctx);
    const params: unknown[] = [];
    const where: string[] = [scopeSql("e.partner_id", visible, params)];
    let partnerSel: { id: string; code: string; name: string } | null = null;
    if (qy.partner_id) {
      const p = await requirePartner(ctx, qy.partner_id);
      partnerSel = { id: p.id, code: p.code, name: p.name };
      params.push(p.id);
      where.push(`e.partner_id = $${params.length}`);
    }
    if (qy.period) {
      params.push(qy.period);
      where.push(`e.period_code = $${params.length}`);
    }
    if (qy.type) {
      const types = qy.type.split(",").map((t) => t.trim()).filter(Boolean);
      const bad = types.filter((t) => !(LEDGER_TYPES as readonly string[]).includes(t));
      if (bad.length) throw new DomainError("VALIDATION_FAILED", `Loại bút toán không hợp lệ: ${bad.join(", ")}`, { fieldErrors: { type: `Chỉ nhận ${LEDGER_TYPES.join(", ")}` } });
      params.push(types);
      where.push(`e.type = ANY($${params.length})`);
    }
    if (qy.order) {
      params.push(qy.order);
      where.push(`(ol.order_id = $${params.length} OR e.order_line_id = $${params.length})`);
    }
    if (qy.program) {
      params.push(qy.program);
      where.push(`pr.code = $${params.length}`);
    }
    if (qy.q) {
      params.push(`%${qy.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
      where.push(`(e.code ILIKE $${params.length} OR e.source_ref ILIKE $${params.length} OR ol.order_id ILIKE $${params.length} OR p.code ILIKE $${params.length})`);
    }
    const sort = pickSort(qy.sort, ["occurred_at", "code", "amount"] as const, "occurred_at", "asc");
    const col = sort.key === "amount" ? "e.amount_minor" : sort.key === "code" ? "e.code" : "e.occurred_at";
    const rows = await ctx.q(
      `SELECT ${ENTRY_COLS}, p.code AS partner_code, p.name AS partner_name, ol.order_id, pv.policy_code, pv.version AS policy_version, pr.code AS program_code
       FROM commission_entries e JOIN partners p ON p.id = e.partner_id
       LEFT JOIN order_lines ol ON ol.id = e.order_line_id LEFT JOIN policy_versions pv ON pv.id = e.policy_version_id LEFT JOIN programs pr ON pr.id = pv.program_id
       WHERE ${where.join(" AND ")} ORDER BY ${col} ${sort.dir === "desc" ? "DESC" : "ASC"}, e.created_at, e.code`,
      params
    );
    const items = rows.map((r: any) => ({ ...normEntry(r), partner_code: r.partner_code as string, partner_name: r.partner_name as string, order_id: (r.order_id ?? null) as string | null, policy: r.policy_code ? `${r.policy_code}/v${r.policy_version}` : null, program_code: (r.program_code ?? null) as string | null }));
    const byType: Record<string, string> = {};
    for (const t of LEDGER_TYPES) byType[t] = items.filter((i) => i.type === t).reduce((s, i) => s + BigInt(i.amount_minor), 0n).toString();
    const gross = BigInt(byType.Earn);
    const reversed = BigInt(byType.Reverse);
    const recovered = BigInt(byType.Recover);
    const scopeKey = hashPayload({ r: "ledger", m: ctx.member.id, f: { ...qy, cursor: undefined, limit: undefined } });
    const pg = pageOf(items, qy.cursor, qy.limit ?? 50, scopeKey);
    const partners = await ctx.q<{ id: string; code: string; name: string }>(`SELECT id, code, name FROM partners WHERE ${visible === "all" ? "TRUE" : "id = ANY($1)"} ORDER BY code`, visible === "all" ? [] : [visible]);
    const periods = await ctx.q<{ code: string; state: string }>("SELECT code, state FROM periods ORDER BY code DESC");
    const programs = await ctx.q<{ code: string; name: string }>("SELECT code, name FROM programs ORDER BY code");
    const asOf = ctx.nowIso();
    return sendOk(
      reply,
      {
        items: pg.items,
        next_cursor: pg.page.next_cursor,
        as_of: asOf,
        partner: partnerSel,
        totals: { count: items.length, by_type: byType, gross_earned: gross.toString(), reversed: reversed.toString(), recovered: recovered.toString(), net: (gross - reversed - recovered).toString(), currency: "VND" },
        options: { partners, periods, programs, types: LEDGER_TYPES }
      },
      ctx.meta({ as_of: asOf, freshness: "fresh", completeness: "complete", warnings: ["Release, Reserve, Unreserve và Settle là chuyển bucket, không đổi tổng Earn"] }),
      { page: pg.page }
    );
  });

  /** Dựng lại số dư từ bút toán so với projection (AC40, M19: không sửa số dư trực tiếp). */
  app.get("/api/v1/ledger/verify", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ledger.read");
    const visible = await visiblePartnerIds(ctx);
    const r = await ctx.tx(async (q) => {
      const v = await verifyProjection(q);
      const proj = await partnerBalances(q);
      const count = (await q.query<{ n: number }>("SELECT count(*)::int n FROM commission_entries")).rows[0].n;
      return { v, proj, count };
    });
    const names = new Map((await ctx.q<{ id: string; code: string; name: string }>("SELECT id, code, name FROM partners")).map((p) => [p.id, p]));
    const inScope = (pid: string) => visible === "all" || visible.includes(pid);
    const rows = Object.entries(r.v.rebuilt).filter(([pid]) => inScope(pid)).map(([pid, b]) => ({ partner: names.get(pid) ?? { id: pid, code: pid, name: pid }, rebuilt: balancesJson(b), projection: r.proj[pid] ?? null, ok: !r.v.mismatches.some((m) => m.partner_id === pid) })).sort((a, b) => a.partner.code.localeCompare(b.partner.code));
    const tot: Record<string, bigint> = { holding: 0n, available: 0n, reserved: 0n, paid: 0n, recoverable: 0n, gross_earned: 0n, reversed: 0n, recovered: 0n, net_earned: 0n };
    for (const row of rows) for (const k of Object.keys(tot)) tot[k] += BigInt(row.rebuilt[k]);
    const identity = tot.holding + tot.available + tot.reserved + tot.paid - tot.recoverable;
    const mismatches = r.v.mismatches.filter((m) => inScope(m.partner_id)).map((m) => ({ ...m, partner_code: names.get(m.partner_id)?.code ?? m.partner_id }));
    const asOf = ctx.nowIso();
    return sendOk(reply, { ok: mismatches.length === 0, identity_ok: identity === tot.net_earned, totals: Object.fromEntries(Object.entries(tot).map(([k, v]) => [k, v.toString()])), partners: rows, mismatches, entry_count: visible === "all" ? r.count : null, as_of: asOf, formula: "net = Holding + Available + Reserved + Paid − Phải thu hồi = Earn − Reverse − Recover" }, ctx.meta({ as_of: asOf, freshness: "fresh", completeness: "complete" }));
  });

  /** M20 · Danh sách khoản hoàn (đã áp dụng và đang chờ sự kiện trước). */
  app.get("/api/v1/refunds", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("commission.read");
    const qy = zRefundQuery.parse(req.query ?? {});
    const partner = qy.partner_id ? await requirePartner(ctx, qy.partner_id) : null;
    const visible = await visiblePartnerIds(ctx);
    const list = await ctx.tx((q) => refundList(q, visible, ctx.nowIso(), ctx.isDemoTenant, partner?.id ?? null));
    const sum = (f: (d: (typeof list)[number]) => string | null | undefined) => list.reduce((s, d) => s + BigInt(f(d) ?? "0"), 0n).toString();
    return sendOk(reply, { items: list, totals: { count: list.length, refund_minor: sum((d) => d.total_refund_minor), reverse_minor: sum((d) => d.totals?.reverse_minor), recover_minor: sum((d) => d.totals?.recover_minor), pending: list.filter((d) => d.pending).length } }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  /** M20 · Ảnh hưởng của một khoản hoàn: trước / điều chỉnh / sau, đã chi dòng, Reverse, Recover, ngoại lệ. */
  app.get("/api/v1/refunds/:ref", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("commission.read");
    const { ref } = req.params as { ref: string };
    const visible = await visiblePartnerIds(ctx);
    const d = await ctx.tx((q) => refundDetail(q, ref, visible, ctx.nowIso(), ctx.isDemoTenant));
    if (!d) throw new DomainError("NOT_FOUND");
    return sendOk(reply, d, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: d.pending ? "partial" : "complete", warnings: d.pending ? ["Khoản hoàn chưa áp dụng vào sổ: đang chờ sự kiện trước hoặc thiếu dữ liệu"] : [] }));
  });

  /** Nghĩa vụ phải thu hồi sau chi (AC25): tách khỏi số đã chi lịch sử; không tự rút tiền tài khoản đối tác. */
  app.get("/api/v1/recoverables", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("commission.read");
    const qy = zRecoverableQuery.parse(req.query ?? {});
    const visible = await visiblePartnerIds(ctx);
    const params: unknown[] = [];
    const where = [scopeSql("r.partner_id", visible, params)];
    if (qy.partner_id) {
      const p = await requirePartner(ctx, qy.partner_id);
      params.push(p.id);
      where.push(`r.partner_id = $${params.length}`);
    }
    if (qy.state) {
      params.push(qy.state);
      where.push(`r.state = $${params.length}`);
    }
    const rows = await ctx.q(`SELECT r.id, r.code, r.partner_id, p.code AS partner_code, p.name AS partner_name, r.order_line_id, ol.order_id, r.refund_ref, r.amount_minor::text amount_minor, r.treatment, r.state, r.note, r.decided_by, r.decided_at, r.created_at, e.code AS entry_code FROM recoverables r JOIN partners p ON p.id = r.partner_id LEFT JOIN order_lines ol ON ol.id = r.order_line_id LEFT JOIN commission_entries e ON e.id = r.entry_id WHERE ${where.join(" AND ")} ORDER BY r.created_at DESC, r.code`, params);
    const items = rows.map((r: any) => ({ ...r, created_at: isoOf(r.created_at), decided_at: isoOf(r.decided_at) }));
    const open = items.filter((i) => i.state === "open").reduce((s, i) => s + BigInt(i.amount_minor), 0n);
    return sendOk(reply, { items, totals: { count: items.length, open_minor: open.toString() } }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  /** Chạy release: chỉ dòng đủ mọi điều kiện maturity sang Khả dụng; dòng chưa đủ giữ Holding kèm lý do (AC27). */
  app.post("/api/v1/releases/run", async (req, reply) =>
    withIdempotency(
      req,
      reply,
      "POST /releases/run",
      async () => {
        const ctx = req.ctx;
        ctx.require("release.run");
        const body = zReleaseRun.parse(req.body ?? {});
        const visible = await visiblePartnerIds(ctx);
        let lineIds: string[] | undefined = body.line_ids;
        if (visible !== "all") {
          const own = (await ctx.q<{ id: string }>("SELECT id FROM order_lines WHERE partner_id = ANY($1)", [visible])).map((r) => r.id);
          lineIds = (lineIds ?? own).filter((x) => own.includes(x));
        }
        if (body.line_ids) {
          const found = (await ctx.q<{ id: string }>("SELECT id FROM order_lines WHERE id = ANY($1)", [body.line_ids])).map((r) => r.id);
          const missing = body.line_ids.filter((x) => !found.includes(x) || (lineIds && !lineIds.includes(x)));
          if (missing.length) throw new DomainError("NOT_FOUND", `Không tìm thấy dòng trong phạm vi: ${missing.slice(0, 5).join(", ")}`);
        }
        const at = ctx.nowIso();
        const res = await ctx.tx(async (q) => {
          const r = await releaseLines(q, ctx.tenant.id, at, ctx.member.id, lineIds);
          for (const x of r.released.filter((y) => !y.duplicate)) {
            await ctx.outbox(q, { aggregate_type: "commission_entry", aggregate_id: x.code, type: "CommissionPosted", payload: { entries: [{ code: x.code, type: "Release", amount_minor: x.amount, order_line_id: x.line_id }], source: "release_run" } });
          }
          await ctx.audit(q, { action: "commission.release_run", object_type: "ledger", object_id: "release", summary: `Chạy release: ${r.released.length} dòng sang Khả dụng, ${r.kept.length} dòng giữ Holding`, reason: body.reason ?? null, after: { released: r.released.map((x) => x.code), kept: r.kept.length } });
          return r;
        });
        const ids = [...new Set([...res.released.map((x) => x.line_id), ...res.kept.map((x) => x.line_id)])];
        const info = new Map((await ctx.q<{ id: string; order_id: string; partner_code: string | null }>("SELECT ol.id, ol.order_id, p.code AS partner_code FROM order_lines ol LEFT JOIN partners p ON p.id = ol.partner_id WHERE ol.id = ANY($1)", [ids])).map((r) => [r.id, r]));
        if (res.released.length) ctx.emit({ to: "tenant", type: "commission.updated", data: { id: "release" } });
        return {
          status: 200,
          body: {
            data: {
              at,
              released: res.released.map((x) => ({ ...x, order_id: info.get(x.line_id)?.order_id ?? null, partner_code: info.get(x.line_id)?.partner_code ?? null })),
              kept: res.kept.map((x) => ({ ...x, order_id: info.get(x.line_id)?.order_id ?? null, partner_code: info.get(x.line_id)?.partner_code ?? null }))
            },
            meta: ctx.meta({ as_of: at, freshness: "fresh", completeness: "complete" })
          }
        };
      },
      { required: true }
    )
  );
}
