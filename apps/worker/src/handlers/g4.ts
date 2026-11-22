/**
 * Worker nhóm G4: đồng bộ trạng thái thực thi của video theo lần chạy mới nhất
 * (lỗi, huỷ, xong) để thẻ kanban và hồ sơ video phản ánh đúng tiến độ trên server.
 */
import { q } from '@tva/domain';
import { registerTicker } from '../registry';

registerTicker({
  name: 'g4-video-exec-sync',
  everyMs: 10_000,
  run: async ({ pool }) => {
    await q(
      pool,
      `update videos v set exec_state = x.next, updated_at = now()
         from (
           select v2.id,
             case lr.status
               when 'failed' then 'failed'
               when 'canceled' then 'idle'
               when 'succeeded' then 'idle'
               else 'running' end as next
           from videos v2
           join lateral (select r.status from runs r where r.video_id = v2.id order by r.created_at desc limit 1) lr on true
          where v2.archived_at is null and v2.exec_state in ('running','idle','failed')
         ) x
        where v.id = x.id and v.exec_state <> x.next and v.exec_state <> 'paused'`,
    );
  },
});

export {};
