"use client";
/**
 * S36 Hiệu chỉnh đánh giá và phản hồi: so sánh trong cùng nhóm nghề, phân phối mô tả (không ép đường cong chuẩn),
 * đổi điểm bắt buộc lý do + bằng chứng và qua phê duyệt, điểm cuối có người chịu trách nhiệm; khiếu nại giữ lịch sử.
 */
import * as React from "react";
import { BadgeCheck, CheckCircle2, Download, Eye, FileWarning, Gavel, PenLine, Scale, Search, Upload, Users, XCircle } from "lucide-react";
import { AuditTimeline, Button, Card, EmptyState, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, useToast, cn } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ApprovalDialog } from "@/components/common";
import { api, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { dateTime, number } from "@/lib/format";
import { ConflictBanner, LabeledSelect, ReviewStatusBadge, RuleNotice, errorText, fmtRating, pctOf } from "./g6-shared";
import { EvidenceDialog } from "./g6-checkins";

interface Ev { id: string; title: string; kind?: string; source?: string; status?: string; created_at?: string | null }
interface Decision { id: string; from_rating: string | null; to_rating: string; reason: string; state: string; factors: string[]; proposed_by_name: string; decided_by_name: string | null; created_at: string | null; decided_at: string | null; evidence: Ev[] }
interface Row { review_id: string; employment_id: string; employee_code: string | null; full_name: string | null; unit_name: string | null; position_title: string | null; job_family: string | null; status: string; version: number; proposed_rating: string | null; calibrated_rating: string | null; final_rating: string | null; current_rating: string | null; group_mean: string | null; deviation: string | null; evidence_coverage: string | null; final_reviewer_name: string | null; final_reason: string | null; finalized_at: string | null; decisions: Decision[]; appeal_state: string | null; employee_evidence: Ev[] }
interface Appeal { id: string; review_id: string; employment_id: string; employee_code: string | null; full_name: string | null; reason: string; state: string; rating_at_appeal: string | null; outcome: string | null; rating_after: string | null; resolution: string | null; resolved_at: string | null; request_note: string | null; created_at: string | null; version: number; evidence: Ev[]; evidence_complete: boolean; injection_flag: boolean }
interface Resp { cycles: { id: string; name: string }[]; cycle: { id: string; name: string } | null; job_families: string[]; job_family: string | null; rows: Row[]; distribution: { key: string; label: string; count: number }[]; distribution_note: string; coverage: { full: number; partial: number; insufficient: number; unknown: number } | null; appeals: Appeal[]; can_decide: boolean }
interface MyAppeals { items: Appeal[]; my_review: { review_id: string; status: string; version: number; final_rating: string | null; final_reason: string | null; can_appeal: boolean } | null }
interface PendingApproval { id: string; kind: string; subject_id: string; subject_hash: string; title: string; summary: string | null; requested_for_employment_id: string | null; can_decide: boolean; cannot_reason: string | null }

const APPEAL_STATE: Record<string, { tone: "warning" | "info" | "success" | "neutral"; label: string }> = { open: { tone: "warning", label: "Cần xem xét" }, evidence_requested: { tone: "info", label: "Chờ bổ sung bằng chứng" }, resolved: { tone: "success", label: "Đã xử lý" }, withdrawn: { tone: "neutral", label: "Đã rút" } };

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function G6Calibration() {
  const { can, canAny } = useSession();
  const toast = useToast();
  const [f, setF] = useUrlState({ cycle: "", family: "", unit: "" });
  const [stage, setStage] = React.useState({ cycle: f.cycle, family: f.family, unit: f.unit });
  const committee = canAny("calibration.decide", "review.manage");
  const qs = [f.cycle && `cycle_id=${f.cycle}`, f.family && `job_family=${encodeURIComponent(f.family)}`, f.unit && `unit_id=${f.unit}`].filter(Boolean).join("&");
  const state = useApi<Resp>(`/calibrations${qs ? `?${qs}` : ""}`);
  const mine = useApi<MyAppeals>("/performance-appeals");
  const pend = useApi<PendingApproval[]>(can("approval.read") ? "/performance-approvals?kind=calibration" : null);
  const ref = useApi<{ units: { id: string; name: string }[] }>(committee ? "/reference" : null);
  const [sel, setSel] = React.useState<string | null>(null);
  const [appealSel, setAppealSel] = React.useState<string | null>(null);
  const [openEv, setOpenEv] = React.useState<Row | null>(null);
  const [openPropose, setOpenPropose] = React.useState(false);
  const [openFinal, setOpenFinal] = React.useState(false);
  const [decide, setDecide] = React.useState<PendingApproval | null>(null);
  const [conflict, setConflict] = React.useState<ApiError | null>(null);
  const reload = () => { state.reload(); mine.reload(); pend.reload(); };
  const d = state.data;
  const row = d?.rows.find((r) => r.review_id === sel) ?? d?.rows[0] ?? null;
  const appeal = d?.appeals.find((a) => a.id === appealSel) ?? d?.appeals.find((a) => a.state !== "resolved") ?? null;
  React.useEffect(() => setStage({ cycle: f.cycle, family: f.family || d?.job_family || "", unit: f.unit }), [d?.job_family]); // eslint-disable-line react-hooks/exhaustive-deps
  const decideAct = useAction(async (key: string, a: PendingApproval, body: { decision: "approved" | "rejected"; reason: string; expected_subject_hash: string }) => api.post(`/performance-approvals/${a.id}/decisions`, { decision: body.decision, reason: body.reason || undefined, expected_subject_hash: body.expected_subject_hash }, key).catch((e: ApiError) => { if (e.code === "APPROVAL_STALE") setConflict(e); throw e; }));
  const units = [...new Set((d?.rows ?? []).map((r) => r.unit_name).filter(Boolean))] as string[];

  const exportCsv = () => {
    if (!d) return;
    const head = ["Mã NV", "Họ tên", "Đơn vị", "Nhóm nghề", "Trạng thái", "Điểm đề xuất", "Điểm sau hiệu chỉnh", "Điểm cuối", "TB nhóm", "Độ lệch", "Độ phủ bằng chứng"];
    const lines = [head.map(csvCell).join(","), ...d.rows.map((r) => [r.employee_code, r.full_name, r.unit_name, r.job_family, r.status, r.proposed_rating, r.calibrated_rating, r.final_rating, r.group_mean, r.deviation, r.evidence_coverage].map(csvCell).join(","))];
    const url = URL.createObjectURL(new Blob([`﻿${lines.join("\n")}`], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `hieu-chinh-${d.job_family ?? "nhom"}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.push({ tone: "info", title: "Đã xuất bảng hiệu chỉnh trong phạm vi", detail: "Chỉ gồm dữ liệu bạn đang được xem; không có thuộc tính nhạy cảm" });
  };

  const maxBin = Math.max(1, ...(d?.distribution ?? []).map((b) => b.count));

  return (
    <div className="space-y-5">
      <PageHeader title="Hiệu chỉnh đánh giá và phản hồi" subtitle="So sánh trong nhóm vai trò phù hợp, kiểm tra bằng chứng và xử lý khiếu nại." />
      {committee ? (
        <div className="grid grid-cols-1 items-end gap-3 rounded-lg border border-border bg-surface p-4 shadow-card sm:grid-cols-2 xl:grid-cols-5">
          <LabeledSelect label="Chu kỳ đánh giá" value={stage.cycle || d?.cycle?.id || ""} onChange={(v) => setStage((s) => ({ ...s, cycle: v }))} options={(d?.cycles ?? []).map((c) => ({ value: c.id, label: c.name }))} />
          <LabeledSelect label="Nhóm vai trò (job family)" value={stage.family || d?.job_family || ""} onChange={(v) => setStage((s) => ({ ...s, family: v }))} options={(d?.job_families ?? []).length ? d!.job_families.map((j) => ({ value: j, label: j })) : [{ value: "", label: "Chưa có nhóm" }]} />
          <LabeledSelect label="Đơn vị" value={stage.unit} onChange={(v) => setStage((s) => ({ ...s, unit: v }))} options={[{ value: "", label: "Tất cả đơn vị" }, ...(ref.data?.units ?? []).map((u) => ({ value: u.id, label: u.name }))]} />
          <div className="text-xs font-semibold text-muted">Cấp bậc<div className="mt-1 flex h-10 items-center rounded-md border border-border bg-subtle px-3 text-sm font-normal text-navy">Cùng vị trí trong nhóm nghề</div></div>
          <Button variant="primary" icon={<Search className="h-4 w-4" />} onClick={() => { setF({ cycle: stage.cycle || null, family: stage.family || null, unit: stage.unit || null }); setSel(null); }}>Áp dụng</Button>
        </div>
      ) : null}
      <RuleNotice title="Lưu ý quy tắc">Không ép phân phối điểm; AI không tự xếp loại sa thải hoặc suy diễn thuộc tính nhạy cảm (tuổi, giới tính, sức khoẻ, thai sản, công đoàn); nghỉ hợp lệ không là điểm bất lợi.</RuleNotice>
      <ConflictBanner error={conflict} onReload={() => { setConflict(null); reload(); }} />
      <MetaBar meta={state.meta} onRefresh={reload} />

      {!committee ? (
        <ApiState state={mine}>
          {(m) => <EmployeeAppealView data={m} onChanged={reload} />}
        </ApiState>
      ) : (
        <ApiState state={state}>
          {(data) => (
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
              <div className="space-y-5 xl:col-span-2">
                <Card title="Hiệu chỉnh trong nhóm vai trò" icon={<Users className="h-5 w-5" />} subtitle={`Nhóm: ${data.job_family ?? "N/A"} · ${data.rows.length} nhân sự · ${units.join(", ")}`} actions={<Button size="sm" icon={<Download className="h-4 w-4" />} onClick={exportCsv} disabledReason={!can("report.export") ? "Bạn không có quyền xuất báo cáo" : !data.rows.length ? "Không có dữ liệu" : null}>Xuất báo cáo</Button>}>
                  {data.rows.length ? (
                    <div className="overflow-x-auto rounded-lg border border-border">
                      <table className="w-full min-w-[760px] text-sm">
                        <caption className="sr-only">Bảng hiệu chỉnh trong nhóm vai trò</caption>
                        <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2.5">#</th><th className="px-3 py-2.5">Nhân sự</th><th className="px-3 py-2.5">Đơn vị</th><th className="px-3 py-2.5 text-center">Điểm hiện tại</th><th className="px-3 py-2.5 text-center">Điểm so sánh (TB nhóm)</th><th className="px-3 py-2.5 text-center">Độ lệch</th><th className="px-3 py-2.5 text-center">Độ phủ bằng chứng</th><th className="px-3 py-2.5">Trạng thái</th><th className="px-3 py-2.5">Hành động</th></tr></thead>
                        <tbody>
                          {data.rows.map((r, i) => (
                            <tr key={r.review_id} onClick={() => setSel(r.review_id)} className={cn("cursor-pointer border-t border-border", row?.review_id === r.review_id ? "bg-primary-soft/60" : "hover:bg-primary-soft/30")}>
                              <td className="px-3 py-2.5 text-muted">{i + 1}</td>
                              <td className="px-3 py-2.5"><span className="block font-semibold text-navy">{r.full_name}</span><span className="text-xs text-muted">{r.employee_code}</span></td>
                              <td className="px-3 py-2.5">{r.unit_name}</td>
                              <td className="px-3 py-2.5 text-center"><span className="rounded bg-primary-soft px-2 py-1 font-bold tabular-nums text-primary">{fmtRating(r.current_rating)}</span></td>
                              <td className="px-3 py-2.5 text-center tabular-nums">{fmtRating(r.group_mean)}</td>
                              <td className={cn("px-3 py-2.5 text-center font-semibold tabular-nums", r.deviation && Number(r.deviation) < 0 ? "text-danger" : "text-success")}>{r.deviation === null ? "N/A" : `${Number(r.deviation) > 0 ? "+" : ""}${number(Number(r.deviation), 2)}`}</td>
                              <td className="px-3 py-2.5 text-center">{r.evidence_coverage === null ? <span className="text-xs text-muted">N/A</span> : <span className={cn("inline-flex items-center gap-1 font-semibold", Number(r.evidence_coverage) >= 1 ? "text-success" : "text-warning")}>{pctOf(r.evidence_coverage)}{Number(r.evidence_coverage) >= 1 ? <CheckCircle2 className="h-4 w-4" aria-hidden /> : <FileWarning className="h-4 w-4" aria-hidden />}</span>}</td>
                              <td className="px-3 py-2.5"><ReviewStatusBadge status={r.status} /></td>
                              <td className="px-3 py-2.5"><Button size="sm" variant="secondary" icon={<Eye className="h-4 w-4" />} onClick={(e) => { e.stopPropagation(); setOpenEv(r); }}>Xem bằng chứng</Button></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <EmptyState title="Không có hồ sơ cần hiệu chỉnh trong phạm vi" description="Hồ sơ xuất hiện khi quản lý đã gửi đánh giá." />
                  )}
                </Card>
                <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                  <Card title="Phân phối điểm trong nhóm" icon={<Scale className="h-5 w-5" />} subtitle={`Nhóm: ${data.job_family ?? "N/A"} · thang 5`}>
                    <div role="img" aria-label={`Phân phối điểm: ${data.distribution.map((b) => `${b.label}: ${b.count} người`).join(", ")}`} className="flex h-44 items-end gap-3 border-b border-l border-border px-2 pt-4">
                      {data.distribution.map((b) => (
                        <div key={b.key} className="flex flex-1 flex-col items-center justify-end gap-1">
                          <span className="text-xs font-bold tabular-nums text-navy">{b.count}</span>
                          <div className="w-full rounded-t bg-primary" style={{ height: `${(b.count / maxBin) * 110}px`, minHeight: b.count ? 4 : 0 }} />
                        </div>
                      ))}
                    </div>
                    <div className="mt-1 flex gap-3 px-2">{data.distribution.map((b) => <span key={b.key} className="flex-1 text-center text-[11px] text-muted">{b.label}</span>)}</div>
                    <p className="mt-2 text-xs text-muted">{data.distribution_note}.</p>
                  </Card>
                  <Card title="Độ phủ bằng chứng" icon={<FileWarning className="h-5 w-5" />}>
                    {data.coverage ? (
                      <ul className="space-y-2 text-sm">
                        <li className="flex items-center justify-between rounded-lg border border-success/30 bg-success-soft p-3"><span className="flex items-center gap-2"><CheckCircle2 className="h-5 w-5 text-success" aria-hidden />Đầy đủ (100%)</span><b>{data.coverage.full} nhân sự</b></li>
                        <li className="flex items-center justify-between rounded-lg border border-warning/30 bg-warning-soft p-3"><span className="flex items-center gap-2"><FileWarning className="h-5 w-5 text-warning" aria-hidden />Một phần (60% đến 99%)</span><b>{data.coverage.partial} nhân sự</b></li>
                        <li className="flex items-center justify-between rounded-lg border border-danger/30 bg-danger-soft p-3"><span className="flex items-center gap-2"><XCircle className="h-5 w-5 text-danger" aria-hidden />Chưa đủ (dưới 60%)</span><b>{data.coverage.insufficient} nhân sự</b></li>
                        {data.coverage.unknown ? <li className="text-xs text-muted">{data.coverage.unknown} hồ sơ chưa có đánh giá của quản lý</li> : null}
                      </ul>
                    ) : null}
                  </Card>
                </div>
                {row ? (
                  <Card title={`Hồ sơ đang chọn: ${row.full_name}`} icon={<PenLine className="h-5 w-5" />} subtitle={`${row.employee_code} · ${row.position_title ?? ""} · phiên bản v${row.version}`} actions={<>
                    {(pend.data ?? []).filter((p) => p.requested_for_employment_id === row.employment_id).map((p) => <Button key={p.id} size="sm" variant="primary" icon={<BadgeCheck className="h-4 w-4" />} onClick={() => setDecide(p)} disabledReason={p.can_decide ? null : p.cannot_reason ?? "Bạn không phải người duyệt"}>Duyệt hiệu chỉnh</Button>)}
                    <Button size="sm" icon={<PenLine className="h-4 w-4" />} onClick={() => setOpenPropose(true)} disabledReason={!data.can_decide ? "Chỉ hội đồng hiệu chỉnh đề xuất" : !["submitted", "calibrated"].includes(row.status) ? "Hồ sơ đã chốt; thay đổi qua khiếu nại" : row.decisions.some((x) => x.state === "proposed") ? "Đã có đề xuất đang chờ duyệt" : null}>Đề xuất hiệu chỉnh</Button>
                    <Button size="sm" variant="primary" icon={<Gavel className="h-4 w-4" />} onClick={() => setOpenFinal(true)} disabledReason={!data.can_decide ? "Chỉ hội đồng hiệu chỉnh chốt điểm" : !["submitted", "calibrated"].includes(row.status) ? "Hồ sơ không ở trạng thái chờ chốt" : row.decisions.some((x) => x.state === "proposed") ? "Chờ duyệt đề xuất hiệu chỉnh trước" : null}>Chốt có lý do</Button>
                  </>}>
                    <dl className="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
                      <div><dt className="text-xs text-muted">Điểm đề xuất (quản lý)</dt><dd className="font-bold">{fmtRating(row.proposed_rating)}</dd></div>
                      <div><dt className="text-xs text-muted">Điểm sau hiệu chỉnh</dt><dd className="font-bold">{row.calibrated_rating ? fmtRating(row.calibrated_rating) : "Chưa hiệu chỉnh"}</dd></div>
                      <div><dt className="text-xs text-muted">Điểm cuối</dt><dd className="font-bold">{row.final_rating ? fmtRating(row.final_rating) : "Chưa chốt"}</dd></div>
                      <div><dt className="text-xs text-muted">Người chịu trách nhiệm</dt><dd className="font-bold">{row.final_reviewer_name ?? "Chưa có"}</dd></div>
                    </dl>
                    {row.final_reason ? <p className="mt-2 rounded-md bg-subtle p-2 text-xs">Lý do chốt: {row.final_reason}</p> : null}
                    {row.decisions.length ? <div className="mt-4"><p className="mb-2 text-sm font-bold text-navy">Lịch sử hiệu chỉnh</p><AuditTimeline items={row.decisions.map((x) => ({ at: dateTime(x.decided_at ?? x.created_at), actor: x.proposed_by_name, title: `${fmtRating(x.from_rating)} → ${fmtRating(x.to_rating)} · ${x.state === "applied" ? "đã áp dụng" : x.state === "proposed" ? "chờ duyệt" : x.state === "rejected" ? "bị từ chối" : x.state}`, detail: `${x.reason}${x.evidence.length ? ` · Bằng chứng: ${x.evidence.map((e) => e.title).join("; ")}` : ""}${x.decided_by_name ? ` · Duyệt: ${x.decided_by_name}` : ""}`, tone: x.state === "applied" ? "success" : x.state === "rejected" ? "danger" : "warning" }))} /></div> : <p className="mt-3 text-xs text-muted">Chưa có hiệu chỉnh.</p>}
                  </Card>
                ) : null}
              </div>
              <AppealPanel data={data} appeal={appeal} onSelect={setAppealSel} onChanged={reload} onConflict={setConflict} onViewEvidence={() => { const r = data.rows.find((x) => x.review_id === appeal?.review_id); if (r) setOpenEv(r); }} />
            </div>
          )}
        </ApiState>
      )}

      <Modal open={Boolean(openEv)} onClose={() => setOpenEv(null)} title={`Bằng chứng: ${openEv?.full_name ?? ""}`} size="md">
        {openEv ? (
          <div className="space-y-3 text-sm">
            <p>Độ phủ minh chứng trong đánh giá của quản lý: <b>{pctOf(openEv.evidence_coverage)}</b></p>
            {openEv.employee_evidence.length ? <ul className="space-y-2">{openEv.employee_evidence.map((e) => <li key={e.id} className="rounded-md border border-border p-2"><p className="font-semibold text-navy">{e.title}</p><p className="text-xs text-muted">{e.source} · {e.status === "verified" ? "đã xác thực" : e.status === "missing" ? "thiếu" : "chờ xác minh"} · {dateTime(e.created_at)}</p></li>)}</ul> : <p className="text-muted">Chưa có bằng chứng tải lên cho hồ sơ này.</p>}
          </div>
        ) : null}
      </Modal>
      {row ? <ProposeDialog open={openPropose} onClose={() => setOpenPropose(false)} row={row} onDone={() => { setOpenPropose(false); reload(); }} onConflict={setConflict} /> : null}
      {row ? <FinalizeDialog open={openFinal} onClose={() => setOpenFinal(false)} row={row} onDone={() => { setOpenFinal(false); reload(); }} onConflict={setConflict} /> : null}
      {decide ? <ApprovalDialog open onClose={() => setDecide(null)} pending={decideAct.pending} allowApprove={decide.can_decide} approveDisabledReason={decide.cannot_reason} subject={{ title: decide.title, target: row?.full_name ?? decide.subject_id, version: row?.version ?? 1, hash: decide.subject_hash, before: <span>{fmtRating(row?.current_rating)}</span>, after: <span>{decide.title.split(":").pop()}</span>, evidence: decide.summary ? <p>Lý do: {decide.summary}</p> : undefined }} onDecide={async (b) => { const r = await decideAct.run(decide, b); setDecide(null); if (r) { toast.push({ tone: "success", title: b.decision === "approved" ? "Đã duyệt hiệu chỉnh" : "Đã từ chối hiệu chỉnh" }); reload(); } }} /> : null}
    </div>
  );
}

function AppealPanel({ data, appeal, onSelect, onChanged, onConflict, onViewEvidence }: { data: Resp; appeal: Appeal | null; onSelect: (id: string) => void; onChanged: () => void; onConflict: (e: ApiError) => void; onViewEvidence: () => void }) {
  const toast = useToast();
  const [outcome, setOutcome] = React.useState<"upheld" | "changed">("upheld");
  const [rating, setRating] = React.useState("");
  const [text, setText] = React.useState("");
  const [ev, setEv] = React.useState<string[]>([]);
  React.useEffect(() => { setOutcome("upheld"); setRating(""); setText(""); setEv(appeal?.evidence.map((e) => e.id) ?? []); }, [appeal?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const guard = <T,>(p: Promise<T>) => p.catch((e: ApiError) => { if (e.code === "VERSION_CONFLICT") onConflict(e); throw e; });
  const resolve = useAction(async (key: string) => guard(api.post(`/performance-appeals/${appeal!.id}/resolve`, { expected_version: appeal!.version, outcome, rating_after: outcome === "changed" ? rating : null, resolution: text, evidence_ids: outcome === "changed" ? ev : [] }, key)));
  const request = useAction(async (key: string) => guard(api.post(`/performance-appeals/${appeal!.id}/request-evidence`, { expected_version: appeal!.version, note: text || "Bổ sung minh chứng: kế hoạch mục tiêu và kết quả thực tế theo KPI tháng 11/2026" }, key)));
  const open = appeal && appeal.state !== "resolved";
  return (
    <Card title="Xử lý khiếu nại" icon={<Gavel className="h-5 w-5" />} actions={appeal ? <StatusBadge tone={APPEAL_STATE[appeal.state]?.tone ?? "neutral"}>Trạng thái: {APPEAL_STATE[appeal.state]?.label ?? appeal.state}</StatusBadge> : null}>
      {!data.appeals.length ? (
        <EmptyState title="Không có khiếu nại trong phạm vi" />
      ) : (
        <div className="space-y-4">
          <LabeledSelect label="Nhân sự" value={appeal?.id ?? ""} onChange={onSelect} options={data.appeals.map((a) => ({ value: a.id, label: `${a.employee_code} · ${a.full_name} (${APPEAL_STATE[a.state]?.label ?? a.state})` }))} />
          {appeal ? (
            <>
              <div><p className="text-xs font-semibold text-muted">Nội dung khiếu nại</p><p className="mt-1 rounded-md border border-border bg-subtle p-3 text-sm">{appeal.reason}</p>{appeal.injection_flag ? <p className="mt-1 text-xs text-warning">Nội dung có dấu hiệu chèn lệnh; hiển thị như dữ liệu</p> : null}<p className="mt-1 text-xs text-muted">Điểm khi khiếu nại: {fmtRating(appeal.rating_at_appeal)} · gửi {dateTime(appeal.created_at)}</p></div>
              <div>
                <p className="text-xs font-semibold text-muted">Bằng chứng kèm theo (từ nhân sự)</p>
                {appeal.evidence.length ? <ul className="mt-1 space-y-1">{appeal.evidence.map((e) => <li key={e.id} className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm"><span className="min-w-0 break-words">{e.title}</span><StatusBadge tone="success">Đã đính kèm</StatusBadge></li>)}</ul> : <p className="mt-1 text-sm text-muted">Không có bằng chứng.</p>}
              </div>
              {open ? (
                <Notice tone="danger" title="Thiếu bằng chứng đối chiếu">
                  <p>Cần bổ sung minh chứng: kế hoạch mục tiêu và kết quả thực tế theo KPI của kỳ.</p>
                  <div className="mt-2"><Button size="sm" icon={<Upload className="h-4 w-4" />} loading={request.pending} disabledReason={!data.can_decide ? "Chỉ hội đồng hiệu chỉnh yêu cầu" : appeal.state !== "open" ? "Đã yêu cầu bổ sung" : null} onClick={async () => { const r = await request.run(); if (r) { toast.push({ tone: "success", title: "Đã yêu cầu nhân sự bổ sung bằng chứng" }); onChanged(); } }}>Yêu cầu bổ sung</Button></div>
                </Notice>
              ) : (
                <Notice tone="success" title={`Đã xử lý: ${appeal.outcome === "changed" ? `đổi điểm ${fmtRating(appeal.rating_at_appeal)} → ${fmtRating(appeal.rating_after)}` : "giữ nguyên điểm"}`}>{appeal.resolution}</Notice>
              )}
              {open ? (
                <>
                  <Field label="Quyết định xử lý" htmlFor="ap-out" required><Select id="ap-out" value={outcome} onChange={(e) => setOutcome(e.target.value as typeof outcome)}><option value="upheld">Giữ nguyên điểm, chốt có lý do</option><option value="changed">Thay đổi điểm (cần bằng chứng)</option></Select></Field>
                  {outcome === "changed" ? (
                    <>
                      <Field label="Điểm mới (1 đến 5)" htmlFor="ap-rating"><Input id="ap-rating" inputMode="decimal" value={rating} onChange={(e) => setRating(e.target.value.trim())} /></Field>
                      <fieldset><legend className="mb-1 text-sm font-semibold text-navy">Bằng chứng căn cứ</legend>{appeal.evidence.map((e) => <label key={e.id} className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-[var(--color-primary)]" checked={ev.includes(e.id)} onChange={() => setEv((s) => (s.includes(e.id) ? s.filter((x) => x !== e.id) : [...s, e.id]))} />{e.title}</label>)}</fieldset>
                    </>
                  ) : null}
                  <Field label="Lý do của người xem xét (bắt buộc)" htmlFor="ap-text" required hint={`${text.length} / 3000`}><Textarea id="ap-text" rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder="Nêu căn cứ từ bằng chứng và so sánh trong nhóm" /></Field>
                  {resolve.error ? <p className="text-sm text-danger" role="alert">{errorText(resolve.error)}</p> : null}
                </>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button icon={<Eye className="h-4 w-4" />} onClick={onViewEvidence}>Xem bằng chứng</Button>
                {open ? <Button variant="primary" icon={<CheckCircle2 className="h-4 w-4" />} loading={resolve.pending} disabledReason={!data.can_decide ? "Chỉ hội đồng hiệu chỉnh chốt" : text.trim().length < 10 ? "Nhập lý do tối thiểu 10 ký tự" : outcome === "changed" && (!rating || !ev.length) ? "Đổi điểm cần điểm mới và bằng chứng" : null} onClick={async () => { const r = await resolve.run(); if (r) { toast.push({ tone: "success", title: "Đã chốt xử lý khiếu nại", detail: "Lịch sử khiếu nại được giữ nguyên" }); onChanged(); } }}>Chốt có lý do</Button> : null}
              </div>
            </>
          ) : null}
        </div>
      )}
    </Card>
  );
}

function ProposeDialog({ open, onClose, row, onDone, onConflict }: { open: boolean; onClose: () => void; row: Row; onDone: () => void; onConflict: (e: ApiError) => void }) {
  const toast = useToast();
  const [to, setTo] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [ev, setEv] = React.useState<string[]>([]);
  React.useEffect(() => { if (open) { setTo(row.current_rating ?? ""); setReason(""); setEv([]); } }, [open, row]);
  const changed = to !== "" && row.current_rating !== null && Number(to) !== Number(row.current_rating);
  const act = useAction(async (key: string) => api.post("/calibration-decisions", { review_id: row.review_id, to_rating: to, reason, evidence_ids: ev, factors: ["kpi_scorecard", "manager_evidence"], expected_version: row.version }, key).catch((e: ApiError) => { if (e.code === "VERSION_CONFLICT") { onConflict(e); onClose(); } throw e; }));
  const usable = row.employee_evidence.filter((e) => !["missing", "rejected"].includes(e.status ?? ""));
  return (
    <Modal open={open} onClose={onClose} title={`Đề xuất hiệu chỉnh: ${row.full_name}`} size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={!to ? "Nhập điểm" : reason.trim().length < 10 ? "Lý do tối thiểu 10 ký tự" : changed && !ev.length ? "Thay đổi điểm cần ít nhất một bằng chứng" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã gửi đề xuất hiệu chỉnh", detail: "Chờ người có thẩm quyền khác duyệt" }); onDone(); } }}>Gửi đề xuất</Button></>}>
      <div className="space-y-3">
        <p className="text-sm">Điểm hiện tại {fmtRating(row.current_rating)} · trung bình nhóm {fmtRating(row.group_mean)} · phiên bản v{row.version}</p>
        <Field label="Điểm đề xuất (1 đến 5)" htmlFor="pr-to"><Input id="pr-to" inputMode="decimal" value={to} onChange={(e) => setTo(e.target.value.trim())} /></Field>
        <Field label="Lý do (căn cứ bằng chứng, so sánh trong nhóm)" htmlFor="pr-reason" required><Textarea id="pr-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <fieldset>
          <legend className="mb-1 text-sm font-semibold text-navy">Bằng chứng {changed ? "(bắt buộc khi đổi điểm)" : ""}</legend>
          {usable.length ? usable.map((e) => <label key={e.id} className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 h-4 w-4 accent-[var(--color-primary)]" checked={ev.includes(e.id)} onChange={() => setEv((s) => (s.includes(e.id) ? s.filter((x) => x !== e.id) : [...s, e.id]))} />{e.title}</label>) : <p className="text-xs text-muted">Hồ sơ chưa có bằng chứng hợp lệ; bổ sung ở màn Check-in trước khi đổi điểm.</p>}
        </fieldset>
        <p className="text-xs text-muted">Căn cứ sử dụng: kết quả KPI và bằng chứng của quản lý. Hệ thống chặn thuộc tính nhạy cảm và nghỉ hợp lệ.</p>
        {act.error ? <p className="text-sm text-danger" role="alert">{errorText(act.error)}</p> : null}
      </div>
    </Modal>
  );
}

function FinalizeDialog({ open, onClose, row, onDone, onConflict }: { open: boolean; onClose: () => void; row: Row; onDone: () => void; onConflict: (e: ApiError) => void }) {
  const toast = useToast();
  const [reason, setReason] = React.useState("");
  React.useEffect(() => { if (open) setReason(""); }, [open]);
  const act = useAction(async (key: string) => api.post(`/reviews/${row.review_id}/finalize`, { expected_version: row.version, final_rating: row.current_rating, reason }, key).catch((e: ApiError) => { if (e.code === "VERSION_CONFLICT") { onConflict(e); onClose(); } throw e; }));
  return (
    <Modal open={open} onClose={onClose} title={`Chốt điểm cuối: ${row.full_name}`} size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={reason.trim().length < 10 ? "Lý do tối thiểu 10 ký tự" : !row.current_rating ? "Chưa có điểm đề xuất" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã chốt điểm cuối", detail: "Bạn là người chịu trách nhiệm điểm cuối" }); onDone(); } }}>Chốt điểm {fmtRating(row.current_rating)}</Button></>}>
      <div className="space-y-3">
        <p className="text-sm">Điểm chốt bằng điểm hiện tại {fmtRating(row.current_rating)}. Muốn đổi điểm, gửi đề xuất hiệu chỉnh có lý do và bằng chứng trước.</p>
        <Field label="Lý do của người chịu trách nhiệm" htmlFor="fi-reason" required><Textarea id="fi-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {act.error ? <p className="text-sm text-danger" role="alert">{errorText(act.error)}</p> : null}
      </div>
    </Modal>
  );
}

function EmployeeAppealView({ data, onChanged }: { data: MyAppeals; onChanged: () => void }) {
  const toast = useToast();
  const [reason, setReason] = React.useState("");
  const [openEv, setOpenEv] = React.useState<null | { appealId?: string }>(null);
  const [evIds, setEvIds] = React.useState<string[]>([]);
  const r = data.my_review;
  const appeal = useAction(async (key: string) => api.post("/performance-appeals", { review_id: r!.review_id, reason, evidence_ids: evIds }, key));
  const addEv = useAction(async (key: string, a: Appeal, id: string) => api.post(`/performance-appeals/${a.id}/evidence`, { expected_version: a.version, evidence_ids: [id] }, key));
  const selfEmp = useSession().session?.current?.self?.employment_id ?? "";
  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
      <Card title="Đánh giá của tôi" icon={<Scale className="h-5 w-5" />}>
        {r ? (
          <div className="space-y-3 text-sm">
            <p className="flex items-center gap-2">Trạng thái: <ReviewStatusBadge status={r.status} /></p>
            <p>Điểm cuối: <b>{r.final_rating ? fmtRating(r.final_rating) : "Chưa chốt"}</b></p>
            {r.final_reason ? <p className="rounded-md bg-subtle p-2 text-xs">Lý do chốt: {r.final_reason}</p> : null}
            {r.can_appeal ? (
              <div className="space-y-2 rounded-lg border border-border p-3">
                <Field label="Lý do khiếu nại (tối thiểu 20 ký tự)" htmlFor="my-ap"><Textarea id="my-ap" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
                <p className="text-xs text-muted">{evIds.length} bằng chứng đính kèm</p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" icon={<Upload className="h-4 w-4" />} onClick={() => setOpenEv({})}>Thêm bằng chứng</Button>
                  <Button size="sm" variant="primary" loading={appeal.pending} disabledReason={reason.trim().length < 20 ? "Nêu rõ lý do (tối thiểu 20 ký tự)" : null} onClick={async () => { const x = await appeal.run(); if (x) { toast.push({ tone: "success", title: "Đã gửi khiếu nại", detail: "Khiếu nại được lưu giữ, không thể xoá" }); setReason(""); setEvIds([]); onChanged(); } }}>Gửi khiếu nại</Button>
                </div>
                {appeal.error ? <p className="text-sm text-danger" role="alert">{errorText(appeal.error)}</p> : null}
              </div>
            ) : <p className="text-xs text-muted">{r.status === "finalized" ? "" : "Khiếu nại mở khi đánh giá đã được chốt cuối."}</p>}
          </div>
        ) : <EmptyState title="Bạn chưa có hồ sơ đánh giá" />}
      </Card>
      <Card title="Lịch sử khiếu nại" icon={<Gavel className="h-5 w-5" />}>
        {data.items.length ? (
          <ul className="space-y-3">
            {data.items.map((a) => (
              <li key={a.id} className="rounded-lg border border-border p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2"><StatusBadge tone={APPEAL_STATE[a.state]?.tone ?? "neutral"}>{APPEAL_STATE[a.state]?.label ?? a.state}</StatusBadge><span className="text-xs text-muted">{dateTime(a.created_at)}</span></div>
                <p className="mt-1 break-words">{a.reason}</p>
                <p className="text-xs text-muted">Điểm khi khiếu nại {fmtRating(a.rating_at_appeal)}{a.outcome ? ` · kết quả: ${a.outcome === "changed" ? `đổi thành ${fmtRating(a.rating_after)}` : "giữ nguyên"}` : ""}</p>
                {a.request_note ? <p className="mt-1 rounded bg-warning-soft p-2 text-xs text-warning">Yêu cầu bổ sung: {a.request_note}</p> : null}
                {a.resolution ? <p className="mt-1 rounded bg-subtle p-2 text-xs">Kết luận: {a.resolution}</p> : null}
                {a.state === "evidence_requested" ? <div className="mt-2"><Button size="sm" icon={<Upload className="h-4 w-4" />} loading={addEv.pending} onClick={() => setOpenEv({ appealId: a.id })}>Bổ sung bằng chứng</Button></div> : null}
              </li>
            ))}
          </ul>
        ) : <EmptyState title="Chưa có khiếu nại" />}
      </Card>
      <EvidenceDialog open={Boolean(openEv)} onClose={() => setOpenEv(null)} employmentId={selfEmp} onDone={async (id) => {
        const target = openEv?.appealId ? data.items.find((x) => x.id === openEv.appealId) : null;
        setOpenEv(null);
        if (target) { const x = await addEv.run(target, id); if (x) { toast.push({ tone: "success", title: "Đã bổ sung bằng chứng cho khiếu nại" }); onChanged(); } }
        else setEvIds((s) => [...s, id]);
      }} />
    </div>
  );
}
