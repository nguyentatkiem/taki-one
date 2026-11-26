"use client";
/**
 * S08 Kho từ khoá và nhu cầu: kiểu dữ liệu + hộp thoại nhập CSV, nghiên cứu mở rộng, thao tác hàng loạt,
 * ngăn chi tiết từ khoá (sửa có expected_version). Volume là ước tính theo nhà cung cấp; thiếu là N/A.
 */
import * as React from "react";
import { Upload } from "lucide-react";
import { Button, Checkbox, DataTable, Drawer, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Textarea, useToast, type Column } from "@taki/design-system";
import { api, useAction, type ApiError } from "@/lib/api";
import { dateTime, money, number } from "@/lib/format";
import { ApiErrorNotice, INTENT_LABEL, IntentBadge, KW_STATUS_LABEL, KW_STATUS_TONE, ConfidenceBadge, shortUrl } from "./g2-shared";

export interface Keyword {
  id: string; site_id: string; locale: string; text: string; normalized_text: string; is_brand: boolean; intent: string | null; job_to_be_done: string | null;
  volume: { point: number | null; low: number | null; high: number | null; available: boolean; label: string; source: string | null; period: string | null; geo: string | null; estimate: boolean };
  difficulty: { value: number | null; source: string | null }; business_fit: number | null; current_position: number | null; mapped_url: string | null;
  cluster: { id: string; name: string | null } | null; status: string; labels: string[]; provenance: { source: string; at?: string; [k: string]: unknown }[]; last_observed_at: string | null;
  priority: { score: number | null; confidence: string; missing: string[]; model_version: string; note: string }; version: number; created_at: string | null; updated_at: string | null;
}
export interface Budget { category: string; configured: boolean; visible: boolean; period_month: string; cap_minor: string | null; settled_minor: string | null; reserved_minor: string | null; available_minor: string | null; currency: string; used_ratio: number | null }
export interface KeywordList {
  items: Keyword[];
  summary: { total_in_site: number; filtered: number; with_volume: number; without_volume: number; clusters: number; unclustered: number; labels: number; brand: number; by_intent: Record<string, { count: number; volume: number; na: number }>; volume_note: string };
  facets: { locales: string[]; clusters: { id: string; name: string; locale: string }[]; labels: string[]; statuses: string[]; intents: string[] };
  research: { unit_cost_minor: string | null; budget: Budget; runs: { id: string; state: string; params: { seeds?: string[]; locale?: string }; result: { suggestions?: number; created?: number; existing?: number } | null; error: string | null; created_at: string | null; estimated_minor: string | null; actual_minor: string | null }[] };
  site: { id: string; domain: string; default_locale: string };
}

export function keywordColumns(onOpen: (k: Keyword) => void): Column<Keyword>[] {
  return [
    { key: "text", header: "Từ khoá", sortable: true, sticky: true, cell: (k) => (
      <button type="button" className="text-left font-semibold text-navy hover:text-primary" onClick={(e) => { e.stopPropagation(); onOpen(k); }}>
        {k.text}
        <span className="mt-0.5 flex flex-wrap gap-1">
          {k.is_brand ? <StatusBadge tone="neutral" icon={false}>Brand</StatusBadge> : null}
          {k.labels.map((l) => <StatusBadge key={l} tone="info" icon={false}>{l}</StatusBadge>)}
        </span>
      </button>
    ) },
    { key: "locale", header: "Locale", cell: (k) => <span className="font-mono text-xs">{k.locale}</span> },
    { key: "intent", header: "Intent", cell: (k) => <IntentBadge intent={k.intent} /> },
    { key: "volume_point", header: "Volume ước tính", sortable: true, align: "right", cell: (k) => (
      <span title={k.volume.available ? `Khoảng ${k.volume.label}` : "Provider không trả volume: không phải 0 nhu cầu"} className={k.volume.available ? "" : "text-muted"}>
        {k.volume.available ? number(k.volume.point ?? k.volume.low) : "N/A"}
        {k.volume.available && k.volume.low !== null && k.volume.high !== null ? <span className="block text-[11px] text-muted">{number(k.volume.low)} đến {number(k.volume.high)}</span> : null}
      </span>
    ) },
    { key: "source", header: "Nguồn", hideable: true, cell: (k) => <span className="text-xs text-muted">{k.volume.source ?? "N/A"}{k.volume.geo ? ` · ${k.volume.geo}` : ""}{k.volume.period ? ` · ${k.volume.period}` : ""}</span> },
    { key: "mapped_url", header: "URL đích", hideable: true, cell: (k) => (k.mapped_url ? <a href={k.mapped_url} target="_blank" rel="noopener noreferrer" className="text-xs text-primary hover:underline" onClick={(e) => e.stopPropagation()}>{shortUrl(k.mapped_url)}</a> : <span className="text-xs text-muted">Chưa gán</span>) },
    { key: "cluster", header: "Cụm", hideable: true, cell: (k) => <span className="text-xs">{k.cluster?.name ?? <span className="text-muted">Chưa vào cụm</span>}</span> },
    { key: "priority_score", header: "Priority", sortable: true, align: "right", hideable: true, cell: (k) => (
      <span title={k.priority.note}>{k.priority.score === null ? "N/A" : k.priority.score.toLocaleString("vi-VN", { maximumFractionDigits: 2 })}<span className="block text-[11px] text-muted">{k.priority.confidence === "high" ? "đủ dữ liệu" : "thiếu dữ liệu"}</span></span>
    ) },
    { key: "business_fit", header: "Phù hợp KD", sortable: true, align: "right", hideable: true, defaultHidden: true, cell: (k) => (k.business_fit === null ? "N/A" : k.business_fit.toLocaleString("vi-VN")) },
    { key: "current_position", header: "Vị trí GSC", sortable: true, align: "right", hideable: true, defaultHidden: true, cell: (k) => (k.current_position === null ? "N/A" : k.current_position.toLocaleString("vi-VN")) },
    { key: "status", header: "Trạng thái", cell: (k) => <StatusBadge tone={KW_STATUS_TONE[k.status] ?? "neutral"}>{KW_STATUS_LABEL[k.status] ?? k.status}</StatusBadge> }
  ];
}

// ---------------- Nhập CSV ----------------
interface ImportResult {
  schema: { delimiter: string; columns: string[]; mapped: Record<string, string>; unknown_columns: string[] };
  total_rows: number; valid_rows: number; to_create: number;
  conflicts_existing: { row: number; text: string; locale: string; keyword_id: string; existing_text: string }[];
  duplicates_in_file: { row: number; duplicate_of_row: number; text: string; locale: string }[];
  cross_locale: { row: number; text: string; locale: string; other_locale: string }[];
  errors: { row: number; field: string; message: string }[];
  warnings: { row: number; field: string; message: string }[];
  rows_preview: { row: number; text: string; locale: string; intent: string | null; volume: number | null; volume_label: string; status: string }[];
  created?: number; merged?: number; kept_existing?: number; skipped_errors?: number;
}

export function ImportDialog({ open, onClose, siteId, defaultLocale, onDone }: { open: boolean; onClose: () => void; siteId: string; defaultLocale: string; onDone: () => void }) {
  const toast = useToast();
  const [csv, setCsv] = React.useState("");
  const [locale, setLocale] = React.useState(defaultLocale);
  const [onConflict, setOnConflict] = React.useState<"keep" | "merge">("keep");
  const [preview, setPreview] = React.useState<ImportResult | null>(null);
  React.useEffect(() => { if (open) { setPreview(null); setCsv(""); } }, [open]);
  React.useEffect(() => setPreview(null), [csv, locale, onConflict]);
  const act = useAction(async (key, mode: "preview" | "commit") => (await api.post<ImportResult>("/keyword-imports", { site_id: siteId, csv, default_locale: locale, mode, on_conflict: onConflict }, key)).data, { silent: true });
  const readFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 500_000) { toast.push({ tone: "danger", title: "Tệp quá 500 KB" }); return; }
    setCsv(await f.text());
  };
  return (
    <Modal open={open} onClose={onClose} title="Nhập từ khoá từ CSV" size="lg" footer={
      <>
        <Button onClick={onClose}>Đóng</Button>
        <Button onClick={() => act.run("preview").then((r) => r && setPreview(r))} loading={act.pending} disabledReason={csv.trim() ? null : "Dán hoặc chọn tệp CSV trước"}>Xem trước</Button>
        <Button variant="primary" loading={act.pending} disabledReason={!preview ? "Xem trước để kiểm tra schema, dòng lỗi và dòng trùng" : preview.to_create + (onConflict === "merge" ? preview.conflicts_existing.length : 0) === 0 ? "Không có dòng nào để nhập" : null}
          onClick={() => act.run("commit").then((r) => { if (r) { toast.push({ tone: "success", title: `Đã nhập ${r.created ?? 0} từ khoá mới`, detail: `${r.merged ?? 0} gộp · ${r.kept_existing ?? 0} giữ bản cũ · ${r.skipped_errors ?? 0} dòng lỗi bỏ qua` }); onDone(); onClose(); } })}>
          Nhập {preview ? `${preview.to_create} dòng mới` : ""}
        </Button>
      </>
    }>
      <div className="space-y-4">
        <p className="text-sm text-muted">Cột bắt buộc <code>keyword</code>; tuỳ chọn <code>locale</code>, <code>intent</code>, <code>volume</code>, <code>is_brand</code>, <code>mapped_url</code>, <code>business_fit</code>, <code>labels</code> (ngăn bằng |). Volume để trống là N/A, không phải 0. Trùng theo chữ đã chuẩn hoá + locale.</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Locale mặc định" htmlFor="imp-locale" hint="Dùng khi dòng không có cột locale">
            <Input id="imp-locale" value={locale} onChange={(e) => setLocale(e.target.value)} />
          </Field>
          <Field label="Khi trùng từ khoá đã có" htmlFor="imp-conflict">
            <Select id="imp-conflict" value={onConflict} onChange={(e) => setOnConflict(e.target.value as "keep" | "merge")}>
              <option value="keep">Giữ bản đang có</option>
              <option value="merge">Gộp: chỉ điền trường đang trống</option>
            </Select>
          </Field>
          <Field label="Tệp CSV" htmlFor="imp-file" hint="Tối đa 500 KB, 5.000 dòng">
            <label className="flex h-10 cursor-pointer items-center gap-2 rounded-md border border-dashed border-border-strong px-3 text-sm text-navy hover:bg-subtle">
              <Upload className="h-4 w-4" aria-hidden /> Chọn tệp
              <input id="imp-file" type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => readFile(e.target.files?.[0])} />
            </label>
          </Field>
        </div>
        <Field label="Nội dung CSV" htmlFor="imp-csv" required>
          <Textarea id="imp-csv" rows={6} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={"keyword,locale,intent,volume\nkhoá học ai cho người mới,vi-VN,commercial,1200"} className="font-mono text-xs" />
        </Field>
        <ApiErrorNotice error={act.error} />
        {preview ? <ImportPreview p={preview} onConflict={onConflict} /> : null}
      </div>
    </Modal>
  );
}

function ImportPreview({ p, onConflict }: { p: ImportResult; onConflict: string }) {
  return (
    <div className="space-y-3 rounded-lg border border-border p-3">
      <div className="flex flex-wrap gap-2 text-xs">
        <StatusBadge tone="info">{p.total_rows} dòng</StatusBadge>
        <StatusBadge tone="success">{p.to_create} mới</StatusBadge>
        <StatusBadge tone="warning">{p.conflicts_existing.length} trùng từ khoá đã có ({onConflict === "keep" ? "giữ bản cũ" : "gộp"})</StatusBadge>
        <StatusBadge tone="neutral">{p.duplicates_in_file.length} trùng trong tệp</StatusBadge>
        <StatusBadge tone="danger">{p.errors.length} dòng lỗi</StatusBadge>
      </div>
      <p className="text-xs text-muted">Cột nhận diện: {Object.entries(p.schema.mapped).map(([f, c]) => `${f} ← "${c}"`).join(", ") || "không có"}{p.schema.unknown_columns.length ? ` · Bỏ qua cột: ${p.schema.unknown_columns.join(", ")}` : ""}</p>
      {p.errors.length ? (
        <div>
          <p className="text-sm font-semibold text-danger">Dòng lỗi (không nhập)</p>
          <ul className="mt-1 max-h-28 overflow-y-auto text-xs">{p.errors.map((e, i) => <li key={i}>Dòng {e.row} · {e.field}: {e.message}</li>)}</ul>
        </div>
      ) : null}
      {p.warnings.length ? <Notice tone="warning" title="Cảnh báo">{p.warnings.map((w, i) => <p key={i} className="text-xs">Dòng {w.row}: {w.message}</p>)}</Notice> : null}
      {p.duplicates_in_file.length ? <p className="text-xs text-muted">Trùng trong tệp: {p.duplicates_in_file.map((d) => `dòng ${d.row} = dòng ${d.duplicate_of_row}`).join("; ")}</p> : null}
      {p.cross_locale.length ? <p className="text-xs text-muted">Cùng chữ khác locale (tạo từ khoá riêng): {p.cross_locale.map((c) => `dòng ${c.row} ${c.locale} ≠ ${c.other_locale}`).join("; ")}</p> : null}
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <caption className="sr-only">Xem trước các dòng hợp lệ</caption>
          <thead className="bg-table-head text-left text-navy"><tr><th className="px-2 py-1.5">Dòng</th><th className="px-2 py-1.5">Từ khoá</th><th className="px-2 py-1.5">Locale</th><th className="px-2 py-1.5">Intent</th><th className="px-2 py-1.5 text-right">Volume</th><th className="px-2 py-1.5">Kết quả</th></tr></thead>
          <tbody>{p.rows_preview.map((r) => (
            <tr key={r.row} className="border-t border-border"><td className="px-2 py-1.5">{r.row}</td><td className="px-2 py-1.5">{r.text}</td><td className="px-2 py-1.5">{r.locale}</td><td className="px-2 py-1.5">{r.intent ? INTENT_LABEL[r.intent] : "N/A"}</td><td className="px-2 py-1.5 text-right">{r.volume === null ? "N/A" : number(r.volume)}</td>
              <td className="px-2 py-1.5">{r.status === "new" ? "Tạo mới" : r.status === "merge" ? "Gộp vào bản có sẵn" : "Giữ bản có sẵn"}</td></tr>
          ))}</tbody>
        </table>
      </div>
    </div>
  );
}

// ---------------- Nghiên cứu mở rộng ----------------
export function ResearchDialog({ open, onClose, siteId, defaultLocale, research, onDone }: { open: boolean; onClose: () => void; siteId: string; defaultLocale: string; research: KeywordList["research"]; onDone: () => void }) {
  const toast = useToast();
  const [seeds, setSeeds] = React.useState("");
  const [locale, setLocale] = React.useState(defaultLocale);
  const [max, setMax] = React.useState(10);
  React.useEffect(() => { if (open) setSeeds(""); }, [open]);
  const list = seeds.split(/\n|,/).map((s) => s.trim()).filter((s) => s.length >= 2).slice(0, 10);
  const unit = research.unit_cost_minor ? Number(research.unit_cost_minor) : null;
  const estimate = unit === null ? null : list.length * max * unit;
  const b = research.budget;
  const over = estimate !== null && b.available_minor !== null && estimate > Number(b.available_minor);
  const act = useAction(async (key) => (await api.post<{ run_id: string; job_id: string; state: string; error: string | null; result: { suggestions: number; created: number; existing: number } }>("/keyword-research", { site_id: siteId, locale, seeds: list, max_results: max }, key)).data, { silent: true });
  return (
    <Modal open={open} onClose={onClose} title="Tìm từ khoá mở rộng" footer={
      <>
        <Button onClick={onClose}>Đóng</Button>
        <Button variant="primary" loading={act.pending} disabledReason={!list.length ? "Nhập ít nhất một từ khoá gốc" : !b.configured ? "Chưa cấu hình hạn mức ngân sách keyword" : over ? "Ước tính vượt phần còn lại của hạn mức; giảm số seed hoặc số gợi ý" : null}
          onClick={() => act.run().then((r) => { if (r) { toast.push({ tone: r.state === "done" ? "success" : "warning", title: r.state === "done" ? `Provider trả ${r.result.suggestions} gợi ý` : "Provider lỗi, không ghi kết quả", detail: r.state === "done" ? `${r.result.created} từ khoá mới chờ rà soát · ${r.result.existing} đã có (chỉ thêm provenance)` : r.error ?? undefined }); onDone(); onClose(); } })}>
          Chạy nghiên cứu
        </Button>
      </>
    }>
      <div className="space-y-4">
        <Notice tone="info">Provider minh hoạ (mock). Kết quả lưu provider và thời điểm; không ghi đè dữ liệu GSC hoặc dữ liệu đã có. Từ khoá mới ở trạng thái cần rà soát.</Notice>
        <Field label="Từ khoá gốc (mỗi dòng một từ, tối đa 10)" htmlFor="rs-seeds" required>
          <Textarea id="rs-seeds" rows={4} value={seeds} onChange={(e) => setSeeds(e.target.value)} placeholder={"chatbot bán hàng\nzalo oa"} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Locale" htmlFor="rs-locale"><Input id="rs-locale" value={locale} onChange={(e) => setLocale(e.target.value)} /></Field>
          <Field label="Số gợi ý mỗi seed" htmlFor="rs-max" hint="1 đến 12"><Input id="rs-max" type="number" min={1} max={12} value={max} onChange={(e) => setMax(Math.max(1, Math.min(12, Number(e.target.value) || 1)))} /></Field>
        </div>
        {b.visible && b.configured ? (
          <KeyValue items={[
            { label: `Hạn mức keyword tháng ${b.period_month}`, value: money(b.cap_minor) },
            { label: "Đã dùng + đang giữ chỗ", value: `${money(String(Number(b.settled_minor) + Number(b.reserved_minor)))} (${Math.round((b.used_ratio ?? 0) * 100)}%)` },
            { label: "Còn lại", value: money(b.available_minor) },
            { label: "Ước tính lần chạy này", value: estimate === null ? "N/A" : money(String(estimate)) }
          ]} />
        ) : <p className="text-xs text-muted">{b.configured ? "Bạn không có quyền xem chi phí. Server vẫn kiểm tra hạn mức trước khi chạy." : "Chưa cấu hình hạn mức keyword: không chạy được."}</p>}
        {over ? <Notice tone="warning" title="Vượt hạn mức">Không tự nâng hạn mức. Giảm phạm vi hoặc chờ người có quyền điều chỉnh.</Notice> : null}
        <ApiErrorNotice error={act.error} />
      </div>
    </Modal>
  );
}

// ---------------- Hàng loạt: gắn nhãn / đưa vào cụm ----------------
export function BulkDialog({ mode, open, onClose, rows, clusters, labels, onDone }: { mode: "label" | "cluster"; open: boolean; onClose: () => void; rows: Keyword[]; clusters: { id: string; name: string; locale: string }[]; labels: string[]; onDone: () => void }) {
  const toast = useToast();
  const [label, setLabel] = React.useState("");
  const [clusterId, setClusterId] = React.useState("");
  const [reason, setReason] = React.useState("");
  React.useEffect(() => { if (open) { setLabel(""); setClusterId(""); setReason(""); } }, [open]);
  const locales = [...new Set(rows.map((r) => r.locale))];
  const options = clusters.filter((c) => locales.length === 1 && c.locale === locales[0]);
  const act = useAction(async (key) => (await api.post<{ updated: number }>("/keywords/bulk", { items: rows.map((r) => ({ id: r.id, expected_version: r.version })), ...(mode === "label" ? { add_labels: [label.trim()] } : { cluster_id: clusterId === "__none" ? null : clusterId, reason: reason.trim() || undefined }) }, key)).data, { silent: true });
  const why = !rows.length ? "Chọn từ khoá trong bảng trước" : mode === "label" ? (!label.trim() ? "Nhập nhãn" : null) : locales.length > 1 ? "Các từ khoá đã chọn khác locale: không đưa vào cùng một cụm" : !clusterId ? "Chọn cụm" : null;
  return (
    <Modal open={open} onClose={onClose} title={mode === "label" ? `Gắn nhãn cho ${rows.length} từ khoá` : `Đưa ${rows.length} từ khoá vào cụm`} size="sm" footer={
      <>
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={act.pending} disabledReason={why} onClick={() => act.run().then((r) => { if (r) { toast.push({ tone: "success", title: `Đã cập nhật ${r.updated} từ khoá` }); onDone(); onClose(); } })}>Áp dụng</Button>
      </>
    }>
      <div className="space-y-3">
        {mode === "label" ? (
          <Field label="Nhãn" htmlFor="bk-label" hint={labels.length ? `Nhãn đang có: ${labels.join(", ")}` : "Tối đa 40 ký tự"} required>
            <Input id="bk-label" list="bk-labels" value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} />
            <datalist id="bk-labels">{labels.map((l) => <option key={l} value={l} />)}</datalist>
          </Field>
        ) : (
          <>
            <Field label="Cụm đích" htmlFor="bk-cluster" hint="Chỉ hiện cụm cùng locale; mỗi lần đưa vào cụm tạo phiên bản mapping có thể hoàn tác" required>
              <Select id="bk-cluster" value={clusterId} onChange={(e) => setClusterId(e.target.value)}>
                <option value="">Chọn cụm</option>
                {options.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                <option value="__none">Bỏ khỏi cụm</option>
              </Select>
            </Field>
            <Field label="Lý do" htmlFor="bk-reason"><Input id="bk-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ví dụ: cùng intent so sánh khoá học" /></Field>
          </>
        )}
        <p className="text-xs text-muted">Phiên bản từng từ khoá được kiểm tra: nếu có người sửa trước, thao tác bị từ chối để tránh ghi đè.</p>
        <ApiErrorNotice error={act.error} />
      </div>
    </Modal>
  );
}

// ---------------- Ngăn chi tiết + sửa ----------------
export function KeywordDrawer({ keyword, onClose, canManage, clusters, onSaved }: { keyword: Keyword | null; onClose: () => void; canManage: boolean; clusters: { id: string; name: string; locale: string }[]; onSaved: (k: Keyword) => void }) {
  const toast = useToast();
  const [form, setForm] = React.useState({ intent: "", business_fit: "", mapped_url: "", status: "active", labels: "", cluster_id: "", is_brand: false });
  React.useEffect(() => {
    if (keyword) setForm({ intent: keyword.intent ?? "", business_fit: keyword.business_fit === null ? "" : String(keyword.business_fit), mapped_url: keyword.mapped_url ?? "", status: keyword.status, labels: keyword.labels.join(", "), cluster_id: keyword.cluster?.id ?? "", is_brand: keyword.is_brand });
  }, [keyword]);
  const fitNum = form.business_fit.trim() === "" ? null : Number(form.business_fit.replace(",", "."));
  const fitErr = fitNum !== null && (!Number.isFinite(fitNum) || fitNum < 0 || fitNum > 1) ? "Trong khoảng 0 đến 1" : null;
  const act = useAction(async (key) => {
    const k = keyword!;
    const body: Record<string, unknown> = { expected_version: k.version };
    if ((form.intent || null) !== k.intent) body.intent = form.intent || null;
    if (fitNum !== k.business_fit) body.business_fit = fitNum;
    if ((form.mapped_url.trim() || null) !== k.mapped_url) body.mapped_url = form.mapped_url.trim() || null;
    if (form.status !== k.status) body.status = form.status;
    if (form.is_brand !== k.is_brand) body.is_brand = form.is_brand;
    const labels = form.labels.split(",").map((x) => x.trim()).filter(Boolean);
    if (labels.join("|") !== k.labels.join("|")) body.labels = labels;
    if ((form.cluster_id || null) !== (k.cluster?.id ?? null)) body.cluster_id = form.cluster_id || null;
    return (await api.patch<Keyword>(`/keywords/${k.id}`, body, key)).data;
  }, { silent: true });
  if (!keyword) return null;
  const k = keyword;
  const opts = clusters.filter((c) => c.locale === k.locale);
  return (
    <Drawer open={Boolean(keyword)} onClose={onClose} title={k.text} footer={canManage ? (
      <>
        <Button onClick={onClose}>Đóng</Button>
        <Button variant="primary" loading={act.pending} disabledReason={fitErr} onClick={() => act.run().then((r) => { if (r) { toast.push({ tone: "success", title: "Đã lưu từ khoá", detail: `Phiên bản ${r.version}` }); onSaved(r); } })}>Lưu thay đổi</Button>
      </>
    ) : <Button onClick={onClose}>Đóng</Button>}>
      <div className="space-y-5">
        <KeyValue items={[
          { label: "Locale", value: k.locale },
          { label: "Volume ước tính", value: k.volume.available ? k.volume.label : "N/A (provider không trả volume, không phải 0 nhu cầu)" },
          { label: "Nguồn volume", value: `${k.volume.source ?? "N/A"}${k.volume.geo ? ` · ${k.volume.geo}` : ""}${k.volume.period ? ` · kỳ ${k.volume.period}` : ""}` },
          { label: "Độ khó (ước tính)", value: k.difficulty.value === null ? "N/A" : `${k.difficulty.value} · ${k.difficulty.source ?? ""}` },
          { label: "Vị trí trung bình GSC", value: k.current_position === null ? "N/A" : k.current_position.toLocaleString("vi-VN") },
          { label: "Priority nội bộ", value: <span>{k.priority.score === null ? "N/A" : k.priority.score.toLocaleString("vi-VN")} <ConfidenceBadge value={k.priority.confidence} /></span> },
          { label: "Phiên bản", value: k.version }
        ]} />
        <p className="text-xs text-muted">{k.priority.note}. Volume, difficulty là ước tính theo nhà cung cấp, không là số Google xác nhận.</p>
        {canManage ? (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Intent" htmlFor="kd-intent">
                <Select id="kd-intent" value={form.intent} onChange={(e) => setForm({ ...form, intent: e.target.value })}>
                  <option value="">Chưa phân loại</option>
                  {Object.entries(INTENT_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </Select>
              </Field>
              <Field label="Phù hợp kinh doanh (0 đến 1)" htmlFor="kd-fit" error={fitErr} hint="Để trống nếu chưa đánh giá (không thành 0)">
                <Input id="kd-fit" inputMode="decimal" value={form.business_fit} invalid={Boolean(fitErr)} onChange={(e) => setForm({ ...form, business_fit: e.target.value })} />
              </Field>
              <Field label="Trạng thái" htmlFor="kd-status">
                <Select id="kd-status" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                  {Object.entries(KW_STATUS_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </Select>
              </Field>
              <Field label="Cụm" htmlFor="kd-cluster" hint="Cùng locale">
                <Select id="kd-cluster" value={form.cluster_id} onChange={(e) => setForm({ ...form, cluster_id: e.target.value })}>
                  <option value="">Không thuộc cụm</option>
                  {opts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </Field>
            </div>
            <Field label="URL đích" htmlFor="kd-url" hint="Phải thuộc website đã xác minh"><Input id="kd-url" value={form.mapped_url} onChange={(e) => setForm({ ...form, mapped_url: e.target.value })} placeholder="https://" /></Field>
            <Field label="Nhãn (ngăn bằng dấu phẩy)" htmlFor="kd-labels"><Input id="kd-labels" value={form.labels} onChange={(e) => setForm({ ...form, labels: e.target.value })} /></Field>
            <Checkbox label="Từ khoá thương hiệu (brand)" checked={form.is_brand} onChange={(v) => setForm({ ...form, is_brand: v })} />
            <ApiErrorNotice error={act.error as ApiError | null} />
          </div>
        ) : <Notice tone="info">Bạn chỉ có quyền xem từ khoá.</Notice>}
        <div>
          <h3 className="mb-2 text-sm font-bold text-navy">Nguồn gốc dữ liệu (provenance)</h3>
          <DataTable dense caption="Lịch sử nguồn" rowKey={(r) => `${r.source}-${r.at}-${String(r.run_id ?? r.import_id ?? "")}`} rows={k.provenance} columns={[
            { key: "source", header: "Nguồn", cell: (r) => r.source },
            { key: "at", header: "Thời điểm", cell: (r) => (r.at ? dateTime(r.at) : "N/A") },
            { key: "detail", header: "Chi tiết", cell: (r) => <span className="text-xs text-muted">{[r.run_id ? `lần chạy ${r.run_id}` : null, r.import_id ? `lần nhập ${r.import_id}` : null, r.volume_point !== undefined ? `volume ${r.volume_point === null ? "N/A" : number(r.volume_point as number)}` : null].filter(Boolean).join(" · ") || "Không có"}</span> }
          ]} />
        </div>
      </div>
    </Drawer>
  );
}
