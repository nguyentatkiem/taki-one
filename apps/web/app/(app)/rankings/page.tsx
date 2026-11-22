"use client";
/** S33 Theo dõi thứ hạng và biến động (/rankings) · nhóm G5. Khung tạm: nhóm G5 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Theo dõi thứ hạng và biến động" subtitle="Theo dõi snapshot theo query, location, engine và device." />
      <Notice tone="info" title="Đang dựng">Màn hình S33 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
