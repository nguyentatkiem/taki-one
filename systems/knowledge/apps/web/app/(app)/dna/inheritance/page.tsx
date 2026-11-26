"use client";
/**
 * M17 DNA phòng ban và thương hiệu: kế thừa Công ty → thương hiệu → phòng ban → mục đích agent.
 * Bảng "Nội dung và tình trạng hiện tại" (giá trị gốc, phần bổ sung, ngoại lệ đề xuất), giá trị hiệu lực theo tầng + nguồn kế thừa,
 * "So sánh phần ghi đè" giữa hai tầng, đề xuất bổ sung/ghi đè (trường khoá/luật cấm → bị chặn, lưu đề xuất ngoại lệ chờ chủ sở hữu DNA).
 */
import * as React from "react";
import Link from "next/link";
import { GitCompareArrows, Plus } from "lucide-react";
import { Button, Card, Field, Input, Modal, Notice, Select, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DemoDataBadge, EmptyHint, NoteBox, RiskConfirm, TimeText, useStepUp, type MemberLite } from "@/components/common";
import { LabelChip, type Labelled } from "@/components/g3-dna";
import { api, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface Layer { id: string; level: string; level_label: string; name: string; depth: number; parent_layer_id: string | null; org_unit: { id: string; name: string } | null; agent: { id: string; name: string } | null }
interface FieldDef { key: string; pillar: string; pillar_name: string; label: string; description: string; override_mode: string; is_prohibition: boolean; rule: Labelled }
interface CellView { layer_id: string; field_key: string; value: string | null; value_state: string; value_label: string; origin_layer_id: string | null; origin_layer_name: string | null; origin_label: string; inherited: boolean; statements: { id: string; code: string; status: string }[]; appends: { override_id: string; layer_id: string; value: string }[]; override: { override_id: string; value: string } | null; exceptions: { override_id: string; value: string; status: string; blocked_reason: string | null }[]; ignored: { id: string; code: string; reason: string }[] }
interface Entry { id: string; kind: string; layer_id: string; layer_name: string; field_key: string; title: string; detail: string; rule: Labelled; status: Labelled; owner: MemberLite | null; override_id?: string; statement_ids?: string[] }
interface OverrideView { id: string; layer: { id: string; name: string; level_label: string } | null; field: { key: string; label: string; rule: Labelled }; mode: string; mode_label: string; value: string; status: Labelled; blocked_reason: string | null; proposal_reason: string | null; decision_reason: string | null; proposed_by: MemberLite | null; decided_by: MemberLite | null; decided_at: string | null; created_at: string; version: number }
interface InheritanceData { layers: Layer[]; fields: FieldDef[]; cells: CellView[]; entries: Entry[]; overrides: OverrideView[]; pending_exceptions: number; can: { propose: boolean; decide: boolean }; rule: string }
interface CompareData { base: { id: string; name: string }; target: { id: string; name: string }; rows: { field_key: string; label: string; rule: Labelled; base: CellView; target: CellView; difference: Labelled; added: string[]; note: string }[]; changed: number }

const STATUS_FILTERS = [
  { key: "", label: "Theo trạng thái: tất cả" },
  { key: "locked", label: "Kế thừa bắt buộc" },
  { key: "append", label: "Cho phép bổ sung" },
  { key: "exception", label: "Ngoại lệ đề xuất" },
  { key: "unconfirmed", label: "Chưa xác nhận" },
  { key: "conflict", label: "Mâu thuẫn" }
];

function matchStatus(e: Entry, f: string): boolean {
  if (!f) return true;
  if (f === "locked") return e.kind === "base" && (e.rule.key === "locked" || e.rule.key === "prohibition");
  if (f === "append") return e.rule.key === "append" && e.kind !== "exception";
  if (f === "exception") return e.kind === "exception";
  if (f === "unconfirmed") return e.status.key === "unconfirmed";
  if (f === "conflict") return e.status.key === "conflict";
  return true;
}

export default function InheritancePage() {
  const toast = useToast();
  const online = useOnline();
  const { session } = useSession();
  const [url, setUrl] = useUrlState({ layer: "", status: "", owner: "", exception: "" });
  const state = useApi<InheritanceData>("/dna/inheritance");
  useRealtime(["dna.updated", "resync"], () => state.reload());
  const { ensure, dialog } = useStepUp();
  const [cmpOpen, setCmpOpen] = React.useState(false);
  const [base, setBase] = React.useState("lay_company");
  const [target, setTarget] = React.useState("");
  const cmp = useApi<CompareData>(cmpOpen && target ? `/dna/inheritance/compare?base=${encodeURIComponent(base)}&target=${encodeURIComponent(target)}` : null);
  const [viewLayer, setViewLayer] = React.useState("");
  // Đề xuất
  const [propOpen, setPropOpen] = React.useState(false);
  const [pLayer, setPLayer] = React.useState("");
  const [pField, setPField] = React.useState("");
  const [pMode, setPMode] = React.useState("append");
  const [pValue, setPValue] = React.useState("");
  const [pReason, setPReason] = React.useState("");
  const [blocked, setBlocked] = React.useState<{ message: string; proposal_id: string | null } | null>(null);
  const [pErr, setPErr] = React.useState<ApiError | null>(null);
  const propose = useAction(async (key: string) => api.post("/dna/overrides", { layer_id: pLayer, field_key: pField, mode: pMode, value: pValue.trim(), reason: pReason.trim() }, key), { silent: true });
  React.useEffect(() => {
    const e = propose.error;
    if (!e) return;
    if (e.code === "OVERRIDE_FORBIDDEN") setBlocked({ message: e.message, proposal_id: (e.details?.proposal_id as string | undefined) ?? null });
    else setPErr(e);
    state.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [propose.error]);
  // Quyết định ngoại lệ
  const [decision, setDecision] = React.useState<{ o: OverrideView; d: "approve" | "reject" } | null>(null);
  const decide = useAction(async (key: string, o: OverrideView, d: "approve" | "reject", reason: string) => api.post(`/dna/overrides/${o.id}/decide`, { decision: d, reason, expected_version: o.version }, key));

  React.useEffect(() => {
    const d = state.data;
    if (!d) return;
    if (!target) setTarget(d.layers[d.layers.length - 1]?.id ?? "");
    if (!viewLayer) setViewLayer(url.layer || d.layers[d.layers.length - 1]?.id || "");
  }, [state.data, target, viewLayer, url.layer]);

  return (
    <>
      <PageHeader
        code="M17"
        title="DNA phòng ban và thương hiệu"
        subtitle="DNA gốc · Theo quyền được cấp"
        breadcrumb={[{ href: "/dna", label: "DNA doanh nghiệp" }, { href: "/dna/inheritance", label: "Phòng ban và thương hiệu" }]}
        badges={<DemoDataBadge show={Boolean(session?.current?.tenant.is_demo)} />}
        actions={
          <>
            <Button icon={<Plus className="h-4 w-4" />} disabledReason={!state.data ? "Đang tải" : !state.data.can.propose ? "Cần quyền góp DNA (biên tập) hoặc quản lý DNA" : online ? null : "Mất mạng: không xếp hàng đề xuất"} onClick={() => { setPLayer(state.data?.layers.find((l) => l.parent_layer_id)?.id ?? ""); setPField(""); setPMode("append"); setPValue(""); setPReason(""); setBlocked(null); setPErr(null); setPropOpen(true); }}>Đề xuất bổ sung hoặc ghi đè</Button>
            <Button variant="primary" className="w-full md:w-auto" icon={<GitCompareArrows className="h-4 w-4" />} disabledReason={state.data ? null : "Đang tải"} onClick={() => setCmpOpen(true)}>So sánh phần ghi đè</Button>
          </>
        }
      />
      <ApiState state={state}>
        {(d) => {
          const owners = [...new Map(d.entries.filter((e) => e.owner).map((e) => [e.owner!.id, e.owner!])).values()];
          const entries = d.entries.filter((e) => (!url.layer || e.layer_id === url.layer) && matchStatus(e, url.status) && (!url.owner || e.owner?.id === url.owner));
          const layerName = new Map(d.layers.map((l) => [l.id, l.name]));
          const cellsOf = (layerId: string) => d.fields.map((f) => ({ f, c: d.cells.find((c) => c.layer_id === layerId && c.field_key === f.key)! }));
          const lowerLayers = d.layers.filter((l) => l.parent_layer_id);
          const selField = d.fields.find((f) => f.key === pField);
          return (
            <div className="space-y-5">
              <div className="flex flex-wrap gap-3" role="group" aria-label="Bộ lọc">
                <Select aria-label="Phạm vi" className="w-full sm:w-auto" value={url.layer} onChange={(e) => setUrl({ layer: e.target.value || null })}>
                  <option value="">Tất cả phạm vi</option>
                  {d.layers.map((l) => <option key={l.id} value={l.id}>{"· ".repeat(l.depth)}{l.name}</option>)}
                </Select>
                <Select aria-label="Trạng thái" className="w-full sm:w-auto" value={url.status} onChange={(e) => setUrl({ status: e.target.value || null })}>
                  {STATUS_FILTERS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                </Select>
                <Select aria-label="Chủ sở hữu" className="w-full sm:w-auto" value={url.owner} onChange={(e) => setUrl({ owner: e.target.value || null })}>
                  <option value="">Chủ sở hữu: tất cả</option>
                  {owners.map((o) => <option key={o.id} value={o.id}>{o.display_name}</option>)}
                </Select>
              </div>

              <Card title="Nội dung và tình trạng hiện tại" subtitle={`${entries.length} dòng trong phạm vi bạn được xem`}>
                {entries.length ? (
                  <>
                    <div className="hidden overflow-x-auto md:block">
                      <table className="w-full text-left text-sm">
                        <caption className="sr-only">Nội dung DNA theo tầng</caption>
                        <thead><tr className="bg-table-head text-muted"><th scope="col" className="px-4 py-3 font-semibold">Nội dung</th><th scope="col" className="px-4 py-3 font-semibold">Phiên bản / phạm vi</th><th scope="col" className="px-4 py-3 font-semibold">Trạng thái</th></tr></thead>
                        <tbody className="divide-y divide-border">
                          {entries.map((e) => (
                            <tr key={e.id} className={url.exception && e.override_id === url.exception ? "bg-primary-soft" : undefined}>
                              <td className="px-4 py-4 align-top font-semibold text-navy">{e.layer_name}</td>
                              <td className="px-4 py-4 align-top"><p className="font-semibold text-navy">{e.title}</p><p className="text-xs text-muted [overflow-wrap:anywhere]">{e.detail}</p>{e.statement_ids?.length ? <p className="mt-1 text-xs">{e.statement_ids.map((sid) => <Link key={sid} href={`/dna/statements/${sid}`} className="mr-2 font-semibold text-primary hover:underline">Mở tuyên bố</Link>)}</p> : null}</td>
                              <td className="px-4 py-4 align-top"><div className="flex flex-wrap gap-1.5"><LabelChip v={e.rule} />{e.status.key !== e.rule.key ? <LabelChip v={e.status} /> : null}</div>{e.owner ? <p className="mt-1 text-xs text-muted">{e.owner.display_name}</p> : null}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <ul className="divide-y divide-border md:hidden">
                      {entries.map((e) => (
                        <li key={e.id} className="py-3">
                          <p className="text-xs font-bold uppercase tracking-wide text-muted">{e.layer_name}</p>
                          <p className="font-semibold text-navy">{e.title}</p>
                          <p className="text-sm text-muted [overflow-wrap:anywhere]">{e.detail}</p>
                          <div className="mt-1 flex flex-wrap gap-1.5"><LabelChip v={e.rule} />{e.status.key !== e.rule.key ? <LabelChip v={e.status} /> : null}</div>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : <EmptyHint title="Không có dòng nào khớp bộ lọc" />}
                <div className="mt-4"><NoteBox>Phòng ban có thể bổ sung phần được cho phép. Nguyên tắc bảo mật của công ty vẫn bắt buộc áp dụng.</NoteBox></div>
              </Card>

              <Card title="Giá trị hiệu lực theo tầng" subtitle="Giá trị đang áp dụng, nguồn kế thừa và phần ngoại lệ" actions={
                <Select aria-label="Tầng" value={viewLayer} onChange={(e) => setViewLayer(e.target.value)}>
                  {d.layers.map((l) => <option key={l.id} value={l.id}>{l.level_label} · {l.name}</option>)}
                </Select>
              }>
                {viewLayer ? (
                  <ul className="divide-y divide-border">
                    {cellsOf(viewLayer).map(({ f, c }) => c ? (
                      <li key={f.key} className="grid grid-cols-1 gap-2 py-3 md:grid-cols-[220px_minmax(0,1fr)_200px]">
                        <div><p className="font-semibold text-navy">{f.label}</p><p className="text-xs text-muted">{f.pillar_name}</p></div>
                        <div className="min-w-0">
                          <p className={c.value ? "text-[15px] text-text [overflow-wrap:anywhere]" : "text-[15px] text-muted"}>{c.value_label}</p>
                          {c.appends.length ? <ul className="mt-1 space-y-0.5 text-sm">{c.appends.map((a) => <li key={a.override_id} className="text-text">+ {a.value} <span className="text-xs text-muted">({layerName.get(a.layer_id)})</span></li>)}</ul> : null}
                          {c.exceptions.length ? <ul className="mt-1 space-y-0.5 text-xs">{c.exceptions.map((x) => <li key={x.override_id} className="text-warning">Ngoại lệ đề xuất: {x.value} · {x.status === "proposed_exception" ? "chờ người có thẩm quyền" : x.status === "approved_exception" ? "đã duyệt, không tự mở quyền tài liệu" : x.status === "rejected" ? "bị từ chối" : "bị chặn"}</li>)}</ul> : null}
                          {c.ignored.length ? <p className="mt-1 text-xs text-muted">Không có hiệu lực ở tầng này: {c.ignored.map((i) => i.code).join(", ")}</p> : null}
                        </div>
                        <div className="flex flex-col items-start gap-1 md:items-end"><LabelChip v={f.rule} /><span className="text-xs text-muted">{c.origin_label}</span></div>
                      </li>
                    ) : null)}
                  </ul>
                ) : null}
              </Card>

              <Card title="Đề xuất ngoại lệ và phần bổ sung" subtitle="Chỉ chủ sở hữu DNA quyết định ngoại lệ; duyệt không tự mở quyền tài liệu">
                {d.overrides.length ? (
                  <ul className="divide-y divide-border">
                    {d.overrides.map((o) => (
                      <li key={o.id} id={`ovr-${o.id}`} className={`flex flex-col gap-2 py-3 md:flex-row md:items-start md:justify-between ${url.exception === o.id ? "rounded-md bg-primary-soft px-2" : ""}`}>
                        <div className="min-w-0">
                          <p className="flex flex-wrap items-center gap-2 text-sm"><b className="text-navy">{o.layer?.name ?? ""}</b><span className="text-muted">{o.field.label} · {o.mode_label}</span><LabelChip v={o.status} /></p>
                          <p className="mt-1 text-[15px] text-text [overflow-wrap:anywhere]">{o.value}</p>
                          <p className="text-xs text-muted">{o.proposal_reason ? `Lý do: ${o.proposal_reason} · ` : ""}{o.proposed_by?.display_name ?? ""} · <TimeText iso={o.created_at} /></p>
                          {o.blocked_reason ? <p className="text-xs text-warning">{o.blocked_reason}</p> : null}
                          {o.decided_by ? <p className="text-xs text-muted">Quyết định: {o.decided_by.display_name}{o.decision_reason ? ` · ${o.decision_reason}` : ""}</p> : null}
                        </div>
                        {o.status.key === "proposed_exception" ? (
                          <div className="flex shrink-0 gap-2">
                            <Button size="sm" disabledReason={d.can.decide ? (online ? null : "Mất mạng") : "Chỉ chủ sở hữu DNA quyết định"} onClick={() => ensure(() => setDecision({ o, d: "reject" }))}>Từ chối</Button>
                            <Button size="sm" variant="warning" disabledReason={d.can.decide ? (online ? null : "Mất mạng") : "Chỉ chủ sở hữu DNA quyết định"} onClick={() => ensure(() => setDecision({ o, d: "approve" }))}>Duyệt ngoại lệ</Button>
                          </div>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : <EmptyHint title="Chưa có phần bổ sung hay đề xuất ngoại lệ" />}
              </Card>
              <p className="text-xs text-muted">{d.rule}</p>
              <MetaBar meta={state.meta} onRefresh={state.reload} />

              <Modal open={cmpOpen} onClose={() => setCmpOpen(false)} title="So sánh phần ghi đè" size="lg">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Tầng gốc" htmlFor="cmp-base"><Select id="cmp-base" value={base} onChange={(e) => setBase(e.target.value)}>{d.layers.map((l) => <option key={l.id} value={l.id}>{l.level_label} · {l.name}</option>)}</Select></Field>
                  <Field label="Tầng so sánh" htmlFor="cmp-target"><Select id="cmp-target" value={target} onChange={(e) => setTarget(e.target.value)}>{d.layers.map((l) => <option key={l.id} value={l.id}>{l.level_label} · {l.name}</option>)}</Select></Field>
                </div>
                <div className="mt-4">
                  {cmp.loading ? <p className="text-sm text-muted">Đang so sánh…</p> : cmp.error ? <Notice tone="danger" title={cmp.error.message}>Mã {cmp.error.code}</Notice> : cmp.data ? (
                    <>
                      <p className="mb-2 text-sm text-muted">{cmp.data.changed} trường khác tầng gốc</p>
                      <ul className="divide-y divide-border">
                        {cmp.data.rows.map((r) => (
                          <li key={r.field_key} className="grid grid-cols-1 gap-2 py-3 md:grid-cols-[180px_1fr_1fr]">
                            <div><p className="font-semibold text-navy">{r.label}</p><div className="mt-1 flex flex-wrap gap-1"><LabelChip v={r.difference} /></div></div>
                            <div className="text-sm"><p className="text-xs text-muted">{cmp.data!.base.name}</p><p className="[overflow-wrap:anywhere]">{r.base.value_label}</p></div>
                            <div className="text-sm"><p className="text-xs text-muted">{cmp.data!.target.name}</p><p className="[overflow-wrap:anywhere]">{r.target.value_label}</p>{r.added.map((a) => <p key={a} className="text-primary">+ {a}</p>)}<p className="text-xs text-muted">{r.note}</p></div>
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                </div>
              </Modal>

              <Modal open={propOpen} onClose={() => setPropOpen(false)} title="Đề xuất bổ sung hoặc ghi đè" size="md" footer={
                <div className="flex justify-end gap-2"><Button onClick={() => setPropOpen(false)}>Đóng</Button><Button variant="primary" loading={propose.pending} disabledReason={!pLayer || !pField ? "Chọn tầng và trường" : pValue.trim().length < 3 ? "Nhập nội dung" : pReason.trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : online ? null : "Mất mạng"} onClick={async () => { setBlocked(null); setPErr(null); const r = await propose.run(); if (r) { toast.push({ tone: "success", title: "Đã áp dụng phần bổ sung", detail: "Trường cho phép ở tầng dưới" }); setPropOpen(false); state.reload(); } }}>Gửi đề xuất</Button></div>
              }>
                <div className="space-y-4">
                  <Field label="Tầng" htmlFor="p-layer"><Select id="p-layer" value={pLayer} onChange={(e) => setPLayer(e.target.value)}>{lowerLayers.map((l) => <option key={l.id} value={l.id}>{l.level_label} · {l.name}</option>)}</Select></Field>
                  <Field label="Trường DNA" htmlFor="p-field" hint={selField ? `${selField.rule.label}. ${selField.description}` : undefined}><Select id="p-field" value={pField} onChange={(e) => { setPField(e.target.value); const f = d.fields.find((x) => x.key === e.target.value); if (f) setPMode(f.override_mode === "override" ? "override" : "append"); }}><option value="">Chọn trường</option>{d.fields.map((f) => <option key={f.key} value={f.key}>{f.label} · {f.rule.label}</option>)}</Select></Field>
                  <Field label="Cách áp dụng" htmlFor="p-mode"><Select id="p-mode" value={pMode} onChange={(e) => setPMode(e.target.value)}><option value="append">Bổ sung</option><option value="override">Ghi đè</option></Select></Field>
                  <Field label="Nội dung" htmlFor="p-value" error={pErr?.fieldErrors?.value}><Input id="p-value" value={pValue} onChange={(e) => setPValue(e.target.value)} /></Field>
                  <Field label="Lý do" htmlFor="p-reason" required error={pErr?.fieldErrors?.reason}><Textarea id="p-reason" rows={3} value={pReason} onChange={(e) => setPReason(e.target.value)} /></Field>
                  {selField && (selField.is_prohibition || selField.override_mode === "locked") ? <Notice tone="warning" title="Trường khoá ở cấp công ty">Tầng dưới không được nới lỏng. Gửi đề xuất sẽ bị chặn và lưu thành đề xuất ngoại lệ chờ người có thẩm quyền.</Notice> : null}
                  {blocked ? <Notice tone="warning" title="Bị chặn · chờ người có thẩm quyền">{blocked.message}{blocked.proposal_id ? ` Mã đề xuất: ${blocked.proposal_id}.` : ""}</Notice> : null}
                  {pErr && !pErr.fieldErrors ? <Notice tone="danger" title={pErr.message}>Mã {pErr.code}</Notice> : null}
                </div>
              </Modal>

              <RiskConfirm open={Boolean(decision)} onClose={() => setDecision(null)} loading={decide.pending} tone={decision?.d === "approve" ? "danger" : "primary"} requireReason
                title={decision?.d === "approve" ? "Duyệt ngoại lệ DNA" : "Từ chối đề xuất ngoại lệ"} confirmLabel={decision?.d === "approve" ? "Duyệt ngoại lệ" : "Từ chối"}
                items={decision ? [{ label: "Tầng", value: decision.o.layer?.name ?? "" }, { label: "Trường", value: `${decision.o.field.label} · ${decision.o.field.rule.label}` }, { label: "Nội dung", value: decision.o.value }, { label: "Người đề xuất", value: decision.o.proposed_by?.display_name ?? "" }] : []}
                note={decision?.d === "approve" ? <Notice tone="warning">Duyệt ngoại lệ không tự mở quyền tài liệu hay đổi luật cấm của công ty; cấp quyền thực hiện riêng qua quản trị quyền.</Notice> : null}
                onConfirm={async (reason) => { if (!decision) return; const r = await decide.run(decision.o, decision.d, reason); if (r) { toast.push({ tone: "success", title: decision.d === "approve" ? "Đã duyệt ngoại lệ" : "Đã từ chối đề xuất" }); setDecision(null); state.reload(); } }} />
            </div>
          );
        }}
      </ApiState>
      {dialog}
    </>
  );
}
