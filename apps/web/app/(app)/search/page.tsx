"use client";
import * as React from "react";
import { useSearchParams } from "next/navigation";
import { SearchScreen } from "@/components/g2-search";

/** Đồng bộ ?q= khi người dùng tìm từ thanh trên trong lúc đang ở trang này. */
function WithQuery() {
  const sp = useSearchParams();
  return <SearchScreen externalQ={sp.get("q")} />;
}

export default function Page() {
  return (
    <React.Suspense fallback={<SearchScreen externalQ={null} />}>
      <WithQuery />
    </React.Suspense>
  );
}
