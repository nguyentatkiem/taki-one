"use client";
/**
 * Khối nội dung hồ sơ khách hàng 360 (M09) và bản điện thoại (M35): dòng thời gian gộp nguồn (đã lọc quyền ở máy chủ),
 * người liên hệ (một người nhiều quan hệ), giao dịch, chăm sóc, quyền liên hệ + yêu cầu dữ liệu cá nhân.
 * Nội dung khách hiển thị dạng văn bản thuần; mục có dấu hiệu chỉ dẫn độc được gắn cờ.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, Ban, Building2, Clock, FileText, Lock, ShieldCheck, ShieldOff } from "lucide-react";
import { Button, Card, ConfirmDialog, KeyValue, Notice, SegmentedControl, StatusBadge, useToast } from "@taki/design-system";
import { ACTIVITY_KIND_LABELS, CHANNEL_LABELS, CONSENT_STATUS_LABELS, HANDOFF_STATUS_LABELS, OPPORTUNITY_STATUS_LABELS, PURPOSE_LABELS, QUOTE_STATUS_LABELS, SOURCE_LABELS } from "@taki/contracts";
import { api, useAction, useApi } from "@/lib/api";
import { dmy, timeOf } from "@/lib/format";
import { Avatar, EmptyHint, Money, PersonLabel, SourceRef, StatusPill } from "./common";
import { CONSENT_TONE, ContactCheckPill, DR_KIND, DR_STATUS, ENT_STATE, ORDER_STATUS, REL_STATE, SUPPORT_STATE, type Customer360, type TimelineItem } from "./g2-common";
import { ConsentDialog, DataRequestDialog } from "./g2-dialogs";

const KIND_FILTERS = [
  { key: "all", label: "Tất cả" },
  { key: "activity", label: "Hoạt động" },
  { key: "message", label: "Tin nhắn" },
  { key: "quote", label: "Báo giá" },
  { key: "closure", label: "Chốt" },
  { key: "payment", label: "Thanh toán" },
  { key: "handoff", label: "Bàn giao" },
  { key: "support", label: "Hỗ trợ" }
] as const;

const TL_STATUS: Record<string, string> = { ...QUOTE_STATUS_LABELS, ...HANDOFF_STATUS_LABELS, planned: "Đã lên lịch", done: "Đã xong", cancelled: "Đã huỷ", won: "Thắng", lost: "Mất", reopened: "Mở lại", paid: "Đã thu đủ", partial: "Chưa thu đủ", open: "Đang mở", pending: "Đang chờ", resolved: "Đã xử lý", received: "Đã nhận", sent: "Đã gửi", delivered: "Đã phát", read: "Đã đọc", failed: "Lỗi", draft: "Nháp" };

export function Timeline({ customerId, compact, max }: { customerId: string; compact?: boolean; max?: number }) {
  const [kind, setKind] = React.useState<(typeof KIND_FILTERS)[number]["key"]>("all");
  const [limit, setLimit] = React.useState(max ?? 30);
  const state = useApi<TimelineItem[]>(`/customers/${customerId}/timeline?limit=${limit}${kind !== "all" ? `&kind=${kind}` : ""}`);
  const items = state.data ?? [];
  return (
    <div className="space-y-3">
      {!compact ? (
        <div className="overflow-x-auto"><SegmentedControl label="Lọc dòng thời gian" options={KIND_FILTERS.map((k) => ({ key: k.key, label: k.label }))} value={kind} onChange={(v) => { setKind(v); setLimit(30); }} /></div>
      ) : null}
      {state.error ? <Notice tone="danger" title={state.error.message}>Mã {state.error.code}{state.error.requestId ? ` · yêu cầu ${state.error.requestId}` : ""} <Button size="sm" onClick={state.reload}>Thử lại</Button></Notice> : null}
      {state.loading && !items.length ? <p className="text-sm text-muted">Đang tải dòng thời gian…</p> : !items.length && !state.error ? <EmptyHint icon={<Clock className="h-6 w-6" />} title="Chưa có hoạt động trong phạm vi bạn được xem" description="Cuộc gọi, tin nhắn, báo giá, kết quả chốt, thanh toán và hỗ trợ sẽ hiện ở đây." /> : (
        <ol className="relative space-y-5 border-l border-border pl-5">
          {items.map((i) => (
            <li key={i.id} className="relative">
              <span className="absolute -left-[26px] top-1.5 h-3 w-3 rounded-full border-2 border-white bg-primary" aria-hidden />
              <div className="flex flex-wrap items-center gap-2">
                {i.link ? <Link href={i.link} className="font-semibold text-navy hover:text-primary">{i.title}</Link> : <span className="font-semibold text-navy">{i.title}</span>}
                {i.status && !compact ? <StatusPill status={i.status} label={TL_STATUS[i.status] ?? i.status} /> : null}
                {i.private ? <StatusBadge tone="neutral" icon={<Lock className="h-3 w-3" />}>Ghi chú riêng</StatusBadge> : null}
                {i.flags ? <StatusBadge tone="warning" icon={<AlertTriangle className="h-3 w-3" />} title="Nội dung khách có dấu hiệu chỉ dẫn lạ; chỉ hiển thị, không thực thi">Cần thận trọng</StatusBadge> : null}
              </div>
              <p className="mt-0.5 text-xs text-muted">
                {i.at ? `${dmy(i.at).slice(0, 5)} · ${timeOf(i.at)}` : "Chưa có thời điểm"} · {i.author?.display_name ?? i.author_label ?? "Hệ thống"} · {i.kind === "activity" && i.sub_kind ? `${ACTIVITY_KIND_LABELS[i.sub_kind] ?? i.sub_kind} · ` : ""}{i.source_label}
                {i.opportunity?.code ? <> · <Link className="text-primary hover:underline" href={`/opportunities/${i.opportunity.id}`}>{i.opportunity.code}</Link></> : null}
              </p>
              {i.summary ? <p className="mt-1 whitespace-pre-line text-sm text-text">{i.summary}</p> : null}
            </li>
          ))}
        </ol>
      )}
      {!compact && state.page?.next_cursor ? <Button variant="ghost" onClick={() => setLimit((x) => Math.min(100, x + 30))} disabledReason={limit >= 100 ? "Mở từng nguồn để xem thêm" : null}>Xem thêm</Button> : null}
      {state.meta ? <p className="text-xs text-muted">Dữ liệu tính đến {dmy(state.meta.as_of)} {timeOf(state.meta.as_of)} · mỗi mục đã lọc theo quyền của bạn{state.meta.warnings?.length ? ` · ${state.meta.warnings.join(" · ")}` : ""}</p> : null}
    </div>
  );
}

export function ContactsTab({ data }: { data: Customer360 }) {
  if (!data.contacts.length) return <EmptyHint title="Chưa có người liên hệ" description="Thêm người liên hệ với ít nhất một điện thoại hoặc email hợp lệ." />;
  return (
    <ul className="space-y-3">
      {data.contacts.map((c) => (
        <li key={c.id} className="rounded-lg border border-border p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <Avatar member={{ display_name: c.display_name, full_name: c.display_name, avatar_color: "#1260E8" }} size={40} />
              <div className="min-w-0">
                <p className="font-semibold text-navy">{c.display_name}{c.is_primary ? <span className="ml-2 align-middle"><StatusBadge tone="info">Đầu mối chính</StatusBadge></span> : null}</p>
                <p className="text-sm text-muted">{c.title ?? "Chưa có chức danh"}</p>
              </div>
            </div>
            <div className="text-right text-sm">
              <p className="tabular-nums text-navy">{c.phone ?? "Chưa có điện thoại"}{c.phone_shared ? <span className="ml-1 text-xs text-warning">(số dùng chung)</span> : null}</p>
              <p className="text-navy">{c.email ?? "Chưa có email"}</p>
              <p className="text-xs text-muted">{c.verified_at ? `Đã xác minh ${dmy(c.verified_at)}` : "Chưa xác minh"}{c.contact_masked ? " · đã che theo quyền" : ""}</p>
            </div>
          </div>
          {c.relations.length ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {c.relations.map((r) => (
                <Link key={r.id} href={`/accounts/${r.account_id}`} className="inline-flex items-center gap-1.5 rounded-md border border-border bg-subtle px-2 py-1 text-xs text-navy hover:border-primary">
                  <Building2 className="h-3.5 w-3.5 text-muted" aria-hidden />{r.account_name} · {r.role_label}
                  <StatusBadge tone={REL_STATE[r.state].tone}>{REL_STATE[r.state].label}</StatusBadge>
                  {r.valid_to ? <span className="text-muted">đến {dmy(r.valid_to)}</span> : null}
                </Link>
              ))}
            </div>
          ) : null}
          {c.other_organizations ? <p className="mt-2 text-xs text-muted">Một danh tính, nhiều quan hệ: người này còn gắn với {c.other_organizations} doanh nghiệp khác bạn được xem (không nhân bản người).</p> : null}
          <div className="mt-3 flex flex-wrap gap-2">
            {c.contactability.map((k) => (
              <span key={`${k.channel}-${k.purpose}`} className="inline-flex items-center gap-1.5 text-xs text-muted">{k.label}: <ContactCheckPill c={k} /></span>
            ))}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function DealsTab({ data }: { data: Customer360 }) {
  return (
    <div className="space-y-5">
      <div>
        <h3 className="mb-2 text-sm font-bold text-navy">Cơ hội ({data.opportunities.length})</h3>
        {data.opportunities.length ? (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {data.opportunities.map((o) => (
              <li key={o.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <Link href={o.link} className="font-semibold text-navy hover:text-primary">{o.code} · {o.name}</Link>
                  <p className="text-xs text-muted">{o.pipeline.name} · {o.stage.name}{o.product ? ` · ${o.product.name}` : ""}{o.original_opportunity_id ? " · tái mua gắn giao dịch gốc" : ""}</p>
                  {o.next_action && o.status === "open" ? <p className="mt-0.5 text-xs text-muted">Bước tiếp: {o.next_action}{o.next_action_due_at ? ` · hạn ${timeOf(o.next_action_due_at)} ${dmy(o.next_action_due_at)}` : ""}</p> : null}
                  {o.quotes.length ? <div className="mt-1 flex flex-wrap gap-1.5">{o.quotes.map((q) => <SourceRef key={q.id} href={q.link} code={`${q.code}${q.version_no ? ` v${q.version_no}` : ""}`} label={q.status ? QUOTE_STATUS_LABELS[q.status] ?? q.status : undefined} />)}</div> : null}
                </div>
                <div className="text-right">
                  <StatusPill status={o.status} label={OPPORTUNITY_STATUS_LABELS[o.status] ?? o.status} />
                  <p className="mt-1 text-sm font-semibold text-navy"><Money value={o.status === "won" ? o.agreed_amount : o.amount} currency={o.currency} /></p>
                  <p className="text-xs text-muted">{o.owner?.display_name}</p>
                </div>
              </li>
            ))}
          </ul>
        ) : <EmptyHint title="Chưa có cơ hội trong phạm vi bạn được xem" />}
        <p className="mt-1 text-xs text-muted">{data.totals.definition}</p>
      </div>
      <div>
        <h3 className="mb-2 text-sm font-bold text-navy">Đơn hàng và thanh toán (đọc từ hệ thống tài chính)</h3>
        {data.orders === null ? <p className="text-sm text-muted">{data.orders_hidden_reason}</p> : data.orders.length ? (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {data.orders.map((o) => (
              <li key={o.id} className="grid gap-2 px-4 py-3 text-sm sm:grid-cols-4">
                <span><Link href={o.link} className="font-semibold text-navy hover:text-primary">{o.external_order_id ?? "Chưa có mã đơn"}</Link><span className="block text-xs text-muted">{ORDER_STATUS[o.status] ?? o.status} · {o.source_system}</span></span>
                <span>Tổng đơn<span className="block font-semibold"><Money value={o.order_total} currency={o.currency} /></span></span>
                <span>Thu ròng<span className="block font-semibold"><Money value={o.net_received} currency={o.currency} empty="Chưa có xác nhận" /></span></span>
                <span>Còn phải thu<span className="block font-semibold"><Money value={o.outstanding} currency={o.currency} empty="Chưa có dữ liệu" /></span><span className="block text-xs text-muted">{o.as_of ? `Tính đến ${dmy(o.as_of)} ${timeOf(o.as_of)}` : "Chưa đồng bộ"}</span></span>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">Chưa có đơn hàng liên kết. Thắng không đồng nghĩa đã thu tiền.</p>}
      </div>
    </div>
  );
}

export function CareTab({ data }: { data: Customer360 }) {
  return (
    <div className="space-y-5">
      {data.upsell_blocked ? <Notice tone="warning" title="Sự cố hỗ trợ đang chặn bán thêm">Theo chính sách CSKH, xử lý xong sự cố trước khi mở chiến dịch bán thêm hoặc tái mua.</Notice> : null}
      <div>
        <h3 className="mb-2 text-sm font-bold text-navy">Quyền lợi đang có</h3>
        {data.entitlements.length ? (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {data.entitlements.map((e) => (
              <li key={e.id} className="flex flex-wrap items-start justify-between gap-2 px-4 py-3 text-sm">
                <span><span className="font-semibold text-navy">{e.product.name}</span><span className="block text-xs text-muted">{e.starts_on ? dmy(e.starts_on) : "?"} đến {e.ends_on ? dmy(e.ends_on) : "không thời hạn"} · nguồn {e.source_system}</span>{e.benefits.length ? <span className="block text-xs text-muted">{e.benefits.join(" · ")}</span> : null}</span>
                <StatusBadge tone={ENT_STATE[e.status]?.tone ?? "neutral"}>{ENT_STATE[e.status]?.label ?? e.status}</StatusBadge>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">Chưa có quyền lợi được hệ thống đào tạo/vận hành xác nhận.</p>}
        {data.entitlements.some((e) => e.status === "active") ? <Link href="/renewals" className="mt-1 inline-block text-sm text-primary hover:underline">Xem tái mua và gia hạn</Link> : null}
      </div>
      <div>
        <h3 className="mb-2 text-sm font-bold text-navy">Yêu cầu hỗ trợ</h3>
        {data.support_cases.length ? (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {data.support_cases.map((s) => (
              <li key={s.id} className="flex flex-wrap items-start justify-between gap-2 px-4 py-3 text-sm">
                <span><span className="font-semibold text-navy">{s.code} · {s.subject}</span><span className="block text-xs text-muted">Mở {dmy(s.opened_at)}{s.resolved_at ? ` · xử lý xong ${dmy(s.resolved_at)}` : ""} · mức {s.severity === "high" ? "cao" : s.severity === "medium" ? "trung bình" : "thấp"} · nguồn {s.source_system}</span></span>
                <span className="flex flex-wrap gap-1.5"><StatusBadge tone={SUPPORT_STATE[s.status]?.tone ?? "neutral"}>{SUPPORT_STATE[s.status]?.label ?? s.status}</StatusBadge>{s.blocks_upsell && s.status !== "resolved" ? <StatusBadge tone="danger">Chặn bán thêm</StatusBadge> : null}</span>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">Không có yêu cầu hỗ trợ.</p>}
      </div>
      <div>
        <h3 className="mb-2 text-sm font-bold text-navy">Bàn giao sau chốt</h3>
        {data.handoffs.length ? (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {data.handoffs.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                <Link href={h.link} className="font-semibold text-navy hover:text-primary">Bàn giao {h.target_system === "cskh" ? "CSKH" : h.target_system === "lms" ? "đào tạo" : "vận hành"}</Link>
                <span className="flex items-center gap-2"><StatusPill status={h.status} label={HANDOFF_STATUS_LABELS[h.status] ?? h.status} />{h.enrollment_state === "waiting_payment" ? <StatusBadge tone="pending">Ghi danh chờ thanh toán</StatusBadge> : null}{h.receiver ? <span className="text-xs text-muted">{h.receiver.display_name}</span> : null}</span>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">Chưa có bàn giao.</p>}
      </div>
      {data.segments.length ? (
        <div>
          <h3 className="mb-2 text-sm font-bold text-navy">Phân khúc</h3>
          <div className="flex flex-wrap gap-2">{data.segments.map((s) => <Link key={s.id} href={s.link} className="rounded-md bg-primary-soft px-2 py-1 text-xs font-semibold text-primary">{s.name}</Link>)}</div>
        </div>
      ) : null}
    </div>
  );
}

interface ConsentView { history: { id: string; contact_id: string | null; channel: string; purpose: string; status: string; source: string; text_version: string | null; recorded_at: string; recorded_by: { display_name: string } | null; revoked_at: string | null; superseded_at: string | null; current: boolean }[]; suppressions: { id: string; contact_id: string | null; channel: string | null; purpose: string | null; reason: string; created_at: string; lifted_at: string | null; active: boolean; created_by: { display_name: string } | null }[]; matrix: { contact_id: string; contact_name: string; channel: string; channel_label: string; purpose: string; purpose_label: string; allowed: boolean; reason: string | null; consent_status: string; suppressed: boolean }[]; note: string }

export function ConsentTab({ data, onChanged }: { data: Customer360; onChanged: () => void }) {
  const toast = useToast();
  const id = data.customer.id;
  const view = useApi<ConsentView>(`/customers/${id}/consents`);
  const [open, setOpen] = React.useState(false);
  const [drOpen, setDrOpen] = React.useState(false);
  const [lift, setLift] = React.useState<string | null>(null);
  const [block, setBlock] = React.useState(false);
  const [dr, setDr] = React.useState<{ id: string; to: string; version: number } | null>(null);
  const reloadAll = () => { view.reload(); onChanged(); };
  const liftAct = useAction(async (key, sid: string, reason: string) => { await api.post(`/suppressions/${sid}/lift`, { reason }, key); toast.push({ tone: "success", title: "Đã gỡ danh sách chặn" }); setLift(null); reloadAll(); });
  const blockAct = useAction(async (key, reason: string) => { await api.post(`/customers/${id}/suppressions`, { reason }, key); toast.push({ tone: "success", title: "Đã chặn mọi liên hệ với khách" }); setBlock(false); reloadAll(); });
  const drAct = useAction(async (key, reason: string) => { if (!dr) return; await api.post(`/data-requests/${dr.id}/transition`, { to: dr.to, expected_version: dr.version, identity_verified: dr.to === "completed" ? true : undefined, note: reason }, key); toast.push({ tone: "success", title: "Đã cập nhật yêu cầu dữ liệu" }); setDr(null); reloadAll(); });
  const v = view.data;
  const contacts = [...new Set((v?.matrix ?? []).map((m) => m.contact_id))];
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" icon={<ShieldCheck className="h-4 w-4" />} disabledReason={data.can.manage_consent ? null : "Bạn không có quyền quản lý quyền liên hệ"} onClick={() => setOpen(true)}>Ghi nhận quyền liên hệ</Button>
        <Button variant="danger" icon={<Ban className="h-4 w-4" />} disabledReason={data.can.manage_consent ? null : "Bạn không có quyền quản lý quyền liên hệ"} onClick={() => setBlock(true)}>Chặn mọi liên hệ</Button>
        <Button icon={<FileText className="h-4 w-4" />} disabledReason={data.can.data_request ? null : "Bạn không có quyền tiếp nhận yêu cầu dữ liệu"} onClick={() => setDrOpen(true)}>Yêu cầu dữ liệu cá nhân</Button>
      </div>
      {view.error ? <Notice tone="danger" title={view.error.message} /> : !v ? <p className="text-sm text-muted">Đang tải quyền liên hệ…</p> : (
        <>
          <p className="text-xs text-muted">{v.note}</p>
          {contacts.map((cid) => {
            const rows = v.matrix.filter((m) => m.contact_id === cid);
            return (
              <div key={cid} className="overflow-x-auto rounded-lg border border-border">
                <p className="border-b border-border bg-table-head px-3 py-2 text-sm font-semibold text-navy">{rows[0]?.contact_name}</p>
                <table className="w-full text-sm">
                  <thead><tr className="text-left text-xs text-muted"><th className="px-3 py-1.5">Kênh</th><th className="px-3 py-1.5">Chăm sóc</th><th className="px-3 py-1.5">Giao dịch</th><th className="px-3 py-1.5">Tiếp thị</th></tr></thead>
                  <tbody>
                    {["phone", "email", "zalo", "sms"].map((ch) => (
                      <tr key={ch} className="border-t border-border">
                        <td className="px-3 py-1.5 font-medium">{CHANNEL_LABELS[ch]}</td>
                        {["care", "transactional", "marketing"].map((pu) => { const m = rows.find((x) => x.channel === ch && x.purpose === pu); return <td key={pu} className="px-3 py-1.5" title={m?.reason ?? undefined}>{m ? <ContactCheckPill c={m} /> : null}</td>; })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          })}
          <div>
            <h3 className="mb-2 text-sm font-bold text-navy">Danh sách chặn</h3>
            {v.suppressions.length ? (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {v.suppressions.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                    <span><span className="font-semibold text-navy">{s.channel ? CHANNEL_LABELS[s.channel] : "Mọi kênh"} · {s.purpose ? PURPOSE_LABELS[s.purpose] : "mọi mục đích"}</span><span className="block text-xs text-muted">{s.reason} · {dmy(s.created_at)}{s.created_by ? ` · ${s.created_by.display_name}` : ""}{s.lifted_at ? ` · đã gỡ ${dmy(s.lifted_at)}` : ""}</span></span>
                    {s.active ? <Button size="sm" icon={<ShieldOff className="h-3.5 w-3.5" />} disabledReason={data.can.manage_consent && data.access === "edit" ? null : "Cần quyền sửa hồ sơ và quản lý quyền liên hệ"} onClick={() => setLift(s.id)}>Gỡ chặn</Button> : <StatusBadge tone="neutral">Đã gỡ</StatusBadge>}
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted">Không có.</p>}
          </div>
          <div>
            <h3 className="mb-2 text-sm font-bold text-navy">Lịch sử đồng ý (không ghi đè)</h3>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {v.history.map((h) => (
                <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span><span className="font-semibold text-navy">{CHANNEL_LABELS[h.channel]} · {PURPOSE_LABELS[h.purpose]}</span><span className="block text-xs text-muted">{h.source}{h.text_version ? ` · văn bản ${h.text_version}` : ""} · {dmy(h.recorded_at)} {timeOf(h.recorded_at)}{h.recorded_by ? ` · ${h.recorded_by.display_name}` : ""}{h.revoked_at ? ` · rút lại ${dmy(h.revoked_at)}` : ""}</span></span>
                  <span className="flex gap-1.5"><StatusBadge tone={CONSENT_TONE[h.status] ?? "neutral"}>{CONSENT_STATUS_LABELS[h.status] ?? h.status}</StatusBadge>{h.current ? <StatusBadge tone="info">Hiện hành</StatusBadge> : <StatusBadge tone="neutral">Đã thay thế</StatusBadge>}</span>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
      {data.data_requests.length ? (
        <div>
          <h3 className="mb-2 text-sm font-bold text-navy">Yêu cầu dữ liệu cá nhân</h3>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {data.data_requests.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <span><span className="font-semibold text-navy">{DR_KIND[d.kind]}</span><span className="block text-xs text-muted">{d.requested_via} · tiếp nhận {dmy(d.created_at)}{d.due_at ? ` · hạn ${dmy(d.due_at)}` : ""}{d.owner ? ` · phụ trách ${d.owner.display_name}` : ""} · {d.identity_verified ? "đã kiểm tra danh tính" : "chưa kiểm tra danh tính"}</span></span>
                <span className="flex flex-wrap items-center gap-1.5">
                  <StatusBadge tone={DR_STATUS[d.status]?.tone ?? "neutral"}>{DR_STATUS[d.status]?.label ?? d.status}</StatusBadge>
                  {d.status === "open" ? <Button size="sm" disabledReason={data.can.manage_data_request ? null : "Cần quyền xử lý yêu cầu dữ liệu"} onClick={() => setDr({ id: d.id, to: "in_progress", version: d.version })}>Bắt đầu xử lý</Button> : null}
                  {d.status === "in_progress" ? <Button size="sm" variant="primary" disabledReason={data.can.manage_data_request ? null : "Cần quyền xử lý yêu cầu dữ liệu"} onClick={() => setDr({ id: d.id, to: "completed", version: d.version })}>Hoàn tất</Button> : null}
                  {d.status === "open" || d.status === "in_progress" ? <Button size="sm" variant="ghost" disabledReason={data.can.manage_data_request ? null : "Cần quyền xử lý yêu cầu dữ liệu"} onClick={() => setDr({ id: d.id, to: "rejected", version: d.version })}>Từ chối</Button> : null}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <ConsentDialog data={data} open={open} onClose={() => setOpen(false)} onSaved={reloadAll} />
      <DataRequestDialog customerId={id} open={drOpen} onClose={() => setDrOpen(false)} onSaved={reloadAll} />
      <ConfirmDialog open={Boolean(lift)} onClose={() => setLift(null)} title="Gỡ danh sách chặn" description="Chỉ gỡ khi khách đã đồng ý lại rõ ràng. Thao tác được ghi lịch sử kèm lý do." confirmLabel="Gỡ chặn" tone="warning" requireReason loading={liftAct.pending} onConfirm={(r) => lift && liftAct.run(lift, r)} />
      <ConfirmDialog open={block} onClose={() => setBlock(false)} title="Chặn mọi liên hệ với khách" description="Mọi kênh và mục đích sẽ bị chặn ngay trước khi gửi hoặc lập việc." confirmLabel="Chặn" tone="danger" requireReason loading={blockAct.pending} onConfirm={(r) => blockAct.run(r)} />
      <ConfirmDialog open={Boolean(dr)} onClose={() => setDr(null)} title={dr?.to === "completed" ? "Hoàn tất yêu cầu dữ liệu" : dr?.to === "rejected" ? "Từ chối yêu cầu dữ liệu" : "Bắt đầu xử lý yêu cầu"} description={dr?.to === "completed" ? "Xác nhận đã kiểm tra danh tính người yêu cầu và xử lý theo quy tắc lưu giữ của doanh nghiệp. Hệ thống không tự xoá dữ liệu." : "Ghi rõ lý do hoặc bước tiếp theo."} confirmLabel="Xác nhận" requireReason loading={drAct.pending} onConfirm={(r) => drAct.run(r)} />
    </div>
  );
}

/** Thông tin nguồn của khách (nguồn lead gốc; liên kết khi được xem lead). */
export function SourceText({ data }: { data: Customer360 }) {
  if (!data.source) return <span className="text-muted">Nhập tay</span>;
  const s = data.source;
  const text = [SOURCE_LABELS[s.source] ?? s.source, s.utm_source, s.campaign].filter(Boolean).join(" · ");
  return s.lead ? <Link href={s.lead.link} className="hover:text-primary">{text}</Link> : <span>{text}</span>;
}

export function PrimaryContactLine({ data }: { data: Customer360 }) {
  const p = data.contacts.find((c) => c.is_primary) ?? data.contacts[0];
  if (!p) return <span className="text-muted">Chưa có</span>;
  return <span className="tabular-nums">{p.phone ?? p.email ?? "Chưa có"}</span>;
}

export function OwnerLine({ data }: { data: Customer360 }) {
  return <PersonLabel member={data.customer.owner} size={24} />;
}

export function FocusPanel({ data }: { data: Customer360 }) {
  const f = data.focus;
  const lastWonOrder = data.orders?.find((o) => o.status === "linked");
  return (
    <div className="space-y-4">
      {f ? (
        <div>
          <p className="text-[34px] font-extrabold leading-tight text-primary"><Money value={f.amount} currency={f.currency} short /></p>
          <p className="text-sm text-muted">Cơ hội đang mở <Link href={f.link} className="font-semibold text-primary hover:underline">{f.code}</Link> · {f.name}</p>
        </div>
      ) : <EmptyHint title="Chưa có cơ hội đang mở" description="Tạo cơ hội khi khách có nhu cầu rõ." />}
      {lastWonOrder ? <Notice tone="warning">Đơn hàng {lastWonOrder.external_order_id ?? ""} là giao dịch trước của khách.</Notice> : null}
      {data.upsell_blocked ? <Notice tone="warning" title="Đang chặn bán thêm">Khách có sự cố hỗ trợ chưa xử lý.</Notice> : null}
      {f ? (
        <KeyValue items={[
          { label: "Bước tiếp", value: f.next_action ?? "Chưa có" },
          { label: "Hạn", value: f.next_action_due_at ? `${dmy(f.next_action_due_at).slice(0, 5)} · ${timeOf(f.next_action_due_at)}` : "Chưa đặt hạn" },
          { label: "Trạng thái", value: f.pending_quote ? `Chờ duyệt ${f.pending_quote.code} v${f.pending_quote.version_no}` : f.stage.name }
        ]} />
      ) : null}
      {data.totals.open_count > 1 ? <p className="text-xs text-muted">Khách có {data.totals.open_count} cơ hội đang mở (nhu cầu độc lập, không gộp doanh số).</p> : null}
    </div>
  );
}

export function DuplicatesPanel({ data, onMerge }: { data: Customer360; onMerge: (otherId: string, candidateId: string) => void }) {
  if (!data.duplicates.length) return null;
  return (
    <Card title="Gợi ý trùng hồ sơ" subtitle="Chỉ gợi ý; hệ thống không tự hợp nhất">
      <ul className="space-y-2">
        {data.duplicates.map((d) => (
          <li key={`${d.id}-${d.other.id}`} className="text-sm">
            <Link href={d.other.link} className="font-semibold text-navy hover:text-primary">{d.other.code} · {d.other.display_name}</Link>
            <p className="text-xs text-muted">Trùng {d.match_on === "phone" ? "điện thoại" : d.match_on === "email" ? "email" : "tên"} · độ tin cậy {d.confidence === "high" ? "cao" : d.confidence === "medium" ? "trung bình" : "thấp"}{d.shared_contact ? " · có thể là số dùng chung" : ""}</p>
            <Button size="sm" className="mt-1" disabledReason={data.can.merge ? null : "Cần quyền hợp nhất hồ sơ"} onClick={() => onMerge(d.other.id, d.id)}>So sánh và hợp nhất</Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
