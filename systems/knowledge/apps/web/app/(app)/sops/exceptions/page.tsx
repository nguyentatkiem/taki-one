"use client";
/**
 * M23 Ngoại lệ và cải tiến SOP: vấn đề, bằng chứng, rủi ro, người duyệt, bản đề xuất. Ngoại lệ gắn đúng một lượt chạy + bước + hạn +
 * người duyệt; duyệt KHÔNG đổi SOP chung hay lượt chạy khác. "Tạo đề xuất cải tiến" đi về nháp SOP mới qua vòng biên soạn và duyệt.
 */
import * as React from "react";
import Link from "next/link";
import { Lightbulb, ShieldAlert } from "lucide-react";
import { Button, Card, Checkbox, EmptyState, Field, Input, Modal, Select, Textarea, useToast } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { DemoDataBadge, NoteBox, PersonLabel, RiskConfirm, type MemberLite } from "@/components/common";
import { ExceptionChip, ImprovementChip, OfflineNote, type RunDetail } from "@/components/g4-common";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy, timeOf } from "@/lib/format";

interface ExItem {
  id: string; code: string; title: string; description: string; evidence: string | null; risk: string | null;
  run: { id: string; code: string; state: string }; sop: { id: string; code: string; version_label: string }; step: { id: string; title: string };
  valid_until: string | null; expired: boolean; approver: MemberLite | null; status: string; status_label: string; decided_by: MemberLite | null; decided_at: string | null; decision_reason: string | null;
  created_by: MemberLite | null; version: number; scope_note: string; can_decide: { ok: boolean; reason: string | null };
}
interface CiItem {
  id: string; code: string; sop_code: string; sop_title: string; title: string; problem: string; evidence: string | null; risk: string | null; status: string; status_label: string;
  target: { sop_definition_id: string | null; version_label: string | null; state: string | null; state_label: string } | null; from_exception: { id: string; code: string | null } | null;
  reviewer: MemberLite | null; created_by: MemberLite | null; created_at: string | null;
}

type Row = { kind: "ex"; ex: ExItem } | { kind: "ci"; ci: CiItem };

function ImprovementModal({ open, onClose, options, exceptions, presetException, onDone }: { open: boolean; onClose: () => void; options: { code: string; title: string }[]; exceptions: ExItem[]; presetException: ExItem | null; onDone: () => void }) {
  const toast = useToast();
  const { can } = useSession();
  const [sop, setSop] = React.useState("");
  const [title, setTitle] = React.useState("");
  const [problem, setProblem] = React.useState("");
  const [evidence, setEvidence] = React.useState("");
  const [risk, setRisk] = React.useState("");
  const [fromEx, setFromEx] = React.useState("");
  const [draft, setDraft] = React.useState(false);
  React.useEffect(() => {
    if (!open) return;
    setSop(presetException?.sop.code ?? options[0]?.code ?? "");
    setTitle(presetException ? `Cải tiến từ ${presetException.code}: ${presetException.title}` : "");
    setProblem(presetException?.description ?? "");
    setEvidence(presetException ? presetException.code : "");
    setRisk("");
    setFromEx(presetException?.id ?? "");
    setDraft(false);
  }, [open, presetException, options]);
  const create = useAction(async (key: string) => api.post<{ code: string; status_label: string; draft: { version_label: string; sop_definition_id: string; created: boolean } | null }>("/sop-improvements", { sop_code: sop, title: title.trim(), problem: problem.trim(), ...(evidence.trim() ? { evidence: evidence.trim() } : {}), ...(risk.trim() ? { risk: risk.trim() } : {}), ...(fromEx ? { from_exception_id: fromEx } : {}), create_draft: draft }, key));
  const problems = [!sop && "SOP", title.trim().length < 3 && "Tiêu đề", problem.trim().length < 5 && "Vấn đề"].filter(Boolean) as string[];
  const exOptions = exceptions.filter((x) => x.sop.code === sop);
  return (
    <Modal open={open} onClose={onClose} title="Tạo đề xuất cải tiến" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={create.pending} disabledReason={problems.length ? `Còn thiếu: ${problems.join(", ")}` : null} onClick={async () => { const r = await create.run(); if (r) { toast.push({ tone: "success", title: `${r.data.code}: ${r.data.status_label}`, detail: r.data.draft ? `Bản nháp ${r.data.draft.version_label} sẵn sàng biên soạn; SOP hiện hành không đổi` : "Chủ quy trình sẽ xem xét" }); onDone(); onClose(); } }}>Gửi đề xuất</Button></>}>
      <div className="space-y-4">
        <Field label="SOP" htmlFor="ci-sop" required>
          <Select id="ci-sop" value={sop} onChange={(e) => { setSop(e.target.value); setFromEx(""); }}>
            {options.map((o) => <option key={o.code} value={o.code}>{o.code} · {o.title}</option>)}
          </Select>
        </Field>
        <Field label="Tiêu đề" htmlFor="ci-title" required><Input id="ci-title" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Vấn đề" htmlFor="ci-problem" required><Textarea id="ci-problem" rows={3} value={problem} onChange={(e) => setProblem(e.target.value)} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Bằng chứng" htmlFor="ci-ev" hint="Để trống: đề xuất ở trạng thái Cần xác minh"><Input id="ci-ev" value={evidence} onChange={(e) => setEvidence(e.target.value)} /></Field>
          <Field label="Rủi ro" htmlFor="ci-risk"><Input id="ci-risk" value={risk} onChange={(e) => setRisk(e.target.value)} /></Field>
        </div>
        <Field label="Từ ngoại lệ (không bắt buộc)" htmlFor="ci-ex">
          <Select id="ci-ex" value={fromEx} onChange={(e) => setFromEx(e.target.value)}>
            <option value="">Không gắn ngoại lệ</option>
            {exOptions.map((x) => <option key={x.id} value={x.id}>{x.code} · {x.title}</option>)}
          </Select>
        </Field>
        <Checkbox label="Tạo bản nháp SOP mới để biên soạn" description={can("sop.design") ? "Sao chép bản hiện hành thành nháp (hoặc gắn vào nháp đang có); cần quyền biên soạn tài liệu SOP" : "Vai trò của bạn không có quyền thiết kế SOP"} checked={draft} disabled={!can("sop.design")} onChange={setDraft} />
        <NoteBox>Đề xuất cải tiến không đổi SOP hiện hành hay lượt chạy đang mở; thay SOP phải qua vòng biên soạn và duyệt mới.</NoteBox>
      </div>
    </Modal>
  );
}

function ExceptionModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const runs = useApi<{ items: { id: string; code: string; state: string; sop: { code: string; version_label: string } }[] }>(open ? "/runs?state=running&limit=100" : null);
  const waiting = useApi<{ items: { id: string; code: string; state: string; sop: { code: string; version_label: string } }[] }>(open ? "/runs?state=waiting&limit=100" : null);
  const all = [...(runs.data?.items ?? []), ...(waiting.data?.items ?? [])];
  const [runId, setRunId] = React.useState("");
  const run = useApi<RunDetail>(open && runId ? `/runs/${runId}` : null);
  const [step, setStep] = React.useState("");
  const [title, setTitle] = React.useState("");
  const [desc, setDesc] = React.useState("");
  const [evidence, setEvidence] = React.useState("");
  const [risk, setRisk] = React.useState("");
  const [until, setUntil] = React.useState("");
  React.useEffect(() => {
    if (open) { setRunId(""); setStep(""); setTitle(""); setDesc(""); setEvidence(""); setRisk(""); setUntil(""); }
  }, [open]);
  React.useEffect(() => { if (!runId && all.length) setRunId(all[0].id); }, [all.length]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => { setStep(run.data?.current?.step_id ?? run.data?.steps[0]?.id ?? ""); }, [run.data]);
  const create = useAction(async (key: string) => api.post<{ code: string }>("/sop-exceptions", { run_id: runId, step_id: step, title: title.trim(), description: desc.trim(), ...(evidence.trim() ? { evidence: evidence.trim() } : {}), ...(risk.trim() ? { risk: risk.trim() } : {}), valid_until: new Date(until).toISOString() }, key));
  const problems = [!runId && "Lượt chạy", !step && "Bước", title.trim().length < 3 && "Tiêu đề", desc.trim().length < 5 && "Mô tả", !until && "Hạn hiệu lực"].filter(Boolean) as string[];
  return (
    <Modal open={open} onClose={onClose} title="Tạo ngoại lệ cho một lượt chạy" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={create.pending} disabledReason={problems.length ? `Còn thiếu: ${problems.join(", ")}` : null} onClick={async () => { const r = await create.run(); if (r) { toast.push({ tone: "success", title: `${r.data.code} chờ người duyệt`, detail: "Chỉ áp cho lượt chạy đã chọn" }); onDone(); onClose(); } }}>Gửi ngoại lệ</Button></>}>
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Lượt chạy" htmlFor="ex-run" required>
            <Select id="ex-run" value={runId} onChange={(e) => setRunId(e.target.value)}>
              {all.length ? all.map((r) => <option key={r.id} value={r.id}>{r.code} · {r.sop.code}/{r.sop.version_label}</option>) : <option value="">Không có lượt chạy đang mở</option>}
            </Select>
          </Field>
          <Field label="Bước" htmlFor="ex-step" required>
            <Select id="ex-step" value={step} onChange={(e) => setStep(e.target.value)}>
              {(run.data?.steps ?? []).map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Tiêu đề" htmlFor="ex-title" required><Input id="ex-title" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Mô tả" htmlFor="ex-desc" required><Textarea id="ex-desc" rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Bằng chứng" htmlFor="ex-ev"><Input id="ex-ev" value={evidence} onChange={(e) => setEvidence(e.target.value)} /></Field>
          <Field label="Rủi ro" htmlFor="ex-risk"><Input id="ex-risk" value={risk} onChange={(e) => setRisk(e.target.value)} /></Field>
          <Field label="Hiệu lực đến" htmlFor="ex-until" required><Input id="ex-until" type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} /></Field>
        </div>
        <p className="text-sm text-muted">Người duyệt mặc định là chủ quy trình; người tạo không tự duyệt. Ngoại lệ không trở thành quy tắc chung.</p>
      </div>
    </Modal>
  );
}

const FILTER = "h-11 rounded-lg border border-border bg-surface px-3 text-sm font-semibold text-navy md:h-10";

export default function SopExceptionsPage() {
  const toast = useToast();
  const online = useOnline();
  const { can } = useSession();
  const [f, setF] = useUrlState({ sop: "", status: "", owner: "" });
  const ex = useApi<{ items: ExItem[] }>(`/sop-exceptions${qs({})}`);
  const ci = useApi<{ items: CiItem[]; sop_options: { code: string; title: string }[] }>("/sop-improvements");
  useRealtime(["sop.updated", "run.updated"], () => { ex.reload(); ci.reload(); });
  const [creating, setCreating] = React.useState<{ preset: ExItem | null } | null>(null);
  const [creatingEx, setCreatingEx] = React.useState(false);
  const [deciding, setDeciding] = React.useState<{ ex: ExItem; decision: "approve" | "reject" } | null>(null);
  const decide = useAction(async (key: string, x: ExItem, decision: string, reason: string) => api.post(`/sop-exceptions/${x.id}/decide`, { decision, reason, expected_version: x.version }, key));
  const reload = () => { ex.reload(); ci.reload(); };
  const rows: Row[] = [...(ex.data?.items ?? []).map((x) => ({ kind: "ex" as const, ex: x })), ...(ci.data?.items ?? []).map((c) => ({ kind: "ci" as const, ci: c }))];
  const filtered = rows.filter((r) => {
    const sop = r.kind === "ex" ? r.ex.sop.code : r.ci.sop_code;
    const st = r.kind === "ex" ? r.ex.status : r.ci.status;
    const owner = r.kind === "ex" ? r.ex.approver?.id : r.ci.reviewer?.id;
    return (!f.sop || sop === f.sop) && (!f.status || st === f.status) && (!f.owner || owner === f.owner);
  });
  const owners = [...new Map(rows.map((r) => (r.kind === "ex" ? r.ex.approver : r.ci.reviewer)).filter(Boolean).map((m) => [m!.id, m!])).values()];
  const statuses = [...new Map(rows.map((r) => (r.kind === "ex" ? [r.ex.status, r.ex.status_label] : [r.ci.status, r.ci.status_label]))).entries()];
  const scopeOf = (c: CiItem) => (c.target ? `${c.sop_title} / ${c.target.version_label ?? "bản nháp ngoài phạm vi xem"}` : c.evidence ? c.sop_code : "Chưa đủ nguồn");
  return (
    <>
      <PageHeader code="M23" title="Ngoại lệ và cải tiến SOP" subtitle="Vấn đề · Theo quyền được cấp" breadcrumb={[{ href: "/sops", label: "Thư viện SOP" }, { href: "/sops/exceptions", label: "Ngoại lệ và cải tiến" }]} badges={<DemoDataBadge />} actions={<>
        <Button icon={<ShieldAlert className="h-4 w-4" />} disabledReason={!online ? "Đang ngoại tuyến" : !can("sop.run") ? "Vai trò không có quyền chạy SOP" : null} onClick={() => setCreatingEx(true)}>Tạo ngoại lệ</Button>
        <Button variant="primary" size="lg" className="w-full md:w-auto" icon={<Lightbulb className="h-4 w-4" />} disabledReason={!online ? "Đang ngoại tuyến" : !ci.data?.sop_options.length ? "Chưa có SOP trong phạm vi" : null} onClick={() => setCreating({ preset: null })}>Tạo đề xuất cải tiến</Button>
      </>} />
      <OfflineNote online={online} what="quyết định ngoại lệ" />
      <div className="mb-4 mt-2 flex flex-wrap gap-2" role="group" aria-label="Bộ lọc">
        <label className="sr-only" htmlFor="f-sop">Phạm vi</label>
        <select id="f-sop" className={FILTER} value={f.sop} onChange={(e) => setF({ sop: e.target.value || null })}>
          <option value="">Tất cả phạm vi</option>
          {(ci.data?.sop_options ?? []).map((o) => <option key={o.code} value={o.code}>{o.code}</option>)}
        </select>
        <label className="sr-only" htmlFor="f-status">Trạng thái</label>
        <select id="f-status" className={FILTER} value={f.status} onChange={(e) => setF({ status: e.target.value || null })}>
          <option value="">Theo trạng thái</option>
          {statuses.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <label className="sr-only" htmlFor="f-owner">Người duyệt</label>
        <select id="f-owner" className={FILTER} value={f.owner} onChange={(e) => setF({ owner: e.target.value || null })}>
          <option value="">Chủ sở hữu</option>
          {owners.map((m) => <option key={m.id} value={m.id}>{m.display_name}</option>)}
        </select>
      </div>
      <Card title="Nội dung và tình trạng hiện tại">
        {ci.error ? <p role="alert" className="mb-3 text-sm text-danger">Không tải được đề xuất cải tiến: {ci.error.message} (mã {ci.error.code})</p> : null}
        <ApiState state={ex}>
          {() => filtered.length === 0 ? <EmptyState title="Không có ngoại lệ hay đề xuất trong phạm vi" description="Ngoại lệ chỉ hiện với lượt chạy bạn được xem." /> : (
            <ul className="divide-y divide-border">
              {filtered.map((r) => r.kind === "ex" ? (
                <li key={r.ex.id} className="grid gap-2 py-4 md:grid-cols-[2fr_1.4fr_1fr_auto] md:items-start md:gap-4">
                  <div className="min-w-0">
                    <p className="font-bold text-navy">{r.ex.code} · {r.ex.title}</p>
                    <p className="text-sm text-muted">{r.ex.description}</p>
                    <p className="text-xs text-muted">Bằng chứng: {r.ex.evidence ?? "Chưa có"} · Rủi ro: {r.ex.risk ?? "Chưa đánh giá"}</p>
                  </div>
                  <div className="text-sm text-navy">
                    <Link href={`/runs/${r.ex.run.id}`} className="font-semibold text-primary hover:underline">{r.ex.run.code}</Link> / {r.ex.step.title}
                    <p className="text-xs text-muted">Hiệu lực đến {r.ex.valid_until ? `${timeOf(r.ex.valid_until)} ${dmy(r.ex.valid_until)}` : "Chưa đặt"}{r.ex.expired ? " · đã quá hạn" : ""}</p>
                    <p className="text-xs text-muted">{r.ex.scope_note}</p>
                  </div>
                  <div className="text-sm">
                    <PersonLabel member={r.ex.approver} sub="Người duyệt" size={26} />
                    {r.ex.decided_at ? <p className="mt-1 text-xs text-muted">{r.ex.decided_by?.display_name}: {r.ex.decision_reason}</p> : null}
                  </div>
                  <div className="flex flex-wrap items-start gap-2 md:flex-col md:items-end">
                    <ExceptionChip state={r.ex.status} />
                    {r.ex.status === "open" ? (
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" variant="primary" disabledReason={!online ? "Đang ngoại tuyến" : r.ex.can_decide.reason} onClick={() => setDeciding({ ex: r.ex, decision: "approve" })}>Duyệt</Button>
                        <Button size="sm" disabledReason={!online ? "Đang ngoại tuyến" : r.ex.can_decide.reason} onClick={() => setDeciding({ ex: r.ex, decision: "reject" })}>Từ chối</Button>
                      </div>
                    ) : null}
                    <Button size="sm" variant="link" disabledReason={!online ? "Đang ngoại tuyến" : null} onClick={() => setCreating({ preset: r.ex })}>Đề xuất cải tiến từ ngoại lệ</Button>
                  </div>
                </li>
              ) : (
                <li key={r.ci.id} className="grid gap-2 py-4 md:grid-cols-[2fr_1.4fr_1fr_auto] md:items-start md:gap-4">
                  <div className="min-w-0">
                    <p className="font-bold text-navy">{r.ci.code} · {r.ci.title}</p>
                    <p className="text-sm text-muted">{r.ci.problem}</p>
                    <p className="text-xs text-muted">Bằng chứng: {r.ci.evidence ?? "Chưa có"} · Rủi ro: {r.ci.risk ?? "Chưa đánh giá"}{r.ci.from_exception?.code ? ` · từ ${r.ci.from_exception.code}` : ""}</p>
                  </div>
                  <div className="text-sm text-navy">
                    {r.ci.target?.sop_definition_id ? <Link href={`/sops/${r.ci.target.sop_definition_id}/design`} className="font-semibold text-primary hover:underline">{scopeOf(r.ci)}</Link> : scopeOf(r.ci)}
                    {r.ci.target ? <p className="text-xs text-muted">Bản đề xuất: {r.ci.target.state_label}</p> : null}
                  </div>
                  <div className="text-sm"><PersonLabel member={r.ci.reviewer} sub="Người xem xét" size={26} /></div>
                  <div className="flex md:justify-end"><ImprovementChip state={r.ci.status} /></div>
                </li>
              ))}
            </ul>
          )}
        </ApiState>
        <div className="mt-5"><NoteBox>Đề xuất cải tiến được chủ quy trình xem xét. Chấp thuận một ngoại lệ không thay đổi SOP chung.</NoteBox></div>
      </Card>
      <ImprovementModal open={Boolean(creating)} onClose={() => setCreating(null)} options={ci.data?.sop_options ?? []} exceptions={ex.data?.items ?? []} presetException={creating?.preset ?? null} onDone={reload} />
      <ExceptionModal open={creatingEx} onClose={() => setCreatingEx(false)} onDone={reload} />
      <RiskConfirm
        open={Boolean(deciding)}
        onClose={() => setDeciding(null)}
        title={deciding?.decision === "approve" ? `Duyệt ${deciding.ex.code}` : `Từ chối ${deciding?.ex.code ?? ""}`}
        tone={deciding?.decision === "approve" ? "primary" : "danger"}
        requireReason
        loading={decide.pending}
        confirmLabel={deciding?.decision === "approve" ? "Duyệt ngoại lệ" : "Từ chối"}
        items={deciding ? [
          { label: "Phạm vi", value: `Chỉ ${deciding.ex.run.code} · ${deciding.ex.step.title}` },
          { label: "Hiệu lực đến", value: deciding.ex.valid_until ? `${timeOf(deciding.ex.valid_until)} ${dmy(deciding.ex.valid_until)}` : "Chưa đặt" },
          { label: "SOP chung", value: `${deciding.ex.sop.code}/${deciding.ex.sop.version_label}: không đổi` },
          { label: "Lượt chạy khác", value: "Không đổi" }
        ] : []}
        onConfirm={async (reason) => {
          if (!deciding) return;
          const r = await decide.run(deciding.ex, deciding.decision, reason);
          if (r) toast.push({ tone: "success", title: deciding.decision === "approve" ? `${deciding.ex.code} đã duyệt cho riêng ${deciding.ex.run.code}` : `${deciding.ex.code} đã từ chối` });
          setDeciding(null);
          reload();
        }}
      />
    </>
  );
}
