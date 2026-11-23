"use client";
import { Suspense } from "react";
import { useParams } from "next/navigation";
import { FilesScreen } from "@/components/g1-files";

/** M07 Tệp trong hội thoại. */
function Inner() {
  const { id } = useParams<{ id: string }>();
  return <FilesScreen id={id} />;
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
