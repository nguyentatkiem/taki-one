"use client";
/**
 * G1 · M07 Chia lead và kiểm soát SLA: danh sách quy tắc chia (ưu tiên, điều kiện, đội nhận, phương thức, hạn nhận/liên hệ đầu theo phút
 * làm việc, trọng số, người trực) và biểu mẫu sửa (chỉ giám đốc kinh doanh có routing.manage); lịch đội + phương án dự phòng; mô phỏng;
 * tải nhân viên; hàng chờ. Máy chủ kiểm tra lại mọi điều kiện và phiên bản (409 khi người khác vừa sửa).
 */
import * as React from "react";
import { Plus, Save } from "lucide-react";
import { Button, Card, Checkbox, Field, ForbiddenState, Input, LoadingBlock, Notice, Select, StatusBadge, Toggle, useToast } from "@taki/design-system";
import { SOURCE_LABELS } from "@taki/contracts";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { MemberPicker, VersionConflict, type MemberLite } from "@/components/common";
import { api, ApiError, useAction, useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";
import { dmy } from "@/lib/format";
import { CalendarCard, LoadCard, QueueCard, SimulatePanel, type RuleBodyV, type TeamV } from "@/components/g1-routing-panels";

interface RuleV {
  id: string;
  name: string;
  priority: number;
  active: boolean;
  conditions: { kind?: "b2b" | "b2c" | null; product_ids?: string[]; regions?: string[]; sources?: string[] };
  conditions_label: string;
  target_team: { id: string; name: string };
  strategy: "weighted_round_robin" | "least_loaded";
  strategy_label: string;
  weights: { member: MemberLite; weight: number }[];
  duty_member: MemberLite | null;
  accept_minutes: number;
  first_contact_minutes: number;
  keep_existing_relationship: boolean;
  approved_by: MemberLite | null;
  effective_from: string | null;
  version: number;
  queued: number;
}
interface RulesResp { can_manage: boolean; rules: RuleV[]; teams: TeamV[]; fallback: string }
interface Reference { products: { id: string; name: string }[] }

interface Draft {
  id: string | null;
  version: number | null;
  name: string;
  priority: string;
  active: boolean;
  kind: "" | "b2b" | "b2c";
  product_ids: string[];
  regions: string;
  sources: string[];
  target_team_id: string;
  strategy: "weighted_round_robin" | "least_loaded";
  weights: Record<string, number>;
  weightMembers: MemberLite[];
  duty: MemberLite[];
  accept_minutes: string;
  first_contact_minutes: string;
  keep_existing_relationship: boolean;
}

function fromRule(r: RuleV): Draft {
  return {
    id: r.id, version: r.version, name: r.name, priority: String(r.priority), active: r.active, kind: r.conditions.kind ?? "", product_ids: r.conditions.product_ids ?? [], regions: (r.conditions.regions ?? []).join(", "), sources: r.conditions.sources ?? [],
    target_team_id: r.target_team.id, strategy: r.strategy, weights: Object.fromEntries(r.weights.map((w) => [w.member.id, w.weight])), weightMembers: r.weights.map((w) => w.member), duty: r.duty_member ? [r.duty_member] : [],
    accept_minutes: String(r.accept_minutes), first_contact_minutes: String(r.first_contact_minutes), keep_existing_relationship: r.keep_existing_relationship
  };
}

function newDraft(d: RulesResp): Draft {
  const base = d.rules[0];
  const lowest = d.rules.reduce((m, r) => Math.max(m, r.priority), 0);
  return {
    id: null, version: null, name: "", priority: String(lowest + 10), active: true, kind: "", product_ids: [], regions: "", sources: [], target_team_id: d.teams[0]?.id ?? "", strategy: "weighted_round_robin", weights: {}, weightMembers: [], duty: d.teams[0]?.lead ? [d.teams[0].lead] : [],
    accept_minutes: base ? String(base.accept_minutes) : "", first_contact_minutes: base ? String(base.first_contact_minutes) : "", keep_existing_relationship: true
  };
}

function toBody(d: Draft): RuleBodyV | null {
  const pr = Number(d.priority);
  const am = Number(d.accept_minutes);
  const fm = Number(d.first_contact_minutes);
  if (d.name.trim().length < 3 || !Number.isInteger(pr) || pr < 1 || !d.target_team_id || !Number.isInteger(am) || am < 1 || !Number.isInteger(fm) || fm < 1) return null;
  const regions = d.regions.split(",").map((s) => s.trim()).filter(Boolean);
  return {
    name: d.name.trim(), priority: pr, active: d.active,
    conditions: { kind: d.kind || null, product_ids: d.product_ids, regions, sources: d.sources },
    target_team_id: d.target_team_id, strategy: d.strategy, weights: d.strategy === "weighted_round_robin" ? Object.fromEntries(Object.entries(d.weights).filter(([, w]) => Number.isFinite(w))) : {},
    duty_member_id: d.duty[0]?.id ?? null, accept_minutes: am, first_contact_minutes: fm, keep_existing_relationship: d.keep_existing_relationship
  };
}

export function RoutingView() {
  const { session, canAny, can } = useSession();
  const allowed = canAny("routing.manage", "lead.assign");
  const st = useApi<RulesResp>(allowed ? "/routing/rules" : null);
  const ref = useApi<Reference>(allowed ? "/reference" : null);
  useRealtime(["lead.assigned", "lead.updated"], () => st.reload());
  const toast = useToast();
  const [draft, setDraft] = React.useState<Draft | null>(null);
  const [calTeam, setCalTeam] = React.useState("");
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string>>({});
  const [conflict, setConflict] = React.useState(false);
  React.useEffect(() => {
    if (st.data && !draft) setDraft(st.data.rules[0] ? fromRule(st.data.rules[0]) : newDraft(st.data));
  }, [st.data, draft]);
  const save = useAction(async (key, d: Draft, body: RuleBodyV) => (d.id ? api.patch<{ id: string; version: number }>(`/routing/rules/${encodeURIComponent(d.id)}`, { ...body, expected_version: d.version }, key) : api.post<{ id: string; version: number }>("/routing/rules", body, key)), { silent: true });

  React.useEffect(() => {
    const e: ApiError | null = save.error;
    if (!e) return;
    if (e.code === "VERSION_CONFLICT") setConflict(true);
    else {
      setFieldErrors(e.fieldErrors ?? {});
      toast.push({ tone: "danger", title: e.message, detail: e.code ? `Mã ${e.code}` : undefined });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [save.error]);
  if (!session) return <LoadingBlock rows={6} />;
  const canManage = Boolean(st.data?.can_manage);
  const body = draft ? toBody(draft) : null;
  const saveReason = !allowed ? "Bạn không có quyền xem quy tắc chia" : !canManage ? "Chỉ giám đốc kinh doanh cấu hình quy tắc chia" : !draft ? "Chưa chọn quy tắc" : !body ? "Điền đủ tên (từ 3 ký tự), độ ưu tiên, đội nhận, hạn nhận và hạn liên hệ đầu" : null;

  const doSave = async () => {
    if (!draft || !body) return;
    setFieldErrors({});
    const r = await save.run(draft, body);
    if (r) {
      toast.push({ tone: "success", title: draft.id ? "Đã lưu quy tắc (phiên bản mới)" : "Đã tạo quy tắc chia" });
      setDraft({ ...draft, id: r.data.id, version: r.data.version });
      st.reload();
    }
  };

  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  return (
    <div className="mx-auto max-w-[1280px]">
      <PageHeader code="M07" title="Chia lead và kiểm soát SLA" subtitle="Điều kiện · Theo quyền và phạm vi được cấp" actions={<Button variant="primary" size="lg" icon={<Save className="h-4 w-4" />} loading={save.pending} disabledReason={saveReason} onClick={doSave}>Lưu quy tắc</Button>} />
      {!allowed ? (
        <ForbiddenState message="Màn chia lead dành cho trưởng nhóm (xem, phân công trong đội) và giám đốc kinh doanh (cấu hình quy tắc). Dữ liệu không được hiển thị." />
      ) : (
        <ApiState state={st}>
          {(d) => (
            <div className="space-y-5">
              <MetaBar meta={st.meta} onRefresh={st.reload} label="Cấu hình tính đến" />
              {conflict ? <VersionConflict message="Quy tắc vừa được người khác sửa. Tải bản mới nhất, xem lại rồi lưu." onReload={() => { setConflict(false); setDraft(null); st.reload(); }} /> : null}
              {!canManage ? <Notice tone="info">Bạn đang xem quy tắc chia. Chỉ giám đốc kinh doanh lưu thay đổi; trưởng nhóm phân công lead trong đội ở mục Hàng chờ.</Notice> : null}
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
                <div className="min-w-0 space-y-5">
                  <Card title="Quy tắc phân công" subtitle="Xét theo độ ưu tiên tăng dần; quy tắc khớp đầu tiên được dùng" actions={<Button size="sm" icon={<Plus className="h-4 w-4" />} disabledReason={canManage ? null : "Chỉ giám đốc kinh doanh thêm quy tắc"} onClick={() => { setFieldErrors({}); setDraft(newDraft(d)); }}>Thêm quy tắc</Button>}>
                    <ul className="mb-5 divide-y divide-border rounded-lg border border-border">
                      {d.rules.map((r) => (
                        <li key={r.id}>
                          <button type="button" onClick={() => { setFieldErrors({}); setDraft(fromRule(r)); }} aria-current={draft?.id === r.id ? "true" : undefined} className={`flex min-h-11 w-full flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-subtle ${draft?.id === r.id ? "bg-primary-soft/50" : ""}`}>
                            <span className="min-w-0">
                              <span className="block text-sm font-semibold text-navy">{r.priority} · {r.name}</span>
                              <span className="block text-xs text-muted">{r.conditions_label} → {r.target_team.name} · {r.strategy_label} · nhận {r.accept_minutes} phút, liên hệ đầu {r.first_contact_minutes} phút làm việc</span>
                              <span className="block text-xs text-muted">{r.approved_by ? `Duyệt bởi ${r.approved_by.display_name}` : "Chưa có người duyệt"}{r.effective_from ? ` · hiệu lực ${dmy(r.effective_from)}` : ""} · phiên bản {r.version}</span>
                            </span>
                            <span className="flex flex-wrap gap-1.5">
                              {r.queued ? <StatusBadge tone="warning">{`${r.queued} lead chờ`}</StatusBadge> : null}
                              <StatusBadge tone={r.active ? "success" : "neutral"}>{r.active ? "Đang áp dụng" : "Tạm tắt"}</StatusBadge>
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                    {draft ? <RuleForm draft={draft} set={set} teams={d.teams} products={ref.data?.products ?? []} disabled={!canManage} errors={fieldErrors} /> : null}
                  </Card>
                </div>
                <div className="min-w-0 space-y-5">
                  <CalendarCard teams={d.teams} teamId={calTeam || draft?.target_team_id || d.teams[0]?.id || ""} onTeam={setCalTeam} fallback={d.fallback} duty={draft?.duty[0] ?? null} />
                  <SimulatePanel products={ref.data?.products ?? []} draft={canManage ? body : null} draftValid={Boolean(body)} />
                </div>
              </div>
              <LoadCard />
              <QueueCard canAssign={can("lead.assign")} />
            </div>
          )}
        </ApiState>
      )}
    </div>
  );
}

function RuleForm({ draft, set, teams, products, disabled, errors }: { draft: Draft; set: (p: Partial<Draft>) => void; teams: TeamV[]; products: { id: string; name: string }[]; disabled: boolean; errors: Record<string, string> }) {
  const team = teams.find((t) => t.id === draft.target_team_id);
  const picker = useApi<MemberLite[]>(draft.target_team_id ? `/members/picker?team=${encodeURIComponent(draft.target_team_id)}` : null);
  const listed = picker.data ?? [];
  const extra = draft.weightMembers.filter((m) => !listed.some((x) => x.id === m.id));
  const weightRows = [...listed.filter((m) => m.accepts_leads || draft.weights[m.id] !== undefined), ...extra];
  const toggle = (arr: string[], v: string) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  return (
    <fieldset disabled={disabled} className="space-y-4 border-t border-border pt-4">
      <legend className="sr-only">Chi tiết quy tắc</legend>
      <p className="text-sm font-semibold text-navy">{draft.id ? `Sửa quy tắc (phiên bản ${draft.version})` : "Quy tắc mới"}</p>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field label="Tên quy tắc" htmlFor="g1-rule-name" required error={errors.name}>
          <Input id="g1-rule-name" value={draft.name} onChange={(e) => set({ name: e.target.value })} invalid={Boolean(errors.name)} />
        </Field>
        <Field label="Độ ưu tiên" htmlFor="g1-rule-priority" hint="Số nhỏ được xét trước" required error={errors.priority}>
          <Input id="g1-rule-priority" type="number" min={1} max={999} value={draft.priority} onChange={(e) => set({ priority: e.target.value })} />
        </Field>
        <Field label="Đội nhận" htmlFor="g1-rule-team" required error={errors.target_team_id}>
          <Select id="g1-rule-team" value={draft.target_team_id} onChange={(e) => set({ target_team_id: e.target.value, weights: {}, weightMembers: [] })}>
            {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </Field>
        <Field label="Phương thức" htmlFor="g1-rule-strategy">
          <Select id="g1-rule-strategy" value={draft.strategy} onChange={(e) => set({ strategy: e.target.value as Draft["strategy"] })}>
            <option value="weighted_round_robin">Vòng xoay có trọng số</option>
            <option value="least_loaded">Tải còn trống nhiều nhất</option>
          </Select>
        </Field>
        <Field label="Hạn nhận (phút làm việc)" htmlFor="g1-rule-accept" required error={errors.accept_minutes}>
          <Input id="g1-rule-accept" type="number" min={1} max={1440} value={draft.accept_minutes} onChange={(e) => set({ accept_minutes: e.target.value })} suffix="phút" />
        </Field>
        <Field label="Liên hệ lần đầu (phút làm việc)" htmlFor="g1-rule-first" required error={errors.first_contact_minutes}>
          <Input id="g1-rule-first" type="number" min={1} max={2880} value={draft.first_contact_minutes} onChange={(e) => set({ first_contact_minutes: e.target.value })} suffix="phút" />
        </Field>
      </div>
      <div className="rounded-lg border border-border p-4">
        <p className="mb-3 text-sm font-semibold text-navy">Điều kiện áp dụng</p>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Field label="Loại lead" htmlFor="g1-rule-kind">
            <Select id="g1-rule-kind" value={draft.kind} onChange={(e) => set({ kind: e.target.value as Draft["kind"] })}>
              <option value="">Mọi loại</option>
              <option value="b2c">Cá nhân (khoá học)</option>
              <option value="b2b">Doanh nghiệp</option>
            </Select>
          </Field>
          <Field label="Địa bàn" htmlFor="g1-rule-regions" hint="Cách nhau bằng dấu phẩy; để trống là mọi địa bàn" error={errors["conditions.regions"]}>
            <Input id="g1-rule-regions" value={draft.regions} onChange={(e) => set({ regions: e.target.value })} placeholder="Hà Nội, TP.HCM" />
          </Field>
        </div>
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <p className="mb-1.5 text-sm font-semibold text-navy">Sản phẩm (để trống là mọi sản phẩm)</p>
            <div className="space-y-1.5">
              {products.map((p) => <Checkbox key={p.id} label={p.name} checked={draft.product_ids.includes(p.id)} onChange={() => set({ product_ids: toggle(draft.product_ids, p.id) })} disabled={disabled} />)}
            </div>
            {errors["conditions.product_ids"] ? <p className="mt-1 text-xs text-danger" role="alert">{errors["conditions.product_ids"]}</p> : null}
          </div>
          <div>
            <p className="mb-1.5 text-sm font-semibold text-navy">Nguồn (để trống là mọi nguồn)</p>
            <div className="space-y-1.5">
              {Object.entries(SOURCE_LABELS).map(([k, v]) => <Checkbox key={k} label={v} checked={draft.sources.includes(k)} onChange={() => set({ sources: toggle(draft.sources, k) })} disabled={disabled} />)}
            </div>
          </div>
        </div>
      </div>
      {draft.strategy === "weighted_round_robin" ? (
        <div className="rounded-lg border border-border p-4">
          <p className="mb-1 text-sm font-semibold text-navy">Trọng số vòng xoay ({team?.name ?? "đội nhận"})</p>
          <p className="mb-3 text-xs text-muted">Chỉ người đã được trưởng nhóm xác nhận năng lực nhận lead. Người nghỉ phép, bị khoá hoặc đủ hạn mức tự động bị bỏ qua khi chia.</p>
          {picker.loading && !picker.data ? <LoadingBlock rows={3} /> : weightRows.length ? (
            <ul className="space-y-2">
              {weightRows.map((m) => {
                const inactive = !listed.some((x) => x.id === m.id);
                return (
                  <li key={m.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 text-sm">
                      <span className="font-medium text-navy">{m.display_name}</span>
                      <span className="ml-1.5 text-xs text-muted">{inactive ? "Không còn hoạt động (sẽ bị bỏ qua)" : m.on_leave ? "Đang nghỉ phép" : m.lead_capacity ? `Lead mở ${m.open_leads ?? 0}/${m.lead_capacity}` : ""}</span>
                    </span>
                    <span className="flex items-center gap-2">
                      <label className="text-xs text-muted" htmlFor={`g1-w-${m.id}`}>Trọng số</label>
                      <Input id={`g1-w-${m.id}`} type="number" min={0} max={10} className="h-9 w-20" value={draft.weights[m.id] ?? ""} placeholder="1" onChange={(e) => {
                        const v = e.target.value;
                        const next = { ...draft.weights };
                        if (v === "") delete next[m.id];
                        else next[m.id] = Math.max(0, Math.min(10, Math.round(Number(v))));
                        set({ weights: next, weightMembers: draft.weightMembers.some((x) => x.id === m.id) ? draft.weightMembers : [...draft.weightMembers, m] });
                      }} />
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : <p className="text-sm text-muted">Đội chưa có người được xác nhận nhận lead.</p>}
          {errors.weights ? <p className="mt-1 text-xs text-danger" role="alert">{errors.weights}</p> : null}
        </div>
      ) : null}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field label="Người trực hàng chờ" htmlFor="g1-rule-duty" hint="Nhận cảnh báo khi không ai đủ điều kiện nhận lead" error={errors.duty_member_id}>
          <MemberPicker id="g1-rule-duty" label="Người trực hàng chờ" value={draft.duty} onChange={(v) => set({ duty: v })} />
        </Field>
        <div className="space-y-3 pt-1">
          <label className="flex items-center gap-3 text-sm">
            <Toggle checked={draft.keep_existing_relationship} onChange={(v) => set({ keep_existing_relationship: v })} label="Giữ quan hệ khách hàng đang có" disabled={disabled} disabledReason="Chỉ giám đốc kinh doanh sửa" />
            <span><span className="block font-semibold text-navy">Giữ quan hệ khách hàng đang có</span><span className="block text-xs text-muted">Lead của khách đã có người phụ trách về lại người đó nếu còn đủ điều kiện</span></span>
          </label>
          <label className="flex items-center gap-3 text-sm">
            <Toggle checked={draft.active} onChange={(v) => set({ active: v })} label="Đang áp dụng" disabled={disabled} disabledReason="Chỉ giám đốc kinh doanh sửa" />
            <span className="font-semibold text-navy">Đang áp dụng</span>
          </label>
        </div>
      </div>
    </fieldset>
  );
}
