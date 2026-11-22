import { describe, expect, it } from "vitest";
import { DemoAdapter, LiveAdapterNotVerified, probeDemoCapabilities, selectAdapter, type DemoPlatformStore } from "./index";

function memStore(init: Record<string, { state: Record<string, unknown>; faults: Record<string, unknown> }>): DemoPlatformStore {
  const m = new Map(Object.entries(init));
  return {
    async get(p, e) {
      return m.get(`${p}:${e}`) ?? null;
    },
    async put(p, e, state, faults) {
      m.set(`${p}:${e}`, { state, faults });
    }
  };
}

describe("Adapter nền tảng", () => {
  it("live chỉ được chọn khi APP_MODE=live và cờ nền tảng bật; thấy token không tự bật", () => {
    const store = memStore({});
    expect(selectAdapter("meta", { appMode: "demo", liveEnabled: { meta: true, tiktok: false, google: false } }, store).mode).toBe("demo");
    expect(selectAdapter("meta", { appMode: "live", liveEnabled: { meta: false, tiktok: false, google: false } }, store).mode).toBe("demo");
    expect(selectAdapter("meta", { appMode: "live", liveEnabled: { meta: true, tiktok: false, google: false } }, store)).toBeInstanceOf(LiveAdapterNotVerified);
  });

  it("live adapter chưa nghiệm thu luôn từ chối, không giả là đã kết nối", async () => {
    await expect(new LiveAdapterNotVerified("google").executeAction()).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
  });

  it("timeout sau khi áp dụng: trả timeout nhưng trạng thái nền tảng đã đổi (để đối soát)", async () => {
    const store = memStore({ "google:c1": { state: { daily_budget_minor: "100000", status: "active" }, faults: { timeout_after_apply: true } } });
    const a = new DemoAdapter("google", store);
    const req = { op_kind: "UPDATE_DAILY_BUDGET", external_id: "c1", desired: { daily_budget_minor: "120000" }, idempotency_token: "op1:1" };
    expect(await a.executeAction(req)).toEqual({ kind: "timeout" });
    expect((await a.reconcileAction(req))?.daily_budget_minor).toBe("120000");
    // Fault chỉ xảy ra một lần
    expect((await a.executeAction(req)).kind).toBe("accepted");
  });

  it("rate limit một lần rồi chấp nhận; từ chối tăng ngân sách theo fault", async () => {
    const store = memStore({ "tiktok:t1": { state: { daily_budget_minor: "300000" }, faults: { rate_limit_once: true } }, "meta:m1": { state: { daily_budget_minor: "100000" }, faults: { reject_increase: "permissions" } } });
    const t = new DemoAdapter("tiktok", store);
    const r1 = await t.executeAction({ op_kind: "UPDATE_DAILY_BUDGET", external_id: "t1", desired: { daily_budget_minor: "320000" }, idempotency_token: "x:1" });
    expect(r1.kind).toBe("rate_limited");
    expect((await t.executeAction({ op_kind: "UPDATE_DAILY_BUDGET", external_id: "t1", desired: { daily_budget_minor: "320000" }, idempotency_token: "x:2" })).kind).toBe("accepted");
    const m = new DemoAdapter("meta", store);
    expect((await m.executeAction({ op_kind: "UPDATE_DAILY_BUDGET", external_id: "m1", desired: { daily_budget_minor: "150000" }, idempotency_token: "y:1" })).kind).toBe("rejected");
    expect((await m.executeAction({ op_kind: "UPDATE_DAILY_BUDGET", external_id: "m1", desired: { daily_budget_minor: "90000" }, idempotency_token: "y:2" })).kind).toBe("accepted");
  });

  it("payload riêng từng nền tảng: trường không hỗ trợ bị từ chối ở validate", async () => {
    const a = new DemoAdapter("meta", memStore({}));
    const v = await a.validateAction({ op_kind: "X", external_id: "a", desired: { bid_cap: "1" }, idempotency_token: "z" });
    expect(v.ok).toBe(false);
  });

  it("tạo chiến dịch được nền tảng nhận nhưng đang xét duyệt", async () => {
    const store = memStore({ "google:new1": { state: { status: "draft" }, faults: {} } });
    const r = await new DemoAdapter("google", store).executeAction({ op_kind: "CREATE_CAMPAIGN", external_id: "new1", desired: { daily_budget_minor: "2000000", status: "active" }, idempotency_token: "n:1" });
    expect(r).toMatchObject({ kind: "accepted", pending_review: true });
  });

  it("probe: không có quyền ghi → requires_access; token hết hạn → mọi capability requires_access; unknown giữ unknown", () => {
    const ro = probeDemoCapabilities("meta", "healthy", ["ads_read"]);
    expect(ro.update_budget.state).toBe("requires_access");
    expect(ro.read_insights.state).toBe("supported");
    const ex = probeDemoCapabilities("tiktok", "expired", ["report.read", "campaign.write"]);
    expect(ex.read_insights.state).toBe("requires_access");
    expect(probeDemoCapabilities("google", "healthy", ["adwords.write"]).upload_conversion.state).toBe("unknown");
  });
});
