/**
 * K02 Xưởng nội dung video (bố cục TAKI ONE): hero + 5 KPI + kanban theo giai đoạn + khung "Chi tiết video".
 * Số liệu chỉ lấy từ API thật: GET /videos (bảng sản xuất) và GET /videos/:id (phiên bản, QA, lịch đăng, tài nguyên, chi phí).
 * Không có chỉ số giả: thiếu dữ liệu ghi "Chưa có"; báo cáo QA mô phỏng giữ nguyên ghi chú Demo của hệ thống.
 */
import type { ProductionBoard, VideoCard } from '@tva/contracts';
import { DemoBadge, formatMoney, formatRelative } from '@tva/ui';
import { AlertTriangle, BarChart3, CalendarDays, CheckCircle2, ChevronRight, CircleDashed, Clapperboard, Clock3, ExternalLink, FolderOpen, Image as ImageIcon, LayoutGrid, List, Loader2, Play, Plus, Sparkles, XCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useApi } from '../../lib/api';
import { useKeepGlobal } from '../../lib/filters';
import { costText, ExecChip, mmss, STAGE_META } from './components';

const pct = (cur: number, prev: number | null) => (prev == null || prev === 0 ? null : (cur - prev) / prev);

/** Màu dải ảnh bìa theo giai đoạn khi video chưa có ảnh bìa thật. */
const STAGE_GRAD: Record<string, string> = {
  idea: 'from-sky-400 to-blue-600',
  script: 'from-emerald-400 to-teal-600',
  assets: 'from-teal-400 to-cyan-600',
  generating: 'from-indigo-400 to-violet-600',
  editing: 'from-violet-400 to-fuchsia-600',
  checking: 'from-blue-400 to-indigo-600',
  awaiting_review: 'from-orange-400 to-rose-500',
  done: 'from-green-400 to-emerald-600',
};
const COL_TINT: Record<string, string> = {
  idea: 'bg-sky-50/80', script: 'bg-emerald-50/70', assets: 'bg-teal-50/70', generating: 'bg-indigo-50/70',
  editing: 'bg-violet-50/70', checking: 'bg-blue-50/70', awaiting_review: 'bg-orange-50/70', done: 'bg-green-50/70',
};
const COL_TEXT: Record<string, string> = {
  idea: 'text-sky-700', script: 'text-emerald-700', assets: 'text-teal-700', generating: 'text-indigo-700',
  editing: 'text-violet-700', checking: 'text-blue-700', awaiting_review: 'text-orange-700', done: 'text-green-700',
};
const PLATFORM: Record<string, { label: string; cls: string }> = {
  tiktok: { label: 'TikTok', cls: 'bg-slate-900 text-white' },
  youtube: { label: 'YouTube', cls: 'bg-red-50 text-red-600' },
  facebook: { label: 'Facebook', cls: 'bg-blue-50 text-blue-700' },
  instagram: { label: 'Instagram', cls: 'bg-pink-50 text-pink-600' },
  linkedin: { label: 'LinkedIn', cls: 'bg-sky-50 text-sky-700' },
};
const VERSION_LABEL: Record<string, string> = {
  draft: 'Nháp', rendering: 'Đang dựng', qa_failed: 'QA lỗi', review_required: 'Chờ duyệt', approved: 'Đã duyệt', rejected: 'Bị từ chối', changes_requested: 'Cần sửa', superseded: 'Đã thay thế',
};
const PUB_LABEL: Record<string, string> = { scheduled: 'Đã lên lịch', published: 'Đã đăng', blocked: 'Bị chặn', failed: 'Lỗi', draft: 'Nháp', canceled: 'Đã huỷ', publishing: 'Đang đăng' };

export type K02View = 'kanban' | 'table';

export function K02Hero({ view, onView, onCreate, createDeny }: { view: K02View; onView: (v: K02View) => void; onCreate: () => void; createDeny: string | null }) {
  const keep = useKeepGlobal();
  const tab = (active: boolean) => `flex min-h-[46px] flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 text-[15px] font-semibold transition ${active ? 'bg-white text-[#0755ec] shadow-[0_6px_16px_#00205522]' : 'text-white hover:bg-white/15'}`;
  return (
    <div className="relative mb-5 overflow-hidden rounded-[24px] px-5 pt-6 pb-5 text-white shadow-[0_16px_36px_#0558e52b] sm:px-8" style={{ background: 'radial-gradient(ellipse at 100% 0, #00e3dd8c, transparent 58%), linear-gradient(115deg, #0b2fb0, #0667ee 62%, #05a8dc)' }}>
      <div className="pointer-events-none absolute -top-[430px] -right-40 h-[620px] w-[620px] rounded-full border-[60px] border-white/5" />
      <div className="relative flex flex-wrap items-start justify-between gap-5">
        <div className="min-w-[260px] flex-1">
          <p className="flex items-center gap-1.5 text-[14px] text-white/85">Video Agent <ChevronRight className="size-4" aria-hidden /> Xưởng sản xuất</p>
          <h1 className="mt-1 text-[30px] leading-tight font-extrabold tracking-[-0.8px] sm:text-[36px]">Xưởng nội dung video</h1>
          <p className="mt-1 text-[16px] text-white/90">Quản lý toàn bộ quy trình sản xuất video: từ ý tưởng, kịch bản, dựng, kiểm tra đến chờ duyệt đăng.</p>
        </div>
        <button type="button" onClick={onCreate} disabled={!!createDeny} title={createDeny ?? undefined} className="inline-flex h-[52px] items-center gap-2.5 rounded-2xl bg-white px-6 text-[16px] font-bold text-[#0755ec] shadow-[0_8px_22px_#00205522] disabled:cursor-not-allowed disabled:opacity-60">
          <Plus className="size-5" aria-hidden />Tạo video
        </button>
      </div>
      <div role="tablist" aria-label="Mục xưởng video" className="relative mt-5 flex gap-1 overflow-x-auto rounded-2xl border border-white/25 bg-white/10 p-1.5 backdrop-blur">
        <button role="tab" type="button" aria-selected={view === 'kanban'} onClick={() => onView('kanban')} className={tab(view === 'kanban')}><LayoutGrid className="size-5" aria-hidden />Bảng quy trình</button>
        <button role="tab" type="button" aria-selected={view === 'table'} onClick={() => onView('table')} className={tab(view === 'table')}><List className="size-5" aria-hidden />Danh sách video</button>
        <Link to={keep('/calendar')} className={tab(false)}><CalendarDays className="size-5" aria-hidden />Lịch đăng</Link>
        <Link to={keep('/assets')} className={tab(false)}><ImageIcon className="size-5" aria-hidden />Thư viện tài nguyên</Link>
        <Link to={keep('/analytics')} className={tab(false)}><BarChart3 className="size-5" aria-hidden />Báo cáo & hiệu suất</Link>
        <Link to={keep('/agents')} className={tab(false)}><Sparkles className="size-5" aria-hidden />Video Agent</Link>
      </div>
    </div>
  );
}

function Kpi({ tone, icon, label, value, sub, delta, invert }: { tone: 'blue' | 'green' | 'purple' | 'orange' | 'red'; icon: ReactNode; label: string; value: ReactNode; sub: ReactNode; delta?: number | null; invert?: boolean }) {
  const tile = { blue: 'from-[#1d6bff] to-[#0aa2ff]', green: 'from-[#16b364] to-[#2bd38a]', purple: 'from-[#7a4cf2] to-[#a46bff]', orange: 'from-[#ff8a00] to-[#ffb020]', red: 'from-[#e5484d] to-[#ff7a7f]' }[tone];
  const bar = { blue: 'border-t-[#1d6bff]', green: 'border-t-[#16b364]', purple: 'border-t-[#7a4cf2]', orange: 'border-t-[#ff8a00]', red: 'border-t-[#e5484d]' }[tone];
  const good = delta != null && (invert ? delta < 0 : delta > 0);
  return (
    <div className={`flex items-center gap-3.5 rounded-[20px] border border-t-4 border-[#e3ebf7] ${bar} bg-white p-4 shadow-[0_8px_24px_#0b2a6b0f]`}>
      <span className={`grid size-[52px] shrink-0 place-items-center rounded-2xl bg-gradient-to-br ${tile} text-white shadow-[0_8px_18px_#0b2a6b26]`}>{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-[14px] font-semibold text-[#33415c]">{label}</p>
        <p className="flex flex-wrap items-baseline gap-2">
          <span className="text-[30px] leading-tight font-extrabold text-[#0b2a6b]">{value}</span>
          {delta != null && <span className={`text-[13px] font-bold ${good ? 'text-[#16a34a]' : 'text-[#dc2626]'}`}>{delta > 0 ? '↑' : '↓'} {Math.abs(delta * 100).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%</span>}
        </p>
        <p className="line-clamp-2 text-[12.5px] leading-snug text-muted">{sub}</p>
      </div>
    </div>
  );
}

export function K02Kpis({ board, period, loading }: { board: ProductionBoard | undefined; period: string; loading: boolean }) {
  const k = board?.kpis;
  const v = (n: number | undefined) => (n == null ? (loading ? '…' : 'Chưa có') : n.toLocaleString('vi-VN'));
  const review = board?.columns.find((c) => c.stage === 'awaiting_review')?.count;
  const per = period === '24h' ? '24 giờ' : period.replace('d', ' ngày');
  return (
    <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
      <Kpi tone="blue" icon={<Clapperboard className="size-7" />} label="Video trong sản xuất" value={v(k?.in_production)} sub="Từ Ý tưởng đến Chờ duyệt, chưa hoàn tất" />
      <Kpi tone="purple" icon={<Loader2 className="size-7" />} label="Đang xử lý" value={v(k?.processing)} sub="Có lần chạy sản xuất đang hoạt động" />
      <Kpi tone="orange" icon={<Clock3 className="size-7" />} label="Chờ duyệt" value={v(review)} sub="Đã qua kiểm tra, chờ người duyệt" />
      <Kpi tone="green" icon={<CheckCircle2 className="size-7" />} label={`Hoàn tất (${per})`} value={v(k?.completed.value)} delta={k ? pct(k.completed.value, k.completed.previous) : null} sub={k ? `Chi phí kỳ: ${k.cost.length ? k.cost.map((c) => formatMoney(c.amount_minor, c.currency)).join(' + ') : '0đ'}` : 'Chưa có'} />
      <Kpi tone="red" icon={<AlertTriangle className="size-7" />} label="Lỗi / cần xử lý" value={v(k?.failing)} sub="Lần chạy lỗi hoặc QA có lỗi chặn" />
    </div>
  );
}

function StageThumb({ card }: { card: VideoCard }) {
  return (
    <div className={`relative aspect-[16/9] overflow-hidden rounded-xl bg-gradient-to-br ${STAGE_GRAD[card.stage] ?? 'from-blue-500 to-slate-800'}`}>
      {card.thumbnail_url ? <img src={card.thumbnail_url} alt="" loading="lazy" className="size-full object-cover" /> : (
        <svg viewBox="0 0 160 90" className="absolute inset-0 size-full opacity-40" aria-hidden><path d="M0 70 C40 40 80 95 160 40 L160 90 L0 90Z" fill="#fff" /><path d="M0 55 C50 25 100 75 160 25" stroke="#fff" strokeWidth="2" fill="none" opacity=".6" /></svg>
      )}
      <span className="absolute right-1.5 bottom-1.5 rounded-md bg-black/65 px-1.5 text-[11px] font-semibold text-white">{card.version.duration_ms != null ? mmss(card.version.duration_ms) : '--:--'}</span>
      {card.is_demo && <DemoBadge className="absolute top-1.5 left-1.5" />}
    </div>
  );
}

function Platform({ p }: { p: string | null }) {
  if (!p) return null;
  const m = PLATFORM[p] ?? { label: p, cls: 'bg-slate-100 text-slate-700' };
  return <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${m.cls}`}>{m.label}</span>;
}

export function K02Card({ card, selected, onSelect, menu }: { card: VideoCard; selected: boolean; onSelect: (id: string) => void; menu: ReactNode }) {
  const keep = useKeepGlobal();
  const bad = card.exec_state === 'failed' || card.version.qa_blockers > 0;
  return (
    <Link
      to={keep(`/production/videos/${card.id}`)}
      onClick={(e) => {
        // Màn rộng: bấm thẻ để xem ở khung chi tiết bên phải; màn hẹp: mở hồ sơ video như cũ.
        if (window.matchMedia('(min-width: 1024px)').matches && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
          e.preventDefault();
          onSelect(card.id);
        }
      }}
      aria-current={selected ? 'true' : undefined}
      className={`block rounded-2xl border bg-white p-2 shadow-[0_4px_14px_#0b2a6b0d] transition hover:border-[#2f6bff]/60 focus-visible:outline-2 focus-visible:outline-[#2f6bff] ${selected ? 'border-[#2f6bff] shadow-[0_0_0_2px_#2f6bff]' : bad ? 'border-red-300' : 'border-[#e3ebf7]'}`}
    >
      <StageThumb card={card} />
      <p className="mt-2 line-clamp-2 text-[13px] leading-snug font-bold text-[#0b2a6b]">{card.title}</p>
      <div className="mt-1.5 flex items-center gap-1"><Platform p={card.channel.platform} /><span className="truncate text-[11.5px] text-muted">{card.channel.name ?? 'Chưa có kênh'}</span></div>
      <dl className="mt-1 space-y-0.5 text-[11.5px] text-[#4b5874]">
        <div className="truncate">Agent: {card.agent.name ?? 'Chưa gán'}</div>
        <div className="truncate">{card.version.number ? `v${card.version.number}${card.version.status ? ` · ${VERSION_LABEL[card.version.status] ?? card.version.status}` : ''}` : 'Chưa có phiên bản'} · {costText(card.cost)}</div>
      </dl>
      <div className="mt-1.5 flex items-center justify-between gap-1"><ExecChip card={card} />{menu}</div>
    </Link>
  );
}

export function K02Board({ board, selected, onSelect, renderMenu, onMore, cost }: { board: ProductionBoard; selected: string | null; onSelect: (id: string) => void; renderMenu: (c: VideoCard) => ReactNode; onMore: (stage: string) => void; cost: string }) {
  return (
    <section className="rounded-[22px] border border-[#e3ebf7] bg-white p-4 shadow-[0_8px_24px_#0b2a6b0f]">
      <header className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-[19px] font-bold text-[#0b2a6b]">Quy trình sản xuất video</h2>
          <p className="text-[13px] text-muted">Bấm thẻ để xem chi tiết. Kiểm tra và Chờ duyệt chỉ do hệ thống chuyển sau QA, không kéo thẻ bỏ qua bước.</p>
        </div>
        <p className="text-[13px] text-muted">Chi phí đã ghi nhận trong kỳ: <b className="text-[#0b2a6b]">{cost}</b></p>
      </header>
      <div className="overflow-x-auto pb-2">
        <div className="flex gap-3" style={{ minWidth: board.columns.length * 212 }}>
          {board.columns.map((col) => (
            <section key={col.stage} aria-label={col.label} className={`flex w-[212px] shrink-0 flex-col rounded-2xl ${COL_TINT[col.stage] ?? 'bg-slate-50'}`}>
              <header className="flex items-center justify-between px-3 pt-3 pb-2">
                <h3 className={`text-[14.5px] font-bold ${COL_TEXT[col.stage] ?? 'text-ink'}`}>{STAGE_META[col.stage]?.label ?? col.label}</h3>
                <span className="rounded-full bg-white px-2 text-[12px] font-bold text-[#0b2a6b] shadow-xs">{col.count}</span>
              </header>
              <div className="flex flex-1 flex-col gap-2.5 px-2 pb-2">
                {col.items.length === 0 && <p className="rounded-xl border border-dashed border-[#cbd8ee] py-6 text-center text-[12px] text-muted">Trống</p>}
                {col.items.map((c) => <K02Card key={c.id} card={c} selected={selected === c.id} onSelect={onSelect} menu={renderMenu(c)} />)}
                {col.count > col.items.length && (
                  <button type="button" onClick={() => onMore(col.stage)} className="rounded-xl border border-[#cbd8ee] bg-white py-2 text-[12.5px] font-semibold text-[#0755ec] hover:bg-[#f3f7ff]">+ {col.count - col.items.length} video khác</button>
                )}
              </div>
            </section>
          ))}
        </div>
      </div>
    </section>
  );
}

function Section({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <div className="rounded-2xl border border-[#e3ebf7] bg-white p-3.5">
      <div className="mb-2 flex items-center justify-between gap-2"><h3 className="text-[15px] font-bold text-[#0b2a6b]">{title}</h3>{right}</div>
      {children}
    </div>
  );
}

const CHECK_ICON = { pass: <CheckCircle2 className="size-[18px] text-[#16a34a]" aria-label="Đạt" />, fail: <XCircle className="size-[18px] text-[#dc2626]" aria-label="Không đạt" />, unknown: <CircleDashed className="size-[18px] text-[#94a3b8]" aria-label="Chưa chấm" /> } as const;

/** Khung phải: đọc GET /videos/:id cho video đang chọn. */
export function K02Detail({ id }: { id: string | null }) {
  const keep = useKeepGlobal();
  const q = useApi<any>(['g4', 'k02-detail', id], id ? `/videos/${id}` : null);
  const shell = (body: ReactNode) => (
    <section className="overflow-hidden rounded-[22px] border border-[#dfe8f7] bg-[#f7faff] shadow-[0_12px_30px_#0b2a6b14] lg:sticky lg:top-4">
      <header className="flex items-center gap-2.5 bg-white px-4 py-3.5"><Play className="size-6 text-[#0755ec]" aria-hidden /><h2 className="text-[19px] font-extrabold text-[#0b2a6b]">Chi tiết video</h2><span className="text-[13px] text-muted">(đang chọn)</span></header>
      <div className="space-y-3 p-3.5">{body}</div>
    </section>
  );
  if (!id) return shell(<p className="py-10 text-center text-[14px] text-muted">Chưa có video nào trong pipeline. Tạo video hoặc giao việc từ một cơ hội để bắt đầu.</p>);
  if (q.isPending) return shell(<div className="h-64 animate-pulse rounded-2xl bg-[#eaf1fc]" />);
  if (q.error || !q.data) return shell(<p className="rounded-xl bg-[#fff4e5] px-3 py-2.5 text-[13.5px] text-[#8a4b00]">Không đọc được video: {q.error?.message ?? 'Chưa có dữ liệu'}</p>);
  const d = q.data;
  const v = d.video;
  const cur = (d.versions ?? []).find((x: any) => x.is_current) ?? d.versions?.[0] ?? null;
  const qa = cur?.qa_report ?? null;
  const checks: any[] = qa?.checks ?? [];
  const passed = checks.filter((c) => c.status === 'pass').length;
  const costs: any[] = d.costs?.totals ?? [];
  const approval = cur?.approval;
  return shell(
    <>
      <div className="grid grid-cols-[132px_minmax(0,1fr)] gap-3 rounded-2xl bg-white p-3">
        <div className={`relative aspect-[9/12] overflow-hidden rounded-xl bg-gradient-to-br ${STAGE_GRAD[v.stage] ?? 'from-blue-500 to-slate-800'}`}>
          {cur?.poster_url ? <img src={cur.poster_url} alt="" className="size-full object-cover" /> : <span className="absolute inset-0 grid place-items-center"><span className="grid size-11 place-items-center rounded-full bg-white/90 text-[#0755ec]"><Play className="size-5" aria-hidden /></span></span>}
          <span className="absolute right-1.5 bottom-1.5 rounded-md bg-black/65 px-1.5 text-[11px] font-semibold text-white">{cur?.duration_ms != null ? mmss(cur.duration_ms) : '--:--'}</span>
        </div>
        <div className="min-w-0">
          <p className="line-clamp-3 text-[15px] leading-snug font-extrabold text-[#0b2a6b]">{v.title}</p>
          <p className="mt-1 flex flex-wrap gap-1"><span className="rounded-md bg-[#eef3ff] px-1.5 py-0.5 text-[11.5px] font-semibold text-[#0755ec]">{STAGE_META[v.stage]?.label ?? v.stage}</span>{v.is_demo && <DemoBadge />}</p>
          <dl className="mt-1.5 space-y-0.5 text-[12px] text-[#4b5874]">
            <div className="truncate">Mã: <span className="font-mono">{v.code}</span></div>
            <div className="truncate">Kênh: {d.channel?.name ?? 'Chưa có'}{d.channel?.handle ? ` · ${d.channel.handle}` : ''}</div>
            <div className="truncate">Agent: {d.agent?.name ?? 'Chưa gán'}</div>
            <div className="truncate">Phiên bản: {cur ? `v${cur.version_number} · ${VERSION_LABEL[cur.status] ?? cur.status}` : 'Chưa có'}</div>
            <div className="truncate">Cập nhật: {formatRelative(v.updated_at)}</div>
          </dl>
        </div>
      </div>

      <Section title="Checklist QA" right={qa ? <span className="text-[13px] font-bold text-[#0b2a6b]">{passed} / {checks.length}</span> : undefined}>
        {qa ? (
          <>
            <div className="mb-2 h-2 overflow-hidden rounded-full bg-[#e8eef8]"><div className="h-full rounded-full bg-gradient-to-r from-[#16b364] to-[#2bd38a]" style={{ width: `${checks.length ? (passed / checks.length) * 100 : 0}%` }} /></div>
            <ul className="space-y-1">{checks.slice(0, 7).map((c) => <li key={c.key} className="flex items-center gap-2 text-[13px] text-[#33415c]">{CHECK_ICON[c.status as keyof typeof CHECK_ICON] ?? CHECK_ICON.unknown}<span className="min-w-0 flex-1 truncate">{c.label}</span></li>)}</ul>
            {checks.length > 7 && <p className="mt-1 text-[12px] text-muted">+ {checks.length - 7} mục khác trong hồ sơ video</p>}
            {qa.note && <p className="mt-1.5 text-[12px] text-[#8a4b00]">{qa.note}</p>}
          </>
        ) : <p className="text-[13px] text-muted">Chưa có báo cáo QA: video chưa có phiên bản dựng.</p>}
      </Section>

      <Section title="Lịch đăng">
        {d.publications?.length ? (
          <ul className="space-y-1.5">{d.publications.slice(0, 3).map((p: any) => (
            <li key={p.id} className="text-[13px] text-[#33415c]">
              <div className="flex items-center justify-between gap-2"><span className="flex min-w-0 items-center gap-1.5"><Platform p={p.platform} /><span className="truncate">{p.channel_name}</span></span><span className={`shrink-0 text-[12px] font-semibold ${p.status === 'blocked' || p.status === 'failed' ? 'text-[#dc2626]' : 'text-[#0755ec]'}`}>{PUB_LABEL[p.status] ?? p.status}</span></div>
              <p className="text-[12px] text-muted">v{p.version_number} · {p.scheduled_at ? new Date(p.scheduled_at).toLocaleString('vi-VN', { timeZone: p.timezone ?? 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short' }) : 'Chưa đặt giờ'}{p.blocked_reason ? ` · ${p.blocked_reason}` : ''}</p>
            </li>
          ))}</ul>
        ) : <p className="text-[13px] text-muted">Chưa có lịch đăng.</p>}
      </Section>

      <Section title="Tài nguyên & chi phí">
        {d.assets?.length ? (
          <ul className="mb-2 space-y-1">{d.assets.slice(0, 4).map((a: any) => <li key={a.id ?? a.asset_id} className="flex items-center gap-2 text-[13px] text-[#33415c]"><FolderOpen className="size-4 text-[#0755ec]" aria-hidden /><span className="truncate">{a.name ?? a.title ?? a.kind ?? 'Tài nguyên'}</span></li>)}</ul>
        ) : <p className="mb-1.5 text-[13px] text-muted">Chưa gắn tài nguyên riêng cho video này.</p>}
        <p className="text-[13px] text-[#33415c]">Chi phí thực tế: <b className="text-[#0b2a6b]">{costs.length ? costs.map((c) => formatMoney(c.actual, c.currency)).join(' + ') : 'Chưa phát sinh'}</b></p>
      </Section>

      <div className="flex flex-col gap-2 sm:flex-row lg:flex-col xl:flex-row">
        <Link to={keep(`/production/videos/${v.id}`)} className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[#0b3fd6] to-[#0a6cff] px-4 text-[15px] font-bold text-white shadow-[0_10px_22px_#0755ec40] hover:brightness-110"><ExternalLink className="size-4" aria-hidden />Mở hồ sơ video</Link>
        {approval?.decision === 'pending' ? (
          <Link to={keep(`/approvals/${approval.id}`)} className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-2xl border-[1.5px] border-[#bcd0f5] bg-white px-4 text-[15px] font-bold text-[#0755ec] hover:bg-[#f3f7ff]"><CheckCircle2 className="size-4" aria-hidden />Vào phòng duyệt</Link>
        ) : null}
      </div>
    </>,
  );
}
