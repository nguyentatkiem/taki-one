/**
 * Sinh docs/API.md từ các route đã đăng ký trong Fastify (hợp đồng nội bộ /api/v1).
 * Dùng: pnpm docs:api
 */
import { writeFileSync } from 'node:fs';
import { createPool } from '@tva/domain';
import { buildApp } from '../apps/api/src/app';

const pool = createPool(process.env.DATABASE_URL || 'postgres://localhost/none', 1);
const routes: { method: string; url: string }[] = [];
const app = await buildApp({
  pool,
  onRoute: (r) => {
    for (const m of Array.isArray(r.method) ? r.method : [r.method]) if (m !== 'HEAD' && m !== 'OPTIONS') routes.push({ method: m, url: r.url });
  },
});
await app.ready();
await app.close();
await pool.end();

const groups: Record<string, { method: string; url: string }[]> = {};
for (const r of routes.filter((r) => r.url.startsWith('/api/v1'))) {
  const seg = r.url.replace('/api/v1/', '').split('/')[0] || '(gốc)';
  (groups[seg] ??= []).push(r);
}
const order = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
let md = `# Hợp đồng API nội bộ /api/v1\n\nSinh tự động từ route đã đăng ký (\`pnpm docs:api\`). Đây là hợp đồng nội bộ, không phải tài liệu API của TikTok, Facebook hay nhà cung cấp.\n\n`;
md += `## Quy ước\n- Thành công: \`{data, meta:{request_id, next_cursor}}\`. Lỗi: \`{error:{code,message,field_errors,retryable}, request_id}\`.\n- 400 sai input, 401 chưa đăng nhập, 403 mất quyền, 404 ngoài phạm vi, 409 xung đột phiên bản, 422 vi phạm nghiệp vụ, 429 giới hạn, 503 nhà cung cấp không sẵn sàng.\n- Danh sách: \`limit\` mặc định 25, tối đa 100, \`cursor\` lấy từ \`meta.next_cursor\`.\n- Mutation cần cookie phiên + header \`x-tva-client: web\`; thao tác tạo việc cần \`Idempotency-Key\`; sửa bản ghi gửi \`expected_revision\`.\n- Workspace lấy từ phiên đăng nhập; mọi truy vấn kiểm phạm vi kênh ở server.\n\nTổng số endpoint: ${routes.filter((r) => r.url.startsWith('/api/v1')).length}\n`;
for (const [seg, rs] of Object.entries(groups).sort()) {
  md += `\n## ${seg}\n| Method | Đường dẫn |\n|---|---|\n`;
  const uniq = [...new Map(rs.map((r) => [r.method + r.url, r])).values()].sort((a, b) => a.url.localeCompare(b.url) || order.indexOf(a.method) - order.indexOf(b.method));
  for (const r of uniq) md += `| ${r.method} | \`${r.url}\` |\n`;
}
writeFileSync(new URL('../docs/API.md', import.meta.url), md);
console.log(`Đã ghi docs/API.md (${routes.length} route)`);
