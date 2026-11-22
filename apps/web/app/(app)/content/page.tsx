"use client";
/** S20 Kho nội dung và vòng đời URL (/content) · nhóm G3. Khung tạm: nhóm G3 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Kho nội dung và vòng đời URL" subtitle="Quản lý bài, trang sản phẩm và URL với trạng thái vòng đời." />
      <Notice tone="info" title="Đang dựng">Màn hình S20 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
