"use client";
/**
 * S32 Báo cáo điều hành trên di động (UI_32). Bottom nav Tổng quan / Cảnh báo / Duyệt / AI, vùng chạm ≥ 44px.
 * Cùng quyền và cơ sở dữ liệu với desktop; phải mở bằng chứng trước khi duyệt; không che nút huỷ; 390px không tràn ngang.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, Bell, Bot, ChevronRight, CircleCheckBig, Filter, Home, Monitor, Sparkles, X } from "lucide-react";
import { ApprovalDiff, Button, CheckList, LineChart, Notice, PlatformIcon, StatusBadge, ToastProvider, useToast, cn } from "@taki/design-system";
import { SessionProvider, useSession } from "@/lib/session";
import { api, useAction, useApi, ApiError } from "@/lib/api";
import { dateTime, money, number, percent, shortDate, signedPercent } from "@/lib/format";
import { ApiState } from "@/components/page";
import { describeChange, stateTone, type RecItem } from "@/components/recs";

type Tab = "overview" | "alerts" | "approvals" | "ai";

interface Overview {
  period: { label: string; start: string; end: string };
  can_view_revenue: boolean;
  kpis: { key: string; name: string; value: string | number | null; change: number | null; tone: string }[];
  trend: { date: string; spend_minor: string; revenue_net_minor: string | null }[];
  channels: { provider: string; spend_minor: string; revenue_internal_minor: string | null; new_customers: number | null }[];
  priorities: { id: string; title: string; reason: string; provider: string; state: string; blocked_reason: string | null }[];
  alerts: { open_by_severity: Record<string, number>; pending_approvals: number };
  goal: null | { progress: number | null; revenue_target_minor: string; revenue_current_minor: string };
}
interface AlertItem { id: string; title: string; summary: string; severity: string; state: string; count: number; last_seen: string }

function MobileInner() {
  const { session, can } = useSession();
  const [tab, setTab] = React.useState<Tab>("overview");
  React.useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("tab") as Tab | null;
    if (t && ["overview", "alerts", "approvals", "ai"].includes(t)) setTab(t);
  }, []);
  const go = (t: Tab) => {
    setTab(t);
    window.history.replaceState(null, "", `/mobile/overview?tab=${t}`);
    window.scrollTo({ top: 0 });
  };
  if (!session) return <p className="p-6 text-center text-muted" role="status">Đang tải phiên làm việc...</p>;
  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col bg-bg">
      <header data-taki-chrome="topbar" className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-border bg-surface px-4">
        <Link href="/mobile/overview" className="flex items-center gap-2" aria-label="TAKI ADS AI OS">
          <span className="flex h-8 w-8 items-center justify-center rounded-md bg-primary font-black text-white">T</span>
          <span className="font-extrabold text-navy">TAKI ADS AI OS</span>
        </Link>
        <div className="flex items-center gap-1">
          <Link href="/overview" className="flex h-11 w-11 items-center justify-center rounded-md hover:bg-subtle" aria-label="Mở giao diện máy tính"><Monitor className="h-5 w-5 text-navy" /></Link>
          <button type="button" onClick={() => go("alerts")} className="flex h-11 w-11 items-center justify-center rounded-md hover:bg-subtle" aria-label="Cảnh báo"><Bell className="h-5 w-5 text-navy" /></button>
        </div>
      </header>
      <main id="main" data-taki-mobile-main="" className="flex-1 px-4 pb-24 pt-4">
        <p className="text-xs text-muted">{session.current?.tenant.name} · {session.current?.role_labels.join(", ")} · Dữ liệu minh hoạ</p>
        {tab === "overview" ? <OverviewTab go={go} /> : tab === "alerts" ? <AlertsTab /> : tab === "approvals" ? <ApprovalsTab canApprove={can("recommendation.approve")} /> : <AiTab />}
      </main>
      <nav data-taki-chrome="bottombar" aria-label="Điều hướng di động" className="fixed bottom-0 left-1/2 z-30 flex w-full max-w-md -translate-x-1/2 border-t border-border bg-surface">
        {([
          ["overview", "Tổng quan", Home],
          ["alerts", "Cảnh báo", AlertTriangle],
          ["approvals", "Duyệt", CircleCheckBig],
          ["ai", "AI", Bot]
        ] as const).map(([k, label, Ico]) => (
          <button key={k} type="button" onClick={() => go(k)} aria-current={tab === k ? "page" : undefined} className={cn("flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 text-xs font-semibold", tab === k ? "text-primary" : "text-muted")}>
            <Ico className="h-5 w-5" aria-hidden />
            {label}
          </button>
        ))}
      </nav>
    </div>
  );
}

function OverviewTab({ go }: { go: (t: Tab) => void }) {
  const state = useApi<Overview>("/overview");
  return (
    <ApiState state={state}>
      {(d) => (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-xl font-extrabold text-navy">Báo cáo điều hành</h1>
              <p className="text-xs text-muted">{d.period.label} · tính đến {dateTime(state.meta?.data_as_of)}</p>
            </div>
            <Link href="/overview" className="inline-flex h-11 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-semibold text-white"><Filter className="h-4 w-4" />Lọc</Link>
          </div>
          {state.meta?.partial ? <Notice tone="warning">Dữ liệu một phần: {state.meta.warnings.join("; ")}</Notice> : null}
          <div className="grid grid-cols-2 gap-3">
            {d.kpis.map((k) => (
              <div key={k.key} className="rounded-lg border border-border bg-surface p-3">
                <p className="text-xs text-muted">{k.key === "spend" ? "Chi tiêu" : k.name}</p>
                <p className="mt-0.5 text-lg font-bold text-navy tabular-nums">{k.value === null ? "N/A" : typeof k.value === "number" ? number(k.value) : money(k.value)}</p>
                {k.change !== null && k.value !== null ? <p className={cn("text-xs font-semibold", k.tone === "good" ? "text-success" : k.tone === "bad" ? "text-danger" : "text-muted")}>{signedPercent(k.change)} so tháng trước</p> : null}
              </div>
            ))}
          </div>
          <section className="rounded-lg border border-border bg-surface p-3">
            <h2 className="mb-1 font-bold text-navy">Doanh thu theo ngày</h2>
            <LineChart height={200} labels={d.trend.map((t) => shortDate(t.date))} yFormat={(v) => (v / 1_000_000).toLocaleString("vi-VN", { maximumFractionDigits: 0 })} yLabel="Triệu đồng" series={[...(d.can_view_revenue ? [{ key: "r", label: "Doanh thu", color: "#0176D3", values: d.trend.map((t) => (t.revenue_net_minor === null ? null : Number(t.revenue_net_minor))) }] : []), { key: "s", label: "Chi tiêu", color: "#14B8C4", values: d.trend.map((t) => Number(t.spend_minor)) }]} summary={`Doanh thu và chi tiêu theo ngày ${d.period.label}`} />
          </section>
          <section className="rounded-lg border border-border bg-surface p-3">
            <h2 className="mb-2 font-bold text-navy">Cơ cấu theo kênh (phân bổ nội bộ)</h2>
            <ul className="space-y-2 text-sm">
              {d.channels.map((c) => (
                <li key={c.provider} className="flex items-center justify-between gap-2">
                  <PlatformIcon provider={c.provider} withLabel />
                  <span className="text-right tabular-nums">{d.can_view_revenue ? money(c.revenue_internal_minor) : "Ẩn"}<span className="block text-xs text-muted">chi {money(c.spend_minor)}</span></span>
                </li>
              ))}
            </ul>
          </section>
          {[
            { k: "alerts" as Tab, label: "Cảnh báo", badge: `${Object.values(d.alerts.open_by_severity).reduce((a, b) => a + b, 0)} đang mở`, Ico: AlertTriangle, tone: "text-danger" },
            { k: "ai" as Tab, label: "Đề xuất AI", badge: `${d.priorities.length} ưu tiên`, Ico: Sparkles, tone: "text-ai" },
            { k: "approvals" as Tab, label: "Duyệt theo quyền", badge: `${d.alerts.pending_approvals} chờ duyệt`, Ico: CircleCheckBig, tone: "text-primary" }
          ].map((r) => (
            <button key={r.k} type="button" onClick={() => go(r.k)} className="flex min-h-[52px] w-full items-center gap-3 rounded-lg border border-border bg-surface px-4 text-left">
              <r.Ico className={cn("h-5 w-5", r.tone)} aria-hidden />
              <span className="flex-1 font-semibold text-navy">{r.label}</span>
              <span className="rounded-full bg-subtle px-2 py-0.5 text-xs font-semibold text-muted">{r.badge}</span>
              <ChevronRight className="h-4 w-4 text-muted" aria-hidden />
            </button>
          ))}
        </div>
      )}
    </ApiState>
  );
}

function AlertsTab() {
  const state = useApi<{ items: AlertItem[] }>("/alerts?state=open,acknowledged,investigating");
  return (
    <div className="space-y-3">
      <h1 className="text-xl font-extrabold text-navy">Cảnh báo</h1>
      <ApiState state={state}>
        {(d) => d.items.length ? (
          <ul className="space-y-2">
            {d.items.map((a) => (
              <li key={a.id}>
                <Link href={`/alerts?id=${a.id}`} className="block rounded-lg border border-border bg-surface p-3">
                  <div className="flex items-center justify-between gap-2">
                    <StatusBadge tone={a.severity === "P1" ? "danger" : a.severity === "P2" ? "warning" : "neutral"}>{a.severity}</StatusBadge>
                    <span className="text-xs text-muted">{dateTime(a.last_seen)}{a.count > 1 ? ` · lặp ${a.count} lần` : ""}</span>
                  </div>
                  <p className="mt-1.5 font-semibold text-navy">{a.title}</p>
                  <p className="mt-0.5 text-sm text-muted">{a.summary}</p>
                  <span className="mt-2 inline-flex min-h-[44px] items-center gap-1 text-sm font-semibold text-primary">Xem bằng chứng <ChevronRight className="h-4 w-4" /></span>
                </Link>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">Không có cảnh báo đang mở.</p>}
      </ApiState>
    </div>
  );
}

interface Detail extends RecItem {
  checks: { label: string; ok: boolean; detail: string }[];
  evidence: { metrics?: { key: string; value?: number; value_minor?: string; window?: string; source?: string }[] };
  can_approve_reason: string | null;
  change_note_vi: string | null;
  rollback_note_vi: string;
}

function ApprovalsTab({ canApprove }: { canApprove: boolean }) {
  const toast = useToast();
  const state = useApi<{ items: RecItem[] }>("/recommendations?state=awaiting_approval");
  const [openId, setOpenId] = React.useState<string | null>(null);
  const detail = useApi<Detail>(openId ? `/recommendations/${openId}` : null);
  const [seen, setSeen] = React.useState<Record<string, boolean>>({});
  const approve = useAction(async (key: string, d: Detail) => (await api.post("/approvals", { proposal_id: d.id, decision: "approve", payload_hash: d.payload_hash }, key)).data);
  React.useEffect(() => {
    if (detail.data) setSeen((s) => ({ ...s, [detail.data!.id]: true }));
  }, [detail.data]);
  return (
    <div className="space-y-3">
      <h1 className="text-xl font-extrabold text-navy">Duyệt theo quyền</h1>
      {!canApprove ? <Notice tone="info">Bạn có thể xem đề xuất nhưng không có quyền duyệt.</Notice> : null}
      <ApiState state={state}>
        {(d) => d.items.length ? (
          <ul className="space-y-2">
            {d.items.map((r) => {
              const c = describeChange(r);
              return (
                <li key={r.id} className="rounded-lg border border-border bg-surface p-3">
                  <div className="flex items-center justify-between gap-2"><PlatformIcon provider={r.provider} withLabel /><StatusBadge tone={stateTone(r.state)}>{r.state_label}</StatusBadge></div>
                  <p className="mt-1.5 font-semibold text-navy">{r.title}</p>
                  <p className="mt-1 text-sm">{c.before} → <b className="text-primary">{c.after}</b></p>
                  <Button className="mt-2 min-h-[44px] w-full" onClick={() => setOpenId(r.id)}>Xem bằng chứng và duyệt</Button>
                </li>
              );
            })}
          </ul>
        ) : <p className="text-sm text-muted">Không có đề xuất chờ duyệt.</p>}
      </ApiState>
      {openId ? (
        <div className="fixed inset-0 z-50 flex items-end bg-navy/40" role="dialog" aria-modal="true" aria-label="Bằng chứng đề xuất">
          <div className="mx-auto max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-surface p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-lg font-bold text-navy">Bằng chứng trước khi duyệt</h2>
              <button type="button" onClick={() => setOpenId(null)} className="flex h-11 w-11 items-center justify-center rounded-md hover:bg-subtle" aria-label="Đóng"><X className="h-5 w-5" /></button>
            </div>
            <ApiState state={detail}>
              {(x) => {
                const c = describeChange(x);
                const reason = x.can_approve_reason ?? (!seen[x.id] ? "Xem bằng chứng trước khi duyệt" : null);
                return (
                  <div className="space-y-4">
                    <p className="font-semibold text-navy">{x.title}</p>
                    <ApprovalDiff before={c.before} after={c.after} delta={x.delta_pct !== null ? <span className="font-bold">{x.delta_pct > 0 ? "+" : ""}{percent(x.delta_pct)}</span> : undefined} note={x.change_note_vi ?? undefined} />
                    <div>
                      <p className="mb-2 text-sm font-semibold text-navy">Căn cứ</p>
                      <ul className="space-y-1 text-sm">
                        {(x.evidence.metrics ?? []).map((m) => <li key={m.key} className="flex justify-between gap-2"><span className="text-muted">{m.key}{m.window ? ` (${m.window})` : ""}</span><b>{m.value_minor ? money(m.value_minor) : m.value}</b></li>)}
                      </ul>
                    </div>
                    <div>
                      <p className="mb-2 text-sm font-semibold text-navy">Kiểm tra</p>
                      <CheckList items={x.checks.map((ch) => ({ label: ch.label, ok: ch.ok, detail: ch.detail }))} />
                    </div>
                    <p className="text-xs text-muted">{x.rollback_note_vi}</p>
                    <div className="sticky bottom-0 flex gap-2 bg-surface pt-2">
                      <Button className="min-h-[48px] flex-1" onClick={() => setOpenId(null)}>Huỷ</Button>
                      <Button variant="primary" className="min-h-[48px] flex-1" loading={approve.pending} disabledReason={canApprove ? reason : "Bạn không có quyền duyệt"} onClick={async () => {
                        const r = await approve.run(x);
                        if (r) {
                          toast.push({ tone: "info", title: "Đã duyệt, lệnh đang trong hàng đợi", detail: "Chưa phải đã áp dụng. Trạng thái cập nhật khi nền tảng xác minh." });
                          setOpenId(null);
                          state.reload();
                        } else if (approve.error) toast.push({ tone: "danger", title: (approve.error as ApiError).message });
                      }}>Duyệt thay đổi</Button>
                    </div>
                  </div>
                );
              }}
            </ApiState>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function AiTab() {
  const state = useApi<Overview>("/overview");
  return (
    <div className="space-y-3">
      <h1 className="text-xl font-extrabold text-navy">Đề xuất AI</h1>
      <p className="text-sm text-muted">Đề xuất chỉ thực thi sau khi được duyệt theo quyền.</p>
      <ApiState state={state}>
        {(d) => (
          <ul className="space-y-2">
            {d.priorities.map((p) => (
              <li key={p.id}>
                <Link href={`/recommendations/${p.id}`} className="flex min-h-[56px] items-start gap-3 rounded-lg border border-border bg-surface p-3">
                  <PlatformIcon provider={p.provider} size={18} />
                  <span className="flex-1"><span className="block font-semibold text-navy">{p.title}</span><span className="block text-xs text-muted">{p.blocked_reason ?? p.reason}</span></span>
                  <ChevronRight className="mt-1 h-4 w-4 text-muted" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </ApiState>
      <Link href="/assistant" className="flex min-h-[48px] items-center justify-center gap-2 rounded-md bg-primary font-semibold text-white"><Bot className="h-5 w-5" />Hỏi trợ lý AI</Link>
    </div>
  );
}

export default function MobileOverviewPage() {
  return (
    <SessionProvider>
      <ToastProvider>
        <MobileInner />
      </ToastProvider>
    </SessionProvider>
  );
}
