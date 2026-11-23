"use client";
/**
 * M31 Vai trò và phân quyền: ma trận vai trò theo phạm vi bản ghi, thành viên + đội + phạm vi, trường nhạy cảm, xuất dữ liệu,
 * phê duyệt, chia sẻ. Mặc định từ chối; quyền kiểm tra tại API, export, tìm kiếm, tệp và AI; quản trị kỹ thuật không tự có quyền nội dung.
 * "Lưu phân quyền" lưu các thay đổi vai trò đang chờ (cần xác thực lại trong 15 phút).
 */
import * as React from "react";
import { Check, Minus, Pencil, Save, UserX } from "lucide-react";
import { Button, Card, DataTable, Notice, StatusBadge, Tabs, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { useStepUp } from "@/components/common";
import { EditRolesModal, MemberCell, OffboardModal, SharesPanel, type MemberRow, type RoleDefView, type StagedRoles } from "@/components/g7-roles";
import { ExportsPanel } from "@/components/g7-export";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { dmy } from "@/lib/format";

interface RolesData {
  roles: RoleDefView[];
  permissions: { key: string; group: string; label: string }[];
  matrix: { action: string; sales: string; team_lead: string; director: string; other: string; perms: string[] }[];
  members: MemberRow[];
  sensitive_fields: { field: string; rule: string }[];
  export_link_minutes: number;
  can: { edit_roles: boolean; offboard: boolean; view_audit: boolean };
}
type Tab = "matrix" | "members" | "shares" | "exports" | "sensitive";

const STATUS_LABEL: Record<string, { label: string; tone: "success" | "warning" | "danger" | "neutral" }> = { active: { label: "Đang làm", tone: "success" }, on_leave: { label: "Nghỉ phép", tone: "warning" }, locked: { label: "Bị khoá", tone: "danger" }, left: { label: "Đã nghỉ việc", tone: "neutral" } };
const SCOPE: Record<string, string> = { own: "Được giao", team: "Đội phụ trách", tenant: "Toàn doanh nghiệp", shared_only: "Được chia sẻ", handoff: "Hồ sơ bàn giao", finance: "Đối soát", none: "Không nội dung" };

export default function RolesPage() {
  const { can, canAny } = useSession();
  const toast = useToast();
  const stepUp = useStepUp();
  const [url, setUrl] = useUrlState({ tab: "matrix" });
  const adminView = canAny("admin.roles", "admin.security", "member.offboard", "audit.read");
  const st = useApi<RolesData>(adminView ? "/admin/roles" : null);
  const [staged, setStaged] = React.useState<Record<string, StagedRoles>>({});
  const [editing, setEditing] = React.useState<MemberRow | null>(null);
  const [offboarding, setOffboarding] = React.useState<MemberRow | null>(null);
  const tab = (adminView ? url.tab : url.tab === "shares" ? "shares" : "exports") as Tab;
  const save = useAction(async (key: string) => {
    const entries = Object.entries(staged);
    let ok = 0;
    const errs: string[] = [];
    for (const [id, s] of entries) {
      try {
        await api.patch(`/admin/members/${id}/roles`, { roles: s.roles, expected_version: s.version, reason: s.reason }, `${key}-${id}`);
        ok++;
      } catch (e) {
        errs.push((e as Error).message);
      }
    }
    if (ok) toast.push({ tone: "success", title: `Đã lưu phân quyền cho ${ok} thành viên`, detail: "Có hiệu lực từ yêu cầu kế tiếp của họ" });
    if (errs.length) toast.push({ tone: "danger", title: "Một số thay đổi chưa lưu được", detail: errs.slice(0, 2).join(" · ") });
    setStaged({});
    st.reload();
  });
  const stagedCount = Object.keys(staged).length;

  if (!canAny("admin.roles", "admin.security", "member.offboard", "audit.read", "data.export")) {
    return (
      <div className="mx-auto max-w-[1400px]">
        <PageHeader code="M31" title="Vai trò và phân quyền" subtitle="Vai trò · Theo quyền và phạm vi được cấp" />
        <Notice tone="warning" title="Bạn không có quyền xem phân quyền">Liên hệ quản trị viên.</Notice>
      </div>
    );
  }

  const memberCols: Column<MemberRow>[] = [
    { key: "member", header: "Thành viên", cell: (m) => <MemberCell m={m} /> },
    { key: "roles", header: "Vai trò", cell: (m) => <span className="text-sm">{(staged[m.id]?.roles ?? m.roles).map((r) => st.data?.roles.find((x) => x.key === r)?.label ?? r).join(", ")}{staged[m.id] ? <StatusBadge tone="warning" className="ml-1.5">Chưa lưu</StatusBadge> : null}</span> },
    { key: "scope", header: "Phạm vi bản ghi", cell: (m) => SCOPE[m.scope] ?? m.scope },
    { key: "status", header: "Trạng thái", cell: (m) => <StatusBadge tone={(m.on_leave ? STATUS_LABEL.on_leave : STATUS_LABEL[m.status] ?? STATUS_LABEL.active).tone}>{(m.on_leave ? STATUS_LABEL.on_leave : STATUS_LABEL[m.status] ?? STATUS_LABEL.active).label}</StatusBadge> },
    { key: "work", header: "Lead / cơ hội mở", align: "right", cell: (m) => <span className="tabular-nums">{m.open_leads} / {m.open_opportunities}</span> },
    { key: "sessions", header: "Phiên", align: "right", hideable: true, cell: (m) => m.active_sessions },
    {
      key: "act", header: "", align: "right", cell: (m) => (
        <span className="flex justify-end gap-1.5">
          <Button size="sm" icon={<Pencil className="h-3.5 w-3.5" />} disabledReason={!can("admin.roles") ? "Cần quyền quản lý vai trò" : m.is_me ? "Không tự đổi vai trò của mình" : m.status === "left" ? "Đã nghỉ việc" : null} onClick={() => setEditing(m)}>Vai trò</Button>
          <Button size="sm" variant="danger" icon={<UserX className="h-3.5 w-3.5" />} disabledReason={!can("member.offboard") ? "Cần quyền nghỉ việc/khoá" : m.is_me ? "Không tự khoá mình" : m.status === "left" && !(m.open_leads + m.open_opportunities) ? "Đã nghỉ việc, không còn việc cần bàn giao" : null} onClick={() => setOffboarding(m)}>{m.status === "left" ? "Bàn giao" : "Nghỉ/Khoá"}</Button>
        </span>
      )
    }
  ];

  return (
    <div className="mx-auto max-w-[1400px]">
      <PageHeader
        code="M31"
        title="Vai trò và phân quyền"
        subtitle="Vai trò · Theo quyền và phạm vi được cấp"
        actions={<Button variant="primary" size="lg" icon={<Save className="h-4 w-4" />} loading={save.pending} disabledReason={!can("admin.roles") ? "Cần quyền quản lý vai trò" : !stagedCount ? "Chưa có thay đổi vai trò" : null} onClick={() => stepUp.ensure(() => void save.run())}>{stagedCount ? `Lưu phân quyền (${stagedCount})` : "Lưu phân quyền"}</Button>}
      />
      <Tabs<Tab>
        className="mb-5"
        value={tab}
        onChange={(v) => setUrl({ tab: v })}
        tabs={adminView ? [
          { key: "matrix", label: "Ma trận quyền" },
          { key: "members", label: "Thành viên và vai trò", badge: stagedCount ? <StatusBadge tone="warning">{stagedCount}</StatusBadge> : undefined },
          { key: "shares", label: "Chia sẻ bản ghi" },
          { key: "exports", label: "Xuất dữ liệu" },
          { key: "sensitive", label: "Trường nhạy cảm" }
        ] : [
          { key: "exports", label: "Xuất dữ liệu" },
          { key: "shares", label: "Chia sẻ bản ghi" }
        ]}
      />
      {tab === "exports" ? <ExportsPanel /> : tab === "shares" ? <Card title="Chia sẻ bản ghi"><SharesPanel /></Card> : (
        <ApiState state={st}>
          {(d) => (
            <>
              {tab === "matrix" ? (
                <div className="space-y-5">
                  <Card title="Ma trận vai trò theo phạm vi bản ghi">
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[720px] text-sm">
                        <caption className="sr-only">Ma trận quyền mặc định (đặc tả mục 20)</caption>
                        <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-3 font-semibold">Quyền</th><th className="px-3 py-3 font-semibold">Sales</th><th className="px-3 py-3 font-semibold">Trưởng nhóm</th><th className="px-3 py-3 font-semibold">GĐ kinh doanh</th><th className="px-3 py-3 font-semibold">Vai trò khác</th></tr></thead>
                        <tbody>
                          {d.matrix.map((r) => (
                            <tr key={r.action} className="border-t border-border"><th scope="row" className="px-3 py-3.5 text-left font-semibold text-navy">{r.action}</th><td className="px-3 py-3.5">{r.sales}</td><td className="px-3 py-3.5">{r.team_lead}</td><td className="px-3 py-3.5">{r.director}</td><td className="px-3 py-3.5">{r.other}</td></tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <Notice tone="info" className="mt-4">Quyền được kiểm tra tại API, tìm kiếm, xuất dữ liệu, tệp và AI. Chỉ ẩn nút trên giao diện là chưa đủ.</Notice>
                  </Card>
                  <Card title="Chi tiết quyền theo vai trò" subtitle="Mặc định từ chối: quyền không có trong vai trò là không được phép">
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[860px] text-sm">
                        <caption className="sr-only">Quyền theo từng vai trò</caption>
                        <thead className="bg-table-head text-navy"><tr><th className="px-3 py-2.5 text-left font-semibold">Nhóm · quyền</th>{d.roles.map((r) => <th key={r.key} className="px-2 py-2.5 text-center font-semibold">{r.label}<span className="block text-[11px] font-normal text-muted">{SCOPE[r.scope] ?? r.scope}</span></th>)}</tr></thead>
                        <tbody>
                          {d.permissions.map((p, i) => (
                            <tr key={p.key} className="border-t border-border">
                              <th scope="row" className="px-3 py-2 text-left font-normal">{i === 0 || d.permissions[i - 1].group !== p.group ? <span className="mr-1 text-xs font-bold uppercase text-primary">{p.group}</span> : null}{p.label}</th>
                              {d.roles.map((r) => <td key={r.key} className="px-2 py-2 text-center">{r.permissions.includes(p.key) ? <Check className="mx-auto h-4 w-4 text-success" aria-label="Có" /> : <Minus className="mx-auto h-4 w-4 text-muted/50" aria-label="Không" />}</td>)}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </Card>
                </div>
              ) : tab === "members" ? (
                <Card title="Thành viên, đội và phạm vi" subtitle="Đổi vai trò cần xác thực lại; nghỉ việc thu hồi phiên và bàn giao có lịch sử">
                  {stagedCount ? <Notice tone="warning" className="mb-3">{stagedCount} thay đổi vai trò chưa lưu. Bấm “Lưu phân quyền” để áp dụng.</Notice> : null}
                  <DataTable<MemberRow>
                    columns={memberCols}
                    rows={d.members}
                    rowKey={(m) => m.id}
                    caption="Thành viên và vai trò"
                    mobileCard={(m) => (
                      <div className="space-y-2">
                        <MemberCell m={m} />
                        <p className="text-sm">{m.role_labels.join(", ")} · {SCOPE[m.scope] ?? m.scope}</p>
                        <p className="text-sm text-muted">Lead mở {m.open_leads} · cơ hội mở {m.open_opportunities}{m.left_at ? ` · nghỉ từ ${dmy(m.left_at)}` : ""}</p>
                        <div className="flex gap-2">{memberCols[memberCols.length - 1].cell(m)}</div>
                      </div>
                    )}
                  />
                </Card>
              ) : (
                <Card title="Trường nhạy cảm và chính sách">
                  <ul className="divide-y divide-border">
                    {d.sensitive_fields.map((f) => <li key={f.field} className="py-3"><p className="font-semibold text-navy">{f.field}</p><p className="text-sm text-text">{f.rule}</p></li>)}
                  </ul>
                  <p className="mt-3 text-sm text-muted">Link tải tệp xuất hết hạn sau {d.export_link_minutes} phút; tải lại phải kiểm tra lại quyền.</p>
                </Card>
              )}
              <div className="mt-4"><MetaBar meta={st.meta} onRefresh={st.reload} /></div>
              {editing ? <EditRolesModal member={editing} roles={d.roles} staged={staged[editing.id]} onClose={() => setEditing(null)} onStage={(s) => { setStaged((x) => ({ ...x, [editing.id]: s })); setEditing(null); }} /> : null}
              {offboarding ? <OffboardModal member={offboarding} onClose={() => setOffboarding(null)} onDone={() => { setOffboarding(null); st.reload(); }} /> : null}
            </>
          )}
        </ApiState>
      )}
      {stepUp.dialog}
    </div>
  );
}
