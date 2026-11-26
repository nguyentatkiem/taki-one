"use client";
import { Suspense } from "react";
import { CommunitiesScreen } from "@/components/g5-communities";

export default function Page() {
  return (
    <Suspense fallback={null}>
      <CommunitiesScreen />
    </Suspense>
  );
}
