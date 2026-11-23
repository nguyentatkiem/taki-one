"use client";
/**
 * M12 Soạn bài và chọn đối tượng: Lưu nháp / Đăng bài; Tiêu đề*, Nội dung* với thanh định dạng (ký hiệu nhẹ, render an toàn),
 * ảnh/tệp (tải từng phần, ngữ cảnh post), Đối tượng xem* có nhãn phạm vi + số người (máy chủ tính), cho phép bình luận, hẹn giờ;
 * ngăn Xem trước; hộp xác nhận phạm vi trước khi đăng (cảnh báo khi nội dung lấy từ nhóm riêng tư).
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft, Bold, CalendarClock, ImagePlus, Italic, Link2, List, ListOrdered, MessageCircle, Paperclip, Quote, Share2, ShieldAlert, Strikethrough, ThumbsUp, Underline, Users
} from "lucide-react";
import { Button, Checkbox, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import type { ApiError } from "@/lib/api";
import { api, useAction, useApi, qs } from "@/lib/api";
import { useSession } from "@/lib/session";
import { Avatar, DropZone, FileChip, MemberPicker, UploadQueue, useFiles, useUploader, type MemberLite } from "./common";
import { BannerImage, RichText, longTime, useQueryState, type PostView } from "./g5-shared";

interface Reference { departments: { id: string; code: string; name: string }[]; communities: { id: string; name: string; join_policy: string; joined: boolean }[] }
interface Preview { type: string; ids: string[]; label: string; count: number; allowed: boolean; denied_reason: string | null; scope_check_required: boolean; sources: { conversation_id: string; name: string; outside_count: number }[] }
type AudType = "department" | "company" | "community" | "members";

const KINDS: { key: string; label: string; perm?: "feed.post_company" }[] = [
  { key: "post", label: "Bài viết" },
  { key: "event", label: "Sự kiện" },
  { key: "question", label: "Câu hỏi" },
  { key: "training", label: "Đào tạo" },
  { key: "announcement", label: "Thông báo công ty", perm: "feed.post_company" }
];

function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fromLocalInput(v: string): string | null {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

export function ComposeScreen() {
  const router = useRouter();
  const toast = useToast();
  const { can, me } = useSession();
  const [q] = useQueryState({ draft: "", source: "", audience: "", community: "" });
  const ref = useApi<Reference>("/reference");
  const [draftId, setDraftId] = React.useState(q.draft);
  const draft = useApi<PostView>(draftId ? `/posts/${draftId}` : null);

  const [title, setTitle] = React.useState("");
  const [body, setBody] = React.useState("");
  const [kind, setKind] = React.useState("post");
  const [audType, setAudType] = React.useState<AudType>(q.audience === "community" ? "community" : "department");
  const [depIds, setDepIds] = React.useState<string[]>([]);
  const [communityId, setCommunityId] = React.useState(q.community || "");
  const [members, setMembers] = React.useState<MemberLite[]>([]);
  const [allowComments, setAllowComments] = React.useState(true);
  const [scheduleOn, setScheduleOn] = React.useState(false);
  const [scheduleAt, setScheduleAt] = React.useState("");
  const [eventStart, setEventStart] = React.useState("");
  const [eventEnd, setEventEnd] = React.useState("");
  const [eventLocation, setEventLocation] = React.useState("");
  const [eventMode, setEventMode] = React.useState<"online" | "offline" | "hybrid">("offline");
  const [imageIds, setImageIds] = React.useState<string[]>([]);
  const [fileIds, setFileIds] = React.useState<string[]>([]);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [scopeAck, setScopeAck] = React.useState(false);
  const [scopeSources, setScopeSources] = React.useState<Preview["sources"] | null>(null);
  const [linkOpen, setLinkOpen] = React.useState(false);
  const [linkText, setLinkText] = React.useState("");
  const [linkUrl, setLinkUrl] = React.useState("https://");
  const [loadedDraft, setLoadedDraft] = React.useState(false);
  const textRef = React.useRef<HTMLTextAreaElement>(null);
  const imgInput = React.useRef<HTMLInputElement>(null);
  const fileInput = React.useRef<HTMLInputElement>(null);
  const sourceId = draft.data?.source_conversation_id ?? (q.source || null);

  // Phòng mặc định: phòng của tôi
  React.useEffect(() => {
    if (!depIds.length && me?.department_id) setDepIds([me.department_id]);
  }, [me, depIds.length]);

  // Nạp bản nháp để sửa tiếp
  React.useEffect(() => {
    const d = draft.data;
    if (!d || loadedDraft) return;
    setLoadedDraft(true);
    setTitle(d.title ?? "");
    setBody(d.body);
    setKind(d.kind === "recognition" ? "post" : d.kind);
    setAudType(d.audience.type as AudType);
    if (d.audience.type === "department") setDepIds(d.audience.ids);
    if (d.audience.type === "community") setCommunityId(d.audience.ids[0] ?? "");
    if (d.audience.type === "members") api.get<MemberLite[]>(`/members/lookup?ids=${d.audience.ids.join(",")}`).then((r) => setMembers(r.data)).catch(() => undefined);
    setAllowComments(d.allow_comments);
    setImageIds(d.image_file_ids);
    setFileIds(d.file_ids);
    if (d.scheduled_at) { setScheduleOn(true); setScheduleAt(toLocalInput(d.scheduled_at)); }
    if (d.event) { setEventStart(toLocalInput(d.event.start_at)); setEventEnd(toLocalInput(d.event.end_at)); setEventLocation(d.event.location ?? ""); setEventMode(d.event.mode ?? "offline"); }
  }, [draft.data, loadedDraft]);

  const audIds = audType === "company" ? [] : audType === "department" ? depIds : audType === "community" ? (communityId ? [communityId] : []) : members.map((m) => m.id);
  const allFiles = [...imageIds, ...fileIds];
  const [previewPath, setPreviewPath] = React.useState<string | null>(null);
  React.useEffect(() => {
    const t = setTimeout(() => {
      if (audType !== "company" && !audIds.length) { setPreviewPath(null); return; }
      setPreviewPath(`/posts/audience-preview${qs({ type: audType, ids: audIds.join(","), source_conversation_id: sourceId, file_ids: allFiles.join(",") })}`);
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audType, audIds.join(","), sourceId, allFiles.join(",")]);
  const preview = useApi<Preview>(previewPath);

  const imgUp = useUploader({ context_type: "post", image_quality: "optimized", onDone: (id) => setImageIds((xs) => (xs.includes(id) ? xs : [...xs, id])) });
  const fileUp = useUploader({ context_type: "post", onDone: (id) => setFileIds((xs) => (xs.includes(id) ? xs : [...xs, id])) });
  const { files: attached } = useFiles(fileIds);
  const imgPreviewFiles = useFiles(imageIds).files;

  // ------------------------------------------------ Thanh định dạng (ký hiệu nhẹ)
  const applyWrap = (pre: string, post = pre) => {
    const el = textRef.current;
    if (!el) return;
    const { selectionStart: a, selectionEnd: b } = el;
    const sel = body.slice(a, b) || "nội dung";
    const next = body.slice(0, a) + pre + sel + post + body.slice(b);
    setBody(next);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(a + pre.length, a + pre.length + sel.length); });
  };
  const applyLine = (prefix: (i: number) => string) => {
    const el = textRef.current;
    if (!el) return;
    const { selectionStart: a, selectionEnd: b } = el;
    const start = body.lastIndexOf("\n", a - 1) + 1;
    const end = body.indexOf("\n", b) === -1 ? body.length : body.indexOf("\n", b);
    const block = body.slice(start, end).split("\n").map((l, i) => prefix(i) + l.replace(/^(\s*[-*•]\s+|\s*\d+[.)]\s+|\s*>\s?)/, "")).join("\n");
    setBody(body.slice(0, start) + block + body.slice(end));
    requestAnimationFrame(() => el.focus());
  };
  const tools: { label: string; icon: React.ComponentType<{ className?: string }>; run: () => void }[] = [
    { label: "In đậm", icon: Bold, run: () => applyWrap("**") },
    { label: "In nghiêng", icon: Italic, run: () => applyWrap("*") },
    { label: "Gạch chân", icon: Underline, run: () => applyWrap("__") },
    { label: "Gạch ngang", icon: Strikethrough, run: () => applyWrap("~~") },
    { label: "Danh sách", icon: List, run: () => applyLine(() => "- ") },
    { label: "Danh sách số", icon: ListOrdered, run: () => applyLine((i) => `${i + 1}. `) },
    { label: "Trích dẫn", icon: Quote, run: () => applyLine(() => "> ") },
    { label: "Chèn liên kết", icon: Link2, run: () => { const el = textRef.current; setLinkText(el ? body.slice(el.selectionStart, el.selectionEnd) : ""); setLinkUrl("https://"); setLinkOpen(true); } },
    { label: "Thêm ảnh", icon: ImagePlus, run: () => imgInput.current?.click() }
  ];

  // ------------------------------------------------ Gửi
  const buildBody = (status: "draft" | "publish", confirm: boolean) => ({
    title: title.trim(),
    body: body.trim(),
    kind,
    audience: { type: audType, ids: audIds },
    file_ids: fileIds,
    image_file_ids: imageIds,
    allow_comments: allowComments,
    scheduled_at: scheduleOn ? fromLocalInput(scheduleAt) : null,
    event: kind === "event" && eventStart && eventEnd ? { start_at: fromLocalInput(eventStart)!, end_at: fromLocalInput(eventEnd)!, location: eventLocation.trim() || null, mode: eventMode, registration_open: true } : null,
    status,
    confirm_scope: confirm || undefined
  });
  const save = useAction(async (key: string, status: "draft" | "publish", confirm: boolean) => {
    const b = buildBody(status, confirm);
    if (draft.data) return api.patch<PostView>(`/posts/${draft.data.id}`, { ...b, expected_version: draft.data.version }, key);
    return api.post<PostView>("/posts", { ...b, source_conversation_id: sourceId }, key);
  }, { silent: true });

  const validate = (): boolean => {
    const e: Record<string, string> = {};
    if (!title.trim()) e.title = "Nhập tiêu đề";
    if (!body.trim()) e.body = "Nhập nội dung";
    if (audType !== "company" && !audIds.length) e.audience = "Chọn đối tượng xem";
    if (scheduleOn && !fromLocalInput(scheduleAt)) e.schedule = "Chọn thời điểm đăng";
    if (kind === "event" && (!eventStart || !eventEnd)) e.event = "Nhập thời gian bắt đầu và kết thúc sự kiện";
    setErrors(e);
    return !Object.keys(e).length;
  };

  const submit = async (status: "draft" | "publish") => {
    if (!validate()) return;
    const r = await save.run(status, status === "publish" && scopeAck);
    if (r) {
      setConfirmOpen(false);
      toast.push({ tone: "success", title: status === "draft" ? "Đã lưu nháp" : r.data.status === "scheduled" ? `Đã hẹn đăng lúc ${longTime(r.data.scheduled_at)}` : "Đã đăng bài", detail: `Đối tượng xem: ${r.data.audience.label} (${r.data.audience.count} người)` });
      if (status === "draft") {
        setLoadedDraft(true);
        draft.setData(r.data);
        if (!draftId) {
          setDraftId(r.data.id);
          window.history.replaceState(null, "", `/feed/compose?draft=${r.data.id}`);
        }
      } else router.push(`/feed/${r.data.id}`);
      return;
    }
  };
  React.useEffect(() => {
    const e = save.error;
    if (!e) return;
    if (e.code === "SCOPE_CHECK_REQUIRED") {
      setScopeSources(((e.details?.sources as Preview["sources"]) ?? preview.data?.sources ?? []));
      setScopeAck(false);
      setConfirmOpen(true);
    } else if (e.code === "VERSION_CONFLICT") {
      toast.push({ tone: "warning", title: "Bản nháp đã thay đổi ở nơi khác", detail: "Đã tải lại bản mới nhất, kiểm tra trước khi lưu." });
      setLoadedDraft(false);
      draft.reload();
    } else {
      if (e.fieldErrors) setErrors((x) => ({ ...x, ...e.fieldErrors }));
      toast.push({ tone: "danger", title: e.message, detail: [e.code && `Mã ${e.code}`, e.requestId && `Yêu cầu ${e.requestId}`].filter(Boolean).join(" · ") || undefined });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [save.error]);

  const p = preview.data;
  const needScope = Boolean(p?.scope_check_required || scopeSources?.length);
  const sources = scopeSources?.length ? scopeSources : p?.sources ?? [];
  const deps = ref.data?.departments ?? [];
  const joined = (ref.data?.communities ?? []).filter((c) => c.joined);
  const canCompany = can("feed.post_company");

  if (draftId && draft.error) {
    return <Notice tone="danger" title="Không mở được bản nháp">{(draft.error as ApiError).message}</Notice>;
  }

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Link href="/feed" className="grid h-10 w-10 place-items-center rounded-md text-navy hover:bg-subtle" aria-label="Quay lại bảng tin"><ArrowLeft className="h-5 w-5" aria-hidden /></Link>
          <h1 className="text-[24px] font-extrabold text-navy md:text-[26px]">{draft.data ? "Sửa bản nháp" : "Soạn bài đăng"}</h1>
          {draft.data ? <StatusBadge tone={draft.data.status === "scheduled" ? "info" : "neutral"}>{draft.data.status === "scheduled" ? "Đang hẹn giờ" : "Bản nháp"}</StatusBadge> : null}
        </div>
        <div className="flex gap-2">
          <Button onClick={() => submit("draft")} loading={save.pending && !confirmOpen} disabledReason={draft.data && draft.data.status === "published" ? "Bài đã đăng, không chuyển về nháp" : null}>Lưu nháp</Button>
          <Button variant="primary" onClick={() => { if (validate()) { setScopeSources(null); setScopeAck(false); setConfirmOpen(true); } }} disabledReason={!can("feed.post") ? "Tài khoản chưa có quyền đăng bài" : p && !p.allowed ? p.denied_reason : null}>Đăng bài</Button>
        </div>
      </div>

      {sourceId ? (
        <Notice tone="warning" title="Nội dung lấy từ một hội thoại" className="mb-4">
          Bài viết này được tạo từ hội thoại nhóm. Nếu đối tượng xem rộng hơn thành viên nhóm, hệ thống yêu cầu bạn xác nhận phạm vi trước khi đăng; không sao chép im lặng dữ liệu nhóm riêng tư ra bảng tin.
        </Notice>
      ) : null}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
        <form className="space-y-4 rounded-lg border border-border bg-surface p-4 shadow-card md:p-5" onSubmit={(e) => e.preventDefault()} aria-label="Soạn bài">
          <Field label="Tiêu đề" required htmlFor="post-title" error={errors.title}>
            <Input id="post-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} invalid={Boolean(errors.title)} placeholder="Ví dụ: Kế hoạch triển khai chiến dịch ABS - Giai đoạn 1" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Loại bài" htmlFor="post-kind">
              <Select id="post-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
                {KINDS.map((k) => <option key={k.key} value={k.key} disabled={Boolean(k.perm && !can(k.perm))}>{k.label}{k.perm && !can(k.perm) ? " (cần quyền đăng toàn công ty)" : ""}</option>)}
              </Select>
            </Field>
          </div>
          <Field label="Nội dung" required htmlFor="post-body" error={errors.body} hint="Định dạng bằng ký hiệu nhẹ; nội dung hiển thị dạng văn bản an toàn, không chạy mã.">
            <div className={cn("rounded-md border bg-surface", errors.body ? "border-danger" : "border-border-strong")}>
              <div className="flex flex-wrap items-center gap-0.5 border-b border-border px-1.5 py-1" role="toolbar" aria-label="Định dạng nội dung">
                {tools.map((t) => (
                  <button key={t.label} type="button" onClick={t.run} className="grid h-9 w-9 place-items-center rounded text-navy hover:bg-subtle" aria-label={t.label} title={t.label}>
                    <t.icon className="h-4 w-4" aria-hidden />
                  </button>
                ))}
              </div>
              <Textarea ref={textRef} id="post-body" value={body} onChange={(e) => setBody(e.target.value)} rows={10} className="rounded-none border-0 focus:ring-0" placeholder="Kính gửi anh/chị em…" />
            </div>
          </Field>

          <DropZone onFiles={(fs) => { const imgs = fs.filter((f) => f.type.startsWith("image/")); const others = fs.filter((f) => !f.type.startsWith("image/")); if (imgs.length) imgUp.add(imgs); if (others.length) fileUp.add(others); }} className="space-y-3">
            <div className="flex flex-wrap gap-3">
              {imgPreviewFiles.map((f) => (
                <div key={f.id} className="relative w-40">
                  <BannerImage fileId={f.id} alt={`Ảnh ${f.name}`} className="min-h-[96px]" />
                  <button type="button" onClick={() => setImageIds((xs) => xs.filter((x) => x !== f.id))} className="absolute -right-2 -top-2 grid h-8 w-8 place-items-center rounded-full bg-navy text-white" aria-label={`Bỏ ảnh ${f.name}`}>×</button>
                </div>
              ))}
              <button type="button" onClick={() => imgInput.current?.click()} className="grid h-24 w-40 place-items-center rounded-lg border-2 border-dashed border-border-strong text-center text-sm text-muted hover:border-primary hover:text-primary">
                <span><ImagePlus className="mx-auto mb-1 h-5 w-5" aria-hidden />Thêm ảnh<span className="block text-xs">(JPG, PNG, tối đa 10 MB)</span></span>
              </button>
              <button type="button" onClick={() => fileInput.current?.click()} className="grid h-24 w-40 place-items-center rounded-lg border-2 border-dashed border-border-strong text-center text-sm text-muted hover:border-primary hover:text-primary">
                <span><Paperclip className="mx-auto mb-1 h-5 w-5" aria-hidden />Đính kèm tệp<span className="block text-xs">(PDF, tài liệu)</span></span>
              </button>
            </div>
            <input ref={imgInput} type="file" accept="image/*" multiple className="sr-only" aria-label="Chọn ảnh" onChange={(e) => { if (e.target.files?.length) imgUp.add(e.target.files); e.target.value = ""; }} />
            <input ref={fileInput} type="file" multiple className="sr-only" aria-label="Chọn tệp đính kèm" onChange={(e) => { if (e.target.files?.length) fileUp.add(e.target.files); e.target.value = ""; }} />
            {attached.length ? <div className="grid gap-2 sm:grid-cols-2">{attached.map((f) => <FileChip key={f.id} file={f} compact onRemove={() => setFileIds((xs) => xs.filter((x) => x !== f.id))} />)}</div> : null}
            <UploadQueue uploader={imgUp} title="Ảnh đang tải lên" />
            <UploadQueue uploader={fileUp} title="Tệp đang tải lên" />
          </DropZone>

          {kind === "event" ? (
            <fieldset className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2">
              <legend className="px-1 text-sm font-semibold text-navy">Thông tin sự kiện</legend>
              <Field label="Bắt đầu" required htmlFor="ev-start" error={errors.event}><Input id="ev-start" type="datetime-local" value={eventStart} onChange={(e) => setEventStart(e.target.value)} /></Field>
              <Field label="Kết thúc" required htmlFor="ev-end"><Input id="ev-end" type="datetime-local" value={eventEnd} onChange={(e) => setEventEnd(e.target.value)} /></Field>
              <Field label="Địa điểm / đường dẫn họp" htmlFor="ev-loc"><Input id="ev-loc" value={eventLocation} onChange={(e) => setEventLocation(e.target.value)} placeholder="Phòng đào tạo A" /></Field>
              <Field label="Hình thức" htmlFor="ev-mode">
                <Select id="ev-mode" value={eventMode} onChange={(e) => setEventMode(e.target.value as typeof eventMode)}>
                  <option value="offline">Trực tiếp</option>
                  <option value="online">Trực tuyến</option>
                  <option value="hybrid">Kết hợp</option>
                </Select>
              </Field>
            </fieldset>
          ) : null}

          <fieldset className="space-y-3">
            <legend className="mb-1 text-sm font-semibold text-navy">Đối tượng xem<span className="ml-0.5 text-danger" aria-hidden>*</span></legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <Select aria-label="Loại đối tượng xem" value={audType} onChange={(e) => setAudType(e.target.value as AudType)}>
                <option value="department">Phòng ban</option>
                <option value="company" disabled={!canCompany}>Toàn công ty{canCompany ? "" : " (cần quyền đăng toàn công ty)"}</option>
                <option value="community">Cộng đồng đã tham gia</option>
                <option value="members">Danh sách người cụ thể</option>
              </Select>
              {audType === "department" ? (
                canCompany ? (
                  <Select aria-label="Chọn phòng ban" value={depIds[0] ?? ""} onChange={(e) => setDepIds(e.target.value ? [e.target.value] : [])}>
                    {deps.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </Select>
                ) : (
                  <p className="flex h-10 items-center rounded-md border border-border bg-subtle px-3 text-sm text-navy">{deps.find((d) => d.id === me?.department_id)?.name ?? "Phòng của bạn"}</p>
                )
              ) : audType === "community" ? (
                <Select aria-label="Chọn cộng đồng" value={communityId} onChange={(e) => setCommunityId(e.target.value)} invalid={Boolean(errors.audience)}>
                  <option value="">Chọn cộng đồng</option>
                  {joined.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              ) : null}
            </div>
            {audType === "members" ? <MemberPicker value={members} onChange={setMembers} multiple label="Người xem bài" invalid={Boolean(errors.audience)} /> : null}
            {errors.audience ? <p className="text-xs font-medium text-danger" role="alert">{errors.audience}</p> : null}
            <div className={cn("flex items-center gap-2 rounded-md px-3 py-2 text-sm", preview.error || (p && !p.allowed) ? "bg-danger-soft text-danger" : "bg-primary-soft text-navy")} aria-live="polite">
              <Users className="h-4 w-4 shrink-0" aria-hidden />
              {preview.loading ? "Đang tính phạm vi…" : preview.error ? preview.error.message : p ? (p.allowed ? <span>Bài sẽ hiển thị cho <strong>{p.label}</strong> ({p.count.toLocaleString("vi-VN")} người)</span> : p.denied_reason) : "Chọn đối tượng xem để thấy nhãn phạm vi"}
            </div>
            {p?.scope_check_required ? (
              <Notice tone="warning" title="Phạm vi rộng hơn nhóm nguồn">
                {p.sources.map((s) => `"${s.name}": thêm ${s.outside_count} người ngoài nhóm sẽ thấy nội dung`).join("; ")}. Bạn sẽ cần xác nhận trước khi đăng.
              </Notice>
            ) : null}
          </fieldset>

          <div className="space-y-3 border-t border-border pt-3">
            <Checkbox label="Cho phép bình luận" checked={allowComments} onChange={setAllowComments} />
            <Checkbox label="Hẹn giờ đăng" description="Bài tự đăng vào thời điểm đã chọn; máy chủ kiểm tra lại quyền ngay trước khi đăng." checked={scheduleOn} onChange={setScheduleOn} />
            {scheduleOn ? (
              <Field label="Thời điểm đăng" htmlFor="post-schedule" error={errors.schedule}>
                <Input id="post-schedule" type="datetime-local" value={scheduleAt} onChange={(e) => setScheduleAt(e.target.value)} className="max-w-xs" />
              </Field>
            ) : null}
          </div>
        </form>

        <aside className="lg:sticky lg:top-4 lg:self-start" aria-label="Xem trước bài đăng">
          <p className="mb-2 text-sm font-semibold text-navy">Xem trước bài đăng</p>
          <div className="rounded-lg border border-border bg-surface p-4 shadow-card">
            <div className="flex items-center gap-2.5">
              <Avatar member={me} size={38} />
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-navy">{me?.display_name}</p>
                <p className="text-xs text-muted">{me?.department_name ? `Phòng ${me.department_name} · ` : ""}{scheduleOn && scheduleAt ? `Hẹn đăng ${longTime(fromLocalInput(scheduleAt))}` : "Vừa xong"}{p ? ` · ${p.label}` : ""}</p>
              </div>
            </div>
            <h2 className="mt-3 text-[16px] font-bold leading-snug text-navy">{title || <span className="text-muted">Tiêu đề bài viết</span>}</h2>
            <div className="mt-2">{body ? <RichText text={body} className="text-sm" /> : <p className="text-sm text-muted">Nội dung sẽ hiển thị ở đây.</p>}</div>
            {imageIds[0] ? <BannerImage fileId={imageIds[0]} alt="Ảnh xem trước" className="mt-3" /> : null}
            {attached.length ? <p className="mt-2 text-xs text-muted">{attached.length} tệp đính kèm</p> : null}
            <div className="mt-3 flex justify-between border-t border-border pt-2 text-sm text-muted" aria-hidden>
              <span className="inline-flex items-center gap-1.5"><ThumbsUp className="h-4 w-4" />Thích</span>
              <span className="inline-flex items-center gap-1.5"><MessageCircle className="h-4 w-4" />{allowComments ? "Bình luận" : "Đã tắt bình luận"}</span>
              <span className="inline-flex items-center gap-1.5"><Share2 className="h-4 w-4" />Chia sẻ</span>
            </div>
          </div>
        </aside>
      </div>

      <Modal
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title="Xác nhận phạm vi trước khi đăng"
        size="sm"
        footer={
          <>
            <Button onClick={() => setConfirmOpen(false)}>Quay lại sửa</Button>
            <Button variant="primary" loading={save.pending} disabledReason={needScope && !scopeAck ? "Đánh dấu xác nhận phạm vi để tiếp tục" : null} onClick={() => submit("publish")} icon={scheduleOn ? <CalendarClock className="h-4 w-4" /> : undefined}>
              {scheduleOn ? "Hẹn giờ đăng" : "Đăng bài"}
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-sm">
          <p>
            Bài <strong>{title || "(chưa có tiêu đề)"}</strong> sẽ hiển thị cho <strong>{p?.label ?? "đối tượng đã chọn"}</strong>
            {p ? ` (${p.count.toLocaleString("vi-VN")} người)` : ""}{scheduleOn && scheduleAt ? `, đăng lúc ${longTime(fromLocalInput(scheduleAt))}` : ", ngay sau khi bấm Đăng bài"}.
          </p>
          <p className="text-muted">Người ngoài phạm vi không đọc được bài, bình luận hay tệp đính kèm, kể cả qua liên kết trực tiếp.</p>
          {needScope ? (
            <div className="rounded-md border border-warning/30 bg-warning-soft p-3">
              <p className="flex items-center gap-2 font-semibold text-warning"><ShieldAlert className="h-4 w-4" aria-hidden />Nội dung lấy từ nhóm riêng tư</p>
              <ul className="mt-1 list-disc pl-5">
                {sources.map((s) => <li key={s.conversation_id}>{s.name}: thêm {s.outside_count} người ngoài nhóm sẽ thấy nội dung</li>)}
              </ul>
              <div className="mt-2"><Checkbox label="Tôi đã kiểm tra, nội dung được phép chia sẻ cho phạm vi này" checked={scopeAck} onChange={setScopeAck} /></div>
            </div>
          ) : null}
        </div>
      </Modal>

      <Modal
        open={linkOpen}
        onClose={() => setLinkOpen(false)}
        title="Chèn liên kết"
        size="sm"
        footer={
          <>
            <Button onClick={() => setLinkOpen(false)}>Huỷ</Button>
            <Button
              variant="primary"
              disabledReason={/^(https?:\/\/[^\s]+|mailto:[^\s]+)$/i.test(linkUrl.trim()) ? null : "Nhập địa chỉ bắt đầu bằng https:// hoặc mailto:"}
              onClick={() => {
                const el = textRef.current;
                const a = el?.selectionStart ?? body.length;
                const b = el?.selectionEnd ?? body.length;
                const md = `[${linkText.trim() || linkUrl.trim()}](${linkUrl.trim()})`;
                setBody(body.slice(0, a) + md + body.slice(b));
                setLinkOpen(false);
              }}
            >
              Chèn
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Chữ hiển thị" htmlFor="link-text"><Input id="link-text" value={linkText} onChange={(e) => setLinkText(e.target.value)} /></Field>
          <Field label="Địa chỉ" htmlFor="link-url" hint="Chỉ chấp nhận https:// hoặc mailto:"><Input id="link-url" value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} /></Field>
        </div>
      </Modal>
    </div>
  );
}
