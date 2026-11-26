/**
 * Nhóm B: S06 Tài khoản quảng cáo, S23 Kết nối và kiểm tra quyền, S07 Nguồn dữ liệu, S08 Chất lượng dữ liệu.
 * Tiêu chí: T01, T06, T07, T12, T14, T28 và tiêu chí riêng từng màn.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createActionPlan } from "@taki/runtime";
import { redact } from "@taki/domain/hash";
import { createTestApp, type Agent, type TestApp } from "./testkit";

const T1 = "tn_taki_demo";
let t: TestApp;
let seq = 0;
const key = (p: string) => `${p}-${Date.now().toString(36)}-${++seq}`;
const idem = (p: string) => ({ "idempotency-key": key(p) });

let khanh: Agent;
let minhanh: Agent;
let hoang: Agent;
let lan: Agent;
let tuan: Agent;

beforeAll(async () => {
  t = await createTestApp();
  khanh = await t.login("nguyenkhanh@example.com", T1);
  minhanh = await t.login("minhanh@example.com");
  hoang = await t.login("hoang@example.com");
  lan = await t.login("lan@example.com");
  tuan = await t.login("tuan@example.com");
});
afterAll(async () => t?.close());

async function rows(sql: string, params: unknown[] = []) {
  return t.db.tq(T1, sql, params);
}

/** Tạo đề xuất ngân sách bằng media buyer rồi để marketing lead duyệt. */
async function proposeBudget(target: string, version: number, before: string, after: string) {
  const r = await hoang.post(
    "/api/v1/recommendations",
    { kind: "UPDATE_DAILY_BUDGET", target_id: target, before: { daily_budget_minor: before, currency: "VND" }, after: { daily_budget_minor: after, currency: "VND" }, expected_config_version: version, evidence_snapshot_id: "snap_2026_11_29_0950", policy_version: 4, reason: "Kiểm thử chặn ghi trên tài khoản", evaluation_after_hours: 72 },
    idem("rec")
  );
  expect(r.statusCode).toBe(201);
  const id = r.json().data.id as string;
  const d = (await minhanh.get(`/api/v1/recommendations/${id}`)).json().data;
  return { id, payload_hash: d.payload_hash as string, can_approve_reason: d.can_approve_reason as string | null };
}

describe("S06 Tài khoản quảng cáo", () => {
  it("danh sách 9 tài khoản, đếm trạng thái đúng fixture, không lộ secret", async () => {
    const r = await khanh.get("/api/v1/ad-accounts");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.items).toHaveLength(9);
    expect(d.summary.total).toBe(9);
    expect(d.summary.by_provider).toEqual({ meta: 3, tiktok: 3, google: 3 });
    expect(d.summary.healthy).toBe(7);
    expect(d.summary.needs_attention).toBe(1);
    expect(d.summary.read_only).toBe(1);
    const rmk = d.items.find((i: any) => i.id === "acc_meta_rmk");
    expect(rmk.access).toBe("read");
    expect(rmk.can_revoke_write_reason).toContain("chỉ đọc");
    const video = d.items.find((i: any) => i.id === "acc_tt_video");
    expect(video.connection_state).toBe("expired");
    expect(video.capability.expired).toBe(true);
    expect(r.body).not.toContain("secret_ref");
    expect(r.body).not.toContain("demo://");
    expect(d.connections.length).toBeGreaterThan(0);
  });

  it("bộ lọc nền tảng + trạng thái trên server", async () => {
    const r = await khanh.get("/api/v1/ad-accounts?provider=tiktok&status=expired");
    expect(r.json().data.items.map((i: any) => i.id)).toEqual(["acc_tt_video"]);
    const w = await khanh.get("/api/v1/ad-accounts?access=read");
    expect(w.json().data.items.map((i: any) => i.id).sort()).toEqual(["acc_meta_rmk", "acc_tt_video"]);
  });

  it("phạm vi brand: media buyer chỉ brand AI Business Systems không thấy Taki Academy · Search", async () => {
    const mai = await t.login("mai@example.com");
    const r = await mai.get("/api/v1/ad-accounts");
    const ids = r.json().data.items.map((i: any) => i.id);
    expect(ids).toHaveLength(8);
    expect(ids).not.toContain("acc_gg_academy");
    expect((await mai.get("/api/v1/ad-accounts/acc_gg_academy")).statusCode).toBe(404);
  });

  it("T01 tenant B không xem được tài khoản tenant A; người thiếu quyền bị chặn", async () => {
    const b = await t.login("lythanh@example.com");
    expect((await b.get("/api/v1/ad-accounts/acc_meta_hn")).statusCode).toBe(404);
    expect((await b.get("/api/v1/ad-accounts")).json().data.items.map((i: any) => i.id).sort()).toEqual(["acc_b_google", "acc_b_meta"]);
    expect((await tuan.get("/api/v1/ad-accounts")).statusCode).toBe(403);
  });

  it("chi tiết: capability unknown không bao giờ usable", async () => {
    const r = await minhanh.get("/api/v1/ad-accounts/acc_gg_yt");
    expect(r.statusCode).toBe(200);
    const caps = Object.fromEntries(r.json().data.capabilities.map((c: any) => [c.key, c]));
    expect(caps.update_budget.state).toBe("unknown");
    expect(caps.update_budget.usable).toBe(false);
    expect(caps.read_insights.usable).toBe(true);
    expect(r.json().data.can_probe_reason).toContain("quyền");
  });

  it("probe tạo snapshot mới, không nâng unknown/unsupported thành supported", async () => {
    const before = await rows("SELECT count(*)::int AS n FROM capability_snapshots WHERE account_id = 'acc_gg_yt'");
    const r = await lan.post("/api/v1/ad-accounts/acc_gg_yt/probe", {}, idem("probe"));
    expect(r.statusCode).toBe(201);
    const caps = Object.fromEntries(r.json().data.capabilities.map((c: any) => [c.key, c]));
    expect(caps.update_budget.state).toBe("unknown");
    expect(caps.create_campaign.state).toBe("unsupported");
    expect(caps.upload_conversion.state).toBe("unknown");
    expect(caps.pause_entity.state).toBe("supported");
    const after = await rows("SELECT count(*)::int AS n FROM capability_snapshots WHERE account_id = 'acc_gg_yt'");
    expect(after[0].n).toBe(before[0].n + 1);
    const snap = r.json().data.snapshot;
    expect(new Date(snap.expires_at).getTime()).toBeGreaterThan(new Date(snap.checked_at).getTime());
    // Tài khoản chỉ đọc: probe không cấp lại quyền ghi
    const rmk = await lan.post("/api/v1/ad-accounts/acc_meta_rmk/probe", {}, idem("probe"));
    const rc = Object.fromEntries(rmk.json().data.capabilities.map((c: any) => [c.key, c]));
    expect(rc.update_budget.state).toBe("requires_access");
    expect(rc.read_insights.state).toBe("supported");
  });

  it("probe cần quyền account.connect và Idempotency-Key", async () => {
    expect((await minhanh.post("/api/v1/ad-accounts/acc_meta_hn/probe", {}, idem("probe"))).statusCode).toBe(403);
    expect((await lan.post("/api/v1/ad-accounts/acc_meta_hn/probe", {})).statusCode).toBe(422);
  });
});

describe("T28 tài khoản read-only: API trực tiếp cũng bị chặn", () => {
  it("duyệt đề xuất tăng ngân sách trên tài khoản chỉ đọc → CAPABILITY_UNAVAILABLE", async () => {
    const rec = await proposeBudget("cmp_meta_rmk_all", 4, "300000", "320000");
    expect(rec.can_approve_reason).toContain("Chưa đạt điều kiện");
    const r = await minhanh.post("/api/v1/approvals", { proposal_id: rec.id, decision: "approve", payload_hash: rec.payload_hash }, idem("apv"));
    expect(r.statusCode).toBe(422);
    expect(r.json().error.code).toBe("CAPABILITY_UNAVAILABLE");
    const plans = await rows("SELECT count(*)::int AS n FROM action_plans WHERE proposal_id = $1", [rec.id]);
    expect(plans[0].n).toBe(0);
  });

  it("gọi thẳng gateway createActionPlan cũng bị chặn", async () => {
    await expect(
      t.db.tenantTx(T1, (q) =>
        createActionPlan(q, { tenant_id: T1, actor_id: "usr_minhanh", actor_kind: "human", kind: "UPDATE_DAILY_BUDGET", title: "Thử ghi trực tiếp", idempotency_key: "t28-direct-gateway-1", correlation_id: "corr_t28_direct", operations: [{ target_id: "cmp_meta_rmk_all", op_kind: "UPDATE_DAILY_BUDGET", before: { daily_budget_minor: "300000" }, desired: { daily_budget_minor: "320000" }, expected_config_version: 4 }], now: t.clock.nowIso() })
      )
    ).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
  });
});

describe("S07 Nguồn dữ liệu", () => {
  it("lưới nguồn: trạng thái, watermark, cadence, mapping version; không có secret", async () => {
    const r = await lan.get("/api/v1/data-sources");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    const byId = Object.fromEntries(d.items.map((s: any) => [s.id, s]));
    expect(Object.keys(byId)).toEqual(expect.arrayContaining(["src_meta", "src_tiktok", "src_tiktok_conv", "src_google", "src_ga4", "src_crm", "src_orders", "src_webhook"]));
    expect(byId.src_orders.status).toBe("needs_mapping");
    expect(byId.src_orders.mapping_complete).toBe(false);
    expect(byId.src_crm.mapping_complete).toBe(true);
    expect(byId.src_meta.cadence_minutes).toBe(60);
    expect(byId.src_meta.mapping_version).toBe(3);
    expect(byId.src_google.stats_24h.partial).toBe(1);
    expect(d.summary.jobs_24h).toBeGreaterThanOrEqual(9);
    expect(r.body).not.toContain("secret_ref");
    expect(r.body).not.toContain("demo://");
  });

  it("job partial hiện số accepted và rejected", async () => {
    const r = await lan.get("/api/v1/sync-jobs?source_id=src_google");
    const partial = r.json().data.items.find((j: any) => j.id === "sync_google_0250");
    expect(partial.state).toBe("partial");
    expect(partial.accepted).toBe(862);
    expect(partial.rejected).toBe(14);
    expect(partial.error_samples[0].code).toBe("MISSING_DAY");
  });

  it("chi tiết nguồn ERP: thiếu trường bắt buộc và event id", async () => {
    const r = await lan.get("/api/v1/data-sources/src_orders");
    const m = r.json().data.mapping;
    expect(m.editable).toBe(true);
    expect(m.missing_required).toEqual(expect.arrayContaining(["order_code", "order_time", "order_amount"]));
    expect(m.event_id_ok).toBe(false);
    expect(r.json().data.quality.checks.find((c: any) => c.key === "schema").passed).toBe(false);
  });

  it("ánh xạ trường: kiểm kiểu, event id ổn định, version check, mapping_version tăng", async () => {
    const cur = (await lan.get("/api/v1/data-sources/src_orders")).json().data;
    const good = [
      { source_field: "order_id", target_field: "order_code" },
      { source_field: "order_date", target_field: "order_time" },
      { source_field: "total_amount", target_field: "order_amount" },
      { source_field: "customer_email", target_field: "customer_email" },
      { source_field: "phone", target_field: "customer_phone" }
    ];
    const badType = await lan.patch("/api/v1/data-sources/src_orders/mapping", { version: cur.version, fields: [{ source_field: "order_id", target_field: "order_code" }, { source_field: "total_amount", target_field: "order_time" }, { source_field: "order_date", target_field: "order_amount" }], event_id_field: "order_id" }, idem("map"));
    expect(badType.statusCode).toBe(422);
    expect(JSON.stringify(badType.json().error.field_errors)).toContain("không tương thích");
    const badEvent = await lan.patch("/api/v1/data-sources/src_orders/mapping", { version: cur.version, fields: [...good, { source_field: "row_no", target_field: "order_state" }], event_id_field: "row_no" }, idem("map"));
    expect(badEvent.statusCode).toBe(422);
    expect(badEvent.json().error.field_errors.event_id_field).toBeTruthy();
    const stale = await lan.patch("/api/v1/data-sources/src_orders/mapping", { version: cur.version + 5, fields: good, event_id_field: "order_id" }, idem("map"));
    expect(stale.statusCode).toBe(409);
    const ok = await lan.patch("/api/v1/data-sources/src_orders/mapping", { version: cur.version, fields: good, event_id_field: "order_id" }, idem("map"));
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.mapping_version).toBe(cur.mapping_version + 1);
    expect(ok.json().data.status).toBe("connected");
    expect(ok.json().data.resolved_findings).toContain("qf_orders_mapping");
    // Nguồn do adapter quản lý không sửa tay
    const meta = (await lan.get("/api/v1/data-sources/src_meta")).json().data;
    const locked = await lan.patch("/api/v1/data-sources/src_meta/mapping", { version: meta.version, fields: [{ source_field: "spend", target_field: "spend" }] }, idem("map"));
    expect(locked.statusCode).toBe(422);
  });

  it("thêm nguồn: currency và timezone bắt buộc, nguồn nền tảng cần kết nối", async () => {
    const missing = await lan.post("/api/v1/data-sources", { connector_type: "webhook", name: "Webhook landing mới", cadence_minutes: 5 }, idem("src"));
    expect(missing.statusCode).toBe(422);
    expect(Object.keys(missing.json().error.field_errors)).toEqual(expect.arrayContaining(["currency", "timezone"]));
    const badTz = await lan.post("/api/v1/data-sources", { connector_type: "webhook", name: "Webhook landing mới", cadence_minutes: 5, currency: "VND", timezone: "Mars/Olympus" }, idem("src"));
    expect(badTz.statusCode).toBe(422);
    const noConn = await lan.post("/api/v1/data-sources", { connector_type: "meta_insights", name: "Meta mới", cadence_minutes: 60, currency: "VND", timezone: "Asia/Ho_Chi_Minh" }, idem("src"));
    expect(noConn.statusCode).toBe(422);
    expect(noConn.json().error.field_errors.connection_id).toBeTruthy();
    const ok = await lan.post("/api/v1/data-sources", { connector_type: "erp_orders", name: "ERP chi nhánh HCM", cadence_minutes: 120, currency: "VND", timezone: "Asia/Ho_Chi_Minh" }, idem("src"));
    expect(ok.statusCode).toBe(201);
    expect(ok.json().data.status).toBe("needs_mapping");
    expect((await minhanh.post("/api/v1/data-sources", { connector_type: "webhook", name: "x webhook", cadence_minutes: 5, currency: "VND", timezone: "Asia/Ho_Chi_Minh" }, idem("src"))).statusCode).toBe(403);
  });

  it("đồng bộ lại: tạo job queued, chặn job trùng, worker chạy xong", async () => {
    const r = await lan.post("/api/v1/sync-jobs", { source_id: "src_meta", window_start: "2026-11-27", window_end: "2026-11-29" }, idem("sync"));
    expect(r.statusCode).toBe(202);
    expect(r.json().data.state).toBe("queued");
    const busy = await lan.post("/api/v1/sync-jobs", { source_id: "src_meta", window_start: "2026-11-27", window_end: "2026-11-29" }, idem("sync"));
    expect(busy.statusCode).toBe(409);
    const future = await lan.post("/api/v1/sync-jobs", { source_id: "src_ga4", window_start: "2026-11-29", window_end: "2026-12-05" }, idem("sync"));
    expect(future.statusCode).toBe(422);
    const jobs = await rows("SELECT queue, kind, payload FROM jobs WHERE payload->>'sync_job_id' = $1", [r.json().data.sync_job_id]);
    expect(jobs[0]).toMatchObject({ queue: "sync", kind: "sync_source" });
    await t.drain();
    const done = (await lan.get("/api/v1/sync-jobs?source_id=src_meta")).json().data.items.find((j: any) => j.id === r.json().data.sync_job_id);
    expect(done.state).toBe("success");
    expect(done.accepted).toBeGreaterThan(0);
  });

  it("T12 webhook gửi ba lần cùng event_id: ba receipt, một bản ghi nghiệp vụ", async () => {
    const results = [];
    for (let i = 0; i < 3; i++) {
      const r = await lan.post("/api/v1/data-sources/src_webhook/webhook-test", { event_id: "form_evt_t12_001" }, idem("wh"));
      expect(r.statusCode).toBe(201);
      results.push(r.json().data);
    }
    expect(results.map((x) => x.duplicate)).toEqual([false, true, true]);
    expect(results[2].receipts_for_event).toBe(3);
    expect(results[2].records_for_event).toBe(1);
    expect(results[1].business_record.id).toBe(results[0].business_record.id);
    const leads = await rows("SELECT count(*)::int AS n FROM leads WHERE source_event_id = 'src_webhook:form_evt_t12_001'");
    expect(leads[0].n).toBe(1);
    // Cùng Idempotency-Key là double-click: trả lại kết quả cũ, không ghi thêm receipt
    const h = idem("wh-same");
    const a = await lan.post("/api/v1/data-sources/src_webhook/webhook-test", { event_id: "form_evt_t12_002" }, h);
    const b = await lan.post("/api/v1/data-sources/src_webhook/webhook-test", { event_id: "form_evt_t12_002" }, h);
    expect(b.headers["idempotent-replay"]).toBe("true");
    expect(b.json().data.receipt_id).toBe(a.json().data.receipt_id);
    const rc = await rows("SELECT count(*)::int AS n FROM webhook_receipts WHERE event_id = 'form_evt_t12_002'");
    expect(rc[0].n).toBe(1);
    expect((await lan.post("/api/v1/data-sources/src_meta/webhook-test", { event_id: "x_evt_123" }, idem("wh"))).statusCode).toBe(422);
    expect((await minhanh.post("/api/v1/data-sources/src_webhook/webhook-test", { event_id: "x_evt_123" }, idem("wh"))).statusCode).toBe(403);
  });

  it("T01 tenant B không xem nguồn của tenant A", async () => {
    const b = await t.login("lythanh@example.com");
    expect((await b.get("/api/v1/data-sources/src_meta")).statusCode).toBe(404);
  });
});

describe("S08 Chất lượng dữ liệu", () => {
  it("T14 thiếu 28/11 của Taki Academy · Search: nguồn Google partial, meta.partial", async () => {
    const r = await lan.get("/api/v1/data-quality?period=2026-11");
    expect(r.statusCode).toBe(200);
    expect(r.json().meta.partial).toBe(true);
    const d = r.json().data;
    const google = d.sources.find((s: any) => s.id === "src_google");
    expect(google.state).toBe("partial");
    expect(google.partial).toBe(true);
    const comp = google.checks.find((c: any) => c.key === "completeness");
    expect(comp.passed).toBe(false);
    expect(comp.value).toBeLessThan(1);
    const acad = google.accounts.find((a: any) => a.account_id === "acc_gg_academy");
    expect(acad.missing_days).toEqual(["2026-11-28"]);
    expect(google.impact).toEqual({ whole_source: false, account_ids: ["acc_gg_academy"] });
    expect(google.rerun).toMatchObject({ available: true, kind: "missing_days" });
    expect(google.rerun.ranges).toEqual([{ start: "2026-11-28", end: "2026-11-28", days: ["2026-11-28"] }]);
    expect(d.summary.partial_sources).toBeGreaterThanOrEqual(1);
    expect(d.summary.score).toBeGreaterThan(0);
    expect(d.summary.score).toBeLessThan(1);
    expect(d.definitions.score).toContain("số kiểm tra đạt");
    expect(d.sources.find((s: any) => s.id === "src_meta").state).toBe("ok");
    // Tháng 10 không thiếu ngày
    const oct = (await lan.get("/api/v1/data-quality?period=2026-10")).json().data;
    expect(oct.sources.find((s: any) => s.id === "src_google").checks.find((c: any) => c.key === "completeness").passed).toBe(true);
  });

  it("nguồn chuyển đổi TikTok trễ chặn scale phụ thuộc nguồn đó, không chặn quyết định và tài khoản khác", async () => {
    const d = (await lan.get("/api/v1/data-quality")).json().data;
    const conv = d.sources.find((s: any) => s.id === "src_tiktok_conv");
    expect(conv.state).toBe("failed");
    expect(conv.checks.find((c: any) => c.key === "freshness").passed).toBe(false);
    expect(d.delayed.map((x: any) => x.source_id)).toContain("src_tiktok_conv");
    const ids = d.blocked_decisions.map((b: any) => b.id);
    expect(ids).toContain("rec_tiktok_scale");
    expect(ids).toContain("rule_tiktok_scale_creative");
    expect(ids).not.toContain("rec_meta_budget");
    expect(ids).not.toContain("rec_hcm_pause_ad");
    expect(ids).not.toContain("rec_google_keywords"); // thiếu ngày chỉ ở Taki Academy · Search, đề xuất này ở TAKI Google · Search
    expect(ids).not.toContain("rec_meta_rmk"); // bị chặn vì quyền, không vì dữ liệu
    const tt = d.blocked_decisions.find((b: any) => b.id === "rec_tiktok_scale");
    expect(tt.sources[0].source_id).toBe("src_tiktok_conv");
    // Đọc tài khoản khác vẫn bình thường, đề xuất Meta vẫn duyệt được
    expect((await minhanh.get("/api/v1/ad-accounts/acc_meta_hn")).statusCode).toBe(200);
    expect((await minhanh.get("/api/v1/ad-accounts/acc_tt_lead")).statusCode).toBe(200);
    expect((await minhanh.get("/api/v1/recommendations/rec_meta_budget")).json().data.can_approve_reason).toBeNull();
  });

  it("danh sách sự cố có người xử lý; phân công cần data.manage và thành viên active có quyền dữ liệu", async () => {
    const d = (await lan.get("/api/v1/data-quality")).json().data;
    const tt = d.findings.find((f: any) => f.id === "qf_tt_conv_stale");
    expect(tt.assignee.name).toBe("Vũ Lan");
    expect(tt.assignee.email).toBe("lan@example.com");
    const f = d.findings.find((x: any) => x.id === "qf_gg_missing_day");
    expect(f.assignee).toBeNull();
    expect(d.members.map((m: any) => m.id)).toContain("usr_lan");
    expect(d.members.map((m: any) => m.id)).not.toContain("usr_tuan");
    expect((await minhanh.post(`/api/v1/quality-findings/${f.id}/assign`, { assignee_id: "usr_lan", version: f.version }, idem("asg"))).statusCode).toBe(403);
    const auditor = await lan.post(`/api/v1/quality-findings/${f.id}/assign`, { assignee_id: "usr_tuan", version: f.version }, idem("asg"));
    expect(auditor.statusCode).toBe(422);
    const outsider = await lan.post(`/api/v1/quality-findings/${f.id}/assign`, { assignee_id: "usr_thanh", version: f.version }, idem("asg"));
    expect(outsider.statusCode).toBe(422);
    const stale = await lan.post(`/api/v1/quality-findings/${f.id}/assign`, { assignee_id: "usr_minhanh", version: f.version + 3 }, idem("asg"));
    expect(stale.statusCode).toBe(409);
    const ok = await lan.post(`/api/v1/quality-findings/${f.id}/assign`, { assignee_id: "usr_minhanh", version: f.version }, idem("asg"));
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data).toMatchObject({ state: "assigned", assignee: { id: "usr_minhanh" } });
    const audit = await rows("SELECT summary FROM audit_events WHERE action = 'data_quality.assigned' AND object_id = $1", [f.id]);
    expect(audit).toHaveLength(1);
    expect((await tuan.get("/api/v1/data-quality")).statusCode).toBe(403);
  });

  it("chạy lại chỉ phạm vi thiếu (28/11), job partial báo accepted và rejected", async () => {
    const r = await lan.post("/api/v1/data-sources/src_google/rerun", {}, idem("rerun"));
    expect(r.statusCode).toBe(202);
    const d = r.json().data;
    expect(d.missing_days).toEqual(["2026-11-28"]);
    expect(d.jobs).toHaveLength(1);
    expect(d.jobs[0]).toMatchObject({ window_start: "2026-11-28", window_end: "2026-11-28", state: "queued" });
    await t.drain();
    const job = (await lan.get("/api/v1/sync-jobs?source_id=src_google")).json().data.items.find((j: any) => j.id === d.jobs[0].sync_job_id);
    expect(job.state).toBe("partial");
    expect(job.accepted).toBeGreaterThan(0);
    expect(job.rejected).toBe(1);
    // Ngày thiếu do token hết hạn: không chạy lại mù, yêu cầu uỷ quyền lại
    const tt = await lan.post("/api/v1/data-sources/src_tiktok/rerun", {}, idem("rerun"));
    expect(tt.statusCode).toBe(422);
    expect(tt.json().error.message_vi).toContain("uỷ quyền lại");
    expect((await lan.post("/api/v1/data-sources/src_meta/rerun", {}, idem("rerun"))).statusCode).toBe(422);
  });
});

describe("S23 Kết nối tài khoản và kiểm tra quyền (OAuth mô phỏng)", () => {
  it("T06 state sai → huỷ kết nối; dùng lại state đúng sau đó cũng không được", async () => {
    const s = await lan.post("/api/v1/connections/start", { provider: "meta", requested: "read_write" }, idem("start"));
    expect(s.statusCode).toBe(201);
    const { connection_id, state } = s.json().data;
    expect(state.length).toBeGreaterThanOrEqual(32);
    const stored = await rows("SELECT status, oauth_state_hash, oauth_state_expires_at, requested_access FROM connections WHERE id = $1", [connection_id]);
    expect(stored[0].status).toBe("pending");
    expect(stored[0].oauth_state_hash).not.toBe(state);
    expect(stored[0].oauth_state_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored[0].requested_access).toBe("read_write");
    const bad = await lan.post("/api/v1/connections/callback", { connection_id, state: `${state}x`, granted: "read_write" }, idem("cb"));
    expect(bad.statusCode).toBe(422);
    expect(bad.json().error.message_vi).toContain("huỷ");
    const after = await rows("SELECT status, oauth_state_hash, granted_scopes FROM connections WHERE id = $1", [connection_id]);
    expect(after[0]).toMatchObject({ status: "revoked", oauth_state_hash: null });
    expect(after[0].granted_scopes).toEqual([]);
    const retry = await lan.post("/api/v1/connections/callback", { connection_id, state, granted: "read_write" }, idem("cb"));
    expect(retry.statusCode).toBe(409);
  });

  it("T06 state hết hạn hoặc của người khác → huỷ kết nối", async () => {
    const s = await lan.post("/api/v1/connections/start", { provider: "google", requested: "read" }, idem("start"));
    const { connection_id, state } = s.json().data;
    await rows("UPDATE connections SET oauth_state_expires_at = '2026-11-01T00:00:00Z' WHERE id = $1", [connection_id]);
    const r = await lan.post("/api/v1/connections/callback", { connection_id, state, granted: "read" }, idem("cb"));
    expect(r.statusCode).toBe(422);
    expect((await rows("SELECT status FROM connections WHERE id = $1", [connection_id]))[0].status).toBe("revoked");
    const s2 = await lan.post("/api/v1/connections/start", { provider: "google", requested: "read" }, idem("start"));
    const other = await khanh.post("/api/v1/connections/callback", { connection_id: s2.json().data.connection_id, state: s2.json().data.state, granted: "read" }, idem("cb"));
    expect(other.statusCode).toBe(422);
    expect((await rows("SELECT status FROM connections WHERE id = $1", [s2.json().data.connection_id]))[0].status).toBe("revoked");
  });

  it("từ chối uỷ quyền: không có kết nối", async () => {
    const s = await lan.post("/api/v1/connections/start", { provider: "tiktok", requested: "read" }, idem("start"));
    const r = await lan.post("/api/v1/connections/callback", { connection_id: s.json().data.connection_id, state: s.json().data.state, granted: "denied" }, idem("cb"));
    expect(r.statusCode).toBe(200);
    expect(r.json().data).toMatchObject({ connected: false, status: "revoked" });
  });

  it("xin chỉ đọc thì không được cấp ghi dù callback báo đọc và ghi", async () => {
    const s = await lan.post("/api/v1/connections/start", { provider: "google", requested: "read" }, idem("start"));
    const r = await lan.post("/api/v1/connections/callback", { connection_id: s.json().data.connection_id, state: s.json().data.state, granted: "read_write" }, idem("cb"));
    expect(r.json().data).toMatchObject({ granted_access: "read", status: "read_only" });
    expect(r.json().data.granted_scopes).toEqual(["adwords.read"]);
  });

  let ttConnection = "";
  let ttAccount = "";
  it("từ chối quyền ghi vẫn kết nối đọc được; tài khoản lấy từ nền tảng; T07 secret không lộ", async () => {
    const captured: string[] = [];
    const ow = process.stdout.write.bind(process.stdout);
    const ew = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
      captured.push(String(chunk));
      return (ow as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => {
      captured.push(String(chunk));
      return (ew as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stderr.write;
    const bodies: string[] = [];
    let state = "";
    try {
      const s = await lan.post("/api/v1/connections/start", { provider: "tiktok", requested: "read_write" }, idem("start"));
      expect(s.statusCode).toBe(201);
      expect(s.json().data.consent.title).toContain("demo");
      ttConnection = s.json().data.connection_id;
      state = s.json().data.state;
      const cb = await lan.post("/api/v1/connections/callback", { connection_id: ttConnection, state, granted: "read" }, idem("cb"));
      bodies.push(cb.body);
      expect(cb.statusCode).toBe(200);
      expect(cb.json().data).toMatchObject({ connected: true, status: "read_only", granted_access: "read", write_denied: true });
      const disc = await lan.get(`/api/v1/connections/${ttConnection}/discover`);
      bodies.push(disc.body);
      expect(disc.statusCode).toBe(200);
      const ext = disc.json().data.accounts.map((a: any) => a.external_id);
      expect(ext).toEqual(["tt_demo_700004"]);
      expect(disc.json().data.brands.map((b: any) => b.id)).toContain("brand_abs");
      const preview = Object.fromEntries(disc.json().data.probe_preview.map((c: any) => [c.key, c]));
      expect(preview.update_budget.state).toBe("requires_access");
      const probe = await lan.post(`/api/v1/connections/${ttConnection}/probe`, { external_ids: ["tt_demo_700004"] });
      expect(probe.json().data.results[0]).toMatchObject({ read_ok: true, write_ok: false });
      // Không nhập tay tài khoản ngoài danh sách nền tảng trả về
      const manual = await lan.post(`/api/v1/connections/${ttConnection}/accounts`, { external_ids: ["tt_demo_999999"], brand_id: "brand_abs" }, idem("acc"));
      expect(manual.statusCode).toBe(422);
      const add = await lan.post(`/api/v1/connections/${ttConnection}/accounts`, { external_ids: ["tt_demo_700004"], brand_id: "brand_abs" }, idem("acc"));
      bodies.push(add.body);
      expect(add.statusCode).toBe(201);
      const acc = add.json().data.accounts[0];
      ttAccount = acc.id;
      expect(acc.access).toBe("read");
      const caps = Object.fromEntries(acc.capabilities.map((c: any) => [c.key, c]));
      expect(caps.read_insights.state).toBe("supported");
      expect(caps.update_budget.state).toBe("requires_access");
      expect(caps.upload_conversion.state).toBe("unknown");
      expect(caps.upload_conversion.usable).toBe(false);
      const dup = await lan.post(`/api/v1/connections/${ttConnection}/accounts`, { external_ids: ["tt_demo_700004"], brand_id: "brand_abs" }, idem("acc"));
      expect(dup.statusCode).toBe(409);
      const list = await khanh.get("/api/v1/ad-accounts");
      bodies.push(list.body);
      expect(list.json().data.summary.total).toBe(10);
      const detail = await khanh.get(`/api/v1/ad-accounts/${ttAccount}`);
      bodies.push(detail.body);
      expect(detail.json().data.access).toBe("read");
      bodies.push((await khanh.get("/api/v1/connections")).body);
    } finally {
      process.stdout.write = ow as typeof process.stdout.write;
      process.stderr.write = ew as typeof process.stderr.write;
    }
    // secret_ref có trong DB (tham chiếu nội bộ) nhưng không ra response nào
    const secret = (await rows("SELECT secret_ref FROM connections WHERE id = $1", [ttConnection]))[0].secret_ref as string;
    expect(secret).toBeTruthy();
    for (const b of bodies) {
      expect(b).not.toContain(secret);
      expect(b).not.toContain("secret_ref");
      expect(b).not.toContain("oauth_state_hash");
      expect(b).not.toContain(state);
    }
    const logs = captured.join("\n");
    expect(logs).not.toContain(secret);
    expect(logs).not.toContain(state);
    // Audit, outbox, hàng đợi không chứa secret hay state
    const trail = JSON.stringify(await rows("SELECT summary FROM audit_events WHERE object_id IN ($1, $2)", [ttConnection, ttAccount]));
    const events = JSON.stringify(await rows("SELECT payload FROM outbox_events WHERE aggregate_id IN ($1, $2)", [ttConnection, ttAccount]));
    for (const s of [trail, events]) {
      expect(s).not.toContain(secret);
      expect(s).not.toContain(state);
    }
    // Lớp che log của server che token dạng phổ biến
    expect(redact(`{"access_token":"EAAB1234567890abcdef","secret":"${secret}"}`)).not.toContain(secret);
    expect(redact("token=EAAB1234567890abcdef")).not.toContain("EAAB1234567890abcdef");
  });

  it("ngắt kết nối mới: tài khoản thu hồi nhưng vẫn xem được; probe bị chặn", async () => {
    const r = await khanh.post(`/api/v1/connections/${ttConnection}/disconnect`, { reason: "Kết thúc thử nghiệm kết nối" }, idem("dc"));
    expect(r.statusCode).toBe(200);
    expect(r.json().data.accounts[0]).toMatchObject({ id: ttAccount, connection_state: "revoked", write_enabled: false });
    expect((await rows("SELECT secret_ref, status FROM connections WHERE id = $1", [ttConnection]))[0]).toMatchObject({ secret_ref: null, status: "revoked" });
    const d = await minhanh.get(`/api/v1/ad-accounts/${ttAccount}`);
    expect(d.statusCode).toBe(200);
    expect(d.json().data.connection_state).toBe("revoked");
    expect((await lan.post(`/api/v1/ad-accounts/${ttAccount}/probe`, {}, idem("probe"))).statusCode).toBe(422);
    expect((await lan.post(`/api/v1/connections/${ttConnection}/disconnect`, { reason: "Không có quyền quản trị" }, idem("dc"))).statusCode).toBe(403);
  });
});

describe("S06 thu hồi quyền ghi và ngắt kết nối huỷ thao tác chưa gửi", () => {
  it("thu hồi ghi: thao tác QUEUED chuyển CANCELLED, worker không gửi; read-only vẫn xem được; API ghi bị chặn (T28)", async () => {
    const rec = (await minhanh.get("/api/v1/recommendations/rec_hcm_pause_ad")).json().data;
    const apv = await minhanh.post("/api/v1/approvals", { proposal_id: "rec_hcm_pause_ad", decision: "approve", payload_hash: rec.payload_hash }, idem("apv"));
    expect(apv.statusCode).toBe(202);
    const planId = apv.json().data.operation_id;
    const opsBefore = await rows("SELECT state FROM action_operations WHERE plan_id = $1", [planId]);
    expect(opsBefore.map((o: any) => o.state)).toEqual(["QUEUED"]);
    const acc = (await khanh.get("/api/v1/ad-accounts/acc_meta_hcm")).json().data;
    expect(acc.queued_operations).toBe(1);
    expect((await lan.post("/api/v1/ad-accounts/acc_meta_hcm/revoke-write", { reason: "Không đủ quyền quản trị", version: acc.version }, idem("rw"))).statusCode).toBe(403);
    expect((await khanh.post("/api/v1/ad-accounts/acc_meta_hcm/revoke-write", { reason: "Phiên bản cũ", version: acc.version + 9 }, idem("rw"))).statusCode).toBe(409);
    const r = await khanh.post("/api/v1/ad-accounts/acc_meta_hcm/revoke-write", { reason: "Tạm khoá quyền ghi để rà soát", version: acc.version }, idem("rw"));
    expect(r.statusCode).toBe(200);
    expect(r.json().data.cancelled_operations).toHaveLength(1);
    expect(r.json().data.plans).toEqual([{ id: planId, state: "cancelled" }]);
    await t.drain();
    const op = (await rows("SELECT state, error_code FROM action_operations WHERE plan_id = $1", [planId]))[0];
    expect(op).toMatchObject({ state: "CANCELLED", error_code: "WRITE_REVOKED" });
    expect((await rows("SELECT state FROM action_plans WHERE id = $1", [planId]))[0].state).toBe("cancelled");
    expect((await rows("SELECT state FROM recommendations WHERE id = 'rec_hcm_pause_ad'"))[0].state).toBe("cancelled");
    const platform = await t.db.system.query<{ state: { status: string } }>("SELECT state FROM demo_platform_state WHERE provider = 'meta' AND external_id = 'meta-cmp-meta_hcm_lead-s2-a1'");
    expect(platform.rows[0].state.status).toBe("active");
    const audit = await rows("SELECT action FROM audit_events WHERE object_id = 'acc_meta_hcm' AND action = 'account.write_revoked'");
    expect(audit).toHaveLength(1);
    // Read-only vẫn xem dữ liệu trong quyền
    const after = await minhanh.get("/api/v1/ad-accounts/acc_meta_hcm");
    expect(after.statusCode).toBe(200);
    expect(after.json().data.access).toBe("read");
    expect(after.json().data.capabilities.find((c: any) => c.key === "update_budget").usable).toBe(false);
    expect(after.json().data.can_revoke_write_reason).toContain("quản trị");
    expect((await khanh.get("/api/v1/ad-accounts/acc_meta_hcm")).json().data.can_revoke_write_reason).toContain("chỉ đọc");
    // T28: đề xuất mới trên tài khoản vừa bị thu hồi ghi không duyệt được
    const rec2 = await proposeBudget("cmp_meta_hcm_lead", 9, "600000", "650000");
    const blocked = await minhanh.post("/api/v1/approvals", { proposal_id: rec2.id, decision: "approve", payload_hash: rec2.payload_hash }, idem("apv"));
    expect(blocked.statusCode).toBe(422);
    expect(blocked.json().error.code).toBe("CAPABILITY_UNAVAILABLE");
  });

  it("ngắt kết nối Google: 3 tài khoản thu hồi, thao tác chưa gửi bị huỷ, nguồn ngắt; dữ liệu vẫn xem được", async () => {
    const rec = (await minhanh.get("/api/v1/recommendations/rec_google_keywords")).json().data;
    const apv = await minhanh.post("/api/v1/approvals", { proposal_id: "rec_google_keywords", decision: "approve", payload_hash: rec.payload_hash }, idem("apv"));
    expect(apv.statusCode).toBe(202);
    const planId = apv.json().data.operation_id;
    const r = await khanh.post("/api/v1/connections/conn_google/disconnect", { reason: "Đổi tài khoản quản lý MCC" }, idem("dc"));
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.accounts.map((a: any) => a.id).sort()).toEqual(["acc_gg_academy", "acc_gg_search", "acc_gg_yt"]);
    expect(d.cancelled_operations).toHaveLength(5);
    expect(d.data_sources_disconnected).toContain("src_google");
    await t.drain();
    expect((await rows("SELECT state FROM action_plans WHERE id = $1", [planId]))[0].state).toBe("cancelled");
    expect((await rows("SELECT count(*)::int AS n FROM action_operations WHERE plan_id = $1 AND state = 'CANCELLED'", [planId]))[0].n).toBe(5);
    const read = await minhanh.get("/api/v1/ad-accounts/acc_gg_search");
    expect(read.statusCode).toBe(200);
    expect(read.json().data.connection_state).toBe("revoked");
    const q = (await lan.get("/api/v1/data-quality")).json().data;
    expect(q.sources.find((s: any) => s.id === "src_google").state).toBe("disconnected");
    expect((await khanh.post("/api/v1/connections/conn_google/disconnect", { reason: "Bấm lại lần nữa" }, idem("dc"))).statusCode).toBe(409);
  });
});
