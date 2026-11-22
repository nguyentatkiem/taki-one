"use client";
/** S35 Chuyển đổi và doanh thu SEO (/revenue) · nhóm G6. Khung tạm: nhóm G6 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Chuyển đổi và doanh thu SEO" subtitle="Đối chiếu traffic với lead, đơn và doanh thu theo mô hình phân bổ." />
      <Notice tone="info" title="Đang dựng">Màn hình S35 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
