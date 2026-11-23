"use client";
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { ComposeScreen } from "@/components/g5-compose";

function Keyed() {
  // Mở bản nháp khác hoặc soạn bài mới trên cùng đường dẫn: dựng lại biểu mẫu
  const draft = useSearchParams().get("draft") ?? "new";
  return <ComposeScreen key={draft} />;
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <Keyed />
    </Suspense>
  );
}
