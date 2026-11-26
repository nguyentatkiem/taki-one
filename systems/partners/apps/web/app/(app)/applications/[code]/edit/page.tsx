"use client";
/** M03 · Sửa hồ sơ đăng ký (mỗi lần lưu có thay đổi tạo revision mới). Hồ sơ từ cổng/trang công khai chỉ người gửi sửa. */
import Link from "next/link";
import { useParams } from "next/navigation";
import { ApiState, PageHeader } from "@/components/page";
import { NoteBox } from "@/components/common";
import { ApplicationForm } from "@/components/g1-application-form";
import type { ApplicationDetail } from "@/components/g1-shared";
import { useApi } from "@/lib/api";

export default function EditApplicationPage() {
  const { code } = useParams<{ code: string }>();
  const state = useApi<ApplicationDetail>(`/applications/${encodeURIComponent(code)}`);
  return (
    <ApiState state={state}>
      {(d) =>
        d.can_edit ? (
          <ApplicationForm key={`${d.id}:${d.revision}`} initial={d} />
        ) : (
          <div>
            <PageHeader code="M03" title="Hồ sơ đăng ký hợp tác" subtitle="Thông tin · Theo phạm vi được cấp" breadcrumb={[{ href: "/applications", label: "Hồ sơ đăng ký" }, { href: `/applications/${d.code}`, label: d.code }]} />
            <NoteBox tone="warning">
              {d.source !== "staff" ? `Hồ sơ ${d.code} do ${d.source_label.toLowerCase()} gửi: chỉ người gửi được sửa nội dung. ` : `Hồ sơ ${d.code} đang ở trạng thái ${d.state_label}; không sửa được. `}
              <Link href={`/applications/${d.code}`} className="font-semibold underline">Mở hồ sơ thẩm định</Link>
            </NoteBox>
          </div>
        )
      }
    </ApiState>
  );
}
