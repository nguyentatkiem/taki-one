"use client";
/**
 * M18 Trang thanh toán của khách (máy tính) + M37 bản điện thoại (cùng route, < 768px: chữ ≥ 16px, vùng chạm ≥ 44px).
 * Người thụ hưởng, mã tham chiếu, số tiền, hạn, tài liệu, trạng thái xác nhận. Khung QR là KHUNG DEMO không quét được.
 * "Tôi đã chuyển" CHỈ gửi thông báo chờ kiểm tra: không đổi trạng thái đã thu. Trang quay về thành công hoặc ảnh chuyển khoản
 * không đủ xác nhận đã thu (giao diện nói rõ).
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, CheckCircle2, Copy, FileText, Info, QrCode, Send } from "lucide-react";
import { Button, Field, Input, Modal, Notice, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { dmy, money, timeOf } from "@/lib/format";
import { DocChip, PortalApiState, portalApi, useOpenPortalDoc, usePortal, usePortalAction, usePortalApi, type PortalDoc } from "@/components/g5-portal";

interface PayRequest {
  id: string;
  code: string;
  order: { id: string; code: string; customer_name: string };
  group_label: string;
  group_remaining: string;
  amount: string;
  currency: string;
  beneficiary: string;
  reference: string;
  expires_at: string;
  status: string;
  status_label: string;
  account: { display: string; bank_name: string | null; account_name: string | null; masked: string | null; is_simulated: boolean; active: boolean };
  qr: { scannable: boolean; label: string; note: string };
  confirmation: { state: "awaiting" | "notice_pending" | "confirmed"; label: string };
  can_notify: boolean;
  notify_reason: string | null;
  documents: PortalDoc[];
  notices: { id: string; amount_claimed: string; note: string | null; created_at: string; status: string; status_label: string }[];
  support: { name: string | null; title: string | null; channel: string } | null;
  is_simulated: boolean;
  return_notice: string;
  instructions: string[];
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-1 border-b border-border py-4 last:border-0 sm:grid-cols-[180px_1fr] sm:gap-4 md:py-5">
      <dt className="text-sm text-muted md:text-[14px]">{label}</dt>
      <dd className="font-bold text-navy">{children}</dd>
    </div>
  );
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const toast = useToast();
  return (
    <button type="button" aria-label={`Sao chép ${label}`} onClick={() => navigator.clipboard?.writeText(value).then(() => toast.push({ tone: "success", title: `Đã sao chép ${label}` })).catch(() => undefined)} className="ml-2 inline-grid h-11 w-11 place-items-center rounded-md text-primary hover:bg-primary-soft md:h-8 md:w-8">
      <Copy className="h-4 w-4" aria-hidden />
    </button>
  );
}

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

function NotifyDialog({ open, onClose, pr, onDone }: { open: boolean; onClose: () => void; pr: PayRequest; onDone: (msg: string) => void }) {
  const initial = BigInt(pr.group_remaining.split(".")[0] || "0") > 0n && BigInt(pr.group_remaining.split(".")[0]) <= BigInt(pr.amount.split(".")[0]) ? pr.group_remaining : pr.amount;
  const [amount, setAmount] = React.useState(initial);
  const [note, setNote] = React.useState("");
  const [file, setFile] = React.useState<File | null>(null);
  const [fileErr, setFileErr] = React.useState<string | null>(null);
  React.useEffect(() => { if (open) { setAmount(initial); setNote(""); setFile(null); setFileErr(null); } }, [open, initial]);
  const act = usePortalAction(async (key) => {
    const screenshot = file ? { file_name: file.name, mime: file.type, content_base64: await toBase64(file) } : undefined;
    return portalApi.post<{ message: string }>(`/payment-requests/${pr.id}/notify-paid`, { amount: amount.trim(), note: note.trim() || undefined, screenshot }, key);
  }, { silent: true });
  const digits = amount.replace(/\D/g, "");
  const blocked = !digits || /^0+$/.test(digits) ? "Nhập số tiền đã chuyển" : fileErr;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await act.run();
    if (r) {
      onDone(r.data.message);
      onClose();
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Báo đã chuyển khoản" size="md">
      <form onSubmit={submit} className="space-y-4">
        <Notice tone="warning" title="Đây chỉ là thông báo">Tiền CHƯA được xác nhận khi bạn gửi thông báo hay ảnh chuyển khoản. TAKI chỉ xác nhận sau khi đối chiếu với ngân hàng/cổng thu. Trạng thái yêu cầu thu không thay đổi.</Notice>
        <Field label="Số tiền đã chuyển (VND)" htmlFor="np-amount" required error={act.error?.fieldErrors?.amount} hint={`Tối đa ${money(pr.amount, pr.currency)} theo yêu cầu thu`}>
          <Input id="np-amount" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ""))} className="h-12 text-base" />
        </Field>
        <Field label="Ghi chú cho đầu mối (tuỳ chọn)" htmlFor="np-note" hint="Ví dụ: ngân hàng chuyển, giờ chuyển. Không gửi mật khẩu hay mã OTP.">
          <Textarea id="np-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} className="text-base" />
        </Field>
        <Field label="Ảnh chuyển khoản (tuỳ chọn, tối đa 1 MB)" htmlFor="np-file" error={fileErr} hint="Ảnh chỉ giúp đầu mối tra soát, không phải bằng chứng xác nhận đã thu.">
          <input id="np-file" type="file" accept="image/png,image/jpeg,application/pdf" onChange={(e) => {
            const f = e.target.files?.[0] ?? null;
            setFile(f);
            setFileErr(f && f.size > 1_000_000 ? "Ảnh vượt 1 MB" : null);
          }} className="block min-h-[44px] w-full text-sm text-navy file:mr-3 file:min-h-[44px] file:rounded-md file:border-0 file:bg-primary-soft file:px-3 file:font-semibold file:text-primary" />
        </Field>
        {act.error && !act.error.fieldErrors ? <p role="alert" className="text-sm text-danger">{act.error.message}</p> : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" size="lg" onClick={onClose}>Huỷ</Button>
          <Button type="submit" size="lg" variant="primary" loading={act.pending} disabledReason={blocked} icon={<Send className="h-4 w-4" />}>Gửi thông báo đã chuyển</Button>
        </div>
      </form>
    </Modal>
  );
}

export default function PortalPayPage() {
  const params = useParams<{ id: string }>();
  const { me } = usePortal();
  const s = usePortalApi<PayRequest>(params?.id ? `/payment-requests/${encodeURIComponent(params.id)}` : null);
  const doc = useOpenPortalDoc();
  const [notify, setNotify] = React.useState(false);
  const [guide, setGuide] = React.useState(false);
  const [sent, setSent] = React.useState<string | null>(null);
  const [returned, setReturned] = React.useState(false);
  React.useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    setReturned(sp.get("return") === "success");
  }, []);
  return (
    <>
      <Link href="/portal" className="hidden min-h-[44px] items-center gap-1.5 text-primary hover:underline md:inline-flex"><ArrowLeft className="h-4 w-4" aria-hidden />Hồ sơ của tôi</Link>
      <PortalApiState state={s}>
        {(pr) => (
          <div>
            {/* M37: đầu trang điện thoại */}
            <div className="md:hidden">
              <p className="text-sm font-bold uppercase tracking-wide text-primary">M37 · {pr.is_simulated ? "Dữ liệu mô phỏng" : "Cổng khách"}</p>
              <h1 className="mt-2 text-[30px] font-extrabold leading-tight text-navy">Thanh toán của khách</h1>
              <p className="mt-2 text-base text-muted">Ngày {dmy(me?.today ?? null)} · Theo quyền được cấp</p>
              <p className="mt-5 text-[20px] font-bold text-navy">{pr.order.code} · {pr.group_label}</p>
              <p className="mt-3 text-[38px] font-extrabold leading-none tabular-nums text-primary">{money(pr.amount, pr.currency)}</p>
            </div>
            {/* M18: đầu trang máy tính */}
            <div className="hidden md:block">
              <h1 className="mt-6 text-[40px] font-extrabold leading-tight text-navy">Thanh toán {pr.group_label.toLowerCase()}</h1>
              <p className="mt-2 text-[17px] text-muted">{pr.order.code} · {pr.order.customer_name}</p>
            </div>

            {returned ? (
              <Notice tone="warning" title="Bạn vừa quay về từ trang thanh toán" className="mt-5">
                Trang quay về thành công KHÔNG phải xác nhận đã thu. Trạng thái chỉ cập nhật sau khi TAKI đối chiếu với ngân hàng/cổng thu.
              </Notice>
            ) : null}
            {sent ? <Notice tone="success" title="Đã gửi thông báo" className="mt-5">{sent}</Notice> : null}

            <div className="mt-5 grid grid-cols-1 gap-5 md:mt-8 md:grid-cols-[1.55fr_1fr] md:gap-7">
              <section className="rounded-xl border border-border bg-surface p-5 shadow-card md:px-6 md:py-5" aria-labelledby="pay-info">
                <h2 id="pay-info" className="text-[20px] font-bold text-navy md:text-lg">
                  <span className="md:hidden">Thông tin thanh toán</span>
                  <span className="hidden md:inline">Thông tin yêu cầu thu</span>
                </h2>
                <dl className="mt-2">
                  <Row label="Đơn hàng">{pr.order.code} · {pr.order.customer_name.replace(/^Công ty\s+/i, "")}</Row>
                  <Row label="Đợt cần thanh toán">{pr.group_label} · còn {money(pr.group_remaining, pr.currency)}</Row>
                  <Row label="Người thụ hưởng">{pr.beneficiary}</Row>
                  <Row label="Nội dung chuyển khoản"><span className="inline-flex items-center tracking-wide">{pr.reference}<CopyButton value={pr.reference} label="nội dung chuyển khoản" /></span></Row>
                  <Row label="Tài khoản nhận">{pr.account.display}</Row>
                  <Row label="Hạn yêu cầu thu">{dmy(pr.expires_at)} · {timeOf(pr.expires_at)}</Row>
                  <Row label="Trạng thái xác nhận"><StatusBadge tone={pr.confirmation.state === "confirmed" ? "success" : pr.confirmation.state === "notice_pending" ? "pending" : "neutral"}>{pr.confirmation.label}</StatusBadge></Row>
                </dl>
                {pr.is_simulated ? <div className="mt-4 rounded-lg border border-warning/40 bg-warning-soft px-4 py-3 text-warning">Đây là bản mô phỏng. Không chuyển tiền theo nội dung minh hoạ.</div> : null}
                {!pr.account.active ? <Notice tone="danger" title="Không chuyển theo thông tin cũ" className="mt-3">{pr.account.display}</Notice> : null}
              </section>

              <section className="rounded-xl border border-border bg-surface p-5 shadow-card md:px-6 md:py-5" aria-labelledby="pay-amount">
                <h2 id="pay-amount" className="hidden text-lg font-bold text-navy md:block">Số tiền cần thanh toán</h2>
                <p className="mt-6 hidden text-[40px] font-extrabold leading-none tabular-nums text-primary md:block">{money(pr.amount, pr.currency)}</p>
                <div className="mx-auto mt-2 flex max-w-[230px] flex-col items-center rounded-xl border border-border bg-bg px-4 py-6 text-center md:mt-10" role="img" aria-label={`${pr.qr.label}: ${pr.qr.note}`}>
                  <QrCode className="h-14 w-14 text-muted" aria-hidden />
                  <p className="mt-3 text-sm font-bold uppercase text-muted">{pr.qr.label}</p>
                  <p className="text-sm text-muted">{pr.qr.note}</p>
                </div>
                <div className="mt-6 flex flex-col gap-3">
                  <Button size="lg" variant="primary" className="w-full md:hidden" onClick={() => setGuide(true)} icon={<Info className="h-4 w-4" />}>Xem hướng dẫn</Button>
                  <Button size="lg" variant="secondary" className="w-full justify-start" onClick={() => setNotify(true)} disabledReason={pr.can_notify ? null : pr.notify_reason} icon={<CheckCircle2 className="h-4 w-4" />}>Tôi đã chuyển · chờ kiểm tra</Button>
                  <Button size="lg" variant="ghost" className="hidden w-full justify-start md:inline-flex" onClick={() => setGuide(true)} icon={<Info className="h-4 w-4" />}>Xem hướng dẫn</Button>
                </div>
                <p className="mt-4 text-sm text-muted">Chỉ xác nhận sau đối chiếu nguồn.</p>
              </section>
            </div>

            <div className="mt-5 rounded-xl border border-primary/20 bg-primary-soft px-4 py-4 text-navy md:hidden">Bấm đã chuyển chỉ gửi thông báo. Tiền được xác nhận sau khi đối chiếu nguồn.</div>
            <p className="mt-4 text-sm text-muted">{pr.return_notice}</p>

            {pr.notices.length ? (
              <section className="mt-5 rounded-xl border border-border bg-surface p-5 shadow-card" aria-labelledby="pay-notices">
                <h2 id="pay-notices" className="text-lg font-bold text-navy">Thông báo bạn đã gửi</h2>
                <ul className="mt-3 divide-y divide-border">
                  {pr.notices.map((n) => (
                    <li key={n.id} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between">
                      <span className="text-navy">{money(n.amount_claimed, pr.currency)} · {dmy(n.created_at)} {timeOf(n.created_at)}{n.note ? ` · ${n.note}` : ""}</span>
                      <StatusBadge tone="pending">{n.status_label}</StatusBadge>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {pr.documents.length ? (
              <section className="mt-5 rounded-xl border border-border bg-surface p-5 shadow-card" aria-labelledby="pay-docs">
                <h2 id="pay-docs" className="flex items-center gap-2 text-lg font-bold text-navy"><FileText className="h-5 w-5 text-primary" aria-hidden />Tài liệu</h2>
                <ul className="mt-3 flex flex-col gap-2">{pr.documents.map((d) => <li key={d.id}><DocChip doc={d} onOpen={doc.open} busy={doc.busy === d.id} /></li>)}</ul>
              </section>
            ) : null}

            {pr.support ? <p className="mt-5 text-sm text-muted">Cần hỗ trợ? Đầu mối phụ trách: <strong className="text-navy">{pr.support.name ?? "Đang phân công"}</strong>{pr.support.title ? ` · ${pr.support.title}` : ""}. <Link href={`/portal/orders/${pr.order.id}`} className="inline-flex min-h-[44px] items-center text-primary underline md:min-h-0">Mở hồ sơ đơn để gửi yêu cầu</Link></p> : null}

            <NotifyDialog open={notify} onClose={() => setNotify(false)} pr={pr} onDone={(m) => { setSent(m); s.reload(); }} />
            <Modal open={guide} onClose={() => setGuide(false)} title="Hướng dẫn thanh toán" size="md">
              <ol className="list-decimal space-y-2 pl-5 text-base text-navy">{pr.instructions.map((x) => <li key={x}>{x}</li>)}</ol>
              {pr.is_simulated ? <p className="mt-4 rounded-lg border border-warning/40 bg-warning-soft px-4 py-3 text-warning">Bản mô phỏng: tài khoản và khung QR là minh hoạ, không chuyển tiền.</p> : null}
            </Modal>
          </div>
        )}
      </PortalApiState>
      {doc.dialog}
    </>
  );
}
