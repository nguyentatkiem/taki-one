"use client";
/**
 * Trình sửa bước SOP (chỉ trên bản nháp): tiêu đề, vai trò, loại bước (thường / điều kiện / kết thúc), nhánh, giới hạn vòng lặp,
 * bằng chứng, checklist, tham chiếu SLA (policy có phiên bản, không nhập số phút). "Thêm nhánh ngoại lệ" gắn một bước kết thúc
 * chuyển người phụ trách xử lý vào bước được chọn.
 */
import * as React from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button, Checkbox, Field, Input, Modal, Select } from "@taki/design-system";
import type { SopDefinitionRaw } from "./g4-common";

export const ROLE_OPTIONS: { key: string; label: string }[] = [
  { key: "assigned_sales", label: "Sales phụ trách" },
  { key: "sales_lead", label: "Trưởng nhóm Sales" },
  { key: "receiving_owner", label: "Người nhận việc" },
  { key: "hr", label: "Nhân sự phụ trách" },
  { key: "hr_lead", label: "Trưởng Nhân sự" },
  { key: "mentor", label: "Người hướng dẫn" },
  { key: "new_employee", label: "Nhân viên mới" },
  { key: "owner", label: "Chủ quy trình" }
];

export const OUTCOME_OPTIONS = [
  { key: "completed", label: "Hoàn tất có người chịu trách nhiệm" },
  { key: "needs_human_resolution", label: "Chuyển trưởng nhóm xử lý" }
];

const KEY_RE = /^[a-z][a-z0-9_]*$/;
type Step = Record<string, any>;

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

export function StepEditorModal({ open, def, stepId, onClose, onSave }: { open: boolean; def: SopDefinitionRaw; stepId: string | null; onClose: () => void; onSave: (next: SopDefinitionRaw) => void }) {
  const isNew = stepId === null;
  const [s, setS] = React.useState<Step>({});
  const [kind, setKind] = React.useState<"normal" | "branch" | "terminal">("normal");
  const [evidence, setEvidence] = React.useState("");
  React.useEffect(() => {
    if (!open) return;
    const base: Step = isNew ? { id: "", title: "", role: "assigned_sales", next: def.steps[0]?.id ?? null, evidence: [] } : clone(def.steps.find((x) => x.id === stepId) ?? {});
    setS(base);
    setKind(base.terminal ? "terminal" : base.branches?.length ? "branch" : "normal");
    setEvidence((base.evidence ?? []).join(", "));
  }, [open, stepId, def, isNew]);
  const others = def.steps.filter((x) => x.id !== stepId);
  const set = (patch: Step) => setS((cur) => ({ ...cur, ...patch }));
  const branches: { condition: string; next: string; label?: string }[] = s.branches ?? [];
  const checklist: { key: string; label: string; required: boolean }[] = s.checklist ?? [];
  const evList = evidence.split(",").map((x) => x.trim()).filter(Boolean);
  const problems = [
    !KEY_RE.test(s.id ?? "") && "Mã bước dạng chữ thường, số, gạch dưới",
    isNew && def.steps.some((x) => x.id === s.id) && "Mã bước bị trùng",
    !(s.title ?? "").trim() && "Tên bước",
    kind === "branch" && !branches.length && "Ít nhất một nhánh",
    kind === "branch" && branches.some((b) => !KEY_RE.test(b.condition) || !b.next) && "Nhánh cần mã điều kiện và bước tiếp",
    evList.some((x) => !KEY_RE.test(x)) && "Mã bằng chứng dạng chữ thường, số, gạch dưới",
    checklist.some((c) => !KEY_RE.test(c.key) || !c.label.trim()) && "Mục checklist cần mã và nhãn",
    s.sla_ref && !/^[A-Z][A-Z0-9_]*\.[\w.@-]+$/.test(s.sla_ref) && "SLA là tham chiếu policy dạng HỆ.tên-policy"
  ].filter(Boolean) as string[];
  const save = () => {
    const step: Step = { id: s.id, title: s.title.trim(), role: s.role ?? "" };
    if (kind === "terminal") {
      step.terminal = true;
      step.outcome = s.outcome ?? "completed";
    } else if (kind === "branch") step.branches = branches.map((b) => ({ condition: b.condition, next: b.next, ...(b.label?.trim() ? { label: b.label.trim() } : {}) }));
    else step.next = s.next ?? null;
    if (kind !== "terminal" && s.max_attempts) {
      step.max_attempts = Number(s.max_attempts);
      if (s.on_limit) step.on_limit = s.on_limit;
    }
    if (s.wait_for) step.wait_for = s.wait_for;
    step.evidence = evList;
    if (checklist.length) step.checklist = checklist.map((c) => ({ key: c.key, label: c.label.trim(), required: Boolean(c.required) }));
    if (s.output_schema) step.output_schema = s.output_schema;
    if (s.sla_ref) step.sla_ref = s.sla_ref;
    if (s.external_action) step.external_action = s.external_action;
    if (s.alert_on_overdue) step.alert_on_overdue = s.alert_on_overdue;
    const next = clone(def);
    if (isNew) next.steps.push(step);
    else next.steps = next.steps.map((x) => (x.id === stepId ? step : x));
    onSave(next);
  };
  const remove = () => {
    const next = clone(def);
    next.steps = next.steps.filter((x) => x.id !== stepId);
    onSave(next);
  };
  return (
    <Modal open={open} onClose={onClose} title={isNew ? "Thêm bước" : `Sửa bước ${s.title ?? ""}`} size="lg" footer={<>
      {!isNew ? <Button variant="danger" icon={<Trash2 className="h-4 w-4" />} onClick={remove}>Xoá bước</Button> : null}
      <span className="flex-1" />
      <Button onClick={onClose}>Huỷ</Button>
      <Button variant="primary" disabledReason={problems.length ? `Còn thiếu: ${problems.join("; ")}` : null} onClick={save}>Áp vào bản nháp</Button>
    </>}>
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Mã bước (ổn định)" htmlFor="st-id" required hint={isNew ? "Không đổi sau khi phát hành" : "Mã bước giữ nguyên để lượt chạy và chuyển phiên bản đối chiếu được"}>
            <Input id="st-id" value={s.id ?? ""} disabled={!isNew} onChange={(e) => set({ id: e.target.value.trim() })} />
          </Field>
          <Field label="Tên bước" htmlFor="st-title" required><Input id="st-title" value={s.title ?? ""} onChange={(e) => set({ title: e.target.value })} placeholder="Ví dụ: 03 · Tư vấn và ghi nhận" /></Field>
          <Field label="Người làm (vai trò)" htmlFor="st-role" required>
            <Select id="st-role" value={s.role ?? ""} onChange={(e) => set({ role: e.target.value })}>
              <option value="">Chưa chọn</option>
              {ROLE_OPTIONS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
            </Select>
          </Field>
          <Field label="Loại bước" htmlFor="st-kind">
            <Select id="st-kind" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
              <option value="normal">Bước thường (có bước tiếp)</option>
              <option value="branch">Điều kiện (rẽ nhánh)</option>
              <option value="terminal">Điểm kết thúc</option>
            </Select>
          </Field>
        </div>
        {kind === "normal" ? (
          <Field label="Bước tiếp" htmlFor="st-next">
            <Select id="st-next" value={s.next ?? ""} onChange={(e) => set({ next: e.target.value || null })}>
              <option value="">Chưa chọn (nhánh không kết thúc)</option>
              {others.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
            </Select>
          </Field>
        ) : null}
        {kind === "branch" ? (
          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold text-navy">Nhánh (cần một nhánh mặc định mã "otherwise")</legend>
            {branches.map((b, i) => (
              <div key={i} className="grid gap-2 rounded-lg border border-border p-3 sm:grid-cols-[1fr_1fr_1fr_auto]">
                <Input aria-label={`Mã điều kiện nhánh ${i + 1}`} value={b.condition} onChange={(e) => set({ branches: branches.map((x, j) => (j === i ? { ...x, condition: e.target.value.trim() } : x)) })} placeholder="contact_data_complete" />
                <Input aria-label={`Nhãn nhánh ${i + 1}`} value={b.label ?? ""} onChange={(e) => set({ branches: branches.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} placeholder="Đủ" />
                <Select aria-label={`Bước tiếp của nhánh ${i + 1}`} value={b.next} onChange={(e) => set({ branches: branches.map((x, j) => (j === i ? { ...x, next: e.target.value } : x)) })}>
                  <option value="">Chọn bước tiếp</option>
                  {others.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
                </Select>
                <Button variant="ghost" aria-label={`Bỏ nhánh ${i + 1}`} icon={<Trash2 className="h-4 w-4" />} onClick={() => set({ branches: branches.filter((_, j) => j !== i) })} />
              </div>
            ))}
            <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => set({ branches: [...branches, { condition: branches.some((b) => b.condition === "otherwise") ? "" : "otherwise", next: "", label: branches.some((b) => b.condition === "otherwise") ? "" : "Còn lại" }] })}>Thêm nhánh</Button>
          </fieldset>
        ) : null}
        {kind === "terminal" ? (
          <Field label="Kết quả tại điểm kết thúc" htmlFor="st-outcome">
            <Select id="st-outcome" value={s.outcome ?? "completed"} onChange={(e) => set({ outcome: e.target.value })}>
              {OUTCOME_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
            </Select>
          </Field>
        ) : (
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Chờ sự kiện" htmlFor="st-wait" hint="Ví dụ data_updated"><Input id="st-wait" value={s.wait_for ?? ""} onChange={(e) => set({ wait_for: e.target.value.trim() || undefined })} /></Field>
            <Field label="Số lần tối đa (vòng lặp)" htmlFor="st-max"><Input id="st-max" type="number" min={1} max={10} value={s.max_attempts ?? ""} onChange={(e) => set({ max_attempts: e.target.value ? Number(e.target.value) : undefined })} /></Field>
            <Field label="Khi quá giới hạn" htmlFor="st-limit">
              <Select id="st-limit" value={s.on_limit ?? ""} onChange={(e) => set({ on_limit: e.target.value || undefined })}>
                <option value="">Không có</option>
                {others.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
              </Select>
            </Field>
          </div>
        )}
        <Field label="Bằng chứng hoàn tất (mã, cách nhau bằng dấu phẩy)" htmlFor="st-ev" hint="Ví dụ crm_activity_ref, next_action, due_at. Dấu tích checklist không thay thế bằng chứng">
          <Input id="st-ev" value={evidence} onChange={(e) => setEvidence(e.target.value)} />
        </Field>
        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold text-navy">Checklist</legend>
          {checklist.map((c, i) => (
            <div key={i} className="grid items-center gap-2 sm:grid-cols-[1fr_2fr_auto_auto]">
              <Input aria-label={`Mã mục ${i + 1}`} value={c.key} onChange={(e) => set({ checklist: checklist.map((x, j) => (j === i ? { ...x, key: e.target.value.trim() } : x)) })} placeholder="need_recorded" />
              <Input aria-label={`Nhãn mục ${i + 1}`} value={c.label} onChange={(e) => set({ checklist: checklist.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} placeholder="Ghi nhu cầu khách" />
              <Checkbox label="Bắt buộc" checked={Boolean(c.required)} onChange={(v) => set({ checklist: checklist.map((x, j) => (j === i ? { ...x, required: v } : x)) })} />
              <Button variant="ghost" aria-label={`Bỏ mục ${i + 1}`} icon={<Trash2 className="h-4 w-4" />} onClick={() => set({ checklist: checklist.filter((_, j) => j !== i) })} />
            </div>
          ))}
          <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => set({ checklist: [...checklist, { key: "", label: "", required: true }] })}>Thêm mục checklist</Button>
        </fieldset>
        <Field label="SLA tham chiếu (policy có phiên bản)" htmlFor="st-sla" hint="Dạng HỆ.tên-policy, ví dụ WORKSPACE.handoff-ack-policy. Không nhập số phút: số phút đọc từ cấu hình có phiên bản lúc chạy">
          <Input id="st-sla" value={s.sla_ref ?? ""} onChange={(e) => set({ sla_ref: e.target.value.trim() || undefined })} />
        </Field>
      </div>
    </Modal>
  );
}

/** Thêm nhánh ngoại lệ: bước kết thúc chuyển người có thẩm quyền xử lý, gắn vào một bước có sẵn. */
export function ExceptionBranchModal({ open, def, onClose, onSave }: { open: boolean; def: SopDefinitionRaw; onClose: () => void; onSave: (next: SopDefinitionRaw) => void }) {
  const sources = def.steps.filter((s) => !s.terminal);
  const [from, setFrom] = React.useState("");
  const [cond, setCond] = React.useState("exception_case");
  const [label, setLabel] = React.useState("Ngoại lệ");
  const [title, setTitle] = React.useState("Chuyển trưởng nhóm xử lý ngoại lệ");
  const [role, setRole] = React.useState("sales_lead");
  React.useEffect(() => {
    if (open) {
      setFrom(sources[0]?.id ?? "");
      setCond("exception_case");
      setLabel("Ngoại lệ");
      setTitle("Chuyển trưởng nhóm xử lý ngoại lệ");
      setRole("sales_lead");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const save = () => {
    const next = clone(def);
    let n = 1;
    while (next.steps.some((s) => s.id === `exception_${n}`)) n++;
    const id = `exception_${n}`;
    next.steps.push({ id, title, role, terminal: true, outcome: "needs_human_resolution", evidence: ["escalation_ref"] });
    next.steps = next.steps.map((s) => {
      if (s.id !== from) return s;
      if (s.branches?.length) return { ...s, branches: [{ condition: cond, next: id, label }, ...s.branches] };
      const { next: old, ...rest } = s;
      return { ...rest, branches: [{ condition: cond, next: id, label }, ...(old ? [{ condition: "otherwise", next: old, label: "Còn lại" }] : [])] };
    });
    onSave(next);
  };
  const problems = [!from && "Bước gắn nhánh", !KEY_RE.test(cond) && "Mã điều kiện dạng chữ thường", cond === "otherwise" && "Mã điều kiện không được là otherwise", !title.trim() && "Tên bước ngoại lệ"].filter(Boolean) as string[];
  return (
    <Modal open={open} onClose={onClose} title="Thêm nhánh ngoại lệ" size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" disabledReason={problems.length ? `Còn thiếu: ${problems.join("; ")}` : null} onClick={save}>Thêm vào bản nháp</Button></>}>
      <div className="space-y-4">
        <Field label="Gắn vào bước" htmlFor="ex-from" required>
          <Select id="ex-from" value={from} onChange={(e) => setFrom(e.target.value)}>
            {sources.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
          </Select>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Mã điều kiện" htmlFor="ex-cond" required><Input id="ex-cond" value={cond} onChange={(e) => setCond(e.target.value.trim())} /></Field>
          <Field label="Nhãn nhánh" htmlFor="ex-label"><Input id="ex-label" value={label} onChange={(e) => setLabel(e.target.value)} /></Field>
        </div>
        <Field label="Tên bước ngoại lệ (điểm kết thúc)" htmlFor="ex-title" required><Input id="ex-title" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Người xử lý" htmlFor="ex-role">
          <Select id="ex-role" value={role} onChange={(e) => setRole(e.target.value)}>
            {ROLE_OPTIONS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
          </Select>
        </Field>
        <p className="text-sm text-muted">Bước gắn nhánh sẽ trở thành điều kiện; đường cũ được giữ là nhánh mặc định "Còn lại". Ngoại lệ thực tế của một lượt chạy vẫn tạo ở màn Ngoại lệ, không sửa SOP.</p>
      </div>
    </Modal>
  );
}
