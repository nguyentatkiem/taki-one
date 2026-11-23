"use client";
import { PageHeader } from "@/components/page";
import { ClockScreen } from "@/components/g2-clock";

export default function Page() {
  return (
    <div>
      <PageHeader title="Chấm công di động và địa điểm" subtitle="Nhận chấm công có kiểm soát, vị trí tại thời điểm thao tác và phương án thay thế." />
      <ClockScreen />
    </div>
  );
}
