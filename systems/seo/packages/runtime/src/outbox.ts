/**
 * Phát sự kiện outbox tới consumer nội bộ. Consumer ghi inbox_receipts (event_id, consumer) trước khi xử lý:
 * cùng event đến hai lần chỉ xử lý một lần.
 */
import type { Queryable } from "@taki/db";
import { newId } from "@taki/domain";
import type { RuntimeDeps } from "./common";

export interface OutboxEvent { id: string; tenant_id: string; project_id: string | null; aggregate_type: string; aggregate_id: string; aggregate_version: number; type: string; payload: Record<string, any>; correlation_id: string; occurred_at: string }

type Consumer = { name: string; types: string[]; handle: (q: Queryable, e: OutboxEvent, now: string) => Promise<void> };

/** Consumer: nguồn/claim bị thu hồi → chặn changeset phụ thuộc chưa thực thi và cảnh báo (P12, T031). */
const claimRevoked: Consumer = {
  name: "claim-dependents",
  types: ["ClaimRevoked", "SourceRevoked"],
  async handle(q, e, now) {
    const claimIds: string[] = e.type === "ClaimRevoked" ? [e.aggregate_id] : (await q.query<{ claim_id: string }>("SELECT DISTINCT claim_id FROM claim_evidence WHERE document_id = $1", [e.aggregate_id])).rows.map((r) => r.claim_id);
    if (!claimIds.length) return;
    const contents = (await q.query<{ content_id: string }>("SELECT DISTINCT content_id FROM content_claim_links WHERE claim_id = ANY($1) AND content_id IS NOT NULL", [claimIds])).rows.map((r) => r.content_id);
    if (contents.length) {
      await q.query("UPDATE changesets SET status = 'invalidated', updated_at = $2 WHERE content_id = ANY($1) AND status IN ('draft','ready','awaiting_approval','approved')", [contents, now]);
      await q.query("UPDATE changeset_approvals SET state = 'invalidated' WHERE changeset_id IN (SELECT id FROM changesets WHERE content_id = ANY($1)) AND state = 'approved'", [contents]);
    }
    await q.query(
      `INSERT INTO alerts (id, tenant_id, project_id, site_id, kind, severity, title, detail, source, dedupe_key, status, evidence, link, first_seen, last_seen)
       VALUES ($1,$2,$3,NULL,'claim_revoked','high',$4,$5,'knowledge',$6,'open',$7,'/knowledge/claims',$8,$8)
       ON CONFLICT (tenant_id, dedupe_key) DO UPDATE SET status = 'open', detail = EXCLUDED.detail, last_seen = EXCLUDED.last_seen`,
      [newId("alr"), e.tenant_id, e.project_id, `Nguồn/claim bị thu hồi ảnh hưởng ${contents.length} nội dung`, `Claim: ${claimIds.join(", ")}. Changeset phụ thuộc chưa thực thi đã bị vô hiệu.`, `claim_revoked:${e.aggregate_id}`, JSON.stringify({ claim_ids: claimIds, content_ids: contents }), now]
    );
  }
};

const CONSUMERS: Consumer[] = [claimRevoked];

export async function dispatchOutbox(deps: RuntimeDeps, limit = 50): Promise<number> {
  const events = (await deps.db.system.query<OutboxEvent>("SELECT id, tenant_id, project_id, aggregate_type, aggregate_id, aggregate_version, type, payload, correlation_id, occurred_at FROM outbox_events WHERE published_at IS NULL ORDER BY occurred_at LIMIT $1", [limit])).rows;
  for (const e of events) {
    const now = deps.clock.nowIso();
    for (const c of CONSUMERS.filter((x) => x.types.includes(e.type))) {
      const fresh = await deps.db.system.query("INSERT INTO inbox_receipts (event_id, consumer, processed_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING event_id", [e.id, c.name, now]);
      if (!fresh.rows.length) continue;
      await deps.db.tenantTx(e.tenant_id, (q) => c.handle(q, e, now));
    }
    await deps.db.system.query("UPDATE outbox_events SET published_at = $2 WHERE id = $1", [e.id, now]);
  }
  return events.length;
}
