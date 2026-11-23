"use client";
import { PageHeader } from "@/components/page";
import { PortalView } from "@/components/g2-portal";

export default function Page() {
  return (
    <div>
      <PageHeader title="Cổng nhân viên và ứng dụng di động" subtitle="Nhân viên tự xem lịch, công, phép, phiếu lương và yêu cầu của mình" />
      <PortalView />
    </div>
  );
}
