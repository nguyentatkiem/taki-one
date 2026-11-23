"use client";
/**
 * M08 Xem tài liệu + kho tài liệu (G2). Bản xem trước (văn bản dạng trang, ảnh/PDF qua URL ngắn hạn), phiên bản, bình luận theo phiên bản,
 * chia sẻ (bị hạn chế, quản lý quyền, liên kết nội bộ, chia sẻ ra ngoài tắt mặc định), tải xuống theo quyền.
 * Quyền do máy chủ trả về; nút không được phép bị khoá kèm lý do.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft, ChevronLeft, ChevronRight, Copy, Download, Eye, FileText, Globe2, History, Link2, Lock, LockOpen, Maximize2, MessageSquare, MoreHorizontal, Plus, Search, Share2, Trash2, Upload, Users, ZoomIn, ZoomOut
} from "lucide-react";
import { Button, EmptyState, Field, Input, Modal, Notice, Select, SegmentedControl, StatusBadge, Tabs, Textarea, cn, useToast } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { Avatar, DropZone, FileTypeIcon, MemberPicker, UploadQueue, useUploader, type FileViewDto, type MemberLite } from "@/components/common";
import { api, newIdempotencyKey, qs, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy, fileSize } from "@/lib/format";
import { DocTextPage, MenuButton, shortDateTime, useConversationOptions } from "./g2-shared";

// ---------------------------------------------------------------- Kiểu dữ liệu

interface Access { read: boolean; edit: boolean; download: boolean; manage: boolean; via?: string | null }
interface VersionItem { version_no: number; note: string | null; created_by: MemberLite | null; created_at: string; is_current: boolean; comments_count: number; file: { name: string; ext: string; size_bytes: number; status: string | null } | null }
export interface DocDetail {
  document: { id: string; title: string; code: string | null; category: string; category_label: string; owner: MemberLite | null; department: { id: string; name: string } | null; visibility: string; visibility_label: string; status: string; effective_from: string | null; valid_until: string | null; current_version_no: number; version: number; created_at: string; updated_at: string; conversation_id: string | null; project_id: string | null };
  access: Access;
  viewing: { version_no: number; is_current: boolean; note: string | null; created_by: MemberLite | null; created_at: string; page_count: number | null; content_text: string | null; content_flags: string[]; file: (FileViewDto & { preview_kind: string }) | null };
  versions: VersionItem[];
  comments_count: number;
  lock: { locked_by: MemberLite | null; locked_at: string | null; mine: boolean };
  share: { restricted: boolean; text: string; principals: { type: string; label: string }[]; visibility: string; external_share_allowed: boolean; external_share_enabled: boolean; can_share_external: boolean };
  reasons: { download: string | null; edit: string | null; manage: string | null; external: string | null };
}
interface DocListItem {
  id: string; title: string; code: string | null; category: string; category_label: string; owner: MemberLite | null; visibility: string; visibility_label: string; scope: string; scope_label: string; access: Access;
  current_version_no: number; status: string; effective_from: string | null; valid_until: string | null; updated_at: string; updated_by: MemberLite | null; locked_by: MemberLite | null; file: { name: string; ext: string; size_bytes: number; mime: string } | null; comments_count: number;
}
interface DocList { items: DocListItem[]; counts: Record<string, number>; owners: MemberLite[]; categories: { key: string; label: string }[] }
interface CommentItem { id: string; version_no: number; author: MemberLite | null; body: string; page: number | null; parent_id: string | null; created_at: string; mine: boolean }

/** Tải xuống qua URL ngắn hạn do máy chủ cấp sau khi kiểm tra quyền tài liệu (có ghi nhật ký). */
async function downloadVersion(id: string, versionNo: number | undefined, key: string) {
  const r = await api.post<{ url: string }>(`/documents/${id}/link`, { purpose: "download", ...(versionNo ? { version_no: versionNo } : {}) }, key);
  const a = document.createElement("a");
  a.href = r.data.url;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  return r;
}

function accessText(a: Access): string {
  if (a.manage) return "Quản lý";
  if (a.edit) return a.download ? "Sửa, tải" : "Sửa";
  return a.download ? "Xem, tải" : "Chỉ xem";
}

// ---------------------------------------------------------------- Kho tài liệu

const SCOPES = [
  { key: "all", label: "Tất cả" },
  { key: "mine", label: "Của tôi" },
  { key: "shared", label: "Được chia sẻ" },
  { key: "department", label: "Phòng ban" },
  { key: "company", label: "Công ty" }
] as const;

export function DocumentLibrary() {
  const [f, setF] = useUrlState({ q: "", scope: "all", category: "", owner_id: "", from: "", to: "", status: "all", sort: "updated" });
  const [qInput, setQInput] = React.useState(f.q);
  const [extra, setExtra] = React.useState<DocListItem[]>([]);
  const [cursor, setCursor] = React.useState<string | null>(null);
  const path = `/documents${qs({ q: f.q, scope: f.scope, category: f.category, owner_id: f.owner_id, from: f.from, to: f.to, status: f.status, sort: f.sort, limit: 30 })}`;
  const state = useApi<DocList>(path);
  const [uploadOpen, setUploadOpen] = React.useState(false);
  React.useEffect(() => { setExtra([]); setCursor(null); }, [path]);
  React.useEffect(() => { setCursor(state.page?.next_cursor ?? null); }, [state.page]);
  React.useEffect(() => {
    const t = setTimeout(() => { if (qInput !== f.q) setF({ q: qInput || null }); }, 300);
    return () => clearTimeout(t);
  }, [qInput, f.q, setF]);
  const more = useAction(async (_key: string, c: string) => api.get<DocList>(`${path}&cursor=${encodeURIComponent(c)}`));
  const loadMore = async () => {
    if (!cursor) return;
    const r = await more.run(cursor);
    if (r) { setExtra((x) => [...x, ...r.data.items]); setCursor(r.page?.next_cursor ?? null); }
  };
  return (
    <div>
      <PageHeader title="Tài liệu" subtitle="Kho tài liệu bạn được xem: của tôi, được chia sẻ, phòng ban và toàn công ty" actions={<Button variant="primary" icon={<Upload className="h-4 w-4" />} onClick={() => setUploadOpen(true)}>Tải tài liệu lên</Button>} />
      <div className="rounded-lg border border-border bg-surface shadow-card">
        <div className="flex flex-wrap items-end gap-3 border-b border-border p-4">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
            <input aria-label="Tìm tài liệu theo tên, mã hoặc nội dung" value={qInput} onChange={(e) => setQInput(e.target.value)} placeholder="Tìm theo tên, mã hoặc nội dung (có dấu hoặc không dấu)" className="h-10 w-full rounded-lg border border-border bg-surface pl-9 pr-3 text-sm outline-none focus:border-primary" />
          </div>
          <Field label="Loại" htmlFor="doc-cat" className="w-40">
            <Select id="doc-cat" value={f.category} onChange={(e) => setF({ category: e.target.value || null })}>
              <option value="">Tất cả loại</option>
              {(state.data?.categories ?? []).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </Select>
          </Field>
          <Field label="Người sở hữu" htmlFor="doc-owner" className="w-44">
            <Select id="doc-owner" value={f.owner_id} onChange={(e) => setF({ owner_id: e.target.value || null })}>
              <option value="">Tất cả</option>
              {(state.data?.owners ?? []).map((o) => <option key={o.id} value={o.id}>{o.full_name}</option>)}
            </Select>
          </Field>
          <Field label="Cập nhật từ" htmlFor="doc-from" className="w-36"><Input id="doc-from" type="date" value={f.from} onChange={(e) => setF({ from: e.target.value || null })} /></Field>
          <Field label="đến" htmlFor="doc-to" className="w-36"><Input id="doc-to" type="date" value={f.to} onChange={(e) => setF({ to: e.target.value || null })} /></Field>
          <Field label="Hiệu lực" htmlFor="doc-status" className="w-36">
            <Select id="doc-status" value={f.status} onChange={(e) => setF({ status: e.target.value })}>
              <option value="all">Tất cả</option>
              <option value="active">Đang hiệu lực</option>
              <option value="expired">Hết hiệu lực</option>
            </Select>
          </Field>
          <Field label="Sắp xếp" htmlFor="doc-sort" className="w-36">
            <Select id="doc-sort" value={f.sort} onChange={(e) => setF({ sort: e.target.value })}>
              <option value="updated">Mới cập nhật</option>
              <option value="oldest">Cũ nhất</option>
              <option value="title">Tên A-Z</option>
            </Select>
          </Field>
        </div>
        <Tabs className="px-3" tabs={SCOPES.map((s) => ({ key: s.key, label: `${s.label}${state.data ? ` (${state.data.counts[s.key] ?? 0})` : ""}` }))} value={f.scope as (typeof SCOPES)[number]["key"]} onChange={(v) => setF({ scope: v === "all" ? null : v })} />
        <div className="p-2 sm:p-3">
          <ApiState state={state}>
            {(d) => {
              const items = [...d.items, ...extra];
              if (!items.length) return <EmptyState title="Không có tài liệu phù hợp" description="Thử bỏ bớt bộ lọc, tìm không dấu hoặc tải tài liệu mới lên." icon={<FileText className="h-6 w-6" />} />;
              return (
                <>
                  <ul className="divide-y divide-border" aria-label="Danh sách tài liệu">
                    {items.map((it) => (
                      <li key={it.id}>
                        <Link href={`/documents/${it.id}`} className="flex flex-wrap items-center gap-3 rounded-md px-2 py-3 hover:bg-subtle focus-visible:outline-2 focus-visible:outline-primary sm:flex-nowrap">
                          <FileTypeIcon ext={it.file?.ext ?? ""} />
                          <div className="min-w-0 flex-1">
                            <p className="flex flex-wrap items-center gap-2">
                              <span className="truncate font-semibold text-navy">{it.title}</span>
                              {it.code ? <span className="rounded bg-subtle px-1.5 py-0.5 text-xs font-semibold text-muted">{it.code}</span> : null}
                              {it.status === "expired" ? <StatusBadge tone="warning">Hết hiệu lực</StatusBadge> : null}
                              {it.locked_by ? <StatusBadge tone="pending" icon={<Lock className="h-3.5 w-3.5" aria-hidden />}>{it.locked_by.display_name} đang sửa</StatusBadge> : null}
                            </p>
                            <p className="mt-0.5 truncate text-[13px] text-muted">
                              {it.category_label} · v{it.current_version_no} · Cập nhật {dmy(it.updated_at)}{it.updated_by ? ` bởi ${it.updated_by.display_name}` : ""}{it.file ? ` · ${fileSize(it.file.size_bytes)}` : ""}
                            </p>
                          </div>
                          <div className="flex shrink-0 flex-wrap items-center gap-2 text-xs">
                            <span className="inline-flex items-center gap-1 rounded-full bg-primary-soft px-2 py-0.5 font-semibold text-primary">{it.scope_label}</span>
                            <span className="inline-flex items-center gap-1 rounded-full bg-subtle px-2 py-0.5 font-semibold text-navy">{it.visibility === "restricted" ? <Lock className="h-3 w-3" aria-hidden /> : <Globe2 className="h-3 w-3" aria-hidden />}{it.visibility_label}</span>
                            <span className="rounded-full border border-border px-2 py-0.5 text-muted">{accessText(it.access)}</span>
                            {it.owner ? <span className="hidden items-center gap-1.5 text-muted md:inline-flex"><Avatar member={it.owner} size={22} />{it.owner.display_name}</span> : null}
                          </div>
                        </Link>
                      </li>
                    ))}
                  </ul>
                  {cursor ? <div className="mt-3 flex justify-center"><Button loading={more.pending} onClick={loadMore}>Tải thêm</Button></div> : null}
                </>
              );
            }}
          </ApiState>
        </div>
      </div>
      <NewDocumentModal open={uploadOpen} onClose={() => setUploadOpen(false)} />
    </div>
  );
}

function NewDocumentModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const { canAny } = useSession();
  const [fileId, setFileId] = React.useState<string | null>(null);
  const [form, setForm] = React.useState({ title: "", code: "", category: "other", visibility: "restricted", note: "" });
  const uploader = useUploader({ context_type: "document", context_id: null, onDone: (fid, item) => { setFileId(fid); setForm((f) => ({ ...f, title: f.title || item.name.replace(/\.[a-z0-9]+$/i, "").replace(/_/g, " ") })); } });
  const create = useAction(async (key: string) => api.post<{ id: string }>("/documents", { file_id: fileId, title: form.title.trim(), code: form.code.trim() || null, category: form.category, visibility: form.visibility, note: form.note.trim() || undefined }, key));
  const canCompany = canAny("feed.post_company", "announcement.manage");
  const submit = async () => {
    const r = await create.run();
    if (r) { toast.push({ tone: "success", title: "Đã tạo tài liệu" }); onClose(); router.push(`/documents/${r.data.id}`); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Tải tài liệu lên" size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={create.pending} disabledReason={!fileId ? "Tải tệp lên trước" : form.title.trim().length < 2 ? "Nhập tên tài liệu" : null} onClick={submit}>Tạo tài liệu</Button></>}>
      <div className="space-y-4">
        <DropZone onFiles={(fs) => uploader.add(fs.slice(0, 1))}>
          <label className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border-2 border-dashed border-border-strong p-6 text-center text-sm text-muted hover:border-primary">
            <Upload className="h-6 w-6 text-primary" aria-hidden />
            <span><span className="font-semibold text-primary">Chọn tệp</span> hoặc kéo thả vào đây (PDF, Word, Excel, văn bản, ảnh)</span>
            <input type="file" className="sr-only" onChange={(e) => { if (e.target.files?.length) uploader.add([e.target.files[0]]); e.target.value = ""; }} />
          </label>
        </DropZone>
        <UploadQueue uploader={uploader} title="Tệp đang tải" />
        <Field label="Tên tài liệu" htmlFor="nd-title" required><Input id="nd-title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Mã tài liệu" htmlFor="nd-code"><Input id="nd-code" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="Ví dụ MKT-PLAN-028" /></Field>
          <Field label="Loại" htmlFor="nd-cat">
            <Select id="nd-cat" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
              <option value="plan">Kế hoạch</option><option value="brief">Đề cương, brief</option><option value="report">Báo cáo</option><option value="guide">Hướng dẫn</option><option value="policy">Quy chế, quy định</option><option value="other">Khác</option>
            </Select>
          </Field>
        </div>
        <Field label="Phạm vi xem" htmlFor="nd-vis" hint="Mặc định bị hạn chế: chỉ bạn xem được cho tới khi cấp quyền hoặc chia sẻ vào hội thoại.">
          <Select id="nd-vis" value={form.visibility} onChange={(e) => setForm({ ...form, visibility: e.target.value })}>
            <option value="restricted">Bị hạn chế (chỉ người được cấp)</option>
            <option value="department">Phòng ban của tôi</option>
            {canCompany ? <option value="company">Toàn công ty</option> : null}
          </Select>
        </Field>
        <Field label="Ghi chú phiên bản" htmlFor="nd-note"><Input id="nd-note" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="Ví dụ: Bản nháp ban đầu" /></Field>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Xem tài liệu

type ViewMode = "text" | "preview" | "info";
type PanelTab = "versions" | "comments" | "share";

export function DocumentViewer({ id }: { id: string }) {
  const [u, setU] = useUrlState({ version: "", tab: "versions", action: "", link: "" });
  const path = `/documents/${id}${u.version ? `?version=${u.version}` : ""}`;
  const state = useApi<DocDetail>(path);
  useRealtime(["card.updated", "resync"], (e) => { if (e.type === "resync" || e.data?.object_id === id) state.reload(); });
  React.useEffect(() => {
    if (!u.link) return;
    // Liên kết nội bộ: ghi nhận lượt mở (quyền tài liệu vẫn kiểm tra như bình thường)
    api.get(`/share-links/${encodeURIComponent(u.link)}`).catch(() => undefined).finally(() => setU({ link: null }));
  }, [u.link, setU]);
  return (
    <ApiState state={state} skeletonRows={10}>
      {(d) => <ViewerBody d={d} tab={(["versions", "comments", "share"].includes(u.tab) ? u.tab : "versions") as PanelTab} setTab={(t) => setU({ tab: t === "versions" ? null : t })} setVersion={(v) => setU({ version: v && v !== d.document.current_version_no ? String(v) : null })} autoDownload={u.action === "download"} clearAction={() => setU({ action: null })} reload={state.reload} />}
    </ApiState>
  );
}

function ViewerBody({ d, tab, setTab, setVersion, autoDownload, clearAction, reload }: { d: DocDetail; tab: PanelTab; setTab: (t: PanelTab) => void; setVersion: (v: number | null) => void; autoDownload: boolean; clearAction: () => void; reload: () => void }) {
  const toast = useToast();
  const id = d.document.id;
  const file = d.viewing.file;
  const previewable = Boolean(file && file.can_preview && ["pdf", "image", "text", "video", "audio"].includes(file.preview_kind));
  const [mode, setMode] = React.useState<ViewMode>(d.viewing.content_text ? "text" : previewable ? "preview" : "info");
  React.useEffect(() => { setMode(d.viewing.content_text ? "text" : previewable ? "preview" : "info"); }, [d.viewing.version_no]); // eslint-disable-line react-hooks/exhaustive-deps
  const [zoom, setZoom] = React.useState(100);
  const [page, setPage] = React.useState(1);
  const [previewUrl, setPreviewUrl] = React.useState<string | null>(null);
  const [previewErr, setPreviewErr] = React.useState<string | null>(null);
  const viewerRef = React.useRef<HTMLDivElement>(null);
  const pages = d.viewing.page_count ?? null;

  const loadPreview = React.useCallback(async () => {
    setPreviewErr(null);
    try {
      const r = await api.post<{ url: string }>(`/documents/${id}/link`, { purpose: "preview", version_no: d.viewing.version_no }, newIdempotencyKey("pv"));
      setPreviewUrl(r.data.url);
    } catch (e) {
      setPreviewErr((e as ApiError).message);
    }
  }, [id, d.viewing.version_no]);
  React.useEffect(() => { setPreviewUrl(null); setPage(1); if (mode === "preview" && previewable) void loadPreview(); }, [mode, previewable, loadPreview]);

  const dl = useAction(async (key: string, v?: number) => downloadVersion(id, v, key));
  const doneAuto = React.useRef(false);
  React.useEffect(() => {
    if (!autoDownload || doneAuto.current) return;
    doneAuto.current = true;
    if (d.access.download) void dl.run(d.viewing.version_no).then(() => clearAction());
    else { toast.push({ tone: "warning", title: d.reasons.download ?? "Bạn không có quyền tải tài liệu này" }); clearAction(); }
  }, [autoDownload]); // eslint-disable-line react-hooks/exhaustive-deps

  const lock = useAction(async (key: string, on: boolean, reason?: string) => api.post(`/documents/${id}/${on ? "lock" : "unlock"}`, on ? {} : reason ? { reason } : {}, key));
  const [forceOpen, setForceOpen] = React.useState(false);
  const [forceReason, setForceReason] = React.useState("");
  const toggleLock = async (on: boolean, reason?: string) => {
    const r = await lock.run(on, reason);
    if (r) { toast.push({ tone: "success", title: on ? "Đã khoá để chỉnh sửa" : "Đã mở khoá" }); setForceOpen(false); }
    reload();
  };
  const copyInternal = useAction(async (key: string) => api.post<{ url: string }>(`/documents/${id}/share-links`, { scope: "internal" }, key));
  const copyLink = async () => {
    const r = await copyInternal.run();
    if (r) {
      const full = `${window.location.origin}${r.data.url}`;
      try { await navigator.clipboard.writeText(full); toast.push({ tone: "success", title: "Đã sao chép liên kết nội bộ", detail: "Người mở cần đăng nhập và có quyền đọc tài liệu" }); }
      catch { toast.push({ tone: "info", title: "Liên kết nội bộ", detail: full }); }
    }
  };
  const fullscreen = () => { const el = viewerRef.current; if (el && document.fullscreenEnabled) void el.requestFullscreen(); };
  const lockedByOther = Boolean(d.lock.locked_by && !d.lock.mine);
  const owner = d.document.owner;
  const updatedBy = d.versions.find((v) => v.is_current)?.created_by ?? owner;
  const header = (
    <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface p-3 shadow-card">
      <Link href="/documents" className="grid h-11 w-11 place-items-center rounded-md text-navy hover:bg-subtle md:h-9 md:w-9" aria-label="Quay lại kho tài liệu"><ArrowLeft className="h-5 w-5" /></Link>
      <FileTypeIcon ext={file?.ext ?? ""} />
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-lg font-bold text-navy md:text-xl">{d.document.title}</h1>
        <p className="truncate text-[13px] text-muted">
          {file ? `${file.name} · ${fileSize(file.size_bytes)} · ` : ""}Cập nhật: {dmy(d.document.updated_at)}{updatedBy ? ` bởi ${updatedBy.display_name}` : ""}{d.document.code ? ` · ${d.document.code}` : ""}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" icon={<Download className="h-4 w-4" />} loading={dl.pending} disabledReason={d.access.download ? (file?.status !== "ready" ? "Tệp đang được kiểm tra an toàn" : null) : d.reasons.download} onClick={() => dl.run(d.viewing.version_no)}>Tải xuống</Button>
        <Button variant="secondary" icon={d.share.restricted ? <Lock className="h-4 w-4" /> : <Globe2 className="h-4 w-4" />} onClick={() => setTab("share")} aria-label={`Chia sẻ, ${d.share.restricted ? "bị hạn chế" : "toàn công ty"}`}>Chia sẻ</Button>
        <MenuButton label="Thao tác khác với tài liệu" icon={<MoreHorizontal className="h-5 w-5" />} items={[
          d.lock.mine
            ? { key: "unlock", label: "Mở khoá chỉnh sửa", icon: <LockOpen className="h-4 w-4" />, onSelect: () => toggleLock(false) }
            : lockedByOther
              ? { key: "force", label: `Mở khoá thay ${d.lock.locked_by?.display_name}`, icon: <LockOpen className="h-4 w-4" />, disabledReason: d.access.manage ? null : "Chỉ người quản lý tài liệu được mở khoá thay", onSelect: () => { setForceReason(""); setForceOpen(true); } }
              : { key: "lock", label: "Khoá để chỉnh sửa", icon: <Lock className="h-4 w-4" />, disabledReason: d.reasons.edit, onSelect: () => toggleLock(true) },
          { key: "upload", label: "Tải phiên bản mới", icon: <Upload className="h-4 w-4" />, disabledReason: d.reasons.edit ?? (lockedByOther ? `${d.lock.locked_by?.display_name} đang chỉnh sửa` : null), onSelect: () => setTab("versions") },
          { key: "copy", label: "Sao chép liên kết nội bộ", icon: <Link2 className="h-4 w-4" />, onSelect: copyLink }
        ]} />
      </div>
    </div>
  );
  return (
    <div>
      {header}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <StatusBadge tone="info" icon={false}>{d.document.category_label}</StatusBadge>
        {d.document.status === "expired" ? <StatusBadge tone="warning">Hết hiệu lực{d.document.valid_until ? ` từ ${dmy(d.document.valid_until)}` : ""}</StatusBadge> : d.document.effective_from ? <StatusBadge tone="success">Hiệu lực từ {dmy(d.document.effective_from)}</StatusBadge> : null}
        {d.lock.locked_by ? <StatusBadge tone="pending" icon={<Lock className="h-3.5 w-3.5" aria-hidden />}>{d.lock.mine ? "Bạn đang khoá để chỉnh sửa" : `${d.lock.locked_by.display_name} đang chỉnh sửa`}</StatusBadge> : null}
        <span className="text-xs text-muted">Quyền của bạn: {accessText(d.access)}</span>
      </div>
      {!d.viewing.is_current ? (
        <Notice tone="info" title={`Bạn đang xem phiên bản cũ v${d.viewing.version_no}`} className="mb-3">
          <span>Phiên bản hiện tại là v{d.document.current_version_no}. </span>
          <button type="button" className="font-semibold text-primary underline" onClick={() => setVersion(null)}>Về bản hiện tại</button>
        </Notice>
      ) : null}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section aria-label="Vùng xem tài liệu" ref={viewerRef} className="min-w-0 overflow-hidden rounded-lg border border-border bg-subtle">
          <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-2">
            <div className="flex items-center gap-1">
              {(() => {
                const pageReason = mode !== "preview" || file?.preview_kind !== "pdf" ? "Lật trang chỉ áp dụng cho bản xem trước PDF" : null;
                return (
                  <>
                    <Button size="sm" variant="ghost" aria-label="Trang trước" disabledReason={pageReason ?? (page <= 1 ? "Đang ở trang đầu" : null)} onClick={() => setPage((p) => Math.max(1, p - 1))}><ChevronLeft className="h-4 w-4" /></Button>
                    <label className="sr-only" htmlFor="doc-page">Trang</label>
                    <input id="doc-page" type="number" min={1} max={pages ?? undefined} value={page} disabled={Boolean(pageReason)} onChange={(e) => setPage(Math.max(1, Math.min(pages ?? 9999, Number(e.target.value) || 1)))} className="h-8 w-12 rounded border border-border text-center text-sm disabled:opacity-60" />
                    <span className="text-sm text-muted">/ {pages ?? "?"}</span>
                    <Button size="sm" variant="ghost" aria-label="Trang sau" disabledReason={pageReason ?? (pages && page >= pages ? "Đang ở trang cuối" : null)} onClick={() => setPage((p) => p + 1)}><ChevronRight className="h-4 w-4" /></Button>
                  </>
                );
              })()}
            </div>
            <span className="mx-1 hidden h-5 w-px bg-border sm:block" aria-hidden />
            <div className="flex items-center gap-1">
              <Button size="sm" variant="ghost" aria-label="Thu nhỏ" disabledReason={zoom <= 60 ? "Đã nhỏ nhất" : mode === "info" ? "Không có bản xem trước" : null} onClick={() => setZoom((z) => Math.max(60, z - 10))}><ZoomOut className="h-4 w-4" /></Button>
              <span className="w-12 text-center text-sm tabular-nums text-navy" aria-live="polite">{zoom}%</span>
              <Button size="sm" variant="ghost" aria-label="Phóng to" disabledReason={zoom >= 200 ? "Đã lớn nhất" : mode === "info" ? "Không có bản xem trước" : null} onClick={() => setZoom((z) => Math.min(200, z + 10))}><ZoomIn className="h-4 w-4" /></Button>
            </div>
            <div className="ml-auto flex items-center gap-2">
              {d.viewing.content_text && previewable ? (
                <SegmentedControl label="Chế độ xem" value={mode === "info" ? "text" : mode} onChange={(v) => setMode(v as ViewMode)} options={[{ key: "text", label: "Văn bản" }, { key: "preview", label: file?.preview_kind === "pdf" ? "Bản PDF" : "Bản xem trước" }]} />
              ) : null}
              <Button size="sm" variant="ghost" aria-label="Xem toàn màn hình" disabledReason={mode === "info" ? "Không có bản xem trước" : null} onClick={fullscreen}><Maximize2 className="h-4 w-4" /></Button>
            </div>
          </div>
          <div className="max-h-[calc(100vh-260px)] min-h-[420px] overflow-auto p-3 sm:p-6">
            {mode === "text" && d.viewing.content_text ? (
              <DocTextPage text={d.viewing.content_text} flags={d.viewing.content_flags} zoom={zoom} title={d.document.title} />
            ) : mode === "preview" && file ? (
              previewErr ? (
                <div className="space-y-3"><Notice tone="danger" title="Không mở được bản xem trước">{previewErr}</Notice><Button onClick={loadPreview}>Thử lại</Button></div>
              ) : !previewUrl ? (
                <p className="py-16 text-center text-sm text-muted">Đang chuẩn bị bản xem trước an toàn…</p>
              ) : file.preview_kind === "image" ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={previewUrl} alt={`Ảnh xem trước ${file.name}`} className="mx-auto rounded border border-border bg-surface" style={{ width: `${zoom}%`, maxWidth: "none" }} />
              ) : file.preview_kind === "video" ? (
                <video src={previewUrl} controls className="mx-auto max-h-[70vh] w-full rounded bg-navy" />
              ) : file.preview_kind === "audio" ? (
                <audio src={previewUrl} controls className="w-full" />
              ) : (
                <div className="space-y-2">
                  <iframe key={`${previewUrl}-${page}-${zoom}`} src={`${previewUrl}#page=${page}&zoom=${zoom}`} title={`Bản xem trước ${file.name}`} className="h-[70vh] w-full rounded border border-border bg-surface" />
                  <p className="text-xs text-muted">PDF hiển thị bằng trình xem của trình duyệt; liên kết xem có hạn 5 phút. <button type="button" className="font-semibold text-primary underline" onClick={loadPreview}>Tải lại bản xem trước</button></p>
                </div>
              )
            ) : (
              <div className="mx-auto max-w-lg rounded-lg border border-border bg-surface p-6 text-center shadow-card">
                <div className="flex justify-center"><FileTypeIcon ext={file?.ext ?? ""} className="h-14 w-14" /></div>
                <p className="mt-3 font-semibold text-navy">{file?.name ?? "Phiên bản không có tệp"}</p>
                {file ? <p className="text-sm text-muted">{file.ext.toUpperCase()} · {fileSize(file.size_bytes)}</p> : null}
                <p className="mt-3 text-sm text-muted">Định dạng văn phòng chưa có trình xem trực tuyến. Bản xem trước không chạy macro hay mã nhúng; bạn có thể tải xuống có kiểm soát (được ghi nhật ký).</p>
                <div className="mt-4 flex justify-center">
                  <Button variant="primary" icon={<Download className="h-4 w-4" />} loading={dl.pending} disabledReason={!file ? "Không có tệp" : d.access.download ? (file.status !== "ready" ? "Tệp đang được kiểm tra an toàn" : null) : d.reasons.download} onClick={() => dl.run(d.viewing.version_no)}>Tải xuống</Button>
                </div>
              </div>
            )}
          </div>
        </section>
        <aside aria-label="Phiên bản, bình luận và chia sẻ" className="min-w-0 rounded-lg border border-border bg-surface shadow-card">
          <Tabs className="px-2" value={tab} onChange={setTab} tabs={[
            { key: "versions", label: <span className="inline-flex items-center gap-1.5"><History className="h-4 w-4" aria-hidden />Phiên bản</span> },
            { key: "comments", label: <span className="inline-flex items-center gap-1.5"><MessageSquare className="h-4 w-4" aria-hidden />Bình luận ({d.comments_count})</span> },
            { key: "share", label: <span className="inline-flex items-center gap-1.5"><Share2 className="h-4 w-4" aria-hidden />Chia sẻ</span> }
          ]} />
          <div className="p-4">
            {tab === "versions" ? <VersionsPanel d={d} setVersion={setVersion} reload={reload} download={(v) => dl.run(v)} /> : null}
            {tab === "comments" ? <CommentsPanel d={d} onChanged={reload} /> : null}
            {tab === "share" ? <SharePanel d={d} reload={reload} copyLink={copyLink} copying={copyInternal.pending} /> : null}
          </div>
        </aside>
      </div>
      <Modal open={forceOpen} onClose={() => setForceOpen(false)} title="Mở khoá thay người khác" size="sm" footer={<><Button onClick={() => setForceOpen(false)}>Huỷ</Button><Button variant="warning" loading={lock.pending} disabledReason={forceReason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : null} onClick={() => toggleLock(false, forceReason.trim())}>Mở khoá</Button></>}>
        <p className="text-sm text-text">{d.lock.locked_by?.display_name} đang khoá tài liệu. Mở khoá thay sẽ được ghi nhật ký và báo cho người đang sửa.</p>
        <Field label="Lý do" htmlFor="force-reason" required className="mt-3"><Textarea id="force-reason" rows={3} value={forceReason} onChange={(e) => setForceReason(e.target.value)} /></Field>
      </Modal>
    </div>
  );
}

function VersionsPanel({ d, setVersion, reload, download }: { d: DocDetail; setVersion: (v: number | null) => void; reload: () => void; download: (v: number) => void }) {
  const toast = useToast();
  const [fileId, setFileId] = React.useState<string | null>(null);
  const [note, setNote] = React.useState("");
  const uploader = useUploader({ context_type: "document", context_id: d.document.id, onDone: (fid) => setFileId(fid) });
  const save = useAction(async (key: string) => api.post<{ version_no: number }>(`/documents/${d.document.id}/versions`, { file_id: fileId, note: note.trim(), expected_version: d.document.version }, key));
  const lockedByOther = Boolean(d.lock.locked_by && !d.lock.mine);
  const submit = async () => {
    const r = await save.run();
    if (r) {
      toast.push({ tone: "success", title: `Đã lưu phiên bản v${r.data.version_no}`, detail: "Các phiên bản cũ vẫn được giữ" });
      setFileId(null); setNote(""); uploader.clearDone(); setVersion(null); reload();
    } else reload();
  };
  const blockReason = d.reasons.edit ?? (lockedByOther ? `${d.lock.locked_by?.display_name} đang chỉnh sửa tài liệu` : null);
  return (
    <div className="space-y-4">
      <h2 className="text-sm font-bold text-navy">Phiên bản tài liệu</h2>
      <ul className="space-y-2" aria-label="Danh sách phiên bản">
        {d.versions.map((v) => {
          const active = v.version_no === d.viewing.version_no;
          return (
            <li key={v.version_no} className={cn("rounded-lg border p-3", active ? "border-primary bg-primary-soft/60" : "border-border")}>
              <div className="flex items-start gap-2">
                <button type="button" onClick={() => setVersion(v.version_no)} aria-pressed={active} className="flex min-w-0 flex-1 items-start gap-2 text-left">
                  <span className={cn("mt-1 grid h-4 w-4 shrink-0 place-items-center rounded-full border-2", active ? "border-primary" : "border-border-strong")} aria-hidden>{active ? <span className="h-2 w-2 rounded-full bg-primary" /> : null}</span>
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-navy">v{v.version_no}{v.is_current ? <span className="ml-1 font-normal text-primary">(hiện tại)</span> : null}</span>
                    <span className="block text-xs text-muted">{shortDateTime(v.created_at)} · {v.created_by?.display_name ?? "N/A"}</span>
                    {v.note ? <span className="mt-0.5 block text-[13px] text-text">{v.note}</span> : null}
                    {v.comments_count ? <span className="mt-0.5 block text-xs text-muted">{v.comments_count} bình luận</span> : null}
                  </span>
                </button>
                <MenuButton label={`Thao tác với phiên bản v${v.version_no}`} icon={<MoreHorizontal className="h-4 w-4" />} items={[
                  { key: "view", label: active ? "Đang xem" : "Xem phiên bản này", icon: <Eye className="h-4 w-4" />, disabledReason: active ? "Bạn đang xem phiên bản này" : null, onSelect: () => setVersion(v.version_no) },
                  { key: "dl", label: "Tải phiên bản này", icon: <Download className="h-4 w-4" />, disabledReason: d.reasons.download, onSelect: () => download(v.version_no) }
                ]} />
              </div>
            </li>
          );
        })}
      </ul>
      <div className="rounded-lg border border-dashed border-border-strong p-3">
        <h3 className="text-sm font-semibold text-navy">Tải phiên bản mới</h3>
        <p className="mb-2 text-xs text-muted">Phiên bản mới không làm mất phiên bản cũ. Nên khoá để chỉnh sửa trước khi làm việc lâu.</p>
        {blockReason ? <Notice tone="neutral">{blockReason}</Notice> : (
          <div className="space-y-2">
            <DropZone onFiles={(fs) => uploader.add(fs.slice(0, 1))}>
              <label className="flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-md border border-border bg-subtle px-3 py-2 text-sm font-semibold text-primary hover:bg-primary-soft">
                <Upload className="h-4 w-4" aria-hidden />Chọn tệp phiên bản mới
                <input type="file" className="sr-only" onChange={(e) => { if (e.target.files?.length) uploader.add([e.target.files[0]]); e.target.value = ""; }} />
              </label>
            </DropZone>
            <UploadQueue uploader={uploader} title="Tệp phiên bản mới" />
            <Field label="Ghi chú phiên bản" htmlFor="ver-note" required><Input id="ver-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ví dụ: Cập nhật KPI theo kênh" /></Field>
            <Button variant="primary" className="w-full" loading={save.pending} disabledReason={!fileId ? "Tải tệp lên trước" : note.trim().length < 3 ? "Nhập ghi chú ít nhất 3 ký tự" : null} onClick={submit}>Lưu thành v{d.document.current_version_no + 1}</Button>
          </div>
        )}
      </div>
    </div>
  );
}

function CommentsPanel({ d, onChanged }: { d: DocDetail; onChanged: () => void }) {
  const [onlyThis, setOnlyThis] = React.useState(true);
  const state = useApi<CommentItem[]>(`/documents/${d.document.id}/comments${onlyThis ? `?version=${d.viewing.version_no}` : ""}`);
  const [body, setBody] = React.useState("");
  const [pageNo, setPageNo] = React.useState("");
  const [replyTo, setReplyTo] = React.useState<CommentItem | null>(null);
  const toast = useToast();
  const send = useAction(async (key: string) => api.post(`/documents/${d.document.id}/comments`, { body: body.trim(), version_no: d.viewing.version_no, page: pageNo ? Number(pageNo) : null, parent_id: replyTo?.id ?? null }, key));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await send.run();
    if (r) { setBody(""); setPageNo(""); setReplyTo(null); state.reload(); onChanged(); toast.push({ tone: "success", title: "Đã gửi bình luận" }); }
  };
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-navy">Bình luận</h2>
        <SegmentedControl label="Phạm vi bình luận" value={onlyThis ? "this" : "all"} onChange={(v) => setOnlyThis(v === "this")} options={[{ key: "this", label: `v${d.viewing.version_no}` }, { key: "all", label: "Tất cả" }]} />
      </div>
      <ApiState state={state} skeletonRows={3}>
        {(items) => items.length ? (
          <ul className="space-y-3">
            {items.map((c) => (
              <li key={c.id} className={cn("flex gap-2.5", c.parent_id && "ml-6")}>
                <Avatar member={c.author} size={30} />
                <div className="min-w-0 flex-1 rounded-lg bg-subtle px-3 py-2">
                  <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted"><span className="text-sm font-semibold text-navy">{c.author?.display_name ?? "Thành viên"}</span>{shortDateTime(c.created_at)} · v{c.version_no}{c.page ? ` · trang ${c.page}` : ""}</p>
                  <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-text">{c.body}</p>
                  <button type="button" className="mt-1 text-xs font-semibold text-primary hover:underline" onClick={() => setReplyTo(c)}>Trả lời</button>
                </div>
              </li>
            ))}
          </ul>
        ) : <p className="py-4 text-center text-sm text-muted">Chưa có bình luận cho {onlyThis ? `phiên bản v${d.viewing.version_no}` : "tài liệu này"}.</p>}
      </ApiState>
      <form onSubmit={submit} className="space-y-2 border-t border-border pt-3">
        {replyTo ? <p className="flex items-center justify-between rounded bg-primary-soft px-2 py-1 text-xs text-primary">Trả lời {replyTo.author?.display_name}<button type="button" className="font-semibold underline" onClick={() => setReplyTo(null)}>Bỏ</button></p> : null}
        <label className="sr-only" htmlFor="cmt-body">Nội dung bình luận</label>
        <Textarea id="cmt-body" rows={3} value={body} onChange={(e) => setBody(e.target.value)} placeholder={`Bình luận cho phiên bản v${d.viewing.version_no}…`} />
        <div className="flex items-center gap-2">
          <label className="text-xs text-muted" htmlFor="cmt-page">Trang</label>
          <input id="cmt-page" type="number" min={1} value={pageNo} onChange={(e) => setPageNo(e.target.value)} className="h-9 w-16 rounded border border-border px-2 text-sm" />
          <Button type="submit" variant="primary" size="sm" className="ml-auto" loading={send.pending} disabledReason={!body.trim() ? "Nhập nội dung bình luận" : null}>Gửi</Button>
        </div>
      </form>
    </div>
  );
}

function SharePanel({ d, reload, copyLink, copying }: { d: DocDetail; reload: () => void; copyLink: () => void; copying: boolean }) {
  const [permOpen, setPermOpen] = React.useState(false);
  const [convOpen, setConvOpen] = React.useState(false);
  const [extOpen, setExtOpen] = React.useState(false);
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border p-3">
        <p className="flex items-center gap-2 text-sm font-semibold text-navy">{d.share.restricted ? <Lock className="h-4 w-4" aria-hidden /> : <Globe2 className="h-4 w-4" aria-hidden />}Chia sẻ ({d.share.restricted ? "bị hạn chế" : d.document.visibility_label.toLowerCase()})</p>
        <p className="mt-1 text-sm text-muted">{d.share.text}</p>
        {d.share.principals.length ? (
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {d.share.principals.map((p, i) => <li key={i} className="inline-flex items-center gap-1 rounded-full bg-subtle px-2 py-0.5 text-xs text-navy"><Users className="h-3 w-3" aria-hidden />{p.label}</li>)}
          </ul>
        ) : null}
        <div className="mt-3 flex justify-end">
          <Button variant="secondary" size="sm" disabledReason={d.reasons.manage} onClick={() => setPermOpen(true)}>Quản lý quyền</Button>
        </div>
      </div>
      <div className="space-y-2">
        <Button className="w-full" icon={<MessageSquare className="h-4 w-4" />} onClick={() => setConvOpen(true)}>Chia sẻ vào hội thoại</Button>
        <Button className="w-full" icon={<Copy className="h-4 w-4" />} loading={copying} onClick={copyLink}>Sao chép liên kết nội bộ</Button>
        <Button className="w-full" icon={<Globe2 className="h-4 w-4" />} disabledReason={d.share.can_share_external ? null : d.reasons.external ?? "Chỉ người quản lý tài liệu được chia sẻ ra ngoài"} onClick={() => setExtOpen(true)}>Chia sẻ ra ngoài</Button>
        <p className="text-xs text-muted">Liên kết nội bộ yêu cầu đăng nhập và quyền đọc. Thu hồi quyền có hiệu lực ở lần truy cập mới; không thu hồi được bản đã tải về.</p>
      </div>
      {d.access.manage ? <ShareLinksList docId={d.document.id} /> : null}
      <PermissionsModal open={permOpen} onClose={() => setPermOpen(false)} docId={d.document.id} onSaved={reload} />
      <ShareToConversationModal open={convOpen} onClose={() => setConvOpen(false)} d={d} onDone={reload} />
      <ExternalShareModal open={extOpen} onClose={() => setExtOpen(false)} docId={d.document.id} onDone={reload} />
    </div>
  );
}

function ShareLinksList({ docId }: { docId: string }) {
  const state = useApi<{ id: string; scope: string; audience: string | null; expires_at: string | null; created_by: MemberLite | null; created_at: string; revoked_at: string | null; access_count: number; active: boolean }[]>(`/documents/${docId}/share-links`);
  const toast = useToast();
  const revoke = useAction(async (key: string, linkId: string) => api.post(`/documents/${docId}/share-links/${linkId}/revoke`, {}, key));
  return (
    <div>
      <h3 className="mb-1 text-sm font-semibold text-navy">Liên kết đã tạo</h3>
      <ApiState state={state} skeletonRows={2}>
        {(rows) => rows.length ? (
          <ul className="space-y-1.5 text-xs">
            {rows.map((l) => (
              <li key={l.id} className="flex items-center gap-2 rounded border border-border px-2 py-1.5">
                {l.scope === "external" ? <Globe2 className="h-3.5 w-3.5 text-warning" aria-hidden /> : <Link2 className="h-3.5 w-3.5 text-primary" aria-hidden />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-navy">{l.scope === "external" ? `Ra ngoài: ${l.audience}` : "Nội bộ"} · {l.access_count} lượt mở</span>
                  <span className="block text-muted">{l.created_by?.display_name} · {dmy(l.created_at)}{l.expires_at ? ` · hạn ${dmy(l.expires_at)}` : ""}{l.revoked_at ? " · đã thu hồi" : !l.active ? " · hết hạn" : ""}</span>
                </span>
                {l.active ? <Button size="sm" variant="ghost" aria-label="Thu hồi liên kết" loading={revoke.pending} onClick={async () => { if (await revoke.run(l.id)) { toast.push({ tone: "success", title: "Đã thu hồi liên kết" }); state.reload(); } }}><Trash2 className="h-3.5 w-3.5" /></Button> : null}
              </li>
            ))}
          </ul>
        ) : <p className="text-xs text-muted">Chưa có liên kết chia sẻ.</p>}
      </ApiState>
    </div>
  );
}

interface Grant { principal_type: string; principal_id: string | null; label: string; can_read: boolean; can_edit: boolean; can_download: boolean; can_manage: boolean }
interface PermData { version: number; visibility: string; owner: MemberLite | null; grants: (Grant & { id: string; granted_by: MemberLite | null; granted_at: string })[]; history: (Grant & { id: string; revoked_at: string; revoked_by: MemberLite | null })[] }
const PT_LABEL: Record<string, string> = { member: "Thành viên", department: "Phòng ban", conversation: "Hội thoại", project: "Dự án", company: "Toàn công ty" };

function PermissionsModal({ open, onClose, docId, onSaved }: { open: boolean; onClose: () => void; docId: string; onSaved: () => void }) {
  const state = useApi<PermData>(open ? `/documents/${docId}/permissions` : null);
  const ref = useApi<{ departments: { id: string; name: string }[]; projects: { id: string; name: string }[] }>(open ? "/reference" : null);
  const convs = useConversationOptions(open);
  const toast = useToast();
  const { canAny } = useSession();
  const [grants, setGrants] = React.useState<Grant[]>([]);
  const [visibility, setVisibility] = React.useState("restricted");
  const [reason, setReason] = React.useState("");
  const [addType, setAddType] = React.useState("member");
  const [addId, setAddId] = React.useState("");
  const [addMember, setAddMember] = React.useState<MemberLite[]>([]);
  React.useEffect(() => {
    if (state.data) { setGrants(state.data.grants.map((g) => ({ principal_type: g.principal_type, principal_id: g.principal_id, label: g.label, can_read: g.can_read, can_edit: g.can_edit, can_download: g.can_download, can_manage: g.can_manage }))); setVisibility(state.data.visibility); setReason(""); }
  }, [state.data]);
  const save = useAction(async (key: string) => api.put(`/documents/${docId}/permissions`, { visibility, grants: grants.map(({ label: _l, ...g }) => g), expected_version: state.data!.version, reason: reason.trim() || undefined }, key));
  const submit = async () => {
    const r = await save.run();
    if (r) { toast.push({ tone: "success", title: "Đã lưu quyền tài liệu", detail: "Thu hồi có hiệu lực ở lần truy cập mới" }); onSaved(); onClose(); }
    else if (save.error?.code === "VERSION_CONFLICT") state.reload();
  };
  const add = () => {
    let id: string | null = null;
    let label = "";
    if (addType === "member") { id = addMember[0]?.id ?? null; label = addMember[0]?.full_name ?? ""; }
    else if (addType === "company") { id = null; label = "Toàn công ty"; }
    else {
      id = addId || null;
      label = addType === "department" ? ref.data?.departments.find((x) => x.id === id)?.name ?? "" : addType === "project" ? ref.data?.projects.find((x) => x.id === id)?.name ?? "" : convs.items.find((x) => x.id === id)?.name ?? "";
    }
    if (addType !== "company" && !id) return;
    if (grants.some((g) => g.principal_type === addType && g.principal_id === id)) return;
    setGrants((gs) => [...gs, { principal_type: addType, principal_id: id, label, can_read: true, can_edit: false, can_download: true, can_manage: false }]);
    setAddId(""); setAddMember([]);
  };
  const patch = (i: number, p: Partial<Grant>) => setGrants((gs) => gs.map((g, j) => (j === i ? { ...g, ...p } : g)));
  const changed = state.data ? JSON.stringify({ v: visibility, g: grants }) !== JSON.stringify({ v: state.data.visibility, g: state.data.grants.map((g) => ({ principal_type: g.principal_type, principal_id: g.principal_id, label: g.label, can_read: g.can_read, can_edit: g.can_edit, can_download: g.can_download, can_manage: g.can_manage })) }) : false;
  return (
    <Modal open={open} onClose={onClose} title="Quản lý quyền tài liệu" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={save.pending} disabledReason={!state.data ? "Đang tải quyền" : !changed ? "Chưa có thay đổi" : null} onClick={submit}>Lưu quyền</Button></>}>
      <ApiState state={state} skeletonRows={4}>
        {(p) => (
          <div className="space-y-4">
            <Field label="Phạm vi xem" htmlFor="perm-vis">
              <Select id="perm-vis" value={visibility} onChange={(e) => setVisibility(e.target.value)}>
                <option value="restricted">Bị hạn chế (chỉ người, nhóm được cấp)</option>
                <option value="department">Phòng ban của tài liệu</option>
                <option value="company" disabled={p.visibility !== "company" && !canAny("feed.post_company", "announcement.manage")}>Toàn công ty{p.visibility !== "company" && !canAny("feed.post_company", "announcement.manage") ? " (cần quyền đăng toàn công ty)" : ""}</option>
              </Select>
            </Field>
            <div>
              <p className="mb-2 text-sm font-semibold text-navy">Chủ sở hữu: {p.owner?.full_name ?? "N/A"} (toàn quyền)</p>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px] text-sm">
                  <caption className="sr-only">Quyền được cấp</caption>
                  <thead><tr className="bg-table-head text-left text-xs text-muted"><th className="px-2 py-1.5">Đối tượng</th><th className="px-2">Đọc</th><th className="px-2">Sửa</th><th className="px-2">Tải</th><th className="px-2">Quản lý</th><th className="px-2"><span className="sr-only">Xoá</span></th></tr></thead>
                  <tbody>
                    {grants.map((g, i) => (
                      <tr key={`${g.principal_type}:${g.principal_id}`} className="border-b border-border">
                        <td className="px-2 py-1.5"><span className="block font-medium text-navy">{g.label}</span><span className="text-xs text-muted">{PT_LABEL[g.principal_type]}</span></td>
                        <td className="px-2"><input type="checkbox" aria-label={`Đọc: ${g.label}`} checked={g.can_read} onChange={(e) => patch(i, { can_read: e.target.checked, ...(e.target.checked ? {} : { can_edit: false, can_download: false, can_manage: false }) })} className="h-4 w-4" /></td>
                        <td className="px-2"><input type="checkbox" aria-label={`Sửa: ${g.label}`} checked={g.can_edit} onChange={(e) => patch(i, { can_edit: e.target.checked, ...(e.target.checked ? { can_read: true } : {}) })} className="h-4 w-4" /></td>
                        <td className="px-2"><input type="checkbox" aria-label={`Tải: ${g.label}`} checked={g.can_download} onChange={(e) => patch(i, { can_download: e.target.checked, ...(e.target.checked ? { can_read: true } : {}) })} className="h-4 w-4" /></td>
                        <td className="px-2"><input type="checkbox" aria-label={`Quản lý: ${g.label}`} disabled={g.principal_type !== "member"} title={g.principal_type !== "member" ? "Chỉ cấp quyền quản lý cho từng thành viên" : undefined} checked={g.can_manage} onChange={(e) => patch(i, { can_manage: e.target.checked, ...(e.target.checked ? { can_read: true, can_edit: true, can_download: true } : {}) })} className="h-4 w-4" /></td>
                        <td className="px-2 text-right"><button type="button" className="rounded p-1.5 text-muted hover:bg-danger-soft hover:text-danger" aria-label={`Thu hồi quyền của ${g.label}`} onClick={() => setGrants((gs) => gs.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></button></td>
                      </tr>
                    ))}
                    {!grants.length ? <tr><td colSpan={6} className="px-2 py-3 text-center text-muted">Chưa cấp quyền cho ai ngoài chủ sở hữu.</td></tr> : null}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="rounded-lg border border-border p-3">
              <p className="mb-2 text-sm font-semibold text-navy">Thêm quyền</p>
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Loại" htmlFor="add-type" className="w-36">
                  <Select id="add-type" value={addType} onChange={(e) => { setAddType(e.target.value); setAddId(""); }}>
                    {Object.entries(PT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </Select>
                </Field>
                <div className="min-w-[220px] flex-1">
                  {addType === "member" ? <MemberPicker label="Thành viên" value={addMember} onChange={setAddMember} /> : addType === "company" ? <p className="pb-2 text-sm text-muted">Mọi nhân viên (không gồm khách)</p> : (
                    <Field label={PT_LABEL[addType]} htmlFor="add-id">
                      <Select id="add-id" value={addId} onChange={(e) => setAddId(e.target.value)}>
                        <option value="">Chọn…</option>
                        {addType === "department" ? ref.data?.departments.map((x) => <option key={x.id} value={x.id}>{x.name}</option>) : null}
                        {addType === "project" ? ref.data?.projects.map((x) => <option key={x.id} value={x.id}>{x.name}</option>) : null}
                        {addType === "conversation" ? convs.items.map((x) => <option key={x.id} value={x.id}>{x.name}</option>) : null}
                      </Select>
                    </Field>
                  )}
                  {addType === "conversation" && convs.error ? <p className="mt-1 text-xs text-danger">Chưa tải được danh sách hội thoại: {convs.error}</p> : null}
                </div>
                <Button icon={<Plus className="h-4 w-4" />} disabledReason={addType === "member" ? (addMember.length ? null : "Chọn thành viên") : addType === "company" ? null : addId ? null : "Chọn đối tượng"} onClick={add}>Thêm</Button>
              </div>
            </div>
            <Field label="Lý do thay đổi (ghi nhật ký)" htmlFor="perm-reason"><Input id="perm-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ví dụ: Chia sẻ cho nhóm dự án Tết" /></Field>
            {p.history.length ? (
              <details className="text-xs text-muted">
                <summary className="cursor-pointer font-semibold text-navy">Lịch sử thu hồi ({p.history.length})</summary>
                <ul className="mt-1 space-y-0.5">{p.history.map((h) => <li key={h.id}>{h.label} · thu hồi {shortDateTime(h.revoked_at)}{h.revoked_by ? ` bởi ${h.revoked_by.display_name}` : ""}</li>)}</ul>
              </details>
            ) : null}
          </div>
        )}
      </ApiState>
    </Modal>
  );
}

function ShareToConversationModal({ open, onClose, d, onDone }: { open: boolean; onClose: () => void; d: DocDetail; onDone: () => void }) {
  const convs = useConversationOptions(open);
  const toast = useToast();
  const [conv, setConv] = React.useState("");
  const [note, setNote] = React.useState("");
  const [allowDl, setAllowDl] = React.useState(true);
  const share = useAction(async (key: string) => api.post<{ notice: string; conversation_id: string }>(`/documents/${d.document.id}/share-to-conversation`, { conversation_id: conv, note: note.trim() || undefined, allow_download: allowDl }, key));
  const submit = async () => {
    const r = await share.run();
    if (r) { toast.push({ tone: "success", title: "Đã gửi thẻ tài liệu vào hội thoại", detail: r.data.notice }); setConv(""); setNote(""); onDone(); onClose(); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Chia sẻ vào hội thoại" size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={share.pending} disabledReason={!conv ? "Chọn hội thoại" : null} onClick={submit}>Gửi thẻ tài liệu</Button></>}>
      <div className="space-y-3">
        {d.access.manage ? <Notice tone="info">Bạn quản lý tài liệu này: thành viên hội thoại sẽ được cấp quyền đọc{allowDl ? " và tải xuống" : ""}.</Notice> : <Notice tone="warning">Bạn không quản lý tài liệu này nên không cấp thêm quyền. Thành viên chưa có quyền sẽ thấy thẻ “không có quyền xem”.</Notice>}
        <Field label="Hội thoại" htmlFor="stc-conv" required error={convs.error ? `Chưa tải được danh sách hội thoại: ${convs.error}` : null}>
          <Select id="stc-conv" value={conv} onChange={(e) => setConv(e.target.value)}>
            <option value="">{convs.loading ? "Đang tải…" : "Chọn hội thoại"}</option>
            {convs.items.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="Lời nhắn kèm" htmlFor="stc-note"><Textarea id="stc-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        {d.access.manage ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={allowDl} onChange={(e) => setAllowDl(e.target.checked)} className="h-4 w-4" />Cho phép tải xuống</label> : null}
      </div>
    </Modal>
  );
}

function ExternalShareModal({ open, onClose, docId, onDone }: { open: boolean; onClose: () => void; docId: string; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = React.useState({ audience: "", expires: "", reason: "" });
  const [result, setResult] = React.useState<string | null>(null);
  const create = useAction(async (key: string) => api.post<{ url: string }>(`/documents/${docId}/share-links`, { scope: "external", audience: f.audience.trim(), expires_at: f.expires ? new Date(`${f.expires}T23:59:00+07:00`).toISOString() : undefined, reason: f.reason.trim() }, key));
  const submit = async () => {
    const r = await create.run();
    if (r) { setResult(`${window.location.origin}${r.data.url}`); toast.push({ tone: "success", title: "Đã tạo liên kết ra ngoài", detail: "Đã ghi nhật ký" }); onDone(); }
  };
  return (
    <Modal open={open} onClose={() => { setResult(null); onClose(); }} title="Chia sẻ ra ngoài doanh nghiệp" size="sm" footer={result ? <Button onClick={() => { setResult(null); onClose(); }}>Đóng</Button> : <><Button onClick={onClose}>Huỷ</Button><Button variant="warning" loading={create.pending} disabledReason={!f.audience.includes("@") ? "Nhập email người nhận" : !f.expires ? "Chọn hạn dùng" : f.reason.trim().length < 5 ? "Nhập lý do" : null} onClick={submit}>Tạo liên kết</Button></>}>
      {result ? (
        <div className="space-y-2"><Notice tone="warning">Liên kết chỉ hiển thị một lần. Hãy gửi trực tiếp cho người nhận.</Notice><Input readOnly value={result} aria-label="Liên kết ra ngoài" onFocus={(e) => e.currentTarget.select()} /></div>
      ) : (
        <div className="space-y-3">
          <Notice tone="warning">Chia sẻ ra ngoài cần đối tượng, hạn dùng và được ghi nhật ký.</Notice>
          <Field label="Email người nhận" htmlFor="ext-aud" required><Input id="ext-aud" type="email" value={f.audience} onChange={(e) => setF({ ...f, audience: e.target.value })} /></Field>
          <Field label="Hạn dùng (tối đa 30 ngày)" htmlFor="ext-exp" required><Input id="ext-exp" type="date" value={f.expires} onChange={(e) => setF({ ...f, expires: e.target.value })} /></Field>
          <Field label="Lý do" htmlFor="ext-reason" required><Textarea id="ext-reason" rows={2} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
        </div>
      )}
    </Modal>
  );
}
