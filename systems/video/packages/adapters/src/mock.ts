import { createHash } from 'node:crypto';
import { CAPABILITIES, type Capability } from '@tva/contracts';
import { AdapterError, type Adapter, type AdapterContext, type AdapterResult } from './contract';

/**
 * Adapter MOCK: chỉ dùng cho demo và kiểm thử, tách hoàn toàn khỏi chế độ thật.
 * Mọi đầu ra mang cờ mock = true. Hành vi lỗi điều khiển được qua mockControl để kiểm thử AT05, AT06, AT07.
 */
export type MockBehavior = 'ok' | 'timeout' | 'fail' | 'auth' | 'rate_limit' | 'processing';

export const mockControl: {
  behavior: Partial<Record<Capability, MockBehavior>>;
  /** Bước lỗi theo khoá (ví dụ "scene:3") để thử AT11 */
  failKeys: Set<string>;
  /** Các lệnh đăng đã nhận theo idempotency key: mô phỏng phía nền tảng để đối soát */
  publishedByKey: Map<string, { external_post_id: string; at: string }>;
  calls: { cap: Capability; key?: string; at: number }[];
  costPerCall: Partial<Record<Capability, number>>;
  reset(): void;
} = {
  behavior: {},
  failKeys: new Set(),
  publishedByKey: new Map(),
  calls: [],
  costPerCall: { generate_text: 500, tts: 1000, render: 2000, generate_image: 3000, generate_video: 20000 },
  reset() {
    this.behavior = {};
    this.failKeys = new Set();
    this.publishedByKey = new Map();
    this.calls = [];
  },
};

const rid = (s: string) => 'mock_' + createHash('sha1').update(s + Date.now() + Math.random()).digest('hex').slice(0, 12);

export const mockAdapter: Adapter = {
  id: 'mock',
  label: 'Mô phỏng (Demo/Test)',
  is_mock: true,
  declared: CAPABILITIES,
  async test() {
    return Object.fromEntries(CAPABILITIES.map((c) => [c, { supported: true, verified: true, message: 'Mô phỏng: không phải kết nối thật' }]));
  },
  estimate(cap) {
    return { amount_minor: mockControl.costPerCall[cap] ?? 0, currency: 'VND', basis: 'Giá mô phỏng cố định' };
  },
  async invoke(cap: Capability, input: any, ctx: AdapterContext): Promise<AdapterResult> {
    const key = input?.step_key ?? input?.idempotency_key;
    mockControl.calls.push({ cap, key, at: Date.now() });
    if (key && mockControl.failKeys.has(String(key))) throw new AdapterError('provider', `Mô phỏng lỗi tại ${key}`);
    const behavior = mockControl.behavior[cap] ?? 'ok';
    if (behavior === 'timeout') throw new AdapterError('timeout', 'Mô phỏng: hết thời gian chờ sau khi gửi, chưa rõ kết quả', { provider_request_id: rid(cap) });
    if (behavior === 'fail') throw new AdapterError('provider', 'Mô phỏng: nhà cung cấp trả lỗi');
    if (behavior === 'auth') throw new AdapterError('auth', 'Mô phỏng: token hết hạn hoặc bị thu hồi');
    if (behavior === 'rate_limit') throw new AdapterError('rate_limit', 'Mô phỏng: giới hạn tần suất', { retry_after_s: 30 });
    const cost = { actual_minor: mockControl.costPerCall[cap] ?? 0, currency: 'VND', note: 'Chi phí mô phỏng' };
    switch (cap) {
      case 'generate_text':
        return { state: 'ok', output: { text: `[MOCK] ${String(input?.prompt ?? '').slice(0, 120)}`, json: input?.mock_json ?? null, model: 'mock-llm', mock: true }, provider_request_id: rid(cap), cost };
      case 'fetch_metrics': {
        const seed = parseInt(createHash('md5').update(String(input?.external_id ?? input?.url)).digest('hex').slice(0, 6), 16);
        const base = 1000 + (seed % 50000);
        const growth = Math.floor((Date.now() / 3_600_000) % 1000) * 37;
        return {
          state: 'ok',
          output: { observed_at: new Date().toISOString(), published_at: null, metrics: { views: base + growth, likes: Math.floor((base + growth) / 20), comments: Math.floor(base / 200), shares: null }, completeness: 0.75, availability: 'available', mock: true },
          provider_request_id: rid(cap),
          cost: { actual_minor: 0, currency: 'VND' },
        };
      }
      case 'publish': {
        const k = String(input.idempotency_key);
        const existing = mockControl.publishedByKey.get(k);
        const post = existing ?? { external_post_id: 'mockpost_' + createHash('sha1').update(k).digest('hex').slice(0, 10), at: new Date().toISOString() };
        mockControl.publishedByKey.set(k, post);
        if (behavior === 'processing') return { state: 'processing', output: { external_post_id: null }, provider_request_id: rid(cap) };
        return { state: 'ok', output: { external_post_id: post.external_post_id, url: `https://example.invalid/mock/${post.external_post_id}`, mock: true }, provider_request_id: rid(cap), cost: { actual_minor: 0, currency: 'VND' } };
      }
      case 'poll_publish': {
        const post = mockControl.publishedByKey.get(String(input.idempotency_key));
        return { state: 'ok', output: post ? { status: 'published', external_post_id: post.external_post_id, url: `https://example.invalid/mock/${post.external_post_id}` } : { status: 'absent', message: 'Nền tảng mô phỏng không có bài với khoá này' } };
      }
      default:
        return { state: 'ok', output: { mock: true, media_key: input?.out_key ?? null, duration_ms: input?.duration_ms ?? 3000, checksum: createHash('sha256').update(JSON.stringify(input ?? {})).digest('hex') }, provider_request_id: rid(cap), cost };
    }
  },
};
