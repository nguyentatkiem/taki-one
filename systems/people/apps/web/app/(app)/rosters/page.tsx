"use client";
import { PageHeader } from "@/components/page";
import { RosterBoard } from "@/components/g3-rosters";

export default function Page() {
  return (
    <div>
      <PageHeader title="Xếp ca và đổi ca" subtitle="Xếp ca theo nhu cầu, kỹ năng, khả dụng và giới hạn thời gian làm việc." />
      <RosterBoard />
    </div>
  );
}
