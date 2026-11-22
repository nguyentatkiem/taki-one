"use client";
/** S02 Danh mục website (/projects) · nhóm G1. Khung tạm: nhóm G1 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Danh mục website" subtitle="Điều hành nhiều website, thương hiệu và thị trường độc lập." />
      <Notice tone="info" title="Đang dựng">Màn hình S02 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
