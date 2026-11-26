"use client";
import { PageHeader } from "@/components/page";
import { ApprovalsInbox } from "@/components/g2-approvals";

export default function Page() {
  return (
    <div>
      <PageHeader title="Hộp phê duyệt và uỷ quyền" subtitle="Xử lý phê duyệt thống nhất, thay thế có thời hạn và tách người lập/người duyệt." />
      <ApprovalsInbox />
    </div>
  );
}
