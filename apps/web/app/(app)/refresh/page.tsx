"use client";
/** S21 Phát hiện suy giảm và làm mới (/refresh) · nhóm G3. Khung tạm: nhóm G3 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Phát hiện suy giảm và làm mới" subtitle="Tách suy giảm nhu cầu, vị trí, CTR và vấn đề kỹ thuật." />
      <Notice tone="info" title="Đang dựng">Màn hình S21 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
