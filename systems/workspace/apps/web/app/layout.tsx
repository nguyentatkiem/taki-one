import type { Metadata, Viewport } from "next";
import { Be_Vietnam_Pro, Inter } from "next/font/google";
import "./globals.css";
import { TakiEmbedBridge } from "@/components/taki-embed";

const inter = Inter({ subsets: ["latin", "vietnamese"], variable: "--font-inter", display: "swap" });

const beVietnam = Be_Vietnam_Pro({ subsets: ["latin", "vietnamese"], weight: ["400", "500", "600", "700", "800"], variable: "--font-bvp", display: "swap" });

export const metadata: Metadata = {
  title: { default: "TAKI WORKSPACE", template: "%s · TAKI WORKSPACE" },
  description: "Không gian làm việc nội bộ: chat, bảng tin, tệp, công việc, lịch họp, hiệu suất và trợ lý AI có nguồn",
  icons: { icon: "/favicon.svg" }
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#1260E8", viewportFit: "cover" };

const TAKI_EMBED_SCRIPT = 'try{if(window.self!==window.top)document.documentElement.setAttribute("data-taki-embed","1")}catch(e){document.documentElement.setAttribute("data-taki-embed","1")}';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="vi" className={`${inter.variable} ${beVietnam.variable}`} suppressHydrationWarning>
      <head>
        {/* Chế độ nhúng TAKI ONE (BRIDGE_CONTRACT mục 4): đặt cờ trước lần vẽ đầu tiên */}
        <script dangerouslySetInnerHTML={{ __html: TAKI_EMBED_SCRIPT }} />
      </head>
      <body className="min-h-screen antialiased">
        <TakiEmbedBridge />
        {children}
      </body>
    </html>
  );
}
