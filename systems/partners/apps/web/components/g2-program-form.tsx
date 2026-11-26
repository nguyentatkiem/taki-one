"use client";
/**
 * Form tạo chương trình nháp (M07 "Tạo chương trình") và ngăn kéo chi tiết chương trình (điều kiện mở đăng ký, landing, mở chương trình).
 * Lỗi 422 giữ nguyên bản nháp và hiện cạnh trường; không báo thành công giả.
 */
import * as React from "react";
import Link from "next/link";
import { CheckCircle2, CircleAlert, Plus } from "lucide-react";
import { Button, Checkbox, Drawer, Field, Input, Modal, Notice, Textarea, useToast } from "@taki/design-system";
import { MEMBERSHIP_STATE, labelOf } from "@taki/contracts";
import { MissingList, NoteBox } from "@/components/common";
import { api, useAction, useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { Badge, KIND_LABEL, fieldError, linesOf, type ProgramItem } from "./g2-ui";

export function ProgramCreateDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (code: string) => void }) {
  const toast = useToast();
  const [name, setName] = React.useState("");
  const [products, setProducts] = React.useState("");
  const [kinds, setKinds] = React.useState<string[]>([]);
  const [hosts, setHosts] = React.useState("");
  const [starts, setStarts] = React.useState("");
  const [ends, setEnds] = React.useState("");
  const [reqs, setReqs] = React.useState("");
  const [docs, setDocs] = React.useState("");
  const [restricted, setRestricted] = React.useState("");
  const create = useAction(async (key: string) => {
    const body: Record<string, unknown> = {
      name: name.trim(),
      products: linesOf(products).map((p) => p.toUpperCase()),
      audience: kinds,
      landing_hosts: linesOf(hosts).map((h) => h.toLowerCase()),
      restricted_channels: linesOf(restricted),
      starts_on: starts || null,
      ends_on: ends || null,
      eligibility: linesOf(reqs).length ? { requirements: linesOf(reqs), documents: linesOf(docs) } : null
    };
    const r = await api.post<{ code: string }>("/programs", body, key);
    return r.data;
  });
  const submit = async () => {
    const out = await create.run();
    if (out) {
      toast.push({ tone: "success", title: `Đã tạo chương trình nháp ${out.code}`, detail: "Chưa mở đăng ký cho tới khi đủ điều kiện." });
      onCreated(out.code);
      onClose();
    }
  };
  const err = create.error;
  return (
    <Modal open={open} onClose={onClose} title="Tạo chương trình" size="lg" footer={
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={create.pending} disabledReason={name.trim().length < 2 ? "Nhập tên chương trình" : null} onClick={submit}>Lưu bản nháp</Button>
      </div>
    }>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field label="Tên chương trình" htmlFor="prg-name" required error={fieldError(err, "name")}><Input id="prg-name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Mã sản phẩm" htmlFor="prg-products" hint="Cách nhau bởi dấu phẩy, ví dụ SP-01" error={fieldError(err, "products") ?? fieldError(err, "products.0")}><Input id="prg-products" value={products} onChange={(e) => setProducts(e.target.value)} /></Field>
        <Field label="Ngày bắt đầu" htmlFor="prg-start" error={fieldError(err, "starts_on")}><Input id="prg-start" type="date" value={starts} onChange={(e) => setStarts(e.target.value)} /></Field>
        <Field label="Ngày kết thúc" htmlFor="prg-end" error={fieldError(err, "ends_on")}><Input id="prg-end" type="date" value={ends} onChange={(e) => setEnds(e.target.value)} /></Field>
        <Field label="Tên miền landing được phép" htmlFor="prg-hosts" hint="Không gồm https://, ví dụ learn.example.vn" error={fieldError(err, "landing_hosts") ?? fieldError(err, "landing_hosts.0")} className="md:col-span-2"><Input id="prg-hosts" value={hosts} onChange={(e) => setHosts(e.target.value)} /></Field>
      </div>
      <fieldset className="mt-4">
        <legend className="mb-2 text-sm font-semibold text-navy">Loại đối tác được tham gia</legend>
        <div className="flex flex-wrap gap-4">
          {Object.entries(KIND_LABEL).map(([k, label]) => (
            <Checkbox key={k} label={label} checked={kinds.includes(k)} onChange={(v) => setKinds((s) => (v ? [...s, k] : s.filter((x) => x !== k)))} />
          ))}
        </div>
      </fieldset>
      <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field label="Điều kiện tham gia" htmlFor="prg-reqs" hint="Mỗi dòng một điều kiện" error={fieldError(err, "eligibility.requirements")}><Textarea id="prg-reqs" rows={3} value={reqs} onChange={(e) => setReqs(e.target.value)} /></Field>
        <Field label="Hồ sơ cần nộp" htmlFor="prg-docs" hint="Mỗi dòng một loại hồ sơ"><Textarea id="prg-docs" rows={3} value={docs} onChange={(e) => setDocs(e.target.value)} /></Field>
        <Field label="Kênh bị hạn chế" htmlFor="prg-restricted" hint="Mỗi dòng một kênh" className="md:col-span-2"><Textarea id="prg-restricted" rows={2} value={restricted} onChange={(e) => setRestricted(e.target.value)} /></Field>
      </div>
      {err && err.status === 422 && !err.fieldErrors ? <div className="mt-4"><MissingList items={[{ label: err.message }]} /></div> : null}
      <div className="mt-4"><NoteBox>Chương trình mới ở trạng thái nháp. Cần điều kiện tham gia, công thức hoa hồng đã duyệt, quy tắc ghi nhận và người duyệt trước khi mở đăng ký.</NoteBox></div>
    </Modal>
  );
}

interface ProgramDetail extends ProgramItem {
  landings: { id: string; code: string; title: string; url: string; host: string; allowed: boolean; state: string }[];
  campaigns: { id: string; code: string; name: string; state: string }[];
  memberships: Record<string, number>;
  owner: { display_name: string } | null;
}

export function ProgramDrawer({ code, onClose, onChanged }: { code: string | null; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const { can } = useSession();
  const state = useApi<ProgramDetail>(code ? `/programs/${code}` : null);
  const [ldTitle, setLdTitle] = React.useState("");
  const [ldUrl, setLdUrl] = React.useState("");
  const activate = useAction(async (key: string, version: number) => api.post(`/programs/${code}/activate`, { expected_version: version }, key), { silent: true });
  const addLanding = useAction(async (key: string) => api.post<{ code: string }>(`/programs/${code}/landings`, { title: ldTitle.trim(), url: ldUrl.trim() }, key));
  const d = state.data;
  const missing = d?.readiness.filter((r) => !r.ok) ?? [];
  return (
    <Drawer open={Boolean(code)} onClose={onClose} title={d ? `${d.code} · ${d.name}` : "Chương trình"} width={560}>
      {state.error ? <Notice tone="danger" title="Không tải được chương trình">{state.error.message}</Notice> : !d ? <p className="text-sm text-muted">Đang tải…</p> : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge label={d.state_label} tone={d.state === "active" ? "success" : d.state === "draft" ? "warning" : "neutral"} />
            {d.latest_policy_code ? <Link href={`/policies/${d.latest_policy_code}`} className="text-sm font-semibold text-primary hover:underline">Quy tắc tính hoa hồng {d.latest_policy_code}</Link> : <span className="text-sm text-muted">Chưa có chính sách</span>}
            <Link href={`/tiers?program=${d.code}`} className="text-sm font-semibold text-primary hover:underline">Cấp bậc</Link>
          </div>
          <section>
            <h3 className="mb-2 font-bold text-navy">Điều kiện mở đăng ký</h3>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {d.readiness.map((r) => (
                <li key={r.key} className="flex items-start gap-3 px-3 py-2.5 text-sm">
                  {r.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden /> : <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />}
                  <span className="min-w-0"><span className="font-semibold text-navy">{r.label}</span><span className="block text-muted">{r.ok ? "" : "Chưa đạt · "}{r.detail}</span></span>
                </li>
              ))}
            </ul>
          </section>
          {d.state === "draft" ? (
            <div>
              <Button variant="primary" loading={activate.pending} disabledReason={!can("program.manage") ? "Cần quyền quản lý chương trình" : missing.length ? `Chưa đạt: ${missing.map((m) => m.label).join(", ")}` : null} onClick={async () => { const r = await activate.run(d.version); if (r) { toast.push({ tone: "success", title: `Đã mở ${d.code}` }); state.reload(); onChanged(); } }}>Mở chương trình</Button>
              {activate.error ? <div className="mt-3"><MissingList items={((activate.error.details?.missing as { key: string; label: string; detail: string }[]) ?? [{ key: "x", label: activate.error.message, detail: "" }]).map((m) => ({ key: m.key, label: m.label, detail: m.detail }))} /></div> : null}
            </div>
          ) : null}
          <section>
            <h3 className="mb-2 font-bold text-navy">Điều kiện tham gia</h3>
            {d.eligibility?.requirements?.length ? (
              <ul className="list-disc space-y-1 pl-5 text-sm text-navy">{d.eligibility.requirements.map((x) => <li key={x}>{x}</li>)}</ul>
            ) : <p className="text-sm text-muted">Chưa cấu hình</p>}
            <p className="mt-2 text-sm text-muted">Loại đối tác: {d.audience_labels.length ? d.audience_labels.join(", ") : "Chưa cấu hình"}</p>
            {d.eligibility?.documents?.length ? <p className="mt-1 text-sm text-muted">Hồ sơ: {d.eligibility.documents.join("; ")}</p> : null}
            {d.restricted_channels.length ? <p className="mt-1 text-sm text-muted">Kênh hạn chế: {d.restricted_channels.join("; ")}</p> : null}
          </section>
          <section>
            <h3 className="mb-2 font-bold text-navy">Landing được phép</h3>
            <p className="mb-2 text-sm text-muted">Tên miền: {d.landing_hosts.length ? d.landing_hosts.join(", ") : "Chưa cấu hình"}</p>
            {d.landings.length ? (
              <ul className="space-y-1 text-sm">{d.landings.map((l) => <li key={l.id} className="flex flex-wrap items-center gap-2"><span className="font-semibold text-navy">{l.code}</span><span className="break-all text-muted">{l.url}</span>{l.allowed && l.state === "active" ? null : <Badge label="Không dùng được" tone="warning" />}</li>)}</ul>
            ) : <p className="text-sm text-muted">Chưa có landing</p>}
            {can("program.manage") ? (
              <div className="mt-3 grid grid-cols-1 gap-2 rounded-lg border border-border p-3">
                <Field label="Tiêu đề landing" htmlFor="ld-title" error={fieldError(addLanding.error, "title")}><Input id="ld-title" value={ldTitle} onChange={(e) => setLdTitle(e.target.value)} /></Field>
                <Field label="URL landing (https, thuộc tên miền được phép)" htmlFor="ld-url" error={addLanding.error?.code === "URL_BLOCKED" ? addLanding.error.message : fieldError(addLanding.error, "url")}><Input id="ld-url" value={ldUrl} onChange={(e) => setLdUrl(e.target.value)} placeholder="https://" /></Field>
                <Button icon={<Plus className="h-4 w-4" />} loading={addLanding.pending} disabledReason={!d.landing_hosts.length ? "Chương trình chưa có tên miền được phép" : ldTitle.trim().length < 2 || !ldUrl.trim() ? "Nhập tiêu đề và URL" : null} onClick={async () => { const r = await addLanding.run(); if (r) { toast.push({ tone: "success", title: `Đã thêm ${r.data.code}` }); setLdTitle(""); setLdUrl(""); state.reload(); onChanged(); } }}>Thêm landing</Button>
              </div>
            ) : null}
          </section>
          <section>
            <h3 className="mb-2 font-bold text-navy">Chiến dịch</h3>
            {d.campaigns.length ? <ul className="space-y-1 text-sm">{d.campaigns.map((c) => <li key={c.id}><Link href={`/campaigns/${c.code}`} className="font-semibold text-primary hover:underline">{c.code} · {c.name}</Link></li>)}</ul> : <p className="text-sm text-muted">Chưa có chiến dịch</p>}
            <p className="mt-2 text-sm text-muted">Membership: {Object.entries(d.memberships).map(([k, n]) => `${labelOf(MEMBERSHIP_STATE, k)} ${n}`).join(" · ") || "Chưa có"}</p>
          </section>
        </div>
      )}
    </Drawer>
  );
}
