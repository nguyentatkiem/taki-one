"use client";
/** S38 Quyền tự động và giới hạn chi phí (/policies) · nhóm G6. Khung tạm: nhóm G6 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Quyền tự động và giới hạn chi phí" subtitle="Thiết lập quyền, giới hạn thay đổi, API và chi phí AI theo vai trò." />
      <Notice tone="info" title="Đang dựng">Màn hình S38 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
