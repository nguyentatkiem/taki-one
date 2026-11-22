"use client";
/** S23 Chẩn đoán URL chi tiết (/technical/urls/:id) · nhóm G4. Khung tạm: nhóm G4 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Chẩn đoán URL chi tiết" subtitle="Đối chiếu response, render, canonical, indexability và nguồn." />
      <Notice tone="info" title="Đang dựng">Màn hình S23 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
