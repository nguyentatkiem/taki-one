"use client";
/**
 * Khung cổng khách (M18, M28, M37): shell RIÊNG, không dùng AppShell, không có menu nội bộ.
 * Logo TAKI, tên khách, nút đăng xuất, nhãn DỮ LIỆU MÔ PHỎNG. Phiên khách tách khỏi phiên nhân viên.
 */
import { ToastProvider } from "@taki/design-system";
import { PortalFrame, PortalProvider } from "@/components/g5-portal";

export default function PortalLayout({ children }: { children: React.ReactNode }) {
  return (
    <ToastProvider>
      <PortalProvider>
        <PortalFrame>{children}</PortalFrame>
      </PortalProvider>
    </ToastProvider>
  );
}
