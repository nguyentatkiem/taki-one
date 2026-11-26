"use client";
/** Kiểu và ô dùng chung của trung tâm phê duyệt (M12, M36). */
import type { MemberLite } from "./common";
import { money } from "@/lib/format";

export interface ApprovalItem {
  id: string;
  code: string;
  object_type: string;
  type_label: string;
  object_code: string | null;
  title: string;
  summary: string | null;
  amount: string | null;
  value_label: string | null;
  object_version: number;
  requested_by_member: MemberLite | null;
  approver_role_labels: string[];
  state: string;
  state_label: string;
  wait_label: string;
  version: number;
  dataset: string;
  due_at: string | null;
  created_at: string | null;
  overdue: boolean;
  mine: boolean;
  can_decide: boolean;
  via_delegation: boolean;
  cannot_decide_reason: string | null;
  require_step_up: boolean;
  needs_independent_verification: boolean;
}

export function ValueCell({ a }: { a: Pick<ApprovalItem, "amount" | "value_label" | "object_version"> }) {
  return <span className="tabular-nums">{a.amount ? money(a.amount) : a.value_label ?? `v${a.object_version}`}</span>;
}

