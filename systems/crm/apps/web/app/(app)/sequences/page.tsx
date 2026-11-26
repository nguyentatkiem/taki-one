"use client";
/**
 * M18 Kịch bản và chuỗi chăm sóc. ?id=<sequence> chọn chuỗi. Gửi duyệt → giám đốc duyệt (người soạn không tự duyệt);
 * bật/tạm dừng/dừng tôn trọng nút Dừng tự động hoá; trước mỗi bước máy chủ kiểm lại quyền liên hệ (khách từ chối → dừng ngay, ghi lý do).
 */
import * as React from "react";
import Link from "next/link";
import { Copy, Pause, Play, PlayCircle, Plus, Send, Square, UserPlus } from "lucide-react";
import { Button, Card, ConfirmDialog, KeyValue, Notice, cn, useToast } from "@taki/design-system";
import type { ResponseMeta } from "@taki/contracts";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, StatusPill, type MemberLite } from "@/components/common";
import { AudienceModal, SequenceEditor, StepTimeline, type SequenceDetail } from "@/components/g4-sequences";
import { fmtDayMonth, splitLocal } from "@/components/g4-shared";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface SeqItem { id: string; name: string; purpose_label: string; status: string; status_label: string; steps: number; daily_quota: number; owner: MemberLite | null; counts: { active: number; completed: number; stopped: number }; pending_approval_id: string | null }

export default function SequencesPage() {
  const toast = useToast();
  const { session, can, canAny } = useSession();
  const [url, setUrl] = useUrlState({ id: "" });
  const tz = session?.current?.member.timezone || "Asia/Ho_Chi_Minh";
  const allowed = canAny("sequence.manage", "sequence.approve", "inbox.read", "inbox.bulk_send");
  const list = useApi<{ items: SeqItem[]; can_create: boolean }>(session && allowed ? "/sequences" : null);
  const firstId = list.data?.items[0]?.id ?? null;
  const id = url.id || firstId;
  const detail = useApi<SequenceDetail>(id ? `/sequences/${id}` : null);
  useRealtime(["approval.updated", "inbox.updated", "activity.updated", "resync"], () => { list.reload(); detail.reload(); });
  const [editor, setEditor] = React.useState<"new" | "edit" | null>(null);
  const [audience, setAudience] = React.useState(false);
  const [decide, setDecide] = React.useState<"rejected" | "changes_requested" | null>(null);
  const [stopping, setStopping] = React.useState(false);
  const refresh = (s?: SequenceDetail) => {
    if (s) detail.setData(s);
    list.reload();
    detail.reload();
  };
  const s = detail.data;
  const post = useAction(async (k, path: string, body: Record<string, unknown>) => api.post<SequenceDetail>(`/sequences/${s!.id}/${path}`, body, k));
  const act = async (path: string, body: Record<string, unknown>, msg: string) => {
    const r = await post.run(path, body);
    if (r) {
      toast.push({ tone: "success", title: msg });
      refresh(r.data);
    }
  };
  const runDue = useAction(async (k) => api.post<{ results: { status: string; reason: string | null }[]; sequence: SequenceDetail }>(`/sequences/${s!.id}/run-due`, {}, k));
  const dup = useAction(async (k) => api.post<SequenceDetail>(`/sequences/${s!.id}/duplicate`, {}, k));

  if (session && !allowed) {
    return (
      <div>
        <PageHeader code="M18" title="Kịch bản và chuỗi chăm sóc" />
        <Card><EmptyHint title="Bạn không có quyền xem chuỗi chăm sóc" /></Card>
      </div>
    );
  }

  const submitReason = !s ? "Chọn chuỗi" : s.status !== "draft" ? `Chuỗi đang ở trạng thái ${s.status_label.toLowerCase()}` : !s.can.submit ? "Chỉ người soạn, trưởng nhóm hoặc giám đốc có quyền quản lý chuỗi" : null;
  return (
    <div>
      <PageHeader code="M18" title="Kịch bản và chuỗi chăm sóc" subtitle="Nhóm khách · Theo quyền và phạm vi được cấp" actions={
        <>
          {list.data?.can_create ? <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEditor("new")}>Tạo chuỗi</Button> : null}
          <Button variant="primary" icon={<Send className="h-4 w-4" />} loading={post.pending} disabledReason={submitReason} onClick={() => act("submit", { expected_version: s!.version }, "Đã gửi duyệt chuỗi")}>Gửi duyệt chuỗi</Button>
        </>
      } />
      <div className="mb-4"><MetaBar meta={detail.meta as ResponseMeta | null} onRefresh={detail.reload} label="Chuỗi tính đến" /></div>
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[280px_minmax(0,1fr)_360px]">
        <Card title="Chuỗi chăm sóc" bodyClassName="p-0">
          <ApiState state={list}>
            {(d) => d.items.length ? (
              <ul className="divide-y divide-border">
                {d.items.map((x) => (
                  <li key={x.id}>
                    <button type="button" onClick={() => setUrl({ id: x.id })} aria-current={id === x.id ? "true" : undefined} className={cn("w-full px-4 py-3 text-left hover:bg-subtle", id === x.id && "bg-primary-soft/60")}>
                      <span className="flex items-center justify-between gap-2"><span className="truncate text-sm font-semibold text-navy">{x.name}</span><StatusPill status={x.status} label={x.status_label} /></span>
                      <span className="block text-xs text-muted">{x.purpose_label} · {x.steps} bước · {x.counts.active} khách đang chờ · {x.counts.stopped} đã dừng</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <EmptyHint title="Chưa có chuỗi chăm sóc" description={d.can_create ? "Tạo chuỗi, gửi duyệt rồi bật để chạy." : "Trưởng nhóm hoặc giám đốc tạo chuỗi."} />}
          </ApiState>
        </Card>
        <Card title={s?.name ?? "Chuỗi"} actions={s ? <StatusPill status={s.status} label={s.status_label} /> : null}>
          {id ? (
            <ApiState state={detail}>
              {(q) => (
                <div className="space-y-5">
                  {q.freeze.frozen ? <Notice tone="danger" title="Tự động hoá đang dừng">{q.freeze.reason}. Chuỗi không chạy bước mới cho tới khi được mở lại.</Notice> : null}
                  {q.stopped_reason ? <Notice tone="neutral" title="Lý do dừng chuỗi">{q.stopped_reason}</Notice> : null}
                  <StepTimeline steps={q.steps} />
                  <div className="flex flex-wrap gap-2">
                    {q.can.edit ? <Button size="sm" onClick={() => setEditor("edit")}>Sửa chuỗi</Button> : null}
                    <Button size="sm" icon={<UserPlus className="h-3.5 w-3.5" />} disabledReason={!q.can.enroll ? q.reasons.manage ?? "Chuỗi đã dừng" : null} onClick={() => setAudience(true)}>Xem trước và ghi danh khách</Button>
                    {q.status === "active" ? <Button size="sm" icon={<PlayCircle className="h-3.5 w-3.5" />} loading={runDue.pending} disabledReason={q.reasons.manage ?? (q.freeze.frozen ? "Tự động hoá đang dừng" : null)} onClick={async () => { const r = await runDue.run(); if (r) { toast.push({ tone: "info", title: `Đã xử lý ${r.data.results.length} bước đến hạn`, detail: r.data.results.map((x) => x.status === "blocked" ? `Chặn: ${x.reason}` : x.status).join(" · ") || "Không có bước đến hạn" }); refresh(r.data.sequence); } }}>Chạy bước đến hạn</Button> : null}
                    {q.can.duplicate ? <Button size="sm" variant="ghost" icon={<Copy className="h-3.5 w-3.5" />} loading={dup.pending} onClick={async () => { const r = await dup.run(); if (r) { setUrl({ id: r.data.id }); list.reload(); } }}>Tạo bản sao để sửa</Button> : null}
                  </div>
                  <div>
                    <p className="mb-2 text-sm font-bold text-navy">Khách trong chuỗi ({q.enrollments.length})</p>
                    {q.enrollments.length ? (
                      <ul className="divide-y divide-border rounded-lg border border-border">
                        {q.enrollments.map((e) => (
                          <li key={e.id} className="px-3 py-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <Link href={e.customer.link} className="text-sm font-semibold text-navy hover:text-primary">{e.customer.code} · {e.customer.name}</Link>
                              <StatusPill status={e.status === "active" ? "pending" : e.status === "completed" ? "completed" : "stopped"} label={e.status_label} />
                            </div>
                            <p className="text-xs text-muted">Bước hiện tại {e.current_step}{e.next_run_at ? ` · đến hạn ${fmtDayMonth(splitLocal(e.next_run_at, tz).date)} ${splitLocal(e.next_run_at, tz).time}` : ""}{e.owner ? ` · phụ trách ${e.owner.display_name}` : ""}</p>
                            {e.stop_reason ? <p className="mt-1 text-xs font-semibold text-danger">{e.stop_reason}</p> : null}
                            {e.runs.length ? (
                              <ul className="mt-1 space-y-0.5 text-xs text-muted">
                                {e.runs.map((r) => <li key={r.id}>Bước {r.step_no}: <span className={r.status === "blocked" || r.status === "failed" ? "text-danger" : r.status === "manual_task" ? "text-warning" : "text-success"}>{r.status_label}</span>{r.reason ? ` · ${r.reason}` : ""} · {fmtDayMonth(splitLocal(r.ran_at, tz).date)} {splitLocal(r.ran_at, tz).time}{r.activity_id ? <> · <Link href={`/activities?id=${r.activity_id}`} className="text-primary hover:underline">mở việc</Link></> : null}</li>)}
                              </ul>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    ) : <p className="text-sm text-muted">Chưa có khách trong phạm vi bạn xem.</p>}
                  </div>
                </div>
              )}
            </ApiState>
          ) : <EmptyHint title="Chọn chuỗi" />}
        </Card>
        <Card title="Điều kiện và giới hạn">
          {s ? (
            <div className="space-y-4">
              <KeyValue items={[
                { label: "Nhóm khách", value: s.segment ? `${s.segment.name}${s.segment.match_count !== null ? ` (${s.segment.match_count})` : ""}` : "Chọn khi ghi danh" },
                { label: "Mục đích", value: s.purpose_label },
                { label: "Trạng thái", value: s.status_label },
                { label: "Người duyệt", value: s.approval?.status === "pending" ? (s.approval.approvers.map((a) => a.display_name).join(", ") || "Giám đốc kinh doanh") : s.approver?.display_name ?? "Giám đốc kinh doanh" },
                { label: "Hạn mức", value: `${s.sent_today}/${s.daily_quota} tin hôm nay` },
                { label: "Người soạn", value: s.owner?.display_name ?? "" }
              ]} />
              <Notice tone="warning">Dừng khi khách từ chối, phản hồi, cơ hội đóng hoặc đổi người phụ trách. Quyền liên hệ được kiểm tra lại ngay trước mỗi bước; kênh chưa kết nối chuyển thành việc thủ công.</Notice>
              {s.approval ? (
                <div className="space-y-1 text-sm">
                  <p className="font-semibold text-navy">Yêu cầu duyệt: <StatusPill status={s.approval.status} label={s.approval.status === "pending" ? "Chờ duyệt" : s.approval.status === "approved" ? "Đã duyệt" : s.approval.status === "rejected" ? "Từ chối" : s.approval.status === "changes_requested" ? "Yêu cầu sửa" : "Hết hiệu lực"} /></p>
                  <p className="text-xs text-muted">Gửi bởi {s.approval.requested_by?.display_name} lúc {fmtDayMonth(splitLocal(s.approval.requested_at, tz).date)} {splitLocal(s.approval.requested_at, tz).time}</p>
                  {s.approval.decision_reason ? <p className="text-xs text-muted">Lý do: {s.approval.decision_reason}</p> : null}
                  {s.approval.invalidated_reason ? <p className="text-xs text-muted">{s.approval.invalidated_reason}</p> : null}
                </div>
              ) : null}
              {s.approval?.status === "pending" ? (
                <div className="flex flex-wrap gap-2">
                  <Button variant="primary" size="sm" loading={post.pending} disabledReason={s.reasons.approve} onClick={() => act("approve", { decision: "approved" }, "Đã duyệt và bật chuỗi")}>Duyệt</Button>
                  <Button size="sm" disabledReason={s.reasons.approve} onClick={() => setDecide("changes_requested")}>Yêu cầu sửa</Button>
                  <Button size="sm" variant="ghost" disabledReason={s.reasons.approve} onClick={() => setDecide("rejected")}>Từ chối</Button>
                </div>
              ) : null}
              <div className="flex flex-wrap gap-2">
                {s.status === "active" ? <Button size="sm" icon={<Pause className="h-3.5 w-3.5" />} loading={post.pending} disabledReason={s.can.pause ? null : s.reasons.manage} onClick={() => act("pause", { expected_version: s.version }, "Đã tạm dừng chuỗi")}>Tạm dừng</Button> : null}
                {s.status === "paused" ? <Button size="sm" variant="primary" icon={<Play className="h-3.5 w-3.5" />} loading={post.pending} disabledReason={s.can.activate ? null : s.reasons.activate ?? s.reasons.manage} onClick={() => act("activate", { expected_version: s.version }, "Đã bật lại chuỗi")}>Bật lại</Button> : null}
                {["active", "paused"].includes(s.status) ? <Button size="sm" variant="danger" icon={<Square className="h-3.5 w-3.5" />} disabledReason={s.can.stop ? null : s.reasons.manage} onClick={() => setStopping(true)}>Dừng chuỗi</Button> : null}
              </div>
              <p className="text-xs text-muted">AI không tự gửi tin hay bật chuỗi; gửi hàng loạt cần quyền được cấp.</p>
            </div>
          ) : <p className="text-sm text-muted">Chọn chuỗi để xem điều kiện.</p>}
        </Card>
      </div>
      <SequenceEditor open={editor !== null} onClose={() => setEditor(null)} existing={editor === "edit" ? s ?? null : null} onSaved={(x) => { setEditor(null); setUrl({ id: x.id }); refresh(x); }} />
      {s ? <AudienceModal seq={s} open={audience} onClose={() => setAudience(false)} onEnrolled={(x) => { setAudience(false); refresh(x); }} /> : null}
      <ConfirmDialog open={decide !== null} onClose={() => setDecide(null)} title={decide === "rejected" ? "Từ chối chuỗi" : "Yêu cầu sửa chuỗi"} description="Chuỗi quay về bản nháp; người soạn nhận thông báo kèm lý do." confirmLabel={decide === "rejected" ? "Từ chối" : "Gửi yêu cầu sửa"} tone="warning" requireReason loading={post.pending} onConfirm={async (reason) => { await act("approve", { decision: decide, reason }, decide === "rejected" ? "Đã từ chối chuỗi" : "Đã yêu cầu sửa"); setDecide(null); }} />
      <ConfirmDialog open={stopping} onClose={() => setStopping(false)} title="Dừng chuỗi" description="Mọi khách đang chờ bước sẽ dừng và ghi lý do. Không thể bật lại chuỗi đã dừng; tạo bản sao nếu cần chạy lại." confirmLabel="Dừng chuỗi" tone="danger" requireReason loading={post.pending} onConfirm={async (reason) => { await act("stop", { expected_version: s!.version, reason }, "Đã dừng chuỗi"); setStopping(false); }} />
    </div>
  );
}
