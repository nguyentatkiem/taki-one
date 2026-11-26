/**
 * Test nhóm G1 (S02-S08): tổ chức, danh sách/hồ sơ nhân sự, nhập/xuất, tiếp nhận, hợp đồng, thu nhập, nghỉ việc.
 * Mã ca nghiệm thu ở tên test: T002, T006, T009, T013-T024 + phạm vi, idempotency, VERSION_CONFLICT, cách ly tenant.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, idem, type TestApp } from "./testkit";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
}, 60_000);
afterAll(async () => {
  await t.close();
});

const sql = <T = Record<string, any>>(q: string, p: unknown[] = []) => t.db.tq(q.includes("tn_beta") ? "tn_beta" : "tn_taki", q, p) as Promise<T[]>;

describe("S03 danh sách nhân sự và phạm vi", () => {
  it("HR thấy 120 người đang làm + 1 chờ nhận việc; lọc đơn vị gồm đơn vị con; cursor theo phạm vi", async () => {
    const lan = await t.login("lan@example.com");
    const r = await lan.get("/api/v1/employees?limit=50");
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.data.summary.headcount).toBe(120);
    expect(body.data.summary.prehire).toBe(1);
    expect(body.page.total).toBe(121);
    expect(body.data.items).toHaveLength(50);
    const next = await lan.get(`/api/v1/employees?limit=50&cursor=${body.page.next_cursor}`);
    expect(next.json().data.items[0].employee_code).not.toBe(body.data.items[0].employee_code);
    // cursor dùng với bộ lọc khác → bị từ chối
    expect((await lan.get(`/api/v1/employees?limit=50&status=all&cursor=${body.page.next_cursor}`)).statusCode).toBe(403);
    const sales = (await lan.get("/api/v1/employees?unit_id=u_sales&limit=100")).json();
    expect(sales.page.total).toBe(36);
    expect(JSON.stringify(sales)).not.toMatch(/national_id|base_amount|account_last4|"phone"/);
  });

  it("quản lý nam@ chỉ thấy 18 người u_sales_hn; hồ sơ ngoài phạm vi → 404", async () => {
    const nam = await t.login("nam@example.com");
    const r = (await nam.get("/api/v1/employees?limit=100")).json();
    expect(r.page.total).toBe(18);
    expect(r.data.items.every((x: { unit_id: string }) => x.unit_id === "u_sales_hn")).toBe(true);
    expect((await nam.get("/api/v1/employees/emp_nv050")).statusCode).toBe(404);
    expect((await nam.get("/api/v1/employees/emp_nv003")).statusCode).toBe(200);
  });

  it("nhân viên linh@ không xem hồ sơ người khác (404), xem được hồ sơ của mình", async () => {
    const linh = await t.login("linh@example.com");
    expect((await linh.get("/api/v1/employees/emp_nv002")).statusCode).toBe(404);
    expect((await linh.get("/api/v1/employees")).statusCode).toBe(403);
    const me = await linh.get("/api/v1/employees/emp_nv001");
    expect(me.statusCode).toBe(200);
    expect(me.json().data.employee_code).toBe("NV001");
    expect(me.json().data.compensation).toBeNull();
  });

  it("T006 tìm kiếm không trả CCCD/snippet ngoài phạm vi", async () => {
    const [p] = await sql<{ national_id_masked: string }>("SELECT national_id_masked FROM persons WHERE id = 'per_nv050'");
    const last4 = p.national_id_masked.slice(-4);
    const lan = await t.login("lan@example.com");
    const byId = (await lan.get(`/api/v1/employees?q=${last4}&status=all`)).json();
    expect(byId.data.items.filter((x: { employee_code: string }) => x.employee_code === "NV050")).toHaveLength(0);
    expect(JSON.stringify(byId)).not.toContain(p.national_id_masked);
    const nam = await t.login("nam@example.com");
    expect((await nam.get("/api/v1/employees?q=NV050")).json().data.items).toHaveLength(0);
    expect((await nam.get("/api/v1/search?q=NV050")).json().data.employees).toHaveLength(0);
  });
});

describe("Trường nhạy cảm che ở server", () => {
  it("T002 quản lý gọi API lương đội → 403; hồ sơ che lương/ngân hàng/PII ở server", async () => {
    const nam = await t.login("nam@example.com");
    expect((await nam.get("/api/v1/compensation/emp_nv001")).statusCode).toBe(403);
    expect((await nam.get("/api/v1/compensation")).statusCode).toBe(403);
    const r = await nam.get("/api/v1/employees/emp_nv001");
    expect(r.statusCode).toBe(200);
    const d = r.json();
    expect(d.data.compensation).toBeNull();
    expect(d.data.bank).toBeNull();
    expect(d.data.personal.phone).toBeNull();
    expect(d.data.personal.national_id_masked).toBeNull();
    expect(d.meta.redacted_fields).toEqual(expect.arrayContaining(["compensation", "bank", "phone", "national_id_masked"]));
    expect(r.body).not.toContain("18000000");
    const [b] = await sql<{ account_last4: string }>("SELECT account_last4 FROM beneficiary_versions WHERE employment_id = 'emp_nv001'");
    expect(r.body).not.toContain(`***${b.account_last4}`);
    expect((await nam.get("/api/v1/contracts")).statusCode).toBe(403);
  });

  it("IT huy@ không thấy lương; C&B trang@ thấy lương; ngân hàng chỉ 4 số cuối", async () => {
    const huy = await t.login("huy@example.com");
    expect((await huy.get("/api/v1/compensation/emp_nv001")).statusCode).toBe(403);
    expect((await huy.get("/api/v1/employees/emp_nv001")).json().data.compensation).toBeNull();
    const trang = await t.login("trang@example.com");
    const c = (await trang.get("/api/v1/compensation/emp_nv001")).json().data;
    expect(c.current.base_amount).toBe("18000000");
    expect(c.summary.contract_total).toBe("19000000");
    const emp = (await trang.get("/api/v1/employees/emp_nv001")).json().data;
    expect(emp.compensation.base_amount).toBe("18000000");
    expect(emp.bank.account_masked).toMatch(/^\*\*\*\d{4}$/);
    expect(JSON.stringify(emp)).not.toContain("tok_acct_");
  });
});

describe("T013-T015, T024 Person/Employment, trùng hồ sơ, nhập CSV", () => {
  it("T013 tái tuyển: một Person, Employment mới; giữ lịch sử quan hệ cũ", async () => {
    const lan = await t.login("lan@example.com");
    const nv45 = (await lan.get("/api/v1/employees/emp_nv045")).json().data;
    expect(nv45.employments.map((x: { employment_id: string }) => x.employment_id).sort()).toEqual(["emp_nv045", "emp_nv045_old"]);
    const hist = (await lan.get("/api/v1/employees/emp_nv045/history")).json().data;
    expect(hist.events.some((x: { title: string }) => x.title.includes("Quan hệ lao động trước"))).toBe(true);
    const r = await lan.post("/api/v1/employees", { full_name: "Người tái tuyển NV121", hire_date: "2027-01-04", employment_type: "full_time", unit_id: "u_sales_hcm", position_id: "pos_sales_rep", duplicate_resolution: { mode: "link_existing", person_id: "per_nv121" } }, idem());
    expect(r.statusCode).toBe(201);
    expect(r.json().data.rehire).toBe(true);
    expect(r.json().data.person_id).toBe("per_nv121");
    const emps = await sql<{ id: string; status: string }>("SELECT id, status FROM employments WHERE person_id = 'per_nv121' ORDER BY hire_date");
    expect(emps).toHaveLength(2);
    expect(emps[0]).toMatchObject({ id: "emp_nv121", status: "ended" });
    expect(emps[1].status).toBe("prehire");
    // người đang có quan hệ lao động hiệu lực thì không gắn thêm
    const dup = await lan.post("/api/v1/employees", { full_name: "Thử gắn NV001", hire_date: "2027-01-04", employment_type: "full_time", unit_id: "u_sales_hn", position_id: "pos_sales_rep", duplicate_resolution: { mode: "link_existing", person_id: "per_nv001" } }, idem());
    expect(dup.statusCode).toBe(409);
  });

  it("T014 hai người trùng số điện thoại: không tự gộp, trả ứng viên trùng để HR đối soát", async () => {
    const lan = await t.login("lan@example.com");
    const before = await sql<{ n: number }>("SELECT count(*)::int AS n FROM persons");
    const r = await lan.post("/api/v1/employees", { full_name: "Ứng viên trùng điện thoại", phone: "0912 000 014", hire_date: "2027-01-04", employment_type: "full_time", unit_id: "u_mkt", position_id: "pos_mkt_content" }, idem());
    expect(r.statusCode).toBe(409);
    const cands = r.json().safe_context.duplicate_candidates;
    expect(cands.map((c: { person_id: string }) => c.person_id).sort()).toEqual(["per_nv014", "per_nv052"]);
    expect((await sql<{ n: number }>("SELECT count(*)::int AS n FROM persons"))[0].n).toBe(before[0].n);
    const list = (await lan.get("/api/v1/duplicate-candidates")).json().data;
    const scan = list.find((x: { id: string }) => x.id === "dup_scan_nv014_nv052");
    expect(scan.resolution).toBe("pending");
    const ps = await sql<{ status: string }>("SELECT status FROM persons WHERE id IN ('per_nv014','per_nv052')");
    expect(ps.every((x) => x.status === "active")).toBe(true);
    // HR chọn tạo người mới sau khi đối soát
    const ok = await lan.post("/api/v1/employees", { full_name: "Ứng viên trùng điện thoại", phone: "0912 000 014", hire_date: "2027-01-04", employment_type: "full_time", unit_id: "u_mkt", position_id: "pos_mkt_content", duplicate_resolution: { mode: "new_person" } }, idem());
    expect(ok.statusCode).toBe(201);
    expect(ok.json().data.rehire).toBe(false);
  });

  const MAPPING = { full_name: "Họ và tên", phone: "Điện thoại", unit_code: "Mã đơn vị", position_code: "Mã vị trí", hire_date: "Ngày vào", employment_type: "Loại hợp đồng" };

  it("T024 ngày CSV 03/04 không có định dạng → yêu cầu mapping rõ, không đoán", async () => {
    const lan = await t.login("lan@example.com");
    const content = "Họ và tên,Điện thoại,Mã đơn vị,Mã vị trí,Ngày vào,Loại hợp đồng\nTrần Văn Tư,0903555001,MKT,MKT-02,03/04/2027,full_time\n";
    const r = await lan.post("/api/v1/employee-imports", { file_name: "ngay_mo_ho.csv", content, mapping_version: "employees_v1", mapping: MAPPING }, idem());
    expect(r.statusCode).toBe(201);
    const b = r.json().data;
    expect(b.needs_date_format).toBe(true);
    expect(b.rows[0].hire_date).toBeNull();
    expect(b.rows[0].errors[0].code).toBe("DATE_FORMAT_REQUIRED");
    const commit = await lan.post(`/api/v1/employee-imports/${b.id}/commit`, { resolutions: [] }, idem());
    expect(commit.statusCode).toBe(422);
    expect(commit.json().code).toBe("BLOCKERS_OPEN");
    const dm = (await lan.post("/api/v1/employee-imports", { file_name: "ngay_mo_ho.csv", content, mapping_version: "employees_v1", mapping: MAPPING, date_format: "DD/MM/YYYY" }, idem())).json().data;
    expect(dm.id).toBe(b.id);
    expect(dm.rows[0].hire_date).toBe("2027-04-03");
    const md = (await lan.post("/api/v1/employee-imports", { file_name: "ngay_mo_ho.csv", content, mapping_version: "employees_v1", mapping: MAPPING, date_format: "MM/DD/YYYY" }, idem())).json().data;
    expect(md.rows[0].hire_date).toBe("2027-03-04");
  });

  it("T015 nhập lại cùng file và mapping: idempotent, không nhân đôi employment", async () => {
    const lan = await t.login("lan@example.com");
    const content = "Họ và tên,Điện thoại,Mã đơn vị,Mã vị trí,Ngày vào,Loại hợp đồng\nNgô Bảo Ngọc,0903555101,EDU,EDU-03,2027-01-11,full_time\nĐinh Gia Huy,0903555102,OPS,OPS-07,2027-01-11,Bán thời gian\n=CMD(),0903555103,OPS,OPS-07,2027-01-11,full_time\n";
    const before = (await sql<{ n: number }>("SELECT count(*)::int AS n FROM employments"))[0].n;
    const p1 = (await lan.post("/api/v1/employee-imports", { file_name: "ds_t015.csv", content, mapping_version: "employees_v1", mapping: MAPPING }, idem())).json().data;
    expect(p1.ok_rows).toBe(2);
    expect(p1.rows[2].errors[0].code).toBe("FORMULA_LIKE");
    const c1 = await lan.post(`/api/v1/employee-imports/${p1.id}/commit`, { resolutions: [] }, idem());
    expect(c1.statusCode).toBe(200);
    expect(c1.json().data.created).toHaveLength(2);
    const again = await lan.post("/api/v1/employee-imports", { file_name: "ds_t015.csv", content, mapping_version: "employees_v1", mapping: MAPPING }, idem());
    expect(again.statusCode).toBe(200);
    expect(again.json().data.id).toBe(p1.id);
    expect(again.json().data.already_committed).toBe(true);
    const c2 = await lan.post(`/api/v1/employee-imports/${p1.id}/commit`, { resolutions: [] }, idem());
    expect(c2.json().data.already_committed).toBe(true);
    expect((await sql<{ n: number }>("SELECT count(*)::int AS n FROM employments"))[0].n).toBe(before + 2);
  });

  it("nhập: dòng trùng điện thoại phải đối soát trước khi ghi; chỉ gắn với hồ sơ trong danh sách ứng viên", async () => {
    const lan = await t.login("lan@example.com");
    const content = "Họ và tên,Điện thoại,Mã đơn vị,Mã vị trí,Ngày vào,Loại hợp đồng\nLê Thị Trùng,0912000014,SAL-HN,SAL-03,2027-01-18,full_time\nPhan Văn Mới,0903555201,SAL-HN,SAL-03,2027-01-18,full_time\n";
    const p = (await lan.post("/api/v1/employee-imports", { file_name: "ds_trung.csv", content, mapping_version: "employees_v1", mapping: MAPPING }, idem())).json().data;
    expect(p.duplicate_rows).toBe(1);
    expect(p.rows[0].candidates.map((c: { person_id: string }) => c.person_id)).toEqual(expect.arrayContaining(["per_nv014", "per_nv052"]));
    expect(p.rows[0].phone_masked).toBe("******0014");
    const blocked = await lan.post(`/api/v1/employee-imports/${p.id}/commit`, { resolutions: [] }, idem());
    expect(blocked.json().code).toBe("BLOCKERS_OPEN");
    const wrong = await lan.post(`/api/v1/employee-imports/${p.id}/commit`, { resolutions: [{ row_no: 2, action: "link_existing", person_id: "per_nv001" }] }, idem());
    expect(wrong.statusCode).toBe(422);
    const ok = await lan.post(`/api/v1/employee-imports/${p.id}/commit`, { resolutions: [{ row_no: 2, action: "skip" }] }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.created).toHaveLength(1);
    expect(ok.json().data.rows[0].status).toBe("skipped");
  });

  it("xuất danh sách theo phạm vi (không lương) là job 202; tải lại kiểm tra quyền", async () => {
    const nam = await t.login("nam@example.com");
    expect((await nam.post("/api/v1/employee-exports", { filters: {} }, idem())).statusCode).toBe(403);
    const lan = await t.login("lan@example.com");
    const r = await lan.post("/api/v1/employee-exports", { filters: { unit_id: "u_sales" } }, idem());
    expect(r.statusCode).toBe(202);
    const exportId = r.json().data.export_id;
    expect((await lan.get(`/api/v1/employee-exports/${exportId}`)).json().data.status).toBe("queued");
    await t.drain();
    const s = (await lan.get(`/api/v1/employee-exports/${exportId}`)).json().data;
    expect(s.status).toBe("ready");
    expect(s.row_count).toBe(36);
    const dl = await lan.get(`/api/v1/employee-exports/${exportId}/download`);
    expect(dl.statusCode).toBe(200);
    expect(dl.headers["content-type"]).toContain("text/csv");
    expect(dl.body).toContain("Mã nhân sự");
    expect(dl.body).not.toMatch(/18000000|lương cơ bản/i);
    const trang = await t.login("trang@example.com");
    expect((await trang.get(`/api/v1/employee-exports/${exportId}/download`)).statusCode).toBe(404);
  });
});

describe("S02 tổ chức, T019, T020, T009", () => {
  it("cây đơn vị theo hiệu lực: headcount 24/36/30/30, FTE tách riêng, định biên vị trí", async () => {
    const lan = await t.login("lan@example.com");
    const d = (await lan.get("/api/v1/org-units")).json().data;
    const hc = (id: string) => d.units.find((u: { id: string }) => u.id === id).headcount_total;
    expect([hc("u_mkt"), hc("u_sales"), hc("u_edu"), hc("u_ops")]).toEqual([24, 36, 30, 30]);
    expect(d.totals.headcount).toBe(120);
    expect(d.totals.fte).toBe("114");
    expect(d.org_version.version_no).toBe(3);
    const rep = d.positions.find((p: { id: string }) => p.id === "pos_sales_rep");
    expect(rep.headcount_budget).toBe(36);
    expect(rep.variance).toBe(rep.headcount_actual - 36);
    expect(JSON.stringify(d)).not.toMatch(/base_amount|salary/);
    const nam = await t.login("nam@example.com");
    const nd = (await nam.get("/api/v1/org-units")).json();
    expect(nd.data.units.map((u: { id: string }) => u.id)).toEqual(["u_sales_hn"]);
    expect(nd.meta.completeness).toBe("partial");
  });

  it("T019 đặt đơn vị cha tạo vòng lặp → 422, chỉ ra đường xung đột", async () => {
    const lan = await t.login("lan@example.com");
    const sim = await lan.post("/api/v1/org-changes/simulate", { change: { kind: "move_unit", unit_id: "u_sales", new_parent_id: "u_sales_hn" }, effective_from: "2026-12-16" });
    expect(sim.statusCode).toBe(422);
    expect(sim.json().safe_context.cycle).toEqual(["u_sales", "u_sales_hn", "u_sales"]);
    expect(sim.json().detail).toContain("Kinh doanh Hà Nội");
    const prop = await lan.post("/api/v1/org-changes", { change: { kind: "move_unit", unit_id: "u_sales", new_parent_id: "u_sales_hn" }, effective_from: "2026-12-16", reason: "Thử tạo vòng lặp", expected_org_version: 3 }, idem());
    expect(prop.statusCode).toBe(422);
    expect((await sql("SELECT id FROM org_changes WHERE kind = 'move_unit'"))).toHaveLength(0);
  });

  it("mô phỏng điều chuyển cho xem trước quản lý, người duyệt, cost center, quyền", async () => {
    const lan = await t.login("lan@example.com");
    const r = await lan.post("/api/v1/org-changes/simulate", { change: { kind: "transfer", employment_id: "emp_nv005", to_unit_id: "u_sales_hcm" }, effective_from: "2026-12-16" });
    expect(r.statusCode).toBe(200);
    const i = r.json().data.impact;
    expect(i.cost_center).toEqual({ before: "CC210", after: "CC220" });
    expect(i.manager.after.employment_id).toBe("emp_nv019");
    expect(i.approvers.before.join(" ")).toContain("Vũ Hải Nam");
    expect(i.permissions.join(" ")).toContain("không mở quyền xem lương");
    expect(r.json().data.base_org_version).toBe(3);
    expect((await lan.post("/api/v1/org-changes/simulate", { change: { kind: "transfer", employment_id: "emp_nv005", to_unit_id: "u_sales_hcm" }, effective_from: "2026-11-20" })).statusCode).toBe(422);
  });

  it("đề xuất (org.propose) và duyệt (org.approve) tách riêng; người đề xuất không tự duyệt; duyệt áp dụng theo hiệu lực", async () => {
    const bao = await t.login("bao@example.com");
    const lan = await t.login("lan@example.com");
    expect((await bao.post("/api/v1/org-changes", { change: { kind: "rename_unit", unit_id: "u_ops", name: "Khối Vận hành và Tài chính" }, effective_from: "2027-01-01", reason: "Đổi tên theo chức năng", expected_org_version: 3 }, idem())).statusCode).toBe(403);
    const p = await lan.post("/api/v1/org-changes", { change: { kind: "transfer", employment_id: "emp_nv005", to_unit_id: "u_sales_hcm" }, effective_from: "2026-12-16", reason: "Tăng cường đội TP.HCM", expected_org_version: 3 }, idem());
    expect(p.statusCode).toBe(201);
    const ch = p.json().data;
    expect(ch.status).toBe("pending");
    expect((await lan.post(`/api/v1/org-changes/${ch.id}/approve`, { decision: "approved", expected_subject_hash: ch.proposal_hash }, idem())).statusCode).toBe(403);
    const stale = await bao.post(`/api/v1/org-changes/${ch.id}/approve`, { decision: "approved", expected_subject_hash: "prop:sai" }, idem());
    expect(stale.json().code).toBe("APPROVAL_STALE");
    const ok = await bao.post(`/api/v1/org-changes/${ch.id}/approve`, { decision: "approved", expected_subject_hash: ch.proposal_hash }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.change.status).toBe("applied");
    expect(ok.json().data.change.applied_org_version).toBe(4);
    const asg = await sql<{ unit_id: string; cost_center: string; valid_from: string; valid_to: string | null }>("SELECT unit_id, cost_center, valid_from::text AS valid_from, valid_to::text AS valid_to FROM assignments WHERE employment_id = 'emp_nv005' ORDER BY valid_from");
    expect(asg[asg.length - 2]).toMatchObject({ unit_id: "u_sales_hn", valid_to: "2026-12-16" });
    expect(asg[asg.length - 1]).toMatchObject({ unit_id: "u_sales_hcm", cost_center: "CC220", valid_from: "2026-12-16" });
    // hôm nay NV005 vẫn thuộc nhóm của nam (không chuyển hồi tố)
    const nam = await t.login("nam@example.com");
    expect((await nam.get("/api/v1/employees/emp_nv005")).statusCode).toBe(200);
  });

  it("VERSION_CONFLICT khi cây tổ chức đổi trong lúc xem; đề xuất trên phiên bản cũ mất hiệu lực (APPROVAL_STALE)", async () => {
    const lan = await t.login("lan@example.com");
    const r = await lan.post("/api/v1/org-changes", { change: { kind: "rename_unit", unit_id: "u_ops", name: "Khối Vận hành và Tài chính" }, effective_from: "2027-01-01", reason: "Đổi tên theo chức năng", expected_org_version: 3 }, idem());
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe("VERSION_CONFLICT");
    expect(r.json().current_version).toBe(4);
    const old = (await sql<{ status: string }>("SELECT status FROM org_changes WHERE id = 'orgc_transfer_nv050'"))[0];
    expect(old.status).toBe("stale");
    const bao = await t.login("bao@example.com");
    const ap = await bao.post("/api/v1/org-changes/orgc_transfer_nv050/approve", { decision: "approved", expected_subject_hash: "x" }, idem());
    expect(ap.statusCode).toBe(409);
    expect(ap.json().code).toBe("APPROVAL_STALE");
    expect((await sql<{ state: string }>("SELECT state FROM approval_requests WHERE id = 'apr_orgc_transfer_nv050'"))[0].state).toBe("invalidated");
  });

  it("T020 điều chuyển đổi cost center theo hiệu lực, không sửa phân bổ kỳ đã khoá", async () => {
    const lan = await t.login("lan@example.com");
    const v = (await lan.get("/api/v1/employees/emp_nv010")).json().data.version;
    const locked = await lan.post("/api/v1/employee-changes", { kind: "assignment", employment_id: "emp_nv010", effective_from: "2026-10-15", unit_id: "u_sales_hcm", reason: "Điều chuyển hồi tố thử", expected_version: v }, idem());
    expect(locked.statusCode).toBe(409);
    expect(locked.json().code).toBe("PERIOD_LOCKED");
    const ok = await lan.post("/api/v1/employee-changes", { kind: "assignment", employment_id: "emp_nv010", effective_from: "2026-12-16", unit_id: "u_sales_hcm", reason: "Điều chuyển sang TP.HCM", expected_version: v }, idem());
    expect(ok.statusCode).toBe(201);
    expect(ok.json().data.status).toBe("scheduled");
    expect(ok.json().data.impact.cost_center).toMatchObject({ before: "CC210", after: "CC220" });
    const at = async (d: string) => (await sql<{ cost_center: string }>("SELECT cost_center FROM assignments WHERE employment_id = 'emp_nv010' AND valid_from <= $1 AND (valid_to IS NULL OR valid_to > $1)", [d]))[0].cost_center;
    expect(await at("2026-10-15")).toBe("CC210");
    expect(await at("2026-12-01")).toBe("CC210");
    expect(await at("2026-12-20")).toBe("CC220");
    const conflict = await lan.post("/api/v1/employee-changes", { kind: "assignment", employment_id: "emp_nv010", effective_from: "2026-12-10", fte: "0.5", reason: "Đổi tỷ lệ làm việc", expected_version: v + 1 }, idem());
    expect(conflict.json().code).toBe("TEMPORAL_OVERLAP");
    const stale = await lan.post("/api/v1/employee-changes", { kind: "assignment", employment_id: "emp_nv010", effective_from: "2027-01-10", fte: "0.5", reason: "Đổi tỷ lệ làm việc", expected_version: v }, idem());
    expect(stale.json().code).toBe("VERSION_CONFLICT");
  });

  it("T009 điều chuyển/thay quản lý hiệu lực hôm nay không cấp quyền hồi tố vào lương", async () => {
    const lan = await t.login("lan@example.com");
    const nam = await t.login("nam@example.com");
    expect((await nam.get("/api/v1/employees/emp_nv020")).statusCode).toBe(404);
    const v = (await lan.get("/api/v1/employees/emp_nv020")).json().data.version;
    const r = await lan.post("/api/v1/employee-changes", { kind: "assignment", employment_id: "emp_nv020", effective_from: "2026-12-02", unit_id: "u_sales_hn", manager_employment_id: "emp_nv002", reason: "Chuyển về nhóm Hà Nội", expected_version: v }, idem());
    expect(r.statusCode).toBe(201);
    expect(r.json().data.status).toBe("applied");
    const p = await nam.get("/api/v1/employees/emp_nv020");
    expect(p.statusCode).toBe(200);
    expect(p.json().data.manager.employment_id).toBe("emp_nv002");
    expect(p.json().data.compensation).toBeNull();
    expect((await nam.get("/api/v1/compensation/emp_nv020")).statusCode).toBe(403);
    const h = (await nam.get("/api/v1/employees/emp_nv020/history")).json();
    expect(h.data.events.some((x: { kind: string }) => x.kind === "compensation")).toBe(false);
    expect(h.meta.redacted_fields).toContain("compensation_history");
    expect(h.data.effective_on_as_of.compensation).toBeNull();
    // vòng lặp quản lý bị chặn
    const v2 = (await lan.get("/api/v1/employees/emp_nv002")).json().data.version;
    const cyc = await lan.post("/api/v1/employee-changes", { kind: "assignment", employment_id: "emp_nv002", effective_from: "2026-12-20", manager_employment_id: "emp_nv020", reason: "Thử vòng lặp quản lý", expected_version: v2 }, idem());
    expect(cyc.statusCode).toBe(422);
    expect(cyc.json().field_errors.manager_employment_id).toBeTruthy();
  });
});

describe("S06 hợp đồng: T016, T021", () => {
  it("T016 hợp đồng/phụ lục nháp không thay điều khoản lương hiệu lực của payroll", async () => {
    const trang = await t.login("trang@example.com");
    const lan = await t.login("lan@example.com");
    // fixture: phụ lục nháp NV001 lương 20tr, nhưng cơ cấu thu nhập hiệu lực vẫn 18tr
    const c = (await trang.get("/api/v1/compensation/emp_nv001")).json().data;
    expect(c.current.base_amount).toBe("18000000");
    const nDraft = (await sql<{ n: number }>("SELECT count(*)::int AS n FROM compensation_revisions WHERE employment_id = 'emp_nv045'"))[0].n;
    expect((await lan.post("/api/v1/contract-versions", { parent_contract_id: "ctr_emp_nv045_1", kind: "appendix", effective_from: "2027-01-01", terms: { base: "25000000" }, reason: "Phụ lục tăng lương" }, idem())).statusCode).toBe(403);
    const r = await lan.post("/api/v1/contract-versions", { parent_contract_id: "ctr_emp_nv045_1", kind: "appendix", effective_from: "2027-01-01", terms: { note: "Bổ sung điều khoản làm việc từ xa" }, reason: "Phụ lục làm việc từ xa" }, idem());
    expect(r.statusCode).toBe(201);
    expect(r.json().data.status).toBe("draft");
    expect(r.json().data.terms.base).toBeNull();
    expect((await sql<{ n: number }>("SELECT count(*)::int AS n FROM compensation_revisions WHERE employment_id = 'emp_nv045'"))[0].n).toBe(nDraft);
    expect((await trang.get("/api/v1/compensation/emp_nv045")).json().data.current.base_amount).toBe("20000000");
    const dup = await lan.post("/api/v1/contract-versions", { parent_contract_id: "ctr_emp_nv045_1", kind: "appendix", effective_from: "2027-02-01", terms: {}, reason: "Phụ lục thứ hai" }, idem());
    expect(dup.statusCode).toBe(409);
    const detail = (await lan.get("/api/v1/contracts/ctr_emp_nv001_2")).json();
    expect(detail.data.payroll_effect).toContain("không thay điều khoản lương");
    expect(detail.meta.redacted_fields).toContain("terms.base");
  });

  it("T021 ký điện tử chưa xác minh: không gửi live, không báo đã ký; duyệt nội dung chỉ chuyển chờ ký", async () => {
    const lan = await t.login("lan@example.com");
    const list = (await lan.get("/api/v1/contracts?tab=draft")).json().data;
    expect(list.esign.usable).toBe(false);
    expect(list.esign.status).toBe("not_configured");
    const s = await lan.post("/api/v1/signature-jobs", { contract_id: "ctr_emp_nv003_2" }, idem());
    expect(s.statusCode).toBe(422);
    expect(s.json().code).toBe("CAPABILITY_UNAVAILABLE");
    const hung = await t.login("hung@example.com");
    const d = (await hung.get("/api/v1/contracts/ctr_emp_nv003_2")).json().data;
    expect(d.contract.display_state).toBe("in_review");
    const ap = await hung.post("/api/v1/contract-versions/ctr_emp_nv003_2/approve", { decision: "approved", expected_subject_hash: d.review.subject_hash }, idem());
    expect(ap.statusCode).toBe(200);
    const row = (await sql<{ status: string; signed_at: string | null }>("SELECT status, signed_at FROM contract_revisions WHERE id = 'ctr_emp_nv003_2'"))[0];
    expect(row).toEqual({ status: "pending_signature", signed_at: null });
    const again = await lan.post("/api/v1/signature-jobs", { contract_id: "ctr_emp_nv003_2" }, idem());
    expect(again.json().code).toBe("CAPABILITY_UNAVAILABLE");
    expect((await sql<{ status: string }>("SELECT status FROM contract_revisions WHERE id = 'ctr_emp_nv003_2'"))[0].status).toBe("pending_signature");
    const exp = (await lan.get("/api/v1/contracts?tab=expiring")).json().data.items.map((x: { employee_code: string }) => x.employee_code);
    expect(exp).toEqual(expect.arrayContaining(["NV003", "NV087"]));
  });

  it("tệp đính kèm: quét mã độc giả lập, URL tải ngắn hạn dùng một lần", async () => {
    const lan = await t.login("lan@example.com");
    const bad = await lan.post("/api/v1/contract-versions/ctr_emp_nv001_1/attachments", { name: "eicar_test.pdf", mime: "application/pdf", size_bytes: 1200, checksum: `sha256:${"a".repeat(64)}` }, idem());
    expect(bad.json().data.scan_status).toBe("infected");
    expect((await lan.post(`/api/v1/contract-files/${bad.json().data.id}/link`, {}, idem())).statusCode).toBe(409);
    const link = await lan.post("/api/v1/contract-files/file_ctr_nv001_scan/link", {}, idem());
    expect(link.statusCode).toBe(201);
    const url = link.json().data.url;
    expect((await lan.get(url)).statusCode).toBe(200);
    expect((await lan.get(url)).statusCode).toBe(409);
    expect((await lan.post("/api/v1/contract-versions/ctr_emp_nv001_1/attachments", { name: "a.exe", mime: "application/x-msdownload", size_bytes: 10, checksum: `sha256:${"b".repeat(64)}` }, idem())).statusCode).toBe(422);
  });
});

describe("S07 thu nhập: T017, T018, đề xuất và duyệt", () => {
  it("T017 thay lương giữa tháng: tách đoạn hiệu lực, giữ bản cũ và mới", async () => {
    const trang = await t.login("trang@example.com");
    const d = (await trang.get("/api/v1/compensation/emp_nv045?as_of=2026-11-20")).json().data;
    expect(d.segments).toEqual([
      { from: "2026-11-01", to: "2026-11-16", revision_id: "comp_emp_nv045_1", base_amount: "18000000" },
      { from: "2026-11-16", to: "2026-12-01", revision_id: "comp_emp_nv045_2", base_amount: "20000000" }
    ]);
    const old = d.revisions.find((r: { id: string }) => r.id === "comp_emp_nv045_1");
    expect(old).toMatchObject({ status: "superseded", valid_to: "2026-11-16", base_amount: "18000000" });
  });

  it("T018 hai bản thu nhập chồng hiệu lực → 422 TEMPORAL_OVERLAP, không chọn tuỳ tiện", async () => {
    const trang = await t.login("trang@example.com");
    const a = await trang.post("/api/v1/compensation-changes", { employment_id: "emp_nv045", base_amount: "21000000", valid_from: "2026-11-10", reason: "Điều chỉnh hồi tố thử" }, idem());
    expect(a.statusCode).toBe(422);
    expect(a.json().code).toBe("TEMPORAL_OVERLAP");
    expect(a.json().safe_context.conflicts.map((c: { id: string }) => c.id)).toEqual(expect.arrayContaining(["comp_emp_nv045_2"]));
    const b = await trang.post("/api/v1/compensation-changes", { employment_id: "emp_nv037", base_amount: "45000000", valid_from: "2027-02-01", reason: "Đề xuất cạnh tranh với bản chờ duyệt" }, idem());
    expect(b.json().code).toBe("TEMPORAL_OVERLAP");
    expect(b.json().safe_context.conflicts[0].id).toBe("comp_emp_nv037_2");
    const locked = await trang.post("/api/v1/compensation-changes", { employment_id: "emp_nv001", base_amount: "19000000", valid_from: "2026-10-01", reason: "Hồi tố vào kỳ đã khoá" }, idem());
    expect(locked.json().code).toBe("PERIOD_LOCKED");
  });

  it("đề xuất → gửi duyệt khoá hash → người duyệt cuối duyệt; bản cũ đóng valid_to (superseded), ghi approval_hash; idempotency", async () => {
    const trang = await t.login("trang@example.com");
    const body = { employment_id: "emp_nv001", base_amount: "19000000", allowances: [{ code: "ALW_ROLE", label: "Phụ cấp chức danh (chịu thuế)", amount: "1000000", taxable: true, insurable: false }], valid_from: "2027-01-01", reason: "Điều chỉnh lương năm 2027" };
    const key = idem("comp");
    const r1 = await trang.post("/api/v1/compensation-changes", body, key);
    expect(r1.statusCode).toBe(201);
    const r2 = await trang.post("/api/v1/compensation-changes", body, key);
    expect(r2.headers["idempotent-replay"]).toBe("true");
    expect(r2.json().data.id).toBe(r1.json().data.id);
    expect((await trang.post("/api/v1/compensation-changes", { ...body, base_amount: "19500000" }, key)).statusCode).toBe(409);
    const id = r1.json().data.id;
    expect((await trang.post(`/api/v1/compensation-changes/${id}/submit`, { expected_version: 9 }, idem())).json().code).toBe("VERSION_CONFLICT");
    const sub = await trang.post(`/api/v1/compensation-changes/${id}/submit`, { expected_version: 1 }, idem());
    expect(sub.statusCode).toBe(200);
    expect(sub.json().data.status).toBe("pending");
    const hash = sub.json().data.approval.subject_hash;
    expect((await trang.post(`/api/v1/compensation-changes/${id}/approve`, { decision: "approved", expected_subject_hash: hash }, idem())).statusCode).toBe(403);
    const hung = await t.login("hung@example.com");
    const ok = await hung.post(`/api/v1/compensation-changes/${id}/approve`, { decision: "approved", expected_subject_hash: hash }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.revision.status).toBe("approved");
    expect(ok.json().data.revision.approval_hash).toBe(hash);
    const old = (await sql<{ status: string; valid_to: string; base_amount: string }>("SELECT status, valid_to::text AS valid_to, base_amount::text AS base_amount FROM compensation_revisions WHERE id = 'comp_emp_nv001_1'"))[0];
    expect(old).toEqual({ status: "superseded", valid_to: "2027-01-01", base_amount: "18000000.00" });
    // hôm nay vẫn áp dụng 18tr; từ 01/01/2027 là 19tr
    expect((await trang.get("/api/v1/compensation/emp_nv001")).json().data.current.base_amount).toBe("18000000");
    expect((await trang.get("/api/v1/compensation/emp_nv001?as_of=2027-01-15")).json().data.current.base_amount).toBe("19000000");
  });

  it("phê duyệt fixture NV037 qua handler compensation (người gửi không tự duyệt)", async () => {
    const hung = await t.login("hung@example.com");
    const [a] = await sql<{ subject_hash: string }>("SELECT subject_hash FROM approval_requests WHERE id = 'apr_comp_nv037_2027'");
    const r = await hung.post("/api/v1/compensation-changes/comp_emp_nv037_2/approve", { decision: "approved", expected_subject_hash: a.subject_hash }, idem());
    expect(r.statusCode).toBe(200);
    expect((await sql<{ status: string }>("SELECT status FROM compensation_revisions WHERE id = 'comp_emp_nv037_2'"))[0].status).toBe("approved");
  });
});

describe("S05 tiếp nhận: T022", () => {
  it("T022 hoàn tất checklist không tự xác nhận đạt thử việc; xác nhận là quyết định riêng có người duyệt", async () => {
    const lan = await t.login("lan@example.com");
    const list = (await lan.get("/api/v1/onboarding-cases")).json().data;
    expect(list.items.map((c: { employment_id: string }) => c.employment_id).sort()).toEqual(["emp_nv119", "emp_nv120", "emp_nv123"]);
    let c = (await lan.get("/api/v1/onboarding-cases/obc_nv120")).json().data;
    const task = (k: string) => c.tasks.find((x: { key: string }) => x.key === k);
    // VERSION_CONFLICT khi sửa bằng phiên bản cũ
    expect((await lan.patch(`/api/v1/onboarding-tasks/${task("training_role").id}`, { expected_version: 99, status: "done" }, idem())).json().code).toBe("VERSION_CONFLICT");
    for (const k of ["training_role", "goals_probation"]) {
      const r = await lan.patch(`/api/v1/onboarding-tasks/${task(k).id}`, { expected_version: task(k).version, status: "done" }, idem());
      expect(r.statusCode).toBe(200);
      c = r.json().data;
    }
    expect(c.checklist_complete).toBe(true);
    expect(c.probation_status).toBe("pending_review");
    expect(c.status).toBe("in_progress");
    expect((await sql<{ work_status: string }>("SELECT work_status FROM employments WHERE id = 'emp_nv120'"))[0].work_status).toBe("probation");
    const pr = await lan.patch(`/api/v1/onboarding-tasks/${task("probation_review").id}`, { expected_version: task("probation_review").version, status: "done" }, idem());
    expect(pr.statusCode).toBe(422);
    // người phụ trách (quản lý trực tiếp) gửi đánh giá theo rubric → tạo yêu cầu duyệt riêng
    const hung = await t.login("hung@example.com");
    const rv = await hung.post("/api/v1/onboarding-cases/obc_nv120/probation-review", { expected_version: c.version, rubric: [{ criterion: "Hoàn thành mục tiêu", score: 4 }], recommendation: "confirm", note: "Đạt mục tiêu thử việc" }, idem());
    expect(rv.statusCode).toBe(200);
    expect(rv.json().data.probation_status).toBe("submitted");
    expect((await sql<{ work_status: string }>("SELECT work_status FROM employments WHERE id = 'emp_nv120'"))[0].work_status).toBe("probation");
    const hash = rv.json().data.approval.subject_hash;
    const ok = await lan.post("/api/v1/onboarding-cases/obc_nv120/probation-decision", { decision: "approved", expected_subject_hash: hash }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.result.outcome).toBe("confirmed");
    expect((await sql<{ work_status: string }>("SELECT work_status FROM employments WHERE id = 'emp_nv120'"))[0].work_status).toBe("official");
    expect(ok.json().data.case.status).toBe("completed");
  });

  it("tạo hồ sơ tiếp nhận từ mẫu theo chức danh; trùng hồ sơ đang mở → 409; quản lý chỉ thấy đội mình", async () => {
    const lan = await t.login("lan@example.com");
    const emp = (await lan.post("/api/v1/employees", { full_name: "Nhân sự mới Kinh doanh", hire_date: "2026-12-14", employment_type: "full_time", unit_id: "u_sales_hn", position_id: "pos_sales_rep", probation_end: "2027-02-12" }, idem())).json().data;
    const r = await lan.post("/api/v1/onboarding-cases", { employment_id: emp.employment_id }, idem());
    expect(r.statusCode).toBe(201);
    expect(r.json().data.template.id).toBe("tpl_onb_sales");
    expect(r.json().data.tasks.some((x: { key: string }) => x.key === "account_crm")).toBe(true);
    expect(r.json().data.probation_reviewer.user_id).toBe("usr_nam");
    expect((await lan.post("/api/v1/onboarding-cases", { employment_id: emp.employment_id }, idem())).statusCode).toBe(409);
    const nam = await t.login("nam@example.com");
    const mine = (await nam.get("/api/v1/onboarding-cases")).json().data.items;
    expect(mine.map((x: { employment_id: string }) => x.employment_id)).toEqual([emp.employment_id]);
    expect((await nam.get("/api/v1/onboarding-cases/obc_nv123")).statusCode).toBe(404);
  });

  it("xác nhận thử việc fixture NV119: người gửi không tự duyệt; HR duyệt bằng hash đúng", async () => {
    const hung = await t.login("hung@example.com");
    expect((await hung.post("/api/v1/onboarding-cases/obc_nv119/probation-decision", { decision: "approved", expected_subject_hash: "x" }, idem())).statusCode).toBe(403);
    const lan = await t.login("lan@example.com");
    const c = (await lan.get("/api/v1/onboarding-cases/obc_nv119")).json().data;
    expect(c.approval.requested_by_name).toBe("Phạm Quốc Hùng");
    const ok = await lan.post("/api/v1/onboarding-cases/obc_nv119/probation-decision", { decision: "approved", expected_subject_hash: c.approval.subject_hash }, idem());
    expect(ok.statusCode).toBe(200);
    expect((await sql<{ work_status: string }>("SELECT work_status FROM employments WHERE id = 'emp_nv119'"))[0].work_status).toBe("official");
  });
});

describe("S08 nghỉ việc: T023", () => {
  it("T023 còn tranh chấp tài sản: tách khoản tranh chấp, không giữ mọi khoản lương; xem trước chỉ khi có quyền lương", async () => {
    const lan = await t.login("lan@example.com");
    expect((await lan.post("/api/v1/final-pay-previews", { case_id: "ofc_nv087" })).statusCode).toBe(403);
    const d = (await lan.get("/api/v1/offboarding-cases/ofc_nv087")).json();
    const headset = d.data.settlement_items.find((i: { id: string }) => i.id === "osi_nv087_headset");
    const reimb = d.data.settlement_items.find((i: { id: string }) => i.id === "osi_nv087_reimb");
    expect(headset).toMatchObject({ amount: "2500000", determination: "disputed" });
    expect(reimb.amount).toBeNull();
    expect(d.meta.redacted_fields).toContain("settlement_items.amount");
    const trang = await t.login("trang@example.com");
    const r = await trang.post("/api/v1/final-pay-previews", { case_id: "ofc_nv087" });
    expect(r.statusCode).toBe(200);
    const p = r.json().data;
    expect(p.preview).toBe(true);
    expect(p.label).toContain("Xem trước");
    expect(p.period).toBe("2026-12");
    expect(p.assumptions.length).toBe(1);
    expect(p.settlement.hold_all).toBe(false);
    expect(p.settlement.disputed_withheld_from_payable).toBe(false);
    expect(p.settlement.disputed_total).toBe("2500000");
    expect(p.disputed_items.map((i: { id: string }) => i.id)).toEqual(["osi_nv087_headset"]);
    expect(Number(p.settlement.payable_determined)).toBe(Number(p.totals.net) + 350000);
    expect(Number(p.totals.net)).toBeGreaterThan(0);
    expect(r.json().meta.warnings.join(" ")).toContain("chưa được xác minh");
    // NV122: khoản thu hồi tạm ứng đã có trong kỳ lương, không trừ hai lần; net âm → không tạo khoản chi âm
    const p122 = (await trang.post("/api/v1/final-pay-previews", { case_id: "ofc_nv122" })).json().data;
    expect(p122.determined_items).toHaveLength(0);
    expect(p122.settlement.payable_determined).toBeNull();
    expect(p122.blockers.length).toBeGreaterThan(0);
  });

  it("thu hồi quyền chỉ xong khi nhà cung cấp xác nhận; đề xuất kỳ cuối không bị chặn bởi tranh chấp; người duyệt cuối duyệt", async () => {
    const lan = await t.login("lan@example.com");
    let d = (await lan.get("/api/v1/offboarding-cases/ofc_nv087")).json().data;
    const access = d.tasks.find((x: { kind: string }) => x.kind === "access");
    const no = await lan.patch(`/api/v1/offboarding-tasks/${access.id}`, { expected_version: access.version, status: "done" }, idem());
    expect(no.statusCode).toBe(422);
    const ok = await lan.patch(`/api/v1/offboarding-tasks/${access.id}`, { expected_version: access.version, status: "done", provider_state: "confirmed", note: "Nhà cung cấp xác nhận đã khoá" }, idem());
    expect(ok.statusCode).toBe(200);
    d = ok.json().data;
    expect(d.blockers).toHaveLength(0);
    const sub = await lan.post("/api/v1/offboarding-cases/ofc_nv087/submit-final", { expected_version: d.version }, idem());
    expect(sub.statusCode).toBe(200);
    const hung = await t.login("hung@example.com");
    const ap = await hung.post("/api/v1/offboarding-cases/ofc_nv087/approve", { decision: "approved", expected_subject_hash: sub.json().data.approval.subject_hash }, idem());
    expect(ap.statusCode).toBe(200);
    expect(ap.json().data.case.status).toBe("final_pay_pending");
    // khoản tranh chấp vẫn mở, xử lý riêng
    expect((await sql<{ status: string }>("SELECT status FROM offboarding_settlement_items WHERE id = 'osi_nv087_headset'"))[0].status).toBe("open");
  });

  it("mở hồ sơ nghỉ việc: active → exiting, checklist mặc định; replay không tạo trùng", async () => {
    const lan = await t.login("lan@example.com");
    const key = idem("off");
    const body = { employment_id: "emp_nv030", reason_kind: "resignation", reason_note: "Chuyển công tác", notice_date: "2026-12-02", last_work_date: "2027-01-08" };
    const r1 = await lan.post("/api/v1/offboarding-cases", body, key);
    expect(r1.statusCode).toBe(201);
    const r2 = await lan.post("/api/v1/offboarding-cases", body, key);
    expect(r2.json().data.id).toBe(r1.json().data.id);
    expect((await lan.post("/api/v1/offboarding-cases", body, idem())).statusCode).toBe(409);
    expect((await sql<{ status: string; last_work_date: string }>("SELECT status, last_work_date::text AS last_work_date FROM employments WHERE id = 'emp_nv030'"))[0]).toEqual({ status: "exiting", last_work_date: "2027-01-08" });
    expect(r1.json().data.tasks).toHaveLength(5);
    expect((await sql("SELECT id FROM offboarding_cases WHERE employment_id = 'emp_nv030'"))).toHaveLength(1);
  });
});


describe("Luồng phụ: liên hệ, đối soát trùng, hợp đồng gửi xem xét, huỷ/ từ chối, quyết toán", () => {
  it("cập nhật liên hệ cần quyền PII + đúng phiên bản; quản lý không sửa được hồ sơ", async () => {
    const lan = await t.login("lan@example.com");
    const p = (await lan.get("/api/v1/employees/emp_nv003")).json().data;
    const ok = await lan.post("/api/v1/employee-changes", { kind: "contact", employment_id: "emp_nv003", phone: "0909123456", reason: "Nhân viên báo đổi số", expected_version: p.person_version }, idem());
    expect(ok.statusCode).toBe(201);
    expect(ok.json().data.after.phone).toBe("0909123456");
    const again = await lan.post("/api/v1/employee-changes", { kind: "contact", employment_id: "emp_nv003", phone: "0909000000", reason: "Sửa từ bản cũ", expected_version: p.person_version }, idem());
    expect(again.json().code).toBe("VERSION_CONFLICT");
    const nam = await t.login("nam@example.com");
    expect((await nam.post("/api/v1/employee-changes", { kind: "contact", employment_id: "emp_nv003", phone: "0909111111", reason: "Quản lý tự sửa", expected_version: p.person_version + 1 }, idem())).statusCode).toBe(403);
    const audit = await sql<{ after_redacted: unknown }>("SELECT after_redacted FROM audit_events WHERE action = 'person.contact_changed'");
    expect(JSON.stringify(audit)).not.toContain("0909123456");
  });

  it("đối soát ứng viên trùng do quét: xác nhận không trùng, giữ hai hồ sơ riêng", async () => {
    const lan = await t.login("lan@example.com");
    const r = await lan.post("/api/v1/duplicate-candidates/dup_scan_nv014_nv052/resolve", { resolution: "not_duplicate", note: "Hai người khác nhau, dùng chung số máy bàn", expected_version: 1 }, idem());
    expect(r.statusCode).toBe(200);
    expect((await sql<{ resolution: string }>("SELECT resolution FROM duplicate_candidates WHERE id = 'dup_scan_nv014_nv052'"))[0].resolution).toBe("not_duplicate");
    expect((await sql("SELECT id FROM persons WHERE id IN ('per_nv014','per_nv052') AND status = 'active'"))).toHaveLength(2);
  });

  it("phụ lục: gửi xem xét → người duyệt cuối duyệt → chờ ký (không đã ký); người gửi không tự duyệt", async () => {
    const lan = await t.login("lan@example.com");
    const c = (await lan.get("/api/v1/contracts?tab=draft")).json().data.items.find((x: { employee_code: string; status: string }) => x.employee_code === "NV045" && x.status === "draft");
    const sub = await lan.post(`/api/v1/contract-versions/${c.id}/submit`, { expected_version: c.version }, idem());
    expect(sub.statusCode).toBe(200);
    const d = (await lan.get(`/api/v1/contracts/${c.id}`)).json().data;
    expect(d.contract.display_state).toBe("in_review");
    expect((await lan.post(`/api/v1/contract-versions/${c.id}/approve`, { decision: "approved", expected_subject_hash: d.review.subject_hash }, idem())).statusCode).toBe(403);
    const hung = await t.login("hung@example.com");
    const ap = await hung.post(`/api/v1/contract-versions/${c.id}/approve`, { decision: "approved", expected_subject_hash: d.review.subject_hash }, idem());
    expect(ap.statusCode).toBe(200);
    expect(ap.json().data.contract.status).toBe("pending_signature");
    expect(ap.json().data.contract.signed_at).toBeNull();
  });

  it("đề xuất tổ chức bị từ chối không áp dụng; huỷ bản nháp thu nhập giữ lịch sử", async () => {
    const lan = await t.login("lan@example.com");
    const ver = (await lan.get("/api/v1/org-units")).json().data.org_version.version_no;
    const p = (await lan.post("/api/v1/org-changes", { change: { kind: "create_unit", code: "MKT-DIGI", name: "Nhóm Marketing số", unit_kind: "team", parent_id: "u_mkt" }, effective_from: "2027-01-01", reason: "Tách nhóm marketing số", expected_org_version: ver }, idem())).json().data;
    const bao = await t.login("bao@example.com");
    expect((await bao.post(`/api/v1/org-changes/${p.id}/approve`, { decision: "rejected", reason: "Ko" }, idem())).statusCode).toBe(422);
    const rj = await bao.post(`/api/v1/org-changes/${p.id}/approve`, { decision: "rejected", reason: "Chưa đủ định biên cho nhóm mới" }, idem());
    expect(rj.json().data.change.status).toBe("rejected");
    expect((await sql("SELECT id FROM org_units WHERE code = 'MKT-DIGI'"))).toHaveLength(0);
    const trang = await t.login("trang@example.com");
    const dr = (await trang.post("/api/v1/compensation-changes", { employment_id: "emp_nv050", base_amount: "16000000", valid_from: "2027-03-01", reason: "Nháp thử để huỷ" }, idem())).json().data;
    const cn = await trang.post(`/api/v1/compensation-changes/${dr.id}/cancel`, { expected_version: 1, reason: "Không còn cần thiết" }, idem());
    expect(cn.json().data.status).toBe("cancelled");
    expect((await sql<{ status: string }>("SELECT status FROM compensation_revisions WHERE id = $1", [dr.id]))[0].status).toBe("cancelled");
  });

  it("khoản quyết toán: tranh chấp cần ghi chú; kết luận rút bỏ; đóng hồ sơ cần xong chốt lương", async () => {
    const lan = await t.login("lan@example.com");
    const off = (await lan.post("/api/v1/offboarding-cases", { employment_id: "emp_nv031", reason_kind: "mutual", notice_date: "2026-12-02", last_work_date: "2026-12-31" }, idem())).json().data;
    expect((await lan.post(`/api/v1/offboarding-cases/${off.id}/settlement-items`, { kind: "asset", label: "Thẻ ra vào", amount: "200000", direction: "deduction", determination: "disputed", expected_version: off.version }, idem())).statusCode).toBe(422);
    expect((await lan.post(`/api/v1/offboarding-cases/${off.id}/settlement-items`, { kind: "salary", label: "Lương tháng 12", amount: "9000000", direction: "payable", determination: "determined", expected_version: off.version }, idem())).statusCode).toBe(403);
    const it1 = await lan.post(`/api/v1/offboarding-cases/${off.id}/settlement-items`, { kind: "asset", label: "Thẻ ra vào", amount: "200000", direction: "deduction", determination: "disputed", note: "Nhân viên báo mất thẻ", expected_version: off.version }, idem());
    expect(it1.statusCode).toBe(201);
    const item = it1.json().data.settlement_items[0];
    const rs = await lan.post(`/api/v1/offboarding-settlement-items/${item.id}/resolve`, { outcome: "withdrawn", note: "Đã tìm thấy thẻ tại lễ tân", expected_version: item.version }, idem());
    expect(rs.json().data.settlement_items[0].status).toBe("withdrawn");
    // NV122: đã duyệt kỳ cuối; đóng cần xong việc chốt lương
    const c122 = (await lan.get("/api/v1/offboarding-cases/ofc_nv122")).json().data;
    expect((await lan.post("/api/v1/offboarding-cases/ofc_nv122/close", { expected_version: c122.version }, idem())).json().code).toBe("BLOCKERS_OPEN");
    const fp = c122.tasks.find((x: { kind: string }) => x.kind === "final_pay");
    const done = (await lan.patch(`/api/v1/offboarding-tasks/${fp.id}`, { expected_version: fp.version, status: "done" }, idem())).json().data;
    const cl = await lan.post("/api/v1/offboarding-cases/ofc_nv122/close", { expected_version: done.version }, idem());
    expect(cl.statusCode).toBe(200);
    expect(cl.json().data.status).toBe("closed");
  });
});

describe("Cách ly tenant", () => {
  it("thanh@ (tenant Beta) không thấy dữ liệu G1 của tenant chính, không xác nhận ID tồn tại", async () => {
    const th = await t.login("thanh@example.com");
    expect((await th.get("/api/v1/employees/emp_nv001")).statusCode).toBe(404);
    expect((await th.get("/api/v1/compensation/emp_nv001")).statusCode).toBe(404);
    expect((await th.get("/api/v1/offboarding-cases/ofc_nv087")).statusCode).toBe(404);
    expect((await th.get("/api/v1/onboarding-cases/obc_nv119")).statusCode).toBe(404);
    expect((await th.get("/api/v1/contracts/ctr_emp_nv001_1")).statusCode).toBe(404);
    const units = (await th.get("/api/v1/org-units")).json().data.units;
    expect(units.map((u: { id: string }) => u.id)).toEqual(["u_beta_root"]);
    const emps = (await th.get("/api/v1/employees")).json().data.items;
    expect(emps.every((e: { employee_code: string }) => e.employee_code.startsWith("BT"))).toBe(true);
    expect((await th.get("/api/v1/onboarding-cases")).json().data.items).toHaveLength(0);
    const ap = await th.post("/api/v1/org-changes/orgc_transfer_nv050/approve", { decision: "approved", expected_subject_hash: "x" }, idem());
    expect(ap.statusCode).toBe(404);
  });
});
