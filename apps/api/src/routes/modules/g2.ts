/**
 * Nhóm G2 · Hợp đồng và ký (M08-M11, M13-M15; snapshot duyệt cho M36).
 * - g2-contracts.ts: danh sách, chi tiết, soạn từ đơn, lưu nháp/phiên bản mới, kiểm tra, gửi duyệt, so sánh, hiệu lực, phụ lục, nghĩa vụ
 * - g2-templates.ts: thư viện mẫu, phiên bản mẫu, gửi duyệt mẫu
 * - g2-signing.ts: thiết lập/ theo dõi ký, xác minh người ký, envelope (tạo, tra soát, gửi lại cùng mã, thu hồi, mô phỏng),
 *   processor webhook "esign_sandbox"
 * - g2-handlers.ts: handler duyệt "contract_version", "template_version"; quyền + kết xuất tài liệu hợp đồng/bản ký
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import "./g2-handlers";
import { registerContractRoutes } from "./g2-contracts";
import { registerSigningRoutes } from "./g2-signing";
import { registerTemplateRoutes } from "./g2-templates";

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  await registerContractRoutes(app);
  await registerTemplateRoutes(app);
  await registerSigningRoutes(app);
}
