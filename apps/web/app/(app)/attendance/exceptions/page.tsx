"use client";
import { PageHeader } from "@/components/page";
import { ExceptionWorkbench } from "@/components/g3-exceptions";

export default function Page() {
  return (
    <div>
      <PageHeader title="Ngoại lệ và giải trình công" subtitle="Đối soát thiếu log, sai ca, trùng chấm công, dữ liệu muộn và yêu cầu bổ sung." />
      <ExceptionWorkbench />
    </div>
  );
}
