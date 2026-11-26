/**
 * Route của nhóm G3 (xem docs/DEV_GUIDE.md): M12 Pipeline, M13/M36 Chi tiết cơ hội, M14 Cấu hình pipeline, M22 Chốt thắng/mất.
 * Chỉ nhóm G3 sửa file này và các file routes/modules/g3-*.ts.
 *
 * Endpoint:
 *  GET    /api/v1/opportunities                 board/danh sách theo pipeline (view=board|list, pipeline_id, owner, stage, status, q, period)
 *  GET    /api/v1/opportunities/options         lựa chọn cho form tạo cơ hội
 *  POST   /api/v1/opportunities                 tạo cơ hội (createOpportunity)
 *  GET    /api/v1/opportunities/:id             chi tiết (M13/M36)
 *  PATCH  /api/v1/opportunities/:id             sửa có expected_version (không stage/status/agreed_amount/tiền thu)
 *  POST   /api/v1/opportunities/:id/transition  chuyển giai đoạn (máy chủ kiểm tiêu chí)
 *  GET    /api/v1/opportunities/:id/close-context  dữ liệu màn chốt (M22)
 *  POST   /api/v1/opportunities/:id/close       chốt thắng/mất
 *  POST   /api/v1/opportunities/:id/reopen      mở lại (opportunity.reopen + lý do)
 *  POST   /api/v1/opportunities/:id/won-evidence  gửi bằng chứng thắng để duyệt (approval "won_evidence")
 *  GET    /api/v1/pipelines, GET|PUT /api/v1/pipelines/:id/config   cấu hình pipeline có phiên bản (M14)
 *  GET|POST /api/v1/loss-reasons, PATCH|DELETE /api/v1/loss-reasons/:id   lý do mất
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerOpportunityRoutes } from "./g3-opportunities";
import { registerCloseRoutes, registerWonEvidenceHandler } from "./g3-close";
import { registerConfigRoutes } from "./g3-config";

// Handler phê duyệt bằng chứng thắng: đăng ký khi nạp module (route quyết định chung của G5 tra theo object_type)
registerWonEvidenceHandler();

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  await registerOpportunityRoutes(app);
  await registerCloseRoutes(app);
  await registerConfigRoutes(app);
}
