import { it, expect } from 'vitest';
import { zip, unzip, crc32, text } from '../../src/core/zip';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';

it('ZIP: ghi rồi đọc lại, có nén, tên tiếng Việt; công cụ unzip hệ thống đọc được', async () => {
  const files = [{ name: 'Đào tạo/SOP onboarding.md', data: text('# SOP\n' + 'nội dung '.repeat(200)) }, { name: 'assets/a.bin', data: new Uint8Array([1, 2, 3]) }];
  const z = await zip(files);
  const back = await unzip(z);
  expect(back.map((f) => f.name)).toEqual(files.map((f) => f.name));
  expect(new TextDecoder().decode(back[0].data)).toBe(new TextDecoder().decode(files[0].data));
  expect(crc32(text('123456789'))).toBe(0xcbf43926);
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'z')), 'x.zip'); fs.writeFileSync(p, z);
  try { const out = execFileSync('python3', ['-c', `import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); print(z.testzip()); print(len(z.namelist()))`, p]).toString(); expect(out.trim()).toBe('None\n2'); } catch (e: any) { if (e.code !== 'ENOENT') throw e; }
});
it('ZIP: chặn đường dẫn ../', async () => {
  const z = await zip([{ name: '../x', data: text('a') }]);
  await expect(unzip(z)).rejects.toThrow('không an toàn');
});
