"use client";
/**
 * Chế độ nhúng TAKI ONE (docs/BRIDGE_CONTRACT.md mục 4): báo đường dẫn + tiêu đề cho vỏ mỗi lần đổi route.
 * Chỉ chạy khi html[data-taki-embed="1"] (đã có script chặn trong <head>); mở độc lập thì không làm gì.
 */
import * as React from "react";
import { usePathname, useSearchParams } from "next/navigation";

export function useTakiEmbed(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.takiEmbed === "1";
}

function Reporter() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  React.useEffect(() => {
    if (document.documentElement.dataset.takiEmbed !== "1") return;
    const send = () => window.parent.postMessage({ type: "taki-one:route", app: "partners", path: location.pathname + location.search, title: document.title }, "*");
    send();
    // Tiêu đề trang có thể đặt sau khi route đổi: gửi lại một lần khi <title> đổi.
    const el = document.querySelector("title");
    const mo = el ? new MutationObserver(send) : null;
    if (el && mo) mo.observe(el, { childList: true, characterData: true, subtree: true });
    return () => mo?.disconnect();
  }, [pathname, search]);
  return null;
}

export function TakiEmbedRoute() {
  return (
    <React.Suspense fallback={null}>
      <Reporter />
    </React.Suspense>
  );
}
