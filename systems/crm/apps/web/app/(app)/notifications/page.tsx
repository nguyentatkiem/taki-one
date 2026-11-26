"use client";
/** Thông báo trong ứng dụng (SLA lead, phê duyệt, bàn giao, AI). Mở thông báo đi tới bản ghi; quyền kiểm tra lại khi mở. */
import Link from "next/link";
import { Bell, CheckCheck } from "lucide-react";
import { Button, Card, cn } from "@taki/design-system";
import { PageHeader, ApiState } from "@/components/page";
import { EmptyHint, TimeText } from "@/components/common";
import { api, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useBadges } from "@/components/shell";

interface Ntf { id: string; kind: string; title: string; body: string | null; link: string | null; priority: string; read_at: string | null; created_at: string }

export default function NotificationsPage() {
  const state = useApi<Ntf[]>("/notifications");
  const { refresh } = useBadges();
  useRealtime(["notification.created"], () => state.reload());
  const readAll = useAction(async (key) => { await api.post("/notifications/read", { all: true }, key); state.reload(); refresh(); });
  const readOne = async (id: string) => { await api.post("/notifications/read", { ids: [id] }).catch(() => undefined); refresh(); };
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Thông báo" subtitle="Việc cần bạn xử lý theo phạm vi được giao" actions={<Button icon={<CheckCheck className="h-4 w-4" />} onClick={() => readAll.run()} loading={readAll.pending}>Đánh dấu đã đọc tất cả</Button>} />
      <ApiState state={state}>
        {(rows) => rows.length ? (
          <Card bodyClassName="p-0">
            <ul className="divide-y divide-border">
              {rows.map((n) => (
                <li key={n.id}>
                  <Link href={n.link ?? "#"} onClick={() => readOne(n.id)} className={cn("flex gap-3 px-4 py-3 hover:bg-subtle", !n.read_at && "bg-primary-soft/40")}>
                    <span className={cn("mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full", n.read_at ? "bg-transparent" : "bg-primary")} aria-label={n.read_at ? "Đã đọc" : "Chưa đọc"} role="img" />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold text-navy">{n.title}</span>
                      {n.body ? <span className="block text-sm text-muted">{n.body}</span> : null}
                      <span className="block text-xs text-muted"><TimeText iso={n.created_at} withDate /></span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        ) : <Card><EmptyHint icon={<Bell className="h-6 w-6" />} title="Chưa có thông báo" description="Thông báo SLA, phê duyệt và bàn giao sẽ hiện ở đây." /></Card>}
      </ApiState>
    </div>
  );
}
