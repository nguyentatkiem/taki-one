/**
 * SOP có thể thực thi (đặc tả mục 7, 8): kiểm tra đồ thị trước duyệt (AC23), chạy thử nhánh (M20), kiểm bằng chứng bước (AC26).
 * Không phát hành luồng có bước mồ côi, vòng lặp không giới hạn hoặc nhánh không kết thúc.
 */
export interface SopBranch {
  condition: string;
  next: string;
  label?: string;
}

export interface SopStep {
  id: string;
  title?: string;
  role: string;
  next?: string | null;
  branches?: SopBranch[];
  terminal?: boolean;
  outcome?: string;
  wait_for?: string;
  max_attempts?: number;
  on_limit?: string;
  evidence?: string[];
  checklist?: { key: string; label: string; required: boolean }[];
  output_schema?: Record<string, string>;
  sla_ref?: string | null;
  external_action?: string | null;
}

export interface SopDefinition {
  id?: string;
  trigger: string;
  input_required?: string[];
  sla_policy_ref?: string | null;
  start?: string;
  steps: SopStep[];
}

export interface SopIssue {
  code: "duplicate_step" | "missing_role" | "unknown_target" | "dead_end" | "missing_default_branch" | "orphan_step" | "unbounded_loop" | "no_terminal_reachable" | "terminal_with_next" | "missing_evidence" | "empty" | "external_action_without_gate";
  severity: "error" | "warning";
  step_id: string | null;
  branch: string | null;
  message: string;
}

const OTHERWISE = new Set(["otherwise", "default", "else"]);

export function startStep(def: SopDefinition): string | null {
  return def.start ?? def.steps[0]?.id ?? null;
}

function targets(s: SopStep): { to: string; branch: string | null }[] {
  const out: { to: string; branch: string | null }[] = [];
  if (s.next) out.push({ to: s.next, branch: null });
  for (const b of s.branches ?? []) out.push({ to: b.next, branch: b.condition });
  if (s.on_limit) out.push({ to: s.on_limit, branch: "on_limit" });
  return out;
}

/** Kiểm tra đồ thị SOP. valid = không có lỗi mức error. */
export function validateSopGraph(def: SopDefinition): { valid: boolean; issues: SopIssue[] } {
  const issues: SopIssue[] = [];
  const push = (i: SopIssue) => issues.push(i);
  if (!def.steps?.length) {
    push({ code: "empty", severity: "error", step_id: null, branch: null, message: "SOP chưa có bước nào" });
    return { valid: false, issues };
  }
  const byId = new Map<string, SopStep>();
  for (const s of def.steps) {
    if (byId.has(s.id)) push({ code: "duplicate_step", severity: "error", step_id: s.id, branch: null, message: `Mã bước "${s.id}" bị trùng (step_id phải ổn định và duy nhất)` });
    byId.set(s.id, s);
  }
  for (const s of def.steps) {
    if (!s.role?.trim()) push({ code: "missing_role", severity: "error", step_id: s.id, branch: null, message: `Bước "${s.id}" chưa có vai trò thực hiện` });
    if (s.terminal && (s.next || s.branches?.length)) push({ code: "terminal_with_next", severity: "error", step_id: s.id, branch: null, message: `Bước kết thúc "${s.id}" không được có bước tiếp` });
    if (!s.terminal && !s.next && !(s.branches?.length)) push({ code: "dead_end", severity: "error", step_id: s.id, branch: null, message: `Bước "${s.id}" không có bước tiếp cũng không phải điểm kết thúc (nhánh không kết thúc)` });
    if (s.branches?.length && !s.branches.some((b) => OTHERWISE.has(b.condition))) push({ code: "missing_default_branch", severity: "error", step_id: s.id, branch: null, message: `Bước "${s.id}" có điều kiện nhưng thiếu nhánh mặc định (đường sai/còn lại)` });
    for (const t of targets(s)) if (!byId.has(t.to)) push({ code: "unknown_target", severity: "error", step_id: s.id, branch: t.branch, message: `Bước "${s.id}"${t.branch ? ` (nhánh "${t.branch}")` : ""} trỏ tới bước không tồn tại "${t.to}"` });
    if (!s.evidence?.length) push({ code: "missing_evidence", severity: "warning", step_id: s.id, branch: null, message: `Bước "${s.id}" chưa khai báo bằng chứng hoàn tất` });
    if (s.external_action && !s.sla_ref && !s.evidence?.length) push({ code: "external_action_without_gate", severity: "warning", step_id: s.id, branch: null, message: `Bước "${s.id}" có tác động bên ngoài cần policy và người duyệt theo hệ đích` });
  }
  const start = startStep(def);
  // Bước mồ côi: không tới được từ điểm bắt đầu
  const reach = new Set<string>();
  const stack = start ? [start] : [];
  while (stack.length) {
    const id = stack.pop()!;
    if (reach.has(id) || !byId.has(id)) continue;
    reach.add(id);
    for (const t of targets(byId.get(id)!)) stack.push(t.to);
  }
  for (const s of def.steps) if (!reach.has(s.id)) push({ code: "orphan_step", severity: "error", step_id: s.id, branch: null, message: `Bước "${s.id}" mồ côi (không đi tới được từ điểm bắt đầu)` });
  // Vòng lặp phải có giới hạn: mỗi chu trình phải chứa một bước có max_attempts + on_limit
  const color = new Map<string, number>();
  const pathStack: string[] = [];
  const reported = new Set<string>();
  const dfs = (id: string) => {
    color.set(id, 1);
    pathStack.push(id);
    const s = byId.get(id);
    for (const t of s ? targets(s).filter((x) => x.branch !== "on_limit") : []) {
      if (!byId.has(t.to)) continue;
      const c = color.get(t.to) ?? 0;
      if (c === 1) {
        const cycle = pathStack.slice(pathStack.indexOf(t.to));
        const bounded = cycle.some((cid) => {
          const cs = byId.get(cid)!;
          return Number(cs.max_attempts) > 0 && Boolean(cs.on_limit) && byId.has(cs.on_limit!);
        });
        const key = [...cycle].sort().join(">");
        if (!bounded && !reported.has(key)) {
          reported.add(key);
          push({ code: "unbounded_loop", severity: "error", step_id: t.to, branch: null, message: `Vòng lặp ${cycle.join(" → ")} → ${t.to} không có giới hạn số lần (max_attempts) và lối thoát (on_limit)` });
        }
      } else if (c === 0) dfs(t.to);
    }
    pathStack.pop();
    color.set(id, 2);
  };
  if (start && byId.has(start)) dfs(start);
  // Mỗi bước tới được phải đi tới được một điểm kết thúc
  const terminals = def.steps.filter((s) => s.terminal).map((s) => s.id);
  if (!terminals.length) push({ code: "no_terminal_reachable", severity: "error", step_id: null, branch: null, message: "SOP không có điểm kết thúc" });
  else {
    const canEnd = new Set<string>(terminals);
    let changed = true;
    while (changed) {
      changed = false;
      for (const s of def.steps) {
        if (canEnd.has(s.id)) continue;
        if (targets(s).some((t) => canEnd.has(t.to))) {
          canEnd.add(s.id);
          changed = true;
        }
      }
    }
    for (const s of def.steps) if (reach.has(s.id) && !canEnd.has(s.id) && !issues.some((i) => i.step_id === s.id && i.code === "dead_end")) push({ code: "no_terminal_reachable", severity: "error", step_id: s.id, branch: null, message: `Từ bước "${s.id}" không đi tới được điểm kết thúc nào` });
  }
  return { valid: !issues.some((i) => i.severity === "error"), issues };
}

/**
 * Chạy thử (M20): đi theo điều kiện giả định, giới hạn vòng lặp theo max_attempts; trả đường đi và điểm kết thúc.
 * conditions: { contact_data_complete: false } ...; lặp lại theo thứ tự trong mảng nếu cần đổi kết quả giữa các lần.
 */
export function dryRunSop(def: SopDefinition, conditions: Record<string, boolean | boolean[]>, maxSteps = 50): { path: string[]; outcome: string | null; ended_at: string | null; truncated: boolean } {
  const byId = new Map(def.steps.map((s) => [s.id, s]));
  const visits = new Map<string, number>();
  const condCalls = new Map<string, number>();
  const evalCond = (c: string): boolean => {
    const v = conditions[c];
    if (Array.isArray(v)) {
      const i = condCalls.get(c) ?? 0;
      condCalls.set(c, i + 1);
      return Boolean(v[Math.min(i, v.length - 1)]);
    }
    return Boolean(v);
  };
  const path: string[] = [];
  let cur: string | null = startStep(def);
  while (cur && path.length < maxSteps) {
    const s = byId.get(cur);
    if (!s) break;
    path.push(cur);
    const n = (visits.get(cur) ?? 0) + 1;
    visits.set(cur, n);
    if (s.terminal) return { path, outcome: s.outcome ?? null, ended_at: s.id, truncated: false };
    if (s.max_attempts && n >= s.max_attempts && s.on_limit) {
      cur = s.on_limit;
      continue;
    }
    if (s.branches?.length) {
      const hit = s.branches.find((b) => !OTHERWISE.has(b.condition) && evalCond(b.condition)) ?? s.branches.find((b) => OTHERWISE.has(b.condition));
      cur = hit?.next ?? null;
    } else cur = s.next ?? null;
  }
  return { path, outcome: null, ended_at: null, truncated: path.length >= maxSteps };
}

/** Bằng chứng còn thiếu của một bước: dấu tích checklist KHÔNG thay bằng chứng bắt buộc (AC26). */
export function missingEvidence(step: SopStep, evidence: Record<string, string | null | undefined>): string[] {
  return (step.evidence ?? []).filter((k) => !evidence[k] || !String(evidence[k]).trim());
}

/** Mục checklist bắt buộc chưa tích. */
export function missingChecklist(step: SopStep, checked: Record<string, boolean | undefined>): string[] {
  return (step.checklist ?? []).filter((c) => c.required && !checked[c.key]).map((c) => c.key);
}

/** Bước tiếp sau khi hoàn tất (theo nhánh đã chọn). */
export function nextStepAfter(def: SopDefinition, stepId: string, branchCondition: string | null): string | null {
  const s = def.steps.find((x) => x.id === stepId);
  if (!s || s.terminal) return null;
  if (s.branches?.length) {
    const b = s.branches.find((x) => x.condition === branchCondition) ?? null;
    return b?.next ?? null;
  }
  return s.next ?? null;
}
