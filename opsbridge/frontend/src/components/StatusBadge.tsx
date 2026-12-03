import React from "react";

const BADGE_MAP: Record<string, string> = {
  // Device & Monitoring states
  ONLINE: "bg-emerald-500/15 text-emerald-500 border-emerald-500/30",
  SUCCESS: "bg-emerald-500/15 text-emerald-500 border-emerald-500/30",
  RESOLVED: "bg-emerald-500/15 text-emerald-500 border-emerald-500/30",
  CLOSED: "bg-slate-500/15 text-slate-400 border-slate-500/30",
  AVAILABLE: "bg-emerald-500/15 text-emerald-500 border-emerald-500/30",
  SENT: "bg-emerald-500/15 text-emerald-500 border-emerald-500/30",

  DEGRADED: "bg-amber-500/15 text-amber-500 border-amber-500/30",
  RECOVERED: "bg-amber-500/15 text-amber-500 border-amber-500/30",
  PENDING_USER: "bg-amber-500/15 text-amber-500 border-amber-500/30",
  PENDING_EXTERNAL: "bg-amber-500/15 text-amber-500 border-amber-500/30",
  BUSY: "bg-amber-500/15 text-amber-500 border-amber-500/30",
  SIMULATED: "bg-amber-500/15 text-amber-500 border-amber-500/30",
  WARNING: "bg-amber-500/15 text-amber-500 border-amber-500/30",
  P2: "bg-amber-500/15 text-amber-500 border-amber-500/30",
  HIGH: "bg-amber-500/15 text-amber-500 border-amber-500/30",

  OFFLINE: "bg-rose-500/15 text-rose-500 border-rose-500/30",
  FAILURE: "bg-rose-500/15 text-rose-500 border-rose-500/30",
  FAILED: "bg-rose-500/15 text-rose-500 border-rose-500/30",
  CRITICAL: "bg-rose-500/15 text-rose-500 border-rose-500/30",
  P1: "bg-rose-500/15 text-rose-500 border-rose-500/30",
  REOPENED: "bg-rose-500/15 text-rose-500 border-rose-500/30",

  OPEN: "bg-sky-500/15 text-sky-400 border-sky-500/30",
  ASSIGNED: "bg-sky-500/15 text-sky-400 border-sky-500/30",
  ACKNOWLEDGED: "bg-sky-500/15 text-sky-400 border-sky-500/30",
  IN_PROGRESS: "bg-blue-500/15 text-blue-400 border-blue-500/30",
  INFO: "bg-sky-500/15 text-sky-400 border-sky-500/30",
  P3: "bg-sky-500/15 text-sky-400 border-sky-500/30",
  MEDIUM: "bg-sky-500/15 text-sky-400 border-sky-500/30",

  MAINTENANCE: "bg-indigo-500/15 text-indigo-400 border-indigo-500/30",
  UNKNOWN: "bg-slate-500/15 text-slate-400 border-slate-500/30",
  ON_LEAVE: "bg-slate-500/15 text-slate-400 border-slate-500/30",
  P4: "bg-slate-500/15 text-slate-400 border-slate-500/30",
  LOW: "bg-slate-500/15 text-slate-400 border-slate-500/30",
};

export const StatusBadge: React.FC<{ value: string; className?: string }> = ({ value, className = "" }) => {
  const style = BADGE_MAP[value] || "bg-slate-500/15 text-slate-400 border-slate-500/30";
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold border tracking-tight ${style} ${className}`}
    >
      {value.replace(/_/g, " ")}
    </span>
  );
};
