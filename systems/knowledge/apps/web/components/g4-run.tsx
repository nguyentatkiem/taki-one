"use client";
/**
 * Thành phần lượt chạy dùng cho M22 (máy tính) và M36 (điện thoại):
 * - StepWorkPanel: lưu NHÁP checklist (không hoàn thành), gắn bằng chứng, chọn nhánh, hoàn tất bước. Thiếu bằng chứng → hiển thị
 *   EVIDENCE_INSUFFICIENT nêu thiếu gì; dữ liệu cũ (409) → tải lại, không ghi đè. Ngoại tuyến: không xếp hàng lệnh.
 * - WorkspaceTaskButton: "Mở việc ở Workspace" tạo/tra cứu theo external_ref (mô phỏng, chưa đồng bộ thật).
 * - MigrationPanel: đề xuất chuyển phiên bản (mapping bước còn lại, rủi ro, lý do) và quyết định cho người duyệt.
 */
import * as React from "react";
import { ExternalLink, GitCompareArrows, Save, Search } from "lucide-react";
import { Button, Field, Input, Modal, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { HashText, MissingList, NoteBox, RiskConfirm, VersionConflict } from "@/components/common";
import type { RunDetail, SopDetail } from "./g4-common";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { dmy, timeOf } from "@/lib/format";

type Current = NonNullable<RunDetail["current"]>;

export function StepWorkPanel({ data, onChanged, mobile, onCompleted }: { data: RunDetail; onChanged: () => void; mobile?: boolean; onCompleted?: (next: string | null) => void }) {
  const toast = useToast();
  const cur = data.current as Current | null;
  const [ticks, setTicks] = React.useState<Record<string, boolean>>({});
  const [values, setValues] = React.useState<Record<string, string>>({});
  const [branch, setBranch] = React.useState("");
  const [blocked, setBlocked] = React.useState<{ title: string; items: { key: string; label: string }[] } | null>(null);
  const [conflict, setConflict] = React.useState(false);
  const [online, setOnline] = React.useState(true);
  React.useEffect(() => {
    setOnline(navigator.onLine);
    const a = () => setOnline(true);
    const b = () => setOnline(false);
    window.addEventListener("online", a);
    window.addEventListener("offline", b);
    return () => { window.removeEventListener("online", a); window.removeEventListener("offline", b); };
  }, []);
  React.useEffect(() => {
    setTicks(Object.fromEntries((cur?.checklist ?? []).map((c) => [c.key, c.checked])));
    setValues({});
    setBranch("");
    setBlocked(null);
    setConflict(false);
  }, [cur?.id, cur?.revision]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useAction(async (key: string) => api.put<{ revision: number }>(`/runs/${data.run.id}/steps/${cur!.step_id}/checklist`, { expected_revision: cur!.revision, checklist: ticks }, key), { silent: true });
  const addEv = useAction(async (key: string, k: string) => api.post<{ revision: number }>(`/runs/${data.run.id}/steps/${cur!.step_id}/evidence`, { expected_revision: cur!.revision, evidence_key: k, ref: values[k] }, key), { silent: true });
  const complete = useAction(async (key: string) => api.post<{ next_step_id: string | null; next_step_title: string | null; run_state_label: string; outcome_label: string | null; note: string }>(`/runs/${data.run.id}/steps/${cur!.step_id}/complete`, { expected_revision: cur!.revision, checklist: ticks, ...(Object.keys(values).some((k) => values[k]?.trim()) ? { evidence_refs: Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim())) } : {}), ...(branch ? { branch } : {}) }, key), { silent: true });
  const handleErr = (e: ApiError | null) => {
    if (!e) return;
    if (e.code === "VERSION_CONFLICT") setConflict(true);
    else if (e.code === "EVIDENCE_INSUFFICIENT" || e.code === "GATE_FAILED") {
      const ctx = (e.details ?? {}) as { missing?: { key: string; label: string }[]; missing_checklist?: { key: string; label: string }[] };
      setBlocked({ title: e.message, items: [...(ctx.missing ?? []), ...(ctx.missing_checklist ?? []).map((m) => ({ ...m, label: `Checklist: ${m.label}` }))] });
    } else toast.push({ tone: "danger", title: e.message, detail: [e.code, e.requestId].filter(Boolean).join(" · ") });
  };
  React.useEffect(() => handleErr(save.error), [save.error]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => handleErr(addEv.error), [addEv.error]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => handleErr(complete.error), [complete.error]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!cur) return <p className="text-sm text-muted">{data.run.state === "completed" ? `Lượt chạy đã hoàn tất: ${data.run.outcome_label ?? ""}.` : data.run.state === "cancelled" ? `Lượt chạy đã huỷ: ${data.run.cancel_reason ?? ""}` : "Không có bước đang làm."}</p>;
  const dirty = cur.checklist.some((c) => Boolean(ticks[c.key]) !== c.checked);
  const missingEv = cur.evidence.filter((e) => !e.value && !values[e.key]?.trim());
  const missingCk = cur.checklist.filter((c) => c.required && !ticks[c.key]);
  const canAct = data.can.workspace_task.ok;
  const offline = !online ? "Đang ngoại tuyến: không xếp hàng lệnh" : null;
  const completeReason = offline ?? (!canAct ? data.can.workspace_task.reason ?? "Bạn không thao tác được trên bước này" : ["unknown", "pending"].includes(cur.external_state) ? "Việc Workspace đang chưa rõ: tra cứu trước" : missingEv.length ? `Còn thiếu bằng chứng: ${missingEv.map((e) => e.label).join(", ")}` : missingCk.length ? `Còn mục checklist: ${missingCk.map((c) => c.label).join(", ")}` : cur.step.branches.length && !branch ? "Chọn kết quả điều kiện" : null);
  const big = mobile ? "min-h-12 text-base" : "";
  const doSave = async () => {
    const r = await save.run();
    if (r) { toast.push({ tone: "success", title: "Đã lưu nháp checklist", detail: "Bước chưa hoàn tất" }); onChanged(); }
  };
  const doAdd = async (k: string) => {
    const r = await addEv.run(k);
    if (r) { toast.push({ tone: "success", title: "Đã gắn bằng chứng" }); setValues((v) => ({ ...v, [k]: "" })); onChanged(); }
  };
  const doComplete = async () => {
    setBlocked(null);
    const r = await complete.run();
    if (r) {
      toast.push({ tone: "success", title: r.data.next_step_title ? `Đã hoàn tất bước, mở ${r.data.next_step_title}` : `Lượt chạy: ${r.data.run_state_label}`, detail: r.data.note });
      onCompleted?.(r.data.next_step_id);
      onChanged();
    }
  };
  return (
    <div className="space-y-4">
      {conflict ? <VersionConflict message="Bước đã được cập nhật sau khi bạn mở (dữ liệu cũ). Lệnh chưa được thực hiện." onReload={() => { setConflict(false); onChanged(); }} /> : null}
      {cur.checklist.length ? (
        <fieldset>
          <legend className="mb-2 text-sm font-semibold text-navy">Checklist (lưu nháp khác hoàn thành bước)</legend>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {cur.checklist.map((c) => (
              <li key={c.key} className={cn("flex items-center gap-3 px-3", mobile ? "min-h-14" : "min-h-11")}>
                <input id={`ck-${c.key}`} type="checkbox" className="h-6 w-6 shrink-0 accent-[var(--color-success)]" checked={Boolean(ticks[c.key])} disabled={!canAct} onChange={(e) => setTicks((t) => ({ ...t, [c.key]: e.target.checked }))} />
                <label htmlFor={`ck-${c.key}`} className="min-w-0 flex-1 py-2"><span className={cn("block font-semibold text-navy", mobile && "text-base")}>{c.label}</span><span className={cn("text-sm", ticks[c.key] ? "text-success" : "text-warning")}>{ticks[c.key] ? "Đã hoàn tất" : "Còn thiếu"}{c.required ? " · bắt buộc" : ""}</span></label>
              </li>
            ))}
          </ul>
          <Button className={cn("mt-2 w-full md:w-auto", big)} icon={<Save className="h-4 w-4" />} loading={save.pending} disabledReason={offline ?? (!canAct ? data.can.workspace_task.reason : !dirty ? "Chưa có thay đổi" : null)} onClick={doSave}>Lưu nháp checklist</Button>
          {cur.checklist_saved_at ? <p className="mt-1 text-xs text-muted">Lưu nháp lần cuối {timeOf(cur.checklist_saved_at)} {dmy(cur.checklist_saved_at)}</p> : null}
        </fieldset>
      ) : null}
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-semibold text-navy">Bằng chứng bắt buộc</legend>
        {cur.evidence.length ? cur.evidence.map((e) => (
          <div key={e.key} className="rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className={cn("font-semibold text-navy", mobile && "text-base")}>{e.label}</span>
              {e.value ? <StatusBadge tone="success">Đã có</StatusBadge> : <StatusBadge tone="warning">Còn thiếu</StatusBadge>}
            </div>
            {e.value ? (
              <p className="mt-1 break-words text-sm text-navy">{e.value}{e.source_system !== "app06" ? <span className="text-muted"> · Dữ liệu mô phỏng, chưa xác minh với {e.source_system === "crm" ? "CRM" : e.source_system === "workspace" ? "Workspace" : "hệ nguồn"}</span> : null}</p>
            ) : (
              <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                <Input aria-label={e.label} className={cn(big)} type={e.type === "date" ? "date" : "text"} placeholder={e.key.endsWith("_ref") ? "Mã tham chiếu ở hệ nguồn" : "Nhập nội dung ngắn"} value={values[e.key] ?? ""} disabled={!canAct} onChange={(ev) => setValues((v) => ({ ...v, [e.key]: ev.target.value }))} />
                <Button className={cn("w-full sm:w-auto", big)} loading={addEv.pending} disabledReason={offline ?? (!canAct ? data.can.workspace_task.reason : !values[e.key]?.trim() ? "Nhập giá trị trước" : null)} onClick={() => doAdd(e.key)}>Gắn</Button>
              </div>
            )}
          </div>
        )) : <p className="text-sm text-muted">Bước này không khai báo bằng chứng.</p>}
      </fieldset>
      {cur.step.branches.length ? (
        <Field label="Kết quả điều kiện" htmlFor="run-branch" required>
          <Select id="run-branch" className={big} value={branch} onChange={(e) => setBranch(e.target.value)} disabled={!canAct}>
            <option value="">Chọn kết quả</option>
            {cur.step.branches.map((b) => <option key={b.condition} value={b.condition}>{b.label} → {b.next_title}</option>)}
          </Select>
        </Field>
      ) : null}
      {blocked ? <MissingList title={blocked.title} items={blocked.items} /> : null}
      <Button variant="primary" size="lg" className={cn("w-full md:w-auto", big)} loading={complete.pending} disabledReason={completeReason} onClick={doComplete}>{mobile ? "Mở bước tiếp" : "Hoàn tất bước"}</Button>
      <p className="text-xs text-muted">{data.note}</p>
    </div>
  );
}

export function WorkspaceTaskButton({ data, onChanged, className, size = "lg" }: { data: RunDetail; onChanged: () => void; className?: string; size?: "md" | "lg" }) {
  const toast = useToast();
  const cur = data.current;
  const open = useAction(async (key: string) => api.post<{ outcome: string; message: string; external_state: string; external_id: string | null }>(`/runs/${data.run.id}/steps/${cur!.step_id}/workspace-task`, {}, key));
  const run = async () => {
    const r = await open.run();
    if (r) {
      toast.push({ tone: r.data.outcome === "timeout" || r.data.outcome === "error" ? "warning" : "success", title: r.data.message, detail: r.data.external_id ? `Mã việc ${r.data.external_id} · Chưa đồng bộ thật` : "Chưa đồng bộ thật · mô phỏng" });
    }
    onChanged();
  };
  const reason = !cur ? "Không có bước đang làm" : !data.can.workspace_task.ok ? data.can.workspace_task.reason : null;
  return <Button variant="primary" size={size} className={className} icon={<ExternalLink className="h-4 w-4" />} loading={open.pending} disabledReason={reason} onClick={run}>{cur && ["accepted", "completed"].includes(cur.external_state) ? "Xem việc ở Workspace" : cur?.external_state === "unknown" ? "Tra cứu và mở việc ở Workspace" : "Mở việc ở Workspace"}</Button>;
}

export function WorkspaceLookupButton({ data, onChanged }: { data: RunDetail; onChanged: () => void }) {
  const toast = useToast();
  const cur = data.current;
  const look = useAction(async (key: string) => api.post<{ found: boolean; external_id: string | null; external_state_label: string }>(`/runs/${data.run.id}/steps/${cur!.step_id}/workspace-task/lookup`, {}, key));
  if (!cur || !["unknown", "pending"].includes(cur.external_state)) return null;
  return <Button icon={<Search className="h-4 w-4" />} loading={look.pending} disabledReason={!data.can.workspace_task.ok ? data.can.workspace_task.reason : null} onClick={async () => { const r = await look.run(); if (r) toast.push({ tone: r.data.found ? "success" : "info", title: r.data.found ? `Đã có việc ${r.data.external_id}` : "Chưa có việc ở Workspace; được phép tạo lại với cùng mã tham chiếu" }); onChanged(); }}>Tra cứu theo mã tham chiếu</Button>;
}

function ProposeMigrationModal({ data, open, onClose, onDone }: { data: RunDetail; open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const target = data.can.propose_migration.target;
  const t = useApi<SopDetail>(open && target ? `/sops/${target.id}` : null);
  const done = new Set(data.executions.filter((e) => e.state === "completed").map((e) => e.step_id));
  const remaining = data.steps.filter((s) => !done.has(s.id) || s.id === data.current?.step_id);
  const [mapping, setMapping] = React.useState<Record<string, string>>({});
  const [risk, setRisk] = React.useState("");
  const [reason, setReason] = React.useState("");
  React.useEffect(() => {
    if (!open || !t.data) return;
    const ids = new Set(t.data.sop.steps.map((s) => s.id));
    setMapping(Object.fromEntries(remaining.map((s) => [s.id, ids.has(s.id) ? s.id : ""])));
    setRisk("");
    setReason("");
  }, [open, t.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const propose = useAction(async (key: string) => api.post<{ code: string; approval: { code: string } }>(`/runs/${data.run.id}/migrations`, { to_definition_id: target!.id, step_mapping: Object.fromEntries(Object.entries(mapping).map(([k, v]) => [k, v || null])), risk: risk.trim(), reason: reason.trim() }, key));
  const curMapped = data.current ? mapping[data.current.step_id] : "x";
  const problems = [!curMapped && "Bước hiện tại phải có bước tương ứng", risk.trim().length < 5 && "Rủi ro", reason.trim().length < 5 && "Lý do"].filter(Boolean) as string[];
  return (
    <Modal open={open} onClose={onClose} title={`Đề xuất chuyển ${data.run.code} sang ${target?.version_label ?? ""}`} size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={propose.pending} disabledReason={problems.length ? `Còn thiếu: ${problems.join(", ")}` : null} onClick={async () => { const r = await propose.run(); if (r) { toast.push({ tone: "success", title: `${r.data.code} chờ duyệt (${r.data.approval.code})`, detail: `${data.run.code} vẫn giữ ${data.pinned.version_label} tới khi được duyệt` }); onDone(); onClose(); } }}>Gửi đề xuất</Button></>}>
      <div className="space-y-4">
        <NoteBox>Lượt chạy vẫn dùng {data.pinned.code}/{data.pinned.version_label} cho tới khi người duyệt chấp thuận. Quyết định và việc áp dụng được ghi nhật ký riêng.</NoteBox>
        <div>
          <p className="text-sm font-semibold text-navy">Bước đã hoàn tất (giữ nguyên)</p>
          <p className="text-sm text-muted">{[...done].map((id) => data.steps.find((s) => s.id === id)?.title ?? id).join(", ") || "Chưa có"}</p>
        </div>
        <div className="space-y-2">
          <p className="text-sm font-semibold text-navy">Ánh xạ bước còn lại</p>
          {t.data ? remaining.map((s) => (
            <div key={s.id} className="grid items-center gap-2 sm:grid-cols-2">
              <span className="text-sm text-navy">{s.title}{s.id === data.current?.step_id ? " (đang làm)" : ""}</span>
              <Select aria-label={`Bước tương ứng cho ${s.title}`} value={mapping[s.id] ?? ""} onChange={(e) => setMapping((m) => ({ ...m, [s.id]: e.target.value }))}>
                <option value="">Không ánh xạ (bỏ)</option>
                {t.data!.sop.steps.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
              </Select>
            </div>
          )) : <p className="text-sm text-muted">Đang tải bản đích</p>}
        </div>
        <Field label="Rủi ro" htmlFor="mig-risk" required><Input id="mig-risk" value={risk} onChange={(e) => setRisk(e.target.value)} placeholder="Ví dụ: Thấp, các bước còn lại giữ nguyên mã" /></Field>
        <Field label="Lý do" htmlFor="mig-reason" required><Textarea id="mig-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

export function MigrationPanel({ data, onChanged }: { data: RunDetail; onChanged: () => void }) {
  const toast = useToast();
  const [proposing, setProposing] = React.useState(false);
  const [deciding, setDeciding] = React.useState<{ id: string; decision: "approve" | "reject" } | null>(null);
  const decide = useAction(async (key: string, migId: string, decision: string, hash: string, reason: string) => api.post<{ migration_status: string }>(`/run-migrations/${migId}/decide`, { decision, version_hash: hash, reason }, key));
  const mig = deciding ? data.migrations.find((m) => m.id === deciding.id) : null;
  return (
    <div className="space-y-3">
      {data.newer_versions.length ? data.newer_versions.map((v) => (
        <div key={v.id} className={cn("rounded-lg border px-4 py-3 text-sm", v.state === "current" ? "border-primary/30 bg-primary-soft text-navy" : "border-warning/40 bg-warning-soft text-warning")}>
          {v.version_label} {v.state === "current" ? "đã hiện hành" : `đang ${v.state_label.toLowerCase()}`}. {data.run.code} vẫn giữ {data.pinned.version_label}; không đổi quy trình giữa chừng.
        </div>
      )) : <p className="text-sm text-muted">Chưa có bản mới hơn trong phạm vi xem. {data.run.code} giữ {data.pinned.code}/{data.pinned.version_label}.</p>}
      {data.migrations.map((m) => (
        <div key={m.id} className="rounded-lg border border-border p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-navy">{m.code}: {m.from.version_label ?? "?"} → {m.to.version_label ?? "?"}</span>
            <StatusBadge tone={m.status === "applied" ? "success" : m.status === "pending" ? "pending" : "neutral"}>{m.status === "applied" ? "Đã áp dụng" : m.status === "pending" ? "Chờ duyệt" : m.status === "rejected" ? "Không duyệt" : m.status}</StatusBadge>
          </div>
          <p className="text-muted">Rủi ro: {m.risk} · Lý do: {m.reason}</p>
          {m.approval ? <p className="text-muted">{m.approval.code} · người duyệt {m.approval.reviewers.map((r) => r?.display_name).filter(Boolean).join(", ")} · <HashText hash={m.approval.content_hash} /></p> : null}
          {m.approval?.can_decide ? (
            <div className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" variant="primary" onClick={() => setDeciding({ id: m.id, decision: "approve" })}>Duyệt chuyển</Button>
              <Button size="sm" onClick={() => setDeciding({ id: m.id, decision: "reject" })}>Từ chối</Button>
            </div>
          ) : null}
        </div>
      ))}
      <Button icon={<GitCompareArrows className="h-4 w-4" />} disabledReason={data.can.propose_migration.ok ? null : data.can.propose_migration.reason} onClick={() => setProposing(true)}>Đề xuất chuyển phiên bản</Button>
      <ProposeMigrationModal data={data} open={proposing} onClose={() => setProposing(false)} onDone={onChanged} />
      <RiskConfirm
        open={Boolean(mig)}
        onClose={() => setDeciding(null)}
        title={deciding?.decision === "approve" ? "Duyệt chuyển phiên bản lượt chạy" : "Từ chối chuyển phiên bản"}
        tone={deciding?.decision === "approve" ? "primary" : "danger"}
        requireReason
        loading={decide.pending}
        confirmLabel={deciding?.decision === "approve" ? "Duyệt" : "Từ chối"}
        items={mig ? [
          { label: "Lượt chạy", value: data.run.code },
          { label: "Từ / sang", value: `${data.pinned.code} ${mig.from.version_label} → ${mig.to.version_label}` },
          { label: "Ánh xạ", value: Object.entries(mig.step_mapping).map(([k, v]) => `${k} → ${v ?? "bỏ"}`).join(", ") },
          { label: "Hash đề xuất", value: <HashText hash={mig.approval?.content_hash} /> },
          { label: "Ảnh hưởng", value: "Chỉ lượt chạy này; SOP và lượt chạy khác không đổi" }
        ] : []}
        onConfirm={async (reason) => {
          if (!mig?.approval) return;
          const r = await decide.run(mig.id, deciding!.decision, mig.approval.content_hash, reason);
          if (r) toast.push({ tone: "success", title: r.data.migration_status === "applied" ? "Đã áp dụng chuyển phiên bản" : "Đã ghi quyết định" });
          setDeciding(null);
          onChanged();
        }}
      />
    </div>
  );
}

