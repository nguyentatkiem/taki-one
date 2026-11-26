"use client";
/**
 * M15 Bộ câu hỏi nạp DNA: chọn trụ cột → câu hỏi → trả lời nháp + bằng chứng/nguồn + người xác nhận → "Lưu câu trả lời".
 * "AI chuẩn hoá" là chuẩn hoá tất định (không gọi mạng): tạo tuyên bố Chờ xác minh, KHÔNG tự công bố lời nói cá nhân thành chính sách.
 * Nháp câu trả lời giữ trên máy khi mất mạng (useOfflineDraft); không xếp hàng xác nhận.
 */
import * as React from "react";
import Link from "next/link";
import { FilePlus2, Save, Sparkles } from "lucide-react";
import { Button, Card, CheckList, Field, Input, Modal, Notice, Select, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DemoDataBadge, MemberPicker, MissingList, NoteBox, PersonLabel, TimeText, VersionConflict, useOfflineDraft, type MemberLite } from "@/components/common";
import { AnchorPicker, LabelChip, SourceDrawer, SourceLine, type AnswerView, type Labelled, type StatementView } from "@/components/g3-dna";
import { api, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface QuestionItem { id: string; pillar: string; pillar_name: string; ordinal: number; question: string; state: Labelled; statements: { id: string; code: string; claim: string; status: string }[]; answers: AnswerView[] }
interface QuestionsData { pillars: { key: string; name: string; code: string }[]; questions: QuestionItem[]; can: { contribute: boolean; verify: boolean }; rule: string }
interface NormalizeResult { statement: StatementView; normalization: { method: string; network: boolean; claim: string; notes: string[]; flags: string[] }; verification_missing: { key: string; label: string }[] }

export default function QuestionnairePage() {
  const toast = useToast();
  const online = useOnline();
  const { session } = useSession();
  const [url, setUrl] = useUrlState({ pillar: "customer", question: "" });
  const state = useApi<QuestionsData>(`/dna/questions?pillar=${encodeURIComponent(url.pillar)}`);
  useRealtime(["dna.updated", "resync"], () => state.reload());
  const q = state.data?.questions.find((x) => x.id === url.question) ?? state.data?.questions[0] ?? null;
  const [answer, setAnswer, clearAnswer] = useOfflineDraft(`dna-answer:${q?.id ?? "none"}`);
  const [evidence, setEvidence] = React.useState("");
  const [anchor, setAnchor] = React.useState("");
  const [showSource, setShowSource] = React.useState(false);
  const [verifier, setVerifier] = React.useState<MemberLite | null>(null);
  const [editing, setEditing] = React.useState<AnswerView | null>(null);
  const [conflict, setConflict] = React.useState(false);
  const [result, setResult] = React.useState<NormalizeResult | null>(null);
  const [src, setSrc] = React.useState<string | null>(null);
  const [fieldErr, setFieldErr] = React.useState<ApiError | null>(null);

  const reset = React.useCallback(() => {
    setEvidence("");
    setAnchor("");
    setShowSource(false);
    setEditing(null);
    setConflict(false);
    setFieldErr(null);
  }, []);
  React.useEffect(() => { reset(); }, [q?.id, reset]);

  const save = useAction(async (key: string) => {
    if (!q) return null;
    if (editing) return api.put(`/dna/answers/${editing.id}`, { answer: answer.trim(), evidence: evidence.trim() || null, source_anchor_id: anchor || null, verifier_member_id: verifier?.id, expected_version: editing.version }, key);
    return api.post("/dna/answers", { question_id: q.id, answer: answer.trim(), evidence: evidence.trim() || undefined, source_anchor_id: anchor || undefined, verifier_member_id: verifier?.id }, key);
  }, { silent: true });
  const normalize = useAction(async (key: string, id: string) => api.post<NormalizeResult>(`/dna/answers/${id}/normalize`, {}, key));

  const onSave = async () => {
    const r = await save.run();
    if (r) {
      toast.push({ tone: "success", title: "Đã lưu câu trả lời nháp", detail: "Chưa là DNA chính thức: cần nguồn và người có thẩm quyền xác nhận" });
      clearAnswer();
      reset();
      state.reload();
    }
  };
  React.useEffect(() => {
    const e = save.error;
    if (!e) return;
    if (e.code === "VERSION_CONFLICT") setConflict(true);
    else setFieldErr(e);
    if (e.code !== "VERSION_CONFLICT" && !e.fieldErrors) toast.push({ tone: "danger", title: e.message, detail: `Mã ${e.code}${e.requestId ? ` · ${e.requestId}` : ""}` });
  }, [save.error, toast]);

  const can = state.data?.can;
  const saveReason = !can ? "Đang tải" : !can.contribute ? "Cần quyền góp DNA (biên tập hoặc quản trị tri thức)" : !online ? "Mất mạng: nháp được giữ trên máy, lưu khi có mạng" : !q ? "Chọn câu hỏi" : answer.trim().length < 3 ? "Nhập câu trả lời nháp (tối thiểu 3 ký tự)" : null;
  const hasEvidence = Boolean(anchor || evidence.trim());
  const checks = [
    { label: "Nguồn và chủ sở hữu", ok: hasEvidence && Boolean(verifier || editing?.verifier), detail: hasEvidence ? "Có nguồn hoặc bằng chứng; có người chịu trách nhiệm xác nhận" : "Chưa có nguồn hoặc bằng chứng: sẽ ở trạng thái Chờ xác minh" },
    { label: "Phạm vi nội dung", ok: true, detail: "Chỉ chọn nguồn trong phạm vi bạn đọc được; không tự mở rộng quyền" },
    { label: "Phiên bản", ok: true, detail: "Mọi thay đổi có lịch sử; sửa nháp cần đúng phiên bản đang xem" },
    { label: "Quyết định", ok: Boolean(verifier || editing?.verifier), detail: "Đúng quyền và đúng bản: chỉ chủ sở hữu DNA xác nhận, cần xác thực lại" }
  ];

  return (
    <>
      <PageHeader
        code="M15"
        title="Bộ câu hỏi nạp DNA"
        subtitle="Câu hỏi · Theo quyền được cấp"
        breadcrumb={[{ href: "/dna", label: "DNA doanh nghiệp" }, { href: "/dna/questionnaire", label: "Bộ câu hỏi" }]}
        badges={<DemoDataBadge show={Boolean(session?.current?.tenant.is_demo)} />}
        actions={<Button variant="primary" className="w-full md:w-auto" icon={<Save className="h-4 w-4" />} loading={save.pending} disabledReason={saveReason} onClick={onSave}>{editing ? "Lưu thay đổi" : "Lưu câu trả lời"}</Button>}
      />
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-5">
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
              <Card title="Thông tin cần xác nhận">
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <Field label="Trụ cột" htmlFor="dna-pillar">
                    <Select id="dna-pillar" value={url.pillar} onChange={(e) => setUrl({ pillar: e.target.value, question: null })}>
                      {d.pillars.map((p) => <option key={p.key} value={p.key}>{p.code} {p.name}</option>)}
                    </Select>
                  </Field>
                  <Field label="Câu hỏi" htmlFor="dna-question">
                    <Select id="dna-question" value={q?.id ?? ""} onChange={(e) => setUrl({ question: e.target.value })}>
                      {d.questions.map((x) => <option key={x.id} value={x.id}>{x.ordinal}. {x.question}</option>)}
                    </Select>
                  </Field>
                  <Field label="Trả lời nháp" htmlFor="dna-answer" className="md:col-span-2" error={fieldErr?.fieldErrors?.answer} hint={editing ? `Đang sửa câu trả lời phiên bản ${editing.version}` : "Lời nói trong phỏng vấn chỉ là nháp"}>
                    <Textarea id="dna-answer" rows={3} value={answer} onChange={(e) => setAnswer(e.target.value)} disabled={!d.can.contribute} placeholder={d.can.contribute ? "Nhập câu trả lời như người được phỏng vấn nói" : "Bạn chỉ có quyền xem"} />
                  </Field>
                  <Field label="Bằng chứng" htmlFor="dna-evidence" error={fieldErr?.fieldErrors?.evidence} hint="Ví dụ: biên bản, số liệu có nguồn. Để trống nếu chưa có">
                    <Input id="dna-evidence" value={evidence} onChange={(e) => setEvidence(e.target.value)} disabled={!d.can.contribute} placeholder="Chưa bổ sung" />
                  </Field>
                  <Field label="Người xác nhận" htmlFor="dna-verifier" error={fieldErr?.fieldErrors?.verifier_member_id} hint="Mặc định: chủ sở hữu trụ cột">
                    <MemberPicker id="dna-verifier" value={verifier ?? editing?.verifier ?? null} onChange={setVerifier} role="dna_owner" placeholder="Chủ sở hữu DNA" label="Người xác nhận" />
                  </Field>
                  {showSource || anchor ? (
                    <Field label="Nguồn tài liệu" htmlFor="dna-anchor" className="md:col-span-2" error={fieldErr?.fieldErrors?.source_anchor_id} hint="Chỉ tài liệu hiện hành bạn đọc được">
                      <AnchorPicker id="dna-anchor" value={anchor} onChange={setAnchor} />
                    </Field>
                  ) : null}
                  <Field label="Trạng thái" htmlFor="dna-status" className="md:col-span-2">
                    <Input id="dna-status" readOnly value={editing ? editing.status.label : hasEvidence ? "Nháp có bằng chứng · chờ người xác nhận" : "Nháp · Chờ xác minh sau khi chuẩn hoá"} />
                  </Field>
                </div>
                <div className="mt-4"><NoteBox tone="warning">Câu trả lời này đang là bản nháp. Bổ sung nguồn trước khi gửi người có thẩm quyền xác nhận.</NoteBox></div>
                {conflict ? <div className="mt-3"><VersionConflict onReload={() => { reset(); state.reload(); }} message="Câu trả lời đã được cập nhật ở phiên khác. Nội dung bạn nhập vẫn giữ trên máy; tải bản mới rồi lưu lại." /></div> : null}
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button icon={<FilePlus2 className="h-4 w-4" />} disabledReason={d.can.contribute ? (showSource ? "Đã mở ô chọn nguồn" : null) : "Cần quyền góp DNA"} onClick={() => setShowSource(true)}>Thêm bằng chứng</Button>
                  {editing ? <Button variant="ghost" onClick={() => { reset(); clearAnswer(); }}>Huỷ sửa</Button> : null}
                </div>
              </Card>
              <Card title="Kiểm tra trước khi tiếp tục">
                <CheckList items={checks} />
                <p className="mt-4 text-xs text-muted">{d.rule}</p>
              </Card>
            </div>

            {q ? (
              <Card title={`Câu ${q.ordinal}. ${q.question}`} subtitle={`${q.pillar_name} · ${q.state.label}`} actions={<LabelChip v={q.state} />}>
                <div className="space-y-5">
                  <section aria-label="Tuyên bố của câu hỏi">
                    <h3 className="mb-2 text-sm font-bold text-navy">Tuyên bố DNA</h3>
                    {q.statements.length ? (
                      <ul className="space-y-1.5">{q.statements.map((s) => <li key={s.id} className="text-sm"><Link href={`/dna/statements/${s.id}`} className="font-semibold text-primary hover:underline">{s.code}</Link> · {s.claim}</li>)}</ul>
                    ) : <p className="text-sm text-muted">Chưa xác nhận: chưa có tuyên bố cho câu hỏi này.</p>}
                  </section>
                  <section aria-label="Câu trả lời nháp">
                    <h3 className="mb-2 text-sm font-bold text-navy">Câu trả lời bạn được xem</h3>
                    {q.answers.length ? (
                      <ul className="divide-y divide-border">
                        {q.answers.map((a) => (
                          <li key={a.id} className="flex flex-col gap-2 py-3 md:flex-row md:items-start md:justify-between">
                            <div className="min-w-0">
                              <p className="text-[15px] text-text [overflow-wrap:anywhere]">{a.answer}</p>
                              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
                                <LabelChip v={a.status} />
                                <span>Bằng chứng: {a.evidence_masked ? "Đã che theo quyền" : a.evidence ?? "Chưa bổ sung"}</span>
                                <span className="inline-flex items-center gap-1">Nguồn: <SourceLine source={a.source} onOpen={setSrc} /></span>
                                <span>Trả lời: {a.answered_by?.display_name ?? "Chưa rõ"} · <TimeText iso={a.updated_at} /></span>
                                {a.statement ? <Link href={`/dna/statements/${a.statement.id}`} className="font-semibold text-primary hover:underline">{a.statement.code} · {a.statement.status.label}</Link> : null}
                              </div>
                              {a.verifier ? <div className="mt-1 text-xs text-muted">Người xác nhận: <PersonLabel member={a.verifier} size={22} /></div> : null}
                            </div>
                            <div className="flex shrink-0 flex-wrap gap-2">
                              <Button size="sm" disabledReason={a.can_edit ? null : "Chỉ người trả lời sửa được câu trả lời còn nháp"} onClick={() => { setEditing(a); setAnswer(a.answer); setEvidence(a.evidence ?? ""); setAnchor(a.source?.visible ? a.source.anchor_id ?? "" : ""); setVerifier(a.verifier); }}>Sửa</Button>
                              <Button size="sm" variant="primary" icon={<Sparkles className="h-4 w-4" />} loading={normalize.pending} disabledReason={a.can_normalize ? (online ? null : "Mất mạng") : a.statement ? `Đã chuẩn hoá thành ${a.statement.code}` : "Chỉ người trả lời chuẩn hoá câu trả lời nháp"} onClick={async () => { const r = await normalize.run(a.id); if (r) { setResult(r.data); state.reload(); } }}>AI chuẩn hoá</Button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    ) : <p className="text-sm text-muted">Chưa có câu trả lời nào trong phạm vi bạn được xem.</p>}
                  </section>
                </div>
              </Card>
            ) : null}
            <MetaBar meta={state.meta} onRefresh={state.reload} />
          </div>
        )}
      </ApiState>
      <Modal open={Boolean(result)} onClose={() => setResult(null)} title="Kết quả AI chuẩn hoá" size="md" footer={<div className="flex justify-end gap-2"><Button onClick={() => setResult(null)}>Đóng</Button>{result ? <Link href={`/dna/statements/${result.statement.id}`} className="inline-flex h-10 items-center rounded-md bg-primary px-4 text-sm font-semibold text-white">Mở {result.statement.code}</Link> : null}</div>}>
        {result ? (
          <div className="space-y-3">
            <Notice tone="pending" title={`${result.statement.code} · ${result.statement.status.label}`}>Chuẩn hoá tất định, không gọi mạng. Tuyên bố chưa là chính sách: chỉ chủ sở hữu DNA xác nhận sau khi có nguồn hoặc bằng chứng.</Notice>
            <p className="rounded-lg border border-border bg-subtle p-3 text-[15px] text-navy">{result.normalization.claim}</p>
            {result.normalization.notes.length ? <ul className="list-disc space-y-1 pl-5 text-sm text-muted">{result.normalization.notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
            <MissingList title="Còn thiếu trước khi xác nhận" items={result.verification_missing} />
          </div>
        ) : null}
      </Modal>
      <SourceDrawer anchorId={src} onClose={() => setSrc(null)} />
    </>
  );
}
