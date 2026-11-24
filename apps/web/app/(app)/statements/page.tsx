"use client";
/** M22 · Danh sách bảng kê hoa hồng: lọc kỳ / trạng thái / đối tác, lập bảng kê nháp (snapshot + hash, mỗi bút toán chỉ vào một bảng kê gốc). */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FilePlus2 } from "lucide-react";
import { Button, DataTable, EmptyState, Field, Input, Modal, Select, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { HashText, MissingList, Money, NoteBox } from "@/components/common";
import { BlockTag, G4Card, periodLabel, STATEMENT_TAG, STATEMENT_TONE, type StatementTotals } from "@/components/g4-ui";
import { api, qs, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";

interface Item { id: string; code: string; partner: { id: string; code: string; name: string }; period_code: string; revision: number; state: string; content_hash: string; issued_at: string | null; supersedes_code: string | null; superseded_by_code: string | null; supplement_of: string[]; entry_count: number; totals: StatementTotals; closing: Record<string, string> | null; pending_count: number }
interface Data { items: Item[]; counts: Record<string, number>; can_prepare: boolean }
interface Options { options: { partners: { id: string; code: string; name: string }[]; periods: { code: string; state: string }[] } }
interface Periods { items: { code: string; state: string; cut_off: string }[] }

function CreateDialog({ open, onClose, partners, periods, onDone }: { open: boolean; onClose: () => void; partners: Options["options"]["partners"]; periods: Periods["items"]; onDone: (code: string) => void }) {
  const toast = useToast();
  const [partner, setPartner] = React.useState("");
  const [period, setPeriod] = React.useState("");
  const [cut, setCut] = React.useState("");
  React.useEffect(() => {
    if (open) {
      setPartner("");
      const p = periods.find((x) => x.state === "open") ?? periods[0];
      setPeriod(p?.code ?? "");
      setCut("");
    }
  }, [open, periods]);
  const sel = periods.find((p) => p.code === period);
  const act = useAction(async (key: string) => {
    const cutOff = cut ? new Date(`${cut}:00+07:00`).toISOString() : sel!.cut_off;
    const r = await api.post<{ code: string; entry_count: number; supplement_of: string[] }>("/statements", { partner_id: partner, period_id: period, cut_off: cutOff }, key);
    toast.push({ tone: "success", title: `Đã lập nháp ${r.data.code} (${r.data.entry_count} bút toán)`, detail: r.data.supplement_of.length ? `Bảng bổ sung cho ${r.data.supplement_of.join(", ")}` : undefined });
    onDone(r.data.code);
    onClose();
  }, { silent: true });
  const err = act.error as ApiError | null;
  return (
    <Modal open={open} onClose={onClose} title="Lập bảng kê nháp" size="sm" footer={<div className="flex justify-end gap-2"><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={!partner ? "Chọn đối tác" : !sel ? "Chọn kỳ" : null} onClick={() => act.run()}>Lập nháp</Button></div>}>
      <div className="space-y-4">
        <Field label="Đối tác" htmlFor="g4-st-partner" required error={err?.fieldErrors?.partner_id ?? null}>
          <Select id="g4-st-partner" value={partner} onChange={(e) => setPartner(e.target.value)}>
            <option value="">Chọn đối tác</option>
            {partners.map((p) => <option key={p.id} value={p.code}>{p.code} · {p.name}</option>)}
          </Select>
        </Field>
        <Field label="Kỳ đối soát" htmlFor="g4-st-period" required>
          <Select id="g4-st-period" value={period} onChange={(e) => setPeriod(e.target.value)}>
            {periods.map((p) => <option key={p.code} value={p.code}>Tháng {periodLabel(p.code)}{p.state === "finalized" ? " (đã chốt)" : ""}</option>)}
          </Select>
        </Field>
        <Field label="Cut-off bảng kê (giờ Việt Nam)" htmlFor="g4-st-cut" hint="Để trống: dùng cut-off của kỳ" error={err?.fieldErrors?.cut_off ?? null}>
          <Input id="g4-st-cut" type="datetime-local" value={cut} onChange={(e) => setCut(e.target.value)} />
        </Field>
        {err && !err.fieldErrors?.cut_off ? <MissingList title="Chưa lập được bảng kê" items={[{ label: err.message, detail: err.code }]} /> : null}
        <NoteBox>Bảng kê là snapshot bút toán trước cut-off, có hash. Bút toán đã thuộc bảng kê gốc khác không được tính lại; bảng mới cho cùng kỳ là bảng bổ sung.</NoteBox>
      </div>
    </Modal>
  );
}

export default function StatementsPage() {
  const router = useRouter();
  const { can } = useSession();
  const [f, setF] = useUrlState({ period: "", state: "", partner_id: "" });
  const state = useApi<Data>(`/statements${qs(f)}`);
  const opts = useApi<Options>(can("ledger.read") ? "/commission-ledger?limit=1" : null);
  const periods = useApi<Periods>("/periods");
  const [open, setOpen] = React.useState(false);
  useRealtime(["statement.updated"], () => state.reload());
  const columns: Column<Item>[] = [
    { key: "code", header: "Bảng kê", cell: (s) => <Link href={`/statements/${s.code}`} className="font-bold text-navy hover:text-primary">{s.code}</Link> },
    { key: "partner", header: "Đối tác", cell: (s) => `${s.partner.code} · ${s.partner.name}` },
    { key: "period", header: "Kỳ", cell: (s) => periodLabel(s.period_code) },
    { key: "net", header: "Earn ròng", align: "right", cell: (s) => <Money minor={s.totals.net} /> },
    { key: "available", header: "Khả dụng cuối kỳ", align: "right", cell: (s) => (s.closing ? <Money minor={s.closing.available} /> : <span className="text-muted">Bảng bổ sung</span>) },
    { key: "state", header: "Trạng thái", cell: (s) => <BlockTag tone={STATEMENT_TONE[s.state] ?? "neutral"}>{STATEMENT_TAG[s.state] ?? s.state}</BlockTag> },
    { key: "rev", header: "Phiên bản", cell: (s) => <span>v{s.revision} <HashText hash={s.content_hash} /></span> }
  ];
  return (
    <div>
      <PageHeader
        code="M22"
        title="Bảng kê hoa hồng"
        subtitle="Đầu kỳ · Theo phạm vi được cấp"
        actions={<Button variant="primary" size="lg" icon={<FilePlus2 className="h-4 w-4" />} onClick={() => setOpen(true)} disabledReason={can("statement.prepare") ? null : "Cần quyền lập bảng kê"} className="w-full md:w-60">Lập bảng kê</Button>}
      />
      <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3 lg:flex">
        <Select aria-label="Lọc kỳ" value={f.period} onChange={(e) => setF({ period: e.target.value || null })} className="h-11 font-semibold lg:w-auto">
          <option value="">Mọi kỳ</option>
          {(periods.data?.items ?? []).map((p) => <option key={p.code} value={p.code}>Tháng {periodLabel(p.code)}</option>)}
        </Select>
        <Select aria-label="Lọc trạng thái" value={f.state} onChange={(e) => setF({ state: e.target.value || null })} className="h-11 font-semibold lg:w-auto">
          <option value="">Theo trạng thái</option>
          {Object.entries(STATEMENT_TAG).map(([k, v]) => <option key={k} value={k}>{v}{state.data?.counts[k] ? ` (${state.data.counts[k]})` : ""}</option>)}
        </Select>
        <Select aria-label="Lọc đối tác" value={f.partner_id} onChange={(e) => setF({ partner_id: e.target.value || null })} className="h-11 lg:w-auto">
          <option value="">Mọi đối tác trong phạm vi</option>
          {(opts.data?.options.partners ?? []).map((p) => <option key={p.id} value={p.code}>{p.code} · {p.name}</option>)}
        </Select>
      </div>
      <ApiState state={state}>
        {(d) => (
          <G4Card title="Bảng kê" actions={<span className="text-sm text-muted">{d.items.length} bảng kê trong phạm vi</span>}>
            <DataTable
              columns={columns}
              rows={d.items}
              rowKey={(s) => s.id}
              onRowClick={(s) => router.push(`/statements/${s.code}`)}
              caption="Danh sách bảng kê hoa hồng"
              empty={<EmptyState title="Chưa có bảng kê trong phạm vi lọc" description="Lập bảng kê nháp cho đối tác có bút toán trong kỳ." />}
              mobileCard={(s) => (
                <div className="space-y-1">
                  <div className="flex items-start justify-between gap-2"><span className="font-bold text-navy">{s.code}</span><BlockTag tone={STATEMENT_TONE[s.state] ?? "neutral"}>{STATEMENT_TAG[s.state] ?? s.state}</BlockTag></div>
                  <p className="text-muted">{s.partner.code} · {s.partner.name} · kỳ {periodLabel(s.period_code)}</p>
                  <p className="text-sm">Earn ròng <Money minor={s.totals.net} /></p>
                </div>
              )}
            />
            <div className="mt-5"><NoteBox>Bảng kê là snapshot có hash. Mở lại tạo revision mới và làm phê duyệt lệnh chi liên quan hết hiệu lực. Đối tác chỉ xác nhận được bản đã phát hành.</NoteBox></div>
            <div className="mt-3"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
          </G4Card>
        )}
      </ApiState>
      <CreateDialog open={open} onClose={() => setOpen(false)} partners={opts.data?.options.partners ?? []} periods={periods.data?.items ?? []} onDone={(code) => router.push(`/statements/${code}`)} />
    </div>
  );
}
