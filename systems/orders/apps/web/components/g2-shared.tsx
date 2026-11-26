"use client";
/**
 * G2 · dùng chung cho các màn hợp đồng (M08-M11, M13-M15): kiểu dữ liệu API, điều hướng giữa các màn của một hợp đồng,
 * chip pháp lý/hiệu lực (tách Đã ký đủ với Đang hiệu lực), khối "Hồ sơ hợp đồng · phiên bản có kiểm soát", nút tải tài liệu
 * (link ngắn hạn, quyền kiểm tra lại), hiển thị lỗi nghiệp vụ (GATE_FAILED, VERSION_CONFLICT...).
 */
import * as React from "react";
import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import { Download, FileLock2, FileText, Lock } from "lucide-react";
import { Button, Notice, StatusBadge, cn, useToast } from "@taki/design-system";
import { CONTRACT_STATUS, EFFECTIVE_STATUS, type Tone } from "@taki/contracts";
import { api, useAction, type ApiError } from "@/lib/api";
import { dmy, money } from "@/lib/format";
import { HashText, MissingList, VersionConflict, type MemberLite } from "@/components/common";

// ---------------------------------------------------------------- Kiểu dữ liệu API G2

export interface Party { role: "seller" | "buyer"; legal_name: string | null; tax_code?: string | null; address?: string | null; representative?: string | null; representative_title?: string | null; authority_verified?: boolean }
export interface Clause { key: string; title: string; text: string; locked?: boolean }
export interface ObligationItem { key: string; title: string; due_date: string | null; owner: string | null }
export interface ScheduleItem { seq: number; label: string; due_date: string | null; amount: string }
export interface Content { template_version_id: string | null; parties: Party[]; variables: Record<string, string | null>; clauses: Clause[]; obligations: ObligationItem[]; schedule: ScheduleItem[]; total: string | null; currency: string; amendment?: Record<string, any> }
export interface TemplateVariable { key: string; label: string; required: boolean }

export interface ContractCore {
  id: string;
  code: string;
  kind: "contract" | "amendment";
  parent_contract_id: string | null;
  title: string;
  legal_entity_id: string;
  customer_id: string;
  currency: string;
  owner_member_id: string | null;
  template_id: string | null;
  current_version_id: string | null;
  signed_version_id: string | null;
  legal_status: string;
  legal_status_label: string | null;
  effective_status: string;
  effective_status_label: string | null;
  effective_from: string | null;
  effective_rule: { kind?: string; text?: string };
  effective_set_by: string | null;
  effective_set_at: string | null;
  dataset: string;
  created_at: string | null;
  updated_at: string | null;
  version: number;
}

export interface VersionOut {
  id: string;
  version: number;
  status: string;
  status_label: string | null;
  template_version_id: string | null;
  content_hash: string;
  document_id: string | null;
  document_hash: string | null;
  edit_version: number;
  change_summary: string | null;
  ai_draft: boolean;
  ai_sources: { label: string; ref: string }[];
  created_by: string;
  created_by_member: MemberLite | null;
  created_at: string | null;
  submitted_at: string | null;
  approved_at: string | null;
  approved_hash: string | null;
  approval_id: string | null;
  approval_code: string | null;
  approval_state: string | null;
  superseded_by: string | null;
  hash_locked: boolean;
}

export interface Issue { code: string; message: string; blocking: boolean; key?: string }
export interface CheckOut { issues: Issue[]; missing_variables: { key: string; label: string }[]; blocking: Issue[]; can_submit: boolean; authority_ok: boolean }

export interface SignerCandidate { party_role: "seller" | "buyer"; contact_id: string | null; member_id: string | null; name: string; title: string | null; email_masked: string | null; channel_ok: boolean; authority_verified: boolean; authority_ref: string | null; authority_source: string | null; verified_by: string | null; verified_at: string | null }

export interface SignerOut { id: string; seq: number; party_role: string; required: boolean; name: string; title: string | null; email_masked: string | null; contact_id: string | null; member_id: string | null; authority_verified: boolean; authority_ref: string | null; status: string; status_label: string; signed_at: string | null; decline_reason: string | null }
export interface EvidenceOut { id: string; provider_id: string | null; verification_status: string; document_hash: string; expected_hash: string; hash_matches: boolean; document_id: string | null; evidence_ref: string | null; timestamps: Record<string, string | null>; checked_by: string | null; verified_at: string | null; created_at: string | null }
export interface EventOut { id: string; event_id: string; event_type: string; outcome: string; note: string | null; received_at: string | null; payload: Record<string, unknown> }
export interface EnvelopeOut {
  id: string;
  contract_version_id: string;
  version_number?: number | null;
  status: string;
  status_label: string;
  status_tone: Tone;
  active: boolean;
  method: string;
  method_label: string;
  provider: string;
  provider_request_key: string;
  external_id: string | null;
  sequential: boolean;
  deadline: string | null;
  sent_at: string | null;
  completed_at: string | null;
  voided_at: string | null;
  void_reason: string | null;
  last_checked_at: string | null;
  content_hash: string;
  document_hash: string | null;
  created_by: string;
  created_at: string | null;
  version: number;
  signers: SignerOut[];
  evidence: EvidenceOut[];
  events: EventOut[];
}

export interface DocumentOut { id: string; kind: string; object_type: string; object_id: string; file_name: string; mime: string; sha256: string; quarantined: boolean; legal_hold: boolean; is_simulated: boolean; created_at: string | null }
export interface ObligationOut { id: string; contract_id: string; contract_version_id: string | null; key: string; title: string; due_date: string | null; owner_label: string | null; owner_member_id: string | null; owner: MemberLite | null; status: string; display_status: string; display_label: string; display_tone: Tone; evidence_ref: string | null; version: number; updated_at: string | null; created_at: string | null }
export interface ApprovalOut { id: string; code: string; object_id: string; object_version: number; content_hash: string; state: string; requested_by: MemberLite | null; decided_by: MemberLite | null; decided_at: string | null; created_at: string | null; due_at: string | null; version: number; hash_matches_current: boolean }
export interface AmendmentOut { id: string; code: string; title: string; legal_status: string; legal_status_label: string | null; effective_status: string; effective_from: string | null; current_version: number | null; current_status: string | null; total: string | null }
export interface AdjustmentOut { id: string; code: string; kind: string; delta: string | null; status: string; approval_id: string | null; effective_date: string | null; decided_at: string | null; reason: string }

export interface CanFlags {
  edit: boolean;
  edit_reason: string | null;
  creates_new_version: boolean;
  submit: boolean;
  review: boolean;
  send: boolean;
  send_reason: string | null;
  verify_signer: boolean;
  set_effective: boolean;
  set_effective_reason: string | null;
  amend: boolean;
  amend_reason: string | null;
  manage_obligations: boolean;
}

export interface ContractDetail {
  contract: ContractCore & { owner: MemberLite | null; effective_set_by_member: MemberLite | null; legal_detail: string; signed_not_effective: boolean };
  customer: { id: string; code: string; display_name: string; legal_name: string; tax_code: string | null; kind: string } | null;
  orders: { id: string; code: string; status: string; current_obligation: string | null; currency: string; dataset: string; contract_required: boolean }[];
  parent: { id: string; code: string; title: string; legal_status: string; signed_version_id: string | null } | null;
  amendments: AmendmentOut[];
  template: { id: string; code: string; name: string; applies: string; version_id: string; version: number; status: string; variables: TemplateVariable[]; clauses: Clause[] } | null;
  versions: VersionOut[];
  current: (VersionOut & { content: Content }) | null;
  check: CheckOut | null;
  signer_candidates: SignerCandidate[];
  envelopes: EnvelopeOut[];
  approvals: ApprovalOut[];
  documents: DocumentOut[];
  obligations: ObligationOut[];
  adjustments: AdjustmentOut[];
  timeline: { id: string; at: string; actor_name: string | null; actor_type: string; action: string; object_type: string; object_id: string; summary: string; reason: string | null; outcome: string }[];
  can: CanFlags;
}

export interface SigningView extends ContractDetail {
  integration: { status: string; sandbox_enabled: boolean; label: string; provider_name: string | null; last_sync_at: string | null; note: string | null; methods: string[] };
  methods: { key: string; label: string; description: string; supported: boolean; unsupported_reason: string | null }[];
  signing_version: { id: string; version: number; status: string; status_label: string; content_hash: string; approved_hash: string | null; document_id: string | null; document_hash: string | null; hash_locked: boolean; is_current: boolean } | null;
  active_envelope: EnvelopeOut | null;
  latest_envelope: EnvelopeOut | null;
  simulate_enabled: boolean;
}

// ---------------------------------------------------------------- Tiện ích

/** Mã/ID hợp đồng trên đường dẫn (/contracts/[id]/...). Chấp nhận cả mã HD-201 lẫn ctr_201. */
export function useContractId(): string {
  const p = useParams<{ id: string }>();
  return decodeURIComponent(String(p?.id ?? ""));
}

export const ENVELOPE_TONE: Record<string, Tone> = { creating: "pending", unknown: "warning", sent: "pending", partially_signed: "pending", completed: "success", declined: "danger", expired: "danger", voided: "neutral", failed: "danger" };

export const EVENT_OUTCOME: Record<string, { label: string; tone: Tone }> = {
  applied: { label: "Đã áp dụng", tone: "success" },
  duplicate: { label: "Trùng, bỏ qua", tone: "neutral" },
  ignored_revoked: { label: "Đã thu hồi: chỉ lưu", tone: "warning" },
  ignored_stale: { label: "Đến muộn: chỉ lưu", tone: "neutral" },
  quarantined: { label: "Cách ly: hash không khớp", tone: "danger" },
  incomplete: { label: "Thiếu người ký", tone: "danger" },
  rejected: { label: "Từ chối", tone: "danger" }
};

export const EVIDENCE_STATUS: Record<string, { label: string; tone: Tone }> = {
  pending: { label: "Chờ kiểm tra", tone: "pending" },
  valid: { label: "Hợp lệ", tone: "success" },
  hash_mismatch: { label: "Hash không khớp · cách ly", tone: "danger" },
  quarantined: { label: "Đang cách ly", tone: "danger" },
  incomplete_signers: { label: "Thiếu người ký", tone: "warning" }
};

export const EVENT_TYPE: Record<string, string> = { "signer.signed": "Người ký đã ký", "signer.declined": "Người ký từ chối", "envelope.completed": "Báo hoàn tất", "envelope.expired": "Hết hạn" };

export function roleLabel(r: string) {
  return r === "buyer" ? "Đại diện bên mua" : r === "seller" ? "Đại diện bên bán" : "Người làm chứng";
}

/** Giá trị so sánh theo loại: ngày → dd/mm/yyyy, tiền → "80.000.000 đ", trống → "Chưa xác định". */
export function fmtValue(v: string | null | undefined, kind: "date" | "money" | "text" = "text"): string {
  if (v === null || v === undefined || v === "") return "Chưa xác định";
  if (kind === "date" || /^\d{4}-\d{2}-\d{2}$/.test(v)) return dmy(v);
  if (kind === "money") return money(v);
  return v;
}

/** Thay biến {{key}} trong điều khoản; biến trống hiển thị ô đỏ (chỉ để xem trước, máy chủ kết xuất bản chính thức). */
export function RenderedClause({ text, values }: { text: string; values: Record<string, string | null | undefined> }) {
  const parts = text.split(/(\{\{\s*[a-zA-Z0-9_.]+\s*\}\})/g);
  return (
    <>
      {parts.map((p, i) => {
        const m = /^\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}$/.exec(p);
        if (!m) return <React.Fragment key={i}>{p}</React.Fragment>;
        const v = values[m[1]];
        return v && String(v).trim() ? (
          <mark key={i} className="rounded bg-primary-soft px-0.5 text-navy">{/^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? dmy(String(v)) : v}</mark>
        ) : (
          <mark key={i} className="rounded bg-danger-soft px-1 font-semibold text-danger">[{m[1]} chưa điền]</mark>
        );
      })}
    </>
  );
}

// ---------------------------------------------------------------- Trạng thái

/** Hai chip riêng: pháp lý (Đã ký đủ/Đang ký...) và hiệu lực (Đang hiệu lực/Chờ điều kiện...). Không gộp thành một nhãn. */
export function LegalChips({ legal, detail, effective, effectiveFrom, compact }: { legal: string; detail?: string | null; effective: string; effectiveFrom?: string | null; compact?: boolean }) {
  const l = CONTRACT_STATUS[legal] ?? { label: legal, tone: "neutral" as Tone };
  const e = EFFECTIVE_STATUS[effective] ?? { label: effective, tone: "neutral" as Tone };
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <StatusBadge tone={l.tone} title={`Pháp lý: ${detail ?? l.label}`}>{compact ? null : <span className="mr-1 font-normal opacity-80">Pháp lý:</span>}{detail && detail !== l.label ? detail : l.label}</StatusBadge>
      <StatusBadge tone={e.tone} title={`Hiệu lực: ${e.label}`}>{compact ? null : <span className="mr-1 font-normal opacity-80">Hiệu lực:</span>}{e.label}{effective === "effective" && effectiveFrom ? ` từ ${dmy(effectiveFrom)}` : ""}</StatusBadge>
    </span>
  );
}

const NAV = [
  { key: "overview", label: "Tổng quan", path: "" },
  { key: "editor", label: "Soạn và kiểm tra", path: "/editor" },
  { key: "compare", label: "So sánh phiên bản", path: "/compare" },
  { key: "setup", label: "Thiết lập ký", path: "/signing/setup" },
  { key: "signing", label: "Theo dõi ký", path: "/signing" },
  { key: "obligations", label: "Phụ lục và nghĩa vụ", path: "/obligations" }
];

/** Điều hướng giữa các màn của cùng một hợp đồng (cuộn ngang trên điện thoại). */
export function ContractNav({ id }: { id: string }) {
  const path = usePathname() ?? "";
  const base = `/contracts/${encodeURIComponent(id)}`;
  const active = NAV.slice().reverse().find((n) => (n.path ? path.endsWith(n.path) : path === base || path === `/contracts/${id}`))?.key ?? "overview";
  return (
    <nav aria-label="Các màn của hợp đồng" className="mb-5 flex max-w-full gap-1 overflow-x-auto border-b border-border">
      {NAV.map((n) => (
        <Link key={n.key} href={`${base}${n.path}`} aria-current={active === n.key ? "page" : undefined} className={cn("-mb-px inline-flex min-h-11 items-center whitespace-nowrap border-b-2 px-3 text-sm font-semibold", active === n.key ? "border-primary text-primary" : "border-transparent text-muted hover:text-navy")}>
          {n.label}
        </Link>
      ))}
    </nav>
  );
}

// ---------------------------------------------------------------- Tài liệu

/** Tải tài liệu: xin link ký 5 phút (quyền kiểm tra lại mỗi lần), mở bản kết xuất MÔ PHỎNG. Tài liệu cách ly không tải được. */
export function DocButton({ doc, label = "Mở tài liệu", size = "sm" }: { doc: Pick<DocumentOut, "id" | "quarantined" | "file_name"> | null | undefined; label?: string; size?: "sm" | "md" }) {
  const toast = useToast();
  const act = useAction(async (key: string, id: string) => api.post<{ url: string; expires_at: string }>(`/documents/${id}/link`, {}, key));
  if (!doc) return <Button size={size} variant="secondary" icon={<FileText className="h-4 w-4" />} disabledReason="Chưa có tài liệu kết xuất cho phiên bản này">{label}</Button>;
  if (doc.quarantined) return <Button size={size} variant="secondary" icon={<FileLock2 className="h-4 w-4" />} disabledReason="Tài liệu đang bị cách ly để pháp chế kiểm tra">{label}</Button>;
  return (
    <Button
      size={size}
      variant="secondary"
      loading={act.pending}
      icon={<Download className="h-4 w-4" />}
      onClick={async () => {
        const r = await act.run(doc.id);
        if (r) {
          window.open(r.data.url, "_blank", "noopener");
          toast.push({ tone: "info", title: "Đã cấp link tải 5 phút", detail: doc.file_name });
        }
      }}
    >
      {label}
    </Button>
  );
}

/** Khối "HỒ SƠ HỢP ĐỒNG · Phiên bản có kiểm soát" như ảnh mẫu M13-M15, kèm hash và trạng thái khoá. */
export function ControlledDoc({ code, version, hash, documentHash, locked, doc, note }: { code: string; version: number | null | undefined; hash: string | null | undefined; documentHash?: string | null; locked: boolean; doc?: DocumentOut | null; note?: React.ReactNode }) {
  return (
    <div>
      <div className="rounded-lg border border-border bg-subtle/40 p-5">
        <p className="text-lg font-extrabold tracking-wide text-navy">HỒ SƠ HỢP ĐỒNG</p>
        <p className="mt-1 text-sm text-muted">Phiên bản có kiểm soát · {code}{version ? ` v${version}` : ""}</p>
        <div aria-hidden className="mt-5 space-y-3">
          {[92, 86, 92, 78, 88].map((w, i) => <div key={i} className="h-px bg-border-strong" style={{ width: `${w}%` }} />)}
        </div>
        <dl className="mt-5 space-y-1 text-xs">
          <div className="flex flex-wrap items-center gap-2"><dt className="text-muted">Nội dung:</dt><dd><HashText hash={hash} label="" /></dd></div>
          {documentHash ? <div className="flex flex-wrap items-center gap-2"><dt className="text-muted">Tài liệu:</dt><dd><HashText hash={documentHash} label="" /></dd></div> : null}
        </dl>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {locked ? <StatusBadge tone="info" icon={<Lock className="h-3.5 w-3.5" aria-hidden />}>Đã khoá nội dung</StatusBadge> : <StatusBadge tone="neutral">Nháp · chưa khoá</StatusBadge>}
        {doc !== undefined ? <DocButton doc={doc} label="Mở bản kết xuất" /> : null}
      </div>
      {note ? <div className="mt-3">{note}</div> : null}
    </div>
  );
}

// ---------------------------------------------------------------- Lỗi nghiệp vụ

/** Hiển thị lỗi API theo mã: điều kiện thiếu (GATE_FAILED), xung đột phiên bản, bản đã thay thế, kết quả bên ngoài chưa rõ. */
export function ActionError({ error, onReload }: { error: ApiError | null; onReload?: () => void }) {
  if (!error) return null;
  const missing = (error.details?.missing as { key?: string; label: string }[] | undefined) ?? [];
  if (error.code === "GATE_FAILED" && missing.length) return <MissingList items={missing} title={error.message} />;
  if ((error.code === "VERSION_CONFLICT" || error.code === "APPROVAL_STALE" || error.code === "CONTENT_HASH_MISMATCH") && onReload) return <VersionConflict onReload={onReload} message={error.message} />;
  if (error.fieldErrors && Object.keys(error.fieldErrors).length) return <MissingList items={Object.entries(error.fieldErrors).map(([k, v]) => ({ key: k, label: v, detail: k }))} title={error.message} />;
  return <Notice tone={error.code === "OUTCOME_UNKNOWN" ? "warning" : "danger"} title={error.message}>{error.code ? `Mã ${error.code}${error.requestId ? ` · yêu cầu ${error.requestId}` : ""}` : null}</Notice>;
}

/** Thẻ khung như ảnh mẫu: nền trắng, bo góc, tiêu đề đậm. */
export function Panel({ title, actions, children, className, id }: { title?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string; id?: string }) {
  return (
    <section id={id} className={cn("min-w-0 rounded-xl border border-border bg-surface p-5 shadow-card md:p-6", className)}>
      {title || actions ? (
        <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
          {title ? <h2 className="text-lg font-bold text-navy md:text-xl">{title}</h2> : <span />}
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}

/** Bảng 3 cột "Hạng mục / Nội dung / Trạng thái" như ảnh mẫu; trên điện thoại thành danh sách thẻ. */
export function ItemTable({ head, rows, caption }: { head: [string, string, string]; rows: { key: string; a: React.ReactNode; b: React.ReactNode; c: React.ReactNode; onClick?: () => void }[]; caption?: string }) {
  return (
    <>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full text-left text-sm">
          {caption ? <caption className="sr-only">{caption}</caption> : null}
          <thead>
            <tr className="bg-table-head text-muted">
              {head.map((h) => <th key={h} scope="col" className="px-3 py-3 font-semibold">{h}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((r) => (
              <tr key={r.key} onClick={r.onClick} className={cn(r.onClick && "cursor-pointer hover:bg-primary-soft/40")}>
                <td className="px-3 py-4 align-top font-semibold text-navy">{r.a}</td>
                <td className="px-3 py-4 align-top">{r.b}</td>
                <td className="px-3 py-4 align-top">{r.c}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="space-y-2 md:hidden">
        {rows.map((r) => (
          <li key={r.key} onClick={r.onClick} className={cn("rounded-lg border border-border p-3 text-base", r.onClick && "cursor-pointer")}>
            <p className="font-semibold text-navy">{r.a}</p>
            <div className="mt-1 text-[15px]">{r.b}</div>
            <div className="mt-2">{r.c}</div>
          </li>
        ))}
      </ul>
    </>
  );
}
