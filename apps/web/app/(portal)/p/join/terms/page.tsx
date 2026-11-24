"use client";
/**
 * Cổng đối tác · Điều khoản chương trình: đọc phiên bản hiện hành và chấp thuận gắn đúng phiên bản + mã băm nội dung.
 * Máy chủ lưu bằng chứng (thời điểm, phiên, người chấp thuận); nội dung đổi trong lúc đọc → 409, phải đọc lại.
 */
import * as React from "react";
import Link from "next/link";
import { CheckCircle2 } from "lucide-react";
import { ErrorState, LoadingBlock, StatusBadge, useToast, type Tone } from "@taki/design-system";
import { PortalCard, PortalHeader, PortalPrimary } from "@/components/portal-shell";
import { NoteBox } from "@/components/common";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { useOnline } from "@/lib/realtime";
import { dmy, timeOf } from "@/lib/format";

interface TermsData {
  memberships: { id: string; code: string; program: { code: string; name: string }; state: string; state_label: string; state_tone: Tone; agreement_code: string; required: number; accepted: number | null; needs_acceptance: boolean; usable: boolean; blocker: { code: string; message: string } | null }[];
  agreements: { code: string; version: number; title: string; sections: { title: string; text: string }[]; content_hash: string; material_change: boolean; effective_from: string | null; needs_acceptance: boolean; accepted_this_version: boolean; history: { version: number; content_hash: string; evidence_ref: string; accepted_at: string }[] }[];
}

function AgreementBlock({ a, onDone }: { a: TermsData["agreements"][number]; onDone: () => void }) {
  const toast = useToast();
  const online = useOnline();
  const [read, setRead] = React.useState(false);
  const [err, setErr] = React.useState<ApiError | null>(null);
  const act = useAction(async (key: string) => {
    setErr(null);
    try {
      const r = await api.post<{ evidence_ref: string; memberships: { code: string; usable: boolean }[] }>(`/portal/agreements/${a.code}/accept`, { version: a.version, content_hash: a.content_hash, confirm: true }, key);
      toast.push({ tone: "success", title: `Đã chấp thuận ${a.code} v${a.version}`, detail: r.data.memberships.every((m) => m.usable) ? "Bạn có thể tiếp tục tạo link và giới thiệu khách" : "Đã lưu chấp thuận" });
      onDone();
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });
  const last = a.history[0];
  return (
    <PortalCard className="mb-5">
      <div className="flex items-start justify-between gap-3">
        <h2 className="text-[20px] font-bold text-navy">{a.title}</h2>
        {a.accepted_this_version ? <StatusBadge tone="success">Đã chấp thuận v{a.version}</StatusBadge> : a.needs_acceptance ? <StatusBadge tone="warning">Cần chấp thuận v{a.version}</StatusBadge> : <StatusBadge tone="neutral">v{a.version}</StatusBadge>}
      </div>
      <p className="mt-2 text-base text-muted">Phiên bản {a.version}{a.material_change ? " · thay đổi trọng yếu" : ""}{a.effective_from ? ` · hiệu lực từ ${dmy(a.effective_from)}` : ""}</p>
      <ol className="mt-4 space-y-4">
        {a.sections.map((s, i) => (
          <li key={i}>
            {s.title ? <p className="font-semibold text-navy">{s.title}</p> : null}
            <p className="mt-1 whitespace-pre-wrap text-base text-muted">{s.text}</p>
          </li>
        ))}
      </ol>
      <p className="mt-4 break-all font-mono text-sm text-muted" title={a.content_hash}>Mã nội dung {a.content_hash.replace(/^sha256:/, "").slice(0, 16)}…</p>
      {last ? <p className="mt-2 text-base text-muted">Lần chấp thuận gần nhất: v{last.version} lúc {timeOf(last.accepted_at)} {dmy(last.accepted_at)}</p> : null}
      {!a.accepted_this_version ? (
        <>
          <label className="mt-4 flex min-h-11 cursor-pointer items-start gap-3 py-1">
            <input type="checkbox" className="mt-1 h-5 w-5 shrink-0 accent-[var(--color-primary)]" checked={read} onChange={(e) => setRead(e.target.checked)} />
            <span className="text-base text-navy">Tôi đã đọc toàn bộ {a.code} phiên bản {a.version} và đồng ý áp dụng</span>
          </label>
          {err ? <div className="mt-3"><NoteBox tone="warning">{err.message}{err.status === 409 ? " " : ""}{err.status === 409 ? <button type="button" className="font-semibold underline" onClick={onDone}>Tải lại điều khoản</button> : null}</NoteBox></div> : null}
          <PortalPrimary icon={<CheckCircle2 className="h-5 w-5" />} loading={act.pending} disabledReason={!online ? "Đang ngoại tuyến: cần có mạng để chấp thuận" : !read ? "Đánh dấu đã đọc toàn bộ điều khoản trước" : null} onClick={() => act.run()}>Chấp thuận v{a.version}</PortalPrimary>
        </>
      ) : null}
    </PortalCard>
  );
}

export default function PortalTermsPage() {
  const state = useApi<TermsData>("/portal/agreements");
  return (
    <div>
      <PortalHeader code="M34" title="Điều khoản chương trình" />
      {state.error ? <ErrorState message={state.error.message} code={state.error.code} requestId={state.error.requestId} onRetry={state.reload} /> : !state.data ? <PortalCard><LoadingBlock rows={5} /></PortalCard> : (
        <>
          <PortalCard className="mb-5">
            <h2 className="text-lg font-bold text-navy">Membership của bạn</h2>
            <ul className="mt-3 divide-y divide-border">
              {state.data.memberships.map((m) => (
                <li key={m.id} className="py-3">
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-semibold text-navy">{m.code} · {m.program.code}</p>
                    <StatusBadge tone={m.state_tone}>{m.state_label}</StatusBadge>
                  </div>
                  <p className="mt-1 text-base text-muted">{m.agreement_code}: yêu cầu v{m.required}, đã chấp thuận {m.accepted ? `v${m.accepted}` : "chưa"}</p>
                  {m.blocker && m.state !== "terminated" ? <p className="mt-1 text-base text-warning">{m.blocker.message}</p> : m.usable ? <p className="mt-1 text-base text-success">Dùng được cho hoạt động mới</p> : null}
                </li>
              ))}
              {!state.data.memberships.length ? <li className="py-3 text-base text-muted">Chưa có membership. <Link href="/p/join" className="text-primary underline">Đăng ký tham gia</Link></li> : null}
            </ul>
          </PortalCard>
          {state.data.agreements.map((a) => <AgreementBlock key={`${a.code}:${a.version}`} a={a} onDone={state.reload} />)}
          <NoteBox>Chấp thuận được lưu kèm phiên bản, mã nội dung, thời điểm và phiên đăng nhập làm bằng chứng. Bản mẫu không phải hợp đồng đã ký.</NoteBox>
        </>
      )}
    </div>
  );
}
