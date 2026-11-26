export * from "./common";
export * from "./gateway";
export * from "./sync";
export * from "./outbox";
export * from "./scheduler";

import type { RuntimeDeps } from "./common";
import { runActionsOnce } from "./gateway";
import { runSyncOnce } from "./sync";
import { publishOutboxOnce } from "./outbox";
import { scheduleDueSyncs } from "./scheduler";

/**
 * Vòng worker. Bản demo PGlite chạy nhúng trong tiến trình API; production chạy bằng apps/worker-*.
 * Mỗi vòng xử lý idempotent, lỗi một job không dừng vòng.
 */
export function startWorkerLoop(deps: RuntimeDeps, queues: ("actions" | "sync" | "outbox" | "scheduler")[], intervalMs = 1000): () => void {
  let stopped = false;
  let running = false;
  let lastSchedule = 0;
  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
      if (queues.includes("actions")) await runActionsOnce(deps);
      if (queues.includes("sync")) await runSyncOnce(deps);
      if (queues.includes("outbox")) await publishOutboxOnce(deps);
      if (queues.includes("scheduler") && Date.now() - lastSchedule > 30_000) {
        lastSchedule = Date.now();
        await scheduleDueSyncs(deps);
      }
    } catch (e) {
      deps.log?.("worker tick lỗi", { error: (e as Error).message });
    } finally {
      running = false;
    }
  };
  const t = setInterval(tick, intervalMs);
  void tick();
  return () => {
    stopped = true;
    clearInterval(t);
  };
}

/** Chạy hết hàng đợi hiện có (dùng trong test). */
export async function drainQueues(deps: RuntimeDeps, rounds = 10): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    const n = (await runActionsOnce(deps)) + (await runSyncOnce(deps)) + (await publishOutboxOnce(deps));
    if (n === 0) return;
  }
}
