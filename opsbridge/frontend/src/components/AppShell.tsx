import React, { useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bell,
  ChevronLeft,
  ChevronRight,
  Cpu,
  FileText,
  FlaskConical,
  GitBranch,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  PlusCircle,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Sun,
  Ticket,
  Users,
  Wrench,
  X,
} from "lucide-react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { useTheme } from "../context/ThemeContext";
import { useNocWebSocket } from "../hooks/useNocWebSocket";
import type { NotificationItem, PaginatedResponse, RoleCode } from "../types";
import { StatusBadge } from "./StatusBadge";

interface NavItem {
  to: string;
  label: string;
  icon: React.FC<{ className?: string }>;
  roles: RoleCode[];
}

const NAV_ITEMS: NavItem[] = [
  { to: "/", label: "Operations Overview", icon: LayoutDashboard, roles: ["ADMIN", "IT_MANAGER", "ENGINEER", "EMPLOYEE"] },
  { to: "/tickets", label: "Helpdesk Tickets", icon: Ticket, roles: ["ADMIN", "IT_MANAGER", "ENGINEER", "EMPLOYEE"] },
  { to: "/tickets/new", label: "Submit Ticket", icon: PlusCircle, roles: ["ADMIN", "IT_MANAGER", "ENGINEER", "EMPLOYEE"] },
  { to: "/monitoring", label: "Network Monitoring", icon: Activity, roles: ["ADMIN", "IT_MANAGER", "ENGINEER"] },
  { to: "/topology", label: "Network Topology", icon: GitBranch, roles: ["ADMIN", "IT_MANAGER", "ENGINEER"] },
  { to: "/devices", label: "Device Inventory", icon: Server, roles: ["ADMIN", "IT_MANAGER", "ENGINEER"] },
  { to: "/incidents", label: "Incident Management", icon: AlertTriangle, roles: ["ADMIN", "IT_MANAGER", "ENGINEER"] },
  { to: "/engineers", label: "Engineer Management", icon: Wrench, roles: ["ADMIN", "IT_MANAGER", "ENGINEER"] },
  { to: "/workload", label: "Engineer Workload", icon: Cpu, roles: ["ADMIN", "IT_MANAGER", "ENGINEER"] },
  { to: "/simulation", label: "Simulation Lab", icon: FlaskConical, roles: ["ADMIN", "IT_MANAGER"] },
  { to: "/reports", label: "Reports & Analytics", icon: BarChart3, roles: ["ADMIN", "IT_MANAGER"] },
  { to: "/notifications", label: "Notification Centre", icon: Bell, roles: ["ADMIN", "IT_MANAGER", "ENGINEER", "EMPLOYEE"] },
  { to: "/audit-logs", label: "Audit Logs", icon: FileText, roles: ["ADMIN", "IT_MANAGER"] },
  { to: "/users", label: "User Management", icon: Users, roles: ["ADMIN"] },
  { to: "/settings", label: "System Settings", icon: Settings, roles: ["ADMIN"] },
];

export const AppShell: React.FC = () => {
  const { user, systemStatus, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();

  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifDrawerOpen, setNotifDrawerOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);

  const visibleNav = NAV_ITEMS.filter((item) => user && item.roles.includes(user.role_code));
  const wsConnected = useNocWebSocket(!!user);

  const notifQuery = useQuery({
    queryKey: ["notifications", "drawer"],
    queryFn: () => api.get<PaginatedResponse<NotificationItem> & { unread_count: number }>("/notifications/?page_size=10"),
    refetchInterval: 20000,
    refetchIntervalInBackground: false,
    enabled: !!user,
  });

  const searchResultsQuery = useQuery({
    queryKey: ["global-search", searchQuery],
    queryFn: () =>
      api.get<{
        tickets: Array<{ id: number; reference: string; title: string; priority: string; status: string }>;
        devices: Array<{ id: number; name: string; ip_address: string; status: string }>;
        incidents: Array<{ id: number; device_name: string; condition_type: string; status: string }>;
      }>(`/search/?q=${encodeURIComponent(searchQuery)}`),
    enabled: searchQuery.trim().length >= 2,
  });

  const markReadMutation = useMutation({
    mutationFn: (id: number) => api.post(`/notifications/${id}/read/`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["notifications"] }),
  });

  const breadcrumbs = location.pathname
    .split("/")
    .filter(Boolean)
    .map((seg) => seg.replace(/-/g, " "));

  const unreadCount = notifQuery.data?.unread_count ?? 0;
  const mode = systemStatus?.monitoring_mode || "SIMULATION";

  return (
    <div className="min-h-screen flex bg-surface-base text-textc-primary">
      {/* Mobile Sidebar Backdrop */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/60 lg:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed lg:sticky top-0 left-0 z-50 h-screen flex flex-col border-r border-borderc-subtle bg-surface-panel transition-all duration-200 ${
          collapsed ? "lg:w-16" : "lg:w-64"
        } ${mobileOpen ? "translate-x-0 w-64" : "-translate-x-full lg:translate-x-0"}`}
      >
        <div className="h-14 flex items-center justify-between px-3 border-b border-borderc-subtle">
          <div className="flex items-center gap-2.5 overflow-hidden">
            <div className="h-8 w-8 rounded-lg bg-sky-600 flex items-center justify-center shrink-0 text-white shadow-sm">
              <ShieldCheck className="h-5 w-5" />
            </div>
            {!collapsed && (
              <div className="leading-tight truncate">
                <div className="font-bold text-sm tracking-wide">OPSBRIDGE</div>
                <div className="text-[10px] text-textc-muted uppercase tracking-wider">NOC & Service Desk</div>
              </div>
            )}
          </div>
          <button
            onClick={() => setCollapsed((c) => !c)}
            className="hidden lg:inline-flex p-1 rounded hover:bg-surface-muted text-textc-muted"
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
          </button>
          <button onClick={() => setMobileOpen(false)} className="lg:hidden p-1 rounded hover:bg-surface-muted">
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto py-3 px-2 space-y-1">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === "/"}
                onClick={() => setMobileOpen(false)}
                className={({ isActive }) =>
                  `flex items-center gap-3 px-2.5 py-2 rounded-lg text-sm font-medium transition-colors ${
                    isActive
                      ? "bg-sky-600/15 text-sky-500 border border-sky-500/25"
                      : "text-textc-secondary hover:bg-surface-elevated hover:text-textc-primary"
                  }`
                }
                title={collapsed ? item.label : undefined}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {!collapsed && <span className="truncate">{item.label}</span>}
              </NavLink>
            );
          })}
        </nav>

        {!collapsed && user && (
          <div className="p-3 border-t border-borderc-subtle bg-surface-elevated/60">
            <div className="text-xs font-semibold truncate">{user.full_name}</div>
            <div className="text-[11px] text-textc-muted truncate">{user.role_name}</div>
          </div>
        )}
      </aside>

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Header */}
        <header className="sticky top-0 z-30 h-14 border-b border-borderc-subtle bg-surface-panel/95 backdrop-blur px-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-1.5 rounded-lg border border-borderc-subtle hover:bg-surface-elevated"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="hidden sm:flex items-center gap-1.5 text-xs text-textc-muted truncate">
              <span className="font-semibold text-textc-secondary">OpsBridge</span>
              {breadcrumbs.length === 0 ? (
                <span>/ Operations Overview</span>
              ) : (
                breadcrumbs.map((b, i) => (
                  <span key={i} className="capitalize truncate">
                    / {b}
                  </span>
                ))
              )}
            </div>
          </div>

          {/* Search */}
          <div className="relative flex-1 max-w-md">
            <div className="flex items-center border border-borderc-subtle rounded-lg bg-surface-elevated px-2.5 py-1.5">
              <Search className="h-4 w-4 text-textc-muted mr-2 shrink-0" />
              <input
                type="text"
                value={searchQuery}
                onFocus={() => setSearchOpen(true)}
                onBlur={() => setTimeout(() => setSearchOpen(false), 200)}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search tickets, devices, IP, incidents..."
                className="w-full bg-transparent text-xs focus:outline-none border-0 p-0"
              />
            </div>
            {searchOpen && searchQuery.trim().length >= 2 && searchResultsQuery.data && (
              <div className="absolute left-0 right-0 mt-1 rounded-lg border border-borderc-subtle bg-surface-panel shadow-xl p-2 z-50 max-h-80 overflow-y-auto space-y-2">
                {searchResultsQuery.data.tickets.length === 0 &&
                searchResultsQuery.data.devices.length === 0 &&
                searchResultsQuery.data.incidents.length === 0 ? (
                  <div className="text-xs text-textc-muted p-2">No matching records found.</div>
                ) : (
                  <>
                    {searchResultsQuery.data.tickets.map((t) => (
                      <button
                        key={`t-${t.id}`}
                        onMouseDown={() => navigate(`/tickets/${t.id}`)}
                        className="w-full text-left px-2 py-1.5 rounded hover:bg-surface-elevated flex items-center justify-between text-xs"
                      >
                        <span className="truncate font-medium">
                          <span className="font-mono text-sky-400 mr-1.5">{t.reference}</span>
                          {t.title}
                        </span>
                        <StatusBadge value={t.priority} />
                      </button>
                    ))}
                    {searchResultsQuery.data.devices.map((d) => (
                      <button
                        key={`d-${d.id}`}
                        onMouseDown={() => navigate(`/devices/${d.id}`)}
                        className="w-full text-left px-2 py-1.5 rounded hover:bg-surface-elevated flex items-center justify-between text-xs"
                      >
                        <span className="truncate">
                          {d.name} <span className="font-mono text-textc-muted">({d.ip_address})</span>
                        </span>
                        <StatusBadge value={d.status} />
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>

          {/* Right Controls */}
          <div className="flex items-center gap-2">
            <div
              className={`hidden xl:flex items-center gap-1 px-2 py-1 rounded-full text-[10px] font-semibold border ${
                wsConnected
                  ? "bg-sky-500/15 text-sky-400 border-sky-500/30"
                  : "bg-slate-500/10 text-textc-muted border-borderc-subtle"
              }`}
              title={wsConnected ? "WebSocket live stream connected" : "Background polling fallback"}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${wsConnected ? "bg-sky-400 animate-pulse" : "bg-slate-400"}`} />
              {wsConnected ? "WS LIVE" : "SYNC"}
            </div>
            {/* Explicit Mode Indicator */}
            <div
              className={`hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                mode === "SIMULATION"
                  ? "bg-amber-500/15 text-amber-500 border-amber-500/30"
                  : "bg-emerald-500/15 text-emerald-500 border-emerald-500/30"
              }`}
              title="Current Network Monitoring Engine Mode"
            >
              <span className={`h-2 w-2 rounded-full ${mode === "SIMULATION" ? "bg-amber-500" : "bg-emerald-500 animate-pulse"}`} />
              {mode === "SIMULATION" ? "SIMULATION MODE" : "REAL MONITORING"}
            </div>

            <button
              onClick={toggleTheme}
              className="p-2 rounded-lg border border-borderc-subtle bg-surface-elevated hover:bg-surface-muted text-textc-secondary"
              title={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
            >
              {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            <button
              onClick={() => setNotifDrawerOpen(true)}
              className="relative p-2 rounded-lg border border-borderc-subtle bg-surface-elevated hover:bg-surface-muted text-textc-secondary"
              title="Notifications"
            >
              <Bell className="h-4 w-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 h-4 min-w-[16px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center">
                  {unreadCount > 9 ? "9+" : unreadCount}
                </span>
              )}
            </button>

            <button
              onClick={async () => {
                await logout();
                navigate("/login");
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-borderc-subtle bg-surface-elevated hover:bg-rose-500/15 hover:text-rose-500 text-xs font-medium"
              title="Sign Out"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Sign Out</span>
            </button>
          </div>
        </header>

        {/* Page Content */}
        <main className="flex-1 p-4 lg:p-6 overflow-x-hidden">
          <Outlet />
        </main>
      </div>

      {/* Notification Slide-over Drawer */}
      {notifDrawerOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/50" onClick={() => setNotifDrawerOpen(false)}>
          <div
            className="w-full max-w-md bg-surface-panel border-l border-borderc-subtle h-full flex flex-col shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 border-b border-borderc-subtle flex items-center justify-between">
              <div className="font-semibold text-sm flex items-center gap-2">
                <Bell className="h-4 w-4 text-sky-400" /> Notifications ({unreadCount} unread)
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    setNotifDrawerOpen(false);
                    navigate("/notifications");
                  }}
                  className="text-xs text-sky-400 hover:underline"
                >
                  Open Centre
                </button>
                <button onClick={() => setNotifDrawerOpen(false)} className="p-1 rounded hover:bg-surface-muted">
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-borderc-subtle">
              {(notifQuery.data?.results || []).map((n) => (
                <div
                  key={n.id}
                  className={`p-3.5 text-xs space-y-1 ${!n.is_read ? "bg-sky-500/5" : ""}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <StatusBadge value={n.severity} />
                    <span className="text-[11px] text-textc-muted">
                      {new Date(n.created_at).toLocaleString()}
                    </span>
                  </div>
                  <div className="font-semibold text-textc-primary">{n.title}</div>
                  <div className="text-textc-secondary">{n.message}</div>
                  <div className="flex items-center gap-3 pt-1">
                    {n.related_ticket && (
                      <button
                        onClick={() => {
                          setNotifDrawerOpen(false);
                          navigate(`/tickets/${n.related_ticket}`);
                        }}
                        className="text-sky-400 hover:underline font-mono"
                      >
                        View {n.ticket_reference}
                      </button>
                    )}
                    {!n.is_read && (
                      <button
                        onClick={() => markReadMutation.mutate(n.id)}
                        className="text-textc-muted hover:text-textc-primary"
                      >
                        Mark read
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {notifQuery.data?.results.length === 0 && (
                <div className="p-8 text-center text-xs text-textc-muted">No notifications yet.</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
