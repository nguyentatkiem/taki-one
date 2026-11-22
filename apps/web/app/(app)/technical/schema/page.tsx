"use client";
/** S27 Schema và dữ liệu có cấu trúc (/technical/schema) · nhóm G4. Khung tạm: nhóm G4 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Schema và dữ liệu có cấu trúc" subtitle="Sinh và kiểm tra schema từ dữ kiện hiển thị trên trang." />
      <Notice tone="info" title="Đang dựng">Màn hình S27 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
