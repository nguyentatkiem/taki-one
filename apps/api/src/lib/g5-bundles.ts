/**
 * G5 · Gói tri thức cho AI Agent (đặc tả mục 11, 17; AC33, AC34).
 * - Gói là MANIFEST có version (nguồn + phiên bản + mục đích + phạm vi + policy + allowed_actions + hạn), KHÔNG chứa nội dung hay bí mật.
 * - Runtime xin ngữ cảnh theo nhu cầu; quyền kiểm MỖI lần dùng = người dùng ∩ agent ∩ nguồn của gói.
 * - Draft → Review → Active → Suspended/Retired. Kích hoạt cần: duyệt đúng manifest_hash + eval run đạt ngưỡng chốt trước + nguồn hợp lệ.
 * - Nguồn bị thu hồi → gói bị chặn (suspended) + BundleSuspended; nguồn có phiên bản mới → đề xuất cập nhật (proposed_update), KHÔNG thay âm thầm.
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { newId, type Principal } from "@taki/domain";
import { contentHash } from "@taki/domain/server";
import { registerConsumer, writeAudit, writeOutbox } from "@taki/runtime";
import type { Ctx } from "../context";
import { aclSnapshot, decideFor, loadDocuments } from "./access";
import { registerApprovalHandler } from "./approvals";
import { notify } from "./notify";
import { isRevoked } from "./serving";
import { MODEL_CONFIG, POLICY_VERSION, RETRIEVER_VERSION } from "./g5-engine";

export interface ManifestSource { document_id: string; version_id: string; label: string; content_hash?: string }
export interface Manifest {
  purpose: string;
  agent_id: string;
  sources: ManifestSource[];
  scope: Record<string, unknown>;
  policy_version: string;
  allowed_actions: string[];
  expires_at: string;
  retriever?: string;
  model_config?: string;
  note?: string;
}

export const MANIFEST_NOTE = "Manifest chỉ liệt kê nguồn và phiên bản; nội dung được lấy theo yêu cầu qua cổng phục vụ và kiểm quyền mỗi lần dùng";

export type SourceStatus = "ok" | "no_access" | "agent_denied" | "revoked" | "outdated" | "not_current" | "policy_denied" | "not_indexed";
export const SOURCE_STATUS_LABEL: Record<SourceStatus, string> = {
  ok: "Hợp lệ",
  no_access: "Ngoài phạm vi xem của bạn",
  agent_denied: "Agent không có quyền đọc nguồn này",
  revoked: "Đã thu hồi · bị chặn trong gói",
  outdated: "Có phiên bản mới · cần đề xuất cập nhật",
  not_current: "Không còn hiện hành",
  policy_denied: "Mức bảo mật không cho AI",
  not_indexed: "Hiện hành nhưng AI chưa sẵn sàng"
};

const asQ = (ctx: Ctx): Queryable => ({ query: async (sql, params) => ({ rows: await ctx.q(sql, params) }) }) as Queryable;

export function bundleIdOfVersion(versionId: string): string {
  return versionId.replace(/_v\d+$/, "");
}

export function buildManifest(m: Omit<Manifest, "retriever" | "model_config" | "note">): { manifest: Manifest; hash: string } {
  const manifest: Manifest = { ...m, retriever: RETRIEVER_VERSION, model_config: MODEL_CONFIG, note: MANIFEST_NOTE };
  return { manifest, hash: contentHash(manifest) };
}

/** Tình trạng từng nguồn của manifest với người xem (+ agent). Không đọc nội dung; nguồn ngoài quyền người xem không lộ tiêu đề. */
export async function sourceStatuses(ctx: Ctx, sources: ManifestSource[], agentPrincipalOpt: Principal | null) {
  const ids = [...new Set(sources.map((s) => s.document_id))];
  const docs = new Map((ids.length ? await loadDocuments(ctx, "d.id = ANY($1)", [ids]) : []).map((d) => [d.id, d]));
  const vers = new Map((ids.length ? await ctx.q<{ id: string; document_id: string; label: string; content_state: string }>("SELECT id, document_id, label, content_state FROM document_versions WHERE document_id = ANY($1)", [ids]) : []).map((v) => [v.id, v]));
  const ptrs = new Map((ids.length ? await ctx.q<{ document_id: string; version_id: string | null; serving_generation_id: string | null }>("SELECT document_id, version_id, serving_generation_id FROM current_pointers WHERE document_id = ANY($1) AND scope_key = 'default'", [ids]) : []).map((p) => [p.document_id, p]));
  const snap = await aclSnapshot(ctx);
  const out = [];
  for (const s of sources) {
    const d = docs.get(s.document_id);
    if (!d || !decideFor(snap, [ctx.principal], d, "read").allowed) {
      out.push({ document_id: null, version_id: null, label: null, code: null, title: null, classification: null, status: "no_access" as SourceStatus, status_label: SOURCE_STATUS_LABEL.no_access, current_version_id: null, current_version_label: null });
      continue;
    }
    const ptr = ptrs.get(d.id);
    const cur = ptr?.version_id ? vers.get(ptr.version_id) : undefined;
    let status: SourceStatus = "ok";
    if (await isRevoked(asQ(ctx), d.id, s.version_id) || d.serving_blocked_reason) status = "revoked";
    else if (snap.policies.get(d.classification)?.ai_allowed === false) status = "policy_denied";
    else if (agentPrincipalOpt && !decideFor(snap, [agentPrincipalOpt], d, "read").allowed) status = "agent_denied";
    else if (ptr?.version_id && ptr.version_id !== s.version_id) status = "outdated";
    else if (!ptr?.version_id) status = "not_current";
    else if (!ptr.serving_generation_id) status = "not_indexed";
    out.push({ document_id: d.id, version_id: s.version_id, label: s.label, code: d.code, title: d.title, classification: d.classification, status, status_label: SOURCE_STATUS_LABEL[status], current_version_id: cur?.id ?? null, current_version_label: cur?.label ?? null });
  }
  return out;
}

// ------------------------------------------------------------------ phê duyệt gói (handler "bundle")

registerApprovalHandler("bundle", {
  label: "Gói tri thức cho AI Agent",
  async current(q, a) {
    const v = (await q.query<{ manifest_hash: string; state: string }>("SELECT manifest_hash, state FROM bundle_versions WHERE id = $1", [a.object_id])).rows[0];
    if (!v) return null;
    return { hash: v.state === "review" ? v.manifest_hash : `${v.manifest_hash}#${v.state}`, revision: 1 };
  },
  async onApproved(q, ctx, a) {
    // Duyệt KHÔNG tự kích hoạt: kích hoạt cần thêm eval run đạt ngưỡng + người có quyền bundle.activate
    await q.query("UPDATE bundle_versions SET approval_id = $2 WHERE id = $1", [a.object_id, a.id]);
    await ctx.outbox(q, { aggregate_type: "bundle", aggregate_id: bundleIdOfVersion(a.object_id), type: "BundleApproved", payload: { bundle_version_id: a.object_id, approval_id: a.id, manifest_hash: a.content_hash } });
  },
  async onRejected(q, ctx, a) {
    await q.query("UPDATE bundle_versions SET state = 'draft' WHERE id = $1 AND state = 'review'", [a.object_id]);
    await q.query("UPDATE knowledge_bundles SET state = 'draft', updated_at = $2, version = version + 1 WHERE id = $1 AND state = 'review'", [bundleIdOfVersion(a.object_id), ctx.nowIso()]);
  },
  link: (a) => `/bundles?open=${bundleIdOfVersion(a.object_id)}`
});

// ------------------------------------------------------------------ consumer: thu hồi nguồn → chặn gói (AC33)

registerConsumer({
  name: "g5.bundles.document_revoked",
  types: ["DocumentRevoked"],
  async handle(q, e, now) {
    const docId = String(e.payload.document_id);
    const verId = (e.payload.version_id as string | null) ?? null;
    const rows = (await q.query<{ id: string; bundle_id: string; version_no: number; state: string }>("SELECT bv.id, bv.bundle_id, bv.version_no, bv.state FROM bundle_versions bv WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(bv.sources) s WHERE s->>'document_id' = $1 AND ($2::text IS NULL OR s->>'version_id' = $2))", [docId, verId])).rows;
    const byBundle = new Map<string, typeof rows>();
    for (const r of rows) byBundle.set(r.bundle_id, [...(byBundle.get(r.bundle_id) ?? []), r]);
    for (const [bundleId, vs] of byBundle) {
      const b = (await q.query<{ id: string; code: string; state: string; current_version_no: number; owner_member_id: string | null; version: number }>("SELECT id, code, state, current_version_no, owner_member_id, version FROM knowledge_bundles WHERE id = $1 FOR UPDATE", [bundleId])).rows[0];
      if (!b || b.state === "retired") continue;
      const reason = `Nguồn ${docId} đã bị thu hồi (${String(e.payload.revocation_id ?? "")}); phần nguồn này bị chặn, gói chờ chủ sở hữu xem lại`;
      const affectsServing = ["active", "review", "suspended"].includes(b.state) && vs.some((v) => v.version_no === b.current_version_no || v.state === "review");
      // Phiên bản đang chờ duyệt có nguồn bị thu hồi: lượt duyệt cũ không còn giá trị
      for (const v of vs.filter((x) => x.state === "review")) await q.query("UPDATE approvals SET state = 'stale', version = version + 1 WHERE object_type = 'bundle' AND object_id = $1 AND state IN ('pending','approved')", [v.id]);
      if (!affectsServing) continue;
      await q.query("UPDATE bundle_versions SET state = 'suspended' WHERE bundle_id = $1 AND version_no = $2 AND state IN ('active','review')", [bundleId, b.current_version_no]);
      await q.query("UPDATE knowledge_bundles SET state = 'suspended', suspended_reason = $2, updated_at = $3, version = version + 1 WHERE id = $1", [bundleId, reason, now]);
      await writeOutbox(q, { tenant_id: e.tenant_id, aggregate_type: "bundle", aggregate_id: bundleId, aggregate_version: b.version + 1, type: "BundleSuspended", payload: { bundle_id: bundleId, version_no: b.current_version_no, document_id: docId, version_id: verId, revocation_id: e.payload.revocation_id ?? null }, correlation_id: e.correlation_id, at: now });
      await writeAudit(q, { tenant_id: e.tenant_id, actor_id: "system:g5-bundles", actor_type: "system", action: "bundle.suspended", object_type: "bundle", object_id: bundleId, summary: `${b.code} bị chặn vì nguồn bị thu hồi`, reason, trace_id: e.correlation_id, at: now });
      if (b.owner_member_id) await notify(q, { tenant_id: e.tenant_id, member_ids: [b.owner_member_id], category: "revocation", kind: "bundle.suspended", title: `${b.code} tạm chặn: nguồn trong gói đã bị thu hồi`, link: `/bundles?open=${bundleId}`, object_type: "bundle", object_id: bundleId, dedupe_key: `bundle-suspended:${bundleId}:${e.id}`, at: now });
    }
  }
});

// ------------------------------------------------------------------ consumer: nguồn có phiên bản mới → đề xuất cập nhật, không thay âm thầm

registerConsumer({
  name: "g5.bundles.release_activated",
  types: ["ReleaseActivated"],
  async handle(q, e, now) {
    const docId = String(e.payload.document_id);
    const newVer = String(e.payload.version_id);
    // Sự kiện đến muộn: con trỏ đã đổi tiếp hoặc bị thu hồi → bỏ qua (không khôi phục trạng thái cũ)
    const ptr = (await q.query<{ version_id: string | null }>("SELECT version_id FROM current_pointers WHERE document_id = $1 AND scope_key = 'default'", [docId])).rows[0];
    if (!ptr || ptr.version_id !== newVer) return;
    const doc = (await q.query<{ code: string }>("SELECT code FROM documents WHERE id = $1", [docId])).rows[0];
    const ver = (await q.query<{ label: string; content_hash: string }>("SELECT label, content_hash FROM document_versions WHERE id = $1", [newVer])).rows[0];
    if (!doc || !ver) return;
    const bundles = (await q.query<{ id: string; code: string; owner_member_id: string | null; state: string }>("SELECT id, code, owner_member_id, state FROM knowledge_bundles WHERE state <> 'retired'")).rows;
    for (const b of bundles) {
      const latest = (await q.query<{ id: string; version_no: number; manifest: Manifest; scope: unknown; policy_version: string; allowed_actions: string[]; expires_at: Date }>("SELECT id, version_no, manifest, scope, policy_version, allowed_actions, expires_at FROM bundle_versions WHERE bundle_id = $1 ORDER BY version_no DESC LIMIT 1", [b.id])).rows[0];
      if (!latest) continue;
      const src = latest.manifest.sources.find((s) => s.document_id === docId);
      if (!src || src.version_id === newVer) continue;
      const sources = latest.manifest.sources.map((s) => (s.document_id === docId ? { document_id: docId, version_id: newVer, label: `${doc.code} ${ver.label}`, content_hash: ver.content_hash } : s));
      const { manifest, hash } = buildManifest({ purpose: latest.manifest.purpose, agent_id: latest.manifest.agent_id, sources, scope: latest.manifest.scope, policy_version: latest.manifest.policy_version ?? POLICY_VERSION, allowed_actions: latest.manifest.allowed_actions ?? [], expires_at: latest.manifest.expires_at });
      const vno = latest.version_no + 1;
      await q.query("INSERT INTO bundle_versions (id, tenant_id, bundle_id, version_no, manifest, manifest_hash, sources, scope, policy_version, allowed_actions, expires_at, state, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'proposed_update',$12,$13) ON CONFLICT (bundle_id, version_no) DO NOTHING", [`${b.id}_v${vno}`, e.tenant_id, b.id, vno, JSON.stringify(manifest), hash, JSON.stringify(sources), JSON.stringify(manifest.scope), manifest.policy_version, manifest.allowed_actions, manifest.expires_at, "system:g5-bundles", now]);
      await writeOutbox(q, { tenant_id: e.tenant_id, aggregate_type: "bundle", aggregate_id: b.id, aggregate_version: vno, type: "BundleUpdateProposed", payload: { bundle_id: b.id, version_no: vno, document_id: docId, version_id: newVer }, correlation_id: e.correlation_id, at: now });
      await writeAudit(q, { tenant_id: e.tenant_id, actor_id: "system:g5-bundles", actor_type: "system", action: "bundle.update_proposed", object_type: "bundle", object_id: b.id, summary: `${b.code}: ${doc.code} có ${ver.label}; tạo đề xuất cập nhật v${vno} (cần duyệt và chạy lại kiểm thử, không thay âm thầm)`, trace_id: e.correlation_id, at: now });
      if (b.owner_member_id) await notify(q, { tenant_id: e.tenant_id, member_ids: [b.owner_member_id], category: "ai", kind: "bundle.update_proposed", title: `${b.code}: ${doc.code} có ${ver.label}, cần xem đề xuất cập nhật gói`, link: `/bundles?open=${b.id}`, object_type: "bundle", object_id: b.id, dedupe_key: `bundle-proposal:${b.id}:${newVer}`, at: now });
    }
  }
});

/** Người duyệt gói: chủ sở hữu gói (khác người gửi), nếu trùng thì chủ sở hữu DNA. */
export async function bundleReviewers(ctx: Ctx, ownerId: string | null): Promise<string[]> {
  if (ownerId && ownerId !== ctx.member.id) {
    const ok = (await ctx.q<{ id: string }>("SELECT m.id FROM members m JOIN memberships ms ON ms.member_id = m.id AND ms.status = 'active' WHERE m.id = $1 AND m.status = 'active' AND 'reviewer' = ANY(ms.roles)", [ownerId]))[0];
    if (ok) return [ownerId];
  }
  const rows = await ctx.q<{ id: string }>("SELECT m.id FROM members m JOIN memberships ms ON ms.member_id = m.id AND ms.status = 'active' WHERE m.status = 'active' AND 'dna_owner' = ANY(ms.roles) AND m.id <> $1 ORDER BY m.id", [ctx.member.id]);
  if (!rows.length) throw new DomainError("GATE_FAILED", "Chưa có người duyệt hợp lệ cho gói", { context: { missing: [{ key: "reviewer", label: "Cần chủ sở hữu gói hoặc chủ sở hữu DNA khác người gửi" }] } });
  return rows.map((r) => r.id);
}

export async function writeBundleVersion(q: Queryable, ctx: Ctx, bundleId: string, versionNo: number, manifest: Manifest, hash: string, state: "draft" | "proposed_update") {
  await q.query("INSERT INTO bundle_versions (id, tenant_id, bundle_id, version_no, manifest, manifest_hash, sources, scope, policy_version, allowed_actions, expires_at, state, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)", [`${bundleId}_v${versionNo}`, ctx.tenant.id, bundleId, versionNo, JSON.stringify(manifest), hash, JSON.stringify(manifest.sources), JSON.stringify(manifest.scope), manifest.policy_version, manifest.allowed_actions, manifest.expires_at, state, ctx.member.id, ctx.nowIso()]);
  return `${bundleId}_v${versionNo}`;
}

export function newBundleId(): string {
  return newId("bdl");
}
