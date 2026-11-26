"use client";
import { useParams } from "next/navigation";
import { ProjectBoardScreen } from "@/components/g3-project-board";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <ProjectBoardScreen key={id} id={id} />;
}
