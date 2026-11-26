"use client";
/** G1 Chat: /chat/new chọn người để mở tin nhắn riêng (lấy hoặc tạo DM). Khách chỉ thấy người cùng hội thoại. */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { MessageSquare, UsersRound } from "lucide-react";
import { Button, Card, EmptyState, LoadingBlock, cn } from "@taki/design-system";
import { api, useAction, useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { PageHeader } from "./page";
import { PersonLabel, SearchBox, type MemberLite } from "./common";

export function NewChat() {
  const router = useRouter();
  const { can } = useSession();
  const [q, setQ] = React.useState("");
  const [dq, setDq] = React.useState("");
  React.useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const st = useApi<MemberLite[]>(`/members/picker?q=${encodeURIComponent(dq)}`);
  const [busy, setBusy] = React.useState<string | null>(null);
  const open = useAction(async (key: string, memberId: string) => (await api.post<{ id: string }>("/conversations/dm", { member_id: memberId }, key)).data);
  const { me } = useSession();
  const list = (st.data ?? []).filter((m) => m.id !== me?.id);
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Tin nhắn mới" breadcrumb={[{ href: "/chat", label: "Chat" }, { href: "/chat/new", label: "Tin nhắn mới" }]} actions={can("chat.create_group") || can("chat.create_channel") ? <Link href="/chat/new-group"><Button icon={<UsersRound className="h-4 w-4" />}>Tạo nhóm hoặc kênh</Button></Link> : null} />
      <Card>
        <SearchBox value={q} onChange={setQ} placeholder="Tìm người theo tên, email (có dấu hoặc không dấu)…" label="Tìm người để nhắn tin" />
        <div className="mt-3">
          {st.loading && !st.data ? <LoadingBlock rows={5} /> : list.length ? (
            <ul className="divide-y divide-border">
              {list.map((m) => (
                <li key={m.id}>
                  <button type="button" disabled={Boolean(busy)} onClick={async () => { setBusy(m.id); const r = await open.run(m.id); setBusy(null); if (r) router.push(`/chat/${r.id}`); }} className={cn("flex min-h-14 w-full items-center gap-3 px-2 py-2 text-left hover:bg-subtle", busy === m.id && "opacity-60")}>
                    <span className="min-w-0 flex-1"><PersonLabel member={m} sub={[m.title, m.department_name].filter(Boolean).join(" · ")} size={40} /></span>
                    <MessageSquare className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                    <span className="sr-only">Nhắn tin cho {m.display_name}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : <EmptyState title="Không tìm thấy người phù hợp" description="Chỉ hiển thị người bạn được phép nhắn tin." />}
        </div>
      </Card>
    </div>
  );
}
