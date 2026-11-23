"use client";
/**
 * G1 Chat: M06 Tạo và quản lý nhóm. Thông tin chung (tên, quyền riêng tư, mô tả 200 ký tự, mục đích, quy ước, chính sách lịch sử),
 * Thành viên (vai trò, thêm/xoá, chuyển chủ sở hữu), Quyền hạn (ma trận tách biệt), Lịch sử hoạt động; rời nhóm, lưu trữ/khôi phục.
 * /chat/new-group: tạo nhóm làm việc hoặc kênh.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Archive, ArchiveRestore, Crown, ExternalLink, History, Info, LogOut, MessageSquare, Plus, Shield, Trash2, UserMinus, Users } from "lucide-react";
import { AuditTimeline, Button, Card, Checkbox, ConfirmDialog, EmptyState, ErrorState, Field, Input, LoadingBlock, Modal, Notice, Select, Tabs, Textarea, cn, useToast } from "@taki/design-system";
import { fold } from "@taki/domain";
import { api, ApiError, useAction, useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { dmy, timeOf } from "@/lib/format";
import { PageHeader } from "./page";
import { MemberPicker, PersonLabel, type MemberLite } from "./common";
import { useConvDetail } from "./g1-conversation";
import { ROLE_LABEL, useQueryParams, type ConvDetail } from "./g1-shared";

const POLICY_ROWS: { key: string; label: string; hint: string }[] = [
  { key: "add_member", label: "Thêm thành viên", hint: "Mời người vào nhóm" },
  { key: "remove_member", label: "Xoá thành viên", hint: "Người bị xoá không đọc được dữ liệu mới" },
  { key: "edit_info", label: "Sửa thông tin nhóm", hint: "Tên, mô tả, quy ước, tab ghim" },
  { key: "pin", label: "Ghim nội dung", hint: "Thông báo, lịch họp, tài liệu, quyết định" },
  { key: "create_card", label: "Tạo thẻ tương tác", hint: "Công việc, khảo sát, lịch họp" },
  { key: "announce_all", label: "Nhắc toàn nhóm (@all)", hint: "Có giới hạn tần suất" },
  { key: "archive", label: "Lưu trữ và khôi phục", hint: "Nhóm lưu trữ chỉ đọc" }
];

const PRIVACY: { key: string; label: string; desc: string }[] = [
  { key: "group", label: "Nhóm làm việc (riêng tư)", desc: "Chỉ thành viên được thêm mới xem và gửi tin." },
  { key: "private_channel", label: "Kênh riêng tư theo lời mời", desc: "Kênh phòng ban hoặc chủ đề, chỉ người được mời tham gia." },
  { key: "public_channel", label: "Kênh công khai trong doanh nghiệp", desc: "Nhân viên trong doanh nghiệp tìm thấy và tự tham gia; khách không tham gia được." }
];

export function HistoryPolicyHelp({ value }: { value: string }) {
  return (
    <div className="mt-1.5 rounded-md bg-subtle px-3 py-2 text-xs text-muted">
      {value === "full" ? (
        <><span className="font-semibold text-navy">Toàn bộ:</span> thành viên mới đọc được mọi tin cũ, kể cả trao đổi trước khi họ tham gia. Chỉ chọn khi nội dung nhóm phù hợp để người mới xem lại.</>
      ) : (
        <><span className="font-semibold text-navy">Từ khi tham gia (mặc định):</span> thành viên mới chỉ thấy tin từ lúc được thêm vào. Tin cũ, tệp cũ và tóm tắt AI của phần cũ không hiển thị với họ.</>
      )}
    </div>
  );
}

type Tab = "info" | "members" | "policy" | "activity";

export function GroupSettings({ id }: { id: string }) {
  const detail = useConvDetail(id);
  const params = useQueryParams();
  const [tab, setTab] = React.useState<Tab>((params.get("tab") as Tab) || "info");
  React.useEffect(() => { const t = params.get("tab") as Tab; if (t) setTab(t); }, [params]);
  if (detail.error) return <ErrorState message={detail.error.status === 404 ? "Không tìm thấy nhóm hoặc bạn không còn quyền xem" : detail.error.message} code={detail.error.code} onRetry={detail.reload} />;
  if (!detail.data) return <LoadingBlock rows={8} />;
  const conv = detail.data;
  if (conv.kind === "dm") return <Notice tone="info" title="Tin nhắn riêng không có phần quản lý nhóm">Hãy tạo nhóm nếu cần thêm người. <Link href={`/chat/${id}`} className="font-semibold underline">Quay lại hội thoại</Link></Notice>;
  const nav: { key: Tab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { key: "info", label: "Thông tin chung", icon: Info },
    { key: "members", label: `Thành viên (${conv.member_count})`, icon: Users },
    { key: "policy", label: "Quyền hạn", icon: Shield },
    { key: "activity", label: "Lịch sử hoạt động", icon: History }
  ];
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Quản lý nhóm" breadcrumb={[{ href: `/chat/${id}`, label: conv.name }, { href: `/chat/${id}/settings`, label: "Quản lý nhóm" }]} badges={conv.status === "archived" ? <span className="rounded-full bg-subtle px-2.5 py-0.5 text-xs font-semibold text-muted">Đã lưu trữ</span> : null} />
      <div className="md:hidden"><Tabs tabs={nav.map((n) => ({ key: n.key, label: n.label }))} value={tab} onChange={setTab} /></div>
      <div className="mt-4 grid gap-5 md:mt-0 md:grid-cols-[220px_1fr]">
        <nav aria-label="Mục quản lý nhóm" className="hidden md:block">
          <ul className="space-y-1">
            {nav.map((n) => (
              <li key={n.key}>
                <button type="button" onClick={() => setTab(n.key)} aria-current={tab === n.key ? "page" : undefined} className={cn("flex min-h-11 w-full items-center gap-2.5 rounded-md px-3 text-left text-sm font-semibold", tab === n.key ? "bg-primary-soft text-primary" : "text-navy hover:bg-subtle")}>
                  <n.icon className="h-4 w-4" aria-hidden />{n.label}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <div className="min-w-0">
          {tab === "info" ? <InfoForm conv={conv} reload={detail.reload} /> : null}
          {tab === "members" ? <MembersTab conv={conv} reload={detail.reload} /> : null}
          {tab === "policy" ? <PolicyTab conv={conv} reload={detail.reload} /> : null}
          {tab === "activity" ? <ActivityTab conv={conv} /> : null}
        </div>
      </div>
    </div>
  );
}

function InfoForm({ conv, reload }: { conv: ConvDetail; reload: () => void }) {
  const toast = useToast();
  const router = useRouter();
  const init = React.useCallback(() => ({ name: conv.raw_name ?? conv.name, kind: conv.kind, description: conv.description ?? "", purpose: conv.purpose ?? "", conventions: conv.conventions ?? "", history_policy: conv.history_policy, allow_guests: conv.allow_guests }), [conv]);
  const [f, setF] = React.useState(init);
  React.useEffect(() => setF(init()), [init]);
  const dirty = JSON.stringify(f) !== JSON.stringify(init());
  const save = useAction(async (key: string) => (await api.patch(`/conversations/${conv.id}`, { ...f, description: f.description || null, purpose: f.purpose || null, conventions: f.conventions || null, expected_version: conv.version }, key)).data);
  const [leaveOpen, setLeaveOpen] = React.useState(false);
  const [archiveOpen, setArchiveOpen] = React.useState(false);
  const leave = useAction(async (key: string) => (await api.post(`/conversations/${conv.id}/leave`, {}, key)).data, { silent: true });
  const archive = useAction(async (key: string, reason: string) => (await api.post(`/conversations/${conv.id}/${conv.status === "archived" ? "restore" : "archive"}`, { reason: reason || null, expected_version: conv.version }, key)).data);
  const readOnly = !conv.can.edit_info || conv.status === "archived";
  const reason = readOnly ? (conv.status === "archived" ? "Nhóm đã lưu trữ, khôi phục trước khi sửa" : "Vai trò của bạn không có quyền sửa thông tin nhóm") : !dirty ? "Chưa có thay đổi" : f.name.trim().length < 2 ? "Tên nhóm cần ít nhất 2 ký tự" : f.description.length > 200 ? "Mô tả tối đa 200 ký tự" : null;
  return (
    <div className="space-y-5">
      <Card title="Thông tin chung" subtitle={readOnly ? "Bạn đang xem ở chế độ chỉ đọc" : undefined}>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Tên nhóm" htmlFor="g-name" required><Input id="g-name" value={f.name} maxLength={80} disabled={readOnly} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Quyền riêng tư" htmlFor="g-kind" required hint={PRIVACY.find((p) => p.key === f.kind)?.desc}>
            <Select id="g-kind" value={f.kind} disabled={readOnly} onChange={(e) => setF({ ...f, kind: e.target.value, allow_guests: e.target.value === "public_channel" ? false : f.allow_guests })}>
              {PRIVACY.map((p) => <option key={p.key} value={p.key} disabled={p.key === "public_channel" && conv.guest_count > 0}>{p.label}</option>)}
            </Select>
          </Field>
          <Field label={`Mô tả nhóm (${f.description.length}/200)`} htmlFor="g-desc" className="md:col-span-2" error={f.description.length > 200 ? "Tối đa 200 ký tự" : null}>
            <Textarea id="g-desc" rows={2} value={f.description} disabled={readOnly} onChange={(e) => setF({ ...f, description: e.target.value })} invalid={f.description.length > 200} />
          </Field>
          <Field label="Mục đích" htmlFor="g-purpose"><Input id="g-purpose" value={f.purpose} maxLength={200} disabled={readOnly} onChange={(e) => setF({ ...f, purpose: e.target.value })} /></Field>
          <Field label="Chính sách lưu lịch sử cho thành viên mới" htmlFor="g-history">
            <Select id="g-history" value={f.history_policy} disabled={readOnly || f.kind === "public_channel"} onChange={(e) => setF({ ...f, history_policy: e.target.value as "since_join" | "full" })}>
              <option value="since_join">Từ khi tham gia</option>
              <option value="full">Toàn bộ lịch sử</option>
            </Select>
            <HistoryPolicyHelp value={f.kind === "public_channel" ? "full" : f.history_policy} />
          </Field>
          <Field label="Quy ước trao đổi" htmlFor="g-conv" className="md:col-span-2"><Textarea id="g-conv" rows={3} maxLength={1000} value={f.conventions} disabled={readOnly} onChange={(e) => setF({ ...f, conventions: e.target.value })} /></Field>
          <div className="md:col-span-2">
            <Checkbox label="Cho phép khách ngoài doanh nghiệp" description={f.kind === "public_channel" ? "Kênh công khai không nhận khách." : "Khách có nhãn Khách và ngày hết hạn; chỉ thấy nhóm được chỉ định."} checked={f.allow_guests} disabled={readOnly || f.kind === "public_channel"} onChange={(v) => setF({ ...f, allow_guests: v })} />
          </div>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button onClick={() => setF(init())} disabledReason={dirty ? null : "Chưa có thay đổi"}>Huỷ</Button>
          <Button variant="primary" loading={save.pending} disabledReason={reason} onClick={async () => { const r = await save.run(); if (r) { toast.push({ tone: "success", title: "Đã lưu thay đổi" }); reload(); } else if (save.error?.code === "VERSION_CONFLICT") reload(); }}>Lưu</Button>
        </div>
      </Card>
      <TabsCard conv={conv} reload={reload} />
      <Card title="Rời nhóm và lưu trữ">
        <div className="flex flex-wrap gap-3">
          {conv.can.leave ? <Button variant="secondary" icon={<LogOut className="h-4 w-4" />} onClick={() => setLeaveOpen(true)}>Rời nhóm</Button> : null}
          {conv.can.archive ? (
            <Button variant={conv.status === "archived" ? "primary" : "warning"} icon={conv.status === "archived" ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />} onClick={() => setArchiveOpen(true)}>{conv.status === "archived" ? "Khôi phục nhóm" : "Lưu trữ nhóm"}</Button>
          ) : <p className="text-sm text-muted">Chỉ vai trò được phép trong mục Quyền hạn mới lưu trữ hoặc khôi phục nhóm.</p>}
        </div>
        {conv.my.role === "owner" ? <p className="mt-2 text-xs text-muted">Bạn là chủ sở hữu: cần chuyển quyền chủ sở hữu cho thành viên khác trước khi rời nhóm (mục Thành viên).</p> : null}
      </Card>
      <ConfirmDialog
        open={leaveOpen}
        onClose={() => setLeaveOpen(false)}
        title="Rời nhóm?"
        description="Sau khi rời, bạn không đọc được tin mới, tệp mới hay tóm tắt AI của nhóm."
        confirmLabel="Rời nhóm"
        tone="danger"
        loading={leave.pending}
        onConfirm={async () => {
          const r = await leave.run();
          if (r) { toast.push({ tone: "success", title: "Đã rời nhóm" }); router.push("/chat"); return; }
          const err = leave.error as ApiError | null;
          setLeaveOpen(false);
          toast.push({ tone: err?.code === "OWNER_TRANSFER_REQUIRED" ? "warning" : "danger", title: err?.message ?? "Không rời được nhóm" });
        }}
      />
      <ConfirmDialog
        open={archiveOpen}
        onClose={() => setArchiveOpen(false)}
        title={conv.status === "archived" ? "Khôi phục nhóm?" : "Lưu trữ nhóm?"}
        description={conv.status === "archived" ? "Thành viên gửi tin trở lại được." : "Nhóm chuyển sang chỉ đọc: không gửi tin, không thêm người. Lịch sử được giữ nguyên và khôi phục được theo quyền."}
        confirmLabel={conv.status === "archived" ? "Khôi phục" : "Lưu trữ"}
        tone={conv.status === "archived" ? "primary" : "warning"}
        requireReason={conv.status !== "archived"}
        loading={archive.pending}
        onConfirm={async (why) => { const r = await archive.run(why); if (r) { toast.push({ tone: "success", title: conv.status === "archived" ? "Đã khôi phục nhóm" : "Đã lưu trữ nhóm" }); setArchiveOpen(false); reload(); } }}
      />
    </div>
  );
}

function TabsCard({ conv, reload }: { conv: ConvDetail; reload: () => void }) {
  const toast = useToast();
  const [title, setTitle] = React.useState("");
  const [url, setUrl] = React.useState("");
  const add = useAction(async (key: string) => (await api.post(`/conversations/${conv.id}/tabs`, { title: title.trim(), url: url.trim(), kind: "link" }, key)).data);
  const del = useAction(async (key: string, tabId: string) => (await api.del(`/conversations/${conv.id}/tabs/${tabId}`, key)).data);
  const canEdit = conv.can.edit_info && conv.status !== "archived";
  const urlOk = /^https:\/\/[^\s]+$/i.test(url.trim());
  return (
    <Card title="Tab ghim" subtitle="Biểu mẫu hoặc liên kết công cụ; mở ở tab mới bằng tài khoản của từng người, không nhận quyền rộng hơn tài khoản.">
      {conv.tabs.length ? (
        <ul className="mb-3 divide-y divide-border rounded-md border border-border">
          {conv.tabs.map((t) => (
            <li key={t.id} className="flex min-h-11 items-center gap-2 px-3">
              <ExternalLink className="h-4 w-4 text-muted" aria-hidden />
              <a href={t.url} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate text-sm text-primary hover:underline">{t.title}</a>
              {canEdit ? <button type="button" onClick={async () => { const r = await del.run(t.id); if (r) { toast.push({ tone: "success", title: "Đã bỏ tab" }); reload(); } }} aria-label={`Bỏ tab ${t.title}`} className="grid h-9 w-9 place-items-center rounded hover:bg-subtle"><Trash2 className="h-4 w-4 text-muted" aria-hidden /></button> : null}
            </li>
          ))}
        </ul>
      ) : <p className="mb-3 text-sm text-muted">Chưa có tab ghim.</p>}
      {canEdit ? (
        <div className="grid gap-2 md:grid-cols-[1fr_1.5fr_auto]">
          <Input aria-label="Tên tab" placeholder="Tên tab" value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} />
          <Input aria-label="Liên kết https" placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} invalid={Boolean(url) && !urlOk} />
          <Button icon={<Plus className="h-4 w-4" />} loading={add.pending} disabledReason={title.trim().length < 2 ? "Nhập tên tab" : !urlOk ? "Chỉ nhận liên kết https" : null} onClick={async () => { const r = await add.run(); if (r) { setTitle(""); setUrl(""); reload(); } }}>Thêm tab</Button>
        </div>
      ) : null}
    </Card>
  );
}

function MembersTab({ conv, reload }: { conv: ConvDetail; reload: () => void }) {
  const toast = useToast();
  const router = useRouter();
  const members = useApi<{ member: MemberLite; member_id: string; role: string; joined_at: string; left_at: string | null; removed_by: MemberLite | null; is_me: boolean }[]>(`/conversations/${conv.id}/members${conv.can.remove_member ? "?include_left=1" : ""}`);
  const [q, setQ] = React.useState("");
  const [adding, setAdding] = React.useState<MemberLite[]>([]);
  const [removeId, setRemoveId] = React.useState<{ id: string; name: string } | null>(null);
  const [transferOpen, setTransferOpen] = React.useState(false);
  const [transferTo, setTransferTo] = React.useState<MemberLite[]>([]);
  const add = useAction(async (key: string) => (await api.post<{ added: string[] }>(`/conversations/${conv.id}/members`, { member_ids: adding.map((a) => a.id) }, key)).data);
  const remove = useAction(async (key: string, mid: string) => (await api.del(`/conversations/${conv.id}/members/${mid}`, key)).data);
  const role = useAction(async (key: string, mid: string, r: string) => (await api.patch(`/conversations/${conv.id}/members/${mid}`, { role: r }, key)).data);
  const transfer = useAction(async (key: string) => (await api.post(`/conversations/${conv.id}/transfer-owner`, { member_id: transferTo[0]?.id, expected_version: conv.version }, key)).data);
  const dm = useAction(async (key: string, mid: string) => (await api.post<{ id: string }>("/conversations/dm", { member_id: mid }, key)).data);
  const refresh = () => { members.reload(); reload(); };
  if (members.error) return <ErrorState message={members.error.message} code={members.error.code} onRetry={members.reload} />;
  if (!members.data) return <LoadingBlock rows={6} />;
  const activeList = members.data.filter((m) => !m.left_at && (!q.trim() || fold(`${m.member.display_name} ${m.member.full_name} ${m.member.title ?? ""}`).includes(fold(q))));
  const former = members.data.filter((m) => m.left_at);
  const existing = members.data.filter((m) => !m.left_at).map((m) => m.member_id);
  const archived = conv.status === "archived";
  return (
    <div className="space-y-5">
      <Card title={`Thành viên (${conv.member_count})`} actions={conv.can.transfer_owner ? <Button size="sm" icon={<Crown className="h-4 w-4" />} onClick={() => setTransferOpen(true)}>Chuyển chủ sở hữu</Button> : undefined}>
        {conv.can.add_member && !archived ? (
          <div className="mb-4 grid gap-2 md:grid-cols-[1fr_auto]">
            <MemberPicker value={adding} onChange={setAdding} multiple exclude={existing} label="Thêm thành viên" placeholder="Tìm người để thêm vào nhóm…" />
            <Button variant="primary" icon={<Plus className="h-4 w-4" />} loading={add.pending} disabledReason={adding.length ? null : "Chọn người cần thêm"} onClick={async () => { const r = await add.run(); if (r) { toast.push({ tone: "success", title: `Đã thêm ${r.added.length} thành viên`, detail: conv.history_policy === "full" ? "Thành viên mới xem được toàn bộ lịch sử" : "Thành viên mới xem tin từ khi tham gia" }); setAdding([]); refresh(); } }}>Thêm thành viên</Button>
          </div>
        ) : null}
        <label className="mb-3 block">
          <span className="sr-only">Tìm thành viên</span>
          <Input placeholder="Tìm thành viên…" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead><tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted"><th className="py-2 pr-3 font-semibold">Thành viên</th><th className="py-2 pr-3 font-semibold">Chức danh</th><th className="py-2 pr-3 font-semibold">Vai trò</th><th className="py-2 font-semibold"><span className="sr-only">Thao tác</span></th></tr></thead>
            <tbody>
              {activeList.map((m) => (
                <tr key={m.member_id} className="border-b border-border/60">
                  <td className="py-2 pr-3"><PersonLabel member={m.member} sub={`Tham gia ${dmy(m.joined_at)}`} size={32} /></td>
                  <td className="py-2 pr-3 text-muted">{m.member.title ?? ""}</td>
                  <td className="py-2 pr-3">
                    {conv.my.role === "owner" && !m.is_me && (m.role === "admin" || m.role === "member") && !archived ? (
                      <select aria-label={`Vai trò của ${m.member.display_name}`} value={m.role} onChange={async (e) => { const r = await role.run(m.member_id, e.target.value); if (r) { toast.push({ tone: "success", title: "Đã đổi vai trò" }); members.reload(); } }} className="h-9 rounded-md border border-border-strong bg-surface px-2 text-sm">
                        <option value="admin">Quản trị viên</option>
                        <option value="member">Thành viên</option>
                      </select>
                    ) : <span className={cn("rounded px-2 py-0.5 text-xs font-semibold", m.role === "owner" ? "bg-primary-soft text-primary" : m.role === "admin" ? "bg-ai-soft text-ai" : m.role === "guest" ? "bg-warning-soft text-warning" : "bg-subtle text-muted")}>{ROLE_LABEL[m.role]}</span>}
                  </td>
                  <td className="py-2 text-right">
                    <span className="inline-flex gap-1">
                      {!m.is_me ? <button type="button" onClick={async () => { const r = await dm.run(m.member_id); if (r) router.push(`/chat/${r.id}`); }} aria-label={`Nhắn tin cho ${m.member.display_name}`} className="grid h-9 w-9 place-items-center rounded hover:bg-subtle"><MessageSquare className="h-4 w-4 text-muted" aria-hidden /></button> : null}
                      {conv.can.remove_member && !m.is_me && m.role !== "owner" && !(m.role === "admin" && conv.my.role !== "owner") && !archived ? (
                        <button type="button" onClick={() => setRemoveId({ id: m.member_id, name: m.member.display_name })} aria-label={`Xoá ${m.member.display_name} khỏi nhóm`} className="grid h-9 w-9 place-items-center rounded hover:bg-danger-soft"><UserMinus className="h-4 w-4 text-danger" aria-hidden /></button>
                      ) : null}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {former.length ? (
        <Card title={`Thành viên đã rời (${former.length})`}>
          <ul className="space-y-2">
            {former.map((m) => <li key={m.member_id} className="flex items-center justify-between gap-2 text-sm"><PersonLabel member={m.member} sub={`Rời ${dmy(m.left_at)}${m.removed_by && m.removed_by.id !== m.member_id ? ` · xoá bởi ${m.removed_by.display_name}` : ""}`} size={30} /></li>)}
          </ul>
          <p className="mt-2 text-xs text-muted">Người đã rời không đọc được dữ liệu mới của nhóm qua giao diện, API, tìm kiếm, liên kết tải mới hay trợ lý AI.</p>
        </Card>
      ) : null}
      <ConfirmDialog
        open={Boolean(removeId)}
        onClose={() => setRemoveId(null)}
        title={`Xoá ${removeId?.name ?? ""} khỏi nhóm?`}
        description="Người này sẽ không đọc được tin mới, tệp mới, kết quả tìm kiếm hay tóm tắt AI của nhóm. Bản đã tải về trước đó không thu hồi được."
        confirmLabel="Xoá khỏi nhóm"
        tone="danger"
        loading={remove.pending}
        onConfirm={async () => { const r = await remove.run(removeId!.id); if (r) { toast.push({ tone: "success", title: "Đã xoá khỏi nhóm" }); setRemoveId(null); refresh(); } }}
      />
      <Modal open={transferOpen} onClose={() => setTransferOpen(false)} title="Chuyển quyền chủ sở hữu" footer={<><Button onClick={() => setTransferOpen(false)}>Huỷ</Button><Button variant="primary" loading={transfer.pending} disabledReason={transferTo.length ? null : "Chọn thành viên nhận quyền"} onClick={async () => { const r = await transfer.run(); if (r) { toast.push({ tone: "success", title: "Đã chuyển quyền chủ sở hữu" }); setTransferOpen(false); refresh(); } }}>Chuyển quyền</Button></>}>
        <p className="mb-3 text-sm text-muted">Bạn sẽ trở thành quản trị viên. Người nhận phải là nhân viên đang là thành viên nhóm (không phải khách).</p>
        <MemberPicker value={transferTo} onChange={setTransferTo} scope={`conversation:${conv.id}`} exclude={[...members.data.filter((m) => m.is_me || m.role === "guest").map((m) => m.member_id)]} label="Người nhận quyền chủ sở hữu" placeholder="Chọn thành viên…" />
      </Modal>
    </div>
  );
}

function PolicyTab({ conv, reload }: { conv: ConvDetail; reload: () => void }) {
  const toast = useToast();
  const [p, setP] = React.useState<Record<string, string[]>>(conv.policy);
  React.useEffect(() => setP(conv.policy), [conv.policy]);
  const save = useAction(async (key: string) => (await api.put(`/conversations/${conv.id}/policy`, { policy: Object.fromEntries(POLICY_ROWS.map((r) => [r.key, p[r.key] ?? ["owner"]])), expected_version: conv.version }, key)).data);
  const editable = conv.can.manage_policy && conv.status !== "archived";
  const dirty = JSON.stringify(p) !== JSON.stringify(conv.policy);
  const toggle = (k: string, role: string, on: boolean) => setP((cur) => ({ ...cur, [k]: on ? [...new Set([...(cur[k] ?? []), role])] : (cur[k] ?? []).filter((r) => r !== role) }));
  return (
    <Card title="Quyền hạn trong nhóm" subtitle="Mỗi quyền tách biệt. Chủ sở hữu luôn có mọi quyền. Máy chủ kiểm tra lại quyền ở mọi thao tác.">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] text-sm">
          <thead><tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted"><th className="py-2 pr-3 font-semibold">Quyền</th><th className="py-2 text-center font-semibold">Chủ sở hữu</th><th className="py-2 text-center font-semibold">Quản trị viên</th><th className="py-2 text-center font-semibold">Thành viên</th></tr></thead>
          <tbody>
            {POLICY_ROWS.map((r) => (
              <tr key={r.key} className="border-b border-border/60">
                <td className="py-2.5 pr-3"><span className="font-semibold text-navy">{r.label}</span><span className="block text-xs text-muted">{r.hint}</span></td>
                <td className="text-center"><input type="checkbox" checked disabled aria-label={`${r.label}: chủ sở hữu (luôn có)`} className="h-4 w-4" /></td>
                {(["admin", "member"] as const).map((role) => (
                  <td key={role} className="text-center"><input type="checkbox" className="h-5 w-5" checked={(p[r.key] ?? []).includes(role)} disabled={!editable || (r.key === "archive" && role === "member")} onChange={(e) => toggle(r.key, role, e.target.checked)} aria-label={`${r.label}: ${ROLE_LABEL[role]}`} /></td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={() => setP(conv.policy)} disabledReason={dirty ? null : "Chưa có thay đổi"}>Huỷ</Button>
        <Button variant="primary" loading={save.pending} disabledReason={!editable ? "Chỉ chủ sở hữu được sửa quyền hạn" : !dirty ? "Chưa có thay đổi" : null} onClick={async () => { const r = await save.run(); if (r) { toast.push({ tone: "success", title: "Đã lưu quyền hạn" }); reload(); } else if (save.error?.code === "VERSION_CONFLICT") reload(); }}>Lưu</Button>
      </div>
    </Card>
  );
}

function ActivityTab({ conv }: { conv: ConvDetail }) {
  const st = useApi<{ id: string; at: string; actor_name: string | null; action: string; summary: string; reason: string | null }[]>(`/conversations/${conv.id}/activity`);
  if (st.error) return <ErrorState message={st.error.message} code={st.error.code} onRetry={st.reload} />;
  if (!st.data) return <LoadingBlock rows={6} />;
  return (
    <Card title="Lịch sử hoạt động" subtitle="Thay đổi thành viên, vai trò, quyền hạn, thông tin nhóm, ghim, lưu trữ.">
      {st.data.length ? <AuditTimeline items={st.data.map((a) => ({ at: `${timeOf(a.at)} ${dmy(a.at)}`, title: a.summary, actor: a.actor_name ?? undefined, detail: a.reason ? `Lý do: ${a.reason}` : undefined }))} /> : <EmptyState title="Chưa có hoạt động quản trị" />}
    </Card>
  );
}

// ---------------------------------------------------------------- Tạo nhóm / kênh

export function NewGroupForm() {
  const router = useRouter();
  const toast = useToast();
  const { can } = useSession();
  const canGroup = can("chat.create_group");
  const canChannel = can("chat.create_channel");
  const [kind, setKind] = React.useState(canGroup ? "group" : "private_channel");
  const [name, setName] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [purpose, setPurpose] = React.useState("");
  const [members, setMembers] = React.useState<MemberLite[]>([]);
  const [history, setHistory] = React.useState<"since_join" | "full">("since_join");
  const [guests, setGuests] = React.useState(false);
  const create = useAction(async (key: string) => (await api.post<{ id: string }>("/conversations", { kind, name: name.trim(), description: description.trim() || null, purpose: purpose.trim() || null, member_ids: members.map((m) => m.id), history_policy: history, allow_guests: kind !== "public_channel" && guests }, key)).data);
  const allowedKind = (k: string) => (k === "group" ? canGroup : canChannel);
  const reason = !allowedKind(kind) ? "Vai trò của bạn không tạo được loại này" : name.trim().length < 2 ? "Nhập tên nhóm (ít nhất 2 ký tự)" : description.length > 200 ? "Mô tả tối đa 200 ký tự" : null;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Tạo nhóm hoặc kênh" breadcrumb={[{ href: "/chat", label: "Chat" }, { href: "/chat/new-group", label: "Tạo nhóm" }]} />
      <Card>
        <div className="space-y-4">
          <fieldset>
            <legend className="mb-2 text-sm font-semibold text-navy">Loại và quyền riêng tư</legend>
            <div className="grid gap-2 md:grid-cols-3">
              {PRIVACY.map((p) => (
                <label key={p.key} className={cn("flex cursor-pointer flex-col gap-1 rounded-lg border p-3 text-sm", kind === p.key ? "border-primary bg-primary-soft" : "border-border", !allowedKind(p.key) && "cursor-not-allowed opacity-50")}>
                  <span className="flex items-center gap-2 font-semibold text-navy"><input type="radio" name="kind" value={p.key} checked={kind === p.key} disabled={!allowedKind(p.key)} onChange={() => setKind(p.key)} />{p.label}</span>
                  <span className="text-xs text-muted">{p.desc}{!allowedKind(p.key) ? " (vai trò của bạn không tạo được)" : ""}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <Field label="Tên nhóm" htmlFor="ng-name" required><Input id="ng-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Ví dụ: Dự án Landing Tết 2027" /></Field>
          <Field label={`Mô tả (${description.length}/200)`} htmlFor="ng-desc" error={description.length > 200 ? "Tối đa 200 ký tự" : null}><Textarea id="ng-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
          <Field label="Mục đích" htmlFor="ng-purpose"><Input id="ng-purpose" value={purpose} maxLength={200} onChange={(e) => setPurpose(e.target.value)} /></Field>
          <Field label="Thành viên" htmlFor="ng-members" hint="Bạn là chủ sở hữu. Có thể thêm người sau.">
            <MemberPicker id="ng-members" value={members} onChange={setMembers} multiple label="Thành viên" placeholder="Tìm theo tên, email…" />
          </Field>
          <Field label="Chính sách xem lịch sử cho thành viên mới" htmlFor="ng-history">
            <Select id="ng-history" value={kind === "public_channel" ? "full" : history} disabled={kind === "public_channel"} onChange={(e) => setHistory(e.target.value as "since_join" | "full")}>
              <option value="since_join">Từ khi tham gia (mặc định)</option>
              <option value="full">Toàn bộ lịch sử</option>
            </Select>
            <HistoryPolicyHelp value={kind === "public_channel" ? "full" : history} />
          </Field>
          {kind !== "public_channel" ? <Checkbox label="Cho phép khách ngoài doanh nghiệp" description="Khách có nhãn Khách, ngày hết hạn và chỉ thấy nhóm được chỉ định." checked={guests} onChange={setGuests} /> : null}
          <div className="flex justify-end gap-2 pt-2">
            <Link href="/chat"><Button>Huỷ</Button></Link>
            <Button variant="primary" icon={<Users className="h-4 w-4" />} loading={create.pending} disabledReason={reason} onClick={async () => { const r = await create.run(); if (r) { toast.push({ tone: "success", title: `Đã tạo ${kind === "group" ? "nhóm" : "kênh"} ${name.trim()}` }); router.push(`/chat/${r.id}`); } }}>Tạo nhóm</Button>
          </div>
        </div>
      </Card>
    </div>
  );
}
