"use client";
import { Suspense } from "react";
import { useParams } from "next/navigation";
import { AssignScreen } from "@/components/g1-assign";

/** M20 Giao việc từ tin nhắn (?message=<id>). */
function Inner() {
  const { id } = useParams<{ id: string }>();
  return <AssignScreen id={id} />;
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
