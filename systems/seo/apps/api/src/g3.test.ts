/**
 * Test nhóm G3 (content factory + xuất bản): patch theo block, autosave xung đột, revision bất biến,
 * cổng chất lượng có blocker, approval mất hiệu lực khi sửa, media (magic bytes, URL ký có hạn, cách ly tenant),
 * lịch theo DST, luồng nội dung đã duyệt → changeset → preflight → duyệt → thực thi → published_verified,
 * preflight chặn ảnh chưa có quyền, brief thiếu giá trị riêng/nguồn, suy giảm có kỳ thiếu ngày.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { createTestApp, idem, type TestApp } from "./testkit";
import { loadConfig } from "./config";

let t: TestApp;
const created: string[] = [];

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  for (const f of created) await rm(f, { force: true });
  await t.close();
});

const data = (r: { body: string }) => JSON.parse(r.body).data;
const problem = (r: { body: string }) => JSON.parse(r.body);

describe("S15 trình biên tập: patch theo block và revision", () => {
  it("chấp nhận một patch chỉ đổi đúng block đó; patch khác thành stale và không áp mù", async () => {
    const nam = await t.login("nam@example.com");
    const before = data(await nam.get("/api/v1/content/cnt_ai_agent"));
    expect(before.revision.id).toBe("rev_ai_3");
    const oldBlocks = before.revision.body.blocks as { id: string; text: string; claim_ids?: string[] }[];
    const r = await nam.post("/api/v1/content-patches/pt_ai_b5/accept", {}, idem());
    expect(r.statusCode).toBe(200);
    const out = data(r);
    expect(out.revision_no).toBe(4);
    const after = data(await nam.get("/api/v1/content/cnt_ai_agent"));
    expect(after.revision.id).toBe(out.revision_id);
    expect(after.revision.source).toBe("ai_patch");
    const newBlocks = after.revision.body.blocks as typeof oldBlocks;
    expect(newBlocks.map((b) => b.id)).toEqual(oldBlocks.map((b) => b.id));
    for (const b of newBlocks) {
      const o = oldBlocks.find((x) => x.id === b.id)!;
      if (b.id === "b5") expect(b.text).not.toBe(o.text);
      else expect(b).toEqual(o);
    }
    // Tác giả thật giữ nguyên
    expect(after.content.author_display).toBe("Vũ Đức Nam");
    // Patch b6 dựa trên rev_ai_3 → stale; chấp nhận mù bị từ chối
    expect(after.patches.find((p: any) => p.id === "pt_ai_b6").status).toBe("stale");
    const stale = await nam.post("/api/v1/content-patches/pt_ai_b6/accept", {}, idem());
    expect(stale.statusCode).toBe(409);
    // Áp lại trên bản mới khi đoạn gốc không đổi → patch mới, chấp nhận được, chỉ đổi b6
    const rb = await nam.post("/api/v1/content-patches/pt_ai_b6/rebase", {}, idem());
    expect(rb.statusCode).toBe(201);
    const ok = await nam.post(`/api/v1/content-patches/${data(rb).id}/accept`, {}, idem());
    expect(ok.statusCode).toBe(200);
    const final = data(await nam.get("/api/v1/content/cnt_ai_agent"));
    expect(final.revision.revision_no).toBe(5);
    const b5 = final.revision.body.blocks.find((b: any) => b.id === "b5");
    expect(b5.text).toBe(newBlocks.find((b) => b.id === "b5")!.text);
  });

  it("autosave với base cũ → 409 VERSION_CONFLICT kèm bản hiện tại, không ghi đè", async () => {
    const nam = await t.login("nam@example.com");
    const cur = data(await nam.get("/api/v1/content/cnt_ai_agent"));
    const body = { blocks: cur.revision.body.blocks.map((b: any) => (b.id === "b2" ? { ...b, text: `${b.text} Thêm một câu.` } : b)) };
    const r = await nam.post("/api/v1/content/cnt_ai_agent/revisions", { base_revision_id: "rev_ai_3", body, source: "autosave" }, idem());
    expect(r.statusCode).toBe(409);
    const pd = problem(r);
    expect(pd.code).toBe("VERSION_CONFLICT");
    expect(pd.safe_context.current_revision_id).toBe(cur.revision.id);
    expect(pd.safe_context.current_body.blocks.length).toBeGreaterThan(0);
    const after = data(await nam.get("/api/v1/content/cnt_ai_agent"));
    expect(after.revision.id).toBe(cur.revision.id);
    // Lưu đúng base → revision mới; cùng nội dung lần nữa → không tạo revision thừa
    const ok = await nam.post("/api/v1/content/cnt_ai_agent/revisions", { base_revision_id: cur.revision.id, body, source: "autosave" }, idem());
    expect(ok.statusCode).toBe(201);
    const same = await nam.post("/api/v1/content/cnt_ai_agent/revisions", { base_revision_id: data(ok).revision_id, body, source: "autosave" }, idem());
    expect(same.statusCode).toBe(200);
    expect(data(same).unchanged).toBe(true);
  });

  it("hoàn tác bằng revision mới (restore); lịch sử không bị sửa", async () => {
    const nam = await t.login("nam@example.com");
    const cur = data(await nam.get("/api/v1/content/cnt_ai_agent"));
    const n = cur.revisions.length;
    const r = await nam.post("/api/v1/content/cnt_ai_agent/restore", { revision_id: "rev_ai_3", base_revision_id: cur.revision.id }, idem());
    expect(r.statusCode).toBe(201);
    const after = data(await nam.get("/api/v1/content/cnt_ai_agent"));
    expect(after.revisions.length).toBe(n + 1);
    expect(after.revision.source).toBe("restore");
    const orig = data(await nam.get("/api/v1/content/cnt_ai_agent/revisions/rev_ai_3"));
    expect(after.revision.body_hash).toBe(orig.revision.body_hash);
  });

  it("content_revisions bất biến với runtime role", async () => {
    await expect(t.db.tq("tn_taki", "UPDATE content_revisions SET title = 'sửa lén' WHERE id = 'rev_ai_3'")).rejects.toThrow();
    await expect(t.db.tq("tn_taki", "DELETE FROM content_revisions WHERE id = 'rev_ai_1'")).rejects.toThrow();
  });

  it("writer không chạy agent; tenant khác không đọc được nội dung", async () => {
    const nam = await t.login("nam@example.com");
    const r = await nam.post("/api/v1/agent-runs", { agent_code: "A07", mission: "Viết lại đoạn b2" }, idem());
    expect(r.statusCode).toBe(403);
    const beta = await t.login("thanh@example.com");
    const x = await beta.get("/api/v1/content/cnt_ai_agent");
    expect(x.statusCode).toBe(404);
    expect(x.body).not.toContain("Lựa chọn AI Agent");
  });

  it("Viết lại đoạn: A07 → patch có citation tới chunk công khai", async () => {
    const lan = await t.login("lan@example.com");
    const cur = data(await lan.get("/api/v1/content/cnt_ai_agent"));
    const block = cur.revision.body.blocks.find((b: any) => b.id === "b2");
    const run = await lan.post("/api/v1/agent-runs", { agent_code: "A07", mission: "Viết lại đoạn b2 của cnt_ai_agent", facts: { block: { id: "b2", text: block.text }, content_id: "cnt_ai_agent" }, terms: "ai agent duyệt sales" }, idem());
    expect(run.statusCode).toBe(202);
    await t.drain();
    const p = await lan.post("/api/v1/content-patches", { content_id: "cnt_ai_agent", block_id: "b2", base_revision_id: cur.revision.id, agent_run_id: data(run).run_id }, idem());
    expect(p.statusCode).toBe(201);
    const cites = data(p).citations as { chunk_id: string; document_id: string }[];
    expect(cites.length).toBeGreaterThan(0);
    const docs = await t.db.tq<{ rights: string }>("tn_taki", "SELECT d.rights FROM source_chunks c JOIN source_documents d ON d.id = c.document_id WHERE c.id = ANY($1)", [cites.map((c) => c.chunk_id)]);
    expect(docs.every((d) => d.rights === "public")).toBe(true);
    // Citation tới tài liệu nội bộ bị từ chối
    const bad = await lan.post("/api/v1/content-patches", { content_id: "cnt_ai_agent", block_id: "b2", base_revision_id: cur.revision.id, after_text: "Giá chương trình là 12 triệu.", rationale: "Thêm giá", citations: [{ chunk_id: "chk_price_a" }] }, idem());
    expect(bad.statusCode).toBe(422);
  });
});

describe("S16 kiểm duyệt", () => {
  it("bài có blocker (claim thiếu/thu hồi bằng chứng) không duyệt được dù có điểm", async () => {
    const lan = await t.login("lan@example.com");
    const run = await lan.post("/api/v1/reviews/cnt_seo_ai_search/checks", {}, idem());
    expect(run.statusCode).toBe(200);
    expect(data(run).blocked).toBe(true);
    expect(data(run).score).toBeGreaterThan(0);
    const v = data(await lan.get("/api/v1/reviews/cnt_seo_ai_search"));
    expect(v.checks.blocked).toBe(true);
    expect(v.stages.find((s: any) => s.stage === "factual").can_approve).toBe(false);
    const r = await lan.post("/api/v1/reviews/cnt_seo_ai_search/decisions", { stage: "factual", decision: "approve", expected_revision_id: v.revision.id, expected_body_hash: v.revision.body_hash }, idem());
    expect(r.statusCode).toBe(422);
    expect(problem(r).code).toBe("HARD_BLOCKER");
  });

  it("brand gate: hứa TOP/cam kết thu nhập là blocker; câu phủ định không bị bắt nhầm", async () => {
    const { brandViolations } = await import("./routes/modules/g3-shared");
    expect(brandViolations("Khoá học cam kết thu nhập 50 triệu mỗi tháng").length).toBeGreaterThan(0);
    expect(brandViolations("Chúng tôi đảm bảo lên top Google sau 30 ngày").length).toBeGreaterThan(0);
    expect(brandViolations("Không có thủ thuật bắt buộc nào bảo đảm xuất hiện trong câu trả lời AI.")).toEqual([]);
  });
});

describe("S17 media", () => {
  const PNG_1x1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  let uploaded = "";

  it("tệp sai magic bytes bị từ chối và ghi scan_status rejected; ảnh PNG hợp lệ có checksum và lưu theo tenant", async () => {
    const nam = await t.login("nam@example.com");
    const fake = Buffer.from("<script>alert(1)</script> không phải ảnh").toString("base64");
    const bad = await nam.post("/api/v1/assets/uploads", { filename: "anh-gia.png", mime_type: "image/png", data_base64: fake }, idem());
    expect(bad.statusCode).toBe(422);
    const rid = problem(bad).safe_context.asset_id;
    const row = (await t.db.tq<{ scan_status: string }>("tn_taki", "SELECT scan_status FROM assets WHERE id = $1", [rid]))[0];
    expect(row.scan_status).toBe("rejected");
    const svg = await nam.post("/api/v1/assets/uploads", { filename: "x.svg", mime_type: "image/svg+xml", data_base64: Buffer.from("<svg/>").toString("base64") }, idem());
    expect(svg.statusCode).toBe(422);
    const ok = await nam.post("/api/v1/assets/uploads", { filename: "diem-anh.png", mime_type: "image/png", data_base64: PNG_1x1, alt_text: "Một điểm ảnh minh hoạ" }, idem());
    expect(ok.statusCode).toBe(201);
    const a = data(ok).asset;
    uploaded = a.id;
    expect(a.checksum).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(a.width).toBe(1);
    expect(a.rights_status).toBe("pending");
    expect(a.storage_ref).toBe(`obj://tn_taki/assets/${a.id}.png`);
    const file = join(loadConfig({ APP_MODE: "demo" } as NodeJS.ProcessEnv).objectStoreDir, "tn_taki", "assets", `${a.id}.png`);
    created.push(file);
    expect(existsSync(file)).toBe(true);
    // Quyền: license rõ ràng → cleared; sửa với version cũ → VERSION_CONFLICT
    const rights = await nam.patch(`/api/v1/assets/${a.id}/rights`, { expected_version: 1, license_type: "owned" }, idem());
    expect(data(rights).rights_status).toBe("cleared");
    const stale = await nam.patch(`/api/v1/assets/${a.id}/rights`, { expected_version: 1, license_type: "unknown" }, idem());
    expect(stale.statusCode).toBe(409);
    const stuffed = await nam.patch(`/api/v1/assets/${a.id}/alt`, { expected_version: 2, alt_text: "ai agent ai agent ai agent doanh nghiệp", decorative: false }, idem());
    expect(stuffed.statusCode).toBe(422);
    const deco = await nam.patch(`/api/v1/assets/${a.id}/alt`, { expected_version: 2, alt_text: "", decorative: true }, idem());
    expect(deco.statusCode).toBe(200);
  });

  it("URL tải ký HMAC: hết hạn → 403; URL của tenant khác không dùng được", async () => {
    const lan = await t.login("lan@example.com");
    const s = data(await lan.get(`/api/v1/assets/${uploaded}/signed-url`));
    expect(s.url).toContain("sig=");
    const raw = await lan.get(s.url);
    expect(raw.statusCode).toBe(200);
    expect(raw.headers["content-type"]).toContain("image/png");
    const fx = data(await lan.get("/api/v1/assets/ast_so_do_quy_trinh/signed-url"));
    const fxRaw = await lan.get(fx.url);
    expect(fxRaw.statusCode).toBe(200);
    expect(fxRaw.headers["content-type"]).toContain("image/svg+xml");
    const tampered = await lan.get(s.url.replace(/sig=[^&]+/, "sig=abc"));
    expect(tampered.statusCode).toBe(403);
    const beta = await t.login("thanh@example.com");
    const other = await beta.get(s.url);
    expect(other.statusCode).toBe(403);
    expect(other.body).not.toContain("diem-anh");
    t.clock.advance(11);
    const expired = await lan.get(s.url);
    expect(expired.statusCode).toBe(403);
    expect(problem(expired).safe_context.expired).toBe(true);
    const fresh = data(await lan.get(`/api/v1/assets/${uploaded}/signed-url`));
    expect((await lan.get(fresh.url)).statusCode).toBe(200);
  });
});

describe("S18 lịch theo timezone", () => {
  it("giờ trùng do DST phải chọn rõ UTC; giờ không tồn tại bị từ chối; bài chưa duyệt chỉ là lịch dự kiến", async () => {
    const thu = await t.login("thu@example.com");
    const amb = await thu.post("/api/v1/schedules", { content_id: "cnt_case_study", local_datetime: "2027-11-07T01:30", timezone: "America/New_York" }, idem());
    expect(amb.statusCode).toBe(422);
    const pd = problem(amb);
    expect(pd.safe_context.issue).toBe("ambiguous");
    expect(pd.safe_context.candidates).toHaveLength(2);
    const non = await thu.post("/api/v1/schedules", { content_id: "cnt_case_study", local_datetime: "2027-03-14T02:30", timezone: "America/New_York" }, idem());
    expect(non.statusCode).toBe(422);
    expect(problem(non).safe_context.issue).toBe("nonexistent");
    const ok = await thu.post("/api/v1/schedules", { content_id: "cnt_case_study", local_datetime: "2027-11-07T01:30", timezone: "America/New_York", utc_choice: pd.safe_context.candidates[1] }, idem());
    expect(ok.statusCode).toBe(201);
    expect(data(ok).state).toBe("planned");
    expect(data(ok).utc_at).toBe(pd.safe_context.candidates[1]);
    const commit = await thu.post(`/api/v1/schedules/${data(ok).id}/commit`, { expected_version: 1 }, idem());
    expect(commit.statusCode).toBe(422);
    expect(problem(commit).code).toBe("HARD_BLOCKER");
    const cancel = await thu.post(`/api/v1/schedules/${data(ok).id}/cancel`, { expected_version: 1, reason: "Đổi kế hoạch biên tập" }, idem());
    expect(cancel.statusCode).toBe(200);
    const audit = await t.db.tq("tn_taki", "SELECT 1 FROM audit_events WHERE action = 'schedule.cancel' AND object_id = $1", [data(ok).id]);
    expect(audit.length).toBe(1);
  });
});

describe("S14 brief", () => {
  it("brief thiếu nguồn không được duyệt (T045)", async () => {
    const lan = await t.login("lan@example.com");
    const b = data(await lan.get("/api/v1/briefs/br_seo_ai"));
    expect(b.readiness.ok).toBe(false);
    const r = await lan.post("/api/v1/briefs/br_seo_ai/approval", { decision: "approve", expected_version: b.brief.version }, idem());
    expect(r.statusCode).toBe(422);
    expect(problem(r).code).toBe("HARD_BLOCKER");
  });

  it("điền sẵn form brief từ chủ đề (S10 mở /briefs?topic_id=...); tenant khác không đọc được", async () => {
    const topic = (await t.db.tq<{ id: string; name: string }>("tn_taki", "SELECT id, name FROM topics WHERE project_id = 'prj_academy' ORDER BY id LIMIT 1"))[0];
    if (!topic) return;
    const thu = await t.login("thu@example.com");
    const r = await thu.get(`/api/v1/briefs/prefill?topic_id=${topic.id}`);
    expect(r.statusCode).toBe(200);
    expect(data(r).title).toBe(topic.name);
    const beta = await t.login("thanh@example.com");
    expect((await beta.get(`/api/v1/briefs/prefill?topic_id=${topic.id}`)).statusCode).toBe(404);
  });

  it("tạo brief → mỗi lần lưu có revision bất biến → người viết không tự duyệt → duyệt lưu approved_hash", async () => {
    const thu = await t.login("thu@example.com");
    const c = await thu.post("/api/v1/briefs", { site_id: "site_academy", title: "Chọn CRM theo quy trình bán hàng", intent: "commercial" }, idem());
    expect(c.statusCode).toBe(201);
    const id = data(c).id;
    const sub = await thu.post(`/api/v1/briefs/${id}/submit`, { expected_version: 1 }, idem());
    expect(sub.statusCode).toBe(422);
    expect(problem(sub).code).toBe("HARD_BLOCKER");
    const rev = await thu.post(`/api/v1/briefs/${id}/revisions`, {
      expected_version: 1, audience: "Chủ doanh nghiệp SME có đội sales 5-20 người", questions: ["Nên chọn CRM theo tiêu chí nào?"],
      outline: [{ heading: "Bắt đầu từ quy trình bán hàng", reason: "Đúng ý định so sánh" }, { heading: "Định nghĩa lead đủ chuẩn", reason: "Giá trị riêng" }],
      unique_value: "Mẫu định nghĩa lead đủ chuẩn do đội tư vấn dùng thật, kèm ví dụ phễu 4 giai đoạn",
      evidence_refs: [{ snapshot_id: "doc_expert_qa", locator: "câu 4" }], cta: "Tải mẫu định nghĩa lead", acceptance: ["Có ví dụ phễu thật"]
    }, idem());
    expect(rev.statusCode).toBe(200);
    expect(data(rev).revision).toBe(2);
    const conflict = await thu.post(`/api/v1/briefs/${id}/revisions`, { expected_version: 1, title: "Tên khác hẳn" }, idem());
    expect(conflict.statusCode).toBe(409);
    expect(problem(conflict).code).toBe("VERSION_CONFLICT");
    expect((await thu.post(`/api/v1/briefs/${id}/submit`, { expected_version: 2 }, idem())).statusCode).toBe(200);
    const self = await thu.post(`/api/v1/briefs/${id}/approval`, { decision: "approve", expected_version: 3 }, idem());
    expect(self.statusCode).toBe(403);
    expect(problem(self).code).toBe("SELF_APPROVAL_FORBIDDEN");
    const lan = await t.login("lan@example.com");
    const ap = await lan.post(`/api/v1/briefs/${id}/approval`, { decision: "approve", expected_version: 3 }, idem());
    expect(ap.statusCode).toBe(200);
    const revs = await t.db.tq<{ hash: string }>("tn_taki", "SELECT hash FROM brief_revisions WHERE brief_id = $1 ORDER BY revision DESC", [id]);
    expect(revs).toHaveLength(2);
    expect(data(ap).approved_hash).toBe(revs[0].hash);
    await expect(t.db.tq("tn_taki", "UPDATE brief_revisions SET hash = 'x' WHERE brief_id = $1", [id])).rejects.toThrow();
    // Sửa sau duyệt → revision mới, quay về nháp
    const after = await thu.post(`/api/v1/briefs/${id}/revisions`, { expected_version: 4, intent: "informational" }, idem());
    expect(data(after).status).toBe("draft");
    expect(data(after).reapproval_required).toBe(true);
  });
});

describe("luồng nội dung đã duyệt → xuất bản đã xác minh", () => {
  let cid = "";
  it("tạo từ brief đã duyệt → viết → gửi duyệt → sửa sau duyệt làm approval mất hiệu lực → duyệt lại đủ giai đoạn", async () => {
    const thu = await t.login("thu@example.com");
    const c = await thu.post("/api/v1/briefs/br_ai_agent/content", { slug: "chon-ai-agent-cho-doi-sales-nho", title: "Chọn AI Agent cho đội sales nhỏ", author_user_id: "usr_nam" }, idem());
    expect(c.statusCode).toBe(201);
    cid = data(c).id;
    const draftBrief = await thu.post("/api/v1/briefs/br_kpi/content", { slug: "kpi-moi" }, idem());
    expect(draftBrief.statusCode).toBe(409);
    const nam = await t.login("nam@example.com");
    const v = data(await nam.get(`/api/v1/content/${cid}`));
    expect(v.content.author_display).toBe("Vũ Đức Nam");
    const texts: Record<string, string> = {
      b2: "Đội sales dưới mười người thường mất nhiều giờ cho việc soạn tin chăm sóc lặp lại mỗi tuần.",
      b4: "Hãy liệt kê việc lặp lại, nơi chứa dữ liệu đầu vào, người duyệt kết quả và rủi ro khi gửi sai.",
      b6: "Một cửa hàng thiết bị văn phòng giao cho agent soạn nháp phản hồi, trưởng nhóm duyệt từng tin.",
      b8: "Ghi lại thời gian xử lý trước và sau hai tuần để quyết định có mở rộng hay không."
    };
    const body = { blocks: v.revision.body.blocks.map((b: any) => (texts[b.id] ? { ...b, text: texts[b.id] } : b)) };
    const w = await nam.post(`/api/v1/content/${cid}/revisions`, { base_revision_id: v.revision.id, body, meta_description: "Bốn câu hỏi giúp đội sales nhỏ chọn AI Agent theo quy trình thật." }, idem());
    expect(w.statusCode).toBe(201);
    const sub = await nam.post(`/api/v1/content/${cid}/submit`, { expected_version: data(w).version }, idem());
    expect(sub.statusCode).toBe(200);
    expect(data(sub).state).toBe("factual_review");

    const lan = await t.login("lan@example.com");
    const chk = await lan.post(`/api/v1/reviews/${cid}/checks`, {}, idem());
    expect(data(chk).blocked).toBe(false);
    let rv = data(await lan.get(`/api/v1/reviews/${cid}`));
    expect(rv.stages.map((s: any) => s.stage)).toEqual(["factual", "editorial", "expert", "final"]);
    const selfReview = await nam.post(`/api/v1/reviews/${cid}/decisions`, { stage: "factual", decision: "approve", expected_revision_id: rv.revision.id, expected_body_hash: rv.revision.body_hash }, idem());
    expect(selfReview.statusCode).toBe(403);
    const f1 = await lan.post(`/api/v1/reviews/${cid}/decisions`, { stage: "factual", decision: "approve", expected_revision_id: rv.revision.id, expected_body_hash: rv.revision.body_hash }, idem());
    expect(f1.statusCode).toBe(200);
    expect(data(f1).state).toBe("editorial_review");

    // Sửa sau khi đã duyệt factual → approval cũ mất hiệu lực (T053)
    const cur = data(await nam.get(`/api/v1/content/${cid}`));
    const body2 = { blocks: cur.revision.body.blocks.map((b: any) => (b.id === "b8" ? { ...b, text: `${b.text} Ghi rõ người chịu trách nhiệm đo.` } : b)) };
    const w2 = await nam.post(`/api/v1/content/${cid}/revisions`, { base_revision_id: cur.revision.id, body: body2 }, idem());
    expect(w2.statusCode).toBe(201);
    expect(data(w2).invalidated_approvals).toBe(1);
    rv = data(await lan.get(`/api/v1/reviews/${cid}`));
    expect(rv.stages.find((s: any) => s.stage === "factual").approved).toBe(false);
    expect(rv.approvals.find((a: any) => a.stage === "factual").state).toBe("invalidated");
    const oldHash = await lan.post(`/api/v1/reviews/${cid}/decisions`, { stage: "editorial", decision: "approve", expected_revision_id: cur.revision.id, expected_body_hash: cur.revision.body_hash }, idem());
    expect(oldHash.statusCode).toBe(409);
    expect(problem(oldHash).code).toBe("APPROVAL_INVALID");

    await lan.post(`/api/v1/reviews/${cid}/checks`, {}, idem());
    const dec = (who: Awaited<ReturnType<TestApp["login"]>>, stage: string) => who.post(`/api/v1/reviews/${cid}/decisions`, { stage, decision: "approve", expected_revision_id: rv.revision.id, expected_body_hash: rv.revision.body_hash }, idem());
    const early = await dec(lan, "final");
    expect(early.statusCode).toBe(409);
    expect((await dec(lan, "factual")).statusCode).toBe(200);
    expect((await dec(lan, "editorial")).statusCode).toBe(200);
    const hoa = await t.login("hoa@example.com");
    expect((await dec(lan, "expert")).statusCode).toBe(403);
    expect((await dec(hoa, "expert")).statusCode).toBe(200);
    const fin = await dec(lan, "final");
    expect(fin.statusCode).toBe(200);
    expect(data(fin).state).toBe("approved");
  });

  it("tạo changeset từ nội dung đã duyệt → preflight → duyệt theo hash → thực thi (202) → published_verified", async () => {
    const thu = await t.login("thu@example.com");
    const cands = data(await thu.get("/api/v1/publishing/candidates")) as any[];
    const cand = cands.find((c) => c.content_id === cid);
    expect(cand.operation).toBe("content.create");
    expect(Object.keys(cand.changeset.after_payload).sort()).toEqual(["author", "body_hash", "slug", "status", "title"]);
    const cr = await thu.post("/api/v1/changesets", cand.changeset, idem());
    expect(cr.statusCode).toBe(201);
    const cs = data(cr);
    const pf = await thu.post(`/api/v1/changesets/${cs.id}/preflight`, {}, idem());
    expect(pf.statusCode).toBe(200);
    expect(data(pf).blocked).toBe(false);
    const lan = await t.login("lan@example.com");
    const view = data(await lan.get(`/api/v1/changesets/${cs.id}`));
    const ap = await lan.post("/api/v1/approvals", { changeset_id: cs.id, decision: "approve", expected_payload_hash: view.payload_hash, expected_version: view.version }, idem());
    expect(ap.statusCode).toBe(200);
    expect(data(ap).status).toBe("approved");
    const tuan = await t.login("tuan@example.com");
    const ex = await tuan.post("/api/v1/commands", { changeset_id: cs.id }, idem());
    expect(ex.statusCode).toBe(202);
    await t.drain();
    let st = (await t.db.tq<{ state: string }>("tn_taki", "SELECT state FROM content_items WHERE id = $1", [cid]))[0];
    expect(st.state).not.toBe("published_verified");
    t.clock.advance(1);
    await t.drain();
    st = (await t.db.tq<{ state: string }>("tn_taki", "SELECT state FROM content_items WHERE id = $1", [cid]))[0];
    expect(st.state).toBe("published_verified");
    const v2 = data(await lan.get(`/api/v1/changesets/${cs.id}`));
    expect(v2.commands[0].verification.state).toBe("published_verified");
    const ctxv = data(await lan.get(`/api/v1/publishing/${cs.id}/context`));
    expect(ctxv.restore.available).toBe(false);
    const list = data(await lan.get("/api/v1/publishing")).items as any[];
    expect(list.find((x) => x.id === cs.id).verification_state).toBe("published_verified");
  });

  it("preflight chặn khi ảnh trong bài chưa có quyền (license hết hạn)", async () => {
    const thu = await t.login("thu@example.com");
    const item = (await t.db.tq<{ current_revision_id: string }>("tn_taki", "SELECT current_revision_id FROM content_items WHERE id = 'cnt_ai_agent'"))[0];
    const rev = (await t.db.tq<{ body_hash: string; title: string; slug: string }>("tn_taki", "SELECT body_hash, title, slug FROM content_revisions WHERE id = $1", [item.current_revision_id]))[0];
    const cr = await thu.post("/api/v1/changesets", { site_id: "site_academy", operation: "content.create", title: "Đăng bài có ảnh hết hạn", target_ids: ["cnt_ai_agent"], scope_urls: ["https://demo.taki.vn/blog/lua-chon-ai-agent-phu-hop/"], content_id: "cnt_ai_agent", content_revision_id: item.current_revision_id, after_payload: { title: rev.title, slug: rev.slug, status: "publish", body_hash: rev.body_hash, author: "Vũ Đức Nam" } }, idem());
    expect(cr.statusCode).toBe(201);
    const pf = await thu.post(`/api/v1/changesets/${data(cr).id}/preflight`, {}, idem());
    const checks = data(pf).checks as { key: string; status: string; detail?: string }[];
    expect(checks.find((c) => c.key === "media_rights")).toMatchObject({ status: "block" });
    expect(checks.find((c) => c.key === "media_rights")!.detail).toContain("ast_doi_sales_hop");
    expect(data(pf).blocked).toBe(true);
    const lan = await t.login("lan@example.com");
    const rv = data(await lan.get("/api/v1/reviews/cnt_ai_agent"));
    expect(rv.live.gates.find((g: any) => g.gate === "media_rights").status).toBe("block");
  });
});

describe("S20 kho nội dung và S21 suy giảm", () => {
  it("kho nội dung: clicks thiếu dữ liệu là null (không phải 0); batch phải xem trước, archived không xoá remote", async () => {
    const lan = await t.login("lan@example.com");
    const r = await lan.get("/api/v1/content?limit=50");
    expect(r.statusCode).toBe(200);
    const items = data(r).items as any[];
    const idea = items.find((i) => i.id === "cnt_idea_zalo");
    expect(idea.clicks).toBeNull();
    expect(idea.clicks_reason_null).toBeTruthy();
    expect(items.find((i) => i.id === "cnt_crm_guide").clicks).toBe(3900);
    const pv = await lan.post("/api/v1/content-batch-previews", { action: "archived", content_ids: ["cnt_en_ai_agent", "cnt_crm_guide"] }, {});
    expect(pv.statusCode).toBe(200);
    const preview = data(pv);
    expect(preview.allowed).toBe(1);
    expect(preview.blocked).toBe(1);
    const stale = await lan.post("/api/v1/content-batch", { action: "archived", content_ids: ["cnt_en_ai_agent", "cnt_crm_guide"], preview_hash: "sha256:cu-qua-roi", reason: "Gộp nội dung trùng" }, idem());
    expect(stale.statusCode).toBe(409);
    const ap = await lan.post("/api/v1/content-batch", { action: "archived", content_ids: ["cnt_en_ai_agent", "cnt_crm_guide"], preview_hash: preview.preview_hash, reason: "Gộp nội dung trùng" }, idem());
    expect(data(ap).status).toBe("partial");
    const posts = await t.db.system.query("SELECT 1 FROM demo_remote_posts WHERE remote_id = '9001'");
    expect(posts.rows).toHaveLength(1);
  });

  it("suy giảm theo trang giữa hai kỳ 28 ngày; mất một ngày dữ liệu → incomplete, không kết luận tụt", async () => {
    const lan = await t.login("lan@example.com");
    const r = data(await lan.get("/api/v1/refresh-candidates?site_id=site_academy"));
    const landing = r.candidates.find((c: any) => c.url === "https://demo.taki.vn/khoa-hoc/minh-tri-kinh-doanh/");
    expect(landing).toBeTruthy();
    expect(landing.clicks).toMatchObject({ current: 3500, previous: 5400 });
    expect(landing.hypotheses.find((h: any) => h.key === "claim_revoked").status).toBe("supported");
    await t.db.tq("tn_taki", "DELETE FROM gsc_facts WHERE site_id = 'site_academy' AND aggregation_type = 'page' AND page = 'https://demo.taki.vn/blog/kpi-okr-cho-sme/' AND date = '2026-11-15'");
    const r2 = data(await lan.get("/api/v1/refresh-candidates?site_id=site_academy"));
    expect(r2.candidates.find((c: any) => c.url === "https://demo.taki.vn/blog/kpi-okr-cho-sme/")).toBeUndefined();
    const inc = r2.incomplete.find((c: any) => c.url === "https://demo.taki.vn/blog/kpi-okr-cho-sme/");
    expect(inc.incomplete).toBe(true);
    expect(inc.clicks.change).toBeNull();
    const deny = await lan.post("/api/v1/refresh-decisions", { site_id: "site_academy", url: "https://demo.taki.vn/blog/kpi-okr-cho-sme/", action: "create_brief", reason: "Clicks giảm mạnh" }, idem());
    expect(deny.statusCode).toBe(409);
    expect(problem(deny).code).toBe("DATA_STALE");
    const brief = await lan.post("/api/v1/refresh-decisions", { site_id: "site_academy", url: "https://demo.taki.vn/khoa-hoc/minh-tri-kinh-doanh/", action: "create_brief", reason: "Claim học lại đã thu hồi, giá đang mâu thuẫn" }, idem());
    expect(brief.statusCode).toBe(201);
    const b = (await t.db.tq<{ status: string; target_url: string; acceptance: string[] }>("tn_taki", "SELECT status, target_url, acceptance FROM briefs WHERE id = $1", [data(brief).result_ref]))[0];
    expect(b.status).toBe("draft");
    expect(b.target_url).toBe("https://demo.taki.vn/khoa-hoc/minh-tri-kinh-doanh/");
    expect(b.acceptance[0]).toContain("Baseline");
  });
});
