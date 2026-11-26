"use client";
/**
 * M27 Đánh giá và trao đổi định kỳ: tab Đánh giá của tôi / Đánh giá thành viên / Lịch sử đánh giá.
 * Thẻ người + kỳ + thời gian + trạng thái (5 bước); hai cột Tự đánh giá và Đánh giá của quản lý; trao đổi, kế hoạch phát triển,
 * yêu cầu xem xét (giữ bản đã chốt), lịch sử phiên bản. Nút theo bước và vai trò (server quyết định qua actions).
 * Nhân sự quản lý chu kỳ thấy tiến độ theo số lượng, không đọc nội dung nếu không có quyền đọc đánh giá.
 */
import * as React from "react";
import { CalendarRange, Check, ClipboardCheck, FileSignature, History, MessageCircle, PenLine, RotateCcw, Scale, Send, ShieldQuestion, Upload, User } from "lucide-react";
import { Button, Card, EmptyState, Field, Input, Modal, Notice, Select, StatusBadge, Tabs, Textarea, cn, useToast } from "@taki/design-system";
import { api, qs, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dmy } from "@/lib/format";
import { ApiState, PageHeader } from "./page";
import { Avatar, DropZone, FileChip, UploadQueue, useFiles, useUploader, type MemberLite } from "./common";
import { EvidenceFiles, dateRange, dateTime, pct } from "./g6-shared";

interface Assessment { score_pct: number | null; summary: string; strengths: string[]; improvements: string[]; evidence_file_ids: string[]; submitted_at: string | null; revised_at: string | null; submitted: boolean }
type AssessmentView = Assessment | { hidden: true; note: string } | null;
interface CycleDto { id: string; name: string; status: string; status_label: string; period_label: string | null; period_code: string | null; start_date: string; end_date: string }
type Act = { allowed: boolean; reason: string | null };
interface ReviewDto {
  id: string; cycle: CycleDto | null; member: (MemberLite & { title?: string | null; department_name?: string | null }) | null; manager: MemberLite | null; viewer_role: "self" | "manager" | "hr_reader";
  stage: string; stage_label: string; steps: { key: string; label: string; state: "done" | "current" | "todo" | "appeal" }[]; version_no: number; version: number;
  self_assessment: AssessmentView; manager_assessment: AssessmentView; discussion: { notes: string; held_at: string | null; recorded_by: MemberLite | null } | null;
  development_plan: { text: string; due_date?: string | null }[]; employee_feedback: string | null; employee_confirmed_at: string | null; manager_confirmed_at: string | null; closed_at: string | null;
  appeal: { reason: string; requested_at: string | null; requested_by: MemberLite | null; resolved_at: string | null; resolution: string | null; resolved_by: MemberLite | null } | null;
  versions: { id: string; version_no: number; reason: string | null; created_by: MemberLite | null; created_at: string; self_score: number | null; manager_score: number | null; closed_at: string | null }[];
  kpi_result: { total: number | null; reason_null: string | null; period_code: string | null };
  actions: Record<"save_self" | "submit_self" | "save_manager" | "submit_manager" | "return_self" | "record_discussion" | "feedback" | "confirm" | "appeal" | "resolve_appeal", Act>;
  notes: string[];
}
interface ItemDto { id: string; cycle: CycleDto; member: MemberLite | null; manager: MemberLite | null; relation: string; stage: string; stage_label: string; self_score: number | null; manager_score: number | null; version_no: number; versions: number; closed_at: string | null; updated_at: string | null }
interface ListDto { tab: string; cycles: CycleDto[]; cycle: CycleDto | null; mine: ReviewDto | null; team: ItemDto[]; history: ItemDto[]; counts: { mine: number; team: number; history: number }; can: { manage_cycle: boolean; read_all: boolean }; notes: string[] }
interface ProgressDto { cycle: CycleDto; total: number; closed: number; completion_rate: number | null; by_stage: { stage: string; label: string; count: number }[]; by_department: { department_id: string | null; name: string; total: number; closed: number }[]; overdue_open: number; content_access: boolean; note: string | null }

type Tab = "mine" | "team" | "history";
const isShown = (a: AssessmentView): a is Assessment => Boolean(a && !("hidden" in a));
const STAGE_TONE: Record<string, "info" | "warning" | "success" | "pending" | "danger"> = { self_review: "pending", manager_review: "info", discussion: "info", confirmation: "warning", closed: "success", appeal: "danger" };

export function ReviewsScreen() {
  const [url, setUrl] = useUrlState({ tab: "mine", cycle_id: "", review_id: "" });
  const tab = (["mine", "team", "history"].includes(url.tab) ? url.tab : "mine") as Tab;
  const list = useApi<ListDto>(`/performance/reviews${qs({ tab, cycle_id: url.cycle_id || null })}`);
  const detail = useApi<ReviewDto>(url.review_id && !(tab === "mine" && list.data?.mine?.id === url.review_id) ? `/performance/reviews/${url.review_id}` : null);
  const reload = () => { list.reload(); if (url.review_id) detail.reload(); };
  useRealtime(["performance.updated", "notification.created", "resync"], reload);
  return (
    <div className="mx-auto max-w-[1400px]">
      <PageHeader title="Đánh giá định kỳ" subtitle="Tự đánh giá → quản lý đánh giá → trao đổi → xác nhận → chốt" />
      <ApiState state={list}>
        {(l) => (
          <div className="space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <Tabs<Tab> value={tab} onChange={(t) => setUrl({ tab: t === "mine" ? null : t, review_id: null })} className="min-w-0 flex-1" tabs={[{ key: "mine", label: "Đánh giá của tôi" }, { key: "team", label: "Đánh giá thành viên", badge: l.counts.team ? <StatusBadge tone="info" icon={false}>{l.counts.team}</StatusBadge> : undefined }, { key: "history", label: "Lịch sử đánh giá" }]} />
              <label className="text-sm" htmlFor="g6-cycle"><span className="sr-only">Chu kỳ đánh giá</span>
                <Select id="g6-cycle" value={l.cycle?.id ?? ""} onChange={(e) => setUrl({ cycle_id: e.target.value, review_id: null })} className="h-10 min-w-[220px]">
                  {l.cycles.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.status_label})</option>)}
                </Select>
              </label>
            </div>
            {l.can.manage_cycle || l.can.read_all ? <CycleProgress cycleId={l.cycle?.id ?? null} /> : null}
            {tab === "mine" && url.review_id && l.mine?.id !== url.review_id ? (
              <>
                <Button size="sm" onClick={() => setUrl({ review_id: null })}>Về đánh giá của tôi</Button>
                <ApiState state={detail}>{(r) => <ReviewDetail r={r} onChanged={reload} />}</ApiState>
              </>
            ) : tab === "mine" ? (
              l.mine ? <ReviewDetail r={l.mine} onChanged={reload} /> : <Card><EmptyState icon={<ClipboardCheck className="h-6 w-6" />} title="Chưa có đánh giá của bạn trong chu kỳ này" description="Nhân sự mở đánh giá khi chu kỳ bắt đầu; bạn sẽ nhận thông báo để tự đánh giá." /></Card>
            ) : (
              <>
                <ReviewList items={tab === "team" ? l.team : l.history} selected={url.review_id} onSelect={(id) => setUrl({ review_id: id })} history={tab === "history"} readAll={l.can.read_all} />
                {url.review_id ? <ApiState state={detail}>{(r) => <ReviewDetail r={r} onChanged={reload} />}</ApiState> : null}
              </>
            )}
            <p className="text-xs text-muted">{l.notes.join(" ")}</p>
          </div>
        )}
      </ApiState>
    </div>
  );
}

function CycleProgress({ cycleId }: { cycleId: string | null }) {
  const st = useApi<ProgressDto>(cycleId ? `/performance/cycles/${cycleId}/progress` : null);
  if (!cycleId) return null;
  return (
    <ApiState state={st} skeletonRows={2}>
      {(p) => (
        <Card title={`Tiến độ chu kỳ · ${p.cycle.name}`} subtitle={`${p.closed}/${p.total} đánh giá đã chốt (${pct(p.completion_rate, "N/A")})${p.overdue_open ? ` · ${p.overdue_open} chưa chốt sau hạn` : ""}`} icon={<Scale className="h-5 w-5" />}>
          <ul className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {p.by_stage.map((s) => <li key={s.stage} className="rounded-md border border-border px-3 py-2"><p className="text-xs text-muted">{s.label}</p><p className="text-xl font-bold tabular-nums text-navy">{s.count}</p></li>)}
          </ul>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[420px] text-sm">
              <thead className="bg-table-head text-xs text-navy"><tr><th scope="col" className="px-3 py-2 text-left">Phòng ban</th><th scope="col" className="px-3 py-2 text-right">Tổng</th><th scope="col" className="px-3 py-2 text-right">Đã chốt</th></tr></thead>
              <tbody className="divide-y divide-border">{p.by_department.map((d) => <tr key={d.name}><td className="px-3 py-2">{d.name}</td><td className="px-3 py-2 text-right tabular-nums">{d.total}</td><td className="px-3 py-2 text-right tabular-nums">{d.closed}</td></tr>)}</tbody>
            </table>
          </div>
          {p.note ? <Notice tone="info" className="mt-3">{p.note}</Notice> : null}
        </Card>
      )}
    </ApiState>
  );
}

function ReviewList({ items, selected, onSelect, history, readAll }: { items: ItemDto[]; selected: string; onSelect: (id: string) => void; history: boolean; readAll: boolean }) {
  if (!items.length) return <Card><EmptyState icon={<User className="h-6 w-6" />} title={history ? "Chưa có đánh giá đã chốt" : "Không có đánh giá thành viên"} description={history ? "Đánh giá đã chốt và các phiên bản xem xét lại hiển thị tại đây." : readAll ? "Chu kỳ chưa có đánh giá." : "Bạn chỉ thấy đánh giá của người mình quản lý trực tiếp."} /></Card>;
  return (
    <Card bodyClassName="p-0">
      <ul className="divide-y divide-border">
        {items.map((it) => (
          <li key={it.id}>
            <button type="button" onClick={() => onSelect(it.id)} aria-current={selected === it.id ? "true" : undefined} className={cn("grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-5 py-3 text-left hover:bg-subtle sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto_auto]", selected === it.id && "bg-primary-soft")}>
              <span className="flex min-w-0 items-center gap-3"><Avatar member={it.member} size={36} /><span className="min-w-0"><span className="block truncate font-semibold text-navy">{it.member?.display_name}</span><span className="block truncate text-xs text-muted">{history ? it.cycle.name : `Quản lý: ${it.manager?.display_name ?? ""}`}{it.relation === "hr_reader" ? " · quyền đọc Nhân sự" : ""}</span></span></span>
              <span className="hidden text-sm text-muted sm:block">Tự đánh giá {it.self_score === null ? "chưa gửi" : `${it.self_score}%`} · Quản lý {it.manager_score === null ? "chưa gửi" : `${it.manager_score}%`}</span>
              <span className="hidden text-xs text-muted sm:block">{it.versions ? `${it.versions} phiên bản` : ""}</span>
              <StatusBadge tone={STAGE_TONE[it.stage] ?? "neutral"}>{it.stage_label}</StatusBadge>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function linesOf(s: string): string[] {
  return s.split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 10);
}

export function ReviewDetail({ r, onChanged }: { r: ReviewDto; onChanged: () => void }) {
  const toast = useToast();
  const a = r.actions;
  const [dialog, setDialog] = React.useState<null | "feedback" | "appeal" | "return" | "resolve" | "discussion">(null);
  const [text, setText] = React.useState("");
  const selfRef = React.useRef<{ save: () => Promise<number | null>; dirty: () => boolean } | null>(null);
  const mgrRef = React.useRef<{ save: () => Promise<number | null>; dirty: () => boolean } | null>(null);
  const post = useAction(async (key: string, path: string, body: Record<string, unknown>) => api.post(`/performance/reviews/${r.id}/${path}`, body, key));
  const done = (title: string) => { toast.push({ tone: "success", title }); setDialog(null); onChanged(); };
  const failed = () => { if ((post.error as ApiError | null)?.code === "VERSION_CONFLICT") onChanged(); };

  const submit = async (kind: "self" | "manager") => {
    const ref = kind === "self" ? selfRef.current : mgrRef.current;
    let version: number | null = r.version;
    if (ref?.dirty()) version = await ref.save();
    if (version === null) return;
    const res = await post.run(kind === "self" ? "submit-self" : "submit-manager", { expected_version: version });
    if (res) done(kind === "self" ? "Đã gửi tự đánh giá cho quản lý" : "Đã gửi đánh giá cho nhân viên"); else failed();
  };
  const simple = async (path: string, body: Record<string, unknown>, title: string) => {
    const res = await post.run(path, { ...body, expected_version: r.version });
    if (res) done(title); else failed();
  };
  const dlg: Record<string, { title: string; label: string; path: string; field: string; min: number; ok: string; hint?: string }> = {
    feedback: { title: "Phản hồi về đánh giá", label: "Phản hồi của bạn", path: "feedback", field: "body", min: 2, ok: "Đã gửi phản hồi" },
    appeal: { title: "Yêu cầu xem xét", label: "Lý do yêu cầu xem xét", path: "appeal", field: "reason", min: 10, ok: "Đã gửi yêu cầu xem xét", hint: "Bản đã chốt được giữ nguyên trong lịch sử; yêu cầu mở phiên bản mới để quản lý xem xét." },
    return: { title: "Trả lại để bổ sung", label: "Nội dung cần bổ sung", path: "return-self", field: "reason", min: 5, ok: "Đã trả lại phần tự đánh giá" },
    resolve: { title: "Xử lý yêu cầu xem xét", label: "Kết quả xem xét", path: "resolve-appeal", field: "resolution", min: 5, ok: "Đã chốt lại đánh giá", hint: "Điều chỉnh phần đánh giá của quản lý (nếu cần) trước khi chốt lại. Hệ thống lưu phiên bản mới, giữ bản cũ." },
    discussion: { title: "Ghi biên bản trao đổi", label: "Nội dung đã trao đổi và thống nhất", path: "discussion", field: "notes", min: 5, ok: "Đã ghi biên bản, chờ hai bên xác nhận" }
  };
  const cur = dialog ? dlg[dialog] : null;

  return (
    <div className="space-y-5">
      {/* Thẻ người, kỳ, thời gian, trạng thái */}
      <section className="grid gap-4 rounded-lg border border-border bg-surface p-4 shadow-card md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1.2fr)_auto] md:items-center">
        <div className="flex min-w-0 items-center gap-3"><Avatar member={r.member} size={52} /><div className="min-w-0"><p className="truncate text-lg font-bold text-navy">{r.member?.display_name}</p><p className="truncate text-sm text-muted">{r.member?.title ?? ""}</p></div></div>
        <div className="flex items-center gap-3 md:border-l md:border-border md:pl-4"><FileSignature className="h-5 w-5 shrink-0 text-primary" aria-hidden /><div><p className="text-xs text-muted">Kỳ đánh giá</p><p className="font-semibold text-navy">{r.cycle?.period_label ?? r.cycle?.name}</p></div></div>
        <div className="flex items-center gap-3 md:border-l md:border-border md:pl-4"><CalendarRange className="h-5 w-5 shrink-0 text-primary" aria-hidden /><div><p className="text-xs text-muted">Thời gian đánh giá</p><p className="font-semibold text-navy">{r.cycle ? dateRange(r.cycle.start_date, r.cycle.end_date) : "N/A"}</p></div></div>
        <div className="rounded-lg bg-primary-soft px-5 py-3 text-center"><p className="text-xs text-muted">Trạng thái</p><p className="font-bold text-primary">{r.stage_label}</p>{r.version_no > 1 ? <p className="text-xs text-muted">Phiên bản {r.version_no}</p> : null}</div>
      </section>
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-2" aria-label="Các bước đánh giá">
        {r.steps.map((s, i) => (
          <li key={s.key} className="flex items-center gap-2">
            <span className={cn("grid h-7 w-7 place-items-center rounded-full text-xs font-bold", s.state === "done" ? "bg-success text-white" : s.state === "current" ? "bg-primary text-white" : s.state === "appeal" ? "bg-danger text-white" : "bg-subtle text-muted")} aria-hidden>{s.state === "done" ? <Check className="h-4 w-4" /> : i + 1}</span>
            <span className={cn("text-sm", s.state === "current" || s.state === "appeal" ? "font-semibold text-navy" : "text-muted")}>{s.label}{s.state === "appeal" ? " (đang xem xét lại)" : ""}<span className="sr-only">{s.state === "done" ? ": đã xong" : s.state === "current" ? ": bước hiện tại" : ""}</span></span>
            {i < r.steps.length - 1 ? <span className="mx-1 hidden h-px w-6 bg-border-strong sm:block" aria-hidden /> : null}
          </li>
        ))}
      </ol>
      {r.viewer_role === "hr_reader" ? <Notice tone="info">Bạn xem với quyền đọc đánh giá của Nhân sự; không sửa nội dung của nhân viên hoặc quản lý.</Notice> : null}

      <div className="grid gap-5 lg:grid-cols-2">
        <Card title={`Tự đánh giá (${r.member?.display_name ?? ""})`} icon={<PenLine className="h-5 w-5" />}>
          {r.viewer_role === "self" && a.save_self.allowed ? <SelfForm ref={selfRef} r={r} onSaved={onChanged} /> : <AssessmentBlock a={r.self_assessment} kind="self" />}
        </Card>
        <Card title={`Đánh giá của quản lý (${r.manager?.display_name ?? ""})`} icon={<User className="h-5 w-5" />}>
          {r.viewer_role === "manager" && a.save_manager.allowed ? <ManagerForm ref={mgrRef} r={r} onSaved={onChanged} /> : <AssessmentBlock a={r.manager_assessment} kind="manager" />}
          <div className="mt-4 border-t border-border pt-3">
            <p className="text-sm font-semibold text-navy">Phản hồi (tuỳ chọn)</p>
            {r.employee_feedback ? <p className="mt-1 whitespace-pre-wrap rounded-md border border-border bg-subtle px-3 py-2 text-sm text-text">{r.employee_feedback}</p> : <p className="mt-1 text-sm text-muted">Nhân viên chưa gửi phản hồi.</p>}
          </div>
        </Card>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <Card title="Trao đổi và kế hoạch phát triển" icon={<MessageCircle className="h-5 w-5" />}>
          {r.discussion ? <div className="text-sm"><p className="whitespace-pre-wrap text-text">{r.discussion.notes}</p><p className="mt-1 text-xs text-muted">{r.discussion.recorded_by?.display_name} ghi lúc {dateTime(r.discussion.held_at)}</p></div> : <p className="text-sm text-muted">Chưa có biên bản trao đổi.</p>}
          <p className="mt-4 text-sm font-semibold text-navy">Kế hoạch phát triển</p>
          {r.development_plan.length ? <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-text">{r.development_plan.map((p, i) => <li key={i}>{p.text}{p.due_date ? <span className="text-muted"> · hạn {dmy(p.due_date)}</span> : null}</li>)}</ul> : <p className="mt-1 text-sm text-muted">Chưa có.</p>}
          <p className="mt-4 text-sm text-muted">Kết quả KPI kỳ (tham khảo): <b className={r.kpi_result.total === null ? "text-warning" : "text-navy"}>{r.kpi_result.total === null ? `Chưa đủ dữ liệu (${r.kpi_result.reason_null})` : pct(r.kpi_result.total)}</b></p>
          <p className="mt-1 text-xs text-muted">Xác nhận: nhân viên {r.employee_confirmed_at ? dateTime(r.employee_confirmed_at) : "chưa"} · quản lý {r.manager_confirmed_at ? dateTime(r.manager_confirmed_at) : "chưa"}{r.closed_at ? ` · chốt ${dateTime(r.closed_at)}` : ""}</p>
        </Card>
        <Card title="Xem xét lại và lịch sử phiên bản" icon={<History className="h-5 w-5" />}>
          {r.appeal ? (
            <div className={cn("rounded-md px-3 py-2 text-sm", r.appeal.resolved_at ? "bg-success-soft" : "bg-warning-soft")}>
              <p className="font-semibold text-navy">Yêu cầu xem xét · {dateTime(r.appeal.requested_at)}</p>
              <p className="text-text">{r.appeal.reason}</p>
              {r.appeal.resolution ? <p className="mt-1 text-text"><b>Kết quả:</b> {r.appeal.resolution} <span className="text-xs text-muted">({r.appeal.resolved_by?.display_name}, {dateTime(r.appeal.resolved_at)})</span></p> : <p className="mt-1 text-xs text-muted">Đang chờ quản lý xử lý.</p>}
            </div>
          ) : null}
          {r.versions.length ? (
            <ul className="mt-3 space-y-2 text-sm">
              {r.versions.map((v) => <li key={v.id} className="rounded-md border border-border px-3 py-2"><p className="font-semibold text-navy">Phiên bản {v.version_no} · {dateTime(v.created_at)}</p><p className="text-text">Tự đánh giá {v.self_score ?? "N/A"}% · Quản lý {v.manager_score ?? "N/A"}%</p>{v.reason ? <p className="text-xs text-muted">{v.reason}</p> : null}</li>)}
            </ul>
          ) : <p className="mt-2 text-sm text-muted">Chưa có bản đã chốt.</p>}
        </Card>
      </div>

      {/* Hành động theo bước và vai trò */}
      <div className="flex flex-wrap justify-end gap-2">
        {r.viewer_role === "self" ? (
          <>
            <Button icon={<MessageCircle className="h-4 w-4" />} onClick={() => { setText(r.employee_feedback ?? ""); setDialog("feedback"); }} disabledReason={a.feedback.reason}>Phản hồi</Button>
            {r.stage === "closed" ? <Button variant="warning" icon={<ShieldQuestion className="h-4 w-4" />} onClick={() => { setText(""); setDialog("appeal"); }} disabledReason={a.appeal.reason}>Yêu cầu xem xét</Button> : null}
            {r.stage === "confirmation" ? <Button variant="primary" icon={<Check className="h-4 w-4" />} loading={post.pending} disabledReason={a.confirm.reason} onClick={() => simple("confirm", {}, "Đã xác nhận đánh giá")}>Xác nhận</Button> : null}
            {r.stage === "self_review" ? <Button variant="primary" icon={<Send className="h-4 w-4" />} loading={post.pending} disabledReason={a.save_self.allowed ? null : a.submit_self.reason} onClick={() => submit("self")}>Gửi đánh giá</Button> : null}
          </>
        ) : r.viewer_role === "manager" ? (
          <>
            {r.stage === "manager_review" ? <Button icon={<RotateCcw className="h-4 w-4" />} onClick={() => { setText(""); setDialog("return"); }} disabledReason={a.return_self.reason}>Trả lại để bổ sung</Button> : null}
            {r.stage === "discussion" ? <Button variant="primary" icon={<MessageCircle className="h-4 w-4" />} onClick={() => { setText(r.discussion?.notes ?? ""); setDialog("discussion"); }} disabledReason={a.record_discussion.reason}>Ghi biên bản trao đổi</Button> : null}
            {r.stage === "confirmation" ? <Button variant="primary" icon={<Check className="h-4 w-4" />} loading={post.pending} disabledReason={a.confirm.reason} onClick={() => simple("confirm", {}, "Đã xác nhận đánh giá")}>Xác nhận</Button> : null}
            {r.stage === "appeal" ? <Button variant="primary" icon={<Check className="h-4 w-4" />} onClick={async () => { if (mgrRef.current?.dirty()) { const v = await mgrRef.current.save(); if (v === null) return; } setText(""); setDialog("resolve"); }} disabledReason={a.resolve_appeal.reason}>Chốt lại sau xem xét</Button> : null}
            {r.stage === "manager_review" || r.stage === "self_review" ? <Button variant="primary" icon={<Send className="h-4 w-4" />} loading={post.pending} disabledReason={a.save_manager.allowed ? null : a.submit_manager.reason} onClick={() => submit("manager")}>Gửi đánh giá</Button> : null}
          </>
        ) : r.stage === "appeal" && a.resolve_appeal.allowed ? (
          <Button variant="primary" onClick={() => { setText(""); setDialog("resolve"); }}>Xử lý yêu cầu xem xét</Button>
        ) : null}
      </div>

      <Modal open={Boolean(cur)} onClose={() => setDialog(null)} title={cur?.title ?? ""} size="md" footer={<><Button onClick={() => setDialog(null)}>Huỷ</Button><Button variant="primary" loading={post.pending} disabledReason={text.trim().length < (cur?.min ?? 0) ? `Nhập ít nhất ${cur?.min} ký tự` : null} onClick={async () => { if (!cur) return; const latest = dialog === "resolve" ? await api.get<ReviewDto>(`/performance/reviews/${r.id}`).then((x) => x.data.version).catch(() => r.version) : r.version; const res = await post.run(cur.path, { [cur.field]: text.trim(), expected_version: latest }); if (res) done(cur.ok); else failed(); }}>Gửi</Button></>}>
        {cur?.hint ? <Notice tone="info" className="mb-3">{cur.hint}</Notice> : null}
        <Field label={cur?.label ?? ""} htmlFor="g6-rv-text" required><Textarea id="g6-rv-text" rows={4} value={text} onChange={(e) => setText(e.target.value)} /></Field>
      </Modal>
    </div>
  );
}

function AssessmentBlock({ a, kind }: { a: AssessmentView; kind: "self" | "manager" }) {
  if (!a) return <p className="text-sm text-muted">{kind === "self" ? "Nhân viên chưa tự đánh giá." : "Quản lý chưa đánh giá."}</p>;
  if (!isShown(a)) return <Notice tone="neutral">{a.note}</Notice>;
  return (
    <div className="space-y-3 text-sm">
      <div className="flex items-center justify-between rounded-md bg-subtle px-3 py-2"><span className="font-semibold text-navy">{kind === "self" ? "Kết quả tổng quan" : "Kết quả đánh giá"}</span><span className="rounded-full bg-primary-soft px-3 py-0.5 font-bold tabular-nums text-primary">{a.score_pct === null ? "Chưa nhập" : `${a.score_pct}%`}</span></div>
      <div><p className="font-semibold text-navy">{kind === "self" ? "Tóm tắt tự đánh giá" : "Nhận xét của quản lý"}</p><p className="mt-1 whitespace-pre-wrap rounded-md border border-border px-3 py-2 text-text">{a.summary || "Chưa có"}</p></div>
      <div><p className="font-semibold text-navy">{kind === "self" ? "Điểm mạnh" : "Điểm mạnh (theo quản lý)"}</p>{a.strengths.length ? <ul className="mt-1 list-disc space-y-0.5 pl-5 text-text">{a.strengths.map((s, i) => <li key={i}>{s}</li>)}</ul> : <p className="text-muted">Chưa có</p>}</div>
      <div><p className="font-semibold text-navy">{kind === "self" ? "Kế hoạch cải thiện" : "Định hướng cải thiện"}</p>{a.improvements.length ? <ul className="mt-1 list-disc space-y-0.5 pl-5 text-text">{a.improvements.map((s, i) => <li key={i}>{s}</li>)}</ul> : <p className="text-muted">Chưa có</p>}</div>
      {kind === "self" ? <div><p className="mb-1 font-semibold text-navy">Bằng chứng</p><EvidenceFiles ids={a.evidence_file_ids} compact /></div> : null}
      <p className="text-xs text-muted">{a.submitted_at ? `Đã gửi ${dateTime(a.submitted_at)}` : "Bản nháp chưa gửi"}{a.revised_at ? ` · điều chỉnh khi xem xét lại ${dateTime(a.revised_at)}` : ""}</p>
    </div>
  );
}

type FormHandle = { save: () => Promise<number | null>; dirty: () => boolean };

const SelfForm = React.forwardRef<FormHandle, { r: ReviewDto; onSaved: () => void }>(function SelfForm({ r, onSaved }, ref) {
  const toast = useToast();
  const a = isShown(r.self_assessment) ? r.self_assessment : null;
  const init = React.useMemo(() => ({ score: a?.score_pct === null || a?.score_pct === undefined ? "" : String(a.score_pct), summary: a?.summary ?? "", strengths: (a?.strengths ?? []).join("\n"), improvements: (a?.improvements ?? []).join("\n"), files: a?.evidence_file_ids ?? [] }), [r.version]); // eslint-disable-line react-hooks/exhaustive-deps
  const [f, setF] = React.useState(init);
  React.useEffect(() => setF(init), [init]);
  const uploader = useUploader({ context_type: "review", context_id: r.id, onDone: (fid) => setF((x) => ({ ...x, files: x.files.includes(fid) ? x.files : [...x.files, fid] })) });
  const { files } = useFiles(f.files);
  const input = React.useRef<HTMLInputElement>(null);
  const save = useAction(async (key: string) => api.patch<{ version: number }>(`/performance/reviews/${r.id}/self`, { score_pct: f.score === "" ? null : Number(f.score), summary: f.summary.trim(), strengths: linesOf(f.strengths), improvements: linesOf(f.improvements), evidence_file_ids: f.files, expected_version: r.version }, key));
  const dirty = () => JSON.stringify(f) !== JSON.stringify(init);
  React.useImperativeHandle(ref, () => ({ dirty, save: async () => { const res = await save.run(); if (!res) { if ((save.error as ApiError | null)?.code === "VERSION_CONFLICT") onSaved(); return null; } return res.data.version; } }));
  const scoreBad = f.score !== "" && !(Number(f.score) >= 0 && Number(f.score) <= 200);
  return (
    <div className="space-y-3">
      <Field label="Kết quả tổng quan (%)" htmlFor="g6-self-score" error={scoreBad ? "Nhập từ 0 đến 200" : null} hint="Tham khảo kết quả KPI kỳ; nêu căn cứ ở phần tóm tắt."><Input id="g6-self-score" inputMode="decimal" value={f.score} onChange={(e) => setF({ ...f, score: e.target.value })} className="max-w-[160px]" /></Field>
      <Field label="Tóm tắt tự đánh giá" htmlFor="g6-self-summary" required><Textarea id="g6-self-summary" rows={3} value={f.summary} onChange={(e) => setF({ ...f, summary: e.target.value })} /></Field>
      <Field label="Điểm mạnh (mỗi dòng một ý)" htmlFor="g6-self-str"><Textarea id="g6-self-str" rows={3} value={f.strengths} onChange={(e) => setF({ ...f, strengths: e.target.value })} /></Field>
      <Field label="Kế hoạch cải thiện (mỗi dòng một ý)" htmlFor="g6-self-imp"><Textarea id="g6-self-imp" rows={3} value={f.improvements} onChange={(e) => setF({ ...f, improvements: e.target.value })} /></Field>
      <div>
        <p className="mb-1.5 text-sm font-semibold text-navy">Bằng chứng</p>
        <DropZone onFiles={(x) => uploader.add(x)}>
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-border-strong px-3 py-2 text-sm text-muted"><Upload className="h-4 w-4" aria-hidden />Kéo thả tệp hoặc<Button size="sm" onClick={() => input.current?.click()}>Chọn tệp</Button><input ref={input} type="file" multiple className="sr-only" aria-label="Chọn tệp bằng chứng" onChange={(e) => { if (e.target.files?.length) uploader.add(e.target.files); e.target.value = ""; }} /></div>
        </DropZone>
        <div className="mt-2 space-y-2"><UploadQueue uploader={uploader} title="Đang tải bằng chứng" />{files.map((x) => <FileChip key={x.id} file={x} compact onRemove={() => setF({ ...f, files: f.files.filter((y) => y !== x.id) })} />)}</div>
      </div>
      <div className="flex justify-end"><Button loading={save.pending} disabledReason={!dirty() ? "Chưa có thay đổi" : scoreBad ? "Kết quả chưa hợp lệ" : null} onClick={async () => { const res = await save.run(); if (res) { toast.push({ tone: "success", title: "Đã lưu nháp tự đánh giá" }); onSaved(); } else if ((save.error as ApiError | null)?.code === "VERSION_CONFLICT") onSaved(); }}>Lưu nháp</Button></div>
    </div>
  );
});

const ManagerForm = React.forwardRef<FormHandle, { r: ReviewDto; onSaved: () => void }>(function ManagerForm({ r, onSaved }, ref) {
  const toast = useToast();
  const a = isShown(r.manager_assessment) ? r.manager_assessment : null;
  const init = React.useMemo(() => ({ score: a?.score_pct === null || a?.score_pct === undefined ? "" : String(a.score_pct), summary: a?.summary ?? "", strengths: (a?.strengths ?? []).join("\n"), improvements: (a?.improvements ?? []).join("\n"), plan: r.development_plan.map((p) => p.text).join("\n") }), [r.version]); // eslint-disable-line react-hooks/exhaustive-deps
  const [f, setF] = React.useState(init);
  React.useEffect(() => setF(init), [init]);
  const save = useAction(async (key: string) => api.patch<{ version: number }>(`/performance/reviews/${r.id}/manager`, { score_pct: f.score === "" ? null : Number(f.score), summary: f.summary.trim(), strengths: linesOf(f.strengths), improvements: linesOf(f.improvements), development_plan: linesOf(f.plan).map((text) => ({ text, due_date: r.development_plan.find((p) => p.text === text)?.due_date ?? null })), expected_version: r.version }, key));
  const dirty = () => JSON.stringify(f) !== JSON.stringify(init);
  React.useImperativeHandle(ref, () => ({ dirty, save: async () => { const res = await save.run(); if (!res) { if ((save.error as ApiError | null)?.code === "VERSION_CONFLICT") onSaved(); return null; } return res.data.version; } }));
  const scoreBad = f.score !== "" && !(Number(f.score) >= 0 && Number(f.score) <= 200);
  return (
    <div className="space-y-3">
      {r.stage === "appeal" ? <Notice tone="warning">Đang xem xét lại theo yêu cầu của nhân viên. Bản đã chốt trước đó được giữ trong lịch sử.</Notice> : null}
      <Field label="Kết quả đánh giá (%)" htmlFor="g6-mgr-score" error={scoreBad ? "Nhập từ 0 đến 200" : null}><Input id="g6-mgr-score" inputMode="decimal" value={f.score} onChange={(e) => setF({ ...f, score: e.target.value })} className="max-w-[160px]" /></Field>
      <Field label="Nhận xét của quản lý" htmlFor="g6-mgr-summary" required><Textarea id="g6-mgr-summary" rows={3} value={f.summary} onChange={(e) => setF({ ...f, summary: e.target.value })} /></Field>
      <Field label="Điểm mạnh (mỗi dòng một ý)" htmlFor="g6-mgr-str"><Textarea id="g6-mgr-str" rows={3} value={f.strengths} onChange={(e) => setF({ ...f, strengths: e.target.value })} /></Field>
      <Field label="Định hướng cải thiện (mỗi dòng một ý)" htmlFor="g6-mgr-imp"><Textarea id="g6-mgr-imp" rows={3} value={f.improvements} onChange={(e) => setF({ ...f, improvements: e.target.value })} /></Field>
      <Field label="Kế hoạch phát triển (mỗi dòng một việc)" htmlFor="g6-mgr-plan"><Textarea id="g6-mgr-plan" rows={2} value={f.plan} onChange={(e) => setF({ ...f, plan: e.target.value })} /></Field>
      <p className="text-xs text-muted">Đánh giá dựa trên mục tiêu, kết quả đã xác minh và bằng chứng; không dựa trên số tin nhắn, giờ online hay camera.</p>
      <div className="flex justify-end"><Button loading={save.pending} disabledReason={!dirty() ? "Chưa có thay đổi" : scoreBad ? "Kết quả chưa hợp lệ" : null} onClick={async () => { const res = await save.run(); if (res) { toast.push({ tone: "success", title: "Đã lưu đánh giá" }); onSaved(); } else if ((save.error as ApiError | null)?.code === "VERSION_CONFLICT") onSaved(); }}>Lưu nháp</Button></div>
    </div>
  );
});
