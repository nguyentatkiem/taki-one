import type { NextConfig } from "next";

const API_ORIGIN = process.env.API_ORIGIN ?? "http://127.0.0.1:3561";

// TAKI ONE nhúng khung: có TAKI_ONE_ORIGIN (lúc build) thì cho phép các origin đó nhúng, không thì giữ DENY
const TAKI_ONE_ORIGINS = (process.env.TAKI_ONE_ORIGIN ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const FRAME_HEADERS = TAKI_ONE_ORIGINS.length
  ? [{ key: "Content-Security-Policy", value: `frame-ancestors 'self' ${TAKI_ONE_ORIGINS.join(" ")}` }]
  : [{ key: "X-Frame-Options", value: "DENY" }];

const config: NextConfig = {
  transpilePackages: ["@taki/design-system", "@taki/contracts", "@taki/domain"],
  poweredByHeader: false,
  async rewrites() {
    // Cùng origin để cookie phiên httpOnly hoạt động; API thật nằm ở apps/api
    return [{ source: "/api/v1/:path*", destination: `${API_ORIGIN}/api/v1/:path*` }];
  },
  async redirects() {
    return [{ source: "/", destination: "/overview", permanent: false }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
          ...FRAME_HEADERS
        ]
      }
    ];
  }
};

export default config;
