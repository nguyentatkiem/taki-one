"use client";
/**
 * M11 Phân khúc khách hàng: điều kiện AND/OR trên trường cho phép, loại tĩnh hoặc động (tính lại theo lịch), số khớp và mẫu
 * theo quyền người xem, quyền dùng (riêng/đội/toàn doanh nghiệp). Số đủ điều kiện nhận tin là ước tính tại thời điểm xem;
 * hệ thống kiểm tra lại ngay trước khi gửi. Hành động chính: Lưu phân khúc.
 */
import * as React from "react";
import Link from "next/link";
import { Layers, Plus, RefreshCw, Save, Trash2, X } from "lucide-react";
import { Button, Card, DataTable, Field, Input, Notice, Select, StatusBadge, Textarea, useToast, type Column } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { EmptyHint, MemberPicker, VersionConflict, type MemberLite } from "@/components/common";
import { api, ApiError, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { dmy, timeOf } from "@/lib/format";
import { ELIG, fieldErr, LifecyclePill } from "@/components/g2-common";

interface FieldDef { key: string; label: string; type: "enum" | "text" | "member" | "team" | "product" | "bool" | "number" | "date"; ops: string[]; options?: { value: string; label: string }[]; hint?: string; op_labels: { op: string; label: string }[] }
interface Catalog { fields: FieldDef[]; schedules: { value: string; label: string }[]; visibilities: { value: string; label: string }[] }
interface Cond { field: string; op: string; value: string | number | boolean | string[] }
interface Group { op: "and" | "or"; conditions: (Cond | Group)[] }
interface SegRow { id: string; name: string; description: string | null; kind: string; visibility: string; owner: MemberLite | null; refresh_schedule: string | null; visible_count: number; total_count: number | null; last_computed_at: string | null; version: number; can_edit: boolean }
interface Sample { id: string; code: string; display_name: string; kind_label: string; region: string | null; lifecycle: string; lifecycle_label: string; owner: MemberLite | null; open_opportunities: number; interest: string | null; contact_status: string; link: string }
interface Elig { channel: string; purpose: string; allowed: number; needs_confirmation: number; blocked: number; as_of: string; note: string }
interface Detail { segment: SegRow & { definition: Group; team_id: string | null }; visible_count: number; eligibility: Elig; members: Sample[] }
interface Preview { matched_visible: number; eligibility: Elig; sample: Sample[] }
interface Ref { teams: { id: string; name: string }[]; products: { id: string; name: string }[] }

const isGroup = (x: Cond | Group): x is Group => Array.isArray((x as Group).conditions);
const VIS: Record<string, string> = { private: "Riêng tôi", team: "Đội", tenant: "Toàn doanh nghiệp" };
const emptyDef = (): Group => ({ op: "and", conditions: [{ field: "region", op: "eq", value: "" }] });

function defaultValue(f: FieldDef | undefined, op: string): Cond["value"] {
  if (!f) return "";
  if (op === "in") return [];
  if (f.type === "bool") return true;
  if (f.type === "number") return 30;
  if (f.options?.length) return f.options[0].value;
  return "";
}

function ValueInput({ cond, def, refData, onChange, id }: { cond: Cond; def: FieldDef | undefined; refData: Ref | null; onChange: (v: Cond["value"]) => void; id: string }) {
  const opts = def?.type === "product" ? (refData?.products ?? []).map((p) => ({ value: p.id, label: p.name })) : def?.type === "team" ? (refData?.teams ?? []).map((t) => ({ value: t.id, label: t.name })) : def?.options ?? [];
  if (cond.op === "in" && (opts.length || def?.type === "text")) {
    if (!opts.length) return <Input id={id} aria-label="Giá trị (phân cách dấu phẩy)" value={Array.isArray(cond.value) ? cond.value.join(", ") : ""} onChange={(e) => onChange(e.target.value.split(",").map((s) => s.trim()).filter(Boolean))} placeholder="Hà Nội, TP.HCM" />;
    const cur = Array.isArray(cond.value) ? cond.value : [];
    return (
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Chọn giá trị">
        {opts.map((o) => <button key={o.value} type="button" aria-pressed={cur.includes(o.value)} onClick={() => onChange(cur.includes(o.value) ? cur.filter((x) => x !== o.value) : [...cur, o.value])} className={`rounded-md border px-2 py-1 text-xs font-semibold ${cur.includes(o.value) ? "border-primary bg-primary-soft text-primary" : "border-border-strong text-muted"}`}>{o.label}</button>)}
      </div>
    );
  }
  if (def?.type === "member") return <MemberPicker value={[]} onChange={(m) => m[0] && onChange(cond.op === "in" ? [...(Array.isArray(cond.value) ? cond.value : []), m[0].id] : m[0].id)} label="Chọn người phụ trách" placeholder={typeof cond.value === "string" && cond.value ? `Đã chọn: ${cond.value}` : "Chọn người"} />;
  if (def?.type === "bool") return <Select id={id} aria-label="Giá trị" value={String(cond.value)} onChange={(e) => onChange(e.target.value === "true")}><option value="true">Có</option><option value="false">Không</option></Select>;
  if (def?.type === "number") return <Input id={id} aria-label="Số ngày" type="number" min={0} max={3650} value={String(cond.value)} onChange={(e) => onChange(Number(e.target.value))} />;
  if (def?.type === "date") return <Input id={id} aria-label="Ngày" type="date" value={String(cond.value)} onChange={(e) => onChange(e.target.value)} />;
  if (opts.length) return <Select id={id} aria-label="Giá trị" value={String(cond.value)} onChange={(e) => onChange(e.target.value)}>{opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select>;
  return <Input id={id} aria-label="Giá trị" value={String(cond.value ?? "")} onChange={(e) => onChange(e.target.value)} placeholder={def?.hint ?? "Nhập giá trị"} />;
}

function CondRow({ cond, cat, refData, onChange, onRemove, path, errors }: { cond: Cond; cat: Catalog; refData: Ref | null; onChange: (c: Cond) => void; onRemove: () => void; path: string; errors?: Record<string, string> }) {
  const def = cat.fields.find((f) => f.key === cond.field);
  const err = fieldErr(errors, `${path}.field`, `${path}.op`, `${path}.value`);
  return (
    <div className="rounded-md border border-border bg-surface p-2">
      <div className="grid gap-2 md:grid-cols-[minmax(0,1.3fr)_minmax(0,0.8fr)_minmax(0,1.6fr)_auto]">
        <Select aria-label="Trường" value={cond.field} onChange={(e) => { const f = cat.fields.find((x) => x.key === e.target.value); const op = f?.ops[0] ?? "eq"; onChange({ field: e.target.value, op, value: defaultValue(f, op) }); }}>{cat.fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</Select>
        <Select aria-label="Toán tử" value={cond.op} onChange={(e) => onChange({ ...cond, op: e.target.value, value: defaultValue(def, e.target.value) })}>{(def?.op_labels ?? []).map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}</Select>
        <ValueInput id={`v-${path}`} cond={cond} def={def} refData={refData} onChange={(v) => onChange({ ...cond, value: v })} />
        <Button size="sm" variant="ghost" aria-label="Bỏ điều kiện" icon={<X className="h-4 w-4" />} onClick={onRemove} />
      </div>
      {err ? <p className="mt-1 text-xs text-danger" role="alert">{err}</p> : null}
    </div>
  );
}

function OpToggle({ value, onChange, label }: { value: "and" | "or"; onChange: (v: "and" | "or") => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-md border border-border-strong p-0.5">
      {(["and", "or"] as const).map((o) => <button key={o} type="button" role="radio" aria-checked={value === o} onClick={() => onChange(o)} className={`rounded px-3 py-1 text-xs font-bold ${value === o ? "bg-primary text-white" : "text-muted"}`}>{o === "and" ? "VÀ (AND)" : "HOẶC (OR)"}</button>)}
    </div>
  );
}

function Builder({ def, setDef, cat, refData, errors }: { def: Group; setDef: (g: Group) => void; cat: Catalog; refData: Ref | null; errors?: Record<string, string> }) {
  const upd = (i: number, c: Cond | Group) => setDef({ ...def, conditions: def.conditions.map((x, j) => (j === i ? c : x)) });
  const rm = (i: number) => setDef({ ...def, conditions: def.conditions.filter((_, j) => j !== i) });
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-sm"><span className="text-muted">Khớp</span><OpToggle value={def.op} onChange={(op) => setDef({ ...def, op })} label="Cách kết hợp điều kiện" /><span className="text-muted">các điều kiện sau</span></div>
      {def.conditions.map((c, i) => isGroup(c) ? (
        <div key={i} className="space-y-2 rounded-lg border border-dashed border-primary/50 bg-primary-soft/30 p-3">
          <div className="flex items-center justify-between gap-2"><span className="flex items-center gap-2 text-sm"><span className="font-semibold text-navy">Nhóm</span><OpToggle value={c.op} onChange={(op) => upd(i, { ...c, op })} label="Cách kết hợp trong nhóm" /></span><Button size="sm" variant="ghost" icon={<Trash2 className="h-4 w-4" />} onClick={() => rm(i)}>Bỏ nhóm</Button></div>
          {c.conditions.map((x, j) => <CondRow key={j} path={`conditions.${i}.conditions.${j}`} errors={errors} cond={x as Cond} cat={cat} refData={refData} onChange={(nc) => upd(i, { ...c, conditions: c.conditions.map((y, k) => (k === j ? nc : y)) })} onRemove={() => upd(i, { ...c, conditions: c.conditions.filter((_, k) => k !== j) })} />)}
          <Button size="sm" variant="ghost" icon={<Plus className="h-4 w-4" />} onClick={() => upd(i, { ...c, conditions: [...c.conditions, { field: "region", op: "eq", value: "" }] })}>Thêm điều kiện vào nhóm</Button>
        </div>
      ) : <CondRow key={i} path={`conditions.${i}`} errors={errors} cond={c} cat={cat} refData={refData} onChange={(nc) => upd(i, nc)} onRemove={() => rm(i)} />)}
      {fieldErr(errors, "conditions") ? <p className="text-xs text-danger" role="alert">{fieldErr(errors, "conditions")}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setDef({ ...def, conditions: [...def.conditions, { field: "region", op: "eq", value: "" }] })}>Thêm điều kiện</Button>
        <Button size="sm" variant="ghost" icon={<Plus className="h-4 w-4" />} onClick={() => setDef({ ...def, conditions: [...def.conditions, { op: def.op === "and" ? "or" : "and", conditions: [{ field: "region", op: "eq", value: "" }] }] })}>Thêm nhóm {def.op === "and" ? "HOẶC" : "VÀ"}</Button>
      </div>
    </div>
  );
}

export default function SegmentsPage() {
  const toast = useToast();
  const { can, session } = useSession();
  const [url, setUrl] = useUrlState({ id: "" });
  const list = useApi<SegRow[]>("/segments");
  const cat = useApi<Catalog>("/segments/fields");
  const ref = useApi<Ref>("/reference");
  const detail = useApi<Detail>(url.id ? `/segments/${url.id}` : null);
  const [form, setForm] = React.useState({ name: "", description: "", kind: "dynamic", schedule: "daily", visibility: "private" });
  const [def, setDef] = React.useState<Group>(emptyDef());
  const [members, setMembers] = React.useState<{ id: string; display_name: string; code: string }[]>([]);
  const [pick, setPick] = React.useState("");
  const [found, setFound] = React.useState<{ id: string; code: string; display_name: string }[]>([]);
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [pvErr, setPvErr] = React.useState<ApiError | null>(null);
  const [channel, setChannel] = React.useState("email");
  const existing = url.id ? detail.data?.segment ?? null : null;

  React.useEffect(() => {
    if (!detail.data) return;
    const s = detail.data.segment;
    setForm({ name: s.name, description: s.description ?? "", kind: s.kind, schedule: s.refresh_schedule ?? "daily", visibility: s.visibility });
    setDef(s.kind === "dynamic" ? s.definition : emptyDef());
    setMembers(detail.data.members.map((m) => ({ id: m.id, display_name: m.display_name, code: m.code })));
  }, [detail.data]);

  React.useEffect(() => {
    if (pick.trim().length < 2) { setFound([]); return; }
    const t = setTimeout(() => api.get<{ id: string; code: string; display_name: string }[]>(`/customers-lookup?q=${encodeURIComponent(pick)}`).then((r) => setFound(r.data)).catch(() => setFound([])), 200);
    return () => clearTimeout(t);
  }, [pick]);

  // Xem trước theo quyền người xem (tự động khi đổi điều kiện)
  React.useEffect(() => {
    if (!session?.current) return;
    const t = setTimeout(() => {
      const body = form.kind === "dynamic" ? { kind: "dynamic", definition: def, channel } : { kind: "static", customer_ids: members.map((m) => m.id), channel };
      api.post<Preview>("/segments/preview", body).then((r) => { setPreview(r.data); setPvErr(null); }).catch((e) => setPvErr(e as ApiError));
    }, 400);
    return () => clearTimeout(t);
  }, [def, form.kind, members, channel, session?.current]);

  const save = useAction(async (key) => {
    if (existing) {
      await api.patch(`/segments/${existing.id}`, { expected_version: existing.version, name: form.name, description: form.description || null, visibility: form.visibility, ...(form.kind === "dynamic" ? { definition: def, refresh_schedule: form.schedule } : {}) }, key);
      if (form.kind === "static") {
        const before = new Set(detail.data!.members.map((m) => m.id));
        const now = new Set(members.map((m) => m.id));
        const add = [...now].filter((x) => !before.has(x));
        const remove = [...before].filter((x) => !now.has(x));
        if (add.length || remove.length) await api.post(`/segments/${existing.id}/members`, { add, remove }, `${key}-m`);
      }
      toast.push({ tone: "success", title: "Đã lưu phân khúc" });
      detail.reload();
    } else {
      const r = await api.post<{ id: string }>("/segments", { name: form.name, description: form.description || null, kind: form.kind, visibility: form.visibility, ...(form.kind === "dynamic" ? { definition: def, refresh_schedule: form.schedule } : { customer_ids: members.map((m) => m.id) }) }, key);
      toast.push({ tone: "success", title: "Đã tạo phân khúc" });
      setUrl({ id: r.data.id });
    }
    list.reload();
  }, { silent: true });
  const recompute = useAction(async (key) => { await api.post(`/segments/${existing!.id}/recompute`, {}, key); toast.push({ tone: "success", title: "Đã tính lại phân khúc" }); detail.reload(); list.reload(); });

  const canSave = can("segment.manage") && (!existing || existing.can_edit);
  const saveReason = url.id && !detail.data ? "Đang tải phân khúc" : !can("segment.manage") ? "Vai trò của bạn không được lưu phân khúc" : existing && !existing.can_edit ? "Bạn chỉ được xem phân khúc này" : form.name.trim().length < 3 ? "Nhập tên phân khúc" : form.kind === "static" && !members.length ? "Thêm ít nhất một khách" : null;
  const shown: Sample[] = existing && form.kind === "static" ? detail.data?.members ?? [] : preview?.sample ?? [];
  const elig = preview?.eligibility;
  const columns: Column<Sample>[] = [
    { key: "name", header: "Khách hàng", cell: (r) => <span><Link href={r.link} className="font-semibold text-navy hover:text-primary">{r.display_name}</Link><span className="block text-xs text-muted">{r.code} · {r.kind_label}{r.region ? ` · ${r.region}` : ""}</span></span> },
    { key: "lifecycle", header: "Vòng đời", cell: (r) => <LifecyclePill value={r.lifecycle} labelText={r.lifecycle_label} /> },
    { key: "interest", header: "Nhu cầu", cell: (r) => r.interest ?? <span className="text-muted">Chưa rõ</span> },
    { key: "owner", header: "Phụ trách", cell: (r) => r.owner?.display_name ?? "Chưa xác định" },
    { key: "contact", header: "Liên hệ", cell: (r) => <StatusBadge tone={ELIG[r.contact_status]?.tone ?? "neutral"}>{ELIG[r.contact_status]?.label ?? r.contact_status}</StatusBadge> }
  ];

  return (
    <div>
      <PageHeader code="M11" title="Phân khúc khách hàng" subtitle="Điều kiện AND OR · Theo quyền và phạm vi được cấp" actions={<>
        <Button icon={<Plus className="h-4 w-4" />} onClick={() => { setUrl({ id: null }); setForm({ name: "", description: "", kind: "dynamic", schedule: "daily", visibility: "private" }); setDef(emptyDef()); setMembers([]); }}>Phân khúc mới</Button>
        <Button variant="primary" icon={<Save className="h-4 w-4" />} loading={save.pending} disabledReason={saveReason} onClick={() => save.run()}>Lưu phân khúc</Button>
      </>} />
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[280px_minmax(0,1fr)_340px]">
        <Card title="Phân khúc của bạn" bodyClassName="p-0">
          <ApiState state={list} skeletonRows={4}>
            {(rows) => rows.length ? (
              <ul className="divide-y divide-border">
                {rows.map((s) => (
                  <li key={s.id}>
                    <button type="button" onClick={() => setUrl({ id: s.id })} className={`block w-full px-4 py-3 text-left hover:bg-subtle ${url.id === s.id ? "bg-primary-soft/60" : ""}`}>
                      <span className="block font-semibold text-navy">{s.name}</span>
                      <span className="block text-xs text-muted">{s.kind === "dynamic" ? "Động" : "Tĩnh"} · {VIS[s.visibility]} · {s.owner?.display_name}</span>
                      <span className="block text-xs text-muted">{s.visible_count} khách bạn được xem{s.total_count !== null ? ` / ${s.total_count} toàn doanh nghiệp` : ""}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <EmptyHint icon={<Layers className="h-6 w-6" />} title="Chưa có phân khúc bạn được xem" />}
          </ApiState>
        </Card>

        <Card title="Điều kiện phân khúc" subtitle={existing ? `Phiên bản ${existing.version}${existing.last_computed_at ? ` · tính lần cuối ${timeOf(existing.last_computed_at)} ${dmy(existing.last_computed_at)}` : ""}` : "Phân khúc mới"} actions={existing && form.kind === "dynamic" ? <Button size="sm" icon={<RefreshCw className="h-4 w-4" />} loading={recompute.pending} disabledReason={existing.can_edit ? null : "Bạn chỉ được xem phân khúc này"} onClick={() => recompute.run()}>Tính lại ngay</Button> : null}>
          {url.id && detail.error ? <Notice tone="danger" title={detail.error.status === 404 ? "Không tìm thấy phân khúc trong phạm vi của bạn" : detail.error.message} /> : null}
          {save.error?.code === "VERSION_CONFLICT" ? <div className="mb-3"><VersionConflict onReload={() => detail.reload()} /></div> : save.error ? <div className="mb-3"><Notice tone="danger" title={save.error.message} /></div> : null}
          {!cat.data ? <p className="text-sm text-muted">Đang tải danh mục trường…</p> : (
            <div className="space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Tên" htmlFor="sg-name" required error={fieldErr(save.error?.fieldErrors, "name")}><Input id="sg-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="CEO quan tâm Coaching AI" /></Field>
                <Field label="Loại" htmlFor="sg-kind"><Select id="sg-kind" value={form.kind === "dynamic" ? `dynamic:${form.schedule}` : "static"} disabled={Boolean(existing)} onChange={(e) => { const [k, s] = e.target.value.split(":"); setForm({ ...form, kind: k, schedule: s ?? form.schedule }); }}>{cat.data.schedules.map((s) => <option key={s.value} value={`dynamic:${s.value}`}>Động · {s.label}</option>)}<option value="static">Tĩnh (danh sách chọn tay)</option></Select></Field>
                <Field label="Quyền dùng" htmlFor="sg-vis" hint="Toàn doanh nghiệp chỉ dành cho trưởng nhóm, giám đốc"><Select id="sg-vis" value={form.visibility} onChange={(e) => setForm({ ...form, visibility: e.target.value })}>{cat.data.visibilities.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}</Select></Field>
                <Field label="Mô tả" htmlFor="sg-desc"><Textarea id="sg-desc" rows={1} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
              </div>
              {form.kind === "dynamic" ? <Builder def={def} setDef={setDef} cat={cat.data} refData={ref.data} errors={save.error?.fieldErrors ?? pvErr?.fieldErrors} /> : (
                <div className="space-y-2">
                  <Field label="Thêm khách vào danh sách" htmlFor="sg-pick"><Input id="sg-pick" value={pick} onChange={(e) => setPick(e.target.value)} placeholder="Tìm theo tên, mã khách" /></Field>
                  {found.length ? <ul className="max-h-40 divide-y divide-border overflow-y-auto rounded-md border border-border">{found.filter((x) => !members.some((m) => m.id === x.id)).map((x) => <li key={x.id}><button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-subtle" onClick={() => { setMembers((m) => [...m, x]); setPick(""); }}>{x.code} · {x.display_name}</button></li>)}</ul> : null}
                  <div className="flex flex-wrap gap-1.5">{members.map((m) => <span key={m.id} className="inline-flex items-center gap-1 rounded-full bg-primary-soft px-2 py-0.5 text-xs text-navy">{m.display_name}<button type="button" aria-label={`Bỏ ${m.display_name}`} onClick={() => setMembers((x) => x.filter((y) => y.id !== m.id))}><X className="h-3 w-3" /></button></span>)}</div>
                  <p className="text-xs text-muted">Chỉ thêm được khách bạn được xem; khách ngoài phạm vi của người khác vẫn giữ nguyên trong danh sách.</p>
                </div>
              )}
            </div>
          )}
        </Card>

        <Card title="Xem trước kết quả" subtitle="Theo quyền của bạn">
          {pvErr && pvErr.code !== "VALIDATION_FAILED" ? <Notice tone="danger" title={pvErr.message} /> : null}
          <p className="text-[44px] font-extrabold leading-none text-primary tabular-nums">{preview ? preview.matched_visible : "…"}</p>
          <p className="mt-1 text-sm text-muted">Khách khớp điều kiện trong phạm vi bạn được xem{existing?.total_count !== null && existing?.total_count !== undefined ? ` · ${existing.total_count} toàn doanh nghiệp (lần tính gần nhất)` : ""}</p>
          <Field label="Kênh ước tính" htmlFor="sg-ch" className="mt-4"><Select id="sg-ch" value={channel} onChange={(e) => setChannel(e.target.value)}><option value="email">Email tiếp thị</option><option value="zalo">Zalo tiếp thị</option><option value="sms">SMS tiếp thị</option></Select></Field>
          {elig ? (
            <dl className="mt-3 divide-y divide-border text-sm">
              <div className="flex justify-between py-2"><dt className="text-muted">Được phép liên hệ</dt><dd className="font-bold text-success tabular-nums">{elig.allowed}</dd></div>
              <div className="flex justify-between py-2"><dt className="text-muted">Cần xác nhận</dt><dd className="font-bold text-warning tabular-nums">{elig.needs_confirmation}</dd></div>
              <div className="flex justify-between py-2"><dt className="text-muted">Không liên hệ</dt><dd className="font-bold text-danger tabular-nums">{elig.blocked}</dd></div>
            </dl>
          ) : null}
          {elig ? <p className="mt-2 text-xs text-muted">{elig.note}. Tính lúc {timeOf(elig.as_of)} {dmy(elig.as_of)}.</p> : null}
        </Card>
      </div>
      <Card className="mt-5" title="Khách trong phân khúc" subtitle={existing && form.kind === "static" ? "Danh sách đã lưu (chỉ khách bạn được xem)" : "Mẫu tối đa 10 khách theo điều kiện hiện tại"}>
        <DataTable caption="Khách trong phân khúc" columns={columns} rows={shown} rowKey={(r) => r.id} empty={<EmptyHint title="Chưa có khách khớp trong phạm vi bạn được xem" />}
          mobileCard={(r) => <div className="flex items-start justify-between gap-2"><span><Link href={r.link} className="font-semibold text-navy">{r.display_name}</Link><span className="block text-sm text-muted">{r.interest ?? r.kind_label}</span></span><StatusBadge tone={ELIG[r.contact_status]?.tone ?? "neutral"}>{ELIG[r.contact_status]?.label}</StatusBadge></div>} />
        {existing ? <Link href={`/customers?segment_id=${existing.id}`} className="mt-3 inline-block text-sm text-primary hover:underline">Mở danh sách khách theo phân khúc này</Link> : null}
      </Card>
    </div>
  );
}
