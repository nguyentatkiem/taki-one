/**
 * Dữ liệu bổ sung của nhóm G2 (không sửa số liệu DEMO-A).
 * Phía "nhà cung cấp ký" mô phỏng (sandbox_external) cho các yêu cầu ký có sẵn trong DEMO-A, để nút "Kiểm tra trạng thái"
 * (tra cứu theo request key) ở M14 phản ánh đúng diễn tiến: HD-201 v3, PL-201-01, HD-203 v1 đã ký đủ; HD-202 v2 bên bán đã ký,
 * bên mua chờ ký (hạn 25/11). Không phải hệ thống ký thật; không có giá trị pháp lý.
 */
import { ENV, T } from "../ids";
import { vn, type Row } from "../util";
import type { FixtureModule } from "./index";

export const module: FixtureModule = {
  name: "g2",
  extraOrder: [],
  tables: (existing) => {
    const envs = (existing.signature_envelopes ?? []).filter((e) => (Object.values(ENV) as string[]).includes(String(e.id)));
    const signers = existing.envelope_signers ?? [];
    const sandbox_external: Row[] = envs.map((e) => {
      const ss = signers.filter((s) => s.envelope_id === e.id).map((s) => ({ seq: s.seq, status: s.status === "signed" ? "signed" : "sent", signed_at: s.signed_at ?? null }));
      return {
        id: `sbx_${e.id}`,
        tenant_id: T,
        connector: "esign",
        operation: "create_envelope",
        request_key: e.provider_request_key,
        external_id: e.external_id,
        state: e.status,
        payload: { signers: ss, request: { document_hash: e.document_hash, content_hash: e.content_hash, method: e.method } },
        created_at: e.sent_at ?? vn("2026-11-11"),
        updated_at: e.completed_at ?? vn("2026-11-22", "10:14")
      };
    });
    return { sandbox_external };
  }
};
