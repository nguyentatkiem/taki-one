"use client";
import { PageHeader } from "@/components/page";
import { EventsLog } from "@/components/g2-events";

export default function Page() {
  return (
    <div>
      <PageHeader title="Nhật ký chấm công gốc" subtitle="Lưu sự kiện gốc bất biến, đối soát thiết bị và đồng hồ lệch." />
      <EventsLog />
    </div>
  );
}
