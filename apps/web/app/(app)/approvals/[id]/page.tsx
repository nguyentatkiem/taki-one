"use client";
/**
 * Chi tiết yêu cầu duyệt (M12 → mở yêu cầu) + M36 Mobile duyệt hợp đồng (cùng route ở bề ngang < 768px).
 * Bản cuối đang duyệt (handler của nhóm sở hữu), phiên bản + hash, khác biệt, người đề nghị, chính sách/hạn mức, lịch sử quyết định.
 * Quyết định gửi expected_version + content_hash của bản ĐANG XEM; bản mới đến khi đang xem (realtime hoặc thăm dò) → chặn quyết định,
 * nút "Mở lại đúng bản". Thao tác rủi ro qua RiskConfirm + xác thực lại khi chính sách yêu cầu. Ngoại tuyến: không xếp hàng lệnh duyệt.
 */
import * as React from "react";
import { useParams, useRouter } from "next/navigation";
import { Check, FileText, RotateCcw, Undo2, X } from "lucide-react";
import { AuditTimeline, Button, Card, ConfirmDialog, KeyValue, Notice, StatusBadge, useToast } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { DatasetBadge, HashText, NoteBox, PersonLabel, RiskConfirm, TimeText, VersionConflict, useStepUp } from "@/components/common";
import { ValueCell, type ApprovalItem } from "@/components/g6-approval";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { dmy, money, timeOf } from "@/lib/format";

interface Detail extends ApprovalItem {
  object_id: string;
  content_hash: string;
  legal_entity_id: string;
  link: string | null;
  handler_ready: boolean;
  current: { version: number; content_hash: string; amount: string | null; code: string; preview: Record<string, unknown> } | null;
  stale: boolean;
  snapshot_error: string | null;
  contract: { id: string; code: string; title: string; customer: string; version: number; status: string; content_hash: string; document_id: string | null; document_hash: string | null; total: string | null; change_summary: string | null; buyer_representative: string | null; authority_verified: boolean | null } | null;
  policy: { description: string; min_amount: string | null; max_amount: string | null; approver_role_labels: string[]; require_step_up: boolean; separate_executor: boolean; policy_set_version: number; effective_from: string } | null;
  decisions: { id: string; decision: string; reason: string | null; decided_by_member: { display_name: string } | null; on_behalf_of_member: { display_name: string } | null; object_version: number; content_hash: string; step_up_at: string | null; created_at: string }[];
  successor: { id: string; code: string; object_version: number; content_hash: string } | null;
  decision_blocked_reason: string | null;
}

const DECISION_LABEL: Record<string, string> = { approved: "Đã duyệt", rejected: "Từ chối", changes_requested: "Yêu cầu sửa", expired: "Hết hiệu lực", withdrawn: "Đã rút" };

function Primitive({ v }: { v: unknown }) {
  if (v === null || v === undefined || v === "") return <span className="text-muted">Chưa có</span>;
  if (typeof v === "boolean") return <>{v ? "Có" : "Không"}</>;
  if (typeof v === "string" && /^-?\d{4,}(\.\d+)?$/.test(v)) return <>{money(v)}</>;
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) return <TimeText iso={v} />;
  if (typeof v === "string" || typeof v === "number") return <>{String(v)}</>;
  if (Array.isArray(v)) return <>{v.map((x) => (typeof x === "object" ? JSON.stringify(x) : String(x))).join(", ")}</>;
  return <span className="font-mono text-xs">{JSON.stringify(v)}</span>;
}

/** Nhãn tiếng Việt cho khoá preview của các nhóm (khoá lạ hiển thị nguyên văn, bỏ dấu gạch dưới). */
const KEY_LABELS: Record<string, string> = {
  contract_code: "Hợp đồng", title: "Tiêu đề", version: "Phiên bản", status: "Trạng thái", status_label: "Trạng thái", superseded_request: "Đã có bản mới", content_hash: "Hash nội dung",
  document_hash: "Hash tài liệu", customer: "Khách hàng", customer_legal_name: "Tên pháp lý", order_code: "Đơn", total: "Tổng", total_label: "Tổng", currency: "Tiền tệ", template: "Mẫu",
  requested_at: "Gửi lúc", requested_by: "Người đề nghị", issues: "Kiểm tra nội dung", changes: "Thay đổi", clause_changes: "Thay đổi điều khoản", signers: "Người ký", parties: "Các bên",
  code: "Mã", message: "Nội dung", blocking: "Chặn gửi", authority_verified: "Đã xác minh thẩm quyền", authority_label: "Thẩm quyền", role: "Vai trò", name: "Tên", label: "Nhãn", key: "Khoá",
  change: "Thay đổi", locked: "Điều khoản khoá", before: "Trước", after: "Sau", effective_from: "Hiệu lực từ", language: "Ngôn ngữ", change_note: "Ghi chú thay đổi", compared_with: "So với",
  variables: "Biến", note: "Ghi chú", receipt_code: "Khoản thu", amount: "Số tiền", reason: "Lý do", receipt_available_excluding_this: "Khả dụng (không tính đề nghị này)", channel: "Kênh",
  scheduled_at: "Thời điểm gửi", receipt_amount: "Số tiền khoản thu", beneficiary_masked: "Người thụ hưởng", beneficiary_verified: "Đã xác minh người thụ hưởng", reduce_obligation: "Kèm giảm nghĩa vụ",
  kind_label: "Loại", period_from: "Từ ngày", period_to: "Đến ngày", opening_total: "Số đầu kỳ", closing_total: "Số cuối kỳ", matched_total: "Đã khớp", unmatched_total: "Chưa khớp", fee_total: "Phí",
  difference: "Chênh lệch", line_count: "Số dòng", dataset: "Phạm vi dữ liệu", bank_name: "Ngân hàng", account_name: "Tên tài khoản", account_no_masked: "Số tài khoản (che)", independently_verified: "Đã xác minh độc lập",
  verification_method: "Cách xác minh", current: "Bản đang dùng", active_requests_to_replace: "Yêu cầu thu sẽ thay thế", gate: "Điều kiện chưa đạt", obligation: "Nghĩa vụ", matches_obligation: "Khớp nghĩa vụ",
  installments: "Các đợt", seq: "Đợt", before_amount: "Số tiền trước", after_amount: "Số tiền sau", before_due: "Hạn trước", after_due: "Hạn sau", changed: "Có thay đổi", due_date: "Hạn", allocated_net: "Đã phân bổ ròng", remaining: "Còn lại"
};
/** Mã nội bộ không có ý nghĩa với người duyệt. */
const HIDDEN_KEYS = new Set(["contract_id", "version_id", "document_id", "template_id", "recipient_contact_id", "created_by", "link", "id"]);
const labelOf = (k: string) => KEY_LABELS[k] ?? k.replace(/_/g, " ");

/** "Bản cuối" do nhóm sở hữu cung cấp: hiển thị trung thực, văn bản thuần (không thực thi nội dung). */
function PreviewView({ preview }: { preview: Record<string, unknown> }) {
  if (preview.kind === "policy_change") {
    const changes = (preview.changes as { label: string; before: string[]; after: string[] }[]) ?? [];
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted">Bộ quy tắc v{String(preview.base_set_version)} → v{String(preview.target_set_version)} · {String(preview.rule_count)} quy tắc · lý do: {String(preview.reason ?? "")}</p>
        {changes.map((c) => (
          <div key={c.label} className="rounded-lg border border-border">
            <p className="border-b border-border bg-table-head px-3 py-2 text-sm font-bold text-navy">{c.label}</p>
            <div className="grid gap-0 sm:grid-cols-2">
              <div className="p-3 text-sm"><p className="text-xs font-semibold uppercase text-muted">Hiện tại</p><ul className="mt-1 space-y-1">{c.before.length ? c.before.map((x) => <li key={x}>{x}</li>) : <li className="text-muted">Chưa có</li>}</ul></div>
              <div className="border-t border-border bg-primary-soft/40 p-3 text-sm sm:border-l sm:border-t-0"><p className="text-xs font-semibold uppercase text-primary">Đề xuất</p><ul className="mt-1 space-y-1">{c.after.length ? c.after.map((x) => <li key={x}>{x}</li>) : <li className="text-muted">Bỏ</li>}</ul></div>
            </div>
          </div>
        ))}
        {(preview.unchanged as string[] | undefined)?.length ? <p className="text-xs text-muted">Không đổi: {(preview.unchanged as string[]).join(", ")}</p> : null}
      </div>
    );
  }
  const entries = Object.entries(preview).filter(([k]) => k !== "kind" && !HIDDEN_KEYS.has(k));
  const simple = entries.filter(([, v]) => v === null || typeof v !== "object" || (Array.isArray(v) && v.every((x) => typeof x !== "object")));
  const simpleKeys = new Set(simple.map(([k]) => k));
  const complex = entries.filter(([k]) => !simpleKeys.has(k));
  return (
    <div className="min-w-0 space-y-4">
      {simple.length ? <KeyValue items={simple.map(([k, v]) => ({ label: labelOf(k), value: <Primitive v={v} /> }))} /> : null}
      {complex.map(([k, v]) => (
        <div key={k}>
          <p className="mb-1 text-sm font-semibold text-navy">{labelOf(k)}</p>
          {Array.isArray(v) ? (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full min-w-[360px] text-left text-sm">
                <thead className="bg-table-head"><tr>{Object.keys((v[0] as object) ?? {}).filter((h) => !HIDDEN_KEYS.has(h)).map((h) => <th key={h} scope="col" className="px-3 py-2 font-semibold text-muted">{labelOf(h)}</th>)}</tr></thead>
                <tbody className="divide-y divide-border">{(v as Record<string, unknown>[]).map((row, i) => <tr key={i}>{Object.keys((v[0] as object) ?? {}).filter((h) => !HIDDEN_KEYS.has(h)).map((h) => <td key={h} className="px-3 py-2"><Primitive v={row[h]} /></td>)}</tr>)}</tbody>
              </table>
            </div>
          ) : (
            <KeyValue items={Object.entries(v as Record<string, unknown>).filter(([kk]) => !HIDDEN_KEYS.has(kk)).map(([kk, vv]) => ({ label: labelOf(kk), value: <Primitive v={vv} /> }))} />
          )}
        </div>
      ))}
    </div>
  );
}

export default function ApprovalDetailPage() {
  const params = useParams<{ id: string }>();
  const id = params.id;
  const router = useRouter();
  const toast = useToast();
  const online = useOnline();
  const stepUp = useStepUp();
  const state = useApi<Detail>(`/approval-center/items/${encodeURIComponent(id)}`, { pollMs: 20000 });
  const [viewing, setViewing] = React.useState<{ version: number; hash: string; objectVersion: number } | null>(null);
  const [confirm, setConfirm] = React.useState<null | "approved" | "rejected" | "changes_requested">(null);
  const [withdraw, setWithdraw] = React.useState(false);
  const [conflict, setConflict] = React.useState<string | null>(null);
  useRealtime(["approval.updated", "resync"], (e) => {
    if (!e.data?.id || e.data.id === state.data?.id || e.type === "resync") state.reload();
  });
  const d = state.data;
  React.useEffect(() => {
    if (d && !viewing) setViewing({ version: d.version, hash: d.content_hash, objectVersion: d.object_version });
  }, [d, viewing]);
  const changedWhileViewing = Boolean(d && viewing && (d.version !== viewing.version || d.content_hash !== viewing.hash));
  const reopen = () => {
    setConflict(null);
    if (d?.successor) {
      setViewing(null);
      router.push(`/approvals/${d.successor.id}`);
    } else {
      setViewing(null);
      state.reload();
    }
  };
  const decide = useAction(
    async (key: string, decision: string, reason: string) => api.post(`/approvals/${encodeURIComponent(id)}/decisions`, { decision, reason: reason || null, expected_version: viewing!.version, content_hash: viewing!.hash }, key),
    { silent: true }
  );
  const doWithdraw = useAction(async (key: string, reason: string) => api.post(`/approvals/${encodeURIComponent(id)}/withdraw`, { reason, expected_version: viewing!.version }, key));
  const submit = async (decision: string, reason: string) => {
    const r = await decide.run(decision, reason);
    if (r) {
      toast.push({ tone: "success", title: decision === "approved" ? "Đã duyệt đúng bản đang xem" : decision === "rejected" ? "Đã từ chối" : "Đã yêu cầu sửa" });
      setConfirm(null);
      setViewing(null);
      state.reload();
      return;
    }
  };
  React.useEffect(() => {
    const e = decide.error as ApiError | null;
    if (!e) return;
    if (["APPROVAL_STALE", "ALREADY_DECIDED", "VERSION_CONFLICT"].includes(e.code)) {
      setConfirm(null);
      setConflict(e.message);
      state.reload();
    } else toast.push({ tone: "danger", title: e.code === "STEP_UP_REQUIRED" ? "Cần xác thực lại (MFA) trước khi duyệt" : e.message, detail: e.requestId ? `Mã yêu cầu ${e.requestId}` : undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decide.error]);
  const openDoc = async () => {
    if (d?.contract?.document_id) {
      try {
        const r = await api.post<{ url: string }>(`/documents/${d.contract.document_id}/link`, {}, `doc-${Date.now()}`);
        window.open(r.data.url, "_blank", "noopener");
      } catch (e) {
        toast.push({ tone: "danger", title: (e as Error).message });
      }
    } else if (d?.link) router.push(d.link);
  };
  const blocked = !d ? "Đang tải" : !online ? "Đang ngoại tuyến: lệnh duyệt không được xếp hàng, kết nối lại để đọc trạng thái mới" : changedWhileViewing ? "Yêu cầu đã thay đổi khi bạn đang xem; mở lại đúng bản" : d.decision_blocked_reason;
  const title = d?.object_type === "contract_version" ? "Duyệt hợp đồng" : d ? `Duyệt ${d.type_label.toLowerCase()}` : "Yêu cầu duyệt";
  return (
    <>
      <PageHeader code="M36" title={title} subtitle={d ? <>Ngày {dmy(d.created_at)} · Theo quyền được cấp</> : undefined} breadcrumb={[{ href: "/approvals", label: "Trung tâm phê duyệt" }, { href: `/approvals/${id}`, label: d?.code ?? id }]} badges={d ? <DatasetBadge dataset={d.dataset === "SCENARIO" ? "SCENARIO" : null} /> : null} />
      <ApiState state={state}>
        {(d) => (
          <div className="grid grid-cols-[minmax(0,1fr)] gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <div className="space-y-5">
              {conflict ? <VersionConflict message={conflict} onReload={reopen}><p className="mt-1 text-navy">Quyết định chưa được ghi. Mở lại đúng bản mới trước khi quyết định.</p></VersionConflict> : null}
              {(d.stale || changedWhileViewing) && d.state === "pending" ? (
                <Notice tone="warning" title="Đã có bản mới so với bản bạn đang xem">
                  Quyết định trên bản cũ bị chặn. {d.successor ? `Yêu cầu kế tiếp: ${d.successor.code} (phiên bản ${d.successor.object_version}).` : "Tải lại để xem đúng phiên bản và hash hiện tại."}
                  <div className="mt-2"><Button size="sm" icon={<RotateCcw className="h-4 w-4" />} onClick={reopen}>Mở lại đúng bản</Button></div>
                </Notice>
              ) : null}
              {d.state === "expired" && d.successor ? (
                <Notice tone="info" title="Yêu cầu này đã hết hiệu lực">
                  Nội dung đã có phiên bản mới; yêu cầu kế tiếp là {d.successor.code}.
                  <div className="mt-2"><Button size="sm" onClick={reopen}>Mở lại đúng bản</Button></div>
                </Notice>
              ) : null}
              <Card title="Thông tin cần kiểm tra">
                <dl className="divide-y divide-border text-[15px]">
                  <div className="grid grid-cols-[minmax(120px,40%)_1fr] gap-3 py-3.5"><dt className="text-muted">{d.object_code ?? d.code} · v{d.object_version}</dt><dd className="font-bold text-navy">{d.wait_label}</dd></div>
                  {d.contract ? <div className="grid grid-cols-[minmax(120px,40%)_1fr] gap-3 py-3.5"><dt className="text-muted">Khách hàng</dt><dd className="font-bold text-navy">{d.contract.customer}</dd></div> : null}
                  <div className="grid grid-cols-[minmax(120px,40%)_1fr] gap-3 py-3.5"><dt className="text-muted">{d.dataset === "LIVE" ? "Giá trị" : "Giá trị demo"}</dt><dd className="font-bold text-navy">{d.amount ? money(d.amount) : d.contract?.total ? money(d.contract.total) : <ValueCell a={d} />}</dd></div>
                  {d.contract ? <div className="grid grid-cols-[minmax(120px,40%)_1fr] gap-3 py-3.5"><dt className="text-muted">Thẩm quyền ký</dt><dd className="font-bold text-navy">{d.contract.authority_verified ? `Đã xác minh (${d.contract.buyer_representative ?? "đại diện bên mua"})` : "Cần kiểm tra hồ sơ"}</dd></div> : null}
                  {d.needs_independent_verification ? <div className="grid grid-cols-[minmax(120px,40%)_1fr] gap-3 py-3.5"><dt className="text-muted">Xác minh độc lập</dt><dd className="font-bold text-warning">Chưa xác minh: cần người khác người đề nghị xác minh trước</dd></div> : null}
                  <div className="grid grid-cols-[minmax(120px,40%)_1fr] gap-3 py-3.5"><dt className="text-muted">Người đề nghị</dt><dd><PersonLabel member={d.requested_by_member} size={28} /></dd></div>
                  <div className="grid grid-cols-[minmax(120px,40%)_1fr] gap-3 py-3.5"><dt className="text-muted">Hạn quyết định</dt><dd className={d.overdue ? "font-bold text-danger" : "font-bold text-navy"}>{d.due_at ? `${timeOf(d.due_at)} ${dmy(d.due_at)}${d.overdue ? " · quá hạn" : ""}` : "Không có hạn"}</dd></div>
                  <div className="grid grid-cols-[minmax(120px,40%)_1fr] gap-3 py-3.5"><dt className="text-muted">Bản gửi duyệt</dt><dd className="space-y-1"><span className="block font-semibold text-navy">Phiên bản {d.object_version}</span><HashText hash={d.content_hash} /></dd></div>
                  <div className="grid grid-cols-[minmax(120px,40%)_1fr] gap-3 py-3.5"><dt className="text-muted">Bản hiện tại</dt><dd className="space-y-1">{d.current ? <><span className="block font-semibold text-navy">Phiên bản {d.current.version}{d.stale ? <StatusBadge tone="warning" className="ml-2">Khác bản gửi duyệt</StatusBadge> : <StatusBadge tone="success" className="ml-2">Khớp</StatusBadge>}</span><HashText hash={d.current.content_hash} /></> : <span className="text-muted">{d.handler_ready ? d.snapshot_error ?? "Không đọc được bản hiện tại" : "Chưa có màn xem bản cuối cho loại này"}</span>}</dd></div>
                </dl>
                <div className="mt-4"><NoteBox>Đọc đúng phiên bản mới nhất và kiểm tra hồ sơ người ký trước khi quyết định.</NoteBox></div>
                <div className="mt-4">
                  <Button variant="primary" size="lg" className="h-14 w-full text-base md:h-11" icon={<FileText className="h-5 w-5" />} disabledReason={d.contract?.document_id || d.link ? null : "Không có tài liệu hoặc màn chi tiết cho loại này"} onClick={openDoc}>Xem bản cần duyệt</Button>
                </div>
              </Card>
              {d.current?.preview ? (
                <Card title="Bản cuối đang duyệt" subtitle="Nội dung do nhóm sở hữu đối tượng cung cấp tại thời điểm xem">
                  <PreviewView preview={d.current.preview} />
                  {d.contract?.change_summary ? <p className="mt-3 text-sm text-muted">Thay đổi so với bản trước: {d.contract.change_summary}</p> : null}
                </Card>
              ) : null}
            </div>
            <div className="space-y-5">
              <Card title="Quyết định">
                {d.state === "pending" ? (
                  <>
                    {blocked ? <Notice tone="warning" className="mb-3">{blocked}</Notice> : <p className="mb-3 text-sm text-muted">Bạn quyết định trên phiên bản {viewing?.objectVersion ?? d.object_version} (<HashText hash={viewing?.hash ?? d.content_hash} />){d.via_delegation ? " theo uỷ quyền còn hiệu lực" : ""}.{d.require_step_up ? " Chính sách yêu cầu xác thực lại (MFA)." : ""}</p>}
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 lg:grid-cols-1 xl:grid-cols-3">
                      <Button variant="primary" size="lg" icon={<Check className="h-4 w-4" />} disabledReason={blocked} onClick={() => setConfirm("approved")}>Duyệt</Button>
                      <Button size="lg" icon={<Undo2 className="h-4 w-4" />} disabledReason={blocked} onClick={() => setConfirm("changes_requested")}>Yêu cầu sửa</Button>
                      <Button variant="danger" size="lg" icon={<X className="h-4 w-4" />} disabledReason={blocked} onClick={() => setConfirm("rejected")}>Từ chối</Button>
                    </div>
                    {d.mine ? <Button className="mt-3 w-full" variant="ghost" onClick={() => setWithdraw(true)}>Rút yêu cầu</Button> : null}
                  </>
                ) : (
                  <p className="text-sm text-muted">Yêu cầu đã ở trạng thái {d.state_label}.</p>
                )}
              </Card>
              <Card title="Chính sách và hạn mức">
                {d.policy ? (
                  <KeyValue items={[
                    { label: "Quy tắc", value: d.policy.description },
                    { label: "Vai trò duyệt", value: d.policy.approver_role_labels.join(", ") },
                    { label: "Khoảng tiền", value: d.policy.min_amount || d.policy.max_amount ? `${d.policy.min_amount ? `trên ${money(d.policy.min_amount)}` : "từ 0"}${d.policy.max_amount ? ` đến ${money(d.policy.max_amount)}` : ", không giới hạn"}` : "Mọi mức tiền" },
                    { label: "Xác thực lại", value: d.policy.require_step_up ? "Bắt buộc (MFA)" : "Không" },
                    { label: "Người thực hiện", value: d.policy.separate_executor ? "Tách khỏi người duyệt" : "Theo nghiệp vụ" },
                    { label: "Bộ quy tắc", value: `v${d.policy.policy_set_version} · hiệu lực ${dmy(d.policy.effective_from)}` }
                  ]} />
                ) : <p className="text-sm text-muted">Vai trò duyệt: {d.approver_role_labels.join(", ")}.</p>}
              </Card>
              <Card title="Lịch sử quyết định">
                {d.decisions.length ? (
                  <AuditTimeline items={d.decisions.map((x) => ({ at: `${dmy(x.created_at)} ${timeOf(x.created_at)}`, title: `${DECISION_LABEL[x.decision] ?? x.decision} · phiên bản ${x.object_version}`, actor: `${x.decided_by_member?.display_name ?? "Hệ thống"}${x.on_behalf_of_member ? ` (uỷ quyền của ${x.on_behalf_of_member.display_name})` : ""}${x.step_up_at ? " · có MFA" : ""}`, detail: x.reason ?? undefined, tone: x.decision === "approved" ? "success" : x.decision === "rejected" ? "danger" : "warning" }))} />
                ) : <p className="text-sm text-muted">Chưa có quyết định.</p>}
              </Card>
            </div>
          </div>
        )}
      </ApiState>
      {stepUp.dialog}
      {d ? (
        <RiskConfirm
          open={Boolean(confirm)}
          onClose={() => setConfirm(null)}
          title={confirm === "approved" ? "Xác nhận duyệt đúng bản đang xem" : confirm === "rejected" ? "Từ chối yêu cầu" : "Yêu cầu sửa"}
          confirmLabel={confirm === "approved" ? "Duyệt" : confirm === "rejected" ? "Từ chối" : "Gửi yêu cầu sửa"}
          tone={confirm === "rejected" ? "danger" : "primary"}
          requireReason={confirm !== "approved"}
          loading={decide.pending}
          items={[
            { label: "Yêu cầu", value: `${d.code} · ${d.title}` },
            { label: "Đối tượng", value: `${d.object_code ?? d.object_id} · phiên bản ${viewing?.objectVersion ?? d.object_version}` },
            { label: "Hash bản đang xem", value: <HashText hash={viewing?.hash ?? d.content_hash} /> },
            { label: "Số tiền", value: d.amount ? money(d.amount) : "Không áp dụng" },
            { label: "Người đề nghị", value: d.requested_by_member?.display_name ?? "" }
          ]}
          note={d.require_step_up && confirm === "approved" ? <p className="text-xs text-muted">Chính sách yêu cầu xác thực lại trong 15 phút gần nhất.</p> : null}
          onConfirm={(reason) => {
            const go = () => void submit(confirm!, reason);
            if (confirm === "approved" && d.require_step_up) stepUp.ensure(go);
            else go();
          }}
        />
      ) : null}
      <ConfirmDialog
        open={withdraw}
        onClose={() => setWithdraw(false)}
        title="Rút yêu cầu duyệt"
        confirmLabel="Rút yêu cầu"
        tone="warning"
        requireReason
        loading={doWithdraw.pending}
        description="Yêu cầu sẽ đóng; đối tượng trở về trạng thái trước khi gửi duyệt theo quy tắc của nhóm sở hữu."
        onConfirm={async (reason) => {
          const r = await doWithdraw.run(reason);
          if (r) {
            setWithdraw(false);
            setViewing(null);
            state.reload();
          }
        }}
      />
    </>
  );
}
