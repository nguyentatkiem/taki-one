"use client";
/**
 * Lead và ghi nhận: danh sách lead trong phạm vi, hồ sơ trùng/tranh chấp (M15) và yêu cầu xem xét attribution (bằng chứng đến muộn,
 * coupon sau khoá). Liên hệ chỉ hiện bản che cho nhân viên có quyền kiểm tra lead.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { Button, DataTable, Select, StatusBadge, Tabs, type Column } from "@taki/design-system";
import { LEAD_STATE, LEAD_PUBLIC_RESULT } from "@taki/contracts";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, PersonLabel, SearchBox, StateChip, TimeText, type MemberLite } from "@/components/common";
import { G3Card, type PartnerLite } from "@/components/g3-ui";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface LeadItem {
  id: string;
  code: string;
  partner: PartnerLite;
  customer_code: string;
  contact_masked: string | null;
  organization: string | null;
  need: string | null;
  channel: string | null;
  state: string;
  state_label: string;
  public_result: string;
  public_result_label: string;
  protected_until: string | null;
  occurred_at: string | null;
  sales_owner: MemberLite | null;
  lead_case_code: string | null;
}
interface CaseItem { id: string; code: string; state: string; signal: string; created_at: string; decision: string | null; reviewer: MemberLite | null; order: { order_id: string; line_id: string; attribution_state: string } | null; claims: { code: string; partner: PartnerLite | null }[] }
interface ReviewItem { code: string; state: string; order_id: string; attribution_state: string; current_partner: PartnerLite | null; requested_partner: PartnerLite | null; reason: string; outcome: string | null; created_by: MemberLite | null; created_at: string; evidence_count: number }

const CASE_STATE: Record<string, { label: string; tone: "warning" | "success" | "neutral" }> = { open: { label: "Đang mở", tone: "warning" }, resolved: { label: "Đã quyết định", tone: "success" }, rejected: { label: "Giữ nguyên", tone: "neutral" } };

export default function LeadsPage() {
  const router = useRouter();
  const { canAny, can } = useSession();
  const [f, setF] = useUrlState({ tab: "leads", state: "", q: "" });
  const [q, setQ] = React.useState(f.q);
  React.useEffect(() => {
    const t = setTimeout(() => { if (q !== f.q) setF({ q }); }, 300);
    return () => clearTimeout(t);
  }, [q, f.q, setF]);
  const leads = useApi<{ items: LeadItem[]; counts: Record<string, number>; total: number }>(f.tab === "leads" ? `/leads${qs({ state: f.state, q: f.q, limit: 200 })}` : null);
  const cases = useApi<CaseItem[]>(f.tab === "cases" ? "/lead-cases" : null);
  const reviews = useApi<ReviewItem[]>(f.tab === "reviews" && can("attribution.read") ? "/attribution-reviews" : null);
  useRealtime(["lead.updated", "attribution.updated"], () => {
    leads.reload();
    cases.reload();
    reviews.reload();
  });

  const leadCols: Column<LeadItem>[] = [
    { key: "code", header: "Mã", cell: (r) => <Link href={`/leads/${r.code}`} className="font-semibold text-primary hover:underline">{r.code}</Link> },
    { key: "partner", header: "Đối tác", cell: (r) => <span className="whitespace-nowrap">{r.partner.code} · {r.partner.name}</span> },
    { key: "customer", header: "Khách", cell: (r) => <span>{r.customer_code}{r.contact_masked ? <span className="block text-xs text-muted">{r.contact_masked}</span> : null}</span> },
    { key: "need", header: "Nhu cầu / nguồn", cell: (r) => <span>{r.need ?? "Chưa có"}<span className="block text-xs text-muted">{r.channel ?? ""}</span></span> },
    { key: "state", header: "Tình trạng", cell: (r) => <StateChip map={LEAD_STATE} value={r.state} /> },
    { key: "public", header: "Kết quả đối tác thấy", cell: (r) => <StateChip map={LEAD_PUBLIC_RESULT} value={r.public_result} /> },
    { key: "protected", header: "Bảo vệ tới", cell: (r) => <TimeText iso={r.protected_until} /> },
    { key: "owner", header: "Sales phụ trách", cell: (r) => r.sales_owner ? <PersonLabel member={r.sales_owner} size={26} /> : <span className="text-muted">Chưa phân công</span> },
    { key: "case", header: "Hồ sơ", cell: (r) => r.lead_case_code ? <Link href={`/lead-cases/${r.lead_case_code}`} className="text-primary hover:underline">{r.lead_case_code}</Link> : <span className="text-muted">Không</span> }
  ];
  const caseCols: Column<CaseItem>[] = [
    { key: "code", header: "Mã", cell: (r) => <Link href={`/lead-cases/${r.code}`} className="font-semibold text-primary hover:underline">{r.code}</Link> },
    { key: "state", header: "Tình trạng", cell: (r) => <StatusBadge tone={CASE_STATE[r.state]?.tone ?? "neutral"}>{CASE_STATE[r.state]?.label ?? r.state}</StatusBadge> },
    { key: "order", header: "Đơn", cell: (r) => r.order ? <Link href={`/attribution/${r.order.order_id}`} className="text-primary hover:underline">{r.order.order_id}</Link> : <span className="text-muted">Chưa gắn đơn</span> },
    { key: "claims", header: "Nguồn đề nghị", cell: (r) => r.claims.map((c) => `${c.code} · ${c.partner?.code ?? "?"}`).join(", ") },
    { key: "signal", header: "Tín hiệu", cell: (r) => <span className="text-sm">{r.signal}</span> },
    { key: "reviewer", header: "Người xét", cell: (r) => r.reviewer ? <PersonLabel member={r.reviewer} size={26} /> : <span className="text-muted">Chưa phân công</span> },
    { key: "created", header: "Mở lúc", cell: (r) => <TimeText iso={r.created_at} /> }
  ];
  const reviewCols: Column<ReviewItem>[] = [
    { key: "code", header: "Mã", cell: (r) => <span className="font-semibold text-navy">{r.code}</span> },
    { key: "order", header: "Đơn", cell: (r) => <Link href={`/attribution/${r.order_id}`} className="text-primary hover:underline">{r.order_id}</Link> },
    { key: "current", header: "Đang ghi nhận", cell: (r) => r.current_partner ? r.current_partner.code : <span className="text-muted">Chưa có</span> },
    { key: "requested", header: "Đề nghị cho", cell: (r) => r.requested_partner?.code ?? "Chưa xác định" },
    { key: "reason", header: "Lý do", cell: (r) => <span className="text-sm">{r.reason}</span> },
    { key: "state", header: "Tình trạng", cell: (r) => <StatusBadge tone={CASE_STATE[r.state]?.tone ?? "neutral"}>{r.state === "open" ? "Chờ người xét" : r.outcome ?? CASE_STATE[r.state]?.label ?? r.state}</StatusBadge> },
    { key: "by", header: "Người mở", cell: (r) => <PersonLabel member={r.created_by} sub={<TimeText iso={r.created_at} />} size={26} /> }
  ];

  return (
    <div>
      <PageHeader
        title="Lead và ghi nhận"
        subtitle="Lead · Theo phạm vi được cấp"
        actions={<Button variant="primary" size="lg" className="w-full sm:w-auto" icon={<Plus className="h-4 w-4" />} disabledReason={canAny("lead.create", "lead.review") ? null : "Bạn không có quyền đăng ký lead thay đối tác"} onClick={() => router.push("/leads/new")}>Đăng ký khách giới thiệu</Button>}
      />
      <Tabs className="mb-4" value={f.tab as "leads" | "cases" | "reviews"} onChange={(v) => setF({ tab: v })} tabs={[{ key: "leads", label: "Lead giới thiệu" }, { key: "cases", label: "Trùng và tranh chấp" }, { key: "reviews", label: "Yêu cầu xem xét" }]} />
      {f.tab === "leads" ? (
        <G3Card>
          <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center">
            <SearchBox className="md:w-80" value={q} onChange={setQ} placeholder="Tìm mã lead, đối tác, mã khách" />
            <Select aria-label="Lọc theo tình trạng" className="h-11 md:h-10 md:w-56" value={f.state} onChange={(e) => setF({ state: e.target.value })}>
              <option value="">Tất cả tình trạng</option>
              {Object.entries(LEAD_STATE).map(([k, v]) => <option key={k} value={k}>{v.label}{leads.data?.counts[k] !== undefined && !f.state ? ` (${leads.data.counts[k]})` : ""}</option>)}
            </Select>
          </div>
          <ApiState state={leads}>
            {(d) => (
              <>
                <DataTable columns={leadCols} rows={d.items} rowKey={(r) => r.id} caption="Lead giới thiệu" empty={<EmptyHint title="Chưa có lead trong phạm vi lọc" description="Lead do đối tác gửi qua cổng hoặc nhân viên đăng ký thay sẽ hiện ở đây." />} footer={{ total: d.total, source: "App 10 · CRM mô phỏng" }} mobileCard={(r) => (
                  <Link href={`/leads/${r.code}`} className="block">
                    <div className="flex items-center justify-between gap-2"><span className="font-bold text-navy">{r.code} · {r.partner.code}</span><StateChip map={LEAD_STATE} value={r.state} /></div>
                    <p className="mt-1 text-sm text-muted">{r.customer_code} · {r.need ?? ""}</p>
                    <p className="mt-1 text-sm text-primary">{r.public_result_label}{r.lead_case_code ? ` · ${r.lead_case_code}` : ""}</p>
                  </Link>
                )} />
                <div className="mt-3"><MetaBar meta={leads.meta} onRefresh={leads.reload} /></div>
              </>
            )}
          </ApiState>
        </G3Card>
      ) : null}
      {f.tab === "cases" ? (
        <G3Card>
          <ApiState state={cases}>
            {(d) => <DataTable columns={caseCols} rows={d} rowKey={(r) => r.id} caption="Hồ sơ trùng và tranh chấp lead" empty={<EmptyHint title="Không có hồ sơ trùng hoặc tranh chấp" />} mobileCard={(r) => (
              <Link href={`/lead-cases/${r.code}`} className="block">
                <div className="flex items-center justify-between gap-2"><span className="font-bold text-navy">{r.code}</span><StatusBadge tone={CASE_STATE[r.state]?.tone ?? "neutral"}>{CASE_STATE[r.state]?.label ?? r.state}</StatusBadge></div>
                <p className="mt-1 text-sm text-muted">{r.order?.order_id ?? "Chưa gắn đơn"} · {r.claims.map((c) => c.partner?.code).join(", ")}</p>
              </Link>
            )} />}
          </ApiState>
        </G3Card>
      ) : null}
      {f.tab === "reviews" ? (
        <G3Card>
          {!can("attribution.read") ? <EmptyHint title="Bạn không có quyền xem yêu cầu xem xét attribution" /> : (
            <ApiState state={reviews}>
              {(d) => <DataTable columns={reviewCols} rows={d} rowKey={(r) => r.code} caption="Yêu cầu xem xét attribution" empty={<EmptyHint title="Không có yêu cầu xem xét" description="Bằng chứng đến muộn hoặc coupon gắn sau khi khoá sẽ mở yêu cầu ở đây." />} mobileCard={(r) => (
                <Link href={`/attribution/${r.order_id}`} className="block">
                  <div className="flex items-center justify-between gap-2"><span className="font-bold text-navy">{r.code} · {r.order_id}</span><StatusBadge tone={CASE_STATE[r.state]?.tone ?? "neutral"}>{r.state === "open" ? "Chờ người xét" : CASE_STATE[r.state]?.label ?? r.state}</StatusBadge></div>
                  <p className="mt-1 text-sm text-muted">{r.current_partner?.code ?? "Chưa có"} → {r.requested_partner?.code ?? "?"}</p>
                </Link>
              )} />}
            </ApiState>
          )}
        </G3Card>
      ) : null}
    </div>
  );
}
