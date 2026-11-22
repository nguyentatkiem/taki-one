"use client";
/** S36 Thử nghiệm và vòng lặp học (/experiments) · nhóm G6. Khung tạm: nhóm G6 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Thử nghiệm và vòng lặp học" subtitle="Đánh giá thay đổi có giả thuyết, nhóm so sánh và bài học được duyệt." />
      <Notice tone="info" title="Đang dựng">Màn hình S36 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
