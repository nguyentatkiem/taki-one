"use client";
/** S19 Xuất bản CMS và kiểm tra (/publishing/:id) · nhóm G3. Khung tạm: nhóm G3 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Xuất bản CMS và kiểm tra" subtitle="Xuất bản có preflight, đối soát và khôi phục khi có thể." />
      <Notice tone="info" title="Đang dựng">Màn hình S19 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
