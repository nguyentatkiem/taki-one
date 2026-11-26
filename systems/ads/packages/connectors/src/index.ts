/**
 * Adapter nền tảng (đặc tả mục 7). Interface chung nhưng payload riêng từng nền tảng.
 * Demo adapter không gọi mạng, trả kết quả tái tạo được và có fault injection.
 * Live adapter chỉ bật khi cấu hình tường minh + capability đã xác minh; ở bản này chưa triển khai
 * endpoint thật (không invent endpoint), nên luôn trả CAPABILITY_UNAVAILABLE.
 */
import type { CapabilityKey, CapabilityState, Platform } from "@taki/contracts";
import type { ExecuteOutcome } from "@taki/domain";

export type AdapterErrorClass = "auth" | "permissions" | "rate_limit" | "validation" | "transient" | "policy" | "unknown";

export interface AdapterAccount { external_id: string; name: string; currency: string; timezone: string }
export interface CapabilityResult { api_version: string; capabilities: Record<CapabilityKey, { state: CapabilityState; reason: string }> }
export interface PlatformActionRequest {
  op_kind: string;
  external_id: string; // id đối tượng trên nền tảng
  desired: Record<string, unknown>;
  idempotency_token: string;
}

/** Kho trạng thái phía "nền tảng" cho demo adapter (bảng demo_platform_state). */
export interface DemoPlatformStore {
  get(provider: string, externalId: string): Promise<{ state: Record<string, unknown>; faults: Record<string, unknown> } | null>;
  put(provider: string, externalId: string, state: Record<string, unknown>, faults: Record<string, unknown>): Promise<void>;
}

export interface PlatformAdapter {
  provider: Platform;
  mode: "demo" | "live";
  discoverAccounts(): Promise<AdapterAccount[]>;
  getCapabilities(externalAccountId: string): Promise<CapabilityResult>;
  validateAction(req: PlatformActionRequest): Promise<{ ok: boolean; errors: string[] }>;
  executeAction(req: PlatformActionRequest): Promise<ExecuteOutcome>;
  reconcileAction(req: PlatformActionRequest): Promise<Record<string, unknown> | null>;
  revoke(): Promise<void>;
}

const HIERARCHY_FIELDS: Record<Platform, string[]> = {
  meta: ["daily_budget_minor", "status"],
  tiktok: ["daily_budget_minor", "status"],
  google: ["daily_budget_minor", "status"]
};

/** Demo adapter: mỗi nền tảng có tên trường và lỗi riêng, không dùng chung payload. */
export class DemoAdapter implements PlatformAdapter {
  readonly mode = "demo" as const;
  constructor(readonly provider: Platform, private store: DemoPlatformStore, private accounts: AdapterAccount[] = []) {}

  async discoverAccounts() {
    return this.accounts;
  }

  async getCapabilities(): Promise<CapabilityResult> {
    throw new Error("Demo adapter đọc capability từ capability_snapshots đã seed; probe dùng probeDemoCapabilities()");
  }

  async validateAction(req: PlatformActionRequest) {
    const errors: string[] = [];
    const allowed = HIERARCHY_FIELDS[this.provider];
    for (const k of Object.keys(req.desired)) if (!allowed.includes(k)) errors.push(`${this.provider} không hỗ trợ trường ${k}`);
    if ("daily_budget_minor" in req.desired) {
      const v = Number(req.desired.daily_budget_minor);
      const min = this.provider === "google" ? 10_000 : this.provider === "tiktok" ? 50_000 : 25_000; // ngưỡng minh hoạ của demo
      if (!Number.isFinite(v) || v < min) errors.push(`Ngân sách ngày dưới mức tối thiểu minh hoạ của ${this.provider}`);
    }
    return { ok: errors.length === 0, errors };
  }

  async executeAction(req: PlatformActionRequest): Promise<ExecuteOutcome> {
    const cur = await this.store.get(this.provider, req.external_id);
    if (!cur) return { kind: "rejected", error_class: "validation", message: "Không tìm thấy đối tượng trên nền tảng (demo)" };
    const faults = { ...cur.faults };
    if (faults.rate_limit_once) {
      delete faults.rate_limit_once;
      await this.store.put(this.provider, req.external_id, cur.state, faults);
      return { kind: "rate_limited", retry_after_s: 2 };
    }
    const increasing = "daily_budget_minor" in req.desired && Number(req.desired.daily_budget_minor) > Number(cur.state.daily_budget_minor ?? 0);
    if (faults.reject_increase && increasing) return { kind: "rejected", error_class: faults.reject_increase as "permissions", message: "Nền tảng từ chối tăng ngân sách (demo fault)" };
    if (faults.reject_pause && req.desired.status === "paused") return { kind: "rejected", error_class: "permissions", message: "Nền tảng từ chối: thiếu quyền trên mẫu này (demo fault)" };
    const next: Record<string, unknown> = { ...cur.state, ...req.desired, last_idempotency_token: req.idempotency_token };
    if (req.op_kind === "CREATE_CAMPAIGN") next.review_status = "pending_review";
    if (faults.timeout_after_apply) {
      // Áp dụng phía nền tảng rồi mới "mất kết nối": worker phải đối soát, không gửi lại mù
      delete faults.timeout_after_apply;
      await this.store.put(this.provider, req.external_id, next, faults);
      return { kind: "timeout" };
    }
    await this.store.put(this.provider, req.external_id, next, faults);
    return { kind: "accepted", receipt: `demo-${this.provider}-${req.idempotency_token.slice(-8)}`, pending_review: req.op_kind === "CREATE_CAMPAIGN" };
  }

  async reconcileAction(req: PlatformActionRequest) {
    const cur = await this.store.get(this.provider, req.external_id);
    return cur ? cur.state : null;
  }

  async revoke() {
    /* demo: không có token để thu hồi */
  }
}

/** Live adapter: bộ khung có cổng cấu hình. Chưa có endpoint nào được triển khai ở bản này. */
export class LiveAdapterNotVerified implements PlatformAdapter {
  readonly mode = "live" as const;
  constructor(readonly provider: Platform) {}
  private fail(): never {
    throw Object.assign(new Error(`Live adapter ${this.provider} chưa được triển khai và nghiệm thu. Cần xác minh API version, quyền và contract test trước khi bật.`), { code: "CAPABILITY_UNAVAILABLE" });
  }
  async discoverAccounts(): Promise<AdapterAccount[]> { return this.fail(); }
  async getCapabilities(): Promise<CapabilityResult> { return this.fail(); }
  async validateAction(): Promise<{ ok: boolean; errors: string[] }> { return this.fail(); }
  async executeAction(): Promise<ExecuteOutcome> { return this.fail(); }
  async reconcileAction(): Promise<Record<string, unknown> | null> { return this.fail(); }
  async revoke(): Promise<void> { return this.fail(); }
}

export interface AdapterConfig {
  appMode: "demo" | "live";
  liveEnabled: Record<Platform, boolean>;
}

/**
 * Chọn adapter. Live chỉ được chọn khi APP_MODE=live VÀ cờ LIVE_<PROVIDER>_ENABLED=true.
 * Thấy token trong môi trường không tự bật live.
 */
export function selectAdapter(provider: Platform, cfg: AdapterConfig, store: DemoPlatformStore): PlatformAdapter {
  if (cfg.appMode === "live" && cfg.liveEnabled[provider]) return new LiveAdapterNotVerified(provider);
  return new DemoAdapter(provider, store);
}

/** Probe capability của demo: trả theo trạng thái kết nối, không giả "supported" khi chưa biết. */
export function probeDemoCapabilities(provider: Platform, connectionState: string, grantedScopes: string[]): CapabilityResult["capabilities"] {
  const write = grantedScopes.some((s) => /write|management/.test(s));
  const expired = connectionState === "expired" || connectionState === "revoked";
  const st = (ok: boolean, reason: string): { state: CapabilityState; reason: string } => (expired ? { state: "requires_access", reason: "Token hết hạn hoặc đã thu hồi" } : ok ? { state: "supported", reason: "Đã kiểm tra trên tài khoản demo" } : { state: "requires_access", reason });
  return {
    read_insights: st(true, ""),
    read_entities: st(true, ""),
    create_campaign: st(write, "Chưa cấp quyền ghi"),
    update_budget: st(write, "Chưa cấp quyền ghi"),
    pause_entity: st(write, "Chưa cấp quyền ghi"),
    create_creative: st(write, "Chưa cấp quyền ghi"),
    upload_conversion: { state: "unknown", reason: provider === "google" ? "Cần xác minh cơ chế offline conversion hiện hành (Data Manager API)" : "Cần xác minh API sự kiện và sự đồng ý" },
    manage_rules: { state: provider === "tiktok" ? "unknown" : "unsupported", reason: provider === "tiktok" ? "Cần kiểm tra Automated Rules API và điều kiện use case" : "Không dùng ở bản đầu" },
    retrieve_recommendations: { state: "unsupported", reason: "Không dùng ở bản đầu" }
  };
}

/** Danh sách tài khoản demo trả về sau "uỷ quyền" (không gọi mạng). */
export const DEMO_DISCOVERABLE_ACCOUNTS: Record<Platform, AdapterAccount[]> = {
  meta: [
    { external_id: "act_demo_100004", name: "TAKI Meta · Đà Nẵng (mới)", currency: "VND", timezone: "Asia/Ho_Chi_Minh" },
    { external_id: "act_demo_100005", name: "TAKI Meta · Thử nghiệm", currency: "VND", timezone: "Asia/Ho_Chi_Minh" }
  ],
  tiktok: [{ external_id: "tt_demo_700004", name: "TAKI TikTok · Livestream (mới)", currency: "VND", timezone: "Asia/Ho_Chi_Minh" }],
  google: [{ external_id: "gg-demo-301-0004", name: "TAKI Google · Demand Gen (mới)", currency: "VND", timezone: "Asia/Ho_Chi_Minh" }]
};
