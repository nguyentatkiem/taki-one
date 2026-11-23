"use client";
import { Suspense } from "react";
import { NewChat } from "@/components/g1-new";

/** Tin nhắn mới: chọn người → mở hoặc tạo tin nhắn riêng. */
function Inner() {
  return <NewChat />;
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
