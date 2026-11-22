import type { Adapter } from '@tva/adapters';
import type { Capability } from '@tva/contracts';
import type { Db } from '@tva/domain';
import type { RunConfigSnapshot, StepDef } from './types';

/**
 * Executor cho từng action của bước. Engine lo trạng thái, chi phí, retry, huỷ;
 * executor chỉ làm việc nghiệp vụ và trả output (phải idempotent theo run_id + step_key + attempt).
 */
export type ExecutorContext = {
  db: Db;
  workspace_id: string;
  run: { id: string; kind: string; task_id: string | null; agent_id: string | null; video_id: string | null; config_snapshot: RunConfigSnapshot; created_by: string | null };
  step: StepDef;
  step_key: string;        // khoá đã nhân bản, ví dụ "scene:3"
  scene_order: number | null;
  attempt: number;
  step_run_id: string;
  /** output các bước đã xong của run này (theo step_key) */
  outputs: Record<string, any>;
  /** adapter đã resolve cho capability của bước (nếu có) */
  adapter: Adapter | null;
  connection: { id: string; provider: string; is_mock: boolean } | null;
  idempotency_key: string;
  signal: AbortSignal;
  log: (msg: string, data?: unknown) => void;
};

export type ExecutorResult = {
  output: any;
  provider_request_id?: string | null;
  /** chi phí thật provider trả; null = không có, ghi theo ước tính có nhãn */
  actual_cost_minor?: number | null;
  currency?: string;
  /** bước dừng tại cổng duyệt: run kết thúc thành công nhưng video chờ người duyệt */
  gate_reached?: boolean;
  /** số cảnh do bước kịch bản sinh ra, dùng nhân bản bước foreach */
  scene_count?: number;
};

export type Executor = {
  /**
   * Cho phép chạy khi chưa có kết nối cho capability của bước (ví dụ kịch bản do người viết sẵn).
   * Trả true thì engine chạy executor với adapter = null và không reserve chi phí.
   */
  canRunWithoutCapability?: (ctx: Omit<ExecutorContext, 'adapter' | 'connection'>) => Promise<boolean> | boolean;
  /** ước tính đầu vào gửi adapter để tính chi phí trước (không gọi provider) */
  estimateInput?: (ctx: ExecutorContext) => Promise<any> | any;
  run: (ctx: ExecutorContext) => Promise<ExecutorResult>;
};

const executors = new Map<string, Executor>();

export function registerExecutor(action: string, ex: Executor) {
  executors.set(action, ex);
}

export function getExecutor(action: string): Executor | undefined {
  return executors.get(action);
}

export function listExecutors(): string[] {
  return [...executors.keys()];
}

export type CapabilityResolver = (cap: Capability) => Promise<{ adapter: Adapter; connection: any }>;
