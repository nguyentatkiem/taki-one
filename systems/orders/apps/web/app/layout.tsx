import type { Metadata, Viewport } from "next";
import { Be_Vietnam_Pro, Inter } from "next/font/google";
import "./globals.css";
import { TakiEmbedRouteReporter } from "@/components/taki-embed";

const inter = Inter({ subsets: ["latin", "vietnamese"], variable: "--font-inter", display: "swap" });
// Font của theme TAKI ONE (docs/THEME.md): chỉ dùng khi nhúng; không preload để mở độc lập không tải thêm
const bvp = Be_Vietnam_Pro({ subsets: ["latin", "vietnamese"], weight: ["400", "500", "600", "700", "800"], variable: "--font-bvp", display: "swap", preload: false });

export const metadata: Metadata = {
  title: { default: "TAKI Giao dịch", template: "%s · TAKI Giao dịch" },
  description: "Đơn hàng, hợp đồng, thanh toán: kiểm soát số tiền và chứng từ xuyên suốt giao dịch",
  icons: { icon: "/favicon.svg" }
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#1260E8", viewportFit: "cover" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="vi" className={`${inter.variable} ${bvp.variable}`} suppressHydrationWarning>
      <head>
        {/* Chế độ nhúng TAKI ONE: đặt cờ trước lần vẽ đầu tiên (BRIDGE_CONTRACT mục 4) */}
        <script dangerouslySetInnerHTML={{ __html: 'try{if(window.self!==window.top)document.documentElement.setAttribute("data-taki-embed","1");if(/^\\/portal(\\/|$)/.test(location.pathname))document.documentElement.setAttribute("data-taki-portal","1")}catch(e){document.documentElement.setAttribute("data-taki-embed","1")}' }} />
      </head>
      <body className="min-h-screen antialiased">
        {children}
        <TakiEmbedRouteReporter />
      </body>
    </html>
  );
}
