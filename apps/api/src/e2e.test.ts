/**
 * Test xuyên nhóm (G2 → G3 → G4 → G5 → G7): đi đúng luồng nghiệp vụ tháng 11 trên dữ liệu minh hoạ.
 * Xử lý 8 ngoại lệ → khoá bảng công → tạo và tính kỳ lương bản mới (job 202) → kiểm tra (maker/checker tách)
 * → duyệt cuối gắn hash → khoá → lô chi → xuất tệp (exported ≠ paid) → nhập sao kê, đối soát chính xác
 * → phát phiếu lương → nhân viên mở phiếu của mình (đã xem qua outbox). Kèm consumer đổi tài khoản nhận lương.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";

let t: TestApp;
const TN = "tn_taki";
const sql = async <T extends Record<string, any> = Record<string, any>>(s: string, p: unknown[] = []) => (await t.db.tenantTx(TN, (q) => q.query<T>(s, p))).rows;
const json = (r: { body: string }) => JSON.parse(r.body);

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

describe("E2E tháng 11/2026: từ bảng công tới phiếu lương", () => {
  let runId = "";
  let runHash = "";
  let benefHash = "";
  let batchId = "";

  it("1. xử lý 8 ngoại lệ (5 sửa công duyệt đúng người, 3 xác nhận/bỏ qua có lý do) rồi khoá kỳ công 11", async () => {
    const lan = await t.login("lan@example.com");
    const who: Record<string, Agent> = { NV010: await t.login("nam@example.com"), NV015: await t.login("nam@example.com"), NV058: await t.login("my@example.com"), NV070: lan, NV072: lan };
    const items = json(await lan.get("/api/v1/attendance-exceptions?period=2026-11")).data.items;
    expect(items).toHaveLength(8);
    for (const x of items.filter((i: { correction: unknown }) => i.correction)) {
      const agent = who[x.employee_code];
      const scoped = json(await agent.get("/api/v1/attendance-exceptions?period=2026-11")).data.items.find((i: { id: string }) => i.id === x.id);
      const r = await agent.post(`/api/v1/time-corrections/${x.correction.id}/approve`, { decision: "approved", expected_subject_hash: scoped.correction.proposal_hash }, idem());
      expect(r.statusCode, `${x.employee_code} ${r.body}`).toBe(200);
    }
    for (const x of json(await lan.get("/api/v1/attendance-exceptions?period=2026-11")).data.items) {
      const action = x.category === "DOUBLE_IN" ? "confirm" : "dismiss";
      const r = await lan.post(`/api/v1/attendance-exceptions/${x.id}/resolve`, { action, reason: "Đã xác minh với quản lý trực tiếp, ghi nhận theo bằng chứng hiện có", expected_version: x.version }, idem());
      expect(r.statusCode, r.body).toBe(200);
    }
    const p = json(await lan.get("/api/v1/time-periods?period=2026-11")).data.selected;
    expect(p.can.lock).toBe(true);
    const r = await lan.post("/api/v1/time-periods/tp_2026_11/lock", { expected_version: p.period.version, confirm: true, note: "Khoá kỳ 11/2026 để tính lương" }, idem());
    expect(r.statusCode, r.body).toBe(200);
    const tp = (await sql<{ status: string; snapshot_id: string }>("SELECT status, snapshot_id FROM time_periods WHERE id = 'tp_2026_11'"))[0];
    expect(tp.status).toBe("locked");
    expect((await sql<{ n: number }>("SELECT count(*)::int AS n FROM time_snapshot_rows WHERE snapshot_id = $1", [tp.snapshot_id]))[0].n).toBe(122);
  });

  it("2. C&B tạo và tính kỳ lương 11 bản mới trên snapshot đã khoá (202 + job), bản xem trước bị thay thế", async () => {
    // Nghiệp vụ ngoài phạm vi bảng lương: khoản thu hồi tạm ứng của NV122 chuyển sang quyết toán nghỉ việc riêng
    await sql("UPDATE earning_events SET state = 'rejected' WHERE id = 'ee_adv_NV122_11'");
    const snapshot = (await sql<{ snapshot_id: string }>("SELECT snapshot_id FROM time_periods WHERE id = 'tp_2026_11'"))[0].snapshot_id;
    const trang = await t.login("trang@example.com");
    const r = await trang.post("/api/v1/payroll-runs", { pay_group_id: "pg_main", earning_period: "2026-11", payment_date: "2026-12-10", snapshot_id: snapshot, policy_revision_id: "pol_monthly_1", rule_pack_revision_ids: ["rp_vn_2026_h2"], run_type: "regular", calculate: true }, idem());
    expect(r.statusCode, r.body).toBe(202);
    runId = json(r).data.run_id;
    expect(json((await trang.get(`/api/v1/jobs/${json(r).data.job_id}`))).data.done).toBe(false);
    await t.drain();
    const run = json(await trang.get(`/api/v1/payroll-runs/${runId}`)).data;
    expect(run.run.status).toBe("calculated");
    expect(run.employees).toHaveLength(122);
    expect(run.employees.find((x: { employee_code: string }) => x.employee_code === "NV122").status).not.toBe("blocker");
    const old = (await sql<{ superseded_by: string | null; status: string }>("SELECT superseded_by, status FROM payroll_runs WHERE id = 'run_2026_11_reg_1'"))[0];
    expect(old.superseded_by).toBe(runId);
    // NV045 thay lương giữa kỳ: hai đoạn hiệu lực (T050)
    const nv45 = json(await trang.get(`/api/v1/payroll-runs/${runId}/employees/emp_nv045`)).data;
    expect(JSON.stringify(nv45)).toContain("2026-11-16");
  });

  it("3. người kiểm tra xử lý cảnh báo có lý do, người lập gửi kiểm tra, người kiểm tra duyệt (step-up) → tạo duyệt cuối", async () => {
    const minh = await t.login("minh@example.com", { stepUp: true });
    const v = json(await minh.get(`/api/v1/payroll-validations?run_id=${runId}`)).data;
    expect(v.issues.filter((i: { status: string; severity: string }) => i.status === "open" && i.severity === "blocker")).toHaveLength(0);
    for (const i of v.issues.filter((x: { status: string; waivable: boolean }) => x.status === "open" && x.waivable)) {
      const r = await minh.post(`/api/v1/payroll-issues/${i.id}/resolve`, { resolution: "accept_with_reason", reason: "Đã đối chiếu nguồn (CRM, sửa công đã duyệt) và chấp nhận biến động", expected_version: i.version }, idem());
      expect(r.statusCode, r.body).toBe(200);
    }
    const trang = await t.login("trang@example.com");
    const run = json(await trang.get(`/api/v1/payroll-runs/${runId}`)).data;
    const s = await trang.post(`/api/v1/payroll-runs/${runId}/submit`, { expected_version: run.run.version, expected_run_hash: run.run.run_hash }, idem());
    expect(s.statusCode, s.body).toBe(201);
    const c = await minh.post(`/api/v1/payroll-runs/${runId}/check`, { decision: "approved", expected_run_hash: run.run.run_hash }, idem());
    expect(c.statusCode, c.body).toBe(200);
    runHash = run.run.run_hash;
    benefHash = run.run.beneficiary_hash;
    expect(json(await trang.get(`/api/v1/payroll-runs/${runId}`)).data.run.status).toBe("checked");
  });

  it("4. người duyệt cuối: người lập/kiểm tra không duyệt được; duyệt đúng hash rồi khoá → nghĩa vụ chi (khoá ≠ đã chi)", async () => {
    const trang = await t.login("trang@example.com", { stepUp: true });
    const self = await trang.post(`/api/v1/payroll-runs/${runId}/approve`, { expected_run_hash: runHash, expected_beneficiary_hash: benefHash, decision: "approved" }, idem());
    expect(self.statusCode).toBe(403);
    const hung = await t.login("hung@example.com", { stepUp: true });
    const stale = await hung.post(`/api/v1/payroll-runs/${runId}/approve`, { expected_run_hash: "run:khac", expected_beneficiary_hash: benefHash, decision: "approved" }, idem());
    expect(stale.statusCode).toBe(409);
    const a = await hung.post(`/api/v1/payroll-runs/${runId}/approve`, { expected_run_hash: runHash, expected_beneficiary_hash: benefHash, decision: "approved" }, idem());
    expect(a.statusCode, a.body).toBe(200);
    const l = await hung.post(`/api/v1/payroll-runs/${runId}/lock`, { expected_run_hash: runHash }, idem());
    expect(l.statusCode, l.body).toBe(200);
    const st = (await sql<{ status: string }>("SELECT status FROM payroll_runs WHERE id = $1", [runId]))[0];
    expect(st.status).toBe("locked");
    const ob = await sql<{ n: number; open: number }>("SELECT count(*)::int AS n, count(*) FILTER (WHERE status = 'open')::int AS open FROM payment_obligations WHERE run_id = $1", [runId]);
    expect(ob[0].n).toBeGreaterThan(100);
    expect(ob[0].open).toBe(ob[0].n);
  });

  it("5. kế toán tạo lô, xuất tệp (step-up): exported, chưa paid; nhập sao kê chính xác cho tất cả trừ 1 dòng → còn phải chi đúng 1 dòng", async () => {
    const minh = await t.login("minh@example.com", { stepUp: true });
    const obls = await sql<{ id: string }>("SELECT id FROM payment_obligations WHERE run_id = $1 ORDER BY id", [runId]);
    const c = await minh.post("/api/v1/payment-batches", { locked_run_id: runId, obligation_ids: obls.map((o) => o.id) }, idem());
    expect(c.statusCode, c.body).toBe(201);
    batchId = json(c).data.batch_id;
    const ex = await minh.post(`/api/v1/payment-batches/${batchId}/export`, { expected_version: 1 }, idem());
    expect(ex.statusCode, ex.body).toBe(200);
    expect(json(ex).data.state).toBe("exported");
    expect(json(ex).data.paid).toBe(false);
    const det = json(await minh.get(`/api/v1/payment-batches/${batchId}`)).data;
    const lines = det.lines as { payment_ref: string; amount: string; beneficiary: { token: string } }[];
    const header = ["external_ref", "payment_ref", "amount", "currency", "beneficiary_token", "beneficiary_name", "status", "observed_at"];
    const rows = lines.slice(1).map((l, i) => [`BANK-E2E-${i}`, l.payment_ref, l.amount, "VND", l.beneficiary.token, "", "settled", "2026-12-10T10:00:00+07:00"]);
    const csv = [header, ...rows].map((r) => r.join(",")).join("\n");
    const imp = await minh.post("/api/v1/payment-imports", { file_name: "sao-ke-e2e.csv", csv, mode: "commit" }, idem());
    expect(imp.statusCode, imp.body).toBe(201);
    const after = json(await minh.get(`/api/v1/payment-batches/${batchId}`)).data;
    expect(after.summary.fully_settled).toBe(false);
    expect(after.summary.outstanding_amount).toBe(lines[0].amount);
  });

  it("6. phát phiếu lương theo phiên bản; nhân viên chỉ mở phiếu của mình, mở lần đầu → 'đã xem' qua outbox (không phải đồng ý)", async () => {
    const trang = await t.login("trang@example.com");
    const p = await trang.post("/api/v1/payslip-publications", { run_id: runId, expected_run_hash: runHash }, idem());
    expect([200, 201]).toContain(p.statusCode);
    const linh = await t.login("linh@example.com");
    const mine = json(await linh.get("/api/v1/me/payslips")).data.items as { id: string; period: string }[];
    const nov = mine.find((x) => x.period === "2026-11" && x.id.includes(runId));
    expect(nov, JSON.stringify(mine)).toBeTruthy();
    const other = (await sql<{ id: string }>("SELECT id FROM payslips WHERE run_id = $1 AND employment_id <> 'emp_nv001' LIMIT 1", [runId]))[0];
    expect((await linh.get(`/api/v1/me/payslips/${other.id}`)).statusCode).toBe(404);
    expect((await linh.get(`/api/v1/me/payslips/${nov!.id}`)).statusCode).toBe(200);
    await t.drain();
    const st = (await sql<{ status: string }>("SELECT status FROM payslips WHERE id = $1", [nov!.id]))[0];
    expect(st.status).toBe("viewed");
    const inst = (await sql<{ state: string }>("SELECT state FROM payment_instructions WHERE batch_id = $1 AND employment_id = 'emp_nv001'", [batchId]))[0];
    expect(inst.state).not.toBe("viewed");
  });

  it("7. Tổng quan và phân tích đọc kỳ đã khoá: quỹ gross tháng 11 là số chốt", async () => {
    const ceo = await t.login("bao@example.com");
    const o = json(await ceo.get("/api/v1/overview?period=2026-11")).data;
    expect(o.gross_forecast.run_id).toBe(runId);
    const total = (await sql<{ totals: { gross: string } }>("SELECT totals FROM payroll_runs WHERE id = $1", [runId]))[0].totals.gross;
    expect(o.gross_forecast.value).toBe(total);
    expect(o.exceptions?.value ?? o.time_exceptions?.value ?? 0).toBe(0);
  });
});

describe("Ghép nối: đổi tài khoản nhận lương làm mất hiệu lực duyệt bảng lương chưa khoá (P06)", () => {
  it("BeneficiaryVersionChanged → approval kiểm tra kỳ 11 xem trước invalidated, consumer idempotent", async () => {
    const t2 = await createTestApp();
    try {
      const before = (await t2.db.tenantTx(TN, (q) => q.query<{ state: string }>("SELECT state FROM approval_requests WHERE id = 'apr_run_11_check'"))).rows[0];
      expect(before.state).toBe("pending");
      await t2.db.tenantTx(TN, (q) => q.query("INSERT INTO outbox_events (id, tenant_id, legal_entity_id, aggregate_type, aggregate_id, aggregate_version, type, schema_version, correlation_id, payload, occurred_at) VALUES ('evt_ben_test','tn_taki','le_taki','beneficiary','ben_x',1,'BeneficiaryVersionChanged',1,'trc_test',$1,$2)", [JSON.stringify({ employment_id: "emp_nv001", beneficiary_version_id: "ben_x" }), t2.clock.nowIso()]));
      await t2.drain();
      await t2.drain();
      const after = (await t2.db.tenantTx(TN, (q) => q.query<{ state: string }>("SELECT state FROM approval_requests WHERE id = 'apr_run_11_check'"))).rows[0];
      expect(after.state).toBe("invalidated");
      const n = (await t2.db.system.query<{ n: number }>("SELECT count(*)::int AS n FROM inbox_receipts WHERE event_id = 'evt_ben_test'")).rows[0].n;
      expect(n).toBe(1);
    } finally {
      await t2.close();
    }
  });
});
