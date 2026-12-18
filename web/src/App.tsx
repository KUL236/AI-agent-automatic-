import { lazy, Suspense } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { useAuth } from "./lib/hooks";
import { isConfigured } from "./lib/supabase";
import Layout from "./components/Layout";
import Auth from "./pages/Auth";
import Dashboard from "./pages/Dashboard";
import { Skeleton } from "./components/ui";

const Chat = lazy(() => import("./pages/Chat"));
const Tasks = lazy(() => import("./pages/Tasks"));
const TaskDetail = lazy(() => import("./pages/TaskDetail"));
const Research = lazy(() => import("./pages/Research"));
const BrowserPage = lazy(() => import("./pages/BrowserPage"));
const Files = lazy(() => import("./pages/Files"));
const MemoryPage = lazy(() => import("./pages/MemoryPage"));
const Workflows = lazy(() => import("./pages/Workflows"));
const Schedules = lazy(() => import("./pages/Schedules"));
const Connections = lazy(() => import("./pages/Connections"));
const Providers = lazy(() => import("./pages/Providers"));
const HistoryPage = lazy(() => import("./pages/HistoryPage"));
const Voice = lazy(() => import("./pages/Voice"));
const SettingsPage = lazy(() => import("./pages/SettingsPage"));

export default function App() {
  const { session, loading } = useAuth();
  if (!isConfigured) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="card max-w-lg p-6">
          <h1 className="text-lg font-semibold">Setup needed</h1>
          <p className="muted mt-2">
            <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> are missing. Add them to <code>web/.env</code> (local) or
            Netlify environment variables (live), then rebuild. See README step 5.
          </p>
        </div>
      </div>
    );
  }
  if (loading) return <div className="p-10"><Skeleton className="h-8 w-48" /></div>;
  if (!session) return <Auth />;
  return (
    <Suspense fallback={<div className="p-10"><Skeleton className="h-8 w-48" /></div>}>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<Dashboard />} />
          <Route path="chat" element={<Chat />} />
          <Route path="tasks" element={<Tasks />} />
          <Route path="tasks/:id" element={<TaskDetail />} />
          <Route path="research" element={<Research />} />
          <Route path="browser" element={<BrowserPage />} />
          <Route path="files" element={<Files />} />
          <Route path="memory" element={<MemoryPage />} />
          <Route path="workflows" element={<Workflows />} />
          <Route path="schedules" element={<Schedules />} />
          <Route path="connections" element={<Connections />} />
          <Route path="providers" element={<Providers />} />
          <Route path="history" element={<HistoryPage />} />
          <Route path="voice" element={<Voice />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </Suspense>
  );
}
