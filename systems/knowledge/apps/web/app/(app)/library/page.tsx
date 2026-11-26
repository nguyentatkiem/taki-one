"use client";
/**
 * M03 Thư viện tài liệu: danh sách theo quyền (phân trang, bộ lọc, tổng số cùng ACL), bốn trục trạng thái độc lập, rà soát,
 * mức sẵn sàng AI. Bản nháp/chờ duyệt không nằm trong chế độ xem mặc định; chỉ người biên soạn/duyệt/chủ sở hữu thấy.
 * "Thêm tài liệu" tạo tài liệu + v1 nháp (metadata tối thiểu, trường chưa biết ghi Unknown).
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FilePlus2, Library, Upload } from "lucide-react";
import { Button, Card, DataTable, EmptyState, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, useToast, type Column } from "@taki/design-system";
import { CLASSIFICATION, CONTENT_STATE, REVIEW_STATE } from "@taki/contracts";
import { ApiState, PageHeader } from "@/components/page";
import { AiReadyBadge, ClassificationBadge, MemberPicker, MissingList, NoteBox, PersonLabel, SearchBox, TimeText, VersionAxes, type MemberLite } from "@/components/common";
import { EFFECTIVE_LABEL, FilterChip, useCursorPager, type LibraryData, type LibraryItem, KhoTabs } from "@/components/g1-shared";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useRealtime, useOnline } from "@/lib/realtime";
import { useSession } from "@/lib/session";

const VIEW_OPTIONS = [
  { value: "working", label: "Bản đang soạn / chờ duyệt (trong quyền)" },
  { value: "all", label: "Tất cả trong quyền" }
];

function AddDocumentModal({ open, onClose, spaces, onCreated }: { open: boolean; onClose: () => void; spaces: LibraryData["create"]["spaces"]; onCreated: () => void }) {
  const toast = useToast();
  const [title, setTitle] = React.useState("");
  const [type, setType] = React.useState("knowledge");
  const [space, setSpace] = React.useState("");
  const [classification, setClassification] = React.useState("internal");
  const [owner, setOwner] = React.useState<MemberLite | null>(null);
  const [appliesTo, setAppliesTo] = React.useState("");
  const [cycle, setCycle] = React.useState("");
  const [content, setContent] = React.useState("");
  const [result, setResult] = React.useState<{ document_id: string; code: string; missing_metadata: { key: string; label: string }[] } | null>(null);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  React.useEffect(() => {
    if (open) {
      setTitle(""); setType("knowledge"); setSpace(spaces[0]?.id ?? ""); setClassification(spaces[0]?.default_classification ?? "internal"); setOwner(null); setAppliesTo(""); setCycle(""); setContent(""); setResult(null); setErrors({});
    }
  }, [open, spaces]);
  const create = useAction(async (key: string) => {
    const body: Record<string, unknown> = { title: title.trim(), type, space_id: space, classification };
    if (owner) body.owner_id = owner.id;
    if (appliesTo.trim()) body.applies_to = appliesTo.trim();
    if (cycle) body.review_cycle_days = Number(cycle);
    if (content.trim()) body.content = content;
    return api.post<{ document_id: string; code: string; missing_metadata: { key: string; label: string }[] }>("/documents", body, key);
  }, { silent: true });
  const submit = async () => {
    setErrors({});
    const r = await create.run();
    if (r) {
      setResult(r.data);
      toast.push({ tone: "success", title: `Đã tạo ${r.data.code} (bản nháp v1)`, detail: "Chưa phát hành, chưa dùng trả lời AI" });
      onCreated();
    }
  };
  React.useEffect(() => {
    if (create.error) setErrors(create.error.fieldErrors ?? {});
  }, [create.error]);
  const blocked = title.trim().length < 3 ? "Nhập tiêu đề tối thiểu 3 ký tự" : !space ? "Chọn không gian" : null;
  return (
    <Modal open={open} onClose={onClose} title={result ? `Đã tạo ${result.code}` : "Thêm tài liệu"} size="lg" footer={
      result ? (
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={onClose}>Đóng</Button>
          <Link href={`/documents/${result.document_id}`} className="inline-flex h-10 items-center rounded-md border border-primary bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-strong">Mở tài liệu</Link>
        </div>
      ) : (
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={onClose}>Huỷ</Button>
          <Button variant="primary" loading={create.pending} disabledReason={blocked} onClick={submit} icon={<FilePlus2 className="h-4 w-4" />}>Tạo bản nháp v1</Button>
        </div>
      )
    }>
      {result ? (
        <div className="space-y-3">
          <Notice tone="success" title="Tài liệu đã tạo ở trạng thái Nháp">Bản nháp chưa phát hành, chưa lập chỉ mục và chưa dùng để trả lời AI.</Notice>
          <MissingList title="Cần bổ sung trước khi gửi duyệt" items={result.missing_metadata} />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {create.error && !create.error.fieldErrors ? <div className="md:col-span-2"><Notice tone="danger" title={create.error.message}>Mã {create.error.code}{create.error.requestId ? ` · Yêu cầu ${create.error.requestId}` : ""}</Notice></div> : null}
          <Field label="Tiêu đề" htmlFor="doc-title" required error={errors.title} className="md:col-span-2">
            <Input id="doc-title" value={title} onChange={(e) => setTitle(e.target.value)} invalid={Boolean(errors.title)} />
          </Field>
          <Field label="Loại tài liệu" htmlFor="doc-type" required>
            <Select id="doc-type" value={type} onChange={(e) => setType(e.target.value)}>
              <option value="knowledge">Tri thức</option>
              <option value="policy">Chính sách</option>
              <option value="sop">SOP</option>
              <option value="checklist">Checklist</option>
              <option value="faq">FAQ</option>
              <option value="dna">DNA</option>
            </Select>
          </Field>
          <Field label="Không gian" htmlFor="doc-space" required error={errors.space_id} hint="Chỉ không gian bạn được xem">
            <Select id="doc-space" value={space} onChange={(e) => { setSpace(e.target.value); const s = spaces.find((x) => x.id === e.target.value); if (s) setClassification(s.default_classification); }}>
              {spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
          <Field label="Mức bảo mật" htmlFor="doc-class" required hint="Tên mức không tự tạo quyền; Hạn chế/Mật chỉ cấp đọc cho người tạo và chủ sở hữu">
            <Select id="doc-class" value={classification} onChange={(e) => setClassification(e.target.value)}>
              {Object.entries(CLASSIFICATION).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </Select>
          </Field>
          <Field label="Chủ sở hữu" htmlFor="doc-owner" error={errors.owner_id} hint="Để trống sẽ báo thiếu khi gửi duyệt">
            <MemberPicker id="doc-owner" label="Chủ sở hữu" value={owner} onChange={setOwner} />
          </Field>
          <Field label="Phạm vi áp dụng" htmlFor="doc-applies" hint='Để trống sẽ ghi "Unknown", không nhập dữ liệu giả'>
            <Input id="doc-applies" value={appliesTo} onChange={(e) => setAppliesTo(e.target.value)} placeholder="Ví dụ: Đội Sales" />
          </Field>
          <Field label="Kỳ rà soát (ngày)" htmlFor="doc-cycle" error={errors.review_cycle_days} hint="Từ 7 đến 1095 ngày">
            <Input id="doc-cycle" type="number" inputMode="numeric" min={7} max={1095} value={cycle} onChange={(e) => setCycle(e.target.value)} />
          </Field>
          <Field label="Nội dung ban đầu (tuỳ chọn)" htmlFor="doc-content" className="md:col-span-2" hint="Văn bản thuần/Markdown; biên soạn tiếp ở màn Biên soạn">
            <Textarea id="doc-content" rows={5} value={content} onChange={(e) => setContent(e.target.value)} />
          </Field>
        </div>
      )}
    </Modal>
  );
}

export default function LibraryPage() {
  const router = useRouter();
  const online = useOnline();
  const { can } = useSession();
  const [f, setF] = useUrlState({ q: "", view: "", type: "", org: "", owner: "", state: "", effective: "", review: "", sort: "code" });
  const [search, setSearch] = React.useState(f.q);
  React.useEffect(() => {
    const t = setTimeout(() => { if (search !== f.q) setF({ q: search }); }, 300);
    return () => clearTimeout(t);
  }, [search, f.q, setF]);
  const filterKey = JSON.stringify(f);
  const pager = useCursorPager(filterKey);
  const state = useApi<LibraryData>(`/library${qs({ ...f, view: f.view || "published", cursor: pager.cursor, limit: 20 })}`);
  useRealtime(["document.updated", "version.updated", "release.updated", "import.updated"], () => state.reload());
  const [adding, setAdding] = React.useState(false);
  const data = state.data;
  const facet = (k: string) => data?.facets?.[k] ?? {};

  const columns: Column<LibraryItem>[] = [
    {
      key: "code", header: "Nội dung", sortable: true, cell: (r) => (
        <div className="min-w-[220px]">
          <Link href={`/documents/${r.id}`} className="font-bold text-navy hover:text-primary" onClick={(e) => e.stopPropagation()}>{r.code} · {r.title}</Link>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
            <span>{r.type_label}</span>
            {r.classification !== "internal" ? <ClassificationBadge value={r.classification} /> : null}
            {r.serving_blocked ? <StatusBadge tone="danger">Chặn phục vụ</StatusBadge> : null}
            {r.labels.slice(0, 3).map((l) => <span key={l} className="rounded bg-subtle px-1.5 py-0.5">{l}</span>)}
          </div>
        </div>
      )
    },
    {
      key: "version", header: "Phiên bản / phạm vi", cell: (r) => (
        <div className="min-w-[160px] text-sm">
          <p className="text-navy">{r.display_version.label} · {r.space?.name ?? "Chưa rõ không gian"}</p>
          <p className="text-xs text-muted">{EFFECTIVE_LABEL[r.effective_state]}{r.display_version.effective_from ? <> từ <TimeText iso={r.display_version.effective_from} withDate /></> : null}</p>
          {r.pending_version ? <p className="mt-1 text-xs font-semibold text-warning">{r.pending_version.label}: {CONTENT_STATE[r.pending_version.content_state]?.label ?? r.pending_version.content_state}</p> : null}
        </div>
      )
    },
    { key: "state", header: "Trạng thái", cell: (r) => <div className="min-w-[220px]"><VersionAxes axes={r.axes} /></div> },
    { key: "ai", header: "AI", cell: (r) => <AiReadyBadge value={r.ai_readiness} /> },
    { key: "owner", header: "Chủ sở hữu", cell: (r) => (r.owner ? <PersonLabel member={r.owner} size={28} /> : <span className="text-sm text-warning">Chưa có chủ sở hữu</span>) },
    { key: "review_due_at", header: "Hạn rà soát", sortable: true, hideable: true, cell: (r) => (r.review_due_at ? <TimeText iso={r.review_due_at} /> : <span className="text-muted">Chưa đặt</span>) }
  ];

  return (
    <>
      <PageHeader
        code="M03"
        title="Thư viện tài liệu"
        subtitle="Tìm kiếm · Theo quyền được cấp"
        actions={
          <>
            {can("import.create") ? <Link href="/imports/new" className="inline-flex h-11 items-center gap-2 rounded-md border border-border-strong bg-surface px-4 text-sm font-semibold text-navy hover:bg-subtle md:h-10"><Upload className="h-4 w-4" aria-hidden />Nạp tệp</Link> : null}
            <Button variant="primary" size="lg" className="w-full md:w-auto" icon={<FilePlus2 className="h-4 w-4" />} disabledReason={!data ? "Đang tải" : data.create.allowed ? null : data.create.reason ?? "Không có quyền tạo tài liệu"} onClick={() => setAdding(true)}>Thêm tài liệu</Button>
          </>
        }
      />
      <KhoTabs />
      {!online ? <Notice tone="warning" title="Đang ngoại tuyến" className="mb-4">Danh sách có thể chưa cập nhật; tải lại khi có mạng. Không có thao tác nào được xếp hàng tự chạy.</Notice> : null}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <FilterChip label="Phạm vi xem" allLabel="Tất cả phạm vi (đã phát hành)" value={f.view} onChange={(v) => setF({ view: v })} options={VIEW_OPTIONS} />
        <FilterChip label="Trạng thái" allLabel="Theo trạng thái" value={f.state} onChange={(v) => setF({ state: v })} options={Object.entries(facet("state")).map(([k, n]) => ({ value: k, label: CONTENT_STATE[k]?.label ?? k, count: n }))} />
        <FilterChip label="Chủ sở hữu" allLabel="Chủ sở hữu" value={f.owner} onChange={(v) => setF({ owner: v })} options={(data?.filter_options.owners ?? []).map((o) => ({ value: o.id, label: o.display_name }))} />
        <FilterChip label="Loại" allLabel="Mọi loại" value={f.type} onChange={(v) => setF({ type: v })} options={(data?.filter_options.types ?? []).filter((t) => facet("type")[t.key]).map((t) => ({ value: t.key, label: t.label, count: facet("type")[t.key] }))} />
        <FilterChip label="Phòng ban" allLabel="Mọi phòng ban" value={f.org} onChange={(v) => setF({ org: v })} options={(data?.filter_options.orgs ?? []).map((o) => ({ value: o.id, label: o.name ?? o.id }))} />
        <FilterChip label="Hiệu lực" allLabel="Mọi hiệu lực" value={f.effective} onChange={(v) => setF({ effective: v })} options={Object.entries(facet("effective")).map(([k, n]) => ({ value: k, label: EFFECTIVE_LABEL[k] ?? k, count: n }))} />
        <FilterChip label="Rà soát" allLabel="Mọi trạng thái rà soát" value={f.review} onChange={(v) => setF({ review: v })} options={Object.entries(facet("review")).map(([k, n]) => ({ value: k, label: REVIEW_STATE[k]?.label ?? k, count: n }))} />
        <SearchBox className="w-full md:ml-auto md:w-72" value={search} onChange={setSearch} placeholder="Tìm theo mã, tiêu đề, nhãn" label="Tìm trong thư viện" />
      </div>
      <Card title="Nội dung và tình trạng hiện tại" subtitle={data ? `${state.page?.total ?? data.items.length} tài liệu trong phạm vi bạn được xem` : undefined} actions={
        <Select aria-label="Sắp xếp" value={f.sort} onChange={(e) => setF({ sort: e.target.value })} className="h-9 w-auto">
          <option value="code">Mã tài liệu</option>
          <option value="title">Tiêu đề</option>
          <option value="-updated_at">Cập nhật gần nhất</option>
          <option value="review_due_at">Hạn rà soát gần nhất</option>
        </Select>
      }>
        <ApiState state={state}>
          {(d) => (
            <DataTable
              columns={columns}
              rows={d.items}
              rowKey={(r) => r.id}
              sort={f.sort}
              onSortChange={(s) => setF({ sort: s })}
              onRowClick={(r) => router.push(`/documents/${r.id}`)}
              caption="Thư viện tài liệu theo quyền"
              empty={<EmptyState icon={<Library className="h-6 w-6" />} title={f.view === "working" ? "Không có bản đang soạn trong quyền của bạn" : "Không có tài liệu phù hợp bộ lọc"} description="Chỉ hiển thị tài liệu bạn được phép xem. Thử bỏ bớt bộ lọc." />}
              mobileCard={(r) => (
                <div className="space-y-2">
                  <p className="text-base font-bold text-navy">{r.code} · {r.title}</p>
                  <p className="text-sm text-muted">{r.display_version.label} · {r.space?.name ?? ""} · {EFFECTIVE_LABEL[r.effective_state]}</p>
                  <VersionAxes axes={r.axes} compact />
                  <AiReadyBadge value={r.ai_readiness} />
                </div>
              )}
              footer={{ total: state.page?.total ?? null, nextCursor: state.page?.next_cursor ?? null, onNext: () => pager.next(state.page?.next_cursor), onPrev: pager.prev, hasPrev: pager.hasPrev, source: "Kho tri thức (lọc theo quyền)" }}
            />
          )}
        </ApiState>
        <div className="mt-5">
          <NoteBox>Chỉ hiển thị tài liệu bạn được phép xem. Bản nháp và bản chờ duyệt không nằm trong chế độ xem mặc định; tổng số và bộ lọc cũng tính theo quyền. Chọn bộ lọc để tìm đúng loại, người phụ trách và tình trạng.</NoteBox>
        </div>
      </Card>
      {data ? <AddDocumentModal open={adding} onClose={() => setAdding(false)} spaces={data.create.spaces} onCreated={() => state.reload()} /> : null}
    </>
  );
}
