"use client";
import { Suspense } from "react";
import { ChatHome } from "@/components/g1-inbox";

/** M02 Hộp thư (máy tính) / M33 Hộp thư mobile. */
function Inner() {
  return <ChatHome />;
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
