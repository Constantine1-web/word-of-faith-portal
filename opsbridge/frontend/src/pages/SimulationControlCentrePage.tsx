import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { FlaskConical, Play, RotateCcw, Wifi, WifiOff, Zap } from "lucide-react";
import { api } from "../api/client";
import { GuidedOutageTour, type SimDeviceSummary } from "../components/GuidedOutageTour";
import { StatusBadge } from "../components/StatusBadge";
import type { IncidentItem } from "../types";

type SimDevice = SimDeviceSummary;

export const SimulationControlCentrePage: React.FC = () => {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [lastOutput, setLastOutput] = useState<string | null>(null);

  const { data } = useQuery({
    queryKey: ["simulation-state"],
    queryFn: () =>
      api.get<{ monitoring_mode: string; devices: SimDevice[]; active_incidents: IncidentItem[] }>("/simulation/state/"),
    refetchInterval: 10000,
    refetchIntervalInBackground: false,
  });

  const refreshAll = () => {
    qc.invalidateQueries({ queryKey: ["simulation-state"] });
    qc.invalidateQueries({ queryKey: ["dashboard"] });
    qc.invalidateQueries({ queryKey: ["incidents"] });
    qc.invalidateQueries({ queryKey: ["tickets"] });
    qc.invalidateQueries({ queryKey: ["notifications"] });
  };

  const controlMut = useMutation({
    mutationFn: ({ deviceId, action }: { deviceId: number; action: string }) =>
      api.post(`/simulation/devices/${deviceId}/control/`, { action, run_check_now: true }),
    onSuccess: (_res, vars) => {
      setLastOutput(`Applied '${vars.action}' and executed an immediate simulated probe.`);
      refreshAll();
    },
  });

  const mainRouterOutageMut = useMutation({
    mutationFn: () => api.post<{ cycle_results: Array<{ incident?: { ticket_ref?: string; action?: string } }> }>(
      "/simulation/scenarios/main-router-outage/",
      { auto_run_threshold: true }
    ),
    onSuccess: (res) => {
      const created = res.cycle_results.find((r) => r.incident?.ticket_ref);
      setLastOutput(
        created?.incident?.ticket_ref
          ? `Main Router Outage scenario executed: Incident & P1 Ticket ${created.incident.ticket_ref} automatically created and assigned!`
          : "Main Router marked OFFLINE and threshold monitoring cycles executed."
      );
      refreshAll();
    },
  });

  const runCycleMut = useMutation({
    mutationFn: () => api.post<{ executed: number }>("/simulation/run-cycle/", {}),
    onSuccess: (res) => {
      setLastOutput(`Executed monitoring cycle across ${res.executed} active devices.`);
      refreshAll();
    },
  });

  const resetMut = useMutation({
    mutationFn: () => api.post("/simulation/reset/", {}),
    onSuccess: () => {
      setLastOutput("Laboratory reset: all simulated devices restored to NORMAL / ONLINE.");
      refreshAll();
    },
  });

  const restoreWithThresholdMut = useMutation({
    mutationFn: async ({ deviceId, recoveryThreshold }: { deviceId: number; recoveryThreshold: number }) => {
      await api.post(`/simulation/devices/${deviceId}/control/`, { action: "restore", run_check_now: true });
      for (let i = 1; i < recoveryThreshold; i++) {
        await api.post("/simulation/run-cycle/", { device_id: deviceId });
      }
    },
    onSuccess: (_res, vars) => {
      setLastOutput(
        `Device restored to NORMAL and executed ${vars.recoveryThreshold} recovery checks to verify ONLINE recovery.`
      );
      refreshAll();
    },
  });

  const anyBusy =
    controlMut.isPending ||
    mainRouterOutageMut.isPending ||
    runCycleMut.isPending ||
    resetMut.isPending ||
    restoreWithThresholdMut.isPending;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-extrabold tracking-tight flex items-center gap-2.5">
            <FlaskConical className="h-5 w-5 text-amber-500" /> Simulation Control Centre
          </h1>
          <p className="text-xs text-textc-muted">
            Simulated corporate network laboratory (192.168.10.x). Trigger controlled outages, latency, packet loss, and recovery.
          </p>
        </div>

        <div className="flex flex-wrap gap-2 text-xs">
          <button
            onClick={() => mainRouterOutageMut.mutate()}
            disabled={anyBusy}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-gradient-to-r from-rose-600 to-red-600 hover:from-rose-500 hover:to-red-500 disabled:opacity-50 text-white font-semibold shadow-noc-glow-rose transition-all"
          >
            <Zap className="h-4 w-4" /> Trigger Main Router Outage Demo
          </button>
          <button
            onClick={() => runCycleMut.mutate()}
            disabled={anyBusy}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-gradient-to-r from-sky-600 to-indigo-600 hover:from-sky-500 hover:to-indigo-500 disabled:opacity-50 text-white font-semibold shadow-noc-glow-sky transition-all"
          >
            <Play className="h-4 w-4" /> Run Monitoring Cycle Now
          </button>
          <button
            onClick={() => resetMut.mutate()}
            disabled={anyBusy}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-borderc-subtle bg-surface-panel hover:border-sky-500/45 disabled:opacity-50 font-semibold transition-colors"
          >
            <RotateCcw className="h-4 w-4" /> Reset Lab
          </button>
        </div>
      </div>

      {lastOutput && (
        <div className="rounded-xl border border-sky-500/40 bg-sky-500/10 p-3 text-xs text-sky-400 font-medium">
          {lastOutput}
        </div>
      )}

      {data && (
        <GuidedOutageTour
          devices={data.devices}
          activeIncidents={data.active_incidents}
          onTriggerOutage={() => mainRouterOutageMut.mutate()}
          onRunCycle={() => runCycleMut.mutate()}
          onRestoreDevice={(deviceId, recoveryThreshold) =>
            restoreWithThresholdMut.mutate({ deviceId, recoveryThreshold })
          }
          onResetLab={() => resetMut.mutate()}
          busy={anyBusy}
        />
      )}

      {/* Active Incidents Banner */}
      {data && data.active_incidents.length > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 space-y-2 text-xs">
          <div className="font-semibold text-amber-500">Active Automated Incidents ({data.active_incidents.length})</div>
          <div className="flex flex-wrap gap-2">
            {data.active_incidents.map((inc) => (
              <button
                key={inc.id}
                onClick={() => inc.ticket_id && navigate(`/tickets/${inc.ticket_id}`)}
                className="px-3 py-1.5 rounded-lg border border-borderc-subtle bg-surface-panel flex items-center gap-2 hover:border-sky-500/50"
              >
                <span className="font-semibold">{inc.device_name}</span>
                <StatusBadge value={inc.status} />
                {inc.ticket_reference && <span className="font-mono text-sky-400">{inc.ticket_reference}</span>}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Lab Device Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
        {data?.devices.map((dev) => (
          <div key={dev.id} className="rounded-xl border border-borderc-subtle bg-surface-panel p-4 space-y-3 text-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-bold text-sm">{dev.device_name}</div>
                <div className="font-mono text-[11px] text-textc-muted">{dev.ip_address} • {dev.category_name}</div>
              </div>
              <StatusBadge value={dev.device_status} />
            </div>

            <div className="p-2 rounded bg-surface-elevated border border-borderc-subtle space-y-1 text-[11px]">
              <div className="flex justify-between">
                <span className="text-textc-muted">Lab Condition:</span>
                <span className="font-semibold">{dev.forced_status}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-textc-muted">Failure Counter:</span>
                <span className="font-mono">{dev.consecutive_failures} / {dev.failure_threshold}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-textc-muted">Recovery Counter:</span>
                <span className="font-mono">{dev.consecutive_successes} / {dev.recovery_threshold}</span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                onClick={() => controlMut.mutate({ deviceId: dev.device_id, action: "set_offline" })}
                className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-500 font-semibold"
              >
                <WifiOff className="h-3 w-3" /> Offline
              </button>
              <button
                onClick={() => controlMut.mutate({ deviceId: dev.device_id, action: "restore" })}
                className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-500 font-semibold"
              >
                <Wifi className="h-3 w-3" /> Restore
              </button>
              <button
                onClick={() => controlMut.mutate({ deviceId: dev.device_id, action: "set_degraded" })}
                className="px-2 py-1.5 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-500 font-semibold"
              >
                High Latency
              </button>
              <button
                onClick={() => controlMut.mutate({ deviceId: dev.device_id, action: "set_packet_loss" })}
                className="px-2 py-1.5 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-500 font-semibold"
              >
                Packet Loss
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
