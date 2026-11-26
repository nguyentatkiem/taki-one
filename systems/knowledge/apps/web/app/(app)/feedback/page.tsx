"use client";
/** M27 · Phản hồi và khoảng trống: câu hỏi chưa đáp ứng, phản hồi, nguồn, chủ sở hữu; tạo yêu cầu bổ sung. Không tự huấn luyện, không sửa nguồn. */
import * as React from "react";
import { CheckCircle2, ClipboardCheck, FilePlus2, SearchCheck, XCircle } from "lucide-react";
import { Button, Card, EmptyState, Field, Input, Modal, Notice, Select, StatusBadge, Tabs, Textarea, useToast } from "@taki/design-system";
import { FEEDBACK_STATUS, GAP_STATUS, ANSWER_STATUS } from "@taki/contracts";
import { ApiState, PageHeader } from "@/components/page";
import { DemoDataBadge, MemberPicker, PersonLabel, StateChip, TimeText, VersionConflict, type MemberLite } from "@/components/common";
import { api, newIdempotencyKey, useAction, useApi, type ApiError } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface FbItem { id: string; code: string; answer_id: string | null; answer_code: string | null; answer_status: string | null; question: string | null; rating: string; rating_label: string; reason: string | null; error_class: string | null; error_class_label: string; status: string; status_label: string; training_use: boolean; owner: MemberLite | null; submitted_by: MemberLite | null; created_at: string; version: number; can_classify: boolean; sources: { anchor_id: string; code: string | null; version_label: string | null; section: string | null; blocked: boolean; reason_label: string }[]; review_task: { id: string; status: string; due_at: string | null } | null }
interface GapItem { id: string; code: string; title: string; question: string | null; detail: string; source_hint: string | null; status: string; status_label: string; next_statuses: string[]; owner: MemberLite | null; coordinator: MemberLite | null; occurrences: number; from_answer_id: string | null; updated_at: string; version: number; can_update: boolean }
interface Unanswered { key: string; question: string; count: number; last_at: string; status: string; status_label: string; sample_answer_id: string; sample_code: string; gap: string | null; linked_gap: string | null }
interface Task { id: string; kind: string; title: string; assignee: MemberLite | null; status: string; due_at: string | null; mine: boolean }
interface FbData { can_manage: boolean; policy_note: string; feedback: FbItem[]; gaps: GapItem[]; unanswered: Unanswered[]; review_tasks: Task[]; labels: { rating: Record<string, string>; error_class: Record<string, string> } }
interface VerifyData { code: string; all_supported: boolean; threshold: number; claims: { text: string; supported: boolean; support: number; verdict: string; cited: { code: string | null; section: string | null; reason_label: string }[] }[]; note: string }

type Tab = "gaps" | "feedback" | "tasks";

export default function FeedbackPage() {
  const { session } = useSession();
  const state = useApi<FbData>("/feedback");
  useRealtime(["badge.changed", "answer.updated"], () => state.reload());
  const [tab, setTab] = React.useState<Tab>("gaps");
  const [gapForm, setGapForm] = React.useState<{ question: string; from_answer_id: string | null; title: string } | null>(null);
  const [classify, setClassify] = React.useState<FbItem | null>(null);
  const [verify, setVerify] = React.useState<{ item: FbItem; data: VerifyData | null; error: string | null } | null>(null);
  const [conflict, setConflict] = React.useState(false);
  const setGap = useAction(async (key, g: GapItem, status: string) => api.post(`/gaps/${g.id}/status`, { status, expected_version: g.version }, key));
  const runVerify = async (item: FbItem) => {
    setVerify({ item, data: null, error: null });
    try {
      const r = await api.post<VerifyData>(`/answers/${item.answer_id}/verify`, {});
      setVerify({ item, data: r.data, error: null });
    } catch (e) {
      setVerify({ item, data: null, error: (e as ApiError).message });
    }
  };
  return (
    <div>
      <PageHeader
        code="M27"
        title="Phản hồi và khoảng trống"
        subtitle="Câu hỏi chưa đáp ứng · Phản hồi · Nguồn · Chủ sở hữu"
        badges={<DemoDataBadge show={Boolean(session?.current?.tenant.is_demo)} />}
        actions={<Button variant="primary" className="w-full md:w-auto" icon={<FilePlus2 className="h-4 w-4" />} onClick={() => setGapForm({ question: "", from_answer_id: null, title: "" })} disabledReason={state.data && !state.data.can_manage ? "Chỉ người điều phối tri thức tạo yêu cầu không gắn câu hỏi; hãy tạo từ câu hỏi chưa đáp ứng của bạn" : undefined}>Tạo yêu cầu bổ sung</Button>}
      />
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-5">
            <Notice tone="info" title="Không tự học">{d.policy_note}</Notice>
            {conflict ? <VersionConflict onReload={() => { setConflict(false); state.reload(); }} /> : null}
            <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ key: "gaps", label: `Câu hỏi chưa đáp ứng (${d.unanswered.length + d.gaps.length})` }, { key: "feedback", label: `Phản hồi (${d.feedback.length})` }, { key: "tasks", label: `Việc review (${d.review_tasks.length})` }]} />
            {tab === "gaps" ? (
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                <Card title="Khoảng trống tri thức" subtitle="Yêu cầu bổ sung đang chờ chủ sở hữu">
                  {d.gaps.length ? (
                    <ul className="divide-y divide-border">
                      {d.gaps.map((g) => (
                        <li key={g.id} className="space-y-2 py-4 first:pt-0">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <p className="font-semibold text-navy">{g.code} · {g.title}</p>
                            <StateChip map={GAP_STATUS} value={g.status} />
                          </div>
                          <p className="text-sm text-text">{g.detail}</p>
                          {g.question ? <p className="text-sm text-muted">Câu hỏi: {g.question}</p> : null}
                          <div className="flex flex-wrap items-center gap-3 text-sm">
                            <PersonLabel member={g.owner} sub="Chủ sở hữu" size={28} />
                            <span className="text-muted">{g.occurrences} lần hỏi{g.source_hint ? ` · Nguồn gợi ý: ${g.source_hint}` : ""}</span>
                          </div>
                          {g.can_update && g.next_statuses.length ? (
                            <div className="flex flex-wrap items-center gap-2">
                              <label htmlFor={`gap-${g.id}`} className="text-sm text-muted">Chuyển trạng thái</label>
                              <Select id={`gap-${g.id}`} value="" disabled={setGap.pending} onChange={async (e) => { if (!e.target.value) return; await setGap.run(g, e.target.value); state.reload(); }} className="w-auto">
                                <option value="">Chọn trạng thái</option>
                                {g.next_statuses.map((s) => <option key={s} value={s}>{GAP_STATUS[s]?.label ?? s}</option>)}
                              </Select>
                            </div>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : <EmptyState title="Chưa có khoảng trống" />}
                </Card>
                <Card title="Câu hỏi AI chưa đáp ứng" subtitle={d.can_manage ? "Gom theo câu hỏi, không hiển thị người hỏi" : "Câu hỏi của bạn chưa có căn cứ"}>
                  {d.unanswered.length ? (
                    <ul className="divide-y divide-border">
                      {d.unanswered.map((u) => (
                        <li key={u.key} className="flex flex-wrap items-start justify-between gap-3 py-4 first:pt-0">
                          <div className="min-w-0 flex-1 space-y-1">
                            <p className="font-semibold text-navy">{u.question}</p>
                            <p className="flex flex-wrap items-center gap-2 text-xs text-muted"><StateChip map={ANSWER_STATUS} value={u.status} />{u.count} lần · gần nhất <TimeText iso={u.last_at} /> · {u.sample_code}</p>
                            {u.gap ? <p className="text-sm text-warning">{u.gap}</p> : null}
                          </div>
                          {u.linked_gap ? <StatusBadge tone="info">Đã có {u.linked_gap}</StatusBadge> : <Button size="sm" icon={<FilePlus2 className="h-4 w-4" />} onClick={() => setGapForm({ question: u.question, from_answer_id: u.sample_answer_id, title: u.question.slice(0, 120) })}>Tạo yêu cầu bổ sung</Button>}
                        </li>
                      ))}
                    </ul>
                  ) : <EmptyState title="Chưa có câu hỏi chưa đáp ứng" description="Câu trả lời thiếu căn cứ hoặc gặp mâu thuẫn sẽ hiện ở đây." />}
                </Card>
              </div>
            ) : null}
            {tab === "feedback" ? (
              <Card title="Phản hồi về câu trả lời" subtitle="Chủ sở hữu phân loại lỗi: nguồn sai, nguồn thiếu, truy hồi sai, suy luận sai hoặc giao diện gây hiểu nhầm" bodyClassName="p-0">
                {d.feedback.length ? (
                  <ul className="divide-y divide-border">
                    {d.feedback.map((f) => (
                      <li key={f.id} className="space-y-2 px-5 py-4">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <p className="font-semibold text-navy">{f.code} · {f.rating_label} · {f.answer_code ?? "Không gắn câu trả lời"}</p>
                          <div className="flex flex-wrap gap-1.5"><StateChip map={FEEDBACK_STATUS} value={f.status} /><StatusBadge tone="neutral">{f.error_class_label}</StatusBadge><StatusBadge tone="neutral" title="Phản hồi không dùng để huấn luyện mô hình">Không huấn luyện</StatusBadge></div>
                        </div>
                        {f.question ? <p className="text-sm text-text">Câu hỏi: {f.question}</p> : null}
                        {f.reason ? <p className="text-sm text-muted">Lý do: {f.reason}</p> : null}
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                          <span className="text-muted">Nguồn:</span>
                          {f.sources.length ? f.sources.map((s) => s.blocked ? <StatusBadge key={s.anchor_id} tone="danger">{s.reason_label}</StatusBadge> : <span key={s.anchor_id} className="rounded-md bg-primary-soft px-2 py-0.5 text-xs font-semibold text-primary">{s.code} {s.version_label} · {s.section}</span>) : <span className="text-muted">Không có nguồn</span>}
                        </div>
                        <div className="flex flex-wrap items-center gap-3">
                          <PersonLabel member={f.owner} sub="Chủ sở hữu xử lý" size={28} />
                          {f.submitted_by ? <span className="text-xs text-muted">Gửi bởi {f.submitted_by.display_name}</span> : null}
                          <span className="text-xs text-muted"><TimeText iso={f.created_at} /></span>
                          {f.review_task ? <span className="text-xs text-muted">Việc review: {f.review_task.status === "open" ? "đang mở" : "đã xong"}{f.review_task.due_at ? ` · hạn ${new Date(f.review_task.due_at).toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" })}` : ""}</span> : null}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <Button size="sm" icon={<SearchCheck className="h-4 w-4" />} onClick={() => void runVerify(f)} disabledReason={f.answer_id ? undefined : "Phản hồi không gắn câu trả lời"}>Kiểm tra lại dẫn nguồn</Button>
                          <Button size="sm" icon={<ClipboardCheck className="h-4 w-4" />} onClick={() => setClassify(f)} disabledReason={!f.can_classify ? "Chỉ chủ sở hữu hoặc người điều phối tri thức phân loại" : ["fixed", "rejected"].includes(f.status) ? "Phản hồi đã đóng" : undefined}>Phân loại lỗi</Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : <EmptyState title="Chưa có phản hồi" />}
              </Card>
            ) : null}
            {tab === "tasks" ? (
              <Card title="Việc review" subtitle="Từ phản hồi, khoảng trống và mâu thuẫn nguồn; không tự sửa tài liệu" bodyClassName="p-0">
                {d.review_tasks.length ? (
                  <ul className="divide-y divide-border">
                    {d.review_tasks.map((t) => (
                      <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                        <div className="min-w-0">
                          <p className="font-semibold text-navy">{t.title}</p>
                          <p className="text-xs text-muted">{t.kind === "feedback" ? "Phản hồi" : t.kind === "gap" ? "Khoảng trống" : "Mâu thuẫn nguồn"}{t.due_at ? ` · hạn ${new Date(t.due_at).toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" })}` : ""}</p>
                        </div>
                        <div className="flex items-center gap-2"><PersonLabel member={t.assignee} size={26} />{t.mine ? <StatusBadge tone="info">Của tôi</StatusBadge> : null}</div>
                      </li>
                    ))}
                  </ul>
                ) : <EmptyState title="Không có việc review" />}
              </Card>
            ) : null}
            {gapForm ? <GapDialog init={gapForm} onClose={() => setGapForm(null)} onDone={() => { setGapForm(null); state.reload(); }} /> : null}
            {classify ? <ClassifyDialog item={classify} labels={d.labels.error_class} onClose={() => setClassify(null)} onDone={() => { setClassify(null); state.reload(); }} onConflict={() => { setClassify(null); setConflict(true); }} /> : null}
            <Modal open={Boolean(verify)} onClose={() => setVerify(null)} title={`Kiểm tra lại dẫn nguồn${verify?.item.answer_code ? ` · ${verify.item.answer_code}` : ""}`} footer={<Button onClick={() => setVerify(null)}>Đóng</Button>}>
              {verify?.error ? <Notice tone="danger">{verify.error}</Notice> : !verify?.data ? <p className="text-sm text-muted">Đang kiểm từng khẳng định với đúng đoạn được dẫn…</p> : (
                <div className="space-y-3">
                  <Notice tone={verify.data.all_supported ? "success" : "danger"} title={verify.data.all_supported ? "Mọi khẳng định được đoạn dẫn hỗ trợ" : "Có khẳng định không được đoạn dẫn hỗ trợ"}>Có citation chưa đủ: mỗi khẳng định phải được chính đoạn được dẫn hỗ trợ (ngưỡng {verify.data.threshold}).</Notice>
                  <ul className="space-y-2">
                    {verify.data.claims.map((c, i) => (
                      <li key={i} className="rounded-lg border border-border p-3 text-sm">
                        <p className="flex items-start gap-2 font-semibold text-navy">{c.supported ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden />}{c.text}</p>
                        <p className="mt-1 text-muted">{c.verdict} · mức hỗ trợ {c.support} · dẫn {c.cited.map((x) => `${x.code ?? "nguồn bị che"} ${x.section ?? ""}`).join(", ")}</p>
                      </li>
                    ))}
                  </ul>
                  <p className="text-xs text-muted">{verify.data.note}</p>
                </div>
              )}
            </Modal>
          </div>
        )}
      </ApiState>
    </div>
  );
}

function GapDialog({ init, onClose, onDone }: { init: { question: string; from_answer_id: string | null; title: string }; onClose: () => void; onDone: () => void }) {
  const [title, setTitle] = React.useState(init.title);
  const [question, setQuestion] = React.useState(init.question);
  const [detail, setDetail] = React.useState("");
  const [hint, setHint] = React.useState("");
  const [owner, setOwner] = React.useState<MemberLite | null>(null);
  const create = useAction(async (key) => api.post<{ code: string }>("/gaps", { title: title.trim(), ...(question.trim() ? { question: question.trim() } : {}), detail: detail.trim(), ...(hint.trim() ? { source_hint: hint.trim() } : {}), owner_member_id: owner!.id, ...(init.from_answer_id ? { from_answer_id: init.from_answer_id } : {}) }, key));
  const why = title.trim().length < 3 ? "Nhập tiêu đề" : detail.trim().length < 5 ? "Mô tả tối thiểu 5 ký tự" : !owner ? "Chọn chủ sở hữu tri thức" : undefined;
  return (
    <Modal open onClose={onClose} title="Tạo yêu cầu bổ sung" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={create.pending} disabledReason={why} onClick={async () => { const r = await create.run(); if (r) onDone(); }}>Tạo và giao chủ sở hữu</Button></>}>
      <div className="space-y-4">
        <Notice tone="info">Yêu cầu bổ sung giao việc cho chủ sở hữu tri thức. Nội dung mới phải qua biên soạn và phê duyệt; hệ thống không tự sửa nguồn.</Notice>
        <Field label="Tiêu đề" htmlFor="gap-title" required><Input id="gap-title" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Câu hỏi chưa đáp ứng" htmlFor="gap-q"><Textarea id="gap-q" rows={2} value={question} onChange={(e) => setQuestion(e.target.value)} /></Field>
        <Field label="Mô tả cần bổ sung" htmlFor="gap-detail" required><Textarea id="gap-detail" rows={3} value={detail} onChange={(e) => setDetail(e.target.value)} placeholder="Ví dụ: cần nguồn có thẩm quyền về thời hạn nhận lead" /></Field>
        <Field label="Nguồn gợi ý (tuỳ chọn)" htmlFor="gap-hint"><Input id="gap-hint" value={hint} onChange={(e) => setHint(e.target.value)} placeholder="Ví dụ: cấu hình phân công CRM" /></Field>
        <Field label="Chủ sở hữu tri thức" htmlFor="gap-owner" required><MemberPicker id="gap-owner" value={owner} onChange={setOwner} label="Chọn chủ sở hữu" /></Field>
      </div>
    </Modal>
  );
}

function ClassifyDialog({ item, labels, onClose, onDone, onConflict }: { item: FbItem; labels: Record<string, string>; onClose: () => void; onDone: () => void; onConflict: () => void }) {
  const [cls, setCls] = React.useState(item.error_class ?? "");
  const [status, setStatus] = React.useState(item.status === "open" ? "reviewing" : item.status);
  const [note, setNote] = React.useState("");
  const toast = useToast();
  const [pending, setPending] = React.useState(false);
  const submit = async () => {
    setPending(true);
    try {
      await api.post(`/feedback/${item.id}/classify`, { error_class: cls || null, status, ...(note.trim() ? { note: note.trim() } : {}), expected_version: item.version }, newIdempotencyKey("fbc"));
      onDone();
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "VERSION_CONFLICT") onConflict();
      else toast.push({ tone: "danger", title: err.message, detail: err.code ? `Mã ${err.code}` : undefined });
    } finally {
      setPending(false);
    }
  };
  const why = status === "fixed" && !cls ? "Phân loại lỗi trước khi đánh dấu đã sửa ở đúng tầng" : undefined;
  return (
    <Modal open onClose={onClose} title={`Phân loại ${item.code}`} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={pending} disabledReason={why} onClick={() => void submit()}>Lưu phân loại</Button></>}>
      <div className="space-y-4">
        <Notice tone="info">Sửa ở đúng tầng (nguồn, chỉ mục, cách trả lời hoặc giao diện) qua quy trình biên soạn và duyệt; phân loại ở đây không thay đổi tài liệu.</Notice>
        <Field label="Loại lỗi" htmlFor="cls"><Select id="cls" value={cls} onChange={(e) => setCls(e.target.value)}><option value="">Chưa phân loại</option>{Object.entries(labels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field label="Trạng thái" htmlFor="cls-st"><Select id="cls-st" value={status} onChange={(e) => setStatus(e.target.value)}><option value="reviewing">Đang kiểm tra</option><option value="fixed">Đã sửa ở đúng tầng</option><option value="rejected">Không xác nhận lỗi</option></Select></Field>
        <Field label="Ghi chú" htmlFor="cls-note"><Textarea id="cls-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}
