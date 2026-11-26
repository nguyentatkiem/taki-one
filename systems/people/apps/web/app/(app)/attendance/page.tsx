"use client";
import { PageHeader } from "@/components/page";
import { AttendanceOverview } from "@/components/g2-attendance";

export default function Page() {
  return (
    <div>
      <PageHeader title="Tổng quan chấm công" subtitle="Quan sát công theo ca được phân và tình trạng dữ liệu thiết bị." />
      <AttendanceOverview />
    </div>
  );
}
