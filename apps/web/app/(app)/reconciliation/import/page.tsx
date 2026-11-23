"use client";
/**
 * Nhập sao kê (M21 → nhập): tải tệp CSV (cột Ngày, Số tiền, Nội dung, Mã GD) → kiểm tra định dạng, ánh xạ cột → xem trước lỗi
 * từng dòng (trùng mã nguồn đã có, trùng trong tệp, thiếu mã → dấu vân tay, va chạm không gộp mù) → ghi theo import_batch_id.
 * Cùng giao dịch đã có từ webhook/tệp khác chỉ liên kết thêm bằng chứng, không tạo khoản thu thứ hai (AC20).
 */
import * as React from "react";
import Link from "next/link";
import { CheckCircle2, FileUp, Upload } from "lucide-react";
import { Button, Card, Field, Input, Notice, Select, Textarea, useToast } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { DatasetBadge, Money, NoteBox, RiskConfirm, TimeText } from "@/components/common";
import { CardLine, Chip, ErrorBox, MoneyOfflineBanner, Rows, useMoneyGuard, Wide } from "@/components/g4-ui";
import { ApiError, api, newIdempotencyKey, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { money } from "@/lib/format";

interface PreviewRow { id: string; line_no: number; txn_date: string | null; amount: string | null; description: string | null; external_id: string | null; fingerprint: string | null; status: string; status_label: string; status_tone: string; error: string | null; receipt: { id: string; code: string } | null; evidence_linked: boolean; reference_match: { reference: string; payment_request_code: string } | null; exception: { id: string; code: string; status: string } | null; untrusted_flags: string[] }
interface Batch { id: string; code: string; file_name: string; legal_entity_id: string; merchant_account: string; status: string; status_label: string; status_tone: string; dataset: string; counts: Record<string, number>; amounts: Record<string, string>; uploaded_by: { display_name: string } | null; created_at: string; committed_at: string | null; can_commit: boolean; cannot_commit_reason: string | null; rows: PreviewRow[]; rules: string[]; warnings?: string[]; result?: { receipts_created: string[]; evidence_linked: string[]; skipped: number } }
interface ListData { items: { id: string; code: string; file_name: string; status: string; status_label: string; status_tone: string; counts: Record<string, number>; dataset: string; created_at: string }[]; accounts: { merchant_account: string; legal_entity_id: string }[]; columns: string[]; can_import: boolean }

const SAMPLE = "Ngày,Số tiền,Nội dung,Mã GD\n23/11/2026,4.000.000,DEMO KHACH CHUYEN KHOAN,BNK-20261123-0101\n";

function Preview({ b, onCommitted, offlineReason }: { b: Batch; onCommitted: (b: Batch) => void; offlineReason: string | null }) {
  const toast = useToast();
  const [confirm, setConfirm] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<ApiError | null>(null);
  const commit = async () => {
    setPending(true);
    setError(null);
    try {
      const r = await api.post<Batch>(`/statements/${b.id}/commit`, {}, newIdempotencyKey("stmt"));
      toast.push({ tone: "success", title: `Đã ghi ${b.code}`, detail: `Tạo ${r.data.result?.receipts_created.length ?? 0} khoản thu · liên kết ${r.data.result?.evidence_linked.length ?? 0} bằng chứng` });
      setConfirm(false);
      onCommitted(r.data);
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setPending(false);
    }
  };
  return (
    <Card title={`${b.code} · ${b.file_name}`} subtitle={`${b.merchant_account} · tải lên bởi ${b.uploaded_by?.display_name ?? "?"} lúc ${new Date(b.created_at).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" })}`} actions={<span className="flex items-center gap-2"><DatasetBadge dataset={b.dataset} /><Chip tone={b.status_tone}>{b.status_label}</Chip></span>}>
      {b.warnings?.length ? <Notice tone="warning" title="Lưu ý">{b.warnings.join(" ")}</Notice> : null}
      <div className="my-4 grid grid-cols-2 gap-3 md:grid-cols-5">
        {[
          ["Tổng dòng", `${b.counts.total}`],
          ["Hợp lệ", `${b.counts.valid} · ${money(b.amounts.valid)}`],
          ["Trùng (liên kết)", `${b.counts.duplicate}`],
          ["Va chạm", `${b.counts.collision} · ${money(b.amounts.collision)}`],
          ["Lỗi", `${b.counts.error}`]
        ].map(([l, v]) => (
          <div key={l} className="rounded-lg bg-subtle px-3 py-2"><p className="text-xs text-muted">{l}</p><p className="font-bold text-navy">{v}</p></div>
        ))}
      </div>
      <Rows
        caption={`Xem trước ${b.code}`}
        head={["Dòng", "Ngày", "Số tiền", "Nội dung / Mã GD", "Kết quả kiểm tra"]}
        align={["left", "left", "right", "left", "left"]}
        rows={b.rows.map((r) => ({
          key: r.id,
          cells: [
            `#${r.line_no}`,
            r.txn_date ? r.txn_date.split("-").reverse().join("/") : "Chưa đọc được",
            <Money key="m" value={r.amount} />,
            <span key="d" className="block min-w-0 break-words"><span className="block">{r.description ?? "Không có nội dung"}</span><span className="block text-xs text-muted">{r.external_id ? `Mã GD ${r.external_id}` : r.fingerprint ? `Thiếu mã · dấu vân tay ${r.fingerprint.slice(0, 14)}…` : "Thiếu mã"}</span>{r.untrusted_flags.length ? <span className="block text-xs text-warning">{r.untrusted_flags[0]}</span> : null}</span>,
            <span key="s" className="block"><Chip tone={r.status_tone}>{r.status_label}</Chip>{r.error ? <span className="mt-1 block text-xs text-muted">{r.error}</span> : null}{r.reference_match ? <span className="mt-1 block text-xs text-success">Khớp tham chiếu {r.reference_match.reference} ({r.reference_match.payment_request_code})</span> : null}{r.receipt ? <span className="mt-1 block text-xs"><Link className="text-primary hover:underline" href={`/payments/${r.receipt.id}`}>Khoản thu {r.receipt.code}</Link>{r.evidence_linked ? " · đã liên kết bằng chứng" : ""}</span> : null}{r.exception ? <span className="mt-1 block text-xs"><Link className="text-primary hover:underline" href="/reconciliation/exceptions">Ngoại lệ {r.exception.code}</Link></span> : null}</span>
          ],
          card: (
            <>
              <div className="flex items-center justify-between gap-2"><p className="font-bold text-navy">Dòng #{r.line_no}</p><Chip tone={r.status_tone}>{r.status_label}</Chip></div>
              <CardLine label="Ngày">{r.txn_date ? r.txn_date.split("-").reverse().join("/") : "Chưa đọc được"}</CardLine>
              <CardLine label="Số tiền" strong><Money value={r.amount} /></CardLine>
              <CardLine label="Mã GD">{r.external_id ?? "Thiếu mã"}</CardLine>
              <p className="mt-1 break-words text-sm">{r.description}</p>
              {r.error ? <p className="mt-1 text-sm text-muted">{r.error}</p> : null}
              {r.exception ? <p className="mt-1 text-sm">Ngoại lệ {r.exception.code}</p> : null}
            </>
          )
        }))}
      />
      <ul className="mt-4 list-disc space-y-1 pl-5 text-sm text-muted">{b.rules.map((x) => <li key={x}>{x}</li>)}</ul>
      {b.result ? <Notice tone="success" title="Kết quả ghi lô" className="mt-4">Tạo {b.result.receipts_created.length} khoản thu ({b.result.receipts_created.join(", ") || "không"}), liên kết {b.result.evidence_linked.length} bằng chứng, bỏ qua {b.result.skipped} dòng lỗi/va chạm/trùng trong tệp.</Notice> : null}
      <ErrorBox error={error} />
      <div className="mt-4 flex flex-wrap gap-2">
        <Wide><Button variant="primary" size="lg" className="w-full" icon={<CheckCircle2 className="h-5 w-5" />} disabledReason={offlineReason ?? (b.can_commit ? null : b.cannot_commit_reason)} onClick={() => setConfirm(true)}>Ghi theo lô {b.code}</Button></Wide>
      </div>
      <RiskConfirm
        open={confirm}
        onClose={() => setConfirm(false)}
        title={`Ghi lô sao kê ${b.code}`}
        loading={pending}
        confirmLabel="Ghi lô"
        items={[
          { label: "Tài khoản", value: b.merchant_account },
          { label: "Dòng hợp lệ", value: `${b.counts.valid} dòng · ${money(b.amounts.valid)} (tạo khoản thu đã xác nhận)` },
          { label: "Dòng trùng", value: `${b.counts.duplicate} dòng: chỉ liên kết bằng chứng` },
          { label: "Không ghi", value: `${b.counts.collision} va chạm + ${b.counts.error} lỗi` }
        ]}
        note={<NoteBox>Khớp đơn chỉ theo mã tham chiếu yêu cầu thu; khoản chưa rõ khách giữ chưa phân bổ và vào hàng ngoại lệ.</NoteBox>}
        onConfirm={commit}
      />
    </Card>
  );
}

export default function StatementImportPage() {
  const toast = useToast();
  const { session } = useSession();
  const [f, setF] = useUrlState({ id: "" });
  const list = useApi<ListData>("/statements");
  const preview = useApi<Batch>(f.id ? `/statements/${f.id}` : null);
  const guard = useMoneyGuard(() => { list.reload(); preview.reload(); });
  useRealtime(["reconciliation.updated", "resync"], () => { list.reload(); if (f.id) preview.reload(); });
  const les = session?.current?.legal_entities ?? [];
  const [le, setLe] = React.useState("le_taki");
  const [dataset, setDataset] = React.useState("DEMO-A");
  const [fileName, setFileName] = React.useState("");
  const [csv, setCsv] = React.useState("");
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<ApiError | null>(null);
  const [fresh, setFresh] = React.useState<Batch | null>(null);
  React.useEffect(() => {
    if (les.length && !les.some((l) => l.id === le)) setLe(les[0].id);
  }, [les, le]);
  const onFile = async (file: File | null) => {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setError(new ApiError(422, { detail: "Tệp quá 5 MB; tách thành nhiều tệp" }, null));
      return;
    }
    setFileName(file.name);
    setCsv(await file.text());
  };
  const upload = async () => {
    setPending(true);
    setError(null);
    try {
      const r = await api.post<Batch>("/statements/import", { file_name: fileName || "sao-ke.csv", legal_entity_id: le, dataset, csv }, newIdempotencyKey("stmt"));
      toast.push({ tone: "success", title: `Đã kiểm tra ${r.data.code}`, detail: `${r.data.counts.total} dòng · hợp lệ ${r.data.counts.valid} · va chạm ${r.data.counts.collision} · lỗi ${r.data.counts.error}` });
      setFresh(r.data);
      setF({ id: r.data.id });
      list.reload();
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setPending(false);
    }
  };
  const shown = fresh && fresh.id === f.id ? fresh : preview.data;
  return (
    <>
      <PageHeader code="M21" title="Nhập sao kê" subtitle="Tải lên · kiểm tra định dạng · ánh xạ · xem trước lỗi · ghi theo lô" breadcrumb={[{ href: "/reconciliation", label: "Đối soát" }, { href: "/reconciliation/import", label: "Nhập sao kê" }]} />
      <MoneyOfflineBanner online={guard.online} reconnected={guard.reconnected} onDismiss={guard.dismiss} />
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-5">
          <Card title="Tải tệp sao kê" subtitle="CSV có dòng tiêu đề: Ngày, Số tiền, Nội dung, Mã GD (Mã GD có thể trống)">
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Pháp nhân" htmlFor="st-le">
                  <Select id="st-le" value={le} onChange={(e) => setLe(e.target.value)}>{les.map((l) => <option key={l.id} value={l.id}>{l.short_name}</option>)}</Select>
                </Field>
                <Field label="Phạm vi dữ liệu" htmlFor="st-ds" hint="Không trộn dữ liệu mô phỏng với dữ liệu thật">
                  <Select id="st-ds" value={dataset} onChange={(e) => setDataset(e.target.value)}>
                    <option value="DEMO-A">Bộ DEMO-A</option>
                    <option value="SCENARIO">Tình huống riêng</option>
                    <option value="LIVE">Dữ liệu thật</option>
                  </Select>
                </Field>
              </div>
              <Field label="Tệp CSV" htmlFor="st-file">
                <Input id="st-file" type="file" accept=".csv,text/csv,text/plain" onChange={(e) => onFile(e.target.files?.[0] ?? null)} />
              </Field>
              <Field label="Hoặc dán nội dung CSV" htmlFor="st-csv" hint="Nội dung ngân hàng là dữ liệu không tin cậy: chỉ hiển thị như văn bản thuần">
                <Textarea id="st-csv" rows={6} value={csv} placeholder={SAMPLE} onChange={(e) => setCsv(e.target.value)} className="font-mono text-sm" />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Wide><Button variant="primary" size="lg" className="w-full" icon={<Upload className="h-5 w-5" />} loading={pending} disabledReason={!list.data?.can_import ? "Cần quyền nhập sao kê (Tài chính)" : guard.offlineReason ?? (csv.trim() ? null : "Chọn tệp hoặc dán nội dung CSV")} onClick={upload}>Tải lên và kiểm tra</Button></Wide>
                <Button variant="ghost" onClick={() => { setCsv(SAMPLE); setFileName("mau-sao-ke.csv"); }}>Dùng mẫu</Button>
              </div>
              <ErrorBox error={error} />
            </div>
          </Card>
          {f.id ? (
            shown ? <Preview b={shown} offlineReason={guard.offlineReason} onCommitted={(b) => { setFresh(b); list.reload(); }} /> : <ApiState state={preview}>{(b) => <Preview b={b} offlineReason={guard.offlineReason} onCommitted={(x) => { setFresh(x); list.reload(); }} />}</ApiState>
          ) : null}
        </div>
        <Card title="Lô sao kê" subtitle="Bấm để xem trước">
          <ApiState state={list}>
            {(d) => (
              <ul className="divide-y divide-border">
                {d.items.map((i) => (
                  <li key={i.id}>
                    <button type="button" onClick={() => { setFresh(null); setF({ id: i.id }); }} className="flex min-h-[56px] w-full items-center justify-between gap-2 py-2 text-left hover:text-primary">
                      <span className="min-w-0"><span className="flex items-center gap-1 font-semibold text-navy"><FileUp className="h-4 w-4" aria-hidden />{i.code}</span><span className="block truncate text-xs text-muted">{i.file_name} · {i.counts.total} dòng · <TimeText iso={i.created_at} /></span></span>
                      <Chip tone={i.status_tone}>{i.status_label}</Chip>
                    </button>
                  </li>
                ))}
                {!d.items.length ? <li className="py-4 text-sm text-muted">Chưa có lô sao kê.</li> : null}
              </ul>
            )}
          </ApiState>
        </Card>
      </div>
    </>
  );
}
