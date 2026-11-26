"use client";
/** Thành phần cổng đối tác của G3 (M36): kiểu dữ liệu và nhãn trạng thái thu / hoa hồng của đơn được ghi nhận. Không lộ thông tin khách. */
import { vnd } from "@taki/domain";
import { shortMoney, type Commission } from "@/components/g3-ui";

export interface PortalOrder {
  order_id: string;
  customer_code: string;
  confirmed_at: string | null;
  order_status: string;
  eligible: string;
  collected: string;
  refunded: string;
  collection_status: "cancelled" | "full" | "partial" | "none" | "refunded";
  commission: Commission;
  commission_status: "none" | "review" | "holding" | "available" | "reserved" | "partially_paid" | "paid";
  attribution_label: string;
}

export interface PortalLead {
  code: string;
  customer_code: string;
  need: string | null;
  channel: string | null;
  public_result: string;
  public_result_label: string;
  protected_until: string | null;
  occurred_at: string | null;
  received_at: string | null;
}

export function collectionText(o: Pick<PortalOrder, "collection_status" | "collected" | "refunded">): string {
  switch (o.collection_status) {
    case "full":
      return `Thu đủ · ${shortMoney(o.collected)}`;
    case "partial":
      return `Thu một phần · ${shortMoney(o.collected)}`;
    case "refunded":
      return `Thu ${shortMoney(o.collected)} · hoàn ${shortMoney(o.refunded)}`;
    case "cancelled":
      return `Đơn hủy · ${o.collected === "0" ? "Chưa thu" : `thu ${shortMoney(o.collected)}`}`;
    default:
      return "Chưa thu";
  }
}

export function commissionText(o: Pick<PortalOrder, "commission_status" | "commission">): string {
  const c = o.commission;
  switch (o.commission_status) {
    case "holding":
      return `Giữ ${vnd(c.holding)}`;
    case "available":
      return `Khả dụng ${vnd(c.available)}`;
    case "reserved":
      return `Đang chờ chi ${vnd(c.reserved)}`;
    case "partially_paid":
      return "Đã chi một phần";
    case "paid":
      return "Đã chi";
    case "review":
      return "Đang kiểm tra · chưa phát sinh";
    default:
      return "Không phát sinh";
  }
}
