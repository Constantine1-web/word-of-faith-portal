import React, { useMemo } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Server,
  ShieldAlert,
  Ticket,
  UserX,
} from "lucide-react";
import { api } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";

interface DashboardOverview {
  devices: { total: number; online: number; offline: number; degraded: number; unknown: number; maintenance: number };
  tickets: {
    total: number;
    open_tickets: number;
    critical_tickets: number;
    unassigned_tickets: number;
    approaching_sla: number;
    breached_sla: number;
    resolved_tickets: number;
  };
  metrics: { avg_response_minutes: number; avg_resolution_minutes: number; sla_compliance_pct: number };
  device_status_distribution: Array<{ name: string; value: number; color: string }>;
  availability_trend: Array<{ label: string; availability_pct: number; failed_checks: number; avg_latency_ms: number }>;
  tickets_by_priority: Array<{ priority: string; count: number }>;
  tickets_by_category: Array<{ category: string; count: number }>;
  tickets_by_department: Array<{ department: string; count: number }>;
  resolution_trend: Array<{ date: string; created: number; resolved: number }>;
  engineer_workload: Array<{ name: string; specialisation: string; availability: string; active: number; max: number }>;
  recent_incidents: Array<{
    id: number;
    device_name: string;
    device_ip: string;
    condition_type: string;
    status: string;
    failure_count: number;
    ticket_reference: string | null;
    detected_at: string;
  }>;
  activity_feed: Array<{ id: string; type: string; summary: string; actor: string; timestamp: string }>;
}

const tooltipStyle = {
  backgroundColor: "var(--chart-tooltip-bg)",
  borderColor: "var(--chart-tooltip-border)",
  color: "var(--text-primary)",
  borderRadius: "8px",
  fontSize: "12px",
};

export const OperationsOverviewPage: React.FC = () => {
  const navigate = useNavigate();
  const { data, isLoading } = useQuery({
    queryKey: ["dashboard", "overview"],
    queryFn: () => api.get<DashboardOverview>("/dashboard/overview/"),
    refetchInterval: 20000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
    placeholderData: keepPreviousData,
  });

  const activeDeviceStatuses = useMemo(
    () => (data ? data.device_status_distribution.filter((d) => d.value > 0) : []),
    [data]
  );

  if (isLoading || !data) {
    return <div className="text-sm text-textc-muted p-6">Loading real-time operations telemetry...</div>;
  }

  const kpis = [
    { label: "Registered Devices", value: data.devices.total, sub: `${data.devices.online} online`, icon: Server, tone: "text-sky-400" },
    { label: "Offline / Degraded", value: `${data.devices.offline} / ${data.devices.degraded}`, sub: "Infrastructure alerts", icon: ShieldAlert, tone: data.devices.offline > 0 ? "text-rose-500" : "text-amber-500" },
    { label: "Open Tickets", value: data.tickets.open_tickets, sub: `${data.tickets.critical_tickets} critical (P1)`, icon: Ticket, tone: "text-sky-400" },
    { label: "Unassigned Queue", value: data.tickets.unassigned_tickets, sub: "Awaiting engineer", icon: UserX, tone: data.tickets.unassigned_tickets > 0 ? "text-amber-500" : "text-emerald-500" },
    { label: "Approaching / Breached SLA", value: `${data.tickets.approaching_sla} / ${data.tickets.breached_sla}`, sub: `${data.metrics.sla_compliance_pct}% compliance`, icon: Clock, tone: data.tickets.breached_sla > 0 ? "text-rose-500" : "text-emerald-500" },
    { label: "Resolved Tickets", value: data.tickets.resolved_tickets, sub: `MTTR ${data.metrics.avg_resolution_minutes}m`, icon: CheckCircle2, tone: "text-emerald-500" },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">IT Operations Overview</h1>
          <p className="text-xs text-textc-muted">
            Live service-desk metrics, device health telemetry, SLA compliance, and incident activity.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="px-2.5 py-1 rounded-lg border border-borderc-subtle bg-surface-panel">
            Avg Response (MTTA): <strong className="font-mono">{data.metrics.avg_response_minutes}m</strong>
          </span>
          <span className="px-2.5 py-1 rounded-lg border border-borderc-subtle bg-surface-panel">
            Avg Resolution (MTTR): <strong className="font-mono">{data.metrics.avg_resolution_minutes}m</strong>
          </span>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
        {kpis.map((k) => {
          const Icon = k.icon;
          return (
            <div key={k.label} className="rounded-xl border border-borderc-subtle bg-surface-panel p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-textc-muted uppercase tracking-wider">{k.label}</span>
                <Icon className={`h-4 w-4 ${k.tone}`} />
              </div>
              <div className="text-2xl font-bold font-mono">{k.value}</div>
              <div className="text-[11px] text-textc-muted">{k.sub}</div>
            </div>
          );
        })}
      </div>

      {/* Monitoring Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 rounded-xl border border-borderc-subtle bg-surface-panel p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold">Network Availability & Latency Trend (24h)</h2>
            <Activity className="h-4 w-4 text-sky-400" />
          </div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data.availability_trend}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
                <XAxis dataKey="label" stroke="var(--chart-axis)" tick={{ fontSize: 11 }} />
                <YAxis domain={[0, 100]} stroke="var(--chart-axis)" tick={{ fontSize: 11 }} />
                <Tooltip contentStyle={tooltipStyle} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Area isAnimationActive={false} type="monotone" dataKey="availability_pct" name="Availability %" stroke="#10b981" fill="#10b981" fillOpacity={0.2} />
                <Area isAnimationActive={false} type="monotone" dataKey="avg_latency_ms" name="Avg Latency (ms)" stroke="#38bdf8" fill="#38bdf8" fillOpacity={0.12} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4">
          <h2 className="text-sm font-semibold mb-3">Device Status Distribution</h2>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  isAnimationActive={false}
                  data={activeDeviceStatuses}
                  dataKey="value"
                  nameKey="name"
                  innerRadius={48}
                  outerRadius={78}
                  paddingAngle={3}
                >
                  {activeDeviceStatuses.map((entry) => (
                    <Cell key={entry.name} fill={entry.color} />
                  ))}
                </Pie>
                <Tooltip contentStyle={tooltipStyle} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Helpdesk Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4">
          <h2 className="text-sm font-semibold mb-3">Tickets by Priority & Category</h2>
          <div className="h-60">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.tickets_by_priority}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
                <XAxis dataKey="priority" stroke="var(--chart-axis)" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} stroke="var(--chart-axis)" tick={{ fontSize: 11 }} />
                <Tooltip contentStyle={tooltipStyle} />
                <Bar isAnimationActive={false} dataKey="count" name="Tickets" fill="#0ea5e9" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4">
          <h2 className="text-sm font-semibold mb-3">Ticket Volume & Resolution Trend</h2>
          <div className="h-60">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data.resolution_trend}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
                <XAxis dataKey="date" stroke="var(--chart-axis)" tick={{ fontSize: 10 }} />
                <YAxis allowDecimals={false} stroke="var(--chart-axis)" tick={{ fontSize: 11 }} />
                <Tooltip contentStyle={tooltipStyle} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Line isAnimationActive={false} type="monotone" dataKey="created" name="Created" stroke="#f59e0b" strokeWidth={2} />
                <Line isAnimationActive={false} type="monotone" dataKey="resolved" name="Resolved" stroke="#10b981" strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4">
          <h2 className="text-sm font-semibold mb-3">Engineer Workload Distribution</h2>
          <div className="h-60">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.engineer_workload} layout="vertical">
                <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
                <XAxis type="number" allowDecimals={false} stroke="var(--chart-axis)" tick={{ fontSize: 11 }} />
                <YAxis dataKey="name" type="category" width={105} stroke="var(--chart-axis)" tick={{ fontSize: 10 }} />
                <Tooltip contentStyle={tooltipStyle} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar isAnimationActive={false} dataKey="active" name="Active" fill="#38bdf8" radius={[0, 4, 4, 0]} />
                <Bar isAnimationActive={false} dataKey="max" name="Capacity" fill="#475569" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Incidents & Live Feed */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-500" /> Recent Network Incidents
            </h2>
            <button onClick={() => navigate("/incidents")} className="text-xs text-sky-400 hover:underline">
              View All
            </button>
          </div>
          <div className="divide-y divide-borderc-subtle">
            {data.recent_incidents.map((inc) => (
              <div key={inc.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                <div className="min-w-0">
                  <div className="font-semibold truncate">
                    {inc.device_name} <span className="font-mono text-textc-muted">({inc.device_ip})</span>
                  </div>
                  <div className="text-textc-muted">
                    {inc.condition_type} • {inc.failure_count} failed probes • {inc.ticket_reference || "No ticket"}
                  </div>
                </div>
                <StatusBadge value={inc.status} />
              </div>
            ))}
            {data.recent_incidents.length === 0 && (
              <div className="py-6 text-center text-xs text-textc-muted">No incidents recorded.</div>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4 space-y-3">
          <h2 className="text-sm font-semibold">Live Operational Activity Feed</h2>
          <div className="divide-y divide-borderc-subtle max-h-72 overflow-y-auto">
            {data.activity_feed.map((item) => (
              <div key={item.id} className="py-2 text-xs flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium text-textc-primary">{item.summary}</div>
                  <div className="text-[11px] text-textc-muted">
                    {item.actor} • {item.type}
                  </div>
                </div>
                <span className="text-[11px] font-mono text-textc-muted shrink-0">
                  {new Date(item.timestamp).toLocaleTimeString()}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
