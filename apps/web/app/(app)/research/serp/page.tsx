"use client";
/** S11 Đối thủ và SERP (/research/serp) · nhóm G2. Khung tạm: nhóm G2 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Đối thủ và SERP" subtitle="Phân tích kết quả tìm kiếm tại vị trí, thiết bị và thời điểm cụ thể." />
      <Notice tone="info" title="Đang dựng">Màn hình S11 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
