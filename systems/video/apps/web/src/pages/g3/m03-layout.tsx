/**
 * M03 Nhật ký thực thi Agent (bố cục TAKI ONE). Số liệu chỉ lấy từ /runs, /runs/:id (bước, sổ chi phí).
 * Hệ chưa ghi số token cho từng bước: ô token ghi "Chưa có", không ước tính.
 */
import { formatDateTime, formatDuration, formatMoney, StatusBadge } from '@tva/ui';
import { Activity, AlertTriangle, Ban, BarChart3, Bot, CheckCircle2, ChevronRight, CircleDashed, Clock3, Coins, FileText, Link2, ListChecks, Loader2, RotateCcw, Settings2, XCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useKeepGlobal } from '../../lib/filters';

export type M03Tab = 'trace' | 'list';

export const RUN_STATUS: Record<string, { label: string; tone: string }> = {
  queued: { label: 'Đang chờ', tone: 'bg-[#eef2f8] text-[#33415c]' },
  running: { label: 'Đang chạy', tone: 'bg-[#e8f0ff] text-[#0755ec]' },
  succeeded: { label: 'Hoàn thành', tone: 'bg-[#e8f8ef] text-[#0f7a45]' },
  failed: { label: 'Lỗi', tone: 'bg-[#ffecec] text-[#c0262d]' },
  cancel_requested: { label: 'Đang yêu cầu dừng', tone: 'bg-[#fff4e5] text-[#8a4b00]' },
  canceled: { label: 'Đã dừng', tone: 'bg-[#eef2f8] text-[#5d6b82]' },
};
export const RUN_KIND: Record<string, string> = { production: 'Sản xuất', test: 'Chạy thử', scene_regenerate: 'Tạo lại cảnh', preview: 'Bản thử', render: 'Dựng' };

export function M03Hero({ tab, title, sub, right }: { tab: M03Tab; title?: string; sub?: string; right?: ReactNode }) {
  const keep = useKeepGlobal();
  const item = (active: boolean) => `flex min-h-[46px] flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 text-[15px] font-semibold transition ${active ? 'bg-white text-[#0755ec] shadow-[0_6px_16px_#00205522]' : 'text-white hover:bg-white/15'}`;
  return (
    <div className="relative mb-5 overflow-hidden rounded-[24px] px-5 pt-6 pb-5 text-white shadow-[0_16px_36px_#0558e52b] sm:px-8" style={{ background: 'radial-gradient(ellipse at 100% 0, #00e3dd8c, transparent 58%), linear-gradient(115deg, #0b2fb0, #0667ee 62%, #05a8dc)' }}>
      <div className="pointer-events-none absolute -top-[430px] -right-40 h-[620px] w-[620px] rounded-full border-[60px] border-white/5" />
      <div className="relative flex flex-wrap items-start justify-between gap-5">
        <div className="min-w-[260px] flex-1">
          <p className="flex items-center gap-1.5 text-[14px] text-white/85">Video Agent <ChevronRight className="size-4" aria-hidden /> Nhật ký thực thi</p>
          <h1 className="mt-1 text-[30px] leading-tight font-extrabold tracking-[-0.8px] sm:text-[36px]">{title ?? 'Nhật ký thực thi Agent'}</h1>
          <p className="mt-1 text-[16px] text-white/90">{sub ?? 'Giám sát, truy vết từng bước, chi phí và kết quả của mỗi lượt chạy agent.'}</p>
        </div>
        {right ? <div className="flex flex-wrap items-center gap-2">{right}</div> : null}
      </div>
      <div role="tablist" aria-label="Mục nhật ký agent" className="relative mt-5 flex gap-1 overflow-x-auto rounded-2xl border border-white/25 bg-white/10 p-1.5 backdrop-blur">
        <Link role="tab" aria-selected={tab === 'list'} to={keep('/runs')} className={item(tab === 'list')}><ListChecks className="size-5" aria-hidden />Danh sách lượt chạy</Link>
        {tab === 'trace' ? <span role="tab" aria-selected className={item(true)}><Activity className="size-5" aria-hidden />Nhật ký thực thi</span> : null}
        <Link to={keep('/agents')} className={item(false)}><Bot className="size-5" aria-hidden />Agent & cấu hình</Link>
        <Link to={keep('/analytics')} className={item(false)}><BarChart3 className="size-5" aria-hidden />Hiệu suất & chi phí</Link>
      </div>
    </div>
  );
}

export function StatTile({ tone, icon, label, value, sub }: { tone: 'blue' | 'green' | 'purple' | 'orange' | 'red'; icon: ReactNode; label: string; value: ReactNode; sub?: ReactNode }) {
  const tile = { blue: 'from-[#1d6bff] to-[#0aa2ff]', green: 'from-[#16b364] to-[#2bd38a]', purple: 'from-[#7a4cf2] to-[#a46bff]', orange: 'from-[#ff8a00] to-[#ffb020]', red: 'from-[#e5484d] to-[#ff7a7f]' }[tone];
  return (
    <div className="flex items-center gap-3.5 rounded-[20px] border border-[#e3ebf7] bg-white p-4 shadow-[0_8px_24px_#0b2a6b0f]">
      <span className={`grid size-[52px] shrink-0 place-items-center rounded-2xl bg-gradient-to-br ${tile} text-white shadow-[0_8px_18px_#0b2a6b26]`}>{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-[14px] font-semibold text-[#33415c]">{label}</p>
        <div className="text-[24px] leading-tight font-extrabold text-[#0b2a6b]">{value}</div>
        {sub ? <p className="line-clamp-2 text-[12.5px] text-muted">{sub}</p> : null}
      </div>
    </div>
  );
}

export function StatusPill({ status }: { status: string }) {
  const s = RUN_STATUS[status] ?? { label: status, tone: 'bg-[#eef2f8] text-[#33415c]' };
  return <span className={`inline-flex items-center rounded-full px-3 py-1 text-[13px] font-bold ${s.tone}`}>{s.label}</span>;
}

/** Dải trạng thái 5 ô của M03. */
export function RunStrip({ r, dur }: { r: any; dur: number | null }) {
  const actual = (r.cost?.totals ?? []).map((t: any) => formatMoney(t.actual, t.currency)).join(' · ');
  return (
    <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
      <StatTile tone={r.status === 'failed' ? 'red' : r.status === 'succeeded' ? 'green' : 'orange'} icon={r.status === 'succeeded' ? <CheckCircle2 className="size-7" /> : r.status === 'failed' ? <XCircle className="size-7" /> : <Loader2 className="size-7" />} label="Trạng thái" value={<StatusPill status={r.status} />} sub={`${RUN_KIND[r.kind] ?? r.kind}${r.is_demo ? ' · Demo' : ''}`} />
      <StatTile tone="blue" icon={<ListChecks className="size-7" />} label="Tiến độ bước" value={`${r.counts.succeeded}/${r.counts.total}`} sub={r.counts.failed ? `${r.counts.failed} bước lỗi` : r.counts.running ? `${r.counts.running} bước đang chạy` : 'Không có bước lỗi'} />
      <StatTile tone="purple" icon={<Clock3 className="size-7" />} label="Tổng thời gian" value={formatDuration(dur)} sub="Từ lúc bắt đầu tới khi kết thúc" />
      <StatTile tone="orange" icon={<Coins className="size-7" />} label="Chi phí thực tế" value={actual || 'Chưa có'} sub={r.cost?.has_estimate ? 'Có khoản ước tính' : 'Gồm mọi lần thử'} />
      <div className="flex items-center gap-4 rounded-[20px] border border-[#e3ebf7] bg-white p-4 shadow-[0_8px_24px_#0b2a6b0f]">
        <Clock3 className="size-8 shrink-0 text-[#0755ec]" aria-hidden />
        <dl className="min-w-0 flex-1 space-y-1.5 text-[13px]">
          <div className="flex flex-wrap justify-between gap-x-2"><dt className="text-muted">Bắt đầu</dt><dd className="font-semibold text-[#0b2a6b]">{r.started_at ? formatDateTime(r.started_at) : 'Chưa chạy'}</dd></div>
          <div className="flex flex-wrap justify-between gap-x-2"><dt className="text-muted">Cập nhật cuối</dt><dd className="font-semibold text-[#0b2a6b]">{formatDateTime(r.finished_at ?? r.updated_at)}</dd></div>
        </dl>
      </div>
    </div>
  );
}

const STEP_ICON: Record<string, ReactNode> = {
  succeeded: <CheckCircle2 className="size-6 text-[#16b364]" aria-hidden />,
  skipped: <CheckCircle2 className="size-6 text-[#9aa8bf]" aria-hidden />,
  failed: <XCircle className="size-6 text-[#e5484d]" aria-hidden />,
  running: <Loader2 className="size-6 animate-spin text-[#0755ec]" aria-hidden />,
  canceled: <Ban className="size-6 text-[#9aa8bf]" aria-hidden />,
  pending: <CircleDashed className="size-6 text-[#9aa8bf]" aria-hidden />,
};

/** Chi phí thực tế một bước = tổng dòng sổ "actual" gắn với bước đó (cost_minor của bước thường để trống). */
export function stepCost(step: any, ledger: any[]): { amount: number | null; currency: string } {
  const rows = ledger.filter((l) => l.step_run_id === step.id && l.entry_type === 'actual');
  if (rows.length) return { amount: rows.reduce((a, l) => a + Number(l.amount_minor), 0), currency: rows[0].currency };
  return { amount: step.cost_minor != null ? Number(step.cost_minor) : null, currency: step.currency ?? 'VND' };
}

function evidence(step: any): string[] {
  const out: string[] = [];
  if (step.capability) out.push(`Chức năng: ${step.capability}`);
  if (step.provider) out.push(`Nhà cung cấp: ${step.provider}`);
  if (step.provider_request_id) out.push(`Mã yêu cầu: ${step.provider_request_id}`);
  const o = step.output ?? {};
  if (o.script_revision_id) out.push('Bản kịch bản đã lưu');
  if (o.video_version_id) out.push('Phiên bản video đã tạo');
  if (o.scene_count != null) out.push(`${o.scene_count} cảnh`);
  if (o.mock || o.placeholder) out.push('Kết quả mô phỏng');
  return out;
}

export function StepProgress({ steps, ledger, selectedId, onSelect, onRetry, retryDeny, retrying, showAll, onToggleAll }: { steps: any[]; ledger: any[]; selectedId?: string; onSelect: (id: string) => void; onRetry: (key: string) => void; retryDeny: string | null; retrying: string | null; showAll: boolean; onToggleAll: (v: boolean) => void }) {
  return (
    <section className="rounded-[22px] border border-[#e3ebf7] bg-white p-5 shadow-[0_8px_24px_#0b2a6b0f]">
      <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div><h2 className="text-[20px] font-bold text-[#0b2a6b]">Tiến trình thực thi ({steps.length} bước)</h2><p className="text-[13.5px] text-muted">Trạng thái, thời gian, chi phí và bằng chứng của từng bước. Bấm một bước để xem đầu vào, đầu ra, lỗi.</p></div>
        <label className="flex items-center gap-2 text-[13px] text-[#33415c]"><input type="checkbox" checked={showAll} onChange={(e) => onToggleAll(e.target.checked)} /> Hiện mọi lần thử</label>
      </header>
      <ol className="relative space-y-2.5">
        {steps.map((s, i) => {
          const dur = s.started_at ? (s.finished_at ? new Date(s.finished_at).getTime() : Date.now()) - new Date(s.started_at).getTime() : null;
          const c = stepCost(s, ledger);
          const ev = evidence(s);
          const on = s.id === selectedId;
          return (
            <li key={s.id}>
              <div role="button" tabIndex={0} onClick={() => onSelect(s.id)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(s.id); } }}
                className={`grid cursor-pointer grid-cols-[32px_minmax(0,1fr)] gap-3 rounded-2xl border px-3 py-3 outline-none hover:bg-[#f7faff] focus-visible:bg-[#eef4ff] lg:grid-cols-[32px_minmax(0,1.6fr)_repeat(2,minmax(0,0.55fr))_minmax(0,1.2fr)_auto] lg:items-center ${on ? 'border-[#2f6bff] bg-[#eef4ff]' : 'border-[#eef2f8]'}`}>
                <span className="mt-0.5 lg:mt-0">{STEP_ICON[s.status] ?? STEP_ICON.pending}</span>
                <div className="min-w-0">
                  <p className="text-[15px] font-bold text-[#0b2a6b]">{i + 1}. {s.label}</p>
                  <p className="font-mono text-[11.5px] text-muted">{s.step_key} · lần {s.attempt}/{s.attempts_total}</p>
                </div>
                <div className="col-start-2 text-[12.5px] lg:col-start-auto"><p className="text-muted">Độ trễ</p><p className="font-semibold text-[#0b2a6b]">{dur == null ? 'Chưa chạy' : formatDuration(dur)}</p></div>
                <div className="col-start-2 text-[12.5px] lg:col-start-auto"><p className="text-muted">Chi phí</p><p className="font-semibold text-[#0b2a6b]">{c.amount == null ? 'Chưa có' : formatMoney(c.amount, c.currency)}</p></div>
                <div className="col-start-2 min-w-0 text-[12.5px] lg:col-start-auto">
                  <p className="flex items-center gap-1 text-[#0755ec]"><Link2 className="size-3.5" aria-hidden />Bằng chứng</p>
                  {ev.length ? <ul className="text-[#33415c]">{ev.slice(0, 3).map((x) => <li key={x} className="truncate">• {x}</li>)}</ul> : <p className="text-muted">Nội bộ, không gọi nhà cung cấp</p>}
                </div>
                <div className="col-start-2 flex flex-wrap items-center gap-2 lg:col-start-auto lg:justify-end">
                  <StatusBadge kind="step_run" status={s.status} />
                  {s.can_retry ? (
                    <button type="button" disabled={!!retryDeny || retrying === s.step_key} title={retryDeny ?? undefined} onClick={(e) => { e.stopPropagation(); onRetry(s.step_key); }}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#bcd0f5] bg-white px-2.5 text-[12.5px] font-semibold text-[#0755ec] hover:bg-[#f3f7ff] disabled:cursor-not-allowed disabled:opacity-50">
                      <RotateCcw className="size-3.5" aria-hidden />{retrying === s.step_key ? 'Đang xếp lịch…' : 'Thử lại'}
                    </button>
                  ) : null}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      {!steps.length ? <p className="py-6 text-center text-[14px] text-muted">Lượt chạy chưa có bước nào.</p> : null}
    </section>
  );
}

export function ResultPanel({ r, onCancel, cancelDeny, cancelling, retryFailed, retryDeny }: { r: any; onCancel: () => void; cancelDeny: string | null; cancelling: boolean; retryFailed: (() => void) | null; retryDeny: string | null }) {
  const keep = useKeepGlobal();
  const latest = r.steps.filter((s: any) => s.is_latest);
  const last = [...latest].reverse().find((s: any) => s.status === 'succeeded');
  const failed = latest.find((s: any) => s.status === 'failed');
  const banner = r.status === 'succeeded' ? { t: 'Hoàn thành', c: 'bg-[#e8f8ef] text-[#0f7a45]', d: `Đủ ${r.counts.succeeded}/${r.counts.total} bước.` }
    : r.status === 'failed' ? { t: 'Lỗi', c: 'bg-[#ffecec] text-[#c0262d]', d: r.error?.error?.message ? `Bước ${r.error.step_key ?? ''}: ${r.error.error.message}` : 'Một bước thất bại.' }
    : r.status === 'cancel_requested' ? { t: 'Đang yêu cầu dừng', c: 'bg-[#fff4e5] text-[#8a4b00]', d: 'Mọi bước tiếp theo đã bị chặn; bước đang chạy có thể chưa dừng ngay.' }
    : r.status === 'canceled' ? { t: 'Đã dừng', c: 'bg-[#eef2f8] text-[#33415c]', d: 'Tạo lượt chạy mới nếu cần chạy lại.' }
    : { t: RUN_STATUS[r.status]?.label ?? r.status, c: 'bg-[#e8f0ff] text-[#0755ec]', d: `${r.counts.succeeded}/${r.counts.total} bước xong, trang tự cập nhật.` };
  return (
    <section className="space-y-3 rounded-[22px] border border-[#e3ebf7] bg-white p-5 shadow-[0_8px_24px_#0b2a6b0f] lg:sticky lg:top-4">
      <header className="flex items-center gap-3"><span className="grid size-11 place-items-center rounded-2xl bg-gradient-to-br from-[#1d6bff] to-[#0aa2ff] text-white"><Activity className="size-6" aria-hidden /></span><div><h2 className="text-[20px] font-bold text-[#0b2a6b]">Kết quả & hành động</h2><p className="text-[13px] text-muted">Đầu ra cuối, liên kết và thao tác được phép.</p></div></header>
      <div className="rounded-2xl border border-[#e3ebf7] p-3.5 text-[13.5px]">
        <p className="flex items-center gap-2 font-bold text-[#0b2a6b]"><Bot className="size-4 text-[#0755ec]" aria-hidden />{r.agent_name ?? 'Không gắn agent'}{r.config_version ? <span className="font-normal text-muted">· cấu hình v{r.config_version}</span> : null}</p>
        {r.video_id ? <p className="mt-1">Video: <Link to={keep(`/production/videos/${r.video_id}`)} className="font-semibold text-[#0755ec] hover:underline">{r.video_code}</Link>{r.video_title ? ` · ${r.video_title}` : ''}</p> : <p className="mt-1 text-muted">Không gắn video</p>}
        {r.task_title ? <p className="mt-1">Nhiệm vụ: {r.opportunity_id ? <Link to={keep(`/opportunities/${r.opportunity_id}`)} className="font-semibold text-[#0755ec] hover:underline">{r.task_title}</Link> : r.task_title}</p> : null}
        <p className="mt-1 text-muted">Khởi tạo bởi {r.created_by_name ?? 'hệ thống'} ({r.trigger})</p>
      </div>
      <div className="rounded-2xl bg-[#f5f8fe] px-4 py-3">
        <p className="mb-1 flex items-center gap-2 text-[15px] font-bold text-[#0b2a6b]"><FileText className="size-4 text-[#0755ec]" aria-hidden />Đầu ra bước cuối đã xong</p>
        {last ? <p className="text-[13.5px] text-[#33415c]">{last.label}{last.output?.title ? `: ${last.output.title}` : ''}{last.output?.blockers?.length ? ` · ${last.output.blockers.length} điểm chặn` : ''}</p> : <p className="text-[13.5px] text-muted">Chưa có bước nào hoàn thành.</p>}
      </div>
      <div className={`rounded-2xl px-4 py-3 ${banner.c}`}>
        <p className="flex items-center gap-2 text-[16px] font-bold">{r.status === 'failed' ? <AlertTriangle className="size-5" aria-hidden /> : <Clock3 className="size-5" aria-hidden />}Trạng thái hiện tại: {banner.t}</p>
        <p className="mt-0.5 text-[13.5px]">{banner.d}</p>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <button type="button" onClick={onCancel} disabled={!!cancelDeny || cancelling} title={cancelDeny ?? undefined} className="inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-2xl border-[1.5px] border-[#f3b4b6] bg-white px-4 text-[15px] font-bold text-[#c0262d] hover:bg-[#fff5f5] disabled:cursor-not-allowed disabled:opacity-50"><Ban className="size-5" aria-hidden />Dừng tác vụ</button>
        {failed && retryFailed ? (
          <button type="button" onClick={retryFailed} disabled={!!retryDeny} title={retryDeny ?? undefined} className="inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[#0b3fd6] to-[#0a6cff] px-4 text-[15px] font-bold text-white shadow-[0_10px_22px_#0755ec40] disabled:cursor-not-allowed disabled:opacity-50"><RotateCcw className="size-5" aria-hidden />Thử lại bước lỗi</button>
        ) : r.video_id ? (
          <Link to={keep(`/production/videos/${r.video_id}`)} className="inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[#0b3fd6] to-[#0a6cff] px-4 text-[15px] font-bold text-white shadow-[0_10px_22px_#0755ec40]"><FileText className="size-5" aria-hidden />Mở video</Link>
        ) : r.agent_id ? (
          <Link to={keep(`/agents/${r.agent_id}`)} className="inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[#0b3fd6] to-[#0a6cff] px-4 text-[15px] font-bold text-white shadow-[0_10px_22px_#0755ec40]"><Settings2 className="size-5" aria-hidden />Mở agent</Link>
        ) : null}
      </div>
      <p className="text-[12.5px] text-muted">Hệ chưa ghi số token từng bước nên không hiển thị token; chi phí lấy từ sổ chi phí của lượt chạy.</p>
    </section>
  );
}
