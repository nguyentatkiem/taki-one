/**
 * S07 Nguồn dữ liệu và S08 Chất lượng dữ liệu.
 * - Nguồn: trạng thái, watermark, cadence, mapping version; ánh xạ trường kiểm kiểu và event id ổn định; không hiển thị secret.
 * - Đồng bộ lại: tạo sync_jobs queued + enqueueJob(queue 'sync'); worker nhúng chạy, job partial ghi accepted/rejected.
 * - Webhook test: ghi webhook_receipts; gửi lại cùng event_id chỉ tạo một bản ghi nghiệp vụ (lead, ON CONFLICT DO NOTHING) (T12).
 * - Chất lượng: evaluateQuality theo quality_policy riêng từng nguồn; completeness theo ngày kỳ vọng từng tài khoản (T14);
 *   nguồn lỗi chỉ chặn quyết định phụ thuộc nguồn đó (và đúng tài khoản thiếu dữ liệu), không chặn đọc tài khoản khác.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, permissionsForRoles } from "@taki/contracts";
import { evaluateQuality, localDate, newId } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { enqueueJob } from "@taki/runtime";
import type { Queryable } from "@taki/db";
import type { ServerDeps } from "../server";
import type { Ctx } from "../context";
import { iso, minor, pageOf, sendOk, ymd } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { audit, outbox } from "../lib/audit";
import { resolvePeriod } from "../lib/metrics";

// ---------------------------------------------------------------------------
// Danh mục loại nguồn (schema minh hoạ do adapter đọc từ nguồn, không phải payload nền tảng thật)
// ---------------------------------------------------------------------------
type FieldType = "string" | "date" | "datetime" | "money" | "integer" | "currency";
interface SourceField { key: string; type: FieldType; label: string; stable?: boolean; pii?: boolean; note?: string }
interface TargetField { key: string; type: FieldType; label: string; required: boolean; pii?: boolean }
interface Policy { max_freshness_hours: number; min_completeness: number; max_duplicate_ratio: number; max_reconciliation_delta: number; version: number }
interface ConnectorDef {
  label: string;
  data_label: string;
  provider_key: string;
  /** Nguồn số liệu quảng cáo của nền tảng nào (dùng tính completeness theo tài khoản, đối soát). */
  metric_provider?: "meta" | "tiktok" | "google";
  /** Ánh xạ do adapter quản lý theo API version: không cho sửa tay. */
  editable_mapping: boolean;
  event_based: boolean;
  duplicates_measured: boolean;
  connection_provider?: string;
  source_fields: SourceField[];
  target_fields: TargetField[];
  default_mapping?: { source_field: string; target_field: string }[];
  default_event_id?: string;
  default_policy: Policy;
}

const AD_SOURCE: SourceField[] = [
  { key: "date", type: "date", label: "Ngày báo cáo" },
  { key: "campaign_id", type: "string", label: "Mã chiến dịch", stable: true },
  { key: "spend", type: "money", label: "Chi tiêu" },
  { key: "impressions", type: "integer", label: "Lượt hiển thị" },
  { key: "clicks", type: "integer", label: "Lượt nhấp liên kết" },
  { key: "leads", type: "integer", label: "Lead nền tảng ghi nhận" },
  { key: "conversion_value", type: "money", label: "Giá trị chuyển đổi nền tảng tự nhận" }
];
const AD_TARGET: TargetField[] = [
  { key: "date", type: "date", label: "Ngày", required: true },
  { key: "entity_id", type: "string", label: "Đối tượng quảng cáo", required: true },
  { key: "spend", type: "money", label: "Chi tiêu", required: true },
  { key: "impressions", type: "integer", label: "Hiển thị", required: false },
  { key: "link_clicks", type: "integer", label: "Nhấp liên kết", required: false },
  { key: "platform_leads", type: "integer", label: "Lead nền tảng", required: false },
  { key: "platform_conversion_value", type: "money", label: "Giá trị nền tảng tự nhận", required: false }
];
const AD_MAPPING = [
  { source_field: "date", target_field: "date" },
  { source_field: "campaign_id", target_field: "entity_id" },
  { source_field: "spend", target_field: "spend" },
  { source_field: "impressions", target_field: "impressions" },
  { source_field: "clicks", target_field: "link_clicks" },
  { source_field: "leads", target_field: "platform_leads" },
  { source_field: "conversion_value", target_field: "platform_conversion_value" }
];
const pol = (fresh: number, comp = 1, dup = 0.01, rec = 0.03): Policy => ({ max_freshness_hours: fresh, min_completeness: comp, max_duplicate_ratio: dup, max_reconciliation_delta: rec, version: 1 });

const CONNECTORS: Record<string, ConnectorDef> = {
  meta_insights: { label: "Meta Ads", data_label: "Quảng cáo, chiến dịch", provider_key: "meta", metric_provider: "meta", editable_mapping: false, event_based: false, duplicates_measured: true, connection_provider: "meta", source_fields: AD_SOURCE, target_fields: AD_TARGET, default_mapping: AD_MAPPING, default_policy: pol(6) },
  tiktok_reporting: { label: "TikTok Ads", data_label: "Quảng cáo, chiến dịch", provider_key: "tiktok", metric_provider: "tiktok", editable_mapping: false, event_based: false, duplicates_measured: true, connection_provider: "tiktok", source_fields: AD_SOURCE, target_fields: AD_TARGET, default_mapping: AD_MAPPING, default_policy: pol(8) },
  google_ads_reporting: { label: "Google Ads", data_label: "Quảng cáo, từ khoá", provider_key: "google", metric_provider: "google", editable_mapping: false, event_based: false, duplicates_measured: true, connection_provider: "google", source_fields: AD_SOURCE, target_fields: AD_TARGET, default_mapping: AD_MAPPING, default_policy: pol(6) },
  tiktok_conversions: {
    label: "TikTok chuyển đổi", data_label: "Chuyển đổi lead form", provider_key: "tiktok", editable_mapping: false, event_based: true, duplicates_measured: false, connection_provider: "tiktok",
    source_fields: [{ key: "event_id", type: "string", label: "Mã sự kiện", stable: true }, { key: "conversion_time", type: "datetime", label: "Thời điểm chuyển đổi" }, { key: "campaign_id", type: "string", label: "Mã chiến dịch" }, { key: "event_type", type: "string", label: "Loại sự kiện" }],
    target_fields: [{ key: "source_event_id", type: "string", label: "Mã sự kiện nguồn", required: true }, { key: "occurred_at", type: "datetime", label: "Thời điểm", required: true }, { key: "campaign_entity_id", type: "string", label: "Chiến dịch", required: false }, { key: "event_name", type: "string", label: "Tên sự kiện", required: false }],
    default_mapping: [{ source_field: "event_id", target_field: "source_event_id" }, { source_field: "conversion_time", target_field: "occurred_at" }, { source_field: "campaign_id", target_field: "campaign_entity_id" }, { source_field: "event_type", target_field: "event_name" }],
    default_event_id: "event_id", default_policy: pol(24)
  },
  ga4: {
    label: "GA4", data_label: "Lưu lượng, chuyển đổi", provider_key: "ga4", editable_mapping: false, event_based: false, duplicates_measured: false, connection_provider: "ga4",
    source_fields: [{ key: "session_date", type: "date", label: "Ngày" }, { key: "sessions", type: "integer", label: "Phiên" }, { key: "conversions", type: "integer", label: "Chuyển đổi mục tiêu" }, { key: "source_medium", type: "string", label: "Nguồn / phương tiện" }],
    target_fields: [{ key: "date", type: "date", label: "Ngày", required: true }, { key: "sessions", type: "integer", label: "Phiên", required: true }, { key: "goal_completions", type: "integer", label: "Hoàn thành mục tiêu", required: false }, { key: "source_medium", type: "string", label: "Nguồn / phương tiện", required: false }],
    default_mapping: [{ source_field: "session_date", target_field: "date" }, { source_field: "sessions", target_field: "sessions" }, { source_field: "conversions", target_field: "goal_completions" }, { source_field: "source_medium", target_field: "source_medium" }],
    default_policy: pol(12, 0.98, 0.02, 0.1)
  },
  crm: {
    label: "CRM", data_label: "Khách hàng, lead", provider_key: "crm", editable_mapping: true, event_based: true, duplicates_measured: true, connection_provider: "crm",
    source_fields: [
      { key: "lead_id", type: "string", label: "Mã lead CRM", stable: true },
      { key: "event_id", type: "string", label: "Mã sự kiện", stable: true },
      { key: "lead_status", type: "string", label: "Trạng thái lead" },
      { key: "created_time", type: "datetime", label: "Thời điểm tạo" },
      { key: "campaign_ref", type: "string", label: "Mã chiến dịch tham chiếu" },
      { key: "phone_hash", type: "string", label: "Số điện thoại đã băm", pii: true },
      { key: "row_number", type: "integer", label: "Số thứ tự dòng xuất", note: "Đổi mỗi lần xuất lại, không ổn định" }
    ],
    target_fields: [
      { key: "crm_id", type: "string", label: "Mã CRM", required: true },
      { key: "source_event_id", type: "string", label: "Mã sự kiện nguồn", required: true },
      { key: "status", type: "string", label: "Trạng thái", required: true },
      { key: "created_at", type: "datetime", label: "Thời điểm tạo", required: false },
      { key: "campaign_entity_id", type: "string", label: "Chiến dịch", required: false }
    ],
    default_mapping: [{ source_field: "lead_id", target_field: "crm_id" }, { source_field: "event_id", target_field: "source_event_id" }, { source_field: "lead_status", target_field: "status" }],
    default_event_id: "event_id", default_policy: pol(2, 1, 0.005, 0.01)
  },
  erp_orders: {
    label: "ERP (Đơn hàng)", data_label: "Đơn hàng, doanh thu", provider_key: "orders", editable_mapping: true, event_based: true, duplicates_measured: false, connection_provider: "orders",
    source_fields: [
      { key: "order_id", type: "string", label: "Mã đơn", stable: true },
      { key: "order_date", type: "datetime", label: "Ngày đặt" },
      { key: "customer_email", type: "string", label: "Email khách", pii: true },
      { key: "phone", type: "string", label: "Số điện thoại", pii: true },
      { key: "total_amount", type: "money", label: "Tổng tiền" },
      { key: "currency_code", type: "currency", label: "Mã tiền tệ" },
      { key: "status", type: "string", label: "Trạng thái đơn" },
      { key: "row_no", type: "integer", label: "Số dòng", note: "Đổi mỗi lần xuất lại, không ổn định" },
      { key: "synced_at", type: "datetime", label: "Thời điểm xuất file", note: "Đổi mỗi lần xuất lại, không ổn định" }
    ],
    target_fields: [
      { key: "order_code", type: "string", label: "Mã đơn", required: true },
      { key: "order_time", type: "datetime", label: "Thời điểm đặt", required: true },
      { key: "order_amount", type: "money", label: "Số tiền đơn", required: true },
      { key: "currency", type: "currency", label: "Tiền tệ (mặc định theo nguồn)", required: false },
      { key: "customer_email", type: "string", label: "Email khách", required: false, pii: true },
      { key: "customer_phone", type: "string", label: "Điện thoại khách", required: false, pii: true },
      { key: "order_state", type: "string", label: "Trạng thái đơn", required: false }
    ],
    default_policy: pol(4)
  },
  webhook: {
    label: "Webhook", data_label: "Sự kiện form website", provider_key: "webhook", editable_mapping: true, event_based: true, duplicates_measured: true,
    source_fields: [
      { key: "event_id", type: "string", label: "Mã sự kiện", stable: true },
      { key: "submitted_at", type: "datetime", label: "Thời điểm gửi form" },
      { key: "form_id", type: "string", label: "Mã form" },
      { key: "email", type: "string", label: "Email", pii: true },
      { key: "phone", type: "string", label: "Số điện thoại", pii: true },
      { key: "delivery_attempt", type: "integer", label: "Lần gửi", note: "Tăng mỗi lần gửi lại, không ổn định" }
    ],
    target_fields: [
      { key: "source_event_id", type: "string", label: "Mã sự kiện nguồn", required: true },
      { key: "created_at", type: "datetime", label: "Thời điểm tạo", required: true },
      { key: "form_id", type: "string", label: "Mã form", required: false },
      { key: "customer_email", type: "string", label: "Email khách", required: false, pii: true },
      { key: "customer_phone", type: "string", label: "Điện thoại khách", required: false, pii: true }
    ],
    default_mapping: [{ source_field: "event_id", target_field: "source_event_id" }, { source_field: "submitted_at", target_field: "created_at" }, { source_field: "form_id", target_field: "form_id" }],
    default_event_id: "event_id", default_policy: pol(1, 1, 0, 0.05)
  }
};
const CONNECTOR_TYPES = Object.keys(CONNECTORS) as [string, ...string[]];
const COMPAT: Record<FieldType, FieldType[]> = { string: ["string"], date: ["date"], datetime: ["datetime", "date"], money: ["money"], integer: ["integer"], currency: ["currency", "string"] };
const TYPE_LABEL: Record<FieldType, string> = { string: "chuỗi", date: "ngày", datetime: "thời điểm", money: "tiền", integer: "số nguyên", currency: "mã tiền tệ" };

const SOURCE_STATUS_LABEL: Record<string, string> = { connected: "Đã kết nối", needs_mapping: "Cần ánh xạ", delayed: "Trễ dữ liệu", error: "Lỗi", disconnected: "Đã ngắt" };
const SYNC_STATE_LABEL: Record<string, string> = { queued: "Chờ chạy", running: "Đang chạy", success: "Thành công", partial: "Một phần", failed: "Thất bại" };
const CHECK_LABEL: Record<string, string> = { freshness: "Độ mới", completeness: "Độ đầy đủ", duplicates: "Trùng lặp", reconciliation: "Đối soát", schema: "Schema / ánh xạ" };
const FINDING_STATE_LABEL: Record<string, string> = { open: "Mới", assigned: "Đang xử lý", resolved: "Đã khắc phục" };

function defOf(type: string): ConnectorDef {
  return CONNECTORS[type] ?? { label: type, data_label: "Khác", provider_key: "other", editable_mapping: false, event_based: false, duplicates_measured: false, source_fields: [], target_fields: [], default_policy: pol(6) };
}

function addDays(d: string, n: number): string {
  return new Date(new Date(`${d}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
}
function daysBetween(start: string, end: string): string[] {
  const out: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}
function dm(d: string) {
  return `${d.slice(8, 10)}/${d.slice(5, 7)}`;
}
function isValidTz(tz: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
/** Gom các ngày liên tiếp thành khoảng để chạy lại đúng phạm vi thiếu. */
function contiguousRanges(days: string[]): { start: string; end: string; days: string[] }[] {
  const sorted = [...new Set(days)].sort();
  const out: { start: string; end: string; days: string[] }[] = [];
  for (const d of sorted) {
    const last = out[out.length - 1];
    if (last && addDays(last.end, 1) === d) {
      last.end = d;
      last.days.push(d);
    } else out.push({ start: d, end: d, days: [d] });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Ánh xạ trường
// ---------------------------------------------------------------------------
interface MappingRow { source_field: string; target_field: string }
interface NormalizedMapping { fields: MappingRow[]; event_id_field: string | null; constants: Record<string, string>; from_default: boolean }

function normalizeMapping(def: ConnectorDef, raw: unknown): NormalizedMapping {
  const src = new Set(def.source_fields.map((f) => f.key));
  const tgt = new Set(def.target_fields.map((f) => f.key));
  const r = (raw ?? {}) as Record<string, unknown>;
  if (Array.isArray(r.fields)) {
    return {
      fields: (r.fields as MappingRow[]).filter((f) => f && typeof f.source_field === "string" && typeof f.target_field === "string"),
      event_id_field: typeof r.event_id_field === "string" ? r.event_id_field : null,
      constants: (r.constants as Record<string, string>) ?? {},
      from_default: false
    };
  }
  const fields: MappingRow[] = [];
  const constants: Record<string, string> = {};
  for (const [k, v] of Object.entries(r)) {
    if (typeof v !== "string") continue;
    if (src.has(k) && tgt.has(v)) fields.push({ source_field: k, target_field: v });
    else if (tgt.has(k) && src.has(v)) fields.push({ source_field: v, target_field: k });
    else constants[k] = v;
  }
  if (!fields.length && Object.keys(r).length === 0 && def.default_mapping) {
    return { fields: def.default_mapping, event_id_field: def.default_event_id ?? null, constants, from_default: true };
  }
  const stableMapped = fields.find((f) => def.source_fields.find((s) => s.key === f.source_field)?.stable && ["source_event_id", "order_code"].includes(f.target_field));
  return { fields, event_id_field: stableMapped?.source_field ?? (fields.some((f) => f.source_field === def.default_event_id) ? def.default_event_id ?? null : null), constants, from_default: false };
}

/** Kiểm tra ánh xạ: kiểu tương thích, trường đích bắt buộc, event id ổn định. Trả lỗi theo từng dòng. */
function validateMapping(def: ConnectorDef, m: { fields: MappingRow[]; event_id_field: string | null }) {
  const errors: Record<string, string> = {};
  const seenTarget = new Set<string>();
  m.fields.forEach((f, i) => {
    const s = def.source_fields.find((x) => x.key === f.source_field);
    const t = def.target_fields.find((x) => x.key === f.target_field);
    if (!s) errors[`fields.${i}.source_field`] = `Trường nguồn "${f.source_field}" không có trong schema nguồn`;
    else if (!t) errors[`fields.${i}.target_field`] = `Trường đích "${f.target_field}" không có trong kho`;
    else if (!COMPAT[s.type].includes(t.type)) errors[`fields.${i}.target_field`] = `Kiểu không tương thích: ${s.key} (${TYPE_LABEL[s.type]}) không ghi được vào ${t.key} (${TYPE_LABEL[t.type]})`;
    if (t && seenTarget.has(t.key)) errors[`fields.${i}.target_field`] = `Trường đích ${t.key} được ánh xạ nhiều lần`;
    if (t) seenTarget.add(t.key);
  });
  const missing = def.target_fields.filter((t) => t.required && !m.fields.some((f) => f.target_field === t.key)).map((t) => t.key);
  if (missing.length) errors.required = `Thiếu trường bắt buộc: ${missing.join(", ")}`;
  let eventOk = true;
  if (def.event_based) {
    const ev = m.event_id_field ? def.source_fields.find((s) => s.key === m.event_id_field) : null;
    if (!m.event_id_field) {
      eventOk = false;
      errors.event_id_field = "Cần chọn trường event id để khử trùng khi nguồn gửi lại";
    } else if (!ev) {
      eventOk = false;
      errors.event_id_field = `Trường "${m.event_id_field}" không có trong schema nguồn`;
    } else if (!ev.stable || ev.type !== "string") {
      eventOk = false;
      errors.event_id_field = `Trường "${ev.key}" không ổn định giữa các lần gửi lại, không dùng làm event id`;
    } else if (!m.fields.some((f) => f.source_field === ev.key)) {
      eventOk = false;
      errors.event_id_field = `Trường event id "${ev.key}" phải được ánh xạ vào kho`;
    }
  }
  return { errors, missing_required: missing, event_id_ok: eventOk, complete: Object.keys(errors).length === 0 };
}

function mappingView(def: ConnectorDef, raw: unknown, mappingVersion: number) {
  const n = normalizeMapping(def, raw);
  const v = validateMapping(def, n);
  return {
    editable: def.editable_mapping,
    editable_reason: def.editable_mapping ? null : "Ánh xạ do adapter nền tảng quản lý theo API version, không sửa tay",
    mapping_version: mappingVersion,
    from_default: n.from_default,
    event_id_field: n.event_id_field,
    constants: n.constants,
    rows: n.fields.map((f) => {
      const s = def.source_fields.find((x) => x.key === f.source_field);
      const t = def.target_fields.find((x) => x.key === f.target_field);
      const ok = Boolean(s && t && COMPAT[s.type].includes(t.type));
      return { source_field: f.source_field, source_type: s?.type ?? null, target_field: f.target_field, target_type: t?.type ?? null, compatible: ok, pii: Boolean(s?.pii || t?.pii) };
    }),
    missing_required: v.missing_required,
    event_id_ok: v.event_id_ok,
    complete: v.complete,
    errors: v.errors,
    source_fields: def.source_fields,
    target_fields: def.target_fields
  };
}

// ---------------------------------------------------------------------------
// Chất lượng dữ liệu
// ---------------------------------------------------------------------------
interface SourceRow {
  id: string; name: string; connector_type: string; connection_id: string | null; connection_status: string | null; status: string; watermark: Date | string | null;
  cadence_minutes: number; mapping_version: number; mapping: unknown; currency: string | null; timezone: string | null; quality_policy: Record<string, any>; version: number; created_at: Date; updated_at: Date;
}

const SOURCE_SQL = `SELECT s.id, s.name, s.connector_type, s.connection_id, c.status AS connection_status, s.status, s.watermark, s.cadence_minutes, s.mapping_version, s.mapping,
  s.currency, s.timezone, s.quality_policy, s.version, s.created_at, s.updated_at
  FROM data_sources s LEFT JOIN connections c ON c.id = s.connection_id AND c.tenant_id = s.tenant_id`;

function policyOf(src: SourceRow): Policy {
  const d = defOf(src.connector_type).default_policy;
  const p = src.quality_policy ?? {};
  return {
    max_freshness_hours: Number(p.max_freshness_hours ?? d.max_freshness_hours),
    min_completeness: Number(p.min_completeness ?? d.min_completeness),
    max_duplicate_ratio: Number(p.max_duplicate_ratio ?? d.max_duplicate_ratio),
    max_reconciliation_delta: Number(p.max_reconciliation_delta ?? d.max_reconciliation_delta),
    version: Number(p.version ?? d.version)
  };
}

async function computeQuality(ctx: Ctx, periodKey?: string) {
  const tz = ctx.tenant.timezone;
  const p = resolvePeriod(ctx, periodKey);
  const today = localDate(ctx.now(), tz);
  // Ngày hôm nay chưa kết thúc: không kỳ vọng đủ số liệu
  const lastDay = p.end >= today ? addDays(today, -1) : p.end;
  const expected = lastDay >= p.start ? daysBetween(p.start, lastDay) : [];
  const scope = await ctx.scopedAccountIds();
  const sources = await ctx.q<SourceRow>(`${SOURCE_SQL} ORDER BY s.created_at, s.id`);
  const accounts = await ctx.q<{ id: string; name: string; provider: string; connection_state: string; created_at: Date; revoked_at: Date | null }>(
    "SELECT a.id, a.name, a.provider, a.connection_state, a.created_at, c.revoked_at FROM ad_accounts a JOIN connections c ON c.id = a.connection_id AND c.tenant_id = a.tenant_id WHERE ($1::text[] IS NULL OR a.id = ANY($1)) ORDER BY a.name",
    [scope]
  );
  const present = expected.length
    ? await ctx.q<{ account_id: string; d: string }>("SELECT DISTINCT account_id, date::text AS d FROM metric_facts WHERE metric_key = 'spend' AND date BETWEEN $1 AND $2 AND ($3::text[] IS NULL OR account_id = ANY($3))", [p.start, lastDay, scope])
    : [];
  const presentSet = new Set(present.map((r) => `${r.account_id}:${r.d}`));
  const recon = await ctx.q<{ provider: string; campaign_spend: string | null; ad_spend: string | null; ad_rows: number }>(
    `SELECT f.provider, sum(f.value) FILTER (WHERE e.entity_type = 'campaign')::text AS campaign_spend, sum(f.value) FILTER (WHERE e.entity_type = 'ad')::text AS ad_spend, (count(*) FILTER (WHERE e.entity_type = 'ad'))::int AS ad_rows
     FROM metric_facts f JOIN ad_entities e ON e.id = f.entity_id AND e.tenant_id = f.tenant_id
     WHERE f.metric_key = 'spend' AND f.date BETWEEN $1 AND $2 AND ($3::text[] IS NULL OR f.account_id = ANY($3)) GROUP BY f.provider`,
    [p.start, p.end, scope]
  );
  const factCounts = await ctx.q<{ provider: string; n: number }>("SELECT provider, count(*)::int AS n FROM metric_facts WHERE date BETWEEN $1 AND $2 AND ($3::text[] IS NULL OR account_id = ANY($3)) GROUP BY provider", [p.start, p.end, scope]);
  // Bản ghi trùng còn trong kho (khoá tự nhiên), không phải số lần gửi lại đã bị chặn
  const factDups = await ctx.q<{ provider: string; dup: number }>(
    `SELECT provider, sum(c - 1)::int AS dup FROM (SELECT provider, count(*) AS c FROM metric_facts WHERE date BETWEEN $1 AND $2 GROUP BY provider, entity_id, metric_key, date, dimensions_key, attribution, time_basis HAVING count(*) > 1) x GROUP BY provider`,
    [p.start, p.end]
  );
  const leadDup = (await ctx.q<{ n: number; dup: number }>("SELECT count(*)::int AS n, (count(*) - count(DISTINCT crm_id))::int AS dup FROM leads WHERE (created_at AT TIME ZONE $3)::date BETWEEN $1 AND $2", [p.start, p.end, tz]))[0] ?? { n: 0, dup: 0 };
  const receipts = await ctx.q<{ source_id: string; n: number; dup: number }>("SELECT source_id, count(*)::int AS n, (count(*) FILTER (WHERE duplicate))::int AS dup FROM webhook_receipts WHERE (received_at AT TIME ZONE $3)::date BETWEEN $1 AND $2 GROUP BY source_id", [p.start, p.end, tz]);
  const syncDups = await ctx.q<{ source_id: string; dup: number }>(
    `SELECT source_id, sum(rejected)::int AS dup FROM sync_jobs WHERE error_samples @> '[{"code":"DUPLICATE_EVENT"}]'::jsonb AND (created_at AT TIME ZONE $3)::date BETWEEN $1 AND $2 GROUP BY source_id`,
    [p.start, p.end, tz]
  );
  const lastJobs = await ctx.q<any>("SELECT DISTINCT ON (source_id) source_id, id, state, accepted, rejected, created_at, finished_at FROM sync_jobs ORDER BY source_id, created_at DESC, id");
  const activeJobs = await ctx.q<{ source_id: string }>("SELECT DISTINCT source_id FROM sync_jobs WHERE state IN ('queued','running')");
  const now = ctx.now();

  const evaluated = sources.map((src) => {
    const def = defOf(src.connector_type);
    const policy = policyOf(src);
    const disconnected = src.status === "disconnected";
    const mp = def.metric_provider;
    const perAccount = mp
      ? accounts
          .filter((a) => a.provider === mp)
          .map((a) => {
            const created = localDate(new Date(a.created_at), tz);
            const from = created > p.start ? created : p.start;
            const revokedDay = a.revoked_at ? addDays(localDate(new Date(a.revoked_at), tz), -1) : null;
            const until = revokedDay && revokedDay < lastDay ? revokedDay : lastDay;
            const exp = expected.filter((d) => d >= from && d <= until);
            const missing = exp.filter((d) => !presentSet.has(`${a.id}:${d}`));
            const broken = ["expired", "revoked", "error"].includes(a.connection_state);
            return {
              account_id: a.id,
              name: a.name,
              connection_state: a.connection_state,
              expected_days: exp.length,
              present_days: exp.length - missing.length,
              missing_days: missing,
              completeness: exp.length ? (exp.length - missing.length) / exp.length : null,
              reason: missing.length ? (broken ? "Token hết hạn hoặc kết nối lỗi: nền tảng không trả số liệu" : "Nền tảng chưa trả số liệu chi tiêu cho ngày này") : null,
              _exp: exp
            };
          })
      : [];
    const expectedKeys = perAccount.flatMap((a) => a._exp.map((d) => `${a.account_id}:${d}`));
    const presentKeys = expectedKeys.filter((k) => presentSet.has(k));
    const r = mp ? recon.find((x) => x.provider === mp) : undefined;
    const campaignSpend = r?.campaign_spend ? BigInt(minor(r.campaign_spend)) : 0n;
    const adSpend = r?.ad_spend ? BigInt(minor(r.ad_spend)) : 0n;
    const reconDelta = mp && r && campaignSpend > 0n && r.ad_rows > 0 ? Number(adSpend - campaignSpend) / Number(campaignSpend) : null;
    let dupRatio = 0;
    let dupMeasured = def.duplicates_measured;
    if (mp) {
      const n = factCounts.find((x) => x.provider === mp)?.n ?? 0;
      const d = factDups.find((x) => x.provider === mp)?.dup ?? 0;
      dupRatio = n ? d / n : 0;
    } else if (src.connector_type === "crm") dupRatio = leadDup.n ? leadDup.dup / leadDup.n : 0;
    else if (src.connector_type === "webhook") dupRatio = 0; // khử trùng theo event id bằng ràng buộc unique: không còn bản trùng trong kho
    else dupMeasured = false;
    const mapping = mappingView(def, src.mapping, src.mapping_version);
    const schemaValid = !["needs_mapping", "error"].includes(src.status) && (!def.editable_mapping || mapping.complete);
    const wm = src.watermark ? new Date(src.watermark) : null;
    const gate = evaluateQuality(
      { source_id: src.id, ...policy },
      { source_id: src.id, last_success_at: wm ? wm.toISOString() : null, expected_days: expectedKeys, present_days: presentKeys, duplicate_ratio: dupRatio, reconciliation_delta: reconDelta, schema_valid: schemaValid },
      now
    );
    const missingAll = perAccount.flatMap((a) => a.missing_days.map((d) => ({ d, a })));
    const checks = gate.checks.map((c) => {
      let applicable = true;
      let message = c.message_vi;
      if (c.key === "completeness") {
        applicable = Boolean(mp) && expectedKeys.length > 0;
        message = !applicable
          ? "Không áp dụng: nguồn không có lịch số liệu theo ngày tài khoản"
          : missingAll.length
            ? `Thiếu ${missingAll.length} ngày tài khoản: ${perAccount.filter((a) => a.missing_days.length).map((a) => `${a.name} (${a.missing_days.map(dm).join(", ")})`).join("; ")}`
            : `Đủ ${expectedKeys.length}/${expectedKeys.length} ngày tài khoản trong kỳ`;
      }
      if (c.key === "reconciliation") {
        applicable = c.value !== null;
        if (!applicable) message = mp ? "Chưa có số liệu cấp quảng cáo để đối chiếu trong kỳ" : "Không áp dụng: chưa có nguồn đối chiếu cho loại dữ liệu này";
        else message = `Tổng chi tiêu cấp quảng cáo lệch ${(Math.abs(Number(c.value)) * 100).toFixed(2).replace(".", ",")}% so với cấp chiến dịch (ngưỡng ${(policy.max_reconciliation_delta * 100).toFixed(1).replace(".", ",")}%)`;
      }
      if (c.key === "duplicates") {
        applicable = dupMeasured;
        if (!applicable) message = "Không áp dụng cho loại nguồn này";
        else message = `Bản ghi trùng còn trong kho ${(dupRatio * 100).toFixed(2).replace(".", ",")}% (ngưỡng ${(policy.max_duplicate_ratio * 100).toFixed(2).replace(".", ",")}%)`;
      }
      if (c.key === "freshness" && c.value !== null) message = `Dữ liệu cách đây ${String(c.value).replace(".", ",")} giờ (ngưỡng ${String(policy.max_freshness_hours).replace(".", ",")} giờ)`;
      if (c.key === "schema" && !c.passed) message = src.status === "needs_mapping" || (def.editable_mapping && !mapping.complete) ? `Chưa ánh xạ đủ trường bắt buộc${mapping.missing_required.length ? `: ${mapping.missing_required.join(", ")}` : ""}` : c.message_vi;
      return { key: c.key, label: CHECK_LABEL[c.key], applicable: applicable && !disconnected, passed: applicable && !disconnected ? c.passed : null, value: c.value, threshold: c.threshold, message_vi: disconnected ? "Nguồn đã ngắt kết nối, không đánh giá" : message };
    });
    const applicableChecks = checks.filter((c) => c.applicable);
    const passedCount = applicableChecks.filter((c) => c.passed).length;
    const failing = applicableChecks.filter((c) => !c.passed);
    const wholeSource = failing.some((c) => c.key !== "completeness");
    const partial = failing.some((c) => c.key === "completeness");
    const fr = checks.find((c) => c.key === "freshness")!;
    const ageH = wm ? (now.getTime() - wm.getTime()) / 3_600_000 : null;
    const lj = lastJobs.find((j) => j.source_id === src.id);
    // Phạm vi chạy lại: ngày thiếu của tài khoản còn kết nối được; nếu không có thì khoảng từ watermark đến hôm nay
    const fixableMissing = perAccount.filter((a) => !["expired", "revoked", "error"].includes(a.connection_state)).flatMap((a) => a.missing_days);
    const brokenMissing = perAccount.filter((a) => ["expired", "revoked", "error"].includes(a.connection_state) && a.missing_days.length);
    let rerun: { available: boolean; reason: string | null; ranges: { start: string; end: string; days: string[] }[]; kind: "missing_days" | "freshness_gap" | null } = { available: false, reason: "Không có phạm vi thiếu dữ liệu trong kỳ", ranges: [], kind: null };
    if (disconnected) rerun = { available: false, reason: "Nguồn đã ngắt kết nối", ranges: [], kind: null };
    else if (src.status === "needs_mapping") rerun = { available: false, reason: "Cần ánh xạ đủ trường trước khi đồng bộ", ranges: [], kind: null };
    else if (activeJobs.some((j) => j.source_id === src.id)) rerun = { available: false, reason: "Đang có lần đồng bộ chờ chạy cho nguồn này", ranges: [], kind: null };
    else if (fixableMissing.length) rerun = { available: true, reason: null, ranges: contiguousRanges(fixableMissing).slice(0, 10), kind: "missing_days" };
    else if (fr.applicable && fr.passed === false && wm) rerun = { available: true, reason: null, ranges: [{ start: localDate(wm, tz), end: today, days: daysBetween(localDate(wm, tz), today) }], kind: "freshness_gap" };
    else if (brokenMissing.length) rerun = { available: false, reason: `Ngày thiếu do kết nối không còn hiệu lực ở ${brokenMissing.map((a) => a.name).join(", ")}: cần uỷ quyền lại trước khi chạy lại`, ranges: [], kind: null };
    return {
      id: src.id,
      name: src.name,
      connector_type: src.connector_type,
      type_label: def.label,
      provider_key: def.provider_key,
      status: src.status,
      status_label: SOURCE_STATUS_LABEL[src.status] ?? src.status,
      watermark: iso(src.watermark),
      age_hours: ageH === null ? null : Math.round(ageH * 10) / 10,
      policy,
      checks,
      score: applicableChecks.length ? passedCount / applicableChecks.length : null,
      passed_checks: passedCount,
      applicable_checks: applicableChecks.length,
      state: disconnected ? "disconnected" : failing.length === 0 ? "ok" : wholeSource ? "failed" : "partial",
      partial,
      impact: { whole_source: wholeSource, account_ids: perAccount.filter((a) => a.missing_days.length).map((a) => a.account_id) },
      accounts: perAccount.map(({ _exp, ...a }) => a),
      reconciliation: mp ? { provider: mp, campaign_spend_minor: campaignSpend.toString(), ad_spend_minor: adSpend.toString(), delta_minor: (adSpend - campaignSpend).toString(), delta_ratio: reconDelta, tolerance: policy.max_reconciliation_delta } : null,
      duplicates_blocked: (receipts.find((x) => x.source_id === src.id)?.dup ?? 0) + (syncDups.find((x) => x.source_id === src.id)?.dup ?? 0),
      last_job: lj ? { id: lj.id, state: lj.state, state_label: SYNC_STATE_LABEL[lj.state] ?? lj.state, accepted: lj.accepted, rejected: lj.rejected, created_at: iso(lj.created_at), finished_at: iso(lj.finished_at) } : null,
      rerun
    };
  });

  const active = evaluated.filter((s) => s.state !== "disconnected");
  const totalApplicable = active.reduce((a, s) => a + s.applicable_checks, 0);
  const totalPassed = active.reduce((a, s) => a + s.passed_checks, 0);
  // Xu hướng độ đầy đủ chi tiêu theo ngày (tài khoản có số liệu / tài khoản kỳ vọng)
  const metricAccounts = evaluated.filter((s) => s.accounts.length).flatMap((s) => s.accounts);
  const trend = expected.map((d) => {
    let exp = 0;
    let have = 0;
    for (const s of evaluated) {
      for (const a of s.accounts) {
        const acc = accounts.find((x) => x.id === a.account_id)!;
        const created = localDate(new Date(acc.created_at), tz);
        const revokedDay = acc.revoked_at ? addDays(localDate(new Date(acc.revoked_at), tz), -1) : null;
        if (d < created || (revokedDay && d > revokedDay)) continue;
        exp++;
        if (presentSet.has(`${a.account_id}:${d}`)) have++;
      }
    }
    return { date: d, expected: exp, present: have, ratio: exp ? have / exp : null };
  });
  const reconRows = evaluated.filter((s) => s.reconciliation);
  const sysTotal = reconRows.reduce((a, s) => a + BigInt(s.reconciliation!.campaign_spend_minor), 0n);
  const adTotal = reconRows.reduce((a, s) => a + BigInt(s.reconciliation!.ad_spend_minor), 0n);
  const measured = reconRows.filter((s) => s.reconciliation!.delta_ratio !== null);
  return {
    period: { key: p.key, label: p.label, start: p.start, end: p.end, last_complete_day: lastDay >= p.start ? lastDay : null, expected_days: expected.length },
    sources: evaluated,
    trend,
    metric_accounts: metricAccounts.length,
    summary: {
      score: totalApplicable ? totalPassed / totalApplicable : null,
      score_passed: totalPassed,
      score_applicable: totalApplicable,
      sources_evaluated: active.length,
      sources_ok: active.filter((s) => s.state === "ok").length,
      delayed_sources: active.filter((s) => s.checks.some((c) => c.key === "freshness" && c.applicable && c.passed === false)).length,
      partial_sources: active.filter((s) => s.partial).length,
      duplicates_blocked: evaluated.reduce((a, s) => a + s.duplicates_blocked, 0),
      reconciliation: {
        system_minor: sysTotal.toString(),
        reconciled_minor: adTotal.toString(),
        delta_minor: (adTotal - sysTotal).toString(),
        delta_ratio: measured.length && sysTotal > 0n ? Number(measured.reduce((a, s) => a + BigInt(s.reconciliation!.delta_minor), 0n)) / Number(measured.reduce((a, s) => a + BigInt(s.reconciliation!.campaign_spend_minor), 0n)) : null,
        within_tolerance: measured.length ? measured.every((s) => Math.abs(s.reconciliation!.delta_ratio!) <= s.reconciliation!.tolerance) : null,
        measured_sources: measured.length
      }
    }
  };
}

type QualityResult = Awaited<ReturnType<typeof computeQuality>>;

/** Quyết định đang bị chặn bởi nguồn lỗi: đề xuất phụ thuộc nguồn (đúng tài khoản thiếu nếu chỉ thiếu ngày) và quy tắc mode blocked. */
async function blockedDecisions(ctx: Ctx, quality: QualityResult) {
  const scope = await ctx.scopedAccountIds();
  const failing = new Map(quality.sources.filter((s) => s.state === "failed" || s.state === "partial").map((s) => [s.id, s]));
  const recs = await ctx.q<any>(
    "SELECT r.id, r.title, r.kind, r.state, r.account_id, r.provider, r.priority, r.depends_on_sources, r.blocked_reason, a.name AS account_name FROM recommendations r LEFT JOIN ad_accounts a ON a.id = r.account_id AND a.tenant_id = r.tenant_id WHERE r.state IN ('draft','evaluated','awaiting_approval','approved','scheduled','blocked') AND ($1::text[] IS NULL OR r.account_id = ANY($1)) ORDER BY r.created_at DESC",
    [scope]
  );
  const out: any[] = [];
  for (const r of recs) {
    const reasons = [];
    for (const sid of r.depends_on_sources ?? []) {
      const s = failing.get(sid);
      if (!s) continue;
      const affects = s.impact.whole_source || s.impact.account_ids.includes(r.account_id) || r.kind === "REALLOCATE_BUDGET";
      if (!affects) continue;
      const bad = s.checks.filter((c) => c.applicable && c.passed === false);
      reasons.push({ source_id: s.id, source_name: s.name, checks: bad.map((c) => c.key), message_vi: bad.map((c) => `${c.label}: ${c.message_vi}`).join("; ") });
    }
    if (reasons.length) out.push({ type: "recommendation", id: r.id, title: r.title, kind: r.kind, state: r.state, account_id: r.account_id, account_name: r.account_name, provider: r.provider, priority: r.priority, sources: reasons, recorded_blocked_reason: r.blocked_reason, href: `/recommendations/${r.id}` });
  }
  const rules = await ctx.q<any>("SELECT id, name, mode, blocked_reason, targets, last_evaluated_at FROM automation_rules WHERE mode = 'blocked' ORDER BY name");
  for (const rule of rules) {
    if (scope) {
      const accs = await ctx.q<{ account_id: string }>("SELECT DISTINCT account_id FROM ad_entities WHERE id = ANY($1)", [rule.targets ?? []]);
      if (!accs.some((a) => scope.includes(a.account_id))) continue;
    }
    out.push({ type: "automation_rule", id: rule.id, title: rule.name, kind: "AUTOMATION_RULE", state: rule.mode, account_id: null, account_name: null, provider: null, priority: null, sources: [], recorded_blocked_reason: rule.blocked_reason, href: "/automation" });
  }
  return out;
}

async function createSyncJob(q: Queryable, ctx: Ctx, src: { id: string; name: string }, start: string, end: string, reason: string) {
  const id = newId("sync");
  const now = ctx.nowIso();
  await q.query(
    "INSERT INTO sync_jobs (id, tenant_id, source_id, window_start, window_end, state, requested_by, reason, request_id, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,'queued',$6,$7,$8,$9,$9)",
    [id, ctx.tenant.id, src.id, start, end, ctx.user.id, reason, ctx.requestId, now]
  );
  await enqueueJob(q, { tenant_id: ctx.tenant.id, queue: "sync", kind: "sync_source", payload: { sync_job_id: id }, idempotency_key: `sync:${id}`, correlation_id: `corr_${id}`, run_after: now });
  await audit(q, ctx, { action: "sync.requested", object_type: "sync_job", object_id: id, summary: `Yêu cầu đồng bộ ${src.name} ${dm(start)} đến ${dm(end)}: ${reason}`, correlation_id: `corr_${id}` });
  return { sync_job_id: id, source_id: src.id, window_start: start, window_end: end, state: "queued", state_label: SYNC_STATE_LABEL.queued };
}

function syncJobItem(j: any, users: Map<string, string>) {
  const started = j.started_at ? new Date(j.started_at).getTime() : null;
  const finished = j.finished_at ? new Date(j.finished_at).getTime() : null;
  return {
    id: j.id,
    source_id: j.source_id,
    source_name: j.source_name,
    connector_type: j.connector_type,
    provider_key: defOf(j.connector_type).provider_key,
    window_start: ymd(j.window_start),
    window_end: ymd(j.window_end),
    state: j.state,
    state_label: SYNC_STATE_LABEL[j.state] ?? j.state,
    accepted: j.accepted,
    rejected: j.rejected,
    error_samples: Array.isArray(j.error_samples) ? j.error_samples.map((e: any) => ({ code: String(e.code ?? ""), message: String(e.message ?? "") })) : [],
    requested_by: j.requested_by === "system" || !j.requested_by ? "Lịch tự động" : users.get(j.requested_by) ?? j.requested_by,
    reason: j.reason,
    snapshot_id: j.snapshot_id,
    watermark: iso(j.watermark),
    created_at: iso(j.created_at),
    started_at: iso(j.started_at),
    finished_at: iso(j.finished_at),
    duration_seconds: started && finished ? Math.max(0, Math.round((finished - started) / 1000)) : null
  };
}

async function userNames(ctx: Ctx, ids: string[]): Promise<Map<string, string>> {
  const clean = [...new Set(ids.filter((x) => x && x !== "system"))];
  if (!clean.length) return new Map();
  const rows = await ctx.q<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [clean]);
  return new Map(rows.map((r) => [r.id, r.name]));
}

function sourceItem(ctx: Ctx, s: SourceRow, stats: any | undefined, last: any | undefined, active: boolean) {
  const def = defOf(s.connector_type);
  const m = mappingView(def, s.mapping, s.mapping_version);
  const wm = s.watermark ? new Date(s.watermark) : null;
  const next = s.status === "connected" ? new Date(Math.max((wm ? wm.getTime() : 0) + s.cadence_minutes * 60_000, ctx.now().getTime())).toISOString() : null;
  return {
    id: s.id,
    name: s.name,
    connector_type: s.connector_type,
    type_label: def.label,
    data_label: def.data_label,
    provider_key: def.provider_key,
    connection_id: s.connection_id,
    connection_status: s.connection_status,
    status: s.status,
    status_label: SOURCE_STATUS_LABEL[s.status] ?? s.status,
    watermark: iso(s.watermark),
    cadence_minutes: s.cadence_minutes,
    next_run_at: next,
    mapping_version: s.mapping_version,
    mapping_complete: def.editable_mapping ? m.complete : true,
    mapping_missing: m.missing_required,
    mapping_editable: def.editable_mapping,
    currency: s.currency,
    timezone: s.timezone,
    policy: policyOf(s),
    version: s.version,
    has_active_job: active,
    stats_24h: { jobs: stats?.jobs ?? 0, success: stats?.success ?? 0, partial: stats?.partial ?? 0, failed: stats?.failed ?? 0, accepted: stats?.accepted ?? 0, rejected: stats?.rejected ?? 0 },
    last_job: last ? { id: last.id, state: last.state, state_label: SYNC_STATE_LABEL[last.state] ?? last.state, accepted: last.accepted, rejected: last.rejected, created_at: iso(last.created_at), finished_at: iso(last.finished_at) } : null,
    supports_webhook_test: s.connector_type === "webhook" && s.status !== "disconnected"
  };
}

async function loadSource(ctx: Ctx, id: string) {
  const s = (await ctx.q<SourceRow>(`${SOURCE_SQL} WHERE s.id = $1`, [id]))[0];
  if (!s) throw new DomainError("NOT_FOUND");
  return s;
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  // ---------- S07 danh sách nguồn ----------
  app.get("/api/v1/data-sources", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("data.read");
    const sources = await ctx.q<SourceRow>(`${SOURCE_SQL} ORDER BY s.created_at, s.id`);
    const since = new Date(ctx.now().getTime() - 24 * 3_600_000).toISOString();
    const stats = await ctx.q<any>(
      `SELECT source_id, count(*)::int AS jobs, (count(*) FILTER (WHERE state = 'success'))::int AS success, (count(*) FILTER (WHERE state = 'partial'))::int AS partial,
         (count(*) FILTER (WHERE state = 'failed'))::int AS failed, COALESCE(sum(accepted), 0)::int AS accepted, COALESCE(sum(rejected), 0)::int AS rejected
       FROM sync_jobs WHERE created_at >= $1 GROUP BY source_id`,
      [since]
    );
    const lastJobs = await ctx.q<any>("SELECT DISTINCT ON (source_id) source_id, id, state, accepted, rejected, created_at, finished_at FROM sync_jobs ORDER BY source_id, created_at DESC, id");
    const active = await ctx.q<{ source_id: string }>("SELECT DISTINCT source_id FROM sync_jobs WHERE state IN ('queued','running')");
    const items = sources.map((s) => sourceItem(ctx, s, stats.find((x) => x.source_id === s.id), lastJobs.find((x) => x.source_id === s.id), active.some((a) => a.source_id === s.id)));
    const live = items.filter((s) => s.status !== "disconnected");
    const tz = ctx.tenant.timezone;
    const day = addDays(localDate(ctx.now(), tz), -1);
    const scope = await ctx.scopedAccountIds();
    const facts = await ctx.q<{ provider: string; rows: number }>("SELECT provider, count(*)::int AS rows FROM metric_facts WHERE date = $1 AND ($2::text[] IS NULL OR account_id = ANY($2)) GROUP BY provider", [day, scope]);
    const leads = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM leads WHERE (created_at AT TIME ZONE $2)::date = $1", [day, tz]))[0]?.n ?? 0;
    const orders = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE (ordered_at AT TIME ZONE $2)::date = $1", [day, tz]))[0]?.n ?? 0;
    const lastUpdate = live.reduce<string | null>((m, s) => (s.watermark && (!m || s.watermark > m) ? s.watermark : m), null);
    return sendOk(
      reply,
      {
        items,
        summary: {
          connected: live.filter((s) => s.status === "connected").length,
          total: live.length,
          needs_mapping: live.filter((s) => s.status === "needs_mapping").length,
          delayed: live.filter((s) => s.status === "delayed").length,
          jobs_24h: stats.reduce((a, x) => a + x.jobs, 0),
          success_24h: stats.reduce((a, x) => a + x.success, 0),
          partial_24h: stats.reduce((a, x) => a + x.partial, 0),
          failed_24h: stats.reduce((a, x) => a + x.failed, 0),
          accepted_24h: stats.reduce((a, x) => a + x.accepted, 0),
          rejected_24h: stats.reduce((a, x) => a + x.rejected, 0),
          last_update: lastUpdate
        },
        warehouse_sample: {
          date: day,
          rows: [
            ...["meta", "tiktok", "google"].map((p) => ({ key: p, label: defOf(p === "meta" ? "meta_insights" : p === "tiktok" ? "tiktok_reporting" : "google_ads_reporting").label, kind: "Dòng số liệu quảng cáo", count: facts.find((f) => f.provider === p)?.rows ?? 0 })),
            { key: "crm", label: "CRM", kind: "Lead tạo trong ngày", count: leads },
            { key: "orders", label: "Đơn hàng", kind: "Đơn đặt trong ngày", count: orders }
          ]
        },
        connector_types: Object.entries(CONNECTORS).map(([k, d]) => ({ key: k, label: d.label, data_label: d.data_label, needs_connection: Boolean(d.metric_provider) || k === "tiktok_conversions", connection_provider: d.connection_provider ?? null, default_cadence_minutes: d.metric_provider ? 60 : k === "webhook" ? 5 : 120 })),
        connections: (await ctx.q<any>("SELECT id, provider, label, status FROM connections WHERE status IN ('healthy','read_only') ORDER BY provider, label")).map((c) => ({ id: c.id, provider: c.provider, label: c.label, status: c.status })),
        can_manage: ctx.has("data.manage")
      },
      await ctx.meta()
    );
  });

  // ---------- S07 chi tiết nguồn: ánh xạ, lịch sử sync, chính sách chất lượng ----------
  app.get("/api/v1/data-sources/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("data.read");
    const { id } = req.params as { id: string };
    const s = await loadSource(ctx, id);
    const def = defOf(s.connector_type);
    const jobs = await ctx.q<any>("SELECT j.*, s.name AS source_name, s.connector_type FROM sync_jobs j JOIN data_sources s ON s.id = j.source_id AND s.tenant_id = j.tenant_id WHERE j.source_id = $1 ORDER BY j.created_at DESC, j.id LIMIT 20", [id]);
    const names = await userNames(ctx, jobs.map((j) => j.requested_by));
    const quality = await computeQuality(ctx);
    const q = quality.sources.find((x) => x.id === id)!;
    const receipts = s.connector_type === "webhook" ? await ctx.q<any>("SELECT id, event_id, received_at, duplicate FROM webhook_receipts WHERE source_id = $1 ORDER BY received_at DESC, id LIMIT 10", [id]) : [];
    const findings = await ctx.q<any>("SELECT id, check_type, severity, title, state, created_at FROM quality_findings WHERE source_id = $1 ORDER BY created_at DESC", [id]);
    const active = jobs.some((j) => ["queued", "running"].includes(j.state));
    return sendOk(
      reply,
      {
        ...sourceItem(ctx, s, undefined, jobs[0], active),
        connection: s.connection_id ? { id: s.connection_id, status: s.connection_status } : null,
        mapping: mappingView(def, s.mapping, s.mapping_version),
        sync_jobs: jobs.map((j) => syncJobItem(j, names)),
        quality: q,
        webhook_receipts: receipts.map((r) => ({ id: r.id, event_id: r.event_id, received_at: iso(r.received_at), duplicate: r.duplicate })),
        findings: findings.map((f) => ({ ...f, state_label: FINDING_STATE_LABEL[f.state] ?? f.state, created_at: iso(f.created_at) })),
        can_manage: ctx.has("data.manage")
      },
      await ctx.meta()
    );
  });

  // ---------- S07 thêm nguồn ----------
  app.post("/api/v1/data-sources", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("data.manage");
    return withIdempotency(req, reply, "POST /data-sources", async () => {
      const b = z
        .object({
          connector_type: z.enum(CONNECTOR_TYPES),
          name: z.string().trim().min(2, "Tên ít nhất 2 ký tự").max(120),
          cadence_minutes: z.number().int().min(5, "Tối thiểu 5 phút").max(1440, "Tối đa 1 ngày"),
          currency: z.string().regex(/^[A-Z]{3}$/, "Mã tiền tệ ISO 3 chữ in hoa, ví dụ VND"),
          timezone: z.string().min(3, "Bắt buộc chọn múi giờ").max(64).refine(isValidTz, "Múi giờ IANA không hợp lệ, ví dụ Asia/Ho_Chi_Minh"),
          connection_id: z.string().max(80).optional().nullable()
        })
        .parse(req.body ?? {});
      const def = defOf(b.connector_type);
      const needsConn = Boolean(def.metric_provider) || b.connector_type === "tiktok_conversions";
      let connectionId: string | null = null;
      if (b.connection_id) {
        const c = (await ctx.q<{ id: string; provider: string; status: string }>("SELECT id, provider, status FROM connections WHERE id = $1", [b.connection_id]))[0];
        if (!c) throw new DomainError("VALIDATION_FAILED", "Kết nối không tồn tại", { fieldErrors: { connection_id: "Chọn kết nối của doanh nghiệp" } });
        if (def.connection_provider && c.provider !== def.connection_provider) throw new DomainError("VALIDATION_FAILED", "Kết nối không cùng nền tảng với loại nguồn", { fieldErrors: { connection_id: `Cần kết nối ${def.label}` } });
        if (!["healthy", "read_only"].includes(c.status)) throw new DomainError("VALIDATION_FAILED", "Kết nối chưa sẵn sàng", { fieldErrors: { connection_id: "Kết nối đang hết hạn, chờ hoặc đã ngắt" } });
        connectionId = c.id;
      } else if (needsConn) {
        throw new DomainError("VALIDATION_FAILED", "Nguồn số liệu nền tảng cần một kết nối đã uỷ quyền", { fieldErrors: { connection_id: "Chọn kết nối nền tảng" } });
      }
      const status = def.editable_mapping && b.connector_type !== "webhook" ? "needs_mapping" : "connected";
      const id = newId("src");
      await ctx.tx(async (q) => {
        await q.query(
          "INSERT INTO data_sources (id, tenant_id, connection_id, connector_type, name, mapping_version, mapping, cadence_minutes, watermark, status, currency, timezone, quality_policy, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,1,'{}'::jsonb,$6,NULL,$7,$8,$9,$10,$11,$11)",
          [id, ctx.tenant.id, connectionId, b.connector_type, b.name, b.cadence_minutes, status, b.currency, b.timezone, JSON.stringify(def.default_policy), ctx.nowIso()]
        );
        await audit(q, ctx, { action: "data_source.created", object_type: "data_source", object_id: id, summary: `Thêm nguồn ${b.name} (${def.label}), lịch ${b.cadence_minutes} phút, ${b.currency}, ${b.timezone}` });
      });
      return { status: 201, body: { data: { id, status, status_label: SOURCE_STATUS_LABEL[status], next_step: status === "needs_mapping" ? "MAP_FIELDS" : "SYNC" }, meta: await ctx.meta() } };
    }, { required: true });
  });

  // ---------- S07 ánh xạ trường ----------
  app.patch("/api/v1/data-sources/:id/mapping", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("data.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, "PATCH /data-sources/:id/mapping", async () => {
      const b = z
        .object({
          version: z.number().int().positive(),
          fields: z.array(z.object({ source_field: z.string().min(1).max(80), target_field: z.string().min(1).max(80) })).min(1, "Cần ít nhất một trường").max(50),
          event_id_field: z.string().min(1).max(80).nullable().optional()
        })
        .parse(req.body ?? {});
      const s = await loadSource(ctx, id);
      const def = defOf(s.connector_type);
      if (!def.editable_mapping) throw new DomainError("VALIDATION_FAILED", "Ánh xạ của nguồn này do adapter nền tảng quản lý theo API version, không sửa tay");
      if (s.status === "disconnected") throw new DomainError("CONFLICT", "Nguồn đã ngắt kết nối");
      const v = validateMapping(def, { fields: b.fields, event_id_field: b.event_id_field ?? null });
      if (!v.complete) throw new DomainError("VALIDATION_FAILED", "Ánh xạ chưa hợp lệ", { fieldErrors: v.errors });
      const result = await ctx.tx(async (q) => {
        const cur = (await q.query<{ version: number; mapping_version: number; status: string; mapping: unknown }>("SELECT version, mapping_version, status, mapping FROM data_sources WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (cur.version !== b.version) throw new DomainError("CONFLICT", "Nguồn vừa được người khác cập nhật. Tải lại để xem ánh xạ mới nhất.");
        const mapping = { fields: b.fields, event_id_field: b.event_id_field ?? null, constants: {}, schema: "taki_dwh_v1" };
        const nextStatus = cur.status === "needs_mapping" ? "connected" : cur.status;
        const r = (await q.query<{ mapping_version: number; version: number }>("UPDATE data_sources SET mapping = $2, mapping_version = mapping_version + 1, status = $3, updated_at = $4, version = version + 1 WHERE id = $1 RETURNING mapping_version, version", [id, JSON.stringify(mapping), nextStatus, ctx.nowIso()])).rows[0];
        const resolved = (await q.query<{ id: string }>("UPDATE quality_findings SET state = 'resolved', updated_at = $2, version = version + 1 WHERE source_id = $1 AND check_type = 'schema' AND state <> 'resolved' RETURNING id", [id, ctx.nowIso()])).rows;
        await audit(q, ctx, { action: "data_source.mapping_updated", object_type: "data_source", object_id: id, summary: `Ánh xạ ${s.name} lên phiên bản ${r.mapping_version} (${b.fields.length} trường, event id ${b.event_id_field ?? "không dùng"})${resolved.length ? `; đóng ${resolved.length} sự cố schema` : ""}`, before_hash: hashPayload(cur.mapping), after_hash: hashPayload(mapping) });
        await outbox(q, ctx, "data_source.mapping_updated", id, { source_id: id, mapping_version: r.mapping_version });
        return { id, mapping_version: r.mapping_version, version: r.version, status: nextStatus, status_label: SOURCE_STATUS_LABEL[nextStatus], resolved_findings: resolved.map((x) => x.id) };
      });
      return { status: 200, body: { data: result, meta: await ctx.meta() } };
    }, { required: true });
  });

  // ---------- S07 thiết lập lịch đồng bộ ----------
  app.patch("/api/v1/data-sources/:id/schedule", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("data.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, "PATCH /data-sources/:id/schedule", async () => {
      const b = z.object({ version: z.number().int().positive(), cadence_minutes: z.number().int().min(5, "Tối thiểu 5 phút").max(1440, "Tối đa 1 ngày") }).parse(req.body ?? {});
      const s = await loadSource(ctx, id);
      const result = await ctx.tx(async (q) => {
        const cur = (await q.query<{ version: number; cadence_minutes: number }>("SELECT version, cadence_minutes FROM data_sources WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (cur.version !== b.version) throw new DomainError("CONFLICT");
        const r = (await q.query<{ version: number }>("UPDATE data_sources SET cadence_minutes = $2, updated_at = $3, version = version + 1 WHERE id = $1 RETURNING version", [id, b.cadence_minutes, ctx.nowIso()])).rows[0];
        await audit(q, ctx, { action: "data_source.schedule_updated", object_type: "data_source", object_id: id, summary: `Đổi lịch đồng bộ ${s.name}: ${cur.cadence_minutes} phút thành ${b.cadence_minutes} phút` });
        return { id, cadence_minutes: b.cadence_minutes, version: r.version };
      });
      return { status: 200, body: { data: result, meta: await ctx.meta() } };
    }, { required: true });
  });

  // ---------- S07 đồng bộ lại (sync job có checkpoint, worker chạy) ----------
  app.post("/api/v1/sync-jobs", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("data.manage");
    return withIdempotency(req, reply, "POST /sync-jobs", async () => {
      const today = localDate(ctx.now(), ctx.tenant.timezone);
      const zDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Dạng YYYY-MM-DD");
      const b = z.object({ source_id: z.string().min(1), window_start: zDay, window_end: zDay, reason: z.string().trim().max(300).optional() }).parse(req.body ?? {});
      const fe: Record<string, string> = {};
      if (b.window_start > b.window_end) fe.window_end = "Ngày kết thúc phải sau ngày bắt đầu";
      if (b.window_end > today) fe.window_end = "Không đồng bộ ngày trong tương lai";
      if (daysBetween(b.window_start, b.window_end > today ? today : b.window_end).length > 92) fe.window_start = "Tối đa 92 ngày mỗi lần";
      if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Khoảng ngày chưa hợp lệ", { fieldErrors: fe });
      const s = await loadSource(ctx, b.source_id);
      if (s.status === "disconnected") throw new DomainError("VALIDATION_FAILED", "Nguồn đã ngắt kết nối");
      if (s.status === "needs_mapping") throw new DomainError("VALIDATION_FAILED", "Nguồn chưa ánh xạ đủ trường bắt buộc, không đồng bộ được");
      const job = await ctx.tx(async (q) => {
        const busy = (await q.query("SELECT id FROM sync_jobs WHERE source_id = $1 AND state IN ('queued','running') LIMIT 1", [s.id])).rows;
        if (busy.length) throw new DomainError("CONFLICT", "Nguồn đang có lần đồng bộ chờ chạy");
        return createSyncJob(q, ctx, s, b.window_start, b.window_end, b.reason || "Đồng bộ lại thủ công");
      });
      return { status: 202, body: { data: job, meta: await ctx.meta() } };
    }, { required: true });
  });

  app.get("/api/v1/sync-jobs", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("data.read");
    const f = z.object({ source_id: z.string().optional(), state: z.enum(["queued", "running", "success", "partial", "failed"]).optional(), cursor: z.string().optional(), limit: z.coerce.number().optional() }).parse(req.query ?? {});
    const rows = await ctx.q<any>(
      "SELECT j.*, s.name AS source_name, s.connector_type FROM sync_jobs j JOIN data_sources s ON s.id = j.source_id AND s.tenant_id = j.tenant_id WHERE ($1::text IS NULL OR j.source_id = $1) AND ($2::text IS NULL OR j.state = $2) ORDER BY j.created_at DESC, j.id",
      [f.source_id ?? null, f.state ?? null]
    );
    const { items, page } = pageOf(rows, f.cursor, f.limit ?? 25);
    const names = await userNames(ctx, items.map((j) => j.requested_by));
    return sendOk(reply, { items: items.map((j) => syncJobItem(j, names)) }, await ctx.meta(), { page });
  });

  // ---------- S07 kiểm tra webhook: receipt + khử trùng theo event id (T12) ----------
  app.post("/api/v1/data-sources/:id/webhook-test", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("data.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, "POST /data-sources/:id/webhook-test", async () => {
      const b = z.object({ event_id: z.string().trim().regex(/^[\w.:-]{3,100}$/, "Event id 3-100 ký tự chữ, số, . _ : -") }).parse(req.body ?? {});
      const s = await loadSource(ctx, id);
      if (s.connector_type !== "webhook") throw new DomainError("VALIDATION_FAILED", "Chỉ nguồn webhook hỗ trợ gửi sự kiện thử");
      if (s.status === "disconnected") throw new DomainError("VALIDATION_FAILED", "Nguồn đã ngắt kết nối");
      const result = await ctx.tx(async (q) => {
        const now = ctx.nowIso();
        const receiptId = newId("wh");
        // Dedup theo nguồn + event id: ràng buộc unique (tenant_id, source_event_id), gửi lại không tạo thêm bản ghi
        const sourceEventId = `${s.id}:${b.event_id}`;
        const ins = (
          await q.query<{ id: string }>(
            "INSERT INTO leads (id, tenant_id, crm_id, source_event_id, brand_id, channel, campaign_entity_id, status, source_metadata, created_at, updated_at) VALUES ($1,$2,$3,$4,NULL,'webhook',NULL,'raw',$5,$6,$6) ON CONFLICT (tenant_id, source_event_id) DO NOTHING RETURNING id",
            [newId("lead"), ctx.tenant.id, `WH-${b.event_id}`.slice(0, 100), sourceEventId, JSON.stringify({ test: true, source_id: s.id, first_receipt_id: receiptId, note: "Sự kiện thử từ màn Nguồn dữ liệu (demo)" }), now]
          )
        ).rows[0];
        const duplicate = !ins;
        const leadId = ins?.id ?? (await q.query<{ id: string }>("SELECT id FROM leads WHERE source_event_id = $1", [sourceEventId])).rows[0]?.id ?? null;
        await q.query("INSERT INTO webhook_receipts (id, tenant_id, source_id, event_id, received_at, duplicate, payload_hash) VALUES ($1,$2,$3,$4,$5,$6,$7)", [receiptId, ctx.tenant.id, s.id, b.event_id, now, duplicate, hashPayload({ source_id: s.id, event_id: b.event_id })]);
        const counts = (await q.query<{ n: number }>("SELECT count(*)::int AS n FROM webhook_receipts WHERE source_id = $1 AND event_id = $2", [s.id, b.event_id])).rows[0];
        const records = (await q.query<{ n: number }>("SELECT count(*)::int AS n FROM leads WHERE source_event_id = $1", [sourceEventId])).rows[0];
        await audit(q, ctx, { action: duplicate ? "webhook.duplicate" : "webhook.received", object_type: "webhook_receipt", object_id: receiptId, summary: `Sự kiện thử ${b.event_id} vào ${s.name}: ${duplicate ? "trùng event id, không tạo bản ghi mới" : "tạo 1 lead thử"}` });
        return { receipt_id: receiptId, source_id: s.id, event_id: b.event_id, duplicate, business_record: { type: "lead", id: leadId, created: !duplicate }, receipts_for_event: counts.n, records_for_event: records.n, received_at: now };
      });
      return { status: 201, body: { data: result, meta: await ctx.meta() } };
    }, { required: true });
  });

  // ---------- S08 chất lượng dữ liệu ----------
  app.get("/api/v1/data-quality", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("data.read");
    const f = z.object({ period: z.string().regex(/^\d{4}-\d{2}$/).optional(), severity: z.enum(["P1", "P2", "P3"]).optional(), state: z.enum(["open", "assigned", "resolved"]).optional() }).parse(req.query ?? {});
    const quality = await computeQuality(ctx, f.period);
    const blocked = await blockedDecisions(ctx, quality);
    const findings = await ctx.q<any>(
      `SELECT f.id, f.source_id, s.name AS source_name, s.connector_type, f.check_type, f.severity, f.title, f.evidence, f.state, f.assignee_id, u.name AS assignee_name, u.email AS assignee_email, u.phone_masked AS assignee_phone,
         f.blocked_decision_ids, f.policy_version, f.created_at, f.updated_at, f.version
       FROM quality_findings f JOIN data_sources s ON s.id = f.source_id AND s.tenant_id = f.tenant_id LEFT JOIN users u ON u.id = f.assignee_id
       WHERE ($1::text IS NULL OR f.severity = $1) AND ($2::text IS NULL OR f.state = $2)
       ORDER BY CASE f.state WHEN 'open' THEN 0 WHEN 'assigned' THEN 1 ELSE 2 END, f.severity, f.updated_at DESC, f.id`,
      [f.severity ?? null, f.state ?? null]
    );
    const allCounts = await ctx.q<{ state: string; n: number }>("SELECT state, count(*)::int AS n FROM quality_findings GROUP BY state");
    const members = await ctx.q<{ id: string; name: string; email: string; roles: string[] }>("SELECT m.user_id AS id, u.name, u.email, m.roles FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND m.status = 'active' ORDER BY u.name", [ctx.tenant.id]);
    const meta = await ctx.meta();
    // Thiếu ngày ở bất kỳ nguồn nào: đánh dấu một phần (T14), không gọi tổng một phần là tổng đầy đủ
    if (quality.sources.some((s) => s.partial)) meta.partial = true;
    const delayed = quality.sources
      .filter((s) => s.checks.some((c) => c.key === "freshness" && c.applicable && c.passed === false))
      .map((s) => ({ source_id: s.id, name: s.name, provider_key: s.provider_key, watermark: s.watermark, age_hours: s.age_hours, threshold_hours: s.policy.max_freshness_hours, late_hours: s.age_hours === null ? null : Math.round((s.age_hours - s.policy.max_freshness_hours) * 10) / 10 }));
    return sendOk(
      reply,
      {
        ...quality,
        definitions: {
          score: "Điểm chất lượng = số kiểm tra đạt / số kiểm tra áp dụng, trên mọi nguồn đang kết nối. Mỗi nguồn dùng ngưỡng riêng trong chính sách chất lượng (có phiên bản).",
          freshness: "Độ mới = số giờ từ watermark đồng bộ thành công gần nhất đến hiện tại, so với ngưỡng giờ của nguồn.",
          completeness: "Độ đầy đủ = số ngày tài khoản có số liệu chi tiêu / số ngày kỳ vọng (từ đầu kỳ hoặc ngày kết nối đến hôm qua theo múi giờ doanh nghiệp).",
          duplicates: "Trùng lặp = bản ghi trùng khoá tự nhiên còn trong kho / tổng bản ghi. Sự kiện gửi lại bị chặn được đếm riêng, không tính là lỗi.",
          reconciliation: "Đối soát = (tổng chi tiêu cấp quảng cáo - tổng chi tiêu cấp chiến dịch) / tổng cấp chiến dịch trong kỳ, theo từng nền tảng.",
          schema: "Schema = nguồn đã ánh xạ đủ trường bắt buộc với kiểu tương thích và không báo lỗi schema."
        },
        delayed,
        findings: findings.map((x) => ({
          id: x.id,
          source_id: x.source_id,
          source_name: x.source_name,
          provider_key: defOf(x.connector_type).provider_key,
          check_type: x.check_type,
          check_label: CHECK_LABEL[x.check_type] ?? x.check_type,
          severity: x.severity,
          title: x.title,
          evidence: x.evidence,
          state: x.state,
          state_label: FINDING_STATE_LABEL[x.state] ?? x.state,
          assignee: x.assignee_id ? { id: x.assignee_id, name: x.assignee_name, email: x.assignee_email, phone_masked: x.assignee_phone } : null,
          blocked_decision_ids: x.blocked_decision_ids ?? [],
          policy_version: x.policy_version,
          created_at: iso(x.created_at),
          updated_at: iso(x.updated_at),
          version: x.version
        })),
        finding_counts: Object.fromEntries(["open", "assigned", "resolved"].map((s) => [s, allCounts.find((c) => c.state === s)?.n ?? 0])),
        blocked_decisions: blocked,
        members: members.filter((m) => permissionsForRoles(m.roles).has("data.read")).map((m) => ({ id: m.id, name: m.name, email: m.email })),
        can_manage: ctx.has("data.manage")
      },
      meta
    );
  });

  // ---------- S08 phân công sự cố ----------
  app.post("/api/v1/quality-findings/:id/assign", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("data.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, "POST /quality-findings/:id/assign", async () => {
      const b = z.object({ assignee_id: z.string().min(1), version: z.number().int().positive() }).parse(req.body ?? {});
      const m = (await ctx.q<{ user_id: string; roles: string[]; status: string; name: string }>("SELECT m.user_id, m.roles, m.status, u.name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND m.user_id = $2", [ctx.tenant.id, b.assignee_id]))[0];
      if (!m || m.status !== "active") throw new DomainError("VALIDATION_FAILED", "Người được phân công phải là thành viên đang hoạt động của doanh nghiệp", { fieldErrors: { assignee_id: "Chọn thành viên đang hoạt động" } });
      if (!permissionsForRoles(m.roles).has("data.read")) throw new DomainError("VALIDATION_FAILED", "Người được phân công cần quyền xem dữ liệu để xử lý sự cố", { fieldErrors: { assignee_id: "Thành viên này không có quyền xem dữ liệu" } });
      const result = await ctx.tx(async (q) => {
        const f = (await q.query<{ id: string; title: string; state: string; version: number; assignee_id: string | null }>("SELECT id, title, state, version, assignee_id FROM quality_findings WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!f) throw new DomainError("NOT_FOUND");
        if (f.version !== b.version) throw new DomainError("CONFLICT");
        if (f.state === "resolved") throw new DomainError("CONFLICT", "Sự cố đã khắc phục, không phân công lại");
        const r = (await q.query<{ version: number }>("UPDATE quality_findings SET assignee_id = $2, state = 'assigned', updated_at = $3, version = version + 1 WHERE id = $1 RETURNING version", [id, b.assignee_id, ctx.nowIso()])).rows[0];
        await audit(q, ctx, { action: "data_quality.assigned", object_type: "quality_finding", object_id: id, summary: `Phân công "${f.title}" cho ${m.name}` });
        await outbox(q, ctx, "data_quality.assigned", id, { finding_id: id, assignee_id: b.assignee_id });
        return { id, state: "assigned", state_label: FINDING_STATE_LABEL.assigned, assignee: { id: b.assignee_id, name: m.name }, version: r.version };
      });
      return { status: 200, body: { data: result, meta: await ctx.meta() } };
    }, { required: true });
  });

  // ---------- S08 chạy lại chỉ phạm vi thiếu ----------
  app.post("/api/v1/data-sources/:id/rerun", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("data.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, "POST /data-sources/:id/rerun", async () => {
      const b = z.object({ period: z.string().regex(/^\d{4}-\d{2}$/).optional() }).parse(req.body ?? {});
      const s = await loadSource(ctx, id);
      const quality = await computeQuality(ctx, b.period);
      const q = quality.sources.find((x) => x.id === id)!;
      if (!q.rerun.available) throw new DomainError("VALIDATION_FAILED", q.rerun.reason ?? "Không có phạm vi thiếu dữ liệu");
      const jobs = await ctx.tx(async (tq) => {
        const busy = (await tq.query("SELECT id FROM sync_jobs WHERE source_id = $1 AND state IN ('queued','running') LIMIT 1", [id])).rows;
        if (busy.length) throw new DomainError("CONFLICT", "Nguồn đang có lần đồng bộ chờ chạy");
        const out = [];
        for (const r of q.rerun.ranges) {
          const reason = q.rerun.kind === "missing_days" ? `Chạy lại phạm vi thiếu: ${r.days.map(dm).join(", ")}` : `Chạy lại từ watermark ${dm(r.start)} do dữ liệu trễ`;
          out.push(await createSyncJob(tq, ctx, s, r.start, r.end, reason));
        }
        return out;
      });
      return { status: 202, body: { data: { source_id: id, kind: q.rerun.kind, missing_days: q.rerun.ranges.flatMap((r) => r.days), jobs }, meta: await ctx.meta() } };
    }, { required: true });
  });
}
