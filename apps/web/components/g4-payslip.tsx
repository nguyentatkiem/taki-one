"use client";
/**
 * G4 · S24 Phiếu tính lương và giải thích công thức: từng dòng (nguồn, công thức, input, raw vs làm tròn, đoạn hiệu lực),
 * diễn giải thuế TNCN, trace + replay (so output hash), so sánh kỳ trước, yêu cầu điều chỉnh (chỉ delta, kỳ gốc đã khoá).
 * Mọi số lấy từ dòng tính của engine; AI/LLM chỉ được diễn giải trace.
 */
import * as React from "react";
import { ArrowDown, ArrowLeftRight, CalendarDays, FileSearch, FileText, Layers, Pencil, RotateCcw, ShieldCheck, User } from "lucide-react";
import { Button, Card, Drawer, EmptyState, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { Money } from "@/components/common";
import { api, useAction, useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { date, dateTime, periodLabel, ratioPct } from "@/lib/format";
import { DemoRuleBadge, Hash, ISSUE_LABEL, RunStatus, SeverityBadge } from "./g4-common";

interface Line { seq: number; code: string; label: string; category: string; amount: string | null; raw: string; formula: string; inputs: Record<string, string>; taxable: boolean; insurable: boolean; source_refs: string[]; segment: { from: string; to: string } | null; raw_is_rounded: boolean }
interface CalcDetail {
  calculation: { id: string; run_id: string; employment_id: string; employee_code: string; input_hash: string; output_hash: string; engine_version: string; demo_unverified: boolean; created_at: string };
  run: { id: string; title: string; period: string; version: number; status: string; run_type: string; payment_date: string; calc_mode: string };
  employee: { employment_id: string; employee_code: string; full_name: string | null; unit_name: string | null; position_title: string | null };
  totals: Record<string, string | number | null>;
  lines: Line[];
  pit: { taxable_gross: string | null; insurance_employee: string | null; personal_relief: string | null; dependants: number | null; taxable_income: string | null; brackets: { from: string; to: string | null; rate: string; tax: string }[]; pit: string | null; method: string | null; demo_only: boolean };
  issues: { severity: string; code: string; message: string; status?: string; source: string }[];
  sources: {
    snapshot: { id: string; kind: string; lock_hash: string; created_at: string; created_by: string } | null;
    compensation: { id: string; base_amount: string | null; valid_from: string; valid_to: string | null; status: string; reason: string | null; approved_by: string | null; approved_at: string | null }[];
    policy: { id: string; name: string; revision: number; strategy: string; rounding: { unit: string; mode: string }; status: string; approved_by: string | null } | null;
    rule_pack: { id: string; name: string; revision: number; status: string; verified: boolean; basis: string; effective_from: string; sources: { ref: string; title: string; url: string }[]; reviewed_by: string | null } | null;
    statutory: { id: string; resident: boolean; dependants: number; insurance_mode: string; pit_mode: string; valid_from: string; evidence: string | null } | null;
    earnings: { id: string; code: string; label: string; state_now: string; state_at_calc: string; source_ref: string; approved_by: string | null }[];
  };
  previous: { calculation_id: string; run_id: string; period: string; title: string; totals: { gross: string | null; deductions: string | null; net: string | null }; lines: { code: string; label: string; previous: string | null; current: string | null; delta: string }[] } | null;
  payslip: { id: string; status: string; published_at: string | null } | null;
  adjustments: { id: string; status: string; reason: string; delta_net: string | null; created_at: string; approval_id: string | null }[];
  viewer: "payroll" | "self";
  explanation_rule: string;
}

const s = (v: unknown) => (v === null || v === undefined ? null : String(v));

export function CalculationScreen({ runId, employmentId }: { runId: string; employmentId: string }) {
  const state = useApi<CalcDetail>(`/payroll-runs/${encodeURIComponent(runId)}/employees/${encodeURIComponent(employmentId)}`);
  const [line, setLine] = React.useState<Line | null>(null);
  const [panel, setPanel] = React.useState<"sources" | "compare" | null>(null);
  const [adjust, setAdjust] = React.useState(false);
  const [replay, setReplay] = React.useState<null | Record<string, any>>(null);
  const { can } = useSession();
  const doReplay = useAction(async (key: string, id: string) => api.post<Record<string, any>>(`/payroll-calculations/${id}/replay`, {}, key));
  return (
    <div className="space-y-5">
      <ApiState state={state}>
        {(d) => {
          const self = d.viewer === "self";
          const earn = d.lines.filter((l) => l.category === "earning");
          const ded = d.lines.filter((l) => ["insurance_employee", "tax", "deduction"].includes(l.category));
          const reimb = d.lines.filter((l) => l.category === "reimbursement");
          const employer = d.lines.filter((l) => l.category === "insurance_employer");
          const comp = d.sources.compensation[d.sources.compensation.length - 1];
          const adjustReason = self ? "Nhân viên gửi khiếu nại ở cổng nhân viên; C&B lập điều chỉnh" : !(can("payroll.calculate") || can("ticket.handle")) ? "Chỉ C&B được lập điều chỉnh" : d.run.status !== "locked" ? "Kỳ chưa khoá: sửa đầu vào rồi tính lại (phiên bản mới), không lập điều chỉnh" : null;
          return (
            <>
              <PageHeader
                title="Phiếu tính lương và giải thích công thức"
                breadcrumb={self ? [{ href: "/me", label: "Cổng nhân viên" }, { href: "#", label: `${d.employee.employee_code} · ${periodLabel(d.run.period)}` }] : [{ href: `/payroll/runs?run=${d.run.id}`, label: d.run.title }, { href: "#", label: `${d.employee.employee_code} ${d.employee.full_name ?? ""}` }]}
                badges={<><RunStatus status={d.run.status} /><DemoRuleBadge show={d.calculation.demo_unverified} /></>}
              />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
                <InfoTile icon={<User className="h-5 w-5" />} label="Mã nhân sự" value={d.employee.employee_code} sub={d.employee.full_name ?? undefined} />
                <InfoTile icon={<CalendarDays className="h-5 w-5" />} label="Kỳ lương" value={periodLabel(d.run.period)} sub={`Ngày trả ${date(d.run.payment_date)}`} />
                <InfoTile icon={<FileText className="h-5 w-5" />} label="Trace (bản tính)" value={d.sources.snapshot ? `${d.sources.snapshot.kind === "locked" ? "Công đã khoá" : "Công xem trước"}` : "Không dùng công"} sub={d.sources.snapshot?.id ?? "Kỳ chỉ khoản biến đổi"} />
                <InfoTile icon={<Layers className="h-5 w-5" />} label="Phiên bản chế độ" value={comp ? `Từ ${date(comp.valid_from)}` : "N/A"} sub={`${d.sources.compensation.length} đoạn hiệu lực`} />
                <InfoTile icon={<ShieldCheck className="h-5 w-5" />} label="Chính sách áp dụng" value={d.sources.policy ? `r${d.sources.policy.revision}` : "N/A"} sub={d.sources.policy?.name} />
              </div>
              <MetaBar meta={state.meta} onRefresh={state.reload} />
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1.6fr_1fr]">
                <Card title="Dòng tính lương (diễn giải công thức)" subtitle="Bấm một dòng để xem công thức, đầu vào chính xác, làm tròn và nguồn" actions={d.calculation.demo_unverified ? <StatusBadge tone="warning">Ví dụ minh hoạ, không phải dữ liệu thật</StatusBadge> : null}>
                  <div className="space-y-3">
                    <Step n={1} title="Tính tổng thu nhập (Gross)">
                      {earn.map((l) => <LineRow key={l.seq} l={l} onOpen={() => setLine(l)} />)}
                      <TotalRow label="Tổng thu nhập (Gross)" value={s(d.totals.gross)} />
                    </Step>
                    <div className="flex justify-center text-muted" aria-hidden><ArrowDown className="h-5 w-5" /></div>
                    <Step n={2} title="Các khoản giảm trừ">
                      {ded.length ? ded.map((l) => <LineRow key={l.seq} l={l} onOpen={() => setLine(l)} />) : <p className="px-3 py-2 text-sm text-muted">Không có khoản giảm trừ</p>}
                      <TotalRow label="Tổng giảm trừ" value={s(d.totals.deductions_total)} />
                    </Step>
                    {reimb.length ? (
                      <Step n={0} title="Hoàn ứng (không chịu thuế, không là lương)">
                        {reimb.map((l) => <LineRow key={l.seq} l={l} onOpen={() => setLine(l)} />)}
                      </Step>
                    ) : null}
                    <div className="flex justify-center text-muted" aria-hidden><ArrowDown className="h-5 w-5" /></div>
                    <div className="grid grid-cols-1 items-stretch gap-3 rounded-lg border border-border bg-subtle/40 p-3 md:grid-cols-[auto_1fr_auto]">
                      <span className="flex items-center gap-2 font-bold text-primary"><span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary text-sm text-white">3</span>Thực lĩnh (Net)</span>
                      <p className="self-center text-sm text-text">Thực lĩnh = <Money value={s(d.totals.gross)} /> − <Money value={s(d.totals.deductions_total)} />{reimb.length ? <> + <Money value={s(d.totals.reimbursements)} /> hoàn ứng</> : null}</p>
                      <p className={`rounded-lg px-4 py-2 text-right text-3xl font-extrabold tabular-nums text-white ${Number(d.totals.net) < 0 ? "bg-danger" : "bg-primary"}`}><Money value={s(d.totals.net)} /></p>
                    </div>
                    {d.totals.payable === null ? <Notice tone="danger" title="Không tạo khoản chi">Thực lĩnh âm hoặc còn lỗi chặn: không tạo nghĩa vụ chi trả cho tới khi xử lý.</Notice> : null}
                    {employer.length ? (
                      <div className="rounded-lg border border-dashed border-border p-3">
                        <p className="mb-1 text-sm font-semibold text-navy">Doanh nghiệp đóng (chi phí, không trừ lương)</p>
                        {employer.map((l) => <LineRow key={l.seq} l={l} onOpen={() => setLine(l)} />)}
                        <p className="mt-1 text-xs text-muted">Chi phí doanh nghiệp cho người này: <Money value={s(d.totals.employer_cost)} /></p>
                      </div>
                    ) : null}
                  </div>
                </Card>
                <div className="space-y-5">
                  <Card title={`Diễn giải tính thuế TNCN${d.pit.demo_only ? " (minh hoạ)" : ""}`}>
                    <KeyValue items={[
                      { label: "Thu nhập chịu thuế", value: <Money value={d.pit.taxable_gross} /> },
                      { label: "BH người lao động", value: <Money value={d.pit.insurance_employee} /> },
                      { label: "Giảm trừ bản thân và người phụ thuộc", value: <Money value={d.pit.personal_relief} /> },
                      { label: "Người phụ thuộc", value: d.pit.dependants ?? "N/A" },
                      { label: "Thu nhập tính thuế", value: <Money value={d.pit.taxable_income} /> },
                      ...d.pit.brackets.map((b, i) => ({ label: `Bậc ${i + 1} (${ratioPct(b.rate, 0)}${d.pit.demo_only ? ", minh hoạ" : ""})`, value: <Money value={b.tax} /> })),
                      { label: <b>Thuế TNCN</b>, value: <span className="text-lg"><Money value={d.pit.pit} /></span> }
                    ]} />
                    <p className="mt-2 text-xs text-muted">{d.pit.method ?? "Không khấu trừ"}. Biểu thuế từ bộ quy tắc {d.sources.rule_pack ? `${d.sources.rule_pack.id} r${d.sources.rule_pack.revision}` : "N/A"}.</p>
                  </Card>
                  <Card title="Thông tin trace và chính sách">
                    <KeyValue items={[
                      { label: "Trace (bản tính)", value: d.sources.snapshot ? `${d.sources.snapshot.id}` : "Không dùng công" },
                      { label: "Phiên bản chế độ", value: d.sources.compensation.map((c) => c.id).join(", ") || "N/A" },
                      { label: "Chính sách áp dụng", value: d.sources.policy ? `${d.sources.policy.id} r${d.sources.policy.revision}` : "N/A" },
                      { label: "Bộ quy tắc", value: d.sources.rule_pack ? <span>{d.sources.rule_pack.id} r{d.sources.rule_pack.revision} {d.sources.rule_pack.verified ? null : <StatusBadge tone="warning">chưa xác minh</StatusBadge>}</span> : "N/A" },
                      { label: "Engine", value: d.calculation.engine_version },
                      { label: "Mã đầu vào", value: <Hash value={d.calculation.input_hash} /> },
                      { label: "Mã kết quả", value: <Hash value={d.calculation.output_hash} /> },
                      { label: "Phiếu lương", value: d.payslip ? `Đã công bố ${dateTime(d.payslip.published_at)}` : "Chưa công bố" }
                    ]} />
                  </Card>
                  {d.issues.length ? (
                    <Card title="Vấn đề của phép tính">
                      <ul className="space-y-2 text-sm">{d.issues.map((i, k) => <li key={`${i.code}-${k}`} className="flex items-start gap-2"><SeverityBadge severity={i.severity} /><span><b>{ISSUE_LABEL[i.code] ?? i.code}</b>: {i.message}</span></li>)}</ul>
                    </Card>
                  ) : null}
                </div>
              </div>
              <div className="flex flex-wrap gap-3">
                <Button variant="primary" size="lg" icon={<FileSearch className="h-5 w-5" />} onClick={() => setPanel("sources")}>Xem nguồn</Button>
                <Button size="lg" icon={<ArrowLeftRight className="h-5 w-5" />} onClick={() => setPanel("compare")} disabledReason={d.previous ? null : "Chưa có kỳ trước đã khoá để so sánh"}>So sánh kỳ</Button>
                <Button size="lg" icon={<Pencil className="h-5 w-5" />} onClick={() => setAdjust(true)} disabledReason={adjustReason}>Tạo yêu cầu điều chỉnh</Button>
                <Button size="lg" icon={<RotateCcw className="h-5 w-5" />} loading={doReplay.pending} disabledReason={self || !can("payroll.read") ? "Chỉ C&B/kế toán chạy lại engine" : null} onClick={async () => { const r = await doReplay.run(d.calculation.id); if (r) setReplay(r.data); }}>Chạy lại để đối chiếu</Button>
              </div>
              {d.adjustments.length ? (
                <Card title="Yêu cầu điều chỉnh liên quan">
                  <ul className="divide-y divide-border text-sm">{d.adjustments.map((a) => <li key={a.id} className="flex flex-wrap justify-between gap-2 py-2"><span>{a.reason}</span><span className="flex items-center gap-2"><Money value={a.delta_net} /><StatusBadge tone={a.status === "approved" ? "success" : a.status === "rejected" ? "danger" : "warning"}>{a.status === "proposed" ? "Chờ kiểm tra" : a.status === "checked" ? "Chờ duyệt" : a.status === "approved" ? "Đã duyệt" : a.status}</StatusBadge></span></li>)}</ul>
                </Card>
              ) : null}
              <Notice tone="warning">LLM chỉ diễn giải trace; <b>không được tự tính thay engine hoặc sửa số</b>.</Notice>
              <LineDrawer line={line} onClose={() => setLine(null)} d={d} />
              <Drawer open={panel === "sources"} onClose={() => setPanel(null)} title="Nguồn của phép tính" width={640}><SourcesPanel d={d} /></Drawer>
              <Drawer open={panel === "compare"} onClose={() => setPanel(null)} title={d.previous ? `So sánh với ${d.previous.title}` : "So sánh kỳ"} width={640}>
                {d.previous ? (
                  <div className="space-y-3">
                    <KeyValue items={[{ label: "Gross kỳ trước → kỳ này", value: <span><Money value={d.previous.totals.gross} /> → <Money value={s(d.totals.gross)} /></span> }, { label: "Thực lĩnh kỳ trước → kỳ này", value: <span><Money value={d.previous.totals.net} /> → <Money value={s(d.totals.net)} /></span> }]} />
                    <table className="w-full text-sm"><thead className="bg-table-head"><tr><th className="px-2 py-2 text-left">Thành phần</th><th className="px-2 py-2 text-right">Kỳ trước</th><th className="px-2 py-2 text-right">Kỳ này</th><th className="px-2 py-2 text-right">Chênh</th></tr></thead>
                      <tbody>{d.previous.lines.map((l) => <tr key={l.code} className="border-t border-border"><td className="px-2 py-1.5">{l.label}</td><td className="px-2 py-1.5 text-right"><Money value={l.previous} /></td><td className="px-2 py-1.5 text-right"><Money value={l.current} /></td><td className={`px-2 py-1.5 text-right ${l.delta.startsWith("-") ? "text-danger" : l.delta === "0" ? "text-muted" : "text-success"}`}><Money value={l.delta} /></td></tr>)}</tbody>
                    </table>
                  </div>
                ) : <EmptyState title="Chưa có kỳ trước" />}
              </Drawer>
              <AdjustDialog open={adjust} onClose={() => setAdjust(false)} d={d} onDone={() => { setAdjust(false); state.reload(); }} />
              <Modal open={Boolean(replay)} onClose={() => setReplay(null)} title="Kết quả chạy lại engine (replay)">
                {replay ? (
                  <div className="space-y-3 text-sm">
                    {replay.output_hash_match ? <Notice tone="success" title="Khớp hoàn toàn">Cùng đầu vào và phiên bản engine cho cùng mã kết quả và từng dòng.</Notice> : <Notice tone="danger" title="Không khớp">{replay.line_diffs?.length ?? 0} dòng khác; cần điều tra trước khi dùng kết quả.</Notice>}
                    <KeyValue items={[{ label: "Cách chạy lại", value: replay.mode === "stored_input" ? "Đầu vào nguyên văn đã lưu" : "Dựng lại từ bản ghi được ghim" }, { label: "Engine", value: replay.engine_version }, { label: "Mã kết quả đã lưu", value: <Hash value={replay.stored?.output_hash} /> }, { label: "Mã kết quả chạy lại", value: <Hash value={replay.replay?.output_hash} /> }, { label: "Khớp đầu vào", value: replay.input_hash_match ? "Có" : "Không" }, { label: "Khớp từng dòng", value: replay.lines_match ? "Có" : "Không" }]} />
                    <p className="text-xs text-muted">{replay.note}</p>
                  </div>
                ) : null}
              </Modal>
            </>
          );
        }}
      </ApiState>
    </div>
  );
}

function InfoTile({ icon, label, value, sub }: { icon: React.ReactNode; label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="flex min-w-0 items-start gap-3 rounded-lg border border-border bg-surface p-4 shadow-card">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary" aria-hidden>{icon}</span>
      <div className="min-w-0">
        <p className="text-xs text-muted">{label}</p>
        <p className="truncate text-lg font-extrabold text-navy">{value}</p>
        {sub ? <p className="truncate text-xs text-muted" title={typeof sub === "string" ? sub : undefined}>{sub}</p> : null}
      </div>
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-[150px_1fr]">
      <div className="flex items-start gap-2 rounded-lg bg-primary-soft/60 p-3 font-bold text-primary">
        {n ? <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-sm text-white">{n}</span> : null}
        <span>{title}</span>
      </div>
      <div className="overflow-hidden rounded-lg border border-border">{children}</div>
    </div>
  );
}

function LineRow({ l, onOpen }: { l: Line; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="flex w-full items-start justify-between gap-3 border-b border-border px-3 py-2 text-left text-sm last:border-b-0 hover:bg-primary-soft/40 focus-visible:outline-2 focus-visible:outline-primary">
      <span className="min-w-0">
        <span className="block text-text">{l.label}</span>
        {l.segment ? <span className="block text-[11px] text-muted">Đoạn {date(l.segment.from)} đến {date(new Date(Date.parse(`${l.segment.to}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10))}</span> : null}
      </span>
      <span className="shrink-0 font-semibold tabular-nums text-navy"><Money value={l.amount} /></span>
    </button>
  );
}

function TotalRow({ label, value }: { label: string; value: string | null }) {
  return <div className="flex items-center justify-between bg-primary-soft/60 px-3 py-2.5"><span className="font-bold text-navy">{label}</span><span className="text-xl font-extrabold tabular-nums text-navy"><Money value={value} /></span></div>;
}

const INPUT_LABEL: Record<string, string> = { base: "Mức lương", paid_minutes: "Phút được trả", standard_minutes: "Phút chuẩn của kỳ", divisor_days: "Số ngày chia (chính sách)", amount: "Số tiền", hourly_rate: "Đơn giá giờ", minutes: "Số phút", multiplier: "Hệ số", premium: "Tỷ lệ phụ trội", rate: "Tỷ lệ", taxable_gross: "Thu nhập chịu thuế", insurance_employee: "BH người lao động", relief: "Giảm trừ", taxable_income: "Thu nhập tính thuế" };

function LineDrawer({ line, onClose, d }: { line: Line | null; onClose: () => void; d: CalcDetail }) {
  return (
    <Drawer open={Boolean(line)} onClose={onClose} title={line ? line.label : ""} width={560}>
      {line ? (
        <div className="space-y-4 text-sm">
          <div className="rounded-lg border border-border bg-subtle/50 p-3"><p className="text-xs text-muted">Công thức</p><p className="font-semibold text-navy">{line.formula}</p></div>
          <KeyValue items={[
            ...Object.entries(line.inputs).filter(([k]) => k !== "brackets").map(([k, v]) => ({ label: INPUT_LABEL[k] ?? k, value: /^-?\d+(\.\d+)?$/.test(v) && !["paid_minutes", "standard_minutes", "minutes", "multiplier", "rate", "premium", "divisor_days"].includes(k) ? <Money value={v} /> : v })),
            { label: "Giá trị chưa làm tròn (raw)", value: <code className="font-mono text-xs">{line.raw}</code> },
            { label: `Sau làm tròn (${d.sources.policy?.rounding.unit ?? "1"} đ, ${d.sources.policy?.rounding.mode ?? ""})`, value: <Money value={line.amount} /> },
            { label: "Chịu thuế / tính BH", value: `${line.taxable ? "Có" : "Không"} / ${line.insurable ? "Có" : "Không"}` },
            ...(line.segment ? [{ label: "Đoạn hiệu lực", value: `${date(line.segment.from)} → trước ${date(line.segment.to)}` }] : []),
            { label: "Nguồn", value: line.source_refs.join(", ") }
          ]} />
          {line.source_refs.some((r) => r.startsWith("comp:")) ? (
            <div><p className="mb-1 font-semibold text-navy">Phiên bản cơ cấu thu nhập</p>{d.sources.compensation.filter((c) => line.source_refs.includes(`comp:${c.id}`)).map((c) => <p key={c.id} className="text-xs text-muted">{c.id}: hiệu lực {date(c.valid_from)}{c.valid_to ? ` đến trước ${date(c.valid_to)}` : ""} · {c.reason ?? ""} · duyệt bởi {c.approved_by ?? "N/A"} {c.approved_at ? dateTime(c.approved_at) : ""}</p>)}</div>
          ) : null}
          {line.inputs.brackets ? <p className="text-xs text-muted">Các bậc thuế lấy từ bộ quy tắc {d.sources.rule_pack?.id} r{d.sources.rule_pack?.revision}.</p> : null}
        </div>
      ) : null}
    </Drawer>
  );
}

function SourcesPanel({ d }: { d: CalcDetail }) {
  const src = d.sources;
  return (
    <div className="space-y-4 text-sm">
      <section><h3 className="mb-1 font-semibold text-navy">Bảng công</h3>{src.snapshot ? <KeyValue items={[{ label: "Snapshot", value: src.snapshot.id }, { label: "Loại", value: src.snapshot.kind === "locked" ? "Đã khoá" : "Xem trước" }, { label: "Mã khoá", value: <Hash value={src.snapshot.lock_hash} /> }, { label: "Tạo lúc", value: `${dateTime(src.snapshot.created_at)} bởi ${src.snapshot.created_by}` }]} /> : <p className="text-muted">Kỳ chỉ chi khoản biến đổi, không dùng công.</p>}</section>
      <section><h3 className="mb-1 font-semibold text-navy">Cơ cấu thu nhập</h3>{src.compensation.map((c) => <p key={c.id}>{c.id} · <Money value={c.base_amount} /> · từ {date(c.valid_from)}{c.valid_to ? ` đến trước ${date(c.valid_to)}` : ""} · duyệt bởi {c.approved_by ?? "N/A"}</p>)}</section>
      <section><h3 className="mb-1 font-semibold text-navy">Khoản biến đổi</h3>{src.earnings.length ? src.earnings.map((e) => <p key={e.id}>{e.label} · {e.source_ref} · khi tính: {e.state_at_calc === "approved" ? "đã duyệt" : "chưa duyệt"} · hiện tại: {e.state_now}</p>) : <p className="text-muted">Không có</p>}</section>
      <section><h3 className="mb-1 font-semibold text-navy">Hồ sơ thuế/BH</h3>{src.statutory ? <p>{src.statutory.resident ? "Cư trú" : "Không cư trú"} · {src.statutory.dependants} người phụ thuộc · BH: {src.statutory.insurance_mode === "confirmed_amount" ? "số đã xác nhận" : src.statutory.insurance_mode === "rule_pack" ? "theo bộ quy tắc" : "không thuộc đối tượng"} · từ {date(src.statutory.valid_from)}{src.statutory.evidence ? ` · ${src.statutory.evidence}` : ""}</p> : <p className="text-muted">Thiếu</p>}</section>
      <section><h3 className="mb-1 font-semibold text-navy">Bộ quy tắc</h3>{src.rule_pack ? <><p>{src.rule_pack.name} (r{src.rule_pack.revision}) · {src.rule_pack.verified ? "đã xác minh" : "chưa xác minh, chỉ minh hoạ"} · theo {src.rule_pack.basis === "payment_date" ? "ngày chi trả" : "kỳ hưởng"}</p><ul className="mt-1 list-disc pl-5">{src.rule_pack.sources.map((x) => <li key={x.ref}><a className="text-primary hover:underline" href={x.url} target="_blank" rel="noopener noreferrer">{x.ref}: {x.title}</a></li>)}</ul></> : null}</section>
      <section><h3 className="mb-1 font-semibold text-navy">Chính sách</h3>{src.policy ? <p>{src.policy.name} (r{src.policy.revision}) · duyệt bởi {src.policy.approved_by ?? "N/A"}</p> : null}</section>
    </div>
  );
}

const ADJ_CATS = [{ v: "bonus", l: "Thưởng" }, { v: "commission", l: "Hoa hồng" }, { v: "adjustment", l: "Điều chỉnh thu nhập" }, { v: "deduction", l: "Khấu trừ" }, { v: "reimbursement", l: "Hoàn ứng" }];

function AdjustDialog({ open, onClose, d, onDone }: { open: boolean; onClose: () => void; d: CalcDetail; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = React.useState({ code: "BONUS_ADJ", label: "Thưởng bổ sung", category: "bonus", amount: "", taxable: true, reason: "", source_line_code: "" });
  const [res, setRes] = React.useState<null | { delta_net: string; delta_lines: { code: string; label: string; delta: string }[]; approval_id: string }>(null);
  React.useEffect(() => { if (open) setRes(null); }, [open]);
  const act = useAction(async (key: string) => api.post<{ delta_net: string; delta_lines: { code: string; label: string; delta: string }[]; approval_id: string }>("/payroll-adjustment-requests", { calculation_id: d.calculation.id, reason: f.reason, lines: [{ code: f.code, label: f.label, category: f.category, amount: f.amount.replace(/\s/g, ""), taxable: f.taxable, source_line_code: f.source_line_code || undefined }] }, key));
  const invalid = !/^-?\d{1,15}$/.test(f.amount.replace(/\s/g, "")) || Number(f.amount) === 0 ? "Nhập số tiền chênh lệch (số nguyên, âm để giảm)" : f.reason.trim().length < 10 ? "Lý do tối thiểu 10 ký tự" : !/^[A-Z][A-Z0-9_]{1,30}$/.test(f.code) ? "Mã thành phần viết hoa" : null;
  return (
    <Modal open={open} onClose={onClose} title="Tạo yêu cầu điều chỉnh (chỉ chênh lệch)" size="lg" footer={res ? <Button variant="primary" onClick={onDone}>Đóng</Button> : <><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={invalid} onClick={async () => { const r = await act.run(); if (r) { setRes(r.data); toast.push({ tone: "success", title: "Đã gửi điều chỉnh chờ kiểm tra", detail: "Kỳ gốc giữ nguyên; chênh lệch đưa vào kỳ điều chỉnh sau khi duyệt" }); } }}>Gửi kiểm tra</Button></>}>
      {res ? (
        <div className="space-y-3 text-sm">
          <Notice tone="success" title="Đã tạo đề xuất điều chỉnh">Chênh lệch thực lĩnh <b><Money value={res.delta_net} /></b> (tính bằng engine trên đầu vào gốc). Chờ người kiểm tra rồi người duyệt cuối.</Notice>
          <ul className="divide-y divide-border rounded-lg border border-border">{res.delta_lines.map((l) => <li key={l.code} className="flex justify-between px-3 py-2"><span>{l.label} ({l.code})</span><Money value={l.delta} /></li>)}</ul>
        </div>
      ) : (
        <div className="space-y-3">
          <Notice tone="info">Kỳ gốc {d.run.title} đã khoá: không sửa trực tiếp. Điều chỉnh tham chiếu dòng gốc và chỉ ghi phần chênh lệch; thuế/BH chênh lệch do engine tính lại.</Notice>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Field label="Dòng gốc liên quan" htmlFor="adj-src"><Select id="adj-src" value={f.source_line_code} onChange={(e) => setF({ ...f, source_line_code: e.target.value })}><option value="">Không gắn dòng</option>{d.lines.map((l) => <option key={l.seq} value={l.code}>{l.label} ({l.code})</option>)}</Select></Field>
            <Field label="Loại khoản" htmlFor="adj-cat"><Select id="adj-cat" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value, taxable: !["deduction", "reimbursement"].includes(e.target.value) })}>{ADJ_CATS.map((c) => <option key={c.v} value={c.v}>{c.l}</option>)}</Select></Field>
            <Field label="Mã thành phần" htmlFor="adj-code" required><Input id="adj-code" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} /></Field>
            <Field label="Tên hiển thị" htmlFor="adj-label" required><Input id="adj-label" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} /></Field>
            <Field label="Số tiền chênh lệch (VND)" htmlFor="adj-amount" required hint="Âm để giảm"><Input id="adj-amount" inputMode="numeric" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
            <label className="mt-7 flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-[var(--color-primary)]" checked={f.taxable} disabled={["deduction", "reimbursement"].includes(f.category)} onChange={(e) => setF({ ...f, taxable: e.target.checked })} />Chịu thuế TNCN</label>
          </div>
          <Field label="Lý do và căn cứ" htmlFor="adj-reason" required><Textarea id="adj-reason" rows={3} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
        </div>
      )}
    </Modal>
  );
}
