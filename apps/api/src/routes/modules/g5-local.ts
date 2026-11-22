/**
 * S31 SEO địa phương và chi nhánh: chi nhánh (NAP, giờ, khu vực, danh mục, toạ độ, trang location, nguồn chuẩn,
 * xác minh, capability hồ sơ), đối chiếu NAP có nguồn, lưới thứ hạng là mẫu đo theo toạ độ + thời điểm,
 * phản hồi review là nháp cho người có quyền duyệt. Gửi phản hồi qua API chưa hỗ trợ (capability unsupported)
 * → CAPABILITY_UNAVAILABLE; chỉ "đánh dấu đã gửi thủ công". Không tạo chi nhánh/địa chỉ/review giả.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { newId } from "@taki/domain";
import type { Ctx, SiteInfo } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, siteFromQuery } from "../../lib/scope";
import { assertModule, moduleDisabled, siteRef, userNames } from "./g5-common";

const LOCAL_TOP_N = 20;
const NAP_FIELDS = ["name", "address", "phone", "hours"] as const;
type NapField = (typeof NAP_FIELDS)[number];
const FIELD_LABEL: Record<string, string> = { name: "Tên", address: "Địa chỉ", phone: "Điện thoại", hours: "Giờ mở cửa", service_area: "Khu vực phục vụ", category: "Danh mục" };

interface BranchRow {
  id: string; project_id: string; site_id: string; name: string; address: string; phone: string; hours: string; category: string; service_area: string | null;
  lat: string | null; lng: string | null; location_page_url: string | null; source_of_truth: string; verified: boolean; profile_capability: string;
  nap_consistency: string; nap_mismatches: { field: string; truth_source: string; truth_value: string; other_source: string; other_value: string; observed_at: string }[];
  rating: string | null; review_count: number | null; updated_at: Date; version: number;
}
interface NapObs { id: string; branch_id: string; source: string; source_label: string; name: string | null; address: string | null; phone: string | null; hours: string | null; evidence_url: string | null; observed_at: Date }

function norm(field: NapField, v: string | null): string | null {
  if (v === null || v === undefined) return null;
  if (field === "phone") return v.replace(/\D/g, "");
  return v.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
}

/** So nguồn chuẩn (bản ghi chi nhánh) với từng quan sát; thiếu giá trị ở nguồn khác = chưa rõ, không phải lệch. */
function compareNap(b: BranchRow, obs: NapObs[]) {
  const mismatches: BranchRow["nap_mismatches"] = [];
  const unknown: { field: string; source: string }[] = [];
  // So cả trang location (nguồn chuẩn hiển thị) để phát hiện trang lệch bản ghi đã duyệt
  for (const o of obs) {
    for (const f of NAP_FIELDS) {
      const other = o[f];
      if (other === null) { unknown.push({ field: f, source: o.source_label }); continue; }
      if (norm(f, b[f]) !== norm(f, other)) mismatches.push({ field: f, truth_source: b.source_of_truth, truth_value: b[f], other_source: o.source_label, other_value: other, observed_at: iso(o.observed_at)! });
    }
  }
  return { mismatches, unknown, state: obs.length === 0 ? "unknown" : mismatches.length ? "mismatch" : "consistent" };
}

async function capability(ctx: Ctx, site: SiteInfo, cap: string) {
  const r = (await ctx.q<{ status: string; note: string | null; checked_at: Date | null; connection_id: string; conn_status: string; label: string }>(
    "SELECT c.status, c.note, c.checked_at, c.connection_id, n.status AS conn_status, n.label FROM capability_checks c JOIN connections n ON n.id = c.connection_id WHERE n.site_id = $1 AND n.provider = 'local_profile' AND c.capability = $2 LIMIT 1",
    [site.id, cap]
  ))[0];
  return r ? { capability: cap, status: r.status, note: r.note, checked_at: iso(r.checked_at), connection: r.label, connection_status: r.conn_status } : { capability: cap, status: "unknown", note: "Chưa có contract test cho thao tác này", checked_at: null, connection: null, connection_status: null };
}

async function loadBranch(ctx: Ctx, id: string) {
  const b = (await ctx.q<BranchRow>("SELECT * FROM branches WHERE id = $1", [id]))[0];
  if (!b || b.project_id !== ctx.requireProject().id) throw new DomainError("NOT_FOUND");
  const site = await ctx.site(b.site_id);
  assertModule(site, "local");
  return { b, site };
}

export async function register(app: FastifyInstance) {
  app.get("/api/v1/branches", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("specialty.read");
    const p = ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const off = moduleDisabled(site, "local");
    if (off) return sendOk(reply, off, ctx.meta({ site_id: site.id }));
    const branches = await ctx.q<BranchRow>("SELECT * FROM branches WHERE project_id = $1 AND site_id = $2 ORDER BY name", [p.id, site.id]);
    const ids = branches.map((b) => b.id);
    const obs = ids.length ? await ctx.q<NapObs>("SELECT * FROM nap_observations WHERE branch_id = ANY($1) ORDER BY observed_at DESC", [ids]) : [];
    const drafts = ids.length ? await ctx.q<{ id: string; branch_id: string; review_excerpt: string; rating: number; draft: string; status: string; created_by: string; approved_by: string | null; created_at: Date; version: number; review_source: string | null; review_date: string | null; approved_at: Date | null; sent_by: string | null; sent_at: Date | null; sent_note: string | null; updated_at: Date | null }>("SELECT id, branch_id, review_excerpt, rating, draft, status, created_by, approved_by, created_at, version, review_source, review_date::text, approved_at, sent_by, sent_at, sent_note, updated_at FROM review_reply_drafts WHERE branch_id = ANY($1) ORDER BY created_at DESC", [ids]) : [];
    const proposals = ids.length ? await ctx.q<{ id: string; branch_id: string; field: string; current_value: string | null; proposed_value: string; source_ref: string; reason: string; target: string; status: string; created_by: string; created_at: Date; version: number }>("SELECT * FROM local_proposals WHERE branch_id = ANY($1) ORDER BY created_at DESC", [ids]) : [];
    const snaps = ids.length ? await ctx.q<{ branch_id: string; query: string; captured_at: Date; n: number }>("SELECT branch_id, query, max(captured_at) AS captured_at, count(*)::int AS n FROM local_snapshots WHERE branch_id = ANY($1) GROUP BY branch_id, query ORDER BY branch_id, query", [ids]) : [];
    const names = await userNames(ctx, [...drafts.flatMap((d) => [d.created_by, d.approved_by, d.sent_by]), ...proposals.map((x) => x.created_by)]);
    const sendCap = await capability(ctx, site, "review_reply.send");
    const profileConn = (await ctx.q<{ id: string; label: string; status: string; data_through: string | null; limitations: string[] }>("SELECT id, label, status, data_through::text, limitations FROM connections WHERE site_id = $1 AND provider = 'local_profile' LIMIT 1", [site.id]))[0] ?? null;
    const fieldStats = NAP_FIELDS.map((f) => ({ field: f, label: FIELD_LABEL[f], consistent: branches.filter((b) => !(b.nap_mismatches ?? []).some((m) => m.field === f) && b.nap_consistency !== "unknown").length, total: branches.length }));
    const view = branches.map((b) => ({
      id: b.id, name: b.name, address: b.address, phone: b.phone, hours: b.hours, category: b.category, service_area: b.service_area,
      lat: b.lat === null ? null : Number(b.lat), lng: b.lng === null ? null : Number(b.lng), location_page_url: b.location_page_url,
      source_of_truth: b.source_of_truth, verified: b.verified, profile_capability: b.profile_capability, nap_consistency: b.nap_consistency, nap_mismatches: b.nap_mismatches ?? [],
      rating: b.rating === null ? null : Number(b.rating), review_count: b.review_count, updated_at: iso(b.updated_at), version: b.version,
      observations: obs.filter((o) => o.branch_id === b.id).map((o) => ({ ...o, observed_at: iso(o.observed_at) })),
      snapshot_queries: snaps.filter((s) => s.branch_id === b.id).map((s) => ({ query: s.query, captured_at: iso(s.captured_at), points: s.n }))
    }));
    const warnings: string[] = [];
    if (branches.some((b) => b.nap_consistency === "mismatch")) warnings.push("Có chi nhánh lệch NAP giữa nguồn chuẩn và hồ sơ địa phương");
    if (sendCap.status !== "supported") warnings.push("Gửi phản hồi review qua API chưa hỗ trợ: chỉ soạn nháp, người có quyền tự gửi");
    return sendOk(reply, {
      module_enabled: true,
      site: siteRef(site),
      summary: {
        branches: branches.length,
        verified: branches.filter((b) => b.verified).length,
        nap_consistent: branches.filter((b) => b.nap_consistency === "consistent").length,
        nap_mismatch: branches.filter((b) => b.nap_consistency === "mismatch").length,
        review_count: branches.every((b) => b.review_count === null) ? null : branches.reduce((a, b) => a + (b.review_count ?? 0), 0),
        review_count_note: "Tổng số đánh giá trên hồ sơ được phép đọc (tham khảo, không phải chỉ số SEO)",
        drafts_pending: drafts.filter((d) => d.status === "draft").length,
        approved_not_sent: drafts.filter((d) => d.status === "approved").length
      },
      field_stats: fieldStats,
      branches: view,
      review_drafts: drafts.map((d) => ({ ...d, created_by: names[d.created_by] ?? null, approved_by: d.approved_by ? names[d.approved_by] ?? null : null, sent_by: d.sent_by ? names[d.sent_by] ?? null : null, created_at: iso(d.created_at), approved_at: iso(d.approved_at), sent_at: iso(d.sent_at), updated_at: iso(d.updated_at), branch_name: branches.find((b) => b.id === d.branch_id)?.name ?? null })),
      proposals: proposals.map((x) => ({ ...x, created_by: names[x.created_by] ?? null, created_at: iso(x.created_at), field_label: FIELD_LABEL[x.field] ?? x.field })),
      capabilities: { review_reply_send: sendCap, profile_update: await capability(ctx, site, "profile.update") },
      profile_connection: profileConn,
      rules: ["Không tạo chi nhánh, địa chỉ hoặc đánh giá giả", "Lưới thứ hạng là mẫu đo theo toạ độ và thời điểm, không phải vị trí chung toàn thành phố", "Đề xuất cập nhật không tự gửi lên hồ sơ khi capability chưa xác minh", "Phản hồi review trung thực, người có quyền duyệt và gửi"]
    }, ctx.meta({ site_id: site.id, data_through: profileConn?.data_through ?? null, freshness: profileConn ? "fresh" : "unknown", completeness: profileConn ? "complete" : "unknown", definition_version: "local_v1", warnings }));
  });

  app.get("/api/v1/local-snapshots", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("specialty.read");
    const qy = req.query as { branch_id?: string; query?: string };
    if (!qy.branch_id) throw new DomainError("VALIDATION_FAILED", "Thiếu branch_id", { fieldErrors: { branch_id: "Bắt buộc" } });
    const { b, site } = await loadBranch(ctx, qy.branch_id);
    const queries = (await ctx.q<{ query: string }>("SELECT DISTINCT query FROM local_snapshots WHERE branch_id = $1 ORDER BY query", [b.id])).map((r) => r.query);
    const query = qy.query && queries.includes(qy.query) ? qy.query : queries[0] ?? null;
    if (!query) return sendOk(reply, { branch: { id: b.id, name: b.name }, queries: [], query: null, points: [], stats: null, top_n: LOCAL_TOP_N, note: "Chưa có mẫu đo lưới cho chi nhánh này" }, ctx.meta({ site_id: site.id }));
    const pts = await ctx.q<{ id: string; grid_point: string; lat: string; lng: string; position: number | null; status: string; provider: string; captured_at: Date }>("SELECT id, grid_point, lat, lng, position, status, provider, captured_at FROM local_snapshots WHERE branch_id = $1 AND query = $2 ORDER BY grid_point", [b.id, query]);
    const found = pts.filter((x) => x.status === "found" && x.position !== null);
    const capturedAt = pts.reduce<Date | null>((a, x) => (!a || new Date(x.captured_at) > a ? new Date(x.captured_at) : a), null);
    return sendOk(reply, {
      branch: { id: b.id, name: b.name, lat: b.lat === null ? null : Number(b.lat), lng: b.lng === null ? null : Number(b.lng) },
      queries,
      query,
      top_n: LOCAL_TOP_N,
      points: pts.map((x) => ({ id: x.id, grid_point: x.grid_point, lat: Number(x.lat), lng: Number(x.lng), position: x.position, status: x.status, provider: x.provider, captured_at: iso(x.captured_at) })),
      stats: {
        points: pts.length,
        found: found.length,
        outside_top_n: pts.filter((x) => x.status === "outside_top_n").length,
        errors: pts.filter((x) => x.status === "error").length,
        best: found.length ? Math.min(...found.map((x) => x.position!)) : null,
        worst: found.length ? Math.max(...found.map((x) => x.position!)) : null,
        avg_found: found.length ? Math.round((found.reduce((a, x) => a + x.position!, 0) / found.length) * 10) / 10 : null,
        avg_note: "Trung bình chỉ trên điểm tìm thấy; điểm ngoài top và điểm lỗi không quy thành số"
      },
      captured_at: iso(capturedAt),
      provider: pts[0]?.provider ?? null,
      note: "Mẫu đo theo toạ độ và thời điểm; kết quả bản đồ khác nhau theo vị trí người tìm, không đại diện toàn thành phố"
    }, ctx.meta({ site_id: site.id, data_through: capturedAt ? iso(capturedAt)!.slice(0, 10) : null, freshness: "fresh", completeness: pts.some((x) => x.status === "error") ? "partial" : "complete", definition_version: "local_grid_v1" }));
  });

  /** Đối chiếu NAP: so nguồn chuẩn với các quan sát (trang location, hồ sơ địa phương). */
  app.post("/api/v1/nap-checks", async (req, reply) =>
    withIdempotency(req, reply, "POST /nap-checks", async () => {
      const ctx = req.ctx;
      ctx.require("specialty.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({ site_id: z.string().min(1), branch_id: z.string().min(1).optional() }).parse(req.body ?? {});
      const site = await ctx.site(body.site_id);
      assertModule(site, "local");
      const branches = await ctx.q<BranchRow>("SELECT * FROM branches WHERE project_id = $1 AND site_id = $2 AND ($3::text IS NULL OR id = $3) ORDER BY name", [p.id, site.id, body.branch_id ?? null]);
      if (!branches.length) throw new DomainError("NOT_FOUND");
      const obs = await ctx.q<NapObs>("SELECT * FROM nap_observations WHERE branch_id = ANY($1)", [branches.map((b) => b.id)]);
      const results = await ctx.tx(async (q) => {
        const out = [];
        for (const b of branches) {
          const c = compareNap(b, obs.filter((o) => o.branch_id === b.id));
          const changed = c.state !== b.nap_consistency || JSON.stringify(c.mismatches.map((m) => [m.field, m.other_value])) !== JSON.stringify((b.nap_mismatches ?? []).map((m) => [m.field, m.other_value]));
          if (changed) await q.query("UPDATE branches SET nap_consistency = $2, nap_mismatches = $3, updated_at = $4, version = version + 1 WHERE id = $1", [b.id, c.state, JSON.stringify(c.mismatches), ctx.nowIso()]);
          out.push({ branch_id: b.id, name: b.name, state: c.state, mismatches: c.mismatches, unknown_fields: c.unknown, sources_compared: obs.filter((o) => o.branch_id === b.id).map((o) => o.source_label), changed });
        }
        await ctx.audit(q, { action: "local.nap_check", object_type: "site", object_id: site.id, summary: `Đối chiếu NAP ${branches.length} chi nhánh: ${out.filter((r) => r.state === "mismatch").length} lệch` });
        return out;
      });
      return { status: 200, body: { data: { checked_at: ctx.nowIso(), results, basis: "So bản ghi chi nhánh (nguồn chuẩn đã duyệt) với quan sát trang location và hồ sơ địa phương gần nhất" }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  /** Đề xuất cập nhật thông tin chi nhánh: lưu đề xuất có nguồn, KHÔNG tự gửi hồ sơ. */
  app.post("/api/v1/local-proposals", async (req, reply) =>
    withIdempotency(req, reply, "POST /local-proposals", async () => {
      const ctx = req.ctx;
      ctx.require("specialty.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({ branch_id: z.string().min(1), field: z.enum(["name", "address", "phone", "hours", "service_area", "category"]), proposed_value: z.string().trim().min(2).max(300), source_ref: z.string().trim().min(5).max(500), reason: z.string().trim().min(5).max(500), target: z.enum(["local_profile", "website_location_page"]), expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const { b, site } = await loadBranch(ctx, body.branch_id);
      assertVersion(b.version, body.expected_version, "Chi nhánh");
      const current = body.target === "website_location_page" ? (b as unknown as Record<string, string | null>)[body.field] ?? null : (b.nap_mismatches ?? []).find((m) => m.field === body.field)?.other_value ?? (b as unknown as Record<string, string | null>)[body.field] ?? null;
      if (current !== null && current.trim() === body.proposed_value) throw new DomainError("VALIDATION_FAILED", "Giá trị đề xuất trùng giá trị hiện tại", { fieldErrors: { proposed_value: "Không có thay đổi" } });
      const id = newId("lpr");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO local_proposals (id, tenant_id, project_id, branch_id, field, current_value, proposed_value, source_ref, reason, target, status, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'proposed',$11,$12,1)", [id, ctx.tenant.id, p.id, b.id, body.field, current, body.proposed_value, body.source_ref, body.reason, body.target, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "local.propose_update", object_type: "branch", object_id: b.id, summary: `Đề xuất ${FIELD_LABEL[body.field]} cho ${b.name}: ${body.proposed_value} (nguồn: ${body.source_ref}). Không tự gửi hồ sơ.`, after: { field: body.field, proposed_value: body.proposed_value, target: body.target } });
      });
      return { status: 201, body: { data: { id, status: "proposed", note: "Đã lưu đề xuất có nguồn. Cập nhật hồ sơ/trang location do người có quyền thực hiện; API cập nhật hồ sơ chưa xác minh." }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  // ---------- Phản hồi review: nháp → duyệt → gửi thủ công ----------
  const loadDraft = async (ctx: Ctx, id: string) => {
    const d = (await ctx.q<{ id: string; branch_id: string; draft: string; status: string; version: number; created_by: string; rating: number }>("SELECT id, branch_id, draft, status, version, created_by, rating FROM review_reply_drafts WHERE id = $1", [id]))[0];
    if (!d) throw new DomainError("NOT_FOUND");
    const { b, site } = await loadBranch(ctx, d.branch_id);
    return { d, b, site };
  };

  app.post("/api/v1/review-replies/:id/draft", async (req, reply) =>
    withIdempotency(req, reply, "POST /review-replies/:id/draft", async () => {
      const ctx = req.ctx;
      ctx.require("specialty.manage");
      const body = z.strictObject({ draft: z.string().trim().min(20).max(1500), expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const { d, site } = await loadDraft(ctx, (req.params as { id: string }).id);
      assertVersion(d.version, body.expected_version, "Bản nháp phản hồi");
      if (d.status === "sent_manually") throw new DomainError("CONFLICT", "Phản hồi đã gửi; không sửa bản đã gửi");
      await ctx.tx(async (q) => {
        await q.query("UPDATE review_reply_drafts SET draft = $2, status = 'draft', approved_by = NULL, approved_at = NULL, updated_at = $3, version = version + 1 WHERE id = $1", [d.id, body.draft, ctx.nowIso()]);
        await ctx.audit(q, { action: "review_reply.draft", object_type: "review_reply", object_id: d.id, summary: `Sửa nháp phản hồi review ${d.rating} sao${d.status === "approved" ? " (bản duyệt trước mất hiệu lực)" : ""}`, before: { draft: d.draft, status: d.status }, after: { draft: body.draft, status: "draft" } });
      });
      return { status: 200, body: { data: { id: d.id, status: "draft", version: d.version + 1 }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  app.post("/api/v1/review-replies/:id/approve", async (req, reply) =>
    withIdempotency(req, reply, "POST /review-replies/:id/approve", async () => {
      const ctx = req.ctx;
      ctx.require("specialty.manage");
      const body = z.strictObject({ expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const { d, site } = await loadDraft(ctx, (req.params as { id: string }).id);
      assertVersion(d.version, body.expected_version, "Bản nháp phản hồi");
      if (d.status !== "draft") throw new DomainError("CONFLICT", "Chỉ duyệt bản nháp chưa duyệt");
      await ctx.tx(async (q) => {
        await q.query("UPDATE review_reply_drafts SET status = 'approved', approved_by = $2, approved_at = $3, updated_at = $3, version = version + 1 WHERE id = $1", [d.id, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "review_reply.approve", object_type: "review_reply", object_id: d.id, summary: "Duyệt nội dung phản hồi review (chưa gửi)" });
      });
      return { status: 200, body: { data: { id: d.id, status: "approved", version: d.version + 1 }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  /** Gửi qua API: kiểm capability thật; hiện là unsupported → CAPABILITY_UNAVAILABLE (không gửi mù). */
  app.post("/api/v1/review-replies/:id/send", async (req, reply) =>
    withIdempotency(req, reply, "POST /review-replies/:id/send", async () => {
      const ctx = req.ctx;
      ctx.require("specialty.manage");
      const { d, site } = await loadDraft(ctx, (req.params as { id: string }).id);
      const cap = await capability(ctx, site, "review_reply.send");
      if (cap.status !== "supported") {
        await ctx.tx((q) => ctx.audit(q, { action: "review_reply.send_blocked", object_type: "review_reply", object_id: d.id, summary: `Chặn gửi phản hồi qua API: capability ${cap.status}` }));
        throw new DomainError("CAPABILITY_UNAVAILABLE", `Gửi phản hồi review qua API chưa hỗ trợ (${cap.status}). Người có quyền gửi trên hồ sơ rồi đánh dấu đã gửi thủ công.`, { context: { capability: cap.capability, status: cap.status } });
      }
      throw new DomainError("CAPABILITY_UNAVAILABLE", "Adapter gửi phản hồi chưa được triển khai trong bản này");
    }, { required: true })
  );

  app.post("/api/v1/review-replies/:id/mark-sent", async (req, reply) =>
    withIdempotency(req, reply, "POST /review-replies/:id/mark-sent", async () => {
      const ctx = req.ctx;
      ctx.require("specialty.manage");
      const body = z.strictObject({ expected_version: z.number().int().min(1), note: z.string().trim().min(5).max(300) }).parse(req.body ?? {});
      const { d, site } = await loadDraft(ctx, (req.params as { id: string }).id);
      assertVersion(d.version, body.expected_version, "Bản nháp phản hồi");
      if (d.status !== "approved") throw new DomainError("CONFLICT", "Chỉ đánh dấu đã gửi cho bản đã duyệt");
      await ctx.tx(async (q) => {
        await q.query("UPDATE review_reply_drafts SET status = 'sent_manually', sent_by = $2, sent_at = $3, sent_note = $4, updated_at = $3, version = version + 1 WHERE id = $1", [d.id, ctx.user.id, ctx.nowIso(), body.note]);
        await ctx.audit(q, { action: "review_reply.mark_sent", object_type: "review_reply", object_id: d.id, summary: `Đánh dấu đã gửi thủ công: ${body.note}` });
      });
      return { status: 200, body: { data: { id: d.id, status: "sent_manually", version: d.version + 1 }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );
}
