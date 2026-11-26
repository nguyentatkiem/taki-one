import type { NextConfig } from "next";

const API_ORIGIN = process.env.API_ORIGIN ?? "http://127.0.0.1:3791";

/** Cầu nối TAKI ONE: có TAKI_ONE_ORIGIN (lúc build) thì cho vỏ nhúng khung; không có thì chặn nhúng như cũ. */
const SHELL_ORIGINS = (process.env.TAKI_ONE_ORIGIN ?? "").split(",").map((o) => o.trim().replace(/\/+$/, "")).filter((o) => /^https?:\/\/[^\s;,]+$/.test(o));
const FRAME_HEADERS = SHELL_ORIGINS.length
  ? [{ key: "Content-Security-Policy", value: `frame-ancestors 'self' ${SHELL_ORIGINS.join(" ")}` }]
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
          ...FRAME_HEADERS,
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" }
        ]
      }
    ];
  }
};

export default config;
