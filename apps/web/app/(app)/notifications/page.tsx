"use client";
/** Thông báo của nhân viên đang đăng nhập (chỉ tiêu đề ngắn; mở đối tượng sẽ kiểm tra quyền lại). */
import Link from "next/link";
import { Button, Card, EmptyState } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { TimeText } from "@/components/common";
import { api, useAction, useApi } from "@/lib/api";

interface Ntf { id: string; title: string; body: string | null; link: string | null; read_at: string | null; created_at: string }

export default function NotificationsPage() {
  const state = useApi<Ntf[]>("/notifications");
  const readAll = useAction(async (key: string) => { await api.post("/notifications/read", { all: true }, key); state.reload(); });
  return (
    <div>
      <PageHeader title="Thông báo" subtitle="Theo phạm vi được cấp" actions={<Button onClick={() => readAll.run()} loading={readAll.pending}>Đánh dấu đã đọc</Button>} />
      <ApiState state={state}>
        {(rows) => rows.length ? (
          <Card>
            <ul className="divide-y divide-border">
              {rows.map((n) => (
                <li key={n.id} className="py-3">
                  {n.link ? <Link href={n.link} className="font-semibold text-navy hover:text-primary">{n.title}</Link> : <span className="font-semibold text-navy">{n.title}</span>}
                  {n.body ? <p className="text-sm text-muted">{n.body}</p> : null}
                  <p className="text-xs text-muted"><TimeText iso={n.created_at} />{n.read_at ? "" : " · chưa đọc"}</p>
                </li>
              ))}
            </ul>
          </Card>
        ) : <EmptyState title="Chưa có thông báo" />}
      </ApiState>
    </div>
  );
}
