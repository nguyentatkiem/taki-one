"use client";
/**
 * Thành phần M32: hàng đợi (outbox, job lỗi, dead letter, webhook trùng/lỗi), webhook nhận vào + phát lại có kiểm soát,
 * nhật ký kiểm soát có bộ lọc, cảnh báo vận hành, sao lưu mã hoá + kiểm thử khôi phục có bằng chứng (RPO/RTO).
 * Quản trị kỹ thuật chỉ thấy tên trường của payload webhook, không thấy giá trị (không đọc nội dung khách).
 */
import * as React from "react";
import { BellRing, Check, DatabaseBackup, RotateCcw, ShieldCheck } from "lucide-react";
import { Button, Card, CheckList, ConfirmDialog, Field, Input, KeyValue, Notice, Select, StatusBadge, useToast } from "@taki/design-system";
import { ApiState } from "@/components/page";
import { EmptyHint, MemberPicker, useStepUp, type MemberLite } from "@/components/common";
import { api, qs, useAction, useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { dmy, timeOf } from "@/lib/format";

const at = (iso: string | null | undefined) => (iso ? `${timeOf(iso)} ${dmy(iso)}` : "Chưa có");

interface Queues { outbox: { pending: number; oldest_at: string | null; lag_minutes: number; published_last_hour: number }; jobs: { pending: number; failed: { id: string; queue: string; kind: string; state: string; attempts: number; error: string | null; updated_at: string }[] }; dead_letters: { id: string; source: string; error_class: string; fields: string[]; resolved_at: string | null; created_at: string }[]; webhooks: { duplicate_dropped: number; failed: number; last_received_at: string | null; last_processed_at: string | null }; ai_runs_active: number }

export function QueuesCard() {
  const st = useApi<Queues>("/admin/queues", { pollMs: 15000 });
  return (
    <Card title="Hàng đợi và đồng bộ" subtitle="Outbox, job nền, hàng lỗi cuối">
      <ApiState state={st} skeletonRows={4}>
        {(q) => (
          <>
            <KeyValue items={[
              { label: "Sự kiện chờ phát (outbox)", value: q.outbox.pending },
              { label: "Độ trễ hàng đợi", value: q.outbox.pending ? `${q.outbox.lag_minutes} phút` : "Không có sự kiện chờ" },
              { label: "Trùng đã bỏ (webhook)", value: q.webhooks.duplicate_dropped },
              { label: "Lỗi cần xử lý", value: q.webhooks.failed + q.jobs.failed.length + q.dead_letters.filter((d) => !d.resolved_at).length },
              { label: "Job đang chờ/chạy", value: q.jobs.pending },
              { label: "Lần nhận webhook cuối", value: at(q.webhooks.last_received_at) },
              { label: "Lần xử lý cuối", value: at(q.webhooks.last_processed_at) }
            ]} />
            {q.jobs.failed.length ? (
              <div className="mt-3">
                <p className="text-sm font-bold text-navy">Job lỗi gần đây</p>
                <ul className="mt-1 space-y-1 text-xs text-muted">{q.jobs.failed.slice(0, 5).map((j) => <li key={j.id}>• {j.queue}:{j.kind} · {j.state} · {j.attempts} lần · {at(j.updated_at)}{j.error ? ` · ${j.error.slice(0, 80)}` : ""}</li>)}</ul>
              </div>
            ) : null}
            {q.dead_letters.length ? (
              <div className="mt-3">
                <p className="text-sm font-bold text-navy">Hàng lỗi cuối (dead letter)</p>
                <ul className="mt-1 space-y-1 text-xs text-muted">{q.dead_letters.slice(0, 5).map((d) => <li key={d.id}>• {d.source} · {d.error_class} · {at(d.created_at)}{d.resolved_at ? " · đã đóng" : ""}</li>)}</ul>
              </div>
            ) : null}
          </>
        )}
      </ApiState>
    </Card>
  );
}

interface WhRow { id: string; source: string; event_id: string; event_type: string | null; status: string; status_label: string; signature_ok: boolean; error: string | null; attempts: number; payload_fields: string[]; received_at: string; processed_at: string | null; replayed_by: { display_name: string } | null; can_replay: boolean; replay_blocked_reason: string | null }
const WH_TONE: Record<string, "success" | "warning" | "danger" | "neutral" | "info"> = { processed: "success", accepted: "info", duplicate: "neutral", failed: "danger", dead_letter: "danger", rejected_signature: "warning", rejected_replay: "warning" };

export function WebhooksCard({ onChanged }: { onChanged?: () => void }) {
  const { can } = useSession();
  const toast = useToast();
  const [status, setStatus] = React.useState("");
  const [cursor, setCursor] = React.useState<string | null>(null);
  const st = useApi<{ items: WhRow[]; summary: Record<string, number> }>(`/admin/webhooks${qs({ status, cursor })}`);
  const [target, setTarget] = React.useState<WhRow | null>(null);
  const replay = useAction(async (key: string, id: string, reason: string) => {
    const r = await api.post<{ ok: boolean; status: string; error: string | null }>(`/admin/webhooks/${id}/replay`, { reason }, key);
    toast.push({ tone: r.data.ok ? "success" : "danger", title: r.data.ok ? "Phát lại thành công" : "Phát lại vẫn lỗi", detail: r.data.error ?? undefined });
    setTarget(null);
    st.reload();
    onChanged?.();
  });
  return (
    <Card title="Webhook nhận vào" subtitle="Xác minh chữ ký + thời điểm, chống phát lại và trùng; payload chỉ hiện tên trường" actions={
      <span className="flex items-center gap-2">
        <label htmlFor="g7-wh-status" className="sr-only">Lọc trạng thái</label>
        <Select id="g7-wh-status" className="h-9 w-48" value={status} onChange={(e) => { setStatus(e.target.value); setCursor(null); }}>
          <option value="">Tất cả trạng thái</option>
          <option value="failed">Lỗi xử lý</option>
          <option value="processed">Đã xử lý</option>
          <option value="duplicate">Trùng, đã bỏ</option>
          <option value="rejected_signature">Sai chữ ký</option>
          <option value="rejected_replay">Chặn phát lại</option>
        </Select>
      </span>
    }>
      <ApiState state={st} skeletonRows={4}>
        {(d) => (
          <>
            <p className="mb-2 text-sm text-muted">Đã xử lý {d.summary.processed} · lỗi {d.summary.failed} · trùng {d.summary.duplicate} · bị từ chối {d.summary.rejected}</p>
            {d.items.length ? (
              <ul className="divide-y divide-border">
                {d.items.map((w) => (
                  <li key={w.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2"><span className="font-semibold text-navy">{w.source}</span><span className="font-mono text-xs text-muted">{w.event_id}</span><StatusBadge tone={WH_TONE[w.status] ?? "neutral"}>{w.status_label}</StatusBadge></p>
                      <p className="text-sm text-muted">{w.event_type ?? "Không rõ loại"} · nhận {at(w.received_at)} · {w.attempts} lần xử lý{w.replayed_by ? ` · phát lại bởi ${w.replayed_by.display_name}` : ""}</p>
                      {w.error ? <p className="text-sm text-danger">{w.error}</p> : null}
                      {w.payload_fields.length ? <p className="text-xs text-muted">Trường dữ liệu: {w.payload_fields.join(", ")}</p> : null}
                    </div>
                    <Button size="sm" icon={<RotateCcw className="h-3.5 w-3.5" />} disabledReason={!can("webhook.replay") ? "Cần quyền phát lại webhook" : w.replay_blocked_reason} onClick={() => setTarget(w)}>Phát lại</Button>
                  </li>
                ))}
              </ul>
            ) : <EmptyHint title="Không có webhook theo bộ lọc" />}
            <div className="mt-3 flex justify-end gap-2">
              {cursor ? <Button size="sm" onClick={() => setCursor(null)}>Trang đầu</Button> : null}
              <Button size="sm" disabledReason={st.page?.next_cursor ? null : "Hết dữ liệu"} onClick={() => setCursor(st.page?.next_cursor ?? null)}>Trang sau</Button>
            </div>
          </>
        )}
      </ApiState>
      <ConfirmDialog open={Boolean(target)} onClose={() => setTarget(null)} title="Phát lại webhook" confirmLabel="Phát lại" requireReason loading={replay.pending} onConfirm={(reason) => target && void replay.run(target.id, reason)} description="Dùng cùng bộ xử lý của nguồn; sự kiện đã xử lý sẽ không cộng lại (chống trùng). Người phát lại được ghi nhật ký." />
    </Card>
  );
}

interface AuditRow { id: string; actor_id: string; actor_name: string | null; actor_type: string; action: string; object_type: string; object_id: string; summary: string; reason: string | null; outcome: string; occurred_at: string }

export function AuditCard() {
  const [f, setF] = React.useState({ object_type: "", action: "", outcome: "", from: "", to: "" });
  const [actor, setActor] = React.useState<MemberLite[]>([]);
  const [cursor, setCursor] = React.useState<string | null>(null);
  const toIso = (d: string, end?: boolean) => (d ? new Date(`${d}T${end ? "23:59:59" : "00:00:00"}+07:00`).toISOString() : null);
  const st = useApi<{ items: AuditRow[]; object_types: string[] }>(`/admin/audit${qs({ object_type: f.object_type, action: f.action, outcome: f.outcome, actor_id: actor[0]?.id, from: toIso(f.from), to: toIso(f.to, true), cursor })}`);
  const set = (k: keyof typeof f, v: string) => { setF((x) => ({ ...x, [k]: v })); setCursor(null); };
  return (
    <Card title="Nhật ký kiểm soát" subtitle="Append-only: người, hành động, đối tượng, lý do, kết quả cho phép/từ chối">
      <div className="mb-3 grid grid-cols-2 gap-2 md:grid-cols-6">
        <Field label="Người thực hiện" className="col-span-2 md:col-span-1"><MemberPicker value={actor} onChange={(v) => { setActor(v); setCursor(null); }} label="Lọc theo người thực hiện" placeholder="Tìm người…" /></Field>
        <Field label="Đối tượng" htmlFor="g7-au-type"><Select id="g7-au-type" value={f.object_type} onChange={(e) => set("object_type", e.target.value)}><option value="">Tất cả</option>{(st.data?.object_types ?? []).map((t) => <option key={t} value={t}>{t}</option>)}</Select></Field>
        <Field label="Hành động bắt đầu bằng" htmlFor="g7-au-act"><Input id="g7-au-act" value={f.action} onChange={(e) => set("action", e.target.value)} placeholder="vd: share." /></Field>
        <Field label="Kết quả" htmlFor="g7-au-out"><Select id="g7-au-out" value={f.outcome} onChange={(e) => set("outcome", e.target.value)}><option value="">Tất cả</option><option value="allowed">Cho phép</option><option value="denied">Từ chối</option></Select></Field>
        <Field label="Từ ngày" htmlFor="g7-au-from"><Input id="g7-au-from" type="date" value={f.from} onChange={(e) => set("from", e.target.value)} /></Field>
        <Field label="Đến ngày" htmlFor="g7-au-to"><Input id="g7-au-to" type="date" value={f.to} onChange={(e) => set("to", e.target.value)} /></Field>
      </div>
      <ApiState state={st} skeletonRows={5}>
        {(d) => d.items.length ? (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-sm">
                <caption className="sr-only">Nhật ký kiểm soát</caption>
                <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2.5 font-semibold">Lúc</th><th className="px-3 py-2.5 font-semibold">Người</th><th className="px-3 py-2.5 font-semibold">Đối tượng</th><th className="px-3 py-2.5 font-semibold">Hành động</th><th className="px-3 py-2.5 font-semibold">Kết quả</th></tr></thead>
                <tbody>
                  {d.items.map((r) => (
                    <tr key={r.id} className="border-t border-border align-top">
                      <td className="whitespace-nowrap px-3 py-2.5 font-semibold text-navy">{timeOf(r.occurred_at)}<span className="block text-xs font-normal text-muted">{dmy(r.occurred_at)}</span></td>
                      <td className="px-3 py-2.5">{r.actor_name ?? r.actor_id}<span className="block text-xs text-muted">{r.actor_type === "agent" ? "Agent" : r.actor_type === "system" ? "Hệ thống" : "Người dùng"}</span></td>
                      <td className="px-3 py-2.5">{r.object_type}<span className="block font-mono text-xs text-muted">{r.object_id}</span></td>
                      <td className="px-3 py-2.5">{r.summary}<span className="block text-xs text-muted">{r.action}{r.reason ? ` · lý do: ${r.reason}` : ""}</span></td>
                      <td className="px-3 py-2.5"><StatusBadge tone={r.outcome === "denied" ? "danger" : "success"}>{r.outcome === "denied" ? "Từ chối" : "Cho phép"}</StatusBadge></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-3 flex items-center justify-between gap-2 text-sm text-muted">
              <span>{st.page?.total ?? d.items.length} bản ghi theo bộ lọc</span>
              <span className="flex gap-2">{cursor ? <Button size="sm" onClick={() => setCursor(null)}>Trang đầu</Button> : null}<Button size="sm" disabledReason={st.page?.next_cursor ? null : "Hết dữ liệu"} onClick={() => setCursor(st.page?.next_cursor ?? null)}>Trang sau</Button></span>
            </div>
          </>
        ) : <EmptyHint title="Không có sự kiện theo bộ lọc" />}
      </ApiState>
    </Card>
  );
}

interface AlertRow { id: string; kind: string; severity: string; detail: string; object_type: string | null; object_id: string | null; status: string; created_at: string; resolved_at: string | null; resolved_by: { display_name: string } | null }
const SEV: Record<string, { label: string; tone: "danger" | "warning" | "neutral" }> = { high: { label: "Cao", tone: "danger" }, medium: { label: "Trung bình", tone: "warning" }, low: { label: "Thấp", tone: "neutral" } };
const AL_STATUS: Record<string, string> = { open: "Mở", acknowledged: "Đã nhận xử lý", resolved: "Đã đóng" };

export function AlertsCard() {
  const { canAny } = useSession();
  const toast = useToast();
  const st = useApi<AlertRow[]>("/admin/alerts");
  const act = useAction(async (key: string, id: string, action: "ack" | "resolve") => {
    await api.post(`/admin/alerts/${id}/${action}`, {}, key);
    toast.push({ tone: "success", title: action === "ack" ? "Đã nhận xử lý cảnh báo" : "Đã đóng cảnh báo" });
    st.reload();
  });
  const allowed = canAny("admin.integrations", "admin.security", "automation.stop");
  return (
    <Card title="Cảnh báo vận hành" subtitle="SLA lead, webhook lỗi, chi phí agent, truy cập bị từ chối bất thường, sao lưu">
      <ApiState state={st} skeletonRows={3}>
        {(rows) => rows.length ? (
          <ul className="divide-y divide-border">
            {rows.map((a) => (
              <li key={a.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2"><BellRing className="h-4 w-4 text-primary" aria-hidden /><StatusBadge tone={SEV[a.severity]?.tone ?? "neutral"}>{SEV[a.severity]?.label ?? a.severity}</StatusBadge><span className="text-xs text-muted">{a.kind} · {at(a.created_at)} · {AL_STATUS[a.status] ?? a.status}</span></p>
                  <p className="mt-0.5 text-sm text-text">{a.detail}</p>
                  {a.resolved_by ? <p className="text-xs text-muted">Đóng bởi {a.resolved_by.display_name} {at(a.resolved_at)}</p> : null}
                </div>
                <span className="flex gap-1.5">
                  <Button size="sm" disabledReason={!allowed ? "Cần quyền vận hành" : a.status !== "open" ? "Đã nhận xử lý" : null} onClick={() => void act.run(a.id, "ack")}>Nhận xử lý</Button>
                  <Button size="sm" icon={<Check className="h-3.5 w-3.5" />} disabledReason={!allowed ? "Cần quyền vận hành" : a.status === "resolved" ? "Đã đóng" : null} onClick={() => void act.run(a.id, "resolve")}>Đóng</Button>
                </span>
              </li>
            ))}
          </ul>
        ) : <EmptyHint title="Không có cảnh báo" />}
      </ApiState>
    </Card>
  );
}

interface Backups {
  policy: { rpo_max_minutes: number; rto_max_minutes: number; encrypted: boolean; schedule: string };
  current_rpo_minutes: number | null;
  backups: { id: string; kind: string; status: string; encrypted: boolean; tables: number; rows: number; checksum: string | null; started_at: string; finished_at: string | null; created_by: { display_name: string } | null; bytes: number | null; restorable: boolean; note: string | null }[];
  restore_tests: { id: string; backup_id: string; status: string; checks: { key: string; label: string; ok: boolean; detail: string; sample?: boolean }[]; rpo_minutes: number | null; rto_minutes: number | null; run_by: { display_name: string } | null; run_at: string }[];
}

export function BackupsCard() {
  const { can } = useSession();
  const toast = useToast();
  const stepUp = useStepUp();
  const st = useApi<Backups>("/admin/backups", { pollMs: 10000 });
  const backup = useAction(async (key: string) => {
    await api.post("/admin/backups", {}, key);
    toast.push({ tone: "success", title: "Đã xếp lịch sao lưu mã hoá", detail: "Chạy nền; kết quả cập nhật trong vài giây" });
    st.reload();
  });
  const restore = useAction(async (key: string, id: string) => {
    await api.post(`/admin/backups/${id}/restore-test`, {}, key);
    toast.push({ tone: "success", title: "Đã xếp lịch kiểm thử khôi phục", detail: "Khôi phục vào môi trường cô lập rồi đối chiếu dữ liệu, ACL, ánh xạ, audit" });
    st.reload();
  });
  return (
    <Card title="Sao lưu và kiểm thử khôi phục" subtitle="Mã hoá; khôi phục cả ACL, ánh xạ mã hợp nhất, audit; đo RPO/RTO có bằng chứng" actions={<Button size="sm" variant="primary" icon={<DatabaseBackup className="h-4 w-4" />} loading={backup.pending} disabledReason={can("admin.backup") ? null : "Cần quyền sao lưu"} onClick={() => stepUp.ensure(() => void backup.run())}>Sao lưu ngay</Button>}>
      <ApiState state={st} skeletonRows={4}>
        {(d) => (
          <div className="space-y-4">
            <KeyValue items={[
              { label: "Mục tiêu RPO / RTO", value: `≤ ${d.policy.rpo_max_minutes / 60} giờ / ≤ ${d.policy.rto_max_minutes / 60} giờ` },
              { label: "RPO hiện tại (từ lần sao lưu thành công cuối)", value: d.current_rpo_minutes === null ? "Chưa có sao lưu" : `${d.current_rpo_minutes} phút` },
              { label: "Lịch", value: d.policy.schedule }
            ]} />
            {d.current_rpo_minutes !== null && d.current_rpo_minutes > d.policy.rpo_max_minutes ? <Notice tone="danger">Lần sao lưu thành công cuối đã quá mục tiêu RPO.</Notice> : null}
            <ul className="divide-y divide-border">
              {d.backups.map((b) => (
                <li key={b.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0 text-sm">
                    <p className="flex flex-wrap items-center gap-2 font-semibold text-navy">{at(b.finished_at ?? b.started_at)}<StatusBadge tone={b.status === "succeeded" ? "success" : b.status === "failed" ? "danger" : "info"}>{b.status === "succeeded" ? "Thành công" : b.status === "failed" ? "Lỗi" : "Đang chạy"}</StatusBadge>{b.encrypted ? <StatusBadge tone="neutral">Mã hoá</StatusBadge> : null}<span className="text-xs font-normal text-muted">{b.kind === "manual" ? `Thủ công${b.created_by ? ` · ${b.created_by.display_name}` : ""}` : "Theo lịch"}</span></p>
                    <p className="text-xs text-muted">{b.tables} bảng · {b.rows} dòng{b.checksum ? ` · checksum ${b.checksum}` : ""}{b.note ? ` · ${b.note}` : ""}</p>
                  </div>
                  <Button size="sm" icon={<ShieldCheck className="h-3.5 w-3.5" />} loading={restore.pending} disabledReason={!can("admin.backup") ? "Cần quyền sao lưu" : b.status !== "succeeded" ? "Sao lưu chưa xong" : !b.restorable ? "Bản ghi mẫu không kèm dữ liệu khôi phục; tạo bản sao lưu mới" : null} onClick={() => stepUp.ensure(() => void restore.run(b.id))}>Kiểm thử khôi phục</Button>
                </li>
              ))}
            </ul>
            {d.restore_tests.length ? (
              <div>
                <p className="mb-2 text-sm font-bold text-navy">Kiểm thử khôi phục gần nhất</p>
                {d.restore_tests.slice(0, 3).map((t) => (
                  <div key={t.id} className="mb-3 rounded-lg border border-border p-3">
                    <p className="mb-2 flex flex-wrap items-center gap-2 text-sm"><StatusBadge tone={t.status === "passed" ? "success" : "danger"}>{t.status === "passed" ? "Đạt" : "Không đạt"}</StatusBadge><span className="text-muted">{at(t.run_at)} · {t.run_by?.display_name ?? ""} · RPO {t.rpo_minutes ?? "?"} phút · RTO {t.rto_minutes ?? "?"} phút</span>{t.checks.some((c) => c.sample) ? <StatusBadge tone="neutral">Bản ghi mẫu</StatusBadge> : null}</p>
                    <CheckList items={t.checks.map((c) => ({ label: c.label, ok: c.ok, detail: c.detail }))} />
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        )}
      </ApiState>
      {stepUp.dialog}
    </Card>
  );
}
