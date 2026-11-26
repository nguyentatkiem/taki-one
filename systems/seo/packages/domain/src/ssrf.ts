/**
 * Chặn SSRF cho crawler/fetcher (docs/01_product.md mục 14, T061-T066):
 * localhost, private, link-local, metadata IP, userinfo URL, scheme lạ, port lạ, host ngoài allowlist,
 * path nhạy cảm (admin/logout/cart/account), URL ký số. Xác thực lại DNS/IP sau mỗi redirect.
 */
export type GuardResult = { ok: true; url: URL } | { ok: false; code: "SCOPE_UNSAFE"; reason: string };

function v4ToInt(ip: string): number | null {
  const p = ip.split(".");
  if (p.length !== 4) return null;
  let n = 0;
  for (const x of p) {
    if (!/^\d{1,3}$/.test(x)) return null;
    const v = Number(x);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n >>> 0;
}

const V4_BLOCKS: [string, number][] = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4], ["255.255.255.255", 32]
];

export function isBlockedIPv4(ip: string): boolean {
  const n = v4ToInt(ip);
  if (n === null) return true;
  return V4_BLOCKS.some(([base, bits]) => {
    const b = v4ToInt(base)!;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (n & mask) === (b & mask);
  });
}

export function isBlockedIPv6(ip: string): boolean {
  const s = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (s === "::" || s === "::1") return true;
  const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isBlockedIPv4(mapped[1]);
  if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(s)) return true; // IPv4-mapped dạng hex: chặn để an toàn
  if (/^f[cd][0-9a-f]{2}:/.test(s)) return true; // unique local fc00::/7
  if (/^fe[89ab][0-9a-f]:/.test(s)) return true; // link-local fe80::/10
  if (/^ff[0-9a-f]{2}:/.test(s)) return true; // multicast
  if (s.startsWith("64:ff9b:")) return true; // NAT64 có thể trỏ nội bộ
  if (s.startsWith("2001:db8:")) return true; // tài liệu
  return false;
}

export function isBlockedIp(ip: string): boolean {
  return ip.includes(":") ? isBlockedIPv6(ip) : isBlockedIPv4(ip);
}

const SENSITIVE_PATH = /(^|\/)(wp-admin|admin|administrator|login|logout|signout|sign-out|cart|checkout|account|my-account|user\/settings|basket|order-received)(\/|$|\?)/i;
const SIGNED_QUERY = /[?&](X-Amz-Signature|X-Goog-Signature|Signature|sig|token|access_token|auth|key)=/i;

export interface FetchScope {
  allowedHosts: string[];
  excludedPaths?: string[];
  allowSensitivePaths?: boolean;
  allowedPorts?: number[];
}

/** Kiểm tra tĩnh (trước DNS). */
export function checkUrl(raw: string, scope: FetchScope): GuardResult {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, code: "SCOPE_UNSAFE", reason: "URL không hợp lệ" };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, code: "SCOPE_UNSAFE", reason: `Scheme ${u.protocol} không được phép` };
  if (u.username || u.password) return { ok: false, code: "SCOPE_UNSAFE", reason: "URL chứa userinfo (user:pass@) bị chặn" };
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return { ok: false, code: "SCOPE_UNSAFE", reason: "Thiếu host" };
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host === "metadata.google.internal") {
    return { ok: false, code: "SCOPE_UNSAFE", reason: `Host nội bộ ${host} bị chặn` };
  }
  const literalIp = /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith("[") || host.includes(":");
  if (literalIp && isBlockedIp(host)) return { ok: false, code: "SCOPE_UNSAFE", reason: `IP ${host} thuộc dải private/loopback/link-local/metadata` };
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return { ok: false, code: "SCOPE_UNSAFE", reason: "Host dạng số nguyên/hex bị chặn" };
  const allowed = scope.allowedHosts.map((h) => h.toLowerCase());
  if (!allowed.includes(host)) return { ok: false, code: "SCOPE_UNSAFE", reason: `Host ${host} ngoài allowlist của site` };
  const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
  if (!(scope.allowedPorts ?? [80, 443]).includes(port)) return { ok: false, code: "SCOPE_UNSAFE", reason: `Port ${port} không được phép` };
  const pathQ = u.pathname + u.search;
  if (!scope.allowSensitivePaths && SENSITIVE_PATH.test(u.pathname)) return { ok: false, code: "SCOPE_UNSAFE", reason: `Đường dẫn nhạy cảm ${u.pathname} không crawl khi chưa có policy chuyên biệt` };
  if (SIGNED_QUERY.test(u.search)) return { ok: false, code: "SCOPE_UNSAFE", reason: "URL ký số/có token không crawl" };
  for (const ex of scope.excludedPaths ?? []) if (ex && pathQ.startsWith(ex)) return { ok: false, code: "SCOPE_UNSAFE", reason: `Nằm trong exclude ${ex}` };
  return { ok: true, url: u };
}

/** Kiểm tra sau DNS: mọi IP phân giải phải là public. Dùng lại sau mỗi redirect (chống DNS rebinding). */
export function checkResolved(host: string, addresses: string[]): GuardResult {
  if (!addresses.length) return { ok: false, code: "SCOPE_UNSAFE", reason: `Không phân giải được ${host}` };
  const bad = addresses.find((a) => isBlockedIp(a));
  if (bad) return { ok: false, code: "SCOPE_UNSAFE", reason: `${host} phân giải tới IP nội bộ ${bad}` };
  return { ok: true, url: new URL(`https://${host}`) };
}
