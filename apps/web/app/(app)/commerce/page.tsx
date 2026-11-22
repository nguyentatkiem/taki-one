"use client";
/** S30 SEO sản phẩm và trang mẫu (/commerce) · nhóm G5. Khung tạm: nhóm G5 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="SEO sản phẩm và trang mẫu" subtitle="Quản lý SEO danh mục, sản phẩm và template có dữ liệu riêng." />
      <Notice tone="info" title="Đang dựng">Màn hình S30 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
