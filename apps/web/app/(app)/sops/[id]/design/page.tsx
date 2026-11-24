"use client";
/**
 * M19 Thiết kế SOP theo bước: trigger, đầu vào, bước, người làm, SLA (tham chiếu policy có phiên bản, không viết cứng số phút),
 * đầu ra, bằng chứng, nhánh. "Kiểm tra quy trình" hiển thị lỗi theo bước/nhánh. Bản hiện hành/chờ duyệt bất biến: chỉ sửa trên nháp,
 * lưu có expected_version (xung đột → tải bản mới, không ghi đè).
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { CheckCircle2, GitBranchPlus, Plus, Save, ShieldCheck } from "lucide-react";
import { Button, Card, KeyValue, Notice, StatusBadge, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DemoDataBadge, MissingList, NoteBox, PersonLabel, VersionConflict } from "@/components/common";
import { OfflineNote, SopStateChip, SopTabs, VersionSwitch, type SopDefinitionRaw, type SopDetail, type StepView, type ValidationView } from "@/components/g4-common";
import { ExceptionBranchModal, OUTCOME_OPTIONS, ROLE_OPTIONS, StepEditorModal } from "@/components/g4-sop-editor";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { dmy, timeOf } from "@/lib/format";

/** Hiển thị bước từ bản nháp đang soạn (chưa lưu) bằng nhãn tĩnh; bản đã lưu dùng nhãn từ API. */
function localSteps(def: SopDefinitionRaw, saved: StepView[]): StepView[] {
  const role = (k: string) => ROLE_OPTIONS.find((r) => r.key === k)?.label ?? k;
  const title = (id: string | null | undefined) => (id ? def.steps.find((s) => s.id === id)?.title ?? id : null);
  return def.steps.map((s, i) => {
    const sv = saved.find((x) => x.id === s.id);
    return {
      id: s.id, ordinal: i + 1, title: s.title ?? s.id, role: s.role, role_label: role(s.role), next: s.next ?? null, next_title: title(s.next),
      branches: (s.branches ?? []).map((b: any) => ({ condition: b.condition, label: b.label ?? (["otherwise", "default", "else"].includes(b.condition) ? "Còn lại" : b.condition), next: b.next, next_title: title(b.next), is_default: ["otherwise", "default", "else"].includes(b.condition) })),
      terminal: Boolean(s.terminal), outcome: s.outcome ?? null, outcome_label: s.outcome ? OUTCOME_OPTIONS.find((o) => o.key === s.outcome)?.label ?? s.outcome : null,
      wait_for: s.wait_for ?? null, wait_label: s.wait_for ?? null, max_attempts: s.max_attempts ?? null, on_limit: s.on_limit ?? null, on_limit_title: title(s.on_limit),
      evidence: (s.evidence ?? []).map((k: string) => sv?.evidence.find((e) => e.key === k) ?? { key: k, label: k, type: s.output_schema?.[k] ?? null }),
      checklist: (s.checklist ?? []).map((c: any) => ({ key: c.key, label: c.label, required: Boolean(c.required) })),
      output_schema: s.output_schema ?? {}, sla: s.sla_ref ? sv?.sla ?? { ref: s.sla_ref, label: `Theo policy ${String(s.sla_ref).split(".")[0]}`, minutes: null, minutes_reason: "Số phút đọc từ cấu hình có phiên bản lúc chạy" } : null,
      external_action: s.external_action ?? null, alert_on_overdue: s.alert_on_overdue ?? null
    };
  });
}

function outputText(s: StepView): string {
  if (s.terminal) return `Kết thúc: ${s.outcome_label ?? "Hoàn tất"}`;
  if (s.branches.length) return s.branches.map((b) => `${b.label} → ${b.next_title ?? b.next}`).join(" / ");
  const ev = s.evidence.map((e) => e.label).join(", ");
  return `${ev || "Chưa khai báo bằng chứng"} → ${s.next_title ?? "Chưa có bước tiếp"}`;
}

function IssuesList({ v }: { v: ValidationView }) {
  const errors = v.issues.filter((i) => i.severity === "error");
  const warnings = v.issues.filter((i) => i.severity === "warning");
  return (
    <div className="space-y-3">
      {v.valid ? (
        <p className="flex items-center gap-2 rounded-lg border border-success/30 bg-success-soft px-4 py-3 text-sm font-semibold text-success"><CheckCircle2 className="h-4 w-4" aria-hidden />Sơ đồ hợp lệ: mọi nhánh có điều kiện và điểm kết thúc</p>
      ) : (
        <MissingList title={`Sơ đồ chưa hợp lệ: ${errors.length} lỗi (chặn gửi duyệt và phát hành)`} items={errors.map((i, k) => ({ key: `${i.code}-${i.step_id}-${k}`, label: `${i.step_title ? `Bước "${i.step_title}"` : "Đồ thị"}${i.branch_label ? `, nhánh "${i.branch_label}"` : ""}: ${i.message}`, detail: i.via.length ? `Đi tới từ ${i.via.map((x) => `${x.step_title}${x.branch_label ? ` (nhánh "${x.branch_label}")` : ""}`).join(", ")}` : null }))} />
      )}
      {warnings.length ? (
        <ul className="space-y-1 text-sm text-warning">
          {warnings.map((w, k) => <li key={k}>• {w.step_title ? `${w.step_title}: ` : ""}{w.message}</li>)}
        </ul>
      ) : null}
    </div>
  );
}

export default function SopDesignPage() {
  const { id } = useParams<{ id: string }>();
  const toast = useToast();
  const online = useOnline();
  const state = useApi<SopDetail>(`/sops/${id}`);
  useRealtime(["sop.updated"], () => { if (!dirty) state.reload(); });
  const [draft, setDraft] = React.useState<SopDefinitionRaw | null>(null);
  const [dirty, setDirty] = React.useState(false);
  const [editing, setEditing] = React.useState<string | null | undefined>(undefined);
  const [addingException, setAddingException] = React.useState(false);
  const [result, setResult] = React.useState<ValidationView | null>(null);
  const [conflict, setConflict] = React.useState(false);
  React.useEffect(() => {
    if (state.data) {
      setDraft(JSON.parse(JSON.stringify(state.data.sop.definition)));
      setDirty(false);
      setResult(null);
      setConflict(false);
    }
  }, [state.data]);
  const d = state.data;
  const editable = Boolean(d?.editable.ok);
  const check = useAction(async (key: string) => api.post<ValidationView>(`/sops/${id}/validate`, dirty && draft ? { definition: draft } : {}, key));
  const save = useAction(async (key: string) => api.put<SopDetail>(`/sops/${id}/definition`, { expected_version: d!.sop.version, definition: draft }, key), { silent: true });
  const runCheck = async () => {
    const r = await check.run();
    if (r) {
      setResult(r.data);
      toast.push({ tone: r.data.valid ? "success" : "warning", title: r.data.valid ? "Sơ đồ hợp lệ" : `Còn ${r.data.error_count} lỗi sơ đồ`, detail: dirty ? "Kiểm tra trên bản đang soạn (chưa lưu)" : undefined });
    }
  };
  const runSave = async () => {
    const r = await save.run();
    if (r) {
      toast.push({ tone: "success", title: "Đã lưu bản nháp", detail: "Chưa gửi duyệt; chưa có hiệu lực" });
      state.setData(r.data);
    }
  };
  React.useEffect(() => {
    const e = save.error as ApiError | null;
    if (!e) return;
    if (e.code === "VERSION_CONFLICT") setConflict(true);
    else toast.push({ tone: "danger", title: e.message, detail: e.code });
  }, [save.error, toast]);
  const steps = d && draft ? (dirty ? localSteps(draft, d.sop.steps) : d.sop.steps) : [];
  const shownValidation = result ?? (d && !dirty ? d.sop.validation : null);
  const issuesFor = (sid: string) => shownValidation?.issues.filter((i) => i.step_id === sid && i.severity === "error") ?? [];
  const lockReason = !online ? "Đang ngoại tuyến" : d?.editable.reason ?? null;
  return (
    <>
      <PageHeader
        code="M19"
        title="Thiết kế SOP theo bước"
        subtitle={d ? `${d.sop.code} · ${d.sop.version_label} · Trigger ${d.sop.trigger} · Theo quyền được cấp` : "Trigger · Theo quyền được cấp"}
        breadcrumb={[{ href: "/sops", label: "Thư viện SOP" }, { href: `/sops/${id}/design`, label: d ? `${d.sop.code} ${d.sop.version_label}` : "SOP" }]}
        badges={d ? <><SopStateChip state={d.sop.state} note={d.sop.state_note} /><DemoDataBadge show={d.sop.is_demo} /></> : null}
        actions={<>
          {editable ? <Button icon={<Save className="h-4 w-4" />} loading={save.pending} disabledReason={!dirty ? "Chưa có thay đổi" : lockReason} onClick={runSave}>Lưu bản nháp</Button> : null}
          <Button variant="primary" size="lg" className="w-full md:w-auto" icon={<ShieldCheck className="h-4 w-4" />} loading={check.pending} disabledReason={!d ? "Đang tải" : !online ? "Đang ngoại tuyến" : null} onClick={runCheck}>Kiểm tra quy trình</Button>
        </>}
      />
      <SopTabs id={id} />
      <ApiState state={state}>
        {(data) => (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3"><VersionSwitch detail={data} base="design" /><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
            <OfflineNote online={online} what="lưu nháp" />
            {conflict ? <VersionConflict message="Định nghĩa đã được người khác lưu sau khi bạn mở. Thay đổi của bạn chưa được lưu." onReload={() => { setConflict(false); state.reload(); }} /> : null}
            {!data.editable.ok ? (
              <Notice tone={data.sop.state === "superseded" ? "warning" : "info"} title={data.sop.state === "superseded" ? "Bản không còn hiện hành" : "Chỉ xem"}>
                {data.editable.reason}. {data.sop.state !== "draft" ? <>Muốn thay đổi: tạo đề xuất cải tiến có bản nháp mới ở <Link href="/sops/exceptions" className="font-semibold text-primary underline">Ngoại lệ và cải tiến</Link>.</> : null}
              </Notice>
            ) : null}
            {dirty ? <Notice tone="warning" title="Có thay đổi chưa lưu">Bản nháp trên màn hình khác bản đã lưu. Kiểm tra quy trình áp trên bản đang soạn.</Notice> : null}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
              <Card className="lg:col-span-2" title={`Các bước ${data.sop.code}`} subtitle={data.sop.title}>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full min-w-[640px] text-left text-sm">
                    <caption className="sr-only">Các bước của SOP</caption>
                    <thead><tr className="bg-table-head text-muted">{["Bước", "Vai trò", "Đầu ra / điều kiện", "SLA"].map((h) => <th key={h} scope="col" className="px-4 py-3 font-semibold">{h}</th>)}</tr></thead>
                    <tbody className="divide-y divide-border">
                      {steps.map((s) => {
                        const iss = issuesFor(s.id);
                        return (
                          <tr key={s.id} className={iss.length ? "bg-danger-soft/40 align-top" : "align-top"}>
                            <td className="px-4 py-4">
                              {editable ? <button type="button" className="text-left font-bold text-navy hover:text-primary" onClick={() => setEditing(s.id)}>{s.title}</button> : <span className="font-bold text-navy">{s.title}</span>}
                              <p className="mt-0.5 font-mono text-xs text-muted">{s.id}{s.terminal ? " · kết thúc" : ""}</p>
                              {iss.map((i, k) => <p key={k} className="mt-1 text-xs font-semibold text-danger">{i.message}</p>)}
                            </td>
                            <td className="px-4 py-4 text-navy">{s.role_label}</td>
                            <td className="px-4 py-4 text-navy">
                              {outputText(s)}
                              {s.max_attempts ? <p className="text-xs text-warning">Tối đa {s.max_attempts} lần, quá thì {s.on_limit_title}</p> : null}
                              {s.checklist.length ? <p className="text-xs text-muted">Checklist: {s.checklist.map((c) => c.label).join(", ")}</p> : null}
                            </td>
                            <td className="px-4 py-4 text-navy">{s.sla ? <span title={s.sla.minutes_reason}>{s.sla.label}<span className="block font-mono text-xs text-muted">{s.sla.ref}</span></span> : <span className="text-muted">Theo SLA chung</span>}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <ul className="space-y-3 md:hidden">
                  {steps.map((s) => (
                    <li key={s.id} className="rounded-lg border border-border p-3">
                      {editable ? <button type="button" className="min-h-11 text-left text-base font-bold text-navy" onClick={() => setEditing(s.id)}>{s.title}</button> : <p className="text-base font-bold text-navy">{s.title}</p>}
                      <p className="text-sm text-muted">{s.role_label}</p>
                      <p className="mt-1 text-sm text-navy">{outputText(s)}</p>
                      {issuesFor(s.id).map((i, k) => <p key={k} className="mt-1 text-sm font-semibold text-danger">{i.message}</p>)}
                    </li>
                  ))}
                </ul>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button icon={<GitBranchPlus className="h-4 w-4" />} disabledReason={editable ? lockReason : data.editable.reason ?? "Chỉ sửa trên bản nháp"} onClick={() => setAddingException(true)}>Thêm nhánh ngoại lệ</Button>
                  {editable ? <Button icon={<Plus className="h-4 w-4" />} disabledReason={lockReason} onClick={() => setEditing(null)}>Thêm bước</Button> : null}
                </div>
              </Card>
              <Card title="Thiết lập quy trình">
                <KeyValue items={[
                  { label: "Trigger", value: <span title={data.sop.trigger_label}>{data.sop.trigger}</span> },
                  { label: "Đầu vào", value: data.sop.input_required.map((i) => i.key).join(" + ") || "Chưa khai báo" },
                  { label: "SLA", value: <span title={data.sop.sla.minutes_reason}>{data.sop.sla.label}</span> },
                  { label: "Đầu ra", value: data.sop.outputs.map((o) => o.label).join("; ") || "Chưa có điểm kết thúc" },
                  { label: "Bằng chứng", value: data.sop.evidence_all.map((e) => e.label).join(", ") || "Chưa khai báo" },
                  { label: "Chủ quy trình", value: data.sop.owner ? <PersonLabel member={data.sop.owner} size={24} /> : "Chưa xác định" },
                  { label: "Tài liệu", value: `${data.sop.document.code} ${data.sop.document.version_label}` }
                ]} />
                <p className="mt-3 text-xs text-muted">SLA: {data.sop.sla.ref ?? "Chưa gắn"}. {data.sop.sla.minutes_reason}.</p>
                <div className="mt-4 space-y-3">
                  {shownValidation ? <IssuesList v={shownValidation} /> : null}
                  {result?.checked_at ? <p className="text-xs text-muted">Kiểm tra lúc {timeOf(result.checked_at)} {dmy(result.checked_at)}{dirty ? " · trên bản chưa lưu" : ""}</p> : null}
                  <NoteBox>Kiểm tra mọi nhánh có điểm kết thúc trước khi gửi duyệt. Bản đang chờ duyệt hoặc hiện hành không sửa trực tiếp.</NoteBox>
                </div>
                {data.open_runs.length ? <p className="mt-3 text-sm text-muted">{data.open_runs.length} lượt chạy đang mở ghim bản này: {data.open_runs.map((r) => <Link key={r.id} href={`/runs/${r.id}`} className="font-semibold text-primary hover:underline">{r.code} </Link>)}</p> : null}
                {data.newer_versions.length ? <p className="mt-2 text-sm text-muted">Bản mới hơn: {data.newer_versions.map((v) => `${v.version_label} (${v.state_label})`).join(", ")}</p> : null}
              </Card>
            </div>
            {draft ? (
              <>
                <StepEditorModal open={editing !== undefined} def={draft} stepId={editing ?? null} onClose={() => setEditing(undefined)} onSave={(next) => { setDraft(next); setDirty(true); setEditing(undefined); setResult(null); }} />
                <ExceptionBranchModal open={addingException} def={draft} onClose={() => setAddingException(false)} onSave={(next) => { setDraft(next); setDirty(true); setAddingException(false); setResult(null); }} />
              </>
            ) : null}
            <p className="text-xs text-muted"><StatusBadge tone="neutral">{data.sop.definition_hash.replace(/^sha256:/, "").slice(0, 12)}</StatusBadge> Hash định nghĩa đã lưu</p>
          </div>
        )}
      </ApiState>
    </>
  );
}
