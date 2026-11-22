import { can, type Action, type MeResponse } from '@tva/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { api, ApiError } from './api';

type SessionCtx = { me: MeResponse; refresh: () => void };
const Ctx = createContext<SessionCtx | null>(null);

export function useMeQuery() {
  return useQuery<MeResponse, ApiError>({ queryKey: ['me'], queryFn: () => api.get<MeResponse>('/me'), retry: false, staleTime: 60_000 });
}

export function SessionProvider({ me, children }: { me: MeResponse; children: ReactNode }) {
  const qc = useQueryClient();
  useEffect(() => {
    const h = () => qc.invalidateQueries({ queryKey: ['me'] });
    window.addEventListener('tva:unauthenticated', h);
    return () => window.removeEventListener('tva:unauthenticated', h);
  }, [qc]);
  return <Ctx.Provider value={{ me, refresh: () => qc.invalidateQueries({ queryKey: ['me'] }) }}>{children}</Ctx.Provider>;
}

export function useSession() {
  const c = useContext(Ctx);
  if (!c) throw new Error('Thiếu SessionProvider');
  return c;
}

/** Kiểm tra quyền ở giao diện (chỉ là UX; server luôn kiểm tra lại). */
export function useCan() {
  const { me } = useSession();
  return (action: Action) => can(me.membership?.role, action, me.membership?.grants ?? []);
}

/** Lý do khoá nút khi thiếu quyền, dùng cho Button.disabledReason. */
export function useDenyReason() {
  const check = useCan();
  return (action: Action, extra?: string | null) => (check(action) ? extra ?? null : 'Vai trò của bạn không có quyền thao tác này');
}
