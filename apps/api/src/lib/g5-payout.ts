/**
 * G5 · LÕI CHI TRẢ (đặc tả mục 8, 10, 15; master prompt "SỔ VÀ CHI TRẢ"; AC26, AC30-AC37).
 *
 * - Batch Draft KHÔNG reserve (AC30). Submit đủ điều kiện mới reserve NGUYÊN TỬ từng item bằng postEntry Reserve
 *   (source_key `reserve:<payout_line_id>:<order_line_id>`); CHECK không âm của projection chặn reserve vượt số dư (AC32).
 * - content_hash gồm phiên bản hồ sơ nhận tiền (snapshot + hiện hành), gross, khấu trừ, phí, net, currency, cấu hình chi và dòng;
 *   đổi bất kỳ thành phần trọng yếu nào → hash đổi → approval cũ stale (AC34).
 * - Khấu trừ/phí lấy từ payout_settings đã xác nhận (không hardcode thuế). Thiếu cấu hình → net null + chặn gửi (AC31).
 * - Gửi App 05 qua callExternal với external_ref duy nhất mỗi dòng, lưu TRƯỚC khi gọi. HTTP ok chỉ là Sent; timeout → Unknown,
 *   giữ reservation; gửi lại phải tra cứu theo external_ref trước (AC35). Partial: chỉ dòng failed được gửi lại (AC36).
 * - Callback PayoutStatusChanged: chữ ký/timestamp do lib/webhook kiểm; ở đây kiểm source_version (cũ → bỏ qua có audit, AC37),
 *   đối chiếu số tiền; chỉ Succeeded đã đối chiếu mới Settle; Failed chắc chắn mới Unreserve; sau đó tính lại dòng có ngoại lệ
 *   reversal_on_reserved (AC26).
 * Mọi hàm nhận q của transaction (gọi được trong ctx.tx, job, webhook processor).
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { assertTransition, canTransition, divRoundHalfUp, newId, toMinor } from "@taki/domain";
import { contentHash } from "@taki/domain/server";
import { writeAudit, writeOutbox } from "@taki/runtime";
import { nextCode } from "./codes";
import { callExternal, lookupExternal } from "./connectors";
import { postEntry, recomputeLine } from "./ledger";

// ------------------------------------------------------------------ cấu hình chi (payout_settings)

export interface TaxRule {
  partner_kind: "company" | "collaborator" | "affiliate";
  withholding_bps: number;
  min_gross_minor: string | null;
  note?: string;
}
export interface TaxConfig {
  source_ref: string;
  rules: TaxRule[];
  fee_per_line_minor: string;
}
export interface SettingsRow {
  tax_configuration: TaxConfig | null;
  deductions_confirmed: boolean;
  eligibility_confirmed: boolean;
  documents_rule: string | null;
  payout_minimum_minor: string | null;
  confirmed_by: string | null;
  confirmed_at: string | null;
  note: string | null;
  version: number;
}
export interface Block {
  code: string;
  label: string;
  line_id?: string;
  partner_code?: string;
  order_line_id?: string | null;
}

export async function loadSettings(q: Queryable): Promise<SettingsRow | null> {
  const r = (await q.query<SettingsRow>("SELECT tax_configuration, deductions_confirmed, eligibility_confirmed, documents_rule, payout_minimum_minor::text payout_minimum_minor, confirmed_by, confirmed_at, note, version FROM payout_settings LIMIT 1")).rows[0];
  if (!r) return null;
  return { ...r, confirmed_at: r.confirmed_at ? new Date(r.confirmed_at).toISOString() : null };
}

/** Bảng kiểm cấu hình chi: thiếu bất kỳ mục nào → chưa sẵn sàng gửi (không tự điền giá trị). */
export function settingsReadiness(s: SettingsRow | null): { ready: boolean; items: { code: string; label: string; ok: boolean; detail: string }[] } {
  const items = [
    { code: "tax_not_configured", label: "Khấu trừ thuế và phí", ok: Boolean(s?.tax_configuration && s.deductions_confirmed), detail: s?.tax_configuration && s.deductions_confirmed ? `Đã xác nhận theo ${s.tax_configuration.source_ref}` : "Khấu trừ thuế chưa được cấu hình xác nhận" },
    { code: "payout_eligibility_not_confirmed", label: "Điều kiện chi", ok: Boolean(s?.eligibility_confirmed), detail: s?.eligibility_confirmed ? "Đã xác nhận" : "Điều kiện chi và hồ sơ nhận tiền chưa xác nhận" },
    { code: "documents_not_confirmed", label: "Chứng từ chi", ok: Boolean(s?.documents_rule), detail: s?.documents_rule ?? "Quy tắc chứng từ chưa xác nhận" },
    { code: "payout_minimum_not_configured", label: "Ngưỡng chi", ok: s?.payout_minimum_minor !== null && s?.payout_minimum_minor !== undefined, detail: s?.payout_minimum_minor !== null && s?.payout_minimum_minor !== undefined ? `Tối thiểu ${s.payout_minimum_minor} đ mỗi dòng` : "Ngưỡng chi chưa xác nhận" }
  ];
  return { ready: items.every((i) => i.ok), items };
}

/** Khấu trừ + phí cho một dòng theo cấu hình ĐÃ XÁC NHẬN; null = chưa xác định được (không đoán, không mặc định 0). */
export function deductionsFor(s: SettingsRow | null, partnerKind: string, gross: bigint): { deductions: bigint | null; fees: bigint | null; net: bigint | null; missing: string | null } {
  const ready = settingsReadiness(s).ready;
  if (!ready || !s?.tax_configuration) return { deductions: null, fees: null, net: null, missing: "settings" };
  const rule = s.tax_configuration.rules.find((r) => r.partner_kind === partnerKind);
  if (!rule) return { deductions: null, fees: null, net: null, missing: "rule" };
  const applies = rule.min_gross_minor === null || gross >= toMinor(rule.min_gross_minor);
  const deductions = applies ? divRoundHalfUp(gross * BigInt(rule.withholding_bps), 10000n) : 0n;
  const fees = toMinor(s.tax_configuration.fee_per_line_minor ?? "0");
  return { deductions, fees, net: gross - deductions - fees, missing: null };
}

// ------------------------------------------------------------------ hồ sơ nhận tiền

export interface ProfileRow {
  id: string;
  partner_id: string;
  profile_version: number;
  state: string;
  bank_name: string;
  account_holder: string;
  account_last4: string;
  fingerprint: string;
  requested_by: string;
  requested_at: string;
  step_up_at: string | null;
  cooldown_until: string | null;
  verified_by: string | null;
  verified_at: string | null;
  decision_reason: string | null;
  created_at: string;
  version: number;
}

const PROFILE_COLS = "id, partner_id, profile_version, state, bank_name, account_holder, account_last4, fingerprint, requested_by, requested_at, step_up_at, cooldown_until, verified_by, verified_at, decision_reason, created_at, version";

export async function profilesOf(q: Queryable, partnerIds: string[]): Promise<ProfileRow[]> {
  if (!partnerIds.length) return [];
  return (await q.query<ProfileRow>(`SELECT ${PROFILE_COLS} FROM payout_profiles WHERE partner_id = ANY($1) ORDER BY partner_id, profile_version DESC`, [partnerIds])).rows;
}

/** Hồ sơ hiện hành của đối tác: phiên bản mới nhất còn hiệu lực (chờ xác minh hoặc đã xác minh). */
export function currentProfileOf(rows: ProfileRow[], partnerId: string): ProfileRow | null {
  return rows.find((r) => r.partner_id === partnerId && (r.state === "pending_verification" || r.state === "verified")) ?? null;
}

// ------------------------------------------------------------------ batch tính toán

export interface BatchRow {
  id: string;
  code: string;
  state: string;
  period_code: string | null;
  currency: string;
  gross_minor: string;
  deductions_minor: string | null;
  fees_minor: string | null;
  net_minor: string | null;
  content_hash: string;
  blocking: Block[];
  maker_member_id: string;
  submitted_at: string | null;
  approver_member_id: string | null;
  approved_hash: string | null;
  approved_at: string | null;
  approval_invalidated_reason: string | null;
  dispatched_by: string | null;
  dispatched_at: string | null;
  historical: boolean;
  note: string | null;
  created_at: string;
  updated_at: string;
  version: number;
}

export interface Item {
  order_line_id: string | null;
  amount_minor: string;
}

export interface LineRow {
  id: string;
  batch_id: string;
  partner_id: string;
  statement_id: string | null;
  gross_minor: string;
  deductions_minor: string | null;
  fees_minor: string | null;
  net_minor: string | null;
  currency: string;
  profile_id: string | null;
  profile_version: number | null;
  items: Item[];
  status: string;
  external_ref: string | null;
  source_version: number;
  attempts: number;
  last_error: string | null;
  hold_reason: string | null;
  updated_at: string;
  version: number;
}

export const BATCH_COLS = "id, code, state, period_code, currency, gross_minor::text gross_minor, deductions_minor::text deductions_minor, fees_minor::text fees_minor, net_minor::text net_minor, content_hash, blocking, maker_member_id, submitted_at, approver_member_id, approved_hash, approved_at, approval_invalidated_reason, dispatched_by, dispatched_at, historical, note, created_at, updated_at, version";
export const LINE_COLS = "id, batch_id, partner_id, statement_id, gross_minor::text gross_minor, deductions_minor::text deductions_minor, fees_minor::text fees_minor, net_minor::text net_minor, currency, profile_id, profile_version, items, status, external_ref, source_version, attempts, last_error, hold_reason, updated_at, version";

export function normItems(items: unknown): Item[] {
  return (Array.isArray(items) ? items : []).map((i: any) => ({ order_line_id: i?.order_line_id ?? null, amount_minor: toMinor(i?.amount_minor ?? 0).toString() }));
}

export async function loadBatch(q: Queryable, idOrCode: string): Promise<BatchRow | null> {
  const b = (await q.query<BatchRow>(`SELECT ${BATCH_COLS} FROM payout_batches WHERE id = $1 OR code = $1`, [idOrCode])).rows[0];
  return b ?? null;
}

export async function loadLines(q: Queryable, batchId: string): Promise<LineRow[]> {
  return (await q.query<LineRow>(`SELECT ${LINE_COLS} FROM payout_lines WHERE batch_id = $1 ORDER BY id`, [batchId])).rows.map((l) => ({ ...l, items: normItems(l.items) }));
}

export async function loadLine(q: Queryable, idOrRef: string): Promise<LineRow | null> {
  const l = (await q.query<LineRow>(`SELECT ${LINE_COLS} FROM payout_lines WHERE id = $1 OR external_ref = $1`, [idOrRef])).rows[0];
  return l ? { ...l, items: normItems(l.items) } : null;
}

/** Lý do giữ riêng từng dòng hàng (khiếu nại có giữ tiền, hồ sơ rủi ro mở, ngoại lệ hoa hồng mở). */
export async function lineHolds(q: Queryable, lineIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!lineIds.length) return out;
  const d = (await q.query<{ order_line_id: string; code: string }>("SELECT order_line_id, code FROM disputes WHERE order_line_id = ANY($1) AND state IN ('open','investigating') AND hold_minor IS NOT NULL", [lineIds])).rows;
  for (const r of d) out.set(r.order_line_id, `Đang khiếu nại ${r.code}: chỉ giữ riêng dòng này`);
  const rk = (await q.query<{ code: string; order_line_ids: string[] }>("SELECT code, order_line_ids FROM risk_cases WHERE state IN ('open','investigating') AND order_line_ids && $1::text[]", [lineIds])).rows;
  for (const r of rk) for (const l of r.order_line_ids) if (lineIds.includes(l) && !out.has(l)) out.set(l, `Đang kiểm tra rủi ro ${r.code}`);
  const ex = (await q.query<{ order_line_id: string; code: string }>("SELECT order_line_id, code FROM commission_exceptions WHERE order_line_id = ANY($1) AND state = 'open'", [lineIds])).rows;
  for (const r of ex) if (!out.has(r.order_line_id)) out.set(r.order_line_id, `Có ngoại lệ hoa hồng ${r.code} chưa xử lý`);
  return out;
}

export interface LineComputed {
  row: LineRow;
  partner: { id: string; code: string; name: string; kind: string };
  statement: { id: string; code: string; state: string; revision: number } | null;
  profile: ProfileRow | null;
  current_profile: ProfileRow | null;
  deductions: bigint | null;
  fees: bigint | null;
  net: bigint | null;
  blocking: Block[];
}

export interface BatchComputed {
  batch: BatchRow;
  lines: LineComputed[];
  settings: SettingsRow | null;
  readiness: ReturnType<typeof settingsReadiness>;
  blocking: Block[];
  gross: bigint;
  deductions: bigint | null;
  fees: bigint | null;
  net: bigint | null;
  reserved: bigint;
  hash: string;
}

const ACTIVE_LINE = new Set(["reserved", "sent", "processing", "unknown"]);
const TERMINAL_LINE = new Set(["succeeded", "cancelled"]);

/**
 * Tính trạng thái hiện tại của batch: khấu trừ/net theo cấu hình đã xác nhận, điều kiện chặn từng dòng, hash nội dung.
 * resnapshot = true: tính như khi người lập chốt lại theo hồ sơ nhận tiền hiện hành (dùng khi gửi duyệt lại sau đổi tài khoản).
 */
export async function computeBatch(q: Queryable, idOrCode: string, opts: { resnapshot?: boolean } = {}): Promise<BatchComputed> {
  const batch = await loadBatch(q, idOrCode);
  if (!batch) throw new DomainError("NOT_FOUND");
  const rows = await loadLines(q, batch.id);
  const settings = await loadSettings(q);
  const readiness = settingsReadiness(settings);
  const partnerIds = [...new Set(rows.map((l) => l.partner_id))];
  const partners = new Map((await q.query<{ id: string; code: string; name: string; kind: string }>("SELECT id, code, name, kind FROM partners WHERE id = ANY($1)", [partnerIds])).rows.map((p) => [p.id, p]));
  const stIds = rows.map((l) => l.statement_id).filter(Boolean) as string[];
  const statements = new Map((await q.query<{ id: string; code: string; state: string; revision: number }>("SELECT id, code, state, revision FROM statements WHERE id = ANY($1)", [stIds])).rows.map((s) => [s.id, s]));
  const allProfiles = await profilesOf(q, partnerIds);
  const itemLineIds = rows.flatMap((l) => l.items.map((i) => i.order_line_id)).filter(Boolean) as string[];
  const holds = await lineHolds(q, itemLineIds);
  const avail = new Map((await q.query<{ order_line_id: string; partner_id: string; a: string }>("SELECT order_line_id, partner_id, available_minor::text a FROM line_balances WHERE order_line_id = ANY($1)", [itemLineIds])).rows.map((r) => [`${r.order_line_id}|${r.partner_id}`, BigInt(r.a)]));
  const pAvail = new Map((await q.query<{ partner_id: string; a: string }>("SELECT partner_id, available_minor::text a FROM partner_balances WHERE partner_id = ANY($1)", [partnerIds])).rows.map((r) => [r.partner_id, BigInt(r.a)]));

  const blocking: Block[] = [];
  const live = !batch.historical && !["closed", "cancelled", "rejected"].includes(batch.state);
  if (live) for (const i of readiness.items) if (!i.ok) blocking.push({ code: i.code, label: i.detail });

  const lines: LineComputed[] = rows.map((row) => {
    const partner = partners.get(row.partner_id) ?? { id: row.partner_id, code: row.partner_id, name: "", kind: "" };
    const current = currentProfileOf(allProfiles, row.partner_id);
    const snapshot = allProfiles.find((p) => p.id === row.profile_id) ?? null;
    const profile = opts.resnapshot && !["succeeded", "cancelled"].includes(row.status) ? current : snapshot;
    const gross = toMinor(row.gross_minor);
    const d = deductionsFor(settings, partner.kind, gross);
    const lb: Block[] = [];
    const add = (code: string, label: string, order_line_id: string | null = null) => lb.push({ code, label, line_id: row.id, partner_code: partner.code, order_line_id });
    const st = row.statement_id ? statements.get(row.statement_id) ?? null : null;
    if (live && !TERMINAL_LINE.has(row.status)) {
      if (!profile) add("profile_missing", "Chưa có hồ sơ nhận tiền");
      else if (profile.state !== "verified") add("profile_unverified", `Tài khoản nhận tiền v${profile.profile_version} chưa xác minh độc lập`);
      if (profile && current && current.profile_version !== profile.profile_version) add("profile_changed", `Hồ sơ nhận tiền đã đổi sang v${current.profile_version}: cần xác minh và duyệt lại`);
      if (readiness.ready && d.missing === "rule") add("tax_rule_missing", `Chưa có cấu hình khấu trừ cho loại chủ thể của ${partner.code}`);
      if (readiness.ready && settings?.payout_minimum_minor !== null && settings?.payout_minimum_minor !== undefined && gross < toMinor(settings.payout_minimum_minor)) add("below_minimum", "Dưới ngưỡng chi đã cấu hình");
      if (d.net !== null && d.net < 0n) add("net_negative", "Khấu trừ và phí vượt gross");
      if (row.hold_reason) add("line_hold", row.hold_reason);
      if (st?.state === "disputed") add("statement_disputed", `Bảng kê ${st.code} đang bị khiếu nại`);
      if (st?.state === "superseded") add("statement_superseded", `Bảng kê ${st.code} đã có bản thay thế`);
      for (const it of row.items) {
        if (it.order_line_id && holds.has(it.order_line_id)) add("item_on_hold", holds.get(it.order_line_id)!, it.order_line_id);
        if (row.status === "draft") {
          const have = it.order_line_id ? avail.get(`${it.order_line_id}|${row.partner_id}`) ?? 0n : pAvail.get(row.partner_id) ?? 0n;
          if (have < toMinor(it.amount_minor)) add("available_changed", `Số khả dụng của ${it.order_line_id ?? "đối tác"} đã thay đổi; lập lại đợt chi`, it.order_line_id);
        }
      }
    }
    blocking.push(...lb);
    return { row, partner, statement: st, profile, current_profile: current, deductions: d.deductions, fees: d.fees, net: d.net, blocking: lb };
  });

  const sum = (f: (l: LineComputed) => bigint | null): bigint | null => {
    let s = 0n;
    for (const l of lines) {
      const v = f(l);
      if (v === null) return null;
      s += v;
    }
    return s;
  };
  const gross = sum((l) => toMinor(l.row.gross_minor)) ?? 0n;
  // Batch lịch sử/đã đóng: giữ số đã chốt; batch sống: tính theo cấu hình hiện hành
  const frozen = batch.historical || ["closed"].includes(batch.state);
  const deductions = frozen ? (batch.deductions_minor === null ? null : BigInt(batch.deductions_minor)) : lines.length ? sum((l) => l.deductions) : null;
  const fees = frozen ? (batch.fees_minor === null ? null : BigInt(batch.fees_minor)) : lines.length ? sum((l) => l.fees) : null;
  const net = frozen ? (batch.net_minor === null ? null : BigInt(batch.net_minor)) : lines.length ? sum((l) => l.net) : null;
  const reserved = lines.filter((l) => ACTIVE_LINE.has(l.row.status)).reduce((s, l) => s + toMinor(l.row.gross_minor), 0n);
  const hash = contentHash({
    batch: batch.code,
    currency: batch.currency,
    gross: gross.toString(),
    deductions: deductions?.toString() ?? null,
    fees: fees?.toString() ?? null,
    net: net?.toString() ?? null,
    settings_version: settings?.version ?? null,
    lines: lines.map((l) => ({
      line: l.row.id,
      partner: l.row.partner_id,
      statement: l.row.statement_id,
      profile_id: l.profile?.id ?? null,
      profile_version: l.profile?.profile_version ?? null,
      profile_fingerprint: l.profile?.fingerprint ?? null,
      current_profile_version: l.current_profile?.profile_version ?? null,
      gross: l.row.gross_minor,
      deductions: l.deductions?.toString() ?? null,
      fees: l.fees?.toString() ?? null,
      net: l.net?.toString() ?? null,
      currency: l.row.currency,
      items: l.row.items
    }))
  });
  return { batch, lines, settings, readiness, blocking, gross, deductions, fees, net, reserved, hash };
}

// ------------------------------------------------------------------ bút toán giữ / giải phóng / tất toán theo dòng chi

function isCheckViolation(e: unknown): boolean {
  const x = e as { code?: string; message?: string };
  return x?.code === "23514" || /check constraint/i.test(String(x?.message ?? ""));
}

async function reserveCycle(q: Queryable, payoutLineId: string, orderLineId: string | null): Promise<number> {
  const r = (await q.query<{ n: number }>("SELECT count(*)::int n FROM commission_entries WHERE payout_line_id = $1 AND type = 'Reserve' AND order_line_id IS NOT DISTINCT FROM $2", [payoutLineId, orderLineId])).rows[0];
  return Number(r?.n ?? 0);
}

const keyPart = (ol: string | null) => ol ?? "partner";
const cycleSuffix = (n: number) => (n > 1 ? `:c${n}` : "");

/** Reserve từng item (Available → Reserved). Vượt số dư → INSUFFICIENT_BALANCE (CHECK không âm ở projection, AC32). */
export async function reserveLine(q: Queryable, tenantId: string, line: LineRow, policyByLine: Map<string, string | null>, actorId: string, at: string, reason: string): Promise<string[]> {
  const codes: string[] = [];
  for (const it of line.items) {
    const cycle = (await reserveCycle(q, line.id, it.order_line_id)) + 1;
    try {
      const e = await postEntry(q, tenantId, { partner_id: line.partner_id, order_line_id: it.order_line_id, policy_version_id: it.order_line_id ? policyByLine.get(it.order_line_id) ?? null : null, type: "Reserve", amount: toMinor(it.amount_minor), from_bucket: "Available", to_bucket: "Reserved", source_key: `reserve:${line.id}:${keyPart(it.order_line_id)}${cycleSuffix(cycle)}`, payout_line_id: line.id, reason, actor_id: actorId, occurred_at: at });
      codes.push(e.code);
    } catch (err) {
      if (isCheckViolation(err)) throw new DomainError("INSUFFICIENT_BALANCE", `Số khả dụng không đủ để giữ ${it.amount_minor} đ cho ${it.order_line_id ?? "đối tác"} (có thể đã được giữ cho lệnh khác)`, { context: { payout_line_id: line.id, order_line_id: it.order_line_id } });
      throw err;
    }
  }
  return codes;
}

/** Unreserve (Reserved → Available): chỉ khi huỷ trước gửi, bị từ chối duyệt hoặc thất bại CHẮC CHẮN. */
export async function unreserveLine(q: Queryable, tenantId: string, line: LineRow, actorId: string, at: string, reason: string): Promise<string[]> {
  const codes: string[] = [];
  for (const it of line.items) {
    const cycle = await reserveCycle(q, line.id, it.order_line_id);
    if (cycle < 1) continue;
    const e = await postEntry(q, tenantId, { partner_id: line.partner_id, order_line_id: it.order_line_id, type: "Unreserve", amount: toMinor(it.amount_minor), from_bucket: "Reserved", to_bucket: "Available", source_key: `unreserve:${line.id}:${keyPart(it.order_line_id)}${cycleSuffix(cycle)}`, payout_line_id: line.id, reason, actor_id: actorId, occurred_at: at });
    codes.push(e.code);
  }
  return codes;
}

/** Settle (Reserved → Paid): CHỈ sau kết quả thành công đã đối chiếu. */
export async function settleLine(q: Queryable, tenantId: string, line: LineRow, sourceRef: string, actorId: string, at: string): Promise<string[]> {
  const codes: string[] = [];
  for (const it of line.items) {
    const e = await postEntry(q, tenantId, { partner_id: line.partner_id, order_line_id: it.order_line_id, type: "Settle", amount: toMinor(it.amount_minor), from_bucket: "Reserved", to_bucket: "Paid", source_key: `settle:${line.id}:${keyPart(it.order_line_id)}`, source_ref: sourceRef, payout_line_id: line.id, reason: "Kết quả chi thành công đã đối chiếu với App 05", actor_id: actorId, occurred_at: at });
    codes.push(e.code);
  }
  return codes;
}

export async function policiesOfLines(q: Queryable, lineIds: string[]): Promise<Map<string, string | null>> {
  if (!lineIds.length) return new Map();
  return new Map((await q.query<{ id: string; policy_version_id: string | null }>("SELECT id, policy_version_id FROM order_lines WHERE id = ANY($1)", [lineIds])).rows.map((r) => [r.id, r.policy_version_id]));
}

// ------------------------------------------------------------------ gửi App 05 (mô phỏng), tra cứu, cập nhật trạng thái

export function externalRefFor(batchCode: string, partnerCode: string, lineId: string, attempt: number): string {
  const tail = lineId.replace(/[^a-zA-Z0-9]/g, "").slice(-6).toUpperCase();
  return `PAYREQ-${batchCode}-${partnerCode}-${tail}${attempt > 1 ? `-A${attempt}` : ""}`;
}

/** Gọi App 05 cho một dòng đã gán external_ref (đã commit trước đó). ok → Sent (KHÔNG phải Paid); timeout/lỗi → Unknown giữ reservation. */
export async function sendLine(q: Queryable, tenantId: string, line: LineRow, info: { partner_code: string; profile_fingerprint: string | null; actorId: string; at: string }): Promise<{ outcome: string; status: string; error: string | null }> {
  if (!line.external_ref) throw new DomainError("CONFLICT", "Dòng chưa có external_ref; không gọi ra ngoài khi chưa lưu mã tham chiếu");
  const payload = { external_ref: line.external_ref, partner_code: info.partner_code, gross_minor: line.gross_minor, deductions_minor: line.deductions_minor, fees_minor: line.fees_minor, net_minor: line.net_minor, currency: line.currency, profile_version: line.profile_version, profile_fingerprint: info.profile_fingerprint };
  const r = await callExternal(q, { tenantId, kind: "app05", operation: "payout.request", requestKey: line.external_ref, object: { type: "payout_line", id: line.id }, actor: info.actorId, at: info.at, payload, exec: () => ({ external_id: `APP05-${line.external_ref}`, state: "accepted", data: { source_version: 1, gross_minor: line.gross_minor, net_minor: line.net_minor } }) });
  const attempt = await q.query<{ id: string }>("SELECT id FROM payment_attempts WHERE external_ref = $1", [line.external_ref]);
  if (r.outcome === "ok") {
    const status = line.status === "unknown" || line.status === "reserved" ? "sent" : line.status;
    if (status !== line.status) assertTransition("payout_line", line.status, status);
    await q.query("UPDATE payout_lines SET status = $2, last_error = NULL, updated_at = $3, version = version + 1 WHERE id = $1", [line.id, status, info.at]);
    if (attempt.rows[0]) await q.query("UPDATE payment_attempts SET status = 'sent', provider_ref = $2, note = $3 WHERE id = $1", [attempt.rows[0].id, r.external_id, "App 05 đã tiếp nhận yêu cầu (HTTP ok chỉ chứng minh tiếp nhận, chưa phải đã chi)"]);
    return { outcome: "ok", status, error: null };
  }
  const msg = r.outcome === "timeout" ? "Hết thời gian chờ App 05: kết quả chưa rõ, giữ reservation; tra cứu theo external_ref trước khi gửi lại" : `App 05 trả lỗi (${r.error ?? "không rõ"}): giữ reservation; tra cứu trước khi gửi lại`;
  if (line.status !== "unknown") assertTransition("payout_line", line.status, "unknown");
  await q.query("UPDATE payout_lines SET status = 'unknown', last_error = $2, updated_at = $3, version = version + 1 WHERE id = $1", [line.id, msg, info.at]);
  if (attempt.rows[0]) await q.query("UPDATE payment_attempts SET status = 'unknown', note = $2 WHERE id = $1", [attempt.rows[0].id, msg]);
  return { outcome: r.outcome, status: "unknown", error: msg };
}

/** Tạo bản ghi PaymentAttempt (gross/khấu trừ/phí/net riêng) trước khi gọi ra ngoài. */
export async function createAttempt(q: Queryable, tenantId: string, line: LineRow, externalRef: string, requestHash: string, at: string): Promise<string> {
  const code = await nextCode(q, tenantId, "PAY");
  await q.query("INSERT INTO payment_attempts (id, tenant_id, code, payout_line_id, partner_id, external_ref, request_hash, provider_ref, status, gross_minor, deductions_minor, fees_minor, net_minor, currency, source_version, note, created_at, result_at) VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,'unknown',$8,$9,$10,$11,$12,0,$13,$14,NULL)", [newId("pay"), tenantId, code, line.id, line.partner_id, externalRef, requestHash, line.gross_minor, line.deductions_minor, line.fees_minor, line.net_minor, line.currency, "Đã lưu external_ref, đang chờ phản hồi App 05", at]);
  return code;
}

export interface StatusInput {
  external_ref: string;
  status: string;
  source_version: number;
  provider_ref?: string | null;
  gross_minor?: string | number | null;
  deductions_minor?: string | number | null;
  fees_minor?: string | number | null;
  net_minor?: string | number | null;
  reason?: string | null;
}

const STATUS_ALIASES: Record<string, string> = { sent: "sent", accepted: "sent", processing: "processing", succeeded: "succeeded", success: "succeeded", failed: "failed", failure: "failed" };

/**
 * Áp kết quả chi từ App 05 (callback đã xác thực chữ ký hoặc tra cứu chủ động). Ghi payout_status_events cho MỌI lần nhận,
 * kể cả bị bỏ qua (cũ, sai số tiền, sai chuyển trạng thái) để đối chiếu (AC37).
 */
export async function applyPayoutStatus(q: Queryable, tenantId: string, input: StatusInput, meta: { at: string; via: "webhook" | "query"; actorId: string; traceId: string }): Promise<{ outcome: string; line_id: string | null; status: string | null }> {
  const status = STATUS_ALIASES[String(input.status ?? "").toLowerCase()] ?? null;
  const ev = async (lineId: string | null, outcome: string) => {
    await q.query("INSERT INTO payout_status_events (id, tenant_id, payout_line_id, external_ref, status, source_version, outcome, received_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [newId("pse"), tenantId, lineId, String(input.external_ref ?? "").slice(0, 120), String(input.status ?? "").slice(0, 40), Number.isInteger(input.source_version) ? input.source_version : -1, outcome, meta.at]);
  };
  const audit = (objectId: string, action: string, summary: string, outcome: "allowed" | "denied" = "allowed") => writeAudit(q, { tenant_id: tenantId, actor_id: meta.actorId, actor_name: meta.via === "webhook" ? "App 05 (callback đã xác thực)" : "Tra cứu App 05", actor_type: "system", action, object_type: "payout_line", object_id: objectId, summary, trace_id: meta.traceId, at: meta.at, outcome });
  if (!status || !Number.isInteger(input.source_version) || input.source_version < 0) {
    await ev(null, "invalid_payload");
    await audit(String(input.external_ref ?? "unknown").slice(0, 80), "payout.callback_invalid", "Callback trạng thái chi thiếu trường hoặc trạng thái không hợp lệ; bỏ qua", "denied");
    return { outcome: "invalid_payload", line_id: null, status: null };
  }
  let line = await loadLine(q, input.external_ref);
  if (!line) {
    const old = (await q.query<{ payout_line_id: string | null }>("SELECT payout_line_id FROM payment_attempts WHERE external_ref = $1", [input.external_ref])).rows[0];
    if (old?.payout_line_id) {
      await ev(old.payout_line_id, "ignored_superseded_attempt");
      await audit(old.payout_line_id, "payout.callback_old_attempt", `Callback ${status} cho lần gửi cũ ${input.external_ref}: không áp, cần đối chiếu thủ công`, "denied");
      if (status === "succeeded") await q.query("UPDATE payout_lines SET last_error = $2, updated_at = $3, version = version + 1 WHERE id = $1", [old.payout_line_id, `App 05 báo lần gửi cũ ${input.external_ref} thành công: cần đối chiếu trước mọi thao tác`, meta.at]);
      return { outcome: "ignored_superseded_attempt", line_id: old.payout_line_id, status: null };
    }
    await ev(null, "unknown_ref");
    await audit(String(input.external_ref).slice(0, 80), "payout.callback_unknown_ref", "Callback không khớp external_ref nào; bỏ qua", "denied");
    return { outcome: "unknown_ref", line_id: null, status: null };
  }
  if (input.source_version <= line.source_version) {
    await ev(line.id, "ignored_stale");
    await audit(line.id, "payout.callback_ignored_stale", `Bỏ qua trạng thái ${status} v${input.source_version} (đã có v${line.source_version}); không đổi sổ`, "denied");
    return { outcome: "ignored_stale", line_id: line.id, status: line.status };
  }
  if (line.status === status) {
    await q.query("UPDATE payout_lines SET source_version = $2, updated_at = $3, version = version + 1 WHERE id = $1", [line.id, input.source_version, meta.at]);
    await ev(line.id, "duplicate_state");
    return { outcome: "duplicate_state", line_id: line.id, status };
  }
  if (!canTransition("payout_line", line.status, status)) {
    await ev(line.id, "invalid_transition");
    await audit(line.id, "payout.callback_invalid_transition", `Không chuyển ${line.status} → ${status}; bỏ qua và chờ đối chiếu`, "denied");
    return { outcome: "invalid_transition", line_id: line.id, status: line.status };
  }
  if (status === "succeeded") {
    const grossOk = input.gross_minor === undefined || input.gross_minor === null || toMinor(input.gross_minor) === toMinor(line.gross_minor);
    const netOk = input.net_minor === undefined || input.net_minor === null || line.net_minor === null || toMinor(input.net_minor) === toMinor(line.net_minor);
    if (!grossOk || !netOk) {
      await q.query("UPDATE payout_lines SET last_error = $2, updated_at = $3, version = version + 1 WHERE id = $1", [line.id, "Kết quả thành công nhưng số tiền không khớp lệnh: chưa ghi Đã chi, cần đối chiếu", meta.at]);
      await ev(line.id, "amount_mismatch");
      await audit(line.id, "payout.callback_amount_mismatch", "Số tiền trong kết quả không khớp lệnh chi; không Settle", "denied");
      return { outcome: "amount_mismatch", line_id: line.id, status: line.status };
    }
  }
  const attempt = (await q.query<{ id: string; code: string }>("SELECT id, code FROM payment_attempts WHERE external_ref = $1", [line.external_ref])).rows[0];
  let entries: string[] = [];
  if (status === "succeeded") {
    entries = await settleLine(q, tenantId, line, attempt?.code ?? line.external_ref ?? line.id, meta.actorId, meta.at);
    await q.query("UPDATE payout_lines SET status = 'succeeded', source_version = $2, last_error = NULL, updated_at = $3, version = version + 1 WHERE id = $1", [line.id, input.source_version, meta.at]);
    if (attempt) await q.query("UPDATE payment_attempts SET status = 'succeeded', provider_ref = COALESCE($2, provider_ref), gross_minor = $3, deductions_minor = $4, fees_minor = $5, net_minor = $6, source_version = $7, result_at = $8, note = $9 WHERE id = $1", [attempt.id, input.provider_ref ?? null, line.gross_minor, input.deductions_minor ?? line.deductions_minor, input.fees_minor ?? line.fees_minor, input.net_minor ?? line.net_minor, input.source_version, meta.at, "Thành công đã đối chiếu số tiền; tiền thực nhận theo net"]);
  } else if (status === "failed") {
    entries = await unreserveLine(q, tenantId, line, meta.actorId, meta.at, "Thất bại chắc chắn từ App 05: giải phóng reservation");
    await q.query("UPDATE payout_lines SET status = 'failed', source_version = $2, last_error = $3, updated_at = $4, version = version + 1 WHERE id = $1", [line.id, input.source_version, input.reason ? `App 05: ${String(input.reason).slice(0, 200)}` : "App 05 báo thất bại chắc chắn", meta.at]);
    if (attempt) await q.query("UPDATE payment_attempts SET status = 'failed', provider_ref = COALESCE($2, provider_ref), source_version = $3, result_at = $4, note = $5 WHERE id = $1", [attempt.id, input.provider_ref ?? null, input.source_version, meta.at, "Thất bại chắc chắn"]);
  } else {
    await q.query("UPDATE payout_lines SET status = $2, source_version = $3, updated_at = $4, version = version + 1 WHERE id = $1", [line.id, status, input.source_version, meta.at]);
    if (attempt) await q.query("UPDATE payment_attempts SET status = $2, provider_ref = COALESCE($3, provider_ref), source_version = $4 WHERE id = $1", [attempt.id, status, input.provider_ref ?? null, input.source_version]);
  }
  await ev(line.id, "applied");
  line = (await loadLine(q, line.id))!;
  await audit(line.id, "payout.status_applied", `Dòng chi ${line.external_ref}: ${status} (v${input.source_version}, qua ${meta.via})${entries.length ? `; bút toán ${entries.join(", ")}` : ""}`);
  await writeOutbox(q, { tenant_id: tenantId, aggregate_type: "payout_line", aggregate_id: line.id, aggregate_version: line.version, type: "PayoutLineStatusChanged", payload: { id: line.id, version: line.version, status, source_version: input.source_version }, correlation_id: meta.traceId, actor_ref: meta.actorId, at: meta.at });
  if (status === "succeeded" || status === "failed") await recomputeHeldLines(q, tenantId, line, status, meta.actorId, meta.at);
  await rollupBatch(q, tenantId, line.batch_id, meta.actorId, meta.at, meta.traceId);
  return { outcome: "applied", line_id: line.id, status };
}

/** Sau khi lệnh chi có kết quả xác định: tính lại các dòng có ngoại lệ "hoàn chạm khoản đang giữ" (AC26). */
export async function recomputeHeldLines(q: Queryable, tenantId: string, line: LineRow, status: string, actorId: string, at: string): Promise<string[]> {
  const ids = line.items.map((i) => i.order_line_id).filter(Boolean) as string[];
  if (!ids.length) return [];
  const exc = (await q.query<{ id: string; code: string; order_line_id: string; source_ref: string | null }>("SELECT id, code, order_line_id, source_ref FROM commission_exceptions WHERE kind = 'reversal_on_reserved' AND state = 'open' AND order_line_id = ANY($1)", [ids])).rows;
  const done: string[] = [];
  for (const x of exc) {
    const r = await recomputeLine(q, tenantId, x.order_line_id, { sourceKey: `${x.code}:${line.id}:${status}`, sourceRef: x.source_ref ?? x.code, actorId, at });
    if (r.status !== "blocked" && !r.exception_code) {
      await q.query("UPDATE commission_exceptions SET state = 'resolved', resolved_at = $2, resolved_by = $3, note = note || $4 WHERE id = $1 AND state = 'open'", [x.id, at, actorId, ` · Đã xử lý sau kết quả chi ${status}`]);
      done.push(x.code);
    }
  }
  return done;
}

/** Trạng thái batch theo các dòng: mọi dòng thành công → closed; còn dòng thất bại → exception; đang chạy → giữ sending. */
export async function rollupBatch(q: Queryable, tenantId: string, batchId: string, actorId: string, at: string, traceId: string): Promise<string> {
  const b = (await q.query<{ id: string; state: string; version: number }>("SELECT id, state, version FROM payout_batches WHERE id = $1", [batchId])).rows[0];
  if (!b || !["sending", "exception"].includes(b.state)) return b?.state ?? "missing";
  const st = (await q.query<{ status: string }>("SELECT status FROM payout_lines WHERE batch_id = $1", [batchId])).rows.map((r) => r.status);
  const settled = st.every((s) => s === "succeeded" || s === "cancelled");
  const anyFailed = st.some((s) => s === "failed");
  const inFlight = st.some((s) => ACTIVE_LINE.has(s));
  let next = b.state;
  if (settled) next = "closed";
  else if (anyFailed && !inFlight) next = "exception";
  else if (inFlight) next = "sending";
  if (next !== b.state) {
    assertTransition("batch", b.state, next);
    await q.query("UPDATE payout_batches SET state = $2, updated_at = $3, version = version + 1 WHERE id = $1", [b.id, next, at]);
    await writeAudit(q, { tenant_id: tenantId, actor_id: actorId, actor_type: "system", action: "payout_batch.rollup", object_type: "payout_batch", object_id: b.id, summary: `Đợt chi chuyển ${b.state} → ${next} theo kết quả từng dòng`, trace_id: traceId, at });
  }
  return next;
}

/** Tra cứu App 05 theo external_ref (bước bắt buộc trước khi gửi lại khi Unknown). */
export async function queryLine(q: Queryable, tenantId: string, line: LineRow, actorId: string, at: string, traceId: string): Promise<{ found: boolean; external_state: string | null; applied: string | null }> {
  if (!line.external_ref) throw new DomainError("CONFLICT", "Dòng chưa gửi App 05 nên không có mã tham chiếu để tra cứu");
  const r = await lookupExternal<{ source_version?: number; provider_ref?: string; gross_minor?: string; net_minor?: string; deductions_minor?: string; fees_minor?: string }>(q, { tenantId, kind: "app05", operation: "payout.request", requestKey: line.external_ref, object: { type: "payout_line", id: line.id }, actor: actorId, at });
  if (!r.found) {
    await q.query("UPDATE payout_lines SET last_error = $2, updated_at = $3, version = version + 1 WHERE id = $1", [line.id, "Tra cứu App 05: chưa nhận yêu cầu này; được gửi lại với CÙNG external_ref", at]);
    return { found: false, external_state: null, applied: null };
  }
  const extState = STATUS_ALIASES[String(r.state ?? "").toLowerCase()] ?? null;
  if (!extState) return { found: true, external_state: r.state, applied: null };
  const sv = Number(r.data?.source_version ?? 1);
  // Bên ngoài đã tiếp nhận: Unknown → Sent (không gửi lệnh mới); trạng thái sau hơn thì áp như callback có kiểm phiên bản
  if (extState === "sent" && line.status === "unknown") {
    assertTransition("payout_line", "unknown", "sent");
    await q.query("UPDATE payout_lines SET status = 'sent', source_version = GREATEST(source_version, $2), last_error = NULL, updated_at = $3, version = version + 1 WHERE id = $1", [line.id, sv, at]);
    await q.query("UPDATE payment_attempts SET status = 'sent', provider_ref = COALESCE(provider_ref, $1), note = $2 WHERE external_ref = $3", [r.external_id, "Tra cứu xác nhận App 05 đã tiếp nhận; không tạo lệnh mới", line.external_ref]);
    await writeAudit(q, { tenant_id: tenantId, actor_id: actorId, action: "payout.query_reconciled", object_type: "payout_line", object_id: line.id, summary: `Tra cứu ${line.external_ref}: App 05 đã tiếp nhận; chuyển Chưa rõ → Đã gửi, không gửi lại`, trace_id: traceId, at });
    return { found: true, external_state: r.state, applied: "sent" };
  }
  const applied = await applyPayoutStatus(q, tenantId, { external_ref: line.external_ref, status: extState, source_version: sv, provider_ref: r.data?.provider_ref ?? r.external_id, gross_minor: r.data?.gross_minor ?? null, net_minor: r.data?.net_minor ?? null }, { at, via: "query", actorId, traceId });
  return { found: true, external_state: r.state, applied: applied.outcome };
}
