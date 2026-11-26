"use client";
/** M13 Chi tiết cơ hội (máy tính) và M36 Cơ hội bán hàng (điện thoại) của G3. */
import { useParams } from "next/navigation";
import { OpportunityDetailView } from "@/components/g3-detail";

export default function OpportunityPage() {
  const params = useParams<{ id: string }>();
  return <OpportunityDetailView id={String(params.id)} />;
}
