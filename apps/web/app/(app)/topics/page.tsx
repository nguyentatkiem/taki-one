"use client";
/** S10 Bản đồ chủ đề và thực thể (/topics) · nhóm G2. Khung tạm: nhóm G2 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Bản đồ chủ đề và thực thể" subtitle="Xây pillar, cluster, entity và URL map theo nhu cầu." />
      <Notice tone="info" title="Đang dựng">Màn hình S10 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
