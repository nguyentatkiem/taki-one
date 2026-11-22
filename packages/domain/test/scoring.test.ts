import { describe, expect, it } from 'vitest';
import { burstFromRatio, computeBurst, computePriority, latestVelocity, velocityBetween } from '../src/scoring';
import { resolveLayers } from '../src/config-resolve';
import { totalsByCurrency } from '../src/budget';
import { localToUtc, utcToLocal } from '../src/time';

describe('công thức điểm cơ hội (mục 07)', () => {
  it('hai snapshot 10.000 và 16.000 view cách 2 giờ cho v = 3.000 view/giờ', () => {
    const v = velocityBetween({ observed_at: '2026-11-20T08:00:00Z', views: 10000, source: 'a' }, { observed_at: '2026-11-20T10:00:00Z', views: 16000, source: 'a' });
    expect(v.value).toBe(3000);
  });
  it('AT02: chỉ một snapshot thì B null kèm lý do', () => {
    const r = computeBurst({ published_at: '2026-11-20T00:00:00Z', snapshots: [{ observed_at: '2026-11-20T10:00:00Z', views: 5000, source: 'a' }] }, []);
    expect(r.value).toBeNull();
    expect(r.reason).toMatch(/một mốc/);
    expect(computePriority(r.value, 80, 70)).toBeNull();
  });
  it('mốc cách dưới 30 phút hoặc khác nguồn không tính', () => {
    expect(velocityBetween({ observed_at: '2026-11-20T10:00:00Z', views: 1, source: 'a' }, { observed_at: '2026-11-20T10:20:00Z', views: 5, source: 'a' }).value).toBeNull();
    expect(velocityBetween({ observed_at: '2026-11-20T08:00:00Z', views: 1, source: 'a' }, { observed_at: '2026-11-20T10:00:00Z', views: 5, source: 'b' }).value).toBeNull();
  });
  it('lượt xem giảm gắn cờ, tốc độ không âm', () => {
    const v = velocityBetween({ observed_at: '2026-11-20T08:00:00Z', views: 100, source: 'a' }, { observed_at: '2026-11-20T10:00:00Z', views: 80, source: 'a' });
    expect(v.value).toBe(0);
    expect(v.flags).toContain('count_decreased');
  });
  it('thiếu 5 video nền thì không tính điểm bùng nổ', () => {
    const mk = (views: number[]) => ({ published_at: '2026-11-20T00:00:00Z', snapshots: views.map((v, i) => ({ observed_at: `2026-11-20T0${2 + i * 2}:00:00Z`, views: v, source: 'a' })) });
    const r = computeBurst(mk([1000, 9000]), [mk([100, 300]), mk([100, 300])]);
    expect(r.value).toBeNull();
    expect(r.baseline_count).toBe(2);
    const r2 = computeBurst(mk([1000, 9000]), Array.from({ length: 5 }, () => mk([100, 300])));
    expect(r2.ratio).toBe(40);
    expect(r2.value).toBeCloseTo(burstFromRatio(40), 0);
    expect(latestVelocity(mk([1, 2]).snapshots).value).toBe(0.5);
  });
});

describe('kế thừa cấu hình có khoá (mục 09)', () => {
  it('trường khoá ở cấp trên không bị ghi đè; mỗi giá trị có nguồn', () => {
    const r = resolveLayers([
      { scope: 'system', values: { 'text.font': 'Inter', 'text.size_px': 60 } },
      { scope: 'brand', values: { 'text.font': 'Montserrat' }, locked_fields: ['text.font'] },
      { scope: 'task', values: { 'text.font': 'Arial', 'text.size_px': 72 } },
    ]);
    expect(r.values['text.font']).toBe('Montserrat');
    expect(r.fields['text.font'].source).toBe('brand');
    expect(r.fields['text.size_px'].source).toBe('task');
    expect(r.violations).toEqual([{ field: 'text.font', scope: 'task', locked_by: 'brand' }]);
  });
});

describe('sổ chi phí', () => {
  it('reserved còn mở cộng actual, không cộng hai loại tiền', () => {
    const t = totalsByCurrency([
      { id: 'r1', entry_type: 'reserved', amount_minor: 1000, currency: 'VND' },
      { id: 'a1', entry_type: 'actual', amount_minor: 700, currency: 'VND', reservation_id: 'r1' },
      { id: 'l1', entry_type: 'released', amount_minor: 300, currency: 'VND', reservation_id: 'r1' },
      { id: 'r2', entry_type: 'reserved', amount_minor: 500, currency: 'VND' },
      { id: 'u1', entry_type: 'actual', amount_minor: 120, currency: 'USD' },
    ]);
    expect(t.VND.committed).toBe(1200);
    expect(t.USD.committed).toBe(120);
  });
});

describe('múi giờ (AT12)', () => {
  it('đổi giờ địa phương ↔ UTC đúng theo múi giờ kênh', () => {
    const utc = localToUtc('2026-11-25T20:00', 'Asia/Ho_Chi_Minh');
    expect(utc.toISOString()).toBe('2026-11-25T13:00:00.000Z');
    expect(utcToLocal(utc, 'Asia/Tokyo')).toBe('2026-11-25T22:00');
    expect(utcToLocal('2026-07-01T12:00:00Z', 'America/New_York')).toBe('2026-07-01T08:00');
  });
});
