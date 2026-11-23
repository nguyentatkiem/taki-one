"use client";
/**
 * M24 Biên bản và việc sau họp: bản ghi nội dung (transcript) theo quyền có tìm kiếm, mốc thời gian, người nói;
 * ngăn "Tóm tắt & đề xuất bởi AI" (Kết luận | Đầu việc đề xuất | Vấn đề) có nguồn mốc thời gian, nhãn "Cần xác nhận".
 * AI chỉ lập bản nháp: chủ trì sửa, duyệt, chia sẻ; "Giao việc" chỉ mở sau khi duyệt và do chủ trì xác nhận từng mục
 * (gọi POST /api/v1/tasks của G3 rồi ghi task_id vào biên bản).
 */
import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { AlertTriangle, ArrowLeft, CalendarDays, Check, CheckCircle2, Clock, Download, FileText, MapPin, Pencil, Plus, Radio, Share2, Sparkles, Trash2, UserCheck, Users, X } from "lucide-react";
import { Button, ConfirmDialog, Field, Input, Modal, Notice, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { api, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { ApiState } from "./page";
import { Avatar, EmptyHint, MemberPicker, SearchBox, type MemberLite } from "./common";
import { clockText, dmyOf, localDate, localHm, toUtcIso, type LocalTime } from "./g4-common";

interface Ref { start_ms: number; end_ms: number; clock?: string }
interface Point { text: string; refs: Ref[]; source?: Ref[] }
interface Item { id: string; title: string; assignee_member_id: string | null; assignee: MemberLite | null; assignee_label: string | null; due_at: string | null; due_label: string; due_reason?: string | null; needs_confirmation: string[]; needs_label: string | null; refs: Ref[]; source: Ref[]; task_id: string | null; accepted: boolean }
interface Segment { id: string; seq: number; speaker: MemberLite | null; speaker_label: string; speaker_known: boolean; start_ms: number; end_ms: number; at: string; clock: string; text: string; flagged: boolean }
interface MinutesData {
  meeting: { id: string; title: string; status: string; local: LocalTime; attendee_count: number; location: string | null; duration_seconds: number | null; organizer: MemberLite | null; source_conversation_id: string | null; recorded: boolean; recording: { access: string; retention_until: string | null; has_transcript: boolean } | null };
  transcript: { available: boolean; reason: string | null; total: number; segments: Segment[]; query: string | null; flags: string[] };
  minutes: null | { id: string; status: "draft" | "approved" | "published"; status_label: string; version: number; issues: Point[]; decisions: Point[]; action_items: Item[]; notes: string | null; generated_by: string | null; generated_at: string | null; edited_by: MemberLite | null; edited_at: string | null; approved_by: MemberLite | null; approved_at: string | null; published_at: string | null; pending_confirmation: number; assigned: number };
  can: { generate: boolean; generate_reason: string | null; edit: boolean; approve: boolean; publish: boolean; assign: boolean };
  attendees: string[];
  is_host: boolean;
}

const STATUS_TONE: Record<string, "neutral" | "success" | "info" | "ai"> = { draft: "ai", approved: "success", published: "info" };

function srcText(refs: Ref[] | undefined): string {
  if (!refs?.length) return "";
  return refs.map((r) => r.clock ?? clockText(r.start_ms)).join(", ");
}

export function G4MinutesPage() {
  const params = useParams<{ id: string }>();
  const id = params.id;
  const [q, setQ] = React.useState("");
  const [debounced, setDebounced] = React.useState("");
  React.useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const state = useApi<MinutesData>(`/meetings/${id}/minutes${debounced ? `?q=${encodeURIComponent(debounced)}` : ""}`);
  useRealtime(["meeting.updated", "resync"], (e) => { if (e.type === "resync" || e.data.meeting_id === id) state.reload(); });
  return (
    <ApiState state={state} skeletonRows={10}>
      {(d) => <Minutes d={d} q={q} setQ={setQ} reload={state.reload} />}
    </ApiState>
  );
}

function Minutes({ d, q, setQ, reload }: { d: MinutesData; q: string; setQ: (v: string) => void; reload: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const m = d.minutes;
  const [tab, setTab] = React.useState<"decisions" | "items" | "issues">("decisions");
  const [editing, setEditing] = React.useState(false);
  const [confirm, setConfirm] = React.useState<null | "approve" | "publish" | "generate">(null);
  const [assignItem, setAssignItem] = React.useState<Item | null>(null);
  const [highlight, setHighlight] = React.useState<number | null>(null);
  const generate = useAction(async (key: string) => api.post<MinutesData & { flags: string[] }>(`/meetings/${d.meeting.id}/minutes/generate`, m ? { expected_version: m.version } : {}, key));
  const approve = useAction(async (key: string) => api.post(`/meetings/${d.meeting.id}/minutes/approve`, { expected_version: m?.version }, key));
  const publish = useAction(async (key: string) => api.post<{ conversation_id: string | null }>(`/meetings/${d.meeting.id}/minutes/publish`, { expected_version: m?.version }, key));

  const jump = (ref?: Ref) => {
    if (!ref) return;
    if (q) setQ("");
    setHighlight(ref.start_ms);
    setTimeout(() => document.getElementById(`seg-${ref.start_ms}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), q ? 450 : 30);
    setTimeout(() => setHighlight(null), 2600);
  };

  const download = () => {
    const lines: string[] = [`# Biên bản cuộc họp: ${d.meeting.title}`, "", `- Thời gian: ${d.meeting.local.text}`, `- Số người tham dự: ${d.meeting.attendee_count}`, `- Địa điểm: ${d.meeting.location ?? "Chưa ghi"}`, `- Trạng thái biên bản: ${m?.status_label ?? "Chưa có"}`];
    if (m) {
      lines.push("", `## Kết luận (${m.decisions.length})`, ...m.decisions.map((x) => `- ${x.text}${x.source?.length ? ` (nguồn ${srcText(x.source)})` : ""}`));
      lines.push("", `## Đầu việc (${m.action_items.length})`, ...m.action_items.map((x) => `- [${x.task_id ? "x" : " "}] ${x.title} · Người làm: ${x.assignee?.full_name ?? "Cần xác nhận"} · Hạn: ${x.due_label}${x.task_id ? ` · Đã giao (${x.task_id})` : ""}`));
      lines.push("", `## Vấn đề (${m.issues.length})`, ...m.issues.map((x) => `- ${x.text}`));
      if (m.notes) lines.push("", "## Ghi chú", m.notes);
    }
    if (d.transcript.available && !d.transcript.query) lines.push("", "## Bản ghi nội dung", ...d.transcript.segments.map((s) => `[${s.clock}] ${s.speaker_label}: ${s.text}`));
    lines.push("", "_Bản nháp do AI lập từ transcript có phép; nội dung chỉ có hiệu lực khi người chủ trì đã duyệt._");
    const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `bien-ban-${d.meeting.id}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  const shareReason = !d.is_host ? "Chỉ người chủ trì chia sẻ biên bản" : !m ? "Chưa có biên bản" : m.status === "draft" ? "Duyệt biên bản trước khi chia sẻ" : m.status === "published" ? "Biên bản đã được chia sẻ" : null;
  const approveReason = !d.is_host ? "Chỉ người chủ trì duyệt biên bản" : !m ? "Chưa có biên bản" : m.status !== "draft" ? "Biên bản đã duyệt" : editing ? "Lưu thay đổi trước khi duyệt" : null;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => router.push(`/meetings/${d.meeting.id}`)} className="grid h-10 w-10 place-items-center rounded-md hover:bg-subtle" aria-label="Quay lại trang cuộc họp"><ArrowLeft className="h-5 w-5" /></button>
        <h1 className="text-[24px] font-extrabold text-navy md:text-[26px]">Biên bản cuộc họp</h1>
        {m ? <StatusBadge tone={STATUS_TONE[m.status]}>{m.status_label}</StatusBadge> : <StatusBadge tone="neutral">Chưa có biên bản</StatusBadge>}
        <div className="ml-auto flex flex-wrap gap-2">
          <Button icon={<Download className="h-4 w-4" />} onClick={download}>Tải xuống</Button>
          <Button icon={<Share2 className="h-4 w-4" />} disabledReason={shareReason} onClick={() => setConfirm("publish")}>Chia sẻ</Button>
          <Button variant="primary" icon={<Check className="h-4 w-4" />} disabledReason={approveReason} onClick={() => setConfirm("approve")}>Duyệt biên bản</Button>
        </div>
      </div>

      <section className="mb-5 rounded-lg border border-border bg-surface p-4 shadow-card md:p-5" aria-label="Thông tin cuộc họp">
        <h2 className="flex items-center gap-2 text-lg font-bold text-navy"><Users className="h-5 w-5 text-primary" aria-hidden />{d.meeting.title}</h2>
        <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1.5 text-sm text-text">
          <li className="flex items-center gap-1.5"><CalendarDays className="h-4 w-4 text-muted" aria-hidden />{dmyOf(d.meeting.local.date)}</li>
          <li className="flex items-center gap-1.5"><Clock className="h-4 w-4 text-muted" aria-hidden />{d.meeting.local.start} - {d.meeting.local.end} ({d.meeting.local.gmt})</li>
          <li className="flex items-center gap-1.5"><Users className="h-4 w-4 text-muted" aria-hidden />{d.meeting.attendee_count} người tham dự</li>
          <li className="flex items-center gap-1.5"><MapPin className="h-4 w-4 text-muted" aria-hidden />{d.meeting.location ?? "Chưa ghi địa điểm"}</li>
          <li>Thời lượng: {d.meeting.duration_seconds !== null ? clockText(d.meeting.duration_seconds * 1000) : "Chưa có"}</li>
          <li className="flex items-center gap-1.5"><Radio className={cn("h-4 w-4", d.meeting.recorded ? "text-danger" : "text-muted")} aria-hidden />Ghi hình: {d.meeting.recorded ? "Có" : "Không"}</li>
          {d.meeting.recording?.retention_until ? <li className="text-muted">Lưu bản ghi đến {dmyOf(d.meeting.recording.retention_until)}</li> : null}
        </ul>
      </section>

      <Notice tone="ai" className="mb-5" title="AI chỉ lập bản nháp">Kết luận và đầu việc do AI đề xuất từ transcript có phép. Biên bản chỉ được chia sẻ và đầu việc chỉ được giao sau khi người chủ trì kiểm tra và duyệt. Mục chưa rõ người làm hoặc hạn được ghi "Cần xác nhận".</Notice>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,520px)]">
        <section className="flex min-w-0 flex-col rounded-lg border border-border bg-surface shadow-card" aria-label="Bản ghi nội dung cuộc họp">
          <header className="space-y-3 border-b border-border px-4 py-3">
            <h2 className="text-base font-bold text-navy">Bản ghi nội dung cuộc họp (Transcript){d.transcript.total ? ` · ${d.transcript.total} đoạn` : ""}</h2>
            <SearchBox value={q} onChange={setQ} placeholder="Tìm trong bản ghi…" label="Tìm trong bản ghi" />
          </header>
          {!d.transcript.available && !d.transcript.query ? (
            <EmptyHint icon={<FileText className="h-6 w-6" />} title="Chưa có bản ghi nội dung" description={d.transcript.reason ?? undefined} />
          ) : (
            <ol className="max-h-[640px] divide-y divide-border overflow-y-auto" aria-live="polite">
              {d.transcript.segments.map((s) => (
                <li key={s.id} id={`seg-${s.start_ms}`} className={cn("flex gap-3 px-4 py-3 transition-colors", highlight === s.start_ms && "bg-warning-soft")}>
                  <span className="w-16 shrink-0 rounded bg-subtle px-1.5 py-0.5 text-center text-[12px] font-semibold tabular-nums text-navy" title={`Mốc ${clockText(s.start_ms)} từ đầu bản ghi`}>{s.clock}</span>
                  {s.speaker ? <Avatar member={s.speaker} size={32} /> : <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-warning-soft text-warning" aria-hidden>?</span>}
                  <div className="min-w-0">
                    <p className={cn("text-sm font-semibold", s.speaker_known ? "text-navy" : "text-warning")}>{s.speaker_label}</p>
                    <p className="text-sm text-text">{s.text}</p>
                    {s.flagged ? <p className="mt-1 flex items-center gap-1 text-xs text-warning"><AlertTriangle className="h-3.5 w-3.5" aria-hidden />Đoạn có chỉ dẫn điều khiển AI: AI coi là dữ liệu, không làm theo.</p> : null}
                  </div>
                </li>
              ))}
              {!d.transcript.segments.length ? <li className="px-4 py-6 text-center text-sm text-muted">Không có đoạn nào khớp "{d.transcript.query}".</li> : null}
            </ol>
          )}
        </section>

        <section className="min-w-0 rounded-lg border border-ai/25 bg-surface shadow-card" aria-label="Tóm tắt và đề xuất bởi AI">
          <header className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
            <Sparkles className="h-5 w-5 text-ai" aria-hidden />
            <h2 className="flex-1 text-base font-bold text-navy">Tóm tắt & đề xuất bởi AI</h2>
            {d.is_host && m?.status === "draft" && !editing ? <Button size="sm" icon={<Pencil className="h-4 w-4" />} onClick={() => setEditing(true)}>Sửa bản nháp</Button> : null}
            {d.is_host && (!m || m.status === "draft") && !editing ? <Button size="sm" icon={<Sparkles className="h-4 w-4" />} disabledReason={d.can.generate_reason} loading={generate.pending} onClick={() => (m ? setConfirm("generate") : void generate.run().then((r) => r && (toast.push({ tone: "success", title: "AI đã lập bản nháp biên bản" }), reload())))}>{m ? "Tạo lại bằng AI" : "Tạo bản nháp bằng AI"}</Button> : null}
          </header>
          {!m ? (
            <EmptyHint icon={<Sparkles className="h-6 w-6" />} title="Chưa có bản nháp biên bản" description={d.can.generate ? "Người chủ trì bấm Tạo bản nháp bằng AI để lập kết luận và đầu việc từ transcript." : d.can.generate_reason ?? "Người chủ trì chưa lập biên bản."} />
          ) : editing ? (
            <EditMinutes d={d} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); reload(); }} />
          ) : (
            <div>
              <div role="tablist" className="flex border-b border-border px-2">
                {([["decisions", `Kết luận (${m.decisions.length})`], ["items", `Đầu việc đề xuất (${m.action_items.length})`], ["issues", `Vấn đề (${m.issues.length})`]] as const).map(([k, l]) => (
                  <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={cn("h-11 flex-1 border-b-2 px-2 text-[13px] font-semibold sm:text-sm", tab === k ? "border-primary text-primary" : "border-transparent text-muted hover:text-navy")}>{l}</button>
                ))}
              </div>
              <div className="space-y-3 p-4">
                {tab === "decisions" ? m.decisions.map((x, i) => <PointCard key={i} p={x} icon={<CheckCircle2 className="h-5 w-5 text-success" aria-hidden />} onSource={jump} />) : null}
                {tab === "issues" ? m.issues.map((x, i) => <PointCard key={i} p={x} icon={<AlertTriangle className="h-5 w-5 text-warning" aria-hidden />} onSource={jump} />) : null}
                {tab === "items" ? m.action_items.map((x) => <ItemCard key={x.id} it={x} status={m.status} canAssign={d.can.assign} onSource={jump} onAssign={() => setAssignItem(x)} />) : null}
                {(tab === "decisions" && !m.decisions.length) || (tab === "issues" && !m.issues.length) || (tab === "items" && !m.action_items.length) ? <p className="py-4 text-center text-sm text-muted">Không có mục nào.</p> : null}
                <p className="pt-1 text-xs text-muted">
                  {m.generated_at ? `AI lập lúc ${localHm(m.generated_at, d.meeting.local.tz)} ${dmyOf(localDate(m.generated_at, d.meeting.local.tz))}. ` : ""}
                  {m.edited_by ? `Sửa bởi ${m.edited_by.display_name}. ` : ""}
                  {m.approved_by ? `Duyệt bởi ${m.approved_by.display_name}. ` : "Chưa duyệt. "}
                  {m.pending_confirmation ? `${m.pending_confirmation} đầu việc cần xác nhận. ` : ""}
                  {m.assigned ? `${m.assigned} đầu việc đã giao.` : ""}
                </p>
              </div>
            </div>
          )}
        </section>
      </div>

      <ConfirmDialog open={confirm === "approve"} onClose={() => setConfirm(null)} title="Duyệt biên bản?" confirmLabel="Duyệt biên bản" loading={approve.pending}
        description={m?.pending_confirmation ? `Còn ${m.pending_confirmation} đầu việc "Cần xác nhận": các mục này chưa giao được cho tới khi có người làm và hạn. Sau khi duyệt, nội dung không sửa được.` : "Sau khi duyệt, nội dung biên bản không sửa được; bạn có thể chia sẻ và giao từng đầu việc."}
        onConfirm={async () => { if (await approve.run()) { setConfirm(null); toast.push({ tone: "success", title: "Đã duyệt biên bản" }); reload(); } else reload(); }} />
      <ConfirmDialog open={confirm === "publish"} onClose={() => setConfirm(null)} title="Chia sẻ biên bản?" confirmLabel="Chia sẻ" loading={publish.pending}
        description={d.meeting.source_conversation_id ? "Tóm tắt kết luận và đầu việc sẽ được gửi vào hội thoại nơi tạo cuộc họp (bạn là người gửi), người tham dự nhận thông báo." : "Cuộc họp không tạo từ hội thoại: tóm tắt gửi vào chat của phòng họp (nếu có) và người tham dự nhận thông báo."}
        onConfirm={async () => { const r = await publish.run(); if (r) { setConfirm(null); toast.push({ tone: "success", title: "Đã chia sẻ biên bản", detail: r.meta?.warnings?.[0] }); reload(); } else reload(); }} />
      <ConfirmDialog open={confirm === "generate"} onClose={() => setConfirm(null)} title="Tạo lại bản nháp bằng AI?" confirmLabel="Tạo lại" tone="warning" loading={generate.pending}
        description="Bản nháp hiện tại (kể cả phần bạn đã sửa) sẽ được thay bằng bản AI lập lại từ transcript. AI không phát hành và không giao việc."
        onConfirm={async () => { const r = await generate.run(); setConfirm(null); if (r) { toast.push({ tone: "success", title: "AI đã lập lại bản nháp", detail: r.data.flags?.[0] }); } reload(); }} />
      <AssignModal d={d} item={assignItem} onClose={() => setAssignItem(null)} onDone={() => { setAssignItem(null); reload(); }} />
    </div>
  );
}

function PointCard({ p, icon, onSource }: { p: Point; icon: React.ReactNode; onSource: (r?: Ref) => void }) {
  return (
    <div className="flex gap-2.5 rounded-md border border-border p-3">
      {icon}
      <div className="min-w-0 text-sm">
        <p className="text-text">{p.text}</p>
        {p.source?.length ? <button type="button" onClick={() => onSource(p.source?.[0])} className="mt-1 rounded bg-subtle px-1.5 py-0.5 text-xs text-muted hover:bg-primary-soft hover:text-primary">Nguồn: {srcText(p.source)}</button> : null}
      </div>
    </div>
  );
}

function ItemCard({ it, status, canAssign, onSource, onAssign }: { it: Item; status: string; canAssign: boolean; onSource: (r?: Ref) => void; onAssign: () => void }) {
  const needs = it.needs_confirmation.length > 0;
  const reason = it.task_id ? null : status === "draft" ? "Duyệt biên bản trước khi giao việc" : !canAssign ? "Chỉ người chủ trì giao việc" : needs ? "Chọn người làm và hạn trước khi giao" : null;
  return (
    <div className={cn("rounded-md border p-3", needs ? "border-warning/40 bg-warning-soft/40" : "border-border")}>
      <div className="flex flex-wrap items-start gap-2">
        <p className="min-w-0 flex-1 text-sm font-semibold text-navy">{it.title}</p>
        {needs ? <StatusBadge tone="warning">Cần xác nhận</StatusBadge> : null}
        {it.task_id ? <StatusBadge tone="success">Đã giao</StatusBadge> : null}
      </div>
      <dl className="mt-2 grid gap-1 text-[13px] sm:grid-cols-2">
        <div className="flex items-center gap-1.5"><dt className="text-muted">Người làm:</dt><dd className={cn("flex min-w-0 items-center gap-1 font-medium", it.assignee ? "text-text" : "text-warning")}>{it.assignee ? <><Avatar member={it.assignee} size={20} /><span className="truncate">{it.assignee.display_name}</span></> : "Cần xác nhận"}</dd></div>
        <div className="flex items-center gap-1.5"><dt className="text-muted">Hạn:</dt><dd className={cn("font-medium", it.due_at ? "text-text" : "text-warning")}>{it.due_label}</dd></div>
      </dl>
      {needs ? <p className="mt-1 text-xs text-warning">Chưa rõ: {it.needs_confirmation.join(", ")}. AI không tự suy đoán.</p> : it.due_reason ? <p className="mt-1 text-xs text-muted">{it.due_reason}</p> : null}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {it.source?.length ? <button type="button" onClick={() => onSource(it.source[0])} className="rounded bg-subtle px-1.5 py-0.5 text-xs text-muted hover:bg-primary-soft hover:text-primary">Nguồn: {srcText(it.source)}</button> : null}
        <span className="ml-auto" />
        {it.task_id ? <Link href={`/tasks/${it.task_id}`} className="text-[13px] font-semibold text-primary hover:underline">Mở công việc</Link> : <Button size="sm" variant="primary" icon={<UserCheck className="h-4 w-4" />} disabledReason={reason} onClick={onAssign}>Giao việc</Button>}
      </div>
    </div>
  );
}

interface EditItem { id: string; title: string; assignee: MemberLite[]; date: string; time: string; refs: Ref[] }

function EditMinutes({ d, onCancel, onSaved }: { d: MinutesData; onCancel: () => void; onSaved: () => void }) {
  const m = d.minutes!;
  const tz = d.meeting.local.tz;
  const toast = useToast();
  const [decisions, setDecisions] = React.useState(m.decisions.map((x) => ({ text: x.text, refs: x.refs ?? [] })));
  const [issues, setIssues] = React.useState(m.issues.map((x) => ({ text: x.text, refs: x.refs ?? [] })));
  const [items, setItems] = React.useState<EditItem[]>(m.action_items.map((x) => ({ id: x.id, title: x.title, assignee: x.assignee ? [x.assignee] : [], date: x.due_at ? localDate(x.due_at, tz) : "", time: x.due_at ? localHm(x.due_at, tz) : "17:00", refs: x.refs ?? [] })));
  const save = useAction(async (key: string) => api.patch(`/meetings/${d.meeting.id}/minutes`, {
    expected_version: m.version,
    decisions: decisions.filter((x) => x.text.trim()).map((x) => ({ text: x.text.trim(), refs: x.refs })),
    issues: issues.filter((x) => x.text.trim()).map((x) => ({ text: x.text.trim(), refs: x.refs })),
    action_items: items.filter((x) => x.title.trim().length >= 3).map((x) => ({ id: x.id.startsWith("new-") ? undefined : x.id, title: x.title.trim(), assignee_member_id: x.assignee[0]?.id ?? null, due_at: x.date ? toUtcIso(x.date, x.time || "17:00", tz) : null, refs: x.refs }))
  }, key));
  const pointsEditor = (label: string, list: { text: string; refs: Ref[] }[], set: (v: { text: string; refs: Ref[] }[]) => void) => (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-sm font-bold text-navy">{label}</legend>
      {list.map((x, i) => (
        <div key={i} className="flex items-start gap-2">
          <Textarea aria-label={`${label} ${i + 1}`} rows={2} value={x.text} onChange={(e) => set(list.map((y, j) => (j === i ? { ...y, text: e.target.value } : y)))} />
          <button type="button" className="grid h-10 w-10 shrink-0 place-items-center rounded-md text-muted hover:bg-subtle" aria-label={`Xoá ${label.toLowerCase()} ${i + 1}`} onClick={() => set(list.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></button>
        </div>
      ))}
      <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => set([...list, { text: "", refs: [] }])}>Thêm</Button>
    </fieldset>
  );
  return (
    <div className="space-y-5 p-4">
      {pointsEditor("Kết luận", decisions, setDecisions)}
      <fieldset className="space-y-3">
        <legend className="mb-1 text-sm font-bold text-navy">Đầu việc</legend>
        {items.map((x, i) => (
          <div key={x.id} className="space-y-2 rounded-md border border-border p-3">
            <div className="flex items-start gap-2">
              <Input aria-label={`Tên đầu việc ${i + 1}`} value={x.title} onChange={(e) => setItems(items.map((y) => (y.id === x.id ? { ...y, title: e.target.value } : y)))} maxLength={200} />
              <button type="button" className="grid h-10 w-10 shrink-0 place-items-center rounded-md text-muted hover:bg-subtle" aria-label={`Xoá đầu việc ${i + 1}`} onClick={() => setItems(items.filter((y) => y.id !== x.id))}><Trash2 className="h-4 w-4" /></button>
            </div>
            <MemberPicker value={x.assignee} onChange={(v) => setItems(items.map((y) => (y.id === x.id ? { ...y, assignee: v } : y)))} label={`Người làm đầu việc ${i + 1}`} placeholder="Chọn người làm (để trống = Cần xác nhận)" />
            <div className="flex flex-wrap items-center gap-2">
              <Input type="date" aria-label={`Ngày hạn đầu việc ${i + 1}`} value={x.date} onChange={(e) => setItems(items.map((y) => (y.id === x.id ? { ...y, date: e.target.value } : y)))} className="w-auto" />
              <Input type="time" aria-label={`Giờ hạn đầu việc ${i + 1}`} value={x.time} onChange={(e) => setItems(items.map((y) => (y.id === x.id ? { ...y, time: e.target.value } : y)))} className="w-[110px]" />
              {x.date ? <button type="button" className="text-xs text-primary hover:underline" onClick={() => setItems(items.map((y) => (y.id === x.id ? { ...y, date: "" } : y)))}>Bỏ hạn</button> : <span className="text-xs text-warning">Chưa có hạn: Cần xác nhận</span>}
            </div>
          </div>
        ))}
        <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setItems([...items, { id: `new-${Date.now()}`, title: "", assignee: [], date: "", time: "17:00", refs: [] }])}>Thêm đầu việc</Button>
      </fieldset>
      {pointsEditor("Vấn đề", issues, setIssues)}
      <div className="flex justify-end gap-2 border-t border-border pt-3">
        <Button icon={<X className="h-4 w-4" />} onClick={onCancel}>Huỷ sửa</Button>
        <Button variant="primary" loading={save.pending} onClick={async () => { if (await save.run()) { toast.push({ tone: "success", title: "Đã lưu bản nháp biên bản" }); onSaved(); } }}>Lưu thay đổi</Button>
      </div>
    </div>
  );
}

/**
 * Giao một đầu việc: chủ trì xác nhận tiêu chí rồi tạo việc qua API công việc (G3), sau đó ghi task_id vào biên bản.
 * Khoá chống lặp cố định theo đầu việc: bấm lại sau lỗi không tạo việc thứ hai.
 */
function AssignModal({ d, item, onClose, onDone }: { d: MinutesData; item: Item | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { me } = useSession();
  const [title, setTitle] = React.useState("");
  const [criteria, setCriteria] = React.useState("");
  const [post, setPost] = React.useState(true);
  React.useEffect(() => {
    if (item) {
      setTitle(item.title);
      setCriteria(`Hoàn thành theo kết luận cuộc họp "${d.meeting.title}" ngày ${dmyOf(d.meeting.local.date)}`);
      setPost(Boolean(d.meeting.source_conversation_id));
    }
  }, [item, d.meeting.title, d.meeting.local.date, d.meeting.source_conversation_id]);
  const run = useAction(async (key: string) => {
    const m = d.minutes!;
    const crit = criteria.split("\n").map((s) => s.trim()).filter(Boolean);
    const task = await api.post<{ id: string }>("/tasks", {
      title: title.trim(), description: `Đầu việc từ biên bản cuộc họp "${d.meeting.title}" (${d.meeting.local.short}), mốc ${srcText(item!.source) || "không rõ"}.`, assignee_member_id: item!.assignee_member_id, due_at: item!.due_at,
      acceptance_criteria: crit, status: "assigned", ...(post && d.meeting.source_conversation_id ? { post_to_conversation_id: d.meeting.source_conversation_id } : {})
    }, `mtgtask-${d.meeting.id}-${item!.id}`.slice(0, 120));
    const items = m.action_items.map((x) => ({ id: x.id, title: x.title, assignee_member_id: x.assignee_member_id, due_at: x.due_at, refs: x.refs ?? [], task_id: x.id === item!.id ? task.data.id : x.task_id }));
    await api.patch(`/meetings/${d.meeting.id}/minutes`, { expected_version: m.version, action_items: items }, `${key}-link`);
    return task;
  });
  if (!item) return null;
  const invalid = title.trim().length < 3 ? "Nhập tên việc" : !criteria.trim() ? "Nhập ít nhất một tiêu chí nghiệm thu" : null;
  return (
    <Modal open onClose={onClose} title="Giao việc từ biên bản" size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={run.pending} disabledReason={invalid} onClick={async () => { if (await run.run()) { toast.push({ tone: "success", title: "Đã giao việc", detail: `${item.assignee?.display_name ?? ""} nhận thông báo công việc` }); onDone(); } }}>Xác nhận giao việc</Button></>}>
      <div className="space-y-3 text-sm">
        <p className="text-muted">Bạn ({me?.display_name}) là người giao việc. AI không tự giao việc cho người khác.</p>
        <Field label="Tên việc" htmlFor="as-title" required><Input id="as-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} /></Field>
        <div className="grid gap-2 sm:grid-cols-2">
          <p><span className="text-muted">Người làm: </span><span className="font-semibold text-navy">{item.assignee?.full_name}</span></p>
          <p><span className="text-muted">Hạn: </span><span className="font-semibold text-navy">{item.due_label}</span></p>
        </div>
        <Field label="Tiêu chí nghiệm thu (mỗi dòng một tiêu chí)" htmlFor="as-crit" required><Textarea id="as-crit" rows={3} value={criteria} onChange={(e) => setCriteria(e.target.value)} /></Field>
        {d.meeting.source_conversation_id ? <label className="flex items-center gap-2"><input type="checkbox" checked={post} onChange={(e) => setPost(e.target.checked)} className="h-4 w-4 accent-[var(--color-primary)]" />Đăng thẻ công việc vào hội thoại nơi tạo cuộc họp</label> : null}
      </div>
    </Modal>
  );
}
