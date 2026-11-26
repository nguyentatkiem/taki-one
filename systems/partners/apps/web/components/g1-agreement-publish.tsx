"use client";
/**
 * Phát hành phiên bản thoả thuận mới (M06). Thay đổi trọng yếu → mọi membership còn hiệu lực phải chấp thuận lại;
 * hệ thống KHÔNG ghi là đã chấp thuận. Xác nhận hiển thị phạm vi (phiên bản, số membership bị ảnh hưởng) + lý do bắt buộc.
 */
import * as React from "react";
import { Button, Checkbox, Field, Input, Modal, Textarea, useToast } from "@taki/design-system";
import { MissingList, NoteBox, VersionConflict } from "@/components/common";
import type { AgreementDetail } from "@/components/g1-shared";
import { api, useAction, type ApiError } from "@/lib/api";

export function AgreementPublishDialog({ open, onClose, d, onDone }: { open: boolean; onClose: () => void; d: AgreementDetail; onDone: (version: number) => void }) {
  const toast = useToast();
  const latest = d.versions[0]?.version ?? d.current.version;
  const [title, setTitle] = React.useState(d.current.title);
  const [body, setBody] = React.useState(d.current.body);
  const [material, setMaterial] = React.useState(true);
  const [reason, setReason] = React.useState("");
  const [err, setErr] = React.useState<ApiError | null>(null);
  React.useEffect(() => {
    if (open) {
      setTitle(d.current.title);
      setBody(d.current.body);
      setMaterial(true);
      setReason("");
      setErr(null);
    }
  }, [open, d.current.title, d.current.body]);
  const live = d.memberships.filter((m) => ["invited", "pending", "active", "suspended"].includes(m.state));
  const act = useAction(async (key: string) => {
    setErr(null);
    try {
      const r = await api.post<{ version: number; memberships_requiring_acceptance: string[] }>(`/agreements/${d.code}/versions`, { expected_version: latest, title: title.trim(), body: body.trim(), material_change: material, reason: reason.trim() }, key);
      toast.push({ tone: "success", title: `Đã phát hành ${d.code} v${r.data.version}`, detail: material ? `${r.data.memberships_requiring_acceptance.length} membership cần chấp thuận lại trước khi tạo hoạt động mới` : "Thay đổi không trọng yếu: không yêu cầu chấp thuận lại" });
      onDone(r.data.version);
      onClose();
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });
  const unchanged = body.trim() === d.current.body.trim();
  const blocked = body.trim().length < 20 ? "Nội dung điều khoản tối thiểu 20 ký tự" : unchanged ? "Nội dung chưa thay đổi so với phiên bản hiện hành" : reason.trim().length < 5 ? "Cần ghi lý do tối thiểu 5 ký tự" : null;
  const fe = err?.fieldErrors ?? {};
  return (
    <Modal open={open} onClose={onClose} title={`Phát hành ${d.code} v${latest + 1}`} size="lg" footer={
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={act.pending} disabledReason={blocked} onClick={() => act.run()}>Phát hành phiên bản</Button>
      </div>
    }>
      <div className="space-y-4">
        <Field label="Tiêu đề" htmlFor="agr-title" error={fe.title}>
          <Input id="agr-title" value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label="Nội dung điều khoản" htmlFor="agr-body" required hint="Mỗi mục cách nhau một dòng trống; dòng đầu của mục là tiêu đề" error={fe.body}>
          <Textarea id="agr-body" rows={10} value={body} onChange={(e) => setBody(e.target.value)} invalid={Boolean(fe.body)} />
        </Field>
        <Checkbox label="Thay đổi trọng yếu" checked={material} onChange={setMaterial} description={`Yêu cầu ${live.length} membership còn hiệu lực trong phạm vi chấp thuận lại v${latest + 1}; tới lúc đó tạo link, lead mới bị chặn`} />
        <Field label="Lý do thay đổi" htmlFor="agr-reason" required error={fe.reason}>
          <Textarea id="agr-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {err ? err.status === 409 ? <VersionConflict onReload={() => window.location.reload()} message={err.message} /> : Object.keys(fe).length ? <MissingList title={err.message} items={Object.values(fe).map((v) => ({ label: v }))} /> : <NoteBox tone="warning">{err.message}</NoteBox> : null}
        <NoteBox tone="warning">Phiên bản mới có hiệu lực ngay khi phát hành. Bản mẫu không phải hợp đồng đã ký; bằng chứng ký thật lấy từ App 05 khi kết nối.</NoteBox>
      </div>
    </Modal>
  );
}
