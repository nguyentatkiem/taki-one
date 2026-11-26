/**
 * @taki/ai: trợ lý AI chế độ demo (không gọi LLM thật), tool gateway allowlist, validator nguồn,
 * và creative agent tạo brief từ tri thức đã xác minh. Tầng ứng dụng cung cấp handler đọc dữ liệu
 * (đã ràng buộc tenant, phạm vi, quyền) nên package này không phụ thuộc cơ sở dữ liệu.
 */
export * from "./types";
export * from "./text";
export * from "./tools";
export * from "./validator";
export * from "./metrics";
export * from "./demo-provider";
export * from "./orchestrator";
export * from "./brief";
