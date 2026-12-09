import React from "react";

interface BadgeSpec {
  pill: string;
  dot?: string;
  pulse?: boolean;
}

const GREEN: BadgeSpec = {
  pill: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/30",
  dot: "bg-emerald-500 dark:bg-emerald-400",
};
const AMBER: BadgeSpec = {
  pill: "bg-amber-500/12 text-amber-700 dark:text-amber-400 border-amber-500/30",
  dot: "bg-amber-500 dark:bg-amber-400",
};
const ROSE: BadgeSpec = {
  pill: "bg-rose-500/12 text-rose-700 dark:text-rose-400 border-rose-500/35",
  dot: "bg-rose-500 dark:bg-rose-400",
  pulse: true,
};
const SKY: BadgeSpec = {
  pill: "bg-sky-500/12 text-sky-700 dark:text-sky-400 border-sky-500/30",
  dot: "bg-sky-500 dark:bg-sky-400",
};
const INDIGO: BadgeSpec = {
  pill: "bg-indigo-500/12 text-indigo-700 dark:text-indigo-400 border-indigo-500/30",
  dot: "bg-indigo-500 dark:bg-indigo-400",
};
const SLATE: BadgeSpec = {
  pill: "bg-slate-500/12 text-slate-600 dark:text-slate-400 border-slate-500/25",
  dot: "bg-slate-400",
};

const BADGE_MAP: Record<string, BadgeSpec> = {
  ONLINE: { ...GREEN, pulse: false },
  SUCCESS: GREEN,
  RESOLVED: GREEN,
  AVAILABLE: GREEN,
  SENT: GREEN,

  DEGRADED: AMBER,
  RECOVERED: AMBER,
  PENDING_USER: AMBER,
  PENDING_EXTERNAL: AMBER,
  BUSY: AMBER,
  SIMULATED: AMBER,
  WARNING: AMBER,
  P2: AMBER,
  HIGH: AMBER,

  OFFLINE: ROSE,
  FAILURE: ROSE,
  FAILED: ROSE,
  CRITICAL: ROSE,
  P1: ROSE,
  REOPENED: ROSE,

  OPEN: SKY,
  ASSIGNED: SKY,
  ACKNOWLEDGED: SKY,
  IN_PROGRESS: { ...INDIGO, pulse: true },
  INFO: SKY,
  P3: SKY,
  MEDIUM: SKY,

  MAINTENANCE: INDIGO,
  CLOSED: SLATE,
  UNKNOWN: SLATE,
  ON_LEAVE: SLATE,
  P4: SLATE,
  LOW: SLATE,
};

export const StatusBadge: React.FC<{ value: string; className?: string; showDot?: boolean }> = ({
  value,
  className = "",
  showDot = true,
}) => {
  const spec = BADGE_MAP[value] || SLATE;
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold border tracking-tight whitespace-nowrap ${spec.pill} ${className}`}
    >
      {showDot && spec.dot && (
        <span className="relative flex h-1.5 w-1.5 shrink-0">
          {spec.pulse && (
            <span className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${spec.dot}`} />
          )}
          <span className={`relative inline-flex rounded-full h-1.5 w-1.5 ${spec.dot}`} />
        </span>
      )}
      {value.replace(/_/g, " ")}
    </span>
  );
};
