import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Layout } from './components/Layout';
import { ErrorBoundary } from './components/ErrorBoundary';
import { useMqtt } from './hooks/useMqtt';

const Dashboard = lazy(() =>
  import('./components/Dashboard').then((m) => ({ default: m.Dashboard })),
);
const DigitalTwinPage = lazy(() =>
  import('./components/DigitalTwinPage').then((m) => ({ default: m.DigitalTwinPage })),
);
const ControlsPage = lazy(() =>
  import('./components/ControlsPage').then((m) => ({ default: m.ControlsPage })),
);
const SchedulesPage = lazy(() =>
  import('./components/SchedulesPage').then((m) => ({ default: m.SchedulesPage })),
);
const AutomationsPage = lazy(() =>
  import('./components/AutomationsPage').then((m) => ({ default: m.AutomationsPage })),
);
const GrowManager = lazy(() =>
  import('./components/GrowManager').then((m) => ({ default: m.GrowManager })),
);
const AssistantPage = lazy(() =>
  import('./components/AssistantPage').then((m) => ({ default: m.AssistantPage })),
);
const HistoryPage = lazy(() =>
  import('./components/HistoryPage').then((m) => ({ default: m.HistoryPage })),
);
const CamerasPage = lazy(() =>
  import('./components/CamerasPage').then((m) => ({ default: m.CamerasPage })),
);
const ExportsPage = lazy(() =>
  import('./components/ExportsPage').then((m) => ({ default: m.ExportsPage })),
);
const SettingsPage = lazy(() =>
  import('./components/SettingsPage').then((m) => ({ default: m.SettingsPage })),
);

function PageFallback() {
  return (
    <div
      role="status"
      aria-label="Loading page"
      className="flex items-center justify-center py-24"
    >
      <div className="w-6 h-6 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin" />
    </div>
  );
}

export default function App() {
  useMqtt();
  const location = useLocation();

  return (
    <Layout>
      <ErrorBoundary key={location.pathname} fallbackTitle="This view encountered an error">
        <Suspense fallback={<PageFallback />}>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/digital-twin" element={<DigitalTwinPage />} />
            <Route path="/controls" element={<ControlsPage />} />
            <Route path="/schedules" element={<SchedulesPage />} />
            <Route path="/automations" element={<AutomationsPage />} />
            <Route path="/grows" element={<GrowManager />} />
            <Route path="/assistant" element={<AssistantPage />} />
            <Route path="/history" element={<HistoryPage />} />
            <Route path="/cameras" element={<CamerasPage />} />
            <Route path="/exports" element={<ExportsPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </ErrorBoundary>
    </Layout>
  );
}
