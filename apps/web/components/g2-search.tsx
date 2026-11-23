"use client";
/**
 * M09 Tìm kiếm toàn cục (G2): ô tìm lớn, tab theo loại có số đếm (đã lọc quyền ở máy chủ), sắp xếp, bộ lọc thời gian và hội thoại,
 * kết quả có nguồn, thời gian, đoạn trích tô sáng và nút mở. Từ khoá lưu trên URL (?q=).
 */
import * as React from "react";
import Link from "next/link";
import { CheckSquare, ExternalLink, Eye, FileText, Filter, MessageCircle, Newspaper, Search, User, X } from "lucide-react";
import { Button, EmptyState, Field, Input, Notice, Select, Tabs, cn, useToast } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { Avatar, FileTypeIcon, openFile, type MemberLite } from "@/components/common";
import { api, qs, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { fileSize } from "@/lib/format";
import { Highlighted, longDateTime, useConversationOptions } from "./g2-shared";

type Tab = "all" | "messages" | "files" | "people" | "posts" | "tasks";
interface SearchItem {
  type: "message" | "file" | "document" | "person" | "post" | "task";
  tab: Exclude<Tab, "all">;
  id: string;
  title: string;
  title_highlights: [number, number][];
  snippet: { text: string; highlights: [number, number][] };
  source: { kind: string; id: string | null; label: string } | null;
  actor: MemberLite | null;
  at: string | null;
  link: string | null;
  meta: Record<string, any>;
}
interface SearchResult { q: string; type: Tab; sort: string; counts: Record<Tab, number | null>; unavailable: string[]; items: SearchItem[]; total: number; capped: boolean; took_ms: number }

const TAB_LABEL: Record<Tab, string> = { all: "Tất cả", messages: "Tin nhắn", files: "Tệp", people: "Người", posts: "Bài viết", tasks: "Công việc" };
const TAB_ICON: Record<Tab, React.ComponentType<{ className?: string }>> = { all: Search, messages: MessageCircle, files: FileText, people: User, posts: Newspaper, tasks: CheckSquare };

export function SearchScreen({ externalQ = null }: { externalQ?: string | null }) {
  const { session } = useSession();
  const isGuest = Boolean(session?.current?.is_guest);
  const [u, setU] = useUrlState({ q: "", type: "all", sort: "relevance", from: "", to: "", conversation_id: "" });
  const [input, setInput] = React.useState(u.q);
  const [showFilter, setShowFilter] = React.useState(Boolean(u.from || u.to || u.conversation_id));
  const [extra, setExtra] = React.useState<SearchItem[]>([]);
  const [cursor, setCursor] = React.useState<string | null>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const path = u.q.trim() ? `/search${qs({ q: u.q.trim(), type: u.type, sort: u.sort, from: u.from, to: u.to, conversation_id: u.conversation_id, limit: 20 })}` : null;
  const state = useApi<SearchResult>(path);
  const convs = useConversationOptions(showFilter);
  React.useEffect(() => { setExtra([]); setCursor(null); }, [path]);
  React.useEffect(() => { setCursor(state.page?.next_cursor ?? null); }, [state.page]);
  React.useEffect(() => { if (!u.q) inputRef.current?.focus(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Tìm từ thanh tìm kiếm toàn cục khi đang ở trang này: URL đổi ?q= → cập nhật ô tìm
  React.useEffect(() => {
    if (externalQ !== null && externalQ !== u.q) { setInput(externalQ); setU({ q: externalQ || null }); }
  }, [externalQ]); // eslint-disable-line react-hooks/exhaustive-deps
  const more = useAction(async (_k: string, c: string) => api.get<SearchResult>(`${path}&cursor=${encodeURIComponent(c)}`));
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setU({ q: input.trim() || null });
  };
  const counts = state.data?.counts;
  const tabs = (["all", "messages", "files", "people", "posts", "tasks"] as Tab[])
    .filter((t) => !(state.data?.unavailable ?? (isGuest ? ["people", "posts"] : [])).includes(t))
    .map((t) => {
      const Icon = TAB_ICON[t];
      return { key: t, label: <span className="inline-flex items-center gap-1.5"><Icon className="h-4 w-4" aria-hidden />{TAB_LABEL[t]}{counts && counts[t] !== null ? ` (${counts[t]})` : ""}</span> };
    });
  const activeFilters = [u.from, u.to, u.conversation_id].filter(Boolean).length;
  return (
    <div>
      <PageHeader title="Tìm kiếm toàn cục" subtitle={isGuest ? "Tài khoản khách chỉ tìm trong hội thoại, công việc và tệp được chia sẻ cho bạn" : "Tìm tin nhắn, tệp, người, bài viết, công việc trong phạm vi quyền của bạn"} />
      <form role="search" onSubmit={submit} className="mb-4 flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" aria-hidden />
          <label htmlFor="g2-search-input" className="sr-only">Từ khoá tìm kiếm</label>
          <input ref={inputRef} id="g2-search-input" value={input} onChange={(e) => setInput(e.target.value)} placeholder="Nhập từ khoá, có dấu hoặc không dấu (ví dụ: de cuong abs)" className="h-12 w-full rounded-lg border border-border-strong bg-surface pl-12 pr-12 text-base text-navy outline-none focus:border-primary" />
          {input ? <button type="button" onClick={() => { setInput(""); setU({ q: null }); inputRef.current?.focus(); }} className="absolute right-2 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-md text-muted hover:bg-subtle" aria-label="Xoá từ khoá"><X className="h-5 w-5" /></button> : null}
        </div>
        <Button type="submit" variant="primary" size="lg" disabledReason={!input.trim() ? "Nhập từ khoá để tìm" : null}>Tìm kiếm</Button>
      </form>
      <div className="rounded-lg border border-border bg-surface shadow-card">
        <Tabs className="px-3" tabs={tabs} value={u.type as Tab} onChange={(v) => setU({ type: v === "all" ? null : v })} />
        <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
          <p className="min-w-0 flex-1 text-sm text-navy" aria-live="polite">
            {!u.q ? "Nhập từ khoá để bắt đầu tìm." : state.data ? <>Tìm thấy <strong>{state.data.total}</strong> kết quả trong {TAB_LABEL[u.type as Tab] === "Tất cả" ? "tất cả mục" : TAB_LABEL[u.type as Tab]}{state.data.capped ? " (đã giới hạn, hãy thêm từ khoá hoặc bộ lọc)" : ""}</> : state.loading ? "Đang tìm…" : null}
          </p>
          <label className="flex items-center gap-2 text-sm text-muted" htmlFor="search-sort">Sắp xếp:
            <Select id="search-sort" className="h-9 w-40" value={u.sort} onChange={(e) => setU({ sort: e.target.value === "relevance" ? null : e.target.value })}>
              <option value="relevance">Phù hợp nhất</option>
              <option value="newest">Mới nhất</option>
            </Select>
          </label>
          <Button size="sm" icon={<Filter className="h-4 w-4" />} aria-expanded={showFilter} onClick={() => setShowFilter((v) => !v)}>Bộ lọc{activeFilters ? ` (${activeFilters})` : ""}</Button>
        </div>
        {showFilter ? (
          <div className="flex flex-wrap items-end gap-3 border-b border-border bg-subtle/50 px-4 py-3">
            <Field label="Từ ngày" htmlFor="sf-from" className="w-40"><Input id="sf-from" type="date" value={u.from} onChange={(e) => setU({ from: e.target.value || null })} /></Field>
            <Field label="Đến ngày" htmlFor="sf-to" className="w-40"><Input id="sf-to" type="date" value={u.to} onChange={(e) => setU({ to: e.target.value || null })} /></Field>
            <Field label="Trong hội thoại" htmlFor="sf-conv" className="w-64" error={convs.error ? "Chưa tải được danh sách hội thoại" : null}>
              <Select id="sf-conv" value={u.conversation_id} onChange={(e) => setU({ conversation_id: e.target.value || null })}>
                <option value="">Mọi hội thoại</option>
                {convs.items.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </Field>
            <Button size="sm" variant="ghost" disabledReason={activeFilters ? null : "Chưa có bộ lọc"} onClick={() => setU({ from: null, to: null, conversation_id: null })}>Xoá bộ lọc</Button>
            {u.from || u.to ? <p className="w-full text-xs text-muted">Lọc thời gian không áp dụng cho tab Người.</p> : null}
          </div>
        ) : null}
        <div className="p-3 sm:p-4">
          {!path ? (
            <EmptyState title="Bắt đầu tìm kiếm" description="Kết quả chỉ gồm nội dung bạn có quyền xem. Có thể gõ không dấu." icon={<Search className="h-6 w-6" />} />
          ) : (
            <ApiState state={state}>
              {(d) => {
                const items = [...d.items, ...extra];
                if (!items.length) return <EmptyState title="Không tìm thấy kết quả" description="Thử từ khoá khác, bỏ bớt bộ lọc hoặc chuyển sang tab Tất cả." icon={<Search className="h-6 w-6" />} />;
                return (
                  <>
                    <ul className="space-y-3">{items.map((it) => <ResultRow key={`${it.type}:${it.id}`} it={it} />)}</ul>
                    {cursor ? <div className="mt-4 flex justify-center"><Button loading={more.pending} onClick={async () => { const r = await more.run(cursor); if (r) { setExtra((x) => [...x, ...r.data.items]); setCursor(r.page?.next_cursor ?? null); } }}>Tải thêm kết quả</Button></div> : null}
                  </>
                );
              }}
            </ApiState>
          )}
          {isGuest ? <Notice tone="info" className="mt-4">Tài khoản khách không tìm được danh bạ hoặc bài viết toàn công ty.</Notice> : null}
        </div>
      </div>
    </div>
  );
}

function ResultRow({ it }: { it: SearchItem }) {
  const toast = useToast();
  const preview = async () => {
    try { await openFile(it.id, "preview"); } catch (e) { toast.push({ tone: "danger", title: (e as ApiError).message }); }
  };
  const icon = it.type === "person" || it.type === "message" || it.type === "post"
    ? <Avatar member={it.actor} size={40} showPresence={it.type === "person"} />
    : it.type === "file" || it.type === "document"
      ? <FileTypeIcon ext={String(it.meta.ext ?? "")} />
      : <span className="grid h-10 w-10 place-items-center rounded-md bg-primary-soft text-primary"><CheckSquare className="h-5 w-5" aria-hidden /></span>;
  const heading = it.type === "message"
    ? <><span className="font-semibold text-navy">{it.title}</span>{it.source ? <span className="text-muted"> {it.source.label}</span> : null}</>
    : <><Highlighted text={it.title} ranges={it.title_highlights} className="font-semibold text-navy" />{it.source ? <span className="text-muted"> · {it.source.label}</span> : null}</>;
  const sub = it.type === "file" ? `${fileSize(it.meta.size_bytes)}${it.actor ? ` · ${it.actor.display_name}` : ""}` : it.type === "document" ? `v${it.meta.version_no}${it.meta.status === "expired" ? " · Hết hiệu lực" : ""}${it.actor ? ` · ${it.actor.display_name}` : ""}` : it.type === "task" ? `${it.meta.code} · ${it.meta.status_label}${it.actor ? ` · ${it.actor.display_name}` : ""}` : it.type === "person" ? it.meta.title : null;
  return (
    <li className={cn("flex gap-3 rounded-lg border border-border p-3 hover:border-primary/40", "bg-surface")}>
      {icon}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <p className="min-w-0 text-[15px]">{heading}</p>
          {it.at ? <time dateTime={it.at} className="shrink-0 text-xs text-muted">{longDateTime(it.at)}</time> : null}
        </div>
        {sub ? <p className="text-xs text-muted">{sub}</p> : null}
        {it.snippet.text ? <p className="mt-1 break-words text-sm text-text"><Highlighted text={it.snippet.text} ranges={it.snippet.highlights} /></p> : null}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        {it.link ? <Link href={it.link} className="grid h-11 w-11 place-items-center rounded-md text-muted hover:bg-subtle hover:text-primary md:h-9 md:w-9" aria-label={`Mở ${it.title}`}><ExternalLink className="h-4 w-4" /></Link> : null}
        {it.type === "file" && it.meta.can_preview ? <button type="button" onClick={preview} className="grid h-11 w-11 place-items-center rounded-md text-muted hover:bg-subtle hover:text-primary md:h-9 md:w-9" aria-label={`Xem nhanh ${it.title}`}><Eye className="h-4 w-4" /></button> : null}
      </div>
    </li>
  );
}
