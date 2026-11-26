"use client";
/** Chế độ nhúng TAKI ONE (docs/BRIDGE_CONTRACT.md mục 4): báo đường dẫn cho vỏ mỗi lần đổi route. Chỉ chạy khi nằm trong iframe. */
import * as React from "react";
import { usePathname, useSearchParams } from "next/navigation";

export function useTakiEmbed(): boolean {
  const [embed, setEmbed] = React.useState(false);
  React.useEffect(() => { setEmbed(document.documentElement.dataset.takiEmbed === "1"); }, []);
  return embed;
}

export function TakiEmbedRouteReporter() {
  const pathname = usePathname();
  const search = useSearchParams();
  const qs = search?.toString() ?? "";
  React.useEffect(() => {
    if (document.documentElement.dataset.takiEmbed !== "1") return;
    // Chờ một nhịp để tiêu đề trang của route mới được Next cập nhật
    const t = setTimeout(() => {
      window.parent.postMessage({ type: "taki-one:route", app: "knowledge", path: location.pathname + location.search, title: document.title }, "*");
    }, 60);
    return () => clearTimeout(t);
  }, [pathname, qs]);
  return null;
}
