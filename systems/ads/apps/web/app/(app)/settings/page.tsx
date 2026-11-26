"use client";
/**
 * S20 Quản trị và nhật ký (UI_20). Tab trên URL ?tab=members|roles|audit|security.
 * Thành viên (mời, gán quyền, thu hồi), ma trận vai trò × quyền chỉ đọc, nhật ký bất biến có truy nguyên
 * và xuất CSV theo quyền audit.export, cấu hình bảo mật (bốn mắt, lưu trữ, phiên).
 */
import { SettingsScreen } from "@/components/groupG";

export default function SettingsPage() {
  return <SettingsScreen />;
}
