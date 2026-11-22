"use client";
/** S12 Khoảng trống và cơ hội SEO (/opportunities) · nhóm G2. Khung tạm: nhóm G2 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Khoảng trống và cơ hội SEO" subtitle="Ưu tiên cơ hội dựa trên phù hợp kinh doanh và bằng chứng." />
      <Notice tone="info" title="Đang dựng">Màn hình S12 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
