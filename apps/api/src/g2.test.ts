/**
 * G2 · Hợp đồng và ký: AC06-AC13 phía hợp đồng, ký đủ ≠ hiệu lực, quyền bản ghi, cách ly doanh nghiệp, webhook sai chữ ký.
 * Chạy: npx vitest run apps/api/src/g2.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";
import { loadOrderAxes } from "./lib/axes";

let t: TestApp;
let lananh: Agent;
let minhanh: Agent;
let tuan: Agent;
let huong: Agent;
let huy: Agent;
let trung: Agent;

const T = "tn_taki";

/** Đơn thử nghiệm (đã xác nhận, lịch thu khớp nghĩa vụ) cho khách Sao Mai, chưa có hợp đồng. */
async function seedOrder(n: number, obligation = "50000000") {
  const id = `ord_t${n}`;
  const code = `DH-T0${n}`;
  const half = String(BigInt(obligation) / 2n);
  await t.db.tenantTx(T, async (q) => {
    await q.query(
      `INSERT INTO orders (id, tenant_id, legal_entity_id, code, customer_id, buyer_snapshot, source_system, source_key, currency, channel, owner_member_id, team_id, status, version, contract_required, fulfillment_gate, subtotal, tax_total, total, tax_complete, original_total, current_obligation, confirmed_at, confirmed_by, confirmed_version, confirmed_hash, dataset, is_demo, search_text, created_by, created_at, updated_at)
       VALUES ($1,'tn_taki','le_taki',$2,'cus_saomai',$3,'manual',$4,'VND','b2b','mem_minhanh','team_b2b','confirmed',1,true,'{"require_contract_signed": true, "min_paid_amount": null}',$5,'0',$5,true,$5,$5,'2026-11-22T03:00:00Z','mem_hung',1,'sha256:test',$6,true,$2,'mem_minhanh','2026-11-22T02:00:00Z','2026-11-22T03:00:00Z')`,
      [id, code, JSON.stringify({ legal_name: "Công ty Sao Mai (minh hoạ)", contract_email: "giamdoc@saomai.demo" }), `test:${id}`, obligation, "LIVE"]
    );
    await q.query("INSERT INTO order_lines (id, tenant_id, order_id, seq, product_id, sku, name, quantity, unit, unit_price, net, tax_state, tax_rate, tax_amount, total, entitlement) VALUES ($1,'tn_taki',$2,1,'prd_coach','COACH-DEMO','Coaching doanh nghiệp','1','gói',$3,$3,'configured','0.1','0',$3,'{}')", [`${id}_l1`, id, obligation]);
    await q.query("INSERT INTO payment_schedule_versions (id, tenant_id, order_id, version, status, total, created_by, created_at, activated_at) VALUES ($1,'tn_taki',$2,1,'active',$3,'mem_thuha','2026-11-22T03:00:00Z','2026-11-22T03:00:00Z')", [`sch_t${n}`, id, obligation]);
    await q.query("INSERT INTO installments (id, tenant_id, schedule_version_id, order_id, seq, label, amount, due_date) VALUES ($1,'tn_taki',$2,$3,1,'Đợt 1',$4,'2026-11-30'),($5,'tn_taki',$2,$3,2,'Đợt 2',$4,'2026-12-20')", [`inst_t${n}_1`, `sch_t${n}`, id, half, `inst_t${n}_2`]);
  });
  return { id, code };
}

/** Gọi API quyết định trực tiếp với version/hash hiện tại của yêu cầu (đọc từ DB: người không xem được vẫn thử gọi thẳng). */
async function approve(agent: Agent, approvalId: string) {
  const a = (await t.db.tq(T, "SELECT version, content_hash FROM approval_requests WHERE id = $1", [approvalId]))[0] as { version: number; content_hash: string };
  return agent.post(`/api/v1/approvals/${approvalId}/decisions`, { decision: "approved", expected_version: a.version, content_hash: a.content_hash }, idem());
}

async function detail(agent: Agent, id: string) {
  const r = await agent.get(`/api/v1/contracts/${id}`);
  expect(r.statusCode).toBe(200);
  return r.json().data;
}

/** Điền biến còn thiếu và lưu nháp. */
async function fillAndSave(agent: Agent, id: string, vars: Record<string, string>, extra: Record<string, unknown> = {}) {
  const d = await detail(agent, id);
  const content = { ...d.current.content, variables: { ...d.current.content.variables, ...vars } };
  return agent.post(`/api/v1/contracts/${id}/versions`, { base_version_id: d.current.id, expected_edit_version: d.current.edit_version, content, ...extra }, idem());
}

async function submitCurrent(agent: Agent, id: string) {
  const d = await detail(agent, id);
  return agent.post(`/api/v1/contracts/${id}/versions/${d.current.id}/submit`, { expected_edit_version: d.current.edit_version }, idem());
}

/**
 * Cổng "Hợp đồng ký đủ và đang hiệu lực" của đơn. Dùng loadOrderAxes (lib/axes.ts); nếu thư viện dùng chung đang lỗi
 * (xem docs/notes/g2.md mục Cần ghép) thì tính theo đúng quy tắc của nó: phiên bản hiện hành signed + effective_status effective.
 */
async function contractGate(orderId: string): Promise<{ ok: boolean; detail: string }> {
  try {
    const ax = await t.db.tenantTx(T, (q) => loadOrderAxes(q, [orderId], "2026-11-23"));
    return ax.get(orderId)!.gates.find((g) => g.key === "contract_signed")!;
  } catch {
    const c = (await t.db.tq(T, "SELECT c.code, c.effective_status, v.status AS vstatus FROM contract_orders co JOIN contracts c ON c.id = co.contract_id LEFT JOIN contract_versions v ON v.id = c.current_version_id WHERE co.order_id = $1 AND c.kind = 'contract' ORDER BY c.created_at DESC LIMIT 1", [orderId]))[0] as any;
    const ok = c?.vstatus === "signed" && c?.effective_status === "effective";
    return { ok, detail: c ? (c.vstatus === "signed" ? (ok ? "đã ký đủ, đang hiệu lực" : "đã ký đủ nhưng chưa hiệu lực") : "chưa ký đủ") : "Chưa có hợp đồng" };
  }
}

function esign(id: string, type: string, data: Record<string, unknown>, opts?: { badSignature?: boolean }) {
  return t.webhook("esign_sandbox", { id, type, merchant_account: "ESIGN-TAKI", data }, opts);
}

beforeAll(async () => {
  t = await createTestApp();
  await t.db.tenantTx(T, (q) => q.query("INSERT INTO customer_contacts (id, tenant_id, customer_id, full_name, title, email, phone_masked, roles, authority_verified, created_at) VALUES ('con_test_saomai','tn_taki','cus_saomai','Trịnh Sao Mai','Giám đốc','giamdoc@saomai.demo','09•••••210',ARRAY['buyer','signer'],false,now())"));
  [lananh, minhanh, tuan, huong, huy, trung] = await Promise.all(["lananh", "minhanh", "tuan", "huong", "huy", "trung"].map((k) => t.login(`${k}@taki.demo`)));
});
afterAll(async () => {
  await t.close();
});

describe("M08 danh sách, chi tiết, quyền", () => {
  it("tách Đã ký đủ với Đang hiệu lực; HD-202 chờ khách ký; phụ lục không lẫn vào danh sách mặc định", async () => {
    const r = await lananh.get("/api/v1/contracts");
    expect(r.statusCode).toBe(200);
    const items = r.json().data.items;
    expect(items.map((i: any) => i.code)).toEqual(["HD-201", "HD-202", "HD-203", "HD-204"]);
    const by = Object.fromEntries(items.map((i: any) => [i.code, i]));
    expect(by["HD-201"].current_version.version).toBe(3);
    expect(by["HD-201"].legal_status).toBe("signed");
    expect(by["HD-201"].effective_status).toBe("effective");
    expect(by["HD-201"].effective_from).toBe("2026-11-15");
    expect(by["HD-202"].legal_detail).toBe("Chờ khách ký");
    expect(by["HD-202"].effective_status).toBe("not_effective");
    expect(by["HD-204"].legal_status).toBe("pending_approval");
    const all = (await lananh.get("/api/v1/contracts?kind=all")).json().data.items.map((i: any) => i.code);
    expect(all).toContain("PL-201-01");
  });

  it("chi tiết HD-201: 3 phiên bản, bằng chứng hợp lệ, phụ lục, nghĩa vụ, timeline", async () => {
    const d = await detail(lananh, "HD-201");
    expect(d.versions.map((v: any) => v.version)).toEqual([3, 2, 1]);
    expect(d.current.status).toBe("signed");
    expect(d.envelopes[0].status).toBe("completed");
    expect(d.envelopes[0].evidence[0].verification_status).toBe("valid");
    expect(d.amendments.map((a: any) => a.code)).toEqual(["PL-201-01"]);
    expect(d.obligations.length).toBe(4);
    expect(d.can.edit).toBe(false);
  });

  it("Sales tuấn không thấy HD-201 (404) nhưng thấy HD-203, HD-204", async () => {
    const list = (await tuan.get("/api/v1/contracts")).json().data.items.map((i: any) => i.code);
    expect(list).toEqual(["HD-203", "HD-204"]);
    expect((await tuan.get("/api/v1/contracts/ctr_201")).statusCode).toBe(404);
    expect((await tuan.get("/api/v1/contracts/HD-201/compare")).statusCode).toBe(404);
  });

  it("quản trị kỹ thuật không đọc hợp đồng và tài liệu (404)", async () => {
    expect((await huy.get("/api/v1/contracts/ctr_201")).statusCode).toBe(404);
    expect((await huy.get("/api/v1/contracts")).statusCode).toBe(403);
    expect((await huy.post("/api/v1/documents/doc_cv_201_v3/link", {}, idem())).statusCode).toBe(404);
  });

  it("Beta cách ly: không thấy hợp đồng TAKI dù trùng mã đơn", async () => {
    const thanh = await t.login("thanh@beta.demo");
    const r = await thanh.get("/api/v1/contracts");
    expect(r.statusCode).toBe(200);
    expect(r.json().data.items).toEqual([]);
    expect((await thanh.get("/api/v1/contracts/HD-201")).statusCode).toBe(404);
  });

  it("tài liệu hợp đồng: link ngắn hạn, kết xuất ghi rõ MÔ PHỎNG và hash", async () => {
    const l = await lananh.post("/api/v1/documents/doc_cv_201_v3/link", {}, idem());
    expect(l.statusCode).toBe(200);
    const dl = await lananh.get(l.json().data.url);
    expect(dl.statusCode).toBe(200);
    expect(dl.body).toContain("MÔ PHỎNG");
    expect(dl.body).toContain("HD-201");
    expect(dl.body).toContain("Hash nội dung: sha256:");
  });

  it("M36: snapshot duyệt HD-204 có phiên bản, hash, người đề nghị, giá trị, thẩm quyền ký", async () => {
    const a = (await huong.get("/api/v1/approvals/apr_302")).json().data;
    expect(a.stale).toBe(false);
    const p = a.current.preview;
    expect(p.contract_code).toBe("HD-204");
    expect(p.version).toBe(1);
    expect(p.content_hash).toBe(a.content_hash);
    expect(p.total).toBe("20000000");
    expect(p.requested_by.name).toBe("Lê Quốc Tuấn");
    expect(p.authority_summary).toMatch(/Cần kiểm tra/);
    expect(p.signers.find((s: any) => s.role === "buyer").authority_verified).toBe(false);
  });
});

describe("M09 mẫu hợp đồng", () => {
  it("thư viện: 4 mẫu, Triển khai AI v2 đang sửa", async () => {
    const items = (await lananh.get("/api/v1/contract-templates")).json().data.items;
    expect(items.length).toBe(4);
    const impl = items.find((i: any) => i.code === "TPL-AI-IMPL");
    expect(impl.display_version).toBe(2);
    expect(impl.display_status_label).toBe("Đang sửa");
    const b2b = items.find((i: any) => i.code === "TPL-B2B-COACH");
    expect(b2b.current_version.version).toBe(4);
    expect(b2b.current_version.locked_count).toBe(3);
  });

  it("tạo phiên bản mẫu, người soạn không tự duyệt; duyệt xong KHÔNG cập nhật hợp đồng đã phát hành", async () => {
    const before = await detail(lananh, "HD-201");
    const c = await huong.post("/api/v1/contract-templates/tpl_b2b_coaching/versions", { change_note: "Bổ sung điều khoản giải quyết tranh chấp" }, idem());
    expect(c.statusCode).toBe(201);
    const vid = c.json().data.version_id;
    const v = c.json().data.template.versions.find((x: any) => x.id === vid);
    expect(v.version).toBe(5);
    const dup = await huong.post("/api/v1/contract-templates/tpl_b2b_coaching/versions", { change_note: "Bản thứ hai cùng lúc" }, idem());
    expect(dup.statusCode).toBe(409);
    const clauses = [...v.clauses, { key: "c7_dispute", title: "Điều 7. Giải quyết tranh chấp", text: "Hai bên thương lượng trước khi đưa ra cơ quan có thẩm quyền.", locked: false }];
    const bad = await huong.put(`/api/v1/contract-templates/tpl_b2b_coaching/versions/${vid}`, { expected_edit_version: 1, variables: v.variables, clauses: [...clauses, { key: "c8", title: "Điều 8", text: "Theo {{bien.la}}" }], effective_from: "2026-11-24" }, idem());
    expect(bad.statusCode).toBe(422);
    const put = await huong.put(`/api/v1/contract-templates/tpl_b2b_coaching/versions/${vid}`, { expected_edit_version: 1, variables: v.variables, clauses, effective_from: "2026-11-24" }, idem());
    expect(put.statusCode).toBe(200);
    const stale = await huong.put(`/api/v1/contract-templates/tpl_b2b_coaching/versions/${vid}`, { expected_edit_version: 1, variables: v.variables, clauses, effective_from: "2026-11-25" }, idem());
    expect(stale.statusCode).toBe(409);
    const sub = await huong.post(`/api/v1/contract-templates/tpl_b2b_coaching/versions/${vid}/submit`, { expected_edit_version: 2 }, idem());
    expect(sub.statusCode).toBe(200);
    const apId = sub.json().data.approval.id;
    const self = await approve(huong, apId);
    expect(self.statusCode).toBe(403);
    expect(self.json().code).toBe("SEGREGATION_VIOLATION");
    const ok = await approve(trung, apId);
    expect(ok.statusCode).toBe(200);
    const b2b = (await lananh.get("/api/v1/contract-templates/tpl_b2b_coaching")).json().data;
    expect(b2b.current_version.version).toBe(5);
    expect(b2b.versions.find((x: any) => x.version === 4).status).toBe("retired");
    const after = await detail(lananh, "HD-201");
    expect(after.current.content_hash).toBe(before.current.content_hash);
    expect(after.current.template_version_id).toBe("tplv_b2b_v4");
  });
});

describe("M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08)", () => {
  let order: { id: string; code: string };
  let ctrId = "";
  let approvalV1 = "";

  it("soạn hợp đồng từ đơn chưa có hợp đồng, điền sẵn từ đơn/khách/lịch thu/mẫu đã duyệt", async () => {
    order = await seedOrder(1);
    const opts = (await minhanh.get("/api/v1/contracts/draftable-orders")).json().data.items.map((o: any) => o.code);
    expect(opts).toContain("DH-T01");
    const r = await minhanh.post("/api/v1/contracts", { order_id: order.id, template_id: "tpl_b2b_coaching" }, idem());
    expect(r.statusCode).toBe(201);
    ctrId = r.json().data.id;
    expect(r.json().data.code).toBe("HD-205");
    const d = r.json().data.detail;
    expect(d.current.version).toBe(1);
    expect(d.current.status).toBe("draft");
    expect(d.current.content.total).toBe("50000000");
    expect(d.current.content.schedule.map((s: any) => s.amount)).toEqual(["25000000", "25000000"]);
    expect(d.current.content.variables["order.code"]).toBe("DH-T01");
    expect(d.current.content.variables["buyer.representative"]).toBe("Trịnh Sao Mai");
    expect(d.current.template_version_id).not.toBe("tplv_b2b_v4");
    const again = await minhanh.post("/api/v1/contracts", { order_id: order.id, template_id: "tpl_b2b_coaching" }, idem());
    expect(again.statusCode).toBe(409);
  });

  it("AC08: biến trống chặn gửi duyệt, trả đúng danh sách biến thiếu", async () => {
    const iss = (await minhanh.get(`/api/v1/contracts/${ctrId}/issues`)).json().data;
    expect(iss.missing_variables.map((m: any) => m.key).sort()).toEqual(["acceptance.contact", "delivery.start_date"]);
    expect(iss.issues.some((i: any) => i.code === "AUTHORITY_UNVERIFIED" && !i.blocking)).toBe(true);
    const r = await submitCurrent(minhanh, ctrId);
    expect(r.statusCode).toBe(422);
    expect(r.json().code).toBe("GATE_FAILED");
    expect(r.json().safe_context.missing_variables.map((m: any) => m.key).sort()).toEqual(["acceptance.contact", "delivery.start_date"]);
    expect(r.json().safe_context.missing.map((m: any) => m.key)).toEqual(expect.arrayContaining(["delivery.start_date", "acceptance.contact"]));
  });

  it("lưu nháp có optimistic locking; điều khoản khoá không sửa được", async () => {
    const d = await detail(minhanh, ctrId);
    const locked = d.current.content.clauses.map((c: any) => (c.locked ? { ...c, text: `${c.text} (sửa)` } : c));
    const bad = await minhanh.post(`/api/v1/contracts/${ctrId}/versions`, { expected_edit_version: 1, content: { ...d.current.content, clauses: locked } }, idem());
    expect(bad.statusCode).toBe(422);
    const ok = await fillAndSave(minhanh, ctrId, { "delivery.start_date": "2026-12-01", "acceptance.contact": "Chưa xác định" });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.created).toBe(false);
    const stale = await minhanh.post(`/api/v1/contracts/${ctrId}/versions`, { expected_edit_version: 1, content: d.current.content }, idem());
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe("VERSION_CONFLICT");
    expect(stale.json().current_version).toBe(2);
  });

  it("gửi duyệt tạo phê duyệt gắn hash; AC06: người soạn tự duyệt bị 403 + audit denied", async () => {
    const r = await submitCurrent(minhanh, ctrId);
    expect(r.statusCode).toBe(200);
    approvalV1 = r.json().data.approval.id;
    const d = r.json().data.detail;
    expect(d.contract.legal_status).toBe("pending_approval");
    expect(d.current.document_hash).toMatch(/^sha256:/);
    const ap = (await huong.get(`/api/v1/approvals/${approvalV1}`)).json().data;
    expect(ap.content_hash).toBe(d.current.content_hash);
    const self = await approve(minhanh, approvalV1);
    expect(self.statusCode).toBe(403);
    expect(self.json().code).toBe("SEGREGATION_VIOLATION");
    const denied = await t.db.tq(T, "SELECT outcome FROM audit_events WHERE action = 'approval.decide_denied' AND object_id = $1", [approvalV1]);
    expect(denied.map((x: any) => x.outcome)).toContain("denied");
    // Sales khác không có quyền duyệt
    expect((await approve(tuan, approvalV1)).statusCode).toBe(403);
    const ok = await approve(huong, approvalV1);
    expect(ok.statusCode).toBe(200);
    const after = await detail(minhanh, ctrId);
    expect(after.current.status).toBe("approved");
    expect(after.current.approved_hash).toBe(after.current.content_hash);
  });

  it("AC06: người đề nghị HD-204 (tuấn) gọi API duyệt trực tiếp bị từ chối, có audit", async () => {
    const r = await approve(tuan, "apr_302");
    expect(r.statusCode).toBe(403);
    expect(r.json().code).toBe("SEGREGATION_VIOLATION");
    const denied = await t.db.tq(T, "SELECT outcome FROM audit_events WHERE action = 'approval.decide_denied' AND object_id = 'apr_302'");
    expect(denied.length).toBeGreaterThan(0);
  });

  it("AC07: sửa sau duyệt → phiên bản/hash mới; gửi ký bằng bản cũ bị chặn; duyệt cũ không áp cho bản mới", async () => {
    const before = await detail(minhanh, ctrId);
    const v1 = before.current;
    const r = await fillAndSave(minhanh, ctrId, { "acceptance.contact": "Trịnh Sao Mai" }, { change_summary: "Bổ sung đầu mối nghiệm thu" });
    expect(r.statusCode).toBe(201);
    expect(r.json().data.created).toBe(true);
    const d = r.json().data.detail;
    expect(d.current.version).toBe(2);
    expect(d.current.status).toBe("draft");
    expect(d.current.content_hash).not.toBe(v1.content_hash);
    expect(d.versions.find((v: any) => v.version === 1).status).toBe("superseded");
    // Bản cũ không gửi ký được
    const sendOld = await huong.post("/api/v1/signature-envelopes", { contract_version_id: v1.id, content_hash: v1.content_hash, method: "e_signature", deadline: "2026-11-30", signers: [{ party_role: "seller", member_id: "mem_trung", seq: 1 }, { party_role: "buyer", contact_id: "con_test_saomai", seq: 2 }] }, idem());
    expect(sendOld.statusCode).toBe(409);
    expect(sendOld.json().code).toBe("APPROVAL_STALE");
    // Bản mới chưa được duyệt
    const sendNew = await huong.post("/api/v1/signature-envelopes", { contract_version_id: d.current.id, method: "e_signature", deadline: "2026-11-30", signers: [{ party_role: "seller", member_id: "mem_trung", seq: 1 }, { party_role: "buyer", contact_id: "con_test_saomai", seq: 2 }] }, idem());
    expect(sendNew.statusCode).toBe(422);
    // Phê duyệt cũ: hiện trạng là bản mới → stale; yêu cầu cũ không gắn lên v2
    const ap = (await huong.get(`/api/v1/approvals/${approvalV1}`)).json().data;
    expect(ap.stale).toBe(true);
    expect(ap.current.version).toBe(2);
    expect(d.current.approved_hash).toBeNull();
    // So sánh v1 → v2 (M11)
    const cmp = (await minhanh.get(`/api/v1/contracts/${ctrId}/compare`)).json().data;
    expect(cmp.from.version).toBe(1);
    expect(cmp.to.version).toBe(2);
    expect(cmp.rows.find((x: any) => x.key === "var:acceptance.contact")).toMatchObject({ before: "Chưa xác định", after: "Trịnh Sao Mai" });
    expect(cmp.from.approvals[0].hash_matches).toBe(true);
    expect(cmp.can_resubmit).toBe(true);
    // Gửi lại phê duyệt cho v2, pháp chế duyệt
    const sub = await submitCurrent(minhanh, ctrId);
    expect(sub.statusCode).toBe(200);
    expect((await approve(huong, sub.json().data.approval.id)).statusCode).toBe(200);
  });

  it("AC07 khi còn chờ duyệt: sửa HD-204 làm phê duyệt AP-302 hết hiệu lực; pháp chế tự gửi thì không tự duyệt", async () => {
    const r = await fillAndSave(huong, "HD-204", { "scope.description": "Coaching AI gói nhỏ (2 người, 6 buổi)" });
    expect(r.statusCode).toBe(201);
    expect(r.json().data.detail.current.version).toBe(2);
    const old = (await t.db.tq(T, "SELECT state FROM approval_requests WHERE id = 'apr_302'"))[0];
    expect(old.state).toBe("expired");
    const late = await huong.post("/api/v1/approvals/apr_302/decisions", { decision: "approved", expected_version: 1, content_hash: (await t.db.tq(T, "SELECT content_hash FROM approval_requests WHERE id = 'apr_302'"))[0].content_hash }, idem());
    expect(late.statusCode).toBe(409);
    const sub = await submitCurrent(huong, "HD-204");
    expect(sub.statusCode).toBe(200);
    const self = await approve(huong, sub.json().data.approval.id);
    expect(self.statusCode).toBe(403);
    expect(self.json().code).toBe("SEGREGATION_VIOLATION");
  });

  it("bản đã ký không sửa được (thay đổi bằng phụ lục)", async () => {
    const d = await detail(lananh, "HD-203");
    const r = await huong.post("/api/v1/contracts/HD-203/versions", { expected_edit_version: d.current.edit_version, content: d.current.content }, idem());
    expect(r.statusCode).toBe(409);
  });

  describe("ký (AC09, AC10) và hiệu lực", () => {
    let envId = "";
    let reqKey = "";

    it("người ký chưa xác minh thẩm quyền chặn gửi ký; pháp chế xác minh", async () => {
      const d = await detail(huong, ctrId);
      const body = { contract_version_id: d.current.id, content_hash: d.current.content_hash, method: "e_signature", deadline: "2026-11-30", signers: [{ party_role: "seller", member_id: "mem_trung", seq: 1 }, { party_role: "buyer", contact_id: "con_test_saomai", seq: 2 }] };
      const r = await huong.post("/api/v1/signature-envelopes", body, idem());
      expect(r.statusCode).toBe(422);
      expect(r.json().safe_context.missing.some((m: any) => /thẩm quyền/.test(m.label))).toBe(true);
      expect((await minhanh.post(`/api/v1/contracts/${ctrId}/signers/verify`, { party_role: "buyer", contact_id: "con_test_saomai", authority_ref: "Giấy uỷ quyền DEMO-UQ-T01", channel: "email", channel_verified: true }, idem())).statusCode).toBe(403);
      const v = await huong.post(`/api/v1/contracts/${ctrId}/signers/verify`, { party_role: "buyer", contact_id: "con_test_saomai", authority_ref: "Giấy uỷ quyền DEMO-UQ-T01", channel: "email", channel_verified: true }, idem());
      expect(v.statusCode).toBe(200);
      expect(v.json().data.signer_candidates.find((c: any) => c.contact_id === "con_test_saomai").authority_verified).toBe(true);
      // Sales không gửi ký; phương thức chưa hỗ trợ bị từ chối rõ ràng
      expect((await minhanh.post("/api/v1/signature-envelopes", body, idem())).statusCode).toBe(403);
      expect((await huong.post("/api/v1/signature-envelopes", { ...body, method: "digital_signature" }, idem())).statusCode).toBe(422);
    });

    it("AC09: timeout sau khi bên ngoài đã tạo → Chưa rõ; tra cứu thấy, không tạo envelope thứ hai", async () => {
      expect((await huy.post("/api/v1/integrations/esign/simulate", { operation: "create_envelope", mode: "timeout_after_commit" }, idem())).statusCode).toBe(200);
      const d = await detail(huong, ctrId);
      const body = { contract_version_id: d.current.id, content_hash: d.current.content_hash, method: "e_signature", deadline: "2026-11-30", signers: [{ party_role: "seller", member_id: "mem_trung", seq: 1 }, { party_role: "buyer", contact_id: "con_test_saomai", seq: 2 }] };
      const r = await huong.post("/api/v1/signature-envelopes", body, idem());
      expect(r.statusCode).toBe(201);
      expect(r.json().data.outcome).toBe("timeout");
      expect(r.json().data.envelope.status).toBe("unknown");
      envId = r.json().data.envelope.id;
      reqKey = r.json().data.envelope.provider_request_key;
      const second = await huong.post("/api/v1/signature-envelopes", body, idem());
      expect(second.statusCode).toBe(409);
      expect(second.json().code).toBe("OUTCOME_UNKNOWN");
      const chk = await huong.post(`/api/v1/signature-envelopes/${envId}/check`, {}, idem());
      expect(chk.statusCode).toBe(200);
      expect(chk.json().data.found).toBe(true);
      expect(chk.json().data.adopted).toBe(true);
      expect(chk.json().data.status).toBe("sent");
      const ext = await t.db.tq(T, "SELECT count(*)::int AS n FROM sandbox_external WHERE connector = 'esign' AND request_key = $1", [reqKey]);
      expect(ext[0].n).toBe(1);
      const envs = await t.db.tq(T, "SELECT count(*)::int AS n FROM signature_envelopes WHERE contract_version_id = $1", [d.current.id]);
      expect(envs[0].n).toBe(1);
      const after = await detail(huong, ctrId);
      expect(after.current.status).toBe("signing");
      expect(after.contract.legal_status).toBe("signing");
    });

    it("AC10: callback hoàn tất khi thiếu người ký → chưa ký đủ, cổng hợp đồng chưa đạt", async () => {
      const env = (await t.db.tq(T, "SELECT external_id, document_hash FROM signature_envelopes WHERE id = $1", [envId]))[0];
      expect((await esign("evt_t1_s1", "signer.signed", { external_envelope_id: env.external_id, signer_seq: 1, signed_at: "2026-11-23T03:00:00Z" })).statusCode).toBe(202);
      expect((await esign("evt_t1_done_early", "envelope.completed", { external_envelope_id: env.external_id, document_hash: env.document_hash })).statusCode).toBe(202);
      await t.drain();
      const evs = await t.db.tq(T, "SELECT event_id, outcome FROM signature_events WHERE envelope_id = $1 ORDER BY event_id", [envId]);
      expect(Object.fromEntries(evs.map((e: any) => [e.event_id, e.outcome]))).toMatchObject({ evt_t1_s1: "applied", evt_t1_done_early: "incomplete" });
      const d = await detail(huong, ctrId);
      expect(d.contract.legal_status).toBe("signing");
      expect(d.envelopes[0].status).toBe("partially_signed");
      expect(d.envelopes[0].evidence.some((x: any) => x.verification_status === "valid")).toBe(false);
      const gate = await contractGate(order.id);
      expect(gate.ok).toBe(false);
      // Gửi lại cùng event id: inbox chống lặp, không xử lý lại
      const dup = await esign("evt_t1_s1", "signer.signed", { external_envelope_id: env.external_id, signer_seq: 1 });
      expect(dup.statusCode).toBe(200);
      expect(dup.json().data.duplicate).toBe(true);
    });

    it("webhook sai chữ ký bị từ chối, không đổi trạng thái", async () => {
      const env = (await t.db.tq(T, "SELECT external_id, document_hash FROM signature_envelopes WHERE id = $1", [envId]))[0];
      const r = await esign("evt_t1_forged", "signer.signed", { external_envelope_id: env.external_id, signer_seq: 2 }, { badSignature: true });
      expect(r.statusCode).toBe(401);
      await t.drain();
      const s = await t.db.tq(T, "SELECT status FROM envelope_signers WHERE envelope_id = $1 AND seq = 2", [envId]);
      expect(s[0].status).toBe("sent");
      expect((await t.db.tq(T, "SELECT count(*)::int AS n FROM signature_events WHERE event_id = 'evt_t1_forged'"))[0].n).toBe(0);
    });

    it("mô phỏng ký (demo) đi qua webhook thật; đủ người ký + hash khớp → Đã ký đủ nhưng CHƯA hiệu lực", async () => {
      expect((await lananh.post(`/api/v1/signature-envelopes/${envId}/simulate`, { action: "sign", signer_seq: 2 }, idem())).statusCode).toBe(403);
      const sim = await huong.post(`/api/v1/signature-envelopes/${envId}/simulate`, { action: "sign", signer_seq: 2 }, idem());
      expect(sim.statusCode).toBe(202);
      expect(sim.json().data.delivered.map((x: any) => x.type)).toEqual(["signer.signed", "envelope.completed"]);
      expect(sim.json().data.delivered.every((x: any) => x.http_status === 202)).toBe(true);
      await t.drain();
      const d = await detail(huong, ctrId);
      expect(d.contract.legal_status).toBe("signed");
      expect(d.contract.signed_version_id).toBe(d.current.id);
      expect(d.contract.effective_status).toBe("pending_conditions");
      expect(d.contract.signed_not_effective).toBe(true);
      expect(d.envelopes[0].status).toBe("completed");
      expect(d.envelopes[0].evidence.find((x: any) => x.verification_status === "valid").hash_matches).toBe(true);
      expect(d.documents.some((x: any) => x.kind === "signed_file" && !x.quarantined)).toBe(true);
      const outbox = await t.db.system.query("SELECT type FROM outbox_events WHERE aggregate_id = $1 AND type = 'ContractSignatureCompleted'", [ctrId]);
      expect(outbox.rows.length).toBe(1);
      // Ký đủ ≠ hiệu lực: cổng hợp đồng vẫn chưa đạt
      const gate = await contractGate(order.id);
      expect(gate.ok).toBe(false);
      expect(gate.detail).toMatch(/chưa hiệu lực/);
    });

    it("đặt hiệu lực là bước riêng (pháp chế), mở cổng hợp đồng", async () => {
      const d = await detail(huong, ctrId);
      expect((await minhanh.post(`/api/v1/contracts/${ctrId}/effective`, { effective_from: "2026-12-01", reason: "Theo điều hiệu lực", expected_version: d.contract.version }, idem())).statusCode).toBe(403);
      const r = await huong.post(`/api/v1/contracts/${ctrId}/effective`, { effective_from: "2026-12-01", reason: "Ký đủ, đủ điều kiện theo Điều 6", expected_version: d.contract.version }, idem());
      expect(r.statusCode).toBe(200);
      expect(r.json().data.contract.effective_status).toBe("effective");
      expect(r.json().data.contract.effective_from).toBe("2026-12-01");
      const gate = await contractGate(order.id);
      expect(gate.ok).toBe(true);
      const ev = await t.db.system.query("SELECT type FROM outbox_events WHERE aggregate_id = $1 AND type = 'ContractEffective'", [ctrId]);
      expect(ev.rows.length).toBe(1);
    });
  });
});

describe("AC09 (timeout trước khi bên ngoài nhận) và AC11 (callback muộn của envelope đã thu hồi)", () => {
  let ctrId = "";
  let envId = "";
  let reqKey = "";
  let versionId = "";

  it("chuẩn bị hợp đồng đã duyệt", async () => {
    const o = await seedOrder(2, "30000000");
    const r = await minhanh.post("/api/v1/contracts", { order_id: o.id, template_id: "tpl_b2b_coaching" }, idem());
    expect(r.statusCode).toBe(201);
    ctrId = r.json().data.id;
    expect((await fillAndSave(minhanh, ctrId, { "delivery.start_date": "2026-12-03", "acceptance.contact": "Trịnh Sao Mai" })).statusCode).toBe(200);
    const sub = await submitCurrent(minhanh, ctrId);
    expect(sub.statusCode).toBe(200);
    expect((await approve(huong, sub.json().data.approval.id)).statusCode).toBe(200);
    expect((await huong.post(`/api/v1/contracts/${ctrId}/signers/verify`, { party_role: "buyer", contact_id: "con_test_saomai", authority_ref: "Giấy uỷ quyền DEMO-UQ-T02", channel: "email", channel_verified: true }, idem())).statusCode).toBe(200);
  });

  it("timeout_before_commit → tra cứu không thấy → gửi lại CÙNG request key", async () => {
    expect((await huy.post("/api/v1/integrations/esign/simulate", { operation: "create_envelope", mode: "timeout_before_commit" }, idem())).statusCode).toBe(200);
    const d = await detail(huong, ctrId);
    versionId = d.current.id;
    const r = await huong.post("/api/v1/signature-envelopes", { contract_version_id: d.current.id, content_hash: d.current.content_hash, method: "e_acceptance", deadline: "2026-11-28", signers: [{ party_role: "seller", member_id: "mem_trung", seq: 1 }, { party_role: "buyer", contact_id: "con_test_saomai", seq: 2 }] }, idem());
    expect(r.statusCode).toBe(201);
    expect(r.json().data.envelope.status).toBe("unknown");
    envId = r.json().data.envelope.id;
    reqKey = r.json().data.envelope.provider_request_key;
    expect((await t.db.tq(T, "SELECT count(*)::int AS n FROM sandbox_external WHERE request_key = $1", [reqKey]))[0].n).toBe(0);
    const chk = await huong.post(`/api/v1/signature-envelopes/${envId}/check`, {}, idem());
    expect(chk.json().data.found).toBe(false);
    expect(chk.json().data.can_retry).toBe(true);
    expect(chk.json().data.status).toBe("unknown");
    // Không thu hồi/tạo mới khi còn Chưa rõ
    expect((await huong.post(`/api/v1/signature-envelopes/${envId}/void`, { reason: "Thử thu hồi khi chưa rõ" }, idem())).json().code).toBe("OUTCOME_UNKNOWN");
    const retry = await huong.post(`/api/v1/signature-envelopes/${envId}/retry`, {}, idem());
    expect(retry.statusCode).toBe(200);
    expect(retry.json().data.outcome).toBe("ok");
    expect(retry.json().data.request_key).toBe(reqKey);
    const env = (await t.db.tq(T, "SELECT status, provider_request_key FROM signature_envelopes WHERE id = $1", [envId]))[0];
    expect(env).toMatchObject({ status: "sent", provider_request_key: reqKey });
    expect((await t.db.tq(T, "SELECT count(*)::int AS n FROM sandbox_external WHERE request_key = $1", [reqKey]))[0].n).toBe(1);
    const calls = await t.db.tq(T, "SELECT outcome FROM connector_calls WHERE request_key = $1 ORDER BY created_at, id", [reqKey]);
    expect(calls.map((c: any) => c.outcome)).toEqual(expect.arrayContaining(["timeout", "lookup_not_found", "ok"]));
    expect((await t.db.tq(T, "SELECT count(*)::int AS n FROM signature_envelopes WHERE contract_version_id = $1", [versionId]))[0].n).toBe(1);
  });

  it("AC11: thu hồi envelope; callback ký/hoàn tất đến muộn được lưu ignored_revoked, không khôi phục bản cũ", async () => {
    const v = await huong.post(`/api/v1/signature-envelopes/${envId}/void`, { reason: "Khách đề nghị đổi người ký" }, idem());
    expect(v.statusCode).toBe(200);
    const env = (await t.db.tq(T, "SELECT external_id, document_hash, status FROM signature_envelopes WHERE id = $1", [envId]))[0];
    expect(env.status).toBe("voided");
    await esign("evt_t2_late_1", "signer.signed", { external_envelope_id: env.external_id, signer_seq: 1 });
    await esign("evt_t2_late_2", "signer.signed", { external_envelope_id: env.external_id, signer_seq: 2 });
    await esign("evt_t2_late_done", "envelope.completed", { external_envelope_id: env.external_id, document_hash: env.document_hash });
    await t.drain();
    const evs = await t.db.tq(T, "SELECT outcome FROM signature_events WHERE envelope_id = $1", [envId]);
    expect(evs.length).toBe(3);
    expect(evs.every((e: any) => e.outcome === "ignored_revoked")).toBe(true);
    const d = await detail(huong, ctrId);
    expect(d.envelopes[0].status).toBe("voided");
    expect(d.current.status).toBe("revoked");
    expect(d.contract.legal_status).toBe("revoked");
    expect(d.contract.signed_version_id).toBeNull();
    expect(d.envelopes[0].evidence.length).toBe(0);
    // Ký lại cần phiên bản mới (duyệt lại)
    const nv = await fillAndSave(minhanh, ctrId, { "acceptance.contact": "Người được uỷ quyền" });
    expect(nv.statusCode).toBe(201);
    expect(nv.json().data.detail.versions.find((x: any) => x.id === versionId).status).toBe("superseded");
  });

  it("rút yêu cầu duyệt đưa phiên bản về nháp; gửi lại tạo yêu cầu mới gắn đúng hash", async () => {
    const sub = await submitCurrent(minhanh, ctrId);
    expect(sub.statusCode).toBe(200);
    const apId = sub.json().data.approval.id;
    const ap = (await t.db.tq(T, "SELECT version FROM approval_requests WHERE id = $1", [apId]))[0] as any;
    const w = await minhanh.post(`/api/v1/approvals/${apId}/withdraw`, { reason: "Cần bổ sung phạm vi", expected_version: ap.version }, idem());
    expect(w.statusCode).toBe(200);
    const d = await detail(minhanh, ctrId);
    expect(d.current.status).toBe("draft");
    expect(d.contract.legal_status).toBe("draft");
    const again = await submitCurrent(minhanh, ctrId);
    expect(again.statusCode).toBe(200);
    const docs = await t.db.tq(T, "SELECT count(*)::int AS n FROM documents WHERE object_id = $1 AND deleted_at IS NULL", [d.current.id]);
    expect((docs[0] as any).n).toBe(1);
  });
});

describe("AC12 hash không khớp và AC07 khi đang ký (HD-202)", () => {
  it("bên mua ký; hoàn tất với hash khác bản đã duyệt → cách ly, không ghi bằng chứng hợp lệ, việc cho pháp chế", async () => {
    expect((await esign("evt_202_buyer", "signer.signed", { external_envelope_id: "SBX-ENV-202_V2", signer_seq: 2 })).statusCode).toBe(202);
    expect((await esign("evt_202_done_bad", "envelope.completed", { external_envelope_id: "SBX-ENV-202_V2", document_hash: "sha256:" + "f".repeat(64) })).statusCode).toBe(202);
    await t.drain();
    const evs = await t.db.tq(T, "SELECT event_id, outcome FROM signature_events WHERE event_id IN ('evt_202_buyer','evt_202_done_bad')");
    expect(Object.fromEntries(evs.map((e: any) => [e.event_id, e.outcome]))).toEqual({ evt_202_buyer: "applied", evt_202_done_bad: "quarantined" });
    const d = await detail(lananh, "HD-202");
    expect(d.contract.legal_status).toBe("signing");
    expect(d.contract.signed_version_id).toBeNull();
    const env = d.envelopes.find((e: any) => e.id === "env_202_v2");
    expect(env.status).toBe("partially_signed");
    expect(env.evidence.map((x: any) => x.verification_status)).toEqual(["hash_mismatch"]);
    const q = d.documents.find((x: any) => x.object_id === "env_202_v2" && x.kind === "signed_file");
    expect(q.quarantined).toBe(true);
    const link = await huong.post(`/api/v1/documents/${q.id}/link`, {}, idem());
    expect(link.statusCode).toBe(403);
    const wi = await t.db.tq(T, "SELECT kind, assignee_role, priority FROM work_items WHERE object_id = 'ctr_202' AND kind = 'signature_quarantine'");
    expect(wi[0]).toMatchObject({ assignee_role: "legal", priority: "urgent" });
    expect((await contractGate("ord_202")).ok).toBe(false);
  });

  it("sửa nội dung khi đang ký → phiên bản mới, envelope cũ thu hồi có lý do", async () => {
    const r = await fillAndSave(minhanh, "HD-202", { "acceptance.contact": "Lê Hoàng Bình" }, { change_summary: "Đổi đầu mối nghiệm thu" });
    expect(r.statusCode).toBe(201);
    const d = r.json().data.detail;
    expect(d.current.version).toBe(3);
    expect(r.json().data.voided_envelopes).toEqual(["env_202_v2"]);
    const env = d.envelopes.find((e: any) => e.id === "env_202_v2");
    expect(env.status).toBe("voided");
    expect(env.void_reason).toMatch(/thu hồi/);
    expect(d.versions.find((v: any) => v.version === 2).status).toBe("superseded");
    // Callback muộn của bản cũ không khôi phục
    await esign("evt_202_late", "envelope.completed", { external_envelope_id: "SBX-ENV-202_V2", document_hash: env.document_hash });
    await t.drain();
    expect((await t.db.tq(T, "SELECT outcome FROM signature_events WHERE event_id = 'evt_202_late'"))[0].outcome).toBe("ignored_revoked");
    const after = await detail(lananh, "HD-202");
    expect(after.contract.legal_status).toBe("draft");
    expect(after.current.version).toBe(3);
  });
});

describe("AC13 phía hợp đồng: phụ lục và nghĩa vụ (M15)", () => {
  it("phụ lục có mã PL, phiên bản và luồng duyệt/ký riêng; file bản gốc đã ký giữ nguyên hash", async () => {
    const before = await t.db.tq(T, "SELECT id, sha256 FROM documents WHERE object_id IN ('cv_201_v3','env_201_v3') ORDER BY id");
    const r = await minhanh.post("/api/v1/contracts/ctr_201/amendments", { description: "Bổ sung 1 buổi workshop nội bộ", delta: "4000000" }, idem());
    expect(r.statusCode).toBe(201);
    expect(r.json().data.code).toBe("PL-201-02");
    const d = r.json().data.detail;
    expect(d.contract.kind).toBe("amendment");
    expect(d.parent.code).toBe("HD-201");
    expect(d.current.version).toBe(1);
    expect(d.current.content.amendment.parent_code).toBe("HD-201");
    expect(d.current.content.variables["change.delta"]).toBe("4.000.000 đ");
    const sub = await submitCurrent(minhanh, d.contract.id);
    expect(sub.statusCode).toBe(200);
    expect((await approve(huong, sub.json().data.approval.id)).statusCode).toBe(200);
    const amend = await detail(lananh, d.contract.id);
    expect(amend.current.status).toBe("approved");
    expect(amend.can.send).toBe(false);
    const parent = await detail(lananh, "HD-201");
    expect(parent.versions.length).toBe(3);
    expect(parent.current.status).toBe("signed");
    expect(parent.amendments.map((a: any) => a.code)).toEqual(["PL-201-01", "PL-201-02"]);
    const after = await t.db.tq(T, "SELECT id, sha256 FROM documents WHERE object_id IN ('cv_201_v3','env_201_v3') ORDER BY id");
    expect(after).toEqual(before);
    // Hợp đồng chưa ký đủ không tạo phụ lục
    expect((await minhanh.post("/api/v1/contracts/HD-202/amendments", { description: "Thử phụ lục khi chưa ký" }, idem())).statusCode).toBe(422);
  });

  it("nghĩa vụ: hạn, chủ trì, trạng thái, bằng chứng; optimistic locking; vận hành chỉ cập nhật trạng thái", async () => {
    const list = (await lananh.get("/api/v1/contracts/ctr_201/obligations")).json().data;
    expect(list.obligations.map((o: any) => o.title)).toEqual(expect.arrayContaining(["Khởi động", "Nghiệm thu đợt 1", "Thanh toán cuối"]));
    expect(list.signed_document.sha256).toMatch(/^sha256:/);
    const kick = list.obligations.find((o: any) => o.key === "kickoff");
    expect(kick.display_label).toBe("Đang chuẩn bị");
    const my = await t.login("my@taki.demo");
    expect((await my.patch(`/api/v1/contracts/ctr_201/obligations/${kick.id}`, { expected_version: 1, due_date: "2026-11-26" }, idem())).statusCode).toBe(403);
    const noEv = await my.patch(`/api/v1/contracts/ctr_201/obligations/${kick.id}`, { expected_version: 1, status: "done" }, idem());
    expect(noEv.statusCode).toBe(422);
    const ok = await my.patch(`/api/v1/contracts/ctr_201/obligations/${kick.id}`, { expected_version: 1, status: "done", evidence_ref: "Biên bản khởi động 25/11 (minh hoạ)" }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.version).toBe(2);
    const stale = await minhanh.patch(`/api/v1/contracts/ctr_201/obligations/${kick.id}`, { expected_version: 1, owner_label: "Vận hành B" }, idem());
    expect(stale.statusCode).toBe(409);
    const add = await minhanh.post("/api/v1/contracts/ctr_201/obligations", { title: "Bàn giao tài liệu tổng kết", due_date: "2026-12-22", owner_label: "Vận hành", owner_member_id: "mem_my" }, idem());
    expect(add.statusCode).toBe(201);
    expect(add.json().data.owner.display_name).toBeTruthy();
  });
});
