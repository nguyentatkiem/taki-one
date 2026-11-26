/**
 * Nạp URL an toàn (AC07) với "Internet mô phỏng" trong ứng dụng: KHÔNG gọi mạng thật.
 * Quy trình mỗi bước (kể cả mỗi lần chuyển hướng):
 *   1. checkUrl: chỉ http/https, không kèm thông tin đăng nhập, cổng 80/443, host thuộc allowlist, không localhost/.local/.internal,
 *      IP literal không nội bộ, MỌI IP phân giải (DNS mô phỏng tenant.settings.demo_dns) phải công khai.
 *   2. Ngay trước khi "kết nối": phân giải LẠI (tenant.settings.demo_dns_connect nếu có, mô phỏng DNS đổi giữa chừng) và
 *      kiểm lại IP; khác tập IP đã kiểm hoặc trỏ nội bộ → chặn (chống DNS rebinding).
 *   3. Chỉ khi cả hai bước đạt mới "truy cập" trang mô phỏng (đếm lượt truy cập để kiểm thử: bị chặn thì không tăng).
 * Chuyển hướng tối đa 3 lần; mỗi đích chuyển hướng được kiểm lại từ đầu.
 */
import { checkUrl, isPrivateIp, type UrlCheck } from "@taki/domain";
import { urlRef } from "./g1-common";

export interface DemoPage {
  status: 200 | 301 | 302;
  location?: string;
  content_type?: string;
  body?: string;
}

/** Trang mô phỏng (dữ liệu minh hoạ, không phải tài liệu TAKI thật). Khoá: host + đường dẫn (không query). */
export const DEMO_WEB: Record<string, DemoPage> = {
  "docs.taki.demo/huong-dan-tu-van": {
    status: 200,
    content_type: "text/markdown",
    body: "# Hướng dẫn tư vấn khoá học (trang web minh hoạ)\n\n## §1 Mục đích\nTư vấn viên dùng nguồn đã duyệt khi trả lời học viên.\n\n## §2 Câu hỏi thường gặp\nKhi chưa có thông tin lịch khai giảng, ghi rõ \"Chưa xác nhận\" và hẹn phản hồi lại; không tự đặt ngày.\n"
  },
  "docs.taki.demo/trang-html": {
    status: 200,
    content_type: "text/html",
    body: "<html><head><title>Quy định phòng học</title><script>alert('không chạy')</script></head><body><h1>Quy định phòng học (minh hoạ)</h1><h2>§1 Giờ mở cửa</h2><p>Phòng học mở theo lịch lớp đã đăng ký.</p></body></html>"
  },
  "kb.taki.demo/chuyen-huong-hop-le": { status: 301, location: "https://docs.taki.demo/huong-dan-tu-van" },
  "docs.taki.demo/chuyen-huong-noi-bo": { status: 302, location: "http://intranet.taki.demo/quan-tri" },
  "docs.taki.demo/chuyen-huong-metadata": { status: 302, location: "http://169.254.169.254/latest/meta-data/" },
  "docs.taki.demo/chuyen-huong-localhost": { status: 302, location: "http://localhost:80/noi-bo" },
  "docs.taki.demo/vong-lap-1": { status: 302, location: "https://docs.taki.demo/vong-lap-2" },
  "docs.taki.demo/vong-lap-2": { status: 302, location: "https://docs.taki.demo/vong-lap-3" },
  "docs.taki.demo/vong-lap-3": { status: 302, location: "https://docs.taki.demo/vong-lap-4" },
  "docs.taki.demo/vong-lap-4": { status: 302, location: "https://docs.taki.demo/vong-lap-1" },
  // Các đích nội bộ: nếu bị truy cập là lỗi bảo mật (kiểm thử khẳng định số lượt truy cập = 0)
  "intranet.taki.demo/quan-tri": { status: 200, content_type: "text/plain", body: "Trang quản trị nội bộ (không được phép truy cập)" },
  "169.254.169.254/latest/meta-data/": { status: 200, content_type: "text/plain", body: "metadata" },
  "rebind.taki.demo/tai-lieu": { status: 200, content_type: "text/plain", body: "Nội dung sau DNS rebinding" }
};

/** Số lượt "truy cập" trang mô phỏng theo khoá host+path (chỉ tăng khi đã qua mọi kiểm tra). */
export const DEMO_WEB_HITS = new Map<string, number>();

export interface FetchHop {
  index: number;
  url_ref: string;
  host: string | null;
  ips: string[];
  check: UrlCheck["code"] | "dns_changed" | "connect_private_ip" | "too_many_redirects" | "not_found";
  message: string;
  status: number | null;
}

export interface SafeFetchResult {
  ok: boolean;
  hops: FetchHop[];
  blocked: { code: string; message: string; hop: number; host: string | null } | null;
  final: { url_ref: string; content_type: string; body: string } | null;
}

function pageKey(u: URL): string {
  return `${u.hostname.toLowerCase().replace(/^\[|\]$/g, "")}${u.pathname}`;
}

export function safeFetch(raw: string, opts: { allowlist: string[]; dns: Record<string, string[]>; dnsConnect?: Record<string, string[]>; maxRedirects?: number }): SafeFetchResult {
  const hops: FetchHop[] = [];
  const max = opts.maxRedirects ?? 3;
  let current = raw;
  for (let i = 0; i <= max + 1; i++) {
    if (i > max) {
      hops.push({ index: i, url_ref: urlRef(current), host: null, ips: [], check: "too_many_redirects", message: `Quá ${max} lần chuyển hướng`, status: null });
      return { ok: false, hops, blocked: { code: "too_many_redirects", message: `Quá ${max} lần chuyển hướng`, hop: i, host: null }, final: null };
    }
    const c = checkUrl(current, { allowlist: opts.allowlist, resolve: (h) => opts.dns[h] ?? null });
    if (!c.ok) {
      hops.push({ index: i, url_ref: urlRef(current), host: c.host, ips: c.ips, check: c.code, message: c.message, status: null });
      return { ok: false, hops, blocked: { code: c.code, message: i > 0 ? `Chuyển hướng bước ${i}: ${c.message}` : c.message, hop: i, host: c.host }, final: null };
    }
    // Kiểm lại IP ngay lúc kết nối (DNS có thể đã đổi sau bước kiểm tra)
    const host = c.host!;
    const isLiteral = /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":");
    const connectIps = isLiteral ? [host] : opts.dnsConnect?.[host] ?? opts.dns[host] ?? [];
    const priv = connectIps.filter(isPrivateIp);
    if (!connectIps.length || priv.length) {
      const msg = priv.length ? `${host} phân giải lại lúc kết nối ra địa chỉ nội bộ (${priv.join(", ")})` : `Không phân giải lại được ${host} lúc kết nối`;
      hops.push({ index: i, url_ref: urlRef(current), host, ips: connectIps, check: "connect_private_ip", message: msg, status: null });
      return { ok: false, hops, blocked: { code: "connect_private_ip", message: msg, hop: i, host }, final: null };
    }
    if (connectIps.some((ip) => !c.ips.includes(ip))) {
      const msg = `IP của ${host} đổi giữa lúc kiểm tra và lúc kết nối; dừng để kiểm tra lại`;
      hops.push({ index: i, url_ref: urlRef(current), host, ips: connectIps, check: "dns_changed", message: msg, status: null });
      return { ok: false, hops, blocked: { code: "dns_changed", message: msg, hop: i, host }, final: null };
    }
    const u = new URL(current);
    const key = pageKey(u);
    const page = DEMO_WEB[key];
    DEMO_WEB_HITS.set(key, (DEMO_WEB_HITS.get(key) ?? 0) + 1);
    if (!page) {
      hops.push({ index: i, url_ref: urlRef(current), host, ips: c.ips, check: "not_found", message: "Trang không tồn tại (404 mô phỏng)", status: 404 });
      return { ok: false, hops, blocked: { code: "not_found", message: "Trang không tồn tại (404 mô phỏng)", hop: i, host }, final: null };
    }
    hops.push({ index: i, url_ref: urlRef(current), host, ips: c.ips, check: "ok", message: page.status === 200 ? "Đã tải nội dung" : `Chuyển hướng ${page.status}`, status: page.status });
    if (page.status === 200) return { ok: true, hops, blocked: null, final: { url_ref: urlRef(current), content_type: page.content_type ?? "text/plain", body: page.body ?? "" } };
    current = new URL(page.location ?? "", current).toString();
  }
  return { ok: false, hops, blocked: { code: "too_many_redirects", message: "Quá số lần chuyển hướng", hop: hops.length, host: null }, final: null };
}
