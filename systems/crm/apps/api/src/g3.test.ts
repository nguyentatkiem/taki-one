/**
 * Test nhóm G3 (Pipeline và cơ hội): M12 board/danh sách, M13 chi tiết, M14 cấu hình, M22 chốt/mở lại.
 * Nghiệm thu: AC08 (chuyển giai đoạn thiếu điều kiện), AC09 (hai người cùng sửa), AC13 (thắng nhưng chưa thu), AC27 (mở lại cơ hội thắng).
 * Quyền: sales không sửa cơ hội người khác, tài chính chỉ đọc, đếm/tổng board không rò rỉ; cấu hình không xoá giai đoạn đang dùng.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";
import { approvalHandler, type ApprovalRow } from "./lib/approvals";

let t: TestApp;
let ma: Agent; // Minh Anh · sales B2B
let hung: Agent; // Đức Hùng · trưởng nhóm B2B
let trung: Agent; // Đức Trung · giám đốc kinh doanh
let tuan: Agent; // Quốc Tuấn · sales B2B
let linh: Agent; // Khánh Linh · tài chính

const T = "tn_taki";
const future = (days: number, hhmm = "10:00") => new Date(Date.parse(`2026-11-${String(23 + days).padStart(2, "0")}T${hhmm}:00+07:00`)).toISOString();

async function detail(a: Agent, id: string) {
  const r = await a.get(`/api/v1/opportunities/${id}`);
  return { status: r.statusCode, body: r.json() };
}

async function sql<T = any>(text: string, params: unknown[] = []): Promise<T[]> {
  return t.db.tenantTx(T, async (q) => (await q.query<any>(text, params)).rows as T[]);
}

beforeAll(async () => {
  t = await createTestApp();
  ma = await t.login("minhanh@taki.demo");
  hung = await t.login("hung@taki.demo");
  trung = await t.login("trung@taki.demo");
  tuan = await t.login("tuan@taki.demo");
  linh = await t.login("linh@taki.demo");
});
afterAll(async () => {
  await t.close();
});

describe("M12 pipeline: board, danh sách và quyền đếm/tổng", () => {
  it("board B2B của sales chỉ gồm cơ hội đọc được; tổng cột khớp danh sách thẻ, không rò rỉ cơ hội người khác", async () => {
    const r = await ma.get("/api/v1/opportunities?pipeline_id=pl_b2b&view=board");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.pipeline.id).toBe("pl_b2b");
    const cards = d.columns.flatMap((c: any) => c.items);
    expect(cards.length).toBeGreaterThan(0);
    for (const c of cards) expect(c.owner.id).toBe("mem_minhanh");
    expect(cards.some((c: any) => c.id === "opp_g3_110")).toBe(false); // của Quốc Tuấn
    expect(cards.some((c: any) => c.id === "opp_109")).toBe(false);
    for (const col of d.columns) {
      expect(col.count).toBe(col.items.length);
      const sum = col.items.reduce((a: number, i: any) => a + Number((col.is_won ? i.agreed_amount : i.amount) ?? 0), 0);
      expect(Number(col.total_amount)).toBe(sum);
    }
    const open = cards.filter((c: any) => c.status === "open");
    expect(d.totals.open_count).toBe(open.length);
    expect(Number(d.totals.open_amount)).toBe(open.reduce((a: number, i: any) => a + Number(i.amount ?? 0), 0));
    // Thẻ có bước tiếp, tuổi, rủi ro, trạng thái hiển thị; OPP-102 có báo giá chờ duyệt
    const o102 = cards.find((c: any) => c.id === "opp_102");
    expect(o102.display_status.key).toBe("pending_approval");
    expect(o102.next_action).toBe("Duyệt báo giá Q-102 / v3");
    expect(o102.age_days).toBeGreaterThanOrEqual(0);
    const o104 = cards.find((c: any) => c.id === "opp_104");
    expect(o104.risks.map((x: any) => x.key)).toContain("next_action_overdue");
    expect(o104.status).toBe("open"); // cảnh báo không tự đổi thành mất
  });

  it("giám đốc thấy toàn bộ; tổng của sales nhỏ hơn hoặc bằng tổng toàn doanh nghiệp", async () => {
    const all = (await trung.get("/api/v1/opportunities?pipeline_id=pl_b2b")).json().data;
    const mine = (await ma.get("/api/v1/opportunities?pipeline_id=pl_b2b")).json().data;
    expect(all.totals.open_count).toBeGreaterThan(mine.totals.open_count);
    expect(all.columns.flatMap((c: any) => c.items).some((c: any) => c.id === "opp_g3_110")).toBe(true);
  });

  it("danh sách có phân trang, sắp xếp và tổng theo bộ lọc; lọc theo người phụ trách", async () => {
    const r = await trung.get("/api/v1/opportunities?pipeline_id=pl_b2b&view=list&sort=-amount&limit=5&owner=mem_tuan");
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.data.rows.length).toBeLessThanOrEqual(5);
    expect(body.page.total).toBe(body.data.totals.open_count + body.data.totals.won_count + body.data.totals.lost_count);
    for (const row of body.data.rows) expect(row.owner.id).toBe("mem_tuan");
    const amounts = body.data.rows.map((x: any) => Number(x.amount ?? -1));
    expect([...amounts].sort((a, b) => b - a)).toEqual(amounts);
  });

  it("tài chính chỉ thấy cơ hội đã thắng; quản trị kỹ thuật không xem được pipeline", async () => {
    const d = (await linh.get("/api/v1/opportunities?pipeline_id=pl_b2c")).json().data;
    const cards = d.columns.flatMap((c: any) => c.items);
    expect(d.totals.open_count).toBe(0);
    for (const c of cards) expect(c.status).toBe("won");
    const huy = await t.login("huy@taki.demo");
    expect((await huy.get("/api/v1/opportunities")).statusCode).toBe(403);
  });
});

describe("M13 chi tiết và tạo cơ hội", () => {
  it("chi tiết OPP-102: khách, giá trị trước thuế, tiêu chí giai đoạn tiếp, cảnh báo báo giá chờ duyệt, thanh toán chỉ đọc", async () => {
    const { status, body } = await detail(ma, "opp_102");
    expect(status).toBe(200);
    const d = body.data;
    expect(d.customer.display_name).toBe("Công ty Minh An");
    expect(d.amount).toBe("80000000");
    expect(d.stage.name).toBe("Báo giá");
    expect(d.decision_maker.display_name).toBe("Phạm Văn An");
    expect(d.next_stage.name).toBe("Đàm phán");
    expect(d.alerts.some((a: any) => a.text.includes("Q-102 v3 chờ duyệt"))).toBe(true);
    expect(d.quotes[0].versions.map((v: any) => v.status)).toEqual(["superseded", "issued", "pending_approval"]);
    expect(d.collection.read_only).toBe(true);
    expect(d.collection.label).toBe("Chưa có đơn hàng");
    expect(d.permissions.edit).toBe(true);
    expect(d.permissions.reopen).toBe(false);
  });

  it("ngoài phạm vi trả 404 (không lộ tồn tại)", async () => {
    expect((await detail(ma, "opp_g3_110")).status).toBe(404);
    expect((await detail(ma, "opp_khong_co")).status).toBe(404);
  });

  it("tạo cơ hội: bắt buộc bước tiếp có hạn; khách ngoài phạm vi 404; thành công cấp mã mới", async () => {
    const base = { customer_id: "cus_minhan", pipeline_id: "pl_b2b", name: "Coaching AI chi nhánh", product_interest: "prd_coaching_ai", amount: "60000000", expected_close_date: "2027-01-30" };
    const miss = await ma.post("/api/v1/opportunities", base, idem());
    expect(miss.statusCode).toBe(422);
    expect(Object.keys(miss.json().field_errors)).toEqual(expect.arrayContaining(["next_action", "next_action_due_at"]));
    const out = await ma.post("/api/v1/opportunities", { ...base, customer_id: "cus_g3_namson", next_action: "Gọi khách", next_action_due_at: future(2) }, idem());
    expect(out.statusCode).toBe(404);
    const key = idem();
    const ok = await ma.post("/api/v1/opportunities", { ...base, next_action: "Gửi khảo sát nhu cầu", next_action_due_at: future(2) }, key);
    expect(ok.statusCode).toBe(201);
    expect(ok.json().data.code).toMatch(/^OPP-\d+$/);
    const again = await ma.post("/api/v1/opportunities", { ...base, next_action: "Gửi khảo sát nhu cầu", next_action_due_at: future(2) }, key);
    expect(again.json().data.id).toBe(ok.json().data.id);
    const d = (await detail(ma, ok.json().data.id)).body.data;
    expect(d.stage.name).toBe("Discovery");
    expect(d.owner.id).toBe("mem_minhanh");
  });
});

describe("AC08 chuyển giai đoạn thiếu điều kiện", () => {
  it("máy chủ từ chối, nêu rõ trường còn thiếu, cơ hội giữ nguyên giai đoạn và phiên bản", async () => {
    const before = (await detail(ma, "opp_104")).body.data;
    expect(before.stage.name).toBe("Giải pháp");
    const quoteStage = before.stages.find((s: any) => s.name === "Báo giá");
    const r = await ma.post("/api/v1/opportunities/opp_104/transition", { to_stage_id: quoteStage.id, expected_version: before.version }, idem());
    expect(r.statusCode).toBe(422);
    expect(r.json().code).toBe("STAGE_GATE_FAILED");
    expect(r.json().safe_context.missing.map((m: any) => m.key)).toContain("valid_quote");
    const after = (await detail(ma, "opp_104")).body.data;
    expect(after.stage.id).toBe(before.stage.id);
    expect(after.version).toBe(before.version);
    expect(after.stage_history.length).toBe(before.stage_history.length);
  });

  it("đủ điều kiện thì chuyển được, ghi lịch sử + outbox OpportunityStageChanged; kéo sang Thắng phải qua màn chốt", async () => {
    const d = (await detail(ma, "opp_105")).body.data;
    const qualified = d.stages.find((s: any) => s.name === "Đủ điều kiện");
    expect(qualified.missing).toEqual([]);
    const r = await ma.post("/api/v1/opportunities/opp_105/transition", { to_stage_id: qualified.id, expected_version: d.version }, idem());
    expect(r.statusCode).toBe(200);
    expect(r.json().data.version).toBe(d.version + 1);
    const ev = await sql("SELECT type, payload FROM outbox_events WHERE aggregate_id = 'opp_105' AND type = 'OpportunityStageChanged' ORDER BY occurred_at DESC LIMIT 1");
    expect(ev[0].payload.to_stage_id).toBe(qualified.id);
    const won = d.stages.find((s: any) => s.is_won);
    const w = await ma.post("/api/v1/opportunities/opp_105/transition", { to_stage_id: won.id, expected_version: d.version + 1 }, idem());
    expect(w.statusCode).toBe(409);
    expect(w.json().safe_context.use_close).toBe(true);
  });
});

describe("AC09 hai người cùng sửa cơ hội", () => {
  it("phiên bản cũ bị 409 kèm bản mới nhất; không ghi đè im lặng", async () => {
    const a = (await detail(ma, "opp_102")).body.data;
    const b = (await detail(hung, "opp_102")).body.data;
    expect(a.version).toBe(b.version);
    const r1 = await ma.patch("/api/v1/opportunities/opp_102", { expected_version: a.version, next_action: "Gọi anh An xác nhận lịch ký", next_action_due_at: future(1, "15:00") }, idem());
    expect(r1.statusCode).toBe(200);
    const r2 = await hung.patch("/api/v1/opportunities/opp_102", { expected_version: b.version, amount: "70000000" }, idem());
    expect(r2.statusCode).toBe(409);
    expect(r2.json().code).toBe("VERSION_CONFLICT");
    expect(r2.json().current_version).toBe(a.version + 1);
    expect(r2.json().safe_context.latest.next_action).toBe("Gọi anh An xác nhận lịch ký");
    const now = (await detail(hung, "opp_102")).body.data;
    expect(now.amount).toBe("80000000");
    // Giải quyết: tải bản mới rồi sửa lại
    const r3 = await hung.patch("/api/v1/opportunities/opp_102", { expected_version: now.version, amount: "78000000" }, idem());
    expect(r3.statusCode).toBe(200);
  });

  it("PATCH không nhận giai đoạn, trạng thái, giá trị chốt hay tiền thu", async () => {
    const d = (await detail(ma, "opp_108")).body.data;
    for (const body of [{ stage_id: "stg_b2b_quote" }, { status: "won" }, { agreed_amount: "25000000" }, { net_received: "1" }]) {
      const r = await ma.patch("/api/v1/opportunities/opp_108", { expected_version: d.version, ...body }, idem());
      expect(r.statusCode).toBe(422);
    }
    expect((await detail(ma, "opp_108")).body.data.version).toBe(d.version);
  });
});

describe("Quyền bản ghi", () => {
  it("sales không sửa cơ hội của người khác (404 ngoài phạm vi; 403 khi chỉ được chia sẻ xem)", async () => {
    const r = await ma.patch("/api/v1/opportunities/opp_109", { expected_version: 5, next_action: "Thử sửa" }, idem());
    expect(r.statusCode).toBe(404);
    await sql("INSERT INTO record_shares (id, tenant_id, object_type, object_id, member_id, access, reason, granted_by, granted_at) VALUES ('rs_g3_test', $1, 'opportunity', 'opp_109', 'mem_minhanh', 'read', 'Hỗ trợ đàm phán', 'mem_hung', $2)", [T, t.clock.nowIso()]);
    const d = await detail(ma, "opp_109");
    expect(d.status).toBe(200);
    expect(d.body.data.permissions.edit).toBe(false);
    const w = await ma.patch("/api/v1/opportunities/opp_109", { expected_version: d.body.data.version, next_action: "Thử sửa" }, idem());
    expect(w.statusCode).toBe(403);
    const tr = await ma.post("/api/v1/opportunities/opp_109/transition", { to_stage_id: "stg_b2b_quote", expected_version: d.body.data.version }, idem());
    expect(tr.statusCode).toBe(403);
  });

  it("tài chính chỉ đọc cơ hội đã thắng; không sửa, không chuyển, không chốt; cơ hội mở 404", async () => {
    const d = await detail(linh, "opp_202");
    expect(d.status).toBe(200);
    expect(d.body.data.status).toBe("won");
    expect(d.body.data.permissions.edit).toBe(false);
    expect((await linh.patch("/api/v1/opportunities/opp_202", { expected_version: d.body.data.version, name: "Sửa" }, idem())).statusCode).toBe(403);
    expect((await linh.post("/api/v1/opportunities/opp_202/reopen", { expected_version: d.body.data.version, reason: "Thử mở lại" }, idem())).statusCode).toBe(403);
    expect((await detail(linh, "opp_104")).status).toBe(404);
  });
});

describe("AC13 chốt thắng nhưng chưa thanh toán", () => {
  it("không có bằng chứng thì không chốt thắng được", async () => {
    const d = (await detail(ma, "opp_108")).body.data;
    const r = await ma.post("/api/v1/opportunities/opp_108/close", { outcome: "won", expected_version: d.version }, idem());
    expect(r.statusCode).toBe(422);
    expect(r.json().code).toBe("WON_EVIDENCE_REQUIRED");
  });

  it("OPP có báo giá khách chấp nhận nhưng chưa thu: chốt thắng → Thắng + Chưa thu; không ghi đã thu, không cấp quyền học", async () => {
    const created = await ma.post("/api/v1/opportunities", { customer_id: "cus_haidang", pipeline_id: "pl_b2b", name: "Workshop AI quản lý", product_interest: "prd_workshop", amount: "25000000", expected_close_date: "2026-12-15", next_action: "Gửi hợp đồng", next_action_due_at: future(1) }, idem());
    const oppId = created.json().data.id;
    const now = t.clock.nowIso();
    await sql("INSERT INTO quotes (id, tenant_id, code, opportunity_id, customer_id, currency, owner_id, current_version_id, created_at, updated_at, version) VALUES ('quo_g3_t1', $1, 'Q-G3T1', $2, 'cus_haidang', 'VND', 'mem_minhanh', 'qv_g3_t1', $3, $3, 1)", [T, oppId, now]);
    await sql(
      `INSERT INTO quote_versions (id, tenant_id, quote_id, version_no, status, currency, subtotal, discount_total, discount_pct, net_before_tax, tax_state, tax_amount, total, valid_until, approval_tier, content_hash, prepared_by, submitted_at, approved_at, issued_at, accepted_at, acceptance_evidence, created_at, updated_at, version)
       VALUES ('qv_g3_t1', $1, 'quo_g3_t1', 1, 'accepted', 'VND', 25000000, 0, 0, 25000000, 'configured', 2500000, 27500000, '2026-12-31', 'none', 'sha256:test', 'mem_minhanh', $2, $2, $2, $2, '{"kind":"customer_email","note":"Khách xác nhận qua email"}', $2, $2, 1)`,
      [T, now]
    );
    const d = (await detail(ma, oppId)).body.data;
    const bad = await ma.post(`/api/v1/opportunities/${oppId}/close`, { outcome: "won", expected_version: d.version, agreed_amount: "30000000" }, idem());
    expect(bad.statusCode).toBe(422);
    const r = await ma.post(`/api/v1/opportunities/${oppId}/close`, { outcome: "won", expected_version: d.version, quote_version_id: "qv_g3_t1" }, idem());
    expect(r.statusCode).toBe(200);
    const won = r.json().data;
    expect(won.status).toBe("won");
    expect(won.agreed_amount).toBe("25000000");
    expect(won.collection.state).not.toBe("paid");
    const ev = await sql("SELECT payload FROM outbox_events WHERE aggregate_id = $1 AND type = 'OpportunityWon'", [oppId]);
    expect(ev).toHaveLength(1);
    expect(ev[0].payload).toMatchObject({ opportunity_id: oppId, closure_id: won.closure_id, opportunity_version: won.version, agreed_amount: "25000000", currency: "VND", customer_id: "cus_haidang" });
    await t.drain();
    const after = (await detail(ma, oppId)).body.data;
    expect(after.status_label).toBe("Thắng");
    expect(["no_order", "order_pending", "unpaid", "not_linked"]).toContain(after.collection.state);
    expect(after.collection.label).toMatch(/^(Chưa có đơn hàng|Chưa thu|Đơn hàng đang chờ tạo|Chưa liên kết thanh toán)$/);
    const paid = await sql("SELECT ps.net_received FROM payment_snapshots ps JOIN order_links ol ON ol.id = ps.order_link_id WHERE ol.opportunity_id = $1", [oppId]);
    for (const p of paid) expect(Number(p.net_received)).toBe(0);
    expect(await sql("SELECT 1 FROM payment_events pe JOIN order_links ol ON ol.id = pe.order_link_id WHERE ol.opportunity_id = $1", [oppId])).toHaveLength(0);
    const ho = await sql("SELECT enrollment_state FROM handoffs WHERE opportunity_id = $1", [oppId]);
    for (const h of ho) expect(h.enrollment_state).not.toBe("granted");
    const clo = await sql("SELECT outcome, amount::text AS amount FROM opportunity_closures WHERE opportunity_id = $1", [oppId]);
    expect(clo).toEqual([{ outcome: "won", amount: "25000000.00" }]);
  });

  it("OPP-202 thắng 20/11 vẫn hiển thị trạng thái thu tiền đọc từ nguồn, không phải đã thu", async () => {
    const duc = await t.login("duc@taki.demo");
    const d = (await detail(duc, "opp_202")).body.data;
    expect(d.status).toBe("won");
    expect(d.collection.state).not.toBe("paid");
  });

  it("bằng chứng thắng được trưởng nhóm duyệt (handler won_evidence) thì chốt thắng được; người phụ trách không tự duyệt", async () => {
    const d = (await detail(ma, "opp_108")).body.data;
    const r = await ma.post("/api/v1/opportunities/opp_108/won-evidence", { expected_version: d.version, evidence_note: "Biên bản xác nhận đặt lịch workshop do anh An ký", amount: "25000000" }, idem());
    expect(r.statusCode).toBe(201);
    const aprId = r.json().data.approval_id;
    expect(r.json().data.approvers.map((m: any) => m.id)).toContain("mem_hung");
    const blocked = await ma.post("/api/v1/opportunities/opp_108/close", { outcome: "won", expected_version: d.version }, idem());
    expect(blocked.statusCode).toBe(422);
    expect(blocked.json().safe_context.pending_approval_id).toBe(aprId);
    const h = approvalHandler("won_evidence")!;
    expect(h).toBeTruthy();
    // Giả lập route quyết định chung (G5): kiểm, chặn tự duyệt, áp dụng trong cùng transaction
    await t.db.tenantTx(T, async (q) => {
      const row = (await q.query<ApprovalRow>("SELECT * FROM approval_requests WHERE id = $1", [aprId])).rows[0];
      await h.check(q, row);
      expect(await h.author!(q, row)).toBe("mem_minhanh");
      expect(row.approver_member_ids).not.toContain("mem_minhanh");
      await q.query("UPDATE approval_requests SET status = 'approved', decided_by = 'mem_hung', decided_at = $2, version = version + 1 WHERE id = $1", [aprId, t.clock.nowIso()]);
      await h.apply(q, row, "approved", { member_id: "mem_hung", now: t.clock.nowIso(), trace_id: "trc_test", reason: "Đủ căn cứ" });
    });
    const d2 = (await detail(ma, "opp_108")).body.data;
    expect(d2.version).toBe(d.version + 1);
    expect(d2.won_evidence.approved_by).toBe("mem_hung");
    const ok = await ma.post("/api/v1/opportunities/opp_108/close", { outcome: "won", expected_version: d2.version, agreed_amount: "25000000" }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.evidence_kind).toBe("approved_evidence");
  });
});

describe("Chốt mất", () => {
  it("bắt buộc lý do + ghi chú, đối thủ khi lý do yêu cầu; lead rác chỉ dùng khi chưa qua bước đầu", async () => {
    const d = (await detail(tuan, "opp_g3_111")).body.data;
    const r1 = await tuan.post("/api/v1/opportunities/opp_g3_111/close", { outcome: "lost", expected_version: d.version }, idem());
    expect(r1.statusCode).toBe(422);
    expect(Object.keys(r1.json().field_errors)).toEqual(expect.arrayContaining(["reason_code", "note"]));
    const r2 = await tuan.post("/api/v1/opportunities/opp_g3_111/close", { outcome: "lost", expected_version: d.version, reason_code: "competitor", note: "Khách chọn đơn vị khác" }, idem());
    expect(r2.json().field_errors.competitor).toBeTruthy();
    const r3 = await tuan.post("/api/v1/opportunities/opp_g3_111/close", { outcome: "lost", expected_version: d.version, reason_code: "not_qualified", note: "Không có nhu cầu" }, idem());
    expect(r3.statusCode).toBe(422);
    const ok = await tuan.post("/api/v1/opportunities/opp_g3_111/close", { outcome: "lost", expected_version: d.version, reason_code: "competitor", note: "Khách chọn đơn vị khác", competitor: "Đơn vị X (mô phỏng)", next_plan: "Hẹn lại quý 2" }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.counts_in_win_rate).toBe(true);
    const ev = await sql("SELECT payload FROM outbox_events WHERE aggregate_id = 'opp_g3_111' AND type = 'OpportunityLost'");
    expect(ev[0].payload.reason_code).toBe("competitor");
    const junk = (await detail(tuan, "opp_g3_110")).body.data;
    const nq = await tuan.post("/api/v1/opportunities/opp_g3_110/close", { outcome: "lost", expected_version: junk.version, reason_code: "not_qualified", note: "Đăng ký nhầm, không có nhu cầu" }, idem());
    expect(nq.statusCode).toBe(200);
    expect(nq.json().data.counts_in_win_rate).toBe(false);
  });
});

describe("AC27 mở lại cơ hội thắng", () => {
  it("cần quyền và lý do; giữ lịch sử lần đóng; snapshot dự báo cũ không bị sửa", async () => {
    const snapLines = [{ opportunity_id: "opp_101", code: "OPP-101", stage_name: "Thắng", probability: "100", amount: "75000000" }];
    await sql("INSERT INTO forecast_snapshots (id, tenant_id, period, team_id, owner_id, definition_version, open_total, weighted_total, commit_total, won_total, target, currency, lines, note, taken_by, taken_at) VALUES ('fs_g3_test', $1, '2026-11', 'team_b2b', NULL, 'forecast_v1', 0, 0, NULL, 75000000, NULL, 'VND', $2, 'Snapshot kiểm thử G3', 'mem_trung', $3)", [T, JSON.stringify(snapLines), t.clock.nowIso()]);
    const before = await sql("SELECT won_total::text, lines FROM forecast_snapshots WHERE id = 'fs_g3_test'");
    const oldClosure = await sql("SELECT * FROM opportunity_closures WHERE id = 'clo_101_won'");
    const d = (await detail(ma, "opp_101")).body.data;
    expect(d.status).toBe("won");
    // Sales không có quyền mở lại
    const denied = await ma.post("/api/v1/opportunities/opp_101/reopen", { expected_version: d.version, reason: "Khách muốn đổi gói", next_action: "Gọi khách", next_action_due_at: future(2) }, idem());
    expect(denied.statusCode).toBe(403);
    // Thiếu lý do
    const noReason = await hung.post("/api/v1/opportunities/opp_101/reopen", { expected_version: d.version, reason: "" }, idem());
    expect(noReason.statusCode).toBe(422);
    const r = await hung.post("/api/v1/opportunities/opp_101/reopen", { expected_version: d.version, reason: "Khách đổi phạm vi coaching, cần báo giá lại", next_action: "Khảo sát lại phạm vi", next_action_due_at: future(2) }, idem());
    expect(r.statusCode).toBe(200);
    expect(r.json().data.reopened_closure_id).toBe("clo_101_won");
    const after = (await detail(hung, "opp_101")).body.data;
    expect(after.status).toBe("open");
    expect(after.agreed_amount).toBeNull();
    const old = after.closures.find((c: any) => c.id === "clo_101_won");
    expect(old).toBeTruthy();
    expect(old.valid).toBe(false);
    expect(after.closures.some((c: any) => c.outcome === "reopened" && c.note.includes("phạm vi coaching"))).toBe(true);
    expect(await sql("SELECT * FROM opportunity_closures WHERE id = 'clo_101_won'")).toEqual(oldClosure);
    expect(await sql("SELECT won_total::text, lines FROM forecast_snapshots WHERE id = 'fs_g3_test'")).toEqual(before);
    const ev = await sql("SELECT payload FROM outbox_events WHERE aggregate_id = 'opp_101' AND type = 'OpportunityReopened'");
    expect(ev[0].payload.reopened_closure_id).toBe("clo_101_won");
    const audit = await sql("SELECT reason FROM audit_events WHERE object_id = 'opp_101' AND action = 'opportunity.reopen'");
    expect(audit[0].reason).toContain("phạm vi coaching");
  });
});

describe("M14 cấu hình pipeline", () => {
  it("sales không lưu được cấu hình; không xoá giai đoạn đang dùng khi chưa có kế hoạch chuyển; đổi xác suất không sửa snapshot cũ", async () => {
    const cfg = (await trung.get("/api/v1/pipelines/pl_b2c/config")).json().data;
    expect(cfg.can_configure).toBe(true);
    const open = cfg.stages.filter((s: any) => !s.is_won && !s.is_lost);
    const consult = open.find((s: any) => s.name === "Tư vấn");
    expect(consult.in_use.open).toBeGreaterThan(0);
    const payload = (stages: any[]) => ({ expected_config_version: cfg.pipeline.config_version, note: "Gộp Tư vấn vào Xác minh nhu cầu", require_next_action: true, stages });
    const keep = open.filter((s: any) => s.id !== consult.id).map((s: any) => ({ id: s.id, name: s.name, probability: s.name === "Đề xuất" ? "45" : s.probability, entry_criteria: s.entry_criteria }));
    expect((await ma.put("/api/v1/pipelines/pl_b2c/config", payload(keep), idem())).statusCode).toBe(403);
    const blocked = await trung.put("/api/v1/pipelines/pl_b2c/config", payload(keep), idem());
    expect(blocked.statusCode).toBe(422);
    expect(blocked.json().safe_context.stages_in_use.map((s: any) => s.stage_id)).toContain(consult.id);
    // Snapshot dự báo trước khi đổi xác suất
    await sql("INSERT INTO forecast_snapshots (id, tenant_id, period, team_id, owner_id, definition_version, open_total, weighted_total, commit_total, won_total, target, currency, lines, note, taken_by, taken_at) VALUES ('fs_g3_cfg', $1, '2026-11', 'team_b2c', NULL, 'forecast_v1', 12000000, 6000000, NULL, 0, NULL, 'VND', $2, 'Trước đổi xác suất', 'mem_trung', $3)", [T, JSON.stringify([{ opportunity_id: "opp_204", probability: "50", amount: "12000000" }]), t.clock.nowIso()]);
    const snapBefore = await sql("SELECT weighted_total::text, lines FROM forecast_snapshots WHERE id = 'fs_g3_cfg'");
    const verify = open.find((s: any) => s.name === "Xác minh nhu cầu");
    const ok = await trung.put("/api/v1/pipelines/pl_b2c/config", { ...payload(keep), migration_plan: [{ from_stage_id: consult.id, to_stage_id: verify.id }] }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.config_version).toBe(cfg.pipeline.config_version + 1);
    expect(ok.json().data.moved).toBe(consult.in_use.open);
    const moved = await sql("SELECT count(*)::int AS n FROM opportunities WHERE stage_id = $1 AND status = 'open'", [consult.id]);
    expect(moved[0].n).toBe(0);
    expect(await sql("SELECT weighted_total::text, lines FROM forecast_snapshots WHERE id = 'fs_g3_cfg'")).toEqual(snapBefore);
    const cfg2 = (await trung.get("/api/v1/pipelines/pl_b2c/config")).json().data;
    expect(cfg2.stages.find((s: any) => s.name === "Đề xuất").probability).toBe("45");
    expect(cfg2.versions[0].config_version).toBe(cfg.pipeline.config_version + 1);
    expect(cfg2.retired_stages.map((s: any) => s.id)).toContain(consult.id);
    // Lịch sử giai đoạn cũ giữ xác suất cũ
    const hist = await sql("SELECT probability::text AS p FROM opportunity_stage_history WHERE opportunity_id = 'opp_204' AND to_stage_id = 'stg_b2c_proposal'");
    expect(hist[0].p).toBe("50.00");
    const stale = await trung.put("/api/v1/pipelines/pl_b2c/config", payload(keep), idem());
    expect(stale.statusCode).toBe(409);
  });

  it("lý do mất: tạo mới, trùng mã bị chặn, đã dùng thì chỉ ngừng dùng", async () => {
    const c = await trung.post("/api/v1/loss-reasons", { code: "no_decision", label: "Khách chưa ra quyết định", requires_competitor: false }, idem());
    expect(c.statusCode).toBe(201);
    expect((await trung.post("/api/v1/loss-reasons", { code: "no_decision", label: "Trùng", requires_competitor: false }, idem())).statusCode).toBe(409);
    const del = await trung.del("/api/v1/loss-reasons/lr_price", idem());
    expect(del.json().data.deactivated).toBe(true);
    const list = (await trung.get("/api/v1/loss-reasons?include_inactive=1")).json().data;
    expect(list.find((r: any) => r.code === "price").active).toBe(false);
    expect((await ma.post("/api/v1/loss-reasons", { code: "abc", label: "Không được", requires_competitor: false }, idem())).statusCode).toBe(403);
  });
});
