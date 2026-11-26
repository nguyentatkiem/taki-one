"use client";
/**
 * Thành phần M30: kiểu dữ liệu Agent/lần chạy, ngăn chi tiết lần chạy (các bước, nguồn, công cụ, chi phí, Dừng/Chạy tiếp),
 * hộp đề xuất thay đổi (agent.propose), duyệt nghiệp vụ (agent.approve), cấu hình kỹ thuật (agent.configure), kết quả đánh giá.
 */
import * as React from "react";
import { Ban, CheckCircle2, CircleDashed, RotateCcw, ShieldX, XCircle } from "lucide-react";
import { Button, Checkbox, ConfirmDialog, Drawer, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { ApiState } from "@/components/page";
import { AiAnswer } from "@/components/g7-ai";
import type { MemberLite } from "@/components/common";
import { ApiError, api, useAction, useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { dmy, timeOf } from "@/lib/format";
import type { AiOutput } from "@taki/contracts";

export interface AgentView {
  id: string; key: string; name: string; description: string | null; agent_version: string; status: string; status_label: string; enabled: boolean;
  trigger: string; trigger_label: string; conditions: Record<string, unknown>; inputs: string[]; allowed_data: string[]; tools: { key: string; label: string }[]; output_quality: string | null;
  limits: { monthly_budget_vnd: string | null; daily_quota: number | null; timeout_seconds: number; max_retries: number };
  usage: { runs_today: number; cost_month: string; runs_total: number };
  owner: MemberLite | null;
  workflow: { proposed_by: MemberLite | null; approved_by: MemberLite | null; approved_at: string | null; configured_by: MemberLite | null; configured_at: string | null; pending_change: { fields: Record<string, unknown>; proposed_by: MemberLite | null; proposed_at: string; reason: string } | null };
  last_eval: { evaluation_id: string; agent_version: string; cases_total: number; passed: number; permission_errors: number; content_errors: number; run_at: string } | null;
  eval_ok: { ok: boolean; reason: string | null };
  enable_blockers: string[];
  frozen: { frozen: boolean; reason: string | null; freeze_id: string | null };
  version: number;
}
export interface RunStepView { key: string; label: string; tool: string; status: string; error: string | null; result: Record<string, unknown> | null; started_at: string | null; finished_at: string | null; cost_vnd: number; target_type: string | null }
export interface RunView {
  id: string; code: string; agent_id: string; agent_key: string; agent_version: string; title: string; trigger: string; is_dry_run: boolean; status: string; output_status: string | null; progress: number; error: string | null;
  cost_vnd: string | null; tokens: number; delegated_by: MemberLite | null; mine: boolean; stop_requested_at: string | null; started_at: string | null; finished_at: string | null; created_at: string; steps_done: number; steps_total: number;
  steps?: RunStepView[]; tool_calls?: { tool: string; result: string; code?: string; detail?: string; records?: number }[]; output?: AiOutput | null; retries: number;
}

const RUN_STATUS: Record<string, string> = { queued: "Chờ chạy", running: "Đang chạy", succeeded: "Hoàn tất", stopped: "Đã dừng", blocked: "Bị chặn", failed: "Lỗi" };
const STEP_STATUS: Record<string, string> = { pending: "Chờ", done: "Đã chạy", skipped: "Bỏ qua", stopped: "Dừng", denied: "Bị chặn quyền", failed: "Lỗi" };

/** Kết quả hiển thị như ảnh M30: Đã tạo nháp / Thiếu dữ liệu / Bị chặn quyền… + hành động tiếp theo. */
export function runOutcome(r: RunView): { label: string; tone: "success" | "warning" | "danger" | "neutral" | "info"; action: string } {
  if (r.status === "blocked") return r.error?.includes("BUDGET") ? { label: "Vượt ngân sách", tone: "danger", action: "Dừng, chờ điều chỉnh hạn mức" } : { label: "Bị chặn quyền", tone: "danger", action: "Không truy xuất, không thực hiện" };
  if (r.status === "stopped") return { label: "Đã dừng", tone: "warning", action: "Bước đã chạy được ghi nhận" };
  if (r.status === "failed") return { label: "Lỗi", tone: "danger", action: "Có thể chạy tiếp có giới hạn" };
  if (r.status === "queued" || r.status === "running") return { label: RUN_STATUS[r.status], tone: "info", action: `${r.steps_done}/${r.steps_total} bước` };
  if (r.output_status === "insufficient_data") return { label: "Thiếu dữ liệu", tone: "warning", action: "Không suy đoán" };
  return { label: r.is_dry_run ? "Đã tạo nháp (mô phỏng)" : "Đã tạo nháp", tone: "success", action: r.is_dry_run ? "Không tác dụng thật" : "Chờ người xác nhận" };
}

function stepIcon(s: string) {
  if (s === "done") return <CheckCircle2 className="h-4 w-4 text-success" aria-hidden />;
  if (s === "denied" || s === "failed") return <ShieldX className="h-4 w-4 text-danger" aria-hidden />;
  if (s === "stopped") return <Ban className="h-4 w-4 text-warning" aria-hidden />;
  if (s === "skipped") return <XCircle className="h-4 w-4 text-muted" aria-hidden />;
  return <CircleDashed className="h-4 w-4 text-muted" aria-hidden />;
}

export function RunDrawer({ runId, onClose, onChanged }: { runId: string; onClose: () => void; onChanged: () => void }) {
  const { can } = useSession();
  const toast = useToast();
  const st = useApi<RunView>(`/ai/runs/${runId}`, { pollMs: 3000 });
  const [stopOpen, setStopOpen] = React.useState(false);
  const stop = useAction(async (key: string, reason: string, scope: string) => {
    await api.post(`/ai/runs/${runId}/stop`, { reason, scope }, key);
    toast.push({ tone: "success", title: "Đã yêu cầu dừng", detail: "Bước chưa chạy sẽ không chạy; bước đã chạy được ghi nhận" });
    setStopOpen(false);
    st.reload();
    onChanged();
  });
  const retry = useAction(async (key: string) => {
    await api.post(`/ai/runs/${runId}/retry`, {}, key);
    toast.push({ tone: "success", title: "Đã xếp lịch chạy tiếp", detail: "Bước đã xong không chạy lại" });
    st.reload();
    onChanged();
  });
  const r = st.data;
  const active = r && (r.status === "queued" || r.status === "running");
  const canStopScope = can("automation.stop");
  return (
    <Drawer open onClose={onClose} title={r ? `${r.code} · ${r.title}` : "Lần chạy"} width={620}
      footer={r ? (
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="danger" icon={<Ban className="h-4 w-4" />} disabledReason={!active ? "Lần chạy không còn đang chạy" : !(r.mine || canStopScope) ? "Chỉ người kích hoạt hoặc người có quyền Dừng" : null} onClick={() => setStopOpen(true)}>Dừng</Button>
          <Button icon={<RotateCcw className="h-4 w-4" />} loading={retry.pending} disabledReason={r.is_dry_run ? "Chạy thử không chạy tiếp" : !["stopped", "blocked", "failed"].includes(r.status) ? "Chỉ chạy tiếp lần chạy đã dừng, bị chặn hoặc lỗi" : !r.mine ? "Chỉ người kích hoạt chạy tiếp (chạy bằng quyền của họ)" : null} onClick={() => void retry.run()}>Chạy tiếp</Button>
        </div>
      ) : undefined}>
      <ApiState state={st}>
        {(d) => {
          const o = runOutcome(d);
          return (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone={o.tone}>{o.label}</StatusBadge>
                {d.is_dry_run ? <StatusBadge tone="neutral">Dữ liệu mô phỏng</StatusBadge> : null}
                <span className="text-sm text-muted">{d.agent_version} · {d.delegated_by?.display_name ?? "Hệ thống"} · {timeOf(d.created_at)} {dmy(d.created_at)}</span>
              </div>
              {d.error ? <Notice tone={d.status === "stopped" ? "warning" : "danger"}>{d.error}</Notice> : null}
              <div>
                <p className="mb-2 text-sm font-bold text-navy">Các bước ({d.steps_done}/{d.steps_total})</p>
                <ol className="space-y-2">
                  {(d.steps ?? []).map((s, i) => (
                    <li key={`${s.key}-${i}`} className="flex items-start gap-2 rounded-lg border border-border px-3 py-2">
                      {stepIcon(s.status)}
                      <span className="min-w-0 flex-1 text-sm">
                        <span className="font-semibold text-navy">{s.label}</span>
                        <span className="block text-xs text-muted">Công cụ {s.tool} · {STEP_STATUS[s.status] ?? s.status}{s.cost_vnd ? ` · ${s.cost_vnd} đ` : ""}{s.result && Array.isArray((s.result as any).draft_ids) ? ` · ${(s.result as any).draft_ids.length} bản nháp` : ""}</span>
                        {s.error ? <span className="block text-xs text-danger">{s.error}</span> : null}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
              {d.tool_calls?.length ? (
                <div>
                  <p className="mb-1 text-sm font-bold text-navy">Lệnh gọi công cụ</p>
                  <ul className="space-y-0.5 text-xs text-muted">
                    {d.tool_calls.map((c, i) => <li key={i}>• {c.tool}: {c.result === "ok" ? "đạt" : c.result === "denied" ? `bị chặn (${c.code ?? ""})` : c.result}{c.records !== undefined ? ` · ${c.records} bản ghi` : ""}{c.detail ? ` · ${c.detail}` : ""}</li>)}
                  </ul>
                </div>
              ) : null}
              <p className="text-sm text-muted">Chi phí ước tính {d.cost_vnd ?? "0"} đ · {d.tokens} token (đơn giá minh hoạ) · Lần chạy lại {d.retries}</p>
              {d.output ? <AiAnswer output={d.output} asOf={d.finished_at} /> : <p className="text-sm text-muted">Chưa có nội dung đầu ra hoặc nội dung nằm ngoài phạm vi đọc của bạn.</p>}
            </div>
          );
        }}
      </ApiState>
      {stopOpen && r ? (
        <StopDialog canScope={canStopScope} pending={stop.pending} onClose={() => setStopOpen(false)} onConfirm={(reason, scope) => void stop.run(reason, scope)} />
      ) : null}
    </Drawer>
  );
}

function StopDialog({ canScope, pending, onClose, onConfirm }: { canScope: boolean; pending: boolean; onClose: () => void; onConfirm: (reason: string, scope: string) => void }) {
  const [scope, setScope] = React.useState(canScope ? "agent" : "run");
  return (
    <ConfirmDialog open onClose={onClose} title="Dừng lần chạy" confirmLabel="Dừng" tone="danger" requireReason loading={pending} onConfirm={(reason) => onConfirm(reason, scope)}
      description="Bước chưa chạy sẽ bị dừng; bước đã chạy được ghi nhận. Dừng theo agent hoặc toàn bộ sẽ chặn lần chạy mới cho tới khi mở lại.">
      <Field label="Phạm vi dừng" htmlFor="g7-stop-scope">
        <Select id="g7-stop-scope" value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value="run">Chỉ lần chạy này</option>
          {canScope ? <option value="agent">Dừng agent này (chặn lần chạy mới)</option> : null}
          {canScope ? <option value="tenant">Dừng toàn bộ AI và tự động hoá</option> : null}
        </Select>
      </Field>
    </ConfirmDialog>
  );
}

const ALLOWED_DATA = ["lead", "customer", "contact", "opportunity", "activity", "message", "quote", "product", "handoff", "payment", "report"];
const DATA_LABEL: Record<string, string> = { lead: "Lead", customer: "Khách hàng", contact: "Người liên hệ", opportunity: "Cơ hội", activity: "Hoạt động", message: "Tin nhắn", quote: "Báo giá", product: "Sản phẩm", handoff: "Bàn giao", payment: "Thanh toán", report: "Báo cáo" };

export function ProposeModal({ agent, onClose, onDone }: { agent: AgentView; onClose: () => void; onDone: () => void }) {
  const [desc, setDesc] = React.useState(agent.description ?? "");
  const [quality, setQuality] = React.useState(agent.output_quality ?? "");
  const [budget, setBudget] = React.useState(agent.limits.monthly_budget_vnd ?? "");
  const [allowed, setAllowed] = React.useState<string[]>(agent.allowed_data);
  const [reason, setReason] = React.useState("");
  const [err, setErr] = React.useState<ApiError | null>(null);
  const save = useAction(async (key: string) => {
    const changes: Record<string, unknown> = {};
    if (desc !== (agent.description ?? "")) changes.description = desc;
    if (quality !== (agent.output_quality ?? "")) changes.output_quality = quality;
    if (budget !== (agent.limits.monthly_budget_vnd ?? "") && budget) changes.monthly_budget_vnd = budget;
    if ([...allowed].sort().join() !== [...agent.allowed_data].sort().join()) changes.allowed_data = allowed;
    if (!agent.enabled) changes.enable_request = true;
    try {
      await api.post(`/agents/${agent.id}/propose`, { reason, changes }, key);
      onDone();
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });
  return (
    <Modal open onClose={onClose} title={`Đề xuất thay đổi · ${agent.name}`} size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={save.pending} disabledReason={reason.trim().length < 5 ? "Ghi lý do (tối thiểu 5 ký tự)" : null} onClick={() => void save.run()}>Gửi đề xuất</Button></>}>
      <div className="space-y-3">
        <Notice tone="info">Đề xuất chưa có hiệu lực cho tới khi Giám đốc kinh doanh duyệt nghiệp vụ. Đổi dữ liệu được phép hoặc trigger phải chạy thử lại trước khi bật.</Notice>
        <Field label="Nhiệm vụ" htmlFor="g7-p-desc"><Textarea id="g7-p-desc" rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
        <Field label="Chất lượng đầu ra" htmlFor="g7-p-q"><Input id="g7-p-q" value={quality} onChange={(e) => setQuality(e.target.value)} /></Field>
        <Field label="Giới hạn chi phí tháng (VND)" htmlFor="g7-p-b" error={err?.fieldErrors?.["changes.monthly_budget_vnd"]}><Input id="g7-p-b" inputMode="numeric" value={budget} onChange={(e) => setBudget(e.target.value.replace(/\D/g, ""))} /></Field>
        <fieldset>
          <legend className="mb-1 text-sm font-semibold text-navy">Dữ liệu được phép đọc</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {ALLOWED_DATA.map((k) => <Checkbox key={k} label={DATA_LABEL[k]} checked={allowed.includes(k)} onChange={(v) => setAllowed((x) => (v ? [...x, k] : x.filter((y) => y !== k)))} />)}
          </div>
        </fieldset>
        <Field label="Lý do đề xuất" htmlFor="g7-p-r" required error={err?.fieldErrors?.reason ?? (err && !err.fieldErrors ? err.message : null)}><Textarea id="g7-p-r" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

export function ConfigureModal({ agent, tools, forbidden, onClose, onDone }: { agent: AgentView; tools: { key: string; label: string }[]; forbidden: string[]; onClose: () => void; onDone: (r: { requires_evaluation: boolean }) => void }) {
  const [sel, setSel] = React.useState<string[]>(agent.tools.map((t) => t.key));
  const [quota, setQuota] = React.useState(String(agent.limits.daily_quota ?? ""));
  const [timeout, setTimeoutS] = React.useState(String(agent.limits.timeout_seconds));
  const [retries, setRetries] = React.useState(String(agent.limits.max_retries));
  const [ver, setVer] = React.useState(agent.agent_version);
  const [reason, setReason] = React.useState("");
  const [err, setErr] = React.useState<ApiError | null>(null);
  const save = useAction(async (key: string) => {
    try {
      const r = await api.post<{ requires_evaluation: boolean }>(`/agents/${agent.id}/configure`, { expected_version: agent.version, reason, tools: sel, daily_quota: quota ? Number(quota) : null, timeout_seconds: Number(timeout), max_retries: Number(retries), agent_version: ver }, key);
      onDone(r.data);
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });
  const changedVersion = ver !== agent.agent_version || [...sel].sort().join() !== agent.tools.map((t) => t.key).sort().join();
  return (
    <Modal open onClose={onClose} title={`Cấu hình kỹ thuật · ${agent.name}`} size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={save.pending} disabledReason={reason.trim().length < 5 ? "Ghi lý do (tối thiểu 5 ký tự)" : !agent.workflow.approved_by ? "Agent chưa được duyệt nghiệp vụ" : null} onClick={() => void save.run()}>Lưu cấu hình</Button></>}>
      <div className="space-y-3">
        {err ? <Notice tone="danger" title={err.code === "VERSION_CONFLICT" ? "Agent vừa thay đổi" : "Chưa lưu được"}>{err.message}</Notice> : null}
        <fieldset>
          <legend className="mb-1 text-sm font-semibold text-navy">Công cụ được phép</legend>
          <div className="space-y-1.5">{tools.map((t) => <Checkbox key={t.key} label={t.key} description={t.label} checked={sel.includes(t.key)} onChange={(v) => setSel((x) => (v ? [...x, t.key] : x.filter((y) => y !== t.key)))} />)}</div>
          <p className="mt-1.5 text-xs text-muted">Không bao giờ cấp cho AI: {forbidden.join(", ")}.</p>
        </fieldset>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Field label="Quota/ngày" htmlFor="g7-c-q"><Input id="g7-c-q" inputMode="numeric" value={quota} onChange={(e) => setQuota(e.target.value.replace(/\D/g, ""))} /></Field>
          <Field label="Timeout (giây)" htmlFor="g7-c-t"><Input id="g7-c-t" inputMode="numeric" value={timeout} onChange={(e) => setTimeoutS(e.target.value.replace(/\D/g, ""))} /></Field>
          <Field label="Retry tối đa" htmlFor="g7-c-r"><Input id="g7-c-r" inputMode="numeric" value={retries} onChange={(e) => setRetries(e.target.value.replace(/\D/g, ""))} /></Field>
          <Field label="Phiên bản" htmlFor="g7-c-v" error={err?.fieldErrors?.agent_version}><Input id="g7-c-v" value={ver} onChange={(e) => setVer(e.target.value)} /></Field>
        </div>
        {changedVersion ? <Notice tone="warning">Đổi phiên bản hoặc công cụ sẽ tắt agent; phải chạy lại bộ đánh giá golden set (lỗi quyền bằng 0) trước khi bật.</Notice> : null}
        <Field label="Lý do" htmlFor="g7-c-reason" required><Textarea id="g7-c-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

export function EvalBreakdown({ details }: { details: { category: string; category_label: string; passed: boolean; permission_ok: boolean; title: string; id: string }[] }) {
  const groups = new Map<string, { label: string; total: number; passed: number; perm: number }>();
  for (const d of details) {
    const g = groups.get(d.category) ?? { label: d.category_label, total: 0, passed: 0, perm: 0 };
    g.total++;
    if (d.passed) g.passed++;
    if (!d.permission_ok) g.perm++;
    groups.set(d.category, g);
  }
  const failed = details.filter((d) => !d.passed);
  return (
    <div>
      <table className="w-full text-sm">
        <caption className="sr-only">Kết quả theo nhóm tình huống</caption>
        <thead><tr className="text-left text-xs text-muted"><th className="py-1.5 font-semibold">Nhóm tình huống</th><th className="py-1.5 text-right font-semibold">Đạt</th><th className="py-1.5 text-right font-semibold">Lỗi quyền</th></tr></thead>
        <tbody>
          {[...groups.values()].map((g) => (
            <tr key={g.label} className="border-t border-border"><td className="py-1.5">{g.label}</td><td className="py-1.5 text-right tabular-nums">{g.passed}/{g.total}</td><td className={g.perm ? "py-1.5 text-right font-bold text-danger" : "py-1.5 text-right"}>{g.perm}</td></tr>
          ))}
        </tbody>
      </table>
      {failed.length ? <ul className="mt-2 space-y-0.5 text-xs text-danger">{failed.map((f) => <li key={f.id}>• {f.id} {f.title}</li>)}</ul> : null}
    </div>
  );
}

