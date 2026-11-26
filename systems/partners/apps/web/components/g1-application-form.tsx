"use client";
/**
 * M03 · Form "Thông tin đăng ký" (lập mới và sửa). Lưu bản nháp được khi còn thiếu trường; "Gửi thẩm định" kiểm ở máy chủ:
 * thiếu chấp thuận hoặc trường bắt buộc → 422 hiển thị cạnh trường, GIỮ bản nháp (không báo thành công giả). Mỗi lần lưu có nội dung
 * mới tạo revision bất biến; quyết định trên revision cũ bị từ chối (AC05). Liên hệ không bao giờ trả về trình duyệt (chỉ bản che).
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Save, Send } from "lucide-react";
import { Button, Checkbox, Field, Input, Select, Textarea, useToast } from "@taki/design-system";
import { PageHeader } from "@/components/page";
import { MemberPicker, MissingList, NoteBox, VersionConflict, type MemberLite } from "@/components/common";
import { DotItems, G1Card, type ApplicationDetail } from "@/components/g1-shared";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";

interface Program { id: string; code: string; name: string; state: string }

interface FormState {
  partner_type: string;
  applicant_name: string;
  contact: string;
  channel: string;
  program_id: string;
  reviewer: MemberLite | null;
  purpose: string;
  consent: boolean;
}

const LABELS: Record<string, string> = { partner_type: "Loại chủ thể", applicant_name: "Họ và tên", contact_ref: "Liên hệ", channel: "Kênh hoạt động", program_id: "Chương trình", consent_ref: "Xác nhận mục đích xử lý dữ liệu", reviewer_member_id: "Người phụ trách" };

function fromDetail(a: ApplicationDetail | null): FormState {
  return {
    partner_type: a?.partner_type ?? "collaborator",
    applicant_name: a?.applicant_name ?? "",
    contact: "",
    channel: a?.channel ?? "",
    program_id: a?.program?.id ?? "",
    reviewer: a?.reviewer ?? null,
    purpose: a?.purpose ?? "",
    consent: a?.consent ?? false
  };
}

export function ApplicationForm({ initial }: { initial: ApplicationDetail | null }) {
  const router = useRouter();
  const toast = useToast();
  const { can } = useSession();
  const refs = useApi<{ programs: Program[] }>("/reference");
  const programs = (refs.data?.programs ?? []).filter((p) => p.state !== "ended");
  const [form, setForm] = React.useState<FormState>(() => fromDetail(initial));
  const [saved, setSaved] = React.useState<{ id: string; code: string; revision: number; state: string; contact_masked: string | null; has_contact: boolean } | null>(initial ? { id: initial.id, code: initial.code, revision: initial.revision, state: initial.state, contact_masked: initial.contact_masked, has_contact: initial.has_contact } : null);
  const [dirty, setDirty] = React.useState(!initial);
  const [err, setErr] = React.useState<ApiError | null>(null);
  // Chọn mặc định chương trình đầu tiên đang hoạt động khi lập mới
  React.useEffect(() => {
    if (!initial && !form.program_id && programs.length) {
      const first = programs.find((p) => p.state === "active") ?? programs[0];
      setForm((f) => ({ ...f, program_id: first.id }));
    }
  }, [initial, form.program_id, programs]);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    setDirty(true);
  };
  const fe = err?.fieldErrors ?? {};
  const canCreate = can("application.create");
  const editable = !saved || ["draft", "submitted", "needs_info"].includes(saved.state);

  const body = () => {
    const b: Record<string, unknown> = {
      partner_type: form.partner_type,
      applicant_name: form.applicant_name.trim() || null,
      channel: form.channel.trim() || null,
      program_id: form.program_id || null,
      reviewer_member_id: form.reviewer?.id ?? null,
      purpose: form.purpose.trim() || null,
      consent: form.consent
    };
    if (form.contact.trim()) b.contact_ref = form.contact.trim();
    return b;
  };

  /** Lưu (POST lần đầu, PUT các lần sau). Trả bản đã lưu hoặc ném lỗi. */
  const persist = async (key: string) => {
    setErr(null);
    if (saved && !dirty) return saved;
    try {
      const r = saved
        ? await api.put<{ revision: number; changed: boolean; application: ApplicationDetail }>(`/partner-applications/${saved.code}`, { ...body(), expected_revision: saved.revision }, key)
        : await api.post<{ application: ApplicationDetail }>("/partner-applications", body(), key);
      const a = r.data.application;
      const next = { id: a.id, code: a.code, revision: a.revision, state: a.state, contact_masked: a.contact_masked, has_contact: a.has_contact };
      setSaved(next);
      setDirty(false);
      setForm((f) => ({ ...f, contact: "" }));
      if (!saved) window.history.replaceState(window.history.state, "", `/applications/${a.code}/edit`);
      return next;
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  };

  const save = useAction(async (key: string) => {
    const s = await persist(key);
    toast.push({ tone: "success", title: `Đã lưu bản nháp ${s.code}`, detail: `Revision ${s.revision}. Bản nháp chưa kích hoạt hợp tác.` });
  }, { silent: true });

  const submit = useAction(async (key: string) => {
    const s = await persist(`${key}-save`);
    try {
      const r = await api.post<{ state: string; revision: number }>(`/partner-applications/${s.code}/submit`, { expected_revision: s.revision }, key);
      toast.push({ tone: "success", title: `Đã gửi thẩm định ${s.code}`, detail: `Revision ${r.data.revision} chờ người phụ trách xem xét` });
      router.push(`/applications/${s.code}`);
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });

  // Kiểm tra trước khi gửi (hiển thị theo dữ liệu đang nhập; máy chủ kiểm lại khi gửi)
  const missing = [
    !form.partner_type && "Loại chủ thể",
    !form.applicant_name.trim() && "Họ và tên",
    !form.contact.trim() && !saved?.has_contact && "Liên hệ",
    !form.channel.trim() && "Kênh hoạt động",
    !form.program_id && "Chương trình"
  ].filter(Boolean) as string[];
  const reviewerRole = "channel_manager";
  const blockedReason = !canCreate ? "Bạn không có quyền lập hồ sơ đăng ký" : !editable ? `Hồ sơ đã ${saved?.state === "approved" ? "được duyệt" : "kết thúc"}; không sửa được` : null;

  return (
    <div>
      <PageHeader
        code="M03"
        title="Hồ sơ đăng ký hợp tác"
        subtitle="Thông tin · Theo phạm vi được cấp"
        breadcrumb={[{ href: "/applications", label: "Hồ sơ đăng ký" }, { href: saved ? `/applications/${saved.code}/edit` : "/applications/new", label: saved ? `${saved.code} · Revision ${saved.revision}` : "Hồ sơ mới" }]}
        actions={<Button variant="primary" size="lg" className="w-full sm:w-auto" icon={<Save className="h-4 w-4" />} loading={save.pending} disabledReason={blockedReason ?? (saved && !dirty ? "Chưa có thay đổi để lưu" : null)} onClick={() => save.run()}>Lưu bản nháp</Button>}
      />
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <G1Card title="Thông tin đăng ký" className="lg:col-span-2">
          {saved?.state === "submitted" ? <div className="mb-4"><NoteBox tone="warning">Hồ sơ đang chờ thẩm định. Lưu thay đổi sẽ tạo revision mới; người thẩm định phải tải lại và xem bản mới trước khi quyết định.</NoteBox></div> : null}
          <form className="grid grid-cols-1 gap-x-5 gap-y-4 md:grid-cols-2" onSubmit={(e) => { e.preventDefault(); save.run(); }}>
            <Field label="Loại chủ thể" htmlFor="ap-type" required error={fe.partner_type}>
              <Select id="ap-type" className="h-11 text-[15px]" value={form.partner_type} onChange={(e) => set("partner_type", e.target.value)} disabled={!editable}>
                <option value="collaborator">Cộng tác viên</option>
                <option value="affiliate">Affiliate</option>
                <option value="company">Đối tác doanh nghiệp</option>
              </Select>
            </Field>
            <Field label="Họ và tên" htmlFor="ap-name" required error={fe.applicant_name}>
              <Input id="ap-name" className="h-11 text-[15px]" placeholder="Chưa nhập" value={form.applicant_name} onChange={(e) => set("applicant_name", e.target.value)} invalid={Boolean(fe.applicant_name)} disabled={!editable} />
            </Field>
            <Field label="Liên hệ" htmlFor="ap-contact" required error={fe.contact_ref} hint={saved?.has_contact ? `Đã lưu ${saved.contact_masked ?? "bản che"}. Để trống nếu giữ nguyên.` : "Số điện thoại hoặc email; chỉ lưu bản che và mã băm"}>
              <Input id="ap-contact" className="h-11 text-[15px]" placeholder={saved?.contact_masked ?? "Chưa nhập"} autoComplete="off" value={form.contact} onChange={(e) => set("contact", e.target.value)} invalid={Boolean(fe.contact_ref)} disabled={!editable} />
            </Field>
            <Field label="Kênh hoạt động" htmlFor="ap-channel" required error={fe.channel}>
              <Input id="ap-channel" className="h-11 text-[15px]" placeholder="Website / mạng xã hội" value={form.channel} onChange={(e) => set("channel", e.target.value)} invalid={Boolean(fe.channel)} disabled={!editable} />
            </Field>
            <Field label="Chương trình" htmlFor="ap-program" required error={fe.program_id}>
              <Select id="ap-program" className="h-11 text-[15px]" value={form.program_id} onChange={(e) => set("program_id", e.target.value)} invalid={Boolean(fe.program_id)} disabled={!editable}>
                <option value="">Chọn chương trình</option>
                {programs.map((p) => <option key={p.id} value={p.id}>{p.code}{p.state !== "active" ? " (chưa hoạt động)" : ""}</option>)}
              </Select>
            </Field>
            <Field label="Người phụ trách" htmlFor="ap-reviewer" error={fe.reviewer_member_id} hint={form.reviewer ? undefined : "Chưa phân công: hồ sơ vào hàng chờ chung của quản lý kênh"}>
              <MemberPicker id="ap-reviewer" value={form.reviewer} onChange={(v) => set("reviewer", v)} role={reviewerRole} label="Người phụ trách" placeholder="Chưa phân công" invalid={Boolean(fe.reviewer_member_id)} />
            </Field>
            <Field label="Nội dung bổ sung" htmlFor="ap-purpose" className="md:col-span-2">
              <Textarea id="ap-purpose" rows={4} className="text-[15px]" placeholder="Nhập thông tin và nguồn để người phụ trách kiểm tra." value={form.purpose} onChange={(e) => set("purpose", e.target.value)} disabled={!editable} />
            </Field>
            <div className="md:col-span-2">
              <Checkbox label="Xác nhận thông tin và mục đích xử lý dữ liệu" checked={form.consent} onChange={(v) => set("consent", v)} disabled={!editable} description={fe.consent_ref ? <span className="font-medium text-danger">{fe.consent_ref}</span> : "Bắt buộc trước khi gửi thẩm định; lưu thời điểm và người xác nhận làm bằng chứng"} />
            </div>
          </form>
          {err ? (
            err.status === 409 ? (
              <div className="mt-4"><VersionConflict onReload={() => window.location.reload()} message={err.message} /></div>
            ) : Object.keys(fe).length ? (
              <div className="mt-4"><MissingList title={err.message} items={Object.entries(fe).map(([k, v]) => ({ key: k, label: LABELS[k] ?? k, detail: v }))} /></div>
            ) : (
              <div className="mt-4"><NoteBox tone="warning">{err.message}{err.code ? ` (mã ${err.code})` : ""}</NoteBox></div>
            )
          ) : null}
        </G1Card>

        <G1Card title="Kiểm tra trước khi gửi">
          <DotItems items={[
            { key: "req", title: "Thông tin bắt buộc", detail: missing.length ? `Còn trường chưa hoàn thiện: ${missing.join(", ")}` : "Đã nhập đủ trường bắt buộc", tone: missing.length ? "warning" : "success" },
            { key: "consent", title: "Quyền liên hệ", detail: form.consent ? "Đã xác nhận mục đích xử lý dữ liệu" : "Chưa xác nhận", tone: form.consent ? "success" : "warning" },
            { key: "src", title: "Bằng chứng nguồn", detail: "Cần kiểm tra trước tiếp nhận (máy chủ đối chiếu trùng liên hệ, kênh, chủ thể khi gửi; kết quả chỉ là tín hiệu)", tone: "info" }
          ]} />
          <div className="mt-6 space-y-3">
            <NoteBox tone="warning">Lưu nháp để hoàn thiện. Chưa kích hoạt hợp tác hoặc tạo lead được chấp nhận.</NoteBox>
            <Button className="w-full" icon={<Send className="h-4 w-4" />} loading={submit.pending} disabledReason={blockedReason ?? (saved && !["draft", "needs_info"].includes(saved.state) ? "Hồ sơ đã được gửi thẩm định" : null)} onClick={() => submit.run()}>Gửi thẩm định</Button>
            {saved ? <p className="text-center text-sm"><Link href={`/applications/${saved.code}`} className="text-primary hover:underline">Xem hồ sơ thẩm định {saved.code}</Link></p> : null}
          </div>
        </G1Card>
      </div>
    </div>
  );
}
