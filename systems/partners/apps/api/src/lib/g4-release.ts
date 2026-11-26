/**
 * G4 · Release các dòng đến hạn (AC27) — hàm thay thế an toàn cho ledger.releaseDue.
 *
 * Lý do: releaseDue của lõi dùng khoá `release:<line>:<order_lines.version>:<holding>`. Sự kiện thu/hoàn KHÔNG tăng order_lines.version,
 * nên khi một dòng đã release, bị đảo hết rồi thu lại đúng số cũ, lần release sau trùng khoá → postEntry trả bút toán cũ (duplicate),
 * tiền kẹt ở Đang giữ nhưng vẫn báo "đã release". Hàm này dùng line_balances.version (tăng theo MỖI bút toán của dòng) để khoá
 * nghiệp vụ duy nhất theo trạng thái sổ của dòng, vẫn idempotent khi chạy lặp mà sổ không đổi. Điều kiện maturity giữ nguyên lõi
 * (blockingReason, maturityOf, khiếu nại có giữ tiền). Đề xuất ghép: sửa khoá trong ledger.releaseDue (docs/notes/g4.md).
 */
import type { Queryable } from "@taki/db";
import { blockingReason, maturityOf, postEntry } from "./ledger";

export interface ReleaseOutcome {
  released: { line_id: string; amount: string; code: string; duplicate: boolean }[];
  kept: { line_id: string; reason: string }[];
}

export async function releaseLines(q: Queryable, tenantId: string, at: string, actorId: string, onlyLineIds?: string[]): Promise<ReleaseOutcome> {
  const rows = (await q.query<{ order_line_id: string; partner_id: string; holding: string; lb_version: number }>("SELECT order_line_id, partner_id, holding_minor::text holding, version AS lb_version FROM line_balances WHERE holding_minor > 0" + (onlyLineIds ? " AND order_line_id = ANY($1)" : "") + " ORDER BY order_line_id, partner_id", onlyLineIds ? [onlyLineIds] : [])).rows;
  const out: ReleaseOutcome = { released: [], kept: [] };
  for (const r of rows) {
    const line = (await q.query("SELECT * FROM order_lines WHERE id = $1", [r.order_line_id])).rows[0];
    if (!line) continue;
    if (line.partner_id !== r.partner_id) {
      out.kept.push({ line_id: r.order_line_id, reason: "Người hưởng hiện tại của dòng đã đổi: số đang giữ của bên cũ chờ xử lý điều chỉnh" });
      continue;
    }
    const block = await blockingReason(q, line);
    if (block && block.code !== "cancelled") {
      out.kept.push({ line_id: r.order_line_id, reason: block.label });
      continue;
    }
    const dispute = (await q.query("SELECT 1 FROM disputes WHERE order_line_id = $1 AND state IN ('open','investigating') AND hold_minor IS NOT NULL LIMIT 1", [r.order_line_id])).rows[0];
    if (dispute) {
      out.kept.push({ line_id: r.order_line_id, reason: "Đang có khiếu nại giữ tiền trên dòng" });
      continue;
    }
    const m = maturityOf(line, at);
    if (!m.matured) {
      out.kept.push({ line_id: r.order_line_id, reason: m.reason });
      continue;
    }
    const e = await postEntry(q, tenantId, { partner_id: r.partner_id, order_line_id: r.order_line_id, policy_version_id: line.policy_version_id, type: "Release", amount: BigInt(r.holding), from_bucket: "Holding", to_bucket: "Available", source_key: `release:${r.order_line_id}:lb${r.lb_version}:${r.holding}`, reason: m.reason, actor_id: actorId, occurred_at: at });
    out.released.push({ line_id: r.order_line_id, amount: r.holding, code: e.code, duplicate: e.duplicate });
  }
  return out;
}
