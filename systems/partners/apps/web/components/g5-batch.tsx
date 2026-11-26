"use client";
/** G5 · khối hiển thị đợt chi dùng chung cho M24 (lập), M25 (duyệt), M26 (theo dõi). */
import * as React from "react";
import Link from "next/link";
import { Money, SimpleTable, TimeText } from "@/components/common";
import { DotItems, G5Card, KV, LINE_TONE, Tag, type BatchLine, type BatchView } from "@/components/g5-ui";

export function lineCondition(b: BatchView, l: BatchLine): { label: string; tone: "warning" | "success" | "info" | "danger" | "neutral" } {
  if (["draft", "ready"].includes(b.state)) return l.submit_blocking.length || b.submit_blocking.some((x) => !x.line_id) ? { label: "Chưa đủ điều kiện", tone: "warning" } : { label: "Đủ điều kiện", tone: "success" };
  return { label: l.status_label, tone: LINE_TONE[l.status] ?? "neutral" };
}

export function deductionText(b: BatchView): React.ReactNode {
  if (b.deductions_minor === null || b.fees_minor === null) return <span>Chưa xác định</span>;
  return <span>Khấu trừ <Money minor={b.deductions_minor} /> · phí <Money minor={b.fees_minor} /> · bù trừ không áp dụng</span>;
}

/** Thẻ trái M24: bảng đối tác + tổng hợp gross / khấu trừ / net / reserved. */
export function BatchSummaryCard({ b }: { b: BatchView }) {
  return (
    <G5Card title={`${b.code} · ${b.state === "draft" ? "Đợt chi nháp" : b.historical ? "Lịch sử mẫu" : b.state_label}`} className="lg:col-span-2">
      <SimpleTable
        caption={`Dòng chi của ${b.code}`}
        head={["Đối tác", "Gross đề nghị", "Tình trạng"]}
        rows={b.lines.map((l) => {
          const c = lineCondition(b, l);
          return [`${l.partner.code} · ${l.partner.name}`, <Money key="g" minor={l.gross_minor} />, <Tag key="t" tone={c.tone}>{c.label}</Tag>];
        })}
      />
      <div className="mt-4">
        <KV
          rows={[
            { label: "Tổng gross", value: <Money minor={b.gross_minor} /> },
            { label: "Khấu trừ / phí / bù trừ", value: deductionText(b), hint: b.settings.source_ref ? `Theo ${b.settings.source_ref}` : "Theo cấu hình chi đã xác nhận" },
            { label: "Net dự kiến", value: <Money minor={b.net_minor} /> },
            { label: "Reserved", value: b.reserved_minor === "0" ? <span><Money minor="0" /> · Chưa reserve</span> : <span><Money minor={b.reserved_minor} /> · Đã giữ khi gửi duyệt</span> }
          ]}
        />
      </div>
    </G5Card>
  );
}

/** Chi tiết từng dòng: nguồn (đơn), hồ sơ nhận tiền đã che, khấu trừ/net riêng, trạng thái App 05, lý do chặn. */
export function BatchLinesCard({ b, actions }: { b: BatchView; actions?: (l: BatchLine) => React.ReactNode }) {
  return (
    <G5Card title="Chi tiết từng dòng" subtitle="Nguồn số liệu theo đơn, hồ sơ nhận tiền đã che, khấu trừ và net tách riêng">
      <ul className="space-y-4">
        {b.lines.map((l) => (
          <li key={l.id} className="rounded-lg border border-border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-bold text-navy">{l.partner.code} · {l.partner.name}{l.statement ? <span className="font-normal text-muted"> · bảng kê <Link className="text-primary hover:underline" href={`/statements/${l.statement.code}`}>{l.statement.code}</Link></span> : null}</p>
              <Tag tone={LINE_TONE[l.status] ?? "neutral"}>{l.status_label}</Tag>
            </div>
            <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2">
              <KV
                rows={[
                  { label: "Gross", value: <Money minor={l.gross_minor} /> },
                  { label: "Khấu trừ", value: <Money minor={l.deductions_minor} /> },
                  { label: "Phí", value: <Money minor={l.fees_minor} /> },
                  { label: "Net", value: <Money minor={l.net_minor} /> }
                ]}
              />
              <KV
                rows={[
                  { label: "Tài khoản nhận", value: l.profile_hidden ? <span className="text-muted">Chỉ người có quyền được xem</span> : l.profile ? <span>{l.profile.account_masked} · {l.profile.account_holder}</span> : <span className="text-muted">Chưa có</span> },
                  { label: "Phiên bản chốt / hiện hành", value: `v${l.profile_version ?? "?"} / v${l.current_profile_version ?? "?"}${l.profile && !l.profile_hidden ? ` · ${l.profile.state === "verified" ? "đã xác minh" : "chưa xác minh"}` : ""}` },
                  { label: "External ref", value: l.external_ref ?? <span className="text-muted">Chưa gửi App 05</span> },
                  { label: "Lần gửi · phiên bản nguồn", value: `${l.attempts} · v${l.source_version}` }
                ]}
              />
            </div>
            <p className="mt-3 text-sm text-muted">
              Nguồn:{" "}
              {l.items.map((i, k) => (
                <span key={`${i.order_line_id ?? "p"}-${k}`}>{k ? " · " : ""}{i.order_id ?? i.order_line_id ?? "điều chỉnh cấp đối tác"} <Money minor={i.amount_minor} /></span>
              ))}
            </p>
            {l.last_error ? <p className="mt-2 text-sm text-warning">{l.last_error}</p> : null}
            {l.blocking.length ? (
              <ul className="mt-2 space-y-1 text-sm text-danger">
                {l.blocking.map((x, i) => <li key={`${x.code}-${i}`}>• {x.label}</li>)}
              </ul>
            ) : null}
            {actions ? <div className="mt-3 flex flex-wrap gap-2">{actions(l)}</div> : null}
          </li>
        ))}
      </ul>
    </G5Card>
  );
}

export function ApprovalHistory({ b }: { b: BatchView }) {
  if (!b.approvals.length) return <p className="text-sm text-muted">Chưa có yêu cầu duyệt.</p>;
  return (
    <DotItems
      items={b.approvals.map((a) => ({
        key: a.id,
        ok: a.state === "approved" ? true : a.state === "stale" || a.state === "rejected" ? false : null,
        title: `${a.code} · ${a.state === "pending" ? "Chờ duyệt" : a.state === "approved" ? "Đã duyệt" : a.state === "stale" ? "Hết hiệu lực" : a.state === "rejected" ? "Từ chối" : "Đã rút"}`,
        sub: (
          <span>
            Hash {a.content_hash.replace(/^sha256:/, "").slice(0, 12)}… · người gửi {a.maker?.display_name ?? "Chưa xác định"}
            {a.decided_by ? ` · ${a.decided_by.display_name}` : ""}
            {a.decided_at ? <> · <TimeText iso={a.decided_at} /></> : null}
            {a.decision_reason ? ` · ${a.decision_reason}` : ""}
          </span>
        )
      }))}
    />
  );
}
