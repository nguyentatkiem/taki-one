/**
 * Test nhóm G4 (S22-S28): issue kỹ thuật, crawl lại 1 URL, index/sitemap, hiệu suất, link nội bộ, schema, migration,
 * cách ly tenant. Bám docs/spec/docs/05_acceptance.md nhóm Kỹ thuật (T070-T081).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";

let t: TestApp;
const agents = new Map<string, Agent>();
/** Đăng nhập một lần cho mỗi email/dự án (API giới hạn 10 lần đăng nhập/10 phút). */
async function as(email: string, projectId?: string): Promise<Agent> {
  const k = `${email}:${projectId ?? ""}`;
  if (!agents.has(k)) agents.set(k, await t.login(email, projectId ? { projectId } : {}));
  return agents.get(k)!;
}

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

const data = (r: { body: string }) => JSON.parse(r.body).data;
const problem = (r: { body: string }) => JSON.parse(r.body);

describe("S22 crawl và issue", () => {
  it("danh sách crawl run có ngân sách, partial và lý do bị chặn; audit score có công thức versioned", async () => {
    const minh = await as("minh@example.com");
    const r = await minh.get("/api/v1/crawl-runs?site_id=site_academy");
    expect(r.statusCode).toBe(200);
    const d = data(r);
    const cancelled = d.runs.find((x: { id: string }) => x.id === "crw_academy_1120");
    expect(cancelled.partial).toBe(true);
    const full = d.runs.find((x: { id: string }) => x.id === "crw_academy_1127");
    expect(full.blocked_reasons.map((b: { reason: string }) => b.reason)).toContain("robots.txt Disallow");
    expect(d.capabilities.live_http).toBe(false);
    expect(d.capabilities.live_http_reason).toContain("LIVE_CRAWL_ENABLED");
    const issues = data(await minh.get("/api/v1/technical-issues?site_id=site_academy"));
    expect(issues.audit_score.version).toBe("audit_score_v1");
    expect(issues.audit_score.note).toContain("không phải điểm của Google");
    expect(issues.coverage.urls_fetched).toBe(21);
    expect(issues.items.every((i: { status: string }) => ["open", "in_progress", "reopened"].includes(i.status))).toBe(true);
    const filtered = data(await minh.get("/api/v1/technical-issues?site_id=site_academy&severity=high&status=all"));
    expect(filtered.items.every((i: { severity: string }) => i.severity === "high")).toBe(true);
  });

  it("resolved thiếu bằng chứng bị từ chối; accepted_risk cần lý do; có bằng chứng thì đổi được", async () => {
    const minh = await as("minh@example.com");
    const noProof = await minh.patch("/api/v1/technical-issues/iss_404_sitemap", { status: "resolved", expected_version: 1 }, idem());
    expect(noProof.statusCode).toBe(422);
    expect(problem(noProof).code).toBe("VALIDATION_FAILED");
    expect(problem(noProof).field_errors.resolution_proof).toBeTruthy();
    const noReason = await minh.patch("/api/v1/technical-issues/iss_img_alt", { status: "accepted_risk", expected_version: 1 }, idem());
    expect(problem(noReason).code).toBe("VALIDATION_FAILED");
    const badRun = await minh.patch("/api/v1/technical-issues/iss_404_sitemap", { status: "resolved", expected_version: 1, resolution_proof: { method: "crawl_run", ref: "crw_khong_co", note: "Đã crawl lại" } }, idem());
    expect(problem(badRun).code).toBe("VALIDATION_FAILED");
    const ok = await minh.patch("/api/v1/technical-issues/iss_404_sitemap", { status: "resolved", expected_version: 1, resolution_proof: { method: "crawl_run", ref: "crw_academy_1127", note: "URL đã bỏ khỏi sitemap" } }, idem());
    expect(ok.statusCode).toBe(200);
    expect(data(ok).version).toBe(2);
    const stale = await minh.patch("/api/v1/technical-issues/iss_404_sitemap", { status: "reopened", expected_version: 1, reason: "Thử với version cũ" }, idem());
    expect(problem(stale).code).toBe("VERSION_CONFLICT");
    const row = (await t.db.tq<{ status: string; resolution_proof: { method: string } }>("tn_taki", "SELECT status, resolution_proof FROM technical_issues WHERE id = 'iss_404_sitemap'"))[0];
    expect(row.status).toBe("resolved");
    expect(row.resolution_proof.method).toBe("crawl_run");
    const assign = await minh.patch("/api/v1/technical-issues/iss_lcp_course", { assignee_user_id: "usr_duc", status: "in_progress", expected_version: 1 }, idem());
    expect(assign.statusCode).toBe(200);
    const audit = await t.db.tq("tn_taki", "SELECT 1 FROM audit_events WHERE object_id = 'iss_lcp_course' AND action = 'technical_issue.in_progress'");
    expect(audit.length).toBe(1);
  });

  it("vai trò chỉ đọc không đổi được trạng thái issue", async () => {
    const linh = await as("linh@example.com");
    const r = await linh.patch("/api/v1/technical-issues/iss_title_dup", { status: "in_progress", expected_version: 1 }, idem());
    expect(r.statusCode).toBe(403);
  });
});

describe("S23 chẩn đoán URL", () => {
  it("tách canonical khai báo và canonical Google; quan sát crawler khác trạng thái index", async () => {
    const minh = await as("minh@example.com");
    const d = data(await minh.get("/api/v1/technical/urls/url_blog_chot"));
    expect(d.identity.declared_canonical).toBe("https://demo.taki.vn/blog/chot-sale-4-buoc/");
    expect(d.identity.google_canonical).toBe("https://demo.taki.vn/blog/cach-chot-sale/");
    expect(d.identity.canonical_match).toBe(false);
    expect(d.inspections[0].note).toContain("không phải kiểm tra trực tiếp");
    expect(d.observations.length).toBe(2);
    const partner = data(await minh.get("/api/v1/technical/urls/url_home"));
    expect(partner.links.outlinks.length).toBeGreaterThan(5);
  });

  it("crawl lại 1 URL (max_urls 1) cập nhật site_urls và thêm observation mới", async () => {
    const minh = await as("minh@example.com");
    const before = (await t.db.tq<{ http_status: number | null; last_crawled_at: Date | null }>("tn_taki", "SELECT http_status, last_crawled_at FROM site_urls WHERE id = 'url_blog_auto'"))[0];
    expect(before.http_status).toBeNull();
    const r = await minh.post("/api/v1/crawl-runs", { site_id: "site_academy", seeds: ["https://demo.taki.vn/blog/tu-dong-hoa-ban-hang-bang-ai/"], allowed_hosts: ["demo.taki.vn"], max_urls: 1, requests_per_second: 1, respect_robots: true, mode: "execute" }, idem());
    expect(r.statusCode).toBe(202);
    await t.drain();
    const after = (await t.db.tq<{ http_status: number | null; last_crawled_at: Date | null; indexability: string }>("tn_taki", "SELECT http_status, last_crawled_at, indexability FROM site_urls WHERE id = 'url_blog_auto'"))[0];
    expect(after.http_status).toBe(200);
    expect(after.last_crawled_at).not.toBeNull();
    expect(after.indexability).toBe("indexable");
    const d = data(await minh.get("/api/v1/technical/urls/url_blog_auto"));
    expect(d.latest_observation.crawl_run_id).toBe(data(r).id);
    expect(d.rechecks[0].id).toBe(data(r).id);
  });

  it("đề xuất canonical tạo changeset rủi ro cao, không tự áp dụng; đích 404 bị chặn", async () => {
    const minh = await as("minh@example.com");
    const bad = await minh.post("/api/v1/technical-proposals", { url_id: "url_blog_chot", kind: "redirect", target_url: "/tin-tuc/khai-giang-2019/", reason: "Gộp bài trùng intent về URL cũ" }, idem());
    expect(problem(bad).code).toBe("HARD_BLOCKER");
    const outside = await minh.post("/api/v1/technical-proposals", { url_id: "url_blog_chot", kind: "canonical", target_url: "https://evil.example.com/x", reason: "Thử đích ngoài phạm vi" }, idem());
    expect(problem(outside).code).toBe("SCOPE_UNSAFE");
    const r = await minh.post("/api/v1/technical-proposals", { url_id: "url_blog_chot", kind: "canonical", target_url: "/blog/cach-chot-sale/", reason: "Google đã chọn bài cũ làm canonical" }, idem());
    expect(r.statusCode).toBe(201);
    expect(data(r).risk).toBe("high");
    expect(data(r).status).toBe("draft");
    const su = (await t.db.tq<{ declared_canonical: string }>("tn_taki", "SELECT declared_canonical FROM site_urls WHERE id = 'url_blog_chot'"))[0];
    expect(su.declared_canonical).toBe("https://demo.taki.vn/blog/chot-sale-4-buoc/");
  });
});

describe("S24 index và sitemap", () => {
  it("IndexNow trả received, không đổi index_state", async () => {
    const minh = await as("minh@example.com");
    const before = (await t.db.tq<{ index_state: string }>("tn_taki", "SELECT index_state FROM site_urls WHERE id = 'url_orphan'"))[0];
    const r = await minh.post("/api/v1/indexnow-submissions", { site_id: "site_academy", url_ids: ["url_orphan"] }, idem());
    expect(r.statusCode).toBe(201);
    expect(data(r).status).toBe("received");
    expect(data(r).index_state_changed).toBe(false);
    const after = (await t.db.tq<{ index_state: string }>("tn_taki", "SELECT index_state FROM site_urls WHERE id = 'url_orphan'"))[0];
    expect(after.index_state).toBe(before.index_state);
    const list = data(await minh.get("/api/v1/indexing?site_id=site_academy&state=all&limit=100"));
    const row = list.items.find((x: { id: string }) => x.id === "url_orphan");
    expect(row.state).toBe("submitted_pending");
    expect(row.indexing_api.eligible).toBe(false);
    expect(list.capabilities.indexing_api.available).toBe(false);
  });

  it("URL Inspection ghi observation url_inspection_api; vượt quota ngày → RATE_LIMITED", async () => {
    const minh = await as("minh@example.com");
    const list = data(await minh.get("/api/v1/indexing?site_id=site_academy"));
    expect(list.quota.inspection.used).toBe(3);
    const first = await minh.post("/api/v1/inspections", { site_id: "site_academy", url_id: "url_blog_kpi" }, idem());
    expect(first.statusCode).toBe(201);
    expect(data(first).method).toBe("url_inspection_api");
    expect(data(first).note).toContain("không phải live test");
    let ok = 1;
    let last: { statusCode: number; body: string } = first;
    for (let i = 0; i < 12; i++) {
      last = await minh.post("/api/v1/inspections", { site_id: "site_academy", url_id: "url_blog_kpi" }, idem());
      if (last.statusCode !== 201) break;
      ok++;
    }
    expect(ok).toBe(7);
    expect(last.statusCode).toBe(429);
    expect(problem(last).code).toBe("RATE_LIMITED");
  });

  it("gửi sitemap chỉ ghi received", async () => {
    const minh = await as("minh@example.com");
    const r = await minh.post("/api/v1/sitemap-submissions", { sitemap_id: "smp_academy_courses" }, idem());
    expect(r.statusCode).toBe(201);
    expect(data(r).status).toBe("received");
    expect(data(r).note).toContain("không phải đã lập chỉ mục");
  });
});

describe("S25 hiệu suất", () => {
  it("field thiếu mẫu trả null + lý do; origin fallback ghi rõ; lab tách riêng", async () => {
    const minh = await as("minh@example.com");
    const d = data(await minh.get("/api/v1/performance?site_id=site_academy&device=mobile"));
    const minhtri = d.field.urls.find((u: { path: string }) => u.path === "/khoa-hoc/minh-tri-kinh-doanh/");
    expect(minhtri.metrics.lcp.p75).toBeNull();
    expect(minhtri.metrics.lcp.reason_null).toContain("Không đủ mẫu");
    expect(minhtri.assessment).toBeNull();
    expect(minhtri.fallback.label).toContain("không phải số của URL này");
    const course = d.field.urls.find((u: { path: string }) => u.path === "/khoa-hoc/ai-agent-cho-doanh-nghiep/");
    expect(course.metrics.lcp.p75).toBe(4300);
    expect(course.metrics.lcp.rating).toBe("poor");
    expect(d.lab.runs.every((l: { note: string }) => l.note.includes("không phải thứ hạng"))).toBe(true);
    const courseLab = d.lab.runs.find((l: { path: string }) => l.path === "/khoa-hoc/ai-agent-cho-doanh-nghiep/");
    expect(courseLab.previous.comparable).toBe(false);
    expect(d.issues.map((i: { id: string }) => i.id)).toContain("iss_lcp_course");
  });

  it("chạy lab trả 202, kết quả tất định", async () => {
    const minh = await as("minh@example.com");
    const a = await minh.post("/api/v1/performance-runs", { site_id: "site_academy", url_id: "url_blog_kpi", device: "mobile" }, idem());
    const b = await minh.post("/api/v1/performance-runs", { site_id: "site_academy", url_id: "url_blog_kpi", device: "mobile" }, idem());
    expect(a.statusCode).toBe(202);
    expect(data(a).result).toEqual(data(b).result);
    const err = await minh.post("/api/v1/performance-runs", { site_id: "site_academy", url_id: "url_old_2019", device: "mobile" }, idem());
    expect(problem(err).code).toBe("VALIDATION_FAILED");
  });
});

describe("S26 liên kết nội bộ", () => {
  it("đích noindex/404, footer và revision cũ bị chặn; anchor exact-match lặp được cảnh báo", async () => {
    const lan = await as("lan@example.com");
    const d = data(await lan.get("/api/v1/link-proposals?site_id=site_academy"));
    const by = (id: string) => d.items.find((x: { id: string }) => x.id === id);
    expect(by("lp_tag_noindex").blocked).toBe(true);
    expect(by("lp_old_event").blocked).toBe(true);
    expect(by("lp_footer").blocked).toBe(true);
    expect(by("lp_ai_course").blocked).toBe(true);
    expect(by("lp_crm_orphan").checks.find((c: { key: string }) => c.key === "anchor_repeat").status).toBe("warn");
    const approveBad = await lan.patch("/api/v1/link-proposals/lp_tag_noindex", { decision: "approve", expected_version: 1 }, idem());
    expect(problem(approveBad).code).toBe("HARD_BLOCKER");
    const graph = data(await lan.get("/api/v1/link-graph?site_id=site_academy"));
    expect(graph.orphans.map((o: { path: string }) => o.path)).toContain("/blog/bang-kiem-tu-dong-hoa/");
  });

  it("batch preview loại link chưa duyệt; tạo changeset links.patch với risk do server tính", async () => {
    const lan = await as("lan@example.com");
    const ok = await lan.patch("/api/v1/link-proposals/lp_crm_orphan", { decision: "approve", expected_version: 1 }, idem());
    expect(ok.statusCode).toBe(200);
    const pv = data(await lan.post("/api/v1/link-batches/preview", { site_id: "site_academy", proposal_ids: ["lp_auto_orphan", "lp_crm_orphan", "lp_prompt_orphan"] }));
    expect(pv.included.map((x: { id: string }) => x.id).sort()).toEqual(["lp_auto_orphan", "lp_crm_orphan"]);
    expect(pv.excluded[0].reasons[0]).toContain("Chưa duyệt");
    expect(pv.risk).toBe("medium");
    const r = await lan.post("/api/v1/link-batches", { site_id: "site_academy", proposal_ids: ["lp_auto_orphan", "lp_crm_orphan", "lp_prompt_orphan"], preview_hash: pv.preview_hash }, idem());
    expect(r.statusCode).toBe(201);
    const cs = (await t.db.tq<{ operation: string; risk: string; status: string }>("tn_taki", "SELECT operation, risk, status FROM changesets WHERE id = $1", [data(r).changeset_id]))[0];
    expect(cs).toMatchObject({ operation: "links.patch", risk: "medium", status: "draft" });
    const again = await lan.post("/api/v1/link-batches", { site_id: "site_academy", proposal_ids: ["lp_auto_orphan"], preview_hash: pv.preview_hash }, idem());
    expect(problem(again).code).toBe("PREVIEW_STALE");
  });

  it("batch vượt hạn mức max_changed_urls_per_day bị chặn ở preflight", async () => {
    const lan = await as("lan@example.com");
    const ids: string[] = [];
    for (let i = 1; i <= 22; i++) {
      const id = `lp_bulk_${i}`;
      ids.push(id);
      await t.db.tq("tn_taki", "INSERT INTO link_proposals (id, tenant_id, project_id, site_id, source_url, paragraph_before, paragraph_after, anchor, target_url, target_indexable, relevance, reason, status, created_by, created_at, version) VALUES ($1,'tn_taki','prj_academy','site_academy',$2,'Đoạn trước khi chèn link.','Đoạn sau có checklist rà quy trình.','checklist rà quy trình','https://demo.taki.vn/blog/bang-kiem-tu-dong-hoa/',true,0.6,'Thử hạn mức','approved','usr_lan','2026-11-28T00:00:00Z',1)", [id, `https://demo.taki.vn/blog/bai-thu-${i}/`]);
    }
    const pv = data(await lan.post("/api/v1/link-batches/preview", { site_id: "site_academy", proposal_ids: ids }));
    expect(pv.ok).toBe(false);
    expect(pv.blockers.join(" ")).toContain("Vượt hạn mức 20 URL");
    expect(pv.risk).toBe("high");
    const r = await lan.post("/api/v1/link-batches", { site_id: "site_academy", proposal_ids: ids, preview_hash: pv.preview_hash }, idem());
    expect(r.statusCode).toBe(422);
    expect(problem(r).code).toBe("POLICY_REJECTED");
    const n = await t.db.tq("tn_taki", "SELECT 1 FROM link_proposals WHERE id LIKE 'lp_bulk_%' AND changeset_id IS NOT NULL");
    expect(n.length).toBe(0);
  });
});

describe("S27 schema", () => {
  it("rating không hiển thị bị đánh dấu semantic mismatch và chặn changeset; thiếu provider là lỗi cú pháp", async () => {
    const minh = await as("minh@example.com");
    const d = data(await minh.get("/api/v1/schema-drafts?site_id=site_academy"));
    const by = (id: string) => d.items.find((x: { id: string }) => x.id === id);
    const rating = by("sd_course_ai_rating");
    expect(rating.validation.syntax.ok).toBe(true);
    expect(rating.validation.semantic.ok).toBe(false);
    expect(rating.validation.semantic.mismatches.join(" ")).toContain("aggregateRating");
    expect(by("sd_course_minhtri").validation.syntax.errors.join(" ")).toContain("provider");
    expect(by("sd_course_ai").validation.publishable).toBe(true);
    expect(by("sd_course_ai").validation.eligibility.note).toContain("không bảo đảm");
    const blocked = await minh.post("/api/v1/schema-drafts/sd_course_ai_rating/changeset", { expected_version: 1 }, idem());
    expect(problem(blocked).code).toBe("HARD_BLOCKER");
    const okCs = await minh.post("/api/v1/schema-drafts/sd_course_ai/changeset", { expected_version: 1 }, idem());
    expect(okCs.statusCode).toBe(201);
    expect(data(okCs).risk).toBe("medium");
  });

  it("sửa JSON-LD cần expected_version; giá khác giá hiển thị bị chặn", async () => {
    const minh = await as("minh@example.com");
    const v = data(await minh.post("/api/v1/schema-validations", { json_ld: JSON.stringify({ "@context": "https://schema.org", "@type": "Product", name: "Gói A", offers: { "@type": "Offer", price: 1200000, priceCurrency: "VND" } }), visible_facts: { name: "Gói A", price: 1500000, priceCurrency: "VND" } }));
    expect(v.publishable).toBe(false);
    expect(v.semantic.mismatches.join(" ")).toContain("Giá không khớp");
    const stale = await minh.put("/api/v1/schema-drafts/sd_course_minhtri", { json_ld: "{}", expected_version: 9 }, idem());
    expect(problem(stale).code).toBe("VERSION_CONFLICT");
    const fixed = JSON.stringify({ "@context": "https://schema.org", "@type": "Course", name: "Minh Trí Kinh Doanh", description: "Chương trình tư duy kinh doanh", provider: { "@type": "Organization", name: "TAKI Academy" } });
    const r = await minh.put("/api/v1/schema-drafts/sd_course_minhtri", { json_ld: fixed, expected_version: 1 }, idem());
    expect(r.statusCode).toBe(200);
    expect(data(r).status).toBe("valid");
    const gen = await minh.post("/api/v1/schema-drafts", { site_id: "site_academy", url_id: "url_course_ai", schema_type: "Course", visible_facts: { name: "Khoá AI Agent cho doanh nghiệp", description: "Học theo dự án", provider: "TAKI Academy", aggregateRating: "4,9" } }, idem());
    expect(gen.statusCode).toBe(201);
    expect(data(gen).json_ld).not.toContain("aggregateRating");
  });
});

describe("S28 migration và redirect", () => {
  it("validate dry-run phát hiện loop, chain, conflict, đích lỗi; chặn tạo đợt", async () => {
    const minh = await as("minh@example.com");
    const r = await minh.post("/api/v1/migrations/mig_academy_khoa_hoc/validate", { expected_version: 3 }, idem());
    expect(r.statusCode).toBe(200);
    const v = data(r);
    expect(v.dry_run).toBe(true);
    expect(v.loops).toHaveLength(1);
    expect(v.chains.length).toBeGreaterThanOrEqual(1);
    expect(v.conflicts).toEqual(["https://demo.taki.vn/gioi-thieu-cu/"]);
    expect(v.target_errors.map((e: { target: string }) => e.target)).toContain("https://demo.taki.vn/tin-tuc/khai-giang-2019/");
    expect(v.ok).toBe(false);
    const rules = await t.db.tq<{ id: string; check_status: string }>("tn_taki", "SELECT id, check_status FROM redirect_rules WHERE plan_id = 'mig_academy_khoa_hoc' ORDER BY id");
    const st = Object.fromEntries(rules.map((x) => [x.id, x.check_status]));
    expect(st).toMatchObject({ rr_01: "ok", rr_02: "chain", rr_04: "loop", rr_05: "loop", rr_06: "conflict", rr_07: "conflict", rr_08: "target_error", rr_09: "ok" });
    const cs = await minh.post("/api/v1/migrations/mig_academy_khoa_hoc/changeset", { expected_version: 4 }, idem());
    expect(cs.statusCode).toBe(422);
    expect(problem(cs).code).toBe("HARD_BLOCKER");
  });

  it("nhập CSV chặn URL ngoài phạm vi; map sạch tạo changeset redirect.patch rủi ro do server tính", async () => {
    const minh = await as("minh@example.com");
    const plan = data(await minh.post("/api/v1/migrations", { site_id: "site_academy", kind: "redirect_batch", name: "Dọn URL sự kiện cũ", backup_ref: "bk_test_1" }, idem()));
    const bad = await minh.post(`/api/v1/migrations/${plan.id}/rules/import`, { expected_version: 1, mode: "replace", csv: "source,target,status_code\n/su-kien-2018/,/su-kien/,301\nhttp://169.254.169.254/x,/su-kien/,301" }, idem());
    expect(problem(bad).code).toBe("VALIDATION_FAILED");
    expect(Object.keys(problem(bad).field_errors)).toContain("line_3");
    const ok = await minh.post(`/api/v1/migrations/${plan.id}/rules/import`, { expected_version: 1, mode: "replace", csv: "source,target,status_code\n/su-kien-2018/,/su-kien/,301\n/su-kien-2017/,/su-kien/,308" }, idem());
    expect(ok.statusCode).toBe(200);
    const early = await minh.post(`/api/v1/migrations/${plan.id}/changeset`, { expected_version: 2 }, idem());
    expect(problem(early).code).toBe("HARD_BLOCKER");
    const v = await minh.post(`/api/v1/migrations/${plan.id}/validate`, { expected_version: 2 }, idem());
    expect(data(v).ok).toBe(true);
    const cs = await minh.post(`/api/v1/migrations/${plan.id}/changeset`, { expected_version: 3 }, idem());
    expect(cs.statusCode).toBe(201);
    expect(data(cs).risk).toBe("high");
    expect(data(cs).approval_requirement.forbidSelf).toBe(true);
    const rb = await minh.post(`/api/v1/migrations/${plan.id}/rollback`, { expected_version: 4, changeset_id: data(cs).changeset_id, reason: "Lỗi 404 tăng sau triển khai" }, idem());
    expect(rb.statusCode).toBe(201);
    expect(data(rb).note).toContain("không hứa SERP");
  });

  it("đổi domain là thay đổi diện rộng: critical, cần hai người duyệt khi bật two_person_rule", async () => {
    const minh = await as("minh@example.com");
    const plan = data(await minh.post("/api/v1/migrations", { site_id: "site_academy", kind: "domain_move", name: "Chuyển sang domain mới", backup_ref: "bk_domain", target_host: "academy.taki.vn" }, idem()));
    await minh.post(`/api/v1/migrations/${plan.id}/rules/import`, { expected_version: 1, mode: "replace", csv: "https://demo.taki.vn/,https://academy.taki.vn/,301" }, idem());
    await minh.post(`/api/v1/migrations/${plan.id}/validate`, { expected_version: 2 }, idem());
    const cs = await minh.post(`/api/v1/migrations/${plan.id}/changeset`, { expected_version: 3 }, idem());
    expect(cs.statusCode).toBe(201);
    expect(data(cs).risk).toBe("critical");
    expect(data(cs).approval_requirement.approvers).toBe(2);
  });
});

describe("cô lập tenant và phạm vi", () => {
  it("tenant Beta không đọc/ghi được URL, issue, migration, schema của TAKI", async () => {
    const thanh = await as("thanh@example.com");
    expect((await thanh.get("/api/v1/technical/urls/url_home")).statusCode).toBe(404);
    expect([403, 404]).toContain((await thanh.patch("/api/v1/technical-issues/iss_title_dup", { status: "in_progress", expected_version: 1 }, idem())).statusCode);
    expect((await thanh.get("/api/v1/migrations/mig_academy_khoa_hoc")).statusCode).toBe(404);
    expect([403, 404]).toContain((await thanh.post("/api/v1/schema-drafts/sd_course_ai/changeset", { expected_version: 1 }, idem())).statusCode);
    const row = (await t.db.tq<{ status: string; changeset_id: string | null }>("tn_taki", "SELECT i.status, d.changeset_id FROM technical_issues i, schema_drafts d WHERE i.id = 'iss_title_dup' AND d.id = 'sd_course_minhtri'"))[0];
    expect(row.status).toBe("open");
    expect((await thanh.get("/api/v1/crawl-runs?site_id=site_academy")).statusCode).toBe(404);
    const list = data(await thanh.get("/api/v1/technical-issues"));
    expect(list.items.every((i: { id: string }) => !i.id.startsWith("iss_"))).toBe(true);
  });

  it("dự án khác cùng tenant không thấy URL của Academy", async () => {
    const lan = await as("lan@example.com", "prj_remin");
    expect((await lan.get("/api/v1/technical/urls/url_home")).statusCode).toBe(404);
    expect((await lan.post("/api/v1/inspections", { site_id: "site_academy", url_id: "url_home" }, idem())).statusCode).toBe(404);
  });
});
