"use client";
/** Danh sách Hàng đợi kiểm duyệt (/reviews) · nhóm G3: mở màn chi tiết theo id. Khung tạm. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Hàng đợi kiểm duyệt" />
      <Notice tone="info" title="Đang dựng">Danh sách đang được triển khai.</Notice>
    </div>
  );
}
