import type { Capability } from '@tva/contracts';
import { AdapterError, type Adapter } from './contract';

/**
 * Adapter TikTok và Facebook ở trạng thái CHƯA XÁC MINH.
 * Không tự nhận đã có token, API hay quyền đăng. Khả năng của nền tảng phải được kiểm tra
 * bằng tài liệu chính thức và kết nối thực tế khi triển khai. Đến lúc đó chỉ dùng xuất gói thủ công.
 */
function platformAdapter(id: 'tiktok' | 'facebook', label: string, envKey: string): Adapter {
  const declared: Capability[] = ['publish', 'poll_publish', 'fetch_metrics'];
  return {
    id,
    label,
    is_mock: false,
    declared,
    async test() {
      const configured = !!process.env[envKey];
      const message = configured
        ? 'Đã có cấu hình ứng dụng nhưng adapter chưa được xác minh với tài liệu chính thức; chưa mở chức năng'
        : `Chưa cấu hình ${envKey}; chưa kết nối`;
      return Object.fromEntries(declared.map((c) => [c, { supported: false, verified: false, message }]));
    },
    estimate() {
      return { amount_minor: 0, currency: 'VND', basis: 'Không áp dụng' };
    },
    async invoke(cap) {
      throw new AdapterError('not_supported', `${label}: chức năng ${cap} chưa được xác minh và chưa kết nối; dùng xuất gói thủ công`);
    },
  };
}

export const tiktokAdapter = platformAdapter('tiktok', 'TikTok (chưa xác minh)', 'TIKTOK_CLIENT_KEY');
export const facebookAdapter = platformAdapter('facebook', 'Facebook (chưa xác minh)', 'META_APP_ID');

/** Phương án vận hành thủ công: luôn có, không cần token. */
export const manualAdapter: Adapter = {
  id: 'manual',
  label: 'Thủ công (xuất gói, nhập URL)',
  is_mock: false,
  declared: ['import_manual', 'export_package'],
  async test() {
    return {
      import_manual: { supported: true, verified: true, message: 'Người vận hành nhập dữ liệu hoặc URL đã đăng' },
      export_package: { supported: true, verified: true, message: 'Xuất gói video, caption, thumbnail, checklist' },
    };
  },
  estimate() {
    return { amount_minor: 0, currency: 'VND', basis: 'Không tốn phí' };
  },
  async invoke(cap) {
    throw new AdapterError('not_supported', `Adapter thủ công không gọi tự động capability ${cap}`);
  },
};
