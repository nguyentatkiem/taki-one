"use client";
/** S29 SEO đa ngôn ngữ và thị trường (/international) · nhóm G5. Khung tạm: nhóm G5 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="SEO đa ngôn ngữ và thị trường" subtitle="Quản lý locale, hreflang và nội dung bản địa hóa." />
      <Notice tone="info" title="Đang dựng">Màn hình S29 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
