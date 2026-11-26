import { lazy } from 'react';
import { Navigate, type RouteObject } from 'react-router';
import { AppShell, NotFoundPage } from './layout/AppShell';

const p = (f: () => Promise<{ default: React.ComponentType }>) => {
  const C = lazy(f);
  return <C />;
};

/** Bản đồ màn hình S01–S24 (đặc tả mục 02, 04). */
export const appRoutes: RouteObject[] = [
  {
    element: <AppShell />,
    children: [
      { index: true, element: <Navigate to="/overview" replace /> },
      // G1
      { path: 'overview', element: p(() => import('./pages/g1/OverviewPage')) },
      { path: 'brands', element: p(() => import('./pages/g1/BrandsPage')) },
      { path: 'brands/:id', element: p(() => import('./pages/g1/BrandDetailPage')) },
      { path: 'channels', element: p(() => import('./pages/g1/ChannelsPage')) },
      { path: 'channels/:id', element: p(() => import('./pages/g1/ChannelDetailPage')) },
      { path: 'settings', element: p(() => import('./pages/g1/SettingsPage')) },
      { path: 'operations', element: <Navigate to="/settings?tab=operations" replace /> },
      // G2
      { path: 'radar', element: p(() => import('./pages/g2/RadarPage')) },
      { path: 'radar/discover', element: p(() => import('./pages/g2/DiscoverPage')) },
      { path: 'radar/references/:id', element: p(() => import('./pages/g2/ReferenceDetailPage')) },
      { path: 'radar/competitors/:id', element: p(() => import('./pages/g2/CompetitorDetailPage')) },
      { path: 'opportunities', element: p(() => import('./pages/g2/OpportunitiesPage')) },
      { path: 'opportunities/:id', element: p(() => import('./pages/g2/OpportunityDetailPage')) },
      // G3
      { path: 'skills', element: p(() => import('./pages/g3/SkillsPage')) },
      { path: 'skills/:id', element: p(() => import('./pages/g3/SkillEditorPage')) },
      { path: 'styles', element: p(() => import('./pages/g3/StylesPage')) },
      { path: 'styles/:id', element: p(() => import('./pages/g3/StyleEditorPage')) },
      { path: 'agents', element: p(() => import('./pages/g3/AgentsPage')) },
      { path: 'agents/new', element: p(() => import('./pages/g3/AgentSetupPage')) },
      { path: 'agents/:id/setup', element: p(() => import('./pages/g3/AgentSetupPage')) },
      { path: 'agents/runs/:runId', element: p(() => import('./pages/g3/RunDetailPage')) },
      { path: 'runs', element: p(() => import('./pages/g3/RunsPage')) },
      { path: 'runs/:runId', element: p(() => import('./pages/g3/RunDetailPage')) },
      { path: 'agents/:id', element: p(() => import('./pages/g3/AgentDetailPage')) },
      // G4
      { path: 'production', element: p(() => import('./pages/g4/ProductionPage')) },
      { path: 'production/videos/:id', element: p(() => import('./pages/g4/VideoDetailPage')) },
      // G5
      { path: 'approvals', element: p(() => import('./pages/g5/ApprovalsPage')) },
      { path: 'approvals/:id', element: p(() => import('./pages/g5/ReviewRoomPage')) },
      { path: 'calendar', element: p(() => import('./pages/g5/CalendarPage')) },
      // G6
      { path: 'analytics', element: p(() => import('./pages/g6/AnalyticsPage')) },
      { path: 'learning', element: p(() => import('./pages/g6/LearningPage')) },
      { path: 'learning/:id', element: p(() => import('./pages/g6/ExperimentDetailPage')) },
      { path: 'assets', element: p(() => import('./pages/g6/AssetsPage')) },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];
