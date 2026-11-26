"use client";
/**
 * M13 Thiết lập luồng ký: người ký, thứ tự, phương thức (phân biệt chấp thuận điện tử / ký điện tử / ký số), vai trò, thời hạn,
 * tài liệu + hash bản đã khoá; trạng thái kết nối ký. Chỉ dùng bản ĐÃ DUYỆT; người ký phải được xác minh thẩm quyền + kênh.
 * Không khẳng định OTP hay ảnh chữ ký đủ giá trị pháp lý. "Tạo yêu cầu ký" xem trước đúng tài liệu/hash/người ký (RiskConfirm).
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FileSignature, ShieldCheck } from "lucide-react";
import { Button, Checkbox, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { HashText, NoteBox, RiskConfirm } from "@/components/common";
import { ActionError, ContractNav, ControlledDoc, ItemTable, Panel, roleLabel, useContractId, type EnvelopeOut, type SignerCandidate, type SigningView } from "@/components/g2-shared";
import { api, useAction, useApi } from "@/lib/api";
import { dmy } from "@/lib/format";
import { useRealtime } from "@/lib/realtime";


function addDays(iso: string, n: number) {
  const d = new Date(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export default function SigningSetupPage() {
  const id = useContractId();
  const router = useRouter();
  const toast = useToast();
  const state = useApi<SigningView>(`/contracts/${encodeURIComponent(id)}/signing`);
  useRealtime(["contract.updated", "signature.updated", "resync"], () => state.reload());
  const [seller, setSeller] = React.useState("");
  const [buyer, setBuyer] = React.useState("");
  const [buyerFirst, setBuyerFirst] = React.useState(false);
  const [method, setMethod] = React.useState("e_signature");
  const [deadline, setDeadline] = React.useState("");
  const [confirm, setConfirm] = React.useState(false);
  const [verify, setVerify] = React.useState<SignerCandidate | null>(null);
  const [vf, setVf] = React.useState({ authority_ref: "", channel: "email", channel_verified: true, note: "" });

  React.useEffect(() => {
    const d = state.data;
    if (!d) return;
    if (!seller) setSeller(d.signer_candidates.find((x) => x.party_role === "seller" && x.authority_verified)?.member_id ?? "");
    if (!buyer) {
      const rep = d.current?.content.parties.find((p) => p.role === "buyer")?.representative;
      setBuyer(d.signer_candidates.find((x) => x.party_role === "buyer" && x.name === rep)?.contact_id ?? d.signer_candidates.find((x) => x.party_role === "buyer")?.contact_id ?? "");
    }
    if (!deadline) setDeadline(addDays(state.meta?.as_of ?? new Date().toISOString(), 3));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.data]);

  const create = useAction(async (key: string, d: SigningView) =>
    api.post<{ envelope: EnvelopeOut; outcome: string; message: string }>("/signature-envelopes", {
      contract_version_id: d.signing_version!.id,
      content_hash: d.signing_version!.content_hash,
      method,
      deadline,
      sequential: true,
      signers: buyerFirst ? [{ party_role: "buyer", contact_id: buyer, seq: 1 }, { party_role: "seller", member_id: seller, seq: 2 }] : [{ party_role: "seller", member_id: seller, seq: 1 }, { party_role: "buyer", contact_id: buyer, seq: 2 }]
    }, key)
  );
  const doVerify = useAction(async (key: string, cid: string, c: SignerCandidate) => api.post(`/contracts/${cid}/signers/verify`, { party_role: c.party_role, ...(c.contact_id ? { contact_id: c.contact_id } : { member_id: c.member_id }), authority_ref: vf.authority_ref, channel: vf.channel, channel_verified: vf.channel_verified, ...(vf.note.trim() ? { note: vf.note.trim() } : {}) }, key));

  return (
    <ApiState state={state}>
      {(d) => {
        const c = d.contract;
        const sv = d.signing_version;
        const sellerC = d.signer_candidates.find((x) => x.member_id === seller) ?? null;
        const buyerC = d.signer_candidates.find((x) => x.contact_id === buyer) ?? null;
        const steps = buyerFirst ? [buyerC, sellerC] : [sellerC, buyerC];
        const doc = sv ? d.documents.find((x) => x.object_id === sv.id && x.kind === "contract_render") ?? null : null;
        const methodInfo = d.methods.find((m) => m.key === method);
        const ready = Boolean(sv && sv.status === "approved" && sv.is_current && sellerC?.authority_verified && buyerC?.authority_verified && sellerC.channel_ok && buyerC.channel_ok && methodInfo?.supported && deadline);
        const reason = !d.can.send ? d.can.send_reason : !sellerC || !buyerC ? "Chọn đủ người ký hai bên" : !sellerC.authority_verified || !buyerC.authority_verified ? "Người ký chưa được xác minh thẩm quyền" : !sellerC.channel_ok || !buyerC.channel_ok ? "Người ký chưa có kênh liên hệ" : !methodInfo?.supported ? methodInfo?.unsupported_reason ?? "Phương thức chưa hỗ trợ" : !deadline ? "Chọn thời hạn ký" : null;
        const statusCell = (s: SignerCandidate | null) =>
          !s ? <span className="text-danger">Chưa chọn</span> : (
            <span className="flex flex-wrap items-center gap-2">
              <StatusBadge tone={s.authority_verified ? "success" : "warning"}>{s.authority_verified ? "Đã xác minh" : "Cần xác minh"}</StatusBadge>
              {!s.authority_verified && d.can.verify_signer ? <Button size="sm" icon={<ShieldCheck className="h-4 w-4" />} onClick={() => { setVf({ authority_ref: "", channel: "email", channel_verified: true, note: "" }); setVerify(s); }}>Xác minh</Button> : null}
            </span>
          );
        return (
          <>
            <PageHeader
              code="M13"
              title="Thiết lập luồng ký"
              subtitle="Người ký · Phạm vi được cấp quyền"
              breadcrumb={[{ href: "/contracts", label: "Hợp đồng" }, { href: `/contracts/${c.id}`, label: c.code }, { href: `/contracts/${c.id}/signing/setup`, label: "Thiết lập ký" }]}
              actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[280px]" icon={<FileSignature className="h-4 w-4" />} disabledReason={ready ? null : reason} onClick={() => setConfirm(true)}>Tạo yêu cầu ký</Button>}
            />
            <ContractNav id={c.id} />
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            {d.active_envelope ? (
              <Notice tone="info" title={`Đã có yêu cầu ký đang chạy (${d.active_envelope.status_label})`} className="mt-3">
                Không gửi hai bộ ký song song. <Link className="font-semibold text-primary" href={`/contracts/${c.id}/signing`}>Theo dõi ký và bằng chứng</Link>
              </Notice>
            ) : null}
            {!d.active_envelope && (!sv || sv.status !== "approved" || !sv.is_current) ? (
              <Notice tone="warning" title="Chỉ gửi ký bản đã được duyệt" className="mt-3">
                {sv ? `Bản v${sv.version} đang ${sv.status_label?.toLowerCase()}. ` : "Chưa có phiên bản được duyệt. "}
                <Link className="font-semibold text-primary" href={`/contracts/${c.id}/editor`}>Mở bản soạn</Link>
              </Notice>
            ) : null}
            <div className="mt-4 grid grid-cols-1 gap-5 lg:grid-cols-[1fr_440px]">
              <div className="min-w-0 space-y-5">
                <Panel title={`Luồng ký ${c.code}`}>
                  <ItemTable
                    head={["Hạng mục", "Nội dung", "Trạng thái"]}
                    caption="Các bước ký, tài liệu và kết nối"
                    rows={[
                      ...steps.map((s, i) => ({ key: `step${i}`, a: `Bước ${i + 1}`, b: s ? <span>{roleLabel(s.party_role)}<span className="block text-xs text-muted">{s.name}{s.title ? ` · ${s.title}` : ""} · {s.email_masked ?? "chưa có email"}</span></span> : <span className="text-muted">{i === 0 ? (buyerFirst ? "Đại diện bên mua" : "Đại diện bên bán") : buyerFirst ? "Đại diện bên bán" : "Đại diện bên mua"}</span>, c: statusCell(s) })),
                      { key: "doc", a: "Tài liệu", b: sv ? `${c.code} v${sv.version}` : "Chưa có bản duyệt", c: sv?.hash_locked ? <StatusBadge tone="info">Đã khoá nội dung</StatusBadge> : <StatusBadge tone="warning">Chưa khoá</StatusBadge> },
                      { key: "conn", a: "Kết nối ký", b: d.integration.sandbox_enabled && d.integration.status !== "connected" ? "Môi trường demo" : d.integration.provider_name ?? "Chưa cấu hình", c: <span className="text-sm">{d.integration.status === "connected" ? "Đã kết nối" : "Chưa kết nối thật"}<span className="block text-xs text-muted">{d.integration.note}</span></span> }
                    ]}
                  />
                </Panel>
                <Panel title="Người ký, phương thức, thời hạn">
                  <div className="grid gap-4 md:grid-cols-2">
                    <Field label="Đại diện bên bán" htmlFor="sig-seller" error={sellerC && !sellerC.authority_verified ? "Cần xác minh thẩm quyền" : null}>
                      <Select id="sig-seller" className="text-base md:text-sm" value={seller} onChange={(e) => setSeller(e.target.value)}>
                        <option value="">Chọn người ký bên bán</option>
                        {d.signer_candidates.filter((x) => x.party_role === "seller").map((x) => <option key={x.member_id!} value={x.member_id!}>{x.name}{x.title ? ` · ${x.title}` : ""}{x.authority_verified ? "" : " (cần xác minh)"}</option>)}
                      </Select>
                    </Field>
                    <Field label="Đại diện bên mua" htmlFor="sig-buyer" error={buyerC && !buyerC.authority_verified ? "Cần xác minh thẩm quyền" : null} hint={buyerC?.authority_verified ? `Căn cứ: ${buyerC.authority_ref ?? "đã xác minh"}` : undefined}>
                      <Select id="sig-buyer" className="text-base md:text-sm" value={buyer} onChange={(e) => setBuyer(e.target.value)}>
                        <option value="">Chọn người ký bên mua</option>
                        {d.signer_candidates.filter((x) => x.party_role === "buyer").map((x) => <option key={x.contact_id!} value={x.contact_id!}>{x.name}{x.title ? ` · ${x.title}` : ""}{x.authority_verified ? "" : " (cần xác minh)"}</option>)}
                      </Select>
                    </Field>
                    <div className="md:col-span-2"><Checkbox checked={buyerFirst} onChange={setBuyerFirst} label="Bên mua ký trước (mặc định bên bán ký trước)" /></div>
                    <Field label="Thời hạn ký" htmlFor="sig-deadline" required>
                      <Input id="sig-deadline" type="date" className="text-base md:text-sm" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
                    </Field>
                  </div>
                  <fieldset className="mt-5">
                    <legend className="mb-2 text-sm font-semibold text-navy">Phương thức ký</legend>
                    <div className="grid gap-2 md:grid-cols-2">
                      {d.methods.map((m) => (
                        <label key={m.key} className={cn("flex min-h-[44px] cursor-pointer gap-3 rounded-lg border p-3", method === m.key ? "border-primary bg-primary-soft/50" : "border-border", !m.supported && "cursor-not-allowed opacity-60")}>
                          <input type="radio" name="sign-method" value={m.key} checked={method === m.key} disabled={!m.supported} onChange={() => setMethod(m.key)} className="mt-1 h-4 w-4 accent-[var(--color-primary)]" />
                          <span>
                            <span className="block font-semibold text-navy">{m.label}{!m.supported ? <span className="ml-1 text-xs font-normal text-muted">· {m.unsupported_reason}</span> : null}</span>
                            <span className="block text-xs text-muted">{m.description}</span>
                          </span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  <div className="mt-4"><NoteBox tone="warning">OTP hoặc ảnh chữ ký không mặc định là chữ ký số và không tự đáp ứng mọi yêu cầu ký. Phương thức theo chính sách pháp lý đã duyệt của doanh nghiệp.</NoteBox></div>
                  <div className="mt-3"><ActionError error={create.error} onReload={state.reload} /></div>
                </Panel>
              </div>
              <Panel title="Tài liệu và bằng chứng">
                <ControlledDoc code={c.code} version={sv?.version} hash={sv?.content_hash} documentHash={sv?.document_hash} locked={Boolean(sv?.hash_locked)} doc={doc} />
                <div className="mt-4"><NoteBox>Xác minh người đại diện, phương thức ký và thông tin liên hệ trước khi gửi tài liệu.</NoteBox></div>
                <p className="mt-3 text-xs text-muted">{d.integration.label}. Yêu cầu ký trong bản này là mô phỏng: không gửi khách thật, không có giá trị pháp lý.</p>
              </Panel>
            </div>

            <RiskConfirm
              open={confirm}
              onClose={() => setConfirm(false)}
              title="Tạo yêu cầu ký"
              confirmLabel="Tạo yêu cầu ký"
              loading={create.pending}
              items={[
                { label: "Tài liệu", value: sv ? `${c.code} v${sv.version} (đã duyệt)` : "" },
                { label: "Hash nội dung", value: <HashText hash={sv?.content_hash} label="" /> },
                { label: "Người ký", value: <span>{steps.map((s, i) => <span key={i} className="block">Bước {i + 1}: {s ? `${s.name} (${roleLabel(s.party_role)}) · ${s.email_masked ?? ""}` : "chưa chọn"}</span>)}</span> },
                { label: "Phương thức", value: methodInfo?.label ?? method },
                { label: "Thời hạn", value: dmy(deadline) },
                { label: "Môi trường", value: d.integration.label }
              ]}
              note={<NoteBox>Nếu nhà cung cấp không phản hồi kịp, yêu cầu ở trạng thái Chưa rõ: hệ thống tra soát theo mã yêu cầu trước khi gửi lại, không tạo bộ ký thứ hai.</NoteBox>}
              onConfirm={async () => {
                const r = await create.run(d);
                setConfirm(false);
                if (r) {
                  toast.push({ tone: r.data.outcome === "ok" ? "success" : "warning", title: r.data.message });
                  router.push(`/contracts/${c.id}/signing`);
                }
              }}
            />

            <Modal open={Boolean(verify)} onClose={() => setVerify(null)} title={`Xác minh thẩm quyền · ${verify?.name ?? ""}`} size="md" footer={
              <div className="flex justify-end gap-2">
                <Button onClick={() => setVerify(null)}>Huỷ</Button>
                <Button variant="primary" loading={doVerify.pending} disabledReason={vf.authority_ref.trim().length < 5 ? "Ghi căn cứ thẩm quyền (tối thiểu 5 ký tự)" : null} onClick={async () => { if (!verify) return; const r = await doVerify.run(c.id, verify); if (r) { toast.push({ tone: "success", title: `Đã xác minh ${verify.name}` }); setVerify(null); state.reload(); } }}>Ghi nhận xác minh</Button>
              </div>
            }>
              <div className="space-y-4">
                <p className="text-sm text-muted">{verify ? `${roleLabel(verify.party_role)} · ${verify.title ?? ""} · ${verify.email_masked ?? "chưa có email"}` : ""}</p>
                <Field label="Căn cứ thẩm quyền" htmlFor="vf-ref" required hint="Ví dụ: Giấy uỷ quyền số..., Điều lệ, Quyết định bổ nhiệm">
                  <Input id="vf-ref" value={vf.authority_ref} onChange={(e) => setVf({ ...vf, authority_ref: e.target.value })} />
                </Field>
                <Field label="Kênh liên hệ đã xác minh" htmlFor="vf-ch">
                  <Select id="vf-ch" value={vf.channel} onChange={(e) => setVf({ ...vf, channel: e.target.value })}>
                    <option value="email">Email đã đăng ký</option>
                    <option value="phone">Gọi lại số đã đăng ký</option>
                    <option value="in_person">Gặp trực tiếp</option>
                  </Select>
                </Field>
                <Checkbox checked={vf.channel_verified} onChange={(v) => setVf({ ...vf, channel_verified: v })} label="Đã xác nhận qua kênh độc lập với người đề nghị" />
                <Field label="Ghi chú" htmlFor="vf-note"><Textarea id="vf-note" rows={2} value={vf.note} onChange={(e) => setVf({ ...vf, note: e.target.value })} /></Field>
                <ActionError error={doVerify.error} />
              </div>
            </Modal>
          </>
        );
      }}
    </ApiState>
  );
}
