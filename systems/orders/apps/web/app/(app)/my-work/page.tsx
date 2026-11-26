"use client";
/**
 * M02 Bàn làm việc của tôi (máy tính) + M33 Bàn làm việc (điện thoại, cùng route ở bề ngang < 768px).
 * Việc theo vai trò: phê duyệt chờ tôi, ngoại lệ giao cho tôi, khoản thu chờ kiểm tra, bằng chứng ký, hoàn chờ thực hiện,
 * trạng thái bên ngoài chưa rõ, việc mở. Không lộ yêu cầu ngoài quyền. Đóng việc KHÔNG tự xác nhận ký hay ghi nhận tiền.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, ListChecks } from "lucide-react";
import { Button, Card, ConfirmDialog, Tabs, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, NoteBox, StatTile } from "@/components/common";
import { WorkRow, type WorkItem } from "@/components/g6-ui";
import { api, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dmy, timeOf } from "@/lib/format";

interface MyWork {
  member: { display_name: string } | null;
  today: string;
  tenant: string;
  scope_label: string;
  roles: { key: string; label: string }[];
  counts: { approvals: number; to_verify: number; handoff_ready: number; overdue: number; total: number };
  items: WorkItem[];
  alerts: { key: string; code: string; detail: string; tone: string; link: string }[];
  watch: { id: string; title: string; assignee: string; due_at: string | null; status_label: string | null; link: string | null }[];
  coordinate: string[];
  priority_item: WorkItem | null;
}

const KIND_TABS = [
  { key: "all", label: "Tất cả" },
  { key: "approval", label: "Phê duyệt" },
  { key: "money", label: "Tiền" },
  { key: "contract", label: "Hợp đồng" },
  { key: "task", label: "Việc khác" }
] as const;
type KindTab = (typeof KIND_TABS)[number]["key"];

function inTab(i: WorkItem, tab: KindTab) {
  if (tab === "all") return true;
  if (tab === "approval") return i.kind === "approval";
  if (tab === "money") return ["exception", "receipt_verify", "refund_execute"].includes(i.kind) || (i.kind === "external_unknown" && /hoàn|hoá đơn/i.test(i.title));
  if (tab === "contract") return i.kind === "signature_evidence" || (i.kind === "external_unknown" && /ký/i.test(i.title)) || (i.kind === "task" && /ký|hợp đồng/i.test(i.title));
  return i.kind === "task" || (i.kind === "external_unknown" && /bàn giao/i.test(i.title));
}

export default function MyWorkPage() {
  const router = useRouter();
  const toast = useToast();
  const state = useApi<MyWork>("/my-work", { pollMs: 60000 });
  const [tab, setTab] = React.useState<KindTab>("all");
  const [done, setDone] = React.useState<WorkItem | null>(null);
  useRealtime(["approval.updated", "receipt.updated", "exception.updated", "refund.updated", "signature.updated", "badge.changed", "resync"], () => state.reload());
  const close = useAction(async (key: string, item: WorkItem, note: string) => api.post(`/work-items/${item.id.replace(/^task:/, "")}/done`, { note: note || undefined }, key));
  const openQueue = (d: MyWork) => {
    if (d.counts.approvals) router.push("/approvals?box=to_me");
    else if (d.priority_item) router.push(d.priority_item.link);
  };
  return (
    <>
      <PageHeader
        code="M33"
        title="Bàn làm việc của tôi"
        subtitle={<><span className="md:hidden">{state.data ? `Ngày ${dmy(state.data.today)} · ` : ""}Theo quyền được cấp</span><span className="hidden md:inline">Việc theo vai trò · Phạm vi được cấp quyền</span></>}
        actions={state.data ? <Button variant="primary" size="lg" className="hidden md:inline-flex md:min-w-[260px]" icon={<ListChecks className="h-4 w-4" />} disabledReason={!state.data.counts.total ? "Không có việc trong hàng chờ" : null} onClick={() => openQueue(state.data!)}>Mở hàng chờ</Button> : null}
      />
      <ApiState state={state} skeletonRows={8}>
        {(d) => {
          const items = d.items.filter((i) => inTab(i, tab));
          return (
            <>
              {/* Điện thoại (M33) */}
              <div className="space-y-5 md:hidden">
                <div className="grid grid-cols-2 gap-3">
                  <StatTile label="Yêu cầu cần duyệt" value={d.counts.approvals} href="/approvals?box=to_me" />
                  <StatTile label="Giao dịch cần xác minh" value={d.counts.to_verify} href="/payments?status=pending_verification" />
                </div>
                <Card title="Cần xử lý hôm nay">
                  {d.alerts.length || d.items.length ? (
                    <ul className="divide-y divide-border">
                      {d.alerts.map((a) => (
                        <li key={a.key}>
                          <Link href={a.link} className="flex min-h-[64px] items-start gap-3 py-3">
                            <span aria-hidden className="mt-2 h-2.5 w-2.5 shrink-0 rounded-full bg-primary" />
                            <span><span className="block text-lg font-bold text-navy">{a.code}</span><span className="block text-base text-muted">{a.detail}</span></span>
                          </Link>
                        </li>
                      ))}
                      {d.items.slice(0, 5).map((i) => (
                        <li key={i.id}>
                          <Link href={i.link} className="flex min-h-[64px] items-start gap-3 py-3">
                            <span aria-hidden className={`mt-2 h-2.5 w-2.5 shrink-0 rounded-full ${i.overdue ? "bg-danger" : "bg-primary"}`} />
                            <span><span className="block text-base font-bold text-navy">{i.title}</span><span className="block text-base text-muted">{i.status_label} · {i.subtitle}</span></span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <EmptyHint title="Không có việc cần xử lý hôm nay" description="Mọi việc trong quyền của bạn đã xong." />
                  )}
                </Card>
                <NoteBox>Ưu tiên việc đến hạn. Mở yêu cầu để xem hồ sơ và quyền quyết định.</NoteBox>
                <Button variant="primary" size="lg" className="h-14 w-full text-base" icon={<ArrowRight className="h-5 w-5" />} disabledReason={d.priority_item ? null : "Không có việc ưu tiên"} onClick={() => d.priority_item && router.push(d.priority_item.link)}>
                  Mở việc ưu tiên
                </Button>
              </div>

              {/* Máy tính (M02) */}
              <div className="hidden space-y-6 md:block">
                <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
                  <StatTile label="Chờ duyệt" value={d.counts.approvals} hint="Theo vai trò của tôi" href="/approvals?box=to_me" />
                  <StatTile label="Cần xác minh" value={d.counts.to_verify} hint="Khoản thu hoặc bằng chứng" href="/payments?status=pending_verification" />
                  <StatTile label="Bàn giao sẵn sàng" value={d.counts.handoff_ready} hint="Chờ vận hành tiếp nhận" href="/handoff" />
                  <StatTile label="Việc quá hạn" value={d.counts.overdue} hint="Ưu tiên xử lý" tone={d.counts.overdue ? "bad" : "neutral"} />
                </div>
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.7fr_1fr]">
                  <Card title="Hàng chờ công việc" subtitle={`${d.items.length} việc trong quyền của bạn`}>
                    <Tabs tabs={KIND_TABS.map((t) => ({ key: t.key, label: t.label, badge: <span className="text-xs text-muted">{d.items.filter((i) => inTab(i, t.key)).length}</span> }))} value={tab} onChange={setTab} />
                    {items.length ? (
                      <ul className="divide-y divide-border">{items.map((i) => <WorkRow key={i.id} item={i} onDone={setDone} />)}</ul>
                    ) : (
                      <EmptyHint title="Không có việc trong nhóm này" description="Việc mới theo vai trò của bạn sẽ hiện ở đây." />
                    )}
                  </Card>
                  <div className="space-y-5">
                    <Card title="Lịch và trách nhiệm">
                      <dl className="divide-y divide-border text-sm">
                        <div className="grid grid-cols-[130px_1fr] gap-3 py-3"><dt className="text-muted">Người phụ trách</dt><dd className="font-bold text-navy">{d.member?.display_name}</dd></div>
                        <div className="grid grid-cols-[130px_1fr] gap-3 py-3"><dt className="text-muted">Phạm vi</dt><dd className="font-bold text-navy">{d.tenant}<span className="block text-xs font-normal text-muted">{d.scope_label}</span></dd></div>
                        <div className="grid grid-cols-[130px_1fr] gap-3 py-3"><dt className="text-muted">Ngày làm việc</dt><dd className="font-bold text-navy">{dmy(d.today)}</dd></div>
                        <div className="grid grid-cols-[130px_1fr] gap-3 py-3"><dt className="text-muted">Vai trò</dt><dd className="font-bold text-navy">{d.roles.map((r) => r.label).join(", ")}</dd></div>
                        <div className="grid grid-cols-[130px_1fr] gap-3 py-3"><dt className="text-muted">Cần phối hợp</dt><dd className="font-bold text-navy">{d.coordinate.length ? d.coordinate.join(" / ") : "Không có"}</dd></div>
                      </dl>
                      {d.watch.length ? (
                        <ul className="mt-3 space-y-2 text-sm">
                          {d.watch.map((w) => (
                            <li key={w.id} className="rounded-md border border-border px-3 py-2">
                              {w.link ? <Link href={w.link} className="font-semibold text-navy hover:underline">{w.title}</Link> : <span className="font-semibold text-navy">{w.title}</span>}
                              <span className="block text-xs text-muted">{w.assignee}{w.due_at ? ` · hạn ${timeOf(w.due_at)} ${dmy(w.due_at)}` : ""}{w.status_label ? ` · ${w.status_label}` : ""}</span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      <div className="mt-4"><NoteBox>Mở yêu cầu để xem đúng phiên bản và quyền quyết định.</NoteBox></div>
                    </Card>
                    {d.alerts.length ? (
                      <Card title="Cảnh báo trong quyền">
                        <ul className="divide-y divide-border">
                          {d.alerts.map((a) => (
                            <li key={a.key} className="py-2.5"><Link href={a.link} className="font-semibold text-navy hover:underline">{a.code}</Link><span className="block text-sm text-muted">{a.detail}</span></li>
                          ))}
                        </ul>
                      </Card>
                    ) : null}
                  </div>
                </div>
              </div>
              <div className="mt-4"><MetaBar meta={state.meta} onRefresh={state.reload} label="Hàng chờ cập nhật lúc" /></div>
            </>
          );
        }}
      </ApiState>
      <ConfirmDialog
        open={Boolean(done)}
        onClose={() => setDone(null)}
        title="Đánh dấu xong việc"
        confirmLabel="Đóng việc"
        loading={close.pending}
        description={<p>Chỉ đóng việc &quot;{done?.title}&quot; trong hàng chờ. Thao tác này KHÔNG xác nhận chữ ký, KHÔNG ghi nhận tiền và không đổi trạng thái hợp đồng hay khoản thu.</p>}
        onConfirm={async (reason) => {
          if (!done) return;
          const r = await close.run(done, reason);
          if (r) {
            toast.push({ tone: "success", title: "Đã đóng việc", detail: "Trạng thái ký, tiền và đối tượng gốc không thay đổi." });
            setDone(null);
            state.reload();
          }
        }}
      />
    </>
  );
}
