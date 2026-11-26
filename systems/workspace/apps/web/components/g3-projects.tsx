"use client";
/** Danh sách dự án đọc được (/projects) + tạo dự án (quyền project.create). Tiến độ = trung bình tiến độ các việc chưa huỷ. */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarDays, FolderKanban, Plus, Star, Users } from "lucide-react";
import { Button, Checkbox, Field, Input, Modal, Select, Textarea, cn, useToast } from "@taki/design-system";
import { api, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dmy } from "@/lib/format";
import { ApiState, PageHeader } from "./page";
import { Avatar, EmptyHint, MemberPicker, SearchBox, type MemberLite } from "./common";
import { ProgressLine, useG3Action } from "./g3-common";

export interface ProjectDto {
  id: string;
  code: string;
  name: string;
  description: string | null;
  department: { id: string; name: string | null } | null;
  owner: MemberLite | null;
  start_date: string | null;
  end_date: string | null;
  status: string;
  allow_direct_complete: boolean;
  visibility: string;
  task_prefix: string;
  color: string | null;
  conversation_id: string | null;
  member_count: number;
  starred: boolean;
  my_role: string;
  is_member: boolean;
  can_manage: boolean;
  progress: number | null;
  counts: { total: number; done: number; overdue: number; by_status: Record<string, number> };
  version: number;
}

export function ProjectsList() {
  const [q, setQ] = React.useState("");
  const [status, setStatus] = React.useState("active");
  const state = useApi<{ items: ProjectDto[]; can_create: boolean }>(`/projects?status=${status}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ""}`);
  useRealtime(["task.updated", "resync"], () => state.reload());
  const [createOpen, setCreateOpen] = React.useState(false);
  return (
    <div>
      <PageHeader
        title={<span className="inline-flex items-center gap-2"><FolderKanban className="h-7 w-7 text-primary" aria-hidden />Dự án</span>}
        subtitle="Dự án bạn tham gia hoặc được xem theo phòng ban"
        actions={<Button variant="primary" icon={<Plus className="h-4 w-4" />} disabledReason={state.data && !state.data.can_create ? "Vai trò của bạn chưa có quyền tạo dự án" : null} onClick={() => setCreateOpen(true)}>Tạo dự án</Button>}
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <SearchBox className="w-full sm:w-72" value={q} onChange={setQ} placeholder="Tìm dự án…" label="Tìm dự án" />
        <label htmlFor="g3-prj-status" className="sr-only">Trạng thái dự án</label>
        <Select id="g3-prj-status" className="w-auto" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="active">Đang chạy</option><option value="completed">Đã kết thúc</option><option value="archived">Đã lưu trữ</option><option value="all">Tất cả</option>
        </Select>
      </div>
      <ApiState state={state}>
        {(d) => d.items.length ? (
          <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {d.items.map((p) => (
              <li key={p.id} className="flex flex-col rounded-lg border border-border bg-surface p-4 shadow-card">
                <div className="flex items-start gap-3">
                  <span className="mt-1 h-3 w-3 shrink-0 rounded-full" style={{ background: p.color ?? "#1260E8" }} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <Link href={`/projects/${p.id}`} className="block font-bold text-navy hover:text-primary hover:underline">{p.name}</Link>
                    <p className="text-xs text-muted">{p.code} · {p.department?.name ?? "Chưa gắn phòng"} · mã việc {p.task_prefix}-</p>
                  </div>
                  {p.starred ? <Star className="h-5 w-5 shrink-0 fill-warning text-warning" aria-label="Đã gắn sao" /> : null}
                </div>
                {p.description ? <p className="mt-2 line-clamp-2 text-sm text-text">{p.description}</p> : null}
                <div className="mt-3"><ProgressLine value={p.progress ?? 0} label={`Tiến độ dự án ${p.progress ?? 0}%`} /></div>
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
                  <span className="inline-flex items-center gap-1"><CalendarDays className="h-3.5 w-3.5" aria-hidden />{dmy(p.start_date)} - {dmy(p.end_date)}</span>
                  <span className="inline-flex items-center gap-1"><Users className="h-3.5 w-3.5" aria-hidden />{p.member_count} thành viên</span>
                  <span>{p.counts.done}/{p.counts.total} việc xong</span>
                  {p.counts.overdue ? <span className="font-semibold text-danger">{p.counts.overdue} quá hạn</span> : null}
                </div>
                <div className="mt-3 flex items-center justify-between border-t border-border pt-3">
                  <span className="flex items-center gap-2 text-xs text-muted"><Avatar member={p.owner} size={24} />Phụ trách: {p.owner?.display_name}</span>
                  <Link href={`/projects/${p.id}`} className="text-sm font-semibold text-primary hover:underline">Mở bảng</Link>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div className="rounded-lg border border-border bg-surface"><EmptyHint icon={<FolderKanban className="h-6 w-6" />} title="Chưa có dự án phù hợp" description={d.can_create ? "Tạo dự án để gom công việc theo bảng Kanban." : "Khi được thêm vào dự án, dự án sẽ hiện ở đây."} /></div>
        )}
      </ApiState>
      <CreateProjectDialog open={createOpen} onClose={() => setCreateOpen(false)} />
    </div>
  );
}

function CreateProjectDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const ref = useApi<{ departments: { id: string; name: string }[] }>(open ? "/reference" : null);
  const [name, setName] = React.useState("");
  const [code, setCode] = React.useState("");
  const [prefix, setPrefix] = React.useState("");
  const [desc, setDesc] = React.useState("");
  const [dept, setDept] = React.useState("");
  const [start, setStart] = React.useState("");
  const [end, setEnd] = React.useState("");
  const [direct, setDirect] = React.useState(true);
  const [members, setMembers] = React.useState<MemberLite[]>([]);
  const act = useG3Action(async (key: string) => (await api.post<ProjectDto>("/projects", { name: name.trim(), code: code.trim().toUpperCase(), task_prefix: prefix.trim().toUpperCase(), description: desc.trim() || null, department_id: dept || null, start_date: start || null, end_date: end || null, allow_direct_complete: direct, member_ids: members.map((m) => m.id) }, key)).data);
  const fe = act.last.current?.fieldErrors ?? {};
  const why = name.trim().length < 3 ? "Nhập tên dự án (ít nhất 3 ký tự)" : !/^[A-Za-z0-9]{2,16}$/.test(code.trim()) ? "Mã dự án 2-16 ký tự chữ/số" : !/^[A-Za-z]{2,6}$/.test(prefix.trim()) ? "Tiền tố mã việc 2-6 chữ cái" : null;
  return (
    <Modal open={open} onClose={onClose} title="Tạo dự án" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={why} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: `Đã tạo dự án ${r.name}` }); onClose(); router.push(`/projects/${r.id}`); } }}>Tạo dự án</Button></>}>
      <div className="space-y-4">
        <Field label="Tên dự án" htmlFor="g3-np-name" required error={fe.name}><Input id="g3-np-name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Mã dự án" htmlFor="g3-np-code" required error={fe.code} hint="Ví dụ TET27"><Input id="g3-np-code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} /></Field>
          <Field label="Tiền tố mã việc" htmlFor="g3-np-prefix" required error={fe.task_prefix} hint="Ví dụ CT → mã việc CT-1"><Input id="g3-np-prefix" value={prefix} onChange={(e) => setPrefix(e.target.value.toUpperCase())} /></Field>
        </div>
        <Field label="Mô tả" htmlFor="g3-np-desc"><Textarea id="g3-np-desc" rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Phòng ban" htmlFor="g3-np-dept"><Select id="g3-np-dept" value={dept} onChange={(e) => setDept(e.target.value)}><option value="">Phòng của tôi</option>{(ref.data?.departments ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>
          <Field label="Bắt đầu" htmlFor="g3-np-start"><Input id="g3-np-start" type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <Field label="Kết thúc" htmlFor="g3-np-end" error={fe.end_date}><Input id="g3-np-end" type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
        </div>
        <MemberPicker id="g3-np-members" label="Thành viên" multiple value={members} onChange={setMembers} />
        <Checkbox label="Cho phép hoàn tất trực tiếp việc đơn giản" description="Việc không yêu cầu nghiệm thu được người làm bấm Hoàn thành." checked={direct} onChange={setDirect} />
      </div>
    </Modal>
  );
}

export function StarButton({ project, onChanged }: { project: ProjectDto; onChanged: () => void }) {
  const act = useG3Action(async (key: string) => (await api.post(`/projects/${project.id}/star`, { starred: !project.starred }, key)).data);
  return (
    <button type="button" aria-pressed={project.starred} aria-label={project.starred ? "Bỏ gắn sao dự án" : "Gắn sao dự án"} disabled={!project.is_member || act.pending} title={project.is_member ? undefined : "Chỉ thành viên dự án được gắn sao"}
      onClick={async () => { if (await act.run()) onChanged(); }} className={cn("grid h-9 w-9 place-items-center rounded-md hover:bg-subtle disabled:opacity-50", project.starred ? "text-warning" : "text-muted")}>
      <Star className={cn("h-6 w-6", project.starred && "fill-warning")} />
    </button>
  );
}
