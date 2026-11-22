/**
 * Thay đổi mapping từ khoá ↔ cụm theo phiên bản (S08 đưa vào cụm, S09 commit/tách/gộp/hoàn tác).
 * Mỗi thay đổi ghi trạng thái trước/sau vào cluster_mapping_versions để hoàn tác có kiểm tra phiên bản,
 * tăng cluster_version của cụm bị chạm, đồng bộ keywords.cluster_id với cluster_members, ghi audit + outbox.
 */
import type { Queryable } from "@taki/db";
import { mixedIntent, newId } from "@taki/domain";
import type { Ctx } from "../../context";

export interface ClusterSnap {
  id: string;
  name: string;
  intent: string;
  status: string;
  cluster_version: number;
  version: number;
  mixed_intent: boolean;
  primary_url: string | null;
  confidence: string;
  reason: string;
  members: string[];
}

export async function snapClusters(q: Queryable, ids: string[]): Promise<ClusterSnap[]> {
  if (!ids.length) return [];
  const cs = (await q.query<Omit<ClusterSnap, "members">>("SELECT id, name, intent, status, cluster_version, version, mixed_intent, primary_url, confidence, reason FROM keyword_clusters WHERE id = ANY($1)", [ids])).rows;
  const ms = (await q.query<{ cluster_id: string; keyword_id: string }>("SELECT cluster_id, keyword_id FROM cluster_members WHERE cluster_id = ANY($1) ORDER BY keyword_id", [ids])).rows;
  return cs.map((c) => ({ ...c, cluster_version: Number(c.cluster_version), version: Number(c.version), members: ms.filter((m) => m.cluster_id === c.id).map((m) => m.keyword_id) })).sort((a, b) => a.id.localeCompare(b.id));
}

export interface MappingUpdate {
  /** Cụm có sẵn (cập nhật) hoặc create (tạo cụm mới). */
  id?: string;
  create?: { name: string; intent: string; primary_url?: string | null; confidence?: "high" | "medium" | "low"; reason: string };
  name?: string;
  intent?: string;
  status?: "active" | "split" | "merged" | "archived";
  primary_url?: string | null;
  members: string[];
}

export type MappingOperation = "commit" | "split" | "merge" | "rollback" | "assign";

export async function applyMapping(
  ctx: Ctx,
  q: Queryable,
  a: { project_id: string; site_id: string; locale: string; operation: MappingOperation; reason: string; preview_id?: string | null; rollback_of?: string | null; updates: MappingUpdate[]; bumpKeywords?: boolean; summary: string }
): Promise<{ mapping_version_id: string; created_cluster_ids: string[]; after: ClusterSnap[] }> {
  const now = ctx.nowIso();
  const bump = a.bumpKeywords ?? true;
  const existingIds = [...new Set(a.updates.filter((u) => u.id).map((u) => u.id!))];
  const before = await snapClusters(q, existingIds);
  const kwIds = [...new Set([...a.updates.flatMap((u) => u.members), ...before.flatMap((c) => c.members)])];
  const kwRows = kwIds.length ? (await q.query<{ id: string; cluster_id: string | null; intent: string | null }>("SELECT id, cluster_id, intent FROM keywords WHERE id = ANY($1)", [kwIds])).rows : [];
  const intentOf = Object.fromEntries(kwRows.map((k) => [k.id, k.intent ?? "mixed"]));
  const created: string[] = [];
  const touched: string[] = [];
  const targetOf = new Map<string, string>();
  const short = a.reason.slice(0, 200);
  for (const u of a.updates) {
    const mixed = mixedIntent(u.members.map((id) => ({ intent: intentOf[id] ?? "mixed" }))).mixed;
    let cid: string;
    if (u.create) {
      cid = newId("cl");
      await q.query(
        "INSERT INTO keyword_clusters (id, tenant_id, project_id, site_id, locale, name, intent, cluster_version, method, confidence, reason, primary_url, mixed_intent, decision_owner, status, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,1,$8,$9,$10,$11,$12,$13,'active',$14,1)",
        [cid, ctx.tenant.id, a.project_id, a.site_id, a.locale, u.create.name, u.create.intent, a.operation === "commit" ? "serp_overlap+intent (preview)" : `manual_${a.operation}`, u.create.confidence ?? "medium", u.create.reason, u.create.primary_url ?? null, mixed, ctx.user.id, now]
      );
      created.push(cid);
    } else {
      cid = u.id!;
      await q.query(
        `UPDATE keyword_clusters SET name = COALESCE($2, name), intent = COALESCE($3, intent), status = COALESCE($4, status),
           primary_url = CASE WHEN $5::boolean THEN $6 ELSE primary_url END, mixed_intent = $7, decision_owner = $8,
           cluster_version = cluster_version + 1, version = version + 1 WHERE id = $1`,
        [cid, u.name ?? null, u.intent ?? null, u.status ?? null, u.primary_url !== undefined, u.primary_url ?? null, mixed, ctx.user.id]
      );
    }
    touched.push(cid);
    await q.query("DELETE FROM cluster_members WHERE cluster_id = $1", [cid]);
    for (const kid of u.members) {
      await q.query("INSERT INTO cluster_members (tenant_id, cluster_id, keyword_id, reason, confidence) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [ctx.tenant.id, cid, kid, short, u.create?.confidence ?? "medium"]);
      targetOf.set(kid, cid);
    }
  }
  for (const k of kwRows) {
    const next = targetOf.get(k.id) ?? null;
    if (k.cluster_id !== next) await q.query(`UPDATE keywords SET cluster_id = $2, updated_at = $3${bump ? ", version = version + 1" : ""} WHERE id = $1`, [k.id, next, now]);
  }
  const after = await snapClusters(q, touched);
  const id = newId("cmv");
  await q.query(
    "INSERT INTO cluster_mapping_versions (id, tenant_id, project_id, site_id, operation, reason, preview_id, affected_cluster_ids, before_state, after_state, actor_id, created_at, rollback_of) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
    [id, ctx.tenant.id, a.project_id, a.site_id, a.operation, a.reason, a.preview_id ?? null, touched, JSON.stringify({ clusters: before, keywords: kwRows.map((k) => ({ id: k.id, cluster_id: k.cluster_id })) }), JSON.stringify({ clusters: after, keywords: kwRows.map((k) => ({ id: k.id, cluster_id: targetOf.get(k.id) ?? null })), created_cluster_ids: created }), ctx.user.id, now, a.rollback_of ?? null]
  );
  await ctx.audit(q, { action: `cluster.${a.operation}`, object_type: "cluster_mapping_version", object_id: id, summary: `${a.summary}. Lý do: ${a.reason}`, before: { clusters: before.map((c) => ({ id: c.id, members: c.members.length, status: c.status })) }, after: { clusters: after.map((c) => ({ id: c.id, members: c.members.length, status: c.status })) } });
  await ctx.outbox(q, { aggregate_type: "cluster_mapping", aggregate_id: id, type: "ClusterMappingChanged", payload: { operation: a.operation, clusters: touched } });
  return { mapping_version_id: id, created_cluster_ids: created, after };
}
