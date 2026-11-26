"use client";
/**
 * G4 · S27 Hồ sơ thuế, người phụ thuộc và BH: hồ sơ theo hiệu lực (sửa = tạo bản mới, không hồi tố), đăng ký người phụ thuộc
 * (định danh token hoá, phát hiện trùng nội bộ, không tuyên bố kiểm tra toàn quốc), tờ khai nháp: nháp → xuất → biên nhận → đối soát.
 * Chưa có kết nối thuế/BH đã xác minh → chỉ xuất nháp, không bao giờ hiển thị "đã nộp". Số tiền/định danh che theo quyền ở máy chủ.
 */
import * as React from "react";
import { BadgeCheck, CheckSquare, ClipboardCheck, Download, FileOutput, FileText, Home, IdCard, Pencil, Plus, RefreshCw, Shield, User, Users } from "lucide-react";
import { AuditTimeline, Button, Card, CheckList, EmptyState, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Tabs, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { Money, useStepUp } from "@/components/common";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { date, dateTime, periodLabel } from "@/lib/format";
import { downloadFile } from "./g4-common";

interface Profile { id: string; resident: boolean; dependants: number; insurance_mode: string; insurance_base_override: string | null; confirmed_ins_employee: string | null; confirmed_ins_employer: string | null; insurance_na_reason: string | null; pit_mode: string; pit_flat_rate: string | null; pit_none_reason: string | null; tax_code_masked: string | null; insurance_no_masked: string | null; valid_from: string; valid_to: string | null; evidence: string | null; status: string; version: number; created_at: string }
interface Row { employment_id: string; employee_code: string; full_name: string; unit_name: string | null; profile: Profile | null; dependents_active: number; dependents_pending: number; failed_checks: string[] }
interface Dependent { id: string; label: string; relation: string; eligible_from: string; eligible_to: string | null; status: string; internal_duplicate: boolean; evidence_note: string | null; created_by: string | null; decided_by: string | null; created_at: string; version: number }
interface Detail { employee: { employment_id: string; employee_code: string; full_name: string; unit_name: string | null; position_title: string | null } | null; current: Profile | null; history: Profile[]; dependents: Dependent[]; checks: { code: string; label: string; ok: boolean; detail: string | null }[]; filings: { id: string; kind: string; period: string; status: string; schema_version: string | null; exported_at: string | null; receipt_ref: string | null }[]; filing_period: string; timeline: { action: string; summary: string; actor: string | null; at: string; reason: string | null }[]; connectors: { id: string; kind: string; name: string; status: string; verified: boolean; can_submit: boolean }[]; duplicate_scope_note: string }
interface Draft { id: string; kind: string; period: string; status: string; schema_version: string; source_run_ids: string[]; totals: Record<string, string | number> | null; checksum: string | null; line_count: number | null; receipt_ref: string | null; created_by: string; created_at: string; exported_by: string | null; exported_at: string | null; reconciled_at: string | null; version: number; submitted: false; next_states: string[]; history: { id: string; action: string; outcome: string; receipt_ref: string | null; evidence: string; decided_by: string; created_at: string }[] }
interface Filings { drafts: Draft[]; connectors: { id: string; kind: string; name: string; status: string; verified: boolean; can_submit: boolean }[]; note: string }

const INS_MODE: Record<string, string> = { rule_pack: "Theo bộ quy tắc (BHXH, BHYT, BHTN)", confirmed_amount: "Số BH đã xác nhận (có chứng cứ)", not_applicable: "Không thuộc đối tượng BH bắt buộc" };
const PIT_MODE: Record<string, string> = { progressive: "Biểu luỹ tiến", flat: "Khấu trừ tỷ lệ cố định", none: "Không khấu trừ" };
const FILING_KIND: Record<string, string> = { pit_monthly: "Tờ khai thuế TNCN tháng", insurance_monthly: "Hồ sơ BH tháng" };
const FILING_STATUS: Record<string, { label: string; tone: "neutral" | "info" | "success" | "danger" | "warning" }> = { draft: { label: "Bản nháp", tone: "neutral" }, exported: { label: "Đã xuất tệp (chưa nộp)", tone: "info" }, accepted: { label: "Cơ quan chấp nhận", tone: "success" }, rejected: { label: "Bị từ chối", tone: "danger" }, reconciled: { label: "Đã đối soát", tone: "success" } };
const TAB_KEYS = ["profile", "dependents", "insurance", "filings"] as const;
type TabKey = (typeof TAB_KEYS)[number];

function prevMonth(today: string) {
  const [y, m] = today.slice(0, 7).split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

export function TaxInsuranceScreen() {
  const { can, session } = useSession();
  const toast = useToast();
  const [f, setF] = useUrlState({ emp: "", tab: "profile", period: "", q: "" });
  const list = useApi<{ rows: Row[]; summary: { total: number; with_issues: number; missing_profile: number } }>("/statutory-profiles");
  const rows = list.data?.rows ?? [];
  const empId = f.emp || rows.find((r) => r.dependents_active > 0)?.employment_id || rows[0]?.employment_id || "";
  const period = f.period || (session ? prevMonth(session.now.slice(0, 10)) : "");
  const detail = useApi<Detail>(empId ? `/statutory-profiles/${empId}${qs({ period })}` : null);
  const filings = useApi<Filings>(period && (can("filing.manage") || can("statutory.read") || can("statutory.manage")) ? `/filing-drafts${qs({ period })}` : null);
  const [revise, setRevise] = React.useState(false);
  const [addDep, setAddDep] = React.useState(false);
  const [recon, setRecon] = React.useState<Draft | null>(null);
  const stepUp = useStepUp();
  const exportAct = useAction(async (key: string, d: Draft) => api.post<{ checksum: string; line_count: number }>(`/filing-drafts/${d.id}/export`, { expected_version: d.version }, key));
  const createDraft = useAction(async (key: string, kind: string) => api.post(`/filing-drafts`, { kind, period }, key));
  const decideDep = useAction(async (key: string, d: Dependent, decision: string, reason: string) => api.post(`/dependent-registrations/${d.id}/decision`, { decision, expected_version: d.version, reason }, key));
  const pitDraft = filings.data?.drafts.find((x) => x.kind === "pit_monthly") ?? null;
  const exportable = filings.data?.drafts.find((x) => x.status === "draft") ?? null;
  const reconcilable = filings.data?.drafts.find((x) => x.status === "exported" || x.status === "accepted") ?? null;
  const doExport = (dft: Draft) => stepUp.ensure(async () => { const r = await exportAct.run(dft); if (r) { toast.push({ tone: "success", title: "Đã xuất tệp nháp (chưa nộp)", detail: `${r.data.line_count} dòng · ${r.data.checksum.slice(0, 20)}…` }); filings.reload(); detail.reload(); } });
  return (
    <div className="space-y-5">
      <PageHeader
        title="Hồ sơ thuế, người phụ thuộc và BH"
        subtitle="Quản lý cư trú, đăng ký người phụ thuộc, nền đóng và hồ sơ đối soát."
        actions={<>
          <Select aria-label="Kỳ hồ sơ nộp" className="w-40" value={period} onChange={(e) => setF({ period: e.target.value })}>{["2026-12", "2026-11", "2026-10", "2026-09"].map((p) => <option key={p} value={p}>{periodLabel(p)}</option>)}</Select>
          <Button icon={<CheckSquare className="h-4 w-4" />} disabledReason={empId ? null : "Chọn nhân sự"} onClick={() => { detail.reload(); toast.push({ tone: "info", title: "Đã kiểm tra lại hồ sơ", detail: "Trùng người phụ thuộc chỉ kiểm tra trong doanh nghiệp" }); }}>Kiểm tra hồ sơ</Button>
          <Button variant="primary" icon={<FileOutput className="h-4 w-4" />} loading={exportAct.pending} disabledReason={!can("filing.manage") ? "Chỉ kế toán (quyền tờ khai) được xuất" : !exportable ? "Chưa có bản nháp trong kỳ: lập ở tab Hồ sơ nộp" : null} onClick={() => exportable && doExport(exportable)}>Xuất bản nháp</Button>
          <Button icon={<RefreshCw className="h-4 w-4" />} disabledReason={!can("filing.manage") ? "Chỉ kế toán đối soát" : !reconcilable ? "Chưa có tệp đã xuất hoặc biên nhận để đối soát" : null} onClick={() => reconcilable && setRecon(reconcilable)}>Đối soát kết quả</Button>
        </>}
      />
      <ApiState state={list} skeletonRows={3}>
        {(l) => (
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Nhân sự" htmlFor="ti-emp" className="w-full max-w-md"><Select id="ti-emp" value={empId} onChange={(e) => setF({ emp: e.target.value })}>{l.rows.map((r) => <option key={r.employment_id} value={r.employment_id}>{r.employee_code} · {r.full_name}{r.failed_checks.length ? " (cần kiểm tra)" : ""}</option>)}</Select></Field>
            <p className="pb-2 text-sm text-muted">{l.summary.total} hồ sơ · {l.summary.with_issues} cần kiểm tra · {l.summary.missing_profile} thiếu hồ sơ</p>
          </div>
        )}
      </ApiState>
      {!list.data ? null : !empId ? <EmptyState title="Không có hồ sơ trong phạm vi" description="Phạm vi của bạn không có nhân sự nào." /> : (
      <ApiState state={detail}>
        {(d) => {
          const c = d.current;
          const redacted = new Set(detail.meta?.redacted_fields ?? []);
          const activeDeps = d.dependents.filter((x) => x.status === "active");
          const fileStatus = pitDraft ? FILING_STATUS[pitDraft.status] : null;
          return (
            <>
              <Tabs value={f.tab as TabKey} onChange={(v) => setF({ tab: v })} tabs={[{ key: "profile", label: "Hồ sơ" }, { key: "dependents", label: `Người phụ thuộc (${d.dependents.length})` }, { key: "insurance", label: "Bảo hiểm" }, { key: "filings", label: "Hồ sơ nộp" }]} />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-6">
                <Tile icon={<User className="h-5 w-5" />} label="Nhân sự" value={d.employee?.employee_code ?? "N/A"} sub={d.employee?.full_name} />
                <Tile icon={<IdCard className="h-5 w-5" />} label="Số định danh thuế" value={redacted.has("tax_code_masked") ? "Đã ẩn" : c?.tax_code_masked ?? "N/A"} sub="Luôn che, chỉ 2 số cuối" />
                <Tile icon={<Home className="h-5 w-5" />} label="Cư trú" value={c ? (c.resident ? "Cư trú" : "Không cư trú") : "Thiếu hồ sơ"} sub={c ? `Hiệu lực từ ${date(c.valid_from)}` : undefined} />
                <Tile icon={<Users className="h-5 w-5" />} label="Người phụ thuộc" value={activeDeps.length} sub={d.dependents.some((x) => x.status === "pending") ? `${d.dependents.filter((x) => x.status === "pending").length} chờ xác nhận` : "Đã khai báo"} />
                <Tile icon={<Shield className="h-5 w-5" />} label="Bảo hiểm" value={c ? (c.insurance_mode === "not_applicable" ? "Không thuộc đối tượng" : "Đang tham gia") : "N/A"} sub={c ? INS_MODE[c.insurance_mode] : undefined} />
                <Tile icon={<FileText className="h-5 w-5" />} label="Trạng thái hồ sơ nộp" value={fileStatus ? fileStatus.label : "Chưa lập"} sub={`${periodLabel(period)} · chưa nộp qua kết nối`} />
              </div>
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1.6fr_1fr]">
                <div className="space-y-5">
                  {f.tab === "profile" ? (
                    <Card title="Thông tin cư trú (thuế)" icon={<Home className="h-5 w-5" />} actions={<Button size="sm" icon={<Pencil className="h-4 w-4" />} onClick={() => setRevise(true)} disabledReason={can("statutory.manage") ? null : "Chỉ C&B (hồ sơ thuế/BH) được sửa"}>Chỉnh sửa (bản mới)</Button>}>
                      {c ? <KeyValue items={[{ label: "Tình trạng cư trú", value: c.resident ? "Cư trú" : "Không cư trú" }, { label: "Hiệu lực", value: `Từ ${date(c.valid_from)}${c.valid_to ? ` đến trước ${date(c.valid_to)}` : ""}` }, { label: "Cách khấu trừ thuế", value: `${PIT_MODE[c.pit_mode]}${c.pit_flat_rate ? ` (${Number(c.pit_flat_rate) * 100}%)` : ""}` }, { label: "Người phụ thuộc tính giảm trừ", value: c.dependants }, { label: "Chứng cứ", value: c.evidence ?? "N/A" }]} /> : <EmptyState title="Chưa có hồ sơ thuế/BH" description="Kỳ lương sẽ báo lỗi chặn cho người này." />}
                      <p className="mb-1 mt-4 text-sm font-semibold text-navy">Lịch sử hiệu lực</p>
                      <ul className="space-y-1 text-xs">{d.history.map((h) => <li key={h.id}>{date(h.valid_from)}{h.valid_to ? ` → ${date(h.valid_to)}` : " → nay"} · {h.resident ? "cư trú" : "không cư trú"} · {h.dependants} NPT · {INS_MODE[h.insurance_mode]}</li>)}</ul>
                    </Card>
                  ) : null}
                  {f.tab === "dependents" || f.tab === "profile" ? (
                    <Card title={`Người phụ thuộc (${d.dependents.length})`} icon={<Users className="h-5 w-5" />} actions={<Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setAddDep(true)} disabledReason={can("statutory.manage") ? null : "Chỉ C&B được đăng ký"}>Thêm người phụ thuộc</Button>}>
                      {d.dependents.length ? (
                        <div className="overflow-x-auto rounded-lg border border-border">
                          <table className="w-full text-sm">
                            <thead className="bg-table-head"><tr><th className="px-3 py-2 text-left">#</th><th className="px-3 py-2 text-left">Họ và tên (minh hoạ)</th><th className="px-3 py-2 text-left">Quan hệ</th><th className="px-3 py-2 text-left">Hiệu lực tính</th><th className="px-3 py-2 text-left">Trạng thái</th><th className="px-3 py-2 text-left">Thao tác</th></tr></thead>
                            <tbody>{d.dependents.map((x, i) => (
                              <tr key={x.id} className="border-t border-border">
                                <td className="px-3 py-2">{i + 1}</td>
                                <td className="px-3 py-2">{x.label}{x.internal_duplicate ? <p className="text-[11px] text-danger">Trùng định danh với hồ sơ khác trong doanh nghiệp</p> : null}</td>
                                <td className="px-3 py-2">{x.relation}</td>
                                <td className="px-3 py-2">Từ {periodLabel(x.eligible_from)}{x.eligible_to ? ` đến ${periodLabel(x.eligible_to)}` : ""}</td>
                                <td className="px-3 py-2">{x.status === "active" ? <StatusBadge tone="success">Hợp lệ</StatusBadge> : x.status === "pending" ? <StatusBadge tone="warning">Chờ xác nhận</StatusBadge> : <StatusBadge tone="neutral">{x.status === "rejected" ? "Từ chối" : "Kết thúc"}</StatusBadge>}</td>
                                <td className="px-3 py-2">{x.status === "pending" ? <div className="flex gap-1"><Button size="sm" loading={decideDep.pending} disabledReason={can("statutory.manage") ? null : "Thiếu quyền"} onClick={async () => { const reason = x.internal_duplicate ? "Đã đối chiếu giấy tờ gốc, xác nhận không trùng thực tế" : "Đã đối chiếu giấy tờ gốc"; if (await decideDep.run(x, "active", reason)) detail.reload(); }}>Xác nhận</Button><Button size="sm" variant="ghost" disabledReason={can("statutory.manage") ? null : "Thiếu quyền"} onClick={async () => { if (await decideDep.run(x, "rejected", "Thiếu chứng cứ hợp lệ")) detail.reload(); }}>Từ chối</Button></div> : <span className="text-xs text-muted">{x.decided_by ? `Bởi ${x.decided_by}` : ""}</span>}</td>
                              </tr>
                            ))}</tbody>
                          </table>
                        </div>
                      ) : <EmptyState title="Chưa có người phụ thuộc" />}
                      <p className="mt-2 text-xs text-muted">{d.duplicate_scope_note}. Định danh người phụ thuộc chỉ lưu dạng mã hoá một chiều, không hiển thị lại.</p>
                    </Card>
                  ) : null}
                  {f.tab === "insurance" || f.tab === "profile" ? (
                    <Card title="Bảo hiểm (BH)" icon={<Shield className="h-5 w-5" />} actions={<Button size="sm" icon={<Pencil className="h-4 w-4" />} onClick={() => setRevise(true)} disabledReason={can("statutory.manage") ? null : "Chỉ C&B được sửa"}>Chỉnh sửa (bản mới)</Button>}>
                      {c ? <KeyValue items={[{ label: "Nền đóng (tham chiếu)", value: INS_MODE[c.insurance_mode] }, { label: "Nền đóng ghi đè", value: <Money value={c.insurance_base_override} redacted={redacted.has("insurance_base_override")} /> }, { label: "BH người lao động (đã xác nhận)", value: <Money value={c.confirmed_ins_employee} redacted={redacted.has("confirmed_ins_employee")} /> }, { label: "BH doanh nghiệp (đã xác nhận)", value: <Money value={c.confirmed_ins_employer} redacted={redacted.has("confirmed_ins_employer")} /> }, { label: "Loại tham gia", value: c.insurance_mode === "not_applicable" ? c.insurance_na_reason ?? "Không thuộc đối tượng" : "BHXH, BHYT, BHTN" }, { label: "Số sổ BH", value: redacted.has("insurance_no_masked") ? "Đã ẩn" : c.insurance_no_masked ?? "N/A" }, { label: "Hiệu lực", value: `Từ ${date(c.valid_from)}` }]} /> : <EmptyState title="Chưa có hồ sơ BH" />}
                      <p className="mt-2 text-xs text-muted">Tỷ lệ BH lấy từ bộ quy tắc có hiệu lực; không dùng một tỷ lệ chung cho mọi trường hợp.</p>
                    </Card>
                  ) : null}
                  {f.tab === "filings" ? (
                    <FilingsCard state={filings} period={period} onCreate={async (kind) => { if (await createDraft.run(kind)) filings.reload(); }} creating={createDraft.pending} onExport={doExport} exporting={exportAct.pending} onReconcile={setRecon} onDownload={(dft) => stepUp.ensure(async () => { try { await downloadFile(`/api/v1/filing-drafts/${dft.id}/file.csv`, `to-khai-nhap-${dft.kind}-${dft.period}.csv`); } catch (e) { toast.push({ tone: "danger", title: (e as Error).message }); } })} />
                  ) : null}
                </div>
                <div className="space-y-5">
                  <Card title="Kiểm tra hồ sơ" icon={<ClipboardCheck className="h-5 w-5" />}>
                    <CheckList items={d.checks.map((x) => ({ ok: x.ok, label: x.label, detail: x.detail ?? undefined }))} />
                  </Card>
                  <Card title="Hồ sơ nộp và đối soát" icon={<FileText className="h-5 w-5" />} actions={<Button size="sm" variant="link" onClick={() => setF({ tab: "filings" })}>Xem chi tiết</Button>}>
                    <KeyValue items={[{ label: "Kỳ hồ sơ", value: periodLabel(d.filing_period) }, ...d.filings.map((x) => ({ label: FILING_KIND[x.kind] ?? x.kind, value: <StatusBadge tone={FILING_STATUS[x.status]?.tone ?? "neutral"}>{FILING_STATUS[x.status]?.label ?? x.status}</StatusBadge> })), { label: "Nộp qua kết nối", value: d.connectors.some((x) => x.can_submit) ? "Có" : "Chưa có kết nối đã xác minh" }]} />
                  </Card>
                  <Card title="Nhật ký xử lý">
                    {d.timeline.length ? <AuditTimeline items={d.timeline.map((x) => ({ at: dateTime(x.at), title: x.summary, actor: x.actor ?? undefined, detail: x.reason ?? undefined }))} /> : <p className="text-sm text-muted">Chưa có thao tác trên hồ sơ này.</p>}
                  </Card>
                </div>
              </div>
              <ReviseDialog open={revise} onClose={() => setRevise(false)} employmentId={empId} current={c} onDone={() => { setRevise(false); detail.reload(); list.reload(); }} />
              <DependentDialog open={addDep} onClose={() => setAddDep(false)} employmentId={empId} onDone={() => { setAddDep(false); detail.reload(); list.reload(); }} />
            </>
          );
        }}
      </ApiState>
      )}
      <MetaBar meta={detail.meta} onRefresh={detail.reload} />
      <Notice tone="info" title="Lưu ý:">Xuất tệp không đồng nghĩa đã nộp; số định danh được che theo quyền và lưu hiệu lực để phục vụ tra cứu, đối soát.</Notice>
      <ReconcileDialog draft={recon} onClose={() => setRecon(null)} onDone={() => { setRecon(null); filings.reload(); detail.reload(); }} />
      {stepUp.dialog}
    </div>
  );
}

function Tile({ icon, label, value, sub }: { icon: React.ReactNode; label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div data-taki-kpi className="flex min-w-0 items-start gap-3 rounded-lg border border-border bg-surface p-4 shadow-card">
      <span data-taki-kpi-icon className="mt-0.5 text-primary" aria-hidden>{icon}</span>
      <div className="min-w-0"><p data-taki-kpi-label className="text-xs text-muted">{label}</p><p data-taki-kpi-value className="truncate text-xl font-extrabold text-navy">{value}</p>{sub ? <p className="truncate text-[11px] text-muted">{sub}</p> : null}</div>
    </div>
  );
}

function FilingsCard({ state, period, onCreate, creating, onExport, exporting, onReconcile, onDownload }: { state: ReturnType<typeof useApi<Filings>>; period: string; onCreate: (kind: string) => void; creating: boolean; onExport: (d: Draft) => void; exporting: boolean; onReconcile: (d: Draft) => void; onDownload: (d: Draft) => void }) {
  const { can } = useSession();
  return (
    <Card title={`Hồ sơ nộp ${periodLabel(period)}`} icon={<FileText className="h-5 w-5" />} actions={<div className="flex gap-2">{["pit_monthly", "insurance_monthly"].map((k) => <Button key={k} size="sm" icon={<Plus className="h-4 w-4" />} loading={creating} disabledReason={!can("filing.manage") ? "Chỉ kế toán lập tờ khai" : state.data?.drafts.some((x) => x.kind === k && x.status === "draft") ? "Đã có bản nháp" : null} onClick={() => onCreate(k)}>Lập {FILING_KIND[k]?.toLowerCase()}</Button>)}</div>}>
      <ApiState state={state} skeletonRows={3}>
        {(fl) => (
          <div className="space-y-3">
            <Notice tone="warning">{fl.note}</Notice>
            {fl.drafts.length ? (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {fl.drafts.map((x) => (
                  <li key={x.id} className="space-y-2 px-3 py-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-semibold text-navy">{FILING_KIND[x.kind] ?? x.kind} · {periodLabel(x.period)}</p>
                      <StatusBadge tone={FILING_STATUS[x.status]?.tone ?? "neutral"}>{FILING_STATUS[x.status]?.label ?? x.status}</StatusBadge>
                    </div>
                    <p className="text-xs text-muted">Schema: {x.schema_version} · nguồn {x.source_run_ids.length} kỳ lương đã khoá{x.line_count ? ` · ${x.line_count} dòng` : ""}{x.checksum ? ` · ${x.checksum.slice(0, 22)}…` : ""}{x.receipt_ref ? ` · biên nhận ${x.receipt_ref}` : ""}</p>
                    {x.totals ? <p className="text-xs">{Object.entries(x.totals).map(([k, v]) => <span key={k} className="mr-3">{k === "population" ? `Số người ${v}` : <>{k}: <Money value={String(v)} /></>}</span>)}</p> : <p className="text-xs text-muted">Tổng số tiền đã ẩn theo quyền</p>}
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" icon={<FileOutput className="h-4 w-4" />} loading={exporting} disabledReason={!can("filing.manage") ? "Thiếu quyền" : x.status !== "draft" ? "Đã xuất" : null} onClick={() => onExport(x)}>Xuất tệp nháp</Button>
                      <Button size="sm" icon={<Download className="h-4 w-4" />} disabledReason={!can("filing.manage") ? "Thiếu quyền" : x.status === "draft" ? "Chưa xuất" : null} onClick={() => onDownload(x)}>Tải tệp</Button>
                      <Button size="sm" icon={<BadgeCheck className="h-4 w-4" />} disabledReason={!can("filing.manage") ? "Thiếu quyền" : !["exported", "accepted"].includes(x.status) ? (x.status === "draft" ? "Chưa xuất tệp" : "Đã kết thúc") : null} onClick={() => onReconcile(x)}>{x.status === "accepted" ? "Đối soát tổng" : "Ghi nhận biên nhận"}</Button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : <EmptyState title="Chưa có tờ khai trong kỳ" description="Lập từ kỳ lương đã khoá của tháng." />}
          </div>
        )}
      </ApiState>
    </Card>
  );
}

function ReconcileDialog({ draft, onClose, onDone }: { draft: Draft | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = React.useState({ outcome: "accepted", receipt_ref: "", evidence: "", total: "" });
  React.useEffect(() => setF({ outcome: "accepted", receipt_ref: "", evidence: "", total: "" }), [draft]);
  const mainKey = draft?.kind === "pit_monthly" ? "pit" : "insurance_employee";
  const act = useAction(async (key: string, d: Draft) => api.post<{ status: string; matched?: boolean; diffs?: unknown[] }>("/filing-reconciliations", d.status === "exported" ? { filing_draft_id: d.id, action: "record_receipt", outcome: f.outcome, receipt_ref: f.receipt_ref, evidence: f.evidence, expected_version: d.version } : { filing_draft_id: d.id, action: "reconcile", evidence: f.evidence, receipt_totals: { [mainKey]: f.total }, expected_version: d.version }, key));
  const receipt = draft?.status === "exported";
  return (
    <Modal open={Boolean(draft)} onClose={onClose} title={receipt ? "Ghi nhận biên nhận của cơ quan" : "Đối soát tổng theo biên nhận"} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={f.evidence.trim().length < 5 ? "Mô tả chứng cứ (tối thiểu 5 ký tự)" : receipt ? (f.receipt_ref.trim().length < 3 ? "Nhập mã biên nhận" : null) : !/^\d+$/.test(f.total) ? "Nhập tổng theo biên nhận" : null} onClick={async () => { if (!draft) return; const r = await act.run(draft); if (r) { toast.push({ tone: r.data.matched === false ? "warning" : "success", title: r.data.matched === false ? "Đối soát lệch tổng; giữ trạng thái" : "Đã cập nhật" }); onDone(); } }}>Lưu</Button></>}>
      {draft ? (
        <div className="space-y-3">
          <Notice tone="info">Chỉ biên nhận nhập về mới xác nhận chấp nhận/từ chối. Hệ thống chưa nộp trực tiếp tới cơ quan.</Notice>
          {receipt ? (
            <>
              <Field label="Kết quả" htmlFor="rc-out"><Select id="rc-out" value={f.outcome} onChange={(e) => setF({ ...f, outcome: e.target.value })}><option value="accepted">Chấp nhận</option><option value="rejected">Từ chối</option></Select></Field>
              <Field label="Mã biên nhận" htmlFor="rc-ref"><Input id="rc-ref" value={f.receipt_ref} onChange={(e) => setF({ ...f, receipt_ref: e.target.value })} /></Field>
            </>
          ) : (
            <Field label={`Tổng ${mainKey === "pit" ? "thuế TNCN" : "BH người lao động"} theo biên nhận`} htmlFor="rc-total"><Input id="rc-total" inputMode="numeric" value={f.total} onChange={(e) => setF({ ...f, total: e.target.value })} /></Field>
          )}
          <Field label="Chứng cứ" htmlFor="rc-ev"><Textarea id="rc-ev" rows={2} value={f.evidence} onChange={(e) => setF({ ...f, evidence: e.target.value })} /></Field>
        </div>
      ) : null}
    </Modal>
  );
}

function ReviseDialog({ open, onClose, employmentId, current, onDone }: { open: boolean; onClose: () => void; employmentId: string; current: Profile | null; onDone: () => void }) {
  const init = () => ({ valid_from: "", resident: current?.resident ?? true, dependants: String(current?.dependants ?? 0), insurance_mode: current?.insurance_mode ?? "rule_pack", confirmed_ins_employee: current?.confirmed_ins_employee ?? "", confirmed_ins_employer: current?.confirmed_ins_employer ?? "", insurance_na_reason: current?.insurance_na_reason ?? "", pit_mode: current?.pit_mode ?? "progressive", pit_flat_rate: current?.pit_flat_rate ?? "", pit_none_reason: current?.pit_none_reason ?? "", evidence: "" });
  const [f, setF] = React.useState(init);
  React.useEffect(() => { if (open) setF(init()); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = useAction(async (key: string) => api.post("/statutory-profiles", { employment_id: employmentId, valid_from: f.valid_from, resident: f.resident, dependants: Number(f.dependants), insurance_mode: f.insurance_mode, confirmed_ins_employee: f.insurance_mode === "confirmed_amount" ? f.confirmed_ins_employee || null : null, confirmed_ins_employer: f.insurance_mode === "confirmed_amount" ? f.confirmed_ins_employer || null : null, insurance_na_reason: f.insurance_mode === "not_applicable" ? f.insurance_na_reason || null : null, pit_mode: f.pit_mode, pit_flat_rate: f.pit_mode === "flat" ? f.pit_flat_rate || null : null, pit_none_reason: f.pit_mode === "none" ? f.pit_none_reason || null : null, evidence: f.evidence, expected_current_version: current?.version ?? null }, key));
  return (
    <Modal open={open} onClose={onClose} title="Hồ sơ thuế/BH mới theo hiệu lực" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={!f.valid_from ? "Chọn ngày hiệu lực" : f.evidence.trim().length < 5 ? "Ghi chứng cứ" : null} onClick={async () => { if (await act.run()) onDone(); }}>Lưu bản mới</Button></>}>
      <div className="space-y-3">
        <Notice tone="info">Không sửa hồi tố: bản hiện tại đóng hiệu lực tại ngày bắt đầu của bản mới; kỳ lương chưa khoá sẽ báo "đầu vào thay đổi" khi chạy lại kiểm tra.</Notice>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <Field label="Hiệu lực từ" htmlFor="rv-vf" required><Input id="rv-vf" type="date" value={f.valid_from} onChange={(e) => setF({ ...f, valid_from: e.target.value })} /></Field>
          <Field label="Cư trú" htmlFor="rv-res"><Select id="rv-res" value={f.resident ? "1" : "0"} onChange={(e) => setF({ ...f, resident: e.target.value === "1" })}><option value="1">Cư trú</option><option value="0">Không cư trú</option></Select></Field>
          <Field label="Người phụ thuộc tính giảm trừ" htmlFor="rv-dep"><Input id="rv-dep" inputMode="numeric" value={f.dependants} onChange={(e) => setF({ ...f, dependants: e.target.value })} /></Field>
          <Field label="Bảo hiểm" htmlFor="rv-ins"><Select id="rv-ins" value={f.insurance_mode} onChange={(e) => setF({ ...f, insurance_mode: e.target.value })}>{Object.entries(INS_MODE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          {f.insurance_mode === "confirmed_amount" ? <><Field label="BH người lao động (xác nhận)" htmlFor="rv-ee"><Input id="rv-ee" inputMode="numeric" value={f.confirmed_ins_employee} onChange={(e) => setF({ ...f, confirmed_ins_employee: e.target.value })} /></Field><Field label="BH doanh nghiệp (xác nhận)" htmlFor="rv-er"><Input id="rv-er" inputMode="numeric" value={f.confirmed_ins_employer} onChange={(e) => setF({ ...f, confirmed_ins_employer: e.target.value })} /></Field></> : null}
          {f.insurance_mode === "not_applicable" ? <Field label="Lý do không thuộc đối tượng" htmlFor="rv-na" className="md:col-span-2"><Input id="rv-na" value={f.insurance_na_reason} onChange={(e) => setF({ ...f, insurance_na_reason: e.target.value })} /></Field> : null}
          <Field label="Khấu trừ thuế" htmlFor="rv-pit"><Select id="rv-pit" value={f.pit_mode} onChange={(e) => setF({ ...f, pit_mode: e.target.value })}>{Object.entries(PIT_MODE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          {f.pit_mode === "flat" ? <Field label="Tỷ lệ (vd 0.10)" htmlFor="rv-rate"><Input id="rv-rate" value={f.pit_flat_rate} onChange={(e) => setF({ ...f, pit_flat_rate: e.target.value })} /></Field> : null}
          {f.pit_mode === "none" ? <Field label="Lý do không khấu trừ" htmlFor="rv-none" className="md:col-span-2"><Input id="rv-none" value={f.pit_none_reason} onChange={(e) => setF({ ...f, pit_none_reason: e.target.value })} /></Field> : null}
        </div>
        <Field label="Chứng cứ" htmlFor="rv-ev" required><Textarea id="rv-ev" rows={2} value={f.evidence} onChange={(e) => setF({ ...f, evidence: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

function DependentDialog({ open, onClose, employmentId, onDone }: { open: boolean; onClose: () => void; employmentId: string; onDone: () => void }) {
  const toast = useToast();
  const init = () => ({ dependant_label: "", relation: "con", dependant_identifier: "", eligible_from: "", eligible_to: "", evidence_note: "" });
  const [f, setF] = React.useState(init);
  React.useEffect(() => { if (open) setF(init()); }, [open]);
  const act = useAction(async (key: string) => api.post<{ internal_duplicate: boolean; duplicate_check: { note: string } }>("/dependent-registrations", { employment_id: employmentId, dependant_label: f.dependant_label, relation: f.relation, dependant_identifier: f.dependant_identifier, eligible_from: f.eligible_from, eligible_to: f.eligible_to || null, evidence_note: f.evidence_note }, key));
  return (
    <Modal open={open} onClose={onClose} title="Đăng ký người phụ thuộc" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={f.dependant_label.trim().length < 2 ? "Nhập tên hiển thị" : !/^[0-9A-Za-z]{6,20}$/.test(f.dependant_identifier) ? "Mã định danh 6-20 ký tự chữ/số" : !/^\d{4}-\d{2}$/.test(f.eligible_from) ? "Chọn tháng bắt đầu" : f.evidence_note.trim().length < 5 ? "Ghi chứng cứ" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: r.data.internal_duplicate ? "warning" : "success", title: r.data.internal_duplicate ? "Đã đăng ký: trùng nội bộ, cần đối chiếu" : "Đã đăng ký, chờ xác nhận", detail: r.data.duplicate_check.note }); onDone(); } }}>Đăng ký</Button></>}>
      <div className="space-y-3">
        <Notice tone="info">Mã định danh chỉ dùng để phát hiện trùng trong doanh nghiệp; hệ thống lưu dạng mã hoá một chiều và không kiểm tra cơ sở dữ liệu toàn quốc.</Notice>
        <Field label="Tên hiển thị" htmlFor="dp-name" required><Input id="dp-name" value={f.dependant_label} onChange={(e) => setF({ ...f, dependant_label: e.target.value })} /></Field>
        <Field label="Quan hệ" htmlFor="dp-rel"><Select id="dp-rel" value={f.relation} onChange={(e) => setF({ ...f, relation: e.target.value })}>{["con", "vợ/chồng", "cha/mẹ", "khác"].map((x) => <option key={x} value={x}>{x}</option>)}</Select></Field>
        <Field label="Mã định danh (không hiển thị lại)" htmlFor="dp-id" required><Input id="dp-id" autoComplete="off" value={f.dependant_identifier} onChange={(e) => setF({ ...f, dependant_identifier: e.target.value.trim() })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Tính từ tháng" htmlFor="dp-from" required><Input id="dp-from" type="month" value={f.eligible_from} onChange={(e) => setF({ ...f, eligible_from: e.target.value })} /></Field>
          <Field label="Đến tháng (tuỳ chọn)" htmlFor="dp-to"><Input id="dp-to" type="month" value={f.eligible_to} onChange={(e) => setF({ ...f, eligible_to: e.target.value })} /></Field>
        </div>
        <Field label="Chứng cứ" htmlFor="dp-ev" required><Input id="dp-ev" value={f.evidence_note} onChange={(e) => setF({ ...f, evidence_note: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}
