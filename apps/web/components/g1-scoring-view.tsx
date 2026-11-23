"use client";
/**
 * G1 · M08 Phân khúc và chấm điểm lead: bộ quy tắc đang hiệu lực (phù hợp tối đa fit_max, tương tác tối đa engagement_max), chạy thử trên
 * lead mẫu đọc được (điểm đang lưu / hiện hành / đề xuất), phân bố điểm, phiên bản; giám đốc (scoring.manage) tạo bản nháp, sửa điểm,
 * thêm/bỏ quy tắc, lưu nháp, chạy thử nháp và kích hoạt (có lý do) để tính lại điểm. Điểm là mức ưu tiên, không phải xác suất mua.
 */
import * as React from "react";
import { FilePlus2, FlaskConical, RefreshCw, Rocket, Save, X } from "lucide-react";
import { Button, Card, ConfirmDialog, DataTable, Field, ForbiddenState, LoadingBlock, Notice, Select, StatusBadge, Textarea, useToast, type Column, type Tone } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import type { MemberLite } from "@/components/common";
import { api, ApiError, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";
import { dmy, timeOf } from "@/lib/format";
import { AddRuleForm, CompareTable, DryRunSummary, RuleTable, type DryResultV, type FactV, type ScoreRuleV } from "@/components/g1-scoring-parts";

interface RuleSetV { id: string; version: number; status: "draft" | "active" | "retired"; fit_max: number; engagement_max: number; rules: ScoreRuleV[]; note: string | null; created_by: MemberLite | null; created_at: string | null; approved_by: MemberLite | null; activated_at: string | null }
interface ScoringResp { can_manage: boolean; active: RuleSetV | null; versions: RuleSetV[]; facts: FactV[]; sensitive_fields: string[]; distribution: { band: string; label: string; n: number }[]; stale_scores: number; meaning: string }
interface DryRunResp { rule_set: { id: string; version: number; status: string }; active_version: number; results: DryResultV[]; summary: { leads: number; increased: number; decreased: number; unchanged: number }; note: string }
interface LeadsResp { items: { id: string; code: string; display_name: string; status: string }[] }

interface Editing { id: string | null; version: number | null; rules: ScoreRuleV[]; note: string; dirty: boolean }

const RS_STATUS: Record<RuleSetV["status"], { label: string; tone: Tone }> = { draft: { label: "Bản nháp", tone: "warning" }, active: { label: "Đang hiệu lực", tone: "success" }, retired: { label: "Đã ngừng", tone: "neutral" } };

export function ScoringView() {
  const { session, canAny } = useSession();
  const toast = useToast();
  const allowed = canAny("lead.read", "scoring.manage");
  const st = useApi<ScoringResp>(allowed ? "/scoring/rule-sets" : null);
  const leads = useApi<LeadsResp>(allowed ? "/leads?limit=50&sort=-score" : null);
  useRealtime(["lead.updated"], () => st.reload());
  const [url, setUrl] = useUrlState({ lead: "" });
  const [editing, setEditing] = React.useState<Editing | null>(null);
  const [dry, setDry] = React.useState<{ data: DryRunResp; stale: boolean; label: string } | null>(null);
  const [errors, setErrors] = React.useState<string[]>([]);
  const [confirm, setConfirm] = React.useState(false);

  const dryRun = useAction(async (key, id: string, body: Record<string, unknown>) => {
    void key;
    return api.post<DryRunResp>(`/scoring/rule-sets/${encodeURIComponent(id)}/dry-run`, body);
  }, { silent: true });
  const saveDraft = useAction(async (key, e: Editing) => (e.id ? api.patch<{ id: string; version: number }>(`/scoring/rule-sets/${encodeURIComponent(e.id)}`, { rules: e.rules, note: e.note || undefined, expected_version: e.version }, key) : api.post<{ id: string; version: number }>("/scoring/rule-sets", { rules: e.rules, ...(e.note ? { note: e.note } : {}) }, key)), { silent: true });
  const activate = useAction(async (key, e: Editing, reason: string) => api.post<{ recomputed: number; version: number }>(`/scoring/rule-sets/${encodeURIComponent(e.id!)}/activate`, { reason, expected_version: e.version }, key), { silent: true });
  const recompute = useAction(async (key) => api.post<{ recomputed: number; version: number }>("/scoring/recompute", {}, key));

  React.useEffect(() => {
    const e: ApiError | null = dryRun.error ?? saveDraft.error ?? activate.error;
    if (!e) return;
    const list = Array.isArray((e.details as any)?.errors) ? ((e.details as any).errors as string[]) : [];
    setErrors(list.length ? list : []);
    toast.push({ tone: "danger", title: e.message, detail: e.code ? `Mã ${e.code}` : undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dryRun.error, saveDraft.error, activate.error]);

  const leadItems = leads.data?.items ?? [];
  const selected = url.lead || leadItems[0]?.id || "";

  const runDry = async (leadId?: string) => {
    if (!st.data) return;
    setErrors([]);
    const pick = leadId ?? selected;
    const others = leadItems.filter((l) => l.id !== pick).slice(0, 11).map((l) => l.id);
    const ids = pick ? [pick, ...others] : undefined;
    let id = "active";
    const body: Record<string, unknown> = ids ? { lead_ids: ids } : {};
    let label = st.data.active ? `Phiên bản ${st.data.active.version} (đang hiệu lực)` : "Bộ quy tắc mặc định";
    if (editing) {
      if (editing.id && !editing.dirty) {
        id = editing.id;
        label = `Bản nháp phiên bản ${editing.version}`;
      } else {
        body.rules = editing.rules;
        label = "Bản nháp chưa lưu";
      }
    }
    const r = await dryRun.run(id, body);
    if (r) setDry({ data: r.data, stale: false, label });
  };

  if (!session) return <LoadingBlock rows={6} />;
  const canManage = Boolean(st.data?.can_manage);

  return (
    <div className="mx-auto max-w-[1280px]">
      <PageHeader code="M08" title="Phân khúc và chấm điểm lead" subtitle="Điểm phù hợp · Theo quyền và phạm vi được cấp" actions={<Button variant="primary" size="lg" icon={<FlaskConical className="h-4 w-4" />} loading={dryRun.pending} disabledReason={!allowed ? "Bạn không có quyền xem quy tắc điểm" : !st.data ? "Đang tải quy tắc" : !selected ? "Chưa có lead mẫu trong phạm vi của bạn" : null} onClick={() => runDry()}>Chạy thử quy tắc</Button>} />
      {!allowed ? (
        <ForbiddenState message="Quy tắc chấm điểm chỉ hiển thị cho người xử lý lead hoặc người cấu hình điểm. Dữ liệu không được hiển thị." />
      ) : (
        <ApiState state={st}>
          {(d) => {
            const base = editing ? editing.rules : d.active?.rules ?? [];
            const fitMax = d.active?.fit_max ?? 0;
            const engMax = d.active?.engagement_max ?? 0;
            const result = dry && !dry.stale ? dry.data.results.find((r) => r.lead.id === selected) ?? dry.data.results[0] ?? null : null;
            const setRules = (rules: ScoreRuleV[]) => {
              setEditing((e) => (e ? { ...e, rules, dirty: true } : e));
              setDry((x) => (x ? { ...x, stale: true } : x));
            };
            const changePoints = (key: string, points: number) => setRules(base.map((r) => (r.key === key ? { ...r, points } : r)));
            const remove = (key: string) => setRules(base.filter((r) => r.key !== key));
            const drafts = d.versions.filter((v) => v.status === "draft");
            return (
              <div className="space-y-5">
                <MetaBar meta={st.meta} onRefresh={st.reload} label="Cấu hình tính đến" />
                {d.stale_scores > 0 ? (
                  <Notice tone="warning" title="Có điểm tính theo phiên bản cũ">
                    <span className="flex flex-wrap items-center gap-2">
                      {`${d.stale_scores} lead trong phạm vi của bạn chưa tính lại theo phiên bản đang hiệu lực.`}
                      <Button size="sm" icon={<RefreshCw className="h-3.5 w-3.5" />} loading={recompute.pending} disabledReason={canManage ? null : "Chỉ người cấu hình điểm tính lại"} onClick={async () => {
                        const r = await recompute.run();
                        if (r) {
                          toast.push({ tone: "success", title: `Đã tính lại điểm ${r.data.recomputed} lead theo phiên bản ${r.data.version}` });
                          st.reload();
                        }
                      }}>Tính lại điểm</Button>
                    </span>
                  </Notice>
                ) : null}
                {editing ? (
                  <Notice tone="info" title={editing.id ? `Đang sửa bản nháp phiên bản ${editing.version}` : "Đang soạn bản nháp mới (chưa lưu)"}>
                    {editing.dirty ? "Có thay đổi chưa lưu. Chạy thử dùng nội dung đang sửa; kích hoạt cần lưu nháp trước." : "Bản nháp đã lưu. Chạy thử rồi kích hoạt để áp dụng và tính lại điểm."}
                  </Notice>
                ) : null}
                {errors.length ? (
                  <Notice tone="danger" title="Bộ quy tắc chưa hợp lệ">
                    <ul className="list-disc pl-4">{errors.map((e) => <li key={e}>{e}</li>)}</ul>
                  </Notice>
                ) : null}
                <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                  <Card title={`Điểm phù hợp · Tối đa ${fitMax}`}>
                    <RuleTable rules={base.filter((r) => r.category === "fit")} facts={d.facts} result={editing ? null : result} editable={Boolean(editing)} onChange={changePoints} onRemove={remove} />
                  </Card>
                  <Card title={`Điểm tương tác · Tối đa ${engMax}`}>
                    <RuleTable rules={base.filter((r) => r.category === "engagement")} facts={d.facts} result={editing ? null : result} editable={Boolean(editing)} onChange={changePoints} onRemove={remove} />
                  </Card>
                </div>
                {editing ? (
                  <Card title="Bản nháp quy tắc" actions={
                    <>
                      <Button size="sm" variant="ghost" icon={<X className="h-4 w-4" />} onClick={() => { setEditing(null); setErrors([]); setDry(null); }}>Đóng bản nháp</Button>
                      <Button size="sm" icon={<Save className="h-4 w-4" />} loading={saveDraft.pending} disabledReason={!editing.rules.length ? "Bản nháp cần ít nhất một quy tắc" : !editing.dirty && editing.id ? "Không có thay đổi để lưu" : null} onClick={async () => {
                        setErrors([]);
                        const r = await saveDraft.run(editing);
                        if (r) {
                          setEditing({ ...editing, id: r.data.id, version: r.data.version, dirty: false });
                          toast.push({ tone: "success", title: `Đã lưu bản nháp phiên bản ${r.data.version}` });
                          st.reload();
                        }
                      }}>Lưu nháp</Button>
                      <Button size="sm" variant="primary" icon={<Rocket className="h-4 w-4" />} loading={activate.pending} disabledReason={!editing.id ? "Lưu nháp trước khi kích hoạt" : editing.dirty ? "Có thay đổi chưa lưu" : null} onClick={() => setConfirm(true)}>Kích hoạt</Button>
                    </>
                  }>
                    <div className="space-y-4">
                      <Field label="Ghi chú phiên bản" htmlFor="g1-score-note" hint="Lý do thay đổi, nguồn kiểm chứng">
                        <Textarea id="g1-score-note" rows={2} value={editing.note} onChange={(e) => setEditing({ ...editing, note: e.target.value, dirty: true })} />
                      </Field>
                      <AddRuleForm facts={d.facts} existingKeys={editing.rules.map((r) => r.key)} onAdd={(r) => setRules([...editing.rules, r])} />
                      <p className="text-xs text-muted">Thuộc tính nhạy cảm ({d.sensitive_fields.join(", ")}) không bao giờ được dùng làm điều kiện; máy chủ kiểm tra lại khi lưu và kích hoạt.</p>
                    </div>
                  </Card>
                ) : null}
                <Card title={`Chạy thử ${leadItems.find((l) => l.id === selected)?.code ?? ""}`.trim()} actions={
                  <label className="text-sm">
                    <span className="sr-only">Chọn lead mẫu</span>
                    <Select value={selected} onChange={(e) => { setUrl({ lead: e.target.value }); if (dry) void runDry(e.target.value); }} className="h-9 min-w-[240px]" disabled={!leadItems.length}>
                      {leadItems.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.display_name}</option>)}
                    </Select>
                  </label>
                }>
                  <div className="space-y-5">
                    {dry?.stale ? <Notice tone="warning">Quy tắc vừa thay đổi; bấm Chạy thử quy tắc để xem điểm mới.</Notice> : null}
                    {result && dry ? <DryRunSummary r={result} versionLabel={dry.label} max={fitMax + engMax} /> : <p className="text-sm text-muted">{leads.loading ? "Đang tải lead mẫu" : leadItems.length ? "Chọn lead mẫu rồi bấm Chạy thử quy tắc để xem điểm, lý do và dữ liệu còn thiếu. Chạy thử không ghi điểm." : "Chưa có lead mẫu trong phạm vi của bạn."}</p>}
                    {result?.proposed?.reasons.length ? (
                      <div>
                        <p className="mb-1 text-sm font-semibold text-navy">Lý do cộng điểm</p>
                        <ul className="space-y-0.5 text-sm">
                          {result.proposed.reasons.map((x) => <li key={x.key} className="flex flex-wrap gap-1.5"><span className="font-semibold tabular-nums text-success">{x.points > 0 ? `+${x.points}` : x.points}</span><span className="text-navy">{x.label}</span><span className="text-muted">({x.evidence})</span></li>)}
                        </ul>
                      </div>
                    ) : null}
                    <Notice tone="info">{d.meaning}</Notice>
                    {dry && !dry.stale ? (
                      <div>
                        <p className="mb-2 text-sm font-semibold text-navy">So sánh trên lead mẫu · {dry.data.summary.increased} tăng, {dry.data.summary.decreased} giảm, {dry.data.summary.unchanged} không đổi</p>
                        <CompareTable rows={dry.data.results} selected={selected} onSelect={(id) => setUrl({ lead: id })} />
                        <p className="mt-2 text-xs text-muted">{dry.data.note}</p>
                      </div>
                    ) : null}
                  </div>
                </Card>
                <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                  <Card title="Phân bố điểm" subtitle="Lead đọc được trong phạm vi của bạn, theo điểm đang lưu">
                    <DistributionTable rows={d.distribution} />
                  </Card>
                  <Card title="Phiên bản quy tắc" actions={
                    <Button size="sm" icon={<FilePlus2 className="h-4 w-4" />} disabledReason={!canManage ? "Chỉ giám đốc kinh doanh cấu hình quy tắc điểm" : editing ? "Đang mở một bản nháp" : null} onClick={() => { setErrors([]); setDry(null); setEditing({ id: null, version: null, rules: (d.active?.rules ?? []).map((r) => ({ ...r })), note: "", dirty: true }); }}>Tạo bản nháp</Button>
                  }>
                    <ul className="divide-y divide-border">
                      {d.versions.map((v) => (
                        <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                          <span className="min-w-0 text-sm">
                            <span className="block font-semibold text-navy">Phiên bản {v.version} · {v.rules.length} quy tắc</span>
                            <span className="block text-xs text-muted">
                              {[v.created_by ? `Tạo bởi ${v.created_by.display_name}` : null, v.approved_by ? `duyệt bởi ${v.approved_by.display_name}` : null, v.activated_at ? `kích hoạt ${timeOf(v.activated_at)} ${dmy(v.activated_at)}` : null].filter(Boolean).join(" · ")}
                            </span>
                            {v.note ? <span className="block text-xs text-muted">{v.note}</span> : null}
                          </span>
                          <span className="flex items-center gap-2">
                            <StatusBadge tone={RS_STATUS[v.status].tone}>{RS_STATUS[v.status].label}</StatusBadge>
                            {v.status === "draft" ? <Button size="sm" variant="ghost" disabledReason={!canManage ? "Chỉ giám đốc kinh doanh sửa bản nháp" : editing?.id === v.id ? "Đang mở" : null} onClick={() => { setErrors([]); setDry(null); setEditing({ id: v.id, version: v.version, rules: v.rules.map((r) => ({ ...r })), note: v.note ?? "", dirty: false }); }}>Mở bản nháp</Button> : null}
                          </span>
                        </li>
                      ))}
                    </ul>
                    {drafts.length > 1 ? <p className="mt-2 text-xs text-muted">Có nhiều bản nháp; chỉ một phiên bản hiệu lực tại một thời điểm.</p> : null}
                  </Card>
                </div>
                <Notice tone="info">Các quy tắc chấm điểm là cấu hình minh họa; cần kiểm chứng bằng dữ liệu thực trước khi dùng để ưu tiên xử lý.</Notice>
                <ConfirmDialog
                  open={confirm && Boolean(editing?.id)}
                  onClose={() => setConfirm(false)}
                  title={`Kích hoạt phiên bản ${editing?.version ?? ""}`.trim()}
                  confirmLabel="Kích hoạt và tính lại điểm"
                  requireReason
                  loading={activate.pending}
                  description="Phiên bản đang hiệu lực chuyển sang Đã ngừng. Điểm của mọi lead được tính lại theo phiên bản mới (lưu phiên bản và thời điểm tính)."
                  onConfirm={async (reason) => {
                    if (!editing?.id) return;
                    const r = await activate.run(editing, reason);
                    setConfirm(false);
                    if (r) {
                      toast.push({ tone: "success", title: `Đã kích hoạt phiên bản ${r.data.version}`, detail: `Tính lại điểm ${r.data.recomputed} lead` });
                      setEditing(null);
                      setDry(null);
                      st.reload();
                      leads.reload();
                    }
                  }}
                />
              </div>
            );
          }}
        </ApiState>
      )}
    </div>
  );
}

function DistributionTable({ rows }: { rows: { band: string; label: string; n: number }[] }) {
  const total = rows.reduce((a, r) => a + r.n, 0);
  const cols: Column<{ band: string; label: string; n: number }>[] = [
    { key: "label", header: "Nhóm điểm", cell: (r) => <span className="font-medium text-navy">{r.label}</span> },
    { key: "n", header: "Số lead", align: "right", cell: (r) => r.n },
    { key: "pct", header: "Tỷ trọng", align: "right", cell: (r) => (total ? `${Math.round((r.n / total) * 100)}%` : "Chưa có dữ liệu") }
  ];
  return <DataTable caption="Phân bố điểm lead" columns={cols} rows={rows} rowKey={(r) => r.band} dense />;
}
