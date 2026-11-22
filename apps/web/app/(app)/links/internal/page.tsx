"use client";
/** S26 Liên kết nội bộ và trang mồ côi (/links/internal) · nhóm G4. Khung tạm: nhóm G4 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Liên kết nội bộ và trang mồ côi" subtitle="Đề xuất liên kết theo ngữ cảnh và bảo vệ cấu trúc điều hướng." />
      <Notice tone="info" title="Đang dựng">Màn hình S26 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
