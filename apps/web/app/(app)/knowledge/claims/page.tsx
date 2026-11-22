"use client";
/** S06 Nguồn, bằng chứng và claim (/knowledge/claims) · nhóm G1. Khung tạm: nhóm G1 thay bằng màn hoàn chỉnh. */
import { Notice } from "@taki/design-system";
import { PageHeader } from "@/components/page";

export default function Page() {
  return (
    <div className="space-y-5">
      <PageHeader title="Nguồn, bằng chứng và claim" subtitle="Truy nguyên phát biểu trong bài và xử lý mâu thuẫn." />
      <Notice tone="info" title="Đang dựng">Màn hình S06 đang được triển khai theo docs/spec/docs/04_screen_specs.md.</Notice>
    </div>
  );
}
