import { totalsByCurrency, type LedgerEntry } from '../../budget';
import { DomainError } from '../../errors';
import { nextCounter, one, q, type Db } from '../db';

/**
 * Dịch vụ video dùng chung cho API và executor của Xưởng sản xuất (nhóm G4).
 */
export const STAGES = ['idea', 'script', 'assets', 'generating', 'editing', 'checking', 'awaiting_review', 'done'] as const;
export type Stage = (typeof STAGES)[number];

export const STAGE_LABELS: Record<string, string> = {
  idea: 'Ý tưởng',
  script: 'Kịch bản',
  assets: 'Tài nguyên',
  generating: 'Tạo video',
  editing: 'Dựng',
  checking: 'Kiểm tra',
  awaiting_review: 'Chờ duyệt',
  done: 'Hoàn tất',
};

/** Trạng thái thực thi lấy theo lần chạy mới nhất (tách khỏi giai đoạn sản xuất). */
export function deriveExecState(stored: string | null | undefined, latestRunStatus: string | null | undefined): 'idle' | 'running' | 'failed' | 'paused' {
  if (latestRunStatus === 'queued' || latestRunStatus === 'running' || latestRunStatus === 'cancel_requested') return 'running';
  if (latestRunStatus === 'failed') return stored === 'paused' ? 'paused' : 'failed';
  if (stored === 'running' && latestRunStatus && ['succeeded', 'canceled'].includes(latestRunStatus)) return 'idle';
  return (stored as any) ?? 'idle';
}

export function formatVideoCode(n: number) {
  return `TAKI-VD-${String(n).padStart(4, '0')}`;
}

export type NewVideo = {
  title: string;
  channel_id: string;
  agent_id?: string | null;
  opportunity_id?: string | null;
  task_id?: string | null;
  goal?: string | null;
  brief?: Record<string, unknown>;
  style_version_id?: string | null;
  stage?: Stage;
  created_by?: string | null;
  is_demo?: boolean;
  provenance?: Record<string, unknown>;
};

/** Tạo bản ghi video với mã tuần tự TAKI-VD-xxxx (bỏ qua mã đã dùng). */
export async function createVideoRecord(db: Db, ws: string, v: NewVideo): Promise<{ id: string; code: string }> {
  const ch = await one<{ brand_id: string }>(db, `select brand_id from channels where id = $1 and workspace_id = $2`, [v.channel_id, ws]);
  if (!ch) throw new DomainError('not_found', 'Kênh không tồn tại trong workspace');
  for (let i = 0; i < 50; i++) {
    const code = formatVideoCode(await nextCounter(db, ws, 'video'));
    const exists = await one(db, `select 1 from videos where workspace_id = $1 and code = $2`, [ws, code]);
    if (exists) continue;
    const r = await one<{ id: string }>(
      db,
      `insert into videos (workspace_id, code, title, goal, brand_id, channel_id, agent_id, opportunity_id, task_id, style_version_id, stage, brief, provenance, created_by, is_demo)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning id`,
      [ws, code, v.title, v.goal ?? null, ch.brand_id, v.channel_id, v.agent_id ?? null, v.opportunity_id ?? null, v.task_id ?? null, v.style_version_id ?? null, v.stage ?? 'idea', JSON.stringify(v.brief ?? {}), JSON.stringify(v.provenance ?? {}), v.created_by ?? null, v.is_demo ?? false],
    );
    return { id: r!.id, code };
  }
  throw new DomainError('conflict', 'Không cấp được mã video');
}

export async function setVideoProgress(db: Db, ws: string, videoId: string, p: { stage?: Stage; exec_state?: 'idle' | 'running' | 'failed' | 'paused' }) {
  const sets: string[] = [];
  const params: unknown[] = [videoId, ws];
  if (p.stage) {
    params.push(p.stage);
    sets.push(`stage = $${params.length}`);
  }
  if (p.exec_state) {
    params.push(p.exec_state);
    sets.push(`exec_state = $${params.length}`);
  }
  if (!sets.length) return;
  await q(db, `update videos set ${sets.join(', ')}, updated_at = now() where id = $1 and workspace_id = $2`, params);
}

/** Tổng chi phí của mọi lần chạy (kể cả mọi lần thử) gắn với video, theo từng loại tiền. */
export async function videoCostTotals(db: Db, ws: string, videoId: string) {
  const rows = await q<LedgerEntry & { is_estimate: boolean }>(
    db,
    `select l.id, l.entry_type, l.amount_minor, l.currency, l.reservation_id, l.is_estimate
       from cost_ledger l join runs r on r.id = l.run_id
      where l.workspace_id = $1 and r.video_id = $2`,
    [ws, videoId],
  );
  return { totals: Object.values(totalsByCurrency(rows)), has_estimate: rows.some((r) => r.entry_type === 'actual' && r.is_estimate) };
}

/** Lần chạy đang hoạt động của video (nếu có). */
export async function activeRunOf(db: Db, ws: string, videoId: string) {
  return one<{ id: string; status: string }>(db, `select id, status from runs where workspace_id = $1 and video_id = $2 and status in ('queued','running','cancel_requested') order by created_at desc limit 1`, [ws, videoId]);
}

/** Ước lượng thời lượng đọc tiếng Việt: khoảng 3 tiếng mỗi giây ở tốc độ 1,0. */
export function estimateSpeechMs(text: string, rate = 1): number {
  const words = (text ?? '').trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1500, Math.round((words / (3 * Math.max(0.5, rate))) * 1000) + 400);
}
