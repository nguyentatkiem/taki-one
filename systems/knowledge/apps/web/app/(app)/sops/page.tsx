"use client";
/**
 * M18 Thư viện SOP: quy trình, vai trò, phiên bản, trigger, kết quả theo quyền (bản nháp/chờ duyệt chỉ hiện cho người biên soạn/duyệt).
 * "Tạo SOP từ mẫu" tạo tài liệu SOP + bản nháp v1 (không phát hành). Bắt đầu lượt chạy chỉ trên bản hiện hành; lượt chạy ghim phiên bản.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ClipboardList, FilePlus2, Play } from "lucide-react";
import { Button, Card, EmptyState, Field, Input, Modal, Select, Textarea, useToast } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { DemoDataBadge, MissingList, NoteBox, PersonLabel, type MemberLite } from "@/components/common";
import { SopStateChip } from "@/components/g4-common";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy } from "@/lib/format";

interface SopItem {
  id: string;
  code: string;
  title: string;
  purpose: string;
  scope_label: string;
  version_label: string;
  state: string;
  state_label: string;
  state_note: string | null;
  trigger: string;
  trigger_label: string;
  roles: { key: string; label: string }[];
  step_count: number;
  outcomes: { key: string; label: string }[];
  owner: MemberLite | null;
  document: { id: string; code: string; title: string; classification: string };
  effective_from: string | null;
  valid: boolean;
  error_count: number;
  open_runs: number | null;
  is_demo: boolean;
}

interface SopList {
  items: SopItem[];
  facets: { states: { key: string; label: string }[]; scopes: string[]; owners: MemberLite[] };
  can_create: boolean;
}

function CreateSopModal({ open, onClose, templates }: { open: boolean; onClose: () => void; templates: SopItem[] }) {
  const toast = useToast();
  const router = useRouter();
  const ref = useApi<{ spaces: { id: string; code: string; name: string; default_classification: string }[] }>(open ? "/reference" : null);
  const [tpl, setTpl] = React.useState<"basic" | "copy">("basic");
  const [from, setFrom] = React.useState("");
  const [code, setCode] = React.useState("SOP-");
  const [title, setTitle] = React.useState("");
  const [purpose, setPurpose] = React.useState("");
  const [scope, setScope] = React.useState("");
  const [space, setSpace] = React.useState("");
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  React.useEffect(() => {
    if (open) {
      setTpl("basic"); setFrom(templates[0]?.id ?? ""); setCode("SOP-"); setTitle(""); setPurpose(""); setScope(""); setErrors({});
    }
  }, [open, templates]);
  React.useEffect(() => {
    if (!space && ref.data?.spaces.length) setSpace(ref.data.spaces[0].id);
  }, [ref.data, space]);
  const create = useAction(async (key: string) => api.post<{ id: string; document_code: string }>("/sops", { template: tpl, ...(tpl === "copy" ? { from_sop_id: from } : {}), code: code.trim(), title: title.trim(), purpose: purpose.trim(), scope_label: scope.trim(), space_id: space }, key), { silent: true });
  const submit = async () => {
    setErrors({});
    const r = await create.run();
    if (r) {
      toast.push({ tone: "success", title: `Đã tạo ${code.trim().toUpperCase()} v1 (bản nháp)`, detail: `Tài liệu ${r.data.document_code}; chưa gửi duyệt, chưa có hiệu lực` });
      onClose();
      router.push(`/sops/${r.data.id}/design`);
    }
  };
  React.useEffect(() => {
    if (create.error) setErrors(create.error.fieldErrors ?? {});
  }, [create.error]);
  const missing = [!/^SOP-[A-Za-z0-9-]{2,30}$/.test(code.trim()) && "Mã SOP dạng SOP-XXX", title.trim().length < 3 && "Tên quy trình", purpose.trim().length < 5 && "Mục đích", scope.trim().length < 2 && "Phạm vi áp dụng", !space && "Không gian lưu", tpl === "copy" && !from && "SOP mẫu"].filter(Boolean) as string[];
  return (
    <Modal open={open} onClose={onClose} title="Tạo SOP từ mẫu" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={create.pending} disabledReason={missing.length ? `Còn thiếu: ${missing.join(", ")}` : null} onClick={submit}>Tạo bản nháp</Button></>}>
      <div className="space-y-4">
        <fieldset>
          <legend className="mb-2 text-sm font-semibold text-navy">Mẫu</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border border-border p-3 has-[:checked]:border-primary has-[:checked]:bg-primary-soft">
              <input type="radio" name="tpl" checked={tpl === "basic"} onChange={() => setTpl("basic")} className="mt-1" />
              <span><span className="block font-semibold text-navy">Mẫu cơ bản</span><span className="text-sm text-muted">Trigger, bước tiếp nhận, điểm kết thúc; bổ sung bước và bằng chứng sau</span></span>
            </label>
            <label className="flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border border-border p-3 has-[:checked]:border-primary has-[:checked]:bg-primary-soft">
              <input type="radio" name="tpl" checked={tpl === "copy"} onChange={() => setTpl("copy")} className="mt-1" disabled={!templates.length} />
              <span><span className="block font-semibold text-navy">Sao chép từ SOP hiện hành</span><span className="text-sm text-muted">{templates.length ? "Giữ cấu trúc bước, vai trò, bằng chứng" : "Chưa có SOP hiện hành trong phạm vi"}</span></span>
            </label>
          </div>
        </fieldset>
        {tpl === "copy" ? (
          <Field label="SOP mẫu" htmlFor="sop-from" required>
            <Select id="sop-from" value={from} onChange={(e) => setFrom(e.target.value)}>
              {templates.map((t) => <option key={t.id} value={t.id}>{t.code} · {t.title} · {t.version_label}</option>)}
            </Select>
          </Field>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Mã SOP" htmlFor="sop-code" required error={errors.code} hint="Ví dụ SOP-CSKH-01; mã ổn định qua các phiên bản">
            <Input id="sop-code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} invalid={Boolean(errors.code)} />
          </Field>
          <Field label="Không gian lưu" htmlFor="sop-space" required error={errors.space_id}>
            <Select id="sop-space" value={space} onChange={(e) => setSpace(e.target.value)}>
              {(ref.data?.spaces ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Tên quy trình" htmlFor="sop-title" required error={errors.title}><Input id="sop-title" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Mục đích" htmlFor="sop-purpose" required error={errors.purpose}><Textarea id="sop-purpose" rows={2} value={purpose} onChange={(e) => setPurpose(e.target.value)} /></Field>
        <Field label="Phạm vi áp dụng" htmlFor="sop-scope" required error={errors.scope_label}><Input id="sop-scope" value={scope} onChange={(e) => setScope(e.target.value)} placeholder="Ví dụ: Đội Sales" /></Field>
        {create.error && !Object.keys(errors).length ? <MissingList title={create.error.message} items={[{ label: `Mã ${create.error.code}` }]} /> : null}
        <NoteBox>Bản nháp chưa có hiệu lực. Gửi duyệt ở màn biên soạn; hệ thống chặn gửi duyệt khi sơ đồ còn nhánh không kết thúc.</NoteBox>
      </div>
    </Modal>
  );
}

function StartRunModal({ sop, onClose }: { sop: SopItem | null; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const [ref, setRef] = React.useState("");
  React.useEffect(() => setRef(""), [sop]);
  const start = useAction(async (key: string) => api.post<{ id: string; code: string; created: boolean }>("/sop-runs", { sop_definition_id: sop!.id, trigger_ref: ref.trim() }, key));
  const submit = async () => {
    const r = await start.run();
    if (r) {
      toast.push({ tone: "success", title: `${r.data.code} đã bắt đầu`, detail: `Ghim ${sop!.code}/${sop!.version_label}` });
      onClose();
      router.push(`/runs/${r.data.id}`);
    }
  };
  return (
    <Modal open={Boolean(sop)} onClose={onClose} title="Bắt đầu lượt chạy" size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={start.pending} disabledReason={ref.trim().length < 2 ? "Nhập mã đối tượng (ví dụ mã lead)" : null} onClick={submit}>Bắt đầu</Button></>}>
      {sop ? (
        <div className="space-y-3">
          <p className="text-sm text-text">Lượt chạy ghim <strong>{sop.code}/{sop.version_label}</strong> từ lúc bắt đầu; bản sửa sau này không đổi lượt chạy đang mở.</p>
          <Field label="Mã đối tượng (ví dụ mã lead)" htmlFor="run-ref" required hint="Chỉ mã tham chiếu, không nhập dữ liệu liên hệ của khách">
            <Input id="run-ref" value={ref} onChange={(e) => setRef(e.target.value)} />
          </Field>
        </div>
      ) : null}
    </Modal>
  );
}

const FILTER_CLASS = "h-11 rounded-lg border border-border bg-surface px-3 text-sm font-semibold text-navy md:h-10";

export default function SopLibraryPage() {
  const { can } = useSession();
  const online = useOnline();
  const [f, setF] = useUrlState({ scope: "", state: "", owner: "" });
  const state = useApi<SopList>(`/sops${qs({ scope: f.scope, state: f.state, owner: f.owner, limit: 100 })}`);
  useRealtime(["sop.updated", "run.updated"], () => state.reload());
  const [creating, setCreating] = React.useState(false);
  const [starting, setStarting] = React.useState<SopItem | null>(null);
  const items = state.data?.items ?? [];
  const templates = items.filter((i) => i.state === "current");
  const createReason = !online ? "Đang ngoại tuyến" : state.data && !state.data.can_create ? "Vai trò của bạn không có quyền thiết kế SOP" : null;
  return (
    <>
      <PageHeader code="M18" title="Thư viện SOP" subtitle="Quy trình · Theo quyền được cấp" badges={<DemoDataBadge show={items.some((i) => i.is_demo)} />} actions={<Button variant="primary" size="lg" icon={<FilePlus2 className="h-4 w-4" />} className="w-full md:w-auto" disabledReason={createReason} onClick={() => setCreating(true)}>Tạo SOP từ mẫu</Button>} />
      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Bộ lọc">
        <label className="sr-only" htmlFor="f-scope">Phạm vi</label>
        <select id="f-scope" className={FILTER_CLASS} value={f.scope} onChange={(e) => setF({ scope: e.target.value || null })}>
          <option value="">Tất cả phạm vi</option>
          {(state.data?.facets.scopes ?? []).map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <label className="sr-only" htmlFor="f-state">Trạng thái</label>
        <select id="f-state" className={FILTER_CLASS} value={f.state} onChange={(e) => setF({ state: e.target.value || null })}>
          <option value="">Theo trạng thái</option>
          {(state.data?.facets.states ?? []).map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select>
        <label className="sr-only" htmlFor="f-owner">Chủ sở hữu</label>
        <select id="f-owner" className={FILTER_CLASS} value={f.owner} onChange={(e) => setF({ owner: e.target.value || null })}>
          <option value="">Chủ sở hữu</option>
          {(state.data?.facets.owners ?? []).map((m) => <option key={m.id} value={m.id}>{m.display_name}</option>)}
        </select>
        <Link href="/sops/exceptions" className="inline-flex min-h-11 items-center rounded-lg border border-border bg-surface px-3 text-sm font-semibold text-primary md:min-h-10">Ngoại lệ và cải tiến</Link>
        <Link href="/runs" className="inline-flex min-h-11 items-center rounded-lg border border-border bg-surface px-3 text-sm font-semibold text-primary md:min-h-10">Lượt chạy</Link>
      </div>
      <Card title="Nội dung và tình trạng hiện tại">
        <ApiState state={state}>
          {(d) =>
            d.items.length === 0 ? (
              <EmptyState icon={<ClipboardList className="h-8 w-8" aria-hidden />} title="Chưa có SOP trong phạm vi" description="Không có quy trình nào bạn được xem theo bộ lọc hiện tại." />
            ) : (
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full min-w-[880px] text-left text-sm">
                    <caption className="sr-only">Danh sách SOP trong quyền ({d.items.length})</caption>
                    <thead>
                      <tr className="bg-table-head text-muted">
                        {["Nội dung", "Phiên bản / phạm vi", "Trigger", "Vai trò", "Kết quả", "Trạng thái", ""].map((h, i) => <th key={i} scope="col" className="px-4 py-3 font-semibold">{h || <span className="sr-only">Hành động</span>}</th>)}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {d.items.map((s) => (
                        <tr key={s.id} className="align-top">
                          <td className="px-4 py-4">
                            <Link href={`/sops/${s.id}/design`} className="font-bold text-navy hover:text-primary">{s.code}{s.state !== "current" ? ` / ${s.version_label}` : ""}</Link>
                            <p className="mt-0.5 text-xs text-muted">{s.document.code} · {s.step_count} bước</p>
                          </td>
                          <td className="px-4 py-4"><span className="text-navy">{s.title} · {s.version_label}</span><p className="text-xs text-muted">{s.scope_label}{s.effective_from ? ` · hiệu lực ${dmy(s.effective_from)}` : ""}</p></td>
                          <td className="px-4 py-4"><span className="font-mono text-xs text-navy">{s.trigger}</span><p className="text-xs text-muted">{s.trigger_label}</p></td>
                          <td className="px-4 py-4 text-navy">{s.roles.map((r) => r.label).join(", ")}</td>
                          <td className="px-4 py-4 text-navy">{s.outcomes.map((o) => o.label).join("; ")}</td>
                          <td className="px-4 py-4">
                            <SopStateChip state={s.state} note={s.state_note} />
                            {!s.valid ? <p className="mt-1 text-xs font-semibold text-danger">{s.error_count} lỗi sơ đồ</p> : null}
                            {s.open_runs ? <p className="mt-1 text-xs text-muted">{s.open_runs} lượt đang mở</p> : null}
                          </td>
                          <td className="px-4 py-4">
                            <div className="flex flex-col items-start gap-1">
                              <Link href={`/sops/${s.id}/flow`} className="text-sm font-semibold text-primary hover:underline">Sơ đồ</Link>
                              <Link href={`/sops/${s.id}/checklist`} className="text-sm font-semibold text-primary hover:underline">Biểu mẫu</Link>
                              {s.state === "current" ? <Button size="sm" variant="link" icon={<Play className="h-3.5 w-3.5" />} disabledReason={!can("sop.run") ? "Vai trò không có quyền chạy SOP" : !online ? "Đang ngoại tuyến" : null} onClick={() => setStarting(s)}>Bắt đầu lượt chạy</Button> : null}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <ul className="space-y-3 md:hidden">
                  {d.items.map((s) => (
                    <li key={s.id} className="rounded-lg border border-border p-4">
                      <div className="flex items-start justify-between gap-2">
                        <Link href={`/sops/${s.id}/design`} className="min-h-11 font-bold text-navy">{s.code} · {s.version_label}</Link>
                        <SopStateChip state={s.state} note={s.state_note} />
                      </div>
                      <p className="text-base text-navy">{s.title}</p>
                      <p className="mt-1 text-sm text-muted">Trigger {s.trigger} · {s.roles.map((r) => r.label).join(", ")}</p>
                      <p className="text-sm text-muted">Kết quả: {s.outcomes.map((o) => o.label).join("; ")}</p>
                      <div className="mt-2 flex flex-wrap gap-3">
                        <Link href={`/sops/${s.id}/flow`} className="inline-flex min-h-11 items-center font-semibold text-primary">Sơ đồ</Link>
                        <Link href={`/sops/${s.id}/checklist`} className="inline-flex min-h-11 items-center font-semibold text-primary">Biểu mẫu</Link>
                        {s.state === "current" ? <Button variant="secondary" disabledReason={!can("sop.run") ? "Vai trò không có quyền chạy SOP" : !online ? "Đang ngoại tuyến" : null} onClick={() => setStarting(s)}>Bắt đầu lượt chạy</Button> : null}
                      </div>
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-xs text-muted">{d.items.length} SOP trong quyền của bạn{state.page?.total !== undefined && state.page?.total !== null ? ` (tổng ${state.page.total})` : ""}.</p>
              </>
            )
          }
        </ApiState>
        <div className="mt-5"><NoteBox>Chọn SOP hiện hành để bắt đầu công việc. Mỗi lượt thực hiện giữ phiên bản đã chọn từ lúc bắt đầu.</NoteBox></div>
      </Card>
      <CreateSopModal open={creating} onClose={() => setCreating(false)} templates={templates} />
      <StartRunModal sop={starting} onClose={() => setStarting(null)} />
    </>
  );
}
