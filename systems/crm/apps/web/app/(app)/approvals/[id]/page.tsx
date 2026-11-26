"use client";
/**
 * M39 Mobile phê duyệt báo giá: xem nội dung phiên bản hiện hành (giá gốc, giảm, giá sau giảm, lý do, người đề nghị);
 * bản cũ không duyệt được; yêu cầu xác nhận trước khi gửi quyết định. Dùng chung khung quyết định với M21.
 */
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/page";
import { ApprovalDecisionPanel } from "@/components/g5-common";
import { useSession } from "@/lib/session";

export default function ApprovalMobilePage() {
  const params = useParams<{ id: string }>();
  const { session } = useSession();
  const today = session?.now ? new Intl.DateTimeFormat("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date(session.now)) : undefined;
  return (
    <div className="mx-auto max-w-2xl text-[16px] md:text-sm">
      <Link href="/approvals" className="mb-3 inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-primary hover:underline">
        <ArrowLeft className="h-4 w-4" aria-hidden /> Danh sách duyệt
      </Link>
      <PageHeader code="M39 · SALES DI ĐỘNG" title="Phê duyệt báo giá" subtitle={today} />
      <ApprovalDecisionPanel id={params.id} mobile />
    </div>
  );
}
