"use client";
/** S24 Lập chỉ mục và sitemap (/technical/indexing) · nhóm G4. Khung tạm: nhóm G4 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Lập chỉ mục và sitemap" subtitle="Theo dõi URL được phát hiện, gửi sitemap, kiểm tra index và lỗi." />
      <Notice tone="info" title="Đang dựng">Màn hình S24 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
