/**
 * Test nhóm G6: M02 Tổng quan + drill-down, M03/M33 Bàn làm việc, M26 Dự báo (snapshot bất biến, cam kết riêng), M27 Hiệu suất đội,
 * M28 Nguồn marketing. Nghiệm thu AC21 (không có cơ hội đóng), AC22 (thiếu chi phí), AC23 (chốt sát 00 giờ ở hai múi giờ).
 * Test tự tạo dữ liệu cần kiểm bằng SQL và so sánh theo chênh lệch, không giả định số lượng fixtures của nhóm khác.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { D } from "@taki/domain";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";

let t: TestApp;
let trung: Agent;
let hung: Agent;
let minhanh: Agent;
let nam: Agent;
let n = 0;

const sql = (text: string, params: unknown[] = []) => t.db.tq<any>("tn_taki", text, params);
const sum = (vals: (string | null | undefined)[]) => vals.filter((v) => v !== null && v !== undefined).reduce((a, v) => a.plus(D(v as string)), D(0)).toFixed();

async function insertOpp(o: { id: string; owner: string; team?: string; amount: string; status: "won" | "lost" | "open"; closedAt?: string; isTest?: boolean; customer?: string; stage?: string; pipeline?: string; reopenedAt?: string; nextAction?: [string, string] | null; closeDate?: string; sourceLead?: string }) {
  const code = `OPP-G6${String(++n).padStart(3, "0")}`;
  const stage = o.stage ?? (o.status === "won" ? "stg_b2b_won" : o.status === "lost" ? "stg_b2b_lost" : "stg_b2b_solution");
  const at = o.closedAt ?? "2026-11-10T03:00:00.000Z";
  const status = o.reopenedAt ? "open" : o.status;
  await sql(
    `INSERT INTO opportunities (id, tenant_id, code, name, customer_id, pipeline_id, stage_id, owner_id, team_id, product_interest, amount, currency, expected_close_date, next_action, next_action_due_at, status, agreed_amount, closed_at, stage_entered_at, source_lead_id, is_test, search_text, created_at, updated_at, version)
     VALUES ($1,'tn_taki',$2,'Cơ hội kiểm thử G6',$3,$4,$5,$6,$7,'prd_coaching_ai',$8,'VND',$9,$10,$11,$12,$13,$14,$15,$16,$17,'', '2026-11-01T02:00:00.000Z', $15, 1)`,
    [o.id, code, o.customer ?? "cus_g6_test", o.pipeline ?? "pl_b2b", o.reopenedAt ? "stg_b2b_negotiation" : stage, `mem_${o.owner}`, o.team ?? "team_b2b", o.amount, o.closeDate ?? "2026-11-30", o.nextAction === null ? null : o.nextAction?.[0] ?? "Gọi lại", o.nextAction === null ? null : o.nextAction?.[1] ?? "2026-11-24T03:00:00.000Z", status, status === "won" ? o.amount : null, status === "open" ? null : at, at, o.sourceLead ?? null, Boolean(o.isTest)]
  );
  if (o.status !== "open") await sql("INSERT INTO opportunity_closures (id, tenant_id, opportunity_id, outcome, amount, currency, reason_code, opportunity_version, closed_by, closed_at) VALUES ($1,'tn_taki',$2,$3,$4,'VND',$5,1,$6,$7)", [`clo_${o.id}`, o.id, o.status, o.amount, o.status === "lost" ? "price" : null, `mem_${o.owner}`, at]);
  if (o.reopenedAt) await sql("INSERT INTO opportunity_closures (id, tenant_id, opportunity_id, outcome, amount, currency, note, opportunity_version, closed_by, closed_at) VALUES ($1,'tn_taki',$2,'reopened',NULL,'VND','Mở lại kiểm thử',2,'mem_trung',$3)", [`clo_${o.id}_re`, o.id, o.reopenedAt]);
  return code;
}

async function insertLead(l: { id: string; owner?: string | null; status: string; createdAt: string; campaign?: string | null; utm?: Record<string, string>; source?: string; acceptDue?: string; assignedAt?: string; team?: string }) {
  await sql(
    `INSERT INTO leads (id, tenant_id, code, kind, full_name, email, email_norm, phone, phone_norm, source, source_system, received_at, team_id, owner_id, status, assigned_at, accept_due_at, utm, utm_norm, campaign_id, search_text, created_at, updated_at, version)
     VALUES ($1,'tn_taki',$2,'b2b','Lead kiểm thử G6','g6@example.com','g6@example.com','0900 600 000','+84900600000',$3,'website_form',$4,$5,$6,$7,$8,$9,$10,$10,$11,'',$4,$4,1)`,
    [l.id, `LD-G6${String(++n).padStart(3, "0")}`, l.source ?? "form", l.createdAt, l.team ?? "team_b2b", l.owner ? `mem_${l.owner}` : null, l.status, l.assignedAt ?? null, l.acceptDue ?? null, JSON.stringify(l.utm ?? {}), l.campaign ?? null]
  );
}

beforeAll(async () => {
  t = await createTestApp();
  await sql("INSERT INTO customers (id, tenant_id, code, kind, display_name, owner_id, team_id, lifecycle, is_test, search_text, created_at, updated_at, version) VALUES ('cus_g6_test','tn_taki','KH-G6-01','organization','Công ty Kiểm thử G6','mem_tuan','team_b2b','customer',false,'','2026-11-01T00:00:00Z','2026-11-01T00:00:00Z',1)");
  trung = await t.login("trung@taki.demo");
  hung = await t.login("hung@taki.demo");
  minhanh = await t.login("minhanh@taki.demo");
  nam = await t.login("nam@taki.demo");
});

afterAll(async () => {
  await t.close();
});

describe("M02 Tổng quan sales", () => {
  it("AC21 kỳ không có cơ hội đóng: tỷ lệ thắng null kèm lý do, không NaN, doanh số 0 có nghĩa", async () => {
    const r = await trung.get("/api/v1/dashboard?period=2027-03&kind=month");
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain("NaN");
    const d = r.json().data;
    expect(d.metrics.win_rate.value).toBeNull();
    expect(d.metrics.win_rate.denominator).toBe(0);
    expect(d.metrics.win_rate.reason_null).toContain("Chưa có dữ liệu");
    expect(d.metrics.closed_revenue.value).toBe("0");
    expect(r.json().meta.missing_reasons.win_rate).toBeTruthy();
    expect(r.json().meta.definition_version).toBe("g6.metrics.v1");
    const team = await trung.get("/api/v1/reports/team?period=2027-03");
    expect(team.statusCode).toBe(200);
    expect(team.body).not.toContain("NaN");
    expect(team.json().data.totals.win_rate.value).toBeNull();
    const dr = await trung.get("/api/v1/dashboard/drilldown?metric=win_rate&period=2027-03");
    expect(dr.json().data.total.value).toBeNull();
    expect(dr.json().data.rows).toEqual([]);
  });

  it("AC23 chốt lúc 2026-11-30T17:30:00Z: tháng 12 theo giờ VN, tháng 11 theo UTC; drill-down khớp tổng", async () => {
    const get = async (period: string, tz: string) => (await trung.get(`/api/v1/dashboard?period=${period}&tz=${encodeURIComponent(tz)}`)).json().data.metrics.closed_revenue.value as string;
    const before = { vnNov: await get("2026-11", "Asia/Ho_Chi_Minh"), vnDec: await get("2026-12", "Asia/Ho_Chi_Minh"), utcNov: await get("2026-11", "UTC"), utcDec: await get("2026-12", "UTC") };
    await insertOpp({ id: "opp_g6_ac23", owner: "tuan", amount: "33000000", status: "won", closedAt: "2026-11-30T17:30:00.000Z" });
    const after = { vnNov: await get("2026-11", "Asia/Ho_Chi_Minh"), vnDec: await get("2026-12", "Asia/Ho_Chi_Minh"), utcNov: await get("2026-11", "UTC"), utcDec: await get("2026-12", "UTC") };
    expect(D(after.vnDec).minus(D(before.vnDec)).toFixed()).toBe("33000000");
    expect(D(after.utcNov).minus(D(before.utcNov)).toFixed()).toBe("33000000");
    expect(after.vnNov).toBe(before.vnNov);
    expect(after.utcDec).toBe(before.utcDec);
    for (const [period, tz, has] of [["2026-12", "Asia/Ho_Chi_Minh", true], ["2026-11", "UTC", true], ["2026-11", "Asia/Ho_Chi_Minh", false]] as const) {
      const dr = (await trung.get(`/api/v1/dashboard/drilldown?metric=closed_revenue&period=${period}&tz=${encodeURIComponent(tz)}&limit=200`)).json().data;
      const ids = dr.rows.map((x: any) => x.id);
      expect(ids.includes("opp_g6_ac23")).toBe(has);
      expect(sum(dr.rows.filter((x: any) => x.counted).map((x: any) => x.amount))).toBe(D(dr.total.value).toFixed());
      const dash = (await trung.get(`/api/v1/dashboard?period=${period}&tz=${encodeURIComponent(tz)}`)).json().data;
      expect(dr.total.value).toBe(dash.metrics.closed_revenue.value);
      // Biểu đồ theo tuần + bảng tương đương cộng lại đúng tổng kỳ
      expect(sum(dash.weekly.buckets.map((b: any) => b.value))).toBe(D(dash.metrics.closed_revenue.value).toFixed());
      if (has) expect(dr.rows.find((x: any) => x.id === "opp_g6_ac23").closed_local_date).toBe(tz === "UTC" ? "2026-11-30" : "2026-12-01");
    }
  });

  it("drill-down của từng chỉ số khớp con số tổng cùng bộ lọc", async () => {
    const dash = (await trung.get("/api/v1/dashboard?period=2026-11")).json().data;
    const open = (await trung.get("/api/v1/dashboard/drilldown?metric=open_pipeline&period=2026-11&limit=200")).json().data;
    expect(sum(open.rows.filter((x: any) => x.counted).map((x: any) => x.amount))).toBe(D(dash.metrics.open_pipeline.value).toFixed());
    const win = (await trung.get("/api/v1/dashboard/drilldown?metric=win_rate&period=2026-11&limit=200")).json().data;
    expect(win.rows.filter((x: any) => x.outcome === "won").length).toBe(dash.metrics.win_rate.numerator);
    expect(win.rows.length).toBe(dash.metrics.win_rate.denominator);
    const od = (await trung.get("/api/v1/dashboard/drilldown?metric=overdue_tasks&period=2026-11&limit=200")).json().data;
    expect(od.total.value).toBe(dash.metrics.overdue_tasks.value);
    expect(od.filters.period).toBe("2026-11");
    expect(od.filters.tz).toBe("Asia/Ho_Chi_Minh");
  });

  it("doanh số chốt khác tiền thực thu: thắng không đồng nghĩa đã thu, tiền ghi theo kỳ giao dịch", async () => {
    await insertOpp({ id: "opp_g6_cash", owner: "tuan", amount: "40000000", status: "won", closedAt: "2026-11-12T03:00:00.000Z" });
    await sql("INSERT INTO order_links (id, tenant_id, opportunity_id, customer_id, business_key, source_system, external_order_id, status, order_total, currency, requested_at, linked_at, version) VALUES ('ord_g6_cash','tn_taki','opp_g6_cash','cus_g6_test','won:clo_opp_g6_cash','order_system','ORD-G6-0001','linked','44000000','VND','2026-11-12T03:00:00Z','2026-11-12T03:05:00Z',1)");
    const ev = (id: string, v: number, kind: string, amount: string, at: string) => sql("INSERT INTO payment_events (id, tenant_id, order_link_id, source_system, event_id, aggregate_version, kind, amount, occurred_at, received_at) VALUES ($1,'tn_taki','ord_g6_cash','finance',$2,$3,$4,$5,$6,$6)", [`pe_${id}`, id, v, kind, amount, at]);
    await ev("g6-ev-1", 1, "received", "10000000", "2026-11-13T03:00:00.000Z");
    await ev("g6-ev-2", 2, "refunded", "2000000", "2026-11-20T03:00:00.000Z");
    await ev("g6-ev-3", 3, "received", "5000000", "2026-12-02T03:00:00.000Z");
    const nov = (await trung.get("/api/v1/dashboard/drilldown?metric=cash_collected&period=2026-11&limit=200")).json().data;
    const mine = nov.rows.filter((r: any) => r.order_link_id === "ord_g6_cash");
    expect(sum(mine.map((r: any) => r.amount))).toBe("8000000");
    expect(sum(nov.rows.map((r: any) => r.amount))).toBe(D(nov.total.value).toFixed());
    const dec = (await trung.get("/api/v1/dashboard/drilldown?metric=cash_collected&period=2026-12&limit=200")).json().data;
    expect(sum(dec.rows.filter((r: any) => r.order_link_id === "ord_g6_cash").map((r: any) => r.amount))).toBe("5000000");
    const won = (await trung.get("/api/v1/dashboard/drilldown?metric=closed_revenue&period=2026-11&limit=200")).json().data;
    expect(won.rows.find((r: any) => r.id === "opp_g6_cash").amount).toBe("40000000");
    const dash = (await trung.get("/api/v1/dashboard?period=2026-11")).json().data;
    expect(dash.metrics.cash_collected.value).toBe(nov.total.value);
    expect(dash.metrics.cash_collected.value).not.toBe(dash.metrics.closed_revenue.value);
  });

  it("loại bản ghi test và lần đóng đã bị mở lại", async () => {
    await insertOpp({ id: "opp_g6_test", owner: "tuan", amount: "99000000", status: "won", closedAt: "2026-11-14T03:00:00.000Z", isTest: true });
    await insertOpp({ id: "opp_g6_reopen", owner: "tuan", amount: "11000000", status: "won", closedAt: "2026-11-14T03:00:00.000Z", reopenedAt: "2026-11-15T03:00:00.000Z" });
    const rows = (await trung.get("/api/v1/dashboard/drilldown?metric=win_rate&period=2026-11&limit=200")).json().data.rows.map((r: any) => r.id);
    expect(rows).not.toContain("opp_g6_test");
    expect(rows).not.toContain("opp_g6_reopen");
  });

  it("sales chỉ thấy số của mình; lọc đội hoặc người khác bị chặn", async () => {
    await insertOpp({ id: "opp_g6_ma_won", owner: "minhanh", amount: "15000000", status: "won", closedAt: "2026-11-11T03:00:00.000Z" });
    const r = await minhanh.get("/api/v1/dashboard?period=2026-11");
    expect(r.statusCode).toBe(200);
    expect(r.json().data.filters.level).toBe("self");
    for (const metric of ["closed_revenue", "open_pipeline", "win_rate"]) {
      const dr = (await minhanh.get(`/api/v1/dashboard/drilldown?metric=${metric}&period=2026-11&limit=200`)).json().data;
      expect(dr.rows.length).toBeGreaterThan(0);
      expect(dr.rows.every((x: any) => x.owner_id === "mem_minhanh")).toBe(true);
    }
    const ids = (await minhanh.get("/api/v1/dashboard/drilldown?metric=closed_revenue&period=2026-11&limit=200")).json().data.rows.map((x: any) => x.id);
    expect(ids).toContain("opp_g6_ma_won");
    expect(ids).not.toContain("opp_g6_cash");
    expect((await minhanh.get("/api/v1/dashboard?team=team_b2b")).statusCode).toBe(403);
    expect((await minhanh.get("/api/v1/dashboard?member=mem_tuan")).statusCode).toBe(404);
    const team = (await minhanh.get("/api/v1/reports/team?period=2026-11")).json().data;
    expect(team.members.map((m: any) => m.member.id)).toEqual(["mem_minhanh"]);
    // Trưởng nhóm B2B không xem được đội B2C
    expect((await hung.get("/api/v1/dashboard?team=team_b2c")).statusCode).toBe(403);
    const hb = (await hung.get("/api/v1/dashboard/drilldown?metric=open_pipeline&limit=200")).json().data;
    const owners = new Set(hb.rows.map((x: any) => x.owner_id));
    expect([...owners].every((o) => ["mem_hung", "mem_minhanh", "mem_tuan", "mem_khanh"].includes(String(o)))).toBe(true);
  });

  it("bộ lọc không hợp lệ trả 422", async () => {
    expect((await trung.get("/api/v1/dashboard?tz=Mars/Base")).statusCode).toBe(422);
    expect((await trung.get("/api/v1/dashboard?period=2026-13")).statusCode).toBe(422);
    expect((await trung.get("/api/v1/dashboard?kind=quarter&period=2026-Q4")).statusCode).toBe(200);
    expect((await trung.get("/api/v1/dashboard?kind=week&period=2026-11-25")).json().data.filters.period).toBe("2026-11-23");
  });
});

describe("M03/M33 Bàn làm việc", () => {
  it("chỉ bản ghi được giao hoặc được chia sẻ; lead chờ nhận kèm phiên bản để gọi accept của G1", async () => {
    await insertLead({ id: "lead_g6_ma", owner: "minhanh", status: "assigned", createdAt: "2026-11-23T02:20:00.000Z", assignedAt: "2026-11-23T02:21:00.000Z", acceptDue: "2026-11-23T02:36:00.000Z" });
    await insertLead({ id: "lead_g6_tuan", owner: "tuan", status: "assigned", createdAt: "2026-11-23T02:20:00.000Z", assignedAt: "2026-11-23T02:21:00.000Z", acceptDue: "2026-11-23T02:36:00.000Z" });
    await insertOpp({ id: "opp_g6_shared", owner: "tuan", amount: "20000000", status: "open", nextAction: ["Gửi lịch workshop", "2026-11-20T03:00:00.000Z"] });
    await sql("INSERT INTO record_shares (id, tenant_id, object_type, object_id, member_id, access, reason, granted_by, granted_at) VALUES ('rs_g6_1','tn_taki','opportunity','opp_g6_shared','mem_minhanh','read','Hỗ trợ chốt','mem_hung','2026-11-22T02:00:00Z')");
    const r = await minhanh.get("/api/v1/workspace");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    const lead = d.leads_to_accept.find((l: any) => l.id === "lead_g6_ma");
    expect(lead).toBeTruthy();
    expect(lead.version).toBe(1);
    expect(d.leads_to_accept.some((l: any) => l.id === "lead_g6_tuan")).toBe(false);
    const p = d.priority.find((i: any) => i.id === "lead_g6_ma");
    expect(p.action).toMatchObject({ kind: "accept", lead_id: "lead_g6_ma", expected_version: 1 });
    const shared = d.opportunities.find((o: any) => o.id === "opp_g6_shared");
    expect(shared.shared).toBe(true);
    expect(d.opportunities.every((o: any) => o.owner.id === "mem_minhanh" || o.shared)).toBe(true);
    expect(d.team).toBeNull();
    // Chia sẻ không đưa số của người khác vào báo cáo cá nhân
    const pipe = (await minhanh.get("/api/v1/dashboard/drilldown?metric=open_pipeline&limit=200")).json().data.rows.map((x: any) => x.id);
    expect(pipe).not.toContain("opp_g6_shared");
    // Thu hồi chia sẻ có hiệu lực ngay
    await sql("UPDATE record_shares SET revoked_at = '2026-11-23T02:00:00Z', revoked_by = 'mem_hung' WHERE id = 'rs_g6_1'");
    const r2 = (await minhanh.get("/api/v1/workspace")).json().data;
    expect(r2.opportunities.some((o: any) => o.id === "opp_g6_shared")).toBe(false);
  });

  it("trưởng nhóm có tóm tắt đội dạng số đếm; marketing không có bàn làm việc", async () => {
    const h = (await hung.get("/api/v1/workspace")).json().data;
    expect(h.team).not.toBeNull();
    expect(typeof h.team.leads_unaccepted).toBe("number");
    expect((await nam.get("/api/v1/workspace")).statusCode).toBe(403);
  });
});

describe("M26 Dự báo doanh số", () => {
  it("pipeline trọng số theo xác suất giai đoạn hiện tại; cam kết hiển thị riêng, không cộng dồn", async () => {
    const before = (await hung.get("/api/v1/forecast?period=2026-11&team=team_b2b")).json().data;
    expect(before.scope_key).toEqual({ team_id: "team_b2b", owner_id: null });
    const expected = before.lines.filter((l: any) => l.amount !== null && l.currency === "VND").reduce((a: any, l: any) => a.plus(D(l.amount).mul(D(l.probability)).div(100)), D(0)).toDecimalPlaces(0).toFixed();
    expect(before.totals.weighted_total).toBe(expected);
    expect(before.definitions.probability_note).toContain("không phải dự đoán AI");
    const bad = await hung.post("/api/v1/forecast/commits", { period: "2026-11", team_id: "team_b2b", amount: "180000000", reason: "ngắn" }, idem());
    expect(bad.statusCode).toBe(422);
    const other = await hung.post("/api/v1/forecast/commits", { period: "2026-11", team_id: "team_b2c", amount: "50000000", reason: "Cam kết thử cho đội khác" }, idem());
    expect(other.statusCode).toBe(403);
    const c = await hung.post("/api/v1/forecast/commits", { period: "2026-11", team_id: "team_b2b", amount: "180000000", opportunity_ids: ["opp_102"], reason: "Minh An đã đồng ý lịch ký hợp đồng sau khi duyệt Q-102 v3" }, idem());
    expect(c.statusCode).toBe(201);
    expect(c.json().data.committed_by.id).toBe("mem_hung");
    const after = (await hung.get("/api/v1/forecast?period=2026-11&team=team_b2b")).json().data;
    expect(after.commit.amount).toBe("180000000");
    expect(after.commit.reason).toContain("Minh An");
    expect(after.totals.weighted_total).toBe(before.totals.weighted_total);
    expect((await minhanh.post("/api/v1/forecast/commits", { period: "2026-11", amount: "1", reason: "Sales tự cam kết thử" }, idem())).statusCode).toBe(403);
  });

  it("snapshot giữ xác suất tại lúc chụp, không đổi khi cấu hình giai đoạn đổi", async () => {
    await insertOpp({ id: "opp_g6_fc", owner: "minhanh", amount: "50000000", status: "open", stage: "stg_b2b_quote", closeDate: "2026-11-28" });
    const s = await hung.post("/api/v1/forecast/snapshots", { period: "2026-11", team: "team_b2b", note: "Chốt thử" }, idem());
    expect(s.statusCode).toBe(201);
    const snap = s.json().data;
    const line = snap.lines.find((l: any) => l.opportunity_id === "opp_g6_fc");
    expect(Number(line.probability)).toBe(60);
    expect(line.weighted).toBe("30000000");
    expect((await minhanh.post("/api/v1/forecast/snapshots", { period: "2026-11" }, idem())).statusCode).toBe(403);
    await sql("UPDATE pipeline_stages SET probability = 75 WHERE id = 'stg_b2b_quote'");
    try {
      const detail = (await hung.get(`/api/v1/forecast/snapshots/${snap.id}`)).json().data;
      const l2 = detail.lines.find((l: any) => l.opportunity_id === "opp_g6_fc");
      expect(Number(l2.probability)).toBe(60);
      expect(l2.weighted).toBe("30000000");
      expect(l2.current.probability).toBe("75");
      expect(detail.weighted_total).toBe(snap.weighted_total);
      const live = (await hung.get("/api/v1/forecast?period=2026-11&team=team_b2b")).json().data;
      expect(live.lines.find((l: any) => l.opportunity_id === "opp_g6_fc").weighted).toBe("37500000");
      expect(live.snapshots.some((x: any) => x.id === snap.id && x.matches_scope)).toBe(true);
      // Snapshot mô phỏng 16/11: OPP-204 giữ 30% (Tư vấn) dù hiện đã ở giai đoạn khác
      const w47 = (await trung.get("/api/v1/forecast/snapshots/fcs_2026_11_w47")).json().data;
      expect(w47.lines.find((l: any) => l.code === "OPP-204").probability).toBe("30");
      // Sales không đọc snapshot toàn doanh nghiệp
      expect((await minhanh.get("/api/v1/forecast/snapshots/fcs_2026_11_w47")).statusCode).toBe(404);
    } finally {
      await sql("UPDATE pipeline_stages SET probability = 60 WHERE id = 'stg_b2b_quote'");
    }
  });
});

describe("M27 Hiệu suất đội sales", () => {
  it("tỷ lệ, SLA, trung vị theo phút làm việc; Xem nguyên nhân khớp con số; không chấm nhân sự bằng số cuộc gọi", async () => {
    const r = await hung.get("/api/v1/reports/team?period=2026-11");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.filters.level).toBe("team");
    expect(d.compare.period).toBe("2026-10");
    expect(d.notes.join(" ")).toContain("không dùng số cuộc gọi");
    expect(d.members.every((m: any) => ["mem_hung", "mem_minhanh", "mem_tuan", "mem_khanh"].includes(m.member.id))).toBe(true);
    const ma = d.members.find((m: any) => m.member.id === "mem_minhanh");
    expect(ma).toBeTruthy();
    expect(ma.target).toBe("150000000");
    for (const metric of ["lead_sla", "first_attempt", "connected"]) {
      const c = (await hung.get(`/api/v1/reports/team/causes?period=2026-11&member=mem_minhanh&metric=${metric}`)).json().data;
      expect(c.rows.length).toBe(ma[metric].denominator);
      expect(c.rows.filter((x: any) => x.met).length).toBe(ma[metric].numerator);
    }
    const cr = (await hung.get("/api/v1/reports/team/causes?period=2026-11&member=mem_minhanh&metric=closed_revenue")).json().data;
    expect(sum(cr.rows.map((x: any) => x.amount))).toBe(D(ma.closed_revenue).toFixed());
    expect((await hung.get("/api/v1/reports/team/causes?period=2026-11&member=mem_thao&metric=lead_sla")).statusCode).toBe(404);
    expect(JSON.stringify(d)).not.toMatch(/call_count|message_count/);
  });
});

describe("M28 Nguồn lead và đóng góp marketing", () => {
  it("marketing không có quyền tổng quan đội nhưng xem được báo cáo marketing", async () => {
    expect((await nam.get("/api/v1/dashboard")).statusCode).toBe(403);
    expect((await nam.get("/api/v1/forecast")).statusCode).toBe(403);
    expect((await nam.get("/api/v1/reports/team")).statusCode).toBe(403);
    const r = await nam.get("/api/v1/reports/marketing?period=2026-11");
    expect(r.statusCode).toBe(200);
    expect((await minhanh.get("/api/v1/reports/marketing")).statusCode).toBe(403);
    const cat = (await nam.get("/api/v1/reports/catalog")).json().data;
    expect(cat.reports.find((x: any) => x.key === "marketing").allowed).toBe(true);
    expect(cat.reports.find((x: any) => x.key === "dashboard").allowed).toBe(false);
  });

  it("AC22 thiếu chi phí: CPL/CAC Chưa đủ dữ liệu, không coi chi phí bằng 0", async () => {
    await insertLead({ id: "lead_g6_evt", owner: "tuan", status: "verifying", createdAt: "2026-11-21T08:00:00.000Z", campaign: "cmp_event_2111", source: "event" });
    await insertLead({ id: "lead_g6_ads", owner: "tuan", status: "verifying", createdAt: "2026-11-22T08:00:00.000Z", campaign: "cmp_ai_b2b_q4", utm: { utm_source: "Google", utm_medium: "CPC", utm_campaign: "Coaching AI Q4" } });
    const d = (await nam.get("/api/v1/reports/marketing?period=2026-11")).json().data;
    const ev = d.models.first.rows.find((x: any) => x.key === "cmp:cmp_event_2111");
    expect(ev.valid_leads).toBeGreaterThan(0);
    expect(ev.cost).toBeNull();
    expect(ev.cost_status).toBe("missing");
    expect(ev.cpl).toBeNull();
    expect(ev.cpl_reason).toContain("Chưa đủ dữ liệu");
    const ads = d.models.first.rows.find((x: any) => x.key === "cmp:cmp_ai_b2b_q4");
    expect(ads.cost).toBe("21000000");
    expect(ads.cpl).toBe(D("21000000").div(ads.valid_leads).toDecimalPlaces(0).toFixed());
    expect(d.totals.cpl).toBeNull();
    expect(d.totals.cpl_reason).toContain("Chưa đủ dữ liệu");
    expect(d.totals.cac).toBeNull();
    expect(d.totals.cac_reason).toContain("Chưa đủ dữ liệu");
    // Tuần: chi phí đồng bộ theo tháng, không chia tuỳ ý
    const wk = (await nam.get("/api/v1/reports/marketing?kind=week&period=2026-11-23")).json().data;
    expect(wk.models.first.rows.filter((x: any) => x.kind === "campaign").every((x: any) => x.cost === null)).toBe(true);
  });

  it("first-touch và last-touch là hai góc nhìn riêng; Direct về Chưa xác định; giao dịch nguồn khớp tổng", async () => {
    await insertLead({ id: "lead_g6_direct", owner: "thao", status: "verifying", createdAt: "2026-11-22T09:00:00.000Z", utm: { utm_source: "(direct)" }, team: "team_b2c" });
    await insertLead({ id: "lead_g6_multi", owner: "thao", status: "converted", createdAt: "2026-11-18T09:00:00.000Z", team: "team_b2c" });
    await sql("INSERT INTO touchpoints (id, tenant_id, lead_id, campaign_id, kind, utm, utm_norm, occurred_at, source_system) VALUES ('tp_g6_1','tn_taki','lead_g6_multi','cmp_fb_course_nov','ad_click','{}','{}','2026-11-10T09:00:00Z','ads'), ('tp_g6_2','tn_taki','lead_g6_multi','cmp_seo_organic','organic','{}','{}','2026-11-18T08:00:00Z','seo')");
    await insertOpp({ id: "opp_g6_mkt", owner: "thao", team: "team_b2c", amount: "12000000", status: "won", closedAt: "2026-11-19T03:00:00.000Z", sourceLead: "lead_g6_multi", pipeline: "pl_b2c", stage: "stg_b2c_won" });
    const d = (await nam.get("/api/v1/reports/marketing?period=2026-11")).json().data;
    const unknownFirst = d.models.first.rows.find((x: any) => x.key === "unknown");
    expect(unknownFirst.label).toBe("Chưa xác định");
    expect(unknownFirst.leads).toBeGreaterThan(0);
    const firstFb = d.models.first.rows.find((x: any) => x.key === "cmp:cmp_fb_course_nov");
    const lastSeo = d.models.last.rows.find((x: any) => x.key === "cmp:cmp_seo_organic");
    expect(D(firstFb.closed_revenue).gte(D("12000000"))).toBe(true);
    expect(D(lastSeo.closed_revenue).gte(D("12000000"))).toBe(true);
    // Mỗi mô hình tự khớp tổng doanh số; không cộng hai mô hình
    for (const m of ["first", "last"]) {
      expect(sum(d.models[m].rows.map((x: any) => x.closed_revenue))).toBe(D(d.totals.closed_revenue).toFixed());
      expect(sum([d.models[m].attributed_revenue, d.models[m].unattributed_revenue])).toBe(D(d.totals.closed_revenue).toFixed());
      expect(d.models[m].rows.reduce((a: number, x: any) => a + x.leads, 0)).toBe(d.totals.leads);
    }
    const tx = (await nam.get("/api/v1/reports/marketing/transactions?period=2026-11&model=last&type=revenue&source=cmp:cmp_seo_organic")).json().data;
    expect(tx.rows.some((r: any) => r.id === "opp_g6_mkt")).toBe(true);
    expect(sum(tx.rows.filter((r: any) => r.counted).map((r: any) => r.amount))).toBe(D(tx.total.closed_revenue).toFixed());
    // Marketing không đọc được chi tiết khách: tên ẩn, không có liên kết
    expect(tx.rows.find((r: any) => r.id === "opp_g6_mkt")).toMatchObject({ customer_name: null, hidden: true, href: null });
    const leadsTx = (await nam.get("/api/v1/reports/marketing/transactions?period=2026-11&model=first&type=leads&source=unknown")).json().data;
    expect(leadsTx.rows.some((r: any) => r.id === "lead_g6_direct")).toBe(true);
    expect(leadsTx.rows.length).toBe(unknownFirst.leads);
    // Giám đốc đọc được bản ghi nên thấy tên + liên kết
    const tx2 = (await trung.get("/api/v1/reports/marketing/transactions?period=2026-11&model=last&type=revenue&source=cmp:cmp_seo_organic")).json().data;
    expect(tx2.rows.find((r: any) => r.id === "opp_g6_mkt").href).toBe("/opportunities/opp_g6_mkt");
  });
});
