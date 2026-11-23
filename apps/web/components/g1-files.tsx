"use client";
/**
 * G1 Chat: M07 Tệp trong hội thoại. Lưới thẻ tệp (ảnh xem trước qua URL ngắn hạn, icon theo loại), lọc loại/người gửi/sắp xếp/tìm,
 * Tải lên (tải từng phần; xong thì gửi tin kèm tệp), hàng đợi tải lên (tiến độ, tạm dừng, đang kiểm tra, sẵn sàng, bị chặn có lý do).
 * Tệp bị chặn không có nút tải; tệp chưa kiểm tra xong người khác chưa tải được.
 */
import * as React from "react";
import Link from "next/link";
import { Download, Eye, MessageSquare, Play, ShieldAlert, Upload } from "lucide-react";
import { Button, EmptyState, ErrorState, LoadingBlock, Notice, Select, cn, useToast } from "@taki/design-system";
import { api, ApiError, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dmy, duration, fileSize } from "@/lib/format";
import { useChrome } from "./shell";
import { DropZone, FILE_STATUS, FileTypeIcon, UploadQueue, openFile, useUploader, type FileViewDto, type MemberLite } from "./common";
import { ConvFrame } from "./g1-conversation";
import { queueMessage, useQueryParams, useSignedPreview, type ConvDetail } from "./g1-shared";

interface ConvFile extends FileViewDto { type: string; message_id: string | null; seq: number | null; sent_at: string; unsent: boolean }
interface FilesDto { items: ConvFile[]; total: number; all_count: number; senders: MemberLite[]; type_counts: Record<string, number> }

const TYPES: { key: string; label: string }[] = [
  { key: "all", label: "Tất cả loại" }, { key: "image", label: "Ảnh" }, { key: "video", label: "Video" }, { key: "pdf", label: "PDF" }, { key: "doc", label: "Văn bản, trình chiếu" },
  { key: "sheet", label: "Bảng tính" }, { key: "audio", label: "Âm thanh" }, { key: "archive", label: "Tệp nén" }, { key: "other", label: "Khác" }
];

export function FilesScreen({ id }: { id: string }) {
  useChrome({ fullBleed: true, mobileTopBar: false });
  return <ConvFrame id={id} active="files">{(conv) => <FilesBody conv={conv} />}</ConvFrame>;
}

function FilesBody({ conv }: { conv: ConvDetail }) {
  const toast = useToast();
  const params = useQueryParams();
  const focusFile = params.get("file");
  const [type, setType] = React.useState("all");
  const [sender, setSender] = React.useState("");
  const [sort, setSort] = React.useState("newest");
  const [q, setQ] = React.useState("");
  const [dq, setDq] = React.useState("");
  const [quality, setQuality] = React.useState<"optimized" | "original">("optimized");
  React.useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const path = `/conversations/${conv.id}/files?type=${type}&sort=${sort}${sender ? `&sender=${sender}` : ""}${dq ? `&q=${encodeURIComponent(dq)}` : ""}`;
  const st = useApi<FilesDto>(path);
  const input = React.useRef<HTMLInputElement>(null);
  const uploader = useUploader({
    context_type: "conversation",
    context_id: conv.id,
    conversation_id: conv.id,
    image_quality: quality,
    onDone: (fileId, item) => {
      // Tải xong thì gửi tin kèm tệp vào hội thoại (người khác chỉ tải được khi kiểm tra an toàn xong)
      queueMessage({ conversation_id: conv.id, body: "", reply_to_id: null, reply_preview: null, thread_root_id: null, file_ids: [fileId], file_names: [item.name], kind: "text" });
      setTimeout(() => st.reload(), 600);
    }
  });
  useRealtime(["file.updated", "message.created", "message.updated", "resync"], (e) => {
    if (e.type === "file.updated") uploader.markStatus(e.data.file_id, e.data.status);
    if (e.type === "resync" || e.data.conversation_id === conv.id) st.reload();
  });
  React.useEffect(() => {
    if (!focusFile || !st.data) return;
    document.getElementById(`file-${focusFile}`)?.scrollIntoView({ block: "center" });
  }, [focusFile, st.data]);
  const add = (files: File[]) => {
    const max = conv.settings.max_file_mb * 1024 * 1024;
    const ok = files.filter((f) => f.size <= max);
    if (ok.length < files.length) toast.push({ tone: "warning", title: `Có tệp vượt giới hạn ${conv.settings.max_file_mb} MB, không tải lên` });
    if (ok.length) uploader.add(ok);
  };
  return (
    <DropZone onFiles={add} disabled={!conv.can.post} className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-3 md:px-5">
        <label className="relative min-w-[180px] flex-1 md:max-w-xs">
          <span className="sr-only">Tìm tệp trong hội thoại</span>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm tệp trong hội thoại…" className="h-10 w-full rounded-lg border border-border bg-surface px-3 text-sm outline-none focus:border-primary" />
        </label>
        <Select aria-label="Lọc theo loại" value={type} onChange={(e) => setType(e.target.value)} className="h-10 w-auto">
          {TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}{t.key !== "all" && st.data?.type_counts[t.key] ? ` (${st.data.type_counts[t.key]})` : ""}</option>)}
        </Select>
        <Select aria-label="Lọc theo người gửi" value={sender} onChange={(e) => setSender(e.target.value)} className="h-10 w-auto">
          <option value="">Tất cả người gửi</option>
          {(st.data?.senders ?? []).map((s) => <option key={s.id} value={s.id}>{s.display_name}</option>)}
        </Select>
        <Select aria-label="Sắp xếp" value={sort} onChange={(e) => setSort(e.target.value)} className="h-10 w-auto">
          <option value="newest">Mới nhất</option>
          <option value="oldest">Cũ nhất</option>
          <option value="name">Theo tên</option>
          <option value="size">Dung lượng lớn nhất</option>
        </Select>
        <div className="ml-auto flex items-center gap-2">
          <Select aria-label="Chất lượng ảnh tải lên" value={quality} onChange={(e) => setQuality(e.target.value as "optimized" | "original")} className="h-10 w-auto">
            <option value="optimized">Ảnh tối ưu dung lượng</option>
            <option value="original">Ảnh nguyên chất lượng</option>
          </Select>
          <Button variant="primary" icon={<Upload className="h-4 w-4" />} disabledReason={conv.can.post ? null : conv.status === "archived" ? "Nhóm đã lưu trữ, chỉ đọc" : "Tham gia hội thoại để tải tệp"} onClick={() => input.current?.click()}>Tải lên</Button>
          <input ref={input} type="file" multiple hidden onChange={(e) => { if (e.target.files) add([...e.target.files]); e.target.value = ""; }} aria-hidden tabIndex={-1} />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4 md:px-5">
        {st.error ? <ErrorState message={st.error.message} code={st.error.code} requestId={st.error.requestId} onRetry={st.reload} /> : !st.data ? <LoadingBlock rows={6} /> : (
          <>
            <h2 className="mb-3 font-bold text-navy">Tệp đã chia sẻ ({st.data.total})</h2>
            {st.data.items.length ? (
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5">
                {st.data.items.map((f) => <FileCard key={f.id} f={f} conv={conv} focused={focusFile === f.id} />)}
              </ul>
            ) : <EmptyState title={st.data.all_count ? "Không có tệp phù hợp bộ lọc" : "Chưa có tệp nào"} description={conv.can.post ? "Kéo thả tệp vào đây hoặc bấm Tải lên." : undefined} />}
          </>
        )}
        <div className="mt-5"><UploadQueue uploader={uploader} title="Hàng đợi tải lên" /></div>
        <Notice tone="info" className="mt-4">Tệp chỉ được người khác tải sau khi hoàn tất kiểm tra an toàn. Tệp bị chặn không có nút tải. Giới hạn {conv.settings.max_file_mb} MB mỗi tệp.</Notice>
      </div>
    </DropZone>
  );
}

function FileCard({ f, conv, focused }: { f: ConvFile; conv: ConvDetail; focused: boolean }) {
  const toast = useToast();
  const isImage = f.type === "image" && f.status === "ready";
  const { url, ref } = useSignedPreview(f.id, isImage && f.can_preview);
  const st = FILE_STATUS[f.status];
  const act = async (p: "preview" | "download") => {
    try {
      await openFile(f.id, p);
    } catch (e) {
      toast.push({ tone: "danger", title: (e as ApiError).message });
    }
  };
  return (
    <li id={`file-${f.id}`} className={cn("flex flex-col overflow-hidden rounded-lg border bg-surface shadow-card", focused ? "border-primary ring-2 ring-primary/30" : "border-border")}>
      <div ref={ref as React.Ref<HTMLDivElement>} className="relative grid h-28 place-items-center" style={{ background: url ? undefined : f.thumbnail_color ?? "var(--color-subtle)" }}>
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt={f.name} className="h-full w-full object-cover" loading="lazy" />
        ) : f.type === "video" ? (
          <span className="grid h-11 w-11 place-items-center rounded-full bg-white/30 text-white"><Play className="h-5 w-5" aria-hidden /></span>
        ) : <FileTypeIcon ext={f.ext} className="h-12 w-12" />}
        {f.duration_seconds && f.type === "video" ? <span className="absolute bottom-1.5 right-1.5 rounded bg-navy/80 px-1.5 text-[11px] font-semibold text-white">{duration(f.duration_seconds)}</span> : null}
        {f.status !== "ready" ? (
          <span className={cn("absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold", f.status === "blocked" ? "bg-danger text-white" : "bg-surface text-warning")}>
            {f.status === "blocked" ? <ShieldAlert className="h-3 w-3" aria-hidden /> : null}{st?.label}
          </span>
        ) : null}
        {f.unsent ? <span className="absolute right-1.5 top-1.5 rounded bg-surface px-1.5 py-0.5 text-[11px] font-semibold text-muted">Chưa gửi</span> : null}
      </div>
      <div className="flex min-w-0 flex-1 flex-col p-2.5">
        <p className="truncate text-sm font-semibold text-navy" title={f.name}>{f.name}</p>
        <p className="truncate text-xs text-muted">{fileSize(f.size_bytes)} · {f.owner?.display_name ?? ""}</p>
        <p className="text-xs text-muted">{dmy(f.sent_at)}</p>
        {f.status === "blocked" && f.blocked_reason ? <p className="mt-1 text-xs text-danger">{f.blocked_reason}</p> : null}
        <div className="mt-auto flex items-center gap-1 pt-2">
          {f.can_preview ? <button type="button" onClick={() => act("preview")} aria-label={`Xem nhanh ${f.name}`} className="grid h-9 w-9 place-items-center rounded hover:bg-subtle"><Eye className="h-4 w-4 text-muted" aria-hidden /></button> : null}
          {f.can_download ? <button type="button" onClick={() => act("download")} aria-label={`Tải ${f.name}`} className="grid h-9 w-9 place-items-center rounded hover:bg-subtle"><Download className="h-4 w-4 text-muted" aria-hidden /></button> : null}
          {f.message_id ? <Link href={`/chat/${conv.id}?focus=${f.message_id}`} aria-label={`Mở tin chứa ${f.name}`} className="grid h-9 w-9 place-items-center rounded hover:bg-subtle"><MessageSquare className="h-4 w-4 text-muted" aria-hidden /></Link> : null}
        </div>
      </div>
    </li>
  );
}
