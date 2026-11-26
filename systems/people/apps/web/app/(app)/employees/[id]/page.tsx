"use client";
import { useParams } from "next/navigation";
import { Employee360Screen } from "@/components/g1-employee-360";

export default function Page() {
  const params = useParams<{ id: string }>();
  return <Employee360Screen id={params.id} />;
}
