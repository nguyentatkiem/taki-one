"use client";
/**
 * S17 Thư viện hình ảnh và media (/assets) · nhóm G3 (docs/spec/ui/SEO_17.jpg).
 * Lưới + bảng; inspector bên phải: kích thước, quyền sử dụng (sửa với expected_version), alt (ảnh trang trí được
 * alt rỗng), nơi đang dùng, biến thể, URL tải tạm ký HMAC có hạn. Ảnh thiếu/hết hạn license bị chặn khi xuất bản.
 */
import * as React from "react";
import Link from "next/link";
import { Download, ImageOff, Images, LayoutGrid, Link2, List, Unlink, Upload, Wand2 } from "lucide-react";
import { Button, Card, Checkbox, DataTable, EmptyState, Field, Input, KeyValue, MetricCard, Modal, Notice, Select, StateBadge, StatusBadge, Textarea, cn, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { LICENSE_LABEL, ProblemNotice, RIGHTS_LABEL, RIGHTS_TONE, bytesText } from "@/components/g3-shared";
import { api, qs, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { dateTime, number } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Asset { id: string; filename: string; mime_type: string; bytes: number; width: number | null; height: number | null; checksum: string; alt_text: string | null; caption: string | null; decorative: boolean; creator: string | null; license_type: string; license_ref: string | null; license_expires: string | null; rights_status: string; scan_status: string; uploaded_by_name?: string; created_at: string; updated_at: string; version: number; usage_count?: number; variant_count?: number; problem: string | null; publishable: boolean }
interface ListData { items: Asset[]; summary: { total: number; bytes: number; problems: number; missing_alt: number; by_rights: Record<string, number> }; limits: { max_bytes: number; mime_types: string[] } }
interface DetailData { asset: Asset; rights_check: { status: string; reason: string | null }; usages: { id: string; content_id: string; title: string; state: string; block_id: string | null; outdated_revision: boolean }[]; variants: { id: string; label: string; width: number; height: number; format: string; bytes: number }[]; audit: { id: string; actor_name: string; summary: string; occurred_at: string }[]; attachable_contents: { id: string; title: string; state: string }[]; can: { manage: boolean; attach: boolean } }

/** Ảnh xem trước qua URL ký có hạn; hết hạn thì xin lại theo quyền hiện tại. */
function SignedImage({ id, alt, className, rejected }: { id: string; alt: string; className?: string; rejected?: boolean }) {
  const [url, setUrl] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);
  const load = React.useCallback(() => {
    if (rejected) return;
    api.get<{ url: string }>(`/assets/${id}/signed-url`).then((r) => { setUrl(r.data.url); setFailed(false); }).catch(() => setFailed(true));
  }, [id, rejected]);
  React.useEffect(() => { load(); }, [load]);
  if (rejected || failed) return <div className={cn("flex items-center justify-center bg-subtle text-muted", className)}><ImageOff className="h-8 w-8" aria-label={rejected ? "Tệp bị từ chối khi quét" : "Không tải được ảnh"} /></div>;
  if (!url) return <div className={cn("animate-pulse bg-subtle", className)} />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={url} alt={alt} className={cn("object-cover", className)} onError={() => load()} />;
}

export default function AssetsPage() {
  const toast = useToast();
  const { can } = useSession();
  const [f, setF] = useUrlState({ rights: "", usage: "", q: "", view: "grid", asset: "" });
  const [search, setSearch] = React.useState(f.q);
  const state = useApi<ListData>(`/assets${qs({ rights: f.rights, usage: f.usage, q: f.q })}`);
  const detail = useApi<DetailData>(f.asset ? `/assets/${f.asset}` : null);
  const [uploadOpen, setUploadOpen] = React.useState(false);
  const [up, setUp] = React.useState<{ file: File | null; alt: string; decorative: boolean; license_type: string; license_ref: string; license_expires: string; creator: string }>({ file: null, alt: "", decorative: false, license_type: "unknown", license_ref: "", license_expires: "", creator: "" });
  const [rights, setRights] = React.useState({ license_type: "unknown", license_ref: "", license_expires: "", creator: "", restricted: false });
  const [alt, setAlt] = React.useState({ alt_text: "", decorative: false });
  const [attach, setAttach] = React.useState({ content_id: "", block_id: "" });
  React.useEffect(() => {
    const a = detail.data?.asset;
    if (!a) return;
    setRights({ license_type: a.license_type, license_ref: a.license_ref ?? "", license_expires: a.license_expires ?? "", creator: a.creator ?? "", restricted: a.rights_status === "restricted" });
    setAlt({ alt_text: a.alt_text ?? "", decorative: a.decorative });
  }, [detail.data]);
  const reloadAll = () => { state.reload(); detail.reload(); };

  const upload = useAction(async (key) => {
    const file = up.file!;
    const data = await new Promise<string>((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result).replace(/^data:[^;]+;base64,/, ""));
      fr.onerror = () => reject(new Error("Không đọc được tệp"));
      fr.readAsDataURL(file);
    });
    const r = await api.post<{ asset: Asset; rights_reason: string | null; duplicate_of: { id: string; filename: string } | null }>("/assets/uploads", { filename: file.name, mime_type: file.type, data_base64: data, alt_text: up.decorative ? undefined : up.alt.trim() || undefined, decorative: up.decorative, license_type: up.license_type, license_ref: up.license_ref.trim() || undefined, license_expires: up.license_expires || undefined, creator: up.creator.trim() || undefined }, key);
    toast.push({ tone: r.data.asset.publishable ? "success" : "warning", title: `Đã tải lên ${r.data.asset.filename}`, detail: [r.data.rights_reason, r.data.duplicate_of ? `Trùng checksum với ${r.data.duplicate_of.filename}` : null].filter(Boolean).join(" · ") || undefined });
    setUploadOpen(false);
    setF({ asset: r.data.asset.id });
    state.reload();
    return r;
  });
  const saveRights = useAction(async (key) => {
    const r = await api.patch<{ rights_status: string; reason: string | null }>(`/assets/${f.asset}/rights`, { expected_version: detail.data!.asset.version, license_type: rights.license_type, license_ref: rights.license_ref.trim() || null, license_expires: rights.license_expires || null, creator: rights.creator.trim() || null, restricted: rights.restricted }, key);
    toast.push({ tone: r.data.rights_status === "cleared" ? "success" : "warning", title: `Quyền sử dụng: ${RIGHTS_LABEL[r.data.rights_status]}`, detail: r.data.reason ?? undefined });
    reloadAll();
    return r;
  });
  const saveAlt = useAction(async (key) => {
    const r = await api.patch(`/assets/${f.asset}/alt`, { expected_version: detail.data!.asset.version, alt_text: alt.decorative ? "" : alt.alt_text.trim(), decorative: alt.decorative }, key);
    toast.push({ tone: "success", title: "Đã lưu alt" });
    reloadAll();
    return r;
  });
  const doAttach = useAction(async (key) => {
    const r = await api.post<{ warning: string | null }>(`/assets/${f.asset}/usages`, { content_id: attach.content_id, block_id: attach.block_id.trim() || undefined }, key);
    toast.push({ tone: r.data.warning ? "warning" : "success", title: "Đã gắn ảnh vào bài", detail: r.data.warning ?? undefined });
    setAttach({ content_id: "", block_id: "" });
    reloadAll();
    return r;
  });
  const detach = useAction(async (key, usageId: string) => {
    const r = await api.del(`/asset-usages/${usageId}`, key);
    toast.push({ tone: "success", title: "Đã gỡ ảnh khỏi bài" });
    reloadAll();
    return r;
  });
  const download = async () => {
    try {
      const r = await api.get<{ url: string }>(`/assets/${f.asset}/signed-url`);
      window.open(r.data.url, "_blank", "noopener");
    } catch (e) {
      toast.push({ tone: "danger", title: (e as ApiError).message });
    }
  };

  const columns: Column<Asset>[] = [
    { key: "file", header: "Tệp", sticky: true, cell: (a) => <span className="font-semibold text-navy">{a.filename}</span> },
    { key: "rights", header: "Quyền", cell: (a) => (a.scan_status !== "clean" ? <StatusBadge tone="danger">Bị từ chối khi quét</StatusBadge> : <StatusBadge tone={RIGHTS_TONE[a.rights_status] ?? "neutral"}>{a.problem ?? RIGHTS_LABEL[a.rights_status]}</StatusBadge>) },
    { key: "license", header: "License", cell: (a) => `${LICENSE_LABEL[a.license_type]}${a.license_expires ? ` · hạn ${a.license_expires}` : ""}` },
    { key: "alt", header: "Alt", cell: (a) => (a.decorative ? <span className="text-muted">Ảnh trang trí</span> : a.alt_text ? <span className="line-clamp-1">{a.alt_text}</span> : <span className="text-warning">Thiếu alt</span>) },
    { key: "size", header: "Kích thước", align: "right", cell: (a) => `${a.width ?? "?"}×${a.height ?? "?"} · ${bytesText(a.bytes)}` },
    { key: "usage", header: "Đang dùng", align: "right", cell: (a) => a.usage_count ?? 0 },
    { key: "creator", header: "Người tạo", hideable: true, cell: (a) => a.creator ?? "N/A" },
    { key: "updated", header: "Cập nhật", hideable: true, cell: (a) => dateTime(a.updated_at) }
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Thư viện hình ảnh và media"
        subtitle="Media có quyền sử dụng, alt theo ngữ cảnh và nơi đang dùng. Ảnh thiếu license không đi vào lệnh xuất bản."
        actions={<>
          <Button icon={<Wand2 className="h-4 w-4" />} disabledReason="Chưa có bộ xử lý ảnh (resize/nén) trong bản pilot; biến thể hiện có giữ lineage với ảnh gốc">Tối ưu ảnh</Button>
          <Button variant="primary" icon={<Upload className="h-4 w-4" />} disabledReason={can("asset.manage") ? null : "Cần quyền quản lý media"} onClick={() => { setUp({ file: null, alt: "", decorative: false, license_type: "unknown", license_ref: "", license_expires: "", creator: "" }); setUploadOpen(true); }}>Tải lên</Button>
        </>}
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      {state.data ? (
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          <MetricCard label="Tổng ảnh" icon={<Images className="h-5 w-5" />} value={number(state.data.summary.total)} source={`${bytesText(state.data.summary.bytes)} lưu trữ`} />
          <MetricCard label="Đủ quyền" value={number(state.data.summary.by_rights.cleared ?? 0)} source="rights_status = cleared" />
          <MetricCard label="Vướng quyền" value={number(state.data.summary.problems)} tone={state.data.summary.problems ? "bad" : "neutral"} source="Thiếu/hết hạn license, hạn chế, bị từ chối" />
          <MetricCard label="Thiếu alt" value={number(state.data.summary.missing_alt)} source="Không tính ảnh trang trí (alt rỗng hợp lệ)" />
        </div>
      ) : null}
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Quyền sử dụng" htmlFor="as-rights" className="w-full sm:w-44"><Select id="as-rights" value={f.rights} onChange={(e) => setF({ rights: e.target.value || null })}><option value="">Tất cả</option>{Object.entries(RIGHTS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <Field label="Sử dụng" htmlFor="as-usage" className="w-full sm:w-44"><Select id="as-usage" value={f.usage} onChange={(e) => setF({ usage: e.target.value || null })}><option value="">Tất cả</option><option value="used">Đang dùng</option><option value="unused">Chưa dùng</option><option value="problem">Có vấn đề</option></Select></Field>
          <form className="flex flex-1 items-end gap-2" onSubmit={(e) => { e.preventDefault(); setF({ q: search.trim() || null }); }}>
            <Field label="Tìm tên tệp hoặc alt" htmlFor="as-q" className="flex-1"><Input id="as-q" value={search} onChange={(e) => setSearch(e.target.value)} /></Field>
            <Button type="submit">Lọc</Button>
          </form>
          <div className="flex gap-1" role="group" aria-label="Kiểu hiển thị">
            <Button size="md" variant={f.view === "grid" ? "primary" : "secondary"} aria-label="Dạng lưới" icon={<LayoutGrid className="h-4 w-4" />} onClick={() => setF({ view: "grid" })} />
            <Button size="md" variant={f.view === "table" ? "primary" : "secondary"} aria-label="Dạng bảng" icon={<List className="h-4 w-4" />} onClick={() => setF({ view: "table" })} />
          </div>
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        <div className="min-w-0 xl:col-span-8">
          <ApiState state={state}>
            {(d) => !d.items.length ? <EmptyState title="Không có ảnh trong bộ lọc" description="Tải ảnh lên kèm license và alt theo ngữ cảnh." /> : f.view === "table" ? (
              <DataTable columns={columns} rows={d.items} rowKey={(a) => a.id} onRowClick={(a) => setF({ asset: a.id })} caption="Thư viện media" footer={{ total: d.items.length, source: "assets" }} mobileCard={(a) => <div><p className="font-semibold text-navy">{a.filename}</p><StatusBadge tone={RIGHTS_TONE[a.rights_status] ?? "neutral"}>{a.problem ?? RIGHTS_LABEL[a.rights_status]}</StatusBadge></div>} />
            ) : (
              <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {d.items.map((a) => (
                  <li key={a.id}>
                    <button type="button" onClick={() => setF({ asset: a.id })} aria-pressed={f.asset === a.id} className={cn("w-full overflow-hidden rounded-lg border bg-surface text-left shadow-card transition-colors hover:border-primary", f.asset === a.id ? "border-primary ring-2 ring-primary/20" : a.problem ? "border-warning/60" : "border-border")}>
                      <SignedImage id={a.id} alt={a.decorative ? "" : a.alt_text ?? a.filename} rejected={a.scan_status !== "clean"} className="h-36 w-full" />
                      <div className="space-y-1 p-3">
                        <p className="truncate text-sm font-semibold text-navy">{a.filename}</p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {a.scan_status !== "clean" ? <StatusBadge tone="danger">Bị từ chối</StatusBadge> : <StatusBadge tone={RIGHTS_TONE[a.rights_status] ?? "neutral"}>{a.problem ?? RIGHTS_LABEL[a.rights_status]}</StatusBadge>}
                          {!a.decorative && !a.alt_text ? <StatusBadge tone="warning">Thiếu alt</StatusBadge> : null}
                        </div>
                        <p className="text-xs text-muted">{a.width ?? "?"}×{a.height ?? "?"} · {bytesText(a.bytes)} · dùng {a.usage_count ?? 0} nơi</p>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </ApiState>
        </div>
        <div className="xl:col-span-4">
          <Card title="Thông tin ảnh" className="xl:sticky xl:top-4">
            {!f.asset ? <EmptyState title="Chọn một ảnh" description="Xem quyền sử dụng, alt và nơi đang dùng." /> : (
              <ApiState state={detail}>
                {(dd) => {
                  const a = dd.asset;
                  const ro = !dd.can.manage;
                  return (
                    <div className="space-y-5">
                      <SignedImage id={a.id} alt={a.decorative ? "" : a.alt_text ?? a.filename} rejected={a.scan_status !== "clean"} className="h-48 w-full rounded-md" />
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="break-all text-sm font-bold text-navy">{a.filename}</p>
                        <Button size="sm" icon={<Download className="h-4 w-4" />} disabledReason={a.scan_status !== "clean" ? "Tệp bị từ chối khi quét" : null} onClick={download}>Tải (link tạm 10 phút)</Button>
                      </div>
                      {a.problem ? <Notice tone="warning" title="Chưa đưa vào lệnh xuất bản được">{a.problem}. {dd.rights_check.reason ?? ""}</Notice> : null}
                      <KeyValue items={[
                        { label: "Kích thước", value: `${a.width ?? "?"}×${a.height ?? "?"} px · ${bytesText(a.bytes)}` },
                        { label: "Định dạng", value: a.mime_type },
                        { label: "Checksum", value: <code className="text-[11px]">{a.checksum.slice(0, 22)}…</code> },
                        { label: "Người tải lên", value: a.uploaded_by_name ?? "N/A" },
                        { label: "Quét an toàn", value: a.scan_status === "clean" ? "Sạch" : a.scan_status }
                      ]} />
                      <section className="space-y-3">
                        <h3 className="text-sm font-bold text-navy">Quyền sử dụng</h3>
                        <ProblemNotice error={saveRights.error} />
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-1">
                          <Field label="Loại license" htmlFor="r-type"><Select id="r-type" value={rights.license_type} disabled={ro} onChange={(e) => setRights({ ...rights, license_type: e.target.value })}>{Object.entries(LICENSE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
                          <Field label="Số hợp đồng / mã license" htmlFor="r-ref" hint="Bắt buộc với ảnh có hợp đồng hoặc stock"><Input id="r-ref" value={rights.license_ref} disabled={ro} onChange={(e) => setRights({ ...rights, license_ref: e.target.value })} /></Field>
                          <Field label="Hạn license" htmlFor="r-exp"><Input id="r-exp" type="date" value={rights.license_expires} disabled={ro} onChange={(e) => setRights({ ...rights, license_expires: e.target.value })} /></Field>
                          <Field label="Người tạo / nguồn ảnh" htmlFor="r-creator"><Input id="r-creator" value={rights.creator} disabled={ro} onChange={(e) => setRights({ ...rights, creator: e.target.value })} /></Field>
                        </div>
                        <Checkbox label="Hạn chế sử dụng" description="Không đưa vào bài công khai" checked={rights.restricted} disabled={ro} onChange={(v) => setRights({ ...rights, restricted: v })} />
                        <Button size="sm" variant="primary" loading={saveRights.pending} disabledReason={ro ? "Cần quyền quản lý media" : a.scan_status !== "clean" ? "Tệp bị từ chối khi quét" : null} onClick={() => saveRights.run()}>Lưu quyền (v{a.version})</Button>
                      </section>
                      <section className="space-y-3">
                        <h3 className="text-sm font-bold text-navy">Alt text</h3>
                        <ProblemNotice error={saveAlt.error} />
                        <Checkbox label="Ảnh trang trí" description="Alt rỗng là hợp lệ cho ảnh không mang thông tin" checked={alt.decorative} disabled={ro} onChange={(v) => setAlt({ ...alt, decorative: v })} />
                        {!alt.decorative ? <Field label="Mô tả ảnh theo ngữ cảnh" htmlFor="r-alt" hint="Không nhồi từ khoá"><Textarea id="r-alt" rows={2} value={alt.alt_text} disabled={ro} onChange={(e) => setAlt({ ...alt, alt_text: e.target.value })} /></Field> : null}
                        <Button size="sm" loading={saveAlt.pending} disabledReason={ro ? "Cần quyền quản lý media" : !alt.decorative && !alt.alt_text.trim() ? "Nhập mô tả hoặc đánh dấu ảnh trang trí" : null} onClick={() => saveAlt.run()}>Lưu alt</Button>
                      </section>
                      <section className="space-y-2">
                        <h3 className="text-sm font-bold text-navy">Nơi đang dùng</h3>
                        <ProblemNotice error={detach.error ?? doAttach.error} />
                        {dd.usages.length ? (
                          <ul className="space-y-1.5">
                            {dd.usages.map((u) => (
                              <li key={u.id} className="flex items-center justify-between gap-2 text-sm">
                                <span className="min-w-0"><Link href={`/content/${u.content_id}/edit`} className="text-primary hover:underline">{u.title}</Link><span className="block text-xs text-muted">{u.block_id ? `Block ${u.block_id}` : "Cả bài"}{u.outdated_revision ? " · gắn từ revision cũ" : ""}</span></span>
                                <span className="flex items-center gap-1"><StateBadge state={u.state} /><Button size="sm" variant="ghost" aria-label="Gỡ khỏi bài" icon={<Unlink className="h-4 w-4" />} loading={detach.pending} disabledReason={dd.can.attach ? null : "Cần quyền sửa nội dung hoặc quản lý media"} onClick={() => detach.run(u.id)} /></span>
                              </li>
                            ))}
                          </ul>
                        ) : <p className="text-sm text-muted">Chưa dùng trong bài nào.</p>}
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_120px] xl:grid-cols-1">
                          <Select aria-label="Chọn bài để gắn ảnh" value={attach.content_id} onChange={(e) => setAttach({ ...attach, content_id: e.target.value })} disabled={!dd.can.attach}><option value="">Chọn bài đang soạn…</option>{dd.attachable_contents.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</Select>
                          <Input aria-label="Block (tuỳ chọn)" placeholder="Block, ví dụ b3" value={attach.block_id} onChange={(e) => setAttach({ ...attach, block_id: e.target.value })} disabled={!dd.can.attach} />
                        </div>
                        <Button size="sm" icon={<Link2 className="h-4 w-4" />} loading={doAttach.pending} disabledReason={!dd.can.attach ? "Cần quyền sửa nội dung hoặc quản lý media" : a.scan_status !== "clean" ? "Tệp bị từ chối khi quét" : !attach.content_id ? "Chọn bài" : null} onClick={() => doAttach.run()}>Gắn vào bài</Button>
                      </section>
                      <section>
                        <h3 className="mb-1 text-sm font-bold text-navy">Biến thể</h3>
                        {dd.variants.length ? <ul className="space-y-1 text-sm">{dd.variants.map((v) => <li key={v.id} className="flex justify-between gap-2"><span>{v.label}</span><span className="text-muted">{v.width}×{v.height} · {v.format} · {bytesText(v.bytes)}</span></li>)}</ul> : <p className="text-sm text-muted">Chưa có biến thể.</p>}
                        <Button className="mt-2" size="sm" disabledReason="Chưa có bộ xử lý ảnh (resize) trong bản pilot">Tạo biến thể</Button>
                      </section>
                      {dd.audit.length ? (
                        <section>
                          <h3 className="mb-1 text-sm font-bold text-navy">Lịch sử</h3>
                          <ul className="space-y-1 text-xs text-muted">{dd.audit.map((x) => <li key={x.id}>{dateTime(x.occurred_at)} · {x.actor_name}: {x.summary}</li>)}</ul>
                        </section>
                      ) : null}
                    </div>
                  );
                }}
              </ApiState>
            )}
          </Card>
        </div>
      </div>

      <Modal open={uploadOpen} onClose={() => setUploadOpen(false)} title="Tải ảnh lên" footer={<>
        <Button onClick={() => setUploadOpen(false)}>Huỷ</Button>
        <Button variant="primary" loading={upload.pending} disabledReason={!up.file ? "Chọn tệp" : up.file.size > (state.data?.limits.max_bytes ?? 5242880) ? "Tệp vượt 5MB" : !(state.data?.limits.mime_types ?? []).includes(up.file.type) ? "Chỉ nhận PNG, JPEG, WEBP, GIF" : !up.decorative && !up.alt.trim() ? "Nhập alt hoặc đánh dấu ảnh trang trí" : null} onClick={() => upload.run()}>Tải lên</Button>
      </>}>
        <div className="space-y-4">
          <ProblemNotice error={upload.error} />
          <Field label="Tệp ảnh" required htmlFor="u-file" hint="PNG, JPEG, WEBP, GIF tối đa 5MB. Hệ thống kiểm tra nội dung tệp (magic bytes), không tin phần mở rộng.">
            <input id="u-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={(e) => setUp({ ...up, file: e.target.files?.[0] ?? null })} className="block w-full text-sm" />
          </Field>
          {up.file ? <p className="text-xs text-muted">{up.file.name} · {up.file.type || "không rõ loại"} · {bytesText(up.file.size)}</p> : null}
          <Checkbox label="Ảnh trang trí (alt rỗng)" checked={up.decorative} onChange={(v) => setUp({ ...up, decorative: v })} />
          {!up.decorative ? <Field label="Alt text" htmlFor="u-alt"><Input id="u-alt" value={up.alt} onChange={(e) => setUp({ ...up, alt: e.target.value })} /></Field> : null}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Loại license" htmlFor="u-lic" hint="Chưa rõ: ảnh bị chặn khi xuất bản"><Select id="u-lic" value={up.license_type} onChange={(e) => setUp({ ...up, license_type: e.target.value })}>{Object.entries(LICENSE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
            <Field label="Mã license" htmlFor="u-ref"><Input id="u-ref" value={up.license_ref} onChange={(e) => setUp({ ...up, license_ref: e.target.value })} /></Field>
            <Field label="Hạn license" htmlFor="u-exp"><Input id="u-exp" type="date" value={up.license_expires} onChange={(e) => setUp({ ...up, license_expires: e.target.value })} /></Field>
            <Field label="Người tạo / nguồn" htmlFor="u-creator"><Input id="u-creator" value={up.creator} onChange={(e) => setUp({ ...up, creator: e.target.value })} /></Field>
          </div>
        </div>
      </Modal>
    </div>
  );
}
