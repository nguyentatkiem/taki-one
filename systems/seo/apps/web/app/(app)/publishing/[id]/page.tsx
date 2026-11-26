"use client";
/**
 * S19 Xuất bản CMS và kiểm tra (/publishing/:id) · nhóm G3 (docs/spec/ui/SEO_19.jpg). Dùng API gateway có sẵn.
 * Xem trước bài + payload/diff, preflight từng gate, risk do server tính, yêu cầu duyệt (số người, vai trò, cấm tự
 * duyệt), approval có cờ khớp hash hiện tại, timeline lệnh (CMS đã nhận khác đã xác minh; chưa rõ kết quả = đang
 * đối soát, khoá gửi lại), lần thử, bằng chứng xác minh, audit. Khôi phục = changeset mới từ snapshot.
 */
import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { CheckCircle2, CircleDashed, GitCompare, Monitor, RefreshCw, RotateCcw, Send, ShieldCheck, Smartphone, Tablet, UploadCloud, XCircle } from "lucide-react";
import { AuditTimeline, Button, Card, ConfirmDialog, DataTable, EmptyState, Field, KeyValue, Modal, Notice, SegmentedControl, StateBadge, StatusBadge, Tabs, Textarea, cn, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { BlockDiffList, BodyView, OP_LABEL, ProblemNotice, RISK_LABEL, RISK_TONE, type ContentBody } from "@/components/g3-shared";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Check { key: string; label: string; status: "pass" | "warn" | "block"; detail?: string }
interface Command { id: string; operation: string; state: string; attempts: number; max_attempts: number; remote_marker: string; remote_id: string | null; last_error: string | null; outcome: unknown; verification: { state?: string; problems?: string[]; http_status?: number | null; verified_at?: string; remote_revision?: number | null; remote_hash_match?: boolean; url_match?: boolean } | null; idempotency_key: string; created_at: string; updated_at: string }
interface Attempt { id: string; command_id: string; attempt_no: number; kind: string; outcome: string; remote_id: string | null; detail: string | null; started_at: string; finished_at: string }
interface Cs {
  id: string; site_id: string; operation: string; title: string; target_ids: string[]; scope_urls: string[]; content_id: string | null; content_revision_id: string | null; base_remote_hash: string | null; before_snapshot: Record<string, unknown> | null; after_payload: Record<string, unknown>;
  payload_hash: string; risk: string; policy_id: string | null; policy_version: number | null; preflight: { ran_at: string; checks: Check[] } | null; status: string; mode: string; created_by: string; created_by_type: string; version: number; expires_at: string | null; created_at: string; hash_ok: boolean; created_by_name: string;
  approvals: { id: string; reviewer_id: string; reviewer_name: string; reviewer_roles: string[]; decision: string; state: string; expires_at: string; payload_hash: string; matches_current: boolean }[];
  approval_requirement: { approvers: number; roles: string[]; forbidSelf: boolean };
  approval_evaluation: { ok: boolean; problems: string[] };
  commands: Command[]; attempts: Attempt[];
  audit: { id: string; actor_name: string; actor_type: string; action: string; summary: string; occurred_at: string }[];
  can: { approve: boolean; execute: boolean; preflight: boolean };
}
interface Ctx {
  site: { domain: string; cms_type: string; timezone: string };
  connection: { provider: string; status: string; label: string | null } | null;
  capabilities: { capability: string; status: string; note: string | null }[];
  content: { id: string; title: string; slug: string; state: string; target_url: string; author: string | null; meta_title: string | null; meta_description: string | null; last_verified_at: string | null } | null;
  revision: { id: string; revision_no: number; title: string; slug: string; body_hash: string; meta_title: string | null; meta_description: string | null; body: ContentBody; is_current: boolean; is_approved: boolean } | null;
  published_revision: { id: string; revision_no: number } | null;
  diff_from_published: { block_id: string; kind: "added" | "removed" | "changed"; before?: string; after?: string }[];
  cms_resource: { remote_id: string; remote_url: string | null; remote_revision: number | null; current_hash: string | null; last_read_at: string | null } | null;
  assets: { id: string; filename: string; rights_status: string; ok: boolean }[];
  schedule: { local_datetime: string; timezone: string; utc_at: string; state: string } | null;
  restore: { available: boolean; reason: string | null; revision_no: number | null };
  restores: { id: string; status: string; created_at: string }[];
  restore_of: string | null;
}
interface Remote { checked_at: string; available: boolean; reason: string | null; conflict: boolean; remote_id?: string; remote_revision?: number; recorded_revision?: number | null; remote_hash?: string; base_remote_hash?: string | null; expected_hash?: string | null; status?: string; link?: string; modified_by?: string; modified_at?: string }

const ACTIVE = ["queued", "executing", "unknown", "reconciling"];

export default function PublishingDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const { session, can } = useSession();
  const [poll, setPoll] = React.useState(0);
  const cs = useApi<Cs>(`/changesets/${id}`, { pollMs: poll || undefined });
  const ctx = useApi<Ctx>(`/publishing/${id}/context`);
  const [remotePath, setRemotePath] = React.useState<string | null>(null);
  const remote = useApi<Remote>(remotePath);
  const [device, setDevice] = React.useState<"desktop" | "tablet" | "mobile">("desktop");
  const [tab, setTab] = React.useState<"preview" | "payload" | "diff">("preview");
  const [approveOpen, setApproveOpen] = React.useState<"approve" | "reject" | null>(null);
  const [comment, setComment] = React.useState("");
  const [restoreOpen, setRestoreOpen] = React.useState(false);
  const [unknownNote, setUnknownNote] = React.useState<string | null>(null);
  React.useEffect(() => {
    const c = cs.data;
    const cmd = c?.commands[c.commands.length - 1];
    const pendingVerify = cmd?.state === "succeeded" && cmd.verification?.state !== "published_verified" && !cmd.verification?.problems?.length;
    setPoll(cmd && (ACTIVE.includes(cmd.state) || pendingVerify) ? 4000 : 0);
  }, [cs.data]);
  const reloadAll = () => { cs.reload(); ctx.reload(); };

  const preflight = useAction(async (key) => {
    const r = await api.post<{ blocked: boolean; checks: Check[] }>(`/changesets/${id}/preflight`, {}, key);
    toast.push({ tone: r.data.blocked ? "warning" : "success", title: r.data.blocked ? `Preflight có ${r.data.checks.filter((c) => c.status === "block").length} lỗi chặn` : "Preflight đạt: chờ duyệt" });
    reloadAll();
    return r;
  });
  const approve = useAction(async (key, decision: "approve" | "reject") => {
    const c = cs.data!;
    const r = await api.post<{ status: string; evaluation: { ok: boolean } }>("/approvals", { changeset_id: id, decision, expected_payload_hash: c.payload_hash, expected_version: c.version, comment: comment.trim() || undefined }, key);
    toast.push({ tone: "success", title: decision === "approve" ? (r.data.status === "approved" ? "Đã duyệt: đủ người duyệt" : "Đã ghi nhận duyệt, chờ thêm người") : "Đã từ chối changeset" });
    setApproveOpen(null);
    reloadAll();
    return r;
  });
  const execute = useAction(async (key) => {
    try {
      const r = await api.post<{ command_id: string; created: boolean; state: string }>("/commands", { changeset_id: id }, key);
      toast.push({ tone: "info", title: r.data.created ? "Đã gửi lệnh (202): đang thực thi" : `Lệnh đã có (${r.data.state}): không tạo lệnh thứ hai` });
      setUnknownNote(null);
      reloadAll();
      return r;
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "REMOTE_UNKNOWN") {
        setUnknownNote(err.message);
        reloadAll();
        return null;
      }
      throw e;
    }
  });
  const reconcile = useAction(async (key, cmdId: string) => {
    const r = await api.post(`/commands/${cmdId}/reconcile`, {}, key);
    toast.push({ tone: "info", title: "Đã yêu cầu đối soát (202)", detail: "Tìm bài theo marker và hash, không gửi lại mù" });
    reloadAll();
    return r;
  });
  const restore = useAction(async (key, reason: string) => {
    const r = await api.post<{ id: string; note: string }>(`/publishing/${id}/restore`, { reason }, key);
    toast.push({ tone: "success", title: "Đã tạo changeset khôi phục", detail: r.data.note });
    setRestoreOpen(false);
    router.push(`/publishing/${r.data.id}`);
    return r;
  });

  return (
    <div className="space-y-5">
      <ApiState state={cs}>
        {(c) => {
          const cx = ctx.data;
          const cmd = c.commands[c.commands.length - 1] ?? null;
          const checks = c.preflight?.checks ?? [];
          const blockers = checks.filter((x) => x.status === "block");
          const remoteConflict = Boolean(remote.data?.conflict) || checks.some((x) => x.key === "remote_revision" && x.status === "block");
          const isUnknown = cmd && ["unknown", "reconciling"].includes(cmd.state);
          const verified = cmd?.verification?.state === "published_verified";
          const mine = c.created_by === session?.user.id;
          const execReason = !can("publish.execute") ? "Cần vai trò Publisher" : isUnknown ? "Lệnh trước chưa rõ kết quả: đang đối soát, khoá gửi lại" : cmd && ["queued", "executing"].includes(cmd.state) ? "Lệnh đang chạy" : verified || c.status === "succeeded" ? "Đã thực thi" : blockers.length ? "Preflight còn lỗi chặn" : remoteConflict ? "Bản remote đã đổi: đối chiếu và gộp trước" : c.status !== "approved" ? `Changeset đang ${c.status}: cần duyệt bản hiện tại` : null;
          const approveReason = !can("publish.approve") ? "Cần quyền duyệt xuất bản (SEO Lead/Owner)" : c.status !== "awaiting_approval" ? (c.status === "draft" || c.status === "preflight_failed" ? "Chạy preflight đạt trước" : `Changeset đang ${c.status}`) : c.approval_requirement.forbidSelf && mine ? "Người tạo thay đổi rủi ro cao không tự duyệt" : !c.approval_requirement.roles.some((r) => session?.current?.roles.includes(r)) ? `Cần vai trò ${c.approval_requirement.roles.join(" hoặc ")}` : null;
          const steps = [
            { label: "Nháp", at: c.created_at, state: "done" as const, note: c.created_by_name },
            { label: "Preflight", at: c.preflight?.ran_at ?? null, state: !c.preflight ? "todo" : blockers.length ? "fail" : "done", note: !c.preflight ? "Chưa chạy" : blockers.length ? `${blockers.length} lỗi chặn` : "Đạt" },
            { label: "Duyệt", at: null, state: c.approval_evaluation.ok || ["approved", "queued", "executing", "succeeded", "unknown", "reconciling"].includes(c.status) ? "done" : c.status === "cancelled" ? "fail" : "todo", note: c.approval_evaluation.ok ? "Đủ người duyệt bản hiện tại" : `${c.approvals.filter((a) => a.matches_current && a.state === "approved").length}/${c.approval_requirement.approvers}` },
            { label: "Gửi CMS", at: cmd?.created_at ?? null, state: !cmd ? "todo" : isUnknown ? "warn" : cmd.state === "failed" || cmd.state === "manual_review" || cmd.state === "cancelled" ? "fail" : cmd.state === "succeeded" ? "done" : "active", note: !cmd ? "Chưa gửi" : isUnknown ? "Chưa rõ kết quả: đang đối soát" : cmd.state === "succeeded" ? "CMS đã nhận (chưa phải đã đăng)" : cmd.state },
            { label: "Đã xác minh", at: cmd?.verification?.verified_at ?? null, state: verified ? "done" : cmd?.verification?.problems?.length ? "fail" : "todo", note: verified ? "Đọc lại remote: nội dung, trạng thái, URL khớp" : cmd?.verification?.problems?.length ? cmd.verification.problems.join("; ") : "Chưa xác minh" }
          ];
          const attemptCols: Column<Attempt>[] = [
            { key: "no", header: "#", cell: (a) => a.attempt_no },
            { key: "kind", header: "Loại", cell: (a) => ({ execute: "Thực thi", reconcile: "Đối soát", verify: "Xác minh" } as Record<string, string>)[a.kind] ?? a.kind },
            { key: "outcome", header: "Kết quả", cell: (a) => <StatusBadge tone={["accepted", "found", "verified"].includes(a.outcome) ? "success" : a.outcome === "timeout_unknown" ? "warning" : a.outcome === "rate_limited" ? "pending" : "danger"}>{a.outcome === "accepted" ? "CMS nhận (chưa xác minh)" : a.outcome === "timeout_unknown" ? "Timeout: chưa rõ" : a.outcome}</StatusBadge> },
            { key: "remote", header: "Remote id", cell: (a) => a.remote_id ?? "N/A" },
            { key: "detail", header: "Chi tiết", cell: (a) => <span className="text-xs">{a.detail}</span> },
            { key: "at", header: "Lúc", cell: (a) => dateTime(a.finished_at) }
          ];
          return (
            <>
              <PageHeader
                title="Xuất bản CMS và kiểm tra"
                breadcrumb={[{ href: "/publishing", label: "Xuất bản CMS" }, { href: `/publishing/${id}`, label: c.title }]}
                badges={<><StateBadge state={c.status} /><StatusBadge tone={RISK_TONE[c.risk]}>Rủi ro {RISK_LABEL[c.risk] ?? c.risk} (server tính)</StatusBadge>{!c.hash_ok ? <StatusBadge tone="danger">Hash không khớp</StatusBadge> : null}</>}
                actions={<Link href="/publishing" className="text-sm font-semibold text-primary hover:underline">Quay lại danh sách</Link>}
              />
              <MetaBar meta={cs.meta} onRefresh={reloadAll} />
              <ProblemNotice error={preflight.error ?? execute.error ?? reconcile.error ?? remote.error} />
              {unknownNote || isUnknown ? <Notice tone="warning" title="Chưa xác định kết quả từ CMS">{unknownNote ?? "Timeout là chưa biết kết quả. Hệ thống đang đối soát theo marker và hash; không tạo bài lần hai."}</Notice> : null}
              {c.status === "manual_review" ? <Notice tone="danger" title="Cần người xem">{cmd?.last_error ?? "Đối soát không kết luận được hoặc bản remote bị sửa ngoài hệ thống."}</Notice> : null}

              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <Card bodyClassName="flex items-center gap-3 p-4"><UploadCloud className="h-8 w-8 text-primary" aria-hidden /><div className="min-w-0"><p className="text-xs text-muted">CMS đích</p><p className="font-bold text-navy">{cx?.connection ? `${cx.connection.provider === "wordpress" ? "WordPress" : cx.connection.provider}` : "Chưa kết nối CMS"}</p><p className="truncate text-xs text-muted">{cx?.site.domain} · {cx?.connection?.status ?? "N/A"}</p></div></Card>
                <Card bodyClassName="p-4"><p className="text-xs text-muted">{OP_LABEL[c.operation] ?? c.operation}</p><p className="font-bold text-navy">{cx?.content?.title ?? c.title}</p><p className="break-all text-xs text-muted">Slug: {String(c.after_payload.slug ?? cx?.content?.slug ?? "N/A")}</p>{cx?.revision?.is_approved ? <StatusBadge tone="success">Bản đã duyệt nội dung</StatusBadge> : cx?.revision ? <StatusBadge tone="warning">Revision chưa duyệt nội dung</StatusBadge> : null}</Card>
                <Card bodyClassName="p-4"><KeyValue items={[{ label: "Revision", value: cx?.revision ? `r${cx.revision.revision_no}` : "N/A" }, { label: "Remote id", value: cmd?.remote_id ?? cx?.cms_resource?.remote_id ?? "Chưa có" }, { label: "Cập nhật", value: dateTime(cmd?.updated_at ?? c.created_at) }]} /></Card>
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
                <div className="min-w-0 xl:col-span-7">
                  <Card bodyClassName="p-0">
                    <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-2">
                      <Tabs value={tab} onChange={setTab} tabs={[{ key: "preview", label: "Xem trước bài" }, { key: "payload", label: "Payload" }, { key: "diff", label: "Khác bản đang đăng" }]} />
                      {tab === "preview" ? <SegmentedControl label="Thiết bị xem trước" value={device} onChange={setDevice} options={[{ key: "desktop", label: <span className="inline-flex items-center gap-1"><Monitor className="h-3.5 w-3.5" />Desktop</span> }, { key: "tablet", label: <span className="inline-flex items-center gap-1"><Tablet className="h-3.5 w-3.5" />Tablet</span> }, { key: "mobile", label: <span className="inline-flex items-center gap-1"><Smartphone className="h-3.5 w-3.5" />Mobile</span> }]} /> : null}
                    </div>
                    <div className="p-4">
                      {tab === "preview" ? (
                        cx?.revision ? (
                          <div className="overflow-x-auto rounded-md border border-border bg-subtle/40 p-3">
                            <div className={cn("mx-auto rounded-md bg-surface p-5 shadow-card", device === "desktop" ? "w-full" : device === "tablet" ? "w-[768px] max-w-none" : "w-[390px] max-w-none")}>
                              <p className="text-xs text-muted">{cx.site.domain} › {String(c.after_payload.slug ?? "")}</p>
                              <h2 className="mt-1 text-2xl font-extrabold text-navy">{String(c.after_payload.title ?? cx.revision.title)}</h2>
                              <p className="mb-3 text-xs text-muted">Tác giả: {String(c.after_payload.author ?? "N/A")}</p>
                              <BodyView body={cx.revision.body} />
                            </div>
                          </div>
                        ) : <EmptyState title="Changeset không gắn nội dung bài" description="Xem payload để biết thay đổi." />
                      ) : tab === "payload" ? (
                        <div className="space-y-3">
                          <KeyValue items={[{ label: "Payload hash", value: <code className="break-all text-[11px]">{c.payload_hash}</code> }, { label: "Base remote hash", value: <code className="break-all text-[11px]">{c.base_remote_hash ?? "Không có (tạo mới)"}</code> }, { label: "Policy", value: c.policy_id ? `${c.policy_id} v${c.policy_version}` : "Không có policy hiệu lực" }, { label: "Phạm vi URL", value: <span className="break-all">{c.scope_urls.join(", ") || "N/A"}</span> }, { label: "Hết hạn", value: dateTime(c.expires_at) }]} />
                          <pre className="max-h-72 overflow-auto rounded-md bg-subtle p-3 text-xs">{JSON.stringify(c.after_payload, null, 2)}</pre>
                          {c.before_snapshot ? <><p className="text-xs font-semibold text-muted">Snapshot trước thay đổi</p><pre className="max-h-48 overflow-auto rounded-md bg-subtle p-3 text-xs">{JSON.stringify(c.before_snapshot, null, 2)}</pre></> : null}
                          {cx?.capabilities.length ? <p className="text-xs text-muted">Capability: {cx.capabilities.map((x) => `${x.capability} = ${x.status}`).join(" · ")}</p> : null}
                        </div>
                      ) : cx?.published_revision ? <BlockDiffList diff={cx.diff_from_published} emptyText="Giống bản đang đăng" /> : <p className="text-sm text-muted">Bài chưa có bản đăng: đây là lần xuất bản đầu.</p>}
                    </div>
                  </Card>
                </div>

                <div className="space-y-5 xl:col-span-5">
                  <Card title="Kiểm tra triển khai (preflight)" icon={<ShieldCheck className="h-5 w-5" />} actions={<Button size="sm" icon={<RefreshCw className="h-4 w-4" />} loading={preflight.pending} disabledReason={!c.can.preflight ? "Cần quyền tạo yêu cầu xuất bản" : ["queued", "executing", "succeeded", "unknown", "reconciling", "cancelled"].includes(c.status) ? `Changeset đang ${c.status}` : null} onClick={() => preflight.run()}>Kiểm tra</Button>}>
                    {checks.length ? (
                      <ul className="space-y-2">
                        {[...checks].sort((a, b) => ({ block: 0, warn: 1, pass: 2 })[a.status] - ({ block: 0, warn: 1, pass: 2 })[b.status]).map((x, i) => (
                          <li key={`${x.key}-${i}`} className={cn("flex items-start gap-2 rounded-md border px-3 py-2 text-sm", x.status === "block" ? "border-danger/40 bg-danger-soft/40" : x.status === "warn" ? "border-warning/40 bg-warning-soft/40" : "border-border")}>
                            {x.status === "pass" ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-label="Đạt" /> : x.status === "warn" ? <CircleDashed className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-label="Cảnh báo" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-label="Chặn" />}
                            <span className="min-w-0"><span className="font-semibold text-navy">{x.label}</span>{x.detail ? <span className="block break-words text-xs text-muted">{x.detail}</span> : null}</span>
                          </li>
                        ))}
                      </ul>
                    ) : <p className="text-sm text-muted">Chưa chạy preflight.</p>}
                    {c.preflight ? <p className="mt-2 text-xs text-muted">Chạy lúc {dateTime(c.preflight.ran_at)} · hết hiệu lực sau 24 giờ</p> : null}
                    <Notice tone="info" className="mt-3">Timeout là chưa biết kết quả; không tạo bài mới lần hai.</Notice>
                    {remote.data ? (
                      <div className={cn("mt-3 rounded-md border p-3 text-sm", remote.data.conflict ? "border-danger/40 bg-danger-soft/40" : "border-border")}>
                        <p className="font-semibold text-navy">{remote.data.conflict ? "Bản remote khác bản hệ thống ghi nhận" : remote.data.available ? "Bản remote khớp mốc" : "Chưa có bản remote"}</p>
                        <p className="text-xs text-muted">{remote.data.reason ?? (remote.data.remote_id ? `Remote ${remote.data.remote_id} · revision ${remote.data.remote_revision} (ghi nhận ${remote.data.recorded_revision ?? "N/A"}) · sửa bởi ${remote.data.modified_by} lúc ${dateTime(remote.data.modified_at)}` : "")}</p>
                      </div>
                    ) : null}
                    <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <Button icon={<GitCompare className="h-4 w-4" />} loading={remote.loading} onClick={() => (remotePath ? remote.reload() : setRemotePath(`/publishing/${id}/remote`))}>Đối chiếu phiên bản</Button>
                      <Button variant={isUnknown ? "primary" : "secondary"} icon={<RefreshCw className="h-4 w-4" />} loading={reconcile.pending} disabledReason={!can("publish.execute") ? "Cần vai trò Publisher" : !cmd ? "Chưa có lệnh" : cmd.state === "unknown" ? null : cmd.state === "reconciling" ? "Đang đối soát" : "Chỉ đối soát lệnh chưa rõ kết quả"} onClick={() => cmd && reconcile.run(cmd.id)}>Đối soát</Button>
                      <Button icon={<RotateCcw className="h-4 w-4" />} disabledReason={cx?.restore.available ? null : cx?.restore.reason ?? "Đang tải"} onClick={() => setRestoreOpen(true)}>Khôi phục</Button>
                    </div>
                    <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <Button variant="secondary" icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={approveReason} onClick={() => { setComment(""); setApproveOpen("approve"); }}>Duyệt / từ chối</Button>
                      <Button variant="primary" icon={<Send className="h-4 w-4" />} loading={execute.pending} disabledReason={execReason} onClick={() => execute.run()}>Xuất bản</Button>
                    </div>
                  </Card>
                  <Card title="Yêu cầu duyệt" subtitle="Duyệt gắn payload hash hiện tại">
                    <KeyValue items={[{ label: "Số người duyệt", value: c.approval_requirement.approvers }, { label: "Vai trò được duyệt", value: c.approval_requirement.roles.join(", ") }, { label: "Cấm tự duyệt", value: c.approval_requirement.forbidSelf ? "Có (rủi ro cao)" : "Không" }, { label: "Đánh giá", value: c.approval_evaluation.ok ? <StatusBadge tone="success">Đủ</StatusBadge> : <span className="text-xs text-warning">{c.approval_evaluation.problems.join("; ")}</span> }]} />
                    {c.approvals.length ? (
                      <ul className="mt-3 space-y-1.5 text-sm">
                        {c.approvals.map((a) => (
                          <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-2.5 py-1.5">
                            <span>{a.reviewer_name} <span className="text-xs text-muted">({a.reviewer_roles.join(", ")})</span></span>
                            <span className="flex items-center gap-1.5"><StateBadge state={a.state} />{a.matches_current ? <StatusBadge tone="success">Khớp hash hiện tại</StatusBadge> : <StatusBadge tone="danger">Bản hash khác</StatusBadge>}</span>
                          </li>
                        ))}
                      </ul>
                    ) : <p className="mt-2 text-sm text-muted">Chưa có ai duyệt.</p>}
                  </Card>
                  {cx?.schedule ? <Card title="Lịch"><KeyValue items={[{ label: "Giờ địa phương", value: `${cx.schedule.local_datetime.replace("T", " ")} ${cx.schedule.timezone}` }, { label: "UTC", value: cx.schedule.utc_at }, { label: "Trạng thái lịch", value: <StateBadge state={cx.schedule.state} /> }]} /></Card> : null}
                  {cx?.assets.length ? <Card title="Media trong bài"><ul className="space-y-1 text-sm">{cx.assets.map((a) => <li key={a.id} className="flex justify-between gap-2"><span className="break-all">{a.filename}</span>{a.ok ? <StatusBadge tone="success">Đủ quyền</StatusBadge> : <StatusBadge tone="danger">Chặn: {a.rights_status}</StatusBadge>}</li>)}</ul></Card> : null}
                </div>
              </div>

              <Card title="Tiến trình xuất bản">
                <ol className="grid grid-cols-1 gap-3 md:grid-cols-5">
                  {steps.map((s, i) => (
                    <li key={s.label} className="flex items-start gap-2 md:flex-col md:items-center md:text-center">
                      <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2", s.state === "done" ? "border-success bg-success text-white" : s.state === "fail" ? "border-danger bg-danger-soft text-danger" : s.state === "warn" ? "border-warning bg-warning-soft text-warning" : s.state === "active" ? "border-primary text-primary" : "border-border-strong text-muted")} aria-hidden>{s.state === "done" ? <CheckCircle2 className="h-4 w-4" /> : s.state === "fail" ? <XCircle className="h-4 w-4" /> : i + 1}</span>
                      <span><span className={cn("block text-sm font-semibold", s.state === "fail" ? "text-danger" : "text-navy")}>{s.label}</span><span className="block text-xs text-muted">{s.at ? dateTime(s.at) : ""}</span><span className="block text-xs text-muted">{s.note}</span></span>
                    </li>
                  ))}
                </ol>
              </Card>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                <Card title="Lệnh và các lần thử" subtitle={cmd ? `Idempotency key ${cmd.idempotency_key.slice(0, 40)}… · marker ${cmd.remote_marker}` : undefined}>
                  {cmd ? (
                    <div className="space-y-3">
                      <div className="flex flex-wrap gap-2"><StateBadge state={cmd.state} /><span className="text-xs text-muted">Lần thử {cmd.attempts}/{cmd.max_attempts}</span>{cmd.last_error ? <span className="text-xs text-danger">{cmd.last_error}</span> : null}</div>
                      {cmd.verification ? <KeyValue items={[{ label: "Xác minh", value: cmd.verification.state === "published_verified" ? <StateBadge state="published_verified" /> : <span className="text-warning">{cmd.verification.problems?.join("; ") || cmd.verification.state}</span> }, { label: "HTTP", value: cmd.verification.http_status ?? "N/A" }, { label: "Hash remote khớp", value: cmd.verification.remote_hash_match === undefined ? "N/A" : cmd.verification.remote_hash_match ? "Có" : "Không" }, { label: "URL khớp", value: cmd.verification.url_match === undefined ? "N/A" : cmd.verification.url_match ? "Có" : "Không" }, { label: "Lúc", value: dateTime(cmd.verification.verified_at) }]} /> : cmd.state === "succeeded" ? <p className="text-sm text-muted">CMS đã nhận; đang chờ bước xác minh đọc lại remote.</p> : null}
                      <DataTable columns={attemptCols} rows={c.attempts} rowKey={(a) => a.id} dense caption="Các lần thử" />
                    </div>
                  ) : <p className="text-sm text-muted">Chưa gửi lệnh tới CMS.</p>}
                </Card>
                <Card title="Audit">
                  {c.audit.length ? <AuditTimeline items={[...c.audit].reverse().map((a) => ({ at: dateTime(a.occurred_at), title: a.summary, actor: `${a.actor_name}${a.actor_type !== "user" ? ` (${a.actor_type})` : ""}`, tone: a.action.includes("reject") || a.action.includes("cancel") ? "danger" : a.action.includes("verified") || a.action.includes("approve") ? "success" : undefined }))} /> : <p className="text-sm text-muted">Chưa có sự kiện.</p>}
                  {cx?.restores.length ? <p className="mt-3 text-xs text-muted">Changeset khôi phục: {cx.restores.map((r) => <Link key={r.id} href={`/publishing/${r.id}`} className="mr-2 text-primary hover:underline">{r.id}</Link>)}</p> : null}
                  {cx?.restore_of ? <p className="mt-1 text-xs text-muted">Khôi phục từ <Link href={`/publishing/${cx.restore_of}`} className="text-primary hover:underline">{cx.restore_of}</Link></p> : null}
                </Card>
              </div>

              <Modal open={Boolean(approveOpen)} onClose={() => setApproveOpen(null)} size="lg" title="Duyệt changeset theo hash" footer={<>
                <Button onClick={() => setApproveOpen(null)}>Huỷ</Button>
                <Button variant="danger" loading={approve.pending} disabledReason={comment.trim().length < 5 ? "Ghi lý do từ chối (ít nhất 5 ký tự)" : null} onClick={() => approve.run("reject")}>Từ chối</Button>
                <Button variant="primary" loading={approve.pending} disabledReason={blockers.length ? "Preflight còn lỗi chặn" : approveReason} onClick={() => approve.run("approve")}>Duyệt bản này</Button>
              </>}>
                <div className="space-y-3 text-sm">
                  <ProblemNotice error={approve.error} />
                  <KeyValue items={[
                    { label: "Đối tượng", value: `${OP_LABEL[c.operation] ?? c.operation}: ${cx?.content?.title ?? c.title}` },
                    { label: "Phạm vi", value: <span className="break-all">{c.scope_urls.join(", ")}</span> },
                    { label: "Hash đang duyệt", value: <code className="break-all text-[11px]">{c.payload_hash}</code> },
                    { label: "Phiên bản changeset", value: `v${c.version}` },
                    { label: "Lỗi chặn", value: blockers.length ? blockers.map((b) => b.label).join(", ") : "Không có" }
                  ]} />
                  <div><p className="mb-1 text-xs font-semibold text-muted">Khác biệt so với bản đang đăng</p>{cx?.published_revision ? <BlockDiffList diff={cx.diff_from_published} emptyText="Giống bản đang đăng" /> : <p className="text-xs text-muted">Bài mới: toàn bộ nội dung revision {cx?.revision?.revision_no ?? "N/A"} sẽ được đăng.</p>}</div>
                  <Notice tone="warning" title="Hệ quả">Duyệt gắn đúng hash trên; mọi thay đổi nội dung hoặc phạm vi sau đó làm approval mất hiệu lực. Sau khi đủ người duyệt, Publisher mới gửi lệnh; bài chỉ là "đã đăng" khi xác minh thành công.</Notice>
                  <Field label="Nhận xét" htmlFor="ap-cmt"><Textarea id="ap-cmt" rows={2} value={comment} onChange={(e) => setComment(e.target.value)} /></Field>
                </div>
              </Modal>
              <ConfirmDialog open={restoreOpen} onClose={() => setRestoreOpen(false)} onConfirm={(reason) => restore.run(reason)} title="Tạo changeset khôi phục" tone="warning" confirmLabel="Tạo changeset khôi phục" requireReason loading={restore.pending} description={`Tạo changeset mới đưa bài về revision ${cx?.restore.revision_no ?? "trước"}. Hệ thống đọc remote hiện tại trước; nếu bản trên CMS đã bị sửa sau lần đăng thì dừng và yêu cầu gộp. Khôi phục nội dung không bảo đảm khôi phục thứ hạng hay traffic.`}>
                <ProblemNotice error={restore.error} />
              </ConfirmDialog>
            </>
          );
        }}
      </ApiState>
    </div>
  );
}
