"use client";
/** /sops/[id]: mở màn thiết kế theo bước (M19) của SOP. */
import * as React from "react";
import { useParams, useRouter } from "next/navigation";
import { LoadingBlock } from "@taki/design-system";

export default function SopIndexPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  React.useEffect(() => {
    router.replace(`/sops/${id}/design`);
  }, [id, router]);
  return <LoadingBlock rows={3} label="Đang mở thiết kế SOP" />;
}
