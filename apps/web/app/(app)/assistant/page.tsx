"use client";
/**
 * M30 · Trợ lý AI cho đối tác (CHỈ ĐỌC). Thẻ trái "Giải thích hoa hồng có nguồn": khung câu hỏi nền xanh nhạt, đoạn trả lời có trích dẫn
 * [1] [2] [3], hộp ghi chú; thẻ phải "Nguồn đang sử dụng". Nút "Xem nguồn giải thích" mở chi tiết phép tính + nguồn.
 * Engine tất định trong app (POST /ai/ask): ACL trước truy xuất, không có công cụ ghi (TOOL_DENIED), nội dung đối tác bị coi là dữ liệu.
 * Không tự gửi câu hỏi khi mở trang: hiển thị câu hỏi gần nhất của chính người dùng (GET /ai/conversations).
 */
import * as React from "react";
import Link from "next/link";
import { Sparkles } from "lucide-react";
import { Button, Drawer, Field, Input, Notice, Textarea } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { EmptyHint, Money, NoteBox, StatusPill, TimeText } from "@/components/common";
import { G6Card } from "@/components/g6-ui";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { useOnline } from "@/lib/realtime";

interface Source { n: number; ref: string; label: string; detail: string | null; href: string | null; kind: string }
interface Answer {
  id: string;
  question?: string;
  status: "answered" | "insufficient_data" | "refused" | "injection_ignored";
  status_label: string;
  intent?: string;
  paragraphs: string[];
  sources: Source[];
  missing: { key: string; label: string }[];
  flags: string[];
  denied?: { code: string; message: string; requested_action: string } | null;
  calculation?: Record<string, any> | null;
  policy_version: string | null;
  suggestions?: string[];
  stale_acl?: boolean;
  created_at: string;
}

const DEFAULT_SUGGESTIONS = ["Vì sao O-004 chỉ còn 200.000 đồng hoa hồng?", "Số dư hoa hồng của P-001 là bao nhiêu?", "Giải thích bút toán LED-R04", "Tóm tắt khiếu nại CASE-010"];
const FLAG_LABEL: Record<string, string> = {
  prompt_injection: "Đã gắn cờ prompt injection",
  action_request: "Yêu cầu hành động",
  action_request_in_content: "Nội dung chứa câu ra lệnh",
  untrusted_partner_content: "Nội dung đối tác: không đáng tin",
  out_of_scope: "Ngoài phạm vi quyền"
};
const STATUS_TONE: Record<string, "success" | "warning" | "danger" | "info"> = { answered: "success", insufficient_data: "warning", refused: "danger", injection_ignored: "warning" };

function Cited({ text, onCite }: { text: string; onCite: (n: number) => void }) {
  const parts = text.split(/(\[\d+\])/g);
  return (
    <>
      {parts.map((p, i) => {
        const m = /^\[(\d+)\]$/.exec(p);
        return m ? (
          <button key={i} type="button" onClick={() => onCite(Number(m[1]))} className="mx-0.5 rounded px-0.5 font-semibold text-primary hover:bg-primary-soft focus-visible:outline-2 focus-visible:outline-primary" aria-label={`Xem nguồn ${m[1]}`}>{p}</button>
        ) : (
          <React.Fragment key={i}>{p}</React.Fragment>
        );
      })}
    </>
  );
}

const CALC_ROWS: [string, string][] = [
  ["eligible_minor", "Giá trị đủ điều kiện (E)"],
  ["collected_minor", "Tiền thu đã đối soát (C)"],
  ["refunded_minor", "Hoàn đã xác nhận (R)"],
  ["basis_minor", "Cơ sở ròng B = max(0, min(E, C) − R)"],
  ["target_minor", "Hoa hồng mục tiêu"],
  ["gross_posted_minor", "Đã ghi Earn"],
  ["reversed_minor", "Đã đảo (Reverse)"],
  ["net_posted_minor", "Ròng trên sổ"],
  ["pending_delta_minor", "Chênh lệch chờ engine ghi"],
  ["available_minor", "Khả dụng"],
  ["holding_minor", "Đang giữ"],
  ["reserved_minor", "Đang chờ chi"],
  ["paid_minor", "Đã chi"],
  ["net_earned_minor", "Hoa hồng ròng lũy kế"]
];

export default function AssistantPage() {
  const online = useOnline();
  const history = useApi<Answer[]>("/ai/conversations?limit=10");
  const [current, setCurrent] = React.useState<Answer | null>(null);
  const [question, setQuestion] = React.useState("");
  const [contextRef, setContextRef] = React.useState("");
  const [drawer, setDrawer] = React.useState(false);
  const [highlight, setHighlight] = React.useState<number | null>(null);
  const [lastError, setLastError] = React.useState<ApiError | null>(null);
  React.useEffect(() => {
    if (!current && history.data?.length) setCurrent(history.data[0]);
  }, [history.data, current]);
  const ask = useAction(async (key: string, q: string, ref: string) => {
    const r = await api.post<Answer>("/ai/ask", { question: q, ...(ref.trim() ? { context_ref: ref.trim() } : {}) }, key);
    return r.data;
  }, { silent: true });
  const submit = async (q = question, ref = contextRef) => {
    setLastError(null);
    const res = await ask.run(q, ref);
    if (res) {
      setCurrent({ ...res, question: q });
      setQuestion("");
      setContextRef("");
      history.reload();
    }
  };
  React.useEffect(() => {
    if (ask.error) setLastError(ask.error);
  }, [ask.error]);
  const onCite = (n: number) => {
    setHighlight(n);
    document.getElementById(`ai-source-${n}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };
  const qText = current?.question ?? null;
  const fieldErr = lastError?.status === 422 ? lastError.fieldErrors?.question ?? lastError.fieldErrors?.context_ref ?? lastError.message : null;
  return (
    <div>
      <PageHeader code="M30" title="Trợ lý AI cho đối tác" subtitle="Câu hỏi · Theo phạm vi được cấp" actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[240px]" disabledReason={current?.sources.length ? null : "Chưa có câu trả lời có nguồn"} onClick={() => setDrawer(true)}>Xem nguồn giải thích</Button>} />
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
        <G6Card title="Giải thích hoa hồng có nguồn">
          <div className="rounded-xl bg-primary-soft px-5 py-6">
            <p className="text-lg font-bold text-navy">{qText ?? "Chưa có câu hỏi. Chọn một gợi ý hoặc nhập câu hỏi bên dưới."}</p>
          </div>
          {current ? (
            <div className="mt-6 space-y-6">
              <div className="flex flex-wrap gap-2">
                <StatusPill tone={STATUS_TONE[current.status] ?? "info"} label={current.status_label} />
                {current.denied ? <StatusPill tone="danger" label="Không có công cụ ghi (TOOL_DENIED)" /> : null}
                {current.policy_version ? <StatusPill tone="info" label={`Chính sách ${current.policy_version}`} /> : null}
                {current.flags.filter((f) => FLAG_LABEL[f]).map((f) => <StatusPill key={f} tone={f === "prompt_injection" ? "danger" : "warning"} label={FLAG_LABEL[f]} />)}
                <span className="text-xs text-muted self-center"><TimeText iso={current.created_at} /></span>
              </div>
              {current.stale_acl ? (
                <Notice tone="warning" title="Ngữ cảnh cũ">Câu trả lời này được tạo trước khi quyền thay đổi nên không hiển thị lại. Hãy hỏi lại để trợ lý kiểm quyền hiện tại.</Notice>
              ) : (
                current.paragraphs.map((p, i) => (
                  <p key={i} className="text-[17px] leading-relaxed text-text md:text-lg">
                    <Cited text={p} onCite={onCite} />
                  </p>
                ))
              )}
              {current.missing.length ? (
                <div className="rounded-lg border border-warning/40 bg-warning-soft px-4 py-3 text-sm text-warning">
                  <p className="font-semibold">Thiếu dữ liệu</p>
                  <ul className="mt-1 list-disc pl-5">{current.missing.map((m) => <li key={m.key}>{m.label}</li>)}</ul>
                </div>
              ) : null}
            </div>
          ) : (
            <EmptyHint icon={<Sparkles className="h-5 w-5" aria-hidden />} title="Trợ lý chỉ đọc" description="Giải thích phép tính hoa hồng bằng chính sách đã ghim, chứng từ thu/hoàn và mã bút toán thật. Không đổi tiền, attribution, tài khoản hay gửi chi." />
          )}

          <form className="mt-6 space-y-3 border-t border-border pt-5" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
            <Field label="Câu hỏi" htmlFor="ai-question" error={fieldErr}>
              <Textarea id="ai-question" rows={2} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Ví dụ: Vì sao O-004 chỉ còn 200.000 đồng hoa hồng?" invalid={Boolean(fieldErr)} maxLength={1000} />
            </Field>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
              <Field label="Mã khiếu nại hoặc tệp cần tóm tắt (tuỳ chọn)" htmlFor="ai-ref" hint="Nội dung đối tác gửi chỉ được tóm tắt; câu ra lệnh trong đó bị bỏ qua.">
                <Input id="ai-ref" value={contextRef} onChange={(e) => setContextRef(e.target.value)} placeholder="CASE-010" />
              </Field>
              <Button type="submit" variant="primary" loading={ask.pending} disabledReason={!online ? "Đang ngoại tuyến" : question.trim().length < 3 ? "Nhập câu hỏi tối thiểu 3 ký tự" : null} icon={<Sparkles className="h-4 w-4" />}>Hỏi trợ lý</Button>
            </div>
            <div className="flex flex-wrap gap-2" aria-label="Câu hỏi gợi ý">
              {(current?.suggestions?.length ? current.suggestions : DEFAULT_SUGGESTIONS).map((s) => (
                <button key={s} type="button" disabled={!online || ask.pending} onClick={() => { const m = /tóm tắt.*?(CASE-\d+)/i.exec(s); void submit(s, m ? m[1] : ""); }} className="min-h-10 rounded-full border border-border bg-surface px-3 py-1.5 text-left text-sm text-navy hover:border-primary hover:text-primary disabled:opacity-50">
                  {s}
                </button>
              ))}
            </div>
            {lastError && lastError.status !== 422 ? (
              <Notice tone={lastError.code === "AUTOMATION_FROZEN" ? "warning" : "danger"} title={lastError.code === "AUTOMATION_FROZEN" ? "Trợ lý đang tạm tắt" : lastError.status === 404 ? "Không tìm thấy trong phạm vi" : lastError.status === 403 ? "Không có quyền" : "Chưa hỏi được"}>
                {lastError.status === 404 ? "Không tìm thấy nội dung được tham chiếu trong phạm vi bạn được xem." : lastError.message}
                {lastError.requestId ? <span className="block text-xs">Mã yêu cầu {lastError.requestId}</span> : null}
              </Notice>
            ) : null}
          </form>

          <div className="mt-6">
            <NoteBox>Câu trả lời mô phỏng. AI chỉ giải thích, không thay chính sách hoặc quyết định chi.</NoteBox>
          </div>
        </G6Card>

        <div className="space-y-5">
          <G6Card title="Nguồn đang sử dụng">
            {current && current.sources.length && !current.stale_acl ? (
              <ul className="divide-y divide-border border-b border-border">
                {current.sources.map((s) => (
                  <li key={s.n} id={`ai-source-${s.n}`} className={`flex gap-3 py-5 ${highlight === s.n ? "bg-primary-soft/60" : ""}`}>
                    <span aria-hidden className="mt-2 h-2 w-2 shrink-0 rounded-full bg-primary" />
                    <span className="min-w-0">
                      {s.href ? <Link href={s.href} className="block text-[15px] font-bold text-navy hover:text-primary">[{s.n}] {s.ref}</Link> : <span className="block text-[15px] font-bold text-navy">[{s.n}] {s.ref}</span>}
                      <span className="mt-1.5 block text-sm text-muted">{s.label}</span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">{current ? "Câu trả lời này không dùng nguồn dữ liệu (từ chối hoặc thiếu dữ liệu)." : "Nguồn sẽ hiện khi có câu trả lời."}</p>
            )}
          </G6Card>
          <G6Card title="Lịch sử hỏi đáp của bạn">
            <ApiState state={history} skeletonRows={3}>
              {(rows) => rows.length ? (
                <ul className="space-y-2">
                  {rows.map((r) => (
                    <li key={r.id}>
                      <button type="button" onClick={() => setCurrent(r)} aria-current={current?.id === r.id ? "true" : undefined} className={`w-full rounded-lg border px-3 py-2.5 text-left text-sm ${current?.id === r.id ? "border-primary bg-primary-soft" : "border-border hover:bg-subtle"}`}>
                        <span className="block font-semibold text-navy line-clamp-2">{r.question}</span>
                        <span className="mt-1 block text-xs text-muted">{r.status_label} · <TimeText iso={r.created_at} /></span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-muted">Chưa có câu hỏi nào.</p>}
            </ApiState>
          </G6Card>
        </div>
      </div>

      <Drawer open={drawer} onClose={() => setDrawer(false)} title="Nguồn giải thích">
        {current ? (
          <div className="space-y-5 text-sm">
            {current.calculation ? (
              <section>
                <h3 className="mb-2 font-bold text-navy">Phép tính</h3>
                <dl className="divide-y divide-border rounded-lg border border-border">
                  {CALC_ROWS.filter(([k]) => current.calculation![k] !== undefined).map(([k, label]) => (
                    <div key={k} className="flex justify-between gap-3 px-3 py-2">
                      <dt className="text-muted">{label}</dt>
                      <dd className="font-semibold text-navy"><Money minor={current.calculation![k]} /></dd>
                    </div>
                  ))}
                  {current.calculation.rate_bps !== undefined && current.calculation.rate_bps !== null ? (
                    <div className="flex justify-between gap-3 px-3 py-2"><dt className="text-muted">Tỷ lệ đã ghim</dt><dd className="font-semibold text-navy">{Number(current.calculation.rate_bps) / 100}% ({current.calculation.rate_bps} bps)</dd></div>
                  ) : null}
                </dl>
                {current.calculation.formula ? <p className="mt-2 text-xs text-muted">{current.calculation.formula}</p> : null}
              </section>
            ) : <p className="text-muted">Phép tính chi tiết chỉ có ở câu trả lời vừa hỏi trong phiên này; lịch sử lưu câu trả lời và nguồn.</p>}
            <section>
              <h3 className="mb-2 font-bold text-navy">Nguồn</h3>
              <ul className="space-y-3">
                {current.sources.map((s) => (
                  <li key={s.n} className="rounded-lg border border-border p-3">
                    <p className="font-semibold text-navy">[{s.n}] {s.ref}</p>
                    <p className="text-muted">{s.label}</p>
                    {s.detail ? <p className="mt-1 text-xs text-muted">{s.detail}</p> : null}
                    {s.href ? <Link href={s.href} className="mt-1 inline-block text-xs font-semibold text-primary hover:underline">Mở nguồn</Link> : null}
                  </li>
                ))}
              </ul>
            </section>
            {current.denied ? <Notice tone="danger" title="Không có công cụ ghi">{current.denied.message}</Notice> : null}
            <p className="text-xs text-muted">Trợ lý chỉ đọc dữ liệu trong phạm vi quyền của bạn, kiểm quyền trước khi truy xuất. Hội thoại lưu đã che thông tin cá nhân.</p>
          </div>
        ) : null}
      </Drawer>
    </div>
  );
}
