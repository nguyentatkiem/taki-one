/**
 * Nhóm G6 · phạm vi số liệu điều hành (M01, M02, M30, M33). Mọi đếm, tỷ lệ, danh sách đều tính TỪ DB theo quyền người xem
 * tại thời điểm chốt (ctx.now), qua lib/access (quyền bản ghi) và lib/serving (cổng phục vụ). Không viết cứng số liệu.
 *
 * Quy tắc phạm vi phiên bản:
 *  - Chỉ tài liệu người xem ĐỌC được (ACL bản ghi, deny ưu tiên). Tài liệu ngoài quyền không góp vào tử hay mẫu số.
 *  - Phiên bản chưa phát hành (nháp, chờ duyệt, lỗi nạp, được duyệt chưa hiệu lực, bị từ chối) chỉ được tính khi người xem là
 *    tác giả/chủ sở hữu/có quyền biên soạn, duyệt, phát hành, quản lý (giống thư viện), HOẶC có quyền quản trị chất lượng kho
 *    (health.read) với tài liệu mình đọc được. Nhân viên thường không thấy nháp của người khác trong số liệu.
 *  - Rà soát là THUỘC TÍNH chồng lấp của bản hiện hành, không phải nhóm vòng đời (AC40).
 * Gọi NGOÀI ctx.tx (PGlite một kết nối).
 */
import type { Queryable } from "@taki/db";
import { LIFECYCLE_BUCKET, ROLES } from "@taki/contracts";
import { lifecycleBucket, reviewState, type LifecycleBucket, type ReviewState } from "@taki/domain";
import type { Ctx } from "../context";
import { aclSnapshot, canSeeNonCurrent, visibleDocuments, type DocRow } from "./access";
import { activateDue, flagEnabled, gateFor, type GateReason } from "./serving";
import { lite, membersLite, type MemberLite } from "./common";
import { iso } from "../http";

export const asQ = (ctx: Ctx): Queryable => ({ query: async (sql, params) => ({ rows: await ctx.q(sql, params) }) });

export interface ScopeVersion {
  id: string;
  document_id: string;
  code: string;
  title: string;
  doc_type: string;
  space_id: string;
  classification: string;
  owner_member_id: string | null;
  label: string;
  version_no: number;
  content_state: string;
  processing_state: string;
  index_state: string;
  processing_note: string | null;
  author_member_id: string | null;
  submitted_at: string | null;
  effective_from: string | null;
  bucket: LifecycleBucket;
  review_state: ReviewState | null;
  review_due_at: string | null;
  ai_readiness: string | null;
}

export interface Scope {
  asOf: string;
  today: string;
  governance: boolean;
  docs: DocRow[];
  docById: Map<string, DocRow>;
  versions: ScopeVersion[];
  hiddenNonCurrent: number;
  gate: Map<string, { reason: GateReason; version_id: string | null }>;
  reviewWindowDays: number;
}

const UNPUBLISHED = new Set<LifecycleBucket>(["draft", "pending_review", "ingestion_error", "approved", "rejected"]);

/** Trạng thái sẵn sàng AI theo lý do của cổng phục vụ. */
export function readinessOf(reason: GateReason | undefined, isCurrent: boolean, revoked: boolean): string {
  if (revoked) return "revoked";
  if (!isCurrent) return "not_current";
  switch (reason) {
    case "ok":
      return "ready";
    case "revoked":
      return "revoked";
    case "blocked":
      return "blocked";
    case "policy_denied":
      return "policy_denied";
    case "index_failed":
      return "index_failed";
    case "not_indexed":
      return "not_indexed";
    default:
      return "not_current";
  }
}

/** Nạp phạm vi số liệu của người xem tại thời điểm chốt. */
export async function loadScope(ctx: Ctx): Promise<Scope> {
  await activateDue(ctx);
  const asOf = ctx.nowIso();
  const today = ctx.today();
  const windowDays = Number(ctx.setting("review_window_days", 14));
  const governance = ctx.has("health.read");
  const docs = await visibleDocuments(ctx);
  const docById = new Map(docs.map((d) => [d.id, d]));
  const ids = docs.map((d) => d.id);
  const rows = ids.length
    ? await ctx.q<{ id: string; document_id: string; label: string; version_no: number; content_state: string; processing_state: string; index_state: string; processing_note: string | null; author_member_id: string | null; submitted_at: Date | null; effective_from: Date | null }>(
        "SELECT id, document_id, label, version_no, content_state, processing_state, index_state, processing_note, author_member_id, submitted_at, effective_from FROM document_versions WHERE document_id = ANY($1) ORDER BY document_id, version_no",
        [ids]
      )
    : [];
  const snap = await aclSnapshot(ctx);
  const levels = new Map([...snap.policies.values()].map((p) => [p.level, p.ai_allowed]));
  const gateRaw = await gateFor(asQ(ctx), docs, { ai: true, aiAllowedByLevel: levels });
  const gate = new Map([...gateRaw.entries()].map(([k, g]) => [k, { reason: g.reason, version_id: g.version_id }]));
  const seeCache = new Map<string, boolean>();
  const versions: ScopeVersion[] = [];
  let hidden = 0;
  for (const r of rows) {
    const d = docById.get(r.document_id)!;
    const bucket = lifecycleBucket(r);
    if (UNPUBLISHED.has(bucket) && !governance) {
      const key = `${d.id}|${r.author_member_id ?? ""}`;
      let ok = seeCache.get(key);
      if (ok === undefined) {
        ok = await canSeeNonCurrent(ctx, d, r.author_member_id);
        seeCache.set(key, ok);
      }
      if (!ok) {
        hidden++;
        continue;
      }
    }
    const isCurrent = bucket === "current";
    const g = gate.get(d.id);
    versions.push({
      id: r.id,
      document_id: d.id,
      code: d.code,
      title: d.title,
      doc_type: d.type,
      space_id: d.space_id,
      classification: d.classification,
      owner_member_id: d.owner_member_id,
      label: r.label,
      version_no: r.version_no,
      content_state: r.content_state,
      processing_state: r.processing_state,
      index_state: r.index_state,
      processing_note: r.processing_note,
      author_member_id: r.author_member_id,
      submitted_at: iso(r.submitted_at),
      effective_from: iso(r.effective_from),
      bucket,
      review_state: isCurrent ? reviewState(d.review_due_at, today, windowDays) : null,
      review_due_at: d.review_due_at ? String(d.review_due_at).slice(0, 10) : null,
      ai_readiness: isCurrent ? readinessOf(g?.reason, true, false) : bucket === "revoked" ? "revoked" : "not_current"
    });
  }
  return { asOf, today, governance, docs, docById, versions, hiddenNonCurrent: hidden, gate, reviewWindowDays: windowDays };
}

export const MAIN_BUCKETS: LifecycleBucket[] = ["current", "pending_review", "draft", "ingestion_error", "archived", "revoked"];

/** Đếm theo nhóm vòng đời (loại trừ nhau). Nhóm phụ (đã duyệt chưa hiệu lực, đã thay thế, bị từ chối) chỉ hiện khi > 0. */
export function bucketCounts(versions: ScopeVersion[]): { key: LifecycleBucket; label: string; tone: string; count: number }[] {
  const c = new Map<LifecycleBucket, number>();
  for (const v of versions) c.set(v.bucket, (c.get(v.bucket) ?? 0) + 1);
  const extra = (["approved", "superseded", "rejected"] as LifecycleBucket[]).filter((k) => (c.get(k) ?? 0) > 0);
  return [...MAIN_BUCKETS, ...extra].map((k) => ({ key: k, label: LIFECYCLE_BUCKET[k]?.label ?? k, tone: LIFECYCLE_BUCKET[k]?.tone ?? "neutral", count: c.get(k) ?? 0 }));
}

/** Tỷ lệ 0..1 có mẫu số; mẫu số 0 → null (Chưa có dữ liệu), không thay bằng 0. */
export function rate(n: number, d: number): number | null {
  return d > 0 ? Math.round((n / d) * 1000) / 1000 : null;
}

export function scopeLabel(ctx: Ctx, s: Scope): string {
  return s.governance ? `Theo quyền đọc của ${ctx.member.display_name} (có quyền xem chất lượng kho)` : `Theo quyền đọc của ${ctx.member.display_name}`;
}

export function scopeWarnings(s: Scope): string[] {
  const w: string[] = [];
  if (s.hiddenNonCurrent > 0) w.push(`${s.hiddenNonCurrent} phiên bản chưa phát hành của tài liệu bạn đọc được không được tính vì bạn không phải tác giả, chủ sở hữu hay người duyệt`);
  return w;
}

export async function serviceFlags(ctx: Ctx): Promise<Record<"ai_retrieval" | "connectors" | "traffic" | "exports", boolean>> {
  const q = asQ(ctx);
  return { ai_retrieval: await flagEnabled(q, "ai_retrieval"), connectors: await flagEnabled(q, "connectors"), traffic: await flagEnabled(q, "traffic"), exports: await flagEnabled(q, "exports") };
}

// ------------------------------------------------------------------ Việc của tôi (M02, M33)

export type WorkGroup = "approval" | "authoring" | "review" | "ingest" | "gap" | "reading" | "sop";

export interface WorkItem {
  id: string;
  kind: string;
  group: WorkGroup;
  title: string;
  detail: string;
  status_label: string;
  tone: "info" | "warning" | "danger" | "neutral" | "pending" | "success";
  due_at: string | null;
  href: string;
  actionable: boolean;
  priority: number;
  object: { type: string; id: string; code?: string | null; version?: string | null };
  people: { role: string; member: MemberLite | null }[];
  note?: string | null;
}

const GROUP_LABEL: Record<WorkGroup, string> = {
  approval: "Phê duyệt",
  authoring: "Biên soạn",
  review: "Rà soát",
  ingest: "Lỗi OCR / nhập liệu",
  gap: "Khoảng trống và phản hồi",
  reading: "Đợt đọc",
  sop: "Quy trình đang chạy"
};
export { GROUP_LABEL };

/** Hàng việc của chính người xem; chỉ việc có quyền (tài liệu đọc được) hoặc được giao đích danh. */
export async function myWork(ctx: Ctx, scope: Scope): Promise<{ items: WorkItem[]; members: Map<string, MemberLite> }> {
  const me = ctx.member.id;
  const items: WorkItem[] = [];
  const readable = scope.docById;

  // Phê duyệt: của tôi gửi đang chờ ai, và việc tôi phải duyệt
  const approvals = await ctx.q<{ id: string; code: string; object_type: string; object_id: string; version_id: string | null; title: string; requested_by: string; author_member_id: string | null; reviewers: string[]; state: string; due_at: Date | null; created_at: Date }>(
    "SELECT id, code, object_type, object_id, version_id, title, requested_by, author_member_id, reviewers, state, due_at, created_at FROM approvals WHERE state IN ('pending','changes_requested') AND (requested_by = $1 OR $1 = ANY(reviewers)) ORDER BY created_at",
    [me]
  );
  // Thông tin phiên bản cho duyệt (kể cả bản chờ duyệt không nằm trong phạm vi số liệu của nhân viên thường)
  const apVersionIds = approvals.map((a) => a.version_id).filter(Boolean) as string[];
  const apVersions = apVersionIds.length ? await ctx.q<{ id: string; document_id: string; label: string; content_state: string }>("SELECT id, document_id, label, content_state FROM document_versions WHERE id = ANY($1)", [apVersionIds]) : [];
  const apv = new Map(apVersions.map((v) => [v.id, v]));
  const people = new Set<string>();
  for (const a of approvals) {
    for (const r of a.reviewers) people.add(r);
    people.add(a.requested_by);
  }

  // Bản tôi là tác giả còn nháp / bị từ chối
  const myDrafts = readable.size ? await ctx.q<{ id: string; document_id: string; label: string; content_state: string; updated_at: Date }>("SELECT id, document_id, label, content_state, updated_at FROM document_versions WHERE author_member_id = $1 AND content_state IN ('draft','rejected') AND document_id = ANY($2)", [me, [...readable.keys()]]) : [];

  // Rà soát: tài liệu tôi là chủ sở hữu/người thay thế, bản hiện hành đến hạn/quá hạn
  const dueDocs = scope.versions.filter((v) => v.bucket === "current" && (v.review_state === "due" || v.review_state === "overdue")).filter((v) => {
    const d = readable.get(v.document_id)!;
    return d.owner_member_id === me || d.deputy_member_id === me;
  });
  const policies = await ctx.q<{ document_type: string; review_block_when_overdue: boolean }>("SELECT document_type, review_block_when_overdue FROM approval_policies");
  const blockOverdue = new Map(policies.map((p) => [p.document_type, p.review_block_when_overdue]));

  // Việc rà soát được giao (phản hồi, khoảng trống, đề nghị sửa, mâu thuẫn...)
  const tasks = await ctx.q<{ id: string; kind: string; object_id: string; title: string; due_at: Date | null; created_at: Date }>("SELECT id, kind, object_id, title, due_at, created_at FROM review_tasks WHERE assignee_member_id = $1 AND status = 'open' ORDER BY due_at NULLS LAST, created_at", [me]);
  const taskObjects = new Set(tasks.map((t) => t.object_id));

  // Nhập liệu bị chặn / cách ly mà tôi phụ trách
  const imports = await ctx.q<{ id: string; code: string; name: string; state: string; reason: string | null; document_id: string | null; updated_at: Date }>(
    "SELECT id, code, name, state, reason, document_id, updated_at FROM imports WHERE state IN ('blocked','quarantined','failed','review') AND (owner_member_id = $1 OR checker_member_id = $1 OR created_by = $1) ORDER BY updated_at DESC",
    [me]
  );
  const gapsOcr = imports.length ? await ctx.q<{ import_id: string; n: number; label: string }>("SELECT import_id, count(*)::int AS n, min(field_label) AS label FROM extraction_gaps WHERE status = 'open' AND import_id = ANY($1) GROUP BY import_id", [imports.map((i) => i.id)]) : [];
  const ocrBy = new Map(gapsOcr.map((g) => [g.import_id, g]));

  // Khoảng trống tri thức tôi sở hữu hoặc điều phối; phản hồi giao cho tôi
  const gaps = await ctx.q<{ id: string; code: string; title: string; status: string; owner_member_id: string | null; coordinator_member_id: string | null; updated_at: Date }>(
    "SELECT id, code, title, status, owner_member_id, coordinator_member_id, updated_at FROM knowledge_gaps WHERE status NOT IN ('resolved','rejected') AND (owner_member_id = $1 OR coordinator_member_id = $1) ORDER BY updated_at DESC",
    [me]
  );
  for (const g of gaps) {
    if (g.owner_member_id) people.add(g.owner_member_id);
  }
  const feedback = await ctx.q<{ id: string; code: string; question: string | null; rating: string; status: string; updated_at: Date }>("SELECT id, code, question, rating, status, updated_at FROM feedback WHERE owner_member_id = $1 AND status IN ('open','reviewing')", [me]);

  // Đợt đọc của tôi (chưa xác nhận)
  const reading = await ctx.q<{ id: string; code: string; title: string; document_id: string; version_id: string; due_at: Date | null }>(
    "SELECT a.id, a.code, a.title, a.document_id, a.version_id, a.due_at FROM reading_targets t JOIN reading_assignments a ON a.id = t.assignment_id WHERE t.member_id = $1 AND t.state = 'assigned' AND a.state = 'active' ORDER BY a.due_at NULLS LAST",
    [me]
  );
  // Lượt chạy SOP tôi phụ trách
  const runs = await ctx.q<{ id: string; code: string; current_step_id: string | null; state: string; started_at: Date }>("SELECT id, code, current_step_id, state, started_at FROM process_runs WHERE owner_member_id = $1 AND state IN ('running','waiting','created') ORDER BY started_at DESC", [me]);

  const owners = new Set<string>();
  for (const v of dueDocs) if (readable.get(v.document_id)!.owner_member_id) owners.add(readable.get(v.document_id)!.owner_member_id!);
  const members = await membersLite(ctx, [...people, ...owners, me]);

  for (const a of approvals) {
    const v = a.version_id ? apv.get(a.version_id) : null;
    const doc = v ? readable.get(v.document_id) : null;
    if (a.object_type === "document_version" && (!v || !doc)) continue; // tài liệu ngoài quyền đọc: không hiện
    const reviewerNames = a.reviewers.map((r) => lite(members, r)?.display_name ?? "người duyệt").join(", ");
    const mine = a.requested_by === me;
    const toMe = a.reviewers.includes(me) && a.state === "pending";
    if (toMe && ctx.has("approval.decide")) {
      items.push({
        id: `approval_todo:${a.id}`, kind: "approval_todo", group: "approval",
        title: `Duyệt ${doc ? `${doc.title} ${v!.label}` : a.title}`,
        detail: `${doc ? `${doc.code}/${v!.label}` : a.code} · ${lite(members, a.requested_by)?.display_name ?? "Người gửi"} gửi, chờ bạn quyết định`,
        status_label: "Chờ bạn duyệt", tone: "pending", due_at: iso(a.due_at), href: `/approvals?id=${a.id}`, actionable: true, priority: 10,
        object: { type: "approval", id: a.id, code: doc?.code ?? a.code, version: v?.label ?? null },
        people: [{ role: "Người soạn", member: lite(members, a.author_member_id ?? a.requested_by) }, { role: "Người duyệt", member: lite(members, me) }]
      });
    } else if (mine) {
      items.push({
        id: `approval_mine:${a.id}`, kind: "approval_mine", group: "approval",
        title: `Duyệt ${doc ? `${doc.title} ${v!.label}` : a.title}`,
        detail: a.state === "changes_requested" ? `${lite(members, a.requested_by)?.display_name ?? "Bạn"} · người duyệt yêu cầu sửa` : `${lite(members, a.requested_by)?.display_name ?? "Bạn"} · chờ ${reviewerNames} duyệt`,
        status_label: a.state === "changes_requested" ? "Cần sửa theo góp ý" : "Đang chờ người duyệt", tone: a.state === "changes_requested" ? "warning" : "pending",
        due_at: iso(a.due_at), href: doc ? `/documents/${doc.id}` : "/approvals", actionable: a.state === "changes_requested", priority: a.state === "changes_requested" ? 15 : 12,
        object: { type: "approval", id: a.id, code: doc?.code ?? a.code, version: v?.label ?? null },
        people: [{ role: "Biên soạn", member: lite(members, a.author_member_id ?? a.requested_by) }, ...a.reviewers.map((r) => ({ role: "Người duyệt", member: lite(members, r) }))]
      });
    }
  }

  for (const v of dueDocs) {
    const d = readable.get(v.document_id)!;
    const overdue = v.review_state === "overdue";
    const blocks = blockOverdue.get(d.type) === true;
    items.push({
      id: `review_due:${d.id}`, kind: "review_due", group: "review",
      title: `Rà soát ${d.title.charAt(0).toLowerCase()}${d.title.slice(1)}`,
      detail: `${d.code} · ${overdue ? "quá hạn" : "đến hạn"} ${v.review_due_at ? v.review_due_at.split("-").reverse().slice(0, 2).join("/") : ""}`.trim(),
      status_label: overdue ? "Quá hạn rà soát" : "Đến hạn rà soát", tone: overdue ? "danger" : "warning",
      due_at: v.review_due_at, href: `/documents/${d.id}`, actionable: true, priority: overdue ? 11 : 20,
      object: { type: "document", id: d.id, code: d.code, version: v.label },
      people: [{ role: "Rà soát", member: lite(members, d.owner_member_id) }],
      note: `Đến hạn rà soát là cảnh báo: ${v.label} vẫn ở trạng thái Hiện hành và KHÔNG tự thành đã duyệt. ${blocks ? "Chính sách loại tài liệu này chặn phục vụ khi quá hạn." : "Chính sách loại tài liệu này không chặn phục vụ khi quá hạn."}`
    });
  }

  for (const dv of myDrafts) {
    const d = readable.get(dv.document_id)!;
    if (approvals.some((a) => a.version_id === dv.id)) continue;
    items.push({
      id: `authoring:${dv.id}`, kind: "authoring", group: "authoring",
      title: `Tiếp tục biên soạn ${d.title} ${dv.label}`,
      detail: `${d.code}/${dv.label} · ${dv.content_state === "rejected" ? "bị từ chối, sửa trước khi gửi lại" : "bản nháp của bạn"}`,
      status_label: dv.content_state === "rejected" ? "Bị từ chối" : "Nháp", tone: dv.content_state === "rejected" ? "danger" : "neutral",
      due_at: null, href: `/documents/${d.id}/edit`, actionable: true, priority: 40,
      object: { type: "document_version", id: dv.id, code: d.code, version: dv.label }, people: [{ role: "Biên soạn", member: lite(members, me) }]
    });
  }

  for (const im of imports) {
    const ocr = ocrBy.get(im.id);
    const doc = im.document_id ? readable.get(im.document_id) : null;
    items.push({
      id: `import:${im.id}`, kind: "import_blocked", group: "ingest",
      title: ocr ? `Sửa lỗi OCR ${im.name.charAt(0).toLowerCase()}${im.name.slice(1)}` : im.state === "quarantined" ? `Xử lý tệp bị cách ly: ${im.name}` : `Xử lý lỗi nạp: ${im.name}`,
      detail: `${doc?.code ?? im.code} · ${im.state === "quarantined" ? "tệp bị cách ly, không phân tích" : "nhập liệu bị chặn"}${ocr ? ` · ${ocr.n} chỗ thiếu (${ocr.label})` : ""}`,
      status_label: im.state === "quarantined" ? "Cách ly" : "Đang chặn", tone: "danger",
      due_at: null, href: ocr ? `/imports/${im.id}/ocr` : `/imports?id=${im.id}`, actionable: true, priority: 21,
      object: { type: "import", id: im.id, code: im.code }, people: [{ role: "Kiểm tra", member: lite(members, me) }],
      note: ocr ? "Phần OCR không đọc được phải đánh dấu, không tự điền dữ kiện; tài liệu không được đánh dấu sẵn sàng khi còn lỗi." : null
    });
  }

  for (const g of gaps) {
    if (taskObjects.has(g.id)) continue;
    items.push({
      id: `gap:${g.id}`, kind: "gap", group: "gap",
      title: `Trả lời câu hỏi còn thiếu: ${g.title}`,
      detail: `${g.code} · ${g.status === "waiting_owner" ? `chờ ${lite(members, g.owner_member_id)?.display_name ?? "chủ sở hữu"}` : g.status === "insufficient_source" ? "chưa có nguồn" : "đang mở"}`,
      status_label: g.owner_member_id === me ? "Bạn là chủ sở hữu" : "Bạn điều phối", tone: "warning",
      due_at: null, href: `/feedback?gap=${g.id}`, actionable: true, priority: 30,
      object: { type: "knowledge_gap", id: g.id, code: g.code }, people: [{ role: "Chủ sở hữu", member: lite(members, g.owner_member_id) }]
    });
  }

  for (const t of tasks) {
    items.push({
      id: `task:${t.id}`, kind: `task_${t.kind}`, group: t.kind === "gap" ? "gap" : t.kind === "feedback" ? "gap" : "review",
      title: t.title, detail: `Việc rà soát được giao · ${t.kind === "feedback" ? "phản hồi AI" : t.kind === "change_request" ? "đề nghị chỉnh sửa" : t.kind === "conflict" ? "mâu thuẫn nguồn" : t.kind === "review_due" ? "đến hạn rà soát" : t.kind === "dna_verification" ? "xác minh DNA" : t.kind === "source_lost" ? "mất quyền nguồn" : "khoảng trống"}`,
      status_label: "Đang mở", tone: "info", due_at: iso(t.due_at),
      href: t.kind === "feedback" || t.kind === "gap" ? "/feedback" : t.kind === "conflict" ? "/dna" : "/library",
      actionable: true, priority: 32, object: { type: "review_task", id: t.id }, people: [{ role: "Người xử lý", member: lite(members, me) }]
    });
  }

  for (const f of feedback) {
    if (taskObjects.has(f.id)) continue;
    items.push({
      id: `feedback:${f.id}`, kind: "feedback", group: "gap", title: `Kiểm tra phản hồi ${f.code}`, detail: `${f.question ?? "Phản hồi về câu trả lời AI"} · không tự sửa nguồn`,
      status_label: f.status === "reviewing" ? "Đang kiểm tra" : "Mới", tone: "info", due_at: null, href: "/feedback", actionable: true, priority: 33,
      object: { type: "feedback", id: f.id, code: f.code }, people: [{ role: "Người xử lý", member: lite(members, me) }]
    });
  }

  for (const r of reading) {
    if (!readable.has(r.document_id)) continue;
    const d = readable.get(r.document_id)!;
    items.push({
      id: `reading:${r.id}`, kind: "reading", group: "reading", title: `Xác nhận đã đọc ${d.title}`, detail: `${r.code} · ${d.code} đúng phiên bản được giao · mở tài liệu chưa phải xác nhận`,
      status_label: "Chưa xác nhận", tone: "pending", due_at: iso(r.due_at), href: `/m/read/${r.id}`, actionable: true, priority: 25,
      object: { type: "reading_assignment", id: r.id, code: r.code }, people: []
    });
  }

  for (const r of runs) {
    items.push({
      id: `run:${r.id}`, kind: "run", group: "sop", title: `Tiếp tục lượt chạy ${r.code}`, detail: `Bước hiện tại: ${r.current_step_id ?? "chưa xác định"} · checklist không thay bằng chứng`,
      status_label: "Đang chạy", tone: "info", due_at: null, href: `/runs/${r.id}`, actionable: true, priority: 35,
      object: { type: "process_run", id: r.id, code: r.code }, people: []
    });
  }

  items.sort((a, b) => a.priority - b.priority || String(a.due_at ?? "9999").localeCompare(String(b.due_at ?? "9999")) || a.id.localeCompare(b.id));
  return { items, members };
}

/** Vai trò có quyền đọc nội dung tài liệu (doc.read) hay không (admin kỹ thuật: không). */
export function rolesCanRead(roles: string[]): boolean {
  return roles.some((r) => ROLES[r]?.permissions.includes("doc.read"));
}
