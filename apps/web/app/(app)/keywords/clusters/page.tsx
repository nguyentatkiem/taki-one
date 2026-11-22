"use client";
/** S09 Phân cụm và ý định tìm kiếm (/keywords/clusters) · nhóm G2. Khung tạm: nhóm G2 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Phân cụm và ý định tìm kiếm" subtitle="Kết hợp ngữ nghĩa và cấu trúc SERP để lập cụm từ khóa." />
      <Notice tone="info" title="Đang dựng">Màn hình S09 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
