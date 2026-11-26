import type { NextConfig } from "next";

const API_ORIGIN = process.env.API_ORIGIN ?? "http://127.0.0.1:3891";

// TAKI ONE nhúng app trong khung: chỉ khi có TAKI_ONE_ORIGIN (đọc lúc build) mới bỏ X-Frame-Options và mở frame-ancestors cho origin của vỏ.
const ONE_ORIGINS = (process.env.TAKI_ONE_ORIGIN ?? "").split(",").map((s) => s.trim()).filter((s) => /^https?:\/\/[^\s;,]+$/.test(s));
const frameHeaders = ONE_ORIGINS.length
  ? [{ key: "Content-Security-Policy", value: `frame-ancestors 'self' ${ONE_ORIGINS.join(" ")}` }]
  : [{ key: "X-Frame-Options", value: "DENY" }];

const config: NextConfig = {
  transpilePackages: ["@taki/design-system", "@taki/contracts", "@taki/domain"],
  poweredByHeader: false,
  // Không sinh AGENTS.md trong apps/web
  agentRules: false,
  async rewrites() {
    // Cùng origin để cookie phiên httpOnly hoạt động; API thật nằm ở apps/api
    return [{ source: "/api/v1/:path*", destination: `${API_ORIGIN}/api/v1/:path*` }];
  },
  async redirects() {
    return [{ source: "/", destination: "/dashboard", permanent: false }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
          ...frameHeaders,
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" }
        ]
      }
    ];
  }
};

export default config;
