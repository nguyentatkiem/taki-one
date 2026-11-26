import { Suspense } from "react";
import type { Metadata, Viewport } from "next";
import { Be_Vietnam_Pro, Inter } from "next/font/google";
import "./globals.css";
import { TakiEmbedRouteReporter } from "@/components/taki-embed";

const EMBED_FLAG_SCRIPT = 'try{if(window.self!==window.top)document.documentElement.setAttribute("data-taki-embed","1")}catch(e){document.documentElement.setAttribute("data-taki-embed","1")}';

const inter = Inter({ subsets: ["latin", "vietnamese"], variable: "--font-inter", display: "swap" });

// Font của theme TAKI ONE (docs/THEME.md); chỉ được dùng khi nhúng, không tải trước để mở độc lập không tốn thêm
const beVietnam = Be_Vietnam_Pro({ subsets: ["latin", "vietnamese"], weight: ["400", "500", "600", "700", "800"], variable: "--font-bevn", display: "swap", preload: false });

export const metadata: Metadata = {
  title: { default: "TAKI Kho tri thức", template: "%s · TAKI Kho tri thức" },
  description: "Kho tri thức · DNA · SOP: tài liệu có nguồn và phiên bản, DNA có xác nhận, SOP thực thi được, hỏi AI có dẫn nguồn theo quyền",
  icons: { icon: "/favicon.svg" }
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#1260E8", viewportFit: "cover" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="vi" className={`${inter.variable} ${beVietnam.variable}`}>
      <head>
        {/* Chế độ nhúng TAKI ONE (BRIDGE_CONTRACT mục 4): đặt cờ trước lần vẽ đầu tiên */}
        <script dangerouslySetInnerHTML={{ __html: EMBED_FLAG_SCRIPT }} />
      </head>
      <body className="min-h-screen antialiased">
        {children}
        <Suspense fallback={null}><TakiEmbedRouteReporter /></Suspense>
      </body>
    </html>
  );
}
