/**
 * QUYỀN BẢN GHI (nguồn duy nhất). Đặc tả mục 2, 21; master prompt mục 6.
 * Mọi danh sách, đếm, tổng tiền, tìm kiếm, export, job, link tải và AI phải lọc qua các hàm ở đây.
 * Ngoài phạm vi → 404 NOT_FOUND (không lộ bản ghi tồn tại).
 *
 * Phạm vi đơn hàng theo vai trò (scopeForRoles):
 *   none          → không thấy giao dịch (quản trị kỹ thuật)
 *   own           → đơn mình phụ trách hoặc tạo (Sales)
 *   handoff       → đơn đã xác nhận/đóng (Vận hành/CSKH: phạm vi bàn giao)
 *   team          → đơn của đội mình phụ trách + của mình (Trưởng nhóm Sales)
 *   legal_entity  → mọi đơn trong pháp nhân được giao (Tài chính, Pháp chế, Giám đốc, Kế toán)
 * Luôn giao với pháp nhân được giao (members.legal_entity_ids) và tenant (RLS).
 */
import { DomainError } from "@taki/contracts";
import type { Ctx } from "../context";

export interface OrderRowLite {
  id: string;
  code: string;
  legal_entity_id: string;
  owner_member_id: string | null;
  team_id: string | null;
  status: string;
  version: number;
  customer_id: string;
  currency: string;
  dataset: string;
  created_by: string | null;
}

/** Điều kiện SQL lọc đơn theo quyền. `params` được nối thêm; trả chuỗi điều kiện dùng alias. */
export function orderVisibilitySql(ctx: Ctx, alias: string, params: unknown[]): string {
  if (ctx.scope === "none" || !ctx.has("order.read")) return "false";
  params.push(ctx.legalEntityIds);
  const le = `${alias}.legal_entity_id = ANY($${params.length})`;
  switch (ctx.scope) {
    case "legal_entity":
      return le;
    case "team": {
      params.push(ctx.teamIds);
      const t = params.length;
      params.push(ctx.member.id);
      const m = params.length;
      return `(${le} AND (${alias}.team_id = ANY($${t}) OR ${alias}.owner_member_id = $${m} OR ${alias}.created_by = $${m}))`;
    }
    case "handoff":
      return `(${le} AND ${alias}.status IN ('confirmed','closed'))`;
    case "own": {
      params.push(ctx.member.id);
      const m = params.length;
      return `(${le} AND (${alias}.owner_member_id = $${m} OR ${alias}.created_by = $${m}))`;
    }
    default:
      return "false";
  }
}

/** Danh sách id đơn đọc được (dùng khi cần IN (...) cho bảng con). Gọi NGOÀI ctx.tx. */
export async function visibleOrderIds(ctx: Ctx): Promise<string[]> {
  const params: unknown[] = [];
  const cond = orderVisibilitySql(ctx, "o", params);
  return (await ctx.q<{ id: string }>(`SELECT o.id FROM orders o WHERE ${cond}`, params)).map((r) => r.id);
}

const ORDER_COLS = "id, code, legal_entity_id, owner_member_id, team_id, status, version, customer_id, currency, dataset, created_by";

/** Tải đơn và kiểm tra quyền. mode "edit": Sales chỉ sửa đơn của mình/đội; vai trò khác cần quyền hành động tương ứng ở route. */
export async function requireOrder(ctx: Ctx, id: string, mode: "read" | "edit" = "read"): Promise<OrderRowLite> {
  const params: unknown[] = [id];
  const cond = orderVisibilitySql(ctx, "o", params);
  const row = (await ctx.q<OrderRowLite>(`SELECT ${ORDER_COLS.split(", ").map((c) => `o.${c}`).join(", ")} FROM orders o WHERE (o.id = $1 OR o.code = $1) AND ${cond}`, params))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  if (mode === "edit" && ctx.scope === "handoff") throw new DomainError("SCOPE_DENIED", "Phạm vi bàn giao chỉ xem đơn, không sửa");
  return row;
}

/** Có thể đọc đơn không (không ném lỗi). */
export async function canReadOrder(ctx: Ctx, id: string): Promise<boolean> {
  try {
    await requireOrder(ctx, id);
    return true;
  } catch {
    return false;
  }
}

/**
 * Khoản thu / giao dịch nguồn / ngoại lệ không gắn đơn: chỉ vai trò có phạm vi pháp nhân và quyền receipt.read thấy toàn bộ;
 * Sales chỉ thấy khoản đã phân bổ (hoặc gợi ý) vào đơn mình đọc được.
 */
export function receiptVisibilitySql(ctx: Ctx, alias: string, params: unknown[]): string {
  if (!ctx.has("receipt.read")) return "false";
  params.push(ctx.legalEntityIds);
  const le = `${alias}.legal_entity_id = ANY($${params.length})`;
  if (ctx.scope === "legal_entity") return le;
  const sub: unknown[] = params;
  const ordCond = orderVisibilitySql(ctx, "vo", sub);
  return `(${le} AND (EXISTS (SELECT 1 FROM allocations va JOIN orders vo ON vo.id = va.order_id WHERE va.receipt_id = ${alias}.id AND ${ordCond}) OR EXISTS (SELECT 1 FROM orders vo WHERE vo.id = ${alias}.order_hint_id AND ${ordCond})))`;
}

export async function requireReceipt(ctx: Ctx, id: string): Promise<Record<string, any>> {
  const params: unknown[] = [id];
  const cond = receiptVisibilitySql(ctx, "r", params);
  const row = (await ctx.q(`SELECT r.* FROM receipts r WHERE (r.id = $1 OR r.code = $1) AND ${cond}`, params))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  return row;
}

/** Bản ghi chỉ dành cho vai trò phạm vi pháp nhân (ngoại lệ đối soát, sao kê, payout, tài khoản nhận). */
export function financeScopeSql(ctx: Ctx, alias: string, params: unknown[]): string {
  if (ctx.scope !== "legal_entity") return "false";
  params.push(ctx.legalEntityIds);
  return `${alias}.legal_entity_id = ANY($${params.length})`;
}

/** Hợp đồng đọc được khi đọc được ít nhất một đơn liên kết (hoặc phạm vi pháp nhân với quyền contract.read). */
export function contractVisibilitySql(ctx: Ctx, alias: string, params: unknown[]): string {
  if (!ctx.has("contract.read")) return "false";
  params.push(ctx.legalEntityIds);
  const le = `${alias}.legal_entity_id = ANY($${params.length})`;
  if (ctx.scope === "legal_entity") return le;
  const ordCond = orderVisibilitySql(ctx, "co_o", params);
  return `(${le} AND EXISTS (SELECT 1 FROM contract_orders co JOIN orders co_o ON co_o.id = co.order_id WHERE co.contract_id IN (${alias}.id, ${alias}.parent_contract_id) AND ${ordCond}))`;
}

export async function requireContract(ctx: Ctx, id: string): Promise<Record<string, any>> {
  const params: unknown[] = [id];
  const cond = contractVisibilitySql(ctx, "c", params);
  const row = (await ctx.q(`SELECT c.* FROM contracts c WHERE (c.id = $1 OR c.code = $1) AND ${cond}`, params))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  return row;
}

/** Che thông tin thanh toán khi thiếu quyền xem đầy đủ (CSKH/Sales không mặc định xem tài khoản ngân hàng đầy đủ). */
export function maskAccount<T extends Record<string, any>>(ctx: Ctx, row: T): T {
  if (ctx.has("bank_account.read_full")) return row;
  const out: Record<string, any> = { ...row };
  for (const k of ["account_no_masked", "beneficiary_masked", "secret_ref"]) if (k in out && out[k]) out[k] = k === "secret_ref" ? null : String(out[k]).replace(/•+\s*\d+/g, "•••• (ẩn theo quyền)");
  return out as T;
}
