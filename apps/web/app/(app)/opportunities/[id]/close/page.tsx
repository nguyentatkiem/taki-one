"use client";
/** M22 Chốt thắng hoặc chốt mất (G3): bằng chứng thắng, lý do mất, mở lại cần quyền và lý do. */
import { useParams } from "next/navigation";
import { CloseOpportunityView } from "@/components/g3-close";

export default function CloseOpportunityPage() {
  const params = useParams<{ id: string }>();
  return <CloseOpportunityView id={String(params.id)} />;
}
