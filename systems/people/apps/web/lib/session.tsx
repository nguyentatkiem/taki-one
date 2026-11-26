"use client";
/** Phiên người dùng + doanh nghiệp + pháp nhân + phạm vi. Quyền ở UI chỉ để ẩn/khoá nút; server luôn kiểm tra lại. */
import * as React from "react";
import type { Permission } from "@taki/contracts";
import { api } from "./api";

export interface Workspace {
  tenant_id: string;
  name: string;
  is_demo: boolean;
  roles: string[];
}

export interface EntityRef { id: string; name: string; short_name: string; payroll_enabled: boolean }

export interface Session {
  user: { id: string; name: string; email: string; mfa_enabled: boolean };
  workspaces: Workspace[];
  current: {
    tenant: { id: string; name: string; timezone: string; currency: string; is_demo: boolean; privacy_threshold: number };
    entity: EntityRef | null;
    entities: EntityRef[];
    roles: string[];
    role_labels: string[];
    permissions: Permission[];
    scope: { mode: "entity" | "units" | "self"; unit_ids: string[] | null; entity_ids: string[] | null; field_denies: string[] };
    self: { employment_id: string; employee_code: string; full_name: string } | null;
    step_up_valid_until: string | null;
  } | null;
  mode: "demo" | "live";
  now: string;
}

const Ctx = React.createContext<{ session: Session | null; reload: () => void; can: (p: Permission) => boolean; canAny: (...p: Permission[]) => boolean } | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = React.useState<Session | null>(null);
  const [tick, setTick] = React.useState(0);
  React.useEffect(() => {
    api.get<Session>("/me").then((r) => {
      if (!r.data.current) {
        window.location.href = `/login?step=workspace&return_to=${encodeURIComponent(window.location.pathname)}`;
        return;
      }
      setSession(r.data);
    }).catch(() => undefined);
  }, [tick]);
  const can = React.useCallback((p: Permission) => Boolean(session?.current?.permissions.includes(p)), [session]);
  const canAny = React.useCallback((...ps: Permission[]) => ps.some((p) => session?.current?.permissions.includes(p)), [session]);
  return <Ctx.Provider value={{ session, reload: () => setTick((x) => x + 1), can, canAny }}>{children}</Ctx.Provider>;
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
