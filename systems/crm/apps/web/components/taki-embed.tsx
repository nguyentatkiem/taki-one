"use client";
/**
 * Chế độ nhúng TAKI ONE (docs/BRIDGE_CONTRACT.md mục 4).
 * - useTakiEmbed: đọc cờ html[data-taki-embed="1"] do script chặn trong app/layout.tsx đặt.
 * - TakiEmbedRoute: khi nhúng, báo đường dẫn + tiêu đề cho vỏ mỗi lần route đổi (kể cả lần đầu).
 * Ẩn khung (sidebar, topbar, thanh dưới) làm bằng CSS trong globals.css, không qua React, để không lệch hydration.
 */
import * as React from "react";
import { Suspense } from "react";
import { usePathname, useSearchParams } from "next/navigation";

export function useTakiEmbed(): boolean {
  const [embed, setEmbed] = React.useState(false);
  React.useEffect(() => { setEmbed(document.documentElement.dataset.takiEmbed === "1"); }, []);
  return embed;
}

function RouteReporter() {
  const pathname = usePathname();
  const search = useSearchParams();
  const qs = search?.toString() ?? "";
  React.useEffect(() => {
    if (document.documentElement.dataset.takiEmbed !== "1") return;
    const send = () => {
      try {
        window.parent.postMessage({ type: "taki-one:route", app: "crm", path: location.pathname + location.search, title: document.title }, "*");
      } catch { /* bỏ qua */ }
    };
    send();
    // Tiêu đề trang thường cập nhật sau khi route đổi: gửi lại một lần khi đổi
    const t = window.setTimeout(send, 400);
    return () => window.clearTimeout(t);
  }, [pathname, qs]);
  return null;
}

export function TakiEmbedRoute() {
  return (
    <Suspense fallback={null}>
      <RouteReporter />
    </Suspense>
  );
}
