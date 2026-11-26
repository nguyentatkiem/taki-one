"use client";
/**
 * M21 Biểu mẫu và checklist: trường bắt buộc, bằng chứng, điều kiện, kết quả của từng bước; trạng thái lấy từ lượt chạy đang mở
 * (nếu có, chọn bằng ?run=). "Lưu bản nháp" chỉ lưu dấu tích (không hoàn thành bước). Dấu tích không thay bằng chứng;
 * checklist hoàn thành không tự xác nhận kết quả kinh doanh. "Xem trước biểu mẫu" không lưu dữ liệu.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Eye, Save } from "lucide-react";
import { Button, Card, Checkbox, Field, Input, Modal, Select, StatusBadge, useToast } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { DemoDataBadge, NoteBox, VersionConflict } from "@/components/common";
import { OfflineNote, RunStateChip, SopStateChip, SopTabs, VersionSwitch, type RunDetail, type SopDetail, type StepView } from "@/components/g4-common";
import { api, qs, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { dmy, timeOf } from "@/lib/format";

interface RunListItem { id: string; code: string; state: string; sop: { id: string; code: string; version_label: string }; current_step: { id: string; title: string } | null }

function PreviewModal({ step, open, onClose }: { step: StepView | null; open: boolean; onClose: () => void }) {
  if (!step) return null;
  return (
    <Modal open={open} onClose={onClose} title={`Xem trước biểu mẫu · ${step.title}`} size="md" footer={<Button onClick={onClose}>Đóng</Button>}>
      <form className="space-y-4" onSubmit={(e) => e.preventDefault()} aria-describedby="preview-note">
        <p id="preview-note" className="text-sm text-muted">Bản xem trước: không lưu dữ liệu, không tạo lượt chạy. Người làm: {step.role_label}.</p>
        {step.checklist.length ? (
          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold text-navy">Checklist</legend>
            {step.checklist.map((c) => <Checkbox key={c.key} label={c.label} description={c.required ? "Bắt buộc" : "Không bắt buộc"} checked={false} onChange={() => undefined} disabled />)}
          </fieldset>
        ) : null}
        {step.evidence.length ? (
          <fieldset className="space-y-3">
            <legend className="text-sm font-semibold text-navy">Bằng chứng bắt buộc</legend>
            {step.evidence.map((e) => (
              <Field key={e.key} label={e.label} htmlFor={`pv-${e.key}`} hint={e.type === "date" ? "Ngày" : e.key.endsWith("_ref") ? "Mã tham chiếu ở hệ nguồn" : "Nội dung ngắn"}>
                <Input id={`pv-${e.key}`} type={e.type === "date" ? "date" : "text"} disabled />
              </Field>
            ))}
          </fieldset>
        ) : null}
        {step.branches.length ? (
          <Field label="Kết quả điều kiện" htmlFor="pv-branch">
            <Select id="pv-branch" disabled>{step.branches.map((b) => <option key={b.condition}>{b.label} → {b.next_title}</option>)}</Select>
          </Field>
        ) : null}
        <p className="rounded-lg bg-subtle px-3 py-2 text-sm text-navy">Kết quả: {step.terminal ? step.outcome_label : step.branches.length ? "Đi theo nhánh đã chọn" : `Chuyển sang ${step.next_title ?? "bước tiếp"}`}. Hoàn tất bước không tự xác nhận kết quả kinh doanh.</p>
      </form>
    </Modal>
  );
}

export default function SopChecklistPage() {
  const { id } = useParams<{ id: string }>();
  const toast = useToast();
  const online = useOnline();
  const [u, setU] = useUrlState({ run: "", step: "" });
  const sop = useApi<SopDetail>(`/sops/${id}`);
  const runs = useApi<{ items: RunListItem[] }>(sop.data ? `/runs${qs({ sop: sop.data.sop.code, limit: 50 })}` : null);
  const candidates = (runs.data?.items ?? []).filter((r) => r.sop.id === id && ["running", "waiting", "created"].includes(r.state));
  const runId = u.run || candidates[0]?.id || "";
  const run = useApi<RunDetail>(runId ? `/runs/${runId}` : null);
  useRealtime(["sop.updated", "run.updated"], () => { sop.reload(); if (runId) run.reload(); });
  const steps = sop.data?.sop.steps ?? [];
  const runStep = run.data?.current?.step_id ?? null;
  const stepId = u.step || (runStep && steps.some((s) => s.id === runStep) ? runStep : steps.find((s) => s.checklist.length)?.id ?? steps[0]?.id ?? "");
  const step = steps.find((s) => s.id === stepId) ?? null;
  const exec = run.data?.current && run.data.current.step_id === stepId ? run.data.current : run.data?.executions.filter((e) => e.step_id === stepId).slice(-1)[0] ?? null;
  const [ticks, setTicks] = React.useState<Record<string, boolean>>({});
  const [preview, setPreview] = React.useState(false);
  const [conflict, setConflict] = React.useState(false);
  React.useEffect(() => {
    setTicks(Object.fromEntries((exec?.checklist ?? []).map((c) => [c.key, c.checked])));
    setConflict(false);
  }, [exec?.id, exec?.revision]); // eslint-disable-line react-hooks/exhaustive-deps
  const isCurrent = Boolean(run.data?.current && run.data.current.step_id === stepId);
  const dirty = Boolean(exec && exec.checklist.some((c) => Boolean(ticks[c.key]) !== c.checked));
  const save = useAction(async (key: string) => api.put<{ revision: number }>(`/runs/${runId}/steps/${stepId}/checklist`, { expected_revision: exec!.revision, checklist: ticks }, key), { silent: true });
  const doSave = async () => {
    const r = await save.run();
    if (r) {
      toast.push({ tone: "success", title: "Đã lưu nháp checklist", detail: "Bước chưa hoàn tất; còn cần bằng chứng" });
      run.reload();
    }
  };
  React.useEffect(() => {
    const e = save.error as ApiError | null;
    if (!e) return;
    if (e.code === "VERSION_CONFLICT") setConflict(true);
    else toast.push({ tone: "danger", title: e.message, detail: e.code });
  }, [save.error, toast]);
  const items = step ? [
    ...step.checklist.map((c) => ({ key: `c:${c.key}`, label: c.label, kind: c.required ? "Bắt buộc" : "Không bắt buộc", required: c.required, done: exec ? Boolean(isCurrent ? ticks[c.key] : exec.checklist.find((x) => x.key === c.key)?.checked) : null, doneLabel: "Đã kiểm tra", checkKey: c.key })),
    ...step.evidence.map((e) => ({ key: `e:${e.key}`, label: e.label, kind: "Bằng chứng", required: true, done: exec ? Boolean(exec.evidence.find((x) => x.key === e.key)?.value) : null, doneLabel: "Đã có", checkKey: null as string | null, value: exec?.evidence.find((x) => x.key === e.key)?.value ?? null }))
  ] : [];
  const req = items.filter((i) => i.required);
  const doneCount = exec ? req.filter((i) => i.done).length : null;
  const missing = exec ? req.filter((i) => !i.done) : [];
  const saveReason = !online ? "Đang ngoại tuyến" : !exec ? "Chưa có lượt chạy để lưu" : !isCurrent ? "Chỉ lưu checklist của bước đang làm" : run.data && !run.data.can.workspace_task.ok ? run.data.can.workspace_task.reason ?? "Bạn không thao tác được trên bước này" : !dirty ? "Chưa có thay đổi" : null;
  const d = sop.data;
  return (
    <>
      <PageHeader
        code="M21"
        title="Biểu mẫu và checklist"
        subtitle={d ? `${d.sop.code} · ${d.sop.version_label} · Trường bắt buộc · Theo quyền được cấp` : "Trường bắt buộc · Theo quyền được cấp"}
        breadcrumb={[{ href: "/sops", label: "Thư viện SOP" }, { href: `/sops/${id}/checklist`, label: d ? `${d.sop.code} ${d.sop.version_label}` : "SOP" }]}
        badges={d ? <><SopStateChip state={d.sop.state} /><DemoDataBadge show={d.sop.is_demo} /></> : null}
        actions={<Button variant="primary" size="lg" className="w-full md:w-auto" icon={<Eye className="h-4 w-4" />} disabledReason={!step ? "Chưa chọn bước" : null} onClick={() => setPreview(true)}>Xem trước biểu mẫu</Button>}
      />
      <SopTabs id={id} />
      <ApiState state={sop}>
        {(data) => (
          <div className="space-y-4">
            <VersionSwitch detail={data} base="checklist" />
            <OfflineNote online={online} what="lưu nháp checklist" />
            <div className="flex flex-wrap items-end gap-3">
              <Field label="Bước" htmlFor="ck-step" className="min-w-[220px]">
                <Select id="ck-step" value={stepId} onChange={(e) => setU({ step: e.target.value })}>
                  {data.sop.steps.map((s) => <option key={s.id} value={s.id}>{s.title}{s.id === runStep ? " (đang làm)" : ""}</option>)}
                </Select>
              </Field>
              <Field label="Lượt chạy hiển thị trạng thái" htmlFor="ck-run" className="min-w-[220px]">
                <Select id="ck-run" value={runId} onChange={(e) => setU({ run: e.target.value || null, step: null })}>
                  {candidates.length ? candidates.map((r) => <option key={r.id} value={r.id}>{r.code} · {r.current_step?.title ?? ""}</option>) : <option value="">Chưa có lượt chạy đang mở ghim bản này</option>}
                </Select>
              </Field>
              {run.data ? <span className="mb-2 flex items-center gap-2"><RunStateChip state={run.data.run.state} /><Link href={`/runs/${run.data.run.id}`} className="font-semibold text-primary hover:underline">Mở {run.data.run.code}</Link></span> : null}
            </div>
            {conflict ? <VersionConflict message="Bước đã được cập nhật sau khi bạn mở (dữ liệu cũ). Dấu tích chưa được lưu." onReload={() => { setConflict(false); run.reload(); }} /> : null}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
              <Card className="lg:col-span-2" title={`Biểu mẫu thực hiện · ${data.sop.title} ${data.sop.version_label}`} subtitle={step ? `${step.title} · ${step.role_label}` : undefined}>
                {step && items.length ? (
                  <ul className="divide-y divide-border">
                    {items.map((i) => (
                      <li key={i.key} className="flex items-start gap-4 py-4">
                        {i.checkKey ? (
                          <input type="checkbox" aria-label={i.label} className="mt-1 h-6 w-6 shrink-0 accent-[var(--color-success)]" checked={Boolean(i.done)} disabled={!isCurrent || !online} onChange={(e) => setTicks((t) => ({ ...t, [i.checkKey!]: e.target.checked }))} />
                        ) : <span aria-hidden className="mt-1 grid h-6 w-6 shrink-0 place-items-center rounded border border-border-strong text-xs text-muted">{i.done ? "✓" : ""}</span>}
                        <div className="min-w-0 flex-1">
                          <p className="text-base font-bold text-navy">{i.label}</p>
                          <p className="text-sm text-muted">{i.kind}{"value" in i && i.value ? ` · ${i.value}` : ""}</p>
                        </div>
                        {i.done === null ? <StatusBadge tone="neutral">Chưa có lượt chạy</StatusBadge> : i.done ? <StatusBadge tone="success">{i.doneLabel}</StatusBadge> : <StatusBadge tone="warning">Còn thiếu</StatusBadge>}
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-sm text-muted">Bước này chưa khai báo checklist hay bằng chứng.</p>}
                {step?.branches.length ? <p className="mt-3 text-sm text-navy">Điều kiện: {step.branches.map((b) => `${b.label} → ${b.next_title}`).join(" / ")}</p> : null}
              </Card>
              <Card title="Điều kiện hoàn tất">
                {doneCount === null ? (
                  <p className="text-sm text-muted">Chưa có lượt chạy đang mở ghim bản này nên chưa có số liệu hoàn tất.</p>
                ) : (
                  <>
                    <p className="text-[40px] font-extrabold leading-none text-primary tabular-nums">{doneCount} / {req.length}</p>
                    <p className="mt-2 text-sm text-muted">Hạng mục bắt buộc đã có thông tin</p>
                    {missing.length ? (
                      <div className="mt-4 rounded-lg border border-warning/40 bg-warning-soft px-4 py-3 text-sm text-warning">Còn thiếu {missing.map((m) => m.label.toLowerCase()).join(", ")}. Chưa thể hoàn thành.</div>
                    ) : <div className="mt-4 rounded-lg border border-success/30 bg-success-soft px-4 py-3 text-sm text-success">Đủ thông tin bắt buộc. Hoàn tất bước ở màn lượt chạy.</div>}
                  </>
                )}
                {exec?.checklist_saved_at ? <p className="mt-3 text-xs text-muted">Lưu nháp lần cuối {timeOf(exec.checklist_saved_at)} {dmy(exec.checklist_saved_at)}</p> : null}
                <Button className="mt-4 w-full md:w-auto" icon={<Save className="h-4 w-4" />} loading={save.pending} disabledReason={saveReason} onClick={doSave}>Lưu bản nháp</Button>
                <div className="mt-4"><NoteBox>Dấu tích không thay bằng chứng bắt buộc. Checklist hoàn thành không tự xác nhận khách đủ điều kiện, thắng cơ hội hay đã thanh toán.</NoteBox></div>
                {run.data ? <Link href={`/runs/${run.data.run.id}`} className="mt-3 inline-flex min-h-11 items-center font-semibold text-primary hover:underline">Bổ sung bằng chứng và hoàn tất ở {run.data.run.code}</Link> : null}
              </Card>
            </div>
            <PreviewModal step={step} open={preview} onClose={() => setPreview(false)} />
          </div>
        )}
      </ApiState>
    </>
  );
}
