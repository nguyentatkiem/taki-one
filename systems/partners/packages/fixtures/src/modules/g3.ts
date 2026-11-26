/**
 * Fixtures bổ sung của nhóm G3 (chỉ nhóm G3 sửa file này). Bảng mới phải khai báo trong extraOrder.
 * G3 không thêm bảng; chỉ điền các cột của migration 053 cho lead DEMO-A:
 *  - contact_hash = hash liên hệ của khách CRM tương ứng (máy chủ dùng tra trùng, không trả ra cổng);
 *  - created_via/created_by: lead do chính đối tác gửi qua cổng (dùng kiểm tra người xét độc lập ở LD-010).
 */
import type { Row } from "../util";

export const g3 = {
  key: "g3",
  extraOrder: [] as string[],
  tables(_core: Record<string, Row[]>): Record<string, Row[]> {
    return {};
  },
  finalize(all: Record<string, Row[]>): void {
    const crm = new Map((all.crm_customers ?? []).map((c) => [`${String(c.tenant_id)}:${String(c.customer_ref)}`, c]));
    const portalMember = new Map((all.members ?? []).filter((m) => m.kind === "partner" && m.partner_id).map((m) => [String(m.partner_id), String(m.id)]));
    for (const r of all.referrals ?? []) {
      const c = crm.get(`${String(r.tenant_id)}:${String(r.customer_ref)}`);
      if (r.contact_hash === undefined) r.contact_hash = (c?.phone_hash as string | null | undefined) ?? null;
      if (r.created_via === undefined) r.created_via = "portal";
      if (r.created_by === undefined) r.created_by = portalMember.get(String(r.partner_id)) ?? null;
      if (r.injection_flags === undefined) r.injection_flags = [];
    }
  }
};
