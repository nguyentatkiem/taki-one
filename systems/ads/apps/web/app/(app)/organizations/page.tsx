"use client";
/**
 * S02 Doanh nghiệp và thương hiệu (UI_02). Cây TAKI GROUP → Taki Academy → AI Business Systems, chi nhánh, người phụ trách,
 * hồ sơ + cấu hình thương hiệu, năng lực vận hành, đội ngũ. Sửa tạo phiên bản mới; chuyển chủ sở hữu cần brand.manage.
 * Brand ngoài phạm vi của người xem chỉ hiện tên trên cây (khoá), không có doanh thu hay tài khoản.
 */
import * as React from "react";
import { Boxes, Building2, CalendarClock, ChevronDown, ChevronRight, Layers3, Lock, Mail, MapPin, Megaphone, Network, Palette, Pencil, Phone, Plus, Save, Settings2, Users, Wallet, Zap, UserCog, BarChart3 } from "lucide-react";
import { AuditTimeline, Button, Card, DataTable, Field, Input, KeyValue, Modal, Notice, PlatformIcon, Select, StatusBadge, Tabs, Textarea, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { Avatar, LockedNote, StatTile, changeText } from "@/components/groupA";
import { api, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { date, dateTime, money, number } from "@/lib/format";

interface Branch { name: string; address: string | null; sales_capacity_daily: number | null; staff: number | null }
interface Settings {
  code: string | null; sector: string | null; status: string;
  identity: { primary_color: string | null; secondary_color: string | null; font: string | null; slogan: string | null };
  channels: { website: string | null; fanpage: string | null; domains: string[] };
  content_rules: { tone: string | null; forbidden_claims: string[] };
  ai: { require_human_review: boolean; notes: string | null };
}
interface BrandView {
  id: string; name: string; parent_brand_id: string | null; parent_name: string | null; path: { id: string; name: string; accessible: boolean }[]; description: string | null;
  owner: { id: string; name: string; email: string; phone_masked: string | null; role_labels: string[] } | null; branches: Branch[]; settings: Settings; created_at: string; updated_at: string; version: number;
  metrics: { products: number; active_campaigns: number; ad_accounts: number | null; spend_minor: string; spend_prev_minor: string; spend_change: number | null; revenue_net_minor: string | null; revenue_change: number | null; orders: number | null; scope_note: string };
  accounts: { id: string; name: string; provider: string; connection_state: string; write_enabled: boolean; autonomy: string; last_sync_at: string | null }[];
  team: { membership_id: string; user_id: string; name: string; roles: string[]; role_labels: string[]; is_owner: boolean; scope: string }[] | null;
  versions: { id: string; version_no: number; kind: string; changed_fields: string[]; note: string | null; actor_name: string | null; snapshot_hash: string; created_at: string }[];
}
interface OrgData {
  tenant: { id: string; name: string; legal_name: string | null; sector: string | null; timezone: string; reporting_currency: string; status: string; created_at: string };
  period: { key: string; label: string };
  scope: { limited: boolean; brand_ids: string[] | null };
  can: { create_brand: boolean; edit: boolean; transfer_owner: boolean; save_version: boolean; view_revenue: boolean; view_accounts: boolean; view_team: boolean };
  tree: { id: string; name: string; parent_brand_id: string | null; locked: boolean; status: string | null }[];
  brands: BrandView[];
  members: { user_id: string; name: string; email: string | null; role_labels: string[] }[];
  totals: { brands: number; branches: number; products: number; ad_accounts: number | null };
}

const FILTERS = { brand: "", tab: "info", cfg: "identity" };
const STATUS: Record<string, { label: string; tone: "success" | "warning" | "neutral" }> = { active: { label: "Đang hoạt động", tone: "success" }, paused: { label: "Tạm dừng", tone: "warning" }, archived: { label: "Lưu trữ", tone: "neutral" } };
const KIND_LABEL: Record<string, string> = { created: "Tạo thương hiệu", edit: "Sửa thông tin", owner: "Chuyển chủ sở hữu", checkpoint: "Lưu phiên bản" };
const FIELD_LABEL: Record<string, string> = { name: "tên", description: "mô tả", branches: "chi nhánh", settings: "cấu hình", parent_brand_id: "trực thuộc", owner_id: "chủ sở hữu" };
const CONN_LABEL: Record<string, { label: string; tone: "success" | "warning" | "danger" | "neutral" }> = { healthy: { label: "Ổn định", tone: "success" }, read_only: { label: "Chỉ đọc", tone: "warning" }, expired: { label: "Hết hạn", tone: "danger" }, revoked: { label: "Đã thu hồi", tone: "neutral" }, error: { label: "Lỗi", tone: "danger" }, pending: { label: "Chờ", tone: "neutral" } };

function errMsg(e: ApiError | null) {
  if (!e) return null;
  const fe = e.fieldErrors ? Object.values(e.fieldErrors).join("; ") : "";
  return fe ? `${e.message} (${fe})` : e.message;
}

export default function OrganizationsPage() {
  const toast = useToast();
  const [raw, setF] = useUrlState(FILTERS);
  const f = { ...FILTERS, ...raw };
  const state = useApi<OrgData>("/organizations");
  const [modal, setModal] = React.useState<null | "create" | "edit" | "owner" | "version" | "branch">(null);
  const d = state.data;
  // Mặc định chọn thương hiệu sâu nhất trên cây trong phạm vi (ví dụ AI Business Systems)
  const fallbackId = d?.tree.filter((n) => !n.locked).pop()?.id;
  const selected = d ? d.brands.find((b) => b.id === f.brand) ?? d.brands.find((b) => b.id === fallbackId) ?? d.brands[0] ?? null : null;
  const editReason = !d ? "Đang tải" : !d.can.edit ? "Bạn không có quyền sửa thông tin thương hiệu" : !selected ? "Chưa chọn thương hiệu" : null;
  const ownerReason = !d ? "Đang tải" : !d.can.transfer_owner ? "Chuyển chủ sở hữu cần quyền brand.manage" : !selected ? "Chưa chọn thương hiệu" : null;
  const versionReason = !d ? "Đang tải" : !d.can.save_version ? "Bạn không có quyền lưu phiên bản" : !selected ? "Chưa chọn thương hiệu" : null;
  const done = (title: string, detail?: string) => {
    setModal(null);
    toast.push({ tone: "success", title, detail });
    state.reload();
  };

  return (
    <>
      <PageHeader
        title="Doanh nghiệp và thương hiệu"
        subtitle="Quản lý cấu trúc doanh nghiệp, thương hiệu, chi nhánh, chủ sở hữu và cấu hình vận hành."
        actions={
          <>
            <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setModal("create")} disabledReason={!d ? "Đang tải" : d.can.create_brand ? null : "Tạo thương hiệu cần quyền brand.manage"}>Tạo thương hiệu</Button>
            <Button icon={<Pencil className="h-4 w-4" />} onClick={() => setModal("edit")} disabledReason={editReason}>Sửa thông tin</Button>
            <Button icon={<UserCog className="h-4 w-4" />} onClick={() => setModal("owner")} disabledReason={ownerReason}>Phân công chủ sở hữu</Button>
            <Button icon={<Save className="h-4 w-4" />} onClick={() => setModal("version")} disabledReason={versionReason}>Lưu phiên bản</Button>
          </>
        }
      />
      <div className="mb-3"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
      <ApiState state={state} skeletonRows={10}>
        {(d) =>
          !selected ? (
            <Notice tone="info" title="Chưa có thương hiệu trong phạm vi của bạn">Liên hệ quản trị doanh nghiệp để được gán phạm vi thương hiệu{d.can.create_brand ? " hoặc tạo thương hiệu mới" : ""}.</Notice>
          ) : (
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
              <div className="space-y-5 xl:col-span-3">
                <OrgTree data={d} selectedId={selected.id} onSelect={(id) => setF({ brand: id })} />
                <Card title="Chi nhánh trực thuộc" icon={<MapPin className="h-5 w-5" />} actions={<Button size="sm" variant="link" icon={<Plus className="h-4 w-4" />} onClick={() => setModal("branch")} disabledReason={editReason}>Thêm chi nhánh</Button>} bodyClassName="p-3">
                  {selected.branches.length ? (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead className="bg-table-head text-left text-navy"><tr><th scope="col" className="px-2 py-2 font-semibold">Chi nhánh</th><th scope="col" className="px-2 py-2 font-semibold">Địa chỉ</th><th scope="col" className="px-2 py-2 text-right font-semibold">Tư vấn/ngày</th></tr></thead>
                        <tbody>
                          {selected.branches.map((b) => (
                            <tr key={b.name} className="border-t border-border">
                              <td className="px-2 py-2 font-semibold text-navy"><span className="inline-flex items-center gap-1.5"><Building2 className="h-4 w-4 text-muted" aria-hidden />{b.name}</span></td>
                              <td className="px-2 py-2 text-muted">{b.address ?? "Chưa ghi"}</td>
                              <td className="px-2 py-2 text-right tabular-nums">{b.sales_capacity_daily ?? "N/A"}{b.staff !== null ? <span className="block text-[11px] text-muted">{b.staff} nhân sự</span> : null}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : <p className="px-2 py-4 text-sm text-muted">Chưa có chi nhánh. {d.can.edit ? "Bấm Thêm chi nhánh để khai báo." : ""}</p>}
                </Card>
                <Card title="Người phụ trách thương hiệu" icon={<Users className="h-5 w-5" />}>
                  {selected.owner ? (
                    <div>
                      <div className="flex items-center gap-3">
                        <Avatar name={selected.owner.name} size={48} />
                        <div className="min-w-0 flex-1">
                          <p className="font-bold text-navy">{selected.owner.name}</p>
                          <p className="text-xs text-muted">{selected.owner.role_labels.join(", ") || "Thành viên"}</p>
                        </div>
                        <StatusBadge tone="success">Chủ sở hữu</StatusBadge>
                      </div>
                      <ul className="mt-4 space-y-2 text-sm">
                        <li className="flex items-center gap-2"><Mail className="h-4 w-4 text-muted" aria-hidden />{selected.owner.email}</li>
                        <li className="flex items-center gap-2"><Phone className="h-4 w-4 text-muted" aria-hidden />{selected.owner.phone_masked ?? "Chưa có"}</li>
                        <li className="flex items-center gap-2"><Building2 className="h-4 w-4 text-muted" aria-hidden />{selected.parent_name ?? d.tenant.name}</li>
                        <li className="flex items-center gap-2"><MapPin className="h-4 w-4 text-muted" aria-hidden />{selected.branches.map((b) => b.name).join(", ") || "Chưa có chi nhánh"}</li>
                      </ul>
                    </div>
                  ) : <p className="text-sm text-muted">Chưa phân công chủ sở hữu.</p>}
                </Card>
              </div>

              <div className="space-y-5 xl:col-span-5">
                <BrandProfile brand={selected} tenantName={d.tenant.name} tab={f.tab} onTab={(t) => setF({ tab: t })} />
                <BrandConfig brand={selected} tab={f.cfg} onTab={(t) => setF({ cfg: t })} onEdit={() => setModal("edit")} editReason={editReason} />
              </div>

              <div className="space-y-5 xl:col-span-4">
                <Card title="Năng lực vận hành" icon={<BarChart3 className="h-5 w-5" />} subtitle={`${d.period.label} · ${selected.metrics.scope_note.toLowerCase()}`}>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <StatTile icon={<Boxes className="h-5 w-5" />} label="Sản phẩm/dịch vụ" value={number(selected.metrics.products)} />
                    <StatTile icon={<Megaphone className="h-5 w-5" />} label="Chiến dịch đang chạy" value={number(selected.metrics.active_campaigns)} />
                    <StatTile icon={<Layers3 className="h-5 w-5" />} label="Tài khoản quảng cáo" value={selected.metrics.ad_accounts === null ? "Ẩn" : number(selected.metrics.ad_accounts)} sub={selected.metrics.ad_accounts === null ? "Cần quyền xem tài khoản" : `${selected.accounts.filter((a) => a.connection_state === "healthy").length} ổn định`} />
                    <StatTile icon={<Wallet className="h-5 w-5" />} label="Chi tiêu tháng" value={money(selected.metrics.spend_minor)} sub={changeText(selected.metrics.spend_change).text} />
                    {d.can.view_revenue ? (
                      <StatTile icon={<BarChart3 className="h-5 w-5" />} label="Doanh thu thuần tháng" value={money(selected.metrics.revenue_net_minor)} sub={`${changeText(selected.metrics.revenue_change).text}${selected.metrics.orders !== null ? ` · ${number(selected.metrics.orders)} đơn` : ""}`} />
                    ) : null}
                  </div>
                  {!d.can.view_revenue ? <div className="mt-3"><LockedNote>Doanh thu chỉ hiển thị cho người có quyền xem doanh thu.</LockedNote></div> : null}
                  <p className="mt-3 text-[11px] text-muted">Nguồn: chi tiêu từ nền tảng (cấp chiến dịch), doanh thu thuần từ đơn hàng CRM theo thương hiệu.</p>
                </Card>
                <Card title={`Đội ngũ thương hiệu${selected.team ? ` (${selected.team.length})` : ""}`} icon={<Users className="h-5 w-5" />} bodyClassName="p-3">
                  {selected.team === null ? (
                    <LockedNote>Danh sách thành viên chỉ hiển thị cho người có quyền xem doanh nghiệp hoặc thành viên.</LockedNote>
                  ) : selected.team.length ? (
                    <ul className="divide-y divide-border">
                      {selected.team.map((m) => (
                        <li key={m.membership_id} className="flex items-center gap-3 px-1 py-2.5">
                          <Avatar name={m.name} size={32} />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold text-navy">{m.name}</p>
                            <p className="truncate text-xs text-muted">{m.role_labels.join(", ")}</p>
                          </div>
                          {m.is_owner ? <StatusBadge tone="info" icon={false}>Chủ sở hữu</StatusBadge> : <StatusBadge tone="neutral" icon={false}>{m.scope === "brand" ? "Riêng thương hiệu" : "Toàn doanh nghiệp"}</StatusBadge>}
                        </li>
                      ))}
                    </ul>
                  ) : <p className="px-2 py-3 text-sm text-muted">Chưa có thành viên được gán.</p>}
                </Card>
                <Card title="Thao tác nhanh" icon={<Zap className="h-5 w-5" />} bodyClassName="space-y-2 p-3">
                  <QuickAction icon={<UserCog className="h-5 w-5" />} title="Phân công chủ sở hữu" desc="Gán hoặc thay đổi chủ sở hữu thương hiệu." onClick={() => setModal("owner")} reason={ownerReason} />
                  <QuickAction icon={<CalendarClock className="h-5 w-5" />} title="Lưu phiên bản" desc="Lưu lại cấu hình hiện tại để đối chiếu." onClick={() => setModal("version")} reason={versionReason} />
                </Card>
              </div>
            </div>
          )
        }
      </ApiState>
      {d && selected ? (
        <>
          <CreateBrandModal open={modal === "create"} onClose={() => setModal(null)} data={d} defaultParent={selected.id} onDone={(id) => { setF({ brand: id }); done("Đã tạo thương hiệu", "Phiên bản 1 đã được lưu."); }} />
          <EditBrandModal open={modal === "edit"} onClose={() => setModal(null)} data={d} brand={selected} onDone={(v) => done("Đã lưu thông tin thương hiệu", `Tạo phiên bản ${v}.`)} />
          <OwnerModal open={modal === "owner"} onClose={() => setModal(null)} data={d} brand={selected} onDone={(v) => done("Đã chuyển chủ sở hữu", `Phiên bản ${v}.`)} />
          <SaveVersionModal open={modal === "version"} onClose={() => setModal(null)} brand={selected} onDone={() => done("Đã lưu phiên bản", "Có thể xem trong tab Lịch sử phiên bản.")} />
          <BranchModal open={modal === "branch"} onClose={() => setModal(null)} brand={selected} onDone={(v) => done("Đã thêm chi nhánh", `Phiên bản ${v}.`)} />
        </>
      ) : null}
    </>
  );
}

function QuickAction({ icon, title, desc, onClick, reason }: { icon: React.ReactNode; title: string; desc: string; onClick: () => void; reason: string | null }) {
  return (
    <button type="button" onClick={onClick} disabled={Boolean(reason)} title={reason ?? undefined} className="flex w-full items-center gap-3 rounded-lg border border-border px-3 py-3 text-left hover:border-primary/50 hover:bg-subtle disabled:cursor-not-allowed disabled:opacity-55">
      <span className="text-primary">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-navy">{title}</span>
        <span className="block text-xs text-muted">{reason ?? desc}</span>
      </span>
      <ChevronRight className="h-4 w-4 text-muted" aria-hidden />
    </button>
  );
}

function OrgTree({ data, selectedId, onSelect }: { data: OrgData; selectedId: string; onSelect: (id: string) => void }) {
  const [collapsed, setCollapsed] = React.useState<string[]>([]);
  const children = (pid: string | null) => data.tree.filter((n) => n.parent_brand_id === pid || (pid === null && n.parent_brand_id !== null && !data.tree.some((x) => x.id === n.parent_brand_id)));
  const render = (pid: string | null, depth: number): React.ReactNode => {
    const nodes = children(pid);
    if (!nodes.length) return null;
    return (
      <ul role="group" className={depth ? "ml-4 border-l border-border pl-3" : ""}>
        {nodes.map((n) => {
          const hasKids = data.tree.some((x) => x.parent_brand_id === n.id);
          const open = !collapsed.includes(n.id);
          const active = n.id === selectedId;
          return (
            <li key={n.id} role="treeitem" aria-selected={active} aria-expanded={hasKids ? open : undefined} className="mt-1.5">
              <div className={`flex items-center gap-1.5 rounded-md px-2 py-2 ${active ? "bg-primary-soft" : "hover:bg-subtle"}`}>
                {hasKids ? (
                  <button type="button" onClick={() => setCollapsed((c) => (open ? [...c, n.id] : c.filter((x) => x !== n.id)))} className="rounded p-0.5 text-muted hover:text-navy" aria-label={open ? `Thu gọn ${n.name}` : `Mở rộng ${n.name}`}>
                    {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                  </button>
                ) : <span className="w-5" />}
                {n.locked ? (
                  <span className="flex min-w-0 flex-1 items-center gap-2 text-sm text-muted" title="Ngoài phạm vi của bạn, chỉ hiện tên để định vị">
                    <Lock className="h-4 w-4 shrink-0" aria-hidden />
                    <span className="truncate">{n.name}</span>
                  </span>
                ) : (
                  <button type="button" onClick={() => onSelect(n.id)} className={`flex min-w-0 flex-1 items-center gap-2 text-left text-sm ${active ? "font-bold text-primary" : "font-semibold text-navy"}`}>
                    <Network className="h-4 w-4 shrink-0" aria-hidden />
                    <span className="truncate">{n.name}</span>
                  </button>
                )}
                <StatusBadge tone={n.locked ? "neutral" : "info"} icon={false} className="text-[11px]">{n.locked ? "Ngoài phạm vi" : hasKids ? "Đơn vị thành viên" : "Thương hiệu"}</StatusBadge>
              </div>
              {hasKids && open ? render(n.id, depth + 1) : null}
            </li>
          );
        })}
      </ul>
    );
  };
  return (
    <Card title="Cây tổ chức doanh nghiệp" icon={<Network className="h-5 w-5" />} bodyClassName="p-3">
      <div role="tree" aria-label="Cây tổ chức">
        <div className="flex items-center justify-between gap-2 rounded-md px-2 py-2">
          <span className="flex items-center gap-2 text-sm font-bold text-navy"><Building2 className="h-4 w-4" aria-hidden />{data.tenant.name}</span>
          <StatusBadge tone="info" icon={false} className="text-[11px]">Tập đoàn</StatusBadge>
        </div>
        <div className="ml-3">{render(null, 1)}</div>
      </div>
      {data.scope.limited ? <div className="mt-3"><LockedNote>Bạn chỉ được xem các thương hiệu trong phạm vi được giao. Đơn vị khoá chỉ hiện tên để định vị, không kèm số liệu.</LockedNote></div> : null}
    </Card>
  );
}

function BrandProfile({ brand, tenantName, tab, onTab }: { brand: BrandView; tenantName: string; tab: string; onTab: (t: string) => void }) {
  const st = STATUS[brand.settings.status] ?? STATUS.active;
  const accCols: Column<BrandView["accounts"][number]>[] = [
    { key: "name", header: "Tài khoản", cell: (a) => <span className="inline-flex items-center gap-2 font-semibold text-navy"><PlatformIcon provider={a.provider} size={16} />{a.name}</span> },
    { key: "state", header: "Kết nối", cell: (a) => <StatusBadge tone={CONN_LABEL[a.connection_state]?.tone ?? "neutral"}>{CONN_LABEL[a.connection_state]?.label ?? a.connection_state}</StatusBadge> },
    { key: "sync", header: "Đồng bộ gần nhất", cell: (a) => <span className="text-xs">{dateTime(a.last_sync_at)}</span> }
  ];
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-lg bg-primary-soft text-primary"><Layers3 className="h-6 w-6" aria-hidden /></span>
          <div className="min-w-0">
            <h2 className="truncate text-xl font-bold text-navy">{brand.name}</h2>
            <p className="text-sm text-muted">Thương hiệu · {brand.parent_name ? `Thuộc ${brand.parent_name}` : `Trực thuộc ${tenantName}`}</p>
          </div>
        </div>
        <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
      </div>
      <Tabs className="mt-4" value={tab as "info"} onChange={onTab} tabs={[{ key: "info", label: "Thông tin chung" }, { key: "scope", label: "Phạm vi & sản phẩm" }, { key: "history", label: "Lịch sử phiên bản" }, { key: "notes", label: "Ghi chú" }]} />
      <div className="pt-3">
        {tab === "scope" ? (
          <div className="space-y-3">
            <KeyValue items={[{ label: "Sản phẩm/dịch vụ", value: number(brand.metrics.products) }, { label: "Tài khoản quảng cáo", value: brand.metrics.ad_accounts === null ? "Cần quyền xem tài khoản" : number(brand.metrics.ad_accounts) }, { label: "Chiến dịch đang chạy", value: number(brand.metrics.active_campaigns) }]} />
            {brand.metrics.ad_accounts !== null ? <DataTable columns={accCols} rows={brand.accounts} rowKey={(a) => a.id} dense empty={<p className="py-4 text-center text-sm text-muted">Thương hiệu chưa có tài khoản quảng cáo trong phạm vi của bạn.</p>} footer={{ total: brand.accounts.length, source: "Kết nối nền tảng" }} /> : null}
          </div>
        ) : tab === "history" ? (
          brand.versions.length ? (
            <AuditTimeline items={brand.versions.map((v) => ({ at: dateTime(v.created_at), actor: v.actor_name ?? undefined, title: `Phiên bản ${v.version_no} · ${KIND_LABEL[v.kind] ?? v.kind}`, detail: [v.changed_fields.length && v.kind !== "created" ? `Thay đổi: ${v.changed_fields.map((x) => FIELD_LABEL[x] ?? x).join(", ")}` : null, v.note, `Mã nội dung ${v.snapshot_hash.slice(0, 10)}`].filter(Boolean).join(" · "), tone: v.kind === "checkpoint" ? "success" : undefined }))} />
          ) : <p className="py-4 text-sm text-muted">Chưa có phiên bản nào được lưu từ hệ thống. Phiên bản hiện tại là v{brand.version}; mỗi lần sửa sẽ tạo phiên bản mới.</p>
        ) : tab === "notes" ? (
          <div className="space-y-3 text-sm">
            <KeyValue items={[{ label: "Giọng thương hiệu", value: brand.settings.content_rules.tone ?? "Chưa thiết lập" }]} />
            <div>
              <p className="mb-1.5 font-semibold text-navy">Câu cam kết bị cấm</p>
              {brand.settings.content_rules.forbidden_claims.length ? <div className="flex flex-wrap gap-1.5">{brand.settings.content_rules.forbidden_claims.map((c) => <StatusBadge key={c} tone="danger" icon={false}>{c}</StatusBadge>)}</div> : <p className="text-muted">Chưa thiết lập.</p>}
            </div>
            {brand.settings.ai.notes ? <p className="rounded-md bg-subtle px-3 py-2">{brand.settings.ai.notes}</p> : null}
          </div>
        ) : (
          <KeyValue items={[
            { label: "Tên thương hiệu", value: brand.name },
            { label: "Mã thương hiệu", value: brand.settings.code ?? <span className="font-normal text-muted">Chưa đặt</span> },
            { label: "Trực thuộc", value: <span className="text-primary">{[tenantName, ...brand.path.slice(0, -1).map((p) => p.name)].join(" › ")}</span> },
            { label: "Lĩnh vực", value: brand.settings.sector ?? <span className="font-normal text-muted">Chưa thiết lập</span> },
            { label: "Mô tả ngắn", value: <span className="font-normal">{brand.description ?? "Chưa có"}</span> },
            { label: "Trạng thái", value: <StatusBadge tone={st.tone}>{st.label}</StatusBadge> },
            { label: "Ngày tạo", value: date(brand.created_at) },
            { label: "Cập nhật gần nhất", value: dateTime(brand.updated_at) },
            { label: "Phiên bản hiện tại", value: <span className="inline-flex items-center gap-2"><span className="rounded bg-subtle px-2 py-0.5">v{brand.version}</span><button type="button" className="text-sm font-semibold text-primary hover:underline" onClick={() => onTab("history")}>Xem lịch sử phiên bản</button></span> }
          ]} />
        )}
      </div>
    </Card>
  );
}

function ColorRow({ label, value }: { label: string; value: string | null }) {
  return (
    <span className="inline-flex items-center gap-2">
      {value ? <span aria-hidden className="h-5 w-5 rounded border border-border" style={{ background: value }} /> : null}
      <span className={value ? "" : "font-normal text-muted"}>{value ?? "Chưa thiết lập"}</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

function BrandConfig({ brand, tab, onTab, onEdit, editReason }: { brand: BrandView; tab: string; onTab: (t: string) => void; onEdit: () => void; editReason: string | null }) {
  const s = brand.settings;
  const unset = <span className="font-normal text-muted">Chưa thiết lập</span>;
  return (
    <Card title="Cấu hình thương hiệu" icon={<Settings2 className="h-5 w-5" />} actions={<Button size="sm" icon={<Pencil className="h-4 w-4" />} onClick={onEdit} disabledReason={editReason}>Sửa cấu hình</Button>}>
      <Tabs value={tab as "identity"} onChange={onTab} tabs={[{ key: "identity", label: "Nhận diện" }, { key: "channels", label: "Kênh & miền" }, { key: "rules", label: "Quy tắc nội dung" }, { key: "ai", label: "Thiết lập AI" }]} />
      <div className="pt-3">
        {tab === "channels" ? (
          <KeyValue items={[{ label: "Website", value: s.channels.website ?? unset }, { label: "Fanpage", value: s.channels.fanpage ?? unset }, { label: "Tên miền", value: s.channels.domains.length ? s.channels.domains.join(", ") : unset }]} />
        ) : tab === "rules" ? (
          <div className="space-y-3 text-sm">
            <KeyValue items={[{ label: "Giọng thương hiệu", value: s.content_rules.tone ?? unset }]} />
            <div>
              <p className="mb-1.5 text-muted">Câu cam kết bị cấm trong quảng cáo</p>
              {s.content_rules.forbidden_claims.length ? <div className="flex flex-wrap gap-1.5">{s.content_rules.forbidden_claims.map((c) => <StatusBadge key={c} tone="danger" icon={false}>{c}</StatusBadge>)}</div> : unset}
            </div>
          </div>
        ) : tab === "ai" ? (
          <KeyValue items={[{ label: "Nội dung AI cần người duyệt", value: s.ai.require_human_review ? "Bắt buộc" : "Không bắt buộc" }, { label: "Ghi chú cho AI", value: s.ai.notes ?? unset }]} />
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-[150px_minmax(0,1fr)]">
            <div className="flex flex-col items-center justify-center rounded-lg border border-border p-4 text-center">
              <Palette className="h-8 w-8 text-primary" aria-hidden />
              <p className="mt-2 text-sm font-bold text-navy">{brand.name}</p>
              <p className="text-[11px] text-muted">Chưa tải logo</p>
            </div>
            <KeyValue items={[{ label: "Màu chủ đạo", value: <ColorRow label="Màu chủ đạo" value={s.identity.primary_color} /> }, { label: "Màu phụ", value: <ColorRow label="Màu phụ" value={s.identity.secondary_color} /> }, { label: "Font chữ", value: s.identity.font ?? unset }, { label: "Khẩu hiệu", value: s.identity.slogan ?? unset }]} />
          </div>
        )}
      </div>
    </Card>
  );
}

function CreateBrandModal({ open, onClose, data, defaultParent, onDone }: { open: boolean; onClose: () => void; data: OrgData; defaultParent: string; onDone: (id: string) => void }) {
  const [name, setName] = React.useState("");
  const [parent, setParent] = React.useState(defaultParent);
  const [owner, setOwner] = React.useState("");
  const [desc, setDesc] = React.useState("");
  React.useEffect(() => { if (open) { setName(""); setParent(defaultParent); setOwner(""); setDesc(""); } }, [open, defaultParent]);
  const act = useAction(async (key: string) => (await api.post<{ id: string }>("/brands", { name: name.trim(), parent_brand_id: parent || null, owner_id: owner, description: desc.trim() || null }, key)).data);
  const n = name.trim().length;
  const reason = n < 2 || n > 120 ? "Tên thương hiệu từ 2 đến 120 ký tự" : !owner ? "Chọn chủ sở hữu" : data.scope.limited && !parent ? "Phạm vi của bạn cần chọn thương hiệu cha" : null;
  return (
    <Modal open={open} onClose={onClose} title="Tạo thương hiệu" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={reason} onClick={async () => { const r = await act.run(); if (r) onDone(r.id); }}>Tạo thương hiệu</Button></>}>
      <div className="space-y-4">
        {act.error ? <Notice tone="danger">{errMsg(act.error)}</Notice> : null}
        <Field label="Tên thương hiệu" required htmlFor="nb-name" hint={`${n}/120 ký tự`} error={act.error?.fieldErrors?.name}><Input id="nb-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Trực thuộc" htmlFor="nb-parent" error={act.error?.fieldErrors?.parent_brand_id}>
          <Select id="nb-parent" value={parent} onChange={(e) => setParent(e.target.value)}>
            {!data.scope.limited ? <option value="">{data.tenant.name} (cấp gốc)</option> : null}
            {data.brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
        <Field label="Chủ sở hữu" required htmlFor="nb-owner" hint="Chỉ thành viên đang hoạt động của doanh nghiệp" error={act.error?.fieldErrors?.owner_id}>
          <Select id="nb-owner" value={owner} onChange={(e) => setOwner(e.target.value)}>
            <option value="">Chọn thành viên</option>
            {data.members.map((m) => <option key={m.user_id} value={m.user_id}>{m.name} · {m.role_labels.join(", ")}</option>)}
          </Select>
        </Field>
        <Field label="Mô tả ngắn" htmlFor="nb-desc"><Textarea id="nb-desc" rows={3} maxLength={500} value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function EditBrandModal({ open, onClose, data, brand, onDone }: { open: boolean; onClose: () => void; data: OrgData; brand: BrandView; onDone: (v: number) => void }) {
  const init = React.useCallback(() => ({
    name: brand.name, description: brand.description ?? "", parent: brand.parent_brand_id ?? "", code: brand.settings.code ?? "", sector: brand.settings.sector ?? "", status: brand.settings.status,
    primary: brand.settings.identity.primary_color ?? "", secondary: brand.settings.identity.secondary_color ?? "", font: brand.settings.identity.font ?? "", slogan: brand.settings.identity.slogan ?? "",
    website: brand.settings.channels.website ?? "", fanpage: brand.settings.channels.fanpage ?? "", tone: brand.settings.content_rules.tone ?? "", forbidden: brand.settings.content_rules.forbidden_claims.join("\n"),
    review: brand.settings.ai.require_human_review, aiNotes: brand.settings.ai.notes ?? "", reason: ""
  }), [brand]);
  const [v, setV] = React.useState(init);
  React.useEffect(() => { if (open) setV(init()); }, [open, init]);
  const set = (k: keyof ReturnType<typeof init>) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setV((x) => ({ ...x, [k]: e.target.value }));
  // Loại chính nó và thương hiệu con khỏi danh sách trực thuộc (server vẫn kiểm chu trình)
  const descendants = React.useMemo(() => {
    const out = new Set<string>([brand.id]);
    let grow = true;
    while (grow) { grow = false; for (const n of data.tree) if (n.parent_brand_id && out.has(n.parent_brand_id) && !out.has(n.id)) { out.add(n.id); grow = true; } }
    return out;
  }, [brand.id, data.tree]);
  const act = useAction(async (key: string) => {
    const body: Record<string, unknown> = {
      version: brand.version,
      name: v.name.trim(),
      description: v.description.trim() || null,
      settings: {
        code: v.code.trim() ? v.code.trim().toUpperCase() : null, sector: v.sector.trim() || null, status: v.status,
        identity: { primary_color: v.primary.trim() || null, secondary_color: v.secondary.trim() || null, font: v.font.trim() || null, slogan: v.slogan.trim() || null },
        channels: { website: v.website.trim() || null, fanpage: v.fanpage.trim() || null },
        tone: v.tone.trim() || null,
        forbidden_claims: v.forbidden.split("\n").map((x) => x.trim()).filter(Boolean),
        ai: { require_human_review: v.review, notes: v.aiNotes.trim() || null }
      },
      reason: v.reason.trim() || undefined
    };
    if ((v.parent || null) !== brand.parent_brand_id) body.parent_brand_id = v.parent || null;
    return (await api.patch<{ version: number }>(`/brands/${brand.id}`, body, key)).data;
  });
  const n = v.name.trim().length;
  const colorBad = [v.primary, v.secondary].some((c) => c.trim() && !/^#[0-9A-Fa-f]{6}$/.test(c.trim()));
  const reason = n < 2 || n > 120 ? "Tên thương hiệu từ 2 đến 120 ký tự" : colorBad ? "Mã màu dạng #RRGGBB" : null;
  return (
    <Modal open={open} onClose={onClose} size="lg" title={`Sửa thông tin: ${brand.name}`} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={reason} onClick={async () => { const r = await act.run(); if (r) onDone(r.version); }}>Lưu và tạo phiên bản mới</Button></>}>
      <div className="space-y-4">
        <Notice tone="info">Lưu sẽ tạo phiên bản v{brand.version + 1} và ghi nhật ký kiểm toán trước/sau. Nếu người khác đã sửa trước, hệ thống yêu cầu tải lại.</Notice>
        {act.error ? <Notice tone="danger">{errMsg(act.error)}</Notice> : null}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Field label="Tên thương hiệu" required htmlFor="eb-name" hint={`${n}/120 ký tự`} error={act.error?.fieldErrors?.name}><Input id="eb-name" value={v.name} maxLength={120} onChange={set("name")} /></Field>
          <Field label="Trực thuộc" htmlFor="eb-parent" error={act.error?.fieldErrors?.parent_brand_id}>
            <Select id="eb-parent" value={v.parent} onChange={set("parent")}>
              {!data.scope.limited ? <option value="">{data.tenant.name} (cấp gốc)</option> : null}
              {data.brands.filter((b) => !descendants.has(b.id)).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              {brand.parent_brand_id && !data.brands.some((b) => b.id === brand.parent_brand_id) ? <option value={brand.parent_brand_id}>{brand.parent_name ?? brand.parent_brand_id} (ngoài phạm vi)</option> : null}
            </Select>
          </Field>
          <Field label="Mã thương hiệu" htmlFor="eb-code" hint="2-12 ký tự in hoa, số hoặc gạch nối" error={act.error?.fieldErrors?.["settings.code"]}><Input id="eb-code" value={v.code} onChange={set("code")} /></Field>
          <Field label="Lĩnh vực" htmlFor="eb-sector"><Input id="eb-sector" value={v.sector} onChange={set("sector")} /></Field>
          <Field label="Trạng thái" htmlFor="eb-status"><Select id="eb-status" value={v.status} onChange={set("status")}><option value="active">Đang hoạt động</option><option value="paused">Tạm dừng</option><option value="archived">Lưu trữ</option></Select></Field>
          <Field label="Khẩu hiệu" htmlFor="eb-slogan"><Input id="eb-slogan" value={v.slogan} maxLength={160} onChange={set("slogan")} /></Field>
          <Field label="Màu chủ đạo" htmlFor="eb-primary" hint="#RRGGBB" error={act.error?.fieldErrors?.["settings.identity.primary_color"]}><Input id="eb-primary" value={v.primary} onChange={set("primary")} /></Field>
          <Field label="Màu phụ" htmlFor="eb-secondary" hint="#RRGGBB"><Input id="eb-secondary" value={v.secondary} onChange={set("secondary")} /></Field>
          <Field label="Font chữ" htmlFor="eb-font"><Input id="eb-font" value={v.font} maxLength={60} onChange={set("font")} /></Field>
          <Field label="Website" htmlFor="eb-web"><Input id="eb-web" value={v.website} onChange={set("website")} /></Field>
          <Field label="Fanpage" htmlFor="eb-fan"><Input id="eb-fan" value={v.fanpage} onChange={set("fanpage")} /></Field>
          <Field label="Giọng thương hiệu" htmlFor="eb-tone"><Input id="eb-tone" value={v.tone} maxLength={200} onChange={set("tone")} /></Field>
        </div>
        <Field label="Mô tả ngắn" htmlFor="eb-desc"><Textarea id="eb-desc" rows={2} maxLength={500} value={v.description} onChange={set("description")} /></Field>
        <Field label="Câu cam kết bị cấm (mỗi dòng một câu)" htmlFor="eb-forbid"><Textarea id="eb-forbid" rows={3} value={v.forbidden} onChange={set("forbidden")} /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.review} onChange={(e) => setV((x) => ({ ...x, review: e.target.checked }))} className="h-4 w-4 accent-[var(--color-primary)]" />Nội dung do AI tạo bắt buộc người duyệt</label>
        <Field label="Ghi chú cho AI" htmlFor="eb-ai"><Textarea id="eb-ai" rows={2} maxLength={500} value={v.aiNotes} onChange={set("aiNotes")} /></Field>
        <Field label="Lý do thay đổi" htmlFor="eb-reason"><Input id="eb-reason" value={v.reason} maxLength={300} onChange={set("reason")} /></Field>
      </div>
    </Modal>
  );
}

function OwnerModal({ open, onClose, data, brand, onDone }: { open: boolean; onClose: () => void; data: OrgData; brand: BrandView; onDone: (v: number) => void }) {
  const [owner, setOwner] = React.useState("");
  const [reason, setReason] = React.useState("");
  React.useEffect(() => { if (open) { setOwner(brand.owner?.id ?? ""); setReason(""); } }, [open, brand.owner?.id]);
  const act = useAction(async (key: string) => (await api.patch<{ version: number }>(`/brands/${brand.id}`, { version: brand.version, owner_id: owner, reason: reason.trim() || undefined }, key)).data);
  const why = !owner ? "Chọn chủ sở hữu mới" : owner === brand.owner?.id ? "Đây là chủ sở hữu hiện tại" : null;
  return (
    <Modal open={open} onClose={onClose} size="sm" title="Phân công chủ sở hữu" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={why} onClick={async () => { const r = await act.run(); if (r) onDone(r.version); }}>Chuyển chủ sở hữu</Button></>}>
      <div className="space-y-4">
        <p className="text-sm">Thương hiệu <b>{brand.name}</b>, chủ sở hữu hiện tại: <b>{brand.owner?.name ?? "chưa có"}</b>.</p>
        {act.error ? <Notice tone="danger">{errMsg(act.error)}</Notice> : null}
        <Field label="Chủ sở hữu mới" required htmlFor="ow-user" hint="Chỉ thành viên đang hoạt động" error={act.error?.fieldErrors?.owner_id}>
          <Select id="ow-user" value={owner} onChange={(e) => setOwner(e.target.value)}>
            <option value="">Chọn thành viên</option>
            {data.members.map((m) => <option key={m.user_id} value={m.user_id}>{m.name} · {m.role_labels.join(", ")}</option>)}
          </Select>
        </Field>
        <Field label="Lý do" htmlFor="ow-reason"><Input id="ow-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function SaveVersionModal({ open, onClose, brand, onDone }: { open: boolean; onClose: () => void; brand: BrandView; onDone: () => void }) {
  const [note, setNote] = React.useState("");
  React.useEffect(() => { if (open) setNote(""); }, [open]);
  const act = useAction(async (key: string) => (await api.post(`/brands/${brand.id}/versions`, { version: brand.version, note: note.trim() }, key)).data);
  return (
    <Modal open={open} onClose={onClose} size="sm" title="Lưu phiên bản" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={note.trim().length < 3 ? "Nhập ghi chú ít nhất 3 ký tự" : null} onClick={async () => { const r = await act.run(); if (r) onDone(); }}>Lưu phiên bản v{brand.version}</Button></>}>
      <div className="space-y-4">
        <p className="text-sm">Chụp lại cấu hình hiện tại của <b>{brand.name}</b> (phiên bản v{brand.version}) để đối chiếu sau này. Thao tác không thay đổi nội dung thương hiệu.</p>
        {act.error ? <Notice tone="danger">{errMsg(act.error)}</Notice> : null}
        <Field label="Ghi chú phiên bản" required htmlFor="sv-note"><Input id="sv-note" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function BranchModal({ open, onClose, brand, onDone }: { open: boolean; onClose: () => void; brand: BrandView; onDone: (v: number) => void }) {
  const [v, setV] = React.useState({ name: "", address: "", capacity: "", staff: "" });
  React.useEffect(() => { if (open) setV({ name: "", address: "", capacity: "", staff: "" }); }, [open]);
  const toInt = (s: string) => (s.trim() === "" ? null : Number(s));
  const act = useAction(async (key: string) => (await api.patch<{ version: number }>(`/brands/${brand.id}`, { version: brand.version, branches: [...brand.branches, { name: v.name.trim(), address: v.address.trim() || null, sales_capacity_daily: toInt(v.capacity), staff: toInt(v.staff) }], reason: `Thêm chi nhánh ${v.name.trim()}` }, key)).data);
  const bad = (s: string) => s.trim() !== "" && (!/^\d+$/.test(s.trim()));
  const why = v.name.trim().length < 2 ? "Tên chi nhánh tối thiểu 2 ký tự" : brand.branches.some((b) => b.name.toLowerCase() === v.name.trim().toLowerCase()) ? "Tên chi nhánh đã tồn tại" : bad(v.capacity) || bad(v.staff) ? "Năng lực và nhân sự là số nguyên không âm" : null;
  return (
    <Modal open={open} onClose={onClose} size="sm" title={`Thêm chi nhánh cho ${brand.name}`} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={why} onClick={async () => { const r = await act.run(); if (r) onDone(r.version); }}>Thêm chi nhánh</Button></>}>
      <div className="space-y-4">
        {act.error ? <Notice tone="danger">{errMsg(act.error)}</Notice> : null}
        <Field label="Tên chi nhánh" required htmlFor="br-name"><Input id="br-name" value={v.name} maxLength={80} onChange={(e) => setV((x) => ({ ...x, name: e.target.value }))} /></Field>
        <Field label="Địa chỉ" htmlFor="br-addr"><Input id="br-addr" value={v.address} maxLength={200} onChange={(e) => setV((x) => ({ ...x, address: e.target.value }))} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Tư vấn/ngày" htmlFor="br-cap"><Input id="br-cap" inputMode="numeric" value={v.capacity} onChange={(e) => setV((x) => ({ ...x, capacity: e.target.value }))} /></Field>
          <Field label="Nhân sự" htmlFor="br-staff"><Input id="br-staff" inputMode="numeric" value={v.staff} onChange={(e) => setV((x) => ({ ...x, staff: e.target.value }))} /></Field>
        </div>
      </div>
    </Modal>
  );
}
