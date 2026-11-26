/**
 * Test nhóm G5: hoá đơn (AC31), bàn giao (AC32, AC33, quyền, checklist, consumer), cổng khách (AC17, AC34, magic link chỉ lưu hash).
 * Chạy: npx vitest run apps/api/src/g5.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { LightMyRequestResponse } from "fastify";
import { DEMO_A_EXPECTED } from "@taki/fixtures";
import { tokenHash } from "@taki/domain/server";
import { writeOutbox } from "@taki/runtime";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";
import { loadBookTotals } from "./lib/ledger";
import { PORTAL_COOKIE } from "./routes/modules/g5-portal";

let t: TestApp;
const T = "tn_taki";

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

// ---------------------------------------------------------------- tiện ích

const q1 = async <R = any>(sql: string, params: unknown[] = []) => (await t.db.tq<any>(T, sql, params)) as R[];
const count = async (sql: string, params: unknown[] = []) => Number((await t.db.tq<{ n: number }>(T, sql, params))[0].n);

interface Portal {
  cookie: string;
  get(url: string): Promise<LightMyRequestResponse>;
  post(url: string, body?: unknown, headers?: Record<string, string>): Promise<LightMyRequestResponse>;
}

function portalAgent(cookie: string): Portal {
  return {
    cookie,
    get: (url) => t.app.inject({ method: "GET", url, headers: { cookie } }),
    post: (url, body, headers = {}) => t.app.inject({ method: "POST", url, payload: (body ?? {}) as object, headers: { cookie, ...headers } })
  };
}

async function demoLink(email: string): Promise<string> {
  const r = await t.app.inject({ method: "POST", url: "/api/v1/portal/auth/demo-link", payload: { email } });
  expect(r.statusCode).toBe(200);
  return decodeURIComponent(String(r.json().data.path).split("token=")[1]);
}

async function magic(token: string): Promise<LightMyRequestResponse> {
  return t.app.inject({ method: "POST", url: "/api/v1/portal/auth/magic", payload: { token } });
}

async function portalLogin(email: string): Promise<Portal> {
  const r = await magic(await demoLink(email));
  expect(r.statusCode).toBe(200);
  const c = r.cookies.find((x) => x.name === PORTAL_COOKIE)!;
  return portalAgent(`${PORTAL_COOKIE}=${c.value}`);
}

/** Đơn B2C khoá học đủ cổng bàn giao (pháp nhân Đào tạo, dataset SCENARIO): đã xác nhận, đã thu đủ qua cổng thu, không cần hợp đồng riêng. */
async function seedEligibleCourseOrder(n: number): Promise<string> {
  const id = `ord_g5t_${n}`;
  const at = "2026-11-20T03:00:00.000Z";
  await t.db.tenantTx(T, async (q) => {
    await q.query(
      `INSERT INTO orders (id, tenant_id, legal_entity_id, code, customer_id, buyer_snapshot, source_system, source_key, currency, channel, owner_member_id, team_id, status, version, contract_required, fulfillment_gate,
        subtotal, discount_total, order_discount, tax_total, fees_total, total, tax_complete, original_total, current_obligation, confirmed_at, confirmed_by, confirmed_version, confirmed_hash, dataset, is_demo, search_text, created_by, created_at, updated_at)
       VALUES ($1,$2,'le_edu',$3,'cus_hocvien_k',$4,'manual',$5,'VND','b2c','mem_hoa','team_b2c','confirmed',1,false,$6,'4545455','0','0','454545','0','5000000',true,'5000000','5000000',$7,'mem_lananh',1,'sha256:test','SCENARIO',true,$3,'mem_hoa',$7,$7)`,
      [id, T, `DHE-9${n}`, JSON.stringify({ customer_id: "cus_hocvien_k", legal_name: "Học viên K. (khách lẻ minh hoạ)", display_name: "Học viên K.", tax_code: null, address: "Địa chỉ minh hoạ", contract_email: "hocvien@khach.demo", invoice_email: "hocvien@khach.demo" }), `${T}:manual:${id}`, JSON.stringify({ require_contract_signed: false, min_paid_amount: "5000000" }), at]
    );
    await q.query("INSERT INTO order_lines (id, tenant_id, order_id, seq, product_id, product_version, sku, name, quantity, unit, unit_price, line_discount, order_discount_share, net, tax_state, tax_rate, tax_amount, total, entitlement) VALUES ($1,$2,$3,1,'prd_course_ai',1,'COURSE-AI-DEMO','Khoá Ứng dụng AI cho chủ doanh nghiệp','1','khoá','4545455','0','0','4545455','configured','0.1','454545','5000000',$4)", [`ol_g5t_${n}`, T, id, JSON.stringify({ scope: "Quyền học trực tuyến", seats: 1, access_days: 365 })]);
    await q.query("INSERT INTO payment_schedule_versions (id, tenant_id, order_id, version, status, total, created_by, created_at) VALUES ($1,$2,$3,1,'active','5000000','mem_thuha',$4)", [`sch_g5t_${n}`, T, id, at]);
    await q.query("INSERT INTO installments (id, tenant_id, schedule_version_id, order_id, seq, group_no, label, amount, due_date, trigger_kind) VALUES ($1,$2,$3,$4,1,1,'Thanh toán một lần','5000000','2026-11-20','date')", [`inst_g5t_${n}`, T, `sch_g5t_${n}`, id]);
    await q.query("INSERT INTO provider_transactions (id, tenant_id, legal_entity_id, provider, merchant_account, external_transaction_id, amount, currency, fee, txn_date, dataset, created_at) VALUES ($1,$2,'le_edu','gateway_demo','GATE-DEMO-EDU',$3,'5000000','VND','0','2026-11-20','SCENARIO',$4)", [`ptx_g5t_${n}`, T, `GATE-T-${n}`, at]);
    await q.query("INSERT INTO receipts (id, tenant_id, legal_entity_id, code, provider_transaction_id, customer_id, order_hint_id, receiving_account_version_id, amount, currency, txn_date, status, source_kind, confirmed_at, confirmed_by, dataset, created_at) VALUES ($1,$2,'le_edu',$3,$4,'cus_hocvien_k',$5,'racv_edu_v1','5000000','VND','2026-11-20','confirmed','gateway',$6,'mem_thuha','SCENARIO',$6)", [`rcpt_g5t_${n}`, T, `TXE-T${n}`, `ptx_g5t_${n}`, id, at]);
    await q.query("INSERT INTO allocations (id, tenant_id, legal_entity_id, code, receipt_id, order_id, installment_id, amount, currency, entry_type, status, effective_date, proposed_by, posted_by, dataset, created_at, posted_at) VALUES ($1,$2,'le_edu',$3,$4,$5,$6,'5000000','VND','allocate','posted','2026-11-20','mem_thuha','mem_thuha','SCENARIO',$7,$7)", [`alc_g5t_${n}`, T, `ALE-T${n}`, `rcpt_g5t_${n}`, id, `inst_g5t_${n}`, at]);
  });
  return id;
}

const problemShape = (r: LightMyRequestResponse) => {
  const b = r.json();
  return { status: r.statusCode, code: b.code, title: b.title, detail: b.detail, type: b.type, keys: Object.keys(b).sort() };
};

// ---------------------------------------------------------------- M26 Hoá đơn

describe("Hoá đơn và chứng từ (M26)", () => {
  it("danh sách có INVREQ-201/202/203 với nội dung và trạng thái phát hành; chứng từ mô phỏng không hiển thị chính thức", async () => {
    const la = await t.login("lananh@taki.demo");
    const r = await la.get("/api/v1/invoices");
    expect(r.statusCode).toBe(200);
    const items = r.json().data.items as any[];
    const by = Object.fromEntries(items.map((i) => [i.code, i]));
    expect(by["INVREQ-201"].order.code).toBe("DH-201");
    expect(by["INVREQ-201"].content_label).toBe("Yêu cầu điều chỉnh");
    expect(by["INVREQ-201"].issue_label).toBe("Chờ kế toán");
    expect(by["INVREQ-202"].content_label).toBe("Bổ sung thông tin");
    expect(by["INVREQ-202"].issue_label).toBe("Chưa phát hành");
    expect(by["INVREQ-202"].missing_fields.map((m: any) => m.key)).toEqual(["buyer.tax_code"]);
    expect(by["INVREQ-203"].content_label).toBe("Đã nhận từ nguồn");
    expect(by["INVREQ-203"].issue_label).toBe("Có chứng từ");
    expect(by["INVREQ-203"].document.invoice_no).toBe("DEMO-0000003");
    expect(by["INVREQ-203"].document.is_simulated).toBe(true);
    expect(by["INVREQ-203"].document.official).toBe(false);
    expect(r.json().data.integration.label).toContain("mô phỏng");
  });

  it("vận hành và quản trị kỹ thuật không có quyền hoá đơn", async () => {
    expect((await (await t.login("my@taki.demo")).get("/api/v1/invoices")).statusCode).toBe(403);
    expect((await (await t.login("huy@taki.demo")).get("/api/v1/invoices")).statusCode).toBe(403);
  });

  it("lập yêu cầu không cần thu đủ; snapshot người mua, dòng, thuế; mã INVREQ- theo pháp nhân; khoá nhà cung cấp ổn định", async () => {
    const tuan = await t.login("tuan@taki.demo");
    const r = await tuan.post("/api/v1/invoice-requests", { order_id: "ord_204", kind: "original" }, idem());
    expect(r.statusCode).toBe(201);
    const d = r.json().data;
    expect(d.code).toBe("INVREQ-204");
    expect(d.status).toBe("pending_accounting");
    expect(d.buyer.tax_code).toBe("DEMO-MST-104");
    expect(d.lines.length).toBe(1);
    expect(d.totals.total).toBe("20000000");
    expect(d.provider_request_key).toMatch(/^invk_invreq_/);
    const row = (await q1("SELECT provider_request_key, order_version, tax_snapshot FROM invoice_requests WHERE id = $1", [d.id]))[0];
    expect(row.provider_request_key).toBe(d.provider_request_key);
    expect(row.tax_snapshot.state).toBe("configured");
  });

  it("không lập hoá đơn gốc thứ hai; điều chỉnh bắt buộc chọn hoá đơn đã phát hành", async () => {
    const mi = await t.login("minhanh@taki.demo");
    const dup = await mi.post("/api/v1/invoice-requests", { order_id: "ord_202", kind: "original" }, idem());
    expect(dup.statusCode).toBe(409);
    const tuan = await t.login("tuan@taki.demo");
    const adj = await tuan.post("/api/v1/invoice-requests", { order_id: "ord_203", kind: "adjustment" }, idem());
    expect(adj.statusCode).toBe(422);
    expect(adj.json().field_errors.related_invoice_id).toBeTruthy();
  });

  it("thuế chưa xác định chặn lập yêu cầu (TAX_NOT_CONFIGURED), không đưa vào 0", async () => {
    await t.db.tenantTx(T, async (q) => {
      await q.query(
        `INSERT INTO orders (id, tenant_id, legal_entity_id, code, customer_id, buyer_snapshot, source_system, source_key, currency, channel, owner_member_id, team_id, status, version, created_by, created_at, updated_at, dataset)
         VALUES ('ord_g5t_tax',$1,'le_taki','DH-G5T','cus_thanhcong',$2,'manual','tn_taki:manual:g5t_tax','VND','b2b','mem_minhanh','team_b2b','draft',1,'mem_minhanh',now(),now(),'LIVE')`,
        [T, JSON.stringify({ legal_name: "Công ty Thành Công (minh hoạ)", tax_code: "DEMO-MST-106", address: "Địa chỉ minh hoạ", contract_email: "ketoan@thanhcong.demo" })]
      );
      await q.query("INSERT INTO order_lines (id, tenant_id, order_id, seq, sku, name, quantity, unit, unit_price, net, tax_state) VALUES ('ol_g5t_tax',$1,'ord_g5t_tax',1,'AIIMPL-DEMO','Triển khai AI Agent','1','dự án','150000000','150000000','unknown')", [T]);
    });
    const la = await t.login("lananh@taki.demo");
    const r = await la.post("/api/v1/invoice-requests", { order_id: "ord_g5t_tax", kind: "original" }, idem());
    expect(r.statusCode).toBe(422);
    expect(r.json().code).toBe("TAX_NOT_CONFIGURED");
    expect(await count("SELECT count(*)::int AS n FROM invoice_requests WHERE order_id = 'ord_g5t_tax'")).toBe(0);
  });

  it("kế toán chỉ thấy pháp nhân TAKI; yêu cầu của pháp nhân Đào tạo trả 404", async () => {
    const la = await t.login("lananh@taki.demo");
    const r = await la.post("/api/v1/invoice-requests", { order_id: "ord_205", kind: "original" }, idem());
    expect(r.statusCode).toBe(201);
    expect(r.json().data.code).toBe("INVREQ-EDU-001");
    const ngoc = await t.login("ngoc@taki.demo");
    const list = (await ngoc.get("/api/v1/invoices")).json().data.items as any[];
    expect(list.some((i) => i.code === "INVREQ-EDU-001")).toBe(false);
    expect((await ngoc.get(`/api/v1/invoices/${r.json().data.id}`)).statusCode).toBe(404);
  });

  it("bổ sung MST cho INVREQ-202 chuyển sang chờ kế toán (bản cũ → 409)", async () => {
    const mi = await t.login("minhanh@taki.demo");
    const stale = await mi.post("/api/v1/invoice-requests/invreq_202/supplement", { expected_version: 0, buyer: { tax_code: "DEMO-MST-102" } }, idem());
    expect(stale.statusCode).toBe(409);
    const r = await mi.post("/api/v1/invoice-requests/invreq_202/supplement", { expected_version: 1, buyer: { tax_code: "DEMO-MST-102" } }, idem());
    expect(r.statusCode).toBe(200);
    expect(r.json().data.status).toBe("pending_accounting");
    expect(r.json().data.missing_fields).toEqual([]);
  });

  it("chỉ kế toán gửi phát hành; điều chỉnh thiếu hoá đơn gốc bị chặn", async () => {
    const mi = await t.login("minhanh@taki.demo");
    expect((await mi.post("/api/v1/invoice-requests/invreq_201/submit", { expected_version: 1 }, idem())).statusCode).toBe(403);
    const ngoc = await t.login("ngoc@taki.demo");
    const r = await ngoc.post("/api/v1/invoice-requests/invreq_201/submit", { expected_version: 1 }, idem());
    expect(r.statusCode).toBe(422);
    expect(r.json().code).toBe("GATE_FAILED");
    expect(r.json().safe_context.missing.map((m: any) => m.key)).toContain("related_invoice");
  });

  it("tải chứng từ hoá đơn: link ngắn hạn, nội dung ghi MÔ PHỎNG; quản trị kỹ thuật không tải được", async () => {
    const ngoc = await t.login("ngoc@taki.demo");
    const l = await ngoc.post("/api/v1/documents/doc_inv203_pdf/link", {}, idem());
    expect(l.statusCode).toBe(200);
    const dl = await ngoc.get(l.json().data.url);
    expect(dl.statusCode).toBe(200);
    expect(dl.body).toContain("MÔ PHỎNG");
    const huy = await t.login("huy@taki.demo");
    expect((await huy.post("/api/v1/documents/doc_inv203_pdf/link", {}, idem())).statusCode).toBe(404);
  });
});

describe("AC31 Hoá đơn phát hành timeout", () => {
  let ngoc: Agent;
  let huy: Agent;
  beforeAll(async () => {
    ngoc = await t.login("ngoc@taki.demo");
    huy = await t.login("huy@taki.demo");
  });

  it("timeout sau khi nguồn đã phát hành → Chưa rõ; không gửi lại khi chưa tra soát; tra soát thấy → đã phát hành, một hoá đơn", async () => {
    const req = (await q1("SELECT id, version, provider_request_key FROM invoice_requests WHERE code = 'INVREQ-204'"))[0];
    expect((await huy.post("/api/v1/integrations/invoice/simulate", { operation: "issue", mode: "timeout_after_commit" }, idem())).statusCode).toBe(200);
    const s1 = await ngoc.post(`/api/v1/invoice-requests/${req.id}/submit`, { expected_version: req.version }, idem());
    expect(s1.statusCode).toBe(200);
    expect(s1.json().data.outcome).toBe("unknown");
    expect(s1.json().data.request.status).toBe("unknown");
    expect(await count("SELECT count(*)::int AS n FROM invoice_documents WHERE invoice_request_id = $1", [req.id])).toBe(0);
    const again = await ngoc.post(`/api/v1/invoice-requests/${req.id}/submit`, { expected_version: s1.json().data.request.version }, idem());
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe("OUTCOME_UNKNOWN");
    const rc = await ngoc.post(`/api/v1/invoice-requests/${req.id}/reconcile`, {}, idem());
    expect(rc.statusCode).toBe(200);
    expect(rc.json().data.outcome).toBe("issued");
    expect(rc.json().data.request.status).toBe("issued");
    expect(rc.json().data.request.document.is_simulated).toBe(true);
    expect(await count("SELECT count(*)::int AS n FROM invoice_documents WHERE invoice_request_id = $1", [req.id])).toBe(1);
    expect(await count("SELECT count(*)::int AS n FROM sandbox_external WHERE connector = 'invoice' AND request_key = $1", [req.provider_request_key])).toBe(1);
    // Tra soát lặp + webhook trùng: vẫn một hoá đơn
    expect((await ngoc.post(`/api/v1/invoice-requests/${req.id}/reconcile`, {}, idem())).json().data.outcome).toBe("already_issued");
    const ext = (await q1("SELECT external_id FROM invoice_documents WHERE invoice_request_id = $1", [req.id]))[0].external_id;
    expect((await t.webhook("invoice_sandbox", { id: "evt_g5_inv_dup", type: "invoice.issued", merchant_account: "INVOICE-TAKI", data: { request_key: req.provider_request_key, external_id: ext, invoice_no: "DEMO-0000204" } })).statusCode).toBe(202);
    await t.drain();
    expect(await count("SELECT count(*)::int AS n FROM invoice_documents WHERE invoice_request_id = $1", [req.id])).toBe(1);
    const inbox = (await t.db.system.query<{ outcome: string }>("SELECT outcome FROM webhook_inbox WHERE provider = 'invoice_sandbox' AND event_id = 'evt_g5_inv_dup'")).rows[0];
    expect(inbox.outcome).toBe("duplicate");
    // Có sự kiện InvoiceIssued trong outbox
    expect(Number((await t.db.system.query<{ n: number }>("SELECT count(*)::int AS n FROM outbox_events WHERE type = 'InvoiceIssued' AND aggregate_id = $1", [req.id])).rows[0].n)).toBe(1);
  });

  it("timeout trước khi nguồn nhận → tra soát không thấy → gửi lại CÙNG khoá → một hoá đơn", async () => {
    const req = (await q1("SELECT id, version, provider_request_key, status FROM invoice_requests WHERE code = 'INVREQ-202'"))[0];
    expect(req.status).toBe("pending_accounting");
    await huy.post("/api/v1/integrations/invoice/simulate", { operation: "issue", mode: "timeout_before_commit" }, idem());
    const s1 = await ngoc.post(`/api/v1/invoice-requests/${req.id}/submit`, { expected_version: req.version }, idem());
    expect(s1.json().data.outcome).toBe("unknown");
    const rc = await ngoc.post(`/api/v1/invoice-requests/${req.id}/reconcile`, {}, idem());
    expect(rc.json().data.outcome).toBe("not_found");
    expect(rc.json().data.request.status).toBe("failed");
    expect(rc.json().data.request.actions.resend_same_key).toBe(true);
    const s2 = await ngoc.post(`/api/v1/invoice-requests/${req.id}/submit`, { expected_version: rc.json().data.request.version }, idem());
    expect(s2.statusCode).toBe(200);
    expect(s2.json().data.outcome).toBe("issued");
    const calls = await q1<{ operation: string; outcome: string; request_key: string }>("SELECT operation, outcome, request_key FROM connector_calls WHERE connector = 'invoice' AND object_id = $1 ORDER BY created_at, id", [req.id]);
    expect(calls.map((c) => `${c.operation}:${c.outcome}`)).toEqual(["issue:timeout", "issue.lookup:lookup_not_found", "issue:ok"]);
    expect(new Set(calls.map((c) => c.request_key))).toEqual(new Set([req.provider_request_key]));
    expect(await count("SELECT count(*)::int AS n FROM invoice_documents WHERE invoice_request_id = $1", [req.id])).toBe(1);
  });
});

// ---------------------------------------------------------------- M27 Bàn giao

describe("Bàn giao và nghiệm thu (M27)", () => {
  it("danh sách bám M27: điều kiện ký/thu, thực hiện, mã nguồn", async () => {
    const la = await t.login("lananh@taki.demo");
    const r = await la.get("/api/v1/handoff");
    expect(r.statusCode).toBe(200);
    const by = Object.fromEntries((r.json().data.items as any[]).map((i) => [i.order.code, i]));
    expect(Object.keys(by).sort()).toEqual(["DH-201", "DH-202", "DH-203", "DH-204"]);
    expect(by["DH-201"].gates_label).toBe("Ký đủ · thu đạt ngưỡng");
    expect(by["DH-201"].fulfillment_label).toBe("Đang triển khai");
    expect(by["DH-201"].source_code).toBe("OPS-201");
    expect(by["DH-202"].gates_label.startsWith("Chưa ký đủ")).toBe(true);
    expect(by["DH-202"].fulfillment_label).toBe("Đang chặn");
    expect(by["DH-202"].source_code).toBe("Chưa gửi");
    expect(by["DH-203"].gates_label).toBe("Thu đủ · ký đủ");
    expect(by["DH-203"].fulfillment_label).toBe("Đã tiếp nhận");
    expect(by["DH-203"].source_code).toBe("OPS-203");
    expect(by["DH-204"].gates_label.startsWith("Chưa thu")).toBe(true);
    expect(by["DH-204"].fulfillment_label).toBe("Đang chặn");
    const all = await la.get("/api/v1/handoff?dataset=all");
    expect((all.json().data.items as any[]).some((i) => i.order.code === "DH-205")).toBe(true);
  });

  it("kế toán (không có quyền bàn giao) và quản trị kỹ thuật bị chặn", async () => {
    expect((await (await t.login("ngoc@taki.demo")).get("/api/v1/handoff")).statusCode).toBe(403);
    const huy = await t.login("huy@taki.demo");
    expect((await huy.get("/api/v1/handoff")).statusCode).toBe(403);
    expect((await huy.post("/api/v1/fulfillment-requests", { order_id: "ord_203", target: "operations" }, idem())).statusCode).toBe(403);
  });

  it("AC32: DH-202 chưa ký đủ, DH-204 chưa thu → 422 GATE_FAILED liệt kê cổng; không tạo yêu cầu, không cấp quyền", async () => {
    const my = await t.login("my@taki.demo");
    const a = await my.post("/api/v1/fulfillment-requests", { order_id: "ord_202", target: "operations" }, idem());
    expect(a.statusCode).toBe(422);
    expect(a.json().code).toBe("GATE_FAILED");
    expect(a.json().safe_context.missing.map((m: any) => m.key)).toEqual(expect.arrayContaining(["contract_signed", "paid_threshold"]));
    const b = await my.post("/api/v1/fulfillment-requests", { order_id: "ord_204", target: "lms" }, idem());
    expect(b.statusCode).toBe(422);
    expect(b.json().safe_context.missing.map((m: any) => m.key)).toEqual(expect.arrayContaining(["paid_threshold", "contract_signed"]));
    const mi = await t.login("minhanh@taki.demo");
    expect((await mi.post("/api/v1/fulfillment-requests", { order_id: "ord_202", target: "operations" }, idem())).statusCode).toBe(422);
    expect(await count("SELECT count(*)::int AS n FROM fulfillment_requests WHERE order_id IN ('ord_202','ord_204')")).toBe(0);
    expect(await count("SELECT count(*)::int AS n FROM sandbox_external WHERE connector IN ('lms','operations')")).toBe(0);
    expect(await count("SELECT count(*)::int AS n FROM audit_events WHERE action = 'fulfillment.gate_failed' AND outcome = 'denied'")).toBeGreaterThanOrEqual(3);
  });

  it("Sales đề nghị (Sẵn sàng), vận hành gửi khi đủ cổng; một yêu cầu cho cùng phiên bản đơn", async () => {
    const mi = await t.login("minhanh@taki.demo");
    const r = await mi.post("/api/v1/fulfillment-requests", { order_id: "ord_201", target: "operations" }, idem());
    expect(r.statusCode).toBe(201);
    expect(r.json().data.outcome).toBe("requested");
    expect(r.json().data.request.status).toBe("ready");
    expect(r.json().data.request.order_version).toBe(2);
    expect(r.json().data.request.code).toBe("OPS-204");
    const my = await t.login("my@taki.demo");
    const dup = await my.post("/api/v1/fulfillment-requests", { order_id: "ord_201", target: "operations" }, idem());
    expect(dup.statusCode).toBe(409);
    const s = await my.post(`/api/v1/fulfillment-requests/${r.json().data.request.id}/send`, { expected_version: 1 }, idem());
    expect(s.statusCode).toBe(200);
    expect(s.json().data.outcome).toBe("accepted");
    expect(s.json().data.request.external_id).toBe("OPS-EXT-204");
    expect(await count("SELECT count(*)::int AS n FROM fulfillment_requests WHERE order_id = 'ord_201' AND order_version = 2")).toBe(1);
  });

  it("vận hành gửi bàn giao LMS khi đủ cổng: tiếp nhận có mã nguồn, chưa coi là đã cấp quyền cho tới khi LMS báo hoàn tất", async () => {
    const oid = await seedEligibleCourseOrder(1);
    const my = await t.login("my@taki.demo");
    const r = await my.post("/api/v1/fulfillment-requests", { order_id: oid, target: "lms" }, idem());
    expect(r.statusCode).toBe(201);
    expect(r.json().data.outcome).toBe("accepted");
    expect(r.json().data.request.code).toMatch(/^LMS-/);
    expect(r.json().data.request.status).toBe("accepted");
    expect(r.json().data.message).toContain("chỉ coi là đã cấp");
    const key = r.json().data.request.request_key;
    expect((await t.webhook("lms_sandbox", { id: "evt_g5_lms_done_1", type: "fulfillment.completed", merchant_account: "LMS-TAKI", data: { request_key: key, external_id: "LMS-EXT-x", at: "2026-11-23T03:00:00.000Z" } })).statusCode).toBe(202);
    await t.drain();
    expect((await q1("SELECT status, completed_at FROM fulfillment_requests WHERE request_key = $1", [key]))[0].status).toBe("completed");
  });

  it("chi tiết: cổng, quyền lợi, người nhận, mốc, checklist, yêu cầu", async () => {
    const my = await t.login("my@taki.demo");
    const r = await my.get("/api/v1/handoff/ord_203");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.eligible).toBe(true);
    expect(d.entitlements[0].sku).toBe("WORKSHOP-DEMO");
    expect(d.recipient.name).toBe("Trần Minh Phát");
    expect(d.checklist.map((c: any) => c.key)).toEqual(["venue", "acceptance_minutes"]);
    expect(d.requests[0].code).toBe("OPS-203");
    expect(d.milestones.length).toBeGreaterThan(0);
  });

  it("checklist + nghiệm thu: biên bản bắt buộc; hoàn tất chỉ sau khi hệ thống đích tiếp nhận", async () => {
    const my = await t.login("my@taki.demo");
    const bad = await my.patch("/api/v1/handoff/ord_203/checklist/acceptance_minutes", { done: true }, idem());
    expect(bad.statusCode).toBe(422);
    const ok = await my.patch("/api/v1/handoff/ord_203/checklist/venue", { done: true, evidence_ref: "Email xác nhận phòng họp" }, idem());
    expect(ok.statusCode).toBe(200);
    const f = (await q1("SELECT id, version FROM fulfillment_requests WHERE code = 'OPS-203'"))[0];
    const c = await my.post(`/api/v1/fulfillment-requests/${f.id}/complete`, { expected_version: f.version, minutes_ref: "BB-NT-203 (minh hoạ)" }, idem());
    expect(c.statusCode).toBe(200);
    expect(c.json().data.request.status).toBe("completed");
    const ck = (await q1("SELECT done, evidence_ref FROM fulfillment_checklist WHERE order_id = 'ord_203' AND key = 'acceptance_minutes'"))[0];
    expect(ck.done).toBe(true);
    expect(ck.evidence_ref).toContain("BB-NT-203");
  });
});

describe("AC33 LMS nhận yêu cầu nhưng timeout phản hồi", () => {
  it("timeout → Chưa rõ, không giả đã cấp; gọi lại không tạo yêu cầu thứ hai; tra soát theo khoá → đã tiếp nhận, không cấp trùng", async () => {
    const oid = await seedEligibleCourseOrder(2);
    const huy = await t.login("huy@taki.demo");
    expect((await huy.post("/api/v1/integrations/lms/simulate", { operation: "fulfill", mode: "timeout_after_commit" }, idem())).statusCode).toBe(200);
    const my = await t.login("my@taki.demo");
    const r = await my.post("/api/v1/fulfillment-requests", { order_id: oid, target: "lms" }, idem());
    expect(r.statusCode).toBe(201);
    expect(r.json().data.outcome).toBe("unknown");
    const f = (await q1("SELECT id, status, external_id, accepted_at, request_key, version FROM fulfillment_requests WHERE order_id = $1", [oid]))[0];
    expect(f.status).toBe("unknown");
    expect(f.external_id).toBeNull();
    expect(f.accepted_at).toBeNull();
    const again = await my.post("/api/v1/fulfillment-requests", { order_id: oid, target: "lms" }, idem());
    expect(again.statusCode).toBe(409);
    expect(await count("SELECT count(*)::int AS n FROM fulfillment_requests WHERE order_id = $1", [oid])).toBe(1);
    const send = await my.post(`/api/v1/fulfillment-requests/${f.id}/send`, { expected_version: f.version }, idem());
    expect(send.statusCode).toBe(409);
    expect(send.json().code).toBe("OUTCOME_UNKNOWN");
    const rc = await my.post(`/api/v1/fulfillment-requests/${f.id}/reconcile`, {}, idem());
    expect(rc.statusCode).toBe(200);
    expect(rc.json().data.found).toBe(true);
    expect(rc.json().data.request.status).toBe("accepted");
    expect(rc.json().data.request.external_id).toMatch(/^LMS-EXT-/);
    expect(await count("SELECT count(*)::int AS n FROM sandbox_external WHERE connector = 'lms' AND request_key = $1", [f.request_key])).toBe(1);
    // Tra soát lặp: không đổi, không cấp trùng
    expect((await my.post(`/api/v1/fulfillment-requests/${f.id}/reconcile`, {}, idem())).json().data.outcome).toBe("unchanged");
    expect(await count("SELECT count(*)::int AS n FROM sandbox_external WHERE connector = 'lms' AND request_key = $1", [f.request_key])).toBe(1);
  });

  it("timeout trước khi LMS nhận → tra soát không thấy → gửi lại cùng khoá", async () => {
    const oid = await seedEligibleCourseOrder(3);
    const huy = await t.login("huy@taki.demo");
    await huy.post("/api/v1/integrations/lms/simulate", { operation: "fulfill", mode: "timeout_before_commit" }, idem());
    const my = await t.login("my@taki.demo");
    const r = await my.post("/api/v1/fulfillment-requests", { order_id: oid, target: "lms" }, idem());
    expect(r.json().data.outcome).toBe("unknown");
    const id = r.json().data.request.id;
    const rc = await my.post(`/api/v1/fulfillment-requests/${id}/reconcile`, {}, idem());
    expect(rc.json().data.outcome).toBe("not_found");
    expect(rc.json().data.request.status).toBe("failed");
    const s = await my.post(`/api/v1/fulfillment-requests/${id}/send`, { expected_version: rc.json().data.request.version }, idem());
    expect(s.json().data.outcome).toBe("accepted");
    const keys = await q1<{ request_key: string; outcome: string }>("SELECT request_key, outcome FROM connector_calls WHERE object_id = $1 ORDER BY created_at, id", [id]);
    expect(keys.map((k) => k.outcome)).toEqual(["timeout", "lookup_not_found", "ok"]);
    expect(new Set(keys.map((k) => k.request_key)).size).toBe(1);
  });
});

describe("Consumer outbox: đơn vừa đủ cổng → việc Sẵn sàng bàn giao", () => {
  it("tạo một việc cho vận hành + FulfillmentEligible; sự kiện lặp không tạo trùng", async () => {
    const oid = await seedEligibleCourseOrder(4);
    const emit = (n: number) => t.db.tenantTx(T, (q) => writeOutbox(q, { tenant_id: T, legal_entity_id: "le_edu", aggregate_type: "order", aggregate_id: oid, aggregate_version: 1, type: "PaymentBalanceChanged", payload: { order_id: oid, net_allocated: "5000000", seq: n }, correlation_id: `trc_g5_${n}`, at: t.clock.nowIso() }));
    await emit(1);
    await t.drain();
    await emit(2);
    await t.drain();
    expect(await count("SELECT count(*)::int AS n FROM work_items WHERE order_id = $1 AND kind = 'fulfillment_ready' AND status = 'open'", [oid])).toBe(1);
    expect(Number((await t.db.system.query<{ n: number }>("SELECT count(*)::int AS n FROM outbox_events WHERE type = 'FulfillmentEligible' AND aggregate_id = $1", [oid])).rows[0].n)).toBe(1);
    // Gửi bàn giao đóng việc
    const my = await t.login("my@taki.demo");
    await my.post("/api/v1/fulfillment-requests", { order_id: oid, target: "lms" }, idem());
    expect(await count("SELECT count(*)::int AS n FROM work_items WHERE order_id = $1 AND kind = 'fulfillment_ready' AND status = 'open'", [oid])).toBe(0);
  });
});

// ---------------------------------------------------------------- Cổng khách

describe("Cổng khách: đăng nhập magic link", () => {
  it("magic link chỉ lưu hash; dùng một lần; phiên cổng khách không gọi được API nội bộ", async () => {
    const token = await demoLink("binh@binhminh.demo");
    const row = (await q1("SELECT token_hash FROM portal_links WHERE token_hash = $1", [tokenHash(token)]))[0];
    expect(row.token_hash).toBe(tokenHash(token));
    expect(await count("SELECT count(*)::int AS n FROM portal_links WHERE token_hash = $1", [token])).toBe(0);
    const secret = token.split(".")[1];
    expect(await count("SELECT count(*)::int AS n FROM audit_events WHERE summary LIKE $1 OR after_redacted::text LIKE $1", [`%${secret}%`])).toBe(0);
    const r = await magic(token);
    expect(r.statusCode).toBe(200);
    const again = await magic(token);
    expect(again.statusCode).toBe(401);
    const c = r.cookies.find((x) => x.name === PORTAL_COOKIE)!;
    const internal = await t.app.inject({ method: "GET", url: "/api/v1/orders", headers: { cookie: `${PORTAL_COOKIE}=${c.value}` } });
    expect(internal.statusCode).toBe(401);
    const me = await t.app.inject({ method: "GET", url: "/api/v1/portal/me", headers: { cookie: `${PORTAL_COOKIE}=${c.value}` } });
    expect(me.json().data.customer.name).toBe("Công ty Bình Minh");
    expect(JSON.stringify(me.json())).not.toContain("binh@binhminh.demo");
  });

  it("không có phiên → 401; link hết hạn bị từ chối", async () => {
    expect((await t.app.inject({ method: "GET", url: "/api/v1/portal/orders" })).statusCode).toBe(401);
    const mi = await t.login("minhanh@taki.demo");
    const l = await mi.post("/api/v1/portal-links", { portal_user_id: "pu_binh" }, idem());
    expect(l.statusCode).toBe(201);
    expect(l.json().data.url).toContain("/portal/login?token=");
    const token = decodeURIComponent(String(l.json().data.path).split("token=")[1]);
    t.clock.advance(31);
    try {
      expect((await magic(token)).statusCode).toBe(401);
    } finally {
      t.clock.advance(-31);
    }
  });

  it("chỉ người phụ trách đơn hoặc quản trị cổng khách tạo được link; link thu hồi không dùng được", async () => {
    const tuan = await t.login("tuan@taki.demo");
    expect((await tuan.post("/api/v1/portal-links", { portal_user_id: "pu_binh" }, idem())).statusCode).toBe(404);
    const huy = await t.login("huy@taki.demo");
    const l = await huy.post("/api/v1/portal-links", { portal_user_id: "pu_binh" }, idem());
    expect(l.statusCode).toBe(201);
    expect((await huy.post(`/api/v1/portal-links/${l.json().data.id}/revoke`, {}, idem())).statusCode).toBe(200);
    expect((await magic(decodeURIComponent(String(l.json().data.path).split("token=")[1]))).statusCode).toBe(401);
  });
});

describe("AC34 Khách đổi ID trên portal", () => {
  let binh: Portal;
  beforeAll(async () => {
    binh = await portalLogin("binh@binhminh.demo");
  });

  it("M28: chỉ có DH-202; 80 triệu, đã trả 20 triệu; HD-202 v2 đang chờ khách ký; Đợt 1 còn 20 triệu", async () => {
    const r = await binh.get("/api/v1/portal/orders");
    expect(r.statusCode).toBe(200);
    const items = r.json().data.items as any[];
    expect(items.map((i) => i.code)).toEqual(["DH-202"]);
    expect(items[0].obligation).toBe("80000000");
    expect(items[0].paid).toBe("20000000");
    expect(items[0].contract.code).toBe("HD-202");
    expect(items[0].contract.version).toBe(2);
    expect(items[0].contract.label).toBe("Đang chờ khách ký");
    expect(items[0].next_group.label).toBe("Đợt 1");
    expect(items[0].next_group.remaining).toBe("20000000");
    expect(items[0].next_group.payment_request_id).toBe("pr_202_01");
    expect(JSON.stringify(r.json())).not.toMatch(/ord_204|DH-204|Đại Việt/);
  });

  it("đổi sang đơn khác → 404 giống hệt id không tồn tại", async () => {
    expect((await binh.get("/api/v1/portal/orders/ord_202")).statusCode).toBe(200);
    const none = await binh.get("/api/v1/portal/orders/ord_khong_ton_tai");
    const other = await binh.get("/api/v1/portal/orders/ord_204");
    const own201 = await binh.get("/api/v1/portal/orders/ord_201");
    const byCode = await binh.get("/api/v1/portal/orders/DH-204");
    expect(none.statusCode).toBe(404);
    for (const x of [other, own201, byCode]) expect(problemShape(x)).toEqual(problemShape(none));
    expect(problemShape(await binh.get("/api/v1/portal/payment-requests/pr_204_01"))).toEqual(problemShape(await binh.get("/api/v1/portal/payment-requests/pr_khong_co")));
    expect((await binh.get("/api/v1/portal/documents/doc_cv_204_v1/link")).statusCode).toBe(404);
    expect((await binh.get("/api/v1/portal/documents/doc_inv203_pdf/link")).statusCode).toBe(404);
    expect((await binh.post("/api/v1/portal/support", { order_id: "ord_204", subject: "Hỏi về đơn", body: "Cho tôi xem đơn này" }, idem())).statusCode).toBe(404);
  });

  it("M18: thông tin yêu cầu thu DEMO, khung QR không quét được", async () => {
    const r = await binh.get("/api/v1/portal/payment-requests/pr_202_01");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.order.code).toBe("DH-202");
    expect(d.group_label).toBe("Đợt 1");
    expect(d.group_remaining).toBe("20000000");
    expect(d.beneficiary).toBe("TAKI Demo");
    expect(d.reference).toBe("DEMO DH202 DOT1");
    expect(d.account.display).toBe("DEMO · không chuyển tiền");
    expect(d.qr.scannable).toBe(false);
    expect(d.confirmation.state).toBe("awaiting");
    expect(d.return_notice).toContain("không đủ xác nhận đã thu");
  });

  it("tài liệu hợp đồng cần xác thực tăng cường; link ký ngắn hạn gắn người dùng cổng", async () => {
    const o = (await binh.get("/api/v1/portal/orders/ord_202")).json().data;
    const doc = (o.documents as any[]).find((x) => x.kind === "contract_render");
    expect(doc.id).toBe("doc_cv_202_v2");
    const need = await binh.get(`/api/v1/portal/documents/${doc.id}/link`);
    expect(need.statusCode).toBe(401);
    expect(need.json().code).toBe("STEP_UP_REQUIRED");
    expect((await binh.post("/api/v1/portal/auth/step-up", { code: "000000" })).statusCode).toBe(401);
    expect((await binh.post("/api/v1/portal/auth/step-up", { code: "246810" })).statusCode).toBe(200);
    const l = await binh.get(`/api/v1/portal/documents/${doc.id}/link`);
    expect(l.statusCode).toBe(200);
    const dl = await binh.get(l.json().data.url);
    expect(dl.statusCode).toBe(200);
    expect(dl.body).toContain("MÔ PHỎNG");
    expect(dl.body).toContain("HD-202 v2");
    // Link của người khác / sửa chữ ký → từ chối
    expect((await binh.get(l.json().data.url.replace(/sig=[^&]+/, "sig=abc"))).statusCode).toBe(403);
  });

  it("thu hồi grant có hiệu lực ngay ở request tiếp theo", async () => {
    const viet = await portalLogin("viet@daiviet.demo");
    expect((await viet.get("/api/v1/portal/orders/ord_204")).statusCode).toBe(200);
    const tuan = await t.login("tuan@taki.demo");
    const r = await tuan.post("/api/v1/portal-grants/pg_viet_204_buyer/revoke", { reason: "Khách đổi đầu mối (kiểm thử)" }, idem());
    expect(r.statusCode).toBe(200);
    expect((await viet.get("/api/v1/portal/orders/ord_204")).statusCode).toBe(404);
    expect((await viet.get("/api/v1/portal/orders")).json().data.items).toEqual([]);
  });
});

describe("AC17 Khách bấm đã chuyển tiền", () => {
  it("chỉ tạo thông báo + khoản chờ kiểm tra + ngoại lệ chờ nguồn; không Receipt đã xác nhận; DEMO-A thu ròng không đổi; idempotent", async () => {
    const binh = await portalLogin("binh@binhminh.demo");
    const before = await t.db.tenantTx(T, (q) => loadBookTotals(q, { legalEntityIds: ["le_taki", "le_edu"], datasets: ["DEMO-A"], asOf: "2026-11-23" }));
    const confirmedBefore = await count("SELECT count(*)::int AS n FROM receipts WHERE status = 'confirmed'");
    const key = idem("pn");
    const r = await binh.post("/api/v1/portal/payment-requests/pr_202_01/notify-paid", { amount: "20000000", note: "Đã chuyển khoản đợt 1 sáng nay" }, key);
    expect(r.statusCode).toBe(201);
    const notice = r.json().data.notice;
    expect(notice.status).toBe("pending_verification");
    expect(r.json().data.message).toContain("CHƯA phải xác nhận đã thu");
    const pn = (await q1("SELECT receipt_id, portal_user_id, amount_claimed FROM payment_notices WHERE id = $1", [notice.id]))[0];
    expect(pn.portal_user_id).toBe("pu_binh");
    const rc = (await q1("SELECT status, source_kind, provider_transaction_id, amount, confirmed_at FROM receipts WHERE id = $1", [pn.receipt_id]))[0];
    expect(rc.status).toBe("pending_verification");
    expect(rc.source_kind).toBe("customer_notice");
    expect(rc.provider_transaction_id).toBeNull();
    expect(rc.confirmed_at).toBeNull();
    expect(await count("SELECT count(*)::int AS n FROM recon_exceptions WHERE receipt_id = $1 AND kind = 'pending_source' AND status = 'open'", [pn.receipt_id])).toBe(1);
    expect(await count("SELECT count(*)::int AS n FROM receipts WHERE status = 'confirmed'")).toBe(confirmedBefore);
    expect(await count("SELECT count(*)::int AS n FROM allocations WHERE receipt_id = $1", [pn.receipt_id])).toBe(0);
    expect((await q1("SELECT status FROM payment_requests WHERE id = 'pr_202_01'"))[0].status).toBe("active");
    const after = await t.db.tenantTx(T, (q) => loadBookTotals(q, { legalEntityIds: ["le_taki", "le_edu"], datasets: ["DEMO-A"], asOf: "2026-11-23" }));
    expect(after.totals.net_allocated).toBe(DEMO_A_EXPECTED.net_allocated);
    expect(after.totals.confirmed_receipts).toBe(before.totals.confirmed_receipts);
    expect(after.totals.receivable).toBe(before.totals.receivable);
    // Lặp cùng khoá → cùng kết quả, không thêm bản ghi; khác nội dung cùng khoá → 409
    const n0 = await count("SELECT count(*)::int AS n FROM payment_notices WHERE payment_request_id = 'pr_202_01'");
    const again = await binh.post("/api/v1/portal/payment-requests/pr_202_01/notify-paid", { amount: "20000000", note: "Đã chuyển khoản đợt 1 sáng nay" }, key);
    expect(again.statusCode).toBe(201);
    expect(again.json().data.notice.id).toBe(notice.id);
    expect(await count("SELECT count(*)::int AS n FROM payment_notices WHERE payment_request_id = 'pr_202_01'")).toBe(n0);
    expect((await binh.post("/api/v1/portal/payment-requests/pr_202_01/notify-paid", { amount: "10000000" }, key)).statusCode).toBe(409);
    // Trang thu hiển thị "chờ đối chiếu"
    expect((await binh.get("/api/v1/portal/payment-requests/pr_202_01")).json().data.confirmation.state).toBe("notice_pending");
  });

  it("ảnh chuyển khoản là bằng chứng không tin cậy; số tiền vượt yêu cầu bị từ chối; khách khác không báo được", async () => {
    const binh = await portalLogin("binh@binhminh.demo");
    const r = await binh.post("/api/v1/portal/payment-requests/pr_202_01/notify-paid", { amount: "5000000", screenshot: { file_name: "anh.png", mime: "image/png", content_base64: Buffer.from("anh-demo").toString("base64") } }, idem("pn"));
    expect(r.statusCode).toBe(201);
    const pn = (await q1("SELECT receipt_id, evidence_document_id FROM payment_notices WHERE id = $1", [r.json().data.notice.id]))[0];
    expect(pn.evidence_document_id).toBeTruthy();
    const ev = (await q1("SELECT source_kind, trusted FROM transaction_evidence WHERE receipt_id = $1", [pn.receipt_id]))[0];
    expect(ev.source_kind).toBe("customer_screenshot");
    expect(ev.trusted).toBe(false);
    expect((await binh.post("/api/v1/portal/payment-requests/pr_202_01/notify-paid", { amount: "90000000" }, idem("pn"))).statusCode).toBe(422);
    const hv = await portalLogin("hocvien@khach.demo");
    expect((await hv.post("/api/v1/portal/payment-requests/pr_202_01/notify-paid", { amount: "1000000" }, idem("pn"))).statusCode).toBe(404);
  });

  it("yêu cầu hỗ trợ gửi tới người phụ trách đơn", async () => {
    const binh = await portalLogin("binh@binhminh.demo");
    const r = await binh.post("/api/v1/portal/support", { order_id: "ord_202", subject: "Lịch khởi động", body: "Nhờ đầu mối xác nhận lại lịch khởi động 05/12." }, idem("sup"));
    expect(r.statusCode).toBe(201);
    const s = (await q1("SELECT assignee_member_id, status FROM support_requests WHERE id = $1", [r.json().data.id]))[0];
    expect(s.assignee_member_id).toBe("mem_minhanh");
    expect(await count("SELECT count(*)::int AS n FROM notifications WHERE member_id = 'mem_minhanh' AND kind = 'support_request'")).toBeGreaterThanOrEqual(1);
    const my = await t.login("my@taki.demo");
    expect(((await my.get("/api/v1/handoff/ord_202")).json().data.support_requests as any[]).some((x) => x.subject === "Lịch khởi động")).toBe(true);
  });
});
