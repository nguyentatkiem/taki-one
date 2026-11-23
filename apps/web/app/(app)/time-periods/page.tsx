"use client";
import { PageHeader } from "@/components/page";
import { PeriodClose } from "@/components/g3-periods";

export default function Page() {
  return (
    <div>
      <PageHeader title="Khoá kỳ công và điều chỉnh hồi tố" subtitle="Chốt snapshot để tính lương; phát sinh muộn tạo delta thay vì sửa kỳ đã chốt." />
      <PeriodClose />
    </div>
  );
}
