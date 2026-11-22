"use client";
/** S08 Kho từ khóa và nhu cầu (/keywords) · nhóm G2. Khung tạm: nhóm G2 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Kho từ khóa và nhu cầu" subtitle="Thu thập, lọc và chuẩn hóa nhu cầu tìm kiếm." />
      <Notice tone="info" title="Đang dựng">Màn hình S08 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
