/**
 * Integration test cho bất biến release blocker (docs/05_acceptance.md): tenant isolation, approval hash,
 * idempotency, unknown reconciliation không tạo bài trùng, publish conflict, SSRF, freeze, budget, số vàng.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bodyHash } from "@taki/domain";
import { BODY_AI_AGENT } from "@taki/fixtures";
import { createTestApp, idem, type TestApp } from "./testkit";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

const data = (r: { body: string }) => JSON.parse(r.body).data;
const problem = (r: { body: string }) => JSON.parse(r.body);

describe("phiên và phạm vi", () => {
  it("chưa đăng nhập → 401 Problem Details", async () => {
    const r = await t.app.inject({ method: "GET", url: "/api/v1/overview" });
    expect(r.statusCode).toBe(401);
    expect(problem(r)).toMatchObject({ code: "AUTH_REQUIRED", status: 401 });
    expect(problem(r).trace_id).toBeTruthy();
  });

  it("T001: user tenant Beta không đọc được changeset/site của tenant TAKI", async () => {
    const beta = await t.login("thanh@example.com");
    const r1 = await beta.get("/api/v1/changesets/cs_publish_timeout");
    expect(r1.statusCode).toBe(404);
    expect(r1.body).not.toContain("Tự động hoá bán hàng");
    const r2 = await beta.get("/api/v1/overview?site_id=site_academy");
    expect(r2.statusCode).toBe(404);
    expect(r2.body).not.toContain("demo.taki.vn");
  });

  it("agency viewer chỉ thấy project được giao; chọn project khác bị từ chối", async () => {
    const huy = await t.login("huy@example.com");
    const me = data(await huy.get("/api/v1/me"));
    expect(me.current.projects.map((p: { id: string }) => p.id)).toEqual(["prj_angia"]);
    const r = await huy.post("/api/v1/auth/select-project", { project_id: "prj_academy" });
    expect(r.statusCode).toBe(404);
  });

  it("vai trò theo project: My là writer ở Academy, SEO Lead ở REMIN", async () => {
    const my = await t.login("my@example.com", { projectId: "prj_academy" });
    expect(data(await my.get("/api/v1/me")).current.roles).toEqual(["writer"]);
    await my.post("/api/v1/auth/select-project", { project_id: "prj_remin" });
    expect(data(await my.get("/api/v1/me")).current.roles).toEqual(["seo_lead"]);
  });

  it("T007: thu hồi membership giữa phiên → request tiếp theo bị từ chối", async () => {
    const duc = await t.login("duc@example.com");
    expect((await duc.get("/api/v1/overview")).statusCode).toBe(200);
    await t.db.tq("tn_taki", "UPDATE memberships SET status = 'revoked' WHERE id = 'mem_duc'");
    expect((await duc.get("/api/v1/overview")).statusCode).toBe(403);
    await t.db.tq("tn_taki", "UPDATE memberships SET status = 'active' WHERE id = 'mem_duc'");
  });
});

describe("S01 số vàng", () => {
  it("CTR 4%, lead đủ chuẩn 80%, chốt 25%, doanh thu 480 triệu, citation 5/16", async () => {
    const lan = await t.login("lan@example.com");
    const r = await lan.get("/api/v1/overview");
    expect(r.statusCode).toBe(200);
    const d = data(r);
    expect(d.kpis.gsc_clicks.value).toBe(48000);
    expect(d.kpis.gsc_impressions.value).toBe(1200000);
    expect(d.kpis.gsc_ctr.value).toBeCloseTo(0.04, 10);
    expect(d.kpis.organic_sessions.value).toBe(42000);
    expect(d.kpis.qualified_leads).toMatchObject({ value: 320, valid_leads: 400 });
    expect(d.kpis.qualified_leads.rate.value).toBeCloseTo(0.8, 10);
    expect(d.kpis.confirmed_orders.value).toBe(80);
    expect(d.kpis.confirmed_orders.rate.value).toBeCloseTo(0.25, 10);
    expect(d.kpis.attributed_revenue.by_currency.VND).toBe("480000000");
    expect(d.kpis.attributed_revenue.conflicts).toBe(1);
    expect(d.kpis.seo_cost.by_currency).toEqual({ USD: "4900", VND: "90000000" });
    expect(d.kpis.ai_sample).toMatchObject({ requested: 20, eligible: 16, errors: 4, cited: 5 });
    expect(d.kpis.ai_sample.rate).toBeCloseTo(0.3125, 10);
    expect(d.kpis.gsc_clicks.property_note).toContain("không cộng");
    const m = JSON.parse(r.body).meta;
    expect(m.data_through).toBe("2026-11-28");
    expect(m.warnings.join(" ")).toContain("không suy ra tỷ lệ chuyển đổi xuyên nguồn");
  });

  it("client viewer không thấy chi phí", async () => {
    const huy = await t.login("huy@example.com");
    const d = data(await huy.get("/api/v1/overview"));
    expect(d.kpis.seo_cost).toBeNull();
    expect(d.kpis.revenue_to_cost).toBeNull();
  });

  it("T015: REMIN dữ liệu tới 25/11 → không gắn nhãn fresh", async () => {
    const my = await t.login("my@example.com", { projectId: "prj_remin" });
    const r = await my.get("/api/v1/overview");
    const m = JSON.parse(r.body).meta;
    expect(m.data_through).toBe("2026-11-25");
    expect(m.freshness).not.toBe("fresh");
  });

  it("T003: xuất CSV chống formula injection và có audit", async () => {
    const lan = await t.login("lan@example.com");
    const r = await lan.get("/api/v1/overview/export.csv");
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toContain("text/csv");
    const a = await t.db.tq("tn_taki", "SELECT 1 FROM audit_events WHERE action = 'export.overview_csv'");
    expect(a.length).toBeGreaterThan(0);
    const huy = await t.login("huy@example.com");
    expect((await huy.get("/api/v1/overview/export.csv")).statusCode).toBe(403);
  });
});

describe("gateway xuất bản", () => {
  it("timeout nhưng CMS đã tạo bài → đối soát thành công, không tạo bài thứ hai, xác minh", async () => {
    t.clock.advance(5);
    await t.drain();
    const lan = await t.login("lan@example.com");
    const cs = data(await lan.get("/api/v1/changesets/cs_publish_timeout"));
    expect(cs.commands[0].state).toBe("succeeded");
    expect(cs.commands[0].remote_id).toBe("9102");
    expect(cs.commands[0].verification.state).toBe("published_verified");
    const posts = await t.db.system.query("SELECT remote_id FROM demo_remote_posts WHERE marker = 'taki:tn_taki:cs_publish_timeout'");
    expect(posts.rows).toHaveLength(1);
    const content = (await t.db.tq<{ state: string }>("tn_taki", "SELECT state FROM content_items WHERE id = 'cnt_automation_sales'"))[0];
    expect(content.state).toBe("published_verified");
  });

  async function freshApprovedContent(id: string, slug: string) {
    const rev = `rev_${id}`;
    await t.db.tenantTx("tn_taki", async (q) => {
      await q.query("INSERT INTO content_items (id, tenant_id, project_id, site_id, title, slug, locale, target_url, content_type, state, author_display, current_revision_id, approved_revision_id, created_at, updated_at) VALUES ($1,'tn_taki','prj_academy','site_academy',$2,$3,'vi-VN',$4,'article','approved','Vũ Đức Nam',$5,$5,now(),now())", [id, `Bài thử ${id}`, slug, `https://demo.taki.vn/blog/${slug}/`, rev]);
      await q.query("INSERT INTO content_revisions (id, tenant_id, content_id, revision_no, body, body_hash, title, slug, author_id, source, created_at) VALUES ($1,'tn_taki',$2,1,$3,$4,$5,$6,'usr_nam','user',now())", [rev, id, JSON.stringify(BODY_AI_AGENT), bodyHash(BODY_AI_AGENT), `Bài thử ${id}`, slug]);
      await q.query("INSERT INTO content_approvals (id, tenant_id, content_id, revision_id, body_hash, stage, reviewer_user_id, reviewer_role, decision, state, created_at) VALUES ($1,'tn_taki',$2,$3,$4,'final','usr_lan','seo_lead','approve','approved',now())", [`cap_${id}`, id, rev, bodyHash(BODY_AI_AGENT)]);
    });
    return rev;
  }

  async function createAndPreflight(agent: Awaited<ReturnType<TestApp["login"]>>, id: string, slug: string, rev: string) {
    const c = await agent.post("/api/v1/changesets", { site_id: "site_academy", operation: "content.create", title: `Đăng ${id}`, target_ids: [id], scope_urls: [`https://demo.taki.vn/blog/${slug}/`], content_id: id, content_revision_id: rev, after_payload: { title: `Bài thử ${id}`, slug, status: "publish", body_hash: bodyHash(BODY_AI_AGENT), author: "Vũ Đức Nam" } }, idem());
    expect(c.statusCode).toBe(201);
    const cs = data(c);
    const pf = await agent.post(`/api/v1/changesets/${cs.id}/preflight`, {}, idem());
    expect(pf.statusCode).toBe(200);
    expect(data(pf).blocked).toBe(false);
    return { id: cs.id as string, hash: cs.payload_hash as string, version: data(pf).version as number };
  }

  it("T053/T057: duyệt sai hash bị từ chối; timeout sau commit → unknown → đối soát → 1 bài duy nhất", async () => {
    const rev = await freshApprovedContent("cnt_test_timeout", "bai-thu-timeout");
    const thu = await t.login("thu@example.com");
    const lan = await t.login("lan@example.com");
    const cs = await createAndPreflight(thu, "cnt_test_timeout", "bai-thu-timeout", rev);
    const bad = await lan.post("/api/v1/approvals", { changeset_id: cs.id, decision: "approve", expected_payload_hash: "sha256:khac", expected_version: cs.version }, idem());
    expect(bad.statusCode).toBe(409);
    expect(problem(bad).code).toBe("APPROVAL_INVALID");
    const ok = await lan.post("/api/v1/approvals", { changeset_id: cs.id, decision: "approve", expected_payload_hash: cs.hash, expected_version: cs.version }, idem());
    expect(ok.statusCode).toBe(200);
    expect(data(ok).status).toBe("approved");
    await t.db.system.query("INSERT INTO demo_faults (site_id, fault, remaining) VALUES ('site_academy','timeout_after_commit',1) ON CONFLICT (site_id, fault) DO UPDATE SET remaining = 1");
    const tuan = await t.login("tuan@example.com");
    const ex1 = await tuan.post("/api/v1/commands", { changeset_id: cs.id }, idem());
    expect(ex1.statusCode).toBe(202);
    const ex2 = await tuan.post("/api/v1/commands", { changeset_id: cs.id }, idem());
    expect(data(ex2).command_id).toBe(data(ex1).command_id);
    expect(data(ex2).created).toBe(false);
    await t.drain();
    let view = data(await lan.get(`/api/v1/changesets/${cs.id}`));
    expect(view.commands[0].state).toBe("unknown");
    const retry = await tuan.post("/api/v1/commands", { changeset_id: cs.id }, idem());
    expect(retry.statusCode).toBe(202);
    expect(problem(retry).code).toBe("REMOTE_UNKNOWN");
    t.clock.advance(2);
    await t.drain();
    view = data(await lan.get(`/api/v1/changesets/${cs.id}`));
    expect(view.commands[0].state).toBe("succeeded");
    expect(view.commands[0].verification.state).toBe("published_verified");
    const posts = await t.db.system.query("SELECT 1 FROM demo_remote_posts WHERE slug = 'bai-thu-timeout'");
    expect(posts.rows).toHaveLength(1);
  });

  it("idempotency: cùng key khác payload → 409; cùng key cùng payload → replay", async () => {
    const thu = await t.login("thu@example.com");
    const h = idem();
    const body = { site_id: "site_academy", operation: "links.patch", title: "Link nội bộ thử", target_ids: ["url_orphan"], scope_urls: ["https://demo.taki.vn/blog/bang-kiem-tu-dong-hoa/"], after_payload: { links: 1 } };
    const a = await thu.post("/api/v1/changesets", body, h);
    const b = await thu.post("/api/v1/changesets", body, h);
    expect(b.statusCode).toBe(201);
    expect(b.headers["idempotent-replay"]).toBe("true");
    expect(data(b).id).toBe(data(a).id);
    const c = await thu.post("/api/v1/changesets", { ...body, title: "Khác" }, h);
    expect(c.statusCode).toBe(409);
    expect(problem(c).code).toBe("IDEMPOTENCY_CONFLICT");
    const noKey = await thu.post("/api/v1/changesets", body);
    expect(noKey.statusCode).toBe(422);
  });

  it("người tạo changeset rủi ro cao không tự duyệt", async () => {
    const lan = await t.login("lan@example.com");
    const urls = Array.from({ length: 12 }, (_, i) => `https://demo.taki.vn/blog/bai-${i + 1}/`);
    const c = await lan.post("/api/v1/changesets", { site_id: "site_academy", operation: "links.patch", title: "Chèn link nội bộ 12 bài", target_ids: urls.map((_, i) => `url_${i}`), scope_urls: urls, after_payload: { anchor: "AI Agent" } }, idem());
    const cs = data(c);
    expect(cs.risk).toBe("high");
    const pf = await lan.post(`/api/v1/changesets/${cs.id}/preflight`, {}, idem());
    expect(data(pf).blocked).toBe(false);
    const r = await lan.post("/api/v1/approvals", { changeset_id: cs.id, decision: "approve", expected_payload_hash: cs.payload_hash, expected_version: data(pf).version }, idem());
    expect(r.statusCode).toBe(403);
    expect(problem(r).code).toBe("SELF_APPROVAL_FORBIDDEN");
    const bao = await t.login("bao@example.com", { tenantId: "tn_taki" });
    const ok = await bao.post("/api/v1/approvals", { changeset_id: cs.id, decision: "approve", expected_payload_hash: cs.payload_hash, expected_version: data(pf).version }, idem());
    expect(ok.statusCode).toBe(200);
  });

  it("REMOTE_VERSION_CHANGED: bài bị sửa ngoài hệ thống → preflight chặn, không ghi đè", async () => {
    const lan = await t.login("lan@example.com");
    const pf = await lan.post("/api/v1/changesets/cs_prompt_update/preflight", {}, idem());
    expect(pf.statusCode).toBe(200);
    const checks = data(pf).checks as { key: string; status: string; detail?: string }[];
    expect(checks.find((c) => c.key === "remote_revision")).toMatchObject({ status: "block" });
    expect(data(pf).blocked).toBe(true);
  });

  it("freeze chặn thực thi; freeze không gỡ bài đã đăng", async () => {
    const lan = await t.login("lan@example.com");
    const f = await lan.post("/api/v1/automation/freeze", { scope_type: "project", reason: "Kiểm thử dừng khẩn cấp" }, idem());
    expect(f.statusCode).toBe(201);
    const rev = await freshApprovedContent("cnt_test_freeze", "bai-thu-freeze");
    const thu = await t.login("thu@example.com");
    const cs = await createAndPreflight(thu, "cnt_test_freeze", "bai-thu-freeze", rev).catch(async () => null);
    // preflight bị chặn bởi freeze (policy blocker) → không tới được bước thực thi
    expect(cs).toBeNull();
    const verified = (await t.db.tq<{ state: string }>("tn_taki", "SELECT state FROM content_items WHERE id = 'cnt_crm_guide'"))[0];
    expect(verified.state).toBe("published_verified");
    const bao = await t.login("bao@example.com", { tenantId: "tn_taki" });
    const un = await bao.post("/api/v1/automation/unfreeze", { freeze_id: data(f).id, reason: "Kết thúc kiểm thử" }, idem());
    expect(un.statusCode).toBe(200);
  });
});

describe("crawler, agent, đồng bộ", () => {
  it("SSRF: seed metadata IP và host ngoài site bị chặn", async () => {
    const minh = await t.login("minh@example.com");
    const base = { site_id: "site_academy", allowed_hosts: ["demo.taki.vn"], max_urls: 50, requests_per_second: 1, respect_robots: true, mode: "execute" };
    const r1 = await minh.post("/api/v1/crawl-runs", { ...base, seeds: ["http://169.254.169.254/latest/meta-data/"] }, idem());
    expect(r1.statusCode).toBe(422);
    expect(problem(r1).code).toBe("SCOPE_UNSAFE");
    const r2 = await minh.post("/api/v1/crawl-runs", { ...base, seeds: ["https://demo.taki.vn/"], allowed_hosts: ["evil.example.com"] }, idem());
    expect(problem(r2).code).toBe("SCOPE_UNSAFE");
    const r3 = await minh.post("/api/v1/crawl-runs", { ...base, seeds: ["https://user:pass@demo.taki.vn/"] }, idem());
    expect(problem(r3).code).toBe("SCOPE_UNSAFE");
  });

  it("crawl site minh hoạ: tôn trọng robots, ghi issue có bằng chứng, đánh dấu prompt injection", async () => {
    const minh = await t.login("minh@example.com");
    const r = await minh.post("/api/v1/crawl-runs", { site_id: "site_academy", seeds: ["https://demo.taki.vn/sitemap.xml", "https://demo.taki.vn/"], allowed_hosts: ["demo.taki.vn"], max_urls: 200, requests_per_second: 2, respect_robots: true, mode: "execute" }, idem());
    expect(r.statusCode).toBe(202);
    await t.drain();
    const run = (await t.db.tq<{ state: string; urls_fetched: number; urls_blocked: number; issues_found: number }>("tn_taki", "SELECT state, urls_fetched, urls_blocked, issues_found FROM crawl_runs WHERE id = $1", [data(r).id]))[0];
    expect(run.state).toBe("completed");
    expect(run.urls_fetched).toBeGreaterThan(10);
    expect(run.urls_blocked).toBeGreaterThan(0);
    const types = (await t.db.tq<{ issue_type: string }>("tn_taki", "SELECT DISTINCT issue_type FROM technical_issues WHERE crawl_run_id = $1", [data(r).id])).map((x) => x.issue_type);
    expect(types).toEqual(expect.arrayContaining(["sitemap_url_404", "redirect_chain", "noindex_in_sitemap", "untrusted_instruction_in_content"]));
    const robotsBlocked = await t.db.tq("tn_taki", "SELECT 1 FROM crawl_observations WHERE crawl_run_id = $1 AND blocked_reason = 'robots.txt Disallow'", [data(r).id]);
    expect(robotsBlocked.length).toBeGreaterThan(0);
  });

  it("agent A07 chạy có budget reserve/settle; A10 không khởi chạy tay", async () => {
    const lan = await t.login("lan@example.com");
    const before = (await t.db.tq<{ settled_minor: string; reserved_minor: string }>("tn_taki", "SELECT settled_minor, reserved_minor FROM budgets WHERE id = 'bud_academy_llm'"))[0];
    const r = await lan.post("/api/v1/agent-runs", { agent_code: "A07", mission: "Viết lại đoạn b5 theo nguồn chuyên gia", facts: { block: { id: "b5", text: "x" } }, terms: "agent sales duyệt" }, idem());
    expect(r.statusCode).toBe(202);
    await t.drain();
    const trace = data(await lan.get(`/api/v1/agent-runs/${data(r).run_id}/trace`));
    expect(trace.status).toBe("completed");
    expect(trace.output.evidence_refs[0].snapshot_id).toBe("doc_expert_qa");
    const after = (await t.db.tq<{ settled_minor: string; reserved_minor: string }>("tn_taki", "SELECT settled_minor, reserved_minor FROM budgets WHERE id = 'bud_academy_llm'"))[0];
    expect(BigInt(after.settled_minor)).toBeGreaterThan(BigInt(before.settled_minor));
    expect(after.reserved_minor).toBe(before.reserved_minor);
    const a10 = await lan.post("/api/v1/agent-runs", { agent_code: "A10", mission: "Đăng bài ngay" }, idem());
    expect(problem(a10).code).toBe("POLICY_REJECTED");
  });

  it("T016/T013: replay cùng partition không tạo revision mới; 429 giữ checkpoint và retry", async () => {
    const lan = await t.login("lan@example.com");
    const r1 = await lan.post("/api/v1/sync-jobs", { connection_id: "con_gsc_academy", partition_key: "property/2026-11-replay" }, idem());
    await t.drain();
    const r2 = await lan.post("/api/v1/sync-jobs", { connection_id: "con_gsc_academy", partition_key: "property/2026-11-replay" }, idem());
    await t.drain();
    const revs = await t.db.tq("tn_taki", "SELECT revision FROM source_partitions WHERE partition_key = 'property/2026-11-replay'");
    expect(revs).toHaveLength(1);
    expect(data(r1).sync_job_id).not.toBe(data(r2).sync_job_id);
    const rl = await lan.post("/api/v1/sync-jobs", { connection_id: "con_ga4_academy", partition_key: "daily/2026-11-28-rl", simulate_rate_limit: true }, idem());
    await t.drain();
    const s = (await t.db.tq<{ state: string; retry_after: Date | null }>("tn_taki", "SELECT state, retry_after FROM sync_jobs WHERE id = $1", [data(rl).sync_job_id]))[0];
    expect(s.state).toBe("rate_limited");
    expect(s.retry_after).not.toBeNull();
  });

  it("T010: token hết hạn → needs_reauth, kết nối expired", async () => {
    const lan = await t.login("lan@example.com", { projectId: "prj_angia" });
    const r = await lan.post("/api/v1/sync-jobs", { connection_id: "con_gsc_angia" }, idem());
    expect(r.statusCode).toBe(202);
    await t.drain();
    const s = (await t.db.tq<{ state: string }>("tn_taki", "SELECT state FROM sync_jobs WHERE id = $1", [data(r).sync_job_id]))[0];
    expect(s.state).toBe("needs_reauth");
  });
});
