import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "./globals.css";
import { EmbedRouteReporter } from "@/components/embed-route";

const inter = Inter({ subsets: ["latin", "vietnamese"], variable: "--font-inter", display: "swap" });

export const metadata: Metadata = {
  title: { default: "TAKI SEO AGENT OS", template: "%s · TAKI SEO AGENT OS" },
  description: "Nền tảng SEO Agent đa doanh nghiệp, đa website: nghiên cứu, nội dung, kỹ thuật, xuất bản có kiểm soát, đo lường và vòng học",
  icons: { icon: "/favicon.svg" }
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0176D3" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="vi" className={inter.variable} suppressHydrationWarning>
      <head>
        {/* Chế độ nhúng TAKI ONE: đặt cờ trước lần vẽ đầu để không nháy khung (BRIDGE_CONTRACT mục 4) */}
        <script dangerouslySetInnerHTML={{ __html: 'try{if(window.self!==window.top)document.documentElement.setAttribute("data-taki-embed","1")}catch(e){document.documentElement.setAttribute("data-taki-embed","1")}' }} />
      </head>
      <body className="min-h-screen antialiased">
        {children}
        <EmbedRouteReporter />
      </body>
    </html>
  );
}
