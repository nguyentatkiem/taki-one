"use client";
/**
 * G1 · M06: xem một batch nhập CSV (đã xem trước / đã ghi / bị chặn / đã huỷ): thẻ đếm, bảng dòng có kết quả và hướng xử lý,
 * quyết định cho dòng nghi trùng (bỏ qua hoặc vẫn tạo lead mới, không tự hợp nhất), ghi dòng đã duyệt, huỷ batch, tải báo cáo lỗi.
 * Kiểu dữ liệu bám response của apps/api/src/routes/modules/g1-import.ts.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Download, FileWarning, Files, Upload, XCircle } from "lucide-react";
import { Button, Card, ConfirmDialog, DataTable, EmptyState, Notice, Select, StatusBadge, Tabs, useToast, type Column, type Tone } from "@taki/design-system";
import { ApiState, MetaBar } from "@/components/page";
import { StatTile, StatusPill, VersionConflict, type MemberLite } from "@/components/common";
import { api, ApiError, qs, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dmy, fileSize, timeOf } from "@/lib/format";

export interface ImportBatch {
  id: string;
  file_name: string;
  mime: string | null;
  size_bytes: number;
  status: "previewed" | "committed" | "rejected" | "cancelled";
  reject_reason: string | null;
  mapping: Record<string, string>;
  defaults: Record<string, unknown>;
  total_rows: number;
  valid_rows: number;
  error_rows: number;
  duplicate_rows: number;
  committed_rows: number;
  created_by: MemberLite | null;
  created_at: string | null;
  committed_by: MemberLite | null;
  committed_at: string | null;
  version: number;
  to_commit?: number;
}

export interface ImportRow {
  row_no: number;
  data: Record<string, string>;
  normalized: { full_name?: string | null; org_name?: string | null; email?: string | null; phone?: string | null; phone_raw?: string | null; need?: string | null; kind?: string | null } | null;
  status: "valid" | "error" | "duplicate" | "committed" | "skipped";
  errors: { field: string; message: string }[];
  duplicate: { type: "lead" | "contact" | "row"; match_on: string; label: string; visible: { id: string; code: string; name: string; href: string }[]; hidden_count: number; row_no?: number; shared_contact?: boolean } | null;
  decision: "include" | "skip";
  lead_id: string | null;
  lead_code: string | null;
}

interface BatchDetail {
  batch: ImportBatch;
  rows: ImportRow[];
  fields: { key: string; label: string }[];
}

export const BATCH_STATUS: Record<ImportBatch["status"], { label: string; tone: Tone }> = {
  previewed: { label: "Đã xem trước, chưa ghi", tone: "warning" },
  committed: { label: "Đã ghi", tone: "success" },
  rejected: { label: "Bị chặn", tone: "danger" },
  cancelled: { label: "Đã huỷ", tone: "neutral" }
};

const ROW_STATUS: Record<ImportRow["status"], { label: string; tone: Tone }> = {
  valid: { label: "Hợp lệ", tone: "success" },
  duplicate: { label: "Nghi trùng", tone: "warning" },
  error: { label: "Lỗi dữ liệu", tone: "danger" },
  committed: { label: "Đã ghi", tone: "success" },
  skipped: { label: "Bỏ qua", tone: "neutral" }
};

const STATUS_TABS = [
  { key: "", label: "Tất cả" },
  { key: "valid", label: "Hợp lệ" },
  { key: "duplicate", label: "Nghi trùng" },
  { key: "error", label: "Lỗi dữ liệu" },
  { key: "committed", label: "Đã ghi" },
  { key: "skipped", label: "Bỏ qua" }
] as const;

function rowName(r: ImportRow): string {
  const n = r.normalized;
  return n?.full_name || n?.org_name || Object.values(r.data ?? {})[0] || "Chưa có tên";
}

function rowContact(r: ImportRow): { text: string; missing: boolean } {
  const n = r.normalized;
  const parts = [n?.email, n?.phone ?? null].filter(Boolean) as string[];
  if (parts.length) return { text: parts.join(" · "), missing: false };
  const raw = [n?.phone_raw].filter(Boolean) as string[];
  const bad = r.errors.filter((e) => e.field === "phone" || e.field === "email" || e.field === "contact");
  return { text: bad.length ? bad.map((e) => e.message).join("; ") : raw.join(" · ") || "Thiếu liên hệ", missing: true };
}

/** Tải báo cáo lỗi CSV (máy chủ đã vô hiệu hoá ô bắt đầu bằng ký tự công thức). */
export async function downloadErrorReport(batch: { id: string; file_name: string }) {
  const res = await fetch(`/api/v1/imports/${encodeURIComponent(batch.id)}/errors.csv`, { credentials: "same-origin", cache: "no-store" });
  if (!res.ok) {
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    throw new ApiError(res.status, body, res.headers.get("x-request-id"));
  }
  const blob = await res.blob();
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = `bao_cao_loi_${batch.file_name.replace(/\.csv$/i, "")}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 2000);
}

export function ImportBatchView({ id, status, onStatus, onChanged }: { id: string; status: string; onStatus: (s: string) => void; onChanged: () => void }) {
  const toast = useToast();
  const [cursors, setCursors] = React.useState<string[]>([]);
  const cursor = cursors[cursors.length - 1] ?? null;
  React.useEffect(() => setCursors([]), [id, status]);
  const st = useApi<BatchDetail>(`/imports/${encodeURIComponent(id)}${qs({ status: status || null, cursor })}`);
  useRealtime(["import.updated"], () => st.reload());
  const [conflict, setConflict] = React.useState(false);
  const [confirm, setConfirm] = React.useState<"commit" | "cancel" | null>(null);
  const [result, setResult] = React.useState<{ committed_rows: number; leads_created: number; already_committed: boolean } | null>(null);
  const [downloading, setDownloading] = React.useState(false);

  const onErr = (e: ApiError | null) => {
    if (e?.code === "VERSION_CONFLICT") setConflict(true);
  };
  const decide = useAction(async (key, batch: ImportBatch, rowNo: number, decision: "include" | "skip") => api.patch<{ version: number }>(`/imports/${encodeURIComponent(batch.id)}/rows`, { expected_version: batch.version, decisions: [{ row_no: rowNo, decision }] }, key));
  const commit = useAction(async (key, batch: ImportBatch) => api.post<{ committed_rows: number; leads_created: number; already_committed: boolean }>(`/imports/${encodeURIComponent(batch.id)}/commit`, { expected_version: batch.version }, key));
  const cancel = useAction(async (key, batch: ImportBatch) => api.post(`/imports/${encodeURIComponent(batch.id)}/cancel`, { expected_version: batch.version }, key));
  React.useEffect(() => onErr(decide.error), [decide.error]);
  React.useEffect(() => onErr(commit.error), [commit.error]);
  React.useEffect(() => onErr(cancel.error), [cancel.error]);

  return (
    <ApiState state={st}>
      {(d) => {
        const b = d.batch;
        const open = b.status === "previewed";
        const toCommit = b.to_commit ?? 0;
        const cols: Column<ImportRow>[] = [
          { key: "row", header: "Dòng", width: 64, cell: (r) => <span className="font-mono font-semibold text-navy">{String(r.row_no).padStart(2, "0")}</span> },
          { key: "name", header: "Khách hàng", cell: (r) => <span className="block max-w-[240px] break-words font-medium text-navy">{rowName(r)}{r.normalized?.org_name && r.normalized?.full_name ? <span className="block text-xs text-muted">{r.normalized.org_name}</span> : null}</span> },
          { key: "contact", header: "Liên hệ", cell: (r) => { const c = rowContact(r); return <span className={c.missing ? "text-danger" : "text-text"}>{c.text}</span>; } },
          { key: "result", header: "Kết quả", cell: (r) => <ResultPill r={r} /> },
          { key: "action", header: "Hướng xử lý", cell: (r) => <RowAction r={r} open={open} pending={decide.pending} onDecide={async (dec) => { const ok = await decide.run(b, r.row_no, dec); if (ok) { st.reload(); onChanged(); } }} /> }
        ];
        return (
          <div className="space-y-5">
            <MetaBar meta={st.meta} onRefresh={st.reload} label="Dữ liệu tính đến" />
            {conflict ? <VersionConflict message="Batch vừa được người khác cập nhật (quyết định dòng hoặc ghi). Tải bản mới nhất rồi thao tác lại." onReload={() => { setConflict(false); st.reload(); }} /> : null}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <StatTile label="Tổng dòng" value={b.total_rows} hint={b.file_name} icon={<Files className="h-5 w-5" />} />
              <StatTile label="Hợp lệ" value={b.valid_rows} hint="Sẵn sàng nhập" tone="good" icon={<CheckCircle2 className="h-5 w-5" />} />
              <StatTile label="Nghi trùng" value={b.duplicate_rows} hint="Cần xem xét" tone="warn" icon={<AlertTriangle className="h-5 w-5" />} />
              <StatTile label="Lỗi dữ liệu" value={b.error_rows} hint="Chưa được nhập" tone="bad" icon={<FileWarning className="h-5 w-5" />} />
            </div>
            <Card
              title="Kiểm tra dữ liệu trước khi nhập"
              subtitle={`${b.file_name} · ${fileSize(b.size_bytes)}${b.created_by ? ` · ${b.created_by.display_name}` : ""}${b.created_at ? ` · ${timeOf(b.created_at)} ${dmy(b.created_at)}` : ""}`}
              actions={
                <>
                  <StatusBadge tone={BATCH_STATUS[b.status].tone}>{BATCH_STATUS[b.status].label}</StatusBadge>
                  <Button size="sm" icon={<Download className="h-4 w-4" />} loading={downloading} disabledReason={b.error_rows + b.duplicate_rows === 0 && b.status !== "committed" ? "Batch không có dòng lỗi hoặc nghi trùng" : null} onClick={async () => {
                    setDownloading(true);
                    try {
                      await downloadErrorReport(b);
                    } catch (e) {
                      const err = e as ApiError;
                      toast.push({ tone: "danger", title: err.message || "Không tải được báo cáo lỗi", detail: err.code ? `Mã ${err.code}` : undefined });
                    } finally {
                      setDownloading(false);
                    }
                  }}>Tải báo cáo lỗi</Button>
                </>
              }
            >
              <div className="space-y-4">
                {b.status === "previewed" ? (
                  <Notice tone="warning">Chỉ ghi sau xác nhận. Dòng nghi trùng cần chọn giữ riêng (vẫn tạo lead mới) hoặc bỏ qua; hệ thống không tự hợp nhất. Ô bắt đầu bằng ký tự công thức được chặn để kiểm tra, không thực thi; báo cáo lỗi tải về đã vô hiệu hoá công thức.</Notice>
                ) : b.status === "committed" ? (
                  <Notice tone="success" title="Batch đã ghi">{`Đã tạo ${b.committed_rows} lead từ batch này${b.committed_at ? ` lúc ${timeOf(b.committed_at)} ${dmy(b.committed_at)}` : ""}${b.committed_by ? ` bởi ${b.committed_by.display_name}` : ""}. Chạy lại ghi không tạo thêm bản sao.`}</Notice>
                ) : b.status === "rejected" ? (
                  <Notice tone="danger" title="Tệp bị chặn">{b.reject_reason ?? "Tệp không an toàn hoặc vượt giới hạn"}. Không có dòng nào được ghi; các batch khác không bị ảnh hưởng.</Notice>
                ) : (
                  <Notice tone="neutral">Batch đã huỷ, không ghi dữ liệu.</Notice>
                )}
                {result ? (
                  <Notice tone={result.already_committed ? "info" : "success"} title={result.already_committed ? "Batch đã được ghi trước đó" : "Đã ghi dữ liệu"}>
                    {result.already_committed ? `Không tạo thêm lead (giữ ${result.committed_rows} lead đã ghi).` : `Tạo ${result.leads_created} lead mới, đã chạy chia lead theo quy tắc.`}
                  </Notice>
                ) : null}
                <Tabs tabs={STATUS_TABS.map((t) => ({ key: t.key, label: t.label }))} value={status as (typeof STATUS_TABS)[number]["key"]} onChange={(v) => onStatus(v)} />
                <DataTable
                  caption="Các dòng của tệp nhập"
                  columns={cols}
                  rows={d.rows}
                  rowKey={(r) => String(r.row_no)}
                  empty={<EmptyState title="Không có dòng ở trạng thái này" />}
                  mobileCard={(r) => (
                    <div className="space-y-2 text-[15px]">
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-semibold text-navy">{String(r.row_no).padStart(2, "0")} · {rowName(r)}</span>
                        <ResultPill r={r} />
                      </div>
                      <p className={rowContact(r).missing ? "text-danger" : "text-muted"}>{rowContact(r).text}</p>
                      <RowAction r={r} open={open} pending={decide.pending} onDecide={async (dec) => { const ok = await decide.run(b, r.row_no, dec); if (ok) { st.reload(); onChanged(); } }} />
                    </div>
                  )}
                  footer={{ total: st.page?.total ?? d.rows.length, nextCursor: st.page?.next_cursor ?? null, hasPrev: cursors.length > 0, onNext: st.page?.next_cursor ? () => setCursors((c) => [...c, st.page!.next_cursor!]) : undefined, onPrev: cursors.length ? () => setCursors((c) => c.slice(0, -1)) : undefined }}
                />
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                  <p className="text-sm text-muted">Batch <span className="font-mono">{b.id}</span> · {b.status === "previewed" ? "Chưa ghi dữ liệu" : BATCH_STATUS[b.status].label}{open ? ` · ${toCommit} dòng đang được duyệt để ghi` : ""}</p>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="ghost" icon={<XCircle className="h-4 w-4" />} disabledReason={open ? null : "Chỉ huỷ batch chưa ghi"} onClick={() => setConfirm("cancel")}>Huỷ batch</Button>
                    <Button variant="primary" icon={<Upload className="h-4 w-4" />} loading={commit.pending} disabledReason={!open ? "Batch không ở trạng thái chờ ghi" : toCommit === 0 ? "Chưa có dòng nào được duyệt để ghi" : null} onClick={() => setConfirm("commit")}>
                      {`Ghi ${toCommit} dòng đã duyệt`}
                    </Button>
                  </div>
                </div>
              </div>
            </Card>
            <ConfirmDialog
              open={confirm === "commit"}
              onClose={() => setConfirm(null)}
              title="Ghi dữ liệu đã duyệt"
              confirmLabel={`Ghi ${toCommit} dòng`}
              loading={commit.pending}
              description={`Tạo ${toCommit} lead từ ${b.file_name}. Dòng lỗi và dòng bỏ qua không được ghi. Lead mới được chia theo quy tắc chia hiện hành. Chạy lại không tạo bản sao.`}
              onConfirm={async () => {
                const r = await commit.run(b);
                setConfirm(null);
                if (r) {
                  setResult(r.data);
                  toast.push({ tone: "success", title: r.data.already_committed ? "Batch đã được ghi trước đó" : `Đã tạo ${r.data.leads_created} lead` });
                  st.reload();
                  onChanged();
                }
              }}
            />
            <ConfirmDialog
              open={confirm === "cancel"}
              onClose={() => setConfirm(null)}
              title="Huỷ batch nhập"
              tone="danger"
              confirmLabel="Huỷ batch"
              loading={cancel.pending}
              description="Batch chuyển sang Đã huỷ và không ghi dữ liệu. Có thể tải tệp mới để kiểm tra lại."
              onConfirm={async () => {
                const r = await cancel.run(b);
                setConfirm(null);
                if (r) {
                  toast.push({ tone: "info", title: "Đã huỷ batch" });
                  st.reload();
                  onChanged();
                }
              }}
            />
          </div>
        );
      }}
    </ApiState>
  );
}

function ResultPill({ r }: { r: ImportRow }) {
  const s = ROW_STATUS[r.status];
  const label = r.status === "error" && r.errors.some((e) => e.field === "contact") ? "Thiếu dữ liệu" : s.label;
  return <StatusPill status={r.status} label={label} tone={s.tone === "danger" ? "danger" : s.tone === "warning" ? "warning" : s.tone === "success" ? "success" : "neutral"} />;
}

function RowAction({ r, open, pending, onDecide }: { r: ImportRow; open: boolean; pending: boolean; onDecide: (d: "include" | "skip") => void }) {
  if (r.status === "committed") return r.lead_id ? <Link href={`/leads/${r.lead_id}`} className="text-sm font-semibold text-primary hover:underline">{r.lead_code ? `Đã tạo ${r.lead_code}` : "Mở lead đã tạo"}</Link> : <span className="text-sm text-muted">Đã tạo lead (ngoài phạm vi của bạn)</span>;
  if (r.status === "skipped") return <span className="text-sm text-muted">Không ghi theo quyết định duyệt</span>;
  if (r.status === "error") {
    return (
      <ul className="space-y-0.5 text-sm text-danger">
        {r.errors.map((e, i) => <li key={`${e.field}-${i}`}>{e.message}</li>)}
      </ul>
    );
  }
  const select = (
    <label className="block text-sm">
      <span className="sr-only">Quyết định cho dòng {r.row_no}</span>
      <Select value={r.decision} disabled={!open || pending} onChange={(e) => onDecide(e.target.value as "include" | "skip")} className="h-9 max-w-[220px]">
        <option value="include">{r.status === "duplicate" ? "Vẫn tạo lead mới" : "Tạo lead mới"}</option>
        <option value="skip">Bỏ qua</option>
      </Select>
    </label>
  );
  if (r.status === "valid") return select;
  const d = r.duplicate;
  return (
    <div className="space-y-1.5">
      {d ? (
        <p className="text-sm text-text">
          {d.label}
          {d.shared_contact ? <span className="mt-0.5 block text-xs text-warning">Điện thoại có thể dùng chung (gia đình, tổng đài): không đủ để hợp nhất</span> : null}
        </p>
      ) : null}
      {d?.visible.length ? (
        <span className="flex flex-wrap gap-1.5">
          {d.visible.map((v) => <Link key={v.id} href={v.href} className="rounded border border-border bg-subtle px-1.5 py-0.5 font-mono text-xs font-semibold text-navy hover:text-primary">{v.code}</Link>)}
        </span>
      ) : null}
      {select}
    </div>
  );
}

/** Danh sách batch gần đây (của tôi; giám đốc thấy cả doanh nghiệp). */
export function ImportHistory({ batches, current, onPick }: { batches: ImportBatch[]; current: string; onPick: (id: string) => void }) {
  if (!batches.length) return <EmptyState title="Chưa có lần nhập nào" description="Chọn tệp CSV rồi bấm Kiểm tra dữ liệu để xem trước." />;
  return (
    <ul className="divide-y divide-border">
      {batches.map((b) => (
        <li key={b.id}>
          <button type="button" onClick={() => onPick(b.id)} aria-current={b.id === current ? "true" : undefined} className={`flex min-h-11 w-full flex-wrap items-center justify-between gap-2 px-1 py-2.5 text-left hover:bg-subtle ${b.id === current ? "bg-primary-soft/50" : ""}`}>
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold text-navy">{b.file_name}</span>
              <span className="block text-xs text-muted">{[b.created_by?.display_name, b.created_at ? `${timeOf(b.created_at)} ${dmy(b.created_at)}` : null, `${b.total_rows} dòng`, b.status === "committed" ? `${b.committed_rows} đã ghi` : null].filter(Boolean).join(" · ")}</span>
            </span>
            <StatusBadge tone={BATCH_STATUS[b.status].tone}>{BATCH_STATUS[b.status].label}</StatusBadge>
          </button>
        </li>
      ))}
    </ul>
  );
}
