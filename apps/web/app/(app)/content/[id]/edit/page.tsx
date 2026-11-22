"use client";
/** S15 Trình biên tập AI (/content/:id/edit) · nhóm G3. Khung tạm: nhóm G3 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Trình biên tập AI" subtitle="Viết, chỉnh sửa và đối chiếu nội dung với brief và nguồn." />
      <Notice tone="info" title="Đang dựng">Màn hình S15 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
