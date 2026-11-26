"use client";
import { Suspense } from "react";
import { useParams } from "next/navigation";
import { GroupSettings } from "@/components/g1-settings";

/** M06 Quản lý nhóm. */
function Inner() {
  const { id } = useParams<{ id: string }>();
  return <GroupSettings id={id} />;
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
