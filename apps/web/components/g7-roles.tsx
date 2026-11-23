"use client";
/**
 * Thành phần M31: sửa vai trò (mặc định từ chối, cần xác thực lại), nghỉ việc/khoá có bàn giao (AC06), danh sách chia sẻ bản ghi
 * với thu hồi có hiệu lực ngay (AC20). Máy chủ luôn kiểm tra lại quyền; giao diện chỉ khoá nút kèm lý do.
 */
import * as React from "react";
import Link from "next/link";
import { Ban, Share2, UserX } from "lucide-react";
import { Button, Checkbox, ConfirmDialog, Field, Modal, Notice, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { ApiState } from "@/components/page";
import { EmptyHint, MemberPicker, PersonLabel, useStepUp, type MemberLite } from "@/components/common";
import { ApiError, api, useAction, useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { dmy, timeOf } from "@/lib/format";

export interface RoleDefView { key: string; label: string; description: string; scope: string; scope_label: string; permissions: string[] }
export interface MemberRow {
  id: string; full_name: string; display_name: string; email: string; title: string | null; team_id: string | null; team_name: string | null; avatar_color: string | null;
  status: string; on_leave: boolean; kind: string; accepts_leads: boolean; left_at: string | null; membership_status: string; valid_to: string | null; version: number;
  roles: string[]; role_labels: string[]; scope: string; led_teams: string[]; open_leads: number; open_opportunities: number; active_sessions: number; is_me: boolean;
}
export interface StagedRoles { roles: string[]; reason: string; version: number }

export function EditRolesModal({ member, roles, staged, onClose, onStage }: { member: MemberRow; roles: RoleDefView[]; staged?: StagedRoles; onClose: () => void; onStage: (s: StagedRoles) => void }) {
  const [sel, setSel] = React.useState<string[]>(staged?.roles ?? member.roles);
  const [reason, setReason] = React.useState(staged?.reason ?? "");
  const content = sel.some((r) => ["sales", "team_lead", "sales_director", "cskh", "finance", "marketing"].includes(r));
  return (
    <Modal open onClose={onClose} title={`Vai trò của ${member.display_name}`} size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" disabledReason={!sel.length ? "Chọn ít nhất một vai trò" : reason.trim().length < 5 ? "Ghi lý do (tối thiểu 5 ký tự)" : null} onClick={() => onStage({ roles: sel, reason: reason.trim(), version: member.version })}>Đưa vào danh sách lưu</Button></>}>
      <div className="space-y-3">
        <Notice tone="info">Mặc định từ chối: chỉ cấp vai trò cần thiết. Quyền đọc nội dung khách hàng của quản trị kỹ thuật phải được cấp riêng.</Notice>
        <fieldset className="space-y-2">
          <legend className="sr-only">Vai trò</legend>
          {roles.map((r) => <Checkbox key={r.key} label={r.label} description={`${r.scope_label}. ${r.description}`} checked={sel.includes(r.key)} onChange={(v) => setSel((x) => (v ? [...x, r.key] : x.filter((y) => y !== r.key)))} />)}
        </fieldset>
        {content && member.roles.includes("it_admin") ? <Notice tone="warning">Đang cấp quyền nội dung khách hàng cho tài khoản quản trị kỹ thuật; thao tác được ghi nhật ký.</Notice> : null}
        <Field label="Lý do thay đổi" htmlFor="g7-role-reason" required><Textarea id="g7-role-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

export function OffboardModal({ member, onClose, onDone }: { member: MemberRow; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const stepUp = useStepUp();
  const [mode, setMode] = React.useState<"left" | "locked">(member.status === "left" ? "left" : "locked");
  const [to, setTo] = React.useState<MemberLite[]>([]);
  const [reason, setReason] = React.useState("");
  const [err, setErr] = React.useState<ApiError | null>(null);
  const run = useAction(async (key: string) => {
    try {
      const r = await api.post<{ handed_over: { leads: number; opportunities: number; customers: number; activities: number }; sessions_revoked: number }>(`/admin/members/${member.id}/offboard`, { mode, handover_to_member_id: to[0]?.id, reason }, key);
      toast.push({ tone: "success", title: mode === "left" ? "Đã xử lý nghỉ việc" : "Đã khoá tài khoản", detail: `Bàn giao ${r.data.handed_over.leads} lead, ${r.data.handed_over.opportunities} cơ hội, ${r.data.handed_over.customers} khách; thu hồi ${r.data.sessions_revoked} phiên` });
      onDone();
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });
  return (
    <Modal open onClose={onClose} title={`Nghỉ việc hoặc khoá · ${member.display_name}`} size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="danger" icon={<UserX className="h-4 w-4" />} loading={run.pending} disabledReason={!to.length ? "Chọn người nhận bàn giao" : reason.trim().length < 5 ? "Ghi lý do (tối thiểu 5 ký tự)" : null} onClick={() => stepUp.ensure(() => void run.run())}>Xác nhận</Button></>}>
      <div className="space-y-3">
        <Notice tone="warning">Thu hồi mọi phiên đăng nhập ngay, ngừng nhận lead mới. {member.open_leads} lead mở và {member.open_opportunities} cơ hội mở sẽ bàn giao có lịch sử; không xoá lịch sử.</Notice>
        {err ? <Notice tone="danger">{err.message}</Notice> : null}
        <Field label="Hình thức" htmlFor="g7-off-mode">
          <Select id="g7-off-mode" value={mode} onChange={(e) => setMode(e.target.value as "left" | "locked")}>
            <option value="locked">Khoá tài khoản (tạm thời)</option>
            <option value="left">Nghỉ việc</option>
          </Select>
        </Field>
        <Field label="Người nhận bàn giao" required error={err?.fieldErrors?.handover_to_member_id}>
          <MemberPicker value={to} onChange={setTo} exclude={[member.id]} label="Người nhận bàn giao" />
        </Field>
        <Field label="Lý do" htmlFor="g7-off-reason" required><Textarea id="g7-off-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
      {stepUp.dialog}
    </Modal>
  );
}

interface ShareRow { id: string; object_type: string; object_id: string; object_label: string | null; object_readable: boolean; link: string | null; member: MemberLite | null; team: { id: string; name: string } | null; access: string; reason: string; granted_by: MemberLite | null; granted_at: string; expires_at: string | null; revoked_at: string | null; revoked_by: MemberLite | null; state: string; can_revoke: boolean }
const TYPE_LABEL: Record<string, string> = { lead: "Lead", customer: "Khách hàng", opportunity: "Cơ hội" };
const STATE: Record<string, { label: string; tone: "success" | "neutral" | "warning" }> = { active: { label: "Còn hiệu lực", tone: "success" }, revoked: { label: "Đã thu hồi", tone: "neutral" }, expired: { label: "Hết hạn", tone: "warning" } };

export function SharesPanel() {
  const toast = useToast();
  const st = useApi<ShareRow[]>("/shares");
  const [revoking, setRevoking] = React.useState<ShareRow | null>(null);
  const revoke = useAction(async (key: string, id: string, reason: string) => {
    await api.post(`/shares/${id}/revoke`, { reason }, key);
    toast.push({ tone: "success", title: "Đã thu hồi chia sẻ", detail: "Có hiệu lực ngay ở API, tìm kiếm, xuất dữ liệu và AI" });
    setRevoking(null);
    st.reload();
  });
  return (
    <div>
      <Notice tone="info" className="mb-4"><span className="inline-flex items-center gap-1.5"><Share2 className="h-4 w-4" aria-hidden />Chia sẻ tạo ở hồ sơ bản ghi (người cấp cần quyền sửa). Bản ghi ngoài phạm vi đọc của bạn chỉ hiện mã hệ thống.</span></Notice>
      <ApiState state={st} skeletonRows={4}>
        {(rows) => rows.length ? (
          <ul className="divide-y divide-border">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold uppercase text-muted">{TYPE_LABEL[r.object_type]}</span>
                    {r.object_label && r.link ? <Link href={r.link} className="font-semibold text-navy hover:text-primary">{r.object_label}</Link> : <span className="font-mono text-sm text-muted">{r.object_id} (ngoài phạm vi đọc của bạn)</span>}
                    <StatusBadge tone={STATE[r.state]?.tone ?? "neutral"}>{STATE[r.state]?.label ?? r.state}</StatusBadge>
                    <StatusBadge tone="info">{r.access === "edit" ? "Được sửa" : "Chỉ xem"}</StatusBadge>
                  </p>
                  <p className="mt-0.5 text-sm text-text">Cho {r.member?.display_name ?? r.team?.name ?? "chưa rõ"} · lý do: {r.reason}</p>
                  <p className="text-xs text-muted">Cấp bởi {r.granted_by?.display_name ?? "chưa rõ"} {timeOf(r.granted_at)} {dmy(r.granted_at)}{r.expires_at ? ` · hết hạn ${dmy(r.expires_at)}` : ""}{r.revoked_at ? ` · thu hồi ${dmy(r.revoked_at)} bởi ${r.revoked_by?.display_name ?? ""}` : ""}</p>
                </div>
                <Button size="sm" variant="danger" icon={<Ban className="h-3.5 w-3.5" />} disabledReason={r.state !== "active" ? "Chia sẻ không còn hiệu lực" : r.can_revoke ? null : "Chỉ người cấp, người sửa được bản ghi hoặc quản trị vai trò"} onClick={() => setRevoking(r)}>Thu hồi</Button>
              </li>
            ))}
          </ul>
        ) : <EmptyHint title="Chưa có chia sẻ bản ghi" description="Chia sẻ có lý do, người cấp và hạn; thu hồi có hiệu lực ngay." />}
      </ApiState>
      <ConfirmDialog open={Boolean(revoking)} onClose={() => setRevoking(null)} title="Thu hồi chia sẻ" confirmLabel="Thu hồi" tone="danger" requireReason loading={revoke.pending} onConfirm={(reason) => revoking && void revoke.run(revoking.id, reason)} description="Người nhận mất quyền đọc ngay ở API, tìm kiếm, xuất dữ liệu, tệp và Trợ lý AI (kể cả lịch sử hội thoại)." />
    </div>
  );
}

export function MemberCell({ m }: { m: MemberRow }) {
  return <PersonLabel member={{ id: m.id, display_name: m.display_name, full_name: m.full_name, title: m.title, avatar_color: m.avatar_color, status: m.status, on_leave: m.on_leave }} sub={`${m.title ?? ""}${m.team_name ? ` · ${m.team_name}` : ""}`} />;
}

export function useCanEditRoles() {
  const { can } = useSession();
  return can("admin.roles");
}
