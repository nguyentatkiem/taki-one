"use client";
import { Suspense } from "react";
import { NewGroupForm } from "@/components/g1-settings";

/** M06 Tạo nhóm hoặc kênh. */
function Inner() {
  return <NewGroupForm />;
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
