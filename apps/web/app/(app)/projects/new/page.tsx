"use client";
/** S03 Khởi tạo dự án SEO (/projects/new) · nhóm G1. Khung tạm: nhóm G1 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Khởi tạo dự án SEO" subtitle="Thiết lập từ domain đến mục tiêu và baseline." />
      <Notice tone="info" title="Đang dựng">Màn hình S03 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
