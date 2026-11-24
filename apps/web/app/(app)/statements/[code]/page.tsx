"use client";
/**
 * M22 · Bảng kê hoa hồng: thẻ trái "ST-002 · P-002 An Phát" (bảng kê/kỳ/trạng thái, đầu kỳ, Earn trong kỳ, Reverse do hoàn,
 * Holding / Reserved / Paid, Available cuối kỳ, ghi chú theo đơn), thẻ phải "Xác nhận và xử lý" (nhãn trạng thái, 3 mục) và
 * thao tác của người lập: phát hành theo hash, mở lại (revision mới, approval lệnh chi liên quan hết hiệu lực), chốt.
 */
import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { Lock, RotateCcw, Send, Table2 } from "lucide-react";
import { Button, Notice, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { HashText, Money, NoteBox, RiskConfirm, SimpleTable, TimeText, VersionConflict } from "@/components/common";
import { BlockTag, DotList, EntryAmount, EntryType, G4Card, KVRows, orderNetNote, periodLabel, STATEMENT_TAG, STATEMENT_TONE, minus, type StatementDetail } from "@/components/g4-ui";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";

type Mode = "issue" | "reopen" | "finalize" | null;

export default function StatementPage() {
  const { code } = useParams<{ code: string }>();
  const router = useRouter();
  const toast = useToast();
  const { session } = useSession();
  const demo = Boolean(session?.current?.tenant.is_demo);
  const state = useApi<StatementDetail>(`/statements/${encodeURIComponent(code)}`);
  const [mode, setMode] = React.useState<Mode>(null);
  const [focus, setFocus] = React.useState(false);
  useRealtime(["statement.updated", "commission.updated"], () => state.reload());
  const act = useAction(async (key: string, reason: string) => {
    const s = state.data!;
    if (mode === "issue") {
      await api.post(`/statements/${s.id}/issue`, { expected_hash: s.content_hash }, key);
      toast.push({ tone: "success", title: `Đã phát hành ${s.code}`, detail: "Đối tác xác nhận hoặc khiếu nại trên cổng theo đúng phiên bản" });
    } else if (mode === "reopen") {
      const r = await api.post<{ code: string; stale_approvals: number }>(`/statements/${s.id}/reopen`, { expected_hash: s.content_hash, reason }, key);
      toast.push({ tone: "success", title: `Đã mở lại thành ${r.data.code}`, detail: r.data.stale_approvals ? `${r.data.stale_approvals} phê duyệt lệnh chi hết hiệu lực` : undefined });
      setMode(null);
      router.push(`/statements/${r.data.code}`);
      return;
    } else if (mode === "finalize") {
      await api.post(`/statements/${s.id}/finalize`, { expected_hash: s.content_hash }, key);
      toast.push({ tone: "success", title: `Đã chốt ${s.code}` });
    }
    setMode(null);
    state.reload();
  }, { silent: true });
  const err = act.error as ApiError | null;
  const showItems = () => {
    setFocus(true);
    document.getElementById("tung-khoan")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  return (
    <div>
      <PageHeader
        code="M22"
        title="Bảng kê hoa hồng"
        subtitle="Đầu kỳ · Theo phạm vi được cấp"
        breadcrumb={[{ href: "/statements", label: "Bảng kê" }, { href: `/statements/${code}`, label: code }]}
        actions={<Button variant="primary" size="lg" icon={<Table2 className="h-4 w-4" />} onClick={showItems} disabledReason={state.data ? null : "Đang tải"} className="w-full md:w-60">Xem từng khoản</Button>}
      />
      <ApiState state={state}>
        {(s) => {
          const c = s.closing;
          return (
            <div className="space-y-5">
              {s.superseded_by ? <Notice tone="info" title={`Bản này đã được thay bằng ${s.superseded_by.code} (revision ${s.superseded_by.revision})`}><Link href={`/statements/${s.superseded_by.code}`} className="font-semibold text-primary hover:underline">Mở bản hiện hành</Link></Notice> : null}
              {s.state === "draft" && s.stale.new_entries ? <Notice tone="warning" title="Bản nháp đã cũ">Có {s.stale.new_entries} bút toán mới sau khi lập ({s.stale.codes.slice(0, 5).join(", ")}). Mở lại để lập revision mới trước khi phát hành.</Notice> : null}
              {s.supplement_of.length ? <Notice tone="info" title={`Bảng kê bổ sung cho ${s.supplement_of.join(", ")}`}>Chỉ gồm bút toán chưa thuộc bảng kê gốc; số cuối kỳ xem ở bảng kê gốc.</Notice> : null}
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <G4Card title={`${s.code} · ${s.partner.code} ${s.partner.name}`} className="lg:col-span-2">
                  <KVRows
                    rows={[
                      { label: "Bảng kê", value: `Kỳ ${demo ? "mẫu " : ""}${periodLabel(s.period_code)} · ${s.state === "draft" ? "Draft" : STATEMENT_TAG[s.state] ?? s.state}` },
                      { label: demo ? "Số dư đầu kỳ demo" : "Số dư đầu kỳ", value: <Money minor={s.opening.net_earned ?? "0"} /> },
                      { label: "Earn trong kỳ", value: <Money minor={s.totals.earned} /> },
                      { label: "Reverse do hoàn", value: <Money minor={minus(s.totals.reversed)} /> },
                      ...(s.totals.recovered !== "0" ? [{ label: "Phải thu hồi sau chi", value: <Money minor={minus(s.totals.recovered)} /> }] : []),
                      { label: "Holding / Reserved / Paid", value: c ? <><Money minor={c.holding} /> / <Money minor={c.reserved} /> / <Money minor={c.paid} /></> : <span className="text-muted">Xem bảng kê gốc</span> },
                      { label: "Available cuối kỳ", value: c ? <Money minor={c.available} /> : <span className="text-muted">Xem bảng kê gốc</span> }
                    ]}
                  />
                  <div className="mt-8">
                    <NoteBox>{orderNetNote(s.by_order) || "Chưa có khoản theo đơn."} Chưa xác định số thực nhận sau khấu trừ.</NoteBox>
                  </div>
                </G4Card>
                <G4Card title="Xác nhận và xử lý">
                  <BlockTag tone={STATEMENT_TONE[s.state] ?? "neutral"}>{STATEMENT_TAG[s.state] ?? s.state}</BlockTag>
                  <div className="mt-4">
                    <DotList
                      items={[
                        { key: "detail", title: "Xem chi tiết từng đơn", sub: "Mở nguồn và công thức", href: s.by_order[0]?.order_id ? `/orders/${s.by_order[0].order_id}/calculation` : null },
                        { key: "resp", title: "Gửi phản hồi", sub: s.responses.length ? `${s.responses.length} phản hồi · lần cuối ${s.responses[s.responses.length - 1].decision === "accept" ? "xác nhận" : "khiếu nại"}` : "Nêu dòng và bằng chứng" },
                        { key: "ver", title: "Xác nhận phiên bản", sub: s.state === "draft" ? "Chỉ sau khi bảng kê phát hành" : s.issued_at ? <>Phát hành <TimeText iso={s.issued_at} /></> : "Đã phát hành" }
                      ]}
                    />
                  </div>
                  <div className="mt-4 space-y-1 text-sm text-muted">
                    <p>Revision {s.revision} · <HashText hash={s.content_hash} /></p>
                    {s.prepared_by ? <p>Người lập: {s.prepared_by.display_name}</p> : null}
                    {s.supersedes ? <p>Thay cho <Link href={`/statements/${s.supersedes.code}`} className="text-primary hover:underline">{s.supersedes.code}</Link></p> : null}
                  </div>
                  <div className="mt-4 flex flex-col gap-2">
                    {s.state === "draft" ? <Button variant="primary" icon={<Send className="h-4 w-4" />} onClick={() => setMode("issue")} disabledReason={s.actions.issue.reason} className="w-full">Phát hành để đối tác xác nhận</Button> : null}
                    {s.state === "accepted" ? <Button variant="primary" icon={<Lock className="h-4 w-4" />} onClick={() => setMode("finalize")} disabledReason={s.actions.finalize.reason} className="w-full">Chốt bảng kê</Button> : null}
                    {s.state !== "superseded" ? <Button icon={<RotateCcw className="h-4 w-4" />} onClick={() => setMode("reopen")} disabledReason={s.actions.reopen.reason} className="w-full">Mở lại thành revision mới</Button> : null}
                  </div>
                  {err?.status === 409 ? <div className="mt-3"><VersionConflict onReload={() => { act.setError(null); state.reload(); }} message={err.message} /></div> : null}
                </G4Card>
              </div>

              <G4Card id="tung-khoan" title="Từng khoản" subtitle={`${s.entry_count} bút toán trong snapshot · cut-off ${s.cut_off ? new Date(s.cut_off).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) : "chưa có"}`} className={focus ? "ring-2 ring-primary" : undefined}>
                {s.entries.length ? (
                  <SimpleTable
                    caption="Bút toán trong bảng kê"
                    head={["Bút toán", "Đơn", "Loại", "Số tiền", "Nguồn", "Kỳ"]}
                    rows={s.entries.map((e) => [e.code, e.order_id ? <Link key="o" href={`/orders/${e.order_id}/calculation`} className="hover:text-primary">{e.order_id}</Link> : "Không gắn đơn", <EntryType key="t" e={e} />, <EntryAmount key="a" e={e} />, e.source_ref ?? "Hệ thống", `${periodLabel(e.period_code)}${e.period_of_origin ? ` (gốc ${periodLabel(e.period_of_origin)})` : ""}`])}
                  />
                ) : (
                  <p className="text-sm text-muted">Snapshot không có bút toán.</p>
                )}
                {s.pending_items.length ? (
                  <div className="mt-4">
                    <NoteBox tone="warning">Chưa đủ dữ liệu, không nằm trong số tiền bảng kê: {s.pending_items.map((p) => `${p.order_id} (${p.label})`).join("; ")}.</NoteBox>
                  </div>
                ) : null}
              </G4Card>

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                <G4Card title="Phản hồi của đối tác">
                  {s.responses.length ? (
                    <ul className="space-y-2 text-sm">
                      {s.responses.map((r, i) => <li key={i} className="rounded-lg border border-border px-3 py-2"><span className="font-semibold text-navy">{r.decision === "accept" ? "Xác nhận" : "Khiếu nại"}</span> · {r.actor ?? "Đối tác"} · {r.responded_at ? <TimeText iso={r.responded_at} /> : null} · <HashText hash={r.content_hash} />{r.evidence_refs.length ? <span className="block text-muted">Bằng chứng: {r.evidence_refs.join(", ")}</span> : null}</li>)}
                    </ul>
                  ) : (
                    <p className="text-sm text-muted">{s.state === "draft" ? "Bảng kê chưa phát hành nên đối tác chưa phản hồi được." : "Chưa có phản hồi. Không coi im lặng là đồng ý."}</p>
                  )}
                </G4Card>
                <G4Card title="Lệnh chi liên quan">
                  {s.payouts.length ? (
                    <ul className="space-y-2 text-sm">
                      {s.payouts.map((p) => (
                        <li key={p.id} className="rounded-lg border border-border px-3 py-2">
                          <Link href={`/payouts/${p.batch_code}`} className="font-semibold text-navy hover:text-primary">{p.batch_code}</Link> · {p.batch_state} · dòng {p.status} · gross <Money minor={p.gross_minor} />
                          {p.approvals.length ? <span className="block text-muted">Phê duyệt: {p.approvals.map((a) => `${a.code} ${a.state === "stale" ? "hết hiệu lực" : a.state}`).join(", ")}</span> : null}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-muted">Chưa có lệnh chi gắn bảng kê này.</p>
                  )}
                </G4Card>
              </div>
              <MetaBar meta={state.meta} onRefresh={state.reload} />

              <RiskConfirm
                open={mode !== null}
                onClose={() => setMode(null)}
                onConfirm={(reason) => act.run(reason)}
                loading={act.pending}
                requireReason={mode === "reopen"}
                tone={mode === "reopen" ? "danger" : "primary"}
                title={mode === "issue" ? `Phát hành ${s.code}` : mode === "reopen" ? `Mở lại ${s.code}` : `Chốt ${s.code}`}
                confirmLabel={mode === "issue" ? "Phát hành" : mode === "reopen" ? "Mở lại" : "Chốt bảng kê"}
                items={[
                  { label: "Đối tác", value: `${s.partner.code} · ${s.partner.name}` },
                  { label: "Kỳ", value: periodLabel(s.period_code) },
                  { label: "Earn ròng", value: <Money minor={s.totals.net} /> },
                  { label: "Phiên bản", value: <>Revision {s.revision} · <HashText hash={s.content_hash} /></> },
                  ...(mode === "reopen" && s.payouts.length ? [{ label: "Lệnh chi bị ảnh hưởng", value: s.payouts.map((p) => p.batch_code).join(", ") }] : [])
                ]}
                note={mode === "reopen" ? <NoteBox tone="warning">Bản hiện tại chuyển thành bản cũ; revision mới ở trạng thái nháp. Phê duyệt lệnh chi chưa thực thi có dòng thuộc bảng kê này hết hiệu lực.</NoteBox> : mode === "issue" ? <NoteBox>Đối tác xác nhận hoặc khiếu nại trên cổng theo đúng hash này.</NoteBox> : null}
              />
            </div>
          );
        }}
      </ApiState>
    </div>
  );
}
