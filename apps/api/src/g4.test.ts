/**
 * Test nhóm G4: SOP, lượt chạy, đọc bắt buộc và đào tạo.
 * AC23 SOP thiếu nhánh kết thúc bị chặn (chỉ rõ bước/nhánh) · AC24 lượt chạy ghim phiên bản, chuyển version cần đề xuất + duyệt + audit riêng ·
 * AC25 việc Workspace không trùng sau timeout (tra cứu external_ref trước) · AC26 thiếu bằng chứng chặn hoàn tất ·
 * AC27 ngoại lệ chỉ áp một lượt chạy · AC28 mở ≠ xác nhận ≠ đạt · AC29 thay đổi trọng yếu tạo đợt đọc mới, giữ lịch sử v1.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestApp, idem, type TestApp } from "./testkit";
import { switchPointer } from "./lib/serving";
import { assertSopSubmittable } from "./routes/modules/g4-sops";

const T = "tn_taki";

// G4_ISOLATE=1: chỉ nạp route lõi + G4 (khi module nhóm khác đang dở làm hỏng khởi động server). Mặc định chạy đủ mọi module.
const { stub } = vi.hoisted(() => ({ stub: async (orig: () => Promise<unknown>) => (process.env.G4_ISOLATE === "1" ? { register: async () => undefined } : orig()) }));
vi.mock("./routes/modules/g1", async (o) => stub(o));
vi.mock("./routes/modules/g2", async (o) => stub(o));
vi.mock("./routes/modules/g3", async (o) => stub(o));
vi.mock("./routes/modules/g5", async (o) => stub(o));
vi.mock("./routes/modules/g6", async (o) => stub(o));

async function publishKb002V2(t: TestApp) {
  // Dựng phát hành SOP v2: duyệt APR-001 (bản v2) + đổi con trỏ hiện hành nguyên tử, rồi chạy outbox/consumer
  await t.db.tenantTx(T, async (q) => {
    await q.query("UPDATE document_versions SET content_state = 'approved', approved_at = $1 WHERE id = 'ver_kb002_v2'", [t.clock.nowIso()]);
    await q.query("UPDATE approvals SET state = 'approved', decided_by = 'mem_hung', decided_at = $1, decision_reason = 'Duyệt trong test' WHERE id = 'apr_kb002_v2'", [t.clock.nowIso()]);
    await q.query("INSERT INTO releases (id, tenant_id, code, document_id, version_id, effective_from, state, approval_id, released_by, released_at) VALUES ('rel_kb002_v2_t', $1, 'REL-G4T', 'doc_kb002', 'ver_kb002_v2', $2, 'scheduled', 'apr_kb002_v2', 'mem_hung', $2)", [T, t.clock.nowIso()]);
    await switchPointer(q, { tenantId: T, documentId: "doc_kb002", versionId: "ver_kb002_v2", releaseId: "rel_kb002_v2_t", at: t.clock.nowIso(), actor: "mem_hung", correlationId: "trc_g4_publish" });
  });
  await t.drain();
}

describe("G4 · SOP thư viện, thiết kế, chạy thử", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });

  it("M18: Sales chỉ thấy SOP hiện hành đọc được; không thấy SOP Nhân sự (Hạn chế) hay bản v2 chờ duyệt", async () => {
    const ma = await t.login("minhanh@taki.demo");
    const r = await ma.get("/api/v1/sops");
    expect(r.statusCode).toBe(200);
    const codes = r.json().data.items.map((i: any) => `${i.code}/${i.version_label}`);
    expect(codes).toEqual(["SOP-SALES-01/v1"]);
    expect(r.body).not.toContain("onboarding");
    expect((await ma.get("/api/v1/sops/sop_hr01_v1")).statusCode).toBe(404);
    expect((await ma.get("/api/v1/sops/sop_sales01_v2")).statusCode).toBe(404);
    const la = await t.login("lananh@taki.demo");
    const all = (await la.get("/api/v1/sops")).json().data.items;
    expect(all.map((i: any) => `${i.code}/${i.version_label}:${i.state}`)).toEqual(["SOP-HR-01/v1:current", "SOP-SALES-01/v1:current", "SOP-SALES-01/v2:in_review"]);
    const v1 = all.find((i: any) => i.id === "sop_sales01_v1");
    expect(v1.trigger).toBe("LeadAssigned");
    expect(v1.roles.map((x: any) => x.label)).toContain("Người nhận việc");
  });

  it("M19: SLA là tham chiếu policy (không số phút); bản hiện hành/chờ duyệt bất biến; schema không nhận số phút viết cứng", async () => {
    const la = await t.login("lananh@taki.demo");
    const d = (await la.get("/api/v1/sops/sop_sales01_v2")).json().data;
    expect(d.sop.sla.label).toBe("Theo policy CRM");
    expect(d.sop.sla.minutes).toBeNull();
    expect(d.editable.ok).toBe(false);
    const put = await la.put("/api/v1/sops/sop_sales01_v1/definition", { expected_version: 1, definition: d.sop.definition }, idem());
    expect(put.statusCode).toBe(409);
    const created = await la.post("/api/v1/sops", { template: "basic", code: "SOP-TEST-SLA", title: "SOP thử SLA", purpose: "Kiểm tra không viết cứng số phút", scope_label: "Đội Sales", space_id: "sp_sales" }, idem());
    expect(created.statusCode).toBe(201);
    const id = created.json().data.id;
    const cur = (await la.get(`/api/v1/sops/${id}`)).json().data;
    const def = { ...cur.sop.definition, steps: cur.sop.definition.steps.map((s: any, i: number) => (i === 0 ? { ...s, sla_minutes: 15 } : s)) };
    const bad = await la.put(`/api/v1/sops/${id}/definition`, { expected_version: cur.sop.version, definition: def }, idem());
    expect(bad.statusCode).toBe(422);
  });

  it("AC23: SOP có điều kiện nhưng thiếu kết thúc nhánh → kiểm tra/gửi duyệt bị chặn SOP_GRAPH_INVALID, chỉ rõ bước và nhánh", async () => {
    const la = await t.login("lananh@taki.demo");
    const created = await la.post("/api/v1/sops", { template: "copy", from_sop_id: "sop_sales01_v1", code: "SOP-TEST-AC23", title: "SOP thử thiếu nhánh", purpose: "Kiểm tra chặn nhánh không kết thúc", scope_label: "Đội Sales", space_id: "sp_sales" }, idem());
    expect(created.statusCode).toBe(201);
    const { id, version_id } = created.json().data;
    const cur = (await la.get(`/api/v1/sops/${id}`)).json().data;
    expect(cur.sop.state).toBe("draft");
    expect(cur.editable.ok).toBe(true);
    const def = {
      trigger: "LeadAssigned",
      input_required: ["lead_id"],
      sla_policy_ref: "CRM.assignment-policy.current-at-run-start",
      start: "receive",
      steps: [
        { id: "receive", title: "01 · Nhận lead", role: "assigned_sales", next: "check", evidence: ["crm_assignment_ref"] },
        { id: "check", title: "02 · Kiểm tra dữ liệu", role: "assigned_sales", branches: [{ condition: "contact_data_complete", next: "done", label: "Đủ" }, { condition: "otherwise", next: "fix", label: "Chưa đủ" }], evidence: ["validation_result"] },
        { id: "fix", title: "Tạo việc bổ sung", role: "assigned_sales", evidence: ["workspace_task_ref"] },
        { id: "done", title: "03 · Hoàn tất", role: "assigned_sales", terminal: true, outcome: "completed", evidence: ["crm_activity_ref"] }
      ]
    };
    const save = await la.put(`/api/v1/sops/${id}/definition`, { expected_version: cur.sop.version, definition: def }, idem());
    expect(save.statusCode).toBe(200);
    // Lưu lại bằng phiên bản cũ → xung đột, không ghi đè mù
    expect((await la.put(`/api/v1/sops/${id}/definition`, { expected_version: cur.sop.version, definition: def }, idem())).statusCode).toBe(409);
    const check = await la.post(`/api/v1/sops/${id}/validate`, {}, idem());
    expect(check.statusCode).toBe(200);
    expect(check.json().data.valid).toBe(false);
    const dead = check.json().data.issues.find((i: any) => i.code === "dead_end");
    expect(dead.step_id).toBe("fix");
    expect(dead.via[0]).toMatchObject({ step_id: "check", branch: "otherwise", branch_label: "Chưa đủ" });
    const submit = await la.post(`/api/v1/sops/${id}/validate`, { for_submit: true }, idem());
    expect(submit.statusCode).toBe(422);
    expect(submit.json().code).toBe("SOP_GRAPH_INVALID");
    expect(submit.json().detail).toContain("Tạo việc bổ sung");
    expect(submit.json().detail).toContain("Chưa đủ");
    expect(submit.json().safe_context.issues.some((i: any) => i.step_id === "fix")).toBe(true);
    // Submit guard "sop" (chạy khi gửi duyệt phiên bản tài liệu) cũng chặn
    await expect(assertSopSubmittable((s, p) => t.db.tq(T, s, p), version_id)).rejects.toMatchObject({ code: "SOP_GRAPH_INVALID" });
    const vhash = (await t.db.tq(T, "SELECT content_hash FROM document_versions WHERE id = $1", [version_id]))[0].content_hash;
    if (process.env.G4_ISOLATE !== "1") {
      // Gửi duyệt thật qua route của G2 (POST /versions/:id/submit) bị chặn bởi guard, phiên bản vẫn là nháp
      const sub = await la.post(`/api/v1/versions/${version_id}/submit`, { content_hash: vhash, reviewers: ["mem_hung"] }, idem());
      expect(sub.statusCode).toBe(422);
      expect(sub.json().code).toBe("SOP_GRAPH_INVALID");
      expect((await t.db.tq(T, "SELECT content_state FROM document_versions WHERE id = $1", [version_id]))[0].content_state).toBe("draft");
    }
    // Sửa: nhánh bổ sung quay lại kiểm tra, có giới hạn lần và lối thoát → hợp lệ
    const v2 = (await la.get(`/api/v1/sops/${id}`)).json().data.sop.version;
    def.steps[2] = { id: "fix", title: "Tạo việc bổ sung", role: "assigned_sales", next: "check", max_attempts: 3, on_limit: "escalate", evidence: ["workspace_task_ref"] } as any;
    def.steps.push({ id: "escalate", title: "Chuyển trưởng nhóm", role: "sales_lead", terminal: true, outcome: "needs_human_resolution", evidence: ["escalation_ref"] } as any);
    expect((await la.put(`/api/v1/sops/${id}/definition`, { expected_version: v2, definition: def }, idem())).statusCode).toBe(200);
    const ok = await la.post(`/api/v1/sops/${id}/validate`, { for_submit: true }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.valid).toBe(true);
    await expect(assertSopSubmittable((s, p) => t.db.tq(T, s, p), version_id)).resolves.toBeUndefined();
    if (process.env.G4_ISOLATE !== "1") {
      const sub2 = await la.post(`/api/v1/versions/${version_id}/submit`, { content_hash: vhash, reviewers: ["mem_hung"] }, idem());
      expect(sub2.json().code ?? "OK").not.toBe("SOP_GRAPH_INVALID");
    }
  });

  it("M20: chạy thử theo điều kiện chọn, có giới hạn vòng lặp và ghi chú không đổi lead", async () => {
    const ma = await t.login("minhanh@taki.demo");
    const full = await ma.post("/api/v1/sops/sop_sales01_v1/dry-run", { conditions: { contact_data_complete: true } });
    expect(full.statusCode).toBe(200);
    expect(full.json().data.path.map((p: any) => p.step_id)).toEqual(["receive", "validate", "consult", "handoff"]);
    expect(full.json().data.note).toContain("không đổi lead");
    const loop = await ma.post("/api/v1/sops/sop_sales01_v1/dry-run", { conditions: { contact_data_complete: false } });
    expect(loop.json().data.ended_at).toBe("escalate");
    expect(loop.json().data.outcome).toBe("needs_human_resolution");
  });
});

describe("G4 · Lượt chạy, bằng chứng, Workspace, ngoại lệ", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });

  it("M22: RUN-001 ghim v1, bước tư vấn, việc Workspace mô phỏng, bằng chứng CRM chưa xác minh", async () => {
    const ma = await t.login("minhanh@taki.demo");
    const r = await ma.get("/api/v1/runs/run_001");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.pinned.code).toBe("SOP-SALES-01");
    expect(d.pinned.version_label).toBe("v1");
    expect(d.current.step_id).toBe("consult");
    expect(d.current.external_id).toBe("TASK-DEMO-01");
    expect(d.workspace.label).toBe("Chưa đồng bộ thật · mô phỏng");
    expect(d.current.missing_evidence.map((m: any) => m.key)).toEqual(["next_action", "due_at"]);
    expect(d.evidence_records.find((e: any) => e.ref === "ACT-DEMO-01").verified).toBe(false);
    // Bản v2 chờ duyệt không hiện cho nhân viên không có quyền xem bản chưa hiện hành
    expect(d.newer_versions).toEqual([]);
    expect(d.can.propose_migration.ok).toBe(false);
    const la = await t.login("lananh@taki.demo");
    const dl = (await la.get("/api/v1/runs/run_001")).json().data;
    expect(dl.newer_versions[0]).toMatchObject({ version_label: "v2", state: "in_review" });
    expect(dl.can.propose_migration.reason).toContain("chưa hiện hành");
    // Người ngoài Sales không thấy lượt chạy
    const thao = await t.login("thao@taki.demo");
    expect((await thao.get("/api/v1/runs/run_001")).statusCode).toBe(404);
    expect((await thao.get("/api/v1/runs")).json().data.items).toEqual([]);
  });

  it("AC26: checklist tích đủ nhưng thiếu bằng chứng → hoàn tất bị chặn EVIDENCE_INSUFFICIENT nêu thiếu gì, không tự đánh dấu thành công", async () => {
    const ma = await t.login("minhanh@taki.demo");
    const before = (await ma.get("/api/v1/runs/run_001")).json().data;
    const rev = before.current.revision;
    // Lưu nháp checklist ≠ hoàn thành bước
    const save = await ma.put("/api/v1/runs/run_001/steps/consult/checklist", { expected_revision: rev, checklist: { next_action_due: true } }, idem());
    expect(save.statusCode).toBe(200);
    expect(save.json().data.completed).toBe(false);
    expect(save.json().data.missing_checklist).toEqual([]);
    const rev2 = save.json().data.revision;
    const blocked = await ma.post("/api/v1/runs/run_001/steps/consult/complete", { expected_revision: rev2 }, idem());
    expect(blocked.statusCode).toBe(422);
    expect(blocked.json().code).toBe("EVIDENCE_INSUFFICIENT");
    expect(blocked.json().safe_context.missing.map((m: any) => m.key)).toEqual(["next_action", "due_at"]);
    expect(blocked.json().detail).toContain("Hạn bước tiếp");
    const se = await t.db.tq(T, "SELECT state, completed_at FROM step_executions WHERE run_id = 'run_001' AND step_id = 'consult'");
    expect(se[0]).toMatchObject({ state: "active", completed_at: null });
    const run = await t.db.tq(T, "SELECT state, current_step_id FROM process_runs WHERE id = 'run_001'");
    expect(run[0]).toMatchObject({ state: "running", current_step_id: "consult" });
    expect((await t.db.system.query("SELECT 1 FROM outbox_events WHERE type = 'StepCompleted' AND aggregate_id = 'run_001'")).rows.length).toBe(0);
    // Dữ liệu cũ (revision lệch) cũng chặn
    expect((await ma.post("/api/v1/runs/run_001/steps/consult/complete", { expected_revision: rev, evidence_refs: { next_action: "Gọi lại", due_at: "2026-11-26" } }, idem())).json().code).toBe("VERSION_CONFLICT");
    // Bổ sung đủ bằng chứng → hoàn tất, chuyển bàn giao (chờ người nhận), không đổi lead
    const ev = await ma.post("/api/v1/runs/run_001/steps/consult/evidence", { expected_revision: rev2, evidence_key: "next_action", ref: "Gửi tài liệu khoá học qua kênh đã đồng ý" }, idem());
    expect(ev.statusCode).toBe(201);
    const badDate = await ma.post("/api/v1/runs/run_001/steps/consult/complete", { expected_revision: ev.json().data.revision, evidence_refs: { due_at: "mai" } }, idem());
    expect(badDate.statusCode).toBe(422);
    const done = await ma.post("/api/v1/runs/run_001/steps/consult/complete", { expected_revision: ev.json().data.revision, evidence_refs: { due_at: "2026-11-26" } }, idem());
    expect(done.statusCode).toBe(200);
    expect(done.json().data).toMatchObject({ completed: true, next_step_id: "handoff", run_state: "waiting" });
    expect(done.json().data.note).toContain("không đổi lead");
    expect((await t.db.system.query("SELECT 1 FROM outbox_events WHERE type = 'StepCompleted' AND aggregate_id = 'run_001'")).rows.length).toBe(1);
  });

  it("Workspace TaskAccepted (webhook có chữ ký) ghi xác nhận người nhận; sự kiện cũ/trùng không lùi trạng thái", async () => {
    const r = await t.webhook("workspace", { id: "evt_g4_ws_1", type: "TaskAccepted", merchant_account: "WS-TAKI", data: { external_ref: "RUN-001:handoff:1", task_id: "TASK-WS-77", ack_ref: "ACK-DEMO-01" } });
    expect(r.statusCode).toBe(202);
    await t.drain();
    const se = await t.db.tq(T, "SELECT external_state, evidence FROM step_executions WHERE external_ref = 'RUN-001:handoff:1'");
    expect(se[0].external_state).toBe("accepted");
    expect(se[0].evidence.ack_ref).toBe("ACK-DEMO-01");
    const run = await t.db.tq(T, "SELECT state FROM process_runs WHERE id = 'run_001'");
    expect(run[0].state).toBe("running");
    await t.webhook("workspace", { id: "evt_g4_ws_2", type: "TaskAccepted", merchant_account: "WS-TAKI", data: { external_ref: "RUN-001:handoff:1", task_id: "TASK-WS-77" } });
    await t.drain();
    const inbox = await t.db.system.query<{ outcome: string }>("SELECT outcome FROM webhook_inbox WHERE event_id = 'evt_g4_ws_2'");
    expect(inbox.rows[0].outcome).toContain("ignored_stale");
  });

  it("AC25: tạo việc Workspace bị timeout → unknown; retry tra cứu external_ref trước, chỉ MỘT việc cho mỗi run/step", async () => {
    const ma = await t.login("minhanh@taki.demo");
    // Bước đã có việc → không tạo thêm
    const ex = await ma.get("/api/v1/runs/run_001");
    expect(ex.json().data.current.step_id).toBe("handoff");
    const st = await ma.post("/api/v1/sop-runs", { sop_definition_id: "sop_sales01_v1", trigger_ref: "LEAD-T-25" }, idem("run25"));
    expect(st.statusCode).toBe(201);
    const runId = st.json().data.id;
    const code = st.json().data.code;
    // Bên ngoài đã nhận nhưng mất phản hồi
    await t.db.tenantTx(T, (q) => q.query("UPDATE integrations SET simulate = '{\"create_task\":\"timeout_after_commit\"}' WHERE kind = 'workspace'"));
    t.clock.advance(1);
    const first = await ma.post(`/api/v1/runs/${runId}/steps/receive/workspace-task`, {}, idem());
    expect(first.statusCode).toBe(200);
    expect(first.json().data).toMatchObject({ outcome: "timeout", external_state: "unknown" });
    const s1 = await t.db.tq(T, "SELECT external_state, external_ref FROM step_executions WHERE run_id = $1 AND step_id = 'receive'", [runId]);
    expect(s1[0]).toMatchObject({ external_state: "unknown", external_ref: `${code}:receive:1` });
    t.clock.advance(1);
    const retry = await ma.post(`/api/v1/runs/${runId}/steps/receive/workspace-task`, {}, idem());
    expect(retry.json().data).toMatchObject({ outcome: "found_by_lookup", looked_up: true, created: false, external_state: "accepted" });
    const again = await ma.post(`/api/v1/runs/${runId}/steps/receive/workspace-task`, {}, idem());
    expect(again.json().data.outcome).toBe("existing");
    const tasks = await t.db.tq(T, "SELECT count(*)::int AS n FROM sandbox_external WHERE connector = 'workspace' AND request_key LIKE $1", [`${code}:receive:%`]);
    expect(tasks[0].n).toBe(1);
    const calls = await t.db.tq<{ operation: string; outcome: string }>(T, "SELECT operation, outcome FROM connector_calls WHERE request_key = $1 ORDER BY created_at, id", [`${code}:receive:1`]);
    expect(calls.map((c) => c.outcome)).toEqual(["timeout", "lookup_found"]);
    // Bên ngoài CHƯA nhận: tra cứu không thấy → tạo lại đúng mã tham chiếu cũ → vẫn một việc
    const st2 = await ma.post("/api/v1/sop-runs", { sop_definition_id: "sop_sales01_v1", trigger_ref: "LEAD-T-25B" }, idem("run25b"));
    const run2 = st2.json().data.id;
    await t.db.tenantTx(T, (q) => q.query("UPDATE integrations SET simulate = '{\"create_task\":\"timeout_before_commit\"}' WHERE kind = 'workspace'"));
    t.clock.advance(1);
    expect((await ma.post(`/api/v1/runs/${run2}/steps/receive/workspace-task`, {}, idem())).json().data.external_state).toBe("unknown");
    t.clock.advance(1);
    const r2 = await ma.post(`/api/v1/runs/${run2}/steps/receive/workspace-task`, {}, idem());
    expect(r2.json().data).toMatchObject({ outcome: "created", looked_up: true, created: true });
    const calls2 = await t.db.tq<{ outcome: string }>(T, "SELECT outcome FROM connector_calls WHERE request_key = $1 ORDER BY created_at, id", [`${st2.json().data.code}:receive:1`]);
    // Cùng một lần bấm: tra cứu (không thấy) rồi mới tạo với ĐÚNG mã tham chiếu cũ (looked_up = true ở trên)
    expect(calls2.map((c) => c.outcome).sort()).toEqual(["lookup_not_found", "ok", "timeout"]);
    const tasks2 = await t.db.tq(T, "SELECT count(*)::int AS n FROM sandbox_external WHERE request_key LIKE $1", [`${st2.json().data.code}:receive:%`]);
    expect(tasks2[0].n).toBe(1);
    // Cùng Idempotency-Key khi tạo lượt chạy → cùng lượt chạy
    const key = idem("same-run");
    const a = await ma.post("/api/v1/sop-runs", { sop_definition_id: "sop_sales01_v1", trigger_ref: "LEAD-T-25C" }, key);
    const b = await ma.post("/api/v1/sop-runs", { sop_definition_id: "sop_sales01_v1", trigger_ref: "LEAD-T-25C" }, key);
    expect(b.json().data.id).toBe(a.json().data.id);
    // Không chạy trên bản chưa hiện hành
    const la = await t.login("lananh@taki.demo");
    expect((await la.post("/api/v1/sop-runs", { sop_definition_id: "sop_sales01_v2", trigger_ref: "LEAD-T-X" }, idem())).statusCode).toBe(409);
  });

  it("CRM LeadAssigned (webhook) tạo lượt chạy ghim bản hiện hành; gửi lại không tạo trùng", async () => {
    const ev = { id: "evt_g4_crm_1", type: "LeadAssigned", merchant_account: "CRM-TAKI", data: { lead_id: "LEAD-G4-1", owner_id: "mem_tuan", assignment_version: 1 } };
    expect((await t.webhook("crm", ev)).statusCode).toBe(202);
    await t.drain();
    expect((await t.webhook("crm", { ...ev, id: "evt_g4_crm_2" })).statusCode).toBe(202);
    await t.drain();
    const runs = await t.db.tq(T, "SELECT code, owner_member_id, sop_definition_id, state, started_by FROM process_runs WHERE trigger_ref = 'LEAD-G4-1'");
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ owner_member_id: "mem_tuan", sop_definition_id: "sop_sales01_v1", started_by: "system:crm" });
    const inbox = await t.db.system.query<{ outcome: string }>("SELECT outcome FROM webhook_inbox WHERE event_id = 'evt_g4_crm_2'");
    expect(inbox.rows[0].outcome).toContain("duplicate_source");
    // Người được phân công không đọc được SOP → không tự chuyển, chờ trưởng nhóm
    await t.webhook("crm", { id: "evt_g4_crm_3", type: "LeadAssigned", merchant_account: "CRM-TAKI", data: { lead_id: "LEAD-G4-2", owner_id: "mem_thao", assignment_version: 1 } });
    await t.drain();
    const r2 = await t.db.tq(T, "SELECT r.owner_member_id, se.owner_member_id AS step_owner FROM process_runs r JOIN step_executions se ON se.run_id = r.id WHERE r.trigger_ref = 'LEAD-G4-2'");
    expect(r2[0]).toMatchObject({ owner_member_id: null, step_owner: "mem_hung" });
  });

  it("AC27: duyệt EX-001 chỉ áp RUN-001; không sửa định nghĩa SOP hay lượt chạy khác", async () => {
    const snapSop = await t.db.tq(T, "SELECT id, definition_hash, version, state, updated_at FROM sop_definitions ORDER BY id");
    const snapRuns = await t.db.tq(T, "SELECT id, sop_definition_id, pinned_definition_hash, revision, state, current_step_id FROM process_runs ORDER BY id");
    const snapEx = await t.db.tq(T, "SELECT id, status, version FROM sop_exceptions WHERE id <> 'ex_001' ORDER BY id");
    const ma = await t.login("minhanh@taki.demo");
    expect((await ma.post("/api/v1/sop-exceptions/ex_001/decide", { decision: "approve", reason: "Tự duyệt thử nghiệm", expected_version: 1 }, idem())).statusCode).toBe(403);
    const hung = await t.login("hung@taki.demo");
    const list = (await hung.get("/api/v1/sop-exceptions")).json().data.items;
    const ex = list.find((x: any) => x.code === "EX-001");
    expect(ex.can_decide.ok).toBe(true);
    expect(ex.scope_note).toContain("RUN-001");
    const r = await hung.post("/api/v1/sop-exceptions/ex_001/decide", { decision: "approve", reason: "Chỉ áp cho RUN-001 trong hạn", expected_version: 1 }, idem());
    expect(r.statusCode).toBe(200);
    expect(r.json().data.status).toBe("approved");
    expect(await t.db.tq(T, "SELECT id, definition_hash, version, state, updated_at FROM sop_definitions ORDER BY id")).toEqual(snapSop);
    expect(await t.db.tq(T, "SELECT id, sop_definition_id, pinned_definition_hash, revision, state, current_step_id FROM process_runs ORDER BY id")).toEqual(snapRuns);
    expect(await t.db.tq(T, "SELECT id, status, version FROM sop_exceptions WHERE id <> 'ex_001' ORDER BY id")).toEqual(snapEx);
    const audit = await t.db.tq(T, "SELECT action, object_id FROM audit_events WHERE object_type = 'sop_exception' AND object_id = 'ex_001'");
    expect(audit.map((a) => a.action)).toContain("sop_exception.approve");
    // Quyết định lại bị chặn
    expect((await hung.post("/api/v1/sop-exceptions/ex_001/decide", { decision: "reject", reason: "Đổi ý sau khi duyệt", expected_version: 2 }, idem())).json().code).toBe("ALREADY_DECIDED");
  });

  it("M23: đề xuất cải tiến về nháp SOP mới (không đổi bản hiện hành)", async () => {
    const la = await t.login("lananh@taki.demo");
    const r = await la.post("/api/v1/sop-improvements", { sop_code: "SOP-SALES-01", title: "Bổ sung kênh liên hệ thay thế", problem: "EX-001 cho thấy lead chỉ có số công ty", evidence: "EX-001", from_exception_id: "ex_001", create_draft: true }, idem());
    expect(r.statusCode).toBe(201);
    expect(r.json().data.status).toBe("accepted");
    expect(r.json().data.draft).toMatchObject({ version_label: "v3", created: true });
    const defs = await t.db.tq(T, "SELECT version_label, state FROM sop_definitions WHERE code = 'SOP-SALES-01' ORDER BY version_label");
    expect(defs).toEqual([{ version_label: "v1", state: "current" }, { version_label: "v2", state: "in_review" }, { version_label: "v3", state: "draft" }]);
    const list = (await la.get("/api/v1/sop-improvements")).json().data.items.map((i: any) => i.code);
    expect(list).toEqual(expect.arrayContaining(["CI-001", "CI-002", "CI-003"]));
  });
});

describe("G4 · Phát hành SOP v2, ghim lượt chạy, đọc lại", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });

  it("M24: LR-001 có ba cột độc lập với tử/mẫu số: mở 4/4, xác nhận 3/4 (75%), đạt 2/4 (50%); LMS chưa kết nối", async () => {
    const la = await t.login("lananh@taki.demo");
    const r = await la.get("/api/v1/reading");
    expect(r.statusCode).toBe(200);
    const lr = r.json().data.items.find((i: any) => i.code === "LR-001");
    expect(lr.stats.assigned).toBe(4);
    expect(lr.stats.opened).toMatchObject({ n: 4, d: 4 });
    expect(lr.stats.acknowledged).toMatchObject({ n: 3, d: 4, rate: 0.75 });
    expect(lr.stats.passed).toMatchObject({ n: 2, d: 4, rate: 0.5 });
    expect(lr.stats.not_acknowledged).toMatchObject({ n: 1, d: 4 });
    expect(r.json().data.lms.label).toBe("Chưa kết nối");
    const people = (await la.get("/api/v1/reading-assignments/lr_001")).json().data.people;
    const khoa = people.find((p: any) => p.member.id === "mem_khoa");
    expect(khoa.opened_at).not.toBeNull();
    expect(khoa.acknowledged_at).toBeNull();
    // Nhân viên chỉ thấy trạng thái của mình, không thấy tỷ lệ cả đợt
    const tuan = await t.login("tuan@taki.demo");
    const mine = (await tuan.get("/api/v1/reading")).json().data.items[0];
    expect(mine.stats).toBeNull();
    expect(mine.my.acknowledged_at).not.toBeNull();
    // Người ngoài đợt và ngoài quyền không thấy
    const thao = await t.login("thao@taki.demo");
    expect((await thao.get("/api/v1/reading-assignments/lr_001")).statusCode).toBe(404);
  });

  it("AC28: chỉ mở/xem → không có xác nhận hay Đạt; xác nhận tạo acknowledgement nhưng không tạo assessment_results", async () => {
    const khoa = await t.login("khoa@taki.demo");
    const views0 = (await t.db.tq(T, "SELECT count(*)::int AS n FROM view_events WHERE member_id = 'mem_khoa'"))[0].n;
    const open = await khoa.get("/api/v1/reading-assignments/lr_001?content=1&channel=mobile");
    expect(open.statusCode).toBe(200);
    expect(open.json().data.content).toContain("Bước 02");
    expect(open.json().data.can_ack.ok).toBe(true);
    expect((await t.db.tq(T, "SELECT count(*)::int AS n FROM view_events WHERE member_id = 'mem_khoa'"))[0].n).toBe(views0 + 1);
    expect((await t.db.tq(T, "SELECT count(*)::int AS n FROM acknowledgements WHERE member_id = 'mem_khoa'"))[0].n).toBe(0);
    expect((await t.db.tq(T, "SELECT count(*)::int AS n FROM assessment_results WHERE member_id = 'mem_khoa'"))[0].n).toBe(0);
    expect((await t.db.tq(T, "SELECT state FROM reading_targets WHERE assignment_id = 'lr_001' AND member_id = 'mem_khoa'"))[0].state).toBe("assigned");
    // Xác nhận sai phiên bản đang hiển thị bị chặn
    const wrong = await khoa.post("/api/v1/reading-assignments/lr_001/ack", { document_version_id: "ver_kb002_v2", nonce: "nonce-khoa-0001" }, idem());
    expect(wrong.statusCode).toBe(409);
    const ack = await khoa.post("/api/v1/reading-assignments/lr_001/ack", { document_version_id: "ver_kb002_v1", nonce: "nonce-khoa-0002", channel: "mobile" }, idem());
    expect(ack.statusCode).toBe(201);
    expect(ack.json().data.assessment_passed).toBeNull();
    expect((await t.db.tq(T, "SELECT count(*)::int AS n FROM acknowledgements WHERE member_id = 'mem_khoa' AND version_id = 'ver_kb002_v1'"))[0].n).toBe(1);
    expect((await t.db.tq(T, "SELECT count(*)::int AS n FROM assessment_results WHERE member_id = 'mem_khoa'"))[0].n).toBe(0);
    const again = await khoa.post("/api/v1/reading-assignments/lr_001/ack", { document_version_id: "ver_kb002_v1", nonce: "nonce-khoa-0003" }, idem());
    expect(again.statusCode).toBe(200);
    expect(again.json().data.already).toBe(true);
    expect((await t.db.tq(T, "SELECT count(*)::int AS n FROM acknowledgements WHERE member_id = 'mem_khoa'"))[0].n).toBe(1);
    const la = await t.login("lananh@taki.demo");
    const lr = (await la.get("/api/v1/reading")).json().data.items.find((i: any) => i.code === "LR-001");
    expect(lr.stats.acknowledged).toMatchObject({ n: 4, d: 4 });
    expect(lr.stats.passed).toMatchObject({ n: 2, d: 4 });
    // Bài kiểm tra là sự kiện riêng: làm bài tạo kết quả, không tạo thêm xác nhận
    const quiz = await khoa.post("/api/v1/assessments/as_001/submit", { assignment_id: "lr_001", answers: [1, 0, 1] }, idem());
    expect(quiz.statusCode).toBe(201);
    expect(quiz.json().data).toMatchObject({ score: 100, passed: true });
    expect((await t.db.tq(T, "SELECT count(*)::int AS n FROM acknowledgements WHERE member_id = 'mem_khoa'"))[0].n).toBe(1);
  });

  it("AC24: phát hành SOP v2 → RUN-001 vẫn ghim v1; chuyển version cần đề xuất + duyệt + audit riêng", async () => {
    const pinnedBefore = (await t.db.tq(T, "SELECT sop_definition_id, pinned_definition_hash FROM process_runs WHERE id = 'run_001'"))[0];
    await publishKb002V2(t);
    const defs = await t.db.tq(T, "SELECT id, state FROM sop_definitions WHERE code = 'SOP-SALES-01' ORDER BY id");
    expect(defs).toEqual([{ id: "sop_sales01_v1", state: "superseded" }, { id: "sop_sales01_v2", state: "current" }]);
    expect((await t.db.tq(T, "SELECT sop_definition_id, pinned_definition_hash FROM process_runs WHERE id = 'run_001'"))[0]).toEqual(pinnedBefore);
    const ma = await t.login("minhanh@taki.demo");
    const d = (await ma.get("/api/v1/runs/run_001")).json().data;
    expect(d.pinned.version_label).toBe("v1");
    expect(d.can.propose_migration.ok).toBe(true);
    expect(d.can.propose_migration.target.id).toBe("sop_sales01_v2");
    // Lượt chạy mới dùng bản hiện hành mới
    const nr = await ma.post("/api/v1/sop-runs", { sop_definition_id: "sop_sales01_v2", trigger_ref: "LEAD-T-24" }, idem());
    expect(nr.statusCode).toBe(201);
    expect((await ma.post("/api/v1/sop-runs", { sop_definition_id: "sop_sales01_v1", trigger_ref: "LEAD-T-24B" }, idem())).statusCode).toBe(409);
    // Đề xuất chuyển phiên bản: lượt chạy vẫn v1 cho tới khi duyệt
    const mig = await ma.post("/api/v1/runs/run_001/migrations", { to_definition_id: "sop_sales01_v2", risk: "Thấp: bước còn lại giữ nguyên mã", reason: "Áp cảnh báo quá hạn cho bàn giao" }, idem());
    expect(mig.statusCode).toBe(201);
    const m = mig.json().data;
    expect(m.completed_steps).toEqual(expect.arrayContaining(["receive", "validate", "enrich"]));
    expect(m.step_mapping.consult).toBe("consult");
    expect((await t.db.tq(T, "SELECT sop_definition_id FROM process_runs WHERE id = 'run_001'"))[0].sop_definition_id).toBe("sop_sales01_v1");
    expect((await ma.post("/api/v1/runs/run_001/migrations", { to_definition_id: "sop_sales01_v2", risk: "Thấp: lặp lại", reason: "Đề xuất lặp lại để thử" }, idem())).statusCode).toBe(409);
    // Người đề xuất không tự duyệt; nhân viên không có quyền duyệt
    expect((await ma.post(`/api/v1/run-migrations/${m.id}/decide`, { decision: "approve", version_hash: m.approval.content_hash, reason: "Tự duyệt thử nghiệm" }, idem())).statusCode).toBe(403);
    const hung = await t.login("hung@taki.demo");
    const stale = await hung.post(`/api/v1/run-migrations/${m.id}/decide`, { decision: "approve", version_hash: "sha256:0000", reason: "Duyệt nhầm bản khác" }, idem());
    expect(stale.json().code).toBe("APPROVAL_STALE");
    const ok = await hung.post(`/api/v1/run-migrations/${m.id}/decide`, { decision: "approve", version_hash: m.approval.content_hash, reason: "Đồng ý chuyển, bước còn lại tương ứng" }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data).toMatchObject({ approval_state: "approved", migration_status: "applied" });
    const after = (await t.db.tq(T, "SELECT sop_definition_id, pinned_definition_hash FROM process_runs WHERE id = 'run_001'"))[0];
    expect(after.sop_definition_id).toBe("sop_sales01_v2");
    expect(after.pinned_definition_hash).not.toBe(pinnedBefore.pinned_definition_hash);
    const audits = await t.db.tq<{ action: string }>(T, "SELECT action FROM audit_events WHERE (object_type = 'process_run' AND object_id = 'run_001') OR (object_type = 'approval' AND object_id = $1) ORDER BY occurred_at", [m.approval.id]);
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["run.migration_proposed", "approval.approve", "run.migration_applied"]));
  });

  it("AC29: đã đọc v1; phát hành v2 thay đổi trọng yếu → đợt đọc MỚI cho v2, giữ xác nhận v1 trong lịch sử", async () => {
    // (đã phát hành v2 ở test trước, consumer đọc lại đã chạy)
    const assignments = await t.db.tq(T, "SELECT code, version_id, state, supersedes_assignment_id FROM reading_assignments WHERE document_id = 'doc_kb002' ORDER BY created_at");
    expect(assignments).toHaveLength(2);
    expect(assignments[0]).toMatchObject({ code: "LR-001", version_id: "ver_kb002_v1", state: "superseded" });
    expect(assignments[1]).toMatchObject({ version_id: "ver_kb002_v2", state: "active", supersedes_assignment_id: "lr_001" });
    const newCode = assignments[1].code;
    const targets = await t.db.tq(T, "SELECT member_id, state FROM reading_targets WHERE assignment_id = (SELECT id FROM reading_assignments WHERE code = $1) ORDER BY member_id", [newCode]);
    expect(targets.map((x) => x.member_id)).toEqual(["mem_khoa", "mem_linh", "mem_minhanh", "mem_tuan"]);
    expect(targets.every((x) => x.state === "assigned")).toBe(true);
    const v1acks = await t.db.tq(T, "SELECT count(*)::int AS n FROM acknowledgements WHERE assignment_id = 'lr_001' AND version_id = 'ver_kb002_v1'");
    expect(v1acks[0].n).toBe(4);
    // Phát lại sự kiện không tạo đợt trùng
    await t.db.system.query("UPDATE outbox_events SET published_at = NULL WHERE type = 'ReleaseActivated' AND aggregate_id = 'doc_kb002'");
    await t.drain();
    expect((await t.db.tq(T, "SELECT count(*)::int AS n FROM reading_assignments WHERE supersedes_assignment_id = 'lr_001'"))[0].n).toBe(1);
    // Nhân viên: đợt cũ không xác nhận được nữa, đợt mới chờ xác nhận, lịch sử v1 còn
    const ma = await t.login("minhanh@taki.demo");
    const old = await ma.post("/api/v1/reading-assignments/lr_001/ack", { document_version_id: "ver_kb002_v1", nonce: "nonce-ma-00001" }, idem());
    expect(old.statusCode).toBe(409);
    const newId = (await t.db.tq(T, "SELECT id FROM reading_assignments WHERE code = $1", [newCode]))[0].id;
    const detail = (await ma.get(`/api/v1/reading-assignments/${newId}?content=1`)).json().data;
    expect(detail.version.label).toBe("v2");
    expect(detail.my.acknowledged_at).toBeNull();
    expect(detail.history.map((h: any) => `${h.assignment_code}:${h.version_label}`)).toEqual(["LR-001:v1"]);
    const ack = await ma.post(`/api/v1/reading-assignments/${newId}/ack`, { document_version_id: "ver_kb002_v2", nonce: "nonce-ma-00002" }, idem());
    expect(ack.statusCode).toBe(201);
    expect((await t.db.tq(T, "SELECT count(*)::int AS n FROM acknowledgements WHERE member_id = 'mem_minhanh'"))[0].n).toBe(2);
  });
});
