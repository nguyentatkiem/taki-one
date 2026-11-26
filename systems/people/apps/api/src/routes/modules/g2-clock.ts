/**
 * S15 Chấm công di động + nhận log thiết bị.
 * - POST /clock-events: nhân viên lấy từ phiên; vị trí chỉ lấy khi bấm; server tự tính vùng từ toạ độ + sai số + bán kính,
 *   không tin cờ inside_geofence client gửi (T036); từ chối GPS/sai số lớn/ngoại tuyến → vẫn ghi nhận, trạng thái cần giải trình,
 *   không kết luận gian lận (T010); client_event_id gửi lại nhiều lần → một event (T035).
 * - POST /device-webhooks/:connectorId: không dùng cookie; xác thực bằng chữ ký HMAC theo connector (secret_ref), chống phát lại 5 phút;
 *   device_event_id trùng → một event logic (T025); hai event cùng giây khác ID đều giữ (T026); thiếu ID → fingerprint ổn định từ bản ghi gốc + lô.
 * Mỗi event mới được chấp nhận ghi outbox AttendanceEventAccepted {employment_id, business_date, event_id} cho G3 tính lại công.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { addDays, detectPromptInjection, localParts, localToUtc, newId, proposalHash } from "@taki/domain";
import { hashPayload, hmac, safeEqual, stableStringify } from "@taki/domain/hash";
import { writeAudit } from "@taki/runtime";
import type { Queryable } from "@taki/db";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { createApproval, registerApprovalHandler } from "../../lib/approvals";
import {
  businessDateFor, CLOCK_POLICY, ctxRead, dateStr, emitAttendanceAccepted, evaluateGeofence, identityWarning, insertAttendanceEvent, iso, mapDeviceUsers,
  plusDays, publishedShifts, readOf, selfEmployment, shiftBrief, sourceHash, stripIdentity, TZ_DEFAULT
} from "./g2-common";

// ---------- chữ ký thiết bị ----------

/** Demo: bí mật suy ra từ secret_ref demo:// (không lưu bí mật thô trong DB). Môi trường thật đọc từ kho bí mật. */
export const DEMO_DEVICE_PEPPER = "taki-people-os/demo-device-webhook/v1";
export function demoDeviceSecret(secretRef: string): string {
  return hmac(DEMO_DEVICE_PEPPER, secretRef);
}
/** Chữ ký = HMAC-SHA256(secret, `${ts}.${tenant}.${connector}.${JSON ổn định của body}`), base64url. Header: `x-device-signature: t=<unix>,v1=<chữ ký>`. */
export function deviceSignature(secret: string, ts: number | string, tenantId: string, connectorId: string, body: unknown): string {
  return hmac(secret, `${ts}.${tenantId}.${connectorId}.${stableStringify(body)}`);
}

const EXPLANATION_KIND_LABEL: Record<string, string> = { location_unverified: "Vị trí chưa xác minh được", offline: "Chấm khi mất mạng", device_issue: "Thiết bị/ứng dụng lỗi", other: "Lý do khác" };

async function explanationHash(q: Queryable, id: string): Promise<string | null> {
  const r = (await q.query<any>("SELECT id, event_id, kind, reason, proposed_time, status FROM clock_explanations WHERE id = $1", [id])).rows[0];
  if (!r) return null;
  if (r.status !== "submitted") return `closed:${r.status}`;
  return proposalHash({ id: r.id, event_id: r.event_id, kind: r.kind, reason_hash: hashPayload(r.reason), proposed_time: iso(r.proposed_time) });
}

registerApprovalHandler("clock_explanation", {
  permission: "time.review",
  currentHash: (_ctx, q, a) => explanationHash(q, a.subject_id),
  apply: async (ctx, q, a, d) => {
    const r = (await q.query<any>("SELECT * FROM clock_explanations WHERE id = $1", [a.subject_id])).rows[0];
    if (!r) throw new DomainError("NOT_FOUND");
    if (r.status !== "submitted") throw new DomainError("CONFLICT", `Giải trình đã ở trạng thái ${r.status}`);
    const now = ctx.nowIso();
    const ok = d.decision === "approved";
    await q.query("UPDATE clock_explanations SET status = $2, decided_by = $3, decided_at = $4, decision_reason = $5, version = version + 1 WHERE id = $1", [r.id, ok ? "accepted" : "rejected", ctx.user.id, now, d.reason ?? null]);
    if (r.event_id) await q.query("UPDATE clock_event_proofs SET proof_state = $2, updated_at = $3, version = version + 1 WHERE event_id = $1", [r.event_id, ok ? "explanation_accepted" : "explanation_rejected", now]);
    await ctx.outbox(q, { aggregate_type: "clock_explanation", aggregate_id: r.id, type: ok ? "ClockExplanationAccepted" : "ClockExplanationRejected", payload: { explanation_id: r.id, employment_id: r.employment_id, event_id: r.event_id, business_date: dateStr(r.business_date) } });
    if (r.created_by && !String(r.created_by).startsWith("emp:")) await q.query("INSERT INTO notifications (id, tenant_id, user_id, kind, title, body, link, read_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,'/clock',NULL,$7)", [newId("ntf"), ctx.tenant.id, r.created_by, ok ? "clock_explanation_accepted" : "clock_explanation_rejected", ok ? "Giải trình chấm công đã được chấp nhận" : "Giải trình chấm công chưa được chấp nhận", ok ? null : "Mở trang chấm công để xem lý do và gửi đề nghị sửa công nếu cần.", now]);
    return { explanation_id: r.id, status: ok ? "accepted" : "rejected" };
  }
});

const ClockBody = z.strictObject({
  client_event_id: z.string().trim().min(8).max(64).regex(/^[\w-]+$/, "Chỉ chữ, số, gạch nối"),
  occurred_at: z.iso.datetime({ offset: true }),
  timezone: z.string().min(3).max(64),
  site_id: z.string().min(2).max(80),
  direction: z.enum(["IN", "OUT", "in", "out"]),
  source: z.enum(["mobile", "qr"]).default("mobile"),
  location: z.strictObject({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), accuracy_m: z.number().min(0).max(100_000) }).nullable().optional(),
  location_status: z.enum(["granted", "denied", "unavailable"]).optional(),
  offline: z.boolean().optional(),
  client_queued_at: z.iso.datetime({ offset: true }).optional(),
  // Cờ do client tự khai: chỉ ghi lại để đối chiếu, KHÔNG dùng để kết luận (T036)
  inside_geofence: z.boolean().optional(),
  is_inside_geofence: z.boolean().optional()
});

function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const PROOF_LABEL: Record<string, string> = { verified: "Đã ghi nhận", needs_review: "Chờ xác minh", explanation_submitted: "Đã gửi giải trình", explanation_accepted: "Giải trình được chấp nhận", explanation_rejected: "Giải trình chưa được chấp nhận", recorded: "Đã ghi nhận (chưa xác minh vị trí)", device: "Ghi từ máy chấm công" };

async function managerAssignee(ctx: Ctx, employmentId: string): Promise<{ role: string; id: string | null }> {
  const a = (await ctx.q<any>("SELECT manager_employment_id FROM assignments WHERE employment_id = $1 AND valid_from <= $2 AND (valid_to IS NULL OR valid_to > $2) ORDER BY valid_from DESC LIMIT 1", [employmentId, ctx.today()]))[0];
  if (a?.manager_employment_id) {
    const m = (await ctx.q<any>("SELECT user_id, roles FROM memberships WHERE tenant_id = $1 AND employment_id = $2 AND status = 'active'", [ctx.tenant.id, a.manager_employment_id]))[0];
    if (m && (m.roles as string[]).includes("manager")) return { role: "manager", id: m.user_id };
  }
  return { role: "hr_ops", id: null };
}

const WebhookBody = z.strictObject({
  device_id: z.string().min(2).max(80),
  batch_id: z.string().min(1).max(80).optional(),
  heartbeat: z.boolean().optional(),
  events: z.array(z.strictObject({
    device_event_id: z.string().min(1).max(80).optional(),
    user_code: z.string().min(1).max(40),
    occurred_at: z.iso.datetime({ offset: true }),
    direction: z.enum(["in", "out", "unknown", "IN", "OUT", "UNKNOWN"]),
    raw: z.string().max(500).optional()
  })).max(500).optional()
});

export async function register(app: FastifyInstance, deps: ServerDeps) {
  /** Chấm công di động (ClockEventCreate). */
  app.post("/api/v1/clock-events", async (req, reply) =>
    withIdempotency(req, reply, "POST /clock-events", async () => {
      const ctx = req.ctx;
      ctx.require("self.portal");
      const e = ctx.requireEntity();
      const { body: raw, ignored } = stripIdentity(req.body);
      const body = ClockBody.parse(raw);
      const me = await selfEmployment(ctx);
      if (!["active", "exiting"].includes(me.status)) throw new DomainError("SCOPE_DENIED", "Hồ sơ của bạn chưa hoặc không còn hiệu lực chấm công");
      if (body.source === "qr") throw new DomainError("CAPABILITY_UNAVAILABLE", "Chấm công bằng QR chưa được cấu hình tại điểm làm việc; dùng chấm công di động hoặc gửi giải trình");
      if (!validTimezone(body.timezone)) throw new DomainError("VALIDATION_FAILED", "Múi giờ không hợp lệ", { fieldErrors: { timezone: "Cần tên múi giờ IANA, ví dụ Asia/Ho_Chi_Minh" } });
      const occ = Date.parse(body.occurred_at);
      const nowMs = ctx.now().getTime();
      if (occ > nowMs + CLOCK_POLICY.max_future_minutes * 60_000) throw new DomainError("VALIDATION_FAILED", "Thời điểm chấm công ở tương lai; kiểm tra đồng hồ điện thoại", { fieldErrors: { occurred_at: "Ở tương lai" } });
      if (occ < nowMs - CLOCK_POLICY.max_offline_hours * 3_600_000) throw new DomainError("VALIDATION_FAILED", `Lần chấm ngoại tuyến quá ${CLOCK_POLICY.max_offline_hours} giờ; hãy gửi giải trình hoặc đề nghị sửa công`, { fieldErrors: { occurred_at: "Quá hạn đồng bộ" } });
      const site = (await ctx.q<any>("SELECT id, code, name, geofence_lat, geofence_lng, geofence_radius_m FROM locations WHERE id = $1 AND legal_entity_id = $2 AND status = 'active'", [body.site_id, e.id]))[0];
      if (!site) throw new DomainError("VALIDATION_FAILED", "Điểm làm việc không tồn tại trong pháp nhân", { fieldErrors: { site_id: "Không hợp lệ" } });
      const mobileDevice = (await ctx.q<any>("SELECT id, connector_id FROM devices WHERE legal_entity_id = $1 AND kind = 'mobile' AND status <> 'retired' ORDER BY id LIMIT 1", [e.id]))[0] ?? null;
      const loc = body.location ?? null;
      const geo = evaluateGeofence({ lat: site.geofence_lat === null ? null : Number(site.geofence_lat), lng: site.geofence_lng === null ? null : Number(site.geofence_lng), radius_m: site.geofence_radius_m === null ? null : Number(site.geofence_radius_m) }, loc);
      const reasons = [...geo.reasons];
      if (body.offline) reasons.push("Gửi từ hàng đợi ngoại tuyến (mất mạng lúc chấm)");
      const clientClaim = body.inside_geofence ?? body.is_inside_geofence ?? null;
      if (clientClaim === true && geo.result !== "inside") reasons.push("Ứng dụng tự báo 'trong vùng' nhưng máy chủ không xác nhận được; hệ thống dùng kết quả máy chủ");
      const proofState = geo.result === "inside" && !body.offline ? "verified" : "needs_review";
      const locationStatus = loc ? "granted" : body.location_status ?? "unavailable";
      const dir = body.direction.toLowerCase() as "in" | "out";
      const occurredIso = new Date(occ).toISOString();
      const now = ctx.nowIso();
      const sKey = `mobile:${me.id}:${body.client_event_id}`;
      const lat = loc ? Math.round(loc.latitude * 1e6) / 1e6 : null;
      const lng = loc ? Math.round(loc.longitude * 1e6) / 1e6 : null;
      const out = await ctx.tx(async (q) => {
        const bdate = await businessDateFor(readOf(q), e.id, me.id, occurredIso);
        const stored = await insertAttendanceEvent(q, ctx.tenant.id, e.id, {
          source: "mobile", source_key: sKey, connector_id: mobileDevice?.connector_id ?? null, device_id: mobileDevice?.id ?? null, device_event_id: null, client_event_id: body.client_event_id,
          employment_id: me.id, device_user_code: null, occurred_at: occurredIso, direction: dir, timezone: body.timezone, accuracy_m: loc ? Math.round(loc.accuracy_m * 10) / 10 : null, lat, lng,
          location_id: site.id, geofence_result: geo.result, source_hash: sourceHash({ k: sKey, occurred_at: occurredIso, direction: dir, site: site.id, lat, lng, acc: loc?.accuracy_m ?? null }), status: "accepted", reject_reason: null, batch_id: null
        }, now);
        if (!stored.created) {
          if (stored.occurred_at !== occurredIso || stored.direction !== dir) throw new DomainError("CONFLICT", "Mã lần chấm (client_event_id) đã dùng cho một lần chấm khác", { context: { event_id: stored.id } });
          const proof = (await q.query<any>("SELECT proof_state, geofence_result, distance_m::text AS distance_m, accuracy_m::text AS accuracy_m, radius_m, review_reasons FROM clock_event_proofs WHERE event_id = $1", [stored.id])).rows[0] ?? null;
          return { stored, bdate, duplicate: true, proof };
        }
        await q.query(
          `INSERT INTO clock_event_proofs (event_id, tenant_id, legal_entity_id, employment_id, site_id, source, proof_state, geofence_result, location_status, distance_m, accuracy_m, radius_m, accuracy_threshold_m, offline, client_queued_at, client_claim_inside, review_reasons, policy_version, explanation_id, created_at, updated_at, version)
           VALUES ($1,$2,$3,$4,$5,'mobile',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,NULL,$18,$18,1)`,
          [stored.id, ctx.tenant.id, e.id, me.id, site.id, proofState, geo.result, locationStatus, geo.distance_m, loc ? Math.round(loc.accuracy_m * 10) / 10 : null, site.geofence_radius_m, CLOCK_POLICY.accuracy_threshold_m, Boolean(body.offline), body.client_queued_at ?? null, clientClaim, reasons, CLOCK_POLICY.version, now]
        );
        await ctx.outbox(q, { aggregate_type: "attendance_event", aggregate_id: stored.id, type: "AttendanceEventAccepted", payload: { employment_id: me.id, business_date: bdate, event_id: stored.id } });
        if (mobileDevice) await q.query("UPDATE devices SET last_event_at = GREATEST(COALESCE(last_event_at, $2::timestamptz), $2::timestamptz), event_watermark = GREATEST(COALESCE(event_watermark, $2::timestamptz), $2::timestamptz), last_heartbeat_at = $3 WHERE id = $1", [mobileDevice.id, occurredIso, now]);
        return { stored, bdate, duplicate: false, proof: { proof_state: proofState, geofence_result: geo.result, distance_m: geo.distance_m === null ? null : String(geo.distance_m), accuracy_m: loc ? String(Math.round(loc.accuracy_m * 10) / 10) : null, radius_m: site.geofence_radius_m, review_reasons: reasons } };
      });
      const p = out.proof;
      const ps = p?.proof_state ?? "recorded";
      return {
        status: out.duplicate ? 200 : 201,
        body: {
          data: {
            event_id: out.stored.id,
            status: out.stored.status,
            server_confirmed: true,
            duplicate: out.duplicate,
            client_event_id: body.client_event_id,
            occurred_at: out.stored.occurred_at,
            received_at: now,
            business_date: out.bdate,
            direction: out.stored.direction,
            site: { id: site.id, name: site.name },
            proof_state: ps,
            proof_label: PROOF_LABEL[ps] ?? ps,
            geofence: { result: p?.geofence_result ?? null, distance_m: p?.distance_m === null || p?.distance_m === undefined ? null : Number(p.distance_m), accuracy_m: p?.accuracy_m === null || p?.accuracy_m === undefined ? null : Number(p.accuracy_m), radius_m: p?.radius_m === null || p?.radius_m === undefined ? null : Number(p.radius_m), threshold_m: CLOCK_POLICY.accuracy_threshold_m, computed_by: "server" },
            review_reasons: p?.review_reasons ?? [],
            message: out.duplicate ? "Lần chấm này đã được máy chủ ghi nhận trước đó (không ghi trùng)" : ps === "verified" ? "Máy chủ đã ghi nhận lần chấm công" : "Máy chủ đã ghi nhận lần chấm; vị trí cần xác minh, bạn có thể gửi giải trình. Đây không phải kết luận vi phạm."
          },
          meta: ctx.meta({ as_of: now, warnings: identityWarning(ignored) })
        }
      };
    }, { required: true })
  );

  /** Điểm làm việc, chính sách vị trí, ca hôm nay và lịch sử chấm gần đây của chính tôi. */
  app.get("/api/v1/clock-sites", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("self.portal");
    const e = ctx.requireEntity();
    const me = await selfEmployment(ctx);
    const today = ctx.today();
    const sites = await ctx.q<any>("SELECT id, code, name, address, timezone, geofence_radius_m, geofence_lat::text AS lat, geofence_lng::text AS lng, (geofence_lat IS NOT NULL AND geofence_lng IS NOT NULL AND geofence_radius_m IS NOT NULL) AS has_geofence FROM locations WHERE legal_entity_id = $1 AND status = 'active' ORDER BY code", [e.id]);
    const shifts = await publishedShifts(ctxRead(ctx), e.id, [me.id], today, today);
    const since = new Date(localToUtc(addDays(today, -13), "00:00", TZ_DEFAULT)).toISOString();
    const events = await ctx.q<any>(
      `SELECT ae.id, ae.occurred_at, ae.received_at, ae.direction, ae.source, ae.accuracy_m::text AS accuracy_m, ae.geofence_result, ae.location_id, l.name AS site_name,
              p.proof_state, p.distance_m::text AS distance_m, p.radius_m, p.review_reasons, p.offline, p.explanation_id, x.status AS explanation_status
         FROM attendance_events ae
         LEFT JOIN clock_event_proofs p ON p.event_id = ae.id
         LEFT JOIN clock_explanations x ON x.id = p.explanation_id
         LEFT JOIN locations l ON l.id = ae.location_id
        WHERE ae.employment_id = $1 AND ae.legal_entity_id = $2 AND ae.occurred_at >= $3 AND ae.status <> 'rejected'
        ORDER BY ae.occurred_at DESC LIMIT 60`,
      [me.id, e.id, since]
    );
    const expl = await ctx.q<any>("SELECT id, event_id, business_date::text AS business_date, kind, reason, status, created_at, decision_reason FROM clock_explanations WHERE employment_id = $1 ORDER BY created_at DESC LIMIT 20", [me.id]);
    const recent = events.map((x) => {
      const state = x.proof_state ?? (x.source === "mobile" ? (x.geofence_result === "inside" ? "verified" : "recorded") : "device");
      return { id: x.id, occurred_at: iso(x.occurred_at), received_at: iso(x.received_at), business_date: localParts(iso(x.occurred_at)!, TZ_DEFAULT).date, direction: x.direction, source: x.source, site_name: x.site_name ?? null, accuracy_m: x.accuracy_m === null ? null : Number(x.accuracy_m), distance_m: x.distance_m === null || x.distance_m === undefined ? null : Number(x.distance_m), radius_m: x.radius_m ?? null, geofence_result: x.geofence_result, proof_state: state, proof_label: PROOF_LABEL[state] ?? state, review_reasons: x.review_reasons ?? [], offline: Boolean(x.offline), explanation: x.explanation_id ? { id: x.explanation_id, status: x.explanation_status } : null };
    });
    const todayEvents = recent.filter((r) => r.business_date === today).sort((a, b) => String(a.occurred_at).localeCompare(String(b.occurred_at)));
    const last = todayEvents[todayEvents.length - 1];
    const home = sites.find((s) => s.id === me.location_id) ?? null;
    return sendOk(reply, {
      employee: { employment_id: me.id, employee_code: me.employee_code, full_name: me.full_name, home_site_id: me.location_id, home_site_name: home?.name ?? null },
      // Toạ độ điểm làm việc không phải dữ liệu cá nhân; bản minh hoạ kèm một điểm mẫu trong vùng để thử luồng chấm (gắn nhãn giả lập ở UI)
      sites: sites.map((s) => ({ id: s.id, code: s.code, name: s.name, address: s.address, timezone: s.timezone, radius_m: s.geofence_radius_m === null ? null : Number(s.geofence_radius_m), has_geofence: Boolean(s.has_geofence), is_home: s.id === me.location_id, demo_location: ctx.tenant.is_demo && s.has_geofence ? { latitude: Number(s.lat) + 0.0002, longitude: Number(s.lng) + 0.0002, accuracy_m: 18 } : null })),
      policy: {
        version: CLOCK_POLICY.version,
        purpose: "Xác nhận bạn chấm công tại nơi làm việc được phép. Vị trí chỉ lấy một lần khi bạn bấm Vào ca hoặc Ra ca.",
        location_collection: "only_at_clock_action",
        continuous_tracking: false,
        biometric_enabled: false,
        accuracy_threshold_m: CLOCK_POLICY.accuracy_threshold_m,
        max_offline_hours: CLOCK_POLICY.max_offline_hours,
        server_computes_geofence: true,
        no_fraud_conclusion: "Sai số GPS, từ chối vị trí hoặc mất mạng chỉ chuyển sang chờ xác minh, không phải kết luận vi phạm.",
        qr: { available: false, reason: "Chưa cấu hình mã QR tại điểm làm việc (IT cần cấu hình)" }
      },
      today: { date: today, shift: shiftBrief(shifts.get(`${me.id}|${today}`)), events: todayEvents, next_action: !last || last.direction === "out" ? "in" : "out" },
      recent,
      needs_review: recent.filter((r) => r.proof_state === "needs_review" && !r.explanation),
      explanations: expl.map((x) => ({ id: x.id, event_id: x.event_id, business_date: x.business_date, kind: x.kind, kind_label: EXPLANATION_KIND_LABEL[x.kind] ?? x.kind, reason: x.reason, status: x.status, created_at: iso(x.created_at), decision_reason: x.decision_reason }))
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", definition_version: CLOCK_POLICY.version }));
  });

  /** Giải trình chấm công (vị trí chưa xác minh, mất mạng, lỗi thiết bị) → approval clock_explanation cho quản lý trực tiếp. */
  app.post("/api/v1/clock-explanations", async (req, reply) =>
    withIdempotency(req, reply, "POST /clock-explanations", async () => {
      const ctx = req.ctx;
      ctx.require("self.portal");
      const e = ctx.requireEntity();
      const { body: raw, ignored } = stripIdentity(req.body);
      const body = z.strictObject({
        event_id: z.string().min(3).max(80).optional().nullable(),
        business_date: z.iso.date().optional(),
        kind: z.enum(["location_unverified", "offline", "device_issue", "other"]),
        reason: z.string().trim().min(10, "Tối thiểu 10 ký tự").max(1000),
        proposed_time: z.iso.datetime({ offset: true }).optional().nullable()
      }).parse(raw);
      const me = await selfEmployment(ctx);
      let businessDate = body.business_date ?? null;
      if (body.event_id) {
        const ev = (await ctx.q<any>("SELECT id, employment_id, occurred_at FROM attendance_events WHERE id = $1 AND legal_entity_id = $2", [body.event_id, e.id]))[0];
        if (!ev || ev.employment_id !== me.id) throw new DomainError("NOT_FOUND");
        businessDate = localParts(iso(ev.occurred_at)!, TZ_DEFAULT).date;
        const open = await ctx.q("SELECT id FROM clock_explanations WHERE event_id = $1 AND status = 'submitted'", [body.event_id]);
        if (open.length) throw new DomainError("CONFLICT", "Lần chấm này đã có giải trình đang chờ xử lý");
      }
      if (!businessDate) throw new DomainError("VALIDATION_FAILED", "Cần chọn lần chấm hoặc ngày công", { fieldErrors: { business_date: "Bắt buộc khi không chọn lần chấm" } });
      if (businessDate > ctx.today()) throw new DomainError("VALIDATION_FAILED", "Không giải trình cho ngày tương lai", { fieldErrors: { business_date: "Ở tương lai" } });
      const flags = detectPromptInjection(body.reason);
      const assignee = await managerAssignee(ctx, me.id);
      const id = newId("cex");
      const now = ctx.nowIso();
      const hash = proposalHash({ id, event_id: body.event_id ?? null, kind: body.kind, reason_hash: hashPayload(body.reason), proposed_time: body.proposed_time ? new Date(body.proposed_time).toISOString() : null });
      const approvalId = await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO clock_explanations (id, tenant_id, legal_entity_id, employment_id, event_id, business_date, kind, reason, proposed_time, proposal_hash, approval_id, status, injection_flags, created_by, created_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL,'submitted',$11,$12,$13,1)`,
          [id, ctx.tenant.id, e.id, me.id, body.event_id ?? null, businessDate, body.kind, body.reason, body.proposed_time ? new Date(body.proposed_time).toISOString() : null, hash, flags, ctx.user.id, now]
        );
        const aid = await createApproval(ctx, q, { kind: "clock_explanation", subject_type: "clock_explanation", subject_id: id, subject_hash: hash, title: `Giải trình chấm công ${me.employee_code} ngày ${businessDate!.split("-").reverse().join("/")}`, summary: EXPLANATION_KIND_LABEL[body.kind], requested_for_employment_id: me.id, assignee_role: assignee.role, assignee_id: assignee.id, due_at: plusDays(now, 3) });
        await q.query("UPDATE clock_explanations SET approval_id = $2 WHERE id = $1", [id, aid]);
        if (body.event_id) await q.query("UPDATE clock_event_proofs SET proof_state = 'explanation_submitted', explanation_id = $2, updated_at = $3, version = version + 1 WHERE event_id = $1", [body.event_id, id, now]);
        await ctx.audit(q, { action: "clock_explanation.submitted", object_type: "clock_explanation", object_id: id, summary: `Nhân viên ${me.employee_code} gửi giải trình chấm công (${EXPLANATION_KIND_LABEL[body.kind]})` });
        await ctx.outbox(q, { aggregate_type: "clock_explanation", aggregate_id: id, type: "ClockExplanationSubmitted", payload: { explanation_id: id, employment_id: me.id, event_id: body.event_id ?? null, business_date: businessDate } });
        return aid;
      });
      const warnings = identityWarning(ignored);
      if (flags.length) warnings.push("Nội dung có câu giống chỉ dẫn cho hệ thống; người duyệt chỉ xem như dữ liệu");
      return { status: 201, body: { data: { id, status: "submitted", approval_id: approvalId, business_date: businessDate, assignee_role: assignee.role }, meta: ctx.meta({ warnings }) } };
    }, { required: true })
  );

  /** Webhook thiết bị chấm công (ký HMAC theo connector, không dùng cookie phiên). */
  app.post("/api/v1/device-webhooks/:connectorId", async (req, reply) => {
    const { connectorId } = req.params as { connectorId: string };
    const traceId = `trc_${String(req.id).replace(/^req_?/, "")}`;
    const deny = () => new DomainError("AUTH_REQUIRED", "Chữ ký thiết bị không hợp lệ hoặc đã hết hạn");
    const tenantId = String(req.headers["x-taki-tenant"] ?? "");
    const sig = /^t=(\d{9,12}),v1=([A-Za-z0-9_-]{20,})$/.exec(String(req.headers["x-device-signature"] ?? ""));
    if (!/^[\w-]{2,64}$/.test(tenantId) || !/^[\w-]{2,80}$/.test(connectorId) || !sig) throw deny();
    const ts = Number(sig[1]);
    if (Math.abs(deps.clock.now().getTime() / 1000 - ts) > 300) throw deny();
    const key = (await deps.db.tq<any>(tenantId, "SELECT k.secret_ref, c.id, c.legal_entity_id, c.kind, c.status, c.capability FROM device_webhook_keys k JOIN connectors c ON c.id = k.connector_id WHERE k.connector_id = $1 AND k.status = 'active' ORDER BY k.key_version DESC LIMIT 1", [connectorId]))[0];
    if (!key) throw deny();
    if (!String(key.secret_ref).startsWith("demo://") || deps.config.appMode !== "demo") throw new DomainError("CAPABILITY_UNAVAILABLE", "Kho bí mật cho chữ ký thiết bị chưa được cấu hình ở môi trường này");
    const expected = deviceSignature(demoDeviceSecret(key.secret_ref), sig[1], tenantId, connectorId, req.body ?? {});
    if (!safeEqual(expected, sig[2])) throw deny();
    if (key.kind !== "attendance_device" || ["disabled", "not_configured"].includes(key.status)) throw new DomainError("CAPABILITY_UNAVAILABLE", "Connector không nhận log chấm công");
    const body = WebhookBody.parse(req.body ?? {});
    const events = body.events ?? [];
    if (events.length && !key.capability?.push_webhook) throw new DomainError("CAPABILITY_UNAVAILABLE", "Connector này chưa xác minh khả năng đẩy log qua webhook; dùng đồng bộ (phát lại từ checkpoint)");
    const entityId = key.legal_entity_id as string;
    const now = deps.clock.nowIso();
    const result = await deps.db.tenantTx(tenantId, async (q) => {
      const read = readOf(q);
      const dev = (await q.query<any>("SELECT id, legal_entity_id, connector_id, direction_mode, timezone, status FROM devices WHERE id = $1", [body.device_id])).rows[0];
      if (!dev || dev.connector_id !== connectorId) throw new DomainError("VALIDATION_FAILED", "Thiết bị không thuộc connector này", { fieldErrors: { device_id: "Không hợp lệ" } });
      const tz = dev.timezone ?? TZ_DEFAULT;
      const out: { index: number; event_id: string; status: "accepted" | "duplicate" | "pending"; key_kind: "device_event_id" | "fingerprint" }[] = [];
      let maxOcc: string | null = null;
      const codesByDate = new Map<string, Set<string>>();
      for (const ev of events) {
        const d = localParts(ev.occurred_at, tz).date;
        (codesByDate.get(d) ?? codesByDate.set(d, new Set()).get(d)!).add(ev.user_code);
      }
      const mapsByDate = new Map<string, Map<string, string>>();
      for (const [d, codes] of codesByDate) mapsByDate.set(d, await mapDeviceUsers(read, dev.id, [...codes], d));
      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        const occurredIso = new Date(Date.parse(ev.occurred_at)).toISOString();
        const d = localParts(occurredIso, tz).date;
        const empId = mapsByDate.get(d)?.get(ev.user_code) ?? null;
        const direction = dev.direction_mode === "unknown" ? "unknown" : (ev.direction.toLowerCase() as "in" | "out" | "unknown");
        const fingerprint = `fp:${hashPayload({ device: dev.id, user: ev.user_code, occurred_at: occurredIso, direction: ev.direction.toLowerCase(), raw: ev.raw ?? null, batch: body.batch_id ?? null }).slice(0, 40)}`;
        const sKey = ev.device_event_id ? `${connectorId}:${ev.device_event_id}` : `${connectorId}:${fingerprint}`;
        const stored = await insertAttendanceEvent(q, tenantId, entityId, {
          source: "device", source_key: sKey, connector_id: connectorId, device_id: dev.id, device_event_id: ev.device_event_id ?? null, client_event_id: null, employment_id: empId, device_user_code: ev.user_code,
          occurred_at: occurredIso, direction, timezone: tz, accuracy_m: null, lat: null, lng: null, location_id: null, geofence_result: "not_collected",
          source_hash: sourceHash({ connector: connectorId, device: dev.id, raw: ev.raw ?? null, user: ev.user_code, occurred_at: occurredIso, direction: ev.direction, batch: body.batch_id ?? null }),
          status: empId ? "accepted" : "pending", reject_reason: empId ? null : "Chưa ánh xạ mã chấm công với hồ sơ nhân sự", batch_id: body.batch_id ?? null
        }, now);
        if (stored.created && empId) {
          const bdate = await businessDateFor(read, entityId, empId, occurredIso, tz);
          await emitAttendanceAccepted(q, { tenant_id: tenantId, legal_entity_id: entityId, employment_id: empId, business_date: bdate, event_id: stored.id, correlation_id: traceId, actor_ref: `connector:${connectorId}`, at: now });
        }
        out.push({ index: i, event_id: stored.id, status: !stored.created ? "duplicate" : empId ? "accepted" : "pending", key_kind: ev.device_event_id ? "device_event_id" : "fingerprint" });
        if (stored.created && (!maxOcc || occurredIso > maxOcc)) maxOcc = occurredIso;
      }
      await q.query("UPDATE devices SET last_heartbeat_at = $2, status = CASE WHEN status = 'offline' THEN 'online' ELSE status END WHERE id = $1", [dev.id, now]);
      if (maxOcc) await q.query("UPDATE devices SET last_event_at = GREATEST(COALESCE(last_event_at, $2::timestamptz), $2::timestamptz), event_watermark = GREATEST(COALESCE(event_watermark, $2::timestamptz), $2::timestamptz) WHERE id = $1", [dev.id, maxOcc]);
      const accepted = out.filter((x) => x.status === "accepted").length;
      const duplicates = out.filter((x) => x.status === "duplicate").length;
      const pending = out.filter((x) => x.status === "pending").length;
      if (events.length) await writeAudit(q, { tenant_id: tenantId, legal_entity_id: entityId, actor_id: `connector:${connectorId}`, actor_name: "Thiết bị chấm công", actor_type: "system", action: "attendance.webhook_batch", object_type: "device", object_id: dev.id, summary: `Nhận ${events.length} log từ ${dev.id}: ${accepted} mới, ${duplicates} trùng, ${pending} chưa ánh xạ`, trace_id: traceId, at: now });
      return { accepted, duplicates, pending, events: out, heartbeat_at: now, device_status: dev.status === "offline" ? "online" : dev.status };
    });
    return reply.status(200).send({ data: result, meta: { request_id: String(req.id), trace_id: traceId, mode: deps.config.appMode, as_of: now, freshness: "fresh", completeness: "complete", definition_version: null, warnings: result.pending ? ["Có log chưa ánh xạ mã chấm công; được lưu ở trạng thái chờ, không tính công cho tới khi ánh xạ"] : [], scope: { tenant_id: tenantId, legal_entity_id: entityId, scope_mode: "entity", unit_ids: null } } });
  });
}
