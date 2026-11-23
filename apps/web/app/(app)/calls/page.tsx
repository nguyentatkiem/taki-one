"use client";
/**
 * M16 Cuộc gọi và ghi chú tư vấn. ?new=1&lead=<id> (hoặc &opportunity=<id>, &customer=<id>) mở sẵn biểu mẫu ghi cuộc gọi; ?id=<id> chọn cuộc gọi.
 * Không có bản ghi âm được phép thì không có transcript; tóm tắt AI là nháp chờ xác nhận.
 */
import * as React from "react";
import { PhoneCall } from "lucide-react";
import { Button, Card, KeyValue, SegmentedControl, cn } from "@taki/design-system";
import type { ResponseMeta } from "@taki/contracts";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, PersonLabel, SourceRef } from "@/components/common";
import { NoteEditor, OutcomeForm } from "@/components/g4-activity-forms";
import { CallAiPanel, NewCallForm, type CallDetail } from "@/components/g4-calls";
import { ActivityStatus, OfflineBanner, fmtDayMonth, splitLocal, type ActivityItem } from "@/components/g4-shared";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface CallsData { items: ActivityItem[]; counts: { total: number; planned: number; done: number; connected: number; attempts_not_connected: number }; outcomes: Record<string, string>; ai: { available: boolean; reason: string | null } }

export default function CallsPage() {
  const online = useOnline();
  const { session, can } = useSession();
  const [url, setUrl] = useUrlState({ id: "", new: "", lead: "", opportunity: "", customer: "", mine: "1", status: "" });
  const tz = session?.current?.member.timezone || "Asia/Ho_Chi_Minh";
  const list = useApi<CallsData>(session && can("activity.use") ? `/calls${qs({ mine: url.mine === "1" ? "1" : null, status: url.status || null, limit: 100 })}` : null);
  const detail = useApi<CallDetail>(url.id && !url.new ? `/calls/${url.id}` : null);
  useRealtime(["activity.updated", "resync"], () => {
    list.reload();
    if (url.id) detail.reload();
  });
  const now = session?.now ?? new Date().toISOString();
  const today = splitLocal(now, tz).date;
  const nowTime = splitLocal(now, tz).time;
  const select = (id: string) => setUrl({ id, new: null, lead: null, opportunity: null, customer: null });
  const changed = (c: ActivityItem) => {
    select(c.id);
    list.reload();
    detail.reload();
  };
  const outcomes = list.data?.outcomes ?? {};

  if (session && !can("activity.use")) {
    return (
      <div>
        <PageHeader code="M16" title="Cuộc gọi và ghi chú tư vấn" />
        <Card><EmptyHint title="Bạn không có quyền xem cuộc gọi khách hàng" /></Card>
      </div>
    );
  }

  return (
    <div>
      <PageHeader code="M16" title="Cuộc gọi và ghi chú tư vấn" subtitle="Cuộc gọi · Theo quyền và phạm vi được cấp" actions={<Button variant="primary" icon={<PhoneCall className="h-4 w-4" />} onClick={() => setUrl({ new: "1", id: null })}>Ghi cuộc gọi</Button>} />
      <div className="mb-4 space-y-2">
        <OfflineBanner online={online} />
        <MetaBar meta={list.meta as ResponseMeta | null} onRefresh={list.reload} label="Danh sách tính đến" />
      </div>
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[300px_minmax(0,1fr)_380px]">
        <Card title="Cuộc gọi" bodyClassName="p-0">
          <div className="flex flex-wrap gap-2 border-b border-border px-4 py-3">
            <SegmentedControl label="Phạm vi" value={url.mine === "1" ? "mine" : "all"} onChange={(v) => setUrl({ mine: v === "mine" ? "1" : "0" })} options={[{ key: "mine", label: "Của tôi" }, { key: "all", label: "Trong phạm vi" }]} />
            <SegmentedControl label="Trạng thái" value={url.status || "all"} onChange={(v) => setUrl({ status: v === "all" ? null : v })} options={[{ key: "all", label: "Tất cả" }, { key: "planned", label: "Sắp gọi" }, { key: "done", label: "Đã gọi" }]} />
          </div>
          <ApiState state={list}>
            {(d) => (
              <>
                <p className="px-4 pt-3 text-xs text-muted">{d.counts.total} cuộc gọi · {d.counts.connected} đã kết nối · {d.counts.attempts_not_connected} nỗ lực chưa kết nối · {d.counts.planned} sắp gọi</p>
                {d.items.length ? (
                  <ul className="max-h-[640px] divide-y divide-border overflow-y-auto">
                    {d.items.map((c) => (
                      <li key={c.id}>
                        <button type="button" onClick={() => select(c.id)} aria-current={url.id === c.id ? "true" : undefined} className={cn("w-full px-4 py-3 text-left hover:bg-subtle", url.id === c.id && "bg-primary-soft/60")}>
                          <span className="flex items-center justify-between gap-2">
                            <span className="truncate text-sm font-semibold text-navy">{c.customer?.name ?? c.lead?.name ?? c.subject}</span>
                            <ActivityStatus a={c} />
                          </span>
                          <span className="block truncate text-xs text-muted">{c.local.start ? `${fmtDayMonth(c.local.start.date)} ${c.local.start.time}` : ""} · {c.subject}</span>
                          <span className="block text-xs text-muted">{c.opportunity?.code ?? c.lead?.code ?? ""}{c.owner ? ` · ${c.owner.display_name}` : ""}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : <EmptyHint title="Chưa có cuộc gọi" description="Bấm Ghi cuộc gọi để lưu kết quả cuộc gọi vừa thực hiện." />}
              </>
            )}
          </ApiState>
        </Card>
        <Card title={url.new ? "Ghi cuộc gọi mới" : "Kết quả cuộc gọi"}>
          {url.new ? (
            list.data ? <NewCallForm outcomes={outcomes} tz={tz} today={today} nowTime={nowTime} init={{ lead_id: url.lead || null, opportunity_id: url.opportunity || null, customer_id: url.customer || null }} onCreated={(c) => changed(c)} onCancel={() => setUrl({ new: null, lead: null, opportunity: null, customer: null })} /> : null
          ) : url.id ? (
            <ApiState state={detail}>
              {(c) => (
                <div className="space-y-4">
                  <KeyValue items={[
                    { label: "Khách hàng", value: c.customer ? <SourceRef href={c.customer.link} code={c.customer.code ?? ""} label={c.customer.name ?? undefined} /> : c.lead ? <SourceRef href={c.lead.link} code={c.lead.code ?? ""} label={c.lead.name ?? undefined} /> : "Chưa gắn" },
                    { label: "Cơ hội", value: c.opportunity ? <SourceRef href={c.opportunity.link} code={c.opportunity.code ?? ""} label={c.opportunity.stage_name ?? undefined} /> : "Không gắn" },
                    { label: "Người liên hệ", value: c.contact?.name ?? "Chưa chọn" },
                    { label: "Phụ trách", value: <PersonLabel member={c.owner} size={24} /> },
                    { label: "Thời điểm", value: c.local.start ? `${fmtDayMonth(c.local.start.date)} · ${c.local.start.time}${c.duration_minutes !== null ? ` · ${c.duration_minutes} phút` : ""}` : "Chưa đặt" }
                  ]} />
                  {c.status === "planned" ? (
                    <OutcomeForm activity={c} outcomes={outcomes} tz={tz} submitLabel="Lưu kết quả gọi" onSaved={changed} onReload={() => { detail.reload(); list.reload(); }} />
                  ) : (
                    <>
                      <KeyValue items={[
                        { label: "Kết quả", value: <span>{c.outcome_label ?? c.status_label}{c.attempt_only ? <span className="block text-xs font-normal text-warning">Nỗ lực liên hệ, chưa trao đổi được với khách</span> : null}</span> },
                        { label: "Bước tiếp", value: c.next_step ?? "Chưa có" },
                        { label: "Hạn follow-up", value: c.next_step_due_at ? `${fmtDayMonth(splitLocal(c.next_step_due_at, tz).date)} · ${splitLocal(c.next_step_due_at, tz).time}` : "Chưa có" }
                      ]} />
                      <NoteEditor activity={c} onSaved={changed} onReload={() => detail.reload()} />
                    </>
                  )}
                </div>
              )}
            </ApiState>
          ) : <EmptyHint title="Chọn cuộc gọi" description="Chọn cuộc gọi ở danh sách hoặc ghi cuộc gọi mới." />}
        </Card>
        <Card title="Bản ghi và hỗ trợ AI">
          {url.id && !url.new && detail.data ? <CallAiPanel call={detail.data} tz={tz} onChanged={(c) => { detail.setData(c); list.reload(); }} /> : <p className="text-sm text-muted">{url.new ? "Lưu cuộc gọi trước; chỉ cuộc gọi có bản ghi âm được phép mới có transcript." : "Chọn cuộc gọi để xem bản ghi được phép và tóm tắt AI."}</p>}
        </Card>
      </div>
    </div>
  );
}
