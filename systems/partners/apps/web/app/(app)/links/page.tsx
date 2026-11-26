"use client";
/**
 * M12 · Link giới thiệu và QR: tạo đường dẫn có mã giới thiệu (membership dùng được, landing được phép, chiến dịch đang chạy, link sâu tuỳ chọn
 * phải qua allowlist), thông tin đường dẫn, danh sách link trong phạm vi với click hợp lệ / lượt thiếu căn cứ.
 */
import * as React from "react";
import { Copy, Link2, QrCode } from "lucide-react";
import { Button, DataTable, EmptyState, Field, Input, Select, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { MissingList, NoteBox, TimeText } from "@/components/common";
import { Badge, FieldBox, G2Card, KVRows, copyText, fieldError, type LinkItem, type LinkOptions } from "@/components/g2-ui";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";

interface LinksData { items: LinkItem[]; note: string }
interface Created { id: string; code: string; url: string; expires_at: string; state: string; expiry_basis: string; tracking: string; destination: string }

export default function LinksPage() {
  const toast = useToast();
  const { can } = useSession();
  const [f, setF] = useUrlState({ partner: "", sel: "" });
  const opts = useApi<LinkOptions>("/referral-links/options");
  const state = useApi<LinksData>(`/referral-links${f.partner ? `?partner=${encodeURIComponent(f.partner)}` : ""}`);
  const [membership, setMembership] = React.useState("");
  const [landing, setLanding] = React.useState("");
  const [campaign, setCampaign] = React.useState("");
  const [channel, setChannel] = React.useState("");
  const [deep, setDeep] = React.useState("");
  const o = opts.data;
  // Mặc định: membership đầu tiên dùng được, landing và chiến dịch đang chạy của cùng chương trình
  React.useEffect(() => {
    if (!o || membership) return;
    const m = o.memberships.find((x) => x.usable) ?? o.memberships[0];
    if (m) setMembership(m.id);
  }, [o, membership]);
  const m = o?.memberships.find((x) => x.id === membership) ?? null;
  const landings = (o?.landings ?? []).filter((l) => l.program_id === m?.program_id);
  const campaigns = (o?.campaigns ?? []).filter((c) => c.program_id === m?.program_id);
  React.useEffect(() => {
    if (!m) return;
    if (!landings.some((l) => l.id === landing)) setLanding(landings[0]?.id ?? "");
    const active = campaigns.find((c) => c.usable);
    if (!campaigns.some((c) => c.id === campaign)) setCampaign(active?.id ?? campaigns[0]?.id ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [membership, o]);
  const create = useAction(async (key: string) => (await api.post<Created>("/referral-links", { membership_id: membership, landing_id: landing, campaign_id: campaign, ...(channel.trim() ? { channel_label: channel.trim() } : {}), ...(deep.trim() ? { destination_url: deep.trim() } : {}) }, key)).data, { silent: true });
  const items = state.data?.items ?? [];
  const selected = items.find((l) => l.code === f.sel) ?? items.find((l) => l.partner_code === m?.partner_code) ?? items[0] ?? null;
  const camp = campaigns.find((c) => c.id === campaign);
  const why = !can("link.manage") ? "Cần quyền quản lý link" : !m ? "Chọn đối tác" : !m.usable ? m.blocker ?? "Membership chưa dùng được" : !landing ? "Chương trình chưa có landing được phép" : !camp ? "Chương trình chưa có chiến dịch" : !camp.usable ? `Chiến dịch ${camp.code} chưa hoạt động` : null;
  const submit = async () => {
    const r = await create.run();
    if (r) {
      toast.push({ tone: "success", title: `Đã tạo ${r.code}`, detail: "Link mô phỏng: chưa có tracking thật." });
      setDeep("");
      state.reload();
      setF({ sel: r.code });
    }
  };
  const copy = async (url: string) => {
    const ok = await copyText(url);
    toast.push({ tone: ok ? "success" : "warning", title: ok ? "Đã sao chép link" : "Trình duyệt chặn sao chép; hãy chọn và sao chép thủ công", detail: ok ? "Sao chép không đồng nghĩa đã đăng bài hay gửi cho khách." : undefined });
  };
  const columns: Column<LinkItem>[] = [
    { key: "code", header: "Mã liên kết", cell: (l) => <button type="button" onClick={() => setF({ sel: l.code })} className="font-bold text-navy hover:text-primary">{l.code}</button> },
    { key: "partner", header: "Chủ sở hữu", cell: (l) => `${l.partner_code} · ${l.partner_name}` },
    { key: "landing", header: "Đích đến", cell: (l) => <span className="break-all">{l.landing.host}</span> },
    { key: "stats", header: "Click hợp lệ / thiếu căn cứ", cell: (l) => `${l.stats.clicks_valid} / ${l.stats.tracking_gaps}` },
    { key: "state", header: "Tình trạng", cell: (l) => <Badge label={l.state_label} tone={l.state === "active" ? "success" : "warning"} /> }
  ];
  return (
    <div>
      <PageHeader code="M12" title="Link giới thiệu và QR" subtitle="Đích đến · Theo phạm vi được cấp" actions={<Button variant="primary" size="lg" icon={<Link2 className="h-4 w-4" />} loading={create.pending} onClick={submit} disabledReason={why} className="w-full sm:w-auto">Tạo link</Button>} />
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <G2Card title="Tạo đường dẫn có mã giới thiệu">
          {opts.error ? <NoteBox tone="warning">{opts.error.message}</NoteBox> : (
            <>
              <div className="grid grid-cols-1 gap-x-5 gap-y-4 sm:grid-cols-2">
                <Field label="Đối tác" htmlFor="lk-partner" error={fieldError(create.error, "membership_id")}>
                  <Select id="lk-partner" value={membership} onChange={(e) => setMembership(e.target.value)} className="h-11">
                    {(o?.memberships ?? []).map((x) => <option key={x.id} value={x.id}>{x.partner_code} · {x.partner_name} ({x.program_code}){x.usable ? "" : " · chưa dùng được"}</option>)}
                  </Select>
                </Field>
                <FieldBox label="Chương trình">{m?.program_code ?? "Chưa chọn"}</FieldBox>
                <Field label="Landing được phép" htmlFor="lk-landing" error={create.error?.code === "URL_BLOCKED" && !deep ? create.error.message : fieldError(create.error, "landing_id")}>
                  <Select id="lk-landing" value={landing} onChange={(e) => setLanding(e.target.value)} className="h-11">
                    {landings.length ? landings.map((l) => <option key={l.id} value={l.id}>{l.url.replace(/^https:\/\//, "")}</option>) : <option value="">Chưa có landing được phép</option>}
                  </Select>
                </Field>
                <Field label="Kênh" htmlFor="lk-channel" hint="Ví dụ Kênh nội dung cá nhân; không ghi email, số điện thoại" error={fieldError(create.error, "channel_label")}>
                  <Input id="lk-channel" value={channel} onChange={(e) => setChannel(e.target.value)} className="h-11" />
                </Field>
                <Field label="Chiến dịch" htmlFor="lk-campaign" error={fieldError(create.error, "campaign_id")}>
                  <Select id="lk-campaign" value={campaign} onChange={(e) => setCampaign(e.target.value)} className="h-11">
                    {campaigns.length ? campaigns.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}{c.usable ? "" : " (chưa hoạt động)"}</option>) : <option value="">Chưa có chiến dịch</option>}
                  </Select>
                </Field>
                <Field label="Link sâu trong landing (tuỳ chọn)" htmlFor="lk-deep" hint="Cùng tên miền landing, https, không tham số chuyển hướng" error={create.error?.code === "URL_BLOCKED" && deep ? create.error.message : fieldError(create.error, "destination_url")}>
                  <Input id="lk-deep" value={deep} onChange={(e) => setDeep(e.target.value)} placeholder="https://" className="h-11" />
                </Field>
              </div>
              {m && !m.usable ? <div className="mt-4"><MissingList title="Membership chưa dùng được cho hoạt động mới" items={[{ label: m.blocker ?? "Chưa dùng được" }]} /></div> : null}
              <p className="mb-1.5 mt-6 text-sm text-muted">{selected ? "Đường dẫn minh họa" : "Chưa có đường dẫn"}</p>
              <div className="rounded-lg border border-border bg-subtle px-4 py-4">
                <p className="break-all text-lg font-bold text-primary md:text-xl">{selected?.url ?? "Tạo link để có đường dẫn"}</p>
              </div>
              <div className="mt-4 flex flex-wrap gap-3">
                <Button variant="primary" icon={<Copy className="h-4 w-4" />} onClick={() => selected && copy(selected.url)} disabledReason={selected ? null : "Chưa có link"}>Sao chép link</Button>
                <Button icon={<QrCode className="h-4 w-4" />} disabledReason="QR hoạt động thật chưa triển khai: bản mô phỏng chỉ tạo đường dẫn .test">Tải QR sau khi tạo</Button>
              </div>
              {create.error && create.error.code !== "URL_BLOCKED" && !create.error.fieldErrors ? <div className="mt-4"><MissingList title="Chưa tạo được link" items={[{ label: create.error.message }]} /></div> : null}
              <div className="mt-6"><NoteBox>{o?.simulated ? "Địa chỉ .test chỉ dùng minh họa. Bản thiết kế chưa tạo link hoặc QR hoạt động thật." : "Link chỉ dẫn tới landing được phép của chương trình."}</NoteBox></div>
            </>
          )}
        </G2Card>
        <G2Card title="Thông tin đường dẫn">
          {selected ? (
            <KVRows items={[
              { label: "Mã liên kết", value: selected.code },
              { label: "Chủ sở hữu", value: selected.partner_code },
              { label: "Tracking", value: selected.tracking },
              { label: "Thời hạn", value: selected.expires_at ? <span>Theo chương trình<span className="block text-xs font-normal text-muted">đến <TimeText iso={selected.expires_at} /></span></span> : "Theo chương trình" },
              { label: "Tình trạng", value: <span>{selected.state_label}{selected.state_reason ? <span className="block text-xs font-normal text-muted">{selected.state_reason}</span> : null}</span> },
              { label: "Đích đến", value: <span className="break-all font-normal">{selected.destination}</span> }
            ]} />
          ) : <p className="text-sm text-muted">Chưa có link trong phạm vi.</p>}
          <div className="mt-6"><NoteBox>Link không chứa dữ liệu khách hoặc khóa bí mật. URL đích phải thuộc danh sách cho phép.</NoteBox></div>
        </G2Card>
      </div>
      <div className="mt-5">
        <ApiState state={state}>
          {(d) => (
            <G2Card title="Link trong phạm vi" actions={
              <Select aria-label="Lọc đối tác" value={f.partner} onChange={(e) => setF({ partner: e.target.value || null, sel: null })} className="h-10">
                <option value="">Mọi đối tác</option>
                {[...new Set((o?.memberships ?? []).map((x) => x.partner_code))].map((c) => <option key={c} value={c}>{c}</option>)}
              </Select>
            }>
              <DataTable columns={columns} rows={d.items} rowKey={(l) => l.id} onRowClick={(l) => setF({ sel: l.code })} caption="Link giới thiệu" empty={<EmptyState title="Chưa có link" />} mobileCard={(l) => (
                <div className="space-y-1"><div className="flex justify-between gap-2"><span className="font-bold text-navy">{l.code} · {l.partner_code}</span><Badge label={l.state_label} tone={l.state === "active" ? "success" : "warning"} /></div><p className="break-all text-muted">{l.url}</p><p className="text-xs text-muted">{l.stats.clicks_valid} click hợp lệ · {l.stats.tracking_gaps} thiếu căn cứ</p></div>
              )} />
              <p className="mt-3 text-sm text-muted">{d.note}</p>
              <div className="mt-3"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
            </G2Card>
          )}
        </ApiState>
      </div>
    </div>
  );
}
