/** Danh sách lượt chạy agent (lối vào M03 từ TAKI ONE). Số liệu từ GET /runs, chỉ đọc. */
import { ErrorState, formatDateTime, formatDuration, formatMoney, LoadingState } from '@tva/ui';
import { AlertTriangle, CheckCircle2, Coins, ListChecks, Loader2 } from 'lucide-react';
import { useNavigate } from 'react-router';
import { useApi } from '../../lib/api';
import { useKeepGlobal, useUrlState } from '../../lib/filters';
import { shortId } from './_shared';
import { M03Hero, RUN_KIND, RUN_STATUS, StatTile, StatusPill } from './m03-layout';

const FILTERS: { v: string; l: string }[] = [
  { v: '', l: 'Tất cả trạng thái' },
  { v: 'queued,running,cancel_requested', l: 'Đang chạy / chờ' },
  { v: 'failed', l: 'Lỗi' },
  { v: 'succeeded', l: 'Hoàn thành' },
  { v: 'canceled', l: 'Đã dừng' },
];

export default function RunsPage() {
  const [u, setU] = useUrlState({ status: '' });
  const q = useApi<any[]>(['runs', u.status], `/runs?limit=100${u.status ? `&status=${encodeURIComponent(u.status)}` : ''}`);
  const nav = useNavigate();
  const keep = useKeepGlobal();
  if (q.isPending) return <LoadingState />;
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const rows = q.data ?? [];
  const active = rows.filter((r) => ['queued', 'running', 'cancel_requested'].includes(r.status)).length;
  const failed = rows.filter((r) => r.status === 'failed').length;
  const cost = rows.reduce((a, r) => a + (r.cost_minor != null ? Number(r.cost_minor) : 0), 0);
  const hasCost = rows.some((r) => r.cost_minor != null);
  return (
    <div>
      <M03Hero tab="list" />
      <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile tone="blue" icon={<ListChecks className="size-7" />} label="Lượt chạy đang hiển thị" value={rows.length} sub={rows.length >= 100 ? '100 lượt gần nhất' : 'Theo bộ lọc hiện tại'} />
        <StatTile tone="orange" icon={<Loader2 className="size-7" />} label="Đang chạy / chờ" value={active} />
        <StatTile tone="red" icon={<AlertTriangle className="size-7" />} label="Lỗi" value={failed} sub="Mở lượt chạy để thử lại bước lỗi" />
        <StatTile tone="green" icon={<Coins className="size-7" />} label="Chi phí thực tế" value={hasCost ? formatMoney(cost, 'VND') : 'Chưa có'} sub="Tổng sổ chi phí của các lượt đang hiển thị" />
      </div>
      <section className="rounded-[22px] border border-[#e3ebf7] bg-white p-5 shadow-[0_8px_24px_#0b2a6b0f]">
        <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div><h2 className="text-[20px] font-bold text-[#0b2a6b]">Lượt chạy agent</h2><p className="text-[13.5px] text-muted">Mới nhất trước. Bấm một dòng để xem nhật ký thực thi từng bước.</p></div>
          <select aria-label="Lọc trạng thái lượt chạy" value={u.status} onChange={(e) => setU({ status: e.target.value })} className="h-10 rounded-xl border border-[#d6e2f5] bg-white px-3 text-[14px] font-semibold text-[#33415c]">
            {FILTERS.map((f) => <option key={f.v} value={f.v}>{f.l}</option>)}
          </select>
        </header>
        {rows.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-[14px]">
              <caption className="sr-only">Lượt chạy agent</caption>
              <thead><tr className="bg-[#f2f6fd] text-left text-[13px] text-[#33415c]"><th className="rounded-l-xl px-3 py-2.5 font-semibold">Mã chạy</th><th className="px-3 py-2.5 font-semibold">Agent</th><th className="px-3 py-2.5 font-semibold">Video / nhiệm vụ</th><th className="px-3 py-2.5 font-semibold">Bắt đầu</th><th className="px-3 py-2.5 font-semibold">Thời gian</th><th className="px-3 py-2.5 text-right font-semibold">Chi phí</th><th className="rounded-r-xl px-3 py-2.5 font-semibold">Trạng thái</th></tr></thead>
              <tbody>
                {rows.map((r) => {
                  const dur = r.started_at ? (r.finished_at ? new Date(r.finished_at).getTime() : Date.now()) - new Date(r.started_at).getTime() : null;
                  const go = () => nav(keep(`/agents/runs/${r.id}`));
                  return (
                    <tr key={r.id} tabIndex={0} onClick={go} onKeyDown={(e) => { if (e.key === 'Enter') go(); }} className="cursor-pointer border-b border-[#eef2f8] outline-none last:border-0 hover:bg-[#f7faff] focus-visible:bg-[#eef4ff]">
                      <td className="px-3 py-3"><span className="font-mono font-bold text-[#0755ec]">{shortId(r.id)}</span><span className="block text-[12px] text-muted">{RUN_KIND[r.kind] ?? r.kind}{r.is_demo ? ' · Demo' : ''}</span></td>
                      <td className="px-3 py-3 font-semibold text-[#0b2a6b]">{r.agent_name ?? 'Không gắn agent'}</td>
                      <td className="px-3 py-3 text-[#33415c]">{r.video_code ?? r.task_title ?? 'Chưa có'}</td>
                      <td className="px-3 py-3 whitespace-nowrap text-[#33415c]">{r.started_at ? formatDateTime(r.started_at) : 'Chưa chạy'}</td>
                      <td className="px-3 py-3 whitespace-nowrap text-[#33415c]">{dur == null ? 'Chưa có' : formatDuration(dur)}</td>
                      <td className="px-3 py-3 text-right font-semibold whitespace-nowrap text-[#0b2a6b]">{r.cost_minor != null ? formatMoney(Number(r.cost_minor), 'VND') : 'Chưa có'}</td>
                      <td className="px-3 py-3"><StatusPill status={r.status} />{r.failed_steps ? <span className="ml-2 text-[12px] text-[#c0262d]">{r.failed_steps} bước lỗi</span> : null}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="py-10 text-center"><CheckCircle2 className="mx-auto mb-2 size-8 text-[#9aa8bf]" aria-hidden /><p className="text-[15px] text-muted">{u.status ? 'Không có lượt chạy ở trạng thái này.' : 'Workspace này chưa có lượt chạy agent nào.'}</p></div>
        )}
      </section>
      <p className="mt-3 text-[12.5px] text-muted">Trạng thái: {Object.values(RUN_STATUS).map((s) => s.label).join(' · ')}.</p>
    </div>
  );
}
