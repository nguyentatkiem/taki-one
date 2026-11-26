"use client";
/**
 * G3 · M12 Pipeline bán hàng: kanban kéo thả (cách thay thế: nút "Chuyển giai đoạn" dùng bàn phím/chạm), chế độ danh sách,
 * bộ lọc pipeline/người phụ trách/kỳ, tổng theo cột chỉ trên cơ hội đọc được. Kéo thất bại: thẻ trở về cột cũ kèm lý do thiếu.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRightLeft, Columns3, Download, List, Plus, Settings2, X } from "lucide-react";
import { Button, Card, DataTable, EmptyState, Notice, SegmentedControl, Select, StatusBadge, cn, useToast, type Column } from "@taki/design-system";
import { PageHeader, ApiState, MetaBar } from "@/components/page";
import { Avatar, Money, SearchBox, useStepUp } from "@/components/common";
import { api, ApiError, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy, money } from "@/lib/format";
import { CreateOpportunityModal, DueText, OppStatusPill, RiskBadges, ServerProblem, TransitionDialog, useServerNow, type BoardColumn, type BoardData, type BoardItem, type ListData, type TransitionTarget } from "./g3-common";

function monthOptions(nowIso: string): { key: string; label: string }[] {
  const d = new Date(nowIso);
  const out: { key: string; label: string }[] = [{ key: "current", label: "Đang mở + đã đóng tháng này" }];
  for (const delta of [0, 1, -1]) {
    const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + delta, 1));
    const key = `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, "0")}`;
    out.push({ key, label: `Tháng ${key.slice(5)}/${key.slice(0, 4)}` });
  }
  const q = Math.floor(d.getUTCMonth() / 3) + 1;
  out.push({ key: `${d.getUTCFullYear()}-Q${q}`, label: `Quý ${q}/${d.getUTCFullYear()}` });
  return out;
}

function toTarget(i: BoardItem, columns: BoardColumn[]): TransitionTarget {
  return { id: i.id, code: i.code, name: `${i.customer_name ?? ""} · ${i.name}`, version: i.version, stage_id: i.stage_id, status: i.status, stages: columns.map((c) => ({ ...c, missing: i.gates[c.id] ?? [] })) };
}

function Card3({ item, columns, nowIso, onMove, dragging, setDragging }: { item: BoardItem; columns: BoardColumn[]; nowIso: string; onMove: (i: BoardItem) => void; dragging: string | null; setDragging: (id: string | null) => void }) {
  const open = item.status === "open";
  return (
    <article
      draggable={open}
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", item.id);
        e.dataTransfer.effectAllowed = "move";
        setDragging(item.id);
      }}
      onDragEnd={() => setDragging(null)}
      aria-label={`${item.code} ${item.customer_name ?? ""}`}
      className={cn("rounded-lg border border-border bg-surface p-3.5 shadow-card", open && "cursor-grab active:cursor-grabbing", dragging === item.id && "opacity-50")}
    >
      <div className="flex items-start justify-between gap-2">
        <Link href={`/opportunities/${item.id}`} className="min-w-0 hover:underline focus-visible:underline">
          <h3 className="truncate text-[15px] font-bold text-navy">{item.customer_name ?? "Khách hàng"}</h3>
          <p className="truncate text-xs text-muted">{item.code} · {item.product?.name ?? item.name}</p>
        </Link>
        {open ? (
          <button type="button" onClick={() => onMove(item)} className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-muted hover:bg-subtle hover:text-primary" aria-label={`Chuyển giai đoạn ${item.code}`} title="Chuyển giai đoạn (dùng bàn phím)">
            <ArrowRightLeft className="h-4 w-4" />
          </button>
        ) : null}
      </div>
      <p className="mt-2 text-xl font-extrabold tabular-nums text-navy">
        {item.status === "won" ? <Money value={item.agreed_amount} short /> : <Money value={item.amount} short empty="Chưa có giá trị" />}
      </p>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <OppStatusPill s={item.display_status} />
        {item.quote?.pending_version_no ? <span className="text-xs text-warning">{item.quote.code} v{item.quote.pending_version_no}</span> : null}
      </div>
      {open ? (
        <div className="mt-2 text-[13px]">
          <p className="line-clamp-2 text-text">{item.next_action ?? <span className="text-danger">Chưa có bước tiếp</span>}</p>
          <p className="text-xs"><DueText due={item.next_action_due_at} nowIso={nowIso} /></p>
        </div>
      ) : (
        <p className="mt-2 text-xs text-muted">{item.status === "won" ? "Đã chốt" : "Đã mất"} {item.closed_at ? dmy(item.closed_at) : ""}{item.status === "won" ? " · xem riêng tiền thực thu" : ""}</p>
      )}
      {open ? <div className="mt-2"><RiskBadges risks={item.risks} /></div> : null}
      {open && item.next_stage && item.next_stage.missing.length ? <p className="mt-1.5 text-xs text-muted" title={item.next_stage.missing.map((m) => m.label).join("; ")}>Sang {item.next_stage.name}: thiếu {item.next_stage.missing.length} điều kiện</p> : null}
      <div className="mt-3 flex items-center justify-between gap-2 border-t border-border pt-2.5 text-xs text-muted">
        <span className="flex min-w-0 items-center gap-1.5"><Avatar member={item.owner} size={22} /><span className="truncate">{item.owner?.display_name ?? "Chưa giao"}</span></span>
        <span className="shrink-0" title="Tuổi cơ hội · số ngày ở giai đoạn hiện tại">{item.age_days ?? 0} ngày · GĐ {item.stage_age_days ?? 0} ngày</span>
      </div>
    </article>
  );
}

export function PipelineBoard() {
  const router = useRouter();
  const toast = useToast();
  const { can } = useSession();
  const nowIso = useServerNow();
  const [f, setF] = useUrlState({ pipeline: "", owner: "", period: "current", view: "board", q: "", sort: "expected_close_date", new: "", customer: "" });
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [cursorStack, setCursorStack] = React.useState<string[]>([]);
  const [q, setQ] = React.useState(f.q);
  React.useEffect(() => {
    const h = setTimeout(() => { if (q !== f.q) { setF({ q: q || null }); setCursor(null); setCursorStack([]); } }, 300);
    return () => clearTimeout(h);
  }, [q, f.q, setF]);
  const path = `/opportunities${qs({ pipeline_id: f.pipeline || undefined, owner: f.owner || undefined, period: f.period, view: f.view, q: f.q || undefined, sort: f.view === "list" ? f.sort : undefined, cursor: f.view === "list" ? cursor : undefined, limit: f.view === "list" ? 50 : undefined })}`;
  const state = useApi<BoardData | ListData>(path);
  useRealtime(["opportunity.updated", "resync"], () => state.reload());
  const [moves, setMoves] = React.useState<Record<string, string>>({});
  const [failure, setFailure] = React.useState<{ item: BoardItem; error: ApiError; stage: string } | null>(null);
  const [dragging, setDragging] = React.useState<string | null>(null);
  const [over, setOver] = React.useState<string | null>(null);
  const [dialog, setDialog] = React.useState<{ target: TransitionTarget; stage?: string | null } | null>(null);
  const [mobileStage, setMobileStage] = React.useState<string>("");
  const [createOpen, setCreateOpen] = React.useState(f.new === "1");
  const canCreate = can("opportunity.edit");
  const stepUp = useStepUp();
  // Xuất danh sách theo quyền (G7: POST /exports, job chạy lọc quyền tại lúc chạy, cần xác thực lại)
  const exporter = useAction(async (key) => (await api.post<{ job_id: string; status_url: string }>("/exports", { kind: "opportunities", filters: { pipeline_id: f.pipeline || data?.pipeline.id || null, owner: f.owner || null, period: f.period, q: f.q || null } }, key)).data);
  const data = state.data;
  const columns = data && data.view === "board" ? data.columns : [];

  const doMove = async (item: BoardItem, col: BoardColumn) => {
    if (item.stage_id === col.id || item.status !== "open") return;
    if (col.is_won || col.is_lost) {
      router.push(`/opportunities/${item.id}/close?outcome=${col.is_won ? "won" : "lost"}`);
      return;
    }
    setFailure(null);
    setMoves((m) => ({ ...m, [item.id]: col.id }));
    try {
      await api.post(`/opportunities/${item.id}/transition`, { to_stage_id: col.id, expected_version: item.version }, `ui-move-${item.id}-${item.version}-${col.id}`);
      toast.push({ tone: "success", title: `${item.code} đã sang "${col.name}"` });
      state.reload();
    } catch (e) {
      // Trả thẻ về cột cũ + nêu lý do (AC08)
      setFailure({ item, error: e as ApiError, stage: col.name });
      toast.push({ tone: "danger", title: `Không chuyển được ${item.code} sang "${col.name}"`, detail: (e as ApiError).message });
    } finally {
      setMoves((m) => {
        const n = { ...m };
        delete n[item.id];
        return n;
      });
    }
  };

  const itemsOf = (col: BoardColumn): BoardItem[] => {
    const all = columns.flatMap((c) => c.items);
    return all.filter((i) => (moves[i.id] ?? i.stage_id) === col.id);
  };

  const periods = monthOptions(nowIso);
  const listColumns: Column<BoardItem>[] = [
    { key: "code", header: "Mã", sortable: true, cell: (r) => <Link className="font-semibold text-primary hover:underline" href={`/opportunities/${r.id}`}>{r.code}</Link> },
    { key: "customer_name", header: "Khách hàng", sortable: true, cell: (r) => <span className="font-semibold text-navy">{r.customer_name}</span> },
    { key: "name", header: "Cơ hội", cell: (r) => r.product?.name ?? r.name, hideable: true },
    { key: "stage_position", header: "Giai đoạn", sortable: true, cell: (r) => <span className="flex flex-col gap-0.5"><span>{r.stage_name}</span><OppStatusPill s={r.display_status} /></span> },
    { key: "amount", header: "Giá trị (trước thuế)", sortable: true, align: "right", cell: (r) => <Money value={r.status === "won" ? r.agreed_amount : r.amount} empty="Chưa có" /> },
    { key: "expected_close_date", header: "Dự kiến chốt", sortable: true, cell: (r) => (r.expected_close_date ? dmy(r.expected_close_date) : "Chưa có") },
    { key: "owner", header: "Phụ trách", cell: (r) => r.owner?.display_name ?? "Chưa giao", hideable: true },
    { key: "next_action_due_at", header: "Bước tiếp", sortable: true, cell: (r) => (r.status === "open" ? <span className="block max-w-[260px]"><span className="block truncate">{r.next_action ?? "Chưa có"}</span><span className="text-xs"><DueText due={r.next_action_due_at} nowIso={nowIso} /></span></span> : <span className="text-muted">Đã đóng</span>) },
    { key: "age_days", header: "Tuổi", sortable: true, align: "right", cell: (r) => `${r.age_days ?? 0} ngày`, hideable: true },
    { key: "risks", header: "Rủi ro", cell: (r) => <RiskBadges risks={r.risks} max={1} />, hideable: true }
  ];

  return (
    <div>
      <PageHeader
        code="M12"
        title="Pipeline bán hàng"
        subtitle="Pipeline · Theo quyền và phạm vi được cấp"
        actions={
          <>
            <Link href={`/pipeline/settings${data ? `?pipeline=${data.pipeline.id}` : ""}`} className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong bg-surface px-4 text-sm font-semibold text-navy hover:bg-subtle"><Settings2 className="h-4 w-4" aria-hidden />Cấu hình</Link>
            <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setCreateOpen(true)} disabledReason={canCreate ? null : "Bạn không có quyền tạo cơ hội"}>Tạo cơ hội</Button>
          </>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select aria-label="Pipeline" className="w-auto min-w-[200px]" value={f.pipeline || data?.pipeline.id || ""} onChange={(e) => { setF({ pipeline: e.target.value }); setCursor(null); setCursorStack([]); }}>
          {(data?.pipelines ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
        <Select aria-label="Người phụ trách" className="w-auto min-w-[180px]" value={f.owner} onChange={(e) => { setF({ owner: e.target.value || null }); setCursor(null); setCursorStack([]); }}>
          <option value="">Tất cả người phụ trách</option>
          <option value="me">Của tôi</option>
          {(data?.owners ?? []).map((m) => <option key={m.id} value={m.id}>{m.display_name}{m.status === "left" ? " (đã nghỉ)" : ""}</option>)}
        </Select>
        <Select aria-label="Kỳ" className="w-auto min-w-[200px]" value={f.period} onChange={(e) => { setF({ period: e.target.value }); setCursor(null); setCursorStack([]); }}>
          {periods.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
        </Select>
        <SearchBox className="min-w-[200px] flex-1 md:max-w-xs" value={q} onChange={setQ} placeholder="Tìm mã, cơ hội, khách hàng…" label="Tìm cơ hội" />
        <SegmentedControl label="Chế độ xem" value={f.view as "board" | "list"} onChange={(v) => { setF({ view: v }); setCursor(null); setCursorStack([]); }} options={[{ key: "board", label: <span className="inline-flex items-center gap-1"><Columns3 className="h-3.5 w-3.5" aria-hidden />Kanban</span> }, { key: "list", label: <span className="inline-flex items-center gap-1"><List className="h-3.5 w-3.5" aria-hidden />Danh sách</span> }]} />
        {f.view === "list" && can("data.export") ? (
          <Button size="sm" icon={<Download className="h-4 w-4" />} loading={exporter.pending} onClick={() => stepUp.ensure(async () => { const r = await exporter.run(); if (r) toast.push({ tone: "success", title: "Đã tạo yêu cầu xuất", detail: `Mã việc ${r.job_id}; tải ở mục Xuất dữ liệu khi hoàn tất` }); })}>Xuất</Button>
        ) : null}
        {data ? (
          <span className="ml-auto rounded-full bg-primary-soft px-3 py-1 text-[13px] font-semibold text-primary" title="Chỉ tính cơ hội bạn được xem">
            {data.totals.open_count} mở · {money(data.totals.open_amount, data.totals.currency, { short: true })} trước thuế
            {data.totals.won_count ? ` · ${data.totals.won_count} thắng ${money(data.totals.won_amount, data.totals.currency, { short: true })}` : ""}
          </span>
        ) : null}
      </div>
      {failure ? (
        <div className="mb-4">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1"><ServerProblem error={failure.error} onReload={() => { setFailure(null); state.reload(); }} /></div>
            <Button size="sm" variant="ghost" aria-label="Đóng thông báo" icon={<X className="h-4 w-4" />} onClick={() => setFailure(null)} />
          </div>
          <p className="mt-1 text-xs text-muted">{failure.item.code} giữ nguyên ở giai đoạn cũ. Bổ sung thông tin ở <Link className="text-primary underline" href={`/opportunities/${failure.item.id}`}>chi tiết cơ hội</Link> rồi thử lại.</p>
        </div>
      ) : null}
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-3">
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            {d.view === "list" ? (
              <Card bodyClassName="p-3 md:p-4">
                <DataTable
                  caption="Danh sách cơ hội theo bộ lọc"
                  columns={listColumns}
                  rows={d.rows}
                  rowKey={(r) => r.id}
                  sort={(d as ListData).sort}
                  onSortChange={(s) => { setF({ sort: s }); setCursor(null); setCursorStack([]); }}
                  onRowClick={(r) => router.push(`/opportunities/${r.id}`)}
                  empty={<EmptyState title="Không có cơ hội trong bộ lọc" description="Đổi kỳ, người phụ trách hoặc xoá từ khoá tìm kiếm." />}
                  mobileCard={(r) => (
                    <div className="space-y-1">
                      <p className="flex items-center justify-between gap-2"><span className="font-bold text-navy">{r.customer_name}</span><OppStatusPill s={r.display_status} /></p>
                      <p className="text-sm text-muted">{r.code} · {r.stage_name}</p>
                      <p className="text-base font-bold text-navy"><Money value={r.status === "won" ? r.agreed_amount : r.amount} short empty="Chưa có giá trị" /></p>
                      {r.status === "open" ? <p className="text-sm">{r.next_action ?? "Chưa có bước tiếp"} · <DueText due={r.next_action_due_at} nowIso={nowIso} /></p> : null}
                    </div>
                  )}
                  footer={{
                    total: state.page?.total ?? null,
                    nextCursor: state.page?.next_cursor ?? null,
                    hasPrev: cursorStack.length > 0,
                    onNext: () => { if (state.page?.next_cursor) { setCursorStack((s) => [...s, cursor ?? ""]); setCursor(state.page.next_cursor); } },
                    onPrev: () => { const s = [...cursorStack]; const prev = s.pop(); setCursorStack(s); setCursor(prev || null); },
                    source: "Cơ hội trong phạm vi được xem",
                    asOf: state.meta?.as_of ? dmy(state.meta.as_of) : null
                  }}
                />
                <p className="mt-2 text-xs text-muted">Tổng theo bộ lọc: {d.totals.open_count} cơ hội mở, {money(d.totals.open_amount, d.totals.currency)} trước thuế (có trọng số {money(d.totals.weighted_amount, d.totals.currency)}); {d.totals.won_count} thắng, {d.totals.lost_count} mất.</p>
              </Card>
            ) : (
              <>
                {/* Điện thoại: chọn một giai đoạn, danh sách thẻ dọc (không tràn ngang) */}
                <div className="md:hidden">
                  <Select aria-label="Giai đoạn" value={mobileStage || d.columns[0]?.id || ""} onChange={(e) => setMobileStage(e.target.value)} className="h-12 text-base">
                    {d.columns.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.count} · {money(c.total_amount, d.totals.currency, { short: true })}</option>)}
                  </Select>
                  <div className="mt-3 space-y-3">
                    {(() => {
                      const col = d.columns.find((c) => c.id === (mobileStage || d.columns[0]?.id));
                      if (!col) return null;
                      const items = itemsOf(col);
                      return items.length ? items.map((i) => <Card3 key={i.id} item={i} columns={d.columns} nowIso={nowIso} onMove={(x) => setDialog({ target: toTarget(x, d.columns) })} dragging={null} setDragging={() => undefined} />) : <EmptyState title="Chưa có cơ hội ở giai đoạn này" />;
                    })()}
                  </div>
                </div>
                <div className="hidden overflow-x-auto pb-2 md:block">
                  <div className="flex gap-3" style={{ minWidth: d.columns.length * 250 }}>
                    {d.columns.map((col) => {
                      const items = itemsOf(col);
                      const total = col.is_won ? col.total_amount : items.reduce((a, i) => a + Number(i.amount ?? 0), 0);
                      const dragItem = dragging ? d.columns.flatMap((c) => c.items).find((x) => x.id === dragging) : null;
                      const hint = dragItem && dragItem.stage_id !== col.id ? dragItem.gates[col.id] ?? [] : [];
                      return (
                        <section
                          key={col.id}
                          aria-label={`Giai đoạn ${col.name}`}
                          onDragOver={(e) => { if (dragging) { e.preventDefault(); setOver(col.id); } }}
                          onDragLeave={() => setOver((o) => (o === col.id ? null : o))}
                          onDrop={(e) => {
                            e.preventDefault();
                            setOver(null);
                            const id = e.dataTransfer.getData("text/plain");
                            const item = d.columns.flatMap((c) => c.items).find((x) => x.id === id);
                            if (item) void doMove(item, col);
                          }}
                          className={cn("flex w-[250px] min-w-[230px] flex-1 flex-col rounded-xl border bg-subtle/60 p-2.5", over === col.id ? "border-primary bg-primary-soft/60" : "border-border")}
                        >
                          <header className="px-1.5 pb-2.5 pt-1">
                            <h2 className="flex items-center justify-between gap-2 text-[15px] font-bold text-navy">{col.name}<span className="rounded-full bg-surface px-2 text-xs font-semibold text-muted">{items.length}</span></h2>
                            <p className="text-xs text-muted">{money(String(total), d.totals.currency, { short: true })} · {col.is_won ? "Giá trị chốt trước thuế" : "Trước thuế"}</p>
                            {over === col.id && hint.length && !col.is_won && !col.is_lost ? <p className="mt-1 text-xs text-warning">Có thể thiếu: {hint.map((h) => h.label).join("; ")}</p> : null}
                            {over === col.id && (col.is_won || col.is_lost) ? <p className="mt-1 text-xs text-primary">Thả để mở màn chốt {col.is_won ? "thắng" : "mất"}</p> : null}
                          </header>
                          <div className="flex-1 space-y-2.5">
                            {items.length ? items.map((i) => <Card3 key={i.id} item={i} columns={d.columns} nowIso={nowIso} onMove={(x) => setDialog({ target: toTarget(x, d.columns) })} dragging={dragging} setDragging={setDragging} />) : <p className="rounded-lg border border-dashed border-border-strong px-3 py-6 text-center text-xs text-muted">Chưa có cơ hội</p>}
                          </div>
                          <footer className="px-1.5 pt-3 text-xs text-muted">Quy ước xác suất: {col.probability}%{col.weighted_amount && col.weighted_amount !== "0" ? ` · có trọng số ${money(col.weighted_amount, d.totals.currency, { short: true })}` : ""}</footer>
                        </section>
                      );
                    })}
                  </div>
                </div>
                {!d.columns.some((c) => c.items.length) ? <Notice tone="info" title="Chưa có cơ hội trong phạm vi lọc">Tạo cơ hội mới hoặc đổi bộ lọc kỳ, người phụ trách.</Notice> : null}
                <p className="text-xs text-muted">Kéo thẻ sang cột khác để chuyển giai đoạn, hoặc dùng nút <ArrowRightLeft className="inline h-3 w-3" aria-label="Chuyển giai đoạn" /> trên thẻ (bàn phím). Máy chủ kiểm điều kiện; thiếu điều kiện thì thẻ ở lại cột cũ.</p>
              </>
            )}
            <div className="flex flex-wrap gap-2 text-xs text-muted">
              <StatusBadge tone="neutral">{d.period.label}</StatusBadge>
              {d.totals.missing_amount_count ? <StatusBadge tone="warning">{d.totals.missing_amount_count} cơ hội chưa có giá trị</StatusBadge> : null}
            </div>
          </div>
        )}
      </ApiState>
      <TransitionDialog
        open={Boolean(dialog)}
        onClose={() => setDialog(null)}
        target={dialog?.target ?? null}
        initialStageId={dialog?.stage ?? null}
        onDone={(r) => { toast.push({ tone: "success", title: `${dialog?.target.code} đã sang "${r.stage_name}"` }); setDialog(null); state.reload(); }}
        onReload={() => { setDialog(null); state.reload(); }}
      />
      {stepUp.dialog}
      <CreateOpportunityModal open={createOpen} onClose={() => { setCreateOpen(false); if (f.new) setF({ new: null, customer: null }); }} defaultPipelineId={data?.pipeline.id ?? null} presetCustomerId={f.customer || null} />
    </div>
  );
}
