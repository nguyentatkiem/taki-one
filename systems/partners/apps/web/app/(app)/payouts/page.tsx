"use client";
/**
 * Danh sách đợt chi (mục menu "Chi trả"): lọc theo trạng thái, tổng trong phạm vi, lập đợt chi nháp từ bảng kê (KHÔNG giữ số dư),
 * lối vào M24/M25/M26, cấu hình chi và hàng xác minh tài khoản nhận tiền.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { Button, Checkbox, DataTable, EmptyState, Modal, Select, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { Money, NoteBox, StatTile, TimeText } from "@/components/common";
import { ActionError, BATCH_TONE, LinkButton, Tag, useOfflineReason, type Person } from "@/components/g5-ui";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";

interface Row { id: string; code: string; state: string; state_label: string; gross_minor: string; net_minor: string | null; historical: boolean; maker: Person | null; created_at: string; line_count: number; partners: string[] | null; unknown_count: number; failed_count: number }
interface ListData { items: Row[]; summary: { total: number; open: number; open_gross_minor: string; by_state: Record<string, number> } }
interface Candidate { id: string; code: string; partner_code: string; partner_name: string; period_code: string; state: string; revision: number; available_minor: string }

const STATES = [
  ["", "Tất cả trạng thái"],
  ["draft", "Nháp"],
  ["in_review", "Chờ duyệt"],
  ["approved", "Đã duyệt"],
  ["sending", "Đang gửi"],
  ["exception", "Ngoại lệ"],
  ["closed", "Đã đóng"]
] as const;

function CreateBatch({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const cands = useApi<Candidate[]>(open ? "/payout-batches/candidates" : null);
  const [sel, setSel] = React.useState<string[]>([]);
  const offline = useOfflineReason();
  React.useEffect(() => { if (open) setSel([]); }, [open]);
  const create = useAction(async (key: string) => {
    const rows = (cands.data ?? []).filter((c) => sel.includes(c.code));
    const r = await api.post<{ code: string; excluded: { order_line_id: string | null; reason: string }[] }>("/payout-batches", { statement_ids: rows.map((c) => c.code), expected_revisions: Object.fromEntries(rows.map((c) => [c.code, c.revision])) }, key);
    toast.push({ tone: "success", title: `Đã lập nháp ${r.data.code}`, detail: r.data.excluded.length ? `${r.data.excluded.length} dòng được giữ riêng (khiếu nại/kiểm tra), không đưa vào đợt chi` : "Chưa giữ số dư; cần kiểm tra điều kiện và gửi duyệt" });
    onClose();
    router.push(`/payouts/${r.data.code}`);
  }, { silent: true });
  const partners = new Set((cands.data ?? []).filter((c) => sel.includes(c.code)).map((c) => c.partner_code));
  const dupPartner = partners.size !== sel.length;
  return (
    <Modal open={open} onClose={onClose} title="Lập đợt chi nháp" size="lg" footer={
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={create.pending} disabledReason={offline ?? (!sel.length ? "Chọn ít nhất một bảng kê" : dupPartner ? "Mỗi đối tác chỉ một bảng kê" : null)} onClick={() => create.run()}>Lưu nháp</Button>
      </div>
    }>
      <NoteBox>Đợt chi nháp chỉ ghi đề nghị gross theo số khả dụng hiện tại; KHÔNG giữ số dư, chưa duyệt, chưa gửi. Dòng đang khiếu nại hoặc kiểm tra rủi ro được giữ riêng.</NoteBox>
      <div className="mt-4">
        <ApiState state={cands} skeletonRows={3}>
          {(rows) => rows.length ? (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {rows.map((c) => (
                <li key={c.id} className="px-4 py-3">
                  <Checkbox checked={sel.includes(c.code)} onChange={(v) => setSel((s) => (v ? [...s, c.code] : s.filter((x) => x !== c.code)))} label={<span><b>{c.code}</b> · {c.partner_code} {c.partner_name} · Kỳ {c.period_code}</span>} description={<span>Khả dụng hiện tại <Money minor={c.available_minor} /> · bảng kê {c.state} · revision {c.revision}</span>} />
                </li>
              ))}
            </ul>
          ) : <EmptyState title="Chưa có bảng kê để lập đợt chi" description="Lập bảng kê ở màn Đối soát trước." />}
        </ApiState>
      </div>
      <div className="mt-3"><ActionError error={create.error} onReload={cands.reload} /></div>
    </Modal>
  );
}

export default function PayoutsPage() {
  const { can } = useSession();
  const [f, setF] = useUrlState({ state: "" });
  const state = useApi<ListData>(`/payout-batches${qs({ state: f.state })}`);
  const [creating, setCreating] = React.useState(false);
  useRealtime(["payout.updated"], () => state.reload());
  return (
    <div>
      <PageHeader
        code="M24"
        title="Chi trả"
        subtitle="Đợt chi · Theo phạm vi được cấp"
        actions={
          <>
            <LinkButton href="/payouts/tracking">Theo dõi kết quả</LinkButton>
            <Button variant="primary" size="lg" icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)} disabledReason={can("payout.prepare") ? null : "Cần quyền lập đợt chi"} className="w-full md:w-auto">Lập đợt chi</Button>
          </>
        }
      />
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-5">
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <StatTile label="Đợt chi đang mở" value={d.summary.open} hint="Nháp, chờ duyệt, đã duyệt, đang gửi, ngoại lệ" />
              <StatTile label="Gross đề nghị đang mở" value={<Money minor={d.summary.open_gross_minor} />} hint="Không phải số thực nhận; net theo khấu trừ đã xác nhận" />
              <StatTile label="Tổng đợt chi trong phạm vi" value={d.summary.total} hint={<span className="flex flex-wrap gap-3"><Link href="/payouts/settings" className="text-primary hover:underline">Cấu hình chi</Link><Link href="/payouts/profiles" className="text-primary hover:underline">Tài khoản nhận tiền</Link></span>} />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label htmlFor="pb-state" className="text-sm text-muted">Trạng thái</label>
              <Select id="pb-state" value={f.state} onChange={(e) => setF({ state: e.target.value || null })} className="w-56">
                {STATES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </Select>
            </div>
            <DataTable<Row>
              caption="Danh sách đợt chi"
              rows={d.items}
              rowKey={(r) => r.id}
              columns={[
                { key: "code", header: "Đợt chi", cell: (r) => <Link href={`/payouts/${r.code}`} className="font-bold text-navy hover:text-primary">{r.code}</Link> },
                { key: "partners", header: "Đối tác", cell: (r) => (r.partners ?? []).join(", ") || "Chưa có dòng" },
                { key: "gross", header: "Gross", align: "right", cell: (r) => <Money minor={r.gross_minor} /> },
                { key: "net", header: "Net", align: "right", cell: (r) => <Money minor={r.net_minor} /> },
                { key: "state", header: "Trạng thái", cell: (r) => <span className="flex flex-wrap gap-1.5"><Tag tone={BATCH_TONE[r.state] ?? "neutral"}>{r.historical ? "Lịch sử mẫu" : r.state_label}</Tag>{r.unknown_count ? <Tag tone="warning">{r.unknown_count} chưa rõ</Tag> : null}{r.failed_count ? <Tag tone="danger">{r.failed_count} thất bại</Tag> : null}</span> },
                { key: "maker", header: "Người lập", cell: (r) => r.maker?.display_name ?? "Chưa xác định" },
                { key: "created", header: "Lập lúc", cell: (r) => <TimeText iso={r.created_at} /> }
              ]}
              mobileCard={(r) => (
                <Link href={`/payouts/${r.code}`} className="block">
                  <div className="flex items-center justify-between gap-2"><b className="text-navy">{r.code}</b><Tag tone={BATCH_TONE[r.state] ?? "neutral"}>{r.historical ? "Lịch sử mẫu" : r.state_label}</Tag></div>
                  <p className="mt-1 text-sm text-muted">{(r.partners ?? []).join(", ")}</p>
                  <p className="mt-1 text-sm">Gross <Money minor={r.gross_minor} /> · Net <Money minor={r.net_minor} /></p>
                </Link>
              )}
              empty={<EmptyState title="Không có đợt chi trong bộ lọc" description="Đổi bộ lọc hoặc lập đợt chi nháp từ bảng kê." />}
              footer={{ total: d.items.length, source: "Sổ hoa hồng App 10", asOf: state.meta?.as_of ?? null }}
            />
          </div>
        )}
      </ApiState>
      <CreateBatch open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}
