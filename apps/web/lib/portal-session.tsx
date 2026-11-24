"use client";
/**
 * Phiên cổng đối tác (cookie taki_pos_psid, API /api/v1/portal/*). Đối tác lấy từ phiên ở máy chủ; giao diện KHÔNG truyền partner_id.
 * Không lưu thông tin định danh nhạy cảm vào localStorage hay URL (AC34).
 */
import * as React from "react";
import { api } from "./api";

export interface PortalMe {
  tenant: { id: string; name: string; short_name: string; timezone: string; is_demo: boolean };
  member: { id: string; full_name: string; display_name: string; avatar_color: string | null; partner_id: string };
  partner: { id: string; code: string; name: string; kind: string; status: string };
  programs: { code: string; name: string; state: string }[];
  mode: "demo" | "live";
  now: string;
  step_up_valid_until: string | null;
}

interface Ctx {
  me: PortalMe | null;
  reload: () => void;
}

const PortalCtx = React.createContext<Ctx | null>(null);

export function PortalSessionProvider({ children }: { children: React.ReactNode }) {
  const [me, setMe] = React.useState<PortalMe | null>(null);
  const [tick, setTick] = React.useState(0);
  React.useEffect(() => {
    api
      .get<PortalMe>("/portal/me")
      .then((r) => setMe(r.data))
      .catch((e) => {
        if ((e as { status?: number }).status === 401) window.location.href = `/login?audience=partner&return_to=${encodeURIComponent(window.location.pathname)}`;
      });
  }, [tick]);
  const value = React.useMemo(() => ({ me, reload: () => setTick((x) => x + 1) }), [me]);
  return <PortalCtx.Provider value={value}>{children}</PortalCtx.Provider>;
}

export function usePortal(): Ctx {
  const v = React.useContext(PortalCtx);
  if (!v) throw new Error("usePortal phải nằm trong PortalSessionProvider");
  return v;
}
