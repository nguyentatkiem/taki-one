import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "./globals.css";
import { TakiEmbedRoute } from "@/components/taki-embed";

// Chế độ nhúng TAKI ONE (docs/BRIDGE_CONTRACT.md mục 4): đặt cờ trước lần vẽ đầu tiên
const EMBED_FLAG = 'try{if(window.self!==window.top)document.documentElement.setAttribute("data-taki-embed","1")}catch(e){document.documentElement.setAttribute("data-taki-embed","1")}';

const inter = Inter({ subsets: ["latin", "vietnamese"], variable: "--font-inter", display: "swap" });

export const metadata: Metadata = {
  title: { default: "TAKI ADS AI OS", template: "%s · TAKI ADS AI OS" },
  description: "Quản trị quảng cáo Meta, TikTok, Google từ mục tiêu kinh doanh đến thực thi có kiểm soát",
  icons: { icon: "/favicon.svg" }
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0176D3" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="vi" className={inter.variable} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: EMBED_FLAG }} />
      </head>
      <body className="min-h-screen antialiased">
        {children}
        <TakiEmbedRoute />
      </body>
    </html>
  );
}
