"use client";
/**
 * M01 · Tổng quan kênh đối tác. Bố cục ảnh: 4 thẻ (Hoa hồng ròng, Đang giữ, Khả dụng, Đã chi xác minh), khối "Cơ sở hoa hồng" thanh ngang
 * (2/3) + "Cần xử lý" (1/3), khối rộng "Số liệu thống nhất". Mọi số từ GET /dashboard theo phạm vi người xem (as_of, VND, mẫu số).
 * Batch nháp không làm giảm khả dụng; đơn đang kiểm tra/chờ attribution không vào cơ sở tạo Earn.
 */
import { useRouter } from "next/navigation";
import { CheckCircle2 } from "lucide-react";
import { Button, Notice } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { EmptyHint, Money, MoneyShort, StatTile } from "@/components/common";
import { ActionList, asOfLabel, BasisBars, dongText, G6Card, joinVi, millions } from "@/components/g6-ui";
import { useApi } from "@/lib/api";
import { useSession } from "@/lib/session";

interface Dashboard {
  scope: { all: boolean; partners_in_scope: number };
  as_of: string;
  currency: string;
  period: { kind: string; label: string; open_period: string | null };
  money_visible: boolean;
  commission: { net_minor: string | null; gross_earned_minor: string | null; reversed_minor: string | null; holding_minor: string | null; available_minor: string | null; reserved_minor: string | null; paid_minor: string | null; holding_orders: string[]; identity_ok: boolean };
  basis: { lines_with_earn: number; orders_with_earn: number; collected_before_refund_minor: string | null; refunded_minor: string | null; net_minor: string | null; definition: string; excluded: { order_id: string; reason: string }[] };
  action_items: { key: string; kind: string; code: string; title: string; subtitle: string; detail: string | null; href: string }[];
  unified: { partners_active: number; orders_total: number; reserved_for_payout_minor: string | null; draft_batch_gross_minor: string | null; denominators: { partners: number; orders: number } };
}

const NO_MONEY = "Chỉ người có quyền được xem";

export default function DashboardPage() {
  const router = useRouter();
  const { session, canAny } = useSession();
  const state = useApi<Dashboard>("/dashboard");
  const demo = Boolean(session?.current?.tenant.is_demo);
  const d = state.data;
  const canRecon = canAny("statement.read", "period.manage");
  return (
    <div>
      <PageHeader
        code="M01"
        title="Tổng quan kênh đối tác"
        subtitle="Hoa hồng ròng · Theo phạm vi được cấp"
        actions={
          <Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[240px]" disabledReason={canRecon ? null : "Vai trò của bạn không xem đối soát"} onClick={() => router.push(d?.period.open_period ? `/periods/${d.period.open_period}` : "/periods")}>
            Xem đối soát
          </Button>
        }
      />
      <ApiState state={state}>
        {(data) => {
          const c = data.commission;
          const money = data.money_visible;
          return (
            <div className="space-y-5">
              {!money ? <Notice tone="info" title="Số tiền đã ẩn theo quyền">Vai trò của bạn chỉ xem số đếm tổng hợp; số tiền hoa hồng cần quyền xem hoa hồng.</Notice> : null}
              {money && !c.identity_ok ? <Notice tone="danger" title="Số dư không cân">Tổng các trạng thái khác hoa hồng ròng. Kiểm tra đối chiếu sổ ở M19 trước khi dùng số liệu.</Notice> : null}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <StatTile label="Hoa hồng ròng" href="/ledger" value={money ? <MoneyShort minor={c.net_minor} /> : "Ẩn"} hint={money ? `Earn ${millions(c.gross_earned_minor)} − Reverse ${millions(c.reversed_minor)} triệu` : NO_MONEY} />
                <StatTile label="Đang giữ" href="/ledger" value={money ? <Money minor={c.holding_minor} /> : "Ẩn"} hint={money ? (c.holding_orders.length ? joinVi(c.holding_orders) : "Không có dòng đang giữ") : NO_MONEY} />
                <StatTile label="Khả dụng" href="/ledger" value={money ? <Money minor={c.available_minor} /> : "Ẩn"} hint={money ? (c.reserved_minor && c.reserved_minor !== "0" ? `Đã giữ ${dongText(c.reserved_minor)} cho lệnh chi riêng` : "Chưa giữ cho lệnh chi") : NO_MONEY} />
                <StatTile label="Đã chi xác minh" href="/payouts/tracking" value={money ? <Money minor={c.paid_minor} /> : "Ẩn"} hint={money ? (demo ? "Theo nguồn thanh toán demo" : "Theo kết quả App 05 đã đối chiếu") : NO_MONEY} />
              </div>

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <G6Card title={`Cơ sở hoa hồng · ${data.basis.orders_with_earn} đơn đã phát sinh`} className="lg:col-span-2">
                  {money ? (
                    <>
                      <BasisBars
                        summary={`Thu trước hoàn ${millions(data.basis.collected_before_refund_minor)} triệu, hoàn đã xác nhận ${millions(data.basis.refunded_minor)} triệu, thu ròng ${millions(data.basis.net_minor)} triệu`}
                        rows={[
                          { key: "c", label: "Thu trước hoàn", value: data.basis.collected_before_refund_minor, color: "var(--color-primary)", text: `${millions(data.basis.collected_before_refund_minor)} triệu` },
                          { key: "r", label: "Hoàn đã xác nhận", value: data.basis.refunded_minor, color: "var(--color-warning)", text: `${millions(data.basis.refunded_minor)} triệu` },
                          { key: "n", label: "Thu ròng", value: data.basis.net_minor, color: "var(--color-success)", text: `${millions(data.basis.net_minor)} triệu` }
                        ]}
                      />
                      {data.basis.excluded.length ? (
                        <p className="mt-5 text-sm text-muted">
                          Chưa vào cơ sở tạo Earn: {data.basis.excluded.map((x) => `${x.order_id} (${x.reason.toLowerCase()})`).join(", ")}.
                        </p>
                      ) : null}
                    </>
                  ) : (
                    <p className="text-sm text-muted">{NO_MONEY}.</p>
                  )}
                </G6Card>
                <G6Card title="Cần xử lý">
                  <ActionList items={data.action_items} empty={<EmptyHint icon={<CheckCircle2 className="h-5 w-5" aria-hidden />} title="Không có việc cần xử lý" description="Trong phạm vi và quyền của bạn hiện không có tín hiệu rủi ro, tranh chấp attribution hay đợt chi bị chặn." />} />
                </G6Card>
              </div>

              <G6Card title="Số liệu thống nhất">
                <p className="text-lg font-bold text-navy md:text-xl">
                  {data.unified.partners_active} đối tác hoạt động · {data.unified.orders_total} đơn{demo ? " mẫu" : ""} · {money ? `${dongText(data.unified.reserved_for_payout_minor)} đang giữ cho lệnh chi` : "số tiền đã ẩn theo quyền"}
                </p>
                <p className="mt-4 text-sm text-muted">
                  Cập nhật {asOfLabel(data.as_of)} · {data.currency} · {data.period.label}
                  {money && data.unified.draft_batch_gross_minor !== null ? (
                    data.unified.draft_batch_gross_minor !== "0" ? <> · Batch nháp <Money minor={data.unified.draft_batch_gross_minor} /> chưa làm giảm số khả dụng.</> : " · Không có batch nháp."
                  ) : null}
                </p>
                <p className="mt-1 text-xs text-muted">Mẫu số: {data.unified.denominators.partners} đối tác, {data.unified.denominators.orders} đơn trong phạm vi được cấp.</p>
              </G6Card>
            </div>
          );
        }}
      </ApiState>
    </div>
  );
}
