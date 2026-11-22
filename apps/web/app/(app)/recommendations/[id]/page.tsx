"use client";
/**
 * S26 Chi tiết quyết định tối ưu (UI_26). Duyệt gửi approval gắn payload hash; theo dõi lệnh tới khi VERIFIED;
 * từ chối cần lý do và không đổi cấu hình; delta hiển thị theo ngày, không khẳng định tổng chi thêm tháng.
 */
import * as React from "react";
import { useParams, useRouter } from "next/navigation";
import { BookOpen, Camera, Check, Database, Info, LineChart as LineIcon, ShieldCheck, Sparkles, Target, TrendingUp, User, X, Activity, Pencil } from "lucide-react";
import {
  AIResponse, ApprovalDiff, AuditTimeline, BudgetGuard, Button, Card, CheckList, ConfirmDialog, Drawer, EvidencePanel, Field, Input, KeyValue, LineChart, Modal, Notice,
  OperationStateBadge, PlatformIcon, StatusBadge, Textarea, useToast
} from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { api, useAction, useApi } from "@/lib/api";
import { dateTime, money, percent, ratio, shortDate } from "@/lib/format";
import { useSession } from "@/lib/session";
import { describeChange, stateTone, type RecItem } from "@/components/recs";

interface Detail extends RecItem {
  evidence: { metrics?: { key: string; value?: number; value_minor?: string; window?: string; source?: string; note?: string }[]; data_checks?: { label: string; ok: boolean }[]; hypotheses?: string[] };
  expected_outcome: Record<string, any>;
  evaluation_after_hours: number;
  proposer: { id: string; name: string; kind: string };
  target: { id: string; name: string; config_version: number; daily_budget_minor: string | null; account_name: string; automation_owner: string | null } | null;
  checks: { key: string; label: string; ok: boolean; detail: string }[];
  capability: { key: string; state: string; reason: string };
  policy: { version: number; autonomy: string; limits: Record<string, any> } | null;
  budget: null | { envelope_name: string; ceiling_minor: string; actual_spend_minor: string; committed_forecast_minor: string; reserved_minor: string; safety_buffer_minor: string; available_minor: string; reservation_needed_minor: string; remaining_days: number; ok: boolean };
  stale: boolean;
  change_note_vi: string | null;
  rollback_note_vi: string;
  chart: { date: string; spend_minor: string; platform_value_minor: string; roas_platform: number | null }[];
  approvals: { id: string; decision: string; reason: string | null; actor_name: string; created_at: string; matches_current: boolean; revoked: boolean }[];
  action_plan: null | { id: string; state: string; summary: Record<string, any>; operations: { id: string; state: string; error_code: string | null; error_message: string | null; provider_receipt: string | null; verified_at: string | null }[] };
  can_approve_reason: string | null;
  can_reject: boolean;
  can_edit: boolean;
}

const METRIC_LABEL: Record<string, string> = { cost_per_qualified_lead: "Chi phí lead đạt", roas_platform: "ROAS nền tảng", qualified_leads_7d: "Lead đạt 7 ngày", ctr_link: "CTR liên kết", spend: "Chi tiêu", frequency: "Tần suất" };

export default function RecommendationDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const { session } = useSession();
  const [poll, setPoll] = React.useState(false);
  const state = useApi<Detail>(`/recommendations/${id}`, { pollMs: poll ? 1500 : undefined });
  const [confirmApprove, setConfirmApprove] = React.useState(false);
  const [confirmReject, setConfirmReject] = React.useState(false);
  const [showPolicy, setShowPolicy] = React.useState(false);
  const [showSnapshot, setShowSnapshot] = React.useState(false);
  const [edit, setEdit] = React.useState(false);
  const d = state.data;
  React.useEffect(() => {
    const st = d?.action_plan?.state;
    setPoll(Boolean(d && (d.state === "executing" || d.state === "approved" || (st && ["queued", "executing", "reconciling"].includes(st)))));
  }, [d]);

  const approve = useAction(async (key: string) => (await api.post<{ operation_id: string; state: string }>("/approvals", { proposal_id: id, decision: "approve", payload_hash: d!.payload_hash }, key)).data);
  const reject = useAction(async (key: string, reason: string) => (await api.post("/approvals", { proposal_id: id, decision: "reject", payload_hash: d!.payload_hash, reason }, key)).data);

  return (
    <ApiState state={state} skeletonRows={10}>
      {(d) => {
        const c = describeChange(d);
        const isBudget = d.after?.daily_budget_minor !== undefined;
        return (
          <>
            <PageHeader
              title="Chi tiết quyết định tối ưu"
              breadcrumb={[{ href: "/recommendations", label: "Đề xuất & duyệt" }, { href: `/recommendations/${d.id}`, label: "Chi tiết quyết định tối ưu" }]}
              badges={<StatusBadge tone={stateTone(d.state)}>{d.state_label}</StatusBadge>}
              actions={
                <>
                  <Button icon={<Camera className="h-4 w-4" />} onClick={() => setShowSnapshot(true)}>Kiểm tra snapshot</Button>
                  <Button icon={<BookOpen className="h-4 w-4" />} onClick={() => setShowPolicy(true)} disabledReason={d.policy ? null : "Chưa có chính sách đang áp dụng"}>Xem chính sách</Button>
                  <Button icon={<TrendingUp className="h-4 w-4" />} onClick={() => (d.action_plan ? router.push(`/operations?plan=${d.action_plan.id}`) : undefined)} disabledReason={d.action_plan ? null : "Chưa có lệnh nào được tạo"}>Theo dõi lệnh</Button>
                </>
              }
            />
            <div className="space-y-5">
              <Card>
                <div className="flex flex-wrap items-center gap-5">
                  <div className="flex items-center gap-3 border-border pr-5 md:border-r">
                    <PlatformIcon provider={d.provider} size={40} withLabel />
                  </div>
                  <div className="min-w-[240px] flex-1">
                    <p className="text-sm text-muted">{d.kind_label}</p>
                    <p className="text-xl font-bold text-navy">{d.title}</p>
                    <p className="mt-1 text-xs text-muted">Người đề xuất: {d.proposer.name} · Thời điểm đề xuất: {dateTime(d.created_at)} · Hết hạn: {dateTime(d.expires_at)}</p>
                    <p className="text-xs text-muted">Đối tượng: {d.target?.name} ({d.target?.account_name}) · cấu hình v{d.target?.config_version}</p>
                  </div>
                  <div className="w-full lg:w-auto lg:min-w-[520px]">
                    <ApprovalDiff
                      before={c.before}
                      after={c.after}
                      beforeLabel={isBudget ? "Ngân sách hiện tại" : "Hiện tại"}
                      afterLabel={isBudget ? "Ngân sách đề xuất" : "Đề xuất"}
                      delta={d.delta_pct !== null ? <><p className="text-lg font-bold">{d.delta_pct > 0 ? "▲ +" : "▼ "}{percent(Math.abs(d.delta_pct))}</p><p className="text-xs">({BigInt(d.delta_minor ?? "0") > 0n ? "+" : ""}{money(d.delta_minor)}/ngày)</p></> : undefined}
                      deltaTone={d.delta_pct !== null && d.delta_pct < 0 ? "danger" : "success"}
                    />
                  </div>
                </div>
                {d.change_note_vi ? <p className="mt-3 text-xs text-muted">{d.change_note_vi}</p> : null}
              </Card>

              {d.stale ? <Notice tone="danger" title="Cấu hình đã thay đổi sau khi tạo đề xuất">Đề xuất dựa trên cấu hình cũ nên không thể áp dụng. Cần tạo đề xuất mới từ cấu hình hiện tại.</Notice> : null}
              {d.blocked_reason ? <Notice tone="danger" title="Đề xuất đang bị chặn">{d.blocked_reason}</Notice> : null}

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <Card className="xl:col-span-2" title="Diễn biến 7 ngày của đối tượng" icon={<LineIcon className="h-5 w-5" />} subtitle={`Nguồn: ${d.provider} · Snapshot ${d.evidence_snapshot_id} · dữ liệu minh hoạ`}>
                  {d.chart.length ? (
                    <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
                      <div>
                        <p className="mb-1 font-semibold text-navy">Chi tiêu / ngày</p>
                        <LineChart height={200} labels={d.chart.map((x) => shortDate(x.date))} yFormat={(v) => (v / 1_000_000).toLocaleString("vi-VN", { maximumFractionDigits: 2 })} yLabel="Triệu/ngày" highlightLast series={[{ key: "s", label: "Chi tiêu", color: "#0176D3", values: d.chart.map((x) => Number(x.spend_minor)), area: true }]} summary={`Chi tiêu 7 ngày gần nhất của ${d.target?.name}`} />
                      </div>
                      <div>
                        <p className="mb-1 font-semibold text-navy">ROAS do nền tảng ghi nhận</p>
                        <LineChart height={200} labels={d.chart.map((x) => shortDate(x.date))} yFormat={(v) => ratio(v)} yLabel="ROAS (nền tảng tự ghi nhận)" highlightLast series={[{ key: "r", label: "ROAS nền tảng", color: "#14B8C4", values: d.chart.map((x) => x.roas_platform) }]} summary={`ROAS nền tảng 7 ngày gần nhất`} />
                      </div>
                    </div>
                  ) : <p className="text-sm text-muted">Không có chuỗi số liệu ngày cho đối tượng này (cấp từ khoá hoặc mẫu quảng cáo).</p>}
                </Card>
                <div className="space-y-5">
                  <Card title="Kiểm tra dữ liệu và điều kiện" icon={<Database className="h-5 w-5" />} subtitle="Đánh giá lại tại thời điểm xem, gateway kiểm tra lần nữa ngay trước khi gửi">
                    <CheckList items={d.checks.map((c) => ({ label: c.label, ok: c.ok, detail: c.detail }))} />
                  </Card>
                  {d.policy ? (
                    <Card title="Giới hạn áp dụng" icon={<ShieldCheck className="h-5 w-5" />} subtitle={`Chính sách doanh nghiệp v${d.policy.version}`}>
                      <KeyValue items={[
                        { label: "Ngân sách tối đa", value: `${money(d.policy.limits.max_daily_budget_minor)}/ngày` },
                        { label: "Mức tăng tối đa/lần", value: `+${percent(d.policy.limits.max_delta_pct, 0)}` },
                        { label: "Tần suất điều chỉnh", value: `≤ 1 lần/${d.policy.limits.cooldown_hours} giờ` }
                      ]} />
                    </Card>
                  ) : null}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <Card className="xl:col-span-2" title="Căn cứ đề xuất" icon={<Target className="h-5 w-5" />}>
                  <EvidencePanel
                    snapshotId={d.evidence_snapshot_id}
                    items={[
                      ...(d.evidence.metrics ?? []).map((m) => ({ label: `${METRIC_LABEL[m.key] ?? m.key}${m.window ? ` (${m.window})` : ""}`, value: m.value_minor ? money(m.value_minor) : m.key.includes("ctr") ? percent(m.value ?? null, 2) : ratio(m.value ?? null), source: m.source, note: m.note })),
                      { label: "Tác động kỳ vọng", value: "Chưa xác nhận", note: "Dự báo theo khoảng, đánh giá lại sau " + d.evaluation_after_hours + " giờ" }
                    ]}
                  />
                  {d.budget ? (
                    <div className="mt-5">
                      <p className="mb-2 text-sm font-semibold text-navy">Ngân sách khả dụng ({d.budget.envelope_name})</p>
                      <BudgetGuard ceiling={d.budget.ceiling_minor} spent={d.budget.actual_spend_minor} committed={d.budget.committed_forecast_minor} reserved={d.budget.reserved_minor} buffer={d.budget.safety_buffer_minor} available={d.budget.available_minor} need={d.budget.reservation_needed_minor} ok={d.budget.ok} format={(v) => money(v)} />
                    </div>
                  ) : null}
                </Card>
                <Card title="Tóm tắt đánh giá" icon={<Sparkles className="h-5 w-5 text-ai" />}>
                  <AIResponse hypothesis sources={[{ label: `Snapshot ${d.evidence_snapshot_id}`, ref: d.evidence_snapshot_id, onOpen: () => setShowSnapshot(true) }]}>
                    <ul className="space-y-2">
                      {(d.evidence.hypotheses ?? [d.reason]).map((h, i) => <li key={i} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />Giả thuyết: {h}</li>)}
                      <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />Tái kiểm tra dữ liệu và giới hạn trước khi gửi lệnh.</li>
                    </ul>
                  </AIResponse>
                  <p className="mt-2 text-xs text-muted">Độ tin cậy: {d.confidence?.level ?? "chưa đánh giá"}{d.confidence?.basis ? ` (${d.confidence.basis})` : ""}. Không phải xác suất thống kê do AI tự chấm.</p>
                </Card>
              </div>

              {d.action_plan ? (
                <Card title="Theo dõi lệnh" icon={<Activity className="h-5 w-5" />} subtitle={`Kế hoạch ${d.action_plan.id}`} actions={<StatusBadge tone={d.action_plan.state === "verified" ? "success" : d.action_plan.state === "partial" || d.action_plan.state === "reconciling" ? "warning" : d.action_plan.state === "failed" || d.action_plan.state === "blocked" ? "danger" : "info"}>{d.action_plan.state === "verified" ? "Đã xác minh trên nền tảng" : d.action_plan.state === "queued" ? "Trong hàng đợi, chưa áp dụng" : d.action_plan.state === "executing" ? "Đang thực thi" : d.action_plan.state === "reconciling" ? "Đang đối soát" : d.action_plan.state === "pending_review" ? "Chờ nền tảng xét duyệt" : d.action_plan.state}</StatusBadge>}>
                  <ul className="space-y-2">
                    {d.action_plan.operations.map((o) => (
                      <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-border px-3 py-2 text-sm">
                        <span className="font-mono text-xs text-muted">{o.id}</span>
                        <OperationStateBadge state={o.state} />
                        <span className="text-xs text-muted">{o.error_message ?? (o.verified_at ? `Xác minh lúc ${dateTime(o.verified_at)}` : o.provider_receipt ? `Biên nhận ${o.provider_receipt}` : "Đang chờ")}</span>
                      </li>
                    ))}
                  </ul>
                </Card>
              ) : null}

              {d.approvals.length ? (
                <Card title="Lịch sử phê duyệt">
                  <AuditTimeline items={d.approvals.map((a) => ({ at: dateTime(a.created_at), actor: a.actor_name, title: a.decision === "approve" ? "Duyệt" : a.decision === "reject" ? "Từ chối" : "Yêu cầu sửa", detail: [a.reason, a.revoked ? "Đã mất hiệu lực do nội dung thay đổi" : !a.matches_current ? "Không khớp nội dung hiện tại" : null].filter(Boolean).join(" · "), tone: a.decision === "approve" && !a.revoked ? "success" : a.decision === "reject" ? "danger" : "warning" }))} />
                </Card>
              ) : null}

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <Card className="xl:col-span-2" bodyClassName="p-4">
                  <div className="flex flex-wrap items-center gap-4">
                    <div className="flex items-center gap-3 border-border pr-4 sm:border-r">
                      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-primary-soft text-primary"><User className="h-5 w-5" /></span>
                      <span className="text-sm text-muted">Người duyệt</span>
                    </div>
                    <div className="min-w-[180px] flex-1">
                      <p className="font-bold text-navy">{session?.user.name}</p>
                      <p className="text-xs text-muted">{session?.user.email} · {session?.user.phone_masked}</p>
                    </div>
                    <Button variant="primary" size="lg" icon={<Check className="h-5 w-5" />} disabledReason={d.can_approve_reason} loading={approve.pending} onClick={() => setConfirmApprove(true)}>Duyệt thay đổi</Button>
                    <Button size="lg" icon={<X className="h-5 w-5" />} disabledReason={d.can_reject ? null : "Chỉ từ chối được đề xuất đang chờ duyệt, khi bạn có quyền duyệt"} onClick={() => setConfirmReject(true)}>Từ chối</Button>
                    {d.can_edit ? <Button variant="ghost" icon={<Pencil className="h-4 w-4" />} onClick={() => setEdit(true)}>Sửa đề xuất</Button> : null}
                  </div>
                  {approve.error ? <div className="mt-3"><Notice tone="danger" title={`Chưa duyệt được (${approve.error.code})`}>{approve.error.message}</Notice></div> : null}
                </Card>
                <Card title="Khả năng hoàn tác" icon={<Info className="h-5 w-5" />}>
                  <p className="text-sm text-text">{d.rollback_note_vi}</p>
                </Card>
              </div>
            </div>

            <ConfirmDialog
              open={confirmApprove}
              onClose={() => setConfirmApprove(false)}
              title="Xác nhận duyệt thay đổi"
              confirmLabel="Duyệt và gửi vào hàng đợi"
              loading={approve.pending}
              description={
                <div className="space-y-3">
                  <ApprovalDiff before={c.before} after={c.after} />
                  <p>Phê duyệt gắn với mã nội dung <code className="rounded bg-subtle px-1 text-xs">{d.payload_hash.slice(0, 16)}</code>. Lệnh sẽ được kiểm tra lại (cấu hình, capability, chính sách, ngân sách) trước khi gửi; trạng thái chỉ là &quot;Đã xác minh&quot; sau khi đối soát với nền tảng.</p>
                </div>
              }
              onConfirm={async () => {
                const r = await approve.run();
                setConfirmApprove(false);
                if (r) {
                  toast.push({ tone: "info", title: "Đã duyệt, lệnh đang trong hàng đợi", detail: "Chưa phải đã áp dụng. Trang sẽ tự cập nhật khi nền tảng xác minh." });
                  setPoll(true);
                  state.reload();
                } else state.reload();
              }}
            />
            <ConfirmDialog
              open={confirmReject}
              onClose={() => setConfirmReject(false)}
              title="Từ chối đề xuất"
              tone="danger"
              requireReason
              confirmLabel="Từ chối"
              loading={reject.pending}
              description="Từ chối không thay đổi cấu hình quảng cáo. Lý do được lưu vào nhật ký kiểm toán."
              onConfirm={async (reason) => {
                const r = await reject.run(reason);
                setConfirmReject(false);
                if (r) toast.push({ tone: "success", title: "Đã từ chối đề xuất" });
                else if (reject.error) toast.push({ tone: "danger", title: reject.error.message });
                state.reload();
              }}
            />
            <Modal open={showPolicy} onClose={() => setShowPolicy(false)} title={`Chính sách tự động v${d.policy?.version ?? ""}`}>
              {d.policy ? (
                <KeyValue items={[
                  { label: "Cấp tự động", value: d.policy.autonomy },
                  { label: "Trần ngân sách ngày", value: money(d.policy.limits.max_daily_budget_minor) },
                  { label: "Tăng tối đa mỗi lần", value: percent(d.policy.limits.max_delta_pct, 0) },
                  { label: "Tăng tích luỹ tối đa", value: percent(d.policy.limits.max_cumulative_delta_pct, 0) },
                  { label: "Thời gian chờ", value: `${d.policy.limits.cooldown_hours} giờ` },
                  { label: "Giờ yên lặng", value: d.policy.limits.quiet_hours ? `${d.policy.limits.quiet_hours.start}:00 đến ${d.policy.limits.quiet_hours.end}:00` : "Không" }
                ]} />
              ) : null}
              <p className="mt-3 text-xs text-muted">AI không được tự sửa các giới hạn này. Thay đổi chính sách cần phiên bản mới và người có quyền duyệt.</p>
            </Modal>
            <Drawer open={showSnapshot} onClose={() => setShowSnapshot(false)} title={`Snapshot ${d.evidence_snapshot_id}`}>
              <KeyValue items={[
                { label: "Snapshot bằng chứng", value: d.evidence_snapshot_id },
                { label: "Phiên bản cấu hình đề xuất dựa trên", value: `v${d.target ? d.target.config_version - (d.stale ? 1 : 0) : "?"}` },
                { label: "Phiên bản cấu hình hiện tại", value: `v${d.target?.config_version ?? "?"}` },
                { label: "Payload hash", value: <code className="break-all text-xs">{d.payload_hash}</code> },
                { label: "Chính sách", value: `v${d.policy_version}` },
                { label: "Capability", value: `${d.capability.key}: ${d.capability.state}` }
              ]} />
              <p className="mt-4 text-xs text-muted">Quyết định cũ giữ snapshot cũ để kiểm toán. Khi dữ liệu muộn thay đổi kết quả, snapshot mới được tạo và đề xuất cần đánh giá lại.</p>
            </Drawer>
            <EditDrawer open={edit} onClose={() => setEdit(false)} d={d} onSaved={() => { setEdit(false); state.reload(); }} />
          </>
        );
      }}
    </ApiState>
  );
}

function EditDrawer({ open, onClose, d, onSaved }: { open: boolean; onClose: () => void; d: Detail; onSaved: () => void }) {
  const toast = useToast();
  const isBudget = d.after?.daily_budget_minor !== undefined;
  const [val, setVal] = React.useState<string>(isBudget ? String(d.after.daily_budget_minor) : "");
  const [reason, setReason] = React.useState("");
  const save = useAction(async (key: string) => (await api.patch(`/recommendations/${d.id}`, { after: { ...d.after, daily_budget_minor: val }, reason, version: d.version }, key)).data);
  return (
    <Drawer open={open} onClose={onClose} title="Sửa đề xuất" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={save.pending} disabledReason={!isBudget ? "Chỉ sửa được giá trị ngân sách ở bản này" : reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : !/^\d+$/.test(val) ? "Ngân sách là số nguyên đồng" : null} onClick={async () => {
      const r = await save.run();
      if (r) { toast.push({ tone: "warning", title: "Đã sửa đề xuất", detail: "Mọi phê duyệt cũ đã mất hiệu lực, cần duyệt lại." }); onSaved(); }
      else if (save.error) toast.push({ tone: "danger", title: save.error.message });
    }}>Lưu và gửi duyệt lại</Button></>}>
      <Notice tone="warning">Sửa nội dung tạo mã nội dung mới. Phê duyệt đã có (nếu còn) sẽ mất hiệu lực.</Notice>
      {isBudget ? (
        <div className="mt-4 space-y-4">
          <Field label="Ngân sách ngày đề xuất (đồng)" htmlFor="edit-budget" required hint={`Hiện tại ${money(d.before.daily_budget_minor)}/ngày`}>
            <Input id="edit-budget" inputMode="numeric" value={val} onChange={(e) => setVal(e.target.value.replace(/\D/g, ""))} suffix="VND" />
          </Field>
          <Field label="Lý do sửa" htmlFor="edit-reason" required>
            <Textarea id="edit-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </div>
      ) : <p className="mt-4 text-sm text-muted">Loại đề xuất này sửa trực tiếp trên danh sách đối tượng ở màn chiến dịch.</p>}
    </Drawer>
  );
}
