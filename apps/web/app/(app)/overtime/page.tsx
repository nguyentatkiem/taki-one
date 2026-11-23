"use client";
import { PageHeader } from "@/components/page";
import { OvertimeCenter } from "@/components/g3-overtime";

export default function Page() {
  return (
    <div>
      <PageHeader title="Làm thêm giờ và công tác" subtitle="Quản lý làm thêm giờ, công tác và làm việc từ xa theo quy trình đề nghị, đồng ý, phê duyệt, thực tế." />
      <OvertimeCenter />
    </div>
  );
}
