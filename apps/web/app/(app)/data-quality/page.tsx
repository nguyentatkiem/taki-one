"use client";
/**
 * S08 Chất lượng dữ liệu (UI_08). Điểm chất lượng có định nghĩa và drilldown theo nguồn (chính sách riêng từng nguồn),
 * dữ liệu trễ, trùng lặp đã chặn, đối soát chi tiêu, sự cố có người xử lý, quyết định đang bị chặn.
 * Nguồn chuyển đổi trễ chỉ chặn quyết định phụ thuộc nguồn đó; thiếu một ngày chi tiêu hiện "một phần" (T14).
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, Award, Ban, CalendarDays, ChevronRight, Clock3, Copy, Database, Mail, Phone, RefreshCw, ShieldAlert, UserPlus, Zap } from "lucide-react";
import { Button, Card, DataTable, EmptyState, Field, LineChart, MetricCard, Modal, Notice, PlatformIcon, Select, StatusBadge, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { Avatar, CheckMark, SEVERITY, SourceDetailDrawer, SourceIcon, findingTone, hoursLabel, qualityStateBadge, type Finding, type QualityData, type QualitySource } from "@/components/groupB";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, moneyFull, percent, shortDate } from "@/lib/format";

const PERIODS = [{ key: "2026-11", label: "Tháng 11, 2026" }, { key: "2026-10", label: "Tháng 10, 2026" }];
const CHECK_KEYS = ["freshness", "completeness", "duplicates", "reconciliation", "schema"];
const CHECK_SHORT: Record<string, string> = { freshness: "Độ mới", completeness: "Đầy đủ", duplicates: "Trùng", reconciliation: "Đối soát", schema: "Schema" };

function scrollTo(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

export default function DataQualityPage() {
  const toast = useToast();
  const [f, setF] = useUrlState({ period: "2026-11", severity: "", state: "", source: "" });
  const state = useApi<QualityData>(`/data-quality${qs({ period: f.period, severity: f.severity, state: f.state })}`);
  const [assignFor, setAssignFor] = React.useState<Finding | null>(null);
  const [rerunOpen, setRerunOpen] = React.useState(false);
  const manageReason = state.data && !state.data.can_manage ? "Bạn không có quyền quản lý dữ liệu (cần data.manage)" : null;

  const sourceCols: Column<QualitySource>[] = [
    { key: "name", header: "Nguồn", sticky: true, cell: (s) => <span className="flex min-w-[180px] items-center gap-2"><SourceIcon providerKey={s.provider_key} /><span><b className="block text-navy">{s.type_label}</b><span className="text-xs text-muted">{s.name}</span></span></span> },
    ...CHECK_KEYS.map((k) => ({ key: k, header: CHECK_SHORT[k], cell: (s: QualitySource) => { const c = s.checks.find((x) => x.key === k); return c ? <CheckMark check={c} /> : null; } })),
    { key: "score", header: "Điểm", align: "right" as const, cell: (s: QualitySource) => (s.score === null ? <span className="text-muted">N/A</span> : <b className="text-navy">{percent(s.score, 0)}</b>) },
    { key: "state", header: "Kết luận", cell: (s: QualitySource) => qualityStateBadge(s.state) },
    { key: "policy", header: "Chính sách", hideable: true, cell: (s: QualitySource) => <span className="text-xs text-muted">v{s.policy.version} · tươi {s.policy.max_freshness_hours} giờ</span> }
  ];

  const findingCols: Column<Finding>[] = [
    { key: "id", header: "Mã sự cố", cell: (x) => <span className="font-mono text-xs">{x.id}</span> },
    { key: "title", header: "Vấn đề", cell: (x) => <span className="block min-w-[200px] text-sm font-semibold text-navy">{x.title}<span className="block text-[11px] font-normal text-muted">{x.check_label} · chính sách v{x.policy_version}</span></span> },
    { key: "source", header: "Nguồn", cell: (x) => <span className="flex items-center gap-1.5 text-sm"><SourceIcon providerKey={x.provider_key} size={16} />{x.source_name}</span> },
    { key: "severity", header: "Ảnh hưởng", cell: (x) => <StatusBadge tone={SEVERITY[x.severity]?.tone ?? "neutral"}>{SEVERITY[x.severity]?.label ?? x.severity}</StatusBadge> },
    { key: "assignee", header: "Người xử lý", cell: (x) => (x.assignee ? <span className="flex items-center gap-2 whitespace-nowrap text-sm"><Avatar name={x.assignee.name} />{x.assignee.name}</span> : <span className="text-xs text-muted">Chưa phân công</span>) },
    { key: "contact", header: "Liên hệ", hideable: true, cell: (x) => (x.assignee ? <span className="text-xs"><span className="flex items-center gap-1"><Mail className="h-3 w-3 text-muted" aria-hidden />{x.assignee.email}</span>{x.assignee.phone_masked ? <span className="flex items-center gap-1 text-muted"><Phone className="h-3 w-3" aria-hidden />{x.assignee.phone_masked}</span> : null}</span> : null) },
    { key: "state", header: "Trạng thái", cell: (x) => <StatusBadge tone={findingTone(x.state)}>{x.state_label}</StatusBadge> },
    { key: "updated_at", header: "Cập nhật", cell: (x) => <span className="whitespace-nowrap text-xs">{x.updated_at ? dateTime(x.updated_at) : ""}</span> },
    { key: "actions", header: "Thao tác", cell: (x) => <span onClick={(e) => e.stopPropagation()}><Button size="sm" icon={<UserPlus className="h-3.5 w-3.5" />} disabledReason={manageReason ?? (x.state === "resolved" ? "Sự cố đã khắc phục" : null)} onClick={() => setAssignFor(x)}>Phân công</Button></span> }
  ];

  return (
    <>
      <PageHeader
        title="Chất lượng dữ liệu"
        subtitle="Đánh giá độ tin cậy dữ liệu, phát hiện sự cố và đối soát chi tiêu cho marketing."
        actions={
          <>
            <label className="sr-only" htmlFor="dq-period">Kỳ</label>
            <div className="relative">
              <CalendarDays className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
              <Select id="dq-period" className="w-48 pl-9" value={f.period} onChange={(e) => setF({ period: e.target.value })}>
                {PERIODS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
              </Select>
            </div>
            <Button variant="primary" icon={<RefreshCw className="h-4 w-4" />} disabledReason={manageReason} onClick={() => setRerunOpen(true)}>Chạy lại đồng bộ</Button>
          </>
        }
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <div className="mt-3">
        <ApiState state={state}>
          {(d) => {
            const s = d.summary;
            const rec = s.reconciliation;
            return (
              <div className="space-y-5">
                {d.sources.some((x) => x.partial) ? (
                  <Notice tone="warning" title="Dữ liệu kỳ này chưa đầy đủ">
                    {d.sources.filter((x) => x.partial).map((x) => x.checks.find((c) => c.key === "completeness")?.message_vi).join(" ")} Tổng chi tiêu của nguồn này là tổng một phần; quyết định cần tổng đủ của tài khoản thiếu dữ liệu bị chặn.
                  </Notice>
                ) : null}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                  <MetricCard
                    label="Điểm chất lượng dữ liệu"
                    value={s.score === null ? "N/A" : percent(s.score, 0)}
                    icon={<Award className="h-6 w-6" />}
                    definition={{ formula: d.definitions.score, source: "Kiểm tra theo chính sách chất lượng từng nguồn", na: "Không có nguồn nào đang kết nối để đánh giá", asOf: state.meta?.data_as_of ? dateTime(state.meta.data_as_of) : null }}
                    footnote={<p className="mt-1 text-xs text-muted">{s.score_passed}/{s.score_applicable} kiểm tra đạt · {s.sources_ok}/{s.sources_evaluated} nguồn đạt</p>}
                  />
                  <MetricCard
                    label="Dữ liệu trễ"
                    value={`${s.delayed_sources} nguồn`}
                    icon={<Clock3 className="h-6 w-6" />}
                    definition={{ formula: d.definitions.freshness, asOf: state.meta?.data_as_of ? dateTime(state.meta.data_as_of) : null }}
                    footnote={<p className="mt-1 text-xs text-muted">{s.partial_sources} nguồn thiếu ngày trong kỳ</p>}
                  />
                  <MetricCard
                    label="Trùng lặp đã chặn"
                    value={`${s.duplicates_blocked} bản ghi`}
                    icon={<Copy className="h-6 w-6" />}
                    definition={{ formula: d.definitions.duplicates, source: "Biên nhận webhook và lỗi DUPLICATE_EVENT của job đồng bộ", asOf: state.meta?.data_as_of ? dateTime(state.meta.data_as_of) : null }}
                    footnote={<p className="mt-1 text-xs text-muted">Sự kiện gửi lại đã khử trùng, không vào kho</p>}
                  />
                  <MetricCard
                    label="Đối soát chi tiêu"
                    value={rec.delta_ratio === null ? "N/A" : `Chênh lệch ${percent(Math.abs(rec.delta_ratio), 1)}`}
                    icon={<Database className="h-6 w-6" />}
                    definition={{ formula: d.definitions.reconciliation, na: "Chưa có số liệu cấp quảng cáo để đối chiếu trong kỳ", asOf: state.meta?.data_as_of ? dateTime(state.meta.data_as_of) : null }}
                    footnote={rec.within_tolerance === null ? <p className="mt-1 text-xs text-muted">Chưa đo được trong kỳ</p> : rec.within_tolerance ? <p className="mt-1 text-xs font-semibold text-success">Trong ngưỡng chính sách từng nguồn</p> : <p className="mt-1 text-xs font-semibold text-danger">Vượt ngưỡng ở ít nhất một nguồn</p>}
                  />
                </div>

                <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,0.8fr)]">
                  <Card title="Độ đầy đủ số liệu chi tiêu theo ngày" subtitle={`Tài khoản có số liệu / tài khoản kỳ vọng, ${d.period.label}`}>
                    {d.trend.length ? (
                      <LineChart
                        labels={d.trend.map((t) => shortDate(t.date))}
                        series={[{ key: "ratio", label: "Độ đầy đủ", color: "var(--color-primary)", values: d.trend.map((t) => t.ratio), area: true }]}
                        yFormat={(v) => percent(v, 0)}
                        highlightLast
                        height={220}
                        summary={`Độ đầy đủ theo ngày từ ${shortDate(d.trend[0].date)} đến ${shortDate(d.trend[d.trend.length - 1].date)}. Ngày thấp nhất ${percent(Math.min(...d.trend.map((t) => t.ratio ?? 1)), 1)}.`}
                      />
                    ) : (
                      <EmptyState title="Chưa có ngày hoàn chỉnh trong kỳ" description="Ngày hôm nay chưa kết thúc nên chưa tính độ đầy đủ." />
                    )}
                  </Card>
                  <Card title={`Dữ liệu trễ cần xử lý (${d.delayed.length})`} icon={<Clock3 className="h-5 w-5" />}>
                    {d.delayed.length ? (
                      <ul className="divide-y divide-border">
                        {d.delayed.map((x) => (
                          <li key={x.source_id}>
                            <button type="button" onClick={() => setF({ source: x.source_id })} className="flex w-full items-center gap-3 py-3 text-left hover:bg-subtle/60 focus-visible:outline-2 focus-visible:outline-primary">
                              <SourceIcon providerKey={x.provider_key} size={24} />
                              <span className="min-w-0 flex-1">
                                <b className="block text-sm text-navy">{x.name}</b>
                                <span className="text-xs text-muted">Watermark {x.watermark ? dateTime(x.watermark) : "chưa có"} · ngưỡng {x.threshold_hours} giờ</span>
                              </span>
                              <StatusBadge tone="danger" icon={<AlertTriangle className="h-3.5 w-3.5" aria-hidden />}>{x.late_hours === null ? "Chưa đồng bộ" : `Trễ ${hoursLabel(x.late_hours)}`}</StatusBadge>
                              <ChevronRight className="h-4 w-4 text-muted" aria-hidden />
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-sm text-muted">Không có nguồn nào trễ hơn ngưỡng.</p>
                    )}
                  </Card>
                  <Card title="Hành động nhanh" icon={<Zap className="h-5 w-5" />}>
                    <div className="space-y-2">
                      {[
                        { id: "dq-sources", label: "Kiểm tra nguồn", icon: <Database className="h-4 w-4" aria-hidden /> },
                        { id: "dq-findings", label: "Phân công lỗi", icon: <UserPlus className="h-4 w-4" aria-hidden /> },
                        { id: "dq-blocked", label: "Xem ảnh hưởng quyết định", icon: <ShieldAlert className="h-4 w-4" aria-hidden /> }
                      ].map((a) => (
                        <button key={a.id} type="button" onClick={() => scrollTo(a.id)} className="flex w-full items-center gap-2 rounded-md border border-border px-3 py-2.5 text-left text-sm font-semibold text-navy hover:border-primary/50 focus-visible:outline-2 focus-visible:outline-primary">
                          <span className="text-primary">{a.icon}</span>
                          <span className="flex-1">{a.label}</span>
                          <ChevronRight className="h-4 w-4 text-muted" aria-hidden />
                        </button>
                      ))}
                    </div>
                  </Card>
                </div>

                <Card
                  title="Đối soát chi tiêu theo nguồn"
                  icon={<Database className="h-5 w-5" />}
                  subtitle={`Tổng cấp chiến dịch ${moneyFull(rec.system_minor)} · tổng cấp quảng cáo ${moneyFull(rec.reconciled_minor)} · chênh lệch ${moneyFull(rec.delta_minor)}${rec.delta_ratio === null ? "" : ` (${percent(rec.delta_ratio, 2)})`}`}
                >
                  <DataTable
                    columns={[
                      { key: "source", header: "Nguồn dữ liệu", cell: (x: QualitySource) => <span className="flex items-center gap-2"><PlatformIcon provider={x.reconciliation!.provider} withLabel /></span> },
                      { key: "sys", header: "Chi tiêu cấp chiến dịch (đ)", align: "right", cell: (x: QualitySource) => moneyFull(x.reconciliation!.campaign_spend_minor) },
                      { key: "rec", header: "Tổng cấp quảng cáo (đ)", align: "right", cell: (x: QualitySource) => moneyFull(x.reconciliation!.ad_spend_minor) },
                      { key: "delta", header: "Chênh lệch (đ)", align: "right", cell: (x: QualitySource) => moneyFull(x.reconciliation!.delta_minor) },
                      { key: "pct", header: "Chênh lệch (%)", align: "right", cell: (x: QualitySource) => (x.reconciliation!.delta_ratio === null ? "N/A" : percent(x.reconciliation!.delta_ratio, 2)) },
                      {
                        key: "status",
                        header: "Trạng thái",
                        cell: (x: QualitySource) => {
                          const r = x.reconciliation!;
                          if (r.delta_ratio === null) return <StatusBadge tone="neutral">Chưa đối chiếu</StatusBadge>;
                          if (r.delta_ratio === 0) return <StatusBadge tone="success">Khớp</StatusBadge>;
                          return Math.abs(r.delta_ratio) <= r.tolerance ? <StatusBadge tone="warning">Chênh lệch (≤ {percent(r.tolerance, 0)})</StatusBadge> : <StatusBadge tone="danger">Vượt ngưỡng {percent(r.tolerance, 0)}</StatusBadge>;
                        }
                      }
                    ]}
                    rows={d.sources.filter((x) => x.reconciliation && x.state !== "disconnected")}
                    rowKey={(x) => x.id}
                    dense
                    caption="Đối soát chi tiêu theo nguồn"
                    footer={{ source: "metric_facts cấp chiến dịch và cấp quảng cáo", asOf: state.meta?.data_as_of ? dateTime(state.meta.data_as_of) : null }}
                    empty={<div className="py-4 text-center text-sm text-muted">Chưa có nguồn số liệu quảng cáo đang kết nối.</div>}
                  />
                </Card>

                <Card id="dq-sources" title="Điểm chất lượng theo nguồn" subtitle="Bấm một nguồn để xem chi tiết kiểm tra, độ đầy đủ theo tài khoản và lịch sử đồng bộ.">
                  <DataTable
                    columns={sourceCols}
                    rows={d.sources}
                    rowKey={(x) => x.id}
                    onRowClick={(x) => setF({ source: x.id })}
                    caption="Điểm chất lượng theo nguồn"
                    footer={{ total: d.sources.length, source: "Chính sách chất lượng từng nguồn", asOf: state.meta?.data_as_of ? dateTime(state.meta.data_as_of) : null }}
                    mobileCard={(x) => (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2"><span className="flex items-center gap-2 font-semibold text-navy"><SourceIcon providerKey={x.provider_key} />{x.type_label}</span>{qualityStateBadge(x.state)}</div>
                        <p className="text-xs text-muted">{x.checks.filter((c) => c.applicable && c.passed === false).map((c) => c.label).join(", ") || "Mọi kiểm tra áp dụng đều đạt"}</p>
                      </div>
                    )}
                  />
                </Card>

                <Card id="dq-blocked" title={`Quyết định đang bị chặn (${d.blocked_decisions.length})`} icon={<Ban className="h-5 w-5" />} subtitle="Chỉ quyết định phụ thuộc nguồn lỗi (và đúng tài khoản thiếu dữ liệu) bị chặn. Đọc số liệu các tài khoản khác không bị ảnh hưởng.">
                  {d.blocked_decisions.length ? (
                    <ul className="divide-y divide-border">
                      {d.blocked_decisions.map((b) => (
                        <li key={`${b.type}-${b.id}`} className="flex flex-wrap items-start justify-between gap-3 py-3">
                          <div className="min-w-0 flex-1">
                            <p className="flex flex-wrap items-center gap-2">
                              {b.provider ? <PlatformIcon provider={b.provider} size={16} /> : null}
                              <Link href={b.href} className="font-semibold text-navy hover:text-primary">{b.title}</Link>
                              <StatusBadge tone="neutral" icon={false}>{b.type === "recommendation" ? "Đề xuất" : "Quy tắc tự động"}</StatusBadge>
                            </p>
                            <p className="mt-0.5 text-xs text-muted">
                              {b.sources.length ? b.sources.map((x) => `${x.source_name}: ${x.message_vi}`).join(" · ") : b.recorded_blocked_reason}
                              {b.account_name ? ` · Tài khoản ${b.account_name}` : ""}
                            </p>
                          </div>
                          <StatusBadge tone="danger">Bị chặn</StatusBadge>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-muted">Không có quyết định nào bị chặn bởi chất lượng dữ liệu.</p>
                  )}
                </Card>

                <Card
                  id="dq-findings"
                  title={`Danh sách sự cố (${d.findings.length})`}
                  icon={<AlertTriangle className="h-5 w-5" />}
                  actions={
                    <>
                      <label htmlFor="flt-sev" className="sr-only">Mức độ</label>
                      <Select id="flt-sev" className="h-9 w-40" value={f.severity} onChange={(e) => setF({ severity: e.target.value })}>
                        <option value="">Tất cả mức độ</option>
                        <option value="P1">Cao</option>
                        <option value="P2">Trung bình</option>
                        <option value="P3">Thấp</option>
                      </Select>
                      <label htmlFor="flt-state" className="sr-only">Trạng thái</label>
                      <Select id="flt-state" className="h-9 w-40" value={f.state} onChange={(e) => setF({ state: e.target.value })}>
                        <option value="">Tất cả trạng thái</option>
                        <option value="open">Mới ({d.finding_counts.open ?? 0})</option>
                        <option value="assigned">Đang xử lý ({d.finding_counts.assigned ?? 0})</option>
                        <option value="resolved">Đã khắc phục ({d.finding_counts.resolved ?? 0})</option>
                      </Select>
                    </>
                  }
                >
                  <DataTable
                    columns={findingCols}
                    rows={d.findings}
                    rowKey={(x) => x.id}
                    onRowClick={(x) => setF({ source: x.source_id })}
                    caption="Danh sách sự cố chất lượng dữ liệu"
                    footer={{ total: d.findings.length, source: "quality_findings" }}
                    empty={<div className="py-6 text-center text-sm text-muted">Không có sự cố khớp bộ lọc. {f.severity || f.state ? <button type="button" className="font-semibold text-primary hover:underline" onClick={() => setF({ severity: null, state: null })}>Xoá bộ lọc</button> : null}</div>}
                    mobileCard={(x) => (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2"><StatusBadge tone={SEVERITY[x.severity]?.tone ?? "neutral"}>{SEVERITY[x.severity]?.label}</StatusBadge><StatusBadge tone={findingTone(x.state)}>{x.state_label}</StatusBadge></div>
                        <p className="font-semibold text-navy">{x.title}</p>
                        <p className="text-xs text-muted">{x.source_name} · {x.assignee ? x.assignee.name : "Chưa phân công"}</p>
                      </div>
                    )}
                  />
                </Card>

                {assignFor ? <AssignModal finding={assignFor} members={d.members} onClose={() => setAssignFor(null)} onDone={(name) => { toast.push({ tone: "success", title: `Đã phân công cho ${name}`, detail: assignFor.title }); setAssignFor(null); state.reload(); }} /> : null}
                {rerunOpen ? <RerunModal data={d} period={f.period} onClose={() => setRerunOpen(false)} onDone={() => state.reload()} /> : null}
              </div>
            );
          }}
        </ApiState>
      </div>
      <SourceDetailDrawer sourceId={f.source || null} onClose={() => setF({ source: null })} />
    </>
  );
}

function AssignModal({ finding, members, onClose, onDone }: { finding: Finding; members: QualityData["members"]; onClose: () => void; onDone: (name: string) => void }) {
  const [who, setWho] = React.useState(finding.assignee?.id ?? "");
  const assign = useAction(async (key: string) => (await api.post<{ assignee: { name: string } }>(`/quality-findings/${finding.id}/assign`, { assignee_id: who, version: finding.version }, key)).data);
  return (
    <Modal
      open
      onClose={onClose}
      title="Phân công xử lý sự cố"
      size="sm"
      footer={
        <>
          <Button onClick={onClose}>Huỷ</Button>
          <Button
            variant="primary"
            loading={assign.pending}
            disabledReason={!who ? "Chọn người xử lý" : who === finding.assignee?.id ? "Người này đang xử lý" : null}
            onClick={async () => {
              const r = await assign.run();
              if (r) onDone(r.assignee.name);
            }}
          >
            Phân công
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <p><b className="text-navy">{finding.title}</b></p>
        <p className="text-xs text-muted">{finding.source_name} · {finding.check_label} · {SEVERITY[finding.severity]?.label}</p>
        {assign.error ? <Notice tone="danger">{assign.error.fieldErrors?.assignee_id ?? assign.error.message}</Notice> : null}
        <Field label="Người xử lý" htmlFor="asg-who" required hint="Chỉ thành viên đang hoạt động có quyền xem dữ liệu.">
          <Select id="asg-who" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">Chọn thành viên</option>
            {members.map((m) => <option key={m.id} value={m.id}>{m.name} · {m.email}</option>)}
          </Select>
        </Field>
      </div>
    </Modal>
  );
}

function RerunModal({ data, period, onClose, onDone }: { data: QualityData; period: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [doneIds, setDoneIds] = React.useState<string[]>([]);
  const rerun = useAction(async (key: string, id: string) => (await api.post<{ jobs: { sync_job_id: string; window_start: string; window_end: string }[]; missing_days: string[]; kind: string }>(`/data-sources/${id}/rerun`, { period }, key)).data);
  const rows = data.sources.filter((s) => s.state !== "disconnected");
  return (
    <Modal open onClose={onClose} title="Chạy lại đồng bộ phạm vi thiếu" size="lg" footer={<Button onClick={onClose}>Đóng</Button>}>
      <div className="space-y-3">
        <Notice tone="info">Chỉ chạy lại đúng các ngày thiếu (hoặc từ watermark nếu nguồn trễ), không kéo lại toàn bộ lịch sử. Ngày thiếu do token hết hạn cần uỷ quyền lại trước.</Notice>
        {rerun.error ? <Notice tone="danger">{rerun.error.message}</Notice> : null}
        <ul className="divide-y divide-border rounded-lg border border-border">
          {rows.map((s) => {
            const done = doneIds.includes(s.id);
            return (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 text-sm">
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  <SourceIcon providerKey={s.provider_key} />
                  <span className="min-w-0">
                    <b className="block text-navy">{s.name}</b>
                    <span className="text-xs text-muted">
                      {s.rerun.available
                        ? s.rerun.kind === "missing_days"
                          ? `Ngày thiếu: ${s.rerun.ranges.flatMap((r) => r.days).map(shortDate).join(", ")}`
                          : `Từ watermark ${shortDate(s.rerun.ranges[0].start)} đến ${shortDate(s.rerun.ranges[0].end)}`
                        : s.rerun.reason}
                    </span>
                  </span>
                </span>
                <Button
                  size="sm"
                  variant={s.rerun.available ? "primary" : "secondary"}
                  icon={<RefreshCw className="h-3.5 w-3.5" />}
                  loading={rerun.pending}
                  disabledReason={done ? "Đã xếp hàng, xem lịch sử đồng bộ" : s.rerun.available ? null : s.rerun.reason ?? "Không có phạm vi thiếu"}
                  onClick={async () => {
                    const r = await rerun.run(s.id);
                    if (r) {
                      setDoneIds((x) => [...x, s.id]);
                      toast.push({ tone: "success", title: `Đã xếp hàng ${r.jobs.length} lần đồng bộ cho ${s.name}`, detail: `Phạm vi: ${r.jobs.map((j) => `${shortDate(j.window_start)} đến ${shortDate(j.window_end)}`).join("; ")}. Kết quả hiện ở lịch sử đồng bộ.` });
                      onDone();
                    }
                  }}
                >
                  Chạy lại
                </Button>
              </li>
            );
          })}
        </ul>
      </div>
    </Modal>
  );
}
