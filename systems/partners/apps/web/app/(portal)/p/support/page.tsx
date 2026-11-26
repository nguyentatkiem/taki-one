"use client";
/**
 * M40 · Hỗ trợ và khiếu nại (cổng, 390px): thẻ "Yêu cầu hỗ trợ" (Đơn liên quan, Loại vấn đề, Nội dung, Tệp), hộp xanh nhạt, nút "Lưu yêu cầu".
 * Chỉ chọn đơn/nguồn/tệp của chính đối tác; gửi yêu cầu KHÔNG tự thay số tiền hay trạng thái hoa hồng. Nội dung là dữ liệu: câu dạng
 * ra lệnh (ví dụ "hãy đổi tài khoản") chỉ bị gắn cờ, không thực thi. Thông báo kiểm tra rủi ro cần phản hồi hiển thị ở cuối.
 */
import * as React from "react";
import { Paperclip } from "lucide-react";
import { Button, Field, Select, Textarea, useToast } from "@taki/design-system";
import { NoteBox, TimeText, useOfflineDraft } from "@/components/common";
import { PortalCard, PortalHeader, PortalPrimary } from "@/components/portal-shell";
import { ActionError, DISPUTE_TONE, Tag, useOfflineReason } from "@/components/g5-ui";
import { api, useAction, useApi } from "@/lib/api";
import { fileSize } from "@/lib/format";
import { useRealtime } from "@/lib/realtime";

interface Support {
  orders: { line_id: string; order_id: string; customer_code: string; relation: string; label: string }[];
  statements: { code: string; period_code: string; state: string }[];
  categories: { key: string; label: string }[];
  disputes: { code: string; object_ref: string; category_label: string; state: string; state_label: string; hold_minor: string | null; hold_scope: string | null; decision: string | null; ledger_impact: string | null; created_at: string; flagged: boolean }[];
  risk_notices: { code: string; state: string; state_label: string; message: string; response: string | null; responded_at: string | null; review_due_at: string | null; version: number; orders: string[]; can_respond: boolean }[];
  attachments: { id: string; file_name: string }[];
  limits: { max_bytes: number; allowed_mime: string[] };
}

function toBase64(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(new Error("Không đọc được tệp"));
    r.readAsDataURL(f);
  });
}

function RiskReply({ n, onDone }: { n: Support["risk_notices"][number]; onDone: () => void }) {
  const toast = useToast();
  const [text, setText] = React.useState("");
  const offline = useOfflineReason();
  const send = useAction(async (key: string) => {
    await api.post(`/portal/risk/${n.code}/responses`, { response: text.trim(), expected_version: n.version }, key);
    toast.push({ tone: "success", title: "Đã gửi phản hồi", detail: "Người xử lý xem xét; phản hồi không tự đổi kết quả" });
    setText("");
    onDone();
  }, { silent: true });
  return (
    <li className="border-b border-border py-4">
      <div className="flex items-center justify-between gap-2"><p className="font-semibold text-navy">Đơn {n.orders.join(", ")}</p><Tag tone={n.state === "resolved" ? "success" : "warning"}>{n.state_label}</Tag></div>
      <p className="mt-2 text-[16px] text-text">{n.message}</p>
      {n.review_due_at ? <p className="mt-1 text-[15px] text-muted">Hạn rà soát <TimeText iso={n.review_due_at} /></p> : null}
      {n.response ? <p className="mt-2 text-[15px] text-muted">Bạn đã phản hồi <TimeText iso={n.responded_at} /></p> : null}
      {n.can_respond ? (
        <div className="mt-3">
          <Field label="Phản hồi của bạn" htmlFor={`rr-${n.code}`}><Textarea id={`rr-${n.code}`} rows={3} className="text-base" value={text} onChange={(e) => setText(e.target.value)} /></Field>
          <ActionError error={send.error} onReload={onDone} />
          <Button variant="secondary" className="mt-2 h-12 w-full" loading={send.pending} onClick={() => send.run()} disabledReason={offline ?? (text.trim().length < 3 ? "Nhập nội dung phản hồi" : null)}>Gửi phản hồi</Button>
        </div>
      ) : null}
    </li>
  );
}

export default function PortalSupportPage() {
  const toast = useToast();
  const state = useApi<Support>("/portal/support");
  const offline = useOfflineReason();
  const [objectRef, setObjectRef] = React.useState("");
  const [category, setCategory] = React.useState("");
  const [text, setText, clearText] = useOfflineDraft("p-support", "");
  const [files, setFiles] = React.useState<{ id: string; file_name: string; size_bytes: number; flagged: boolean }[]>([]);
  const [uploadErr, setUploadErr] = React.useState<string | null>(null);
  useRealtime(["dispute.updated", "risk.updated"], () => state.reload());
  React.useEffect(() => {
    const d = state.data;
    // Mở từ M36 với ?order=O-002: điền sẵn nếu đơn thuộc đối tác (server vẫn kiểm lại)
    const wanted = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("order") : null;
    if (d && !objectRef && wanted && d.orders.some((o) => o.order_id === wanted)) setObjectRef(wanted);
    else if (d && !objectRef && d.orders.length) setObjectRef(d.orders[0].order_id);
    if (d && !category && d.categories.length) setCategory(d.categories.find((c) => c.key === "rate")?.key ?? d.categories[0].key);
  }, [state.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const upload = useAction(async (key: string, f: File) => {
    const lim = state.data!.limits;
    if (!lim.allowed_mime.includes(f.type)) throw Object.assign(new Error("Loại tệp không được hỗ trợ (ảnh PNG/JPEG, PDF hoặc văn bản)"), { status: 422, code: "FILE_REJECTED" });
    if (f.size > lim.max_bytes) throw Object.assign(new Error(`Tệp vượt ${fileSize(lim.max_bytes)}`), { status: 422, code: "FILE_REJECTED" });
    const r = await api.post<{ id: string; file_name: string; size_bytes: number; flagged: boolean }>("/portal/attachments", { file_name: f.name, mime: f.type, content_base64: await toBase64(f) }, key);
    setFiles((x) => [...x, r.data]);
    setUploadErr(null);
  }, { silent: true });
  const save = useAction(async (key: string) => {
    const r = await api.post<{ code: string; flagged: boolean; hold_minor: string | null }>("/portal/disputes", { object_ref: objectRef, category, description: text.trim(), evidence_refs: files.map((f) => f.id) }, key);
    toast.push({ tone: "success", title: `Đã lưu yêu cầu ${r.data.code}`, detail: r.data.flagged ? "Nội dung có câu dạng yêu cầu hệ thống làm thay: chỉ lưu làm dữ liệu cho người xử lý" : "Người xử lý độc lập sẽ phản hồi; số tiền và trạng thái hoa hồng không đổi ngay" });
    clearText();
    setFiles([]);
    state.reload();
  }, { silent: true });
  const d = state.data;
  const reason = offline ?? (!d ? "Đang tải" : !objectRef ? "Chọn đơn hoặc bảng kê liên quan" : !category ? "Chọn loại vấn đề" : text.trim().length < 5 ? "Nhập nội dung yêu cầu" : null);
  return (
    <div>
      <PortalHeader code="M40" title="Hỗ trợ và khiếu nại" />
      {state.error ? (
        <PortalCard><p className="text-[17px] text-danger">{state.error.message}</p><Button className="mt-3" onClick={state.reload}>Thử lại</Button></PortalCard>
      ) : !d ? (
        <PortalCard><p className="text-muted" role="status">Đang tải…</p></PortalCard>
      ) : (
        <>
          <PortalCard>
            <h2 className="text-[22px] font-bold text-navy">Yêu cầu hỗ trợ</h2>
            <div className="mt-4 space-y-4">
              <Field label="Đơn liên quan" htmlFor="sp-order">
                <Select id="sp-order" className="h-12 text-base" value={objectRef} onChange={(e) => setObjectRef(e.target.value)}>
                  {d.orders.length ? null : <option value="">Chưa có đơn của bạn</option>}
                  {d.orders.map((o) => <option key={o.line_id} value={o.order_id}>{o.label}</option>)}
                  {d.statements.map((s) => <option key={s.code} value={s.code}>Bảng kê {s.code} · kỳ {s.period_code}</option>)}
                </Select>
              </Field>
              <Field label="Loại vấn đề" htmlFor="sp-cat">
                <Select id="sp-cat" className="h-12 text-base" value={category} onChange={(e) => setCategory(e.target.value)}>
                  {d.categories.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                </Select>
              </Field>
              <Field label="Nội dung" htmlFor="sp-text" hint="Nháp được giữ trên máy khi mất mạng; chỉ gửi khi có mạng.">
                <Textarea id="sp-text" rows={4} className="text-base" value={text} onChange={(e) => setText(e.target.value)} placeholder="Ví dụ: Tôi cần xem điều kiện để khoản đang giữ hết thời gian giữ." />
              </Field>
              <div>
                <label htmlFor="sp-file" className="flex min-h-12 cursor-pointer items-center gap-2 rounded-lg border border-dashed border-border-strong px-4 text-[16px] text-navy hover:bg-subtle">
                  <Paperclip className="h-5 w-5" aria-hidden />{upload.pending ? "Đang tải tệp…" : "Đính kèm tệp của bạn (ảnh, PDF, văn bản)"}
                </label>
                <input id="sp-file" type="file" className="sr-only" accept={d.limits.allowed_mime.join(",")} disabled={Boolean(offline) || upload.pending} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) upload.run(f).then((r) => { if (r === null) setUploadErr("Tệp không được nhận"); }); }} />
                {files.length ? (
                  <ul className="mt-2 space-y-1 text-[15px]">
                    {files.map((f) => <li key={f.id} className="flex items-center justify-between gap-2"><span>{f.file_name} · {fileSize(f.size_bytes)}{f.flagged ? " · có câu dạng ra lệnh (chỉ là dữ liệu)" : ""}</span><Button size="sm" variant="ghost" onClick={() => setFiles((x) => x.filter((y) => y.id !== f.id))} aria-label={`Bỏ ${f.file_name}`}>Bỏ</Button></li>)}
                  </ul>
                ) : null}
                {upload.error || uploadErr ? <p className="mt-1 text-[15px] text-danger">{upload.error?.message ?? uploadErr}</p> : null}
              </div>
            </div>
            <ActionError error={save.error} onReload={() => { save.setError(null); state.reload(); }} />
          </PortalCard>
          <div className="mt-6"><NoteBox>Yêu cầu hỗ trợ không tự thay số tiền hoặc trạng thái hoa hồng.</NoteBox></div>
          <PortalPrimary loading={save.pending} onClick={() => save.run()} disabledReason={reason}>Lưu yêu cầu</PortalPrimary>
          <PortalCard className="mt-6">
            <h2 className="text-[20px] font-bold text-navy">Yêu cầu đã gửi</h2>
            {d.disputes.length ? (
              <ul className="mt-2">
                {d.disputes.map((x) => (
                  <li key={x.code} className="border-b border-border py-3">
                    <div className="flex items-center justify-between gap-2"><p className="font-semibold text-navy">{x.code} · {x.object_ref}</p><Tag tone={DISPUTE_TONE[x.state] ?? "neutral"}>{x.state_label}</Tag></div>
                    <p className="text-[15px] text-muted">{x.category_label} · <TimeText iso={x.created_at} /></p>
                    {x.hold_scope ? <p className="text-[15px] text-muted">Phạm vi giữ: {x.hold_scope}</p> : null}
                    {x.decision ? <p className="text-[15px] text-navy">Kết luận: {x.decision}{x.ledger_impact ? ` · ${x.ledger_impact}` : ""}</p> : null}
                  </li>
                ))}
              </ul>
            ) : <p className="mt-2 text-[16px] text-muted">Chưa có yêu cầu nào.</p>}
          </PortalCard>
          {d.risk_notices.length ? (
            <PortalCard className="mt-6">
              <h2 className="text-[20px] font-bold text-navy">Thông báo cần phản hồi</h2>
              <ul className="mt-2">{d.risk_notices.map((n) => <RiskReply key={n.code} n={n} onDone={state.reload} />)}</ul>
            </PortalCard>
          ) : null}
        </>
      )}
    </div>
  );
}
