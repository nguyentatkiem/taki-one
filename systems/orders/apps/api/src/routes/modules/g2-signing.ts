/**
 * G2 · luồng ký và bằng chứng (M13, M14; đặc tả mục 6; AC09-AC12).
 * - Chỉ gửi ký bản ĐÃ DUYỆT có approved_hash = content_hash hiện tại; người ký phải được xác minh thẩm quyền + kênh liên hệ.
 * - request key lưu ở envelope TRƯỚC khi gọi nhà cung cấp; timeout → Unknown, tra cứu theo request key trước khi gửi lại;
 *   không bao giờ có hai bộ ký song song cho một hợp đồng.
 * - Callback (webhook esign_sandbox): lưu MỌI sự kiện với kết quả; hoàn tất chỉ hợp lệ khi đủ người ký bắt buộc + hash tài liệu
 *   khớp bản đã duyệt; thiếu người ký → chưa ký đủ; envelope đã thu hồi → ignored_revoked; hash lệch → cách ly + việc cho pháp chế.
 * - Ký đủ KHÔNG tự bằng đang hiệu lực (effective_status chuyển "Chờ điều kiện hiệu lực").
 * Môi trường ký là MÔ PHỎNG (integrations.esign = not_connected, sandbox_enabled): không gửi khách thật.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Queryable } from "@taki/db";
import { DomainError, zReason } from "@taki/contracts";
import { assertTransition, newId } from "@taki/domain";
import { contentHash, signWebhook } from "@taki/domain/server";
import { writeAudit, writeOutbox, type RuntimeDeps } from "@taki/runtime";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { requireContract } from "../../lib/access";
import { approversFor } from "../../lib/approvals";
import { lite, membersLite } from "../../lib/common";
import { callExternal, lookupExternal } from "../../lib/connectors";
import { withIdempotency } from "../../lib/idempotency";
import { notify } from "../../lib/notify";
import { registerWebhookProcessor, type InboxRow } from "../../lib/webhook";
import { realtime } from "../../realtime";
import { ACTIVE_ENVELOPE, ENVELOPE_STATUS, SIGN_METHODS, cq, loadEnvelopes, loadVersions, signerCandidates, statusLabel, type ContractRow, type EnvelopeRow, type SignerRow, type VersionRow } from "./g2-common";
import { contractDetail, loadContract } from "./g2-contracts";

// ---------------------------------------------------------------- Tải envelope theo quyền hợp đồng

async function loadEnvelopeCtx(ctx: Ctx, envId: string) {
  ctx.require("contract.read");
  const env = (await ctx.q<EnvelopeRow>("SELECT * FROM signature_envelopes WHERE id = $1 OR external_id = $1", [envId]))[0];
  if (!env) throw new DomainError("NOT_FOUND");
  const v = (await ctx.q<VersionRow>("SELECT * FROM contract_versions WHERE id = $1", [env.contract_version_id]))[0];
  if (!v) throw new DomainError("NOT_FOUND");
  const c = (await requireContract(ctx, v.contract_id)) as ContractRow;
  return { env, v, c };
}

async function integrationInfo(ctx: Ctx) {
  const i = (await ctx.q<{ id: string; status: string; sandbox_enabled: boolean; provider_name: string | null; last_sync_at: unknown; last_error: string | null; note: string | null; capabilities: Record<string, any> }>("SELECT id, status, sandbox_enabled, provider_name, last_sync_at, last_error, note, capabilities FROM integrations WHERE kind = 'esign'"))[0];
  if (!i) return { status: "not_connected", sandbox_enabled: false, label: "Chưa kết nối", provider_name: null, last_sync_at: null, note: "Chưa cấu hình kết nối ký", methods: [] as string[] };
  return { status: i.status, sandbox_enabled: i.sandbox_enabled, label: i.status === "connected" ? "Đã kết nối" : i.sandbox_enabled ? "Môi trường mô phỏng · Chưa kết nối thật" : "Chưa kết nối", provider_name: i.provider_name, last_sync_at: iso(i.last_sync_at), last_error: i.last_error, note: i.note, methods: (i.capabilities?.methods as string[]) ?? [] };
}

function extIdOf(envId: string) {
  return `SBX-ENV-${envId.replace(/^env_?/, "").toUpperCase()}`;
}

/** Áp kết quả "đã tạo ở phía nhà cung cấp" (gọi thành công hoặc tra cứu thấy) cho envelope + phiên bản + hợp đồng. */
async function adoptSent(q: Queryable, ctx: Ctx, env: EnvelopeRow, externalId: string, how: string) {
  assertTransition("envelope", env.status, "sent");
  const now = ctx.nowIso();
  await q.query("UPDATE signature_envelopes SET status = 'sent', external_id = $2, sent_at = COALESCE(sent_at, $3), last_checked_at = $3, version = version + 1 WHERE id = $1", [env.id, externalId, now]);
  await q.query("UPDATE envelope_signers SET status = 'sent' WHERE envelope_id = $1 AND status = 'pending'", [env.id]);
  const v = (await q.query<{ status: string; contract_id: string; version: number }>("SELECT status, contract_id, version FROM contract_versions WHERE id = $1", [env.contract_version_id])).rows[0];
  if (v?.status === "approved") {
    assertTransition("contract_version", "approved", "signing");
    await q.query("UPDATE contract_versions SET status = 'signing' WHERE id = $1", [env.contract_version_id]);
    await q.query("UPDATE contracts SET legal_status = 'signing', updated_at = $2, version = version + 1 WHERE id = $1 AND current_version_id = $3", [v.contract_id, now, env.contract_version_id]);
  }
  await ctx.audit(q, { action: "signature.envelope_sent", object_type: "signature_envelope", object_id: env.id, summary: `Yêu cầu ký ${externalId} đã ở phía nhà cung cấp (${how}); bản v${v?.version}`, after: { status: "sent", external_id: externalId } });
  await ctx.outbox(q, { aggregate_type: "signature_envelope", aggregate_id: env.id, aggregate_version: env.version + 1, type: "SignatureEnvelopeSent", payload: { envelope_id: env.id, contract_version_id: env.contract_version_id, external_id: externalId, content_hash: env.content_hash } });
}

async function callCreate(q: Queryable, ctx: Ctx, env: EnvelopeRow, signers: { seq: number; party_role: string }[]) {
  return callExternal(q, {
    tenantId: ctx.tenant.id,
    kind: "esign",
    operation: "create_envelope",
    requestKey: env.provider_request_key,
    object: { type: "signature_envelope", id: env.id },
    actor: ctx.member.id,
    at: ctx.nowIso(),
    payload: { document_hash: env.document_hash, content_hash: env.content_hash, method: env.method, signers: signers.map((s) => ({ seq: s.seq, role: s.party_role })) },
    exec: () => ({ external_id: extIdOf(env.id), state: "sent", data: { signers: signers.map((s) => ({ seq: s.seq, status: "sent" })) } })
  });
}

async function signingView(ctx: Ctx, c: ContractRow) {
  const d = await contractDetail(ctx, c);
  const integration = await integrationInfo(ctx);
  const versions = await loadVersions(cq(ctx), c.id);
  const approved = versions.filter((v) => ["approved", "signing", "signed"].includes(v.status)).pop() ?? null;
  const active = d.envelopes.find((e) => e.active) ?? null;
  const latest = d.envelopes[0] ?? null;
  return {
    ...d,
    integration,
    methods: Object.entries(SIGN_METHODS).map(([key, m]) => ({ key, ...m, supported: integration.methods.includes(key), unsupported_reason: integration.methods.includes(key) ? null : key === "offline_upload" ? "Luồng tải bản ký ngoài hệ thống chưa bật trong bản này" : "Môi trường ký mô phỏng chưa hỗ trợ phương thức này" })),
    signing_version: approved ? { id: approved.id, version: approved.version, status: approved.status, status_label: statusLabel(approved.status), content_hash: approved.content_hash, approved_hash: approved.approved_hash, document_id: approved.document_id, document_hash: approved.document_hash, hash_locked: approved.approved_hash === approved.content_hash, is_current: approved.id === c.current_version_id } : null,
    active_envelope: active,
    latest_envelope: latest,
    simulate_enabled: ctx.config.appMode === "demo" && ctx.has("signature.send")
  };
}

// ---------------------------------------------------------------- Route

export async function registerSigningRoutes(app: FastifyInstance) {
  // M13/M14 dữ liệu luồng ký
  app.get("/api/v1/contracts/:id/signing", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const c = await loadContract(ctx, id);
    return sendOk(reply, await signingView(ctx, c), ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", version: c.version }));
  });

  // Xác minh thẩm quyền + kênh liên hệ của người ký cho hợp đồng này
  app.post("/api/v1/contracts/:id/signers/verify", async (req, reply) =>
    withIdempotency(req, reply, "POST /contracts/:id/signers/verify", async () => {
      const ctx = req.ctx;
      ctx.require("signature.verify");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ party_role: z.enum(["seller", "buyer", "witness"]), contact_id: z.string().max(80).optional(), member_id: z.string().max(80).optional(), authority_ref: z.string().trim().min(5).max(300), channel: z.enum(["email", "phone", "in_person"]), channel_verified: z.boolean(), note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const c = await loadContract(ctx, id);
      if (!body.contact_id === !body.member_id) throw new DomainError("VALIDATION_FAILED", "Chọn đúng một người ký: liên hệ khách hoặc thành viên bên bán", { fieldErrors: { contact_id: "Chọn một" } });
      let name = "";
      let title: string | null = null;
      if (body.contact_id) {
        const ct = (await ctx.q<{ full_name: string; title: string | null; email: string | null }>("SELECT full_name, title, email FROM customer_contacts WHERE id = $1 AND customer_id = $2", [body.contact_id, c.customer_id]))[0];
        if (!ct) throw new DomainError("NOT_FOUND", "Liên hệ không thuộc khách của hợp đồng");
        if (body.channel === "email" && !ct.email) throw new DomainError("VALIDATION_FAILED", "Liên hệ chưa có email để xác minh kênh", { fieldErrors: { channel: "Thiếu email" } });
        name = ct.full_name;
        title = ct.title;
      } else {
        const m = (await ctx.q<{ full_name: string; title: string | null }>("SELECT full_name, title FROM members WHERE id = $1 AND status = 'active'", [body.member_id]))[0];
        if (!m) throw new DomainError("NOT_FOUND", "Không tìm thấy thành viên");
        name = m.full_name;
        title = m.title;
      }
      const cid = newId("sck");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO contract_signer_checks (id, tenant_id, contract_id, party_role, contact_id, member_id, name, title, authority_ref, channel, channel_verified, note, verified_by, verified_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)", [cid, ctx.tenant.id, c.id, body.party_role, body.contact_id ?? null, body.member_id ?? null, name, title, body.authority_ref, body.channel, body.channel_verified, body.note ?? null, ctx.member.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "signature.signer_verified", object_type: "contract", object_id: c.id, summary: `${c.code}: xác minh thẩm quyền ${name} (${body.party_role === "buyer" ? "bên mua" : body.party_role === "seller" ? "bên bán" : "người làm chứng"}) theo ${body.authority_ref}; kênh ${body.channel}${body.channel_verified ? " đã xác nhận" : ""}`, after: { contact_id: body.contact_id ?? null, member_id: body.member_id ?? null, channel_verified: body.channel_verified } });
      });
      ctx.emit({ to: "tenant", type: "contract.updated", data: { id: c.id } });
      return { status: 200, body: { data: { check_id: cid, signer_candidates: await signerCandidates(cq(ctx), c) }, meta: ctx.meta() } };
    }, { required: true })
  );

  // Tạo yêu cầu ký (M13)
  app.post("/api/v1/signature-envelopes", async (req, reply) =>
    withIdempotency(req, reply, "POST /signature-envelopes", async () => {
      const ctx = req.ctx;
      ctx.require("signature.send");
      const body = z.strictObject({
        contract_version_id: z.string().min(1).max(80),
        content_hash: z.string().max(80).optional(),
        method: z.enum(["e_acceptance", "e_signature", "digital_signature", "offline_upload"]),
        signers: z.array(z.strictObject({ party_role: z.enum(["seller", "buyer", "witness"]), name: z.string().trim().max(200).optional(), title: z.string().trim().max(200).optional(), contact_id: z.string().max(80).optional(), member_id: z.string().max(80).optional(), seq: z.number().int().min(1).max(10), required: z.boolean().optional() })).min(2).max(6),
        deadline: z.string().max(40),
        sequential: z.boolean().optional()
      }).parse(req.body ?? {});
      const v = (await ctx.q<VersionRow>("SELECT * FROM contract_versions WHERE id = $1", [body.contract_version_id]))[0];
      if (!v) throw new DomainError("NOT_FOUND");
      const c = await loadContract(ctx, v.contract_id);
      // Chỉ bản đã duyệt, hash khớp bản duyệt, là bản hiện hành (AC07)
      if (v.id !== c.current_version_id || v.status === "superseded") throw new DomainError("APPROVAL_STALE", `Phiên bản v${v.version} đã bị thay thế; không gửi ký bằng bản cũ`, { context: { current_version_id: c.current_version_id } });
      if (v.status !== "approved" || !v.approved_hash || v.approved_hash !== v.content_hash) throw new DomainError("GATE_FAILED", `Chỉ gửi ký bản đã được duyệt (v${v.version} đang ${statusLabel(v.status)})`, { context: { missing: [{ key: "approved_version", label: "Phiên bản đã duyệt, hash khớp bản duyệt" }] } });
      if (body.content_hash && body.content_hash !== v.content_hash) throw new DomainError("CONTENT_HASH_MISMATCH", "Bản bạn đang xem khác bản đã duyệt hiện tại; tải lại trước khi gửi ký");
      if (!v.document_id || !v.document_hash) throw new DomainError("GATE_FAILED", "Chưa có tài liệu đã khoá cho phiên bản này");
      const integration = await integrationInfo(ctx);
      if (!integration.methods.includes(body.method)) throw new DomainError("CAPABILITY_UNAVAILABLE", `${SIGN_METHODS[body.method].label}: ${body.method === "offline_upload" ? "luồng tải bản ký ngoài hệ thống chưa bật" : "môi trường ký hiện tại chưa hỗ trợ"}`);
      // Không gửi hai bộ ký song song (AC09)
      const versions = await loadVersions(cq(ctx), c.id);
      const running = (await ctx.q<{ id: string; status: string }>("SELECT id, status FROM signature_envelopes WHERE contract_version_id = ANY($1) AND status = ANY($2)", [versions.map((x) => x.id), ACTIVE_ENVELOPE]))[0];
      if (running) {
        if (running.status === "unknown" || running.status === "creating") throw new DomainError("OUTCOME_UNKNOWN", "Yêu cầu ký trước chưa rõ kết quả. Tra soát theo mã yêu cầu trước khi tạo lại; không gửi hai bộ ký song song.", { context: { envelope_id: running.id } });
        throw new DomainError("CONFLICT", "Hợp đồng đang có yêu cầu ký chưa kết thúc; thu hồi trước khi tạo yêu cầu mới", { context: { envelope_id: running.id } });
      }
      const deadline = new Date(/^\d{4}-\d{2}-\d{2}$/.test(body.deadline) ? `${body.deadline}T17:00:00+07:00` : body.deadline);
      if (Number.isNaN(deadline.getTime()) || deadline.getTime() <= ctx.now().getTime()) throw new DomainError("VALIDATION_FAILED", "Thời hạn ký phải ở tương lai", { fieldErrors: { deadline: "Thời hạn không hợp lệ" } });
      // Người ký: nguồn dữ liệu máy chủ, đã xác minh thẩm quyền + kênh
      const cands = await signerCandidates(cq(ctx), c);
      const seqs = new Set<number>();
      const problems: { key: string; label: string }[] = [];
      const signers = body.signers.map((s) => {
        if (seqs.has(s.seq)) throw new DomainError("VALIDATION_FAILED", "Thứ tự ký bị trùng", { fieldErrors: { [`signers.${s.seq}`]: "Trùng thứ tự" } });
        seqs.add(s.seq);
        const cand = cands.find((x) => (s.contact_id && x.contact_id === s.contact_id) || (s.member_id && x.member_id === s.member_id));
        if (!cand) {
          problems.push({ key: `signer_${s.seq}`, label: `Người ký bước ${s.seq}: không thuộc danh sách người có thể ký của hợp đồng` });
          return null;
        }
        if (s.party_role !== cand.party_role && s.party_role !== "witness") problems.push({ key: `signer_${s.seq}_role`, label: `Người ký bước ${s.seq} (${cand.name}) không thuộc ${s.party_role === "buyer" ? "bên mua" : "bên bán"}` });
        if (!cand.authority_verified) problems.push({ key: `signer_${s.seq}_authority`, label: `${cand.name}: chưa xác minh thẩm quyền ký` });
        if (!cand.channel_ok) problems.push({ key: `signer_${s.seq}_channel`, label: `${cand.name}: chưa có kênh liên hệ đã xác minh` });
        return { ...s, cand };
      });
      const valid = signers.filter(Boolean) as NonNullable<(typeof signers)[number]>[];
      if (!valid.some((s) => s.party_role === "seller")) problems.push({ key: "seller", label: "Thiếu người ký bên bán" });
      if (!valid.some((s) => s.party_role === "buyer")) problems.push({ key: "buyer", label: "Thiếu người ký bên mua" });
      if (problems.length) throw new DomainError("GATE_FAILED", "Người ký chưa đủ điều kiện gửi ký", { context: { missing: problems } });
      // Bước 1: lưu envelope + request key TRƯỚC khi gọi nhà cung cấp
      const envId = newId("env");
      const requestKey = `envk_${envId}`;
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO signature_envelopes (id, tenant_id, contract_version_id, content_hash, document_hash, provider, provider_request_key, external_id, method, status, sequential, deadline, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,'esign_sandbox',$6,NULL,$7,'creating',$8,$9,$10,$11,1)", [envId, ctx.tenant.id, v.id, v.content_hash, v.document_hash, requestKey, body.method, body.sequential ?? true, deadline.toISOString(), ctx.member.id, now]);
        for (const s of valid.sort((a, b) => a.seq - b.seq)) {
          await q.query("INSERT INTO envelope_signers (id, tenant_id, envelope_id, seq, party_role, required, name, title, email_masked, contact_id, member_id, authority_verified, authority_ref, verified_by, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true,$12,$13,'pending')", [`${envId}_s${s.seq}`, ctx.tenant.id, envId, s.seq, s.party_role, s.required ?? true, s.cand.name, s.cand.title, s.cand.email_masked, s.cand.contact_id, s.cand.member_id, s.cand.authority_ref, s.cand.verified_by ?? ctx.member.id]);
        }
        await ctx.audit(q, { action: "signature.envelope_requested", object_type: "signature_envelope", object_id: envId, summary: `${c.code} v${v.version}: tạo yêu cầu ký (${SIGN_METHODS[body.method].label}), mã yêu cầu ${requestKey}, hash ${v.content_hash.slice(0, 19)}…`, after: { request_key: requestKey, signers: valid.map((s) => ({ seq: s.seq, role: s.party_role, name: s.cand.name })) } });
      });
      // Bước 2: gọi nhà cung cấp (mô phỏng). Timeout → Unknown, không tạo request key mới.
      const env = (await ctx.q<EnvelopeRow>("SELECT * FROM signature_envelopes WHERE id = $1", [envId]))[0];
      const outcome = await ctx.tx(async (q) => {
        const r = await callCreate(q, ctx, env, valid);
        if (r.outcome === "ok") await adoptSent(q, ctx, env, r.external_id!, "tạo thành công");
        else if (r.outcome === "timeout") {
          assertTransition("envelope", "creating", "unknown");
          await q.query("UPDATE signature_envelopes SET status = 'unknown', version = version + 1 WHERE id = $1", [envId]);
          await ctx.audit(q, { action: "signature.envelope_unknown", object_type: "signature_envelope", object_id: envId, summary: `Hết thời gian chờ nhà cung cấp; trạng thái Chưa rõ. Tra soát theo mã ${requestKey} trước khi gửi lại`, after: { status: "unknown" } });
        } else {
          assertTransition("envelope", "creating", "failed");
          await q.query("UPDATE signature_envelopes SET status = 'failed', version = version + 1 WHERE id = $1", [envId]);
          await ctx.audit(q, { action: "signature.envelope_failed", object_type: "signature_envelope", object_id: envId, summary: `Nhà cung cấp trả lỗi khi tạo yêu cầu ký: ${r.error}`, after: { status: "failed" } });
        }
        return r.outcome;
      });
      ctx.emit({ to: "tenant", type: "signature.updated", data: { id: envId } });
      ctx.emit({ to: "tenant", type: "contract.updated", data: { id: c.id } });
      const [out] = await loadEnvelopes(cq(ctx), [v.id]).then((xs) => xs.filter((x) => x.id === envId));
      return { status: 201, body: { data: { envelope: out, outcome, message: outcome === "ok" ? "Đã gửi yêu cầu ký (môi trường mô phỏng)" : outcome === "timeout" ? "Chưa rõ kết quả: tra soát theo mã yêu cầu trước khi gửi lại" : "Nhà cung cấp báo lỗi; có thể tạo lại sau khi kiểm tra" }, meta: ctx.meta() } };
    }, { required: true })
  );

  // Kiểm tra trạng thái / tra soát theo request key (M14)
  app.post("/api/v1/signature-envelopes/:id/check", async (req, reply) =>
    withIdempotency(req, reply, "POST /signature-envelopes/:id/check", async () => {
      const ctx = req.ctx;
      ctx.requireAny("signature.send", "signature.verify");
      const { id } = req.params as { id: string };
      const { env, c } = await loadEnvelopeCtx(ctx, id);
      const res = await ctx.tx(async (q) => {
        const lk = await lookupExternal<Record<string, any>>(q, { tenantId: ctx.tenant.id, kind: "esign", operation: "create_envelope", requestKey: env.provider_request_key, object: { type: "signature_envelope", id: env.id }, actor: ctx.member.id, at: ctx.nowIso() });
        await q.query("UPDATE signature_envelopes SET last_checked_at = $2 WHERE id = $1", [env.id, ctx.nowIso()]);
        let adopted = false;
        if ((env.status === "unknown" || env.status === "creating") && lk.found && lk.external_id) {
          await adoptSent(q, ctx, env, lk.external_id, "tra soát theo mã yêu cầu");
          adopted = true;
        } else await ctx.audit(q, { action: "signature.envelope_checked", object_type: "signature_envelope", object_id: env.id, summary: `Tra soát ${env.provider_request_key}: ${lk.found ? `nhà cung cấp có yêu cầu ${lk.external_id} (${lk.state})` : "nhà cung cấp chưa nhận yêu cầu"}` });
        return { found: lk.found, provider_state: lk.state, external_id: lk.external_id, adopted };
      });
      ctx.emit({ to: "tenant", type: "signature.updated", data: { id: env.id } });
      const after = (await ctx.q<{ status: string }>("SELECT status FROM signature_envelopes WHERE id = $1", [env.id]))[0];
      const canRetry = (after.status === "unknown" || after.status === "creating") && !res.found;
      return { status: 200, body: { data: { ...res, status: after.status, status_label: ENVELOPE_STATUS[after.status]?.label, can_retry: canRetry, message: res.adopted ? "Tra soát thấy yêu cầu ký đã được tạo; cập nhật Đã gửi ký, không tạo bộ ký thứ hai" : canRetry ? "Nhà cung cấp chưa nhận yêu cầu; có thể gửi lại với CÙNG mã yêu cầu" : res.found ? `Trạng thái phía nhà cung cấp: ${res.provider_state}` : "Không tìm thấy ở nhà cung cấp", detail: await signingView(ctx, await loadContract(ctx, c.id)) }, meta: ctx.meta() } };
    }, { required: true })
  );

  // Gửi lại cùng request key sau khi tra soát không thấy (AC09)
  app.post("/api/v1/signature-envelopes/:id/retry", async (req, reply) =>
    withIdempotency(req, reply, "POST /signature-envelopes/:id/retry", async () => {
      const ctx = req.ctx;
      ctx.require("signature.send");
      const { id } = req.params as { id: string };
      const { env, c } = await loadEnvelopeCtx(ctx, id);
      if (env.status !== "unknown" && env.status !== "creating") throw new DomainError("CONFLICT", `Yêu cầu ký đang ${ENVELOPE_STATUS[env.status]?.label ?? env.status}; chỉ gửi lại khi Chưa rõ kết quả`);
      const signers = (await ctx.q<SignerRow>("SELECT * FROM envelope_signers WHERE envelope_id = $1 ORDER BY seq", [env.id]));
      const outcome = await ctx.tx(async (q) => {
        // Luôn tra cứu trước khi tạo lại
        const lk = await lookupExternal(q, { tenantId: ctx.tenant.id, kind: "esign", operation: "create_envelope", requestKey: env.provider_request_key, object: { type: "signature_envelope", id: env.id }, actor: ctx.member.id, at: ctx.nowIso() });
        if (lk.found && lk.external_id) {
          await adoptSent(q, ctx, env, lk.external_id, "tra soát trước khi gửi lại");
          return "found";
        }
        const r = await callCreate(q, ctx, env, signers);
        if (r.outcome === "ok") await adoptSent(q, ctx, env, r.external_id!, "gửi lại cùng mã yêu cầu");
        else if (r.outcome === "error") {
          assertTransition("envelope", env.status, "failed");
          await q.query("UPDATE signature_envelopes SET status = 'failed', version = version + 1 WHERE id = $1", [env.id]);
        } else if (env.status === "creating") await q.query("UPDATE signature_envelopes SET status = 'unknown', version = version + 1 WHERE id = $1", [env.id]);
        await ctx.audit(q, { action: "signature.envelope_retried", object_type: "signature_envelope", object_id: env.id, summary: `Gửi lại yêu cầu ký với cùng mã ${env.provider_request_key}: ${r.outcome}` });
        return r.outcome;
      });
      ctx.emit({ to: "tenant", type: "signature.updated", data: { id: env.id } });
      return { status: 200, body: { data: { outcome, request_key: env.provider_request_key, detail: await signingView(ctx, await loadContract(ctx, c.id)) }, meta: ctx.meta() } };
    }, { required: true })
  );

  // Thu hồi envelope (có lý do); phiên bản đang ký → Đã thu hồi (tạo phiên bản mới để ký lại)
  app.post("/api/v1/signature-envelopes/:id/void", async (req, reply) =>
    withIdempotency(req, reply, "POST /signature-envelopes/:id/void", async () => {
      const ctx = req.ctx;
      ctx.require("signature.send");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason }).parse(req.body ?? {});
      const { env, v, c } = await loadEnvelopeCtx(ctx, id);
      if (env.status === "unknown" || env.status === "creating") throw new DomainError("OUTCOME_UNKNOWN", "Yêu cầu ký chưa rõ kết quả: tra soát trước khi thu hồi");
      if (!["sent", "partially_signed"].includes(env.status)) throw new DomainError("CONFLICT", `Yêu cầu ký đang ${ENVELOPE_STATUS[env.status]?.label ?? env.status}: không thu hồi được`);
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        assertTransition("envelope", env.status, "voided");
        await callExternal(q, { tenantId: ctx.tenant.id, kind: "esign", operation: "void_envelope", requestKey: `${env.provider_request_key}:void`, object: { type: "signature_envelope", id: env.id }, actor: ctx.member.id, at: now, payload: { external_id: env.external_id, reason: body.reason }, exec: () => ({ external_id: env.external_id ?? env.id, state: "voided", data: {} }) });
        await q.query("UPDATE sandbox_external SET state = 'voided', updated_at = $2 WHERE connector = 'esign' AND request_key = $1", [env.provider_request_key, now]);
        await q.query("UPDATE signature_envelopes SET status = 'voided', voided_at = $2, void_reason = $3, version = version + 1 WHERE id = $1", [env.id, now, body.reason]);
        if (v.status === "signing") {
          assertTransition("contract_version", "signing", "revoked");
          await q.query("UPDATE contract_versions SET status = 'revoked' WHERE id = $1", [v.id]);
          await q.query("UPDATE contracts SET legal_status = 'revoked', updated_at = $2, version = version + 1 WHERE id = $1 AND current_version_id = $3", [c.id, now, v.id]);
        }
        await ctx.audit(q, { action: "signature.envelope_voided", object_type: "signature_envelope", object_id: env.id, summary: `Thu hồi yêu cầu ký ${env.external_id ?? env.id} của ${c.code} v${v.version}; callback đến muộn sẽ được lưu nhưng không khôi phục bản này`, reason: body.reason, before: { status: env.status }, after: { status: "voided" } });
        await ctx.outbox(q, { aggregate_type: "signature_envelope", aggregate_id: env.id, aggregate_version: env.version + 1, type: "SignatureEnvelopeVoided", payload: { envelope_id: env.id, contract_version_id: v.id, reason: body.reason } });
      });
      ctx.emit({ to: "tenant", type: "signature.updated", data: { id: env.id } });
      ctx.emit({ to: "tenant", type: "contract.updated", data: { id: c.id } });
      return { status: 200, body: { data: await signingView(ctx, await loadContract(ctx, c.id)), meta: ctx.meta() } };
    }, { required: true })
  );

  // MÔ PHỎNG diễn tiến ký (chỉ chế độ demo): gửi sự kiện qua đường webhook thật (HMAC) để xử lý như callback nhà cung cấp
  app.post("/api/v1/signature-envelopes/:id/simulate", async (req, reply) =>
    withIdempotency(req, reply, "POST /signature-envelopes/:id/simulate", async () => {
      const ctx = req.ctx;
      ctx.require("signature.send");
      if (ctx.config.appMode !== "demo") throw new DomainError("CAPABILITY_UNAVAILABLE", "Mô phỏng ký chỉ có ở chế độ demo");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ action: z.enum(["sign", "decline", "complete", "expire"]), signer_seq: z.number().int().min(1).max(10).optional(), tamper_hash: z.boolean().optional(), reason: z.string().trim().max(300).optional() }).parse(req.body ?? {});
      const { env, c } = await loadEnvelopeCtx(ctx, id);
      const signers = await ctx.q<SignerRow>("SELECT * FROM envelope_signers WHERE envelope_id = $1 ORDER BY seq", [env.id]);
      if ((body.action === "sign" || body.action === "decline") && !signers.some((s) => s.seq === body.signer_seq)) throw new DomainError("VALIDATION_FAILED", "Chọn người ký theo thứ tự", { fieldErrors: { signer_seq: "Không có người ký thứ tự này" } });
      const merchant = (await ctx.q<{ merchant_account: string }>("SELECT merchant_account FROM provider_accounts WHERE provider = 'esign_sandbox' AND tenant_id = $1 AND status = 'active' LIMIT 1", [ctx.tenant.id]))[0];
      if (!merchant) throw new DomainError("CAPABILITY_UNAVAILABLE", "Chưa có tài khoản môi trường ký mô phỏng");
      const now = ctx.nowIso();
      const docHash = body.tamper_hash ? contentHash({ tampered: env.id, at: now }) : env.document_hash;
      const base = { external_envelope_id: env.external_id, request_key: env.provider_request_key };
      const events: { type: string; data: Record<string, unknown> }[] = [];
      if (body.action === "sign") {
        events.push({ type: "signer.signed", data: { ...base, signer_seq: body.signer_seq, signed_at: now, document_hash: env.document_hash } });
        const after = signers.map((s) => (s.seq === body.signer_seq ? "signed" : s.status));
        if (signers.every((s, i) => !s.required || after[i] === "signed")) events.push({ type: "envelope.completed", data: { ...base, signed_at: now, document_hash: docHash, evidence_id: `SBX-EVD-${env.id.replace(/^env_?/, "").toUpperCase()}` } });
      } else if (body.action === "decline") events.push({ type: "signer.declined", data: { ...base, signer_seq: body.signer_seq, reason: body.reason ?? "Người ký từ chối (mô phỏng)" } });
      else if (body.action === "complete") events.push({ type: "envelope.completed", data: { ...base, signed_at: now, document_hash: docHash, evidence_id: `SBX-EVD-${env.id.replace(/^env_?/, "").toUpperCase()}` } });
      else events.push({ type: "envelope.expired", data: { ...base } });
      // Phía "nhà cung cấp" mô phỏng ghi nhận diễn tiến (để tra cứu theo request key phản ánh đúng)
      await ctx.tx(async (q) => {
        const st = body.action === "decline" ? "declined" : body.action === "expire" ? "expired" : events.some((e) => e.type === "envelope.completed") ? "completed" : "partially_signed";
        const provSigners = signers.map((s) => ({ seq: s.seq, status: s.seq === body.signer_seq ? (body.action === "decline" ? "declined" : body.action === "sign" ? "signed" : s.status) : s.status === "signed" ? "signed" : s.status === "declined" ? "declined" : "sent", signed_at: s.seq === body.signer_seq && body.action === "sign" ? now : iso(s.signed_at) }));
        if (env.status !== "voided") await q.query("UPDATE sandbox_external SET state = $3, payload = payload || $4::jsonb, updated_at = $5 WHERE connector = 'esign' AND request_key = $1 AND tenant_id = $2", [env.provider_request_key, ctx.tenant.id, st, JSON.stringify({ last_event: body.action, signers: provSigners }), now]);
        await ctx.audit(q, { action: "signature.simulated", object_type: "signature_envelope", object_id: env.id, summary: `MÔ PHỎNG: ${body.action}${body.signer_seq ? ` người ký ${body.signer_seq}` : ""}${body.tamper_hash ? " (hash tài liệu bị sửa)" : ""} cho ${c.code}` });
      });
      const secret = ctx.config.webhookSecrets.esign_sandbox;
      const delivered: { event_id: string; type: string; http_status: number; inbox_id: string | null }[] = [];
      for (const e of events) {
        const eventId = `sbx_evt_${newId("e")}`;
        const raw = JSON.stringify({ id: eventId, type: e.type, created: Math.floor(ctx.now().getTime() / 1000), merchant_account: merchant.merchant_account, data: e.data });
        const res = await app.inject({ method: "POST", url: "/api/v1/webhooks/esign_sandbox", payload: raw, headers: { "content-type": "application/json", "x-taki-signature": signWebhook(secret, raw, Math.floor(ctx.now().getTime() / 1000)) } });
        let inbox: string | null = null;
        try {
          inbox = res.json()?.data?.inbox_id ?? null;
        } catch {
          inbox = null;
        }
        delivered.push({ event_id: eventId, type: e.type, http_status: res.statusCode, inbox_id: inbox });
      }
      return { status: 202, body: { data: { simulated: true, delivered, note: "Sự kiện mô phỏng đã vào hàng chờ webhook (lưu inbox trước, xử lý bất đồng bộ). Tải lại sau vài giây." }, meta: ctx.meta() } };
    }, { required: true })
  );
}

// ---------------------------------------------------------------- Xử lý callback ký (webhook esign_sandbox)

function publish(tenantId: string, type: string, data: Record<string, unknown>, at: string) {
  try {
    realtime.publish(tenantId, realtime.onlineMembers(tenantId), { type, data, at });
  } catch {
    // realtime không bắt buộc (worker riêng tiến trình)
  }
}

export async function processEsignEvent(q: Queryable, ev: InboxRow, deps: RuntimeDeps): Promise<string> {
  const now = deps.clock.nowIso();
  const p = ev.payload;
  const data = (p.data ?? {}) as Record<string, any>;
  const trace = `trc_${ev.id}`;
  const redacted = { type: p.type, external_envelope_id: data.external_envelope_id ?? null, signer_seq: data.signer_seq ?? null, document_hash: data.document_hash ?? null, signed_at: data.signed_at ?? null };
  const env = (await q.query<EnvelopeRow>("SELECT * FROM signature_envelopes WHERE (external_id = $1 AND $1 <> '') OR (provider_request_key = $2 AND $2 <> '') ORDER BY created_at DESC LIMIT 1", [String(data.external_envelope_id ?? ""), String(data.request_key ?? "")])).rows[0];
  const record = async (outcome: string, note: string | null, envelopeId: string | null) => {
    await q.query("INSERT INTO signature_events (id, tenant_id, envelope_id, provider, event_id, event_type, payload_redacted, outcome, note, received_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (provider, event_id) DO NOTHING", [newId("sevt"), ev.tenant_id, envelopeId, ev.provider, ev.event_id, ev.event_type, JSON.stringify(redacted), outcome, note, now]);
    return outcome;
  };
  const audit = (object_id: string, action: string, summary: string, extra: { before?: unknown; after?: unknown } = {}) => writeAudit(q, { tenant_id: ev.tenant_id, actor_id: "system:esign", actor_name: "Callback ký (mô phỏng)", actor_type: "system", action, object_type: "signature_envelope", object_id, summary, trace_id: trace, at: now, ...extra });
  if (!env) return record("rejected", "Không tìm thấy yêu cầu ký theo mã nhà cung cấp", null);
  const v = (await q.query<VersionRow>("SELECT * FROM contract_versions WHERE id = $1", [env.contract_version_id])).rows[0];
  const c = (await q.query<ContractRow>("SELECT * FROM contracts WHERE id = $1", [v.contract_id])).rows[0];
  const signers = (await q.query<SignerRow>("SELECT * FROM envelope_signers WHERE envelope_id = $1 ORDER BY seq", [env.id])).rows;
  const label = `${c.code} v${v.version}`;
  const done = (outcome: string) => {
    publish(ev.tenant_id, "signature.updated", { id: env.id, contract_id: c.id }, now);
    return outcome;
  };

  // Envelope đã thu hồi / bản đã bị thay thế: lưu sự kiện, KHÔNG khôi phục bản cũ (AC11)
  if (env.status === "voided" || ["superseded", "revoked"].includes(v.status) || c.current_version_id !== v.id) {
    await record("ignored_revoked", `Yêu cầu ký đã thu hồi${env.void_reason ? ` (${env.void_reason})` : ""}: sự kiện ${p.type} được lưu nhưng không khôi phục ${label}`, env.id);
    await audit(env.id, "signature.callback_ignored_revoked", `Callback ${p.type} đến sau khi thu hồi ${label}: chỉ lưu, không đổi trạng thái`);
    return done("ignored_revoked");
  }
  if (env.status === "completed") return done(await record("duplicate", "Yêu cầu ký đã hoàn tất trước đó", env.id));
  if (["declined", "expired", "failed"].includes(env.status)) return done(await record("ignored_stale", `Yêu cầu ký đã ${ENVELOPE_STATUS[env.status].label.toLowerCase()}`, env.id));

  // Nguồn báo đã tạo trong khi bên mình đang Chưa rõ: nhận external id rồi xử lý tiếp (không tạo bộ ký mới)
  if (env.status === "unknown" || env.status === "creating") {
    const ext = String(data.external_envelope_id ?? "") || extIdOf(env.id);
    assertTransition("envelope", env.status, "sent");
    await q.query("UPDATE signature_envelopes SET status = 'sent', external_id = $2, sent_at = COALESCE(sent_at, $3), version = version + 1 WHERE id = $1", [env.id, ext, now]);
    await q.query("UPDATE envelope_signers SET status = 'sent' WHERE envelope_id = $1 AND status = 'pending'", [env.id]);
    if (v.status === "approved") {
      await q.query("UPDATE contract_versions SET status = 'signing' WHERE id = $1", [v.id]);
      await q.query("UPDATE contracts SET legal_status = 'signing', updated_at = $2, version = version + 1 WHERE id = $1", [c.id, now]);
      v.status = "signing";
    }
    env.status = "sent";
    await audit(env.id, "signature.envelope_adopted", `Callback xác nhận yêu cầu ký ${ext} đã tạo (trước đó Chưa rõ)`);
  }

  const legal = await approversFor(q, ["legal"], c.legal_entity_id, null);
  const workItem = async (kind: string, title: string, priority: string) => {
    await q.query(
      `INSERT INTO work_items (id, tenant_id, legal_entity_id, kind, title, object_type, object_id, object_code, order_id, assignee_role, priority, due_at, status, status_label, link, dedupe_key, created_at)
       VALUES ($1,$2,$3,$4,$5,'contract',$6,$7,(SELECT order_id FROM contract_orders WHERE contract_id = $6 LIMIT 1),'legal',$8,$9,'open',$10,$11,$12,$13) ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`,
      [newId("wi"), ev.tenant_id, c.legal_entity_id, kind, title, c.id, c.code, priority, new Date(Date.parse(now) + 86_400_000).toISOString(), "Cần pháp chế kiểm tra", `/contracts/${c.id}/signing`, `${kind}:${env.id}:${ev.event_id}`, now]
    );
    await notify(q, { tenant_id: ev.tenant_id, member_ids: legal, category: "contract", kind, title, link: `/contracts/${c.id}/signing`, object_type: "contract", object_id: c.id, actor_member_id: null, at: now, priority: priority as any, dedupe_key: `${kind}:${env.id}:${ev.event_id}` });
  };

  if (p.type === "signer.signed") {
    const s = signers.find((x) => x.seq === Number(data.signer_seq));
    if (!s) return done(await record("rejected", `Không có người ký thứ tự ${data.signer_seq}`, env.id));
    if (s.status === "signed") return done(await record("duplicate", `${s.name} đã ký trước đó`, env.id));
    if (s.status === "declined") return done(await record("ignored_stale", `${s.name} đã từ chối ký trước đó`, env.id));
    const at = typeof data.signed_at === "string" && !Number.isNaN(Date.parse(data.signed_at)) ? data.signed_at : now;
    await q.query("UPDATE envelope_signers SET status = 'signed', signed_at = $2 WHERE id = $1", [s.id, at]);
    if (env.status === "sent") {
      assertTransition("envelope", "sent", "partially_signed");
      await q.query("UPDATE signature_envelopes SET status = 'partially_signed', version = version + 1 WHERE id = $1", [env.id]);
    }
    await record("applied", `${s.name} (${s.party_role === "buyer" ? "bên mua" : "bên bán"}) đã ký`, env.id);
    await audit(env.id, "signature.signer_signed", `${label}: ${s.name} đã ký (bước ${s.seq})`);
    return done("applied");
  }

  if (p.type === "signer.declined") {
    const s = signers.find((x) => x.seq === Number(data.signer_seq));
    if (!s) return done(await record("rejected", `Không có người ký thứ tự ${data.signer_seq}`, env.id));
    const reason = String(data.reason ?? "Người ký từ chối").slice(0, 300);
    await q.query("UPDATE envelope_signers SET status = 'declined', decline_reason = $2 WHERE id = $1", [s.id, reason]);
    assertTransition("envelope", env.status, "declined");
    await q.query("UPDATE signature_envelopes SET status = 'declined', version = version + 1 WHERE id = $1", [env.id]);
    if (v.status === "signing") {
      assertTransition("contract_version", "signing", "rejected");
      await q.query("UPDATE contract_versions SET status = 'rejected' WHERE id = $1", [v.id]);
      await q.query("UPDATE contracts SET legal_status = 'rejected', updated_at = $2, version = version + 1 WHERE id = $1", [c.id, now]);
    }
    await record("applied", `${s.name} từ chối ký: ${reason}`, env.id);
    await audit(env.id, "signature.signer_declined", `${label}: ${s.name} từ chối ký`, { after: { reason } });
    await workItem("signature_declined", `${c.code}: ${s.name} từ chối ký`, "high");
    return done("applied");
  }

  if (p.type === "envelope.expired") {
    assertTransition("envelope", env.status, "expired");
    await q.query("UPDATE signature_envelopes SET status = 'expired', version = version + 1 WHERE id = $1", [env.id]);
    if (v.status === "signing") {
      await q.query("UPDATE contract_versions SET status = 'expired' WHERE id = $1", [v.id]);
      await q.query("UPDATE contracts SET legal_status = 'expired', updated_at = $2, version = version + 1 WHERE id = $1", [c.id, now]);
    }
    await record("applied", "Yêu cầu ký hết hạn", env.id);
    await audit(env.id, "signature.envelope_expired", `${label}: yêu cầu ký hết hạn`);
    return done("applied");
  }

  if (p.type === "envelope.completed") {
    const docHash = String(data.document_hash ?? "");
    const expected = env.document_hash ?? v.document_hash ?? "";
    const required = signers.filter((s) => s.required);
    const tsOf = () => Object.fromEntries(signers.map((s) => [`${s.seq}_${s.party_role}`, iso(s.signed_at)]));
    // Hash trước: tệp sai hash luôn bị cách ly, kể cả khi đủ người ký
    // Hash tài liệu không khớp bản đã duyệt → cách ly, không ghi bằng chứng hợp lệ (AC12)
    if (!docHash || docHash !== expected || env.content_hash !== v.content_hash || v.approved_hash !== v.content_hash) {
      const qDoc = newId("doc");
      await q.query(
        `INSERT INTO documents (id, tenant_id, legal_entity_id, kind, object_type, object_id, file_name, mime, size_bytes, sha256, storage_key, scan_status, quarantined, legal_hold, retention_policy, is_simulated, uploaded_by, created_at)
         VALUES ($1,$2,$3,'signed_file','signature_envelope',$4,$5,'application/pdf',61000,$6,$7,'clean',true,true,'Giữ nguyên để kiểm tra',true,NULL,$8)`,
        [qDoc, ev.tenant_id, c.legal_entity_id, env.id, `${c.code}_v${v.version}_signed_CACH_LY.pdf`, docHash || "missing", `generated:signed:${env.id}:quarantine:${ev.event_id}`, now]
      );
      await q.query("INSERT INTO signature_evidence (id, tenant_id, envelope_id, provider_id, document_hash, expected_hash, document_id, verification_status, evidence_ref, timestamps, checked_by, verified_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'hash_mismatch',$8,$9,'system',NULL,$10)", [newId("sev"), ev.tenant_id, env.id, data.evidence_id ?? null, docHash || "missing", expected, qDoc, `Hash tệp ký không khớp bản đã duyệt; tệp bị cách ly (${ev.event_id})`, JSON.stringify(tsOf()), now]);
      await record("quarantined", "Hash tài liệu ký không khớp bản đã duyệt: cách ly tệp, chờ pháp chế kiểm tra", env.id);
      await audit(env.id, "signature.hash_mismatch", `${label}: tệp ký có hash khác bản đã duyệt; cách ly, không ghi bằng chứng hợp lệ`, { after: { expected, received: docHash || null } });
      await workItem("signature_quarantine", `${c.code}: tệp ký không khớp hash bản đã duyệt (đã cách ly)`, "urgent");
      return done("quarantined");
    }
    // Thiếu người ký theo sổ của mình: đọc trạng thái hiện tại ở nhà cung cấp (theo request key) để đối chiếu, không suy theo thứ tự đến
    let missing = required.filter((s) => s.status !== "signed");
    if (missing.length) {
      const lk = await lookupExternal<{ signers?: { seq: number; status: string; signed_at?: string | null }[] }>(q, { tenantId: ev.tenant_id, kind: "esign", operation: "create_envelope", requestKey: env.provider_request_key, object: { type: "signature_envelope", id: env.id }, actor: null, at: now }).catch(() => null);
      for (const s of missing) {
        const ps = (lk?.data?.signers ?? []).find((x) => x.seq === s.seq && x.status === "signed");
        if (!ps) continue;
        const at = ps.signed_at && !Number.isNaN(Date.parse(ps.signed_at)) ? ps.signed_at : now;
        await q.query("UPDATE envelope_signers SET status = 'signed', signed_at = $2 WHERE id = $1 AND status <> 'signed'", [s.id, at]);
        s.status = "signed";
        s.signed_at = at;
        await audit(env.id, "signature.signer_reconciled", `${label}: đối chiếu nhà cung cấp, ${s.name} đã ký (sự kiện ký đến sau sự kiện hoàn tất)`);
      }
      missing = required.filter((s) => s.status !== "signed");
    }
    // Thiếu người ký bắt buộc → giữ chưa ký đủ, không mở cổng hiệu lực (AC10)
    if (missing.length) {
      await q.query("INSERT INTO signature_evidence (id, tenant_id, envelope_id, provider_id, document_hash, expected_hash, document_id, verification_status, evidence_ref, timestamps, checked_by, verified_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,NULL,'incomplete_signers',$7,$8,'system',NULL,$9)", [newId("sev"), ev.tenant_id, env.id, data.evidence_id ?? null, docHash || "missing", expected, `Sự kiện hoàn tất ${ev.event_id} thiếu: ${missing.map((s) => s.name).join(", ")}`, JSON.stringify(tsOf()), now]);
      await record("incomplete", `Báo hoàn tất nhưng còn thiếu người ký bắt buộc: ${missing.map((s) => s.name).join(", ")}`, env.id);
      await audit(env.id, "signature.completion_incomplete", `${label}: sự kiện hoàn tất bị từ chối vì thiếu ${missing.length} người ký; giữ Chưa ký đủ`);
      await workItem("signature_incomplete", `${c.code}: báo hoàn tất nhưng thiếu người ký`, "high");
      return done("incomplete");
    }
    // Hợp lệ: bằng chứng, tệp ký giữ nguyên, phiên bản ký đủ (KHÔNG tự hiệu lực)
    const signedDoc = newId("doc");
    await q.query(
      `INSERT INTO documents (id, tenant_id, legal_entity_id, kind, object_type, object_id, file_name, mime, size_bytes, sha256, storage_key, scan_status, quarantined, legal_hold, retention_policy, is_simulated, uploaded_by, created_at)
       VALUES ($1,$2,$3,'signed_file','signature_envelope',$4,$5,'application/pdf',61000,$6,$7,'clean',false,true,'Theo cấu hình chủ quy trình',true,NULL,$8)`,
      [signedDoc, ev.tenant_id, c.legal_entity_id, env.id, `${c.code}_v${v.version}_signed.pdf`, expected, `generated:signed:${env.id}`, now]
    );
    await q.query("INSERT INTO signature_evidence (id, tenant_id, envelope_id, provider_id, document_hash, expected_hash, document_id, verification_status, evidence_ref, timestamps, checked_by, verified_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'valid',$8,$9,'system',$10,$10)", [newId("sev"), ev.tenant_id, env.id, data.evidence_id ?? null, docHash, expected, signedDoc, `Bằng chứng hoàn tất (mô phỏng) ${ev.event_id}: đủ ${required.length} người ký bắt buộc, hash khớp`, JSON.stringify(tsOf()), now]);
    assertTransition("envelope", env.status, "completed");
    await q.query("UPDATE signature_envelopes SET status = 'completed', completed_at = $2, last_checked_at = $2, version = version + 1 WHERE id = $1", [env.id, now]);
    assertTransition("contract_version", v.status, "signed");
    await q.query("UPDATE contract_versions SET status = 'signed' WHERE id = $1", [v.id]);
    await q.query("UPDATE contracts SET legal_status = 'signed', signed_version_id = $2, effective_status = CASE WHEN effective_status = 'not_effective' THEN 'pending_conditions' ELSE effective_status END, updated_at = $3, version = version + 1 WHERE id = $1", [c.id, v.id, now]);
    // Nghĩa vụ trong nội dung đã ký → bảng theo dõi (không trùng khoá)
    for (const o of v.content.obligations ?? []) {
      await q.query("INSERT INTO contract_obligations (id, tenant_id, contract_id, contract_version_id, key, title, due_date, owner_label, owner_member_id, status, evidence_ref, created_at, version, updated_at) SELECT $1,$2,$3,$4,$5,$6,$7,$8,NULL,'not_due',NULL,$9,1,$9 WHERE NOT EXISTS (SELECT 1 FROM contract_obligations WHERE contract_id = $3 AND key = $5)", [newId("obl"), ev.tenant_id, c.id, v.id, o.key, o.title, o.due_date, o.owner ?? "Chưa phân công", now]);
    }
    await record("applied", `Đủ ${required.length} người ký bắt buộc, hash tài liệu khớp bản đã duyệt`, env.id);
    await audit(env.id, "signature.completed", `${label} đã ký đủ; bằng chứng hợp lệ. Hiệu lực là bước riêng`, { after: { contract_status: "signed", effective_status: c.effective_status === "not_effective" ? "pending_conditions" : c.effective_status } });
    await writeOutbox(q, { tenant_id: ev.tenant_id, legal_entity_id: c.legal_entity_id, aggregate_type: "contract", aggregate_id: c.id, aggregate_version: c.version + 1, type: "ContractSignatureCompleted", payload: { contract_id: c.id, version_id: v.id, version: v.version, content_hash: v.content_hash, document_hash: expected, envelope_id: env.id, kind: c.kind, parent_contract_id: c.parent_contract_id }, correlation_id: trace, actor_ref: "system:esign", at: now });
    const owner = c.owner_member_id ? [c.owner_member_id] : [];
    await notify(q, { tenant_id: ev.tenant_id, member_ids: [...owner, ...legal], category: "contract", kind: "contract.signed", title: `${c.code} v${v.version} đã ký đủ · chờ đặt hiệu lực`, link: `/contracts/${c.id}`, object_type: "contract", object_id: c.id, actor_member_id: null, at: now, dedupe_key: `contract.signed:${v.id}` });
    publish(ev.tenant_id, "contract.updated", { id: c.id }, now);
    return done("applied");
  }

  return done(await record("rejected", `Loại sự kiện không hỗ trợ: ${p.type}`, env.id));
}

registerWebhookProcessor("esign_sandbox", processEsignEvent);

export { lite, membersLite };
