"use client";
/**
 * S13 Đề xuất và phê duyệt (UI_13). Hàng đợi có ưu tiên, căn cứ, tác động ngân sách, độ tin cậy;
 * duyệt theo item hoặc hàng loạt (kiểm tra từng item, trả per-item); không thực thi khi chưa duyệt.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCheck, Filter, ShieldCheck } from "lucide-react";
import { ApprovalDiff, Button, Card, ConfirmDialog, DataTable, Notice, PlatformIcon, Select, StatusBadge, Tabs, useToast, type Column, type Tone } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, money, percent } from "@/lib/format";
import { useSession } from "@/lib/session";
import { PRIORITY, describeChange, stateTone, type RecItem } from "@/components/recs";

interface ListData { items: RecItem[]; counts: Record<string, number>; awaiting_total_daily_delta_minor: string; can_approve: boolean; can_create: boolean }


const TABS = [
  { key: "awaiting_approval", label: "Chờ duyệt" },
  { key: "blocked", label: "Bị chặn" },
  { key: "executing,approved,scheduled", label: "Đang thực thi" },
  { key: "verified,partial,failed", label: "Đã thực thi" },
  { key: "rejected,expired,cancelled", label: "Đã đóng" }
];

export default function RecommendationsPage() {
  const router = useRouter();
  const toast = useToast();
  const { can } = useSession();
  const [f, setF] = useUrlState({ state: "awaiting_approval", provider: "", priority: "", sort: "" });
  const state = useApi<ListData>(`/recommendations${qs({ state: f.state, provider: f.provider, priority: f.priority, sort: f.sort })}`);
  const [selected, setSelected] = React.useState<string[]>([]);
  const [confirm, setConfirm] = React.useState(false);
  React.useEffect(() => setSelected([]), [f.state, f.provider, f.priority]);
  const batch = useAction(async (key: string, items: RecItem[]) => {
    const r = await api.post<{ results: { proposal_id: string; ok: boolean; message_vi?: string }[]; approved: number; failed: number }>("/approvals/batch", { items: items.map((i) => ({ proposal_id: i.id, payload_hash: i.payload_hash })) }, key);
    return r.data;
  });
  const items = state.data?.items ?? [];
  const sel = items.filter((i) => selected.includes(i.id));
  const selDelta = sel.reduce((a, i) => a + BigInt(i.estimated_budget_delta_minor ?? 0), 0n);

  const cols: Column<RecItem>[] = [
    { key: "title", header: "Đề xuất", sticky: true, cell: (r) => (
      <div className="min-w-[260px]">
        <Link href={`/recommendations/${r.id}`} onClick={(e) => e.stopPropagation()} className="font-semibold text-navy hover:text-primary">{r.title}</Link>
        <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted"><PlatformIcon provider={r.provider} size={14} /> {r.kind_label} · {r.target_name ?? r.target_id}</p>
      </div>
    ) },
    { key: "priority_rank", header: "Ưu tiên", sortable: true, cell: (r) => <StatusBadge tone={PRIORITY[r.priority].tone}>{PRIORITY[r.priority].label}</StatusBadge> },
    { key: "change", header: "Trước → sau", cell: (r) => { const c = describeChange(r); return <span className="whitespace-nowrap text-sm">{c.before} → <b className="text-primary">{c.after}</b>{r.delta_pct !== null ? <span className="ml-1 text-xs text-muted">({r.delta_pct > 0 ? "+" : ""}{percent(r.delta_pct)})</span> : null}</span>; } },
    { key: "estimated_budget_delta_minor", header: "Tác động/ngày", align: "right", sortable: true, cell: (r) => (BigInt(r.estimated_budget_delta_minor) === 0n ? "0" : `${BigInt(r.estimated_budget_delta_minor) > 0n ? "+" : ""}${money(r.estimated_budget_delta_minor)}`) },
    { key: "reason", header: "Căn cứ", hideable: true, cell: (r) => <span className="line-clamp-2 max-w-[320px] text-xs text-muted">{r.blocked_reason ?? r.reason}</span> },
    { key: "confidence", header: "Độ tin cậy", hideable: true, cell: (r) => <span className="text-xs">{r.confidence?.level ?? "Chưa đánh giá"}</span> },
    { key: "state", header: "Trạng thái", cell: (r) => <StatusBadge tone={stateTone(r.state)}>{r.state_label}</StatusBadge> },
    { key: "expires_at", header: "Hết hạn", sortable: true, hideable: true, cell: (r) => <span className="text-xs">{dateTime(r.expires_at)}</span> }
  ];

  return (
    <>
      <PageHeader title="Đề xuất & duyệt" subtitle="Mọi thay đổi tiền hoặc trạng thái chỉ thực thi sau khi được duyệt, qua một cổng kiểm tra duy nhất." actions={
        <Button variant="primary" icon={<CheckCheck className="h-4 w-4" />} disabledReason={!can("recommendation.approve") ? "Bạn không có quyền duyệt" : f.state !== "awaiting_approval" ? "Chỉ duyệt hàng loạt ở tab Chờ duyệt" : selected.length === 0 ? "Chọn ít nhất một đề xuất" : null} onClick={() => setConfirm(true)}>
          Duyệt {selected.length ? `${selected.length} đề xuất` : "đã chọn"}
        </Button>
      } />
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <Tabs tabs={TABS.map((t) => ({ key: t.key, label: t.label, badge: state.data ? <span className="rounded-full bg-subtle px-1.5 text-xs text-muted">{t.key.split(",").reduce((a, k) => a + (state.data!.counts[k] ?? 0), 0)}</span> : null }))} value={f.state} onChange={(v) => setF({ state: v })} />
        <div className="flex flex-wrap items-center gap-2">
          <Filter className="h-4 w-4 text-muted" aria-hidden />
          <label className="sr-only" htmlFor="flt-provider">Nền tảng</label>
          <Select id="flt-provider" className="w-36" value={f.provider} onChange={(e) => setF({ provider: e.target.value })}>
            <option value="">Mọi nền tảng</option><option value="meta">Meta</option><option value="tiktok">TikTok</option><option value="google">Google</option>
          </Select>
          <label className="sr-only" htmlFor="flt-priority">Ưu tiên</label>
          <Select id="flt-priority" className="w-36" value={f.priority} onChange={(e) => setF({ priority: e.target.value })}>
            <option value="">Mọi mức ưu tiên</option><option value="high">Cao</option><option value="medium">Trung bình</option><option value="low">Thấp</option>
          </Select>
        </div>
      </div>
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <div className="mt-3 grid grid-cols-1 gap-5 xl:grid-cols-4">
        <div className="xl:col-span-3">
          <ApiState state={state}>
            {(d) => (
              <DataTable
                columns={cols}
                rows={d.items}
                rowKey={(r) => r.id}
                selectable={f.state === "awaiting_approval" && d.can_approve}
                selected={selected}
                onSelectedChange={setSelected}
                sort={f.sort}
                onSortChange={(s) => setF({ sort: s })}
                onRowClick={(r) => router.push(`/recommendations/${r.id}`)}
                footer={{ total: d.items.length, source: "Gateway đề xuất", asOf: state.meta?.data_as_of ? dateTime(state.meta.data_as_of) : null }}
                empty={<div className="py-6 text-center text-sm text-muted">Không có đề xuất trong trạng thái này.</div>}
                mobileCard={(r) => {
                  const c = describeChange(r);
                  return (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2"><PlatformIcon provider={r.provider} withLabel /><StatusBadge tone={stateTone(r.state)}>{r.state_label}</StatusBadge></div>
                      <p className="font-semibold text-navy">{r.title}</p>
                      <p className="text-sm">{c.before} → <b className="text-primary">{c.after}</b></p>
                    </div>
                  );
                }}
              />
            )}
          </ApiState>
        </div>
        <div className="space-y-4">
          <Card title="Tổng tác động chờ duyệt" icon={<ShieldCheck className="h-5 w-5" />}>
            <p className="text-2xl font-bold text-navy">{state.data ? `+${money(state.data.awaiting_total_daily_delta_minor)}/ngày` : "..."}</p>
            <p className="mt-1 text-xs text-muted">Tổng thay đổi ngân sách ngày nếu duyệt tất cả. Không đồng nghĩa chi thêm cố định cả tháng.</p>
            {selected.length ? <p className="mt-3 text-sm">Đã chọn {selected.length}: <b>{selDelta >= 0n ? "+" : ""}{money(selDelta.toString())}/ngày</b></p> : null}
          </Card>
          <Notice tone="info" title="Không thực thi trước khi duyệt">
            Duyệt gắn với mã nội dung (payload hash). Nếu đề xuất bị sửa sau khi duyệt, phê duyệt cũ mất hiệu lực. Lệnh chỉ hiện &quot;Đã xác minh&quot; sau khi đối soát với nền tảng.
          </Notice>
        </div>
      </div>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title={`Duyệt ${sel.length} đề xuất`}
        confirmLabel="Duyệt các đề xuất này"
        loading={batch.pending}
        description={
          <div className="space-y-3">
            <p>Mỗi đề xuất được kiểm tra lại riêng (hạn, cấu hình, capability, chính sách, ngân sách). Đề xuất không đạt sẽ bị bỏ qua và báo lý do.</p>
            <ul className="max-h-60 space-y-2 overflow-y-auto">
              {sel.map((i) => { const c = describeChange(i); return <li key={i.id} className="rounded border border-border p-2 text-xs"><b className="text-navy">{i.title}</b><ApprovalDiff before={c.before} after={c.after} /></li>; })}
            </ul>
            <p className="font-semibold">Tổng thay đổi ngân sách ngày: {selDelta >= 0n ? "+" : ""}{money(selDelta.toString())}</p>
          </div>
        }
        onConfirm={async () => {
          const r = await batch.run(sel);
          setConfirm(false);
          if (r) {
            toast.push({ tone: r.failed ? "warning" : "success", title: `Đã gửi duyệt ${r.approved}/${r.approved + r.failed} đề xuất`, detail: r.failed ? r.results.filter((x) => !x.ok).map((x) => x.message_vi).join("; ") : "Lệnh đang trong hàng đợi, chưa phải đã áp dụng." });
            setSelected([]);
            state.reload();
          } else if (batch.error) toast.push({ tone: "danger", title: batch.error.message });
        }}
      />
    </>
  );
}
