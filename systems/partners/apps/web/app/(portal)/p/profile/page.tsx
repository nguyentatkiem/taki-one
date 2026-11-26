"use client";
/**
 * M39 · Tài khoản nhận tiền (cổng, 390px): thẻ "Hồ sơ nhận tiền" (Chủ thể, Tài khoản •••• 4821, Phiên bản, Xác minh thật, nhãn cam
 * CẦN XÁC MINH), hộp vàng, nút "Đề nghị thay đổi". Đổi cần xác thực tăng cường + xác minh độc lập; lệnh chi cũ không tự dùng tài khoản mới.
 */
import * as React from "react";
import { Field, Input, Modal, Button, useToast } from "@taki/design-system";
import { NoteBox, TimeText } from "@/components/common";
import { PortalCard, PortalHeader, PortalPrimary, usePortalStepUp } from "@/components/portal-shell";
import { ActionError, Tag, useOfflineReason, type MaskedProfile } from "@/components/g5-ui";
import { api, useAction, useApi } from "@/lib/api";
import { usePortal } from "@/lib/portal-session";

type P = MaskedProfile & { state_label: string; verified?: boolean };
interface Data { partner: { code: string; name: string }; current: P | null; verified: P | null; history: P[]; latest_profile_version: number; pending_change: boolean; rules: { cooldown_label: string } }

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-border py-4 text-[17px]">
      <dt className="text-muted">{label}</dt>
      <dd className="text-right font-bold text-navy">{value}</dd>
    </div>
  );
}

export default function PortalProfilePage() {
  const { me } = usePortal();
  const toast = useToast();
  const state = useApi<Data>("/portal/payout-profile");
  const stepUp = usePortalStepUp();
  const offline = useOfflineReason();
  const [form, setForm] = React.useState(false);
  const [confirm, setConfirm] = React.useState(false);
  const [bank, setBank] = React.useState("");
  const [holder, setHolder] = React.useState("");
  const [number, setNumber] = React.useState("");
  const digits = number.replace(/[\s.-]/g, "");
  const valid = bank.trim().length >= 2 && holder.trim().length >= 2 && /^\d{6,20}$/.test(digits);
  const send = useAction(async (key: string) => {
    await api.post("/portal/payout-profile/change-request", { bank_name: bank.trim(), account_holder: holder.trim(), account_number: digits, expected_profile_version: state.data?.latest_profile_version ?? 0 }, key);
    toast.push({ tone: "success", title: "Đã gửi đề nghị đổi tài khoản", detail: "Chờ xác minh độc lập. Lệnh chi đã chốt giữ tài khoản cũ cho tới khi được duyệt lại." });
    setConfirm(false);
    setForm(false);
    setNumber("");
    state.reload();
  }, { silent: true });
  const d = state.data;
  return (
    <div>
      <PortalHeader code="M39" title="Tài khoản nhận tiền" />
      {state.error ? (
        <PortalCard><p className="text-[17px] text-danger">{state.error.message}</p><Button className="mt-3" onClick={state.reload}>Thử lại</Button></PortalCard>
      ) : !d ? (
        <PortalCard><p className="text-muted" role="status">Đang tải hồ sơ nhận tiền…</p></PortalCard>
      ) : (
        <>
          <PortalCard>
            <h2 className="text-[22px] font-bold text-navy">Hồ sơ nhận tiền</h2>
            {d.current ? (
              <dl className="mt-2">
                <Row label="Chủ thể" value={d.current.account_holder} />
                <Row label="Tài khoản" value={d.current.account_masked} />
                <Row label="Phiên bản" value={`v${d.current.profile_version}${me?.tenant.is_demo ? " · Minh họa" : ""}`} />
                <Row label="Xác minh thật" value={d.current.state === "verified" ? "Đã xác minh" : "Chưa thực hiện"} />
              </dl>
            ) : <p className="mt-3 text-[17px] text-muted">Chưa có hồ sơ nhận tiền.</p>}
            {d.current && d.current.state !== "verified" ? <div className="mt-5"><Tag tone="warning">Cần xác minh</Tag></div> : null}
            {d.verified && d.current && d.verified.id !== d.current.id ? <p className="mt-4 text-[15px] text-muted">Tài khoản đang dùng cho lệnh chi đã chốt: {d.verified.account_masked} (v{d.verified.profile_version}).</p> : null}
          </PortalCard>
          <div className="mt-6"><NoteBox tone="warning">Đổi tài khoản cần xác thực tăng cường và phê duyệt độc lập.</NoteBox></div>
          {form ? (
            <PortalCard className="mt-6">
              <h2 className="text-[20px] font-bold text-navy">Đề nghị tài khoản mới</h2>
              <div className="mt-4 space-y-4">
                <Field label="Ngân hàng" htmlFor="pf-bank"><Input id="pf-bank" className="h-12 text-base" value={bank} onChange={(e) => setBank(e.target.value)} autoComplete="off" /></Field>
                <Field label="Tên người thụ hưởng" htmlFor="pf-holder"><Input id="pf-holder" className="h-12 text-base" value={holder} onChange={(e) => setHolder(e.target.value)} autoComplete="off" /></Field>
                <Field label="Số tài khoản" htmlFor="pf-number" hint="Chỉ gửi qua kết nối bảo mật; hệ thống mã hoá và chỉ hiện 4 số cuối." error={number && !/^\d{6,20}$/.test(digits) ? "Gồm 6-20 chữ số" : null}><Input id="pf-number" className="h-12 text-base" inputMode="numeric" autoComplete="off" value={number} onChange={(e) => setNumber(e.target.value)} /></Field>
              </div>
              <p className="mt-3 text-[15px] text-muted">{d.rules.cooldown_label}. Người đề nghị không tự duyệt.</p>
              <ActionError error={send.error} onReload={() => { send.setError(null); state.reload(); }} />
              <PortalPrimary onClick={() => setConfirm(true)} disabledReason={offline ?? (valid ? null : "Nhập đủ ngân hàng, tên người thụ hưởng và số tài khoản")}>Gửi đề nghị</PortalPrimary>
              <Button variant="ghost" className="mt-2 h-12 w-full" onClick={() => setForm(false)}>Huỷ</Button>
            </PortalCard>
          ) : (
            <PortalPrimary onClick={() => stepUp.ensure(() => { setHolder(d.current?.account_holder ?? ""); setForm(true); })} disabledReason={offline}>Đề nghị thay đổi</PortalPrimary>
          )}
          {d.history.length ? (
            <PortalCard className="mt-6">
              <h2 className="text-[20px] font-bold text-navy">Lịch sử</h2>
              <ul className="mt-2">
                {d.history.map((h) => (
                  <li key={h.id} className="border-b border-border py-3 text-[16px]">
                    <p className="font-semibold text-navy">v{h.profile_version} · {h.account_masked} · {h.state_label}</p>
                    <p className="text-[15px] text-muted">Đề nghị <TimeText iso={h.requested_at} />{h.verified_at ? <> · xác minh <TimeText iso={h.verified_at} /></> : null}</p>
                  </li>
                ))}
              </ul>
            </PortalCard>
          ) : null}
        </>
      )}
      <Modal open={confirm} onClose={() => setConfirm(false)} title="Xác nhận đề nghị" size="sm" footer={<div className="flex w-full flex-col gap-2"><Button variant="primary" className="h-12 w-full" loading={send.pending} onClick={() => send.run()} disabledReason={offline}>Gửi đề nghị</Button><Button className="h-12 w-full" onClick={() => setConfirm(false)}>Huỷ</Button></div>}>
        <dl className="text-[16px]">
          <Row label="Ngân hàng" value={bank} />
          <Row label="Người thụ hưởng" value={holder} />
          <Row label="Tài khoản" value={`•••• ${digits.slice(-4)}`} />
          <Row label="Phiên bản mới" value={`v${(d?.latest_profile_version ?? 0) + 1} · chờ xác minh`} />
        </dl>
      </Modal>
      {stepUp.dialog}
    </div>
  );
}
