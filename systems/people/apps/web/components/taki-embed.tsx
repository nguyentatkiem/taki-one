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

/**
 * Theme TAKI ONE: ô icon của thẻ chỉ số xoay 4 màu theo thứ tự thẻ trong cùng lưới (docs/THEME.md mục 4).
 * Chỉ chạy khi nhúng; gắn data-taki-kpi-i (0-3) lên từng [data-taki-kpi], CSS trong globals.css đọc thuộc tính này.
 */
function KpiColors() {
  React.useEffect(() => {
    if (!isEmbedded()) return;
    let raf = 0;
    const apply = () => {
      raf = 0;
      const groups = new Map<Element, Element[]>();
      document.querySelectorAll("[data-taki-kpi]").forEach((el) => {
        const tile = el.closest("a") ?? el;
        const host = tile.parentElement;
        if (!host) return;
        const list = groups.get(host) ?? [];
        list.push(el);
        groups.set(host, list);
      });
      groups.forEach((list) => list.forEach((el, i) => {
        const v = String(i % 4);
        if (el.getAttribute("data-taki-kpi-i") !== v) el.setAttribute("data-taki-kpi-i", v);
      }));
    };
    const schedule = () => { if (!raf) raf = window.requestAnimationFrame(apply); };
    schedule();
    const obs = new MutationObserver(schedule);
    obs.observe(document.body, { childList: true, subtree: true });
    return () => { obs.disconnect(); if (raf) window.cancelAnimationFrame(raf); };
  }, []);
  return null;
}

export function TakiEmbedReporter() {
  return (
    <React.Suspense fallback={null}>
      <Reporter />
      <KpiColors />
    </React.Suspense>
  );
}
