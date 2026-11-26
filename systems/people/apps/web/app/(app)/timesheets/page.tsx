"use client";
import { PageHeader } from "@/components/page";
import { TimesheetGrid } from "@/components/g3-timesheets";

export default function Page() {
  return (
    <div>
      <PageHeader title="Bảng công tháng và truy vết" subtitle="Tổng hợp phút làm, nghỉ hưởng lương, nghỉ không lương, OT và ngoại lệ." />
      <TimesheetGrid />
    </div>
  );
}
