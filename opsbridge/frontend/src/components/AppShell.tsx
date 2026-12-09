import React, { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { CommandPalette } from "./CommandPalette";
import { StatusBadge } from "./StatusBadge";

interface NavItem {
  to: string;
  label: string;
  section: "Service Desk" | "Infrastructure NOC" | "Governance";
  icon: React.FC<{ className?: string }>;
  roles: RoleCode[];
}

const NAV_ITEMS: NavItem[] = [
  { to: "/", label: "Operations Overview", section: "Service Desk", icon: LayoutDashboard, roles: ["ADMIN", "IT_MANAGER", "ENGINEER", "EMPLOYEE"] },
  { to: "/tickets", label: "Helpdesk Tickets", section: "Service Desk", icon: Ticket, roles: ["ADMIN", "IT_MANAGER", "ENGINEER", "EMPLOYEE"] },
  { to: "/tickets/new", label: "Submit Ticket", section: "Service Desk", icon: PlusCircle, roles: ["ADMIN", "IT_MANAGER", "ENGINEER", "EMPLOYEE"] },
  { to: "/notifications", label: "Notification Centre", section: "Service Desk", icon: Bell, roles: ["ADMIN", "IT_MANAGER", "ENGINEER", "EMPLOYEE"] },

  { to: "/monitoring", label: "Network Monitoring", section: "Infrastructure NOC", icon: Activity, roles: ["ADMIN", "IT_MANAGER", "ENGINEER"] },
  { to: "/topology", label: "Network Topology", section: "Infrastructure NOC", icon: GitBranch, roles: ["ADMIN", "IT_MANAGER", "ENGINEER"] },
  { to: "/devices", label: "Device Inventory", section: "Infrastructure NOC", icon: Server, roles: ["ADMIN", "IT_MANAGER", "ENGINEER"] },
  { to: "/incidents", label: "Incident Management", section: "Infrastructure NOC", icon: AlertTriangle, roles: ["ADMIN", "IT_MANAGER", "ENGINEER"] },
  { to: "/simulation", label: "Simulation Lab", section: "Infrastructure NOC", icon: FlaskConical, roles: ["ADMIN", "IT_MANAGER"] },

  { to: "/engineers", label: "Engineer Management", section: "Governance", icon: Wrench, roles: ["ADMIN", "IT_MANAGER", "ENGINEER"] },
  { to: "/workload", label: "Engineer Workload", section: "Governance", icon: Cpu, roles: ["ADMIN", "IT_MANAGER", "ENGINEER"] },
  { to: "/reports", label: "Reports & Analytics", section: "Governance", icon: BarChart3, roles: ["ADMIN", "IT_MANAGER"] },
  { to: "/audit-logs", label: "Audit Logs", section: "Governance", icon: FileText, roles: ["ADMIN", "IT_MANAGER"] },
  { to: "/users", label: "User Management", section: "Governance", icon: Users, roles: ["ADMIN"] },
  { to: "/settings", label: "System Settings", section: "Governance", icon: Settings, roles: ["ADMIN"] },
];

const SECTIONS: Array<NavItem["section"]> = ["Service Desk", "Infrastructure NOC", "Governance"];

export const AppShell: React.FC = () => {
  const { user, systemStatus, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();

  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifDrawerOpen, setNotifDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const visibleNav = NAV_ITEMS.filter((item) => user && item.roles.includes(user.role_code));
  const wsConnected = useNocWebSocket(!!user);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const notifQuery = useQuery({
    queryKey: ["notifications", "drawer"],
    queryFn: () =>
      api.get<PaginatedResponse<NotificationItem> & { unread_count: number }>("/notifications/?page_size=10"),
    refetchInterval: 20000,
    refetchIntervalInBackground: false,
    enabled: !!user,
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
  const initials = (user?.full_name || "OB")
    .split(" ")
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="min-h-screen flex bg-surface-base text-textc-primary">
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/65 backdrop-blur-xs lg:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed lg:sticky top-0 left-0 z-50 h-screen flex flex-col border-r border-borderc-subtle noc-glass transition-all duration-200 ${
          collapsed ? "lg:w-[70px]" : "lg:w-64"
        } ${mobileOpen ? "translate-x-0 w-64" : "-translate-x-full lg:translate-x-0"}`}
      >
        <div className="h-14 flex items-center justify-between px-3.5 border-b border-borderc-subtle">
          <button
            type="button"
            onClick={() => navigate("/")}
            className="flex items-center gap-2.5 overflow-hidden text-left group"
          >
            <div className="h-8 w-8 rounded-xl bg-gradient-to-br from-sky-500 to-indigo-600 flex items-center justify-center shrink-0 text-white shadow-noc-glow-sky">
              <ShieldCheck className="h-4 w-4" />
            </div>
            {!collapsed && (
              <div className="leading-tight truncate">
                <div className="font-display font-bold text-sm tracking-tight flex items-center gap-1.5">
                  OpsBridge
                  <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-400 border border-sky-500/25">
                    v2
                  </span>
                </div>
                <div className="text-[10px] text-textc-muted uppercase tracking-widest">NOC Command</div>
              </div>
            )}
          </button>
          <button
            onClick={() => setCollapsed((c) => !c)}
            className="hidden lg:inline-flex p-1.5 rounded-lg hover:bg-surface-muted text-textc-muted hover:text-textc-primary transition-colors"
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
          </button>
          <button onClick={() => setMobileOpen(false)} className="lg:hidden p-1.5 rounded-lg hover:bg-surface-muted">
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto py-3 px-2.5 space-y-4">
          {SECTIONS.map((section) => {
            const items = visibleNav.filter((i) => i.section === section);
            if (items.length === 0) return null;
            return (
              <div key={section} className="space-y-0.5">
                {!collapsed && (
                  <div className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-widest text-textc-muted/80">
                    {section}
                  </div>
                )}
                {items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      end={item.to === "/"}
                      onClick={() => setMobileOpen(false)}
                      className={({ isActive }) =>
                        `group relative flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-[13px] font-medium transition-all ${
                          isActive
                            ? "bg-gradient-to-r from-sky-500/18 to-indigo-500/10 text-sky-600 dark:text-sky-300 border border-sky-500/30 shadow-sm"
                            : "text-textc-secondary hover:bg-surface-elevated hover:text-textc-primary border border-transparent"
                        }`
                      }
                      title={collapsed ? item.label : undefined}
                    >
                      {({ isActive }) => (
                        <>
                          {isActive && (
                            <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-full bg-sky-400" />
                          )}
                          <Icon
                            className={`h-4 w-4 shrink-0 transition-colors ${
                              isActive ? "text-sky-500 dark:text-sky-400" : "text-textc-muted group-hover:text-textc-primary"
                            }`}
                          />
                          {!collapsed && <span className="truncate">{item.label}</span>}
                        </>
                      )}
                    </NavLink>
                  );
                })}
              </div>
            );
          })}
        </nav>

        {user && (
          <div className="p-3 border-t border-borderc-subtle bg-surface-elevated/50">
            <div className={`flex items-center ${collapsed ? "justify-center" : "gap-2.5"}`}>
              <div className="h-8 w-8 rounded-full bg-gradient-to-br from-sky-500/25 to-indigo-500/25 border border-sky-500/30 text-sky-500 dark:text-sky-300 flex items-center justify-center text-xs font-bold shrink-0">
                {initials}
              </div>
              {!collapsed && (
                <div className="min-w-0">
                  <div className="text-xs font-semibold truncate">{user.full_name}</div>
                  <div className="text-[11px] text-textc-muted truncate">{user.role_name}</div>
                </div>
              )}
            </div>
          </div>
        )}
      </aside>

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Command Bar */}
        <header className="sticky top-0 z-30 h-14 border-b border-borderc-subtle noc-glass px-4 lg:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-1.5 rounded-lg border border-borderc-subtle hover:bg-surface-elevated"
              aria-label="Open menu"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="hidden sm:flex items-center gap-1.5 text-xs text-textc-muted truncate">
              <span className="font-semibold text-textc-primary">OpsBridge</span>
              {breadcrumbs.length === 0 ? (
                <span className="text-textc-muted">/ Operations Overview</span>
              ) : (
                breadcrumbs.map((b, i) => (
                  <span key={i} className="capitalize truncate text-textc-secondary">
                    / {b}
                  </span>
                ))
              )}
            </div>
          </div>

          {/* Ctrl+K Command Trigger */}
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            className="flex-1 max-w-md flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl border border-borderc-subtle bg-surface-elevated/80 hover:border-sky-500/45 text-xs text-textc-muted transition-all"
          >
            <span className="flex items-center gap-2 truncate">
              <Search className="h-3.5 w-3.5 text-sky-400 shrink-0" />
              <span className="truncate">Search tickets, devices, IPs, or jump...</span>
            </span>
            <kbd className="hidden sm:inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-surface-muted border border-borderc-subtle font-mono text-[10px] text-textc-secondary shrink-0">
              Ctrl K
            </kbd>
          </button>

          {/* Right Status & Controls */}
          <div className="flex items-center gap-2">
            <div
              className={`hidden xl:flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-semibold border ${
                wsConnected
                  ? "bg-sky-500/12 text-sky-600 dark:text-sky-400 border-sky-500/30"
                  : "bg-surface-elevated text-textc-muted border-borderc-subtle"
              }`}
              title={wsConnected ? "WebSocket live stream connected" : "Background polling sync active"}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${wsConnected ? "bg-sky-400 animate-pulse" : "bg-emerald-500"}`} />
              {wsConnected ? "WS LIVE" : "SYNC"}
            </div>

            <div
              className={`hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-semibold tracking-wide border ${
                mode === "SIMULATION"
                  ? "bg-amber-500/12 text-amber-700 dark:text-amber-400 border-amber-500/30"
                  : "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/30"
              }`}
              title="Current Network Monitoring Engine Mode"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  mode === "SIMULATION" ? "bg-amber-500" : "bg-emerald-500 animate-pulse"
                }`}
              />
              {mode === "SIMULATION" ? "SIMULATION LAB" : "REAL MONITOR"}
            </div>

            <button
              onClick={toggleTheme}
              className="p-2 rounded-xl border border-borderc-subtle bg-surface-elevated hover:border-sky-500/40 text-textc-secondary transition-colors"
              title={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
            >
              {theme === "dark" ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4 text-indigo-500" />}
            </button>

            <button
              onClick={() => setNotifDrawerOpen(true)}
              className="relative p-2 rounded-xl border border-borderc-subtle bg-surface-elevated hover:border-sky-500/40 text-textc-secondary transition-colors"
              title="Notifications"
            >
              <Bell className="h-4 w-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 h-4 min-w-[16px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center shadow-noc-glow-rose">
                  {unreadCount > 9 ? "9+" : unreadCount}
                </span>
              )}
            </button>

            <button
              onClick={async () => {
                await logout();
                navigate("/login");
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-borderc-subtle bg-surface-elevated hover:bg-rose-500/15 hover:border-rose-500/35 hover:text-rose-500 text-xs font-medium transition-colors"
              title="Sign Out"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Sign Out</span>
            </button>
          </div>
        </header>

        {/* Page Content with Subtle Entry Transition */}
        <main className="flex-1 p-4 lg:p-6 overflow-x-hidden">
          <div key={location.pathname} className="animate-page-in max-w-[1600px] mx-auto">
            <Outlet />
          </div>
        </main>
      </div>

      {/* Command Palette (Ctrl+K) */}
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} navItems={visibleNav} />

      {/* Notification Slide-over Drawer */}
      {notifDrawerOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-950/60 backdrop-blur-xs"
          onClick={() => setNotifDrawerOpen(false)}
        >
          <div
            className="w-full max-w-md bg-surface-panel border-l border-borderc-subtle h-full flex flex-col shadow-2xl animate-modal-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 border-b border-borderc-subtle flex items-center justify-between">
              <div className="font-display font-semibold text-sm flex items-center gap-2">
                <Bell className="h-4 w-4 text-sky-400" /> Notifications
                <span className="text-[11px] font-mono px-1.5 py-0.5 rounded-full bg-sky-500/15 text-sky-400">
                  {unreadCount} unread
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    setNotifDrawerOpen(false);
                    navigate("/notifications");
                  }}
                  className="text-xs text-sky-400 hover:underline font-medium"
                >
                  Open Centre
                </button>
                <button onClick={() => setNotifDrawerOpen(false)} className="p-1 rounded-lg hover:bg-surface-muted">
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-borderc-subtle">
              {(notifQuery.data?.results || []).map((n) => (
                <div key={n.id} className={`p-3.5 text-xs space-y-1.5 transition-colors ${!n.is_read ? "bg-sky-500/6" : ""}`}>
                  <div className="flex items-center justify-between gap-2">
                    <StatusBadge value={n.severity} />
                    <span className="text-[11px] font-mono text-textc-muted">
                      {new Date(n.created_at).toLocaleString()}
                    </span>
                  </div>
                  <div className="font-semibold text-textc-primary">{n.title}</div>
                  <div className="text-textc-secondary leading-relaxed">{n.message}</div>
                  <div className="flex items-center gap-3 pt-1">
                    {n.related_ticket && (
                      <button
                        onClick={() => {
                          setNotifDrawerOpen(false);
                          navigate(`/tickets/${n.related_ticket}`);
                        }}
                        className="text-sky-500 dark:text-sky-400 hover:underline font-mono font-medium"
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
                <div className="p-10 text-center text-xs text-textc-muted">No notifications yet.</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
