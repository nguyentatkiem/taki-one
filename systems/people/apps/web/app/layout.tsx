import type { Metadata, Viewport } from "next";
import { Be_Vietnam_Pro, Inter } from "next/font/google";
import "./globals.css";
import { TakiEmbedReporter } from "@/components/taki-embed";

const inter = Inter({ subsets: ["latin", "vietnamese"], variable: "--font-inter", display: "swap" });
/** Font của theme TAKI ONE (chỉ dùng khi nhúng: globals.css đặt --font-sans dưới html[data-taki-embed="1"]). preload:false để mở độc lập không tải thêm. */
const beVietnam = Be_Vietnam_Pro({ weight: ["400", "500", "600", "700", "800"], subsets: ["latin", "vietnamese"], variable: "--font-bevn", display: "swap", preload: false });

export const metadata: Metadata = {
  title: { default: "TAKI PEOPLE OS", template: "%s · TAKI PEOPLE OS" },
  description: "Chấm công, tính lương, hiệu suất nhân sự cho nhiều pháp nhân: dữ liệu có nguồn, công thức xác định, phê duyệt tách biệt, AI có kiểm soát",
  icons: { icon: "/favicon.svg" }
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0176D3" };

/** Chế độ nhúng TAKI ONE (BRIDGE_CONTRACT mục 4): đặt cờ trước lần vẽ đầu để không nháy khung. */
const EMBED_FLAG_SCRIPT = 'try{if(window.self!==window.top)document.documentElement.setAttribute("data-taki-embed","1")}catch(e){document.documentElement.setAttribute("data-taki-embed","1")}';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="vi" className={`${inter.variable} ${beVietnam.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: EMBED_FLAG_SCRIPT }} />
      </head>
      <body className="min-h-screen antialiased">
        <TakiEmbedReporter />
        {children}
      </body>
    </html>
  );
}
