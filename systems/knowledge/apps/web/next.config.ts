import type { NextConfig } from "next";

const API_ORIGIN = process.env.API_ORIGIN ?? "http://127.0.0.1:3911";

const config: NextConfig = {
  transpilePackages: ["@taki/design-system", "@taki/contracts", "@taki/domain"],
  poweredByHeader: false,
  // Ẩn biểu tượng dev của Next.js (đè lên thanh tab điện thoại)
  devIndicators: false,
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
    // Cầu nối TAKI ONE: cho phép vỏ nhúng khung khi có TAKI_ONE_ORIGIN (tính lúc build)
    const shellOrigins = (process.env.TAKI_ONE_ORIGIN ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    const embed = shellOrigins.length > 0;
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
          embed
            ? { key: "Content-Security-Policy", value: `frame-ancestors 'self' ${shellOrigins.join(" ")}` }
            : { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" }
        ]
      }
    ];
  }
};

export default config;
