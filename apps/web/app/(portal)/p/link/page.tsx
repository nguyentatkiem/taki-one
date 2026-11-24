"use client";
/**
 * M35 · Chia sẻ link giới thiệu (cổng đối tác, 390px): link cá nhân, chủ sở hữu, đích đến; sao chép không đồng nghĩa đã đăng;
 * link .test là mô phỏng, chưa có tracking thật; tài nguyên còn hiệu lực (thu hồi → chặn tải mới).
 */
import * as React from "react";
import { Copy, FileText, Link2 } from "lucide-react";
import { Button, ErrorState, LoadingBlock, StatusBadge, useToast } from "@taki/design-system";
import { PortalCard, PortalHeader, PortalPrimary } from "@/components/portal-shell";
import { NoteBox } from "@/components/common";
import { copyText } from "@/components/g2-ui";
import { api, useAction, useApi } from "@/lib/api";
import { useOnline } from "@/lib/realtime";

interface PortalLink { id: string; code: string; url: string; state: string; state_label: string; state_reason: string | null; expires_at: string | null; partner_code: string; program_code: string; landing: { code: string; title: string; host: string }; campaign: { code: string; name: string } | null; simulated: boolean; tracking: string; stats: { clicks_valid: number; tracking_gaps: number } }
interface LinksData { items: PortalLink[]; memberships: { id: string; code: string; program_code: string; usable: boolean; blocker: string | null; program_id: string }[]; landings: { id: string; code: string; title: string; program_id: string }[]; campaigns: { id: string; code: string; name: string; program_id: string; landing_id: string | null }[]; note: string; tracking: string }
interface AssetItem { id: string; code: string; title: string; kind_label: string; description: string | null; content_version: number; used_at: string | null; revoke_reason: string | null }
interface AssetsData { items: AssetItem[]; revoked_used: AssetItem[]; note: string }

export default function PortalLinkPage() {
  const toast = useToast();
  const online = useOnline();
  const links = useApi<LinksData>("/portal/links");
  const assets = useApi<AssetsData>("/portal/assets");
  const [pick, setPick] = React.useState<string | null>(null);
  const d = links.data;
  const active = d?.items.filter((l) => l.state === "active") ?? [];
  const link = d?.items.find((l) => l.id === pick) ?? active[0] ?? d?.items[0] ?? null;
  const usable = d?.memberships.find((m) => m.usable) ?? null;
  const campaign = usable ? d?.campaigns.find((c) => c.program_id === usable.program_id) ?? null : null;
  const landing = campaign ? d?.landings.find((l) => l.id === campaign.landing_id) ?? d?.landings.find((l) => l.program_id === campaign.program_id) ?? null : null;
  const create = useAction(async (key: string) => (await api.post<{ code: string }>("/portal/links", { membership_id: usable!.id, landing_id: landing!.id, campaign_id: campaign!.id }, key)).data);
  const takeAsset = useAction(async (key: string, id: string) => (await api.post<{ code: string; body: string | null; note: string }>(`/portal/assets/${id}/use`, {}, key)).data);
  const copyLink = async () => {
    if (!link) return;
    const ok = await copyText(link.url);
    toast.push({ tone: ok ? "success" : "warning", title: ok ? "Đã sao chép link" : "Không sao chép được tự động", detail: ok ? "Sao chép link không tự đăng bài hoặc gửi cho khách." : "Hãy chạm giữ đường dẫn để sao chép thủ công." });
  };
  const createWhy = !online ? "Đang ngoại tuyến" : !usable ? d?.memberships[0]?.blocker ?? "Bạn chưa có membership dùng được" : !campaign ? "Chương trình chưa có chiến dịch đang chạy" : !landing ? "Chương trình chưa có landing được phép" : null;

  return (
    <div>
      <PortalHeader code="M35" title="Chia sẻ link giới thiệu" />
      {links.error ? <ErrorState message={links.error.message} code={links.error.code} requestId={links.error.requestId} onRetry={links.reload} /> : !d ? <PortalCard><LoadingBlock rows={4} /></PortalCard> : (
        <>
          <PortalCard>
            <h2 className="text-[22px] font-bold text-navy">Link cá nhân của bạn</h2>
            {link ? (
              <>
                <div className="mt-4 flex flex-wrap gap-2">
                  <StatusBadge tone="info" icon={false} className="px-3 py-1 text-sm">{link.program_code}{link.simulated ? " · BẢN MẪU" : ""}</StatusBadge>
                  {link.state !== "active" ? <StatusBadge tone="warning" className="px-3 py-1 text-sm">{link.state_label}</StatusBadge> : null}
                </div>
                <p className="mt-5 break-all text-[22px] font-bold leading-snug text-primary">{link.url}</p>
                {link.state_reason ? <p className="mt-2 text-base text-warning">{link.state_reason}</p> : null}
                <dl className="mt-5 divide-y divide-border border-b border-border">
                  <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] gap-3 py-4 text-base"><dt className="text-muted">Chủ sở hữu</dt><dd className="font-bold text-navy">{link.partner_code}</dd></div>
                  <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] gap-3 py-4 text-base"><dt className="text-muted">Đích đến</dt><dd className="font-bold text-navy">{link.landing.title}</dd></div>
                  <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] gap-3 py-4 text-base"><dt className="text-muted">Tracking</dt><dd className="font-bold text-navy">{link.tracking}</dd></div>
                </dl>
                {d.items.length > 1 ? (
                  <div className="mt-4">
                    <label htmlFor="pick-link" className="mb-1.5 block text-base text-muted">Link khác của bạn</label>
                    <select id="pick-link" value={link.id} onChange={(e) => setPick(e.target.value)} className="h-12 w-full rounded-lg border border-border-strong bg-surface px-3 text-base">
                      {d.items.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.campaign?.code ?? l.program_code} · {l.state_label}</option>)}
                    </select>
                  </div>
                ) : null}
              </>
            ) : (
              <p className="mt-4 text-base text-muted">Bạn chưa có link giới thiệu. Tạo link cá nhân dẫn tới landing được phép của chương trình.</p>
            )}
          </PortalCard>
          <div className="mt-5"><NoteBox>{d.note}</NoteBox></div>
          {link ? (
            <PortalPrimary icon={<Copy className="h-5 w-5" />} onClick={copyLink}>Sao chép link</PortalPrimary>
          ) : (
            <PortalPrimary icon={<Link2 className="h-5 w-5" />} loading={create.pending} disabledReason={createWhy} onClick={async () => { const r = await create.run(); if (r) { toast.push({ tone: "success", title: `Đã tạo ${r.code}`, detail: "Link mô phỏng, chưa có tracking thật." }); links.reload(); } }}>Tạo link cá nhân</PortalPrimary>
          )}
          {link && createWhy === null && !active.length ? <Button className="mt-3 h-12 w-full" loading={create.pending} onClick={async () => { const r = await create.run(); if (r) links.reload(); }}>Tạo link mới</Button> : null}
        </>
      )}

      <section className="mt-8">
        <h2 className="mb-3 text-[20px] font-bold text-navy">Tài nguyên còn hiệu lực</h2>
        {assets.error ? <ErrorState message={assets.error.message} code={assets.error.code} onRetry={assets.reload} /> : !assets.data ? <PortalCard><LoadingBlock rows={3} /></PortalCard> : (
          <div className="space-y-3">
            {assets.data.revoked_used.length ? (
              <NoteBox tone="warning">
                Đã thu hồi, ngừng dùng bản đã tải: {assets.data.revoked_used.map((a) => `${a.code} · ${a.title}`).join("; ")}.
              </NoteBox>
            ) : null}
            {assets.data.items.length ? assets.data.items.map((a) => (
              <PortalCard key={a.id} className="p-4">
                <div className="flex items-start gap-3">
                  <span aria-hidden className="grid h-11 w-11 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary"><FileText className="h-5 w-5" /></span>
                  <div className="min-w-0 flex-1">
                    <p className="text-base font-bold text-navy">{a.title}</p>
                    <p className="text-base text-muted">{a.description ?? ""} · {a.kind_label} · v{a.content_version}</p>
                  </div>
                </div>
                <Button className="mt-3 h-12 w-full text-base" icon={<Copy className="h-4 w-4" />} loading={takeAsset.pending} disabledReason={online ? null : "Đang ngoại tuyến"} onClick={async () => {
                  const r = await takeAsset.run(a.id);
                  if (!r) { assets.reload(); return; }
                  const ok = r.body ? await copyText(r.body) : false;
                  toast.push({ tone: "success", title: ok ? `Đã sao chép nội dung ${r.code}` : `Đã ghi nhận tải ${r.code}`, detail: r.note });
                  assets.reload();
                }}>Sao chép nội dung</Button>
              </PortalCard>
            )) : <PortalCard><p className="text-base text-muted">Chưa có tài nguyên còn hiệu lực cho chương trình của bạn.</p></PortalCard>}
            <p className="text-sm text-muted">{assets.data.note}</p>
          </div>
        )}
      </section>
    </div>
  );
}
