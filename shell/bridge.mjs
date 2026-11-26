/**
 * Phía vỏ của hợp đồng cầu nối (docs/BRIDGE_CONTRACT.md): ký assertion SSO, token summary, gọi API của app.
 * Chỉ gọi 127.0.0.1 tới cổng API trong registry; không theo redirect; giới hạn kích thước và thời gian.
 */
import { createHmac, randomBytes } from "node:crypto";
import http from "node:http";

const b64url = (buf) => Buffer.from(buf).toString("base64url");

export function signAssertion(secret, { aud, email, ttl = 60, now = Date.now() }) {
  const iat = Math.floor(now / 1000);
  const payload = b64url(JSON.stringify({ v: 1, aud, email, iat, exp: iat + ttl, jti: randomBytes(16).toString("hex") }));
  const sig = b64url(createHmac("sha256", secret).update(payload).digest());
  return `${payload}.${sig}`;
}

export function summaryToken(secret, moduleId) {
  return createHmac("sha256", secret).update(`summary:${moduleId}`).digest("hex");
}

const MAX_BYTES = 256 * 1024;

/** Gọi HTTP tới API nội bộ của một app. Trả { status, headers, body (đã parse JSON nếu được), ms }. */
export function callApp(port, { method = "GET", path, headers = {}, body, timeoutMs = 5000, host = "127.0.0.1" }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const req = http.request(
      { host, port, method, path, headers: { accept: "application/json", ...(data ? { "content-type": "application/json", "content-length": data.length } : {}), ...headers } },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on("data", (c) => {
          size += c.length;
          if (size > MAX_BYTES) {
            req.destroy();
            resolve({ status: 0, error: "Phản hồi vượt 256 KiB", ms: Date.now() - started });
          } else chunks.push(c);
        });
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try { json = text ? JSON.parse(text) : null; } catch { json = null; }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: json, text, ms: Date.now() - started });
        });
      }
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error("Hết thời gian chờ")));
    req.on("error", (e) => resolve({ status: 0, error: e.code === "ECONNREFUSED" ? "Không kết nối được (app chưa chạy)" : e.message, ms: Date.now() - started }));
    if (data) req.write(data);
    req.end();
  });
}

const UNITS = new Set(["VND", "count", "percent"]);

/** Kiểm payload summary theo hợp đồng. Trả { ok, value | error }. */
export function validateSummary(body, moduleId) {
  if (!body || typeof body !== "object") return { ok: false, error: "Không phải JSON" };
  if (body.schemaVersion !== "1.0") return { ok: false, error: "schemaVersion khác 1.0" };
  if (body.moduleId !== moduleId) return { ok: false, error: `moduleId ${body.moduleId} không khớp ${moduleId}` };
  if (typeof body.tenantId !== "string" || !body.tenantId) return { ok: false, error: "Thiếu tenantId" };
  if (!Array.isArray(body.metrics) || body.metrics.length > 20) return { ok: false, error: "metrics không hợp lệ" };
  const keys = new Set();
  for (const m of body.metrics) {
    if (!m || typeof m.key !== "string" || keys.has(m.key)) return { ok: false, error: "key chỉ số thiếu hoặc trùng" };
    if (typeof m.label !== "string" || m.label.length > 120) return { ok: false, error: `label ${m.key} không hợp lệ` };
    if (typeof m.value !== "number" || !Number.isFinite(m.value)) return { ok: false, error: `value ${m.key} không phải số` };
    if (!UNITS.has(m.unit)) return { ok: false, error: `unit ${m.key} không hợp lệ` };
    keys.add(m.key);
  }
  const links = Array.isArray(body.links)
    ? body.links.filter((l) => l && typeof l.label === "string" && typeof l.path === "string" && l.path.startsWith("/") && !l.path.startsWith("//")).slice(0, 12)
    : [];
  const okPath = (p) => typeof p === "string" && p.startsWith("/") && !p.startsWith("//") && p.length <= 300;
  const nav = Array.isArray(body.nav)
    ? body.nav
        .filter((g) => g && Array.isArray(g.items))
        .map((g) => ({ group: typeof g.group === "string" ? g.group.slice(0, 60) : "", items: g.items.filter((i) => i && typeof i.label === "string" && okPath(i.path)).map((i) => ({ label: i.label.slice(0, 60), path: i.path })) }))
        .filter((g) => g.items.length)
        .slice(0, 20)
    : [];
  return {
    ok: true,
    value: {
      nav,
      moduleId,
      tenantId: body.tenantId,
      tenantName: typeof body.tenantName === "string" ? body.tenantName.slice(0, 120) : null,
      updatedAt: typeof body.updatedAt === "string" ? body.updatedAt : null,
      metrics: body.metrics.map((m) => ({ key: m.key, label: m.label, value: m.value, unit: m.unit })),
      links,
      access: validateAccess(body.access)
    }
  };
}

/** Tách các Set-Cookie của app; chỉ giữ cookie phiên đúng tên trong registry. */
export function pickSessionCookies(setCookie, cookieName) {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return list.filter((c) => c.split("=")[0].trim() === cookieName);
}

export function approvalsToken(secret, moduleId) {
  return createHmac("sha256", secret).update(`approvals:${moduleId}`).digest("hex");
}

/** Kiểm payload yêu cầu chờ duyệt (BRIDGE_CONTRACT mục 5). */
export function validateApprovals(body, moduleId) {
  if (!body || typeof body !== "object") return { ok: false, error: "Không phải JSON" };
  if (body.schemaVersion !== "1.0" || body.moduleId !== moduleId) return { ok: false, error: "Sai schemaVersion hoặc moduleId" };
  if (!Array.isArray(body.items)) return { ok: false, error: "Thiếu items" };
  const okPath = (p) => typeof p === "string" && p.startsWith("/") && !p.startsWith("//") && p.length <= 300;
  const str = (v, n) => (typeof v === "string" && v.trim() ? v.slice(0, n) : null);
  const iso = (v) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
  const items = body.items.slice(0, 50).flatMap((i) => {
    if (!i || !str(i.id, 120) || !str(i.title, 200) || !okPath(i.path)) return [];
    const dueAt = iso(i.dueAt);
    return [{
      moduleId,
      id: String(i.id).slice(0, 120),
      title: String(i.title).slice(0, 200),
      kind: str(i.kind, 40),
      amountVnd: Number.isFinite(i.amountVnd) ? Math.round(i.amountVnd) : null,
      status: i.status === "overdue" || (dueAt && Date.parse(dueAt) < Date.now()) ? "overdue" : "pending",
      priority: ["high", "medium", "low"].includes(i.priority) ? i.priority : null,
      requester: str(i.requester, 120),
      createdAt: iso(i.createdAt),
      dueAt,
      path: i.path
    }];
  });
  const total = Number.isFinite(body.total) && body.total >= items.length ? Math.round(body.total) : items.length;
  return { ok: true, value: { moduleId, tenantId: typeof body.tenantId === "string" ? body.tenantId : null, total, items } };
}

/** Trường access (BRIDGE_CONTRACT mục 6). Sai dạng → null (vỏ ghi "Chưa khai báo"), không làm hỏng summary. */
export function validateAccess(a) {
  if (!a || typeof a !== "object" || !a.can || typeof a.can !== "object") return null;
  const can = {};
  for (const k of ["read", "create", "approve", "export", "admin"]) {
    if (typeof a.can[k] !== "boolean") return null;
    can[k] = a.can[k];
  }
  const str = (v, n) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null);
  const roles = Array.isArray(a.roles) ? a.roles.flatMap((r) => (r && str(r.label, 80) ? [{ key: str(r.key, 60) ?? "", label: str(r.label, 80) }] : [])).slice(0, 8) : [];
  const sensitive = Array.isArray(a.sensitive) ? a.sensitive.flatMap((x) => (str(x, 60) ? [str(x, 60)] : [])).slice(0, 6) : [];
  const adminPath = typeof a.adminPath === "string" && a.adminPath.startsWith("/") && !a.adminPath.startsWith("//") ? a.adminPath.slice(0, 300) : null;
  return { account: str(a.account, 160), roles, can, mfa: typeof a.mfa === "boolean" ? a.mfa : null, sensitive, adminPath };
}

export function financeToken(secret, moduleId) {
  return createHmac("sha256", secret).update(`finance:${moduleId}`).digest("hex");
}

/** Kiểm payload tài chính (BRIDGE_CONTRACT mục 7). */
export function validateFinance(body, moduleId) {
  if (!body || typeof body !== "object") return { ok: false, error: "Không phải JSON" };
  if (body.schemaVersion !== "1.0" || body.moduleId !== moduleId) return { ok: false, error: "Sai schemaVersion hoặc moduleId" };
  const int = (v) => (Number.isFinite(v) ? Math.round(v) : null);
  const str = (v, n) => (typeof v === "string" && v.trim() ? v.slice(0, n) : null);
  const t = body.totals ?? {};
  const totals = Object.fromEntries(["obligationVnd", "collectedVnd", "receivableVnd", "overdueVnd", "unallocatedVnd"].map((k) => [k, int(t[k])]));
  const months = Array.isArray(body.months) ? body.months.flatMap((m) => (m && /^\d{4}-\d{2}$/.test(m.month) ? [{ month: m.month, obligationVnd: int(m.obligationVnd), collectedVnd: int(m.collectedVnd) }] : [])).sort((a, b) => a.month.localeCompare(b.month)).slice(-12) : [];
  const aging = Array.isArray(body.aging) ? body.aging.flatMap((a) => (a && str(a.label, 60) && int(a.amountVnd) !== null ? [{ key: str(a.key, 40) ?? "", label: str(a.label, 60), amountVnd: int(a.amountVnd), count: int(a.count) ?? 0 }] : [])).slice(0, 10) : [];
  const okPath = (p) => typeof p === "string" && p.startsWith("/") && !p.startsWith("//") && p.length <= 300;
  const TONES = new Set(["success", "info", "warning", "danger", "neutral"]);
  const receivables = Array.isArray(body.receivables) ? body.receivables.slice(0, 50).flatMap((r) => (r && str(r.orderCode, 40) && okPath(r.path) ? [{
    orderCode: str(r.orderCode, 40), customer: str(r.customer, 120), installment: str(r.installment, 60), dueDate: str(r.dueDate, 10),
    amountVnd: int(r.amountVnd), paidVnd: int(r.paidVnd), remainingVnd: int(r.remainingVnd), bucket: str(r.bucket, 60), owner: str(r.owner, 80),
    status: str(r.status, 60), tone: TONES.has(r.tone) ? r.tone : "neutral", path: r.path
  }] : [])) : [];
  return { ok: true, value: { moduleId, tenantId: str(body.tenantId, 120), asOf: str(body.asOf, 10), dataset: str(body.dataset, 40), totals, months, aging, receivables } };
}
