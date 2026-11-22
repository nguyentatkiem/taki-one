import { QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@tva/ui';
import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate, Outlet, RouterProvider, useLocation } from 'react-router';
import { queryClient } from './lib/api';
import { SessionProvider, useMeQuery } from './lib/session';
import LoginPage from './pages/LoginPage';
import { appRoutes } from './routes';
import './styles.css';

function RequireSession({ children }: { children?: ReactNode }) {
  const me = useMeQuery();
  const loc = useLocation();
  if (me.isPending) return <div className="flex min-h-dvh items-center justify-center text-muted">Đang tải phiên làm việc…</div>;
  if (me.error?.status === 401 || !me.data) {
    if (me.error && me.error.status !== 401) {
      return (
        <div className="flex min-h-dvh flex-col items-center justify-center gap-2 text-center">
          <p className="font-semibold">Không kết nối được máy chủ</p>
          <p className="text-[13px] text-muted">{me.error.message}</p>
          <button type="button" className="text-primary underline" onClick={() => me.refetch()}>Thử lại</button>
        </div>
      );
    }
    return <Navigate to="/login" replace state={{ from: loc.pathname + loc.search }} />;
  }
  return <SessionProvider me={me.data}>{children ?? <Outlet />}</SessionProvider>;
}

const router = createBrowserRouter([
  { path: '/login', element: <LoginPage /> },
  { element: <RequireSession />, children: appRoutes },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
