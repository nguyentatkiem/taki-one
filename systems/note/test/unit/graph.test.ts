import { it, expect } from 'vitest';
import { Store } from '../../src/core/store';
import { seedDemo, DEMO } from '../../src/core/seed';
import { linkGraph, forceLayout } from '../../src/core/graph';

it('F09: đồ thị tri thức gồm wiki link, thẻ trên board/map; ẩn mục không có quyền', () => {
  const owner = seedDemo(new Store());
  const g = linkGraph(owner);
  const has = (a: string, b: string) => g.edges.some((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a));
  expect(has(DEMO.page, DEMO.map)).toBe(true); // [[Hệ thống AI Agent]]
  expect(has(DEMO.page, DEMO.board)).toBe(true); // [[Phân tích landing page]] + thẻ việc nguồn ở trang
  expect(has(DEMO.map, DEMO.page)).toBe(true);
  expect(g.nodes.some((n) => n.id === DEMO.privatePage)).toBe(true);
  const member = owner.as(DEMO.member);
  const gm = linkGraph(member);
  expect(gm.nodes.some((n) => n.id === DEMO.privatePage)).toBe(false);
  expect(gm.edges.some((e) => e.from === DEMO.privatePage || e.to === DEMO.privatePage)).toBe(false);
  const pos = forceLayout(g);
  expect(pos.size).toBe(g.nodes.length);
  for (const p of pos.values()) { expect(p.x).toBeGreaterThanOrEqual(40); expect(p.x).toBeLessThanOrEqual(860); }
});
