/** Tiện ích phạm vi cho route: site theo query, kiểm tra version (optimistic concurrency). */
import { DomainError } from "@taki/contracts";
import type { Ctx, SiteInfo } from "../context";

export async function siteFromQuery(ctx: Ctx, query: unknown): Promise<SiteInfo> {
  const siteId = (query as { site_id?: string } | undefined)?.site_id;
  return ctx.pickSite(siteId ?? null);
}

/** So expected_version với version hiện tại; lệch → VERSION_CONFLICT kèm version hiện tại. */
export function assertVersion(current: number, expected: number | undefined | null, what = "Tài nguyên") {
  if (expected === undefined || expected === null) throw new DomainError("VALIDATION_FAILED", "Thiếu expected_version (không hỗ trợ last-write-wins)");
  if (Number(current) !== Number(expected)) throw new DomainError("VERSION_CONFLICT", `${what} đã thay đổi (phiên bản hiện tại ${current}, bạn sửa từ ${expected})`, { context: { current_version: Number(current) } });
}

export function gatewayCtx(ctx: Ctx) {
  const p = ctx.requireProject();
  return { tenant_id: ctx.tenant.id, project_id: p.id, trace_id: ctx.traceId, now: ctx.nowIso(), two_person_rule: ctx.tenant.two_person_rule };
}

export function actorOf(ctx: Ctx) {
  return { id: ctx.user.id, name: ctx.user.name, roles: ctx.roles, type: (ctx.roles.includes("ai_service") ? "agent" : "user") as "user" | "agent" };
}
