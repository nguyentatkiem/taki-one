"use client";
/** Khung tạm khi màn hình chưa hoàn thiện (người điều phối kiểm tra không còn dùng trước khi bàn giao). */
import { Notice } from "@taki/design-system";
import { PageHeader } from "./page";

export function ScreenPlaceholder({ code, title }: { code: string; title: string }) {
  return (
    <div>
      <PageHeader title={title} subtitle={`Màn ${code}`} />
      <Notice tone="info" title="Đang hoàn thiện">Màn hình này đang được dựng theo đặc tả.</Notice>
    </div>
  );
}
