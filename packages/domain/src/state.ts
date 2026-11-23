/**
 * State machines (docs/02_data_api.md mục 4). Mọi transition đi qua command handler + assertTransition;
 * không PATCH state tuỳ ý. Payment instruction ở payment.ts.
 */
export const MACHINES = {
  employment: { prehire: ["active", "ended"], active: ["exiting"], exiting: ["ended", "active"], ended: [] },
  leave_request: { draft: ["submitted", "cancelled"], submitted: ["approved", "rejected", "cancelled"], approved: ["cancelled"], rejected: [], cancelled: [] },
  time_correction: { proposed: ["reviewed", "rejected", "withdrawn"], reviewed: ["approved", "rejected"], approved: ["applied"], applied: [], rejected: ["appealed"], appealed: ["reviewed"], withdrawn: [] },
  timesheet: { collecting: ["calculated"], calculated: ["reviewed", "collecting"], reviewed: ["locked", "calculated"], locked: ["reopened"], reopened: ["calculated"] },
  rule_pack: { draft: ["validated", "needs_review"], validated: ["reviewed", "needs_review", "draft"], reviewed: ["active", "needs_review"], needs_review: ["draft"], active: ["retired"], retired: [] },
  payroll_run: { draft: ["calculating", "cancelled"], calculating: ["calculated", "failed"], failed: ["calculating", "cancelled"], calculated: ["checked", "calculating", "cancelled"], checked: ["approved", "calculating", "calculated"], approved: ["locked", "calculating", "calculated"], locked: [], cancelled: [] },
  payroll_adjustment: { proposed: ["checked", "rejected"], checked: ["approved", "rejected"], approved: ["linked_run"], linked_run: [], rejected: [] },
  payslip: { draft: ["published"], published: ["viewed", "superseded"], viewed: ["superseded"], superseded: [] },
  scorecard: { draft: ["reviewed"], reviewed: ["active", "draft"], active: ["frozen"], frozen: ["reviewed_final"], reviewed_final: ["closed"], closed: [] },
  review: { draft: ["submitted"], submitted: ["calibrated", "finalized"], calibrated: ["finalized"], finalized: ["appealed"], appealed: ["resolved"], resolved: [] },
  ai_proposal: { generated: ["validated", "rejected"], validated: ["human_review", "rejected"], human_review: ["accepted", "rejected"], accepted: ["verified"], rejected: [], verified: [] },
  approval_request: { pending: ["approved", "rejected", "expired", "invalidated", "cancelled"], approved: ["invalidated", "expired"], rejected: [], expired: [], invalidated: [], cancelled: [] },
  onboarding_case: { draft: ["in_progress", "cancelled"], in_progress: ["completed", "cancelled"], completed: [], cancelled: [] },
  offboarding_case: { draft: ["in_progress", "cancelled"], in_progress: ["final_pay_pending", "cancelled"], final_pay_pending: ["closed"], closed: [], cancelled: [] },
  contract: { draft: ["pending_signature", "cancelled"], pending_signature: ["signed", "draft", "cancelled"], signed: ["active"], active: ["superseded", "terminated"], superseded: [], terminated: [], cancelled: [] },
  ticket: { open: ["in_progress", "resolved"], in_progress: ["waiting_employee", "resolved"], waiting_employee: ["in_progress", "resolved"], resolved: ["reopened", "closed"], reopened: ["in_progress"], closed: [] },
  privacy_request: { received: ["verifying", "rejected"], verifying: ["in_progress", "rejected"], in_progress: ["completed", "partially_completed"], partially_completed: ["completed"], completed: [], rejected: [] },
  lesson: { candidate: ["evaluating", "rejected"], evaluating: ["reviewed", "rejected"], reviewed: ["approved", "rejected"], approved: ["active"], active: ["retired"], rejected: [], retired: [] }
} satisfies Record<string, Record<string, string[]>>;

export type MachineName = keyof typeof MACHINES;

export class TransitionError extends Error {
  constructor(public machine: string, public from: string, public to: string) {
    super(`Không cho phép chuyển ${machine} từ "${from}" sang "${to}"`);
  }
}

export function canTransition(machine: MachineName | Record<string, string[]>, from: string, to: string): boolean {
  const table = (typeof machine === "string" ? MACHINES[machine] : machine) as Record<string, string[]>;
  return (table[from] ?? []).includes(to);
}

export function assertTransition(machine: MachineName, from: string, to: string): void {
  if (!canTransition(machine, from, to)) throw new TransitionError(machine, from, to);
}
