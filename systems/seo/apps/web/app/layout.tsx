import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "./globals.css";

const inter = Inter({ subsets: ["latin", "vietnamese"], variable: "--font-inter", display: "swap" });

export const metadata: Metadata = {
  title: { default: "TAKI SEO AGENT OS", template: "%s · TAKI SEO AGENT OS" },
  description: "Nền tảng SEO Agent đa doanh nghiệp, đa website: nghiên cứu, nội dung, kỹ thuật, xuất bản có kiểm soát, đo lường và vòng học",
  icons: { icon: "/favicon.svg" }
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0176D3" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="vi" className={inter.variable}>
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
