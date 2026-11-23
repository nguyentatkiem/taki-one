import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "./globals.css";

const inter = Inter({ subsets: ["latin", "vietnamese"], variable: "--font-inter", display: "swap" });

export const metadata: Metadata = {
  title: { default: "TAKI CRM", template: "%s · TAKI CRM" },
  description: "TAKI CRM & SALES OS: lead, khách hàng 360, pipeline, báo giá có phê duyệt, bàn giao, báo cáo và trợ lý AI có nguồn",
  icons: { icon: "/favicon.svg" }
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#1260E8", viewportFit: "cover" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="vi" className={inter.variable}>
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
