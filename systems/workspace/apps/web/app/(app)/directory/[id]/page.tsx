"use client";
import { useParams } from "next/navigation";
import { ProfileScreen } from "@/components/g2-directory";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <ProfileScreen key={id} id={id} />;
}
