"use client";
/**
 * M25 Mục tiêu và KPI cá nhân: tổng quan (thẻ người, kỳ, kết quả tổng), bảng chi tiết KPI (trọng số, tiến độ, kết quả, bằng chứng),
 * tab Mục tiêu (khoá đầu kỳ, phiên bản thay đổi), tab KPI (cách tính, nguồn, xác minh), tab Báo cáo tiến độ (lịch sử cập nhật).
 * CTA "Cập nhật kết quả"; "Cách tính"; "Phản hồi sai lệch". Quản lý trực tiếp xem người mình quản lý (member_id).
 */
import * as React from "react";
import { Calendar, CalendarRange, CheckCircle2, ExternalLink, History, Lock, Pencil, RefreshCw, Target, TrendingUp } from "lucide-react";
import { AuditTimeline, Button, Card, ConfirmDialog, EmptyState, Field, Input, Modal, Notice, Select, StatusBadge, Tabs, Textarea, cn, useToast } from "@taki/design-system";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { ApiState, MetaBar, PageHeader } from "./page";
import { Avatar, PersonLabel } from "./common";
import {
  CalcDialog, EvidenceFiles, EvidenceInline, FeedbackDialog, FeedbackList, KpiProgress, KpiUpdateDialog, PeriodSelect, ScoreCell, VERIFY_LABEL, VERIFY_TONE, VerifyButtons,
  dateRange, dateTime, deltaPoints, num, parseVnNumber, pct, type GoalDto, type GoalsView, type KpiDto
} from "./g6-shared";

type Tab = "overview" | "goals" | "kpis" | "reports";

export function GoalsScreen() {
  const [url, setUrl] = useUrlState({ period: "", member_id: "", update: "", tab: "overview" });
  const path = `/performance/goals${qs({ period: url.period || null, member_id: url.member_id || null })}`;
  const state = useApi<GoalsView>(path);
  useRealtime(["performance.updated", "notification.created", "resync"], () => state.reload());
  const [updateOpen, setUpdateOpen] = React.useState(false);
  const [updateKpi, setUpdateKpi] = React.useState<string | null>(null);
  const [calcOpen, setCalcOpen] = React.useState(false);
  const [fbOpen, setFbOpen] = React.useState(false);
  const opened = React.useRef(false);

  // Mở hộp thoại cập nhật khi đến từ thẻ báo cáo trong chat (?update=<kpi>)
  React.useEffect(() => {
    if (opened.current || !state.data || !url.update) return;
    const k = state.data.goals.flatMap((g) => g.kpis).find((x) => x.id === url.update);
    if (k && state.data.viewer_role === "self") {
      opened.current = true;
      setUpdateKpi(k.id);
      setUpdateOpen(true);
    }
  }, [state.data, url.update]);

  const d = state.data;
  const tab = (["overview", "goals", "kpis", "reports"].includes(url.tab) ? url.tab : "overview") as Tab;
  const kpis = d?.goals.flatMap((g) => g.kpis) ?? [];
  const canUpdate = Boolean(d?.goals.some((g) => g.can.update));

  return (
    <div className="mx-auto max-w-[1400px]">
      <PageHeader
        title="Mục tiêu và KPI cá nhân"
        breadcrumb={d?.viewer_role === "manager" ? [{ href: "/performance/team", label: "Hiệu suất đội nhóm" }, { href: "#", label: d.member.display_name }] : undefined}
        actions={
          d ? (
            <>
              {d.team.length ? (
                <label className="text-sm" htmlFor="g6-member">
                  <span className="sr-only">Xem mục tiêu của</span>
                  <Select id="g6-member" value={url.member_id} onChange={(e) => setUrl({ member_id: e.target.value || null, update: null })} className="h-10 min-w-[180px]">
                    <option value="">Của tôi</option>
                    {d.team.map((m) => <option key={m.id} value={m.id}>{m.display_name}</option>)}
                  </Select>
                </label>
              ) : null}
              <Button icon={<RefreshCw className="h-4 w-4" />} onClick={state.reload} aria-label="Tải lại">Tải lại</Button>
            </>
          ) : null
        }
      />
      <ApiState state={state}>
        {(v) => (
          <div className="space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <Tabs<Tab> value={tab} onChange={(t) => setUrl({ tab: t === "overview" ? null : t })} tabs={[{ key: "overview", label: "Tổng quan" }, { key: "goals", label: "Mục tiêu" }, { key: "kpis", label: "KPI" }, { key: "reports", label: "Báo cáo tiến độ", badge: v.updates.some((u) => u.status === "submitted") ? <StatusBadge tone="warning" icon={false}>{v.updates.filter((u) => u.status === "submitted").length}</StatusBadge> : undefined }]} className="min-w-0 flex-1" />
              <div className="flex items-center gap-2 text-sm text-muted"><Calendar className="h-4 w-4" aria-hidden /><PeriodSelect value={v.period.code} periods={v.periods} onChange={(c) => setUrl({ period: c, update: null })} /></div>
            </div>
            {v.viewer_role === "manager" ? <Notice tone="info" title={`Bạn đang xem mục tiêu của ${v.member.display_name} với tư cách quản lý trực tiếp`}>Bạn xác minh hoặc phản hồi sai lệch kết quả; nhân viên tự cập nhật số liệu và bằng chứng.</Notice> : null}
            {!v.goals.length ? (
              <Card><EmptyState icon={<Target className="h-6 w-6" />} title="Chưa có mục tiêu trong kỳ" description="Mục tiêu và KPI được thống nhất giữa nhân viên và quản lý trước khi khoá đầu kỳ. Liên hệ quản lý trực tiếp để thiết lập." /></Card>
            ) : tab === "overview" ? (
              <Overview v={v} onUpdate={(id) => { setUpdateKpi(id); setUpdateOpen(true); }} onCalc={() => setCalcOpen(true)} onFeedback={() => setFbOpen(true)} canUpdate={canUpdate} />
            ) : tab === "goals" ? (
              <GoalsTab v={v} reload={state.reload} />
            ) : tab === "kpis" ? (
              <KpisTab v={v} reload={state.reload} onUpdate={(id) => { setUpdateKpi(id); setUpdateOpen(true); }} />
            ) : (
              <ReportsTab v={v} reload={state.reload} />
            )}
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            <KpiUpdateDialog open={updateOpen} onClose={() => { setUpdateOpen(false); if (url.update) setUrl({ update: null }); }} goal={v.goals[0] ?? null} kpis={v.goals.filter((g) => g.can.update).flatMap((g) => g.kpis)} initialKpiId={updateKpi} onDone={state.reload} />
            <CalcDialog open={calcOpen} onClose={() => setCalcOpen(false)} view={v} />
            <FeedbackDialog open={fbOpen} onClose={() => setFbOpen(false)} kpis={kpis} feedback={v.feedback} onDone={state.reload} canSend={v.viewer_role === "self"} />
          </div>
        )}
      </ApiState>
    </div>
  );
}

function Overview({ v, onUpdate, onCalc, onFeedback, canUpdate }: { v: GoalsView; onUpdate: (kpiId: string | null) => void; onCalc: () => void; onFeedback: () => void; canUpdate: boolean }) {
  const goal = v.goals[0];
  const kpis = goal.kpis;
  const s = v.summary;
  const delta = deltaPoints(s.delta_points);
  return (
    <div className="space-y-5">
      {/* Thẻ người, kỳ, thời gian, kết quả tổng */}
      <section className="grid gap-4 rounded-lg border border-border bg-surface p-4 shadow-card md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1.2fr)_auto] md:items-center">
        <div className="flex min-w-0 items-center gap-3">
          <Avatar member={v.member} size={56} />
          <div className="min-w-0">
            <p className="truncate text-lg font-bold text-navy">{v.member.full_name ?? v.member.display_name}</p>
            <p className="truncate text-sm text-muted">{v.member.title ?? ""}</p>
            <p className="truncate text-sm text-muted">{v.member.department_name ? `Phòng ${v.member.department_name}` : ""}</p>
          </div>
        </div>
        <div className="flex items-center gap-3 md:border-l md:border-border md:pl-4">
          <Target className="h-5 w-5 shrink-0 text-primary" aria-hidden />
          <div><p className="text-xs text-muted">Kỳ đánh giá</p><p className="font-semibold text-navy">{v.period.label}</p></div>
        </div>
        <div className="flex items-center gap-3 md:border-l md:border-border md:pl-4">
          <CalendarRange className="h-5 w-5 shrink-0 text-primary" aria-hidden />
          <div><p className="text-xs text-muted">Thời gian</p><p className="font-semibold text-navy">{dateRange(v.period.start_date, v.period.end_date)}</p></div>
        </div>
        <div className="rounded-lg bg-primary-soft px-5 py-3 text-center">
          <p className="text-sm font-semibold text-navy">Kết quả tổng</p>
          <p className={cn("font-extrabold tabular-nums", s.total === null ? "text-lg text-warning" : "text-3xl text-primary")}>{pct(s.total)}</p>
        </div>
      </section>

      <Card title="Chi tiết KPI" subtitle={`${goal.title} · ${goal.status_label}`} actions={<Button size="sm" icon={<TrendingUp className="h-4 w-4" />} onClick={onCalc}>Cách tính</Button>} bodyClassName="p-0">
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full min-w-[860px] text-left text-sm">
            <caption className="sr-only">Chi tiết KPI kỳ {v.period.label}</caption>
            <thead className="bg-table-head text-xs font-semibold text-navy">
              <tr>
                <th scope="col" className="w-10 px-4 py-3">#</th>
                <th scope="col" className="px-3 py-3">KPI</th>
                <th scope="col" className="w-24 px-3 py-3">Trọng số</th>
                <th scope="col" className="w-[220px] px-3 py-3">Tiến độ</th>
                <th scope="col" className="w-28 px-3 py-3">Kết quả</th>
                <th scope="col" className="w-[260px] px-3 py-3">Bằng chứng</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {kpis.map((k, i) => (
                <tr key={k.id} className="align-top">
                  <td className="px-4 py-3.5 font-semibold text-navy">{i + 1}</td>
                  <td className="px-3 py-3.5">
                    <p className="font-semibold text-navy">{k.title}</p>
                    {k.description ? <p className="mt-0.5 text-[13px] text-muted">{k.description}</p> : null}
                    <p className="mt-1 text-xs text-muted">{k.value_text} · <StatusBadge tone={VERIFY_TONE[k.verification] ?? "neutral"} className="ml-0.5">{VERIFY_LABEL[k.verification] ?? k.verification}</StatusBadge></p>
                    {k.score.completion === null ? <p className="mt-1 text-xs font-semibold text-warning">Chưa đủ dữ liệu: {k.score.reason_null}</p> : null}
                  </td>
                  <td className="px-3 py-3.5 font-semibold tabular-nums text-navy">{num(k.weight)}%</td>
                  <td className="px-3 py-3.5"><KpiProgress kpi={k} /></td>
                  <td className="px-3 py-3.5">{k.score.contribution === null ? <span className="text-sm font-semibold text-warning">N/A</span> : <span className="font-semibold tabular-nums text-navy">{pct(k.score.contribution)}</span>}</td>
                  <td className="px-3 py-3.5">
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1"><EvidenceInline ids={k.evidence_file_ids} links={k.evidence_links} /></div>
                      {canUpdate ? <button type="button" className="rounded p-1.5 text-muted hover:bg-subtle hover:text-primary" aria-label={`Cập nhật kết quả ${k.title}`} onClick={() => onUpdate(k.id)}><ExternalLink className="h-4 w-4" /></button> : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {/* Điện thoại/máy tính bảng hẹp: thẻ */}
        <ul className="divide-y divide-border md:hidden">
          {kpis.map((k, i) => (
            <li key={k.id} className="space-y-2 p-4">
              <div className="flex items-start justify-between gap-2"><p className="font-semibold text-navy">{i + 1}. {k.title}</p><span className="shrink-0 text-sm font-semibold text-muted">{num(k.weight)}%</span></div>
              <KpiProgress kpi={k} compact />
              <p className="text-sm text-muted">Đóng góp: <b className="text-navy">{pct(k.score.contribution, "N/A")}</b> · {k.value_text}</p>
              {k.score.completion === null ? <p className="text-xs font-semibold text-warning">Chưa đủ dữ liệu: {k.score.reason_null}</p> : null}
              <EvidenceInline ids={k.evidence_file_ids} links={k.evidence_links} />
            </li>
          ))}
        </ul>
        <p className="border-t border-border px-4 py-2.5 text-xs text-muted">Tổng trọng số {num(goal.weight_sum)}%{goal.weight_error ? ` · ${goal.weight_error}` : ""}. Kết quả mỗi KPI = tỷ lệ hoàn thành × trọng số.</p>
      </Card>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.6fr)]">
        <section className="flex items-center gap-4 rounded-lg border border-border bg-surface p-5 shadow-card">
          <span className="grid h-14 w-14 shrink-0 place-items-center rounded-full bg-primary-soft text-primary"><Target className="h-7 w-7" aria-hidden /></span>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-navy">Kết quả tổng hợp</p>
            <p className={cn("font-extrabold tabular-nums", s.total === null ? "text-xl text-warning" : "text-4xl text-primary")}>{pct(s.total)}</p>
            {s.previous ? <p className="mt-1 text-xs text-muted">{s.previous.label}: {pct(s.previous.total)}{delta ? <span className={cn("ml-1 font-semibold", delta.tone === "success" ? "text-success" : delta.tone === "danger" ? "text-danger" : "text-muted")}>({delta.text})</span> : null}</p> : null}
            {s.total === null && s.partial_total !== null ? <p className="mt-1 text-xs text-muted">Tạm tính từ KPI đã có số liệu: {pct(s.partial_total)} (chỉ để tham khảo)</p> : null}
          </div>
        </section>
        <section className={cn("flex items-start gap-3 rounded-lg border p-5", s.band.tone === "success" ? "border-success/30 bg-success-soft" : s.band.tone === "warning" ? "border-warning/30 bg-warning-soft" : "border-border bg-subtle")}>
          <CheckCircle2 className={cn("mt-0.5 h-5 w-5 shrink-0", s.band.tone === "success" ? "text-success" : "text-warning")} aria-hidden />
          <div className="min-w-0">
            <p className={cn("font-bold", s.band.tone === "success" ? "text-success" : "text-warning")}>{s.band.title}</p>
            <p className="mt-0.5 text-sm text-text">{s.band.text}</p>
            {s.missing.length ? <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-[13px] text-text">{s.missing.map((m) => <li key={m.kpi_id}>{m.title}: {m.reason}</li>)}</ul> : null}
            <p className="mt-1.5 text-xs text-muted">Mức đánh giá theo ngưỡng cấu hình của doanh nghiệp, là thông tin tham khảo cho trao đổi; không tự động dùng cho lương hay kỷ luật.</p>
          </div>
        </section>
      </div>

      <div className="flex flex-wrap justify-end gap-2">
        <Button icon={<TrendingUp className="h-4 w-4" />} onClick={onCalc}>Cách tính</Button>
        <Button onClick={onFeedback}>Phản hồi sai lệch{v.feedback.some((f) => f.status === "open") ? ` (${v.feedback.filter((f) => f.status === "open").length})` : ""}</Button>
        <Button variant="primary" icon={<Pencil className="h-4 w-4" />} onClick={() => onUpdate(null)} disabledReason={canUpdate ? null : v.viewer_role === "manager" ? "Nhân viên tự cập nhật kết quả; quản lý xác minh ở tab KPI" : "Mục tiêu đã đóng kỳ"}>Cập nhật kết quả</Button>
      </div>
    </div>
  );
}

function GoalsTab({ v, reload }: { v: GoalsView; reload: () => void }) {
  return (
    <div className="space-y-5">
      {v.goals.map((g) => <GoalCard key={g.id} g={g} reload={reload} />)}
    </div>
  );
}

function GoalCard({ g, reload }: { g: GoalDto; reload: () => void }) {
  const toast = useToast();
  const [lockOpen, setLockOpen] = React.useState(false);
  const [changeOpen, setChangeOpen] = React.useState(false);
  const lock = useAction(async (key: string) => api.post(`/performance/goals/${g.id}/lock`, { expected_version: g.version }, key));
  return (
    <Card
      title={g.title}
      subtitle={g.description ?? undefined}
      icon={<Target className="h-5 w-5" />}
      actions={
        <>
          <StatusBadge tone={g.locked ? "info" : g.status === "draft" ? "pending" : "neutral"} icon={g.locked ? <Lock className="h-3.5 w-3.5" /> : undefined}>{g.status_label}</StatusBadge>
          {g.can.lock ? <Button size="sm" icon={<Lock className="h-4 w-4" />} onClick={() => setLockOpen(true)} disabledReason={g.weight_error}>Khoá mục tiêu</Button> : null}
          {g.can.change ? <Button size="sm" icon={<Pencil className="h-4 w-4" />} onClick={() => setChangeOpen(true)}>Điều chỉnh</Button> : null}
        </>
      }
    >
      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div><dt className="text-muted">Quản lý</dt><dd className="mt-1"><PersonLabel member={g.manager} size={28} /></dd></div>
        <div><dt className="text-muted">Khoá đầu kỳ</dt><dd className="mt-1 font-semibold text-navy">{g.locked_at ? `${dateTime(g.locked_at)} · ${g.locked_by?.display_name ?? ""}` : "Chưa khoá"}</dd></div>
        <div><dt className="text-muted">Phiên bản định nghĩa</dt><dd className="mt-1 font-semibold text-navy">v{g.definition_version}</dd></div>
        <div><dt className="text-muted">Tổng trọng số</dt><dd className={cn("mt-1 font-semibold", g.weight_error ? "text-danger" : "text-navy")}>{num(g.weight_sum)}%{g.weight_error ? ` (${g.weight_error})` : ""}</dd></div>
        <div><dt className="text-muted">Kết quả</dt><dd className={cn("mt-1 font-semibold", g.scorecard.total === null ? "text-warning" : "text-navy")}>{g.scorecard.total === null ? `Chưa đủ dữ liệu: ${g.scorecard.reason_null}` : pct(g.scorecard.total)}</dd></div>
        <div><dt className="text-muted">Tính vượt mục tiêu</dt><dd className="mt-1 font-semibold text-navy">{g.overachieve_cap && g.overachieve_cap > 1 ? `Tối đa ${Math.round(g.overachieve_cap * 100)}% (duyệt đầu kỳ)` : "Không tính vượt 100%"}</dd></div>
      </dl>
      <h3 className="mt-5 flex items-center gap-2 text-sm font-bold text-navy"><History className="h-4 w-4" aria-hidden />Lịch sử thay đổi sau khi khoá</h3>
      {g.changes.length ? (
        <div className="mt-2"><AuditTimeline items={g.changes.map((c) => ({ at: dateTime(c.created_at), title: <>v{c.version_no} · {c.field_label}{c.kpi_title ? ` "${c.kpi_title}"` : ""}: {c.old_value ?? "trống"} → {c.new_value ?? "trống"}</>, actor: c.changed_by?.display_name, detail: <>Lý do: {c.reason}</>, tone: "info" as const }))} /></div>
      ) : <p className="mt-2 text-sm text-muted">Chưa có thay đổi. Mọi thay đổi trọng số hoặc mục tiêu sau khi khoá đều có phiên bản và lý do.</p>}
      <ConfirmDialog open={lockOpen} onClose={() => setLockOpen(false)} title="Khoá mục tiêu đầu kỳ" confirmLabel="Khoá mục tiêu" loading={lock.pending} description="Sau khi khoá, mọi thay đổi trọng số, mục tiêu, trần vượt mục tiêu đều cần lý do và tạo phiên bản mới. Tổng trọng số phải đúng 100%." onConfirm={async () => { const r = await lock.run(); if (r) { setLockOpen(false); toast.push({ tone: "success", title: "Đã khoá mục tiêu" }); reload(); } else reload(); }} />
      <ChangeDialog open={changeOpen} onClose={() => setChangeOpen(false)} g={g} onDone={reload} />
    </Card>
  );
}

function ChangeDialog({ open, onClose, g, onDone }: { open: boolean; onClose: () => void; g: GoalDto; onDone: () => void }) {
  const toast = useToast();
  const [rows, setRows] = React.useState<Record<string, { weight: string; target: string }>>({});
  const [reason, setReason] = React.useState("");
  React.useEffect(() => {
    if (!open) return;
    setRows(Object.fromEntries(g.kpis.map((k) => [k.id, { weight: String(k.weight), target: k.target === null ? "" : String(k.target) }])));
    setReason("");
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const items = g.kpis.flatMap((k) => {
    const r = rows[k.id];
    if (!r) return [];
    const out: { kpi_id: string; field: "weight" | "target"; new_value: number | null }[] = [];
    if (r.weight !== "" && parseVnNumber(r.weight) !== k.weight) out.push({ kpi_id: k.id, field: "weight", new_value: parseVnNumber(r.weight) });
    if (k.direction !== "milestone" && k.direction !== "binary" && (r.target === "" ? null : parseVnNumber(r.target)) !== k.target) out.push({ kpi_id: k.id, field: "target", new_value: r.target === "" ? null : parseVnNumber(r.target) });
    return out;
  });
  const sum = g.kpis.reduce((s, k) => s + parseVnNumber(String(rows[k.id]?.weight ?? k.weight)), 0);
  const invalid = items.some((it) => it.new_value !== null && !Number.isFinite(it.new_value));
  const sumOk = Math.abs(sum - 100) < 0.001;
  const act = useAction(async (key: string) => api.post(`/performance/goals/${g.id}/changes`, { items, reason: reason.trim() || undefined, expected_version: g.version }, key));
  const blocked = invalid ? "Có giá trị không hợp lệ" : !items.length ? "Chưa có thay đổi" : g.locked && !sumOk ? `Tổng trọng số ${num(sum)}%, cần đúng 100%` : g.locked && reason.trim().length < 5 ? "Mục tiêu đã khoá: nhập lý do ít nhất 5 ký tự" : null;
  return (
    <Modal open={open} onClose={onClose} title="Điều chỉnh mục tiêu" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={blocked} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: g.locked ? "Đã lưu thay đổi và tạo phiên bản mới" : "Đã lưu thay đổi" }); onClose(); onDone(); } else onDone(); }}>Lưu thay đổi</Button></>}>
      <div className="space-y-4">
        {g.locked ? <Notice tone="warning" title="Mục tiêu đã khoá đầu kỳ">Thay đổi sẽ tạo phiên bản v{g.definition_version + 1}, ghi lý do và thông báo cho nhân viên. Điều chỉnh đồng thời các trọng số để tổng vẫn đúng 100%.</Notice> : null}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-sm">
            <thead className="bg-table-head text-xs text-navy"><tr><th scope="col" className="px-3 py-2 text-left">KPI</th><th scope="col" className="w-28 px-3 py-2 text-left">Trọng số (%)</th><th scope="col" className="w-40 px-3 py-2 text-left">Mục tiêu</th></tr></thead>
            <tbody className="divide-y divide-border">
              {g.kpis.map((k) => (
                <tr key={k.id}>
                  <td className="px-3 py-2"><p className="font-medium text-navy">{k.title}</p><p className="text-xs text-muted">{k.direction_label}{k.unit ? ` · ${k.unit}` : ""}</p></td>
                  <td className="px-3 py-2"><Input aria-label={`Trọng số ${k.title}`} inputMode="decimal" value={rows[k.id]?.weight ?? ""} onChange={(e) => setRows((x) => ({ ...x, [k.id]: { ...x[k.id], weight: e.target.value } }))} /></td>
                  <td className="px-3 py-2">{k.direction === "milestone" || k.direction === "binary" ? <span className="text-xs text-muted">{k.direction === "milestone" ? `${k.milestones_total ?? "?"} mốc` : "Đạt / chưa đạt"}</span> : <Input aria-label={`Mục tiêu ${k.title}`} inputMode="decimal" value={rows[k.id]?.target ?? ""} onChange={(e) => setRows((x) => ({ ...x, [k.id]: { ...x[k.id], target: e.target.value } }))} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className={cn("text-sm font-semibold", sumOk ? "text-success" : "text-danger")}>Tổng trọng số: {num(sum)}%{sumOk ? "" : " (cần đúng 100%)"}</p>
        <Field label="Lý do thay đổi" htmlFor="g6-change-reason" required={g.locked}>
          <Textarea id="g6-change-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function KpisTab({ v, reload, onUpdate }: { v: GoalsView; reload: () => void; onUpdate: (id: string) => void }) {
  const kpis = v.goals.flatMap((g) => g.kpis.map((k) => ({ k, g })));
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      {kpis.map(({ k, g }) => <KpiCard key={k.id} k={k} g={g} reload={reload} onUpdate={onUpdate} feedback={v.feedback.filter((f) => f.object_id === k.id)} manager={v.viewer_role === "manager"} />)}
    </div>
  );
}

function KpiCard({ k, g, reload, onUpdate, feedback, manager }: { k: KpiDto; g: GoalDto; reload: () => void; onUpdate: (id: string) => void; feedback: GoalsView["feedback"]; manager: boolean }) {
  const lu = k.latest_update;
  return (
    <Card title={k.title} subtitle={k.description ?? undefined} actions={<StatusBadge tone={VERIFY_TONE[k.verification] ?? "neutral"}>{VERIFY_LABEL[k.verification] ?? k.verification}</StatusBadge>}>
      <KpiProgress kpi={k} />
      <dl className="mt-4 grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
        <div><dt className="text-muted">Loại chỉ số</dt><dd className="font-semibold text-navy">{k.direction_label}</dd></div>
        <div><dt className="text-muted">Trọng số</dt><dd className="font-semibold text-navy">{num(k.weight)}%</dd></div>
        <div><dt className="text-muted">Số liệu</dt><dd className="font-semibold text-navy">{k.value_text}</dd></div>
        <div><dt className="text-muted">Đường cơ sở</dt><dd className="font-semibold text-navy">{k.baseline === null ? "Không có" : `${num(k.baseline)}${k.unit ? ` ${k.unit}` : ""}`}</dd></div>
        <div><dt className="text-muted">Nguồn dữ liệu</dt><dd className="font-semibold text-navy">{k.data_source_label}</dd></div>
        <div><dt className="text-muted">Chu kỳ cập nhật</dt><dd className="font-semibold text-navy">{k.update_cycle_label}</dd></div>
        <div className="sm:col-span-2"><dt className="text-muted">Quy tắc tính</dt><dd className="text-text">{k.score.rule}{k.rule_text ? `. ${k.rule_text}` : ""}</dd></div>
        <div className="sm:col-span-2"><dt className="text-muted">Vượt mục tiêu</dt><dd className="text-text">{k.cap_label}</dd></div>
        <div className="sm:col-span-2"><dt className="text-muted">Kết quả</dt><dd><ScoreCell score={k.score} />{k.score.completion !== null ? <span className="text-sm text-muted"> × {num(k.weight)}% = {pct(k.score.contribution)}</span> : <span className="text-sm text-muted"> · {k.score.reason_null}</span>}</dd></div>
      </dl>
      <div className="mt-4">
        <p className="mb-1.5 text-sm font-semibold text-navy">Bằng chứng</p>
        <EvidenceFiles ids={k.evidence_file_ids} links={k.evidence_links} compact />
      </div>
      {lu ? (
        <div className="mt-4 rounded-lg bg-subtle p-3 text-sm">
          <p className="font-semibold text-navy">Cập nhật gần nhất · {dateTime(lu.created_at)} · {lu.updated_by?.display_name}</p>
          <p className="mt-0.5 whitespace-pre-wrap text-text">{lu.note}</p>
          <p className="mt-1 text-xs text-muted">{lu.status_label}{lu.reviewed_by ? ` · ${lu.reviewed_by.display_name} ${dateTime(lu.reviewed_at)}` : ""}{lu.review_note ? `: ${lu.review_note}` : ""}</p>
          {manager && g.can.verify ? <div className="mt-2"><VerifyButtons update={lu} onDone={reload} /></div> : null}
        </div>
      ) : <p className="mt-4 text-sm text-muted">Chưa có lần cập nhật nào trong kỳ.</p>}
      {feedback.length ? <div className="mt-4"><p className="mb-1.5 text-sm font-semibold text-navy">Phản hồi sai lệch</p><FeedbackList items={feedback} onChanged={reload} canRespond={manager} /></div> : null}
      {g.can.update ? <div className="mt-4 flex justify-end"><Button variant="primary" size="sm" icon={<Pencil className="h-4 w-4" />} onClick={() => onUpdate(k.id)}>Cập nhật kết quả</Button></div> : null}
    </Card>
  );
}

function ReportsTab({ v, reload }: { v: GoalsView; reload: () => void }) {
  const manager = v.viewer_role === "manager";
  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <Card title="Báo cáo tiến độ" subtitle="Mỗi lần cập nhật kết quả kèm ghi chú, bằng chứng và trạng thái xác minh" bodyClassName="p-0">
        {!v.updates.length ? <EmptyState title="Chưa có báo cáo tiến độ" description="Dùng nút Cập nhật kết quả để gửi số liệu và bằng chứng." /> : (
          <ul className="divide-y divide-border">
            {v.updates.map((u) => (
              <li key={u.id} className="space-y-2 px-5 py-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-navy">{u.kpi_title}</p>
                  <StatusBadge tone={VERIFY_TONE[u.status] ?? "neutral"}>{u.status_label}</StatusBadge>
                </div>
                <p className="text-text">{u.milestones_done !== null ? `${u.milestones_done} mốc đã đạt` : u.value !== null ? `Giá trị: ${num(u.value)}` : ""}{u.note ? ` · ${u.note}` : ""}</p>
                <p className="text-xs text-muted">{dateTime(u.created_at)} · {u.updated_by?.display_name}{u.reviewed_by ? ` · ${u.status === "verified" ? "Xác minh" : "Phản hồi"} bởi ${u.reviewed_by.display_name} ${dateTime(u.reviewed_at)}` : ""}</p>
                {u.review_note ? <p className="rounded-md bg-warning-soft px-3 py-1.5 text-[13px] text-text">{u.review_note}</p> : null}
                {u.evidence_file_ids.length || u.evidence_links.length ? <EvidenceFiles ids={u.evidence_file_ids} links={u.evidence_links} compact /> : null}
                {manager ? <VerifyButtons update={u} onDone={reload} /> : null}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Phản hồi sai lệch" subtitle="Nhân viên phản hồi về cách tính, nguồn dữ liệu; quản lý trả lời">
        <FeedbackList items={v.feedback} onChanged={reload} canRespond={manager} />
      </Card>
    </div>
  );
}
