"use client";
/** S31 Chiến lược và cây mục tiêu OKR: công ty → đơn vị → cá nhân; KR có nguồn, không cộng thô khác đơn vị. */
import * as React from "react";
import { CheckCircle2, ChevronDown, ChevronRight, Link2, ListTree, Plus, Table2, Target, UserRound, Calendar, Building2, Users } from "lucide-react";
import { Button, Card, ConfirmDialog, EmptyState, Field, Input, Modal, ProgressBar, SegmentedControl, Select, StatusBadge, Textarea, useToast, cn } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { api, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { number, percent, date } from "@/lib/format";
import { ConflictBanner, LabeledSelect, RuleNotice, errorText } from "./g6-shared";

interface KR { id: string; code: string; title: string; unit_label: string; direction: string; baseline: string | null; target: string; current_value: string | null; current_as_of: string | null; source: string; progress: string | null; health: string; owner: { full_name: string | null }; missing_reason: string | null }
interface Obj { id: string; parent_id: string | null; level: "company" | "unit" | "individual"; alignment_type: string; title: string; description: string | null; period: string; period_from: string; period_to: string; owner: { employment_id: string; employee_code: string | null; full_name: string | null; position_title: string | null }; unit_id: string | null; unit_name: string | null; status: string; progress: string | null; progress_note: string | null; progress_method: string; baseline_hash: string | null; version: number; key_results: KR[]; children: string[]; health: string }
interface Resp { summary: { period: string; period_from: string; period_to: string; expected_progress: string | null; objectives: number; draft: number; active: number; key_results: number; kr_no_data: number }; items: Obj[] }

const HEALTH: Record<string, { tone: "success" | "info" | "warning" | "neutral"; label: string }> = { ahead: { tone: "success", label: "Vượt tiến độ" }, on_track: { tone: "info", label: "Đúng kế hoạch" }, at_risk: { tone: "warning", label: "Cần chú ý" }, no_data: { tone: "neutral", label: "Chưa có số liệu" } };
const OBJ_STATUS: Record<string, { tone: "success" | "pending" | "neutral"; label: string }> = { active: { tone: "success", label: "Đang thực hiện" }, draft: { tone: "pending", label: "Nháp, chờ duyệt kỳ" }, closed: { tone: "neutral", label: "Đã đóng" }, cancelled: { tone: "neutral", label: "Đã huỷ" } };
const LEVEL_LABEL: Record<string, string> = { company: "Công ty", unit: "Đơn vị", individual: "Cá nhân" };
const QUARTERS = ["2026-Q3", "2026-Q4", "2027-Q1"];

function HealthBadge({ h }: { h: string }) {
  const x = HEALTH[h] ?? HEALTH.no_data;
  return <StatusBadge tone={x.tone}>{x.label}</StatusBadge>;
}

function Progress({ v }: { v: string | null }) {
  if (v === null) return <span className="text-xs text-muted">Chưa có số liệu</span>;
  return (
    <div className="min-w-[96px]">
      <span className="text-xs font-bold tabular-nums text-navy">{percent(Number(v), 0)}</span>
      <ProgressBar value={Math.min(1, Math.max(0, Number(v)))} label="Tiến độ" />
    </div>
  );
}

function krTarget(k: KR) {
  return `${k.direction === "decrease" ? "≤ " : ""}${number(Number(k.target), 2)} ${k.unit_label}`;
}

interface KrDraft { title: string; unit_label: string; direction: "increase" | "decrease"; baseline: string; target: string; source: string }
const emptyKr = (): KrDraft => ({ title: "", unit_label: "", direction: "increase", baseline: "0", target: "", source: "" });

export function G6Strategy() {
  const { canAny } = useSession();
  const toast = useToast();
  const [f, setF] = useUrlState({ period: "2026-Q4", view: "tree" });
  const state = useApi<Resp>(`/objectives?period=${f.period}`);
  const [selected, setSelected] = React.useState<string | null>(null);
  const [collapsed, setCollapsed] = React.useState<Record<string, boolean>>({});
  const [openCreate, setOpenCreate] = React.useState(false);
  const [openKr, setOpenKr] = React.useState(false);
  const [openApprove, setOpenApprove] = React.useState(false);
  const [conflict, setConflict] = React.useState<ApiError | null>(null);
  const canCreate = canAny("performance.manage", "scorecard.manage", "org.approve");
  const canApprove = canAny("performance.manage", "org.approve");

  React.useEffect(() => setSelected(null), [f.period]);

  const approve = useAction(async (key: string, o: Obj) => {
    try {
      return await api.post(`/objectives/${o.id}/approve`, { expected_version: o.version }, key);
    } catch (e) {
      if ((e as ApiError).code === "VERSION_CONFLICT") setConflict(e as ApiError);
      throw e;
    }
  });
  const items = state.data?.items ?? [];
  const sel = items.find((o) => o.id === selected) ?? null;
  const company = items.find((o) => o.level === "company") ?? null;
  const roots = items.filter((o) => !o.parent_id || !items.some((p) => p.id === o.parent_id));

  const draftReason = !sel ? "Chọn một mục tiêu trong cây trước" : sel.status !== "draft" ? "Mục tiêu đã duyệt kỳ (có baseline); không sửa bản đã chốt" : null;

  const renderRow = (o: Obj, depth: number): React.ReactNode => {
    const isOpen = !collapsed[o.id];
    const kids = items.filter((c) => c.parent_id === o.id);
    return (
      <React.Fragment key={o.id}>
        <tr onClick={() => setSelected(o.id)} className={cn("cursor-pointer border-t border-border", selected === o.id ? "bg-primary-soft/60" : o.level === "company" ? "bg-subtle/60" : "bg-surface hover:bg-primary-soft/30")}>
          <td className="py-2.5 pr-3" style={{ paddingLeft: 12 + depth * 22 }}>
            <div className="flex items-start gap-2">
              <button type="button" aria-label={isOpen ? "Thu gọn" : "Mở rộng"} aria-expanded={isOpen} onClick={(e) => { e.stopPropagation(); setCollapsed((c) => ({ ...c, [o.id]: isOpen })); }} className="mt-0.5 rounded text-muted hover:text-primary">
                {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
              </button>
              {o.level === "company" ? <Building2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden /> : o.level === "unit" ? <Users className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden /> : <UserRound className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />}
              <span className="font-semibold text-navy">
                <span className="text-xs font-bold text-muted">O ({LEVEL_LABEL[o.level]}): </span>
                {o.title}
              </span>
            </div>
          </td>
          <td className="px-3 py-2.5 text-sm"><span className="block font-medium text-navy">{o.owner.full_name ?? "N/A"}</span><span className="text-xs text-muted">{o.owner.position_title ?? ""}</span></td>
          <td className="px-3 py-2.5 text-sm">{o.unit_name ?? "N/A"}</td>
          <td className="px-3 py-2.5"><StatusBadge tone="neutral" icon={false}>{o.period.replace("-", " ")}</StatusBadge></td>
          <td className="px-3 py-2.5 text-sm text-muted">Không cộng KR</td>
          <td className="px-3 py-2.5"><Progress v={o.progress} /></td>
          <td className="px-3 py-2.5"><StatusBadge tone={OBJ_STATUS[o.status]?.tone ?? "neutral"}>{OBJ_STATUS[o.status]?.label ?? o.status}</StatusBadge></td>
        </tr>
        {isOpen
          ? o.key_results.map((k) => (
              <tr key={k.id} className="border-t border-border bg-surface">
                <td className="py-2 pr-3 text-sm" style={{ paddingLeft: 40 + depth * 22 }}>
                  <span className="inline-flex items-center gap-1.5"><Target className="h-4 w-4 text-primary" aria-hidden />{k.code}: {k.title}</span>
                </td>
                <td className="px-3 py-2 text-sm">{k.owner.full_name ?? "N/A"}</td>
                <td className="px-3 py-2 text-sm">{o.unit_name ?? "N/A"}</td>
                <td className="px-3 py-2 text-xs text-muted">{k.source}</td>
                <td className="px-3 py-2 text-sm tabular-nums">{krTarget(k)}</td>
                <td className="px-3 py-2"><Progress v={k.progress} /></td>
                <td className="px-3 py-2"><HealthBadge h={k.health} /></td>
              </tr>
            ))
          : null}
        {isOpen ? kids.map((c) => renderRow(c, depth + 1)) : null}
      </React.Fragment>
    );
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Chiến lược và cây mục tiêu OKR"
        subtitle="Liên kết mục tiêu công ty, phòng ban và cá nhân, có owner và kỳ đo."
        actions={
          <>
            <LabeledSelect label="Kỳ đo" value={f.period} onChange={(v) => setF({ period: v })} options={QUARTERS.map((q) => ({ value: q, label: `Quý ${q.slice(-1)}/${q.slice(0, 4)}` }))} className="w-40" />
            <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setOpenCreate(true)} disabledReason={canCreate ? null : "Bạn không có quyền tạo mục tiêu"}>Tạo mục tiêu</Button>
            <Button icon={<Link2 className="h-4 w-4" />} onClick={() => setOpenKr(true)} disabledReason={!canCreate ? "Bạn không có quyền liên kết KR" : draftReason}>Liên kết KR</Button>
            <Button icon={<CheckCircle2 className="h-4 w-4" />} onClick={() => setOpenApprove(true)} disabledReason={!canApprove ? "Chỉ HR hiệu suất hoặc lãnh đạo duyệt kỳ" : draftReason}>Duyệt kỳ</Button>
          </>
        }
      />
      <RuleNotice title="Lưu ý">Mục tiêu và KPI vận hành khác nhau; không cộng điểm khác đơn vị trực tiếp. Tiến độ mục tiêu là đánh giá của owner, tiến độ KR tính riêng theo nguồn.</RuleNotice>
      <ConflictBanner error={conflict} onReload={() => { setConflict(null); state.reload(); }} />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(d) =>
          !d.items.length ? (
            <EmptyState title="Chưa có mục tiêu trong kỳ" description="Tạo mục tiêu công ty trước, sau đó liên kết mục tiêu đơn vị và cá nhân." />
          ) : (
            <>
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                <Card title={`Chiến lược công ty (${d.summary.period.replace("-", " ")})`} icon={<Target className="h-5 w-5" />}>
                  {company ? (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs text-muted">Mục tiêu công ty (O)</p>
                          <p className="text-lg font-extrabold text-navy">{company.title}</p>
                          {company.description ? <p className="mt-1 text-sm text-muted">{company.description}</p> : null}
                        </div>
                        <StatusBadge tone={OBJ_STATUS[company.status]?.tone ?? "neutral"}>{OBJ_STATUS[company.status]?.label ?? company.status}</StatusBadge>
                      </div>
                      <div className="grid grid-cols-1 gap-3 rounded-lg border border-border p-3 sm:grid-cols-3">
                        <div><p className="flex items-center gap-1 text-xs text-muted"><UserRound className="h-3.5 w-3.5" aria-hidden />Owner</p><p className="text-sm font-semibold text-navy">{company.owner.full_name} <span className="text-xs font-normal text-muted">({company.owner.position_title})</span></p></div>
                        <div><p className="flex items-center gap-1 text-xs text-muted"><Calendar className="h-3.5 w-3.5" aria-hidden />Kỳ đo</p><p className="text-sm font-semibold text-navy">{date(company.period_from)} đến {date(company.period_to)}</p></div>
                        <div><p className="text-xs text-muted">Tiến độ (owner đánh giá)</p><Progress v={company.progress} /></div>
                      </div>
                      <p className="text-xs text-muted">{company.progress_note ?? company.progress_method}. Kỳ vọng theo thời gian đã trôi qua: {d.summary.expected_progress ? percent(Number(d.summary.expected_progress), 0) : "N/A"}.</p>
                    </div>
                  ) : (
                    <EmptyState title="Chưa có mục tiêu công ty trong phạm vi" />
                  )}
                </Card>
                <Card title="Kết quả then chốt (KR) của mục tiêu" icon={<Target className="h-5 w-5" />} subtitle={sel ? `Đang xem: ${sel.title}` : company ? "Mục tiêu công ty" : undefined}>
                  {(() => {
                    const o = sel ?? company;
                    if (!o) return <EmptyState title="Chọn mục tiêu để xem KR" />;
                    return (
                      <div className="overflow-x-auto rounded-lg border border-border">
                        <table className="w-full text-sm">
                          <caption className="sr-only">KR của mục tiêu {o.title}</caption>
                          <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2">KR</th><th className="px-3 py-2">Chỉ số và đơn vị</th><th className="px-3 py-2 text-right">Mục tiêu</th><th className="px-3 py-2 text-right">Hiện tại</th><th className="px-3 py-2">Tiến độ</th><th className="px-3 py-2">Trạng thái</th></tr></thead>
                          <tbody>
                            {o.key_results.map((k) => (
                              <tr key={k.id} className="border-t border-border">
                                <td className="px-3 py-2 font-semibold text-navy">{k.code}. {k.title}</td>
                                <td className="px-3 py-2 text-muted">{k.unit_label}<span className="block text-[11px]">Nguồn: {k.source}</span></td>
                                <td className="px-3 py-2 text-right tabular-nums">{krTarget(k)}</td>
                                <td className="px-3 py-2 text-right tabular-nums">{k.current_value === null ? <span className="text-muted" title={k.missing_reason ?? undefined}>N/A</span> : number(Number(k.current_value), 2)}</td>
                                <td className="px-3 py-2"><Progress v={k.progress} /></td>
                                <td className="px-3 py-2"><HealthBadge h={k.health} /></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    );
                  })()}
                </Card>
              </div>

              <Card
                title="Cây mục tiêu OKR (Công ty → Phòng ban → Cá nhân)"
                icon={<ListTree className="h-5 w-5" />}
                actions={<SegmentedControl label="Kiểu hiển thị" value={f.view as "tree" | "table"} onChange={(v) => setF({ view: v })} options={[{ key: "tree", label: <span className="inline-flex items-center gap-1"><ListTree className="h-4 w-4" />Dạng cây</span> }, { key: "table", label: <span className="inline-flex items-center gap-1"><Table2 className="h-4 w-4" />Dạng bảng</span> }]} />}
              >
                <div className="overflow-x-auto rounded-lg border border-border">
                  <table className="w-full min-w-[920px] text-sm">
                    <caption className="sr-only">Cây mục tiêu OKR</caption>
                    <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2.5">Mục tiêu / Kết quả then chốt</th><th className="px-3 py-2.5">Owner</th><th className="px-3 py-2.5">Đơn vị</th><th className="px-3 py-2.5">Kỳ đo / Nguồn</th><th className="px-3 py-2.5">Mục tiêu</th><th className="px-3 py-2.5">Tiến độ</th><th className="px-3 py-2.5">Trạng thái</th></tr></thead>
                    <tbody>{f.view === "table" ? items.map((o) => renderRow(o, 0)) : roots.map((o) => renderRow(o, 0))}</tbody>
                  </table>
                </div>
                <p className="mt-3 text-xs text-muted">{d.summary.objectives} mục tiêu ({d.summary.active} đang thực hiện, {d.summary.draft} nháp) · {d.summary.key_results} KR{d.summary.kr_no_data ? ` · ${d.summary.kr_no_data} KR chưa có số liệu` : ""}. Bấm vào một mục tiêu để chọn.</p>
              </Card>
            </>
          )
        }
      </ApiState>

      <CreateObjective open={openCreate} onClose={() => setOpenCreate(false)} period={f.period} objectives={items} onDone={() => { setOpenCreate(false); state.reload(); }} />
      {sel ? <LinkKr open={openKr} onClose={() => setOpenKr(false)} obj={sel} onDone={() => { setOpenKr(false); state.reload(); }} onConflict={setConflict} /> : null}
      <ConfirmDialog
        open={openApprove && Boolean(sel)}
        onClose={() => setOpenApprove(false)}
        title="Duyệt kỳ mục tiêu"
        confirmLabel="Duyệt và tạo baseline"
        loading={approve.pending}
        description={sel ? <div className="space-y-2"><p><b>{sel.title}</b> · {LEVEL_LABEL[sel.level]} · {sel.period} · phiên bản v{sel.version}</p><ul className="list-disc pl-5 text-sm">{sel.key_results.map((k) => <li key={k.id}>{k.code}: {k.title}, nền {k.baseline ?? "0"} → mục tiêu {krTarget(k)}</li>)}</ul><p className="text-xs text-muted">Duyệt tạo baseline; mục tiêu con không tự điều chỉnh mục tiêu cha. Người tạo hoặc owner không tự duyệt.</p></div> : null}
        onConfirm={async () => {
          if (!sel) return;
          const r = await approve.run(sel);
          setOpenApprove(false);
          if (r) toast.push({ tone: "success", title: "Đã duyệt kỳ mục tiêu", detail: "Baseline đã được tạo" });
          state.reload();
        }}
      />
    </div>
  );
}

function KrRows({ krs, setKrs, single }: { krs: KrDraft[]; setKrs: (k: KrDraft[]) => void; single?: boolean }) {
  return (
    <div className="space-y-3">
      {krs.map((k, i) => (
        <div key={i} className="grid grid-cols-1 gap-2 rounded-md border border-border p-3 sm:grid-cols-6">
          <Field label={`KR${i + 1}`} htmlFor={`kr-t-${i}`} className="sm:col-span-2"><Input id={`kr-t-${i}`} value={k.title} onChange={(e) => setKrs(krs.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} /></Field>
          <Field label="Đơn vị đo" htmlFor={`kr-u-${i}`}><Input id={`kr-u-${i}`} value={k.unit_label} placeholder="tỷ VND, điểm, khách hàng" onChange={(e) => setKrs(krs.map((x, j) => (j === i ? { ...x, unit_label: e.target.value } : x)))} /></Field>
          <Field label="Chiều" htmlFor={`kr-d-${i}`}><Select id={`kr-d-${i}`} value={k.direction} onChange={(e) => setKrs(krs.map((x, j) => (j === i ? { ...x, direction: e.target.value as KrDraft["direction"] } : x)))}><option value="increase">Tăng</option><option value="decrease">Giảm</option></Select></Field>
          <Field label="Nền" htmlFor={`kr-b-${i}`}><Input id={`kr-b-${i}`} inputMode="decimal" value={k.baseline} onChange={(e) => setKrs(krs.map((x, j) => (j === i ? { ...x, baseline: e.target.value } : x)))} /></Field>
          <Field label="Mục tiêu" htmlFor={`kr-g-${i}`}><Input id={`kr-g-${i}`} inputMode="decimal" value={k.target} onChange={(e) => setKrs(krs.map((x, j) => (j === i ? { ...x, target: e.target.value } : x)))} /></Field>
          <Field label="Nguồn số liệu" htmlFor={`kr-s-${i}`} className="sm:col-span-5"><Input id={`kr-s-${i}`} value={k.source} placeholder="CRM, khảo sát, helpdesk..." onChange={(e) => setKrs(krs.map((x, j) => (j === i ? { ...x, source: e.target.value } : x)))} /></Field>
          <div className="flex items-end">{!single && krs.length > 1 ? <Button size="sm" variant="ghost" onClick={() => setKrs(krs.filter((_, j) => j !== i))}>Bỏ KR</Button> : null}</div>
        </div>
      ))}
      {!single && krs.length < 5 ? <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setKrs([...krs, emptyKr()])}>Thêm KR</Button> : null}
    </div>
  );
}

function CreateObjective({ open, onClose, period, objectives, onDone }: { open: boolean; onClose: () => void; period: string; objectives: Obj[]; onDone: () => void }) {
  const toast = useToast();
  const [level, setLevel] = React.useState<"company" | "unit" | "individual">("unit");
  const [parent, setParent] = React.useState("");
  const [noParentReason, setNoParentReason] = React.useState("");
  const [title, setTitle] = React.useState("");
  const [desc, setDesc] = React.useState("");
  const [owner, setOwner] = React.useState("");
  const [unit, setUnit] = React.useState("");
  const [align, setAlign] = React.useState("cascade");
  const [krs, setKrs] = React.useState<KrDraft[]>([emptyKr()]);
  const dir = useApi<{ employment_id: string; employee_code: string; full_name: string; unit_id: string | null }[]>(open ? "/directory" : null);
  const ref = useApi<{ units: { id: string; name: string }[] }>(open ? "/reference" : null);
  React.useEffect(() => {
    if (open) { setTitle(""); setDesc(""); setKrs([emptyKr()]); setParent(""); setNoParentReason(""); }
  }, [open]);
  const act = useAction(async (key: string) =>
    api.post<{ id: string }>("/objectives", { parent_id: level === "company" ? null : parent || null, parent_missing_reason: level !== "company" && !parent && noParentReason ? noParentReason : undefined, level, alignment_type: level === "company" ? "root" : align, title, description: desc || null, period, owner_employment_id: owner, unit_id: level === "company" ? null : unit || null, key_results: krs.map((k) => ({ title: k.title, unit_label: k.unit_label, direction: k.direction, baseline: k.baseline || "0", target: k.target, source: k.source })) }, key)
  );
  return (
    <Modal open={open} onClose={onClose} title="Tạo mục tiêu" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={!title || !owner || krs.some((k) => !k.title || !k.target || !k.unit_label || !k.source) ? "Điền tiêu đề, owner và đủ thông tin KR" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã tạo mục tiêu nháp", detail: "Chờ duyệt kỳ bởi người khác" }); onDone(); } }}>Tạo mục tiêu nháp</Button></>}>
      <div className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Cấp" htmlFor="obj-level"><Select id="obj-level" value={level} onChange={(e) => setLevel(e.target.value as typeof level)}><option value="company">Công ty</option><option value="unit">Đơn vị</option><option value="individual">Cá nhân</option></Select></Field>
          <Field label="Kiểu liên kết" htmlFor="obj-align"><Select id="obj-align" value={align} disabled={level === "company"} onChange={(e) => setAlign(e.target.value)}><option value="cascade">Phân rã từ mục tiêu cha</option><option value="contribute">Đóng góp</option><option value="support">Hỗ trợ</option></Select></Field>
          <Field label="Kỳ đo" htmlFor="obj-period"><Input id="obj-period" value={period} readOnly /></Field>
        </div>
        {level !== "company" ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Mục tiêu cha" htmlFor="obj-parent" hint="Mục tiêu con không tự điều chỉnh mục tiêu cha"><Select id="obj-parent" value={parent} onChange={(e) => setParent(e.target.value)}><option value="">Không liên kết (ghi lý do)</option>{objectives.map((o) => <option key={o.id} value={o.id}>{LEVEL_LABEL[o.level]}: {o.title}</option>)}</Select></Field>
            {!parent ? <Field label="Lý do không liên kết" htmlFor="obj-noparent"><Input id="obj-noparent" value={noParentReason} onChange={(e) => setNoParentReason(e.target.value)} /></Field> : <Field label="Đơn vị" htmlFor="obj-unit"><Select id="obj-unit" value={unit} onChange={(e) => setUnit(e.target.value)}><option value="">Chọn đơn vị</option>{(ref.data?.units ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>}
          </div>
        ) : null}
        <Field label="Tiêu đề mục tiêu" htmlFor="obj-title" required><Input id="obj-title" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Mô tả" htmlFor="obj-desc"><Textarea id="obj-desc" rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
        <Field label="Owner" htmlFor="obj-owner" required><Select id="obj-owner" value={owner} onChange={(e) => setOwner(e.target.value)}><option value="">Chọn owner trong phạm vi</option>{(dir.data ?? []).map((p) => <option key={p.employment_id} value={p.employment_id}>{p.employee_code} · {p.full_name}</option>)}</Select></Field>
        <p className="text-sm font-semibold text-navy">Kết quả then chốt (mỗi KR có đơn vị và nguồn riêng, không cộng thô)</p>
        <KrRows krs={krs} setKrs={setKrs} />
        {act.error ? <p className="text-sm text-danger" role="alert">{errorText(act.error)}</p> : null}
      </div>
    </Modal>
  );
}

function LinkKr({ open, onClose, obj, onDone, onConflict }: { open: boolean; onClose: () => void; obj: Obj; onDone: () => void; onConflict: (e: ApiError) => void }) {
  const toast = useToast();
  const [krs, setKrs] = React.useState<KrDraft[]>([emptyKr()]);
  React.useEffect(() => { if (open) setKrs([emptyKr()]); }, [open]);
  const act = useAction(async (key: string) => {
    const k = krs[0];
    try {
      return await api.post(`/objectives/${obj.id}/key-results`, { title: k.title, unit_label: k.unit_label, direction: k.direction, baseline: k.baseline || "0", target: k.target, source: k.source, expected_version: obj.version }, key);
    } catch (e) {
      if ((e as ApiError).code === "VERSION_CONFLICT") { onConflict(e as ApiError); onClose(); }
      throw e;
    }
  });
  return (
    <Modal open={open} onClose={onClose} title={`Liên kết KR vào: ${obj.title}`} size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={krs.some((k) => !k.title || !k.target || !k.unit_label || !k.source) ? "Điền đủ thông tin KR" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã liên kết KR" }); onDone(); } }}>Liên kết KR</Button></>}>
      <p className="mb-3 text-sm text-muted">Phiên bản mục tiêu v{obj.version}. Chỉ thêm KR khi mục tiêu còn nháp.</p>
      <KrRows single krs={krs} setKrs={setKrs} />
      {act.error ? <p className="mt-2 text-sm text-danger" role="alert">{errorText(act.error)}</p> : null}
    </Modal>
  );
}
