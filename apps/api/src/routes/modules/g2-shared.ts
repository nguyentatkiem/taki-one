/**
 * Tiện ích dùng chung của nhóm G2 (S08-S13): ngân sách (estimate → reserve → settle/release, không tự nâng cap),
 * bản ghi job đồng bộ cho provider mock, provider mock tất định (keyword, SERP), parse CSV, tra tên người dùng.
 *
 * Hạn chế đã biết: không được đăng ký handler mới trong packages/runtime, nên provider mock chạy ngắn ngay trong
 * request (vẫn trả 202 + job_id + status_url, job ghi trạng thái cuối). Khi có provider live, chuyển phần
 * "process" sang worker và giữ nguyên hợp đồng API.
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { available, newId } from "@taki/domain";
import type { Ctx, SiteInfo } from "../../context";

export type BudgetCategory = "keyword" | "serp";

/** Đơn giá mock (VND): mỗi gợi ý từ khoá 500 đ, mỗi snapshot SERP 5.000 đ. */
export const UNIT_COST: Record<BudgetCategory, bigint> = { keyword: 500n, serp: 5000n };

export function budgetMonth(ctx: Ctx): string {
  return ctx.nowIso().slice(0, 7);
}

export interface BudgetRow { id: string; cap_minor: string; settled_minor: string; reserved_minor: string; currency: string; period_month: string }

export async function loadBudget(ctx: Ctx, projectId: string, category: BudgetCategory): Promise<BudgetRow | null> {
  return (await ctx.q<BudgetRow>("SELECT id, cap_minor::text AS cap_minor, settled_minor::text AS settled_minor, reserved_minor::text AS reserved_minor, currency, period_month FROM budgets WHERE project_id = $1 AND category = $2 AND period_month = $3", [projectId, category, budgetMonth(ctx)]))[0] ?? null;
}

export function budgetView(ctx: Ctx, b: BudgetRow | null, category: BudgetCategory) {
  if (!b) return { category, configured: false, visible: ctx.has("cost.read"), period_month: budgetMonth(ctx), cap_minor: null, settled_minor: null, reserved_minor: null, available_minor: null, currency: "VND", used_ratio: null };
  const cap = BigInt(b.cap_minor);
  const settled = BigInt(b.settled_minor);
  const reserved = BigInt(b.reserved_minor);
  const av = available({ cap_minor: cap, settled_minor: settled, reserved_minor: reserved });
  const canCost = ctx.has("cost.read");
  return {
    category,
    configured: true,
    visible: canCost,
    period_month: b.period_month,
    cap_minor: canCost ? cap.toString() : null,
    settled_minor: canCost ? settled.toString() : null,
    reserved_minor: canCost ? reserved.toString() : null,
    available_minor: canCost ? av.toString() : null,
    currency: b.currency,
    used_ratio: cap > 0n ? Number(settled + reserved) / Number(cap) : null
  };
}

/**
 * Kiểm tra trước khi giữ chỗ: không có hạn mức hoặc không đủ → BUDGET_EXCEEDED (ghi audit ở transaction riêng
 * để lần bị chặn vẫn có dấu vết). Không bao giờ tự nâng cap.
 */
export async function assertBudget(ctx: Ctx, projectId: string, category: BudgetCategory, estimate: bigint, purpose: string, objectId: string): Promise<BudgetRow> {
  const b = await loadBudget(ctx, projectId, category);
  const block = async (msg: string, context: Record<string, unknown>) => {
    await ctx.tx((q) => ctx.audit(q, { action: `budget.blocked_${category}`, object_type: "project", object_id: objectId, summary: `${purpose}: ${msg}`, after: context }));
    throw new DomainError("BUDGET_EXCEEDED", msg, { context });
  };
  if (!b) return block(`Chưa cấu hình hạn mức ngân sách '${category}' tháng ${budgetMonth(ctx)}. Không tự tạo hạn mức.`, { category, period_month: budgetMonth(ctx), estimated_minor: estimate.toString() });
  const av = available({ cap_minor: BigInt(b.cap_minor), settled_minor: BigInt(b.settled_minor), reserved_minor: BigInt(b.reserved_minor) });
  if (estimate > av) {
    const canCost = ctx.has("cost.read");
    return block(
      canCost ? `Ước tính ${estimate} đ vượt phần còn lại ${av} đ của hạn mức '${category}' tháng ${b.period_month}. Giảm phạm vi hoặc chờ người có quyền điều chỉnh hạn mức.` : `Vượt hạn mức '${category}' tháng ${b.period_month}. Giảm phạm vi hoặc chờ người có quyền điều chỉnh hạn mức.`,
      canCost ? { category, period_month: b.period_month, estimated_minor: estimate.toString(), available_minor: av.toString(), cap_minor: b.cap_minor, settled_minor: b.settled_minor, reserved_minor: b.reserved_minor } : { category, period_month: b.period_month }
    );
  }
  return b;
}

/** Giữ chỗ trong transaction; đọc lại dòng budget để tránh vượt khi chạy song song. */
export async function reserve(ctx: Ctx, q: Queryable, budgetId: string, estimate: bigint, purpose: string, jobId: string): Promise<string> {
  const b = (await q.query<{ cap_minor: string; settled_minor: string; reserved_minor: string }>("SELECT cap_minor::text AS cap_minor, settled_minor::text AS settled_minor, reserved_minor::text AS reserved_minor FROM budgets WHERE id = $1 FOR UPDATE", [budgetId])).rows[0];
  const av = available({ cap_minor: BigInt(b.cap_minor), settled_minor: BigInt(b.settled_minor), reserved_minor: BigInt(b.reserved_minor) });
  if (estimate > av) throw new DomainError("BUDGET_EXCEEDED", "Phần còn lại của hạn mức vừa thay đổi; không đủ để giữ chỗ", { context: { reason: "concurrent_reservation" } });
  const id = newId("res");
  await q.query("INSERT INTO budget_reservations (id, tenant_id, budget_id, job_id, purpose, estimated_minor, reserved_minor, state, created_at) VALUES ($1,$2,$3,$4,$5,$6,$6,'reserved',$7)", [id, ctx.tenant.id, budgetId, jobId, purpose.slice(0, 200), estimate.toString(), ctx.nowIso()]);
  await q.query("UPDATE budgets SET reserved_minor = reserved_minor + $2, version = version + 1 WHERE id = $1", [budgetId, estimate.toString()]);
  return id;
}

/** Settle chi phí thật và hoàn phần chưa dùng. actual = 0 → release toàn bộ (lỗi provider không tính tiền). */
export async function settleReservation(ctx: Ctx, q: Queryable, a: { budget_id: string; reservation_id: string; project_id: string; estimate: bigint; actual: bigint; category: BudgetCategory; units: number; unit: string; source: string; job_id: string; note?: string }) {
  const now = ctx.nowIso();
  const released = a.actual < a.estimate ? a.estimate - a.actual : 0n;
  const state = a.actual === 0n ? "released" : "settled";
  const reason = a.note ?? (released > 0n ? `Hoàn ${released} đ phần chưa dùng` : null);
  await q.query("UPDATE budget_reservations SET actual_minor = $2, state = $3, settled_at = $4, release_reason = $5 WHERE id = $1", [a.reservation_id, a.actual.toString(), state, now, reason]);
  await q.query("UPDATE budgets SET reserved_minor = reserved_minor - $2, settled_minor = settled_minor + $3, version = version + 1 WHERE id = $1", [a.budget_id, a.estimate.toString(), a.actual.toString()]);
  if (a.actual > 0n) await q.query("INSERT INTO usage_events (id, tenant_id, project_id, budget_id, category, units, unit, cost_minor, currency, source, job_id, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'VND',$9,$10,$11)", [newId("use"), ctx.tenant.id, a.project_id, a.budget_id, a.category, a.units, a.unit, a.actual.toString(), a.source, a.job_id, now]);
  return { released: released.toString(), state };
}

/**
 * Ghi bản ghi job cho tác vụ provider chạy ngắn trong request (không có handler worker cho nhóm G2).
 * Job ở trạng thái cuối (done/failed) ngay khi tạo nên worker không nhận lại; status_url vẫn đọc được.
 */
export async function insertFinishedJob(ctx: Ctx, q: Queryable, j: { id: string; project_id: string; kind: string; payload: unknown; state: "done" | "failed"; result: unknown; error: string | null }) {
  const now = ctx.nowIso();
  await q.query(
    `INSERT INTO jobs (id, tenant_id, project_id, queue, kind, payload, dedupe_key, state, priority, attempts, max_attempts, run_after, fence_token, last_error, result, correlation_id, created_by, created_at, updated_at)
     VALUES ($1,$2,$3,'agent',$4,$5,$6,$7,5,1,1,$8,0,$9,$10,$11,$12,$8,$8)`,
    [j.id, ctx.tenant.id, j.project_id, j.kind, JSON.stringify(j.payload ?? {}), `g2:${j.kind}:${j.id}`, j.state, now, j.error, JSON.stringify(j.result ?? null), ctx.traceId, ctx.user.id]
  );
}

/** Hash số nguyên tất định (FNV-1a) cho provider mock. */
export function h32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export type Intent = "informational" | "commercial" | "transactional" | "navigational" | "mixed";
export const INTENTS: Intent[] = ["informational", "commercial", "transactional", "navigational", "mixed"];

const VI_MODIFIERS: [string, Intent][] = [
  ["{s} là gì", "informational"], ["{s} cho doanh nghiệp", "commercial"], ["khoá học {s}", "commercial"], ["cách dùng {s}", "informational"],
  ["so sánh {s}", "commercial"], ["giá {s}", "transactional"], ["{s} cho người mới", "informational"], ["ứng dụng {s} trong bán hàng", "informational"],
  ["{s} cho spa", "commercial"], ["{s} tiếng việt", "informational"], ["mua {s}", "transactional"], ["{s} miễn phí", "informational"]
];
const EN_MODIFIERS: [string, Intent][] = [
  ["what is {s}", "informational"], ["{s} for small business", "commercial"], ["{s} course", "commercial"], ["{s} pricing", "transactional"],
  ["best {s} tools", "commercial"], ["how to use {s}", "informational"], ["{s} examples", "informational"], ["{s} vs chatbot", "commercial"]
];

export interface KeywordSuggestion { text: string; intent: Intent; volume_point: number | null; volume_low: number | null; volume_high: number | null; difficulty: number | null }

/** Keyword provider mock: gợi ý tất định; khoảng 1/5 không có volume (N/A, không phải 0 nhu cầu). */
export function mockKeywordSuggestions(seed: string, locale: string, max: number): KeywordSuggestion[] {
  const base = seed.trim().toLowerCase().replace(/\s+/g, " ");
  const mods = locale.toLowerCase().startsWith("vi") ? VI_MODIFIERS : EN_MODIFIERS;
  return mods.slice(0, Math.max(0, max)).map(([tpl, intent]) => {
    const text = tpl.replace("{s}", base);
    const h = h32(`${locale}|${text}`);
    if (h % 5 === 0) return { text, intent, volume_point: null, volume_low: null, volume_high: null, difficulty: null };
    const point = Math.round((50 + (h % 4000)) / 10) * 10;
    return { text, intent, volume_point: point, volume_low: Math.round(point * 0.7), volume_high: Math.round(point * 1.4), difficulty: 10 + (h % 60) };
  });
}

export interface MockSerpResult { rank: number; rank_type: string; url: string; domain: string; title: string; is_own: boolean; content_type: string | null; snippet: string | null }

function slugify(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

/** SERP provider mock: thứ tự phụ thuộc truy vấn + thiết bị + vị trí (đổi scope → kết quả khác). */
export function mockSerp(query: string, device: string, geo: string, ownDomain: string, ownUrl: { url: string; title: string | null; page_type: string } | null, competitorDomains: string[]): { features: string[]; results: MockSerpResult[] } {
  const q = query.toLowerCase();
  const h = h32(`${q}|${device}|${geo}`);
  const slug = slugify(query) || "ket-qua";
  const features = q.includes("là gì") || q.startsWith("what is") ? ["ai_overview", "paa"] : q.includes("khoá học") || q.includes("khóa học") || q.includes("course") ? ["video", "paa"] : ["paa"];
  const pool = [...competitorDomains, "blog-cong-nghe-mau.vn", "thu-vien-kien-thuc-mau.vn"];
  const out: MockSerpResult[] = [];
  let rank = 1;
  if (features.includes("ai_overview")) out.push({ rank: rank++, rank_type: "ai_overview_citation", url: `https://${pool[h % pool.length]}/${slug}/`, domain: pool[h % pool.length], title: `Tổng quan: ${query}`, is_own: false, content_type: "article", snippet: null });
  const organic = pool.map((d, i) => ({ d, k: h32(`${d}|${q}|${device}|${geo}`) + i })).sort((a, b) => a.k - b.k).map((x) => x.d);
  const ownRank = ownUrl ? 2 + (h % 6) + (device === "desktop" ? 1 : 0) : null;
  for (const d of organic) {
    if (ownRank !== null && rank === ownRank) {
      out.push({ rank: rank++, rank_type: "organic", url: ownUrl!.url, domain: ownDomain, title: ownUrl!.title ?? query, is_own: true, content_type: ownUrl!.page_type, snippet: null });
    }
    if (rank === 3 && features.includes("video")) out.push({ rank: rank++, rank_type: "video", url: `https://video-mau.vn/${slug}/`, domain: "video-mau.vn", title: `Video: ${query}`, is_own: false, content_type: "video", snippet: null });
    if (rank === 4 && features.includes("paa")) out.push({ rank: rank++, rank_type: "paa", url: `https://${d}/hoi-dap/${slug}/`, domain: d, title: `Câu hỏi thường gặp: ${query}`, is_own: false, content_type: "faq", snippet: null });
    out.push({ rank: rank++, rank_type: "organic", url: `https://${d}/${slug}/`, domain: d, title: `${query} (${d})`, is_own: false, content_type: (h32(d) % 2) ? "article" : "landing", snippet: "Nội dung mẫu do provider mock trả về." });
  }
  if (ownRank !== null && !out.some((r) => r.is_own)) out.push({ rank: rank++, rank_type: "organic", url: ownUrl!.url, domain: ownDomain, title: ownUrl!.title ?? query, is_own: true, content_type: ownUrl!.page_type, snippet: null });
  return { features, results: out.slice(0, 10) };
}

/** Parse CSV (RFC 4180 cơ bản): dấu ngoặc kép, "" thoát, CRLF, BOM; tự nhận dấu phân cách , ; hoặc tab. */
export function parseCsv(text: string): { rows: string[][]; delimiter: string } {
  const src = text.replace(/^﻿/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] ?? "";
  const counts: [string, number][] = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length - 1]);
  const delimiter = counts.sort((a, b) => b[1] - a[1])[0][1] > 0 ? counts[0][0] : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQ = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQ) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQ = false;
      } else cell += c;
      continue;
    }
    if (c === '"' && cell === "") inQ = true;
    else if (c === delimiter) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return { rows: rows.filter((r) => r.some((x) => x.trim() !== "")), delimiter };
}

/** Chuẩn hoá tiêu đề cột: bỏ dấu, chữ thường, khoảng trắng → _. */
export function normHeader(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "d").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

export async function userNames(ctx: Ctx, ids: (string | null | undefined)[]): Promise<Record<string, string>> {
  const list = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (!list.length) return {};
  const r = await ctx.db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [list]);
  return Object.fromEntries(r.rows.map((u) => [u.id, u.name]));
}

/** Thành viên hoạt động có quyền vào dự án hiện tại (để chọn owner). */
export async function projectMembers(ctx: Ctx): Promise<{ id: string; name: string; roles: string[] }[]> {
  const p = ctx.requireProject();
  const mems = await ctx.q<{ user_id: string; roles: string[]; project_ids: string[] | null; project_roles: Record<string, string[]> }>("SELECT user_id, roles, project_ids, project_roles FROM memberships WHERE status = 'active'");
  const inScope = mems.filter((m) => (!m.project_ids || m.project_ids.includes(p.id)) && !m.roles.includes("ai_service"));
  const names = await userNames(ctx, inScope.map((m) => m.user_id));
  return inScope.map((m) => ({ id: m.user_id, name: names[m.user_id] ?? m.user_id, roles: m.project_roles?.[p.id]?.length ? m.project_roles[p.id] : m.roles })).sort((a, b) => a.name.localeCompare(b.name, "vi"));
}

/** URL thuộc host đã xác minh của site (không nhận URL ngoài phạm vi). */
export function urlInSite(site: SiteInfo, raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    const hosts = site.allowed_hosts.length ? site.allowed_hosts : [site.domain];
    return hosts.map((x) => x.toLowerCase()).includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export const AGENT_CODES = ["A01", "A02", "A03", "A04", "A05", "A06", "A07", "A08", "A09", "A10", "A11", "A12"] as const;
