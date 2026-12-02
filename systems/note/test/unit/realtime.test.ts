import { it, expect } from 'vitest';
import { PresenceHub, MemoryBus } from '../../src/core/presence';
import { hashPin, verifyPin, lockoutMs } from '../../src/core/applock';

it('F11: hiện diện — thấy người cùng mục, con trỏ, người trình bày; rời đi và hết hạn', () => {
  const bus = new MemoryBus();
  let t = 1000;
  const a = new PresenceHub([bus.channel()], { sessionId: 'a', userId: 'u1', name: 'Minh Anh', workspaceId: 'w' }); a.now = () => t;
  const b = new PresenceHub([bus.channel()], { sessionId: 'b', userId: 'u2', name: 'Nam', workspaceId: 'w' }); b.now = () => t;
  const other = new PresenceHub([bus.channel()], { sessionId: 'c', userId: 'u3', name: 'X', workspaceId: 'w2' }); other.now = () => t;
  a.update({ itemId: 'board1', cursor: { x: 10, y: 20 } });
  b.update({ itemId: 'board1' });
  other.update({ itemId: 'board1' });
  expect(b.on('board1').map((p) => p.name)).toEqual(['Minh Anh']);
  expect(b.on('board1')[0].cursor).toEqual({ x: 10, y: 20 });
  a.update({ presenting: { itemId: 'board1', step: 2 } });
  expect(b.presenters('board1')[0].presenting!.step).toBe(2);
  t += 20000; b.prune();
  expect(b.on('board1')).toEqual([]);
  a.update({ itemId: 'board1' }); a.leave();
  expect(b.on('board1')).toEqual([]);
});

it('F13: khóa ứng dụng — PIN băm có muối, sai PIN bị từ chối, chậm dần sau nhiều lần sai', async () => {
  const cfg = await hashPin('2468', undefined, 1000);
  expect(cfg.hash).not.toContain('2468');
  expect(await verifyPin('2468', cfg)).toBe(true);
  expect(await verifyPin('1357', cfg)).toBe(false);
  expect(await verifyPin('abc', cfg)).toBe(false);
  await expect(hashPin('12')).rejects.toThrow();
  const cfg2 = await hashPin('2468', undefined, 1000);
  expect(cfg2.hash).not.toBe(cfg.hash); // muối khác nhau
  expect(lockoutMs(2)).toBe(0); expect(lockoutMs(3)).toBe(5000); expect(lockoutMs(20)).toBe(300000);
});
