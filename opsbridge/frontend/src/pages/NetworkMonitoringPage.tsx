import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Activity, RefreshCw } from "lucide-react";
import { api } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import type { NetworkDevice, PaginatedResponse } from "../types";

interface CheckRow {
  id: number;
  device: number;
  device_name: string;
  device_ip: string;
  check_type: string;
  environment: string;
  result: string;
  latency_ms: number | null;
  packet_loss_pct: number;
  error_message: string;
  checked_at: string;
}

export const NetworkMonitoringPage: React.FC = () => {
  const navigate = useNavigate();
  const [range, setRange] = useState("24h");
  const [resultFilter, setResultFilter] = useState("");

  const devicesQuery = useQuery({
    queryKey: ["devices", "monitoring"],
    queryFn: () => api.get<PaginatedResponse<NetworkDevice>>("/devices/?page_size=50"),
    refetchInterval: 15000,
    refetchIntervalInBackground: false,
  });

  const checksParams = new URLSearchParams({ range, page_size: "40" });
  if (resultFilter) checksParams.set("result", resultFilter);

  const checksQuery = useQuery({
    queryKey: ["monitoring-checks", range, resultFilter],
    queryFn: () => api.get<PaginatedResponse<CheckRow>>(`/monitoring/checks/?${checksParams.toString()}`),
    refetchInterval: 15000,
    refetchIntervalInBackground: false,
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Network Monitoring</h1>
          <p className="text-xs text-textc-muted">
            Live infrastructure health matrix, latency/loss telemetry, and historical check stream.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select value={range} onChange={(e) => setRange(e.target.value)} className="px-2.5 py-1.5 rounded-lg border text-xs">
            <option value="1h">Last 1 Hour</option>
            <option value="6h">Last 6 Hours</option>
            <option value="24h">Last 24 Hours</option>
            <option value="7d">Last 7 Days</option>
            <option value="30d">Last 30 Days</option>
          </select>
          <select value={resultFilter} onChange={(e) => setResultFilter(e.target.value)} className="px-2.5 py-1.5 rounded-lg border text-xs">
            <option value="">All Results</option>
            <option value="SUCCESS">Success</option>
            <option value="DEGRADED">Degraded</option>
            <option value="FAILURE">Failure</option>
          </select>
          <button
            onClick={() => {
              devicesQuery.refetch();
              checksQuery.refetch();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-borderc-subtle bg-surface-panel text-xs"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>
      </div>

      {/* Live Device Health Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {devicesQuery.data?.results.map((dev) => (
          <div
            key={dev.id}
            onClick={() => navigate(`/devices/${dev.id}`)}
            className="rounded-xl border border-borderc-subtle bg-surface-panel p-4 cursor-pointer hover:border-sky-500/50 transition-colors space-y-2"
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold text-sm truncate">{dev.name}</span>
              <StatusBadge value={dev.status} />
            </div>
            <div className="text-xs font-mono text-textc-muted">{dev.ip_address}</div>
            <div className="flex items-center justify-between text-[11px] text-textc-secondary pt-1 border-t border-borderc-subtle">
              <span>{dev.monitoring_config.method} ({dev.monitoring_config.interval_seconds}s)</span>
              <span>Fails: {dev.consecutive_failures}/{dev.monitoring_config.failure_threshold}</span>
            </div>
          </div>
        ))}
      </div>

      {/* Monitoring Checks Table */}
      <div className="rounded-xl border border-borderc-subtle bg-surface-panel overflow-x-auto">
        <div className="p-3 border-b border-borderc-subtle flex items-center gap-2 text-sm font-semibold">
          <Activity className="h-4 w-4 text-sky-400" /> Recent Monitoring Checks
        </div>
        <table className="w-full text-left text-xs">
          <thead className="border-b border-borderc-subtle bg-surface-elevated text-textc-muted uppercase text-[11px]">
            <tr>
              <th className="p-3">Timestamp</th>
              <th className="p-3">Device</th>
              <th className="p-3">Environment</th>
              <th className="p-3">Method</th>
              <th className="p-3">Result</th>
              <th className="p-3">Latency</th>
              <th className="p-3">Loss %</th>
              <th className="p-3">Diagnostic</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-borderc-subtle">
            {checksQuery.data?.results.map((c) => (
              <tr key={c.id} className="hover:bg-surface-elevated/60">
                <td className="p-3 font-mono whitespace-nowrap">{new Date(c.checked_at).toLocaleString()}</td>
                <td className="p-3 font-medium">
                  {c.device_name} <span className="font-mono text-textc-muted">({c.device_ip})</span>
                </td>
                <td className="p-3"><StatusBadge value={c.environment === "SIMULATION" ? "SIMULATED" : "ONLINE"} /></td>
                <td className="p-3 font-mono">{c.check_type}</td>
                <td className="p-3"><StatusBadge value={c.result} /></td>
                <td className="p-3 font-mono">{c.latency_ms !== null ? `${c.latency_ms} ms` : "—"}</td>
                <td className="p-3 font-mono">{c.packet_loss_pct}%</td>
                <td className="p-3 text-textc-muted max-w-xs truncate">{c.error_message || "OK"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
