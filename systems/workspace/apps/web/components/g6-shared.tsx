"use client";
/**
 * Thành phần dùng chung nhóm G6 (hiệu suất): kiểu dữ liệu từ API, định dạng tỷ lệ (null = "Chưa đủ dữ liệu", không thay bằng 0),
 * chọn kỳ, hộp thoại Cập nhật kết quả (giá trị/mốc, ghi chú, tải bằng chứng), Cách tính, Phản hồi sai lệch.
 * Không có chỉ số nào suy ra từ tin nhắn, giờ online hay camera.
 */
import * as React from "react";
import { Calculator, ExternalLink, Link2, MessageSquareWarning, Paperclip, Plus, ShieldCheck, Trash2, Upload } from "lucide-react";
import { Button, Field, Input, Modal, Notice, ProgressBar, SegmentedControl, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { api, useAction, type ApiError } from "@/lib/api";
import { DropZone, FileChip, UploadQueue, openFile, useFiles, useUploader, type MemberLite } from "./common";
import { dmy, timeOf } from "@/lib/format";

// ---------------------------------------------------------------- Kiểu dữ liệu

export interface Score { completion: number | null; contribution: number | null; rule: string; reason_null: string | null }
export interface KpiUpdateDto { id: string; kpi_id: string; kpi_title: string | null; value: number | null; milestones_done: number | null; note: string | null; evidence_file_ids: string[]; evidence_links: { label: string; url: string }[]; status: string; status_label: string; updated_by: MemberLite | null; created_at: string; reviewed_by: MemberLite | null; reviewed_at: string | null; review_note: string | null }
export interface KpiDto {
  id: string; goal_id: string; title: string; description: string | null; direction: "higher_better" | "lower_better" | "binary" | "milestone"; direction_label: string; weight: number; unit: string | null;
  target: number | null; baseline: number | null; actual: number | null; milestones_total: number | null; milestones_done: number | null; value_text: string;
  data_source: string; data_source_label: string; update_cycle: string; update_cycle_label: string; rule_text: string | null; cap: number | null; cap_label: string; zero_target_rule: string | null;
  position: number; version: number; updated_at: string | null; updated_by: MemberLite | null; score: Score; evidence_file_ids: string[]; evidence_links: { label: string; url: string }[];
  latest_update: KpiUpdateDto | null; verification: string; feedback_open: number;
}
export interface GoalChangeDto { id: string; kpi_id: string | null; kpi_title: string | null; field: string; field_label: string; old_value: string | null; new_value: string | null; reason: string; changed_by: MemberLite | null; version_no: number; created_at: string }
export interface GoalDto {
  id: string; title: string; description: string | null; status: string; status_label: string; locked: boolean; locked_at: string | null; locked_by: MemberLite | null; manager: MemberLite | null;
  overachieve_cap: number | null; version: number; definition_version: number; weight_sum: number; weight_error: string | null;
  scorecard: { total: number | null; reason_null: string | null; weight_sum: number; partial_total: number | null; partial_note: string | null };
  can: { update: boolean; verify: boolean; lock: boolean; change: boolean; feedback: boolean };
  kpis: KpiDto[]; changes: GoalChangeDto[];
}
export interface FeedbackDto { id: string; object_type: string; object_id: string; object_title: string | null; body: string; status: string; status_label: string; response: string | null; responded_by: MemberLite | null; created_at: string; resolved_at: string | null }
export interface PeriodDto { id: string; code: string; label: string; start_date: string; end_date: string; status: string }
export interface GoalsView {
  member: MemberLite & { title?: string | null; department_name?: string | null };
  viewer_role: "self" | "manager";
  period: PeriodDto;
  periods: { code: string; label: string; status?: string }[];
  goals: GoalDto[];
  summary: {
    total: number | null; reason_null: string | null; partial_total: number | null; band: { tone: "success" | "info" | "warning" | "neutral"; title: string; text: string };
    previous: { code: string; label: string; total: number | null; reason_null: string | null } | null; delta_points: number | null; delta_note: string;
    evidence_count: number; verified_updates: number; kpi_count: number; missing: { kpi_id: string; title: string; reason: string | null }[];
  };
  evidence_file_ids: string[];
  updates: KpiUpdateDto[];
  feedback: FeedbackDto[];
  definition: { formula: string; rules: string[]; principles: string[] };
  team: MemberLite[];
}

// ---------------------------------------------------------------- Định dạng

const nf = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 2 });
export function num(v: number | null | undefined): string {
  return v === null || v === undefined ? "N/A" : nf.format(v);
}

/** Tỷ lệ 0..n → "86%"; null → nhãn thiếu dữ liệu (không bao giờ hiển thị 0% thay cho thiếu dữ liệu). */
export function pct(v: number | null | undefined, empty = "Chưa đủ dữ liệu"): string {
  if (v === null || v === undefined || Number.isNaN(v)) return empty;
  return `${nf.format(Math.round(v * 1000) / 10)}%`;
}

export function deltaPoints(v: number | null | undefined): { text: string; tone: "success" | "danger" | "muted" } | null {
  if (v === null || v === undefined) return null;
  const p = Math.round(v * 1000) / 10;
  return { text: `${p > 0 ? "+" : ""}${nf.format(p)} điểm %`, tone: p > 0 ? "success" : p < 0 ? "danger" : "muted" };
}

/** Số nhập kiểu Việt Nam: "80.000" = 80000, "2,5" = 2.5; "2.5" giữ là 2.5. NaN khi không hợp lệ. */
export function parseVnNumber(raw: string): number {
  const t = raw.trim().replace(/\s/g, "");
  if (!t) return Number.NaN;
  if (t.includes(",")) return Number(t.replace(/\./g, "").replace(",", "."));
  if (/^-?\d{1,3}(\.\d{3})+$/.test(t)) return Number(t.replace(/\./g, ""));
  return Number(t);
}

export function dateRange(a: string, b: string): string {
  return `${dmy(a)} - ${dmy(b)}`;
}

export function dateTime(iso: string | null | undefined): string {
  return iso ? `${timeOf(iso)} ${dmy(iso)}` : "N/A";
}

export const VERIFY_TONE: Record<string, "success" | "warning" | "danger" | "neutral"> = { verified: "success", submitted: "warning", disputed: "danger", none: "neutral" };
export const VERIFY_LABEL: Record<string, string> = { verified: "Đã xác minh", submitted: "Chờ xác minh", disputed: "Phản hồi sai lệch", none: "Chưa cập nhật" };

export function ScoreCell({ score }: { score: Score }) {
  if (score.completion === null) return <span className="text-sm font-semibold text-warning" title={score.reason_null ?? undefined}>Chưa đủ dữ liệu</span>;
  return <span className="text-sm font-semibold tabular-nums text-navy">{pct(score.completion)}</span>;
}

export function KpiProgress({ kpi, compact }: { kpi: KpiDto; compact?: boolean }) {
  const c = kpi.score.completion;
  return (
    <div className={cn("flex items-center gap-2", compact ? "min-w-[120px]" : "min-w-[160px]")}>
      <div className="flex-1"><ProgressBar value={c === null ? 0 : Math.min(1, c)} tone={c === null ? "neutral" : c >= 1 ? "success" : c >= 0.6 ? "info" : "warning"} label={`Tiến độ ${kpi.title}: ${pct(c)}`} /></div>
      <span className={cn("w-[52px] shrink-0 text-right text-sm font-semibold tabular-nums", c === null ? "text-warning" : "text-navy")}>{c === null ? "N/A" : pct(c)}</span>
    </div>
  );
}

// ---------------------------------------------------------------- Chọn kỳ

export function PeriodSelect({ value, periods, onChange, id = "g6-period", label = "Kỳ" }: { value: string; periods: { code: string; label: string }[]; onChange: (code: string) => void; id?: string; label?: string }) {
  return (
    <label className="flex items-center gap-2 text-sm" htmlFor={id}>
      <span className="sr-only">{label}</span>
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} className="h-10 min-w-[160px]">
        {periods.map((p) => <option key={p.code} value={p.code}>{p.label}</option>)}
      </Select>
    </label>
  );
}

// ---------------------------------------------------------------- Bằng chứng

export function EvidenceFiles({ ids, links, compact, empty = "Chưa có bằng chứng" }: { ids: string[]; links?: { label: string; url: string }[]; compact?: boolean; empty?: string }) {
  const { files } = useFiles(ids);
  if (!ids.length && !links?.length) return <span className="text-sm text-muted">{empty}</span>;
  return (
    <div className="space-y-1.5">
      {files.map((f) => <FileChip key={f.id} file={f} compact={compact} />)}
      {ids.length > files.length ? <p className="text-xs text-muted">{ids.length - files.length} tệp bạn không có quyền xem hoặc đã thu hồi.</p> : null}
      {links?.map((l, i) => (
        <a key={`${l.url}-${i}`} href={l.url} target="_blank" rel="noopener noreferrer nofollow" className="flex items-center gap-1.5 text-sm text-primary hover:underline">
          <Link2 className="h-4 w-4 shrink-0" aria-hidden />
          <span className="truncate">{l.label}</span>
          <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden />
        </a>
      ))}
    </div>
  );
}

/** Tên tệp bằng chứng dạng liên kết gọn (bảng KPI). */
export function EvidenceInline({ ids, links }: { ids: string[]; links: { label: string; url: string }[] }) {
  const { files } = useFiles(ids);
  if (!ids.length && !links.length) return <span className="text-sm text-muted">Chưa có</span>;
  return (
    <ul className="space-y-1">
      {files.map((f) => (
        <li key={f.id} className="flex min-w-0 items-center gap-1.5 text-sm">
          <Paperclip className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
          <button type="button" className="truncate text-left text-primary hover:underline" title={f.name} onClick={() => openFile(f.id, f.can_preview ? "preview" : "download").catch(() => undefined)} disabled={!f.can_preview && !f.can_download}>
            {f.name}
          </button>
        </li>
      ))}
      {links.map((l, i) => (
        <li key={i} className="flex min-w-0 items-center gap-1.5 text-sm">
          <Link2 className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
          <a href={l.url} target="_blank" rel="noopener noreferrer nofollow" className="truncate text-primary hover:underline">{l.label}</a>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- Cập nhật kết quả

export function KpiUpdateDialog({ open, onClose, goal, kpis, initialKpiId, onDone }: { open: boolean; onClose: () => void; goal: GoalDto | null; kpis: KpiDto[]; initialKpiId?: string | null; onDone: () => void }) {
  const toast = useToast();
  const [kpiId, setKpiId] = React.useState<string>("");
  const [value, setValue] = React.useState("");
  const [binary, setBinary] = React.useState<"1" | "0">("1");
  const [note, setNote] = React.useState("");
  const [fileIds, setFileIds] = React.useState<string[]>([]);
  const [links, setLinks] = React.useState<{ label: string; url: string }[]>([]);
  const [linkLabel, setLinkLabel] = React.useState("");
  const [linkUrl, setLinkUrl] = React.useState("");
  const [err, setErr] = React.useState<Record<string, string>>({});
  const kpi = kpis.find((k) => k.id === kpiId) ?? null;
  const goalId = kpi?.goal_id ?? goal?.id ?? null;
  const uploader = useUploader({ context_type: "goal", context_id: goalId, onDone: (fid) => setFileIds((x) => (x.includes(fid) ? x : [...x, fid])) });
  const { files } = useFiles(fileIds);
  const fileInput = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const k = kpis.find((x) => x.id === initialKpiId) ?? kpis[0] ?? null;
    setKpiId(k?.id ?? "");
    setNote("");
    setFileIds([]);
    setLinks([]);
    setErr({});
    uploader.clearDone();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialKpiId]);
  React.useEffect(() => {
    if (!kpi) return;
    setValue(kpi.direction === "milestone" ? String(kpi.milestones_done ?? "") : kpi.actual === null ? "" : String(kpi.actual));
    setBinary(kpi.actual !== null && kpi.actual < 1 ? "0" : "1");
  }, [kpi?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const uploading = uploader.items.some((i) => ["hashing", "uploading", "completing", "paused"].includes(i.state));
  const act = useAction(async (key: string) => {
    if (!kpi) throw new Error("Chọn KPI");
    const body: Record<string, unknown> = { note: note.trim(), evidence_file_ids: fileIds, evidence_links: links, expected_version: kpi.version };
    if (kpi.direction === "milestone") body.milestones_done = value === "" ? null : Number(value);
    else if (kpi.direction === "binary") body.value = Number(binary);
    else body.value = value === "" ? null : parseVnNumber(value);
    return api.post(`/performance/kpis/${kpi.id}/updates`, body, key);
  });

  const submit = async () => {
    const e: Record<string, string> = {};
    if (!kpi) e.kpi = "Chọn KPI";
    if (kpi && kpi.direction !== "binary" && value.trim() === "") e.value = kpi.direction === "milestone" ? "Nhập số mốc đã đạt" : "Nhập giá trị thực tế";
    if (kpi?.direction === "milestone" && kpi.milestones_total !== null && Number(value) > kpi.milestones_total) e.value = `Tối đa ${kpi.milestones_total} mốc`;
    if (kpi?.direction === "milestone" && value.trim() !== "" && !/^\d+$/.test(value.trim())) e.value = "Số mốc là số nguyên không âm";
    if (kpi && kpi.direction !== "binary" && kpi.direction !== "milestone" && value.trim() !== "" && !Number.isFinite(parseVnNumber(value))) e.value = "Giá trị không hợp lệ";
    if (!note.trim()) e.note = "Nhập ghi chú cho lần cập nhật";
    setErr(e);
    if (Object.keys(e).length) return;
    const r = await act.run();
    if (r) {
      toast.push({ tone: "success", title: "Đã gửi kết quả", detail: "Kết quả chờ quản lý xác minh." });
      onDone();
      onClose();
    } else if (act.error?.code === "VERSION_CONFLICT") onDone();
  };

  const addLink = () => {
    if (!linkLabel.trim() || !/^https?:\/\/\S+$/i.test(linkUrl.trim())) { setErr((x) => ({ ...x, link: "Nhập tên và liên kết bắt đầu bằng http(s)://" })); return; }
    setLinks((x) => [...x, { label: linkLabel.trim(), url: linkUrl.trim() }]);
    setLinkLabel("");
    setLinkUrl("");
    setErr((x) => { const { link: _l, ...rest } = x; return rest; });
  };

  return (
    <Modal open={open} onClose={onClose} title="Cập nhật kết quả" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={!kpi ? "Chưa có KPI để cập nhật" : uploading ? "Đợi tải tệp xong" : null} onClick={submit}>Gửi kết quả</Button></>}>
      {!kpis.length ? <Notice tone="info">Chưa có KPI trong kỳ để cập nhật.</Notice> : (
        <div className="space-y-4">
          <Field label="KPI" htmlFor="g6-upd-kpi" error={err.kpi} required>
            <Select id="g6-upd-kpi" value={kpiId} onChange={(e) => setKpiId(e.target.value)}>
              {kpis.map((k) => <option key={k.id} value={k.id}>{k.title}</option>)}
            </Select>
          </Field>
          {kpi ? (
            <div className="rounded-md bg-subtle px-3 py-2 text-[13px] text-text">
              <p><span className="text-muted">Cách tính:</span> {kpi.direction_label}. {kpi.score.rule}</p>
              <p><span className="text-muted">Hiện tại:</span> {kpi.value_text} · <span className="text-muted">Nguồn:</span> {kpi.data_source_label}</p>
            </div>
          ) : null}
          {kpi?.direction === "binary" ? (
            <SegmentedControl label="Kết quả" value={binary} onChange={setBinary} options={[{ key: "1", label: "Đạt" }, { key: "0", label: "Chưa đạt" }]} />
          ) : kpi ? (
            <Field label={kpi.direction === "milestone" ? `Số mốc đã đạt${kpi.milestones_total !== null ? ` (trên ${kpi.milestones_total})` : ""}` : `Giá trị thực tế${kpi.unit ? ` (${kpi.unit})` : ""}`} htmlFor="g6-upd-value" error={err.value} required>
              <Input id="g6-upd-value" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} invalid={Boolean(err.value)} />
            </Field>
          ) : null}
          <Field label="Ghi chú" htmlFor="g6-upd-note" error={err.note} required hint="Nêu nguồn số liệu, thời điểm chốt, việc đã nghiệm thu liên quan.">
            <Textarea id="g6-upd-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} invalid={Boolean(err.note)} />
          </Field>
          <div>
            <p className="mb-1.5 text-sm font-semibold text-navy">Bằng chứng</p>
            <DropZone onFiles={(f) => uploader.add(f)} disabled={!goalId}>
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-border-strong px-4 py-3 text-sm text-muted">
                <Upload className="h-4 w-4" aria-hidden />
                <span>Kéo thả tệp vào đây hoặc</span>
                <Button size="sm" onClick={() => fileInput.current?.click()} disabledReason={!goalId ? "Chọn KPI trước" : null}>Chọn tệp</Button>
                <input ref={fileInput} type="file" multiple className="sr-only" aria-label="Chọn tệp bằng chứng" onChange={(e) => { if (e.target.files?.length) uploader.add(e.target.files); e.target.value = ""; }} />
              </div>
            </DropZone>
            <div className="mt-2 space-y-2">
              <UploadQueue uploader={uploader} title="Đang tải bằng chứng" />
              {files.map((f) => <FileChip key={f.id} file={f} compact onRemove={() => setFileIds((x) => x.filter((y) => y !== f.id))} />)}
            </div>
          </div>
          <div>
            <p className="mb-1.5 text-sm font-semibold text-navy">Liên kết bằng chứng</p>
            <div className="grid gap-2 sm:grid-cols-[1fr_1.4fr_auto]">
              <Input aria-label="Tên liên kết" placeholder="Tên (ví dụ Báo cáo Fanpage)" value={linkLabel} onChange={(e) => setLinkLabel(e.target.value)} />
              <Input aria-label="Địa chỉ liên kết" placeholder="https://..." value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} />
              <Button icon={<Plus className="h-4 w-4" />} onClick={addLink}>Thêm</Button>
            </div>
            {err.link ? <p className="mt-1 text-xs text-danger">{err.link}</p> : null}
            {links.length ? (
              <ul className="mt-2 space-y-1">
                {links.map((l, i) => (
                  <li key={i} className="flex items-center gap-2 text-sm">
                    <Link2 className="h-4 w-4 text-primary" aria-hidden /><span className="min-w-0 flex-1 truncate">{l.label} · {l.url}</span>
                    <button type="button" className="rounded p-1.5 text-muted hover:bg-subtle" aria-label={`Bỏ liên kết ${l.label}`} onClick={() => setLinks((x) => x.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          <p className="text-xs text-muted">Kết quả gửi lên ở trạng thái chờ quản lý xác minh. Hiệu suất không tính từ tin nhắn, giờ online hay camera.</p>
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- Cách tính

export function CalcDialog({ open, onClose, view }: { open: boolean; onClose: () => void; view: GoalsView }) {
  const kpis = view.goals.flatMap((g) => g.kpis);
  return (
    <Modal open={open} onClose={onClose} title="Cách tính kết quả" size="lg">
      <div className="space-y-4 text-sm">
        <Notice tone="info" title="Công thức tổng">{view.definition.formula}</Notice>
        {kpis.map((k) => (
          <section key={k.id} className="rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h3 className="font-semibold text-navy">{k.title}</h3>
              <span className="text-xs font-semibold text-muted">Trọng số {num(k.weight)}%</span>
            </div>
            <dl className="mt-2 grid gap-x-4 gap-y-1.5 sm:grid-cols-[150px_1fr]">
              <dt className="text-muted">Loại chỉ số</dt><dd>{k.direction_label}</dd>
              <dt className="text-muted">Quy tắc tính</dt><dd>{k.score.rule}</dd>
              {k.rule_text ? <><dt className="text-muted">Thoả thuận đầu kỳ</dt><dd>{k.rule_text}</dd></> : null}
              <dt className="text-muted">Nguồn dữ liệu</dt><dd>{k.data_source_label}</dd>
              <dt className="text-muted">Chu kỳ cập nhật</dt><dd>{k.update_cycle_label}</dd>
              <dt className="text-muted">Vượt mục tiêu</dt><dd>{k.cap_label}</dd>
              <dt className="text-muted">Số liệu</dt><dd>{k.value_text}</dd>
              <dt className="text-muted">Kết quả</dt>
              <dd>{k.score.completion === null ? <span className="font-semibold text-warning">Chưa đủ dữ liệu: {k.score.reason_null}</span> : <>{pct(k.score.completion)} × {num(k.weight)}% = <b>{pct(k.score.contribution)}</b></>}</dd>
            </dl>
          </section>
        ))}
        <div>
          <p className="font-semibold text-navy">Quy tắc chung</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-text">{view.definition.rules.map((r) => <li key={r}>{r}</li>)}</ul>
        </div>
        <Notice tone="neutral">{view.definition.principles.join(" ")}</Notice>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Phản hồi sai lệch

export function FeedbackDialog({ open, onClose, kpis, feedback, onDone, canSend }: { open: boolean; onClose: () => void; kpis: KpiDto[]; feedback: FeedbackDto[]; onDone: () => void; canSend: boolean }) {
  const toast = useToast();
  const [kpiId, setKpiId] = React.useState("");
  const [body, setBody] = React.useState("");
  React.useEffect(() => { if (open) { setKpiId(kpis[0]?.id ?? ""); setBody(""); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = useAction(async (key: string) => api.post("/performance/feedback", { object_type: "kpi", object_id: kpiId, body: body.trim() }, key));
  return (
    <Modal open={open} onClose={onClose} title="Phản hồi sai lệch" size="md" footer={canSend ? <><Button onClick={onClose}>Đóng</Button><Button variant="primary" loading={act.pending} disabledReason={!kpiId ? "Chọn KPI" : body.trim().length < 5 ? "Mô tả sai lệch ít nhất 5 ký tự" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã gửi phản hồi sai lệch", detail: "Quản lý sẽ trả lời trong mục này." }); setBody(""); onDone(); } }}>Gửi phản hồi</Button></> : <Button onClick={onClose}>Đóng</Button>}>
      <div className="space-y-4">
        {canSend ? (
          <>
            <p className="text-sm text-muted">Bạn thấy số liệu, nguồn dữ liệu hoặc cách tính chưa đúng? Mô tả cụ thể để quản lý kiểm tra lại.</p>
            <Field label="KPI" htmlFor="g6-fb-kpi" required>
              <Select id="g6-fb-kpi" value={kpiId} onChange={(e) => setKpiId(e.target.value)}>{kpis.map((k) => <option key={k.id} value={k.id}>{k.title}</option>)}</Select>
            </Field>
            <Field label="Nội dung sai lệch" htmlFor="g6-fb-body" required>
              <Textarea id="g6-fb-body" rows={3} value={body} onChange={(e) => setBody(e.target.value)} />
            </Field>
          </>
        ) : null}
        <FeedbackList items={feedback} onChanged={onDone} />
      </div>
    </Modal>
  );
}

export function FeedbackList({ items, onChanged, canRespond }: { items: FeedbackDto[]; onChanged: () => void; canRespond?: boolean }) {
  const toast = useToast();
  const [draft, setDraft] = React.useState<Record<string, string>>({});
  const act = useAction(async (key: string, id: string, text: string) => api.post(`/performance/feedback/${id}/respond`, { response: text, resolve: true }, key));
  if (!items.length) return <p className="text-sm text-muted">Chưa có phản hồi sai lệch.</p>;
  return (
    <ul className="space-y-3">
      {items.map((f) => (
        <li key={f.id} className="rounded-lg border border-border p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold text-navy"><MessageSquareWarning className="mr-1.5 inline h-4 w-4 text-warning" aria-hidden />{f.object_title ?? "Số liệu hiệu suất"}</p>
            <StatusBadge tone={f.status === "open" ? "warning" : "success"}>{f.status_label}</StatusBadge>
          </div>
          <p className="mt-1 whitespace-pre-wrap text-text">{f.body}</p>
          <p className="mt-1 text-xs text-muted">{dateTime(f.created_at)}</p>
          {f.response ? <p className="mt-2 rounded-md bg-success-soft px-3 py-2 text-text"><b>{f.responded_by?.display_name ?? "Quản lý"}:</b> {f.response}</p> : null}
          {canRespond && f.status === "open" ? (
            <div className="mt-2 flex flex-col gap-2 sm:flex-row">
              <Input aria-label="Trả lời phản hồi" placeholder="Trả lời và đánh dấu đã xử lý" value={draft[f.id] ?? ""} onChange={(e) => setDraft((x) => ({ ...x, [f.id]: e.target.value }))} />
              <Button size="sm" variant="primary" loading={act.pending} disabledReason={(draft[f.id] ?? "").trim().length < 2 ? "Nhập nội dung trả lời" : null} onClick={async () => { const r = await act.run(f.id, (draft[f.id] ?? "").trim()); if (r) { toast.push({ tone: "success", title: "Đã trả lời phản hồi" }); onChanged(); } }}>Trả lời</Button>
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- Xác minh của quản lý

export function VerifyButtons({ update, onDone }: { update: KpiUpdateDto; onDone: () => void }) {
  const toast = useToast();
  const [disputing, setDisputing] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const act = useAction(async (key: string, action: "verify" | "dispute", why?: string) => api.post(`/performance/kpi-updates/${update.id}/${action}`, why ? { reason: why } : {}, key));
  if (update.status !== "submitted") return null;
  return (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="primary" icon={<ShieldCheck className="h-4 w-4" />} loading={act.pending} onClick={async () => { const r = await act.run("verify"); if (r) { toast.push({ tone: "success", title: "Đã xác minh kết quả" }); onDone(); } else if ((act.error as ApiError | null)?.code === "ALREADY_DECIDED") onDone(); }}>Xác minh</Button>
      <Button size="sm" onClick={() => { setReason(""); setDisputing(true); }}>Phản hồi sai lệch</Button>
      <Modal open={disputing} onClose={() => setDisputing(false)} title="Phản hồi sai lệch kết quả" size="sm" footer={<><Button onClick={() => setDisputing(false)}>Huỷ</Button><Button variant="danger" loading={act.pending} disabledReason={reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : null} onClick={async () => { const r = await act.run("dispute", reason.trim()); if (r) { setDisputing(false); toast.push({ tone: "success", title: "Đã gửi phản hồi cho nhân viên" }); onDone(); } }}>Gửi</Button></>}>
        <Field label="Lý do" htmlFor={`g6-dispute-${update.id}`} required><Textarea id={`g6-dispute-${update.id}`} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </Modal>
    </div>
  );
}

export { Calculator };
