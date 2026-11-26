/**
 * G4 dùng chung: nhãn, kết quả hợp lệ theo loại hoạt động, đọc kết nối (integrations), tra tên bản ghi liên kết,
 * kiểm tra quyền hoạt động (đọc qua activityVisibilitySql, sửa theo chủ sở hữu/phạm vi/bản ghi liên kết).
 * Mọi hàm nhận ctx đều gọi NGOÀI ctx.tx (PGlite một kết nối).
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { localParts } from "@taki/domain";
import type { Ctx } from "../../context";
import { activityVisibilitySql, leadAccess, opportunityAccess } from "../../lib/access";
import { iso } from "../../http";

export const ACTIVITY_KINDS = ["call", "meeting", "email", "message", "task", "note"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

export const KIND_LABEL: Record<ActivityKind, string> = { call: "Cuộc gọi", meeting: "Cuộc hẹn", email: "Email", message: "Tin nhắn", task: "Nhiệm vụ", note: "Ghi chú" };
export const STATUS_LABEL: Record<string, string> = { planned: "Đã lên lịch", done: "Đã xong", cancelled: "Đã huỷ" };

/** Kết quả hợp lệ theo loại (đặc tả mục 10: hoạt động hoàn thành phải có kết quả phù hợp loại). */
export const OUTCOMES: Record<ActivityKind, Record<string, string>> = {
  call: { connected: "Đã kết nối", no_answer: "Không nghe máy", busy: "Máy bận", wrong_number: "Sai số", callback: "Khách hẹn gọi lại", voicemail: "Để lại lời nhắn thoại" },
  meeting: { held: "Đã diễn ra", no_show: "Khách không tham dự" },
  email: { sent: "Đã gửi", replied: "Khách đã trả lời", no_reply: "Chưa phản hồi" },
  message: { sent: "Đã gửi", replied: "Khách đã trả lời", no_reply: "Chưa phản hồi" },
  task: { done: "Đã hoàn thành", not_needed: "Không cần thực hiện" },
  note: { noted: "Đã ghi nhận" }
};

/** Chỉ "connected" là đã nói chuyện; các kết quả còn lại của cuộc gọi là nỗ lực liên hệ. */
export function isConnected(kind: string, outcome: string | null | undefined): boolean {
  return kind === "call" && outcome === "connected";
}

export const WS_LABEL: Record<string, string> = {
  not_connected: "Workspace chưa kết nối: lịch chỉ lưu trong CRM, không gửi lời mời ra ngoài",
  pending: "Chờ đồng bộ Workspace",
  synced: "Đã đồng bộ Workspace",
  failed: "Đồng bộ Workspace lỗi"
};

export const CHANNEL_LABEL: Record<string, string> = { email: "Email", zalo: "Zalo OA", sms: "SMS", messenger: "Messenger", phone: "Điện thoại" };
export const PURPOSE_LABEL: Record<string, string> = { care: "Chăm sóc", transactional: "Giao dịch", marketing: "Tiếp thị" };
export const MESSAGE_STATUS_LABEL: Record<string, string> = { draft: "Nháp", sending: "Đang gửi", sent: "Đã gửi đến nhà cung cấp", delivered: "Đã phát", read: "Đã đọc", failed: "Lỗi", received: "Tin khách gửi" };
export const SEQ_STATUS_LABEL: Record<string, string> = { draft: "Bản nháp", pending_approval: "Chờ duyệt", active: "Đang chạy", paused: "Tạm dừng", stopped: "Đã dừng" };
export const RUN_STATUS_LABEL: Record<string, string> = { sent: "Đã gửi", skipped: "Bỏ qua", blocked: "Bị chặn trước khi gửi", manual_task: "Chuyển việc thủ công", failed: "Lỗi nhà cung cấp" };

/** Kênh hộp thư → khoá connector trong integrations. Kênh không có connector được phê duyệt → null. */
export const CONNECTOR_BY_CHANNEL: Record<string, string | null> = { email: "email_sandbox", zalo: "zalo_oa", sms: null, messenger: null };

/** Kênh quyền liên hệ (consents.channel) theo kênh gửi. */
export function consentChannel(channel: string): string {
  return channel === "task" ? "phone" : channel;
}

export interface ConnectorState { key: string | null; id: string | null; name: string; status: string; can_send: boolean; delivery_receipts: boolean; read_receipts: boolean; calendar: boolean; last_sync_at: string | null; note: string | null }

function connectorRow(key: string | null, r: any | undefined, channel?: string): ConnectorState {
  if (!key || !r) return { key, id: null, name: channel ? `${CHANNEL_LABEL[channel] ?? channel} (chưa có kết nối được phê duyệt)` : "Chưa cấu hình", status: "not_connected", can_send: false, delivery_receipts: false, read_receipts: false, calendar: false, last_sync_at: null, note: "Chưa có kết nối được phê duyệt cho kênh này" };
  const caps = (typeof r.capabilities === "string" ? JSON.parse(r.capabilities) : r.capabilities) ?? {};
  const connected = r.status === "connected";
  return { key, id: r.id, name: r.name, status: r.status, can_send: connected && Boolean(caps.send), delivery_receipts: connected && Boolean(caps.delivery_receipts), read_receipts: connected && Boolean(caps.read_receipts), calendar: connected && Boolean(caps.calendar), last_sync_at: iso(r.last_sync_at), note: r.note ?? null };
}

export async function connectorFor(ctx: Ctx, channel: string): Promise<ConnectorState> {
  const key = CONNECTOR_BY_CHANNEL[channel] ?? null;
  if (!key) return connectorRow(null, undefined, channel);
  const r = (await ctx.q("SELECT id, key, name, status, capabilities, last_sync_at, note FROM integrations WHERE key = $1", [key]))[0];
  return connectorRow(key, r, channel);
}

export async function connectorForQ(q: Queryable, channel: string): Promise<ConnectorState> {
  const key = CONNECTOR_BY_CHANNEL[channel] ?? null;
  if (!key) return connectorRow(null, undefined, channel);
  const r = (await q.query("SELECT id, key, name, status, capabilities, last_sync_at, note FROM integrations WHERE key = $1", [key])).rows[0];
  return connectorRow(key, r, channel);
}

export async function workspaceState(ctx: Ctx): Promise<ConnectorState> {
  const r = (await ctx.q("SELECT id, key, name, status, capabilities, last_sync_at, note FROM integrations WHERE key = 'workspace'"))[0];
  return connectorRow("workspace", r);
}

/** Nhà cung cấp email mô phỏng (sandbox): địa chỉ chứa "bounce"/"reject" bị từ chối; còn lại nhận gửi. Không có xác nhận đọc. */
export function sandboxProvider(address: string | null | undefined): { ok: true } | { ok: false; code: string; detail: string } {
  const a = (address ?? "").toLowerCase();
  if (!a) return { ok: false, code: "NO_RECIPIENT", detail: "Liên hệ chưa có địa chỉ nhận cho kênh này" };
  if (a.includes("bounce") || a.includes("reject")) return { ok: false, code: "PROVIDER_REJECTED", detail: "Nhà cung cấp email (mô phỏng) từ chối địa chỉ người nhận. Chưa gửi tới khách; có thể thử lại cùng khoá chống trùng." };
  return { ok: true };
}

/** Thay biến mẫu bằng giá trị (nội dung mẫu là văn bản thuần). */
export function renderTemplate(body: string, vars: { ten_lien_he?: string | null; ten_khach?: string | null; ten_sales?: string | null }): string {
  return body.replace(/\{\{\s*(ten_lien_he|ten_khach|ten_sales)\s*\}\}/g, (_m, k: string) => (vars as any)[k] ?? "anh/chị");
}

export function isValidTz(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function zIsoRefine(v: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) && !Number.isNaN(Date.parse(v));
}

/** Queryable đọc từ ctx (dùng cho hàm lib nhận q) NGOÀI transaction. */
export function qOf(ctx: Ctx): Queryable {
  return { query: async (sql, params) => ({ rows: await ctx.q(sql, params) }) };
}

export interface Refs {
  customers: Map<string, { id: string; code: string; display_name: string; owner_id: string; kind: string }>;
  contacts: Map<string, { id: string; display_name: string }>;
  opportunities: Map<string, { id: string; code: string; name: string; status: string; stage_name: string | null }>;
  leads: Map<string, { id: string; code: string; full_name: string; status: string }>;
}

/** Tên/mã bản ghi liên kết để hiển thị (bản ghi chính đã được lọc quyền trước khi gọi). */
export async function loadRefs(ctx: Ctx, rows: Record<string, any>[]): Promise<Refs> {
  const ids = (k: string) => [...new Set(rows.map((r) => r[k]).filter(Boolean))] as string[];
  const cu = ids("customer_id");
  const co = ids("contact_id");
  const op = ids("opportunity_id");
  const le = ids("lead_id");
  const customers = new Map((cu.length ? await ctx.q("SELECT id, code, display_name, owner_id, kind FROM customers WHERE id = ANY($1)", [cu]) : []).map((r: any) => [r.id, r]));
  const contacts = new Map((co.length ? await ctx.q("SELECT id, display_name FROM contacts WHERE id = ANY($1)", [co]) : []).map((r: any) => [r.id, r]));
  const opportunities = new Map((op.length ? await ctx.q("SELECT o.id, o.code, o.name, o.status, s.name AS stage_name FROM opportunities o LEFT JOIN pipeline_stages s ON s.id = o.stage_id WHERE o.id = ANY($1)", [op]) : []).map((r: any) => [r.id, r]));
  const leads = new Map((le.length ? await ctx.q("SELECT id, code, full_name, status FROM leads WHERE id = ANY($1)", [le]) : []).map((r: any) => [r.id, r]));
  return { customers, contacts, opportunities, leads } as Refs;
}

export function refOf(refs: Refs, r: Record<string, any>) {
  const c = r.customer_id ? refs.customers.get(r.customer_id) : null;
  const ct = r.contact_id ? refs.contacts.get(r.contact_id) : null;
  const o = r.opportunity_id ? refs.opportunities.get(r.opportunity_id) : null;
  const l = r.lead_id ? refs.leads.get(r.lead_id) : null;
  return {
    customer: c ? { id: c.id, code: c.code, name: c.display_name, link: `/customers/${c.id}` } : null,
    contact: ct ? { id: ct.id, name: ct.display_name } : null,
    opportunity: o ? { id: o.id, code: o.code, name: o.name, status: o.status, stage_name: o.stage_name, link: `/opportunities/${o.id}` } : null,
    lead: l ? { id: l.id, code: l.code, name: l.full_name, status: l.status, link: `/leads/${l.id}` } : null
  };
}

/** Giờ địa phương theo múi giờ hiển thị. */
export function localOf(v: unknown, tz: string): { date: string; time: string } | null {
  const s = iso(v);
  if (!s) return null;
  const p = localParts(s, tz);
  return { date: p.date, time: `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}` };
}

/** Đọc một hoạt động trong phạm vi (ngoài phạm vi, ghi chú riêng của người khác → 404). */
export async function loadActivity(ctx: Ctx, id: string): Promise<Record<string, any>> {
  if (!ctx.has("activity.use")) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền xem hoạt động bán hàng");
  const params: unknown[] = [id];
  const row = (await ctx.q(`SELECT a.* FROM activities a WHERE a.id = $1 AND ${activityVisibilitySql(ctx, "a", params)}`, params))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  return row;
}

/** Quyền sửa hoạt động: người phụ trách/người tạo, giám đốc (toàn doanh nghiệp), trưởng đội của người phụ trách, hoặc người sửa được bản ghi liên kết. */
export async function activityEditable(ctx: Ctx, row: Record<string, any>): Promise<boolean> {
  if (!ctx.has("activity.use")) return false;
  if (row.owner_id === ctx.member.id || row.created_by === ctx.member.id) return true;
  if (row.is_private) return false;
  if (ctx.scope === "tenant") return true;
  if (ctx.scope === "team" && ctx.ledTeamIds.length) {
    const inTeam = await ctx.q("SELECT 1 FROM team_memberships WHERE member_id = $1 AND team_id = ANY($2) LIMIT 1", [row.owner_id, ctx.ledTeamIds]);
    if (inTeam.length) return true;
  }
  if (row.opportunity_id && (await opportunityAccess(ctx, row.opportunity_id)).access === "edit") return true;
  if (row.lead_id && (await leadAccess(ctx, row.lead_id)).access === "edit") return true;
  return false;
}

export async function requireActivity(ctx: Ctx, id: string, mode: "read" | "edit" = "read") {
  const row = await loadActivity(ctx, id);
  const editable = await activityEditable(ctx, row);
  if (mode === "edit" && !editable) throw new DomainError("SCOPE_DENIED", "Bạn chỉ có quyền xem hoạt động này");
  return { row, editable };
}

/** Khách hàng của một liên hệ (cá nhân: contacts.customer_id; tổ chức: qua account_contacts → accounts.customer_id). */
export async function customersOfContact(ctx: Ctx, contactId: string): Promise<string[]> {
  const rows = await ctx.q<{ customer_id: string }>(
    "SELECT customer_id FROM contacts WHERE id = $1 AND customer_id IS NOT NULL UNION SELECT a.customer_id FROM account_contacts ac JOIN accounts a ON a.id = ac.account_id WHERE ac.contact_id = $1",
    [contactId]
  );
  return rows.map((r) => r.customer_id);
}

/** Liên hệ chính của khách (cá nhân: contact_id; tổ chức: người liên hệ chính của doanh nghiệp). */
export async function primaryContactQ(q: Queryable, customerId: string): Promise<{ id: string; display_name: string; email: string | null; phone: string | null } | null> {
  const c = (await q.query<{ contact_id: string | null; account_id: string | null }>("SELECT contact_id, account_id FROM customers WHERE id = $1", [customerId])).rows[0];
  if (!c) return null;
  if (c.contact_id) return (await q.query<any>("SELECT id, display_name, email, phone FROM contacts WHERE id = $1", [c.contact_id])).rows[0] ?? null;
  const r = (await q.query<any>("SELECT ct.id, ct.display_name, ct.email, ct.phone FROM account_contacts ac JOIN accounts a ON a.id = ac.account_id JOIN contacts ct ON ct.id = ac.contact_id WHERE a.customer_id = $1 AND (ac.valid_to IS NULL OR ac.valid_to >= CURRENT_DATE) ORDER BY ac.is_primary DESC, ac.created_at LIMIT 1", [customerId])).rows[0];
  return r ?? null;
}
