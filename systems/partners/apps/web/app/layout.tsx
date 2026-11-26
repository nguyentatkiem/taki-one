import type { Metadata, Viewport } from "next";
import { Be_Vietnam_Pro, Inter } from "next/font/google";
import "./globals.css";
import { TakiEmbedRoute } from "@/components/taki-embed-route";

const inter = Inter({ subsets: ["latin", "vietnamese"], variable: "--font-inter", display: "swap" });
// Chỉ dùng khi nhúng TAKI ONE (docs/THEME.md); không preload để mở độc lập không tải thêm.
const beVietnam = Be_Vietnam_Pro({ subsets: ["latin", "vietnamese"], weight: ["400", "500", "600", "700", "800"], variable: "--font-be-vietnam", display: "swap", preload: false });

export const metadata: Metadata = {
  title: { default: "TAKI Partner OS", template: "%s · TAKI Partner OS" },
  description: "Đối tác · Cộng tác viên · Affiliate: ghi nhận có bằng chứng, hoa hồng theo tiền thu đã đối soát, sổ bất biến, đối soát và chi trả có kiểm soát",
  icons: { icon: "/favicon.svg" }
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#1260E8", viewportFit: "cover" };

const EMBED_FLAG_SCRIPT = 'try{if(window.self!==window.top)document.documentElement.setAttribute("data-taki-embed","1")}catch(e){document.documentElement.setAttribute("data-taki-embed","1")}';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="vi" className={`${inter.variable} ${beVietnam.variable}`} suppressHydrationWarning>
      <head>
        {/* Chế độ nhúng TAKI ONE (BRIDGE_CONTRACT mục 4): chặn, đặt cờ trước lần vẽ đầu tiên. */}
        <script dangerouslySetInnerHTML={{ __html: EMBED_FLAG_SCRIPT }} />
      </head>
      <body className="min-h-screen antialiased">
        <TakiEmbedRoute />
        {children}
      </body>
    </html>
  );
}
