/**
 * Test nhóm G1 (lead, nhập CSV, chia lead, SLA, điểm): AC01, AC02, AC03, AC04 (lead dùng chung số), AC05, AC06, AC07, AC24 (chuyển đổi
 * tạo cơ hội thứ hai), AC26 + quyền (sales không thấy lead người khác, đếm không rò rỉ, marketing chỉ thấy lead được chia sẻ/tự nhập).
 * Các test đổi đồng hồ (AC07) đặt cuối file.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { LightMyRequestResponse } from "fastify";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";
import { runSlaTick } from "./routes/modules/g1-routing";

let t: TestApp;
let ma: Agent; // Minh Anh, sales B2B
let hung: Agent; // trưởng nhóm B2B
let hoa: Agent; // trưởng nhóm B2C
let thao: Agent; // sales B2C
let duc: Agent; // sales B2C
let trung: Agent; // GĐ kinh doanh
let nam: Agent; // marketing
let huy: Agent; // quản trị kỹ thuật

const T = "tn_taki";
const M = (k: string) => `mem_${k}`;

function ok(r: LightMyRequestResponse) {
  if (r.statusCode >= 400) throw new Error(`HTTP ${r.statusCode}: ${r.body}`);
  return r.json();
}
async function db<R = any>(sql: string, params: unknown[] = []): Promise<R[]> {
  return t.db.tq(T, sql, params) as Promise<R[]>;
}
async function lead(id: string) {
  return (await db("SELECT * FROM leads WHERE id = $1", [id]))[0];
}
let seq = 0;
function form(over: Record<string, unknown> = {}) {
  seq++;
  return { type: "lead.submitted", submission_id: `wf-g1test-${seq}`, form_id: "dang-ky-khoa-ai", kind: "b2c", full_name: `Khách thử nghiệm ${seq}`, email: `khach.g1.${seq}@mail.example`, phone: `0939 2${String(seq).padStart(2, "0")} ${String(100 + seq).slice(-3)}`, need: "Học AI cho cửa hàng", product_sku: "AI-CDN", utm: { utm_source: "facebook", utm_medium: "paid_social", utm_campaign: "khoa-ai-t11" }, ...over };
}

beforeAll(async () => {
  t = await createTestApp();
  [ma, hung, hoa, thao, duc, trung, nam, huy] = await Promise.all(["minhanh", "hung", "hoa", "thao", "duc", "trung", "nam", "huy"].map((k) => t.login(`${k}@taki.demo`)));
});
afterAll(async () => {
  await t.close();
});

describe("Quyền và danh sách lead (M04, M34)", () => {
  it("sales chỉ thấy lead được giao; tổng và tổng kết chỉ tính bản ghi đọc được (không rò rỉ số lượng)", async () => {
    const r = ok(await ma.get("/api/v1/leads?limit=200"));
    const expected = await db<{ n: number }>("SELECT count(*)::int AS n FROM leads WHERE (owner_id = $1 OR duty_member_id = $1) AND status <> 'merged' AND is_test = false", [M("minhanh")]);
    expect(r.page.total).toBe(expected[0].n);
    expect(r.data.summary.total).toBe(expected[0].n);
    expect(r.data.items.every((i: any) => i.owner?.id === M("minhanh") || i.duty_member?.id === M("minhanh"))).toBe(true);
    const sumStatus = r.data.summary.by_status.reduce((a: number, s: any) => a + s.n, 0);
    expect(sumStatus).toBe(expected[0].n);
    // Tìm lead của người khác (LD-105 của Phương Thảo) trả 0, chi tiết trả 404
    const s = ok(await ma.get(`/api/v1/leads?q=${encodeURIComponent("Lý Thanh Tâm")}`));
    expect(s.page.total).toBe(0);
    expect((await ma.get("/api/v1/leads/lead_105")).statusCode).toBe(404);
  });

  it("tìm không dấu, sắp xếp allowlist và phân trang 50 theo cursor; trưởng nhóm thấy đội mình", async () => {
    const q = ok(await trung.get(`/api/v1/leads?q=${encodeURIComponent("le quang huy")}`));
    expect(q.data.items.map((i: any) => i.code).sort()).toEqual(["LD-140", "LD-141"]);
    const p1 = ok(await trung.get("/api/v1/leads?sort=score&limit=10"));
    expect(p1.data.items).toHaveLength(10);
    const scores = p1.data.items.map((i: any) => i.score).filter((x: any) => x !== null);
    expect([...scores].sort((a, b) => a - b)).toEqual(scores);
    expect(p1.page.next_cursor).toBeTruthy();
    const p2 = ok(await trung.get(`/api/v1/leads?sort=score&limit=10&cursor=${encodeURIComponent(p1.page.next_cursor)}`));
    expect(p2.data.items[0].id).not.toBe(p1.data.items[0].id);
    const def = ok(await trung.get("/api/v1/leads"));
    expect(def.page.limit).toBe(50);
    const h = ok(await hung.get("/api/v1/leads?limit=200"));
    expect(h.data.items.every((i: any) => i.team?.id === "team_b2b" || i.owner?.id === M("hung") || i.duty_member?.id === M("hung"))).toBe(true);
    expect(h.data.items.some((i: any) => i.owner?.id === M("tuan"))).toBe(true);
    // Lọc SLA quá hạn chỉ trả lead quá hạn
    const br = ok(await trung.get("/api/v1/leads?sla=breached"));
    expect(br.data.items.every((i: any) => i.sla.state === "breached")).toBe(true);
  });

  it("marketing không đọc lead không được chia sẻ; thấy lead mình nhập (liên hệ bị che)", async () => {
    expect((await nam.get("/api/v1/leads/lead_105")).statusCode).toBe(404);
    const before = ok(await nam.get("/api/v1/leads"));
    expect(before.data.items.every((i: any) => i.contact_masked)).toBe(true);
    const c = ok(await nam.post("/api/v1/leads", { kind: "b2c", full_name: "Khách gian hàng hội thảo", phone: "0939 555 001", source: "event", need: "Hỏi khoá AI", product_interest: "prd_ai_owner", campaign_id: "cmp_event_2111" }, idem()));
    const after = ok(await nam.get("/api/v1/leads"));
    expect(after.page.total).toBe(before.page.total + 1);
    const d = ok(await nam.get(`/api/v1/leads/${c.data.id}`));
    expect(d.data.contact_masked).toBe(true);
    expect(d.data.phone).not.toContain("555 001");
    expect(d.data.can.edit).toBe(false);
  });

  it("quản trị kỹ thuật không xem nội dung lead", async () => {
    expect((await huy.get("/api/v1/leads")).statusCode).toBe(403);
    expect((await huy.get("/api/v1/leads/lead_103")).statusCode).toBe(404);
  });
});

describe("AC01 Lead từ form gửi lại ba lần", () => {
  it("chỉ một lead, một lịch sử nhận 'created' + các lần 'duplicate_event', trả cùng ID", async () => {
    const body = form();
    const r1 = await t.webhook("lead_form", body, { eventId: "evt-ac01-a" });
    const r2 = await t.webhook("lead_form", body, { eventId: "evt-ac01-b" });
    const r3 = await t.webhook("lead_form", body, { eventId: "evt-ac01-c" });
    expect(r1.statusCode).toBe(201);
    expect(r2.statusCode).toBe(200);
    expect(r3.statusCode).toBe(200);
    const id = r1.json().data.lead_id;
    expect(r2.json().data.lead_id).toBe(id);
    expect(r3.json().data.lead_id).toBe(id);
    expect(r2.json().data.duplicate).toBe(true);
    // Phát lại đúng sự kiện cũ (cùng event_id) cũng trả cùng lead
    const r4 = await t.webhook("lead_form", body, { eventId: "evt-ac01-a" });
    expect(r4.statusCode).toBe(200);
    expect(r4.json().data.lead_id).toBe(id);
    const leads = await db("SELECT id FROM leads WHERE source_system = 'website_form' AND external_id = $1", [body.submission_id]);
    expect(leads).toHaveLength(1);
    const ev = await db<{ outcome: string }>("SELECT outcome FROM lead_events WHERE lead_id = $1", [id]);
    expect(ev.filter((e) => e.outcome === "created")).toHaveLength(1);
    expect(ev.filter((e) => e.outcome === "duplicate_event").length).toBeGreaterThanOrEqual(2);
    const out = await db("SELECT type FROM outbox_events WHERE aggregate_id = $1 AND type = 'LeadCaptured'", [id]);
    expect(out).toHaveLength(1);
    // Lead được chia theo quy tắc B2C, không cho người nghỉ phép (Ngọc Lan)
    const l = await lead(id);
    expect([M("thao"), M("duc")]).toContain(l.owner_id);
    expect(l.campaign_id).toBe("cmp_fb_course_nov");
  });

  it("chữ ký sai bị từ chối; thiếu liên hệ → cần bổ sung, không chia cho sales", async () => {
    const bad = await t.webhook("lead_form", form(), { badSignature: true });
    expect(bad.statusCode).toBe(401);
    const r = await t.webhook("lead_form", form({ phone: "09123", email: undefined }));
    expect(r.statusCode).toBe(201);
    expect(r.json().data.status).toBe("needs_info");
    const l = await lead(r.json().data.lead_id);
    expect(l.owner_id).toBeNull();
    expect(l.queue_reason).toContain("Thiếu phương thức liên hệ");
    expect(l.phone_raw).toBe("09123");
    expect(l.phone_norm).toBeNull();
    const hist = await db("SELECT kind FROM lead_owner_history WHERE lead_id = $1", [l.id]);
    expect(hist).toHaveLength(0);
  });
});

describe("AC02 Hai nhân viên cùng nhận một lead", () => {
  it("compare-and-swap: chỉ một người nhận thành công, người còn lại thấy chủ mới", async () => {
    // LD-113 ở hàng chờ đội B2C; chia sẻ cho cả đội để hai sales cùng thấy và tranh nhận
    await t.db.tenantTx(T, (q) => q.query("INSERT INTO record_shares (id, tenant_id, object_type, object_id, member_id, team_id, access, reason, granted_by, granted_at) VALUES ('rs_g1_test_113', $1, 'lead', 'lead_113', NULL, 'team_b2c', 'read', 'Hàng chờ đội B2C (kiểm thử AC02)', $2, $3)", [T, M("hoa"), t.clock.nowIso()]));
    const before = await lead("lead_113");
    expect(before.owner_id).toBeNull();
    const [a, b] = await Promise.all([thao.post("/api/v1/leads/lead_113/accept", { expected_version: before.version }, idem()), duc.post("/api/v1/leads/lead_113/accept", { expected_version: before.version }, idem())]);
    const codes = [a.statusCode, b.statusCode].sort();
    expect(codes).toEqual([200, 409]);
    const loser = a.statusCode === 409 ? a : b;
    const after = await lead("lead_113");
    expect([M("thao"), M("duc")]).toContain(after.owner_id);
    expect(loser.json().safe_context.owner.id).toBe(after.owner_id);
    const accepted = await db("SELECT * FROM lead_owner_history WHERE lead_id = 'lead_113' AND kind = 'accepted'");
    expect(accepted).toHaveLength(1);
    // Người thua tải lại thấy chủ mới
    const loserAgent = a.statusCode === 409 ? thao : duc;
    const view = ok(await loserAgent.get("/api/v1/leads/lead_113"));
    expect(view.data.owner.id).toBe(after.owner_id);
  });

  it("chủ được giao nhận lead; nhận lại không đổi gì; người khác không nhận được lead đã có chủ", async () => {
    const l = await lead("lead_103");
    const r = ok(await ma.post("/api/v1/leads/lead_103/accept", { expected_version: l.version }, idem()));
    expect(r.data.already_accepted).toBe(false);
    const again = ok(await ma.post("/api/v1/leads/lead_103/accept", { expected_version: l.version }, idem()));
    expect(again.data.already_accepted).toBe(true);
    expect((await lead("lead_103")).accepted_at).toBeTruthy();
    // Trưởng nhóm thấy lead đội mình nhưng không "nhận" lead đã có chủ
    const h = await hung.post("/api/v1/leads/lead_110/accept", { expected_version: (await lead("lead_110")).version }, idem());
    expect(h.statusCode).toBe(409);
  });
});

describe("Phân công, chuyển chủ và AC06 (nghỉ phép/khoá không nhận lead mới)", () => {
  it("trưởng nhóm chuyển chủ trong đội có lý do; lịch sử chủ sở hữu giữ người cũ", async () => {
    const l = await lead("lead_110");
    const r = ok(await hung.post("/api/v1/leads/lead_110/assign", { owner_id: M("tuan"), reason: "Cân tải: Minh Anh đang có lịch hẹn cả ngày", expected_version: l.version }, idem()));
    expect(r.data.owner_id).toBe(M("tuan"));
    const h = await db("SELECT * FROM lead_owner_history WHERE lead_id = 'lead_110' AND kind = 'transferred'");
    expect(h).toHaveLength(1);
    expect(h[0].from_owner_id).toBe(M("minhanh"));
    expect(h[0].reason).toContain("Cân tải");
    const n = await db("SELECT * FROM notifications WHERE member_id = $1 AND object_id = 'lead_110'", [M("tuan")]);
    expect(n.length).toBeGreaterThan(0);
    const ob = await db("SELECT * FROM outbox_events WHERE aggregate_id = 'lead_110' AND type = 'LeadAssigned'");
    expect(ob.length).toBeGreaterThan(0);
  });

  it("người nhận đang nghỉ phép hoặc đã nghỉ việc → MEMBER_INACTIVE", async () => {
    const l = await lead("lead_g1_137");
    const onLeave = await hoa.post("/api/v1/leads/lead_g1_137/assign", { owner_id: M("lan"), reason: "Thử giao cho người đang nghỉ phép", expected_version: l.version }, idem());
    expect(onLeave.statusCode).toBe(409);
    expect(onLeave.json().code).toBe("MEMBER_INACTIVE");
    const b = await lead("lead_g1_121");
    const left = await hung.post("/api/v1/leads/lead_g1_121/assign", { owner_id: M("khanh"), reason: "Thử giao cho người đã nghỉ việc", expected_version: b.version }, idem());
    expect(left.json().code).toBe("MEMBER_INACTIVE");
  });

  it("trưởng nhóm không phân công liên đội; GĐ được; sales và quản trị kỹ thuật không phân công", async () => {
    const l = await lead("lead_g1_148");
    const cross = await hoa.post("/api/v1/leads/lead_g1_148/assign", { owner_id: M("tuan"), reason: "Chuyển sang đội doanh nghiệp", expected_version: l.version }, idem());
    expect(cross.statusCode).toBe(403);
    const sales = await ma.post("/api/v1/leads/lead_103/assign", { owner_id: M("tuan"), reason: "Sales tự chuyển", expected_version: (await lead("lead_103")).version }, idem());
    expect(sales.statusCode).toBe(403);
    const admin = await huy.post("/api/v1/leads/lead_103/assign", { owner_id: M("tuan"), reason: "Quản trị kỹ thuật chuyển", expected_version: (await lead("lead_103")).version }, idem());
    expect(admin.statusCode).toBe(403);
    const ok2 = ok(await trung.post("/api/v1/leads/lead_g1_148/assign", { owner_id: M("thao"), reason: "Ngọc Lan nghỉ phép 23/11-27/11, bàn giao để kịp gửi đề xuất gia hạn", expected_version: l.version, transfer_open_activities: true }, idem()));
    expect(ok2.data.owner_id).toBe(M("thao"));
  });

  it("chia lead bỏ qua người nghỉ phép, đã nghỉ việc, bị khoá; không ai đủ điều kiện thì vào hàng chờ có lý do và người trực", async () => {
    const sim = ok(await trung.post("/api/v1/routing/simulate", { kind: "b2c", product_interest: "prd_ai_owner", region: "Hà Nội", source: "form" }));
    expect([M("thao"), M("duc")]).toContain(sim.data.owner.id);
    expect(sim.data.skipped.some((s: any) => s.member.id === M("lan") && s.why.includes("nghỉ phép"))).toBe(true);
    const simB2b = ok(await trung.post("/api/v1/routing/simulate", { kind: "b2b", product_interest: "prd_coaching_ai", source: "form" }));
    expect(simB2b.data.skipped.some((s: any) => s.member.id === M("khanh") && s.why.includes("nghỉ việc"))).toBe(true);
    // Khoá tài khoản Quốc Tuấn (mô phỏng thao tác G7): lead B2B mới về Minh Anh
    await t.db.tenantTx(T, (q) => q.query("UPDATE members SET status = 'locked' WHERE id = $1", [M("tuan")]));
    for (let i = 0; i < 3; i++) {
      const r = await t.webhook("lead_form", form({ kind: "b2b", org_name: `Công ty Thử Khoá ${i}`, product_sku: "COACH-AI" }));
      expect((await lead(r.json().data.lead_id)).owner_id).toBe(M("minhanh"));
    }
    const lockAssign = await hung.post("/api/v1/leads/lead_g1_121/assign", { owner_id: M("tuan"), reason: "Thử giao cho tài khoản bị khoá", expected_version: (await lead("lead_g1_121")).version }, idem());
    expect(lockAssign.json().code).toBe("MEMBER_INACTIVE");
    await t.db.tenantTx(T, (q) => q.query("UPDATE members SET status = 'active' WHERE id = $1", [M("tuan")]));
    // Sản phẩm cộng đồng: chỉ Ngọc Lan có năng lực nhưng đang nghỉ phép → hàng chờ, người trực Thanh Hoa
    const q = await t.webhook("lead_form", form({ product_sku: "CD-12T", need: "Gia hạn cộng đồng" }));
    const ql = await lead(q.json().data.lead_id);
    expect(ql.owner_id).toBeNull();
    expect(ql.status).toBe("new");
    expect(ql.duty_member_id).toBe(M("hoa"));
    expect(ql.queue_reason).toContain("Không có nhân viên đủ điều kiện");
    const queue = ok(await hoa.get("/api/v1/routing/queue"));
    expect(queue.data.unassigned.some((x: any) => x.id === ql.id)).toBe(true);
    const load = ok(await hoa.get("/api/v1/routing/load"));
    const lan = load.data.members.find((m: any) => m.member.id === M("lan"));
    expect(lan.availability).toBe("on_leave");
    expect(load.data.members.every((m: any) => m.team_id === "team_b2c")).toBe(true);
  });
});

describe("Qualification và sửa lead", () => {
  it("đủ điều kiện cần nhu cầu, sản phẩm, người phụ trách, bước tiếp; 'unknown' là hợp lệ", async () => {
    const l = await lead("lead_111");
    const miss = await ma.post("/api/v1/leads/lead_111/transition", { to: "qualified", expected_version: l.version }, idem());
    expect(miss.statusCode).toBe(422);
    expect(miss.json().safe_context.missing.map((m: any) => m.key)).toEqual(expect.arrayContaining(["next_action", "next_action_due_at"]));
    const r = ok(await ma.post("/api/v1/leads/lead_111/transition", { to: "qualified", expected_version: l.version, next_action: "Gửi đề xuất workshop", next_action_due_at: "2026-11-25T03:00:00.000Z", qualification: { budget: "unknown", timing: "unknown", company_size: "50-200" } }, idem()));
    expect(r.data.status).toBe("qualified");
    const after = await lead("lead_111");
    expect(after.qualified_at).toBeTruthy();
    expect(after.qualification.budget).toBe("unknown");
    expect(after.score_version).toBe(1);
    const stale = await ma.post("/api/v1/leads/lead_111/transition", { to: "verifying", expected_version: l.version }, idem());
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe("VERSION_CONFLICT");
    const noReason = await ma.post("/api/v1/leads/lead_111/transition", { to: "unqualified", expected_version: after.version }, idem());
    expect(noReason.statusCode).toBe(422);
  });

  it("PATCH cần expected_version; lead cần bổ sung liên hệ được bổ sung thì chạy chia lead", async () => {
    const l = await lead("lead_g1_121");
    const conflict = await ma.patch("/api/v1/leads/lead_g1_121", { expected_version: l.version - 1, need: "Sửa đè" }, idem());
    expect(conflict.statusCode).toBe(409);
    const blind = await ma.patch("/api/v1/leads/lead_g1_121", { need: "Thiếu phiên bản" }, idem());
    expect(blind.statusCode).toBe(422);
    const r = ok(await ma.patch("/api/v1/leads/lead_g1_121", { expected_version: l.version, need: "Coaching AI cho 15 quản lý cấp trung" }, idem()));
    expect(r.data.version).toBe(l.version + 1);
    // LD-146 thiếu liên hệ (Facebook): trưởng nhóm B2C không thấy (không thuộc đội), GĐ bổ sung số → về Mới và được chia
    const n = await lead("lead_g1_146");
    const fix = ok(await trung.patch("/api/v1/leads/lead_g1_146", { expected_version: n.version, phone: "0939 777 146", kind: "b2c", product_interest: "prd_ai_owner" }, idem()));
    expect(fix.data.status).toBe("assigned");
    expect([M("thao"), M("duc")]).toContain((await lead("lead_g1_146")).owner_id);
  });

  it("chi tiết lead có lịch sử nhận sự kiện, lịch sử chủ, điểm + lý do + thiếu, quyền liên hệ", async () => {
    const tuan = await t.login("tuan@taki.demo");
    const d = ok(await tuan.get("/api/v1/leads/lead_g1_136"));
    expect(d.data.events.filter((e: any) => e.outcome === "duplicate_event")).toHaveLength(2);
    expect(d.data.owner_history.length).toBeGreaterThan(0);
    expect(d.data.score_detail.score).toBeGreaterThan(0);
    expect(d.data.score_detail.meaning).toContain("không phải xác suất mua");
    expect(Array.isArray(d.data.score_detail.missing)).toBe(true);
    expect(d.data.contactability.length).toBeGreaterThan(0);
    expect(d.data.qualification.find((q: any) => q.key === "budget").display).toBe("Chưa biết");
    expect(d.data.sla.accept.state).toBe("met");
  });
});

describe("Thêm lead và AC04 Hai khách dùng chung điện thoại", () => {
  it("thiếu liên hệ hợp lệ → CONTACT_REQUIRED; số sai định dạng → lỗi cạnh trường", async () => {
    const none = await ma.post("/api/v1/leads", { kind: "b2b", full_name: "Không Liên Hệ", org_name: "Công ty Không Số" }, idem());
    expect(none.statusCode).toBe(422);
    expect(none.json().code).toBe("CONTACT_REQUIRED");
    const bad = await ma.post("/api/v1/leads", { kind: "b2b", full_name: "Sai Số", org_name: "Công ty Sai Số", phone: "12345" }, idem());
    expect(bad.statusCode).toBe(422);
    expect(bad.json().field_errors.phone).toBeTruthy();
  });

  it("chỉ gợi ý trùng, không tự hợp nhất, không tiết lộ hồ sơ ngoài quyền", async () => {
    const body = { kind: "b2b" as const, full_name: "Nguyễn Hữu Phong", org_name: "Công ty Phong Vũ", phone: "0912 345 107", need: "Coaching AI", product_interest: "prd_coaching_ai" };
    const r = await ma.post("/api/v1/leads", body, idem());
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe("DUPLICATE_SUSPECTED");
    expect(r.json().safe_context.candidates).toHaveLength(0);
    expect(r.json().safe_context.hidden_count).toBe(2);
    expect(r.body).not.toContain("Nguyễn Văn Hải");
    expect(r.body).not.toContain("Nguyễn Thị Hạnh");
    expect(r.body).not.toContain("LD-107");
    // GĐ thấy đủ hai lead dùng chung số (gia đình)
    const dir = ok(await trung.post("/api/v1/leads/check-duplicates", { phone: "0912345107" }));
    expect(dir.data.candidates.map((c: any) => c.code).sort()).toEqual(["LD-107", "LD-108"]);
    expect(dir.data.candidates.every((c: any) => c.shared_contact)).toBe(true);
    const created = ok(await ma.post("/api/v1/leads", { ...body, confirm_not_duplicate: true }, idem()));
    const l107 = await lead("lead_107");
    const l108 = await lead("lead_108");
    expect(l107.status).not.toBe("merged");
    expect(l108.merged_into_id).toBeNull();
    const dc = await db("SELECT * FROM duplicate_candidates WHERE b_id = $1", [created.data.id]);
    expect(dc).toHaveLength(2);
    expect(dc.every((d: any) => d.status === "open")).toBe(true);
    expect(await db("SELECT * FROM merge_records WHERE merged_id = ANY($1)", [["lead_107", "lead_108", created.data.id]])).toHaveLength(0);
  });

  it("không gợi ý trùng chéo doanh nghiệp (Beta dùng chung số với khách TAKI)", async () => {
    const quang = await t.login("quang@group.demo", { tenantId: "tn_beta" });
    const r = ok(await quang.post("/api/v1/leads/check-duplicates", { phone: "0912 000 101" }));
    expect(r.data.candidates.length).toBeGreaterThan(0);
    expect(JSON.stringify(r.data)).not.toContain("Phạm Văn An");
    expect(r.data.candidates.every((c: any) => c.name === "Khách Beta Một")).toBe(true);
  });
});

describe("AC05 Chuyển lead thành cơ hội bị timeout + AC24", () => {
  it("thử lại trả đúng khách/cơ hội đã tạo; lead và quan hệ nhất quán", async () => {
    const l = await lead("lead_g1_126");
    const pv = ok(await ma.get("/api/v1/leads/lead_g1_126/convert-preview"));
    expect(pv.data.can_convert).toBe(true);
    expect(pv.data.defaults.pipeline_id).toBe("pl_b2b");
    const body = { contact: { mode: "create" }, account: { mode: "create" }, opportunity: { create: true, pipeline_id: "pl_b2b", name: "Coaching AI khối văn phòng", amount: "80000000", expected_close_date: "2027-01-20", next_action: "Gửi đề xuất coaching", next_action_due_at: "2026-11-25T03:00:00.000Z" }, expected_version: l.version };
    const key = idem("conv");
    const r1 = ok(await ma.post("/api/v1/leads/lead_g1_126/convert", body, key));
    const r2 = await ma.post("/api/v1/leads/lead_g1_126/convert", body, key);
    expect(r2.statusCode).toBe(200);
    expect(r2.headers["idempotent-replay"]).toBe("true");
    expect(r2.json().data.opportunity_id).toBe(r1.data.opportunity_id);
    // Người dùng thử lại sau timeout bằng khoá mới: vẫn trả CÙNG id, không tạo bản sao
    const r3 = ok(await ma.post("/api/v1/leads/lead_g1_126/convert", body, idem("conv")));
    expect(r3.data.already_converted).toBe(true);
    expect(r3.data.customer_id).toBe(r1.data.customer_id);
    expect(r3.data.opportunity_id).toBe(r1.data.opportunity_id);
    expect(await db("SELECT id FROM customers WHERE source_lead_id = 'lead_g1_126'")).toHaveLength(1);
    expect(await db("SELECT id FROM opportunities WHERE source_lead_id = 'lead_g1_126'")).toHaveLength(1);
    const after = await lead("lead_g1_126");
    expect(after.status).toBe("converted");
    expect(after.converted_customer_id).toBe(r1.data.customer_id);
    expect(after.converted_contact_id).toBe(r1.data.contact_id);
    expect(after.converted_account_id).toBe(r1.data.account_id);
    const opp = (await db("SELECT * FROM opportunities WHERE id = $1", [r1.data.opportunity_id]))[0];
    expect(opp.customer_id).toBe(r1.data.customer_id);
    expect(opp.owner_id).toBe(M("minhanh"));
    expect(opp.next_action).toBe("Gửi đề xuất coaching");
    expect((await db("SELECT * FROM accounts WHERE id = $1", [r1.data.account_id]))[0].customer_id).toBe(r1.data.customer_id);
    expect(await db("SELECT * FROM account_contacts WHERE account_id = $1 AND contact_id = $2", [r1.data.account_id, r1.data.contact_id])).toHaveLength(1);
    expect(await db("SELECT * FROM outbox_events WHERE aggregate_id = 'lead_g1_126' AND type = 'LeadConverted'")).toHaveLength(1);
  });

  it("lỗi giữa chừng không để lại bản ghi dở dang (nguyên tử)", async () => {
    const l = await lead("lead_g1_121");
    const r = await ma.post("/api/v1/leads/lead_g1_121/convert", { contact: { mode: "create" }, account: { mode: "create" }, opportunity: { create: true, pipeline_id: "pl_khong_ton_tai", name: "Coaching", next_action: "Gọi", next_action_due_at: "2026-11-25T03:00:00.000Z" } }, idem());
    expect(r.statusCode).toBe(422);
    expect(await db("SELECT id FROM customers WHERE source_lead_id = 'lead_g1_121'")).toHaveLength(0);
    expect(await db("SELECT id FROM contacts WHERE email = $1", [l.email])).toHaveLength(0);
    expect((await lead("lead_g1_121")).status).toBe(l.status);
  });

  it("AC24: khách có cơ hội mở cùng sản phẩm được gợi ý nối, nhưng vẫn tạo được cơ hội thứ hai cho nhu cầu độc lập", async () => {
    const body = { kind: "b2b" as const, full_name: "Lê Thu Trang", org_name: "Công ty Minh An", email: "trang.le@minhan.example", need: "Workshop AI cho chi nhánh Đà Nẵng (nhu cầu độc lập)", product_interest: "prd_workshop", assign_to_me: true };
    const dup = await ma.post("/api/v1/leads", body, idem());
    expect(dup.json().code).toBe("DUPLICATE_SUSPECTED");
    expect(dup.json().safe_context.candidates.some((c: any) => c.type === "contact" && c.id === "con_trang")).toBe(true);
    const created = ok(await ma.post("/api/v1/leads", { ...body, confirm_not_duplicate: true }, idem()));
    expect(created.data.owner_id).toBe(M("minhanh"));
    const pv = ok(await ma.get(`/api/v1/leads/${created.data.id}/convert-preview`));
    expect(pv.data.matching_contacts.map((c: any) => c.id)).toContain("con_trang");
    expect(pv.data.open_opportunities.find((o: any) => o.id === "opp_108").same_product).toBe(true);
    expect(pv.data.suggestion).toBeTruthy();
    const before = await db("SELECT id FROM opportunities WHERE customer_id = 'cus_minhan'");
    // Nối vào cơ hội của khách khác bị chặn
    const wrong = await ma.post(`/api/v1/leads/${created.data.id}/convert`, { contact: { mode: "create" }, account: { mode: "none" }, opportunity: { create: false, link_opportunity_id: "opp_108" } }, idem());
    expect(wrong.statusCode).toBe(422);
    const r = ok(await ma.post(`/api/v1/leads/${created.data.id}/convert`, { contact: { mode: "link", contact_id: "con_trang" }, account: { mode: "link", account_id: "acc_minhan" }, opportunity: { create: true, pipeline_id: "pl_b2b", name: "Workshop AI chi nhánh Đà Nẵng", amount: "25000000", next_action: "Khảo sát nhu cầu chi nhánh", next_action_due_at: "2026-11-26T03:00:00.000Z" } }, idem()));
    expect(r.data.customer_id).toBe("cus_minhan");
    expect(r.data.contact_id).toBe("con_trang");
    expect(r.data.opportunity_id).not.toBe("opp_108");
    expect(await db("SELECT id FROM opportunities WHERE customer_id = 'cus_minhan'")).toHaveLength(before.length + 1);
    expect((await db("SELECT status FROM opportunities WHERE id = 'opp_108'"))[0].status).toBe("open");
  });
});

describe("Thao tác hàng loạt (xem trước theo quyền từng dòng)", () => {
  it("xem trước số hợp lệ/không hợp lệ + lý do; ghi chỉ dòng hợp lệ; dòng đổi sau xem trước bị bỏ", async () => {
    const ids = ["lead_g1_121", "lead_105", "lead_g1_125", "lead_g1_147"];
    const pv = ok(await hung.post("/api/v1/leads/bulk/preview", { action: "assign", ids, params: { owner_id: M("tuan"), reason: "Cân tải cuối tuần cho đội doanh nghiệp" } }));
    expect(pv.data.valid_count).toBe(2);
    expect(pv.data.invalid_count).toBe(2);
    const inv = Object.fromEntries(pv.data.invalid.map((r: any) => [r.id, r]));
    expect(inv.lead_105.reason).toContain("Không tìm thấy trong phạm vi");
    expect(inv.lead_105.code).toBeNull();
    expect(inv.lead_g1_125.reason).toContain("Đã là người phụ trách");
    // Một dòng đổi sau khi xem trước
    const l147 = await lead("lead_g1_147");
    ok(await ma.patch("/api/v1/leads/lead_g1_147", { expected_version: l147.version, next_action: "Hẹn khảo sát showroom thứ Năm" }, idem()));
    const cm = ok(await hung.post("/api/v1/leads/bulk/commit", { action: "assign", ids, params: { owner_id: M("tuan"), reason: "Cân tải cuối tuần cho đội doanh nghiệp" }, versions: pv.data.versions }, idem()));
    expect(cm.data.ok_count).toBe(1);
    expect(cm.data.results.find((r: any) => r.id === "lead_g1_147").reason).toContain("Đã thay đổi sau khi xem trước");
    expect((await lead("lead_g1_121")).owner_id).toBe(M("tuan"));
    expect((await lead("lead_g1_147")).owner_id).toBe(M("minhanh"));
    const sales = ok(await ma.post("/api/v1/leads/bulk/preview", { action: "assign", ids: ["lead_g1_147"], params: { owner_id: M("tuan"), reason: "Sales thử phân công" } }));
    expect(sales.data.valid_count).toBe(0);
  });
});

describe("AC03 Nhập CSV có dòng sai và trùng + AC26", () => {
  const csv = [
    "Họ tên,Email,Điện thoại,Nhu cầu,Sản phẩm",
    "Phan Thị Thu Trang,thutrang.phan@mail.example,0939 111 001,Học AI cho tiệm bánh,AI-CDN",
    "Nguyễn Văn Bình,,0939 111 002,Khoá 10X Sales,10X-SALES",
    "Lê Văn Sai,email-sai,,Hỏi học phí,",
    "\"=HYPERLINK(\"\"http://x.example\"\",\"\"Bam\"\")\",,0939 111 004,Đăng ký,",
    "Lý Thanh Tâm,,0931 000 105,Học AI viết nội dung,AI-CDN",
    "Trần Văn Lặp,,0939 111 002,Khoá 10X Sales,10X-SALES",
    "Đỗ Thị Không Số,,,Hỏi lịch,"
  ].join("\n");
  let batchId = "";

  it("preview đúng dòng lỗi (số dòng + lý do) và ứng viên trùng; không ghi lead nào trước commit", async () => {
    const before = await db<{ n: number }>("SELECT count(*)::int AS n FROM leads");
    const r = ok(await hoa.post("/api/v1/imports/preview", { file_name: "lead_hoi_thao_test.csv", mime: "text/csv", size_bytes: Buffer.byteLength(csv), content: csv, defaults: { kind: "b2c", campaign_id: "cmp_event_2111" } }, idem()));
    batchId = r.data.id;
    expect(r.data.counts).toEqual({ total: 7, valid: 2, error: 3, duplicate: 2 });
    expect((await db<{ n: number }>("SELECT count(*)::int AS n FROM leads"))[0].n).toBe(before[0].n);
    const d = ok(await hoa.get(`/api/v1/imports/${batchId}`));
    const rows = Object.fromEntries(d.data.rows.map((x: any) => [x.row_no, x]));
    expect(rows[3].status).toBe("error");
    expect(rows[3].errors.map((e: any) => e.field)).toEqual(expect.arrayContaining(["email", "contact"]));
    expect(rows[4].status).toBe("error");
    expect(rows[4].errors[0].message).toContain("công thức");
    expect(rows[7].status).toBe("error");
    expect(rows[5].status).toBe("duplicate");
    expect(rows[5].duplicate.visible[0].code).toBe("LD-105");
    expect(rows[5].decision).toBe("skip");
    expect(rows[6].duplicate.type).toBe("row");
    expect(rows[6].duplicate.row_no).toBe(2);
    // Dòng lỗi không được đưa vào
    const badInclude = await hoa.patch(`/api/v1/imports/${batchId}/rows`, { expected_version: d.data.batch.version, decisions: [{ row_no: 3, decision: "include" }] }, idem());
    expect(badInclude.statusCode).toBe(422);
    ok(await hoa.patch(`/api/v1/imports/${batchId}/rows`, { expected_version: d.data.batch.version, decisions: [{ row_no: 5, decision: "include" }] }, idem()));
  });

  it("AC26: tệp quá lớn, sai MIME, nhị phân, script hoặc vượt số dòng bị chặn; không làm rơi batch khác", async () => {
    const reject = async (b: Record<string, unknown>) => {
      const r = await hoa.post("/api/v1/imports/preview", { file_name: "lead.csv", mime: "text/csv", size_bytes: 100, content: "Họ tên,Email\nA,a@b.example", ...b }, idem());
      expect(r.statusCode).toBe(422);
      expect(r.json().code).toBe("IMPORT_REJECTED");
      return r.json().safe_context.batch_id as string;
    };
    const big = await reject({ size_bytes: 6 * 1024 * 1024 });
    await reject({ mime: "application/x-msdownload" });
    await reject({ file_name: "lead.exe" });
    await reject({ content: "Họ tên,Email\nabc\u0000def,a@b.example" });
    await reject({ content: "Họ tên,Email\n<script>alert(1)</script>,a@b.example" });
    const many = ["Họ tên,Điện thoại", ...Array.from({ length: 5001 }, (_, i) => `Khách ${i},09${String(10000000 + i).padStart(8, "0")}`)].join("\n");
    await reject({ content: many, size_bytes: Buffer.byteLength(many) });
    const rej = (await db("SELECT * FROM import_batches WHERE id = $1", [big]))[0];
    expect(rej.status).toBe("rejected");
    expect(rej.reject_reason).toContain("MB");
    expect(await db("SELECT * FROM import_rows WHERE batch_id = $1", [big])).toHaveLength(0);
    // Batch đã xem trước trước đó vẫn nguyên vẹn
    const d = ok(await hoa.get(`/api/v1/imports/${batchId}`));
    expect(d.data.batch.status).toBe("previewed");
    expect(d.data.batch.to_commit).toBe(3);
  });

  it("commit chỉ dòng được duyệt; chạy lại không lặp dòng đã ghi; báo cáo lỗi chống công thức", async () => {
    const d = ok(await hoa.get(`/api/v1/imports/${batchId}`));
    const c1 = ok(await hoa.post(`/api/v1/imports/${batchId}/commit`, { expected_version: d.data.batch.version }, idem()));
    expect(c1.data.leads_created).toBe(3);
    expect(c1.data.already_committed).toBe(false);
    const leads = await db("SELECT * FROM leads WHERE import_batch_id = $1", [batchId]);
    expect(leads).toHaveLength(3);
    expect(leads.every((l: any) => l.source === "csv" && l.campaign_id === "cmp_event_2111")).toBe(true);
    expect(leads.every((l: any) => [M("thao"), M("duc")].includes(l.owner_id))).toBe(true);
    const dupLead = leads.find((l: any) => l.phone_norm === "+84931000105");
    expect(await db("SELECT * FROM duplicate_candidates WHERE a_id = 'lead_105' AND b_id = $1", [dupLead.id])).toHaveLength(1);
    expect((await lead("lead_105")).merged_into_id).toBeNull();
    const c2 = ok(await hoa.post(`/api/v1/imports/${batchId}/commit`, {}, idem()));
    expect(c2.data.already_committed).toBe(true);
    expect(await db("SELECT * FROM leads WHERE import_batch_id = $1", [batchId])).toHaveLength(3);
    const rep = await hoa.get(`/api/v1/imports/${batchId}/errors.csv`);
    expect(rep.statusCode).toBe(200);
    expect(rep.headers["content-type"]).toContain("text/csv");
    expect(rep.body).toContain("'=HYPERLINK");
    expect(rep.body).toContain("Thiếu phương thức liên hệ hợp lệ");
    const lines = rep.body.split("\n").slice(1).map((x) => x.split(",")[0]);
    expect(lines).toEqual(expect.arrayContaining(["3", "4", "6", "7"]));
  });

  it("batch mô phỏng của marketing không lộ cho trưởng nhóm khác; sales không nhập CSV", async () => {
    expect((await hoa.get("/api/v1/imports/imp_g1_2111")).statusCode).toBe(404);
    const n = ok(await nam.get("/api/v1/imports/imp_g1_2111"));
    expect(n.data.batch.counts ?? n.data.batch.total_rows).toBeTruthy();
    expect(n.data.rows.find((r: any) => r.row_no === 4).duplicate.visible).toHaveLength(0);
    expect(n.data.rows.find((r: any) => r.row_no === 4).duplicate.hidden_count).toBe(2);
    const tr = ok(await trung.get("/api/v1/imports/imp_g1_2111"));
    expect(tr.data.rows.find((r: any) => r.row_no === 4).duplicate.visible.map((v: any) => v.code).sort()).toEqual(["LD-107", "LD-108"]);
    expect((await ma.post("/api/v1/imports/preview", { file_name: "a.csv", mime: "text/csv", size_bytes: 10, content: "Họ tên,Email\nA,a@b.example" }, idem())).statusCode).toBe(403);
  });
});

describe("Hợp nhất lead (quyền lead.merge, so sánh trường, mapping)", () => {
  it("trưởng nhóm hợp nhất có chọn giá trị xung đột; không xoá lịch sử; sales không có quyền", async () => {
    expect((await thao.post("/api/v1/leads/merge/preview", { primary_id: "lead_g1_140", merged_id: "lead_g1_141" })).statusCode).toBe(403);
    const pv = ok(await hoa.post("/api/v1/leads/merge/preview", { primary_id: "lead_g1_140", merged_id: "lead_g1_141" }));
    expect(pv.data.fields.find((f: any) => f.field === "phone").conflict).toBe(true);
    expect(pv.data.affected.owner_history).toBeGreaterThan(0);
    const r = ok(await hoa.post("/api/v1/leads/merge", { primary_id: "lead_g1_140", merged_id: "lead_g1_141", field_choices: { phone: "merged" }, reason: "Cùng một người đăng ký hai lần (cùng email)", expected_versions: { primary: pv.data.primary.version, merged: pv.data.merged.version } }, idem()));
    expect(r.data.merge_record_id).toBeTruthy();
    const merged = await lead("lead_g1_141");
    expect(merged.status).toBe("merged");
    expect(merged.merged_into_id).toBe("lead_g1_140");
    expect((await lead("lead_g1_140")).phone_norm).toBe("+84937200141");
    expect(await db("SELECT * FROM lead_owner_history WHERE lead_id = 'lead_g1_141'")).not.toHaveLength(0);
    expect((await db("SELECT status FROM duplicate_candidates WHERE id = 'dup_g1_140_141'"))[0].status).toBe("merged");
    const list = ok(await hoa.get("/api/v1/leads?limit=200"));
    expect(list.data.items.some((i: any) => i.id === "lead_g1_141")).toBe(false);
  });
});

describe("Quy tắc chia (M07) và bộ quy tắc điểm có phiên bản (M08)", () => {
  it("chỉ người có routing.manage lưu quy tắc; sửa cần expected_version", async () => {
    const body = { name: "Coaching AI Hà Nội → Sales doanh nghiệp", priority: 8, active: true, conditions: { kind: "b2b", product_ids: ["prd_coaching_ai"], regions: ["Hà Nội"] }, target_team_id: "team_b2b", strategy: "least_loaded", weights: {}, duty_member_id: M("hung"), accept_minutes: 10, first_contact_minutes: 30, keep_existing_relationship: true };
    expect((await hung.post("/api/v1/routing/rules", body, idem())).statusCode).toBe(403);
    const c = ok(await trung.post("/api/v1/routing/rules", body, idem()));
    const bad = await trung.patch(`/api/v1/routing/rules/${c.data.id}`, { expected_version: 99, accept_minutes: 20 }, idem());
    expect(bad.statusCode).toBe(409);
    const invalid = await trung.patch(`/api/v1/routing/rules/${c.data.id}`, { expected_version: 1, first_contact_minutes: 5 }, idem());
    expect(invalid.statusCode).toBe(422);
    ok(await trung.patch(`/api/v1/routing/rules/${c.data.id}`, { expected_version: 1, active: false, reason: "Tạm tắt để kiểm thử" }, idem()));
    const list = ok(await hung.get("/api/v1/routing/rules"));
    expect(list.data.can_manage).toBe(false);
    expect(list.data.rules.find((r: any) => r.id === c.data.id).active).toBe(false);
  });

  it("chặn thuộc tính nhạy cảm; chạy thử cho thấy điểm cũ/mới; kích hoạt cần scoring.manage và tính lại score_version + scored_at", async () => {
    const cur = ok(await trung.get("/api/v1/scoring/rule-sets"));
    const rules = cur.data.active.rules.map((r: any) => (r.key === "fit_need" ? { ...r, points: 20 } : r));
    const sensitive = await trung.post("/api/v1/scoring/rule-sets", { rules: [...rules, { key: "fit_age", label: "Độ tuổi", category: "fit", points: 5, field: "age", op: "gte", value: 30 }] }, idem());
    expect(sensitive.statusCode).toBe(422);
    expect(sensitive.json().detail).toContain("nhạy cảm");
    expect((await ma.post("/api/v1/scoring/rule-sets", { rules }, idem())).statusCode).toBe(403);
    const draft = ok(await trung.post("/api/v1/scoring/rule-sets", { rules, note: "Tăng trọng số nhu cầu đã mô tả" }, idem()));
    expect(draft.data.status).toBe("draft");
    const dry = ok(await trung.post(`/api/v1/scoring/rule-sets/${draft.data.id}/dry-run`, { lead_ids: ["lead_g1_136", "lead_g1_146"] }));
    const r136 = dry.data.results.find((x: any) => x.lead.id === "lead_g1_136");
    expect(r136.proposed.score).toBeGreaterThanOrEqual(r136.current.score);
    expect(r136.proposed.version).toBe(draft.data.version);
    expect((await ma.post(`/api/v1/scoring/rule-sets/${draft.data.id}/activate`, { reason: "Sales thử kích hoạt", expected_version: draft.data.version }, idem())).statusCode).toBe(403);
    const act = ok(await trung.post(`/api/v1/scoring/rule-sets/${draft.data.id}/activate`, { reason: "Đã chạy thử trên lead mẫu, GĐ duyệt", expected_version: draft.data.version }, idem()));
    expect(act.data.recomputed).toBeGreaterThan(0);
    const l = await lead("lead_g1_136");
    expect(l.score_version).toBe(draft.data.version);
    expect(new Date(l.scored_at).toISOString()).toBe(t.clock.nowIso());
    const after = ok(await trung.get("/api/v1/scoring/rule-sets"));
    expect(after.data.active.version).toBe(draft.data.version);
    expect(after.data.versions.find((v: any) => v.version === 1).status).toBe("retired");
  });
});

describe("AC07 Lead ngoài giờ làm việc (đặt cuối file vì đổi đồng hồ)", () => {
  it("trong giờ: hạn nhận 15 phút, liên hệ đầu 30 phút làm việc theo lịch đội", async () => {
    const r = await t.webhook("lead_form", form());
    const l = await lead(r.json().data.lead_id);
    expect(new Date(l.accept_due_at).toISOString()).toBe("2026-11-23T02:45:00.000Z");
    expect(new Date(l.first_attempt_due_at).toISOString()).toBe("2026-11-23T03:00:00.000Z");
  });

  it("báo cáo SLA không tính thời gian ngoài giờ đã cấu hình (lead Chủ nhật 21:15 nhận 08:41 Thứ Hai)", async () => {
    const d = ok(await thao.get("/api/v1/leads/lead_109"));
    expect(d.data.sla.accept.state).toBe("met");
    expect(d.data.sla.accept.business_minutes).toBe(11);
  });

  it("ngoài giờ: hạn bắt đầu ở khung làm việc kế tiếp; tick phát hiện vi phạm, báo trưởng nhóm, không tự chuyển chủ", async () => {
    t.clock.advance(510); // 18:00 Thứ Hai giờ VN
    const r = await t.webhook("lead_form", form());
    const l = await lead(r.json().data.lead_id);
    expect(new Date(l.accept_due_at).toISOString()).toBe("2026-11-24T01:45:00.000Z");
    expect(new Date(l.first_attempt_due_at).toISOString()).toBe("2026-11-24T02:00:00.000Z");
    const owner143 = (await lead("lead_g1_143")).owner_id;
    const n = await runSlaTick({ db: t.db, clock: t.clock });
    expect(n).toBeGreaterThan(0);
    const l143 = await lead("lead_g1_143");
    expect(l143.sla_breached_at).toBeTruthy();
    expect(l143.owner_id).toBe(owner143);
    expect(await db("SELECT * FROM notifications WHERE member_id = $1 AND object_id = 'lead_g1_143' AND kind = 'lead_sla_breach'", [M("hoa")])).toHaveLength(1);
    expect((await lead(l.id)).sla_breached_at).toBeNull();
    // Chạy lại không ghi trùng
    const again = await runSlaTick({ db: t.db, clock: t.clock });
    expect(again).toBe(0);
    const thaoLater = await t.login("thao@taki.demo");
    const list = ok(await thaoLater.get("/api/v1/leads?sla=breached"));
    expect(list.data.items.some((i: any) => i.id === "lead_g1_143")).toBe(true);
  });
});
