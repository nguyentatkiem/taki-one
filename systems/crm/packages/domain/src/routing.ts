/**
 * Chia lead (đặc tả mục 6, AC02, AC06): thứ tự ưu tiên
 *   1. giữ quan hệ khách hàng đang có nếu còn hiệu lực (chủ cũ còn đủ điều kiện)
 *   2. theo sản phẩm / địa bàn / đội của quy tắc khớp đầu tiên
 *   3. vòng xoay có trọng số hoặc tải còn trống
 * Chỉ dùng năng lực và trạng thái làm việc đã xác nhận. Không ai đủ điều kiện → hàng chờ có người trực, ghi rõ lý do.
 */
export interface RoutingMember {
  id: string;
  team_id: string | null;
  status: string;
  accepts_leads: boolean;
  on_leave: boolean;
  open_leads: number;
  lead_capacity: number;
  skills: string[];
  regions: string[];
}

export interface RoutingRule {
  id: string;
  name: string;
  priority: number;
  active: boolean;
  conditions: { kind?: string | null; product_ids?: string[]; regions?: string[]; sources?: string[] };
  target_team_id: string;
  strategy: "weighted_round_robin" | "least_loaded";
  weights: Record<string, number>;
  duty_member_id: string | null;
}

export interface LeadRoutingInput { kind: string; product_interest: string | null; region: string | null; source: string; existing_owner_id: string | null }

export interface RoutingDecision {
  owner_id: string | null;
  team_id: string | null;
  rule_id: string | null;
  reason: string;
  queue_reason: string | null;
  duty_member_id: string | null;
  skipped: { member_id: string; why: string }[];
  next_cursor: number | null;
}

export function ineligibleReason(m: RoutingMember): string | null {
  if (m.status !== "active") return m.status === "left" ? "Đã nghỉ việc" : "Tài khoản bị khoá";
  if (m.on_leave) return "Đang nghỉ phép (đã đồng bộ)";
  if (!m.accepts_leads) return "Không nhận lead";
  if (m.open_leads >= m.lead_capacity) return `Đủ hạn mức (${m.open_leads}/${m.lead_capacity})`;
  return null;
}

function ruleMatches(r: RoutingRule, l: LeadRoutingInput): boolean {
  const c = r.conditions ?? {};
  if (c.kind && c.kind !== l.kind) return false;
  if (c.product_ids?.length && (!l.product_interest || !c.product_ids.includes(l.product_interest))) return false;
  if (c.regions?.length && (!l.region || !c.regions.includes(l.region))) return false;
  if (c.sources?.length && !c.sources.includes(l.source)) return false;
  return true;
}

/** Vòng xoay có trọng số tất định: danh sách mở rộng theo trọng số (sắp theo id), con trỏ tăng dần. */
export function weightedPick(candidates: string[], weights: Record<string, number>, cursor: number): { id: string; next: number } | null {
  const expanded: string[] = [];
  for (const id of [...candidates].sort()) for (let i = 0; i < Math.max(1, Math.round(weights[id] ?? 1)); i++) expanded.push(id);
  if (!expanded.length) return null;
  const idx = ((cursor % expanded.length) + expanded.length) % expanded.length;
  return { id: expanded[idx], next: cursor + 1 };
}

export function routeLead(lead: LeadRoutingInput, rules: RoutingRule[], members: RoutingMember[], cursors: Record<string, number>): RoutingDecision {
  const skipped: { member_id: string; why: string }[] = [];
  if (lead.existing_owner_id) {
    const m = members.find((x) => x.id === lead.existing_owner_id);
    const why = m ? ineligibleReason(m) : "Không còn trong danh sách nhân sự";
    if (m && !why) return { owner_id: m.id, team_id: m.team_id, rule_id: null, reason: "Giữ quan hệ khách hàng đang có", queue_reason: null, duty_member_id: null, skipped, next_cursor: null };
    skipped.push({ member_id: lead.existing_owner_id, why: `Chủ quan hệ cũ: ${why}` });
  }
  const rule = [...rules].filter((r) => r.active).sort((a, b) => a.priority - b.priority).find((r) => ruleMatches(r, lead));
  if (!rule) return { owner_id: null, team_id: null, rule_id: null, reason: "Không có quy tắc khớp", queue_reason: "Không có quy tắc chia phù hợp với lead này", duty_member_id: null, skipped, next_cursor: null };
  const team = members.filter((m) => m.team_id === rule.target_team_id && (!lead.product_interest || !m.skills.length || m.skills.includes(lead.product_interest)));
  const eligible = team.filter((m) => {
    const why = ineligibleReason(m);
    if (why) skipped.push({ member_id: m.id, why });
    return !why;
  });
  if (!eligible.length) return { owner_id: null, team_id: rule.target_team_id, rule_id: rule.id, reason: `Quy tắc "${rule.name}"`, queue_reason: "Không có nhân viên đủ điều kiện nhận (nghỉ phép, bị khoá hoặc đủ hạn mức)", duty_member_id: rule.duty_member_id, skipped, next_cursor: null };
  if (rule.strategy === "least_loaded") {
    const pick = [...eligible].sort((a, b) => a.open_leads / a.lead_capacity - b.open_leads / b.lead_capacity || a.id.localeCompare(b.id))[0];
    return { owner_id: pick.id, team_id: rule.target_team_id, rule_id: rule.id, reason: `Quy tắc "${rule.name}" · tải còn trống nhiều nhất`, queue_reason: null, duty_member_id: null, skipped, next_cursor: null };
  }
  const p = weightedPick(eligible.map((m) => m.id), rule.weights ?? {}, cursors[rule.id] ?? 0)!;
  return { owner_id: p.id, team_id: rule.target_team_id, rule_id: rule.id, reason: `Quy tắc "${rule.name}" · vòng xoay có trọng số`, queue_reason: null, duty_member_id: null, skipped, next_cursor: p.next };
}
