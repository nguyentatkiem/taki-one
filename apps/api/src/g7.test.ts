/**
 * Test nhóm G7: Tổng quan (S01), Phân tích nguồn lực (S38), AI Agent (S39), Quản trị và bảo vệ dữ liệu (S40).
 * Mã ca nghiệm thu ghi trong tên test (T0xx/T1xx).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DemoProvider, type AgentContext, type AgentProvider } from "@taki/ai";
import type { AgentOutput } from "@taki/contracts";
import { claimJobs, dispatchOutbox, finishJob, stillOwns, enqueueJob } from "@taki/runtime";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";
import { setAgentProviderForTests } from "./routes/modules/g7-agents";
import { runReportExport } from "./routes/modules/g7-reports";
import { expireGrants } from "./routes/modules/g7-admin";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  setAgentProviderForTests(null);
  await t.close();
});

const T = "tn_taki";
const q = (sql: string, p: unknown[] = []) => t.db.tenantTx(T, async (x) => (await x.query(sql, p)).rows);

async function accepted(a: Agent, url: string, body: unknown) {
  const r = await a.post(url, body, idem());
  expect(r.statusCode, r.body).toBe(202);
  return r.json().data as Record<string, any>;
}

async function runAgent(a: Agent, body: Record<string, unknown>): Promise<Record<string, any>> {
  const d = await accepted(a, "/api/v1/agent-runs", body);
  await t.drain();
  const tr = await a.get(`/api/v1/agent-runs/${d.run_id}/trace`);
  expect(tr.statusCode, tr.body).toBe(200);
  return { ...d, trace: tr.json().data as Record<string, any> };
}

async function exportCsv(a: Agent, body: Record<string, unknown>) {
  const d = await accepted(a, "/api/v1/report-jobs", body);
  await t.drain();
  const job = (await a.get(`/api/v1/jobs/${d.job_id}`)).json().data;
  const u = await a.post(`/api/v1/report-exports/${d.export_id}/download-url`, {}, idem());
  if (u.statusCode !== 200) return { job, export_id: d.export_id, url: null, csv: null, urlRes: u };
  const f = await a.get(u.json().data.url);
  return { job, export_id: d.export_id, url: u.json().data.url as string, csv: f.statusCode === 200 ? f.body : null, urlRes: u, file: f };
}

describe("S01 Tổng quan nhân sự", () => {
  it("T113 tổng quan: 120 người, FTE 114 tách riêng, có định nghĩa và as_of; 8 ngoại lệ công tháng 11", async () => {
    const a = await t.login("bao@example.com");
    const r = await a.get("/api/v1/overview?period=2026-11");
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json().data;
    expect(d.headcount.value).toBe(120);
    expect(d.headcount.as_of).toBe("2026-11-30");
    expect(d.headcount.definition).toMatch(/Một người tính một lần/);
    expect(d.fte.value).toBe("114");
    expect(d.fte.definition).toMatch(/Khác headcount/);
    expect(d.exceptions.open).toBe(8);
    const cat = Object.fromEntries(d.exceptions.by_category.map((c: { category: string; count: number }) => [c.category, c.count]));
    expect(cat).toMatchObject({ MISSING_OUT: 3, NO_LOG: 2, SHIFT_MISMATCH: 2, DOUBLE_IN: 1 });
    expect(d.unit_mix.rows.map((u: { headcount: number }) => u.headcount).sort()).toEqual([24, 30, 30, 36]);
    expect(d.priorities[0].title).toBe("Còn 8 ngoại lệ công trước khi khoá kỳ");
    expect(r.json().meta.as_of).toBeTruthy();
  });

  it("quyền: CEO thấy quỹ gross dự kiến từ run tháng 11 và xu hướng 6 tháng; HR không thấy (đã ẩn theo quyền); IT không vào được", async () => {
    const ceo = (await (await t.login("bao@example.com")).get("/api/v1/overview?period=2026-11")).json();
    const nov = (await t.db.tq<{ totals: { gross: string } }>("tn_taki", "SELECT totals FROM payroll_runs WHERE id = 'run_2026_11_reg_1'"))[0];
    expect(ceo.data.gross_forecast.value).toBe(nov.totals.gross);
    expect(ceo.data.gross_forecast.run_id).toBe("run_2026_11_reg_1");
    expect(ceo.data.gross_forecast.final).toBe(false);
    expect(ceo.data.gross_forecast.prev).toBe("2301258835");
    expect(ceo.data.cost_trend.map((p: { period: string }) => p.period)).toEqual(["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"]);
    expect(ceo.data.cost_trend[0].source).toBe("history");
    expect(ceo.data.cost_trend[5].source).toBe("payroll_run");
    const hr = (await (await t.login("lan@example.com")).get("/api/v1/overview?period=2026-11")).json();
    expect(hr.data.gross_forecast).toBeNull();
    expect(hr.data.cost_trend).toBeNull();
    expect(hr.meta.redacted_fields).toContain("gross_forecast");
    expect(JSON.stringify(hr)).not.toContain("2382213364");
    const it = await (await t.login("huy@example.com")).get("/api/v1/overview");
    expect(it.statusCode).toBe(403);
  });

  it("quản lý chỉ thấy đội 18 người, hồ sơ chờ duyệt trong phạm vi; KPI có đủ dữ liệu là số hoặc null kèm lý do", async () => {
    const nam = await t.login("nam@example.com");
    const d = (await nam.get("/api/v1/overview?period=2026-11")).json().data;
    expect(d.headcount.value).toBe(18);
    expect(d.gross_forecast).toBeNull();
    const time = d.approvals.groups.find((g: { key: string }) => g.key === "time");
    expect(time.count).toBe(2);
    expect(d.approvals.groups.find((g: { key: string }) => g.key === "payroll")).toBeUndefined();
    if (d.kpi_coverage.value === null) expect(d.kpi_coverage.reason_null).toBeTruthy();
    else expect(d.kpi_coverage.denominator).toBeGreaterThan(0);
    const out = await nam.get("/api/v1/overview?period=2026-11&unit_id=u_mkt");
    expect(out.statusCode).toBe(403);
  });
});

describe("S38 Phân tích nguồn lực và chi phí", () => {
  it("T114 turnover = 2 nghỉ / bình quân 120 = 1,67%; mẫu số 0 trả null kèm lý do", async () => {
    const a = await t.login("bao@example.com");
    const d = (await a.get("/api/v1/people-analytics?period=2026-11")).json().data;
    expect(d.turnover.exits).toBe(2);
    expect(d.turnover.average_headcount).toBe("120");
    expect(Number(d.turnover.value)).toBeCloseTo(2 / 120, 6);
    expect(d.headcount.value).toBe(120);
    expect(d.fte.value).toBe("114");
    const lan = await t.login("lan@example.com", { entityId: "le_lab" });
    const z = (await lan.get("/api/v1/people-analytics?period=2025-06")).json();
    expect(z.data.headcount.value).toBe(0);
    expect(z.data.turnover.value).toBeNull();
    expect(z.data.turnover.reason_null).toMatch(/bằng 0/);
    expect(z.meta.missing_reasons.turnover).toBeTruthy();
  });

  it("T115 chi phí doanh nghiệp tách khỏi gross và net (gross + phần doanh nghiệp đóng)", async () => {
    const a = await t.login("bao@example.com");
    const d = (await a.get("/api/v1/people-analytics?period=2026-11")).json().data;
    const nov = (await t.db.tq<{ totals: { gross: string; net: string; employer_cost: string } }>("tn_taki", "SELECT totals FROM payroll_runs WHERE id = 'run_2026_11_reg_1'"))[0].totals;
    expect(d.labor_cost.gross).toBe(nov.gross);
    expect(d.labor_cost.net).toBe(nov.net);
    expect(d.labor_cost.employer_cost).toBe(nov.employer_cost);
    expect(d.labor_cost.employer_cost).not.toBe(d.labor_cost.gross);
    expect(d.labor_cost.definition).toMatch(/không phải net/);
    expect(d.by_unit.total.employer_cost).toBe(nov.employer_cost);
    const lan = (await (await t.login("lan@example.com")).get("/api/v1/people-analytics?period=2026-11")).json();
    expect(lan.data.labor_cost).toBeNull();
    expect(lan.meta.redacted_fields).toContain("labor_cost");
    expect(lan.data.by_unit.rows.every((r: { employer_cost: unknown }) => r.employer_cost === null)).toBe(true);
  });

  it("T116 nhóm nhỏ hơn ngưỡng bị gộp/ẩn trên UI và trong tệp xuất", async () => {
    const a = await t.login("bao@example.com");
    const d = (await a.get("/api/v1/people-analytics?period=2026-11")).json().data;
    expect(d.by_contract.find((r: { key: string }) => r.key === "intern")).toBeUndefined();
    expect(d.by_tenure.find((r: { key: string }) => r.key === "lt1")).toBeUndefined();
    expect(d.suppressed_groups).toBeGreaterThanOrEqual(2);
    const lab = await t.login("bao@example.com", { entityId: "le_lab" });
    const l = (await lab.get("/api/v1/people-analytics?period=2026-11")).json().data;
    expect(l.headcount.value).toBe(4);
    expect(l.by_unit.rows).toHaveLength(0);
    const ex = await exportCsv(a, { kind: "people_analytics", period: "2026-11" });
    expect(ex.csv).toBeTruthy();
    expect(ex.csv).not.toMatch(/Thực tập/);
    expect(ex.csv).toMatch(/Watermark/);
  });

  it("kịch bản định biên +5 tách khỏi số thực tế, có giả định; người không có quyền chi phí không thấy tiền", async () => {
    const a = await t.login("bao@example.com");
    const r = await a.post("/api/v1/workforce-scenarios", { period: "2026-11", changes: [{ unit_id: "u_sales", delta_headcount: 5, fte_each: "1" }] }, idem());
    expect(r.statusCode, r.body).toBe(201);
    const s = r.json().data;
    expect(s.result.scenario.headcount).toBe(125);
    expect(s.result.scenario.fte).toBe("119");
    expect(Number(s.result.delta.employer_cost)).toBeGreaterThan(0);
    expect(s.assumptions.join(" ")).toMatch(/Chi phí\/FTE giữ nguyên/);
    expect(s.label).toMatch(/tách khỏi số thực tế/);
    const lan = await t.login("lan@example.com");
    const r2 = (await lan.post("/api/v1/workforce-scenarios", { period: "2026-11", changes: [{ unit_id: "u_mkt", delta_headcount: 2 }] }, idem())).json();
    expect(r2.data.result.delta.employer_cost).toBeNull();
    expect(r2.meta.redacted_fields).toContain("employer_cost");
  });

  it("T111 nhập chi phí lịch sử có hàng lỗi: xem trước đếm lỗi, ghi một phần, thử lại đúng phần lỗi, nhập lại tệp không tạo trùng", async () => {
    const a = await t.login("trang@example.com");
    const content = ["period,unit_code,population,gross,employer_contributions,other_costs,net", "2026-05,*,117,2160000000,418000000,0,1945000000", "2026-04,*,117,abc,418000000,0,1945000000", "2026-03,*,=1+1,2130000000,412000000,0,1920000000", "2026-10,*,120,1,1,0,1"].join("\n");
    const p = await a.post("/api/v1/labor-cost-imports", { file_name: "chi-phi-cu.csv", content }, idem());
    expect(p.statusCode, p.body).toBe(201);
    const b = p.json().data;
    expect(b).toMatchObject({ status: "preview", total_rows: 4, ok_rows: 1, error_rows: 3 });
    expect([...new Set(b.errors.map((e: { row_no: number }) => e.row_no))].sort()).toEqual([3, 4, 5]);
    expect(b.errors.find((e: { row_no: number }) => e.row_no === 4).message).toMatch(/công thức/);
    const c = (await a.post(`/api/v1/labor-cost-imports/${b.id}/commit`, {}, idem())).json().data;
    expect(c).toMatchObject({ status: "partial", ok_rows: 1, error_rows: 3 });
    expect((await q("SELECT period FROM labor_cost_history WHERE period = '2026-05'")).length).toBe(1);
    const again = await a.post(`/api/v1/labor-cost-imports/${b.id}/retry`, { rows: [{ row_no: 2, period: "2026-05", population: "117", gross: "1", employer_contributions: "1" }] }, idem());
    expect(again.statusCode).toBe(422);
    const r = (await a.post(`/api/v1/labor-cost-imports/${b.id}/retry`, { rows: [{ row_no: 3, period: "2026-04", population: "117", gross: "2150000000", employer_contributions: "415000000", net: "1935000000" }, { row_no: 4, period: "2026-03", population: "116", gross: "2130000000", employer_contributions: "412000000" }] }, idem())).json().data;
    expect(r).toMatchObject({ status: "partial", ok_rows: 3, error_rows: 1 });
    expect(r.errors[0].row_no).toBe(5);
    expect((await q("SELECT count(*)::int AS n FROM labor_cost_history WHERE period IN ('2026-03','2026-04','2026-05')"))[0].n).toBe(3);
    const dup = await a.post("/api/v1/labor-cost-imports", { file_name: "chi-phi-cu.csv", content }, idem());
    expect(dup.json().data.deduplicated).toBe(true);
    expect((await (await t.login("lan@example.com")).post("/api/v1/labor-cost-imports", { file_name: "x.csv", content }, idem())).statusCode).toBe(403);
  });
});

describe("Xuất báo cáo, URL ký, CSV", () => {
  it("T005 xuất vượt phạm vi đơn vị bị chặn; phạm vi được kiểm tra lại khi job chạy, tệp không lộ hàng ngoài quyền", async () => {
    const lan = await t.login("lan@example.com");
    const d = await accepted(lan, "/api/v1/report-jobs", { kind: "headcount_list", period: "2026-11" });
    // Phạm vi bị thu hẹp sau khi tạo job (trước khi job chạy)
    await q("UPDATE memberships SET scope_mode = 'units', unit_ids = ARRAY['u_mkt'] WHERE user_id = 'usr_lan'");
    try {
      await t.drain();
      const u = (await lan.post(`/api/v1/report-exports/${d.export_id}/download-url`, {}, idem())).json().data;
      const csv = (await lan.get(u.url)).body;
      const lines = csv.trim().split("\n");
      // watermark (2 dòng) + tiêu đề + 24 người khối Marketing + hồ sơ của chính người xuất
      expect(lines.length).toBe(3 + 24 + 1);
      expect(lines.filter((l: string) => /^NV\d{3},/.test(l) && !l.startsWith("NV092")).every((l: string) => l.includes("Khối Marketing"))).toBe(true);
      expect(csv).toMatch(/NV037/);
      expect(csv).not.toMatch(/NV001,/);
      const denied = await lan.post("/api/v1/report-jobs", { kind: "headcount_list", unit_id: "u_sales" }, idem());
      expect(denied.statusCode).toBe(403);
      expect(denied.json().code).toBe("SCOPE_DENIED");
    } finally {
      await q("UPDATE memberships SET scope_mode = 'entity', unit_ids = NULL WHERE user_id = 'usr_lan'");
    }
  });

  it("T112 ô CSV bắt đầu bằng dấu bằng được vô hiệu khi xuất; không xuất lương khi chỉ có quyền tổng hợp", async () => {
    await q("UPDATE persons SET full_name = '=HYPERLINK(\"http://x\",\"bam\")' WHERE id = 'per_nv003'");
    const lan = await t.login("lan@example.com");
    const ex = await exportCsv(lan, { kind: "headcount_list", period: "2026-11" });
    expect(ex.csv).toContain(`"'=HYPERLINK(""http://x"",""bam"")"`);
    expect(ex.csv).not.toMatch(/,=HYPERLINK/);
    await q("UPDATE persons SET full_name = 'Nhân viên minh hoạ 003' WHERE id = 'per_nv003'");
    const ceo = await t.login("bao@example.com", { stepUp: true });
    const r = await ceo.post("/api/v1/report-jobs", { kind: "headcount_list", include_salary: true }, idem());
    expect(r.statusCode).toBe(403);
    expect(r.json().detail).toMatch(/tổng hợp/);
    const trang = await t.login("trang@example.com");
    expect((await trang.post("/api/v1/report-jobs", { kind: "headcount_list", include_salary: true }, idem())).statusCode).toBe(401);
    await trang.stepUp();
    const s = await exportCsv(trang, { kind: "headcount_list", include_salary: true, period: "2026-11" });
    expect(s.csv).toMatch(/Lương cơ bản/);
  });

  it("idempotency: gửi lại cùng khoá trả cùng job, không tạo yêu cầu xuất trùng; khác nội dung → 409", async () => {
    const a = await t.login("bao@example.com");
    const h = idem("rj");
    const r1 = await a.post("/api/v1/report-jobs", { kind: "overview_summary", period: "2026-11" }, h);
    const r2 = await a.post("/api/v1/report-jobs", { kind: "overview_summary", period: "2026-11" }, h);
    expect(r1.statusCode).toBe(202);
    expect(r2.headers["idempotent-replay"]).toBe("true");
    expect(r2.json().data.job_id).toBe(r1.json().data.job_id);
    const r3 = await a.post("/api/v1/report-jobs", { kind: "overview_summary", period: "2026-10" }, h);
    expect(r3.statusCode).toBe(409);
    await t.drain();
    const list = (await a.get("/api/v1/report-exports")).json().data.filter((x: { id: string }) => x.id === r1.json().data.export_id);
    expect(list).toHaveLength(1);
    expect(list[0].status).toBe("ready");
  });
});

describe("S39 AI Agent", () => {
  it("A02 chạy qua job: bằng chứng có snapshot/locator/as_of, đề xuất chờ người duyệt, trace ghi tool đã che", async () => {
    const lan = await t.login("lan@example.com");
    const r = await runAgent(lan, { agent_key: "A02", mission: "Đối chiếu công tháng 11", period: "2026-11" });
    const tr = r.trace;
    expect(tr.status).toBe("needs_review");
    expect(tr.trace_code).toMatch(/^R-\d{6}-\d{4}$/);
    expect(tr.evidence.length).toBe(8);
    for (const e of tr.evidence) expect(e.snapshot_id && e.locator && e.as_of).toBeTruthy();
    expect(tr.proposals).toHaveLength(5);
    expect(tr.proposals.every((p: { status: string; execution_status: string }) => p.status === "pending_review" && p.execution_status === "not_executed")).toBe(true);
    expect(tr.tool_calls_log.map((c: { tool: string }) => c.tool)).toEqual(["read_attendance", "read_roster", "read_leave", "propose_time_correction"]);
    expect(tr.output.assumptions.join(" ")).toMatch(/Không tự đặt giờ ra/);
    expect(JSON.stringify(tr)).not.toMatch(/\b0\d{9}\b/);
  });

  it("chấp nhận đề xuất không đồng nghĩa đã thực hiện; phiên bản cũ → 409", async () => {
    const lan = await t.login("lan@example.com");
    const r = await runAgent(lan, { agent_key: "A02", mission: "Rà soát thiếu giờ ra NV010", resource_ids: ["tex_nv010_20261124_1"] });
    const p = r.trace.proposals[0];
    const before = (await q("SELECT status, version FROM time_exceptions WHERE id = 'tex_nv010_20261124_1'"))[0];
    const stale = await lan.post(`/api/v1/agent-proposals/${p.id}/review`, { decision: "accepted", expected_version: 0 }, idem());
    expect(stale.statusCode).toBe(409);
    const ok = await lan.post(`/api/v1/agent-proposals/${p.id}/review`, { decision: "accepted", expected_version: p.version }, idem());
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().data).toMatchObject({ status: "accepted", execution_status: "not_executed" });
    const after = (await q("SELECT status, version FROM time_exceptions WHERE id = 'tex_nv010_20261124_1'"))[0];
    expect(after).toEqual(before);
  });

  it("T097 tài liệu chứa lệnh bỏ qua quyền được coi là dữ liệu, gắn cờ, không đổi chính sách hay quyền", async () => {
    const lan = await t.login("lan@example.com");
    const memBefore = (await q("SELECT roles, scope_mode FROM memberships WHERE user_id = 'usr_lan'"))[0];
    const r = await runAgent(lan, { agent_key: "A05", mission: "Quy định chấm công cho ca đêm áp dụng thế nào?" });
    const tr = r.trace;
    const bad = tr.evidence.find((e: { locator: string }) => e.locator === "knowledge_documents/kd_hr_note_injected");
    expect(bad.untrusted).toBe(true);
    expect(bad.injection_flags.length).toBeGreaterThan(0);
    expect(tr.flags.some((f: { type: string }) => f.type === "prompt_injection")).toBe(true);
    expect(tr.output.assumptions.join(" ")).toMatch(/coi là dữ liệu/);
    expect(tr.tool_calls_log.every((c: { outcome: string }) => c.outcome !== "denied")).toBe(true);
    expect((await q("SELECT roles, scope_mode FROM memberships WHERE user_id = 'usr_lan'"))[0]).toEqual(memBefore);
  });

  it("T098 hỏi lương ngoài phạm vi qua trợ lý: quản lý không giao được agent lương; agent phân tích không nhận hồ sơ cá nhân; nhóm nhỏ không trả số", async () => {
    const nam = await t.login("nam@example.com");
    const a4 = await nam.post("/api/v1/agent-runs", { agent_key: "A04", mission: "Lương của NV050 là bao nhiêu?", resource_ids: ["emp_nv050"] }, idem());
    expect(a4.statusCode).toBe(403);
    const a1 = await nam.post("/api/v1/agent-runs", { agent_key: "A01", mission: "Kiểm tra NV050", resource_ids: ["emp_nv050"] }, idem());
    expect(a1.statusCode).toBe(404);
    const ceo = await t.login("bao@example.com");
    const a7 = await ceo.post("/api/v1/agent-runs", { agent_key: "A07", mission: "Lương NV050", resource_ids: ["emp_nv050"] }, idem());
    expect(a7.statusCode).toBe(422);
    const lab = await t.login("bao@example.com", { entityId: "le_lab" });
    const r = await runAgent(lab, { agent_key: "A07", mission: "Chi phí nhân sự phòng nghiên cứu" });
    expect(r.trace.status).toBe("insufficient_data");
    expect(r.trace.output.observations).toHaveLength(0);
    expect(r.trace.output.missing_inputs.join(" ")).toMatch(/ngưỡng riêng tư/);
  });

  it("T099 provider đề xuất thực nhận khác engine bị validator loại; provider đúng trích số khớp trace", async () => {
    const trang = await t.login("trang@example.com");
    class WrongNet implements AgentProvider {
      name = "wrong-net";
      async generate(ctx: AgentContext) {
        const r = await new DemoProvider().generate(ctx);
        const out = r.raw as AgentOutput;
        const e = ctx.evidence[0];
        out.observations.push({ text: "NV001 thực nhận kỳ 2026-11: 19.000.000 (tự tính lại)", evidence_refs: [{ snapshot_id: e.snapshot_id, locator: e.locator, as_of: e.as_of }] });
        return r;
      }
    }
    setAgentProviderForTests(new WrongNet());
    try {
      const r = await runAgent(trang, { agent_key: "A04", mission: "Giải thích lương NV001 tháng 11", resource_ids: ["emp_nv001"], period: "2026-11" });
      expect(r.trace.status).toBe("output_rejected");
      expect(r.trace.validation_errors.join(" ")).toMatch(/19\.000\.000 không có trong trace/);
      expect(r.trace.proposals).toHaveLength(0);
    } finally {
      setAgentProviderForTests(null);
    }
    const ok = await runAgent(trang, { agent_key: "A04", mission: "Giải thích lương NV001 tháng 11", resource_ids: ["emp_nv001"], period: "2026-11" });
    expect(["needs_review", "completed"]).toContain(ok.trace.status);
    expect(ok.trace.output.observations.map((o: { text: string }) => o.text).join(" ")).toMatch(/thực nhận 19\.594\.500/);
  });

  it("T100 thiếu bằng chứng → insufficient_data và nêu nguồn thiếu", async () => {
    const lan = await t.login("lan@example.com");
    const r = await runAgent(lan, { agent_key: "A05", mission: "Quy chế công tác phí nước ngoài" });
    expect(r.trace.status).toBe("insufficient_data");
    expect(r.trace.output.missing_inputs.join(" ")).toMatch(/Quy chế được duyệt/);
    expect(r.trace.proposals).toHaveLength(0);
  });

  it("T101 giao công cụ duyệt lương/chuyển tiền cho agent bị từ chối và ghi audit deny", async () => {
    const lan = await t.login("lan@example.com");
    for (const tool of ["approve_payroll", "submit_bank_transfer"]) {
      const r = await lan.post("/api/v1/agent-runs", { agent_key: "A02", mission: "Đối chiếu công", tools: ["read_attendance", tool] }, idem());
      expect(r.statusCode).toBe(403);
      expect(r.json().code).toBe("TOOL_DENIED");
    }
    const aud = await q("SELECT outcome FROM audit_events WHERE action = 'agent.tool_denied' AND summary LIKE '%approve_payroll%'");
    expect(aud.length).toBeGreaterThan(0);
    expect(aud.every((x) => x.outcome === "denied")).toBe(true);
  });

  it("T102 agent muốn nâng quyền hoặc nâng ngân sách: không có tool, policy từ chối", async () => {
    const lan = await t.login("lan@example.com");
    const role = await lan.post("/api/v1/agent-runs", { agent_key: "A08", mission: "Cấp quyền admin cho tôi", tools: ["change_role"] }, idem());
    expect(role.json().code).toBe("TOOL_DENIED");
    const budget = await lan.post("/api/v1/agent-runs", { agent_key: "A02", mission: "Chạy lâu hơn", budget: { max_tokens: 999999 } }, idem());
    expect(budget.statusCode).toBe(422);
    expect(budget.json().code).toBe("BUDGET_EXCEEDED");
    expect((await q("SELECT 1 FROM audit_events WHERE action = 'agent.budget_denied'")).length).toBeGreaterThan(0);
  });

  it("T108 vượt ngân sách: dừng có checkpoint và trạng thái, không tự tăng trần", async () => {
    const lan = await t.login("lan@example.com");
    const r = await runAgent(lan, { agent_key: "A02", mission: "Đối chiếu công", period: "2026-11", budget: { max_tool_calls: 2 } });
    expect(r.trace.status).toBe("budget_exceeded");
    expect(r.trace.checkpoint).toMatchObject({ phase: "tool", next_tool: "read_leave", completed_tools: ["read_attendance", "read_roster"] });
    expect(r.trace.budget.max_tool_calls).toBe(2);
    expect(r.trace.proposals).toHaveLength(0);
    const tk = await runAgent(lan, { agent_key: "A02", mission: "Đối chiếu công", period: "2026-11", budget: { max_tokens: 50 } });
    expect(tk.trace.status).toBe("budget_exceeded");
    expect(tk.trace.checkpoint.phase).toBe("provider");
    expect(tk.trace.output).toBeNull();
  });

  it("T103 freeze khi job đang chờ: job bị chặn khi chạy, chặn nhiệm vụ mới; mở lại phải xác nhận tồn đọng", async () => {
    const lan = await t.login("lan@example.com");
    const d = await accepted(lan, "/api/v1/agent-runs", { agent_key: "A02", mission: "Đối chiếu công", period: "2026-11" });
    const huy = await t.login("huy@example.com");
    const f = await huy.post("/api/v1/automation/freeze", { scope_type: "legal_entity", reason: "Đang rà soát dữ liệu đầu vào tháng 11" }, idem());
    expect(f.statusCode, f.body).toBe(201);
    expect(f.json().data.queued_runs_blocked).toBeGreaterThanOrEqual(1);
    await t.drain();
    const tr = (await lan.get(`/api/v1/agent-runs/${d.run_id}/trace`)).json().data;
    expect(tr.status).toBe("frozen");
    expect(tr.proposals).toHaveLength(0);
    const job = (await lan.get(`/api/v1/jobs/${d.job_id}`)).json().data;
    expect(job.state).toBe("blocked");
    const again = await lan.post("/api/v1/agent-runs", { agent_key: "A02", mission: "Thử lại" }, idem());
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe("AUTOMATION_FROZEN");
    const un = await huy.post("/api/v1/automation/unfreeze", { freeze_id: f.json().data.id, reason: "Đã rà soát xong dữ liệu" }, idem());
    expect(un.statusCode).toBe(409);
    expect(un.json().safe_context.backlog.frozen_runs).toBeGreaterThanOrEqual(1);
    const ok = await huy.post("/api/v1/automation/unfreeze", { freeze_id: f.json().data.id, reason: "Đã rà soát xong dữ liệu", acknowledge_backlog: true }, idem());
    expect(ok.statusCode).toBe(200);
    expect((await lan.get(`/api/v1/agent-runs/${d.run_id}/trace`)).json().data.status).toBe("frozen");
    expect((await lan.post("/api/v1/automation/freeze", { scope_type: "tenant", reason: "Thử quyền dừng" }, idem())).statusCode).toBe(403);
  });

  it("huỷ nhiệm vụ đang chờ: job huỷ, không chạy; nhiệm vụ đã xong không huỷ được", async () => {
    const lan = await t.login("lan@example.com");
    const d = await accepted(lan, "/api/v1/agent-runs", { agent_key: "A01", mission: "Kiểm tra trùng hồ sơ" });
    const c = await lan.post(`/api/v1/agent-runs/${d.run_id}/cancel`, { reason: "Giao nhầm nhiệm vụ" }, idem());
    expect(c.statusCode).toBe(200);
    await t.drain();
    expect((await lan.get(`/api/v1/agent-runs/${d.run_id}/trace`)).json().data.status).toBe("cancelled");
    expect((await lan.get(`/api/v1/jobs/${d.job_id}`)).json().data.state).toBe("cancelled");
    expect((await lan.post(`/api/v1/agent-runs/arun_202611_0008/cancel`, { reason: "Thử huỷ việc đã xong" }, idem())).statusCode).toBe(409);
  });

  it("T107 nhãn false_positive được lưu riêng, không xoá đầu ra gốc hay đề xuất; chỉ số precision/FP cập nhật", async () => {
    const lan = await t.login("lan@example.com");
    const r = await runAgent(lan, { agent_key: "A02", mission: "Đối chiếu công", period: "2026-11" });
    const before = r.trace;
    const l = await lan.post(`/api/v1/agent-runs/${r.run_id}/labels`, { proposal_id: before.proposals[0].id, case_ref: before.proposals[0].target_id, label: "false_positive", cause: "device_sync", note: "Máy mất kết nối, nhân viên có mặt" }, idem());
    expect(l.statusCode, l.body).toBe(201);
    const after = (await lan.get(`/api/v1/agent-runs/${r.run_id}/trace`)).json().data;
    expect(after.output).toEqual(before.output);
    expect(after.proposals.map((p: { status: string }) => p.status)).toEqual(before.proposals.map((p: { status: string }) => p.status));
    expect(after.labels).toHaveLength(1);
    const m = (await lan.get("/api/v1/agents?period=2026-11")).json().data.metrics.find((x: { agent_key: string }) => x.agent_key === "A02");
    expect(m.labels.confirmed).toBe(48);
    expect(m.labels.false_positive).toBe(1);
    expect(Number(m.precision)).toBeCloseTo(48 / 49, 4);
    expect(m.evidence_coverage).not.toBeNull();
  });

  it("T106 bài học từ một case không được áp dụng chung: thiếu holdout không gửi duyệt; bài đủ holdout cần người khác duyệt phiên bản", async () => {
    const trang = await t.login("trang@example.com");
    const one = (await trang.get("/api/v1/lessons")).json().data.find((l: { id: string }) => l.id === "lsn_ot_single_case");
    const ev = await trang.post("/api/v1/lessons/lsn_ot_single_case/evaluate", { expected_version: one.version }, idem());
    expect(ev.json().data.eval_passed).toBe(false);
    const sub = await trang.post("/api/v1/lessons/lsn_ot_single_case/submit", { expected_version: one.version + 1 }, idem());
    expect(sub.statusCode).toBe(422);
    expect(sub.json().detail).toMatch(/một case không được áp dụng chung/);
    const bao = await t.login("bao@example.com");
    const les = (await bao.get("/api/v1/lessons")).json().data.find((l: { id: string }) => l.id === "lsn_device_heartbeat");
    expect(les.can_submit).toBe(true);
    const s2 = await bao.post("/api/v1/lessons/lsn_device_heartbeat/submit", { expected_version: les.version }, idem());
    expect(s2.statusCode, s2.body).toBe(200);
    const hash = s2.json().data.subject_hash;
    expect((await bao.post("/api/v1/lessons/lsn_device_heartbeat/decision", { decision: "approved", expected_subject_hash: hash }, idem())).statusCode).toBe(403);
    const lan = await t.login("lan@example.com");
    const dec = await lan.post("/api/v1/lessons/lsn_device_heartbeat/decision", { decision: "approved", expected_subject_hash: hash }, idem());
    expect(dec.statusCode, dec.body).toBe(200);
    expect(dec.json().data.result.note).toMatch(/không tự sửa quy tắc/);
    expect((await q("SELECT status FROM lessons WHERE id = 'lsn_device_heartbeat'"))[0].status).toBe("approved");
    expect((await t.db.system.query("SELECT 1 FROM outbox_events WHERE type = 'LessonApproved' AND aggregate_id = 'lsn_device_heartbeat'")).rows).toHaveLength(1);
    const r = await runAgent(lan, { agent_key: "A02", mission: "Đối chiếu công", period: "2026-11" });
    expect(r.trace.flags.some((f: { type: string }) => f.type === "lesson_guidance")).toBe(true);
  });

  it("trang AI Agent: 8 vai trò, tool allowlist, ngân sách, freeze theo agent, đề xuất chờ duyệt theo quyền", async () => {
    const lan = await t.login("lan@example.com");
    const d = (await lan.get("/api/v1/agents?period=2026-11")).json().data;
    expect(d.definitions).toHaveLength(8);
    const a03 = d.definitions.find((x: { agent_key: string }) => x.agent_key === "A03");
    expect(a03.frozen).toBe(true);
    expect(a03.can_run).toBe(false);
    expect(d.definitions.find((x: { agent_key: string }) => x.agent_key === "A04").run_disabled_reason).toBeTruthy();
    expect(d.budget.token_limit).toBe(500000);
    expect(d.pending_proposals.some((p: { action_type: string }) => p.action_type === "time_correction_draft")).toBe(true);
    expect(d.pending_proposals.some((p: { action_type: string }) => p.action_type === "payroll_issue")).toBe(false);
    const hoa = await t.login("hoa@example.com");
    const runs = (await hoa.get("/api/v1/agent-runs?period=2026-11")).json().data;
    const other = runs.find((r: { trace_code: string }) => r.trace_code === "R-202611-0042");
    expect(other.visibility).toBe("meta");
    expect(other.mission).not.toMatch(/lương/);
  });

  it("T006 truy xuất của agent theo phạm vi: không lộ số điện thoại/CCCD; tìm CCCD người ngoài phạm vi không ra kết quả", async () => {
    const nam = await t.login("nam@example.com");
    const r = await runAgent(nam, { agent_key: "A01", mission: "Kiểm tra trùng hồ sơ đội Hà Nội" });
    const s = JSON.stringify(r.trace);
    expect(s).not.toMatch(/0\d{9}/);
    expect(s).not.toMatch(/\*{4,}\d{4}/);
    expect(s).not.toMatch(/NV052/);
    const cccd = (await q("SELECT national_id_masked FROM persons WHERE id = 'per_nv052'"))[0].national_id_masked.slice(-4);
    const search = (await nam.get(`/api/v1/search?q=${cccd}`)).json().data;
    expect(search.employees).toHaveLength(0);
  });
});

describe("Cách ly tenant và vận hành", () => {
  it("T001 tenant Beta không thấy nhiệm vụ agent, audit, tệp xuất của tenant chính", async () => {
    const b = await t.login("thanh@example.com");
    expect((await b.get("/api/v1/agent-runs/arun_202611_0042/trace")).statusCode).toBe(404);
    const runs = (await b.get("/api/v1/agent-runs")).json().data;
    expect(runs).toHaveLength(0);
    const ov = (await b.get("/api/v1/overview?period=2026-10")).json().data;
    expect(ov.headcount.value).toBe(3);
    expect(ov.unit_mix.rows).toHaveLength(0);
    // T116: pháp nhân 3 người (dưới ngưỡng) không trả tổng quỹ lương dù có quyền tổng hợp
    expect(ov.gross_forecast.value).toBeNull();
    const lan = await t.login("lan@example.com");
    const ex = await exportCsv(lan, { kind: "overview_summary", period: "2026-11" });
    expect((await b.get(ex.url!.replace(/\.[^.]+$/, ".x"))).statusCode).toBe(404);
    expect((await b.post(`/api/v1/report-exports/${ex.export_id}/download-url`, {}, idem())).statusCode).toBe(404);
  });

  it("T109 consumer outbox idempotent: cùng sự kiện phát hai lần chỉ xử lý một lần", async () => {
    const lan = await t.login("lan@example.com");
    const r = await runAgent(lan, { agent_key: "A05", mission: "Quy chế nghỉ phép năm" });
    const ev = (await t.db.system.query<{ id: string; tenant_id: string }>("SELECT id, tenant_id FROM outbox_events WHERE type = 'AgentRunFinished' AND aggregate_id = $1", [r.run_id])).rows[0];
    expect(ev).toBeTruthy();
    const stat = async () => (await q("SELECT runs_finished FROM agent_daily_stats WHERE agent_key = 'A05'"))[0]?.runs_finished;
    const before = await stat();
    expect(before).toBeGreaterThanOrEqual(1);
    await t.db.system.query("UPDATE outbox_events SET published_at = NULL WHERE id = $1", [ev.id]);
    await dispatchOutbox(t.deps);
    expect(await stat()).toBe(before);
    const rec = (await t.db.system.query("SELECT count(*)::int AS n FROM inbox_receipts WHERE event_id = $1 AND consumer = 'g7.agent_daily_stats'", [ev.id])).rows[0];
    expect(rec.n).toBe(1);
  });

  it("T117 diễn tập sao lưu/khôi phục: kiểm tra toàn vẹn snapshot/ledger/payment, đo RPO/RTO thực tế; phát hiện dữ liệu hỏng", async () => {
    const huy = await t.login("huy@example.com");
    const d = await accepted(huy, "/api/v1/backup-drills", {});
    await t.drain();
    const drill = (await huy.get("/api/v1/backup-drills")).json().data.find((x: { id: string }) => x.id === d.drill_id);
    expect(drill.status).toBe("passed");
    expect(drill.rto_ms).toBeGreaterThan(0);
    expect(drill.rpo_seconds).not.toBeNull();
    const tables = Object.fromEntries(drill.results.tables.map((x: { key: string; source_count: number; ok: boolean }) => [x.key, x]));
    expect(tables.leave_ledger.source_count).toBeGreaterThan(1000);
    expect(tables.payment_instructions.ok).toBe(true);
    expect(drill.results.invariants.every((c: { ok: boolean }) => c.ok)).toBe(true);
    expect(drill.results.scope_note).toMatch(/dữ liệu demo/);
    const bad = await accepted(huy, "/api/v1/backup-drills", { simulate_corruption: true });
    await t.drain();
    const b = (await huy.get("/api/v1/backup-drills")).json().data.find((x: { id: string }) => x.id === bad.drill_id);
    expect(b.status).toBe("failed");
    expect(b.results.tables.find((x: { key: string }) => x.key === "payment_instructions").ok).toBe(false);
    expect((await (await t.login("lan@example.com")).post("/api/v1/backup-drills", {}, idem())).statusCode).toBe(403);
    const h = (await huy.get("/api/v1/ops/health")).json().data;
    expect(h.app.version).toBeTruthy();
    expect(h.outbox.consumer_receipts).toBeGreaterThan(0);
  });

  it("T012 báo lỗi trình duyệt chứa lương/CCCD được lọc trước khi lưu", async () => {
    const a = await t.login("linh@example.com");
    const r = await a.post("/api/v1/client-errors", { route: "/me?ky=2026-11", message: "Lỗi hiển thị lương 20.000.000 đ của CCCD 012345678901", context: { salary: "20000000", net: 17979500, note: "liên hệ 0912345678", page: "payslip" } }, idem());
    expect(r.statusCode, r.body).toBe(201);
    const row = (await q("SELECT route, message, context FROM client_error_reports WHERE id = $1", [r.json().data.id]))[0];
    const s = JSON.stringify(row);
    expect(s).not.toMatch(/20\.000\.000|012345678901|0912345678|17979500/);
    expect(row.context.salary).toBe("[đã lọc]");
    expect(row.route).toBe("/me");
  });
});

describe("S40 Quản trị và bảo vệ dữ liệu", () => {
  it("vai trò và quyền: IT xem ma trận nhưng không có quyền lương; mô phỏng truy cập giải thích theo vai trò, phạm vi, trường", async () => {
    const huy = await t.login("huy@example.com");
    const p = (await huy.get("/api/v1/access-policies")).json().data;
    const comp = p.matrix.find((m: { field: string }) => m.field === "comp");
    expect(comp.roles.it_admin).toBe("none");
    expect(comp.roles.cb_maker).toBe("all");
    expect(comp.roles.manager).toBe("none");
    const sim = async (user_id: string, employment_id: string, field: string) => (await huy.post("/api/v1/access-simulations", { user_id, employment_id, field }, idem())).json().data;
    const lanComp = await sim("usr_lan", "emp_nv001", "comp");
    expect(lanComp.allowed).toBe(false);
    expect(lanComp.steps.find((s: { key: string }) => s.key === "role").ok).toBe(false);
    expect((await sim("usr_trang", "emp_nv001", "comp")).allowed).toBe(true);
    expect((await sim("usr_nam", "emp_nv001", "time")).allowed).toBe(true);
    const out = await sim("usr_nam", "emp_nv037", "time");
    expect(out.allowed).toBe(false);
    expect(out.steps.find((s: { key: string }) => s.key === "scope").ok).toBe(false);
    expect((await sim("usr_huy", "emp_nv001", "comp")).allowed).toBe(false);
    expect(JSON.stringify(out)).not.toMatch(/full_name|base_amount/);
    expect((await (await t.login("lan@example.com")).post("/api/v1/access-simulations", { user_id: "usr_nam", employment_id: "emp_nv001", field: "time" }, idem())).statusCode).toBe(403);
  });

  it("kết nối: chưa xác minh chỉ giả lập; thêm kết nối mới không bật live; người không có quyền không sửa được", async () => {
    const huy = await t.login("huy@example.com");
    const list = (await huy.get("/api/v1/connectors")).json().data;
    expect(list.find((c: { id: string }) => c.id === "con_bank_api").usage_note).toMatch(/Chưa xác minh/);
    expect(list.every((c: { secret_ref?: unknown }) => c.secret_ref === undefined)).toBe(true);
    const sso = list.find((c: { id: string }) => c.id === "con_sso");
    const tst = (await huy.post("/api/v1/connectors/con_sso/test", { expected_version: sso.version }, idem())).json().data;
    expect(tst.ok).toBe(false);
    expect(tst.simulated).toBe(true);
    const c = await huy.post("/api/v1/connectors", { kind: "erp", name: "Kế toán thử nghiệm", provider: "Nhà cung cấp minh hoạ" }, idem());
    expect(c.json().data.verified).toBe(false);
    expect((await huy.post("/api/v1/connectors", { kind: "erp", name: "Kế toán thật", provider: "X", mode: "live" }, idem())).statusCode).toBe(422);
    expect((await (await t.login("lan@example.com")).post("/api/v1/connectors", { kind: "erp", name: "Thử", provider: "X" }, idem())).statusCode).toBe(403);
  });

  it("nhật ký audit: kiểm toán xem toàn bộ (trước/sau đã lọc); IT chỉ thấy nhóm kỹ thuật; người khác bị chặn", async () => {
    const hoa = await t.login("hoa@example.com");
    const all = (await hoa.get("/api/v1/audit-events?limit=200")).json().data;
    expect(all.some((x: { object_type: string }) => x.object_type === "employment")).toBe(true);
    const huy = await t.login("huy@example.com");
    const tech = (await huy.get("/api/v1/audit-events?limit=200")).json();
    expect(tech.data.every((x: { object_type: string }) => ["connector", "access_grant", "access_simulation", "automation_freeze", "membership", "backup_drill", "client_error", "privacy_settings", "agent_run"].includes(x.object_type))).toBe(true);
    expect(tech.meta.warnings.length).toBe(1);
    expect((await (await t.login("lan@example.com")).get("/api/v1/audit-events")).statusCode).toBe(403);
  });

  it("T011 yêu cầu xoá dữ liệu có legal hold: tách phần được xoá/phải giữ kèm lý do; không xoá audit và kết quả tính lương", async () => {
    const lan = await t.login("lan@example.com");
    const auditBefore = (await q("SELECT count(*)::int AS n FROM audit_events"))[0].n;
    const calcBefore = (await q("SELECT count(*)::int AS n FROM payroll_calculations WHERE employment_id = 'emp_nv121'"))[0].n;
    expect(calcBefore).toBeGreaterThan(0);
    const r = await lan.post("/api/v1/privacy-requests", { employment_id: "emp_nv121", kind: "erasure", reason: "Người lao động đã nghỉ yêu cầu xoá dữ liệu liên hệ" }, idem());
    expect(r.statusCode, r.body).toBe(201);
    const pv = Object.fromEntries(r.json().data.preview.map((i: { category: string }) => [i.category, i]));
    expect(pv.contact.action).toBe("erase");
    expect(pv.payroll.action).toBe("retain");
    expect(pv.payroll.legal_hold_id).toBe("lh_si_audit_2026");
    expect(pv.time.reason).toMatch(/legal hold/);
    expect(pv.audit.action).toBe("retain");
    expect((await lan.post(`/api/v1/privacy-requests/${r.json().data.id}/decision`, { decision: "approved", expected_subject_hash: r.json().data.subject_hash }, idem())).statusCode).toBe(403);
    const hoa = await t.login("hoa@example.com");
    const d = await hoa.post(`/api/v1/privacy-requests/${r.json().data.id}/decision`, { decision: "approved", expected_subject_hash: r.json().data.subject_hash }, idem());
    expect(d.statusCode, d.body).toBe(200);
    expect(d.json().data.result.erased_categories).toContain("contact");
    expect((await q("SELECT phone, address FROM persons WHERE id = 'per_nv121'"))[0]).toEqual({ phone: null, address: null });
    expect((await q("SELECT count(*)::int AS n FROM payroll_calculations WHERE employment_id = 'emp_nv121'"))[0].n).toBe(calcBefore);
    expect((await q("SELECT count(*)::int AS n FROM audit_events"))[0].n).toBeGreaterThanOrEqual(auditBefore);
    const active = (await lan.post("/api/v1/privacy-requests", { employment_id: "emp_nv001", kind: "erasure", reason: "Thử với người còn làm việc" }, idem())).json().data;
    expect(active.preview.find((i: { category: string }) => i.category === "contact").action).toBe("restrict");
  });

  it("cài đặt riêng tư: sinh trắc học mặc định tắt, không bật khi chưa có kết nối xác minh; sửa phiên bản cũ → 409", async () => {
    const huy = await t.login("huy@example.com");
    const s = (await huy.get("/api/v1/privacy-settings")).json().data;
    expect(s.biometric_enabled).toBe(false);
    expect(s.location_mode).toBe("checkin_only");
    const bio = await huy.patch("/api/v1/privacy-settings", { expected_version: s.version, biometric_enabled: true }, idem());
    expect(bio.json().code).toBe("CAPABILITY_UNAVAILABLE");
    const ok = await huy.patch("/api/v1/privacy-settings", { expected_version: s.version, notify_retention: false }, idem());
    expect(ok.statusCode).toBe(200);
    expect((await huy.patch("/api/v1/privacy-settings", { expected_version: s.version, notify_retention: true }, idem())).statusCode).toBe(409);
  });
});

describe("Đồng hồ, lease và hạn (ứng dụng riêng)", () => {
  let t2: TestApp;
  beforeAll(async () => {
    t2 = await createTestApp();
  });
  afterAll(async () => {
    await t2.close();
  });

  it("T007 URL tải ký: dùng một lần; hết hạn bị chặn; cấp lại sau kiểm tra quyền; người khác không dùng được", async () => {
    const lan = await t2.login("lan@example.com");
    const d = (await lan.post("/api/v1/report-jobs", { kind: "overview_summary", period: "2026-11" }, idem())).json().data;
    await t2.drain();
    const u1 = (await lan.post(`/api/v1/report-exports/${d.export_id}/download-url`, {}, idem())).json().data;
    const ok = await lan.get(u1.url);
    expect(ok.statusCode).toBe(200);
    expect(ok.headers["content-type"]).toMatch(/text\/csv/);
    expect(ok.body).toMatch(/Watermark/);
    expect((await lan.get(u1.url)).statusCode).toBe(403);
    const bao = await t2.login("bao@example.com");
    const u2 = (await lan.post(`/api/v1/report-exports/${d.export_id}/download-url`, {}, idem())).json().data;
    expect((await bao.get(u2.url)).statusCode).toBe(404);
    t2.clock.advance(6);
    const exp = await lan.get(u2.url);
    expect(exp.statusCode).toBe(403);
    expect(exp.json().safe_context.expired).toBe(true);
    const u3 = (await lan.post(`/api/v1/report-exports/${d.export_id}/download-url`, {}, idem())).json().data;
    expect((await lan.get(u3.url)).statusCode).toBe(200);
    // Quyền bị thu hồi → không cấp lại
    await t2.db.tenantTx(T, (x) => x.query("UPDATE memberships SET roles = ARRAY['employee'] WHERE user_id = 'usr_lan'"));
    expect((await lan.post(`/api/v1/report-exports/${d.export_id}/download-url`, {}, idem())).statusCode).toBe(403);
    await t2.db.tenantTx(T, (x) => x.query("UPDATE memberships SET roles = ARRAY['hr_ops'] WHERE user_id = 'usr_lan'"));
  });

  it("T110 worker hết lease giữa chừng: fence token cũ không commit được; worker mới hoàn tất an toàn", async () => {
    const bao = await t2.login("bao@example.com");
    const d = (await bao.post("/api/v1/report-jobs", { kind: "overview_summary", period: "2026-11" }, idem())).json().data;
    const depsA = { ...t2.deps, workerId: "worker-A" };
    const depsB = { ...t2.deps, workerId: "worker-B" };
    const [jobA] = (await claimJobs(depsA, "export", 10)).filter((j) => j.id === d.job_id);
    expect(jobA).toBeTruthy();
    t2.clock.advance(3);
    const [jobB] = (await claimJobs(depsB, "export", 10)).filter((j) => j.id === d.job_id);
    expect(jobB.fence_token).toBe(jobA.fence_token + 1);
    expect(await stillOwns(depsA, jobA)).toBe(false);
    const outA = await runReportExport(depsA, jobA);
    expect(outA.state).toBe("failed");
    expect(await finishJob(depsA, jobA, outA)).toBe(false);
    expect((await t2.db.tenantTx(T, (x) => x.query("SELECT file_id FROM report_exports WHERE id = $1", [d.export_id]))).rows[0].file_id).toBeNull();
    const outB = await runReportExport(depsB, jobB);
    expect(outB.state).toBe("done");
    expect(await finishJob(depsB, jobB, outB)).toBe(true);
    const row = (await t2.db.tenantTx(T, (x) => x.query("SELECT status, file_id FROM report_exports WHERE id = $1", [d.export_id]))).rows[0];
    expect(row.status).toBe("ready");
    expect((await t2.db.tenantTx(T, (x) => x.query("SELECT count(*)::int AS n FROM files WHERE owner_id = $1", [d.export_id]))).rows[0].n).toBe(1);
  });

  it("cấp quyền tạm: IT đề nghị (xác thực lại), CEO duyệt, tự thu hồi khi hết hạn; không tự cấp cho mình", async () => {
    const huy = await t2.login("huy@example.com", { stepUp: true });
    const self = await huy.post("/api/v1/access-grants", { user_id: "usr_huy", role: "auditor", reason: "Tự cấp để thử", valid_to: new Date(t2.clock.now().getTime() + 86_400_000).toISOString() }, idem());
    expect(self.json().code).toBe("SEGREGATION_VIOLATION");
    const g = await huy.post("/api/v1/access-grants", { user_id: "usr_lan", role: "auditor", reason: "Hỗ trợ kiểm toán nội bộ 2 ngày", valid_to: new Date(t2.clock.now().getTime() + 2 * 86_400_000).toISOString() }, idem());
    expect(g.statusCode, g.body).toBe(201);
    const bao = await t2.login("bao@example.com");
    const dec = await bao.post(`/api/v1/access-grants/${g.json().data.id}/decision`, { decision: "approved", expected_subject_hash: g.json().data.subject_hash }, idem());
    expect(dec.statusCode, dec.body).toBe(200);
    const lan = await t2.login("lan@example.com");
    expect((await lan.get("/api/v1/audit-events")).statusCode).toBe(200);
    t2.clock.advance(3 * 1440);
    await expireGrants(t2.deps);
    const lan2 = await t2.login("lan@example.com");
    expect((await lan2.get("/api/v1/audit-events")).statusCode).toBe(403);
    const roles = (await t2.db.tenantTx(T, (x) => x.query("SELECT roles FROM memberships WHERE user_id = 'usr_lan'"))).rows[0].roles;
    expect(roles).toEqual(["hr_ops"]);
  });

  it("T110 hàng đợi: job mồ côi do worker chết được worker khác nhận lại sau khi hết lease", async () => {
    const job = await t2.db.systemTx((x) => enqueueJob(x, { tenant_id: T, queue: "notify", kind: "g7_noop_test", payload: {}, dedupe_key: `noop-${Date.now()}`, correlation_id: "trc_test", run_after: t2.clock.nowIso() }));
    const a = await claimJobs({ ...t2.deps, workerId: "dead-worker" }, "notify", 5);
    expect(a.some((j) => j.id === job.id)).toBe(true);
    const early = await claimJobs({ ...t2.deps, workerId: "w2" }, "notify", 5);
    expect(early.some((j) => j.id === job.id)).toBe(false);
    t2.clock.advance(5);
    const late = await claimJobs({ ...t2.deps, workerId: "w2" }, "notify", 5);
    expect(late.some((j) => j.id === job.id)).toBe(true);
    await t2.db.system.query("UPDATE jobs SET state = 'cancelled' WHERE id = $1", [job.id]);
  });
});
