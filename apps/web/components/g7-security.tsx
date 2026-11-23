"use client";
/**
 * M32 Bảo mật và tích hợp: cài đặt bảo mật (MFA, chặn đăng nhập bất thường, cửa sổ sửa tin, dung lượng tệp, chia sẻ ra ngoài),
 * chính sách lưu trữ theo loại dữ liệu, tích hợp (chưa đánh giá thì không bật; Kết nối → giải thích + đưa vào đánh giá), nhật ký truy cập
 * (thiết bị/IP rút gọn), sao lưu + kiểm thử khôi phục (RPO/RTO đo được), cảnh báo bảo mật, truy cập điều tra (lý do, thời hạn, duyệt bởi người khác).
 * Đổi cài đặt bảo mật và truy cập điều tra cần xác thực lại.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, ArrowRight, Check, Database, Eye, FileSearch, HardDriveDownload, KeyRound, Lock, Plug, RefreshCw, ScrollText, ShieldAlert, ShieldCheck, Users, X } from "lucide-react";
import { Button, Card, Checkbox, ConfirmDialog, DataTable, Field, Input, Modal, Notice, Select, StatusBadge, Tabs, Textarea, Toggle, cn, type Column } from "@taki/design-system";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { dmy, fileSize, timeOf } from "@/lib/format";
import { ApiState, PageHeader } from "@/components/page";
import { EmptyHint, MemberPicker, PersonLabel, type MemberLite } from "@/components/common";
import { g7Api, minutesText, useMutate } from "@/components/g7-shared";
import type { ApiError } from "@/lib/api";

interface Retention { data_type: string; label: string; months: number; note: string | null; updated_by: MemberLite | null; updated_at: string }
interface Restore { id: string; backup_id: string | null; status: string; status_label: string; started_at: string; finished_at: string | null; rpo_minutes: number | null; rto_minutes: number | null; duration_ms: number | null; checks: { key: string; label: string; ok: boolean; detail?: unknown }[]; run_by: MemberLite | null; note: string | null }
interface Backup { id: string; kind: string; kind_label: string; status: string; status_label: string; started_at: string; finished_at: string | null; size_bytes: number | null; checksum: string | null; row_counts: Record<string, number> | null; restorable: boolean }
interface SecResp {
  settings: { mfa_required: boolean; block_anomalous_login: boolean; edit_window_minutes: number; recall_window_minutes: number; max_file_mb: number; external_share_allowed: boolean; scanner_online: boolean; sso: { enabled: boolean; provider?: string; note?: string } | null };
  version: number; retention: Retention[]; mfa_stats: { enabled_users: number; total_users: number }; alerts_open: number; last_backup: Backup | null; last_restore_test: Restore | null;
  can: { security: boolean; integrations: boolean; backup: boolean; audit: boolean; investigate_request: boolean; investigate_approve: boolean };
}
interface Integration { id: string; kind: string; name: string; description: string | null; status: string; status_label: string; scopes: string[]; evaluation_note: string | null; evaluation_requested_by: MemberLite | null; evaluation_requested_at: string | null; requirements: string[]; version: number }
interface AuditRow { id: string; at: string; actor: MemberLite | null; actor_type: string; action: string; action_label: string; summary: string; reason: string | null; outcome: string; device: string | null; ip: string | null }
interface BackupsResp { policy: { schedule_label: string; rpo_target_minutes: number; rto_target_minutes: number; note: string }; current_rpo_minutes: number | null; backups: Backup[]; restore_tests: Restore[]; can_run: boolean }
interface Alert { id: string; kind_label: string; member: MemberLite | null; detail: string; severity: string; status: string; created_at: string; resolved_by: MemberLite | null; resolution_note: string | null }
interface Grant { id: string; requester: MemberLite | null; subject: MemberLite | null; targets: { id: string; label: string }[]; reason: string; duration_hours: number; status: string; status_label: string; active: boolean; starts_at: string; expires_at: string; approved_by: MemberLite | null; decided_by: MemberLite | null; decision_reason: string | null; created_at: string; can_approve: boolean; can_revoke: boolean; can_read: boolean; version: number }

type TabKey = "security" | "integrations" | "audit" | "backup" | "investigation";
const MONTHS = [3, 6, 12, 24, 36, 60, 84, 120];
const INT_TONE: Record<string, "neutral" | "pending" | "success" | "danger" | "warning"> = { not_connected: "neutral", evaluating: "pending", connected: "success", error: "danger", disabled: "neutral" };

export function SecurityScreen() {
  const { can: has } = useSession();
  const view = has("admin.security") || has("admin.integrations") || has("admin.backup") || has("audit.read");
  const inv = has("content.investigate.request") || has("content.investigate.approve") || has("audit.read");
  const tabs = ([
    view ? { key: "security", label: "Bảo mật" } : null,
    has("admin.integrations") || has("admin.security") ? { key: "integrations", label: "Tích hợp" } : null,
    has("audit.read") ? { key: "audit", label: "Nhật ký truy cập" } : null,
    has("admin.backup") || has("admin.security") ? { key: "backup", label: "Sao lưu & khôi phục" } : null,
    inv ? { key: "investigation", label: "Truy cập điều tra" } : null
  ].filter(Boolean) as { key: TabKey; label: string }[]);
  const [url, setUrl] = useUrlState({ tab: "" });
  const tab = (tabs.find((t) => t.key === url.tab)?.key ?? tabs[0]?.key) as TabKey | undefined;
  const sec = useApi<SecResp>(view ? "/admin/security" : null);
  if (!tabs.length) {
    return (
      <div className="mx-auto max-w-[1440px]">
        <PageHeader title="Bảo mật và tích hợp" subtitle="Cấu hình bảo mật, nhật ký truy cập và kết nối hệ thống bên ngoài" />
        <ApiState state={{ data: null, loading: false, reload: () => undefined, error: { status: 403, code: "SCOPE_DENIED", message: "Màn này dành cho quản trị bảo mật, tích hợp, sao lưu hoặc nhật ký" } as ApiError }}>{() => null}</ApiState>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-[1440px]">
      <PageHeader title="Bảo mật và tích hợp" subtitle="Cấu hình bảo mật, nhật ký truy cập và kết nối hệ thống bên ngoài" />
      <Tabs<TabKey> className="mb-5" value={tab!} onChange={(v) => setUrl({ tab: v })} tabs={tabs} />
      {tab === "security" ? <ApiState state={sec}>{(d) => <Overview d={d} onChanged={sec.reload} onTab={(t) => setUrl({ tab: t })} />}</ApiState> : null}
      {tab === "integrations" ? <IntegrationsCard full canEdit={has("admin.integrations")} /> : null}
      {tab === "audit" ? <AuditCard full /> : null}
      {tab === "backup" ? <BackupTab canRun={has("admin.backup")} /> : null}
      {tab === "investigation" ? <InvestigationTab /> : null}
    </div>
  );
}

// ============================================================== Tổng quan bảo mật

function Overview({ d, onChanged, onTab }: { d: SecResp; onChanged: () => void; onTab: (t: TabKey) => void }) {
  const { run, busy, dialog } = useMutate();
  const [pending, setPending] = React.useState<{ patch: Record<string, unknown>; title: string } | null>(null);
  const [retention, setRetention] = React.useState<{ data_type: string; label: string; months: number } | null>(null);
  const [allRetention, setAllRetention] = React.useState(false);
  const [more, setMore] = React.useState(false);
  const chat = d.retention.find((r) => r.data_type === "chat");
  const s = d.settings;
  const canSec = d.can.security;
  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
      {dialog}
      <div className="min-w-0 space-y-5">
        <Card title="Cài đặt bảo mật" icon={<ShieldCheck className="h-5 w-5" />} bodyClassName="p-0">
          <ul className="divide-y divide-border">
            <SettingRow icon={<Lock className="h-5 w-5" />} title="Xác thực đa yếu tố (MFA)" desc={`Yêu cầu xác thực 2 bước khi đăng nhập. Hiện ${d.mfa_stats.enabled_users}/${d.mfa_stats.total_users} tài khoản đã bật.`}>
              <StatusBadge tone={s.mfa_required ? "success" : "neutral"}>{s.mfa_required ? "Đã bật" : "Chưa bắt buộc"}</StatusBadge>
              <Toggle checked={s.mfa_required} label="Bắt buộc MFA" disabled={!canSec} disabledReason="Cần quyền quản trị bảo mật" onChange={(v) => setPending({ patch: { mfa_required: v }, title: v ? "Bắt buộc MFA cho mọi tài khoản" : "Bỏ bắt buộc MFA" })} />
            </SettingRow>
            <SettingRow icon={<Database className="h-5 w-5" />} title="Chính sách lưu trữ dữ liệu" desc={`Lưu tin nhắn và tệp trong chat ${chat?.months ?? "chưa đặt"} tháng; mỗi loại dữ liệu có hạn riêng.`}>
              <Select aria-label="Thời gian lưu tin nhắn" className="w-auto" value={String(chat?.months ?? "")} disabled={!canSec} onChange={(e) => setRetention({ data_type: "chat", label: chat?.label ?? "Tin nhắn", months: Number(e.target.value) })}>
                {MONTHS.map((m) => <option key={m} value={m}>{m} tháng</option>)}
              </Select>
              <Button size="sm" variant="link" onClick={() => setAllRetention((v) => !v)} aria-expanded={allRetention}>{allRetention ? "Thu gọn" : "Theo loại dữ liệu"}</Button>
            </SettingRow>
            {allRetention ? (
              <li className="space-y-2 bg-subtle/40 px-5 py-3">
                {d.retention.map((r) => (
                  <div key={r.data_type} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span><span className="font-semibold text-navy">{r.label}</span><span className="block text-xs text-muted">{r.note ?? ""}{r.updated_by ? ` · ${r.updated_by.display_name} cập nhật ${dmy(r.updated_at)}` : ""}</span></span>
                    <Select aria-label={`Thời gian lưu ${r.label}`} className="w-auto" value={String(r.months)} disabled={!canSec} onChange={(e) => setRetention({ data_type: r.data_type, label: r.label, months: Number(e.target.value) })}>
                      {[...new Set([...MONTHS, r.months])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{m} tháng</option>)}
                    </Select>
                  </div>
                ))}
                <p className="text-xs text-muted">Xoá khi hết hạn tính cả bản xem trước, chỉ mục tìm kiếm và dữ liệu AI; bản sao lưu hết hạn theo lịch đã công bố. Cần thống nhất yêu cầu pháp lý trước vận hành.</p>
              </li>
            ) : null}
            <SettingRow icon={<ShieldAlert className="h-5 w-5" />} title="Chặn đăng nhập bất thường" desc="Tự động cảnh báo và yêu cầu xác minh khi phát hiện đăng nhập bất thường">
              <StatusBadge tone={s.block_anomalous_login ? "success" : "neutral"}>{s.block_anomalous_login ? "Đã bật" : "Đang tắt"}</StatusBadge>
              <Toggle checked={s.block_anomalous_login} label="Chặn đăng nhập bất thường" disabled={!canSec} disabledReason="Cần quyền quản trị bảo mật" onChange={(v) => setPending({ patch: { block_anomalous_login: v }, title: v ? "Bật chặn đăng nhập bất thường" : "Tắt chặn đăng nhập bất thường" })} />
            </SettingRow>
            <SettingRow icon={<FileSearch className="h-5 w-5" />} title="Dịch vụ quét tệp" desc="Tệp chỉ được người khác tải khi đã kiểm tra an toàn; dịch vụ tạm dừng thì tệp ở trạng thái chờ">
              <StatusBadge tone={s.scanner_online ? "success" : "danger"}>{s.scanner_online ? "Đang hoạt động" : "Tạm dừng"}</StatusBadge>
            </SettingRow>
            <li className="px-5 py-3">
              <Button size="sm" variant="link" onClick={() => setMore((v) => !v)} aria-expanded={more}>{more ? "Ẩn cài đặt khác" : "Cài đặt khác: sửa tin, dung lượng tệp, chia sẻ ra ngoài"}</Button>
              {more ? <MoreSettings d={d} onSave={(patch) => setPending({ patch, title: "Đổi cài đặt chat, tệp và chia sẻ" })} /> : null}
            </li>
          </ul>
        </Card>
        <AuditCard onMore={() => onTab("audit")} />
      </div>
      <div className="min-w-0 space-y-5">
        <IntegrationsCard canEdit={d.can.integrations} onMore={() => onTab("integrations")} />
        <BackupCard d={d} onChanged={onChanged} onMore={() => onTab("backup")} />
        <Card title="Quyền truy cập hệ thống" icon={<Users className="h-5 w-5" />}>
          <p className="text-sm text-muted">Chỉ Quản trị hệ thống mới có quyền thay đổi cài đặt bảo mật, quản lý tích hợp, xem nhật ký truy cập và khôi phục dữ liệu. Quản trị kỹ thuật không mặc định đọc nội dung tin nhắn và đánh giá nhân sự.</p>
          <div className="mt-3 flex justify-end"><Link href="/admin/members?tab=roles" className="inline-flex h-9 items-center gap-1 rounded-md bg-primary px-3 text-sm font-semibold text-white hover:bg-primary-strong">Quản lý quyền <ArrowRight className="h-4 w-4" aria-hidden /></Link></div>
        </Card>
        <AlertsCard canResolve={d.can.security} />
      </div>
      <ConfirmDialog
        open={Boolean(pending)}
        onClose={() => setPending(null)}
        title={pending?.title ?? ""}
        description="Thay đổi áp dụng cho toàn doanh nghiệp, cần xác thực lại và được ghi nhật ký kèm lý do."
        confirmLabel="Lưu thay đổi"
        requireReason
        loading={busy === "sec"}
        onConfirm={async (reason) => {
          const r = await run("sec", (key) => g7Api("PATCH", "/admin/security", { ...pending!.patch, reason, expected_version: d.version }, key), { success: "Đã lưu cài đặt bảo mật", onConflict: onChanged }, true);
          if (r) { setPending(null); onChanged(); }
        }}
      />
      <ConfirmDialog
        open={Boolean(retention)}
        onClose={() => setRetention(null)}
        title={`Lưu ${retention?.label ?? ""} trong ${retention?.months ?? ""} tháng`}
        description="Dữ liệu quá hạn sẽ bị xoá theo lịch (gồm bản xem trước, chỉ mục tìm kiếm và dữ liệu AI)."
        confirmLabel="Lưu chính sách"
        requireReason
        loading={busy === "ret"}
        onConfirm={async (reason) => {
          const r = await run("ret", (key) => g7Api("PUT", `/admin/retention/${retention!.data_type}`, { months: retention!.months, reason }, key), { success: "Đã lưu chính sách lưu trữ" });
          if (r) { setRetention(null); onChanged(); }
        }}
      />
    </div>
  );
}

function SettingRow({ icon, title, desc, children }: { icon: React.ReactNode; title: string; desc: string; children: React.ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-3 px-5 py-4">
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-primary-soft text-primary">{icon}</span>
      <span className="min-w-0 flex-1"><span className="block text-[15px] font-semibold text-navy">{title}</span><span className="text-sm text-muted">{desc}</span></span>
      <span className="flex flex-wrap items-center gap-2">{children}</span>
    </li>
  );
}

function MoreSettings({ d, onSave }: { d: SecResp; onSave: (patch: Record<string, unknown>) => void }) {
  const [edit, setEdit] = React.useState(String(d.settings.edit_window_minutes));
  const [file, setFile] = React.useState(String(d.settings.max_file_mb));
  const [share, setShare] = React.useState(d.settings.external_share_allowed);
  const patch: Record<string, unknown> = {};
  if (Number(edit) !== d.settings.edit_window_minutes) patch.edit_window_minutes = Number(edit);
  if (Number(file) !== d.settings.max_file_mb) patch.max_file_mb = Number(file);
  if (share !== d.settings.external_share_allowed) patch.external_share_allowed = share;
  return (
    <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
      <Field label="Cửa sổ sửa/thu hồi tin (phút)" htmlFor="ms-edit"><Input id="ms-edit" inputMode="numeric" value={edit} onChange={(e) => setEdit(e.target.value.replace(/[^\d]/g, ""))} disabled={!d.can.security} /></Field>
      <Field label="Dung lượng tối đa mỗi tệp (MB)" htmlFor="ms-file"><Input id="ms-file" inputMode="numeric" value={file} onChange={(e) => setFile(e.target.value.replace(/[^\d]/g, ""))} disabled={!d.can.security} /></Field>
      <div className="sm:col-span-2"><Checkbox label="Cho phép chia sẻ tài liệu ra ngoài doanh nghiệp" description="Khi bật vẫn cần quyền, đối tượng, hạn dùng và nhật ký cho từng liên kết" checked={share} onChange={setShare} disabled={!d.can.security} /></div>
      <div className="sm:col-span-2"><Button variant="primary" size="sm" onClick={() => onSave(patch)} disabledReason={!d.can.security ? "Cần quyền quản trị bảo mật" : !Object.keys(patch).length ? "Chưa có thay đổi" : Number(edit) < 1 || Number(file) < 1 ? "Giá trị phải lớn hơn 0" : null}>Lưu cài đặt khác</Button></div>
    </div>
  );
}

// ============================================================== Tích hợp

function IntegrationsCard({ full, canEdit, onMore }: { full?: boolean; canEdit: boolean; onMore?: () => void }) {
  const list = useApi<Integration[]>("/admin/integrations");
  const { run, busy, dialog } = useMutate();
  const [explain, setExplain] = React.useState<{ it: Integration; message: string; requirements: string[]; canRequest: boolean } | null>(null);
  const [disc, setDisc] = React.useState<Integration | null>(null);
  const connect = (it: Integration) => run(`c:${it.id}`, (key) => g7Api("POST", `/admin/integrations/${it.id}/connect`, {}, key), {
    handle: (e) => {
      if (e.code !== "CAPABILITY_UNAVAILABLE") return false;
      const det = (e.details ?? {}) as { requirements?: string[]; can_request_evaluation?: boolean };
      setExplain({ it, message: e.message, requirements: det.requirements ?? it.requirements, canRequest: Boolean(det.can_request_evaluation) });
      list.reload();
      return true;
    }
  });
  const items = full ? list.data ?? [] : (list.data ?? []).slice(0, 3);
  return (
    <Card title="Tích hợp hệ thống bên ngoài" icon={<Plug className="h-5 w-5" />} actions={onMore ? <Button size="sm" variant="link" onClick={onMore}>Xem tất cả <ArrowRight className="h-4 w-4" aria-hidden /></Button> : null} bodyClassName="p-0">
      {dialog}
      {list.error ? <div className="p-4"><ApiState state={list}>{() => null}</ApiState></div> : null}
      <ul className="divide-y divide-border">
        {items.map((it) => (
          <li key={it.id} className="flex flex-wrap items-center gap-3 px-5 py-4">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-subtle text-sm font-bold text-navy" aria-hidden>{it.name.slice(0, 2).toUpperCase()}</span>
            <span className="min-w-0 flex-1"><span className="block font-semibold text-navy">{it.name}</span><span className="text-sm text-muted">{it.description}</span>{it.evaluation_note && it.status === "evaluating" ? <span className="block text-xs text-muted">{it.evaluation_note}</span> : null}</span>
            <StatusBadge tone={INT_TONE[it.status] ?? "neutral"}>{it.status_label}</StatusBadge>
            {it.status === "not_connected" || it.status === "error" || it.status === "disabled" ? (
              <Button size="sm" variant="primary" loading={busy === `c:${it.id}`} disabledReason={canEdit ? null : "Cần quyền quản lý tích hợp"} onClick={() => connect(it)}>Kết nối</Button>
            ) : (
              <Button size="sm" onClick={() => setDisc(it)} disabledReason={canEdit ? null : "Cần quyền quản lý tích hợp"}>{it.status === "evaluating" ? "Huỷ đánh giá" : "Ngắt kết nối"}</Button>
            )}
          </li>
        ))}
      </ul>
      {full ? <p className="px-5 pb-4 text-xs text-muted">Tích hợp dùng OAuth hoặc tài khoản dịch vụ giới hạn quyền, thu hồi và luân chuyển khoá được; webhook ký xác thực, chống replay. Không bật sẵn chỉ vì có nút giao diện.</p> : null}
      {explain ? (
        <Modal open onClose={() => setExplain(null)} title={`Chưa kết nối được ${explain.it.name}`} footer={<><Button onClick={() => setExplain(null)}>Đóng</Button>{explain.canRequest ? <Button variant="primary" loading={busy === "ev"} onClick={async () => { const r = await run("ev", (key) => g7Api("POST", `/admin/integrations/${explain.it.id}/evaluate`, { expected_version: explain.it.version }, key), { success: "Đã đưa vào danh sách đánh giá", onConflict: list.reload }); if (r) { setExplain(null); list.reload(); } }}>Đưa vào danh sách đánh giá</Button> : null}</>}>
          <div className="space-y-3 text-sm">
            <Notice tone="warning">{explain.message}</Notice>
            <p className="font-semibold text-navy">Cần hoàn tất trước khi bật:</p>
            <ul className="list-disc space-y-1 pl-5">{explain.requirements.map((r) => <li key={r}>{r}</li>)}</ul>
          </div>
        </Modal>
      ) : null}
      <ConfirmDialog open={Boolean(disc)} onClose={() => setDisc(null)} title={`${disc?.status === "evaluating" ? "Huỷ đánh giá" : "Ngắt kết nối"} ${disc?.name ?? ""}`} description="Thu hồi khoá truy cập và dừng đồng bộ. Dữ liệu đã đồng bộ không bị xoá." confirmLabel="Xác nhận" tone="danger" requireReason loading={busy === "disc"} onConfirm={async (reason) => { const r = await run("disc", (key) => g7Api("POST", `/admin/integrations/${disc!.id}/disconnect`, { reason, expected_version: disc!.version }, key), { success: "Đã cập nhật tích hợp", onConflict: list.reload }); if (r) { setDisc(null); list.reload(); } }} />
    </Card>
  );
}

// ============================================================== Nhật ký truy cập

const ACTION_FILTERS: { key: string; label: string }[] = [
  { key: "", label: "Mọi hành động" }, { key: "session", label: "Đăng nhập, phiên" }, { key: "member", label: "Thành viên, vai trò" }, { key: "security", label: "Cài đặt bảo mật" },
  { key: "file", label: "Tệp" }, { key: "report", label: "Xuất báo cáo" }, { key: "access_grant", label: "Truy cập điều tra" }, { key: "investigation", label: "Đọc theo quyền điều tra" }, { key: "ai_", label: "AI và tự động hoá" }, { key: "backup", label: "Sao lưu" }, { key: "integration", label: "Tích hợp" }
];

function AuditCard({ full, onMore }: { full?: boolean; onMore?: () => void }) {
  const [f, setF] = React.useState({ action: "", from: "", to: "", outcome: "" });
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [rows, setRows] = React.useState<AuditRow[]>([]);
  const data = useApi<AuditRow[]>(`/admin/audit${qs({ ...f, cursor, limit: full ? 30 : 5 })}`);
  React.useEffect(() => { setRows([]); setCursor(null); }, [f.action, f.from, f.to, f.outcome]);
  React.useEffect(() => { if (data.data) setRows((x) => (cursor ? [...x, ...data.data!.filter((n) => !x.some((o) => o.id === n.id))] : data.data!)); }, [data.data, cursor]);
  const cols: Column<AuditRow>[] = [
    { key: "at", header: "Thời gian", cell: (r) => <span className="whitespace-nowrap text-xs">{dmy(r.at)} {timeOf(r.at)}</span> },
    { key: "actor", header: "Thành viên", cell: (r) => <span className="text-sm">{r.actor?.display_name ?? (r.actor_type === "system" ? "Hệ thống" : "Không rõ")}</span> },
    { key: "action", header: "Hành động", cell: (r) => <span className="text-sm"><span className="flex items-center gap-1 font-semibold text-navy">{r.outcome === "denied" ? <X className="h-3.5 w-3.5 text-danger" aria-label="Bị từ chối" /> : <Check className="h-3.5 w-3.5 text-success" aria-label="Cho phép" />}{r.action_label}</span>{full ? <span className="block text-xs text-muted">{r.summary}{r.reason ? ` · Lý do: ${r.reason}` : ""}</span> : null}</span> },
    { key: "device", header: "Thiết bị / IP", cell: (r) => <span className="text-xs text-muted">{[r.device, r.ip].filter(Boolean).join(" · ") || "Không ghi"}</span> }
  ];
  return (
    <Card title={full ? "Nhật ký truy cập" : "Nhật ký truy cập gần đây"} icon={<ScrollText className="h-5 w-5" />} actions={onMore ? <Button size="sm" variant="link" onClick={onMore}>Xem đầy đủ <ArrowRight className="h-4 w-4" aria-hidden /></Button> : null} bodyClassName={full ? "space-y-4" : "p-0"}>
      {full ? (
        <div className="flex flex-wrap gap-3">
          <Select aria-label="Lọc hành động" className="w-auto min-w-[200px]" value={f.action} onChange={(e) => setF((x) => ({ ...x, action: e.target.value }))}>{ACTION_FILTERS.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}</Select>
          <Field label="Từ ngày" htmlFor="au-from" className="w-auto"><Input id="au-from" type="date" value={f.from} onChange={(e) => setF((x) => ({ ...x, from: e.target.value }))} /></Field>
          <Field label="Đến ngày" htmlFor="au-to" className="w-auto"><Input id="au-to" type="date" value={f.to} onChange={(e) => setF((x) => ({ ...x, to: e.target.value }))} /></Field>
          <Select aria-label="Kết quả" className="w-auto self-end" value={f.outcome} onChange={(e) => setF((x) => ({ ...x, outcome: e.target.value }))}><option value="">Cho phép và từ chối</option><option value="allowed">Cho phép</option><option value="denied">Bị từ chối</option></Select>
        </div>
      ) : null}
      {data.error ? <div className={full ? "" : "p-4"}><ApiState state={data}>{() => null}</ApiState></div> : (
        <DataTable columns={cols} rows={rows} rowKey={(r) => r.id} loading={data.loading && !rows.length} dense={!full} caption="Nhật ký truy cập" empty={<EmptyHint title="Không có bản ghi phù hợp" />} mobileCard={(r) => <div className="text-sm"><p className="font-semibold text-navy">{r.action_label}</p><p className="text-xs text-muted">{r.actor?.display_name ?? "Hệ thống"} · {dmy(r.at)} {timeOf(r.at)}</p><p className="text-xs text-muted">{[r.device, r.ip].filter(Boolean).join(" · ")}</p></div>} />
      )}
      {full && data.page?.next_cursor ? <div className="flex justify-center"><Button loading={data.loading} onClick={() => setCursor(data.page!.next_cursor)}>Tải thêm</Button></div> : null}
    </Card>
  );
}

// ============================================================== Sao lưu & khôi phục

function RestoreResult({ r }: { r: Restore }) {
  return (
    <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
      <p className="flex flex-wrap items-center gap-2"><StatusBadge tone={r.status === "succeeded" ? "success" : "danger"}>{r.status_label}</StatusBadge><span className="text-muted">{dmy(r.started_at)} {timeOf(r.started_at)} · {r.run_by?.display_name ?? ""}</span></p>
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-md bg-subtle px-3 py-2"><p className="text-xs text-muted">RPO đo được</p><p className="font-bold text-navy">{minutesText(r.rpo_minutes)}</p></div>
        <div className="rounded-md bg-subtle px-3 py-2"><p className="text-xs text-muted">RTO đo được</p><p className="font-bold text-navy">{r.duration_ms !== null && r.duration_ms < 60_000 ? `${(r.duration_ms / 1000).toLocaleString("vi-VN", { maximumFractionDigits: 1 })} giây` : minutesText(r.rto_minutes)}</p></div>
      </div>
      <ul className="space-y-1">
        {r.checks.map((c) => <li key={c.key} className="flex items-start gap-2">{c.ok ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-label="Đạt" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-label="Không đạt" />}<span>{c.label}</span></li>)}
      </ul>
      {r.note ? <p className="text-xs text-muted">{r.note}</p> : null}
    </div>
  );
}

function BackupCard({ d, onChanged, onMore }: { d: SecResp; onChanged: () => void; onMore: () => void }) {
  const { run, busy, dialog } = useMutate();
  const [result, setResult] = React.useState<Restore | null>(null);
  const last = result ?? d.last_restore_test;
  return (
    <Card title="Sao lưu & khôi phục" icon={<HardDriveDownload className="h-5 w-5" />} actions={<Button size="sm" variant="link" onClick={onMore}>Chi tiết <ArrowRight className="h-4 w-4" aria-hidden /></Button>}>
      {dialog}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm">
          <p className="font-semibold text-navy">Kiểm tra sao lưu định kỳ</p>
          <p className="text-muted">Lần kiểm tra gần nhất: {last ? `${dmy(last.started_at)} ${timeOf(last.started_at)}` : "chưa có"}</p>
          <p className="text-muted">Bản sao lưu gần nhất: {d.last_backup ? `${dmy(d.last_backup.started_at)} ${timeOf(d.last_backup.started_at)}` : "chưa có"}</p>
        </div>
        <Button variant="primary" icon={<RefreshCw className="h-4 w-4" />} loading={busy === "rt"} disabledReason={d.can.backup ? null : "Cần quyền sao lưu"} onClick={async () => { const r = await run("rt", (key) => g7Api<Restore>("POST", "/admin/restore-tests", {}, key), {}); if (r) { setResult(r.data); onChanged(); } }}>Kiểm tra ngay</Button>
      </div>
      {busy === "rt" ? <p className="mt-3 text-sm text-muted">Đang khôi phục bản sao lưu vào cơ sở dữ liệu tách biệt và đối chiếu số dòng, quyền…</p> : null}
      {last ? <div className="mt-3"><RestoreResult r={last} /></div> : null}
    </Card>
  );
}

function BackupTab({ canRun }: { canRun: boolean }) {
  const b = useApi<BackupsResp>("/admin/backups");
  const { run, busy, dialog } = useMutate();
  return (
    <ApiState state={b}>
      {(d) => (
        <div className="space-y-5">
          {dialog}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="rounded-lg border border-border bg-surface p-5 shadow-card"><p className="text-sm text-muted">Lịch sao lưu</p><p className="mt-1 text-xl font-extrabold text-navy">{d.policy.schedule_label}</p></div>
            <div className="rounded-lg border border-border bg-surface p-5 shadow-card"><p className="text-sm text-muted">RPO hiện tại (từ bản gần nhất)</p><p className="mt-1 text-xl font-extrabold text-navy">{minutesText(d.current_rpo_minutes)}</p><p className="text-xs text-muted">Mục tiêu {minutesText(d.policy.rpo_target_minutes)}</p></div>
            <div className="rounded-lg border border-border bg-surface p-5 shadow-card"><p className="text-sm text-muted">Mục tiêu RTO</p><p className="mt-1 text-xl font-extrabold text-navy">{minutesText(d.policy.rto_target_minutes)}</p><p className="text-xs text-muted">{d.policy.note}</p></div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" icon={<RefreshCw className="h-4 w-4" />} loading={busy === "rt"} disabledReason={canRun ? null : "Cần quyền sao lưu"} onClick={async () => { if (await run("rt", (key) => g7Api("POST", "/admin/restore-tests", {}, key), { success: "Đã chạy kiểm thử khôi phục" })) b.reload(); }}>Kiểm tra khôi phục ngay</Button>
            <Button icon={<Database className="h-4 w-4" />} loading={busy === "bk"} disabledReason={canRun ? null : "Cần quyền sao lưu"} onClick={async () => { if (await run("bk", (key) => g7Api("POST", "/admin/backups/run", {}, key), { success: "Đã sao lưu" })) b.reload(); }}>Sao lưu ngay</Button>
          </div>
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
            <Card title="Kiểm thử khôi phục" bodyClassName="space-y-3">{d.restore_tests.length ? d.restore_tests.map((r) => <RestoreResult key={r.id} r={r} />) : <EmptyHint title="Chưa có kiểm thử khôi phục" />}</Card>
            <Card title="Bản sao lưu" bodyClassName="p-0">
              <DataTable
                columns={[
                  { key: "at", header: "Thời gian", cell: (x) => <span className="text-xs">{dmy(x.started_at)} {timeOf(x.started_at)}</span> },
                  { key: "kind", header: "Loại", cell: (x) => x.kind_label },
                  { key: "size", header: "Dung lượng", align: "right", cell: (x) => (x.size_bytes === null ? "" : fileSize(x.size_bytes)) },
                  { key: "rows", header: "Số dòng", align: "right", cell: (x) => (x.row_counts ? Object.values(x.row_counts).reduce((a, n) => a + n, 0).toLocaleString("vi-VN") : "") },
                  { key: "st", header: "Trạng thái", cell: (x) => <StatusBadge tone={x.status === "succeeded" ? "success" : x.status === "failed" ? "danger" : "pending"}>{x.status_label}</StatusBadge> },
                  { key: "rs", header: "Khôi phục thử", cell: (x) => (x.restorable ? <span className="text-xs text-success">Có tệp dữ liệu</span> : <span className="text-xs text-muted">Bản ghi minh hoạ</span>) }
                ] as Column<Backup>[]}
                rows={d.backups}
                rowKey={(x) => x.id}
                dense
                caption="Danh sách bản sao lưu"
                mobileCard={(x) => <div className="flex items-center justify-between text-sm"><span>{dmy(x.started_at)} {timeOf(x.started_at)} · {x.kind_label}</span><StatusBadge tone={x.status === "succeeded" ? "success" : "danger"}>{x.status_label}</StatusBadge></div>}
              />
            </Card>
          </div>
        </div>
      )}
    </ApiState>
  );
}

// ============================================================== Cảnh báo bảo mật

function AlertsCard({ canResolve }: { canResolve: boolean }) {
  const list = useApi<Alert[]>("/admin/security-alerts?status=all");
  const [resolve, setResolve] = React.useState<Alert | null>(null);
  const { run, busy, dialog } = useMutate();
  const items = (list.data ?? []).slice(0, 5);
  return (
    <Card title="Cảnh báo bảo mật" icon={<ShieldAlert className="h-5 w-5" />} bodyClassName="p-0">
      {dialog}
      {list.error ? <div className="p-4"><ApiState state={list}>{() => null}</ApiState></div> : items.length ? (
        <ul className="divide-y divide-border">
          {items.map((a) => (
            <li key={a.id} className="flex flex-wrap items-start justify-between gap-2 px-5 py-3 text-sm">
              <span className="min-w-0"><span className="font-semibold text-navy">{a.kind_label}</span>{a.member ? ` · ${a.member.display_name}` : ""}<span className="block text-xs text-muted">{a.detail}</span>{a.resolution_note ? <span className="block text-xs text-muted">Đã xử lý: {a.resolution_note}</span> : null}</span>
              {a.status === "open" ? <Button size="sm" onClick={() => setResolve(a)} disabledReason={canResolve ? null : "Cần quyền quản trị bảo mật"}>Đánh dấu đã xử lý</Button> : <StatusBadge tone="success">Đã xử lý</StatusBadge>}
            </li>
          ))}
        </ul>
      ) : <EmptyHint title="Không có cảnh báo" />}
      <ConfirmDialog open={Boolean(resolve)} onClose={() => setResolve(null)} title="Xử lý cảnh báo" confirmLabel="Lưu" requireReason loading={busy === "res"} onConfirm={async (note) => { if (await run("res", (key) => g7Api("POST", `/admin/security-alerts/${resolve!.id}/resolve`, { note }, key), { success: "Đã xử lý cảnh báo" })) { setResolve(null); list.reload(); } }} />
    </Card>
  );
}

// ============================================================== Truy cập điều tra

function InvestigationTab() {
  const { can } = useSession();
  const grants = useApi<Grant[]>("/admin/access-grants");
  const { run, busy, dialog } = useMutate();
  const [decide, setDecide] = React.useState<{ g: Grant; action: "approve" | "reject" | "revoke" } | null>(null);
  const [read, setRead] = React.useState<Grant | null>(null);
  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
      {dialog}
      <Card title="Yêu cầu truy cập điều tra" subtitle="Quyền riêng, có lý do, thời hạn, phê duyệt bởi người khác và nhật ký từng lần đọc" bodyClassName="p-0">
        <ApiState state={grants}>
          {(list) => list.length ? (
            <ul className="divide-y divide-border">
              {list.map((g) => (
                <li key={g.id} className="space-y-2 px-5 py-4 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <PersonLabel member={g.requester as any} sub={`Yêu cầu ${dmy(g.created_at)} ${timeOf(g.created_at)} · ${g.duration_hours} giờ`} />
                    <StatusBadge tone={g.active ? "success" : g.status === "requested" ? "warning" : g.status === "rejected" ? "danger" : "neutral"}>{g.status_label}</StatusBadge>
                  </div>
                  <p><span className="font-semibold text-navy">Phạm vi: </span>{g.targets.map((t) => t.label).join(", ")}{g.subject ? ` · Người liên quan: ${g.subject.display_name}` : ""}</p>
                  <p><span className="font-semibold text-navy">Lý do: </span>{g.reason}</p>
                  {g.active ? <p className="text-xs text-muted">Hiệu lực tới {timeOf(g.expires_at)} {dmy(g.expires_at)} · duyệt bởi {g.approved_by?.display_name ?? ""}</p> : null}
                  {g.decision_reason ? <p className="text-xs text-muted">Ghi chú quyết định: {g.decision_reason}</p> : null}
                  <div className="flex flex-wrap gap-2">
                    {g.can_approve ? <><Button size="sm" variant="primary" onClick={() => setDecide({ g, action: "approve" })}>Duyệt</Button><Button size="sm" variant="danger" onClick={() => setDecide({ g, action: "reject" })}>Từ chối</Button></> : null}
                    {g.status === "requested" && !g.can_approve && can("content.investigate.approve") ? <span className="text-xs text-muted">Người yêu cầu không tự duyệt yêu cầu của mình.</span> : null}
                    {g.can_read ? <Button size="sm" icon={<Eye className="h-4 w-4" />} onClick={() => setRead(g)}>Xem nội dung</Button> : null}
                    {g.can_revoke ? <Button size="sm" variant="ghost" onClick={() => setDecide({ g, action: "revoke" })}>Thu hồi</Button> : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : <EmptyHint icon={<KeyRound className="h-6 w-6" />} title="Chưa có yêu cầu truy cập điều tra" />}
        </ApiState>
      </Card>
      {can("content.investigate.request") ? <GrantRequestForm onCreated={grants.reload} /> : <Card title="Lập yêu cầu"><p className="text-sm text-muted">Bạn không có quyền lập yêu cầu truy cập điều tra.</p></Card>}
      <ConfirmDialog
        open={Boolean(decide)}
        onClose={() => setDecide(null)}
        title={decide?.action === "approve" ? "Duyệt truy cập điều tra" : decide?.action === "reject" ? "Từ chối truy cập điều tra" : "Thu hồi truy cập điều tra"}
        description={decide?.action === "approve" ? `Người yêu cầu đọc được nội dung ${decide.g.targets.length} hội thoại trong ${decide.g.duration_hours} giờ kể từ lúc duyệt. Mọi lần đọc được ghi nhật ký. Thao tác cần xác thực lại.` : "Ghi lý do vào nhật ký."}
        confirmLabel={decide?.action === "approve" ? "Duyệt" : decide?.action === "reject" ? "Từ chối" : "Thu hồi"}
        tone={decide?.action === "approve" ? "primary" : "danger"}
        requireReason
        loading={busy === "dec"}
        onConfirm={async (reason) => {
          const d = decide!;
          const body = d.action === "revoke" ? { reason } : { reason, expected_version: d.g.version };
          const r = await run("dec", (key) => g7Api("POST", `/admin/access-grants/${d.g.id}/${d.action}`, body, key), { success: "Đã cập nhật yêu cầu", onConflict: grants.reload }, d.action !== "revoke");
          if (r) { setDecide(null); grants.reload(); }
        }}
      />
      {read ? <GrantReader g={read} onClose={() => setRead(null)} /> : null}
    </div>
  );
}

function GrantRequestForm({ onCreated }: { onCreated: () => void }) {
  const [subject, setSubject] = React.useState<MemberLite[]>([]);
  const [targets, setTargets] = React.useState<string[]>([]);
  const [reason, setReason] = React.useState("");
  const [hours, setHours] = React.useState("24");
  const convs = useApi<{ id: string; kind: string; label: string }[]>(subject[0] ? `/admin/investigation-targets?member_id=${subject[0].id}` : null);
  const { run, busy, dialog } = useMutate();
  React.useEffect(() => { setTargets([]); }, [subject[0]?.id]);
  const invalid = !targets.length ? "Chọn hội thoại cần rà soát" : reason.trim().length < 20 ? "Nêu lý do cụ thể (ít nhất 20 ký tự)" : null;
  return (
    <Card title="Lập yêu cầu truy cập điều tra" icon={<KeyRound className="h-5 w-5" />}>
      {dialog}
      <div className="space-y-4">
        <Notice tone="info">Chính sách điều tra nội bộ cần được doanh nghiệp thông báo và rà soát. Người duyệt phải là người khác (Giám đốc). Quyền tự hết hạn.</Notice>
        <MemberPicker label="Người liên quan" value={subject} onChange={(v) => setSubject(v.slice(-1))} />
        {subject[0] ? (
          <fieldset>
            <legend className="mb-2 text-sm font-semibold text-navy">Hội thoại cần rà soát (chỉ tên, không nội dung)</legend>
            {convs.loading ? <p className="text-sm text-muted">Đang tải…</p> : convs.error ? <p className="text-sm text-danger">{convs.error.message}</p> : (convs.data ?? []).length ? (
              <div className="max-h-56 space-y-1 overflow-y-auto">{(convs.data ?? []).map((c) => <Checkbox key={c.id} label={c.label} checked={targets.includes(c.id)} onChange={(v) => setTargets((x) => (v ? [...x, c.id].slice(0, 10) : x.filter((y) => y !== c.id)))} />)}</div>
            ) : <p className="text-sm text-muted">Người này chưa tham gia hội thoại nào.</p>}
          </fieldset>
        ) : null}
        <Field label="Thời hạn" htmlFor="gr-hours"><Select id="gr-hours" value={hours} onChange={(e) => setHours(e.target.value)}>{[1, 4, 8, 24, 48, 72].map((h) => <option key={h} value={h}>{h} giờ</option>)}</Select></Field>
        <Field label="Lý do điều tra" htmlFor="gr-reason" required hint="Ví dụ: số hồ sơ khiếu nại, căn cứ quy chế"><Textarea id="gr-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <Button variant="primary" loading={busy === "req"} disabledReason={invalid} onClick={async () => {
          const r = await run("req", (key) => g7Api("POST", "/admin/access-grants", { scope: "conversation", subject_member_id: subject[0]?.id ?? null, target_ids: targets, reason: reason.trim(), duration_hours: Number(hours) }, key), { success: "Đã gửi yêu cầu, chờ người khác duyệt" }, true);
          if (r) { setReason(""); setTargets([]); onCreated(); }
        }}>Gửi yêu cầu</Button>
      </div>
    </Card>
  );
}

function GrantReader({ g, onClose }: { g: Grant; onClose: () => void }) {
  const [conv, setConv] = React.useState(g.targets[0]?.id ?? "");
  const data = useApi<{ conversation: { name: string | null }; expires_at: string; items: { id: string; sender: MemberLite | null; body: string; recalled: boolean; file_count: number; created_at: string }[] }>(conv ? `/admin/access-grants/${g.id}/messages?conversation_id=${conv}` : null);
  return (
    <Modal open onClose={onClose} title="Nội dung theo quyền điều tra" size="lg">
      <div className="space-y-3">
        <Notice tone="warning">Mỗi lần mở được ghi nhật ký. Quyền hết hạn lúc {timeOf(g.expires_at)} {dmy(g.expires_at)}. Không sao chép nội dung ra ngoài phạm vi điều tra.</Notice>
        {g.targets.length > 1 ? <Select aria-label="Chọn hội thoại" value={conv} onChange={(e) => setConv(e.target.value)}>{g.targets.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</Select> : null}
        <ApiState state={data}>
          {(d) => d.items.length ? (
            <ul className="space-y-2">
              {d.items.map((m) => (
                <li key={m.id} className={cn("rounded-lg border border-border p-3 text-sm", m.recalled && "bg-subtle")}>
                  <p className="text-xs text-muted">{m.sender?.display_name ?? "Hệ thống"} · {dmy(m.created_at)} {timeOf(m.created_at)}{m.file_count ? ` · ${m.file_count} tệp` : ""}</p>
                  <p className="whitespace-pre-wrap">{m.recalled ? "Tin đã thu hồi" : m.body}</p>
                </li>
              ))}
            </ul>
          ) : <EmptyHint title="Hội thoại chưa có tin nhắn" />}
        </ApiState>
      </div>
    </Modal>
  );
}
