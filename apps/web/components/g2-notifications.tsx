"use client";
/**
 * M10 Thông báo (máy tính) và M38 Thông báo và duyệt trên điện thoại (G2).
 * - Nhóm theo loại có số chưa đọc, đánh dấu tất cả đã đọc, tạm hoãn, đánh dấu chưa đọc, hành động chính theo loại.
 * - Mục về đối tượng đã mất quyền: tiêu đề chung, ẩn nội dung, không có nút (máy chủ quyết định).
 * - Phê duyệt: chỉ bấm Duyệt/Từ chối/Yêu cầu sửa SAU khi mở chi tiết (GET /api/v1/approvals/:id của G3), gửi kèm expected_version.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AtSign, Bell, BellOff, CalendarDays, CheckCheck, CheckSquare, ClipboardCheck, Clock, FileText, Megaphone, MoreHorizontal, Settings, ShieldAlert, X } from "lucide-react";
import { Button, EmptyState, ErrorState, Field, LoadingBlock, Modal, Notice, SegmentedControl, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { Avatar, FileChip, useFiles, type FileViewDto, type MemberLite } from "@/components/common";
import { useBadges } from "@/components/shell";
import { api, qs, useAction, useApi, type ApiError } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { chatTime } from "@/lib/format";
import { longDateTime, MenuButton, shortDateTime, useIsMobile } from "./g2-shared";

type Cat = "mention" | "task" | "approval" | "calendar" | "system" | "announcement";
type State = "all" | "unread" | "actionable" | "read" | "snoozed";
interface NAction { key: string; label: string; kind: "link" | "approval"; tone: "primary" | "secondary" | "danger"; href?: string | null; approval_id?: string; decision?: "approved" | "rejected" | "changes_requested"; requires_reason?: boolean }
interface NItem {
  id: string; category: Cat; category_label: string; kind: string; priority: string; title: string; body: string | null; link: string | null; restricted: boolean; actor: MemberLite | null;
  object: { type: string; id: string } | null; created_at: string; read: boolean; read_at: string | null; acted_at: string | null; snoozed_until: string | null; actionable: boolean; actions: NAction[];
  approval: { id: string; code: string; state: string; state_label: string; version: number; version_no: number } | null;
}
interface NData { items: NItem[]; categories: Record<Cat, { label: string; unread: number; total: number }>; totals: { all: number; unread: number; read: number; actionable: number; snoozed: number }; filter: { category: Cat | null; state: State } }

const CAT_ICON: Record<Cat, React.ComponentType<{ className?: string }>> = { mention: AtSign, task: CheckSquare, approval: ClipboardCheck, calendar: CalendarDays, system: Bell, announcement: Megaphone };
const CAT_ORDER: Cat[] = ["mention", "task", "approval", "calendar", "system", "announcement"];
const CAT_SHORT: Record<Cat, string> = { mention: "Nhắc đến tôi", task: "Công việc", approval: "Phê duyệt", calendar: "Lịch", system: "Hệ thống", announcement: "Bắt buộc" };

function useNotificationActions(reload: () => void) {
  const toast = useToast();
  const { refresh } = useBadges();
  const after = () => { reload(); refresh(); };
  const mark = useAction(async (key: string, id: string, what: "read" | "unread" | "act" | "unsnooze", action?: string) => api.post(`/notifications/${id}/${what}`, what === "act" ? { action } : {}, key), { silent: true });
  const snooze = useAction(async (key: string, id: string, preset: "1h" | "tomorrow") => api.post<{ snoozed_until: string }>(`/notifications/${id}/snooze`, { preset }, key));
  const readAll = useAction(async (key: string, category: Cat | null) => api.post<{ updated: number }>("/notifications/read-all", { category }, key));
  return {
    markRead: async (id: string) => { await mark.run(id, "read"); after(); },
    markUnread: async (id: string) => { await mark.run(id, "unread"); after(); },
    unsnooze: async (id: string) => { await mark.run(id, "unsnooze"); after(); },
    act: async (id: string, action?: string) => { await mark.run(id, "act", action); after(); },
    snooze: async (id: string, preset: "1h" | "tomorrow") => {
      const r = await snooze.run(id, preset);
      if (r) { toast.push({ tone: "success", title: preset === "1h" ? "Đã tạm hoãn 1 giờ" : `Đã tạm hoãn đến ${shortDateTime(r.data.snoozed_until)}` }); after(); }
    },
    readAll: async (category: Cat | null) => {
      const r = await readAll.run(category);
      if (r) { toast.push({ tone: "success", title: `Đã đánh dấu ${r.data.updated} thông báo là đã đọc` }); after(); }
    },
    readAllPending: readAll.pending
  };
}

export function NotificationsScreen() {
  const mobile = useIsMobile();
  return mobile ? <MobileNotifications /> : <DesktopNotifications />;
}

// ---------------------------------------------------------------- Máy tính (M10)

function DesktopNotifications() {
  const router = useRouter();
  const [cat, setCat] = React.useState<Cat | "all">("all");
  const [st, setSt] = React.useState<State>("all");
  const [approval, setApproval] = React.useState<{ n: NItem; decision: NAction["decision"] | null } | null>(null);
  const [limit, setLimit] = React.useState(30);
  const path = `/notifications${qs({ category: cat === "all" ? null : cat, state: st, limit })}`;
  const state = useApi<NData>(path);
  useRealtime(["notification.created", "notification.updated", "approval.updated", "resync"], () => state.reload());
  const ops = useNotificationActions(state.reload);
  const totalUnread = state.data?.totals.unread ?? 0;
  const catUnread = cat === "all" ? totalUnread : state.data?.categories[cat]?.unread ?? 0;
  const open = async (n: NItem, a?: NAction) => {
    if (a?.kind === "approval") { setApproval({ n, decision: a.decision ?? null }); return; }
    const href = a?.href ?? n.link;
    if (!href) { if (!n.read) await ops.markRead(n.id); return; }
    if (a) await ops.act(n.id, a.key); else if (!n.read) await ops.markRead(n.id);
    router.push(href);
  };
  return (
    <div>
      <PageHeader
        title="Thông báo"
        actions={
          <>
            <Button variant="ghost" icon={<CheckCheck className="h-4 w-4" />} loading={ops.readAllPending} disabledReason={catUnread ? null : "Không có thông báo chưa đọc"} onClick={() => ops.readAll(cat === "all" ? null : cat)}>Đánh dấu tất cả đã đọc</Button>
            <Link href="/me#thong-bao" className="inline-flex h-10 items-center gap-2 rounded-md px-3 text-sm font-semibold text-navy hover:bg-subtle"><Settings className="h-4 w-4" aria-hidden />Cài đặt</Link>
          </>
        }
      />
      <div role="tablist" aria-label="Loại thông báo" className="mb-3 flex flex-wrap gap-2">
        {(["all", ...CAT_ORDER] as (Cat | "all")[]).filter((c) => c !== "announcement" || (state.data?.categories.announcement.total ?? 0) > 0).map((c) => {
          const Icon = c === "all" ? Bell : CAT_ICON[c];
          const n = c === "all" ? totalUnread : state.data?.categories[c]?.unread ?? 0;
          const active = cat === c;
          return (
            <button key={c} role="tab" aria-selected={active} type="button" onClick={() => { setCat(c); setLimit(30); }} className={cn("inline-flex h-10 items-center gap-2 rounded-lg border px-3.5 text-sm font-semibold transition-colors", active ? "border-primary bg-primary text-white" : "border-border bg-surface text-navy hover:bg-subtle")}>
              <Icon className="h-4 w-4" aria-hidden />{c === "all" ? "Tất cả" : CAT_SHORT[c]}{n ? ` (${n})` : ""}
            </button>
          );
        })}
      </div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted" aria-live="polite">{catUnread} thông báo chưa đọc{state.data?.totals.snoozed ? ` · ${state.data.totals.snoozed} đang tạm hoãn` : ""}</p>
        <SegmentedControl label="Trạng thái" value={st} onChange={(v) => { setSt(v); setLimit(30); }} options={[{ key: "all", label: "Tất cả" }, { key: "unread", label: "Chưa đọc" }, { key: "actionable", label: "Cần xử lý" }, { key: "read", label: "Đã đọc" }, { key: "snoozed", label: "Tạm hoãn" }]} />
      </div>
      <ApiState state={state}>
        {(d) => d.items.length ? (
          <>
            <ul className="space-y-2.5">{d.items.map((n) => <DesktopRow key={n.id} n={n} ops={ops} onOpen={open} snoozedView={st === "snoozed"} />)}</ul>
            {state.page?.next_cursor ? <div className="mt-4 flex justify-center"><Button disabledReason={limit >= 100 ? "Hiển thị tối đa 100 mục; lọc theo loại để xem thêm" : null} onClick={() => setLimit((l) => Math.min(100, l + 30))}>Xem thêm</Button></div> : null}
          </>
        ) : <EmptyState title={st === "unread" ? "Không còn thông báo chưa đọc" : st === "actionable" ? "Không có việc cần xử lý" : "Chưa có thông báo"} description="Thông báo mới xuất hiện tại đây theo thời gian thực." icon={<BellOff className="h-6 w-6" />} />}
      </ApiState>
      {approval ? <ApprovalSheet n={approval.n} initialDecision={approval.decision} onClose={() => setApproval(null)} onDone={async () => { await ops.act(approval.n.id, "decided"); setApproval(null); }} /> : null}
    </div>
  );
}

function rowMenu(n: NItem, ops: ReturnType<typeof useNotificationActions>, snoozedView: boolean) {
  return [
    n.read ? { key: "unread", label: "Đánh dấu chưa đọc", onSelect: () => ops.markUnread(n.id) } : { key: "read", label: "Đánh dấu đã đọc", onSelect: () => ops.markRead(n.id) },
    snoozedView
      ? { key: "unsnooze", label: "Bỏ tạm hoãn", onSelect: () => ops.unsnooze(n.id) }
      : { key: "snooze1", label: "Tạm hoãn 1 giờ", icon: <Clock className="h-4 w-4" />, onSelect: () => ops.snooze(n.id, "1h") },
    ...(snoozedView ? [] : [{ key: "snoozeT", label: "Tạm hoãn đến 08:00 ngày mai", icon: <Clock className="h-4 w-4" />, onSelect: () => ops.snooze(n.id, "tomorrow") }])
  ];
}

function NIcon({ n, size = 40 }: { n: NItem; size?: number }) {
  if (n.restricted) return <span className="grid shrink-0 place-items-center rounded-lg bg-subtle text-muted" style={{ width: size, height: size }}><ShieldAlert className="h-5 w-5" aria-hidden /></span>;
  if (n.actor && (n.category === "mention" || n.category === "approval")) return <Avatar member={n.actor} size={size} />;
  const Icon = n.object?.type === "document" ? FileText : CAT_ICON[n.category] ?? Bell;
  return <span className="grid shrink-0 place-items-center rounded-lg bg-primary-soft text-primary" style={{ width: size, height: size }}><Icon className="h-5 w-5" aria-hidden /></span>;
}

function DesktopRow({ n, ops, onOpen, snoozedView }: { n: NItem; ops: ReturnType<typeof useNotificationActions>; onOpen: (n: NItem, a?: NAction) => void; snoozedView: boolean }) {
  return (
    <li className={cn("flex gap-3 rounded-lg border bg-surface p-4 shadow-card", n.read ? "border-border" : "border-primary/30")}>
      <span className="mt-4 w-2.5 shrink-0" aria-hidden={n.read}>{!n.read ? <span className="block h-2.5 w-2.5 rounded-full bg-primary" role="img" aria-label="Chưa đọc" /> : null}</span>
      <NIcon n={n} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
          {n.restricted || !n.link ? (
            <p className={cn("min-w-0 text-[15px] text-navy", n.read ? "font-medium" : "font-bold")}>{n.title}</p>
          ) : (
            <button type="button" onClick={() => onOpen(n)} className={cn("min-w-0 text-left text-[15px] text-navy hover:underline", n.read ? "font-medium" : "font-bold")}>{n.title}</button>
          )}
          <time dateTime={n.created_at} className="shrink-0 text-xs text-muted">{longDateTime(n.created_at)}</time>
        </div>
        {n.body ? <p className={cn("mt-0.5 line-clamp-2 text-sm", n.restricted ? "italic text-muted" : "text-text")}>{n.body}</p> : null}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted">{n.category_label}</span>
          {n.priority !== "normal" && !n.restricted ? <StatusBadge tone={n.priority === "urgent" ? "danger" : "warning"}>{n.priority === "urgent" ? "Khẩn" : "Quan trọng"}</StatusBadge> : null}
          {n.approval && n.approval.state !== "pending" ? <StatusBadge tone={n.approval.state === "approved" ? "success" : n.approval.state === "rejected" ? "danger" : "warning"}>{n.approval.state_label}</StatusBadge> : null}
          {n.acted_at ? <StatusBadge tone="success">Đã xử lý</StatusBadge> : null}
          {n.snoozed_until && snoozedView ? <span className="text-xs text-muted">Hiện lại lúc {shortDateTime(n.snoozed_until)}</span> : null}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {n.actions.filter((a) => a.key !== "changes").map((a) => (
              <Button key={a.key} size="sm" variant={a.tone === "primary" ? "primary" : "secondary"} icon={a.key === "approve" ? <CheckCheck className="h-4 w-4" /> : a.key === "reject" ? <X className="h-4 w-4" /> : undefined} onClick={() => onOpen(n, a)}>{a.label}</Button>
            ))}
            <MenuButton label={`Tuỳ chọn thông báo: ${n.title}`} icon={<MoreHorizontal className="h-5 w-5" />} items={rowMenu(n, ops, snoozedView)} />
          </div>
        </div>
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- Điện thoại (M38)

function MobileNotifications() {
  const router = useRouter();
  const [st, setSt] = React.useState<"all" | "actionable" | "read">("all");
  const [sheet, setSheet] = React.useState<NItem | null>(null);
  const state = useApi<NData>(`/notifications${qs({ state: st, limit: 50 })}`);
  useRealtime(["notification.created", "notification.updated", "approval.updated", "resync"], () => state.reload());
  const ops = useNotificationActions(state.reload);
  const now = state.meta?.as_of ?? new Date().toISOString();
  const tap = async (n: NItem) => {
    if (n.restricted) return;
    if (n.actions.some((a) => a.kind === "approval")) { setSheet(n); return; }
    if (!n.read) await ops.markRead(n.id);
    if (n.link) router.push(n.link);
  };
  const totals = state.data?.totals;
  return (
    <div className="-mx-1">
      <div className="mb-3 flex items-center justify-between">
        <h1 className="text-2xl font-extrabold text-navy">Thông báo</h1>
        <div className="flex items-center">
          <button type="button" onClick={() => ops.readAll(null)} disabled={!totals?.unread} className="grid h-11 w-11 place-items-center rounded-lg text-navy disabled:opacity-40" aria-label="Đánh dấu tất cả đã đọc"><CheckCheck className="h-5 w-5" /></button>
          <Link href="/me#thong-bao" className="grid h-11 w-11 place-items-center rounded-lg text-navy" aria-label="Cài đặt thông báo"><Settings className="h-5 w-5" /></Link>
        </div>
      </div>
      <div role="tablist" aria-label="Lọc thông báo" className="mb-3 flex gap-2 overflow-x-auto">
        {([["all", `Tất cả${totals ? ` (${totals.all})` : ""}`], ["actionable", `Cần xử lý${totals ? ` (${totals.actionable})` : ""}`], ["read", "Đã đọc"]] as const).map(([k, label]) => (
          <button key={k} role="tab" aria-selected={st === k} type="button" onClick={() => setSt(k)} className={cn("h-11 shrink-0 rounded-full border px-4 text-sm font-semibold", st === k ? "border-primary bg-primary text-white" : "border-border bg-surface text-navy")}>{label}</button>
        ))}
      </div>
      <ApiState state={state}>
        {(d) => d.items.length ? (
          <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
            {d.items.map((n) => (
              <li key={n.id} className={cn("flex items-start gap-3 px-3 py-3", !n.read && "bg-primary-soft/50")}>
                <NIcon n={n} size={40} />
                <button type="button" onClick={() => tap(n)} className="min-h-[44px] min-w-0 flex-1 text-left" aria-label={`${n.title}${n.read ? "" : ", chưa đọc"}`}>
                  <span className="flex items-start justify-between gap-2">
                    <span className={cn("min-w-0 text-[15px] text-navy", n.read ? "font-medium" : "font-bold")}>{n.title}</span>
                    <time dateTime={n.created_at} className="shrink-0 text-xs text-muted">{chatTime(n.created_at, now)}</time>
                  </span>
                  {n.body ? <span className={cn("mt-0.5 line-clamp-2 block text-sm", n.restricted ? "italic text-muted" : "text-text")}>{n.body}</span> : null}
                  {n.approval ? <span className="mt-1 block text-xs text-muted">{n.approval.code} · {n.approval.state_label}</span> : null}
                </button>
                <div className="flex shrink-0 flex-col items-center">
                  {!n.read ? <span className="mt-1 block h-2.5 w-2.5 rounded-full bg-danger" role="img" aria-label="Chưa đọc" /> : null}
                  <MenuButton label={`Tuỳ chọn: ${n.title}`} icon={<MoreHorizontal className="h-5 w-5" />} items={rowMenu(n, ops, false)} />
                </div>
              </li>
            ))}
          </ul>
        ) : <EmptyState title={st === "actionable" ? "Không có việc cần xử lý" : "Chưa có thông báo"} icon={<BellOff className="h-6 w-6" />} />}
      </ApiState>
      {sheet ? <ApprovalSheet n={sheet} initialDecision={null} onClose={() => setSheet(null)} onDone={async () => { await ops.act(sheet.id, "decided"); setSheet(null); }} /> : null}
    </div>
  );
}

// ---------------------------------------------------------------- Chi tiết phê duyệt (bottom sheet trên điện thoại)

const STATE_LABEL: Record<string, string> = { pending: "Chờ duyệt", changes_requested: "Yêu cầu sửa", approved: "Đã duyệt", rejected: "Từ chối", withdrawn: "Đã rút", superseded: "Đã thay thế" };

function ApprovalSheet({ n, initialDecision, onClose, onDone }: { n: NItem; initialDecision: NAction["decision"] | null; onClose: () => void; onDone: () => Promise<void> }) {
  const approvalId = n.approval?.id ?? n.actions.find((a) => a.approval_id)?.approval_id ?? n.object?.id ?? "";
  const state = useApi<any>(`/approvals/${approvalId}`);
  const toast = useToast();
  const [decision, setDecision] = React.useState<NAction["decision"] | null>(initialDecision && initialDecision !== "approved" ? initialDecision : null);
  const [reason, setReason] = React.useState("");
  const a = state.data;
  const cur = a?.current_version ?? a?.versions?.find?.((v: any) => v.version_no === a?.current_version_no) ?? null;
  const fileIds: string[] = (cur?.file_ids ?? a?.file_ids ?? []) as string[];
  const embedded: FileViewDto[] | null = Array.isArray(cur?.files) ? cur.files : Array.isArray(a?.files) ? a.files : null;
  const { files } = useFiles(embedded ? [] : fileIds);
  const viewed = Boolean(a) && !state.loading;
  const pending = a?.state === "pending";
  const decide = useAction(async (key: string, d: NonNullable<NAction["decision"]>) => api.post(`/approvals/${approvalId}/decide`, { decision: d, ...(d !== "approved" ? { reason: reason.trim() } : {}), expected_version: a.version ?? a.current_version_no }, key));
  const submit = async (d: NonNullable<NAction["decision"]>) => {
    const r = await decide.run(d);
    if (r) { toast.push({ tone: "success", title: d === "approved" ? "Đã duyệt" : d === "rejected" ? "Đã từ chối" : "Đã yêu cầu sửa" }); await onDone(); }
    else state.reload();
  };
  const requester: MemberLite | null = a?.requester ?? a?.requester_member ?? null;
  const versionLabel = cur?.label ?? a?.version_label ?? (a?.current_version_no ? `v${a.current_version_no}` : n.approval ? `v${n.approval.version_no}` : null);
  const content = cur?.change_note ?? a?.change_note ?? cur?.description ?? a?.description ?? null;
  const blockReason = !viewed ? "Mở chi tiết trước khi quyết định" : !pending ? `Yêu cầu đã ở trạng thái: ${a?.state_label ?? STATE_LABEL[a?.state] ?? a?.state}` : null;
  return (
    <Modal open onClose={onClose} title="Chi tiết phê duyệt" size="md" footer={
      decision ? (
        <>
          <Button onClick={() => setDecision(null)}>Quay lại</Button>
          <Button variant={decision === "rejected" ? "danger" : "warning"} loading={decide.pending} disabledReason={blockReason ?? (reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : null)} onClick={() => submit(decision)}>{decision === "rejected" ? "Xác nhận từ chối" : "Gửi yêu cầu sửa"}</Button>
        </>
      ) : (
        <>
          <Button className="flex-1 sm:flex-none" disabledReason={blockReason} onClick={() => setDecision("changes_requested")}>Yêu cầu sửa</Button>
          <Button className="flex-1 sm:flex-none" variant="secondary" disabledReason={blockReason} onClick={() => setDecision("rejected")}>Từ chối</Button>
          <Button className="flex-1 sm:flex-none" variant="primary" icon={<CheckCheck className="h-4 w-4" />} loading={decide.pending} disabledReason={blockReason} onClick={() => submit("approved")}>Duyệt</Button>
        </>
      )
    }>
      {state.error ? (
        state.error.status === 404 ? <Notice tone="warning" title="Không mở được yêu cầu">Bạn không còn quyền xem yêu cầu này hoặc yêu cầu không tồn tại.</Notice> : <ErrorState message={(state.error as ApiError).message} code={state.error.code} requestId={state.error.requestId} onRetry={state.reload} />
      ) : !a ? <LoadingBlock rows={5} /> : (
        <div className="space-y-4">
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary"><ClipboardCheck className="h-5 w-5" aria-hidden /></span>
            <div className="min-w-0 flex-1">
              <p className="font-bold text-navy">{a.title ?? n.title}</p>
              <p className="text-xs text-muted">{a.code ?? n.approval?.code ?? ""}</p>
            </div>
            {versionLabel ? <span className="shrink-0 rounded-full bg-primary-soft px-2 py-0.5 text-xs font-semibold text-primary">Phiên bản: {versionLabel}</span> : null}
          </div>
          <dl className="divide-y divide-border rounded-lg border border-border text-sm">
            <div className="flex items-center justify-between gap-3 px-3 py-2"><dt className="text-muted">Người đề xuất</dt><dd className="flex items-center gap-2 font-semibold text-navy">{requester ? <><Avatar member={requester} size={22} />{requester.display_name}</> : "N/A"}</dd></div>
            <div className="flex items-center justify-between gap-3 px-3 py-2"><dt className="text-muted">Thời gian đề xuất</dt><dd className="font-semibold text-navy">{shortDateTime(a.submitted_at ?? cur?.created_at ?? a.created_at)}</dd></div>
            <div className="flex items-center justify-between gap-3 px-3 py-2"><dt className="text-muted">Trạng thái</dt><dd><StatusBadge tone={a.state === "pending" ? "pending" : a.state === "approved" ? "success" : a.state === "rejected" ? "danger" : "warning"}>{a.state_label ?? STATE_LABEL[a.state] ?? a.state}</StatusBadge></dd></div>
          </dl>
          {content ? (
            <div>
              <p className="mb-1 text-sm font-semibold text-navy">Nội dung thay đổi</p>
              <p className="whitespace-pre-wrap rounded-lg bg-subtle px-3 py-2 text-sm text-text">{content}</p>
            </div>
          ) : null}
          {(embedded ?? files).length ? (
            <div className="space-y-2">
              <p className="text-sm font-semibold text-navy">Tệp đính kèm</p>
              {(embedded ?? files).map((f) => <FileChip key={f.id} file={f} compact />)}
            </div>
          ) : null}
          {decision ? (
            <Field label={decision === "rejected" ? "Lý do từ chối" : "Nội dung cần sửa"} htmlFor="apr-reason" required>
              <Textarea id="apr-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
            </Field>
          ) : null}
          {!pending ? <Notice tone="info">Yêu cầu đã được xử lý. Chỉ quyết định hợp lệ đầu tiên được ghi nhận.</Notice> : <p className="text-xs text-muted">Quyết định gửi kèm phiên bản đang xem; nếu hồ sơ vừa đổi phiên bản, hệ thống yêu cầu tải lại.</p>}
        </div>
      )}
    </Modal>
  );
}
