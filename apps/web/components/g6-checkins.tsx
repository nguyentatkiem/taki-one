"use client";
/**
 * S34 Check-in hiệu suất và bằng chứng: kết quả thực tế lấy từ nguồn (chỉ đọc), bằng chứng có nguồn và thời điểm,
 * nhận xét nhân viên, phản hồi/coaching của quản lý, phản biện dữ liệu (chuyển tạm tính), gợi ý coaching có nhãn AI.
 * KPI thiếu dữ liệu hiển thị trung tính, không tô đỏ như điểm 0.
 */
import * as React from "react";
import { AlertCircle, CheckCircle2, Database, FileText, Flag, History, Layers, MessageSquare, RefreshCw, Send, Target, Upload, UserRound } from "lucide-react";
import { AIResponse, AuditTimeline, Button, Card, EmptyState, Field, Input, Modal, Select, StatusBadge, Textarea, useToast, cn } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { api, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { dateTime, date, periodLabel } from "@/lib/format";
import { ConflictBanner, LabeledSelect, MetricStatusBadge, PERIOD_OPTIONS, RuleNotice, ScoreStatusBadge, errorText, fmtMetric, fmtScore, fmtTarget, type ScorecardDTO } from "./g6-shared";

interface Evidence { id: string; kind: string; title: string; source: string; source_ref: string | null; captured_at: string | null; window_from: string | null; window_to: string | null; status: string; injection_flag: boolean; created_at: string | null }
interface Checkin { id: string; scorecard_version: number; week_from: string; week_to: string; summary: string; blocker: string | null; confidence: string; evidence_ids: string[]; author_role: string; submitted_by_name: string; submitted_at: string | null }
interface Comment { id: string; kind: string; author_name: string | null; author_role: string; body: string; injection_flag: boolean; created_at: string | null; observation_id: string | null }
interface Resp {
  scorecard: (ScorecardDTO & { employee: { employee_code: string; full_name: string; unit_name: string | null; position_title: string | null } | null }) | null;
  selectable: { scorecard_id: string; employment_id: string; employee_code: string | null; full_name: string | null; status: string }[];
  checkins: Checkin[]; evidence: Evidence[]; comments: Comment[];
  gaps: { name: string; code: string; unit: string; target: string | null; range_lo: string | null; range_hi: string | null; actual: string | null; score: string | null; status: string; reason: string | null; gap_note: string }[];
  coaching: { label: string; text: string[]; features_used: string[] } | null;
  permissions: { can_checkin: boolean; can_coach: boolean; can_dispute: boolean; can_sync: boolean };
}

const CONF: Record<string, string> = { high: "Cao", medium: "Trung bình", low: "Thấp" };

function EvidenceStatus({ s }: { s: string }) {
  if (s === "verified") return <StatusBadge tone="success">Đã xác thực</StatusBadge>;
  if (s === "missing") return <StatusBadge tone="warning">Thiếu</StatusBadge>;
  if (s === "rejected") return <StatusBadge tone="danger">Không hợp lệ</StatusBadge>;
  return <StatusBadge tone="pending">Chờ xác minh</StatusBadge>;
}

export function G6Checkins() {
  const toast = useToast();
  const [f, setF] = useUrlState({ period: "2026-11", sc: "" });
  const state = useApi<Resp>(`/performance-checkins?period=${f.period}${f.sc ? `&scorecard_id=${f.sc}` : ""}`);
  const [conflict, setConflict] = React.useState<ApiError | null>(null);
  const [openCheckin, setOpenCheckin] = React.useState(false);
  const [openComment, setOpenComment] = React.useState(false);
  const [openEvidence, setOpenEvidence] = React.useState(false);
  const d = state.data;
  const sc = d?.scorecard ?? null;
  const sync = useAction(async (key: string) => api.post<{ created: number; deduplicated: number; connector: { name: string; status: string; last_sync_at: string | null } | null; results: { metric: string; outcome: string }[] }>(`/scorecards/${sc!.id}/sync-sources`, {}, key));

  return (
    <div className="space-y-5">
      <PageHeader
        title="Check-in hiệu suất và bằng chứng"
        subtitle="Cập nhật kết quả, blocker, bằng chứng và phản hồi thường xuyên."
        actions={
          <>
            <Button icon={<RefreshCw className="h-4 w-4" />} loading={sync.pending} disabledReason={!sc ? "Chọn scorecard" : !d?.permissions.can_sync ? "Chỉ quản lý hoặc HR đồng bộ nguồn" : null} onClick={async () => { const r = await sync.run(); if (r) { toast.push({ tone: "info", title: r.data.created ? `Đã ghi ${r.data.created} quan sát mới` : "Không có dữ liệu mới so với snapshot đã lưu", detail: `${r.data.deduplicated} bản ghi đã khử trùng · ${r.data.connector ? `${r.data.connector.name}: ${r.data.connector.status}` : "chưa có connector"}` }); state.reload(); } }}>Đồng bộ nguồn</Button>
            <Button icon={<MessageSquare className="h-4 w-4" />} onClick={() => setOpenComment(true)} disabledReason={sc ? null : "Chọn scorecard"}>Phản hồi</Button>
            <Button variant="primary" icon={<Send className="h-4 w-4" />} onClick={() => setOpenCheckin(true)} disabledReason={!sc ? "Chọn scorecard" : !d?.permissions.can_checkin ? "Bạn không có quyền gửi check-in cho hồ sơ này" : !["active", "frozen"].includes(sc.status) ? "Chỉ check-in trên scorecard đang hiệu lực hoặc vừa chốt số liệu" : null}>Gửi check-in</Button>
          </>
        }
      />
      <div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-surface p-4 shadow-card md:grid-cols-3">
        <LabeledSelect label="Kỳ check-in" value={f.period} onChange={(v) => setF({ period: v, sc: null })} options={PERIOD_OPTIONS.map((p) => ({ value: p, label: periodLabel(p) }))} />
        <LabeledSelect label="Nhân sự" value={sc?.id ?? ""} onChange={(v) => setF({ sc: v })} options={(d?.selectable ?? []).length ? d!.selectable.map((s) => ({ value: s.scorecard_id, label: `${s.employee_code} · ${s.full_name}` })) : [{ value: "", label: "Không có scorecard trong phạm vi" }]} />
        <div className="text-xs font-semibold text-muted">Chu kỳ<div className="mt-1 flex h-10 items-center rounded-md border border-border bg-subtle px-3 text-sm font-normal text-navy">Hằng tuần · {sc ? `${sc.employee?.full_name ?? ""} · v${sc.version}` : "N/A"}</div></div>
      </div>
      <ConflictBanner error={conflict} onReload={() => { setConflict(null); state.reload(); }} />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(data) =>
          !data.scorecard ? (
            <EmptyState title="Chưa có scorecard trong kỳ cho hồ sơ này" description="Check-in gắn với scorecard đang hiệu lực. Chọn kỳ khác hoặc nhờ quản lý giao KPI." />
          ) : (
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
              <div className="space-y-5">
                <Card title="Tóm tắt hiệu suất kỳ" icon={<Target className="h-5 w-5" />} actions={<ScoreStatusBadge status={data.scorecard.score_status} />}>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    {data.scorecard.items.map((it) => (
                      <div key={it.scorecard_metric_id} className={cn("rounded-lg border p-3", it.status === "scored" ? "border-success/30 bg-success-soft/50" : it.status === "provisional" ? "border-warning/30 bg-warning-soft/50" : "border-border bg-subtle")}>
                        <p className="text-xs font-semibold text-navy">{it.name}</p>
                        <p className="mt-1 text-lg font-extrabold tabular-nums text-navy">{it.observation?.value != null ? fmtMetric(it.observation.value, it.unit) : "N/A"}<span className="text-xs font-normal text-muted"> / {fmtTarget(it)}</span></p>
                        <div className="mt-1"><MetricStatusBadge status={it.status} source={it.observation?.source_status} /></div>
                      </div>
                    ))}
                  </div>
                </Card>
                <Card title="Kết quả thực tế so với mục tiêu" icon={<Layers className="h-5 w-5" />}>
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full text-sm">
                      <caption className="sr-only">Kết quả thực tế so với mục tiêu</caption>
                      <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2">Chỉ số (KPI)</th><th className="px-3 py-2 text-right">Mục tiêu</th><th className="px-3 py-2 text-right">Thực tế</th><th className="px-3 py-2 text-right">Mức đạt</th><th className="px-3 py-2">Trạng thái</th></tr></thead>
                      <tbody>
                        {data.scorecard.items.map((it) => (
                          <tr key={it.scorecard_metric_id} className="border-t border-border">
                            <td className="px-3 py-2 font-medium">{it.name}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{fmtTarget(it)}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{it.observation?.value != null ? fmtMetric(it.observation.value, it.unit) : <span className="text-muted">N/A</span>}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{it.score === null ? <span className="text-xs text-muted">Chưa đủ dữ liệu</span> : fmtScore(it.score)}</td>
                            <td className="px-3 py-2"><MetricStatusBadge status={it.status} source={it.observation?.source_status} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Card>
                <Card title={`Bằng chứng (${data.evidence.length})`} icon={<FileText className="h-5 w-5" />} actions={<><StatusBadge tone="success">Đã xác thực: {data.evidence.filter((e) => e.status === "verified").length}</StatusBadge><StatusBadge tone="warning">Thiếu: {data.evidence.filter((e) => e.status === "missing").length}</StatusBadge><Button size="sm" icon={<Upload className="h-4 w-4" />} onClick={() => setOpenEvidence(true)} disabledReason={data.permissions.can_checkin ? null : "Bạn không có quyền bổ sung bằng chứng cho hồ sơ này"}>Bổ sung</Button></>}>
                  {data.evidence.length ? (
                    <ul className="space-y-2">
                      {data.evidence.map((e) => (
                        <li key={e.id} className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-border p-3">
                          <div className="flex min-w-0 items-start gap-2">
                            {e.status === "verified" ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden /> : <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-hidden />}
                            <div className="min-w-0"><p className="break-words text-sm font-semibold text-navy">{e.title}</p><p className="text-xs text-muted">Nguồn: {e.source} · {e.captured_at ? `ngày chụp ${dateTime(e.captured_at)}` : "chưa có thời điểm"}{e.window_from ? ` · cửa sổ ${date(e.window_from)} đến ${date(e.window_to)}` : ""}</p>{e.injection_flag ? <p className="text-xs text-warning">Nội dung có dấu hiệu chèn lệnh; chỉ hiển thị như dữ liệu</p> : null}</div>
                          </div>
                          <EvidenceStatus s={e.status} />
                        </li>
                      ))}
                    </ul>
                  ) : <EmptyState title="Chưa có bằng chứng" description="Bổ sung bằng chứng công việc hoặc đồng bộ nguồn." />}
                </Card>
                <Card title="Lịch sử check-in" icon={<History className="h-5 w-5" />}>
                  {data.checkins.length ? <AuditTimeline items={data.checkins.map((c) => ({ at: dateTime(c.submitted_at), actor: c.submitted_by_name, title: `Tuần ${date(c.week_from)} đến ${date(c.week_to)} · độ tin cậy ${CONF[c.confidence] ?? c.confidence}`, detail: `${c.summary}${c.blocker ? ` · Blocker: ${c.blocker}` : ""}${c.evidence_ids.length ? ` · ${c.evidence_ids.length} bằng chứng` : ""}`, tone: c.blocker ? "warning" : undefined }))} /> : <EmptyState title="Chưa có check-in trong kỳ" />}
                </Card>
              </div>
              <div className="space-y-5">
                <Card title="Bằng chứng từ hệ thống" icon={<Database className="h-5 w-5" />}>
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full text-sm">
                      <caption className="sr-only">Quan sát từ nguồn</caption>
                      <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2">Chỉ số</th><th className="px-3 py-2 text-right">Giá trị</th><th className="px-3 py-2">Nguồn / snapshot</th><th className="px-3 py-2">Ghi nhận</th></tr></thead>
                      <tbody>
                        {data.scorecard.items.map((it) => (
                          <tr key={it.scorecard_metric_id} className="border-t border-border align-top">
                            <td className="px-3 py-2">{it.name}{it.observation?.numerator && it.observation.denominator ? <span className="block text-xs text-muted">{it.observation.numerator} / {it.observation.denominator} (mẫu {it.observation.sample_size ?? "N/A"})</span> : null}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{it.observation?.value != null ? fmtMetric(it.observation.value, it.unit) : <span className="text-muted">N/A</span>}</td>
                            <td className="px-3 py-2 text-xs">{it.observation ? <>{it.observation.source ?? it.source}<span className="block text-muted">{it.observation.source_snapshot_id ?? "chưa có snapshot"} · bản {it.observation.revision}</span></> : <span className="text-muted">Chưa có quan sát</span>}{it.observation?.missing_reason ? <span className="block text-muted">{it.observation.missing_reason}</span> : null}{it.observation?.revision_reason ? <span className="block text-warning">{it.observation.revision_reason}</span> : null}</td>
                            <td className="px-3 py-2 text-xs text-muted">{dateTime(it.observation?.recorded_at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="mt-2 text-xs text-muted">Số liệu nguồn chỉ đọc. Sửa số liệu tạo bản mới có lý do, bản cũ giữ trong lịch sử.</p>
                </Card>
                <Card title="Nhận xét của nhân viên" icon={<UserRound className="h-5 w-5" />}>
                  {(() => {
                    const last = data.checkins.find((c) => c.author_role === "employee");
                    const emp = data.comments.filter((c) => c.author_role === "employee");
                    if (!last && !emp.length) return <EmptyState title="Chưa có nhận xét" />;
                    return (
                      <div className="space-y-3">
                        {last ? <div className="rounded-lg border border-border bg-subtle p-3 text-sm"><p className="flex justify-between gap-2 font-bold text-navy"><span>{last.blocker ? `Blocker: ${last.blocker}` : "Cập nhật"}</span><span className="shrink-0 text-xs font-normal text-muted">{dateTime(last.submitted_at)}</span></p><p className="mt-1">{last.summary}</p></div> : null}
                        {emp.map((c) => <div key={c.id} className="rounded-lg border border-border p-3 text-sm"><p className="flex justify-between gap-2 text-xs text-muted"><span>{c.kind === "dispute" ? <StatusBadge tone="warning">Phản biện dữ liệu</StatusBadge> : "Bình luận"} {c.author_name}</span><span>{dateTime(c.created_at)}</span></p><p className="mt-1 break-words">{c.body}</p></div>)}
                      </div>
                    );
                  })()}
                </Card>
                <Card title="Phản hồi và coaching của quản lý" icon={<MessageSquare className="h-5 w-5" />}>
                  <div className="space-y-3">
                    {data.comments.filter((c) => c.author_role !== "employee").map((c) => (
                      <div key={c.id} className={cn("rounded-lg border p-3 text-sm", c.kind === "coaching" ? "border-primary/30 bg-primary-soft/50" : "border-border")}>
                        <p className="flex justify-between gap-2 text-xs text-muted"><span>{c.kind === "coaching" ? "Coaching" : c.kind === "dispute" ? "Phản biện (ghi nhận thay)" : c.kind === "system" ? "Hệ thống" : "Phản hồi"} · {c.author_name}</span><span>{dateTime(c.created_at)}</span></p>
                        <p className="mt-1 break-words">{c.body}</p>
                      </div>
                    ))}
                    {!data.comments.some((c) => c.author_role !== "employee") ? <p className="text-sm text-muted">Chưa có phản hồi của quản lý.</p> : null}
                    {data.coaching ? (
                      <AIResponse hypothesis>
                        <p className="mb-1 text-xs text-muted">{data.coaching.label}</p>
                        <ul className="list-disc space-y-1 pl-5">{data.coaching.text.map((t) => <li key={t}>{t}</li>)}</ul>
                        <p className="mt-2 text-[11px] text-muted">Chỉ dùng: {data.coaching.features_used.join(", ")}. Không dùng thuộc tính nhạy cảm, nghỉ hợp lệ hay giờ online.</p>
                      </AIResponse>
                    ) : null}
                  </div>
                </Card>
                <Card title="Khoảng cách mục tiêu" icon={<Flag className="h-5 w-5" />}>
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full text-sm">
                      <caption className="sr-only">Khoảng cách mục tiêu</caption>
                      <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2">Chỉ số (KPI)</th><th className="px-3 py-2 text-right">Mục tiêu</th><th className="px-3 py-2 text-right">Kết quả hiện tại</th><th className="px-3 py-2">Khoảng cách</th></tr></thead>
                      <tbody>
                        {data.gaps.map((g) => (
                          <tr key={g.code} className="border-t border-border">
                            <td className="px-3 py-2">{g.name}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{fmtTarget({ target: g.target, unit: g.unit, direction: g.target === null && g.range_lo ? "range" : "higher_better", range_lo: g.range_lo, range_hi: g.range_hi })}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{g.actual === null ? <span className="text-muted">N/A</span> : fmtMetric(g.actual, g.unit)}</td>
                            <td className="px-3 py-2">{g.status === "missing" ? <StatusBadge tone="neutral">{g.gap_note}</StatusBadge> : g.status === "provisional" ? <StatusBadge tone="warning">{g.gap_note}</StatusBadge> : g.gap_note === "Đạt" ? <StatusBadge tone="success">Đạt</StatusBadge> : <StatusBadge tone="warning">{g.gap_note}</StatusBadge>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Card>
              </div>
            </div>
          )
        }
      </ApiState>
      <RuleNotice title="Nguyên tắc">Bằng chứng hệ thống không thay phản biện của nhân viên; dữ liệu sửa giữ lịch sử. Không suy diễn hiệu suất từ giờ online hay số tin nhắn.</RuleNotice>
      {sc && d ? <CheckinDialog open={openCheckin} onClose={() => setOpenCheckin(false)} sc={sc} evidence={d.evidence} onDone={() => { setOpenCheckin(false); state.reload(); }} onConflict={setConflict} /> : null}
      {sc && d ? <CommentDialog open={openComment} onClose={() => setOpenComment(false)} sc={sc} perms={d.permissions} onDone={() => { setOpenComment(false); state.reload(); }} /> : null}
      {sc ? <EvidenceDialog open={openEvidence} onClose={() => setOpenEvidence(false)} employmentId={sc.employment_id} onDone={() => { setOpenEvidence(false); state.reload(); }} /> : null}
    </div>
  );
}

function CheckinDialog({ open, onClose, sc, evidence, onDone, onConflict }: { open: boolean; onClose: () => void; sc: ScorecardDTO; evidence: Evidence[]; onDone: () => void; onConflict: (e: ApiError) => void }) {
  const toast = useToast();
  const [wf, setWf] = React.useState("");
  const [wt, setWt] = React.useState("");
  const [summary, setSummary] = React.useState("");
  const [blocker, setBlocker] = React.useState("");
  const [conf, setConf] = React.useState("medium");
  const [ev, setEv] = React.useState<string[]>([]);
  React.useEffect(() => { if (open) { setSummary(""); setBlocker(""); setEv([]); setWf(`${sc.period}-01`); setWt(`${sc.period}-07`); } }, [open, sc.period]);
  const act = useAction(async (key: string) => {
    try {
      return await api.post("/performance-checkins", { scorecard_id: sc.id, scorecard_version: sc.version, week_from: wf, week_to: wt, summary, blocker: blocker || null, confidence: conf, evidence_ids: ev }, key);
    } catch (e) {
      if ((e as ApiError).code === "VERSION_CONFLICT") { onConflict(e as ApiError); onClose(); }
      throw e;
    }
  });
  return (
    <Modal open={open} onClose={onClose} title="Gửi check-in" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={summary.trim().length < 5 ? "Nhập tóm tắt kết quả" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã gửi check-in" }); onDone(); } }}>Gửi check-in</Button></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Từ ngày" htmlFor="ck-wf"><Input id="ck-wf" type="date" value={wf} onChange={(e) => setWf(e.target.value)} /></Field>
        <Field label="Đến ngày" htmlFor="ck-wt"><Input id="ck-wt" type="date" value={wt} onChange={(e) => setWt(e.target.value)} /></Field>
        <Field label="Tóm tắt kết quả" htmlFor="ck-sum" className="sm:col-span-2" required><Textarea id="ck-sum" rows={3} value={summary} onChange={(e) => setSummary(e.target.value)} /></Field>
        <Field label="Blocker (nếu có)" htmlFor="ck-blk" className="sm:col-span-2"><Textarea id="ck-blk" rows={2} value={blocker} onChange={(e) => setBlocker(e.target.value)} /></Field>
        <Field label="Độ tin cậy" htmlFor="ck-conf"><Select id="ck-conf" value={conf} onChange={(e) => setConf(e.target.value)}><option value="high">Cao</option><option value="medium">Trung bình</option><option value="low">Thấp</option></Select></Field>
        <fieldset className="sm:col-span-2">
          <legend className="mb-1 text-sm font-semibold text-navy">Bằng chứng đính kèm</legend>
          <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-border p-2">
            {evidence.length ? evidence.map((e) => <label key={e.id} className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 h-4 w-4 accent-[var(--color-primary)]" checked={ev.includes(e.id)} onChange={() => setEv((s) => (s.includes(e.id) ? s.filter((x) => x !== e.id) : [...s, e.id]))} /><span>{e.title} <span className="text-xs text-muted">({e.source})</span></span></label>) : <p className="text-xs text-muted">Chưa có bằng chứng; bổ sung trước khi đính kèm.</p>}
          </div>
        </fieldset>
        <p className="text-xs text-muted sm:col-span-2">Số liệu thực tế lấy từ nguồn, không nhập tay trong check-in. Phiên bản scorecard v{sc.version}.</p>
        {act.error ? <p className="text-sm text-danger sm:col-span-2" role="alert">{errorText(act.error)}</p> : null}
      </div>
    </Modal>
  );
}

function CommentDialog({ open, onClose, sc, perms, onDone }: { open: boolean; onClose: () => void; sc: ScorecardDTO; perms: Resp["permissions"]; onDone: () => void }) {
  const toast = useToast();
  const [kind, setKind] = React.useState<"comment" | "coaching" | "dispute">("comment");
  const [obs, setObs] = React.useState("");
  const [body, setBody] = React.useState("");
  const observed = sc.items.filter((i) => i.observation && i.observation.source_status !== "missing");
  React.useEffect(() => { if (open) { setBody(""); setKind(perms.can_coach ? "coaching" : "comment"); setObs(observed[0]?.observation?.id ?? ""); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = useAction(async (key: string) => api.post("/performance-comments", { employment_id: sc.employment_id, scorecard_id: sc.id, kind, body, observation_id: kind === "dispute" ? obs : null }, key));
  return (
    <Modal open={open} onClose={onClose} title="Phản hồi" size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={body.trim().length < 5 ? "Nhập nội dung" : kind === "dispute" && !obs ? "Chọn số liệu phản biện" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: kind === "dispute" ? "Đã ghi phản biện; KPI chuyển tạm tính" : "Đã gửi phản hồi" }); onDone(); } }}>Gửi</Button></>}>
      <div className="space-y-3">
        <Field label="Loại phản hồi" htmlFor="cm-kind"><Select id="cm-kind" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}><option value="comment">Bình luận</option>{perms.can_coach ? <option value="coaching">Coaching (quản lý)</option> : null}{perms.can_dispute ? <option value="dispute">Phản biện số liệu</option> : null}</Select></Field>
        {kind === "dispute" ? <Field label="Số liệu phản biện" htmlFor="cm-obs" hint="Số liệu gốc giữ nguyên; tạo bản ghi đang phản biện và KPI chuyển tạm tính tới khi xác minh"><Select id="cm-obs" value={obs} onChange={(e) => setObs(e.target.value)}>{observed.map((i) => <option key={i.observation!.id} value={i.observation!.id}>{i.name}: {fmtMetric(i.observation!.value, i.unit)}</option>)}</Select></Field> : null}
        <Field label="Nội dung" htmlFor="cm-body"><Textarea id="cm-body" rows={4} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
        {act.error ? <p className="text-sm text-danger" role="alert">{errorText(act.error)}</p> : null}
      </div>
    </Modal>
  );
}

export function EvidenceDialog({ open, onClose, employmentId, onDone }: { open: boolean; onClose: () => void; employmentId: string; onDone: (id: string) => void }) {
  const toast = useToast();
  const [title, setTitle] = React.useState("");
  const [kind, setKind] = React.useState("document");
  React.useEffect(() => { if (open) setTitle(""); }, [open]);
  const act = useAction(async (key: string) => api.post<{ id: string }>("/performance-evidence", { employment_id: employmentId, kind, title }, key));
  return (
    <Modal open={open} onClose={onClose} title="Bổ sung bằng chứng" size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={title.trim().length < 3 ? "Nhập mô tả bằng chứng" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã bổ sung bằng chứng", detail: "Chờ xác minh" }); onDone(r.data.id); } }}>Lưu</Button></>}>
      <div className="space-y-3">
        <Field label="Loại" htmlFor="ev-kind"><Select id="ev-kind" value={kind} onChange={(e) => setKind(e.target.value)}><option value="document">Tài liệu</option><option value="work_sample">Sản phẩm công việc</option><option value="course_certificate">Chứng nhận khoá học</option><option value="note">Ghi chú</option></Select></Field>
        <Field label="Mô tả bằng chứng" htmlFor="ev-title"><Input id="ev-title" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <p className="text-xs text-muted">Bản demo chỉ ghi mô tả và nguồn; tệp đính kèm cần quy trình lưu trữ có kiểm soát.</p>
        {act.error ? <p className="text-sm text-danger" role="alert">{errorText(act.error)}</p> : null}
      </div>
    </Modal>
  );
}
