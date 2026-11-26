/**
 * G2 · dùng chung cho hợp đồng, mẫu, ký: schema nội dung, chuẩn hoá nội dung từ máy chủ (điều khoản khoá, thẩm quyền,
 * tổng), kiểm tra bộ soạn thảo, nhãn trạng thái, trình bày phiên bản.
 * Quy ước: hàm nhận `Rq` (truy vấn trả mảng dòng) chạy được cả ngoài transaction (ctx.q) và trong transaction (rq(q)).
 */
import type { Queryable } from "@taki/db";
import { z } from "zod";
import { CONTRACT_STATUS, DomainError, EFFECTIVE_STATUS, zDate, zMoney, zPositiveMoney } from "@taki/contracts";
import { contractIssues, missingVariables, type Clause, type ContractContent, type TemplateVariable } from "@taki/domain";
import { contentHash } from "@taki/domain/server";
import type { Ctx } from "../../context";
import { dateStr, iso, money } from "../../http";
import { lite, type MemberLite } from "../../lib/common";

export type Rq = <T = any>(sql: string, params?: unknown[]) => Promise<T[]>;
export const rq = (q: Queryable): Rq => async (sql, params) => (await q.query(sql, params)).rows as any[];
export const cq = (ctx: Ctx): Rq => (sql, params) => ctx.q(sql, params) as Promise<any[]>;

// ---------------------------------------------------------------- Nhãn

export const ENVELOPE_STATUS: Record<string, { label: string; tone: "success" | "warning" | "danger" | "info" | "neutral" | "pending" }> = {
  creating: { label: "Đang tạo yêu cầu ký", tone: "pending" },
  unknown: { label: "Chưa rõ kết quả · cần tra soát", tone: "warning" },
  sent: { label: "Đã gửi ký", tone: "pending" },
  partially_signed: { label: "Đã ký một phần", tone: "pending" },
  completed: { label: "Đã ký đủ", tone: "success" },
  declined: { label: "Bị từ chối ký", tone: "danger" },
  expired: { label: "Hết hạn ký", tone: "danger" },
  voided: { label: "Đã thu hồi", tone: "neutral" },
  failed: { label: "Gửi lỗi", tone: "danger" }
};

export const SIGNER_STATUS: Record<string, string> = { pending: "Chưa gửi", sent: "Chờ ký", signed: "Đã ký", declined: "Từ chối ký" };

/** Phương thức ký: phân biệt rõ, không coi OTP/ảnh chữ ký là chữ ký số (đặc tả mục 6). */
export const SIGN_METHODS: Record<string, { label: string; description: string }> = {
  e_acceptance: { label: "Chấp thuận điện tử", description: "Người ký bấm đồng ý trên tài liệu đã khoá hash. Chỉ là bằng chứng chấp thuận; giá trị pháp lý cho từng loại giao dịch do chủ quy trình và pháp chế quyết định." },
  e_signature: { label: "Ký điện tử", description: "Chữ ký điện tử qua nhà cung cấp (xác thực người ký theo kênh đã xác minh). OTP hoặc ảnh chữ ký KHÔNG mặc định đáp ứng mọi yêu cầu ký." },
  digital_signature: { label: "Ký số", description: "Chữ ký số dùng chứng thư số của người ký. Cần nhà cung cấp hỗ trợ và chính sách pháp lý đã duyệt." },
  offline_upload: { label: "Ký ngoài hệ thống", description: "Tải bản đã ký ngoài hệ thống; cần nguồn, người kiểm tra và trạng thái xác minh riêng." }
};

export const TEMPLATE_STATUS: Record<string, { label: string; tone: "success" | "warning" | "danger" | "info" | "neutral" | "pending" }> = {
  draft: { label: "Đang sửa", tone: "warning" },
  pending_approval: { label: "Chờ duyệt", tone: "pending" },
  approved: { label: "Đã duyệt", tone: "success" },
  retired: { label: "Ngừng dùng", tone: "neutral" }
};

export const DEAL_TYPE_LABEL: Record<string, string> = { b2b_coaching: "theo giai đoạn", b2c_course: "theo khoá", ai_implementation: "nghiệm thu", amendment: "Điều chỉnh khối lượng" };

export function appliesLabel(t: { deal_type: string; party_kind: string }): string {
  if (t.deal_type === "amendment") return DEAL_TYPE_LABEL.amendment;
  return `${t.party_kind === "individual" ? "Cá nhân" : "Tổ chức"} · ${DEAL_TYPE_LABEL[t.deal_type] ?? t.deal_type}`;
}

export const OBLIGATION_STATUS: Record<string, { label: string; tone: "success" | "warning" | "danger" | "info" | "neutral" | "pending" }> = {
  preparing: { label: "Đang chuẩn bị", tone: "pending" },
  not_due: { label: "Chưa tới hạn", tone: "neutral" },
  due: { label: "Đến hạn", tone: "warning" },
  done: { label: "Đã hoàn thành", tone: "success" },
  overdue: { label: "Quá hạn", tone: "danger" },
  waived: { label: "Miễn thực hiện", tone: "neutral" }
};

export const statusLabel = (s: string | null | undefined) => (s ? CONTRACT_STATUS[s]?.label ?? s : null);
export const effectiveLabel = (s: string | null | undefined) => (s ? EFFECTIVE_STATUS[s]?.label ?? s : null);

/** Định dạng VND bằng xử lý chuỗi (không qua số thực): "-6000000" → "−6.000.000 đ". */
export function vnd(v: string | null | undefined): string {
  if (v === null || v === undefined || v === "") return "Chưa xác định";
  const s = String(v).trim();
  const neg = s.startsWith("-");
  const [int] = s.replace(/^[-+]/, "").split(".");
  return `${neg ? "−" : ""}${int.replace(/^0+(?=\d)/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ".")} đ`;
}

export function dmy(d: string | null | undefined): string {
  if (!d) return "Chưa xác định";
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d.split("-").reverse().join("/") : d;
}

export function maskEmail(e: string | null | undefined): string | null {
  if (!e) return null;
  const [u, dom] = e.split("@");
  if (!dom) return "•••";
  return `${u.slice(0, 1)}•••@${dom}`;
}

// ---------------------------------------------------------------- Schema nội dung (client gửi; máy chủ chuẩn hoá lại)

const zText = (max: number) => z.string().trim().max(max);
export const zClause = z.strictObject({ key: z.string().regex(/^[a-z0-9_]{1,40}$/, "Khoá điều khoản chỉ gồm chữ thường, số, gạch dưới"), title: zText(200).min(1, "Cần tiêu đề điều khoản"), text: z.string().max(5000), locked: z.boolean().optional() });
export const zParty = z.strictObject({
  role: z.enum(["seller", "buyer"]),
  legal_name: zText(300).nullable(),
  tax_code: zText(40).nullable().optional(),
  address: zText(400).nullable().optional(),
  representative: zText(200).nullable().optional(),
  representative_title: zText(200).nullable().optional(),
  authority_verified: z.boolean().optional()
});
export const zObligationItem = z.strictObject({ key: z.string().regex(/^[a-z0-9_]{1,40}$/), title: zText(200).min(1), due_date: zDate.nullable(), owner: zText(120).nullable() });
export const zScheduleItem = z.strictObject({ seq: z.number().int().min(1).max(60), label: zText(120).min(1), due_date: zDate.nullable(), amount: zPositiveMoney });
export const zContent = z.strictObject({
  template_version_id: z.string().max(80).nullable(),
  parties: z.array(zParty).min(1).max(4),
  variables: z.record(z.string().max(80), z.string().max(2000).nullable()),
  clauses: z.array(zClause).min(1).max(60),
  obligations: z.array(zObligationItem).max(40),
  schedule: z.array(zScheduleItem).max(24),
  total: zMoney.nullable(),
  currency: z.string().max(3),
  amendment: z.record(z.string(), z.unknown()).optional()
});
export type ContentInput = z.infer<typeof zContent>;
export const zAiSources = z.array(z.strictObject({ label: zText(200).min(1), ref: zText(200).min(1) })).max(20);

// ---------------------------------------------------------------- Dòng dữ liệu

export interface ContractRow {
  id: string;
  code: string;
  kind: "contract" | "amendment";
  parent_contract_id: string | null;
  legal_entity_id: string;
  customer_id: string;
  currency: string;
  title: string;
  owner_member_id: string | null;
  template_id: string | null;
  current_version_id: string | null;
  signed_version_id: string | null;
  legal_status: string;
  effective_status: string;
  effective_from: unknown;
  effective_rule: Record<string, any>;
  effective_set_by: string | null;
  effective_set_at: unknown;
  dataset: string;
  is_demo: boolean;
  created_at: unknown;
  updated_at: unknown;
  version: number;
}

export interface VersionRow {
  id: string;
  contract_id: string;
  version: number;
  status: string;
  template_version_id: string | null;
  content: ContractContent & { amendment?: Record<string, any> };
  content_hash: string;
  document_id: string | null;
  document_hash: string | null;
  ai_draft: boolean;
  ai_sources: { label: string; ref: string }[] | null;
  edit_version: number;
  change_summary: string | null;
  created_by: string;
  created_at: unknown;
  submitted_at: unknown;
  approved_at: unknown;
  approved_hash: string | null;
  approval_id: string | null;
  superseded_by: string | null;
}

export interface TemplateVersionRow {
  id: string;
  template_id: string;
  version: number;
  status: string;
  variables: TemplateVariable[];
  clauses: Clause[];
  effective_from: unknown;
  content_hash: string;
  change_note: string | null;
  approved_by: string | null;
  approved_at: unknown;
  created_by: string;
  created_at: unknown;
  edit_version: number;
}

export interface OrderLite {
  id: string;
  code: string;
  status: string;
  legal_entity_id: string;
  customer_id: string;
  currency: string;
  current_obligation: string | null;
  owner_member_id: string | null;
  dataset: string;
  buyer_snapshot: Record<string, any>;
  contract_required: boolean;
}

export async function loadVersions(r: Rq, contractId: string): Promise<VersionRow[]> {
  return r<VersionRow>("SELECT * FROM contract_versions WHERE contract_id = $1 ORDER BY version", [contractId]);
}

export async function loadOrdersOf(r: Rq, contractId: string): Promise<OrderLite[]> {
  const rows = await r<OrderLite>(
    "SELECT o.id, o.code, o.status, o.legal_entity_id, o.customer_id, o.currency, o.current_obligation, o.owner_member_id, o.dataset, o.buyer_snapshot, o.contract_required FROM contract_orders co JOIN orders o ON o.id = co.order_id WHERE co.contract_id = $1 ORDER BY o.code",
    [contractId]
  );
  return rows.map((o) => ({ ...o, current_obligation: money(o.current_obligation) }));
}

export async function loadTemplateVersion(r: Rq, id: string | null | undefined): Promise<TemplateVersionRow | null> {
  if (!id) return null;
  return (await r<TemplateVersionRow>("SELECT * FROM template_versions WHERE id = $1", [id]))[0] ?? null;
}

// ---------------------------------------------------------------- Thẩm quyền người ký (dữ liệu sống, không tin cờ client gửi)

export interface SignerCandidate {
  party_role: "seller" | "buyer";
  contact_id: string | null;
  member_id: string | null;
  name: string;
  title: string | null;
  email_masked: string | null;
  channel_ok: boolean;
  authority_verified: boolean;
  authority_ref: string | null;
  authority_source: "contact_record" | "contract_check" | "role_director" | null;
  verified_by: string | null;
  verified_at: string | null;
}

/** Ứng viên ký của hợp đồng: liên hệ có vai trò ký/mua của khách + thành viên giám đốc của bên bán, kèm trạng thái xác minh. */
export async function signerCandidates(r: Rq, contract: { id: string; customer_id: string }): Promise<SignerCandidate[]> {
  const contacts = await r<{ id: string; full_name: string; title: string | null; email: string | null; roles: string[]; authority_verified: boolean; authority_ref: string | null; authority_verified_by: string | null }>(
    "SELECT id, full_name, title, email, roles, authority_verified, authority_ref, authority_verified_by FROM customer_contacts WHERE customer_id = $1 ORDER BY full_name",
    [contract.customer_id]
  );
  const members = await r<{ id: string; full_name: string; title: string | null; email: string; roles: string[] }>(
    "SELECT m.id, m.full_name, m.title, m.email, ms.roles FROM members m JOIN memberships ms ON ms.member_id = m.id AND ms.status = 'active' WHERE m.status = 'active' AND ms.roles && ARRAY['director','legal']::text[] ORDER BY m.full_name"
  );
  const checks = await r<{ contact_id: string | null; member_id: string | null; authority_ref: string; channel_verified: boolean; verified_by: string; verified_at: unknown }>(
    "SELECT contact_id, member_id, authority_ref, channel_verified, verified_by, verified_at FROM contract_signer_checks WHERE contract_id = $1 ORDER BY verified_at DESC",
    [contract.id]
  );
  const out: SignerCandidate[] = [];
  for (const c of contacts) {
    if (!c.roles?.some((x) => x === "signer" || x === "buyer")) continue;
    const chk = checks.find((k) => k.contact_id === c.id);
    const verified = Boolean(c.authority_verified || chk);
    out.push({ party_role: "buyer", contact_id: c.id, member_id: null, name: c.full_name, title: c.title, email_masked: maskEmail(c.email), channel_ok: Boolean(c.email), authority_verified: verified, authority_ref: chk?.authority_ref ?? c.authority_ref, authority_source: chk ? "contract_check" : c.authority_verified ? "contact_record" : null, verified_by: chk?.verified_by ?? c.authority_verified_by, verified_at: chk ? iso(chk.verified_at) : null });
  }
  for (const m of members) {
    const chk = checks.find((k) => k.member_id === m.id);
    const director = m.roles.includes("director");
    if (!director && !chk) continue;
    out.push({ party_role: "seller", contact_id: null, member_id: m.id, name: m.full_name, title: m.title, email_masked: maskEmail(m.email), channel_ok: Boolean(m.email), authority_verified: director || Boolean(chk), authority_ref: chk?.authority_ref ?? (director ? "Người đại diện theo quyết định bổ nhiệm (hồ sơ nội bộ)" : null), authority_source: chk ? "contract_check" : director ? "role_director" : null, verified_by: chk?.verified_by ?? null, verified_at: chk ? iso(chk.verified_at) : null });
  }
  return out;
}

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

/** Gắn cờ thẩm quyền theo dữ liệu xác minh hiện có (cờ trong nội dung client gửi bị bỏ qua). */
export function applyAuthority(parties: ContractContent["parties"], cands: SignerCandidate[]): ContractContent["parties"] {
  return parties.map((p) => {
    const c = cands.find((x) => x.party_role === p.role && norm(x.name) === norm(p.representative));
    return { ...p, authority_verified: Boolean(c?.authority_verified) };
  });
}

// ---------------------------------------------------------------- Chuẩn hoá nội dung + kiểm tra

/**
 * Chuẩn hoá nội dung trước khi lưu: mẫu theo phiên bản đang dùng, điều khoản khoá phải giữ nguyên chữ của mẫu đã duyệt,
 * tổng theo nghĩa vụ đơn (hợp đồng) hoặc giữ nguyên (phụ lục), tiền tệ theo hợp đồng, thẩm quyền theo dữ liệu xác minh.
 */
export function normalizeContent(input: ContentInput, o: { tpl: TemplateVersionRow | null; kind: "contract" | "amendment"; currency: string; obligation: string | null; prevTotal: string | null; prevAmendment?: Record<string, any> | undefined; cands: SignerCandidate[] }): ContractContent & { amendment?: Record<string, any> } {
  const fieldErrors: Record<string, string> = {};
  const tplClauses = o.tpl?.clauses ?? [];
  const lockedKeys = new Set(tplClauses.filter((c) => c.locked).map((c) => c.key));
  for (const t of tplClauses.filter((c) => c.locked)) {
    const c = input.clauses.find((x) => x.key === t.key);
    if (!c) fieldErrors[`clauses.${t.key}`] = `Không được bỏ điều khoản khoá "${t.title}"`;
    else if (c.text !== t.text || c.title !== t.title) fieldErrors[`clauses.${t.key}`] = `Điều khoản khoá "${t.title}" chỉ sửa bằng phiên bản mẫu mới đã duyệt`;
  }
  const keys = new Set<string>();
  for (const c of input.clauses) {
    if (keys.has(c.key)) fieldErrors[`clauses.${c.key}`] = "Khoá điều khoản bị trùng";
    keys.add(c.key);
  }
  const seqs = new Set<number>();
  for (const s of input.schedule) {
    if (seqs.has(s.seq)) fieldErrors[`schedule.${s.seq}`] = "Số thứ tự đợt bị trùng";
    seqs.add(s.seq);
  }
  if (Object.keys(fieldErrors).length) throw new DomainError("VALIDATION_FAILED", "Nội dung hợp đồng chưa hợp lệ", { fieldErrors });
  const clauses: Clause[] = input.clauses.map((c) => ({ key: c.key, title: c.title, text: c.text, locked: lockedKeys.has(c.key) }));
  const variables: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(input.variables)) variables[k] = v === null || v.trim() === "" ? null : v.trim();
  const out: ContractContent & { amendment?: Record<string, any> } = {
    template_version_id: o.tpl?.id ?? input.template_version_id,
    parties: applyAuthority(input.parties.map((p) => ({ role: p.role, legal_name: p.legal_name, tax_code: p.tax_code ?? null, address: p.address ?? null, representative: p.representative ?? null, representative_title: p.representative_title ?? null })), o.cands),
    variables,
    clauses,
    obligations: input.obligations.map((x) => ({ key: x.key, title: x.title, due_date: x.due_date, owner: x.owner })),
    schedule: [...input.schedule].sort((a, b) => a.seq - b.seq).map((s) => ({ seq: s.seq, label: s.label, due_date: s.due_date, amount: money(s.amount)! })),
    total: o.kind === "contract" ? o.obligation : o.prevTotal,
    currency: o.currency
  };
  if (o.kind === "amendment" && o.prevAmendment) out.amendment = o.prevAmendment;
  return out;
}

export interface IssueOut {
  code: string;
  message: string;
  blocking: boolean;
  key?: string;
}

/** Kiểm tra bộ soạn thảo (mục 5) với thẩm quyền theo dữ liệu sống. Phụ lục không bắt buộc mốc bàn giao. */
export function issuesOf(content: ContractContent, vars: TemplateVariable[], o: { kind: "contract" | "amendment"; obligation: string | null; cands: SignerCandidate[] }) {
  const live: ContractContent = { ...content, parties: applyAuthority(content.parties ?? [], o.cands) };
  const missing = missingVariables(vars, live.variables ?? {}).map((v) => ({ key: v.key, label: v.label }));
  const raw = contractIssues(live, vars, o.kind === "contract" ? o.obligation : null);
  const issues: IssueOut[] = raw.map((i) => {
    if (o.kind === "amendment" && i.code === "MILESTONE_MISSING") return { ...i, blocking: false, message: "Phụ lục chưa có mốc thực hiện riêng (không bắt buộc)" };
    if (i.code === "VARIABLE_MISSING") {
      const m = missing.find((x) => i.message.includes(`"${x.label}"`));
      return { ...i, key: m?.key };
    }
    return i;
  });
  const blocking = issues.filter((i) => i.blocking);
  const authorityOk = !issues.some((i) => i.code === "AUTHORITY_UNVERIFIED");
  return { issues, missing_variables: missing, blocking, can_submit: blocking.length === 0, authority_ok: authorityOk };
}

/** Danh sách điều kiện thiếu cho GATE_FAILED: biến trước, rồi lỗi chặn khác. */
export function gateMissing(r: ReturnType<typeof issuesOf>): { key: string; label: string }[] {
  const out = r.missing_variables.map((m) => ({ key: m.key, label: `Biến bắt buộc chưa điền: ${m.label}` }));
  for (const i of r.blocking) if (i.code !== "VARIABLE_MISSING") out.push({ key: i.code, label: i.message });
  return out;
}

export function documentHashOf(contentHashValue: string): string {
  return contentHash({ render: contentHashValue, format: "pdf-demo" });
}

// ---------------------------------------------------------------- Trình bày

export function presentVersion(v: VersionRow, people: Map<string, MemberLite>, extra: { approval_code?: string | null; approval_state?: string | null } = {}) {
  return {
    id: v.id,
    version: v.version,
    status: v.status,
    status_label: statusLabel(v.status),
    template_version_id: v.template_version_id,
    content_hash: v.content_hash,
    document_id: v.document_id,
    document_hash: v.document_hash,
    edit_version: v.edit_version,
    change_summary: v.change_summary,
    ai_draft: v.ai_draft,
    ai_sources: v.ai_sources ?? [],
    created_by: v.created_by,
    created_by_member: lite(people, v.created_by),
    created_at: iso(v.created_at),
    submitted_at: iso(v.submitted_at),
    approved_at: iso(v.approved_at),
    approved_hash: v.approved_hash,
    approval_id: v.approval_id,
    approval_code: extra.approval_code ?? null,
    approval_state: extra.approval_state ?? null,
    superseded_by: v.superseded_by,
    hash_locked: ["pending_approval", "approved", "signing", "signed"].includes(v.status)
  };
}

export function presentContractCore(c: ContractRow) {
  return {
    id: c.id,
    code: c.code,
    kind: c.kind,
    parent_contract_id: c.parent_contract_id,
    title: c.title,
    legal_entity_id: c.legal_entity_id,
    customer_id: c.customer_id,
    currency: c.currency,
    owner_member_id: c.owner_member_id,
    template_id: c.template_id,
    current_version_id: c.current_version_id,
    signed_version_id: c.signed_version_id,
    legal_status: c.legal_status,
    legal_status_label: statusLabel(c.legal_status),
    effective_status: c.effective_status,
    effective_status_label: effectiveLabel(c.effective_status),
    effective_from: dateStr(c.effective_from),
    effective_rule: c.effective_rule ?? {},
    effective_set_by: c.effective_set_by,
    effective_set_at: iso(c.effective_set_at),
    dataset: c.dataset,
    created_at: iso(c.created_at),
    updated_at: iso(c.updated_at),
    version: c.version
  };
}

/** Nhãn pháp lý chi tiết cho danh sách: "Chờ khách ký" khi bên bán đã ký, bên mua chưa. */
export function legalDetail(legalStatus: string, env: { status: string; signers: { party_role: string; status: string }[] } | null): string {
  if (legalStatus === "signing" && env) {
    if (env.status === "unknown" || env.status === "creating") return "Đang tra soát yêu cầu ký";
    const pend = env.signers.filter((s) => s.status !== "signed");
    if (pend.length && pend.every((s) => s.party_role === "buyer")) return "Chờ khách ký";
    if (pend.length && pend.every((s) => s.party_role === "seller")) return "Chờ bên bán ký";
    return "Đang ký";
  }
  return statusLabel(legalStatus) ?? legalStatus;
}

/** Các trạng thái envelope còn "đang chạy": không cho gửi bộ ký thứ hai song song (AC09). */
export const ACTIVE_ENVELOPE = ["creating", "unknown", "sent", "partially_signed"];

// ---------------------------------------------------------------- Envelope, người ký, bằng chứng, sự kiện

export interface EnvelopeRow {
  id: string;
  contract_version_id: string;
  content_hash: string;
  document_hash: string | null;
  provider: string;
  provider_request_key: string;
  external_id: string | null;
  method: string;
  status: string;
  sequential: boolean;
  deadline: unknown;
  sent_at: unknown;
  completed_at: unknown;
  voided_at: unknown;
  void_reason: string | null;
  last_checked_at: unknown;
  created_by: string;
  created_at: unknown;
  version: number;
}

export interface SignerRow {
  id: string;
  envelope_id: string;
  seq: number;
  party_role: string;
  required: boolean;
  name: string;
  title: string | null;
  email_masked: string | null;
  contact_id: string | null;
  member_id: string | null;
  authority_verified: boolean;
  authority_ref: string | null;
  verified_by: string | null;
  status: string;
  signed_at: unknown;
  decline_reason: string | null;
}

export async function loadEnvelopes(r: Rq, versionIds: string[]) {
  if (!versionIds.length) return [];
  const envs = await r<EnvelopeRow>("SELECT * FROM signature_envelopes WHERE contract_version_id = ANY($1) ORDER BY created_at DESC", [versionIds]);
  const ids = envs.map((e) => e.id);
  const signers = ids.length ? await r<SignerRow>("SELECT * FROM envelope_signers WHERE envelope_id = ANY($1) ORDER BY seq", [ids]) : [];
  const evidence = ids.length ? await r("SELECT * FROM signature_evidence WHERE envelope_id = ANY($1) ORDER BY created_at DESC", [ids]) : [];
  const events = ids.length ? await r("SELECT id, envelope_id, event_id, event_type, payload_redacted, outcome, note, received_at FROM signature_events WHERE envelope_id = ANY($1) ORDER BY received_at DESC, id DESC", [ids]) : [];
  return envs.map((e) => ({
    id: e.id,
    contract_version_id: e.contract_version_id,
    status: e.status,
    status_label: ENVELOPE_STATUS[e.status]?.label ?? e.status,
    status_tone: ENVELOPE_STATUS[e.status]?.tone ?? "neutral",
    active: ACTIVE_ENVELOPE.includes(e.status),
    method: e.method,
    method_label: SIGN_METHODS[e.method]?.label ?? e.method,
    provider: e.provider,
    provider_request_key: e.provider_request_key,
    external_id: e.external_id,
    sequential: e.sequential,
    deadline: iso(e.deadline),
    sent_at: iso(e.sent_at),
    completed_at: iso(e.completed_at),
    voided_at: iso(e.voided_at),
    void_reason: e.void_reason,
    last_checked_at: iso(e.last_checked_at),
    content_hash: e.content_hash,
    document_hash: e.document_hash,
    created_by: e.created_by,
    created_at: iso(e.created_at),
    version: e.version,
    signers: signers
      .filter((s) => s.envelope_id === e.id)
      .map((s) => ({ id: s.id, seq: s.seq, party_role: s.party_role, required: s.required, name: s.name, title: s.title, email_masked: s.email_masked, contact_id: s.contact_id, member_id: s.member_id, authority_verified: s.authority_verified, authority_ref: s.authority_ref, status: s.status, status_label: SIGNER_STATUS[s.status] ?? s.status, signed_at: iso(s.signed_at), decline_reason: s.decline_reason })),
    evidence: evidence
      .filter((x: any) => x.envelope_id === e.id)
      .map((x: any) => ({ id: x.id, provider_id: x.provider_id, verification_status: x.verification_status, document_hash: x.document_hash, expected_hash: x.expected_hash, hash_matches: x.document_hash === x.expected_hash, document_id: x.document_id, evidence_ref: x.evidence_ref, timestamps: x.timestamps ?? {}, checked_by: x.checked_by, verified_at: iso(x.verified_at), created_at: iso(x.created_at) })),
    events: events
      .filter((x: any) => x.envelope_id === e.id)
      .map((x: any) => ({ id: x.id, event_id: x.event_id, event_type: x.event_type, outcome: x.outcome, note: x.note, received_at: iso(x.received_at), payload: x.payload_redacted ?? {} }))
  }));
}
export type EnvelopeOut = Awaited<ReturnType<typeof loadEnvelopes>>[number];
