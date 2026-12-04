import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import type { IncidentItem, NetworkDevice, TicketListItem } from "../types";

export const DeviceDetailsPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [range, setRange] = useState("24h");

  const { data: device } = useQuery({
    queryKey: ["device", id],
    queryFn: () => api.get<NetworkDevice>(`/devices/${id}/`),
  });

  const { data: uptime } = useQuery({
    queryKey: ["device-uptime", id, range],
    queryFn: () =>
      api.get<{
        uptime_pct: number;
        total_checks: number;
        failure_count: number;
        avg_latency_ms: number | null;
        p95_latency_ms?: number | null;
        jitter_ms?: number | null;
        series: Array<{ checked_at: string; latency_ms: number | null; result: string }>;
      }>(`/devices/${id}/uptime/?range=${range}`),
  });

  const { data: incidents } = useQuery({
    queryKey: ["device-incidents", id],
    queryFn: () => api.get<{ results: IncidentItem[] }>(`/devices/${id}/incidents/`),
  });

  const { data: tickets } = useQuery({
    queryKey: ["device-tickets", id],
    queryFn: () => api.get<{ results: TicketListItem[] }>(`/devices/${id}/tickets/`),
  });

  const { data: history } = useQuery({
    queryKey: ["device-history", id],
    queryFn: () =>
      api.get<{ results: Array<{ id: number; previous_status: string; new_status: string; reason: string; changed_at: string }> }>(
        `/devices/${id}/history/`
      ),
  });

  if (!device) return <div className="p-6 text-xs text-textc-muted">Loading device profile...</div>;

  const chartData = (uptime?.series || []).map((p) => ({
    time: new Date(p.checked_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    latency: p.latency_ms ?? 0,
  }));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button onClick={() => navigate("/devices")} className="p-2 rounded-lg border border-borderc-subtle bg-surface-panel">
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-bold">{device.name}</h1>
              <StatusBadge value={device.status} />
              <StatusBadge value={device.criticality} />
            </div>
            <div className="text-xs font-mono text-textc-muted">
              {device.hostname} • {device.ip_address} • {device.category_name}
            </div>
          </div>
        </div>
        <select value={range} onChange={(e) => setRange(e.target.value)} className="px-3 py-1.5 rounded-lg border text-xs">
          <option value="1h">Last 1 Hour</option>
          <option value="6h">Last 6 Hours</option>
          <option value="24h">Last 24 Hours</option>
          <option value="7d">Last 7 Days</option>
          <option value="30d">Last 30 Days</option>
        </select>
      </div>

      {/* Metadata + Availability KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
        <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4">
          <div className="text-[11px] text-textc-muted uppercase">Availability ({range})</div>
          <div className="text-2xl font-bold font-mono text-emerald-500">{uptime?.uptime_pct ?? 100}%</div>
        </div>
        <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4">
          <div className="text-[11px] text-textc-muted uppercase">Latency (Avg / P95 / Jitter)</div>
          <div className="text-lg font-bold font-mono mt-1">
            {uptime?.avg_latency_ms ?? "—"} / {uptime?.p95_latency_ms ?? "—"} ms
          </div>
          <div className="text-[11px] text-textc-muted font-mono">Jitter: {uptime?.jitter_ms ?? "—"} ms</div>
        </div>
        <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4">
          <div className="text-[11px] text-textc-muted uppercase">Checks / Failures</div>
          <div className="text-2xl font-bold font-mono">{uptime?.total_checks ?? 0} / {uptime?.failure_count ?? 0}</div>
        </div>
        <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4">
          <div className="text-[11px] text-textc-muted uppercase">Monitoring Policy</div>
          <div className="text-sm font-semibold font-mono mt-1">
            {device.monitoring_config.method} ({device.monitoring_config.interval_seconds}s)
          </div>
          <div className="text-[11px] text-textc-muted">Fail threshold: {device.monitoring_config.failure_threshold}</div>
        </div>
      </div>

      {/* Latency Chart */}
      <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4">
        <h2 className="text-sm font-semibold mb-3">Latency History (ms)</h2>
        <div className="h-56">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
              <XAxis dataKey="time" stroke="var(--chart-axis)" tick={{ fontSize: 11 }} />
              <YAxis stroke="var(--chart-axis)" tick={{ fontSize: 11 }} />
              <Tooltip contentStyle={{ backgroundColor: "var(--chart-tooltip-bg)", borderColor: "var(--chart-tooltip-border)", fontSize: 12 }} />
              <Line type="monotone" dataKey="latency" name="Latency (ms)" stroke="#38bdf8" strokeWidth={2} dot={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Incidents, Tickets, Status History */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4 space-y-2 text-xs">
          <h2 className="text-sm font-semibold">Related Incidents</h2>
          {incidents?.results.map((inc) => (
            <div key={inc.id} className="p-2 rounded bg-surface-elevated border border-borderc-subtle flex justify-between">
              <div>
                <div className="font-semibold">#{inc.id} {inc.condition_type}</div>
                <div className="text-[11px] text-textc-muted">{new Date(inc.detected_at).toLocaleString()}</div>
              </div>
              <StatusBadge value={inc.status} />
            </div>
          ))}
          {incidents?.results.length === 0 && <div className="text-textc-muted">No incidents recorded.</div>}
        </div>

        <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4 space-y-2 text-xs">
          <h2 className="text-sm font-semibold">Related Tickets</h2>
          {tickets?.results.map((t) => (
            <div
              key={t.id}
              onClick={() => navigate(`/tickets/${t.id}`)}
              className="p-2 rounded bg-surface-elevated border border-borderc-subtle cursor-pointer hover:border-sky-500/40"
            >
              <div className="flex justify-between">
                <span className="font-mono font-semibold text-sky-400">{t.reference}</span>
                <StatusBadge value={t.status} />
              </div>
              <div className="truncate mt-0.5">{t.title}</div>
            </div>
          ))}
          {tickets?.results.length === 0 && <div className="text-textc-muted">No linked tickets.</div>}
        </div>

        <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4 space-y-2 text-xs">
          <h2 className="text-sm font-semibold">Status Transitions</h2>
          {history?.results.slice(0, 8).map((h) => (
            <div key={h.id} className="p-2 rounded bg-surface-elevated border border-borderc-subtle">
              <div className="font-semibold">{h.previous_status} → {h.new_status}</div>
              <div className="text-[11px] text-textc-muted">{h.reason}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
