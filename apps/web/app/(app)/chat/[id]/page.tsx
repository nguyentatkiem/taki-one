"use client";
import { Suspense } from "react";
import { useParams } from "next/navigation";
import { useChrome } from "@/components/shell";
import { ConversationView } from "@/components/g1-conversation";
import { useQueryParams } from "@/components/g1-shared";

/** M03 Chat cá nhân / M04 Chat nhóm / M34 Chat mobile. */
function Inner() {
  useChrome({ fullBleed: true, mobileTopBar: false });
  const { id } = useParams<{ id: string }>();
  const params = useQueryParams();
  return <ConversationView key={`${id}:${params.get("focus") ?? ""}`} id={id} focusId={params.get("focus")} />;
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
