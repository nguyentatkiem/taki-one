"use client";
/**
 * S35 Đánh giá định kỳ và phản hồi 360: tự đánh giá, quản lý, đồng nghiệp là các góc nhìn riêng (không trung bình mù);
 * tổng hợp đồng nghiệp chỉ khi đủ ngưỡng, thiếu ngưỡng ẩn cả tổng hợp và nội dung thô; xuất tệp không vượt ngưỡng.
 * Không gắn nhãn "ẩn danh tuyệt đối".
 */
import * as React from "react";
import { BarChart3, Check, Clock3, Download, ListChecks, Play, RefreshCw, Send, Settings2, ShieldAlert, UserRound, Users } from "lucide-react";
import { Button, Card, ConfirmDialog, DataTable, EmptyState, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, useToast, cn, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { date, dateTime, number } from "@/lib/format";
import { LabeledSelect, ReviewStatusBadge, RuleNotice, errorText, fmtRating } from "./g6-shared";

interface Criterion { code: string; name: string; description: string }
interface Response { id: string; ratings: { items: { criterion: string; rating: number | null; evidence: string | null; missing_reason?: string | null }[] }; overall_rating: string | null; comment: string | null; submitted_at: string | null; evidence_coverage: string | null; injection_flag: boolean }
interface Cycle { id: string; code: string; name: string; status: string; period_from: string; period_to: string; open_date: string; close_date: string; peer_threshold: number; privacy_notice: string; eligibility: { units?: string[]; min_tenure_days?: number; note?: string }; version: number }
interface Resp {
  cycles: Cycle[]; cycle: Cycle | null; rubric: { id: string; name: string; scale_min: number; scale_max: number; criteria: Criterion[] } | null;
  progress: { subjects: number; self_submitted: number; manager_submitted: number; peer_submitted: number; peer_assigned: number; threshold: number } | null;
  reviews: { review_id: string; employment_id: string; employee_code: string | null; full_name: string | null; status: string; self_status: string; manager_status: string; peer_submitted: number; peer_assigned: number; peer_visible: boolean }[];
  subject: { review_id: string; employment_id: string; employee: { employee_code: string; full_name: string; unit_name: string | null; position_title: string | null } | null; status: string; version: number; is_self: boolean; proposed_rating: string | null; final_rating: string | null; final_reason: string | null; self_response: Response | null; self_status: string; manager_response: Response | null; manager_status: string; peer: { submitted: number; assigned: number; threshold: number; visible: boolean; reason: string | null } } | null;
  my_assignments: { assignment_id: string; review_id: string; employment_id: string; employee_code: string | null; full_name: string | null; reviewer_role: string; status: string; due_date: string | null }[];
}
interface Agg { visible: boolean; reason: string | null; responses_received: number; threshold: number; aggregate: { criterion: string; name: string; responses: number; mean: string | null }[] | null; raw: string[] | null; raw_withheld_reason?: string | null; notice: string; csv?: string }

const ROLE: Record<string, string> = { self: "Tự đánh giá", manager: "Quản lý", peer: "Đồng nghiệp" };

export function G6Reviews() {
  const { can } = useSession();
  const [f, setF] = useUrlState({ cycle: "", emp: "" });
  const state = useApi<Resp>(`/review-cycles${f.cycle || f.emp ? `?${[f.cycle ? `cycle_id=${f.cycle}` : "", f.emp ? `employment_id=${f.emp}` : ""].filter(Boolean).join("&")}` : ""}`);
  const [openSubmit, setOpenSubmit] = React.useState(false);
  const [openCycle, setOpenCycle] = React.useState(false);
  const [agg, setAgg] = React.useState<Agg | null>(null);
  const d = state.data;
  React.useEffect(() => setAgg(null), [f.cycle, f.emp]);
  const aggAct = useAction(async (key: string, format: "json" | "csv") => {
    void key;
    const r = await api.post<Agg>("/review-aggregations", { cycle_id: d!.cycle!.id, employment_id: d!.subject!.employment_id, format, include_raw: format === "json" && can("calibration.decide") });
    if (format === "csv" && r.data.csv) {
      const url = URL.createObjectURL(new Blob([`﻿${r.data.csv}`], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `tong-hop-360-${d!.subject!.employee?.employee_code ?? "nv"}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } else setAgg(r.data);
    return r;
  });
  const pending = (d?.my_assignments ?? []).filter((a) => a.status === "pending");
  const s = d?.subject ?? null;

  const cols: Column<Resp["reviews"][number]>[] = [
    { key: "name", header: "Nhân sự", sticky: true, cell: (r) => <span><span className="block font-semibold text-navy">{r.full_name}</span><span className="text-xs text-muted">{r.employee_code}</span></span> },
    { key: "status", header: "Hồ sơ", cell: (r) => <ReviewStatusBadge status={r.status} /> },
    { key: "self", header: "Tự đánh giá", cell: (r) => (r.self_status === "submitted" ? <StatusBadge tone="success">Đã gửi</StatusBadge> : <StatusBadge tone="pending">Chưa gửi</StatusBadge>) },
    { key: "mgr", header: "Quản lý", cell: (r) => (r.manager_status === "submitted" ? <StatusBadge tone="success">Đã gửi</StatusBadge> : r.manager_status === "pending" ? <StatusBadge tone="pending">Đang chờ</StatusBadge> : <StatusBadge tone="neutral">Chưa phân công</StatusBadge>) },
    { key: "peer", header: "Đồng nghiệp (360)", cell: (r) => <span className="text-sm">{r.peer_submitted}/{r.peer_assigned} {r.peer_visible ? <StatusBadge tone="success">Đủ ngưỡng</StatusBadge> : <StatusBadge tone="neutral">Chưa đủ ngưỡng</StatusBadge>}</span> }
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Đánh giá định kỳ và phản hồi 360"
        subtitle="Thu thập tự đánh giá, quản lý và đồng nghiệp theo bộ tiêu chí và mức bảo mật."
        actions={d?.cycles.length ? <LabeledSelect label="Chu kỳ" value={d.cycle?.id ?? ""} onChange={(v) => setF({ cycle: v, emp: null })} options={d.cycles.map((c) => ({ value: c.id, label: c.name }))} className="w-72" /> : null}
      />
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        <div className="flex flex-1 items-start gap-2 rounded-lg border border-primary/25 bg-primary-soft px-4 py-3 text-sm text-navy"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden /><p><b>Lưu ý về bảo mật:</b> Không hứa ẩn danh tuyệt đối; nhóm nhỏ không hiển thị chi tiết dễ nhận diện. Nội dung tự do có thể giúp nhận diện người viết.</p></div>
        <div className="flex flex-wrap gap-2">
          <Button icon={<Play className="h-4 w-4" />} onClick={() => setOpenCycle(true)} disabledReason={can("review.manage") && can("performance.manage") ? null : "Chỉ HR hiệu suất mở chu kỳ"}>Mở chu kỳ</Button>
          <Button variant="primary" icon={<Send className="h-4 w-4" />} onClick={() => setOpenSubmit(true)} disabledReason={!d?.cycle ? "Chưa có chu kỳ" : d.cycle.status !== "open" ? "Chu kỳ chưa mở hoặc đã đóng" : !pending.length ? "Bạn không có phần đánh giá nào đang chờ" : null}>Gửi đánh giá</Button>
          <Button icon={<BarChart3 className="h-4 w-4" />} loading={aggAct.pending} onClick={() => aggAct.run("json")} disabledReason={!s ? "Chọn hồ sơ để xem tổng hợp" : null}>Xem tổng hợp</Button>
        </div>
      </div>
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(data) =>
          !data.cycle ? (
            <EmptyState title="Chưa có chu kỳ đánh giá" description="HR hiệu suất mở chu kỳ để bắt đầu phân công tự đánh giá và quản lý." />
          ) : (
            <>
              <Card bodyClassName="p-5">
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <div className="flex items-start gap-3">
                    <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary-soft text-primary"><RefreshCw className="h-6 w-6" aria-hidden /></span>
                    <div>
                      <p className="flex flex-wrap items-center gap-2 text-lg font-extrabold text-navy">{data.cycle.name} <StatusBadge tone={data.cycle.status === "open" ? "success" : "neutral"}>{data.cycle.status === "open" ? "Đang diễn ra" : data.cycle.status === "draft" ? "Nháp" : "Đã đóng"}</StatusBadge></p>
                      <p className="text-sm text-muted">Kỳ đánh giá {date(data.cycle.period_from)} đến {date(data.cycle.period_to)} · nhận phản hồi {date(data.cycle.open_date)} đến {date(data.cycle.close_date)}</p>
                    </div>
                  </div>
                  <div className="space-y-1 text-sm">
                    <p className="flex items-center gap-2"><ListChecks className="h-4 w-4 text-primary" aria-hidden /><b>Bộ tiêu chí:</b> {data.rubric?.name ?? "N/A"} (thang {data.rubric?.scale_min} đến {data.rubric?.scale_max})</p>
                    <p className="flex items-center gap-2"><Users className="h-4 w-4 text-primary" aria-hidden /><b>Phạm vi:</b> Tự đánh giá · Quản lý · Đồng nghiệp (360) · {data.cycle.eligibility?.note ?? ""}</p>
                  </div>
                </div>
                {s ? (
                  <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-3">
                    <StepBox done={s.self_status === "submitted"} title="Tự đánh giá" text={s.self_status === "submitted" ? `Đã hoàn thành ${s.self_response?.submitted_at ? `ngày ${dateTime(s.self_response.submitted_at)}` : ""}` : "Chưa gửi"} />
                    <StepBox done={s.manager_status === "submitted"} current={s.manager_status === "pending"} title="Đánh giá quản lý" text={s.manager_status === "submitted" ? "Đã gửi" : s.manager_status === "pending" ? "Đang chờ" : "Chưa phân công quản lý"} />
                    <StepBox done={s.peer.visible} title="Phản hồi đồng nghiệp (360)" text={s.peer.visible ? `Đủ ngưỡng: ${s.peer.submitted} phản hồi` : `Chưa đủ phản hồi · đã nhận ${s.peer.submitted}/${s.peer.threshold} tối thiểu`} />
                  </div>
                ) : null}
              </Card>

              {s ? (
                <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                  <Card className="xl:col-span-2" title={`Bộ tiêu chí và tự đánh giá${s.employee ? ` · ${s.employee.full_name}` : ""}`} icon={<ListChecks className="h-5 w-5" />} actions={<StatusBadge tone="neutral" icon={false}>Thang điểm: {data.rubric?.scale_min} đến {data.rubric?.scale_max}</StatusBadge>}>
                    <div className="overflow-x-auto rounded-lg border border-border">
                      <table className="w-full min-w-[640px] text-sm">
                        <caption className="sr-only">Bộ tiêu chí và tự đánh giá</caption>
                        <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2.5">Tiêu chí (năng lực)</th><th className="px-3 py-2.5">Mô tả ngắn</th><th className="px-3 py-2.5 text-center">Tự đánh giá</th><th className="px-3 py-2.5">Minh chứng</th></tr></thead>
                        <tbody>
                          {(data.rubric?.criteria ?? []).map((c) => {
                            const r = s.self_response?.ratings.items.find((x) => x.criterion === c.code);
                            return (
                              <tr key={c.code} className="border-t border-border align-top">
                                <td className="px-3 py-3 font-semibold text-navy">{c.name}</td>
                                <td className="px-3 py-3 text-muted">{c.description}</td>
                                <td className="px-3 py-3 text-center text-lg font-bold tabular-nums text-navy">{r ? (r.rating ?? <span className="text-xs font-normal text-muted">Bỏ trống: {r.missing_reason}</span>) : <span className="text-xs font-normal text-muted">Chưa gửi</span>}</td>
                                <td className="px-3 py-3 text-xs">{r?.evidence ?? <span className="text-muted">Không có</span>}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    <p className="mt-2 text-xs text-muted">Tự đánh giá, quản lý và đồng nghiệp là các góc nhìn riêng; hệ thống không tính trung bình gộp khi thiếu người đánh giá.</p>
                  </Card>
                  <div className="space-y-5">
                    <Card title="Tổng hợp phản hồi đồng nghiệp (360)" icon={<Users className="h-5 w-5" />}>
                      {agg ? (
                        agg.visible ? (
                          <div className="space-y-3">
                            <p className="text-sm text-muted">{agg.responses_received} phản hồi (ngưỡng {agg.threshold}). {agg.notice}</p>
                            <ul className="space-y-1.5 text-sm">{(agg.aggregate ?? []).map((a) => <li key={a.criterion} className="flex justify-between gap-2"><span>{a.name}</span><b className="tabular-nums">{a.mean === null ? "N/A" : number(Number(a.mean), 2)} <span className="text-xs font-normal text-muted">({a.responses})</span></b></li>)}</ul>
                            {agg.raw ? <div className="rounded-md border border-border bg-subtle p-2 text-xs"><p className="mb-1 font-semibold text-navy">Nội dung tự do (không kèm danh tính, chỉ người có quyền hiệu chỉnh xem)</p><ul className="list-disc space-y-0.5 pl-4">{agg.raw.map((x, i) => <li key={i}>{x}</li>)}</ul></div> : agg.raw_withheld_reason ? <p className="text-xs text-muted">{agg.raw_withheld_reason}</p> : null}
                            <Button size="sm" icon={<Download className="h-4 w-4" />} loading={aggAct.pending} onClick={() => aggAct.run("csv")} disabledReason={can("report.export") ? null : "Bạn không có quyền xuất báo cáo"}>Xuất tổng hợp (không gồm nội dung tự do)</Button>
                          </div>
                        ) : (
                          <div className="space-y-2">
                            <Notice tone="warning" title="Chưa đủ số phản hồi để tổng hợp">Đã nhận: {agg.responses_received} phản hồi · Tối thiểu để tổng hợp: {agg.threshold} phản hồi. Ẩn cả điểm tổng hợp và nội dung chi tiết.</Notice>
                            <p className="text-xs text-muted">{agg.notice}</p>
                            <Button size="sm" icon={<Download className="h-4 w-4" />} disabledReason="Chưa đủ ngưỡng riêng tư; xuất tệp không vượt ngưỡng">Xuất tổng hợp</Button>
                          </div>
                        )
                      ) : s.peer.visible ? (
                        <p className="text-sm text-muted">Đủ ngưỡng ({s.peer.submitted}/{s.peer.threshold}). Bấm "Xem tổng hợp" để xem kết quả theo nhóm.</p>
                      ) : (
                        <Notice tone="warning" title="Chưa đủ số phản hồi để tổng hợp">Đã nhận: {s.peer.submitted} phản hồi · Tối thiểu để tổng hợp: {s.peer.threshold} phản hồi. Kết quả chỉ tổng hợp theo nhóm khi đạt ngưỡng.</Notice>
                      )}
                    </Card>
                    <Card title="Đánh giá của quản lý" icon={<UserRound className="h-5 w-5" />}>
                      {s.manager_response ? (
                        <div className="space-y-1 text-sm">
                          <p>Điểm đề xuất: <b>{fmtRating(s.manager_response.overall_rating)}</b> · gửi {dateTime(s.manager_response.submitted_at)}</p>
                          <p className="text-xs text-muted">Độ phủ minh chứng: {s.manager_response.evidence_coverage ? `${Math.round(Number(s.manager_response.evidence_coverage) * 100)}%` : "N/A"}</p>
                          {s.manager_response.comment ? <p className="rounded-md bg-subtle p-2 text-xs">{s.manager_response.comment}</p> : null}
                          {s.final_rating ? <p>Điểm cuối: <b>{fmtRating(s.final_rating)}</b> <ReviewStatusBadge status={s.status} /></p> : null}
                        </div>
                      ) : (
                        <div className="flex items-center gap-3 rounded-lg border border-primary/30 bg-primary-soft p-3"><Clock3 className="h-6 w-6 text-primary" aria-hidden /><div><p className="font-bold text-primary">{s.manager_status === "submitted" ? "Quản lý đã gửi" : "Đang chờ đánh giá"}</p><p className="text-xs text-muted">{s.is_self && s.manager_status === "submitted" ? "Điểm của quản lý hiển thị sau khi được chốt cuối." : "Quản lý sẽ hoàn thành đánh giá trong chu kỳ."}</p></div></div>
                      )}
                    </Card>
                    <Card title="Thiết lập chu kỳ" icon={<Settings2 className="h-5 w-5" />}>
                      <dl className="space-y-2 text-sm">
                        <div className="flex justify-between gap-2"><dt className="text-muted">Mức bảo mật</dt><dd className="text-right font-semibold text-navy">Tổng hợp theo nhóm khi đủ ngưỡng</dd></div>
                        <div className="flex justify-between gap-2"><dt className="text-muted">Đối tượng phản hồi</dt><dd className="text-right font-semibold text-navy">Đồng nghiệp (tối thiểu {data.cycle.peer_threshold} phản hồi)</dd></div>
                        <div className="flex justify-between gap-2"><dt className="text-muted">Nội dung thô</dt><dd className="text-right font-semibold text-navy">Chỉ người có quyền hiệu chỉnh, khi đủ ngưỡng</dd></div>
                      </dl>
                      <p className="mt-2 text-xs text-muted">{data.cycle.privacy_notice}</p>
                    </Card>
                  </div>
                </div>
              ) : (
                <EmptyState title="Chọn hồ sơ đánh giá" description="Bạn không có hồ sơ trong chu kỳ này; chọn một người trong bảng tiến độ bên dưới." />
              )}

              {data.reviews.length ? (
                <Card title="Tiến độ chu kỳ trong phạm vi" icon={<ListChecks className="h-5 w-5" />} subtitle={data.progress ? `${data.progress.subjects} hồ sơ · tự đánh giá ${data.progress.self_submitted} · quản lý ${data.progress.manager_submitted} · đồng nghiệp ${data.progress.peer_submitted}/${data.progress.peer_assigned}` : undefined}>
                  <DataTable columns={cols} rows={data.reviews} rowKey={(r) => r.review_id} onRowClick={(r) => setF({ emp: r.employment_id })} selected={s ? [s.review_id] : []} caption="Tiến độ đánh giá" mobileCard={(r) => <div className="flex items-start justify-between gap-2"><div><p className="font-semibold text-navy">{r.full_name}</p><p className="text-xs text-muted">{r.employee_code}</p></div><ReviewStatusBadge status={r.status} /></div>} />
                </Card>
              ) : null}
              {data.my_assignments.length ? (
                <Card title="Phần đánh giá được giao cho tôi" icon={<Check className="h-5 w-5" />}>
                  <ul className="divide-y divide-border">
                    {data.my_assignments.map((a) => <li key={a.assignment_id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"><span><b>{ROLE[a.reviewer_role]}</b> · {a.employee_code} {a.full_name} · hạn {date(a.due_date)}</span>{a.status === "submitted" ? <StatusBadge tone="success">Đã gửi (đã khoá)</StatusBadge> : <StatusBadge tone="pending">Chờ gửi</StatusBadge>}</li>)}
                  </ul>
                </Card>
              ) : null}
            </>
          )
        }
      </ApiState>
      <RuleNotice title="Quy tắc">Không hứa ẩn danh tuyệt đối; nhóm nhỏ không hiển thị chi tiết dễ nhận diện; xuất tệp không vượt ngưỡng nhóm nhỏ.</RuleNotice>
      {d?.rubric ? <SubmitReview open={openSubmit} onClose={() => setOpenSubmit(false)} assignments={pending} criteria={d.rubric.criteria} onDone={() => { setOpenSubmit(false); state.reload(); }} /> : null}
      <CycleDialog open={openCycle} onClose={() => setOpenCycle(false)} cycles={d?.cycles ?? []} rubricId={d?.rubric?.id ?? "rb_core_2026"} onDone={() => { setOpenCycle(false); state.reload(); }} />
    </div>
  );
}

function StepBox({ done, current, title, text }: { done: boolean; current?: boolean; title: string; text: string }) {
  return (
    <div className={cn("rounded-lg border p-3 text-center", done ? "border-success/30 bg-success-soft" : current ? "border-primary/40 bg-primary-soft" : "border-border bg-subtle")}>
      <p className="font-bold text-navy">{title}</p>
      <p className={cn("text-sm", done ? "text-success" : current ? "text-primary" : "text-muted")}>{text}</p>
    </div>
  );
}

function SubmitReview({ open, onClose, assignments, criteria, onDone }: { open: boolean; onClose: () => void; assignments: Resp["my_assignments"]; criteria: Criterion[]; onDone: () => void }) {
  const toast = useToast();
  const [asg, setAsg] = React.useState("");
  const [vals, setVals] = React.useState<Record<string, string>>({});
  const [ev, setEv] = React.useState<Record<string, string>>({});
  const [why, setWhy] = React.useState<Record<string, string>>({});
  const [overall, setOverall] = React.useState("");
  const [comment, setComment] = React.useState("");
  const [confirm, setConfirm] = React.useState(false);
  React.useEffect(() => { if (open) { setAsg(assignments[0]?.assignment_id ?? ""); setVals({}); setEv({}); setWhy({}); setOverall(""); setComment(""); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const a = assignments.find((x) => x.assignment_id === asg);
  const isMgr = a?.reviewer_role === "manager";
  const act = useAction(async (key: string) => api.post("/reviews", { assignment_id: asg, ratings: criteria.map((c) => ({ criterion: c.code, rating: vals[c.code] ? Number(vals[c.code]) : null, evidence: ev[c.code] || null, missing_reason: vals[c.code] ? null : why[c.code] || null })), overall_rating: isMgr ? overall || null : null, comment: comment || null }, key));
  const missing = criteria.filter((c) => !vals[c.code] && !(why[c.code] ?? "").trim());
  return (
    <>
      <Modal open={open} onClose={onClose} title="Gửi đánh giá" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" disabledReason={!a ? "Chọn phần đánh giá" : missing.length ? "Chấm đủ tiêu chí hoặc ghi lý do bỏ trống" : isMgr && !overall ? "Quản lý cần đề xuất điểm tổng" : null} onClick={() => setConfirm(true)}>Tiếp tục</Button></>}>
        <div className="space-y-3">
          <Field label="Phần đánh giá" htmlFor="rv-asg"><Select id="rv-asg" value={asg} onChange={(e) => setAsg(e.target.value)}>{assignments.map((x) => <option key={x.assignment_id} value={x.assignment_id}>{ROLE[x.reviewer_role]} · {x.employee_code} {x.full_name}</option>)}</Select></Field>
          {a?.reviewer_role === "peer" ? <p className="rounded-md bg-subtle p-2 text-xs text-muted">Phản hồi đồng nghiệp chỉ hiển thị dạng tổng hợp khi đủ ngưỡng. Hệ thống không cam kết ẩn danh tuyệt đối: nội dung tự do có thể giúp nhận diện người viết.</p> : null}
          {criteria.map((c) => (
            <div key={c.code} className="grid grid-cols-1 gap-2 rounded-md border border-border p-3 sm:grid-cols-4">
              <div className="sm:col-span-1"><p className="text-sm font-semibold text-navy">{c.name}</p><p className="text-xs text-muted">{c.description}</p></div>
              <Field label="Điểm (1-5)" htmlFor={`rv-${c.code}`}><Select id={`rv-${c.code}`} value={vals[c.code] ?? ""} onChange={(e) => setVals((s) => ({ ...s, [c.code]: e.target.value }))}><option value="">Bỏ trống</option>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}</Select></Field>
              {vals[c.code] ? <Field label="Minh chứng" htmlFor={`rv-ev-${c.code}`} className="sm:col-span-2"><Input id={`rv-ev-${c.code}`} value={ev[c.code] ?? ""} onChange={(e) => setEv((s) => ({ ...s, [c.code]: e.target.value }))} /></Field> : <Field label="Lý do bỏ trống (không thay bằng 0)" htmlFor={`rv-why-${c.code}`} className="sm:col-span-2"><Input id={`rv-why-${c.code}`} value={why[c.code] ?? ""} onChange={(e) => setWhy((s) => ({ ...s, [c.code]: e.target.value }))} /></Field>}
            </div>
          ))}
          {isMgr ? <Field label="Điểm tổng đề xuất (1 đến 5, người chịu trách nhiệm)" htmlFor="rv-overall"><Input id="rv-overall" inputMode="decimal" value={overall} onChange={(e) => setOverall(e.target.value.trim())} /></Field> : null}
          <Field label="Nhận xét" htmlFor="rv-comment"><Textarea id="rv-comment" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} /></Field>
          {act.error ? <p className="text-sm text-danger" role="alert">{errorText(act.error)}</p> : null}
        </div>
      </Modal>
      <ConfirmDialog open={confirm} onClose={() => setConfirm(false)} title="Gửi và khoá phản hồi" confirmLabel="Gửi đánh giá" loading={act.pending} description="Sau khi gửi, phản hồi bị khoá và không sửa được. Kiểm tra lại điểm và minh chứng trước khi gửi." onConfirm={async () => { const r = await act.run(); setConfirm(false); if (r) { toast.push({ tone: "success", title: "Đã gửi đánh giá", detail: "Phản hồi đã được khoá phiên bản" }); onDone(); } }} />
    </>
  );
}

function CycleDialog({ open, onClose, cycles, rubricId, onDone }: { open: boolean; onClose: () => void; cycles: Cycle[]; rubricId: string; onDone: () => void }) {
  const toast = useToast();
  const draft = cycles.find((c) => c.status === "draft") ?? null;
  const ref = useApi<{ units: { id: string; name: string }[] }>(open ? "/reference" : null);
  const [v, setV] = React.useState({ code: "REV-2027-H1", name: "Đánh giá định kỳ 2027 H1", period_from: "2027-01-01", period_to: "2027-06-30", open_date: "2027-06-01", close_date: "2027-06-30", peer_threshold: "5", min_tenure_days: "90", unit: "u_mkt" });
  const create = useAction(async (key: string) => api.post<{ id: string }>("/review-cycles", { code: v.code, name: v.name, period_from: v.period_from, period_to: v.period_to, open_date: v.open_date, close_date: v.close_date, rubric_id: rubricId, peer_threshold: Number(v.peer_threshold), eligibility: { unit_ids: [v.unit], min_tenure_days: Number(v.min_tenure_days) } }, key));
  const openAct = useAction(async (key: string, c: Cycle) => api.post<{ reviews_created: number; without_manager: number }>(`/review-cycles/${c.id}/open`, { expected_version: c.version }, key));
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV((s) => ({ ...s, [k]: e.target.value }));
  return (
    <Modal open={open} onClose={onClose} title={draft ? `Mở chu kỳ: ${draft.name}` : "Tạo chu kỳ đánh giá (nháp)"} size="lg" footer={<><Button onClick={onClose}>Huỷ</Button>{draft ? <Button variant="primary" icon={<Play className="h-4 w-4" />} loading={openAct.pending} onClick={async () => { const r = await openAct.run(draft); if (r) { toast.push({ tone: "success", title: "Đã mở chu kỳ", detail: `${r.data.reviews_created} hồ sơ, ${r.data.without_manager} người chưa có quản lý trực tiếp` }); onDone(); } }}>Mở chu kỳ và phân công</Button> : <Button variant="primary" loading={create.pending} onClick={async () => { const r = await create.run(); if (r) { toast.push({ tone: "success", title: "Đã tạo chu kỳ nháp", detail: "Bấm Mở chu kỳ lần nữa để phân công" }); onDone(); } }}>Tạo chu kỳ nháp</Button>}</>}>
      {draft ? (
        <div className="space-y-2 text-sm"><p>{draft.name} · {date(draft.period_from)} đến {date(draft.period_to)} · ngưỡng đồng nghiệp {draft.peer_threshold}</p><p className="text-muted">Mở chu kỳ tạo hồ sơ và phân công tự đánh giá, quản lý trực tiếp cho người đủ điều kiện (thâm niên tối thiểu, trạng thái đang làm).</p></div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Mã chu kỳ" htmlFor="cy-code"><Input id="cy-code" value={v.code} onChange={set("code")} /></Field>
          <Field label="Tên chu kỳ" htmlFor="cy-name"><Input id="cy-name" value={v.name} onChange={set("name")} /></Field>
          <Field label="Kỳ từ" htmlFor="cy-pf"><Input id="cy-pf" type="date" value={v.period_from} onChange={set("period_from")} /></Field>
          <Field label="Kỳ đến" htmlFor="cy-pt"><Input id="cy-pt" type="date" value={v.period_to} onChange={set("period_to")} /></Field>
          <Field label="Mở nhận phản hồi" htmlFor="cy-od"><Input id="cy-od" type="date" value={v.open_date} onChange={set("open_date")} /></Field>
          <Field label="Đóng nhận phản hồi" htmlFor="cy-cd"><Input id="cy-cd" type="date" value={v.close_date} onChange={set("close_date")} /></Field>
          <Field label="Ngưỡng đồng nghiệp tối thiểu" htmlFor="cy-th" hint="Không thấp hơn ngưỡng riêng tư của doanh nghiệp"><Input id="cy-th" type="number" min={1} value={v.peer_threshold} onChange={set("peer_threshold")} /></Field>
          <Field label="Thâm niên tối thiểu (ngày)" htmlFor="cy-ten"><Input id="cy-ten" type="number" min={0} value={v.min_tenure_days} onChange={set("min_tenure_days")} /></Field>
          <Field label="Đơn vị đủ điều kiện" htmlFor="cy-unit" className="sm:col-span-2"><Select id="cy-unit" value={v.unit} onChange={set("unit")}>{(ref.data?.units ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>
          {create.error ? <p className="text-sm text-danger sm:col-span-2" role="alert">{errorText(create.error)}</p> : null}
        </div>
      )}
    </Modal>
  );
}
