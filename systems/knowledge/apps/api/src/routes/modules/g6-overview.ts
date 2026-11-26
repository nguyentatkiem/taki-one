/**
 * G6 · điều hành: M01 Trung tâm tri thức (GET /dashboard), M02 Bàn làm việc của tôi (GET /my-work),
 * M30 Sức khỏe kho và rà soát (GET /health), M33 Tri thức trên di động (GET /m/home).
 * Số liệu tính từ DB theo quyền người xem + thời điểm chốt (lib/g6-scope). Tỷ lệ luôn kèm tử/mẫu số; thiếu dữ liệu → null + lý do.
 */
import type { FastifyInstance } from "fastify";
import { AI_READINESS, GAP_STATUS, REVIEW_STATE } from "@taki/contracts";
import { iso, sendOk } from "../../http";
import { lite, membersLite } from "../../lib/common";
import { bucketCounts, GROUP_LABEL, loadScope, myWork, rate, scopeLabel, scopeWarnings, serviceFlags, type Scope, type WorkItem } from "../../lib/g6-scope";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";

const dm = (d: string | null) => (d ? d.slice(0, 10).split("-").reverse().slice(0, 2).join("/") : "");

/** Bộ kiểm thử AI: số ca thật trong DB + lần chạy gần nhất (nếu có). Không ghi điểm khi chưa chạy (AC36). */
async function evalSummary(ctx: Ctx) {
  const ds = await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM eval_datasets");
  const cases = await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM eval_cases");
  const run = (await ctx.q<{ id: string; code: string; state: string; totals: Record<string, unknown> | null; started_at: Date; finished_at: Date | null }>("SELECT id, code, state, totals, started_at, finished_at FROM eval_runs ORDER BY started_at DESC LIMIT 1"))[0] ?? null;
  const totals = (run?.totals ?? null) as Record<string, any> | null;
  const passed = totals ? Number(totals.passed ?? totals.pass ?? NaN) : NaN;
  const total = totals ? Number(totals.total ?? totals.cases ?? NaN) : NaN;
  const measured = run?.state === "completed" && Number.isFinite(passed) && Number.isFinite(total) && total > 0;
  return {
    datasets: ds[0]?.n ?? 0,
    cases: cases[0]?.n ?? 0,
    state: run ? run.state : "not_run",
    last_run: run ? { id: run.id, code: run.code, state: run.state, started_at: iso(run.started_at), finished_at: iso(run.finished_at), totals } : null,
    passed: measured ? passed : null,
    total_measured: measured ? total : null,
    score: measured ? rate(passed, total) : null,
    gate_passed: measured && totals && "gate_passed" in totals ? Boolean(totals.gate_passed) : null,
    null_reason: measured ? null : run ? (run.state === "completed" ? "Lần chạy chưa ghi tổng kết đo được" : "Lần chạy chưa hoàn tất") : "Chưa chạy, chưa có điểm"
  };
}

function attentionOf(s: Scope, approvals: { title: string; detail: string; href: string }[], imports: Map<string, { id: string; gaps: number; label: string | null }>, flags: Record<string, boolean>, canRetention: boolean) {
  const out: { key: string; title: string; detail: string; tone: string; href: string }[] = [];
  for (const a of approvals) out.push({ key: `apr:${a.href}`, title: a.title, detail: a.detail, tone: "pending", href: a.href });
  for (const v of s.versions.filter((x) => x.bucket === "ingestion_error")) {
    const im = imports.get(v.document_id);
    out.push({ key: `ing:${v.id}`, title: `Tài liệu lỗi nạp ${v.code}`, detail: im?.gaps ? `${im.gaps} chỗ OCR cần kiểm tra thủ công (${im.label}); chưa sẵn sàng` : v.processing_note ?? "Xử lý lỗi; chưa sẵn sàng", tone: "danger", href: im ? `/imports/${im.id}/ocr` : "/imports" });
  }
  const revoked = s.versions.filter((x) => x.bucket === "revoked");
  if (revoked.length) out.push({ key: "revoked", title: revoked.length === 1 ? "Nguồn bị thu hồi" : `${revoked.length} nguồn bị thu hồi`, detail: `${revoked.map((r) => r.code).join(", ")} đã loại khỏi phục vụ AI và tìm kiếm`, tone: "danger", href: canRetention ? "/admin/permissions?tab=retention" : "/library" });
  for (const v of s.versions.filter((x) => x.bucket === "current" && (x.review_state === "due" || x.review_state === "overdue"))) {
    out.push({ key: `rev:${v.id}`, title: `${v.code} ${v.review_state === "overdue" ? "quá hạn" : "đến hạn"} rà soát`, detail: `Hạn ${dm(v.review_due_at)}; vẫn hiện hành, không tự thành đã duyệt`, tone: v.review_state === "overdue" ? "danger" : "warning", href: `/documents/${v.document_id}` });
  }
  for (const v of s.versions.filter((x) => x.bucket === "current" && x.ai_readiness && !["ready", "policy_denied"].includes(x.ai_readiness))) {
    out.push({ key: `ai:${v.id}`, title: `${v.code} hiện hành nhưng AI chưa sẵn sàng`, detail: AI_READINESS[v.ai_readiness!]?.label ?? v.ai_readiness!, tone: "warning", href: `/documents/${v.document_id}` });
  }
  if (!flags.ai_retrieval) out.unshift({ key: "flag_ai", title: "AI retrieval đang tắt theo runbook", detail: "Hỏi AI và gói agent không nhận nguồn cho tới khi mở lại", tone: "danger", href: "/admin/permissions?tab=ops" });
  return out;
}

export async function registerOverview(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/dashboard", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("dashboard.read");
    const s = await loadScope(ctx);
    const flags = await serviceFlags(ctx);
    const buckets = bucketCounts(s.versions);
    const count = (k: string) => buckets.find((b) => b.key === k)?.count ?? 0;
    const current = s.versions.filter((v) => v.bucket === "current");
    const aiReady = current.filter((v) => v.ai_readiness === "ready").length;
    const due = current.filter((v) => v.review_state === "due" || v.review_state === "overdue");
    const docsInScope = new Set(s.versions.map((v) => v.document_id)).size;
    // Duyệt đang chờ trong phạm vi số liệu
    const pendingIds = s.versions.filter((v) => v.bucket === "pending_review").map((v) => v.id);
    const pend = pendingIds.length ? await ctx.q<{ id: string; version_id: string; reviewers: string[] }>("SELECT id, version_id, reviewers FROM approvals WHERE state = 'pending' AND version_id = ANY($1) ORDER BY created_at", [pendingIds]) : [];
    const mem = await membersLite(ctx, pend.flatMap((p) => p.reviewers));
    const approvals = pend.map((p) => {
      const v = s.versions.find((x) => x.id === p.version_id)!;
      const names = p.reviewers.map((r) => { const m = lite(mem, r); return m ? `${m.display_name}${m.title ? ` (${m.title})` : ""}` : "người duyệt"; }).join(", ");
      return { title: `${v.title} ${v.label}`, detail: `Đang chờ ${names} duyệt; chưa dùng trả lời AI`, href: `/approvals?id=${p.id}` };
    });
    const ingDocs = s.versions.filter((v) => v.bucket === "ingestion_error").map((v) => v.document_id);
    const imps = ingDocs.length ? await ctx.q<{ id: string; document_id: string; gaps: number; label: string | null }>("SELECT i.id, i.document_id, (SELECT count(*)::int FROM extraction_gaps g WHERE g.import_id = i.id AND g.status = 'open') AS gaps, (SELECT min(field_label) FROM extraction_gaps g WHERE g.import_id = i.id AND g.status = 'open') AS label FROM imports i WHERE i.document_id = ANY($1)", [ingDocs]) : [];
    const impBy = new Map(imps.map((i) => [i.document_id, i]));
    const ev = await evalSummary(ctx);
    const attention = attentionOf(s, approvals, impBy, flags, ctx.has("retention.manage") || ctx.has("audit.read") || ctx.has("acl.inspect"));
    const data = {
      as_of: s.asOf,
      today: s.today,
      demo: ctx.tenant.is_demo,
      scope: { label: scopeLabel(ctx, s), governance: s.governance, readable_documents: s.docs.length, documents: docsInScope, versions: s.versions.length, hidden_unpublished: s.hiddenNonCurrent },
      lifecycle: { total: s.versions.length, documents: docsInScope, buckets, note: "Nhóm vòng đời loại trừ nhau; rà soát đến hạn là thuộc tính của bản hiện hành, không cộng thành nhóm riêng." },
      cards: {
        current: { count: count("current"), ai_ready: aiReady, hint: current.length ? (aiReady === current.length ? "Đã lập chỉ mục" : `${aiReady}/${current.length} đã lập chỉ mục, sẵn sàng AI`) : "Chưa có tài liệu hiện hành trong phạm vi" },
        pending_review: { count: count("pending_review"), hint: "Chưa dùng để trả lời AI" },
        review_due: { count: due.length, of_current: current.length, overdue: due.filter((d) => d.review_state === "overdue").length, codes: due.map((d) => d.code), hint: due.length ? `${due.map((d) => d.code).join(", ")} · trong ${current.length} hiện hành` : `Không có trong ${current.length} hiện hành` },
        eval: ev
      },
      attention: attention.slice(0, 5),
      attention_total: attention.length,
      path: [
        { step: 1, title: "Tiếp nhận", detail: "Tệp và nguồn có quyền", count: null, href: "/imports" },
        { step: 2, title: "Chuẩn hóa", detail: "Metadata, DNA, SOP", count: count("draft") + count("ingestion_error"), count_label: "bản nháp hoặc lỗi nạp", href: "/library" },
        { step: 3, title: "Duyệt & phát hành", detail: "Chủ sở hữu xác nhận", count: count("pending_review"), count_label: "bản chờ duyệt", href: "/approvals" },
        { step: 4, title: "Dùng & cải tiến", detail: "Nhân viên và AI có nguồn", count: aiReady, count_label: "bản sẵn sàng cho AI", href: "/search" }
      ],
      flags
    };
    return sendOk(reply, data, ctx.meta({ as_of: s.asOf, freshness: "fresh", completeness: "complete", warnings: [...scopeWarnings(s), ...(flags.ai_retrieval ? [] : ["AI retrieval đang tắt theo runbook"])] }));
  });

  app.get("/api/v1/my-work", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("dashboard.read");
    const s = await loadScope(ctx);
    const { items } = await myWork(ctx, s);
    const groups = (Object.keys(GROUP_LABEL) as (keyof typeof GROUP_LABEL)[]).map((g) => ({ key: g, label: GROUP_LABEL[g], count: items.filter((i) => i.group === g).length }));
    const priority = items.find((i) => i.actionable) ?? null;
    // Người chịu trách nhiệm: lấy từ chính các việc (không đoán)
    const pick = (kind: string, role: string) => items.find((i) => i.kind === kind)?.people.find((p) => p.role === role)?.member ?? null;
    const dnaDoc = s.docs.find((d) => d.type === "dna");
    const dnaOwner = dnaDoc?.owner_member_id ? lite(await membersLite(ctx, [dnaDoc.owner_member_id]), dnaDoc.owner_member_id) : null;
    const reviewersOfMine = items.find((i) => i.kind === "approval_mine")?.people.filter((p) => p.role === "Người duyệt").map((p) => p.member) ?? [];
    const responsibilities = [
      { role: "Biên soạn", member: pick("approval_mine", "Biên soạn") ?? pick("authoring", "Biên soạn"), note: null as string | null },
      { role: "Duyệt bản đang chờ", member: reviewersOfMine[0] ?? pick("approval_todo", "Người duyệt"), note: reviewersOfMine.length > 1 ? `và ${reviewersOfMine.length - 1} người khác` : null },
      { role: "Duyệt DNA", member: dnaOwner, note: dnaDoc ? `Chủ sở hữu ${dnaDoc.code}` : "Không có tài liệu DNA trong phạm vi" },
      { role: "Rà soát", member: pick("review_due", "Rà soát"), note: "Chủ sở hữu tài liệu đến hạn" }
    ];
    const data = {
      as_of: s.asOf,
      counts: {
        total: items.length,
        actionable: items.filter((i) => i.actionable).length,
        to_approve: items.filter((i) => i.kind === "approval_todo").length,
        review_due: items.filter((i) => i.kind === "review_due").length,
        review_due_codes: items.filter((i) => i.kind === "review_due").map((i) => i.object.code),
        gaps: items.filter((i) => i.kind === "gap" || i.kind === "task_gap").length,
        waiting_on_others: items.filter((i) => i.kind === "approval_mine" && !i.actionable).length
      },
      groups,
      items,
      priority_item_id: priority?.id ?? null,
      responsibilities,
      note: "Hàng chờ chỉ gồm việc bạn có quyền; hạn rà soát không tự biến tài liệu thành đã duyệt."
    };
    return sendOk(reply, data, ctx.meta({ as_of: s.asOf, freshness: "fresh", completeness: "complete" }));
  });

  app.get("/api/v1/health/repository", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("health.read");
    const s = await loadScope(ctx);
    const total = s.versions.length;
    const docIds = [...new Set(s.versions.map((v) => v.document_id))];
    const docs = docIds.map((id) => s.docById.get(id)!);
    const current = s.versions.filter((v) => v.bucket === "current");
    const aiReady = current.filter((v) => v.ai_readiness === "ready");
    const due = current.filter((v) => v.review_state === "due" || v.review_state === "overdue");
    const pending = s.versions.filter((v) => v.bucket === "pending_review");
    const ingest = s.versions.filter((v) => v.bucket === "ingestion_error");
    // Chủ sở hữu: chưa gán hoặc không còn hoạt động
    const owners = await membersLite(ctx, docs.map((d) => d.owner_member_id));
    const noOwner = docs.filter((d) => !d.owner_member_id || owners.get(d.owner_member_id)?.status !== "active");
    // Trùng: gợi ý trùng gắn với tài liệu trong phạm vi
    const dups = await ctx.q<{ id: string; code: string; status: string; candidate_document_id: string | null }>("SELECT id, code, status, candidate_document_id FROM duplicate_candidates");
    const dupScoped = dups.filter((d) => (d.candidate_document_id ? s.docById.has(d.candidate_document_id) : ctx.has("duplicate.resolve")));
    const dupOpen = dupScoped.filter((d) => d.status === "open");
    // Lỗi OCR: chỗ thiếu của phiên bản thuộc tài liệu trong phạm vi
    const verIds = s.versions.map((v) => v.id);
    const gapsOcr = verIds.length ? await ctx.q<{ id: string; version_id: string; status: string; field_label: string }>("SELECT id, version_id, status, field_label FROM extraction_gaps WHERE version_id = ANY($1)", [verIds]) : [];
    const ocrOpen = gapsOcr.filter((g) => g.status === "open");
    // Câu hỏi chưa trả lời (khoảng trống tri thức)
    const kgaps = await ctx.q<{ id: string; code: string; title: string; status: string; owner_member_id: string | null }>("SELECT id, code, title, status, owner_member_id FROM knowledge_gaps ORDER BY code");
    const kgOpen = kgaps.filter((g) => !["resolved", "rejected"].includes(g.status));
    // Thời gian duyệt: lượt duyệt đã quyết định của phiên bản trong phạm vi
    const decided = verIds.length ? await ctx.q<{ id: string; created_at: Date; decided_at: Date }>("SELECT id, created_at, decided_at FROM approvals WHERE object_type = 'document_version' AND decided_at IS NOT NULL AND state IN ('approved','rejected','changes_requested') AND version_id = ANY($1)", [verIds]) : [];
    const hours = decided.map((a) => (new Date(a.decided_at).getTime() - new Date(a.created_at).getTime()) / 3_600_000).filter((h) => h >= 0).sort((a, b) => a - b);
    const avg = hours.length ? Math.round((hours.reduce((a, b) => a + b, 0) / hours.length) * 10) / 10 : null;
    const median = hours.length ? Math.round((hours.length % 2 ? hours[(hours.length - 1) / 2] : (hours[hours.length / 2 - 1] + hours[hours.length / 2]) / 2) * 10) / 10 : null;
    // Lượt dùng (30 ngày): lượt xem KHÔNG chứng minh nội dung đúng
    const since = new Date(ctx.now().getTime() - 30 * 86_400_000).toISOString();
    const views = docIds.length ? await ctx.q<{ document_id: string; n: number; viewers: number }>("SELECT document_id, count(*)::int AS n, count(DISTINCT member_id)::int AS viewers FROM view_events WHERE document_id = ANY($1) AND occurred_at >= $2 GROUP BY document_id ORDER BY n DESC", [docIds, since]) : [];
    const freshness = { not_due: 0, due: 0, overdue: 0, unknown: 0 } as Record<string, number>;
    for (const v of current) freshness[v.review_state ?? "unknown"] = (freshness[v.review_state ?? "unknown"] ?? 0) + 1;
    const metric = (key: string, label: string, n: number, d: number, unit: string, items: string[], note: string | null = null, nullReason = "Không có bản ghi trong phạm vi để làm mẫu số") => ({ key, label, numerator: n, denominator: d, unit, ratio: rate(n, d), items, note, null_reason: d > 0 ? null : nullReason });
    const metrics = [
      metric("current_ai_ready", "Hiện hành và chỉ mục sẵn sàng", aiReady.length, total, "phiên bản", aiReady.map((v) => v.code), "Chỉ bản hiện hành có thế hệ chỉ mục đang phục vụ mới cấp cho AI"),
      metric("review_due", "Cần rà soát trong nhóm hiện hành", due.length, current.length, "tài liệu", due.map((v) => v.code), "Thuộc tính chồng lấp của bản hiện hành; không cộng thêm vào tổng"),
      metric("pending_review", "Chờ duyệt", pending.length, total, "phiên bản", pending.map((v) => `${v.code}/${v.label}`), "Chưa dùng để trả lời AI"),
      metric("ingestion_error", "Lỗi nhập liệu", ingest.length, total, "phiên bản", ingest.map((v) => v.code)),
      metric("no_owner", "Chưa có chủ sở hữu hoạt động", noOwner.length, docs.length, "tài liệu", noOwner.map((d) => d.code)),
      metric("duplicates_open", "Gợi ý trùng chờ xử lý", dupOpen.length, dupScoped.length, "gợi ý", dupOpen.map((d) => d.code), "Cùng hash chưa đủ để gộp quyền"),
      metric("ocr_open", "Chỗ thiếu OCR chưa xử lý", ocrOpen.length, gapsOcr.length, "chỗ thiếu", [...new Set(ocrOpen.map((g) => s.versions.find((v) => v.id === g.version_id)?.code ?? ""))].filter(Boolean), "Không tự điền dữ kiện", "Không có chỗ thiếu OCR nào trong phạm vi"),
      metric("gaps_open", "Câu hỏi chưa trả lời", kgOpen.length, kgaps.length, "câu hỏi", kgOpen.map((g) => g.code), null, "Chưa ghi nhận khoảng trống tri thức nào")
    ];
    const reviewQueue = [
      ...due.map((v) => ({ document_id: v.document_id, code: v.code, title: v.title, reason: v.review_state as string, reason_label: REVIEW_STATE[v.review_state!]?.label ?? "", detail: `Hạn ${dm(v.review_due_at)} · ${v.label} vẫn hiện hành`, href: `/documents/${v.document_id}` })),
      ...ingest.map((v) => ({ document_id: v.document_id, code: v.code, title: v.title, reason: "ingestion_error", reason_label: "Lỗi nhập liệu", detail: v.processing_note ?? "Cần kiểm tra thủ công", href: "/imports" })),
      ...noOwner.map((d) => ({ document_id: d.id, code: d.code, title: d.title, reason: "no_owner", reason_label: "Chưa có chủ sở hữu", detail: "Cần gán chủ sở hữu và người thay thế", href: `/documents/${d.id}` })),
      ...current.filter((v) => v.ai_readiness === "index_failed" || v.ai_readiness === "not_indexed").map((v) => ({ document_id: v.document_id, code: v.code, title: v.title, reason: v.ai_readiness as string, reason_label: AI_READINESS[v.ai_readiness!]?.label ?? "", detail: "Bản hiện hành chưa có chỉ mục phục vụ; không dùng bản cũ", href: `/documents/${v.document_id}` }))
    ];
    const data = {
      as_of: s.asOf,
      demo: ctx.tenant.is_demo,
      scope: { label: scopeLabel(ctx, s), governance: s.governance, documents: docs.length, versions: total },
      totals: { versions: total, documents: docs.length, current: current.length },
      metrics,
      freshness: { ...freshness, of_current: current.length, labels: REVIEW_STATE },
      approval_time: { decided: hours.length, avg_hours: avg, median_hours: median, null_reason: hours.length ? null : "Chưa có lượt duyệt đã quyết định trong phạm vi" },
      usage: { window_days: 30, views: views.reduce((a, b) => a + b.n, 0), by_document: views.map((v) => ({ document_id: v.document_id, code: s.docById.get(v.document_id)?.code ?? "", title: s.docById.get(v.document_id)?.title ?? "", views: v.n, viewers: v.viewers })), note: "Lượt xem cao không chứng minh nội dung đúng; mở tài liệu khác với xác nhận đã đọc." },
      review_queue: reviewQueue,
      gaps: kgOpen.map((g) => ({ id: g.id, code: g.code, title: g.title, status: g.status, status_label: GAP_STATUS[g.status]?.label ?? g.status })),
      note: `Tổng ${total} phiên bản thuộc ${docs.length} tài liệu trong phạm vi. Rà soát đến hạn là thuộc tính của bản hiện hành, không cộng thêm vào tổng.`
    };
    return sendOk(reply, data, ctx.meta({ as_of: s.asOf, freshness: "fresh", completeness: "complete", warnings: scopeWarnings(s) }));
  });

  /** M33: màn chính trên điện thoại. Cùng quyền và nguồn dữ liệu với máy tính (không có kho riêng). */
  app.get("/api/v1/m/home", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("dashboard.read");
    const s = await loadScope(ctx);
    const currentByDoc = new Map(s.versions.filter((v) => v.bucket === "current").map((v) => [v.document_id, v]));
    const spaces = new Map((await ctx.q<{ id: string; name: string }>("SELECT id, name FROM spaces")).map((x) => [x.id, x.name]));
    const viewed = currentByDoc.size ? await ctx.q<{ document_id: string; at: Date }>("SELECT document_id, max(occurred_at) AS at FROM view_events WHERE member_id = $1 AND document_id = ANY($2) GROUP BY document_id ORDER BY max(occurred_at) DESC LIMIT 6", [ctx.member.id, [...currentByDoc.keys()]]) : [];
    const recent: { document_id: string; code: string; title: string; version_label: string; space_name: string; classification: string; reason: string; at: string | null; ai_readiness: string | null }[] = [];
    const push = (docId: string, reason: string, at: string | null) => {
      const v = currentByDoc.get(docId);
      if (!v || recent.some((r) => r.document_id === docId)) return;
      recent.push({ document_id: docId, code: v.code, title: v.title, version_label: v.label, space_name: spaces.get(v.space_id) ?? "", classification: v.classification, reason, at, ai_readiness: v.ai_readiness });
    };
    for (const r of viewed) push(r.document_id, "Bạn đã mở", iso(r.at));
    for (const v of [...currentByDoc.values()].sort((a, b) => String(b.effective_from ?? "").localeCompare(String(a.effective_from ?? "")))) {
      if (recent.length >= 4) break;
      push(v.document_id, "Mới hiệu lực", v.effective_from);
    }
    const { items } = await myWork(ctx, s);
    const cols = await ctx.q<{ id: string; name: string; space_id: string; audience_label: string | null }>("SELECT id, name, space_id, audience_label FROM collections ORDER BY name");
    const colItems = await ctx.q<{ collection_id: string; document_id: string }>("SELECT collection_id, document_id FROM collection_items");
    const collections = cols
      .map((c) => ({ id: c.id, name: c.name, audience_label: c.audience_label, documents_in_scope: colItems.filter((i) => i.collection_id === c.id && s.docById.has(i.document_id)).length }))
      .filter((c) => c.documents_in_scope > 0);
    const data = {
      as_of: s.asOf,
      demo: ctx.tenant.is_demo,
      recent: recent.slice(0, 4),
      work: { total: items.length, items: items.slice(0, 3).map((i: WorkItem) => ({ id: i.id, title: i.title, detail: i.detail, status_label: i.status_label, tone: i.tone, href: i.href, due_at: i.due_at })) },
      collections,
      note: "Tìm kiếm và hỏi AI trên tài liệu bạn được phép sử dụng. Điện thoại dùng cùng quyền và nguồn dữ liệu với máy tính."
    };
    return sendOk(reply, data, ctx.meta({ as_of: s.asOf, freshness: "fresh", completeness: "complete" }));
  });
}
