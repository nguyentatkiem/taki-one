"use client";
/** S32 Thư viện KPI và định nghĩa đo: hướng tốt, tử/mẫu, nguồn, cửa sổ, mẫu tối thiểu, trần, xử lý thiếu dữ liệu, quality gate. */
import * as React from "react";
import { ArrowDownRight, ArrowUpRight, Calculator, Check, CheckCircle2, Database, Gauge, Info, Plus, Search, Settings2, Target, XCircle } from "lucide-react";
import { AuditTimeline, Button, Card, CheckList, ConfirmDialog, EmptyState, Field, Input, Modal, Select, StateBadge, StatusBadge, Tabs, Textarea, useToast, cn } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { api, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { dateTime, number } from "@/lib/format";
import { ConflictBanner, DIRECTION_LABEL, RuleNotice, UNIT_LABEL, errorText, fmtScore } from "./g6-shared";

interface Def {
  id: string; code: string; name: string; unit: string; direction: string; numerator: string | null; denominator: string | null; aggregation: string; source: string; window_desc: string; frequency: string; data_lag_days: number; min_sample: number | null; owner: string; cap: string | null;
  target_lo: string | null; target_hi: string | null; zero_actual_score: string | null; zero_target_penalty_score: string | null; missing_policy: string; quality_gate: string | null; revision: number; status: string; version: number; description: string | null; formula: string | null; measure_kind: string | null;
  job_families: string[] | null; supersedes_id: string | null; created_by: string | null; approved_by: string | null; approved_at: string | null; updated_at: string | null; usage_count: number;
}
interface Resp { items: Def[]; history: { action: string; object_id: string; summary: string; reason: string | null; actor_name: string | null; occurred_at: string }[] }
interface Validation { ok: boolean; target: string | null; checks: { code: string; ok: boolean; message: string }[]; cases: { label: string; value: string | null; sample_size: number | null; status: string; score: string | null; capped: boolean; reason: string | null }[] }

const AGG: Record<string, string> = { sum: "Tổng", ratio_of_sums: "Tỷ lệ của tổng", mean: "Trung bình", count_distinct: "Đếm không trùng", rubric: "Rubric có bằng chứng" };
const FREQ: Record<string, string> = { weekly: "Hằng tuần", monthly: "Hằng tháng", quarterly: "Hằng quý" };
const KIND: Record<string, string> = { outcome: "Kết quả", quality: "Chất lượng", timeliness: "Đúng hạn", cost: "Chi phí", milestone: "Mốc" };

function DirectionBadge({ d }: { d: string }) {
  if (d === "lower_better") return <StatusBadge tone="danger" icon={<ArrowDownRight className="h-3.5 w-3.5" />}>Thấp hơn tốt</StatusBadge>;
  if (d === "higher_better") return <StatusBadge tone="success" icon={<ArrowUpRight className="h-3.5 w-3.5" />}>Cao hơn tốt</StatusBadge>;
  return <StatusBadge tone="info" icon={<Target className="h-3.5 w-3.5" />}>{DIRECTION_LABEL[d] ?? d}</StatusBadge>;
}

function Ro({ label, value, wide }: { label: string; value: React.ReactNode; wide?: boolean }) {
  return (
    <div className={cn("min-w-0", wide && "sm:col-span-2")}>
      <p className="text-xs font-semibold text-muted">{label}</p>
      <div className="mt-1 rounded-md border border-border bg-subtle/60 px-3 py-2 text-sm text-navy">{value ?? <span className="text-muted">N/A</span>}</div>
    </div>
  );
}

export function G6Metrics() {
  const { can, canAny } = useSession();
  const toast = useToast();
  const [f, setF] = useUrlState({ tab: "library", q: "", status: "all", id: "" });
  const state = useApi<Resp>(`/metric-definitions${f.status !== "all" ? `?status=${f.status}` : ""}`);
  const [openCreate, setOpenCreate] = React.useState<null | { supersedes?: Def }>(null);
  const [openValidate, setOpenValidate] = React.useState(false);
  const [openApprove, setOpenApprove] = React.useState(false);
  const [conflict, setConflict] = React.useState<ApiError | null>(null);
  const items = (state.data?.items ?? []).filter((d) => !f.q || `${d.code} ${d.name} ${d.source}`.toLowerCase().includes(f.q.toLowerCase()));
  const sel = items.find((d) => d.id === f.id) ?? items.find((d) => d.code === "KPI-OT") ?? items[0] ?? null;
  const approve = useAction(async (key: string, d: Def) => {
    try {
      return await api.post(`/metric-definitions/${d.id}/approve`, { expected_version: d.version }, key);
    } catch (e) {
      if ((e as ApiError).code === "VERSION_CONFLICT") setConflict(e as ApiError);
      throw e;
    }
  });
  const canManage = can("performance.manage");
  const canApprove = canAny("performance.manage", "org.approve");

  return (
    <div className="space-y-5">
      <PageHeader
        title="Thư viện KPI và định nghĩa đo"
        subtitle="Định nghĩa metric, hướng tốt, nguồn, mẫu số, trọng số, giới hạn và chất lượng dữ liệu."
        actions={
          <>
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setOpenCreate({})} disabledReason={canManage ? null : "Chỉ quản trị hiệu suất tạo KPI"}>Tạo KPI</Button>
            <Button icon={<Calculator className="h-4 w-4" />} onClick={() => setOpenValidate(true)} disabledReason={sel ? null : "Chọn KPI để kiểm tra"}>Kiểm tra công thức</Button>
            <Button variant="primary" icon={<Check className="h-4 w-4" />} onClick={() => setOpenApprove(true)} disabledReason={!canApprove ? "Bạn không có quyền duyệt định nghĩa" : !sel ? "Chọn KPI" : sel.status !== "draft" ? "Chỉ duyệt bản nháp" : null}>Duyệt định nghĩa</Button>
          </>
        }
      />
      <Tabs value={f.tab as "library" | "history"} onChange={(v) => setF({ tab: v })} tabs={[{ key: "library", label: "Thư viện KPI" }, { key: "history", label: "Lịch sử duyệt định nghĩa" }]} />
      <ConflictBanner error={conflict} onReload={() => { setConflict(null); state.reload(); }} />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(d) =>
          f.tab === "history" ? (
            <Card title="Lịch sử tạo và duyệt định nghĩa">
              {d.history.length ? <AuditTimeline items={d.history.map((h) => ({ at: dateTime(h.occurred_at), title: h.summary, actor: h.actor_name ?? undefined, detail: h.reason ?? undefined, tone: h.action.endsWith("approve") ? "success" : undefined }))} /> : <EmptyState title="Chưa có lịch sử trong hệ thống" description="Định nghĩa minh hoạ được nạp sẵn; tạo hoặc duyệt KPI để ghi lịch sử." />}
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
              <Card className="xl:col-span-2" bodyClassName="p-4">
                <div className="mb-3 flex flex-col gap-2 sm:flex-row">
                  <label className="relative flex-1">
                    <span className="sr-only">Tìm KPI</span>
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
                    <Input value={f.q} onChange={(e) => setF({ q: e.target.value || null })} placeholder="Tìm KPI (tên, mã, nguồn...)" className="pl-9" />
                  </label>
                  <label className="sm:w-44">
                    <span className="sr-only">Trạng thái</span>
                    <Select value={f.status} onChange={(e) => setF({ status: e.target.value, id: null })}>
                      <option value="all">Tất cả trạng thái</option>
                      <option value="active">Đang dùng</option>
                      <option value="draft">Nháp</option>
                      <option value="retired">Ngừng dùng</option>
                    </Select>
                  </label>
                </div>
                {items.length ? (
                  <ul className="space-y-2" aria-label="Danh sách KPI">
                    {items.map((m) => (
                      <li key={m.id}>
                        <button type="button" onClick={() => setF({ id: m.id })} aria-pressed={sel?.id === m.id} className={cn("flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-primary", sel?.id === m.id ? "border-primary bg-primary-soft" : "border-border hover:bg-subtle")}>
                          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary"><Gauge className="h-5 w-5" aria-hidden /></span>
                          <span className="min-w-0 flex-1">
                            <span className="block font-semibold text-navy">{m.name}</span>
                            <span className="block text-xs text-muted">{m.code} · bản {m.revision} · {UNIT_LABEL[m.unit] ?? m.unit} · dùng trong {m.usage_count} scorecard</span>
                            <span className="mt-1.5 flex flex-wrap gap-1.5"><DirectionBadge d={m.direction} /><StateBadge state={m.status} label={m.status === "active" ? "Đã duyệt" : m.status === "draft" ? "Nháp" : "Ngừng dùng"} /></span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <EmptyState title="Không có KPI phù hợp" description="Đổi bộ lọc hoặc tạo KPI mới." />
                )}
              </Card>
              <div className="xl:col-span-3">
                {sel ? (
                  <Card
                    title={<span className="flex flex-wrap items-center gap-2">{sel.name}<StateBadge state={sel.status} label={sel.status === "active" ? "Đã duyệt" : sel.status === "draft" ? "Nháp, chờ duyệt" : "Ngừng dùng"} /></span>}
                    subtitle={`Mã KPI: ${sel.code} · bản ${sel.revision} · cập nhật ${dateTime(sel.updated_at)}${sel.approved_at ? ` · duyệt ${dateTime(sel.approved_at)}` : ""}`}
                    actions={<Button size="sm" icon={<Settings2 className="h-4 w-4" />} onClick={() => setOpenCreate({ supersedes: sel })} disabledReason={!canManage ? "Chỉ quản trị hiệu suất tạo bản sửa" : sel.status !== "active" ? "Chỉ tạo bản sửa từ bản đang dùng" : null}>Tạo bản sửa</Button>}
                  >
                    <div className="space-y-5">
                      {sel.supersedes_id ? <p className="rounded-md bg-warning-soft px-3 py-2 text-xs text-warning">Bản sửa của định nghĩa đang dùng. Scorecard đã giao vẫn giữ bản cũ; bản này chỉ áp dụng cho giao mới sau khi duyệt.</p> : null}
                      <section>
                        <h3 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-navy"><Info className="h-4 w-4 text-primary" aria-hidden />Thông tin chung</h3>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <Ro label="Tên KPI" value={sel.name} />
                          <Ro label="Hướng tốt" value={<DirectionBadge d={sel.direction} />} />
                          <Ro label="Loại đo" value={KIND[sel.measure_kind ?? ""] ?? sel.measure_kind} />
                          <Ro label="Owner định nghĩa" value={sel.owner} />
                          <Ro label="Nhóm nghề áp dụng" value={(sel.job_families ?? []).join(", ") || "N/A"} wide />
                        </div>
                      </section>
                      <section>
                        <h3 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-navy"><Calculator className="h-4 w-4 text-primary" aria-hidden />Định nghĩa và công thức đo</h3>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <Ro label="Công thức" value={sel.formula} wide />
                          <Ro label="Tử số" value={sel.numerator} />
                          <Ro label="Mẫu số" value={sel.denominator ?? (sel.unit === "ratio" ? null : "Không áp dụng")} />
                          <Ro label="Nguồn dữ liệu" value={<span className="inline-flex items-center gap-1"><Database className="h-3.5 w-3.5" aria-hidden />{sel.source}</span>} />
                          <Ro label="Cửa sổ đo" value={sel.window_desc} />
                          <Ro label="Tổng hợp" value={AGG[sel.aggregation] ?? sel.aggregation} />
                          <Ro label="Tần suất / độ trễ dữ liệu" value={`${FREQ[sel.frequency] ?? sel.frequency} · trễ ${sel.data_lag_days} ngày`} />
                        </div>
                      </section>
                      <section>
                        <h3 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-navy"><Target className="h-4 w-4 text-primary" aria-hidden />Thiết lập đánh giá</h3>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                          <Ro label="Giới hạn (trần điểm)" value={sel.cap ? `${number(Number(sel.cap))}` : "Không đặt"} />
                          <Ro label="Mẫu tối thiểu" value={sel.min_sample ?? "Không yêu cầu"} />
                          <Ro label="Kết quả khi thiếu dữ liệu" value="N/A (giữ coverage)" />
                          <Ro label="Dải mục tiêu" value={sel.direction === "range" ? `${sel.target_lo} đến ${sel.target_hi}` : "Theo scorecard"} />
                          {sel.direction === "lower_better" ? <Ro label="Thực tế = 0" value={`${sel.zero_actual_score ?? "N/A"} điểm`} /> : null}
                          {sel.direction === "lower_better" ? <Ro label="Mục tiêu = 0, thực tế > 0" value={`${sel.zero_target_penalty_score ?? "N/A"} điểm`} /> : null}
                          <Ro label="Quality gate" value={sel.quality_gate} wide />
                        </div>
                        <p className="mt-2 text-xs text-muted">Trọng số không thuộc định nghĩa KPI: trọng số được chốt trong từng scorecard (tổng 100%) trước kỳ.</p>
                      </section>
                    </div>
                  </Card>
                ) : (
                  <EmptyState title="Chọn KPI để xem định nghĩa" />
                )}
              </div>
            </div>
          )
        }
      </ApiState>
      <RuleNotice>Thiếu dữ liệu là N/A; không đổi thành 0 hoặc tự chuẩn hoá lại trọng số. Không dùng số tin nhắn, click chuột hoặc giờ online làm chỉ số hiệu quả mặc định.</RuleNotice>

      {sel ? <ValidateDialog open={openValidate} onClose={() => setOpenValidate(false)} def={sel} /> : null}
      <CreateDefinition open={openCreate !== null} supersedes={openCreate?.supersedes ?? null} onClose={() => setOpenCreate(null)} onDone={(id) => { setOpenCreate(null); setF({ id, status: "all" }); state.reload(); }} />
      <ConfirmDialog
        open={openApprove && Boolean(sel)}
        onClose={() => setOpenApprove(false)}
        title="Duyệt định nghĩa KPI"
        confirmLabel="Duyệt định nghĩa"
        loading={approve.pending}
        description={sel ? <div className="space-y-1 text-sm"><p><b>{sel.name}</b> ({sel.code}, bản {sel.revision}, phiên bản v{sel.version})</p><p>{sel.formula}</p>{sel.supersedes_id ? <p className="text-xs text-muted">Bản cũ sẽ ngừng dùng cho giao mới; scorecard đang dùng giữ nguyên bản cũ.</p> : null}<p className="text-xs text-muted">Người tạo định nghĩa không tự duyệt.</p></div> : null}
        onConfirm={async () => {
          if (!sel) return;
          const r = await approve.run(sel);
          setOpenApprove(false);
          if (r) toast.push({ tone: "success", title: "Đã duyệt định nghĩa KPI" });
          state.reload();
        }}
      />
    </div>
  );
}

function ValidateDialog({ open, onClose, def }: { open: boolean; onClose: () => void; def: Def }) {
  const [target, setTarget] = React.useState("");
  const [res, setRes] = React.useState<Validation | null>(null);
  React.useEffect(() => { if (open) { setRes(null); setTarget(def.direction === "range" ? "" : def.unit === "ratio" ? "0.9" : def.unit === "VND" ? "100000000" : "100"); } }, [open, def]);
  const run = useAction(async (key: string) => { void key; const r = await api.post<Validation>("/metric-validations", { metric_definition_id: def.id, target: def.direction === "range" ? null : target || null }); setRes(r.data); return r; });
  return (
    <Modal open={open} onClose={onClose} title={`Kiểm tra công thức: ${def.name}`} size="lg" footer={<><Button onClick={onClose}>Đóng</Button><Button variant="primary" icon={<Calculator className="h-4 w-4" />} loading={run.pending} onClick={() => run.run()}>Chạy kiểm tra</Button></>}>
      <div className="space-y-4">
        {def.direction !== "range" ? <Field label="Mục tiêu giả định" htmlFor="val-target" hint={def.unit === "ratio" ? "Tỷ lệ dạng thập phân, ví dụ 0.9 = 90%" : undefined}><Input id="val-target" inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} /></Field> : null}
        <p className="text-sm text-muted">Thử các ca: đạt mục tiêu, thực tế bằng 0, thiếu dữ liệu, vượt trần, mẫu nhỏ. Không ghi dữ liệu.</p>
        {res ? (
          <>
            <CheckList items={res.checks.map((c) => ({ label: c.message, ok: c.ok, detail: c.code }))} />
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-sm">
                <caption className="sr-only">Kết quả thử</caption>
                <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2">Ca thử</th><th className="px-3 py-2 text-right">Giá trị</th><th className="px-3 py-2 text-right">Mẫu</th><th className="px-3 py-2">Trạng thái</th><th className="px-3 py-2 text-right">Điểm</th><th className="px-3 py-2">Ghi chú</th></tr></thead>
                <tbody>
                  {res.cases.map((c) => (
                    <tr key={c.label} className="border-t border-border">
                      <td className="px-3 py-2 font-medium">{c.label}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{c.value ?? "N/A"}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{c.sample_size ?? "N/A"}</td>
                      <td className="px-3 py-2">{c.status === "scored" ? <StatusBadge tone="success">Tính điểm</StatusBadge> : c.status === "provisional" ? <StatusBadge tone="warning">Tạm tính</StatusBadge> : <StatusBadge tone="neutral">N/A</StatusBadge>}</td>
                      <td className="px-3 py-2 text-right font-semibold tabular-nums">{fmtScore(c.score)}{c.capped ? <span className="ml-1 text-xs text-warning">(chạm trần)</span> : null}</td>
                      <td className="px-3 py-2 text-xs text-muted">{c.reason ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="flex items-center gap-1.5 text-sm font-semibold">{res.ok ? <CheckCircle2 className="h-4 w-4 text-success" aria-hidden /> : <XCircle className="h-4 w-4 text-danger" aria-hidden />}{res.ok ? "Định nghĩa đạt các kiểm tra" : "Còn điểm cần sửa trong định nghĩa"}</p>
          </>
        ) : null}
      </div>
    </Modal>
  );
}

const blank = { code: "", name: "", unit: "ratio", direction: "higher_better", numerator: "", denominator: "", aggregation: "ratio_of_sums", source: "", window_desc: "Tháng dương lịch (ngày 01 đến cuối tháng)", frequency: "monthly", data_lag_days: "1", min_sample: "", owner: "", cap: "120", target_lo: "", target_hi: "", zero_actual_score: "", zero_target_penalty_score: "0", quality_gate: "", description: "", formula: "", measure_kind: "outcome", job_families: "" };

function CreateDefinition({ open, supersedes, onClose, onDone }: { open: boolean; supersedes: Def | null; onClose: () => void; onDone: (id: string) => void }) {
  const toast = useToast();
  const [v, setV] = React.useState(blank);
  React.useEffect(() => {
    if (!open) return;
    if (supersedes) setV({ ...blank, code: supersedes.code, name: supersedes.name, unit: supersedes.unit, direction: supersedes.direction, numerator: supersedes.numerator ?? "", denominator: supersedes.denominator ?? "", aggregation: supersedes.aggregation, source: supersedes.source, window_desc: supersedes.window_desc, frequency: supersedes.frequency, data_lag_days: String(supersedes.data_lag_days), min_sample: supersedes.min_sample ? String(supersedes.min_sample) : "", owner: supersedes.owner, cap: supersedes.cap ?? "", target_lo: supersedes.target_lo ?? "", target_hi: supersedes.target_hi ?? "", zero_actual_score: supersedes.zero_actual_score ?? "", zero_target_penalty_score: supersedes.zero_target_penalty_score ?? "0", quality_gate: supersedes.quality_gate ?? "", description: supersedes.description ?? "", formula: supersedes.formula ?? "", measure_kind: supersedes.measure_kind ?? "outcome", job_families: (supersedes.job_families ?? []).join(", ") });
    else setV(blank);
  }, [open, supersedes]);
  const set = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV((s) => ({ ...s, [k]: e.target.value }));
  const act = useAction(async (key: string) =>
    api.post<{ id: string }>("/metric-definitions", {
      code: v.code.trim().toUpperCase(), name: v.name, unit: v.unit, direction: v.direction, numerator: v.numerator || null, denominator: v.denominator || null, aggregation: v.aggregation, source: v.source, window_desc: v.window_desc, frequency: v.frequency,
      data_lag_days: Number(v.data_lag_days || 0), min_sample: v.min_sample ? Number(v.min_sample) : null, owner: v.owner, cap: v.cap || null, target_lo: v.direction === "range" ? v.target_lo || null : null, target_hi: v.direction === "range" ? v.target_hi || null : null,
      zero_actual_score: v.direction === "lower_better" ? v.zero_actual_score || null : null, zero_target_penalty_score: v.direction === "lower_better" ? v.zero_target_penalty_score || null : null, missing_policy: "null_with_coverage", quality_gate: v.quality_gate, description: v.description || null, formula: v.formula, measure_kind: v.measure_kind,
      job_families: v.job_families.split(",").map((x) => x.trim()).filter(Boolean), supersedes_id: supersedes?.id ?? null
    }, key)
  );
  const fe = act.error?.fieldErrors ?? {};
  return (
    <Modal open={open} onClose={onClose} title={supersedes ? `Tạo bản sửa: ${supersedes.code}` : "Tạo KPI"} size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã tạo định nghĩa nháp", detail: "Người khác duyệt trước khi dùng" }); onDone(r.data.id); } }}>Lưu nháp</Button></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Mã KPI" htmlFor="md-code" required error={fe.code}><Input id="md-code" value={v.code} disabled={Boolean(supersedes)} onChange={set("code")} placeholder="KPI-XXX" /></Field>
        <Field label="Tên KPI" htmlFor="md-name" required error={fe.name}><Input id="md-name" value={v.name} onChange={set("name")} /></Field>
        <Field label="Đơn vị" htmlFor="md-unit"><Select id="md-unit" value={v.unit} onChange={set("unit")}>{Object.entries(UNIT_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
        <Field label="Hướng tốt" htmlFor="md-dir"><Select id="md-dir" value={v.direction} onChange={set("direction")}>{Object.entries(DIRECTION_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
        <Field label="Tử số" htmlFor="md-num"><Input id="md-num" value={v.numerator} onChange={set("numerator")} /></Field>
        <Field label="Mẫu số" htmlFor="md-den" error={fe.denominator}><Input id="md-den" value={v.denominator} onChange={set("denominator")} /></Field>
        <Field label="Cách tổng hợp" htmlFor="md-agg"><Select id="md-agg" value={v.aggregation} onChange={set("aggregation")}>{Object.entries(AGG).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
        <Field label="Nguồn dữ liệu" htmlFor="md-src" required><Input id="md-src" value={v.source} onChange={set("source")} placeholder="CRM, Helpdesk, khảo sát..." /></Field>
        <Field label="Cửa sổ đo" htmlFor="md-win"><Input id="md-win" value={v.window_desc} onChange={set("window_desc")} /></Field>
        <Field label="Tần suất" htmlFor="md-freq"><Select id="md-freq" value={v.frequency} onChange={set("frequency")}>{Object.entries(FREQ).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
        <Field label="Độ trễ dữ liệu (ngày)" htmlFor="md-lag"><Input id="md-lag" type="number" min={0} value={v.data_lag_days} onChange={set("data_lag_days")} /></Field>
        <Field label="Mẫu tối thiểu" htmlFor="md-min" hint="Dưới mẫu này KPI chỉ là tạm tính"><Input id="md-min" type="number" min={1} value={v.min_sample} onChange={set("min_sample")} /></Field>
        <Field label="Trần điểm" htmlFor="md-cap" error={fe.cap}><Input id="md-cap" inputMode="decimal" value={v.cap} onChange={set("cap")} /></Field>
        <Field label="Owner định nghĩa" htmlFor="md-owner" required><Input id="md-owner" value={v.owner} onChange={set("owner")} /></Field>
        {v.direction === "range" ? <><Field label="Cận dưới dải" htmlFor="md-lo" error={fe.target_lo}><Input id="md-lo" inputMode="decimal" value={v.target_lo} onChange={set("target_lo")} /></Field><Field label="Cận trên dải" htmlFor="md-hi"><Input id="md-hi" inputMode="decimal" value={v.target_hi} onChange={set("target_hi")} /></Field></> : null}
        {v.direction === "lower_better" ? <><Field label="Điểm khi thực tế = 0" htmlFor="md-z" error={fe.zero_actual_score} hint="Bắt buộc với KPI thấp hơn tốt; không chia 0"><Input id="md-z" inputMode="decimal" value={v.zero_actual_score} onChange={set("zero_actual_score")} /></Field><Field label="Điểm khi mục tiêu = 0 mà thực tế > 0" htmlFor="md-zt"><Input id="md-zt" inputMode="decimal" value={v.zero_target_penalty_score} onChange={set("zero_target_penalty_score")} /></Field></> : null}
        <Field label="Loại đo" htmlFor="md-kind"><Select id="md-kind" value={v.measure_kind} onChange={set("measure_kind")}>{Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
        <Field label="Nhóm nghề áp dụng (phân cách dấu phẩy)" htmlFor="md-fam"><Input id="md-fam" value={v.job_families} onChange={set("job_families")} /></Field>
        <Field label="Công thức" htmlFor="md-formula" required className="sm:col-span-2"><Input id="md-formula" value={v.formula} onChange={set("formula")} /></Field>
        <Field label="Quality gate (chống gian lận, khử trùng)" htmlFor="md-qg" required className="sm:col-span-2"><Textarea id="md-qg" rows={2} value={v.quality_gate} onChange={set("quality_gate")} /></Field>
        <Field label="Mô tả" htmlFor="md-desc" className="sm:col-span-2"><Textarea id="md-desc" rows={2} value={v.description} onChange={set("description")} /></Field>
        <p className="text-xs text-muted sm:col-span-2">Kết quả khi thiếu dữ liệu: N/A, giữ coverage (cố định theo quy tắc hệ thống).</p>
        {act.error ? <p className="text-sm text-danger sm:col-span-2" role="alert">{errorText(act.error)}</p> : null}
      </div>
    </Modal>
  );
}
