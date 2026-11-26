"use client";
/**
 * M26 Dự báo doanh số: kỳ, người phụ trách, pipeline có trọng số, cam kết quản lý (hiển thị riêng, không cộng dồn), mục tiêu, rủi ro, snapshot.
 * Xác suất giai đoạn là cấu hình quy ước, không phải dự đoán AI đã kiểm chứng. Snapshot giữ xác suất tại lúc chụp.
 */
import * as React from "react";
import Link from "next/link";
import { Camera, Flag, History } from "lucide-react";
import { Button, Card, EmptyState, Field, HBarCompare, Input, LoadingBlock, Modal, Notice, Select, StatusBadge, Textarea, Checkbox, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { PersonLabel, type MemberLite } from "@/components/common";
import { DrawerShell, KpiTile, MissingReasons, ReportFilterBar, SimpleTable, moneyFull, moneyText, useReportFilters, type Filters, type Risk, type TeamOpt } from "@/components/g6-report";
import { ApiError, api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dateTime, dmy } from "@/lib/format";

interface Line { opportunity_id: string; code: string; name: string; customer_name: string; owner: MemberLite | null; stage_name: string; probability: string; amount: string | null; weighted: string | null; currency: string; expected_close_date: string | null; included: "in_period" | "slipped"; risks: Risk[]; href: string }
interface Snap { id: string; period: string; team_id: string | null; owner_id: string | null; matches_scope: boolean; definition_version: string; open_total: string | null; weighted_total: string | null; commit_total: string | null; won_total: string | null; target: string | null; currency: string; line_count: number; note: string | null; taken_by: MemberLite | null; taken_at: string }
interface Forecast {
  filters: Filters;
  teams: TeamOpt[];
  scope_key: { team_id: string | null; owner_id: string | null };
  can_commit: boolean;
  totals: { open_total: string; open_count: number; weighted_total: string; won_total: string; won_count: number; target: string | null; target_source: string | null; target_reason: string | null; gap_to_target: string | null; currency: string };
  commit: { id: string; amount: string; currency: string; reason: string; opportunity_ids: string[]; committed_by: MemberLite | null; committed_at: string; note: string } | null;
  commit_history: { id: string; amount: string; currency: string; reason: string; committed_by: MemberLite | null; committed_at: string }[];
  lines: Line[];
  later: { count: number; open_total: string; weighted_total: string };
  no_close_date: { opportunity_id: string; code: string; name: string; href: string }[];
  risks: { key: string; label: string; count: number; amount: string }[];
  by_owner: { owner_id: string; owner: MemberLite | null; open_total: string; weighted_total: string; won_total: string; target: string | null; lines: number }[];
  snapshots: Snap[];
  definitions: { weighted: string; commit: string; scope: string; probability_note: string };
}
interface SnapDetail { id: string; period: string; open_total: string | null; weighted_total: string | null; commit_total: string | null; won_total: string | null; target: string | null; currency: string; note: string | null; taken_by: MemberLite | null; taken_at: string; definition_version: string; hidden_lines: number; immutable_note: string; lines: { opportunity_id: string; code: string; name: string; customer_name?: string; stage_name: string; probability: string; amount: string | null; weighted: string | null; expected_close_date: string | null; owner: MemberLite | null; current: { status: string; stage_name: string; probability: string } | null; href: string }[] }

export default function ForecastPage() {
  const { state, set, query } = useReportFilters();
  const [extra, setExtra] = useUrlState({ member: "" });
  const path = `/forecast${query ? `${query}&` : "?"}${qs({ member: extra.member }).slice(1)}`;
  const st = useApi<Forecast>(path);
  const toast = useToast();
  const [snapOpen, setSnapOpen] = React.useState(false);
  const [commitOpen, setCommitOpen] = React.useState(false);
  const [viewSnap, setViewSnap] = React.useState<string | null>(null);
  useRealtime(["opportunity.updated"], () => st.reload());
  const d = st.data;
  const denyReason = d && !d.can_commit ? "Chốt snapshot và ghi cam kết cần quyền forecast.commit (trưởng nhóm hoặc giám đốc kinh doanh)" : null;
  return (
    <div className="mx-auto max-w-[1280px]">
      <PageHeader code="M26" title="Dự báo doanh số" subtitle="Kỳ · Theo quyền và phạm vi được cấp" actions={
        <>
          <Button icon={<Flag className="h-4 w-4" />} disabledReason={denyReason} onClick={() => setCommitOpen(true)}>Ghi cam kết quản lý</Button>
          <Button variant="primary" size="lg" icon={<Camera className="h-4 w-4" />} disabledReason={denyReason} onClick={() => setSnapOpen(true)}>Chốt snapshot dự báo</Button>
        </>
      } />
      <ReportFilterBar state={state} set={set} filters={d?.filters ?? null} teams={d?.teams} extra={d && d.filters.level !== "self" && d.by_owner.length ? (
        <label className="block min-w-[180px]">
          <span className="mb-1 block text-xs font-semibold text-muted">Người phụ trách</span>
          <Select value={extra.member} onChange={(e) => setExtra({ member: e.target.value || null })} aria-label="Người phụ trách">
            <option value="">Tất cả trong phạm vi</option>
            {d.by_owner.map((b) => <option key={b.owner_id} value={b.owner_id}>{b.owner?.display_name ?? b.owner_id}</option>)}
          </Select>
        </label>
      ) : null} />
      <ApiState state={st}>
        {(f) => {
          const cur = f.totals.currency;
          return (
            <div className="space-y-5">
              <MetaBar meta={st.meta} onRefresh={st.reload} label="Tính lúc" />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <KpiTile label="Pipeline mở trong kỳ" value={moneyText(f.totals.open_total, cur)} sub={`${f.totals.open_count} cơ hội có ngày dự kiến chốt trong kỳ`} />
                <KpiTile label="Pipeline trọng số" value={moneyText(f.totals.weighted_total, cur)} sub="Theo xác suất quy ước của giai đoạn" />
                <KpiTile label="Cam kết quản lý" value={f.commit ? moneyText(f.commit.amount, f.commit.currency) : "Chưa có cam kết"} sub={f.commit ? `Góc nhìn riêng, không cộng dồn · ${f.commit.committed_by?.display_name ?? ""}` : "Chưa có nhận định của quản lý cho phạm vi này"} missing={null} />
                <KpiTile label="Mục tiêu kỳ" value={f.totals.target ? moneyText(f.totals.target, cur) : "Chưa có mục tiêu"} sub={f.totals.target ? `Đã thắng ${moneyText(f.totals.won_total, cur)} · còn thiếu ${moneyText(f.totals.gap_to_target, cur)}` : f.totals.target_reason ?? undefined} />
              </div>
              <MissingReasons reasons={st.meta?.missing_reasons} />

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <Card className="lg:col-span-2" title="So sánh trong kỳ" subtitle="Mỗi thanh là một góc nhìn riêng; không cộng cam kết với pipeline trọng số">
                  <HBarCompare summary="So sánh đã thắng, pipeline trọng số, cam kết quản lý và mục tiêu trong kỳ" format={(v) => moneyText(String(v), cur)} rows={[
                    { label: "Đã thắng trong kỳ", values: [{ key: "won", label: "Đã thắng", value: Number(f.totals.won_total), color: "var(--color-success)" }] },
                    { label: "Pipeline trọng số (quy ước)", values: [{ key: "w", label: "Trọng số", value: Number(f.totals.weighted_total), color: "var(--color-primary)" }] },
                    ...(f.commit ? [{ label: "Cam kết quản lý (riêng)", values: [{ key: "c", label: "Cam kết", value: Number(f.commit.amount), color: "var(--color-purple)" }] }] : []),
                    ...(f.totals.target ? [{ label: "Mục tiêu", values: [{ key: "t", label: "Mục tiêu", value: Number(f.totals.target), color: "var(--color-navy)" }] }] : [])
                  ]} />
                  <div className="mt-4">
                    <SimpleTable caption="Bảng dữ liệu so sánh trong kỳ" rowKey={(r) => r.k} rows={[
                      { k: "won", label: "Đã thắng trong kỳ", v: moneyFull(f.totals.won_total, cur) },
                      { k: "w", label: "Pipeline trọng số", v: moneyFull(f.totals.weighted_total, cur) },
                      { k: "c", label: "Cam kết quản lý", v: f.commit ? moneyFull(f.commit.amount, f.commit.currency) : "Chưa có cam kết" },
                      { k: "t", label: "Mục tiêu", v: f.totals.target ? moneyFull(f.totals.target, cur) : f.totals.target_reason ?? "Chưa có dữ liệu" }
                    ]} cols={[{ key: "l", header: "Chỉ số", cell: (r) => r.label }, { key: "v", header: "Giá trị", align: "right", cell: (r) => r.v }]} />
                  </div>
                </Card>
                <Card title="Rủi ro trong dự báo">
                  {f.risks.length ? (
                    <ul className="space-y-2.5">
                      {f.risks.map((r) => <li key={r.key} className="flex items-start justify-between gap-2 text-sm"><StatusBadge tone={r.key.includes("overdue") || r.key === "close_date_passed" ? "danger" : "warning"}>{r.label}</StatusBadge><span className="text-right tabular-nums text-muted">{r.count} cơ hội · {moneyText(r.amount, cur)}</span></li>)}
                    </ul>
                  ) : <EmptyState title="Không có cảnh báo" description="Các cơ hội trong kỳ đều có bước tiếp đúng hạn." />}
                  {f.commit ? (
                    <div className="mt-4 rounded-lg border border-border p-3 text-sm">
                      <p className="font-semibold text-navy">Lý do cam kết</p>
                      <p className="mt-1 text-text">{f.commit.reason}</p>
                      <p className="mt-1 text-xs text-muted">{f.commit.committed_by?.full_name} · {dateTime(f.commit.committed_at)}</p>
                    </div>
                  ) : null}
                </Card>
              </div>

              <Card title={`Dự báo theo cơ hội · ${f.filters.label}`} subtitle={f.definitions.scope}>
                <SimpleTable caption="Dự báo theo cơ hội" rowKey={(l) => l.opportunity_id} rows={f.lines} empty={<EmptyState title="Không có cơ hội dự kiến chốt trong kỳ" description={f.later.count ? `${f.later.count} cơ hội dự kiến chốt sau kỳ này (${moneyText(f.later.open_total, cur)}).` : undefined} />} cols={[
                  { key: "o", header: "Cơ hội", cell: (l) => <Link href={l.href} className="font-semibold text-navy hover:text-primary hover:underline">{l.customer_name}<span className="block text-xs font-normal text-muted">{l.code} · {l.owner?.display_name}</span></Link> },
                  { key: "a", header: "Giá trị trước thuế", align: "right", cell: (l) => moneyFull(l.amount, l.currency, "Chưa có giá trị") },
                  { key: "s", header: "Giai đoạn", cell: (l) => l.stage_name },
                  { key: "p", header: "Xác suất quy ước", align: "right", cell: (l) => `${l.probability}%` },
                  { key: "w", header: "Giá trị trọng số", align: "right", cell: (l) => moneyFull(l.weighted, l.currency, "Không tính") },
                  { key: "c", header: "Dự kiến chốt", cell: (l) => <span>{dmy(l.expected_close_date)}{l.included === "slipped" ? <span className="block text-xs text-danger">Đã qua ngày dự kiến</span> : null}</span> },
                  { key: "r", header: "Rủi ro", cell: (l) => l.risks.length ? <span className="flex flex-wrap gap-1">{l.risks.map((r) => <StatusBadge key={r.key} tone={r.key.includes("overdue") || r.key === "close_date_passed" ? "danger" : "warning"}>{r.label}</StatusBadge>)}</span> : <span className="text-muted">Không</span> }
                ]} footer={f.lines.length ? <tr><td className="px-3 py-2 font-semibold text-navy">Tổng</td><td className="px-3 py-2 text-right font-semibold tabular-nums">{moneyFull(f.totals.open_total, cur)}</td><td /><td /><td className="px-3 py-2 text-right font-semibold tabular-nums">{moneyFull(f.totals.weighted_total, cur)}</td><td colSpan={2} /></tr> : undefined} />
                <Notice className="mt-4">Trọng số = tổng giá trị nhân xác suất quy ước của giai đoạn = {moneyFull(f.totals.weighted_total, cur)}. Đây là dự báo quy ước, không phải tiền chắc chắn thu được. {f.definitions.probability_note}</Notice>
                {f.later.count ? <p className="mt-2 text-xs text-muted">Ngoài kỳ: {f.later.count} cơ hội dự kiến chốt sau kỳ ({moneyText(f.later.open_total, cur)}, trọng số {moneyText(f.later.weighted_total, cur)}).</p> : null}
                {f.no_close_date.length ? <p className="mt-1 text-xs text-warning">Chưa có ngày dự kiến chốt: {f.no_close_date.map((o) => o.code).join(", ")}.</p> : null}
              </Card>

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                <Card title="Theo người phụ trách">
                  <SimpleTable caption="Dự báo theo người phụ trách" rowKey={(b) => b.owner_id} rows={f.by_owner} cols={[
                    { key: "o", header: "Người phụ trách", cell: (b) => <PersonLabel member={b.owner} size={28} /> },
                    { key: "w", header: "Trọng số", align: "right", cell: (b) => moneyText(b.weighted_total, cur) },
                    { key: "won", header: "Đã thắng", align: "right", cell: (b) => moneyText(b.won_total, cur) },
                    { key: "t", header: "Mục tiêu", align: "right", cell: (b) => (b.target ? moneyText(b.target, cur) : "Chưa có") }
                  ]} />
                </Card>
                <Card title="Snapshot đã chốt" icon={<History className="h-4 w-4" />}>
                  <SimpleTable caption="Snapshot dự báo đã chốt" rowKey={(s) => s.id} rows={f.snapshots} empty={<EmptyState title="Chưa có snapshot cho kỳ này" description="Bấm Chốt snapshot dự báo để lưu số liệu kèm xác suất tại thời điểm chụp." />} cols={[
                    { key: "t", header: "Thời điểm", cell: (s) => <button type="button" onClick={() => setViewSnap(s.id)} className="text-left font-semibold text-primary hover:underline">{dateTime(s.taken_at)}<span className="block text-xs font-normal text-muted">{s.taken_by?.display_name}{s.matches_scope ? " · cùng phạm vi" : ""}</span></button> },
                    { key: "w", header: "Trọng số", align: "right", cell: (s) => moneyText(s.weighted_total, s.currency) },
                    { key: "c", header: "Cam kết", align: "right", cell: (s) => (s.commit_total ? moneyText(s.commit_total, s.currency) : "Chưa có") },
                    { key: "n", header: "Dòng", align: "right", cell: (s) => s.line_count }
                  ]} />
                </Card>
              </div>
              {f.commit_history.length > 1 ? (
                <Card title="Lịch sử cam kết">
                  <ul className="divide-y divide-border text-sm">{f.commit_history.map((c) => <li key={c.id} className="py-2"><span className="font-semibold text-navy">{moneyFull(c.amount, c.currency)}</span> · {c.committed_by?.display_name} · {dateTime(c.committed_at)}<span className="block text-muted">{c.reason}</span></li>)}</ul>
                </Card>
              ) : null}
            </div>
          );
        }}
      </ApiState>
      {d ? <SnapshotDialog open={snapOpen} onClose={() => setSnapOpen(false)} f={d} member={extra.member} onDone={(id) => { setSnapOpen(false); toast.push({ tone: "success", title: "Đã chốt snapshot dự báo", detail: "Snapshot giữ xác suất tại thời điểm chụp" }); st.reload(); setViewSnap(id); }} /> : null}
      {d ? <CommitDialog open={commitOpen} onClose={() => setCommitOpen(false)} f={d} onDone={() => { setCommitOpen(false); toast.push({ tone: "success", title: "Đã ghi cam kết quản lý", detail: "Hiển thị riêng, không cộng vào pipeline có trọng số" }); st.reload(); }} /> : null}
      <SnapshotDrawer id={viewSnap} onClose={() => setViewSnap(null)} />
    </div>
  );
}

function SnapshotDialog({ open, onClose, f, member, onDone }: { open: boolean; onClose: () => void; f: Forecast; member: string; onDone: (id: string) => void }) {
  const [note, setNote] = React.useState("");
  React.useEffect(() => { if (open) setNote(""); }, [open]);
  const act = useAction(async (key: string) => api.post<{ id: string }>("/forecast/snapshots", { period: f.filters.period, kind: f.filters.kind, tz: f.filters.tz, team: f.filters.team, member: member || null, currency: f.filters.currency, ...(note.trim() ? { note: note.trim() } : {}) }, key));
  return (
    <Modal open={open} onClose={onClose} title="Chốt snapshot dự báo" size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} onClick={async () => { const r = await act.run(); if (r) onDone(r.data.id); }}>Chốt snapshot</Button></>}>
      <p className="text-sm text-text">Lưu {f.lines.length} cơ hội của {f.filters.label} với xác suất giai đoạn hiện tại. Đổi cấu hình giai đoạn sau đó không viết lại snapshot này.</p>
      <Field label="Ghi chú (tuỳ chọn)" htmlFor="snap-note" className="mt-4"><Textarea id="snap-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
    </Modal>
  );
}

function CommitDialog({ open, onClose, f, onDone }: { open: boolean; onClose: () => void; f: Forecast; onDone: () => void }) {
  const [amount, setAmount] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [ids, setIds] = React.useState<string[]>([]);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  React.useEffect(() => { if (open) { setAmount(f.commit?.amount ?? ""); setReason(""); setIds(f.commit?.opportunity_ids ?? []); setErrors({}); } }, [open, f.commit]);
  const act = useAction(async (key: string) => api.post("/forecast/commits", { period: f.filters.period, kind: f.filters.kind, tz: f.filters.tz, team_id: f.scope_key.team_id, owner_id: f.scope_key.owner_id, amount: amount.replace(/[.\s]/g, ""), currency: f.filters.currency, opportunity_ids: ids, reason: reason.trim() }, key), { silent: true });
  const submit = async () => {
    setErrors({});
    const r = await act.run();
    if (r) onDone();
  };
  React.useEffect(() => {
    const e = act.error as ApiError | null;
    if (e) setErrors({ ...(e.fieldErrors ?? {}), _: e.status === 422 && e.fieldErrors ? "" : e.message });
  }, [act.error]);
  return (
    <Modal open={open} onClose={onClose} title="Ghi cam kết quản lý" size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={reason.trim().length < 10 ? "Lý do cần ít nhất 10 ký tự" : !/^\d+$/.test(amount.replace(/[.\s]/g, "")) ? "Nhập số tiền hợp lệ" : null} onClick={submit}>Ghi cam kết</Button></>}>
      <Notice>Cam kết là nhận định của quản lý cho {f.filters.label}, có người chốt và lý do. Hiển thị riêng, không cộng vào pipeline có trọng số.</Notice>
      {errors._ ? <p className="mt-3 text-sm text-danger" role="alert">{errors._}</p> : null}
      <div className="mt-4 space-y-4">
        <Field label={`Số tiền cam kết (${f.filters.currency}, trước thuế)`} htmlFor="commit-amount" required error={errors.amount}><Input id="commit-amount" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} invalid={Boolean(errors.amount)} /></Field>
        <fieldset>
          <legend className="mb-1 text-sm font-semibold text-navy">Cơ hội làm căn cứ (tuỳ chọn)</legend>
          {errors.opportunity_ids ? <p className="mb-1 text-xs text-danger" role="alert">{errors.opportunity_ids}</p> : null}
          <div className="max-h-48 space-y-1.5 overflow-y-auto rounded-md border border-border p-2">
            {f.lines.length ? f.lines.map((l) => <Checkbox key={l.opportunity_id} label={`${l.code} · ${l.customer_name}`} description={`${l.stage_name} · ${moneyText(l.amount, l.currency)}`} checked={ids.includes(l.opportunity_id)} onChange={(v) => setIds((x) => (v ? [...x, l.opportunity_id] : x.filter((i) => i !== l.opportunity_id)))} />) : <p className="text-sm text-muted">Không có cơ hội trong kỳ.</p>}
          </div>
        </fieldset>
        <Field label="Lý do cam kết" htmlFor="commit-reason" required error={errors.reason} hint="Tối thiểu 10 ký tự; lưu cùng người chốt và thời điểm"><Textarea id="commit-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} invalid={Boolean(errors.reason)} /></Field>
      </div>
    </Modal>
  );
}

function SnapshotDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const st = useApi<SnapDetail>(id ? `/forecast/snapshots/${id}` : null);
  const s = st.data;
  return (
    <DrawerShell open={Boolean(id)} onClose={onClose} title={s ? `Snapshot ${s.period} · ${dateTime(s.taken_at)}` : "Snapshot dự báo"}>
      {!s ? <LoadingBlock rows={6} /> : (
        <div className="space-y-4">
          <Notice>{s.immutable_note}</Notice>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div><dt className="text-muted">Pipeline mở</dt><dd className="font-semibold text-navy">{moneyFull(s.open_total, s.currency)}</dd></div>
            <div><dt className="text-muted">Trọng số</dt><dd className="font-semibold text-navy">{moneyFull(s.weighted_total, s.currency)}</dd></div>
            <div><dt className="text-muted">Cam kết (riêng)</dt><dd className="font-semibold text-navy">{moneyFull(s.commit_total, s.currency, "Chưa có")}</dd></div>
            <div><dt className="text-muted">Đã thắng lúc chụp</dt><dd className="font-semibold text-navy">{moneyFull(s.won_total, s.currency)}</dd></div>
          </dl>
          <p className="text-xs text-muted">Người chụp {s.taken_by?.full_name} · định nghĩa {s.definition_version}{s.note ? ` · ${s.note}` : ""}</p>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {s.lines.map((l) => (
              <li key={l.opportunity_id} className="px-3 py-2.5 text-sm">
                <Link href={l.href} className="font-semibold text-navy hover:underline">{l.code} · {l.customer_name ?? l.name}</Link>
                <p className="text-muted">Lúc chụp: {l.stage_name} {l.probability}% · {moneyFull(l.amount, s.currency)} → trọng số {moneyFull(l.weighted, s.currency)}</p>
                {l.current ? <p className="text-xs text-muted">Hiện tại: {l.current.status === "open" ? `${l.current.stage_name} ${l.current.probability}%` : l.current.status === "won" ? "Đã thắng" : "Đã mất"}</p> : null}
              </li>
            ))}
          </ul>
          {s.hidden_lines ? <p className="text-xs text-muted">{s.hidden_lines} dòng ngoài phạm vi xem hiện tại của bạn đã được ẩn.</p> : null}
        </div>
      )}
    </DrawerShell>
  );
}
