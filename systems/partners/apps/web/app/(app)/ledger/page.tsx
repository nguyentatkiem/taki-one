"use client";
/**
 * M19 · Sổ hoa hồng: lọc chương trình / kỳ / loại / đối tác, bảng bút toán bất biến (Bút toán | Đơn / đối tác | Loại | Số tiền),
 * tổng trong phạm vi lọc, dựng lại số dư so với projection, chạy release (giữ Holding và nêu lý do khi chưa đủ maturity).
 */
import * as React from "react";
import Link from "next/link";
import { History, PlayCircle, ShieldCheck } from "lucide-react";
import { Button, DataTable, EmptyState, Notice, Select, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar } from "@/components/page";
import { E03Hero, E03Kpis, EntryDetail, HeroIcons, LedgerTable, Panel, PeriodPanel, RankingPanel, heroGhost, heroPrimary, panelBtn, panelPrimary, type DashboardData, type PeriodRow, type RankingData } from "@/components/e03-layout";
import { Money, NoteBox, RiskConfirm, SearchBox, TimeText } from "@/components/common";
import { EntryAmount, EntryType, G4Card, periodLabel, type Entry } from "@/components/g4-ui";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";


type Item = Entry & { partner_code: string; partner_name: string; order_id: string | null; policy: string | null; program_code: string | null };
interface LedgerData {
  items: Item[];
  next_cursor: string | null;
  as_of: string;
  totals: { count: number; by_type: Record<string, string>; gross_earned: string; reversed: string; recovered: string; net: string };
  options: { partners: { id: string; code: string; name: string }[]; periods: { code: string; state: string }[]; programs: { code: string; name: string }[]; types: string[] };
}
interface Verify { ok: boolean; identity_ok: boolean; totals: Record<string, string>; partners: { partner: { code: string; name: string }; rebuilt: Record<string, string>; ok: boolean }[]; mismatches: { partner_code: string; field: string; ledger: string; projection: string }[]; as_of: string }
interface ReleaseResult { released: { line_id: string; order_id: string | null; partner_code: string | null; amount: string; code: string }[]; kept: { line_id: string; order_id: string | null; partner_code: string | null; reason: string }[] }

const TYPE_FILTERS = [
  { key: "", label: "Theo trạng thái" },
  { key: "Earn,Reverse,Recover", label: "Đổi tổng (Earn, Reverse, Recover)" },
  { key: "Earn", label: "Earn" },
  { key: "Reverse", label: "Reverse" },
  { key: "Release", label: "Release" },
  { key: "Reserve", label: "Reserve" },
  { key: "Unreserve", label: "Unreserve" },
  { key: "Settle", label: "Settle" },
  { key: "Recover", label: "Recover (phải thu hồi)" }
];

export default function LedgerPage() {
  const { can } = useSession();
  const toast = useToast();
  const [f, setF] = useUrlState({ program: "", period: "", type: "", partner_id: "", order: "", q: "", sort: "occurred_at" });
  const [cursors, setCursors] = React.useState<string[]>([]);
  const cursor = cursors[cursors.length - 1] ?? "";
  const state = useApi<LedgerData>(`/commission-ledger${qs({ ...f, cursor, limit: 50 })}`);
  const [verify, setVerify] = React.useState<Verify | null>(null);
  const [confirm, setConfirm] = React.useState(false);
  const [release, setRelease] = React.useState<ReleaseResult | null>(null);
  const dash = useApi<DashboardData>("/dashboard");
  const ranking = useApi<RankingData>(`/reports/ranking${qs({ period: f.period || undefined })}`);
  const periods = useApi<{ items: PeriodRow[] }>("/periods");
  const [sel, setSel] = React.useState<string | null>(null);
  useRealtime(["commission.updated"], () => { state.reload(); dash.reload(); periods.reload(); ranking.reload(); });
  const set = (patch: Record<string, string | null>) => {
    setCursors([]);
    setF(patch);
  };
  const runVerify = useAction(async () => {
    const r = await api.get<Verify>("/ledger/verify");
    setVerify(r.data);
  });
  const runRelease = useAction(async (key: string) => {
    const r = await api.post<ReleaseResult>("/releases/run", {}, key);
    setRelease(r.data);
    setConfirm(false);
    toast.push({ tone: "success", title: `Release ${r.data.released.length} dòng; giữ ${r.data.kept.length} dòng kèm lý do` });
    state.reload();
    dash.reload();
    periods.reload();
  });

  const columns: Column<Item>[] = [
    { key: "code", header: "Bút toán", sortable: true, cell: (e) => <span className="font-bold text-navy">{e.code}</span> },
    { key: "order", header: "Đơn / đối tác", cell: (e) => <span>{e.order_id ? <Link href={`/orders/${e.order_id}/calculation`} className="hover:text-primary">{e.order_id}</Link> : "Không gắn đơn"} · {e.partner_code}</span> },
    { key: "type", header: "Loại", cell: (e) => <EntryType e={e} /> },
    { key: "amount", header: "Số tiền", sortable: true, cell: (e) => <EntryAmount e={e} /> },
    { key: "source", header: "Nguồn", hideable: true, cell: (e) => e.source_ref ?? <span className="text-muted">Hệ thống</span> },
    { key: "period", header: "Kỳ", hideable: true, cell: (e) => <span>{periodLabel(e.period_code)}{e.period_of_origin ? <span className="block text-xs text-warning">Kỳ gốc {periodLabel(e.period_of_origin)}</span> : null}</span> },
    { key: "occurred_at", header: "Thời điểm", sortable: true, hideable: true, defaultHidden: true, cell: (e) => <TimeText iso={e.occurred_at} /> },
    { key: "policy", header: "Policy", hideable: true, defaultHidden: true, cell: (e) => e.policy ?? <span className="text-muted">Không áp dụng</span> }
  ];

  return (
    <div>
      <E03Hero
        period={f.period ? `Kỳ ${periodLabel(f.period)}` : "Mọi kỳ"}
        controls={
          <>
            <Select aria-label="Lọc kỳ" value={f.period} onChange={(e) => set({ period: e.target.value || null })} className="w-full sm:w-auto">
              <option value="">Mọi kỳ</option>
              {(state.data?.options.periods ?? []).map((p) => <option key={p.code} value={p.code}>Tháng {periodLabel(p.code)}</option>)}
            </Select>
          </>
        }
        actions={
          <>
            <button type="button" className={heroGhost} disabled={runVerify.pending} onClick={() => runVerify.run()}><HeroIcons.ShieldCheck className="h-5 w-5" aria-hidden />{runVerify.pending ? "Đang đối chiếu…" : "Dựng lại và đối chiếu"}</button>
            <button type="button" className={heroGhost} disabled={!can("release.run")} title={can("release.run") ? undefined : "Cần quyền chạy release"} onClick={() => setConfirm(true)}><HeroIcons.PlayCircle className="h-5 w-5" aria-hidden />Chạy release</button>
            <button type="button" className={heroPrimary} onClick={() => set({ type: null, program: null, sort: "occurred_at" })}><HeroIcons.History className="h-5 w-5" aria-hidden />Xem lịch sử</button>
          </>
        }
      />
      <E03Kpis state={dash} />
      {verify ? (
        <div className="mb-5">
          <Notice tone={verify.ok && verify.identity_ok ? "success" : "danger"} title={verify.ok && verify.identity_ok ? "Dựng lại từ bút toán khớp projection số dư" : "Có chênh lệch giữa sổ và projection"}>
            Earn <Money minor={verify.totals.gross_earned} /> · Reverse <Money minor={verify.totals.reversed} /> · Ròng <Money minor={verify.totals.net_earned} /> = Đang giữ <Money minor={verify.totals.holding} /> + Khả dụng <Money minor={verify.totals.available} /> + Đã giữ cho lệnh chi <Money minor={verify.totals.reserved} /> + Đã chi <Money minor={verify.totals.paid} /> − Phải thu hồi <Money minor={verify.totals.recoverable} />.
            {verify.mismatches.length ? <span className="block">Lệch: {verify.mismatches.map((m) => `${m.partner_code} ${m.field} sổ ${m.ledger} / projection ${m.projection}`).join("; ")}</span> : null}
          </Notice>
        </div>
      ) : null}
      {release ? (
        <G4Card title="Kết quả chạy release" className="mb-5" actions={<Button size="sm" variant="ghost" onClick={() => setRelease(null)}>Đóng</Button>}>
          {release.released.length ? <p className="text-sm text-navy">Sang Khả dụng: {release.released.map((r) => `${r.order_id ?? r.line_id} (${r.code})`).join(", ")}</p> : <p className="text-sm text-muted">Không có dòng nào đủ điều kiện giải phóng.</p>}
          {release.kept.length ? (
            <ul className="mt-2 space-y-1 text-sm">
              {release.kept.map((k) => <li key={k.line_id} className="text-warning">Giữ Holding {k.order_id ?? k.line_id}{k.partner_code ? ` · ${k.partner_code}` : ""}: {k.reason}</li>)}
            </ul>
          ) : null}
        </G4Card>
      ) : null}

      <ApiState state={state}>
        {(d) => {
          const cur = d.items.find((e) => e.id === sel) ?? d.items.find((e) => e.order_id) ?? d.items[0] ?? null;
          const pager = (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[13px] text-muted">
              <span>{d.items.length} dòng trên trang · {d.totals.count} bút toán trong phạm vi lọc</span>
              <span className="flex gap-2">
                <button type="button" className="h-9 rounded-xl border border-[#d6e2f5] px-3 font-semibold text-[#33415c] disabled:opacity-40" disabled={!cursors.length} onClick={() => setCursors((c) => c.slice(0, -1))}>Trước</button>
                <button type="button" className="h-9 rounded-xl border border-[#d6e2f5] px-3 font-semibold text-[#33415c] disabled:opacity-40" disabled={!d.next_cursor} onClick={() => d.next_cursor && setCursors((c) => [...c, d.next_cursor!])}>Sau</button>
              </span>
            </div>
          );
          return (
            <>
              <div className="lg:hidden">
              <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex lg:flex-wrap">
                <Select aria-label="Lọc chương trình" value={f.program} onChange={(e) => set({ program: e.target.value || null })} className="h-11 font-semibold lg:w-auto">
                  <option value="">Tất cả chương trình</option>
                  {(state.data?.options.programs ?? []).map((p) => <option key={p.code} value={p.code}>{p.code} · {p.name}</option>)}
                </Select>
                <Select aria-label="Lọc loại bút toán" value={f.type} onChange={(e) => set({ type: e.target.value || null })} className="h-11 font-semibold lg:w-auto">
                  {TYPE_FILTERS.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                </Select>
                <Select aria-label="Lọc đối tác" value={f.partner_id} onChange={(e) => set({ partner_id: e.target.value || null })} className="h-11 lg:w-auto">
                  <option value="">Mọi đối tác trong phạm vi</option>
                  {(state.data?.options.partners ?? []).map((p) => <option key={p.id} value={p.code}>{p.code} · {p.name}</option>)}
                </Select>
                <SearchBox value={f.q} onChange={(v) => set({ q: v || null })} placeholder="Tìm mã bút toán, đơn, nguồn" className="sm:col-span-2 lg:w-64" />
                {f.order ? <Button variant="ghost" onClick={() => set({ order: null })}>Bỏ lọc đơn {f.order}</Button> : null}
              </div>
            <G4Card title="Sổ hoa hồng" actions={<span className="text-sm text-muted">{d.totals.count} bút toán trong phạm vi lọc</span>}>
              <DataTable
                columns={columns}
                rows={d.items}
                rowKey={(e) => e.id}
                sort={f.sort}
                onSortChange={(s) => set({ sort: s })}
                caption="Bút toán sổ hoa hồng trong phạm vi được cấp"
                empty={<EmptyState title="Không có bút toán trong phạm vi lọc" description="Đổi kỳ, loại hoặc đối tác để xem thêm." />}
                mobileCard={(e) => (
                  <div className="space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-bold text-navy">{e.code}</span>
                      <EntryAmount e={e} />
                    </div>
                    <p className="text-muted">{e.order_id ?? "Không gắn đơn"} · {e.partner_code} · <EntryType e={e} /></p>
                    <p className="text-xs text-muted">Kỳ {periodLabel(e.period_code)}{e.period_of_origin ? ` · kỳ gốc ${periodLabel(e.period_of_origin)}` : ""} · {e.source_ref ?? "Hệ thống"}</p>
                  </div>
                )}
                footer={{
                  total: state.page?.total ?? d.items.length,
                  nextCursor: d.next_cursor,
                  hasPrev: cursors.length > 0,
                  onNext: d.next_cursor ? () => setCursors((c) => [...c, d.next_cursor!]) : undefined,
                  onPrev: () => setCursors((c) => c.slice(0, -1)),
                  source: "Sổ App 10"
                }}
              />
              <div className="mt-5 grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
                <div className="rounded-lg bg-subtle px-3 py-2"><p className="text-muted">Earn</p><p className="font-bold text-navy"><Money minor={d.totals.gross_earned} /></p></div>
                <div className="rounded-lg bg-subtle px-3 py-2"><p className="text-muted">Reverse</p><p className="font-bold text-danger"><Money minor={d.totals.reversed === "0" ? "0" : `-${d.totals.reversed}`} /></p></div>
                <div className="rounded-lg bg-subtle px-3 py-2"><p className="text-muted">Phải thu hồi</p><p className="font-bold text-warning"><Money minor={d.totals.recovered} /></p></div>
                <div className="rounded-lg bg-subtle px-3 py-2"><p className="text-muted">Ròng</p><p className="font-bold text-navy"><Money minor={d.totals.net} /></p></div>
              </div>
              <div className="mt-5">
                <NoteBox>Trích {d.items.length} dòng sổ. Release, Reserve và Settle là chuyển bucket, không tăng tổng Earn. Bút toán bất biến; số dư dựng lại từ bút toán, không sửa trực tiếp.</NoteBox>
              </div>
              <div className="mt-3"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
            </G4Card>
              </div>
              <div className="hidden space-y-5 lg:block">
                <div className="grid grid-cols-[minmax(0,1fr)_minmax(360px,0.62fr)] gap-5">
                  <Panel icon={<HeroIcons.History className="h-6 w-6" />} title="Sổ hoa hồng đối tác" subtitle="Bút toán bất biến: Earn, đảo, release, giữ cho lệnh chi, đã chi, thu hồi.">
                  <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex lg:flex-wrap">
                    <Select aria-label="Lọc chương trình" value={f.program} onChange={(e) => set({ program: e.target.value || null })} className="h-11 font-semibold lg:w-auto">
                      <option value="">Tất cả chương trình</option>
                      {(state.data?.options.programs ?? []).map((p) => <option key={p.code} value={p.code}>{p.code} · {p.name}</option>)}
                    </Select>
                    <Select aria-label="Lọc loại bút toán" value={f.type} onChange={(e) => set({ type: e.target.value || null })} className="h-11 font-semibold lg:w-auto">
                      {TYPE_FILTERS.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                    </Select>
                    <Select aria-label="Lọc đối tác" value={f.partner_id} onChange={(e) => set({ partner_id: e.target.value || null })} className="h-11 lg:w-auto">
                      <option value="">Mọi đối tác trong phạm vi</option>
                      {(state.data?.options.partners ?? []).map((p) => <option key={p.id} value={p.code}>{p.code} · {p.name}</option>)}
                    </Select>
                    <SearchBox value={f.q} onChange={(v) => set({ q: v || null })} placeholder="Tìm mã bút toán, đơn, nguồn" className="sm:col-span-2 lg:w-64" />
                    {f.order ? <Button variant="ghost" onClick={() => set({ order: null })}>Bỏ lọc đơn {f.order}</Button> : null}
                  </div>
                    <LedgerTable items={d.items} selected={cur?.id ?? null} onSelect={setSel} footer={pager} />
                    <div className="mt-4 grid grid-cols-4 gap-3 text-[13px]">
                      <div className="rounded-xl bg-[#f2f6fd] px-3 py-2"><p className="text-muted">Earn</p><p className="font-bold text-[#0b2a6b]"><Money minor={d.totals.gross_earned} /></p></div>
                      <div className="rounded-xl bg-[#f2f6fd] px-3 py-2"><p className="text-muted">Đảo (Reverse)</p><p className="font-bold text-danger"><Money minor={d.totals.reversed === "0" ? "0" : `-${d.totals.reversed}`} /></p></div>
                      <div className="rounded-xl bg-[#f2f6fd] px-3 py-2"><p className="text-muted">Phải thu hồi</p><p className="font-bold text-warning"><Money minor={d.totals.recovered} /></p></div>
                      <div className="rounded-xl bg-[#f2f6fd] px-3 py-2"><p className="text-muted">Ròng</p><p className="font-bold text-[#0b2a6b]"><Money minor={d.totals.net} /></p></div>
                    </div>
                    <div className="mt-3"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
                  </Panel>
                  <div className="min-w-0"><EntryDetail key={cur?.id ?? "none"} entry={cur} /></div>
                </div>
                <div className="grid grid-cols-2 gap-5">
                  <RankingPanel state={ranking} />
                  <PeriodPanel
                    state={periods}
                    period={f.period}
                    actions={
                      <>
                        <Link href="/statements" className={panelBtn}>Bảng kê đối tác</Link>
                        <Link href="/payouts" className={panelBtn}>Lệnh chi trả</Link>
                        <button type="button" className={panelPrimary} disabled={!can("release.run")} title={can("release.run") ? undefined : "Cần quyền chạy release"} onClick={() => setConfirm(true)}><HeroIcons.PlayCircle className="h-5 w-5" aria-hidden />Chạy release</button>
                      </>
                    }
                  />
                </div>
              </div>
            </>
          );
        }}
      </ApiState>

      <RiskConfirm
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={() => runRelease.run()}
        loading={runRelease.pending}
        title="Chạy release các dòng đến hạn"
        confirmLabel="Chạy release"
        items={[
          { label: "Phạm vi", value: "Mọi dòng Đang giữ trong phạm vi được cấp" },
          { label: "Điều kiện", value: "Dịch vụ đạt, hết thời gian giữ đã cấu hình, không vướng rủi ro hoặc khiếu nại" },
          { label: "Kết quả", value: "Dòng chưa đủ điều kiện giữ nguyên Đang giữ và nêu lý do" }
        ]}
      />
    </div>
  );
}
