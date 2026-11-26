"use client";
import { PageHeader } from "@/components/page";
import { ShiftLibrary } from "@/components/g3-shifts";

export default function Page() {
  return (
    <div>
      <PageHeader title="Thư viện ca và quy tắc công" subtitle="Định nghĩa ca thường, ca đêm, nghỉ giữa ca và cửa sổ ghép log." />
      <ShiftLibrary />
    </div>
  );
}
