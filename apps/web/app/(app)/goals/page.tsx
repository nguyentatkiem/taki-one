"use client";
/** S07 KPI và năng lực triển khai (/goals) · nhóm G1. Khung tạm: nhóm G1 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="KPI và năng lực triển khai" subtitle="Phân rã doanh thu mục tiêu thành lead, nội dung và nguồn lực." />
      <Notice tone="info" title="Đang dựng">Màn hình S07 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
