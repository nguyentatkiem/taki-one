"use client";
/**
 * G4 · S22 Bộ quy tắc thuế và bảo hiểm: console rule pack theo phiên bản (nguồn R03-R06, đối tượng, hiệu lực, basis),
 * tab TNCN/BHXH/BHYT/BHTN/Lương tối thiểu, validate bằng regression của engine, so sánh phiên bản, kích hoạt theo ngày
 * qua người rà soát khác người lập. Chưa xác minh → chỉ minh hoạ, không kích hoạt; thiếu dữ liệu ghi rõ, không bịa tỷ lệ.
 */
import * as React from "react";
import { CalendarDays, ExternalLink, FileText, GitCompare, Info, Layers, Plus, Scale, Trash2, Upload, UserCheck } from "lucide-react";
import { Button, Card, EmptyState, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Tabs, Textarea, Toggle, cn, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ApprovalDialog, Money, useStepUp } from "@/components/common";
import { api, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { date, dateTime, ratioPct } from "@/lib/format";
import { Hash } from "./g4-common";

interface RuleRow { tab: string; code: string; name: string; value: string | null; subject: string; effective_from: string | null; basis: string; status: string; source_ref: string | null }
interface Pack {
  id: string; code: string; name: string; revision: number; jurisdiction: string; status: string; verified: boolean; demo_only: boolean; badge: string | null;
  effective_from: string | null; effective_to: string | null; activate_from: string | null; basis: string;
  data: { pit: { personal_relief: string; dependant_relief: string; brackets: { upto: string | null; rate: string }[]; non_resident_rate: string; ot_premium_exempt: boolean }; insurance: { employee: { code: string; label: string; rate: string }[]; employer: { code: string; label: string; rate: string }[]; base_cap: string | null; base_floor: string | null }; overtime: Record<string, string> };
  sources: { ref: string; title: string; url: string; checked_at: string }[]; subject_scope: { residency?: string; contract?: string[]; note?: string }; regression_cases: { name: string; taxable_income: string; expected_pit: string }[];
  validation_result: { passed?: number; failed?: number; ran_at?: string; note?: string } | null; completeness: { ok: boolean; missing: string[] }; structural_issues: string[]; rules: RuleRow[];
  created_by: { id: string; name: string }; reviewed_by: { id: string; name: string } | null; reviewed_at: string | null; activated_by: { id: string; name: string } | null; activated_at: string | null; created_at: string; version: number;
  base_pack_id: string | null; change_note: string | null; content_hash: string; pending_approval: { id: string; subject_hash: string; requested_by: string; requested_by_id: string } | null;
  validations: { id: string; revision: number; passed: number; failed: number; outcome: string; ran_by: string; ran_at: string }[]; used_by_locked_runs: number; activation: { allowed: boolean; reasons: string[] };
}
interface PacksData { packs: Pack[]; connectors: { id: string; kind: string; name: string; status: string; verified: boolean }[]; agent_rule: string }

const TABS = [{ key: "pit", label: "TNCN" }, { key: "bhxh", label: "BHXH" }, { key: "bhyt", label: "BHYT" }, { key: "bhtn", label: "BHTN" }, { key: "min_wage", label: "Lương tối thiểu" }] as const;
type TabKey = (typeof TABS)[number]["key"];
const STATUS_TEXT: Record<string, string> = { draft: "Nháp", validated: "Đã chạy regression", reviewed: "Đã rà soát", active: "Đang hiệu lực", retired: "Ngừng dùng", needs_review: "Cần xem xét" };

function fmtValue(r: RuleRow): React.ReactNode {
  if (r.value === null) return <span className="text-muted">Chưa có dữ liệu (cần nạp theo nguồn)</span>;
  if (/^0(\.\d+)?$|^1(\.0+)?$/.test(r.value)) return ratioPct(r.value, 2);
  if (/^\d+$/.test(r.value)) return <Money value={r.value} />;
  return r.value;
}

export function RulePacksScreen() {
  const { can, session } = useSession();
  const toast = useToast();
  const [f, setF] = useUrlState({ pack: "", tab: "pit", rule: "" });
  const state = useApi<PacksData>("/rule-packs");
  const [create, setCreate] = React.useState(false);
  const [compare, setCompare] = React.useState(false);
  const [activate, setActivate] = React.useState(false);
  const [review, setReview] = React.useState(false);
  const stepUp = useStepUp();
  const validate = useAction(async (key: string, p: Pack) => api.post<{ status: string; passed: number; failed: number; completeness: { missing: string[] } }>(`/rule-packs/${p.id}/validate`, { expected_version: p.version }, key));
  const decide = useAction(async (key: string, p: Pack, d: "approved" | "rejected", reason: string) => api.post(`/rule-packs/${p.id}/review`, { decision: d, reason: reason || undefined, expected_subject_hash: p.pending_approval!.subject_hash }, key));
  return (
    <div className="space-y-5">
      <ApiState state={state}>
        {(d) => {
          const p = d.packs.find((x) => x.id === f.pack) ?? d.packs.find((x) => x.status === "active") ?? d.packs.find((x) => x.status === "reviewed") ?? d.packs[0];
          if (!p) return <><PageHeader title="Bộ quy tắc thuế và bảo hiểm" /><EmptyState title="Chưa có bộ quy tắc" /></>;
          const rules = p.rules.filter((r) => r.tab === f.tab);
          const rule = rules.find((r) => r.code === f.rule) ?? rules[0] ?? null;
          const siblings = d.packs.filter((x) => x.code === p.code).sort((a, b) => b.revision - a.revision);
          const reviewReason = !can("rulepack.review") ? "Chỉ người rà soát (kế toán) quyết định" : p.pending_approval?.requested_by_id === session?.user.id || p.created_by.id === session?.user.id ? "Người lập không tự rà soát" : null;
          return (
            <>
              <PageHeader
                title="Bộ quy tắc thuế và bảo hiểm"
                subtitle="Quản lý quy tắc theo quốc gia, đối tượng và hiệu lực cùng nguồn và người kiểm tra."
                actions={<>
                  <Select aria-label="Chọn bộ quy tắc" className="w-72" value={p.id} onChange={(e) => setF({ pack: e.target.value, rule: null })}>{d.packs.map((x) => <option key={x.id} value={x.id}>{x.name} (r{x.revision}, {STATUS_TEXT[x.status] ?? x.status})</option>)}</Select>
                  <Button variant="primary" icon={<Upload className="h-4 w-4" />} onClick={() => setCreate(true)} disabledReason={can("rulepack.manage") ? null : "Chỉ chuyên viên lập bộ quy tắc"}>Nạp văn bản</Button>
                </>}
              />
              <section className="grid grid-cols-1 gap-4 rounded-lg border border-border bg-surface p-5 shadow-card lg:grid-cols-[2fr_1fr_1fr_1fr_1fr]">
                <div className="flex items-start gap-3">
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary"><Layers className="h-6 w-6" aria-hidden /></span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2"><p className="text-xl font-extrabold text-navy">{p.code} r{p.revision}</p><StatusBadge tone="info" icon={false}>{p.jurisdiction === "VN" ? "Việt Nam (VN)" : p.jurisdiction}</StatusBadge></div>
                    <p className="text-sm text-muted">{p.name}</p>
                    {p.change_note ? <p className="text-xs text-muted">Thay đổi: {p.change_note}</p> : null}
                  </div>
                </div>
                <div><p className="text-xs text-muted">Trạng thái bộ quy tắc</p><div className="mt-1 flex flex-wrap gap-1">{p.verified ? <StatusBadge tone="success">Đã xác minh</StatusBadge> : <StatusBadge tone="warning">Cần chuyên viên xác minh</StatusBadge>}<StatusBadge tone={p.status === "needs_review" ? "danger" : p.status === "active" ? "success" : "neutral"}>{STATUS_TEXT[p.status] ?? p.status}</StatusBadge></div>{p.badge ? <p className="mt-1 text-[11px] text-warning">{p.badge}</p> : null}</div>
                <div><p className="text-xs text-muted">Kích hoạt áp dụng</p><div className="mt-1 flex items-center gap-2"><Toggle label="Kích hoạt bộ quy tắc" checked={p.status === "active"} disabled={p.status === "active" || !p.activation.allowed || !can("rulepack.manage")} disabledReason={p.activation.reasons.join("; ") || (can("rulepack.manage") ? undefined : "Thiếu quyền")} onChange={() => setActivate(true)} /><span className="text-sm">{p.status === "active" ? "Đang áp dụng" : "Chưa kích hoạt"}</span></div>{!p.activation.allowed && p.status !== "active" ? <p className="mt-1 text-[11px] text-muted">{p.activation.reasons[0]}</p> : null}</div>
                <div><p className="text-xs text-muted">Người kiểm tra</p><p className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-navy"><UserCheck className="h-4 w-4 text-muted" aria-hidden />{p.reviewed_by?.name ?? "Chưa rà soát"}</p><p className="text-[11px] text-muted">Người lập: {p.created_by.name}</p></div>
                <div><p className="text-xs text-muted">Hiệu lực dự kiến</p><p className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-navy"><CalendarDays className="h-4 w-4 text-muted" aria-hidden />Từ {date(p.activate_from ?? p.effective_from)}</p><p className="text-[11px] text-muted">{p.basis === "payment_date" ? "Áp theo ngày chi trả" : "Áp theo kỳ hưởng"}{p.effective_to ? ` · đến trước ${date(p.effective_to)}` : ""}</p></div>
              </section>
              {p.pending_approval ? <Notice tone="warning" title="Đang chờ rà soát và kích hoạt">Gửi bởi {p.pending_approval.requested_by}; kích hoạt từ {date(p.activate_from)}. <Button size="sm" variant="link" onClick={() => setReview(true)} disabledReason={reviewReason}>Mở hộp rà soát</Button></Notice> : null}
              {!p.completeness.ok ? <Notice tone="danger" title="Cần xem xét: chặn tính lương">Thiếu {p.completeness.missing.join(", ")}.</Notice> : null}
              <Tabs value={f.tab as TabKey} onChange={(v) => setF({ tab: v, rule: null })} tabs={TABS.map((t) => ({ key: t.key, label: t.label }))} />
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1.7fr_1fr]">
                <div className="space-y-5">
                  <Card title="Nguồn quy định pháp lý (văn bản gốc)" icon={<FileText className="h-5 w-5" />} actions={<Button icon={<GitCompare className="h-4 w-4" />} onClick={() => setCompare(true)} disabledReason={d.packs.length > 1 ? null : "Chỉ có một phiên bản"}>So sánh phiên bản</Button>}>
                    {p.sources.length ? (
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                        {p.sources.map((s, i) => (
                          <div key={s.ref} className={cn("flex flex-col gap-2 rounded-lg border p-3", i === 0 ? "border-primary" : "border-border")}>
                            <p className="flex items-center gap-2 font-bold text-navy"><FileText className="h-4 w-4 text-primary" aria-hidden />{s.ref}</p>
                            <p className="text-sm text-text">{s.title}</p>
                            <StatusBadge tone={i === 0 ? "success" : "neutral"}>{i === 0 ? "Nguồn chính" : "Nguồn tham chiếu"}</StatusBadge>
                            <p className="text-[11px] text-muted">Kiểm tra ngày {date(s.checked_at)}</p>
                            <a href={s.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">Xem văn bản <ExternalLink className="h-3.5 w-3.5" aria-hidden /></a>
                          </div>
                        ))}
                      </div>
                    ) : <EmptyState title="Chưa có nguồn văn bản" description="Bộ quy tắc thiếu nguồn: trạng thái cần xem xét và bị chặn khỏi tính lương." />}
                    <p className="mt-3 text-xs text-muted">Nguồn là căn cứ tham khảo tại ngày kiểm tra, không phải chứng nhận đã hợp nhất mọi văn bản liên quan.</p>
                  </Card>
                  <Card title={`Danh sách quy tắc ${TABS.find((t) => t.key === f.tab)?.label ?? ""} trong bộ quy tắc`} icon={<Scale className="h-5 w-5" />} actions={<span className="text-xs text-muted">Đối tượng: {p.subject_scope.residency === "resident" ? "Cá nhân cư trú" : p.subject_scope.residency ?? "chưa xác định"}{p.subject_scope.contract?.length ? ` · ${p.subject_scope.contract.join(", ")}` : ""}</span>}>
                    {rules.length ? (
                      <div className="overflow-x-auto rounded-lg border border-border">
                        <table className="w-full text-sm">
                          <thead className="bg-table-head"><tr><th className="px-3 py-2 text-left">Mã quy tắc</th><th className="px-3 py-2 text-left">Tên quy tắc</th><th className="px-3 py-2 text-right">Giá trị</th><th className="px-3 py-2 text-left">Đối tượng</th><th className="px-3 py-2 text-left">Hiệu lực</th><th className="px-3 py-2 text-left">Trạng thái</th></tr></thead>
                          <tbody>{rules.map((r) => <tr key={r.code} onClick={() => setF({ rule: r.code })} className={cn("cursor-pointer border-t border-border hover:bg-primary-soft/40", rule?.code === r.code && "bg-primary-soft/50")}><td className="px-3 py-2 font-semibold"><button type="button" className="text-left text-navy focus-visible:outline-2 focus-visible:outline-primary" onClick={() => setF({ rule: r.code })}>{r.code}</button></td><td className="px-3 py-2">{r.name}</td><td className="px-3 py-2 text-right">{fmtValue(r)}</td><td className="px-3 py-2">{r.subject}</td><td className="px-3 py-2">{date(r.effective_from)}</td><td className="px-3 py-2">{p.verified ? <StatusBadge tone="success">Đã xác minh</StatusBadge> : <StatusBadge tone="warning">Cần chuyên viên xác minh</StatusBadge>}</td></tr>)}</tbody>
                        </table>
                      </div>
                    ) : <EmptyState title="Không có quy tắc ở nhóm này" />}
                  </Card>
                </div>
                <div className="space-y-5">
                  <Card title="Chi tiết quy tắc" icon={<Info className="h-5 w-5" />} actions={<Button size="sm" loading={validate.pending} disabledReason={can("rulepack.manage") || can("rulepack.review") ? null : "Thiếu quyền"} onClick={async () => { const r = await validate.run(p); if (r) { toast.push({ tone: r.data.status === "needs_review" ? "warning" : "success", title: `Regression: ${r.data.passed} đạt, ${r.data.failed} lỗi`, detail: r.data.completeness.missing.length ? `Thiếu: ${r.data.completeness.missing.join(", ")}` : undefined }); state.reload(); } }}>Chạy regression</Button>}>
                    {rule ? (
                      <div className="space-y-3">
                        <div className="rounded-lg bg-primary-soft/50 p-3"><p className="text-lg font-bold text-navy">{rule.code}</p><p className="text-sm">{rule.name}</p></div>
                        <KeyValue items={[{ label: "Quốc gia", value: p.jurisdiction === "VN" ? "Việt Nam (VN)" : p.jurisdiction }, { label: "Đối tượng áp dụng", value: rule.subject }, { label: "Giá trị", value: fmtValue(rule) }, { label: "Ngày hiệu lực", value: date(rule.effective_from) }, { label: "Căn cứ áp dụng", value: rule.basis }, { label: "Nguồn quy định", value: rule.source_ref ? `${rule.source_ref}: ${p.sources.find((s) => s.ref === rule.source_ref)?.title ?? ""}` : "Chưa gắn nguồn" }, { label: "Người kiểm tra", value: p.reviewed_by?.name ?? "Chưa rà soát" }, { label: "Cập nhật gần nhất", value: dateTime(p.reviewed_at ?? p.created_at) }]} />
                      </div>
                    ) : <EmptyState title="Chọn một quy tắc" />}
                    {p.validation_result ? <p className="mt-3 text-xs text-muted">Regression gần nhất: {p.validation_result.passed ?? 0} đạt, {p.validation_result.failed ?? 0} lỗi ({dateTime(p.validation_result.ran_at)}). {p.validation_result.note}</p> : <p className="mt-3 text-xs text-muted">Chưa chạy regression.</p>}
                    {p.structural_issues.length ? <Notice className="mt-2" tone="danger">{p.structural_issues.join("; ")}</Notice> : null}
                  </Card>
                  <Card title="Lịch sử phiên bản quy tắc">
                    <ol className="space-y-3">
                      {siblings.map((x) => (
                        <li key={x.id} className="flex items-start gap-3">
                          <span className={cn("mt-1 h-3 w-3 shrink-0 rounded-full border-2", x.id === p.id ? "border-primary bg-primary" : "border-border-strong")} aria-hidden />
                          <div className="min-w-0 flex-1"><button type="button" className="text-left font-semibold text-navy hover:text-primary" onClick={() => setF({ pack: x.id, rule: null })}>r{x.revision} · {x.name}</button><p className="text-xs text-muted">{dateTime(x.created_at)} · bởi {x.created_by.name}</p></div>
                          <StatusBadge tone={x.status === "active" ? "success" : x.status === "needs_review" ? "danger" : x.status === "reviewed" ? "info" : "neutral"}>{STATUS_TEXT[x.status] ?? x.status}</StatusBadge>
                        </li>
                      ))}
                    </ol>
                    {p.validations.length ? <div className="mt-4"><p className="mb-1 text-sm font-semibold text-navy">Các lần chạy regression</p><ul className="space-y-1 text-xs">{p.validations.map((v) => <li key={v.id}>{dateTime(v.ran_at)} · {v.ran_by}: {v.passed} đạt, {v.failed} lỗi → {v.outcome === "validated" ? "đạt" : v.outcome === "needs_review" ? "cần xem xét" : "chỉ thông tin"}</li>)}</ul></div> : null}
                    <p className="mt-3 text-xs text-muted">Kỳ lương đã khoá giữ đúng phiên bản đã dùng ({p.used_by_locked_runs} kỳ khoá dùng bộ này); thay bộ quy tắc không tự chạy lại kỳ đã khoá.</p>
                  </Card>
                </div>
              </div>
              <MetaBar meta={state.meta} onRefresh={state.reload} />
              <Notice tone="info">{d.agent_rule}</Notice>
              <CreateVersionDialog open={create} onClose={() => setCreate(false)} packs={d.packs} base={p} onCreated={(id) => { setCreate(false); setF({ pack: id }); state.reload(); }} />
              <CompareDialog open={compare} onClose={() => setCompare(false)} packs={d.packs} current={p} />
              <ActivateDialog open={activate} onClose={() => setActivate(false)} pack={p} onDone={() => { setActivate(false); state.reload(); }} />
              {p.pending_approval ? (
                <ApprovalDialog open={review} onClose={() => setReview(false)} pending={decide.pending} allowApprove={!reviewReason} approveDisabledReason={reviewReason}
                  subject={{ title: `Rà soát và kích hoạt ${p.name}`, target: `${p.code} r${p.revision} từ ${date(p.activate_from)}`, version: p.version, hash: p.pending_approval.subject_hash, warnings: p.verified ? [] : ["Chưa được chuyên viên xác minh"], evidence: <span>Nguồn: {p.sources.map((s) => s.ref).join(", ") || "chưa có"} · regression {p.validation_result?.passed ?? 0} đạt / {p.validation_result?.failed ?? 0} lỗi · mã <Hash value={p.content_hash} /></span> }}
                  onDecide={(x) => stepUp.ensure(async () => { if (await decide.run(p, x.decision, x.reason)) { setReview(false); toast.push({ tone: "success", title: x.decision === "approved" ? "Đã kích hoạt theo ngày; kỳ đã khoá không chạy lại" : "Đã từ chối kích hoạt" }); state.reload(); } })}
                />
              ) : null}
              {stepUp.dialog}
            </>
          );
        }}
      </ApiState>
    </div>
  );
}

function ActivateDialog({ open, onClose, pack, onDone }: { open: boolean; onClose: () => void; pack: Pack; onDone: () => void }) {
  const [from, setFrom] = React.useState("");
  const [reason, setReason] = React.useState("");
  React.useEffect(() => { if (open) { setFrom(pack.effective_from ?? ""); setReason(""); } }, [open, pack]);
  const act = useAction(async (key: string) => api.post(`/rule-packs/${pack.id}/activate`, { expected_version: pack.version, activate_from: from, reason }, key));
  return (
    <Modal open={open} onClose={onClose} title="Gửi rà soát và kích hoạt theo ngày" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={!from ? "Chọn ngày" : reason.trim().length < 5 ? "Lý do tối thiểu 5 ký tự" : null} onClick={async () => { if (await act.run()) onDone(); }}>Gửi người rà soát</Button></>}>
      <div className="space-y-3">
        <Notice tone="info">Người rà soát phải khác người lập. Không kích hoạt hồi tố; kỳ đã khoá giữ phiên bản cũ.</Notice>
        <Field label="Kích hoạt từ ngày" htmlFor="act-from"><Input id="act-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Lý do" htmlFor="act-why"><Textarea id="act-why" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function CompareDialog({ open, onClose, packs, current }: { open: boolean; onClose: () => void; packs: Pack[]; current: Pack }) {
  const others = packs.filter((x) => x.id !== current.id);
  const [other, setOther] = React.useState(others[0]?.id ?? "");
  React.useEffect(() => { if (open) setOther(others.find((x) => x.code === current.code)?.id ?? others[0]?.id ?? ""); }, [open, current]); // eslint-disable-line react-hooks/exhaustive-deps
  const o = packs.find((x) => x.id === other);
  const rows: [string, (p: Pack) => string][] = [
    ["Hiệu lực", (p) => `${p.effective_from ?? "?"} → ${p.effective_to ?? "chưa kết thúc"}`],
    ["Căn cứ áp dụng", (p) => (p.basis === "payment_date" ? "Ngày chi trả" : "Kỳ hưởng")],
    ["Đối tượng", (p) => `${p.subject_scope.residency ?? "chưa xác định"} ${p.subject_scope.contract?.join(", ") ?? ""}`],
    ["Giảm trừ bản thân", (p) => p.data.pit.personal_relief],
    ["Giảm trừ người phụ thuộc", (p) => p.data.pit.dependant_relief],
    ["Biểu thuế", (p) => p.data.pit.brackets.map((b) => `${b.upto ?? "∞"}:${b.rate}`).join(" | ")],
    ["Thuế suất không cư trú", (p) => p.data.pit.non_resident_rate],
    ["BH người lao động", (p) => p.data.insurance.employee.map((x) => `${x.code} ${x.rate}`).join(", ")],
    ["BH doanh nghiệp", (p) => p.data.insurance.employer.map((x) => `${x.code} ${x.rate}`).join(", ")],
    ["Trần nền BH", (p) => p.data.insurance.base_cap ?? "Không có dữ liệu"],
    ["Sàn nền BH", (p) => p.data.insurance.base_floor ?? "Không có dữ liệu"],
    ["Nguồn", (p) => p.sources.map((s) => s.ref).join(", ") || "Chưa có"]
  ];
  return (
    <Modal open={open} onClose={onClose} title="So sánh phiên bản bộ quy tắc" size="lg">
      <div className="space-y-3">
        <Field label="So với" htmlFor="cmp-other"><Select id="cmp-other" value={other} onChange={(e) => setOther(e.target.value)}>{others.map((x) => <option key={x.id} value={x.id}>{x.name} (r{x.revision})</option>)}</Select></Field>
        {o ? (
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-sm"><thead className="bg-table-head"><tr><th className="px-3 py-2 text-left">Hạng mục</th><th className="px-3 py-2 text-left">r{current.revision} (đang xem)</th><th className="px-3 py-2 text-left">r{o.revision}</th></tr></thead>
              <tbody>{rows.map(([k, fn]) => { const a = fn(current); const b = fn(o); return <tr key={k} className={cn("border-t border-border", a !== b && "bg-warning-soft/40")}><td className="px-3 py-2 font-semibold">{k}</td><td className="px-3 py-2 text-xs">{a}</td><td className="px-3 py-2 text-xs">{b}</td></tr>; })}</tbody>
            </table>
          </div>
        ) : null}
        <p className="text-xs text-muted">Dòng tô màu là khác biệt. Agent chỉ nêu khác biệt có chứng cứ; chuyên viên quyết định cách hiểu pháp lý.</p>
      </div>
    </Modal>
  );
}

function CreateVersionDialog({ open, onClose, packs, base, onCreated }: { open: boolean; onClose: () => void; packs: Pack[]; base: Pack; onCreated: (id: string) => void }) {
  const init = () => ({ base_pack_id: base.id, name: "", effective_from: "", basis: base.basis, change_note: "", residency: base.subject_scope.residency ?? "resident", contract: base.subject_scope.contract?.join(",") ?? "full_time,part_time", personal_relief: "", dependant_relief: "", insurance_base_cap: "", sources: base.sources.map((s) => ({ ...s })), cases: base.regression_cases.map((c) => ({ ...c })) });
  const [f, setF] = React.useState(init);
  React.useEffect(() => { if (open) setF(init()); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = useAction(async (key: string) => api.post<{ id: string; status: string; completeness: { missing: string[] } }>("/rule-pack-versions", {
    base_pack_id: f.base_pack_id, name: f.name, effective_from: f.effective_from, basis: f.basis, change_note: f.change_note,
    sources: f.sources.filter((s) => s.ref && s.url), subject_scope: { residency: f.residency, contract: f.contract.split(",").map((x) => x.trim()).filter(Boolean) },
    changes: { ...(f.personal_relief ? { personal_relief: f.personal_relief } : {}), ...(f.dependant_relief ? { dependant_relief: f.dependant_relief } : {}), ...(f.insurance_base_cap ? { insurance_base_cap: f.insurance_base_cap } : {}) },
    regression_cases: f.cases.filter((c) => c.name && c.taxable_income && c.expected_pit)
  }, key));
  const fe = (act.error as ApiError | null)?.fieldErrors ?? {};
  return (
    <Modal open={open} onClose={onClose} title="Nạp văn bản: tạo phiên bản bộ quy tắc" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={f.name.trim().length < 5 ? "Nhập tên" : !f.effective_from ? "Chọn ngày hiệu lực" : f.change_note.trim().length < 5 ? "Ghi chú thay đổi" : null} onClick={async () => { const r = await act.run(); if (r) onCreated(r.data.id); }}>Lưu phiên bản nháp</Button></>}>
      <div className="space-y-4">
        <Notice tone="info">Chỉ nhập giá trị có trong văn bản nguồn; thiếu nguồn hoặc đối tượng sẽ ở trạng thái cần xem xét và bị chặn khỏi tính lương.</Notice>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Field label="Dựa trên phiên bản" htmlFor="rv-base"><Select id="rv-base" value={f.base_pack_id} onChange={(e) => setF({ ...f, base_pack_id: e.target.value })}>{packs.map((x) => <option key={x.id} value={x.id}>{x.name} (r{x.revision})</option>)}</Select></Field>
          <Field label="Tên phiên bản" htmlFor="rv-name" required error={fe.name}><Input id="rv-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Hiệu lực từ" htmlFor="rv-from" required error={fe.effective_from}><Input id="rv-from" type="date" value={f.effective_from} onChange={(e) => setF({ ...f, effective_from: e.target.value })} /></Field>
          <Field label="Căn cứ áp dụng" htmlFor="rv-basis"><Select id="rv-basis" value={f.basis} onChange={(e) => setF({ ...f, basis: e.target.value })}><option value="payment_date">Theo ngày chi trả</option><option value="earning_period">Theo kỳ hưởng</option></Select></Field>
          <Field label="Đối tượng cư trú" htmlFor="rv-res"><Select id="rv-res" value={f.residency} onChange={(e) => setF({ ...f, residency: e.target.value })}><option value="resident">Cá nhân cư trú</option><option value="non_resident">Không cư trú</option><option value="all">Mọi đối tượng</option></Select></Field>
          <Field label="Loại hợp đồng (phân tách dấu phẩy)" htmlFor="rv-ct"><Input id="rv-ct" value={f.contract} onChange={(e) => setF({ ...f, contract: e.target.value })} /></Field>
        </div>
        <Field label="Ghi chú thay đổi" htmlFor="rv-note" required><Textarea id="rv-note" rows={2} value={f.change_note} onChange={(e) => setF({ ...f, change_note: e.target.value })} /></Field>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <Field label="Giảm trừ bản thân (để trống = giữ)" htmlFor="rv-pr" error={fe["changes.personal_relief"]}><Input id="rv-pr" inputMode="numeric" value={f.personal_relief} onChange={(e) => setF({ ...f, personal_relief: e.target.value })} /></Field>
          <Field label="Giảm trừ người phụ thuộc" htmlFor="rv-dr"><Input id="rv-dr" inputMode="numeric" value={f.dependant_relief} onChange={(e) => setF({ ...f, dependant_relief: e.target.value })} /></Field>
          <Field label="Trần nền đóng BH" htmlFor="rv-cap"><Input id="rv-cap" inputMode="numeric" value={f.insurance_base_cap} onChange={(e) => setF({ ...f, insurance_base_cap: e.target.value })} /></Field>
        </div>
        <div>
          <p className="mb-1 text-sm font-semibold text-navy">Nguồn văn bản</p>
          {f.sources.map((s, i) => (
            <div key={i} className="mb-2 grid grid-cols-1 gap-2 md:grid-cols-[70px_1fr_1.2fr_140px_auto]">
              <Input aria-label="Mã nguồn" value={s.ref} onChange={(e) => setF({ ...f, sources: f.sources.map((x, k) => (k === i ? { ...x, ref: e.target.value } : x)) })} />
              <Input aria-label="Tiêu đề" value={s.title} onChange={(e) => setF({ ...f, sources: f.sources.map((x, k) => (k === i ? { ...x, title: e.target.value } : x)) })} />
              <Input aria-label="URL" value={s.url} onChange={(e) => setF({ ...f, sources: f.sources.map((x, k) => (k === i ? { ...x, url: e.target.value } : x)) })} />
              <Input aria-label="Ngày kiểm tra" type="date" value={s.checked_at} onChange={(e) => setF({ ...f, sources: f.sources.map((x, k) => (k === i ? { ...x, checked_at: e.target.value } : x)) })} />
              <Button size="sm" variant="ghost" aria-label="Xoá nguồn" icon={<Trash2 className="h-4 w-4" />} onClick={() => setF({ ...f, sources: f.sources.filter((_, k) => k !== i) })}>{""}</Button>
            </div>
          ))}
          <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setF({ ...f, sources: [...f.sources, { ref: "", title: "", url: "https://", checked_at: "" }] })}>Thêm nguồn</Button>
          {fe.sources ? <p className="text-xs text-danger">{fe.sources}</p> : null}
        </div>
        <div>
          <p className="mb-1 text-sm font-semibold text-navy">Regression cases (thu nhập tính thuế → thuế kỳ vọng)</p>
          {f.cases.map((c, i) => (
            <div key={i} className="mb-2 grid grid-cols-1 gap-2 md:grid-cols-[1fr_160px_160px_auto]">
              <Input aria-label="Tên case" value={c.name} onChange={(e) => setF({ ...f, cases: f.cases.map((x, k) => (k === i ? { ...x, name: e.target.value } : x)) })} />
              <Input aria-label="Thu nhập tính thuế" inputMode="numeric" value={c.taxable_income} onChange={(e) => setF({ ...f, cases: f.cases.map((x, k) => (k === i ? { ...x, taxable_income: e.target.value } : x)) })} />
              <Input aria-label="Thuế kỳ vọng" inputMode="numeric" value={c.expected_pit} onChange={(e) => setF({ ...f, cases: f.cases.map((x, k) => (k === i ? { ...x, expected_pit: e.target.value } : x)) })} />
              <Button size="sm" variant="ghost" aria-label="Xoá case" icon={<Trash2 className="h-4 w-4" />} onClick={() => setF({ ...f, cases: f.cases.filter((_, k) => k !== i) })}>{""}</Button>
            </div>
          ))}
          <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setF({ ...f, cases: [...f.cases, { name: "", taxable_income: "", expected_pit: "" }] })}>Thêm case</Button>
        </div>
      </div>
    </Modal>
  );
}
