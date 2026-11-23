"use client";
/**
 * M14 Cộng đồng và ghi nhận: tabs Khám phá / Bài viết của tôi / Cộng đồng đã tham gia; cộng đồng nổi bật (Tham gia / Đã tham gia /
 * Đã gửi yêu cầu theo chính sách), ngăn chi tiết cộng đồng (bài viết, duyệt yêu cầu tham gia), ghi nhận đồng nghiệp nổi bật,
 * Gửi lời ghi nhận (người nhận, đóng góp cụ thể, giá trị văn hoá; không quy đổi thành điểm KPI).
 */
import * as React from "react";
import Link from "next/link";
import { Award, Check, Clock, Lock, PenSquare, Plus, Send, Users } from "lucide-react";
import { Button, Checkbox, Drawer, EmptyState, Field, Input, Modal, Notice, Select, StatusBadge, Tabs, Textarea, cn, useToast } from "@taki/design-system";
import { api, useAction, useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";
import { Avatar, AvatarStack, MemberPicker, type MemberLite } from "./common";
import { ApiState, PageHeader } from "./page";
import { CommunityIcon, PostCard, RichText, smartTime, useQueryState, useServerNow, type CommunityView, type FeedData, type PostView } from "./g5-shared";

interface CommunityList { featured: CommunityView[]; items: CommunityView[]; total: number; joined: number; can_create: boolean }
interface CommunityDetail extends CommunityView { posts: PostView[]; posts_hidden_reason: string | null; pending: { member: MemberLite | null; requested_at: string | null }[] }
interface Recognition { id: string; to: MemberLite | null; from: MemberLite | null; contribution: string; culture_value: string; post_id: string | null; created_at: string | null; cheers: number; cheered_by_me: boolean; cheerers: MemberLite[]; mine: boolean }
interface RecognitionList { featured: Recognition | null; items: Recognition[]; total: number; this_month: number; culture_values: string[]; note: string }

const POLICY: Record<string, string> = { open: "Tham gia tự do", request: "Cần quản lý duyệt", invite: "Chỉ theo lời mời" };

function JoinButton({ c, onChanged, size = "md" }: { c: CommunityView; onChanged: () => void; size?: "sm" | "md" }) {
  const toast = useToast();
  const join = useAction(async (key: string) => api.post<{ my_status: string }>(`/communities/${c.id}/join`, {}, key));
  if (c.my_status === "active") return <span className={cn("inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-border-strong bg-subtle font-semibold text-navy", size === "sm" ? "h-8 text-[13px]" : "h-10 text-sm")}><Check className="h-4 w-4 text-success" aria-hidden />Đã tham gia</span>;
  if (c.my_status === "pending") return <span className={cn("inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-warning/30 bg-warning-soft font-semibold text-warning", size === "sm" ? "h-8 text-[13px]" : "h-10 text-sm")}><Clock className="h-4 w-4" aria-hidden />Đã gửi yêu cầu</span>;
  return (
    <div className="[&>span]:flex [&>span]:w-full">
    <Button
      size={size}
      className="w-full"
      loading={join.pending}
      disabledReason={c.join_disabled_reason}
      onClick={async () => {
        const r = await join.run();
        if (r) { toast.push({ tone: "success", title: r.data.my_status === "active" ? `Đã tham gia ${c.name}` : `Đã gửi yêu cầu tham gia ${c.name}`, detail: r.data.my_status === "pending" ? "Người quản lý cộng đồng sẽ duyệt yêu cầu của bạn." : undefined }); onChanged(); }
      }}
    >
      {c.join_policy === "request" ? "Xin tham gia" : "Tham gia"}
    </Button>
    </div>
  );
}

function CommunityCard({ c, onChanged, onOpen }: { c: CommunityView; onChanged: () => void; onOpen: () => void }) {
  return (
    <article className="flex h-full flex-col rounded-lg border border-border bg-surface p-4 shadow-card">
      <button type="button" onClick={onOpen} className="flex items-start gap-3 text-left" aria-label={`Xem cộng đồng ${c.name}`}>
        <CommunityIcon icon={c.icon} color={c.color} size={48} />
        <span className="min-w-0">
          <span className="block font-bold text-navy hover:underline">{c.name}</span>
          <span className="block text-sm text-muted">{c.member_count.toLocaleString("vi-VN")} thành viên</span>
        </span>
      </button>
      <p className="mt-3 line-clamp-3 flex-1 text-sm text-text">{c.description}</p>
      {c.topics.length ? <p className="mt-2 flex flex-wrap gap-1">{c.topics.slice(0, 3).map((t) => <span key={t} className="rounded-full bg-subtle px-2 py-0.5 text-xs text-muted">{t}</span>)}</p> : null}
      <p className="mt-2 flex items-center gap-1 text-xs text-muted">{c.join_policy !== "open" ? <Lock className="h-3 w-3" aria-hidden /> : null}{POLICY[c.join_policy]}</p>
      <div className="mt-3"><JoinButton c={c} onChanged={onChanged} /></div>
    </article>
  );
}

function CommunityDrawer({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const st = useApi<CommunityDetail>(`/communities/${id}`);
  const toast = useToast();
  const leave = useAction(async (key: string) => api.post(`/communities/${id}/leave`, {}, key));
  const decide = useAction(async (key: string, mid: string, d: "approve" | "reject") => api.post(`/communities/${id}/members/${mid}/${d}`, {}, key));
  const now = useServerNow();
  const refresh = () => { st.reload(); onChanged(); };
  return (
    <Drawer open onClose={onClose} title={st.data?.name ?? "Cộng đồng"} width={620}>
      <ApiState state={st}>
        {(c) => (
          <div className="space-y-4">
            <div className="flex items-start gap-3">
              <CommunityIcon icon={c.icon} color={c.color} size={52} />
              <div className="min-w-0">
                <p className="text-sm text-muted">{c.member_count.toLocaleString("vi-VN")} thành viên · {c.post_count} bài viết · {POLICY[c.join_policy]}</p>
                {c.topics.length ? <p className="mt-1 flex flex-wrap gap-1">{c.topics.map((t) => <span key={t} className="rounded-full bg-subtle px-2 py-0.5 text-xs text-muted">{t}</span>)}</p> : null}
              </div>
            </div>
            <p className="text-sm text-text">{c.description}</p>
            <div className="flex items-center gap-2 text-sm"><span className="text-muted">Người quản lý:</span><AvatarStack members={c.managers} max={4} size={26} /><span className="text-navy">{c.managers.map((m) => m.display_name).join(", ")}</span></div>
            <div className="flex flex-wrap gap-2">
              <div className="min-w-[160px]"><JoinButton c={c} onChanged={refresh} /></div>
              {c.my_status ? <Button loading={leave.pending} onClick={async () => { const r = await leave.run(); if (r) { toast.push({ tone: "success", title: c.my_status === "pending" ? "Đã huỷ yêu cầu" : `Đã rời ${c.name}` }); refresh(); } }}>{c.my_status === "pending" ? "Huỷ yêu cầu" : "Rời cộng đồng"}</Button> : null}
              {c.my_status === "active" ? <Link href={`/feed/compose?audience=community&community=${c.id}`} className="inline-flex h-10 items-center gap-2 rounded-md bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-strong"><PenSquare className="h-4 w-4" aria-hidden />Viết bài trong cộng đồng</Link> : null}
            </div>
            {c.can_manage && c.pending.length ? (
              <section className="rounded-lg border border-warning/30 bg-warning-soft/60 p-3" aria-label="Yêu cầu tham gia chờ duyệt">
                <p className="text-sm font-semibold text-navy">Yêu cầu tham gia chờ duyệt ({c.pending.length})</p>
                <ul className="mt-2 space-y-2">
                  {c.pending.map((p) => (
                    <li key={p.member?.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-surface p-2">
                      <span className="flex items-center gap-2"><Avatar member={p.member} size={30} /><span className="text-sm"><span className="font-semibold text-navy">{p.member?.display_name}</span><span className="block text-xs text-muted">{p.member?.department_name} · {smartTime(p.requested_at, now)}</span></span></span>
                      <span className="flex gap-2">
                        <Button size="sm" variant="primary" loading={decide.pending} onClick={async () => { if (await decide.run(p.member!.id, "approve")) { toast.push({ tone: "success", title: "Đã duyệt" }); refresh(); } }}>Duyệt</Button>
                        <Button size="sm" loading={decide.pending} onClick={async () => { if (await decide.run(p.member!.id, "reject")) { toast.push({ tone: "success", title: "Đã từ chối" }); refresh(); } }}>Từ chối</Button>
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            <section aria-label="Bài viết trong cộng đồng" className="space-y-3">
              <h3 className="font-bold text-navy">Bài viết</h3>
              {c.posts_hidden_reason ? <Notice tone="info">{c.posts_hidden_reason}</Notice> : c.posts.length ? c.posts.map((p) => <PostCard key={p.id} post={p} />) : <p className="text-sm text-muted">Chưa có bài viết.</p>}
            </section>
          </div>
        )}
      </ApiState>
    </Drawer>
  );
}

function CreateCommunityModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = React.useState("");
  const [desc, setDesc] = React.useState("");
  const [topics, setTopics] = React.useState("");
  const [policy, setPolicy] = React.useState("open");
  const toast = useToast();
  const create = useAction(async (key: string) => api.post<CommunityView>("/communities", { name: name.trim(), description: desc.trim(), topics: topics.split(",").map((t) => t.trim()).filter(Boolean).slice(0, 8), join_policy: policy }, key));
  const reason = name.trim().length < 3 ? "Tên ít nhất 3 ký tự" : desc.trim().length < 10 ? "Mô tả ít nhất 10 ký tự" : null;
  return (
    <Modal open={open} onClose={onClose} title="Tạo cộng đồng" size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={create.pending} disabledReason={reason} onClick={async () => { const r = await create.run(); if (r) { toast.push({ tone: "success", title: `Đã tạo cộng đồng ${r.data.name}` }); onCreated(r.data.id); } }}>Tạo cộng đồng</Button></>}>
      <div className="space-y-3">
        <Field label="Tên cộng đồng" required htmlFor="cm-name"><Input id="cm-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
        <Field label="Mô tả" required htmlFor="cm-desc"><Textarea id="cm-desc" value={desc} onChange={(e) => setDesc(e.target.value)} rows={3} maxLength={500} /></Field>
        <Field label="Chủ đề" htmlFor="cm-topics" hint="Cách nhau bằng dấu phẩy, tối đa 8"><Input id="cm-topics" value={topics} onChange={(e) => setTopics(e.target.value)} placeholder="AI, Quy trình" /></Field>
        <Field label="Chính sách tham gia" htmlFor="cm-policy">
          <Select id="cm-policy" value={policy} onChange={(e) => setPolicy(e.target.value)}>
            <option value="open">Tham gia tự do</option>
            <option value="request">Cần quản lý duyệt</option>
            <option value="invite">Chỉ theo lời mời</option>
          </Select>
        </Field>
        <p className="text-xs text-muted">Bạn sẽ là người quản lý của cộng đồng này.</p>
      </div>
    </Modal>
  );
}

function RecognizeModal({ open, onClose, values, onDone }: { open: boolean; onClose: () => void; values: string[]; onDone: () => void }) {
  const { me } = useSession();
  const [to, setTo] = React.useState<MemberLite[]>([]);
  const [text, setText] = React.useState("");
  const [value, setValue] = React.useState("");
  const [ack, setAck] = React.useState(false);
  const toast = useToast();
  React.useEffect(() => { if (open) { setTo([]); setText(""); setValue(values[0] ?? ""); setAck(false); } }, [open, values]);
  const send = useAction(async (key: string) => api.post<Recognition>("/recognitions", { to_member_id: to[0]?.id, contribution: text.trim(), culture_value: value }, key));
  const reason = !to.length ? "Chọn đồng nghiệp" : text.trim().length < 10 ? "Mô tả đóng góp cụ thể ít nhất 10 ký tự" : !value ? "Chọn giá trị văn hoá" : !ack ? "Xác nhận bài ghi nhận hiển thị toàn công ty" : null;
  return (
    <Modal open={open} onClose={onClose} title="Gửi lời ghi nhận" size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" icon={<Send className="h-4 w-4" />} loading={send.pending} disabledReason={reason} onClick={async () => { const r = await send.run(); if (r) { toast.push({ tone: "success", title: `Đã gửi lời ghi nhận cho ${r.data.to?.display_name}` }); onDone(); } }}>Gửi lời ghi nhận</Button></>}>
      <div className="space-y-3">
        <Field label="Người nhận" required htmlFor="rec-to"><MemberPicker id="rec-to" value={to} onChange={setTo} exclude={me ? [me.id] : []} label="Người nhận ghi nhận" placeholder="Tìm đồng nghiệp" /></Field>
        <Field label="Đóng góp cụ thể" required htmlFor="rec-text" hint="Mô tả việc làm cụ thể, kết quả và tác động tới đồng đội.">
          <Textarea id="rec-text" value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={1000} />
        </Field>
        <Field label="Giá trị văn hoá" required htmlFor="rec-value">
          <Select id="rec-value" value={value} onChange={(e) => setValue(e.target.value)}>
            {values.map((v) => <option key={v} value={v}>{v}</option>)}
          </Select>
        </Field>
        <Notice tone="info">Lời ghi nhận được đăng lên bảng tin toàn công ty và không được quy đổi thành điểm KPI hay kết quả đánh giá.</Notice>
        <Checkbox label="Tôi đồng ý đăng lời ghi nhận này cho toàn công ty" checked={ack} onChange={setAck} />
      </div>
    </Modal>
  );
}

function CheerButton({ r, onChanged }: { r: Recognition; onChanged: (r: Recognition) => void }) {
  const act = useAction(async (key: string) => (r.cheered_by_me ? api.del<Recognition>(`/recognitions/${r.id}/cheer`, key) : api.post<Recognition>(`/recognitions/${r.id}/cheer`, {}, key)));
  return (
    <Button size="sm" variant={r.cheered_by_me ? "secondary" : "ghost"} loading={act.pending} aria-pressed={r.cheered_by_me} icon={<Award className="h-4 w-4" />} onClick={async () => { const x = await act.run(); if (x) onChanged(x.data); }}>
      {r.cheered_by_me ? "Đã cùng ghi nhận" : "Cùng ghi nhận"}
    </Button>
  );
}

function RecognitionSection() {
  const st = useApi<RecognitionList>("/recognitions");
  const [all, setAll] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const { can } = useSession();
  const now = useServerNow();
  const replace = (r: Recognition) => st.setData((d) => (d ? { ...d, featured: d.featured?.id === r.id ? r : d.featured, items: d.items.map((x) => (x.id === r.id ? r : x)) } : d));
  return (
    <section aria-labelledby="rec-title" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="rec-title" className="text-[20px] font-bold text-navy">Ghi nhận đồng nghiệp</h2>
        <button type="button" onClick={() => setAll((v) => !v)} className="text-sm font-semibold text-primary hover:underline" aria-expanded={all}>{all ? "Thu gọn" : `Xem tất cả ghi nhận (${st.data?.total ?? 0})`}</button>
      </div>
      <ApiState state={st} skeletonRows={3}>
        {(d) => (
          <>
            {d.featured ? (
              <div className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-4 shadow-card md:flex-row md:items-start">
                <span className="relative mx-auto shrink-0 md:mx-0">
                  <span className="grid h-24 w-24 place-items-center rounded-full bg-warning-soft"><Avatar member={d.featured.to} size={76} /></span>
                  <Award className="absolute -bottom-1 left-1/2 h-7 w-7 -translate-x-1/2 rounded-full bg-surface p-1 text-warning" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-muted">Ghi nhận dành cho</p>
                  <p className="text-[18px] font-bold text-navy">{d.featured.to?.display_name}{d.featured.to?.department_name ? ` - ${d.featured.to.department_name}` : ""}</p>
                  <div className="mt-2 rounded-lg bg-warning-soft/70 p-3 text-sm text-text"><RichText text={d.featured.contribution} className="text-sm" /></div>
                  <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
                    <StatusBadge tone="warning" icon={<Award className="h-3.5 w-3.5" aria-hidden />}>{d.featured.culture_value}</StatusBadge>
                    <span>Từ {d.featured.from?.display_name} · {smartTime(d.featured.created_at, now)}</span>
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-stretch gap-3 md:w-56">
                  <div className="[&>span]:flex [&>span]:w-full"><Button variant="primary" className="w-full" icon={<Send className="h-4 w-4" />} onClick={() => setOpen(true)} disabledReason={can("feed.post") ? null : "Tài khoản chưa có quyền đăng bài"}>Gửi lời ghi nhận</Button></div>
                  <div className="flex items-center gap-2 text-sm text-muted"><AvatarStack members={d.featured.cheerers} max={3} size={26} /><span>{d.featured.cheers} người đã ghi nhận</span></div>
                  <CheerButton r={d.featured} onChanged={replace} />
                  {d.featured.post_id ? <Link href={`/feed/${d.featured.post_id}`} className="text-sm font-semibold text-primary hover:underline">Xem bài ghi nhận</Link> : null}
                </div>
              </div>
            ) : (
              <EmptyState title="Chưa có lời ghi nhận" description="Hãy là người đầu tiên ghi nhận đóng góp của đồng nghiệp." action={<Button variant="primary" onClick={() => setOpen(true)}>Gửi lời ghi nhận</Button>} />
            )}
            <p className="text-xs text-muted">{d.note} Tháng này có {d.this_month} lời ghi nhận.</p>
            {all ? (
              <ul className="grid gap-3 md:grid-cols-2">
                {d.items.map((r) => (
                  <li key={r.id} className="rounded-lg border border-border bg-surface p-3 shadow-card">
                    <div className="flex items-center gap-2.5">
                      <Avatar member={r.to} size={36} />
                      <div className="min-w-0"><p className="truncate text-sm font-semibold text-navy">{r.to?.display_name}{r.to?.department_name ? ` - ${r.to.department_name}` : ""}</p><p className="text-xs text-muted">Từ {r.from?.display_name} · {smartTime(r.created_at, now)}</p></div>
                    </div>
                    <p className="mt-2 line-clamp-3 text-sm text-text">{r.contribution}</p>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <StatusBadge tone="warning" icon={false}>{r.culture_value}</StatusBadge>
                      <span className="flex items-center gap-2 text-xs text-muted">{r.cheers} người đã ghi nhận <CheerButton r={r} onChanged={replace} /></span>
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
            <RecognizeModal open={open} onClose={() => setOpen(false)} values={d.culture_values} onDone={() => { setOpen(false); st.reload(); }} />
          </>
        )}
      </ApiState>
    </section>
  );
}

export function CommunitiesScreen() {
  const { can } = useSession();
  const [q, setQ] = useQueryState({ tab: "explore", community: "", create: "" });
  const tab = (["explore", "mine", "joined"].includes(q.tab) ? q.tab : "explore") as "explore" | "mine" | "joined";
  const list = useApi<CommunityList>(tab === "mine" ? null : `/communities?tab=${tab === "joined" ? "joined" : "explore"}`);
  const mine = useApi<FeedData>(tab === "mine" ? "/feed?tab=mine" : null);
  const [showAll, setShowAll] = React.useState(false);
  useRealtime(["notification.created", "resync"], () => list.reload());
  const createOpen = q.create === "1" && can("community.create");
  return (
    <div>
      <PageHeader
        title="Cộng đồng"
        subtitle="Nhóm chuyên môn, bài viết nổi bật và ghi nhận đóng góp của đồng nghiệp"
        actions={
          <>
            {can("community.create") ? <Button icon={<Plus className="h-4 w-4" />} onClick={() => setQ({ create: "1" })}>Tạo cộng đồng</Button> : null}
            {can("feed.post") ? <Link href="/feed/compose?audience=community" className="inline-flex h-10 items-center gap-2 rounded-md bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-strong"><PenSquare className="h-4 w-4" aria-hidden />Tạo bài viết</Link> : <Button variant="primary" disabledReason="Tài khoản chưa có quyền đăng bài">Tạo bài viết</Button>}
          </>
        }
      />
      <Tabs
        className="mb-5"
        tabs={[{ key: "explore", label: "Khám phá" }, { key: "mine", label: "Bài viết của tôi" }, { key: "joined", label: "Cộng đồng đã tham gia", badge: list.data && tab !== "mine" ? <span className="rounded-full bg-subtle px-1.5 text-xs text-muted">{list.data.joined}</span> : undefined }]}
        value={tab}
        onChange={(v) => setQ({ tab: v === "explore" ? null : v })}
      />

      {tab === "explore" ? (
        <div className="space-y-8">
          <section aria-labelledby="featured-title" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="featured-title" className="text-[20px] font-bold text-navy">Cộng đồng nổi bật</h2>
              <button type="button" onClick={() => setShowAll((v) => !v)} className="text-sm font-semibold text-primary hover:underline" aria-expanded={showAll}>{showAll ? "Thu gọn" : `Xem tất cả (${list.data?.total ?? 0})`}</button>
            </div>
            <ApiState state={list} skeletonRows={3}>
              {(d) => (
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  {(showAll ? d.items : d.featured).map((c) => <CommunityCard key={c.id} c={c} onChanged={list.reload} onOpen={() => setQ({ community: c.id })} />)}
                </div>
              )}
            </ApiState>
          </section>
          <RecognitionSection />
        </div>
      ) : tab === "mine" ? (
        <ApiState state={mine}>
          {(d) => (d.items.length ? <div className="space-y-4">{d.items.map((p) => <PostCard key={p.id} post={p} />)}</div> : <EmptyState title="Bạn chưa có bài viết" description="Bài đã đăng, bản nháp và bài hẹn giờ của bạn sẽ hiện ở đây." action={<Link href="/feed/compose" className="text-sm font-semibold text-primary">Viết bài</Link>} />)}
        </ApiState>
      ) : (
        <ApiState state={list}>
          {(d) =>
            d.items.length ? (
              <ul className="space-y-3">
                {d.items.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4 shadow-card">
                    <button type="button" onClick={() => setQ({ community: c.id })} className="flex min-w-0 items-center gap-3 text-left">
                      <CommunityIcon icon={c.icon} color={c.color} size={44} />
                      <span className="min-w-0">
                        <span className="block font-semibold text-navy hover:underline">{c.name}</span>
                        <span className="block text-sm text-muted">{c.member_count.toLocaleString("vi-VN")} thành viên · {c.post_count} bài viết{c.my_role === "manager" ? " · Bạn là người quản lý" : ""}</span>
                      </span>
                    </button>
                    <span className="flex items-center gap-2">
                      {c.can_manage && c.pending_count ? <StatusBadge tone="warning">{c.pending_count} yêu cầu chờ duyệt</StatusBadge> : null}
                      <Button size="sm" onClick={() => setQ({ community: c.id })} icon={<Users className="h-4 w-4" />}>Mở cộng đồng</Button>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title="Bạn chưa tham gia cộng đồng nào" description="Khám phá các cộng đồng chuyên môn để trao đổi và học hỏi." action={<Button onClick={() => setQ({ tab: null })}>Khám phá</Button>} />
            )
          }
        </ApiState>
      )}

      {q.community ? <CommunityDrawer id={q.community} onClose={() => setQ({ community: null })} onChanged={list.reload} /> : null}
      <CreateCommunityModal open={createOpen} onClose={() => setQ({ create: null })} onCreated={(id) => { setQ({ create: null, community: id }); list.reload(); }} />
    </div>
  );
}
