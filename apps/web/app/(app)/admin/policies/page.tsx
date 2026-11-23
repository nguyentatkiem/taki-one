"use client";
/**
 * M31 Quy tắc phê duyệt và phân quyền: vai trò, hạn mức, pháp nhân, uỷ quyền, ngày hiệu lực, audit.
 * "Lưu bản cấu hình" = gửi đề xuất bộ quy tắc mới để giám đốc duyệt (MFA); chỉ khi được duyệt mới kích hoạt bộ mới.
 * Quyền duyệt và thực hiện tiền tách biệt; thay tài khoản nhận phải xác minh độc lập; quản trị kỹ thuật không có quyền tiền mặc định.
 */
import * as React from "react";
import Link from "next/link";
import { Pencil, Plus, Save, Trash2, UserCog, UserPlus, XCircle } from "lucide-react";
import { AuditTimeline, Button, Card, Checkbox, ConfirmDialog, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { MemberPicker, NoteBox, PersonLabel, SimpleTable, TimeText, useStepUp, type MemberLite } from "@/components/common";
import { AdminTabs } from "@/components/g6-ui";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dmy, money, timeOf } from "@/lib/format";

interface PolicyInput { object_type: string; legal_entity_id: string | null; min_amount: string | null; max_amount: string | null; approver_roles: string[]; require_step_up: boolean; allow_self: boolean; separate_executor: boolean; description: string }
interface Policy extends PolicyInput { id: string; type_label: string; legal_entity_label: string; approver_role_labels: string[]; rule_text: string; effective_from: string; policy_set_version: number; approved_by_member: MemberLite | null }
interface Proposal { id: string; code: string; status: string; base_set_version: number; target_set_version: number; reason: string; version: number; content_hash: string; rule_count: number; requested_by_member: MemberLite | null; decided_by_member: MemberLite | null; decided_at: string | null; created_at: string; approval: { id: string; state: string; code: string } | null; mine: boolean; policies: PolicyInput[] }
interface Member { id: string; display_name: string; full_name: string; title: string | null; status: string; membership_status: string; roles: string[]; role_labels: string[]; legal_entities: string[]; version: number; is_me: boolean }
interface Delegation { id: string; from_member: MemberLite | null; to_member: MemberLite | null; object_type_labels: string[]; legal_entity_label: string; max_amount: string | null; starts_at: string; ends_at: string; reason: string; status: string; effective_now: boolean; revoked_at: string | null; can_revoke: boolean }
interface Data {
  set_version: number | null;
  effective_from: string | null;
  policies: Policy[];
  policy_types: { key: string; label: string; money: boolean }[];
  approver_roles: { key: string; label: string }[];
  proposals: Proposal[];
  controls: { key: string; label: string; handler: string; control: string }[];
  matrix: { action: string; label: string; note: string; roles: { key: string; label: string; perms: string[] }[] }[];
  roles: { key: string; label: string; scope: string; scope_label: string; description: string; permissions: string[]; money_permissions: number; members: number }[];
  members: Member[];
  delegations: Delegation[];
  delegable: { object_type: string; label: string; legal_entity_id: string | null; max_amount: string | null }[];
  legal_entities: { id: string; code: string; short_name: string }[];
  recent_changes: { id: string; actor_name: string | null; action: string; summary: string; reason: string | null; outcome: string; occurred_at: string }[];
  can: { propose: boolean; manage_roles: boolean; delegate: boolean; see_members: boolean };
}

const PROPOSAL_STATUS: Record<string, { label: string; tone: "pending" | "success" | "danger" | "neutral" | "warning" }> = { pending_approval: { label: "Chờ giám đốc duyệt", tone: "pending" }, changes_requested: { label: "Cần sửa", tone: "warning" }, approved: { label: "Đã kích hoạt", tone: "success" }, rejected: { label: "Từ chối", tone: "danger" }, withdrawn: { label: "Đã rút", tone: "neutral" }, superseded: { label: "Đã thay thế", tone: "neutral" } };

function toInput(p: PolicyInput): PolicyInput {
  return { object_type: p.object_type, legal_entity_id: p.legal_entity_id, min_amount: p.min_amount, max_amount: p.max_amount, approver_roles: [...p.approver_roles], require_step_up: p.require_step_up, allow_self: p.allow_self, separate_executor: p.separate_executor, description: p.description };
}

function range(p: Pick<PolicyInput, "min_amount" | "max_amount">) {
  if (!p.min_amount && !p.max_amount) return "Mọi mức tiền";
  if (!p.min_amount) return `Đến ${money(p.max_amount)}`;
  if (!p.max_amount) return `Trên ${money(p.min_amount)}`;
  return `Trên ${money(p.min_amount)} đến ${money(p.max_amount)}`;
}

function vnLocalToIso(v: string): string {
  return new Date(`${v}:00+07:00`).toISOString();
}

export default function PoliciesPage() {
  const toast = useToast();
  const stepUp = useStepUp();
  const state = useApi<Data>("/admin/policies");
  useRealtime(["approval.updated", "resync"], () => state.reload());
  const [draft, setDraft] = React.useState<PolicyInput[] | null>(null);
  const [revising, setRevising] = React.useState<Proposal | null>(null);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [saveOpen, setSaveOpen] = React.useState(false);
  const [roleFor, setRoleFor] = React.useState<Member | null>(null);
  const [roleSel, setRoleSel] = React.useState<string[]>([]);
  const [roleReason, setRoleReason] = React.useState("");
  const [dlgOpen, setDlgOpen] = React.useState(false);
  const [revoke, setRevoke] = React.useState<Delegation | null>(null);
  const [dlg, setDlg] = React.useState<{ to: MemberLite | null; types: string[]; le: string; max: string; start: string; end: string; reason: string }>({ to: null, types: [], le: "", max: "", start: "", end: "", reason: "" });

  const save = useAction(async (key: string, reason: string) => {
    try {
      return { ok: await (revising ? api.post(`/admin/policies/proposals/${revising.id}/revise`, { policies: draft, reason, expected_version: revising.version }, key) : api.post("/admin/policies/proposals", { policies: draft, reason }, key)), err: null };
    } catch (e) {
      return { ok: null, err: e as ApiError };
    }
  });
  const changeRoles = useAction(async (key: string) => api.post(`/admin/members/${roleFor!.id}/roles`, { roles: roleSel, reason: roleReason, expected_version: roleFor!.version }, key));
  const createDlg = useAction(async (key: string) => {
    try {
      return { ok: await api.post("/admin/delegations", { to_member_id: dlg.to?.id, object_types: dlg.types, legal_entity_id: dlg.le || null, max_amount: dlg.max.trim() || null, starts_at: vnLocalToIso(dlg.start), ends_at: vnLocalToIso(dlg.end), reason: dlg.reason }, key), err: null };
    } catch (e) {
      return { ok: null, err: e as ApiError };
    }
  });
  const doRevoke = useAction(async (key: string, reason: string) => api.post(`/admin/delegations/${revoke!.id}/revoke`, { reason }, key));
  const [dlgErr, setDlgErr] = React.useState<Record<string, string>>({});

  const d = state.data;
  const dirty = Boolean(draft && d && JSON.stringify(draft) !== JSON.stringify((revising ? revising.policies : d.policies).map(toInput)));
  const startEdit = (from?: Proposal) => {
    if (!d) return;
    setRevising(from ?? null);
    setDraft((from ? from.policies : d.policies).map(toInput));
    setErrors({});
  };
  const patch = (i: number, p: Partial<PolicyInput>) => setDraft((xs) => (xs ? xs.map((x, k) => (k === i ? { ...x, ...p } : x)) : xs));
  const err = (i: number, f: string) => errors[`policies.${i}.${f}`];
  const coverage = Object.entries(errors).filter(([k]) => k.startsWith("coverage.") || k === "_");
  return (
    <>
      <PageHeader
        code="M31"
        title="Quy tắc phê duyệt và phân quyền"
        subtitle="Vai trò · Phạm vi được cấp quyền"
        actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[260px]" icon={<Save className="h-4 w-4" />} disabledReason={!d?.can.propose ? "Cần quyền đề xuất quy tắc (trưởng tài chính hoặc giám đốc)" : !draft ? "Bấm Chỉnh sửa bản cấu hình trước" : !dirty ? "Chưa có thay đổi so với bản đang hiệu lực" : null} onClick={() => setSaveOpen(true)}>Lưu bản cấu hình</Button>}
      />
      <AdminTabs />
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
              <StatusBadge tone="info">Bộ quy tắc v{d.set_version ?? "?"}</StatusBadge>
              <span>Hiệu lực từ {dmy(d.effective_from)}</span>
              {state.meta?.as_of ? <span className="ml-auto">Cập nhật {dmy(state.meta.as_of)} · {timeOf(state.meta.as_of)}</span> : null}
            </div>
            <Card title="Quy tắc có phiên bản và người duyệt">
              <SimpleTable head={["Nghiệp vụ", "Người xử lý", "Kiểm soát"]} rows={d.controls.map((c) => [c.label, c.handler, c.control])} />
              <div className="mt-6"><NoteBox>Mỗi vai trò có phạm vi và hạn mức riêng. Người đề nghị không tự duyệt ngoại lệ của mình. Quyền duyệt và thực hiện tiền tách biệt; thay tài khoản nhận phải xác minh độc lập. Quản trị kỹ thuật không có quyền tiền mặc định.</NoteBox></div>
            </Card>

            <Card
              title={draft ? (revising ? `Sửa đề xuất ${revising.code}` : "Bản cấu hình đang soạn") : `Chi tiết bộ quy tắc v${d.set_version}`}
              subtitle={draft ? "Thay đổi chỉ có hiệu lực sau khi giám đốc duyệt (MFA)" : "Loại đối tượng · pháp nhân · khoảng tiền (tối thiểu < số tiền ≤ tối đa)"}
              actions={d.can.propose ? (draft ? <Button size="sm" variant="ghost" icon={<XCircle className="h-4 w-4" />} onClick={() => { setDraft(null); setRevising(null); setErrors({}); }}>Huỷ chỉnh sửa</Button> : <Button size="sm" icon={<Pencil className="h-4 w-4" />} disabledReason={d.proposals.some((p) => p.status === "pending_approval") ? "Đang có đề xuất chờ duyệt; sửa đề xuất đó" : null} onClick={() => startEdit()}>Chỉnh sửa bản cấu hình</Button>) : null}
            >
              {coverage.length ? <Notice tone="danger" title="Bộ quy tắc chưa hợp lệ" className="mb-4"><ul className="list-disc pl-4">{coverage.map(([k, v]) => <li key={k}>{v}</li>)}</ul></Notice> : null}
              {draft ? (
                <ul className="space-y-3">
                  {draft.map((p, i) => (
                    <li key={i} className="rounded-lg border border-border p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-bold text-navy">{d.policy_types.find((t) => t.key === p.object_type)?.label ?? p.object_type}{p.legal_entity_id ? ` · ${d.legal_entities.find((l) => l.id === p.legal_entity_id)?.short_name ?? p.legal_entity_id}` : ""}</p>
                        <span className="flex gap-1">
                          <Button size="sm" variant="ghost" icon={<Plus className="h-4 w-4" />} onClick={() => setDraft((xs) => xs ? [...xs.slice(0, i + 1), { ...p, min_amount: p.max_amount ?? p.min_amount, max_amount: null, description: `${p.description} (khoảng tiếp theo)` }, ...xs.slice(i + 1)] : xs)}>Thêm khoảng tiền</Button>
                          <Button size="sm" variant="ghost" icon={<Trash2 className="h-4 w-4" />} disabledReason={draft.filter((x) => x.object_type === p.object_type).length < 2 ? "Phải giữ ít nhất một quy tắc cho loại này" : null} onClick={() => setDraft((xs) => (xs ? xs.filter((_, k) => k !== i) : xs))}>Xoá khoảng</Button>
                        </span>
                      </div>
                      <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
                        <Field label="Tối thiểu (VND, để trống = 0)" htmlFor={`min-${i}`} error={err(i, "min_amount")}><Input id={`min-${i}`} inputMode="numeric" value={p.min_amount ?? ""} onChange={(e) => patch(i, { min_amount: e.target.value.trim() || null })} /></Field>
                        <Field label="Tối đa (VND, để trống = không giới hạn)" htmlFor={`max-${i}`} error={err(i, "max_amount")}><Input id={`max-${i}`} inputMode="numeric" value={p.max_amount ?? ""} onChange={(e) => patch(i, { max_amount: e.target.value.trim() || null })} /></Field>
                        <Field label="Mô tả" htmlFor={`desc-${i}`} className="md:col-span-2" error={err(i, "description")}><Input id={`desc-${i}`} value={p.description} onChange={(e) => patch(i, { description: e.target.value })} /></Field>
                      </div>
                      <fieldset className="mt-3">
                        <legend className="text-sm font-semibold text-navy">Vai trò được duyệt</legend>
                        <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1">
                          {d.approver_roles.map((r) => <Checkbox key={r.key} label={r.label} checked={p.approver_roles.includes(r.key)} onChange={(v) => patch(i, { approver_roles: v ? [...p.approver_roles, r.key] : p.approver_roles.filter((x) => x !== r.key) })} />)}
                        </div>
                        {err(i, "approver_roles") ? <p className="mt-1 text-xs text-danger">{err(i, "approver_roles")}</p> : null}
                      </fieldset>
                      <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1">
                        <Checkbox label="Duyệt cần xác thực lại (MFA)" checked={p.require_step_up} onChange={(v) => patch(i, { require_step_up: v })} />
                        <Checkbox label="Người thực hiện tách khỏi người duyệt" checked={p.separate_executor} onChange={(v) => patch(i, { separate_executor: v })} />
                        <Checkbox label="Cho phép tự duyệt (kiêm nhiệm)" description="Nghiệp vụ tiền không mở kiêm nhiệm tại đây" checked={p.allow_self} onChange={(v) => patch(i, { allow_self: v })} />
                      </div>
                      {["require_step_up", "separate_executor", "allow_self", "legal_entity_id"].map((f) => (err(i, f) ? <p key={f} className="mt-1 text-xs text-danger">{err(i, f)}</p> : null))}
                    </li>
                  ))}
                </ul>
              ) : (
                <>
                  <div className="hidden md:block">
                    <SimpleTable head={["Nghiệp vụ", "Pháp nhân", "Hạn mức", "Người duyệt", "Kiểm soát", "Hiệu lực"]} rows={d.policies.map((p) => [p.type_label, p.legal_entity_label, range(p), p.approver_role_labels.join(" hoặc "), [p.require_step_up ? "MFA" : null, p.separate_executor ? "Tách người thực hiện" : null, p.allow_self ? "Cho tự duyệt" : "Không tự duyệt"].filter(Boolean).join(" · "), `v${p.policy_set_version} · ${dmy(p.effective_from)}`])} />
                  </div>
                  <ul className="space-y-2 md:hidden">{d.policies.map((p) => <li key={p.id} className="rounded-lg border border-border p-3 text-sm"><p className="text-base font-bold text-navy">{p.type_label}</p><p className="text-muted">{p.rule_text}</p></li>)}</ul>
                </>
              )}
            </Card>

            <Card title="Đề xuất cấu hình" subtitle="Lịch sử đề xuất và trạng thái duyệt">
              {d.proposals.length ? (
                <ul className="divide-y divide-border">
                  {d.proposals.map((p) => (
                    <li key={p.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm">
                      <span className="min-w-0">
                        <span className="block font-bold text-navy">{p.code} · bộ v{p.base_set_version} → v{p.target_set_version} · bản sửa {p.version}</span>
                        <span className="block text-muted">{p.reason}</span>
                        <span className="block text-xs text-muted">{p.requested_by_member?.display_name} · <TimeText iso={p.created_at} />{p.decided_by_member ? ` · quyết định: ${p.decided_by_member.display_name}` : ""}</span>
                      </span>
                      <span className="flex flex-wrap items-center gap-2">
                        <StatusBadge tone={PROPOSAL_STATUS[p.status]?.tone ?? "neutral"}>{PROPOSAL_STATUS[p.status]?.label ?? p.status}</StatusBadge>
                        {p.approval ? <Link href={`/approvals/${p.approval.id}`} className="text-sm font-semibold text-primary hover:underline">{p.approval.code}</Link> : null}
                        {p.mine && ["pending_approval", "changes_requested"].includes(p.status) && d.can.propose ? <Button size="sm" icon={<Pencil className="h-4 w-4" />} onClick={() => startEdit(p)}>Sửa đề xuất</Button> : null}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-muted">Chưa có đề xuất nào.</p>}
            </Card>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
              <Card title="Vai trò và phạm vi">
                <ul className="divide-y divide-border">
                  {d.roles.map((r) => (
                    <li key={r.key} className="py-3 text-sm">
                      <span className="flex flex-wrap items-center gap-2"><span className="font-bold text-navy">{r.label}</span><StatusBadge tone="neutral">{r.scope_label}</StatusBadge>{r.key === "tech_admin" ? <StatusBadge tone="warning">Không có quyền tiền/tài liệu mặc định</StatusBadge> : null}<span className="ml-auto text-xs text-muted">{r.members} người</span></span>
                      <span className="mt-1 block text-muted">{r.description}</span>
                    </li>
                  ))}
                </ul>
              </Card>
              <Card title="Ma trận quyền (đặc tả mục 21)">
                <ul className="divide-y divide-border">
                  {d.matrix.map((m) => (
                    <li key={m.action} className="py-3 text-sm">
                      <p className="font-bold text-navy">{m.label}</p>
                      <p className="text-muted">{m.note}</p>
                      <p className="mt-1 flex flex-wrap gap-1">{m.roles.map((r) => <StatusBadge key={r.key} tone="info" title={r.perms.join(", ")}>{r.label}</StatusBadge>)}</p>
                    </li>
                  ))}
                </ul>
              </Card>
            </div>

            {d.can.see_members ? (
              <Card title="Thành viên và vai trò" subtitle={d.can.manage_roles ? "Đổi vai trò cần xác thực lại; áp dụng ngay ở request tiếp theo" : "Chỉ quản trị tài khoản đổi được vai trò"}>
                <ul className="divide-y divide-border">
                  {d.members.map((m) => (
                    <li key={m.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                      <PersonLabel member={m} sub={`${m.role_labels.join(", ")} · ${m.legal_entities.join(", ")}`} />
                      {d.can.manage_roles ? <Button size="sm" icon={<UserCog className="h-4 w-4" />} onClick={() => { setRoleFor(m); setRoleSel(m.roles); setRoleReason(""); }}>Đổi vai trò</Button> : null}
                    </li>
                  ))}
                </ul>
              </Card>
            ) : null}

            <Card title="Uỷ quyền duyệt" subtitle="Có thời hạn, hạn mức, pháp nhân; chỉ uỷ quyền phần mình đang có; thu hồi có hiệu lực ngay" actions={d.can.delegate ? <Button size="sm" icon={<UserPlus className="h-4 w-4" />} disabledReason={d.delegable.length ? null : "Bạn không có quyền duyệt nào theo bộ quy tắc hiện hành"} onClick={() => { const now = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 16); const end = new Date(Date.now() + 7 * 3600_000 + 3 * 86_400_000).toISOString().slice(0, 16); setDlg({ to: null, types: [], le: "", max: "", start: now, end, reason: "" }); setDlgErr({}); setDlgOpen(true); }}>Tạo uỷ quyền</Button> : null}>
              {d.delegations.length ? (
                <ul className="divide-y divide-border">
                  {d.delegations.map((x) => (
                    <li key={x.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm">
                      <span className="min-w-0">
                        <span className="block font-bold text-navy">{x.from_member?.display_name} → {x.to_member?.display_name}</span>
                        <span className="block text-muted">{x.object_type_labels.join(", ")} · {x.legal_entity_label}{x.max_amount ? ` · đến ${money(x.max_amount)}` : ""}</span>
                        <span className="block text-xs text-muted"><TimeText iso={x.starts_at} /> đến <TimeText iso={x.ends_at} /> · {x.reason}</span>
                      </span>
                      <span className="flex items-center gap-2">
                        <StatusBadge tone={x.status === "revoked" ? "neutral" : x.effective_now ? "success" : "warning"}>{x.status === "revoked" ? "Đã thu hồi" : x.effective_now ? "Đang hiệu lực" : "Ngoài thời hạn"}</StatusBadge>
                        {x.can_revoke ? <Button size="sm" variant="ghost" onClick={() => setRevoke(x)}>Thu hồi</Button> : null}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-muted">Chưa có uỷ quyền.</p>}
            </Card>

            {d.recent_changes.length ? (
              <Card title="Nhật ký thay đổi quy tắc, vai trò, uỷ quyền">
                <AuditTimeline items={d.recent_changes.map((c) => ({ at: `${dmy(c.occurred_at)} ${timeOf(c.occurred_at)}`, title: c.summary, actor: c.actor_name ?? undefined, detail: c.reason ?? undefined, tone: c.outcome === "denied" ? "danger" : "success" }))} />
              </Card>
            ) : null}
            <MetaBar meta={state.meta} onRefresh={state.reload} />
          </div>
        )}
      </ApiState>
      {stepUp.dialog}
      <ConfirmDialog
        open={saveOpen}
        onClose={() => setSaveOpen(false)}
        title={revising ? `Lưu bản sửa ${revising.code}` : "Gửi đề xuất bộ quy tắc mới"}
        confirmLabel="Gửi duyệt"
        requireReason
        loading={save.pending}
        description="Bộ quy tắc mới chỉ có hiệu lực sau khi giám đốc duyệt có MFA. Yêu cầu duyệt gắn đúng phiên bản và hash nội dung; sửa sau khi gửi sẽ làm yêu cầu cũ hết hiệu lực."
        onConfirm={async (reason) => {
          const r = await save.run(reason);
          setSaveOpen(false);
          if (r?.ok) {
            setDraft(null);
            setRevising(null);
            setErrors({});
            toast.push({ tone: "success", title: "Đã gửi đề xuất", detail: "Chờ giám đốc duyệt trong Trung tâm phê duyệt." });
            state.reload();
          } else if (r?.err) {
            setErrors(r.err.fieldErrors ?? { _: r.err.message });
            toast.push({ tone: "danger", title: r.err.message, detail: r.err.code === "VERSION_CONFLICT" ? "Đề xuất đã đổi; tải lại trước khi sửa" : undefined });
            if (r.err.code === "VERSION_CONFLICT" || r.err.code === "CONFLICT") state.reload();
          }
        }}
      />
      <Modal open={Boolean(roleFor)} onClose={() => setRoleFor(null)} title={`Đổi vai trò · ${roleFor?.display_name ?? ""}`} footer={
        <div className="flex justify-end gap-2">
          <Button onClick={() => setRoleFor(null)}>Huỷ</Button>
          <Button variant="primary" loading={changeRoles.pending} disabledReason={!roleSel.length ? "Chọn ít nhất một vai trò" : roleReason.trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : null} onClick={() => stepUp.ensure(async () => { if (await changeRoles.run()) { toast.push({ tone: "success", title: "Đã đổi vai trò", detail: "Áp dụng ngay ở request tiếp theo." }); setRoleFor(null); state.reload(); } })}>Lưu vai trò</Button>
        </div>
      }>
        {roleFor?.is_me ? <Notice tone="warning" className="mb-3">Bạn đang đổi vai trò của chính mình: không tự cấp quyền tiền/tài liệu (máy chủ sẽ từ chối và ghi nhật ký).</Notice> : null}
        <div className="space-y-1">
          {(d?.roles ?? []).map((r) => <Checkbox key={r.key} label={`${r.label} · ${r.scope_label}`} description={r.description} checked={roleSel.includes(r.key)} onChange={(v) => setRoleSel((s) => (v ? [...s, r.key] : s.filter((x) => x !== r.key)))} />)}
        </div>
        <Field label="Lý do" htmlFor="role-reason" required className="mt-3"><Textarea id="role-reason" rows={2} value={roleReason} onChange={(e) => setRoleReason(e.target.value)} /></Field>
      </Modal>
      <Modal open={dlgOpen} onClose={() => setDlgOpen(false)} title="Tạo uỷ quyền duyệt" footer={
        <div className="flex justify-end gap-2">
          <Button onClick={() => setDlgOpen(false)}>Huỷ</Button>
          <Button variant="primary" loading={createDlg.pending} disabledReason={!dlg.to ? "Chọn người nhận uỷ quyền" : !dlg.types.length ? "Chọn loại yêu cầu" : dlg.reason.trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : null} onClick={async () => { const r = await createDlg.run(); if (r?.ok) { setDlgOpen(false); toast.push({ tone: "success", title: "Đã tạo uỷ quyền" }); state.reload(); } else if (r?.err) setDlgErr(r.err.fieldErrors ?? { _: r.err.message }); }}>Tạo uỷ quyền</Button>
        </div>
      }>
        <div className="space-y-3">
          {Object.keys(dlgErr).length ? <Notice tone="danger"><ul className="list-disc pl-4">{Object.values(dlgErr).map((v) => <li key={v}>{v}</li>)}</ul></Notice> : null}
          <Field label="Người nhận uỷ quyền" htmlFor="dlg-to" required><MemberPicker id="dlg-to" value={dlg.to} onChange={(v) => setDlg({ ...dlg, to: v })} /></Field>
          <fieldset>
            <legend className="text-sm font-semibold text-navy">Loại yêu cầu (phần bạn đang được duyệt)</legend>
            {[...new Map((d?.delegable ?? []).map((x) => [x.object_type, x])).values()].map((x) => <Checkbox key={x.object_type} label={x.label} description={x.max_amount ? `Hạn mức của bạn: đến ${money(x.max_amount)}` : "Không giới hạn tiền theo quy tắc"} checked={dlg.types.includes(x.object_type)} onChange={(v) => setDlg({ ...dlg, types: v ? [...dlg.types, x.object_type] : dlg.types.filter((t) => t !== x.object_type) })} />)}
          </fieldset>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Pháp nhân" htmlFor="dlg-le"><Select id="dlg-le" value={dlg.le} onChange={(e) => setDlg({ ...dlg, le: e.target.value })}><option value="">Mọi pháp nhân trong quyền</option>{(d?.legal_entities ?? []).map((l) => <option key={l.id} value={l.id}>{l.short_name}</option>)}</Select></Field>
            <Field label="Hạn mức tối đa (VND)" htmlFor="dlg-max" hint="Không vượt hạn mức của bạn"><Input id="dlg-max" inputMode="numeric" value={dlg.max} onChange={(e) => setDlg({ ...dlg, max: e.target.value })} /></Field>
            <Field label="Bắt đầu (giờ Việt Nam)" htmlFor="dlg-start"><Input id="dlg-start" type="datetime-local" value={dlg.start} onChange={(e) => setDlg({ ...dlg, start: e.target.value })} /></Field>
            <Field label="Kết thúc (tối đa 90 ngày)" htmlFor="dlg-end"><Input id="dlg-end" type="datetime-local" value={dlg.end} onChange={(e) => setDlg({ ...dlg, end: e.target.value })} /></Field>
          </div>
          <Field label="Lý do" htmlFor="dlg-reason" required><Textarea id="dlg-reason" rows={2} value={dlg.reason} onChange={(e) => setDlg({ ...dlg, reason: e.target.value })} /></Field>
        </div>
      </Modal>
      <ConfirmDialog open={Boolean(revoke)} onClose={() => setRevoke(null)} title="Thu hồi uỷ quyền" confirmLabel="Thu hồi" tone="danger" requireReason loading={doRevoke.pending} description="Người nhận mất quyền duyệt ngay ở request tiếp theo." onConfirm={async (reason) => { if (await doRevoke.run(reason)) { setRevoke(null); state.reload(); } }} />
    </>
  );
}
