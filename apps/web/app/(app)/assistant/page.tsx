"use client";
/** S40 Trợ lý CEO và báo cáo di động (/assistant) · nhóm G6. Khung tạm: nhóm G6 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Trợ lý CEO và báo cáo di động" subtitle="Hỏi đáp có nguồn, báo cáo định kỳ và duyệt theo quyền trên mobile." />
      <Notice tone="info" title="Đang dựng">Màn hình S40 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
