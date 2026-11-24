"use client";
/**
 * G5 · Xem nguồn qua cổng kiểm quyền (GET /source/:anchor_id). Nội dung nguồn là dữ liệu không đáng tin: render VĂN BẢN THUẦN.
 * Bản không còn hiện hành hiện cảnh báo; nguồn đã thu hồi hoặc mất quyền → thông báo, không lộ nội dung.
 */
import * as React from "react";
import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { Button, Drawer, ErrorState, ForbiddenState, KeyValue, LoadingBlock, Notice } from "@taki/design-system";
import { CONTENT_STATE } from "@taki/contracts";
import { StateChip, TimeText } from "@/components/common";
import { api, type ApiError } from "@/lib/api";

export interface SourceData {
  document_id: string;
  document_code: string;
  title: string;
  version_id: string;
  version_label: string;
  version_state: string;
  effective_from: string | null;
  effective_to: string | null;
  anchor_id: string;
  section: string;
  section_title: string | null;
  page: number | null;
  content: string;
  stale: boolean;
}

export function useSource(anchorId: string | null) {
  const [data, setData] = React.useState<SourceData | null>(null);
  const [warnings, setWarnings] = React.useState<string[]>([]);
  const [error, setError] = React.useState<ApiError | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [tick, setTick] = React.useState(0);
  React.useEffect(() => {
    if (!anchorId) return;
    let alive = true;
    setLoading(true);
    setError(null);
    setData(null);
    api
      .get<SourceData>(`/source/${encodeURIComponent(anchorId)}`)
      .then((r) => {
        if (!alive) return;
        setData(r.data);
        setWarnings(r.meta?.warnings ?? []);
      })
      .catch((e: ApiError) => alive && setError(e))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [anchorId, tick]);
  return { data, warnings, error, loading, reload: () => setTick((x) => x + 1) };
}

/** Nội dung nguồn dạng văn bản thuần (không HTML), giữ xuống dòng. */
export function PlainSource({ text, className }: { text: string; className?: string }) {
  return <div className={className ?? "whitespace-pre-wrap break-words rounded-lg border border-border bg-subtle/60 p-4 text-[15px] leading-relaxed text-text"}>{text}</div>;
}

export function SourceBody({ anchorId }: { anchorId: string }) {
  const s = useSource(anchorId);
  if (s.loading || (!s.data && !s.error)) return <LoadingBlock rows={5} label="Đang mở nguồn qua cổng kiểm quyền" />;
  if (s.error) {
    if (s.error.code === "REVOKED") return <Notice tone="danger" title="Nguồn đã bị thu hồi hoặc đang bị chặn phục vụ">Ứng dụng không hiển thị lại nội dung này. Nội dung đã đọc hoặc sao chép ra ngoài trước khi thu hồi thì không thể thu hồi lại.</Notice>;
    if (s.error.status === 404 || s.error.status === 403) return <ForbiddenState message="Bạn không có quyền xem nguồn này hoặc nguồn không còn khả dụng trong phạm vi của bạn" />;
    return <ErrorState message={s.error.message} code={s.error.code} requestId={s.error.requestId} onRetry={s.reload} />;
  }
  const d = s.data!;
  return (
    <div className="space-y-4">
      {d.stale ? <Notice tone="warning" title="Phiên bản không còn hiện hành">{s.warnings.join(" ") || "Chỉ dùng để đối chiếu."}</Notice> : null}
      <KeyValue
        items={[
          { label: "Tài liệu", value: `${d.document_code} · ${d.title}` },
          { label: "Phiên bản", value: <span className="inline-flex flex-wrap items-center gap-2">{d.version_label}<StateChip map={CONTENT_STATE} value={d.version_state} /></span> },
          { label: "Đoạn", value: `${d.section}${d.section_title ? ` · ${d.section_title}` : ""}${d.page ? ` · trang ${d.page}` : ""}` },
          { label: "Hiệu lực từ", value: <TimeText iso={d.effective_from} /> }
        ]}
      />
      <PlainSource text={d.content} />
      <Link href={`/documents/${d.document_id}`} className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-primary hover:underline">
        <ExternalLink className="h-4 w-4" aria-hidden />
        Mở tài liệu đầy đủ
      </Link>
    </div>
  );
}

/** Ngăn kéo xem nguồn (desktop) hoặc toàn màn (điện thoại: Drawer chiếm hết bề rộng). */
export function SourceDrawer({ anchorId, onClose, title = "Nguồn trả lời" }: { anchorId: string | null; onClose: () => void; title?: string }) {
  return (
    <Drawer open={Boolean(anchorId)} onClose={onClose} title={title} width={560} footer={<Button onClick={onClose}>Đóng</Button>}>
      {anchorId ? <SourceBody anchorId={anchorId} /> : null}
    </Drawer>
  );
}
