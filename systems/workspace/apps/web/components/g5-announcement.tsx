"use client";
/**
 * M15 Thông báo bắt buộc: nhãn, tiêu đề kèm phiên bản, đơn vị phát hành, nội dung + các nội dung cập nhật chính, tệp (Tải, Xem trước),
 * dải thời hạn xác nhận, CTA "Tôi đã đọc và xác nhận" (nút rõ ràng; mở trang KHÔNG được tính là xác nhận).
 * Cột phải chỉ khi có quyền: tình trạng xác nhận x/y (%), danh sách chi tiết theo phạm vi + Nhắc lại, đối tượng nhận, lưu ý.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { AlertCircle, ArrowLeft, Bell, Building2, CalendarClock, CheckCircle2, Download, Eye, FilePlus2, Info, Users } from "lucide-react";
import { Button, Checkbox, Field, Modal, Notice, RingProgress, StatusBadge, Tabs, Textarea, cn, useToast } from "@taki/design-system";
import { api, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { Avatar, FileTypeIcon, openFile, useFiles, type MemberLite } from "./common";
import { ApiState } from "./page";
import { RichText, dmyOf, hm, longTime, smartTime, useServerNow } from "./g5-shared";
import { fileSize } from "@/lib/format";

interface AnnouncementDetail {
  id: string;
  title: string;
  display_title: string;
  version: number;
  version_no: number;
  baseline_version: number;
  requires_reack: boolean;
  body: string;
  changes: string[];
  file_ids: string[];
  versions: { version_no: number; created_at: string | null; requires_reack: boolean; changes_count: number }[];
  issuer: MemberLite | null;
  issuer_department: string | null;
  published_at: string | null;
  first_published_at: string | null;
  ack_deadline: string | null;
  overdue: boolean;
  status: string;
  audience: { type: string; ids: string[]; label: string; count: number };
  me: { recipient: boolean; acked: boolean; acked_version: number | null; acked_at: string | null; previous_acked_version: number | null; viewed_at: string | null };
  can: { ack: boolean; ack_disabled_reason: string | null; view_status: boolean; status_scope: "all" | "direct_reports" | null; manage: boolean; remind: boolean };
}

interface StatusData {
  scope: "all" | "direct_reports";
  scope_label: string;
  version_no: number;
  baseline_version: number;
  total: number;
  acked: number;
  not_acked: number;
  viewed_not_acked: number;
  pct: number | null;
  ack_deadline: string | null;
  by_department: { department: string; total: number; acked: number }[];
  members: { member: MemberLite | null; department: string | null; acked: boolean; acked_at: string | null; viewed_at: string | null }[];
}

function deptName(n: string | null): string {
  if (!n) return "";
  return /^(Ban|Phòng)\s/.test(n) ? n : `Phòng ${n}`;
}

function AttachmentRow({ fileId }: { fileId: string }) {
  const { files } = useFiles([fileId]);
  const toast = useToast();
  const f = files[0];
  if (!f) return null;
  const go = async (p: "preview" | "download") => {
    try { await openFile(f.id, p); } catch (e) { toast.push({ tone: "danger", title: (e as Error).message }); }
  };
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface p-3">
      <FileTypeIcon ext={f.ext} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-navy" title={f.name}>{f.name}</p>
        <p className="text-xs text-muted">{fileSize(f.size_bytes)} · {f.ext.toUpperCase()}</p>
      </div>
      <Button size="sm" variant="ghost" icon={<Download className="h-4 w-4" />} disabledReason={f.can_download ? null : "Tệp chưa sẵn sàng hoặc bạn không có quyền tải"} onClick={() => go("download")}>Tải</Button>
      <Button size="sm" icon={<Eye className="h-4 w-4" />} disabledReason={f.can_preview ? null : "Tệp chưa xem trước được"} onClick={() => go("preview")}>Xem trước</Button>
    </div>
  );
}

function StatusPanel({ a }: { a: AnnouncementDetail }) {
  const st = useApi<StatusData>(`/announcements/${a.id}/status`);
  const [open, setOpen] = React.useState(false);
  const [filter, setFilter] = React.useState<"not_acked" | "acked" | "all">("not_acked");
  const toast = useToast();
  const remind = useAction(async (key: string) => api.post<{ reminded: number; not_acked: number; already_reminded_today: number }>(`/announcements/${a.id}/remind`, {}, key));
  useRealtime(["card.updated"], (e) => { if (e.data?.object_id === a.id) st.reload(); });
  const d = st.data;
  const list = d?.members.filter((m) => (filter === "acked" ? m.acked : filter === "not_acked" ? !m.acked : true)) ?? [];
  const doRemind = async () => {
    const r = await remind.run();
    if (r) toast.push({ tone: "success", title: r.data.reminded ? `Đã nhắc ${r.data.reminded} người chưa xác nhận` : "Không có ai cần nhắc thêm hôm nay", detail: r.data.already_reminded_today ? `${r.data.already_reminded_today} người đã được nhắc trong hôm nay` : undefined });
  };
  return (
    <section className="rounded-lg border border-border bg-surface p-4 shadow-card" aria-labelledby="ack-status-title">
      <h2 id="ack-status-title" className="font-bold text-navy">Tình trạng xác nhận</h2>
      <ApiState state={st} skeletonRows={3}>
        {(s) => (
          <>
            <p className="mt-1 text-xs text-muted">{s.scope_label} · Phiên bản {s.version_no}{s.baseline_version !== s.version_no ? ` (tính xác nhận từ phiên bản ${s.baseline_version})` : ""}</p>
            <div className="mt-3 flex justify-center">
              <RingProgress value={s.pct} size={150} label="Tỷ lệ đã xác nhận" sublabel={`${s.acked}/${s.total} người`} />
            </div>
            <ul className="mt-3 space-y-1.5 text-sm">
              <li className="flex items-center justify-between gap-2"><span className="flex items-center gap-2"><span className="h-3 w-3 rounded-sm bg-primary" aria-hidden />Đã xác nhận</span><strong className="tabular-nums">{s.acked}</strong></li>
              <li className="flex items-center justify-between gap-2"><span className="flex items-center gap-2"><span className="h-3 w-3 rounded-sm bg-subtle ring-1 ring-border-strong" aria-hidden />Chưa xác nhận</span><strong className="tabular-nums">{s.not_acked}</strong></li>
              <li className="flex items-center justify-between gap-2 text-muted"><span className="pl-5">trong đó đã mở xem</span><span className="tabular-nums">{s.viewed_not_acked}</span></li>
            </ul>
            <button type="button" onClick={() => setOpen(true)} className="mt-3 text-sm font-semibold text-primary hover:underline">Xem danh sách chi tiết</button>
          </>
        )}
      </ApiState>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Danh sách xác nhận"
        size="lg"
        footer={<><Button onClick={() => setOpen(false)}>Đóng</Button><Button variant="primary" icon={<Bell className="h-4 w-4" />} loading={remind.pending} disabledReason={d && d.not_acked ? null : "Mọi người trong phạm vi đã xác nhận"} onClick={doRemind}>Nhắc lại người chưa xác nhận</Button></>}
      >
        {d ? (
          <div className="space-y-3">
            <p className="text-sm text-muted">{d.scope_label}: {d.acked}/{d.total} đã xác nhận phiên bản {d.version_no}. Lượt xem không được tính là xác nhận.</p>
            <Tabs tabs={[{ key: "not_acked", label: `Chưa xác nhận (${d.not_acked})` }, { key: "acked", label: `Đã xác nhận (${d.acked})` }, { key: "all", label: `Tất cả (${d.total})` }]} value={filter} onChange={setFilter} />
            {d.by_department.length && filter === "all" ? (
              <div className="grid gap-2 sm:grid-cols-2">
                {d.by_department.map((x) => <p key={x.department} className="flex justify-between rounded-md bg-subtle px-3 py-1.5 text-sm"><span>{x.department}</span><span className="tabular-nums font-semibold">{x.acked}/{x.total}</span></p>)}
              </div>
            ) : null}
            <ul className="max-h-[50vh] divide-y divide-border overflow-y-auto">
              {list.map((m) => (
                <li key={m.member?.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="flex min-w-0 items-center gap-2"><Avatar member={m.member} size={30} /><span className="min-w-0"><span className="block truncate text-sm font-semibold text-navy">{m.member?.display_name}</span><span className="block text-xs text-muted">{m.department ?? ""}</span></span></span>
                  {m.acked ? <StatusBadge tone="success">Đã xác nhận {hm(m.acked_at)} {dmyOf(m.acked_at)}</StatusBadge> : m.viewed_at ? <StatusBadge tone="warning">Đã xem, chưa xác nhận</StatusBadge> : <StatusBadge tone="neutral">Chưa xem</StatusBadge>}
                </li>
              ))}
              {!list.length ? <li className="py-4 text-center text-sm text-muted">Không có ai trong mục này.</li> : null}
            </ul>
          </div>
        ) : null}
      </Modal>
    </section>
  );
}

function NewVersionModal({ a, open, onClose, onDone }: { a: AnnouncementDetail; open: boolean; onClose: () => void; onDone: () => void }) {
  const [body, setBody] = React.useState(a.body);
  const [changes, setChanges] = React.useState("");
  const [reack, setReack] = React.useState(true);
  const toast = useToast();
  React.useEffect(() => { if (open) { setBody(a.body); setChanges(""); setReack(true); } }, [open, a.body]);
  const lines = changes.split("\n").map((l) => l.replace(/^\s*[-*•]\s*/, "").trim()).filter(Boolean);
  const save = useAction(async (key: string) => api.post(`/announcements/${a.id}/versions`, { body: body.trim(), changes: lines, requires_reack: reack, expected_version: a.version }, key));
  return (
    <Modal open={open} onClose={onClose} title={`Phát hành phiên bản ${a.version_no + 1}`} size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={save.pending} disabledReason={body.trim().length < 10 ? "Nội dung ít nhất 10 ký tự" : !lines.length ? "Liệt kê ít nhất một thay đổi" : null} onClick={async () => { const r = await save.run(); if (r) { toast.push({ tone: "success", title: `Đã phát hành phiên bản ${a.version_no + 1}` }); onDone(); } else onDone(); }}>Phát hành phiên bản mới</Button></>}>
      <div className="space-y-3">
        <Field label="Nội dung" required htmlFor="nv-body"><Textarea id="nv-body" rows={6} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
        <Field label="Các nội dung cập nhật chính" required htmlFor="nv-changes" hint="Mỗi dòng một thay đổi"><Textarea id="nv-changes" rows={4} value={changes} onChange={(e) => setChanges(e.target.value)} /></Field>
        <Checkbox label="Yêu cầu xác nhận lại" description="Bật khi sửa nội dung quan trọng: xác nhận phiên bản cũ không được tính cho phiên bản này." checked={reack} onChange={setReack} />
        <p className="text-xs text-muted">Người nhận giữ nguyên danh sách đã chốt khi phát hành ({a.audience.count} người) và nhận thông báo về phiên bản mới.</p>
      </div>
    </Modal>
  );
}

export function AnnouncementScreen() {
  const { id } = useParams<{ id: string }>();
  const st = useApi<AnnouncementDetail>(`/announcements/${id}`);
  const toast = useToast();
  const now = useServerNow();
  const [nvOpen, setNvOpen] = React.useState(false);
  const ack = useAction(async (key: string, versionNo: number) => api.post<AnnouncementDetail["me"]>(`/announcements/${id}/ack`, { version_no: versionNo }, key));
  useRealtime(["card.updated", "resync"], (e) => { if (e.type === "resync" || e.data?.object_id === id) st.reload(); });

  return (
    <div>
      <div className="mb-4 flex items-center gap-2">
        <Link href="/feed" className="grid h-10 w-10 place-items-center rounded-md text-navy hover:bg-subtle" aria-label="Quay lại bảng tin"><ArrowLeft className="h-5 w-5" aria-hidden /></Link>
        <h1 className="text-[22px] font-extrabold text-navy md:text-[26px]">Chi tiết thông báo</h1>
      </div>
      <ApiState state={st}>
        {(a) => (
          <div className={cn("grid grid-cols-1 gap-5", a.can.view_status ? "lg:grid-cols-[minmax(0,1fr)_320px]" : "")}>
            <article className="min-w-0 space-y-4 rounded-lg border border-border bg-surface p-4 shadow-card md:p-6" aria-labelledby="ann-title">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <StatusBadge tone="danger" icon={<AlertCircle className="h-3.5 w-3.5" aria-hidden />} className="text-[13px]">Thông báo bắt buộc</StatusBadge>
                {a.can.manage ? <Button size="sm" icon={<FilePlus2 className="h-4 w-4" />} onClick={() => setNvOpen(true)}>Phát hành phiên bản mới</Button> : null}
              </div>
              <div>
                <h2 id="ann-title" className="text-[22px] font-bold leading-snug text-navy md:text-[24px]">{a.display_title}</h2>
                <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-muted">
                  <span className="inline-flex items-center gap-1"><Building2 className="h-4 w-4" aria-hidden />{deptName(a.issuer_department) || a.issuer?.display_name}</span>
                  <span aria-hidden>·</span>
                  <span>{smartTime(a.published_at, now)}</span>
                  {a.versions.length > 1 ? <><span aria-hidden>·</span><span>Phát hành lần đầu {dmyOf(a.first_published_at)}</span></> : null}
                </p>
              </div>
              {a.me.previous_acked_version && !a.me.acked ? (
                <Notice tone="warning" title={`Phiên bản ${a.version_no} yêu cầu xác nhận lại`}>Bạn đã xác nhận phiên bản {a.me.previous_acked_version}. Xác nhận cũ không được tính cho phiên bản có thay đổi quan trọng.</Notice>
              ) : null}
              <div id="noi-dung"><RichText text={a.body} /></div>
              {a.changes.length ? (
                <section aria-labelledby="changes-title">
                  <h3 id="changes-title" className="font-bold text-navy">Các nội dung cập nhật chính:</h3>
                  <ul className="mt-1 list-disc space-y-1 pl-5 text-[15px] text-text">{a.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>
                </section>
              ) : null}
              {a.file_ids.length ? <div id="tep" className="space-y-2">{a.file_ids.map((f) => <AttachmentRow key={f} fileId={f} />)}</div> : null}
              {a.ack_deadline ? (
                <p className={cn("flex items-center gap-2 rounded-md px-3 py-2.5 text-sm font-semibold", a.overdue && !a.me.acked ? "bg-danger text-white" : "bg-danger-soft text-danger")}>
                  <CalendarClock className="h-4 w-4" aria-hidden />Thời hạn xác nhận: Trước {hm(a.ack_deadline)} ngày {dmyOf(a.ack_deadline)}{a.overdue ? " (đã quá hạn)" : ""}
                </p>
              ) : null}
              {a.me.acked ? (
                <p className="flex items-center gap-2 rounded-md bg-success-soft px-3 py-3 text-sm font-semibold text-success" role="status">
                  <CheckCircle2 className="h-5 w-5" aria-hidden />Bạn đã xác nhận phiên bản {a.me.acked_version} lúc {longTime(a.me.acked_at)}
                </p>
              ) : a.me.recipient ? (
                <div className="[&>span]:flex [&>span]:w-full">
                <Button
                  variant="primary"
                  size="lg"
                  className="w-full"
                  icon={<CheckCircle2 className="h-5 w-5" />}
                  loading={ack.pending}
                  disabledReason={a.can.ack ? null : a.can.ack_disabled_reason}
                  onClick={async () => {
                    const r = await ack.run(a.version_no);
                    if (r) { toast.push({ tone: "success", title: `Đã xác nhận phiên bản ${a.version_no}` }); st.reload(); }
                    else st.reload();
                  }}
                >
                  Tôi đã đọc và xác nhận
                </Button>
                </div>
              ) : (
                <Notice tone="info">Bạn không thuộc danh sách người nhận thông báo này nên không cần xác nhận.</Notice>
              )}
              {a.versions.length > 1 ? (
                <details className="rounded-md border border-border p-3 text-sm">
                  <summary className="cursor-pointer font-semibold text-navy">Lịch sử phiên bản ({a.versions.length})</summary>
                  <ul className="mt-2 space-y-1">
                    {[...a.versions].reverse().map((v) => (
                      <li key={v.version_no} className="flex flex-wrap justify-between gap-2 text-muted">
                        <span>Phiên bản {v.version_no}{v.version_no === a.version_no ? " (hiện hành)" : ""}</span>
                        <span>{longTime(v.created_at)} · {v.requires_reack ? "Yêu cầu xác nhận lại" : "Không cần xác nhận lại"}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </article>

            {a.can.view_status ? (
              <aside className="space-y-4">
                <StatusPanel key={`${a.version_no}-${a.me.acked}`} a={a} />
                <section className="rounded-lg border border-border bg-surface p-4 shadow-card" aria-labelledby="recipients-title">
                  <h2 id="recipients-title" className="font-bold text-navy">Đối tượng nhận</h2>
                  <p className="mt-2 flex items-center gap-3"><span className="grid h-10 w-10 place-items-center rounded-full bg-primary-soft text-primary"><Users className="h-5 w-5" aria-hidden /></span><span><span className="block text-sm font-semibold text-navy">{a.audience.label}</span><span className="block text-xs text-muted">{a.audience.count} người (chốt khi phát hành)</span></span></p>
                </section>
                <section className="rounded-lg border border-border bg-surface p-4 shadow-card" aria-labelledby="note-title">
                  <h2 id="note-title" className="flex items-center gap-2 font-bold text-navy"><Info className="h-4 w-4 text-primary" aria-hidden />Lưu ý</h2>
                  <p className="mt-1 text-sm text-text">Người nhận cần đọc toàn bộ nội dung và bấm xác nhận trước thời hạn. Lượt mở xem được đo riêng, không được tính là đã xác nhận.</p>
                </section>
              </aside>
            ) : null}
            {a.can.manage ? <NewVersionModal a={a} open={nvOpen} onClose={() => setNvOpen(false)} onDone={() => { setNvOpen(false); st.reload(); }} /> : null}
          </div>
        )}
      </ApiState>
    </div>
  );
}
