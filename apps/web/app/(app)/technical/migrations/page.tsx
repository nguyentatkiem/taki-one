"use client";
/**
 * S28 Redirect và chuyển đổi website (/technical/migrations, docs/spec/ui/SEO_28.jpg; playbook P07).
 * Kế hoạch (kind, backup, staging, owner, lịch), bảng redirect kiểm tra loop/chain/conflict/đích lỗi (mô phỏng dry-run),
 * nhập CSV mapping, duyệt đợt tạo changeset redirect.patch (risk do server tính; diện rộng/domain cần hai người duyệt
 * khi bật two_person_rule). Rollback là changeset mới; không hứa SERP quay về.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, ArrowRight, BarChart3, CheckCircle2, Circle, Database, FileUp, Pencil, Play, Plus, RotateCcw, ShieldCheck, Upload } from "lucide-react";
import { Button, Card, ConfirmDialog, DataTable, Drawer, EmptyState, Field, Input, KeyValue, Notice, SegmentedControl, Select, StateBadge, StatusBadge, Textarea, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ChangesetNotice, RiskBadge, SiteSelect, useSiteParam } from "@/components/g4-shared";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { dateTime, number, percent } from "@/lib/format";

interface PlanItem { id: string; name: string; kind: string; status: string; risk: string; owner_name: string | null; scheduled_at: string | null; updated_at: string; rules: number; check_counts: Record<string, number>; version: number }
interface List { items: PlanItem[]; kinds: string[]; can: { manage: boolean; changeset: boolean } }
interface Rule { id: string; source: string; target: string; source_path: string; target_path: string | null; status_code: number; traffic_28d: number | null; backlinks: number | null; check_status: string; check_detail: string | null; live_check: { check_status: string; check_detail: string } | null }
interface Detail {
  plan: { id: string; name: string; kind: string; status: string; backup_ref: string | null; staging_url: string | null; owner_user_id: string | null; owner_name: string | null; scheduled_at: string | null; target_host: string | null; version: number; created_by_name: string; updated_at: string; rollout: { completed_at?: string; note?: string } | null };
  rules: Rule[];
  analysis: { loops: string[][]; chains: { start: string; hops: string[] }[]; conflicts: string[]; target_errors: { source: string; target: string; reason: string }[]; not_in_inventory: string[]; stats: { rules: number; ok: number; longest_chain: number; avg_hops: number | null; permanent_share: number | null }; ok: boolean };
  validation: { ran_at: string; ok: boolean; current: boolean; loops: string[][]; chains: { start: string; hops: string[] }[]; conflicts: string[]; target_errors: { source: string; target: string; reason: string }[]; warnings?: string[] } | null;
  stages: { key: string; label: string; detail: string; done: boolean }[];
  risk: string; sitewide: boolean; approval_requirement: { approvers: number; roles: string[]; forbidSelf: boolean }; two_person_rule: boolean; blockers: string[];
  changesets: { id: string; operation: string; title: string; risk: string; status: string; created_at: string; payload_hash: string; rollback_of: string | null }[];
  staging_checks: { available: boolean; reason: string };
  members: { id: string; name: string; roles: string[] }[];
  notes: string[];
  can: { manage: boolean; changeset: boolean };
}
const KIND_LABEL: Record<string, string> = { redirect_batch: "Đợt redirect", domain_move: "Đổi domain", url_restructure: "Tái cấu trúc URL", https: "Chuyển HTTPS", cms_change: "Đổi CMS" };
const PLAN_STATUS: Record<string, string> = { draft: "Nháp", validated: "Đã mô phỏng", approved: "Đã duyệt", staging: "Đang staging", rolling_out: "Đang triển khai", completed: "Hoàn tất", rolled_back: "Đã rollback" };
const CHECK: Record<string, { tone: "success" | "warning" | "danger" | "neutral"; label: string }> = { ok: { tone: "success", label: "Hợp lệ" }, chain: { tone: "warning", label: "Chuỗi" }, loop: { tone: "danger", label: "Vòng lặp" }, conflict: { tone: "danger", label: "Xung đột" }, target_error: { tone: "danger", label: "Đích lỗi" }, unchecked: { tone: "neutral", label: "Chưa kiểm" } };
const short = (u: string) => u.replace(/^https?:\/\/[^/]+/, "") || "/";

export default function MigrationsPage() {
  const { state, setState, siteId, sites, qsSite } = useSiteParam({ plan: "" });
  const list = useApi<List>(`/migrations?${qsSite}`);
  const planId = state.plan || list.data?.items[0]?.id || "";
  const detail = useApi<Detail>(planId ? `/migrations/${encodeURIComponent(planId)}` : null);
  const [createOpen, setCreateOpen] = React.useState(false);
  return (
    <div className="space-y-5">
      <PageHeader
        title="Redirect và chuyển đổi website"
        subtitle="Lập mapping URL, mô phỏng migration và phục hồi cấu hình."
        actions={
          <>
            <SiteSelect value={siteId} sites={sites} onChange={(id) => setState({ site: id, plan: null })} />
            {list.data?.items.length ? (
              <label className="text-sm"><span className="sr-only">Kế hoạch</span>
                <Select aria-label="Chọn kế hoạch migration" value={planId} onChange={(e) => setState({ plan: e.target.value })} className="h-10 min-w-[240px]">
                  {list.data.items.map((p) => <option key={p.id} value={p.id}>{p.name} ({PLAN_STATUS[p.status] ?? p.status})</option>)}
                </Select>
              </label>
            ) : null}
            <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setCreateOpen(true)} disabledReason={list.data?.can.manage ? null : "Cần quyền quản lý migration"}>Tạo kế hoạch</Button>
          </>
        }
      />
      <MetaBar meta={detail.meta ?? list.meta} onRefresh={() => { list.reload(); detail.reload(); }} label="Mô phỏng gần nhất" />
      <ApiState state={list}>
        {(l) => l.items.length ? (
          planId ? <ApiState state={detail}>{(d) => <PlanView d={d} onChanged={() => { detail.reload(); list.reload(); }} />}</ApiState> : null
        ) : <EmptyState title="Chưa có kế hoạch migration" description="Tạo kế hoạch: inventory, mapping, staging, backup, owner và lịch triển khai." action={<Button variant="primary" onClick={() => setCreateOpen(true)} disabledReason={l.can.manage ? null : "Cần quyền quản lý migration"}>Tạo kế hoạch</Button>} />}
      </ApiState>
      <PlanForm open={createOpen} onClose={() => setCreateOpen(false)} siteId={siteId} members={detail.data?.members ?? []} onSaved={(id) => { setCreateOpen(false); list.reload(); setState({ plan: id }); }} />
    </div>
  );
}

function PlanView({ d, onChanged }: { d: Detail; onChanged: () => void }) {
  const toast = useToast();
  const [importOpen, setImportOpen] = React.useState(false);
  const [editOpen, setEditOpen] = React.useState(false);
  const [confirmBatch, setConfirmBatch] = React.useState(false);
  const [rollbackOf, setRollbackOf] = React.useState<string | null>(null);
  const [created, setCreated] = React.useState<{ changeset_id: string; risk: string; status: string; approval_requirement?: { approvers: number; roles: string[]; forbidSelf: boolean }; note: string } | null>(null);
  const manageDenied = d.can.manage ? null : "Cần quyền quản lý migration";
  const finished = ["completed", "rolled_back"].includes(d.plan.status);
  const validate = useAction(async (key: string) => {
    const r = await api.post<{ ok: boolean; loops: string[][]; chains: unknown[]; conflicts: string[]; target_errors: unknown[] }>(`/migrations/${d.plan.id}/validate`, { expected_version: d.plan.version }, key);
    toast.push({ tone: r.data.ok ? "success" : "warning", title: r.data.ok ? "Mô phỏng đạt" : `Mô phỏng: ${r.data.loops.length} vòng lặp, ${r.data.conflicts.length} xung đột, ${r.data.target_errors.length} đích lỗi`, detail: "Dry-run, không ghi website" });
    onChanged();
    return r;
  });
  const batch = useAction(async (key: string) => {
    const r = await api.post<NonNullable<typeof created>>(`/migrations/${d.plan.id}/changeset`, { expected_version: d.plan.version }, key);
    setCreated(r.data);
    setConfirmBatch(false);
    onChanged();
    return r;
  });
  const rollback = useAction(async (key: string, changesetId: string, reason: string) => {
    const r = await api.post<NonNullable<typeof created>>(`/migrations/${d.plan.id}/rollback`, { expected_version: d.plan.version, changeset_id: changesetId, reason }, key);
    setCreated(r.data);
    setRollbackOf(null);
    onChanged();
    return r;
  });
  const issues = [
    ...d.analysis.loops.map((l) => ({ kind: "Vòng lặp redirect", detail: l.map(short).join(" → "), tone: "danger" as const })),
    ...d.analysis.conflicts.map((c) => ({ kind: "Xung đột nguồn", detail: `${short(c)} trỏ tới nhiều đích`, tone: "danger" as const })),
    ...d.analysis.target_errors.map((t) => ({ kind: "Đích lỗi", detail: `${short(t.source)} → ${short(t.target)}: ${t.reason}`, tone: "danger" as const })),
    ...d.analysis.chains.map((c) => ({ kind: "Chuỗi redirect", detail: [c.start, ...c.hops].map(short).join(" → "), tone: "warning" as const }))
  ];
  const columns: Column<Rule>[] = [
    { key: "src", header: "URL hiện tại (cũ)", cell: (r) => <span className="break-all text-sm">{r.source_path}</span> },
    { key: "arrow", header: <span className="sr-only">tới</span>, cell: () => <ArrowRight className="h-4 w-4 text-muted" aria-hidden /> },
    { key: "tgt", header: "URL mới", cell: (r) => <span className="break-all text-sm">{r.status_code === 410 ? "410 (đã xoá)" : r.target_path}</span> },
    { key: "code", header: "Loại", align: "center", cell: (r) => <StatusBadge tone="info">{r.status_code}</StatusBadge> },
    { key: "traffic", header: "Traffic 28 ngày", align: "right", cell: (r) => r.traffic_28d === null ? <span className="text-muted" title="Chưa có dữ liệu, không phải 0">N/A</span> : number(r.traffic_28d), hideable: true },
    { key: "bl", header: "Backlink", align: "right", cell: (r) => r.backlinks === null ? <span className="text-muted" title="Chưa có dữ liệu, không phải 0">N/A</span> : number(r.backlinks), hideable: true },
    { key: "check", header: "Kiểm tra", cell: (r) => { const c = r.live_check ?? { check_status: r.check_status, check_detail: r.check_detail ?? "" }; const t = CHECK[c.check_status] ?? CHECK.unchecked; return <span title={c.check_detail ?? undefined}><StatusBadge tone={t.tone}>{t.label}</StatusBadge>{r.check_status !== c.check_status ? <span className="block text-xs text-muted">Đã lưu: {CHECK[r.check_status]?.label ?? r.check_status}</span> : null}</span>; } }
  ];
  const mainCs = d.changesets.filter((c) => !c.rollback_of);
  return (
    <div className="space-y-5">
      <ol className="grid grid-cols-1 gap-2 sm:grid-cols-5" aria-label="Các bước migration">
        {d.stages.map((s, i) => (
          <li key={s.key} className={`flex items-center gap-3 rounded-lg border p-3 ${s.done ? "border-success/40 bg-success-soft/40" : "border-border bg-surface"}`}>
            {s.done ? <CheckCircle2 className="h-5 w-5 shrink-0 text-success" aria-label="Đã xong" /> : <Circle className="h-5 w-5 shrink-0 text-muted" aria-label="Chưa xong" />}
            <span className="min-w-0"><span className="block text-sm font-semibold text-navy">{i + 1}. {s.label}</span><span className="block text-xs text-muted">{s.detail}</span></span>
          </li>
        ))}
      </ol>
      <Notice tone="danger" title="Thay đổi rủi ro cao">Redirect, canonical, robots và đổi domain cần mô phỏng, kiểm tra kỹ và duyệt cấp cao trước khi áp dụng. {d.notes[1]}</Notice>
      {created ? <ChangesetNotice result={created} onClose={() => setCreated(null)} /> : null}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        <div className="space-y-5 xl:col-span-2">
          <Card title="Migration Planner" subtitle={`${KIND_LABEL[d.plan.kind] ?? d.plan.kind} · v${d.plan.version} · tạo bởi ${d.plan.created_by_name}`} actions={<Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEditOpen(true)} disabledReason={manageDenied ?? (finished ? "Kế hoạch đã kết thúc" : null)}>Sửa</Button>}>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <KeyValue items={[
                { label: "Trạng thái", value: <StateBadge state={d.plan.status} label={PLAN_STATUS[d.plan.status]} /> },
                { label: "Owner", value: d.plan.owner_name ?? <span className="text-warning">Chưa giao</span> },
                { label: "Lịch triển khai", value: d.plan.scheduled_at ? dateTime(d.plan.scheduled_at) : <span className="text-warning">Chưa đặt</span> },
                { label: "Host đích", value: d.plan.target_host ?? "Cùng domain" }
              ]} />
              <KeyValue items={[
                { label: "Rủi ro (server tính)", value: <RiskBadge risk={d.risk} /> },
                { label: "Phạm vi", value: d.sitewide ? "Toàn site" : `${d.rules.length} quy tắc` },
                { label: "Người duyệt", value: `${d.approval_requirement.approvers} (${d.approval_requirement.roles.join(", ")})${d.approval_requirement.forbidSelf ? ", khác người tạo" : ""}` },
                { label: "Hai người duyệt", value: d.two_person_rule ? "Bật cho thay đổi nghiêm trọng" : "Tắt" }
              ]} />
            </div>
          </Card>
          <Card title={`Mapping URL (${d.rules.length} quy tắc)`} subtitle={d.validation ? `Mô phỏng ${dateTime(d.validation.ran_at)}${d.validation.current ? "" : " · mapping đã đổi, cần mô phỏng lại"}` : "Chưa mô phỏng"}
            actions={
              <span className="flex flex-wrap gap-2">
                <Button size="sm" icon={<FileUp className="h-3.5 w-3.5" />} onClick={() => setImportOpen(true)} disabledReason={manageDenied ?? (finished ? "Kế hoạch đã kết thúc" : null)}>Nhập map</Button>
                <Button size="sm" icon={<Play className="h-3.5 w-3.5" />} loading={validate.pending} onClick={() => void validate.run()} disabledReason={manageDenied ?? (d.rules.length ? null : "Chưa có quy tắc")}>Mô phỏng</Button>
                <Button size="sm" variant="primary" icon={<ShieldCheck className="h-3.5 w-3.5" />} onClick={() => setConfirmBatch(true)} disabledReason={!d.can.changeset ? "Cần quyền migration và tạo changeset" : d.blockers[0] ?? null}>Duyệt đợt</Button>
              </span>
            }>
            <DataTable<Rule>
              caption="Bảng redirect"
              rows={d.rules}
              rowKey={(r) => r.id}
              columns={columns}
              dense
              mobileCard={(r) => {
                const c = r.live_check ?? { check_status: r.check_status, check_detail: r.check_detail ?? "" };
                return (
                  <div className="space-y-1 text-sm">
                    <p className="break-all">{r.source_path} → {r.status_code === 410 ? "410" : r.target_path}</p>
                    <p className="flex items-center gap-2"><StatusBadge tone="info">{r.status_code}</StatusBadge><StatusBadge tone={(CHECK[c.check_status] ?? CHECK.unchecked).tone}>{(CHECK[c.check_status] ?? CHECK.unchecked).label}</StatusBadge></p>
                    {c.check_detail ? <p className="text-xs text-muted">{c.check_detail}</p> : null}
                  </div>
                );
              }}
              empty={<EmptyState title="Chưa có mapping" description="Nhập CSV source,target,status_code[,traffic_28d,backlinks]." />}
              footer={{ total: d.rules.length, source: "redirect_rules · traffic/backlink N/A = chưa có dữ liệu" }}
            />
          </Card>
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <Card title="Chuỗi redirect" subtitle="Nên trỏ thẳng tới đích cuối">
              {d.analysis.chains.length ? (
                <ul className="space-y-3">
                  {d.analysis.chains.map((c) => (
                    <li key={c.start} className="flex flex-wrap items-center gap-1 text-xs">
                      {[c.start, ...c.hops].map((u, i, arr) => (
                        <React.Fragment key={`${u}${i}`}>
                          <span className={`rounded-full px-2 py-1 ${i === arr.length - 1 ? "bg-success-soft text-success" : "bg-primary-soft text-primary"}`}>{short(u)}</span>
                          {i < arr.length - 1 ? <ArrowRight className="h-3.5 w-3.5 text-muted" aria-hidden /> : null}
                        </React.Fragment>
                      ))}
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-muted">Không có chuỗi nhiều bước.</p>}
              <div className="mt-3 grid grid-cols-3 gap-2 text-center text-xs">
                <div className="rounded-md border border-border p-2"><p className="text-muted">Độ dài TB</p><p className="text-base font-bold text-navy">{d.analysis.stats.avg_hops === null ? "N/A" : `${d.analysis.stats.avg_hops.toLocaleString("vi-VN")} bước`}</p></div>
                <div className="rounded-md border border-border p-2"><p className="text-muted">Dài nhất</p><p className="text-base font-bold text-navy">{d.analysis.stats.longest_chain} bước</p></div>
                <div className="rounded-md border border-border p-2"><p className="text-muted">Vĩnh viễn (301/308)</p><p className="text-base font-bold text-navy">{percent(d.analysis.stats.permanent_share)}</p></div>
              </div>
            </Card>
            <Card title={`Vấn đề phát hiện (${issues.length})`} subtitle="Theo mô phỏng trên mapping hiện tại">
              {issues.length ? (
                <ul className="space-y-2">
                  {issues.map((x, i) => (
                    <li key={i} className={`rounded-md border p-2 text-sm ${x.tone === "danger" ? "border-danger/30 bg-danger-soft/40" : "border-warning/30 bg-warning-soft/40"}`}>
                      <span className={`font-semibold ${x.tone === "danger" ? "text-danger" : "text-warning"}`}>{x.kind}</span>
                      <span className="block break-all text-xs">{x.detail}</span>
                    </li>
                  ))}
                </ul>
              ) : <Notice tone="success">Không phát hiện vòng lặp, xung đột hay đích lỗi.</Notice>}
              {d.analysis.not_in_inventory.length ? <p className="mt-2 text-xs text-muted">Đích chưa có trong inventory (cần crawl xác minh): {d.analysis.not_in_inventory.map(short).join(", ")}</p> : null}
            </Card>
          </div>
        </div>
        <div className="space-y-5">
          <Card title="Kiểm tra trên staging" subtitle={d.plan.staging_url ?? "Chưa khai báo staging"}>
            <Notice tone={d.staging_checks.available ? "success" : "info"}>{d.staging_checks.reason}</Notice>
            <ul className="mt-2 list-inside list-disc text-xs text-muted">
              <li>Redirect 301/308 về đúng đích, 1 bước</li><li>Canonical, hreflang, sitemap của URL mới</li><li>Robots.txt không chặn nhầm</li><li>Mã phản hồi 4xx/5xx sau chuyển</li>
            </ul>
          </Card>
          <Card title="Bản sao lưu cấu hình" icon={<Database className="h-5 w-5 text-primary" aria-hidden />}>
            {d.plan.backup_ref ? <p className="text-sm">Backup <strong>{d.plan.backup_ref}</strong> (redirect, canonical, robots, sitemap). Rollback dùng backup này qua changeset mới.</p> : <Notice tone="danger" title="Chưa có backup">Không thể duyệt đợt khi thiếu bản sao lưu cấu hình.</Notice>}
          </Card>
          <Card title="Hành động triển khai">
            <Button className="w-full" variant="secondary" icon={<Upload className="h-4 w-4" />} disabledReason={mainCs[0] ? `Áp dụng qua gateway tại changeset ${mainCs[0].id} (${mainCs[0].status})` : `Chưa thể thực hiện: ${d.blockers[0] ?? "cần duyệt đợt"}`}>Áp dụng đợt</Button>
            {d.blockers.length ? <ul className="mt-2 space-y-1 text-xs text-danger">{d.blockers.map((b) => <li key={b} className="flex gap-1"><AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />{b}</li>)}</ul> : null}
            <Link href="/technical/indexing" className="mt-3 inline-flex h-10 w-full items-center justify-center gap-2 rounded-md bg-primary text-sm font-semibold text-white hover:bg-primary-strong"><BarChart3 className="h-4 w-4" aria-hidden />Theo dõi hậu chuyển (index)</Link>
            <p className="mt-2 text-xs text-muted">Theo dõi lỗi 4xx/5xx, index observation và traffic URL cũ/mới trong cửa sổ đủ dài. {d.notes[1]}</p>
          </Card>
          <Card title="Changeset của kế hoạch">
            {d.changesets.length ? (
              <ul className="space-y-2 text-sm">
                {d.changesets.map((c) => (
                  <li key={c.id} className="rounded-md border border-border p-2">
                    <Link href={`/publishing/${c.id}`} className="font-medium text-primary hover:underline">{c.title}</Link>
                    <span className="mt-1 flex flex-wrap items-center gap-1"><StateBadge state={c.status} /><RiskBadge risk={c.risk} />{c.rollback_of ? <StatusBadge tone="neutral">Rollback của {c.rollback_of}</StatusBadge> : null}</span>
                    <span className="block text-xs text-muted">{dateTime(c.created_at)} · hash {c.payload_hash.slice(0, 19)}…</span>
                    {!c.rollback_of ? <Button size="sm" variant="ghost" className="mt-1" icon={<RotateCcw className="h-3.5 w-3.5" />} onClick={() => setRollbackOf(c.id)} disabledReason={!d.can.changeset ? "Cần quyền migration và tạo changeset" : d.plan.backup_ref ? null : "Không có backup để khôi phục"}>Tạo rollback</Button> : null}
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted">Chưa tạo changeset.</p>}
          </Card>
        </div>
      </div>
      <ImportDrawer open={importOpen} onClose={() => setImportOpen(false)} d={d} onDone={() => { setImportOpen(false); onChanged(); }} />
      <PlanForm open={editOpen} onClose={() => setEditOpen(false)} siteId="" members={d.members} edit={d} onSaved={() => { setEditOpen(false); onChanged(); }} />
      <ConfirmDialog open={confirmBatch} onClose={() => setConfirmBatch(false)} tone="warning" title="Duyệt đợt redirect" confirmLabel="Tạo changeset" loading={batch.pending}
        description={<>Tạo changeset <strong>redirect.patch</strong> cho {d.rules.length} quy tắc ({d.sitewide ? "toàn site" : "theo danh sách"}), rủi ro <strong>{d.risk}</strong>. Cần {d.approval_requirement.approvers} người duyệt khác người tạo. Chưa có gì áp dụng lên website cho tới khi gateway thực thi.</>}
        onConfirm={() => void batch.run()}>
        {batch.error ? <Notice tone="danger" className="mt-3" title={batch.error.message}>Mã {batch.error.code}</Notice> : null}
      </ConfirmDialog>
      <ConfirmDialog open={Boolean(rollbackOf)} onClose={() => setRollbackOf(null)} tone="danger" title="Tạo changeset rollback" confirmLabel="Tạo rollback" requireReason loading={rollback.pending}
        description={<>Rollback là một changeset mới dựa trên backup {d.plan.backup_ref}, cũng cần duyệt như thay đổi rủi ro cao. Không bảo đảm thứ hạng hay traffic quay về như trước.</>}
        onConfirm={(reason) => { if (rollbackOf) void rollback.run(rollbackOf, reason); }} />
    </div>
  );
}

function ImportDrawer({ open, onClose, d, onDone }: { open: boolean; onClose: () => void; d: Detail; onDone: () => void }) {
  const toast = useToast();
  const [csv, setCsv] = React.useState("");
  const [mode, setMode] = React.useState<"append" | "replace">("append");
  const [err, setErr] = React.useState<ApiError | null>(null);
  React.useEffect(() => { if (open) { setCsv("source,target,status_code,traffic_28d,backlinks\n"); setErr(null); } }, [open]);
  const submit = useAction(async (key: string) => {
    setErr(null);
    try {
      const r = await api.post<{ imported: number; total: number }>(`/migrations/${d.plan.id}/rules/import`, { expected_version: d.plan.version, csv, mode }, key);
      toast.push({ tone: "success", title: `Đã nhập ${r.data.imported} quy tắc (tổng ${r.data.total})`, detail: "Cần mô phỏng lại" });
      onDone();
      return r;
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });
  const lines = csv.split(/\r?\n/).filter((l) => l.trim() && !/^source/i.test(l.trim())).length;
  return (
    <Drawer open={open} onClose={onClose} title="Nhập mapping redirect (CSV)" width={600}
      footer={<><Button onClick={onClose}>Đóng</Button><Button variant="primary" loading={submit.pending} disabledReason={lines ? null : "Chưa có dòng mapping"} onClick={() => void submit.run()}>Nhập {lines} dòng</Button></>}>
      <div className="space-y-3 text-sm">
        <SegmentedControl label="Cách nhập" value={mode} onChange={setMode} options={[{ key: "append", label: "Bổ sung" }, { key: "replace", label: "Thay toàn bộ" }]} />
        <Field label="Nội dung CSV" htmlFor="imp-csv" required hint="Cột: source,target,status_code(301|302|307|308|410),traffic_28d,backlinks. Đường dẫn tương đối hoặc URL trong phạm vi website.">
          <Textarea id="imp-csv" rows={12} className="font-mono text-xs" value={csv} onChange={(e) => setCsv(e.target.value)} spellCheck={false} />
        </Field>
        <Field label="Hoặc chọn tệp .csv" htmlFor="imp-file"><Input id="imp-file" type="file" accept=".csv,text/csv" onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then(setCsv); }} /></Field>
        <Notice tone="info">Một dòng lỗi (URL ngoài phạm vi, mã không hỗ trợ, số không hợp lệ) sẽ chặn cả lần nhập. Sau khi nhập cần mô phỏng lại; không có gì ghi lên website.</Notice>
        {err ? (
          <Notice tone="danger" title={err.message}>
            {err.fieldErrors ? <ul className="list-inside list-disc text-xs">{Object.entries(err.fieldErrors).map(([k, v]) => <li key={k}>{k.replace("line_", "Dòng ")}: {v}</li>)}</ul> : null}
            <span className="text-xs">Mã {err.code}</span>
          </Notice>
        ) : null}
      </div>
    </Drawer>
  );
}

function PlanForm({ open, onClose, siteId, members, edit, onSaved }: { open: boolean; onClose: () => void; siteId: string; members: { id: string; name: string }[]; edit?: Detail; onSaved: (id: string) => void }) {
  const toast = useToast();
  const [f, setF] = React.useState({ name: "", kind: "redirect_batch", backup_ref: "", staging_url: "", owner_user_id: "", scheduled_at: "", target_host: "" });
  const [err, setErr] = React.useState<ApiError | null>(null);
  React.useEffect(() => {
    if (!open) return;
    setErr(null);
    const p = edit?.plan;
    setF({ name: p?.name ?? "", kind: p?.kind ?? "redirect_batch", backup_ref: p?.backup_ref ?? "", staging_url: p?.staging_url ?? "", owner_user_id: p?.owner_user_id ?? "", scheduled_at: p?.scheduled_at ? p.scheduled_at.slice(0, 16) : "", target_host: p?.target_host ?? "" });
  }, [open, edit?.plan]);
  const submit = useAction(async (key: string) => {
    setErr(null);
    const common = { name: f.name.trim(), backup_ref: f.backup_ref.trim() || null, staging_url: f.staging_url.trim() || null, owner_user_id: f.owner_user_id || null, scheduled_at: f.scheduled_at ? new Date(f.scheduled_at).toISOString() : null, target_host: f.target_host.trim() || null };
    try {
      const r = edit
        ? await api.patch<{ id: string }>(`/migrations/${edit.plan.id}`, { expected_version: edit.plan.version, ...common }, key)
        : await api.post<{ id: string }>("/migrations", { site_id: siteId, kind: f.kind, ...common }, key);
      toast.push({ tone: "success", title: edit ? "Đã cập nhật kế hoạch" : "Đã tạo kế hoạch migration" });
      onSaved(r.data.id);
      return r;
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const fe = err?.fieldErrors ?? {};
  return (
    <Drawer open={open} onClose={onClose} title={edit ? "Sửa kế hoạch migration" : "Tạo kế hoạch migration"} width={560}
      footer={<><Button onClick={onClose}>Đóng</Button><Button variant="primary" loading={submit.pending} disabledReason={f.name.trim().length < 3 ? "Nhập tên kế hoạch" : !edit && f.kind === "domain_move" && !f.target_host.trim() ? "Đổi domain cần host đích" : null} onClick={() => void submit.run()}>{edit ? "Lưu" : "Tạo kế hoạch"}</Button></>}>
      <div className="space-y-3 text-sm">
        <Field label="Tên kế hoạch" htmlFor="pf-name" required error={fe.name}><Input id="pf-name" value={f.name} onChange={set("name")} /></Field>
        <Field label="Loại" htmlFor="pf-kind" required hint={edit ? "Không đổi loại sau khi tạo" : "Đổi domain và HTTPS là thay đổi toàn site (rủi ro nghiêm trọng)"}>
          <Select id="pf-kind" value={f.kind} onChange={set("kind")} disabled={Boolean(edit)}>{Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
        </Field>
        {f.kind === "domain_move" ? <Field label="Host đích" htmlFor="pf-host" required error={fe.target_host}><Input id="pf-host" value={f.target_host} onChange={set("target_host")} placeholder="ten-mien-moi.vn" /></Field> : null}
        <Field label="Mã bản sao lưu cấu hình" htmlFor="pf-backup" hint="Bắt buộc trước khi duyệt đợt" error={fe.backup_ref}><Input id="pf-backup" value={f.backup_ref} onChange={set("backup_ref")} /></Field>
        <Field label="Staging URL" htmlFor="pf-staging" error={fe.staging_url}><Input id="pf-staging" value={f.staging_url} onChange={set("staging_url")} placeholder="https://staging..." /></Field>
        <Field label="Owner" htmlFor="pf-owner" error={fe.owner_user_id}><Select id="pf-owner" value={f.owner_user_id} onChange={set("owner_user_id")}><option value="">Chưa giao</option>{members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
        <Field label="Lịch triển khai" htmlFor="pf-when" hint="Giờ theo trình duyệt" error={fe.scheduled_at}><Input id="pf-when" type="datetime-local" value={f.scheduled_at} onChange={set("scheduled_at")} /></Field>
        {err ? <Notice tone="danger" title={err.message}>Mã {err.code}</Notice> : null}
      </div>
    </Drawer>
  );
}
