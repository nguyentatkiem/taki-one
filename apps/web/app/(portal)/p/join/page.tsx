"use client";
/**
 * M34 · Đăng ký trên di động: đối tác (từ phiên) đăng ký tham gia chương trình. Lưu nháp không kích hoạt membership;
 * phải đánh dấu đã đọc điều kiện và mục đích xử lý dữ liệu mới gửi được (máy chủ kiểm lại, 422 giữ nháp).
 * Không đưa định danh vào URL hay localStorage: bản nháp lưu ở máy chủ, form chỉ giữ trong bộ nhớ trang.
 */
import * as React from "react";
import Link from "next/link";
import { Send } from "lucide-react";
import { Button, EmptyState, ErrorState, LoadingBlock, StatusBadge, useToast, type Tone } from "@taki/design-system";
import { PortalCard, PortalHeader, PortalPrimary } from "@/components/portal-shell";
import { NoteBox } from "@/components/common";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { useOnline } from "@/lib/realtime";

interface OwnApp { id: string; code: string; partner_type: string; partner_type_label: string; channel: string | null; program_id: string | null; program_code: string | null; program_name: string | null; consent: boolean; state: string; state_label: string; state_tone: Tone; revision: number; info_request: string | null; decision_reason: string | null; missing: { field: string; label: string }[]; editable: boolean; can_submit: boolean; updated_at: string }
interface JoinData { items: OwnApp[]; programs: { id: string; code: string; name: string; state: string; state_label: string; member_state: string | null; member_state_label: string | null; can_apply: boolean }[]; default_partner_type: string; kinds: { key: string; label: string }[]; terms_pending: number }

const inputCls = "h-12 w-full rounded-lg border bg-surface px-4 text-base text-navy focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:bg-subtle";

export default function PortalJoinPage() {
  const toast = useToast();
  const online = useOnline();
  const state = useApi<JoinData>("/portal/applications");
  const current = state.data?.items.find((a) => ["draft", "submitted", "needs_info"].includes(a.state)) ?? null;
  const [form, setForm] = React.useState<{ partner_type: string; channel: string; program_id: string; consent: boolean } | null>(null);
  const [dirty, setDirty] = React.useState(false);
  const [err, setErr] = React.useState<ApiError | null>(null);
  // Khởi tạo form từ hồ sơ đang mở (nếu có) hoặc giá trị mặc định theo loại đối tác của phiên
  React.useEffect(() => {
    if (!state.data || form) return;
    const firstOpen = state.data.programs.find((p) => p.can_apply);
    setForm(current ? { partner_type: current.partner_type, channel: current.channel ?? "", program_id: current.program_id ?? "", consent: current.consent } : { partner_type: state.data.default_partner_type, channel: "", program_id: firstOpen?.id ?? "", consent: false });
  }, [state.data, current, form]);
  const set = (patch: Partial<NonNullable<typeof form>>) => {
    setForm((f) => (f ? { ...f, ...patch } : f));
    setDirty(true);
  };
  const fe = err?.fieldErrors ?? {};

  const save = useAction(async (key: string) => {
    if (!form) return;
    setErr(null);
    const body = { partner_type: form.partner_type, channel: form.channel.trim() || null, program_id: form.program_id || null, consent: form.consent };
    try {
      if (current) await api.put(`/portal/applications/${current.id}`, { ...body, expected_revision: current.revision }, key);
      else await api.post("/portal/applications", body, key);
      toast.push({ tone: "success", title: "Đã lưu đăng ký", detail: "Bản nháp chưa kích hoạt membership" });
      setDirty(false);
      state.reload();
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });

  const submit = useAction(async (key: string) => {
    if (!current) return;
    setErr(null);
    try {
      await api.post(`/portal/applications/${current.id}/submit`, { expected_revision: current.revision }, key);
      toast.push({ tone: "success", title: "Đã gửi để kiểm tra", detail: "Membership chỉ hoạt động sau khi hồ sơ được duyệt và bạn chấp thuận điều khoản" });
      state.reload();
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });

  if (state.error) return <><PortalHeader code="M34" title="Đăng ký trên di động" /><ErrorState message={state.error.message} code={state.error.code} requestId={state.error.requestId} onRetry={state.reload} /></>;
  if (!state.data || !form) return <><PortalHeader code="M34" title="Đăng ký trên di động" /><PortalCard><LoadingBlock rows={4} /></PortalCard></>;
  const d = state.data;
  const locked = current ? !current.editable : false;
  const programChoices = d.programs.filter((p) => p.can_apply || p.id === current?.program_id);
  const submitBlocked = !online ? "Đang ngoại tuyến: cần có mạng để gửi" : !current ? "Lưu đăng ký trước khi gửi" : dirty ? "Lưu thay đổi trước khi gửi" : !current.can_submit ? `Hồ sơ đang ${current.state_label.toLowerCase()}` : !form.consent ? "Cần đánh dấu đã đọc điều kiện và mục đích xử lý dữ liệu" : null;

  return (
    <div>
      <PortalHeader code="M34" title="Đăng ký trên di động" />
      {d.terms_pending ? (
        <div className="mb-4"><NoteBox tone="warning">Có điều khoản mới cần bạn chấp thuận trước khi tạo link hoặc giới thiệu khách mới. <Link href="/p/join/terms" className="font-semibold underline">Đọc và chấp thuận</Link></NoteBox></div>
      ) : null}
      <PortalCard>
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-[22px] font-bold text-navy">Tham gia chương trình</h2>
          {current ? <StatusBadge tone={current.state_tone}>{current.state_label}</StatusBadge> : null}
        </div>
        {programChoices.length === 0 && !current ? (
          <EmptyState title="Bạn đã tham gia mọi chương trình đang mở" description="Không có chương trình nào khác để đăng ký." />
        ) : (
          <form className="mt-5 space-y-5" onSubmit={(e) => { e.preventDefault(); save.run(); }}>
            <div>
              <label htmlFor="join-kind" className="mb-2 block text-base text-muted">Loại đối tác</label>
              <select id="join-kind" className={`${inputCls} ${fe.partner_type ? "border-danger" : "border-border-strong"}`} value={form.partner_type} onChange={(e) => set({ partner_type: e.target.value })} disabled={locked}>
                {d.kinds.map((k) => <option key={k.key} value={k.key}>{k.key === "company" ? "Doanh nghiệp" : k.label}</option>)}
              </select>
              {fe.partner_type ? <p role="alert" className="mt-1 text-sm text-danger">{fe.partner_type}</p> : null}
            </div>
            <div>
              <label htmlFor="join-channel" className="mb-2 block text-base text-muted">Kênh của bạn</label>
              <input id="join-channel" className={`${inputCls} ${fe.channel ? "border-danger" : "border-border-strong"}`} placeholder="Chưa nhập" value={form.channel} onChange={(e) => set({ channel: e.target.value })} disabled={locked} autoComplete="off" />
              {fe.channel ? <p role="alert" className="mt-1 text-sm text-danger">{fe.channel}</p> : null}
            </div>
            <div>
              <label htmlFor="join-program" className="mb-2 block text-base text-muted">Chương trình</label>
              <select id="join-program" className={`${inputCls} ${fe.program_id ? "border-danger" : "border-border-strong"}`} value={form.program_id} onChange={(e) => set({ program_id: e.target.value })} disabled={locked}>
                <option value="">Chọn chương trình</option>
                {programChoices.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}{p.state !== "active" ? ` (${p.state_label})` : ""}</option>)}
              </select>
              {fe.program_id ? <p role="alert" className="mt-1 text-sm text-danger">{fe.program_id}</p> : null}
            </div>
            <label className="flex min-h-11 cursor-pointer items-start gap-3 py-1">
              <input type="checkbox" className="mt-1 h-5 w-5 shrink-0 accent-[var(--color-primary)]" checked={form.consent} onChange={(e) => set({ consent: e.target.checked })} disabled={locked} />
              <span className="text-base text-navy">Tôi đã đọc điều kiện và mục đích xử lý dữ liệu</span>
            </label>
            {fe.consent_ref ? <p role="alert" className="-mt-3 text-sm text-danger">{fe.consent_ref}</p> : null}
          </form>
        )}
        {current?.info_request ? <div className="mt-4"><NoteBox tone="warning">Yêu cầu bổ sung: {current.info_request}</NoteBox></div> : null}
        {err && !Object.keys(fe).length ? <div className="mt-4"><NoteBox tone="warning">{err.message}{err.status === 409 ? " Tải lại trang để xem bản mới nhất." : ""}</NoteBox></div> : null}
        {err && Object.keys(fe).length ? <p role="alert" className="mt-4 text-sm font-semibold text-danger">{err.message}</p> : null}
      </PortalCard>

      <div className="mt-5">
        <NoteBox>Lưu nháp chưa kích hoạt membership. Hồ sơ cần được kiểm tra và chấp thuận.</NoteBox>
      </div>

      <PortalPrimary loading={save.pending} disabledReason={!online ? "Đang ngoại tuyến: cần có mạng để lưu" : !current && programChoices.length === 0 ? "Không còn chương trình nào để đăng ký" : locked ? "Hồ sơ đã kết thúc, không sửa được" : current && !dirty ? "Chưa có thay đổi để lưu" : null} onClick={() => save.run()}>Lưu đăng ký</PortalPrimary>
      <Button size="lg" className="mt-3 h-14 w-full justify-start px-6 text-[17px]" icon={<Send className="h-5 w-5" />} loading={submit.pending} disabledReason={submitBlocked} onClick={() => submit.run()}>Gửi để kiểm tra</Button>

      {d.items.length ? (
        <PortalCard className="mt-6">
          <h2 className="text-lg font-bold text-navy">Hồ sơ của bạn</h2>
          <ul className="mt-3 divide-y divide-border">
            {d.items.map((a) => (
              <li key={a.id} className="py-3">
                <div className="flex items-start justify-between gap-2">
                  <p className="font-semibold text-navy">{a.code} · {a.program_code ?? "Chưa chọn chương trình"}</p>
                  <StatusBadge tone={a.state_tone}>{a.state_label}</StatusBadge>
                </div>
                <p className="mt-1 text-base text-muted">Revision {a.revision} · {a.partner_type_label}{a.channel ? ` · ${a.channel}` : ""}</p>
                {a.state === "rejected" && a.decision_reason ? <p className="mt-1 text-base text-muted">Lý do: {a.decision_reason}</p> : null}
              </li>
            ))}
          </ul>
        </PortalCard>
      ) : null}
      <p className="mt-6 text-center text-base"><Link href="/p/join/terms" className="text-primary underline">Xem điều khoản chương trình</Link></p>
    </div>
  );
}
