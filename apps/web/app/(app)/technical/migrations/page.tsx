"use client";
/** S28 Redirect và chuyển đổi website (/technical/migrations) · nhóm G4. Khung tạm: nhóm G4 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Redirect và chuyển đổi website" subtitle="Lập mapping URL, mô phỏng migration và phục hồi cấu hình." />
      <Notice tone="info" title="Đang dựng">Màn hình S28 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
