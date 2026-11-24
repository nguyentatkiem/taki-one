"use client";
/** /admin: chuyển tới M31 Quyền, bảo mật và nhật ký (mục Quản trị trên thanh bên). */
import * as React from "react";
import { useRouter } from "next/navigation";
import { LoadingBlock } from "@taki/design-system";

export default function AdminIndexPage() {
  const router = useRouter();
  React.useEffect(() => {
    router.replace("/admin/permissions");
  }, [router]);
  return <LoadingBlock rows={2} label="Đang mở Quyền, bảo mật và nhật ký" />;
}
