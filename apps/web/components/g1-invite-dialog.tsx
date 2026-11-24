"use client";
/**
 * Hộp "Mời đối tác" (M02): mời đối tác hiện có vào chương trình khác hoặc tạo đối tác mới ở trạng thái Chờ kích hoạt.
 * Lời mời tạo membership "Đã mời", CHƯA hoạt động: cần đối tác chấp thuận điều khoản đúng phiên bản rồi kích hoạt.
 */
import * as React from "react";
import { Button, Field, Input, Modal, Select, Textarea, useToast } from "@taki/design-system";
import { MemberPicker, MissingList, NoteBox, type MemberLite } from "@/components/common";
import { api, useAction, type ApiError } from "@/lib/api";

interface Props {
  open: boolean;
  onClose: () => void;
  onDone: (r: { partner: { code: string }; membership: { code: string } }) => void;
  partners: { id: string; code: string; name: string; programs: string[] }[];
  programs: { id: string; code: string; name: string; state: string }[];
  presetPartner?: string | null;
}

export function InviteDialog({ open, onClose, onDone, partners, programs, presetPartner }: Props) {
  const toast = useToast();
  const [mode, setMode] = React.useState<"existing" | "new">(presetPartner ? "existing" : "existing");
  const [partnerId, setPartnerId] = React.useState<string>(presetPartner ?? "");
  const [name, setName] = React.useState("");
  const [kind, setKind] = React.useState("collaborator");
  const [contact, setContact] = React.useState("");
  const [program, setProgram] = React.useState("");
  const [owner, setOwner] = React.useState<MemberLite | null>(null);
  const [note, setNote] = React.useState("");
  const [err, setErr] = React.useState<ApiError | null>(null);
  React.useEffect(() => {
    if (open) {
      setErr(null);
      setPartnerId(presetPartner ?? "");
      setMode(presetPartner ? "existing" : partners.length ? "existing" : "new");
    }
  }, [open, presetPartner, partners.length]);
  const selected = partners.find((p) => p.id === partnerId || p.code === partnerId);
  const programOptions = programs.filter((p) => p.state !== "ended");
  const already = selected && program ? selected.programs.includes(programs.find((p) => p.id === program)?.code ?? "") : false;
  const blocked = !program ? "Chọn chương trình" : mode === "existing" && !selected ? "Chọn đối tác" : mode === "new" && name.trim().length < 2 ? "Nhập tên đối tác" : already ? "Đối tác đã có membership trong chương trình này" : null;
  const act = useAction(async (key: string) => {
    setErr(null);
    const body: Record<string, unknown> = { program_id: program };
    if (mode === "existing") body.partner_id = selected!.id;
    else {
      body.name = name.trim();
      body.kind = kind;
      if (contact.trim()) body.contact_ref = contact.trim();
    }
    if (owner) body.owner_member_id = owner.id;
    if (note.trim()) body.note = note.trim();
    try {
      const r = await api.post<{ partner: { code: string }; membership: { code: string } }>("/partners/invite", body, key);
      toast.push({ tone: "success", title: `Đã mời ${r.data.partner.code}`, detail: `Membership ${r.data.membership.code} ở trạng thái Đã mời, chưa hoạt động` });
      onDone(r.data);
      onClose();
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });
  const fe = err?.fieldErrors ?? {};
  return (
    <Modal open={open} onClose={onClose} title="Mời đối tác" size="md" footer={
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={act.pending} disabledReason={blocked} onClick={() => act.run()}>Gửi lời mời</Button>
      </div>
    }>
      <div className="space-y-4">
        <div role="radiogroup" aria-label="Loại lời mời" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {([["existing", "Đối tác hiện có"], ["new", "Đối tác mới"]] as const).map(([k, l]) => (
            <label key={k} className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 ${mode === k ? "border-primary bg-primary-soft" : "border-border-strong"}`}>
              <input type="radio" name="invite-mode" checked={mode === k} onChange={() => setMode(k)} className="accent-[var(--color-primary)]" />
              <span className="text-sm font-semibold text-navy">{l}</span>
            </label>
          ))}
        </div>
        {mode === "existing" ? (
          <Field label="Đối tác" htmlFor="inv-partner" required error={fe.partner_id}>
            <Select id="inv-partner" value={selected?.id ?? ""} onChange={(e) => setPartnerId(e.target.value)}>
              <option value="">Chọn đối tác trong phạm vi</option>
              {partners.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
            </Select>
          </Field>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Tên đối tác" htmlFor="inv-name" required error={fe.name}>
              <Input id="inv-name" value={name} onChange={(e) => setName(e.target.value)} invalid={Boolean(fe.name)} />
            </Field>
            <Field label="Loại đối tác" htmlFor="inv-kind" required error={fe.kind}>
              <Select id="inv-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
                <option value="collaborator">Cộng tác viên</option>
                <option value="affiliate">Affiliate</option>
                <option value="company">Đối tác doanh nghiệp</option>
              </Select>
            </Field>
            <Field label="Liên hệ (tuỳ chọn)" htmlFor="inv-contact" hint="Chỉ lưu bản che và mã băm để kiểm tra trùng" error={fe.contact_ref} className="sm:col-span-2">
              <Input id="inv-contact" value={contact} onChange={(e) => setContact(e.target.value)} autoComplete="off" invalid={Boolean(fe.contact_ref)} />
            </Field>
          </div>
        )}
        <Field label="Chương trình" htmlFor="inv-program" required error={fe.program_id}>
          <Select id="inv-program" value={program} onChange={(e) => setProgram(e.target.value)}>
            <option value="">Chọn chương trình</option>
            {programOptions.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}{p.state !== "active" ? " (chưa hoạt động)" : ""}</option>)}
          </Select>
        </Field>
        <Field label="Người phụ trách" htmlFor="inv-owner" hint="Mặc định là bạn">
          <MemberPicker id="inv-owner" value={owner} onChange={setOwner} role="channel_manager" label="Người phụ trách" />
        </Field>
        <Field label="Ghi chú lời mời" htmlFor="inv-note">
          <Textarea id="inv-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {err ? (Object.keys(fe).length ? <MissingList title={err.message} items={Object.values(fe).map((v) => ({ label: v }))} /> : <NoteBox tone="warning">{err.message}{err.code ? ` (mã ${err.code})` : ""}</NoteBox>) : null}
        <NoteBox>Lời mời chưa kích hoạt hợp tác. Đối tác cần chấp thuận đúng phiên bản điều khoản của chương trình, sau đó người quản lý kích hoạt membership.</NoteBox>
      </div>
    </Modal>
  );
}
