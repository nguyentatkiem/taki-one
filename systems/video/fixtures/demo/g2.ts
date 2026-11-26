import { BRANDS, CHANNELS, COMPETITORS, DEMO_VIDEOS, OPPS, REFS, demoId } from './ids';
import type { SeedFn } from './types';
import { scoreOpportunityById } from '../../packages/domain/src/services/groups/g2-radar';
import type { FitInput } from '@tva/domain';

/**
 * Seed demo nhóm G2: 10 đối thủ, 30 video tham chiếu nhiều snapshot, vài phân tích, 12 cơ hội.
 * Điểm cơ hội tính THẬT bằng công thức mục 07 trên snapshot đã seed. Mọi dòng is_demo = true,
 * collection_method 'demo', thời gian theo env.now.
 */
type Comp = { name: string; platform: 'tiktok' | 'facebook' | 'youtube' | 'instagram'; handle: string; niche: string; group: string; schedule: string; status: string; source_status: string; last_error?: string };

const COMPS: Comp[] = [
  { name: 'AI Văn Phòng (Demo)', platform: 'tiktok', handle: 'aivanphong.demo', niche: 'AI cho doanh nghiệp', group: 'Đào tạo AI', schedule: 'daily', status: 'active', source_status: 'ok' },
  { name: 'Chuyện Kinh Doanh Nhỏ (Demo)', platform: 'facebook', handle: 'chuyenkinhdoanhnho.demo', niche: 'Kinh doanh SME', group: 'Đào tạo AI', schedule: 'daily', status: 'active', source_status: 'ok' },
  { name: 'Creator Lab AI (Demo)', platform: 'tiktok', handle: 'creatorlab.demo', niche: 'Sáng tạo nội dung', group: 'Nội dung', schedule: 'every_6h', status: 'active', source_status: 'ok' },
  { name: 'Tin Nhanh Công Nghệ (Demo)', platform: 'youtube', handle: 'tinnhanhcongnghe.demo', niche: 'Tin AI', group: 'Nội dung', schedule: 'daily', status: 'active', source_status: 'ok' },
  { name: 'Ghi Âm Thông Minh (Demo)', platform: 'tiktok', handle: 'ghiamthongminh.demo', niche: 'Thiết bị ghi âm', group: 'REMIN', schedule: 'daily', status: 'active', source_status: 'ok' },
  { name: 'Họp Hiệu Quả (Demo)', platform: 'facebook', handle: 'hophieuqua.demo', niche: 'Quản trị cuộc họp', group: 'REMIN', schedule: 'weekly', status: 'active', source_status: 'ok' },
  { name: 'Bán Hàng Online 4.0 (Demo)', platform: 'tiktok', handle: 'banhangonline40.demo', niche: 'Bán hàng online', group: 'Đào tạo AI', schedule: 'daily', status: 'active', source_status: 'ok' },
  { name: 'Marketing Thực Chiến (Demo)', platform: 'facebook', handle: 'marketingthucchien.demo', niche: 'Marketing', group: 'Nội dung', schedule: 'daily', status: 'error', source_status: 'error', last_error: 'Mô phỏng: nguồn trả lỗi khi lấy dữ liệu (dữ liệu demo)' },
  { name: 'Review Công Cụ AI (Demo)', platform: 'youtube', handle: 'reviewcongcuai.demo', niche: 'Review công nghệ', group: 'Nội dung', schedule: 'manual', status: 'pending', source_status: 'unverified' },
  { name: 'Quản Trị Đội Nhóm (Demo)', platform: 'instagram', handle: 'quantridoinhom.demo', niche: 'Quản trị', group: 'Đào tạo AI', schedule: 'weekly', status: 'paused', source_status: 'ok' },
];

type Profile = 'normal' | 'viral' | 'single' | 'decrease' | 'private';
type Ref = { comp: number; title: string; topic: string; hoursAgo: number; total: number; profile: Profile; duration: number; rate?: number };

const REF_DATA: Ref[] = [
  // AI Văn Phòng: 8 video cùng nhóm tuổi 1 đến 3 ngày (đủ 5 video nền để tính điểm bùng nổ)
  { comp: 0, title: '3 việc CEO nên giao cho AI ngay tuần này', topic: 'AI cho doanh nghiệp', hoursAgo: 30, total: 0, profile: 'viral', rate: 2400, duration: 58 },
  { comp: 0, title: 'Prompt viết kịch bản bán hàng chỉ trong 1 phút', topic: 'AI cho doanh nghiệp', hoursAgo: 36, total: 0, profile: 'viral', rate: 1100, duration: 47 },
  { comp: 0, title: 'Thói quen buổi sáng của đội sales dùng AI', topic: 'Bán hàng', hoursAgo: 40, total: 26000, profile: 'normal', duration: 52 },
  { comp: 0, title: 'Đừng mua công cụ AI khi chưa có quy trình', topic: 'Quy trình', hoursAgo: 44, total: 31000, profile: 'normal', duration: 61 },
  { comp: 0, title: 'AI trả lời tin nhắn khách thay nhân viên trực page', topic: 'AI cho doanh nghiệp', hoursAgo: 48, total: 22000, profile: 'normal', duration: 39 },
  { comp: 0, title: '5 lỗi khi giao việc cho AI', topic: 'Quy trình', hoursAgo: 52, total: 35000, profile: 'normal', duration: 55 },
  { comp: 0, title: 'Dùng AI làm báo cáo tuần trong 10 phút', topic: 'AI cho doanh nghiệp', hoursAgo: 56, total: 28000, profile: 'normal', duration: 44 },
  { comp: 0, title: 'Chủ shop online nên học AI từ đâu', topic: 'Bán hàng', hoursAgo: 60, total: 24000, profile: 'normal', duration: 50 },
  // Chuyện Kinh Doanh Nhỏ: 7 video nhóm tuổi 3 đến 7 ngày
  { comp: 1, title: 'AI đang đổi cách chủ doanh nghiệp làm marketing', topic: 'Marketing', hoursAgo: 100, total: 0, profile: 'viral', rate: 260, duration: 72 },
  { comp: 1, title: 'Làm nội dung đều đặn khi không có đội marketing', topic: 'Marketing', hoursAgo: 110, total: 52000, profile: 'normal', duration: 80 },
  { comp: 1, title: 'Quy trình 5 bước đưa AI vào cửa hàng nhỏ', topic: 'Quy trình', hoursAgo: 118, total: 47000, profile: 'normal', duration: 95 },
  { comp: 1, title: 'Chi phí thật khi thuê ngoài làm video', topic: 'Marketing', hoursAgo: 126, total: 39000, profile: 'normal', duration: 66 },
  { comp: 1, title: 'Bán hàng qua livestream cho người mới', topic: 'Bán hàng', hoursAgo: 134, total: 44000, profile: 'normal', duration: 88 },
  { comp: 1, title: 'Tuyển nhân viên đầu tiên cho cửa hàng', topic: 'Quản trị', hoursAgo: 142, total: 36000, profile: 'normal', duration: 70 },
  { comp: 1, title: 'Đo hiệu quả bài đăng bằng 3 con số', topic: 'Marketing', hoursAgo: 150, total: 41000, profile: 'normal', duration: 64 },
  // Creator Lab
  { comp: 2, title: 'Lên kế hoạch nội dung 30 ngày cho TikTok doanh nghiệp', topic: 'Sáng tạo nội dung', hoursAgo: 20, total: 18000, profile: 'normal', duration: 49 },
  { comp: 2, title: 'Hook 3 giây đầu: 7 mẫu dễ áp dụng', topic: 'Sáng tạo nội dung', hoursAgo: 70, total: 26000, profile: 'normal', duration: 41 },
  { comp: 2, title: 'Quay video bằng điện thoại cho chủ shop', topic: 'Sáng tạo nội dung', hoursAgo: 200, total: 30000, profile: 'decrease', duration: 57 },
  // Tin Nhanh Công Nghệ
  { comp: 3, title: 'Tin AI tuần: 5 cập nhật chủ SME cần biết', topic: 'Tin AI', hoursAgo: 18, total: 15000, profile: 'normal', duration: 240 },
  { comp: 3, title: 'Công cụ mới tạo video tự động từ ảnh sản phẩm', topic: 'Tin AI', hoursAgo: 50, total: 21000, profile: 'normal', duration: 310 },
  { comp: 3, title: 'Tổng hợp tin AI tháng trước', topic: 'Tin AI', hoursAgo: 400, total: 17000, profile: 'private', duration: 600 },
  // Ghi Âm Thông Minh
  { comp: 4, title: 'Ghi âm cuộc họp xong, biên bản ra sau 5 phút', topic: 'Ghi âm AI', hoursAgo: 26, total: 12000, profile: 'normal', duration: 45 },
  { comp: 4, title: 'Ghi âm trong phòng họp ồn có nghe rõ không', topic: 'Ghi âm AI', hoursAgo: 90, total: 9000, profile: 'normal', duration: 53 },
  // Họp Hiệu Quả
  { comp: 5, title: 'Biên bản họp tự động ngay trên điện thoại', topic: 'Biên bản họp', hoursAgo: 8, total: 6000, profile: 'single', duration: 62 },
  { comp: 5, title: 'Họp 15 phút mỗi sáng: mẫu chương trình', topic: 'Quản trị cuộc họp', hoursAgo: 160, total: 14000, profile: 'normal', duration: 75 },
  // Bán Hàng Online 4.0
  { comp: 6, title: 'Công cụ tạo video tự động cho người bán hàng', topic: 'Bán hàng online', hoursAgo: 34, total: 20000, profile: 'normal', duration: 46 },
  { comp: 6, title: 'Xu hướng livestream bán hàng cuối năm', topic: 'Bán hàng online', hoursAgo: 300, total: 33000, profile: 'normal', duration: 59 },
  // Marketing Thực Chiến (nguồn lỗi)
  { comp: 7, title: 'Viết quảng cáo bằng AI mà không bị khoá tài khoản', topic: 'Marketing', hoursAgo: 72, total: 11000, profile: 'normal', duration: 68 },
  // Review Công Cụ AI (chờ xác thực, chỉ có một mốc nhập tay)
  { comp: 8, title: 'So sánh 4 công cụ ghi chú cuộc họp bằng AI', topic: 'Review công nghệ', hoursAgo: 60, total: 8000, profile: 'single', duration: 540 },
  // Quản Trị Đội Nhóm (tạm dừng)
  { comp: 9, title: 'Giao việc rõ ràng cho đội 5 người', topic: 'Quản trị', hoursAgo: 220, total: 9500, profile: 'normal', duration: 35 },
];

const H = 3_600_000;

function viewsAt(r: Ref, h: number): number {
  if (r.profile === 'viral') return Math.round((r.rate ?? 1000) * h + 300 * Math.sqrt(h));
  return Math.round(r.total * (1 - Math.exp(-h / 24)));
}

function urlFor(c: Comp, i: number): { url: string; ext: string } {
  const n = String(i + 1).padStart(4, '0');
  if (c.platform === 'tiktok') return { url: `https://www.tiktok.com/@${c.handle}/video/73000000000000${n}`, ext: `73000000000000${n}` };
  if (c.platform === 'youtube') return { url: `https://www.youtube.com/watch?v=demoYT${n}`, ext: `demoYT${n}` };
  if (c.platform === 'facebook') return { url: `https://www.facebook.com/${c.handle}/videos/1000000000${n}`, ext: `1000000000${n}` };
  return { url: `https://www.instagram.com/reel/demoIG${n}`, ext: `demoig${n}` };
}

function compUrl(c: Comp) {
  if (c.platform === 'tiktok') return `https://www.tiktok.com/@${c.handle}`;
  if (c.platform === 'youtube') return `https://www.youtube.com/@${c.handle}`;
  if (c.platform === 'facebook') return `https://www.facebook.com/${c.handle}`;
  return `https://www.instagram.com/${c.handle}`;
}

const TRANSCRIPTS: Record<number, { start_s: number; end_s: number; text: string }[]> = {
  0: [
    { start_s: 0, end_s: 4, text: 'Nếu bạn là chủ doanh nghiệp, đây là 3 việc nên giao cho AI ngay tuần này.' },
    { start_s: 4, end_s: 18, text: 'Việc thứ nhất: soạn trả lời tin nhắn khách theo mẫu đã duyệt.' },
    { start_s: 18, end_s: 34, text: 'Việc thứ hai: tóm tắt cuộc họp và giao việc cho từng người.' },
    { start_s: 34, end_s: 50, text: 'Việc thứ ba: làm báo cáo tuần từ số liệu bán hàng.' },
    { start_s: 50, end_s: 58, text: 'Lưu video này lại và thử từng việc trong 7 ngày.' },
  ],
  1: [
    { start_s: 0, end_s: 3, text: 'Một phút, một kịch bản bán hàng, không cần thuê người viết.' },
    { start_s: 3, end_s: 25, text: 'Bạn đưa cho AI sản phẩm, khách hàng và lời hứa chính.' },
    { start_s: 25, end_s: 47, text: 'Rồi yêu cầu ba phiên bản hook để thử.' },
  ],
};

export const seed: SeedFn = async (c, env) => {
  const ws = env.ws;
  const now = env.now.getTime();
  const db = c as any;

  for (const [i, comp] of COMPS.entries()) {
    const url = compUrl(comp);
    const lastCollected = comp.status === 'pending' ? null : comp.status === 'error' ? new Date(now - 26 * H) : new Date(now - 15 * 60_000);
    await c.query(
      `insert into competitors (id, workspace_id, platform, url, normalized_url, external_id, handle, name, niche, group_name, tags, schedule, status, source_status, last_collected_at, last_error, is_demo, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,true,$17)`,
      [
        COMPETITORS[i], ws, comp.platform, url, url.replace('://www.', '://').toLowerCase(), comp.source_status === 'ok' ? `@${comp.handle}` : null, `@${comp.handle}`, comp.name, comp.niche, comp.group,
        [comp.group === 'REMIN' ? 'REMIN' : 'TAKI', 'Demo'], comp.schedule, comp.status, comp.source_status, lastCollected, comp.last_error ?? null, new Date(now - (20 + i) * 24 * H),
      ],
    );
  }

  for (const [i, r] of REF_DATA.entries()) {
    const comp = COMPS[r.comp];
    const { url, ext } = urlFor(comp, i);
    const published = new Date(now - r.hoursAgo * H);
    await c.query(
      `insert into reference_videos (id, workspace_id, competitor_id, platform, external_id, url, title, published_at, duration_s, language, topic, source, availability, transcript, saved, is_demo, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'vi',$10,'demo',$11,$12,$13,true,$14)`,
      [REFS[i], ws, COMPETITORS[r.comp], comp.platform, ext, url, r.title, published, r.duration, r.topic, r.profile === 'private' ? 'private' : 'available', TRANSCRIPTS[i] ? JSON.stringify(TRANSCRIPTS[i]) : null, i < 3, published],
    );
    // Snapshot: mỗi 6 giờ từ 1 giờ sau khi đăng tới 15 phút trước (lấy tối đa 14 ngày gần nhất)
    const lastAge = r.hoursAgo - 0.25;
    const points: number[] = [];
    if (r.profile === 'single') points.push(lastAge);
    else {
      for (let h = Math.max(1, lastAge - 14 * 24); h < lastAge - 0.5; h += 6) points.push(h);
      points.push(lastAge);
    }
    for (const [k, h] of points.entries()) {
      let views = viewsAt(r, h);
      if (r.profile === 'decrease' && k === points.length - 1) views = Math.round(viewsAt(r, points[k - 1]) * 0.96); // nguồn điều chỉnh giảm số đếm
      const isPrivateLast = r.profile === 'private' && k === points.length - 1;
      const metrics = isPrivateLast
        ? { views: null, likes: null, comments: null, shares: null }
        : { views, likes: Math.round(views * 0.045), comments: Math.round(views * 0.004), shares: comp.platform === 'tiktok' ? null : Math.round(views * 0.006) };
      await c.query(
        `insert into metric_snapshots (workspace_id, reference_video_id, observed_at, published_at, metrics, source, collection_method, completeness, error_code, is_demo)
         values ($1,$2,$3,$4,$5,'demo','demo',$6,$7,true)`,
        [ws, REFS[i], new Date(published.getTime() + h * H), published, JSON.stringify(metrics), isPrivateLast ? 0 : metrics.shares == null ? 0.75 : 1, isPrivateLast ? 'video_private' : null],
      );
    }
  }

  // Phân tích mẫu (gắn nhãn mô phỏng) và một bản người dùng xác nhận
  const analyses: [number, string, number, string, string, boolean][] = [
    [0, 'hook', 1, 'mock', 'Mô phỏng (Demo/Test)', false],
    [0, 'structure', 1, 'mock', 'Mô phỏng (Demo/Test)', false],
    [1, 'hook', 1, 'mock', 'Mô phỏng (Demo/Test)', false],
    [1, 'hook', 2, 'human', env.ownerId, true],
  ];
  for (const [refIdx, kind, version, performer, by, confirmed] of analyses) {
    const tr = TRANSCRIPTS[refIdx] ?? [];
    const content = {
      summary:
        performer === 'human'
          ? 'Hook nói thẳng lợi ích "một phút, một kịch bản", nhắm đúng chủ shop không có người viết. Dùng làm mẫu cho skill viết hook.'
          : `[Mô phỏng] Phân tích ${kind === 'hook' ? 'hook mở đầu' : 'cấu trúc kể chuyện'} mẫu để thử giao diện, không phải phân tích thật.`,
      items: (kind === 'hook' ? tr.slice(0, 1) : tr).map((t, k) => ({ start_s: t.start_s, end_s: t.end_s, label: kind === 'hook' ? 'Hook mở đầu' : ['Mở bài', 'Ý 1', 'Ý 2', 'Ý 3', 'CTA'][k] ?? `Đoạn ${k + 1}`, text: t.text })),
      mock: performer === 'mock',
    };
    await c.query(
      `insert into reference_analyses (workspace_id, reference_video_id, kind, status, content, performer_type, performed_by, version, confirmed, confirmed_by, is_demo, created_at)
       values ($1,$2,$3,'succeeded',$4,$5,$6,$7,$8,$9,true,$10)`,
      [ws, REFS[refIdx], kind, JSON.stringify(content), performer, by, version, confirmed, confirmed ? env.ownerId : null, new Date(now - (10 - version) * H)],
    );
  }

  // 12 cơ hội; cơ hội 0–7 đã giao (khớp DEMO_VIDEOS.opportunity)
  type Opp = { ref: number; extra?: number[]; title: string; topic: string; brand: 'taki' | 'remin'; status: string; windowDays: number; fit: FitInput; angle: string; points: string[] };
  const fit = (a: number, t: number, g: number, why: string): FitInput => ({
    audience: { score: a, reason: a >= 80 ? 'Đúng chủ doanh nghiệp SME' : 'Khách hàng gần, cần điều chỉnh góc tiếp cận' },
    topic: { score: t, reason: why },
    goal: { score: g, reason: g >= 80 ? 'Phục vụ mục tiêu thu lead của kênh' : 'Phục vụ nhận biết, chưa gắn chuyển đổi' },
  });
  const OPP_DATA: Opp[] = [
    { ref: 0, extra: [3], title: '3 việc chủ doanh nghiệp nên giao cho AI trước tiên', topic: 'AI cho doanh nghiệp', brand: 'taki', status: 'assigned', windowDays: 3, fit: fit(90, 92, 85, 'Trùng chủ đề trụ cột "AI cho doanh nghiệp"'), angle: 'Nêu 3 việc cụ thể, mỗi việc kèm ví dụ ở cửa hàng nhỏ', points: ['Trả lời tin nhắn theo mẫu', 'Tóm tắt cuộc họp', 'Báo cáo tuần'] },
    { ref: 21, title: 'Ghi âm cuộc họp xong, biên bản tự ra trong 5 phút', topic: 'Ghi âm AI', brand: 'remin', status: 'assigned', windowDays: 4, fit: fit(85, 90, 80, 'Đúng sản phẩm ghi âm AI'), angle: 'Thử thực tế một cuộc họp 15 phút', points: ['Ghi âm', 'Xuất biên bản', 'Chia sẻ cho đội'] },
    { ref: 18, title: 'Tin AI tuần này: 5 điều chủ SME cần biết', topic: 'Tin AI', brand: 'taki', status: 'assigned', windowDays: 1, fit: fit(80, 75, 60, 'Gần chủ đề "AI cho doanh nghiệp"'), angle: 'Chọn 5 tin có ảnh hưởng tới cửa hàng nhỏ', points: ['Chỉ dùng tin có nguồn', 'Mỗi tin một câu tác động'] },
    { ref: 2, title: '3 thói quen giúp đội sales làm việc hiệu suất gấp đôi', topic: 'Bán hàng', brand: 'taki', status: 'assigned', windowDays: 5, fit: fit(82, 78, 80, 'Trùng chủ đề "Bán hàng"'), angle: 'Thói quen kèm công cụ AI hỗ trợ', points: ['Chuẩn bị cuộc gọi', 'Ghi chú sau gặp khách', 'Theo dõi lead'] },
    { ref: 8, title: 'AI đang thay đổi cách chủ doanh nghiệp làm marketing thế nào', topic: 'Marketing', brand: 'taki', status: 'assigned', windowDays: 2, fit: fit(88, 85, 82, 'Trùng chủ đề "Marketing"'), angle: 'So sánh trước và sau khi dùng AI', points: ['Lên ý tưởng', 'Viết nội dung', 'Đo hiệu quả'] },
    { ref: 9, title: '3 cách tạo nội dung video đều đặn cho doanh nghiệp', topic: 'Marketing', brand: 'taki', status: 'assigned', windowDays: 6, fit: fit(86, 84, 78, 'Trùng chủ đề "Marketing"'), angle: 'Quy trình, skill, AI', points: ['Quy trình', 'Tái sử dụng', 'AI tăng tốc'] },
    { ref: 15, title: 'Chiến lược nội dung 30 ngày cho kênh TikTok doanh nghiệp', topic: 'Sáng tạo nội dung', brand: 'taki', status: 'assigned', windowDays: 5, fit: fit(84, 80, 75, 'Gần chủ đề "Marketing"'), angle: 'Lịch 30 ngày chia 3 nhóm phễu', points: ['Nhận biết', 'Nuôi dưỡng', 'Chuyển đổi'] },
    { ref: 25, title: 'Tin AI: công cụ mới tạo video tự động cho người bán hàng', topic: 'Bán hàng online', brand: 'taki', status: 'assigned', windowDays: 2, fit: fit(78, 76, 70, 'Gần chủ đề "Bán hàng"'), angle: 'Thử công cụ trên một sản phẩm thật', points: ['Đầu vào', 'Kết quả', 'Giới hạn'] },
    { ref: 1, title: 'Prompt mẫu viết kịch bản bán hàng cho shop online', topic: 'AI cho doanh nghiệp', brand: 'taki', status: 'new', windowDays: 4, fit: fit(88, 86, 84, 'Trùng chủ đề trụ cột "AI cho doanh nghiệp"'), angle: 'Một prompt, ba hook để thử', points: ['Thông tin sản phẩm', 'Khách hàng', 'Ba hook'] },
    { ref: 23, title: 'Biên bản họp tự động ngay trên điện thoại', topic: 'Biên bản họp', brand: 'remin', status: 'evaluating', windowDays: 5, fit: fit(80, 88, 75, 'Đúng sản phẩm ghi âm AI'), angle: 'Quay màn hình thao tác thật', points: ['Bấm ghi', 'Chọn mẫu biên bản', 'Gửi'] },
    { ref: 10, title: 'Quy trình 5 bước ứng dụng AI cho cửa hàng nhỏ', topic: 'Quy trình', brand: 'taki', status: 'selected', windowDays: 7, fit: fit(86, 82, 80, 'Trùng chủ đề "Quy trình"'), angle: 'Mỗi bước một ví dụ cửa hàng', points: ['Chọn việc', 'Viết mẫu', 'Thử', 'Đo', 'Nhân rộng'] },
    { ref: 26, title: 'Xu hướng livestream bán hàng cuối năm', topic: 'Bán hàng online', brand: 'taki', status: 'expired', windowDays: -1, fit: fit(70, 65, 60, 'Liên quan một phần tới "Bán hàng"'), angle: 'Chuẩn bị kịch bản livestream mùa cao điểm', points: ['Chuẩn bị', 'Kịch bản', 'Chốt đơn'] },
  ];

  for (const [i, o] of OPP_DATA.entries()) {
    const windowEnd = new Date(now + o.windowDays * 24 * H);
    await c.query(
      `insert into opportunities (id, workspace_id, title, topic, brand_id, reference_ids, brief, window_start, window_end, window_source, status, is_demo, created_by, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'system','new',true,$10,$11)`,
      [OPPS[i], ws, o.title, o.topic, BRANDS[o.brand], [REFS[o.ref], ...(o.extra ?? []).map((k) => REFS[k])], JSON.stringify({ title: o.title, angle: o.angle, key_points: o.points, cta: o.brand === 'remin' ? 'Xem thử bản ghi mẫu' : 'Nhắn tin để nhận tài liệu' }), new Date(now - 6 * H), windowEnd, env.ownerId, new Date(now - (12 - i) * H)],
    );
    await scoreOpportunityById(db, ws, OPPS[i], { fit: o.fit, now: env.now });
    await c.query(`update opportunities set status = $2 where id = $1`, [OPPS[i], o.status]);

    if (o.status === 'assigned') {
      const video = DEMO_VIDEOS.find((v) => v.opportunity === i);
      const channelId = video ? CHANNELS[video.channel] : CHANNELS.taki_tt;
      const taskStatus = !video || video.stage === 'idea' ? 'draft' : ['awaiting_review', 'done'].includes(video.stage) ? 'completed' : 'running';
      const scored = (await c.query(`select scores, confidence, algorithm_version, scored_at, brief from opportunities where id = $1`, [OPPS[i]])).rows[0];
      const snapshot = {
        opportunity: { id: OPPS[i], title: o.title, topic: o.topic, brand_id: BRANDS[o.brand] },
        brief: scored.brief,
        scores: { burst: scored.scores.burst, fit: scored.scores.fit, timeliness: scored.scores.timeliness, priority: scored.scores.priority, confidence: scored.confidence, algorithm_version: scored.algorithm_version, scored_at: scored.scored_at },
        references: [{ id: REFS[o.ref], title: REF_DATA[o.ref].title }],
        channels: [{ id: channelId }],
        agent: null,
        intended_agent_key: video?.agent ?? null, // agent demo do nhóm G3 seed sau; G4 gắn agent_id khi seed video
        assigned_at: new Date(now - (10 - i) * H).toISOString(),
        assigned_by: env.ownerId,
        demo: true,
      };
      await c.query(
        `insert into tasks (id, workspace_id, opportunity_id, agent_id, title, brief_snapshot, channel_ids, variants, budget_minor, currency, status, idempotency_key, created_by, is_demo, created_at)
         values ($1,$2,$3,null,$4,$5,$6,1,200000,'VND',$7,$8,$9,true,$10)`,
        [demoId('task', i + 1), ws, OPPS[i], o.title, JSON.stringify(snapshot), [channelId], taskStatus, `demo-assign-${i + 1}`, env.ownerId, new Date(now - (10 - i) * H)],
      );
    }
  }
};

/** Workspace thật: không seed dữ liệu thị trường (chỉ thu thập khi có kết nối đã xác minh). */
export const seedMain: SeedFn = async () => {};
