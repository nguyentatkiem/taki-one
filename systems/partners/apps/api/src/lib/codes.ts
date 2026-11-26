/** Mã hiển thị tăng dần theo doanh nghiệp + tiền tố (P-005, AP-002, PB-002, LED-00012). Gọi được trong transaction. */
import type { Queryable } from "@taki/db";

export async function nextCode(q: Queryable, tenantId: string, prefix: string, width = 3): Promise<string> {
  const r = await q.query<{ last_value: number }>(
    "INSERT INTO code_sequences (tenant_id, prefix, last_value) VALUES ($1, $2, 1) ON CONFLICT (tenant_id, prefix) DO UPDATE SET last_value = code_sequences.last_value + 1 RETURNING last_value",
    [tenantId, prefix]
  );
  return `${prefix}-${String(r.rows[0].last_value).padStart(width, "0")}`;
}
