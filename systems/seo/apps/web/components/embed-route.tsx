"use client";
/**
 * Chế độ nhúng TAKI ONE: mỗi lần route đổi (kể cả lần đầu) báo {type:"taki-one:route"} cho vỏ.
 * Chỉ gửi khi html[data-taki-embed="1"]; payload chỉ gồm đường dẫn và tiêu đề tab.
 */
import * as React from "react";
import { usePathname, useSearchParams } from "next/navigation";

function Reporter() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const last = React.useRef("");
  React.useEffect(() => {
    if (document.documentElement.dataset.takiEmbed !== "1") return;
    const path = pathname + (search ? `?${search}` : "");
    const send = () => {
      const key = `${path}\n${document.title}`;
      if (key === last.current) return;
      last.current = key;
      window.parent.postMessage({ type: "taki-one:route", app: "seo", path, title: document.title }, "*");
    };
    send();
    // Next cập nhật <title> sau khi đổi route nên gửi lại khi tiêu đề đổi (cùng path, khử trùng)
    const el = document.querySelector("title");
    const mo = el ? new MutationObserver(send) : null;
    if (el && mo) mo.observe(el, { childList: true, characterData: true, subtree: true });
    return () => mo?.disconnect();
  }, [pathname, search]);
  return null;
}

export function EmbedRouteReporter() {
  return (
    <React.Suspense fallback={null}>
      <Reporter />
    </React.Suspense>
  );
}
