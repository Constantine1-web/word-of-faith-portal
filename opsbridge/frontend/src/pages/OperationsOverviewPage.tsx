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
  ArrowUpRight,
  CheckCircle2,
  Clock,
  FlaskConical,
  PlusCircle,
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
  borderRadius: "12px",
  fontSize: "12px",
  boxShadow: "0 10px 30px -10px rgba(0, 0, 0, 0.45)",
};

const PRIORITY_COLORS: Record<string, string> = {
  P1: "#f43f5e",
  P2: "#f59e0b",
  P3: "#38bdf8",
  P4: "#94a3b8",
};

const MiniSparkline: React.FC<{ values: number[]; color: string }> = ({ values, color }) => {
  if (values.length < 2) return null;
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const span = Math.max(max - min, 1);
  const pts = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * 64;
      const y = 20 - ((v - min) / span) * 16;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg width="64" height="22" viewBox="0 0 64 22" className="shrink-0 overflow-visible opacity-85">
      <polyline fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" points={pts} />
    </svg>
  );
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
    return (
      <div className="space-y-4 p-2">
        <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-28 rounded-2xl border border-borderc-subtle bg-surface-panel animate-pulse" />
          ))}
        </div>
        <div className="h-72 rounded-2xl border border-borderc-subtle bg-surface-panel animate-pulse" />
      </div>
    );
  }

  const availSeries = data.availability_trend.map((p) => p.availability_pct);
  const createdSeries = data.resolution_trend.map((p) => p.created);
  const resolvedSeries = data.resolution_trend.map((p) => p.resolved);
  const hasOutages = data.devices.offline > 0 || data.tickets.critical_tickets > 0;

  const kpis = [
    {
      label: "Registered Devices",
      value: data.devices.total,
      sub: `${data.devices.online} online`,
      icon: Server,
      tone: "text-sky-500 dark:text-sky-400",
      bg: "bg-sky-500/12",
      bar: "from-sky-500 to-cyan-400",
      spark: availSeries,
      sparkColor: "#38bdf8",
      to: "/devices",
    },
    {
      label: "Offline / Degraded",
      value: `${data.devices.offline} / ${data.devices.degraded}`,
      sub: data.devices.offline > 0 ? "Active outages" : "All links healthy",
      icon: ShieldAlert,
      tone: data.devices.offline > 0 ? "text-rose-500" : "text-emerald-500",
      bg: data.devices.offline > 0 ? "bg-rose-500/12" : "bg-emerald-500/12",
      bar: data.devices.offline > 0 ? "from-rose-500 to-orange-500" : "from-emerald-500 to-teal-400",
      to: "/monitoring",
    },
    {
      label: "Open Tickets",
      value: data.tickets.open_tickets,
      sub: `${data.tickets.critical_tickets} critical (P1)`,
      icon: Ticket,
      tone: "text-indigo-500 dark:text-indigo-400",
      bg: "bg-indigo-500/12",
      bar: "from-indigo-500 to-sky-500",
      spark: createdSeries,
      sparkColor: "#818cf8",
      to: "/tickets",
    },
    {
      label: "Unassigned Queue",
      value: data.tickets.unassigned_tickets,
      sub: data.tickets.unassigned_tickets > 0 ? "Awaiting engineer" : "Queue balanced",
      icon: UserX,
      tone: data.tickets.unassigned_tickets > 0 ? "text-amber-500" : "text-emerald-500",
      bg: data.tickets.unassigned_tickets > 0 ? "bg-amber-500/12" : "bg-emerald-500/12",
      bar: data.tickets.unassigned_tickets > 0 ? "from-amber-500 to-yellow-400" : "from-emerald-500 to-cyan-400",
      to: "/tickets",
    },
    {
      label: "SLA Watch / Breach",
      value: `${data.tickets.approaching_sla} / ${data.tickets.breached_sla}`,
      sub: `${data.metrics.sla_compliance_pct}% compliance`,
      icon: Clock,
      tone: data.tickets.breached_sla > 0 ? "text-rose-500" : "text-emerald-500",
      bg: data.tickets.breached_sla > 0 ? "bg-rose-500/12" : "bg-emerald-500/12",
      bar: data.tickets.breached_sla > 0 ? "from-rose-500 to-amber-500" : "from-emerald-500 to-sky-400",
      to: "/reports",
    },
    {
      label: "Resolved Tickets",
      value: data.tickets.resolved_tickets,
      sub: `MTTR ${data.metrics.avg_resolution_minutes}m`,
      icon: CheckCircle2,
      tone: "text-emerald-500 dark:text-emerald-400",
      bg: "bg-emerald-500/12",
      bar: "from-emerald-500 to-teal-400",
      spark: resolvedSeries,
      sparkColor: "#10b981",
      to: "/tickets",
    },
  ];

  return (
    <div className="space-y-6">
      {/* NOC Hero Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-2xl font-extrabold tracking-tight">IT Operations Overview</h1>
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-semibold tracking-wider uppercase border ${
                hasOutages
                  ? "bg-rose-500/12 text-rose-600 dark:text-rose-400 border-rose-500/35"
                  : "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/30"
              }`}
            >
              <span className="relative flex h-1.5 w-1.5">
                <span
                  className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${
                    hasOutages ? "bg-rose-500" : "bg-emerald-500"
                  }`}
                />
                <span className={`relative inline-flex rounded-full h-1.5 w-1.5 ${hasOutages ? "bg-rose-500" : "bg-emerald-500"}`} />
              </span>
              {hasOutages ? "Attention Required" : "Operational"}
            </span>
          </div>
          <p className="text-xs text-textc-muted">
            Real-time service desk metrics, infrastructure availability telemetry, SLA posture, and incident response stream.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="px-3 py-1.5 rounded-xl border border-borderc-subtle bg-surface-panel shadow-noc-card">
            MTTA <strong className="font-mono text-sky-500 dark:text-sky-400 ml-1 tabular-nums">{data.metrics.avg_response_minutes}m</strong>
          </span>
          <span className="px-3 py-1.5 rounded-xl border border-borderc-subtle bg-surface-panel shadow-noc-card">
            MTTR <strong className="font-mono text-emerald-500 dark:text-emerald-400 ml-1 tabular-nums">{data.metrics.avg_resolution_minutes}m</strong>
          </span>
          <button
            onClick={() => navigate("/simulation")}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-borderc-subtle bg-surface-panel hover:border-amber-500/50 text-xs font-semibold transition-colors"
          >
            <FlaskConical className="h-3.5 w-3.5 text-amber-500" /> Lab Demo
          </button>
          <button
            onClick={() => navigate("/tickets/new")}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gradient-to-r from-sky-600 to-indigo-600 hover:from-sky-500 hover:to-indigo-500 text-white text-xs font-semibold shadow-noc-glow-sky transition-all"
          >
            <PlusCircle className="h-3.5 w-3.5" /> New Ticket
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3.5">
        {kpis.map((k) => {
          const Icon = k.icon;
          return (
            <button
              key={k.label}
              type="button"
              onClick={() => navigate(k.to)}
              className="group relative text-left rounded-2xl noc-card noc-card-interactive p-4 overflow-hidden space-y-2.5"
            >
              <div className={`absolute top-0 left-0 right-0 h-0.5 bg-gradient-to-r ${k.bar} opacity-80`} />
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-semibold text-textc-muted uppercase tracking-wider truncate">
                  {k.label}
                </span>
                <span className={`p-1.5 rounded-lg ${k.bg}`}>
                  <Icon className={`h-3.5 w-3.5 ${k.tone}`} />
                </span>
              </div>
              <div className="flex items-end justify-between gap-2">
                <div className="text-2xl font-display font-bold font-mono tabular-nums leading-none">{k.value}</div>
                {k.spark && <MiniSparkline values={k.spark} color={k.sparkColor} />}
              </div>
              <div className="text-[11px] text-textc-muted flex items-center justify-between">
                <span className="truncate">{k.sub}</span>
                <ArrowUpRight className="h-3 w-3 opacity-0 group-hover:opacity-100 text-sky-400 transition-opacity shrink-0" />
              </div>
            </button>
          );
        })}
      </div>

      {/* Monitoring Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 rounded-2xl noc-card p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-sm font-bold">Network Availability &amp; Latency Trend (24h)</h2>
              <p className="text-[11px] text-textc-muted">Rolling probe availability percentage and average RTT response</p>
            </div>
            <span className="p-2 rounded-xl bg-sky-500/12 text-sky-400">
              <Activity className="h-4 w-4" />
            </span>
          </div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data.availability_trend}>
                <defs>
                  <linearGradient id="availGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#10b981" stopOpacity={0.35} />
                    <stop offset="95%" stopColor="#10b981" stopOpacity={0.02} />
                  </linearGradient>
                  <linearGradient id="latGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#38bdf8" stopOpacity={0.28} />
                    <stop offset="95%" stopColor="#38bdf8" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
                <XAxis dataKey="label" stroke="var(--chart-axis)" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                <YAxis domain={[0, 100]} stroke="var(--chart-axis)" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                <Tooltip contentStyle={tooltipStyle} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Area
                  isAnimationActive={false}
                  type="monotone"
                  dataKey="availability_pct"
                  name="Availability %"
                  stroke="#10b981"
                  strokeWidth={2.2}
                  fill="url(#availGrad)"
                />
                <Area
                  isAnimationActive={false}
                  type="monotone"
                  dataKey="avg_latency_ms"
                  name="Avg Latency (ms)"
                  stroke="#38bdf8"
                  strokeWidth={2}
                  fill="url(#latGrad)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-2xl noc-card p-5 flex flex-col">
          <div className="mb-2">
            <h2 className="text-sm font-bold">Device Status Distribution</h2>
            <p className="text-[11px] text-textc-muted">Fleet operational breakdown</p>
          </div>
          <div className="relative h-64 flex-1">
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center pb-6">
              <div className="text-2xl font-display font-extrabold font-mono tabular-nums">
                {data.devices.online}/{data.devices.total}
              </div>
              <div className="text-[10px] uppercase tracking-wider text-textc-muted font-semibold">Online</div>
            </div>
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  isAnimationActive={false}
                  data={activeDeviceStatuses}
                  dataKey="value"
                  nameKey="name"
                  innerRadius={56}
                  outerRadius={82}
                  paddingAngle={4}
                  strokeWidth={0}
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
        <div className="rounded-2xl noc-card p-5">
          <h2 className="text-sm font-bold mb-1">Tickets by Priority</h2>
          <p className="text-[11px] text-textc-muted mb-3">Severity distribution across active &amp; historical queue</p>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.tickets_by_priority}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
                <XAxis dataKey="priority" stroke="var(--chart-axis)" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                <YAxis allowDecimals={false} stroke="var(--chart-axis)" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                <Tooltip contentStyle={tooltipStyle} />
                <Bar isAnimationActive={false} dataKey="count" name="Tickets" radius={[6, 6, 0, 0]} maxBarSize={42}>
                  {data.tickets_by_priority.map((entry) => (
                    <Cell key={entry.priority} fill={PRIORITY_COLORS[entry.priority] || "#38bdf8"} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-2xl noc-card p-5">
          <h2 className="text-sm font-bold mb-1">Ticket Volume &amp; Resolution</h2>
          <p className="text-[11px] text-textc-muted mb-3">Inbound vs resolved tickets trend</p>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data.resolution_trend}>
                <defs>
                  <linearGradient id="createdGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.28} />
                    <stop offset="95%" stopColor="#f59e0b" stopOpacity={0.02} />
                  </linearGradient>
                  <linearGradient id="resolvedGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#10b981" stopOpacity={0.32} />
                    <stop offset="95%" stopColor="#10b981" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
                <XAxis dataKey="date" stroke="var(--chart-axis)" tick={{ fontSize: 10 }} tickLine={false} axisLine={false} />
                <YAxis allowDecimals={false} stroke="var(--chart-axis)" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                <Tooltip contentStyle={tooltipStyle} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Area isAnimationActive={false} type="monotone" dataKey="created" name="Created" stroke="#f59e0b" strokeWidth={2} fill="url(#createdGrad)" />
                <Area isAnimationActive={false} type="monotone" dataKey="resolved" name="Resolved" stroke="#10b981" strokeWidth={2} fill="url(#resolvedGrad)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-2xl noc-card p-5">
          <h2 className="text-sm font-bold mb-1">Engineer Workload Capacity</h2>
          <p className="text-[11px] text-textc-muted mb-3">Active assignments vs max concurrent slots</p>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.engineer_workload} layout="vertical">
                <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" horizontal={false} />
                <XAxis type="number" allowDecimals={false} stroke="var(--chart-axis)" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                <YAxis dataKey="name" type="category" width={105} stroke="var(--chart-axis)" tick={{ fontSize: 10 }} tickLine={false} axisLine={false} />
                <Tooltip contentStyle={tooltipStyle} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar isAnimationActive={false} dataKey="active" name="Active" fill="#38bdf8" radius={[0, 6, 6, 0]} />
                <Bar isAnimationActive={false} dataKey="max" name="Capacity" fill="#334155" radius={[0, 6, 6, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Incidents & Live Activity Feed */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-2xl noc-card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-500" /> Recent Network Incidents
            </h2>
            <button
              onClick={() => navigate("/incidents")}
              className="text-xs font-semibold text-sky-500 dark:text-sky-400 hover:underline"
            >
              View All
            </button>
          </div>
          <div className="divide-y divide-borderc-subtle">
            {data.recent_incidents.map((inc) => (
              <div
                key={inc.id}
                onClick={() => navigate("/incidents")}
                className="py-2.5 px-2 -mx-2 rounded-xl hover:bg-surface-elevated cursor-pointer flex items-center justify-between gap-3 text-xs transition-colors"
              >
                <div className="min-w-0">
                  <div className="font-semibold truncate">
                    {inc.device_name} <span className="font-mono text-textc-muted">({inc.device_ip})</span>
                  </div>
                  <div className="text-[11px] text-textc-muted">
                    {inc.condition_type.replace(/_/g, " ")} • {inc.failure_count} failed probes •{" "}
                    <span className="font-mono text-sky-500 dark:text-sky-400">{inc.ticket_reference || "No ticket"}</span>
                  </div>
                </div>
                <StatusBadge value={inc.status} />
              </div>
            ))}
            {data.recent_incidents.length === 0 && (
              <div className="py-8 text-center text-xs text-textc-muted">No incidents recorded.</div>
            )}
          </div>
        </div>

        <div className="rounded-2xl noc-card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-sky-400 animate-pulse" /> Live Operational Feed
            </h2>
            <span className="text-[10px] font-mono text-textc-muted uppercase">Audit Stream</span>
          </div>
          <div className="divide-y divide-borderc-subtle max-h-72 overflow-y-auto pr-1">
            {data.activity_feed.map((item) => (
              <div key={item.id} className="py-2.5 text-xs flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-medium text-textc-primary leading-snug">{item.summary}</div>
                  <div className="text-[11px] text-textc-muted mt-0.5">
                    {item.actor} • <span className="font-mono">{item.type}</span>
                  </div>
                </div>
                <span className="text-[11px] font-mono text-textc-muted tabular-nums shrink-0">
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
