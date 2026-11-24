/**
 * G1 · Thư viện tài liệu (M03) và Không gian, bộ sưu tập (M04).
 * - GET /library: danh sách theo ACL (lib/access), phân trang + bộ lọc + tổng số + facet CÙNG ACL; bản nháp/chờ duyệt chỉ hiện cho người
 *   biên soạn/duyệt/chủ sở hữu (canSeeNonCurrent) và KHÔNG nằm trong chế độ xem mặc định (view=published).
 * - POST /documents: tạo tài liệu + v1 NHÁP với metadata tối thiểu; trường chưa biết ghi "Unknown"; ACL khởi tạo tối thiểu.
 * - Bộ sưu tập chỉ TỔ CHỨC nội dung: thêm tài liệu không mở rộng quyền; trả cảnh báo quyền thực tế (AC05).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { CLASSIFICATION, CONTENT_STATE, DOC_TYPE, DomainError, ROLES, zClassification, zDocType, zExpectedVersion } from "@taki/contracts";
import { fold, matches, newId, reviewState, type AiReadiness } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { iso, pageOf, pickSort, sendOk, sortRows, dateStr } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { aclSnapshot, allowedActions, canSeeNonCurrent, decide, requireDocument, visibleDocuments, type DocRow } from "../../lib/access";
import { gateFor, nextCode } from "../../lib/serving";
import { allMemberPrincipals, asQ, createDocumentWithDraft, loadSpaces, requireActiveMember, requireSpace, roleReads, spaceReadable, type SpaceRow } from "../../lib/g1-common";
import type { ServerDeps } from "../../server";

interface VersionLite {
  id: string;
  document_id: string;
  version_no: number;
  label: string;
  content_state: string;
  processing_state: string;
  index_state: string;
  author_member_id: string | null;
  effective_from: string | null;
  effective_to: string | null;
  updated_at: string;
}

const PUBLISHED = ["current", "superseded", "archived", "revoked"];
const WORKING = ["draft", "in_review", "approved", "rejected"];
const GATE_TO_AI: Record<string, AiReadiness> = { ok: "ready", revoked: "revoked", blocked: "blocked", no_current: "not_current", not_indexed: "not_indexed", index_failed: "index_failed", policy_denied: "policy_denied", ai_disabled: "blocked" };

const zLibraryQuery = z.object({
  q: z.string().max(200).optional(),
  view: z.enum(["published", "working", "all"]).optional(),
  type: zDocType.optional(),
  org: z.string().max(60).optional(),
  owner: z.string().max(60).optional(),
  state: z.enum(["draft", "in_review", "approved", "current", "superseded", "archived", "revoked", "rejected"]).optional(),
  effective: z.enum(["in_effect", "scheduled", "ended", "not_effective"]).optional(),
  review: z.enum(["not_due", "due", "overdue", "unknown"]).optional(),
  space: z.string().max(60).optional(),
  collection: z.string().max(60).optional(),
  classification: zClassification.optional(),
  sort: z.string().max(40).optional(),
  cursor: z.string().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional()
});

const zCreateDocument = z.strictObject({
  title: z.string().trim().min(3, "Tiêu đề tối thiểu 3 ký tự").max(200),
  type: zDocType,
  space_id: z.string().min(1).max(80),
  classification: zClassification,
  owner_id: z.string().max(80).nullable().optional(),
  applies_to: z.string().trim().max(200).optional(),
  origin: z.string().trim().max(200).optional(),
  labels: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  language: z.enum(["vi", "en"]).optional(),
  review_cycle_days: z.number().int().min(7).max(1095).nullable().optional(),
  collection_id: z.string().max(80).optional(),
  content: z.string().max(200_000).optional(),
  change_reason: z.string().trim().max(500).optional()
});

const zCreateCollection = z.strictObject({
  space_id: z.string().min(1).max(80),
  name: z.string().trim().min(3, "Tên tối thiểu 3 ký tự").max(120),
  description: z.string().trim().max(500).optional(),
  audience_label: z.string().trim().max(80).optional(),
  labels: z.array(z.string().trim().min(1).max(40)).max(20).optional()
});

const zItem = z.strictObject({ document_id: z.string().min(1).max(80), expected_version: zExpectedVersion });

function effectiveState(display: VersionLite | null, scheduled: boolean): "in_effect" | "scheduled" | "ended" | "not_effective" {
  if (!display) return "not_effective";
  if (display.content_state === "current") return "in_effect";
  if (scheduled && display.content_state === "approved") return "scheduled";
  if (["superseded", "archived", "revoked"].includes(display.content_state)) return "ended";
  return "not_effective";
}

/** Nhãn chủ thể grant để hiển thị quyền kế thừa (chỉ cho người quản trị taxonomy/kiểm tra quyền). */
async function subjectLabels(ctx: any, subjects: { subject_type: string; subject_id: string }[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const orgs = new Map((await ctx.q("SELECT id, name FROM org_units")).map((o: any) => [o.id, o.name]));
  const mems = await membersLite(ctx, subjects.filter((s) => s.subject_type === "member").map((s) => s.subject_id));
  const agents = new Map((await ctx.q("SELECT id, name FROM agents")).map((a: any) => [a.id, a.name]));
  for (const s of subjects) {
    const k = `${s.subject_type}:${s.subject_id}`;
    if (s.subject_type === "org") out.set(k, String(orgs.get(s.subject_id) ?? "Đơn vị"));
    else if (s.subject_type === "member") out.set(k, mems.get(s.subject_id)?.display_name ?? "Thành viên");
    else if (s.subject_type === "role") out.set(k, `Vai trò ${ROLES[s.subject_id]?.label ?? s.subject_id}`);
    else if (s.subject_type === "agent") out.set(k, `Agent ${agents.get(s.subject_id) ?? s.subject_id}`);
    else out.set(k, "Mọi thành viên");
  }
  return out;
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  // ------------------------------------------------------------------ M03 thư viện
  app.get("/api/v1/library", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("doc.read");
    const f = zLibraryQuery.parse(req.query ?? {});
    const view = f.view ?? "published";
    const docs = await visibleDocuments(ctx);
    const ids = docs.map((d) => d.id);
    const versions = ids.length ? await ctx.q<VersionLite>("SELECT id, document_id, version_no, label, content_state, processing_state, index_state, author_member_id, effective_from, effective_to, updated_at FROM document_versions WHERE document_id = ANY($1) ORDER BY document_id, version_no", [ids]) : [];
    const scheduled = new Set((ids.length ? await ctx.q<{ document_id: string }>("SELECT DISTINCT document_id FROM releases WHERE state = 'scheduled' AND document_id = ANY($1)", [ids]) : []).map((r) => r.document_id));
    const snap = await aclSnapshot(ctx);
    const gate = await gateFor(asQ(ctx), docs, { ai: true, aiAllowedByLevel: new Map([...snap.policies.values()].map((p) => [p.level, p.ai_allowed])) });
    const spaces = new Map((await loadSpaces(ctx)).map((s) => [s.id, s]));
    const orgs = new Map((await ctx.q<{ id: string; name: string }>("SELECT id, name FROM org_units")).map((o) => [o.id, o.name]));
    const colItems = ids.length ? await ctx.q<{ collection_id: string; document_id: string; name: string }>("SELECT ci.collection_id, ci.document_id, c.name FROM collection_items ci JOIN collections c ON c.id = ci.collection_id WHERE ci.document_id = ANY($1)", [ids]) : [];
    const window = Number(ctx.setting("review_window_days", 14));
    const today = ctx.today();
    const byDoc = new Map<string, VersionLite[]>();
    for (const v of versions) (byDoc.get(v.document_id) ?? byDoc.set(v.document_id, []).get(v.document_id)!).push(v);

    const toItem = (d: DocRow, display: VersionLite, pending: VersionLite | null, acts: Record<string, boolean>) => {
      const reviewSt = reviewState(d.review_due_at, today, window);
      const g = gate.get(d.id);
      const ai = d.serving_blocked_reason ? "blocked" : g ? GATE_TO_AI[g.reason] ?? "not_current" : "not_current";
      const sp = spaces.get(d.space_id);
      return {
        id: d.id, code: d.code, title: d.title, type: d.type, type_label: DOC_TYPE[d.type] ?? d.type, classification: d.classification, classification_label: CLASSIFICATION[d.classification]?.label ?? d.classification,
        labels: d.labels, space: sp ? { id: sp.id, code: sp.code, name: sp.name } : null, org_unit: d.org_unit_id ? { id: d.org_unit_id, name: orgs.get(d.org_unit_id) ?? null } : null,
        owner_id: d.owner_member_id, applies_to: d.applies_to, origin: d.origin,
        display_version: { id: display.id, label: display.label, content_state: display.content_state, content_label: CONTENT_STATE[display.content_state]?.label ?? display.content_state, processing_state: display.processing_state, index_state: display.index_state, effective_from: iso(display.effective_from), effective_to: iso(display.effective_to) },
        axes: { content_state: display.content_state, processing_state: display.processing_state, index_state: display.index_state, review_state: display.content_state === "current" ? reviewSt : null },
        review_due_at: dateStr(d.review_due_at), review_state: reviewSt, effective_state: effectiveState(display, scheduled.has(d.id)), ai_readiness: ai as string,
        serving_blocked: Boolean(d.serving_blocked_reason), lifecycle: d.lifecycle, legal_hold: d.legal_hold,
        pending_version: pending ? { id: pending.id, label: pending.label, content_state: pending.content_state, processing_state: pending.processing_state } : null,
        collections: colItems.filter((c) => c.document_id === d.id).map((c) => ({ id: c.collection_id, name: c.name })),
        updated_at: iso(d.updated_at), can: { edit: Boolean(acts.edit || acts.manage), manage: Boolean(acts.manage) }
      };
    };

    type Item = ReturnType<typeof toItem>;
    const rows: Item[] = [];
    for (const d of docs) {
      const vs = byDoc.get(d.id) ?? [];
      const pub = vs.filter((v) => PUBLISHED.includes(v.content_state));
      const work = vs.filter((v) => WORKING.includes(v.content_state));
      const latestWork = work.length ? work[work.length - 1] : null;
      const current = vs.find((v) => v.id === d.current_version_id) ?? vs.find((v) => v.content_state === "current") ?? null;
      const acts = await allowedActions(ctx, d);
      // Bản nháp/chờ duyệt: chỉ tác giả, người biên soạn/duyệt, chủ sở hữu (không nằm trong mặc định của nhân viên)
      const seeWork = latestWork ? await canSeeNonCurrent(ctx, d, latestWork.author_member_id) : false;
      const latestPub = current ?? (pub.length ? pub[pub.length - 1] : null);
      if (view === "published") {
        if (!latestPub) continue;
        rows.push(toItem(d, latestPub, seeWork ? latestWork : null, acts));
      } else if (view === "working") {
        if (!latestWork || !seeWork) continue;
        rows.push(toItem(d, latestWork, null, acts));
      } else {
        if (latestPub) rows.push(toItem(d, latestPub, seeWork ? latestWork : null, acts));
        else if (latestWork && seeWork) rows.push(toItem(d, latestWork, null, acts));
      }
    }
    // Lọc văn bản trước (facet tính trên tập này, cùng ACL)
    let base = rows;
    if (f.q?.trim()) base = base.filter((r) => matches(`${r.code} ${r.title} ${r.labels.join(" ")} ${r.type_label} ${r.space?.name ?? ""}`, f.q!));
    const count = (key: (r: Item) => string | null | undefined) => {
      const m: Record<string, number> = {};
      for (const r of base) {
        const k = key(r);
        if (k) m[k] = (m[k] ?? 0) + 1;
      }
      return m;
    };
    const facets = {
      type: count((r) => r.type),
      state: count((r) => r.display_version.content_state),
      review: count((r) => r.review_state),
      effective: count((r) => r.effective_state),
      classification: count((r) => r.classification),
      ai_readiness: count((r) => r.ai_readiness)
    };
    let filtered = base;
    if (f.type) filtered = filtered.filter((r) => r.type === f.type);
    if (f.org) filtered = filtered.filter((r) => r.org_unit?.id === f.org);
    if (f.owner) filtered = filtered.filter((r) => r.owner_id === f.owner);
    if (f.state) filtered = filtered.filter((r) => r.display_version.content_state === f.state);
    if (f.effective) filtered = filtered.filter((r) => r.effective_state === f.effective);
    if (f.review) filtered = filtered.filter((r) => r.review_state === f.review);
    if (f.space) filtered = filtered.filter((r) => r.space?.id === f.space);
    if (f.collection) filtered = filtered.filter((r) => r.collections.some((c) => c.id === f.collection));
    if (f.classification) filtered = filtered.filter((r) => r.classification === f.classification);
    const sort = pickSort(f.sort, ["code", "title", "updated_at", "review_due_at", "type"] as const, "code", "asc");
    const sorted = sortRows(filtered as any[], sort.key, sort.dir) as Item[];
    const scopeKey = `library:${ctx.member.id}:${hashPayload({ ...f, cursor: null, limit: null })}`;
    const { items, page } = pageOf(sorted, f.cursor, f.limit ?? 25, scopeKey, 100);
    const owners = await membersLite(ctx, [...new Set(base.map((r) => r.owner_id))]);
    const out = items.map((r) => ({ ...r, owner: lite(owners, r.owner_id) }));
    // Tuỳ chọn lọc chỉ lấy từ tài liệu trong quyền (không lộ tên ngoài phạm vi)
    const filterOptions = {
      owners: [...owners.values()].map((m) => ({ id: m.id, display_name: m.display_name })).sort((a, b) => a.display_name.localeCompare(b.display_name, "vi")),
      orgs: [...new Map(base.filter((r) => r.org_unit).map((r) => [r.org_unit!.id, r.org_unit!])).values()],
      spaces: [...new Map(base.filter((r) => r.space).map((r) => [r.space!.id, r.space!])).values()],
      types: Object.entries(DOC_TYPE).map(([k, label]) => ({ key: k, label }))
    };
    const canCreate = ctx.has("doc.create");
    const snapSpaces = [...spaces.values()].filter((s) => spaceReadable(snap, ctx.principal, s)).map((s) => ({ id: s.id, code: s.code, name: s.name, default_classification: s.default_classification }));
    return sendOk(reply, { view, items: out, facets, filter_options: filterOptions, create: { allowed: canCreate, reason: canCreate ? null : "Vai trò của bạn không có quyền tạo tài liệu", spaces: canCreate ? snapSpaces : [] }, today }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", warnings: view !== "published" ? ["Bản nháp và bản chờ duyệt chưa được dùng để trả lời AI"] : [] }), { page });
  });

  // ------------------------------------------------------------------ Thêm tài liệu (tạo + v1 nháp)
  app.post("/api/v1/documents", async (req, reply) =>
    withIdempotency(req, reply, "POST /documents", async () => {
      const ctx = req.ctx;
      ctx.require("doc.create");
      const b = zCreateDocument.parse(req.body ?? {});
      const space = await requireSpace(ctx, b.space_id);
      const owner = b.owner_id ? await requireActiveMember(ctx, b.owner_id, "owner_id") : null;
      let collection: { id: string; space_id: string; name: string } | null = null;
      if (b.collection_id) {
        if (!ctx.has("taxonomy.manage")) throw new DomainError("SCOPE_DENIED", "Chỉ quản trị tri thức được xếp tài liệu vào bộ sưu tập", { context: { missing_permission: "taxonomy.manage" } });
        collection = (await ctx.q<{ id: string; space_id: string; name: string }>("SELECT id, space_id, name FROM collections WHERE id = $1", [b.collection_id]))[0] ?? null;
        if (!collection) throw new DomainError("VALIDATION_FAILED", "Không có bộ sưu tập này", { fieldErrors: { collection_id: "Chọn bộ sưu tập hợp lệ" } });
      }
      const content = b.content ?? "";
      const out = await ctx.tx(async (q) => {
        const d = await createDocumentWithDraft(q, {
          tenantId: ctx.tenant.id, at: ctx.nowIso(), actor: ctx.member.id, spaceId: space.id, orgUnitId: space.org_unit_id, title: b.title, type: b.type, classification: b.classification, ownerId: owner?.id ?? null,
          appliesTo: b.applies_to, origin: b.origin ?? "Soạn trực tiếp trong kho", labels: b.labels, language: b.language, reviewCycleDays: b.review_cycle_days ?? null, content, changeReason: b.change_reason?.trim() || "Khởi tạo tài liệu", processingState: "ready"
        });
        if (collection) {
          await q.query("INSERT INTO collection_items (tenant_id, collection_id, document_id, added_by, added_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [ctx.tenant.id, collection.id, d.document_id, ctx.member.id, ctx.nowIso()]);
          await q.query("UPDATE collections SET version = version + 1 WHERE id = $1", [collection.id]);
        }
        await ctx.audit(q, { action: "document.created", object_type: "document", object_id: d.document_id, summary: `Tạo ${d.code} "${b.title}" (v1 nháp) trong ${space.name}`, after: { code: d.code, type: b.type, classification: b.classification, space_id: space.id, owner_id: owner?.id ?? null } });
        await ctx.outbox(q, { aggregate_type: "document", aggregate_id: d.document_id, type: "DocumentCreated", payload: { document_id: d.document_id, version_id: d.version_id } });
        return d;
      });
      const missing: { key: string; label: string }[] = [];
      if (!owner) missing.push({ key: "owner", label: "Chủ sở hữu" });
      if (!b.applies_to?.trim()) missing.push({ key: "applies_to", label: "Phạm vi áp dụng (đang ghi Unknown)" });
      if (!b.review_cycle_days) missing.push({ key: "review", label: "Kỳ rà soát" });
      if (!content.trim()) missing.push({ key: "content", label: "Nội dung" });
      ctx.emit({ to: [ctx.member.id, owner?.id ?? ""].filter(Boolean), type: "document.updated", data: { id: out.document_id } });
      return { status: 201, body: { data: { document_id: out.document_id, code: out.code, version_id: out.version_id, content_state: "draft", missing_metadata: missing, link: `/documents/${out.document_id}` }, meta: ctx.meta({ warnings: missing.length ? ["Tài liệu đã tạo dạng nháp; cần bổ sung metadata trước khi gửi duyệt"] : [] }) } };
    }, { required: true })
  );

  // ------------------------------------------------------------------ M04 không gian và bộ sưu tập
  app.get("/api/v1/collections", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("doc.read");
    const { space } = z.object({ space: z.string().max(80).optional() }).parse(req.query ?? {});
    const snap = await aclSnapshot(ctx);
    const docs = await visibleDocuments(ctx);
    const docById = new Map(docs.map((d) => [d.id, d]));
    const visSpaceIds = new Set(docs.map((d) => d.space_id));
    const spaces = (await loadSpaces(ctx)).filter((s) => spaceReadable(snap, ctx.principal, s) || visSpaceIds.has(s.id) || ctx.has("taxonomy.manage")).filter((s) => !space || s.id === space);
    const cols = await ctx.q<{ id: string; space_id: string; code: string; name: string; description: string | null; audience_label: string | null; labels: string[]; created_by: string; created_at: string; version: number }>("SELECT id, space_id, code, name, description, audience_label, labels, created_by, created_at, version FROM collections ORDER BY name");
    const items = await ctx.q<{ collection_id: string; document_id: string }>("SELECT collection_id, document_id FROM collection_items");
    const seeGrants = ctx.has("taxonomy.manage") || ctx.has("acl.inspect");
    const spaceGrants = seeGrants ? await ctx.q<{ resource_id: string; subject_type: string; subject_id: string; action: string; effect: string }>("SELECT resource_id, subject_type, subject_id, action, effect FROM acl_grants WHERE resource_type = 'space' AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > $1) ORDER BY effect DESC, action", [ctx.nowIso()]) : [];
    const labels = await subjectLabels(ctx, spaceGrants);
    const owners = await membersLite(ctx, spaces.map((s) => s.owner_member_id));
    const curStates = docs.length ? new Map((await ctx.q<{ document_id: string; content_state: string }>("SELECT document_id, content_state FROM document_versions WHERE id = ANY($1)", [docs.map((d) => d.current_version_id).filter(Boolean)])).map((r) => [r.document_id, r.content_state])) : new Map();
    const data = spaces.map((s) => ({
      id: s.id, code: s.code, name: s.name, description: s.description, default_classification: s.default_classification, owner: lite(owners, s.owner_member_id),
      inherited_permissions: seeGrants ? spaceGrants.filter((g) => g.resource_id === s.id).map((g) => ({ subject: labels.get(`${g.subject_type}:${g.subject_id}`) ?? g.subject_id, subject_type: g.subject_type, action: g.action, effect: g.effect })) : null,
      inherited_permissions_reason: seeGrants ? null : "Chỉ quản trị tri thức hoặc người kiểm tra quyền xem chi tiết quyền kế thừa",
      collections: cols.filter((c) => c.space_id === s.id).map((c) => {
        // Đếm CHỈ tài liệu người xem đọc được (không lộ số lượng ngoài quyền)
        const vis = items.filter((i) => i.collection_id === c.id && docById.has(i.document_id)).map((i) => docById.get(i.document_id)!);
        return {
          id: c.id, code: c.code, name: c.name, description: c.description, audience_label: c.audience_label, labels: c.labels, version: c.version,
          visible_count: vis.length, current_count: vis.filter((d) => curStates.get(d.id) === "current").length,
          types: Object.entries(vis.reduce<Record<string, number>>((m, d) => ((m[d.type] = (m[d.type] ?? 0) + 1), m), {})).map(([k, n]) => ({ type: k, label: DOC_TYPE[k] ?? k, count: n })),
          restricted_visible: vis.filter((d) => d.classification === "restricted" || d.classification === "secret").length
        };
      })
    }));
    return sendOk(reply, { spaces: data, can_manage: ctx.has("taxonomy.manage") }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", warnings: ["Số tài liệu trong mỗi bộ chỉ tính tài liệu bạn được phép xem"] }));
  });

  app.get("/api/v1/collections/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("doc.read");
    const { id } = req.params as { id: string };
    const c = (await ctx.q<{ id: string; space_id: string; code: string; name: string; description: string | null; audience_label: string | null; labels: string[]; version: number; created_by: string; created_at: string }>("SELECT id, space_id, code, name, description, audience_label, labels, version, created_by, created_at FROM collections WHERE id = $1 OR code = $1", [id]))[0];
    if (!c) throw new DomainError("NOT_FOUND");
    const snap = await aclSnapshot(ctx);
    const sp = (await loadSpaces(ctx)).find((s) => s.id === c.space_id)!;
    const docs = await visibleDocuments(ctx);
    if (!spaceReadable(snap, ctx.principal, sp) && !docs.some((d) => d.space_id === sp.id) && !ctx.has("taxonomy.manage")) throw new DomainError("NOT_FOUND");
    const inCol = new Set((await ctx.q<{ document_id: string }>("SELECT document_id FROM collection_items WHERE collection_id = $1", [c.id])).map((r) => r.document_id));
    const vis = docs.filter((d) => inCol.has(d.id));
    const vers = vis.length ? await ctx.q<{ id: string; label: string; content_state: string; document_id: string }>("SELECT id, label, content_state, document_id FROM document_versions WHERE id = ANY($1)", [vis.map((d) => d.current_version_id).filter(Boolean)]) : [];
    const owners = await membersLite(ctx, vis.map((d) => d.owner_member_id));
    const items = vis.map((d) => {
      const v = vers.find((x) => x.document_id === d.id);
      const narrower = d.classification === "restricted" || d.classification === "secret" || d.space_id !== c.space_id;
      return {
        document_id: d.id, code: d.code, title: d.title, type: d.type, type_label: DOC_TYPE[d.type] ?? d.type, classification: d.classification, owner: lite(owners, d.owner_member_id),
        current_version: v ? { id: v.id, label: v.label, content_state: v.content_state } : null,
        access_note: narrower ? (d.classification === "restricted" || d.classification === "secret" ? `Mức ${CLASSIFICATION[d.classification].label}: chỉ người có grant trực tiếp trên tài liệu mới xem được, dù bộ sưu tập dành cho ${c.audience_label ?? sp.name}` : `Quyền đọc theo không gian của tài liệu, không theo bộ sưu tập`) : null
      };
    });
    return sendOk(reply, { ...c, created_at: iso(c.created_at), space: { id: sp.id, code: sp.code, name: sp.name }, items, can_manage: ctx.has("taxonomy.manage") }, ctx.meta({ as_of: ctx.nowIso(), warnings: ["Chỉ hiện tài liệu bạn được phép xem; quyền đọc vẫn theo từng tài liệu"] }));
  });

  app.post("/api/v1/collections", async (req, reply) =>
    withIdempotency(req, reply, "POST /collections", async () => {
      const ctx = req.ctx;
      ctx.require("taxonomy.manage");
      const b = zCreateCollection.parse(req.body ?? {});
      const sp = await requireSpace(ctx, b.space_id);
      const out = await ctx.tx(async (q) => {
        const code = await nextCode(q, ctx.tenant.id, "COL");
        const id = newId("col");
        await q.query("INSERT INTO collections (id, tenant_id, space_id, code, name, description, audience_label, labels, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,1)", [id, ctx.tenant.id, sp.id, code, b.name, b.description ?? null, b.audience_label ?? null, b.labels ?? [], ctx.member.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "collection.created", object_type: "collection", object_id: id, summary: `Tạo bộ sưu tập "${b.name}" (${code}) trong ${sp.name}; không cấp quyền` });
        await ctx.outbox(q, { aggregate_type: "collection", aggregate_id: id, type: "CollectionCreated", payload: { collection_id: id } });
        return { id, code };
      });
      ctx.emit({ to: "tenant", type: "document.updated", data: { collection_id: out.id } });
      return { status: 201, body: { data: { ...out, name: b.name, space_id: sp.id }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Thêm tài liệu vào bộ: KHÔNG đổi acl_grants, KHÔNG tăng epoch; trả quyền thực tế để cảnh báo (AC05). */
  app.post("/api/v1/collections/:id/items", async (req, reply) =>
    withIdempotency(req, reply, "POST /collections/:id/items", async () => {
      const ctx = req.ctx;
      ctx.require("taxonomy.manage");
      const { id } = req.params as { id: string };
      const b = zItem.parse(req.body ?? {});
      const c = (await ctx.q<{ id: string; space_id: string; name: string; audience_label: string | null; version: number }>("SELECT id, space_id, name, audience_label, version FROM collections WHERE id = $1", [id]))[0];
      if (!c) throw new DomainError("NOT_FOUND");
      const doc = await requireDocument(ctx, b.document_id, "read");
      assertVersion(c.version, b.expected_version, "Bộ sưu tập");
      const sp = (await loadSpaces(ctx)).find((s) => s.id === c.space_id) as SpaceRow;
      // Quyền thực tế: ai đọc được không gian của bộ vs ai đọc được tài liệu (theo ACL hiện tại, không đổi gì)
      const snap = await aclSnapshot(ctx);
      const people = (await allMemberPrincipals(ctx)).filter(roleReads);
      const audience = people.filter((p) => spaceReadable(snap, p, sp)).length;
      const readers = people.filter((p) => decide(snap, p, doc, "read").allowed).length;
      const audienceWithoutAccess = people.filter((p) => spaceReadable(snap, p, sp) && !decide(snap, p, doc, "read").allowed).length;
      const narrower = audienceWithoutAccess > 0;
      const warning = narrower
        ? `Tài liệu ${doc.code} (mức ${CLASSIFICATION[doc.classification]?.label ?? doc.classification}) chỉ ${readers} người đọc được. Thêm vào "${c.name}" KHÔNG mở rộng quyền: ${audienceWithoutAccess}/${audience} người xem được bộ này sẽ không thấy tài liệu.`
        : null;
      const result = await ctx.tx(async (q) => {
        const ins = await q.query("INSERT INTO collection_items (tenant_id, collection_id, document_id, added_by, added_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING document_id", [ctx.tenant.id, c.id, doc.id, ctx.member.id, ctx.nowIso()]);
        const added = ins.rows.length > 0;
        const upd = await q.query<{ version: number }>("UPDATE collections SET version = version + 1 WHERE id = $1 AND version = $2 RETURNING version", [c.id, b.expected_version]);
        if (!upd.rows.length) throw new DomainError("VERSION_CONFLICT", "Bộ sưu tập vừa được người khác thay đổi", { currentVersion: c.version });
        await ctx.audit(q, { action: "collection.item_added", object_type: "collection", object_id: c.id, summary: `${added ? "Thêm" : "Đã có sẵn"} ${doc.code} trong "${c.name}"; quyền tài liệu giữ nguyên`, after: { document_id: doc.id, acl_changed: false, readers, audience } });
        await ctx.outbox(q, { aggregate_type: "collection", aggregate_id: c.id, aggregate_version: upd.rows[0].version, type: "CollectionItemAdded", payload: { collection_id: c.id, document_id: doc.id } });
        return { added, version: upd.rows[0].version };
      });
      ctx.emit({ to: [ctx.member.id], type: "document.updated", data: { id: doc.id } });
      return {
        status: 200,
        body: {
          data: { collection_id: c.id, document_id: doc.id, added: result.added, collection_version: result.version, acl_changed: false, access: { classification: doc.classification, readers_count: readers, collection_audience_count: audience, audience_without_access: audienceWithoutAccess, narrower_than_collection: narrower, warning } },
          meta: ctx.meta({ warnings: warning ? [warning] : [], as_of: ctx.nowIso() })
        }
      };
    }, { required: true })
  );

  app.post("/api/v1/collections/:id/items/remove", async (req, reply) =>
    withIdempotency(req, reply, "POST /collections/:id/items/remove", async () => {
      const ctx = req.ctx;
      ctx.require("taxonomy.manage");
      const { id } = req.params as { id: string };
      const b = zItem.parse(req.body ?? {});
      const c = (await ctx.q<{ id: string; name: string; version: number }>("SELECT id, name, version FROM collections WHERE id = $1", [id]))[0];
      if (!c) throw new DomainError("NOT_FOUND");
      const doc = await requireDocument(ctx, b.document_id, "read");
      assertVersion(c.version, b.expected_version, "Bộ sưu tập");
      const v = await ctx.tx(async (q) => {
        await q.query("DELETE FROM collection_items WHERE collection_id = $1 AND document_id = $2", [c.id, doc.id]);
        const upd = await q.query<{ version: number }>("UPDATE collections SET version = version + 1 WHERE id = $1 AND version = $2 RETURNING version", [c.id, b.expected_version]);
        if (!upd.rows.length) throw new DomainError("VERSION_CONFLICT", "Bộ sưu tập vừa được người khác thay đổi", { currentVersion: c.version });
        await ctx.audit(q, { action: "collection.item_removed", object_type: "collection", object_id: c.id, summary: `Bỏ ${doc.code} khỏi "${c.name}"; tài liệu và quyền giữ nguyên` });
        return upd.rows[0].version;
      });
      return { status: 200, body: { data: { collection_id: c.id, document_id: doc.id, collection_version: v }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Gợi ý tài liệu để xếp vào bộ (chỉ tài liệu đọc được). */
  app.get("/api/v1/library/suggest", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("doc.read");
    const { q } = z.object({ q: z.string().max(100).optional() }).parse(req.query ?? {});
    const docs = (await visibleDocuments(ctx)).filter((d) => !q?.trim() || fold(`${d.code} ${d.title}`).includes(fold(q)));
    return sendOk(reply, docs.slice(0, 20).map((d) => ({ id: d.id, code: d.code, title: d.title, classification: d.classification, space_id: d.space_id })), ctx.meta());
  });
}
