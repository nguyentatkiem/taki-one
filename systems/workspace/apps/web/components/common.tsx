"use client";
/**
 * Component dùng chung của TAKI WORKSPACE: ảnh đại diện, nhãn người, trạng thái, chọn người, tệp đính kèm (xem trước/tải theo quyền),
 * hàng đợi tải lên từng phần (tạm dừng, tiếp tục, thử lại), thẻ tương tác trong chat, xác thực lại.
 */
import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle, Ban, Calendar, Check, CheckCircle2, Clock, Download, Eye, File, FileArchive, FileImage, FileSpreadsheet, FileText, FileVideo, Flag, Loader2, Lock, MapPin, Music,
  Pause, Play, RotateCcw, Search, ShieldAlert, ShieldCheck, Upload, User, Users, X
} from "lucide-react";
import { Button, Field, Input, Modal, StatusBadge, cn, useToast } from "@taki/design-system";
import { initials } from "@taki/domain";
import { api, ApiError, newIdempotencyKey, useAction } from "@/lib/api";
import { useSession } from "@/lib/session";
import { fileSize, timeOf, dmy } from "@/lib/format";

export interface MemberLite {
  id: string;
  display_name: string;
  full_name: string;
  title?: string | null;
  department_name?: string | null;
  avatar_color?: string | null;
  avatar_url?: string | null;
  kind?: "employee" | "guest";
  status?: string;
  presence?: string;
  online?: boolean;
}

// ---------------------------------------------------------------- Người

export function Avatar({ member, size = 36, ring, showPresence }: { member: Partial<MemberLite> & { display_name?: string; full_name?: string } | null | undefined; size?: number; ring?: boolean; showPresence?: boolean }) {
  const name = member?.full_name ?? member?.display_name ?? "?";
  const color = member?.avatar_color ?? "#5d6b82";
  const off = member?.status === "offboarded";
  return (
    <span className="relative inline-block shrink-0" style={{ width: size, height: size }}>
      {member?.avatar_url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={member.avatar_url} alt="" className={cn("h-full w-full rounded-full object-cover", ring && "ring-2 ring-white")} />
      ) : (
        <span aria-hidden className={cn("grid h-full w-full place-items-center rounded-full font-bold text-white", ring && "ring-2 ring-white/80", off && "opacity-50")} style={{ background: color, fontSize: Math.max(10, Math.round(size * 0.38)) }}>
          {initials(name)}
        </span>
      )}
      {showPresence ? <PresenceDot member={member} className="absolute -bottom-0.5 -right-0.5" /> : null}
    </span>
  );
}

const PRESENCE: Record<string, { label: string; cls: string }> = {
  online: { label: "Đang hoạt động", cls: "bg-success" },
  away: { label: "Tạm vắng", cls: "bg-warning" },
  busy: { label: "Đang bận", cls: "bg-danger" },
  in_meeting: { label: "Đang họp", cls: "bg-danger" },
  focus: { label: "Tập trung", cls: "bg-purple" },
  offline: { label: "Ngoại tuyến", cls: "bg-border-strong" }
};

export function presenceOf(m: Partial<MemberLite> | null | undefined): { label: string; cls: string } {
  if (!m) return PRESENCE.offline;
  if (m.status === "offboarded") return { label: "Đã nghỉ việc", cls: "bg-border-strong" };
  const p = m.presence && m.presence !== "offline" ? m.presence : m.online ? "online" : "offline";
  return PRESENCE[p] ?? PRESENCE.offline;
}

export function PresenceDot({ member, className }: { member: Partial<MemberLite> | null | undefined; className?: string }) {
  const p = presenceOf(member);
  return <span className={cn("inline-block h-3 w-3 rounded-full border-2 border-white", p.cls, className)} title={p.label} aria-label={p.label} role="img" />;
}

export function PersonLabel({ member, sub, size = 32, href }: { member: MemberLite | null | undefined; sub?: React.ReactNode; size?: number; href?: string }) {
  if (!member) return <span className="text-sm text-muted">Chưa xác định</span>;
  const body = (
    <span className="flex min-w-0 items-center gap-2">
      <Avatar member={member} size={size} />
      <span className="min-w-0">
        <span className="block truncate text-sm font-semibold text-navy">
          {member.display_name}
          {member.kind === "guest" ? <span className="ml-1.5 rounded bg-warning-soft px-1.5 py-0.5 text-[10px] font-bold text-warning">Khách</span> : null}
          {member.status === "offboarded" ? <span className="ml-1.5 rounded bg-subtle px-1.5 py-0.5 text-[10px] font-semibold text-muted">Đã nghỉ</span> : null}
        </span>
        {sub !== undefined ? <span className="block truncate text-xs text-muted">{sub}</span> : member.title ? <span className="block truncate text-xs text-muted">{member.title}</span> : null}
      </span>
    </span>
  );
  return href ? <Link href={href} className="min-w-0 hover:underline">{body}</Link> : body;
}

export function AvatarStack({ members, max = 4, size = 26 }: { members: (MemberLite | null)[]; max?: number; size?: number }) {
  const list = members.filter(Boolean) as MemberLite[];
  return (
    <span className="flex items-center">
      {list.slice(0, max).map((m, i) => (
        <span key={m.id} className={i ? "-ml-2" : ""}><Avatar member={m} size={size} ring /></span>
      ))}
      {list.length > max ? <span className="-ml-2 grid place-items-center rounded-full bg-subtle text-[11px] font-bold text-muted ring-2 ring-white" style={{ width: size, height: size }}>+{list.length - max}</span> : null}
    </span>
  );
}

/** Bộ chọn người: tìm theo tên có dấu/không dấu. scope="conversation:<id>" giới hạn trong hội thoại. */
export function MemberPicker({ value, onChange, multiple, scope, placeholder = "Tìm theo tên, email…", exclude = [], label, id, invalid, includeGuests }: { value: MemberLite[]; onChange: (v: MemberLite[]) => void; multiple?: boolean; scope?: string; placeholder?: string; exclude?: string[]; label?: string; id?: string; invalid?: boolean; includeGuests?: boolean }) {
  const [q, setQ] = React.useState("");
  const [open, setOpen] = React.useState(false);
  const [items, setItems] = React.useState<MemberLite[]>([]);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      api.get<MemberLite[]>(`/members/picker?q=${encodeURIComponent(q)}${scope ? `&scope=${encodeURIComponent(scope)}` : ""}${includeGuests ? "&include_guests=1" : ""}`).then((r) => setItems(r.data)).catch(() => setItems([]));
    }, 180);
    return () => clearTimeout(t);
  }, [q, open, scope, includeGuests]);
  React.useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  const chosen = new Set(value.map((v) => v.id));
  const pick = (m: MemberLite) => {
    if (multiple) onChange(chosen.has(m.id) ? value.filter((v) => v.id !== m.id) : [...value, m]);
    else {
      onChange([m]);
      setOpen(false);
      setQ("");
    }
  };
  return (
    <div ref={ref} className="relative">
      <div className={cn("flex min-h-10 flex-wrap items-center gap-1.5 rounded-md border bg-surface px-2 py-1.5", invalid ? "border-danger" : "border-border-strong", "focus-within:border-primary")}>
        {value.map((m) => (
          <span key={m.id} className="inline-flex items-center gap-1.5 rounded-full bg-primary-soft py-0.5 pl-0.5 pr-2 text-[13px] text-navy">
            <Avatar member={m} size={22} />
            {m.display_name}
            <button type="button" onClick={() => onChange(value.filter((v) => v.id !== m.id))} aria-label={`Bỏ ${m.display_name}`} className="rounded-full p-0.5 hover:bg-white"><X className="h-3 w-3" /></button>
          </span>
        ))}
        {multiple || !value.length ? (
          <input id={id} aria-label={label ?? placeholder} value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} placeholder={value.length ? "" : placeholder} className="min-w-[120px] flex-1 bg-transparent px-1 text-sm outline-none" />
        ) : (
          <button type="button" onClick={() => { onChange([]); setOpen(true); }} className="ml-auto text-xs text-primary">Đổi</button>
        )}
      </div>
      {open ? (
        <ul role="listbox" className="absolute left-0 right-0 top-full z-50 mt-1 max-h-64 overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-lg">
          {items.filter((m) => !exclude.includes(m.id)).length ? (
            items.filter((m) => !exclude.includes(m.id)).map((m) => (
              <li key={m.id} role="option" aria-selected={chosen.has(m.id)}>
                <button type="button" onClick={() => pick(m)} className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left hover:bg-subtle">
                  <PersonLabel member={m} sub={[m.title, m.department_name].filter(Boolean).join(" · ")} size={28} />
                  {chosen.has(m.id) ? <Check className="h-4 w-4 text-primary" aria-hidden /> : null}
                </button>
              </li>
            ))
          ) : (
            <li className="px-3 py-2 text-sm text-muted">Không tìm thấy người phù hợp trong phạm vi được phép</li>
          )}
        </ul>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- Trạng thái

const TONE_BY_STATUS: Record<string, "neutral" | "info" | "success" | "warning" | "danger" | "pending"> = {
  draft: "neutral", assigned: "info", accepted: "info", in_progress: "info", review: "warning", done: "success", blocked: "danger", cancelled: "neutral", declined: "danger",
  pending: "warning", approved: "success", rejected: "danger", changes_requested: "warning", withdrawn: "neutral", superseded: "neutral",
  scheduled: "info", live: "danger", ended: "neutral", ready: "success", scanning: "warning", uploading: "info", failed: "danger", revoked: "neutral"
};

export function StatusPill({ status, label, tone }: { status: string; label: string; tone?: "neutral" | "info" | "success" | "warning" | "danger" | "pending" }) {
  const t = tone ?? TONE_BY_STATUS[status] ?? "neutral";
  return <StatusBadge tone={t === "pending" ? "pending" : t}>{label}</StatusBadge>;
}

export function EmptyHint({ icon, title, description, action }: { icon?: React.ReactNode; title: string; description?: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      {icon ? <span className="grid h-12 w-12 place-items-center rounded-full bg-primary-soft text-primary">{icon}</span> : null}
      <p className="font-semibold text-navy">{title}</p>
      {description ? <p className="max-w-sm text-sm text-muted">{description}</p> : null}
      {action}
    </div>
  );
}

// ---------------------------------------------------------------- Tệp

export interface FileViewDto {
  id: string;
  name: string;
  mime: string;
  size_bytes: number;
  ext: string;
  status: "uploading" | "scanning" | "ready" | "blocked" | "failed" | "revoked";
  blocked_reason: string | null;
  preview_kind: "image" | "pdf" | "audio" | "video" | "text" | "none";
  thumbnail_color: string | null;
  duration_seconds: number | null;
  owner: MemberLite | null;
  created_at: string;
  can_preview: boolean;
  can_download: boolean;
  conversation_id?: string | null;
}

export function FileTypeIcon({ ext, className }: { ext: string; className?: string }) {
  const e = ext.toLowerCase();
  const map: [RegExp, React.ComponentType<{ className?: string }>, string][] = [
    [/^pdf$/, FileText, "bg-danger text-white"],
    [/^(png|jpe?g|gif|webp|svg)$/, FileImage, "bg-cyan text-white"],
    [/^(xls|xlsx|csv)$/, FileSpreadsheet, "bg-success text-white"],
    [/^(doc|docx|txt|md)$/, FileText, "bg-primary text-white"],
    [/^(mp4|mov|webm)$/, FileVideo, "bg-purple text-white"],
    [/^(mp3|m4a|wav|ogg)$/, Music, "bg-purple text-white"],
    [/^(zip|rar|7z)$/, FileArchive, "bg-warning text-white"]
  ];
  const hit = map.find(([re]) => re.test(e));
  const Icon = hit?.[1] ?? File;
  return (
    <span className={cn("grid h-10 w-10 shrink-0 place-items-center rounded-md", hit?.[2] ?? "bg-subtle text-muted", className)} aria-hidden>
      {e === "pdf" ? <span className="text-[10px] font-extrabold">PDF</span> : <Icon className="h-5 w-5" />}
    </span>
  );
}

export const FILE_STATUS: Record<string, { label: string; tone: "info" | "warning" | "success" | "danger" | "neutral" }> = {
  uploading: { label: "Đang tải", tone: "info" },
  scanning: { label: "Đang kiểm tra", tone: "warning" },
  ready: { label: "Sẵn sàng", tone: "success" },
  blocked: { label: "Bị chặn", tone: "danger" },
  failed: { label: "Thất bại", tone: "danger" },
  revoked: { label: "Đã thu hồi", tone: "neutral" }
};

/** Mở URL ngắn hạn do server cấp (quyền kiểm tra lại khi tạo và khi dùng). */
export async function openFile(fileId: string, purpose: "preview" | "download") {
  const r = await api.post<{ url: string }>(`/files/${fileId}/link`, { purpose }, newIdempotencyKey("link"));
  if (purpose === "download") {
    const a = document.createElement("a");
    a.href = r.data.url;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  } else window.open(r.data.url, "_blank", "noopener");
  return r.data.url;
}

export function FileChip({ file, compact, onRemove }: { file: FileViewDto; compact?: boolean; onRemove?: () => void }) {
  const toast = useToast();
  const st = FILE_STATUS[file.status];
  const act = async (p: "preview" | "download") => {
    try {
      await openFile(file.id, p);
    } catch (e) {
      toast.push({ tone: "danger", title: (e as ApiError).message });
    }
  };
  return (
    <div className={cn("flex min-w-0 items-center gap-3 rounded-lg border border-border bg-surface", compact ? "p-2" : "p-2.5")}>
      <FileTypeIcon ext={file.ext} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-navy" title={file.name}>{file.name}</p>
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
          <span>{fileSize(file.size_bytes)}</span>
          <span>· {file.ext.toUpperCase() || "Tệp"}</span>
          {file.status !== "ready" ? <span className={cn("font-semibold", st?.tone === "danger" ? "text-danger" : st?.tone === "warning" ? "text-warning" : "text-muted")}>· {st?.label}</span> : null}
        </p>
        {file.status === "blocked" && file.blocked_reason ? <p className="mt-0.5 text-xs text-danger">{file.blocked_reason}</p> : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {file.can_preview && file.preview_kind !== "none" ? <button type="button" onClick={() => act("preview")} className="rounded-md p-2 text-muted hover:bg-subtle hover:text-primary" aria-label={`Xem nhanh ${file.name}`}><Eye className="h-4 w-4" /></button> : null}
        {file.can_download ? <button type="button" onClick={() => act("download")} className="rounded-md p-2 text-muted hover:bg-subtle hover:text-primary" aria-label={`Tải ${file.name}`}><Download className="h-4 w-4" /></button> : null}
        {file.status === "blocked" ? <ShieldAlert className="h-4 w-4 text-danger" aria-label="Tệp bị chặn, không tải được" /> : null}
        {file.status === "scanning" ? <Loader2 className="h-4 w-4 animate-spin text-warning" aria-label="Đang kiểm tra an toàn" /> : null}
        {onRemove ? <button type="button" onClick={onRemove} className="rounded-md p-2 text-muted hover:bg-subtle" aria-label={`Bỏ ${file.name}`}><X className="h-4 w-4" /></button> : null}
      </div>
    </div>
  );
}

/** Tải danh sách tệp theo id (bỏ qua tệp không có quyền). */
export function useFiles(ids: string[]) {
  const key = ids.join(",");
  const [files, setFiles] = React.useState<FileViewDto[]>([]);
  const [tick, setTick] = React.useState(0);
  React.useEffect(() => {
    if (!key) { setFiles([]); return; }
    api.get<FileViewDto[]>(`/files?ids=${key}`).then((r) => setFiles(r.data)).catch(() => setFiles([]));
  }, [key, tick]);
  return { files, reload: () => setTick((x) => x + 1) };
}

// ---------------------------------------------------------------- Tải lên từng phần

export interface UploadItem {
  key: string;
  name: string;
  size: number;
  progress: number;
  state: "hashing" | "uploading" | "paused" | "completing" | "scanning" | "ready" | "blocked" | "failed" | "error";
  error?: string;
  file_id?: string;
  upload_id?: string;
  file: File;
}

async function sha256Hex(f: File): Promise<string | null> {
  if (!globalThis.crypto?.subtle || f.size > 300 * 1024 * 1024) return null;
  const buf = await f.arrayBuffer();
  const h = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Hàng đợi tải lên: kéo thả/dán/chọn nhiều tệp, mỗi tệp tải từng phần, hiển thị tiến độ, tạm dừng/tiếp tục,
 * tự tiếp tục phần còn thiếu khi có mạng lại, xác minh mã kiểm tra khi hoàn tất. Tệp sẵn sàng khi server kiểm tra an toàn xong.
 */
export function useUploader(opts: { context_type: string; context_id?: string | null; conversation_id?: string | null; image_quality?: "original" | "optimized"; onDone?: (fileId: string, item: UploadItem) => void }) {
  const [items, setItems] = React.useState<UploadItem[]>([]);
  const paused = React.useRef(new Set<string>());
  const optsRef = React.useRef(opts);
  optsRef.current = opts;
  const patch = (key: string, p: Partial<UploadItem>) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...p } : x)));

  const run = React.useCallback(async (it: UploadItem) => {
    const o = optsRef.current;
    try {
      let uploadId = it.upload_id;
      let fileId = it.file_id;
      let checksum: string | null = null;
      if (!uploadId) {
        patch(it.key, { state: "hashing" });
        checksum = await sha256Hex(it.file);
        const r = await api.post<{ upload_id: string; file_id: string; chunk_size: number; total_chunks: number }>("/uploads", { name: it.name, mime: it.file.type || "application/octet-stream", size_bytes: it.size, context_type: o.context_type, context_id: o.context_id ?? null, conversation_id: o.conversation_id ?? null, image_quality: it.file.type.startsWith("image/") ? o.image_quality ?? "optimized" : null, checksum: checksum ? `sha256:${checksum}` : null }, newIdempotencyKey("upl"));
        uploadId = r.data.upload_id;
        fileId = r.data.file_id;
        patch(it.key, { upload_id: uploadId, file_id: fileId });
      }
      patch(it.key, { state: "uploading" });
      const st = await api.get<{ chunk_size: number; total_chunks: number; missing_chunks: number[]; received_chunks: number[] }>(`/uploads/${uploadId}`);
      const { chunk_size, total_chunks } = st.data;
      let done = total_chunks - st.data.missing_chunks.length;
      for (const i of st.data.missing_chunks) {
        if (paused.current.has(it.key)) { patch(it.key, { state: "paused" }); return; }
        const blob = it.file.slice(i * chunk_size, Math.min(it.size, (i + 1) * chunk_size));
        const res = await fetch(`/api/v1/uploads/${uploadId}/chunks/${i}`, { method: "PUT", body: blob, headers: { "content-type": "application/octet-stream" }, credentials: "same-origin" });
        if (!res.ok) {
          const b = await res.json().catch(() => null);
          throw new ApiError(res.status, b, res.headers.get("x-request-id"));
        }
        done++;
        patch(it.key, { progress: Math.round((done / total_chunks) * 100) });
      }
      patch(it.key, { state: "completing", progress: 100 });
      const c = await api.post<FileViewDto>(`/uploads/${uploadId}/complete`, { checksum: checksum ? `sha256:${checksum}` : null }, newIdempotencyKey("cmp"));
      patch(it.key, { state: c.data.status === "ready" ? "ready" : c.data.status === "blocked" ? "blocked" : "scanning" });
      o.onDone?.(fileId!, { ...it, file_id: fileId, upload_id: uploadId });
    } catch (e) {
      const err = e as ApiError;
      const offline = typeof navigator !== "undefined" && !navigator.onLine;
      patch(it.key, { state: offline ? "paused" : "error", error: offline ? "Mất mạng: sẽ tiếp tục khi có kết nối" : err?.message ?? "Tải lên thất bại" });
    }
  }, []);

  React.useEffect(() => {
    const resume = () => setItems((xs) => {
      for (const x of xs) if (x.state === "paused" && !paused.current.has(x.key)) void run(x);
      return xs;
    });
    window.addEventListener("online", resume);
    return () => window.removeEventListener("online", resume);
  }, [run]);

  const add = React.useCallback((files: FileList | File[]) => {
    const list = [...files].map((f) => ({ key: `${f.name}-${f.size}-${Math.random().toString(36).slice(2)}`, name: f.name, size: f.size, progress: 0, state: "hashing" as const, file: f }));
    setItems((xs) => [...xs, ...list]);
    for (const it of list) void run(it);
  }, [run]);
  const pause = (key: string) => { paused.current.add(key); };
  const resume = (key: string) => {
    paused.current.delete(key);
    const it = items.find((x) => x.key === key);
    if (it) void run(it);
  };
  const cancel = async (key: string) => {
    const it = items.find((x) => x.key === key);
    paused.current.add(key);
    if (it?.upload_id && !["ready", "scanning", "blocked"].includes(it.state)) await api.post(`/uploads/${it.upload_id}/abort`, {}, newIdempotencyKey("abt")).catch(() => undefined);
    setItems((xs) => xs.filter((x) => x.key !== key));
  };
  const markStatus = (fileId: string, status: string) => setItems((xs) => xs.map((x) => (x.file_id === fileId ? { ...x, state: status === "ready" ? "ready" : status === "blocked" ? "blocked" : x.state } : x)));
  const clearDone = () => setItems((xs) => xs.filter((x) => !["ready"].includes(x.state)));
  return { items, add, pause, resume, cancel, markStatus, clearDone, retry: resume };
}

export function UploadQueue({ uploader, title = "Hàng đợi tải lên" }: { uploader: ReturnType<typeof useUploader>; title?: string }) {
  if (!uploader.items.length) return null;
  const label: Record<UploadItem["state"], string> = { hashing: "Đang chuẩn bị", uploading: "Đang tải", paused: "Tạm dừng", completing: "Đang xác minh", scanning: "Đang kiểm tra", ready: "Sẵn sàng", blocked: "Bị chặn", failed: "Thất bại", error: "Lỗi" };
  return (
    <section aria-label={title} className="rounded-lg border border-border bg-surface p-3">
      <p className="mb-2 flex items-center gap-2 text-sm font-semibold text-navy"><Upload className="h-4 w-4" aria-hidden />{title} ({uploader.items.length})</p>
      <ul className="space-y-2">
        {uploader.items.map((it) => (
          <li key={it.key} className="flex items-center gap-3 text-sm">
            <FileTypeIcon ext={it.name.split(".").pop() ?? ""} className="h-8 w-8" />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium text-navy">{it.name} <span className="font-normal text-muted">({fileSize(it.size)})</span></p>
              {it.state === "uploading" || it.state === "paused" || it.state === "hashing" ? (
                <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-subtle" role="progressbar" aria-valuenow={it.progress} aria-valuemin={0} aria-valuemax={100} aria-label={`Tiến độ ${it.name}`}>
                  <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${it.progress}%` }} />
                </div>
              ) : null}
              {it.error ? <p className="text-xs text-danger">{it.error}</p> : null}
            </div>
            <span className={cn("shrink-0 text-xs font-semibold", it.state === "ready" ? "text-success" : it.state === "blocked" || it.state === "error" ? "text-danger" : it.state === "scanning" ? "text-warning" : "text-muted")}>
              {it.state === "uploading" ? `${it.progress}%` : label[it.state]}
            </span>
            {it.state === "uploading" ? <button type="button" onClick={() => uploader.pause(it.key)} className="rounded p-1 hover:bg-subtle" aria-label={`Tạm dừng ${it.name}`}><Pause className="h-4 w-4" /></button> : null}
            {it.state === "paused" || it.state === "error" ? <button type="button" onClick={() => uploader.resume(it.key)} className="rounded p-1 hover:bg-subtle" aria-label={`Tiếp tục ${it.name}`}>{it.state === "error" ? <RotateCcw className="h-4 w-4" /> : <Play className="h-4 w-4" />}</button> : null}
            <button type="button" onClick={() => uploader.cancel(it.key)} className="rounded p-1 hover:bg-subtle" aria-label={`Huỷ ${it.name}`}><X className="h-4 w-4" /></button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Vùng thả tệp (kéo thả hoặc dán ảnh từ clipboard). */
export function DropZone({ onFiles, children, className, disabled }: { onFiles: (f: File[]) => void; children: React.ReactNode; className?: string; disabled?: boolean }) {
  const [over, setOver] = React.useState(false);
  return (
    <div
      className={cn("relative", className)}
      onDragOver={(e) => { if (disabled) return; e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { if (disabled) return; e.preventDefault(); setOver(false); if (e.dataTransfer.files.length) onFiles([...e.dataTransfer.files]); }}
      onPaste={(e) => { if (disabled) return; const files = [...e.clipboardData.files]; if (files.length) { e.preventDefault(); onFiles(files); } }}
    >
      {children}
      {over ? <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center rounded-lg border-2 border-dashed border-primary bg-primary-soft/80 text-sm font-semibold text-primary">Thả tệp để gửi</div> : null}
    </div>
  );
}

// ---------------------------------------------------------------- Thẻ tương tác

export interface CardAction { key: string; label: string; tone: "primary" | "secondary" | "danger" | "success"; method: "POST" | "PATCH"; endpoint: string; body?: Record<string, unknown>; requires_reason?: boolean; href?: string; disabled_reason?: string | null }
export interface CardField { label: string; value: string; tone?: "danger" | "warning" | "success" | "muted"; icon?: string }
export interface CardDto {
  type: string;
  object_id: string;
  version: number;
  code: string | null;
  title: string;
  subtitle?: string | null;
  status: string;
  status_label: string;
  status_tone: "neutral" | "info" | "success" | "warning" | "danger" | "pending";
  owner?: MemberLite | null;
  fields: CardField[];
  progress?: { value: number; label: string } | null;
  options?: { id: string; label: string; votes: number | null; percent: number | null; mine: boolean }[] | null;
  notice?: string | null;
  actions: CardAction[];
  link: string;
  stale?: boolean;
  denied?: boolean;
}

const FIELD_ICON: Record<string, React.ComponentType<{ className?: string }>> = { calendar: Calendar, user: User, flag: Flag, clock: Clock, file: FileText, users: Users, map: MapPin, check: CheckCircle2 };
const CARD_TITLE: Record<string, string> = { task: "Công việc", meeting: "Cuộc họp", approval: "Phê duyệt", poll: "Khảo sát", document: "Tài liệu", announcement: "Thông báo", report: "Báo cáo" };

/**
 * Thẻ tương tác dùng chung trong chat/bảng tin: hiển thị trạng thái mới nhất từ bản ghi chính,
 * hành động gửi kèm expected_version; phiên bản lệch → yêu cầu tải lại; không còn quyền → thẻ ẩn nội dung.
 */
export function InteractiveCard({ card, onChanged, compact }: { card: CardDto; onChanged?: () => void; compact?: boolean }) {
  const toast = useToast();
  const [reasonFor, setReasonFor] = React.useState<CardAction | null>(null);
  const [reason, setReason] = React.useState("");
  const act = useAction(async (key: string, a: CardAction, why?: string) => {
    const body = { ...(a.body ?? {}), expected_version: card.version, ...(why ? { reason: why } : {}) };
    const r = a.method === "PATCH" ? await api.patch(a.endpoint, body, key) : await api.post(a.endpoint, body, key);
    return r;
  });
  if (card.denied) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-dashed border-border bg-subtle px-3 py-2.5 text-sm text-muted">
        <Lock className="h-4 w-4" aria-hidden />Thẻ {CARD_TITLE[card.type]?.toLowerCase() ?? ""}: bạn không còn quyền xem nội dung này.
      </div>
    );
  }
  const run = async (a: CardAction) => {
    if (a.href) { window.location.href = a.href; return; }
    if (a.requires_reason) { setReasonFor(a); setReason(""); return; }
    const r = await act.run(a);
    if (r) { toast.push({ tone: "success", title: `${a.label}: đã cập nhật` }); onChanged?.(); }
    else if (act.error?.code === "CARD_STALE" || act.error?.code === "VERSION_CONFLICT" || act.error?.code === "APPROVAL_STALE") onChanged?.();
  };
  const Icon = card.type === "task" ? CheckCircle2 : card.type === "meeting" ? Calendar : card.type === "approval" ? ShieldCheck : card.type === "poll" ? Users : FileText;
  return (
    <div className={cn("rounded-lg border border-border bg-surface shadow-card", compact ? "p-3" : "p-3.5")} data-card-type={card.type}>
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-md bg-primary-soft text-primary"><Icon className="h-[18px] w-[18px]" aria-hidden /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <Link href={card.link} className="min-w-0 font-semibold leading-snug text-navy hover:underline">{card.title}</Link>
            <StatusPill status={card.status} label={card.status_label} tone={card.status_tone} />
          </div>
          <p className="text-xs text-muted">{CARD_TITLE[card.type]}{card.code ? ` · ${card.code}` : ""}{card.subtitle ? ` · ${card.subtitle}` : ""}</p>
        </div>
      </div>
      {card.stale ? <p className="mt-2 flex items-center gap-1.5 rounded-md bg-warning-soft px-2 py-1 text-xs text-warning"><AlertTriangle className="h-3.5 w-3.5" aria-hidden />Thẻ đã có phiên bản mới; trạng thái bên dưới là mới nhất.</p> : null}
      {card.fields.length ? (
        <dl className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
          {card.fields.map((f) => {
            const FI = f.icon ? FIELD_ICON[f.icon] : null;
            return (
              <div key={f.label} className="flex min-w-0 max-w-full items-center gap-1.5">
                {FI ? <FI className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden /> : null}
                <dt className="shrink-0 text-muted">{f.label}:</dt>
                <dd className={cn("min-w-0 break-words font-medium", f.tone === "danger" ? "text-danger" : f.tone === "warning" ? "text-warning" : f.tone === "success" ? "text-success" : "text-text")}>{f.value}</dd>
              </div>
            );
          })}
        </dl>
      ) : null}
      {card.progress ? (
        <div className="mt-2.5 flex items-center gap-2">
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-subtle" role="progressbar" aria-valuenow={card.progress.value} aria-valuemin={0} aria-valuemax={100} aria-label={card.progress.label}>
            <div className="h-full rounded-full bg-primary" style={{ width: `${card.progress.value}%` }} />
          </div>
          <span className="text-xs font-semibold tabular-nums text-navy">{card.progress.value}%</span>
        </div>
      ) : null}
      {card.options?.length ? (
        <ul className="mt-2.5 space-y-1.5">
          {card.options.map((o) => (
            <li key={o.id} className={cn("relative overflow-hidden rounded-md border px-3 py-1.5 text-sm", o.mine ? "border-primary" : "border-border")}>
              {o.percent !== null ? <span className="absolute inset-y-0 left-0 bg-primary-soft" style={{ width: `${o.percent}%` }} aria-hidden /> : null}
              <span className="relative flex justify-between gap-2"><span>{o.mine ? "✓ " : ""}{o.label}</span>{o.percent !== null ? <span className="font-semibold tabular-nums">{o.percent}%</span> : null}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {card.notice ? <p className="mt-2 text-xs text-muted">{card.notice}</p> : null}
      {card.actions.length ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {card.actions.map((a) => (
            <Button key={a.key} size="sm" variant={a.tone === "primary" ? "primary" : a.tone === "danger" ? "danger" : a.tone === "success" ? "primary" : "secondary"} disabledReason={a.disabled_reason ?? null} loading={act.pending} onClick={() => run(a)}>
              {a.label}
            </Button>
          ))}
        </div>
      ) : null}
      <Modal open={Boolean(reasonFor)} onClose={() => setReasonFor(null)} title={reasonFor?.label ?? ""} size="sm" footer={<><Button onClick={() => setReasonFor(null)}>Huỷ</Button><Button variant={reasonFor?.tone === "danger" ? "danger" : "primary"} disabledReason={reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : null} loading={act.pending} onClick={async () => { const a = reasonFor!; const r = await act.run(a, reason.trim()); if (r) { setReasonFor(null); toast.push({ tone: "success", title: `${a.label}: đã ghi nhận` }); onChanged?.(); } }}>Xác nhận</Button></>}>
        <Field label="Lý do" htmlFor="card-reason" required>
          <textarea id="card-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} className="w-full rounded-md border border-border-strong px-3 py-2 text-sm focus:border-primary focus:outline-none" />
        </Field>
      </Modal>
    </div>
  );
}

// ---------------------------------------------------------------- Xác thực lại

export function StepUpDialog({ open, onClose, onVerified }: { open: boolean; onClose: () => void; onVerified: () => void }) {
  const [code, setCode] = React.useState("");
  const [err, setErr] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [demoCode, setDemoCode] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (open) api.get<{ mfa_demo_code: string | null }>("/auth/demo-info").then((r) => setDemoCode(r.data.mfa_demo_code)).catch(() => undefined);
  }, [open]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPending(true);
    setErr(null);
    try {
      await api.post("/auth/step-up", { code });
      onVerified();
      onClose();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setPending(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Xác thực lại để tiếp tục" size="sm">
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-muted">Thao tác nhạy cảm cần xác thực lại trong 15 phút gần nhất.{demoCode ? ` Bản demo: nhập mã ${demoCode}.` : ""}</p>
        <Field label="Mã xác thực" htmlFor="step-up-code" error={err}>
          <Input id="step-up-code" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} invalid={Boolean(err)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>Huỷ</Button>
          <Button type="submit" variant="primary" loading={pending} icon={<ShieldCheck className="h-4 w-4" />}>Xác thực</Button>
        </div>
      </form>
    </Modal>
  );
}

export function useStepUp() {
  const { session, reload } = useSession();
  const [open, setOpen] = React.useState(false);
  const pending = React.useRef<(() => void) | null>(null);
  // Bản demo neo đồng hồ máy chủ: so hạn theo giờ máy chủ (độ lệch tính từ session.now lúc tải phiên)
  const offset = React.useMemo(() => (session?.now ? Date.parse(session.now) - Date.now() : 0), [session?.now]);
  const valid = Boolean(session?.current?.step_up_valid_until && Date.parse(session.current.step_up_valid_until) > Date.now() + offset);
  const ensure = React.useCallback((action: () => void) => {
    if (valid) action();
    else {
      pending.current = action;
      setOpen(true);
    }
  }, [valid]);
  const dialog = <StepUpDialog open={open} onClose={() => setOpen(false)} onVerified={() => { reload(); const a = pending.current; pending.current = null; a?.(); }} />;
  return { ensure, dialog, valid };
}

// ---------------------------------------------------------------- Khác

export function TimeText({ iso, withDate }: { iso: string | null | undefined; withDate?: boolean }) {
  if (!iso) return null;
  return <time dateTime={iso}>{withDate ? `${timeOf(iso)}, ${dmy(iso)}` : timeOf(iso)}</time>;
}

export function SearchBox({ value, onChange, placeholder, label, className }: { value: string; onChange: (v: string) => void; placeholder: string; label?: string; className?: string }) {
  return (
    <div className={cn("relative", className)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
      <input aria-label={label ?? placeholder} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="h-10 w-full rounded-lg border border-border bg-surface pl-9 pr-3 text-sm outline-none focus:border-primary" />
    </div>
  );
}

/** Ô KPI nhỏ cho bảng điều khiển. */
export function StatTile({ label, value, hint, tone = "neutral", icon }: { label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: "neutral" | "good" | "bad" | "warn"; icon?: React.ReactNode }) {
  return (
    <div data-taki-kpi="" className="flex h-full gap-3 rounded-lg border border-border bg-surface p-4 shadow-card">
      {icon ? <span data-taki-kpi-icon="" className={cn("grid h-11 w-11 shrink-0 place-items-center rounded-full", tone === "good" ? "bg-success-soft text-success" : tone === "bad" ? "bg-danger-soft text-danger" : tone === "warn" ? "bg-warning-soft text-warning" : "bg-primary-soft text-primary")}>{icon}</span> : null}
      <div className="min-w-0">
        <p className="text-sm text-muted">{label}</p>
        <p className="mt-0.5 text-2xl font-extrabold tabular-nums text-navy">{value}</p>
        {hint ? <p className="mt-0.5 text-xs text-muted">{hint}</p> : null}
      </div>
    </div>
  );
}

export { Ban };
