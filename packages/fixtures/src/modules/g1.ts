/**
 * Dữ liệu bổ sung của nhóm G1 (bảng mới thêm vào extraOrder theo thứ tự cha trước con). Không sửa số liệu DEMO-A.
 *
 * OPP-203 "mở lại rồi chốt lại" (lần thắng w2): cơ hội An Phát đã có DH-203 từ lần thắng w1; CRM gửi lần thắng mới với
 * báo giá Q-203 v2 (bổ sung 1 buổi workshop). Dùng để minh hoạ quy tắc đặc tả mục 3: không tự sinh đơn trùng, người dùng
 * chọn điều chỉnh đơn hiện có hay tạo giao dịch mới (có lý do). Chỉ là bản ghi CRM mô phỏng, không phải đơn: không cộng vào DEMO-A.
 */
import { contentHash } from "@taki/domain/server";
import { CUS, LE, M, PRD, T } from "../ids";
import { vn } from "../util";
import type { FixtureModule } from "./index";

export const OPP_203_W2 = "crm_opp_203_w2";

export const module: FixtureModule = {
  name: "g1",
  extraOrder: [],
  tables: (existing) => {
    const workshop = (existing.products ?? []).find((p) => p.id === PRD.workshop);
    const snap = {
      currency: "VND",
      legal_entity_id: LE.taki,
      order_discount: "0",
      valid_until: "2026-12-10",
      lines: [
        {
          seq: 1,
          product_id: PRD.workshop,
          product_version: 1,
          sku: String(workshop?.sku ?? "WORKSHOP-DEMO"),
          name: "Workshop AI nội bộ (buổi bổ sung)",
          quantity: "1",
          unit: String(workshop?.unit ?? "buổi"),
          unit_price: "18181818",
          line_discount: "0",
          tax_state: "configured",
          tax_rate: "0.1",
          entitlement: { scope: "1 buổi workshop bổ sung tại doanh nghiệp", participants: 30 }
        }
      ]
    };
    return {
      crm_opportunities: [
        {
          id: OPP_203_W2, tenant_id: T, source_system: "crm", opportunity_id: "OPP-203", customer_id: CUS.anphat, owner_member_id: M("tuan"),
          title: "Workshop AI nội bộ - An Phát (mở lại, bổ sung buổi)", stage: "won", won_at: vn("2026-11-22", "15:30"), won_occurrence_id: "w2", legal_entity_id: LE.taki,
          quote_code: "Q-203", quote_version: 2, quote_status: "accepted", quote_valid_until: "2026-12-10", quote_snapshot: snap, quote_hash: contentHash(snap), crm_version: 6, received_at: vn("2026-11-22", "15:31")
        }
      ]
    };
  }
};
