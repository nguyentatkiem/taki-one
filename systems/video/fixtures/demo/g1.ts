import { CHANNELS, CONNECTIONS, USERS } from './ids';
import type { SeedFn } from './types';

/**
 * Seed demo nhóm g1 (mọi dòng is_demo = true):
 * thông báo cho chủ sở hữu, sự cố mẫu, snapshot người theo dõi cấp kênh 14 ngày (collection_method 'demo').
 * Không gán agent cho kênh ở đây vì agent do nhóm g3 seed sau.
 */
export const seed: SeedFn = async (c, env) => {
  const ws = env.ws;
  const now = env.now.getTime();
  const at = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000);

  // Snapshot người theo dõi cấp kênh: số mô phỏng, tăng chậm theo ngày
  const base: Record<string, number> = { [CHANNELS.taki_tt]: 12400, [CHANNELS.taki_fb]: 8300, [CHANNELS.remin_tt]: 3100, [CHANNELS.remin_fb]: 1900 };
  const daily: Record<string, number> = { [CHANNELS.taki_tt]: 140, [CHANNELS.taki_fb]: 55, [CHANNELS.remin_tt]: 60, [CHANNELS.remin_fb]: 12 };
  for (const [channelId, start] of Object.entries(base)) {
    for (let d = 14; d >= 0; d--) {
      // kênh REMIN Facebook mất kết nối từ 2 ngày trước: không có snapshot mới
      if (channelId === CHANNELS.remin_fb && d < 2) continue;
      const followers = start + (14 - d) * daily[channelId] + ((d * 37) % 23);
      await c.query(
        `insert into metric_snapshots (workspace_id, channel_id, observed_at, metrics, source, collection_method, completeness, is_demo)
         values ($1,$2,$3,$4,'demo','demo',0.5,true)`,
        [ws, channelId, at(d * 24 + 2), JSON.stringify({ followers, views: null, likes: null, comments: null, shares: null })],
      );
    }
  }

  const exists = async (sql: string, p: unknown[]) => ((await c.query(sql, p)).rowCount ?? 0) > 0;
  const ownerOk = await exists(`select 1 from users where id = $1`, [env.ownerId]);
  const owner = ownerOk ? env.ownerId : null;

  // Sự cố mẫu
  await c.query(
    `insert into incidents (workspace_id, title, severity, status, source, owner_id, entity_type, entity_id, detail, is_demo, created_at, updated_at)
     values ($1,'Kết nối REMIN Facebook hết quyền','warning','open','Kiểm tra kết nối định kỳ (Demo)',$2,'connection',$3,$4,true,$5,$5)`,
    [ws, owner, CONNECTIONS.demo_mock_expired, JSON.stringify({ guidance: 'Cấp lại quyền tại nền tảng rồi bấm Kiểm tra', note: 'Dữ liệu demo' }), at(46)],
  );
  await c.query(
    `insert into incidents (workspace_id, title, severity, status, source, owner_id, detail, is_demo, created_at, updated_at)
     values ($1,'Tỉ lệ dựng video lỗi tăng trong 3 giờ','error','acknowledged','Giám sát hàng đợi (Demo)',$2,$3,true,$4,$4)`,
    [ws, USERS.operator.id, JSON.stringify({ scope: 'Xưởng sản xuất (dựng video)', suggestion: ['Kiểm tra kết nối dựng video', 'Tạm dừng agent nếu lỗi tiếp diễn'], note: 'Dữ liệu demo' }), at(5)],
  );
  await c.query(
    `insert into incidents (workspace_id, title, severity, status, source, owner_id, detail, is_demo, created_at, updated_at, resolved_at)
     values ($1,'Hàng đợi chậm do worker khởi động lại','info','resolved','Giám sát worker (Demo)',$2,$3,true,$4,$5,$5)`,
    [ws, owner, JSON.stringify({ note: 'Dữ liệu demo' }), at(72), at(70)],
  );

  // Thông báo cho chủ sở hữu, có người phụ trách và nút xử lý
  const notes: [string, string, string, string, number][] = [
    ['connection', 'warning', 'Kết nối REMIN Facebook cần cấp lại quyền', '/settings?tab=connections', 46],
    ['review_requested', 'info', 'Có video đang chờ bạn duyệt', '/approvals', 3],
    ['opportunity', 'info', 'Có cơ hội mới điểm ưu tiên cao', '/opportunities', 8],
    ['budget', 'warning', 'Ngân sách ngày đã dùng hơn 70%', '/settings?tab=budgets', 1],
  ];
  if (owner) {
    for (const [kind, severity, title, link, h] of notes) {
      await c.query(
        `insert into notifications (workspace_id, user_id, kind, severity, title, body, link, is_demo, created_at) values ($1,$2,$3,$4,$5,'Thông báo mô phỏng (Demo)',$6,true,$7)`,
        [ws, owner, kind, severity, title, link, at(h)],
      );
    }
  }
};

/** Workspace thật không cần dữ liệu riêng của nhóm g1. */
export const seedMain: SeedFn = async () => {};
