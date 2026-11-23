"use client";
/**
 * S30 Phiếu lương và khiếu nại. Nhân viên chỉ xem phiếu của mình; "đã xem" không phải đồng ý và không phải đã chi
 * (phiếu và thanh toán là hai trạng thái riêng). Thông báo chỉ báo có phiếu. Khiếu nại theo dòng tính, lịch sử đầy đủ.
 */
import * as React from "react";
import { CreditCard, Eye, FileText, Headphones, Lock, Plus, Send, ShieldCheck, Smartphone, UserRound, Users, X } from "lucide-react";
import { AuditTimeline, Button, Card, ConfirmDialog, DataTable, Field, Input, Modal, Notice, Select, StateBadge, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "./page";
import { Money } from "./common";
import { G5Tile, HashText, PaymentStateBadge, periodText, when } from "./g5-shared";
import { api, useAction, useApi, useUrlState, qs } from "@/lib/api";
import { percent } from "@/lib/format";
import { useSession } from "@/lib/session";

interface ListItem { id: string; run_id: string; run_title: string; period: string; employment_id: string; employee_code: string; full_name: string; version: number; status: string; published_at: string | null; first_viewed_at: string | null; superseded_by: string | null; adjustment_id: string | null; net: string | null; payment_state: string; payment_label: string; tickets_open: number; tickets_total: number }
interface ListData {
  mode: "all" | "self";
  runs: { id: string; title: string; period: string; run_type: string; status: string }[];
  run: { id: string; title: string; period: string; status: string; run_hash: string | null } | null;
  publishable?: { run_id: string; title: string; run_hash: string | null; calculations: number; published: number; remaining: number }[];
  items: ListItem[];
  summary: { published: number; viewed: number; viewed_ratio: number | null; settled: number; settled_ratio: number | null; payment_unresolved: number } | null;
  can?: { publish: boolean; handle_tickets: boolean; open_ticket: boolean };
}
interface Msg { id: string; author: string | null; author_kind: string; body: string; status_after: string | null; injection_flagged: boolean; created_at: string }
interface Ticket { id: string; line_code: string | null; subject: string; body: string; status: string; assigned_to: string | null; resolution: string | null; adjustment_id: string | null; created_at: string; updated_at: string; due_at?: string | null; version: number; injection_flagged: boolean; messages: Msg[]; employee_code?: string; full_name?: string; period?: string | null; own?: boolean; candidate_adjustments?: { id: string; reason: string; status: string; delta_net: string | null }[] }
interface Detail {
  id: string; version: number; status: string; period: string; period_label: string; run_id: string; run_title: string; calc_hash: string; employee: { employment_id: string; employee_code: string; full_name: string; unit_name: string | null };
  published_at: string | null; first_viewed_at: string | null; superseded_by: string | null; revision_reason: string | null; demo_unverified: boolean; own: boolean;
  lines: { seq: number; code: string; label: string; category: string; amount: string | null; formula: string }[];
  adjustment: null | { id: string; reason: string; status: string; delta_net: string | null; lines: { code: string; label: string; amount: string | null }[] };
  totals: { gross: string | null; insurance_employee: string | null; pit: string | null; deductions: string | null; reimbursements: string | null; net: string | null; adjustment: string | null; net_after_adjustment: string | null };
  payment: { state: string; label: string; settled_at: string | null; attempts: number };
  versions: { id: string; version: number; status: string; published_at: string | null; first_viewed_at: string | null; adjustment_id: string | null; revision_reason: string | null }[];
  tickets: Ticket[];
  can: { mark_viewed: boolean; open_ticket: boolean; revise: boolean };
}

const CAT_ORDER = ["earning", "reimbursement", "insurance_employee", "tax", "deduction"];

export function PayslipsView() {
  const { session, can } = useSession();
  const toast = useToast();
  const [url, setUrl] = useUrlState({ run: "", unit: "" });
  const [hideNote, setHideNote] = React.useState(false);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [publishOpen, setPublishOpen] = React.useState(false);
  const [ticketOpen, setTicketOpen] = React.useState(false);
  const list = useApi<ListData>(`/payslips${qs({ run_id: url.run || null, unit_id: url.unit || null })}`);
  const ref = useApi<{ units: { id: string; name: string }[] }>(can("payroll.read") ? "/reference" : null);
  const tickets = useApi<Ticket[]>(can("ticket.handle") ? "/payroll-tickets" : null);
  const items = list.data?.items ?? [];
  const selfId = session?.current?.self?.employment_id ?? null;
  const current = selectedId && items.some((i) => i.id === selectedId) ? selectedId : list.data?.mode === "self" ? items.find((i) => i.status !== "superseded")?.id ?? null : items[0]?.id ?? null;
  const detail = useApi<Detail>(current ? `/payslips/${encodeURIComponent(current)}` : null);
  const ownItem = items.find((i) => i.employment_id === selfId && i.status !== "superseded") ?? null;

  // Nhân viên mở bản cá nhân: ghi nhận "đã xem" (không phải đồng ý, không đổi trạng thái thanh toán)
  const view = useAction(async (key: string, id: string) => api.post(`/payslips/${id}/view`, {}, key), { silent: true });
  const viewedRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    const d = detail.data;
    if (d && d.can.mark_viewed && viewedRef.current !== d.id) {
      viewedRef.current = d.id;
      view.run(d.id).then(() => {
        detail.reload();
        list.reload();
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.data?.id, detail.data?.can.mark_viewed]);

  const publish = useAction(async (key: string, body: { run_id: string; expected_run_hash: string }) => api.post<{ published: number; skipped: number; notice: string }>("/payslip-publications", body, key));
  const reloadAll = () => {
    list.reload();
    detail.reload();
    tickets.reload();
  };
  const d = list.data;
  const publishable = d?.publishable?.filter((p) => p.remaining > 0) ?? [];

  return (
    <div className="space-y-5">
      <PageHeader title="Phiếu lương và khiếu nại" subtitle="Phát phiếu riêng tư, xác nhận đã xem và giải quyết thắc mắc có lịch sử." />
      {!hideNote ? (
        <div className="relative">
          <Notice tone="info" title="Lưu ý nghiệp vụ">Đã xem phiếu không là chấp thuận mọi khoản; phiếu và thanh toán là hai trạng thái riêng.</Notice>
          <button type="button" aria-label="Ẩn lưu ý" className="absolute right-3 top-3 rounded p-1 text-muted hover:text-navy" onClick={() => setHideNote(true)}><X className="h-4 w-4" /></button>
        </div>
      ) : null}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          {d?.mode === "all" ? (
            <>
              <Field label="Kỳ lương" htmlFor="ps-run">
                <Select id="ps-run" value={d.run?.id ?? ""} onChange={(e) => { setUrl({ run: e.target.value }); setSelectedId(null); }} className="min-w-[220px]">
                  {d.runs.filter((r) => r.status === "locked").map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
                </Select>
              </Field>
              <Field label="Đơn vị" htmlFor="ps-unit">
                <Select id="ps-unit" value={url.unit} onChange={(e) => { setUrl({ unit: e.target.value || null }); setSelectedId(null); }} className="min-w-[200px]">
                  <option value="">Tất cả đơn vị</option>
                  {(ref.data?.units ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </Select>
              </Field>
            </>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" icon={<Send className="h-4 w-4" />} disabledReason={!can("payslip.publish") ? "Bạn không có quyền phát phiếu lương" : !publishable.length ? "Không có bảng lương đã khoá còn phiếu chưa phát" : null} onClick={() => setPublishOpen(true)}>Phát phiếu</Button>
          <Button variant="secondary" icon={<UserRound className="h-4 w-4" />} disabledReason={!selfId ? "Tài khoản không gắn hồ sơ nhân viên" : !ownItem ? "Bạn không có phiếu trong kỳ đang xem" : null} onClick={() => ownItem && setSelectedId(ownItem.id)}>Xem bản cá nhân</Button>
          <Button variant="secondary" icon={<Plus className="h-4 w-4" />} disabledReason={!detail.data ? "Chọn phiếu lương" : !detail.data.own ? "Chỉ nhân viên mở khiếu nại trên phiếu của chính mình" : !detail.data.can.open_ticket ? "Chỉ mở khiếu nại trên phiên bản phiếu hiện hành" : null} onClick={() => setTicketOpen(true)}>Mở khiếu nại</Button>
        </div>
      </div>
      <ApiState state={list}>
        {(ld) => (
          <div className="space-y-5">
            <MetaBar meta={list.meta} onRefresh={list.reload} label="Phiếu phát gần nhất" />
            {ld.summary ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <G5Tile label="Đã phát phiếu" icon={<Users className="h-5 w-5" />} value={ld.summary.published} badge={<StatusBadge tone="success">Phiên bản hiện hành</StatusBadge>} />
                <G5Tile label="Đã xem phiếu" icon={<Eye className="h-5 w-5" />} value={ld.summary.viewed} hint={ld.summary.viewed_ratio === null ? "N/A" : percent(ld.summary.viewed_ratio)} />
                <G5Tile label="Đã thanh toán" icon={<CreditCard className="h-5 w-5" />} value={ld.summary.settled} hint={ld.summary.settled_ratio === null ? "N/A" : `${percent(ld.summary.settled_ratio)} · theo xác nhận ngân hàng`} />
                <G5Tile label="Thanh toán chưa đối soát" tone={ld.summary.payment_unresolved ? "warning" : "neutral"} value={ld.summary.payment_unresolved} badge={ld.summary.payment_unresolved ? <StatusBadge tone="warning">Cần xử lý</StatusBadge> : null} />
              </div>
            ) : null}
            {ld.mode === "all" ? (
              <Card title={`Danh sách phiếu ${ld.run ? `· ${ld.run.title}` : ""}`} subtitle="Bấm một dòng để mở phiếu. Mở phiếu của người khác không đánh dấu đã xem.">
                <DataTable
                  caption="Danh sách phiếu lương"
                  rows={ld.items}
                  rowKey={(r) => r.id}
                  dense
                  onRowClick={(r) => setSelectedId(r.id)}
                  footer={{ total: ld.items.length, source: "Phiếu lương theo phiên bản", asOf: when(list.meta?.as_of) }}
                  mobileCard={(r) => <div className="text-sm"><b className="text-navy">{r.employee_code}</b> {r.full_name}<div className="mt-1 flex flex-wrap gap-2"><StateBadge state={r.status} /><PaymentStateBadge state={r.payment_state} /></div></div>}
                  columns={[
                    { key: "code", header: "Mã NV", sticky: true, cell: (r) => r.employee_code },
                    { key: "name", header: "Họ và tên", cell: (r) => r.full_name },
                    { key: "ver", header: "Phiên bản", cell: (r) => `v${r.version}` },
                    { key: "net", header: "Thực nhận", align: "right", cell: (r) => <Money value={r.net} redacted={r.net === null} /> },
                    { key: "st", header: "Phiếu", cell: (r) => <StateBadge state={r.status} /> },
                    { key: "pay", header: "Thanh toán", cell: (r) => <PaymentStateBadge state={r.payment_state} label={r.payment_label} /> },
                    { key: "tk", header: "Khiếu nại", align: "center", cell: (r) => (r.tickets_open ? <StatusBadge tone="warning">{r.tickets_open} đang mở</StatusBadge> : r.tickets_total ? <span className="text-xs text-muted">{r.tickets_total}</span> : "") }
                  ]}
                />
              </Card>
            ) : null}
          </div>
        )}
      </ApiState>

      {current ? (
        <ApiState state={detail}>
          {(p) => (
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
              <Card className="xl:col-span-3" title="Phiếu lương" icon={<Lock className="h-5 w-5" />} actions={<div className="flex flex-wrap items-center gap-2">{p.own ? <StatusBadge tone="info" icon={<Lock className="h-3 w-3" />}>Chỉ bản thân xem</StatusBadge> : <StatusBadge tone="neutral" icon={<ShieldCheck className="h-3 w-3" />}>C&B xem theo quyền</StatusBadge>}<span className="hidden items-center gap-1 text-xs text-muted sm:inline-flex"><Smartphone className="h-3.5 w-3.5" aria-hidden />Xem được trên di động</span></div>}>
                <PayslipDocument p={p} />
              </Card>
              <div className="space-y-5 xl:col-span-2">
                <Card title="Trạng thái phiếu và thanh toán">
                  <ul className="divide-y divide-border text-sm">
                    <li className="flex flex-wrap items-center justify-between gap-2 py-2.5"><span className="flex items-center gap-2"><Eye className="h-4 w-4 text-primary" aria-hidden />Phiếu lương</span><StateBadge state={p.status} /><span className="text-xs text-muted">{p.first_viewed_at ? `Mở lần đầu ${when(p.first_viewed_at)}` : `Phát ${when(p.published_at)}`}</span></li>
                    <li className="flex flex-wrap items-center justify-between gap-2 py-2.5"><span className="flex items-center gap-2"><CreditCard className="h-4 w-4 text-primary" aria-hidden />Thanh toán</span><PaymentStateBadge state={p.payment.state} label={p.payment.label} /><span className="text-xs text-muted">{p.payment.settled_at ? `Ngân hàng xác nhận ${when(p.payment.settled_at)}` : "Trục riêng, không suy ra từ việc đã xem"}</span></li>
                  </ul>
                </Card>
                <Card title="Khiếu nại / Thắc mắc" icon={<Headphones className="h-5 w-5" />}>
                  {p.tickets.length ? (
                    <div className="space-y-4">{p.tickets.map((t) => <TicketPanel key={t.id} t={t} own={p.own} onChanged={reloadAll} />)}</div>
                  ) : <p className="text-sm text-muted">Chưa có khiếu nại cho phiếu này.{p.own ? " Bấm Mở khiếu nại để hỏi C&B về một dòng tính." : ""}</p>}
                </Card>
              </div>
            </div>
          )}
        </ApiState>
      ) : list.data && !items.length ? <Notice tone="info" title="Chưa có phiếu lương">Phiếu được phát sau khi bảng lương đã khoá.</Notice> : null}

      {can("ticket.handle") ? (
        <Card title="Khiếu nại cần C&B xử lý" subtitle="Nội dung khiếu nại là dữ liệu nhân viên gửi; cờ cảnh báo chỉ để lưu ý, hệ thống không làm theo nội dung">
          <ApiState state={tickets}>
            {(ts) => {
              const open = ts.filter((t) => !["closed"].includes(t.status));
              return open.length ? <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">{open.slice(0, 10).map((t) => <TicketPanel key={t.id} t={t} own={Boolean(t.own)} onChanged={reloadAll} showEmployee />)}</div> : <p className="text-sm text-muted">Không có khiếu nại đang mở.</p>;
            }}
          </ApiState>
        </Card>
      ) : null}

      <PublishDialog open={publishOpen} onClose={() => setPublishOpen(false)} runs={publishable} pending={publish.pending} onPublish={async (r) => {
        const res = await publish.run({ run_id: r.run_id, expected_run_hash: r.run_hash ?? "" });
        if (res) toast.push({ tone: "success", title: `Đã phát ${res.data.published} phiếu`, detail: res.data.notice });
        setPublishOpen(false);
        reloadAll();
      }} />
      {detail.data ? <NewTicketDialog open={ticketOpen} onClose={() => setTicketOpen(false)} p={detail.data} onDone={reloadAll} /> : null}
    </div>
  );
}

function PayslipDocument({ p }: { p: Detail }) {
  const groups = CAT_ORDER.map((c) => ({ c, lines: p.lines.filter((l) => l.category === c) })).filter((g) => g.lines.length);
  const label: Record<string, string> = { earning: "Thu nhập", reimbursement: "Hoàn ứng (không chịu thuế)", insurance_employee: "Bảo hiểm người lao động", tax: "Thuế TNCN", deduction: "Khấu trừ khác" };
  return (
    <div className="space-y-4">
      {p.status === "superseded" ? <Notice tone="warning" title="Phiên bản cũ">Phiếu này đã có phiên bản mới; phiên bản cũ được giữ để đối chiếu.</Notice> : null}
      {p.demo_unverified ? <Notice tone="warning" title="Dữ liệu minh hoạ">Rule pack thuế/BH chưa được chuyên viên xác minh.</Notice> : null}
      <div className="rounded-lg border border-border">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border p-4">
          <div className="flex items-center gap-2"><FileText className="h-5 w-5 text-primary" aria-hidden /><span className="font-bold text-navy">TAKI PEOPLE OS</span></div>
          <div className="text-right"><p className="text-lg font-extrabold text-navy">PHIẾU LƯƠNG</p><p className="text-sm text-muted">{p.period_label} · phiên bản v{p.version}</p></div>
        </div>
        <dl className="grid grid-cols-2 gap-3 border-b border-border p-4 text-sm sm:grid-cols-4">
          <div><dt className="text-xs text-muted">Mã nhân sự</dt><dd className="font-semibold text-navy">{p.employee.employee_code}</dd></div>
          <div><dt className="text-xs text-muted">Họ và tên</dt><dd className="font-semibold text-navy">{p.employee.full_name}</dd></div>
          <div><dt className="text-xs text-muted">Đơn vị</dt><dd className="font-semibold text-navy">{p.employee.unit_name ?? "N/A"}</dd></div>
          <div><dt className="text-xs text-muted">Kỳ lương</dt><dd className="font-semibold text-navy">{p.run_title}</dd></div>
        </dl>
        <table className="w-full text-sm">
          <caption className="sr-only">Các khoản trên phiếu lương</caption>
          <thead className="bg-table-head"><tr><th scope="col" className="px-4 py-2 text-left font-semibold text-navy">Khoản mục</th><th scope="col" className="px-4 py-2 text-right font-semibold text-navy">Số tiền (VND)</th></tr></thead>
          <tbody>
            {groups.map((g) => (
              <React.Fragment key={g.c}>
                <tr className="bg-subtle"><td colSpan={2} className="px-4 py-1.5 text-xs font-semibold text-muted">{label[g.c] ?? g.c}</td></tr>
                {g.lines.map((l) => <tr key={l.seq} className="border-t border-border"><td className="px-4 py-2" title={l.formula}>{l.label} <span className="text-xs text-muted">({l.code})</span></td><td className="px-4 py-2 text-right"><Money value={l.amount} redacted={l.amount === null} /></td></tr>)}
              </React.Fragment>
            ))}
            <tr className="border-t border-border bg-primary-soft/50"><td className="px-4 py-2 font-bold text-navy">Tổng thu nhập</td><td className="px-4 py-2 text-right font-bold"><Money value={p.totals.gross} redacted={p.totals.gross === null} /></td></tr>
            {p.adjustment ? (
              <>
                <tr className="bg-subtle"><td colSpan={2} className="px-4 py-1.5 text-xs font-semibold text-muted">Điều chỉnh {p.adjustment.id} · {p.adjustment.reason}</td></tr>
                {p.adjustment.lines.map((l, i) => <tr key={i} className="border-t border-border"><td className="px-4 py-2">{l.label} <span className="text-xs text-muted">({l.code})</span></td><td className="px-4 py-2 text-right"><Money value={l.amount} redacted={l.amount === null} /></td></tr>)}
              </>
            ) : null}
            <tr className="border-t-2 border-primary bg-primary-soft"><td className="px-4 py-3 text-base font-extrabold text-navy">Thực nhận</td><td className="px-4 py-3 text-right text-base font-extrabold text-navy"><Money value={p.adjustment ? p.totals.net_after_adjustment : p.totals.net} redacted={p.totals.net === null} /></td></tr>
          </tbody>
        </table>
        <p className="border-t border-border px-4 py-2 text-[11px] text-muted">Mã tính <HashText value={p.calc_hash} /> · phát {when(p.published_at)}{p.revision_reason ? ` · lý do phiên bản mới: ${p.revision_reason}` : ""}</p>
      </div>
      {p.versions.length > 1 ? (
        <div>
          <p className="mb-1 text-sm font-semibold text-navy">Lịch sử phiên bản</p>
          <AuditTimeline items={p.versions.map((v) => ({ at: when(v.published_at), title: `v${v.version} · ${v.status === "superseded" ? "Bị thay thế" : v.status === "viewed" ? "Đã xem" : "Đã phát"}`, detail: v.revision_reason ?? (v.adjustment_id ? `Theo điều chỉnh ${v.adjustment_id}` : undefined) }))} />
        </div>
      ) : null}
    </div>
  );
}

const TICKET_LABEL: Record<string, string> = { open: "Chờ C&B tiếp nhận", in_progress: "C&B đang xử lý", waiting_employee: "Chờ nhân viên bổ sung", resolved: "Đã có kết quả", reopened: "Mở lại", closed: "Đã đóng" };

function TicketPanel({ t, own, onChanged, showEmployee }: { t: Ticket; own: boolean; onChanged: () => void; showEmployee?: boolean }) {
  const { can } = useSession();
  const toast = useToast();
  const handler = can("ticket.handle");
  const [reply, setReply] = React.useState("");
  const [resolveOpen, setResolveOpen] = React.useState(false);
  const [adj, setAdj] = React.useState("");
  const transition = useAction(async (key: string, body: Record<string, unknown>) => api.post(`/payroll-tickets/${t.id}/transition`, body, key));
  const message = useAction(async (key: string, body: Record<string, unknown>) => api.post(`/payroll-tickets/${t.id}/messages`, body, key));
  const link = useAction(async (key: string, body: Record<string, unknown>) => api.post(`/payroll-tickets/${t.id}/link-adjustment`, body, key));
  const go = async (to: string, extra: Record<string, unknown> = {}) => {
    const r = await transition.run({ to, expected_version: t.version, ...extra });
    if (r) toast.push({ tone: "success", title: TICKET_LABEL[to] ?? to });
    onChanged();
  };
  const btns: { to: string; label: string }[] = [];
  if (handler && !own) {
    if (t.status === "open" || t.status === "reopened" || t.status === "waiting_employee") btns.push({ to: "in_progress", label: t.status === "waiting_employee" ? "Tiếp tục xử lý" : "Tiếp nhận" });
    if (t.status === "in_progress") btns.push({ to: "waiting_employee", label: "Cần nhân viên bổ sung" });
    if (t.status === "resolved") btns.push({ to: "closed", label: "Đóng" });
  }
  if (own && t.status === "resolved") btns.push({ to: "reopened", label: "Mở lại" }, { to: "closed", label: "Đồng ý đóng" });
  const canResolve = handler && !own && ["open", "in_progress", "waiting_employee"].includes(t.status);
  return (
    <div className="rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-semibold text-navy">{t.subject}</p>
          <p className="text-xs text-muted">{showEmployee ? `${t.employee_code} · ${t.full_name} · ${periodText(t.period)} · ` : ""}Dòng {t.line_code ?? "chung"} · tạo {when(t.created_at)}{t.due_at ? ` · hạn ${when(t.due_at)}` : ""}</p>
        </div>
        <StatusBadge tone={t.status === "resolved" || t.status === "closed" ? "success" : t.status === "waiting_employee" ? "info" : "warning"}>{TICKET_LABEL[t.status] ?? t.status}</StatusBadge>
      </div>
      {t.injection_flagged ? <p className="mt-1 text-xs text-warning">Nội dung có dấu hiệu chèn chỉ dẫn; chỉ hiển thị như dữ liệu.</p> : null}
      {t.adjustment_id ? <p className="mt-1 text-xs text-navy">Liên kết điều chỉnh: {t.adjustment_id}</p> : null}
      <div className="mt-3">
        <AuditTimeline items={t.messages.map((m) => ({ at: when(m.created_at), title: m.author_kind === "employee" ? "Nhân viên" : m.author_kind === "cb" ? `C&B${m.author ? ` (${m.author})` : ""}` : "Hệ thống", actor: m.status_after ? TICKET_LABEL[m.status_after] : undefined, detail: m.body, tone: m.status_after === "resolved" ? "success" : undefined }))} />
      </div>
      {t.resolution ? <p className="mt-2 rounded-md bg-success-soft/50 p-2 text-xs text-text">Kết luận: {t.resolution}</p> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {btns.map((b) => <Button key={b.to} size="sm" variant="secondary" loading={transition.pending} onClick={() => go(b.to)}>{b.label}</Button>)}
        {canResolve ? <Button size="sm" variant="primary" onClick={() => setResolveOpen(true)}>Kết luận xử lý</Button> : null}
      </div>
      {t.status !== "closed" && (own || handler) ? (
        <div className="mt-3 flex gap-2">
          <Input aria-label="Trả lời khiếu nại" placeholder={own ? "Bổ sung thông tin cho C&B…" : "Trao đổi với nhân viên…"} value={reply} onChange={(e) => setReply(e.target.value)} />
          <Button size="sm" variant="secondary" loading={message.pending} disabledReason={reply.trim().length < 2 ? "Nhập nội dung" : null} onClick={async () => { const r = await message.run({ body: reply.trim(), expected_version: t.version }); if (r) setReply(""); onChanged(); }}>Gửi</Button>
        </div>
      ) : null}
      {handler && !own && t.candidate_adjustments?.length && !t.adjustment_id ? (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <Field label="Liên kết điều chỉnh (delta, tham chiếu kỳ gốc)" htmlFor={`adj-${t.id}`}>
            <Select id={`adj-${t.id}`} value={adj} onChange={(e) => setAdj(e.target.value)}>
              <option value="">Chọn điều chỉnh</option>
              {t.candidate_adjustments.map((a) => <option key={a.id} value={a.id}>{a.id} · {a.status} · {a.reason}</option>)}
            </Select>
          </Field>
          <Button size="sm" variant="secondary" loading={link.pending} disabledReason={adj ? null : "Chọn điều chỉnh"} onClick={async () => { const r = await link.run({ adjustment_id: adj, expected_version: t.version }); if (r) toast.push({ tone: "success", title: "Đã liên kết điều chỉnh" }); onChanged(); }}>Liên kết</Button>
        </div>
      ) : null}
      <ConfirmDialog open={resolveOpen} onClose={() => setResolveOpen(false)} requireReason title="Kết luận xử lý khiếu nại" confirmLabel="Ghi kết luận" loading={transition.pending} description="Nêu kết quả đối chiếu (bảng công, quy chế, nguồn). Nếu có sai, liên kết điều chỉnh để theo dõi tới khi chi trả/phiếu điều chỉnh hoàn tất." onConfirm={async (reason) => { setResolveOpen(false); await go("resolved", { resolution: reason }); }} />
    </div>
  );
}

function PublishDialog({ open, onClose, runs, pending, onPublish }: { open: boolean; onClose: () => void; runs: NonNullable<ListData["publishable"]>; pending: boolean; onPublish: (r: NonNullable<ListData["publishable"]>[number]) => void }) {
  const [runId, setRunId] = React.useState("");
  React.useEffect(() => {
    if (open) setRunId(runs[0]?.run_id ?? "");
  }, [open, runs]);
  const r = runs.find((x) => x.run_id === runId);
  return (
    <Modal open={open} onClose={onClose} title="Phát phiếu lương" size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={pending} disabledReason={r ? null : "Chọn bảng lương đã khoá"} onClick={() => r && onPublish(r)}>Phát {r?.remaining ?? 0} phiếu</Button></>}>
      <div className="space-y-3">
        <Field label="Bảng lương đã khoá" htmlFor="pub-run" required>
          <Select id="pub-run" value={runId} onChange={(e) => setRunId(e.target.value)}>
            {runs.map((x) => <option key={x.run_id} value={x.run_id}>{x.title} · còn {x.remaining} phiếu</option>)}
          </Select>
        </Field>
        {r ? <p className="text-xs text-muted">Phát theo đúng phiên bản <HashText value={r.run_hash} />. Thông báo chỉ báo có phiếu, không chứa số tiền. Người đã có phiếu hiện hành được bỏ qua.</p> : null}
      </div>
    </Modal>
  );
}

function NewTicketDialog({ open, onClose, p, onDone }: { open: boolean; onClose: () => void; p: Detail; onDone: () => void }) {
  const toast = useToast();
  const [line, setLine] = React.useState("");
  const [subject, setSubject] = React.useState("");
  const [body, setBody] = React.useState("");
  React.useEffect(() => {
    if (open) {
      setLine(p.lines[0]?.code ?? "OTHER");
      setSubject("");
      setBody("");
    }
  }, [open, p.id, p.lines]);
  const act = useAction(async (key: string) => api.post<{ id: string }>("/payroll-tickets", { payslip_id: p.id, line_code: line, subject: subject.trim(), body: body.trim() }, key));
  const err = subject.trim().length < 5 ? "Tiêu đề tối thiểu 5 ký tự" : body.trim().length < 5 ? "Nội dung tối thiểu 5 ký tự" : null;
  const codes = [...new Map(p.lines.map((l) => [l.code, l.label])).entries()];
  return (
    <Modal open={open} onClose={onClose} title={`Mở khiếu nại phiếu ${p.period_label}`} size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={err} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã gửi khiếu nại cho C&B", detail: "Gửi khiếu nại không làm thay đổi trạng thái phiếu hay thanh toán" }); onClose(); onDone(); } }}>Gửi khiếu nại</Button></>}>
      <div className="space-y-3">
        <Field label="Dòng tính liên quan" htmlFor="tk-line" required>
          <Select id="tk-line" value={line} onChange={(e) => setLine(e.target.value)}>
            {codes.map(([code, label]) => <option key={code} value={code}>{label} ({code})</option>)}
            <option value="OTHER">Khác / chung</option>
          </Select>
        </Field>
        <Field label="Tiêu đề" htmlFor="tk-subject" required><Input id="tk-subject" value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
        <Field label="Nội dung" htmlFor="tk-body" required><Textarea id="tk-body" rows={4} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}
