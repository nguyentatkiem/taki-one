import type { Capability } from '@tva/contracts';

/**
 * Workflow là đồ thị bước có phiên bản (đặc tả mục 18): dependencies, capability, timeout,
 * retry policy và output schema. Mỗi run lưu graph snapshot; không sửa đồ thị giữa lần chạy.
 */
export type StepDef = {
  key: string;
  label: string;
  action: string;                 // khoá executor, ví dụ "script.write"
  capability?: Capability | null; // capability adapter cần có
  depends_on: string[];
  timeout_s: number;
  retry: { max: number };         // số lần thử lại cho lỗi tạm thời (mặc định 2)
  paid: boolean;                  // bước trả phí: phải reserve ngân sách trước khi gọi provider
  foreach?: 'scenes';             // nhân bản theo số cảnh, khoá thành "<key>:<n>"
  gate?: 'review';                // dừng tại cổng duyệt
  output_schema?: Record<string, unknown>;
};

export type WorkflowGraph = {
  key: string;
  version: number;
  label: string;
  steps: StepDef[];
};

export type RunConfigSnapshot = {
  agent?: Record<string, unknown> | null;
  agent_config_version_id?: string | null;
  skills?: { id: string; skill_id: string; name: string; version_number: number; hash: string | null }[];
  style?: { style_version_id: string | null; resolved: Record<string, unknown>; sources?: Record<string, string> } | null;
  brief?: Record<string, unknown> | null;
  video_id?: string | null;
  scene_order?: number | null;   // run tạo lại một cảnh
  extra?: Record<string, unknown>;
};
