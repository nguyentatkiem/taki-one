import type { NextConfig } from "next";

const API_ORIGIN = process.env.API_ORIGIN ?? "http://127.0.0.1:3871";

// Cầu nối TAKI ONE: có TAKI_ONE_ORIGIN thì cho phép vỏ nhúng khung (tính lúc build); không có thì giữ chặn nhúng như cũ
const SHELL_ORIGINS = (process.env.TAKI_ONE_ORIGIN ?? "").split(",").map((x) => x.trim()).filter((x) => /^https?:\/\/[^\s;,]+$/.test(x));
const EMBED_HEADERS = SHELL_ORIGINS.length
  ? [{ key: "Content-Security-Policy", value: `frame-ancestors 'self' ${SHELL_ORIGINS.join(" ")}` }]
  : [
      { key: "X-Frame-Options", value: "SAMEORIGIN" },
      { key: "Content-Security-Policy", value: "frame-ancestors 'self'" }
    ];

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
          ...EMBED_HEADERS,
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" }
        ]
      }
    ];
  }
};

export default config;
