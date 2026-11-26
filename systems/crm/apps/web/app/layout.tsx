import type { Metadata, Viewport } from "next";
import { Be_Vietnam_Pro, Inter } from "next/font/google";
import "./globals.css";
import { TakiEmbedRoute } from "@/components/taki-embed";

// Chế độ nhúng TAKI ONE (docs/BRIDGE_CONTRACT.md mục 4): script chặn đặt cờ trước lần vẽ đầu tiên, nguyên văn theo hợp đồng
const EMBED_FLAG_SCRIPT = 'try{if(window.self!==window.top)document.documentElement.setAttribute("data-taki-embed","1")}catch(e){document.documentElement.setAttribute("data-taki-embed","1")}';

const inter = Inter({ subsets: ["latin", "vietnamese"], variable: "--font-inter", display: "swap" });

// Font theme TAKI ONE (docs/THEME.md): chỉ dùng khi nhúng; mở độc lập vẫn Inter
const beVietnam = Be_Vietnam_Pro({ subsets: ["latin", "vietnamese"], weight: ["400", "500", "600", "700", "800"], variable: "--font-bvp", display: "swap" });

export const metadata: Metadata = {
  title: { default: "TAKI CRM", template: "%s · TAKI CRM" },
  description: "TAKI CRM & SALES OS: lead, khách hàng 360, pipeline, báo giá có phê duyệt, bàn giao, báo cáo và trợ lý AI có nguồn",
  icons: { icon: "/favicon.svg" }
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#1260E8", viewportFit: "cover" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="vi" className={`${inter.variable} ${beVietnam.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: EMBED_FLAG_SCRIPT }} />
      </head>
      <body className="min-h-screen antialiased">
        <TakiEmbedRoute />
        {children}
      </body>
    </html>
  );
}
