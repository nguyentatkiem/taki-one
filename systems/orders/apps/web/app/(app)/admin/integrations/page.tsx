"use client";
/**
 * M32 Kết nối và nhật ký hệ thống: CRM, Workspace, People, ngân hàng/cổng thu, ký, hoá đơn/kế toán, LMS với trạng thái thật
 * ("Chưa kết nối" + mô phỏng), mapping, lần kiểm tra/lỗi cuối; lời gọi gần đây; inbox webhook (đã che); outbox chưa phát/dead-letter
 * có owner và phát lại (quyền + idempotency); nhật ký audit bất biến. Token chỉ là tên tham chiếu kho bí mật, không hiển thị giá trị.
 */
import * as React from "react";
import { PlugZap, RefreshCw, RotateCw, Search } from "lucide-react";
import { Button, Card, ConfirmDialog, DataTable, Field, Input, Notice, Select, StatusBadge, Tabs, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, NoteBox, PersonLabel, TimeText, type MemberLite } from "@/components/common";
import { AdminTabs } from "@/components/g6-ui";
import { api, newIdempotencyKey, qs, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy, timeOf } from "@/lib/format";

interface Integration { id: string; kind: string; kind_label: string; name: string; status: string; status_label: string; status_tone: "neutral" | "pending" | "success" | "warning" | "danger"; mapping_label: string; provider_name: string | null; secret_ref: string | null; secret_note: string; sandbox_enabled: boolean; mode_label: string; capabilities: Record<string, unknown>; simulate: Record<string, string>; last_sync_at: string | null; last_error: string | null; owner: MemberLite | null; note: string | null; last_call: { operation: string; outcome: string; at: string } | null; webhook_backlog: number }
interface OutboxRow { id: string; type: string; aggregate: string; aggregate_version: number; attempts: number; last_error: string | null; next_attempt_at: string | null; dead_at: string | null; occurred_at: string; owners: string[]; state: string; published_at?: string }
interface Data {
  integrations: Integration[];
  connector_calls: { id: string; connector: string; operation: string; request_key: string; object_type: string; object_id: string; outcome: string; external_id: string | null; error: string | null; created_at: string; actor: MemberLite | null }[];
  webhook_inbox: { id: string; provider: string; event_id: string; event_type: string; merchant_account: string | null; signature_ok: boolean; status: string; outcome: string | null; error: string | null; attempts: number; received_at: string }[];
  outbox_pending: OutboxRow[];
  outbox_recent: OutboxRow[];
  dead_letters: { id: string; source: string; error_class: string; operator_note: string | null; resolved_at: string | null; created_at: string }[];
  outbox_stats: { pending: number; dead: number; published: number };
  consumers: { name: string; types: string[] }[];
  can: { check: boolean; replay: boolean; simulate: boolean; audit: boolean };
  notes: string[];
}
interface AuditRow { id: string; actor_name: string | null; actor_type: string; action: string; object_type: string; object_id: string; summary: string; reason: string | null; outcome: string; occurred_at: string }

const OUTCOME_TONE: Record<string, "success" | "warning" | "danger" | "info" | "neutral"> = { ok: "success", timeout: "warning", error: "danger", lookup_found: "info", lookup_not_found: "neutral", processed: "success", received: "info", rejected: "danger", failed: "danger", dead: "danger" };
const OPERATIONS = ["health_check", "create_envelope", "refund", "issue_invoice", "send_fulfillment", "query_transaction"];
const MODES = [
  { key: "ok", label: "Bình thường" },
  { key: "timeout_after_commit", label: "Timeout sau khi bên ngoài đã xử lý (1 lần)" },
  { key: "timeout_before_commit", label: "Timeout trước khi bên ngoài nhận (1 lần)" },
  { key: "error", label: "Lỗi nhà cung cấp (1 lần)" },
  { key: "timeout_after_commit_always", label: "Timeout sau xử lý (luôn)" },
  { key: "error_always", label: "Lỗi (luôn)" }
];

export default function IntegrationsPage() {
  const toast = useToast();
  const { can } = useSession();
  const state = useApi<Data>("/admin/integrations", { pollMs: 30000 });
  const [tab, setTab] = React.useState<"outbox" | "calls" | "inbox" | "audit">("outbox");
  const [replay, setReplay] = React.useState<OutboxRow | null>(null);
  const [checking, setChecking] = React.useState<string | null>(null);
  const [sim, setSim] = React.useState({ kind: "esign", operation: "create_envelope", mode: "timeout_after_commit" });
  const [af, setAf] = React.useState({ object_type: "", action: "", outcome: "", cursor: "" });
  const audit = useApi<AuditRow[]>(can("audit.read") && tab === "audit" ? `/admin/audit${qs({ object_type: af.object_type || null, action: af.action || null, outcome: af.outcome || null, cursor: af.cursor || null, limit: 30 })}` : null);
  useRealtime(["integration.updated", "resync"], () => state.reload());
  const doReplay = useAction(async (key: string, reason: string) => api.post(`/admin/outbox/${replay!.id}/replay`, { reason }, key));
  const doSim = useAction(async (key: string) => api.post(`/integrations/${sim.kind}/simulate`, { operation: sim.operation, mode: sim.mode }, key));
  const check = async (kinds: string[]) => {
    for (const k of kinds) {
      setChecking(k);
      try {
        const r = await api.post<{ outcome: string; message: string }>(`/admin/integrations/${k}/check`, {}, newIdempotencyKey("chk"));
        toast.push({ tone: r.data.outcome === "ok" ? "success" : "warning", title: `${k}: ${r.data.message}` });
      } catch (e) {
        toast.push({ tone: "danger", title: (e as Error).message });
      }
    }
    setChecking(null);
    state.reload();
  };
  const outboxCols: Column<OutboxRow>[] = [
    { key: "type", header: "Sự kiện", cell: (e) => <span><span className="block font-semibold text-navy">{e.type}</span><span className="block text-xs text-muted">{e.aggregate} · v{e.aggregate_version}</span></span> },
    { key: "state", header: "Trạng thái", cell: (e) => <StatusBadge tone={e.state === "dead" ? "danger" : e.state === "retrying" ? "warning" : e.published_at ? "success" : "pending"}>{e.state === "dead" ? "Dead-letter" : e.state === "retrying" ? `Thử lại lần ${e.attempts}` : e.published_at ? "Đã phát" : "Chờ phát"}</StatusBadge> },
    { key: "owners", header: "Owner (consumer)", cell: (e) => <span className="text-xs">{e.owners.join(", ") || "Chưa có consumer"}</span> },
    { key: "err", header: "Lỗi cuối / lần tới", hideable: true, cell: (e) => <span className="text-xs">{e.last_error ?? "Không có"}{e.next_attempt_at ? <span className="block text-muted">Thử lại {timeOf(e.next_attempt_at)} {dmy(e.next_attempt_at)}</span> : null}</span> },
    { key: "at", header: "Phát sinh", hideable: true, cell: (e) => <TimeText iso={e.occurred_at} /> },
    { key: "act", header: "", cell: (e) => <Button size="sm" variant="ghost" icon={<RotateCw className="h-4 w-4" />} disabledReason={state.data?.can.replay ? null : "Cần quyền quản trị kết nối"} onClick={() => setReplay(e)}>Phát lại</Button> }
  ];
  return (
    <>
      <PageHeader code="M32" title="Kết nối và nhật ký hệ thống" subtitle="CRM · Phạm vi được cấp quyền" actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[260px]" icon={<PlugZap className="h-4 w-4" />} loading={Boolean(checking)} disabledReason={state.data && !state.data.can.check ? "Cần quyền quản trị kết nối" : null} onClick={() => state.data && check(state.data.integrations.map((i) => i.kind))}>Kiểm tra kết nối</Button>} />
      <AdminTabs />
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-6">
            <Card title="Connector và trạng thái đồng bộ">
              <div className="hidden overflow-x-auto lg:block">
                <table className="w-full text-left text-sm">
                  <caption className="sr-only">Danh sách kết nối</caption>
                  <thead><tr className="bg-table-head text-muted">{["Kết nối", "Cấu hình đề xuất", "Trạng thái", "Kiểm tra / lỗi cuối", "Bí mật", "Phụ trách", ""].map((h) => <th key={h} scope="col" className="px-3 py-3 font-semibold">{h}</th>)}</tr></thead>
                  <tbody className="divide-y divide-border">
                    {d.integrations.map((i) => (
                      <tr key={i.id}>
                        <td className="px-3 py-4 align-top"><span className="block font-bold text-navy">{i.kind_label}</span><span className="block text-xs text-muted">{i.name}</span></td>
                        <td className="px-3 py-4 align-top"><span className="block">{i.mapping_label}</span><span className="block text-xs text-muted">{i.provider_name ?? "Chưa chọn nhà cung cấp"}</span></td>
                        <td className="px-3 py-4 align-top"><StatusBadge tone={i.status_tone}>{i.status_label}</StatusBadge><span className="mt-1 block text-xs text-muted">{i.mode_label}</span>{i.webhook_backlog ? <span className="mt-1 block text-xs text-warning">{i.webhook_backlog} webhook chờ xử lý</span> : null}</td>
                        <td className="px-3 py-4 align-top text-xs">{i.last_sync_at ? <span className="block">Kiểm tra cuối <TimeText iso={i.last_sync_at} /></span> : <span className="block text-muted">Chưa từng kiểm tra</span>}{i.last_error ? <span className="block text-danger">{i.last_error}</span> : null}{i.last_call ? <span className="block text-muted">Gọi gần nhất: {i.last_call.operation} · {i.last_call.outcome}</span> : null}</td>
                        <td className="px-3 py-4 align-top text-xs"><span className="block font-mono">{i.secret_ref ?? "Chưa có"}</span><span className="block text-muted">{i.secret_note}</span></td>
                        <td className="px-3 py-4 align-top">{i.owner ? <PersonLabel member={i.owner} size={24} /> : <span className="text-muted">Chưa gán</span>}</td>
                        <td className="px-3 py-4 align-top"><Button size="sm" icon={<RefreshCw className="h-4 w-4" />} loading={checking === i.kind} disabledReason={d.can.check ? null : "Cần quyền quản trị kết nối"} onClick={() => check([i.kind])}>Kiểm tra</Button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ul className="space-y-2 lg:hidden">
                {d.integrations.map((i) => (
                  <li key={i.id} className="rounded-lg border border-border p-3">
                    <div className="flex items-start justify-between gap-2"><span><span className="block text-base font-bold text-navy">{i.kind_label}</span><span className="block text-sm text-muted">{i.mapping_label}</span></span><StatusBadge tone={i.status_tone}>{i.status_label}</StatusBadge></div>
                    <p className="mt-1 text-sm text-muted">{i.mode_label}{i.last_sync_at ? ` · kiểm tra ${dmy(i.last_sync_at)} ${timeOf(i.last_sync_at)}` : ""}</p>
                    {i.last_error ? <p className="text-sm text-danger">{i.last_error}</p> : null}
                    <Button size="sm" className="mt-2" loading={checking === i.kind} disabledReason={d.can.check ? null : "Cần quyền quản trị kết nối"} onClick={() => check([i.kind])}>Kiểm tra</Button>
                  </li>
                ))}
              </ul>
              <div className="mt-5"><NoteBox>Các kết nối đang ở bước thiết kế. Chọn dịch vụ, hoàn tất cấu hình và kiểm tra trước khi đưa vào sử dụng. {d.notes.join(" ")}</NoteBox></div>
            </Card>

            {d.can.simulate ? (
              <Card title="Mô phỏng sự cố kết nối (chỉ bản demo)" subtitle="Đặt chế độ cho lần gọi kế tiếp để thử Unknown, tra soát và thử lại an toàn">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1.4fr_auto] lg:items-end">
                  <Field label="Kết nối" htmlFor="sim-kind"><Select id="sim-kind" value={sim.kind} onChange={(e) => setSim({ ...sim, kind: e.target.value })}>{d.integrations.map((i) => <option key={i.kind} value={i.kind}>{i.kind_label}</option>)}</Select></Field>
                  <Field label="Thao tác" htmlFor="sim-op"><Select id="sim-op" value={sim.operation} onChange={(e) => setSim({ ...sim, operation: e.target.value })}>{OPERATIONS.map((o) => <option key={o} value={o}>{o}</option>)}</Select></Field>
                  <Field label="Chế độ" htmlFor="sim-mode"><Select id="sim-mode" value={sim.mode} onChange={(e) => setSim({ ...sim, mode: e.target.value })}>{MODES.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}</Select></Field>
                  <Button loading={doSim.pending} onClick={async () => { if (await doSim.run()) { toast.push({ tone: "info", title: "Đã đặt chế độ mô phỏng", detail: `${sim.kind}.${sim.operation} = ${sim.mode}` }); state.reload(); } }}>Áp dụng</Button>
                </div>
                {d.integrations.some((i) => Object.keys(i.simulate ?? {}).length) ? <p className="mt-3 text-xs text-muted">Đang đặt: {d.integrations.filter((i) => Object.keys(i.simulate ?? {}).length).map((i) => `${i.kind_label} (${Object.entries(i.simulate).map(([k, v]) => `${k}=${v}`).join(", ")})`).join("; ")}</p> : null}
              </Card>
            ) : null}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="rounded-xl border border-border bg-surface p-4 shadow-card"><p className="text-sm text-muted">Outbox chờ phát</p><p className="mt-1 text-2xl font-extrabold text-navy">{d.outbox_stats.pending}</p></div>
              <div className="rounded-xl border border-border bg-surface p-4 shadow-card"><p className="text-sm text-muted">Dead-letter</p><p className={`mt-1 text-2xl font-extrabold ${d.outbox_stats.dead ? "text-danger" : "text-navy"}`}>{d.outbox_stats.dead}</p></div>
              <div className="rounded-xl border border-border bg-surface p-4 shadow-card"><p className="text-sm text-muted">Đã phát</p><p className="mt-1 text-2xl font-extrabold text-navy">{d.outbox_stats.published}</p></div>
            </div>

            <Card>
              <Tabs className="mb-4" value={tab} onChange={setTab} tabs={[{ key: "outbox", label: "Outbox và dead-letter" }, { key: "calls", label: "Lời gọi ra ngoài" }, { key: "inbox", label: "Webhook nhận" }, ...(d.can.audit ? [{ key: "audit" as const, label: "Nhật ký audit" }] : [])]} />
              {tab === "outbox" ? (
                <div className="space-y-5">
                  <DataTable columns={outboxCols} rows={d.outbox_pending} rowKey={(e) => e.id} caption="Outbox chưa phát hoặc dead-letter" empty={<EmptyHint title="Không có sự kiện tồn đọng" description="Mọi sự kiện đã phát tới consumer." />} mobileCard={(e) => <div><p className="font-semibold text-navy">{e.type}</p><p className="text-sm text-muted">{e.aggregate} · {e.state}</p><Button size="sm" className="mt-2" disabledReason={d.can.replay ? null : "Cần quyền quản trị kết nối"} onClick={() => setReplay(e)}>Phát lại</Button></div>} />
                  <div>
                    <p className="mb-2 text-sm font-semibold text-navy">Đã phát gần đây (phát lại an toàn: consumer chống lặp theo inbox)</p>
                    <DataTable columns={outboxCols} rows={d.outbox_recent.map((e) => ({ ...e, attempts: 0, last_error: null, next_attempt_at: null, dead_at: null, state: "published" }))} rowKey={(e) => e.id} caption="Outbox đã phát" dense empty={<p className="text-sm text-muted">Chưa có sự kiện.</p>} />
                  </div>
                  {d.dead_letters.length ? (
                    <div>
                      <p className="mb-2 text-sm font-semibold text-navy">Dead-letter (job, webhook, outbox)</p>
                      <ul className="divide-y divide-border text-sm">{d.dead_letters.map((x) => <li key={x.id} className="py-2"><span className="font-semibold text-navy">{x.source}</span> · {x.error_class} · <TimeText iso={x.created_at} />{x.resolved_at ? <span className="block text-xs text-success">{x.operator_note}</span> : null}</li>)}</ul>
                    </div>
                  ) : null}
                </div>
              ) : tab === "calls" ? (
                <DataTable
                  rows={d.connector_calls}
                  rowKey={(c) => c.id}
                  caption="Lời gọi ra ngoài gần đây"
                  columns={[
                    { key: "op", header: "Kết nối · thao tác", cell: (c) => <span><span className="block font-semibold text-navy">{c.connector} · {c.operation}</span><span className="block font-mono text-xs text-muted">{c.request_key}</span></span> },
                    { key: "obj", header: "Đối tượng", cell: (c) => <span className="text-xs">{c.object_type}:{c.object_id}</span> },
                    { key: "out", header: "Kết quả", cell: (c) => <StatusBadge tone={OUTCOME_TONE[c.outcome] ?? "neutral"}>{c.outcome}</StatusBadge> },
                    { key: "err", header: "Lỗi / mã ngoài", hideable: true, cell: (c) => <span className="text-xs">{c.error ?? c.external_id ?? ""}</span> },
                    { key: "at", header: "Lúc", cell: (c) => <span className="text-xs"><TimeText iso={c.created_at} />{c.actor ? ` · ${c.actor.display_name}` : ""}</span> }
                  ]}
                  empty={<EmptyHint title="Chưa có lời gọi" />}
                />
              ) : tab === "inbox" ? (
                <DataTable
                  rows={d.webhook_inbox}
                  rowKey={(w) => w.id}
                  caption="Webhook nhận gần đây (đã che)"
                  columns={[
                    { key: "p", header: "Nguồn · loại", cell: (w) => <span><span className="block font-semibold text-navy">{w.provider} · {w.event_type}</span><span className="block font-mono text-xs text-muted">{w.event_id}</span></span> },
                    { key: "m", header: "Merchant (che)", cell: (w) => <span className="font-mono text-xs">{w.merchant_account ?? ""}</span> },
                    { key: "sig", header: "Chữ ký", cell: (w) => <StatusBadge tone={w.signature_ok ? "success" : "danger"}>{w.signature_ok ? "Hợp lệ" : "Sai / quá hạn"}</StatusBadge> },
                    { key: "st", header: "Xử lý", cell: (w) => <span><StatusBadge tone={OUTCOME_TONE[w.status] ?? "neutral"}>{w.status}</StatusBadge><span className="block text-xs text-muted">{w.outcome ?? w.error ?? ""}</span></span> },
                    { key: "at", header: "Nhận lúc", cell: (w) => <TimeText iso={w.received_at} /> }
                  ]}
                  empty={<EmptyHint title="Chưa nhận webhook" />}
                />
              ) : (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <Field label="Loại đối tượng" htmlFor="au-ot"><Input id="au-ot" value={af.object_type} onChange={(e) => setAf({ ...af, object_type: e.target.value, cursor: "" })} placeholder="approval_request, export…" /></Field>
                    <Field label="Hành động (tiền tố)" htmlFor="au-ac"><Input id="au-ac" value={af.action} onChange={(e) => setAf({ ...af, action: e.target.value, cursor: "" })} placeholder="approval., role., export." /></Field>
                    <Field label="Kết quả" htmlFor="au-oc"><Select id="au-oc" value={af.outcome} onChange={(e) => setAf({ ...af, outcome: e.target.value, cursor: "" })}><option value="">Tất cả</option><option value="allowed">Cho phép</option><option value="denied">Từ chối</option></Select></Field>
                  </div>
                  <ApiState state={audit}>
                    {(rows) => (
                      <DataTable
                        rows={rows}
                        rowKey={(r) => r.id}
                        caption="Nhật ký audit append-only"
                        columns={[
                          { key: "at", header: "Lúc", cell: (r) => <span className="whitespace-nowrap text-xs"><TimeText iso={r.occurred_at} /></span> },
                          { key: "who", header: "Người / hệ thống", cell: (r) => <span className="text-xs">{r.actor_name ?? r.actor_type}</span> },
                          { key: "act", header: "Hành động", cell: (r) => <span><span className="block font-mono text-xs">{r.action}</span><span className="block text-xs text-muted">{r.object_type}:{r.object_id}</span></span> },
                          { key: "sum", header: "Nội dung", cell: (r) => <span className="text-sm">{r.summary}{r.reason ? <span className="block text-xs text-muted">Lý do: {r.reason}</span> : null}</span> },
                          { key: "oc", header: "Kết quả", cell: (r) => <StatusBadge tone={r.outcome === "denied" ? "danger" : "success"}>{r.outcome === "denied" ? "Từ chối" : "Cho phép"}</StatusBadge> }
                        ]}
                        footer={{ total: audit.page?.total ?? null, nextCursor: audit.page?.next_cursor ?? null, onNext: () => audit.page?.next_cursor && setAf({ ...af, cursor: audit.page.next_cursor }), onPrev: () => setAf({ ...af, cursor: "" }), hasPrev: Boolean(af.cursor), source: "audit_events (append-only)" }}
                        empty={<EmptyHint icon={<Search className="h-5 w-5" />} title="Không có dòng nhật ký khớp bộ lọc" />}
                      />
                    )}
                  </ApiState>
                </div>
              )}
            </Card>
            {!d.can.replay ? <Notice tone="info">Bạn chỉ xem nhật ký. Phát lại và kiểm tra kết nối cần quyền quản trị kết nối.</Notice> : null}
            <MetaBar meta={state.meta} onRefresh={state.reload} />
          </div>
        )}
      </ApiState>
      <ConfirmDialog open={Boolean(replay)} onClose={() => setReplay(null)} title={`Phát lại ${replay?.type ?? ""}`} confirmLabel="Phát lại" requireReason loading={doReplay.pending} description="Bộ phát sẽ gửi lại sự kiện; consumer đã xử lý sự kiện này sẽ bỏ qua theo inbox (không lặp tác dụng). Thao tác có nhật ký." onConfirm={async (reason) => { if (await doReplay.run(reason)) { setReplay(null); toast.push({ tone: "success", title: "Đã xếp phát lại" }); state.reload(); } }} />
    </>
  );
}
