"use client";
import { PageHeader } from "@/components/page";
import { LeaveCenter } from "@/components/g3-leave";

export default function Page() {
  return (
    <div>
      <PageHeader title="Nghỉ phép và số dư" subtitle="Quản lý yêu cầu nghỉ, tích luỹ, giữ chỗ, chuyển năm và đối soát số dư." />
      <LeaveCenter />
    </div>
  );
}
