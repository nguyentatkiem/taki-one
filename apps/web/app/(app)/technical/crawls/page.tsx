"use client";
/** S22 Thu thập và kiểm toán kỹ thuật (/technical/crawls) · nhóm G4. Khung tạm: nhóm G4 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Thu thập và kiểm toán kỹ thuật" subtitle="Crawl có phạm vi, ngân sách và phân loại lỗi kỹ thuật." />
      <Notice tone="info" title="Đang dựng">Màn hình S22 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
