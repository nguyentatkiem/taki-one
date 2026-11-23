"use client";
import { useParams } from "next/navigation";
import { CalculationScreen } from "@/components/g4-payslip";

export default function Page() {
  const p = useParams<{ run: string; id: string }>();
  return <CalculationScreen runId={p.run} employmentId={p.id} />;
}
