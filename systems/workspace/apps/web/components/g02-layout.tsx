"use client";
/**
 * G02 Chat và Giao việc (bố cục TAKI ONE, màn hình từ mốc lg): hero + 3 cột
 * (danh sách hội thoại · hội thoại đang mở · công việc của kênh). Cột giữa dùng nguyên ConversationView nên gửi tin,
 * trả lời luồng, ghim, tạo việc từ tin nhắn… vẫn chạy như cũ. Cột phải chỉ đọc dữ liệu thật:
 * /conversations/:id/related (việc gắn kênh) và /tasks/:id (checklist, mô tả). Không có số giả.
 */
import * as React from "react";
import Link from "next/link";
import { CalendarDays, CheckCircle2, ChevronRight, Circle, ClipboardCheck, Flag, FolderKanban, FolderOpen, MessageSquareText, Plus, SquareCheckBig, UserRound } from "lucide-react";
import { useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { Avatar, StatusPill } from "@/components/common";
import type { TaskItemDto } from "@/components/g3-common";
import type { ConvDetail, RelatedDto } from "@/components/g1-shared";
import { dmy, timeOf } from "@/lib/format";

/** true khi bề ngang ≥ 1024px (mốc lg của Tailwind). */
export function useIsLg(): boolean {
  const [v, setV] = React.useState(false);
  React.useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const on = () => setV(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return v;
}

export function G02Hero({ workspace }: { workspace: string | null }) {
  const counts = useApi<{ counts: { all: number } }>("/tasks?view=all");
  const n = counts.data?.counts.all;
  const tab = "flex h-12 min-w-0 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-2xl px-4 text-[15px] font-semibold transition";
  return (
    <div className="relative shrink-0 overflow-hidden rounded-[24px] px-7 pb-4 pt-5 text-white shadow-[0_16px_36px_#0558e52b]" style={{ background: "radial-gradient(ellipse at 100% 0, #00e3dd8c, transparent 58%), linear-gradient(115deg, #0b2fb0, #0667ee 62%, #05a8dc)" }}>
      <div className="pointer-events-none absolute -right-40 -top-[430px] h-[620px] w-[620px] rounded-full border-[60px] border-white/5" />
      <div className="relative">
        <p className="flex items-center gap-1.5 text-[13.5px] text-white/85">Workspace <ChevronRight className="h-4 w-4" aria-hidden /> Trò chuyện</p>
        <h1 className="text-[30px] font-extrabold leading-tight tracking-[-0.6px]">Không gian phối hợp</h1>
        <p className="text-[15px] text-white/90">Chat nội bộ, phối hợp công việc và quản lý nhiệm vụ trong doanh nghiệp.</p>
      </div>
      <div className="relative mt-4 flex flex-wrap items-center gap-2">
        <nav aria-label="Mục không gian phối hợp" className="flex min-w-0 flex-[1_1_640px] gap-2">
          <span aria-current="page" className={`${tab} bg-white text-[#0755ec] shadow-[0_6px_16px_#00205522]`}><MessageSquareText className="h-5 w-5" aria-hidden />Trò chuyện</span>
          <Link href="/tasks" className={`${tab} border border-white/30 bg-white/10 hover:bg-white/20`}><SquareCheckBig className="h-5 w-5" aria-hidden />Công việc{n !== undefined ? ` (${n})` : ""}</Link>
          <Link href="/meetings" className={`${tab} border border-white/30 bg-white/10 hover:bg-white/20`}><CalendarDays className="h-5 w-5" aria-hidden />Lịch họp</Link>
          <Link href="/documents" className={`${tab} border border-white/30 bg-white/10 hover:bg-white/20`}><FolderOpen className="h-5 w-5" aria-hidden />Tệp & Tài liệu</Link>
        </nav>
        {workspace ? <span className="ml-auto inline-flex h-12 items-center gap-2 rounded-2xl bg-white px-4 text-[15px] font-bold text-[#0b2a6b]"><FolderKanban className="h-5 w-5 text-[#0755ec]" aria-hidden />Workspace: {workspace}</span> : null}
      </div>
    </div>
  );
}

export function G02Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[22px] border border-[#e3ebf7] bg-white shadow-[0_8px_24px_#0b2a6b0f] ${className}`}>{children}</div>;
}

interface TaskDetail extends TaskItemDto {
  description: string | null;
  checklist: { id: string; text: string; done: boolean }[];
  acceptance_criteria: { id: string; text: string; met: boolean }[];
}

const PRIORITY_TONE: Record<string, string> = { urgent: "bg-[#ffe4e4] text-[#c0262d]", high: "bg-[#fff1df] text-[#b45309]", medium: "bg-[#eef4ff] text-[#0755ec]", low: "bg-[#f1f4f9] text-[#5d6d86]" };

function Field({ icon, label, children }: { icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[132px_minmax(0,1fr)] items-center gap-2 py-1.5">
      <span className="flex items-center gap-2 text-[14px] text-[#33415c]">{icon}{label}</span>
      <div className="min-w-0 rounded-xl border border-[#dfe8f7] px-3 py-2 text-[14px] font-semibold text-[#0b2a6b]">{children}</div>
    </div>
  );
}

/** Cột phải: công việc gắn với kênh đang mở. */
export function G02TaskPanel({ convId }: { convId: string }) {
  const conv = useApi<ConvDetail>(`/conversations/${convId}`);
  const rel = useApi<RelatedDto>(`/conversations/${convId}/related`);
  const tasks = rel.data?.tasks ?? [];
  const open = tasks.filter((t) => t.status !== "done" && t.status !== "cancelled");
  const [pick, setPick] = React.useState<string | null>(null);
  const cur = tasks.find((t) => t.id === pick) ?? open[0] ?? tasks[0] ?? null;
  const detail = useApi<TaskDetail>(cur ? `/tasks/${cur.id}` : null);
  useRealtime(["task.updated", "resync"], () => { rel.reload(); detail.reload(); });
  const d = detail.data;
  const cl = d?.checklist_progress;
  const canCreate = Boolean(conv.data?.can.create_card);
  return (
    <G02Card>
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-[#eef2f8] px-5 py-4">
        <h2 className="flex items-center gap-2 text-[19px] font-bold text-[#0b2a6b]"><SquareCheckBig className="h-6 w-6 text-[#0755ec]" aria-hidden />Công việc</h2>
        {rel.data ? <span className="text-[13px] text-muted">{rel.data.open_task_count} việc đang mở trong kênh</span> : null}
      </header>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
        {rel.error ? <p className="rounded-xl bg-[#fff4e5] px-4 py-3 text-[14px] text-[#8a4b00]">Không đọc được công việc của kênh: {rel.error.message}</p>
          : !rel.data ? <div className="h-48 animate-pulse rounded-2xl bg-[#f2f6fd]" />
          : !cur ? (
            <div className="rounded-2xl bg-[#f5f8fe] px-4 py-8 text-center">
              <ClipboardCheck className="mx-auto h-8 w-8 text-[#8fb0ef]" aria-hidden />
              <p className="mt-2 text-[15px] font-semibold text-[#0b2a6b]">Kênh này chưa có công việc</p>
              <p className="mt-1 text-[13.5px] text-muted">Tạo việc từ một tin nhắn để có người chịu trách nhiệm, hạn và tiêu chí nghiệm thu.</p>
            </div>
          ) : (
            <>
              <div>
                <p className="text-[12.5px] font-semibold text-muted">{cur.code}{cur.project_name ? ` · ${cur.project_name}` : ""}</p>
                <Link href={`/tasks/${cur.id}`} className="block text-[21px] font-extrabold leading-snug text-[#0b2a6b] hover:underline">{cur.title}</Link>
                <div className="mt-2"><StatusPill status={cur.status} label={cur.status_label} /></div>
              </div>
              <div>
                <Field icon={<UserRound className="h-4 w-4" aria-hidden />} label="Người phụ trách">
                  {cur.assignee ? <span className="flex items-center gap-2"><Avatar member={cur.assignee} size={24} />{cur.assignee.display_name}</span> : "Chưa giao"}
                </Field>
                <Field icon={<CalendarDays className="h-4 w-4" aria-hidden />} label="Hạn hoàn thành">
                  {cur.due_at ? <span>{dmy(cur.due_at)} {timeOf(cur.due_at)}{d?.due_label ? <span className={`ml-1.5 text-[12.5px] ${d.due_label.tone === "danger" ? "text-[#c0262d]" : d.due_label.tone === "warning" ? "text-[#b45309]" : "text-muted"}`}>· {d.due_label.text}</span> : null}</span> : "Chưa có hạn"}
                </Field>
                <Field icon={<Flag className="h-4 w-4" aria-hidden />} label="Ưu tiên">
                  <span className={`inline-flex rounded-lg px-2 py-0.5 ${PRIORITY_TONE[cur.priority] ?? PRIORITY_TONE.low}`}>{cur.priority_label}</span>
                </Field>
                <Field icon={<FolderKanban className="h-4 w-4" aria-hidden />} label="Dự án">
                  {d?.project?.id ? <Link href={`/projects/${d.project.id}`} className="text-[#0755ec] hover:underline">{d.project.name ?? d.project.code}</Link> : cur.project_name ?? "Chưa có"}
                </Field>
              </div>

              {detail.error ? <p className="rounded-xl bg-[#fff4e5] px-4 py-3 text-[14px] text-[#8a4b00]">Không đọc được chi tiết việc: {detail.error.message}</p> : !d ? <div className="h-28 animate-pulse rounded-2xl bg-[#f2f6fd]" /> : (
                <>
                  <div>
                    <p className="text-[16px] font-bold text-[#0b2a6b]">Danh sách công việc con{cl && cl.total ? ` (${cl.done}/${cl.total})` : ""}</p>
                    {cl && cl.total ? (
                      <>
                        <div className="mt-2 flex items-center gap-3">
                          <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-[#e6edf8]"><div className="h-full rounded-full bg-gradient-to-r from-[#16b364] to-[#2bd38a]" style={{ width: `${cl.percent ?? 0}%` }} /></div>
                          <span className="text-[14px] font-bold text-[#0b2a6b]">{cl.percent ?? 0}%</span>
                        </div>
                        <ul className="mt-2 space-y-1.5">
                          {d.checklist.map((c) => (
                            <li key={c.id} className="flex items-start gap-2.5 text-[14px] text-[#142544]">
                              {c.done ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#16b364]" aria-label="Đã xong" /> : <Circle className="mt-0.5 h-5 w-5 shrink-0 text-[#b6c4dc]" aria-label="Chưa xong" />}
                              <span className={c.done ? "" : "font-medium"}>{c.text}</span>
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : <p className="mt-1 text-[13.5px] text-muted">Chưa có công việc con. Tiến độ tự báo: {cur.progress}%.</p>}
                  </div>
                  <div className="rounded-2xl border border-[#e3ebf7] bg-[#f8fafe] px-4 py-3">
                    <p className="text-[15px] font-bold text-[#0b2a6b]">Ghi chú</p>
                    <p className="mt-1 whitespace-pre-line text-[13.5px] leading-relaxed text-[#33415c]">{d.description || "Chưa có mô tả."}</p>
                    {d.acceptance_criteria.length ? <p className="mt-2 text-[12.5px] text-muted">Tiêu chí nghiệm thu: {d.acceptance_criteria.filter((a) => a.met).length}/{d.acceptance_criteria.length} đạt</p> : null}
                  </div>
                </>
              )}

              {tasks.length > 1 ? (
                <div>
                  <p className="mb-1.5 text-[14px] font-bold text-[#0b2a6b]">Việc khác trong kênh</p>
                  <ul className="space-y-1">
                    {tasks.filter((t) => t.id !== cur.id).map((t) => (
                      <li key={t.id}>
                        <button type="button" onClick={() => setPick(t.id)} className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13.5px] hover:bg-[#f3f7ff]">
                          <span className="min-w-0"><span className="block truncate font-semibold text-[#0b2a6b]">{t.title}</span><span className="text-[12px] text-muted">{t.code} · {t.assignee?.display_name ?? "Chưa giao"}</span></span>
                          <StatusPill status={t.status} label={t.status_label} />
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </>
          )}
      </div>
      <footer className="flex shrink-0 gap-2 border-t border-[#eef2f8] px-5 py-3">
        {cur ? <Link href={`/tasks/${cur.id}`} className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl border-[1.5px] border-[#bcd0f5] text-[15px] font-bold text-[#0755ec] hover:bg-[#f3f7ff]">Mở công việc</Link> : null}
        {canCreate ? <Link href={`/chat/${convId}/assign`} className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#0b3fd6] to-[#0a6cff] text-[15px] font-bold text-white hover:brightness-110"><Plus className="h-5 w-5" aria-hidden />Tạo công việc</Link> : null}
      </footer>
    </G02Card>
  );
}
