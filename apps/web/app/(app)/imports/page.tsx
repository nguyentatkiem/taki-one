"use client";
/**
 * M06 Theo dõi xử lý tài liệu: từng đợt nạp với các bước Tiếp nhận → Quét tệp → Trích xuất → OCR → Lập chỉ mục, mỗi bước có mã tác vụ;
 * thử lại chống trùng (khoá theo phiên bản đợt nạp); lỗi OCR không đánh dấu tài liệu sẵn sàng. Kèm nguồn kết nối Drive (mô phỏng).
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, RefreshCw, RotateCcw, Upload, XCircle } from "lucide-react";
import { Button, Card, ConfirmDialog, DataTable, Drawer, EmptyState, KeyValue, Notice, Select, StatusBadge, useToast, type Column } from "@taki/design-system";
import { CONTENT_STATE, PROCESSING_STATE } from "@taki/contracts";
import { ApiState, PageHeader } from "@/components/page";
import { ClassificationBadge, NotConnected, NoteBox, PersonLabel, SearchBox, TimeText } from "@/components/common";
import { FilterChip, ImportStateChip, shortHash, StepList, StepTrack, useCursorPager, type ImportItem, KhoTabs } from "@/components/g1-shared";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { fileSize } from "@/lib/format";
import { useRealtime } from "@/lib/realtime";

interface ImportsData { items: ImportItem[]; summary: Record<string, number>; attention_total: number; first_attention: { id: string; code: string; state: string } | null; can_create: boolean }
interface ImportDetail extends ImportItem { artifacts: { kind: string; label: string; quarantined: boolean }[]; hops: { index: number; url_ref: string; host: string | null; check: string; message: string }[]; doc_type_label: string | null }
interface SourceRow { id: string; integration_kind: string; remote_file_id: string; remote_revision: string; remote_title: string | null; access_state: string; document: { id: string; code: string; title: string; serving_blocked: boolean } | null; last_synced_revision: string | null; last_synced_at: string | null; candidate_version: { id: string; label: string; content_state: string } | null; last_error: string | null; pending_change: boolean; integration: { status: string; status_label: string; sandbox: boolean; last_success_at: string | null } | null }
interface SourcesData { items: SourceRow[]; connectors_enabled: boolean; can_sync: boolean; can_simulate: boolean }

const STATE_OPTIONS = ["queued", "review", "blocked", "quarantined", "failed", "ready", "cancelled"];
const SOURCE_OPTIONS = [{ value: "upload", label: "Tệp tải lên" }, { value: "url", label: "URL được phép" }, { value: "connector", label: "Nguồn kết nối" }];
const STATE_LABEL: Record<string, string> = { queued: "Đã tiếp nhận", review: "Cần kiểm tra", blocked: "Đang chặn", quarantined: "Cách ly", failed: "Lỗi", ready: "Đã tạo bản nháp", cancelled: "Đã huỷ" };

function progressText(r: ImportItem): string {
  if (r.state === "quarantined") return "Quét tệp: cách ly";
  if (r.state === "failed") return r.steps.find((s) => s.state === "failed")?.label ? `${r.steps.find((s) => s.state === "failed")!.label}: lỗi` : "Lỗi xử lý";
  if (r.duplicates.some((d) => d.status === "open" && d.match_kind === "same_hash") && !r.document) return "Trùng nội dung, chờ quyết định";
  if (r.gaps_open) return "OCR cần kiểm tra";
  if (r.state === "review") return "Trích xuất cần kiểm tra";
  if (r.state === "queued") return "Đã tiếp nhận, chờ xử lý";
  if (r.state === "cancelled") return "Đã huỷ";
  return r.version ? "Trích xuất hoàn tất" : "Đã xử lý";
}

function ImportDrawer({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const state = useApi<ImportDetail>(id ? `/imports/${id}` : null);
  useRealtime(["import.updated"], (e) => { if (e.data?.id === id) state.reload(); });
  const [cancelOpen, setCancelOpen] = React.useState(false);
  const cancel = useAction(async (key: string, reason: string) => api.post(`/imports/${id}/cancel`, { reason, expected_version: state.data!.row_version }, key));
  const retry = useAction(async (key: string) => api.post(`/imports/${id}/retry`, { expected_version: state.data!.row_version }, key));
  return (
    <Drawer open={Boolean(id)} onClose={onClose} title={state.data ? `${state.data.code} · ${state.data.name}` : "Đợt nạp"} width={580} footer={state.data ? (
      <div className="flex flex-wrap justify-end gap-2">
        <Button icon={<RotateCcw className="h-4 w-4" />} loading={retry.pending} disabledReason={state.data.actions.retry.allowed ? null : state.data.actions.retry.reason} onClick={async () => { const r = await retry.run(); if (r) { toast.push({ tone: "success", title: "Đã xếp lại xử lý", detail: "Bấm lặp không tạo job thứ hai" }); state.reload(); onChanged(); } }}>Thử lại</Button>
        <Button variant="danger" icon={<XCircle className="h-4 w-4" />} disabledReason={state.data.actions.cancel.allowed ? null : state.data.actions.cancel.reason} onClick={() => setCancelOpen(true)}>Huỷ đợt nạp</Button>
      </div>
    ) : undefined}>
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2"><ImportStateChip state={d.state} /><ClassificationBadge value={d.classification} /><StatusBadge tone="neutral">{d.source_label}</StatusBadge></div>
            {d.reason ? <Notice tone={["quarantined", "failed", "blocked"].includes(d.state) ? "danger" : "warning"}>{d.reason}</Notice> : null}
            {d.gaps_open ? <Notice tone="warning" title={`${d.gaps_open} chỗ thiếu khi trích xuất`}>Không tự điền. <Link href={`/imports/${d.id}/ocr`} className="font-semibold text-primary hover:underline">Mở kiểm tra OCR</Link></Notice> : null}
            {d.duplicates.some((x) => x.status === "open") ? <Notice tone="info" title="Có gợi ý trùng">Quyền của từng nguồn giữ riêng. <Link href="/duplicates" className="font-semibold text-primary hover:underline">Mở đối chiếu trùng</Link></Notice> : null}
            <KeyValue items={[
              { label: "Tệp / nguồn", value: d.file_name ?? d.source_ref ?? "Không có" },
              { label: "Kích thước", value: d.size_bytes !== null ? fileSize(d.size_bytes) : "Chưa có" },
              { label: "Kiểu khai báo / thực tế", value: `${d.mime_declared ?? "Không khai"} / ${d.mime_detected ?? "Chưa xác định"}` },
              { label: "SHA-256", value: shortHash(d.sha256) },
              { label: "Chủ sở hữu", value: d.owner?.display_name ?? "Chưa có" },
              { label: "Người kiểm tra", value: d.checker?.display_name ?? "Chưa giao" },
              { label: "Đích", value: d.space ? `Vùng nháp · ${d.space.name}` : "Chưa có" },
              { label: "Tài liệu", value: d.document?.id ? <Link href={`/documents/${d.document.id}`} className="text-primary hover:underline">{d.document.code} · {d.document.title}</Link> : d.document?.hidden_reason ?? "Chưa tạo" },
              { label: "Bản", value: d.version ? `${d.version.label} · ${CONTENT_STATE[d.version.content_state]?.label ?? d.version.content_state} · xử lý ${PROCESSING_STATE[d.version.processing_state]?.label ?? d.version.processing_state}` : "Chưa có" },
              { label: "Tiếp nhận", value: <TimeText iso={d.created_at} /> }
            ]} />
            <section><h3 className="mb-2 font-bold text-navy">Các bước xử lý</h3><StepList steps={d.steps} /></section>
            {d.hops.length ? (
              <section>
                <h3 className="mb-2 font-bold text-navy">Kiểm tra URL từng bước</h3>
                <ol className="space-y-1 text-sm">{d.hops.map((h) => <li key={h.index} className="rounded border border-border px-3 py-2"><span className="font-semibold">Bước {h.index}</span> · {h.url_ref} · <span className={h.check === "ok" ? "text-success" : "text-danger"}>{h.check === "ok" ? "Đạt" : "Chặn"}</span>: {h.message}</li>)}</ol>
              </section>
            ) : null}
            <section>
              <h3 className="mb-2 font-bold text-navy">Bản lưu</h3>
              <ul className="space-y-1 text-sm">{d.artifacts.map((a) => <li key={a.kind}>• {a.label}</li>)}{!d.artifacts.length ? <li className="text-muted">Không lưu nội dung (bị chặn trước truy cập)</li> : null}</ul>
            </section>
          </div>
        )}
      </ApiState>
      <ConfirmDialog open={cancelOpen} onClose={() => setCancelOpen(false)} title={`Huỷ ${state.data?.code ?? ""}`} confirmLabel="Huỷ đợt nạp" tone="danger" requireReason loading={cancel.pending}
        description="Dừng các bước chưa chạy. Bản gốc, bản trích xuất hoặc bản nháp đã tạo được giữ lại và liệt kê để người phụ trách xử lý."
        onConfirm={async (reason) => { const r = await cancel.run(reason); if (r) { setCancelOpen(false); toast.push({ tone: "success", title: "Đã huỷ đợt nạp" }); state.reload(); onChanged(); } }} />
    </Drawer>
  );
}

function SourcesCard() {
  const toast = useToast();
  const state = useApi<SourcesData>("/connectors/sources");
  const [change, setChange] = React.useState("content");
  const sync = useAction(async (key: string, remote: string) => api.post<{ results: { remote_file_id: string; outcome: string }[] }>("/connectors/drive/sync", { remote_file_id: remote }, key));
  const sim = useAction(async (key: string, remote: string) => api.post("/connectors/drive/simulate-change", { remote_file_id: remote, change }, key));
  const OUTCOME: Record<string, string> = { candidate_created: "Đã tạo bản ứng viên nháp", candidate_updated: "Đã cập nhật bản ứng viên", candidate_exists: "Bản ứng viên đã có, không tạo trùng", no_change: "Không có thay đổi", blocked: "Mất quyền nguồn: đã chặn phục vụ", already_blocked: "Đã chặn phục vụ trước đó", pending_open_version: "Đang có bản mở, chưa tạo ứng viên" };
  if (state.error?.status === 403) return null;
  return (
    <Card title="Nguồn đồng bộ" subtitle="Nguồn đổi tạo bản ứng viên, không ghi đè bản đã duyệt; mất quyền nguồn chặn phục vụ">
      <ApiState state={state} skeletonRows={2}>
        {(d) => (
          <div className="space-y-3">
            <NotConnected what="Google Drive / SharePoint" sandbox reason="Đang dùng nguồn mô phỏng trong ứng dụng; adapter thật cần đọc tài liệu chính thức của nhà cung cấp." lastSync={d.items[0]?.last_synced_at ?? null} />
            {!d.connectors_enabled ? <Notice tone="warning">Connector đang dừng theo runbook; đồng bộ tạm khoá.</Notice> : null}
            {d.items.map((s) => (
              <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border px-4 py-3">
                <div className="min-w-0 text-sm">
                  <p className="font-semibold text-navy">{s.document ? `${s.document.code} · ${s.document.title}` : "Tài liệu ngoài phạm vi xem"}</p>
                  <p className="text-muted">{s.remote_file_id} · nguồn {s.remote_revision} · đã đồng bộ {s.last_synced_revision ?? "chưa"}{s.candidate_version ? ` · ứng viên ${s.candidate_version.label} (${CONTENT_STATE[s.candidate_version.content_state]?.label ?? s.candidate_version.content_state})` : ""}</p>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    <StatusBadge tone={s.access_state === "ok" ? "success" : "danger"}>{s.access_state === "ok" ? "Còn quyền đọc nguồn" : s.access_state === "deleted" ? "Nguồn đã xoá" : "Mất quyền đọc nguồn"}</StatusBadge>
                    {s.pending_change ? <StatusBadge tone="warning">Có thay đổi chưa đồng bộ</StatusBadge> : null}
                    {s.document?.serving_blocked ? <StatusBadge tone="danger">Đang chặn phục vụ</StatusBadge> : null}
                  </div>
                  {s.last_error ? <p className="mt-1 text-xs text-warning">{s.last_error}</p> : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {d.can_simulate ? (
                    <>
                      <Select aria-label="Loại thay đổi mô phỏng" className="h-9 w-auto" value={change} onChange={(e) => setChange(e.target.value)}>
                        <option value="content">Nội dung mới</option>
                        <option value="access_lost">Mất quyền đọc</option>
                        <option value="deleted">Nguồn bị xoá</option>
                      </Select>
                      <Button size="sm" loading={sim.pending} onClick={async () => { const r = await sim.run(s.remote_file_id); if (r) { toast.push({ tone: "info", title: "Đã mô phỏng thay đổi phía nguồn", detail: "Bấm Đồng bộ để hệ thống xử lý" }); state.reload(); } }}>Mô phỏng thay đổi</Button>
                    </>
                  ) : null}
                  <Button size="sm" variant="primary" icon={<RefreshCw className="h-4 w-4" />} loading={sync.pending} disabledReason={!d.can_sync ? "Cần quyền nạp nguồn" : !d.connectors_enabled ? "Connector đang dừng theo runbook" : null} onClick={async () => { const r = await sync.run(s.remote_file_id); if (r) { const o = r.data.results[0]?.outcome ?? "no_change"; toast.push({ tone: o === "blocked" ? "warning" : "success", title: OUTCOME[o] ?? o }); state.reload(); } }}>Đồng bộ</Button>
                </div>
              </div>
            ))}
            {!d.items.length ? <p className="text-sm text-muted">Chưa có nguồn đồng bộ trong phạm vi của bạn.</p> : null}
          </div>
        )}
      </ApiState>
    </Card>
  );
}

export default function ImportsPage() {
  const router = useRouter();
  const [f, setF] = useUrlState({ state: "", source: "", owner: "", q: "", open: "" });
  const pager = useCursorPager(JSON.stringify({ ...f, open: "" }));
  const state = useApi<ImportsData>(`/imports${qs({ state: f.state, source: f.source, owner: f.owner, q: f.q, cursor: pager.cursor, limit: 20 })}`);
  useRealtime(["import.updated", "document.updated"], () => state.reload());
  const d = state.data;
  const owners = [...new Map((d?.items ?? []).filter((i) => i.owner).map((i) => [i.owner!.id, i.owner!.display_name])).entries()];
  const openAttention = () => {
    const a = d?.items.find((i) => i.needs_attention) ?? null;
    const target = a ?? (d?.first_attention ? { id: d.first_attention.id, gaps_open: 0, duplicates: [], state: d.first_attention.state } as unknown as ImportItem : null);
    if (!target) return;
    if (target.gaps_open || target.state === "blocked") router.push(`/imports/${target.id}/ocr`);
    else if (target.duplicates?.some((x) => x.status === "open")) router.push("/duplicates");
    else setF({ open: target.id });
  };
  const columns: Column<ImportItem>[] = [
    { key: "name", header: "Nội dung", cell: (r) => <div className="min-w-[220px]"><p className="font-bold text-navy">{r.document?.code ? `${r.document.code}${r.version && r.version.label !== "v1" ? `/${r.version.label}` : ""} · ` : `${r.code} · `}{r.name}</p><p className="text-xs text-muted">{r.code} · {r.source_label}{r.file_name ? ` · ${r.file_name}` : ""}</p></div> },
    { key: "steps", header: "Phiên bản / phạm vi", cell: (r) => <div className="min-w-[240px] space-y-1.5"><p className="text-sm text-navy">{progressText(r)}</p><StepTrack steps={r.steps} compact /></div> },
    { key: "state", header: "Trạng thái", cell: (r) => <div className="space-y-1"><ImportStateChip state={r.state} />{r.version ? <p className="text-xs text-muted">Bản {r.version.label}: {CONTENT_STATE[r.version.content_state]?.label ?? r.version.content_state}</p> : null}</div> },
    { key: "owner", header: "Chủ sở hữu", hideable: true, cell: (r) => (r.owner ? <PersonLabel member={r.owner} size={26} /> : null) },
    { key: "updated_at", header: "Cập nhật", hideable: true, cell: (r) => <TimeText iso={r.updated_at} /> }
  ];
  return (
    <>
      <PageHeader code="M06" title="Theo dõi xử lý tài liệu" subtitle="Tiếp nhận · Theo quyền được cấp" actions={
        <>
          {d?.can_create ? <Link href="/imports/new" className="inline-flex h-11 items-center gap-2 rounded-md border border-border-strong bg-surface px-4 text-sm font-semibold text-navy hover:bg-subtle md:h-10"><Upload className="h-4 w-4" aria-hidden />Nạp tài liệu</Link> : null}
          <Button variant="primary" size="lg" className="w-full md:w-auto" icon={<AlertTriangle className="h-4 w-4" />} disabledReason={!d ? "Đang tải" : d.attention_total ? null : "Không có lỗi cần xử lý trong phạm vi của bạn"} onClick={openAttention}>Mở lỗi cần xử lý{d?.attention_total ? ` (${d.attention_total})` : ""}</Button>
        </>
      } />
      <KhoTabs />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <FilterChip label="Nguồn" allLabel="Tất cả phạm vi" value={f.source} onChange={(v) => setF({ source: v })} options={SOURCE_OPTIONS} />
        <FilterChip label="Trạng thái" allLabel="Theo trạng thái" value={f.state} onChange={(v) => setF({ state: v })} options={STATE_OPTIONS.map((s) => ({ value: s, label: STATE_LABEL[s], count: d?.summary[s] ?? 0 }))} />
        <FilterChip label="Chủ sở hữu" allLabel="Chủ sở hữu" value={f.owner} onChange={(v) => setF({ owner: v })} options={owners.map(([id, name]) => ({ value: id, label: name }))} />
        <SearchBox className="w-full md:ml-auto md:w-72" value={f.q} onChange={(v) => setF({ q: v })} placeholder="Tìm mã, tên, tệp" label="Tìm đợt nạp" />
      </div>
      <div className="space-y-5">
        <Card title="Nội dung và tình trạng hiện tại" subtitle={d ? `${state.page?.total ?? d.items.length} đợt nạp trong phạm vi bạn được xem` : undefined}>
          <ApiState state={state}>
            {(data) => (
              <DataTable columns={columns} rows={data.items} rowKey={(r) => r.id} onRowClick={(r) => setF({ open: r.id })} caption="Đợt nạp tài liệu"
                empty={<EmptyState title="Chưa có đợt nạp trong phạm vi lọc" description="Đợt nạp hiện cho người nạp, chủ sở hữu, người kiểm tra và người có vai trò nạp/kiểm tra trong phạm vi." />}
                mobileCard={(r) => <div className="space-y-1.5"><p className="text-base font-bold text-navy">{r.code} · {r.name}</p><p className="text-sm">{progressText(r)}</p><ImportStateChip state={r.state} /></div>}
                footer={{ total: state.page?.total ?? null, nextCursor: state.page?.next_cursor ?? null, onNext: () => pager.next(state.page?.next_cursor), onPrev: pager.prev, hasPrev: pager.hasPrev }} />
            )}
          </ApiState>
          <div className="mt-5"><NoteBox>Mở từng bản để xem bước xử lý và vấn đề cần bổ sung. Tài liệu chưa duyệt chưa được dùng để trả lời AI; lỗi OCR không được đánh dấu sẵn sàng.</NoteBox></div>
        </Card>
        <SourcesCard />
      </div>
      <ImportDrawer id={f.open || null} onClose={() => setF({ open: null })} onChanged={() => state.reload()} />
    </>
  );
}
