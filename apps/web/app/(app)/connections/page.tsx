"use client";
/** S04 Kết nối và chất lượng dữ liệu (/connections) · nhóm G1. Khung tạm: nhóm G1 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Kết nối và chất lượng dữ liệu" subtitle="Quản lý GSC, GA4, CMS, CRM và nhà cung cấp nghiên cứu." />
      <Notice tone="info" title="Đang dựng">Màn hình S04 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
