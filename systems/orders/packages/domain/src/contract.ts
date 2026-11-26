/**
 * Hợp đồng (đặc tả mục 5): biến bắt buộc, điều khoản khoá/tuỳ chỉnh, so sánh phiên bản. Hàm thuần (chạy ở cả web).
 * Hash nội dung dùng `@taki/domain/server` (contentHash) vì cần node:crypto.
 */
export interface TemplateVariable {
  key: string;
  label: string;
  required: boolean;
}

export interface Clause {
  key: string;
  title: string;
  text: string;
  /** Điều khoản khoá: chỉ sửa được bằng phiên bản mẫu mới đã duyệt. */
  locked?: boolean;
}

export interface ContractContent {
  template_version_id: string | null;
  parties: { role: "seller" | "buyer"; legal_name: string | null; tax_code?: string | null; address?: string | null; representative?: string | null; representative_title?: string | null; authority_verified?: boolean }[];
  variables: Record<string, string | null>;
  clauses: Clause[];
  obligations: { key: string; title: string; due_date: string | null; owner: string | null }[];
  schedule: { seq: number; label: string; due_date: string | null; amount: string }[];
  total: string | null;
  currency: string;
}

const VAR_RE = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;

export function variablesInText(text: string): string[] {
  return [...new Set([...text.matchAll(VAR_RE)].map((m) => m[1]))];
}

/** Biến bắt buộc chưa điền (AC08). Trả danh sách để UI chỉ rõ biến thiếu. */
export function missingVariables(vars: TemplateVariable[], values: Record<string, string | null | undefined>): TemplateVariable[] {
  return vars.filter((v) => v.required && !(values[v.key] ?? "").toString().trim());
}

export function renderClause(text: string, values: Record<string, string | null | undefined>): string {
  return text.replace(VAR_RE, (_m, k: string) => {
    const v = values[k];
    return v && String(v).trim() ? String(v) : `[${k} chưa điền]`;
  });
}

/** Kiểm tra bộ soạn thảo (mục 5): biến thiếu, bên mâu thuẫn, lịch thu lệch tổng, thiếu mốc bàn giao. */
export function contractIssues(c: ContractContent, vars: TemplateVariable[], orderObligation: string | null): { code: string; message: string; blocking: boolean }[] {
  const out: { code: string; message: string; blocking: boolean }[] = [];
  for (const v of missingVariables(vars, c.variables)) out.push({ code: "VARIABLE_MISSING", message: `Biến bắt buộc "${v.label}" chưa điền`, blocking: true });
  const buyer = c.parties.find((p) => p.role === "buyer");
  const seller = c.parties.find((p) => p.role === "seller");
  if (!buyer?.legal_name) out.push({ code: "PARTY_MISSING", message: "Thiếu tên pháp lý bên mua", blocking: true });
  if (!seller?.legal_name) out.push({ code: "PARTY_MISSING", message: "Thiếu tên pháp lý bên bán", blocking: true });
  if (buyer?.legal_name && c.variables["buyer.legal_name"] && buyer.legal_name.trim() !== String(c.variables["buyer.legal_name"]).trim()) out.push({ code: "PARTY_CONFLICT", message: "Tên bên mua trong phần các bên khác với biến hợp đồng", blocking: true });
  if (buyer && !buyer.authority_verified) out.push({ code: "AUTHORITY_UNVERIFIED", message: "Thẩm quyền người ký bên mua chưa được xác minh (chặn gửi ký, không chặn gửi duyệt)", blocking: false });
  if (orderObligation !== null && c.schedule.length) {
    const total = c.schedule.reduce((a, s) => a + BigInt(s.amount.split(".")[0] || "0"), 0n);
    if (total.toString() !== orderObligation.split(".")[0]) out.push({ code: "SCHEDULE_MISMATCH", message: `Lịch thu trong hợp đồng (${total}) lệch nghĩa vụ đơn (${orderObligation})`, blocking: true });
  }
  if (!c.obligations.length) out.push({ code: "MILESTONE_MISSING", message: "Chưa có mốc bàn giao/nghiệm thu", blocking: true });
  return out;
}

export interface ClauseDiff {
  key: string;
  title: string;
  change: "added" | "removed" | "changed" | "unchanged";
  before: string | null;
  after: string | null;
}

export function diffClauses(a: Clause[], b: Clause[]): ClauseDiff[] {
  const out: ClauseDiff[] = [];
  const bm = new Map(b.map((c) => [c.key, c]));
  const am = new Map(a.map((c) => [c.key, c]));
  for (const c of a) {
    const n = bm.get(c.key);
    if (!n) out.push({ key: c.key, title: c.title, change: "removed", before: c.text, after: null });
    else out.push({ key: c.key, title: n.title, change: n.text === c.text && n.title === c.title ? "unchanged" : "changed", before: c.text, after: n.text });
  }
  for (const c of b) if (!am.has(c.key)) out.push({ key: c.key, title: c.title, change: "added", before: null, after: c.text });
  return out;
}

export function diffFields(a: Record<string, unknown>, b: Record<string, unknown>): { key: string; before: unknown; after: unknown }[] {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  return keys.filter((k) => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null)).map((k) => ({ key: k, before: a[k] ?? null, after: b[k] ?? null }));
}
