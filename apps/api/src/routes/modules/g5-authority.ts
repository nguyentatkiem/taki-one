/**
 * S32 Backlink và quan hệ nội dung: backlink có provider + license + first/last seen; mất link chỉ xác nhận
 * sau recrawl (lost_unverified khác lost_verified); điểm authority gắn tên nhà cung cấp, không phải chỉ số Google.
 * Cơ hội PR có bằng chứng và bản nháp outreach. Gửi email, mua dịch vụ, disavow KHÔNG tự thực hiện.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { newId } from "@taki/domain";
import type { Ctx } from "../../context";
import { iso, sendOk, ymd } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, siteFromQuery } from "../../lib/scope";
import { siteRef, userNames } from "./g5-common";

interface BacklinkRow {
  id: string; site_id: string; source_url: string; source_domain: string; target_url: string; anchor: string | null; rel: string; provider: string;
  provider_authority: string | null; license: string; first_seen: string; last_seen: string; state: string; recrawl_status: string | null;
  recrawled_at: Date | null; version: number; demo_recrawl_result: string | null; previous_state: string | null;
}

const STATE_LABEL: Record<string, string> = { live: "Đang có", new: "Mới (provider)", lost_unverified: "Chưa xác nhận mất", lost_verified: "Đã xác nhận mất", recovered: "Đã có lại" };

function view(b: BacklinkRow) {
  return {
    id: b.id, source_url: b.source_url, source_domain: b.source_domain, target_url: b.target_url, anchor: b.anchor, rel: b.rel,
    provider: b.provider, provider_authority: b.provider_authority === null ? null : Number(b.provider_authority), authority_label: `Điểm authority của ${b.provider} (không phải chỉ số của Google)`,
    license: b.license, first_seen: ymd(b.first_seen), last_seen: ymd(b.last_seen), state: b.state, state_label: STATE_LABEL[b.state] ?? b.state,
    counts_as_lost: b.state === "lost_verified", recrawl_status: b.recrawl_status, recrawled_at: iso(b.recrawled_at), previous_state: b.previous_state, version: b.version,
    next_action: b.state === "lost_unverified" ? "Recrawl trang nguồn để xác minh trước khi kết luận mất" : null
  };
}

/** Recrawl demo tất định: đọc kết quả định sẵn của fixture; chế độ live cần provider/crawler chưa có. */
async function recrawlOne(ctx: Ctx, b: BacklinkRow) {
  if (ctx.config.appMode !== "demo") throw new DomainError("CAPABILITY_UNAVAILABLE", "Recrawl backlink thật cần crawler/provider có license; chưa cấu hình trong môi trường này");
  const result = b.demo_recrawl_result ?? (b.state === "lost_verified" ? "removed" : "present");
  const now = ctx.nowIso();
  let state = b.state;
  let status = "";
  if (result === "present") {
    state = b.state === "lost_unverified" || b.state === "lost_verified" ? (b.state === "lost_verified" ? "recovered" : "live") : b.state;
    status = "HTTP 200, link vẫn có trên trang nguồn";
  } else if (result === "removed") {
    state = "lost_verified";
    status = "HTTP 200 nhưng trang nguồn không còn link tới site";
  } else {
    state = "lost_verified";
    status = "Trang nguồn trả HTTP 404";
  }
  const lastSeen = result === "present" ? now.slice(0, 10) : ymd(b.last_seen);
  return { state, status, lastSeen, now };
}

export async function register(app: FastifyInstance) {
  app.get("/api/v1/backlinks", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("specialty.read");
    const p = ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const qy = req.query as { state?: string; q?: string };
    const rows = await ctx.q<BacklinkRow>("SELECT id, site_id, source_url, source_domain, target_url, anchor, rel, provider, provider_authority::text, license, first_seen::text, last_seen::text, state, recrawl_status, recrawled_at, version, demo_recrawl_result, previous_state FROM backlink_observations WHERE site_id = $1 ORDER BY last_seen DESC, id", [site.id]);
    const all = rows.map(view);
    const items = all.filter((b) => (!qy.state || b.state === qy.state) && (!qy.q || `${b.source_url} ${b.target_url} ${b.anchor ?? ""}`.toLowerCase().includes(qy.q.toLowerCase())));
    const active = all.filter((b) => b.state !== "lost_verified");
    const providers = [...new Set(all.map((b) => b.provider))];
    const lastSeen = all.reduce<string | null>((a, b) => (!a || (b.last_seen ?? "") > a ? b.last_seen : a), null);
    // Xu hướng referring domains theo tuần, suy từ first/last seen của provider (ước tính)
    const weeks = ["2026-11-07", "2026-11-14", "2026-11-21", "2026-11-28"];
    const trend = weeks.map((d) => ({ date: d, referring_domains: new Set(all.filter((b) => (b.first_seen ?? "") <= d && (b.state !== "lost_verified" || (b.last_seen ?? "") >= d)).map((b) => b.source_domain)).size }));
    const prs = await ctx.q<{ id: string; title: string; target_publication: string; target_domain: string | null; asset_ref: string | null; rationale: string; outreach_draft: string | null; status: string; owner_user_id: string | null; created_at: Date; version: number; contact_rights: string; evidence: { kind: string; ref: string }[]; provider_authority: string | null; authority_provider: string | null; sent_note: string | null; updated_at: Date | null }>("SELECT id, title, target_publication, target_domain, asset_ref, rationale, outreach_draft, status, owner_user_id, created_at, version, contact_rights, evidence, provider_authority::text, authority_provider, sent_note, updated_at FROM pr_opportunities WHERE project_id = $1 ORDER BY created_at DESC", [p.id]);
    const names = await userNames(ctx, prs.map((x) => x.owner_user_id));
    const warnings = ["Điểm authority là của nhà cung cấp backlink, không phải chỉ số của Google", "Link 'Chưa xác nhận mất' chưa tính là mất cho tới khi recrawl"];
    return sendOk(reply, {
      site: siteRef(site),
      providers: providers.map((name) => ({ name, license: all.find((b) => b.provider === name)?.license ?? null })),
      summary: {
        total: all.length,
        active: active.length,
        referring_domains: new Set(active.map((b) => b.source_domain)).size,
        new: all.filter((b) => b.state === "new").length,
        lost_verified: all.filter((b) => b.state === "lost_verified").length,
        lost_unverified: all.filter((b) => b.state === "lost_unverified").length,
        recovered: all.filter((b) => b.state === "recovered").length,
        follow: active.filter((b) => b.rel === "follow").length,
        last_seen: lastSeen
      },
      trend,
      trend_note: "Ước tính từ first seen/last seen của provider; không phải chuỗi đếm hằng ngày",
      items,
      pr_opportunities: prs.map((x) => ({ ...x, provider_authority: x.provider_authority === null ? null : Number(x.provider_authority), owner: x.owner_user_id ? names[x.owner_user_id] ?? null : null, created_at: iso(x.created_at), updated_at: iso(x.updated_at) })),
      disabled_actions: {
        send_email: "Gửi email outreach không tự thực hiện: người phụ trách gửi từ hộp thư của mình rồi đánh dấu đã gửi thủ công",
        buy_links: "Không mua link hoặc dịch vụ đặt link",
        disavow: "Disavow nằm ngoài tự động hoá: cần chuyên gia đánh giá và thao tác trực tiếp trên công cụ của công cụ tìm kiếm",
        import: "Nhập file từ provider khác chưa hỗ trợ trong bản này: cần xác nhận license dữ liệu trước"
      }
    }, ctx.meta({ site_id: site.id, data_through: lastSeen, freshness: "fresh", completeness: "partial", definition_version: "backlink_v1", warnings }));
  });

  app.post("/api/v1/backlinks/:id/recrawl", async (req, reply) =>
    withIdempotency(req, reply, "POST /backlinks/:id/recrawl", async () => {
      const ctx = req.ctx;
      ctx.require("specialty.manage");
      ctx.requireProject();
      const body = z.strictObject({ expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const b = (await ctx.q<BacklinkRow>("SELECT id, site_id, source_url, source_domain, target_url, anchor, rel, provider, provider_authority::text, license, first_seen::text, last_seen::text, state, recrawl_status, recrawled_at, version, demo_recrawl_result, previous_state FROM backlink_observations WHERE id = $1", [(req.params as { id: string }).id]))[0];
      if (!b) throw new DomainError("NOT_FOUND");
      const site = await ctx.site(b.site_id);
      assertVersion(b.version, body.expected_version, "Backlink");
      const r = await recrawlOne(ctx, b);
      await ctx.tx(async (q) => {
        await q.query("UPDATE backlink_observations SET state = $2, previous_state = $3, recrawl_status = $4, recrawled_at = $5, last_seen = $6::date, version = version + 1 WHERE id = $1", [b.id, r.state, b.state, r.status, r.now, r.lastSeen]);
        await ctx.audit(q, { action: "backlink.recrawl", object_type: "backlink", object_id: b.id, summary: `Recrawl ${b.source_url}: ${STATE_LABEL[b.state]} → ${STATE_LABEL[r.state]} (${r.status})`, before: { state: b.state }, after: { state: r.state } });
      });
      return { status: 200, body: { data: { id: b.id, state: r.state, state_label: STATE_LABEL[r.state], previous_state: b.state, recrawl_status: r.status, recrawled_at: r.now, version: b.version + 1, mode: "demo_deterministic" }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  /** Xác minh hàng loạt link chưa xác nhận mất (tối đa 20, demo tất định). */
  app.post("/api/v1/backlink-checks", async (req, reply) =>
    withIdempotency(req, reply, "POST /backlink-checks", async () => {
      const ctx = req.ctx;
      ctx.require("specialty.manage");
      ctx.requireProject();
      const body = z.strictObject({ site_id: z.string().min(1) }).parse(req.body ?? {});
      const site = await ctx.site(body.site_id);
      const rows = await ctx.q<BacklinkRow>("SELECT id, site_id, source_url, source_domain, target_url, anchor, rel, provider, provider_authority::text, license, first_seen::text, last_seen::text, state, recrawl_status, recrawled_at, version, demo_recrawl_result, previous_state FROM backlink_observations WHERE site_id = $1 AND state = 'lost_unverified' ORDER BY id LIMIT 20", [site.id]);
      const results: { id: string; source_url: string; from: string; to: string; status: string; now: string; lastSeen: string | null }[] = [];
      for (const b of rows) {
        const r = await recrawlOne(ctx, b);
        results.push({ id: b.id, source_url: b.source_url, from: b.state, to: r.state, status: r.status, now: r.now, lastSeen: r.lastSeen });
      }
      await ctx.tx(async (q) => {
        for (const x of results) await q.query("UPDATE backlink_observations SET state = $2, previous_state = $3, recrawl_status = $4, recrawled_at = $5, last_seen = $6::date, version = version + 1 WHERE id = $1", [x.id, x.to, x.from, x.status, x.now, x.lastSeen]);
        await ctx.audit(q, { action: "backlink.check", object_type: "site", object_id: site.id, summary: `Xác minh ${results.length} link chưa xác nhận mất: ${results.filter((x) => x.to === "lost_verified").length} mất thật, ${results.filter((x) => x.to !== "lost_verified").length} vẫn còn` });
      });
      return { status: 200, body: { data: { checked: results.length, results: results.map((x) => ({ id: x.id, source_url: x.source_url, from: x.from, to: x.to, status: x.status })), mode: "demo_deterministic" }, meta: ctx.meta({ site_id: site.id }) } };
    }, { required: true })
  );

  app.post("/api/v1/pr-opportunities", async (req, reply) =>
    withIdempotency(req, reply, "POST /pr-opportunities", async () => {
      const ctx = req.ctx;
      ctx.require("specialty.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({
        title: z.string().trim().min(5).max(200), target_publication: z.string().trim().min(2).max(200), target_domain: z.string().trim().max(200).optional(),
        asset_ref: z.string().trim().max(500).optional(), rationale: z.string().trim().min(10).max(1000), outreach_draft: z.string().trim().max(2000).optional(),
        contact_rights: z.enum(["public_editorial_contact", "existing_relationship", "no_permission", "unknown"]),
        evidence_backlink_ids: z.array(z.string().min(1)).max(10).optional()
      }).parse(req.body ?? {});
      const ev: { kind: string; ref: string }[] = [];
      if (body.evidence_backlink_ids?.length) {
        const ok = await ctx.q<{ id: string }>("SELECT b.id FROM backlink_observations b JOIN sites s ON s.id = b.site_id WHERE b.id = ANY($1) AND s.project_id = $2", [body.evidence_backlink_ids, p.id]);
        if (ok.length !== body.evidence_backlink_ids.length) throw new DomainError("NOT_FOUND", "Bằng chứng backlink không thuộc dự án");
        ev.push(...ok.map((x) => ({ kind: "backlink", ref: x.id })));
      }
      if (body.asset_ref) ev.push({ kind: "asset", ref: body.asset_ref });
      const id = newId("pr");
      const status = body.outreach_draft ? "draft" : "idea";
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO pr_opportunities (id, tenant_id, project_id, title, target_publication, target_domain, asset_ref, rationale, outreach_draft, status, owner_user_id, created_at, version, contact_rights, evidence, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,1,$13,$14,$12)", [id, ctx.tenant.id, p.id, body.title, body.target_publication, body.target_domain ?? null, body.asset_ref ?? null, body.rationale, body.outreach_draft ?? null, status, ctx.user.id, ctx.nowIso(), body.contact_rights, JSON.stringify(ev)]);
        await ctx.audit(q, { action: "pr.create", object_type: "pr_opportunity", object_id: id, summary: `Tạo đề xuất hợp tác: ${body.title}` });
      });
      return { status: 201, body: { data: { id, status, version: 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Lưu bản nháp outreach (expected_version). */
  app.patch("/api/v1/pr-opportunities/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /pr-opportunities/:id", async () => {
      const ctx = req.ctx;
      ctx.require("specialty.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({ outreach_draft: z.string().trim().min(20).max(2000), expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const x = (await ctx.q<{ id: string; project_id: string; status: string; version: number; outreach_draft: string | null }>("SELECT id, project_id, status, version, outreach_draft FROM pr_opportunities WHERE id = $1", [(req.params as { id: string }).id]))[0];
      if (!x || x.project_id !== p.id) throw new DomainError("NOT_FOUND");
      assertVersion(x.version, body.expected_version, "Đề xuất hợp tác");
      if (["sent_manually", "won", "lost"].includes(x.status)) throw new DomainError("CONFLICT", "Đề xuất đã gửi hoặc đã đóng; không sửa bản nháp");
      await ctx.tx(async (q) => {
        await q.query("UPDATE pr_opportunities SET outreach_draft = $2, status = 'draft', updated_at = $3, version = version + 1 WHERE id = $1", [x.id, body.outreach_draft, ctx.nowIso()]);
        await ctx.audit(q, { action: "pr.save_draft", object_type: "pr_opportunity", object_id: x.id, summary: "Lưu bản nháp outreach (không gửi)", before: { draft: x.outreach_draft }, after: { draft: body.outreach_draft } });
      });
      return { status: 200, body: { data: { id: x.id, status: "draft", version: x.version + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Đánh dấu đã gửi thủ công (người phụ trách tự gửi; hệ thống không gửi email). */
  app.post("/api/v1/pr-opportunities/:id/mark-sent", async (req, reply) =>
    withIdempotency(req, reply, "POST /pr-opportunities/:id/mark-sent", async () => {
      const ctx = req.ctx;
      ctx.require("specialty.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({ expected_version: z.number().int().min(1), note: z.string().trim().min(5).max(300) }).parse(req.body ?? {});
      const x = (await ctx.q<{ id: string; project_id: string; status: string; version: number; outreach_draft: string | null; contact_rights: string }>("SELECT id, project_id, status, version, outreach_draft, contact_rights FROM pr_opportunities WHERE id = $1", [(req.params as { id: string }).id]))[0];
      if (!x || x.project_id !== p.id) throw new DomainError("NOT_FOUND");
      assertVersion(x.version, body.expected_version, "Đề xuất hợp tác");
      if (!["draft", "approved"].includes(x.status) || !x.outreach_draft) throw new DomainError("CONFLICT", "Cần bản nháp outreach trước khi đánh dấu đã gửi");
      if (x.contact_rights === "no_permission" || x.contact_rights === "unknown") throw new DomainError("POLICY_REJECTED", "Chưa xác nhận quyền liên hệ với đối tác này; không gửi outreach");
      await ctx.tx(async (q) => {
        await q.query("UPDATE pr_opportunities SET status = 'sent_manually', sent_note = $2, updated_at = $3, version = version + 1 WHERE id = $1", [x.id, body.note, ctx.nowIso()]);
        await ctx.audit(q, { action: "pr.mark_sent", object_type: "pr_opportunity", object_id: x.id, summary: `Đánh dấu đã gửi thủ công: ${body.note}` });
      });
      return { status: 200, body: { data: { id: x.id, status: "sent_manually", version: x.version + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );
}
