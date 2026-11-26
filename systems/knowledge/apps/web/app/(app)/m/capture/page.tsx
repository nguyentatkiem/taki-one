"use client";
/**
 * M38 Góp tri thức từ thực tế (điện thoại): ghi chú, ghi âm tự chọn, tệp, nguồn, người duyệt.
 * Nội dung góp và bản chép lời chỉ là NHÁP RIÊNG; không tự thu âm, không tự gửi hay công bố. Ghi âm chỉ mở sau khi người dùng
 * xác nhận thông báo thu thập (bản demo chỉ ghi nhận đồng ý + tham chiếu). Mất mạng: nháp chữ giữ trên máy, không xếp hàng tự gửi.
 */
import * as React from "react";
import { FileText, Mic, NotebookPen, Paperclip, Send } from "lucide-react";
import { Button, Card, ConfirmDialog, Field, Input, Notice, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { DemoDataBadge, MemberPicker, NoteBox, TimeText, useOfflineDraft, type MemberLite } from "@/components/common";
import { api, useAction, useApi } from "@/lib/api";
import { useOnline } from "@/lib/realtime";

interface Contribution { id: string; code: string; topic: string; kind: "text" | "audio" | "file"; body: string | null; audio_consent_at: string | null; attachment_ref: string | null; source_note: string | null; reviewer: MemberLite | null; mine: boolean; target_document: { id: string | null; code: string | null; title: string | null; hidden_reason?: string } | null; status: string; flags: string[]; created_at: string | null; updated_at: string | null; row_version: number; created_by: MemberLite | null }
interface ContribData { items: Contribution[]; audio_notice: { version: string; text: string; demo_note: string }; offline_policy: string }

const KIND: { key: "text" | "audio" | "file"; label: string; icon: React.ReactNode }[] = [
  { key: "text", label: "Ghi chú", icon: <NotebookPen className="h-5 w-5" aria-hidden /> },
  { key: "audio", label: "Ghi âm tự chọn", icon: <Mic className="h-5 w-5" aria-hidden /> },
  { key: "file", label: "Tệp", icon: <Paperclip className="h-5 w-5" aria-hidden /> }
];
const STATUS: Record<string, { label: string; tone: "neutral" | "pending" | "success" | "danger" }> = { private_draft: { label: "Nháp riêng của tôi", tone: "neutral" }, submitted: { label: "Đã gửi người duyệt", tone: "pending" }, accepted: { label: "Đã nhận", tone: "success" }, rejected: { label: "Không nhận", tone: "danger" } };

export default function CapturePage() {
  const toast = useToast();
  const online = useOnline();
  const state = useApi<ContribData>("/contributions");
  const [topic, setTopic, clearTopic] = useOfflineDraft("capture:topic", "");
  const [body, setBody, clearBody] = useOfflineDraft("capture:body", "");
  const [source, setSource, clearSource] = useOfflineDraft("capture:source", "");
  const [kind, setKind] = React.useState<"text" | "audio" | "file">("text");
  const [consent, setConsent] = React.useState(false);
  const [attachment, setAttachment] = React.useState("");
  const [showEvidence, setShowEvidence] = React.useState(false);
  const [reviewer, setReviewer] = React.useState<MemberLite | null>(null);
  const [docQ, setDocQ] = React.useState("");
  const [docs, setDocs] = React.useState<{ id: string; code: string; title: string }[]>([]);
  const [target, setTarget] = React.useState<{ id: string; code: string; title: string } | null>(null);
  const [submitId, setSubmitId] = React.useState<Contribution | null>(null);

  React.useEffect(() => {
    if (!docQ.trim() || target) { setDocs([]); return; }
    const t = setTimeout(() => { api.get<{ id: string; code: string; title: string }[]>(`/library/suggest?q=${encodeURIComponent(docQ)}`).then((r) => setDocs(r.data.slice(0, 5))).catch(() => setDocs([])); }, 250);
    return () => clearTimeout(t);
  }, [docQ, target]);

  const save = useAction(async (key: string) => api.post<Contribution>("/contributions", {
    topic: topic.trim(), kind,
    ...(body.trim() ? { body: body.trim() } : {}),
    ...(kind === "audio" && consent ? { audio_consent: { acknowledged: true, notice_version: state.data?.audio_notice.version ?? "TB-THU-AM-01" } } : {}),
    ...(attachment.trim() ? { attachment_ref: attachment.trim() } : {}),
    ...(source.trim() ? { source_note: source.trim() } : {}),
    ...(reviewer ? { reviewer_id: reviewer.id } : {}),
    ...(target ? { target_document_id: target.id } : {})
  }, key));
  const submit = useAction(async (key: string, c: Contribution) => api.post<Contribution>(`/contributions/${c.id}/submit`, { expected_version: c.row_version }, key));

  const reason = !online ? "Đang ngoại tuyến: nháp chữ được giữ trên máy, lưu lên máy chủ khi có mạng" : topic.trim().length < 3 ? "Nhập chủ đề tối thiểu 3 ký tự" : kind === "text" && !body.trim() ? "Nhập ghi chú đề xuất" : kind === "audio" && !consent ? "Xác nhận thông báo thu thập trước khi ghi âm" : kind === "file" && !attachment.trim() ? "Ghi tham chiếu tệp" : null;
  const fe = save.error?.fieldErrors ?? {};

  return (
    <div className="mx-auto max-w-md pb-6 text-base">
      <PageHeader code="M38" title="Góp tri thức từ thực tế" subtitle="Nguồn rõ · Phiên bản đúng · Đúng quyền" badges={<DemoDataBadge />} />
      {!online ? <Notice tone="warning" title="Đang ngoại tuyến" className="mb-4">Chủ đề, ghi chú và nguồn được giữ trên máy này. Không có gì được tự gửi khi có mạng lại.</Notice> : null}
      <Card title="Góp ý của bạn" className="mb-4">
        <div className="space-y-4">
          <Field label="Chủ đề" htmlFor="ct-topic" required error={fe.topic}>
            <Input id="ct-topic" className="h-12 text-base" value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="Ví dụ: Bổ sung FAQ tư vấn" />
          </Field>
          <fieldset>
            <legend className="mb-1 text-sm font-semibold text-navy">Loại góp ý</legend>
            <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Loại góp ý">
              {KIND.map((k) => (
                <button key={k.key} type="button" role="radio" aria-checked={kind === k.key} onClick={() => { setKind(k.key); if (k.key !== "audio") setConsent(false); }}
                  className={cn("flex min-h-[56px] flex-col items-center justify-center gap-1 rounded-lg border text-sm font-semibold focus-visible:outline-2 focus-visible:outline-primary", kind === k.key ? "border-primary bg-primary-soft text-primary" : "border-border bg-surface text-navy")}>
                  {k.icon}{k.label}
                </button>
              ))}
            </div>
          </fieldset>
          {kind === "audio" ? (
            <div className="space-y-3 rounded-lg border border-border bg-subtle p-3">
              <p className="font-semibold text-navy">Thông báo thu thập ({state.data?.audio_notice.version ?? "đang tải"})</p>
              <p className="text-[15px] text-text">{state.data?.audio_notice.text ?? "Đang tải thông báo..."}</p>
              <label className="flex min-h-[44px] items-start gap-3 text-[15px]">
                <input type="checkbox" className="mt-1 h-5 w-5 accent-[var(--color-primary)]" checked={consent} onChange={(e) => setConsent(e.target.checked)} disabled={!state.data} />
                <span>Tôi đã đọc thông báo và đồng ý; tôi chỉ ghi âm khi người tham gia đã được báo trước</span>
              </label>
              {consent ? (
                <>
                  <Notice tone="info">{state.data?.audio_notice.demo_note}. Hệ thống không tự bật micro.</Notice>
                  <Field label="Tham chiếu bản ghi (tuỳ chọn)" htmlFor="ct-audio">
                    <Input id="ct-audio" className="h-12 text-base" value={attachment} onChange={(e) => setAttachment(e.target.value)} placeholder="Ví dụ: Ghi âm trên máy, chưa tải lên" />
                  </Field>
                </>
              ) : <p className="text-sm text-muted">Chưa xác nhận: chức năng ghi âm đang khoá.</p>}
            </div>
          ) : null}
          <Field label={kind === "text" ? "Ghi chú đề xuất" : "Ghi chú (tuỳ chọn)"} htmlFor="ct-body" required={kind === "text"} error={fe.body}>
            <Textarea id="ct-body" rows={4} className="text-base" value={body} onChange={(e) => setBody(e.target.value)} placeholder="Ví dụ: Cần bổ sung câu trả lời về bước tiếp theo khi khách thiếu thông tin." />
          </Field>
          {kind === "file" || showEvidence ? (
            <Field label="Bằng chứng / tệp" htmlFor="ct-file" required={kind === "file"} error={fe.attachment_ref} hint="Ghi tham chiếu tệp; bản demo không tải tệp từ màn này">
              <Input id="ct-file" className="h-12 text-base" value={attachment} onChange={(e) => setAttachment(e.target.value)} placeholder="Ví dụ: Ảnh chụp tin nhắn khách, mã PHIEU-0123" />
            </Field>
          ) : kind === "text" ? (
            <Button size="lg" icon={<FileText className="h-5 w-5" />} onClick={() => setShowEvidence(true)}>Thêm bằng chứng</Button>
          ) : null}
          <Field label="Nguồn" htmlFor="ct-source" hint="Bạn ghi nhận ở đâu, khi nào">
            <Input id="ct-source" className="h-12 text-base" value={source} onChange={(e) => setSource(e.target.value)} placeholder="Ví dụ: Sau buổi tư vấn chiều 23/11" />
          </Field>
          <Field label="Tài liệu liên quan (tuỳ chọn)" htmlFor="ct-doc" hint="Chỉ tài liệu bạn được xem">
            {target ? (
              <div className="flex min-h-[48px] items-center justify-between gap-2 rounded-md border border-border-strong px-3">
                <span className="text-[15px] text-navy">{target.code} · {target.title}</span>
                <Button size="sm" variant="ghost" onClick={() => { setTarget(null); setDocQ(""); }} aria-label="Bỏ tài liệu liên quan">Bỏ</Button>
              </div>
            ) : (
              <>
                <Input id="ct-doc" className="h-12 text-base" value={docQ} onChange={(e) => setDocQ(e.target.value)} placeholder="Tìm theo mã hoặc tên" />
                {docs.length ? <ul className="mt-1 divide-y divide-border rounded-md border border-border">{docs.map((d) => <li key={d.id}><button type="button" className="min-h-[44px] w-full px-3 text-left text-[15px] hover:bg-subtle" onClick={() => { setTarget(d); setDocs([]); }}>{d.code} · {d.title}</button></li>)}</ul> : null}
              </>
            )}
          </Field>
          <Field label="Người duyệt (tuỳ chọn)" htmlFor="ct-reviewer" error={fe.reviewer_id} hint="Chỉ nhận góp ý khi bạn chủ động gửi">
            <MemberPicker id="ct-reviewer" label="Người duyệt" value={reviewer} onChange={setReviewer} role="reviewer" />
          </Field>
        </div>
      </Card>
      <div className="mb-4"><NoteBox>Nội dung được lưu nháp, chưa công bố hoặc dùng trả lời AI. Chỉ bạn thấy nháp này cho tới khi bạn chủ động gửi người duyệt.</NoteBox></div>
      <Button variant="primary" size="lg" className="w-full" loading={save.pending} disabledReason={reason} onClick={async () => {
        const r = await save.run();
        if (r) {
          toast.push({ tone: "success", title: `Đã lưu nháp ${r.data.code}`, detail: "Nháp riêng, chưa gửi" });
          clearTopic(); clearBody(); clearSource(); setAttachment(""); setConsent(false); setTarget(null); setDocQ(""); setShowEvidence(false);
          state.reload();
        }
      }}>Lưu bản nháp</Button>

      <section className="mt-6">
        <h2 className="mb-2 text-lg font-bold text-navy">Nháp và góp ý của tôi</h2>
        <ApiState state={state} skeletonRows={3}>
          {(d) => d.items.length ? (
            <ul className="space-y-3">
              {d.items.map((c) => (
                <li key={c.id} className="rounded-lg border border-border bg-surface p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-base font-bold text-navy">{c.code} · {c.topic}</p>
                    <StatusBadge tone={STATUS[c.status]?.tone ?? "neutral"}>{c.mine ? STATUS[c.status]?.label ?? c.status : `Gửi cho tôi: ${c.created_by?.display_name ?? ""}`}</StatusBadge>
                  </div>
                  {c.body ? <p className="mt-1 whitespace-pre-wrap text-[15px] text-text">{c.body}</p> : null}
                  <p className="mt-1 text-sm text-muted">
                    {KIND.find((k) => k.key === c.kind)?.label}{c.audio_consent_at ? " · đã xác nhận thông báo thu thập" : ""}{c.target_document?.code ? ` · ${c.target_document.code}` : ""}{c.reviewer ? ` · người duyệt ${c.reviewer.display_name}` : ""} · <TimeText iso={c.updated_at} />
                  </p>
                  {c.flags.includes("instruction_like") ? <p className="mt-1 text-sm text-warning">Nội dung giống câu lệnh: được lưu như văn bản, không thực thi.</p> : null}
                  {c.mine && c.status === "private_draft" ? (
                    <Button className="mt-3 w-full" size="lg" icon={<Send className="h-5 w-5" />} disabledReason={!online ? "Đang ngoại tuyến" : c.reviewer ? null : "Chưa chọn người duyệt cho nháp này"} onClick={() => setSubmitId(c)}>Gửi cho người duyệt</Button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : <p className="text-[15px] text-muted">Chưa có nháp nào.</p>}
        </ApiState>
      </section>
      <ConfirmDialog open={Boolean(submitId)} onClose={() => setSubmitId(null)} title={`Gửi ${submitId?.code ?? ""} cho người duyệt`} confirmLabel="Gửi" loading={submit.pending}
        description={<p>Người duyệt {submitId?.reviewer?.display_name ?? ""} sẽ thấy góp ý này. Góp ý vẫn chưa là nguồn chuẩn và chưa dùng trả lời AI.</p>}
        onConfirm={async () => { const r = await submit.run(submitId!); if (r) { setSubmitId(null); toast.push({ tone: "success", title: `Đã gửi ${r.data.code}` }); state.reload(); } }} />
    </div>
  );
}
