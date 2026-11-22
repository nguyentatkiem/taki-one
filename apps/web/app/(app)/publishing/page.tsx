"use client";
/** Danh sách Xuất bản CMS (/publishing) · nhóm G3: mở màn chi tiết theo id. Khung tạm. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Xuất bản CMS" />
      <Notice tone="info" title="Đang dựng">Danh sách đang được triển khai.</Notice>
    </div>
  );
}
