"use client";
/**
 * Chế độ nhúng TAKI ONE (docs/BRIDGE_CONTRACT.md mục 4): khi nằm trong iframe, báo đường dẫn và tiêu đề tab cho vỏ
 * mỗi lần route đổi. Cờ html[data-taki-embed="1"] do script nội tuyến trong <head> của app/layout.tsx đặt.
 * Không gửi dữ liệu nghiệp vụ, chỉ đường dẫn và tiêu đề.
 */
import * as React from "react";
import { usePathname, useSearchParams } from "next/navigation";

export function useTakiEmbed(): boolean {
  const [embed, setEmbed] = React.useState(false);
  React.useEffect(() => setEmbed(document.documentElement.dataset.takiEmbed === "1"), []);
  return embed;
}

function RouteReporter() {
  const pathname = usePathname();
  const search = useSearchParams();
  const qs = search.toString();
  React.useEffect(() => {
    if (document.documentElement.dataset.takiEmbed !== "1") return;
    const send = () => window.parent.postMessage({ type: "taki-one:route", app: "workspace", path: location.pathname + location.search, title: document.title }, "*");
    send();
    // Tiêu đề trang có thể cập nhật sau khi route đổi: gửi lại khi <title> đổi
    const el = document.querySelector("title");
    const mo = el ? new MutationObserver(send) : null;
    if (el && mo) mo.observe(el, { childList: true, characterData: true, subtree: true });
    return () => mo?.disconnect();
  }, [pathname, qs]);
  return null;
}

export function TakiEmbedBridge() {
  return (
    <React.Suspense fallback={null}>
      <RouteReporter />
    </React.Suspense>
  );
}
