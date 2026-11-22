"use client";
/** S18 Lịch biên tập và xuất bản (/calendar) · nhóm G3. Khung tạm: nhóm G3 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Lịch biên tập và xuất bản" subtitle="Điều phối sản xuất, chuyên gia duyệt và lịch đăng." />
      <Notice tone="info" title="Đang dựng">Màn hình S18 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
