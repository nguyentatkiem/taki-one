"use client";
/**
 * S29 Chi trả và đối soát ngân hàng (chế độ tệp). Xuất tệp không phải đã chi; dòng chưa rõ hiển thị "Đang đối soát",
 * nút chi lại khoá có lý do cho tới khi đối soát; dòng thất bại đã xác nhận tạo lần chi mới có phê duyệt.
 */
import * as React from "react";
import { CheckCircle2, CircleSlash, Database, Download, FileUp, Hourglass, RefreshCw, Scale, Users, XCircle } from "lucide-react";
import { AuditTimeline, Button, Card, Checkbox, ConfirmDialog, DataTable, Drawer, EmptyState, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "./page";
import { ApprovalDialog, Money, useStepUp } from "./common";
import { G5Tile, HashText, PaymentStateBadge, periodText, when } from "./g5-shared";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { moneyFull } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Summary { total_count: number; total_amount: string | null; by_state: Record<string, { count: number; amount: string | null }>; settled_amount: string | null; outstanding_amount: string | null; fully_settled: boolean }
interface ListData {
  batches: { id: string; run_id: string; run_title: string; period: string; title: string; status: string; kind: string; line_count: number; total_amount: string | null; exported_at: string | null; created_at: string; version: number; summary: Summary; unresolved: number }[];
  eligible_runs: { run_id: string; title: string; period: string; obligation_count: number; total: string | null; obligation_ids: string[]; approval_valid: boolean; approval_reason: string | null }[];
  connectors: { id: string; kind: string; name: string; mode: string; verified: boolean; status: string }[];
  mode: string;
  direct_transfer: boolean;
}
interface Line {
  line_no: number; id: string; obligation_id: string; attempt_no: number; previous_instruction_id: string | null; employment_id: string; employee_code: string | null; full_name: string | null; amount: string | null; currency: string; payment_ref: string;
  beneficiary: { version_id: string; token: string; bank_name: string | null; account_masked: string | null } | null; state: string; failure_reason: string | null; settled_at: string | null; version: number; review_owner: string | null; review_due_at: string | null; blocked_reason: string | null;
  retry_approval: { id: string; state: string; subject_hash: string; expires_at: string | null; requested_by: string } | null; newer_attempt: { id: string; attempt_no: number; state: string; batch_id: string } | null; is_latest: boolean;
  beneficiary_change: { reason: string; pending: boolean } | null; actions: { retry: { ok: boolean; reason: string | null }; reconcile: { ok: boolean; reason: string | null } };
  reconciliations: { id: string; decision: string; method: string; reason: string; evidence: string | null; observation_id: string | null; decided_by: string | null; created_at: string }[];
  observations: { id: string; external_ref: string; amount: string | null; currency: string; observed_state: string; observed_at: string; name_masked: string | null; used_by: string | null; token_matches: boolean | null }[];
  review_items: { observation_id: string | null; reasons: string[]; created_at: string }[];
}
interface DetailData {
  batch: { id: string; title: string; kind: string; status: string; run_id: string; run_title: string; period: string; run_hash: string | null; bank_schema: string; line_count: number; total_amount: string | null; checksum: string | null; created_by: string | null; created_at: string; exported_by: string | null; exported_at: string | null; version: number; approval_id: string | null };
  summary: Summary;
  lines: Line[];
  exports: { id: string; seq: number; status: string; checksum: string; line_count: number; total_amount: string | null; exported_by: string | null; exported_at: string; expires_at: string; downloaded_at: string | null; download_count: number; superseded_reason: string | null; expired: boolean }[];
  imports: { id: string; file_name: string; status: string; total_rows: number; ok_rows: number; created_at: string }[];
  timeline: { at: string; title: string; actor: string | null; detail?: string; tone?: string }[];
  can: { export: boolean; export_reason: string | null; import: boolean; import_reason: string | null };
}
interface ImportRow { row_no: number; external_ref: string | null; payment_ref: string | null; instruction_id: string | null; match_kind: string; outcome: string; reasons: string[] }

const MATCH_LABEL: Record<string, { tone: "success" | "warning" | "danger" | "neutral" | "info"; text: string }> = {
  exact: { tone: "success", text: "Khớp chính xác" }, needs_review: { tone: "warning", text: "Cần người xem" }, no_match: { tone: "danger", text: "Không khớp" }, duplicate: { tone: "neutral", text: "Trùng (bỏ qua)" }, invalid: { tone: "danger", text: "Không hợp lệ" }
};

const SAMPLE_STATEMENT = "external_ref,payment_ref,amount,currency,beneficiary_token,beneficiary_name,status,observed_at\n";

export function PaymentsView() {
  const [url, setUrl] = useUrlState({ batch: "" });
  const list = useApi<ListData>("/payment-batches");
  const batchId = url.batch || list.data?.batches.find((b) => !b.summary.fully_settled)?.id || list.data?.batches[0]?.id || "";
  const detail = useApi<DetailData>(batchId ? `/payment-batches/${encodeURIComponent(batchId)}` : null);
  const { can } = useSession();
  const toast = useToast();
  const step = useStepUp();
  const [search, setSearch] = React.useState("");
  const [drawer, setDrawer] = React.useState<Line | null>(null);
  const [reconcileLine, setReconcileLine] = React.useState<Line | null>(null);
  const [retryLine, setRetryLine] = React.useState<Line | null>(null);
  const [approveRetry, setApproveRetry] = React.useState<Line | null>(null);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [importOpen, setImportOpen] = React.useState(false);
  const reload = () => {
    list.reload();
    detail.reload();
  };

  const createBatch = useAction(async (key: string, body: { locked_run_id: string; obligation_ids: string[] }) => api.post<{ batch_id: string; line_count: number }>("/payment-batches", body, key));
  const exportBatch = useAction(async (key: string, id: string, version: number) => api.post<{ export: { download_url: string; line_count: number; checksum: string }; excluded_lines: { employee_code: string; reason: string }[]; notice: string }>(`/payment-batches/${id}/export`, { expected_version: version }, key));
  const newLink = useAction(async (key: string, exportId: string) => api.post<{ download_url: string }>(`/payment-exports/${exportId}/links`, {}, key));
  const retry = useAction(async (key: string, l: Line, reason: string) => api.post<{ attempt_no: number }>(`/payments/${l.id}/retry`, { expected_version: l.version, reason }, key));
  const decideRetry = useAction(async (key: string, approvalId: string, body: Record<string, unknown>) => api.post(`/payment-retries/${approvalId}/decide`, body, key));

  const d = detail.data;
  const unresolved = d?.lines.filter((l) => ["unknown", "reconciling", "needs_review"].includes(l.state) && l.actions.reconcile.ok) ?? [];
  const exportReason = !can("payroll.export") ? "Bạn không có quyền xuất tệp ngân hàng" : d ? d.can.export_reason : "Chọn lô chi trả";
  const createReason = !can("payroll.export") ? "Bạn không có quyền tạo lô chi trả" : !list.data?.eligible_runs.length ? "Không có bảng lương đã khoá còn nghĩa vụ chưa lập lệnh chi" : null;

  const doExport = () => {
    if (!d) return;
    step.ensure(async () => {
      const r = await exportBatch.run(d.batch.id, d.batch.version);
      if (r) {
        toast.push({ tone: "success", title: `Đã xuất tệp ${r.data.export.line_count} dòng (chưa chi)`, detail: r.data.excluded_lines.length ? `Khoá ${r.data.excluded_lines.length} dòng do người nhận đổi sau duyệt; cần lần chi mới có phê duyệt` : r.data.notice });
        window.location.href = r.data.export.download_url;
      }
      reload();
    });
  };
  const download = (exportId: string) =>
    step.ensure(async () => {
      const r = await newLink.run(exportId);
      if (r) window.location.href = r.data.download_url;
    });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Chi trả và đối soát ngân hàng"
        subtitle="Tạo lô chi trả có kiểm soát, nhận trạng thái từng dòng và xử lý kết quả chưa rõ."
        actions={
          <>
            <Button variant="primary" icon={<Database className="h-4 w-4" />} loading={exportBatch.pending || createBatch.pending} disabledReason={d && d.batch.status === "prepared" ? exportReason : createReason} onClick={() => (d && d.batch.status === "prepared" ? doExport() : setCreateOpen(true))}>
              {d && d.batch.status === "prepared" ? "Xuất tệp ngân hàng" : "Tạo tệp ngân hàng"}
            </Button>
            <Button variant="secondary" icon={<FileUp className="h-4 w-4" />} disabledReason={can("treasury.reconcile") ? null : "Bạn không có quyền nhập sao kê"} onClick={() => setImportOpen(true)}>Nhập sao kê</Button>
            <Button variant="secondary" icon={<RefreshCw className="h-4 w-4" />} disabledReason={!can("treasury.reconcile") ? "Bạn không có quyền đối soát" : !unresolved.length ? "Không có dòng chưa rõ cần đối soát trong lô đang xem" : null} onClick={() => setReconcileLine(unresolved[0])}>Đối soát giao dịch</Button>
          </>
        }
      />
      <ApiState state={list}>
        {(ld) => (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-sm shadow-card">
              <CircleSlash className="h-5 w-5 text-muted" aria-hidden />
              <b className="text-navy">{ld.direct_transfer ? "Có kết nối chuyển tiền đã xác minh" : "Không có kết nối chuyển tiền trực tiếp"}</b>
              <StatusBadge tone="info">Chế độ: {ld.mode === "file" ? "Tệp" : "API"}</StatusBadge>
              <span className="text-muted">Xuất tệp lệnh chuyển tiền để gửi ngân hàng, sau đó nhập sao kê để cập nhật trạng thái và đối soát.</span>
            </div>
            {ld.batches.length ? (
              <label className="flex flex-wrap items-center gap-2 text-sm text-muted">
                <span>Lô chi trả</span>
                <Select aria-label="Chọn lô chi trả" value={batchId} onChange={(e) => setUrl({ batch: e.target.value })} className="min-w-[280px]">
                  {ld.batches.map((b) => <option key={b.id} value={b.id}>{b.title} · {b.line_count} dòng · {b.status}</option>)}
                </Select>
              </label>
            ) : <EmptyState title="Chưa có lô chi trả" description="Khoá bảng lương ở màn Phê duyệt và khoá, sau đó tạo tệp ngân hàng từ nghĩa vụ chi trả." />}
          </div>
        )}
      </ApiState>
      {batchId ? (
        <ApiState state={detail}>
          {(dd) => {
            const s = dd.summary;
            const unk = (s.by_state.unknown?.count ?? 0) + (s.by_state.reconciling?.count ?? 0) + (s.by_state.needs_review?.count ?? 0);
            const unkAmt = [s.by_state.unknown?.amount, s.by_state.reconciling?.amount, s.by_state.needs_review?.amount].filter((x): x is string => Boolean(x)).reduce((a, b) => (BigInt(a) + BigInt(b)).toString(), "0");
            const rows = dd.lines.filter((l) => !search || `${l.employee_code} ${l.full_name} ${l.amount} ${l.payment_ref}`.toLowerCase().includes(search.toLowerCase()));
            return (
              <div className="space-y-5">
                <MetaBar meta={detail.meta} onRefresh={reload} />
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
                  <G5Tile label={`Lô: ${dd.batch.title}`} value={periodText(dd.batch.period)} hint={dd.batch.kind === "retry" ? "Lần chi mới" : dd.batch.run_title} />
                  <G5Tile label="Tổng dòng" value={s.total_count} icon={<Users className="h-5 w-5" />} />
                  <G5Tile label="Tổng số tiền" value={<Money value={s.total_amount} redacted={s.total_amount === null} />} />
                  <G5Tile label="Đã chi trả" tone="success" icon={<CheckCircle2 className="h-5 w-5 text-success" />} value={<Money value={s.settled_amount} redacted={s.settled_amount === null} />} hint={`${s.by_state.settled?.count ?? 0} dòng`} />
                  <G5Tile label="Chi trả thất bại" tone="danger" icon={<XCircle className="h-5 w-5 text-danger" />} value={<Money value={s.by_state.failed?.amount ?? "0"} redacted={s.total_amount === null} />} hint={`${s.by_state.failed?.count ?? 0} dòng`} />
                  <G5Tile label="Đang đối soát (chưa rõ)" tone="warning" icon={<Hourglass className="h-5 w-5 text-warning" />} value={<Money value={unkAmt} redacted={s.total_amount === null} />} hint={`${unk} dòng · còn phải chi ${s.outstanding_amount ? moneyFull(s.outstanding_amount) : "N/A"}`} />
                </div>
                {!s.fully_settled ? <Notice tone="warning" title="Lô chưa chi xong">Mỗi dòng xử lý riêng. Lô không được đánh dấu đã chi khi còn dòng thất bại, chưa rõ hoặc mới xuất tệp.</Notice> : null}
                <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                  <Card className="xl:col-span-2" title={`Danh sách chi trả (${dd.lines.length} dòng)`} actions={<Input aria-label="Tìm theo mã, họ tên, số tiền" placeholder="Tìm theo mã, họ tên, số tiền…" value={search} onChange={(e) => setSearch(e.target.value)} className="w-56" />}>
                    <DataTable
                      caption="Danh sách dòng chi trả"
                      rows={rows}
                      rowKey={(r) => r.id}
                      dense
                      footer={{ total: rows.length, source: "Lệnh chi + quan sát ngân hàng", asOf: when(detail.meta?.as_of) }}
                      mobileCard={(l) => (
                        <div className="space-y-1 text-sm">
                          <div className="flex items-center justify-between gap-2"><b className="text-navy">{l.employee_code} · {l.full_name}</b><Money value={l.amount} redacted={l.amount === null} /></div>
                          <PaymentStateBadge state={l.state} />
                          <LineActions l={l} onDetail={() => setDrawer(l)} onRetry={() => setRetryLine(l)} onReconcile={() => setReconcileLine(l)} />
                        </div>
                      )}
                      columns={[
                        { key: "no", header: "#", cell: (l) => l.line_no, width: 40 },
                        { key: "code", header: "Mã NV", sticky: true, cell: (l) => l.employee_code },
                        { key: "name", header: "Họ và tên", cell: (l) => l.full_name },
                        { key: "acct", header: "Tài khoản nhận", cell: (l) => (l.beneficiary ? <span className="font-mono text-xs">{l.beneficiary.account_masked}</span> : <span className="text-muted">Đã ẩn</span>) },
                        { key: "amt", header: "Số tiền (đ)", align: "right", cell: (l) => <Money value={l.amount} redacted={l.amount === null} /> },
                        { key: "st", header: "Trạng thái", cell: (l) => <div className="space-y-0.5"><PaymentStateBadge state={l.state} />{l.attempt_no > 1 ? <p className="text-[11px] text-muted">Lần {l.attempt_no}</p> : null}{l.newer_attempt ? <p className="text-[11px] text-muted">Đã có lần {l.newer_attempt.attempt_no} ({l.newer_attempt.state})</p> : null}</div> },
                        { key: "act", header: "Hành động", cell: (l) => <LineActions l={l} onDetail={() => setDrawer(l)} onRetry={() => setRetryLine(l)} onReconcile={() => setReconcileLine(l)} /> }
                      ]}
                    />
                  </Card>
                  <div className="space-y-5">
                    <Card title="Thông tin lô chi trả">
                      <KeyValue items={[
                        { label: "Mã lô", value: dd.batch.id },
                        { label: "Kỳ lương", value: `${dd.batch.run_title}` },
                        { label: "Phiên bản bảng lương", value: <HashText value={dd.batch.run_hash} /> },
                        { label: "Mẫu tệp", value: dd.batch.bank_schema },
                        { label: "Ngày tạo", value: when(dd.batch.created_at) },
                        { label: "Người tạo", value: dd.batch.created_by ?? "N/A" },
                        { label: "Trạng thái lô", value: dd.batch.status }
                      ]} />
                    </Card>
                    <Card title="Tệp đã xuất" subtitle="Tệp có hạn tải ngắn; tải lại cần xác thực lại">
                      {dd.exports.length ? (
                        <ul className="space-y-2">
                          {dd.exports.map((x) => (
                            <li key={x.id} className="rounded-md border border-border p-2 text-sm">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-semibold text-navy">Lần {x.seq} · {x.line_count} dòng</span>
                                <StatusBadge tone={x.status === "active" && !x.expired ? "info" : "neutral"}>{x.status === "superseded" ? "Bị thay thế" : x.expired ? "Hết hạn" : "Còn hiệu lực"}</StatusBadge>
                              </div>
                              <p className="mt-1 text-xs text-muted">Checksum <HashText value={x.checksum} /> · {when(x.exported_at)} · {x.exported_by}</p>
                              {x.superseded_reason ? <p className="text-xs text-warning">{x.superseded_reason}</p> : null}
                              <Button size="sm" variant="link" icon={<Download className="h-3.5 w-3.5" />} loading={newLink.pending} disabledReason={!can("payroll.export") ? "Bạn không có quyền tải tệp ngân hàng" : x.status !== "active" ? "Tệp đã bị thay thế" : x.expired ? "Tệp đã hết hạn lưu tải" : null} onClick={() => download(x.id)}>Tải tệp</Button>
                            </li>
                          ))}
                        </ul>
                      ) : <p className="text-sm text-muted">Chưa xuất tệp. {dd.can.export_reason ?? "Bấm Xuất tệp ngân hàng để tạo tệp (chưa phải đã chi)."}</p>}
                    </Card>
                    <Card title="Tiến trình xử lý">
                      <AuditTimeline items={dd.timeline.map((x) => ({ at: when(x.at), title: x.title, actor: x.actor ?? undefined, detail: x.detail, tone: (x.tone as "success" | "warning" | undefined) ?? undefined }))} />
                    </Card>
                  </div>
                </div>
                <Notice tone="info" title="Lưu ý quy tắc">Tệp xuất không là đã trả; timeout chuyển sang chưa rõ (đang đối soát), không gửi lại cho tới khi đối soát.</Notice>
              </div>
            );
          }}
        </ApiState>
      ) : null}

      <Drawer open={Boolean(drawer)} onClose={() => setDrawer(null)} title={drawer ? `Chi tiết ${drawer.payment_ref}` : ""}>
        {drawer ? (
          <div className="space-y-4">
            <KeyValue items={[
              { label: "Nhân viên", value: `${drawer.employee_code} · ${drawer.full_name}` },
              { label: "Số tiền", value: <Money value={drawer.amount} redacted={drawer.amount === null} /> },
              { label: "Trạng thái", value: <PaymentStateBadge state={drawer.state} /> },
              { label: "Lần chi", value: `${drawer.attempt_no}${drawer.previous_instruction_id ? ` (liên kết dòng ${drawer.previous_instruction_id})` : ""}` },
              { label: "Ngân hàng / tài khoản", value: drawer.beneficiary ? `${drawer.beneficiary.bank_name ?? ""} ${drawer.beneficiary.account_masked ?? ""}` : "Đã ẩn theo quyền" },
              { label: "Lý do thất bại", value: drawer.failure_reason ?? "N/A" },
              { label: "Người phụ trách đối soát", value: drawer.review_owner ? `${drawer.review_owner} · hạn ${when(drawer.review_due_at)}` : "N/A" }
            ]} />
            {drawer.beneficiary_change ? <Notice tone="warning" title="Người nhận thay đổi">{drawer.beneficiary_change.reason}</Notice> : null}
            {drawer.blocked_reason ? <Notice tone="warning" title="Khoá xuất">{drawer.blocked_reason}</Notice> : null}
            {drawer.retry_approval ? (
              <Notice tone={drawer.retry_approval.state === "approved" ? "success" : "warning"} title={`Phê duyệt lần chi mới: ${drawer.retry_approval.state}`}>
                Hạn {when(drawer.retry_approval.expires_at)}.
                {drawer.retry_approval.state === "pending" ? <div className="mt-2"><Button size="sm" variant="primary" disabledReason={!can("payroll.approve") ? "Chỉ người duyệt cuối được phê duyệt lần chi mới" : null} onClick={() => setApproveRetry(drawer)}>Xem và duyệt lần chi mới</Button></div> : null}
              </Notice>
            ) : null}
            <div>
              <p className="mb-1 text-sm font-semibold text-navy">Quan sát ngân hàng</p>
              {drawer.observations.length ? (
                <ul className="space-y-1 text-xs">{drawer.observations.map((o) => <li key={o.id} className="rounded border border-border p-2">{o.external_ref} · {o.observed_state} · <Money value={o.amount} redacted={o.amount === null} /> {o.currency} · {when(o.observed_at)}{o.used_by ? " · đã dùng đối soát" : ""}{o.token_matches === false ? " · token khác" : ""}</li>)}</ul>
              ) : <p className="text-xs text-muted">Chưa có quan sát nào cho mã tham chiếu này.</p>}
            </div>
            {drawer.review_items.length ? <Notice tone="warning" title="Cần người xem">{drawer.review_items.map((r, i) => <p key={i}>{r.reasons.join("; ")}</p>)}</Notice> : null}
            <div>
              <p className="mb-1 text-sm font-semibold text-navy">Lịch sử đối soát</p>
              {drawer.reconciliations.length ? <AuditTimeline items={drawer.reconciliations.map((r) => ({ at: when(r.created_at), title: `${r.decision} (${r.method === "manual" ? "thủ công" : "khớp tự động"})`, actor: r.decided_by ?? undefined, detail: [r.reason, r.evidence].filter(Boolean).join(" · ") }))} /> : <p className="text-xs text-muted">Chưa có.</p>}
            </div>
          </div>
        ) : null}
      </Drawer>

      <ReconcileDialog line={reconcileLine} onClose={() => setReconcileLine(null)} onDone={reload} />
      <ConfirmDialog
        open={Boolean(retryLine)}
        onClose={() => setRetryLine(null)}
        requireReason
        tone="warning"
        loading={retry.pending}
        title="Tạo lần chi mới"
        confirmLabel="Tạo lần chi mới (chờ phê duyệt)"
        description={retryLine ? <div className="space-y-2"><p>Dòng {retryLine.payment_ref} ({retryLine.employee_code}) đã {retryLine.state === "failed" ? "thất bại được xác nhận" : "bị thay thế"}. Hệ thống tạo lần chi {retryLine.attempt_no + 1} liên kết dòng này, tới tài khoản nhận hiện hành đã xác minh.</p><p>Lần chi mới cần người duyệt cuối phê duyệt trước khi xuất tệp. Dòng đã chi không bị gửi lại.</p></div> : null}
        onConfirm={async (reason) => {
          if (!retryLine) return;
          const r = await retry.run(retryLine, reason);
          if (r) toast.push({ tone: "success", title: `Đã tạo lần chi ${r.data.attempt_no}`, detail: "Chờ người duyệt cuối phê duyệt trước khi xuất tệp" });
          setRetryLine(null);
          reload();
        }}
      />
      {approveRetry?.retry_approval ? (
        <ApprovalDialog
          open
          onClose={() => setApproveRetry(null)}
          pending={decideRetry.pending}
          subject={{ title: "Duyệt lần chi mới", target: `${approveRetry.employee_code} · ${approveRetry.payment_ref}`, version: approveRetry.attempt_no, hash: approveRetry.retry_approval.subject_hash, totals: [{ label: "Số tiền", value: <Money value={approveRetry.amount} redacted={approveRetry.amount === null} /> }], evidence: <p className="text-xs">Tài khoản nhận: {approveRetry.beneficiary?.bank_name} {approveRetry.beneficiary?.account_masked ?? "đã ẩn"} · liên kết dòng {approveRetry.previous_instruction_id}</p> }}
          onDecide={(dec) => step.ensure(async () => {
            const r = await decideRetry.run(approveRetry.retry_approval!.id, { decision: dec.decision, expected_subject_hash: dec.expected_subject_hash, ...(dec.reason ? { reason: dec.reason } : {}) });
            if (r) toast.push({ tone: "success", title: dec.decision === "approved" ? "Đã duyệt lần chi mới" : "Đã từ chối lần chi mới" });
            setApproveRetry(null);
            setDrawer(null);
            reload();
          })}
        />
      ) : null}
      <CreateBatchDialog open={createOpen} onClose={() => setCreateOpen(false)} runs={list.data?.eligible_runs ?? []} pending={createBatch.pending} onCreate={async (runId, ids) => {
        const r = await createBatch.run({ locked_run_id: runId, obligation_ids: ids });
        if (r) {
          toast.push({ tone: "success", title: `Đã tạo lô ${r.data.line_count} dòng`, detail: "Chưa xuất tệp, chưa chi" });
          setCreateOpen(false);
          setUrl({ batch: r.data.batch_id });
          list.reload();
        }
      }} />
      <ImportDialog open={importOpen} onClose={() => setImportOpen(false)} onDone={reload} />
      {step.dialog}
    </div>
  );
}

function LineActions({ l, onDetail, onRetry, onReconcile }: { l: Line; onDetail: () => void; onRetry: () => void; onReconcile: () => void }) {
  const showRetry = ["failed", "superseded", "unknown", "reconciling", "needs_review"].includes(l.state);
  const showReconcile = !["settled", "superseded", "cancelled", "prepared", "failed"].includes(l.state);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Button size="sm" variant="secondary" onClick={onDetail}>Xem chi tiết</Button>
      {showRetry ? <Button size="sm" variant="primary" icon={<RefreshCw className="h-3.5 w-3.5" />} disabledReason={l.actions.retry.ok ? null : l.actions.retry.reason} onClick={onRetry}>Chi lại</Button> : null}
      {showReconcile ? <Button size="sm" variant="secondary" icon={<Scale className="h-3.5 w-3.5" />} disabledReason={l.actions.reconcile.ok ? null : l.actions.reconcile.reason} onClick={onReconcile}>Đối soát</Button> : null}
    </div>
  );
}

function ReconcileDialog({ line, onClose, onDone }: { line: Line | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [decision, setDecision] = React.useState("settled");
  const [obs, setObs] = React.useState<string[]>([]);
  const [reason, setReason] = React.useState("");
  const [evidence, setEvidence] = React.useState("");
  React.useEffect(() => {
    setDecision("settled");
    setObs([]);
    setReason("");
    setEvidence("");
  }, [line?.id]);
  const act = useAction(async (key: string, id: string, body: Record<string, unknown>) => api.post<{ state: string }>(`/payments/${id}/reconcile`, body, key));
  if (!line) return null;
  const free = line.observations.filter((o) => !o.used_by || o.used_by === line.id);
  const needEvidence = (decision === "settled" || decision === "failed") && !obs.length && evidence.trim().length < 10;
  const blocked = reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : needEvidence ? "Kết luận đã chi/thất bại cần quan sát ngân hàng hoặc mô tả bằng chứng (≥ 10 ký tự)" : null;
  return (
    <Modal open onClose={onClose} title={`Đối soát ${line.payment_ref}`} size="md" footer={
      <>
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={act.pending} disabledReason={blocked} onClick={async () => {
          const r = await act.run(line.id, { expected_version: line.version, decision, bank_observation_ids: obs, reason: reason.trim(), ...(evidence.trim() ? { evidence: evidence.trim() } : {}) });
          if (r) {
            toast.push({ tone: r.data.state === "settled" ? "success" : "info", title: `Đã ghi kết quả đối soát: ${r.data.state}` });
            onClose();
            onDone();
          }
        }}>Ghi kết quả đối soát</Button>
      </>
    }>
      <div className="space-y-4">
        <KeyValue items={[{ label: "Trạng thái hiện tại", value: <PaymentStateBadge state={line.state} /> }, { label: "Số tiền", value: <Money value={line.amount} redacted={line.amount === null} /> }, { label: "Phiên bản dòng", value: `v${line.version}` }]} />
        <Field label="Kết luận" htmlFor="rec-decision" required>
          <Select id="rec-decision" value={decision} onChange={(e) => setDecision(e.target.value)}>
            <option value="settled">Đã chi (có bằng chứng)</option>
            <option value="failed">Thất bại đã xác nhận (có bằng chứng)</option>
            <option value="still_unknown">Vẫn chưa rõ: giao người phụ trách, hạn 2 ngày</option>
            <option value="needs_review">Cần người xem thêm</option>
          </Select>
        </Field>
        <div>
          <p className="mb-1 text-sm font-semibold text-navy">Quan sát ngân hàng làm bằng chứng</p>
          {free.length ? free.map((o) => (
            <Checkbox key={o.id} checked={obs.includes(o.id)} onChange={(v) => setObs((x) => (v ? [...x, o.id] : x.filter((y) => y !== o.id)))} label={`${o.external_ref} · ${o.observed_state} · ${o.amount ?? "đã ẩn"} ${o.currency}`} description={o.token_matches === false ? "Token người nhận khác lệnh chi" : undefined} />
          )) : <p className="text-xs text-muted">Chưa có quan sát chưa dùng cho mã tham chiếu này; mô tả bằng chứng bên dưới.</p>}
        </div>
        <Field label="Lý do" htmlFor="rec-reason" required>
          <Textarea id="rec-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Field label="Bằng chứng (sao kê, mã tra soát, xác nhận của ngân hàng)" htmlFor="rec-evidence">
          <Textarea id="rec-evidence" rows={2} value={evidence} onChange={(e) => setEvidence(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function CreateBatchDialog({ open, onClose, runs, pending, onCreate }: { open: boolean; onClose: () => void; runs: ListData["eligible_runs"]; pending: boolean; onCreate: (runId: string, ids: string[]) => void }) {
  const [runId, setRunId] = React.useState("");
  React.useEffect(() => {
    if (open) setRunId(runs[0]?.run_id ?? "");
  }, [open, runs]);
  const r = runs.find((x) => x.run_id === runId);
  return (
    <Modal open={open} onClose={onClose} title="Tạo lô chi trả từ bảng lương đã khoá" size="md" footer={
      <>
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={pending} disabledReason={!r ? "Chọn bảng lương đã khoá" : !r.approval_valid ? r.approval_reason ?? "Phê duyệt không còn hiệu lực" : null} onClick={() => r && onCreate(r.run_id, r.obligation_ids)}>Tạo lô ({r?.obligation_count ?? 0} dòng)</Button>
      </>
    }>
      <div className="space-y-3">
        <Field label="Bảng lương đã khoá" htmlFor="cb-run" required>
          <Select id="cb-run" value={runId} onChange={(e) => setRunId(e.target.value)}>
            {runs.map((x) => <option key={x.run_id} value={x.run_id}>{x.title} · {x.obligation_count} nghĩa vụ</option>)}
          </Select>
        </Field>
        {r ? <KeyValue items={[{ label: "Số dòng", value: r.obligation_count }, { label: "Tổng tiền (từ bản đã duyệt)", value: <Money value={r.total} redacted={r.total === null} /> }, { label: "Phê duyệt", value: r.approval_valid ? "Còn hiệu lực" : r.approval_reason }]} /> : null}
        <p className="text-xs text-muted">Số tiền và token người nhận lấy từ bản đã duyệt; không nhập tay. Tạo lô chưa xuất tệp và chưa chi.</p>
      </div>
    </Modal>
  );
}

function ImportDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [fileName, setFileName] = React.useState("sao-ke.csv");
  const [text, setText] = React.useState(SAMPLE_STATEMENT);
  const [rows, setRows] = React.useState<ImportRow[] | null>(null);
  React.useEffect(() => {
    if (open) {
      setRows(null);
      setText(SAMPLE_STATEMENT);
    }
  }, [open]);
  const act = useAction(async (key: string, mode: "preview" | "commit") => api.post<{ rows: ImportRow[]; counts: Record<string, number>; already_imported?: boolean }>("/payment-imports", { file_name: fileName, csv: text, mode }, key));
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setFileName(f.name);
    setText(await f.text());
    setRows(null);
  };
  return (
    <Modal open={open} onClose={onClose} title="Nhập sao kê / kết quả ngân hàng" size="lg" footer={
      <>
        <Button onClick={onClose}>Đóng</Button>
        <Button variant="secondary" loading={act.pending} disabledReason={text.trim().split("\n").length < 2 ? "Dán hoặc chọn tệp có ít nhất một dòng dữ liệu" : null} onClick={async () => { const r = await act.run("preview"); if (r) setRows(r.data.rows); }}>Xem trước khớp lệnh</Button>
        <Button variant="primary" loading={act.pending} disabledReason={!rows ? "Xem trước trước khi ghi" : null} onClick={async () => {
          const r = await act.run("commit");
          if (r) {
            toast.push({ tone: "success", title: r.data.already_imported ? "Tệp đã được nhập trước đó; không ghi lại" : `Đã nhập ${r.data.counts.total} dòng`, detail: `Khớp chính xác ${r.data.counts.exact}, cần xem ${r.data.counts.needs_review}, không khớp ${r.data.counts.no_match}` });
            setRows(r.data.rows);
            onDone();
          }
        }}>Ghi quan sát và đối soát tự động</Button>
      </>
    }>
      <div className="space-y-3">
        <p className="text-sm text-muted">Cột: external_ref, payment_ref, amount (số nguyên VND), currency, beneficiary_token, beneficiary_name, status (settled/failed/acknowledged/pending), observed_at (ISO 8601). Chỉ tự khớp khi đúng mã tham chiếu + số tiền + token + loại tiền; trùng tên không đủ.</p>
        <Field label="Chọn tệp CSV" htmlFor="imp-file"><input id="imp-file" type="file" accept=".csv,text/csv" onChange={(e) => onFile(e.target.files?.[0])} className="text-sm" /></Field>
        <Field label="Nội dung CSV" htmlFor="imp-text"><Textarea id="imp-text" rows={6} value={text} onChange={(e) => { setText(e.target.value); setRows(null); }} className="font-mono text-xs" /></Field>
        {rows ? (
          <DataTable caption="Kết quả khớp lệnh" rows={rows} rowKey={(r) => String(r.row_no)} dense columns={[
            { key: "n", header: "Dòng", cell: (r) => r.row_no },
            { key: "e", header: "Mã ngân hàng", cell: (r) => r.external_ref ?? "N/A" },
            { key: "p", header: "Mã tham chiếu", cell: (r) => r.payment_ref ?? "N/A" },
            { key: "m", header: "Khớp", cell: (r) => <StatusBadge tone={MATCH_LABEL[r.match_kind]?.tone ?? "neutral"}>{MATCH_LABEL[r.match_kind]?.text ?? r.match_kind}</StatusBadge> },
            { key: "o", header: "Xử lý", cell: (r) => <span className="text-xs">{r.outcome}{r.reasons.length ? <span className="block text-muted">{r.reasons.join("; ")}</span> : null}</span> }
          ]} />
        ) : null}
      </div>
    </Modal>
  );
}
