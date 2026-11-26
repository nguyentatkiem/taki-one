import type { NextConfig } from "next";

const API_ORIGIN = process.env.API_ORIGIN ?? "http://127.0.0.1:3871";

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
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" }
        ]
      }
    ];
  }
};

export default config;
