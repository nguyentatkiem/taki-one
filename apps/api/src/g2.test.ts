/**
 * Kiểm thử nhóm G2 (S08-S13) theo docs/spec/docs/05_acceptance.md nhóm Nghiên cứu T037-T044, cộng ngân sách,
 * nhập CSV (dedupe + chống formula), cách ly tenant, quyền, optimistic concurrency.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";

let t: TestApp;
let lan: Agent;

beforeAll(async () => {
  t = await createTestApp();
  lan = await t.login("lan@example.com");
});
afterAll(async () => {
  await t.close();
});

const data = (r: { body: string }) => JSON.parse(r.body).data;
const problem = (r: { body: string }) => JSON.parse(r.body);
const budget = async (cat: string) => (await t.db.tq<{ settled: string; reserved: string }>("tn_taki", "SELECT settled_minor::text AS settled, reserved_minor::text AS reserved FROM budgets WHERE id = $1", [`bud_academy_${cat}`]))[0];

describe("S08 kho từ khoá", () => {
  it("T037: cùng chữ khác locale là hai từ khoá; lọc locale giữ đúng", async () => {
    const r = await lan.get("/api/v1/keywords?q=ai%20agent%20l%C3%A0%20g%C3%AC&limit=50");
    expect(r.statusCode).toBe(200);
    const items = data(r).items as { id: string; locale: string; normalized_text: string }[];
    const same = items.filter((k) => k.normalized_text === "ai agent là gì");
    expect(same.map((k) => k.locale).sort()).toEqual(["en-US", "vi-VN"]);
    expect(new Set(same.map((k) => k.id)).size).toBe(2);
    const vi = data(await lan.get("/api/v1/keywords?locale=vi-VN&limit=200")).items as { locale: string }[];
    expect(vi.every((k) => k.locale === "vi-VN")).toBe(true);
  });

  it("T038: từ khoá không có volume là N/A, không phải 0 nhu cầu", async () => {
    const r = await lan.get("/api/v1/keywords?volume=none&limit=50");
    const d = data(r);
    const novol = d.items.find((k: { id: string }) => k.id === "kw_novol");
    expect(novol.volume.point).toBeNull();
    expect(novol.volume.available).toBe(false);
    expect(novol.volume.label).toMatch(/^N\/A/);
    expect(novol.priority.missing).toContain("demand");
    expect(d.summary.without_volume).toBeGreaterThanOrEqual(1);
    expect(JSON.parse(r.body).meta.warnings.join(" ")).toContain("ước tính");
  });

  it("phân trang cursor gắn bộ lọc: cursor của bộ lọc khác bị từ chối", async () => {
    const p1 = await lan.get("/api/v1/keywords?limit=5&sort=text");
    const next = JSON.parse(p1.body).page.next_cursor;
    expect(next).toBeTruthy();
    const p2 = await lan.get(`/api/v1/keywords?limit=5&sort=text&cursor=${next}`);
    expect(p2.statusCode).toBe(200);
    expect(data(p2).items[0].id).not.toBe(data(p1).items[0].id);
    const bad = await lan.get(`/api/v1/keywords?limit=5&sort=text&intent=commercial&cursor=${next}`);
    expect(bad.statusCode).toBe(403);
  });

  it("BUDGET_EXCEEDED: ngân sách keyword đã dùng 95%, job vượt phần còn lại bị chặn và không tự nâng cap", async () => {
    const before = await budget("keyword");
    const r = await lan.post("/api/v1/keyword-research", { site_id: "site_academy", locale: "vi-VN", seeds: ["ai agent", "crm", "chatbot", "zalo oa", "tự động hoá"], max_results: 10 }, idem());
    expect(r.statusCode).toBe(422);
    expect(problem(r).code).toBe("BUDGET_EXCEEDED");
    expect(problem(r).safe_context.available_minor).toBe("20000");
    const after = await budget("keyword");
    expect(after).toEqual(before);
    const cap = await t.db.tq<{ cap: string }>("tn_taki", "SELECT cap_minor::text AS cap FROM budgets WHERE id = 'bud_academy_keyword'");
    expect(cap[0].cap).toBe("2500000");
  });

  it("nghiên cứu trong hạn mức: 202 + job, giữ chỗ rồi settle; gợi ý mới chờ review, có provenance provider", async () => {
    const before = await budget("keyword");
    const r = await lan.post("/api/v1/keyword-research", { site_id: "site_academy", locale: "vi-VN", seeds: ["chatbot bán hàng"], max_results: 6 }, idem());
    expect(r.statusCode).toBe(202);
    const d = data(r);
    expect(d.status_url).toBe(`/api/v1/jobs/${d.job_id}`);
    const job = data(await lan.get(d.status_url));
    expect(job.state).toBe("done");
    expect(d.result.suggestions).toBe(6);
    const after = await budget("keyword");
    expect(BigInt(after.settled) - BigInt(before.settled)).toBe(3000n);
    expect(after.reserved).toBe(before.reserved);
    const kw = await t.db.tq<{ status: string; provenance: { source: string }[]; volume_point: number | null }>("tn_taki", "SELECT status, provenance, volume_point FROM keywords WHERE id = ANY($1)", [d.result.created_ids]);
    expect(kw.length).toBe(d.result.created);
    expect(kw.every((k) => k.status === "review" && k.provenance[0].source.includes("mock"))).toBe(true);
  });

  it("lỗi provider: ghi trạng thái lỗi, không ghi kết quả giả, hoàn toàn bộ phần giữ chỗ", async () => {
    const before = await budget("keyword");
    const n0 = (await t.db.tq<{ n: number }>("tn_taki", "SELECT count(*)::int AS n FROM keywords"))[0].n;
    const r = await lan.post("/api/v1/keyword-research", { site_id: "site_academy", locale: "vi-VN", seeds: ["crm mini"], max_results: 4, simulate: "provider_error" }, idem());
    expect(r.statusCode).toBe(202);
    expect(data(r).state).toBe("error");
    expect(data(await lan.get(data(r).status_url)).state).toBe("failed");
    expect(await budget("keyword")).toEqual(before);
    expect((await t.db.tq<{ n: number }>("tn_taki", "SELECT count(*)::int AS n FROM keywords"))[0].n).toBe(n0);
  });

  it("CSV: preview schema, dedupe theo locale, xung đột giữ/gộp, lỗi từng dòng; xuất CSV chống formula injection", async () => {
    const csv = [
      "keyword,locale,intent,volume,mapped_url",
      "khoá học AI agent,vi-VN,commercial,2000,",
      "Học AI online,vi-VN,informational,,",
      "học ai   online,vi-VN,,500,",
      "học ai online,en-US,informational,300,",
      '"=HYPERLINK(""http://evil.example"",""x"")",vi-VN,informational,10,',
      "từ khoá lỗi,vi-VN,mua-ngay,10,",
      "url ngoài site,vi-VN,commercial,10,https://evil.example/x"
    ].join("\n");
    const pv = await lan.post("/api/v1/keyword-imports", { site_id: "site_academy", csv, mode: "preview", on_conflict: "keep" }, idem());
    expect(pv.statusCode).toBe(200);
    const p = data(pv);
    expect(p.schema.mapped.keyword).toBe("keyword");
    expect(p.total_rows).toBe(7);
    expect(p.duplicates_in_file).toEqual([expect.objectContaining({ row: 4, duplicate_of_row: 3 })]);
    expect(p.conflicts_existing.map((c: { keyword_id: string }) => c.keyword_id)).toEqual(["kw_course_ai"]);
    expect(p.errors.map((e: { field: string }) => e.field).sort()).toEqual(["intent", "mapped_url"]);
    expect(p.warnings[0].message).toContain("công thức");
    expect(p.to_create).toBe(3);
    const hoc = p.rows_preview.find((x: { text: string; locale: string }) => x.text === "Học AI online" && x.locale === "vi-VN");
    expect(hoc.volume).toBe(500);
    const before = await t.db.tq<{ version: number; volume_point: number }>("tn_taki", "SELECT version, volume_point FROM keywords WHERE id = 'kw_course_ai'");
    const cm = await lan.post("/api/v1/keyword-imports", { site_id: "site_academy", csv, mode: "commit", on_conflict: "keep" }, idem());
    expect(cm.statusCode).toBe(201);
    expect(data(cm).created).toBe(3);
    expect(data(cm).kept_existing).toBe(1);
    const after = await t.db.tq<{ version: number; volume_point: number }>("tn_taki", "SELECT version, volume_point FROM keywords WHERE id = 'kw_course_ai'");
    expect(after).toEqual(before);
    const twoLocales = await t.db.tq<{ locale: string }>("tn_taki", "SELECT locale FROM keywords WHERE normalized_text = 'học ai online' ORDER BY locale");
    expect(twoLocales.map((x) => x.locale)).toEqual(["en-US", "vi-VN"]);
    const exp = await lan.get("/api/v1/keywords/export.csv?q=hyperlink");
    expect(exp.statusCode).toBe(200);
    expect(exp.body).toContain("'=HYPERLINK");
    expect(exp.body).not.toMatch(/(^|\n|,)"?=HYPERLINK/);
  });

  it("sửa từ khoá dùng expected_version; lệch phiên bản → VERSION_CONFLICT; URL ngoài site bị chặn", async () => {
    const k = data(await lan.get("/api/v1/keywords?q=crm%20l%C3%A0%20g%C3%AC")).items.find((x: { id: string }) => x.id === "kw_crm_la_gi");
    const ok = await lan.patch("/api/v1/keywords/kw_crm_la_gi", { expected_version: k.version, business_fit: 0.4, labels: ["định nghĩa"] }, idem());
    expect(ok.statusCode).toBe(200);
    expect(data(ok).version).toBe(k.version + 1);
    const stale = await lan.patch("/api/v1/keywords/kw_crm_la_gi", { expected_version: k.version, business_fit: 0.5 }, idem());
    expect(stale.statusCode).toBe(409);
    expect(problem(stale).code).toBe("VERSION_CONFLICT");
    const out = await lan.patch("/api/v1/keywords/kw_crm_la_gi", { expected_version: k.version + 1, mapped_url: "https://evil.example/a" }, idem());
    expect(out.statusCode).toBe(422);
  });

  it("vai trò Writer chỉ đọc: thao tác ghi bị API chặn", async () => {
    const nam = await t.login("nam@example.com");
    expect((await nam.get("/api/v1/keywords")).statusCode).toBe(200);
    const r = await nam.post("/api/v1/keyword-imports", { site_id: "site_academy", csv: "keyword\nabc", mode: "preview" }, idem());
    expect(r.statusCode).toBe(403);
    expect((await nam.post("/api/v1/clusters/preview", { site_id: "site_academy", locale: "vi-VN" }, idem())).statusCode).toBe(403);
  });

  it("cách ly tenant: user tenant Beta không đọc được từ khoá của Academy", async () => {
    const beta = await t.login("thanh@example.com");
    const own = await beta.get("/api/v1/keywords");
    expect(own.statusCode).toBe(200);
    expect(own.body).not.toContain("khoá học ai agent");
    expect(data(own).items).toHaveLength(0);
    const r = await beta.get("/api/v1/keywords?site_id=site_academy");
    expect(r.statusCode).toBe(404);
    expect(r.body).not.toContain("demo.taki.vn");
    const pt = await beta.patch("/api/v1/keywords/kw_course_ai", { expected_version: 1, business_fit: 0.1 }, idem());
    expect([403, 404]).toContain(pt.statusCode);
    expect(pt.body).not.toContain("khoá học ai agent");
    expect((await beta.get("/api/v1/clusters?site_id=site_academy")).statusCode).toBe(404);
    expect((await beta.get("/api/v1/serp-snapshots/compare?a=ss_course_m_1128&b=ss_course_d_1128")).statusCode).toBe(404);
  });
});

describe("S09 phân cụm", () => {
  it("T039: cụm trộn intent mua + hướng dẫn có cảnh báo và thao tác tách (có lý do, hoàn tác được)", async () => {
    const d = data(await lan.get("/api/v1/clusters?site_id=site_academy&locale=vi-VN"));
    const c = d.clusters.find((x: { id: string }) => x.id === "cl_ai_agent_learn");
    expect(c.mixed_intent).toBe(true);
    expect(c.split_suggestion.buy).toContain("kw_chon_ai_agent");
    expect(c.split_suggestion.learn).toContain("kw_ai_agent_la_gi");
    expect(c.affected.map((a: { type: string }) => a.type)).toEqual(expect.arrayContaining(["brief", "content"]));
    expect(c.serp_overlap.value).not.toBeNull();
    const noReason = await lan.post("/api/v1/clusters/cl_ai_agent_learn/split", { expected_version: c.version, keyword_ids: ["kw_ai_agent_la_gi"], new_name: "AI Agent là gì", new_intent: "informational" }, idem());
    expect(noReason.statusCode).toBe(422);
    const sp = await lan.post("/api/v1/clusters/cl_ai_agent_learn/split", { expected_version: c.version, keyword_ids: ["kw_ai_agent_la_gi"], new_name: "AI Agent là gì", new_intent: "informational", keep_intent: "commercial", reason: "Tách hướng dẫn khỏi so sánh mua" }, idem());
    expect(sp.statusCode).toBe(201);
    const after = data(await lan.get("/api/v1/clusters?site_id=site_academy&locale=vi-VN"));
    const src = after.clusters.find((x: { id: string }) => x.id === "cl_ai_agent_learn");
    expect(src.mixed_intent).toBe(false);
    expect(src.cluster_version).toBe(c.cluster_version + 1);
    expect(after.clusters.find((x: { id: string }) => x.id === data(sp).new_cluster_id).members.map((m: { id: string }) => m.id)).toEqual(["kw_ai_agent_la_gi"]);
    const kw = await t.db.tq<{ cluster_id: string }>("tn_taki", "SELECT cluster_id FROM keywords WHERE id = 'kw_ai_agent_la_gi'");
    expect(kw[0].cluster_id).toBe(data(sp).new_cluster_id);
    const rb = await lan.post(`/api/v1/cluster-mappings/${data(sp).mapping_version_id}/rollback`, { reason: "Chờ chuyên gia duyệt trước khi tách" }, idem());
    expect(rb.statusCode).toBe(200);
    const back = data(await lan.get("/api/v1/clusters?site_id=site_academy&locale=vi-VN"));
    expect(back.clusters.find((x: { id: string }) => x.id === "cl_ai_agent_learn").members.map((m: { id: string }) => m.id).sort()).toEqual(["kw_ai_agent_la_gi", "kw_ai_agent_sme", "kw_chon_ai_agent"]);
    expect(back.clusters.some((x: { id: string }) => x.id === data(sp).new_cluster_id)).toBe(false);
    expect(back.history[0].operation).toBe("rollback");
    const again = await lan.post(`/api/v1/cluster-mappings/${data(sp).mapping_version_id}/rollback`, { reason: "Thử hoàn tác lần nữa" }, idem());
    expect(again.statusCode).toBe(409);
  });

  it("T041: nhiều URL của site cùng truy vấn chỉ là ứng viên review, không tự gộp/xoá", async () => {
    const before = await t.db.tq<{ id: string; status: string; version: number }>("tn_taki", "SELECT id, status, version FROM keyword_clusters ORDER BY id");
    const d = data(await lan.get("/api/v1/clusters?site_id=site_academy&locale=vi-VN"));
    const cand = d.review_candidates.find((x: { query: string }) => x.query === "ai agent cho doanh nghiệp nhỏ");
    expect(cand.urls).toHaveLength(2);
    expect(cand.intents_differ).toBe(true);
    expect(cand.action).toBe("review");
    expect(cand.auto_action).toBeNull();
    const after = await t.db.tq<{ id: string; status: string; version: number }>("tn_taki", "SELECT id, status, version FROM keyword_clusters ORDER BY id");
    expect(after).toEqual(before);
    const urls = await t.db.tq<{ n: number }>("tn_taki", "SELECT count(*)::int AS n FROM site_urls WHERE normalized_url IN ('https://demo.taki.vn/khoa-hoc/ai-agent-cho-doanh-nghiep/','https://demo.taki.vn/blog/lua-chon-ai-agent-phu-hop/')");
    expect(urls[0].n).toBe(2);
  });

  it("gộp cụm trộn intent bị chặn; gộp cụm có brief phải xác nhận tài liệu bị ảnh hưởng", async () => {
    const d = data(await lan.get("/api/v1/clusters?site_id=site_academy&locale=vi-VN"));
    const v = (id: string) => d.clusters.find((x: { id: string }) => x.id === id).version;
    const mixed = await lan.post("/api/v1/clusters/merge", { target_id: "cl_ai_agent_buy", source_ids: ["cl_kpi"], expected_versions: { cl_ai_agent_buy: v("cl_ai_agent_buy"), cl_kpi: v("cl_kpi") }, reason: "Thử gộp vì cùng chủ đề rộng" }, idem());
    expect(mixed.statusCode).toBe(409);
    expect(problem(mixed).detail).toContain("Không gộp chỉ vì trùng từ");
    const aff = await lan.post("/api/v1/clusters/merge", { target_id: "cl_ai_agent_buy", source_ids: ["cl_kpi"], expected_versions: { cl_ai_agent_buy: v("cl_ai_agent_buy"), cl_kpi: v("cl_kpi") }, reason: "Thử gộp vì cùng chủ đề rộng", allow_mixed_intent: true }, idem());
    expect(aff.statusCode).toBe(409);
    expect(problem(aff).safe_context.affected.length).toBeGreaterThan(0);
  });

  it("T040: commit sau khi từ khoá đầu vào đổi → PREVIEW_STALE; xem trước lại thì commit được", async () => {
    const pv = await lan.post("/api/v1/clusters/preview", { site_id: "site_academy", locale: "vi-VN" }, idem());
    expect(pv.statusCode).toBe(201);
    const p = data(pv);
    expect(p.preview_hash).toMatch(/^sha256:/);
    expect(p.changes).toBeGreaterThan(0);
    expect(p.clusters.some((c: { action: string; source_cluster_id: string | null }) => c.action === "split_new" && c.source_cluster_id === "cl_ai_agent_learn")).toBe(true);
    const all = [...p.clusters.flatMap((c: { keyword_ids: string[] }) => c.keyword_ids)];
    expect(all).not.toContain("kw_ai_agent_en");
    const k = (await t.db.tq<{ version: number }>("tn_taki", "SELECT version FROM keywords WHERE id = 'kw_prompt_ceo'"))[0];
    const patch = await lan.patch("/api/v1/keywords/kw_prompt_ceo", { expected_version: k.version, business_fit: 0.8 }, idem());
    expect(patch.statusCode).toBe(200);
    const stale = await lan.post("/api/v1/clusters/commit", { preview_id: p.preview_id, preview_hash: p.preview_hash, reason: "Áp dụng phân cụm mới" }, idem());
    expect(stale.statusCode).toBe(409);
    expect(problem(stale).code).toBe("PREVIEW_STALE");
    expect(problem(stale).safe_context.changed_keyword_ids).toContain("kw_prompt_ceo");
    const pv2 = data(await lan.post("/api/v1/clusters/preview", { site_id: "site_academy", locale: "vi-VN" }, idem()));
    expect(pv2.preview_hash).not.toBe(p.preview_hash);
    const ok = await lan.post("/api/v1/clusters/commit", { preview_id: pv2.preview_id, preview_hash: pv2.preview_hash, reason: "Áp dụng phân cụm mới" }, idem());
    expect(ok.statusCode).toBe(200);
    const twice = await lan.post("/api/v1/clusters/commit", { preview_id: pv2.preview_id, preview_hash: pv2.preview_hash, reason: "Áp dụng phân cụm mới" }, idem());
    expect(twice.statusCode).toBe(409);
    const after = data(await lan.get("/api/v1/clusters?site_id=site_academy&locale=vi-VN"));
    expect(after.clusters.find((c: { id: string }) => c.id === "cl_ai_agent_learn").mixed_intent).toBe(false);
  });
});

describe("S10 bản đồ chủ đề", () => {
  it("đồ thị có node, cạnh có loại + lý do, coverage là kế hoạch nội bộ", async () => {
    const r = await lan.get("/api/v1/topic-graph?site_id=site_academy");
    expect(r.statusCode).toBe(200);
    const d = data(r);
    expect(d.locale).toBe("vi-VN");
    expect(d.nodes.some((n: { type: string }) => n.type === "pillar")).toBe(true);
    expect(d.edges.every((e: { relation: string; reason: string }) => e.relation && e.reason)).toBe(true);
    expect(d.coverage.definition).toContain("không phải điểm uy tín Google");
    expect(d.missing_primary.map((m: { id: string }) => m.id)).toContain("tp_pillar_ai");
  });

  it("validate URL chính: trùng cùng locale/intent là lỗi, khác intent là cảnh báo review", async () => {
    const dup = data(await lan.post("/api/v1/url-mappings/validate", { site_id: "site_academy", locale: "vi-VN", intent: "commercial", url: "https://demo.taki.vn/blog/crm-cho-doanh-nghiep-nho/", type: "supporting" }));
    expect(dup.ok).toBe(false);
    expect(dup.issues.map((i: { code: string }) => i.code)).toContain("DUPLICATE_PRIMARY");
    const other = data(await lan.post("/api/v1/url-mappings/validate", { site_id: "site_academy", locale: "vi-VN", intent: "informational", url: "https://demo.taki.vn/blog/crm-cho-doanh-nghiep-nho/", type: "supporting" }));
    expect(other.ok).toBe(true);
    expect(other.issues.map((i: { code: string }) => i.code)).toContain("MULTI_INTENT_URL");
    const outside = data(await lan.post("/api/v1/url-mappings/validate", { site_id: "site_academy", locale: "vi-VN", intent: "commercial", url: "https://evil.example/" }));
    expect(outside.ok).toBe(false);
  });

  it("thêm chủ đề trùng URL chính bị chặn; cạnh bắt buộc loại + lý do", async () => {
    const bad = await lan.post("/api/v1/topics", { site_id: "site_academy", locale: "vi-VN", type: "supporting", name: "CRM bản 2", intent: "commercial", primary_url: "https://demo.taki.vn/blog/crm-cho-doanh-nghiep-nho/" }, idem());
    expect(bad.statusCode).toBe(409);
    const ok = await lan.post("/api/v1/topics", { site_id: "site_academy", locale: "vi-VN", type: "question", name: "CRM giá bao nhiêu?", intent: "commercial", link: { to_topic_id: "tp_sup_crm", relation: "supports", reason: "Câu hỏi giá của người mua CRM" } }, idem());
    expect(ok.statusCode).toBe(201);
    const noReason = await lan.post("/api/v1/topic-edges", { from_topic_id: "tp_entity_crm", to_topic_id: "tp_sup_sales", relation: "supports" }, idem());
    expect(noReason.statusCode).toBe(422);
    const edge = await lan.post("/api/v1/topic-edges", { from_topic_id: "tp_entity_crm", to_topic_id: "tp_sup_sales", relation: "prerequisite", reason: "CRM là nền dữ liệu cho tự động hoá" }, idem());
    expect(edge.statusCode).toBe(201);
    const dupEdge = await lan.post("/api/v1/topic-edges", { from_topic_id: "tp_entity_crm", to_topic_id: "tp_sup_sales", relation: "prerequisite", reason: "Lặp" }, idem());
    expect(dupEdge.statusCode).toBe(409);
  });
});

describe("S11 đối thủ và SERP", () => {
  it("T042: snapshot khác thiết bị không so như cùng scope nếu thiếu cảnh báo", async () => {
    const r = await lan.get("/api/v1/serp-snapshots/compare?a=ss_course_m_1128&b=ss_course_d_1128");
    expect(r.statusCode).toBe(200);
    const d = data(r);
    expect(d.comparable).toBe(false);
    expect(d.differences.join(" ")).toContain("device");
    expect(d.diff).toBeNull();
    expect(d.scope_warning).toContain("Khác phạm vi");
    expect(JSON.parse(r.body).meta.warnings[0]).toContain("Khác phạm vi");
    const ack = data(await lan.get("/api/v1/serp-snapshots/compare?a=ss_course_m_1128&b=ss_course_d_1128&acknowledge_scope=true"));
    expect(ack.diff.length).toBeGreaterThan(0);
    expect(ack.diff.every((x: { cross_scope: boolean }) => x.cross_scope)).toBe(true);
    const same = data(await lan.get("/api/v1/serp-snapshots/compare?a=ss_course_m_1121&b=ss_course_m_1128"));
    expect(same.comparable).toBe(true);
    const own = same.diff.find((x: { is_own: boolean }) => x.is_own);
    expect(own).toMatchObject({ rank_a: 4, rank_b: 3, change: 1, cross_scope: false });
  });

  it("snapshot có engine/locale/geo/device/provider/license; kết quả của site được đánh dấu; snapshot lỗi không có kết quả", async () => {
    const d = data(await lan.get("/api/v1/serp-snapshots?site_id=site_academy&query=kho%C3%A1%20h%E1%BB%8Dc%20ai%20agent"));
    expect(d.items.length).toBe(3);
    for (const s of d.items) expect(s).toMatchObject({ engine: "google", locale: "vi-VN", geo: "Hà Nội, VN", provider: expect.any(String), license: expect.any(String) });
    expect(d.items[0].results.some((x: { is_own: boolean }) => x.is_own)).toBe(true);
    const err = data(await lan.get("/api/v1/serp-snapshots?site_id=site_academy&status=error")).items[0];
    expect(err.results).toHaveLength(0);
    expect(err.error).toBeTruthy();
  });

  it("chạy SERP mới: 202 + job, giữ chỗ ngân sách serp; đổi thiết bị tạo snapshot mới; lỗi quota không giả kết quả", async () => {
    const b0 = await budget("serp");
    const r = await lan.post("/api/v1/serp-jobs", { site_id: "site_academy", keyword_id: "kw_crm_sme", geo: "TP. Hồ Chí Minh, VN", device: "desktop" }, idem());
    expect(r.statusCode).toBe(202);
    expect(data(await lan.get(data(r).status_url)).state).toBe("done");
    const snap = (await t.db.tq<{ device: string; geo: string; status: string }>("tn_taki", "SELECT device, geo, status FROM serp_snapshots WHERE id = $1", [data(r).snapshot_id]))[0];
    expect(snap).toEqual({ device: "desktop", geo: "TP. Hồ Chí Minh, VN", status: "ok" });
    const b1 = await budget("serp");
    expect(BigInt(b1.settled) - BigInt(b0.settled)).toBe(5000n);
    const cmp = data(await lan.get(`/api/v1/serp-snapshots/compare?a=ss_crm_m_1128&b=${data(r).snapshot_id}`));
    expect(cmp.comparable).toBe(false);
    expect(cmp.differences.length).toBe(2);
    const q = await lan.post("/api/v1/serp-jobs", { site_id: "site_academy", query: "phần mềm crm", geo: "Hà Nội, VN", device: "mobile", simulate: "quota_exceeded" }, idem());
    expect(q.statusCode).toBe(202);
    expect(data(q).status).toBe("quota_exceeded");
    const res = await t.db.tq<{ n: number }>("tn_taki", "SELECT count(*)::int AS n FROM serp_results WHERE snapshot_id = $1", [data(q).snapshot_id]);
    expect(res[0].n).toBe(0);
    expect(await budget("serp")).toEqual(b1);
  });

  it("theo dõi đối thủ do doanh nghiệp xác nhận; không nhận website của dự án", async () => {
    const own = await lan.post("/api/v1/competitors", { domain: "demo.taki.vn", name: "TAKI" }, idem());
    expect(own.statusCode).toBe(422);
    const ok = await lan.post("/api/v1/competitors", { domain: "https://www.doi-thu-moi-mau.vn/abc", name: "Đối thủ mới (hư cấu)" }, idem());
    expect(ok.statusCode).toBe(201);
    expect(data(ok).domain).toBe("doi-thu-moi-mau.vn");
    const list = data(await lan.get("/api/v1/competitors"));
    expect(list.find((c: { domain: string }) => c.domain === "doi-thu-moi-mau.vn").confirmed_by_name).toBeTruthy();
  });
});

describe("S12 cơ hội", () => {
  it("T043: điểm thiếu evidence là độ tin cậy thấp, cần review; điểm tính lại phía server; không phải xác suất lên TOP", async () => {
    await t.db.tq("tn_taki", "UPDATE opportunities SET score = 0.99 WHERE id = 'opp_zalo_spa'");
    const r = await lan.get("/api/v1/opportunities?site_id=site_academy");
    const d = data(r);
    const o = d.items.find((x: { id: string }) => x.id === "opp_zalo_spa");
    expect(o.missing).toEqual(expect.arrayContaining(["evidence", "demand"]));
    expect(o.confidence).toBe("low");
    expect(o.confidence_label).toContain("cần review");
    expect(o.needs_review).toBe(true);
    expect(o.score).toBeCloseTo((0.7 * 0.3 + 0.5 * 0.2 + 0.6 * 0.1) / 0.6, 3);
    expect(o.stored_score).toBe(0.99);
    expect(o.score_drift).toBe(true);
    expect(o.score_kind).toBe("internal_priority");
    expect(o.contributions.find((c: { factor: string }) => c.factor === "evidence").value).toBeNull();
    expect(Object.keys(o)).not.toContain("probability");
    for (const m of r.body.matchAll(/(.{0,12})xác suất lên/g)) expect(m[1]).toMatch(/không (phải|là) $/);
    expect(o.keep_low_volume_buy_intent).toBe(true);
  });

  it("chấp nhận tạo work item có owner + acceptance; bỏ qua bắt buộc lý do; mở theo ?id", async () => {
    const o = data(await lan.get("/api/v1/opportunities/opp_orphan"));
    const noOwner = await lan.patch("/api/v1/opportunities/opp_orphan", { expected_version: o.version, action: "accept", work_item: { role: "writer", estimate_hours: 1, acceptance: "Có 3 link ngữ cảnh" } }, idem());
    expect(noOwner.statusCode).toBe(422);
    const acc = await lan.patch("/api/v1/opportunities/opp_orphan", { expected_version: o.version, action: "accept", work_item: { role: "writer", estimate_hours: 1, owner_user_id: "usr_nam", acceptance: "Có ít nhất 3 link ngữ cảnh trỏ tới trang", due_date: "2026-12-12" } }, idem());
    expect(acc.statusCode).toBe(200);
    const wid = data(acc).created_work_item_id;
    const wi = await t.db.tq<{ opportunity_id: string; owner_user_id: string; acceptance: string; state: string }>("tn_taki", "SELECT opportunity_id, owner_user_id, acceptance, state FROM work_items WHERE id = $1", [wid]);
    expect(wi[0]).toMatchObject({ opportunity_id: "opp_orphan", owner_user_id: "usr_nam", state: "planned" });
    const o2 = data(await lan.get("/api/v1/opportunities/opp_cannibal_chot"));
    const noReason = await lan.patch("/api/v1/opportunities/opp_cannibal_chot", { expected_version: o2.version, action: "reject" }, idem());
    expect(noReason.statusCode).toBe(422);
    const rej = await lan.patch("/api/v1/opportunities/opp_cannibal_chot", { expected_version: o2.version, action: "reject", reason: "Hai bài phục vụ hai nhu cầu khác nhau, giữ nguyên" }, idem());
    expect(rej.statusCode).toBe(200);
    expect(data(rej).status).toBe("rejected");
    expect(data(rej).decision_reason).toContain("giữ nguyên");
    const reopen = await lan.patch("/api/v1/opportunities/opp_cannibal_chot", { expected_version: data(rej).version, action: "reopen", reason: "Có dữ liệu GSC mới" }, idem());
    expect(data(reopen).status).toBe("open");
    const o3 = data(await lan.get("/api/v1/opportunities/opp_en_hreflang"));
    const linked = await lan.patch("/api/v1/opportunities/opp_en_hreflang", { expected_version: o3.version, action: "reject", reason: "Bản tiếng Anh sắp gỡ" }, idem());
    expect(linked.statusCode).toBe(409);
    expect(problem(linked).safe_context.work_item_ids).toContain("wi_hreflang");
    const viewer = await t.login("linh@example.com");
    expect((await viewer.patch("/api/v1/opportunities/opp_ctr_crm", { expected_version: 1, action: "rescore" }, idem())).statusCode).toBe(403);
  });
});

describe("S13 lộ trình", () => {
  it("T044: thêm phụ thuộc tạo vòng lặp bị chặn và chỉ rõ đường vòng", async () => {
    const r = await lan.post("/api/v1/work-dependencies", { from_id: "wi_expert_minhtri", to_id: "wi_price_confirm" }, idem());
    expect(r.statusCode).toBe(422);
    const p = problem(r);
    expect(p.code).toBe("DAG_CYCLE");
    expect(p.safe_context.cycle[0]).toBe(p.safe_context.cycle.at(-1));
    expect(new Set(p.safe_context.cycle)).toEqual(new Set(["wi_price_confirm", "wi_refresh_minhtri", "wi_expert_minhtri"]));
    expect(p.detail).toContain("→");
    const self = await lan.post("/api/v1/work-dependencies", { from_id: "wi_lcp", to_id: "wi_lcp" }, idem());
    expect(problem(self).code).toBe("DAG_CYCLE");
    const n = await t.db.tq<{ n: number }>("tn_taki", "SELECT count(*)::int AS n FROM work_dependencies WHERE from_id = 'wi_expert_minhtri'");
    expect(n[0].n).toBe(0);
    const sim = data(await lan.post("/api/v1/roadmaps/simulate", { add_edges: [{ from_id: "wi_expert_minhtri", to_id: "wi_price_confirm" }] }));
    expect(sim.ok).toBe(false);
    expect(sim.cycle.length).toBe(4);
  });

  it("board có phụ thuộc, năng lực theo capacity_plans tháng 2026-11, WIP; mô phỏng trả thứ tự topo", async () => {
    const d = data(await lan.get("/api/v1/work-items"));
    expect(d.capacity.month).toBe("2026-11");
    const writer = d.capacity.rows.find((x: { role: string }) => x.role === "writer");
    expect(writer.capacity_hours).toBe(120);
    expect(d.capacity.rows.find((x: { role: string }) => x.role === "strategist").status).toBe("unknown");
    const refresh = d.items.find((x: { id: string }) => x.id === "wi_refresh_minhtri");
    expect(refresh.can_start).toBe(false);
    expect(d.schedule_conflicts.some((c: { to_id: string }) => c.to_id === "wi_write_ai_agent")).toBe(true);
    expect(d.baseline.name).toBeTruthy();
    const sim = data(await lan.post("/api/v1/roadmaps/simulate", { overrides: [{ id: "wi_refresh_minhtri", estimate_hours: 200 }] }));
    const ord = sim.order.map((x: { id: string }) => x.id);
    expect(ord.indexOf("wi_price_confirm")).toBeLessThan(ord.indexOf("wi_refresh_minhtri"));
    expect(ord.indexOf("wi_refresh_minhtri")).toBeLessThan(ord.indexOf("wi_expert_minhtri"));
    expect(sim.capacity.rows.find((x: { role: string }) => x.role === "writer").status).toBe("over");
  });

  it("đổi hạn ảnh hưởng công việc sau phải xem trước rồi xác nhận; bắt đầu khi phụ thuộc chưa xong bị chặn", async () => {
    const w = (await t.db.tq<{ version: number }>("tn_taki", "SELECT version FROM work_items WHERE id = 'wi_price_confirm'"))[0];
    const sim = data(await lan.post("/api/v1/roadmaps/simulate", { overrides: [{ id: "wi_price_confirm", due_date: "2026-12-10" }] }));
    expect(sim.impacted.map((x: { to_id: string }) => x.to_id)).toContain("wi_refresh_minhtri");
    const blocked = await lan.patch("/api/v1/work-items/wi_price_confirm", { expected_version: w.version, due_date: "2026-12-10" }, idem());
    expect(blocked.statusCode).toBe(409);
    expect(problem(blocked).safe_context.impacted[0].id).toBe("wi_refresh_minhtri");
    const ok = await lan.patch("/api/v1/work-items/wi_price_confirm", { expected_version: w.version, due_date: "2026-12-10", accept_impact: true }, idem());
    expect(ok.statusCode).toBe(200);
    const r = (await t.db.tq<{ version: number }>("tn_taki", "SELECT version FROM work_items WHERE id = 'wi_refresh_minhtri'"))[0];
    const start = await lan.patch("/api/v1/work-items/wi_refresh_minhtri", { expected_version: r.version, state: "in_progress" }, idem());
    expect(start.statusCode).toBe(409);
    expect(problem(start).safe_context.blocking[0].id).toBe("wi_price_confirm");
    const stale = await lan.patch("/api/v1/work-items/wi_refresh_minhtri", { expected_version: r.version + 5, priority: 1 }, idem());
    expect(problem(stale).code).toBe("VERSION_CONFLICT");
  });
});
