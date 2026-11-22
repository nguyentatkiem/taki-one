"use client";
/** S25 Hiệu suất và Core Web Vitals (/technical/performance) · nhóm G4. Khung tạm: nhóm G4 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Hiệu suất và Core Web Vitals" subtitle="Theo dõi trải nghiệm thực địa và chẩn đoán phòng thử nghiệm." />
      <Notice tone="info" title="Đang dựng">Màn hình S25 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
