"use client";
/**
 * M07 Kiểm tra OCR và nguồn: giữ bản gốc, số trang và toạ độ nguồn; phần không đọc được được đánh dấu, KHÔNG tự điền.
 * Nhập tay chỉ bởi người kiểm tra và phải kèm bằng chứng; "Xác nhận bản trích xuất" chỉ mở khi mọi chỗ thiếu đã xử lý.
 * Nội dung trích xuất hiển thị dạng văn bản thuần (dữ liệu không đáng tin, không thực thi).
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { CheckCheck, FileWarning, PencilLine } from "lucide-react";
import { Button, Card, ConfirmDialog, Field, Input, KeyValue, Modal, Notice, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { PROCESSING_STATE } from "@taki/contracts";
import { ApiState, PageHeader } from "@/components/page";
import { HashText, NoteBox, PersonLabel, TimeText, VersionConflict, type MemberLite } from "@/components/common";
import { ImportStateChip, StepTrack, type ImportItem, KhoTabs } from "@/components/g1-shared";
import { api, useAction, useApi } from "@/lib/api";
import { fileSize } from "@/lib/format";
import { useOnline, useRealtime } from "@/lib/realtime";

interface Gap { id: string; page: number | null; bbox: { x: number; y: number; w: number; h: number } | null; field_label: string; reason: string; status: "open" | "resolved_manual" | "accepted_missing"; resolved_value: string | null; resolved_by: MemberLite | null; resolved_at: string | null; evidence_ref: string | null }
interface Extraction {
  import: ImportItem;
  document: { id: string; code: string; title: string; classification: string } | null;
  version: { id: string; label: string; content_state: string; processing_state: string; revision: number; content_hash: string } | null;
  original: { kind: string; file_name: string | null; mime: string | null; size_bytes: number | null; sha256: string | null; stored: boolean; extraction_stored: boolean; received_at: string | null } | null;
  pages: number[];
  page_count: number | null;
  page_count_reason: string | null;
  sections: { section_path: string; title: string; page: number | null; text: string }[];
  gaps: Gap[];
  summary: string[];
  checker: MemberLite | null;
  permissions: { resolve: { allowed: boolean; reason: string | null }; confirm: { allowed: boolean; reason: string | null } };
}

const GAP_STATUS: Record<Gap["status"], { label: string; tone: "warning" | "success" | "neutral" }> = {
  open: { label: "Cần kiểm tra thủ công", tone: "warning" },
  resolved_manual: { label: "Đã nhập tay có bằng chứng", tone: "success" },
  accepted_missing: { label: "Giữ thiếu, cần bổ sung bản gốc", tone: "neutral" }
};

/** Khổ trang A4 theo điểm (595 x 842) để đặt vùng thiếu đúng toạ độ đã lưu. */
const PAGE_W = 595;
const PAGE_H = 842;

export default function OcrReviewPage() {
  const { id } = useParams<{ id: string }>();
  const toast = useToast();
  const online = useOnline();
  const state = useApi<Extraction>(`/imports/${id}/extraction`);
  useRealtime(["import.updated"], (e) => { if (e.data?.id === state.data?.import.id) state.reload(); });
  const [page, setPage] = React.useState<number | null>(null);
  const [gapId, setGapId] = React.useState<string | null>(null);
  const [manualOpen, setManualOpen] = React.useState(false);
  const [missingOpen, setMissingOpen] = React.useState(false);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [value, setValue] = React.useState("");
  const [evidence, setEvidence] = React.useState("");
  const [note, setNote] = React.useState("");
  const d = state.data;
  React.useEffect(() => {
    if (!d) return;
    const firstOpen = d.gaps.find((g) => g.status === "open") ?? d.gaps[0] ?? null;
    setGapId((cur) => cur && d.gaps.some((g) => g.id === cur) ? cur : firstOpen?.id ?? null);
    setPage((cur) => cur ?? firstOpen?.page ?? d.pages[0] ?? null);
  }, [d]);
  const gap = d?.gaps.find((g) => g.id === gapId) ?? null;
  const resolve = useAction(async (key: string, body: Record<string, unknown>) => api.post(`/imports/${id}/gaps/${gapId}/resolve`, { ...body, expected_version: d!.import.row_version }, key));
  const confirm = useAction(async (key: string, n: string) => api.post(`/imports/${id}/confirm`, { expected_version: d!.import.row_version, ...(n ? { note: n } : {}) }, key));
  const conflict = resolve.error?.code === "VERSION_CONFLICT" || confirm.error?.code === "VERSION_CONFLICT";

  const sectionsOnPage = (d?.sections ?? []).filter((s) => page === null || s.page === page || s.page === null);
  const gapsOnPage = (d?.gaps ?? []).filter((g) => page === null || g.page === page);
  const manualBlocked = !value.trim() ? "Nhập giá trị đọc từ bản gốc" : evidence.trim().length < 5 ? "Ghi bằng chứng đối chiếu (tối thiểu 5 ký tự)" : !online ? "Đang ngoại tuyến" : null;

  return (
    <>
      <PageHeader code="M07" title="Kiểm tra OCR và nguồn" subtitle="Trang gốc · Theo quyền được cấp" breadcrumb={[{ href: "/imports", label: "Theo dõi xử lý" }, { href: `/imports/${id}/ocr`, label: d?.import.code ?? "Kiểm tra OCR" }]} actions={
        <Button variant="primary" size="lg" className="w-full md:w-auto" icon={<CheckCheck className="h-4 w-4" />} disabledReason={!d ? "Đang tải" : !online ? "Đang ngoại tuyến: không xác nhận khi mất mạng" : d.permissions.confirm.allowed ? null : d.permissions.confirm.reason} onClick={() => setConfirmOpen(true)}>Xác nhận bản trích xuất</Button>
      } />
      <KhoTabs />
      {conflict ? <div className="mb-4"><VersionConflict onReload={() => { resolve.setError(null); confirm.setError(null); state.reload(); }} message="Đợt nạp vừa được người khác cập nhật. Tải lại để xem phần thiếu mới nhất trước khi quyết định." /></div> : null}
      <ApiState state={state}>
        {(x) => (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <ImportStateChip state={x.import.state} />
              {x.version ? <StatusBadge tone="neutral">Bản {x.version.label} · xử lý {PROCESSING_STATE[x.version.processing_state]?.label ?? x.version.processing_state}</StatusBadge> : null}
              {x.version ? <HashText hash={x.version.content_hash} /> : null}
              <StepTrack steps={x.import.steps} compact />
            </div>
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <Card title={`Trang gốc · ${x.document?.code ?? x.import.code}${page ? ` · trang ${page}` : ""}`} actions={x.pages.length > 1 ? (
                <div className="flex flex-wrap gap-1" role="group" aria-label="Chọn trang">
                  {x.pages.map((p) => <Button key={p} size="sm" variant={p === page ? "primary" : "secondary"} onClick={() => setPage(p)} aria-pressed={p === page}>Trang {p}</Button>)}
                </div>
              ) : undefined}>
                <div className="relative mx-auto w-full max-w-[520px] overflow-hidden rounded-md border border-border bg-surface" style={{ aspectRatio: `${PAGE_W} / ${PAGE_H}` }} aria-label="Mô phỏng trang gốc với vùng không đọc được">
                  <div className="absolute inset-0 overflow-hidden p-6">
                    <p className="text-lg font-extrabold uppercase text-navy">{x.document?.title ?? x.import.name}</p>
                    <p className="mt-1 text-xs text-muted">Bản trích xuất mô phỏng theo trang · vùng cần kiểm tra được giữ đúng toạ độ</p>
                    <div className="mt-4 space-y-3 text-[13px] leading-relaxed text-text">
                      {sectionsOnPage.map((s) => (
                        <div key={`${s.section_path}-${s.page}`}>
                          <p className="font-semibold text-navy">{s.title}</p>
                          <p className="whitespace-pre-wrap">{s.text}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                  {gapsOnPage.filter((g) => g.bbox).map((g) => (
                    <button key={g.id} type="button" onClick={() => setGapId(g.id)} aria-label={`Vùng thiếu: ${g.field_label}`}
                      className={`absolute rounded border-2 text-left text-[11px] font-semibold ${g.status === "open" ? "border-warning bg-warning-soft/90 text-warning" : "border-success bg-success-soft/90 text-success"} ${g.id === gapId ? "ring-2 ring-primary" : ""}`}
                      style={{ left: `${(g.bbox!.x / PAGE_W) * 100}%`, top: `${(g.bbox!.y / PAGE_H) * 100}%`, width: `${Math.max(18, (g.bbox!.w / PAGE_W) * 100)}%`, minHeight: `${(g.bbox!.h / PAGE_H) * 100}%` }}>
                      <span className="block px-1">{g.status === "open" ? "Ô bảng chưa đọc được" : "Đã xử lý"}</span>
                    </button>
                  ))}
                </div>
                <div className="mt-4 space-y-1 text-sm">
                  {gapsOnPage.map((g) => (
                    <div key={g.id} className="rounded-lg border border-warning/40 bg-warning-soft px-3 py-2">
                      <p className="font-bold text-warning">{g.field_label}</p>
                      <p className="text-xs text-muted">Cần đối chiếu bản gốc{g.bbox ? ` · toạ độ x ${g.bbox.x}, y ${g.bbox.y}, rộng ${g.bbox.w}, cao ${g.bbox.h}` : " · chưa có toạ độ"}</p>
                    </div>
                  ))}
                </div>
                {x.original ? (
                  <p className="mt-3 text-xs text-muted">Bản gốc {x.original.stored ? "được lưu riêng trong kho" : "được ghi nhận khi tiếp nhận"} ({x.original.file_name ?? "không tên"}{x.original.size_bytes ? `, ${fileSize(x.original.size_bytes)}` : ""}); bản demo không hiển thị ảnh scan. Văn bản OCR không ghi đè bản gốc.</p>
                ) : null}
              </Card>

              <Card title="Bản trích xuất chờ xác nhận">
                {gap ? (
                  <>
                    <KeyValue items={[
                      { label: "Trang", value: gap.page ? `${gap.page} / ${x.page_count ?? "chưa rõ tổng số trang"}` : "Chưa xác định trang" },
                      { label: "Vấn đề", value: `${gap.field_label} chưa đọc được` },
                      { label: "Bản gốc", value: `${x.document?.code ?? x.import.code} · ${x.original?.file_name ?? "bản scan"}` },
                      { label: "Kết quả", value: <StatusBadge tone={GAP_STATUS[gap.status].tone}>{GAP_STATUS[gap.status].label}</StatusBadge> },
                      ...(gap.status === "resolved_manual" ? [{ label: "Giá trị nhập tay", value: gap.resolved_value ?? "" }, { label: "Bằng chứng", value: gap.evidence_ref ?? "" }] : []),
                      ...(gap.resolved_by ? [{ label: "Người xử lý", value: <span>{gap.resolved_by.display_name} · <TimeText iso={gap.resolved_at} /></span> }] : [])
                    ]} />
                    <div className="mt-4">
                      <NoteBox tone="warning">Chưa có dữ liệu đáng tin cho ô này. Không tự điền thời hạn hoặc con số còn thiếu; chỉ người kiểm tra nhập tay khi có bằng chứng từ bản gốc.</NoteBox>
                    </div>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <Button icon={<FileWarning className="h-4 w-4" />} disabledReason={gap.status !== "open" ? "Chỗ thiếu này đã xử lý" : x.permissions.resolve.allowed ? null : x.permissions.resolve.reason} onClick={() => { setNote(""); setMissingOpen(true); }}>Đánh dấu cần bổ sung</Button>
                      <Button variant="primary" icon={<PencilLine className="h-4 w-4" />} disabledReason={gap.status !== "open" ? "Chỗ thiếu này đã xử lý" : x.permissions.resolve.allowed ? null : x.permissions.resolve.reason} onClick={() => { setValue(""); setEvidence(""); setNote(""); setManualOpen(true); }}>Nhập tay có bằng chứng</Button>
                    </div>
                  </>
                ) : (
                  <Notice tone="success" title="Không có chỗ thiếu">Bản trích xuất không có vùng OCR thiếu.</Notice>
                )}
                <div className="mt-5 border-t border-border pt-4">
                  <p className="mb-2 text-sm font-semibold text-navy">Người kiểm tra</p>
                  {x.checker ? <PersonLabel member={x.checker} /> : <span className="text-sm text-warning">Chưa giao người kiểm tra</span>}
                </div>
                {x.gaps.length > 1 ? (
                  <div className="mt-4">
                    <p className="mb-2 text-sm font-semibold text-navy">Tất cả chỗ thiếu ({x.gaps.length})</p>
                    <ul className="space-y-1">
                      {x.gaps.map((g) => (
                        <li key={g.id}><button type="button" onClick={() => { setGapId(g.id); if (g.page) setPage(g.page); }} className={`flex w-full items-center justify-between gap-2 rounded-md border px-3 py-2 text-left text-sm ${g.id === gapId ? "border-primary bg-primary-soft" : "border-border"}`}><span>{g.field_label}{g.page ? ` · trang ${g.page}` : ""}</span><StatusBadge tone={GAP_STATUS[g.status].tone}>{GAP_STATUS[g.status].label}</StatusBadge></button></li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </Card>
            </div>
            <Card title="Tóm tắt trích xuất" subtitle="Tóm tắt tất định: liệt kê phần thiếu, không suy đoán giá trị">
              <ul className="list-disc space-y-1 pl-5 text-sm text-text">{x.summary.map((s, i) => <li key={i}>{s}</li>)}</ul>
              {x.document ? <p className="mt-3 text-sm"><Link href={`/documents/${x.document.id}`} className="font-semibold text-primary hover:underline">Mở tài liệu {x.document.code}</Link> (bản nháp, chưa phát hành)</p> : null}
            </Card>
          </div>
        )}
      </ApiState>

      <Modal open={manualOpen} onClose={() => setManualOpen(false)} title={`Nhập tay: ${gap?.field_label ?? ""}`} size="md" footer={
        <div className="flex justify-end gap-2">
          <Button onClick={() => setManualOpen(false)}>Huỷ</Button>
          <Button variant="primary" loading={resolve.pending} disabledReason={manualBlocked} onClick={async () => { const r = await resolve.run({ action: "manual_value", value: value.trim(), evidence_ref: evidence.trim(), ...(note.trim() ? { note: note.trim() } : {}) }); if (r) { setManualOpen(false); toast.push({ tone: "success", title: "Đã ghi giá trị nhập tay kèm bằng chứng" }); state.reload(); } }}>Lưu giá trị có bằng chứng</Button>
        </div>
      }>
        <div className="space-y-4">
          <Notice tone="warning">Chỉ nhập giá trị đọc trực tiếp từ bản gốc. Không ước lượng, không lấy từ tài liệu khác.</Notice>
          <Field label="Giá trị đọc từ bản gốc" htmlFor="gap-value" required error={resolve.error?.fieldErrors?.value}>
            <Input id="gap-value" value={value} onChange={(e) => setValue(e.target.value)} />
          </Field>
          <Field label="Bằng chứng đối chiếu" htmlFor="gap-evidence" required error={resolve.error?.fieldErrors?.evidence_ref} hint="Vị trí bản giấy, biên bản đối chiếu hoặc mã tệp đính kèm">
            <Input id="gap-evidence" value={evidence} onChange={(e) => setEvidence(e.target.value)} />
          </Field>
          <Field label="Ghi chú" htmlFor="gap-note">
            <Textarea id="gap-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </div>
      </Modal>

      <ConfirmDialog open={missingOpen} onClose={() => setMissingOpen(false)} title={`Giữ thiếu: ${gap?.field_label ?? ""}`} confirmLabel="Đánh dấu cần bổ sung" tone="warning" requireReason loading={resolve.pending}
        description="Ô này sẽ giữ đánh dấu [Không đọc được] trong bản nháp; người đọc thấy rõ phần thiếu. Không điền giá trị."
        onConfirm={async (reason) => { const r = await resolve.run({ action: "accept_missing", note: reason }); if (r) { setMissingOpen(false); toast.push({ tone: "info", title: "Đã đánh dấu cần bổ sung" }); state.reload(); } }} />

      <ConfirmDialog open={confirmOpen} onClose={() => setConfirmOpen(false)} title="Xác nhận bản trích xuất" confirmLabel="Xác nhận" loading={confirm.pending}
        description={d ? (
          <div className="space-y-2">
            <p>Áp kết quả kiểm tra vào bản nháp {d.document?.code} {d.version?.label}. Bản nháp vẫn cần gửi duyệt; không phát hành, không lập chỉ mục.</p>
            <ul className="list-disc pl-5 text-sm">
              <li>Nhập tay có bằng chứng: {d.gaps.filter((g) => g.status === "resolved_manual").length}</li>
              <li>Giữ thiếu: {d.gaps.filter((g) => g.status === "accepted_missing").length}</li>
            </ul>
            {d.version ? <HashText hash={d.version.content_hash} label="Hash hiện tại" /> : null}
          </div>
        ) : null}
        onConfirm={async () => { const r = await confirm.run(""); if (r) { setConfirmOpen(false); toast.push({ tone: "success", title: "Đã xác nhận bản trích xuất", detail: "Bản nháp chưa phát hành" }); state.reload(); } }} />
    </>
  );
}
