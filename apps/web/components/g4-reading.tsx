"use client";
/**
 * Thành phần đọc bắt buộc (M24, M35): danh sách người trong đợt (ba cột độc lập: đã mở, đã xác nhận, đạt kiểm tra),
 * tạo đợt đọc (người không đọc được tài liệu bị báo, không tự cấp quyền), bài kiểm tra trong ứng dụng (không phải chứng nhận LMS).
 */
import * as React from "react";
import { Button, Drawer, Field, Input, Modal, Select, StatusBadge, Textarea, Toggle, useToast } from "@taki/design-system";
import { MemberPicker, NotConnected, PersonLabel, type MemberLite } from "@/components/common";
import { ReadingChip, type Ratio } from "./g4-common";
import { api, useAction, useApi } from "@/lib/api";
import { dmy, timeOf } from "@/lib/format";

export interface AssignmentDetail {
  assignment: { id: string; code: string; title: string; state: string; state_label: string; due_at: string | null; mandatory: boolean; reason: string | null; requires_assessment: boolean; lms_sync_state: string; is_demo: boolean; created_at: string | null; supersedes: { id: string; code: string } | null; superseded_by: { id: string; code: string } | null };
  document: { id: string; code: string; title: string; classification: string };
  version: { id: string; label: string; state: string; content_hash: string; effective_from: string | null; is_current: boolean } | null;
  content: string | null;
  content_note: string;
  is_target: boolean;
  my: { state: string; state_label: string; opened_at: string | null; acknowledged_at: string | null; assessment: { attempts: number; best_score: number | null; passed: boolean | null } | null } | null;
  can_ack: { ok: boolean; reason: string | null };
  history: { assignment_code: string; assignment_id: string; version_id: string; version_label: string; acknowledged_at: string | null; channel: string }[];
  assessment: { id: string; code: string; title: string; pass_score: number; max_attempts: number; state: string; approved_by: MemberLite | null; questions: { id: string; text: string; options: string[] }[]; my_attempts: number; my_best: number | null; my_passed: boolean | null; can_submit: { ok: boolean; reason: string | null } } | null;
  stats: { assigned: number; opened: Ratio; acknowledged: Ratio; passed: Ratio; not_acknowledged: Ratio } | null;
  people: { member: MemberLite | null; state: string; state_label: string; opened_at: string | null; open_count: number; acknowledged_at: string | null; ack_channel: string | null; assessment: { attempts: number; best_score: number | null; passed: boolean | null } | null; complete: boolean }[] | null;
  lms: { status: string; label: string; sandbox: boolean; last_success_at: string | null; note: string | null };
}

const at = (iso: string | null) => (iso ? `${timeOf(iso)} ${dmy(iso)}` : null);

export function PeopleDrawer({ assignmentId, open, onClose }: { assignmentId: string | null; open: boolean; onClose: () => void }) {
  const st = useApi<AssignmentDetail>(open && assignmentId ? `/reading-assignments/${assignmentId}` : null);
  const [onlyIncomplete, setOnlyIncomplete] = React.useState(true);
  const people = (st.data?.people ?? []).filter((p) => !onlyIncomplete || !p.complete);
  return (
    <Drawer open={open} onClose={onClose} title={st.data ? `Người trong ${st.data.assignment.code}` : "Người được giao"} width={640}>
      {st.error ? <p className="text-sm text-danger">{st.error.message}</p> : !st.data ? <p className="text-sm text-muted">Đang tải</p> : !st.data.people ? <p className="text-sm text-muted">Chỉ người có quyền báo cáo đào tạo xem danh sách người trong đợt.</p> : (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-navy">Chỉ người chưa hoàn tất</span>
            <Toggle label="Chỉ người chưa hoàn tất" checked={onlyIncomplete} onChange={setOnlyIncomplete} />
          </div>
          <p className="text-xs text-muted">Hoàn tất = đã xác nhận đúng phiên bản{st.data.assignment.requires_assessment ? " và đạt bài kiểm tra" : ""}. Đã mở KHÔNG tính là đã đọc.</p>
          {people.length ? (
            <ul className="divide-y divide-border">
              {people.map((p, i) => (
                <li key={p.member?.id ?? `p${i}`} className="space-y-2 py-3">
                  <div className="flex items-center justify-between gap-2"><PersonLabel member={p.member} /><ReadingChip state={p.state} /></div>
                  <dl className="grid grid-cols-3 gap-2 text-sm">
                    <div><dt className="text-xs text-muted">Đã mở</dt><dd className="font-semibold text-navy">{p.opened_at ? at(p.opened_at) : "Chưa mở"}</dd></div>
                    <div><dt className="text-xs text-muted">Đã xác nhận</dt><dd className="font-semibold text-navy">{p.acknowledged_at ? at(p.acknowledged_at) : "Chưa xác nhận"}</dd></div>
                    <div><dt className="text-xs text-muted">Bài kiểm tra</dt><dd className="font-semibold text-navy">{!p.assessment ? "Không yêu cầu" : p.assessment.passed ? `Đạt (${p.assessment.best_score})` : p.assessment.attempts ? `Chưa đạt (${p.assessment.best_score}, ${p.assessment.attempts} lần)` : "Chưa làm"}</dd></div>
                  </dl>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted">Mọi người trong đợt đã hoàn tất.</p>}
          <NotConnected what="LMS" sandbox={st.data.lms.sandbox} lastSync={st.data.lms.last_success_at} reason={st.data.lms.note} />
        </div>
      )}
    </Drawer>
  );
}

interface Options { documents: { id: string; code: string; title: string; version_id: string; version_label: string | null; assessments: { id: string; code: string; title: string }[] }[] }

export function CreateAssignmentModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (id: string) => void }) {
  const toast = useToast();
  const opts = useApi<Options>(open ? "/reading/options" : null);
  const ref = useApi<{ orgs: { id: string; name: string }[] }>(open ? "/reference" : null);
  const [doc, setDoc] = React.useState("");
  const [members, setMembers] = React.useState<MemberLite[]>([]);
  const [org, setOrg] = React.useState("");
  const [due, setDue] = React.useState("");
  const [quiz, setQuiz] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [skipped, setSkipped] = React.useState<{ member_id: string; reason: string }[]>([]);
  React.useEffect(() => {
    if (open) { setDoc(""); setMembers([]); setOrg(""); setDue(""); setQuiz(false); setReason(""); setSkipped([]); }
  }, [open]);
  React.useEffect(() => { if (!doc && opts.data?.documents.length) setDoc(opts.data.documents[0].id); }, [opts.data, doc]);
  const d = opts.data?.documents.find((x) => x.id === doc);
  const create = useAction(async (key: string) => api.post<{ id: string; code: string; targets: number; skipped: { member_id: string; reason: string }[] }>("/reading-assignments", { document_id: doc, version_id: d?.version_id, member_ids: members.map((m) => m.id), org_ids: org ? [org] : [], ...(due ? { due_at: new Date(due).toISOString() } : {}), requires_assessment: quiz, reason: reason.trim() }, key), { silent: true });
  const problems = [!doc && "Tài liệu", !members.length && !org && "Người hoặc đơn vị được giao", reason.trim().length < 5 && "Lý do"].filter(Boolean) as string[];
  React.useEffect(() => {
    const e = create.error;
    if (!e) return;
    setSkipped((e.details?.skipped as { member_id: string; reason: string }[] | undefined) ?? []);
    toast.push({ tone: "danger", title: e.message, detail: e.code });
  }, [create.error, toast]);
  return (
    <Modal open={open} onClose={onClose} title="Tạo đợt đọc bắt buộc" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={create.pending} disabledReason={problems.length ? `Còn thiếu: ${problems.join(", ")}` : null} onClick={async () => {
      const r = await create.run();
      if (r) {
        setSkipped(r.data.skipped);
        toast.push({ tone: r.data.skipped.length ? "warning" : "success", title: `${r.data.code}: giao ${r.data.targets} người`, detail: r.data.skipped.length ? `${r.data.skipped.length} người không đọc được tài liệu nên không được giao (không tự cấp quyền)` : "LMS chưa kết nối: không tạo giao học ở LMS" });
        onDone(r.data.id);
        if (!r.data.skipped.length) onClose();
      }
    }}>Giao đọc</Button></>}>
      <div className="space-y-4">
        <Field label="Tài liệu (bản hiện hành)" htmlFor="ra-doc" required>
          <Select id="ra-doc" value={doc} onChange={(e) => { setDoc(e.target.value); setQuiz(false); }}>
            {(opts.data?.documents ?? []).map((x) => <option key={x.id} value={x.id}>{x.code} · {x.title} · {x.version_label}</option>)}
          </Select>
        </Field>
        <Field label="Người được giao" htmlFor="ra-member" hint="Người không có quyền đọc tài liệu sẽ được báo lại, hệ thống không tự cấp quyền">
          <div className="space-y-2">
            <MemberPicker id="ra-member" value={null} onChange={(m) => { if (m && !members.some((x) => x.id === m.id)) setMembers((xs) => [...xs, m]); }} exclude={members.map((m) => m.id)} label="Thêm người được giao" />
            {members.length ? <ul className="flex flex-wrap gap-2">{members.map((m) => <li key={m.id}><button type="button" onClick={() => setMembers((xs) => xs.filter((x) => x.id !== m.id))} className="inline-flex min-h-9 items-center gap-1 rounded-full border border-border px-3 text-sm text-navy hover:bg-subtle" aria-label={`Bỏ ${m.display_name}`}>{m.display_name} ×</button></li>)}</ul> : null}
          </div>
        </Field>
        <Field label="Hoặc cả đơn vị" htmlFor="ra-org">
          <Select id="ra-org" value={org} onChange={(e) => setOrg(e.target.value)}>
            <option value="">Không chọn</option>
            {(ref.data?.orgs ?? []).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </Select>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Hạn xác nhận" htmlFor="ra-due"><Input id="ra-due" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
          <div className="flex items-end gap-3 pb-2">
            <Toggle label="Yêu cầu bài kiểm tra" checked={quiz} disabled={!d?.assessments.length} disabledReason="Chưa có bài kiểm tra được duyệt cho phiên bản này" onChange={setQuiz} />
            <span className="text-sm text-navy">{d?.assessments.length ? `Bài kiểm tra ${d.assessments[0].code}` : "Chưa có bài kiểm tra được duyệt"}</span>
          </div>
        </div>
        <Field label="Lý do" htmlFor="ra-reason" required><Textarea id="ra-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {skipped.length ? (
          <div role="alert" className="rounded-lg border border-warning/40 bg-warning-soft px-4 py-3 text-sm text-warning">
            <p className="font-semibold">Không giao cho {skipped.length} người (không tự cấp quyền):</p>
            <ul className="mt-1 list-disc pl-5">{skipped.map((s) => <li key={s.member_id}>{members.find((m) => m.id === s.member_id)?.display_name ?? s.member_id}: {s.reason}</li>)}</ul>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

/** Bài kiểm tra trong ứng dụng: kết quả riêng, không thay xác nhận đã đọc, không phải chứng nhận LMS. */
export function QuizCard({ detail, onDone, online }: { detail: AssignmentDetail; onDone: () => void; online: boolean }) {
  const toast = useToast();
  const a = detail.assessment;
  const [answers, setAnswers] = React.useState<Record<string, number>>({});
  const submit = useAction(async (key: string) => api.post<{ score: number; passed: boolean; remaining: number; note: string }>(`/assessments/${a!.id}/submit`, { assignment_id: detail.assignment.id, answers: a!.questions.map((q) => answers[q.id] ?? -1) }, key));
  if (!a) return null;
  const missing = a.questions.filter((q) => answers[q.id] === undefined).length;
  return (
    <section className="rounded-xl border border-border bg-surface p-4" aria-labelledby="quiz-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="quiz-title" className="text-lg font-bold text-navy">{a.title}</h2>
        {a.my_passed ? <StatusBadge tone="success">Đã đạt ({a.my_best})</StatusBadge> : a.my_attempts ? <StatusBadge tone="warning">Chưa đạt ({a.my_best}, {a.my_attempts}/{a.max_attempts} lần)</StatusBadge> : <StatusBadge tone="neutral">Chưa làm</StatusBadge>}
      </div>
      <p className="mt-1 text-sm text-muted">Điểm đạt {a.pass_score}, tối đa {a.max_attempts} lần (cấu hình của bài, do {a.approved_by?.display_name ?? "người có thẩm quyền"} duyệt). Kết quả này riêng với xác nhận đã đọc.</p>
      {a.can_submit.ok ? (
        <form className="mt-3 space-y-4" onSubmit={async (e) => { e.preventDefault(); const r = await submit.run(); if (r) { toast.push({ tone: r.data.passed ? "success" : "warning", title: r.data.passed ? `Đạt ${r.data.score}/100` : `Chưa đạt ${r.data.score}/100`, detail: r.data.passed ? r.data.note : `Còn ${r.data.remaining} lần làm` }); setAnswers({}); onDone(); } }}>
          {a.questions.map((q, i) => (
            <fieldset key={q.id} className="space-y-2">
              <legend className="text-base font-semibold text-navy">{i + 1}. {q.text}</legend>
              {q.options.map((o, j) => (
                <label key={j} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-border px-3 text-base has-[:checked]:border-primary has-[:checked]:bg-primary-soft">
                  <input type="radio" name={q.id} checked={answers[q.id] === j} onChange={() => setAnswers((x) => ({ ...x, [q.id]: j }))} className="h-5 w-5" />
                  {o}
                </label>
              ))}
            </fieldset>
          ))}
          <Button type="submit" size="lg" className="w-full" loading={submit.pending} disabledReason={!online ? "Đang ngoại tuyến: không gửi bài" : missing ? `Còn ${missing} câu chưa chọn` : null}>Nộp bài kiểm tra</Button>
        </form>
      ) : <p className="mt-2 text-sm text-muted">{a.can_submit.reason}</p>}
    </section>
  );
}
