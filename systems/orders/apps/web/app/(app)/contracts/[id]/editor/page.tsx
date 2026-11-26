"use client";
/**
 * M10 Soạn và kiểm tra hợp đồng: các bên, người đại diện, biến (biến bắt buộc trống tô đỏ), nội dung điều khoản (khoá/tuỳ chỉnh),
 * nghĩa vụ, lịch thu; khung "Kiểm tra trước khi tiếp tục". Nháp sửa với optimistic locking; "Gửi duyệt nội dung" khoá hash.
 * Bản đang duyệt/đã duyệt/đang ký: chỉ đọc + "Tạo phiên bản mới" (hash mới; duyệt cũ không gắn lên; envelope cũ bị thu hồi).
 * Nội dung AI gợi ý (ai_draft) luôn có dấu nháp và nguồn; người chịu trách nhiệm xác nhận đã đọc toàn bộ trước khi gửi.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, CircleAlert, Lock, Plus, Save, Send, Sparkles, Trash2 } from "lucide-react";
import { Button, Checkbox, Field, Input, Notice, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { HashText, NoteBox, RiskConfirm, useOfflineDraft } from "@/components/common";
import { ActionError, ContractNav, LegalChips, Panel, RenderedClause, useContractId, type CheckOut, type Clause, type Content, type ContractDetail, type SignerCandidate } from "@/components/g2-shared";
import { api, useAction, useApi } from "@/lib/api";
import { dmy, money, moneyShort } from "@/lib/format";
import { useRealtime } from "@/lib/realtime";

interface IssuesOut extends CheckOut {
  version_id: string;
  version: number;
  status: string;
  checks: { key: string; label: string; ok: boolean; detail: string }[];
  signer_candidates: SignerCandidate[];
}

const LOCK_NOTE: Record<string, string> = {
  pending_approval: "đang chờ duyệt: nội dung đã khoá theo hash. Sửa sẽ tạo phiên bản mới, yêu cầu duyệt hiện tại hết hiệu lực.",
  changes_requested: "bị yêu cầu sửa. Tạo phiên bản mới để chỉnh theo ý kiến người duyệt.",
  approved: "đã được duyệt (hash khớp bản duyệt). Sửa sẽ tạo phiên bản mới và cần duyệt lại; dấu duyệt cũ không gắn lên nội dung mới.",
  signing: "đang ký. Sửa sẽ THU HỒI yêu cầu ký hiện tại (có lý do) và tạo phiên bản mới cần duyệt lại.",
  rejected: "bị từ chối ký. Tạo phiên bản mới để xử lý và ký lại.",
  expired: "hết hạn ký. Tạo phiên bản mới để ký lại.",
  revoked: "đã thu hồi yêu cầu ký. Tạo phiên bản mới để ký lại.",
  signed: "đã ký đủ: không sửa và không ghi đè; thay đổi bằng phụ lục."
};

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const isDateKey = (k: string) => /date/.test(k);
const big = "text-base md:text-sm";

export default function ContractEditorPage() {
  const id = useContractId();
  const router = useRouter();
  const toast = useToast();
  const state = useApi<ContractDetail>(`/contracts/${encodeURIComponent(id)}`);
  const issues = useApi<IssuesOut>(`/contracts/${encodeURIComponent(id)}/issues`);
  const [draft, setDraft] = React.useState<Content | null>(null);
  const [baseKey, setBaseKey] = React.useState<string>("");
  const [editing, setEditing] = React.useState(false);
  const [reviewed, setReviewed] = React.useState(false);
  const [confirmVoid, setConfirmVoid] = React.useState(false);
  const [summary, setSummary, clearSummary] = useOfflineDraft(`contract-change:${id}`);
  const cur = state.data?.current ?? null;
  const serverKey = cur ? `${cur.id}:${cur.edit_version}` : "";
  const dirty = Boolean(draft && cur && JSON.stringify(draft) !== JSON.stringify(cur.content));
  React.useEffect(() => {
    // Nạp bản máy chủ khi đổi phiên bản/lần sửa; không ghi đè thay đổi chưa lưu
    if (!cur || serverKey === baseKey) return;
    if (!dirty || !baseKey) {
      setDraft(clone(cur.content));
      setBaseKey(serverKey);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverKey]);
  useRealtime(["contract.updated", "approval.updated", "signature.updated", "resync"], () => {
    state.reload();
    issues.reload();
  });

  const save = useAction(async (key: string, d: ContractDetail, content: Content) =>
    api.post<{ version_id: string; version: number; created: boolean; content_hash: string; voided_envelopes: string[]; detail: ContractDetail }>(`/contracts/${d.contract.id}/versions`, { base_version_id: d.current!.id, expected_edit_version: d.current!.edit_version, content, ...(summary.trim() ? { change_summary: summary.trim() } : {}) }, key)
  );
  const submit = useAction(async (key: string, d: ContractDetail, vid: string, editVersion: number) => api.post<{ approval: { id: string; code: string } }>(`/contracts/${d.contract.id}/versions/${vid}/submit`, { expected_edit_version: editVersion, ...(d.current?.ai_draft ? { reviewed_full: reviewed } : {}) }, key));

  const reload = () => {
    setBaseKey("");
    setDraft(null);
    state.reload();
    issues.reload();
  };

  const doSave = async (d: ContractDetail) => {
    if (!draft) return null;
    const r = await save.run(d, draft);
    if (r) {
      clearSummary();
      setEditing(false);
      setDraft(clone(r.data.detail.current!.content));
      setBaseKey(`${r.data.detail.current!.id}:${r.data.detail.current!.edit_version}`);
      state.setData(r.data.detail);
      issues.reload();
      toast.push({ tone: "success", title: r.data.created ? `Đã tạo phiên bản v${r.data.version} (hash mới)` : "Đã lưu nháp", detail: r.data.created ? `Cần gửi duyệt lại.${r.data.voided_envelopes.length ? " Yêu cầu ký cũ đã được thu hồi." : ""}` : undefined });
    }
    return r;
  };

  const doSubmit = async (d: ContractDetail) => {
    let vid = d.current!.id;
    let ev = d.current!.edit_version;
    if (dirty) {
      const r = await doSave(d);
      if (!r) return;
      vid = r.data.detail.current!.id;
      ev = r.data.detail.current!.edit_version;
    }
    const s = await submit.run(d, vid, ev);
    if (s) {
      toast.push({ tone: "success", title: `Đã gửi duyệt nội dung (${s.data.approval.code})`, detail: "Phê duyệt gắn đúng hash của phiên bản này" });
      reload();
    } else issues.reload();
  };

  return (
    <ApiState state={state}>
      {(d) => {
        const c = d.contract;
        const v = d.current;
        if (!v || !draft) return null;
        const canEditNow = d.can.edit && (v.status === "draft" || editing);
        const tplVars = d.template?.variables ?? [];
        const missingKeys = new Set(tplVars.filter((x) => x.required && !(draft.variables[x.key] ?? "").toString().trim()).map((x) => x.key));
        const buyer = draft.parties.find((p) => p.role === "buyer");
        const seller = draft.parties.find((p) => p.role === "seller");
        const cands = issues.data?.signer_candidates ?? d.signer_candidates;
        const buyerCand = cands.find((x) => x.party_role === "buyer" && x.name === buyer?.representative);
        const sellerCand = cands.find((x) => x.party_role === "seller" && x.name === seller?.representative);
        const order = d.orders[0];
        const schedTotal = draft.schedule.reduce((a, s) => a + BigInt((s.amount || "0").split(".")[0].replace(/[^\d-]/g, "") || "0"), 0n).toString();
        const setVar = (k: string, val: string) => setDraft((x) => (x ? { ...x, variables: { ...x.variables, [k]: val === "" ? null : val } } : x));
        const setParty = (role: "buyer" | "seller", patch: Record<string, string | null>) => setDraft((x) => (x ? { ...x, parties: x.parties.map((p) => (p.role === role ? { ...p, ...patch } : p)) } : x));
        const pickRep = (role: "buyer" | "seller", name: string) => {
          const cand = cands.find((x) => x.party_role === role && x.name === name);
          setParty(role, { representative: name || null, representative_title: cand?.title ?? null });
          setDraft((x) => (x ? { ...x, variables: { ...x.variables, ...(Object.prototype.hasOwnProperty.call(x.variables, `${role}.representative`) ? { [`${role}.representative`]: name || null } : {}), ...(Object.prototype.hasOwnProperty.call(x.variables, `${role}.representative_title`) ? { [`${role}.representative_title`]: cand?.title ?? null } : {}) } } : x));
        };
        const setClause = (key: string, patch: Partial<Clause>) => setDraft((x) => (x ? { ...x, clauses: x.clauses.map((cl) => (cl.key === key ? { ...cl, ...patch } : cl)) } : x));
        const tplKeys = new Set((d.template?.clauses ?? []).map((t) => t.key));
        const pendingAp = d.approvals.find((a) => a.object_id === v.id && a.state === "pending");
        const submitReason = !d.can.submit && v.status !== "draft" ? null : !d.can.submit ? "Bạn không có quyền gửi duyệt" : issues.data && !issues.data.can_submit && !dirty ? "Còn biến bắt buộc trống hoặc lỗi chặn" : v.ai_draft && !reviewed ? "Xác nhận đã đọc toàn bộ nội dung AI gợi ý" : null;
        return (
          <>
            <PageHeader
              code="M10"
              title="Soạn và kiểm tra hợp đồng"
              subtitle="Thông tin các bên · Phạm vi được cấp quyền"
              breadcrumb={[{ href: "/contracts", label: "Hợp đồng" }, { href: `/contracts/${c.id}`, label: c.code }, { href: `/contracts/${c.id}/editor`, label: "Soạn và kiểm tra" }]}
              badges={<LegalChips legal={c.legal_status} detail={c.legal_detail} effective={c.effective_status} effectiveFrom={c.effective_from} compact />}
              actions={
                v.status === "draft" ? (
                  <Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[280px]" icon={<Send className="h-4 w-4" />} loading={submit.pending || save.pending} disabledReason={submitReason} onClick={() => doSubmit(d)}>Gửi duyệt nội dung</Button>
                ) : (
                  <Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[280px]" icon={<Plus className="h-4 w-4" />} disabledReason={d.can.edit ? (editing ? "Đang soạn phiên bản mới" : null) : d.can.edit_reason} onClick={() => { setEditing(true); setDraft(clone(v.content)); }}>Tạo phiên bản mới</Button>
                )
              }
            />
            <ContractNav id={c.id} />
            <MetaBar meta={state.meta} onRefresh={reload} />
            <div className="mt-4 grid grid-cols-1 gap-5 lg:grid-cols-[1fr_400px]">
              <div className="min-w-0 space-y-5">
                {v.status !== "draft" ? (
                  <Notice tone={v.status === "signed" ? "info" : "warning"} title={`Phiên bản v${v.version} ${LOCK_NOTE[v.status] ?? v.status_label}`}>
                    <span className="flex flex-wrap items-center gap-2">
                      <HashText hash={v.content_hash} label="Hash" />
                      {pendingAp ? <Link className="font-semibold text-primary" href={`/approvals/${pendingAp.id}`}>{pendingAp.code} · chờ duyệt</Link> : null}
                      {v.status === "signed" && c.kind === "contract" ? <Link className="font-semibold text-primary" href={`/contracts/${c.id}/obligations`}>Tạo phụ lục</Link> : null}
                      {editing ? <span className="font-semibold">Đang soạn phiên bản v{v.version + 1}: lưu để tạo bản mới.</span> : null}
                    </span>
                  </Notice>
                ) : null}
                {v.ai_draft ? (
                  <div className="rounded-lg border border-ai/25 bg-ai-soft/50 p-4 text-sm">
                    <p className="flex items-center gap-1.5 font-bold text-ai"><Sparkles className="h-4 w-4" aria-hidden />Bản nháp có nội dung AI gợi ý</p>
                    <p className="mt-1 text-text">AI chỉ gợi ý, không tự thêm cam kết hay kết luận pháp lý. Nguồn: {v.ai_sources.length ? v.ai_sources.map((s) => `${s.label} (${s.ref})`).join("; ") : "chưa ghi"}.</p>
                    {v.status === "draft" ? <div className="mt-2"><Checkbox checked={reviewed} onChange={setReviewed} label="Tôi là người chịu trách nhiệm và đã đọc toàn bộ nội dung trước khi gửi duyệt" /></div> : null}
                  </div>
                ) : null}

                <Panel title={`Soạn ${c.kind === "amendment" ? "phụ lục" : "hợp đồng"} ${c.code} · v${editing ? v.version + 1 : v.version}`} actions={canEditNow ? <Button icon={<Save className="h-4 w-4" />} loading={save.pending} disabledReason={dirty ? null : "Chưa có thay đổi"} onClick={() => (v.status === "signing" ? setConfirmVoid(true) : doSave(d))}>{v.status === "draft" ? "Lưu nháp" : `Lưu thành v${v.version + 1}`}</Button> : null}>
                  <ActionError error={save.error} onReload={reload} />
                  <div className="grid gap-4 md:grid-cols-2">
                    <Field label="Tên bên mua" htmlFor="buyer-name">
                      <Input id="buyer-name" className={big} value={buyer?.legal_name ?? ""} disabled={!canEditNow} onChange={(e) => { setParty("buyer", { legal_name: e.target.value }); if (Object.prototype.hasOwnProperty.call(draft.variables, "buyer.legal_name")) setVar("buyer.legal_name", e.target.value); }} />
                    </Field>
                    <Field label="Đơn hàng liên kết"><p className="flex h-10 items-center rounded-md border border-border px-3 text-[15px]">{d.orders.map((o) => o.code).join(", ") || "Chưa liên kết"}</p></Field>
                    <Field label="Đại diện ký bên mua" htmlFor="buyer-rep" error={buyer?.representative && !buyerCand?.authority_verified ? "Cần xác minh thẩm quyền" : !buyer?.representative ? "Chưa chọn người đại diện" : null} hint={buyerCand?.authority_verified ? `Đã xác minh · ${buyerCand.authority_ref ?? ""}` : undefined}>
                      <Select id="buyer-rep" className={big} value={buyer?.representative ?? ""} disabled={!canEditNow} onChange={(e) => pickRep("buyer", e.target.value)}>
                        <option value="">Chọn người đại diện</option>
                        {cands.filter((x) => x.party_role === "buyer").map((x) => <option key={x.contact_id ?? x.name} value={x.name}>{x.name}{x.title ? ` · ${x.title}` : ""}{x.authority_verified ? "" : " (cần xác minh)"}</option>)}
                        {buyer?.representative && !buyerCand ? <option value={buyer.representative}>{buyer.representative}</option> : null}
                      </Select>
                    </Field>
                    <Field label="Mẫu hợp đồng"><p className="flex h-10 items-center rounded-md border border-border px-3 text-[15px]">{d.template ? `${d.template.name} v${d.template.version}` : "Không theo mẫu"}</p></Field>
                    <Field label="Đại diện ký bên bán" htmlFor="seller-rep" error={seller?.representative && !sellerCand?.authority_verified ? "Cần xác minh thẩm quyền" : null}>
                      <Select id="seller-rep" className={big} value={seller?.representative ?? ""} disabled={!canEditNow} onChange={(e) => pickRep("seller", e.target.value)}>
                        <option value="">Chọn người đại diện</option>
                        {cands.filter((x) => x.party_role === "seller").map((x) => <option key={x.member_id ?? x.name} value={x.name}>{x.name}{x.title ? ` · ${x.title}` : ""}</option>)}
                        {seller?.representative && !sellerCand ? <option value={seller.representative}>{seller.representative}</option> : null}
                      </Select>
                    </Field>
                    <Field label={c.kind === "amendment" ? "Giá trị thay đổi" : "Tổng nghĩa vụ"}><p className="flex h-10 items-center rounded-md border border-border px-3 text-[15px] font-semibold">{money(draft.total)}</p></Field>
                  </div>

                  <h3 className="mt-6 font-bold text-navy">Biến hợp đồng</h3>
                  <div className="mt-2 grid gap-4 md:grid-cols-2">
                    {tplVars.map((tv) => (
                      <Field key={tv.key} label={tv.label} htmlFor={`var-${tv.key}`} required={tv.required} error={missingKeys.has(tv.key) ? "Biến bắt buộc chưa điền" : null}>
                        <Input id={`var-${tv.key}`} className={big} type={isDateKey(tv.key) ? "date" : "text"} invalid={missingKeys.has(tv.key)} value={draft.variables[tv.key] ?? ""} disabled={!canEditNow} onChange={(e) => setVar(tv.key, e.target.value)} />
                      </Field>
                    ))}
                  </div>

                  <h3 className="mt-6 font-bold text-navy">Lịch thanh toán {draft.schedule.length ? `· ${draft.schedule.map((s) => moneyShort(s.amount)).join(" + ")}` : ""}</h3>
                  {draft.schedule.length ? (
                    <div className="mt-2 space-y-2">
                      {draft.schedule.map((s, i) => (
                        <div key={s.seq} className="grid grid-cols-1 gap-2 rounded-lg border border-border p-3 md:grid-cols-[1fr_170px_170px]">
                          <Input aria-label={`Tên đợt ${s.seq}`} className={big} value={s.label} disabled={!canEditNow} onChange={(e) => setDraft((x) => (x ? { ...x, schedule: x.schedule.map((y, j) => (j === i ? { ...y, label: e.target.value } : y)) } : x))} />
                          <Input aria-label={`Hạn đợt ${s.seq}`} className={big} type="date" value={s.due_date ?? ""} disabled={!canEditNow} onChange={(e) => setDraft((x) => (x ? { ...x, schedule: x.schedule.map((y, j) => (j === i ? { ...y, due_date: e.target.value || null } : y)) } : x))} />
                          <Input aria-label={`Số tiền đợt ${s.seq}`} className={big} inputMode="numeric" value={s.amount} disabled={!canEditNow} onChange={(e) => setDraft((x) => (x ? { ...x, schedule: x.schedule.map((y, j) => (j === i ? { ...y, amount: e.target.value.replace(/[^\d]/g, "") } : y)) } : x))} />
                        </div>
                      ))}
                      <p className={cn("text-sm", c.kind === "contract" && order?.current_obligation && schedTotal !== order.current_obligation.split(".")[0] ? "font-semibold text-danger" : "text-muted")}>
                        Tổng lịch trong hợp đồng {money(schedTotal)}{c.kind === "contract" && order ? ` · nghĩa vụ đơn ${money(order.current_obligation)}` : ""}. Đổi lịch ở đây không tự đổi lịch thu của đơn (lịch thu có duyệt riêng).
                      </p>
                    </div>
                  ) : (
                    <p className="mt-2 text-sm text-muted">{c.kind === "amendment" ? "Phụ lục không có lịch thu riêng; điều chỉnh số tiền đi qua điều chỉnh đơn có duyệt." : "Chưa có lịch thanh toán."}</p>
                  )}

                  <h3 className="mt-6 font-bold text-navy">Mốc và nghĩa vụ</h3>
                  <div className="mt-2 space-y-2">
                    {draft.obligations.map((o, i) => (
                      <div key={o.key} className="grid grid-cols-1 gap-2 rounded-lg border border-border p-3 md:grid-cols-[1fr_170px_170px_44px]">
                        <Input aria-label="Tên mốc" className={big} value={o.title} disabled={!canEditNow} onChange={(e) => setDraft((x) => (x ? { ...x, obligations: x.obligations.map((y, j) => (j === i ? { ...y, title: e.target.value } : y)) } : x))} />
                        <Input aria-label="Hạn mốc" className={big} type="date" value={o.due_date ?? ""} disabled={!canEditNow} onChange={(e) => setDraft((x) => (x ? { ...x, obligations: x.obligations.map((y, j) => (j === i ? { ...y, due_date: e.target.value || null } : y)) } : x))} />
                        <Input aria-label="Chủ trì" className={big} value={o.owner ?? ""} disabled={!canEditNow} onChange={(e) => setDraft((x) => (x ? { ...x, obligations: x.obligations.map((y, j) => (j === i ? { ...y, owner: e.target.value || null } : y)) } : x))} />
                        <Button variant="ghost" aria-label={`Bỏ mốc ${o.title}`} disabledReason={canEditNow ? null : "Bản đã khoá"} onClick={() => setDraft((x) => (x ? { ...x, obligations: x.obligations.filter((_, j) => j !== i) } : x))} icon={<Trash2 className="h-4 w-4" />} />
                      </div>
                    ))}
                    {canEditNow ? <Button size="sm" variant="ghost" icon={<Plus className="h-4 w-4" />} onClick={() => setDraft((x) => (x ? { ...x, obligations: [...x.obligations, { key: `m${Date.now().toString(36)}`, title: "Mốc mới", due_date: null, owner: null }] } : x))}>Thêm mốc</Button> : null}
                  </div>

                  <div className="mt-6 rounded-lg border border-border bg-subtle/40 p-4 md:p-5">
                    <h3 className="text-lg font-bold text-navy">Nội dung {c.kind === "amendment" ? "phụ lục" : "hợp đồng"} · {v.status === "draft" || editing ? "Bản nháp" : v.status_label}</h3>
                    {draft.clauses.map((cl) => (
                      <div key={cl.key} className="mt-4">
                        {cl.locked || !canEditNow ? (
                          <>
                            <p className="flex flex-wrap items-center gap-2 font-semibold text-navy">{cl.title}{cl.locked ? <StatusBadge tone="neutral" icon={<Lock className="h-3 w-3" aria-hidden />}>Điều khoản khoá</StatusBadge> : <StatusBadge tone="info">Tuỳ chỉnh</StatusBadge>}</p>
                            <p className="mt-1 text-sm leading-relaxed text-text"><RenderedClause text={cl.text} values={draft.variables} /></p>
                          </>
                        ) : (
                          <div className="space-y-2">
                            <div className="flex items-center gap-2">
                              <Input aria-label="Tiêu đề điều khoản" className={cn(big, "font-semibold")} value={cl.title} onChange={(e) => setClause(cl.key, { title: e.target.value })} />
                              <StatusBadge tone="info">Tuỳ chỉnh</StatusBadge>
                              {!tplKeys.has(cl.key) ? <Button variant="ghost" aria-label={`Bỏ điều khoản ${cl.title}`} icon={<Trash2 className="h-4 w-4" />} onClick={() => setDraft((x) => (x ? { ...x, clauses: x.clauses.filter((y) => y.key !== cl.key) } : x))} /> : null}
                            </div>
                            <Textarea aria-label={`Nội dung ${cl.title}`} className={big} rows={3} value={cl.text} onChange={(e) => setClause(cl.key, { text: e.target.value })} />
                            <p className="text-xs text-muted">Xem trước: <RenderedClause text={cl.text} values={draft.variables} /></p>
                          </div>
                        )}
                      </div>
                    ))}
                    {canEditNow ? <Button className="mt-4" size="sm" variant="ghost" icon={<Plus className="h-4 w-4" />} onClick={() => setDraft((x) => (x ? { ...x, clauses: [...x.clauses, { key: `cx_${Date.now().toString(36)}`, title: "Điều khoản bổ sung", text: "", locked: false }] } : x))}>Thêm điều khoản tuỳ chỉnh</Button> : null}
                  </div>

                  {canEditNow ? (
                    <Field label={v.status === "draft" ? "Ghi chú thay đổi (giữ khi mất mạng)" : "Lý do tạo phiên bản mới"} htmlFor="change-note" className="mt-5">
                      <Textarea id="change-note" className={big} rows={2} value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="Ví dụ: lùi lịch bàn giao theo đề nghị của khách" />
                    </Field>
                  ) : null}
                  <div className="mt-5">
                    <NoteBox tone="warning">Hoàn thiện thông tin người đại diện và kiểm tra các điều khoản trước khi gửi duyệt. Điều khoản khoá chỉ đổi bằng phiên bản mẫu mới đã duyệt.</NoteBox>
                  </div>
                  <ActionError error={submit.error} onReload={reload} />
                </Panel>
              </div>

              <div className="min-w-0 space-y-5">
                <Panel title="Kiểm tra trước khi tiếp tục">
                  <ApiState state={issues} skeletonRows={4}>
                    {(iss) => (
                      <>
                        <ul className="divide-y divide-border">
                          {iss.checks.map((ck) => (
                            <li key={ck.key} className="flex gap-3 py-4">
                              {ck.ok ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-label="Đạt" /> : <CircleAlert className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-label="Cần xử lý" />}
                              <span><span className="block font-bold text-navy">{ck.label}</span><span className="block text-sm text-muted">{ck.detail}</span></span>
                            </li>
                          ))}
                        </ul>
                        {iss.issues.length ? (
                          <ul className="mt-2 space-y-2 text-sm">
                            {iss.issues.map((i, k) => (
                              <li key={k} className={cn("rounded-md px-3 py-2", i.blocking ? "bg-danger-soft text-danger" : "bg-warning-soft text-warning")}>
                                {i.blocking ? "Chặn gửi duyệt: " : "Lưu ý: "}{i.message}
                              </li>
                            ))}
                          </ul>
                        ) : <Notice tone="success" title="Không còn lỗi chặn" />}
                        {dirty ? <p className="mt-3 text-xs text-muted">Kết quả kiểm tra theo bản đã lưu; lưu nháp để kiểm tra lại.</p> : null}
                        {!iss.authority_ok ? <p className="mt-3 text-sm"><Link href={`/contracts/${c.id}/signing/setup`} className="font-semibold text-primary">Xác minh thẩm quyền người ký</Link> <span className="text-muted">(chặn gửi ký, không chặn gửi duyệt)</span></p> : null}
                      </>
                    )}
                  </ApiState>
                </Panel>
                <Panel title="Phiên bản nội dung">
                  <ul className="space-y-2 text-sm">
                    {d.versions.slice(0, 6).map((x) => (
                      <li key={x.id} className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-navy">v{x.version} · {x.status_label}</span>
                        <span className="text-xs text-muted">{x.created_by_member?.display_name ?? ""} · {dmy(x.created_at)}</span>
                      </li>
                    ))}
                  </ul>
                  {d.versions.length > 1 ? <Button className="mt-3" size="sm" onClick={() => router.push(`/contracts/${c.id}/compare`)}>So sánh phiên bản</Button> : null}
                </Panel>
              </div>
            </div>
            <RiskConfirm
              open={confirmVoid}
              onClose={() => setConfirmVoid(false)}
              tone="danger"
              title="Sửa nội dung khi đang ký"
              confirmLabel={`Thu hồi yêu cầu ký và tạo v${v.version + 1}`}
              loading={save.pending}
              items={[
                { label: "Phiên bản đang ký", value: `${c.code} v${v.version}` },
                { label: "Hash đang ký", value: <HashText hash={v.content_hash} label="" /> },
                { label: "Yêu cầu ký bị thu hồi", value: d.envelopes.filter((e) => e.active).map((e) => e.external_id ?? e.id).join(", ") || "Không có" }
              ]}
              note={<NoteBox tone="warning">Người ký sẽ không ký tiếp được bản cũ. Callback đến muộn của bản cũ chỉ được lưu, không khôi phục bản cũ.</NoteBox>}
              onConfirm={async () => {
                setConfirmVoid(false);
                await doSave(d);
              }}
            />
          </>
        );
      }}
    </ApiState>
  );
}
