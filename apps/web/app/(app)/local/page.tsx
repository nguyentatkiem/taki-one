"use client";
/** S31 SEO địa phương và chi nhánh (/local) · nhóm G5. Khung tạm: nhóm G5 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="SEO địa phương và chi nhánh" subtitle="Quản lý thông tin chi nhánh và theo dõi hiện diện địa phương." />
      <Notice tone="info" title="Đang dựng">Màn hình S31 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
