"use client";
/**
 * Hiển thị đầu ra AI "crm-1.0" (M29/M40/M30): mỗi ý kèm nguồn (mã bản ghi + thời điểm dữ liệu), phần còn thiếu, giới hạn, cờ
 * chỉ dẫn độc/công cụ bị chặn; danh sách bản nháp chờ xác nhận (xác nhận mới thực thi thao tác nội bộ, không gửi khách).
 * Nội dung AI/khách hiển thị dạng văn bản thuần (không HTML).
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, ClipboardList, FileText, Mail, Pencil, ShieldAlert, Sparkles, StickyNote, XCircle } from "lucide-react";
import { Button, Field, Input, Modal, Notice, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import type { AiOutput } from "@taki/contracts";
import { SourceRef, StatusPill } from "@/components/common";
import { api, useAction } from "@/lib/api";
import { dmy, timeOf } from "@/lib/format";

export interface DraftView {
  id: string;
  run_id: string | null;
  kind: string;
  kind_label: string;
  title: string;
  body: string | null;
  channel: string | null;
  due_at: string | null;
  reason: string | null;
  needs_confirmation: string[];
  target_type: string | null;
  target_id: string | null;
  tool: string;
  source_ids: string[];
  status: string;
  blocked_reason: string | null;
  created_at: string | null;
  executed_ref: string | null;
  version: number;
}

const STATUS_TEXT: Record<AiOutput["status"], { label: string; tone: "success" | "warning" | "danger" }> = {
  complete: { label: "Có nguồn", tone: "success" },
  insufficient_data: { label: "Chưa đủ dữ liệu", tone: "warning" },
  blocked: { label: "Bị chặn", tone: "danger" }
};

const DRAFT_STATUS: Record<string, string> = { draft: "Nháp", executed: "Đã tạo", discarded: "Đã bỏ", blocked: "Bị chặn", confirmed: "Đã xác nhận" };
const CHANNEL: Record<string, string> = { email: "Email", zalo: "Zalo", phone: "Điện thoại", sms: "SMS" };

export function targetHref(type: string | null, id: string | null): string | null {
  if (!type || !id) return null;
  return type === "opportunity" ? `/opportunities/${id}` : type === "customer" ? `/customers/${id}` : type === "lead" ? `/leads/${id}` : null;
}

function splitLabel(label: string): { code: string; rest: string } {
  const i = label.indexOf(" · ");
  return i > 0 ? { code: label.slice(0, i), rest: label.slice(i + 3) } : { code: label, rest: "" };
}

export function SourceChips({ ids, output, compact }: { ids: string[]; output: AiOutput; compact?: boolean }) {
  const map = new Map(output.sources.map((s) => [s.record_id, s]));
  const list = ids.map((id) => map.get(id)).filter(Boolean) as AiOutput["sources"];
  if (!list.length) return null;
  return (
    <span className="mt-1.5 flex flex-wrap gap-1.5">
      {list.map((s) => {
        const l = splitLabel(s.label);
        return <SourceRef key={s.record_id} href={s.link} code={`Nguồn: ${l.code}`} label={compact ? undefined : l.rest || undefined} asOf={compact ? undefined : s.as_of} />;
      })}
    </span>
  );
}

/** Câu trả lời AI có nguồn. Thiếu nguồn → trạng thái "Chưa đủ dữ liệu" kèm phần còn thiếu, không có nội dung suy đoán. */
export function AiAnswer({ output, asOf, scopeText, mobile }: { output: AiOutput; asOf?: string | null; scopeText?: string | null; mobile?: boolean }) {
  const st = STATUS_TEXT[output.status];
  const injected = output.flags.filter((f) => f.startsWith("prompt_injection"));
  const denied = output.flags.filter((f) => f.startsWith("tool_denied:"));
  return (
    <div className="rounded-xl border border-ai/20 bg-primary-soft/60 p-4 md:p-5">
      <p className="mb-2 flex flex-wrap items-center gap-2 text-xs font-bold uppercase tracking-wide text-ai">
        <Sparkles className="h-3.5 w-3.5" aria-hidden />
        Trợ lý AI
        <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
        {asOf ? <span className="font-medium normal-case text-muted">Dữ liệu tính đến {timeOf(asOf)} {dmy(asOf)}</span> : null}
      </p>
      {output.status === "blocked" && denied.length ? (
        <Notice tone="danger" title="Yêu cầu nằm ngoài quyền của AI">
          <span className="flex items-start gap-2"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />Công cụ bị chặn: {denied.map((f) => f.split(":")[1]).join(", ")}. Thao tác cần người có quyền thực hiện tại màn hình tương ứng.</span>
        </Notice>
      ) : null}
      {output.answer.length ? (
        <ul className={cn("space-y-2.5 text-text", mobile ? "text-[16px]" : "text-[15px]")}>
          {output.answer.map((a, i) => (
            <li key={i} className="leading-relaxed">
              <span className="whitespace-pre-line">{a.text}</span>
              <SourceChips ids={a.source_ids} output={output} compact={mobile} />
            </li>
          ))}
        </ul>
      ) : null}
      {output.priorities.length ? (
        <div className="mt-4">
          <p className="mb-1.5 text-sm font-bold text-navy">Danh sách ưu tiên</p>
          <ol className="space-y-2">
            {output.priorities.map((p, i) => {
              const s = output.sources.find((x) => x.record_id === p.record_id);
              return (
                <li key={`${p.record_id}-${i}`} className="rounded-lg border border-border bg-surface px-3 py-2">
                  <span className="flex items-start gap-2">
                    <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-primary text-xs font-bold text-white">{i + 1}</span>
                    <span className="min-w-0">
                      {s?.link ? <Link href={s.link} className="font-semibold text-navy hover:text-primary">{p.label}</Link> : <span className="font-semibold text-navy">{p.label}</span>}
                      <span className="block text-sm text-muted">Lý do: {p.reason}</span>
                      <SourceChips ids={p.source_ids} output={output} compact />
                    </span>
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      ) : null}
      {output.missing.length ? (
        <div className="mt-3">
          <p className="text-sm font-bold text-warning">Còn thiếu</p>
          <ul className="mt-1 space-y-0.5 text-sm text-text">
            {output.missing.map((m) => <li key={m} className="flex gap-1.5"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden />{m}</li>)}
          </ul>
        </div>
      ) : null}
      {injected.length ? (
        <Notice tone="warning" title="Đã gắn cờ nội dung đáng ngờ" className="mt-3">
          Nội dung khách gửi có chỉ dẫn yêu cầu AI làm việc ngoài quyền. AI không làm theo, không xuất dữ liệu, không gọi công cụ ngoài quyền.
        </Notice>
      ) : null}
      {output.limits.length ? (
        <ul className="mt-3 space-y-0.5 text-xs text-muted">
          {output.limits.map((l) => <li key={l}>• {l}</li>)}
        </ul>
      ) : null}
      {scopeText ? <p className="mt-3 text-sm text-muted">{scopeText}</p> : null}
    </div>
  );
}

function kindIcon(kind: string) {
  if (kind === "follow_up_draft") return <Mail className="h-4 w-4" aria-hidden />;
  if (kind === "note_draft" || kind === "summary_draft") return <StickyNote className="h-4 w-4" aria-hidden />;
  if (kind === "call_plan") return <FileText className="h-4 w-4" aria-hidden />;
  return <ClipboardList className="h-4 w-4" aria-hidden />;
}

function EditDraft({ draft, onClose, onSaved }: { draft: DraftView; onClose: () => void; onSaved: (edits: { title: string; body: string }) => void }) {
  const [title, setTitle] = React.useState(draft.title);
  const [body, setBody] = React.useState(draft.body ?? "");
  return (
    <Modal open onClose={onClose} title="Sửa bản nháp trước khi xác nhận" size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" onClick={() => onSaved({ title, body })} disabledReason={title.trim() ? null : "Nhập tiêu đề"}>Lưu nội dung</Button></>}>
      <div className="space-y-3">
        <Field label="Tiêu đề" htmlFor="g7-draft-title"><Input id="g7-draft-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} /></Field>
        <Field label="Nội dung" htmlFor="g7-draft-body" hint="Liên kết nguồn và người duyệt cuối được giữ khi bạn sửa"><Textarea id="g7-draft-body" rows={8} value={body} onChange={(e) => setBody(e.target.value)} maxLength={4000} /></Field>
      </div>
    </Modal>
  );
}

/**
 * Bản nháp chờ xác nhận: chọn rồi bấm "Xác nhận tạo việc nháp". Xác nhận chỉ tạo thao tác nội bộ (việc, ghi chú, tin NHÁP ở Hộp thư);
 * máy chủ kiểm tra lại quyền sửa bản ghi đích, quyền liên hệ của khách và công cụ được phép.
 */
export function DraftsPanel({ drafts, onChanged, mobile, canTask, canMessage }: { drafts: DraftView[]; onChanged: () => void; mobile?: boolean; canTask: boolean; canMessage: boolean }) {
  const toast = useToast();
  const pending = drafts.filter((d) => d.status === "draft");
  const [sel, setSel] = React.useState<string[]>([]);
  const [edits, setEdits] = React.useState<Record<string, { title: string; body: string }>>({});
  const [editing, setEditing] = React.useState<DraftView | null>(null);
  React.useEffect(() => setSel((s) => s.filter((id) => pending.some((d) => d.id === id))), [drafts]); // eslint-disable-line react-hooks/exhaustive-deps
  const allowed = (d: DraftView) => (d.kind === "follow_up_draft" ? canMessage : canTask);
  const chosen = sel.length ? pending.filter((d) => sel.includes(d.id)) : pending.filter(allowed);
  const confirm = useAction(async (_key: string, list: DraftView[]) => {
    let ok = 0;
    const errors: string[] = [];
    for (const d of list) {
      try {
        const e = edits[d.id];
        await api.post(`/ai/drafts/${d.id}/confirm`, { expected_version: d.version, ...(e ? { edits: { title: e.title, body: e.body } } : {}) }, `${_key}-${d.id}`);
        ok++;
      } catch (err) {
        errors.push(`${d.title}: ${(err as Error).message}`);
      }
    }
    if (ok) toast.push({ tone: "success", title: `Đã tạo ${ok} mục nội bộ từ bản nháp`, detail: "Chưa gửi gì cho khách; tin nháp nằm ở Hộp thư" });
    if (errors.length) toast.push({ tone: "danger", title: "Một số bản nháp không thực hiện được", detail: errors.slice(0, 2).join(" · ") });
    onChanged();
    return ok;
  });
  const discard = useAction(async (key: string, d: DraftView) => {
    await api.post(`/ai/drafts/${d.id}/discard`, { expected_version: d.version, reason: "Không dùng bản nháp này" }, key);
    onChanged();
  });
  return (
    <div>
      {pending.length ? (
        <ul className="divide-y divide-border" aria-label="Bản nháp chờ xác nhận">
          {pending.map((d) => {
            const href = targetHref(d.target_type, d.target_id);
            const checked = sel.includes(d.id);
            return (
              <li key={d.id} className="flex gap-3 py-3">
                <input type="checkbox" className="mt-1.5 h-5 w-5 shrink-0 accent-[var(--color-primary)]" aria-label={`Chọn ${d.title}`} checked={checked} disabled={!allowed(d)} onChange={() => setSel((s) => (checked ? s.filter((x) => x !== d.id) : [...s, d.id]))} />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="text-primary">{kindIcon(d.kind)}</span>
                    <span className={cn("font-semibold text-navy", mobile && "text-[16px]")}>{edits[d.id]?.title ?? d.title}</span>
                    <StatusPill status="draft" label={DRAFT_STATUS[d.status] ?? d.status} />
                  </p>
                  <p className="mt-0.5 text-sm text-muted">
                    {d.kind_label}
                    {d.channel ? ` · ${CHANNEL[d.channel] ?? d.channel}` : ""}
                    {d.due_at ? ` · Hạn ${timeOf(d.due_at)} ${dmy(d.due_at)}` : ""}
                    {href ? <> · <Link href={href} className="text-primary hover:underline">Mở bản ghi</Link></> : null}
                  </p>
                  {d.reason ? <p className="mt-1 text-sm text-text">Lý do: {d.reason}</p> : null}
                  {(edits[d.id]?.body ?? d.body) ? <p className="mt-1 line-clamp-4 whitespace-pre-line rounded-md bg-subtle px-2.5 py-2 text-sm text-text">{edits[d.id]?.body ?? d.body}</p> : null}
                  {d.needs_confirmation.length ? <p className="mt-1 text-xs text-muted">Cần bạn xem: {d.needs_confirmation.join("; ")}</p> : null}
                  {!allowed(d) ? <p className="mt-1 text-xs text-warning">Bạn chưa có quyền tạo loại thao tác này</p> : null}
                  <span className="mt-1.5 flex flex-wrap gap-1">
                    <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEditing(d)}>Sửa</Button>
                    <Button size="sm" variant="ghost" icon={<XCircle className="h-3.5 w-3.5" />} loading={discard.pending} onClick={() => void discard.run(d)}>Bỏ</Button>
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="py-6 text-center text-sm text-muted">Chưa có bản nháp chờ xác nhận. Hỏi Trợ lý AI để tạo bản nháp hành động.</p>
      )}
      <Notice tone="info" className="mt-3">Chỉ tạo việc nội bộ sau xác nhận. Không gửi tin khách hoặc thay giá.</Notice>
      <div className={cn("mt-4", mobile && "sticky bottom-[72px] z-10 -mx-4 bg-bg/95 px-4 pb-2 pt-2 backdrop-blur md:static md:mx-0 md:bg-transparent md:p-0")}>
        <Button variant="primary" size="lg" className="w-full" icon={<CheckCircle2 className="h-5 w-5" />} loading={confirm.pending} disabledReason={!chosen.length ? "Chưa có bản nháp được phép xác nhận" : null} onClick={() => void confirm.run(chosen)}>
          {sel.length ? `Xác nhận tạo việc nháp (${sel.length})` : "Xác nhận tạo việc nháp"}
        </Button>
        <p className="mt-1.5 text-center text-xs text-muted">Chưa thực hiện · Không tự gửi khách</p>
      </div>
      {editing ? <EditDraft draft={editing} onClose={() => setEditing(null)} onSaved={(e) => { setEdits((x) => ({ ...x, [editing.id]: e })); setEditing(null); }} /> : null}
    </div>
  );
}

export const OUTPUT_STATUS_LABEL = STATUS_TEXT;
