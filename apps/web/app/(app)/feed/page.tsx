"use client";
import { Suspense } from "react";
import { FeedScreen } from "@/components/g5-feed";

export default function Page() {
  return (
    <Suspense fallback={null}>
      <FeedScreen />
    </Suspense>
  );
}
