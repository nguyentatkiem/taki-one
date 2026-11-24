/**
 * SỔ HOA HỒNG (nguồn duy nhất ghi bút toán). Đặc tả mục 7, 8; master prompt "COMMISSION ENGINE", "SỔ VÀ CHI TRẢ".
 *
 * - Bút toán append-only; unique (tenant, source_key): replay cùng business key trả bút toán cũ, không tạo tiền trùng (AC21).
 *   Cùng key khác nội dung → IDEMPOTENCY_CONFLICT (không âm thầm ghi đè).
 * - Số dư là projection (partner_balances, line_balances) do trigger DB cập nhật CÙNG transaction; CHECK không âm chặn reserve vượt số dư (AC32).
 * - recomputeLine: target lũy kế = round_half_up(max(0, min(E, C) − R) × rate_bps / 10000) theo policy ĐÃ GHIM trên dòng;
 *   chỉ ghi delta so với tổng đã ghi (AC19, AC20, AC24). Đảo: Holding → Available → (Reserved: ngoại lệ AC26) → Paid: Recover (AC25).
 * - Kỳ đã chốt: ghi vào kỳ mở kế tiếp với period_of_origin (AC28); trigger DB chặn ghi vào kỳ đã chốt.
 * Mọi hàm nhận q của transaction (gọi được trong ctx.tx / consumer / job).
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { CommissionInputError, commissionTarget, localParts, newId, planReversal, projectBalances, toMinor, validateEntry, type Balances, type Bucket, type LedgerType } from "@taki/domain";
import { nextCode } from "./codes";

export interface PostEntryInput {
  partner_id: string;
  order_line_id: string | null;
  policy_version_id?: string | null;
  type: LedgerType;
  amount: bigint | number;
  from_bucket: Bucket | null;
  to_bucket: Bucket | null;
  source_key: string;
  source_ref?: string | null;
  target_after?: bigint | number | null;
  payout_line_id?: string | null;
  adjustment_id?: string | null;
  reason?: string | null;
  actor_id: string;
  occurred_at: string;
  /** Kỳ phát sinh gốc (thời điểm nguồn). Nếu kỳ đó đã chốt → ghi kỳ mở kế tiếp + period_of_origin. */
  origin_at?: string;
}

export interface PostedEntry {
  id: string;
  code: string;
  type: LedgerType;
  amount_minor: string;
  from_bucket: Bucket | null;
  to_bucket: Bucket | null;
  source_key: string;
  period_code: string;
  period_of_origin: string | null;
  duplicate: boolean;
}

/** Kỳ ghi sổ cho thời điểm `at`: kỳ chứa `at` nếu đang mở; nếu đã chốt → kỳ mở sớm nhất sau đó, kèm kỳ gốc. */
export async function periodFor(q: Queryable, at: string): Promise<{ period_code: string; period_of_origin: string | null }> {
  const month = localParts(at, "Asia/Ho_Chi_Minh").date.slice(0, 7);
  const own = (await q.query<{ code: string; state: string }>("SELECT code, state FROM periods WHERE code = $1", [month])).rows[0];
  if (!own || own.state !== "finalized") return { period_code: month, period_of_origin: null };
  const open = (await q.query<{ code: string }>("SELECT code FROM periods WHERE state <> 'finalized' AND code > $1 ORDER BY code LIMIT 1", [month])).rows[0];
  if (!open) throw new DomainError("PERIOD_LOCKED", `Kỳ ${month} đã chốt và chưa có kỳ mở kế tiếp để ghi sự kiện muộn`);
  return { period_code: open.code, period_of_origin: month };
}

export async function postEntry(q: Queryable, tenantId: string, e: PostEntryInput): Promise<PostedEntry> {
  const amount = toMinor(e.amount);
  validateEntry({ type: e.type, amount_minor: amount, from_bucket: e.from_bucket, to_bucket: e.to_bucket });
  const existing = (await q.query<PostedEntry & { partner_id: string }>("SELECT id, code, type, amount_minor::text, from_bucket, to_bucket, source_key, period_code, period_of_origin, partner_id FROM commission_entries WHERE source_key = $1", [e.source_key])).rows[0];
  if (existing) {
    if (existing.type !== e.type || BigInt(existing.amount_minor) !== amount || existing.partner_id !== e.partner_id || existing.from_bucket !== e.from_bucket) throw new DomainError("IDEMPOTENCY_CONFLICT", `Khoá nghiệp vụ ${e.source_key} đã dùng cho bút toán khác`);
    return { ...existing, duplicate: true };
  }
  const per = await periodFor(q, e.origin_at ?? e.occurred_at);
  const id = newId("led");
  const code = await nextCode(q, tenantId, "LED", 5);
  await q.query(
    `INSERT INTO commission_entries (id, tenant_id, code, partner_id, order_line_id, policy_version_id, type, amount_minor, currency, from_bucket, to_bucket, source_key, source_ref, target_after_minor, period_code, period_of_origin, payout_line_id, adjustment_id, reason, actor_id, occurred_at, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'VND',$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$20)`,
    [id, tenantId, code, e.partner_id, e.order_line_id, e.policy_version_id ?? null, e.type, amount.toString(), e.from_bucket, e.to_bucket, e.source_key, e.source_ref ?? null, e.target_after === undefined || e.target_after === null ? null : toMinor(e.target_after).toString(), per.period_code, per.period_of_origin, e.payout_line_id ?? null, e.adjustment_id ?? null, e.reason ?? null, e.actor_id, e.occurred_at]
  );
  return { id, code, type: e.type, amount_minor: amount.toString(), from_bucket: e.from_bucket, to_bucket: e.to_bucket, source_key: e.source_key, period_code: per.period_code, period_of_origin: per.period_of_origin, duplicate: false };
}

export interface LineBalances {
  holding: bigint;
  available: bigint;
  reserved: bigint;
  paid: bigint;
  recoverable: bigint;
  earned_net: bigint;
}

export async function lineBalances(q: Queryable, lineId: string, partnerId: string): Promise<LineBalances> {
  const r = (await q.query<Record<string, string>>("SELECT holding_minor::text h, available_minor::text a, reserved_minor::text r, paid_minor::text p, recoverable_minor::text rc, earned_net_minor::text n FROM line_balances WHERE order_line_id = $1 AND partner_id = $2", [lineId, partnerId])).rows[0];
  if (!r) return { holding: 0n, available: 0n, reserved: 0n, paid: 0n, recoverable: 0n, earned_net: 0n };
  return { holding: BigInt(r.h), available: BigInt(r.a), reserved: BigInt(r.r), paid: BigInt(r.p), recoverable: BigInt(r.rc), earned_net: BigInt(r.n) };
}

export interface LineSources {
  eligible: bigint;
  collected: bigint;
  refunded: bigint;
  rate_bps: number | null;
}

export async function lineSources(q: Queryable, lineId: string): Promise<LineSources & { line: Record<string, any> }> {
  const line = (await q.query("SELECT * FROM order_lines WHERE id = $1", [lineId])).rows[0];
  if (!line) throw new DomainError("NOT_FOUND", "Không tìm thấy dòng hàng");
  const c = (await q.query<{ s: string | null }>("SELECT COALESCE(sum(amount_minor),0)::text s FROM receipt_allocations WHERE order_line_id = $1", [lineId])).rows[0].s ?? "0";
  const r = (await q.query<{ s: string | null }>("SELECT COALESCE(sum(amount_minor),0)::text s FROM refund_allocations WHERE order_line_id = $1", [lineId])).rows[0].s ?? "0";
  return { line, eligible: toMinor(line.eligible_value_minor), collected: BigInt(c), refunded: BigInt(r), rate_bps: line.rate_bps === null ? null : Number(line.rate_bps) };
}

/** Lý do dòng chưa thể tạo Earn (PendingData / Risk / chưa khoá attribution...). null = đủ điều kiện tính. */
export async function blockingReason(q: Queryable, line: Record<string, any>): Promise<{ code: string; label: string } | null> {
  if (line.order_status === "cancelled") return { code: "cancelled", label: "Đơn đã huỷ" };
  if (line.attribution_state === "pending_review") return { code: "attribution_pending", label: "Attribution chờ xem xét: không trả cho bên nào" };
  if (line.attribution_state === "risk_review") return { code: "risk_review", label: "Đang kiểm tra rủi ro: chưa ghi hoa hồng" };
  if (line.attribution_state !== "locked" || !line.partner_id) return { code: "no_attribution", label: "Không có attribution hợp lệ" };
  if (line.allocation_state === "pending_data") return { code: "pending_data", label: "Thiếu phân bổ tiền thu theo dòng: chờ dữ liệu, không chia đều" };
  if (!line.policy_version_id || line.rate_bps === null) return { code: "no_policy", label: "Chưa ghim policy" };
  const risk = (await q.query("SELECT 1 FROM risk_cases WHERE state IN ('open','investigating') AND $1 = ANY(order_line_ids) LIMIT 1", [line.id])).rows[0];
  if (risk) return { code: "risk_hold", label: "Có hồ sơ rủi ro đang mở trên dòng này" };
  return null;
}

export interface RecomputeResult {
  line_id: string;
  status: "posted" | "unchanged" | "blocked" | "exception";
  reason: string | null;
  target: string | null;
  previous: string | null;
  delta: string | null;
  entries: PostedEntry[];
  exception_code: string | null;
}

/** Dòng đã đủ điều kiện "chín" (Release) chưa: dịch vụ đạt, hết giữ đã cấu hình, không vướng hồ sơ chặn (AC27). */
export function maturityOf(line: Record<string, any>, at: string): { matured: boolean; reason: string } {
  if (!line.service_eligible) return { matured: false, reason: "Dịch vụ chưa đạt điều kiện (chưa hoàn tất bàn giao)" };
  if (!line.hold_until) return { matured: false, reason: "Thời gian giữ chưa được cấu hình trong policy" };
  if (Date.parse(String(line.hold_until instanceof Date ? line.hold_until.toISOString() : line.hold_until)) > Date.parse(at)) return { matured: false, reason: "Chưa hết thời gian giữ" };
  return { matured: true, reason: "Đủ điều kiện: dịch vụ đạt, hết thời gian giữ" };
}

/**
 * Tính lại hoa hồng một dòng sau sự kiện nguồn (thu, hoàn, đổi phân bổ, quyết định attribution, điều chỉnh).
 * Idempotent theo sourceKey: gọi lại với cùng sự kiện không tạo bút toán mới.
 */
export async function recomputeLine(q: Queryable, tenantId: string, lineId: string, opts: { sourceKey: string; sourceRef?: string | null; actorId: string; at: string; originAt?: string }): Promise<RecomputeResult> {
  const src = await lineSources(q, lineId);
  const line = src.line;
  const base: RecomputeResult = { line_id: lineId, status: "unchanged", reason: null, target: null, previous: null, delta: null, entries: [], exception_code: null };
  const block = await blockingReason(q, line);
  if (block) return { ...base, status: "blocked", reason: block.label };
  let target: bigint;
  try {
    target = commissionTarget({ eligible: src.eligible, collected: src.collected, refunded: src.refunded, rateBps: src.rate_bps ?? 0 }).target;
  } catch (e) {
    if (e instanceof CommissionInputError && e.code === "REFUND_EXCEEDS_BASIS") {
      const code = await openException(q, tenantId, { kind: "refund_exceeds_basis", line_id: lineId, partner_id: line.partner_id, amount: src.refunded - (src.collected < src.eligible ? src.collected : src.eligible), source_ref: opts.sourceRef ?? null, note: "Hoàn vượt cơ sở đã thu của dòng; cần xác minh nguồn, không âm thầm bỏ qua", at: opts.at });
      return { ...base, status: "exception", reason: "Hoàn vượt cơ sở đã thu: cần xác minh nguồn", exception_code: code };
    }
    throw e;
  }
  const bal = await lineBalances(q, lineId, line.partner_id);
  // Phần đảo đang treo vì chạm khoản Reserved (ngoại lệ AC26) không tính là "đã ghi" thêm lần nữa
  const delta = target - bal.earned_net;
  const out: RecomputeResult = { ...base, target: target.toString(), previous: bal.earned_net.toString(), delta: delta.toString() };
  if (delta === 0n) {
    await resolveReservedException(q, lineId, opts.at, "Không còn chênh lệch");
    return out;
  }
  const common = { partner_id: line.partner_id, order_line_id: lineId, policy_version_id: line.policy_version_id, source_ref: opts.sourceRef ?? null, target_after: target, actor_id: opts.actorId, occurred_at: opts.at, origin_at: opts.originAt };
  if (delta > 0n) {
    const toAvail = bal.available > 0n || bal.paid > 0n || bal.reserved > 0n ? maturityOf(line, opts.at).matured : false;
    out.entries.push(await postEntry(q, tenantId, { ...common, type: "Earn", amount: delta, from_bucket: null, to_bucket: toAvail ? "Available" : "Holding", source_key: `earn:${opts.sourceKey}:${lineId}` }));
    out.status = "posted";
    return out;
  }
  const plan = planReversal(bal, -delta);
  for (const p of plan.entries) {
    out.entries.push(await postEntry(q, tenantId, { ...common, type: p.type, amount: p.amount, from_bucket: p.from_bucket, to_bucket: p.to_bucket, source_key: `${p.type === "Recover" ? "recover" : "reverse"}:${opts.sourceKey}:${lineId}:${p.from_bucket ?? p.to_bucket}`, reason: p.type === "Recover" ? "Hoàn sau chi: khoản phải thu hồi hoặc bù trừ theo chính sách; không tự rút tiền" : "Đảo theo target mới" }));
    if (p.type === "Recover") {
      const entry = out.entries[out.entries.length - 1];
      if (!entry.duplicate) await q.query("INSERT INTO recoverables (id, tenant_id, code, partner_id, order_line_id, refund_ref, entry_id, amount_minor, treatment, state, note, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending_decision','open',$9,$10)", [newId("rcv"), tenantId, await nextCode(q, tenantId, "RCV"), line.partner_id, lineId, opts.sourceRef ?? null, entry.id, p.amount.toString(), "Hoàn sau khi đã chi: chờ quyết định thu hồi/bù trừ kỳ sau theo thoả thuận; không tự rút tiền tài khoản đối tác", opts.at]);
    }
  }
  if (plan.blocked_reserved > 0n) {
    const pl = (await q.query<{ id: string; status: string }>("SELECT pl.id, pl.status FROM payout_lines pl WHERE pl.partner_id = $1 AND pl.status IN ('reserved','sent','processing','unknown') AND pl.items @> $2::jsonb LIMIT 1", [line.partner_id, JSON.stringify([{ order_line_id: lineId }])])).rows[0];
    out.exception_code = await openException(q, tenantId, { kind: "reversal_on_reserved", line_id: lineId, partner_id: line.partner_id, amount: plan.blocked_reserved, source_ref: opts.sourceRef ?? null, payout_line_id: pl?.id ?? null, note: `Hoàn chạm khoản đang giữ cho lệnh chi${pl ? ` (${pl.status})` : ""}: giữ reservation, khoá gửi lệnh chưa gửi; chờ kết quả xác định rồi xử lý, không trả về Khả dụng`, at: opts.at });
    if (pl && pl.status === "reserved") await q.query("UPDATE payout_lines SET hold_reason = $2, version = version + 1, updated_at = $3 WHERE id = $1", [pl.id, "Có hoàn chạm khoản đã giữ: cần duyệt lại trước khi gửi", opts.at]);
  }
  out.status = plan.blocked_reserved > 0n && !plan.entries.length ? "exception" : "posted";
  return out;
}

async function openException(q: Queryable, tenantId: string, x: { kind: string; line_id: string; partner_id: string | null; amount: bigint; source_ref: string | null; payout_line_id?: string | null; note: string; at: string }): Promise<string> {
  const ex = (await q.query<{ id: string; code: string }>("SELECT id, code FROM commission_exceptions WHERE order_line_id = $1 AND kind = $2 AND state = 'open'", [x.line_id, x.kind])).rows[0];
  if (ex) {
    await q.query("UPDATE commission_exceptions SET amount_minor = $2, note = $3, source_ref = COALESCE($4, source_ref) WHERE id = $1", [ex.id, x.amount.toString(), x.note, x.source_ref]);
    return ex.code;
  }
  const code = await nextCode(q, tenantId, "EXC");
  await q.query("INSERT INTO commission_exceptions (id, tenant_id, code, kind, order_line_id, partner_id, amount_minor, source_ref, payout_line_id, state, note, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'open',$10,$11)", [newId("exc"), tenantId, code, x.kind, x.line_id, x.partner_id, x.amount.toString(), x.source_ref, x.payout_line_id ?? null, x.note, x.at]);
  return code;
}

async function resolveReservedException(q: Queryable, lineId: string, at: string, note: string) {
  await q.query("UPDATE commission_exceptions SET state = 'resolved', resolved_at = $2, resolved_by = 'system:engine', note = note || ' · ' || $3 WHERE order_line_id = $1 AND kind = 'reversal_on_reserved' AND state = 'open'", [lineId, at, note]);
}

/** Release các dòng đến hạn: chỉ khi đủ mọi điều kiện maturity; dòng chưa đủ giữ Holding và nêu lý do (AC27). */
export async function releaseDue(q: Queryable, tenantId: string, at: string, actorId: string, onlyLineIds?: string[]): Promise<{ released: { line_id: string; amount: string; code: string }[]; kept: { line_id: string; reason: string }[] }> {
  const rows = (await q.query<{ order_line_id: string; partner_id: string; holding: string; lb_version: number }>("SELECT order_line_id, partner_id, holding_minor::text holding, version AS lb_version FROM line_balances WHERE holding_minor > 0" + (onlyLineIds ? " AND order_line_id = ANY($1)" : "") + " ORDER BY order_line_id, partner_id", onlyLineIds ? [onlyLineIds] : [])).rows;
  const released: { line_id: string; amount: string; code: string }[] = [];
  const kept: { line_id: string; reason: string }[] = [];
  for (const r of rows) {
    const line = (await q.query("SELECT * FROM order_lines WHERE id = $1", [r.order_line_id])).rows[0];
    if (!line) continue;
    if (line.partner_id !== r.partner_id) {
      kept.push({ line_id: r.order_line_id, reason: "Người hưởng hiện tại của dòng đã đổi: số đang giữ của bên cũ chờ xử lý điều chỉnh" });
      continue;
    }
    const block = await blockingReason(q, line);
    if (block && block.code !== "cancelled") {
      kept.push({ line_id: r.order_line_id, reason: block.label });
      continue;
    }
    const dispute = (await q.query("SELECT 1 FROM disputes WHERE order_line_id = $1 AND state IN ('open','investigating') AND hold_minor IS NOT NULL LIMIT 1", [r.order_line_id])).rows[0];
    if (dispute) {
      kept.push({ line_id: r.order_line_id, reason: "Đang có khiếu nại giữ tiền trên dòng" });
      continue;
    }
    const m = maturityOf(line, at);
    if (!m.matured) {
      kept.push({ line_id: r.order_line_id, reason: m.reason });
      continue;
    }
    const e = await postEntry(q, tenantId, { partner_id: r.partner_id, order_line_id: r.order_line_id, policy_version_id: line.policy_version_id, type: "Release", amount: BigInt(r.holding), from_bucket: "Holding", to_bucket: "Available", source_key: `release:${r.order_line_id}:lb${r.lb_version}:${r.holding}`, reason: m.reason, actor_id: actorId, occurred_at: at });
    released.push({ line_id: r.order_line_id, amount: r.holding, code: e.code });
  }
  return { released, kept };
}

/** Số dư theo đối tác từ projection (bigint dạng chuỗi). */
export async function partnerBalances(q: Queryable, partnerIds?: string[]): Promise<Record<string, Record<string, string>>> {
  const rows = (await q.query<Record<string, string>>("SELECT partner_id, holding_minor::text holding, available_minor::text available, reserved_minor::text reserved, paid_minor::text paid, recoverable_minor::text recoverable, gross_earned_minor::text gross_earned, reversed_minor::text reversed, recovered_minor::text recovered, (gross_earned_minor - reversed_minor - recovered_minor)::text net_earned FROM partner_balances" + (partnerIds ? " WHERE partner_id = ANY($1)" : ""), partnerIds ? [partnerIds] : [])).rows;
  return Object.fromEntries(rows.map((r) => [r.partner_id, r]));
}

/** Dựng lại số dư từ bút toán và so với projection (AC40, M19 "không sửa số dư trực tiếp"). */
export async function verifyProjection(q: Queryable): Promise<{ ok: boolean; rebuilt: Record<string, Balances>; mismatches: { partner_id: string; field: string; ledger: string; projection: string }[] }> {
  const entries = (await q.query<{ partner_id: string; type: string; amount_minor: string; from_bucket: string | null; to_bucket: string | null }>("SELECT partner_id, type, amount_minor::text, from_bucket, to_bucket FROM commission_entries ORDER BY occurred_at, created_at, code")).rows;
  const byPartner = new Map<string, typeof entries>();
  for (const e of entries) byPartner.set(e.partner_id, [...(byPartner.get(e.partner_id) ?? []), e]);
  const proj = await partnerBalances(q);
  const rebuilt: Record<string, Balances> = {};
  const mismatches: { partner_id: string; field: string; ledger: string; projection: string }[] = [];
  for (const [pid, list] of byPartner) {
    const b = projectBalances(list, { allowNegative: true });
    rebuilt[pid] = b;
    const p = proj[pid] ?? {};
    for (const f of ["holding", "available", "reserved", "paid", "recoverable", "gross_earned", "reversed", "recovered"] as const) {
      if ((p[f] ?? "0") !== b[f].toString()) mismatches.push({ partner_id: pid, field: f, ledger: b[f].toString(), projection: p[f] ?? "0" });
    }
  }
  // Đối chiếu thêm số dư theo dòng (line_balances) với sổ
  const lineEntries = (await q.query<{ partner_id: string; order_line_id: string; type: string; amount_minor: string; from_bucket: string | null; to_bucket: string | null }>("SELECT partner_id, order_line_id, type, amount_minor::text, from_bucket, to_bucket FROM commission_entries WHERE order_line_id IS NOT NULL ORDER BY occurred_at, created_at, code")).rows;
  const byLine = new Map<string, typeof lineEntries>();
  for (const e of lineEntries) byLine.set(`${e.order_line_id}|${e.partner_id}`, [...(byLine.get(`${e.order_line_id}|${e.partner_id}`) ?? []), e]);
  const lb = (await q.query<Record<string, string>>("SELECT order_line_id, partner_id, holding_minor::text holding, available_minor::text available, reserved_minor::text reserved, paid_minor::text paid, recoverable_minor::text recoverable, earned_net_minor::text net_earned FROM line_balances")).rows;
  const lbMap = new Map(lb.map((r) => [`${r.order_line_id}|${r.partner_id}`, r]));
  for (const [key, list] of byLine) {
    const b = projectBalances(list, { allowNegative: true });
    const p = lbMap.get(key) ?? {};
    for (const f of ["holding", "available", "reserved", "paid", "recoverable", "net_earned"] as const) {
      if ((p[f] ?? "0") !== b[f].toString()) mismatches.push({ partner_id: `${key.split("|")[1]} · ${key.split("|")[0]}`, field: `line.${f}`, ledger: b[f].toString(), projection: p[f] ?? "0" });
    }
  }
  return { ok: mismatches.length === 0, rebuilt, mismatches };
}
