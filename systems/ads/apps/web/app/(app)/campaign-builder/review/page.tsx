"use client";
/**
 * S30 Kiểm tra trước khi xuất bản (UI_30). Báo cáo lỗi chặn / cảnh báo cần xác nhận / thông tin, mỗi lỗi liên kết về bước sửa.
 * "Gửi duyệt" khác "Xuất bản": xuất bản chỉ khi không còn lỗi chặn và đã được duyệt đúng hash cấu hình.
 * Nền tảng nhận lệnh nhưng đang xét duyệt hiển thị "Chờ xét duyệt", không hiển thị "Đang chạy".
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, CalendarDays, Check, CheckCircle2, ChevronDown, Clock3, Eye, Info, Megaphone, Pencil, RefreshCw, Save, Send, ShieldCheck, Target, Users, Wallet, X, XCircle } from "lucide-react";
import { Button, Card, Checkbox, ConfirmDialog, EmptyState, Notice, OperationStateBadge, PlatformIcon, StatusBadge, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { date, dateTime, money, moneyFull } from "@/lib/format";
import { useSession } from "@/lib/session";
import { AdPreview, BuilderStepper, DonutAmount, type ThumbStyle, type VersionContent } from "@/components/groupF";

interface Item { key: string; category: string; severity: "error" | "warning" | "info"; title: string; detail: string; step: string; refs: string[] }
interface Report {
  generated_at: string; config_hash: string; errors: Item[]; warnings: Item[]; infos: Item[];
  categories: { key: string; label: string; status: "ok" | "error" | "warning" | "pending"; items: Item[] }[];
  summary: { errors: number; warnings: number; infos: number }; can_submit: boolean; approved: boolean; status: string; status_label: string;
  budget: null | { total_minor: string; days: number; daily_minor: string; start: string; end: string; timezone: string | null; currency: string; envelope: null | { id: string; name: string; ceiling_minor: string; available_minor: string } };
  creatives: { id: string; name: string; tags: string[]; format: string; thumbnail_style: ThumbStyle; content: VersionContent; approved_current: boolean; current_version: number }[];
}
interface Draft {
  id: string; name: string; status: string; status_label: string; step: string; version: number; config_hash: string; created_by: string; created_by_name: string | null;
  steps: { key: string; label: string }[];
  summary: { objective_label: string | null; kpi_label: string | null; product_name: string | null; account: null | { id: string; name: string; provider: string; currency: string }; campaign_type: string | null; goal_plan_name: string | null };
  approval: { approved: boolean; by: string | null; at: string | null; expires_at: string | null; history: { id: string; decision: string; reason: string | null; actor_name: string | null; created_at: string; revoked: boolean; matches_current: boolean }[] };
  action_plan: null | { id: string; state: string; created_at: string; operations: { id: string; state: string; state_label: string; error_message: string | null; provider_receipt: string | null; updated_at: string }[] };
  entity: null | { id: string; name: string; external_id: string; delivery_status: string };
  publish_state: null | { key: string; label: string; tone: "warning" | "success" | "danger" | "info"; detail: string };
  can: { edit_reason: string | null; submit_reason: string | null; approve_reason: string | null; publish_reason: string | null };
}

const CAT_ICON: Record<string, React.ReactNode> = { account: <Users className="h-4 w-4" />, goal: <Target className="h-4 w-4" />, budget: <Wallet className="h-4 w-4" />, content: <Megaphone className="h-4 w-4" />, tracking: <Eye className="h-4 w-4" />, approval: <ShieldCheck className="h-4 w-4" /> };
const STATUS_VIEW: Record<string, { label: string; cls: string; icon: React.ReactNode }> = {
  ok: { label: "Đạt", cls: "text-success", icon: <CheckCircle2 className="h-4 w-4" aria-hidden /> },
  error: { label: "Cần sửa", cls: "text-danger", icon: <XCircle className="h-4 w-4" aria-hidden /> },
  warning: { label: "Cần xác nhận", cls: "text-warning", icon: <AlertTriangle className="h-4 w-4" aria-hidden /> },
  pending: { label: "Chờ phê duyệt", cls: "text-warning", icon: <Clock3 className="h-4 w-4" aria-hidden /> }
};

export default function CampaignReviewPage() {
  const [f] = useUrlState({ draft: "drf_review_google" });
  const [poll, setPoll] = React.useState(false);
  const state = useApi<Draft>(`/campaign-drafts/${f.draft}`, { pollMs: poll ? 2000 : undefined });
  React.useEffect(() => {
    const st = state.data?.action_plan?.state;
    setPoll(Boolean(st && ["queued", "executing", "reconciling"].includes(st)));
  }, [state.data]);
  return (
    <>
      <ApiState state={state} skeletonRows={12}>
        {(d) => <Review d={d} reload={state.reload} meta={state.meta} />}
      </ApiState>
    </>
  );
}

function Review({ d, reload, meta }: { d: Draft; reload: () => void; meta: Parameters<typeof MetaBar>[0]["meta"] }) {
  const router = useRouter();
  const toast = useToast();
  const { session, can } = useSession();
  const [report, setReport] = React.useState<Report | null>(null);
  const [open, setOpen] = React.useState<string[]>([]);
  const [ack, setAck] = React.useState(false);
  const [confirmPublish, setConfirmPublish] = React.useState(false);
  const [rejectOpen, setRejectOpen] = React.useState(false);
  const validate = useAction(async (key: string) => (await api.post<Report>(`/campaign-drafts/${d.id}/validate`, {}, key)).data);
  const submit = useAction(async (key: string) => (await api.post<{ status: string }>(`/campaign-drafts/${d.id}/submit`, { confirm_warnings: ack }, key)).data);
  const approve = useAction(async (key: string) => (await api.post(`/campaign-drafts/${d.id}/approve`, { config_hash: d.config_hash }, key)).data);
  const reject = useAction(async (key: string, reason: string) => (await api.post(`/campaign-drafts/${d.id}/approve`, { config_hash: d.config_hash, decision: "reject", reason }, key)).data);
  const publish = useAction(async (key: string) => (await api.post<{ operation_id: string; state: string; note: string }>(`/campaign-drafts/${d.id}/publish-plan`, { config_hash: d.config_hash }, key)).data);
  const runValidate = React.useCallback(async () => {
    const r = await validate.run();
    if (r) setReport(r);
  }, [validate]);
  React.useEffect(() => {
    void runValidate();
    // chạy lại khi cấu hình đổi
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.config_hash, d.status]);
  const b = report?.budget ?? null;
  const provider = d.summary.account?.provider ?? "meta";
  const goFix = (step: string) => router.push(`/campaign-builder?draft=${d.id}&step=${step}`);
  const submitReason = d.can.submit_reason ?? (!report ? "Đang kiểm tra" : report.summary.errors ? `Còn ${report.summary.errors} lỗi chặn cần sửa` : report.summary.warnings && !ack ? "Xác nhận đã đọc các cảnh báo" : null);
  const publishReason = d.can.publish_reason ?? (report && report.summary.errors ? `Còn ${report.summary.errors} lỗi chặn` : null);
  const pubBlocked = Boolean(publishReason);

  return (
    <>
      <PageHeader
        title="Kiểm tra trước khi xuất bản"
        breadcrumb={[{ href: `/campaign-builder?draft=${d.id}`, label: "Tạo chiến dịch" }, { href: `/campaign-builder/review?draft=${d.id}`, label: "Kiểm tra trước khi xuất bản" }]}
        badges={<StatusBadge tone={d.status === "published_pending_review" ? "warning" : d.status === "failed" ? "danger" : d.status === "awaiting_approval" ? "pending" : "info"}>{d.status_label}</StatusBadge>}
        actions={<Button icon={<RefreshCw className="h-4 w-4" />} loading={validate.pending} onClick={() => { reload(); void runValidate(); }}>Kiểm tra lại</Button>}
      />
      <MetaBar meta={meta} onRefresh={reload} />
      <Card className="mt-3" bodyClassName="p-2"><BuilderStepper steps={d.steps} current="review" done={d.steps.map((s) => s.key).filter((k) => k !== "review")} onSelect={(k) => (k === "review" ? undefined : goFix(k))} /></Card>
      <Card className="mt-4">
        <div className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2 xl:grid-cols-5">
          <div className="flex items-center gap-3 xl:col-span-2"><span className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary-soft text-primary"><Megaphone className="h-5 w-5" aria-hidden /></span><div><p className="text-xs text-muted">Chiến dịch</p><p className="font-bold text-navy">{d.name} <StatusBadge tone="neutral" icon={false}>{d.status_label}</StatusBadge></p></div></div>
          <div><p className="text-xs text-muted">Tài khoản</p><p className="font-semibold text-navy">{d.summary.account ? <span className="inline-flex items-center gap-1.5"><PlatformIcon provider={d.summary.account.provider} size={16} />{d.summary.account.name}</span> : "Chưa chọn"}</p></div>
          <div><p className="text-xs text-muted">Ngân sách</p><p className="font-semibold text-navy">{b ? `${money(b.total_minor, b.currency)} / ${b.days} ngày` : "Chưa nhập"}</p></div>
          <div><p className="text-xs text-muted">Lịch chạy · Mục tiêu</p><p className="font-semibold text-navy">{b ? `${date(b.start)} - ${date(b.end)}` : "N/A"}{b?.timezone ? <span className="block text-xs font-normal text-muted">{b.timezone}</span> : null}{d.summary.objective_label ?? ""}</p></div>
        </div>
      </Card>
      {d.publish_state ? (
        <Card className="mt-4" title="Trạng thái xuất bản" icon={<Send className="h-5 w-5" />} subtitle={`Kế hoạch ${d.action_plan?.id} · tạo lúc ${dateTime(d.action_plan?.created_at)}`}>
          <div className="flex flex-wrap items-start gap-4">
            <StatusBadge tone={d.publish_state.tone} className="px-3 py-1 text-sm">{d.publish_state.label}</StatusBadge>
            <p className="min-w-0 flex-1 text-sm">{d.publish_state.detail}</p>
          </div>
          <ul className="mt-3 divide-y divide-border text-sm">
            {d.action_plan?.operations.map((o) => <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2"><span>Tạo chiến dịch {d.entity?.name} <span className="text-xs text-muted">({d.entity?.external_id})</span></span><span className="flex items-center gap-2"><OperationStateBadge state={o.state} />{o.provider_receipt ? <span className="text-xs text-muted">Biên nhận {o.provider_receipt}</span> : null}</span></li>)}
          </ul>
          <p className="mt-2 text-xs text-muted">Biên nhận API không đồng nghĩa quảng cáo đã được duyệt hoặc đang phân phối. <Link className="text-primary hover:underline" href={`/operations?plan=${d.action_plan?.id}`}>Theo dõi lệnh</Link></p>
        </Card>
      ) : null}
      <div className="mt-4 grid grid-cols-1 gap-5 xl:grid-cols-5">
        <Card className="xl:col-span-3" title="Kiểm tra hệ thống" icon={<Info className="h-5 w-5" />} subtitle={report ? `Lỗi chặn ${report.summary.errors} · cảnh báo ${report.summary.warnings} · thông tin ${report.summary.infos} · lúc ${dateTime(report.generated_at)}` : "Đang kiểm tra..."}>
          {!report ? <p className="text-sm text-muted">{validate.error ? validate.error.message : "Đang chạy kiểm tra..."}</p> : (
            <ul className="divide-y divide-border rounded-md border border-border">
              <li className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-3 bg-table-head px-3 py-2 text-sm font-semibold text-navy"><span>Hạng mục</span><span>Trạng thái</span><span className="sr-only">Mở</span></li>
              {report.categories.map((c) => {
                const v = STATUS_VIEW[c.status];
                const isOpen = open.includes(c.key);
                return (
                  <li key={c.key}>
                    <button type="button" aria-expanded={isOpen} onClick={() => setOpen((o) => (isOpen ? o.filter((x) => x !== c.key) : [...o, c.key]))} className="grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 px-3 py-2.5 text-left text-sm hover:bg-subtle">
                      <span className="inline-flex items-center gap-2 text-navy">{CAT_ICON[c.key]}{c.label}</span>
                      <span className={`inline-flex items-center gap-1 font-semibold ${v.cls}`}>{v.icon}{v.label}</span>
                      <ChevronDown className={`h-4 w-4 text-muted transition-transform ${isOpen ? "rotate-180" : ""}`} aria-hidden />
                    </button>
                    {isOpen ? (
                      <ul className="space-y-1.5 bg-subtle/50 px-4 py-2">
                        {c.items.map((i) => (
                          <li key={i.key} className="flex items-start gap-2 text-xs">
                            {i.severity === "error" ? <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger" aria-label="Lỗi" /> : i.severity === "warning" ? <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-label="Cảnh báo" /> : <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" aria-label="Thông tin" />}
                            <span><b className="text-navy">{i.title}</b>{i.detail ? ` · ${i.detail}` : ""}</span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
        <div className="space-y-5 xl:col-span-2">
          <Card title={`Lỗi cần sửa (${report?.summary.errors ?? 0})`} icon={<AlertTriangle className="h-5 w-5 text-warning" />}>
            {report && report.errors.length === 0 ? <p className="flex items-center gap-2 text-sm text-success"><CheckCircle2 className="h-4 w-4" aria-hidden />Không còn lỗi chặn</p> : (
              <ul className="space-y-2">
                {(report?.errors ?? []).map((e) => (
                  <li key={e.key} className="flex items-start gap-3 rounded-md border border-danger/30 bg-danger-soft px-3 py-2.5">
                    <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-danger" aria-hidden />
                    <div className="min-w-0 flex-1"><p className="text-sm font-semibold text-navy">{e.title}</p><p className="text-xs text-muted">{e.detail}</p></div>
                    <Button size="sm" icon={<Pencil className="h-3.5 w-3.5" />} disabledReason={d.can.edit_reason} onClick={() => goFix(e.step)}>Sửa lỗi</Button>
                  </li>
                ))}
              </ul>
            )}
            {report?.warnings.length ? (
              <div className="mt-4">
                <p className="mb-1.5 text-sm font-semibold text-warning">Cảnh báo cần xác nhận ({report.warnings.length})</p>
                <ul className="mb-2 space-y-1 text-xs">{report.warnings.map((w) => <li key={w.key} className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden /><span><b>{w.title}</b> · {w.detail} <button type="button" className="text-primary hover:underline" onClick={() => goFix(w.step)}>Xem bước</button></span></li>)}</ul>
                <Checkbox checked={ack} onChange={setAck} label="Tôi đã đọc và xác nhận các cảnh báo" disabled={Boolean(d.can.submit_reason)} />
              </div>
            ) : null}
          </Card>
          <Card title="Tổng quan phân bổ ngân sách" icon={<Wallet className="h-5 w-5" />}>
            {b ? (
              <div className="flex flex-wrap items-center gap-4">
                <DonutAmount center={money(b.total_minor, b.currency)} sub="Tổng ngân sách" parts={b.envelope ? [{ key: "c", label: "Chiến dịch", value: Number(b.total_minor), color: "#0176D3" }, { key: "a", label: "Khả dụng còn lại", value: Math.max(0, Number(b.envelope.available_minor) - Number(b.total_minor)), color: "#B9D8F6" }] : [{ key: "c", label: "Chiến dịch", value: Number(b.total_minor), color: "#0176D3" }]} />
                <dl className="min-w-0 flex-1 space-y-1.5 text-sm">
                  <div className="flex justify-between gap-2"><dt className="text-muted"><PlatformIcon provider={provider} size={14} /> {d.summary.account?.name}</dt><dd className="font-semibold">{money(b.total_minor, b.currency)}</dd></div>
                  <div className="flex justify-between gap-2"><dt className="text-muted">Mỗi ngày</dt><dd className="font-semibold">{moneyFull(b.daily_minor, b.currency)}</dd></div>
                  <div className="flex justify-between gap-2"><dt className="text-muted">Số ngày</dt><dd className="font-semibold">{b.days}</dd></div>
                  <div className="flex justify-between gap-2"><dt className="text-muted">Envelope</dt><dd className="text-right font-semibold">{b.envelope ? `${b.envelope.name} · khả dụng ${money(b.envelope.available_minor)}` : "Chưa có cho kỳ chạy"}</dd></div>
                </dl>
              </div>
            ) : <EmptyState title="Chưa có ngân sách" />}
          </Card>
        </div>
      </div>
      <Card className="mt-5" title="Xem trước nội dung quảng cáo" icon={<Eye className="h-5 w-5" />} subtitle="Bố cục mô phỏng theo kênh của tài khoản, không giống tuyệt đối mọi vị trí">
        {report?.creatives.length ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {report.creatives.map((c) => (
              <div key={c.id} className="space-y-2">
                <div className="flex items-center justify-between gap-2"><Link href={`/creatives/${c.id}`} className="text-sm font-semibold text-navy hover:text-primary">{c.name}</Link><StatusBadge tone={c.approved_current ? "success" : "danger"}>{c.approved_current ? `Đã duyệt v${c.current_version}` : `v${c.current_version} chưa duyệt`}</StatusBadge></div>
                <AdPreview platform={provider} content={c.content} style={c.thumbnail_style} format={c.format} brand={d.summary.product_name ?? "TAKI"} />
              </div>
            ))}
          </div>
        ) : <p className="text-sm text-muted">Chưa chọn mẫu quảng cáo.</p>}
      </Card>
      {d.approval.history.length ? (
        <Card className="mt-5" title="Lịch sử phê duyệt" icon={<ShieldCheck className="h-5 w-5" />}>
          <ul className="divide-y divide-border text-sm">
            {d.approval.history.map((h) => <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-2"><span>{h.decision === "approve" ? "Duyệt" : h.decision === "reject" ? "Từ chối" : h.decision} · {h.actor_name} · {dateTime(h.created_at)}{h.reason ? ` · ${h.reason}` : ""}</span><StatusBadge tone={h.revoked || !h.matches_current ? "neutral" : h.decision === "approve" ? "success" : "danger"}>{h.revoked ? "Mất hiệu lực (cấu hình đã sửa)" : !h.matches_current ? "Không khớp cấu hình hiện tại" : "Hiệu lực"}</StatusBadge></li>)}
          </ul>
        </Card>
      ) : null}
      <div className="sticky bottom-0 z-10 mt-5 rounded-lg border border-border bg-surface/95 px-4 py-3 shadow-card backdrop-blur">
        <p className="mb-2 flex items-center gap-2 text-sm text-text"><Info className="h-4 w-4 text-primary" aria-hidden />{report?.summary.errors ? "Sửa lỗi và kiểm tra lại trước khi gửi duyệt hoặc xuất bản." : d.approval.approved ? `Đã duyệt bởi ${d.approval.by} lúc ${dateTime(d.approval.at)}; xuất bản tạo lệnh qua gateway, chưa phải đang chạy.` : "Gửi duyệt không xuất bản; người có quyền xuất bản (khác người tạo) duyệt đúng cấu hình rồi mới tạo kế hoạch xuất bản."}</p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted">Người vận hành: {session?.user.name} ({session?.user.email}{session?.user.phone_masked ? ` · ${session.user.phone_masked}` : ""}) · Người tạo bản nháp: {d.created_by_name ?? d.created_by}</p>
          <div className="flex flex-wrap gap-2">
            <Button icon={<Save className="h-4 w-4" />} onClick={() => router.push(`/campaign-builder?draft=${d.id}`)} disabledReason={d.can.edit_reason}>Lưu nháp và sửa</Button>
            {can("campaign_draft.publish") && d.status === "awaiting_approval" && !d.approval.approved ? <Button variant="danger" icon={<X className="h-4 w-4" />} disabledReason={d.can.approve_reason} onClick={() => setRejectOpen(true)}>Từ chối</Button> : null}
            {can("campaign_draft.publish") && d.status === "awaiting_approval" && !d.approval.approved ? (
              <Button icon={<ShieldCheck className="h-4 w-4" />} loading={approve.pending} disabledReason={d.can.approve_reason ?? (report?.summary.errors ? "Còn lỗi chặn" : null)} onClick={async () => {
                const r = await approve.run();
                if (r) { toast.push({ tone: "success", title: "Đã duyệt xuất bản", detail: "Chưa xuất bản: bấm Xuất bản để tạo kế hoạch" }); reload(); }
                else if (approve.error) toast.push({ tone: "danger", title: "Không duyệt được", detail: approve.error.message });
              }}>Duyệt xuất bản</Button>
            ) : null}
            <Button icon={<Send className="h-4 w-4" />} variant={pubBlocked ? "primary" : "secondary"} loading={submit.pending} disabledReason={submitReason} onClick={async () => {
              const r = await submit.run();
              if (r) { toast.push({ tone: "success", title: "Đã gửi duyệt", detail: "Chưa xuất bản" }); reload(); }
              else if (submit.error) toast.push({ tone: "danger", title: "Không gửi duyệt được", detail: submit.error.message });
            }}>Gửi duyệt</Button>
            <Button variant={pubBlocked ? "secondary" : "primary"} icon={<CalendarDays className="h-4 w-4" />} disabledReason={publishReason} onClick={() => setConfirmPublish(true)}>{pubBlocked ? "Xuất bản (bị chặn)" : "Xuất bản"}</Button>
          </div>
        </div>
      </div>
      <ConfirmDialog
        open={confirmPublish}
        onClose={() => setConfirmPublish(false)}
        title="Tạo kế hoạch xuất bản"
        confirmLabel="Tạo kế hoạch xuất bản"
        loading={publish.pending}
        description={<div className="space-y-2 text-sm"><p>Gateway tạo lệnh tạo chiến dịch <b>{d.name}</b> trên {d.summary.account?.name}, kiểm tra lại capability, phê duyệt và ngân sách ngay trước khi gửi.</p><p>Khi nền tảng nhận, chiến dịch ở trạng thái <b>Chờ xét duyệt</b> và chưa phân phối.</p></div>}
        onConfirm={async () => {
          const r = await publish.run();
          setConfirmPublish(false);
          if (r) { toast.push({ tone: "info", title: "Đã xếp hàng lệnh tạo chiến dịch", detail: r.note }); reload(); }
          else if (publish.error) toast.push({ tone: "danger", title: "Không tạo được kế hoạch", detail: publish.error.message });
        }}
      />
      <ConfirmDialog
        open={rejectOpen}
        onClose={() => setRejectOpen(false)}
        title="Từ chối xuất bản"
        confirmLabel="Từ chối"
        tone="danger"
        requireReason
        loading={reject.pending}
        onConfirm={async (reason) => {
          const r = await reject.run(reason);
          setRejectOpen(false);
          if (r) { toast.push({ tone: "info", title: "Đã từ chối, bản nháp trở lại trạng thái nháp" }); reload(); }
          else if (reject.error) toast.push({ tone: "danger", title: "Không từ chối được", detail: reject.error.message });
        }}
      />
    </>
  );
}
