/**
 * ID cố định cho dữ liệu DEMO (đặc tả mục 21). Mọi bản ghi demo mang is_demo = true và nhãn "Demo".
 * Các nhóm seed dùng chung bảng này để liên kết khớp nhau.
 */
const KIND: Record<string, string> = {
  ws: '0001', user: '0002', brand: '0003', channel: '0004', conn: '0005', agent: '0006', acv: '0007',
  skill: '0008', sver: '0009', style: '000a', styv: '000b', comp: '000c', ref: '000d', opp: '000e',
  task: '000f', run: '0010', video: '0011', vver: '0012', appr: '0013', pub: '0014', asset: '0015',
  aver: '0016', exp: '0017', wf: '0018', budget: '0019', policy: '001a', scene: '001b', srev: '001c', script: '001d',
};

export function demoId(kind: keyof typeof KIND | string, n: number): string {
  const k = KIND[kind];
  if (!k) throw new Error(`Không có mã loại ${kind}`);
  return `d0000000-${k}-4000-8000-${String(n).padStart(12, '0')}`;
}

export const WS_DEMO = demoId('ws', 1);
export const WS_MAIN_NAME = 'TAKI';
export const WS_DEMO_NAME = 'TAKI (Demo)';

export const USERS = {
  owner: { id: demoId('user', 1), name: 'Nguyễn Tất Kiểm', role: 'owner' as const },
  manager: { id: demoId('user', 2), name: 'Lê Minh Quân (Demo)', email: 'quan.demo@taki-video-agent.local', role: 'manager' as const },
  operator: { id: demoId('user', 3), name: 'Phạm Ngọc Linh (Demo)', email: 'linh.demo@taki-video-agent.local', role: 'operator' as const },
  reviewer: { id: demoId('user', 4), name: 'Trần Thu Hà (Demo)', email: 'ha.demo@taki-video-agent.local', role: 'reviewer' as const },
  viewer: { id: demoId('user', 5), name: 'Vũ Anh Dũng (Demo)', email: 'dung.demo@taki-video-agent.local', role: 'viewer' as const },
};

export const BRANDS = {
  taki: demoId('brand', 1),
  remin: demoId('brand', 2),
};

export const CHANNELS = {
  taki_tt: demoId('channel', 1),
  taki_fb: demoId('channel', 2),
  remin_tt: demoId('channel', 3),
  remin_fb: demoId('channel', 4),
};
export type ChannelKey = keyof typeof CHANNELS;

export const CONNECTIONS = {
  demo_mock: demoId('conn', 1),     // Mô phỏng: mọi capability, chỉ cho demo
  demo_manual: demoId('conn', 2),   // Thủ công
  demo_tiktok: demoId('conn', 3),   // TikTok chưa xác minh
  demo_facebook: demoId('conn', 4), // Facebook chưa xác minh
  demo_mock_expired: demoId('conn', 5), // Mô phỏng hết hạn quyền (AT07)
};

/** Workspace thật khởi tạo sẵn (không phải demo) */
export const WS_MAIN = '10000000-0000-4000-8000-000000000001';

export const AGENTS = {
  talking_head: demoId('agent', 1),
  news_short: demoId('agent', 2),
  short_film: demoId('agent', 3),
  product_review: demoId('agent', 4),
  tutorial: demoId('agent', 5),
};
export type AgentKey = keyof typeof AGENTS;
export const AGENT_CONFIG_V1 = (k: AgentKey) => demoId('acv', Object.keys(AGENTS).indexOf(k) + 1);

/** 8 skill demo (S09) */
export const SKILLS = Array.from({ length: 8 }, (_, i) => demoId('skill', i + 1));
export const SKILL_VERSION = (skillIdx: number, v: number) => demoId('sver', (skillIdx + 1) * 10 + v);

/** 4 phong cách demo (S11) */
export const STYLES = Array.from({ length: 4 }, (_, i) => demoId('style', i + 1));
export const STYLE_VERSION = (styleIdx: number, v: number) => demoId('styv', (styleIdx + 1) * 10 + v);

export const COMPETITORS = Array.from({ length: 10 }, (_, i) => demoId('comp', i + 1));
export const REFS = Array.from({ length: 30 }, (_, i) => demoId('ref', i + 1));
export const OPPS = Array.from({ length: 12 }, (_, i) => demoId('opp', i + 1));

export type DemoVideo = {
  n: number;
  title: string;
  channel: ChannelKey;
  agent: AgentKey;
  stage: 'idea' | 'script' | 'assets' | 'generating' | 'editing' | 'checking' | 'awaiting_review' | 'done';
  exec_state: 'idle' | 'running' | 'failed' | 'paused';
  /** trạng thái từng phiên bản theo thứ tự v1, v2...; bản cuối là bản hiện hành */
  versions: ('draft' | 'rendering' | 'checking' | 'review_required' | 'approved' | 'failed' | 'changes_requested' | 'rejected')[];
  opportunity?: number; // chỉ số OPPS
  /** bản đăng demo gắn phiên bản (chỉ số trong versions) */
  publications?: { version: number; status: 'scheduled' | 'published' | 'blocked' | 'failed' | 'unknown'; channel?: ChannelKey; note?: string }[];
};

export const DEMO_VIDEOS: DemoVideo[] = [
  { n: 1, title: '3 việc chủ doanh nghiệp nên giao cho AI trước tiên', channel: 'taki_tt', agent: 'talking_head', stage: 'idea', exec_state: 'idle', versions: [], opportunity: 0 },
  { n: 2, title: 'Ghi âm cuộc họp xong, biên bản tự ra trong 5 phút', channel: 'remin_tt', agent: 'product_review', stage: 'idea', exec_state: 'idle', versions: [], opportunity: 1 },
  { n: 3, title: 'Prompt mẫu viết kịch bản bán hàng cho shop online', channel: 'taki_fb', agent: 'tutorial', stage: 'script', exec_state: 'running', versions: [] },
  { n: 4, title: 'Tin AI tuần này: 5 điều chủ SME cần biết', channel: 'taki_tt', agent: 'news_short', stage: 'script', exec_state: 'idle', versions: [], opportunity: 2 },
  { n: 5, title: 'So sánh ghi chép tay và ghi âm AI trong buổi tư vấn khách', channel: 'remin_fb', agent: 'product_review', stage: 'assets', exec_state: 'idle', versions: [] },
  { n: 6, title: 'Câu chuyện: một ngày của trưởng phòng kinh doanh có trợ lý AI', channel: 'taki_fb', agent: 'short_film', stage: 'generating', exec_state: 'running', versions: [] },
  { n: 7, title: 'Hướng dẫn xuất biên bản họp ra Word chỉ một chạm', channel: 'remin_tt', agent: 'tutorial', stage: 'generating', exec_state: 'failed', versions: [] },
  { n: 8, title: 'Sai lầm khi giao việc cho AI mà không có quy trình', channel: 'taki_tt', agent: 'talking_head', stage: 'editing', exec_state: 'running', versions: ['rendering'] },
  { n: 9, title: 'Ghi âm phỏng vấn khách hàng: giữ lại từng chữ khách nói', channel: 'remin_fb', agent: 'product_review', stage: 'checking', exec_state: 'running', versions: ['checking'] },
  { n: 10, title: '3 thói quen giúp đội sales làm việc hiệu suất gấp đôi', channel: 'taki_tt', agent: 'talking_head', stage: 'awaiting_review', exec_state: 'idle', versions: ['review_required'], opportunity: 3 },
  { n: 11, title: 'AI đang thay đổi cách chủ doanh nghiệp làm marketing thế nào', channel: 'taki_fb', agent: 'news_short', stage: 'awaiting_review', exec_state: 'idle', versions: ['changes_requested', 'review_required'], opportunity: 4 },
  { n: 12, title: 'Quy trình sản xuất video chuẩn cho doanh nghiệp nhỏ', channel: 'taki_tt', agent: 'tutorial', stage: 'awaiting_review', exec_state: 'idle', versions: ['approved', 'review_required'], publications: [{ version: 0, status: 'blocked', note: 'version_superseded' }] },
  { n: 13, title: 'Remin Note ghi âm trong phòng họp ồn: thử thực tế', channel: 'remin_tt', agent: 'product_review', stage: 'awaiting_review', exec_state: 'idle', versions: ['review_required'] },
  { n: 14, title: '3 cách tạo nội dung video đều đặn cho doanh nghiệp', channel: 'taki_tt', agent: 'talking_head', stage: 'done', exec_state: 'idle', versions: ['changes_requested', 'review_required', 'approved'], opportunity: 5, publications: [{ version: 2, status: 'published' }] },
  { n: 15, title: 'Định vị thương hiệu cá nhân cho chủ doanh nghiệp trên mạng xã hội', channel: 'taki_fb', agent: 'talking_head', stage: 'done', exec_state: 'idle', versions: ['approved'], publications: [{ version: 0, status: 'published', note: 'manual' }] },
  { n: 16, title: 'Mẹo đặt câu hỏi để AI tóm tắt cuộc họp đúng ý', channel: 'remin_tt', agent: 'tutorial', stage: 'done', exec_state: 'idle', versions: ['approved'], publications: [{ version: 0, status: 'scheduled' }] },
  { n: 17, title: 'Chiến lược nội dung 30 ngày cho kênh TikTok doanh nghiệp', channel: 'taki_tt', agent: 'talking_head', stage: 'done', exec_state: 'idle', versions: ['approved'], opportunity: 6, publications: [{ version: 0, status: 'scheduled' }] },
  { n: 18, title: 'Tin AI: công cụ mới tạo video tự động cho người bán hàng', channel: 'taki_fb', agent: 'news_short', stage: 'done', exec_state: 'idle', versions: ['approved'], opportunity: 7, publications: [{ version: 0, status: 'failed' }] },
  { n: 19, title: 'Remin và bài toán lưu trữ tri thức trong doanh nghiệp', channel: 'remin_tt', agent: 'talking_head', stage: 'done', exec_state: 'idle', versions: ['approved'], publications: [{ version: 0, status: 'unknown' }] },
  { n: 20, title: 'Biên bản họp tự động: trước và sau khi dùng Remin', channel: 'remin_fb', agent: 'product_review', stage: 'done', exec_state: 'idle', versions: ['approved'], publications: [{ version: 0, status: 'blocked', note: 'channel_disconnected' }] },
];

export const videoId = (n: number) => demoId('video', n);
export const versionId = (n: number, idx: number) => demoId('vver', n * 10 + idx + 1);
export const publicationId = (n: number, i: number) => demoId('pub', n * 10 + i + 1);
export const videoCode = (n: number) => `TAKI-VD-${String(700 + n).padStart(4, '0')}`;
