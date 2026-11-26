"use client";
/** Phiên người dùng + doanh nghiệp + hồ sơ thành viên + quyền. Quyền ở UI chỉ để ẩn/khoá nút; server luôn kiểm tra lại. */
import * as React from "react";
import type { Permission } from "@taki/contracts";
import { api } from "./api";

export interface Workspace {
  tenant_id: string;
  name: string;
  short_name: string;
  is_demo: boolean;
  kind: string;
  roles: string[];
  mfa_required: boolean;
}

export interface MeMember {
  id: string;
  full_name: string;
  display_name: string;
  email: string;
  title: string | null;
  department_id: string | null;
  department_name: string | null;
  kind: "employee" | "guest";
  timezone: string;
  avatar_color: string | null;
  avatar_url: string | null;
  presence: string;
  presence_note: string | null;
  guest_expires_at: string | null;
}

export interface Session {
  user: { id: string; name: string; email: string; mfa_enabled: boolean };
  workspaces: Workspace[];
  current: {
    tenant: { id: string; name: string; short_name: string; timezone: string; is_demo: boolean; settings: { edit_window_minutes: number; max_file_mb: number; external_share_allowed: boolean; culture_values: string[] } };
    member: MeMember;
    roles: string[];
    role_labels: string[];
    permissions: Permission[];
    is_guest: boolean;
    prefs: { enter_to_send: boolean; quiet_enabled: boolean; quiet_start: string | null; quiet_end: string | null; focus_until: string | null; language: string; appearance: string } | null;
    step_up_valid_until: string | null;
  } | null;
  mode: "demo" | "live";
  now: string;
  session_id: string;
}

interface SessionCtx {
  session: Session | null;
  reload: () => void;
  can: (p: Permission) => boolean;
  canAny: (...p: Permission[]) => boolean;
  me: MeMember | null;
}

const Ctx = React.createContext<SessionCtx | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = React.useState<Session | null>(null);
  const [tick, setTick] = React.useState(0);
  React.useEffect(() => {
    api
      .get<Session>("/me")
      .then((r) => {
        if (!r.data.current) {
          window.location.href = `/login?step=workspace&return_to=${encodeURIComponent(window.location.pathname)}`;
          return;
        }
        setSession(r.data);
      })
      .catch(() => undefined);
  }, [tick]);
  const can = React.useCallback((p: Permission) => Boolean(session?.current?.permissions.includes(p)), [session]);
  const canAny = React.useCallback((...ps: Permission[]) => ps.some((p) => session?.current?.permissions.includes(p)), [session]);
  const value = React.useMemo(() => ({ session, reload: () => setTick((x) => x + 1), can, canAny, me: session?.current?.member ?? null }), [session, can, canAny]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession() {
  const v = React.useContext(Ctx);
  if (!v) throw new Error("useSession phải nằm trong SessionProvider");
  return v;
}

/** Lý do khoá nút nếu thiếu quyền; null nếu đủ quyền. */
export function useDenied() {
  const { can } = useSession();
  return React.useCallback((p: Permission, msg?: string) => (can(p) ? null : msg ?? "Bạn không có quyền thực hiện thao tác này"), [can]);
}
