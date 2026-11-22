"use client";
/** S16 Kiểm duyệt và chất lượng bài (/reviews/:id) · nhóm G3. Khung tạm: nhóm G3 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Kiểm duyệt và chất lượng bài" subtitle="Kiểm tra nội dung, nguồn, thương hiệu và SEO trước xuất bản." />
      <Notice tone="info" title="Đang dựng">Màn hình S16 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
