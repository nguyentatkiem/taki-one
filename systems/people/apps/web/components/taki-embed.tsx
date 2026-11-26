"use client";
/**
 * Chế độ nhúng TAKI ONE (docs/BRIDGE_CONTRACT.md mục 4): mỗi lần route đổi (kể cả lần đầu) báo đường dẫn + tiêu đề cho vỏ.
 * Chỉ gửi khi nằm trong iframe; payload không chứa dữ liệu nghiệp vụ.
 */
import * as React from "react";
import { usePathname, useSearchParams } from "next/navigation";

const APP_ID = "people";

function isEmbedded(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function Reporter() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  React.useEffect(() => {
    if (!isEmbedded()) return;
    const path = window.location.pathname + window.location.search;
    let last = "";
    const send = () => {
      const key = `${path}\n${document.title}`;
      if (key === last) return;
      last = key;
      window.parent.postMessage({ type: "taki-one:route", app: APP_ID, path, title: document.title }, "*");
    };
    send();
    // Tiêu đề trang cập nhật sau khi route commit: gửi lại khi <title> đổi (cùng đường dẫn).
    const titleEl = document.querySelector("title");
    const obs = titleEl ? new MutationObserver(send) : null;
    if (titleEl && obs) obs.observe(titleEl, { childList: true, characterData: true, subtree: true });
    const t = window.setTimeout(send, 300);
    return () => {
      obs?.disconnect();
      window.clearTimeout(t);
    };
  }, [pathname, search]);
  return null;
}

export function TakiEmbedReporter() {
  return (
    <React.Suspense fallback={null}>
      <Reporter />
    </React.Suspense>
  );
}
