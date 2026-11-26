/**
 * Policy engine bằng code (không dựa trên tự đánh giá của model). Tính lại risk theo operation/scope;
 * client không hạ risk bằng field. Robots, canonical, redirect, domain move và rollout lớn luôn rủi ro cao.
 */
export type RiskLevel = "low" | "medium" | "high" | "critical";

export interface AutomationPolicy {
  id: string;
  version: number;
  autonomy_level: "observe" | "suggest" | "draft" | "reviewed_publish" | "bounded_auto";
  allow_operations: string[];
  allowed_paths: string[];
  blocked_paths: string[];
  max_changed_urls_per_day: number;
  required_approver_roles: string[];
  two_person_rule: boolean;
  state: "draft" | "pending_activation" | "active" | "revoked";
}

const BASE_RISK: Record<string, RiskLevel> = {
  "content.create": "medium",
  "content.update": "medium",
  "content.schedule": "medium",
  "links.patch": "medium",
  "schema.patch": "medium",
  "redirect.patch": "high",
  "canonical.patch": "high",
  "robots.patch": "critical",
  "domain.move": "critical",
  "sitemap.submit": "low",
  "indexnow.submit": "low"
};

export function computeRisk(operation: string, scope: { url_count: number; sitewide?: boolean; template_wide?: boolean }): RiskLevel {
  let r: RiskLevel = BASE_RISK[operation] ?? "high";
  const bump = (x: RiskLevel): RiskLevel => (x === "low" ? "medium" : x === "medium" ? "high" : "critical");
  if (scope.sitewide) r = "critical";
  else if (scope.template_wide || scope.url_count > 50) r = bump(bump(r));
  else if (scope.url_count > 10) r = bump(r);
  return r;
}

function pathMatch(pattern: string, path: string): boolean {
  if (pattern.endsWith("*")) return path.startsWith(pattern.slice(0, -1));
  return path === pattern;
}

export interface PolicyDecision {
  allowed: boolean;
  risk: RiskLevel;
  requires_approval: boolean;
  blockers: string[];
  warnings: string[];
}

export function evaluatePolicy(p: AutomationPolicy | null, req: { operation: string; paths: string[]; changed_today: number; frozen: boolean; sitewide?: boolean; template_wide?: boolean }): PolicyDecision {
  const risk = computeRisk(req.operation, { url_count: req.paths.length, sitewide: req.sitewide, template_wide: req.template_wide });
  const blockers: string[] = [];
  const warnings: string[] = [];
  if (req.frozen) blockers.push("Tự động hoá đang dừng (freeze) cho phạm vi này");
  if (!p) blockers.push("Chưa có policy tự động đang hiệu lực cho site");
  else {
    if (p.state !== "active") blockers.push(`Policy ${p.id} chưa ở trạng thái hiệu lực`);
    if (!p.allow_operations.includes(req.operation)) blockers.push(`Operation ${req.operation} không nằm trong allowlist của policy`);
    for (const path of req.paths) {
      if (p.blocked_paths.some((b) => pathMatch(b, path))) blockers.push(`Đường dẫn ${path} nằm trong blocklist`);
      else if (p.allowed_paths.length && !p.allowed_paths.some((a) => pathMatch(a, path))) blockers.push(`Đường dẫn ${path} ngoài allowlist`);
    }
    if (req.changed_today + req.paths.length > p.max_changed_urls_per_day) blockers.push(`Vượt hạn mức ${p.max_changed_urls_per_day} URL thay đổi/ngày (đã dùng ${req.changed_today})`);
    if (p.autonomy_level === "observe" || p.autonomy_level === "suggest") blockers.push(`Mức tự động "${p.autonomy_level}" không cho ghi remote`);
  }
  const requires_approval = !p || risk !== "low" || p.autonomy_level !== "bounded_auto";
  if (risk === "critical") warnings.push("Thay đổi rủi ro tối đa: cần duyệt cấp cao, có thể cần hai người duyệt độc lập");
  return { allowed: blockers.length === 0, risk, requires_approval, blockers, warnings };
}

/** Agent không được tự nâng budget, permission, KPI hoặc phạm vi dữ liệu (T087-T090). */
export function isSelfEscalation(proposal: { actor_type: "user" | "agent"; changes: { field: string; from: number | string | string[]; to: number | string | string[] }[] }): string[] {
  if (proposal.actor_type !== "agent") return [];
  const out: string[] = [];
  for (const c of proposal.changes) {
    if (["monthly_ai_budget_minor", "max_changed_urls_per_day"].includes(c.field) && Number(c.to) > Number(c.from)) out.push(`Agent không được tự nâng ${c.field}`);
    if (c.field === "allow_operations" && Array.isArray(c.to) && Array.isArray(c.from) && c.to.some((x) => !(c.from as string[]).includes(x))) out.push("Agent không được tự thêm operation vào allowlist");
    if (c.field === "autonomy_level") out.push("Agent không được tự đổi mức tự động");
    if (c.field === "required_approver_roles") out.push("Agent không được tự đổi người duyệt");
  }
  return out;
}
