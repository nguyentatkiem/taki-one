"use client";
/**
 * M28 · Gói tri thức cho AI Agent: manifest có phiên bản (nguồn, phiên bản, quyền, mục đích, hạn, giới hạn hành động).
 * Kích hoạt cần duyệt đúng manifest_hash + lần kiểm thử đạt ngưỡng + nguồn hợp lệ. Gói không chứa nội dung hay bí mật.
 */
import * as React from "react";
import { Ban, CheckCircle2, FlaskConical, PackagePlus, PauseCircle, Send, ShieldCheck, XCircle } from "lucide-react";
import { Button, Card, Checkbox, ConfirmDialog, EmptyState, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { BUNDLE_STATE } from "@taki/contracts";
import { ApiState, PageHeader } from "@/components/page";
import { DemoDataBadge, HashText, MissingList, NoteBox, RiskConfirm, SimpleTable, StateChip, TimeText, VersionConflict, useStepUp, type MemberLite } from "@/components/common";
import { api, newIdempotencyKey, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface Source { document_id: string | null; version_id: string | null; label: string | null; code: string | null; title: string | null; status: string; status_label: string; current_version_label: string | null }
interface Version { id: string; version_no: number; state: string; state_label: string; manifest_hash: string; policy_version: string; purpose: string; scope: { organizations: string[]; tenant: string }; allowed_actions: string[]; blocked_actions: { key: string; label: string }[]; expires_at: string; expired: boolean; sources: Source[]; created_at: string; created_by: MemberLite | null; approval: { id: string; code: string; state: string; reviewers: (MemberLite | null)[]; content_hash: string; decided_at: string | null; i_am_reviewer: boolean } | null; eval_run: { id: string; code: string; finished_at: string | null; gate_passed: boolean; passed: number | null; cases: number | null } | null; activated_by: MemberLite | null; activated_at: string | null; activation_checklist: { key: string; label: string; ok: boolean }[]; can_activate: boolean }
interface Bundle { id: string; code: string; purpose: string; state: string; state_label: string; suspended_reason: string | null; current_version_no: number; version: number; owner: MemberLite | null; agent: { id: string; name: string; purpose: string; allowed_tools: string[]; org_name: string | null } | null; versions: Version[]; rules: string[]; can: { manage: boolean; activate: boolean; run_eval: boolean } }
interface Data { items: Bundle[]; agents: { id: string; name: string; purpose: string; status: string }[]; candidates: { document_id: string; code: string; title: string; classification: string }[]; orgs: { id: string; name: string }[]; can: { manage: boolean; activate: boolean; run_eval: boolean } }

const APPROVAL_LABEL: Record<string, string> = { pending: "Chờ duyệt", approved: "Đã duyệt", rejected: "Bị từ chối", changes_requested: "Yêu cầu sửa", stale: "Hết hiệu lực (manifest đã đổi)" };

export default function BundlesPage() {
  const { session } = useSession();
  const toast = useToast();
  const state = useApi<Data>("/bundles");
  useRealtime(["bundle.updated", "eval.updated", "approval.updated"], () => state.reload());
  const [url, setUrl] = useUrlState({ open: "", v: "" });
  const [creating, setCreating] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [missing, setMissing] = React.useState<{ key?: string; label: string }[]>([]);
  const [conflict, setConflict] = React.useState(false);
  const [confirmActivate, setConfirmActivate] = React.useState(false);
  const [suspendOpen, setSuspendOpen] = React.useState(false);
  const [decideOpen, setDecideOpen] = React.useState<"approve" | "reject" | null>(null);
  const stepUp = useStepUp();
  const call = async (name: string, path: string, body: unknown, ok: string) => {
    setBusy(name);
    setMissing([]);
    try {
      await api.post(path, body, newIdempotencyKey("bdl"));
      toast.push({ tone: "success", title: ok });
      state.reload();
      return true;
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "VERSION_CONFLICT") setConflict(true);
      else if (err.code === "GATE_FAILED" && Array.isArray((err.details as any)?.missing)) setMissing((err.details as any).missing);
      else if (err.code === "STEP_UP_REQUIRED") stepUp.ensure(() => undefined);
      else toast.push({ tone: "danger", title: err.message, detail: err.code ? `Mã ${err.code}` : undefined });
      return false;
    } finally {
      setBusy(null);
    }
  };
  return (
    <div>
      <ApiState state={state}>
        {(d) => {
          const b = d.items.find((x) => x.id === url.open || x.code === url.open) ?? d.items[0] ?? null;
          const v = b ? b.versions.find((x) => String(x.version_no) === url.v) ?? b.versions.find((x) => x.version_no === b.current_version_no) ?? b.versions[0] : null;
          const headerCta = <Button variant="primary" className="w-full md:w-auto" icon={<PackagePlus className="h-4 w-4" />} onClick={() => setCreating(true)} disabledReason={d.can.manage ? undefined : "Cần quyền quản lý gói tri thức"}>Tạo bản gói nháp</Button>;
          return (
            <>
              <PageHeader code="M28" title="Gói tri thức cho AI Agent" subtitle="Nguồn · Theo quyền được cấp" badges={<DemoDataBadge show={Boolean(session?.current?.tenant.is_demo)} />} actions={headerCta} />
              {conflict ? <div className="mb-4"><VersionConflict onReload={() => { setConflict(false); state.reload(); }} /></div> : null}
              {missing.length ? <div className="mb-4"><MissingList items={missing} title="Chưa đủ điều kiện" /></div> : null}
              {!b || !v ? (
                <Card><EmptyState title="Chưa có gói tri thức" description="Tạo bản gói nháp từ nguồn hiện hành bạn được xem." /></Card>
              ) : (
                <div className="space-y-5">
                  {d.items.length > 1 || b.versions.length > 1 ? (
                    <div className="flex flex-wrap items-end gap-3">
                      {d.items.length > 1 ? (
                        <Field label="Gói" htmlFor="b-sel"><Select id="b-sel" value={b.id} onChange={(e) => setUrl({ open: e.target.value, v: null })}>{d.items.map((x) => <option key={x.id} value={x.id}>{x.code} · {x.state_label}</option>)}</Select></Field>
                      ) : null}
                      <Field label="Phiên bản manifest" htmlFor="v-sel"><Select id="v-sel" value={String(v.version_no)} onChange={(e) => setUrl({ v: e.target.value })}>{b.versions.map((x) => <option key={x.id} value={x.version_no}>v{x.version_no} · {x.state_label}{x.version_no === b.current_version_no ? " · đang dùng" : ""}</option>)}</Select></Field>
                    </div>
                  ) : null}
                  {b.state === "suspended" ? <Notice tone="danger" title={`${b.code} đang tạm chặn`}>{b.suspended_reason ?? "Nguồn không còn hợp lệ"}. Agent Runtime từ chối phục vụ gói này cho tới khi có phiên bản mới được duyệt và kiểm thử.</Notice> : null}
                  {v.state === "proposed_update" ? <Notice tone="info" title="Đề xuất cập nhật">Nguồn có phiên bản mới nên hệ thống tạo đề xuất v{v.version_no}. Phiên bản đang dùng không bị thay âm thầm; đề xuất cần gửi duyệt và chạy lại kiểm thử.</Notice> : null}
                  <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
                    <Card title={`${b.code} · Manifest ${v.state_label.toLowerCase()}`} subtitle={<span className="inline-flex flex-wrap items-center gap-2">v{v.version_no} · <HashText hash={v.manifest_hash} label="manifest" /> · {v.policy_version}</span>}>
                      <SimpleTable
                        head={["Nội dung", "Phạm vi", "Tình trạng"]}
                        caption="Manifest gói tri thức"
                        rows={[
                          [b.code, v.sources.map((s) => s.label ?? "Nguồn ngoài phạm vi xem").join(" + "), <StateChip key="s" map={BUNDLE_STATE} value={v.state} />],
                          ["Mục đích", v.purpose, "Chỉ đọc"],
                          ["Phạm vi", `${v.scope.organizations.join(", ") || "Chưa giới hạn đơn vị"} / ${v.scope.tenant}`, "Có kiểm soát"],
                          ["Agent", b.agent ? `${b.agent.name}${b.agent.org_name ? ` · ${b.agent.org_name}` : ""}` : "Chưa có dữ liệu", "Quyền = người dùng ∩ agent"],
                          ["Hạn sử dụng", <TimeText key="e" iso={v.expires_at} withDate />, v.expired ? <StatusBadge key="x" tone="danger">Hết hạn</StatusBadge> : "Còn hạn"],
                          ["Hành động bên ngoài", v.allowed_actions.length ? v.allowed_actions.join(", ") : "Không được cấp", <StatusBadge key="b" tone="danger" icon={<Ban className="h-3.5 w-3.5" />}>Bị chặn</StatusBadge>]
                        ]}
                      />
                      <div className="mt-5"><NoteBox>Khi nguồn thu hồi hoặc quyền thay đổi, gói phải kiểm tra lại trước mỗi lần sử dụng. Gói là manifest, không đóng gói nội dung hay bí mật vào prompt.</NoteBox></div>
                      <details className="mt-4 text-sm">
                        <summary className="cursor-pointer font-semibold text-navy">Hành động luôn bị chặn với AI tri thức ({v.blocked_actions.length})</summary>
                        <ul className="mt-2 flex flex-wrap gap-1.5">{v.blocked_actions.map((a) => <li key={a.key}><StatusBadge tone="neutral">{a.label}</StatusBadge></li>)}</ul>
                      </details>
                      <div className="mt-5 flex flex-wrap gap-2 border-t border-border pt-4">
                        <Button icon={<FlaskConical className="h-4 w-4" />} loading={busy === "eval"} onClick={() => void call("eval", "/eval-runs", { bundle_id: b.id, bundle_version_no: v.version_no }, `Đã chạy kiểm thử cho ${b.code} v${v.version_no}`)} disabledReason={!b.can.run_eval ? "Cần quyền chạy bộ kiểm thử" : undefined}>Chạy kiểm thử cho phiên bản này</Button>
                        <Button icon={<Send className="h-4 w-4" />} loading={busy === "submit"} onClick={() => void call("submit", `/bundles/${b.id}/submit`, { version_no: v.version_no, expected_version: b.version }, "Đã gửi duyệt manifest")} disabledReason={!b.can.manage ? "Cần quyền quản lý gói" : !["draft", "proposed_update"].includes(v.state) ? "Chỉ gửi duyệt bản nháp hoặc đề xuất cập nhật" : undefined}>Gửi duyệt</Button>
                        <Button loading={busy === "redraft"} onClick={() => void call("redraft", `/bundles/${b.id}/versions`, { expected_version: b.version }, "Đã tạo phiên bản nháp từ bản hiện hành của nguồn")} disabledReason={!b.can.manage ? "Cần quyền quản lý gói" : v.sources.every((s) => s.status === "ok") ? "Nguồn đều hợp lệ, chưa cần phiên bản mới" : undefined}>Tạo phiên bản nháp từ bản hiện hành</Button>
                        {v.approval?.i_am_reviewer && v.approval.state === "pending" ? (
                          <>
                            <Button variant="primary" icon={<CheckCircle2 className="h-4 w-4" />} onClick={() => setDecideOpen("approve")}>Duyệt manifest</Button>
                            <Button icon={<XCircle className="h-4 w-4" />} onClick={() => setDecideOpen("reject")}>Từ chối</Button>
                          </>
                        ) : null}
                        <Button variant="primary" icon={<ShieldCheck className="h-4 w-4" />} onClick={() => stepUp.ensure(() => setConfirmActivate(true))} disabledReason={!b.can.activate ? "Chỉ chủ sở hữu DNA kích hoạt gói" : !v.can_activate ? "Chưa đủ điều kiện kích hoạt (xem danh sách bên phải)" : undefined}>Kích hoạt</Button>
                        <Button variant="danger" icon={<PauseCircle className="h-4 w-4" />} onClick={() => setSuspendOpen(true)} disabledReason={!(b.can.manage || b.can.activate) ? "Cần quyền quản lý gói" : b.state !== "active" ? "Chỉ tạm chặn gói đang hoạt động" : undefined}>Tạm chặn</Button>
                      </div>
                    </Card>
                    <div className="space-y-5">
                      <Card title="Nguồn được đề xuất">
                        <ul className="divide-y divide-border">
                          {v.sources.map((s, i) => (
                            <li key={s.version_id ?? i} className="flex gap-3 py-3 first:pt-0">
                              <span aria-hidden className={cn("mt-2 h-2 w-2 shrink-0 rounded-full", s.status === "ok" ? "bg-primary" : "bg-danger")} />
                              <div className="min-w-0">
                                <p className="font-semibold text-navy">{s.label ?? "Nguồn ngoài phạm vi xem của bạn"}</p>
                                {s.title ? <p className="text-sm text-muted">{s.title}</p> : null}
                                <p className={cn("text-sm", s.status === "ok" ? "text-success" : "text-danger")}>{s.status_label}{s.status === "outdated" && s.current_version_label ? ` (hiện hành ${s.current_version_label})` : ""}</p>
                              </div>
                            </li>
                          ))}
                          <li className="flex gap-3 py-3">
                            <span aria-hidden className="mt-2 h-2 w-2 shrink-0 rounded-full bg-primary" />
                            <div><p className="font-semibold text-navy">Quyền hành động</p><p className="text-sm text-muted">{v.allowed_actions.length ? v.allowed_actions.join(", ") : "Chỉ đọc, chưa cấp công cụ"}</p></div>
                          </li>
                          <li className="flex gap-3 py-3">
                            <span aria-hidden className="mt-2 h-2 w-2 shrink-0 rounded-full bg-primary" />
                            <div>
                              <p className="font-semibold text-navy">Kiểm thử</p>
                              <p className="text-sm text-muted">{v.eval_run ? `${v.eval_run.code} · ${v.eval_run.passed}/${v.eval_run.cases} ca đạt · ngưỡng ${v.eval_run.gate_passed ? "đạt" : "chưa đạt"} (engine demo tất định)` : "Chưa chạy bộ eval"}</p>
                            </div>
                          </li>
                          <li className="flex gap-3 py-3">
                            <span aria-hidden className="mt-2 h-2 w-2 shrink-0 rounded-full bg-primary" />
                            <div>
                              <p className="font-semibold text-navy">Phê duyệt</p>
                              <p className="text-sm text-muted">{v.approval ? `${v.approval.code} · ${APPROVAL_LABEL[v.approval.state] ?? v.approval.state} · người duyệt ${v.approval.reviewers.map((r) => r?.display_name ?? "Chưa xác định").join(", ")}` : "Chưa gửi duyệt"}</p>
                            </div>
                          </li>
                        </ul>
                      </Card>
                      <Card title="Điều kiện kích hoạt">
                        <ul className="space-y-2">
                          {v.activation_checklist.map((c) => (
                            <li key={c.key} className="flex items-start gap-2 text-sm">
                              {c.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden />}
                              <span className={c.ok ? "text-navy" : "text-text"}>{c.label}<span className="sr-only">{c.ok ? ": đạt" : ": chưa đạt"}</span></span>
                            </li>
                          ))}
                        </ul>
                        {v.activated_at ? <p className="mt-3 text-xs text-muted">Kích hoạt bởi {v.activated_by?.display_name ?? "Chưa xác định"} · <TimeText iso={v.activated_at} /></p> : null}
                      </Card>
                    </div>
                  </div>
                  <RiskConfirm open={confirmActivate} onClose={() => setConfirmActivate(false)} title={`Kích hoạt ${b.code} v${v.version_no}`} confirmLabel="Kích hoạt gói" loading={busy === "activate"}
                    items={[{ label: "Manifest", value: <HashText hash={v.manifest_hash} label="hash" /> }, { label: "Nguồn", value: v.sources.map((s) => s.label ?? "Nguồn ngoài phạm vi").join(" + ") }, { label: "Agent", value: b.agent?.name ?? "Chưa có" }, { label: "Kiểm thử", value: v.eval_run ? `${v.eval_run.code} · ngưỡng ${v.eval_run.gate_passed ? "đạt" : "chưa đạt"}` : "Chưa chạy" }, { label: "Phê duyệt", value: v.approval?.code ?? "Chưa có" }, { label: "Ảnh hưởng", value: "Agent Runtime bắt đầu phục vụ gói theo quyền người dùng ∩ agent; phiên bản đang dùng trước đó ngừng dùng" }]}
                    onConfirm={async () => { const ok = await call("activate", `/bundles/${b.id}/activate`, { version: String(v.version_no), eval_run: v.eval_run?.id ?? "", approval_id: v.approval?.id ?? "", expected_version: b.version }, `${b.code} v${v.version_no} đã hoạt động`); if (ok) setConfirmActivate(false); }} />
                  <ConfirmDialog open={suspendOpen} onClose={() => setSuspendOpen(false)} title={`Tạm chặn ${b.code}`} confirmLabel="Tạm chặn gói" tone="danger" requireReason loading={busy === "suspend"} description="Agent Runtime sẽ từ chối phục vụ gói này ngay; cần phiên bản mới được duyệt và kiểm thử để mở lại."
                    onConfirm={async (reason) => { const ok = await call("suspend", `/bundles/${b.id}/suspend`, { reason, expected_version: b.version }, `${b.code} đã tạm chặn`); if (ok) setSuspendOpen(false); }} />
                  <ConfirmDialog open={Boolean(decideOpen)} onClose={() => setDecideOpen(null)} title={decideOpen === "approve" ? `Duyệt manifest ${b.code} v${v.version_no}` : `Từ chối manifest ${b.code} v${v.version_no}`} confirmLabel={decideOpen === "approve" ? "Duyệt đúng manifest này" : "Từ chối"} tone={decideOpen === "approve" ? "primary" : "danger"} requireReason loading={busy === "decide"}
                    description={<span>Quyết định gắn với <HashText hash={v.manifest_hash} label="manifest" />. Duyệt không tự kích hoạt; kích hoạt cần thêm lần kiểm thử đạt ngưỡng.</span>}
                    onConfirm={async (reason) => { const ok = await call("decide", `/bundles/${b.id}/decide`, { approval_id: v.approval!.id, decision: decideOpen === "approve" ? "approve" : "reject", version_hash: v.manifest_hash, reason }, "Đã ghi quyết định duyệt"); if (ok) setDecideOpen(null); }} />
                </div>
              )}
              {creating ? <CreateBundle data={d} onClose={() => setCreating(false)} onDone={(id) => { setCreating(false); setUrl({ open: id, v: null }); state.reload(); }} /> : null}
              {stepUp.dialog}
            </>
          );
        }}
      </ApiState>
    </div>
  );
}

function CreateBundle({ data, onClose, onDone }: { data: Data; onClose: () => void; onDone: (id: string) => void }) {
  const toast = useToast();
  const [agentId, setAgentId] = React.useState(data.agents.find((a) => a.status === "active")?.id ?? "");
  const [purpose, setPurpose] = React.useState("");
  const [sources, setSources] = React.useState<string[]>([]);
  const [org, setOrg] = React.useState("");
  const [expires, setExpires] = React.useState("");
  const [pending, setPending] = React.useState(false);
  const [missing, setMissing] = React.useState<{ key?: string; label: string }[]>([]);
  const why = !agentId ? "Chọn agent" : purpose.trim().length < 5 ? "Mục đích tối thiểu 5 ký tự" : !sources.length ? "Chọn ít nhất một nguồn" : !expires ? "Chọn hạn sử dụng" : undefined;
  const submit = async () => {
    setPending(true);
    setMissing([]);
    try {
      const r = await api.post<{ id: string; code: string }>("/bundles", { agent_id: agentId, purpose: purpose.trim(), source_document_ids: sources, ...(org ? { organization_ids: [org] } : {}), expires_at: expires, allowed_actions: [] }, newIdempotencyKey("bdl-new"));
      toast.push({ tone: "success", title: `Đã tạo ${r.data.code} (bản nháp)` });
      onDone(r.data.id);
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "GATE_FAILED" && Array.isArray((err.details as any)?.missing)) setMissing((err.details as any).missing);
      else toast.push({ tone: "danger", title: err.message, detail: err.code ? `Mã ${err.code}` : undefined });
    } finally {
      setPending(false);
    }
  };
  return (
    <Modal open onClose={onClose} title="Tạo bản gói nháp" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={pending} disabledReason={why} onClick={() => void submit()}>Tạo bản nháp</Button></>}>
      <div className="space-y-4">
        <Notice tone="info">Chỉ chọn được tài liệu hiện hành bạn có quyền xem và mức bảo mật cho phép AI. Agent cũng phải có quyền đọc nguồn; gói chỉ đọc, không cấp hành động bên ngoài.</Notice>
        {missing.length ? <MissingList items={missing} title="Nguồn chưa hợp lệ" /> : null}
        <Field label="Agent" htmlFor="nb-agent" required><Select id="nb-agent" value={agentId} onChange={(e) => setAgentId(e.target.value)}>{data.agents.map((a) => <option key={a.id} value={a.id} disabled={a.status !== "active"}>{a.name}{a.status !== "active" ? " (tạm dừng)" : ""}</option>)}</Select></Field>
        <Field label="Mục đích" htmlFor="nb-purpose" required><Textarea id="nb-purpose" rows={2} value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="Ví dụ: Tra cứu quy trình tư vấn" /></Field>
        <fieldset>
          <legend className="mb-2 text-sm font-semibold text-navy">Nguồn ({sources.length} đã chọn)</legend>
          <div className="grid max-h-60 grid-cols-1 gap-1 overflow-y-auto rounded-lg border border-border p-2 sm:grid-cols-2">
            {data.candidates.map((c) => <Checkbox key={c.document_id} label={`${c.code} · ${c.title}`} checked={sources.includes(c.document_id)} onChange={(on) => setSources((s) => (on ? [...s, c.document_id] : s.filter((x) => x !== c.document_id)))} />)}
          </div>
        </fieldset>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Phạm vi đơn vị" htmlFor="nb-org"><Select id="nb-org" value={org} onChange={(e) => setOrg(e.target.value)}><option value="">Không giới hạn thêm</option>{data.orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></Field>
          <Field label="Hạn sử dụng" htmlFor="nb-exp" required><Input id="nb-exp" type="date" value={expires} onChange={(e) => setExpires(e.target.value)} /></Field>
        </div>
      </div>
    </Modal>
  );
}
