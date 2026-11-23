"use client";
/**
 * S28 Phê duyệt và khoá bảng lương: chuỗi duyệt tách C&B → kế toán → người duyệt cuối, phiên bản/hash,
 * tổng, so sánh với phiên bản đã duyệt, cảnh báo đổi tài khoản nhận, blocker. Duyệt và khoá là hai command riêng,
 * cùng bắt buộc xác thực lại. Khoá chỉ lưu snapshot, không có nút chuyển tiền.
 */
import * as React from "react";
import { Eye, Info, Layers, Lock, ShieldCheck, Wallet } from "lucide-react";
import { AuditTimeline, Button, Card, ConfirmDialog, DataTable, Drawer, KeyValue, Notice, Select, StateBadge, StatusBadge, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "./page";
import { ApprovalDialog, Blockers, Money, useStepUp } from "./common";
import { G5Tile, HashText, StepCard, periodText, when } from "./g5-shared";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { money } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Totals { population: number; gross: string | null; withheld: string | null; net: string | null; payable: string | null; employer_cost: string | null; insurance_employee: string | null; pit: string | null }
interface ApprovalData {
  runs: { id: string; title: string; period: string; run_type: string; version: number; status: string }[];
  run: null | {
    id: string; title: string; period: string; run_type: string; version: number; status: string; payment_date: string; run_hash: string | null; beneficiary_hash: string | null; beneficiary_hash_current: string; beneficiary_stale: boolean;
    input_hash: string | null; policy: string; rule_packs: string[]; time_snapshot_id: string | null; time_snapshot_locked: boolean; calc_mode: string; engine_version: string | null; totals: Totals | null; totals_hash: string | null;
    maker: string | null; checker: string | null; approver: string | null; calculated_at: string | null; checked_at: string | null; approved_at: string | null; locked_at: string | null;
  };
  steps: { key: string; label: string; state: string; actor: string | null; at: string | null; due_at?: string | null }[];
  approvals: { id: string; kind: string; title: string; state: string; subject_hash: string; matches_current_hash: boolean; decided_by: string | null; decision: string | null; decided_at: string | null; expires_at: string | null; expired: boolean; still_valid: boolean | null; invalid_reason: string | null; requested_by: string | null; created_at: string }[];
  pending_approval: { id: string; subject_hash: string; beneficiary_hash: string | null; expires_at: string | null; due_at: string | null } | null;
  blockers: { code: string; message: string; severity: string }[];
  approve_blockers: { code: string; message: string }[];
  lock_blockers: { code: string; message: string }[];
  can: { approve: boolean; approve_reason: string | null; lock: boolean; lock_reason: string | null };
  beneficiary_changes: { employment_id: string; employee_code: string | null; full_name: string | null; reason: string }[];
  versions: { id: string; version: number; status: string; run_hash: string | null; totals: Totals | null; calculated_at: string | null; approved_at: string | null; locked_at: string | null; approvals: { kind: string; state: string; decided_by: string | null; decided_at: string | null }[] }[];
  diff_vs_previous: { previous_version: number; rows: { key: string; previous: string | null; current: string | null; delta: string | null }[] } | null;
  issues: { id: string; code: string; message: string; severity: string; status: string; resolution: string | null; employee_code: string | null }[];
  downstream: { obligations: number; obligations_total: string | null; payslips: number; paid: boolean };
}

const DIFF_LABEL: Record<string, string> = { gross: "Tổng lương (gross)", withheld: "Tổng khấu trừ", net: "Thực nhận (net)" };

export function PayrollApprovalView() {
  const [url, setUrl] = useUrlState({ run: "" });
  const state = useApi<ApprovalData>(`/payroll-approval${url.run ? `?run_id=${encodeURIComponent(url.run)}` : ""}`);
  const { can } = useSession();
  const toast = useToast();
  const step = useStepUp();
  const [approveOpen, setApproveOpen] = React.useState(false);
  const [lockOpen, setLockOpen] = React.useState(false);
  const [sampleOpen, setSampleOpen] = React.useState(false);
  const approve = useAction(async (key: string, runId: string, body: Record<string, unknown>) => api.post<{ run: { status: string } }>(`/payroll-runs/${runId}/approve`, body, key));
  const lock = useAction(async (key: string, runId: string, body: Record<string, unknown>) => api.post<{ obligations: { count: number; total: string }; notice: string }>(`/payroll-runs/${runId}/lock`, body, key));

  return (
    <div className="space-y-5">
      <PageHeader
        title="Phê duyệt và khoá bảng lương"
        subtitle="Duyệt kết quả theo đúng phiên bản, tách C&B, kế toán và người được uỷ quyền."
        actions={state.data?.runs.length ? (
          <label className="flex items-center gap-2 text-sm text-muted">
            <span>Kỳ lương</span>
            <Select aria-label="Chọn kỳ lương" value={state.data.run?.id ?? ""} onChange={(e) => setUrl({ run: e.target.value })} className="min-w-[240px]">
              {state.data.runs.map((r) => <option key={r.id} value={r.id}>{r.title} · v{r.version} · {r.status}</option>)}
            </Select>
          </label>
        ) : null}
      />
      <Notice tone="info" title="Quy tắc">Người lập không tự duyệt; thay tài khoản nhận hoặc số tiền sau duyệt phải duyệt lại. Khoá bảng lương không phải đã chi.</Notice>
      <ApiState state={state}>
        {(d) => {
          if (!d.run) return <Notice tone="info" title="Chưa có kỳ lương">Tạo và tính kỳ lương ở màn Kỳ lương trước khi trình duyệt.</Notice>;
          const run = d.run;
          const t = run.totals;
          const pending = d.pending_approval;
          const stale = d.approvals.some((a) => a.kind === "payroll_approve" && (a.state === "invalidated" || a.state === "expired" || (a.state === "pending" && !a.matches_current_hash)));
          const doApprove = (dec: { decision: "approved" | "rejected"; reason: string; expected_subject_hash: string }) =>
            step.ensure(async () => {
              const r = await approve.run(run.id, { expected_run_hash: dec.expected_subject_hash, expected_beneficiary_hash: run.beneficiary_hash ?? "", decision: dec.decision, ...(dec.reason ? { reason: dec.reason } : {}) });
              if (r) {
                toast.push({ tone: "success", title: dec.decision === "approved" ? "Đã duyệt phiên bản" : "Đã từ chối phiên bản", detail: dec.decision === "approved" ? "Bước tiếp theo: khoá bảng lương (chưa chi trả)" : "Bảng lương quay về bước tính/kiểm tra" });
                setApproveOpen(false);
                state.reload();
              } else state.reload();
            });
          const doLock = (reason: string) =>
            step.ensure(async () => {
              const r = await lock.run(run.id, { expected_run_hash: run.run_hash ?? "", ...(reason ? { reason } : {}) });
              setLockOpen(false);
              if (r) toast.push({ tone: "success", title: "Đã khoá bảng lương", detail: `Tạo ${r.data.obligations.count} nghĩa vụ chi trả. Chưa chi: tạo lô ở màn Chi trả.` });
              state.reload();
            });
          return (
            <div className="space-y-5">
              <MetaBar meta={state.meta} onRefresh={state.reload} label="Phiên bản tính đến" />
              <Card title="Quy trình phê duyệt bảng lương" icon={<Layers className="h-5 w-5" />}>
                <ol className="flex flex-col gap-3 lg:flex-row">
                  {d.steps.map((s, i) => <StepCard key={s.key} index={i + 1} label={s.label} state={s.state} actor={s.actor} at={s.at} due={s.due_at ?? null} />)}
                </ol>
              </Card>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <div className="space-y-5 xl:col-span-2">
                  <Card
                    title="Phiên bản đang trình duyệt"
                    subtitle={`${run.title} · Phiên bản v${run.version} · ${periodText(run.period)}`}
                    actions={<StateBadge state={run.status} />}
                  >
                    {stale ? <Notice tone="warning" title="Phê duyệt trước không còn hiệu lực với phiên bản này" className="mb-4">Phiên bản đã thay đổi (hash, người nhận, tổng hoặc hết hạn) sau các phê duyệt trước; cần kiểm tra và duyệt lại.</Notice> : null}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <G5Tile label="Tổng lương (gross)" value={<Money value={t?.gross} short />} icon={<Wallet className="h-5 w-5" />} hint={`${t?.population ?? 0} người`} />
                      <G5Tile label="Tổng khấu trừ" value={<Money value={t?.withheld} short />} hint="BH người lao động + thuế + khấu trừ khác" />
                      <G5Tile label="Thực nhận (net)" value={<Money value={t?.net} short />} hint={`Phải chi: ${money(t?.payable ?? null)}`} />
                    </div>
                    <div className="mt-4">
                      <KeyValue items={[
                        { label: "Mã phiên bản (run hash)", value: <HashText value={run.run_hash} /> },
                        { label: "Hash người nhận (đã bind)", value: <HashText value={run.beneficiary_hash} /> },
                        { label: "Population", value: `${t?.population ?? 0} người` },
                        { label: "Chính sách / rule pack", value: `${run.policy} · ${run.rule_packs.join(", ")}` },
                        { label: "Snapshot công", value: run.time_snapshot_id ? `${run.time_snapshot_id} · ${run.time_snapshot_locked ? "đã khoá" : "CHƯA KHOÁ"}` : "Không áp dụng (kỳ chỉ chi khoản biến đổi)" },
                        { label: "Hạn duyệt", value: pending?.expires_at ? when(pending.expires_at) : "N/A" },
                        { label: "Chế độ tính", value: run.calc_mode === "demo" ? "Minh hoạ (rule pack chưa xác minh)" : "Live" }
                      ]} />
                    </div>
                  </Card>

                  <Card title="Xem trước thay đổi cần ký duyệt" subtitle={d.diff_vs_previous ? `So với phiên bản đã duyệt gần nhất: v${d.diff_vs_previous.previous_version}` : "Chưa có phiên bản đã duyệt trước để so sánh"}>
                    {d.diff_vs_previous ? (
                      <DataTable
                        caption="So sánh tổng với phiên bản đã duyệt"
                        rows={d.diff_vs_previous.rows}
                        rowKey={(r) => r.key}
                        dense
                        columns={[
                          { key: "k", header: "Hạng mục", cell: (r) => DIFF_LABEL[r.key] ?? r.key },
                          { key: "p", header: `v${d.diff_vs_previous.previous_version} (đã duyệt)`, align: "right", cell: (r) => <Money value={r.previous} short /> },
                          { key: "c", header: `v${run.version} (trình duyệt)`, align: "right", cell: (r) => <Money value={r.current} short /> },
                          { key: "d", header: "Chênh lệch", align: "right", cell: (r) => <span className={r.delta && r.delta.startsWith("-") ? "text-danger" : "text-success"}>{r.delta === null ? "N/A" : `${r.delta.startsWith("-") ? "" : "+"}${money(r.delta)}`}</span> }
                        ]}
                      />
                    ) : <p className="text-sm text-muted">Đây là phiên bản đầu của kỳ; người duyệt xem tổng và mẫu ngoại lệ ở nút "Xem tổng và mẫu".</p>}
                  </Card>
                </div>

                <Card title="Lịch sử phiên bản và phê duyệt">
                  <AuditTimeline items={[
                    ...d.versions.map((v) => ({ at: when(v.locked_at ?? v.approved_at ?? v.calculated_at), title: `v${v.version} · ${v.status === "locked" ? "Đã khoá" : v.status === "approved" ? "Đã duyệt cuối" : v.status === "checked" ? "Đã kiểm tra, chờ duyệt" : v.status === "calculated" ? "Đã tính" : v.status}${v.id === run.id ? " (đang xem)" : ""}`, detail: v.approvals.map((a) => `${a.kind === "payroll_check" ? "Kiểm tra" : "Duyệt cuối"}: ${a.state}${a.decided_by ? ` bởi ${a.decided_by}` : ""}`).join(" · ") || undefined, tone: (v.status === "locked" ? "success" : v.id === run.id ? "warning" : undefined) as "success" | "warning" | undefined })),
                    ...d.approvals.filter((a) => a.state === "invalidated" || a.state === "expired").map((a) => ({ at: when(a.created_at), title: `${a.title}: ${a.state === "expired" ? "hết hạn" : "mất hiệu lực"}`, detail: a.invalid_reason ?? undefined, tone: "danger" as const }))
                  ]} />
                </Card>
              </div>

              {d.beneficiary_changes.length ? (
                <Notice tone={run.beneficiary_stale ? "danger" : "warning"} title={run.beneficiary_stale ? "Có thay đổi tài khoản nhận lương" : "Có yêu cầu đổi tài khoản nhận đang chờ xác minh"}>
                  {run.beneficiary_stale ? "Theo quy tắc, cần tính lại và phê duyệt lại toàn bộ phiên bản." : "Thay đổi chưa được xác minh nên chưa ảnh hưởng phiên bản này; nếu được xác minh trước khi khoá, phê duyệt sẽ mất hiệu lực."}
                  <ul className="mt-1 list-disc pl-5">{d.beneficiary_changes.slice(0, 6).map((c) => <li key={c.employment_id}>{c.employee_code} {c.full_name}: {c.reason}</li>)}</ul>
                </Notice>
              ) : null}
              {d.approve_blockers.length && run.status !== "locked" ? (
                <Card title="Điều kiện chặn duyệt cuối" subtitle="Blocker không thể bỏ qua bằng nhận xét; xử lý ở bước tính/kiểm tra">
                  <Blockers items={d.approve_blockers.map((b) => ({ ...b, severity: d.blockers.find((x) => x.code === b.code)?.severity ?? "blocker" }))} />
                </Card>
              ) : null}

              <Card>
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex min-w-0 items-start gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary"><Lock className="h-5 w-5" aria-hidden /></span>
                    <div className="min-w-0">
                      <p className="font-bold text-navy">Khoá bảng lương</p>
                      <p className="text-sm text-muted">Khoá phiên bản sau khi được duyệt cuối. Chỉ lưu snapshot và tạo nghĩa vụ chi trả, không thực hiện chuyển tiền.</p>
                      {run.status === "locked" ? <p className="mt-1 text-sm text-navy">Đã khoá {when(run.locked_at)} · {d.downstream.obligations} nghĩa vụ chi trả · {d.downstream.payslips} phiếu đã phát · <b>chưa phải đã chi</b></p> : null}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="secondary" icon={<Eye className="h-4 w-4" />} onClick={() => setSampleOpen(true)}>Xem tổng và mẫu</Button>
                    <Button variant="primary" icon={<ShieldCheck className="h-4 w-4" />} disabledReason={!can("payroll.approve") ? "Bạn không có quyền duyệt cuối bảng lương" : d.can.approve_reason} onClick={() => setApproveOpen(true)}>Duyệt phiên bản</Button>
                    <Button variant="warning" icon={<Lock className="h-4 w-4" />} loading={lock.pending} disabledReason={!can("payroll.lock") ? "Bạn không có quyền khoá bảng lương" : d.can.lock_reason} onClick={() => setLockOpen(true)}>Khoá bảng</Button>
                  </div>
                </div>
                {!d.can.lock && d.can.lock_reason ? <p className="mt-2 flex items-center gap-1 text-xs text-muted"><Info className="h-3.5 w-3.5" aria-hidden />{d.can.lock_reason}</p> : null}
              </Card>

              <ApprovalDialog
                open={approveOpen}
                onClose={() => setApproveOpen(false)}
                pending={approve.pending}
                allowApprove={d.can.approve}
                approveDisabledReason={d.can.approve_reason}
                onDecide={doApprove}
                subject={{
                  title: `Duyệt cuối ${run.title}`,
                  target: `${run.title} (${t?.population ?? 0} người)`,
                  version: run.version,
                  hash: pending?.subject_hash ?? run.run_hash ?? "",
                  totals: [
                    { label: "Gross", value: <Money value={t?.gross} short /> },
                    { label: "Khấu trừ", value: <Money value={t?.withheld} short /> },
                    { label: "Net", value: <Money value={t?.net} short /> },
                    { label: "Phải chi", value: <Money value={t?.payable} short /> }
                  ],
                  blockers: d.approve_blockers.map((b) => b.message),
                  warnings: d.beneficiary_changes.length ? [`${d.beneficiary_changes.length} thay đổi tài khoản nhận cần xem`] : undefined,
                  evidence: (
                    <div className="space-y-1 text-xs">
                      <p>Hash người nhận đã bind: <HashText value={pending?.beneficiary_hash ?? run.beneficiary_hash} /></p>
                      <p>Hạn duyệt: {when(pending?.expires_at)} · Người lập: {run.maker ?? "N/A"} · Người kiểm tra: {run.checker ?? "N/A"}</p>
                      <p>Duyệt cần xác thực lại (MFA). Người duyệt không sửa số khi duyệt.</p>
                    </div>
                  )
                }}
              />
              <ConfirmDialog
                open={lockOpen}
                onClose={() => setLockOpen(false)}
                onConfirm={doLock}
                loading={lock.pending}
                tone="warning"
                title="Khoá bảng lương"
                confirmLabel="Khoá phiên bản này"
                description={<div className="space-y-2"><p>Khoá <b>{run.title} v{run.version}</b> (hash <HashText value={run.run_hash} />). Sau khi khoá, mọi thay đổi phải đi qua điều chỉnh.</p><p>Khoá tạo nghĩa vụ chi trả cho {t?.population ?? 0} người, <b>không chuyển tiền</b>.</p></div>}
              />
              <Drawer open={sampleOpen} onClose={() => setSampleOpen(false)} title="Tổng và mẫu ngoại lệ">
                <div className="space-y-4">
                  <KeyValue items={[
                    { label: "Population", value: `${t?.population ?? 0} người` },
                    { label: "Gross", value: <Money value={t?.gross} /> },
                    { label: "BH người lao động", value: <Money value={t?.insurance_employee} /> },
                    { label: "Thuế TNCN", value: <Money value={t?.pit} /> },
                    { label: "Thực nhận", value: <Money value={t?.net} /> },
                    { label: "Phải chi (payable)", value: <Money value={t?.payable} /> },
                    { label: "Chi phí doanh nghiệp", value: <Money value={t?.employer_cost} /> }
                  ]} />
                  <div>
                    <p className="mb-2 text-sm font-semibold text-navy">Ngoại lệ (mẫu)</p>
                    {d.issues.length ? (
                      <ul className="space-y-2">
                        {d.issues.map((i) => (
                          <li key={i.id} className="rounded-md border border-border p-2 text-sm">
                            <div className="flex flex-wrap items-center gap-2"><StatusBadge tone={i.severity === "blocker" ? "danger" : i.severity === "warning" ? "warning" : "info"}>{i.severity === "blocker" ? "Chặn" : i.severity === "warning" ? "Cảnh báo" : "Thông tin"}</StatusBadge><b>{i.code}</b>{i.employee_code ? <span className="text-muted">{i.employee_code}</span> : null}<StateBadge state={i.status} /></div>
                            <p className="mt-1 text-xs text-muted">{i.message}{i.resolution ? ` · Xử lý: ${i.resolution}` : ""}</p>
                          </li>
                        ))}
                      </ul>
                    ) : <p className="text-sm text-muted">Không có ngoại lệ.</p>}
                  </div>
                </div>
              </Drawer>
              {step.dialog}
            </div>
          );
        }}
      </ApiState>
    </div>
  );
}
