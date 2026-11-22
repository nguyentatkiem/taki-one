/**
 * Vòng lặp worker. Demo (PGlite) chạy nhúng trong tiến trình API; Postgres thật chạy apps/worker-*.
 * drainQueues dùng cho test: chạy tới khi không còn job sẵn sàng.
 */
import { claimJobs, finishJob, type ClaimedJob, type JobOutcome, type Queue, type RuntimeDeps } from "./common";
import { handleAgentJob } from "./agents";
import { handleCrawlJob } from "./crawl";
import { dispatchOutbox } from "./outbox";
import { handlePublishJob, recoverStuckCommands } from "./publish";
import { handleSyncJob } from "./sync";

const HANDLERS: Partial<Record<Queue, (deps: RuntimeDeps, job: ClaimedJob) => Promise<JobOutcome>>> = {
  publish: handlePublishJob,
  sync: handleSyncJob,
  crawl: handleCrawlJob,
  agent: handleAgentJob
};

export async function runQueueOnce(deps: RuntimeDeps, queue: Queue, limit = 10): Promise<number> {
  const handler = HANDLERS[queue];
  if (!handler) return 0;
  const jobs = await claimJobs(deps, queue, limit);
  for (const job of jobs) {
    let outcome: JobOutcome;
    try {
      outcome = await handler(deps, job);
    } catch (e) {
      const msg = (e as Error)?.message ?? String(e);
      deps.log?.(`Job ${job.kind} lỗi`, { job_id: job.id, error: msg });
      outcome = job.attempts >= job.max_attempts ? { state: "dead", error: msg } : { state: "retry", run_after: new Date(deps.clock.now().getTime() + 30_000 * job.attempts).toISOString(), error: msg, retry_class: "exception" };
      if (outcome.state === "dead") await deps.db.system.query("INSERT INTO dead_letters (id, tenant_id, source, error_class, redacted_payload, created_at) VALUES ($1,$2,$3,'exception',$4,$5)", [`dl_${job.id}`, job.tenant_id, `${job.queue}:${job.kind}`, JSON.stringify({ job_id: job.id, error: msg.slice(0, 500) }), deps.clock.nowIso()]);
    }
    await finishJob(deps, job, outcome);
  }
  return jobs.length;
}

export async function tickScheduler(deps: RuntimeDeps): Promise<void> {
  const now = deps.clock.nowIso();
  await recoverStuckCommands(deps);
  const tenants = (await deps.db.system.query<{ id: string }>("SELECT id FROM tenants WHERE status = 'active'")).rows;
  for (const t of tenants) {
    await deps.db.tenantTx(t.id, async (q) => {
      await q.query("UPDATE changeset_approvals SET state = 'expired' WHERE state = 'approved' AND expires_at < $1", [now]);
    });
  }
}

export async function drainQueues(deps: RuntimeDeps, queues: Queue[] = ["publish", "sync", "crawl", "agent"], maxRounds = 30): Promise<void> {
  for (let i = 0; i < maxRounds; i++) {
    let n = 0;
    for (const q of queues) n += await runQueueOnce(deps, q);
    n += await dispatchOutbox(deps);
    if (!n) break;
  }
}

export function startWorkerLoop(deps: RuntimeDeps, queues: (Queue | "scheduler")[], intervalMs = 2000): () => void {
  let stopped = false;
  let busy = false;
  const tick = async () => {
    if (stopped || busy) return;
    busy = true;
    try {
      for (const q of queues) {
        if (q === "scheduler") await tickScheduler(deps);
        else if (q === "outbox") await dispatchOutbox(deps);
        else await runQueueOnce(deps, q);
      }
    } catch (e) {
      deps.log?.("Vòng worker lỗi", { error: (e as Error).message });
    } finally {
      busy = false;
    }
  };
  const t = setInterval(tick, intervalMs);
  void tick();
  return () => {
    stopped = true;
    clearInterval(t);
  };
}
