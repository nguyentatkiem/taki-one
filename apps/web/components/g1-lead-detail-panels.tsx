"use client";
/**
 * G1 · M05 Chi tiết lead: ba cột như ảnh thiết kế (Hồ sơ lead · Nhu cầu và hành trình · Ưu tiên và bước tiếp).
 * Mọi dữ liệu có nguồn và hiển thị theo quyền (liên hệ đã che khi không được xem; bản ghi trùng ngoài phạm vi không lộ tên).
 */
import * as React from "react";
import Link from "next/link";
import { ArrowLeftRight, GitMerge, Inbox, ListChecks, Mail, Pencil, Phone, RefreshCw, ShieldCheck, ShieldX } from "lucide-react";
import { ACTIVITY_KIND_LABELS, CHANNEL_LABELS, CONSENT_STATUS_LABELS, PURPOSE_LABELS } from "@taki/contracts";
import { AuditTimeline, Button, Card, KeyValue, Notice, ProgressBar, StatusBadge, Tabs, useToast } from "@taki/design-system";
import { Avatar, EmptyHint, MissingList, PersonLabel, SlaBadge, StatusPill } from "@/components/common";
import { api, useAction } from "@/lib/api";
import { useSession } from "@/lib/session";
import { dateTime } from "@/lib/format";
import { EVENT_OUTCOME_LABELS, KIND_LABELS, OWNER_KIND_LABELS, WhenText, type LeadDetail } from "@/components/g1-lead-common";
import { AcceptLeadButton, AssignDialog, DismissDuplicateDialog, EditLeadDialog, MergeDialog, QualificationDialog, TransitionDialog } from "@/components/g1-lead-dialogs";

const DAY = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];

// ---------------------------------------------------------------- Cột 1: Hồ sơ lead

export function ProfileCard({ lead, onChanged }: { lead: LeadDetail; onChanged: () => void }) {
  const { can } = useSession();
  const toast = useToast();
  const [assign, setAssign] = React.useState(false);
  const [edit, setEdit] = React.useState(false);
  const route = useAction(async (key: string) => api.post<{ owner_id: string | null; queued: boolean; queue_reason: string | null }>(`/leads/${lead.id}/route`, { expected_version: lead.version }, key));
  const inQueue = !lead.owner && lead.status === "new";
  return (
    <Card title="Hồ sơ lead">
      <div className="flex flex-col items-start gap-3">
        <Avatar member={{ full_name: lead.display_name, display_name: lead.display_name, avatar_color: "#1260E8" }} size={64} />
        <div className="min-w-0">
          <h2 className="text-xl font-extrabold text-navy">{lead.display_name}</h2>
          <p className="mt-0.5 text-sm text-muted"><span className="font-mono">{lead.code}</span> · {KIND_LABELS[lead.kind] ?? lead.kind}{lead.org_name && lead.full_name ? ` · ${lead.org_name}` : ""}</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <StatusPill status={lead.status} label={lead.status_label} />
            {lead.is_test ? <StatusBadge tone="neutral">Bản ghi test (loại khỏi báo cáo)</StatusBadge> : null}
          </div>
        </div>
      </div>
      {inQueue ? <Notice className="mt-4" tone="warning" title="Lead đang ở hàng chờ">{lead.queue_reason ?? "Chưa có người đủ điều kiện nhận"}{lead.duty_member ? <span className="block text-xs">Người trực: {lead.duty_member.display_name}</span> : null}</Notice> : null}
      {lead.status === "needs_info" ? <Notice className="mt-4" tone="warning" title="Cần bổ sung liên hệ">{lead.queue_reason ?? "Thiếu điện thoại hoặc email hợp lệ"}. Lead chưa được chia cho sales.</Notice> : null}
      <KeyValue className="mt-4" items={[
        { label: "Phụ trách", value: lead.owner ? <PersonLabel member={lead.owner} size={24} sub={lead.team?.name ?? undefined} /> : <span className="text-warning">Hàng chờ</span> },
        { label: "Điện thoại", value: lead.phone ? <span className="tabular-nums">{lead.phone}</span> : lead.phone_raw ? <span className="text-warning">{lead.phone_raw} (sai định dạng)</span> : <span className="text-muted">Chưa có</span> },
        { label: "Email", value: lead.email ?? <span className="text-muted">Chưa có</span> },
        ...(lead.contact_masked ? [{ label: "Liên hệ", value: <span className="text-xs font-normal text-muted">Đã che theo quyền của bạn</span> }] : []),
        { label: "Nguồn", value: lead.source_label },
        { label: "Chiến dịch", value: lead.campaign?.name ?? <span className="text-muted">Chưa xác định</span> },
        { label: "Địa bàn", value: lead.region ?? <span className="text-muted">Chưa có</span> },
        { label: "Nhận lúc", value: <WhenText iso={lead.received_at} /> },
        { label: "Người nhập", value: lead.created_by?.display_name ?? (lead.source_system ? "Tích hợp tự động" : "Chưa rõ") },
        ...(lead.import_batch_id ? [{ label: "Nhập từ tệp", value: <Link className="text-primary hover:underline" href={`/leads/import?batch=${lead.import_batch_id}`}>Xem batch nhập</Link> }] : [])
      ]} />
      <div className="mt-4 flex flex-wrap gap-2">
        {lead.can.accept ? <AcceptLeadButton lead={lead} onDone={onChanged} /> : null}
        {lead.can.assign ? <Button icon={<ArrowLeftRight className="h-4 w-4" />} onClick={() => setAssign(true)}>{lead.owner ? "Chuyển chủ" : "Phân công"}</Button> : null}
        {inQueue && can("lead.assign") && lead.can.edit ? <Button icon={<RefreshCw className="h-4 w-4" />} loading={route.pending} onClick={async () => { const r = await route.run(); if (r) { toast.push({ tone: r.data.queued ? "warning" : "success", title: r.data.queued ? "Vẫn chưa có người đủ điều kiện nhận" : "Đã chia lại lead", detail: r.data.queue_reason ?? undefined }); onChanged(); } }}>Chia lại</Button> : null}
        <Button icon={<Pencil className="h-4 w-4" />} onClick={() => setEdit(true)} disabledReason={lead.can.edit ? (["converted", "merged"].includes(lead.status) ? "Lead đã chuyển đổi hoặc hợp nhất; sửa ở hồ sơ khách hàng" : null) : "Bạn chỉ có quyền xem lead này"}>Sửa</Button>
        <Link href={`/inbox?lead=${lead.id}`} className="inline-flex"><span className="inline-flex h-10 items-center gap-1.5 rounded-md border border-border-strong bg-surface px-3 text-sm font-semibold text-navy hover:bg-subtle"><Inbox className="h-4 w-4" aria-hidden />Mở hộp thư</span></Link>
        {lead.has_valid_contact ? <Link href={`/calls?new=1&lead=${lead.id}`} className="inline-flex"><span className="inline-flex h-10 items-center gap-1.5 rounded-md border border-border-strong bg-surface px-3 text-sm font-semibold text-navy hover:bg-subtle"><Phone className="h-4 w-4" aria-hidden />Ghi cuộc gọi</span></Link> : null}
      </div>
      {assign ? <AssignDialog lead={lead} open={assign} onClose={() => setAssign(false)} onDone={() => { setAssign(false); onChanged(); }} /> : null}
      {edit ? <EditLeadDialog lead={lead} open={edit} onClose={() => setEdit(false)} onDone={() => { setEdit(false); onChanged(); }} /> : null}
    </Card>
  );
}

// ---------------------------------------------------------------- Cột 2: Nhu cầu và hành trình

type JTab = "overview" | "activities" | "history" | "duplicates";

export function JourneyCard({ lead, onChanged, onMerged }: { lead: LeadDetail; onChanged: () => void; onMerged: (primaryId: string) => void }) {
  const [tab, setTab] = React.useState<JTab>("overview");
  const [qual, setQual] = React.useState(false);
  const [dismiss, setDismiss] = React.useState<string | null>(null);
  const [merge, setMerge] = React.useState<string | null>(null);
  const journey = React.useMemo(() => {
    const items: { at: string; title: React.ReactNode; detail?: React.ReactNode; tone?: "danger" | "warning" | "success" | "info" }[] = [];
    for (const e of lead.events) if (e.received_at) items.push({ at: e.received_at, title: e.outcome === "duplicate_event" ? "Nguồn gửi lại cùng sự kiện" : "Tiếp nhận lead", detail: `${EVENT_OUTCOME_LABELS[e.outcome] ?? e.outcome} · ${e.source_system}`, tone: e.outcome === "duplicate_event" ? "warning" : "info" });
    for (const h of lead.owner_history) if (h.changed_at) items.push({ at: h.changed_at, title: OWNER_KIND_LABELS[h.kind] ?? h.kind, detail: [h.to ? `cho ${h.to.display_name}` : null, h.reason].filter(Boolean).join(" · "), tone: h.kind === "queued" ? "warning" : "info" });
    for (const a of lead.activities) { const t = a.done_at ?? a.start_at ?? a.due_at ?? a.created_at; if (t) items.push({ at: t, title: `${ACTIVITY_KIND_LABELS[a.kind] ?? a.kind}: ${a.subject}`, detail: a.outcome_note ?? a.outcome ?? undefined, tone: a.status === "done" ? "success" : "info" }); }
    if (lead.qualified_at) items.push({ at: lead.qualified_at, title: "Đánh dấu đủ điều kiện", detail: lead.qualified_by ? `bởi ${lead.qualified_by.display_name}` : undefined, tone: "success" });
    if (lead.conversion?.converted_at) items.push({ at: lead.conversion.converted_at, title: "Chuyển thành cơ hội", tone: "success" });
    return items.sort((a, b) => b.at.localeCompare(a.at));
  }, [lead]);

  return (
    <Card title="Nhu cầu và hành trình khách hàng">
      <Tabs value={tab} onChange={setTab} tabs={[
        { key: "overview", label: "Tổng quan" },
        { key: "activities", label: "Hoạt động", badge: lead.activities.length ? <span className="rounded-full bg-subtle px-1.5 text-xs">{lead.activities.length}</span> : undefined },
        { key: "history", label: "Lịch sử" },
        { key: "duplicates", label: "Trùng và hợp nhất", badge: lead.duplicates.length ? <span className="rounded-full bg-warning-soft px-1.5 text-xs text-warning">{lead.duplicates.length}</span> : undefined }
      ]} />
      <div className="mt-4">
        {tab === "overview" ? (
          <div className="space-y-5">
            <Notice tone="info">Mỗi dữ liệu có nguồn và được hiển thị theo quyền truy cập. Nội dung khách nhập hiển thị dạng văn bản thuần.</Notice>
            <div>
              <p className="text-sm font-semibold text-navy">Nhu cầu</p>
              <p className="mt-1 whitespace-pre-wrap text-sm">{lead.need ?? <span className="text-muted">Chưa ghi nhận nhu cầu</span>}</p>
              <p className="mt-1 text-sm text-muted">Sản phẩm quan tâm: <span className="font-medium text-navy">{lead.product?.name ?? "Chưa xác định"}</span></p>
            </div>
            <div>
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-semibold text-navy">Thông tin xác minh ({lead.kind === "b2b" ? "doanh nghiệp" : "cá nhân"})</p>
                <Button size="sm" variant="ghost" icon={<Pencil className="h-4 w-4" />} onClick={() => setQual(true)} disabledReason={lead.can.edit && !["converted", "merged"].includes(lead.status) ? null : "Bạn chỉ có quyền xem lead này"}>Cập nhật</Button>
              </div>
              <KeyValue items={lead.qualification.map((q) => ({ label: q.label, value: q.missing ? <span className="font-normal text-muted">Chưa ghi</span> : q.is_unknown ? <StatusBadge tone="neutral">Chưa biết</StatusBadge> : q.display }))} />
            </div>
            {lead.first_touch || Object.keys(lead.utm).length ? (
              <div>
                <p className="text-sm font-semibold text-navy">Nguồn ghi nhận</p>
                <KeyValue items={[
                  ...(lead.first_touch ? [{ label: "Chạm đầu", value: `${lead.campaign?.name ?? lead.first_touch.campaign_id} · ${lead.first_touch.source}${lead.first_touch.medium ? ` / ${lead.first_touch.medium}` : ""}` }] : []),
                  ...Object.entries(lead.utm).map(([k, v]) => ({ label: k, value: <span className="font-mono text-xs">{v}</span> }))
                ]} />
              </div>
            ) : null}
            <div>
              <p className="mb-2 text-sm font-semibold text-navy">Hành trình</p>
              {journey.length ? <AuditTimeline items={journey.slice(0, 12).map((j) => ({ at: dateTime(j.at), title: j.title, detail: j.detail, tone: j.tone }))} /> : <EmptyHint title="Chưa có sự kiện" />}
            </div>
          </div>
        ) : null}

        {tab === "activities" ? (
          lead.activities.length ? (
            <ul className="divide-y divide-border">
              {lead.activities.map((a) => (
                <li key={a.id} className="py-3 text-sm">
                  <span className="flex flex-wrap items-center gap-2"><StatusBadge tone={a.status === "done" ? "success" : a.status === "cancelled" ? "neutral" : "info"}>{ACTIVITY_KIND_LABELS[a.kind] ?? a.kind}</StatusBadge><span className="font-semibold text-navy">{a.subject}</span></span>
                  <span className="mt-1 block text-xs text-muted">{a.owner?.display_name ?? ""} · <WhenText iso={a.done_at ?? a.start_at ?? a.due_at ?? a.created_at} />{a.outcome_note ? ` · ${a.outcome_note}` : ""}</span>
                </li>
              ))}
            </ul>
          ) : <EmptyHint title="Chưa có hoạt động" description="Cuộc gọi, lịch hẹn, ghi chú gắn với lead này (trong phạm vi bạn được xem) hiển thị tại đây" action={lead.has_valid_contact ? <Link className="text-sm font-semibold text-primary hover:underline" href={`/calls?new=1&lead=${lead.id}`}>Ghi cuộc gọi</Link> : undefined} />
        ) : null}

        {tab === "history" ? (
          <div className="space-y-5">
            <div>
              <p className="mb-2 text-sm font-semibold text-navy">Lịch sử chủ sở hữu</p>
              {lead.owner_history.length ? <AuditTimeline items={lead.owner_history.map((h) => ({ at: h.changed_at ? dateTime(h.changed_at) : "", title: `${OWNER_KIND_LABELS[h.kind] ?? h.kind}${h.to && h.kind !== "accepted" ? `: ${h.to.display_name}` : ""}${h.from && h.kind === "transferred" ? ` (từ ${h.from.display_name})` : ""}`, actor: h.by_system ? "Hệ thống" : h.changed_by?.display_name, detail: [h.rule?.name, h.reason].filter(Boolean).join(" · ") || undefined, tone: h.kind === "queued" ? "warning" : h.kind === "accepted" ? "success" : "info" }))} /> : <p className="text-sm text-muted">Chưa có lịch sử chủ sở hữu</p>}
            </div>
            <div>
              <p className="mb-2 text-sm font-semibold text-navy">Lịch sử nhận sự kiện từ nguồn</p>
              <ul className="space-y-1.5 text-sm">
                {lead.events.map((e) => (
                  <li key={e.id} className="rounded-md border border-border px-3 py-2">
                    <span className="flex flex-wrap items-center gap-2"><StatusBadge tone={e.outcome === "duplicate_event" ? "warning" : e.outcome === "rejected" ? "danger" : "info"}>{EVENT_OUTCOME_LABELS[e.outcome] ?? e.outcome}</StatusBadge><WhenText iso={e.received_at} /></span>
                    <span className="mt-0.5 block text-xs text-muted">{e.source_system}{e.external_id ? ` · mã nguồn ${e.external_id}` : ""}{e.correlation_id ? ` · truy vết ${e.correlation_id}` : ""}{e.payload_expires_at ? ` · payload lưu tới ${dateTime(e.payload_expires_at)}` : ""}</span>
                  </li>
                ))}
              </ul>
            </div>
            {lead.attribution_changes.length ? (
              <div>
                <p className="mb-2 text-sm font-semibold text-navy">Thay đổi ghi nhận nguồn</p>
                <ul className="space-y-1 text-sm">{lead.attribution_changes.map((a) => <li key={a.id}>{a.field}: {String(a.before ?? "trống")} → {String(a.after ?? "trống")} · {a.reason} · {a.changed_by?.display_name} · <WhenText iso={a.changed_at} /></li>)}</ul>
              </div>
            ) : null}
            {lead.merges.length ? (
              <div>
                <p className="mb-2 text-sm font-semibold text-navy">Hợp nhất</p>
                <ul className="space-y-1 text-sm">{lead.merges.map((m) => <li key={m.id}>{m.primary_id === lead.id ? "Đã gộp một lead khác vào lead này" : "Lead này đã được gộp vào lead chính"} · {m.reason} · {m.merged_by?.display_name} · <WhenText iso={m.merged_at} />{m.primary_id !== lead.id ? <> · <Link className="text-primary hover:underline" href={`/leads/${m.primary_id}`}>Mở lead chính</Link></> : <> · <Link className="text-primary hover:underline" href={`/leads/${m.merged_id}`}>Mở lead đã gộp</Link></>}</li>)}</ul>
              </div>
            ) : null}
          </div>
        ) : null}

        {tab === "duplicates" ? (
          lead.duplicates.length ? (
            <ul className="space-y-3">
              {lead.duplicates.map((d) => (
                <li key={d.id} className="rounded-lg border border-border p-3 text-sm">
                  <span className="flex flex-wrap items-center gap-2">
                    {d.other ? <Link className="font-semibold text-primary hover:underline" href={`/leads/${d.other.id}`}>{d.other.code} {d.other.name}</Link> : <span className="font-semibold text-muted">Bản ghi ngoài phạm vi của bạn</span>}
                    <StatusBadge tone="warning">Trùng {d.match_on === "phone" ? "điện thoại" : d.match_on === "email" ? "email" : "tên và tổ chức"}</StatusBadge>
                    <StatusBadge tone="neutral">Độ tin cậy {d.confidence === "high" ? "cao" : d.confidence === "medium" ? "trung bình" : "thấp"}</StatusBadge>
                    {d.shared_contact ? <StatusBadge tone="info">Có thể dùng chung liên hệ</StatusBadge> : null}
                  </span>
                  {d.note ? <span className="mt-1 block text-xs text-muted">{d.note}</span> : null}
                  {d.other ? <span className="mt-1 block text-xs text-muted">{d.other.status_label}{d.other.owner ? ` · phụ trách ${d.other.owner.display_name}` : ""}</span> : null}
                  <span className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" onClick={() => setDismiss(d.id)} disabledReason={lead.can.edit ? null : "Bạn chỉ có quyền xem lead này"}>Giữ riêng</Button>
                    <Button size="sm" icon={<GitMerge className="h-4 w-4" />} onClick={() => d.other && setMerge(d.other.id)} disabledReason={!lead.can.merge ? "Cần quyền hợp nhất lead (trưởng nhóm hoặc giám đốc)" : !d.other ? "Không đọc được bản ghi còn lại" : null}>Hợp nhất</Button>
                  </span>
                </li>
              ))}
            </ul>
          ) : <EmptyHint title="Không có gợi ý trùng đang mở" description="Điện thoại dùng chung không đủ để tự hợp nhất; gợi ý chỉ để người có quyền xem xét" />
        ) : null}
      </div>
      {qual ? <QualificationDialog lead={lead} open={qual} onClose={() => setQual(false)} onDone={() => { setQual(false); onChanged(); }} /> : null}
      <DismissDuplicateDialog dupId={dismiss} open={Boolean(dismiss)} onClose={() => setDismiss(null)} onDone={() => { setDismiss(null); onChanged(); }} />
      {merge ? <MergeDialog leadId={lead.id} otherId={merge} open={Boolean(merge)} onClose={() => setMerge(null)} onDone={(pid) => { setMerge(null); onMerged(pid); }} /> : null}
    </Card>
  );
}

// ---------------------------------------------------------------- Cột 3: Ưu tiên và bước tiếp

export function PriorityCard({ lead, onChanged }: { lead: LeadDetail; onChanged: () => void }) {
  const [trans, setTrans] = React.useState(false);
  const s = lead.score_detail;
  const cal = lead.calendar;
  const calText = `${cal.start}-${cal.end}, ${cal.days.map((d) => DAY[d]).join(", ")}${cal.breaks.length ? `, nghỉ ${cal.breaks.map((b) => `${b.start}-${b.end}`).join(", ")}` : ""} (${cal.timezone})`;
  return (
    <Card title="Ưu tiên và bước tiếp">
      <p className="text-[40px] font-extrabold leading-none text-primary tabular-nums">{s.score ?? "Chưa chấm"}{s.score !== null ? <span className="text-[28px]"> / 100</span> : null}</p>
      <p className="mt-1 text-sm text-muted">Điểm ưu tiên</p>
      <Notice className="mt-3" tone="warning">Điểm không phải xác suất mua; chỉ là mức ưu tiên xử lý.</Notice>
      {s.score !== null ? (
        <div className="mt-4 space-y-2 text-sm">
          <div><span className="flex justify-between"><span>Phù hợp</span><span className="font-semibold tabular-nums">{s.fit}/{s.fit_max}</span></span><ProgressBar value={s.fit} max={s.fit_max} label="Điểm phù hợp" /></div>
          <div><span className="flex justify-between"><span>Tương tác</span><span className="font-semibold tabular-nums">{s.engagement}/{s.engagement_max}</span></span><ProgressBar value={s.engagement} max={s.engagement_max} tone="success" label="Điểm tương tác" /></div>
        </div>
      ) : null}
      {s.reasons.length ? (
        <div className="mt-4">
          <p className="text-sm font-semibold text-navy">Lý do tăng giảm</p>
          <ul className="mt-1 space-y-1 text-sm">
            {s.reasons.map((r) => <li key={r.key} className="flex justify-between gap-2"><span className="min-w-0"><span className="block">{r.label}</span><span className="block truncate text-xs text-muted" title={r.evidence}>{r.evidence}</span></span><span className={`shrink-0 font-semibold tabular-nums ${r.points >= 0 ? "text-success" : "text-danger"}`}>{r.points >= 0 ? "+" : ""}{r.points}</span></li>)}
          </ul>
        </div>
      ) : null}
      {s.missing.length ? (
        <div className="mt-4">
          <p className="text-sm font-semibold text-navy">Dữ liệu còn thiếu (không tự bịa)</p>
          <MissingList items={s.missing.map((m) => ({ key: m.field, label: m.label }))} />
        </div>
      ) : null}
      <p className="mt-3 text-xs text-muted">Quy tắc phiên bản {s.version ?? "chưa có"}{s.scored_at ? ` · tính lúc ${dateTime(s.scored_at)}` : ""}</p>
      {!s.is_current && s.score !== null ? <p className="mt-1 text-xs text-warning">Điểm tính theo phiên bản cũ; phiên bản hiện hành là {s.active_version}.</p> : null}

      <KeyValue className="mt-4" items={[
        { label: "Bước tiếp", value: lead.next_action ?? <span className="font-normal text-muted">Chưa có bước tiếp</span> },
        { label: "Hạn", value: <WhenText iso={lead.next_action_due_at} empty="Chưa có hạn" /> },
        { label: "Trạng thái", value: <span className="inline-flex flex-col items-end gap-0.5"><StatusPill status={lead.status} label={lead.status_label} />{lead.status_reason ? <span className="text-xs font-normal text-muted">{lead.status_reason}</span> : null}</span> }
      ]} />
      <div className="mt-3">
        <Button className="w-full" icon={<ListChecks className="h-4 w-4" />} onClick={() => setTrans(true)} disabledReason={lead.can.transition ? null : lead.can.edit ? "Không có trạng thái kế tiếp hợp lệ" : "Bạn chỉ có quyền xem lead này"}>Đổi trạng thái</Button>
      </div>

      <div className="mt-5">
        <p className="text-sm font-semibold text-navy">SLA theo lịch đội</p>
        <ul className="mt-2 space-y-2 text-sm">
          <li><span className="block text-xs text-muted">Nhận lead</span><SlaBadge state={lead.owner ? lead.sla.accept.state : "not_applicable"} due={lead.sla.accept.due_at} />{lead.sla.accept.done_at ? <span className="block text-xs text-muted">Nhận lúc {dateTime(lead.sla.accept.done_at)}{lead.sla.accept.business_minutes !== null ? ` · ${lead.sla.accept.business_minutes} phút làm việc` : ""}</span> : null}</li>
          <li><span className="block text-xs text-muted">Liên hệ lần đầu</span><SlaBadge state={lead.owner ? lead.sla.first_contact.state : "not_applicable"} due={lead.sla.first_contact.due_at} />{lead.sla.first_contact.done_at ? <span className="block text-xs text-muted">Gọi lúc {dateTime(lead.sla.first_contact.done_at)}{lead.sla.first_contact.business_minutes !== null ? ` · ${lead.sla.first_contact.business_minutes} phút làm việc` : ""}</span> : null}</li>
        </ul>
        {lead.sla.breached_at ? <p className="mt-2 text-xs text-danger">Ghi nhận vi phạm lúc {dateTime(lead.sla.breached_at)}; trưởng nhóm đã được thông báo, hệ thống không tự chuyển chủ.</p> : null}
        <p className="mt-2 text-xs text-muted">Lịch làm việc: {calText}. Ngoài giờ bắt đầu tính ở khung làm việc kế tiếp.</p>
      </div>

      <div className="mt-5">
        <p className="text-sm font-semibold text-navy">Đồng ý liên hệ</p>
        <ul className="mt-2 space-y-1.5 text-sm">
          {lead.contactability.map((c) => (
            <li key={`${c.channel}-${c.purpose}`} className="flex items-start gap-2">
              {c.allowed ? <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden /> : <ShieldX className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden />}
              <span><span className="font-medium">{CHANNEL_LABELS[c.channel] ?? c.channel} · {PURPOSE_LABELS[c.purpose] ?? c.purpose}</span>: {c.allowed ? "được phép" : "không được phép"}<span className="block text-xs text-muted">{c.reason ?? `Đồng ý: ${CONSENT_STATUS_LABELS[c.consent_status] ?? c.consent_status}`}</span></span>
            </li>
          ))}
        </ul>
        {lead.consents.length ? <ul className="mt-2 space-y-0.5 text-xs text-muted">{lead.consents.map((c) => <li key={c.id}>{CHANNEL_LABELS[c.channel] ?? c.channel} · {PURPOSE_LABELS[c.purpose] ?? c.purpose}: {CONSENT_STATUS_LABELS[c.status] ?? c.status} ({c.source}{c.text_version ? `, ${c.text_version}` : ""})</li>)}</ul> : <p className="mt-2 text-xs text-muted">Chưa ghi nhận đồng ý liên hệ theo kênh; kiểm tra lại ngay trước khi gửi.</p>}
        {lead.suppressions.length ? <Notice className="mt-2" tone="danger" title="Đang trong danh sách chặn">{lead.suppressions.map((s) => s.reason).join("; ")}</Notice> : null}
        <p className="mt-2 flex items-center gap-1 text-xs text-muted"><Mail className="h-3 w-3" aria-hidden />Gửi tin luôn kiểm tra quyền liên hệ lại tại thời điểm gửi.</p>
      </div>
      {trans ? <TransitionDialog lead={lead} open={trans} onClose={() => setTrans(false)} onDone={() => { setTrans(false); onChanged(); }} /> : null}
    </Card>
  );
}
