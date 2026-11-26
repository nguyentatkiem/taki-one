"use client";
/**
 * Chế độ nhúng TAKI ONE: báo đường dẫn và tiêu đề tab cho khung cha mỗi lần đổi route.
 * Chỉ chạy khi cờ html[data-taki-embed="1"] đã được script trong <head> đặt; mở độc lập thì không làm gì.
 * Payload chỉ gồm đường dẫn và tiêu đề, không có dữ liệu nghiệp vụ.
 */
import * as React from "react";
import { usePathname, useSearchParams } from "next/navigation";

export function useTakiEmbed(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.takiEmbed === "1";
}

function RouteReporterInner() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  React.useEffect(() => {
    if (document.documentElement.dataset.takiEmbed !== "1") return;
    let last = "";
    const send = () => {
      const path = pathname + (search ? `?${search}` : "");
      const key = `${path}\n${document.title}`;
      if (key === last) return;
      last = key;
      window.parent.postMessage({ type: "taki-one:route", app: "orders", path, title: document.title }, "*");
    };
    send();
    // Tiêu đề trang được Next cập nhật sau khi route đổi: gửi lại khi <title> đổi
    const t = document.querySelector("title");
    const mo = t ? new MutationObserver(send) : null;
    if (t && mo) mo.observe(t, { childList: true, characterData: true, subtree: true });
    return () => mo?.disconnect();
  }, [pathname, search]);
  return null;
}

export function TakiEmbedRouteReporter() {
  return (
    <React.Suspense fallback={null}>
      <RouteReporterInner />
    </React.Suspense>
  );
}
