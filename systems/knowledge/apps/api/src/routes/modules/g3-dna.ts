/**
 * G3 · M14 DNA doanh nghiệp, M15 Bộ câu hỏi nạp DNA, M16 Hồ sơ DNA và bằng chứng (đặc tả mục 6, 21, 22; AC20, AC22).
 * - Đọc DNA cần dna.read. Nguồn của tuyên bố chỉ hiện tên khi người xem đọc được tài liệu nguồn (lib/access), nếu không bị che.
 * - Câu trả lời phỏng vấn là NHÁP (dna.contribute). "AI chuẩn hoá" tất định tạo tuyên bố Chờ xác minh, KHÔNG tự xác nhận (AC20).
 * - Xác nhận cần dna.verify + xác thực lại + nguồn hoặc bằng chứng (CHECK ở DB là chốt chặn cuối); người tạo không tự xác nhận.
 * - Hai tuyên bố cùng trường, tầng, phạm vi mà khác nội dung → cả hai chuyển Mâu thuẫn + mở/giữ knowledge_conflicts có chủ sở hữu;
 *   không chọn bản mới hơn (AC22). Thay thế chỉ khi tuyên bố mới khai báo rõ supersedes_id.
 * - Đề nghị cập nhật không sửa tuyên bố; kèm xem trước ảnh hưởng tới SOP, mẫu nội dung, gói agent (không sửa hàng loạt).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zClassification, zDate, zExpectedVersion, zId, zReason, type Tone } from "@taki/contracts";
import { addDays, assertTransition, fold, newId } from "@taki/domain";
import type { ServerDeps } from "../../server";
import { pageOf, sendOk, iso } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, lite, membersLite, type MemberLite } from "../../lib/common";
import { nextCode } from "../../lib/serving";
import { notify } from "../../lib/notify";
import { policyFor } from "../../lib/approvals";
import {
  CHANGE_REQUEST_STATUS, MASKED_SOURCE, UNCONFIRMED, asQ, canSeeStatement, canUseDocContent, descendantLayerIds, docAccess, dnaVerifiers, isLockedField, loadRefs, loadStatement, loadStatements,
  normalizeClaim, pillarCompleteness, pillarState, resolveAnchor, same, statementViews, statusOf, type DnaRefs, type SourceView, type StatementRow, type StatementView
} from "../../lib/g3-dna";
import { conflictViews, linkedStatements, loadConflicts, openOrJoinConflict } from "./g3-conflicts";
import type { Ctx } from "../../context";

// ------------------------------------------------------------------ câu trả lời phỏng vấn

interface AnswerRow { id: string; question_id: string; answer: string; evidence: string | null; source_document_id: string | null; source_version_id: string | null; source_anchor_id: string | null; answered_by: string; verifier_member_id: string | null; status: string; statement_id: string | null; created_at: Date | string; updated_at: Date | string; version: number }
const ANSWER_COLUMNS = "id, question_id, answer, evidence, source_document_id, source_version_id, source_anchor_id, answered_by, verifier_member_id, status, statement_id, created_at, updated_at, version";
const ANSWER_STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "Nháp", tone: "neutral" },
  pending_verification: { label: "Chờ xác minh", tone: "pending" },
  verified: { label: "Đã xác nhận", tone: "success" },
  rejected: { label: "Bị từ chối", tone: "danger" }
};

function canSeeAnswer(ctx: Ctx, a: Pick<AnswerRow, "answered_by" | "verifier_member_id">): boolean {
  return a.answered_by === ctx.member.id || a.verifier_member_id === ctx.member.id || ctx.has("dna.verify") || ctx.has("dna.manage");
}

async function sourceViews(ctx: Ctx, refs: { document_id: string | null; version_id: string | null; anchor_id: string | null }[]): Promise<(SourceView | null)[]> {
  const access = await docAccess(ctx);
  const vIds = refs.filter((r) => r.document_id && access.readable.has(r.document_id) && r.version_id).map((r) => r.version_id as string);
  const aIds = refs.filter((r) => r.document_id && access.readable.has(r.document_id) && r.anchor_id).map((r) => r.anchor_id as string);
  const versions = new Map((vIds.length ? await ctx.q<{ id: string; label: string; content_state: string; effective_from: Date | null; effective_to: Date | null }>("SELECT id, label, content_state, effective_from, effective_to FROM document_versions WHERE id = ANY($1)", [vIds]) : []).map((v) => [v.id, v]));
  const anchors = new Map((aIds.length ? await ctx.q<{ id: string; section_path: string }>("SELECT id, section_path FROM citation_anchors WHERE id = ANY($1)", [aIds]) : []).map((a) => [a.id, a]));
  return refs.map((r) => {
    if (!r.document_id) return null;
    const d = access.readable.get(r.document_id);
    if (!d) return { visible: false, label: MASKED_SOURCE };
    const v = r.version_id ? versions.get(r.version_id) : undefined;
    const a = r.anchor_id ? anchors.get(r.anchor_id) : undefined;
    return { visible: true, document_id: d.id, document_code: d.code, document_title: d.title, version_id: r.version_id, version_label: v?.label ?? null, version_state: v?.content_state ?? null, version_effective_from: v?.effective_from ? iso(v.effective_from) : null, version_effective_to: v?.effective_to ? iso(v.effective_to) : null, anchor_id: r.anchor_id, section: a?.section_path ?? null, label: `${d.code}${a ? ` ${a.section_path}` : ""}${v ? ` · ${v.label}` : ""}`, stale: Boolean(v && v.content_state !== "current") };
  });
}

async function answerViews(ctx: Ctx, rows: AnswerRow[]) {
  const visible = rows.filter((a) => canSeeAnswer(ctx, a));
  const srcs = await sourceViews(ctx, visible.map((a) => ({ document_id: a.source_document_id, version_id: a.source_version_id, anchor_id: a.source_anchor_id })));
  const mem = await membersLite(ctx, visible.flatMap((a) => [a.answered_by, a.verifier_member_id]));
  const stIds = visible.map((a) => a.statement_id).filter(Boolean) as string[];
  const sts = new Map((stIds.length ? await ctx.q<{ id: string; code: string; status: string }>("SELECT id, code, status FROM dna_statements WHERE id = ANY($1)", [stIds]) : []).map((s) => [s.id, s]));
  return visible.map((a, i) => {
    const src = srcs[i];
    const masked = Boolean(src && !src.visible && a.evidence);
    const st = a.statement_id ? sts.get(a.statement_id) : undefined;
    return {
      id: a.id,
      question_id: a.question_id,
      answer: a.answer,
      evidence: masked ? null : a.evidence,
      evidence_masked: masked,
      source: src,
      answered_by: lite(mem, a.answered_by),
      verifier: lite(mem, a.verifier_member_id),
      status: { key: a.status, ...(ANSWER_STATUS[a.status] ?? { label: a.status, tone: "neutral" as Tone }) },
      statement: st ? { id: st.id, code: st.code, status: statusOf(st.status) } : null,
      created_at: iso(a.created_at),
      updated_at: iso(a.updated_at),
      version: Number(a.version),
      can_edit: a.status === "draft" && a.answered_by === ctx.member.id && ctx.has("dna.contribute"),
      can_normalize: a.status === "draft" && !a.statement_id && ctx.has("dna.contribute") && (a.answered_by === ctx.member.id || ctx.has("dna.manage"))
    };
  });
}

async function loadAnswer(ctx: Ctx, id: string): Promise<AnswerRow> {
  const a = (await ctx.q<AnswerRow>(`SELECT ${ANSWER_COLUMNS} FROM dna_answers WHERE id = $1`, [id]))[0];
  if (!a || !canSeeAnswer(ctx, a)) throw new DomainError("NOT_FOUND");
  return a;
}

async function assertVerifier(ctx: Ctx, memberId: string | null | undefined) {
  if (!memberId) return;
  const ok = (await dnaVerifiers(ctx)).includes(memberId);
  if (!ok) throw new DomainError("VALIDATION_FAILED", "Người xác nhận phải có quyền xác nhận DNA", { fieldErrors: { verifier_member_id: "Chọn chủ sở hữu DNA" } });
}

// ------------------------------------------------------------------ hành động trên tuyên bố (UI khoá nút; máy chủ kiểm lại)

type Allow = { allowed: boolean; reason: string | null };
const allow = (ok: boolean, reason: string): Allow => ({ allowed: ok, reason: ok ? null : reason });

function verificationMissing(s: Pick<StatementRow, "source_version_id" | "evidence">): { key: string; label: string }[] {
  return s.source_version_id || s.evidence ? [] : [{ key: "source", label: "Chưa có nguồn hoặc bằng chứng" }];
}

function statementActions(ctx: Ctx, s: StatementRow, answerers: string[]): Record<string, Allow> {
  const pending = s.status === "pending_verification";
  const editable = s.status === "draft" || pending;
  const contributor = ctx.has("dna.contribute") || ctx.has("dna.manage") || ctx.has("dna.verify");
  const self = s.created_by === ctx.member.id || answerers.includes(ctx.member.id);
  let verifyReason = "";
  if (!ctx.has("dna.verify")) verifyReason = "Cần vai trò chủ sở hữu DNA (quyền xác nhận)";
  else if (s.status === "conflict") verifyReason = "Đang mâu thuẫn: xử lý ở hàng mâu thuẫn";
  else if (!pending) verifyReason = `Trạng thái ${statusOf(s.status).label}: chỉ xác nhận tuyên bố Chờ xác minh`;
  else if (verificationMissing(s).length) verifyReason = "Chưa có nguồn hoặc bằng chứng";
  else if (self) verifyReason = "Người tạo hoặc người trả lời không tự xác nhận";
  return {
    verify: allow(!verifyReason, verifyReason),
    reject: allow(ctx.has("dna.verify") && editable, ctx.has("dna.verify") ? "Chỉ từ chối tuyên bố nháp hoặc Chờ xác minh" : "Cần quyền xác nhận DNA"),
    add_evidence: allow(contributor && editable, contributor ? "Chỉ bổ sung bằng chứng cho tuyên bố chưa xác nhận" : "Cần quyền góp DNA"),
    change_request: allow(ctx.has("dna.read") && ["verified", "pending_verification", "conflict"].includes(s.status), "Tuyên bố đã ngừng dùng hoặc bị từ chối"),
    report_conflict: allow(contributor && ["verified", "pending_verification"].includes(s.status), contributor ? "Chỉ báo mâu thuẫn cho tuyên bố hiện hành hoặc chờ xác minh" : "Cần quyền góp DNA")
  };
}

// ------------------------------------------------------------------ xem trước ảnh hưởng (không sửa hàng loạt)

export interface ImpactItem { kind: "sop" | "template" | "bundle" | "override"; id: string; code: string; title: string; state_label: string; reasons: string[]; link: string | null }

export async function computeImpact(ctx: Ctx, s: StatementRow, refs: DnaRefs): Promise<{ groups: { key: string; label: string; items: ImpactItem[] }[]; total: number }> {
  const access = await docAccess(ctx);
  const layers = [...refs.layers.values()];
  const layer = s.layer_id ? refs.layers.get(s.layer_id) : undefined;
  const field = s.field_key ? refs.fields.get(s.field_key) : undefined;
  const src = s.source_document_id ? access.readable.get(s.source_document_id) : undefined;
  const tokens = [s.code, src?.code].filter(Boolean) as string[];
  const descendants = new Set(layer ? descendantLayerIds(layers, layer.id) : []);
  // Phạm vi theo tầng: công ty/thương hiệu = toàn công ty; phòng ban = đơn vị đó; agent = chỉ agent đó
  let orgScope: Set<string> | null = null;
  let agentScope: Set<string> | null = null;
  const agents = await ctx.q<{ id: string; name: string; org_unit_id: string | null }>("SELECT id, name, org_unit_id FROM agents");
  if (layer?.level === "department") {
    orgScope = new Set(layer.org_unit_id ? [layer.org_unit_id] : []);
    agentScope = new Set(agents.filter((a) => a.org_unit_id && orgScope!.has(a.org_unit_id)).map((a) => a.id));
  } else if (layer?.level === "agent_purpose") {
    orgScope = new Set();
    agentScope = new Set(layer.agent_id ? [layer.agent_id] : []);
  }
  const inOrg = (org: string | null) => orgScope === null || Boolean(org && orgScope.has(org));
  const inAgent = (a: string) => agentScope === null || agentScope.has(a);
  const fieldText = field ? `trường "${field.label}"` : null;
  // SOP (mọi phiên bản còn dùng hoặc đang soạn) trong tài liệu người xem đọc được
  const sops = await ctx.q<{ id: string; code: string; version_label: string; title: string; state: string; document_id: string; version_id: string; definition: unknown }>("SELECT id, code, version_label, title, state, document_id, version_id, definition FROM sop_definitions WHERE state IN ('draft','in_review','current') ORDER BY code, version_label");
  const docVersionIds = new Set<string>(sops.map((x) => x.version_id));
  const templates = [...access.readable.values()].filter((d) => ["knowledge", "faq", "checklist", "policy"].includes(d.type) && d.id !== s.source_document_id && d.lifecycle === "active" && !d.serving_blocked_reason);
  const templateUsable: typeof templates = [];
  for (const d of templates) if (await canUseDocContent(ctx, d)) templateUsable.push(d);
  const latest = templateUsable.length ? await ctx.q<{ id: string; document_id: string; version_no: number }>("SELECT id, document_id, version_no FROM document_versions WHERE document_id = ANY($1) ORDER BY document_id, version_no DESC", [templateUsable.map((d) => d.id)]) : [];
  const templateVersion = new Map<string, string>();
  for (const d of templateUsable) templateVersion.set(d.id, d.current_version_id ?? latest.find((v) => v.document_id === d.id)?.id ?? "");
  for (const v of templateVersion.values()) if (v) docVersionIds.add(v);
  const contents = new Map((docVersionIds.size ? await ctx.q<{ id: string; content: string; label: string; content_state: string }>("SELECT id, content, label, content_state FROM document_versions WHERE id = ANY($1)", [[...docVersionIds]]) : []).map((v) => [v.id, v]));
  const mentions = (text: string) => tokens.filter((t) => text.includes(t)).map((t) => (t === s.code ? `Nhắc trực tiếp mã ${t}` : `Tham chiếu nguồn ${t}`));

  const sopItems: ImpactItem[] = [];
  for (const sd of sops) {
    const d = access.readable.get(sd.document_id);
    if (!d || d.id === s.source_document_id) continue;
    const reasons = mentions(`${JSON.stringify(sd.definition)}\n${contents.get(sd.version_id)?.content ?? ""}`);
    if (fieldText && inOrg(d.org_unit_id)) reasons.push(`Kế thừa ${fieldText} từ tầng ${layer?.name ?? "công ty"}`);
    else if (!s.field_key && s.pillar === "operations" && inOrg(d.org_unit_id)) reasons.push("Nguyên tắc vận hành áp cho SOP trong phạm vi");
    if (reasons.length) sopItems.push({ kind: "sop", id: sd.id, code: `${sd.code} ${sd.version_label}`, title: sd.title, state_label: sd.state === "current" ? "Hiện hành" : sd.state === "in_review" ? "Chờ duyệt" : "Nháp", reasons, link: `/documents/${sd.document_id}` });
  }
  // Mẫu nội dung: tài liệu tham chiếu tuyên bố/nguồn, hoặc thuộc phòng ban đang bổ sung cùng trường
  const deptWithOverride = new Set<string>();
  if (field) {
    const ovs = await ctx.q<{ layer_id: string }>("SELECT layer_id FROM dna_overrides WHERE field_key = $1 AND status = 'active'", [field.key]);
    for (const o of ovs) {
      const l = refs.layers.get(o.layer_id);
      if (l && l.level === "department" && descendants.has(l.id) && l.org_unit_id) deptWithOverride.add(l.org_unit_id);
    }
  }
  const tplItems: ImpactItem[] = [];
  for (const d of templateUsable) {
    const vid = templateVersion.get(d.id);
    const v = vid ? contents.get(vid) : undefined;
    const reasons = v ? mentions(v.content) : [];
    if (d.org_unit_id && deptWithOverride.has(d.org_unit_id)) reasons.push(`Phòng ban của tài liệu đang bổ sung ${fieldText}`);
    if (reasons.length) tplItems.push({ kind: "template", id: d.id, code: d.code, title: d.title, state_label: v ? (v.content_state === "current" ? "Hiện hành" : `Bản ${v.label} chưa hiện hành`) : "Chưa có bản", reasons, link: `/documents/${d.id}` });
  }
  // Gói tri thức cho agent: chỉ hiện gói mà người xem đọc được mọi nguồn (hoặc có quyền quản lý gói)
  const bundles = await ctx.q<{ id: string; code: string; purpose: string; state: string; agent_id: string; sources: { document_id: string }[] | null }>("SELECT b.id, b.code, b.purpose, b.state, b.agent_id, bv.sources FROM knowledge_bundles b LEFT JOIN bundle_versions bv ON bv.bundle_id = b.id AND bv.version_no = b.current_version_no WHERE b.state <> 'retired' ORDER BY b.code");
  const agentName = new Map(agents.map((a) => [a.id, a.name]));
  const bundleItems: ImpactItem[] = [];
  for (const b of bundles) {
    const srcDocs = (b.sources ?? []).map((x) => x.document_id);
    if (!ctx.has("bundle.manage") && !srcDocs.every((id) => access.readable.has(id))) continue;
    const reasons: string[] = [];
    if (src && srcDocs.includes(src.id)) reasons.push(`Gói dùng nguồn ${src.code}`);
    if (fieldText && inAgent(b.agent_id)) reasons.push(`Agent ${agentName.get(b.agent_id) ?? b.agent_id} kế thừa ${fieldText}`);
    else if (!s.field_key && s.pillar === "governance" && inAgent(b.agent_id)) reasons.push("Giới hạn AI áp cho agent trong phạm vi");
    const st = b.state === "active" ? "Đang hoạt động" : b.state === "draft" ? "Bản nháp" : b.state === "review" ? "Chờ duyệt" : b.state === "suspended" ? "Tạm dừng" : b.state;
    if (reasons.length) bundleItems.push({ kind: "bundle", id: b.id, code: b.code, title: `${b.purpose} · ${agentName.get(b.agent_id) ?? ""}`.trim(), state_label: st, reasons, link: `/bundles?open=${b.id}` });
  }
  // Phần bổ sung/ghi đè/ngoại lệ ở tầng dưới cùng trường
  const ovItems: ImpactItem[] = [];
  if (field) {
    const ovs = await ctx.q<{ id: string; layer_id: string; value: string; status: string; mode: string }>("SELECT id, layer_id, value, status, mode FROM dna_overrides WHERE field_key = $1 ORDER BY created_at", [field.key]);
    for (const o of ovs) {
      if (!descendants.has(o.layer_id) || o.layer_id === s.layer_id) continue;
      const l = refs.layers.get(o.layer_id);
      ovItems.push({ kind: "override", id: o.id, code: l?.name ?? o.layer_id, title: o.value, state_label: o.status === "active" ? (o.mode === "append" ? "Bổ sung đang áp dụng" : "Ghi đè đang áp dụng") : o.status === "proposed_exception" ? "Đề xuất ngoại lệ chờ quyết định" : o.status === "approved_exception" ? "Ngoại lệ đã duyệt" : "Không áp dụng", reasons: [`Tầng ${l?.name ?? ""} ${isLockedField(field) ? "nhận giá trị bắt buộc" : "kế thừa và bổ sung"} ${fieldText}`], link: `/dna/inheritance?layer=${o.layer_id}` });
    }
  }
  const groups = [
    { key: "sop", label: "SOP", items: sopItems },
    { key: "template", label: "Mẫu nội dung", items: tplItems },
    { key: "bundle", label: "Gói tri thức cho agent", items: bundleItems },
    { key: "override", label: "Bổ sung và ngoại lệ ở tầng dưới", items: ovItems }
  ];
  return { groups, total: groups.reduce((n, g) => n + g.items.length, 0) };
}

const IMPACT_NOTE = "Chỉ xem trước trong phạm vi bạn được xem. Không tự sửa hàng loạt: mỗi đối tượng phụ thuộc được chủ sở hữu rà soát riêng.";

// ------------------------------------------------------------------ route

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  /** M14: 8 trụ cột, độ đầy đủ có tử/mẫu số, chủ sở hữu, bằng chứng. */
  app.get("/api/v1/dna", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("dna.read");
    const refs = await loadRefs(ctx);
    const all = (await loadStatements(ctx)).filter((s) => canSeeStatement(ctx, s));
    const pillarsRaw = [...refs.pillars.values()];
    const mem = await membersLite(ctx, pillarsRaw.map((p) => p.owner_member_id));
    const questions = [...refs.questions.values()];
    const pillars = pillarsRaw.map((p) => {
      const qids = questions.filter((q) => q.pillar === p.key).map((q) => q.id);
      const sts = all.filter((s) => s.pillar === p.key);
      const c = pillarCompleteness(qids, sts);
      const counts = { verified: sts.filter((s) => s.status === "verified").length, pending: sts.filter((s) => s.status === "pending_verification" || s.status === "draft").length, conflict: sts.filter((s) => s.status === "conflict").length };
      const verified = sts.filter((s) => s.status === "verified");
      return {
        key: p.key,
        ordinal: p.ordinal,
        code: String(p.ordinal).padStart(2, "0"),
        name: p.name,
        subtitle: p.subtitle,
        owner: lite(mem, p.owner_member_id),
        completeness: { numerator: c.numerator, denominator: c.denominator, ratio: c.ratio, label: `${c.numerator}/${c.denominator} câu hỏi có tuyên bố hiện hành`, as_of: ctx.nowIso() },
        counts,
        evidence: { sourced: verified.filter((s) => s.source_version_id || s.evidence).length, verified: verified.length, label: verified.length ? `${verified.filter((s) => s.source_version_id || s.evidence).length}/${verified.length} tuyên bố hiện hành có nguồn hoặc bằng chứng` : "Chưa có tuyên bố hiện hành" },
        state: pillarState(c, counts)
      };
    });
    const conflicts = (await conflictViews(ctx, await loadConflicts(ctx, "status = 'open'")));
    const pendingExceptions = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM dna_overrides WHERE status = 'proposed_exception'"))[0]?.n ?? 0;
    const answered = pillars.reduce((n, p) => n + p.completeness.numerator, 0);
    const totalQ = pillars.reduce((n, p) => n + p.completeness.denominator, 0);
    return sendOk(reply, {
      pillars,
      totals: { questions: totalQ, answered, label: `${answered}/${totalQ} câu hỏi có tuyên bố hiện hành`, pending_verification: all.filter((s) => s.status === "pending_verification").length, conflict: all.filter((s) => s.status === "conflict").length },
      open_conflicts: conflicts,
      pending_exceptions: Number(pendingExceptions),
      can: { contribute: ctx.has("dna.contribute"), verify: ctx.has("dna.verify"), manage: ctx.has("dna.manage") },
      rule: "Mỗi tuyên bố cần nguồn, người xác nhận và phạm vi. Thông tin chưa được xác minh giữ ở bản nháp; trường chưa biết để Chưa xác nhận."
    }, ctx.meta({ as_of: ctx.nowIso(), completeness: "complete" }));
  });

  app.get("/api/v1/dna/pillars/:key", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("dna.read");
    const { key } = req.params as { key: string };
    const refs = await loadRefs(ctx);
    const p = refs.pillars.get(key);
    if (!p) throw new DomainError("NOT_FOUND");
    const rows = (await loadStatements(ctx, "s.pillar = $1", [key])).filter((s) => canSeeStatement(ctx, s));
    const views = await statementViews(ctx, rows, refs);
    const qs = [...refs.questions.values()].filter((q) => q.pillar === key);
    const c = pillarCompleteness(qs.map((q) => q.id), rows);
    const counts = { verified: rows.filter((s) => s.status === "verified").length, pending: rows.filter((s) => s.status === "pending_verification" || s.status === "draft").length, conflict: rows.filter((s) => s.status === "conflict").length };
    const answers = await ctx.q<AnswerRow>(`SELECT ${ANSWER_COLUMNS} FROM dna_answers WHERE question_id = ANY($1)`, [qs.map((q) => q.id)]);
    const mem = await membersLite(ctx, [p.owner_member_id]);
    const questions = qs.map((q) => {
      const sv = views.filter((s) => s.question_id === q.id);
      const mine = answers.filter((a) => a.question_id === q.id && canSeeAnswer(ctx, a));
      return { id: q.id, ordinal: q.ordinal, question: q.question, state: questionState(sv, mine), statements: sv, visible_answers: mine.length };
    });
    return sendOk(reply, {
      pillar: { key: p.key, ordinal: p.ordinal, code: String(p.ordinal).padStart(2, "0"), name: p.name, subtitle: p.subtitle, owner: lite(mem, p.owner_member_id), completeness: { ...c, label: `${c.numerator}/${c.denominator} câu hỏi có tuyên bố hiện hành`, as_of: ctx.nowIso() }, counts, state: pillarState(c, counts) },
      questions,
      other_statements: views.filter((s) => !s.question_id || !qs.some((q) => q.id === s.question_id))
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** M15: câu hỏi theo trụ cột + trạng thái + câu trả lời nháp người xem được thấy. */
  app.get("/api/v1/dna/questions", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("dna.read");
    const { pillar } = z.object({ pillar: z.string().max(40).optional() }).parse(req.query ?? {});
    const refs = await loadRefs(ctx);
    const qs = [...refs.questions.values()].filter((q) => !pillar || q.pillar === pillar);
    const rows = (await loadStatements(ctx, "s.question_id = ANY($1)", [qs.map((q) => q.id)])).filter((s) => canSeeStatement(ctx, s));
    const sv = await statementViews(ctx, rows, refs);
    const answers = await ctx.q<AnswerRow>(`SELECT ${ANSWER_COLUMNS} FROM dna_answers WHERE question_id = ANY($1) ORDER BY created_at DESC`, [qs.map((q) => q.id)]);
    const av = await answerViews(ctx, answers);
    return sendOk(reply, {
      pillars: [...refs.pillars.values()].map((p) => ({ key: p.key, name: p.name, code: String(p.ordinal).padStart(2, "0") })),
      questions: qs.map((q) => {
        const qsv = sv.filter((s) => s.question_id === q.id);
        const qav = av.filter((a) => a.question_id === q.id);
        return { id: q.id, pillar: q.pillar, pillar_name: refs.pillars.get(q.pillar)?.name ?? q.pillar, ordinal: q.ordinal, question: q.question, state: questionState(qsv, answers.filter((a) => a.question_id === q.id && canSeeAnswer(ctx, a))), statements: qsv.map((s) => ({ id: s.id, code: s.code, claim: s.claim, status: s.status })), answers: qav };
      }),
      can: { contribute: ctx.has("dna.contribute"), verify: ctx.has("dna.verify") },
      rule: "Phỏng vấn tạo nháp có nguồn; không tự công bố lời nói cá nhân thành chính sách doanh nghiệp."
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/dna/answers", async (req, reply) =>
    withIdempotency(req, reply, "POST /dna/answers", async () => {
      const ctx = req.ctx;
      ctx.require("dna.contribute");
      const body = z.strictObject({ question_id: zId, answer: z.string().trim().min(3, "Câu trả lời tối thiểu 3 ký tự").max(2000), evidence: z.string().trim().min(3).max(1000).optional(), source_anchor_id: zId.optional(), verifier_member_id: zId.optional() }).parse(req.body ?? {});
      const refs = await loadRefs(ctx);
      const q = refs.questions.get(body.question_id);
      if (!q) throw new DomainError("VALIDATION_FAILED", "Không có câu hỏi này", { fieldErrors: { question_id: "Không tồn tại" } });
      const src = body.source_anchor_id ? await resolveAnchor(ctx, body.source_anchor_id) : null;
      await assertVerifier(ctx, body.verifier_member_id);
      const id = newId("da");
      const verifier = body.verifier_member_id ?? refs.pillars.get(q.pillar)?.owner_member_id ?? null;
      await ctx.tx(async (tq) => {
        await tq.query(`INSERT INTO dna_answers (id, tenant_id, question_id, answer, evidence, source_document_id, source_version_id, source_anchor_id, answered_by, verifier_member_id, status, statement_id, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'draft',NULL,$11,$11,1)`, [id, ctx.tenant.id, q.id, body.answer, body.evidence ?? null, src?.document_id ?? null, src?.version_id ?? null, src?.anchor_id ?? null, ctx.member.id, verifier, ctx.nowIso()]);
        await ctx.audit(tq, { action: "dna.answer_saved", object_type: "dna_answer", object_id: id, summary: `Lưu câu trả lời nháp cho câu hỏi ${q.ordinal} (${refs.pillars.get(q.pillar)?.name ?? q.pillar})`, after: { status: "draft", has_source: Boolean(src), has_evidence: Boolean(body.evidence) } });
        await ctx.outbox(tq, { aggregate_type: "dna_answer", aggregate_id: id, aggregate_version: 1, type: "DnaAnswerSaved", payload: { id, version: 1 } });
      });
      ctx.emit({ to: [ctx.member.id], type: "dna.updated", data: { id } });
      const [view] = await answerViews(ctx, [await loadAnswer(ctx, id)]);
      return { status: 201, body: { data: { answer: view, missing: view.source || view.evidence ? [] : [{ key: "source", label: "Chưa bổ sung nguồn hoặc bằng chứng" }] }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.put("/api/v1/dna/answers/:id", async (req, reply) =>
    withIdempotency(req, reply, "PUT /dna/answers/:id", async () => {
      const ctx = req.ctx;
      ctx.require("dna.contribute");
      const body = z.strictObject({ answer: z.string().trim().min(3).max(2000), evidence: z.string().trim().min(3).max(1000).nullable().optional(), source_anchor_id: zId.nullable().optional(), verifier_member_id: zId.optional(), expected_version: zExpectedVersion }).parse(req.body ?? {});
      const a = await loadAnswer(ctx, (req.params as { id: string }).id);
      if (a.answered_by !== ctx.member.id) throw new DomainError("SCOPE_DENIED", "Chỉ người trả lời sửa được câu trả lời nháp của mình");
      if (a.status !== "draft") throw new DomainError("CONFLICT", "Câu trả lời đã được chuẩn hoá; bổ sung bằng chứng trên tuyên bố DNA");
      assertVersion(a.version, body.expected_version, "Câu trả lời");
      const src = body.source_anchor_id === undefined ? undefined : body.source_anchor_id === null ? null : await resolveAnchor(ctx, body.source_anchor_id);
      await assertVerifier(ctx, body.verifier_member_id);
      await ctx.tx(async (tq) => {
        const u = await tq.query("UPDATE dna_answers SET answer = $3, evidence = $4, source_document_id = $5, source_version_id = $6, source_anchor_id = $7, verifier_member_id = COALESCE($8, verifier_member_id), updated_at = $9, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'draft' RETURNING id", [a.id, body.expected_version, body.answer, body.evidence === undefined ? a.evidence : body.evidence, src === undefined ? a.source_document_id : src?.document_id ?? null, src === undefined ? a.source_version_id : src?.version_id ?? null, src === undefined ? a.source_anchor_id : src?.anchor_id ?? null, body.verifier_member_id ?? null, ctx.nowIso()]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Câu trả lời vừa được cập nhật", { currentVersion: Number(a.version) + 1 });
        await ctx.audit(tq, { action: "dna.answer_updated", object_type: "dna_answer", object_id: a.id, summary: "Cập nhật câu trả lời nháp" });
        await ctx.outbox(tq, { aggregate_type: "dna_answer", aggregate_id: a.id, aggregate_version: Number(a.version) + 1, type: "DnaAnswerSaved", payload: { id: a.id, version: Number(a.version) + 1 } });
      });
      const [view] = await answerViews(ctx, [await loadAnswer(ctx, a.id)]);
      return { status: 200, body: { data: { answer: view }, meta: ctx.meta({ version: view.version }) } };
    }, { required: true })
  );

  /** AC20: "AI chuẩn hoá" tất định → tuyên bố Chờ xác minh. Không gọi mạng, không tự xác nhận, không tự công bố. */
  app.post("/api/v1/dna/answers/:id/normalize", async (req, reply) =>
    withIdempotency(req, reply, "POST /dna/answers/:id/normalize", async () => {
      const ctx = req.ctx;
      ctx.require("dna.contribute");
      const body = z.strictObject({ scope_label: z.string().trim().min(2).max(200).optional(), field_key: z.string().trim().max(60).optional(), layer_id: zId.optional() }).parse(req.body ?? {});
      const a = await loadAnswer(ctx, (req.params as { id: string }).id);
      if (a.answered_by !== ctx.member.id && !ctx.has("dna.manage")) throw new DomainError("SCOPE_DENIED", "Chỉ người trả lời chuẩn hoá được câu trả lời của mình");
      if (a.statement_id) {
        const st = (await loadStatements(ctx, "s.id = $1", [a.statement_id]))[0];
        throw new DomainError("CONFLICT", `Câu trả lời đã được chuẩn hoá thành ${st?.code ?? "tuyên bố khác"}`, { context: { statement_id: a.statement_id } });
      }
      if (a.status !== "draft") throw new DomainError("CONFLICT", "Chỉ chuẩn hoá câu trả lời nháp");
      const refs = await loadRefs(ctx);
      const q = refs.questions.get(a.question_id)!;
      const root = [...refs.layers.values()].find((l) => !l.parent_layer_id) ?? null;
      const layerId = body.layer_id ?? root?.id ?? null;
      if (layerId && !refs.layers.has(layerId)) throw new DomainError("VALIDATION_FAILED", "Không có tầng DNA này", { fieldErrors: { layer_id: "Không tồn tại" } });
      if (body.field_key) {
        const f = refs.fields.get(body.field_key);
        if (!f || f.pillar !== q.pillar) throw new DomainError("VALIDATION_FAILED", "Trường DNA không thuộc trụ cột của câu hỏi", { fieldErrors: { field_key: "Không hợp lệ" } });
        if (isLockedField(f) && layerId !== root?.id) throw new DomainError("OVERRIDE_FORBIDDEN", "Trường khoá chỉ đặt ở tầng công ty");
      }
      const norm = normalizeClaim(a.answer);
      if (norm.claim.length < 3) throw new DomainError("VALIDATION_FAILED", "Câu trả lời quá ngắn để chuẩn hoá thành tuyên bố", { fieldErrors: { answer: "Bổ sung nội dung" } });
      // Kiểm lại nguồn của câu trả lời ngay lúc chuẩn hoá (quyền, thu hồi, hiện hành)
      const src = a.source_anchor_id ? await resolveAnchor(ctx, a.source_anchor_id) : null;
      const owner = refs.pillars.get(q.pillar)?.owner_member_id ?? null;
      const verifier = a.verifier_member_id ?? owner;
      const id = newId("dna");
      const now = ctx.nowIso();
      let code = "";
      await ctx.tx(async (tq) => {
        code = await nextCode(tq, ctx.tenant.id, "DNA");
        await tq.query(
          `INSERT INTO dna_statements (id, tenant_id, code, pillar, question_id, field_key, layer_id, claim, scope_label, language, source_document_id, source_version_id, source_anchor_id, source_label, evidence, classification, owner_member_id, verified_by, verified_at, review_due_at, status, origin, supersedes_id, created_by, created_at, updated_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'vi',$10,$11,$12,$13,$14,'internal',$15,NULL,NULL,NULL,'pending_verification','ai_normalized',NULL,$16,$17,$17,1)`,
          [id, ctx.tenant.id, code, q.pillar, q.id, body.field_key ?? null, layerId, norm.claim, body.scope_label ?? "Toàn công ty (đề xuất, chờ xác minh phạm vi)", src?.document_id ?? null, src?.version_id ?? null, src?.anchor_id ?? null, src?.label ?? null, a.evidence, owner, a.answered_by, now]
        );
        const u = await tq.query("UPDATE dna_answers SET status = 'pending_verification', statement_id = $2, updated_at = $3, version = version + 1 WHERE id = $1 AND status = 'draft' AND statement_id IS NULL RETURNING id", [a.id, id, now]);
        if (!u.rows.length) throw new DomainError("CONFLICT", "Câu trả lời vừa được chuẩn hoá ở phiên khác");
        if (verifier) {
          await tq.query("INSERT INTO review_tasks (id, tenant_id, kind, object_id, title, assignee_member_id, status, due_at, dedupe_key, created_at) VALUES ($1,$2,'dna_verification',$3,$4,$5,'open',NULL,$6,$7) ON CONFLICT (tenant_id, dedupe_key) DO NOTHING", [newId("rvt"), ctx.tenant.id, id, `Xác minh tuyên bố ${code} (chờ nguồn/bằng chứng)`, verifier, `dna_verification:${id}`, now]);
          await notify(tq, { tenant_id: ctx.tenant.id, member_ids: [verifier], category: "review", kind: "dna.verification", title: `Tuyên bố ${code} chờ xác minh`, link: `/dna/statements/${id}`, object_type: "dna_statement", object_id: id, actor_member_id: ctx.member.id, at: now });
        }
        await ctx.audit(tq, { action: "dna.answer_normalized", object_type: "dna_statement", object_id: id, summary: `AI chuẩn hoá (tất định) câu trả lời thành ${code} · Chờ xác minh`, after: { status: "pending_verification", origin: "ai_normalized", has_source: Boolean(src), has_evidence: Boolean(a.evidence), flags: norm.flags } });
        await ctx.outbox(tq, { aggregate_type: "dna_statement", aggregate_id: id, aggregate_version: 1, type: "DnaStatementProposed", payload: { id, version: 1, origin: "ai_normalized" } });
      });
      ctx.emit({ to: "tenant", type: "dna.updated", data: { id } });
      const [view] = await statementViews(ctx, [await loadStatement(ctx, id)], refs);
      const [answer] = await answerViews(ctx, [await loadAnswer(ctx, a.id)]);
      return { status: 201, body: { data: { statement: view, answer, normalization: { method: "deterministic", network: false, claim: norm.claim, notes: norm.notes, flags: norm.flags }, verification_missing: verificationMissing({ source_version_id: src?.version_id ?? null, evidence: a.evidence }) }, meta: ctx.meta({ warnings: ["Tuyên bố mới ở trạng thái Chờ xác minh; chỉ chủ sở hữu DNA xác nhận sau khi có nguồn hoặc bằng chứng"] }) } };
    }, { required: true })
  );

  app.get("/api/v1/dna/statements", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("dna.read");
    const qp = z.object({ pillar: z.string().max(40).optional(), status: z.string().max(40).optional(), q: z.string().max(200).optional(), field_key: z.string().max(60).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query ?? {});
    let rows = (await loadStatements(ctx)).filter((s) => canSeeStatement(ctx, s));
    if (qp.pillar) rows = rows.filter((s) => s.pillar === qp.pillar);
    if (qp.status) rows = rows.filter((s) => s.status === qp.status);
    if (qp.field_key) rows = rows.filter((s) => s.field_key === qp.field_key);
    if (qp.q?.trim()) {
      const f = fold(qp.q);
      rows = rows.filter((s) => fold(`${s.code} ${s.claim} ${s.scope_label}`).includes(f));
    }
    const { items, page } = pageOf(rows, qp.cursor, qp.limit ?? 50, `dna:${qp.pillar ?? ""}:${qp.status ?? ""}:${qp.q ?? ""}:${qp.field_key ?? ""}`);
    return sendOk(reply, await statementViews(ctx, items), ctx.meta({ as_of: ctx.nowIso() }), { page });
  });

  app.post("/api/v1/dna/statements", async (req, reply) =>
    withIdempotency(req, reply, "POST /dna/statements", async () => {
      const ctx = req.ctx;
      ctx.requireAny("dna.contribute", "dna.manage");
      const body = z.strictObject({
        pillar: z.string().trim().min(2).max(40),
        question_id: zId.optional(),
        field_key: z.string().trim().max(60).optional(),
        layer_id: zId.optional(),
        claim: z.string().trim().min(5, "Tuyên bố tối thiểu 5 ký tự").max(1000),
        scope_label: z.string().trim().min(2).max(200),
        source_anchor_id: zId.optional(),
        evidence: z.string().trim().min(3).max(1000).optional(),
        classification: zClassification.optional(),
        owner_member_id: zId.optional(),
        supersedes_id: zId.optional()
      }).parse(req.body ?? {});
      const refs = await loadRefs(ctx);
      const p = refs.pillars.get(body.pillar);
      if (!p) throw new DomainError("VALIDATION_FAILED", "Không có trụ cột này", { fieldErrors: { pillar: "Không tồn tại" } });
      if (body.question_id && refs.questions.get(body.question_id)?.pillar !== p.key) throw new DomainError("VALIDATION_FAILED", "Câu hỏi không thuộc trụ cột", { fieldErrors: { question_id: "Không hợp lệ" } });
      const root = [...refs.layers.values()].find((l) => !l.parent_layer_id) ?? null;
      const layerId = body.layer_id ?? root?.id ?? null;
      if (layerId && !refs.layers.has(layerId)) throw new DomainError("VALIDATION_FAILED", "Không có tầng DNA này", { fieldErrors: { layer_id: "Không tồn tại" } });
      if (body.field_key) {
        const f = refs.fields.get(body.field_key);
        if (!f || f.pillar !== p.key) throw new DomainError("VALIDATION_FAILED", "Trường DNA không thuộc trụ cột", { fieldErrors: { field_key: "Không hợp lệ" } });
        if (isLockedField(f) && layerId !== root?.id) throw new DomainError("OVERRIDE_FORBIDDEN", "Trường khoá/luật cấm chỉ đặt ở tầng công ty; tầng dưới dùng đề xuất ngoại lệ");
      }
      const src = body.source_anchor_id ? await resolveAnchor(ctx, body.source_anchor_id) : null;
      let supersedes: StatementRow | null = null;
      if (body.supersedes_id) {
        supersedes = await loadStatement(ctx, body.supersedes_id);
        if (supersedes.status !== "verified") throw new DomainError("VALIDATION_FAILED", "Chỉ thay thế tuyên bố đang hiện hành", { fieldErrors: { supersedes_id: statusOf(supersedes.status).label } });
        if (supersedes.pillar !== p.key || (supersedes.field_key ?? null) !== (body.field_key ?? null)) throw new DomainError("VALIDATION_FAILED", "Tuyên bố thay thế phải cùng trụ cột và trường", { fieldErrors: { supersedes_id: "Không cùng trường" } });
      }
      if (body.owner_member_id) {
        const m = (await ctx.q<{ id: string }>("SELECT id FROM members WHERE id = $1 AND status = 'active'", [body.owner_member_id]))[0];
        if (!m) throw new DomainError("VALIDATION_FAILED", "Chủ sở hữu không hợp lệ", { fieldErrors: { owner_member_id: "Không có thành viên này" } });
      }
      const owner = body.owner_member_id ?? p.owner_member_id ?? ctx.member.id;
      const id = newId("dna");
      const now = ctx.nowIso();
      await ctx.tx(async (tq) => {
        const code = await nextCode(tq, ctx.tenant.id, "DNA");
        await tq.query(
          `INSERT INTO dna_statements (id, tenant_id, code, pillar, question_id, field_key, layer_id, claim, scope_label, language, source_document_id, source_version_id, source_anchor_id, source_label, evidence, classification, owner_member_id, verified_by, verified_at, review_due_at, status, origin, supersedes_id, created_by, created_at, updated_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'vi',$10,$11,$12,$13,$14,$15,$16,NULL,NULL,NULL,'pending_verification',$17,$18,$19,$20,$20,1)`,
          [id, ctx.tenant.id, code, p.key, body.question_id ?? null, body.field_key ?? null, layerId, body.claim, body.scope_label, src?.document_id ?? null, src?.version_id ?? null, src?.anchor_id ?? null, src?.label ?? null, body.evidence ?? null, body.classification ?? "internal", owner, src ? "document" : "manual", supersedes?.id ?? null, ctx.member.id, now]
        );
        await tq.query("INSERT INTO review_tasks (id, tenant_id, kind, object_id, title, assignee_member_id, status, due_at, dedupe_key, created_at) VALUES ($1,$2,'dna_verification',$3,$4,$5,'open',NULL,$6,$7) ON CONFLICT (tenant_id, dedupe_key) DO NOTHING", [newId("rvt"), ctx.tenant.id, id, `Xác minh tuyên bố ${code}`, p.owner_member_id ?? owner, `dna_verification:${id}`, now]);
        await notify(tq, { tenant_id: ctx.tenant.id, member_ids: [p.owner_member_id ?? owner], category: "review", kind: "dna.verification", title: `Tuyên bố ${code} chờ xác minh`, link: `/dna/statements/${id}`, object_type: "dna_statement", object_id: id, actor_member_id: ctx.member.id, at: now });
        await ctx.audit(tq, { action: "dna.statement_proposed", object_type: "dna_statement", object_id: id, summary: `Đề xuất ${code} (${p.name}) · Chờ xác minh`, after: { status: "pending_verification", has_source: Boolean(src), supersedes: supersedes?.code ?? null } });
        await ctx.outbox(tq, { aggregate_type: "dna_statement", aggregate_id: id, aggregate_version: 1, type: "DnaStatementProposed", payload: { id, version: 1 } });
      });
      ctx.emit({ to: "tenant", type: "dna.updated", data: { id } });
      const s = await loadStatement(ctx, id);
      const [view] = await statementViews(ctx, [s], refs);
      return { status: 201, body: { data: { statement: view, verification_missing: verificationMissing(s) }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** M16: hồ sơ tuyên bố + nguồn (che nếu ngoài quyền) + mâu thuẫn + đề nghị cập nhật + hành động được phép. */
  app.get("/api/v1/dna/statements/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("dna.read");
    const s = await loadStatement(ctx, (req.params as { id: string }).id);
    const refs = await loadRefs(ctx);
    const [view] = await statementViews(ctx, [s], refs);
    const all = await loadStatements(ctx);
    const conflicts = await conflictViews(ctx, (await loadConflicts(ctx)).filter((c) => linkedStatements(c, all).some((x) => x.id === s.id)));
    const crRows = await ctx.q<{ id: string; code: string; kind: string; proposed_claim: string | null; reason: string; evidence: string | null; impact: { total?: number } | null; status: string; owner_member_id: string | null; requested_by: string; decided_by: string | null; decided_at: Date | null; decision_reason: string | null; result_statement_id: string | null; created_at: Date; version: number }>("SELECT id, code, kind, proposed_claim, reason, evidence, impact, status, owner_member_id, requested_by, decided_by, decided_at, decision_reason, result_statement_id, created_at, version FROM dna_change_requests WHERE statement_id = $1 ORDER BY created_at DESC", [s.id]);
    const answers = await ctx.q<AnswerRow>(`SELECT ${ANSWER_COLUMNS} FROM dna_answers WHERE statement_id = $1`, [s.id]);
    const av = await answerViews(ctx, answers);
    const mem = await membersLite(ctx, crRows.flatMap((c) => [c.requested_by, c.decided_by, c.owner_member_id]));
    const successors = (await loadStatements(ctx, "s.supersedes_id = $1", [s.id])).filter((x) => canSeeStatement(ctx, x)).map((x) => ({ id: x.id, code: x.code, status: statusOf(x.status) }));
    const canHistory = ctx.has("dna.verify") || ctx.has("dna.manage") || ctx.has("audit.read") || s.owner_member_id === ctx.member.id;
    const history = canHistory ? (await ctx.q<{ id: string; actor_name: string | null; action: string; summary: string; reason: string | null; outcome: string; occurred_at: Date }>("SELECT id, actor_name, action, summary, reason, outcome, occurred_at FROM audit_events WHERE object_type = 'dna_statement' AND object_id = $1 ORDER BY occurred_at DESC LIMIT 50", [s.id])).map((h) => ({ ...h, occurred_at: iso(h.occurred_at) })) : null;
    const isDemo = ctx.isDemoTenant;
    return sendOk(reply, {
      statement: view,
      effective: { from: view.verified_at, review_due_at: view.review_due_at, review_overdue: view.review_overdue, label: s.status === "verified" ? "Đang hiệu lực" : statusOf(s.status).label },
      conflicts,
      change_requests: crRows.map((c) => ({ id: c.id, code: c.code, kind: c.kind, proposed_claim: c.proposed_claim, reason: c.reason, evidence: c.evidence, impact_total: c.impact?.total ?? null, status: { key: c.status, ...(CHANGE_REQUEST_STATUS[c.status] ?? { label: c.status, tone: "neutral" as Tone }) }, owner: lite(mem, c.owner_member_id), requested_by: lite(mem, c.requested_by), decided_by: lite(mem, c.decided_by), decided_at: c.decided_at ? iso(c.decided_at) : null, decision_reason: c.decision_reason, result_statement_id: c.result_statement_id, created_at: iso(c.created_at), version: Number(c.version), can_decide: c.status === "open" && (ctx.has("dna.manage") || s.owner_member_id === ctx.member.id) })),
      answers: av,
      successors,
      history,
      actions: statementActions(ctx, s, answers.map((a) => a.answered_by)),
      verification_missing: verificationMissing(s),
      demo_note: isDemo ? "Ví dụ minh hoạ cấu trúc DNA, không phải chính sách TAKI đã ban hành." : null
    }, ctx.meta({ as_of: ctx.nowIso(), version: view.version }));
  });

  /** Xác nhận tuyên bố: dna.verify + xác thực lại + nguồn/bằng chứng; phát hiện mâu thuẫn cùng trường/tầng/phạm vi (AC20, AC22). */
  app.post("/api/v1/dna/statements/:id/verify", async (req, reply) =>
    withIdempotency(req, reply, "POST /dna/statements/:id/verify", async () => {
      const ctx = req.ctx;
      ctx.require("dna.verify");
      const body = z.strictObject({ expected_version: zExpectedVersion, review_due_at: zDate.optional(), note: z.string().trim().max(1000).optional() }).parse(req.body ?? {});
      const s = await loadStatement(ctx, (req.params as { id: string }).id);
      if (s.status === "conflict") throw new DomainError("CONFLICT", "Tuyên bố đang mâu thuẫn; xử lý ở hàng mâu thuẫn, không xác nhận trực tiếp", { context: { status: s.status } });
      if (s.status !== "pending_verification") throw new DomainError("CONFLICT", `Tuyên bố đang ở trạng thái ${statusOf(s.status).label}; chỉ xác nhận tuyên bố Chờ xác minh`, { context: { status: s.status } });
      assertVersion(s.version, body.expected_version, "Tuyên bố DNA");
      const missing = verificationMissing(s);
      if (missing.length) {
        await ctx.tx((tq) => ctx.audit(tq, { action: "dna.verify_blocked", object_type: "dna_statement", object_id: s.id, summary: `Chặn xác nhận ${s.code}: chưa có nguồn hoặc bằng chứng`, outcome: "denied" }));
        throw new DomainError("EVIDENCE_INSUFFICIENT", "Chưa xác nhận được: tuyên bố chưa có nguồn hoặc bằng chứng. Lời nói trong phỏng vấn không tự thành quy định.", { context: { missing } });
      }
      if (s.source_document_id) {
        const access = await docAccess(ctx);
        if (!access.readable.has(s.source_document_id)) throw new DomainError("SCOPE_DENIED", "Bạn không đọc được nguồn của tuyên bố nên chưa xác nhận được");
        const d = access.readable.get(s.source_document_id)!;
        const revoked = (await ctx.q("SELECT 1 FROM revocations WHERE document_id = $1 AND (version_id IS NULL OR version_id = $2) LIMIT 1", [d.id, s.source_version_id ?? ""])).length > 0;
        if (revoked || d.serving_blocked_reason) throw new DomainError("REVOKED", "Nguồn của tuyên bố đã bị thu hồi; bổ sung nguồn khác trước khi xác nhận");
      }
      const stepUpAt = ctx.requireStepUp();
      const policy = await policyFor(asQ(ctx), "dna");
      const answerers = (await ctx.q<{ answered_by: string }>("SELECT answered_by FROM dna_answers WHERE statement_id = $1", [s.id])).map((r) => r.answered_by);
      if ((policy?.require_separate_author ?? true) && (s.created_by === ctx.member.id || answerers.includes(ctx.member.id))) {
        await ctx.tx((tq) => ctx.audit(tq, { action: "dna.self_verify_denied", object_type: "dna_statement", object_id: s.id, summary: `Từ chối tự xác nhận ${s.code}`, outcome: "denied" }));
        throw new DomainError("SEGREGATION_VIOLATION", "Người tạo tuyên bố hoặc người trả lời phỏng vấn không tự xác nhận tuyên bố của mình");
      }
      const today = ctx.today();
      const due = body.review_due_at ?? addDays(today, 180);
      if (due <= today) throw new DomainError("VALIDATION_FAILED", "Ngày rà soát phải sau hôm nay", { fieldErrors: { review_due_at: "Chọn ngày trong tương lai" } });
      // Mâu thuẫn: cùng trường + tầng + phạm vi, khác nội dung, không phải bản được thay thế có chủ đích
      const rivals = s.field_key ? (await loadStatements(ctx, "s.field_key = $1 AND s.id <> $2 AND s.status IN ('verified','conflict')", [s.field_key, s.id])).filter((o) => (o.layer_id ?? null) === (s.layer_id ?? null) && same(o.scope_label, s.scope_label) && o.id !== s.supersedes_id) : [];
      const dup = rivals.find((o) => o.status === "verified" && same(o.claim, s.claim));
      if (dup) throw new DomainError("CONFLICT", `Đã có tuyên bố hiện hành cùng nội dung (${dup.code})`, { context: { duplicate_of: dup.id } });
      const refs = await loadRefs(ctx);
      const now = ctx.nowIso();
      if (rivals.length) {
        const field = refs.fields.get(s.field_key!);
        const owner = refs.pillars.get(s.pillar)?.owner_member_id ?? s.owner_member_id ?? ctx.member.id;
        const sources = [s, ...rivals].map((x) => ({ statement_id: x.id, statement_code: x.code, document_id: x.source_document_id, version_id: x.source_version_id, anchor_id: x.source_anchor_id, label: x.source_label }));
        const res = await ctx.tx(async (tq) => {
          const cur = (await tq.query<{ version: number; status: string }>("SELECT version, status FROM dna_statements WHERE id = $1 FOR UPDATE", [s.id])).rows[0];
          if (!cur || Number(cur.version) !== Number(s.version) || cur.status !== "pending_verification") throw new DomainError("VERSION_CONFLICT", "Tuyên bố vừa được cập nhật", { currentVersion: Number(cur?.version ?? s.version) });
          return openOrJoinConflict(tq, ctx, { topic: `${field?.label ?? s.field_key} · ${s.scope_label}`, scope_label: s.scope_label, keywords: [fold(field?.label ?? s.field_key ?? ""), fold(s.scope_label)].filter(Boolean), owner_member_id: owner, sources, statements: [s, ...rivals], reason: body.note || "Phát hiện khi xác nhận: hai tuyên bố cùng trường, tầng và phạm vi nhưng khác nội dung; không tự chọn bản mới hơn" });
        });
        ctx.emit({ to: "tenant", type: "dna.updated", data: { id: s.id } });
        const [view] = await statementViews(ctx, [await loadStatement(ctx, s.id)], refs);
        return { status: 200, body: { data: { status: statusOf("conflict"), statement: view, conflict: { id: res.id, code: res.code, created: res.created }, rivals: rivals.map((r) => ({ id: r.id, code: r.code })) }, meta: ctx.meta({ warnings: [`Chưa xác nhận: ${s.code} mâu thuẫn với ${rivals.map((r) => r.code).join(", ")} cùng phạm vi. Đã chuyển ${res.code} cho chủ sở hữu, không tự chọn bản mới hơn.`] }) } };
      }
      const supersedes = s.supersedes_id ? (await loadStatements(ctx, "s.id = $1", [s.supersedes_id]))[0] ?? null : null;
      await ctx.tx(async (tq) => {
        const u = await tq.query<{ version: number }>("UPDATE dna_statements SET status = 'verified', verified_by = $3, verified_at = $4, review_due_at = $5, updated_at = $4, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'pending_verification' RETURNING version", [s.id, body.expected_version, ctx.member.id, now, due]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Tuyên bố vừa được cập nhật", { currentVersion: Number(s.version) + 1 });
        if (supersedes && supersedes.status === "verified") {
          assertTransition("dna", "verified", "retired");
          await tq.query("UPDATE dna_statements SET status = 'retired', updated_at = $2, version = version + 1 WHERE id = $1 AND status = 'verified'", [supersedes.id, now]);
          await ctx.audit(tq, { action: "dna.statement_retired", object_type: "dna_statement", object_id: supersedes.id, summary: `${supersedes.code} ngừng dùng, thay bằng ${s.code} (thay thế có khai báo)`, before: { status: "verified" }, after: { status: "retired", replaced_by: s.code } });
          await ctx.outbox(tq, { aggregate_type: "dna_statement", aggregate_id: supersedes.id, aggregate_version: Number(supersedes.version) + 1, type: "DnaStatementRetired", payload: { id: supersedes.id, version: Number(supersedes.version) + 1, replaced_by: s.id } });
        }
        await tq.query("UPDATE dna_answers SET status = 'verified', updated_at = $2, version = version + 1 WHERE statement_id = $1 AND status <> 'verified'", [s.id, now]);
        await tq.query("UPDATE review_tasks SET status = 'done', done_at = $2 WHERE kind = 'dna_verification' AND object_id = $1 AND status = 'open'", [s.id, now]);
        await ctx.audit(tq, { action: "dna.statement_verified", object_type: "dna_statement", object_id: s.id, summary: `Xác nhận ${s.code} · rà soát trước ${due}`, reason: body.note ?? null, before: { status: "pending_verification" }, after: { status: "verified", step_up_at: stepUpAt, review_due_at: due, supersedes: supersedes?.code ?? null } });
        await ctx.outbox(tq, { aggregate_type: "dna_statement", aggregate_id: s.id, aggregate_version: Number(u.rows[0].version), type: "DnaStatementVerified", payload: { id: s.id, version: Number(u.rows[0].version) } });
        await notify(tq, { tenant_id: ctx.tenant.id, member_ids: [s.created_by, ...answerers], category: "review", kind: "dna.verified", title: `Tuyên bố ${s.code} đã được xác nhận`, link: `/dna/statements/${s.id}`, object_type: "dna_statement", object_id: s.id, actor_member_id: ctx.member.id, at: now });
      });
      ctx.emit({ to: "tenant", type: "dna.updated", data: { id: s.id } });
      const [view] = await statementViews(ctx, [await loadStatement(ctx, s.id)], refs);
      return { status: 200, body: { data: { status: statusOf("verified"), statement: view }, meta: ctx.meta({ version: view.version }) } };
    }, { required: true })
  );

  app.post("/api/v1/dna/statements/:id/reject", async (req, reply) =>
    withIdempotency(req, reply, "POST /dna/statements/:id/reject", async () => {
      const ctx = req.ctx;
      ctx.require("dna.verify");
      const body = z.strictObject({ reason: zReason, expected_version: zExpectedVersion }).parse(req.body ?? {});
      const s = await loadStatement(ctx, (req.params as { id: string }).id);
      if (s.status !== "pending_verification" && s.status !== "draft") throw new DomainError("CONFLICT", `Không từ chối được tuyên bố ${statusOf(s.status).label}`);
      assertVersion(s.version, body.expected_version, "Tuyên bố DNA");
      assertTransition("dna", s.status, "rejected");
      const now = ctx.nowIso();
      await ctx.tx(async (tq) => {
        const u = await tq.query<{ version: number }>("UPDATE dna_statements SET status = 'rejected', updated_at = $3, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version", [s.id, body.expected_version, now]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Tuyên bố vừa được cập nhật", { currentVersion: Number(s.version) + 1 });
        await tq.query("UPDATE dna_answers SET status = 'rejected', updated_at = $2, version = version + 1 WHERE statement_id = $1", [s.id, now]);
        await tq.query("UPDATE review_tasks SET status = 'done', done_at = $2 WHERE kind = 'dna_verification' AND object_id = $1 AND status = 'open'", [s.id, now]);
        await ctx.audit(tq, { action: "dna.statement_rejected", object_type: "dna_statement", object_id: s.id, summary: `Từ chối ${s.code}`, reason: body.reason, before: { status: s.status }, after: { status: "rejected" } });
        await ctx.outbox(tq, { aggregate_type: "dna_statement", aggregate_id: s.id, aggregate_version: Number(u.rows[0].version), type: "DnaStatementRejected", payload: { id: s.id, version: Number(u.rows[0].version) } });
        await notify(tq, { tenant_id: ctx.tenant.id, member_ids: [s.created_by], category: "review", kind: "dna.rejected", title: `Tuyên bố ${s.code} không được xác nhận`, link: `/dna/statements/${s.id}`, object_type: "dna_statement", object_id: s.id, actor_member_id: ctx.member.id, at: now });
      });
      ctx.emit({ to: "tenant", type: "dna.updated", data: { id: s.id } });
      const [view] = await statementViews(ctx, [await loadStatement(ctx, s.id)]);
      return { status: 200, body: { data: { statement: view }, meta: ctx.meta({ version: view.version }) } };
    }, { required: true })
  );

  app.post("/api/v1/dna/statements/:id/evidence", async (req, reply) =>
    withIdempotency(req, reply, "POST /dna/statements/:id/evidence", async () => {
      const ctx = req.ctx;
      ctx.requireAny("dna.contribute", "dna.manage", "dna.verify");
      const body = z.strictObject({ evidence: z.string().trim().min(3, "Bằng chứng tối thiểu 3 ký tự").max(1000).optional(), source_anchor_id: zId.optional(), expected_version: zExpectedVersion }).parse(req.body ?? {});
      if (!body.evidence && !body.source_anchor_id) throw new DomainError("VALIDATION_FAILED", "Cần nguồn hoặc bằng chứng", { fieldErrors: { evidence: "Nhập bằng chứng hoặc chọn nguồn" } });
      const s = await loadStatement(ctx, (req.params as { id: string }).id);
      if (s.status !== "pending_verification" && s.status !== "draft") throw new DomainError("CONFLICT", "Chỉ bổ sung bằng chứng cho tuyên bố chưa xác nhận; tuyên bố hiện hành dùng Đề nghị cập nhật");
      assertVersion(s.version, body.expected_version, "Tuyên bố DNA");
      const src = body.source_anchor_id ? await resolveAnchor(ctx, body.source_anchor_id) : null;
      const now = ctx.nowIso();
      await ctx.tx(async (tq) => {
        const u = await tq.query<{ version: number }>(
          "UPDATE dna_statements SET evidence = COALESCE($3, evidence), source_document_id = COALESCE($4, source_document_id), source_version_id = COALESCE($5, source_version_id), source_anchor_id = COALESCE($6, source_anchor_id), source_label = COALESCE($7, source_label), updated_at = $8, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version",
          [s.id, body.expected_version, body.evidence ?? null, src?.document_id ?? null, src?.version_id ?? null, src?.anchor_id ?? null, src?.label ?? null, now]
        );
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Tuyên bố vừa được cập nhật", { currentVersion: Number(s.version) + 1 });
        await ctx.audit(tq, { action: "dna.evidence_added", object_type: "dna_statement", object_id: s.id, summary: `Bổ sung ${src ? "nguồn" : ""}${src && body.evidence ? " và " : ""}${body.evidence ? "bằng chứng" : ""} cho ${s.code}`, after: { has_source: Boolean(src || s.source_version_id), has_evidence: Boolean(body.evidence || s.evidence) } });
        await ctx.outbox(tq, { aggregate_type: "dna_statement", aggregate_id: s.id, aggregate_version: Number(u.rows[0].version), type: "DnaEvidenceAdded", payload: { id: s.id, version: Number(u.rows[0].version) } });
      });
      ctx.emit({ to: "tenant", type: "dna.updated", data: { id: s.id } });
      const after = await loadStatement(ctx, s.id);
      const [view] = await statementViews(ctx, [after]);
      return { status: 200, body: { data: { statement: view, verification_missing: verificationMissing(after) }, meta: ctx.meta({ version: view.version }) } };
    }, { required: true })
  );

  /** Nguồn có thể gắn làm bằng chứng DNA: chỉ tài liệu người dùng đọc được, bản hiện hành, chưa thu hồi; kèm các đoạn (§). */
  app.get("/api/v1/dna/sources", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("dna.read");
    const { q } = z.object({ q: z.string().max(200).optional() }).parse(req.query ?? {});
    const access = await docAccess(ctx);
    let docs = [...access.readable.values()].filter((d) => d.current_version_id && !d.serving_blocked_reason && d.lifecycle === "active");
    if (q?.trim()) {
      const f = fold(q);
      docs = docs.filter((d) => fold(`${d.code} ${d.title}`).includes(f));
    }
    const vids = docs.map((d) => d.current_version_id as string);
    const revoked = new Set((vids.length ? await ctx.q<{ document_id: string }>("SELECT DISTINCT document_id FROM revocations WHERE document_id = ANY($1)", [docs.map((d) => d.id)]) : []).map((r) => r.document_id));
    const versions = new Map((vids.length ? await ctx.q<{ id: string; label: string; content_state: string }>("SELECT id, label, content_state FROM document_versions WHERE id = ANY($1)", [vids]) : []).map((v) => [v.id, v]));
    const anchors = vids.length ? await ctx.q<{ id: string; version_id: string; section_path: string; section_title: string | null; start_offset: number }>("SELECT id, version_id, section_path, section_title, start_offset FROM citation_anchors WHERE version_id = ANY($1) ORDER BY start_offset", [vids]) : [];
    const items = docs
      .filter((d) => !revoked.has(d.id) && versions.get(d.current_version_id as string)?.content_state === "current")
      .map((d) => ({ document_id: d.id, code: d.code, title: d.title, version_label: versions.get(d.current_version_id as string)?.label ?? null, anchors: anchors.filter((a) => a.version_id === d.current_version_id).map((a) => ({ id: a.id, section: a.section_path, title: a.section_title, label: `${d.code} ${a.section_path} · ${versions.get(d.current_version_id as string)?.label ?? ""}`.trim() })) }))
      .filter((d) => d.anchors.length);
    return sendOk(reply, items, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Xem trước ảnh hưởng: SOP, mẫu nội dung, gói agent, bổ sung tầng dưới. Chỉ đọc. */
  app.get("/api/v1/dna/impact", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("dna.read");
    const { statement } = z.object({ statement: zId }).parse(req.query ?? {});
    const s = await loadStatement(ctx, statement);
    const refs = await loadRefs(ctx);
    const impact = await computeImpact(ctx, s, refs);
    return sendOk(reply, { statement: { id: s.id, code: s.code, status: statusOf(s.status) }, ...impact, preview_only: true, note: IMPACT_NOTE }, ctx.meta({ as_of: ctx.nowIso(), warnings: [IMPACT_NOTE] }));
  });

  /** M16 "Đề nghị cập nhật": không sửa tuyên bố; giao chủ sở hữu rà soát kèm ảnh chụp phạm vi ảnh hưởng. */
  app.post("/api/v1/dna/statements/:id/change-request", async (req, reply) =>
    withIdempotency(req, reply, "POST /dna/statements/:id/change-request", async () => {
      const ctx = req.ctx;
      ctx.require("dna.read");
      const body = z.strictObject({ kind: z.enum(["update", "clarify", "retire"]), proposed_claim: z.string().trim().min(5).max(1000).optional(), reason: zReason, evidence: z.string().trim().min(3).max(1000).optional() }).parse(req.body ?? {});
      const s = await loadStatement(ctx, (req.params as { id: string }).id);
      if (!["verified", "pending_verification", "conflict"].includes(s.status)) throw new DomainError("CONFLICT", `Không đề nghị cập nhật tuyên bố ${statusOf(s.status).label}`);
      if (body.kind === "update" && !body.proposed_claim) throw new DomainError("VALIDATION_FAILED", "Nhập nội dung đề xuất", { fieldErrors: { proposed_claim: "Bắt buộc khi đề nghị cập nhật" } });
      const refs = await loadRefs(ctx);
      const impact = await computeImpact(ctx, s, refs);
      const snapshot = { total: impact.total, groups: impact.groups.map((g) => ({ key: g.key, count: g.items.length, codes: g.items.map((i) => i.code) })), as_of: ctx.nowIso(), viewer: ctx.member.id };
      const owner = s.owner_member_id ?? refs.pillars.get(s.pillar)?.owner_member_id ?? null;
      const id = newId("dcr");
      const now = ctx.nowIso();
      let code = "";
      await ctx.tx(async (tq) => {
        code = await nextCode(tq, ctx.tenant.id, "DCR");
        await tq.query("INSERT INTO dna_change_requests (id, tenant_id, code, statement_id, kind, proposed_claim, reason, evidence, impact, status, owner_member_id, requested_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'open',$10,$11,$12,$12,1)", [id, ctx.tenant.id, code, s.id, body.kind, body.proposed_claim ?? null, body.reason, body.evidence ?? null, JSON.stringify(snapshot), owner, ctx.member.id, now]);
        if (owner) {
          await tq.query("INSERT INTO review_tasks (id, tenant_id, kind, object_id, title, assignee_member_id, status, due_at, dedupe_key, created_at) VALUES ($1,$2,'change_request',$3,$4,$5,'open',NULL,$6,$7) ON CONFLICT (tenant_id, dedupe_key) DO NOTHING", [newId("rvt"), ctx.tenant.id, id, `Rà soát đề nghị cập nhật ${s.code} (${code})`, owner, `dna_change_request:${id}`, now]);
          await notify(tq, { tenant_id: ctx.tenant.id, member_ids: [owner], category: "review", kind: "dna.change_request", title: `Đề nghị cập nhật ${s.code} chờ rà soát`, link: `/dna/statements/${s.id}`, object_type: "dna_change_request", object_id: id, actor_member_id: ctx.member.id, at: now });
        }
        await ctx.audit(tq, { action: "dna.change_requested", object_type: "dna_statement", object_id: s.id, summary: `${code}: đề nghị ${body.kind === "update" ? "cập nhật" : body.kind === "clarify" ? "làm rõ" : "ngừng dùng"} ${s.code}; ${impact.total} đối tượng phụ thuộc cần rà soát`, reason: body.reason, after: { change_request: code, impact_total: impact.total } });
        await ctx.outbox(tq, { aggregate_type: "dna_change_request", aggregate_id: id, aggregate_version: 1, type: "DnaChangeRequested", payload: { id, version: 1, statement_id: s.id } });
      });
      ctx.emit({ to: owner ? [owner, ctx.member.id] : [ctx.member.id], type: "dna.updated", data: { id: s.id } });
      return { status: 201, body: { data: { change_request: { id, code, status: { key: "open", ...CHANGE_REQUEST_STATUS.open } }, statement: { id: s.id, code: s.code, status: statusOf(s.status), version: Number(s.version) }, impact: { ...impact, preview_only: true, note: IMPACT_NOTE } }, meta: ctx.meta({ warnings: ["Tuyên bố chưa thay đổi; chủ sở hữu rà soát từng đối tượng phụ thuộc trước khi quyết định"] }) } };
    }, { required: true })
  );

  app.post("/api/v1/dna/change-requests/:id/decide", async (req, reply) =>
    withIdempotency(req, reply, "POST /dna/change-requests/:id/decide", async () => {
      const ctx = req.ctx;
      ctx.require("dna.read");
      const body = z.strictObject({ decision: z.enum(["accept", "reject"]), reason: zReason, expected_version: zExpectedVersion }).parse(req.body ?? {});
      const cr = (await ctx.q<{ id: string; code: string; statement_id: string; kind: string; proposed_claim: string | null; evidence: string | null; status: string; requested_by: string; version: number }>("SELECT id, code, statement_id, kind, proposed_claim, evidence, status, requested_by, version FROM dna_change_requests WHERE id = $1 OR code = $1", [(req.params as { id: string }).id]))[0];
      if (!cr) throw new DomainError("NOT_FOUND");
      const s = await loadStatement(ctx, cr.statement_id);
      if (!(ctx.has("dna.manage") || s.owner_member_id === ctx.member.id)) throw new DomainError("SCOPE_DENIED", "Chỉ chủ sở hữu tuyên bố hoặc người quản lý DNA quyết định");
      if (cr.status !== "open") throw new DomainError("ALREADY_DECIDED");
      assertVersion(cr.version, body.expected_version, "Đề nghị cập nhật");
      const retire = body.decision === "accept" && cr.kind === "retire";
      if (retire) {
        ctx.require("dna.verify");
        if (s.status !== "verified") throw new DomainError("CONFLICT", "Chỉ ngừng dùng tuyên bố đang hiện hành");
        ctx.requireStepUp();
      }
      const createNew = body.decision === "accept" && cr.kind !== "retire" && Boolean(cr.proposed_claim);
      const newIdv = createNew ? newId("dna") : null;
      const now = ctx.nowIso();
      let newCode: string | null = null;
      await ctx.tx(async (tq) => {
        const u = await tq.query("UPDATE dna_change_requests SET status = $3, decided_by = $4, decided_at = $5, decision_reason = $6, result_statement_id = $7, updated_at = $5, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'open' RETURNING id", [cr.id, body.expected_version, body.decision === "accept" ? "accepted" : "rejected", ctx.member.id, now, body.reason, newIdv]);
        if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Đề nghị vừa được cập nhật", { currentVersion: Number(cr.version) + 1 });
        if (createNew && newIdv) {
          newCode = await nextCode(tq, ctx.tenant.id, "DNA");
          // Bản mới Chờ xác minh, khai báo thay thế rõ ràng; người đề xuất là người tạo (để chủ sở hữu xác nhận độc lập)
          await tq.query(
            `INSERT INTO dna_statements (id, tenant_id, code, pillar, question_id, field_key, layer_id, claim, scope_label, language, source_document_id, source_version_id, source_anchor_id, source_label, evidence, classification, owner_member_id, verified_by, verified_at, review_due_at, status, origin, supersedes_id, created_by, created_at, updated_at, version)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL,NULL,NULL,NULL,$11,$12,$13,NULL,NULL,NULL,'pending_verification','manual',$14,$15,$16,$16,1)`,
            [newIdv, ctx.tenant.id, newCode, s.pillar, s.question_id, s.field_key, s.layer_id, cr.proposed_claim, s.scope_label, s.language, cr.evidence, s.classification, s.owner_member_id, s.status === "verified" ? s.id : null, cr.requested_by, now]
          );
          await ctx.audit(tq, { action: "dna.statement_proposed", object_type: "dna_statement", object_id: newIdv, summary: `${newCode} từ đề nghị ${cr.code} · Chờ xác minh`, after: { status: "pending_verification", supersedes: s.code } });
          await ctx.outbox(tq, { aggregate_type: "dna_statement", aggregate_id: newIdv, aggregate_version: 1, type: "DnaStatementProposed", payload: { id: newIdv, version: 1 } });
        }
        if (retire) {
          await tq.query("UPDATE dna_statements SET status = 'retired', updated_at = $2, version = version + 1 WHERE id = $1 AND status = 'verified'", [s.id, now]);
          await ctx.audit(tq, { action: "dna.statement_retired", object_type: "dna_statement", object_id: s.id, summary: `${s.code} ngừng dùng theo ${cr.code}`, reason: body.reason, before: { status: "verified" }, after: { status: "retired" } });
          await ctx.outbox(tq, { aggregate_type: "dna_statement", aggregate_id: s.id, aggregate_version: Number(s.version) + 1, type: "DnaStatementRetired", payload: { id: s.id, version: Number(s.version) + 1 } });
        }
        await tq.query("UPDATE review_tasks SET status = 'done', done_at = $2 WHERE kind = 'change_request' AND object_id = $1 AND status = 'open'", [cr.id, now]);
        await ctx.audit(tq, { action: `dna.change_request_${body.decision}`, object_type: "dna_change_request", object_id: cr.id, summary: `${cr.code} ${body.decision === "accept" ? "chấp nhận" : "không chấp nhận"}${newCode ? ` · tạo ${newCode}` : ""}`, reason: body.reason });
        await ctx.outbox(tq, { aggregate_type: "dna_change_request", aggregate_id: cr.id, aggregate_version: Number(cr.version) + 1, type: "DnaChangeRequestDecided", payload: { id: cr.id, version: Number(cr.version) + 1, decision: body.decision } });
        await notify(tq, { tenant_id: ctx.tenant.id, member_ids: [cr.requested_by], category: "review", kind: "dna.change_request_decided", title: `Đề nghị ${cr.code}: ${body.decision === "accept" ? "đã chấp nhận" : "không chấp nhận"}`, link: `/dna/statements/${s.id}`, object_type: "dna_change_request", object_id: cr.id, actor_member_id: ctx.member.id, at: now });
      });
      ctx.emit({ to: "tenant", type: "dna.updated", data: { id: s.id } });
      return { status: 200, body: { data: { change_request: { id: cr.id, code: cr.code, status: body.decision === "accept" ? "accepted" : "rejected" }, new_statement: newIdv ? { id: newIdv, code: newCode, status: statusOf("pending_verification") } : null }, meta: ctx.meta() } };
    }, { required: true })
  );
}

function questionState(statements: StatementView[], answers: { status: string }[]): { key: string; label: string; tone: Tone } {
  if (statements.some((s) => s.status.key === "verified")) return { key: "verified", label: "Đã có tuyên bố hiện hành", tone: "success" };
  if (statements.some((s) => s.status.key === "conflict")) return { key: "conflict", label: "Mâu thuẫn chờ xử lý", tone: "danger" };
  if (statements.some((s) => s.status.key === "pending_verification")) return { key: "pending", label: "Chờ xác minh", tone: "pending" };
  if (answers.some((a) => a.status === "draft")) return { key: "draft", label: "Có câu trả lời nháp", tone: "neutral" };
  return { key: "unconfirmed", label: UNCONFIRMED, tone: "neutral" };
}

export type { MemberLite };
