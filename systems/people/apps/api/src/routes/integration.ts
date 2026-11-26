/**
 * Ghép nối giữa các nhóm qua outbox (consumer idempotent theo inbox_receipts):
 * - PayslipOpened (cổng nhân viên G2) → phiếu lương chuyển "đã xem" (G5). Đã xem ≠ đồng ý ≠ đã nhận tiền (T083).
 * - BeneficiaryVersionChanged (G2 áp dụng đổi tài khoản nhận) → approval bảng lương chưa khoá có người này mất hiệu lực,
 *   kỳ đang chờ duyệt quay về "đã tính" để kiểm tra lại (P06, T067). Không đụng kỳ đã khoá (lô chi xử lý ở khâu xuất/chi lại).
 */
import type { FastifyInstance } from "fastify";
import { newId } from "@taki/domain";
import { registerConsumer, writeAudit } from "@taki/runtime";
import type { ServerDeps } from "../server";

registerConsumer({
  name: "payslip-opened",
  types: ["PayslipOpened"],
  async handle(q, e, now) {
    const id = String(e.payload.payslip_id ?? e.aggregate_id);
    const r = await q.query<{ id: string }>("UPDATE payslips SET status = 'viewed', first_viewed_at = COALESCE(first_viewed_at, $2) WHERE id = $1 AND status = 'published' RETURNING id", [id, now]);
    if (r.rows.length) await writeAudit(q, { tenant_id: e.tenant_id, legal_entity_id: e.legal_entity_id, actor_id: "system", actor_type: "system", action: "payslip.viewed", object_type: "payslip", object_id: id, summary: "Nhân viên đã mở phiếu lương (không phải xác nhận đồng ý)", trace_id: e.correlation_id, at: now });
  }
});

registerConsumer({
  name: "beneficiary-changed-invalidate-payroll",
  types: ["BeneficiaryVersionChanged"],
  async handle(q, e, now) {
    const employmentId = String(e.payload.employment_id ?? "");
    if (!employmentId) return;
    const runs = await q.query<{ id: string; status: string }>(
      "SELECT id, status FROM payroll_runs WHERE status IN ('calculated','checked','approved') AND superseded_by IS NULL AND population ? $1",
      [employmentId]
    );
    for (const run of runs.rows) {
      const inv = await q.query<{ id: string }>("UPDATE approval_requests SET state = 'invalidated', summary = COALESCE(summary,'') || ' [Mất hiệu lực: tài khoản nhận lương thay đổi]', updated_at = $2, version = version + 1 WHERE subject_type = 'payroll_run' AND subject_id = $1 AND state IN ('pending','approved') RETURNING id", [run.id, now]);
      if (run.status !== "calculated") await q.query("UPDATE payroll_runs SET status = 'calculated', checker_id = NULL, approver_id = NULL, checked_at = NULL, approved_at = NULL, updated_at = $2 WHERE id = $1", [run.id, now]);
      if (inv.rows.length || run.status !== "calculated") {
        await writeAudit(q, { tenant_id: e.tenant_id, legal_entity_id: e.legal_entity_id, actor_id: "system", actor_type: "system", action: "payroll.approval_invalidated", object_type: "payroll_run", object_id: run.id, summary: `Tài khoản nhận lương của ${employmentId} thay đổi; ${inv.rows.length} phê duyệt mất hiệu lực, cần kiểm tra và duyệt lại`, trace_id: e.correlation_id, at: now });
        await q.query("INSERT INTO outbox_events (id, tenant_id, legal_entity_id, aggregate_type, aggregate_id, aggregate_version, type, schema_version, correlation_id, causation_id, payload, occurred_at) VALUES ($1,$2,$3,'payroll_run',$4,1,'PayrollApprovalInvalidated',1,$5,$6,$7,$8)", [newId("evt"), e.tenant_id, e.legal_entity_id, run.id, e.correlation_id, e.id, JSON.stringify({ reason: "beneficiary_changed", employment_id: employmentId, approval_ids: inv.rows.map((x) => x.id) }), now]);
      }
    }
  }
});

export async function register(_app: FastifyInstance, _deps: ServerDeps) {}
