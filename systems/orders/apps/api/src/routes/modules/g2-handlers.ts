/**
 * G2 · đăng ký vào lõi: handler phê duyệt "contract_version" và "template_version", quyền tài liệu "contract_version" và
 * "signature_envelope", bộ kết xuất văn bản hợp đồng ("contract_version") và bản đã ký ("signed").
 * Snapshot phê duyệt trả ĐÚNG phiên bản/hash hiện hành của hợp đồng: có bản mới → yêu cầu cũ thành stale (M36, AC07).
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { assertTransition, diffClauses, renderClause } from "@taki/domain";
import { writeOutbox } from "@taki/runtime";
import type { Ctx } from "../../context";
import { iso, money } from "../../http";
import { requireContract } from "../../lib/access";
import { auditSystem, registerApprovalHandler, type ApprovalRow, type ObjectSnapshot } from "../../lib/approvals";
import { registerDocumentAccess, registerDocumentRenderer, type DocumentRow } from "../../lib/documents";
import { SIGN_METHODS, TEMPLATE_STATUS, applyAuthority, dmy, issuesOf, rq, signerCandidates, statusLabel, vnd, type ContractRow, type TemplateVersionRow, type VersionRow } from "./g2-common";

// ---------------------------------------------------------------- Phê duyệt nội dung hợp đồng / phụ lục

async function contractSnapshot(q: Queryable, versionId: string): Promise<ObjectSnapshot> {
  const r = rq(q);
  const asked = (await r<VersionRow>("SELECT * FROM contract_versions WHERE id = $1", [versionId]))[0];
  if (!asked) throw new DomainError("NOT_FOUND");
  const c = (await r<ContractRow>("SELECT * FROM contracts WHERE id = $1", [asked.contract_id]))[0];
  if (!c) throw new DomainError("NOT_FOUND");
  // Luôn chụp bản HIỆN HÀNH của hợp đồng: bản mới đến khi đang xem → version/hash khác yêu cầu → chặn quyết định trên bản cũ
  const v = c.current_version_id && c.current_version_id !== asked.id ? (await r<VersionRow>("SELECT * FROM contract_versions WHERE id = $1", [c.current_version_id]))[0] ?? asked : asked;
  const prev = (await r<VersionRow>("SELECT * FROM contract_versions WHERE contract_id = $1 AND version < $2 ORDER BY version DESC LIMIT 1", [c.id, v.version]))[0] ?? null;
  const tpl = (await r<TemplateVersionRow>("SELECT * FROM template_versions WHERE id = $1", [v.template_version_id]))[0] ?? null;
  const tname = tpl ? (await r<{ name: string }>("SELECT name FROM contract_templates WHERE id = $1", [tpl.template_id]))[0]?.name ?? null : null;
  const customer = (await r<{ display_name: string; legal_name: string }>("SELECT display_name, legal_name FROM customers WHERE id = $1", [c.customer_id]))[0];
  const order = (await r<{ id: string; code: string; current_obligation: string | null }>("SELECT o.id, o.code, o.current_obligation FROM contract_orders co JOIN orders o ON o.id = co.order_id WHERE co.contract_id = $1 ORDER BY o.code LIMIT 1", [c.id]))[0] ?? null;
  const req = (await r<{ requested_by: string; code: string; created_at: unknown }>("SELECT requested_by, code, created_at FROM approval_requests WHERE object_type = 'contract_version' AND object_id = $1 ORDER BY created_at DESC LIMIT 1", [v.id]))[0] ?? null;
  const requester = req ? (await r<{ id: string; full_name: string; display_name: string; title: string | null }>("SELECT id, full_name, display_name, title FROM members WHERE id = $1", [req.requested_by]))[0] ?? null : null;
  const cands = await signerCandidates(r, c);
  const parties = applyAuthority(v.content.parties ?? [], cands);
  const buyer = parties.find((p) => p.role === "buyer");
  const check = issuesOf(v.content, tpl?.variables ?? [], { kind: c.kind, obligation: money(order?.current_obligation ?? null), cands });
  const labelOf = (k: string) => tpl?.variables.find((x) => x.key === k)?.label ?? k;
  const changes: { label: string; before: string | null; after: string | null }[] = [];
  if (prev) {
    const A = prev.content;
    const B = v.content;
    for (const k of [...new Set([...Object.keys(A.variables ?? {}), ...Object.keys(B.variables ?? {})])]) if ((A.variables?.[k] ?? null) !== (B.variables?.[k] ?? null)) changes.push({ label: labelOf(k), before: A.variables?.[k] ?? null, after: B.variables?.[k] ?? null });
    for (const s of B.schedule ?? []) {
      const a = (A.schedule ?? []).find((x) => x.seq === s.seq);
      if (!a || a.due_date !== s.due_date || a.amount !== s.amount) changes.push({ label: `Đợt thanh toán ${s.seq}`, before: a ? `${dmy(a.due_date)} · ${vnd(a.amount)}` : null, after: `${dmy(s.due_date)} · ${vnd(s.amount)}` });
    }
    if ((A.total ?? null) !== (B.total ?? null)) changes.push({ label: "Giá trị", before: vnd(A.total), after: vnd(B.total) });
    for (const d of diffClauses(A.clauses ?? [], B.clauses ?? []).filter((x) => x.change !== "unchanged")) changes.push({ label: `${d.title} (${d.change === "added" ? "thêm" : d.change === "removed" ? "xoá" : "sửa"})`, before: d.before, after: d.after });
  }
  const vsTemplate = tpl ? diffClauses(tpl.clauses, v.content.clauses ?? []).filter((d) => d.change !== "unchanged") : [];
  return {
    version: v.version,
    content_hash: v.content_hash,
    amount: money(v.content.total ?? null),
    legal_entity_id: c.legal_entity_id,
    order_id: order?.id ?? null,
    code: `${c.code} v${v.version}`,
    preview: {
      kind: c.kind === "amendment" ? "Phụ lục" : "Hợp đồng",
      contract_id: c.id,
      contract_code: c.code,
      title: c.title,
      version_id: v.id,
      version: v.version,
      status: v.status,
      status_label: statusLabel(v.status),
      superseded_request: asked.id !== v.id ? { version: asked.version, content_hash: asked.content_hash, note: `Đã có phiên bản mới v${v.version}; yêu cầu cho v${asked.version} không còn áp dụng` } : null,
      content_hash: v.content_hash,
      document_id: v.document_id,
      document_hash: v.document_hash,
      customer: customer?.display_name ?? null,
      customer_legal_name: customer?.legal_name ?? null,
      order_code: order?.code ?? null,
      total: money(v.content.total ?? null),
      total_label: vnd(v.content.total ?? null),
      currency: c.currency,
      template: tname ? `${tname} v${tpl!.version}` : null,
      requested_by: requester ? { id: requester.id, name: requester.full_name, display_name: requester.display_name, title: requester.title } : null,
      requested_at: iso(req?.created_at ?? v.submitted_at),
      change_summary: v.change_summary,
      main_changes: changes.slice(0, 12),
      compared_with: prev ? `v${prev.version}` : null,
      clause_changes_vs_template: vsTemplate.map((d) => ({ key: d.key, title: d.title, change: d.change })),
      signers: parties.map((p) => ({ role: p.role, role_label: p.role === "buyer" ? "Bên mua" : "Bên bán", legal_name: p.legal_name, name: p.representative ?? null, title: p.representative_title ?? null, authority_verified: Boolean(p.authority_verified), authority_label: p.authority_verified ? "Đã xác minh" : "Cần kiểm tra hồ sơ" })),
      authority_summary: buyer?.authority_verified ? "Đã xác minh thẩm quyền ký" : "Cần kiểm tra hồ sơ thẩm quyền ký bên mua",
      issues: check.issues,
      missing_variables: check.missing_variables,
      ai_draft: v.ai_draft,
      ai_sources: v.ai_sources ?? [],
      ai_note: v.ai_draft ? "Có phần nội dung do AI gợi ý (bản nháp); người duyệt kiểm tra toàn bộ, AI không kết luận pháp lý" : null,
      link: `/contracts/${c.id}/compare?to=${v.version}`,
      editor_link: `/contracts/${c.id}/editor`
    }
  };
}

registerApprovalHandler("contract_version", {
  label: "Nội dung hợp đồng",
  snapshot: contractSnapshot,
  async onApproved(q, req, d) {
    const v = (await q.query<VersionRow>("SELECT * FROM contract_versions WHERE id = $1", [req.object_id])).rows[0];
    if (!v || v.status !== "pending_approval" || v.content_hash !== req.content_hash) throw new DomainError("APPROVAL_STALE", "Phiên bản không còn ở trạng thái chờ duyệt với đúng hash");
    assertTransition("contract_version", "pending_approval", "approved");
    await q.query("UPDATE contract_versions SET status = 'approved', approved_at = $2, approved_hash = content_hash, approval_id = $3 WHERE id = $1 AND status = 'pending_approval' AND content_hash = $4", [v.id, d.at, req.id, req.content_hash]);
    const c = (await q.query<{ id: string; version: number; code: string; legal_entity_id: string }>("UPDATE contracts SET legal_status = 'approved', updated_at = $2, version = version + 1 WHERE id = $1 AND current_version_id = $3 RETURNING id, version, code, legal_entity_id", [v.contract_id, d.at, v.id])).rows[0];
    if (!c) throw new DomainError("APPROVAL_STALE", "Hợp đồng đã có phiên bản khác");
    await writeOutbox(q, { tenant_id: d.tenant_id, legal_entity_id: c.legal_entity_id, aggregate_type: "contract", aggregate_id: c.id, aggregate_version: c.version, type: "ContractVersionApproved", payload: { contract_id: c.id, version_id: v.id, version: v.version, content_hash: v.content_hash, approval_id: req.id }, correlation_id: d.trace_id, actor_ref: d.decided_by, at: d.at });
  },
  async onRejected(q, req, d) {
    const st = (await q.query<{ state: string }>("SELECT state FROM approval_requests WHERE id = $1", [req.id])).rows[0]?.state;
    const to = st === "withdrawn" ? "draft" : "changes_requested";
    const v = (await q.query<VersionRow>("SELECT * FROM contract_versions WHERE id = $1", [req.object_id])).rows[0];
    if (!v || v.status !== "pending_approval") return;
    assertTransition("contract_version", "pending_approval", to);
    await q.query(`UPDATE contract_versions SET status = $2${to === "draft" ? ", submitted_at = NULL, edit_version = edit_version + 1" : ""} WHERE id = $1`, [v.id, to]);
    await q.query("UPDATE contracts SET legal_status = $2, updated_at = $3, version = version + 1 WHERE id = $1 AND current_version_id = $4", [v.contract_id, to, d.at, v.id]);
    await auditSystem(q, d.tenant_id, { action: to === "draft" ? "contract.submission_withdrawn" : "contract.changes_requested", object_type: "contract_version", object_id: v.id, summary: to === "draft" ? `Rút yêu cầu duyệt; v${v.version} trở lại nháp` : `v${v.version} cần sửa theo ý kiến người duyệt`, at: d.at, trace_id: d.trace_id });
  },
  // Mã hợp đồng (HD-204, PL-201-02) dùng được như id ở route web/API; không có mã thì về chi tiết phê duyệt
  link: (req: ApprovalRow) => {
    const code = (req.object_code ?? "").split(" ")[0];
    return code ? `/contracts/${encodeURIComponent(code)}` : `/approvals/${req.id}`;
  }
});

// ---------------------------------------------------------------- Phê duyệt phiên bản mẫu

async function templateSnapshot(q: Queryable, versionId: string): Promise<ObjectSnapshot> {
  const r = rq(q);
  const v = (await r<TemplateVersionRow>("SELECT * FROM template_versions WHERE id = $1", [versionId]))[0];
  if (!v) throw new DomainError("NOT_FOUND");
  const t = (await r<{ id: string; name: string; current_version_id: string | null; language: string }>("SELECT id, name, current_version_id, language FROM contract_templates WHERE id = $1", [v.template_id]))[0];
  const cur = t?.current_version_id && t.current_version_id !== v.id ? (await r<TemplateVersionRow>("SELECT * FROM template_versions WHERE id = $1", [t.current_version_id]))[0] ?? null : null;
  const le = (await r<{ legal_entity_id: string }>("SELECT legal_entity_id FROM approval_requests WHERE object_type = 'template_version' AND object_id = $1 ORDER BY created_at DESC LIMIT 1", [v.id]))[0]?.legal_entity_id ?? (await r<{ id: string }>("SELECT id FROM legal_entities ORDER BY code LIMIT 1"))[0]?.id;
  const diff = cur ? diffClauses(cur.clauses, v.clauses).filter((d) => d.change !== "unchanged") : [];
  return {
    version: v.version,
    content_hash: v.content_hash,
    amount: null,
    legal_entity_id: le,
    order_id: null,
    code: `${t?.name ?? "Mẫu"} v${v.version}`,
    preview: {
      kind: "Phiên bản mẫu hợp đồng",
      template_id: t?.id,
      template: t?.name,
      version: v.version,
      status: v.status,
      status_label: TEMPLATE_STATUS[v.status]?.label ?? v.status,
      content_hash: v.content_hash,
      effective_from: v.effective_from ? String(iso(v.effective_from)).slice(0, 10) : null,
      language: t?.language,
      change_note: v.change_note,
      compared_with: cur ? `v${cur.version}` : null,
      clause_changes: diff.map((d) => ({ key: d.key, title: d.title, change: d.change, locked: Boolean(v.clauses.find((c) => c.key === d.key)?.locked ?? cur?.clauses.find((c) => c.key === d.key)?.locked) })),
      variables: v.variables,
      note: "Sửa mẫu không cập nhật hợp đồng đã phát hành; hợp đồng mới soạn sau khi duyệt mới dùng phiên bản này",
      link: "/contracts/templates"
    }
  };
}

registerApprovalHandler("template_version", {
  label: "Phiên bản mẫu hợp đồng",
  snapshot: templateSnapshot,
  async onApproved(q, req, d) {
    const v = (await q.query<TemplateVersionRow>("SELECT * FROM template_versions WHERE id = $1", [req.object_id])).rows[0];
    if (!v || v.status !== "pending_approval" || v.content_hash !== req.content_hash) throw new DomainError("APPROVAL_STALE", "Phiên bản mẫu đã thay đổi");
    assertTransition("template_version", "pending_approval", "approved");
    const t = (await q.query<{ current_version_id: string | null }>("SELECT current_version_id FROM contract_templates WHERE id = $1", [v.template_id])).rows[0];
    if (t?.current_version_id && t.current_version_id !== v.id) {
      const old = (await q.query<{ status: string }>("SELECT status FROM template_versions WHERE id = $1", [t.current_version_id])).rows[0];
      if (old?.status === "approved") await q.query("UPDATE template_versions SET status = 'retired' WHERE id = $1", [t.current_version_id]);
    }
    await q.query("UPDATE template_versions SET status = 'approved', approved_by = $2, approved_at = $3 WHERE id = $1", [v.id, d.decided_by, d.at]);
    await q.query("UPDATE contract_templates SET current_version_id = $2 WHERE id = $1", [v.template_id, v.id]);
    await writeOutbox(q, { tenant_id: d.tenant_id, aggregate_type: "template_version", aggregate_id: v.id, aggregate_version: v.version, type: "TemplateVersionApproved", payload: { template_id: v.template_id, version_id: v.id, version: v.version, content_hash: v.content_hash }, correlation_id: d.trace_id, actor_ref: d.decided_by, at: d.at });
  },
  async onRejected(q, req, d) {
    const v = (await q.query<TemplateVersionRow>("SELECT * FROM template_versions WHERE id = $1", [req.object_id])).rows[0];
    if (!v || v.status !== "pending_approval") return;
    assertTransition("template_version", "pending_approval", "draft");
    await q.query("UPDATE template_versions SET status = 'draft', edit_version = edit_version + 1 WHERE id = $1", [v.id]);
    await auditSystem(q, d.tenant_id, { action: "template.returned_to_draft", object_type: "template_version", object_id: v.id, summary: `Mẫu v${v.version} trở lại nháp`, at: d.at, trace_id: d.trace_id });
  },
  link: () => "/contracts/templates"
});

// ---------------------------------------------------------------- Quyền tài liệu (kiểm tra lại mỗi lần cấp link/tải)

async function canReadContract(ctx: Ctx, contractId: string): Promise<boolean> {
  if (!ctx.has("contract.read")) return false;
  try {
    await requireContract(ctx, contractId);
    return true;
  } catch {
    return false;
  }
}

registerDocumentAccess("contract_version", async (ctx, versionId) => {
  const v = (await ctx.q<{ contract_id: string }>("SELECT contract_id FROM contract_versions WHERE id = $1", [versionId]))[0];
  return v ? canReadContract(ctx, v.contract_id) : false;
});

registerDocumentAccess("signature_envelope", async (ctx, envId) => {
  const v = (await ctx.q<{ contract_id: string }>("SELECT v.contract_id FROM signature_envelopes e JOIN contract_versions v ON v.id = e.contract_version_id WHERE e.id = $1", [envId]))[0];
  return v ? canReadContract(ctx, v.contract_id) : false;
});

// ---------------------------------------------------------------- Kết xuất văn bản (MÔ PHỎNG, không có giá trị pháp lý)

function renderContractText(c: ContractRow, v: VersionRow, docHash: string, extra: string[] = []): string {
  const content = v.content;
  const vars = content.variables ?? {};
  const lines: string[] = [];
  lines.push("BẢN KẾT XUẤT MÔ PHỎNG · KHÔNG CÓ GIÁ TRỊ PHÁP LÝ · KHÔNG GỬI KHÁCH THẬT");
  lines.push("");
  lines.push(`${c.kind === "amendment" ? "PHỤ LỤC" : "HỢP ĐỒNG"} ${c.code} · phiên bản v${v.version} · ${statusLabel(v.status)}`);
  lines.push(c.title);
  lines.push(`Hash nội dung: ${v.content_hash}`);
  lines.push(`Hash tài liệu: ${docHash}`);
  if (v.ai_draft) lines.push(`Có phần nội dung do AI gợi ý (nguồn: ${(v.ai_sources ?? []).map((s) => s.label).join("; ") || "chưa ghi"}); đã được người chịu trách nhiệm xem toàn bộ.`);
  lines.push("");
  lines.push("CÁC BÊN");
  for (const p of content.parties ?? []) lines.push(`- ${p.role === "buyer" ? "Bên mua" : "Bên bán"}: ${p.legal_name ?? "[chưa điền]"}${p.tax_code ? ` · MST ${p.tax_code}` : ""}; đại diện: ${p.representative ?? "[chưa điền]"}${p.representative_title ? ` (${p.representative_title})` : ""}`);
  lines.push("");
  for (const cl of content.clauses ?? []) {
    lines.push(cl.title.toUpperCase());
    lines.push(renderClause(cl.text, vars));
    lines.push("");
  }
  if ((content.schedule ?? []).length) {
    lines.push("PHỤ LỤC LỊCH THU");
    for (const s of content.schedule) lines.push(`- ${s.label}: ${vnd(s.amount)} · hạn ${dmy(s.due_date)}`);
    lines.push(`Tổng: ${vnd(content.total)}`);
    lines.push("");
  } else if (content.total) lines.push(`Giá trị: ${vnd(content.total)}`);
  if ((content.obligations ?? []).length) {
    lines.push("MỐC VÀ NGHĨA VỤ");
    for (const o of content.obligations) lines.push(`- ${o.title}: ${dmy(o.due_date)} · ${o.owner ?? "chưa phân công"}`);
    lines.push("");
  }
  lines.push(...extra);
  return lines.join("\n");
}

registerDocumentRenderer("contract_version", async (ctx: Ctx, doc: DocumentRow) => {
  const v = (await ctx.q<VersionRow>("SELECT * FROM contract_versions WHERE id = $1", [doc.object_id]))[0];
  const c = v ? (await ctx.q<ContractRow>("SELECT * FROM contracts WHERE id = $1", [v.contract_id]))[0] : null;
  if (!v || !c) throw new DomainError("NOT_FOUND");
  return { mime: "text/plain; charset=utf-8", body: renderContractText(c, v, doc.sha256, ["CHỮ KÝ: phần ký do nhà cung cấp ký thêm vào bản này sau khi gửi ký."]) };
});

registerDocumentRenderer("signed", async (ctx: Ctx, doc: DocumentRow) => {
  const envId = doc.storage_key.split(":")[2];
  const env = (await ctx.q<{ id: string; contract_version_id: string; method: string; external_id: string | null; completed_at: unknown }>("SELECT id, contract_version_id, method, external_id, completed_at FROM signature_envelopes WHERE id = $1", [envId]))[0];
  const v = env ? (await ctx.q<VersionRow>("SELECT * FROM contract_versions WHERE id = $1", [env.contract_version_id]))[0] : null;
  const c = v ? (await ctx.q<ContractRow>("SELECT * FROM contracts WHERE id = $1", [v.contract_id]))[0] : null;
  if (!env || !v || !c) throw new DomainError("NOT_FOUND");
  const signers = await ctx.q<{ seq: number; party_role: string; name: string; title: string | null; status: string; signed_at: unknown }>("SELECT seq, party_role, name, title, status, signed_at FROM envelope_signers WHERE envelope_id = $1 ORDER BY seq", [env.id]);
  const extra = ["BẢN ĐÃ KÝ (MÔ PHỎNG)", `Yêu cầu ký: ${env.external_id ?? env.id} · phương thức ${SIGN_METHODS[env.method]?.label ?? env.method}`, ...signers.map((s) => `- Bước ${s.seq} ${s.party_role === "buyer" ? "bên mua" : "bên bán"}: ${s.name}${s.title ? ` (${s.title})` : ""} · ${s.status === "signed" ? `đã ký ${iso(s.signed_at)}` : s.status}`), `Hoàn tất: ${iso(env.completed_at) ?? "chưa"}`, "Chữ ký mô phỏng không khẳng định đáp ứng yêu cầu pháp lý của chữ ký điện tử/chữ ký số."];
  return { mime: "text/plain; charset=utf-8", body: renderContractText(c, v, doc.sha256, extra) };
});
