"use client";
/**
 * G4 · S21 Chính sách và công thức tiền lương: trình soạn DSL giới hạn (khối allowlist, kiểm tra đơn vị và vòng phụ thuộc),
 * thiết lập cấu phần/làm tròn/công chuẩn, chạy bộ mẫu so sánh hai chính sách bằng engine (không áp dụng), gửi duyệt và
 * người duyệt cuối kích hoạt (hash phiên bản). Bản nháp không ảnh hưởng kỳ đang chạy. Kèm công cụ gross-up minh hoạ.
 */
import * as React from "react";
import { CalendarDays, CheckCircle2, FlaskConical, Pencil, Play, Plus, Send, ShieldCheck, Sigma, Trash2, XCircle } from "lucide-react";
import { Button, Card, EmptyState, Field, Input, KeyValue, Modal, Notice, SegmentedControl, Select, StatusBadge, cn, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ApprovalDialog, Money, useStepUp } from "@/components/common";
import { api, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { date, dateTime, periodLabel } from "@/lib/format";
import { Hash } from "./g4-common";

interface Block { id: string; kind: string; depends_on: string[]; label?: string; description?: string; op?: string }
interface Policy {
  id: string; code: string; name: string; revision: number; strategy: string; divisor_days: string | null; divisor_reason: string | null; minutes_per_day: number;
  rounding: { stage?: string; unit: string; mode: string }; ot_base: string; component_catalog: { code: string; label: string; classification: string; taxable: boolean | string; insurable: boolean }[];
  formula_ast: { blocks: Block[] }; formula_text: string; formula_errors: string[]; blocks: Block[]; status: string; approved_hash: string | null; approved_by: { id: string; name: string } | null; approved_at: string | null;
  valid_from: string; valid_to: string | null; created_by: { id: string; name: string }; created_at: string; version: number; content_hash: string; base_policy_id: string | null; used_by_groups: { id: string; name: string }[];
  pending_approval: { id: string; subject_hash: string; requested_by: string } | null; latest_test: { id: string; period: string; created_at: string; created_by: string; golden_pass: number; golden_fail: number; golden_skipped: number } | null; notes: string;
}
interface PoliciesData { policies: Policy[]; block_kinds: { kind: string; label: string; desc: string; op: string }[]; default_formula: { blocks: Block[] } }
interface TestResult { id: string; period: string; policies: { id: string; name: string; revision: number; strategy: string; divisor_days: string | null; status: string }[]; samples: { employment_id: string; employee_code: string; by_policy: Record<string, { gross: string; net: string; base: string; standard_minutes: number; paid_minutes: number }>; delta_net?: string | null; delta_base?: string | null }[]; golden: { name: string; policy_id: string; status: string; expected: string | null; actual: string | null; note: string }[]; golden_passed: number; golden_failed: number; rule_pack: { id: string; revision: number; verified: boolean }; snapshot: { id: string; kind: string }; note: string }

const STRATEGY: Record<string, string> = { monthly_calendar: "Lịch công chuẩn của kỳ", monthly_fixed_divisor: "Chia ngày cố định", hourly: "Theo giờ" };
const ROUND_MODE: Record<string, string> = { half_up: "làm tròn nửa lên", half_even: "làm tròn chẵn", down: "làm tròn xuống", up: "làm tròn lên" };
const BLOCK_TONE: Record<string, string> = { FixedSalary: "bg-primary-soft border-primary/30", Proration: "bg-purple/10 border-purple/30", Allowance: "bg-success-soft border-success/30", Overtime: "bg-cyan/10 border-cyan/30", Bonus: "bg-warning-soft border-warning/30", Reimbursement: "bg-subtle border-border", Insurance: "bg-danger-soft border-danger/30", Tax: "bg-purple/10 border-purple/30", OtherDeduction: "bg-subtle border-border", Net: "bg-primary-soft border-primary" };

export function PoliciesScreen() {
  const { can, session } = useSession();
  const toast = useToast();
  const [f, setF] = useUrlState({ policy: "", vs: "", period: "2026-10" });
  const state = useApi<PoliciesData>("/pay-policies");
  const [create, setCreate] = React.useState(false);
  const [test, setTest] = React.useState<TestResult | null>(null);
  const [decide, setDecide] = React.useState(false);
  const stepUp = useStepUp();
  const runTest = useAction(async (key: string, ids: string[]) => api.post<TestResult>("/pay-policy-tests", { policy_ids: ids, period: f.period }, key));
  const submit = useAction(async (key: string, p: Policy) => api.post<{ approval_id: string }>(`/pay-policies/${p.id}/submit`, { expected_version: p.version }, key));
  const decision = useAction(async (key: string, p: Policy, d: "approved" | "rejected", reason: string) => api.post(`/pay-policies/${p.id}/decision`, { decision: d, reason: reason || undefined, expected_subject_hash: p.pending_approval!.subject_hash }, key));
  return (
    <div className="space-y-5">
      <ApiState state={state}>
        {(d) => {
          const sel = d.policies.find((p) => p.id === f.policy) ?? d.policies.find((p) => p.status === "draft") ?? d.policies.find((p) => p.status === "active") ?? d.policies[0];
          if (!sel) return <><PageHeader title="Chính sách và công thức tiền lương" /><EmptyState title="Chưa có chính sách" action={<Button variant="primary" onClick={() => setCreate(true)}>Soạn công thức</Button>} /></>;
          const vs = d.policies.find((p) => p.id === f.vs) ?? d.policies.find((p) => p.id !== sel.id && p.status === "active") ?? d.policies.find((p) => p.id !== sel.id) ?? null;
          const canSubmit = !can("policy.manage") ? "Chỉ C&B soạn chính sách được gửi duyệt" : !["draft", "validated"].includes(sel.status) ? `Chính sách đang ${sel.status === "active" ? "hiệu lực" : sel.status}` : sel.pending_approval ? "Đang chờ duyệt" : sel.formula_errors.length ? "Công thức DSL chưa hợp lệ" : !sel.latest_test || sel.latest_test.golden_fail > 0 || sel.latest_test.golden_pass === 0 ? "Cần chạy bộ mẫu đạt trước khi gửi duyệt" : null;
          const testIds = vs ? [vs.id, sel.id] : [sel.id];
          return (
            <>
              <PageHeader
                title="Chính sách và công thức tiền lương"
                subtitle="Thiết lập cấu phần, phương pháp tính, làm tròn, công chuẩn và quy chế thưởng."
                actions={<>
                  <Button variant="primary" icon={<Pencil className="h-4 w-4" />} onClick={() => setCreate(true)} disabledReason={can("policy.manage") ? null : "Chỉ C&B được soạn chính sách"}>Soạn công thức</Button>
                  <Button icon={<Play className="h-4 w-4" />} loading={runTest.pending} disabledReason={can("policy.manage") || can("payroll.check") ? null : "Thiếu quyền chạy thử"} onClick={async () => { const r = await runTest.run(testIds); if (r) { setTest(r.data); state.reload(); } }}>Chạy bộ mẫu</Button>
                  <Button variant="primary" icon={<Send className="h-4 w-4" />} loading={submit.pending} disabledReason={canSubmit} onClick={async () => { if (await submit.run(sel)) { toast.push({ tone: "success", title: "Đã gửi người duyệt cuối", detail: "Bản nháp không ảnh hưởng kỳ lương cho tới khi được duyệt" }); state.reload(); } }}>Gửi duyệt</Button>
                </>}
              />
              <section className="grid grid-cols-1 gap-4 rounded-lg border border-border bg-surface p-4 shadow-card md:grid-cols-2 xl:grid-cols-[2fr_1fr_1fr_1fr_1fr]">
                <Field label="Chính sách tiền lương" htmlFor="pol-sel"><Select id="pol-sel" value={sel.id} onChange={(e) => setF({ policy: e.target.value })}>{d.policies.map((p) => <option key={p.id} value={p.id}>{p.name} (r{p.revision}, {p.status === "draft" ? "nháp" : p.status === "active" ? "hiệu lực" : p.status})</option>)}</Select></Field>
                <div><p className="mb-1 text-sm font-semibold text-navy">Kỳ áp dụng</p><p className="flex h-10 items-center gap-2 rounded-md border border-border px-3 text-sm"><CalendarDays className="h-4 w-4 text-muted" aria-hidden />{date(sel.valid_from)}</p></div>
                <div><p className="mb-1 text-sm font-semibold text-navy">Phiên bản</p><p className="flex h-10 items-center rounded-md bg-subtle px-3 text-sm">r{sel.revision} ({sel.status === "draft" ? "Nháp" : sel.status === "active" ? "Hiệu lực" : sel.status})</p></div>
                <div><p className="mb-1 text-sm font-semibold text-navy">Trạng thái</p><StatusBadge tone={sel.status === "active" ? "success" : sel.status === "draft" ? "pending" : "neutral"}>{sel.pending_approval ? "Chờ duyệt" : sel.status === "draft" ? "Bản nháp" : sel.status === "active" ? "Đang hiệu lực" : sel.status}</StatusBadge></div>
                <div><p className="mb-1 text-sm font-semibold text-navy">Hiệu lực</p><p className="text-sm">{date(sel.valid_from)}{sel.valid_to ? ` đến trước ${date(sel.valid_to)}` : ", chưa kết thúc"}</p></div>
              </section>
              {sel.pending_approval ? (
                <Notice tone="warning" title="Chính sách đang chờ người duyệt cuối">
                  Gửi bởi {sel.pending_approval.requested_by}. Mã phiên bản <Hash value={sel.pending_approval.subject_hash} />.{" "}
                  <Button size="sm" variant="link" onClick={() => setDecide(true)} disabledReason={can("payroll.approve") ? null : "Chỉ người duyệt cuối quyết định"}>Mở hộp duyệt</Button>
                </Notice>
              ) : null}
              <Card title={<span className="flex items-center gap-2"><Sigma className="h-5 w-5 text-primary" aria-hidden />Trình soạn công thức tiền lương (DSL)</span>} actions={<span className="flex flex-wrap items-center gap-2 text-xs text-muted">Công thức tổng quát <code className="rounded bg-primary-soft px-2 py-1 font-mono text-navy">{sel.formula_text}</code> Phiên bản r{sel.revision}</span>}>
                <div className="flex flex-wrap items-stretch gap-2">
                  {sel.blocks.map((b, i) => (
                    <React.Fragment key={b.id}>
                      {i > 0 ? <span className="flex items-center px-1 text-2xl font-bold text-muted" aria-hidden>{b.op === "=" ? "=" : b.op === "-" ? "−" : "+"}</span> : null}
                      <div className={cn("flex w-[132px] flex-col items-center justify-between rounded-lg border px-2 py-3 text-center", BLOCK_TONE[b.kind] ?? "bg-subtle border-border")} title={b.description}>
                        <p className="text-sm font-bold text-navy">{b.kind}</p>
                        <p className="text-[11px] text-muted">{b.label}</p>
                        <p className="mt-1 font-mono text-xs font-bold text-navy">{b.id}</p>
                      </div>
                    </React.Fragment>
                  ))}
                </div>
                {sel.formula_errors.length ? <Notice className="mt-3" tone="danger" title="Công thức chưa hợp lệ">{sel.formula_errors.join("; ")}</Notice> : <p className="mt-3 text-xs text-muted">DSL chỉ gồm khối trong danh sách cho phép, đã kiểm tra đơn vị tiền và vòng phụ thuộc. Engine xác định tính tiền; không thực thi mã do LLM sinh.</p>}
              </Card>
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                <div className="space-y-5">
                  <Card title="Thiết lập cấu phần và cách tính">
                    <div className="overflow-x-auto rounded-lg border border-border">
                      <table className="w-full text-sm">
                        <thead className="bg-table-head"><tr><th className="px-3 py-2 text-left">Cấu phần</th><th className="px-3 py-2 text-left">Phương pháp tính (DSL)</th><th className="px-3 py-2 text-left">Làm tròn</th></tr></thead>
                        <tbody>{sel.blocks.map((b) => <tr key={b.id} className="border-t border-border"><td className="px-3 py-2 font-semibold">{b.kind}</td><td className="px-3 py-2 text-xs">{b.kind === "Proration" ? `${STRATEGY[sel.strategy]}: ${sel.strategy === "monthly_fixed_divisor" ? `lương / ${sel.divisor_days} ngày × ngày được trả` : "lương × phút được trả / phút chuẩn của kỳ"}` : b.description}{b.depends_on.length ? <span className="block text-muted">Phụ thuộc: {b.depends_on.join(", ")}</span> : null}</td><td className="px-3 py-2 text-xs">{b.kind === "Net" ? "Tổng các dòng đã làm tròn" : `Bội số ${sel.rounding.unit} đ, ${ROUND_MODE[sel.rounding.mode] ?? sel.rounding.mode}`}</td></tr>)}</tbody>
                      </table>
                    </div>
                    <p className="mt-3 mb-1 text-sm font-semibold text-navy">Danh mục thành phần (treatment thuế/BH)</p>
                    <ul className="grid grid-cols-1 gap-1 text-xs sm:grid-cols-2">{sel.component_catalog.map((c) => <li key={c.code} className="rounded border border-border px-2 py-1"><b>{c.label}</b> ({c.code}) · {c.classification === "reimbursement" ? "hoàn ứng, không là lương" : c.classification} · thuế: {typeof c.taxable === "string" ? c.taxable : c.taxable ? "có" : "không"} · BH: {c.insurable ? "có" : "không"}</li>)}</ul>
                  </Card>
                  <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                    <Card title="Công chuẩn và quy đổi công">
                      <KeyValue items={[{ label: "Cách tính", value: STRATEGY[sel.strategy] ?? sel.strategy }, { label: "Phút / ngày công (hiển thị)", value: sel.minutes_per_day }, { label: "Số ngày chia", value: sel.divisor_days ?? "Không dùng (theo lịch kỳ)" }, { label: "Cơ sở OT", value: sel.ot_base === "base_only" ? "Lương cơ bản" : "Lương + phụ cấp đóng BH" }]} />
                      <p className="mt-2 text-xs text-muted">{sel.notes}{sel.divisor_reason ? `. Lý do: ${sel.divisor_reason}` : ""}</p>
                    </Card>
                    <Card title="Quy chế thưởng (tóm tắt)">
                      <ul className="list-disc space-y-1 pl-5 text-sm"><li>Chỉ khoản thưởng, hoa hồng đã duyệt theo quy chế mới vào bảng lương.</li><li>Khoản phát sinh chưa duyệt được báo là cảnh báo, không tự cộng.</li><li>Hoàn ứng hạch toán riêng, không chịu thuế, không là lương.</li></ul>
                    </Card>
                  </div>
                </div>
                <Card title={<span className="flex items-center gap-2"><FlaskConical className="h-5 w-5 text-primary" aria-hidden />Kiểm tra nhanh</span>} actions={<div className="flex flex-wrap gap-2"><Select aria-label="So với chính sách" className="w-52" value={vs?.id ?? ""} onChange={(e) => setF({ vs: e.target.value })}>{d.policies.filter((p) => p.id !== sel.id).map((p) => <option key={p.id} value={p.id}>So với r{p.revision} ({p.status})</option>)}</Select><Select aria-label="Kỳ chạy thử" className="w-40" value={f.period} onChange={(e) => setF({ period: e.target.value })}>{["2026-10", "2026-11"].map((p) => <option key={p} value={p}>{periodLabel(p)}</option>)}</Select></div>}>
                  {vs ? (
                    <div className="mb-4 overflow-x-auto rounded-lg border border-border">
                      <table className="w-full text-sm"><thead className="bg-table-head"><tr><th className="px-3 py-2 text-left">Hạng mục</th><th className="px-3 py-2 text-left">r{vs.revision}</th><th className="px-3 py-2 text-left">r{sel.revision} (đang xem)</th><th className="px-3 py-2 text-left">Thay đổi</th></tr></thead>
                        <tbody>{[
                          ["Công thức Net", vs.formula_text, sel.formula_text],
                          ["Cách tính công", STRATEGY[vs.strategy], STRATEGY[sel.strategy]],
                          ["Số ngày chia", vs.divisor_days ?? "Lịch kỳ", sel.divisor_days ?? "Lịch kỳ"],
                          ["Làm tròn", `${vs.rounding.unit} đ ${ROUND_MODE[vs.rounding.mode] ?? ""}`, `${sel.rounding.unit} đ ${ROUND_MODE[sel.rounding.mode] ?? ""}`],
                          ["Hiệu lực từ", date(vs.valid_from), date(sel.valid_from)]
                        ].map(([k, a, b]) => <tr key={k} className="border-t border-border"><td className="px-3 py-2">{k}</td><td className="px-3 py-2 text-xs">{a}</td><td className="px-3 py-2 text-xs">{b}</td><td className="px-3 py-2">{a === b ? <span className="text-xs text-muted">Giữ nguyên</span> : <StatusBadge tone="success">Thay đổi</StatusBadge>}</td></tr>)}</tbody>
                      </table>
                    </div>
                  ) : null}
                  {test ? <TestPanel t={test} /> : sel.latest_test ? <p className="text-sm text-muted">Lần chạy bộ mẫu gần nhất {dateTime(sel.latest_test.created_at)} ({sel.latest_test.created_by}): {sel.latest_test.golden_pass} đạt, {sel.latest_test.golden_fail} không đạt, {sel.latest_test.golden_skipped} không áp dụng. Bấm Chạy bộ mẫu để xem chi tiết.</p> : <EmptyState title="Chưa chạy bộ mẫu" description="Chạy engine trên các mẫu (đủ công, thiếu công, thay lương giữa kỳ, vào/ra giữa kỳ, net âm) để so sánh; không áp dụng vào kỳ lương." />}
                </Card>
              </div>
              <GrossUpCard />
              <MetaBar meta={state.meta} onRefresh={state.reload} />
              <Notice tone="info" title="Quy tắc miễn:">Dùng DSL giới hạn và Decimal; không thực thi mã do LLM sinh trong payroll engine.</Notice>
              <CreatePolicyDialog open={create} onClose={() => setCreate(false)} policies={d.policies} kinds={d.block_kinds} defaultFormula={d.default_formula} onCreated={(id) => { setCreate(false); setF({ policy: id }); state.reload(); }} />
              {sel.pending_approval ? (
                <ApprovalDialog open={decide} onClose={() => setDecide(false)} pending={decision.pending} allowApprove={can("payroll.approve") && sel.created_by.id !== session?.user.id} approveDisabledReason={!can("payroll.approve") ? "Chỉ người duyệt cuối" : sel.created_by.id === session?.user.id ? "Người soạn không tự duyệt" : null}
                  subject={{ title: `Duyệt chính sách ${sel.name}`, target: `${sel.code} r${sel.revision}`, version: sel.version, hash: sel.pending_approval.subject_hash, before: vs ? <p className="text-sm">{vs.name} (r{vs.revision}): {STRATEGY[vs.strategy]}, làm tròn {vs.rounding.unit} đ</p> : undefined, after: <p className="text-sm">{STRATEGY[sel.strategy]}, làm tròn {sel.rounding.unit} đ, hiệu lực từ {date(sel.valid_from)}</p>, evidence: sel.latest_test ? <span>Bộ mẫu: {sel.latest_test.golden_pass} đạt, {sel.latest_test.golden_fail} không đạt</span> : undefined }}
                  onDecide={(x) => stepUp.ensure(async () => { if (await decision.run(sel, x.decision, x.reason)) { setDecide(false); toast.push({ tone: "success", title: x.decision === "approved" ? "Đã kích hoạt chính sách (không hồi tố)" : "Đã từ chối" }); state.reload(); } })}
                />
              ) : null}
              {stepUp.dialog}
            </>
          );
        }}
      </ApiState>
    </div>
  );
}

function TestPanel({ t }: { t: TestResult }) {
  const [a, b] = t.policies;
  return (
    <div className="space-y-3">
      <p className="text-sm font-semibold text-navy">{t.samples.length} mẫu ({periodLabel(t.period)}, snapshot {t.snapshot.kind === "locked" ? "đã khoá" : "xem trước"}; bộ quy tắc {t.rule_pack.id} r{t.rule_pack.revision}{t.rule_pack.verified ? "" : ", minh hoạ"})</p>
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead className="bg-table-head"><tr><th className="px-2 py-2 text-left">Mẫu</th><th className="px-2 py-2 text-right">Phút trả / chuẩn</th>{t.policies.map((p) => <th key={p.id} className="px-2 py-2 text-right">Net r{p.revision}</th>)}{b ? <th className="px-2 py-2 text-right">Chênh lương CB</th> : null}</tr></thead>
          <tbody>{t.samples.map((s) => <tr key={s.employment_id} className="border-t border-border"><td className="px-2 py-1.5 font-semibold">{s.employee_code}</td><td className="px-2 py-1.5 text-right text-xs">{s.by_policy[a.id]?.paid_minutes} / {s.by_policy[a.id]?.standard_minutes}</td>{t.policies.map((p) => <td key={p.id} className="px-2 py-1.5 text-right"><Money value={s.by_policy[p.id]?.net} /></td>)}{b ? <td className="px-2 py-1.5 text-right"><Money value={s.delta_base ?? null} /></td> : null}</tr>)}</tbody>
        </table>
      </div>
      <div>
        <p className="mb-1 text-sm font-semibold text-navy">Golden cases: {t.golden_passed} đạt, {t.golden_failed} không đạt</p>
        <ul className="space-y-1 text-xs">{t.golden.filter((g) => g.name.startsWith("Fixture") || g.status !== "pass").concat(t.golden.filter((g) => !g.name.startsWith("Fixture") && g.status === "pass").slice(0, 2)).map((g, i) => <li key={`${g.policy_id}-${g.name}-${i}`} className="flex items-start gap-2">{g.status === "pass" ? <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-label="Đạt" /> : g.status === "fail" ? <XCircle className="h-4 w-4 shrink-0 text-danger" aria-label="Không đạt" /> : <span className="h-4 w-4 shrink-0 text-center text-muted" aria-label="Không áp dụng">-</span>}<span><b>{g.name}</b> (r{t.policies.find((p) => p.id === g.policy_id)?.revision}): {g.status === "skipped" ? "không áp dụng" : <>kỳ vọng <Money value={g.expected} />, thực tế <Money value={g.actual} /></>}. {g.note}</span></li>)}</ul>
      </div>
      <p className="text-xs text-muted">{t.note}</p>
    </div>
  );
}

function CreatePolicyDialog({ open, onClose, policies, kinds, defaultFormula, onCreated }: { open: boolean; onClose: () => void; policies: Policy[]; kinds: { kind: string; label: string }[]; defaultFormula: { blocks: Block[] }; onCreated: (id: string) => void }) {
  const base = policies.find((p) => p.status === "active") ?? policies[0];
  const init = () => ({ base_policy_id: base?.id ?? "", name: "", strategy: "monthly_calendar", divisor_days: "", divisor_reason: "", minutes_per_day: "480", unit: "1", mode: "half_up", ot_base: "base_only", valid_from: "", blocks: (base?.formula_ast ?? defaultFormula).blocks.map((b) => ({ id: b.id, kind: b.kind, depends_on: [...b.depends_on] })) });
  const [f, setF] = React.useState(init);
  React.useEffect(() => { if (open) setF(init()); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = useAction(async (key: string) => api.post<{ id: string }>("/pay-policies", { base_policy_id: f.base_policy_id || undefined, name: f.name, strategy: f.strategy, divisor_days: f.strategy === "monthly_fixed_divisor" ? f.divisor_days : null, divisor_reason: f.strategy === "monthly_fixed_divisor" ? f.divisor_reason : null, minutes_per_day: Number(f.minutes_per_day), rounding: { unit: f.unit, mode: f.mode }, ot_base: f.ot_base, valid_from: f.valid_from, formula_ast: { blocks: f.blocks } }, key));
  const fe = (act.error as ApiError | null)?.fieldErrors ?? {};
  const setBlock = (i: number, patch: Partial<Block>) => setF({ ...f, blocks: f.blocks.map((b, k) => (k === i ? { ...b, ...patch } : b)) });
  return (
    <Modal open={open} onClose={onClose} title="Soạn chính sách và công thức (bản nháp)" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={f.name.trim().length < 5 ? "Nhập tên (tối thiểu 5 ký tự)" : !f.valid_from ? "Chọn ngày hiệu lực" : null} onClick={async () => { const r = await act.run(); if (r) onCreated(r.data.id); }}>Lưu bản nháp</Button></>}>
      <div className="space-y-4">
        <Notice tone="info">Lưu bản nháp không ảnh hưởng kỳ đang chạy. Kích hoạt cần chạy bộ mẫu đạt và người duyệt cuối khác người soạn.</Notice>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Field label="Dựa trên" htmlFor="np-base"><Select id="np-base" value={f.base_policy_id} onChange={(e) => setF({ ...f, base_policy_id: e.target.value })}>{policies.map((p) => <option key={p.id} value={p.id}>{p.name} (r{p.revision})</option>)}</Select></Field>
          <Field label="Tên chính sách" htmlFor="np-name" required error={fe.name}><Input id="np-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Hiệu lực từ" htmlFor="np-from" required error={fe.valid_from}><Input id="np-from" type="date" value={f.valid_from} onChange={(e) => setF({ ...f, valid_from: e.target.value })} /></Field>
          <Field label="Phút / ngày công (quy đổi hiển thị)" htmlFor="np-mpd"><Input id="np-mpd" inputMode="numeric" value={f.minutes_per_day} onChange={(e) => setF({ ...f, minutes_per_day: e.target.value })} /></Field>
        </div>
        <div className="space-y-2">
          <p className="text-sm font-semibold text-navy">Cách tính lương tháng</p>
          <SegmentedControl label="Cách tính" value={f.strategy as "monthly_calendar" | "monthly_fixed_divisor" | "hourly"} onChange={(v) => setF({ ...f, strategy: v })} options={[{ key: "monthly_calendar", label: "Lịch công chuẩn của kỳ" }, { key: "monthly_fixed_divisor", label: "Chia ngày cố định" }, { key: "hourly", label: "Theo giờ" }]} />
          {f.strategy === "monthly_fixed_divisor" ? (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-[140px_1fr]">
              <Field label="Số ngày chia" htmlFor="np-div" error={fe.divisor_days}><Input id="np-div" inputMode="decimal" value={f.divisor_days} onChange={(e) => setF({ ...f, divisor_days: e.target.value })} /></Field>
              <Field label="Lý do được duyệt (bắt buộc)" htmlFor="np-why" error={fe.divisor_reason} hint="Không mặc định 26; chỉ dùng khi quy chế lương quy định"><Input id="np-why" value={f.divisor_reason} onChange={(e) => setF({ ...f, divisor_reason: e.target.value })} /></Field>
            </div>
          ) : null}
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <Field label="Làm tròn tới" htmlFor="np-unit"><Select id="np-unit" value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })}>{["1", "10", "100", "1000"].map((u) => <option key={u} value={u}>{u} đ</option>)}</Select></Field>
          <Field label="Cách làm tròn" htmlFor="np-mode"><Select id="np-mode" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}>{Object.entries(ROUND_MODE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <Field label="Cơ sở tính OT" htmlFor="np-ot"><Select id="np-ot" value={f.ot_base} onChange={(e) => setF({ ...f, ot_base: e.target.value })}><option value="base_only">Lương cơ bản</option><option value="base_plus_insurable_allowance">Lương + phụ cấp đóng BH</option></Select></Field>
        </div>
        <div>
          <p className="mb-1 text-sm font-semibold text-navy">Khối công thức (DSL)</p>
          {fe.formula_ast ? <Notice tone="danger" title="Công thức chưa hợp lệ">{fe.formula_ast}</Notice> : null}
          <ul className="space-y-2">
            {f.blocks.map((b, i) => (
              <li key={i} className="grid grid-cols-1 items-start gap-2 rounded-lg border border-border p-2 md:grid-cols-[90px_170px_1fr_auto]">
                <Input aria-label={`Mã khối ${i + 1}`} value={b.id} onChange={(e) => setBlock(i, { id: e.target.value.toUpperCase().slice(0, 4) })} />
                <Select aria-label={`Loại khối ${i + 1}`} value={b.kind} onChange={(e) => setBlock(i, { kind: e.target.value })}>{kinds.map((k) => <option key={k.kind} value={k.kind}>{k.kind} · {k.label}</option>)}</Select>
                <div className="flex flex-wrap gap-2 text-xs">{f.blocks.filter((x) => x.id !== b.id).map((x) => <label key={x.id} className="flex items-center gap-1"><input type="checkbox" className="h-3.5 w-3.5 accent-[var(--color-primary)]" checked={b.depends_on.includes(x.id)} onChange={(e) => setBlock(i, { depends_on: e.target.checked ? [...b.depends_on, x.id] : b.depends_on.filter((y) => y !== x.id) })} />{x.id}</label>)}</div>
                <Button size="sm" variant="ghost" aria-label={`Xoá khối ${b.id}`} icon={<Trash2 className="h-4 w-4" />} onClick={() => setF({ ...f, blocks: f.blocks.filter((_, k) => k !== i) })} disabledReason={f.blocks.length <= 2 ? "Cần ít nhất 2 khối" : null}>{""}</Button>
              </li>
            ))}
          </ul>
          <Button className="mt-2" size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setF({ ...f, blocks: [...f.blocks.slice(0, -1), { id: `B${f.blocks.length}`, kind: "Allowance", depends_on: [] }, ...f.blocks.slice(-1)] })} disabledReason={f.blocks.length >= 12 ? "Tối đa 12 khối" : null}>Thêm khối</Button>
        </div>
      </div>
    </Modal>
  );
}

interface GrossUpResult { converged: boolean; gross: string; net: string; iterations: number; trace: { iteration: number; gross: string; net: string }[]; rule_pack: { id: string; revision: number; verified: boolean }; note: string }

function GrossUpCard() {
  const { can } = useSession();
  const [f, setF] = React.useState({ target_net: "20000000", dependants: "0", insurance: "rule_pack", upper_bound: "", max_iterations: "80" });
  const [res, setRes] = React.useState<GrossUpResult | null>(null);
  const act = useAction(async (key: string) => api.post<GrossUpResult>("/payroll/gross-up", { target_net: f.target_net, dependants: Number(f.dependants), insurance: f.insurance, upper_bound: f.upper_bound || undefined, max_iterations: Number(f.max_iterations) }, key), { silent: true });
  const err = act.error as ApiError | null;
  const trace = (err?.details?.trace as { iteration: number; gross: string; net: string }[] | undefined) ?? null;
  return (
    <Card title={<span className="flex items-center gap-2"><ShieldCheck className="h-5 w-5 text-primary" aria-hidden />Công cụ gross-up minh hoạ</span>} subtitle="Tìm thu nhập gross để đạt thực lĩnh mục tiêu bằng tìm kiếm có giới hạn vòng trên engine; không chia một thuế suất cố định">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-5">
        <Field label="Thực lĩnh mục tiêu" htmlFor="gu-net"><Input id="gu-net" inputMode="numeric" value={f.target_net} onChange={(e) => setF({ ...f, target_net: e.target.value })} /></Field>
        <Field label="Người phụ thuộc" htmlFor="gu-dep"><Input id="gu-dep" inputMode="numeric" value={f.dependants} onChange={(e) => setF({ ...f, dependants: e.target.value })} /></Field>
        <Field label="Bảo hiểm" htmlFor="gu-ins"><Select id="gu-ins" value={f.insurance} onChange={(e) => setF({ ...f, insurance: e.target.value })}><option value="rule_pack">Theo bộ quy tắc</option><option value="none">Không tham gia</option></Select></Field>
        <Field label="Cận trên gross (tuỳ chọn)" htmlFor="gu-hi"><Input id="gu-hi" inputMode="numeric" value={f.upper_bound} onChange={(e) => setF({ ...f, upper_bound: e.target.value })} /></Field>
        <Field label="Số vòng tối đa" htmlFor="gu-it"><Input id="gu-it" inputMode="numeric" value={f.max_iterations} onChange={(e) => setF({ ...f, max_iterations: e.target.value })} /></Field>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button loading={act.pending} disabledReason={can("payroll.calculate") ? (/^\d+$/.test(f.target_net) ? null : "Nhập số nguyên") : "Chỉ C&B dùng công cụ này"} onClick={async () => { setRes(null); const r = await act.run(); if (r) setRes(r.data); }}>Giải gross-up</Button>
        {res ? <span className="text-sm">Gross <b><Money value={res.gross} /></b> → thực lĩnh <b><Money value={res.net} /></b> sau {res.iterations} vòng ({res.rule_pack.verified ? "bộ quy tắc đã xác minh" : "bộ quy tắc minh hoạ"})</span> : null}
      </div>
      {err ? <Notice className="mt-3" tone="danger" title={err.message}>{trace ? `Trace ${trace.length} bước, bước cuối: gross ${trace[trace.length - 1]?.gross} → net ${trace[trace.length - 1]?.net}. Không trả kết quả gần đúng.` : `Mã ${err.code}`}</Notice> : null}
      {res ? <details className="mt-2 text-xs text-muted"><summary className="cursor-pointer">Xem trace ({res.trace.length} bước)</summary><ol className="mt-1 max-h-40 overflow-y-auto">{res.trace.map((x) => <li key={x.iteration}>#{x.iteration}: gross {x.gross} → net {x.net}</li>)}</ol></details> : null}
    </Card>
  );
}
