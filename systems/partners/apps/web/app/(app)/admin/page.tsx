"use client";
/** /admin → M31 Phân quyền và nhật ký (mục "Quản trị" của thanh bên). */
import * as React from "react";
import { useRouter } from "next/navigation";
import { LoadingBlock } from "@taki/design-system";

export default function AdminIndexPage() {
  const router = useRouter();
  React.useEffect(() => {
    router.replace("/admin/permissions");
  }, [router]);
  return <LoadingBlock rows={2} label="Đang mở khu quản trị" />;
}
