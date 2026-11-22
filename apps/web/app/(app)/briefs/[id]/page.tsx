"use client";
/** S14 Brief nội dung chuyên sâu (/briefs/:id) · nhóm G3. Khung tạm: nhóm G3 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Brief nội dung chuyên sâu" subtitle="Tạo brief theo intent, insight, bằng chứng và mục tiêu chuyển đổi." />
      <Notice tone="info" title="Đang dựng">Màn hình S14 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
