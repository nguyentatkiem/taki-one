"use client";
/**
 * G1 Chat: M20 Giao việc từ tin nhắn. Hội thoại bên trái + ngăn "Tạo công việc từ tin nhắn": trích nguồn, tiêu đề, người thực hiện
 * (trong hội thoại), hạn, tiêu chí nghiệm thu, dự án, người duyệt, nơi phát thẻ. Điền sẵn từ bản nháp AI (GET /messages/:id/task-draft),
 * ghi rõ "Cần xác nhận". CTA "Xác nhận giao việc" gọi POST /api/v1/tasks (API G3) với source_message_id, post_to_conversation_id và
 * MỘT Idempotency-Key cho cả lần bấm lặp (AC05: chỉ tạo một việc).
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Check, Quote, Sparkles } from "lucide-react";
import { Button, Checkbox, Field, Input, LoadingBlock, Notice, Select, Textarea, cn, useToast } from "@taki/design-system";
import { localParts, localToUtc } from "@taki/domain";
import { api, ApiError, newIdempotencyKey, useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { dmy, timeOf } from "@/lib/format";
import { useChrome } from "./shell";
import { MemberPicker, type MemberLite } from "./common";
import { ConversationView, SidePanelShell } from "./g1-conversation";
import { useQueryParams, useServerNow, type ConvDetail } from "./g1-shared";

interface DraftDto {
  run_id: string;
  proposal: { title: string; assignee: MemberLite | null; assignee_label: string; due_at: string | null; due_reason: string | null; criteria: string[]; needs_confirmation: string[]; description: string } | null;
  source: { id: string; conversation_id: string; conversation_name: string | null; sender: MemberLite | null; created_at: string; excerpt: string; thread_root_id: string | null };
  suggested: { project_id: string | null; reviewer: MemberLite | null; post_to_conversation_id: string | null };
  existing_tasks: { id: string; code: string; title: string; status: string }[];
  flags: string[];
  notice: string;
}

export function AssignScreen({ id }: { id: string }) {
  useChrome({ fullBleed: true, mobileTopBar: false });
  const params = useQueryParams();
  const messageId = params.get("message");
  return <ConversationView id={id} focusId={messageId} sidePanel={({ conv, mobile, close }) => <AssignPanel conv={conv} messageId={messageId} mobile={mobile} onClose={close} />} />;
}

export function AssignPanel({ conv, messageId, mobile, onClose }: { conv: ConvDetail; messageId: string | null; mobile: boolean; onClose: () => void }) {
  const draft = useApi<DraftDto>(messageId ? `/messages/${messageId}/task-draft` : null);
  return (
    <SidePanelShell title="Tạo công việc từ tin nhắn" onClose={onClose} mobile={mobile}>
      {messageId && draft.error ? (
        <Notice tone="danger" title="Không đọc được tin nguồn">{draft.error.status === 404 ? "Tin không tồn tại hoặc bạn không còn quyền xem." : draft.error.message}</Notice>
      ) : messageId && !draft.data ? <LoadingBlock rows={8} label="AI đang soạn bản nháp từ tin nhắn" /> : (
        <AssignForm key={draft.data?.run_id ?? "blank"} conv={conv} draft={draft.data} messageId={messageId} />
      )}
    </SidePanelShell>
  );
}

function AssignForm({ conv, draft, messageId }: { conv: ConvDetail; draft: DraftDto | null; messageId: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const { me, session } = useSession();
  const now = useServerNow();
  const tz = me?.timezone ?? "Asia/Ho_Chi_Minh";
  const ref = useApi<{ projects: { id: string; code: string; name: string }[] }>("/reference");
  const p = draft?.proposal ?? null;
  const dueParts = p?.due_at ? localParts(p.due_at, tz) : null;
  const [title, setTitle] = React.useState(p?.title ?? "");
  const [assignee, setAssignee] = React.useState<MemberLite[]>(p?.assignee ? [p.assignee] : []);
  const [date, setDate] = React.useState(dueParts?.date ?? "");
  const [time, setTime] = React.useState(dueParts ? `${String(dueParts.hour).padStart(2, "0")}:${String(dueParts.minute).padStart(2, "0")}` : "17:00");
  const [criteria, setCriteria] = React.useState((p?.criteria ?? []).map((c) => `- ${c}`).join("\n"));
  const [projectId, setProjectId] = React.useState(draft?.suggested.project_id ?? conv.project?.id ?? "");
  const [reviewer, setReviewer] = React.useState<MemberLite[]>(draft?.suggested.reviewer ? [draft.suggested.reviewer] : me && me.id !== p?.assignee?.id ? [me as unknown as MemberLite] : []);
  const [description, setDescription] = React.useState(p?.description ?? "");
  const [priority, setPriority] = React.useState("medium");
  const [post, setPost] = React.useState(Boolean(conv.can.post));
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<ApiError | null>(null);
  // Một khoá chống lặp cho cả lần bấm lặp của biểu mẫu này (AC05)
  const idemKey = React.useRef(newIdempotencyKey("task"));
  const crit = criteria.split(/\r?\n/).map((l) => l.replace(/^\s*([-•*]|\d+[.)])\s*/, "").trim()).filter(Boolean);
  const dueIso = date && time ? new Date(localToUtc(date, time, tz)).toISOString() : null;
  const reason = !title.trim() ? "Nhập tiêu đề công việc" : !assignee.length ? "Chọn người thực hiện" : !dueIso ? "Chọn hạn hoàn thành" : !crit.length ? "Nhập ít nhất một tiêu chí nghiệm thu" : null;
  const needs = new Set(p?.needs_confirmation ?? []);
  const submit = async () => {
    if (reason || pending) return;
    setPending(true);
    setError(null);
    try {
      const body = {
        title: title.trim(),
        description: description.trim() || undefined,
        project_id: projectId || undefined,
        assignee_member_id: assignee[0].id,
        reviewer_member_id: reviewer[0]?.id,
        due_at: dueIso,
        acceptance_criteria: crit,
        priority,
        requires_review: Boolean(reviewer[0]),
        source_message_id: messageId ?? undefined,
        post_to_conversation_id: post ? conv.id : undefined,
        status: "assigned"
      };
      const r = await api.post<{ id: string; code?: string; title?: string }>("/tasks", body, idemKey.current);
      toast.push({ tone: "success", title: `Đã giao việc${r.data.code ? ` ${r.data.code}` : ""}`, detail: post ? "Thẻ công việc đã được phát vào hội thoại" : undefined });
      router.push(`/chat/${conv.id}`);
    } catch (e) {
      const err = e as ApiError;
      setError(err);
      if (err?.code === "IDEMPOTENCY_CONFLICT") idemKey.current = newIdempotencyKey("task");
    } finally {
      setPending(false);
    }
  };
  const mark = (field: string) => (needs.has(field) ? <span className="ml-1.5 rounded bg-warning-soft px-1.5 py-0.5 text-[10px] font-bold text-warning">Cần xác nhận</span> : null);
  return (
    <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="space-y-4">
      {draft ? (
        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">Nguồn tin nhắn</p>
          <blockquote className="rounded-lg border border-border bg-subtle p-3 text-sm">
            <p className="flex items-center gap-1.5 text-xs text-muted"><Quote className="h-3.5 w-3.5 text-primary" aria-hidden /><span className="font-semibold text-navy">{draft.source.sender?.display_name ?? "?"}</span> · {timeOf(draft.source.created_at)}, {dmy(draft.source.created_at)}{draft.source.conversation_name ? ` · ${draft.source.conversation_name}` : ""}</p>
            <p className="mt-1 whitespace-pre-wrap text-text">{draft.source.excerpt}</p>
          </blockquote>
        </div>
      ) : <Notice tone="info">Tạo công việc mới trong hội thoại. Chọn &quot;Tạo công việc từ tin&quot; trên một tin nhắn để AI điền sẵn bản nháp.</Notice>}
      {draft?.flags.length ? <Notice tone="warning" title="Tin nguồn có nội dung giống chỉ dẫn điều khiển AI">{draft.flags[0]}. Hãy kiểm tra kỹ trước khi giao.</Notice> : null}
      {draft?.existing_tasks.length ? (
        <Notice tone="warning" title="Tin này đã có công việc">
          {draft.existing_tasks.map((t) => <Link key={t.id} href={`/tasks/${t.id}`} className="mr-2 font-semibold underline">{t.code} {t.title}</Link>)}
        </Notice>
      ) : null}
      {p ? <p className="flex items-start gap-1.5 rounded-md bg-ai-soft px-3 py-2 text-xs text-ai"><Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />{draft!.notice}</p> : null}
      <Field label={<>Tiêu đề công việc{mark("Tiêu đề")}</>} htmlFor="as-title" required><Input id="as-title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} /></Field>
      <Field label={<>Người thực hiện{mark("Người thực hiện")}</>} htmlFor="as-assignee" required hint="Chỉ chọn người trong hội thoại này">
        <MemberPicker id="as-assignee" value={assignee} onChange={setAssignee} scope={`conversation:${conv.id}`} label="Người thực hiện" placeholder="Chọn người thực hiện…" invalid={!assignee.length} />
      </Field>
      <Field label={<>Hạn hoàn thành{mark("Hạn hoàn thành")}</>} htmlFor="as-date" required hint={p?.due_reason ?? `Múi giờ ${tz}`}>
        <div className="grid grid-cols-[1fr_120px] gap-2">
          <Input id="as-date" type="date" value={date} min={now.slice(0, 10)} onChange={(e) => setDate(e.target.value)} invalid={!date} />
          <Input aria-label="Giờ hạn" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </div>
      </Field>
      <Field label={<>Tiêu chí nghiệm thu{mark("Tiêu chí nghiệm thu")}</>} htmlFor="as-criteria" required hint="Mỗi dòng một tiêu chí">
        <Textarea id="as-criteria" rows={4} value={criteria} onChange={(e) => setCriteria(e.target.value)} invalid={!crit.length} />
      </Field>
      <Field label="Dự án" htmlFor="as-project">
        <Select id="as-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          <option value="">Không thuộc dự án</option>
          {(ref.data?.projects ?? []).map((pr) => <option key={pr.id} value={pr.id}>{pr.name}</option>)}
        </Select>
      </Field>
      <Field label="Người duyệt (nghiệm thu)" htmlFor="as-reviewer" hint="Người làm không tự nghiệm thu khi cần người duyệt khác">
        <MemberPicker id="as-reviewer" value={reviewer} onChange={setReviewer} exclude={assignee.map((a) => a.id)} label="Người duyệt" placeholder="Chọn người duyệt…" />
      </Field>
      <Field label="Ưu tiên" htmlFor="as-priority">
        <Select id="as-priority" value={priority} onChange={(e) => setPriority(e.target.value)}>
          <option value="low">Thấp</option><option value="medium">Trung bình</option><option value="high">Cao</option><option value="urgent">Khẩn cấp</option>
        </Select>
      </Field>
      <Field label="Mô tả" htmlFor="as-desc"><Textarea id="as-desc" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={4000} /></Field>
      <Checkbox label={`Phát thẻ công việc vào ${conv.kind === "dm" ? "cuộc trò chuyện" : `nhóm ${conv.name}`}`} description={conv.can.post ? "Thẻ đọc trạng thái từ bản ghi công việc chính, không tạo bản sao." : "Bạn không gửi được tin trong hội thoại này."} checked={post} disabled={!conv.can.post} onChange={setPost} />
      {error ? (
        <Notice tone="danger" title="Chưa giao được việc">
          {error.message}{error.code ? ` (Mã ${error.code})` : ""}
          {error.fieldErrors ? <ul className="mt-1 list-disc pl-5 text-xs">{Object.entries(error.fieldErrors).map(([k, v]) => <li key={k}>{v}</li>)}</ul> : null}
        </Notice>
      ) : null}
      {session?.current?.is_guest ? <p className="flex items-center gap-1.5 text-xs text-warning"><AlertTriangle className="h-3.5 w-3.5" aria-hidden />Tài khoản khách có thể không được giao việc cho người khác.</p> : null}
      <Button type="submit" variant="primary" size="lg" className="w-full" icon={<Check className="h-5 w-5" />} loading={pending} disabledReason={reason}>Xác nhận giao việc</Button>
      <p className={cn("text-center text-xs text-muted")}>Bấm lặp hoặc mất mạng khi gửi vẫn chỉ tạo một công việc.</p>
    </form>
  );
}
