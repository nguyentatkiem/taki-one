"use client";
/**
 * Tạo công việc (/tasks/new): bắt buộc khi giao gồm tên, người chịu trách nhiệm chính, hạn hoàn thành và ít nhất một tiêu chí nghiệm thu.
 * Tuỳ chọn: dự án, mô tả, ưu tiên, người phối hợp, người nghiệm thu, checklist, ước lượng, thẻ, tệp. Lưu nháp không bắt buộc người làm/hạn.
 * ?project=<id> điền sẵn dự án (nút "+ Thêm công việc" ở bảng Kanban).
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { Send, Save } from "lucide-react";
import { Button, Card, Checkbox, Field, Input, Notice, Select, Textarea, useToast } from "@taki/design-system";
import { api, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { PageHeader } from "./page";
import { DropZone, FileChip, MemberPicker, UploadQueue, useFiles, useUploader, type MemberLite } from "./common";
import { localInputToIso, useG3Action } from "./g3-common";

interface RefDto { projects: { id: string; code: string; name: string; task_prefix: string }[]; today: string }

const lines = (s: string) => s.split("\n").map((x) => x.replace(/^[-•*]\s*/, "").trim()).filter(Boolean);

export function TaskForm() {
  const router = useRouter();
  const toast = useToast();
  const { me, session } = useSession();
  const tz = me?.timezone ?? "Asia/Ho_Chi_Minh";
  const [url] = useUrlState({ project: "" });
  const ref = useApi<RefDto>("/reference");
  const [title, setTitle] = React.useState("");
  const [project, setProject] = React.useState(url.project);
  const [assignee, setAssignee] = React.useState<MemberLite[]>([]);
  const [due, setDue] = React.useState("");
  const [criteria, setCriteria] = React.useState("");
  const [desc, setDesc] = React.useState("");
  const [priority, setPriority] = React.useState("medium");
  const [collab, setCollab] = React.useState<MemberLite[]>([]);
  const [reviewer, setReviewer] = React.useState<MemberLite[]>([]);
  const [requiresReview, setRequiresReview] = React.useState(true);
  const [checklist, setChecklist] = React.useState("");
  const [est, setEst] = React.useState("");
  const [tags, setTags] = React.useState("");
  const [fileIds, setFileIds] = React.useState<string[]>([]);
  const files = useFiles(fileIds);
  const uploader = useUploader({ context_type: "task", onDone: (id) => setFileIds((xs) => [...xs, id]) });
  const inputRef = React.useRef<HTMLInputElement>(null);

  const act = useG3Action(async (key: string, status: "draft" | "assigned") => (await api.post<{ id: string; code: string }>("/tasks", {
    title: title.trim(),
    description: desc.trim() || null,
    project_id: project || null,
    assignee_member_id: assignee[0]?.id ?? null,
    reviewer_member_id: reviewer[0]?.id ?? null,
    collaborator_ids: collab.map((c) => c.id),
    due_at: localInputToIso(due, tz),
    acceptance_criteria: lines(criteria),
    priority,
    requires_review: requiresReview,
    checklist: lines(checklist),
    estimate_hours: est === "" ? null : Number(est),
    tags: tags.split(",").map((x) => x.trim()).filter(Boolean),
    file_ids: fileIds,
    status
  }, key)).data);
  const fe = act.last.current?.fieldErrors ?? {};
  const missing = !title.trim() ? "Nhập tên công việc" : !assignee.length ? "Chọn người chịu trách nhiệm chính" : !due ? "Chọn hạn hoàn thành" : !lines(criteria).length ? "Nhập ít nhất một tiêu chí nghiệm thu" : null;
  const submit = async (status: "draft" | "assigned") => {
    const r = await act.run(status);
    if (r) {
      toast.push({ tone: "success", title: status === "draft" ? `Đã lưu nháp ${r.code}` : `Đã giao việc ${r.code}` });
      router.push(`/tasks/${r.id}`);
    }
  };
  const isGuest = Boolean(session?.current?.is_guest);

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Tạo công việc" breadcrumb={[{ href: "/tasks", label: "Công việc" }, { href: "/tasks/new", label: "Tạo công việc" }]} />
      <form onSubmit={(e) => { e.preventDefault(); void submit("assigned"); }} className="space-y-5" noValidate>
        <Card title="Thông tin bắt buộc khi giao">
          <div className="space-y-4">
            <Field label="Tên công việc" htmlFor="g3-new-title" required error={fe.title}>
              <Input id="g3-new-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Ví dụ: Hoàn thiện đề cương ABS" invalid={Boolean(fe.title)} />
            </Field>
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <MemberPicker id="g3-new-assignee" label="Người chịu trách nhiệm chính *" value={assignee} onChange={(v) => setAssignee(v.slice(-1))} invalid={Boolean(fe.assignee_member_id)} />
                {fe.assignee_member_id ? <p className="mt-1 text-xs text-danger">{fe.assignee_member_id}</p> : null}
                {me && !isGuest ? <button type="button" className="mt-1 text-xs font-semibold text-primary hover:underline" onClick={() => setAssignee([{ id: me.id, display_name: me.display_name, full_name: me.full_name, avatar_color: me.avatar_color }])}>Giao cho tôi</button> : null}
              </div>
              <Field label="Hạn hoàn thành" htmlFor="g3-new-due" required error={fe.due_at}>
                <Input id="g3-new-due" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} invalid={Boolean(fe.due_at)} />
              </Field>
            </div>
            <Field label="Tiêu chí nghiệm thu (mỗi dòng một tiêu chí)" htmlFor="g3-new-criteria" required error={fe.acceptance_criteria} hint="Người nghiệm thu dựa vào các tiêu chí này để chấp thuận.">
              <Textarea id="g3-new-criteria" rows={3} value={criteria} onChange={(e) => setCriteria(e.target.value)} placeholder={"Đề cương đủ mục tiêu, phạm vi, kế hoạch, nguồn lực\nĐược trưởng nhóm xác nhận"} invalid={Boolean(fe.acceptance_criteria)} />
            </Field>
          </div>
        </Card>
        <Card title="Thông tin bổ sung">
          <div className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Dự án" htmlFor="g3-new-project" error={fe.project_id}>
                <Select id="g3-new-project" value={project} onChange={(e) => setProject(e.target.value)}>
                  <option value="">Không thuộc dự án</option>
                  {(ref.data?.projects ?? []).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.task_prefix})</option>)}
                </Select>
              </Field>
              <Field label="Độ ưu tiên" htmlFor="g3-new-priority">
                <Select id="g3-new-priority" value={priority} onChange={(e) => setPriority(e.target.value)}>
                  <option value="low">Thấp</option><option value="medium">Trung bình</option><option value="high">Cao</option><option value="urgent">Khẩn cấp</option>
                </Select>
              </Field>
            </div>
            <Field label="Mô tả" htmlFor="g3-new-desc"><Textarea id="g3-new-desc" rows={4} value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
            <div className="grid gap-4 md:grid-cols-2">
              <MemberPicker id="g3-new-collab" label="Người phối hợp" multiple value={collab} onChange={setCollab} exclude={assignee.map((a) => a.id)} />
              <div>
                <MemberPicker id="g3-new-reviewer" label="Người nghiệm thu (mặc định là người giao)" value={reviewer} onChange={(v) => setReviewer(v.slice(-1))} exclude={assignee.map((a) => a.id)} />
                {fe.reviewer_member_id ? <p className="mt-1 text-xs text-danger">{fe.reviewer_member_id}</p> : null}
              </div>
            </div>
            <Checkbox label="Cần nghiệm thu" description="Việc chỉ hoàn thành khi người nghiệm thu chấp thuận. Bỏ chọn cho việc đơn giản nếu dự án cho phép hoàn tất trực tiếp." checked={requiresReview} onChange={setRequiresReview} />
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Checklist (mỗi dòng một mục)" htmlFor="g3-new-checklist"><Textarea id="g3-new-checklist" rows={3} value={checklist} onChange={(e) => setChecklist(e.target.value)} /></Field>
              <div className="space-y-4">
                <Field label="Ước lượng công sức (giờ)" htmlFor="g3-new-est" hint="Dùng để tính tải công việc; để trống nếu chưa ước lượng"><Input id="g3-new-est" type="number" min={0} step={0.5} value={est} onChange={(e) => setEst(e.target.value)} /></Field>
                <Field label="Thẻ (phân tách bằng dấu phẩy)" htmlFor="g3-new-tags"><Input id="g3-new-tags" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="ABS, Tài liệu" /></Field>
              </div>
            </div>
            <div>
              <p className="mb-1.5 text-sm font-semibold text-navy">Tệp đính kèm</p>
              <DropZone onFiles={(f) => uploader.add(f)}>
                <div className="rounded-lg border border-dashed border-border-strong p-4 text-center text-sm text-muted">
                  Kéo thả tệp vào đây hoặc <button type="button" className="font-semibold text-primary hover:underline" onClick={() => inputRef.current?.click()}>chọn tệp</button>
                </div>
              </DropZone>
              <input ref={inputRef} type="file" multiple className="sr-only" aria-label="Chọn tệp đính kèm" onChange={(e) => { if (e.target.files?.length) uploader.add(e.target.files); e.target.value = ""; }} />
              <div className="mt-2 space-y-2">
                <UploadQueue uploader={uploader} />
                {files.files.map((f) => <FileChip key={f.id} file={f} compact onRemove={() => setFileIds((xs) => xs.filter((x) => x !== f.id))} />)}
              </div>
            </div>
          </div>
        </Card>
        {act.last.current && !Object.keys(fe).length ? <Notice tone="danger" title="Chưa tạo được công việc">{act.last.current.message}</Notice> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={() => router.back()}>Huỷ</Button>
          <Button icon={<Save className="h-4 w-4" />} loading={act.pending} disabledReason={title.trim().length < 3 ? "Nhập tên công việc (ít nhất 3 ký tự)" : null} onClick={() => submit("draft")}>Lưu nháp</Button>
          <Button type="submit" variant="primary" icon={<Send className="h-4 w-4" />} loading={act.pending} disabledReason={missing}>Giao việc</Button>
        </div>
      </form>
    </div>
  );
}
