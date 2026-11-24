"use client";
/**
 * M32 · Kết nối và chất lượng dữ liệu. Bảng Nguồn | Dữ liệu | Trạng thái | Lần đồng bộ (CRM, App 05, App 06, Workspace, People/SSO:
 * "Chưa kết nối" hiển thị rõ, không giả thành công), inbox sự kiện nguồn theo trạng thái, sự cố cần theo dõi, cờ runbook
 * (POST /admin/flags/:key: quyền admin.ops + xác thực lại + lý do). Không hiển thị số tiền hay payload nghiệp vụ.
 */
import * as React from "react";
import { Button, Drawer, Notice, Select, Field, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { NoteBox, RiskConfirm, StatusPill, TimeText, useStepUp, VersionConflict } from "@/components/common";
import { AdminTabs, FilterRow, FilterSelect, G6Card, G6Table } from "@/components/g6-ui";
import { api, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useOnline } from "@/lib/realtime";

interface Connector { kind: string; name: string; data: string; purpose: string; direction: string; status: string; status_label: string; real_connection: boolean; sandbox_enabled: boolean; provider_name: string | null; capabilities: string[]; simulate: Record<string, string>; last_success_at: string | null; last_sync_label: string | null; last_error: string | null; owner: { id: string; display_name: string | null } | null; note: string | null }
interface Flag { key: string; label: string; off_effect: string; enabled: boolean | null; configured: boolean; reason: string | null; changed_by: { display_name: string | null } | null; changed_at: string | null }
interface Snapshot {
  connectors: Connector[];
  inbox: { counts: Record<string, number>; labels: Record<string, string>; total: number; last_received_at: string | null; problems: { id: string; event_id: string; event_type: string; aggregate_id: string; aggregate_version: number; status: string; status_label: string; error: string | null; attempts: number; received_at: string }[]; replay_note: string };
  webhooks: { by_status: { provider: string; status: string; n: number }[]; signature_rejected: number };
  dead_letters: { open: number; items: { id: string; source: string; error_class: string; created_at: string }[] };
  outbox: { pending: number; dead: number };
  jobs: { failed: number; dead: number; queued: number };
  incidents: { unknown_payout_lines: number; projection_ok: boolean; projection_mismatches: number; webhook_signature_rejected: number };
  flags: Flag[];
  summary: { connectors_total: number; not_connected: number };
  as_of: string;
  can_change_flags: boolean;
}

const STATUS_TONE: Record<string, "success" | "warning" | "danger" | "info" | "neutral"> = { not_connected: "warning", sandbox: "info", connected: "success", degraded: "warning", error: "danger", paused: "warning" };
const INBOX_ORDER = ["processed", "duplicate", "waiting_predecessor", "pending_data", "rejected", "exception", "received"];

export default function IntegrationsPage() {
  const toast = useToast();
  const online = useOnline();
  const state = useApi<Snapshot>("/admin/integrations");
  const [f, setF] = useUrlState({ source: "all", inbox: "problems" });
  const [cfg, setCfg] = React.useState(false);
  const [cfgKind, setCfgKind] = React.useState("crm");
  const [flag, setFlag] = React.useState<Flag | null>(null);
  const [conflict, setConflict] = React.useState(false);
  const step = useStepUp();
  const change = useAction(async (key: string, fl: Flag, reason: string) => {
    await api.post(`/admin/flags/${fl.key}`, { enabled: !fl.enabled, reason, expected_enabled: Boolean(fl.enabled) }, key);
    return true;
  });
  const confirm = (reason: string) => {
    const fl = flag;
    if (!fl) return;
    step.ensure(async () => {
      setConflict(false);
      const ok = await change.run(fl, reason);
      if (ok) {
        toast.push({ tone: "success", title: `${fl.label}: đã ${fl.enabled ? "tắt" : "bật"}` });
        setFlag(null);
        state.reload();
      }
    });
  };
  React.useEffect(() => {
    const e = change.error as ApiError | null;
    if (e?.status === 409) setConflict(true);
  }, [change.error]);
  return (
    <div>
      <PageHeader code="M32" title="Kết nối và chất lượng dữ liệu" subtitle="CRM · Theo phạm vi được cấp" actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[240px]" disabledReason={state.data ? null : "Đang tải cấu hình"} onClick={() => setCfg(true)}>Xem cấu hình</Button>} />
      <AdminTabs />
      <ApiState state={state}>
        {(d) => {
          const connectors = f.source === "all" ? d.connectors : f.source === "not_connected" ? d.connectors.filter((c) => !c.real_connection) : d.connectors.filter((c) => c.real_connection);
          const problems = f.inbox === "problems" ? d.inbox.problems : d.inbox.problems.filter((p) => p.status === f.inbox);
          return (
            <div className="space-y-5">
              <FilterRow>
                <FilterSelect id="int-source" label="Nguồn" value={f.source} onChange={(v) => setF({ source: v === "all" ? null : v })} options={[{ value: "all", label: "Tất cả nguồn" }, { value: "not_connected", label: "Chưa kết nối thật" }, { value: "connected", label: "Đã kết nối" }]} />
                <FilterSelect id="int-inbox" label="Trạng thái inbox" value={f.inbox} onChange={(v) => setF({ inbox: v === "problems" ? null : v })} options={[{ value: "problems", label: "Sự kiện cần xử lý" }, ...["waiting_predecessor", "pending_data", "rejected", "exception", "received"].map((k) => ({ value: k, label: d.inbox.labels[k] ?? k }))]} />
              </FilterRow>
              <MetaBar meta={state.meta} onRefresh={state.reload} />

              <G6Card title="Kết nối và chất lượng dữ liệu">
                <G6Table
                  caption="Nguồn dữ liệu và trạng thái kết nối"
                  head={["Nguồn", "Dữ liệu", "Trạng thái", "Lần đồng bộ"]}
                  rows={connectors.map((c) => ({ key: c.kind, cells: [c.name, c.data, <StatusPill key="s" tone={STATUS_TONE[c.status] ?? "neutral"} label={c.status_label} />, c.last_success_at ? <TimeText key="t" iso={c.last_success_at} /> : <span key="t" className="text-muted">{c.last_sync_label ?? "Chưa có"}</span>] }))}
                  empty={<span className="text-muted">Không có nguồn trong bộ lọc.</span>}
                />
                <div className="mt-6"><NoteBox>Webhook cần xác thực, inbox chống trùng, outbox cùng giao dịch. Replay không tạo thêm hoa hồng hoặc lệnh chi.</NoteBox></div>
              </G6Card>

              <G6Card title={`Inbox sự kiện nguồn · ${d.inbox.total} sự kiện`}>
                <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-7">
                  {INBOX_ORDER.map((k) => (
                    <div key={k} className="rounded-lg border border-border p-3">
                      <dt className="text-xs text-muted">{d.inbox.labels[k] ?? (k === "received" ? "Đã nhận, chưa xử lý" : k)}</dt>
                      <dd className={`mt-1 text-2xl font-extrabold tabular-nums ${["rejected", "exception"].includes(k) && d.inbox.counts[k] ? "text-danger" : ["waiting_predecessor", "pending_data"].includes(k) && d.inbox.counts[k] ? "text-warning" : "text-navy"}`}>{d.inbox.counts[k] ?? 0}</dd>
                    </div>
                  ))}
                </dl>
                <p className="mt-3 text-xs text-muted">Sự kiện gần nhất: {d.inbox.last_received_at ? <TimeText iso={d.inbox.last_received_at} /> : "chưa có"} · {d.inbox.replay_note}</p>
                <div className="mt-5">
                  <G6Table
                    caption="Sự kiện nguồn cần xử lý"
                    minWidth={720}
                    head={["Sự kiện", "Loại", "Đối tượng", "Trạng thái", "Lỗi"]}
                    rows={problems.map((p) => ({ key: p.id, cells: [<code key="e" className="text-xs">{p.event_id}</code>, p.event_type, `${p.aggregate_id} v${p.aggregate_version}`, <StatusPill key="s" tone={["rejected", "exception"].includes(p.status) ? "danger" : "warning"} label={p.status_label} />, <span key="r" className="text-sm text-muted">{p.error ?? "Chờ xử lý"} · {p.attempts} lần</span>] }))}
                    empty={<span className="text-muted">Không có sự kiện chờ predecessor, thiếu dữ liệu hay bị từ chối.</span>}
                  />
                </div>
              </G6Card>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                <G6Card title="Sự cố cần theo dõi">
                  <ul className="divide-y divide-border text-sm">
                    {[
                      ["Đối chiếu sổ và projection", d.incidents.projection_ok ? "Khớp" : `${d.incidents.projection_mismatches} chênh lệch`, d.incidents.projection_ok ? "success" : "danger"],
                      ["Webhook sai chữ ký", String(d.incidents.webhook_signature_rejected), d.incidents.webhook_signature_rejected ? "warning" : "success"],
                      ["Dòng chi Unknown", String(d.incidents.unknown_payout_lines), d.incidents.unknown_payout_lines ? "warning" : "success"],
                      ["Dead letter chưa xử lý", String(d.dead_letters.open), d.dead_letters.open ? "danger" : "success"],
                      ["Outbox chờ phát / chết", `${d.outbox.pending} / ${d.outbox.dead}`, d.outbox.dead ? "danger" : "success"],
                      ["Job lỗi / chết / đang chờ", `${d.jobs.failed} / ${d.jobs.dead} / ${d.jobs.queued}`, d.jobs.dead ? "danger" : d.jobs.failed ? "warning" : "success"]
                    ].map(([label, value, tone]) => (
                      <li key={label} className="flex items-center justify-between gap-3 py-2.5">
                        <span className="text-muted">{label}</span>
                        <StatusPill tone={tone as "success"} label={value} />
                      </li>
                    ))}
                  </ul>
                  {d.dead_letters.items.length ? (
                    <ul className="mt-3 space-y-1 text-xs text-muted">{d.dead_letters.items.map((x) => <li key={x.id}>{x.source} · {x.error_class} · <TimeText iso={x.created_at} /></li>)}</ul>
                  ) : null}
                </G6Card>

                <G6Card title="Cờ vận hành (runbook)">
                  {conflict ? <div className="mb-3"><VersionConflict message="Cờ đã được người khác đổi. Thay đổi của bạn chưa được lưu." onReload={() => { setConflict(false); state.reload(); }} /></div> : null}
                  <ul className="divide-y divide-border">
                    {d.flags.map((fl) => (
                      <li key={fl.key} className="flex flex-wrap items-center justify-between gap-3 py-3">
                        <div className="min-w-0">
                          <p className="font-semibold text-navy">{fl.label} <StatusPill tone={fl.enabled === null ? "neutral" : fl.enabled ? "success" : "danger"} label={fl.enabled === null ? "Chưa cấu hình" : fl.enabled ? "Đang bật" : "Đang tắt"} /></p>
                          <p className="text-xs text-muted">Khi tắt: {fl.off_effect}</p>
                          {fl.changed_at ? <p className="text-xs text-muted">Đổi bởi {fl.changed_by?.display_name ?? "chưa rõ"} · <TimeText iso={fl.changed_at} />{fl.reason ? ` · ${fl.reason}` : ""}</p> : null}
                        </div>
                        <Button size="sm" variant={fl.enabled ? "danger" : "primary"} disabledReason={!d.can_change_flags ? "Cần quyền vận hành runbook (admin kỹ thuật)" : !online ? "Đang ngoại tuyến" : fl.enabled === null ? "Cờ chưa được cấu hình" : null} onClick={() => setFlag(fl)}>{fl.enabled ? "Tắt" : "Bật"}</Button>
                      </li>
                    ))}
                  </ul>
                </G6Card>
              </div>
              {d.summary.not_connected ? <Notice tone="warning" title="Nguồn chưa kết nối thật">{d.summary.not_connected}/{d.summary.connectors_total} nguồn đang ở trạng thái chưa kết nối; số liệu nghiệp vụ trên các màn khác là mô phỏng và giữ nguyên as_of.</Notice> : null}
            </div>
          );
        }}
      </ApiState>

      <RiskConfirm
        open={Boolean(flag)}
        onClose={() => setFlag(null)}
        onConfirm={confirm}
        title={flag ? `${flag.enabled ? "Tắt" : "Bật"} ${flag.label}` : ""}
        items={flag ? [{ label: "Cờ", value: flag.label }, { label: "Hiện tại", value: flag.enabled ? "Đang bật" : "Đang tắt" }, { label: "Sau khi đổi", value: flag.enabled ? "Tắt" : "Bật" }, { label: "Ảnh hưởng khi tắt", value: flag.off_effect }] : []}
        confirmLabel={flag?.enabled ? "Tắt theo runbook" : "Bật lại"}
        tone={flag?.enabled ? "danger" : "primary"}
        requireReason
        loading={change.pending}
        note={<p className="text-xs text-muted">Thao tác cần xác thực lại trong 15 phút, ghi audit và phát sự kiện ServiceFlagChanged.</p>}
      />
      {step.dialog}

      <Drawer open={cfg} onClose={() => setCfg(false)} title="Cấu hình kết nối">
        {state.data ? (
          <div className="space-y-4 text-sm">
            <Field label="Nguồn" htmlFor="cfg-kind">
              <Select id="cfg-kind" value={cfgKind} onChange={(e) => setCfgKind(e.target.value)}>
                {state.data.connectors.map((c) => <option key={c.kind} value={c.kind}>{c.name}</option>)}
              </Select>
            </Field>
            {(() => {
              const c = state.data.connectors.find((x) => x.kind === cfgKind) ?? state.data.connectors[0];
              if (!c) return null;
              return (
                <dl className="divide-y divide-border rounded-lg border border-border">
                  {[
                    ["Trạng thái", <StatusPill key="s" tone={STATUS_TONE[c.status] ?? "neutral"} label={c.status_label} />],
                    ["Chiều dữ liệu", c.direction],
                    ["Mục đích", c.purpose],
                    ["Nhà cung cấp", c.provider_name ?? "Chưa cấu hình"],
                    ["Mô phỏng trong app", c.sandbox_enabled ? "Bật (adapter mô phỏng, không phải kết nối thật)" : "Tắt"],
                    ["Khả năng", c.capabilities.length ? c.capabilities.join(", ") : "Chưa có"],
                    ["Chế độ mô phỏng lỗi", Object.keys(c.simulate).length ? Object.entries(c.simulate).map(([k, v]) => `${k}: ${v}`).join("; ") : "Bình thường"],
                    ["Lần đồng bộ", c.last_success_at ? <TimeText key="t" iso={c.last_success_at} /> : "Chưa có"],
                    ["Lỗi gần nhất", c.last_error ?? "Không có"],
                    ["Người phụ trách", c.owner?.display_name ?? "Chưa phân công"]
                  ].map(([k, v]) => (
                    <div key={String(k)} className="grid grid-cols-[130px_1fr] gap-3 px-3 py-2.5">
                      <dt className="text-muted">{k}</dt>
                      <dd className="text-navy">{v}</dd>
                    </div>
                  ))}
                </dl>
              );
            })()}
            {state.data.connectors.find((x) => x.kind === cfgKind)?.note ? <NoteBox>{state.data.connectors.find((x) => x.kind === cfgKind)?.note}</NoteBox> : null}
            <p className="text-xs text-muted">Khoá bí mật nằm trong kho bí mật, không hiển thị ở giao diện. Kết nối thật cần ánh xạ hợp đồng sự kiện với hệ thống thực tế.</p>
          </div>
        ) : null}
      </Drawer>
    </div>
  );
}
