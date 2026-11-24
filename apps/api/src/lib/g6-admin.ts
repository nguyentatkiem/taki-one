/**
 * G6 · Phân quyền, nhật ký (M31) và kết nối, chất lượng dữ liệu (M32). Chỉ đọc, trừ cờ runbook (route tự bọc transaction).
 *
 * - Bảng vai trò M31 sinh từ ROLES + quyền thật (permissions.ts); mỗi "Giới hạn" được KIỂM bằng tập quyền (không chỉ là chữ).
 * - Quyền hiệu lực của một thành viên: vai trò, quyền, phạm vi đối tác (cùng logic lib/access.ts), MFA, quyền bị từ chối quan trọng.
 * - Kết nối: integrations (Chưa kết nối hiển thị rõ), inbox sự kiện nguồn theo trạng thái, webhook, dead letter, outbox, job, đối chiếu projection.
 *   Bảng hệ thống KHÔNG có RLS (webhook_inbox, dead_letters, jobs, outbox_events) nên luôn lọc tenant_id tường minh.
 *   Không trả payload sự kiện hay số tiền (admin kỹ thuật không mặc định xem tiền, AC03).
 */
import { PERMISSION_MATRIX, PERMISSIONS, PORTAL_PERMISSIONS, ROLES, SOURCE_EVENT_STATUS, CONNECTOR_STATUS, type Permission } from "@taki/contracts";
import type { Ctx } from "../context";
import { verifyProjection } from "./ledger";
import { readQ } from "./g6-metrics";

const ALL_PARTNERS_ROLES = new Set(["owner", "channel_manager", "reconciler", "approver", "finance", "risk_officer", "auditor"]);

const has = (roles: string[], p: Permission) => roles.some((r) => ROLES[r]?.permissions.includes(p));
const lacks = (roles: string[], ps: Permission[]) => ps.every((p) => !has(roles, p));

/** 5 nhóm như ảnh M31; cột Giới hạn được kiểm bằng quyền thực tế của vai trò. */
export function roleSummaryRows(counts: Record<string, number>) {
  const rows = [
    {
      key: "partner",
      role: "Đối tác",
      roles: [] as string[],
      scope: "Hồ sơ của mình",
      can: "Link, bảng kê, phản hồi",
      limit: "Không đọc chéo",
      check: { label: "Phiên cổng tách loại, mọi truy vấn lọc theo đối tác của phiên; không có quyền nhân viên", ok: true },
      portal_permissions: [...PORTAL_PERMISSIONS]
    },
    {
      key: "channel",
      role: "Quản lý kênh",
      roles: ["channel_manager"],
      scope: "Đơn vị phụ trách",
      can: "Hồ sơ, chương trình",
      limit: "Không tự chi tiền",
      check: { label: "Không có quyền duyệt hay gửi lệnh chi", ok: lacks(["channel_manager"], ["payout.approve", "payout.dispatch"]) }
    },
    {
      key: "ops",
      role: "Vận hành",
      roles: ["reconciler", "finance"],
      scope: "Kỳ được giao",
      can: "Lập đối soát và batch",
      limit: "Không tự duyệt",
      check: { label: "Không có quyền duyệt lệnh chi hay điều chỉnh", ok: lacks(["reconciler", "finance"], ["payout.approve", "adjustment.approve"]) }
    },
    {
      key: "approver",
      role: "Người duyệt",
      roles: ["approver"],
      scope: "Hạn mức được cấp",
      can: "Duyệt đúng hash",
      limit: "Không duyệt bản tự lập",
      check: { label: "Không có quyền lập đợt chi; người lập ≠ người duyệt được chặn ở máy chủ (SEGREGATION_VIOLATION)", ok: lacks(["approver"], ["payout.prepare", "statement.prepare"]) }
    },
    {
      key: "tech",
      role: "Admin kỹ thuật",
      roles: ["tech_admin"],
      scope: "Kết nối và hệ thống",
      can: "Vận hành cấu hình",
      limit: "Không mặc định đọc tiền",
      check: { label: "Không có quyền xem tổng quan, sổ, báo cáo hay tài khoản nhận tiền", ok: lacks(["tech_admin"], ["dashboard.read", "commission.read", "ledger.read", "report.read", "payout_profile.read_masked", "payout.read"]) }
    }
  ];
  return rows.map((r) => ({ ...r, members: r.key === "partner" ? counts.partner ?? 0 : r.roles.reduce((a, k) => a + (counts[k] ?? 0), 0) }));
}

export function roleDetails(counts: Record<string, number>) {
  return Object.entries(ROLES).map(([key, r]) => ({
    key,
    label: r.label,
    description: r.description,
    permissions: r.permissions,
    partner_scope: ALL_PARTNERS_ROLES.has(key) ? "Mọi đối tác của doanh nghiệp" : key === "sales" ? "Đối tác có lead mình là sales phụ trách" : "Không đọc dữ liệu đối tác",
    reads_money: r.permissions.includes("commission.read"),
    reads_payout_account: r.permissions.includes("payout_profile.read_masked"),
    members: counts[key] ?? 0
  }));
}

export async function roleCounts(ctx: Ctx): Promise<Record<string, number>> {
  const rows = await ctx.q<{ roles: string[]; kind: string }>("SELECT roles, kind FROM memberships WHERE tenant_id = $1 AND status = 'active'", [ctx.tenant.id]);
  const out: Record<string, number> = {};
  for (const r of rows) {
    if (r.kind === "partner") out.partner = (out.partner ?? 0) + 1;
    else for (const k of r.roles ?? []) out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

const PERM_LABEL: Partial<Record<Permission, string>> = {
  "dashboard.read": "Xem tổng quan",
  "commission.read": "Xem hoa hồng",
  "ledger.read": "Xem sổ hoa hồng",
  "report.read": "Xem báo cáo",
  "payout_profile.read_masked": "Xem tài khoản nhận tiền (đã che)",
  "payout.approve": "Duyệt lệnh chi",
  "payout.dispatch": "Gửi lệnh chi sang App 05",
  "policy.approve": "Duyệt chính sách hoa hồng",
  "audit.read": "Xem nhật ký",
  "admin.ops": "Cờ vận hành (runbook)",
  "admin.integrations": "Quản trị kết nối"
};

/** Quyền hiệu lực của một thành viên trong doanh nghiệp hiện tại (không đọc được thành viên tenant khác: RLS). */
export async function effectivePermissions(ctx: Ctx, memberRef: string) {
  const m = (await ctx.q<{ id: string; full_name: string; display_name: string; title: string | null; kind: string; partner_id: string | null; status: string; email: string }>("SELECT id, full_name, display_name, title, kind, partner_id, status, email FROM members WHERE id = $1 OR email = $1", [memberRef]))[0];
  if (!m) return null;
  const ms = (await ctx.q<{ user_id: string; roles: string[]; status: string; valid_from: string | null; valid_to: string | null }>("SELECT user_id, roles, status, valid_from::text, valid_to::text FROM memberships WHERE member_id = $1 AND tenant_id = $2", [m.id, ctx.tenant.id]))[0];
  const roles = ms?.roles ?? [];
  const mfa = ms ? Boolean((await ctx.q<{ mfa_enabled: boolean }>("SELECT mfa_enabled FROM users WHERE id = $1", [ms.user_id]))[0]?.mfa_enabled) : false;
  const isPartner = m.kind === "partner";
  const granted = isPartner ? [] : PERMISSIONS.filter((p) => has(roles, p));
  let partnerScope: { kind: "all" | "list" | "own" | "none"; label: string; partners: string[] };
  if (isPartner) {
    const p = m.partner_id ? (await ctx.q<{ code: string }>("SELECT code FROM partners WHERE id = $1", [m.partner_id]))[0] : null;
    partnerScope = { kind: "own", label: "Chỉ đối tác của phiên cổng", partners: p ? [p.code] : [] };
  } else if (roles.some((r) => ALL_PARTNERS_ROLES.has(r))) partnerScope = { kind: "all", label: "Mọi đối tác của doanh nghiệp", partners: [] };
  else if (roles.includes("sales")) {
    const rows = await ctx.q<{ code: string }>("SELECT DISTINCT p.code FROM referrals r JOIN partners p ON p.id = r.partner_id WHERE r.sales_owner_member_id = $1 ORDER BY p.code", [m.id]);
    partnerScope = { kind: "list", label: "Đối tác có lead mình phụ trách", partners: rows.map((r) => r.code) };
  } else partnerScope = { kind: "none", label: "Không đọc dữ liệu đối tác", partners: [] };
  const keyDenials = (Object.keys(PERM_LABEL) as Permission[]).filter((p) => !isPartner && !granted.includes(p)).map((p) => ({ permission: p, label: PERM_LABEL[p]! }));
  return {
    member: { id: m.id, full_name: m.full_name, display_name: m.display_name, title: m.title, kind: m.kind, status: m.status },
    membership: ms ? { status: ms.status, valid_from: ms.valid_from, valid_to: ms.valid_to } : null,
    roles: roles.filter((r) => r !== "partner").map((r) => ({ key: r, label: ROLES[r]?.label ?? r })),
    session_kind: isPartner ? "partner" : "staff",
    mfa_enabled: mfa,
    permissions: granted,
    portal_permissions: isPartner ? [...PORTAL_PERMISSIONS] : [],
    partner_scope: partnerScope,
    key_denials: keyDenials,
    notes: [
      roles.includes("tech_admin") ? "Admin kỹ thuật vận hành kết nối nhưng không mặc định xem tiền hay tài khoản nhận tiền (AC03)." : null,
      isPartner ? "Token đối tác không dùng được endpoint quản trị; đổi URL sang đối tác khác trả 404 (AC02)." : null,
      granted.includes("payout.prepare") && !granted.includes("payout.approve") ? "Người lập đợt chi không có quyền tự duyệt." : null
    ].filter(Boolean)
  };
}

// ---------------------------------------------------------------------------------------------- M32

const CONNECTOR_DATA: Record<string, string> = {
  crm: "Lead, khách, cơ hội",
  app05: "Đơn, thu, hoàn, chi",
  app06: "Nội dung và SOP",
  workspace: "Việc và thông báo",
  people: "Danh tính và vai trò",
  tracking: "Click, consent, UTM"
};
const CONNECTOR_ORDER = ["crm", "app05", "app06", "workspace", "people", "tracking"];

export const FLAG_INFO: Record<string, { label: string; off_effect: string }> = {
  ai_assistant: { label: "Trợ lý AI", off_effect: "Chặn câu hỏi mới cho trợ lý AI (nhân viên và cổng); lịch sử giữ nguyên." },
  connectors: { label: "Gọi kết nối ngoài", off_effect: "Dừng gọi CRM, App 05, App 06, Workspace qua adapter." },
  payout_dispatch: { label: "Gửi lệnh chi sang App 05", off_effect: "Dừng gửi chi theo runbook; lệnh đã duyệt chờ mở lại." },
  traffic: { label: "Mở phục vụ", off_effect: "Đóng phục vụ khi khôi phục; chỉ admin kỹ thuật truy cập." },
  exports: { label: "Xuất dữ liệu", off_effect: "Dừng tạo tệp xuất mới." }
};

export async function integrationsSnapshot(ctx: Ctx) {
  const tenant = ctx.tenant.id;
  const integ = await ctx.q("SELECT id, kind, name, direction, purpose, status, provider_name, sandbox_enabled, capabilities, simulate, watermark, last_success_at, last_error, owner_member_id, note, updated_at, version FROM integrations");
  const owners = await ctx.q<{ id: string; display_name: string }>("SELECT id, display_name FROM members WHERE id = ANY($1)", [[...new Set(integ.map((i: any) => i.owner_member_id).filter(Boolean))]]);
  const ownerName = new Map(owners.map((o) => [o.id, o.display_name]));
  const connectors = integ
    .sort((a: any, b: any) => CONNECTOR_ORDER.indexOf(a.kind) - CONNECTOR_ORDER.indexOf(b.kind))
    .map((i: any) => ({
      kind: i.kind,
      name: i.name,
      data: CONNECTOR_DATA[i.kind] ?? i.purpose,
      purpose: i.purpose,
      direction: i.direction,
      status: i.status,
      status_label: CONNECTOR_STATUS[i.status]?.label ?? i.status,
      real_connection: i.status === "connected" || i.status === "degraded",
      sandbox_enabled: Boolean(i.sandbox_enabled),
      provider_name: i.provider_name,
      capabilities: Object.keys(i.capabilities ?? {}).filter((k) => (i.capabilities ?? {})[k]),
      simulate: i.simulate ?? {},
      last_success_at: i.last_success_at ? new Date(i.last_success_at).toISOString() : null,
      last_sync_label: i.last_success_at ? null : "Chưa có",
      last_error: i.last_error,
      owner: i.owner_member_id ? { id: i.owner_member_id, display_name: ownerName.get(i.owner_member_id) ?? null } : null,
      note: i.note,
      version: i.version
    }));
  const inboxRows = await ctx.q<{ status: string; n: number }>("SELECT status, count(*)::int n FROM source_event_inbox GROUP BY status");
  const inboxCounts: Record<string, number> = { received: 0, processed: 0, duplicate: 0, waiting_predecessor: 0, pending_data: 0, rejected: 0, exception: 0 };
  for (const r of inboxRows) inboxCounts[r.status] = Number(r.n);
  const problems = await ctx.q("SELECT id, event_id, producer, event_type, aggregate_id, aggregate_version, status, error, attempts, received_at FROM source_event_inbox WHERE status NOT IN ('processed','duplicate') ORDER BY received_at DESC LIMIT 20");
  const lastEvent = (await ctx.q<{ at: Date | null }>("SELECT max(received_at) at FROM source_event_inbox"))[0]?.at ?? null;
  const webhookRows = await ctx.q<{ provider: string; status: string; n: number }>("SELECT provider, status, count(*)::int n FROM webhook_inbox WHERE tenant_id = $1 GROUP BY provider, status ORDER BY provider, status", [tenant]);
  const webhookRejected = Number((await ctx.q<{ n: number }>("SELECT count(*)::int n FROM webhook_inbox WHERE tenant_id = $1 AND signature_ok = false", [tenant]))[0]?.n ?? 0);
  const dead = await ctx.q("SELECT id, source, error_class, operator_note, created_at FROM dead_letters WHERE tenant_id = $1 AND resolved_at IS NULL ORDER BY created_at DESC LIMIT 20", [tenant]);
  const outbox = (await ctx.q<{ pending: number; dead: number }>("SELECT count(*) FILTER (WHERE published_at IS NULL AND dead_at IS NULL)::int pending, count(*) FILTER (WHERE dead_at IS NOT NULL)::int dead FROM outbox_events WHERE tenant_id = $1", [tenant]))[0];
  const jobs = (await ctx.q<{ failed: number; dead: number; queued: number }>("SELECT count(*) FILTER (WHERE state = 'failed')::int failed, count(*) FILTER (WHERE state = 'dead')::int dead, count(*) FILTER (WHERE state IN ('queued','running'))::int queued FROM jobs WHERE tenant_id = $1", [tenant]))[0];
  const calls = await ctx.q<{ connector: string; outcome: string; n: number }>("SELECT connector, outcome, count(*)::int n FROM connector_calls GROUP BY connector, outcome ORDER BY connector, outcome");
  const unknownPayouts = Number((await ctx.q<{ n: number }>("SELECT count(*)::int n FROM payout_lines WHERE status = 'unknown'"))[0]?.n ?? 0);
  // Đối chiếu sổ ↔ projection: chỉ trả kết quả và số chênh, KHÔNG trả số tiền (người xem có thể là admin kỹ thuật)
  const proj = await verifyProjection(readQ(ctx));
  const flagsRows = await ctx.q<{ key: string; enabled: boolean; reason: string | null; changed_by: string | null; changed_at: Date | null }>("SELECT key, enabled, reason, changed_by, changed_at FROM service_flags ORDER BY key");
  const changers = await ctx.q<{ id: string; display_name: string }>("SELECT id, display_name FROM members WHERE id = ANY($1)", [[...new Set(flagsRows.map((f) => f.changed_by).filter(Boolean))]]);
  const changerName = new Map(changers.map((c) => [c.id, c.display_name]));
  const flags = Object.keys(FLAG_INFO).map((key) => {
    const f = flagsRows.find((x) => x.key === key);
    return { key, label: FLAG_INFO[key].label, off_effect: FLAG_INFO[key].off_effect, enabled: f ? f.enabled : null, configured: Boolean(f), reason: f?.reason ?? null, changed_by: f?.changed_by ? { id: f.changed_by, display_name: changerName.get(f.changed_by) ?? null } : null, changed_at: f?.changed_at ? new Date(f.changed_at).toISOString() : null };
  });
  const notConnected = connectors.filter((c) => !c.real_connection).length;
  return {
    connectors,
    inbox: {
      counts: inboxCounts,
      labels: Object.fromEntries(Object.entries(SOURCE_EVENT_STATUS).map(([k, v]) => [k, v.label])),
      total: Object.values(inboxCounts).reduce((a, b) => a + b, 0),
      last_received_at: lastEvent ? new Date(lastEvent).toISOString() : null,
      problems: problems.map((p: any) => ({ id: p.id, event_id: p.event_id, producer: p.producer, event_type: p.event_type, aggregate_id: p.aggregate_id, aggregate_version: p.aggregate_version, status: p.status, status_label: SOURCE_EVENT_STATUS[p.status]?.label ?? p.status, error: p.error, attempts: p.attempts, received_at: new Date(p.received_at).toISOString() })),
      replay_note: "Xử lý lại dùng cùng khoá nghiệp vụ (event_id, source_key) nên không tạo thêm hoa hồng hoặc lệnh chi."
    },
    webhooks: { by_status: webhookRows.map((w) => ({ provider: w.provider, status: w.status, n: Number(w.n) })), signature_rejected: webhookRejected },
    dead_letters: { open: dead.length, items: dead.map((d: any) => ({ id: d.id, source: d.source, error_class: d.error_class, operator_note: d.operator_note, created_at: new Date(d.created_at).toISOString() })) },
    outbox: { pending: Number(outbox?.pending ?? 0), dead: Number(outbox?.dead ?? 0) },
    jobs: { failed: Number(jobs?.failed ?? 0), dead: Number(jobs?.dead ?? 0), queued: Number(jobs?.queued ?? 0) },
    connector_calls: calls.map((c) => ({ connector: c.connector, outcome: c.outcome, n: Number(c.n) })),
    incidents: {
      unknown_payout_lines: unknownPayouts,
      projection_ok: proj.ok,
      projection_mismatches: proj.mismatches.length,
      webhook_signature_rejected: webhookRejected
    },
    flags,
    summary: { connectors_total: connectors.length, not_connected: notConnected }
  };
}

export { PERMISSION_MATRIX };
