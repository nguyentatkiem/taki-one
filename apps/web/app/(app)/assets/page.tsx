"use client";
/** S17 Thư viện hình ảnh và media (/assets) · nhóm G3. Khung tạm: nhóm G3 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Thư viện hình ảnh và media" subtitle="Quản lý media có quyền sử dụng, alt text và tối ưu dung lượng." />
      <Notice tone="info" title="Đang dựng">Màn hình S17 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
