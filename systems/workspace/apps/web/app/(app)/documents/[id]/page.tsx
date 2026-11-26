"use client";
import { useParams } from "next/navigation";
import { DocumentViewer } from "@/components/g2-documents";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <DocumentViewer key={id} id={id} />;
}
