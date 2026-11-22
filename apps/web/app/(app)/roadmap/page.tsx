"use client";
/** S13 Lộ trình và backlog SEO (/roadmap) · nhóm G2. Khung tạm: nhóm G2 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Lộ trình và backlog SEO" subtitle="Chuyển mục tiêu thành công việc có phụ thuộc và nguồn lực." />
      <Notice tone="info" title="Đang dựng">Màn hình S13 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
