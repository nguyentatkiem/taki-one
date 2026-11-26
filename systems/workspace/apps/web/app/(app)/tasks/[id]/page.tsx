"use client";
import { useParams } from "next/navigation";
import { TaskDetailScreen } from "@/components/g3-task-detail";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <TaskDetailScreen key={id} id={id} />;
}
