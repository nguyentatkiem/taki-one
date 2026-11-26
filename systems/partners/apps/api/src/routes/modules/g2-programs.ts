/**
 * G2 · Chương trình (M07), chính sách hoa hồng có phiên bản (M08), cấp bậc và thưởng mốc (M09).
 * Quyền: program.read (xem), program.manage (tạo/sửa chương trình, landing), policy.propose (nháp, mô phỏng, gửi duyệt),
 * policy.approve (chủ doanh nghiệp: duyệt + phát hành, cần xác thực lại). Người đề xuất không tự duyệt (approvals.decideApproval).
 */
import type { FastifyInstance } from "fastify";
import type { Queryable } from "@taki/db";
import { DomainError, POLICY_STATE, PROGRAM_STATE, labelOf, zDate, zExpectedVersion, zIsoTime, zReason } from "@taki/contracts";
import { TransitionError, assertTransition, newId } from "@taki/domain";
import { z } from "zod";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { iso, sendOk, dateStr } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { nextCode } from "../../lib/codes";
import { assertVersion, membersLite } from "../../lib/common";
import { canSeePartner, visiblePartnerIds } from "../../lib/access";
import { createApproval, decideApproval } from "../../lib/approvals";
import { notify } from "../../lib/notify";
import { assertDestination } from "../../lib/g2-links";
import {
  effectiveVersion,
  findOverlaps,
  loadVersion,
  membersWithRole,
  newPolicyVersionId,
  ruleHash,
  simulatePolicy,
  syncPolicyStates,
  versionDto,
  workedExample,
  zPolicyRule,
  type PolicyVersionRow
} from "../../lib/g2-policy";
import { TIER_KEYS, assertPeriodCode, basisForPeriod, loadTierRules, missingThresholds, nextPeriod, openPeriodFor, pickTier, rulesHash, zTierRule, type TierRuleRow } from "../../lib/g2-tiers";

// ---------------------------------------------------------------- Chương trình

export interface ProgramRow {
  id: string;
  code: string;
  name: string;
  products: string[];
  audience: string[];
  regions: string;
  currency: string;
  starts_on: string | null;
  ends_on: string | null;
  state: string;
  owner_member_id: string | null;
  landing_hosts: string[];
  restricted_channels: string[];
  new_customer_rule: string | null;
  repurchase_rule: string | null;
  payout_condition: string | null;
  note: string | null;
  eligibility: { requirements: string[]; documents: string[]; note?: string } | null;
  created_at: Date | string;
  updated_at: Date | string;
  version: number;
}

const PROGRAM_COLS = "id, code, name, products, audience, regions, currency, starts_on::text AS starts_on, ends_on::text AS ends_on, state, owner_member_id, landing_hosts, restricted_channels, new_customer_rule, repurchase_rule, payout_condition, note, eligibility, created_at, updated_at, version";

/** Chuyển trạng thái chương trình (không có trong MACHINES lõi): draft → active → paused/ended. */
const PROGRAM_MACHINE: Record<string, string[]> = { draft: ["active"], active: ["paused", "ended"], paused: ["active", "ended"], ended: [] };
export function assertProgramTransition(from: string, to: string) {
  if (!PROGRAM_MACHINE[from]?.includes(to)) throw new TransitionError("program", from, to);
}

export async function loadProgram(ctx: Ctx, ref: string): Promise<ProgramRow> {
  const p = (await ctx.q<ProgramRow>(`SELECT ${PROGRAM_COLS} FROM programs WHERE id = $1 OR code = $1`, [ref]))[0];
  if (!p) throw new DomainError("NOT_FOUND");
  return p;
}

const KIND_LABEL: Record<string, string> = { company: "Đối tác doanh nghiệp", collaborator: "Cộng tác viên", affiliate: "Affiliate" };
const PRIORITY_LABEL: Record<string, string> = { accepted_protected_lead: "Lead được chấp nhận còn bảo vệ", valid_coupon: "Coupon hợp lệ", last_eligible_click: "Click cuối trong cửa sổ" };

export interface ReadinessItem { key: string; label: string; ok: boolean; detail: string }

/** Điều kiện mở đăng ký: điều kiện tham gia, công thức, ghi nhận, người duyệt, landing, thoả thuận, ngày bắt đầu (M07 ghi chú). */
export async function programReadiness(q: Queryable, p: ProgramRow, nowIso: string): Promise<ReadinessItem[]> {
  const published = (await q.query<PolicyVersionRow>("SELECT * FROM policy_versions WHERE program_id = $1 AND state IN ('scheduled','active') ORDER BY effective_from DESC LIMIT 1", [p.id])).rows[0] ?? null;
  const effective = await effectiveVersion(q, p.id, nowIso);
  const pol = effective ?? published;
  const landings = Number((await q.query<{ n: number }>("SELECT count(*)::int AS n FROM landings WHERE program_id = $1 AND allowed AND state = 'active'", [p.id])).rows[0].n);
  const agreement = (await q.query<{ code: string; version: number }>("SELECT code, version FROM agreements WHERE program_id = $1 AND state = 'active' ORDER BY version DESC LIMIT 1", [p.id])).rows[0] ?? null;
  const approver = (await q.query<{ approver_roles: string[]; require_step_up: boolean }>("SELECT approver_roles, require_step_up FROM approval_policies WHERE object_type = 'policy_version'")).rows[0] ?? null;
  const req = p.eligibility?.requirements ?? [];
  const prio: string[] = pol?.rule_json?.attribution_priority ?? [];
  return [
    { key: "products", label: "Sản phẩm", ok: p.products.length > 0, detail: p.products.length ? p.products.join(", ") : "Chờ cấu hình danh mục sản phẩm" },
    { key: "eligibility", label: "Điều kiện tham gia", ok: p.audience.length > 0 && req.length > 0, detail: p.audience.length && req.length ? `${p.audience.map((k) => KIND_LABEL[k] ?? k).join(", ")} · ${req.length} điều kiện` : "Chưa cấu hình loại đối tác và điều kiện tham gia" },
    { key: "policy", label: "Công thức hoa hồng", ok: Boolean(pol), detail: pol ? `${pol.policy_code} v${pol.version} · ${labelOf(POLICY_STATE, pol.state)}${pol.demo_only ? " · tỷ lệ ví dụ" : ""}` : "Chưa có phiên bản đã duyệt và phát hành" },
    { key: "attribution", label: "Quy tắc ghi nhận", ok: Boolean(pol) && prio.length > 0, detail: pol && prio.length ? `${prio.map((x) => PRIORITY_LABEL[x] ?? x).join(" → ")} · lead ${pol.rule_json.lead_protection_days} ngày · click ${pol.rule_json.click_window_days} ngày` : "Chưa có quy tắc ghi nhận trong chính sách đã phát hành" },
    { key: "approver", label: "Người duyệt", ok: Boolean(approver) && Boolean(pol?.approved_by), detail: approver ? `Vai trò duyệt: ${approver.approver_roles.join(", ")}${approver.require_step_up ? " · cần xác thực lại" : ""}${pol?.approved_by ? "" : " · chưa có bản được duyệt"}` : "Chưa cấu hình người duyệt chính sách" },
    { key: "landing", label: "Landing được phép", ok: p.landing_hosts.length > 0 && landings > 0, detail: p.landing_hosts.length ? `${p.landing_hosts.join(", ")} · ${landings} landing` : "Chưa có tên miền landing được phép" },
    { key: "agreement", label: "Thoả thuận", ok: Boolean(agreement), detail: agreement ? `${agreement.code} v${agreement.version}` : "Chưa có thoả thuận hiệu lực cho chương trình" },
    { key: "dates", label: "Ngày bắt đầu", ok: Boolean(p.starts_on), detail: p.starts_on ? `Từ ${p.starts_on}${p.ends_on ? ` đến ${p.ends_on}` : ""}` : "Chưa có ngày bắt đầu được duyệt" }
  ];
}

function programDto(p: ProgramRow) {
  return { ...p, starts_on: dateStr(p.starts_on), ends_on: dateStr(p.ends_on), created_at: iso(p.created_at), updated_at: iso(p.updated_at), version: Number(p.version), state_label: labelOf(PROGRAM_STATE, p.state), audience_labels: p.audience.map((k) => KIND_LABEL[k] ?? k) };
}

const zKind = z.enum(["company", "collaborator", "affiliate"]);
const zEligibility = z.strictObject({
  requirements: z.array(z.string().trim().min(3).max(200)).max(20),
  documents: z.array(z.string().trim().min(2).max(200)).max(20),
  note: z.string().trim().max(500).optional()
});
const zHost = z.string().trim().toLowerCase().regex(/^(?=.{3,253}$)([a-z0-9-]+\.)+[a-z0-9-]{2,}$/, "Tên miền dạng learn.example.vn (không gồm https://)");
const zProduct = z.string().trim().regex(/^[A-Z0-9][A-Z0-9-]{1,29}$/, "Mã sản phẩm chữ hoa, số, gạch nối");
const programFields = {
  name: z.string().trim().min(2, "Tên tối thiểu 2 ký tự").max(120),
  products: z.array(zProduct).max(50),
  audience: z.array(zKind).max(3),
  regions: z.string().trim().min(2).max(120),
  starts_on: zDate.nullable(),
  ends_on: zDate.nullable(),
  landing_hosts: z.array(zHost).max(10),
  restricted_channels: z.array(z.string().trim().min(2).max(120)).max(20),
  eligibility: zEligibility.nullable(),
  new_customer_rule: z.string().trim().max(300).nullable(),
  repurchase_rule: z.string().trim().max(300).nullable(),
  note: z.string().trim().max(500).nullable()
};
const zProgramCreate = z.strictObject({ ...programFields, products: programFields.products.default([]), audience: programFields.audience.default([]), regions: programFields.regions.optional(), starts_on: programFields.starts_on.optional(), ends_on: programFields.ends_on.optional(), landing_hosts: programFields.landing_hosts.default([]), restricted_channels: programFields.restricted_channels.default([]), eligibility: programFields.eligibility.optional(), new_customer_rule: programFields.new_customer_rule.optional(), repurchase_rule: programFields.repurchase_rule.optional(), note: programFields.note.optional() });
const zProgramUpdate = z.strictObject(programFields).partial().extend({ expected_version: zExpectedVersion });

function checkDates(starts: string | null | undefined, ends: string | null | undefined) {
  if (starts && ends && ends <= starts) throw new DomainError("VALIDATION_FAILED", "Ngày kết thúc phải sau ngày bắt đầu", { fieldErrors: { ends_on: "Phải sau ngày bắt đầu" } });
}

// ---------------------------------------------------------------- Đăng ký route

export async function registerPrograms(app: FastifyInstance, _deps: ServerDeps) {
  /** M07 · danh sách chương trình: chính sách hiện hành, sản phẩm, trạng thái, mức sẵn sàng. */
  app.get("/api/v1/programs", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("program.read");
    const qy = z.object({ program: z.string().max(40).optional(), state: z.string().max(20).optional(), month: z.string().regex(/^\d{4}-\d{2}$/).optional() }).parse(req.query ?? {});
    let rows = await ctx.q<ProgramRow>(`SELECT ${PROGRAM_COLS} FROM programs ORDER BY code`);
    const all = rows.map((r) => ({ id: r.id, code: r.code, name: r.name }));
    if (qy.program) rows = rows.filter((r) => r.code === qy.program || r.id === qy.program);
    if (qy.state) rows = rows.filter((r) => r.state === qy.state);
    if (qy.month) {
      const from = `${qy.month}-01`;
      const to = `${qy.month}-31`;
      rows = rows.filter((r) => (!r.starts_on || r.starts_on <= to) && (!r.ends_on || r.ends_on >= from));
    }
    const now = ctx.nowIso();
    const out = await ctx.tx(async (q) => {
      const list = [];
      for (const p of rows) {
        const eff = await effectiveVersion(q, p.id, now);
        const latest = (await q.query<PolicyVersionRow>("SELECT * FROM policy_versions WHERE program_id = $1 ORDER BY version DESC LIMIT 1", [p.id])).rows[0] ?? null;
        const memberships = Number((await q.query<{ n: number }>("SELECT count(*)::int AS n FROM partner_memberships WHERE program_id = $1 AND state = 'active'", [p.id])).rows[0].n);
        const readiness = await programReadiness(q, p, now);
        list.push({
          ...programDto(p),
          status_label: p.state === "active" ? (eff?.demo_only ? "Demo hoạt động" : "Đang chạy") : p.state === "draft" ? "Bản nháp" : labelOf(PROGRAM_STATE, p.state),
          status_tone: p.state === "active" ? "success" : p.state === "draft" ? "warning" : "neutral",
          policy: eff ? { id: eff.id, code: eff.policy_code, version: Number(eff.version), label: `${eff.policy_code} / v${eff.version}`, state: eff.state, demo_only: eff.demo_only } : null,
          policy_label: eff ? `${eff.policy_code} / v${eff.version}` : latest ? `${latest.policy_code} v${latest.version} · ${labelOf(POLICY_STATE, latest.state)}` : "Chưa phát hành",
          latest_policy_code: latest?.policy_code ?? null,
          products_label: p.products.length ? p.products.join(", ") : "Chờ cấu hình",
          active_memberships: memberships,
          readiness,
          ready: readiness.every((r) => r.ok)
        });
      }
      return list;
    });
    return sendOk(reply, { items: out, programs: all, note: "Chương trình mới cần điều kiện tham gia, công thức, ghi nhận và người duyệt trước khi mở đăng ký." }, ctx.meta({ as_of: now, freshness: "fresh", completeness: "complete" }));
  });

  app.get("/api/v1/programs/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("program.read");
    const p = await loadProgram(ctx, (req.params as { id: string }).id);
    const now = ctx.nowIso();
    const owner = await membersLite(ctx, [p.owner_member_id]);
    const data = await ctx.tx(async (q) => {
      const versions = (await q.query<PolicyVersionRow>("SELECT * FROM policy_versions WHERE program_id = $1 ORDER BY policy_code, version DESC", [p.id])).rows.map(versionDto);
      const landings = (await q.query("SELECT id, code, title, url, host, allowed, state FROM landings WHERE program_id = $1 ORDER BY code", [p.id])).rows;
      const campaigns = (await q.query("SELECT id, code, name, state FROM campaigns WHERE program_id = $1 ORDER BY code", [p.id])).rows;
      const ms = (await q.query<{ state: string; n: number }>("SELECT state, count(*)::int AS n FROM partner_memberships WHERE program_id = $1 GROUP BY state", [p.id])).rows;
      const eff = await effectiveVersion(q, p.id, now);
      return { versions, landings, campaigns, memberships: Object.fromEntries(ms.map((m) => [m.state, Number(m.n)])), effective: eff ? versionDto(eff) : null, readiness: await programReadiness(q, p, now) };
    });
    return sendOk(reply, { ...programDto(p), owner: owner.get(p.owner_member_id ?? "") ?? null, ...data, latest_policy_code: data.versions[0]?.policy_code ?? null, ready: data.readiness.every((r) => r.ok) }, ctx.meta({ as_of: now, version: Number(p.version) }));
  });

  /** Tạo chương trình nháp. Chưa mở đăng ký cho tới khi đủ điều kiện (activate). */
  app.post("/api/v1/programs", async (req, reply) =>
    withIdempotency(req, reply, "POST /programs", async () => {
      const ctx = req.ctx;
      ctx.require("program.manage");
      const b = zProgramCreate.parse(req.body ?? {});
      checkDates(b.starts_on, b.ends_on);
      const exists = await ctx.q("SELECT 1 FROM programs WHERE lower(name) = lower($1)", [b.name]);
      if (exists.length) throw new DomainError("CONFLICT", "Đã có chương trình cùng tên", { fieldErrors: { name: "Trùng tên" } });
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const id = newId("prg");
        const code = await nextCode(q, ctx.tenant.id, "PRG", 2);
        await q.query(
          "INSERT INTO programs (id, tenant_id, code, name, products, audience, regions, currency, starts_on, ends_on, state, owner_member_id, landing_hosts, restricted_channels, new_customer_rule, repurchase_rule, payout_condition, note, eligibility, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,'VND',$8,$9,'draft',$10,$11,$12,$13,$14,NULL,$15,$16,$17,$17,1)",
          [id, ctx.tenant.id, code, b.name, b.products, b.audience, b.regions ?? "Toàn quốc", b.starts_on ?? null, b.ends_on ?? null, ctx.member.id, b.landing_hosts, b.restricted_channels, b.new_customer_rule ?? null, b.repurchase_rule ?? null, b.note ?? null, b.eligibility ? JSON.stringify(b.eligibility) : null, now]
        );
        await ctx.audit(q, { action: "program.created", object_type: "program", object_id: id, summary: `Tạo chương trình nháp ${code} · ${b.name}`, after: { products: b.products, audience: b.audience, landing_hosts: b.landing_hosts } });
        await ctx.outbox(q, { aggregate_type: "program", aggregate_id: id, aggregate_version: 1, type: "ProgramCreated", payload: { id, code, version: 1 } });
        return { id, code };
      });
      ctx.emit({ to: "tenant", type: "policy.updated", data: { id: out.id } });
      return { status: 201, body: { data: { ...out, state: "draft", version: 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Sửa chương trình nháp (expected_version). Chương trình đang chạy: đổi điều kiện cần phiên bản chính sách/thoả thuận mới. */
  app.put("/api/v1/programs/:id", async (req, reply) =>
    withIdempotency(req, reply, "PUT /programs/:id", async () => {
      const ctx = req.ctx;
      ctx.require("program.manage");
      const p = await loadProgram(ctx, (req.params as { id: string }).id);
      const b = zProgramUpdate.parse(req.body ?? {});
      assertVersion(p.version, b.expected_version, `Chương trình ${p.code}`);
      if (p.state !== "draft") throw new DomainError("CONFLICT", "Chương trình đang chạy: thay đổi điều kiện cần phiên bản chính sách hoặc thoả thuận mới, không sửa trực tiếp");
      checkDates(b.starts_on === undefined ? p.starts_on : b.starts_on, b.ends_on === undefined ? p.ends_on : b.ends_on);
      const next = { ...p, ...Object.fromEntries(Object.entries(b).filter(([k, v]) => k !== "expected_version" && v !== undefined)) } as ProgramRow;
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        const r = await q.query(
          "UPDATE programs SET name = $3, products = $4, audience = $5, regions = $6, starts_on = $7, ends_on = $8, landing_hosts = $9, restricted_channels = $10, new_customer_rule = $11, repurchase_rule = $12, note = $13, eligibility = $14, updated_at = $15, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id",
          [p.id, p.version, next.name, next.products, next.audience, next.regions, next.starts_on, next.ends_on, next.landing_hosts, next.restricted_channels, next.new_customer_rule, next.repurchase_rule, next.note, next.eligibility ? JSON.stringify(next.eligibility) : null, now]
        );
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", undefined, { currentVersion: Number(p.version) + 1 });
        await ctx.audit(q, { action: "program.updated", object_type: "program", object_id: p.id, summary: `Sửa chương trình nháp ${p.code}`, before: { products: p.products, audience: p.audience, landing_hosts: p.landing_hosts, eligibility: p.eligibility }, after: { products: next.products, audience: next.audience, landing_hosts: next.landing_hosts, eligibility: next.eligibility } });
        await ctx.outbox(q, { aggregate_type: "program", aggregate_id: p.id, aggregate_version: Number(p.version) + 1, type: "ProgramUpdated", payload: { id: p.id, version: Number(p.version) + 1 } });
      });
      return { status: 200, body: { data: { id: p.id, code: p.code, version: Number(p.version) + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Mở chương trình: chỉ khi đủ điều kiện tham gia, công thức đã duyệt và phát hành, ghi nhận, người duyệt, landing, thoả thuận, ngày bắt đầu. */
  app.post("/api/v1/programs/:id/activate", async (req, reply) =>
    withIdempotency(req, reply, "POST /programs/:id/activate", async () => {
      const ctx = req.ctx;
      ctx.require("program.manage");
      const p = await loadProgram(ctx, (req.params as { id: string }).id);
      const b = z.strictObject({ expected_version: zExpectedVersion }).parse(req.body ?? {});
      assertVersion(p.version, b.expected_version, `Chương trình ${p.code}`);
      assertProgramTransition(p.state, "active");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        const readiness = await programReadiness(q, p, now);
        const missing = readiness.filter((r) => !r.ok);
        if (missing.length) throw new DomainError("GATE_FAILED", `Chưa đủ điều kiện mở chương trình: ${missing.map((m) => m.label).join(", ")}`, { context: { missing: missing.map((m) => ({ key: m.key, label: m.label, detail: m.detail })) } });
        const r = await q.query("UPDATE programs SET state = 'active', updated_at = $3, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [p.id, p.version, now]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT");
        await ctx.audit(q, { action: "program.activated", object_type: "program", object_id: p.id, summary: `Mở chương trình ${p.code}`, before: { state: p.state }, after: { state: "active" } });
        await ctx.outbox(q, { aggregate_type: "program", aggregate_id: p.id, aggregate_version: Number(p.version) + 1, type: "ProgramActivated", payload: { id: p.id, version: Number(p.version) + 1 } });
      });
      ctx.emit({ to: "tenant", type: "policy.updated", data: { id: p.id } });
      return { status: 200, body: { data: { id: p.id, code: p.code, state: "active", version: Number(p.version) + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Thêm landing cho chương trình: URL phải thuộc tên miền được phép của chương trình (chặn chuyển hướng tuỳ ý). */
  app.post("/api/v1/programs/:id/landings", async (req, reply) =>
    withIdempotency(req, reply, "POST /programs/:id/landings", async () => {
      const ctx = req.ctx;
      ctx.require("program.manage");
      const p = await loadProgram(ctx, (req.params as { id: string }).id);
      const b = z.strictObject({ title: z.string().trim().min(2).max(120), url: z.string().trim().max(500) }).parse(req.body ?? {});
      const u = assertDestination(b.url, p.landing_hosts);
      const out = await ctx.tx(async (q) => {
        const id = newId("ldg");
        const code = await nextCode(q, ctx.tenant.id, "LDG", 2);
        await q.query("INSERT INTO landings (id, tenant_id, code, program_id, title, url, host, allowed, state) VALUES ($1,$2,$3,$4,$5,$6,$7,true,'active')", [id, ctx.tenant.id, code, p.id, b.title, u.toString(), u.hostname]);
        await ctx.audit(q, { action: "landing.created", object_type: "landing", object_id: id, summary: `Thêm landing ${code} (${u.hostname}) cho ${p.code}` });
        await ctx.outbox(q, { aggregate_type: "landing", aggregate_id: id, type: "LandingAdded", payload: { id, code, program_id: p.id } });
        return { id, code, url: u.toString(), host: u.hostname };
      });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Chính sách

  /** Danh sách phiên bản chính sách (gộp theo mã). */
  app.get("/api/v1/policies", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("program.read");
    const rows = await ctx.q<PolicyVersionRow & { program_code: string }>("SELECT pv.*, p.code AS program_code FROM policy_versions pv JOIN programs p ON p.id = pv.program_id ORDER BY pv.policy_code, pv.version DESC");
    return sendOk(reply, rows.map((r) => ({ ...versionDto(r), program_code: r.program_code, state_label: labelOf(POLICY_STATE, r.state) })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** M08 · chính sách theo mã (hoặc id phiên bản): mọi phiên bản, bản hiệu lực hiện tại, phê duyệt, phép tính minh hoạ một đơn (mặc định O-004). */
  app.get("/api/v1/policies/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("program.read");
    const ref = (req.params as { id: string }).id;
    const qy = z.object({ order: z.string().max(40).optional() }).parse(req.query ?? {});
    const any = await loadVersion(ctx, ref);
    const code = any.policy_code;
    const now = ctx.nowIso();
    const program = await loadProgram(ctx, any.program_id);
    // Phép tính minh hoạ: cần quyền xem đơn và đối tác của dòng trong phạm vi
    const orderRef = qy.order ?? "O-004";
    let exampleLine: string | null = null;
    let exampleReason: string | null = null;
    if (!ctx.has("order.read")) exampleReason = "Bạn không có quyền xem đơn để mô phỏng";
    else {
      const line = (await ctx.q<{ id: string; partner_id: string | null }>("SELECT id, partner_id FROM order_lines WHERE id = $1 OR order_id = $1 ORDER BY line_no LIMIT 1", [orderRef]))[0];
      if (!line || (line.partner_id && !(await canSeePartner(ctx, line.partner_id))) || (!line.partner_id && (await visiblePartnerIds(ctx)) !== "all")) exampleReason = "Không tìm thấy đơn trong phạm vi bạn được xem";
      else exampleLine = line.id;
    }
    const data = await ctx.tx(async (q) => {
      const versions = (await q.query<PolicyVersionRow>("SELECT * FROM policy_versions WHERE policy_code = $1 ORDER BY version DESC", [code])).rows;
      const approvals = (await q.query<{ object_id: string; code: string; state: string; content_hash: string; maker_member_id: string; decided_by: string | null; decided_at: Date | null; decision_reason: string | null; created_at: Date }>("SELECT object_id, code, state, content_hash, maker_member_id, decided_by, decided_at, decision_reason, created_at FROM approvals WHERE object_type = 'policy_version' AND object_id = ANY($1) ORDER BY created_at DESC", [versions.map((v) => v.id)])).rows;
      const eff = await effectiveVersion(q, program.id, now);
      const pol = (await q.query<{ approver_roles: string[]; require_step_up: boolean; require_separate_maker: boolean; description: string }>("SELECT approver_roles, require_step_up, require_separate_maker, description FROM approval_policies WHERE object_type = 'policy_version'")).rows[0] ?? null;
      const example = exampleLine ? await workedExample(q, exampleLine) : null;
      const pinned = (await q.query<{ policy_version_id: string; n: number }>("SELECT policy_version_id, count(*)::int AS n FROM order_lines WHERE policy_version_id = ANY($1) GROUP BY policy_version_id", [versions.map((v) => v.id)])).rows;
      return { versions, approvals, eff, pol, example, pinned };
    });
    const people = await membersLite(ctx, [...data.versions.flatMap((v) => [v.proposed_by, v.approved_by]), ...data.approvals.flatMap((a) => [a.maker_member_id, a.decided_by])]);
    const versions = data.versions.map((v) => {
      const ap = data.approvals.find((a) => a.object_id === v.id) ?? null;
      const from = v.effective_from ? new Date(v.effective_from).getTime() : null;
      const to = v.effective_to ? new Date(v.effective_to).getTime() : null;
      const t = Date.parse(now);
      return {
        ...versionDto(v),
        state_label: labelOf(POLICY_STATE, v.state),
        effective_now: ["active", "scheduled", "retired"].includes(v.state) && from !== null && from <= t && (to === null || to > t),
        pinned_lines: Number(data.pinned.find((x) => x.policy_version_id === v.id)?.n ?? 0),
        proposed_by_member: people.get(v.proposed_by ?? "") ?? null,
        approved_by_member: people.get(v.approved_by ?? "") ?? null,
        approval: ap ? { code: ap.code, state: ap.state, content_hash: ap.content_hash, maker: people.get(ap.maker_member_id) ?? null, decided_by: ap.decided_by ? people.get(ap.decided_by) ?? null : null, decided_at: iso(ap.decided_at), reason: ap.decision_reason, created_at: iso(ap.created_at) } : null
      };
    });
    return sendOk(
      reply,
      {
        code,
        program: { id: program.id, code: program.code, name: program.name },
        scope_key: any.scope_key,
        selected_id: ref === code ? (data.eff?.policy_code === code ? data.eff.id : versions[0]?.id ?? null) : any.id,
        current: data.eff && data.eff.policy_code === code ? versionDto(data.eff) : null,
        versions,
        approval_policy: data.pol,
        example: data.example,
        now
      },
      ctx.meta({ as_of: now, freshness: "fresh", completeness: "complete", missing_reasons: exampleReason ? { example: exampleReason } : undefined, warnings: versions.some((v) => v.demo_only) ? ["Tỷ lệ trong chính sách là ví dụ thiết kế (demo_only), chưa phải chính sách TAKI đã duyệt."] : [] })
    );
  });

  const zCreateVersion = z.strictObject({ rule_json: zPolicyRule, title: z.string().trim().min(3).max(120).optional(), change_note: zReason });

  /** Tạo mã chính sách đầu tiên cho chương trình chưa có (POL-0N v1 nháp). */
  app.post("/api/v1/policies", async (req, reply) =>
    withIdempotency(req, reply, "POST /policies", async () => {
      const ctx = req.ctx;
      ctx.require("policy.propose");
      const b = z.strictObject({ program_id: z.string().min(1).max(60), rule_json: zPolicyRule, title: z.string().trim().min(3).max(120).optional(), change_note: zReason }).parse(req.body ?? {});
      const p = await loadProgram(ctx, b.program_id);
      const has = await ctx.q<{ policy_code: string }>("SELECT policy_code FROM policy_versions WHERE program_id = $1 LIMIT 1", [p.id]);
      if (has.length) throw new DomainError("CONFLICT", `Chương trình đã có ${has[0].policy_code}; tạo phiên bản mới thay vì mã mới`, { context: { policy_code: has[0].policy_code } });
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const code = await nextCode(q, ctx.tenant.id, "POL", 2);
        const id = newPolicyVersionId();
        const hash = ruleHash(b.rule_json);
        await q.query("INSERT INTO policy_versions (id, tenant_id, policy_code, version, program_id, scope_key, title, state, rule_json, content_hash, effective_from, effective_to, demo_only, proposed_by, change_note, created_at, updated_at, row_version) VALUES ($1,$2,$3,1,$4,$5,$6,'draft',$7,$8,NULL,NULL,$9,$10,$11,$12,$12,1)", [id, ctx.tenant.id, code, p.id, `${p.code}:all`, b.title ?? `${code} v1 · ${p.name}`, JSON.stringify(b.rule_json), hash, ctx.isDemoTenant, ctx.member.id, b.change_note, now]);
        await ctx.audit(q, { action: "policy.draft_created", object_type: "policy_version", object_id: id, summary: `Tạo nháp ${code} v1 cho ${p.code}`, reason: b.change_note, after: { rate_bps: b.rule_json.rate_bps, hash } });
        await ctx.outbox(q, { aggregate_type: "policy_version", aggregate_id: id, aggregate_version: 1, type: "PolicyDraftCreated", payload: { id, policy_code: code, version: 1 } });
        return { id, policy_code: code, version: 1, state: "draft", content_hash: hash, row_version: 1 };
      });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Nháp phiên bản mới của một mã chính sách (rule_json có schema). */
  app.post("/api/v1/policies/:id/versions", async (req, reply) =>
    withIdempotency(req, reply, "POST /policies/:id/versions", async () => {
      const ctx = req.ctx;
      ctx.require("policy.propose");
      const base = await loadVersion(ctx, (req.params as { id: string }).id);
      const b = zCreateVersion.parse(req.body ?? {});
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const max = Number((await q.query<{ v: number }>("SELECT max(version)::int AS v FROM policy_versions WHERE policy_code = $1", [base.policy_code])).rows[0].v);
        const version = max + 1;
        const id = newPolicyVersionId();
        const hash = ruleHash(b.rule_json);
        await q.query("INSERT INTO policy_versions (id, tenant_id, policy_code, version, program_id, scope_key, title, state, rule_json, content_hash, effective_from, effective_to, demo_only, proposed_by, change_note, created_at, updated_at, row_version) VALUES ($1,$2,$3,$4,$5,$6,$7,'draft',$8,$9,NULL,NULL,$10,$11,$12,$13,$13,1)", [id, ctx.tenant.id, base.policy_code, version, base.program_id, base.scope_key, b.title ?? `${base.policy_code} v${version} · Đề xuất`, JSON.stringify(b.rule_json), hash, ctx.isDemoTenant, ctx.member.id, b.change_note, now]);
        await ctx.audit(q, { action: "policy.draft_created", object_type: "policy_version", object_id: id, summary: `Tạo nháp ${base.policy_code} v${version}`, reason: b.change_note, before: { from_version: Number(base.version), rate_bps: base.rule_json?.rate_bps }, after: { rate_bps: b.rule_json.rate_bps, hash } });
        await ctx.outbox(q, { aggregate_type: "policy_version", aggregate_id: id, aggregate_version: 1, type: "PolicyDraftCreated", payload: { id, policy_code: base.policy_code, version } });
        return { id, policy_code: base.policy_code, version, state: "draft", content_hash: hash, row_version: 1 };
      });
      ctx.emit({ to: "tenant", type: "policy.updated", data: { id: out.id } });
      return { status: 201, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Sửa nháp (chỉ trạng thái draft; phiên bản đã phát hành không sửa nội dung, trigger DB chặn). */
  app.put("/api/v1/policies/:id", async (req, reply) =>
    withIdempotency(req, reply, "PUT /policies/:id", async () => {
      const ctx = req.ctx;
      ctx.require("policy.propose");
      const v = await loadVersion(ctx, (req.params as { id: string }).id);
      const b = z.strictObject({ rule_json: zPolicyRule, title: z.string().trim().min(3).max(120).optional(), change_note: zReason, expected_version: zExpectedVersion }).parse(req.body ?? {});
      assertVersion(v.row_version, b.expected_version, `${v.policy_code} v${v.version}`);
      if (v.state !== "draft") throw new DomainError("CONFLICT", "Chỉ sửa được bản nháp; bản đã gửi duyệt hoặc phát hành cần tạo phiên bản mới");
      const hash = ruleHash(b.rule_json);
      await ctx.tx(async (q) => {
        const r = await q.query("UPDATE policy_versions SET rule_json = $3, content_hash = $4, title = COALESCE($5, title), change_note = $6, updated_at = $7, row_version = row_version + 1 WHERE id = $1 AND row_version = $2 AND state = 'draft' RETURNING id", [v.id, v.row_version, JSON.stringify(b.rule_json), hash, b.title ?? null, b.change_note, ctx.nowIso()]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT");
        await ctx.audit(q, { action: "policy.draft_updated", object_type: "policy_version", object_id: v.id, summary: `Sửa nháp ${v.policy_code} v${v.version}`, reason: b.change_note, before: { hash: v.content_hash, rate_bps: v.rule_json?.rate_bps }, after: { hash, rate_bps: b.rule_json.rate_bps } });
        await ctx.outbox(q, { aggregate_type: "policy_version", aggregate_id: v.id, aggregate_version: Number(v.row_version) + 1, type: "PolicyDraftUpdated", payload: { id: v.id, version: Number(v.row_version) + 1 } });
      });
      return { status: 200, body: { data: { id: v.id, content_hash: hash, row_version: Number(v.row_version) + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Mô phỏng: từng đơn bị ảnh hưởng (target theo bản đã ghim vs theo bản này). Chỉ đọc, KHÔNG ghi sổ. */
  app.post("/api/v1/policies/:id/simulate", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("program.read");
    ctx.require("order.read");
    const v = await loadVersion(ctx, (req.params as { id: string }).id);
    const b = z.strictObject({ rule_json: zPolicyRule.optional(), order_ids: z.array(z.string().min(1).max(40)).max(200).optional() }).parse(req.body ?? {});
    if (b.rule_json && v.state !== "draft") throw new DomainError("VALIDATION_FAILED", "Chỉ thử rule chưa lưu trên bản nháp", { fieldErrors: { rule_json: "Bản đã gửi duyệt/phát hành dùng đúng nội dung đã lưu" } });
    const rule = b.rule_json ?? v.rule_json;
    const partnerIds = await visiblePartnerIds(ctx);
    const out = await ctx.tx((q) => simulatePolicy(q, { programId: v.program_id, rateBps: Number(rule.rate_bps), partnerIds, orderIds: b.order_ids ?? null, versionLabel: `${v.policy_code} v${v.version}` }));
    const partners = await ctx.q<{ id: string; code: string; name: string }>("SELECT id, code, name FROM partners WHERE id = ANY($1)", [[...new Set(out.lines.map((l) => l.partner_id).filter(Boolean))]]);
    const pm = new Map(partners.map((p) => [p.id, p]));
    return sendOk(reply, { ...out, policy_version_id: v.id, content_hash: b.rule_json ? ruleHash(b.rule_json) : v.content_hash, lines: out.lines.map((l) => ({ ...l, partner_code: l.partner_id ? pm.get(l.partner_id)?.code ?? null : null, partner_name: l.partner_id ? pm.get(l.partner_id)?.name ?? null : null })) }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", definition_version: `${v.policy_code}/v${v.version}` }));
  });

  /** Gửi duyệt: draft → review, chốt hash; owner duyệt riêng (người đề xuất không tự duyệt). */
  app.post("/api/v1/policies/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /policies/:id/submit", async () => {
      const ctx = req.ctx;
      ctx.require("policy.propose");
      const v = await loadVersion(ctx, (req.params as { id: string }).id);
      const b = z.strictObject({ expected_version: zExpectedVersion }).parse(req.body ?? {});
      assertVersion(v.row_version, b.expected_version, `${v.policy_code} v${v.version}`);
      assertTransition("policy", v.state, "review");
      const parsed = zPolicyRule.safeParse(v.rule_json);
      if (!parsed.success) throw new DomainError("VALIDATION_FAILED", "rule_json chưa đúng schema; sửa nháp trước khi gửi duyệt");
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const r = await q.query("UPDATE policy_versions SET state = 'review', updated_at = $3, row_version = row_version + 1 WHERE id = $1 AND row_version = $2 AND state = 'draft' RETURNING id", [v.id, v.row_version, now]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT");
        const ap = await createApproval(q, ctx, { object_type: "policy_version", object_id: v.id, content_hash: v.content_hash, revision: Number(v.row_version) + 1, title: `${v.policy_code} v${v.version} · tỷ lệ ${(Number(v.rule_json.rate_bps) / 100).toString().replace(".", ",")}%`, summary: v.change_note });
        await ctx.audit(q, { action: "policy.submitted", object_type: "policy_version", object_id: v.id, summary: `Gửi duyệt ${v.policy_code} v${v.version}`, after: { hash: v.content_hash, approval: ap.code } });
        await ctx.outbox(q, { aggregate_type: "policy_version", aggregate_id: v.id, aggregate_version: Number(v.row_version) + 1, type: "PolicySubmitted", payload: { id: v.id, version: Number(v.row_version) + 1, approval_id: ap.id } });
        const owners = await membersWithRole(q, "owner");
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: owners, category: "policy", kind: "policy.review", title: `Chờ duyệt ${v.policy_code} v${v.version}`, link: `/policies/${v.policy_code}`, object_type: "policy_version", object_id: v.id, actor_member_id: ctx.member.id, at: now, priority: "high" });
        return { approval: { id: ap.id, code: ap.code, content_hash: ap.content_hash, state: ap.state } };
      });
      ctx.emit({ to: "tenant", type: "policy.updated", data: { id: v.id } });
      ctx.emit({ to: "tenant", type: "badge.changed", data: { id: v.id } });
      return { status: 200, body: { data: { id: v.id, state: "review", row_version: Number(v.row_version) + 1, ...out }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Rút yêu cầu duyệt (review → draft) để sửa; approval pending chuyển withdrawn. */
  app.post("/api/v1/policies/:id/withdraw", async (req, reply) =>
    withIdempotency(req, reply, "POST /policies/:id/withdraw", async () => {
      const ctx = req.ctx;
      ctx.require("policy.propose");
      const v = await loadVersion(ctx, (req.params as { id: string }).id);
      const b = z.strictObject({ expected_version: zExpectedVersion, reason: zReason }).parse(req.body ?? {});
      assertVersion(v.row_version, b.expected_version, `${v.policy_code} v${v.version}`);
      assertTransition("policy", v.state, "draft");
      const approved = await ctx.q("SELECT 1 FROM approvals WHERE object_type = 'policy_version' AND object_id = $1 AND state = 'approved'", [v.id]);
      if (approved.length) throw new DomainError("CONFLICT", "Bản đã được duyệt: không rút về nháp; tạo phiên bản mới nếu cần đổi");
      await ctx.tx(async (q) => {
        const r = await q.query("UPDATE policy_versions SET state = 'draft', updated_at = $3, row_version = row_version + 1 WHERE id = $1 AND row_version = $2 AND state = 'review' RETURNING id", [v.id, v.row_version, ctx.nowIso()]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT");
        await q.query("UPDATE approvals SET state = 'withdrawn', decision_reason = $2, version = version + 1 WHERE object_type = 'policy_version' AND object_id = $1 AND state = 'pending'", [v.id, b.reason]);
        await ctx.audit(q, { action: "policy.withdrawn", object_type: "policy_version", object_id: v.id, summary: `Rút yêu cầu duyệt ${v.policy_code} v${v.version}`, reason: b.reason });
        await ctx.outbox(q, { aggregate_type: "policy_version", aggregate_id: v.id, aggregate_version: Number(v.row_version) + 1, type: "PolicyWithdrawn", payload: { id: v.id, version: Number(v.row_version) + 1 } });
      });
      ctx.emit({ to: "tenant", type: "policy.updated", data: { id: v.id } });
      return { status: 200, body: { data: { id: v.id, state: "draft", row_version: Number(v.row_version) + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Duyệt/từ chối theo hash (owner, step-up, người đề xuất không tự duyệt). */
  app.post("/api/v1/policies/:id/decide", async (req, reply) =>
    withIdempotency(req, reply, "POST /policies/:id/decide", async () => {
      const ctx = req.ctx;
      ctx.require("policy.approve");
      const v = await loadVersion(ctx, (req.params as { id: string }).id);
      const b = z.strictObject({ decision: z.enum(["approve", "reject"]), expected_hash: z.string().min(10).max(80), reason: zReason }).parse(req.body ?? {});
      const ap = (await ctx.q<{ id: string }>("SELECT id FROM approvals WHERE object_type = 'policy_version' AND object_id = $1 AND state = 'pending' ORDER BY created_at DESC LIMIT 1", [v.id]))[0];
      if (!ap) throw new DomainError("APPROVAL_STALE", "Không có yêu cầu duyệt đang chờ cho phiên bản này");
      const after = await decideApproval(ctx, ap.id, b);
      ctx.emit({ to: "tenant", type: "badge.changed", data: { id: v.id } });
      return { status: 200, body: { data: { id: v.id, approval: { id: after.id, code: after.code, state: after.state, content_hash: after.content_hash }, state: after.state === "rejected" ? "rejected" : v.state }, meta: ctx.meta() } };
    }, { required: true })
  );

  /**
   * PolicyPublish {version, content_hash, effective_from} (+ end_previous): 202 scheduled.
   * Thiếu phê duyệt → GATE_FAILED; hash lệch → CONTENT_HASH_MISMATCH; hồi tố → VALIDATION_FAILED; chồng cùng scope → POLICY_OVERLAP
   * trừ khi end_previous = true (kết thúc bản cũ tại effective_from, cùng transaction).
   */
  app.post("/api/v1/policies/:id/publish", async (req, reply) =>
    withIdempotency(req, reply, "POST /policies/:id/publish", async () => {
      const ctx = req.ctx;
      ctx.require("policy.approve");
      ctx.requireStepUp();
      const v = await loadVersion(ctx, (req.params as { id: string }).id);
      const b = z.strictObject({ version: z.number().int().min(0), content_hash: z.string().min(1).max(80), effective_from: zIsoTime, end_previous: z.boolean().optional() }).parse(req.body ?? {});
      if (b.version !== Number(v.version)) throw new DomainError("VERSION_CONFLICT", `Đang phát hành v${b.version} nhưng bản này là v${v.version}`, { currentVersion: Number(v.version) });
      if (b.content_hash !== v.content_hash) throw new DomainError("CONTENT_HASH_MISMATCH", "Nội dung chính sách khác với bản bạn đang xem");
      if (v.state !== "review") throw new DomainError("CONFLICT", `Phiên bản đang ở trạng thái ${labelOf(POLICY_STATE, v.state)}; chỉ phát hành bản đã duyệt`);
      const approved = await ctx.q("SELECT 1 FROM approvals WHERE object_type = 'policy_version' AND object_id = $1 AND state = 'approved' AND content_hash = $2", [v.id, v.content_hash]);
      if (!approved.length) throw new DomainError("GATE_FAILED", "Chưa có phê duyệt hợp lệ cho đúng nội dung (hash) này");
      const from = new Date(b.effective_from).toISOString();
      const now = ctx.nowIso();
      if (Date.parse(from) < Date.parse(now)) throw new DomainError("VALIDATION_FAILED", "Không phát hành hồi tố: ngày hiệu lực phải từ thời điểm hiện tại trở đi (điều chỉnh hồi tố cần quy trình riêng)", { fieldErrors: { effective_from: "Phải ở tương lai" } });
      const conflicts = (rows: PolicyVersionRow[]) => rows.map((o) => ({ id: o.id, label: `${o.policy_code} v${o.version}`, state: o.state, effective_from: iso(o.effective_from), effective_to: iso(o.effective_to) }));
      const result = await ctx.tx(async (q) => {
        const overlaps = await findOverlaps(q, v.scope_key, v.id, from, null);
        if (overlaps.length && !b.end_previous) throw new DomainError("POLICY_OVERLAP", `Chồng hiệu lực với ${overlaps.map((o) => `${o.policy_code} v${o.version}`).join(", ")} cùng phạm vi ${v.scope_key}. Chọn kết thúc bản cũ tại ngày hiệu lực mới hoặc đổi ngày.`, { context: { conflicts: conflicts(overlaps) } });
        const cannotEnd = overlaps.filter((o) => !o.effective_from || new Date(o.effective_from).getTime() >= Date.parse(from));
        if (cannotEnd.length) throw new DomainError("POLICY_OVERLAP", `Không kết thúc được ${cannotEnd.map((o) => `${o.policy_code} v${o.version}`).join(", ")} vì bắt đầu từ hoặc sau ngày hiệu lực mới`, { context: { conflicts: conflicts(cannotEnd) } });
        const ended: string[] = [];
        try {
          for (const o of overlaps) {
            await q.query("UPDATE policy_versions SET effective_to = $2, updated_at = $3, row_version = row_version + 1 WHERE id = $1", [o.id, from, now]);
            await ctx.audit(q, { action: "policy.ended", object_type: "policy_version", object_id: o.id, summary: `Kết thúc ${o.policy_code} v${o.version} tại ${from} khi phát hành v${v.version}`, before: { effective_to: iso(o.effective_to) }, after: { effective_to: from } });
            await ctx.outbox(q, { aggregate_type: "policy_version", aggregate_id: o.id, aggregate_version: Number(o.row_version) + 1, type: "PolicyEndScheduled", payload: { id: o.id, effective_to: from } });
            ended.push(`${o.policy_code} v${o.version}`);
          }
          assertTransition("policy", "review", "scheduled");
          const r = await q.query("UPDATE policy_versions SET state = 'scheduled', effective_from = $3, effective_to = NULL, updated_at = $4, row_version = row_version + 1 WHERE id = $1 AND row_version = $2 AND state = 'review' RETURNING id", [v.id, v.row_version, from, now]);
          if (!r.rows.length) throw new DomainError("VERSION_CONFLICT");
        } catch (e) {
          if (String((e as Error).message ?? "").includes("chồng nhau")) throw new DomainError("POLICY_OVERLAP", "Hai phiên bản hiệu lực chồng nhau cùng phạm vi (DB từ chối)");
          throw e;
        }
        await ctx.audit(q, { action: "policy.published", object_type: "policy_version", object_id: v.id, summary: `Phát hành ${v.policy_code} v${v.version} hiệu lực từ ${from}${ended.length ? `; kết thúc ${ended.join(", ")}` : ""}`, after: { effective_from: from, content_hash: v.content_hash, ended } });
        await ctx.outbox(q, { aggregate_type: "policy_version", aggregate_id: v.id, aggregate_version: Number(v.row_version) + 1, type: "PolicyScheduled", payload: { id: v.id, version: Number(v.version), effective_from: from, content_hash: v.content_hash } });
        const sync = await syncPolicyStates(q, ctx.tenant.id, now, ctx.member.id, ctx.traceId);
        const st = (await q.query<{ state: string }>("SELECT state FROM policy_versions WHERE id = $1", [v.id])).rows[0].state;
        return { ended, state: st, activated: sync.activated };
      });
      ctx.emit({ to: "tenant", type: "policy.updated", data: { id: v.id } });
      return { status: 202, body: { data: { id: v.id, state: result.state, version: Number(v.version), effective_from: from, ended_previous: result.ended, note: "Chỉ áp dụng đơn xác nhận từ ngày hiệu lực; đơn đã ghim giữ phiên bản cũ." }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Cấp bậc

  const tierDto = (r: TierRuleRow) => ({
    tier: r.tier,
    rank: Number(r.rank),
    note: r.note,
    min_basis_minor: r.min_basis_minor,
    rate_bps: r.rate_bps === null ? null : Number(r.rate_bps),
    bonus: r.bonus_rule_id ? { rule_id: r.bonus_rule_id, amount_minor: r.bonus_minor, cap_minor: r.bonus_cap_minor, condition: r.bonus_condition } : null,
    configured: r.min_basis_minor !== null,
    status_label: r.min_basis_minor === null ? "Ngưỡng chưa cấu hình" : "Đã cấu hình",
    demo_only: r.demo_only,
    updated_by: r.updated_by,
    updated_at: iso(r.updated_at)
  });

  /** M09 · cấu trúc cấp bậc, nguyên tắc áp dụng, cấp đã chốt và điều chỉnh do nguồn tới muộn (theo phạm vi đối tác). */
  app.get("/api/v1/tiers", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("program.read");
    const qy = z.object({ program: z.string().max(40).optional() }).parse(req.query ?? {});
    const p = await loadProgram(ctx, qy.program ?? "PRG-01");
    const scope = await visiblePartnerIds(ctx);
    const now = ctx.nowIso();
    const data = await ctx.tx(async (q) => {
      const rules = await loadTierRules(q, p.id);
      const eff = await effectiveVersion(q, p.id, now);
      const periods = (await q.query<{ code: string; state: string }>("SELECT code, state FROM periods ORDER BY code DESC")).rows;
      const assignments = (await q.query<any>("SELECT pt.*, pt.basis_minor::text AS basis, p.code AS partner_code, p.name AS partner_name FROM partner_tiers pt JOIN partners p ON p.id = pt.partner_id WHERE pt.program_id = $1 ORDER BY pt.applies_to_period DESC, p.code", [p.id])).rows.filter((a) => scope === "all" || scope.includes(a.partner_id));
      const adjustments = (await q.query<any>("SELECT ta.*, ta.locked_basis_minor::text AS locked_basis, ta.recomputed_basis_minor::text AS recomputed_basis, ta.delta_minor::text AS delta, p.code AS partner_code FROM tier_adjustments ta JOIN partners p ON p.id = ta.partner_id WHERE ta.program_id = $1 ORDER BY ta.created_at DESC", [p.id])).rows.filter((a) => scope === "all" || scope.includes(a.partner_id));
      return { rules, eff, periods, assignments, adjustments };
    });
    const missing = missingThresholds(data.rules);
    return sendOk(
      reply,
      {
        program: { id: p.id, code: p.code, name: p.name },
        rules: data.rules.map(tierDto),
        configured: missing.length === 0,
        missing,
        rules_hash: rulesHash(data.rules),
        tier_policy: data.eff?.rule_json?.tier_policy ?? null,
        principles: {
          headline: "Chốt cấp kỳ trước → áp dụng kỳ sau",
          detail: "Không thay tỷ lệ hồi tố. Thưởng mốc phải có rule, trần và điều kiện riêng; không mặc định thưởng tuyển người.",
          basis: "Cơ sở sau hoàn: Σ max(0, min(E, C) − R) của dòng đã khoá attribution, xác nhận trong kỳ (giờ Việt Nam)",
          recruitment_bonus: false
        },
        periods: data.periods,
        assignments: data.assignments.map((a: any) => ({ id: a.id, partner_id: a.partner_id, partner_code: a.partner_code, partner_name: a.partner_name, basis_period: a.basis_period, applies_to_period: a.applies_to_period, tier: a.tier, basis_minor: a.basis, locked_at: iso(a.locked_at), locked_by: a.locked_by, adjustment_note: a.adjustment_note })),
        adjustments: data.adjustments.map((a: any) => ({ id: a.id, partner_code: a.partner_code, basis_period: a.basis_period, applies_to_period: a.applies_to_period, locked_tier: a.locked_tier, locked_basis_minor: a.locked_basis, recomputed_basis_minor: a.recomputed_basis, recomputed_tier: a.recomputed_tier, delta_minor: a.delta, carry_to_period: a.carry_to_period, note: a.note, created_at: iso(a.created_at) })),
        rate_applied_by_engine: false
      },
      ctx.meta({ as_of: now, warnings: [...(missing.length ? ["Ngưỡng cấp bậc chưa cấu hình: chỉ xem mô phỏng, chưa chốt cấp được."] : []), "Tỷ lệ theo cấp (nếu cấu hình) chưa được engine ghim vào đơn; đơn vẫn dùng tỷ lệ của chính sách đã ghim."] })
    );
  });

  /** Xem mô phỏng xếp hạng (không ghi): cơ sở theo đối tác + cấp nếu ngưỡng đã/giả định cấu hình. */
  app.post("/api/v1/tiers/simulate", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("program.read");
    const b = z.strictObject({ program_id: z.string().min(1).max(60), basis_period: z.string(), rules: z.array(zTierRule).max(TIER_KEYS.length).optional() }).parse(req.body ?? {});
    assertPeriodCode(b.basis_period);
    const p = await loadProgram(ctx, b.program_id);
    const scope = await visiblePartnerIds(ctx);
    const data = await ctx.tx(async (q) => ({ rules: await loadTierRules(q, p.id), basis: await basisForPeriod(q, p.id, b.basis_period), period: (await q.query<{ state: string }>("SELECT state FROM periods WHERE code = $1", [b.basis_period])).rows[0] ?? null }));
    const rules: TierRuleRow[] = b.rules ? data.rules.map((r) => { const o = b.rules!.find((x) => x.tier === r.tier); return o ? { ...r, min_basis_minor: o.min_basis_minor === null ? null : String(o.min_basis_minor), rate_bps: o.rate_bps } : r; }) : data.rules;
    const missing = missingThresholds(rules);
    const rows = data.basis.filter((x) => scope === "all" || scope.includes(x.partner_id)).map((x) => ({ partner_id: x.partner_id, partner_code: x.partner_code, partner_name: x.partner_name, basis_minor: x.basis.toString(), lines_basis_minor: x.lines_basis.toString(), carried_minor: x.carried.toString(), tier: pickTier(rules, x.basis), tier_label: missing.length ? "Chưa cấu hình" : pickTier(rules, x.basis) ?? "Chưa đạt cấp", lines: x.lines }));
    return sendOk(reply, { program: p.code, basis_period: b.basis_period, applies_to_period: nextPeriod(b.basis_period), period_state: data.period?.state ?? null, hypothetical: Boolean(b.rules), configured: missing.length === 0, missing, rows, note: "Mô phỏng không chốt cấp và không đổi tỷ lệ đã ghim." }, ctx.meta({ as_of: ctx.nowIso(), completeness: data.period?.state === "finalized" ? "complete" : "partial", warnings: data.period?.state === "finalized" ? [] : ["Kỳ cơ sở chưa chốt: số liệu có thể còn thay đổi."] }));
  });

  /** Cấu hình ngưỡng/thưởng (chủ doanh nghiệp, xác thực lại). Giá trị vẫn là ví dụ (demo_only) cho tới khi có chính sách đã duyệt. */
  app.put("/api/v1/tiers/rules", async (req, reply) =>
    withIdempotency(req, reply, "PUT /tiers/rules", async () => {
      const ctx = req.ctx;
      ctx.require("policy.approve");
      ctx.requireStepUp();
      const b = z.strictObject({ program_id: z.string().min(1).max(60), expected_hash: z.string().min(10).max(80), rules: z.array(zTierRule).min(1).max(TIER_KEYS.length), reason: zReason }).parse(req.body ?? {});
      const p = await loadProgram(ctx, b.program_id);
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const cur = await loadTierRules(q, p.id);
        if (rulesHash(cur) !== b.expected_hash) throw new DomainError("CONTENT_HASH_MISMATCH", "Cấu hình cấp bậc đã thay đổi; tải lại trước khi lưu");
        for (const r of b.rules) {
          const row = cur.find((x) => x.tier === r.tier);
          if (!row) throw new DomainError("VALIDATION_FAILED", `Chương trình không có cấp ${r.tier}`, { fieldErrors: { rules: `Không có cấp ${r.tier}` } });
        }
        const sorted = cur.map((c) => ({ c, n: b.rules.find((x) => x.tier === c.tier) })).filter((x) => x.n && x.n.min_basis_minor !== null).sort((a, z2) => Number(a.c.rank) - Number(z2.c.rank));
        for (let i = 1; i < sorted.length; i++) if ((sorted[i].n!.min_basis_minor ?? 0) <= (sorted[i - 1].n!.min_basis_minor ?? 0)) throw new DomainError("VALIDATION_FAILED", "Ngưỡng cấp cao hơn phải lớn hơn cấp thấp hơn", { fieldErrors: { rules: "Ngưỡng phải tăng dần theo cấp" } });
        for (const r of b.rules) {
          await q.query("UPDATE tier_rules SET min_basis_minor = $3, rate_bps = $4, bonus_rule_id = $5, bonus_minor = $6, bonus_cap_minor = $7, bonus_condition = $8, note = COALESCE($9, note), updated_by = $10, updated_at = $11 WHERE program_id = $1 AND tier = $2", [p.id, r.tier, r.min_basis_minor, r.rate_bps, r.bonus?.rule_id ?? null, r.bonus?.amount_minor ?? null, r.bonus?.cap_minor ?? null, r.bonus?.condition ?? null, r.note ?? null, ctx.member.id, now]);
        }
        const after = await loadTierRules(q, p.id);
        await ctx.audit(q, { action: "tier_rules.updated", object_type: "program", object_id: p.id, summary: `Cấu hình cấp bậc ${p.code}`, reason: b.reason, before: cur.map((r) => ({ tier: r.tier, min: r.min_basis_minor, rate: r.rate_bps })), after: after.map((r) => ({ tier: r.tier, min: r.min_basis_minor, rate: r.rate_bps })) });
        await ctx.outbox(q, { aggregate_type: "program", aggregate_id: p.id, type: "TierRulesChanged", payload: { id: p.id, rules_hash: rulesHash(after) } });
        return { rules_hash: rulesHash(after), configured: missingThresholds(after).length === 0 };
      });
      ctx.emit({ to: "tenant", type: "policy.updated", data: { id: p.id } });
      return { status: 200, body: { data: out, meta: ctx.meta() } };
    }, { required: true })
  );

  /**
   * Chốt cấp kỳ trước cho kỳ sau (AC10). Kỳ cơ sở phải đã chốt; ngưỡng phải cấu hình.
   * Đã chốt: không đổi cấp; nếu cơ sở đổi do nguồn tới muộn → ghi tier_adjustments mang sang kỳ mở (không đổi rate đã ghim trên đơn).
   */
  app.post("/api/v1/tiers/compute", async (req, reply) =>
    withIdempotency(req, reply, "POST /tiers/compute", async () => {
      const ctx = req.ctx;
      ctx.requireAny("program.manage", "period.manage");
      const b = z.strictObject({ program_id: z.string().min(1).max(60), basis_period: z.string() }).parse(req.body ?? {});
      assertPeriodCode(b.basis_period);
      const p = await loadProgram(ctx, b.program_id);
      const now = ctx.nowIso();
      const applies = nextPeriod(b.basis_period);
      const out = await ctx.tx(async (q) => {
        const per = (await q.query<{ state: string }>("SELECT state FROM periods WHERE code = $1", [b.basis_period])).rows[0];
        if (!per || per.state !== "finalized") throw new DomainError("GATE_FAILED", `Kỳ ${b.basis_period} chưa chốt: chỉ chốt cấp từ kỳ đã chốt (xem mô phỏng trong lúc chờ)`);
        const rules = await loadTierRules(q, p.id);
        const missing = missingThresholds(rules);
        if (missing.length) throw new DomainError("GATE_FAILED", "Ngưỡng cấp bậc chưa cấu hình: không tự điền ngưỡng", { context: { missing } });
        const hash = rulesHash(rules);
        const basis = await basisForPeriod(q, p.id, b.basis_period);
        const carry = await openPeriodFor(q, now);
        const results = [];
        for (const x of basis) {
          const tier = pickTier(rules, x.basis);
          const existing = (await q.query<any>("SELECT pt.*, pt.basis_minor::text AS basis, (SELECT COALESCE(sum(delta_minor),0)::text FROM tier_adjustments ta WHERE ta.partner_tier_id = pt.id) AS adj FROM partner_tiers pt WHERE pt.partner_id = $1 AND pt.program_id = $2 AND pt.applies_to_period = $3", [x.partner_id, p.id, applies])).rows[0];
          if (!existing) {
            if (!tier) {
              results.push({ partner_code: x.partner_code, status: "below_threshold", tier: null, basis_minor: x.basis.toString() });
              continue;
            }
            const id = newId("ptier");
            await q.query("INSERT INTO partner_tiers (id, tenant_id, partner_id, program_id, basis_period, applies_to_period, tier, basis_minor, locked_at, adjustment_note, created_at, locked_by, rules_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NULL,$9,$10,$11)", [id, ctx.tenant.id, x.partner_id, p.id, b.basis_period, applies, tier, x.basis.toString(), now, ctx.member.id, hash]);
            await ctx.audit(q, { action: "tier.locked", object_type: "partner_tier", object_id: id, summary: `Chốt cấp ${tier} cho ${x.partner_code} (cơ sở ${b.basis_period}, áp dụng ${applies})`, after: { tier, basis_minor: x.basis.toString(), rules_hash: hash } });
            await ctx.outbox(q, { aggregate_type: "partner_tier", aggregate_id: id, type: "TierLocked", payload: { id, partner_id: x.partner_id, tier, applies_to_period: applies } });
            results.push({ partner_code: x.partner_code, status: "locked", tier, basis_minor: x.basis.toString() });
            continue;
          }
          const accounted = BigInt(existing.basis) + BigInt(existing.adj);
          const delta = x.basis - accounted;
          if (delta === 0n) {
            results.push({ partner_code: x.partner_code, status: "unchanged", tier: existing.tier, basis_minor: existing.basis });
            continue;
          }
          const recomputedTier = pickTier(rules, x.basis);
          const note = `Nguồn tới muộn làm cơ sở kỳ ${b.basis_period} đổi ${delta > 0n ? "+" : ""}${delta.toString()} đ (còn ${x.basis.toString()} đ): giữ cấp ${existing.tier} đã chốt cho kỳ ${applies}; chênh lệch ghi sang kỳ ${carry} để đánh giá kỳ sau. Không đổi tỷ lệ đã ghim trên đơn.`;
          const adjId = newId("tadj");
          await q.query("INSERT INTO tier_adjustments (id, tenant_id, partner_tier_id, partner_id, program_id, basis_period, applies_to_period, locked_tier, locked_basis_minor, recomputed_basis_minor, recomputed_tier, delta_minor, carry_to_period, note, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) ON CONFLICT (tenant_id, partner_tier_id, recomputed_basis_minor) DO NOTHING", [adjId, ctx.tenant.id, existing.id, x.partner_id, p.id, b.basis_period, applies, existing.tier, existing.basis, x.basis.toString(), recomputedTier, delta.toString(), carry, note, ctx.member.id, now]);
          await q.query("UPDATE partner_tiers SET adjustment_note = $2 WHERE id = $1", [existing.id, note]);
          await ctx.audit(q, { action: "tier.adjustment_recorded", object_type: "partner_tier", object_id: existing.id, summary: `Ghi điều chỉnh cơ sở xếp hạng ${x.partner_code} (${b.basis_period}): ${delta.toString()} đ sang kỳ ${carry}; giữ cấp ${existing.tier}`, before: { basis_minor: existing.basis, tier: existing.tier }, after: { recomputed_basis_minor: x.basis.toString(), recomputed_tier: recomputedTier, carry_to_period: carry } });
          await ctx.outbox(q, { aggregate_type: "partner_tier", aggregate_id: existing.id, type: "TierAdjustmentRecorded", payload: { id: existing.id, adjustment_id: adjId, delta_minor: delta.toString(), carry_to_period: carry } });
          results.push({ partner_code: x.partner_code, status: "adjusted", tier: existing.tier, basis_minor: existing.basis, recomputed_basis_minor: x.basis.toString(), recomputed_tier: recomputedTier, delta_minor: delta.toString(), carry_to_period: carry, note });
        }
        return results;
      });
      ctx.emit({ to: "tenant", type: "policy.updated", data: { id: p.id } });
      return { status: 200, body: { data: { program: p.code, basis_period: b.basis_period, applies_to_period: applies, results: out, note: "Cấp đã chốt không đổi hồi tố; tỷ lệ đã ghim trên đơn không đổi." }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true })
  );
}
