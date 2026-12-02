import { it, expect } from 'vitest';
import { hotp, totp, verifyTotp, base32Encode, base32Decode, otpauthUri, newTotpSecret } from '../../src/core/totp';
import { createVault, openVault, rewrapVault, seal, unseal, sealBytes, openBytes } from '../../src/core/vault';

it('F13: TOTP đúng vector chuẩn RFC 6238/4226, chấp nhận lệch ±30s, chống dùng lại mã', async () => {
  const secret = new TextEncoder().encode('12345678901234567890');
  // RFC 4226 phụ lục D
  expect(await Promise.all([0, 1, 2, 9].map((c) => hotp(secret, c)))).toEqual(['755224', '287082', '359152', '520489']);
  // RFC 6238: T=59s → 94287082 (8 chữ số)
  expect(await hotp(secret, Math.floor(59 / 30), 8)).toBe('94287082');
  expect(await hotp(secret, Math.floor(1111111109 / 30), 8)).toBe('07081804');
  const b32 = base32Encode(secret);
  expect(b32).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  expect(base32Decode(b32)).toEqual(secret);
  const t = 1_700_000_000_000;
  const code = await totp(b32, t);
  expect(await verifyTotp(b32, code, t + 25_000)).not.toBeNull(); // lệch 1 bước
  expect(await verifyTotp(b32, code, t + 95_000)).toBeNull(); // quá cũ
  const used = (await verifyTotp(b32, code, t))!;
  expect(await verifyTotp(b32, code, t, used)).toBeNull(); // không dùng lại
  expect(await verifyTotp(b32, '12345', t)).toBeNull();
  expect(newTotpSecret()).toMatch(/^[A-Z2-7]{32}$/);
  expect(otpauthUri(b32, 'nam@demo.taki')).toBe('otpauth://totp/TAKI%20ONE%20NOTE:nam%40demo.taki?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=TAKI%20ONE%20NOTE&algorithm=SHA1&digits=6&period=30');
});

it('F13: kho mã hóa trên máy — sai PIN không mở, đổi PIN không cần mã hóa lại dữ liệu, dữ liệu bị sửa bị phát hiện', async () => {
  const v = await createVault('2468', 1000);
  const sealed = await seal(v.key, { title: 'Bảng lương bí mật', n: 42 });
  expect(JSON.stringify(sealed)).not.toContain('lương');
  expect(await openVault('1111', v.config)).toBeNull();
  const o = (await openVault('2468', v.config))!;
  expect(await unseal(o.key, sealed)).toEqual({ title: 'Bảng lương bí mật', n: 42 });
  const cfg2 = await rewrapVault(o.raw, '135790', 1000);
  expect(await openVault('2468', cfg2)).toBeNull();
  const o2 = (await openVault('135790', cfg2))!;
  expect(await unseal(o2.key, sealed)).toEqual({ title: 'Bảng lương bí mật', n: 42 });
  const sb = await sealBytes(o2.key, new Uint8Array([1, 2, 3]));
  expect(await openBytes(o2.key, sb)).toEqual(new Uint8Array([1, 2, 3]));
  const tampered = { ...sb, ct: sb.ct.slice(0, -4) + (sb.ct.endsWith('AAAA') ? 'BBBB' : 'AAAA') };
  await expect(openBytes(o2.key, tampered)).rejects.toThrow();
});
