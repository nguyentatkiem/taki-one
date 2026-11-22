"use client";
/** S34 Hiện diện trên tìm kiếm AI (/ai-visibility) · nhóm G5. Khung tạm: nhóm G5 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Hiện diện trên tìm kiếm AI" subtitle="Đo mention, citation và traffic AI theo nguồn có thể kiểm chứng." />
      <Notice tone="info" title="Đang dựng">Màn hình S34 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
