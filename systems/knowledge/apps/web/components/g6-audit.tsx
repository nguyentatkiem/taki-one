"use client";
/** M31 · nhật ký trong phạm vi (GET /audit): lọc theo đối tượng, tài liệu, kết quả; sự kiện của tài liệu ngoài quyền đọc không hiện. */
import * as React from "react";
import { Button, Card, Field, Input, Select, StatusBadge } from "@taki/design-system";
import { ApiState } from "./page";
import { EmptyHint, TimeText } from "./common";
import { apiFetch, qs, useApi, type ApiError } from "@/lib/api";

interface AuditRow { id: string; actor_id: string; actor_name: string | null; actor_type: string; action: string; object_type: string; object_id: string; summary: string; reason: string | null; outcome: string; trace_id: string; occurred_at: string; document_id: string | null }

const OBJECT_TYPES = [
  { v: "", l: "Tất cả đối tượng" },
  { v: "document", l: "Tài liệu" },
  { v: "acl_grant", l: "Grant quyền" },
  { v: "deletion_request", l: "Yêu cầu xoá" },
  { v: "legal_hold", l: "Giữ pháp lý" },
  { v: "service_flag", l: "Cờ runbook" },
  { v: "integration", l: "Kết nối" },
  { v: "backup", l: "Sao lưu" },
  { v: "restore_drill", l: "Diễn tập khôi phục" },
  { v: "approval", l: "Phê duyệt" },
  { v: "session", l: "Phiên đăng nhập" }
];

export function AuditPanel({ allowed }: { allowed: boolean }) {
  const [objectType, setObjectType] = React.useState("");
  const [outcome, setOutcome] = React.useState("");
  const [docInput, setDocInput] = React.useState("");
  const [doc, setDoc] = React.useState("");
  const path = allowed ? `/audit${qs({ object_type: objectType || null, outcome: outcome || null, document: doc || null, limit: 50 })}` : null;
  const state = useApi<AuditRow[]>(path);
  const [more, setMore] = React.useState<AuditRow[]>([]);
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [moreErr, setMoreErr] = React.useState<string | null>(null);
  React.useEffect(() => {
    setMore([]);
    setCursor(state.page?.next_cursor ?? null);
  }, [state.data, state.page]);
  const loadMore = async () => {
    if (!cursor || !path) return;
    try {
      const r = await apiFetch<AuditRow[]>(`${path}&cursor=${encodeURIComponent(cursor)}`);
      setMore((m) => [...m, ...r.data]);
      setCursor(r.page?.next_cursor ?? null);
    } catch (e) {
      setMoreErr((e as ApiError).message);
    }
  };
  if (!allowed) return <Card title="Nhật ký"><p className="text-sm text-muted">Bạn không có quyền xem nhật ký (cần vai trò pháp chế hoặc kiểm soát nội bộ).</p></Card>;
  return (
    <Card title="Nhật ký trong phạm vi" subtitle="Append-only; không chứa toàn văn nội dung. Sự kiện gắn tài liệu chỉ hiện khi bạn đọc được tài liệu đó.">
      <form className="mb-4 grid grid-cols-1 gap-3 md:grid-cols-4 md:items-end" onSubmit={(e) => { e.preventDefault(); setDoc(docInput.trim()); }}>
        <Field label="Đối tượng" htmlFor="au-type"><Select id="au-type" value={objectType} onChange={(e) => setObjectType(e.target.value)}>{OBJECT_TYPES.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}</Select></Field>
        <Field label="Kết quả" htmlFor="au-out"><Select id="au-out" value={outcome} onChange={(e) => setOutcome(e.target.value)}><option value="">Tất cả</option><option value="allowed">Cho phép</option><option value="denied">Bị từ chối</option></Select></Field>
        <Field label="Mã tài liệu" htmlFor="au-doc"><Input id="au-doc" value={docInput} onChange={(e) => setDocInput(e.target.value)} placeholder="Ví dụ KB-002" /></Field>
        <Button type="submit">Lọc theo tài liệu</Button>
      </form>
      <ApiState state={state}>
        {(rows) => {
          const all = [...rows, ...more];
          if (!all.length) return <EmptyHint title="Không có sự kiện khớp bộ lọc trong phạm vi của bạn" />;
          return (
            <>
              <p className="mb-2 text-xs text-muted">{state.page?.total ?? all.length} sự kiện trong phạm vi</p>
              <ul className="divide-y divide-border">
                {all.map((r) => (
                  <li key={r.id} className="grid grid-cols-1 gap-1 py-3 text-sm md:grid-cols-[150px_160px_1fr_auto] md:gap-3">
                    <span className="text-muted"><TimeText iso={r.occurred_at} /></span>
                    <span className="font-semibold text-navy">{r.actor_name ?? (r.actor_id.startsWith("system") ? "Hệ thống" : r.actor_id)}</span>
                    <span className="min-w-0">
                      <span className="block text-navy">{r.summary}</span>
                      <span className="block text-xs text-muted">{r.action} · {r.object_type}:{r.object_id}{r.reason ? ` · Lý do: ${r.reason}` : ""}</span>
                    </span>
                    <span><StatusBadge tone={r.outcome === "denied" ? "danger" : "success"}>{r.outcome === "denied" ? "Bị từ chối" : "Cho phép"}</StatusBadge></span>
                  </li>
                ))}
              </ul>
              {moreErr ? <p className="text-sm text-danger">{moreErr}</p> : null}
              {cursor ? <Button className="mt-3" onClick={loadMore}>Tải thêm</Button> : null}
            </>
          );
        }}
      </ApiState>
    </Card>
  );
}
