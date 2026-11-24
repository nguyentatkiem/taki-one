"use client";
/**
 * M29 · Bảng xếp hạng chất lượng. Một chỉ số có tiêu chí (cơ sở thu ròng), chỉ nội bộ quản lý, không công khai hoa hồng cá nhân.
 * Bộ lọc: kỳ, chỉ số (chỉ một), phạm vi hiển thị. Nút "Xem tiêu chí" mở định nghĩa, mẫu số, cohort, loại trừ.
 */
import * as React from "react";
import { Button, Modal } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { Money, NoteBox, StatusPill } from "@/components/common";
import { asOfLabel, FilterRow, FilterSelect, G6Card, G6Table } from "@/components/g6-ui";
import { qs, useApi, useUrlState } from "@/lib/api";

interface Ranking {
  as_of: string;
  currency: string;
  period: { code: string | null; label: string };
  visibility: { key: string; label: string; public: boolean };
  criteria: { metric_label: string; definition: string; denominator: string; cohort: string; cohort_size: number; tie_break: string; exclusions: string[]; not_shown: string[]; name_rule: string; quality_note: string };
  items: { rank: number; partner: { code: string; name: string | null; name_hidden: boolean }; metric_value_minor: string; orders_with_earn: number; note: string }[];
  not_ranked: { code: string; reason: string }[];
  small_cohort: boolean;
}

export default function RankingPage() {
  const [f, setF] = useUrlState({ period: "" });
  const [open, setOpen] = React.useState(false);
  const periods = useApi<{ periods: { code: string; state: string }[] }>("/reference");
  const state = useApi<Ranking>(`/reports/ranking${qs({ period: f.period || undefined })}`);
  const d = state.data;
  const periodOptions = [...(periods.data?.periods ?? []).map((p) => ({ value: p.code, label: `Kỳ ${p.code.slice(5)}/${p.code.slice(0, 4)}` })), { value: "all", label: "Lũy kế mọi kỳ" }];
  return (
    <div>
      <PageHeader code="M29" title="Bảng xếp hạng chất lượng" subtitle="Cohort · Theo phạm vi được cấp" actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[240px]" disabledReason={d ? null : "Đang tải tiêu chí"} onClick={() => setOpen(true)}>Xem tiêu chí</Button>} />
      <FilterRow>
        <FilterSelect id="rank-period" label="Kỳ" value={f.period || d?.period.code || "all"} onChange={(v) => setF({ period: v })} options={periodOptions.length > 1 ? periodOptions : [{ value: f.period || "", label: d ? d.period.label : "Kỳ hiện tại" }]} />
        <FilterSelect id="rank-metric" label="Chỉ số xếp hạng" value="net_basis" onChange={() => undefined} options={[{ value: "net_basis", label: "Cơ sở thu ròng" }]} />
        <FilterSelect id="rank-visibility" label="Phạm vi hiển thị" value="internal" onChange={() => undefined} options={[{ value: "internal", label: d?.visibility.label ?? "Chỉ nội bộ quản lý" }]} />
      </FilterRow>
      <ApiState state={state}>
        {(data) => (
          <div className="space-y-5">
            <G6Card title="Xếp hạng minh họa theo một chỉ số">
              <G6Table
                caption="Xếp hạng theo cơ sở thu ròng"
                minWidth={560}
                head={["Hạng", "Đối tác", data.criteria.metric_label, "Ghi chú"]}
                rows={data.items.map((i) => ({ key: i.partner.code, cells: [String(i.rank).padStart(2, "0"), <span key="p" className="font-bold text-navy">{i.partner.code}{i.partner.name ? ` · ${i.partner.name}` : " · Ẩn tên theo chấp thuận"}</span>, <Money key="m" minor={i.metric_value_minor} />, i.note] }))}
                empty={<span className="text-muted">Chưa có đối tác nào có đơn tạo Earn trong kỳ.</span>}
              />
              <p className="mt-3 text-xs text-muted">
                {data.period.label} · {data.currency} · cập nhật {asOfLabel(data.as_of)} · cohort {data.criteria.cohort_size} đối tác
                {data.not_ranked.length ? ` · chưa xếp hạng: ${data.not_ranked.map((x) => x.code).join(", ")} (chưa có đơn tạo Earn)` : ""}
              </p>
            </G6Card>
            <NoteBox>{data.criteria.quality_note}</NoteBox>
            <div className="flex flex-wrap gap-2">
              <StatusPill tone="info" label={data.visibility.label} />
              <StatusPill tone="neutral" label="Không hiển thị hoa hồng cá nhân" />
              {data.small_cohort ? <StatusPill tone="warning" label={`Cohort nhỏ (${data.criteria.cohort_size}): chỉ minh hoạ`} /> : null}
            </div>
            <Modal open={open} onClose={() => setOpen(false)} title="Tiêu chí xếp hạng" size="md">
              <dl className="space-y-3 text-sm">
                {[
                  ["Chỉ số", `${data.criteria.metric_label}: ${data.criteria.definition}`],
                  ["Mẫu số", data.criteria.denominator],
                  ["Cohort", `${data.criteria.cohort} (${data.criteria.cohort_size} đối tác)`],
                  ["Kỳ", `${data.period.label} · ${data.currency}`],
                  ["Bằng điểm", data.criteria.tie_break],
                  ["Loại trừ", data.criteria.exclusions.join("; ")],
                  ["Không hiển thị", data.criteria.not_shown.join("; ")],
                  ["Tên đối tác", data.criteria.name_rule],
                  ["Phạm vi", data.visibility.label]
                ].map(([k, v]) => (
                  <div key={k} className="grid grid-cols-[110px_1fr] gap-3">
                    <dt className="text-muted">{k}</dt>
                    <dd className="text-navy">{v}</dd>
                  </div>
                ))}
              </dl>
            </Modal>
          </div>
        )}
      </ApiState>
    </div>
  );
}
