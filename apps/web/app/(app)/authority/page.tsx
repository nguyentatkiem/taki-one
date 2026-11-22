"use client";
/** S32 Backlink và quan hệ nội dung (/authority) · nhóm G5. Khung tạm: nhóm G5 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Backlink và quan hệ nội dung" subtitle="Theo dõi backlink, nhắc thương hiệu và cơ hội hợp tác nội dung." />
      <Notice tone="info" title="Đang dựng">Màn hình S32 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
