"use client";
/**
 * Chế độ nhúng TAKI ONE (docs/BRIDGE_CONTRACT.md mục 4): báo đường dẫn và tiêu đề tab cho vỏ mỗi lần route đổi.
 * Chỉ chạy khi html[data-taki-embed="1"]; mở độc lập thì không làm gì. Không gửi dữ liệu nghiệp vụ.
 */
import * as React from "react";
import { usePathname, useSearchParams } from "next/navigation";

const APP_ID = "ads";

export function useTakiEmbed(): boolean {
  const [embed, setEmbed] = React.useState(false);
  React.useEffect(() => setEmbed(document.documentElement.dataset.takiEmbed === "1"), []);
  return embed;
}

function Reporter() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  React.useEffect(() => {
    if (document.documentElement.dataset.takiEmbed !== "1") return;
    const send = () => window.parent.postMessage({ type: "taki-one:route", app: APP_ID, path: window.location.pathname + window.location.search, title: document.title }, "*");
    send();
    // tiêu đề trang có thể cập nhật sau khi route đổi
    const t = setTimeout(send, 400);
    return () => clearTimeout(t);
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
