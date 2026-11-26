/**
 * Test nhóm G2: khách hàng 360 (M09/M35), doanh nghiệp và người liên hệ (M10), phân khúc (M11), tái mua (M25), tìm kiếm toàn cục.
 * Nghiệm thu: AC04 (liên hệ dùng chung chỉ gợi ý), AC20 (thu hồi chia sẻ áp dụng ngay ở chi tiết, dòng thời gian, tìm kiếm; đếm không rò rỉ),
 * AC24 (hai nhu cầu độc lập cùng hồ sơ, không nhân bản người), cách ly doanh nghiệp Beta, CSKH chỉ thấy hồ sơ đã bàn giao,
 * tái mua tạo cơ hội mới gắn cơ hội gốc.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tickScheduler } from "@taki/runtime";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";

let t: TestApp;
let ma: Agent; // Minh Anh · sales B2B (phạm vi được giao)
let thao: Agent; // Phương Thảo · sales B2C
let hoa: Agent; // Thanh Hoa · trưởng nhóm B2C
let trung: Agent; // Đức Trung · giám đốc (toàn doanh nghiệp)

beforeAll(async () => {
  t = await createTestApp();
  ma = await t.login("minhanh@taki.demo");
  thao = await t.login("thao@taki.demo");
  hoa = await t.login("hoa@taki.demo");
  trung = await t.login("trung@taki.demo");
});
afterAll(async () => {
  await t.close();
});

const sql = (q: string, params: unknown[] = []) => t.db.tq("tn_taki", q, params);

describe("M09 danh sách và hồ sơ khách hàng 360", () => {
  it("danh sách chỉ gồm khách đọc được; tìm không dấu và theo số điện thoại chuẩn hoá", async () => {
    const r = await ma.get("/api/v1/customers?limit=200");
    expect(r.statusCode).toBe(200);
    const ids = r.json().data.items.map((x: any) => x.id);
    expect(ids).toContain("cus_minhan");
    expect(ids).not.toContain("cus_hoangyen");
    expect(r.json().page.total).toBe(r.json().data.summary.total);
    const q1 = await ma.get(`/api/v1/customers?q=${encodeURIComponent("minh an")}`);
    expect(q1.json().data.items.map((x: any) => x.id)).toContain("cus_minhan");
    const q2 = await ma.get(`/api/v1/customers?q=${encodeURIComponent("0912 000 101")}`);
    expect(q2.json().data.items.map((x: any) => x.id)).toEqual(["cus_minhan"]);
  });

  it("hồ sơ 360 gồm liên hệ, doanh nghiệp, cơ hội đọc được, quyền liên hệ; ngoài phạm vi trả 404", async () => {
    const r = await ma.get("/api/v1/customers/cus_minhan");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.customer.code).toBe("KH-001");
    expect(d.access).toBe("edit");
    expect(d.contacts.find((c: any) => c.id === "con_an").phone).toBe("+84912000101");
    expect(d.contacts.find((c: any) => c.id === "con_an").contact_masked).toBe(false);
    expect(d.accounts.map((a: any) => a.id)).toEqual(expect.arrayContaining(["acc_minhan", "acc_minhan_hcm"]));
    expect(d.consents.length).toBeGreaterThan(0);
    expect(d.focus?.id).toBeTruthy();
    expect((await ma.get("/api/v1/customers/cus_hoangyen")).statusCode).toBe(404);
    expect((await ma.get("/api/v1/customers/khong_ton_tai")).statusCode).toBe(404);
  });

  it("tài chính thấy liên hệ đã che theo quyền", async () => {
    const linh = await t.login("linh@taki.demo");
    const r = await linh.get("/api/v1/customers/cus_haidang");
    expect(r.statusCode).toBe(200);
    const c = r.json().data.contacts[0];
    expect(c.contact_masked).toBe(true);
    expect(c.phone).toContain("****");
    expect(JSON.stringify(r.json())).not.toContain("+84915000401");
  });

  it("sửa hồ sơ cần expected_version; phiên bản cũ bị 409 (không ghi đè im lặng)", async () => {
    const cur = (await ma.get("/api/v1/customers/cus_minhan")).json().data.customer.version;
    const ok = await ma.patch("/api/v1/customers/cus_minhan", { expected_version: cur, region: "Hà Nội", tags: ["Phân phối", "Khách chiến lược"] }, idem());
    expect(ok.statusCode).toBe(200);
    const stale = await ma.patch("/api/v1/customers/cus_minhan", { expected_version: cur, region: "TP.HCM" }, idem());
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe("VERSION_CONFLICT");
  });

  it("ghi chú riêng của người khác không xuất hiện trên dòng thời gian; mỗi mục có thời điểm, tác giả, nguồn, link", async () => {
    await sql(`INSERT INTO activities (id, tenant_id, kind, subject, body, customer_id, opportunity_id, owner_id, status, is_private, created_by, created_at, updated_at, done_at) VALUES
      ('act_g2t_private', 'tn_taki', 'note', 'Ghi chú riêng trưởng nhóm', 'BÍ MẬT nội bộ về ngân sách', 'cus_minhan', 'opp_102', 'mem_hung', 'done', true, 'mem_hung', '2026-11-22T03:00:00Z', '2026-11-22T03:00:00Z', '2026-11-22T03:00:00Z'),
      ('act_g2t_public', 'tn_taki', 'note', 'Ghi chú sau cuộc hẹn', 'Khách muốn chuẩn hoá quy trình sales', 'cus_minhan', 'opp_102', 'mem_minhanh', 'done', false, 'mem_minhanh', '2026-11-23T02:30:00Z', '2026-11-23T02:30:00Z', '2026-11-23T02:30:00Z')`);
    for (const who of [ma, trung]) {
      const r = await who.get("/api/v1/customers/cus_minhan/timeline?limit=100");
      expect(r.statusCode).toBe(200);
      const body = JSON.stringify(r.json());
      expect(body).not.toContain("BÍ MẬT");
      expect(body).not.toContain("act_g2t_private");
    }
    const items = (await ma.get("/api/v1/customers/cus_minhan/timeline?limit=100")).json().data;
    const pub = items.find((i: any) => i.source_id === "act_g2t_public");
    expect(pub).toMatchObject({ kind: "activity", title: "Ghi chú sau cuộc hẹn" });
    expect(pub.at).toBeTruthy();
    expect(pub.author?.id).toBe("mem_minhanh");
    expect(pub.source_label).toBeTruthy();
    expect(pub.link).toContain("act_g2t_public");
    const quotes = items.filter((i: any) => i.kind === "quote");
    expect(quotes.map((q: any) => q.source_id)).toEqual(expect.arrayContaining(["qv_102_1", "qv_102_2", "qv_102_3"]));
  });
});

describe("AC24 khách hàng có hai nhu cầu độc lập", () => {
  it("hai cơ hội cùng hồ sơ; một người hai quan hệ không bị nhân bản; tổng không gộp sai", async () => {
    const d = (await ma.get("/api/v1/customers/cus_minhan")).json().data;
    const ids = d.opportunities.map((o: any) => o.id);
    expect(ids).toEqual(expect.arrayContaining(["opp_102", "opp_108"]));
    expect(new Set(ids).size).toBe(ids.length);
    const trang = d.contacts.filter((c: any) => c.id === "con_trang");
    expect(trang).toHaveLength(1);
    expect(trang[0].relations.map((r: any) => r.account_id).sort()).toEqual(["acc_minhan", "acc_minhan_hcm"]);
    const open = d.opportunities.filter((o: any) => o.status === "open" && o.currency === "VND");
    const sum = open.reduce((a: number, o: any) => a + Number(o.amount ?? 0), 0);
    expect(Number(d.totals.open_amounts.find((x: any) => x.currency === "VND").amount)).toBe(sum);
    const people = await sql("SELECT count(*)::int AS n FROM contacts WHERE display_name = 'Lê Thu Trang' AND merged_into_id IS NULL");
    expect(people[0].n).toBe(1);
  });

  it("liên kết người đã có vào doanh nghiệp khác tạo quan hệ, không tạo người mới", async () => {
    const before = (await sql("SELECT count(*)::int AS n FROM contacts"))[0].n;
    const r = await trung.post("/api/v1/accounts/acc_g2_tanviet/contacts", { contact_id: "con_an", role: "influencer", valid_from: "2026-11-23", valid_to: "2027-05-31", note: "Cố vấn ngành phân phối" }, idem());
    expect(r.statusCode).toBe(201);
    expect(r.json().data.created_contact).toBe(false);
    expect((await sql("SELECT count(*)::int AS n FROM contacts"))[0].n).toBe(before);
    const acc = (await trung.get("/api/v1/accounts/acc_g2_tanviet")).json().data;
    const rel = acc.relations.find((x: any) => x.contact.id === "con_an");
    expect(rel.role).toBe("influencer");
    expect(rel.valid_to).toBe("2027-05-31");
    const an = (await trung.get("/api/v1/customers/cus_minhan")).json().data.contacts.find((c: any) => c.id === "con_an");
    expect(an.other_organizations).toBe(1);
    // Minh Anh không xem được Tân Việt: quan hệ ngoài phạm vi không lộ trên hồ sơ Minh An
    const anForMa = (await ma.get("/api/v1/customers/cus_minhan")).json().data.contacts.find((c: any) => c.id === "con_an");
    expect(anForMa.other_organizations).toBe(0);
    expect(JSON.stringify(anForMa)).not.toContain("Tân Việt");
  });
});

describe("AC04 hai khách dùng chung điện thoại", () => {
  it("chỉ gợi ý trùng cho người xem được cả hai hồ sơ; không lộ hồ sơ ngoài quyền", async () => {
    const forThao = (await thao.get("/api/v1/customers/cus_g2_long")).json().data;
    expect(forThao.duplicates).toEqual([]);
    expect(JSON.stringify(forThao)).not.toContain("Đỗ Thị Hằng");
    const forHoa = (await hoa.get("/api/v1/customers/cus_g2_long")).json().data;
    const dup = forHoa.duplicates.find((x: any) => x.other.id === "cus_g2_hang");
    expect(dup).toMatchObject({ shared_contact: true, match_on: "phone" });
    const list = (await hoa.get("/api/v1/customers/duplicates")).json().data;
    expect(list.some((x: any) => x.id === "dup_g2_long_hang")).toBe(true);
    expect((await thao.get("/api/v1/customers/duplicates")).json().data.some((x: any) => x.id === "dup_g2_long_hang")).toBe(false);
  });

  it("tạo khách trùng điện thoại: 409 gợi ý (chỉ hồ sơ đọc được); xác nhận thì tạo hồ sơ riêng, không tự hợp nhất", async () => {
    const body = { kind: "person", display_name: "Đỗ Minh Quân", region: "Hà Nội", contact: { phone: "0987 000 915", email: "dominhquan@mail.example" } };
    const r1 = await thao.post("/api/v1/customers", body, idem());
    expect(r1.statusCode).toBe(409);
    expect(r1.json().code).toBe("DUPLICATE_SUSPECTED");
    const cands = r1.json().safe_context.candidates;
    expect(cands.map((c: any) => c.customer_id)).toEqual(["cus_g2_long"]);
    expect(cands[0].shared_contact).toBe(true);
    expect(JSON.stringify(r1.json())).not.toContain("cus_g2_hang");
    const r2 = await thao.post("/api/v1/customers", { ...body, confirm_duplicates: true }, idem());
    expect(r2.statusCode).toBe(201);
    const newId = r2.json().data.id;
    const rows = await sql("SELECT id, merged_into_id FROM customers WHERE id = ANY($1)", [[newId, "cus_g2_long", "cus_g2_hang"]]);
    expect(rows).toHaveLength(3);
    expect(rows.every((x: any) => x.merged_into_id === null)).toBe(true);
    const cand = await sql("SELECT status, match_on, shared_contact FROM duplicate_candidates WHERE object_type = 'contact' AND (a_id = $1 OR b_id = $1)", [r2.json().data.contact_id]);
    expect(cand.length).toBe(2);
    expect(cand.every((c: any) => c.status === "open" && c.match_on === "phone" && c.shared_contact)).toBe(true);
    expect((await sql("SELECT count(*)::int AS n FROM merge_records WHERE merged_id = $1 OR primary_id = $1", [newId]))[0].n).toBe(0);
  });

  it("người không xem được hồ sơ trùng: không nhận gợi ý, không lộ tên/mã", async () => {
    const r = await ma.post("/api/v1/customers", { kind: "person", display_name: "Khách mới cùng số", contact: { phone: "0987000915" } }, idem());
    expect(r.statusCode).toBe(201);
    const s = JSON.stringify(r.json());
    expect(s).not.toContain("Long");
    expect(s).not.toContain("cus_g2");
    expect(r.json().data.suggested_duplicates).toBe(0);
  });

  it("hợp nhất cần quyền riêng; điện thoại dùng chung phải xác nhận rõ", async () => {
    const pv = await thao.get("/api/v1/customers/merge/preview?primary_id=cus_g2_long&merged_id=cus_g2_hang");
    expect(pv.statusCode).toBe(403);
    const v = (await hoa.get("/api/v1/customers/merge/preview?primary_id=cus_g2_long&merged_id=cus_g2_hang")).json().data;
    expect(v.shared_contact).toBe(true);
    const r = await hoa.post("/api/v1/customers/merge", { primary_id: "cus_g2_long", merged_id: "cus_g2_hang", reason: "Kiểm tra trùng", expected_versions: { primary: v.primary.version, merged: v.merged.version } }, idem());
    expect(r.statusCode).toBe(422);
    expect(r.json().field_errors.acknowledge_shared_contact).toBeTruthy();
    expect((await sql("SELECT merged_into_id FROM customers WHERE id = 'cus_g2_hang'"))[0].merged_into_id).toBeNull();
  });

  it("hợp nhất có kiểm soát giữ đồng ý liên hệ, trỏ quan hệ, ghi mapping; hồ sơ cũ trả 404", async () => {
    const a = await trung.post("/api/v1/customers", { kind: "person", display_name: "Khách Hợp Nhất", contact: { email: "hopnhat@mail.example" } }, idem());
    const b = await trung.post("/api/v1/customers", { kind: "person", display_name: "Khách Hợp Nhất", contact: { email: "hopnhat@mail.example", phone: "0988 111 222" }, confirm_duplicates: true }, idem());
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(201);
    const A = a.json().data.id;
    const B = b.json().data.id;
    expect((await trung.post(`/api/v1/customers/${B}/consents`, { channel: "email", purpose: "marketing", status: "granted", source: "Form hội thảo" }, idem())).statusCode).toBe(201);
    const pv = (await trung.get(`/api/v1/customers/merge/preview?primary_id=${A}&merged_id=${B}`)).json().data;
    expect(pv.affected.consents).toBe(1);
    const r = await trung.post("/api/v1/customers/merge", { primary_id: A, merged_id: B, reason: "Cùng một người, trùng email đã xác minh", expected_versions: { primary: pv.primary.version, merged: pv.merged.version }, field_choices: { display_name: "primary" } }, idem());
    expect(r.statusCode).toBe(200);
    expect((await trung.get(`/api/v1/customers/${B}`)).statusCode).toBe(404);
    const merged = (await trung.get(`/api/v1/customers/${A}`)).json().data;
    expect(merged.consents.some((c: any) => c.channel === "email" && c.purpose === "marketing" && c.status === "granted")).toBe(true);
    expect(merged.contacts).toHaveLength(2);
    const rec = await sql("SELECT object_type, primary_id, merged_id, reason FROM merge_records WHERE merged_id = $1", [B]);
    expect(rec).toEqual([{ object_type: "customer", primary_id: A, merged_id: B, reason: "Cùng một người, trùng email đã xác minh" }]);
  });
});

describe("AC20 thu hồi quyền hồ sơ rồi tìm kiếm", () => {
  it("chia sẻ cho phép đọc; thu hồi áp dụng ngay ở chi tiết, dòng thời gian, danh sách, tìm kiếm; đếm không rò rỉ", async () => {
    const search = async () => (await ma.get(`/api/v1/search?q=${encodeURIComponent("Hoàng Yến")}`)).json().data;
    const s0 = await search();
    expect(s0.groups.customer.total).toBe(0);
    expect(JSON.stringify(s0)).not.toContain("cus_hoangyen");
    const list0 = (await ma.get("/api/v1/customers?limit=200")).json().data.summary.total;

    await sql("INSERT INTO record_shares (id, tenant_id, object_type, object_id, member_id, access, reason, granted_by, granted_at) VALUES ('rs_g2t_yen', 'tn_taki', 'customer', 'cus_hoangyen', 'mem_minhanh', 'read', 'Hỗ trợ tư vấn doanh nghiệp', 'mem_hoa', '2026-11-23T02:00:00Z')");
    expect((await ma.get("/api/v1/customers/cus_hoangyen")).statusCode).toBe(200);
    expect((await ma.get("/api/v1/customers/cus_hoangyen/timeline")).statusCode).toBe(200);
    const s1 = await search();
    expect(s1.groups.customer.total).toBe(1);
    expect(s1.groups.customer.items[0].id).toBe("cus_hoangyen");
    const opp1 = (await ma.get("/api/v1/search?q=OPP-201")).json().data;
    expect(opp1.groups.opportunity.total).toBe(1);
    expect((await ma.get("/api/v1/customers?limit=200")).json().data.summary.total).toBe(list0 + 1);

    await sql("UPDATE record_shares SET revoked_at = '2026-11-23T02:31:00Z', revoked_by = 'mem_hoa' WHERE id = 'rs_g2t_yen'");
    const detail = await ma.get("/api/v1/customers/cus_hoangyen");
    expect(detail.statusCode).toBe(404);
    expect(JSON.stringify(detail.json())).not.toContain("Hoàng Yến");
    expect((await ma.get("/api/v1/customers/cus_hoangyen/timeline")).statusCode).toBe(404);
    const s2 = await search();
    expect(s2.groups.customer.total).toBe(0);
    expect(s2.total).toBe(s0.total);
    expect(JSON.stringify(s2)).not.toContain("cus_hoangyen");
    const opp2 = (await ma.get("/api/v1/search?q=OPP-201")).json().data;
    expect(opp2.groups.opportunity.total).toBe(0);
    expect((await ma.get("/api/v1/customers?limit=200")).json().data.summary.total).toBe(list0);
    expect((await ma.post("/api/v1/customers/cus_hoangyen/consents", { channel: "email", purpose: "care", status: "granted", source: "Thử sau thu hồi" }, idem())).statusCode).toBe(404);
  });
});

describe("Cách ly doanh nghiệp Beta", () => {
  it("tìm +84912000101 ở TAKI không lộ khách/lead Beta (cùng số); Beta cũng không thấy TAKI", async () => {
    for (const q of ["+84912000101", "0912 000 101"]) {
      const d = (await trung.get(`/api/v1/search?q=${encodeURIComponent(q)}`)).json().data;
      expect(d.interpreted.phone).toBe("+84912000101");
      expect(d.groups.customer.items.map((x: any) => x.id)).toContain("cus_minhan");
      expect(d.groups.lead.items.map((x: any) => x.id)).toContain("lead_101");
      const s = JSON.stringify(d);
      expect(s).not.toContain("cus_beta_1");
      expect(s).not.toContain("lead_beta_1");
      expect(s).not.toContain("Beta Một");
    }
    expect((await trung.get("/api/v1/customers/cus_beta_1")).statusCode).toBe(404);
    const beta = await t.login("an@beta.demo");
    const b = (await beta.get(`/api/v1/search?q=${encodeURIComponent("+84912000101")}`)).json().data;
    expect(b.groups.customer.items.map((x: any) => x.id)).toEqual(["cus_beta_1"]);
    expect(JSON.stringify(b)).not.toContain("cus_minhan");
    expect((await beta.get("/api/v1/customers/cus_minhan")).statusCode).toBe(404);
  });

  it("tạo khách ở TAKI trùng số với Beta chỉ gợi ý hồ sơ TAKI, không gợi ý chéo doanh nghiệp", async () => {
    const r = await trung.post("/api/v1/customers", { kind: "person", display_name: "Người dùng số tổng đài", contact: { phone: "0912 000 101" } }, idem());
    expect(r.statusCode).toBe(409);
    const ids = r.json().safe_context.candidates.map((c: any) => c.customer_id);
    expect(ids).toContain("cus_minhan");
    expect(ids).not.toContain("cus_beta_1");
  });
});

describe("CSKH chỉ thấy hồ sơ đã bàn giao", () => {
  it("danh sách, chi tiết và tìm kiếm của CSKH giới hạn ở hồ sơ được bàn giao", async () => {
    await sql(`INSERT INTO handoffs (id, tenant_id, opportunity_id, closure_id, customer_id, status, target_system, receiver_member_id, package, enrollment_state, created_by, created_at, sent_at, version)
      VALUES ('ho_g2t_101', 'tn_taki', 'opp_101', 'clo_101_won', 'cus_haidang', 'sent', 'cskh', 'mem_my', '{}'::jsonb, 'not_applicable', 'mem_minhanh', '2026-11-11T03:00:00Z', '2026-11-11T03:00:00Z', 1)
      ON CONFLICT (tenant_id, closure_id) DO UPDATE SET status = 'sent', receiver_member_id = 'mem_my'`);
    const my = await t.login("my@taki.demo");
    const list = (await my.get("/api/v1/customers?limit=200")).json().data.items.map((x: any) => x.id);
    expect(list).toContain("cus_haidang");
    expect(list).not.toContain("cus_minhan");
    const handed = await sql("SELECT DISTINCT customer_id FROM handoffs WHERE status <> 'not_sent' AND (receiver_member_id = 'mem_my' OR receiver_member_id IS NULL)");
    const allowed = new Set(handed.map((h: any) => h.customer_id));
    expect(list.every((id: string) => allowed.has(id))).toBe(true);
    const d = await my.get("/api/v1/customers/cus_haidang");
    expect(d.statusCode).toBe(200);
    expect(d.json().data.contacts[0].contact_masked).toBe(false);
    expect((await my.get("/api/v1/customers/cus_minhan")).statusCode).toBe(404);
    const s = (await my.get(`/api/v1/search?q=${encodeURIComponent("Minh An")}`)).json().data;
    expect(s.groups.customer.total).toBe(0);
  });
});

describe("Quyền liên hệ theo kênh và mục đích", () => {
  it("rút lại đồng ý: thêm suppression trước, giữ lịch sử, outbox ConsentRevoked, audit; kiểm tra lại cho kết quả chặn", async () => {
    const r = await ma.post("/api/v1/customers/cus_minhan/consents", { contact_id: "con_an", channel: "email", purpose: "care", status: "withdrawn", source: "Khách gọi điện yêu cầu ngừng email" }, idem());
    expect(r.statusCode).toBe(201);
    const { consent_id, suppression_id } = r.json().data;
    expect(suppression_id).toBeTruthy();
    const sup = (await sql("SELECT created_at FROM suppressions WHERE id = $1", [suppression_id]))[0];
    const con = (await sql("SELECT recorded_at, revoked_at FROM consents WHERE id = $1", [consent_id]))[0];
    expect(new Date(sup.created_at).getTime()).toBeLessThanOrEqual(new Date(con.recorded_at).getTime());
    expect(con.revoked_at).toBeTruthy();
    expect((await sql("SELECT superseded_at FROM consents WHERE id = 'cst_an_email_care'"))[0].superseded_at).toBeTruthy();
    expect((await sql("SELECT count(*)::int AS n FROM outbox_events WHERE type = 'ConsentRevoked' AND aggregate_id = 'cus_minhan'"))[0].n).toBeGreaterThan(0);
    expect((await sql("SELECT count(*)::int AS n FROM audit_events WHERE action = 'consent.revoke' AND object_id = 'cus_minhan'"))[0].n).toBe(1);
    const c = (await ma.get("/api/v1/customers/cus_minhan/consents")).json().data;
    const cell = c.matrix.find((m: any) => m.contact_id === "con_an" && m.channel === "email" && m.purpose === "care");
    expect(cell.allowed).toBe(false);
    expect(cell.suppressed).toBe(true);
    expect(c.history.filter((h: any) => h.contact_id === "con_an" && h.channel === "email" && h.purpose === "care")).toHaveLength(2);
  });
});

describe("M25 tái mua và gia hạn", () => {
  it("danh sách quyền lợi sắp hết hạn có tín hiệu, hỗ trợ, kiểm tra tránh liên hệ", async () => {
    const d = (await thao.get("/api/v1/renewals")).json().data;
    const chau = d.items.find((i: any) => i.id === "ent_minhchau_community");
    expect(chau).toBeTruthy();
    expect(chau.ends_on).toBe("2026-12-10");
    expect(chau.days_left).toBe(17);
    expect(chau.original_opportunity.code).toBe("OPP-090");
    expect(chau.contact_check.email_marketing.allowed).toBe(false);
    expect(chau.contact_check.phone_care.allowed).toBe(true);
    expect(chau.action.key).toBe("create_renewal");
    const yen = d.items.find((i: any) => i.id === "ent_g2_hoangyen_aiowner");
    expect(yen.support.blocked).toBe(true);
    expect(yen.action.key).toBe("resolve_support");
    expect((await ma.get("/api/v1/renewals")).json().data.items.some((i: any) => i.id === "ent_minhchau_community")).toBe(false);
  });

  it("tạo cơ hội MỚI gắn cơ hội gốc, không sửa cơ hội cũ; gửi lại cùng khoá trả cùng id; không tạo trùng", async () => {
    const before = (await sql("SELECT version, amount::text AS amount, agreed_amount::text AS agreed, status, updated_at FROM opportunities WHERE id = 'opp_190'"))[0];
    const body = { original_opportunity_id: "opp_190", product_id: "prd_community", reason: "Gia hạn cộng đồng trước 10/12/2026", next_action: "Gọi tư vấn gia hạn", next_action_due_at: "2026-11-25T03:00:00Z" };
    const key = idem();
    const r = await thao.post("/api/v1/renewals", body, key);
    expect(r.statusCode).toBe(201);
    const oppId = r.json().data.opportunity_id;
    expect(oppId).not.toBe("opp_190");
    const again = await thao.post("/api/v1/renewals", body, key);
    expect(again.json().data.opportunity_id).toBe(oppId);
    const created = (await sql("SELECT original_opportunity_id, renewal_reason, status, customer_id, product_interest, amount::text AS amount FROM opportunities WHERE id = $1", [oppId]))[0];
    expect(created).toMatchObject({ original_opportunity_id: "opp_190", status: "open", customer_id: "cus_minhchau", product_interest: "prd_community" });
    expect(created.renewal_reason).toContain("Gia hạn");
    const after = (await sql("SELECT version, amount::text AS amount, agreed_amount::text AS agreed, status, updated_at FROM opportunities WHERE id = 'opp_190'"))[0];
    expect(after).toEqual(before);
    const dup = await thao.post("/api/v1/renewals", body, idem());
    expect(dup.statusCode).toBe(409);
    expect(dup.json().safe_context.existing_opportunity_id).toBe(oppId);
    const list = (await thao.get("/api/v1/renewals")).json().data.items.find((i: any) => i.id === "ent_minhchau_community");
    expect(list.renewal_opportunity.id).toBe(oppId);
  });

  it("kiểm tra danh sách chặn: liên hệ tiếp thị email bị chặn", async () => {
    const r = await thao.post("/api/v1/renewals", { original_opportunity_id: "opp_190", product_id: "prd_community", reason: "Gửi email ưu đãi gia hạn", next_action: "Gửi email ưu đãi", next_action_due_at: "2026-11-25T03:00:00Z", contact_channel: "email", contact_purpose: "marketing", allow_parallel: true }, idem());
    expect(r.statusCode).toBe(422);
    expect(r.json().code).toBe("CONTACT_SUPPRESSED");
  });

  it("sự cố hỗ trợ đang mở chặn bán thêm theo chính sách", async () => {
    const r = await thao.post("/api/v1/renewals", { original_opportunity_id: "opp_201", product_id: "prd_10x_sales", reason: "Bán thêm khoá 10X Sales", next_action: "Gọi tư vấn", next_action_due_at: "2026-11-25T03:00:00Z" }, idem());
    expect(r.statusCode).toBe(409);
    expect(r.json().safe_context.blocking_cases[0].code).toBe("HT-001");
    expect((await sql("SELECT count(*)::int AS n FROM opportunities WHERE original_opportunity_id = 'opp_201'"))[0].n).toBe(0);
  });
});

describe("M11 phân khúc khách hàng", () => {
  it("quyền dùng private/team/tenant; số khớp theo phạm vi người xem, tổng chỉ cho phạm vi toàn doanh nghiệp", async () => {
    const forTrung = (await trung.get("/api/v1/segments")).json().data;
    const hnT = forTrung.find((s: any) => s.id === "seg_g2_hn_ai");
    expect(hnT.total_count).toBe(hnT.visible_count);
    expect(hnT.visible_count).toBeGreaterThan(0);
    const forMa = (await ma.get("/api/v1/segments")).json().data;
    const ids = forMa.map((s: any) => s.id);
    expect(ids).toContain("seg_g2_hn_ai");
    expect(ids).not.toContain("seg_g2_b2b_priority");
    expect(ids).not.toContain("seg_g2_b2c_renewal");
    const hnM = forMa.find((s: any) => s.id === "seg_g2_hn_ai");
    expect(hnM.total_count).toBeNull();
    expect(hnM.visible_count).toBeLessThan(hnT.visible_count);
    expect((await ma.get("/api/v1/segments/seg_g2_b2b_priority")).statusCode).toBe(404);
    const detail = (await ma.get("/api/v1/segments/seg_g2_hn_ai")).json().data;
    expect(detail.members.every((m: any) => m.owner?.id === "mem_minhanh" || m.id === "cus_minhan" || m.id === "cus_anphat" || m.id === "cus_binhminh")).toBe(true);
    expect(detail.eligibility.note).toContain("Ước tính");
  });

  it("xem trước điều kiện AND/OR chỉ đếm khách đọc được; trường không cho phép bị từ chối", async () => {
    const def = { op: "or", conditions: [{ field: "region", op: "eq", value: "Hà Nội" }, { op: "and", conditions: [{ field: "kind", op: "eq", value: "organization" }, { field: "has_open_opportunity", op: "eq", value: true }] }] };
    const a = (await ma.post("/api/v1/segments/preview", { kind: "dynamic", definition: def })).json().data;
    const b = (await trung.post("/api/v1/segments/preview", { kind: "dynamic", definition: def })).json().data;
    expect(a.matched_visible).toBeGreaterThan(0);
    expect(b.matched_visible).toBeGreaterThan(a.matched_visible);
    expect(a.sample.every((s: any) => s.link.startsWith("/customers/"))).toBe(true);
    const bad = await trung.post("/api/v1/segments/preview", { kind: "dynamic", definition: { op: "and", conditions: [{ field: "password_hash", op: "eq", value: "x" }] } });
    expect(bad.statusCode).toBe(422);
  });

  it("lưu phân khúc động và tính lại theo lịch; người không có quyền không lưu được", async () => {
    const no = await ma.post("/api/v1/segments", { name: "Thử của sales", kind: "dynamic", visibility: "private", definition: { op: "and", conditions: [{ field: "region", op: "eq", value: "Hà Nội" }] } }, idem());
    expect(no.statusCode).toBe(403);
    const r = await hoa.post("/api/v1/segments", { name: "Khách B2C Hà Nội", kind: "dynamic", visibility: "team", refresh_schedule: "hourly", definition: { op: "and", conditions: [{ field: "segment", op: "eq", value: "B2C" }, { field: "region", op: "eq", value: "Hà Nội" }] } }, idem());
    expect(r.statusCode).toBe(201);
    const sid = r.json().data.id;
    const first = (await sql("SELECT last_computed_at, match_count FROM customer_segments WHERE id = $1", [sid]))[0];
    expect(first.match_count).toBeGreaterThan(0);
    await sql("UPDATE customers SET region = 'Hà Nội' WHERE id = 'cus_g2_huongsen'");
    t.clock.advance(61);
    await tickScheduler(t.deps);
    const second = (await sql("SELECT last_computed_at, match_count FROM customer_segments WHERE id = $1", [sid]))[0];
    expect(new Date(second.last_computed_at).getTime()).toBeGreaterThan(new Date(first.last_computed_at).getTime());
    expect(second.match_count).toBe(first.match_count + 1);
    expect((await thao.get(`/api/v1/segments/${sid}`)).statusCode).toBe(200);
    expect((await ma.get(`/api/v1/segments/${sid}`)).statusCode).toBe(404);
  });
});

describe("M10 doanh nghiệp và người liên hệ", () => {
  it("một danh tính nhiều quan hệ có thời hạn; quan hệ hết hạn được đánh dấu", async () => {
    const acc = (await ma.get("/api/v1/accounts/acc_minhan")).json().data;
    expect(acc.branches.map((b: any) => b.id)).toContain("acc_minhan_hcm");
    const trangRels = acc.relations.filter((r: any) => r.contact.id === "con_trang");
    expect(trangRels.length).toBe(2);
    const tam = (await trung.get("/api/v1/accounts/acc_g2_phuthinh")).json().data.relations.find((r: any) => r.contact.id === "con_g2_tam");
    expect(tam.other_relations.map((o: any) => o.account_id)).toContain("acc_g2_tanviet");
    const rel = (await sql("SELECT id, version FROM account_contacts WHERE id = 'ac_trang_hcm'"))[0];
    const r = await ma.patch(`/api/v1/account-contacts/${rel.id}`, { expected_version: rel.version, valid_to: "2026-11-20" }, idem());
    expect(r.statusCode).toBe(200);
    const after = (await ma.get("/api/v1/accounts/acc_minhan")).json().data.relations.find((x: any) => x.id === "ac_trang_hcm");
    expect(after.state).toBe("expired");
  });
});
