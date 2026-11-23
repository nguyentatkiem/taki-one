"use client";
import { Suspense } from "react";
import { useParams } from "next/navigation";
import { ThreadsScreen } from "@/components/g1-threads";

/** M05 Luồng và tóm tắt AI. */
function Inner() {
  const { id } = useParams<{ id: string }>();
  return <ThreadsScreen id={id} />;
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
