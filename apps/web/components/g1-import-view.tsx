"use client";
/**
 * G1 · M06 Nhập lead và xử lý trùng: chọn tệp CSV (đọc văn bản ở trình duyệt, máy chủ kiểm MIME, kích thước, nội dung nhị phân/script),
 * mặc định cho batch (loại lead, chiến dịch, đội, tự chia lead), ánh xạ cột khi máy chủ báo thiếu cột, xem trước theo import_batch_id,
 * danh sách batch gần đây. Ghi chỉ sau khi duyệt (xem g1-import-batch.tsx).
 */
import * as React from "react";
import { FileUp, History, ScanSearch, ShieldAlert } from "lucide-react";
import { Button, Card, Field, ForbiddenState, LoadingBlock, Notice, Select, Toggle, useToast } from "@taki/design-system";
import { PageHeader } from "@/components/page";
import { api, ApiError, newIdempotencyKey, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";
import { fileSize } from "@/lib/format";
import { ImportBatchView, ImportHistory, type ImportBatch } from "@/components/g1-import-batch";

interface Reference {
  teams: { id: string; code: string; name: string; kind: string }[];
  products: { id: string; sku: string; name: string }[];
  campaigns: { id: string; code: string; name: string; channel: string }[];
}

interface PreviewResult { id: string; status: string; counts: { total: number; valid: number; error: number; duplicate: number }; mapping: Record<string, string>; headers: string[]; warnings: string[] }

interface MappingNeed { headers: string[]; mapping: Record<string, string>; fields: { key: string; label: string }[]; message: string }

interface Defaults { kind: "" | "b2c" | "b2b"; campaign_id: string; team_id: string; product_interest: string; route: boolean }

export function ImportView() {
  const { session, can } = useSession();
  const toast = useToast();
  const [url, setUrl] = useUrlState({ batch: "", status: "" });
  const canImport = can("lead.import");
  const ref = useApi<Reference>(canImport ? "/reference" : null);
  const list = useApi<ImportBatch[]>(canImport ? "/imports" : null);
  useRealtime(["import.updated"], () => list.reload());
  const [file, setFile] = React.useState<File | null>(null);
  const [defaults, setDefaults] = React.useState<Defaults>({ kind: "", campaign_id: "", team_id: "", product_interest: "", route: true });
  const [need, setNeed] = React.useState<MappingNeed | null>(null);
  const [mapping, setMapping] = React.useState<Record<string, string>>({});
  const [rejected, setRejected] = React.useState<{ reason: string; batch_id: string | null } | null>(null);
  const [warnings, setWarnings] = React.useState<string[]>([]);
  const [pending, setPending] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);

  if (!session) return <LoadingBlock rows={6} />;
  const maxMb = Number(session.current?.tenant.settings.import_max_mb ?? 0) || null;
  const tooBig = Boolean(file && maxMb && file.size > maxMb * 1024 * 1024);
  const notCsv = Boolean(file && !/\.csv$/i.test(file.name));

  const runPreview = async (withMapping: boolean) => {
    if (!file || pending) return;
    setPending(true);
    setRejected(null);
    try {
      const content = await file.text();
      const d: Record<string, unknown> = { route: defaults.route };
      if (defaults.kind) d.kind = defaults.kind;
      if (defaults.campaign_id) d.campaign_id = defaults.campaign_id;
      if (defaults.team_id) d.team_id = defaults.team_id;
      if (defaults.product_interest) d.product_interest = defaults.product_interest;
      const body = { file_name: file.name, mime: file.type || "text/csv", size_bytes: file.size, content, defaults: d, ...(withMapping ? { mapping } : {}) };
      const r = await api.post<PreviewResult>("/imports/preview", body, newIdempotencyKey("imp"));
      setNeed(null);
      setWarnings(r.data.warnings ?? []);
      setUrl({ batch: r.data.id, status: null });
      list.reload();
      toast.push({ tone: "success", title: "Đã kiểm tra tệp, chưa ghi dữ liệu", detail: `${r.data.counts.total} dòng · ${r.data.counts.valid} hợp lệ · ${r.data.counts.duplicate} nghi trùng · ${r.data.counts.error} lỗi` });
    } catch (e) {
      const err = e as ApiError;
      const ctx = (err.details ?? {}) as Record<string, any>;
      if (err.code === "IMPORT_REJECTED") {
        setRejected({ reason: String(ctx.reason ?? err.message), batch_id: ctx.batch_id ?? null });
        list.reload();
      } else if (err.code === "VALIDATION_FAILED" && Array.isArray(ctx.headers)) {
        setNeed({ headers: ctx.headers, mapping: ctx.mapping ?? {}, fields: ctx.fields ?? [], message: err.message });
        setMapping(ctx.mapping ?? {});
      } else {
        toast.push({ tone: "danger", title: err.message || "Không kiểm tra được tệp", detail: [err.code && `Mã ${err.code}`, err.requestId && `Yêu cầu ${err.requestId}`].filter(Boolean).join(" · ") || undefined });
      }
    } finally {
      setPending(false);
    }
  };

  const previewReason = !canImport ? "Bạn không có quyền nhập lead" : !file ? "Chọn tệp CSV trước" : notCsv ? "Chỉ nhận tệp .csv" : tooBig ? `Tệp vượt giới hạn ${maxMb} MB` : null;

  return (
    <div className="mx-auto max-w-[1280px]">
      <PageHeader code="M06" title="Nhập lead và xử lý trùng" subtitle="Tệp CSV · Theo quyền và phạm vi được cấp" actions={<Button variant="primary" size="lg" icon={<ScanSearch className="h-4 w-4" />} loading={pending} disabledReason={previewReason} onClick={() => runPreview(Boolean(need))}>Kiểm tra dữ liệu</Button>} />
      {!canImport ? (
        <ForbiddenState message="Nhập lead cần quyền nhập dữ liệu (trưởng nhóm, giám đốc kinh doanh hoặc marketing). Dữ liệu không được hiển thị." />
      ) : (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0 space-y-5">
            <Card title="Tệp và cấu hình nhập" icon={<FileUp className="h-5 w-5" />} subtitle="Chỉ đọc nội dung văn bản; máy chủ kiểm tra kiểu tệp, kích thước và nội dung trước khi xem trước">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <Field label="Tệp CSV" htmlFor="g1-import-file" hint={maxMb ? `Tối đa ${maxMb} MB, mã hoá UTF-8, dòng đầu là tiêu đề cột` : "Dòng đầu là tiêu đề cột, mã hoá UTF-8"} error={notCsv ? "Chỉ nhận tệp .csv" : tooBig ? `Tệp vượt giới hạn ${maxMb} MB` : null}>
                  <input
                    ref={inputRef}
                    id="g1-import-file"
                    type="file"
                    accept=".csv,text/csv"
                    onChange={(e) => {
                      setFile(e.target.files?.[0] ?? null);
                      setNeed(null);
                      setRejected(null);
                      setWarnings([]);
                    }}
                    className="block w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm file:mr-3 file:rounded file:border-0 file:bg-primary-soft file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-primary"
                  />
                  {file ? <p className="mt-1 text-xs text-muted">{file.name} · {fileSize(file.size)}</p> : null}
                </Field>
                <Field label="Loại lead mặc định" htmlFor="g1-import-kind" hint="Dùng khi tệp không có cột Loại lead">
                  <Select id="g1-import-kind" value={defaults.kind} onChange={(e) => setDefaults((d) => ({ ...d, kind: e.target.value as Defaults["kind"] }))}>
                    <option value="">Tự nhận diện (có tổ chức là doanh nghiệp)</option>
                    <option value="b2c">Cá nhân (khoá học)</option>
                    <option value="b2b">Doanh nghiệp</option>
                  </Select>
                </Field>
                <Field label="Chiến dịch ghi nhận" htmlFor="g1-import-campaign" hint="Gắn điểm chạm cho mọi lead của batch">
                  <Select id="g1-import-campaign" value={defaults.campaign_id} onChange={(e) => setDefaults((d) => ({ ...d, campaign_id: e.target.value }))}>
                    <option value="">Không gắn chiến dịch</option>
                    {(ref.data?.campaigns ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </Select>
                </Field>
                <Field label="Sản phẩm mặc định" htmlFor="g1-import-product" hint="Dùng khi tệp không có cột Sản phẩm">
                  <Select id="g1-import-product" value={defaults.product_interest} onChange={(e) => setDefaults((d) => ({ ...d, product_interest: e.target.value }))}>
                    <option value="">Chưa xác định</option>
                    {(ref.data?.products ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </Select>
                </Field>
                <Field label="Đội nhận khi không tự chia" htmlFor="g1-import-team">
                  <Select id="g1-import-team" value={defaults.team_id} onChange={(e) => setDefaults((d) => ({ ...d, team_id: e.target.value }))}>
                    <option value="">Theo quy tắc chia</option>
                    {(ref.data?.teams ?? []).filter((t) => t.kind.startsWith("sales")).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </Select>
                </Field>
                <div className="flex items-start gap-3 pt-6">
                  <Toggle checked={defaults.route} onChange={(v) => setDefaults((d) => ({ ...d, route: v }))} label="Tự chia lead theo quy tắc sau khi ghi" />
                  <span className="text-sm">
                    <span className="block font-semibold text-navy">Tự chia lead sau khi ghi</span>
                    <span className="block text-xs text-muted">Tắt: lead vào hàng chờ của đội, trưởng nhóm phân công</span>
                  </span>
                </div>
              </div>
              {warnings.length ? <Notice tone="warning" className="mt-4" title="Lưu ý">{warnings.join(" ")}</Notice> : null}
              {rejected ? (
                <Notice tone="danger" className="mt-4" title="Tệp bị chặn, không xử lý nội dung">
                  {rejected.reason}
                  {rejected.batch_id ? <span className="mt-1 block text-xs text-muted">Đã ghi nhận batch bị chặn {rejected.batch_id} để kiểm tra. Các batch khác không bị ảnh hưởng.</span> : null}
                </Notice>
              ) : null}
            </Card>

            {need ? (
              <Card title="Ánh xạ cột" icon={<ShieldAlert className="h-5 w-5" />} subtitle={need.message}>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {need.headers.map((h, i) => (
                    <Field key={`${h}-${i}`} label={h || `Cột ${i + 1}`} htmlFor={`g1-map-${i}`}>
                      <Select id={`g1-map-${i}`} value={mapping[h] ?? "ignore"} onChange={(e) => setMapping((m) => ({ ...m, [h]: e.target.value }))}>
                        <option value="ignore">Bỏ qua cột này</option>
                        {need.fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                      </Select>
                    </Field>
                  ))}
                </div>
                <div className="mt-4 flex justify-end">
                  <Button variant="primary" loading={pending} disabledReason={previewReason} onClick={() => runPreview(true)}>Kiểm tra lại với ánh xạ này</Button>
                </div>
              </Card>
            ) : null}

            {url.batch ? (
              <ImportBatchView id={url.batch} status={url.status} onStatus={(s) => setUrl({ status: s || null })} onChanged={() => list.reload()} />
            ) : (
              <Card>
                <p className="text-sm text-muted">Chọn tệp CSV rồi bấm Kiểm tra dữ liệu để xem trước số dòng hợp lệ, dòng lỗi (có số dòng và lý do) và ứng viên trùng. Chưa có dữ liệu nào được ghi cho tới khi bạn xác nhận.</p>
              </Card>
            )}
          </div>
          <Card title="Lần nhập gần đây" icon={<History className="h-5 w-5" />} className="self-start" bodyClassName="p-3">
            {list.loading && !list.data ? <LoadingBlock rows={4} /> : list.error ? <p className="text-sm text-danger">{list.error.message}</p> : <ImportHistory batches={list.data ?? []} current={url.batch} onPick={(id) => setUrl({ batch: id, status: null })} />}
          </Card>
        </div>
      )}
    </div>
  );
}
