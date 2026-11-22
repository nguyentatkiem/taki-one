/**
 * CMS adapter: DemoCms (giả lập WordPress trên bảng demo_remote_posts, có tiêm lỗi timeout/rate limit/draft-only)
 * và WordPressRest (live, R07). Live adapter chỉ được dùng khi LIVE_WORDPRESS_ENABLED=true, có secret và
 * capability đã kiểm chứng; mặc định capability seo_plugin_fields là unknown.
 */
import { RemoteConflictError, RemoteRateLimitError, RemoteRejectedError, RemoteTimeoutError, type CapabilityReport, type CmsAdapter, type CmsWritePayload, type HealthReport, type RemotePost } from "./types";

export type DemoFault = "timeout_after_commit" | "timeout_before_commit" | "rate_limit" | "draft_only" | "server_error";

export interface DemoCmsStore {
  list(siteId: string): Promise<RemotePost[]>;
  get(siteId: string, remoteId: string): Promise<RemotePost | null>;
  insert(siteId: string, p: RemotePost): Promise<void>;
  update(siteId: string, p: RemotePost): Promise<void>;
  nextId(siteId: string): Promise<string>;
  /** Lấy và tiêu thụ một lần lỗi đã tiêm (remaining--). */
  takeFault(siteId: string): Promise<DemoFault | null>;
  now(): string;
}

export class DemoCmsAdapter implements CmsAdapter {
  provider = "wordpress";
  mode = "demo" as const;
  safeRetryCreate = true;
  constructor(private store: DemoCmsStore, private siteId: string, private domain: string) {}

  async capabilities(): Promise<CapabilityReport[]> {
    return [
      { capability: "posts.create_draft", status: "supported", api_version: "wp/v2 (giả lập)", documentation_ref: "R07", note: null },
      { capability: "posts.publish", status: "supported", api_version: "wp/v2 (giả lập)", documentation_ref: "R07", note: null },
      { capability: "posts.schedule", status: "supported", api_version: "wp/v2 (giả lập)", documentation_ref: "R07", note: null },
      { capability: "remote_marker.meta", status: "supported", api_version: null, documentation_ref: null, note: "Marker ghi vào post meta để đối soát" },
      { capability: "seo_plugin_fields.write", status: "unknown", api_version: null, documentation_ref: "R07", note: "Chưa xác minh plugin SEO" }
    ];
  }

  async health(): Promise<HealthReport> {
    return { status: "healthy", checked_at: this.store.now(), detail: "CMS giả lập trong demo mode", limitations: ["Không ghi website thật"] };
  }

  async findByMarker(marker: string) {
    return (await this.store.list(this.siteId)).filter((p) => p.marker === marker && p.status !== "trash");
  }

  async read(remoteId: string) {
    return this.store.get(this.siteId, remoteId);
  }

  async findBySlug(slug: string) {
    return (await this.store.list(this.siteId)).find((p) => p.slug === slug && p.status !== "trash") ?? null;
  }

  private async fault(): Promise<DemoFault | null> {
    return this.store.takeFault(this.siteId);
  }

  async create(payload: CmsWritePayload, marker: string) {
    const f = await this.fault();
    if (f === "rate_limit") throw new RemoteRateLimitError(60);
    if (f === "server_error") throw new RemoteRejectedError(500, "CMS lỗi 500");
    if (f === "timeout_before_commit") throw new RemoteTimeoutError("after_send", "Timeout sau khi gửi (CMS thực ra chưa tạo)");
    if (f === "draft_only" && payload.status !== "draft") throw new RemoteRejectedError(403, "Tài khoản CMS chỉ có quyền tạo bản nháp");
    const remote_id = await this.store.nextId(this.siteId);
    await this.store.insert(this.siteId, { remote_id, marker, slug: payload.slug, title: payload.title, status: payload.status, body_hash: payload.body_hash, remote_revision: 1, link: `https://${this.domain}/blog/${payload.slug}/`, modified_at: this.store.now(), modified_by: "taki-gateway" });
    if (f === "timeout_after_commit") throw new RemoteTimeoutError("after_send", "Timeout sau khi gửi (CMS thực ra đã tạo bài)");
    return { remote_id, accepted: true as const };
  }

  async update(remoteId: string, payload: CmsWritePayload, expectedRevision: number | null) {
    const f = await this.fault();
    if (f === "rate_limit") throw new RemoteRateLimitError(60);
    const cur = await this.store.get(this.siteId, remoteId);
    if (!cur) throw new RemoteRejectedError(404, "Bài remote không tồn tại");
    if (expectedRevision !== null && cur.remote_revision !== expectedRevision) throw new RemoteConflictError(expectedRevision, cur.remote_revision);
    const next = { ...cur, title: payload.title, slug: payload.slug, status: payload.status, body_hash: payload.body_hash, remote_revision: cur.remote_revision + 1, modified_at: this.store.now(), modified_by: "taki-gateway" };
    await this.store.update(this.siteId, next);
    if (f === "timeout_after_commit") throw new RemoteTimeoutError("after_send");
    return { remote_id: remoteId, accepted: true as const, remote_revision: next.remote_revision };
  }
}

/**
 * Live WordPress REST (R07). Dùng application password qua secret resolver; không ghi trường SEO plugin
 * khi capability chưa được xác minh. Marker lưu ở meta "taki_marker" (cần plugin/đăng ký meta trên site).
 * Trạng thái: CHƯA kiểm chứng với site thật; capability trả unknown cho tới khi contract test chạy.
 */
export class WordPressRestAdapter implements CmsAdapter {
  provider = "wordpress";
  mode = "live" as const;
  safeRetryCreate = false;
  constructor(private baseUrl: string, private auth: () => Promise<string>, private now: () => string, private timeoutMs = 30_000) {}

  private async call(method: string, path: string, body?: unknown): Promise<any> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    let sent = false;
    try {
      const res = await fetch(`${this.baseUrl.replace(/\/$/, "")}/wp-json/wp/v2${path}`, {
        method,
        headers: { authorization: await this.auth(), "content-type": "application/json", accept: "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctl.signal
      });
      sent = true;
      if (res.status === 429) throw new RemoteRateLimitError(Number(res.headers.get("retry-after") ?? 60));
      if (!res.ok) throw new RemoteRejectedError(res.status, `WordPress trả HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      if ((e as Error).name === "AbortError") throw new RemoteTimeoutError(sent || method !== "GET" ? "after_send" : "before_send");
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  private toPost(p: any): RemotePost {
    return { remote_id: String(p.id), marker: p.meta?.taki_marker ?? null, slug: p.slug, title: p.title?.rendered ?? "", status: p.status, body_hash: p.meta?.taki_body_hash ?? "", remote_revision: Number(p.meta?.taki_revision ?? 0), link: p.link, modified_at: p.modified_gmt ? `${p.modified_gmt}Z` : this.now(), modified_by: String(p.author ?? "") };
  }

  async capabilities(): Promise<CapabilityReport[]> {
    return ["posts.create_draft", "posts.publish", "posts.schedule", "remote_marker.meta", "seo_plugin_fields.write"].map((c) => ({ capability: c, status: "unknown" as const, api_version: "wp/v2", documentation_ref: "R07", note: "Cần contract test trên site được cấp quyền" }));
  }

  async health(): Promise<HealthReport> {
    try {
      await this.call("GET", "/posts?per_page=1&context=edit");
      return { status: "healthy", checked_at: this.now(), detail: "Đọc được posts (context=edit)", limitations: ["Marker cần meta taki_marker được đăng ký"] };
    } catch (e) {
      return { status: e instanceof RemoteRejectedError && e.status === 401 ? "needs_reauth" : "down", checked_at: this.now(), detail: (e as Error).message, limitations: [] };
    }
  }

  async findByMarker(marker: string) {
    try {
      const rows = await this.call("GET", `/posts?context=edit&status=any&meta_key=taki_marker&meta_value=${encodeURIComponent(marker)}`);
      return (rows as any[]).map((p) => this.toPost(p));
    } catch {
      return null;
    }
  }

  async read(remoteId: string) {
    try {
      return this.toPost(await this.call("GET", `/posts/${encodeURIComponent(remoteId)}?context=edit`));
    } catch {
      return null;
    }
  }

  async findBySlug(slug: string) {
    const rows = await this.call("GET", `/posts?context=edit&status=any&slug=${encodeURIComponent(slug)}`);
    return (rows as any[])[0] ? this.toPost((rows as any[])[0]) : null;
  }

  async create(payload: CmsWritePayload, marker: string) {
    const p = await this.call("POST", "/posts", { title: payload.title, slug: payload.slug, status: payload.status, content: payload.body_html ?? "", date_gmt: payload.scheduled_utc ?? undefined, meta: { taki_marker: marker, taki_body_hash: payload.body_hash, taki_revision: 1 } });
    return { remote_id: String(p.id), accepted: true as const };
  }

  async update(remoteId: string, payload: CmsWritePayload, expectedRevision: number | null) {
    const cur = await this.read(remoteId);
    if (!cur) throw new RemoteRejectedError(404, "Không đọc được bài remote");
    if (expectedRevision !== null && cur.remote_revision !== expectedRevision) throw new RemoteConflictError(expectedRevision, cur.remote_revision);
    await this.call("POST", `/posts/${encodeURIComponent(remoteId)}`, { title: payload.title, slug: payload.slug, status: payload.status, content: payload.body_html ?? "", meta: { taki_body_hash: payload.body_hash, taki_revision: cur.remote_revision + 1 } });
    return { remote_id: remoteId, accepted: true as const, remote_revision: cur.remote_revision + 1 };
  }
}
