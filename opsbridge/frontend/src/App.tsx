import React, { Suspense, lazy } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppShell } from "./components/AppShell";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { ThemeProvider } from "./context/ThemeContext";
import type { RoleCode } from "./types";

const LoginPage = lazy(() => import("./pages/LoginPage").then((m) => ({ default: m.LoginPage })));
const OperationsOverviewPage = lazy(() =>
  import("./pages/OperationsOverviewPage").then((m) => ({ default: m.OperationsOverviewPage }))
);
const TicketsPage = lazy(() => import("./pages/TicketsPage").then((m) => ({ default: m.TicketsPage })));
const TicketDetailsPage = lazy(() =>
  import("./pages/TicketDetailsPage").then((m) => ({ default: m.TicketDetailsPage }))
);
const SubmitTicketPage = lazy(() =>
  import("./pages/SubmitTicketPage").then((m) => ({ default: m.SubmitTicketPage }))
);
const NetworkMonitoringPage = lazy(() =>
  import("./pages/NetworkMonitoringPage").then((m) => ({ default: m.NetworkMonitoringPage }))
);
const NetworkTopologyPage = lazy(() =>
  import("./pages/NetworkTopologyPage").then((m) => ({ default: m.NetworkTopologyPage }))
);
const DeviceInventoryPage = lazy(() =>
  import("./pages/DeviceInventoryPage").then((m) => ({ default: m.DeviceInventoryPage }))
);
const DeviceDetailsPage = lazy(() =>
  import("./pages/DeviceDetailsPage").then((m) => ({ default: m.DeviceDetailsPage }))
);
const EngineerManagementPage = lazy(() =>
  import("./pages/EngineerManagementPage").then((m) => ({ default: m.EngineerManagementPage }))
);
const EngineerWorkloadPage = lazy(() =>
  import("./pages/EngineerWorkloadPage").then((m) => ({ default: m.EngineerWorkloadPage }))
);
const IncidentManagementPage = lazy(() =>
  import("./pages/IncidentManagementPage").then((m) => ({ default: m.IncidentManagementPage }))
);
const ReportsAnalyticsPage = lazy(() =>
  import("./pages/ReportsAnalyticsPage").then((m) => ({ default: m.ReportsAnalyticsPage }))
);
const NotificationCentrePage = lazy(() =>
  import("./pages/NotificationCentrePage").then((m) => ({ default: m.NotificationCentrePage }))
);
const AuditLogsPage = lazy(() => import("./pages/AuditLogsPage").then((m) => ({ default: m.AuditLogsPage })));
const UserManagementPage = lazy(() =>
  import("./pages/UserManagementPage").then((m) => ({ default: m.UserManagementPage }))
);
const SystemSettingsPage = lazy(() =>
  import("./pages/SystemSettingsPage").then((m) => ({ default: m.SystemSettingsPage }))
);
const SimulationControlCentrePage = lazy(() =>
  import("./pages/SimulationControlCentrePage").then((m) => ({ default: m.SimulationControlCentrePage }))
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

const PageFallback = (
  <div className="min-h-[40vh] flex items-center justify-center text-xs text-textc-muted">
    Loading module...
  </div>
);

const ProtectedRoute: React.FC<{ allowedRoles?: RoleCode[]; children: React.ReactNode }> = ({
  allowedRoles,
  children,
}) => {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-textc-muted">
        Loading OpsBridge...
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  if (allowedRoles && !allowedRoles.includes(user.role_code)) {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
};

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <AuthProvider>
          <BrowserRouter>
            <Suspense fallback={PageFallback}>
              <Routes>
                <Route path="/login" element={<LoginPage />} />
                <Route
                  element={
                    <ProtectedRoute>
                      <AppShell />
                    </ProtectedRoute>
                  }
                >
                  <Route path="/" element={<OperationsOverviewPage />} />
                  <Route path="/tickets" element={<TicketsPage />} />
                  <Route path="/tickets/new" element={<SubmitTicketPage />} />
                  <Route path="/tickets/:id" element={<TicketDetailsPage />} />
                  <Route
                    path="/monitoring"
                    element={
                      <ProtectedRoute allowedRoles={["ADMIN", "IT_MANAGER", "ENGINEER"]}>
                        <NetworkMonitoringPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/topology"
                    element={
                      <ProtectedRoute allowedRoles={["ADMIN", "IT_MANAGER", "ENGINEER"]}>
                        <NetworkTopologyPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/devices"
                    element={
                      <ProtectedRoute allowedRoles={["ADMIN", "IT_MANAGER", "ENGINEER"]}>
                        <DeviceInventoryPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/devices/:id"
                    element={
                      <ProtectedRoute allowedRoles={["ADMIN", "IT_MANAGER", "ENGINEER"]}>
                        <DeviceDetailsPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/engineers"
                    element={
                      <ProtectedRoute allowedRoles={["ADMIN", "IT_MANAGER", "ENGINEER"]}>
                        <EngineerManagementPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/workload"
                    element={
                      <ProtectedRoute allowedRoles={["ADMIN", "IT_MANAGER", "ENGINEER"]}>
                        <EngineerWorkloadPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/incidents"
                    element={
                      <ProtectedRoute allowedRoles={["ADMIN", "IT_MANAGER", "ENGINEER"]}>
                        <IncidentManagementPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/reports"
                    element={
                      <ProtectedRoute allowedRoles={["ADMIN", "IT_MANAGER"]}>
                        <ReportsAnalyticsPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route path="/notifications" element={<NotificationCentrePage />} />
                  <Route
                    path="/audit-logs"
                    element={
                      <ProtectedRoute allowedRoles={["ADMIN", "IT_MANAGER"]}>
                        <AuditLogsPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/users"
                    element={
                      <ProtectedRoute allowedRoles={["ADMIN"]}>
                        <UserManagementPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/settings"
                    element={
                      <ProtectedRoute allowedRoles={["ADMIN"]}>
                        <SystemSettingsPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/simulation"
                    element={
                      <ProtectedRoute allowedRoles={["ADMIN", "IT_MANAGER"]}>
                        <SimulationControlCentrePage />
                      </ProtectedRoute>
                    }
                  />
                </Route>
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </BrowserRouter>
        </AuthProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

export default App;
