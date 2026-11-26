import type { NextConfig } from "next";

const API_ORIGIN = process.env.API_ORIGIN ?? "http://127.0.0.1:3851";

// Cầu nối TAKI ONE: có TAKI_ONE_ORIGIN thì cho phép nhúng khung từ vỏ; không có thì giữ chặn như cũ (tính lúc build)
const TAKI_ONE_ORIGINS = (process.env.TAKI_ONE_ORIGIN ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const frameHeaders = TAKI_ONE_ORIGINS.length
  ? [{ key: "Content-Security-Policy", value: `frame-ancestors 'self' ${TAKI_ONE_ORIGINS.join(" ")}` }]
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
    return [{ source: "/", destination: "/chat", permanent: false }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
          ...frameHeaders,
          { key: "Permissions-Policy", value: "camera=(self), microphone=(self), display-capture=(self), geolocation=()" }
        ]
      }
    ];
  }
};

export default config;
