import { BRANDS, DEMO_VIDEOS, demoId, publicationId, SKILLS, STYLES, USERS } from './ids';
import type { SeedFn } from './types';

/**
 * Seed demo nhóm G6 (mọi dòng is_demo = true):
 * - Snapshot chỉ số cho bản đăng "published" của demo (nếu nhóm G5 đã tạo), nhiều mốc theo giờ sau đăng.
 * - Khoảng 40 tài nguyên đủ loại, không có tệp thật (storage trống, ghi chú Demo).
 * - 4 thử nghiệm ở các trạng thái, một thử nghiệm Chưa kết luận do thiếu mẫu.
 */
const H = 3_600_000;

type AssetSeed = [type: string, category: string, name: string, rights: 'unconfirmed' | 'allowed' | 'restricted' | 'expired', permitted: string[], expiresDays: number | null, tags: string[], brand: 'taki' | 'remin' | null];

const ASSETS: AssetSeed[] = [
  ['video', 'Video gốc', 'Nguyễn Tất Kiểm chia sẻ chiến lược video đa kênh (Demo)', 'allowed', ['tiktok', 'facebook'], 365, ['talking head', 'chiến lược'], 'taki'],
  ['video', 'Video gốc', 'Buổi coaching chủ doanh nghiệp, bản quay studio (Demo)', 'allowed', ['tiktok', 'facebook', 'youtube'], null, ['coaching'], 'taki'],
  ['video', 'Clip ngắn (Reels/TikTok)', 'Clip mở đầu hook câu hỏi 8 giây (Demo)', 'allowed', ['tiktok'], 180, ['hook', 'clip ngắn'], 'taki'],
  ['video', 'Clip ngắn (Reels/TikTok)', 'Thử ghi âm Remin Note trong phòng họp (Demo)', 'unconfirmed', [], null, ['remin', 'thử thực tế'], 'remin'],
  ['video', 'B-roll & stock', 'B-roll văn phòng làm việc nhóm (Demo)', 'restricted', ['facebook'], 120, ['b-roll', 'văn phòng'], null],
  ['video', 'B-roll & stock', 'B-roll tay gõ bàn phím cận cảnh (Demo)', 'expired', ['tiktok', 'facebook'], -10, ['b-roll'], null],
  ['video', 'Video gốc', 'Phỏng vấn khách hàng dùng biên bản họp tự động (Demo)', 'unconfirmed', [], null, ['khách hàng', 'remin'], 'remin'],
  ['image', 'Ảnh sản phẩm', 'Remin Note mặt trước nền trắng (Demo)', 'allowed', ['tiktok', 'facebook', 'instagram'], null, ['sản phẩm', 'remin'], 'remin'],
  ['image', 'Ảnh sản phẩm', 'Remin Note trên bàn họp (Demo)', 'allowed', ['tiktok', 'facebook'], 365, ['sản phẩm'], 'remin'],
  ['image', 'Ảnh bối cảnh', 'Setup studio tại văn phòng (Demo)', 'allowed', ['tiktok', 'facebook'], null, ['studio', 'bối cảnh'], 'taki'],
  ['image', 'Ảnh bối cảnh', 'Phòng học nhỏ ánh sáng ấm (Demo)', 'unconfirmed', [], null, ['bối cảnh'], 'taki'],
  ['image', 'Ảnh marketing', 'Banner khoá học AI cho chủ doanh nghiệp (Demo)', 'allowed', ['facebook'], 90, ['banner', 'khoá học'], 'taki'],
  ['image', 'Ảnh marketing', 'Ảnh mua từ kho stock, hạn chế kênh (Demo)', 'restricted', ['facebook'], 60, ['stock'], null],
  ['image', 'Ảnh marketing', 'Ảnh sự kiện tháng trước (Demo)', 'expired', [], -3, ['sự kiện'], 'taki'],
  ['audio', 'Nhạc nền', 'Nhạc nền năng động 2 phút 36 (Demo)', 'allowed', ['tiktok', 'facebook'], 365, ['nhạc nền', 'năng động'], null],
  ['audio', 'Nhạc nền', 'Nhạc nền nhẹ nhàng cho video hướng dẫn (Demo)', 'allowed', ['tiktok', 'facebook', 'youtube'], null, ['nhạc nền'], null],
  ['audio', 'Nhạc nền', 'Nhạc thịnh hành, chưa rõ bản quyền (Demo)', 'unconfirmed', [], null, ['xu hướng'], null],
  ['audio', 'Hiệu ứng âm thanh', 'Hiệu ứng chuyển cảnh whoosh (Demo)', 'allowed', ['tiktok', 'facebook'], null, ['hiệu ứng'], null],
  ['audio', 'Hiệu ứng âm thanh', 'Tiếng chuông thông báo (Demo)', 'allowed', ['tiktok'], null, ['hiệu ứng'], null],
  ['voice', 'Voice tài liệu', 'Giọng đọc nữ miền Bắc, bản thử (Demo)', 'allowed', ['tiktok', 'facebook'], null, ['giọng nữ'], null],
  ['voice', 'Voice tài liệu', 'Giọng người dẫn chương trình, chưa có văn bản đồng ý (Demo)', 'unconfirmed', [], null, ['giọng nam'], 'taki'],
  ['character', 'Creator / KOL', 'Người dẫn chính kênh TAKI (Demo)', 'allowed', ['tiktok', 'facebook'], null, ['người dẫn'], 'taki'],
  ['character', 'Nhân vật ảo (AI)', 'Trợ lý ảo "Mít" giải thích tính năng (Demo)', 'allowed', ['tiktok', 'facebook'], null, ['nhân vật AI'], 'remin'],
  ['character', 'Nhân vật ảo (AI)', 'Nhân vật trưởng phòng kinh doanh (Demo)', 'unconfirmed', [], null, ['nhân vật AI'], 'taki'],
  ['character', 'Diễn viên', 'Diễn viên quay cảnh văn phòng, hợp đồng 6 tháng (Demo)', 'restricted', ['facebook'], 150, ['diễn viên'], null],
  ['font', 'Font chữ', 'Inter (hỗ trợ tiếng Việt) (Demo)', 'allowed', ['tiktok', 'facebook', 'youtube', 'instagram'], null, ['font', 'tiếng Việt'], null],
  ['font', 'Font chữ', 'Montserrat đậm cho tiêu đề (Demo)', 'allowed', ['tiktok', 'facebook', 'youtube', 'instagram'], null, ['font'], 'taki'],
  ['font', 'Font chữ', 'Font trang trí chưa rõ giấy phép (Demo)', 'unconfirmed', [], null, ['font'], null],
  ['document', 'Brief & kịch bản', 'Brief chiến dịch video tháng này (Demo)', 'allowed', [], null, ['brief'], 'taki'],
  ['document', 'Brief & kịch bản', 'Kịch bản video review Remin Note (Demo)', 'allowed', [], null, ['kịch bản', 'remin'], 'remin'],
  ['document', 'Guideline thương hiệu', 'Quy chuẩn giọng văn TAKI Academy (Demo)', 'allowed', [], null, ['guideline'], 'taki'],
  ['document', 'Guideline thương hiệu', 'Quy chuẩn hình ảnh REMIN (Demo)', 'allowed', [], null, ['guideline'], 'remin'],
  ['document', 'Báo cáo & tham khảo', 'Báo cáo xu hướng video ngắn (tham khảo) (Demo)', 'unconfirmed', [], null, ['tham khảo'], null],
  ['document', 'Báo cáo & tham khảo', 'Tổng hợp câu hỏi thường gặp của khách (Demo)', 'allowed', [], null, ['khách hàng'], 'remin'],
  ['template', 'Template video', 'Template video review sản phẩm 9:16 (Demo)', 'allowed', ['tiktok', 'facebook'], null, ['template', 'review'], 'remin'],
  ['template', 'Template video', 'Template tin AI 45 giây (Demo)', 'allowed', ['tiktok', 'facebook'], null, ['template', 'tin tức'], 'taki'],
  ['template', 'Template thumbnail', 'Template thumbnail review sản phẩm (Demo)', 'expired', ['facebook'], -20, ['thumbnail'], 'remin'],
  ['template', 'Template thumbnail', 'Template thumbnail chữ lớn nền xanh (Demo)', 'allowed', ['tiktok', 'facebook'], null, ['thumbnail'], 'taki'],
  ['template', 'Template caption', 'Mẫu caption có CTA nhắn tin (Demo)', 'allowed', ['tiktok', 'facebook'], null, ['caption', 'CTA'], 'taki'],
  ['template', 'Template caption', 'Mẫu caption thử thực tế sản phẩm (Demo)', 'allowed', ['tiktok', 'facebook'], null, ['caption'], 'remin'],
];

export const seed: SeedFn = async (c, env) => {
  const ws = env.ws;
  const now = env.now.getTime();

  // 1. Snapshot chỉ số cho bản đăng đã xuất bản (G5 tạo publication trước G6)
  for (const v of DEMO_VIDEOS) {
    for (const [i, p] of (v.publications ?? []).entries()) {
      if (p.status !== 'published') continue;
      const r = await c.query(`select p.id, p.published_at, c.platform from publications p join channels c on c.id = p.channel_id where p.id = $1 and p.workspace_id = $2 and p.status = 'published'`, [publicationId(v.n, i), ws]);
      if (!r.rowCount || !r.rows[0].published_at) continue;
      const pub = new Date(r.rows[0].published_at).getTime();
      const platform = r.rows[0].platform as string;
      const peak = 18_000 + v.n * 1_700;
      for (const h of [1, 3, 6, 12, 24, 48, 72, 120, 168]) {
        const at = pub + h * H;
        if (at > now) break;
        const views = Math.round(peak * (1 - Math.exp(-h / 20)));
        const metrics: Record<string, number | null> = {
          views,
          likes: Math.round(views * 0.045),
          comments: Math.round(views * 0.004),
          shares: platform === 'facebook' ? null : Math.round(views * 0.006),
        };
        await c.query(
          `insert into metric_snapshots (workspace_id, publication_id, observed_at, published_at, metrics, source, collection_method, completeness, is_demo)
           values ($1,$2,$3,$4,$5,'demo','demo',$6,true)`,
          [ws, publicationId(v.n, i), new Date(at), new Date(pub), JSON.stringify(metrics), Object.values(metrics).filter((x) => x != null).length / 4],
        );
      }
    }
  }

  // 2. Tài nguyên (không có tệp thật)
  for (const [idx, [type, category, name, rights, permitted, expiresDays, tags, brand]] of ASSETS.entries()) {
    const brandId = brand ? BRANDS[brand] : null;
    const created = new Date(now - (ASSETS.length - idx) * 6 * H);
    await c.query(
      `insert into assets (id, workspace_id, brand_id, type, name, category, tags, source_note, owner_user_id, license_note, consent_reference, permitted_channels, rights_status, expires_at, status, is_demo, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'ready',true,$15,$15)`,
      [
        demoId('asset', idx + 1), ws, brandId, type, name, category, tags,
        'Demo: bản ghi mô phỏng, chưa có tệp thật',
        idx % 3 === 0 ? USERS.manager.id : USERS.operator.id,
        rights === 'allowed' ? 'Sử dụng thương mại, chỉnh sửa (Demo)' : rights === 'restricted' ? 'Chỉ dùng trên kênh được liệt kê (Demo)' : rights === 'expired' ? 'Giấy phép đã hết hạn (Demo)' : null,
        type === 'character' || type === 'voice' ? (rights === 'allowed' ? 'Văn bản đồng ý lưu tại hồ sơ nhân sự (Demo)' : null) : null,
        permitted, rights,
        expiresDays == null ? null : new Date(now + expiresDays * 24 * H),
        created,
      ],
    );
  }

  // 3. Thử nghiệm
  const skillOk = async (i: number) => ((await c.query(`select 1 from skills where id = $1 and workspace_id = $2`, [SKILLS[i], ws])).rowCount ? SKILLS[i] : null);
  const styleOk = async (i: number) => ((await c.query(`select 1 from styles where id = $1 and workspace_id = $2`, [STYLES[i], ws])).rowCount ? STYLES[i] : null);
  const hookSkill = await skillOk(1);
  const style0 = await styleOk(0);
  const style2 = await styleOk(2);
  const voiceSkill = await skillOk(3);
  const exps = [
    {
      id: demoId('exp', 1), code: 'EXP-001', status: 'inconclusive', target_type: hookSkill ? 'skill' : null, target_id: hookSkill,
      title: 'Hook câu hỏi so với hook khẳng định',
      observation: 'Hai video mở đầu bằng câu hỏi có lượt xem 24 giờ cao hơn video mở đầu bằng khẳng định (Demo).',
      hypothesis: 'Mở đầu bằng câu hỏi trực diện sẽ tăng lượt xem 24 giờ so với câu khẳng định',
      variable: 'Kiểu hook ở 3 giây đầu', metric: 'views', started: -9, budget: 2_000_000,
      conclusion: { verdict: 'insufficient_sample', reason: 'Thiếu mẫu: nhóm A có 2, nhóm B có 1 video đủ tuổi có dữ liệu (cần ít nhất 5 mỗi nhóm). Tiếp tục thu thập hoặc tăng cỡ mẫu.', groups: { control: { label: 'Hook khẳng định (A)', n: 2, mean: 21000, sd: 1800 }, treatment: { label: 'Hook câu hỏi (B)', n: 1, mean: 25500, sd: 0 } }, observational: true, method: 'Thử nghiệm quan sát (không ngẫu nhiên): so cohort cùng cửa sổ tuổi; không khẳng định nguyên nhân từ tương quan', min_sample: 5 },
    },
    {
      id: demoId('exp', 2), code: 'EXP-002', status: 'running', target_type: style0 ? 'style' : null, target_id: style0,
      title: 'Độ dài video 30 giây so với 45 giây',
      observation: 'Video dài hơn 40 giây trên TikTok có tỷ lệ bình luận thấp hơn (Demo).',
      hypothesis: 'Rút độ dài mục tiêu xuống 30 giây sẽ tăng bình luận sau 7 ngày',
      variable: 'Thời lượng mục tiêu (output.target_duration_s)', metric: 'comments', started: -3, budget: 3_000_000, conclusion: {},
    },
    {
      id: demoId('exp', 3), code: 'EXP-003', status: 'approved', target_type: style2 ? 'style' : null, target_id: style2,
      title: 'B-roll nhiều chữ so với ít chữ',
      observation: 'Người duyệt hay yêu cầu sửa vì chữ trên B-roll khó đọc (Demo).',
      hypothesis: 'Giảm chữ trên B-roll sẽ tăng tỷ lệ duyệt lần đầu',
      variable: 'Mật độ chữ trên B-roll', metric: 'first_pass_rate', started: null, budget: 1_000_000, conclusion: {},
    },
    {
      id: demoId('exp', 4), code: 'EXP-004', status: 'proposed', target_type: voiceSkill ? 'skill' : null, target_id: voiceSkill,
      title: 'Giọng thân thiện so với giọng chuyên gia',
      observation: 'Bình luận khen giọng gần gũi xuất hiện nhiều ở video REMIN (Demo).',
      hypothesis: 'Giọng thân thiện sẽ tăng chia sẻ sau 7 ngày',
      variable: 'Giọng đọc', metric: 'shares', started: null, budget: null, conclusion: {},
    },
  ];
  for (const e of exps) {
    const startedAt = e.started == null ? null : new Date(now + e.started * 24 * H).toISOString();
    const conclusion = { ...e.conclusion, ...(startedAt ? { started_at: startedAt } : {}), ...(e.status === 'inconclusive' ? { evaluated_at: new Date(now - 24 * H).toISOString() } : {}) };
    await c.query(
      `insert into experiments (id, workspace_id, title, observation, sample, hypothesis, variable, primary_metric, eval_window_hours, stop_conditions, design, reviewer_id, status, budget_minor, currency, conclusion, target_type, target_id, is_demo, created_by, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,true,$19,$20,$21)`,
      [
        e.id, ws, e.title, e.observation, JSON.stringify({ description: 'Dữ liệu mô phỏng (Demo)', size: null, data_refs: [] }), e.hypothesis, e.variable, e.metric,
        e.metric === 'comments' || e.metric === 'shares' ? 168 : 24,
        'Dừng khi vượt ngân sách thử hoặc có lỗi chất lượng chặn',
        JSON.stringify({ code: e.code, randomized: false, note: 'Thử nghiệm quan sát: nhóm không được phân ngẫu nhiên', control: { label: 'Nhóm A (hiện tại)', description: '', agent_ids: [], channel_ids: [] }, treatment: { label: 'Nhóm B (thay đổi)', description: '', agent_ids: [], channel_ids: [] } }),
        USERS.reviewer.id, e.status, e.budget, e.budget ? 'VND' : null, JSON.stringify(conclusion), e.target_type, e.target_id, env.ownerId,
        new Date(now - 12 * 24 * H), new Date(now - (e.status === 'proposed' ? 1 : 2) * 24 * H),
      ],
    );
  }
  await c.query(
    `insert into counters (workspace_id, key, value) values ($1, 'experiment', 4) on conflict (workspace_id, key) do update set value = greatest(counters.value, 4)`,
    [ws],
  );
};

/** Workspace thật không cần dữ liệu riêng của G6. */
export const seedMain: SeedFn = async () => {};
