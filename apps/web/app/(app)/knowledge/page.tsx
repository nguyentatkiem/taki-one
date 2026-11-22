"use client";
/** S05 Bộ não doanh nghiệp và ngành (/knowledge) · nhóm G1. Khung tạm: nhóm G1 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Bộ não doanh nghiệp và ngành" subtitle="Nạp kiến thức ngành, sản phẩm, khách hàng và giọng thương hiệu." />
      <Notice tone="info" title="Đang dựng">Màn hình S05 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
