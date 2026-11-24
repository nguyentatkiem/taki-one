"use client";
/**
 * M31 · vai trò/phạm vi, quyền hiệu lực (deny ưu tiên, kèm lý do), grant trên tài liệu (cấp/thu hồi có xác nhận phạm vi + lý do + step-up).
 * Quyền ở UI chỉ để khoá nút; máy chủ kiểm lại mọi lệnh. Không hiện tài liệu người xem không đọc được.
 */
import * as React from "react";
import { Ban, Check, KeyRound, ShieldCheck } from "lucide-react";
import { Button, Card, Field, Input, Notice, Select, StatusBadge, useToast } from "@taki/design-system";
import { ApiState } from "./page";
import { MemberPicker, NoteBox, RiskConfirm, SimpleTable, TimeText, useStepUp, type MemberLite } from "./common";
import { api, useAction, useApi, type ApiError } from "@/lib/api";

export interface GrantView {
  id: string;
  subject_type: string;
  subject_id: string;
  subject_label: string;
  resource_type: string;
  resource_id: string;
  resource_label: string;
  action: string;
  action_label: string;
  effect: string;
  effect_label: string;
  expires_at: string | null;
  reason: string | null;
  granted_by: MemberLite | null;
  granted_at: string | null;
  revoked_at: string | null;
  revoked_by: MemberLite | null;
  policy_epoch: number;
  live: boolean;
}

export interface PermissionsData {
  as_of: string;
  roles: { key: string; label: string; description: string; permissions: string[]; can_read_content: boolean; content_note: string; members: MemberLite[] }[];
  matrix: { action: string; label: string; employee: string; owner: string; reviewer_admin: string }[];
  acl_actions: { key: string; label: string; role_permission: string }[];
  classification_policies: { level: string; label: string; ai_allowed: boolean; download_allowed: boolean; export_requires_grant: boolean; requires_document_grant: boolean; requires_member_grant: boolean; link_ttl_seconds: number; offline_cache_allowed: boolean; retention_note: string; policy_version: number }[];
  approval_policies: { document_type: string; require_separate_author: boolean; reviewer_roles: string[]; require_step_up: boolean; review_cycle_days: number | null; review_block_when_overdue: boolean; description: string }[];
  inheritance: { note: string; spaces: { id: string; code: string; name: string; default_classification: string; grants: GrantView[] }[] };
  delegations: { id: string; from: MemberLite | null; to: MemberLite | null; actions: string[]; document_types: string[] | null; ends_at: string | null; reason: string }[];
  epoch: { epoch: number; changed_at: string | null; reason: string | null } | null;
  documents: { id: string; code: string; title: string; classification: string; space_id: string }[];
  capabilities: { inspect: boolean; manage_acl: boolean; audit: boolean; retention: boolean; ops: boolean; integrations: boolean; step_up_required: boolean };
  rules: string[];
}

const yesNo = (v: boolean) => (v ? "Có" : "Không");

// ---------------------------------------------------------------- vai trò, ma trận, chính sách

export function RolesPanel({ d }: { d: PermissionsData }) {
  return (
    <div className="space-y-5">
      <Card title="Nội dung và tình trạng hiện tại" subtitle="Vai trò quyết định loại thao tác; quyền đọc từng tài liệu là grant bản ghi">
        <div className="hidden md:block">
          <SimpleTable
            caption="Vai trò, phạm vi và quyền đọc nội dung"
            head={["Vai trò", "Phạm vi", "Quyền đọc nội dung"]}
            rows={d.roles.map((r) => [
              <span key="r">{r.label}<span className="block text-xs font-normal text-muted">{r.members.length ? r.members.map((m) => m.display_name).join(", ") : "Chưa có người"}</span></span>,
              r.description,
              <StatusBadge key="s" tone={r.can_read_content ? "info" : "warning"}>{r.can_read_content ? "Đọc theo grant (ACL)" : "Không tự có quyền đọc"}</StatusBadge>
            ])}
          />
        </div>
        <ul className="divide-y divide-border md:hidden">
          {d.roles.map((r) => (
            <li key={r.key} className="py-3">
              <p className="font-semibold text-navy">{r.label}</p>
              <p className="text-sm text-muted">{r.description}</p>
              <StatusBadge tone={r.can_read_content ? "info" : "warning"} className="mt-1">{r.can_read_content ? "Đọc theo grant (ACL)" : "Không tự có quyền đọc"}</StatusBadge>
            </li>
          ))}
        </ul>
      </Card>
      <Card title="Ma trận quyền và truy vết" subtitle="Đặc tả mục 20">
        <SimpleTable caption="Ma trận quyền theo hành động" head={["Hành động", "Nhân viên", "Owner / Biên tập", "Người duyệt / Admin"]} rows={d.matrix.map((m) => [m.label, m.employee, m.owner, m.reviewer_admin])} />
        <ul className="mt-4 space-y-1 text-sm text-navy">{d.rules.map((r) => <li key={r} className="flex gap-2"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />{r}</li>)}</ul>
      </Card>
      <Card title="Chính sách phân loại" subtitle="Tên mức không tự tạo quyền; mỗi mức có chính sách tải, chia sẻ, AI và lưu trữ">
        <SimpleTable
          caption="Chính sách theo mức bảo mật"
          head={["Mức", "Cho AI", "Tải xuống", "Grant trực tiếp", "Chỉ đích danh", "Hạn link", "Lưu giữ"]}
          rows={d.classification_policies.map((p) => [p.label, yesNo(p.ai_allowed), yesNo(p.download_allowed), yesNo(p.requires_document_grant), yesNo(p.requires_member_grant), `${p.link_ttl_seconds} giây`, p.retention_note])}
        />
      </Card>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card title="Kế thừa theo không gian" subtitle={d.inheritance.note}>
          <ul className="divide-y divide-border">
            {d.inheritance.spaces.map((s) => (
              <li key={s.id} className="py-3">
                <p className="font-semibold text-navy">{s.name} <span className="font-normal text-muted">· mặc định {s.default_classification}</span></p>
                {s.grants.length ? (
                  <ul className="mt-1 space-y-0.5 text-sm">
                    {s.grants.map((g) => <li key={g.id} className={g.effect === "deny" ? "text-danger" : "text-navy"}>{g.effect === "deny" ? "Từ chối" : "Cho phép"} {g.action_label.toLowerCase()} · {g.subject_label}</li>)}
                  </ul>
                ) : <p className="text-sm text-muted">Không có grant cấp không gian</p>}
              </li>
            ))}
          </ul>
        </Card>
        <Card title="Uỷ quyền và epoch quyền">
          {d.delegations.length ? (
            <ul className="divide-y divide-border text-sm">
              {d.delegations.map((g) => <li key={g.id} className="py-2.5">{g.from?.display_name} uỷ quyền cho {g.to?.display_name}: {g.actions.join(", ")} tới <TimeText iso={g.ends_at} /></li>)}
            </ul>
          ) : <p className="text-sm text-muted">Không có uỷ quyền đang hiệu lực (uỷ quyền phải có phạm vi và hạn, không suy ra từ chức danh).</p>}
          {d.epoch ? <p className="mt-3 text-sm text-navy">Epoch quyền hiện tại: <b>{d.epoch.epoch}</b> · đổi lúc <TimeText iso={d.epoch.changed_at} />{d.epoch.reason ? ` · ${d.epoch.reason}` : ""}</p> : null}
          <p className="mt-1 text-xs text-muted">Mọi thay đổi ACL hoặc thu hồi tăng epoch; cache câu trả lời và ngữ cảnh theo epoch cũ bị vô hiệu.</p>
        </Card>
      </div>
      <NoteBox>Xem quyền hiệu lực trước khi cấp hoặc thu hồi. Quyền quản trị kỹ thuật không đồng nghĩa quyền đọc nội dung.</NoteBox>
    </div>
  );
}

// ---------------------------------------------------------------- quyền hiệu lực

interface InspectData {
  target: { kind: string; id: string; display_name: string; title?: string | null; roles: string[]; role_labels: string[]; role_can_read: boolean };
  rows: { document_id: string; code: string; title: string; classification: string; classification_label: string; actions: { action: string; label: string; record_allowed: boolean; role_permission: string; role_allowed: boolean; effective: boolean; reason: string; reason_label: string; matched: GrantView[] }[] }[];
  note: string;
}

export function AclInspector({ d }: { d: PermissionsData }) {
  const [member, setMember] = React.useState<MemberLite | null>(null);
  const [doc, setDoc] = React.useState<string>(d.documents[0]?.id ?? "");
  const [query, setQuery] = React.useState<string | null>(null);
  const inspect = useApi<InspectData>(query);
  const run = () => {
    if (!member) return;
    const p = new URLSearchParams({ member: member.id });
    if (doc) p.set("document", doc);
    setQuery(`/admin/acl/inspect?${p.toString()}`);
  };
  return (
    <div className="space-y-5">
      <Card title="Xem quyền hiệu lực" subtitle="Chọn người và tài liệu; quyết định từng hành động kèm lý do (deny ưu tiên). Chỉ liệt kê tài liệu bạn đọc được.">
        {!d.capabilities.inspect ? <Notice tone="warning" title="Bạn không có quyền xem quyền hiệu lực">Cần vai trò quản trị tri thức, pháp chế hoặc kiểm soát nội bộ.</Notice> : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-[1fr_1fr_auto] md:items-end">
            <Field label="Người cần xem" htmlFor="ins-member"><MemberPicker id="ins-member" value={member} onChange={setMember} label="Người cần xem quyền" /></Field>
            <Field label="Tài liệu" htmlFor="ins-doc">
              <Select id="ins-doc" value={doc} onChange={(e) => setDoc(e.target.value)}>
                <option value="">Tất cả tài liệu trong quyền của tôi</option>
                {d.documents.map((x) => <option key={x.id} value={x.id}>{x.code} · {x.title}</option>)}
              </Select>
            </Field>
            <Button variant="primary" onClick={run} disabledReason={member ? null : "Chọn người cần xem trước"} icon={<KeyRound className="h-4 w-4" />}>Xem quyền hiệu lực</Button>
          </div>
        )}
      </Card>
      {query ? (
        <ApiState state={inspect}>
          {(r) => (
            <Card title={`Quyền hiệu lực của ${r.target.display_name}`} subtitle={`${r.target.role_labels.join(", ") || "Chưa có vai trò"}${r.target.role_can_read ? "" : " · vai trò không có quyền đọc nội dung"}`}>
              {!r.target.role_can_read ? <Notice tone="warning" className="mb-4" title="Vai trò không có quyền đọc nội dung">Quyền quản trị kỹ thuật không đồng nghĩa quyền đọc tài liệu; mọi hành động bên dưới bị từ chối.</Notice> : null}
              <div className="space-y-5">
                {r.rows.map((row) => (
                  <section key={row.document_id} aria-label={`${row.code} ${row.title}`}>
                    <h3 className="mb-2 font-bold text-navy">{row.code} · {row.title} <span className="font-normal text-muted">· mức {row.classification_label}</span></h3>
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[640px] text-left text-sm">
                        <thead><tr className="bg-table-head text-muted"><th className="px-3 py-2">Hành động</th><th className="px-3 py-2">Hiệu lực</th><th className="px-3 py-2">Vai trò</th><th className="px-3 py-2">Grant bản ghi</th><th className="px-3 py-2">Lý do</th></tr></thead>
                        <tbody className="divide-y divide-border">
                          {row.actions.map((a) => (
                            <tr key={a.action}>
                              <td className="px-3 py-2 font-semibold text-navy">{a.label}</td>
                              <td className="px-3 py-2">{a.effective ? <StatusBadge tone="success" icon={<Check className="h-3.5 w-3.5" />}>Được phép</StatusBadge> : <StatusBadge tone="danger" icon={<Ban className="h-3.5 w-3.5" />}>Từ chối</StatusBadge>}</td>
                              <td className="px-3 py-2 text-muted">{a.role_allowed ? "Có" : `Thiếu ${a.role_permission}`}</td>
                              <td className="px-3 py-2 text-muted">{a.record_allowed ? "Cho phép" : "Không"}</td>
                              <td className="px-3 py-2">{a.reason_label}{a.matched.length ? <span className="block text-xs text-muted">{a.matched.map((g) => `${g.effect_label}: ${g.subject_label} · ${g.resource_label}`).join("; ")}</span> : null}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                ))}
                {!r.rows.length ? <p className="text-sm text-muted">Không có tài liệu nào trong quyền đọc của bạn để đối chiếu.</p> : null}
              </div>
              <p className="mt-4 text-xs text-muted">{r.note}</p>
            </Card>
          )}
        </ApiState>
      ) : null}
      {!d.capabilities.inspect ? null : doc ? <GrantsPanel documentId={doc} d={d} /> : <NoteBox>Chọn một tài liệu để xem và quản lý grant trực tiếp.</NoteBox>}
    </div>
  );
}

// ---------------------------------------------------------------- grant trên tài liệu

interface GrantsData { document: { id: string; code: string; title: string; classification: string; version: number }; grants: GrantView[]; can_change: { allowed: boolean; reason: string | null }; epoch: number }

function GrantsPanel({ documentId, d }: { documentId: string; d: PermissionsData }) {
  const toast = useToast();
  const state = useApi<GrantsData>(`/admin/acl/grants?document=${encodeURIComponent(documentId)}`);
  const step = useStepUp();
  // Máy chủ chỉ đòi xác thực lại với tài khoản bật MFA (huy, trung); tài khoản khác xác nhận phạm vi + lý do
  const guard = (fn: () => void) => (d.capabilities.step_up_required ? step.ensure(fn) : fn());
  const refs = useApi<{ orgs: { id: string; name: string }[] }>("/reference");
  const [subjectType, setSubjectType] = React.useState<"member" | "role" | "org">("member");
  const [member, setMember] = React.useState<MemberLite | null>(null);
  const [role, setRole] = React.useState(d.roles[0]?.key ?? "employee");
  const [org, setOrg] = React.useState("");
  const [action, setAction] = React.useState("read");
  const [effect, setEffect] = React.useState<"allow" | "deny">("allow");
  const [expires, setExpires] = React.useState("");
  const [confirm, setConfirm] = React.useState(false);
  const [revoking, setRevoking] = React.useState<GrantView | null>(null);
  const create = useAction(async (key: string, reason: string) => {
    const subject_id = subjectType === "member" ? member!.id : subjectType === "role" ? role : org;
    return api.post<{ grant_id: string; epoch: number; impact: string }>("/admin/acl/grants", { subject_type: subjectType, subject_id, document_id: documentId, action, effect, expires_at: expires ? new Date(expires).toISOString() : null, reason, acknowledge_impact: true }, key);
  });
  const revoke = useAction(async (key: string, id: string, reason: string) => api.post<{ epoch: number; impact: string }>(`/admin/acl/grants/${id}/revoke`, { reason, acknowledge_impact: true }, key));
  const subjectReady = subjectType === "member" ? Boolean(member) : subjectType === "role" ? Boolean(role) : Boolean(org);
  const subjectLabel = subjectType === "member" ? member?.full_name ?? "" : subjectType === "role" ? d.roles.find((r) => r.key === role)?.label ?? role : refs.data?.orgs.find((o) => o.id === org)?.name ?? org;
  const onErr = (e: ApiError | null) => (e?.code === "STEP_UP_REQUIRED" ? "Cần xác thực lại trước khi thay đổi quyền" : null);
  return (
    <ApiState state={state}>
      {(g) => (
        <Card title={`Grant trên ${g.document.code} · ${g.document.title}`} subtitle={`Epoch quyền ${g.epoch} · grant kế thừa từ không gian hiển thị kèm nhãn`}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead><tr className="bg-table-head text-muted"><th className="px-3 py-2">Chủ thể</th><th className="px-3 py-2">Hành động</th><th className="px-3 py-2">Hiệu lực</th><th className="px-3 py-2">Nguồn</th><th className="px-3 py-2">Trạng thái</th><th className="px-3 py-2"><span className="sr-only">Thao tác</span></th></tr></thead>
              <tbody className="divide-y divide-border">
                {g.grants.map((x) => (
                  <tr key={x.id} className={x.live ? "" : "opacity-60"}>
                    <td className="px-3 py-2 font-semibold text-navy">{x.subject_label}{x.reason ? <span className="block text-xs font-normal text-muted">{x.reason}</span> : null}</td>
                    <td className="px-3 py-2">{x.action_label}</td>
                    <td className="px-3 py-2"><StatusBadge tone={x.effect === "deny" ? "danger" : "info"}>{x.effect_label}</StatusBadge></td>
                    <td className="px-3 py-2 text-muted">{x.resource_label}</td>
                    <td className="px-3 py-2 text-muted">{x.revoked_at ? <>Đã thu hồi <TimeText iso={x.revoked_at} /></> : x.live ? (x.expires_at ? <>Hiệu lực tới <TimeText iso={x.expires_at} /></> : "Đang hiệu lực") : "Hết hạn"}</td>
                    <td className="px-3 py-2 text-right">
                      {x.live && x.resource_type === "document" ? <Button size="sm" variant="ghost" disabledReason={g.can_change.allowed ? null : g.can_change.reason ?? "Không có thẩm quyền"} onClick={() => setRevoking(x)}>Thu hồi</Button> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-5 rounded-lg border border-border p-4">
            <h3 className="font-bold text-navy">Cấp hoặc từ chối quyền trên tài liệu này</h3>
            {!g.can_change.allowed ? <p className="mt-1 text-sm text-muted">{g.can_change.reason}</p> : null}
            <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
              <Field label="Loại chủ thể" htmlFor="g-st">
                <Select id="g-st" value={subjectType} onChange={(e) => setSubjectType(e.target.value as "member" | "role" | "org")}>
                  <option value="member">Một người</option>
                  <option value="role">Vai trò</option>
                  <option value="org">Đơn vị</option>
                </Select>
              </Field>
              <Field label="Chủ thể" htmlFor="g-sub">
                {subjectType === "member" ? <MemberPicker id="g-sub" value={member} onChange={setMember} label="Người được cấp" /> : subjectType === "role" ? (
                  <Select id="g-sub" value={role} onChange={(e) => setRole(e.target.value)}>{d.roles.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}</Select>
                ) : (
                  <Select id="g-sub" value={org} onChange={(e) => setOrg(e.target.value)}><option value="">Chọn đơn vị</option>{refs.data?.orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select>
                )}
              </Field>
              <Field label="Hành động" htmlFor="g-act">
                <Select id="g-act" value={action} onChange={(e) => setAction(e.target.value)}>{d.acl_actions.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}</Select>
              </Field>
              <Field label="Hiệu lực" htmlFor="g-eff">
                <Select id="g-eff" value={effect} onChange={(e) => setEffect(e.target.value as "allow" | "deny")}><option value="allow">Cho phép</option><option value="deny">Từ chối (ưu tiên hơn cho phép)</option></Select>
              </Field>
              <Field label="Hết hạn (tuỳ chọn)" htmlFor="g-exp" hint="Để trống nếu không có hạn">
                <Input id="g-exp" type="datetime-local" value={expires} onChange={(e) => setExpires(e.target.value)} />
              </Field>
              <div className="flex items-end">
                <Button variant="primary" className="w-full" disabledReason={!g.can_change.allowed ? g.can_change.reason ?? "Không có thẩm quyền" : !subjectReady ? "Chọn chủ thể" : null} onClick={() => guard(() => setConfirm(true))}>Xem phạm vi và xác nhận</Button>
              </div>
            </div>
            {onErr(create.error) ? <p className="mt-2 text-sm text-danger">{onErr(create.error)}</p> : null}
          </div>
          <RiskConfirm
            open={confirm}
            onClose={() => setConfirm(false)}
            title={effect === "deny" ? "Xác nhận từ chối quyền" : "Xác nhận cấp quyền"}
            tone={effect === "deny" ? "danger" : "primary"}
            requireReason
            loading={create.pending}
            items={[
              { label: "Tài liệu", value: `${g.document.code} · ${g.document.title} (mức ${g.document.classification})` },
              { label: "Chủ thể", value: subjectLabel },
              { label: "Hành động", value: d.acl_actions.find((a) => a.key === action)?.label ?? action },
              { label: "Hiệu lực", value: effect === "deny" ? "Từ chối (ưu tiên hơn mọi cho phép)" : "Cho phép" },
              { label: "Hết hạn", value: expires ? new Date(expires).toLocaleString("vi-VN") : "Không có hạn" },
              { label: "Ảnh hưởng", value: "Epoch quyền tăng; cache câu trả lời và ngữ cảnh theo quyền cũ bị vô hiệu" }
            ]}
            onConfirm={async (reason) => {
              const r = await create.run(reason);
              if (r) {
                setConfirm(false);
                toast.push({ tone: "success", title: "Đã cập nhật quyền", detail: `Epoch ${r.data.epoch}. ${r.data.impact}` });
                state.reload();
              }
            }}
          />
          <RiskConfirm
            open={Boolean(revoking)}
            onClose={() => setRevoking(null)}
            title="Xác nhận thu hồi grant"
            tone="danger"
            requireReason
            loading={revoke.pending}
            items={revoking ? [
              { label: "Tài liệu", value: `${g.document.code} · ${g.document.title}` },
              { label: "Chủ thể", value: revoking.subject_label },
              { label: "Hành động", value: `${revoking.effect_label} · ${revoking.action_label}` },
              { label: "Ảnh hưởng", value: "Link tải, nguồn trích dẫn và hội thoại cũ được kiểm quyền lại ở lần dùng tiếp theo" }
            ] : []}
            note={<p className="text-xs text-muted">Nội dung đã đọc hoặc đã tải ra ngoài hệ thống không thể thu hồi.</p>}
            onConfirm={(reason) => guard(async () => {
              if (!revoking) return;
              const r = await revoke.run(revoking.id, reason);
              if (r) {
                setRevoking(null);
                toast.push({ tone: "success", title: "Đã thu hồi grant", detail: `Epoch ${r.data.epoch}` });
                state.reload();
              }
            })}
          />
          {step.dialog}
          <p className="mt-3 text-xs text-muted">Grant cho phép chỉ có hiệu lực khi vai trò của người được cấp có quyền tương ứng; deny luôn ưu tiên.</p>
        </Card>
      )}
    </ApiState>
  );
}
