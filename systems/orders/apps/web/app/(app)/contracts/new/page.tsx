"use client";
/**
 * Soạn hợp đồng mới từ đơn (/contracts/new?order=): chọn mẫu ĐÃ DUYỆT, xem trước nội dung điền sẵn từ đơn/khách/lịch thu,
 * biến còn thiếu tô đỏ; "Tạo bản nháp" tạo HD-xxx v1 rồi chuyển sang M10.
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { FilePlus2 } from "lucide-react";
import { Button, Field, Notice, Select, StatusBadge } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { EmptyHint, Money, MissingList } from "@/components/common";
import { ActionError, Panel, RenderedClause, type CheckOut, type Content } from "@/components/g2-shared";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { dmy, money } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Tpl { id: string; code: string; name: string; applies: string; deal_type: string; current_version: { id: string; version: number; status: string; effective_from: string | null } | null }
interface Prefill { order: { id: string; code: string; status: string; current_obligation: string | null; currency: string; contract_required: boolean }; template: { id: string; name: string; version: number; applies: string }; content: Content; check: CheckOut }

export default function NewContractPage() {
  const router = useRouter();
  const { can } = useSession();
  const [p, setP] = useUrlState({ order: "", template: "" });
  const tpls = useApi<{ items: Tpl[] }>("/contract-templates");
  const usable = (tpls.data?.items ?? []).filter((t) => t.deal_type !== "amendment" && t.current_version?.status === "approved");
  const tplId = p.template || usable[0]?.id || "";
  const pre = useApi<Prefill>(p.order && tplId ? `/contracts/prefill?order_id=${encodeURIComponent(p.order)}&template_id=${encodeURIComponent(tplId)}` : null);
  const create = useAction(async (key: string) => api.post<{ id: string; code: string }>("/contracts", { order_id: p.order, template_id: tplId }, key));

  if (!p.order) {
    return (
      <>
        <PageHeader code="M08" title="Soạn hợp đồng" breadcrumb={[{ href: "/contracts", label: "Hợp đồng" }, { href: "/contracts/new", label: "Soạn mới" }]} />
        <EmptyHint title="Chưa chọn đơn" description="Mở danh sách hợp đồng, bấm Soạn hợp đồng và chọn đơn chưa có hợp đồng." action={<Button onClick={() => router.push("/contracts")}>Về danh sách hợp đồng</Button>} />
      </>
    );
  }
  return (
    <>
      <PageHeader
        code="M10"
        title="Soạn hợp đồng từ đơn"
        subtitle="Điền sẵn từ đơn, khách, lịch thu đang hiệu lực và mẫu đã duyệt"
        breadcrumb={[{ href: "/contracts", label: "Hợp đồng" }, { href: `/contracts/new?order=${p.order}`, label: "Soạn mới" }]}
        actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[260px]" icon={<FilePlus2 className="h-4 w-4" />} loading={create.pending} disabledReason={!can("contract.draft") ? "Bạn không có quyền soạn hợp đồng" : !pre.data ? "Đang tải nội dung điền sẵn" : null} onClick={async () => { const r = await create.run(); if (r) router.push(`/contracts/${r.data.id}/editor`); }}>Tạo bản nháp</Button>}
      />
      <ActionError error={create.error} />
      <div className="mt-4 grid grid-cols-1 gap-5 lg:grid-cols-[1fr_380px]">
        <ApiState state={pre}>
          {(d) => (
            <Panel title={`Nội dung điền sẵn · ${d.order.code}`}>
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Đơn hàng liên kết"><p className="rounded-md border border-border px-3 py-2.5 text-[15px]">{d.order.code}</p></Field>
                <Field label="Tổng nghĩa vụ"><p className="rounded-md border border-border px-3 py-2.5 text-[15px]"><Money value={d.order.current_obligation} /></p></Field>
                {d.content.parties.map((pt) => (
                  <Field key={pt.role} label={pt.role === "buyer" ? "Bên mua · đại diện ký" : "Bên bán · đại diện ký"}>
                    <p className="rounded-md border border-border px-3 py-2.5 text-[15px]">{pt.legal_name ?? "Chưa có"} · {pt.representative ?? <span className="text-danger">chưa xác định</span>}{pt.representative && !pt.authority_verified ? <span className="ml-1 text-warning">(cần xác minh thẩm quyền)</span> : null}</p>
                  </Field>
                ))}
                <Field label="Lịch thanh toán (lịch thu đang hiệu lực)" className="md:col-span-2">
                  <ul className="rounded-md border border-border px-3 py-2 text-sm">
                    {d.content.schedule.length ? d.content.schedule.map((s) => <li key={s.seq} className="flex justify-between py-1"><span>{s.label} · hạn {dmy(s.due_date)}</span><span className="font-semibold">{money(s.amount)}</span></li>) : <li className="text-muted">Đơn chưa có lịch thu đang hiệu lực</li>}
                  </ul>
                </Field>
              </div>
              <div className="mt-5 rounded-lg border border-border bg-subtle/40 p-4">
                <h3 className="font-bold text-navy">Nội dung hợp đồng · Bản nháp</h3>
                {d.content.clauses.map((c) => (
                  <div key={c.key} className="mt-3">
                    <p className="font-semibold text-navy">{c.title} {c.locked ? <StatusBadge tone="neutral">Điều khoản khoá</StatusBadge> : null}</p>
                    <p className="mt-1 text-sm leading-relaxed text-text"><RenderedClause text={c.text} values={d.content.variables} /></p>
                  </div>
                ))}
              </div>
            </Panel>
          )}
        </ApiState>
        <div className="space-y-4">
          <Panel title="Mẫu hợp đồng">
            <ApiState state={tpls} skeletonRows={2}>
              {() => (
                <Field label="Mẫu đã duyệt" htmlFor="tpl" hint="Chỉ mẫu có phiên bản đã duyệt; sửa mẫu sau này không đổi hợp đồng đã phát hành">
                  <Select id="tpl" value={tplId} onChange={(e) => setP({ template: e.target.value })}>
                    {usable.map((t) => <option key={t.id} value={t.id}>{t.name} v{t.current_version?.version} · {t.applies}</option>)}
                  </Select>
                </Field>
              )}
            </ApiState>
          </Panel>
          {pre.data ? (
            <Panel title="Kiểm tra trước khi tiếp tục">
              {pre.data.check.missing_variables.length ? <MissingList title="Biến bắt buộc còn trống (điền ở bước soạn)" items={pre.data.check.missing_variables} /> : <Notice tone="success" title="Đủ biến bắt buộc" />}
              <ul className="mt-3 space-y-2 text-sm">
                {pre.data.check.issues.filter((i) => i.code !== "VARIABLE_MISSING").map((i, k) => <li key={k} className={i.blocking ? "text-danger" : "text-warning"}>• {i.message}</li>)}
              </ul>
            </Panel>
          ) : null}
        </div>
      </div>
    </>
  );
}
