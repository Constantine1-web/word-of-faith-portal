import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  ExternalLink,
  GitBranch,
  Play,
  RotateCcw,
  ShieldCheck,
  Wifi,
  Zap,
} from "lucide-react";
import { StatusBadge } from "./StatusBadge";
import type { IncidentItem } from "../types";

export interface SimDeviceSummary {
  id: number;
  device_id: number;
  device_name: string;
  hostname: string;
  ip_address: string;
  category_name: string;
  criticality: string;
  device_status: string;
  consecutive_failures: number;
  consecutive_successes: number;
  failure_threshold: number;
  recovery_threshold: number;
  forced_status: string;
  scenario_name: string;
}

interface GuidedOutageTourProps {
  devices: SimDeviceSummary[];
  activeIncidents: IncidentItem[];
  onTriggerOutage: () => void;
  onRunCycle: () => void;
  onRestoreDevice: (deviceId: number, recoveryThreshold: number) => void;
  onResetLab: () => void;
  busy: boolean;
}

export const GuidedOutageTour: React.FC<GuidedOutageTourProps> = ({
  devices,
  activeIncidents,
  onTriggerOutage,
  onRunCycle,
  onRestoreDevice,
  onResetLab,
  busy,
}) => {
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(true);
  const [dedupRunCount, setDedupRunCount] = useState(0);
  const [inspectedTicket, setInspectedTicket] = useState(false);

  const mainRouter =
    devices.find((d) => d.ip_address === "192.168.10.1") ||
    devices.find((d) => d.category_name.toLowerCase().includes("router"));

  const routerIncident = mainRouter
    ? activeIncidents.find((inc) => inc.device === mainRouter.device_id)
    : undefined;

  const routerOffline = mainRouter?.device_status === "OFFLINE";
  const step1Done = Boolean(routerIncident) || routerOffline;
  const step2Done =
    Boolean(routerIncident) &&
    (dedupRunCount > 0 || routerIncident!.failure_count > (mainRouter?.failure_threshold ?? 3));
  const step3Done = Boolean(routerIncident?.ticket_id) && (inspectedTicket || routerIncident?.status === "RECOVERED");
  const step4Done =
    mainRouter?.device_status === "ONLINE" &&
    (!routerIncident || routerIncident.status === "RECOVERED");

  const completedSteps = [step1Done, step2Done, step3Done, step4Done].filter(Boolean).length;

  return (
    <section className="rounded-xl border border-sky-500/30 bg-surface-panel overflow-hidden">
      <div className="px-4 py-3 border-b border-borderc-subtle flex flex-wrap items-center justify-between gap-2 bg-sky-500/5">
        <div className="flex items-center gap-2.5">
          <div className="h-7 w-7 rounded-lg bg-sky-600/20 text-sky-400 flex items-center justify-center">
            <Compass className="h-4 w-4" />
          </div>
          <div>
            <div className="text-xs font-bold flex items-center gap-2">
              Guided Demo: Main Router Outage Walkthrough
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-sky-500/15 text-sky-400 border border-sky-500/30">
                {completedSteps}/4 automated phases
              </span>
            </div>
            <p className="text-[11px] text-textc-muted">
              Demonstrates threshold detection, topology suppression, P1 deduplication, weighted assignment, recovery, and audit verification.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-borderc-subtle bg-surface-elevated hover:bg-surface-muted text-xs font-medium"
        >
          {expanded ? (
            <>
              Hide Tour <ChevronUp className="h-3.5 w-3.5" />
            </>
          ) : (
            <>
              Open Tour <ChevronDown className="h-3.5 w-3.5" />
            </>
          )}
        </button>
      </div>

      {expanded && (
        <div className="p-4 space-y-3 text-xs">
          {mainRouter && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-borderc-subtle bg-surface-elevated px-3 py-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{mainRouter.device_name}</span>
                <span className="font-mono text-textc-muted">({mainRouter.ip_address})</span>
                <StatusBadge value={mainRouter.device_status} />
                {routerIncident && (
                  <>
                    <span className="text-textc-muted">Incident:</span>
                    <StatusBadge value={routerIncident.status} />
                    {routerIncident.ticket_reference && (
                      <span className="font-mono text-sky-400">{routerIncident.ticket_reference}</span>
                    )}
                    {routerIncident.assigned_engineer_name && (
                      <span className="text-textc-muted">
                        Assigned: <strong className="text-textc-primary">{routerIncident.assigned_engineer_name}</strong>
                      </span>
                    )}
                  </>
                )}
              </div>
              <span className="font-mono text-textc-muted">
                Failures: {mainRouter.consecutive_failures}/{mainRouter.failure_threshold} | Successes:{" "}
                {mainRouter.consecutive_successes}/{mainRouter.recovery_threshold}
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3">
            {/* Phase 1 */}
            <div className="rounded-lg border border-borderc-subtle bg-surface-elevated p-3 flex flex-col justify-between gap-2.5">
              <div className="space-y-1">
                <div className="flex items-center justify-between font-semibold">
                  <span>1. Trigger Outage</span>
                  {step1Done && <CheckCircle2 className="h-4 w-4 text-emerald-500" />}
                </div>
                <p className="text-[11px] text-textc-muted">
                  Fail Main Router across {mainRouter?.failure_threshold ?? 3} checks to generate a P1 ticket & assign Networking.
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={onTriggerOutage}
                className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-semibold"
              >
                <Zap className="h-3.5 w-3.5" /> Trigger Outage
              </button>
            </div>

            {/* Phase 2 */}
            <div className="rounded-lg border border-borderc-subtle bg-surface-elevated p-3 flex flex-col justify-between gap-2.5">
              <div className="space-y-1">
                <div className="flex items-center justify-between font-semibold">
                  <span>2. Test Deduplication</span>
                  {step2Done && <CheckCircle2 className="h-4 w-4 text-emerald-500" />}
                </div>
                <p className="text-[11px] text-textc-muted">
                  Run another monitoring cycle while offline. Evidence appends without opening duplicate tickets.
                </p>
              </div>
              <button
                type="button"
                disabled={busy || !step1Done}
                onClick={() => {
                  setDedupRunCount((c) => c + 1);
                  onRunCycle();
                }}
                className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white font-semibold"
              >
                <Play className="h-3.5 w-3.5" /> Run Extra Cycle
              </button>
            </div>

            {/* Phase 3 */}
            <div className="rounded-lg border border-borderc-subtle bg-surface-elevated p-3 flex flex-col justify-between gap-2.5">
              <div className="space-y-1">
                <div className="flex items-center justify-between font-semibold">
                  <span>3. Inspect Ticket & Tree</span>
                  {step3Done && <CheckCircle2 className="h-4 w-4 text-emerald-500" />}
                </div>
                <p className="text-[11px] text-textc-muted">
                  Review correlated P1 SLA timers, assignment score rationale, and suppressed downstream nodes.
                </p>
              </div>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  disabled={!routerIncident?.ticket_id}
                  onClick={() => {
                    setInspectedTicket(true);
                    if (routerIncident?.ticket_id) navigate(`/tickets/${routerIncident.ticket_id}`);
                  }}
                  className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border border-borderc-subtle bg-surface-panel hover:border-sky-500/50 disabled:opacity-40 font-semibold"
                >
                  <ExternalLink className="h-3 w-3" /> Ticket
                </button>
                <button
                  type="button"
                  onClick={() => navigate("/topology")}
                  className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border border-borderc-subtle bg-surface-panel hover:border-sky-500/50 font-semibold"
                >
                  <GitBranch className="h-3 w-3" /> Topology
                </button>
              </div>
            </div>

            {/* Phase 4 */}
            <div className="rounded-lg border border-borderc-subtle bg-surface-elevated p-3 flex flex-col justify-between gap-2.5">
              <div className="space-y-1">
                <div className="flex items-center justify-between font-semibold">
                  <span>4. Restore & Recover</span>
                  {step4Done && <CheckCircle2 className="h-4 w-4 text-emerald-500" />}
                </div>
                <p className="text-[11px] text-textc-muted">
                  Run {mainRouter?.recovery_threshold ?? 2} recovery probes. Device returns ONLINE while ticket awaits engineer sign-off.
                </p>
              </div>
              <button
                type="button"
                disabled={busy || !mainRouter}
                onClick={() => {
                  if (mainRouter) {
                    onRestoreDevice(mainRouter.device_id, mainRouter.recovery_threshold || 2);
                  }
                }}
                className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold"
              >
                <Wifi className="h-3.5 w-3.5" /> Restore Router
              </button>
            </div>

            {/* Phase 5 */}
            <div className="rounded-lg border border-borderc-subtle bg-surface-elevated p-3 flex flex-col justify-between gap-2.5">
              <div className="space-y-1">
                <div className="font-semibold">5. Audit & Reset Lab</div>
                <p className="text-[11px] text-textc-muted">
                  Verify immutable SHA-256 audit hash-chaining or reset all lab devices back to healthy baseline.
                </p>
              </div>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => navigate("/audit-logs")}
                  className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border border-borderc-subtle bg-surface-panel hover:border-sky-500/50 font-semibold"
                >
                  <ShieldCheck className="h-3 w-3" /> Audit
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setDedupRunCount(0);
                    setInspectedTicket(false);
                    onResetLab();
                  }}
                  className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border border-borderc-subtle bg-surface-panel hover:bg-surface-muted disabled:opacity-50 font-semibold"
                >
                  <RotateCcw className="h-3 w-3" /> Reset
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
