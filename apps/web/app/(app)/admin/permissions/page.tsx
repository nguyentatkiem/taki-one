"use client";
/**
 * M31 · Phân quyền và nhật ký. Bảng Vai trò | Phạm vi | Được làm | Giới hạn (giới hạn được máy chủ kiểm bằng tập quyền thật),
 * ma trận quyền đặc tả mục 17, tách nhiệm vụ (approval_policies), quyền hiệu lực của một thành viên (nút "Xem quyền hiệu lực"),
 * nhật ký audit (cần quyền audit.read). Đối tác không đọc chéo; admin kỹ thuật không mặc định có quyền tài chính.
 */
import * as React from "react";
import { ShieldCheck, ShieldAlert } from "lucide-react";
import { Button, Drawer, Field, ForbiddenState, Select } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { NoteBox, StatusPill, TimeText } from "@/components/common";
import { AdminTabs, FilterRow, FilterSelect, G6Card, G6Table } from "@/components/g6-ui";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";

interface Perms {
  summary_rows: { key: string; role: string; roles: string[]; scope: string; can: string; limit: string; check: { label: string; ok: boolean }; members: number }[];
  roles: { key: string; label: string; description: string; permissions: string[]; partner_scope: string; reads_money: boolean; reads_payout_account: boolean; members: number }[];
  permission_matrix: { action: string; label: string; partner: string; channel: string; ops_finance: string }[];
  segregation: { object_type: string; require_separate_maker: boolean; approver_roles: string[]; require_step_up: boolean; description: string }[];
  members: { id: string; display_name: string; full_name: string; title: string | null; kind: string }[];
  acl_epoch: number | null;
  can_inspect_others: boolean;
  can_read_audit: boolean;
  notes: string[];
}
interface Effective {
  member: { id: string; full_name: string; display_name: string; title: string | null; kind: string; status: string };
  roles: { key: string; label: string }[];
  session_kind: string;
  mfa_enabled: boolean;
  permissions: string[];
  portal_permissions: string[];
  partner_scope: { kind: string; label: string; partners: string[] };
  key_denials: { permission: string; label: string }[];
  notes: string[];
  acl_epoch: number | null;
}
interface AuditRow { id: string; actor_name: string | null; actor_type: string; action: string; object_type: string; object_id: string; summary: string; reason: string | null; outcome: "allowed" | "denied"; occurred_at: string }

const OBJECT_TYPES = [
  { value: "", label: "Mọi đối tượng" },
  { value: "partner", label: "Đối tác" },
  { value: "order_line", label: "Dòng hàng" },
  { value: "payout_batch", label: "Đợt chi" },
  { value: "payout_profile", label: "Tài khoản nhận tiền" },
  { value: "ai_conversation", label: "Trợ lý AI" },
  { value: "service_flag", label: "Cờ vận hành" },
  { value: "source_event", label: "Sự kiện nguồn" }
];

function EffectiveView({ memberId }: { memberId: string }) {
  const state = useApi<Effective>(`/admin/effective-permissions${qs({ member: memberId })}`);
  return (
    <ApiState state={state} skeletonRows={5}>
      {(e) => (
        <div className="space-y-4 text-sm">
          <div>
            <p className="text-base font-bold text-navy">{e.member.full_name}</p>
            <p className="text-muted">{e.member.title ?? (e.session_kind === "partner" ? "Tài khoản cổng đối tác" : "")}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {e.roles.map((r) => <StatusPill key={r.key} tone="info" label={r.label} />)}
            <StatusPill tone="neutral" label={e.session_kind === "partner" ? "Phiên cổng đối tác" : "Phiên nhân viên"} />
            <StatusPill tone={e.mfa_enabled ? "success" : "neutral"} label={e.mfa_enabled ? "Bật MFA" : "Chưa bật MFA"} />
          </div>
          <div className="rounded-lg border border-border p-3">
            <p className="font-semibold text-navy">Phạm vi đối tác</p>
            <p className="text-muted">{e.partner_scope.label}{e.partner_scope.partners.length ? `: ${e.partner_scope.partners.join(", ")}` : ""}</p>
          </div>
          {e.key_denials.length ? (
            <div className="rounded-lg border border-border p-3">
              <p className="mb-1 font-semibold text-navy">Không có quyền</p>
              <ul className="space-y-1">{e.key_denials.map((d) => <li key={d.permission} className="flex items-center gap-2 text-muted"><ShieldAlert className="h-4 w-4 shrink-0 text-warning" aria-hidden />{d.label} <code className="text-xs">{d.permission}</code></li>)}</ul>
            </div>
          ) : null}
          <div>
            <p className="mb-1 font-semibold text-navy">{e.session_kind === "partner" ? "Quyền cổng" : `Quyền được cấp (${e.permissions.length})`}</p>
            <div className="flex flex-wrap gap-1.5">{(e.session_kind === "partner" ? e.portal_permissions : e.permissions).map((p) => <code key={p} className="rounded bg-subtle px-1.5 py-0.5 text-xs text-navy">{p}</code>)}</div>
          </div>
          {e.notes.length ? <NoteBox>{e.notes.join(" ")}</NoteBox> : null}
          <p className="text-xs text-muted">Epoch quyền {e.acl_epoch ?? "chưa rõ"}: đổi vai trò làm ngữ cảnh AI cũ phải kiểm quyền lại.</p>
        </div>
      )}
    </ApiState>
  );
}

function AuditLog() {
  const [f, setF] = useUrlState({ outcome: "", object_type: "", q: "" });
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [stack, setStack] = React.useState<string[]>([]);
  const [q, setQ] = React.useState(f.q);
  const state = useApi<AuditRow[]>(`/audit${qs({ outcome: f.outcome || undefined, object_type: f.object_type || undefined, q: f.q || undefined, cursor: cursor ?? undefined, limit: 20 })}`);
  React.useEffect(() => { setCursor(null); setStack([]); }, [f.outcome, f.object_type, f.q]);
  return (
    <G6Card title="Nhật ký audit">
      <div className="mb-4 grid grid-cols-1 gap-3 sm:flex sm:flex-wrap sm:items-end">
        <FilterSelect id="audit-outcome" label="Kết quả" value={f.outcome} onChange={(v) => setF({ outcome: v || null })} options={[{ value: "", label: "Mọi kết quả" }, { value: "allowed", label: "Cho phép" }, { value: "denied", label: "Từ chối" }]} />
        <FilterSelect id="audit-object" label="Loại đối tượng" value={f.object_type} onChange={(v) => setF({ object_type: v || null })} options={OBJECT_TYPES} />
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setF({ q: q.trim() || null }); }}>
          <label htmlFor="audit-q" className="sr-only">Tìm trong nhật ký</label>
          <input id="audit-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm mã, hành động…" className="h-11 w-full rounded-lg border border-border bg-surface px-3 text-[15px] outline-none focus:border-primary sm:w-56" />
          <Button type="submit">Tìm</Button>
        </form>
      </div>
      <ApiState state={state} skeletonRows={5}>
        {(rows) => (
          <>
            <G6Table
              caption="Nhật ký audit"
              minWidth={720}
              head={["Thời điểm", "Người thực hiện", "Hành động", "Đối tượng", "Kết quả"]}
              rows={rows.map((r) => ({ key: r.id, cells: [<TimeText key="t" iso={r.occurred_at} />, <span key="a" className="font-normal">{r.actor_name ?? r.actor_type}</span>, <span key="s"><span className="block text-navy">{r.summary}</span><code className="text-xs text-muted">{r.action}</code>{r.reason ? <span className="block text-xs text-muted">Lý do: {r.reason}</span> : null}</span>, <code key="o" className="text-xs">{r.object_type} · {r.object_id}</code>, <StatusPill key="k" tone={r.outcome === "denied" ? "danger" : "success"} label={r.outcome === "denied" ? "Từ chối" : "Cho phép"} />] }))}
              empty={<span className="text-muted">Không có bản ghi trong bộ lọc.</span>}
            />
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
              <span>{state.page?.total ?? rows.length} bản ghi trong doanh nghiệp · append-only</span>
              <span className="flex gap-1">
                <Button size="sm" variant="ghost" disabledReason={stack.length ? null : "Đang ở trang đầu"} onClick={() => { const prev = [...stack]; const c = prev.pop() ?? null; setStack(prev); setCursor(c === "" ? null : c); }}>Trước</Button>
                <Button size="sm" variant="ghost" disabledReason={state.page?.next_cursor ? null : "Đã hết dữ liệu"} onClick={() => { setStack((s) => [...s, cursor ?? ""]); setCursor(state.page?.next_cursor ?? null); }}>Sau</Button>
              </span>
            </div>
          </>
        )}
      </ApiState>
    </G6Card>
  );
}

export default function PermissionsPage() {
  const { me } = useSession();
  const state = useApi<Perms>("/admin/permissions");
  const [f, setF] = useUrlState({ group: "all" });
  const [open, setOpen] = React.useState(false);
  const [member, setMember] = React.useState<string>("");
  React.useEffect(() => { if (!member && me) setMember(me.id); }, [me, member]);
  return (
    <div>
      <PageHeader code="M31" title="Phân quyền và nhật ký" subtitle="Vai trò · Theo phạm vi được cấp" actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[240px]" onClick={() => setOpen(true)}>Xem quyền hiệu lực</Button>} />
      <AdminTabs />
      {state.error?.status === 403 ? (
        <div className="space-y-5">
          <ForbiddenState message="Bảng phân quyền cần quyền kiểm tra quyền hoặc xem nhật ký. Bạn vẫn xem được quyền hiệu lực của chính mình." />
        </div>
      ) : (
        <ApiState state={state}>
          {(d) => {
            const rows = f.group === "all" ? d.summary_rows : d.summary_rows.filter((r) => r.key === f.group);
            return (
              <div className="space-y-5">
                <FilterRow>
                  <FilterSelect id="perm-group" label="Nhóm vai trò" value={f.group} onChange={(v) => setF({ group: v === "all" ? null : v })} options={[{ value: "all", label: "Tất cả vai trò" }, ...d.summary_rows.map((r) => ({ value: r.key, label: r.role }))]} />
                </FilterRow>
                <G6Card title="Phân quyền và nhật ký">
                  <G6Table
                    caption="Vai trò, phạm vi, được làm, giới hạn"
                    head={["Vai trò", "Phạm vi", "Được làm", "Giới hạn"]}
                    rows={rows.map((r) => ({
                      key: r.key,
                      cells: [
                        <span key="r"><span className="block">{r.role}</span><span className="mt-1 block text-xs font-normal text-muted">{r.members} tài khoản</span></span>,
                        r.scope,
                        r.can,
                        <span key="l" className="block">
                          <span className="block">{r.limit}</span>
                          <span className={`mt-1 inline-flex items-center gap-1 text-xs ${r.check.ok ? "text-success" : "text-danger"}`} title={r.check.label}>
                            {r.check.ok ? <ShieldCheck className="h-3.5 w-3.5" aria-hidden /> : <ShieldAlert className="h-3.5 w-3.5" aria-hidden />}
                            {r.check.ok ? "Đã kiểm bằng quyền thật" : "Giới hạn chưa đúng với quyền cấp"}
                          </span>
                        </span>
                      ]
                    }))}
                  />
                  <div className="mt-6"><NoteBox>{d.notes.join(" ")}</NoteBox></div>
                </G6Card>

                <G6Card title="Ma trận quyền (đặc tả mục 17)">
                  <G6Table caption="Ma trận quyền" minWidth={720} head={["Hành động", "Đối tác", "Quản lý kênh", "Vận hành và tài chính"]} rows={d.permission_matrix.map((m) => ({ key: m.action, cells: [m.label, m.partner, m.channel, m.ops_finance] }))} />
                </G6Card>

                <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                  <G6Card title="Tách nhiệm vụ (maker / checker)">
                    <ul className="divide-y divide-border">
                      {d.segregation.map((s) => (
                        <li key={s.object_type} className="py-3 text-sm">
                          <p className="font-semibold text-navy">{s.object_type}</p>
                          <p className="text-muted">{s.description}</p>
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {s.require_separate_maker ? <StatusPill tone="info" label="Người lập ≠ người duyệt" /> : null}
                            {s.require_step_up ? <StatusPill tone="warning" label="Cần xác thực lại" /> : null}
                            <StatusPill tone="neutral" label={`Duyệt: ${s.approver_roles.map((k) => d.roles.find((r) => r.key === k)?.label ?? k).join(", ")}`} />
                          </div>
                        </li>
                      ))}
                    </ul>
                  </G6Card>
                  <G6Card title="Chi tiết vai trò nhân viên">
                    <G6Table caption="Chi tiết vai trò" minWidth={560} head={["Vai trò", "Phạm vi đối tác", "Xem tiền", "Xem tài khoản nhận tiền"]} rows={d.roles.map((r) => ({ key: r.key, cells: [<span key="r"><span className="block">{r.label}</span><span className="block text-xs font-normal text-muted">{r.members} tài khoản · {r.permissions.length} quyền</span></span>, r.partner_scope, r.reads_money ? "Có" : "Không", r.reads_payout_account ? "Có (đã che)" : "Không"] }))} />
                  </G6Card>
                </div>

                {d.can_read_audit ? <AuditLog /> : (
                  <G6Card title="Nhật ký audit"><p className="text-sm text-muted">Nhật ký chỉ hiển thị cho người có quyền xem nhật ký (kiểm soát nội bộ, chủ doanh nghiệp, kiểm soát rủi ro).</p></G6Card>
                )}
              </div>
            );
          }}
        </ApiState>
      )}
      <Drawer open={open} onClose={() => setOpen(false)} title="Quyền hiệu lực">
        <div className="space-y-4">
          {state.data?.can_inspect_others ? (
            <Field label="Thành viên" htmlFor="eff-member">
              <Select id="eff-member" value={member} onChange={(e) => setMember(e.target.value)}>
                {state.data.members.map((m) => <option key={m.id} value={m.id}>{m.display_name}{m.kind === "partner" ? " (cổng đối tác)" : m.title ? ` · ${m.title}` : ""}</option>)}
              </Select>
            </Field>
          ) : <p className="text-sm text-muted">Bạn xem được quyền hiệu lực của chính mình.</p>}
          {open && member ? <EffectiveView memberId={state.data?.can_inspect_others ? member : me?.id ?? member} /> : null}
        </div>
      </Drawer>
    </div>
  );
}
