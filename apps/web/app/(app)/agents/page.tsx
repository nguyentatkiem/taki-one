"use client";
/** S37 Trung tâm điều phối AI Agent (/agents) · nhóm G6. Khung tạm: nhóm G6 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Trung tâm điều phối AI Agent" subtitle="Phân công agent chuyên trách theo đồ thị phụ thuộc và quyền." />
      <Notice tone="info" title="Đang dựng">Màn hình S37 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
