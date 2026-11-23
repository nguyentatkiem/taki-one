/**
 * Idempotency-Key cho mutation. Scope: tenant + actor + route + target. Cùng key + cùng payload → replay;
 * cùng key khác payload → 409 IDEMPOTENCY_CONFLICT. Lưu 7 ngày (dài hơn cửa sổ retry).
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import { DomainError } from "@taki/contracts";
import { decideIdempotency } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { bigintReplacer } from "../http";

export function idemKey(req: FastifyRequest): string | null {
  const k = req.headers["idempotency-key"];
  if (typeof k !== "string" || !k.trim()) return null;
  if (!/^[\w:.-]{8,128}$/.test(k)) throw new DomainError("VALIDATION_FAILED", "Idempotency-Key không hợp lệ (8-128 ký tự chữ, số, : . _ -)");
  return k;
}

export async function withIdempotency(req: FastifyRequest, reply: FastifyReply, route: string, handler: () => Promise<{ status: number; body: unknown }>, opts: { required?: boolean } = {}) {
  const ctx = req.ctx;
  const key = idemKey(req);
  if (!key) {
    if (opts.required) throw new DomainError("VALIDATION_FAILED", "Thiếu header Idempotency-Key cho thao tác ghi");
    const r = await handler();
    return reply.status(r.status).send(r.body);
  }
  const scopedKey = `${ctx.tenant.id}:${ctx.user.id}:${key}`;
  const requestHash = hashPayload({ route, body: req.body ?? null, params: req.params ?? null, entity: ctx.entity?.id ?? null });
  const existing = (await ctx.q<{ request_hash: string; completed: boolean; status_code: number | null; response: unknown }>("SELECT request_hash, completed, status_code, response FROM idempotency_keys WHERE key = $1", [scopedKey]))[0];
  const d = decideIdempotency(existing ? { request_hash: existing.request_hash, completed: existing.completed } : null, requestHash);
  if (d.kind === "conflict") throw new DomainError("IDEMPOTENCY_CONFLICT");
  if (d.kind === "replay") return reply.status(existing!.status_code ?? 200).header("idempotent-replay", "true").send(existing!.response);
  if (d.kind === "in_progress") throw new DomainError("CONFLICT", "Yêu cầu cùng khoá đang được xử lý, vui lòng đợi");
  const inserted = await ctx.q("INSERT INTO idempotency_keys (tenant_id, key, actor_id, route, request_hash, completed, created_at, expires_at) VALUES ($1,$2,$3,$4,$5,false,$6,$7) ON CONFLICT DO NOTHING RETURNING key", [ctx.tenant.id, scopedKey, ctx.user.id, route, requestHash, ctx.nowIso(), new Date(ctx.now().getTime() + 7 * 86_400_000).toISOString()]);
  if (!inserted.length) throw new DomainError("CONFLICT", "Yêu cầu cùng khoá đang được xử lý, vui lòng đợi");
  try {
    const r = await handler();
    const body = JSON.parse(JSON.stringify(r.body, bigintReplacer));
    await ctx.q("UPDATE idempotency_keys SET completed = true, status_code = $2, response = $3 WHERE key = $1", [scopedKey, r.status, JSON.stringify(body)]);
    return reply.status(r.status).send(body);
  } catch (e) {
    await ctx.q("DELETE FROM idempotency_keys WHERE key = $1", [scopedKey]);
    throw e;
  }
}
